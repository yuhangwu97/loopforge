"""Workspace Git projects. Disconnecting a project never removes its checkout."""

from __future__ import annotations

import os
import re
import shutil
import signal
import sqlite3
import subprocess
import tempfile
import threading
import time
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from loopforge.db import get_conn
from loopforge.models import new_id
from loopforge.paths import check_workspace, child_env

router = APIRouter(prefix="/api/v1/projects")
_clone_slot = threading.Lock()
_MAX_BYTES = 160 * 1024 * 1024
_MAX_FILES = 20000


class AddProject(BaseModel):
    path: str = Field("", max_length=4096)
    url: str = Field("", max_length=250)
    name: str = Field("", max_length=80)


class RenameProject(BaseModel):
    name: str = Field(min_length=1, max_length=80)


def init_projects():
    with get_conn() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                path TEXT NOT NULL UNIQUE,
                identity TEXT NOT NULL UNIQUE,
                remote TEXT COLLATE NOCASE UNIQUE
            )
        """)


def _git(root: Path, *args: str, clone: bool = False) -> bytes:
    # Do not inherit Git redirects, credentials, CLI prompts, hooks or ambient repositories.
    child = child_env()
    env = {k: child[k] for k in ("PATH", "SystemRoot", "WINDIR") if k in child}
    env.update(
        HOME=os.devnull, XDG_CONFIG_HOME=os.devnull, GIT_CONFIG_NOSYSTEM="1",
        GIT_CONFIG_GLOBAL=os.devnull, GIT_ATTR_NOSYSTEM="1", GIT_TERMINAL_PROMPT="0",
        GIT_NO_LAZY_FETCH="1", GIT_OPTIONAL_LOCKS="0", GIT_ALLOW_PROTOCOL="https" if clone else "",
    )
    command = [
        "git", "-c", "core.hooksPath=" + os.devnull, "-c", "core.fsmonitor=false",
        "-c", "credential.helper=", "-c", "http.followRedirects=false",
        "-c", "fetch.unpackLimit=1", "-c", "fetch.fsckObjects=true", *args,
    ]
    try:
        with tempfile.TemporaryFile() as output:
            process = subprocess.Popen(
                command, cwd=root, env=env, stdin=subprocess.DEVNULL, stdout=output,
                stderr=subprocess.DEVNULL, start_new_session=os.name == "posix",
            )
            deadline = time.monotonic() + (60 if clone else 8)
            try:
                while True:
                    try:
                        process.wait(timeout=0.2)
                    except subprocess.TimeoutExpired:
                        if time.monotonic() > deadline:
                            raise HTTPException(504, "Git timed out. Check the repository and retry.")
                    if os.fstat(output.fileno()).st_size > 8 * 1024 * 1024:
                        raise HTTPException(413, "Git metadata exceeds 8 MiB.")
                    if clone:
                        pack = root / ".git/objects/pack"
                        try:
                            size = sum(f.stat().st_size for f in pack.glob("*"))
                        except FileNotFoundError:  # Git atomically promotes incoming packs.
                            continue
                        if size > _MAX_BYTES:
                            raise HTTPException(413, "The Git download exceeds 160 MiB.")
                    if process.returncode is not None:
                        break
            finally:
                if process.returncode is None:
                    try:
                        if os.name == "posix":
                            os.killpg(process.pid, signal.SIGKILL)
                        else:
                            process.kill()
                    except ProcessLookupError:
                        pass
                    process.wait()
            if process.returncode:
                if clone:
                    raise HTTPException(
                        422, "Clone failed. Check the public GitHub URL and server connection."
                    )
                raise HTTPException(422, "Unable to read this repository. Check Git access and HEAD.")
            output.seek(0)
            return output.read()
    except FileNotFoundError:
        raise HTTPException(422, "Git or the project directory is missing.") from None
    except OSError:
        raise HTTPException(422, "Git cannot access the project directory.") from None


def _identity(root: Path) -> str:
    """Pin the actual worktree and Git directory, not just the path entered by an owner."""
    git = root / ".git"
    try:
        check_workspace(root)
    except (OSError, RuntimeError, ValueError):
        raise HTTPException(422, "Choose a repository separate from private settings.") from None
    try:
        if root != root.resolve(strict=True) or not git.is_dir() or git.is_symlink():
            raise HTTPException(422, "Choose a repository root with its own .git directory.")
        stamps = [root.stat(), git.stat()]
        return "/".join(f"{s.st_dev}:{s.st_ino}" for s in stamps)
    except (OSError, RuntimeError, ValueError):
        raise HTTPException(422, "Project directory is missing or inaccessible.") from None


def _verify(root: Path, identity: str) -> str:
    if _identity(root) != identity:
        raise HTTPException(422, "This directory changed. Disconnect and reconnect the project.")
    result = _git(root, "rev-parse", "--show-toplevel", "--absolute-git-dir", "--verify", "HEAD")
    parts = result.rstrip(b"\n").split(b"\n")
    if len(parts) != 3 or parts[:2] != [os.fsencode(root), os.fsencode(root / ".git")]:
        raise HTTPException(422, "Choose a Git root with an existing commit.")
    return parts[2].decode("ascii")[:10]


def require_project_target(path: str, *, root_only: bool = False) -> Path:
    """Resolve before authorizing; use the returned path when starting the run."""
    denied = HTTPException(403, "Choose an available project registered by the workspace owner.")
    try:
        if not path.strip() or not Path(path).is_absolute():
            raise denied
        target = Path(path).resolve(strict=True)
        if not (target.is_file() or target.is_dir()):
            raise denied
        with get_conn() as conn:
            projects = conn.execute("SELECT path, identity FROM projects").fetchall()
        for item in projects:
            root = Path(item["path"])
            if (root_only and target != root) or not target.is_relative_to(root):
                continue
            if any(p.startswith(".") for p in target.relative_to(root).parts):
                continue
            _verify(root, item["identity"])
            return target
    except (HTTPException, OSError, ValueError, RuntimeError):
        raise denied from None
    raise denied


def _describe(row: dict, brief: bool = False) -> dict:
    root = Path(row["path"])
    result = {
        "id": row["id"], "name": row["name"], "path": row["path"],
        "source": "github" if row["remote"] else "local", "remote": row["remote"],
        "available": False, "commit": "", "branch": "", "summary": "", "dirty": None, "error": "",
    }
    try:
        result["commit"] = _verify(root, row["identity"])
        if not brief:
            status = _git(
                root, "status", "--porcelain=v2", "--branch", "--no-ahead-behind",
                "--ignore-submodules=all", "--untracked-files=normal",
            ).decode(errors="replace").splitlines()
            result["branch"] = next(
                (s.removeprefix("# branch.head ") for s in status if s.startswith("# branch.head ")),
                "",
            )
            result["dirty"] = any(not s.startswith("# ") for s in status)
            result["summary"] = _git(
                root, "log", "-1", "--no-show-signature", "--format=%s", "HEAD", "--"
            ).decode(errors="replace").strip()[:180]
        result["available"] = True
    except HTTPException as error:
        result["error"] = error.detail
    return result


def _name(name: str) -> str:
    value = name.strip()
    if not value or not value.isprintable() or len(value) > 80:
        raise HTTPException(422, "Enter a project name of 1–80 printable characters.")
    return value


def _register(root: Path, name: str, remote: str | None = None) -> dict:
    item = {
        "id": new_id(), "path": str(root), "identity": _identity(root),
        "name": _name(name), "remote": remote,
    }
    result = _describe(item)
    if not result["available"]:
        raise HTTPException(422, result["error"])
    try:
        with get_conn() as conn:
            conn.execute(
                "INSERT INTO projects (id, name, path, identity, remote) "
                "VALUES (:id, :name, :path, :identity, :remote)", item,
            )
    except sqlite3.IntegrityError:
        raise HTTPException(409, "This repository is already connected.") from None
    return result


def _clone(request: AddProject) -> dict:
    match = re.fullmatch(
        r"https://github\.com/([a-zA-Z0-9][a-zA-Z0-9-]{0,38})/([\w.-]{1,104})/?",
        request.url.strip(), re.ASCII,
    )
    if not match:
        raise HTTPException(422, "Use a public https://github.com/owner/repository URL.")
    owner, slug = match.groups()
    slug = slug.removesuffix(".git")
    if slug in ("", ".", "..") or len(slug) > 100:
        raise HTTPException(422, "Invalid GitHub repository name.")
    name = _name(request.name.strip() or slug[:80])
    url = f"https://github.com/{owner}/{slug}"
    with get_conn() as conn:
        if conn.execute("SELECT 1 FROM projects WHERE remote = ?", (url,)).fetchone():
            raise HTTPException(409, "This GitHub repository is already connected.")

    base = Path(os.getenv("LOOPFORGE_PROJECTS_DIR", Path.home() / ".local/share/loopforge/projects"))
    if not base.is_absolute() or base.is_symlink():
        raise HTTPException(503, "Configure an absolute, dedicated LOOPFORGE_PROJECTS_DIR.")
    try:
        base.mkdir(parents=True, mode=0o700, exist_ok=True)
        if os.name == "posix" and (base.stat().st_uid != os.getuid() or base.stat().st_mode & 0o022):
            raise HTTPException(503, "Use a private projects directory owned by this service.")
        check_workspace(base)
        root = Path(tempfile.mkdtemp(prefix=slug + "-", dir=base.resolve()))
    except (OSError, RuntimeError, ValueError):
        raise HTTPException(503, "Cannot create the server's projects directory.") from None

    try:
        _git(
            root, "clone", "--depth=1", "--single-branch", "--no-tags", "--no-checkout",
            "--no-recurse-submodules", "--template=", "--", url + ".git", ".", clone=True,
        )
        # Inspect the expanded tree before writing anything into the checkout.
        tree = _git(root, "ls-tree", "-rlz", "HEAD")
        if not tree:
            raise HTTPException(422, "Choose a repository with tracked files.")
        size = 0
        for count, entry in enumerate(tree.rstrip(b"\0").split(b"\0"), 1):
            mode, _, _, length = entry.split(b"\t", 1)[0].split()
            if mode not in (b"100644", b"100755"):
                raise HTTPException(422, "GitHub import does not support links or submodules.")
            size += int(length)
            if count > _MAX_FILES or size > _MAX_BYTES:
                raise HTTPException(413, "Import supports up to 20,000 files and 160 MiB.")
        _git(root, "read-tree", "HEAD")
        _git(root, "checkout-index", "--all", "--index")
        return _register(root, name, url)
    except BaseException:
        # Only this newly allocated checkout is ours to remove. Never touch a connected path.
        shutil.rmtree(root)
        raise


@router.get("")
def projects(brief: bool = False) -> list[dict]:
    with get_conn() as conn:
        rows = conn.execute("SELECT * FROM projects ORDER BY rowid DESC").fetchall()
    return [_describe(row, brief) for row in rows]


@router.post("", status_code=201)
def add_project(request: AddProject) -> dict:
    path = request.path.strip()
    if bool(path) == bool(request.url.strip()):
        raise HTTPException(422, "Choose one local project or public GitHub URL.")
    if path:
        if not Path(path).is_absolute():
            raise HTTPException(422, "Enter an absolute path on the LoopForge server.")
        try:
            root = Path(path).resolve(strict=True)
        except (ValueError, OSError, RuntimeError):
            raise HTTPException(422, "Project directory is missing or inaccessible.") from None
        return _register(root, request.name.strip() or root.name[:80])
    if not _clone_slot.acquire(blocking=False):
        raise HTTPException(409, "Another project is being cloned. Try again shortly.")
    try:
        return _clone(request)
    finally:
        _clone_slot.release()


@router.patch("/{project_id}")
def rename_project(project_id: str, request: RenameProject) -> dict:
    with get_conn() as conn:
        if not conn.execute(
            "UPDATE projects SET name=? WHERE id=?", (_name(request.name), project_id)
        ).rowcount:
            raise HTTPException(404, "Project is no longer connected.")
        row = conn.execute("SELECT * FROM projects WHERE id=?", (project_id,)).fetchone()
    return _describe(row)


@router.delete("/{project_id}")
def disconnect_project(project_id: str) -> dict:
    with get_conn() as conn:
        if not conn.execute("DELETE FROM projects WHERE id=?", (project_id,)).rowcount:
            raise HTTPException(404, "Project is no longer connected.")
    return {"id": project_id, "disconnected": True}
