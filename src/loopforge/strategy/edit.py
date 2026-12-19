"""Shared verification and one-file edits for the five built-in strategies."""

from __future__ import annotations

import asyncio
import difflib
import os
import re
import signal
import tempfile
import time
from dataclasses import dataclass
from pathlib import Path

from loopforge.context import source_context
from loopforge.models import ActionStep, LoopState, TargetSpec
from loopforge.paths import child_env
from loopforge.strategy.base import ActionPlan, ActionResult, BaseStrategy


@dataclass(frozen=True)
class Check:
    code: int
    output: str


async def check(state: LoopState, *, outputs: dict[str, str] | None = None) -> Check:
    cfg = state.config
    if not cfg.target.path.strip():
        raise ValueError("An explicit target is required")
    path = Path(cfg.target.path).resolve(strict=True)
    if not cfg.constraints.evaluation.strip():
        raise ValueError("An evaluation command is required")
    if cfg.constraints.sandbox:
        from loopforge.sandbox import docker_check

        args = (path, cfg.constraints.evaluation, cfg.constraints.timeout_per_round)
        return Check(
            *await (docker_check(*args, outputs=outputs) if outputs else docker_check(*args))
        )
    proc = await asyncio.create_subprocess_shell(
        cfg.constraints.evaluation,
        cwd=path if path.is_dir() else path.parent,
        env=child_env(),
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.STDOUT,
        start_new_session=os.name == "posix",
    )
    try:
        output, _ = await asyncio.wait_for(proc.communicate(), cfg.constraints.timeout_per_round)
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
        raise RuntimeError(f"Check timed out after {cfg.constraints.timeout_per_round}s") from exc
    return Check(proc.returncode, output.decode(errors="replace").strip())


def edit_path(target: TargetSpec, filename: str) -> Path:
    if not target.path:
        raise ValueError("An explicit target is required for edits")
    source = Path(target.path).resolve(strict=True)
    root = source if source.is_dir() else source.parent
    candidate = Path(filename)
    if not candidate.is_absolute():
        candidate = root / candidate
    path = candidate.resolve()
    if (
        not path.is_relative_to(root)
        or path == root
        or (source.is_file() and source != path)
        or candidate.is_symlink()
        or any(part.casefold() == ".git" for part in path.relative_to(root).parts)
    ):
        raise ValueError(f"Edit outside target or via symlink: {filename}")
    if path.exists() and not path.is_file():
        raise ValueError(f"Not a regular file: {path}")
    return path


@dataclass(frozen=True)
class Edit:
    path: Path
    before: bytes | None
    after: bytes

    @classmethod
    def prepare(cls, target: TargetSpec, plan: ActionPlan, generate: bool) -> Edit:
        path = edit_path(target, plan.filepath)
        before = path.read_bytes() if path.exists() else None
        if plan.replace is None:
            raise ValueError("Missing REPLACE block")
        if before is None:
            if not generate:
                raise ValueError(f"File not found: {path}")
            if not plan.replace.strip():
                raise ValueError("Cannot generate an empty file")
            return cls(path, None, plan.replace.encode())
        nl = "\r\n" if b"\r\n" in before else "\n"
        search = (plan.search or "").replace("\n", nl).encode()
        if (
            not search.strip()
            or search == b"<<<FILE_START>>>"
            or before.find(search) < 0
            or before.find(search) != before.rfind(search)
        ):
            raise ValueError(f"SEARCH must match exactly once in {path}")
        after = before.replace(search, plan.replace.replace("\n", nl).encode(), 1)
        if after == before:
            raise ValueError(f"Edit makes no change in {path}")
        return cls(path, before, after)

    def diff(self, target: TargetSpec) -> str:
        root = Path(target.path).resolve()
        name = self.path.relative_to(root if root.is_dir() else root.parent).as_posix()
        return self.diff_named(name)

    def diff_named(self, name: str) -> str:
        """Render a recorded diff even when its original directory has moved."""
        lines = difflib.unified_diff(
            (self.before or b"").decode().splitlines(True),
            self.after.decode().splitlines(True),
            fromfile=f"a/{name}" if self.before is not None else "/dev/null",
            tofile=f"b/{name}",
        )
        return "".join(
            line if line.endswith("\n") else line + "\n\\ No newline at end of file\n"
            for line in lines
        )

    def write(self, *, undo=False):
        expected, data = (self.after, self.before) if undo else (self.before, self.after)
        p = self.path

        def verify():
            if (
                p.resolve() != p
                or p.is_symlink()
                or (p.exists() and not p.is_file())
                or (p.read_bytes() if p.exists() else None) != expected
            ):
                raise RuntimeError(f"File changed since preview, refusing to overwrite {p}")

        verify()
        if data is None:
            p.unlink()
            return
        p.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=p.parent, delete=False) as f:
            tmp = Path(f.name)
            try:
                f.write(data)
                f.close()
                if expected is not None:
                    tmp.chmod(p.stat().st_mode & 0o777)
                # A user may have saved the same file while the temporary copy was written.
                verify()
                os.replace(tmp, p)
            finally:
                tmp.unlink(missing_ok=True)


