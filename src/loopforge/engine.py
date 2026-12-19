"""Core Loop Engine — orchestrates the Plan→Act→Evaluate→Decide cycle."""

from __future__ import annotations

import asyncio
import os
from collections.abc import Awaitable, Callable
from datetime import datetime

from loopforge import timeline
from loopforge.llm.client import get_llm
from loopforge.models import (
    Decision,
    LoopState,
    LoopStatus,
    ReviewRequest,
    RoundResult,
)
from loopforge.strategy.base import ActionPlan
from loopforge.strategy.edit import Edit, EditStrategy
from loopforge.strategy.registry import get_strategy


class LoopEngine:
    """Orchestrates one loop from IDLE to DONE/FAILED/CANCELLED."""

    def __init__(self, state: LoopState, *, llm=None):
        self.llm = llm
        self.on_keep: Callable[[ActionPlan, Edit], None] | None = None
        self.reviewer: Callable[[ReviewRequest], Awaitable[bool]] | None = None
        self.checkpoint: Callable[[LoopState], None] | None = None
        self.state = state
        self._cancel_event = asyncio.Event()
        self._interruption = False
        self._pause_event = asyncio.Event()
        self._pause_event.set()  # not paused initially
        self._event_queue: asyncio.Queue | None = None

    @property
    def event_queue(self) -> asyncio.Queue | None:
        return self._event_queue

    @event_queue.setter
    def event_queue(self, q: asyncio.Queue):
        self._event_queue = q

    def cancel(self, *, interrupted: bool = False):
        if not self._cancel_event.is_set():
            self._interruption = interrupted
        self._cancel_event.set()
        self.resume()

    def _finish_interruption(self):
        if self._interruption and self.state.status == LoopStatus.CANCELLED:
            self.state.interrupted = True
            self.state.status = LoopStatus.FAILED
            self.state.errors.append("Server shut down before this run finished.")

    def pause(self):
        self._pause_event.clear()

    def resume(self):
        self._pause_event.set()

    def _snapshot(self, target_path: str) -> dict[str, str]:
        """Save contents of all files under target_path."""
        snap = {}
        if not target_path:
            return snap
        if os.path.isfile(target_path):
            try:
                with open(target_path) as f:
                    snap[target_path] = f.read()
            except (OSError, UnicodeError):
                return snap
        elif os.path.isdir(target_path):
            for root, _, files in os.walk(target_path):
                for fn in files:
                    fpath = os.path.join(root, fn)
                    try:
                        with open(fpath) as f:
                            snap[fpath] = f.read()
                    except (OSError, UnicodeError):
                        continue
        return snap

    def _restore_snapshot(self, snap: dict[str, str]):
        """Write snapshot contents back to disk."""
        for fpath, content in snap.items():
            os.makedirs(os.path.dirname(fpath) or ".", exist_ok=True)
            with open(fpath, "w") as f:
                f.write(content)

    async def run(self) -> LoopState:
        state = self.state
        cfg = state.config
        try:
            llm = self.llm or get_llm(model=cfg.llm_model)
            strategy = get_strategy(cfg.strategy, llm=llm)
            if cfg.constraints.sandbox and not isinstance(strategy, EditStrategy):
                raise ValueError("Docker checks require a built-in strategy")
            if cfg.constraints.require_approval and (
                not isinstance(strategy, EditStrategy) or self.reviewer is None
            ):
                raise ValueError("Approval requires an interactive worker and a built-in strategy")

            while state.current_round < cfg.constraints.max_rounds:
                if not self._pause_event.is_set():
                    state.status = LoopStatus.PAUSED
                    with timeline.phase(state, "pause"):
                        await self._pause_event.wait()
                if self._cancel_event.is_set():
                    state.status = LoopStatus.CANCELLED
                    break
                state.current_round += 1
                state.status = LoopStatus.PLANNING
                state.updated_at = datetime.now().isoformat()
                if state.managed and self.checkpoint:
                    self.checkpoint(state)
                await self._emit("round_start", {"round": state.current_round})
                record = RoundResult(
                    round_number=state.current_round, plan="", started_at=state.updated_at
                )
                previous_tokens = llm.total_tokens
                try:
                    await self._round(strategy, record)
                finally:
                    record.tokens_used = llm.total_tokens - previous_tokens
                    state.total_tokens += record.tokens_used
                    record.finished_at = state.updated_at = datetime.now().isoformat()
                    state.rounds.append(record)

                if self._cancel_event.is_set():
                    state.status = LoopStatus.CANCELLED
                if state.status == LoopStatus.CANCELLED:
                    break
                if record.decision != Decision.BACKTRACK:
                    state.best_score = max(state.best_score, record.score)
                passed = (
                    record.exit_code in (None, 0)
                    and record.decision != Decision.BACKTRACK
                    and record.score >= cfg.constraints.threshold
                )
                if (
                    passed
                    or record.decision == Decision.STOP
                    or state.current_round >= cfg.constraints.max_rounds
                ):
                    if record.decision == Decision.CONTINUE:
                        record.decision = Decision.STOP
                    if not passed and isinstance(strategy, EditStrategy):
                        state.status = LoopStatus.FAILED
                        state.errors.append(
                            "Stopped before the check and score threshold were satisfied"
                        )
                    else:
                        state.status = LoopStatus.DONE
                if self.checkpoint:
                    self.checkpoint(state)
                await self._emit(
                    "round_end",
                    {
                        "round": state.current_round,
                        "score": record.score,
                        "best_score": state.best_score,
                        "decision": record.decision.value,
                        "exit_code": record.exit_code,
                        "tokens": record.tokens_used,
                    },
                )
                if state.status in (LoopStatus.DONE, LoopStatus.FAILED):
                    break
        except asyncio.CancelledError:
            state.status = LoopStatus.CANCELLED
            raise
        except Exception as exc:  # noqa: BLE001 - record arbitrary strategy or provider failures
            state.status = LoopStatus.FAILED
            state.errors.append(str(exc))
            await self._emit("error", {"round": state.current_round, "error": str(exc)})
        finally:
            self._finish_interruption()
            state.finished_at = state.updated_at = datetime.now().isoformat()
            await self._emit(
                "loop_done",
                {
                    "status": state.status.value,
                    "total_rounds": state.current_round,
                    "best_score": state.best_score,
                },
            )
        return state

    async def _round(self, strategy, record: RoundResult):
        state = self.state
        cfg = state.config
        number = state.current_round
        builtin = isinstance(strategy, EditStrategy)
        command = cfg.constraints.evaluation if builtin else ""
        with timeline.phase(state, "plan", command=command) as entry:
            plan = await strategy.plan(state)
            entry.detail = plan.goal[:1000]
        record.plan = "\n".join([plan.goal, *(f"- {s}" for s in plan.steps)])
        await self._emit("plan", {"round": number, "goal": plan.goal, "steps": plan.steps})
        if self._cancel_event.is_set():
            return

        if builtin:
            record.baseline_output = strategy.baseline.output[:5000]
            record.baseline_exit_code = strategy.baseline.code
            strategy.prepare(plan, state)
            if strategy.edit:
                record.diff = strategy.edit.diff(cfg.target)
                if cfg.constraints.require_approval:
                    state.status = LoopStatus.AWAITING_APPROVAL
                    state.pending_review = ReviewRequest(
                        goal=plan.goal,
                        diff=record.diff,
                        baseline_output=record.baseline_output,
                        baseline_exit_code=record.baseline_exit_code,
                    )
                    try:
                        with timeline.phase(state, "approval", name=plan.filepath or "") as event:
                            if state.managed and self.checkpoint:
                                # Persist evidence without a reusable approval ID.
                                snapshot = state.model_copy(update={"rounds": [*state.rounds, record]})
                                self.checkpoint(snapshot)
                            await self._emit("approval_required", {"round": number})
                            approved = await self.reviewer(state.pending_review)
                            timeline.reviewed(event, approved, self._cancel_event.is_set())
                    finally:
                        state.pending_review = None
                    record.review = "approved" if approved else "rejected"
                    if self._cancel_event.is_set():
                        record.review = "cancelled"
                    if not approved or self._cancel_event.is_set():
                        record.decision = Decision.STOP
                        state.status = LoopStatus.CANCELLED
                        return
        else:
            # Preserve the legacy snapshot contract for custom plugins.
            snapshot = self._snapshot(cfg.target.path)

        state.status = LoopStatus.ACTING
        state.updated_at = datetime.now().isoformat()
        action = "write" if builtin and strategy.edit else "unchanged" if builtin else "act"
        with timeline.phase(state, action, name=plan.filepath or "") as event:
            result = await strategy.act(plan, state)
            if not result.success:
                event.status = "failed"
                event.detail = (result.error or "")[:1000]
        record.actions = result.actions
        try:
            await self._emit(
                "act",
                {
                    "round": number,
                    "success": result.success,
                    "actions": [
                        {"desc": a.description, "tool": a.tool, "duration_ms": a.duration_ms}
                        for a in result.actions
                    ],
                },
            )
            if not result.success and result.error:
                state.errors.append(f"Round {number}: {result.error}")

            state.status = LoopStatus.EVALUATING
            state.updated_at = datetime.now().isoformat()
            verify = builtin and strategy.edit is not None
            with timeline.phase(
                state, "verify" if verify else "evaluate", command=command if verify else ""
            ) as event:
                evaluation = await strategy.evaluate(result, state)
                record.score = evaluation.score
                record.evaluation_output = evaluation.raw_output
                if builtin:
                    event.exit_code = record.exit_code = strategy.verified.code
                    if record.exit_code:
                        record.score = 0.0
                        event.status = "failed"
                        event.detail = evaluation.raw_output[:1000]

            state.status = LoopStatus.DECIDING
            state.updated_at = datetime.now().isoformat()
            record.decision = await strategy.decide(record.score, state.rounds, cfg.constraints)
            if (
                builtin
                and strategy.edit
                and (
                    evaluation.metrics.get("regressed")
                    or (record.baseline_exit_code == 0 and record.exit_code != 0)
                    or self._cancel_event.is_set()
                )
            ):
                record.decision = Decision.BACKTRACK
        except (Exception, asyncio.CancelledError):
            if builtin and strategy.edit:
                record.decision = Decision.BACKTRACK
                with timeline.phase(state, "backtrack", name=plan.filepath or ""):
                    strategy.undo(state)
            raise

        if record.decision == Decision.BACKTRACK:
            if builtin:
                if strategy.edit:
                    with timeline.phase(state, "backtrack", name=plan.filepath or ""):
                        strategy.undo(state)
                count = int(strategy.edit is not None)
            else:
                with timeline.phase(state, "backtrack"):
                    self._restore_snapshot(snapshot)
                count = len(snapshot)
            await self._emit("backtrack", {"round": number, "files_restored": count})

        elif builtin and strategy.edit and self.on_keep:
            self.on_keep(plan, strategy.edit)

    async def _emit(self, event: str, data: dict):
        """Push an SSE event to the queue if available."""
        if self._event_queue:
            from loopforge.models import LoopEvent

            await self._event_queue.put(
                LoopEvent(
                    event=event,
                    loop_id=self.state.id,
                    round_number=self.state.current_round,
                    data=data,
                )
            )
