"""Owner-reviewed lessons projected from completed Web runs and delivery evidence."""

from __future__ import annotations

import sqlite3
from datetime import datetime
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request
from pydantic import Field

from loopforge import changes, db, deliveries
from loopforge.deliveries import Id, Input
from loopforge.models import LoopState

router = APIRouter(prefix="/api/v1/knowledge")


class ReviewDraft(Input):
    project_id: Id
    revision: str = Field(min_length=1, max_length=128)
    ignored: bool


def _project_for(conn, target: str, kind: str) -> str:
    for project in conn.execute("SELECT id, path FROM projects ORDER BY length(path) DESC"):
        if Path(target).is_relative_to(project["path"]):
            item = {"project_id": project["id"], "project_path": project["path"]}
            try:
                deliveries._check_target(conn, item, target, kind)
            except HTTPException:
                break
            return project["id"]
    return ""


def register_task(conn: sqlite3.Connection, state: LoopState):
    """Pin the registration independently of user-supplied task metadata."""
    project_id = _project_for(conn, state.config.target.path, "task")
    if state.retry_of:
        prior = conn.execute(
            "SELECT project_id FROM retro_run_projects WHERE loop_id=?", (state.retry_of,)
        ).fetchone()
        if prior and prior["project_id"] != project_id:
            raise HTTPException(409, "Project registration changed. Start a new task.")
    conn.execute(
        "INSERT INTO retro_run_projects (loop_id,project_id) VALUES (?,?)", (state.id, project_id)
    )


def init_retrospectives():
    with db.get_conn() as conn:
        conn.executescript("""
            CREATE TABLE IF NOT EXISTS retro_run_projects (
                loop_id TEXT PRIMARY KEY REFERENCES web_runs(loop_id) ON DELETE CASCADE,
                project_id TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS retro_ignored (
                project_id TEXT NOT NULL, draft_id TEXT NOT NULL, revision TEXT NOT NULL,
                PRIMARY KEY (project_id,draft_id,revision)
            );
        """)
        # Capture legacy associations once. Even an unregistered target gets a
        # permanent empty binding, so reconnecting a path cannot adopt its runs.
        conn.execute("BEGIN IMMEDIATE")
        rows = conn.execute("""
            SELECT w.loop_id, w.kind, json_extract(l.config_json,'$.target.path') AS target
            FROM web_runs w JOIN loops l ON l.id=w.loop_id
            LEFT JOIN retro_run_projects b ON b.loop_id=w.loop_id
            WHERE b.loop_id IS NULL AND (w.kind='task' OR (w.kind='workflow'
                AND json_type(l.config_json,'$.metadata.registered_project') IS NULL))
        """).fetchall()
        for row in rows:
            project_id = _project_for(conn, row["target"] or "", row["kind"])
            conn.execute(
                "INSERT INTO retro_run_projects (loop_id,project_id) VALUES (?,?)",
                (row["loop_id"], project_id),
            )


# Deliberately exclude arbitrary strings (names, shell commands, feedback,
# error messages and diffs) even if they appear in server-generated records.
_PHASES = {
    "check": ("命令检查", "对比修改前后相同检查的退出码，核对工作目录和依赖版本。"),
    "verify": ("改动验证", "先核对基线检查，再逐项排除本轮改动引入的回归。"),
    "evaluate": ("结果评估", "核对评分标准、预期结果和实际检查结果是否一致。"),
    "plan": ("方案生成", "核对基线检查与模型调用是否都能完成，分别记录结果。"),
    "write": ("文件写入", "确认目标文件仍是预期版本，核对权限后再应用改动。"),
    "publish": ("变更写回", "对比当前工作区与启动版本，确认没有覆盖并行改动。"),
    "review": ("方案评审", "将评审意见逐条转为可核对的验收条件，确认每项都有证据。"),
    "agent": ("代理执行", "缩小目标范围，单独复核代理的输入与完成条件。"),
    "approval": ("人工确认", "核对待确认的变更范围和退回意见，重新约定通过条件。"),
    "parallel": ("并行执行", "逐条核对各分支结果，并检查合并后的改动是否冲突。"),
    "report": ("报告生成", "核对上游产物是否齐全，并检查输出位置和写入权限。"),
    "backtrack": ("回退", "检查工作区与回退前的差异，确认是否有残留改动。"),
}


