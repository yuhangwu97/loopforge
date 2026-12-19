"""Project deliveries, verified ADR provenance, and explicit human acceptance."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator

from loopforge import changes, db, decisions, projects
from loopforge.models import LoopState, new_id

router = APIRouter(prefix="/api/v1")
Id = Annotated[str, Field(min_length=1, max_length=64)]


class Input(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    @field_validator("*", mode="before")
    @classmethod
    def trim(cls, value):
        if isinstance(value, list):
            return [s.strip() if isinstance(s, str) else s for s in value]
        return value.strip() if isinstance(value, str) else value


class CreateDelivery(Input):
    project_id: Id
    title: str = Field(min_length=1, max_length=100)
    goal: str = Field(min_length=1, max_length=1200)
    criteria: list[Annotated[str, Field(min_length=1, max_length=240)]] = Field(
        min_length=1, max_length=12
    )

    @field_validator("criteria")
    @classmethod
    def distinct(cls, values):
        if len(values) != len(set(values)):
            raise ValueError("Acceptance criteria must be distinct.")
        return values


class RunRef(Input):
    loop_id: Id


class DecisionRef(RunRef):
    revision: str = Field(min_length=1, max_length=128)


class Evidence(RunRef):
    note: str = Field(min_length=1, max_length=500)


class Acceptance(Input):
    evidence: list[Evidence] = Field(min_length=1, max_length=12)


class Reopen(Input):
    reason: str = Field(min_length=1, max_length=500)


def init_deliveries():
    with db.get_conn() as conn:
        # Project disconnection preserves the snapshot. Web registrations are stable
        # whereas a workflow checkpoint replaces its loops row. Restrict deleting
        # linked runs and source decisions without affecting ordinary task deletion.
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS deliveries (
                id TEXT PRIMARY KEY, project_id TEXT NOT NULL,
                project_name TEXT NOT NULL, project_path TEXT NOT NULL,
                title TEXT NOT NULL, goal TEXT NOT NULL, criteria TEXT NOT NULL,
                created_at TEXT NOT NULL, created_by TEXT NOT NULL,
                acceptance TEXT, history TEXT NOT NULL DEFAULT '[]'
            );
            CREATE TABLE IF NOT EXISTS delivery_runs (
                loop_id TEXT PRIMARY KEY REFERENCES web_runs(loop_id),
                delivery_id TEXT NOT NULL REFERENCES deliveries(id)
            );
            CREATE INDEX IF NOT EXISTS runs_by_delivery ON delivery_runs(delivery_id);
            CREATE TABLE IF NOT EXISTS decision_children (
                loop_id TEXT PRIMARY KEY REFERENCES web_runs(loop_id) ON DELETE CASCADE,
                source_id TEXT NOT NULL REFERENCES architecture_decisions(loop_id),
                revision TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS children_by_source ON decision_children(source_id);
        """)


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def _owner(request: Request) -> str:
    member = request.state.member
    if member["role"] != "owner":
        raise HTTPException(403, "This action requires the workspace owner.")
    return member["name"]


def _project(conn, project_id):
    project = conn.execute("SELECT * FROM projects WHERE id=?", (project_id,)).fetchone()
    if not project:
        raise HTTPException(409, "The project has been disconnected.")
    if projects._identity(Path(project["path"])) != project["identity"]:
        raise HTTPException(409, "The project directory changed.")
    return project


def _delivery(conn, delivery_id):
    row = conn.execute(
        """SELECT d.*, p.id IS NOT NULL AS project_connected FROM deliveries d
           LEFT JOIN projects p ON p.id=d.project_id WHERE d.id=?""",
        (delivery_id,),
    ).fetchone()
    if not row:
        raise HTTPException(404, "Delivery not found.")
    row["project_connected"] = bool(row["project_connected"])
    for field in ("criteria", "acceptance", "history"):
        if row[field]:
            row[field] = json.loads(row[field])
    return row


def _open(item):
    if item["acceptance"]:
        raise HTTPException(409, "Reopen the delivery before changing linked runs.")


def _membership(conn, loop_id):
    link = conn.execute(
        "SELECT delivery_id FROM delivery_runs WHERE loop_id=?", (loop_id,)
    ).fetchone()
    return link["delivery_id"] if link else None


