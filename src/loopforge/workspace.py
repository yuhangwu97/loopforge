"""Disposable copies of tracked files. Only retained model edits can be published."""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import stat
import subprocess
from contextlib import contextmanager
from copy import copy
from pathlib import Path
from tempfile import TemporaryDirectory

from pydantic import BaseModel, ConfigDict

from loopforge.artifacts import Artifacts
from loopforge.models import TargetSpec
from loopforge.paths import child_env
from loopforge.strategy.base import ActionPlan
from loopforge.strategy.edit import Edit


class Patch(BaseModel):
    """Minimal replay data, without storing the rest of a source file."""

    model_config = ConfigDict(extra="forbid", strict=True)
    path: str
    search: str | None
    replace: str
    create: bool


def _git(root: Path, *args: str) -> bytes:
    result = subprocess.run(
        ["git", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=" + os.devnull,
         "-C", str(root), *args], check=False, capture_output=True,
        env={k: v for k, v in child_env().items() if not k.startswith("GIT_")},
    )
    if result.returncode:
        raise ValueError(result.stderr.decode(errors="replace").strip())
    return result.stdout


def _digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _signature(path: Path) -> tuple[int, str]:
    if path.is_symlink() or path.resolve() != path or not path.is_file():
        raise ValueError(f"Expected a regular file with no symlink components: {path}")
    with path.open("rb") as f:
        digest = hashlib.sha256()
        for block in iter(lambda: f.read(1024 * 1024), b""):
            digest.update(block)
    return stat.S_IMODE(path.stat().st_mode), digest.hexdigest()


def _manifest(root: Path, include: tuple[str, ...]) -> dict[str, tuple[int, str]]:
    files = {}
    for entry in _git(root, "ls-files", "--stage", "-z").split(b"\0"):
        if not entry:
            continue
        info, name = entry.split(b"\t", 1)
        mode, _, stage = info.split()
        relative = os.fsdecode(name)
        if mode not in (b"100644", b"100755") or stage != b"0":
            raise ValueError(f"Unsupported link, submodule or unmerged file: {relative}")
        files[relative] = _signature(root / relative)
    for name in include:
        if name in files:
            continue
        if (
            Path(name).is_absolute()
            or ".." in Path(name).parts
            or name != Path(name).as_posix()
            or not name
        ):
            raise ValueError(f"Use a repository-relative file path for --include: {name}")
        untracked = _git(
            root,
            "--literal-pathspecs",
            "ls-files",
            "-z",
            "--others",
            "--exclude-standard",
            "--",
            name,
        )
        if untracked != os.fsencode(name) + b"\0":
            raise ValueError(f"Cannot include missing, ignored or non-file path: {name}")
        files[name] = _signature(root / name)
    if not files:
        raise ValueError("No tracked files in the target repository")
    return files


class Workspace:
    def __init__(self, target: Path, include: tuple[str, ...] = ()):
        self.artifacts = Artifacts()
        self.feedback = ""
        self.include = include
        self.root = target.resolve(strict=True)
        if _git(self.root, "rev-parse", "--show-prefix").strip():
            raise ValueError("Use the Git repository root as --target")
        self.original = _manifest(self.root, self.include)
        self.revision = _git(self.root, "rev-parse", "--verify", "HEAD").decode().strip()
        self.fingerprint = _digest(
            json.dumps([str(self.root), self.revision, self.original], sort_keys=True).encode()
        )
        self.changes: dict[str, Edit] = {}
        self.patches: list[Patch] = []

    def fork(self) -> Workspace:
        """Share the immutable input manifest, never the retained edits."""
        lane = copy(self)
        lane.artifacts = Artifacts(dict(self.artifacts.items), self.artifacts.index)
        lane.changes = {}
        lane.patches = []
        return lane

    def assert_current(self):
        if (
            _git(self.root, "rev-parse", "HEAD").decode().strip() != self.revision
            or _manifest(self.root, self.include) != self.original
        ):
            raise RuntimeError("Tracked files or HEAD changed during the workflow")
        for name, edit in self.changes.items():
            if edit.before is None:
                self._check_new_path(name)

    def _check_new_path(self, name: str):
        path = self.root / name
        if path.resolve() != path or path.is_symlink() or path.exists():
            raise RuntimeError(f"Refusing to overwrite an untracked file or symlink: {name}")

    @contextmanager
    def stage(self, patches: list[Patch]):
        """Rebuild each step from the original snapshot plus approved prior steps."""
        self.changes.clear()
        self.patches.clear()
        with TemporaryDirectory(prefix="loopforge-stage-") as directory:
            self.copy = Path(directory).resolve()
            for name, signature in self.original.items():
                dest = self.copy / name
                dest.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(self.root / name, dest)
                dest.chmod(signature[0])
                if _signature(dest) != signature:
                    raise RuntimeError(f"Source changed while copying {name}")
            target = TargetSpec(path=str(self.copy))
            for patch in patches:
                plan = ActionPlan(
                    goal="Replay",
                    steps=[],
                    filepath=patch.path,
                    search=patch.search,
                    replace=patch.replace,
                )
                edit = Edit.prepare(target, plan, patch.create)
                edit.write()
                self.retain(plan, edit)
            yield self.copy
            self.verify()

    def retain(self, plan: ActionPlan, edit: Edit):
        relative = edit.path.relative_to(self.copy)
        if any(part.casefold() == ".git" for part in relative.parts):
            raise ValueError("Git metadata cannot be edited")
        name = relative.as_posix()
        previous = self.changes.get(name)
        if previous:
            if previous.after != edit.before:
                raise RuntimeError(f"Unexpected modification to {name}")
        elif name in self.original:
            if edit.before is None or _digest(edit.before) != self.original[name][1]:
                raise RuntimeError(f"Check modified tracked file {name}")
        else:
            self._check_new_path(name)
            if edit.before is not None:
                raise RuntimeError(f"Cannot edit a check artifact: {name}")
        self.changes[name] = Edit(
            self.root / name, previous.before if previous else edit.before, edit.after
        )
        self.patches.append(
            Patch(path=name, search=plan.search, replace=plan.replace, create=edit.before is None)
        )

    def verify(self):
        for name, signature in self.original.items():
            expected = signature
            if name in self.changes:
                expected = (signature[0], _digest(self.changes[name].after))
            if _signature(self.copy / name) != expected:
                raise RuntimeError(f"Check modified tracked file {name}")
        for name, edit in self.changes.items():
            if name not in self.original and _signature(self.copy / name)[1] != _digest(edit.after):
                raise RuntimeError(f"Check modified generated file {name}")

    def diff(self) -> str:
        target = TargetSpec(path=str(self.root))
        return "".join(edit.diff(target) for edit in self.changes.values())

    def publish(self):
        self.assert_current()
        applied = []
        created = []
        try:
            for edit in self.changes.values():
                if edit.before != edit.after:
                    parent = edit.path.parent
                    while not parent.exists():
                        created.append(parent)
                        parent = parent.parent
                    edit.write()
                    applied.append(edit)
        except BaseException:
            conflicts = []
            for edit in reversed(applied):
                try:
                    edit.write(undo=True)
                except (RuntimeError, OSError) as exc:
                    conflicts.append(str(exc))
            for folder in created:
                if folder.is_dir() and not folder.is_symlink() and not any(folder.iterdir()):
                    folder.rmdir()
            if conflicts:
                raise RuntimeError("Incomplete rollback: " + "; ".join(conflicts))
            raise
