"""Execution facts for the dashboard. The journal is independent of the SSE consumer."""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime

from loopforge.models import LoopState, TimelineEntry

# Task-local references keep parallel lanes and nested agent rounds separate.
_active: ContextVar[TimelineEntry | None] = ContextVar("timeline_entry", default=None)


@contextmanager
def phase(
    state: LoopState, kind: str, *, name: str = "", command: str = "", detail: str = ""
) -> Iterator[TimelineEntry]:
    """Expose an action immediately, then update that same row when it finishes."""
    parent = _active.get()
    if parent and parent.kind == "agent":
        # The same round number can be active in several workflow lanes at once.
        name = f"{parent.name} / {name}" if name else parent.name
    entry = TimelineEntry(
        kind=kind,
        name=name[:256] + ("…" if len(name) > 256 else ""),
        command=command[:4096] + ("…" if len(command) > 4096 else ""),
        detail=detail[:1000],
        round_number=state.current_round if state.config.strategy != "workflow" else 0,
        status="waiting" if kind == "approval" else "running",
    )
    state.timeline.append(entry)
    token = _active.set(entry)
    try:
        yield entry
    except (asyncio.CancelledError, KeyboardInterrupt):
        entry.status = "cancelled"
        raise
    except Exception as exc:
        entry.status = "failed"
        entry.detail = str(exc)[:1000]
        raise
    else:
        if entry.status in ("running", "waiting"):
            entry.status = "done"
    finally:
        entry.finished_at = datetime.now().isoformat()
        _active.reset(token)


def record_baseline(state: LoopState, code: int) -> None:
    """The check and the model call both happen inside strategy.plan()."""
    entry = _active.get()
    if entry and entry.kind == "plan":
        entry.exit_code = code
        entry.detail = state.config.llm_model[:256]


def reviewed(entry: TimelineEntry, decision: bool | str, cancelled: bool) -> None:
    if cancelled:
        entry.status = "cancelled"
    elif isinstance(decision, str):
        entry.status = "rework"
        entry.detail = decision[:1000]
    elif decision is not True:
        entry.status = "rejected"
