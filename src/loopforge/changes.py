"""Private before/after images of actual Web edits, never derived from request metadata."""

from __future__ import annotations

import hashlib
import json
import os
import sqlite3
import stat
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from loopforge import db
from loopforge.models import LoopState, LoopStatus, new_id
from loopforge.paths import check_workspace, state_dir
from loopforge.projects import _git
from loopforge.strategy.edit import Edit

router = APIRouter(prefix="/api/v1/loops")
_FINISHED = (LoopStatus.DONE, LoopStatus.CANCELLED, LoopStatus.FAILED)


def _history_path() -> Path:
    workspace = hashlib.sha256(os.fsencode(Path(db.DB_PATH).resolve())).hexdigest()[:24]
    return state_dir() / f"changes-{workspace}.sqlite"


@contextmanager
def _store(*, writing=False):
    # Full file images must not appear in the project, exported task JSON, or model context.
    file = _history_path()
    if file.is_symlink():
        raise RuntimeError("Invalid change history path.")
    with closing(sqlite3.connect(file)) as conn, conn:
        if os.name == "posix" and file.stat().st_mode & 0o077:
            file.chmod(0o600)
        conn.row_factory = sqlite3.Row
        conn.execute("""
            CREATE TABLE IF NOT EXISTS edits (
                run TEXT, turn INTEGER, root TEXT, path TEXT,
                original BLOB, applied BLOB, mode INTEGER, stamp TEXT, revision TEXT,
                rolled_to INTEGER, rolled_at TEXT,
                PRIMARY KEY (run, turn, path)
            )
        """)
        if writing:
            # Serialize preview revalidation, writes and rollback across local workers.
            conn.execute("BEGIN IMMEDIATE")
        yield conn


def restored_runs() -> dict[str, int]:
    """Show the outcome in history without loading any file contents."""
    if not _history_path().exists():
        return {}
    with _store() as conn:
        return dict(conn.execute(
            "SELECT DISTINCT run,rolled_to FROM edits WHERE rolled_at IS NOT NULL"
        ))


def discard(loop_id: str):
    with _store(writing=True) as conn:
        conn.execute("DELETE FROM edits WHERE run=?", (loop_id,))


def _stamp(root: Path, name: str) -> str:
    """Pin the worktree, branch and touched index entry. Never run project commands."""
    relative = Path(name)
    if (
        not relative.parts or relative.is_absolute() or ".." in relative.parts
        or any(part.casefold() == ".git" for part in (root / name).parts)
        or relative.as_posix() != name or not root.is_absolute()
        or (root / name).resolve() != root / name or (root / name).is_symlink()
    ):
        raise ValueError("Unsafe change path")
    check_workspace(root)
    info = root.stat()
    identity = [str(root), info.st_dev, info.st_ino]
    git_dir = next((p / ".git" for p in (root, *root.parents) if (p / ".git").exists()), None)
    if git_dir:
        if git_dir.is_symlink():
            raise ValueError("Git metadata must not be a symbolic link")
        info = git_dir.lstat()
        identity.extend([info.st_dev, info.st_ino])
        for args in (
            ("rev-parse", "--revs-only", "HEAD"),
            ("rev-parse", "--symbolic-full-name", "--revs-only", "HEAD"),
            ("--literal-pathspecs", "ls-files", "--stage", "-z", "--", name),
        ):
            identity.append(hashlib.sha256(_git(root, *args)).hexdigest())
    return json.dumps(identity)


def _mode(path: Path) -> int:
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_mode & 0o7000:
        raise RuntimeError(f"Expected one regular file at {path}")
    return stat.S_IMODE(info.st_mode)


@contextmanager
def _batch(edits: list[Edit], *, undo=False):
    """Compensate an incomplete publication, including failure to commit its history."""
    applied = []
    created = []
    try:
        for edit in edits:
            parent = edit.path.parent
            while not parent.exists():
                created.append(parent)
                parent = parent.parent
            edit.write(undo=undo)
            applied.append(edit)
        yield
    except BaseException:
        conflicts = []
        for edit in reversed(applied):
            try:
                edit.write(undo=not undo)
            except (RuntimeError, OSError) as exc:
                conflicts.append(str(exc))
        for folder in created:
            if folder.is_dir() and not folder.is_symlink() and not any(folder.iterdir()):
                folder.rmdir()
        if conflicts:
            raise RuntimeError("Incomplete rollback: " + "; ".join(conflicts))
        raise


