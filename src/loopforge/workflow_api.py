"""Dashboard endpoints for the same YAML contract and runner used by the CLI."""

from __future__ import annotations

import asyncio
from pathlib import Path

import yaml
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from loopforge.db import save_loop
from loopforge.llm.providers.cli import COMMANDS, executable
from loopforge.worker import get_worker
from loopforge.workflow import Workflow, WorkflowEngine

router = APIRouter(prefix="/api/v1/workflows")


class ImportSpec(BaseModel):
    yaml_text: str = Field(max_length=262144)


class RunSpec(BaseModel):
    workflow: Workflow
    target: str = Field(min_length=1)
    include: list[str] = Field(default_factory=list)
    resume: str | None = None


@router.get("/runners")
async def runners():
    return {name: bool(executable(name)) for name in COMMANDS}


@router.post("/import")
async def import_yaml(req: ImportSpec):
    try:
        return Workflow.parse_yaml(req.yaml_text).model_dump(exclude_none=True)
    except (ValueError, yaml.YAMLError, RecursionError) as exc:
        raise HTTPException(422, str(exc)[:1000]) from exc


@router.post("/validate")
async def validate(workflow: Workflow):
    return {
        "yaml_text": yaml.safe_dump(
            workflow.model_dump(exclude_none=True),
            allow_unicode=True,
            sort_keys=False,
        )
    }


@router.post("/run", status_code=201)
async def run(req: RunSpec):
    if not req.target.strip():
        raise HTTPException(422, "Choose a Git repository root")
    try:
        engine = await asyncio.to_thread(
            WorkflowEngine,
            req.workflow,
            Path(req.target),
            req.resume,
            tuple(req.include),
            web=True,
        )
    except (OSError, ValueError, RuntimeError) as exc:
        raise HTTPException(422, str(exc)) from exc
    save_loop(engine.state)
    get_worker().run_in_process(engine)
    return {"id": engine.state.id}