def _failure(conn, run):
    if run["interrupted"]:
        return (
            "执行中断",
            "服务记录到任务中断。",
            "先确认是否仍有进程在执行，再检查未完成的写入和可恢复的步骤。",
        )
    if run["blocked"]:
        return (
            "返工受阻",
            "工作流在评审或返工阶段停止。",
            "核对可用的返工次数，确认修订与退回前的版本有实质差异。",
        )
    failed = conn.execute(
        """SELECT e.key AS position, json_extract(e.value,'$.kind') AS phase,
                  json_extract(e.value,'$.exit_code') AS code
           FROM loop_timelines t, json_each(t.entries_json) e
           WHERE t.loop_id=? AND json_extract(e.value,'$.status') IN ('failed','rejected')
           ORDER BY e.key DESC LIMIT 1""",
        (run["id"],),
    ).fetchone()
    if failed and failed["phase"] in _PHASES:
        phase, hint = _PHASES[failed["phase"]]
        fact = f"时间线第 {failed['position'] + 1} 项「{phase}」未通过"
        if failed["phase"] in ("check", "verify", "evaluate") and failed["code"] is not None:
            fact += f"，退出码为 {failed['code']}"
        return phase + "未通过", fact + "。", hint
    return (
        "执行失败",
        "任务未完成，尚未定位具体失败步骤。",
        "在时间线中找到最后完成的步骤，核对下一步的前置条件与通过标准。",
    )


def _run_summary(conn, run):
    workflow = run["kind"] == "workflow"
    label = "工作流" if workflow else "单任务"
    progress = "尚无轮次记录"
    if workflow and run["steps"]:
        progress = f"完成 {run['completed']} / {run['steps']} 步"
    elif run["current_round"]:
        progress = f"执行到第 {run['current_round']} 轮"
    facts = f"{label} {run['id']}，{progress}。"
    if run["retry_of"]:
        facts += f"本次从失败任务 {run['retry_of']} 重试。"
    if run["reworks"]:
        facts += f"工作流累计返工 {run['reworks']} 次。"
        if run["last_source"] == "human":
            facts += "最近一次由人工退回。"
        elif run["last_source"] == "review":
            facts += "最近一次由评审步骤退回。"
    if run["status"] == "failed":
        title, observation, hint = _failure(conn, run)
        check = "请补充已核实的根因、最小修复步骤，以及能证明修复有效的检查结果。"
        tag = "失败复盘"
    else:
        title = "返工后完成" if run["reworks"] else "重试后完成"
        observation = "本次执行已完成。"
        if run["reworks"]:
            hint = "把退回意见拆成检查项，在下一次进入评审前逐项验证。"
        else:
            hint = "对照原任务的失败步骤与本次结果，区分环境恢复和实际修改的作用。"
        check = "请补充两次执行之间的关键差异、验证证据和下次可以提前检查的条件。"
        tag = "返工复盘"
    summary = f"执行记录\n{facts}{observation}\n\n下次建议\n{hint}\n\n入库前核对\n{check}"
    return f"{label}{title} · {run['id']}", summary, [tag, label]


def _accepted_summary(item):
    evidence = item["acceptance"]["evidence"]
    runs = {entry["loop_id"] for entry in evidence}
    mapping = "、".join(f"AC-{i:02} → {entry['loop_id']}" for i, entry in enumerate(evidence, 1))
    history = len(item["history"])
    fact = f"交付单 {item['id']} 已验收，{len(evidence)} 条验收标准关联了 {len(runs)} 个任务。"
    if history:
        fact += f"此前重开过 {history} 次。"
    hint = (
        "同一任务覆盖多项标准时，为每一项标明独立的观察结果和判定依据。"
        if len(runs) < len(evidence)
        else "下次在开始执行前，先为每条验收标准确定对应的任务和可观察的通过条件。"
    )
    summary = (
        f"验收记录\n{fact}\n{mapping}\n\n下次建议\n{hint}\n\n入库前核对\n"
        "请对照验收说明，补充可复用的操作步骤、适用条件和未覆盖的边界。"
    )
    return f"验收证据复盘 · {item['id']}", summary, ["交付验收", "证据"]


