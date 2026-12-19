"""One-shot CLI inference. LoopForge alone prepares and applies file edits."""

from __future__ import annotations

import asyncio
import json
import os
import re
import shutil
import signal
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from loopforge.llm.types import LLMResponse, LLMStreamChunk
from loopforge.paths import child_env

COMMANDS = {"codex": "codex", "claude-code": "claude"}


def executable(name: str) -> str | None:
    command = COMMANDS[name]
    override = os.getenv(f"LOOPFORGE_{command.upper()}_BIN")
    if override:
        return shutil.which(override)
    local = Path(sys.prefix, "bin", command)
    return shutil.which(str(local)) or shutil.which(command)


def _parse_codex(raw: bytes) -> tuple[str, int, int]:
    answer = ""
    usage = None
    for line in raw.splitlines():
        if not line.strip():
            continue
        event = json.loads(line)
        kind = event["type"]
        if kind == "turn.failed":
            raise RuntimeError("Codex turn failed. Check codex login status and the model.")
        if kind == "item.completed" and event["item"]["type"] == "agent_message":
            answer = event["item"]["text"]
        if kind == "turn.completed":
            usage = event.get("usage") or {}
    if usage is None:
        raise ValueError("Incomplete Codex turn")
    return answer, usage.get("input_tokens", 0), usage.get("output_tokens", 0)


def _parse_claude(raw: bytes) -> tuple[str, int, int]:
    result = json.loads(raw)
    if result.get("is_error") or result.get("subtype") != "success":
        raise RuntimeError("Claude Code request failed. Check claude auth status and the model.")
    usage = result.get("usage") or {}
    count = sum(
        usage.get(key, 0)
        for key in ("input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens")
    )
    return result["result"], count, usage.get("output_tokens", 0)


class CLIProvider:
    def __init__(self, name: str):
        self.name = name

    def _args(self, model: str) -> list[str]:
        binary = executable(self.name)
        if not binary:
            raise RuntimeError(f"{COMMANDS[self.name]} not installed or unavailable in PATH")
        _, sep, override = model.partition(":")
        if sep and not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9./:_-]*", override):
            raise ValueError("Invalid CLI model override")
        if self.name == "codex":
            args = [
                binary,
                "exec",
                "--ephemeral",
                "--skip-git-repo-check",
                "--sandbox",
                "read-only",
                "--json",
            ]
        else:
            args = [
                binary,
                "--print",
                "--output-format",
                "json",
                "--no-session-persistence",
                "--tools",
                "",
                "--strict-mcp-config",
                "--setting-sources",
                "user",
            ]
        if override:
            args += ["--model", override]
        if self.name == "codex":
            args.append("-")
        return args

    async def chat(self, messages, model, **kwargs) -> LLMResponse:
        args = self._args(model)
        prompt = (
            "Use the supplied text only. Do not call tools. Return only the requested "
            "answer without markdown fences.\n\n"
            + "\n\n".join(f"{m['role'].upper()}\n{m['content']}" for m in messages)
        )
        timeout = int(os.getenv("LOOPFORGE_CLI_TIMEOUT", "300"))
        with TemporaryDirectory(prefix="loopforge-inference-") as cwd:
            proc = await asyncio.create_subprocess_exec(
                *args,
                cwd=cwd,
                env=child_env(),
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
                start_new_session=os.name == "posix",
            )
            try:
                raw, _ = await asyncio.wait_for(proc.communicate(prompt.encode()), timeout)
            except (asyncio.TimeoutError, asyncio.CancelledError) as exc:
                try:
                    if os.name == "posix":
                        os.killpg(proc.pid, signal.SIGKILL)
                    else:
                        proc.kill()
                except ProcessLookupError:
                    pass
                await proc.communicate()
                if isinstance(exc, asyncio.CancelledError):
                    raise
                raise RuntimeError(f"{self.name} timed out after {timeout}s") from exc
        if proc.returncode:
            hint = "codex login status" if self.name == "codex" else "claude auth status"
            raise RuntimeError(
                f"{self.name} exited {proc.returncode}. Check {hint} and CLI version."
            )
        try:
            parse = _parse_codex if self.name == "codex" else _parse_claude
            text, tokens_in, tokens_out = parse(raw)
            if not isinstance(text, str) or not text.strip():
                raise ValueError("Empty result")
            if any(type(t) is not int or t < 0 for t in (tokens_in, tokens_out)):
                raise ValueError("Invalid usage")
        except (KeyError, ValueError, TypeError, AttributeError) as exc:
            raise RuntimeError(f"{self.name} returned an incomplete or malformed result") from exc
        return LLMResponse(content=text, model=model, tokens_in=tokens_in, tokens_out=tokens_out)

    async def chat_stream(self, **kwargs):
        result = await self.chat(**kwargs)
        yield LLMStreamChunk(text=result.content)