class EditStrategy(BaseStrategy):
    baseline: Check
    verified: Check | None = None
    edit: Edit | None = None

    @staticmethod
    def _prompt(state: LoopState, context: str) -> str:
        meta = state.config.metadata
        feedback = meta.get("feedback")
        return "\n\n".join(
            part
            for part in (
                meta.get("instructions"),
                f"Task: {meta['goal']}" if meta.get("goal") else "",
                f"Revise the current patch to address this feedback even if checks pass: {feedback}"
                if feedback
                else "",
                meta.get("inputs"),
                context,
            )
            if part
        )

    async def _precheck(self, state: LoopState) -> str:
        from loopforge.timeline import record_baseline

        self.edit = self.verified = None
        self.baseline = await check(state)
        record_baseline(state, self.baseline.code)
        if self.baseline.code in (126, 127):
            raise RuntimeError(
                f"Could not run check (exit {self.baseline.code}): {self.baseline.output[:500]}"
            )
        return self.baseline.output

    async def _verify(self, state: LoopState) -> str:
        self.verified = await check(state) if self.edit else self.baseline
        return self.verified.output

    def prepare(self, plan: ActionPlan, state: LoopState):
        if plan.filepath:
            self.edit = Edit.prepare(state.config.target, plan, self.name == "generate")
        elif self.name in ("fix", "generate") and self.baseline.code:
            raise ValueError("Check failed but the model supplied no edit")

    async def act(self, plan: ActionPlan, state: LoopState) -> ActionResult:
        if not self.edit:
            return ActionResult(success=True)
        start = time.monotonic()
        self._write(state)
        return ActionResult(
            success=True,
            actions=[
                ActionStep(
                    description=f"Edited {self.edit.path.name}: {plan.goal[:120]}",
                    tool="write_file",
                    input_summary=(plan.search or "")[:200],
                    output_summary=plan.replace[:200],
                    duration_ms=int((time.monotonic() - start) * 1000),
                )
            ],
        )

    def undo(self, state: LoopState):
        self._write(state, backtrack=True)

    def _write(self, state: LoopState, *, backtrack=False):
        if state.managed and state.web_kind == "task":
            from loopforge.changes import apply_edits

            apply_edits(state, [self.edit], backtrack=backtrack)
        else:
            self.edit.write(undo=backtrack)

    @staticmethod
    def _parse_plan(content: str):
        content = content.replace("\r\n", "\n")

        def match(pattern):
            found = re.search(pattern, content, re.MULTILINE | re.DOTALL | re.IGNORECASE)
            return found.group(1) if found else None

        return (
            (match(r"^[ \t]*GOAL:[ \t]*([^\n]*)") or "").strip(),
            (match(r"^[ \t]*FILE:[ \t]*([^\n]*)") or "").strip() or None,
            match(r"SEARCH:\s*<<<[ \t]*\n(.*?)\n[ \t]*>>>"),
            match(r"REPLACE:\s*<<<[ \t]*\n(.*?)\n[ \t]*>>>"),
        )

    def _read_target_files(self, target: TargetSpec, state: LoopState) -> str:
        meta = state.config.metadata
        evidence = "\n".join(
            [
                meta.get("feedback", ""),
                meta.get("goal") or "",
                self.baseline.output,
                meta.get("inputs", ""),
            ]
        )
        return source_context(
            Path(target.path), evidence, meta.get("files", []), generate=self.name == "generate"
        )