def _decision_delivery(conn, loop_id):
    """Trace the whole decision family even if its parent is currently unlinked."""
    links = conn.execute(
        """WITH RECURSIVE edges(a,b) AS (
               SELECT loop_id,source_id FROM decision_children
               UNION ALL SELECT source_id,loop_id FROM decision_children
           ), family(id) AS (
               SELECT ? UNION SELECT e.b FROM edges e JOIN family f ON e.a=f.id
           )
           SELECT DISTINCT r.delivery_id FROM family f JOIN delivery_runs r ON r.loop_id=f.id""",
        (loop_id,),
    ).fetchall()
    if len(links) > 1:
        raise HTTPException(409, "This decision and its implementations span multiple deliveries.")
    return links[0]["delivery_id"] if links else None


def _check_target(conn, item, target: str, kind: str):
    """Match the canonical Git root, including single-file tasks inside that root."""
    root = Path(_project(conn, item["project_id"])["path"])
    try:
        path = Path(target)
        if not path.is_absolute() or path != path.resolve() or root != Path(item["project_path"]):
            raise ValueError
        if kind == "task":
            # Do not associate an inner repository with its registered parent.
            relative = path.relative_to(root)
            if ".git" in relative.parts:
                raise ValueError
            while path != root:
                if (path / ".git").exists():
                    raise ValueError
                path = path.parent
        if kind not in ("workflow", "task") or path != root:
            raise ValueError
    except (ValueError, OSError, RuntimeError):
        raise HTTPException(409, "Choose a Web task or workflow from the same project.") from None


def _link(conn, delivery_id, loop_id, target, kind):
    previous = _membership(conn, loop_id)
    if previous == delivery_id:
        return
    if previous:
        raise HTTPException(409, "This run belongs to a different delivery.")
    if kind == "workflow" and _decision_delivery(conn, loop_id) not in (None, delivery_id):
        raise HTTPException(409, "This decision or an implementation belongs to another delivery.")
    item = _delivery(conn, delivery_id)
    _open(item)
    _check_target(conn, item, target, kind)
    conn.execute(
        "INSERT INTO delivery_runs(loop_id,delivery_id) VALUES (?,?)", (loop_id, delivery_id)
    )


def register_run(
    conn: sqlite3.Connection,
    state: LoopState,
    delivery_id: str | None,
    source_decision: dict[str, str] | None,
):
    """Bind links in the registration transaction before the worker can execute."""
    if state.retry_of:
        previous = _membership(conn, state.retry_of)
        source = conn.execute(
            "SELECT source_id AS loop_id,revision FROM decision_children WHERE loop_id=?",
            (state.retry_of,),
        ).fetchone()
        if (previous and delivery_id and previous != delivery_id) or (
            source_decision and source_decision != source
        ):
            raise HTTPException(409, "A retry must retain its original delivery and decision.")
        delivery_id, source_decision = previous or delivery_id, source

    target = state.config.target.path
    if source_decision:
        source_id = source_decision["loop_id"]
        review = decisions._read(conn, source_id)
        if review.status != "accepted" or review.revision != source_decision["revision"]:
            raise HTTPException(409, "Refresh and select the accepted version of this decision.")
        parent = conn.execute(
            "SELECT json_extract(config_json,'$.target.path') AS path FROM loops WHERE id=?",
            (source_id,),
        ).fetchone()
        if state.web_kind != "workflow" or parent["path"] != target:
            raise HTTPException(409, "This decision belongs to a different project.")
        delivery_id = delivery_id or _decision_delivery(conn, source_id)
        if delivery_id:
            _link(conn, delivery_id, source_id, target, "workflow")
        conn.execute(
            "INSERT INTO decision_children(loop_id,source_id,revision) VALUES (?,?,?)",
            (state.id, source_id, review.revision),
        )
    if delivery_id:
        _link(conn, delivery_id, state.id, target, state.web_kind)


@router.get("/loops/{loop_id}/delivery")
def run_delivery(loop_id: str):
    with db.get_conn() as conn:
        row = conn.execute(
            """SELECT COALESCE(d.id,'') AS delivery_id, COALESCE(d.title,'') AS title,
                      COALESCE(c.source_id,'') AS source_id
               FROM loops l LEFT JOIN delivery_runs r ON l.id=r.loop_id
               LEFT JOIN deliveries d ON r.delivery_id=d.id
               LEFT JOIN decision_children c ON c.loop_id=l.id WHERE l.id=?""",
            (loop_id,),
        ).fetchone()
        if not row:
            raise HTTPException(404, "Run not found.")
        row["children"] = [
            r["loop_id"]
            for r in conn.execute(
                "SELECT loop_id FROM decision_children WHERE source_id=? ORDER BY rowid", (loop_id,)
            )
        ]
        return row


def _reports_only(steps):
    """A parallel block containing only reports cannot count as verification."""
    return bool(steps) and all(
        (step.get("prompt") and step.get("output"))
        or step.get("review_model")
        or step.get("review_agent")
        or step.get("parallel")
        and not step.get("verify")
        and all(_reports_only(lane["steps"]) for lane in step["parallel"])
        for step in steps
    )


