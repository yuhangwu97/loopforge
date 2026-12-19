"""Human ADR decisions are bound to a verified report, never to a model's verdict."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

from loopforge import db
from loopforge.artifacts import Artifacts
from loopforge.workflow import ReportStep

router = APIRouter(prefix="/api/v1/loops")
_REPORT = "03-adr.md"


class Review(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    status: Literal["accepted", "rejected"]
    revision: str = Field(min_length=1, max_length=128)
    reason: str = Field(min_length=1, max_length=2000)

    @field_validator("reason", mode="before")
    @classmethod
    def trim_reason(cls, value):
        return value.strip() if isinstance(value, str) else value


class Decision(BaseModel):
    id: str
    revision: str
    status: Literal["proposed", "accepted", "rejected"] = "proposed"
    reason: str = ""
    reviewer: str = ""
    decided_at: str = ""


def init_decisions():
    with db.get_conn() as conn:
        # Normal checkpoints replace the loops row. Only deleting its Web registration
        # should remove a decision, not another save of the same completed run.
        conn.execute("""
            CREATE TABLE IF NOT EXISTS architecture_decisions (
                loop_id TEXT PRIMARY KEY REFERENCES web_runs(loop_id) ON DELETE CASCADE,
                revision TEXT NOT NULL,
                status TEXT NOT NULL CHECK (status IN ('accepted','rejected')),
                reason TEXT NOT NULL,
                reviewer_id TEXT NOT NULL,
                reviewer_role TEXT NOT NULL,
                reviewer TEXT NOT NULL,
                decided_at TEXT NOT NULL
            )
        """)


def report_overview() -> dict[str, str | None]:
    """Include report-only workflows, with ADR status for the two reviewable layouts."""
    phases = ["01-context.md", "02-intent.md", _REPORT, "04-construction.md", "05-operations.md"]
    with db.get_conn() as conn:
        rows = conn.execute("""
            SELECT l.id, l.status, w.pid, w.interrupted, d.status AS decision,
                   d.revision, json_extract(l.config_json,
                       '$.metadata.artifacts."03-adr.md".sha256') AS digest,
                   (SELECT json_group_array(
                        CASE WHEN json_extract(step.value, '$.prompt') IS NOT NULL
                             THEN json_extract(step.value, '$.output') END)
                    FROM json_each(l.config_json, '$.metadata.workflow.steps') AS step) AS outputs
            FROM web_runs w JOIN loops l ON l.id=w.loop_id
            LEFT JOIN architecture_decisions d ON d.loop_id=l.id
            WHERE w.kind='workflow'
              AND json_extract(l.config_json, '$.metadata.workflow.steps[0].prompt') IS NOT NULL
        """)
        result = {}
        for row in rows:
            outputs = json.loads(row["outputs"])
            if not outputs or not all(outputs):
                continue
            result[row["id"]] = None
            if (
                outputs in ([_REPORT], phases) and row["status"] == "done"
                and not row["pid"] and not row["interrupted"] and row["digest"]
                and (not row["revision"] or row["revision"] == row["digest"])
            ):
                # The detail endpoint verifies the original bytes before allowing review.
                result[row["id"]] = row["decision"] or "proposed"
        return result


def _revision(config_json: str) -> str:
    """Match a top-level report producer and recompute the exact stored UTF-8 artifact."""
    try:
        config = json.loads(config_json)
        meta = config["metadata"]
        steps = meta["workflow"]["steps"]
        item = meta["artifacts"][_REPORT]
        index = item["index"]
        text = item["content"]
        if (
            config["strategy"] == "workflow" and meta["web"] is True
            and isinstance(steps, list) and meta["completed"] == meta["step_count"] == len(steps)
            and type(index) is int and 0 <= index < len(steps)
            and isinstance(text, str) and text.strip()
        ):
            producer = ReportStep.model_validate(steps[index])
            if producer.output == _REPORT:
                verified = Artifacts(index=index)
                verified.add(_REPORT, text, producer.name)
                if verified.items[_REPORT] == item:
                    return verified.items[_REPORT]["sha256"]
    except (KeyError, TypeError, ValueError):
        pass
    raise HTTPException(404, "No verified ADR report for this run.")


def _read(conn: sqlite3.Connection, loop_id: str) -> Decision:
    row = conn.execute(
        """SELECT l.config_json, d.status, d.revision, d.reason, d.reviewer, d.decided_at
           FROM loops l JOIN web_runs w ON w.loop_id=l.id
           LEFT JOIN architecture_decisions d ON d.loop_id=l.id
           WHERE l.id=? AND l.status='done' AND l.finished_at<>'' AND w.kind='workflow'
             AND w.pid IS NULL AND w.interrupted=0""",
        (loop_id,),
    ).fetchone()
    if not row:
        raise HTTPException(404, "No completed Web workflow for this run.")
    revision = _revision(row.pop("config_json"))
    if not row["status"]:
        return Decision(id=f"ADR-{loop_id}", revision=revision)
    if row["revision"] != revision:
        raise HTTPException(409, "The reviewed ADR no longer matches this report.")
    return Decision(id=f"ADR-{loop_id}", **row)


@router.get("/{loop_id}/decision")
def get_decision(loop_id: str) -> Decision:
    with db.get_conn() as conn:
        return _read(conn, loop_id)


@router.post("/{loop_id}/decision")
def review_decision(loop_id: str, review: Review, request: Request) -> Decision:
    member = request.state.member
    if member["role"] != "owner":
        raise HTTPException(403, "This action requires the workspace owner.")
    with db.get_conn() as conn:
        # Serialize the eligibility/version check and the single, append-only verdict.
        conn.execute("BEGIN IMMEDIATE")
        current = _read(conn, loop_id)
        if current.status != "proposed":
            raise HTTPException(409, "This ADR has already been reviewed.")
        if review.revision != current.revision:
            raise HTTPException(409, "The ADR changed. Refresh before reviewing.")
        decision = Decision(
            id=current.id, revision=current.revision, status=review.status, reason=review.reason,
            reviewer=member["name"], decided_at=datetime.now(timezone.utc).isoformat(),
        )
        conn.execute(
            """INSERT INTO architecture_decisions
               (loop_id, revision, status, reason, reviewer_id, reviewer_role, reviewer, decided_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
            (loop_id, decision.revision, decision.status, decision.reason, member["id"],
             member["role"], decision.reviewer, decision.decided_at),
        )
        return decision