def apply_edits(state: LoopState | None, edits: list[Edit], *, backtrack=False):
    """Record one retained task round or a single atomic group of published workflow edits."""
    if not edits:
        return
    if not state or not state.managed or state.web_kind not in ("task", "workflow"):
        with _batch(edits, undo=backtrack):
            return
    source = Path(state.config.target.path).resolve(strict=True)
    root = source if source.is_dir() else source.parent
    turn = state.current_round if state.web_kind == "task" else 1
    with _store(writing=True) as conn:
        records = []
        initial = conn.execute(
            "SELECT root FROM edits WHERE run=? LIMIT 1", (state.id,)
        ).fetchone()
        if initial and initial["root"] != str(root):
            raise RuntimeError("The original project directory changed.")
        for edit in edits:
            name = edit.path.relative_to(root).as_posix()
            stamp = _stamp(root, name)
            if backtrack:
                conn.execute("DELETE FROM edits WHERE run=? AND turn=? AND path=?",
                             (state.id, turn, name))
                continue
            mode = _mode(edit.path) if edit.before is not None else None
            previous = conn.execute(
                "SELECT applied, mode, stamp FROM edits WHERE run=? AND path=? "
                "ORDER BY turn DESC LIMIT 1",
                (state.id, name),
            ).fetchone()
            if previous and (
                previous["stamp"] != stamp or previous["applied"] != edit.before
                or previous["mode"] != mode
            ):
                raise RuntimeError(f"File changed between rounds, refusing to overwrite {name}")
            records.append((name, stamp, edit))
        with _batch(edits, undo=backtrack):
            for name, stamp, edit in records:
                conn.execute(
                    "INSERT INTO edits (run,turn,root,path,original,applied,mode,stamp,revision)"
                    " VALUES(?,?,?,?,?,?,?,?,?)",
                    (state.id, turn, str(root), name, edit.before, edit.after,
                     _mode(edit.path), stamp, new_id()),
                )
            conn.commit()


class Restore(BaseModel):
    revision: str = Field(min_length=1, max_length=128)
    after_round: int = Field(default=0, ge=0, strict=True)


def _current(edit: Edit, root: Path, row: sqlite3.Row) -> bool:
    try:
        return (
            _stamp(root, row["path"]) == row["stamp"]
            and _mode(edit.path) == row["mode"]
            and edit.path.stat().st_size == len(edit.after)
            and edit.path.read_bytes() == edit.after
        )
    except (OSError, ValueError, RuntimeError, HTTPException):
        return False


def _inspect(loop_id: str, after_round: int, restore: Restore | None = None) -> dict:
    with _store(writing=bool(restore)) as conn:
        run = db.load_loop(loop_id)
        if not run:
            raise HTTPException(404, "Loop not found")
        if run.status not in _FINISHED or run.web_kind not in ("task", "workflow"):
            raise HTTPException(409, "No finished Web run to restore.")
        rows = conn.execute(
            "SELECT * FROM edits WHERE run=? ORDER BY turn,path", (loop_id,)
        ).fetchall()
        if not rows:
            if restore:
                raise HTTPException(409, "No saved changes.")
            return {"status": "empty"}
        last = rows[-1]
        if last["rolled_at"]:
            if restore:
                raise HTTPException(409, "Already rolled back.")
            after_round = last["rolled_to"]
        choices = [0, *sorted({r["turn"] for r in rows if r["turn"] < last["turn"]})]
        if after_round not in choices:
            raise HTTPException(409, "No such restore point.")
        revision = f'{last["revision"]}-{after_round}'
        if restore and restore.revision != revision:
            raise HTTPException(409, "Refresh the change preview.")
        root = Path(last["root"])
        # Coalesce repeated edits to the same path, retaining pre-existing local changes.
        originals, latest = {}, {}
        for row in rows:
            if row["turn"] > after_round:
                originals.setdefault(row["path"], row["original"])
                latest[row["path"]] = row
        files, edits = [], []
        for name, row in latest.items():
            edit = Edit(root / name, originals[name], row["applied"])
            if edit.before == edit.after:
                continue
            edits.append(edit)
            files.append({
                "path": name, "created": edit.before is None,
                "diff": edit.diff_named(name),
                "conflict": not last["rolled_at"] and not _current(edit, root, row),
            })
        status = "available" if files else "unchanged"
        if last["rolled_at"]:
            status = "rolled_back"
        elif any(f["conflict"] for f in files):
            status = "conflict"
        rolled_at = last["rolled_at"]
        if restore:
            if status != "available":
                raise HTTPException(409, "The project or its files changed.")
            rolled_at = datetime.now(timezone.utc).isoformat()
            with _batch(edits, undo=True):
                conn.execute(
                    "UPDATE edits SET rolled_at=?, rolled_to=? WHERE run=?",
                    (rolled_at, after_round, loop_id),
                )
                conn.commit()
            status = "rolled_back"
        return {
            "status": status, "files": files, "revision": revision, "root": str(root),
            "rounds": choices, "after_round": after_round, "rolled_at": rolled_at,
        }


@router.get("/{loop_id}/changes")
def changes(loop_id: str, after_round: int = 0):
    return _inspect(loop_id, after_round)


@router.post("/{loop_id}/rollback")
def rollback(loop_id: str, request: Request, restore: Restore):
    if request.state.member["role"] != "owner":
        raise HTTPException(403, "This action requires the workspace owner.")
    try:
        return _inspect(loop_id, restore.after_round, restore)
    except (RuntimeError, OSError, sqlite3.Error) as exc:
        raise HTTPException(409, "Could not restore all files. Inspect the project.") from exc
