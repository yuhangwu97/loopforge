"""FastAPI server — REST API for LoopForge."""

from __future__ import annotations

import asyncio
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles
from sse_starlette.sse import EventSourceResponse

from loopforge import __version__
from loopforge.db import delete_loop, init_db, list_loops, load_loop, save_loop
from loopforge.demo import DemoEngine
from loopforge.models import (
    CreateLoopRequest,
    LoopState,
    LoopStatus,
    LoopSummary,
    ReviewDecision,
    StrategyInfo,
)
from loopforge.readiness import Environment, Preflight, environment, preflight
from loopforge.strategy.registry import list_strategies
from loopforge.worker import get_worker
from loopforge.workflow_api import router as workflows


@asynccontextmanager
async def lifespan(app):
    init_db()
    try:
        yield
    finally:
        await get_worker().shutdown()


app = FastAPI(
    lifespan=lifespan,
    title="LoopForge",
    description="AI-powered engineering loop engine",
    version=__version__,
)


app.include_router(workflows)
app.mount(
    "/assets",
    StaticFiles(directory=os.path.join(os.path.dirname(__file__), "dashboard")),
    name="assets",
)

# ── Health ───────────────────────────────────────────────────────────


@app.get("/health")
async def health():
    return {"status": "ok", "version": __version__}


# ── Dashboard ─────────────────────────────────────────────────────────


@app.get("/", response_class=HTMLResponse)
def dashboard():
    dashboard_path = os.path.join(os.path.dirname(__file__), "dashboard", "index.html")
    with open(dashboard_path) as f:
        return f.read()


# ── Strategies ───────────────────────────────────────────────────────


@app.get("/api/v1/strategies")
async def get_strategies() -> list[StrategyInfo]:
    return [
        StrategyInfo(name=s["name"], description=s["description"], version=__version__)
        for s in list_strategies()
    ]


# ── Loops CRUD ───────────────────────────────────────────────────────


@app.get("/api/v1/environment")
def get_environment() -> Environment:
    """Report local commands and key presence without contacting any providers."""
    return environment()


@app.post("/api/v1/loops/preflight")
def check_loop(req: CreateLoopRequest) -> Preflight:
    """Inspect a task on this host without starting it or running its command."""
    return preflight(req.config)


@app.post("/api/v1/loops", status_code=201)
async def create_loop(req: CreateLoopRequest) -> dict:
    state = LoopState(config=req.config)
    save_loop(state)

    # Start running in background
    worker = get_worker()
    await worker.start_loop(state)

    return {"id": state.id, "status": state.status.value}


@app.post("/api/v1/demo", status_code=201)
async def demo() -> dict:
    engine = DemoEngine()
    save_loop(engine.state)
    get_worker().run_in_process(engine)
    return {"id": engine.state.id}


@app.post("/api/v1/loops/{loop_id}/review")
async def review_loop(loop_id: str, decision: ReviewDecision) -> dict:
    if not get_worker().review(loop_id, decision):
        raise HTTPException(409, "This edit is no longer awaiting approval")
    return {"approved": decision.approve}


@app.get("/api/v1/loops")
async def get_loops(status: str | None = None) -> list[LoopSummary]:
    summaries = []
    for row in list_loops():
        active = get_worker().active(row["id"])
        if active:
            row.update(
                status=active.status,
                current_round=active.current_round,
                best_score=active.best_score,
                total_tokens=active.total_tokens,
            )
            if active.pending_review:
                row["review_available"] = True
                row["last_action"] = active.pending_review.goal
            elif active.config.strategy == "workflow":
                row["last_action"] = active.config.metadata.get("current_step", "")
        if not status or status == row["status"]:
            summaries.append(LoopSummary(**row))
    return summaries


@app.get("/api/v1/loops/{loop_id}")
async def get_loop(loop_id: str) -> LoopState:
    state = get_worker().active(loop_id) or load_loop(loop_id)
    if not state:
        raise HTTPException(404, "Loop not found")
    return state


@app.post("/api/v1/loops/{loop_id}/pause")
async def pause_loop(loop_id: str) -> dict:
    worker = get_worker()
    worker.pause_loop(loop_id)
    return {"status": "paused"}


@app.post("/api/v1/loops/{loop_id}/resume")
async def resume_loop(loop_id: str) -> dict:
    worker = get_worker()
    worker.resume_loop(loop_id)
    return {"status": "resumed"}


@app.post("/api/v1/loops/{loop_id}/stop")
async def stop_loop(loop_id: str) -> dict:
    worker = get_worker()
    worker.cancel_loop(loop_id)
    return {"status": "cancelled"}


@app.delete("/api/v1/loops/{loop_id}")
async def remove_loop(loop_id: str) -> dict:
    worker = get_worker()
    if worker.active(loop_id):
        raise HTTPException(409, "Stop the task before deleting it")
    delete_loop(loop_id)
    return {"status": "deleted"}


# ── Events (SSE) ─────────────────────────────────────────────────────


@app.get("/api/v1/loops/{loop_id}/events")
async def loop_events(loop_id: str) -> EventSourceResponse:
    worker = get_worker()
    state = await get_loop(loop_id)
    if state.status in (LoopStatus.DONE, LoopStatus.FAILED, LoopStatus.CANCELLED):

        async def finished():
            yield {"event": "loop_done", "data": state.model_dump_json()}

        return EventSourceResponse(finished())
    queue = worker.get_queue(loop_id)

    async def event_stream():
        while True:
            try:
                event = await asyncio.wait_for(queue.get(), timeout=30)
                yield {
                    "event": event.event,
                    "data": event.model_dump_json(),
                }
                if event.event == "loop_done":
                    return
            except asyncio.TimeoutError:
                yield {"event": "ping", "data": "{}"}

    return EventSourceResponse(event_stream())


# ── GitHub Webhook ────────────────────────────────────────────────────


@app.post("/api/v1/webhook/github")
async def github_webhook(request: dict):
    """Handle GitHub webhook events (PR open, sync, etc.)."""
    event_type = request.get("action", "unknown")
    pr = request.get("pull_request", {})

    if event_type not in ("opened", "synchronize", "reopened"):
        return {"status": "ignored", "event": event_type}

    repo_name = request.get("repository", {}).get("full_name", "unknown")
    pr_number = pr.get("number", 0)
    branch = pr.get("head", {}).get("ref", "")

    # Create a fix loop for this PR
    from loopforge.models import Constraints, LoopConfig, LoopState, TargetSpec

    config = LoopConfig(
        name=f"pr-{repo_name}-#{pr_number}",
        strategy="fix",
        target=TargetSpec(path=f"/tmp/loopforge_pr/{repo_name}/{pr_number}", language="auto"),
        constraints=Constraints(
            max_rounds=5,
            evaluation="python3 -m pytest",
            threshold=0.9,
        ),
        llm_model=os.getenv("LOOPFORGE_MODEL", "deepseek-chat"),
    )

    state = LoopState(config=config)
    save_loop(state)

    worker = get_worker()
    await worker.start_loop(state)

    return {
        "status": "created",
        "loop_id": state.id,
        "repo": repo_name,
        "pr": pr_number,
        "branch": branch,
    }