def _runs(conn, delivery_id: str, restored: dict[str, int]):
    # Only a Web workflow has server-created workflow metadata. Never trust
    # configuration metadata from the general task creation endpoint.
    rows = conn.execute(
        """SELECT l.id, l.name, l.status, l.created_at, l.finished_at, l.total_tokens,
                  w.kind AS web_kind, w.interrupted, w.pid, w.retry_of,
                  COALESCE(c.source_id,'') AS source_id,
                  json_extract(l.config_json,'$.strategy') AS strategy,
                  CASE WHEN w.kind='workflow'
                      THEN json_extract(l.config_json,'$.metadata.workflow.steps') END AS steps,
                  CASE WHEN w.kind='workflow' THEN json_extract(l.config_json,'$.metadata.revision')
                       ELSE '' END AS revision,
                  CASE WHEN w.kind='workflow'
                       THEN json_extract(l.config_json,'$.metadata.published')
                       ELSE EXISTS (
                           SELECT 1 FROM json_each(l.rounds_json) r,
                               json_each(r.value,'$.actions') a
                           WHERE json_extract(r.value,'$.decision') != 'backtrack'
                             AND json_extract(a.value,'$.tool')='write_file'
                             AND COALESCE(json_extract(a.value,'$.error'), '')=''
                       ) END AS published
           FROM delivery_runs m JOIN web_runs w ON w.loop_id=m.loop_id
           JOIN loops l ON l.id=m.loop_id LEFT JOIN decision_children c ON c.loop_id=l.id
           WHERE m.delivery_id=? ORDER BY l.created_at DESC, l.id""",
        (delivery_id,),
    )
    for row in rows:
        steps = json.loads(row.pop("steps") or "[]")
        row["reports_only"] = _reports_only(steps)
        row["decision_status"] = None
        row["published"] = bool(row["published"])
        row["interrupted"] = bool(row["interrupted"])
        row["rolled_back_to"] = restored.get(row["id"])
        row["active"] = row.pop("pid") is not None or row["status"] not in (
            "done",
            "failed",
            "cancelled",
        )
        completed = row["status"] == "done" and row["finished_at"] and not row["active"]
        if completed and any(step.get("output") == "03-adr.md" for step in steps):
            try:
                decision = decisions._read(conn, row["id"])
                row["decision_status"] = decision.status
                row["decided_at"] = decision.decided_at
            except HTTPException:
                row["decision_status"] = "invalid"
        row["eligible"] = bool(
            completed
            and not row["interrupted"]
            and not row["reports_only"]
            and row["rolled_back_to"] is None
        )
        yield row


def _write_snapshot(runs):
    # A downstream check can be the evidence for a change made by another run.
    # Include rollbacks already seen so reopening and re-verification can settle it.
    return {r["id"]: r["rolled_back_to"] for r in runs if r["published"]}


def _details(conn, delivery_id: str, restored=None):
    item = _delivery(conn, delivery_id)
    if restored is None:
        restored = changes.restored_runs()
    runs = item["runs"] = list(_runs(conn, delivery_id, restored))
    blockers = item["blockers"] = []
    item["reopen_reason"] = item["history"][-1]["reason"] if item["history"] else ""
    # An earlier verification may have tested code that has since been rolled back.
    # Reopening must not turn those same results into valid evidence again.
    invalidated = {
        evidence["loop_id"]
        for prior in item["history"]
        if any(restored.get(key) != old for key, old in prior.get("writes", {}).items())
        for evidence in prior["evidence"]
    }
    for run in runs:
        if run["id"] in invalidated:
            run.update(eligible=False, invalidated=True)
    eligible = {run["id"] for run in runs if run["eligible"]}
    if record := item["acceptance"]:
        valid = all(e["loop_id"] in eligible for e in record["evidence"])
        if "writes" in record:
            valid = valid and record["writes"] == _write_snapshot(runs)
        item["status"] = "accepted" if valid else "needs_review"
        return item

    item["status"] = "open"
    if any(run["active"] for run in runs):
        blockers.append("active_runs")
    if any(run["decision_status"] == "proposed" for run in runs):
        blockers.append("pending_decision")
    if any(run["decision_status"] == "invalid" for run in runs):
        blockers.append("invalid_decision")
    decisions_made = [r for r in runs if r.get("decided_at")]
    latest = max(decisions_made, key=lambda r: r["decided_at"], default=None)
    if latest and latest["decision_status"] == "rejected":
        blockers.append("rejected_decision")
    if not eligible:
        blockers.append("no_evidence")
    return item


