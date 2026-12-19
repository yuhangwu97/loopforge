"""Dashboard endpoints for the same YAML contract and runner used by the CLI."""

from __future__ import annotations

import asyncio
from pathlib import Path

import yaml
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, Field

from loopforge.deliveries import DecisionRef, Id, Input
from loopforge.llm.providers.cli import COMMANDS, executable
from loopforge.paths import check_workspace
from loopforge.planner import PlanRequest, draft
from loopforge.projects import require_project_target
from loopforge.sandbox import sandbox_status
from loopforge.worker import get_worker
from loopforge.workflow import CheckStep, Workflow, WorkflowEngine

router = APIRouter(prefix="/api/v1/workflows")


class ImportSpec(BaseModel):
    yaml_text: str = Field(max_length=262144)


class KnowledgeRef(Input):
    id: Id
    version: int = Field(ge=1)


class RunSpec(BaseModel):
    workflow: Workflow
    target: str = Field(min_length=1)
    include: list[str] = Field(default_factory=list)
    resume: str | None = None
    delivery_id: str | None = Field(default=None, min_length=1, max_length=64)
    source_decision: DecisionRef | None = None
    knowledge_refs: list[KnowledgeRef] = Field(default_factory=list, max_length=3)


@router.get("/sandbox")
def check_sandbox() -> dict[str, str]:
    return {"status": sandbox_status()}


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


@router.post("/plan")
async def plan(req: PlanRequest):
    """Build an owner-only draft. Starting it is a separate, explicit request."""
    return await draft(req)


@router.post("/run", status_code=201)
async def run(req: RunSpec, request: Request):
    if not req.target.strip():
        raise HTTPException(422, "Choose a Git repository root")
    target = Path(req.target)
    if (req.delivery_id or req.source_decision or req.knowledge_refs) and (
        request.state.member["role"] != "owner"
    ):
        raise HTTPException(403, "This action requires the workspace owner.")
    if request.state.member["role"] == "operator":
        spec = req.workflow
        if (
            not spec.sandbox or req.include or req.resume or spec.agents or spec.rework
            or spec.timeout > 300 or len(spec.steps) > 20
            or not all(isinstance(step, CheckStep) for step in spec.steps)
        ):
            raise HTTPException(
                403, "Operators can run up to 20 Docker Check steps (300s each) "
                "on registered projects, without extra files, models or retries."
            )
        target = await asyncio.to_thread(require_project_target, req.target, root_only=True)
    try:
        check_workspace(target)
        engine = await asyncio.to_thread(
            WorkflowEngine,
            req.workflow,
            target,
            req.resume,
            tuple(req.include),
            web=True,
            knowledge_refs=[ref.model_dump() for ref in req.knowledge_refs],
        )
        run_id = get_worker().run_in_process(
            engine, delivery_id=req.delivery_id,
            source_decision=req.source_decision.model_dump() if req.source_decision else None,
        )
    except (OSError, ValueError, RuntimeError) as exc:
        raise HTTPException(422, str(exc)) from exc
    return {"id": run_id}
