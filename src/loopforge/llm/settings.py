"""Private executor settings shared by the dashboard, CLI and individual workers."""

from __future__ import annotations

import json
import os
import re
import stat
from contextlib import contextmanager
from dataclasses import asdict, dataclass, field
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock

from loopforge.llm.providers.cli import COMMANDS
from loopforge.paths import state_dir

API_KEYS = {
    "anthropic": "ANTHROPIC_API_KEY",
    "openai": "OPENAI_API_KEY",
    "deepseek": "DEEPSEEK_API_KEY",
}
BUILTIN_MODELS = (*COMMANDS, "deepseek-chat", "claude-sonnet-5", "gpt-4o")
_MODEL = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9._-]*(?:[/:][a-zA-Z0-9][a-zA-Z0-9._-]*)*")
_write_lock = Lock()


class SettingsError(RuntimeError):
    """Safe to show to the user. Never include settings contents or paths."""


def model_provider(model: str) -> str | None:
    runner = model.partition(":")[0]
    if runner in COMMANDS:
        return runner
    if model.startswith(("claude", "anthropic")):
        return "anthropic"
    if model.startswith("deepseek"):
        return "deepseek"
    if model.startswith(("gpt", "o1", "o3", "openai")):
        return "openai"
    return None


def valid_model(model: str) -> bool:
    return bool(
        isinstance(model, str)
        and 0 < len(model) <= 128
        and _MODEL.fullmatch(model)
        and not re.search(r"(^|[:/])sk-", model, re.IGNORECASE)
        and model_provider(model)
    )


def valid_key(key: str) -> bool:
    return isinstance(key, str) and bool(re.fullmatch(r"[!-~]{1,4096}", key))


@dataclass
class ExecutorSettings:
    models: list[str] = field(default_factory=list)
    selected: str = ""
    keys: dict[str, str] = field(default_factory=dict, repr=False)

    def key(self, provider: str) -> str:
        return self.keys.get(provider) or os.getenv(API_KEYS[provider], "").strip()

    def key_source(self, provider: str) -> str:
        if provider in self.keys:
            return "saved"
        return "environment" if self.key(provider) else "unset"

    def public_model(self, model: str) -> bool:
        # In particular, never treat a key accidentally pasted into LOOPFORGE_MODEL as a label.
        return valid_model(model) and all(
            model not in (self.keys.get(p), os.getenv(var)) for p, var in API_KEYS.items()
        )

    @property
    def environment_model(self) -> str:
        value = os.getenv("LOOPFORGE_MODEL", "claude-sonnet-5")
        return value if self.public_model(value) else ""

    @property
    def default(self) -> str:
        return self.selected or self.environment_model

    @property
    def choices(self) -> list[str]:
        catalog = [*BUILTIN_MODELS, *self.models, self.environment_model, self.selected]
        return list(dict.fromkeys(model for model in catalog if model))


def load_settings() -> ExecutorSettings:
    try:
        path = state_dir() / "executors.json"
        try:
            info = path.lstat()
        except FileNotFoundError:
            return ExecutorSettings()
        if not stat.S_ISREG(info.st_mode) or (
            os.name == "posix" and (info.st_uid != os.getuid() or info.st_mode & 0o077)
        ):
            raise SettingsError("Executor settings must be a private regular file (0600).")
        config = ExecutorSettings(**json.loads(path.read_text(encoding="utf-8")))
        if (
            not isinstance(config.keys, dict)
            or any(k not in API_KEYS or not valid_key(v) for k, v in config.keys.items())
            or not isinstance(config.models, list)
            or not all(config.public_model(m) for m in config.models)
            or (config.selected != "" and not config.public_model(config.selected))
        ):
            raise SettingsError("Invalid executor settings. Check the private settings file.")
        return config
    except (OSError, TypeError, ValueError, RecursionError):
        raise SettingsError("Cannot read the private executor settings file.") from None


def default_model() -> str:
    return load_settings().default


@contextmanager
def edit_settings():
    """Only the web process writes settings. Workers always read a complete snapshot."""
    with _write_lock:
        config = load_settings()
        yield config
        temp: Path | None = None
        try:
            directory = state_dir()
            with NamedTemporaryFile(
                mode="w", dir=directory, encoding="utf-8", delete=False
            ) as out:
                temp = Path(out.name)
                json.dump(asdict(config), out)
                out.flush()
                os.fsync(out.fileno())
            os.replace(temp, directory / "executors.json")
        except OSError:
            raise SettingsError("Cannot save the private executor settings file.") from None
        finally:
            if temp:
                temp.unlink(missing_ok=True)