@router.get("/deliveries")
def list_deliveries():
    with db.get_conn() as conn:
        conn.execute("BEGIN")
        ids = conn.execute("SELECT id FROM deliveries ORDER BY created_at DESC").fetchall()
        restored = changes.restored_runs()
        return [_details(conn, row["id"], restored) for row in ids]


@router.get("/deliveries/{delivery_id}")
def get_delivery(delivery_id: str):
    with db.get_conn() as conn:
        conn.execute("BEGIN")
        return _details(conn, delivery_id)


@router.post("/deliveries", status_code=201)
def create_delivery(data: CreateDelivery, request: Request):
    owner = _owner(request)
    delivery_id = new_id()
    with db.get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        project = _project(conn, data.project_id)
        conn.execute(
            """INSERT INTO deliveries
               (id,project_id,project_name,project_path,title,goal,criteria,created_at,created_by)
               VALUES (?,?,?,?,?,?,?,?,?)""",
            (
                delivery_id,
                data.project_id,
                project["name"],
                project["path"],
                data.title,
                data.goal,
                json.dumps(data.criteria, ensure_ascii=False),
                _now(),
                owner,
            ),
        )
        return _details(conn, delivery_id)


@router.post("/deliveries/{delivery_id}/runs")
def link_run(delivery_id: str, data: RunRef, request: Request):
    _owner(request)
    with db.get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            """SELECT w.kind, json_extract(l.config_json,'$.target.path') AS target
               FROM web_runs w JOIN loops l ON l.id=w.loop_id
               WHERE l.id=? AND w.kind IN ('task','workflow')""",
            (data.loop_id,),
        ).fetchone()
        if not row:
            raise HTTPException(404, "Choose an existing Web task or workflow.")
        _link(conn, delivery_id, data.loop_id, row["target"], row["kind"])
        return _details(conn, delivery_id)


@router.delete("/deliveries/{delivery_id}/runs/{loop_id}")
def unlink_run(delivery_id: str, loop_id: str, request: Request):
    _owner(request)
    with db.get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        _open(_delivery(conn, delivery_id))
        conn.execute(
            "DELETE FROM delivery_runs WHERE delivery_id=? AND loop_id=?", (delivery_id, loop_id)
        )
        return _details(conn, delivery_id)


@router.post("/deliveries/{delivery_id}/accept")
def accept(delivery_id: str, data: Acceptance, request: Request):
    reviewer = _owner(request)
    with db.get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        item = _details(conn, delivery_id)
        evidence = [e.model_dump() for e in data.evidence]
        if item["status"] == "accepted":
            previous = item["acceptance"]["evidence"]
            if evidence == [{"loop_id": e["loop_id"], "note": e["note"]} for e in previous]:
                return item
        _open(item)
        if len(evidence) != len(item["criteria"]):
            raise HTTPException(422, "Provide one run and note for each criterion, in order.")
        if item["blockers"]:
            raise HTTPException(409, "Resolve delivery blockers before accepting.")
        eligible = {r["id"]: r for r in item["runs"] if r["eligible"]}
        for criterion, entry in zip(item["criteria"], evidence):
            run = eligible.get(entry["loop_id"])
            if not run:
                raise HTTPException(409, "Select completed evidence that has not been rolled back.")
            entry.update(
                criterion=criterion,
                name=run["name"],
                revision=run["revision"],
                finished_at=run["finished_at"],
                published=run["published"],
            )
        record = {
            "reviewer": reviewer,
            "at": _now(),
            "evidence": evidence,
            "writes": _write_snapshot(item["runs"]),
        }
        conn.execute(
            "UPDATE deliveries SET acceptance=? WHERE id=?",
            (json.dumps(record, ensure_ascii=False), delivery_id),
        )
        return _details(conn, delivery_id)


@router.post("/deliveries/{delivery_id}/reopen")
def reopen(delivery_id: str, data: Reopen, request: Request):
    reviewer = _owner(request)
    with db.get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        item = _delivery(conn, delivery_id)
        if not item["acceptance"]:
            if item["history"] and item["history"][-1]["reason"] == data.reason:
                return _details(conn, delivery_id)
            raise HTTPException(409, "Only accepted deliveries can be reopened.")
        item["history"].append(
            {
                **item["acceptance"],
                "reason": data.reason,
                "reopened_at": _now(),
                "reopened_by": reviewer,
            }
        )
        conn.execute(
            "UPDATE deliveries SET acceptance=NULL, history=? WHERE id=?",
            (json.dumps(item["history"], ensure_ascii=False), delivery_id),
        )
        return _details(conn, delivery_id)
