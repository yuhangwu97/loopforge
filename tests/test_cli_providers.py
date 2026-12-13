"""Offline contract tests for noninteractive CLI providers."""

import asyncio
import json
from pathlib import Path

import pytest

from loopforge.llm.client import get_llm
from loopforge.llm.types import LLMMessage


def stub(tmp_path, monkeypatch, runner, code):
    binary = tmp_path / "executable with spaces"
    binary.write_text("#!/usr/bin/env python3\nimport sys,os,json,time\n" + code)
    binary.chmod(0o700)
    monkeypatch.setenv(f"LOOPFORGE_{runner}_BIN", str(binary))
    monkeypatch.setenv("CAPTURE", str(tmp_path / "request"))
    return tmp_path / "request"


@pytest.mark.parametrize(
    "runner,model", [("CODEX", "codex:custom"), ("CLAUDE", "claude-code:sonnet")]
)
async def test_cli_uses_stdin_and_an_empty_cwd(tmp_path, monkeypatch, runner, model):
    request = stub(
        tmp_path,
        monkeypatch,
        runner,
        r"""
with open(os.environ["CAPTURE"],"w") as f:
    json.dump([sys.argv,sys.stdin.read(),os.getcwd()],f)
if sys.argv[1] == "exec":
    print(json.dumps({"type":"item.completed","item":{"type":"agent_message","text":"draft"}}))
    print(json.dumps({"type":"item.completed","item":{"type":"agent_message","text":"answer"}}))
    print(json.dumps({"type":"turn.completed","usage":{"input_tokens":8,"cached_input_tokens":3,"output_tokens":5}}))
else:
    print(json.dumps({"subtype":"success","result":"answer","usage":{"input_tokens":3,
                  "cache_creation_input_tokens":2,"cache_read_input_tokens":3,"output_tokens":5}}))
""",
    )
    c = get_llm(model)
    resp = await c.chat([LLMMessage("user", "private source")], system="system rules")
    argv, stdin, cwd = json.loads(request.read_text())
    assert "private source" in stdin and "system rules" in stdin
    assert "private source" not in " ".join(argv) and not Path(cwd).exists()
    assert argv[argv.index("--model") + 1] == model.split(":")[1]
    if runner == "CODEX":
        assert "--json" in argv and "--ephemeral" in argv and "read-only" in argv
    else:
        assert argv[argv.index("--tools") + 1] == "" and "--no-session-persistence" in argv
    assert resp.content == "answer" and c.total_tokens == 13


@pytest.mark.parametrize(
    "model,output",
    [
        ("codex", '{"type":"turn.failed"}'),
        ("codex", '{"type":"item.completed","item":{"type":"agent_message","text":"draft"}}'),
        ("claude-code", '{"is_error":true,"subtype":"success","result":"error"}'),
        ("claude-code", "not json"),
    ],
)
async def test_cli_rejects_bad_responses(tmp_path, monkeypatch, model, output):
    stub(tmp_path, monkeypatch, model.split("-")[0].upper(), f"print({output!r})")
    with pytest.raises(RuntimeError):
        await get_llm(model).chat([LLMMessage("user", "test")])


async def test_cli_deadline_and_cleanup(tmp_path, monkeypatch):
    stub(tmp_path, monkeypatch, "CODEX", "time.sleep(15)")
    # Record the directory at launch, even if the child times out during startup.
    start = asyncio.create_subprocess_exec
    launched = []

    async def record_launch(*args, **kwargs):
        cwd = Path(kwargs["cwd"])
        assert cwd.is_dir()
        proc = await start(*args, **kwargs)
        launched.append((cwd, proc))
        return proc

    monkeypatch.setattr(asyncio, "create_subprocess_exec", record_launch)
    monkeypatch.setenv("LOOPFORGE_CLI_TIMEOUT", "1")
    with pytest.raises(RuntimeError, match="timed out"):
        await asyncio.wait_for(get_llm("codex").chat([LLMMessage("user", "test")]), timeout=5)
    [(cwd, proc)] = launched
    assert proc.returncode is not None and not cwd.exists()


async def test_no_fallback_or_cli_flag_injection(tmp_path, monkeypatch):
    monkeypatch.setenv("LOOPFORGE_CLAUDE_BIN", str(tmp_path / "absent"))
    with pytest.raises(RuntimeError, match="not installed"):
        await get_llm("claude-code").chat([])
    capture = stub(tmp_path, monkeypatch, "CODEX", "open(os.environ['CAPTURE'],'w').close()")
    with pytest.raises(ValueError, match="Invalid CLI"):
        await get_llm("codex:--help").chat([])
    assert not capture.exists()
