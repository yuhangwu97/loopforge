"""Dashboard executor catalog. Only status and validated model IDs leave the server."""

from __future__ import annotations

import json
from contextlib import contextmanager

from fastapi import APIRouter, HTTPException, Request

from loopforge.llm.providers.cli import COMMANDS, executable
from loopforge.llm.settings import (
    API_KEYS,
    ExecutorSettings,
    SettingsError,
    edit_settings,
    load_settings,
    model_provider,
    valid_key,
)

router = APIRouter(prefix="/api/v1/executors")


def catalog(config: ExecutorSettings) -> dict:
    runners = {name: bool(executable(name)) for name in COMMANDS}
    sources = {name: config.key_source(name) for name in API_KEYS}
    models = []
    for model in config.choices:
        provider = model_provider(model)
        if provider is None:
            continue
        models.append(
            {
                "id": model,
                "provider": provider,
                "available": runners.get(provider, sources.get(provider, "unset") != "unset"),
                "custom": model in config.models,
            }
        )
    return {
        "default_model": config.default,
        "default_saved": bool(config.selected),
        "models": models,
        "runners": runners,
        "keys": sources,
    }


@contextmanager
def _settings_errors():
    try:
        yield
    except SettingsError as exc:
        raise HTTPException(503, str(exc)) from None


async def _field(request: Request, name: str) -> str:
    # FastAPI's standard 422 responses can include the original input. Parse these
    # small requests directly so even malformed credential bodies stay private.
    if request.headers.get("content-type", "").partition(";")[0].strip() != "application/json":
        raise HTTPException(415, "Expected application/json.")
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > 8192:
            raise HTTPException(413, "Settings request too large.")
        body.extend(chunk)
    try:
        data = json.loads(body)
    except (ValueError, RecursionError):
        raise HTTPException(422, "Invalid settings request.") from None
    if not isinstance(data, dict) or set(data) != {name} or not isinstance(data[name], str):
        raise HTTPException(422, "Provide a single text field named " + name + ".")
    return data[name].strip()


@router.get("")
def get_executors() -> dict:
    with _settings_errors():
        return catalog(load_settings())


@router.post("/models", status_code=201)
async def add_model(request: Request) -> dict:
    model = await _field(request, "id")
    with _settings_errors(), edit_settings() as config:
        if not config.public_model(model):
            raise HTTPException(422, "Use an API model ID, codex:model or claude-code:model.")
        if model in config.choices:
            raise HTTPException(409, "That model is already listed.")
        if len(config.models) >= 100:
            raise HTTPException(409, "Remove a custom model before adding another.")
        config.models.append(model)
        return catalog(config)


@router.delete("/models")
def remove_model(id: str) -> dict:
    with _settings_errors(), edit_settings() as config:
        if id not in config.models:
            raise HTTPException(404, "Custom model not found.")
        if id == config.default or id == config.environment_model:
            raise HTTPException(409, "Choose a different default and check LOOPFORGE_MODEL first.")
        config.models.remove(id)
        return catalog(config)


@router.put("/default")
async def set_default(request: Request) -> dict:
    model = await _field(request, "id")
    with _settings_errors(), edit_settings() as config:
        if model not in config.choices:
            raise HTTPException(422, "Choose a listed executor.")
        config.selected = model
        return catalog(config)


@router.delete("/default")
def reset_default() -> dict:
    with _settings_errors(), edit_settings() as config:
        config.selected = ""
        return catalog(config)


@router.put("/keys/{provider}")
async def save_key(provider: str, request: Request) -> dict:
    if provider not in API_KEYS:
        raise HTTPException(404, "Unknown API provider.")
    key = await _field(request, "key")
    if not valid_key(key):
        raise HTTPException(422, "Enter a non-empty API key without spaces or line breaks.")
    with _settings_errors(), edit_settings() as config:
        if key in config.choices:
            raise HTTPException(422, "Provide an API key, not a model name.")
        config.keys[provider] = key
        return catalog(config)


@router.delete("/keys/{provider}")
def clear_key(provider: str) -> dict:
    if provider not in API_KEYS:
        raise HTTPException(404, "Unknown API provider.")
    with _settings_errors(), edit_settings() as config:
        config.keys.pop(provider, None)
        return catalog(config)
