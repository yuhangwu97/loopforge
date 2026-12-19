"""Background worker — manages running loops.

Supports two backends:
- In-process (asyncio tasks) — always available, no external dependencies
- Celery + Redis — survives restarts, scales across workers
"""

from __future__ import annotations

import asyncio
import sqlite3
from pathlib import Path

from loopforge.db import load_loop, recover_interrupted, save_loop
from loopforge.demo import DemoEngine
from loopforge.engine import LoopEngine
from loopforge.models import LoopState, LoopStatus, ReviewDecision, ReviewRequest


class LoopWorker:
    """Manages background loop execution."""

    def __init__(self):
        self._engines: dict[str, LoopEngine] = {}
        self._tasks: dict[str, asyncio.Task] = {}
        self._queues: dict[str, asyncio.Queue] = {}
        self._pending: dict[str, asyncio.Future[bool | str]] = {}
        self._use_celery: bool | None = None

    @staticmethod
    def recover_interrupted() -> int:
        return recover_interrupted()

    @property
    def use_celery(self) -> bool:
        """Check if Celery+Redis is available."""
        if self._use_celery is None:
            try:
                from loopforge.celery_app import is_redis_available

                self._use_celery = is_redis_available()
            except (ImportError, ValueError, OSError):
                self._use_celery = False
        return self._use_celery

    def get_queue(self, loop_id: str) -> asyncio.Queue:
        if loop_id not in self._queues:
            self._queues[loop_id] = asyncio.Queue()
        return self._queues[loop_id]

    def active(self, loop_id: str) -> LoopState | None:
        engine = self._engines.get(loop_id)
        return engine.state if engine else None

    async def start_loop(self, state: LoopState):
        """Start executing a loop in the background.

        Dispatches to Celery if Redis is available, otherwise runs in-process.
        """
        if not state.config.constraints.require_approval and self.use_celery:
            await self._dispatch_celery(state)
        else:
            self.run_in_process(LoopEngine(state))

    async def _dispatch_celery(self, state: LoopState):
        """Send task to Celery worker."""
        from loopforge.celery_app import run_loop_task

        # Save state so the worker can load it
        save_loop(state)

        # Dispatch to Celery (non-blocking)
        run_loop_task.delay(state.id)

    def run_in_process(
        self, engine: LoopEngine, *, delivery_id: str | None = None,
        source_decision: dict[str, str] | None = None,
    ) -> str:
        """Run the loop in this process (fallback mode)."""
        from loopforge.workflow import WorkflowEngine

        state = engine.state
        loop_id = state.id
        state.managed = True
        if isinstance(engine, WorkflowEngine):
            state.web_kind = "workflow"
            state.retry_of = state.config.metadata.get("resumed_from")
        elif isinstance(engine, DemoEngine):
            state.web_kind = "demo"
        else:
            state.web_kind = "task"
            if state.config.target.path.strip():
                # A later service may be started from a different working directory.
                state.config.target.path = str(Path(state.config.target.path).absolute())
        try:
            save_loop(
                state, register_web=True, delivery_id=delivery_id, source_decision=source_decision
            )
        except sqlite3.IntegrityError:
            # Duplicate clicks and races across workers must not schedule a second execution.
            original = load_loop(state.retry_of) if state.retry_of else None
            if original and original.retried_as:
                return original.retried_as
            raise

        async def wait_for_review(request: ReviewRequest) -> bool | str:
            future = asyncio.get_running_loop().create_future()
            self._pending[loop_id] = future
            try:
                return await future
            finally:
                self._pending.pop(loop_id, None)

        engine.reviewer = wait_for_review
        engine.checkpoint = save_loop
        engine.event_queue = self.get_queue(loop_id)
        self._engines[loop_id] = engine

        task = asyncio.create_task(self._run_loop(engine, loop_id))
        self._tasks[loop_id] = task
        return loop_id

    def review(self, loop_id: str, decision: ReviewDecision) -> bool:
        state = self.active(loop_id)
        pending = self._pending.get(loop_id)
        if (
            not pending
            or pending.done()
            or not state
            or not state.pending_review
            or state.pending_review.id != decision.id
        ):
            return False
        if decision.feedback is not None:
            if (
                decision.approve
                or not state.pending_review.can_rework
                or not decision.feedback.strip()
            ):
                return False
            pending.set_result(decision.feedback.strip())
        else:
            pending.set_result(decision.approve)
        return True

    async def _run_loop(self, engine: LoopEngine, loop_id: str):
        """Run the loop and persist results."""
        state = engine.state
        try:
            await engine.run()
        except Exception as e:  # noqa: BLE001 - persist failures from background engines
            state.status = LoopStatus.FAILED
            state.errors.append(str(e))
        finally:
            try:
                save_loop(state)
            finally:
                self._engines.pop(loop_id, None)
                self._tasks.pop(loop_id, None)
                self._queues.pop(loop_id, None)

    def cancel_loop(self, loop_id: str, *, interrupted: bool = False):
        engine = self._engines.get(loop_id)
        if engine:
            pending = self._pending.get(loop_id)
            if (
                interrupted and pending and pending.done()
                and not pending.cancelled() and pending.result() is False
            ):
                return  # Do not turn an explicit rejection into a retryable interruption.
            engine.cancel(interrupted=interrupted)
            if pending and not pending.done():
                pending.set_result(False)
            elif (
                (
                    interrupted
                    or engine.state.config.strategy == "workflow"
                    or engine.state.config.constraints.sandbox
                )
                and engine.state.status != LoopStatus.IDLE
                and not self._tasks[loop_id].done()
            ):
                self._tasks[loop_id].cancel()

    async def shutdown(self):
        for loop_id in list(self._engines):
            self.cancel_loop(loop_id, interrupted=True)
        await asyncio.gather(*self._tasks.values(), return_exceptions=True)

    def pause_loop(self, loop_id: str):
        engine = self._engines.get(loop_id)
        if engine:
            engine.pause()

    def resume_loop(self, loop_id: str):
        engine = self._engines.get(loop_id)
        if engine:
            engine.resume()


# Global singleton
_worker: LoopWorker | None = None


def get_worker() -> LoopWorker:
    global _worker
    if _worker is None:
        _worker = LoopWorker()
    return _worker
