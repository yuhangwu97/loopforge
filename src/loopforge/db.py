"""Database layer — SQLite persistence for loops and rounds."""

from __future__ import annotations

import json
import os
import socket
import sqlite3
from datetime import datetime
from typing import Any

from loopforge.models import LoopConfig, LoopState, LoopStatus

DB_PATH = os.getenv("LOOPFORGE_DB", "loopforge.db")


def _dict_factory(cursor, row):
    """Row factory that returns dicts."""
    return {col[0]: row[idx] for idx, col in enumerate(cursor.description)}


def get_conn() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = _dict_factory
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def init_db():
    """Create tables if they don't exist."""
    with get_conn() as conn:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS loops (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                config_json TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'idle',
                current_round INTEGER DEFAULT 0,
                best_score REAL DEFAULT 0.0,
                rounds_json TEXT DEFAULT '[]',
                total_tokens INTEGER DEFAULT 0,
                errors_json TEXT DEFAULT '[]',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                finished_at TEXT DEFAULT ''
            );

            CREATE TABLE IF NOT EXISTS rounds (
                id TEXT PRIMARY KEY,
                loop_id TEXT NOT NULL,
                round_number INTEGER NOT NULL,
                plan TEXT DEFAULT '',
                actions_json TEXT DEFAULT '[]',
                score REAL DEFAULT 0.0,
                evaluation_output TEXT DEFAULT '',
                decision TEXT DEFAULT 'continue',
                tokens_used INTEGER DEFAULT 0,
                started_at TEXT NOT NULL,
                finished_at TEXT DEFAULT '',
                FOREIGN KEY (loop_id) REFERENCES loops(id)
            );

            CREATE INDEX IF NOT EXISTS idx_rounds_loop ON rounds(loop_id, round_number);

            CREATE TABLE IF NOT EXISTS loop_timelines (
                loop_id TEXT PRIMARY KEY,
                entries_json TEXT NOT NULL
            );

            -- Only in-process web tasks register ownership. No CLI/Celery inference from status.
            CREATE TABLE IF NOT EXISTS web_runs (
                loop_id TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                host TEXT NOT NULL,
                pid INTEGER,
                interrupted INTEGER NOT NULL DEFAULT 0,
                retry_of TEXT UNIQUE
            );
        """)


# ── CRUD Operations ──────────────────────────────────────────────────


def recover_interrupted() -> int:
    """Mark abandoned local runs failed, never executing or publishing anything."""
    if os.name != "posix":
        return 0  # kill(pid, 0) is a liveness probe on POSIX only.
    recovered = 0
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT loop_id, pid FROM web_runs WHERE host = ? AND pid IS NOT NULL",
            (socket.gethostname(),),
        ).fetchall()
        for row in rows:
            try:
                os.kill(row["pid"], 0)
            except ProcessLookupError:
                pass
            except PermissionError:
                continue  # A different live service still owns this task.
            else:
                continue
            now = datetime.now().isoformat()
            # Concurrent startup may have claimed this interruption already.
            if not conn.execute(
                "UPDATE web_runs SET pid = NULL, interrupted = 1 WHERE loop_id = ? AND pid = ?",
                (row["loop_id"], row["pid"]),
            ).rowcount:
                continue
            recovered += conn.execute(
                """
                UPDATE loops SET status = 'failed', updated_at = ?, finished_at = ?,
                    errors_json = json_insert(errors_json, '$[#]', ?)
                WHERE id = ? AND status NOT IN ('failed', 'done', 'cancelled')
                """,
                (
                    now, now,
                    ("Server process exited. Inspect files and any commands still running "
                     "before retrying."),
                    row["loop_id"],
                ),
            ).rowcount
    return recovered


def save_loop(
    state: LoopState, *, register_web: bool = False, delivery_id: str | None = None,
    source_decision: dict[str, str] | None = None,
):
    """Insert or update a loop."""
    with get_conn() as conn:
        if register_web:
            # Reserve one successor per source in the same transaction as its initial state.
            conn.execute(
                "INSERT INTO web_runs (loop_id, kind, host, pid, retry_of) VALUES (?,?,?,?,?)",
                (state.id, state.web_kind, socket.gethostname(), os.getpid(), state.retry_of),
            )
            if state.retry_of and not conn.execute(
                "SELECT id FROM loops WHERE id = ? AND status = 'failed'", (state.retry_of,)
            ).fetchone():
                raise ValueError("The source run is no longer available for retry.")
            if delivery_id or source_decision or state.retry_of:
                from loopforge.deliveries import register_run

                register_run(conn, state, delivery_id, source_decision)
            if state.web_kind == "workflow":
                from loopforge.knowledge import register_context

                register_context(conn, state)
            elif state.web_kind == "task":
                from loopforge.retrospectives import register_task

                register_task(conn, state)
        if state.status in (LoopStatus.DONE, LoopStatus.FAILED, LoopStatus.CANCELLED):
            conn.execute(
                "UPDATE web_runs SET pid = NULL, interrupted = ? WHERE loop_id = ?",
                (state.interrupted, state.id),
            )
        conn.execute(
            """
            INSERT OR REPLACE INTO loops
                (id, name, config_json, status, current_round, best_score,
                 rounds_json, total_tokens, errors_json, created_at, updated_at, finished_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                state.id,
                state.config.name,
                state.config.model_dump_json(),
                state.status.value,
                state.current_round,
                state.best_score,
                json.dumps([r.model_dump() for r in state.rounds]),
                state.total_tokens,
                json.dumps(state.errors),
                state.created_at,
                state.updated_at,
                state.finished_at,
            ),
        )

        if state.timeline:
            conn.execute(
                "INSERT OR REPLACE INTO loop_timelines (loop_id, entries_json) VALUES (?, ?)",
                (state.id, json.dumps([entry.model_dump() for entry in state.timeline])),
            )

        # Also save individual rounds
        for r in state.rounds:
            conn.execute(
                """
                INSERT OR REPLACE INTO rounds
                    (id, loop_id, round_number, plan, actions_json, score,
                     evaluation_output, decision, tokens_used, started_at, finished_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    r.id,
                    state.id,
                    r.round_number,
                    r.plan,
                    json.dumps([a.model_dump() for a in r.actions]),
                    r.score,
                    r.evaluation_output,
                    r.decision.value,
                    r.tokens_used,
                    r.started_at,
                    r.finished_at,
                ),
            )


def load_loop(loop_id: str) -> LoopState | None:
    """Load a loop by ID."""
    with get_conn() as conn:
        row = conn.execute(
            """SELECT l.*, w.kind, w.interrupted, w.retry_of, child.loop_id AS retried_as,
                      t.entries_json
               FROM loops AS l LEFT JOIN web_runs AS w ON w.loop_id = l.id
               LEFT JOIN loop_timelines AS t ON t.loop_id = l.id
               LEFT JOIN web_runs AS child ON child.retry_of = l.id WHERE l.id = ?""",
            (loop_id,),
        ).fetchone()
        if not row:
            return None

        config = LoopConfig.model_validate_json(row["config_json"])
        rounds_data = json.loads(row.get("rounds_json", "[]"))
        errors = json.loads(row.get("errors_json", "[]"))
        timeline = json.loads(row["entries_json"] or "[]")
        if row["interrupted"]:
            # The last durable checkpoint may predate an abrupt server exit. Its
            # outstanding actions have no known finish time and are not still live.
            for entry in timeline:
                if entry["status"] in ("running", "waiting"):
                    entry["status"] = "interrupted"

        from loopforge.models import RoundResult

        rounds = [RoundResult.model_validate(r) for r in rounds_data]

        return LoopState(
            id=row["id"],
            config=config,
            web_kind=row["kind"],
            interrupted=bool(row["interrupted"]),
            retry_of=row["retry_of"],
            retried_as=row["retried_as"],
            status=LoopStatus(row["status"]),
            current_round=row["current_round"],
            best_score=row["best_score"],
            rounds=rounds,
            timeline=timeline,
            total_tokens=row["total_tokens"],
            errors=errors,
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            finished_at=row.get("finished_at", ""),
        )


def list_loops(status: str | None = None) -> list[dict[str, Any]]:
    """List loops, optionally filtered by status."""
    with get_conn() as conn:
        query = """
            SELECT loops.id, name, COALESCE(json_extract(config_json, '$.strategy'), 'fix') AS strategy,
                   runs.interrupted, runs.kind, retry.loop_id AS retried_as,
                   status, current_round, best_score, total_tokens,
                   json_extract(config_json, '$.target.path') AS target_path,
                   json_extract(config_json, '$.constraints.sandbox') AS sandbox,
                   CASE WHEN json_extract(config_json, '$.strategy') = 'workflow'
                        THEN CAST(json_extract(config_json, '$.metadata.completed') AS INTEGER)
                   END AS completed_steps,
                   CASE WHEN json_extract(config_json, '$.strategy') = 'workflow'
                        THEN CAST(json_extract(config_json, '$.metadata.step_count') AS INTEGER)
                   END AS step_count,
                   created_at, COALESCE(
                       json_extract(errors_json, '$[#-1]'),
                       json_extract(rounds_json, '$[#-1].actions[#-1].description'),
                       json_extract(rounds_json, '$[#-1].plan'), ''
                   ) AS last_action
            FROM loops LEFT JOIN web_runs AS runs ON runs.loop_id = loops.id
            LEFT JOIN web_runs AS retry ON retry.retry_of = loops.id
        """
        if status:
            query += " WHERE status = ?"
        rows = conn.execute(
            query + " ORDER BY created_at DESC", (status,) if status else ()
        ).fetchall()

        return [
            {
                "id": r["id"],
                "name": r["name"],
                "last_action": r["last_action"][:240],
                "strategy": r["strategy"],
                "status": r["status"],
                "interrupted": bool(r["interrupted"]),
                "web_kind": r["kind"],
                "target_path": r["target_path"] or "",
                "sandbox": bool(r["sandbox"]),
                "completed_steps": r["completed_steps"] or 0,
                "step_count": r["step_count"] or 0,
                "retried_as": r["retried_as"],
                "current_round": r["current_round"],
                "best_score": r["best_score"],
                "total_tokens": r["total_tokens"],
                "created_at": r["created_at"],
            }
            for r in rows
        ]


def delete_loop(loop_id: str):
    """Delete a loop and its rounds."""
    with get_conn() as conn:
        conn.execute("DELETE FROM rounds WHERE loop_id = ?", (loop_id,))
        conn.execute("DELETE FROM loop_timelines WHERE loop_id = ?", (loop_id,))
        conn.execute("DELETE FROM loops WHERE id = ?", (loop_id,))
        conn.execute("DELETE FROM web_runs WHERE loop_id = ?", (loop_id,))


def load_rounds(loop_id: str) -> list[dict[str, Any]]:
    """Use the same complete round records as the API, including review evidence."""
    state = load_loop(loop_id)
    return [record.model_dump(mode="json") for record in state.rounds] if state else []
