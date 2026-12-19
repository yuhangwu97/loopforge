"""Explicit retry of an immutable failed run. Approval IDs never survive a restart."""

from __future__ import annotations

import asyncio
from pathlib import Path

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, Field

from loopforge import db
from loopforge.demo import DemoEngine
from loopforge.engine import LoopEngine
from loopforge.models import LoopState, LoopStatus
from loopforge.paths import check_workspace
from loopforge.readiness import BUILTINS, preflight
from loopforge.worker import get_worker
from loopforge.workflow import Workflow, WorkflowEngine

router = APIRouter(prefix="/api/v1/loops")


class RetryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    confirm: bool = Field(strict=True)


def _prepare(previous: LoopState) -> LoopEngine:
    if previous.web_kind == "demo":
        return DemoEngine()

    config = previous.config.model_copy(deep=True)
    target = Path(config.target.path)
    if not target.is_absolute():
        raise ValueError("Original working directory unknown. Start a new task with an absolute path.")
    check_workspace(target)
    if config.strategy == "workflow":
        meta = config.metadata
        if not meta.get("workflow") or previous.web_kind not in (None, "workflow"):
            raise ValueError("This run does not have a workflow checkpoint.")
        spec = Workflow.model_validate(meta["workflow"])
        if spec.sandbox != config.constraints.sandbox:
            raise ValueError("The original check environment changed. Start a new workflow.")
        # WorkflowEngine verifies the original repository and complete workflow fingerprint.
        return WorkflowEngine(
            spec, target, previous.id, tuple(meta.get("include", [])), web=True,
            knowledge_refs=meta.get("knowledge_refs") if previous.web_kind == "workflow" else None,
        )

    if config.strategy not in BUILTINS or config.llm_model == "offline":
        raise ValueError("Only built-in task strategies support a retry with approval.")
    # Re-evaluate current files from the beginning. Do not reapply an old single-task diff.
    config.constraints.require_approval = True
    config.constraints.allow_git_commit = False
    report = preflight(config)
    if report.errors:
        raise ValueError(" ".join(report.errors))
    return LoopEngine(LoopState(config=config))


@router.post("/{loop_id}/retry")
async def retry(loop_id: str, decision: RetryRequest) -> dict:
    """Start one confirmed successor, reusing its ID after an uncertain response."""
    if not decision.confirm:
        raise HTTPException(422, "Review and confirm the original commands before retrying.")
    previous = db.load_loop(loop_id)
    if previous is None:
        raise HTTPException(404, "Loop not found")
    if previous.status != LoopStatus.FAILED or get_worker().active(loop_id):
        raise HTTPException(409, "Only failed or interrupted runs can be retried.")
    if previous.retried_as:
        return {"id": previous.retried_as, "reused": True}
    try:
        engine = await asyncio.to_thread(_prepare, previous)
        engine.state.retry_of = previous.id
        run_id = get_worker().run_in_process(engine)
    except (ValueError, OSError, RuntimeError) as exc:
        raise HTTPException(422, str(exc)) from exc
    return {"id": run_id, "reused": run_id != engine.state.id}