class RetroCatalog:
    """Use the same live eligibility and source revision for preview and review."""

    def __init__(self, conn: sqlite3.Connection, project: dict, restored=None):
        self.conn = conn
        self.project = project
        self.restored = changes.restored_runs() if restored is None else restored
        self.ignored = {
            (row["draft_id"], row["revision"])
            for row in conn.execute(
                "SELECT draft_id,revision FROM retro_ignored WHERE project_id=?", (project["id"],)
            )
        }

    def _draft(self, event, target, stamp, text):
        key = f"{event}-{target}"
        title, summary, tags = text
        return {
            "type": "retro", "id": key, "revision": stamp,
            "title": title, "summary": summary, "kind": "lesson", "tags": tags,
            "project_id": self.project["id"], "project_name": self.project["name"],
            "event": event, "target_type": "delivery" if event == "accepted" else "run",
            "target_id": target, "created_at": stamp, "ignored": (key, stamp) in self.ignored,
        }

    def _runs(self, target=None):
        # Only the Web workflow runner owns workflow metadata. Single tasks
        # may submit arbitrary metadata, including fake project and rework keys.
        query = """
               SELECT l.id,l.status,l.finished_at,l.current_round,w.kind,w.interrupted,w.retry_of,
                      CASE WHEN w.kind='workflow' THEN
                          (SELECT COUNT(*) FROM json_each(l.config_json,'$.metadata.reworks'))
                          END AS reworks,
                      CASE WHEN w.kind='workflow' THEN
                          json_extract(l.config_json,'$.metadata.reworks[#-1].source')
                          END AS last_source,
                      CASE WHEN w.kind='workflow' THEN
                          json_extract(l.config_json,'$.metadata.blocked') END AS blocked,
                      CASE WHEN w.kind='workflow' THEN
                          json_extract(l.config_json,'$.metadata.completed') END AS completed,
                      CASE WHEN w.kind='workflow' THEN
                          json_extract(l.config_json,'$.metadata.step_count') END AS steps
               FROM web_runs w JOIN loops l ON l.id=w.loop_id
               LEFT JOIN retro_run_projects b ON b.loop_id=l.id
               LEFT JOIN delivery_runs r ON r.loop_id=l.id
               LEFT JOIN deliveries d ON d.id=r.delivery_id
               WHERE w.kind IN ('task','workflow') AND w.pid IS NULL AND l.finished_at<>''
                 AND (l.status='failed' OR (l.status='done' AND (w.retry_of IS NOT NULL
                      OR (w.kind='workflow' AND
                          json_type(l.config_json,'$.metadata.reworks[0]')='object'))))
                 AND (d.id IS NULL OR d.project_id=?)
                 AND CASE WHEN w.kind='workflow'
                     THEN COALESCE(json_extract(l.config_json,'$.metadata.registered_project'),
                                   b.project_id)
                     ELSE b.project_id END=?
                 AND (w.kind='task' OR json_extract(l.config_json,'$.target.path')=?)
        """
        params = [self.project["id"], self.project["id"], self.project["path"]]
        if target is not None:
            query += " AND l.id=?"
            params.append(target)
        for run in self.conn.execute(query, params):
            if run["id"] in self.restored:
                continue
            event = "failure" if run["status"] == "failed" else "rework"
            yield self._draft(event, run["id"], run["finished_at"], _run_summary(self.conn, run))

    def _accepted(self, target=None):
        rows = self.conn.execute(
            """SELECT id FROM deliveries WHERE project_id=? AND project_path=?
               AND acceptance IS NOT NULL AND (? IS NULL OR id=?)""",
            (self.project["id"], self.project["path"], target, target),
        )
        for row in rows:
            item = deliveries._details(self.conn, row["id"], self.restored)
            if item["status"] == "accepted":
                stamp = item["acceptance"]["at"]
                yield self._draft("accepted", item["id"], stamp, _accepted_summary(item))

    def lookup(self, key: str) -> dict | None:
        event, _, target = key.partition("-")
        if not target or event not in ("accepted", "failure", "rework"):
            return None
        source = self._accepted if event == "accepted" else self._runs
        return next((draft for draft in source(target) if draft["id"] == key), None)

    def drafts(self):
        yield from self._runs()
        yield from self._accepted()


@router.get("/retrospectives")
def list_drafts(request: Request, project_id: str | None = None):
    deliveries._owner(request)
    with db.get_conn() as conn:
        conn.execute("BEGIN")
        ids = [project_id] if project_id is not None else [
            row["id"] for row in conn.execute("SELECT id FROM projects")
        ]
        restored = changes.restored_runs()
        drafts = []
        for key in ids:
            try:
                project = deliveries._project(conn, key)
            except HTTPException:
                if project_id is not None:
                    raise
                continue
            drafts.extend(RetroCatalog(conn, project, restored).drafts())
        # Run timestamps are local, acceptance timestamps are UTC.
        return sorted(
            drafts, key=lambda d: datetime.fromisoformat(d["created_at"]).timestamp(), reverse=True
        )


@router.post("/retrospectives/{key}")
def review_draft(key: str, data: ReviewDraft, request: Request):
    deliveries._owner(request)
    with db.get_conn() as conn:
        conn.execute("BEGIN IMMEDIATE")
        project = deliveries._project(conn, data.project_id)
        draft = RetroCatalog(conn, project).lookup(key)
        if not draft or draft["revision"] != data.revision:
            raise HTTPException(409, "This retrospective changed. Refresh before continuing.")
        params = (data.project_id, key, data.revision)
        if data.ignored:
            if conn.execute(
                """SELECT 1 FROM knowledge_versions WHERE project_id=?
                   AND json_extract(source,'$.type')='retro' AND json_extract(source,'$.id')=?
                   AND json_extract(source,'$.revision')=?""", params,
            ).fetchone():
                raise HTTPException(409, "This retrospective is already saved.")
            conn.execute("INSERT OR IGNORE INTO retro_ignored VALUES (?,?,?)", params)
        else:
            conn.execute(
                "DELETE FROM retro_ignored WHERE project_id=? AND draft_id=? AND revision=?", params
            )
        return {**draft, "ignored": data.ignored}
