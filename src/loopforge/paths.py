"""Private files are deliberately separate from the project and its run database."""

import os
from pathlib import Path


def state_dir() -> Path:
    directory = Path(os.environ.get("LOOPFORGE_HOME") or "~/.config/loopforge").expanduser()
    if not directory.is_absolute() or directory.is_symlink():
        raise RuntimeError("LOOPFORGE_HOME must be an absolute, private directory.")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = directory.stat()
    if os.name == "posix" and (info.st_uid != os.getuid() or info.st_mode & 0o077):
        raise RuntimeError("Use a private LOOPFORGE_HOME owned by this user with mode 0700.")
    return directory.resolve()


def check_workspace(path: str | Path) -> None:
    target = Path(path).resolve()
    private = state_dir()
    if target.is_relative_to(private) or private.is_relative_to(target):
        raise ValueError("Select a project that does not contain LoopForge private settings.")


def child_env() -> dict[str, str]:
    """Do not pass server credentials to checks, Git or CLI executors."""
    return {
        name: value for name, value in os.environ.items()
        if not name.upper().startswith("LOOPFORGE_")
        and not name.upper().endswith(("_KEY", "_TOKEN", "_SECRET", "_PASSWORD"))
    }
