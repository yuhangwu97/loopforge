"""Local setup and task checks. No commands, inference, or database writes."""

from __future__ import annotations

import os
import re
import shutil
from pathlib import Path

from pydantic import BaseModel, Field

from loopforge import __version__
from loopforge.llm.client import model_provider
from loopforge.llm.providers.cli import COMMANDS, CLIProvider, executable
from loopforge.models import LoopConfig
from loopforge.strategy.registry import list_strategies

BUILTINS = {"fix", "generate", "review", "refactor", "optimize"}
API_KEYS = {
    "anthropic": "ANTHROPIC_API_KEY",
    "openai": "OPENAI_API_KEY",
    "deepseek": "DEEPSEEK_API_KEY",
}


class Environment(BaseModel):
    version: str
    default_model: str
    git: bool
    docker: bool
    runners: dict[str, bool]
    api_keys: dict[str, bool]


class Preflight(BaseModel):
    errors: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)


def environment() -> Environment:
    model = os.getenv("LOOPFORGE_MODEL", "claude-sonnet-5")
    # Keep accidental paths and arbitrary configuration strings out of the dashboard.
    if (
        not model_provider(model)
        or not re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9./:_-]*", model)
        or ":/" in model
        or any(model == os.getenv(key) for key in API_KEYS.values())
    ):
        model = ""
    return Environment(
        version=__version__,
        default_model=model,
        git=bool(shutil.which("git")),
        docker=bool(shutil.which("docker")),
        runners={name: bool(executable(name)) for name in COMMANDS},
        api_keys={name: bool(os.getenv(key, "").strip()) for name, key in API_KEYS.items()},
    )


def _check_target(path: str, report: Preflight) -> None:
    if not path.strip():
        report.errors.append("Enter an existing file or directory on the LoopForge host.")
        return
    try:
        target = Path(path).resolve(strict=True)
        directory = target.is_dir()
        if not (directory or target.is_file()):
            report.errors.append("Choose a regular file or a directory.")
            return
        if not os.access(target, os.R_OK | (os.X_OK if directory else 0)):
            report.errors.append("Give LoopForge read access to the target or choose another.")
        if not os.access(target if directory else target.parent, os.W_OK | os.X_OK):
            report.warnings.append("The target directory may not allow edits.")
    except (OSError, ValueError, RuntimeError):
        report.errors.append(
            "Cannot access the target. Use a full path on the LoopForge host, without ~."
        )


def _check_model(config: LoopConfig, env: Environment, report: Preflight) -> None:
    model = config.llm_model or env.default_model
    provider = model_provider(model)
    missing = ""
    if provider is None:
        report.errors.append(
            "Choose codex, claude-code, or a supported Anthropic, DeepSeek or OpenAI model."
        )
    elif provider in COMMANDS:
        try:
            # Use the runner's own override validation. Building argv never runs the CLI.
            CLIProvider(provider)._args(model)
        except RuntimeError:
            binary = COMMANDS[provider]
            missing = (
                f"Model calls need {binary}. Add it to PATH or set LOOPFORGE_{binary.upper()}_BIN."
            )
        except ValueError:
            report.errors.append(f"Use {provider} or {provider}:model-id.")
    elif not env.api_keys[provider]:
        missing = (
            f"Model calls need {API_KEYS[provider]}. Set it and restart LoopForge "
            "or select another model."
        )

    if not missing:
        return
    if config.strategy == "fix" and not config.metadata.get("feedback"):
        report.warnings.append(
            missing + " Fix can finish without a model only if the first check passes."
        )
    elif config.strategy not in BUILTINS:
        report.warnings.append(missing)
    else:
        report.errors.append(missing)


def preflight(config: LoopConfig) -> Preflight:
    report = Preflight()
    env = environment()
    if not config.name.strip():
        report.errors.append("Enter a task name.")
    if config.strategy not in {s["name"] for s in list_strategies()}:
        report.errors.append("Select an installed strategy.")
    elif config.strategy not in BUILTINS and (
        config.constraints.require_approval or config.constraints.sandbox
    ):
        report.warnings.append("Check that this plugin supports approvals and sandbox checks.")
    _check_model(config, env, report)
    _check_target(config.target.path, report)
    if not config.constraints.evaluation.strip() or "\x00" in config.constraints.evaluation:
        report.errors.append("Enter a valid check command.")
    if config.constraints.sandbox:
        if not env.docker:
            report.errors.append("Install the Docker CLI on the LoopForge host to use the sandbox.")
        else:
            report.warnings.append(
                "Confirm Docker is running and the sandbox image exists locally."
            )
    return report
