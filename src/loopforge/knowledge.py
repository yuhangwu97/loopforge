"""Versioned project notes with explicit, verifiable links to accepted work."""

from __future__ import annotations

import json
import sqlite3
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Request
from pydantic import Field, field_validator

from loopforge import changes, db, decisions, deliveries
from loopforge.deliveries import Id, Input
from loopforge.models import LoopState, new_id

router = APIRouter(prefix="/api/v1/knowledge")


class Source(Input):
    type: Literal["delivery", "adr", "document", "retro"]
    id: Id
    revision: str = Field(min_length=1, max_length=128)


class Note(Input):
    kind: Literal["rule", "practice", "lesson", "decision"]
    title: str = Field(min_length=1, max_length=100)
    content: str = Field(min_length=1, max_length=2400)
    tags: list[Annotated[str, Field(min_length=1, max_length=20)]] = Field(
        default_factory=list, max_length=6
    )
    source: Source | None = None

    @field_validator("tags")
    @classmethod
    def distinct(cls, values):
        return list(dict.fromkeys(values))


class CreateNote(Note):
    project_id: Id


class EditNote(Note):
    version: int = Field(ge=1)
    archived: bool


def init_knowledge():
    # Preserve every version, including source labels, across project disconnection
    # and source deletion. Availability is rechecked against live records on use.
    with db.get_conn() as conn:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS knowledge_versions (
                id TEXT NOT NULL, version INTEGER NOT NULL,
                project_id TEXT NOT NULL, project_name TEXT NOT NULL,
                kind TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL,
                tags TEXT NOT NULL, source TEXT, archived INTEGER NOT NULL,
                updated_at TEXT NOT NULL, updated_by TEXT NOT NULL,
                PRIMARY KEY (id,version)
            );
            CREATE INDEX IF NOT EXISTS knowledge_by_project
                ON knowledge_versions(project_id,updated_at DESC);
        """)


class _Catalog:
    """Verify each source once per request, sharing one rollback snapshot."""

    def __init__(self, conn: sqlite3.Connection):
        self.conn = conn
        self.projects = {}
        self.sources = {}
        self.documents = {}
        self.retros = {}
        self.restored = None

    def project(self, project_id):
        if project_id not in self.projects:
            try:
                self.projects[project_id] = deliveries._project(self.conn, project_id)
            except HTTPException:
                self.projects[project_id] = None
        return self.projects[project_id]

    def source(self, project, kind, key):
        cache_key = project["id"], kind, key
        if cache_key not in self.sources:
            try:
                item = self._lookup(project, kind, key)
            except HTTPException as exc:
                if exc.status_code not in (404, 409):
                    raise
                item = None
            self.sources[cache_key] = item
        return self.sources[cache_key]

    def _lookup(self, project, kind, key):
        pid = project["id"]
        if kind == "document":
            from loopforge.knowledge_docs import DocumentCatalog

            if pid not in self.documents:
                self.documents[pid] = DocumentCatalog(project)
            return self.documents[pid].lookup(key)
        if kind == "retro":
            from loopforge.retrospectives import RetroCatalog

            if pid not in self.retros:
                self.retros[pid] = RetroCatalog(self.conn, project)
            draft = self.retros[pid].lookup(key)
            return draft if draft and not draft["ignored"] else None
        if kind == "delivery":
            if self.restored is None:
                self.restored = changes.restored_runs()
            item = deliveries._details(self.conn, key, self.restored)
            if (
                item["project_id"] != project["id"]
                or item["project_path"] != project["path"]
                or item["status"] != "accepted"
            ):
                return None
            record = item["acceptance"]
            title, revision = item["title"], record["at"]
            summary = "\n".join(
                f"AC-{i:02} · {e['criterion']} — {e['note']}"
                for i, e in enumerate(record["evidence"], 1)
            )
        else:
            # Legacy runs have no registration field. New runs record even the
            # absence of a registration so a reused path cannot claim an old ADR.
            row = self.conn.execute(
                """SELECT l.name FROM loops l
                   LEFT JOIN delivery_runs r ON r.loop_id=l.id
                   LEFT JOIN deliveries d ON d.id=r.delivery_id
                   WHERE l.id=? AND json_extract(l.config_json,'$.target.path')=?
                     AND (json_type(l.config_json,'$.metadata.registered_project') IS NULL
                       OR json_extract(l.config_json,'$.metadata.registered_project')=?)
                     AND (d.id IS NULL OR d.project_id=?)""",
                (key, project["path"], project["id"], project["id"]),
            ).fetchone()
            if not row:
                return None
            decision = decisions._read(self.conn, key)
            if decision.status != "accepted":
                return None
            title, revision, summary = row["name"], decision.revision, decision.reason

        return {
            "type": kind, "id": key, "title": title, "revision": revision,
            "summary": summary if len(summary) <= 2400 else summary[:2399] + "…",
        }

    def current(self, row):
        item = _decode(row)
        if item["archived"]:
            return item
        project = self.project(item["project_id"])
        if not project:
            return item
        item["project_name"] = project["name"]
        if source := item["source"]:
            found = self.source(project, source["type"], source["id"])
            if not found or found["revision"] != source["revision"]:
                return item
        item["status"] = "active"
        return item


def _decode(row):
    row["archived"] = bool(row["archived"])
    row["tags"] = json.loads(row["tags"])
    if row["source"]:
        row["source"] = json.loads(row["source"])
    # A version is only active after validating both currency and provenance.
    row["status"] = "archived" if row["archived"] else "stale"
    return row


def _latest(conn, note_id):
    row = conn.execute(
        "SELECT * FROM knowledge_versions WHERE id=? ORDER BY version DESC LIMIT 1", (note_id,)
    ).fetchone()
    if not row:
        raise HTTPException(404, "Knowledge entry not found.")
    return row


def register_context(conn: sqlite3.Connection, state: LoopState):
    """Pin project and references under the transaction registering the Web workflow."""
    target = state.config.target.path
    meta = state.config.metadata
    row = conn.execute("SELECT id FROM projects WHERE path=?", (target,)).fetchone()
    project = _Catalog(conn).project(row["id"]) if row else None
    meta["registered_project"] = project["id"] if project else ""
    if state.retry_of:
        # Resumed reports can later become ADR sources. Reusing a filesystem
        # path must not transfer a prior project's reports to a new registration.
        prior = conn.execute(
            """SELECT json_extract(l.config_json,'$.metadata.registered_project') AS project
               FROM web_runs w JOIN loops l ON w.loop_id=l.id
               WHERE w.kind='workflow' AND l.id=?""",
            (state.retry_of,),
        ).fetchone()
        if prior and prior["project"] is not None and prior["project"] != meta["registered_project"]:
            raise HTTPException(409, "Project registration changed. Start a new workflow.")
    if refs := meta.get("knowledge_refs"):
        entries = resolve_refs(conn, target, refs)
        meta["knowledge"] = [
            {key: item[key] for key in ("id", "title", "version", "content")} for item in entries
        ]


def resolve_refs(conn: sqlite3.Connection, target: str, refs: list[dict]) -> list[dict]:
    """Resolve the exact selected versions at run registration, in selection order."""
    catalog = _Catalog(conn)
    items, seen = [], set()
    for ref in refs:
        key = ref["id"]
        if key in seen:
            raise HTTPException(422, "Select each knowledge entry once.")
        seen.add(key)
        item = catalog.current(_latest(conn, key))
        if (
            item["status"] != "active"
            or item["version"] != ref["version"]
            or catalog.project(item["project_id"])["path"] != str(target)
        ):
            raise HTTPException(409, "Refresh and select current knowledge from this project.")
        items.append(item)
    return items


@router.get("/sources")
def available_sources(project_id: str, request: Request):
    deliveries._owner(request)
    with db.get_conn() as conn:
        conn.execute("BEGIN")
        project = deliveries._project(conn, project_id)
        catalog = _Catalog(conn)
        rows = conn.execute(
            """SELECT 'delivery' AS type, id, created_at AS stamp FROM deliveries
               WHERE project_id=? AND acceptance IS NOT NULL
               UNION ALL
               SELECT 'adr', a.loop_id, a.decided_at FROM architecture_decisions a
               JOIN loops l ON a.loop_id=l.id WHERE a.status='accepted'
               AND json_extract(l.config_json,'$.target.path')=?
               ORDER BY stamp DESC""",
            (project_id, project["path"]),
        )
        return [
            item for row in rows
            if (item := catalog.source(project, row["type"], row["id"]))
        ]


def _notes(conn, catalog, project_id):
    rows = conn.execute(
        """SELECT * FROM knowledge_versions k WHERE (? IS NULL OR k.project_id=?)
           AND k.version=(SELECT MAX(v.version) FROM knowledge_versions v WHERE v.id=k.id)
           ORDER BY k.updated_at DESC""",
        (project_id, project_id),
    )
    return [catalog.current(row) for row in rows]


@router.get("")
def list_notes(project_id: str | None = None):
    with db.get_conn() as conn:
        conn.execute("BEGIN")
        return _notes(conn, _Catalog(conn), project_id)


@router.get("/{note_id}")
def get_note(note_id: str):
    with db.get_conn() as conn:
        conn.execute("BEGIN")
        item = _Catalog(conn).current(_latest(conn, note_id))
        rows = conn.execute(
            "SELECT * FROM knowledge_versions WHERE id=? AND version<? ORDER BY version DESC",
            (note_id, item["version"]),
        )
        item["history"] = [_decode(row) for row in rows]
        # Only Web workflows can bind knowledge. Ordinary loop metadata is supplied
        # by the caller and cannot establish a reference.
        item["usages"] = conn.execute(
            """SELECT l.id, l.name, l.status, l.created_at,
                      json_extract(k.value,'$.version') AS version
               FROM web_runs w JOIN loops l ON w.loop_id=l.id
               JOIN json_each(l.config_json,'$.metadata.knowledge_refs') k
               WHERE w.kind='workflow' AND json_extract(k.value,'$.id')=?
               ORDER BY l.created_at DESC""",
            (note_id,),
        ).fetchall()
        return item


def _save(conn, owner, data: Note, project_id, prior=None):
    archived = isinstance(data, EditNote) and data.archived
    previous = prior and prior["source"]
    source = data.source
    if prior and (
        bool(previous) != bool(source)
        or source and (source.type != previous["type"] or source.id != previous["id"])
    ):
        raise HTTPException(409, "The original source cannot be removed or replaced.")

    catalog = _Catalog(conn)
    project = catalog.project(project_id)
    if archived:
        # Owners may retire a note after a rollback or project disconnection.
        if source and source.revision != previous["revision"]:
            raise HTTPException(409, "Archive the original source version.")
        snapshot = previous
    else:
        if not project:
            raise HTTPException(409, "Reconnect the original project before editing knowledge.")
        snapshot = None
        if source:
            # One version chain per document section or retrospective. The write
            # lock covers both duplicate/concurrency checks and source validation.
            if not prior and source.type in ("document", "retro") and conn.execute(
                """SELECT 1 FROM knowledge_versions WHERE project_id=? AND version=1
                   AND json_extract(source,'$.type')=? AND json_extract(source,'$.id')=?""",
                (project_id, source.type, source.id),
            ).fetchone():
                raise HTTPException(409, "This source already has an entry. Review it instead.")
            found = catalog.source(project, source.type, source.id)
            if not found or found["revision"] != source.revision:
                raise HTTPException(409, "Verify the latest accepted source before saving.")
            snapshot = {**source.model_dump(), "title": found["title"]}
            for field in ("path", "commit", "line", "event", "target_type", "target_id"):
                if field in found:
                    snapshot[field] = found[field]

    note_id = prior["id"] if prior else new_id()
    conn.execute(
        """INSERT INTO knowledge_versions
           (id,version,project_id,project_name,kind,title,content,tags,source,archived,
            updated_at,updated_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            note_id, prior["version"] + 1 if prior else 1, project_id,
            project["name"] if project else prior["project_name"],
            data.kind, data.title, data.content, json.dumps(data.tags, ensure_ascii=False),
            json.dumps(snapshot, ensure_ascii=False) if snapshot else None,
            archived, deliveries._now(), owner,
        ),
    )
    return catalog.current(_latest(conn, note_id))


@router.post("", status_code=201)
def create_note(data: CreateNote, request: Request):
    owner = deliveries._owner(request)
    with db.get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        return _save(conn, owner, data, data.project_id)


@router.post("/{note_id}")
def edit_note(note_id: str, data: EditNote, request: Request):
    owner = deliveries._owner(request)
    with db.get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        prior = _decode(_latest(conn, note_id))
        if prior["version"] != data.version:
            raise HTTPException(409, "Knowledge changed. Refresh before saving.")
        return _save(conn, owner, data, prior["project_id"], prior)
