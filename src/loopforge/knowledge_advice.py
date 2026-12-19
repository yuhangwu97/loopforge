"""Local recommendations and explainable checks against the project's current rules."""

from __future__ import annotations

import re

from fastapi import APIRouter, Request
from pydantic import Field

from loopforge import db, deliveries, knowledge
from loopforge.deliveries import Id, Input

router = APIRouter(prefix="/api/v1/knowledge")


class Goal(Input):
    project_id: Id
    goal: str = Field(min_length=1, max_length=8000)


# Match identifiers as a unit. Short overlapping terms let users find Chinese
# phrases without a separate index, tokenizer download, or remote embeddings.
_WORDS = re.compile(r"[a-z0-9_]+(?:[./-][a-z0-9_]+)*|[\u3400-\u9fff]+")
_NOISE = {
    "工作", "工作流", "项目", "任务", "操作", "处理", "这个", "当前", "使用", "需要", "要求", "确认", "进行", "保持",
    "实现", "内容", "提供", "更新", "修改", "检查", "记录", "一个", "确保", "相关", "方案", "是否", "可以", "文件",
    "结果", "功能", "知识", "参考", "生成", "请用", "必须", "统一", "改为", "默认", "允许", "所有", "已有", "原有",
    "禁止", "不得", "this", "with", "without", "the", "and", "or", "existing", "should", "will",
    "for", "all", "must", "from", "into", "only", "your", "that", "use", "not", "project",
    "new", "run", "task", "make", "please", "add", "step", "change", "support", "return",
}
_ACTIONS = (
    (
        "retention",
        r"保留|维持|兼容|留存|保存|支持|keep|retain|preserve|support",
        r"删除|移除|去掉|清除|清空|废弃|丢弃|取消|放弃|下线|停用|舍弃|drop|remove|delete|discard|deprecate",
    ),
    ("case", r"小写|lowercase|lower[ -]case", r"大写|uppercase|upper[ -]case"),
    ("mode", r"人工|手工|手动|manual(?:ly)?", r"自动|automatic(?:ally)?"),
    ("access", r"只读|仅读|read[ -]only", r"写入|写回|读写|可写|write|writable"),
    ("switch", r"启用|开启|打开|enable", r"禁用|关闭|停用|disable"),
    ("location", r"本地|本机|离线|local|offline", r"云端|联网|远程|remote|online"),
    ("format", r"同步执行|同步调用|synchronous", r"异步执行|异步调用|asynchronous"),
)
_NEGATIVE = re.compile(
    r"(?:禁止|不允许|不得|无需|不能|不可|不要|严禁|避免|切勿|不再|不|"
    r"\b(?:never|not|avoid|forbid|without|disable|disallow|prohibit)\b)\s*"
    r"(?:直接|擅自|随意|继续|再|强制|默认|对外|在此|以任何方式)?\s*$"
)
_VERBS = re.compile(
    r"导出|导入|上传|下载|展示|显示|发送|同步|公开|分享|泄露|访问|读取|暴露|提交|合并|发布|部署|"
    r"调用|跳过|绕过|覆盖|执行|重置|修改|更改|改写|接入|采用|使用|引入|添加|新增|包含|返回|存储|引用|"
    r"\b(?:export|import|upload|download|show|send|sync|share|access|expose|commit|merge|"
    r"publish|deploy|override|change|use|add|include|return|store|allow)\b"
)
_EQUIVALENTS = {
    "显示": "展示",
    "更改": "修改",
    "改写": "修改",
    "采用": "使用",
    "引入": "使用",
    "新增": "添加",
}
_SIGNALS = [
    (key, re.compile(r"(?<![a-z])(?:" + words + r")(?![a-z])"), sign)
    for key, positive, negative in _ACTIONS
    for words, sign in ((positive, 1), (negative, -1))
]
_FILLER = re.compile(
    r"必须|仅可|只允许|要求|禁止|不允许|允许|需要|不得|无需|不能|不可|不要|严禁|不再|"
    r"直接|统一|默认|改为|继续|务必|原有|所有|应该|始终|仍然|对于|分别|请|"
    r"\b(?:never|always|not|allow|forbid|avoid|must|only|should|without|please)\b"
)


def _terms(text):
    result = set()
    # “构建目录中的源文件” and “历史记录中的渠道” share a connector, not a topic.
    for word in _WORDS.findall(re.sub("中的|里的|的", " ", text.lower())):
        if word[0] >= "\u3400":
            for size in (2, 3):
                result.update(word[i : i + size] for i in range(len(word) - size + 1))
        elif len(word) > 1 and not word.isdigit():
            result.add(word)
    return result - _NOISE


def _snippets(text):
    # Use original excerpts for review. Bound long paragraphs and keep version
    # numbers or file extensions intact when splitting English sentences.
    for part in re.split(r"[\n。！？；;!?]+|\.(?=\s|$)", text):
        part = part.strip()
        for pos in range(0, len(part), 280):
            yield part[pos : pos + 280]


def _actions(text):
    for key, pattern, sign in _SIGNALS:
        for hit in pattern.finditer(text):
            yield key, hit, sign
    for hit in _VERBS.finditer(text):
        yield "verb-" + _EQUIVALENTS.get(hit[0], hit[0]), hit, 1


def _clauses(text):
    for snippet in _snippets(text):
        for clause in re.split(r"[,，]", snippet):
            clause = clause.strip()
            if not clause:
                continue
            low = clause.lower()
            signals, objects = {}, {}
            # “禁止自动引用” constrains the mode, not every use of “引用”.
            # Keep the direct object as well: two rules about one template
            # may require it to store steps but forbid storing project links.
            for key, hit, sign in _actions(low):
                direction = -sign if _NEGATIVE.search(low[: hit.start()]) else sign
                signals.setdefault(key, set()).add(direction)
                if key in ("retention", "switch") or key.startswith("verb-"):
                    tail = _FILLER.sub(" ", low[hit.end() :])
                    objects.setdefault(key, set()).update(_terms(_VERBS.sub(" ", tail)))

            if not signals:
                continue
            # Require a shared subject independent of the opposing verbs.
            subject = _VERBS.sub(" ", low)
            for _, pattern, _ in _SIGNALS:
                subject = pattern.sub(" ", subject)
            terms = _terms(_FILLER.sub(" ", subject))
            if terms:
                yield clause, terms, signals, objects


def _matches(terms, text, count=3):
    # Display the shared Chinese phrase, not a bag of overlapping trigrams.
    phrases = set()
    for word in _WORDS.findall(text.lower()):
        if word[0] < "\u3400":
            continue
        start = 0
        for end in range(3, len(word) + 2):
            if end <= len(word) and word[end - 3 : end] in terms:
                continue
            if end - start > 3:
                phrases.add(word[start : end - 1])
            start = end - 2
    chosen = []
    for term in sorted(terms | phrases, key=lambda s: (-len(s), s)):
        if any(term in other for other in chosen):
            continue
        chosen.append(term)
        if len(chosen) == count:
            break
    return chosen


def _conflicts(goal_by_term, text):
    # A chapter may cover several changes. Prefer the most specific excerpt
    # for each request, even if a less relevant rule appears earlier.
    best = {}
    for evidence, terms, signals, objects in _clauses(text):
        candidates = {i: item for term in terms for i, item in goal_by_term.get(term, ())}
        for i in sorted(candidates):
            request, subjects, intent, targets = candidates[i]
            common = terms & subjects
            if request in best and len(common) <= best[request][0]:
                continue
            for key, polarity in signals.items():
                other = intent.get(key)
                if not other or len(polarity) != 1 or len(other) != 1 or polarity == other:
                    continue
                left, right = objects.get(key), targets.get(key)
                if left and right and left.isdisjoint(right):
                    continue
                best[request] = len(common), {
                    "request": request,
                    "evidence": evidence,
                    "matched": _matches(common, evidence),
                    "reason": "restriction" if key.startswith("verb-") else key,
                }
                break
    for _, result in best.values():
        yield result


def _score(entry, query, uses):
    title = _terms(entry["title"])
    tags = _terms(" ".join(entry["tags"]))
    corpus = _terms(entry["content"])
    hits = query & (title | tags | corpus)
    if not hits:
        return None
    primary = hits & (title | tags)
    matched = _matches(hits, entry["title"] + "\n" + entry["content"])
    if not primary and len(hits) == 1 and len(matched[0]) < 3:
        return None
    # Past use may break a tie; it must never surface unrelated entries.
    weight = 4 * len(primary) + len(hits) + min(uses, 4) / 5
    excerpt = max(
        _snippets(entry["content"]), key=lambda line: len(query & _terms(line)), default=""
    )
    return weight, matched, excerpt


def _accepted_adrs(conn, catalog, project, notes):
    # Include human-approved ADR reasons that have not yet been curated. Never
    # reintroduce a decision separately after its knowledge entry was retired.
    curated = {n["source"]["id"] for n in notes if (n["source"] or {}).get("type") == "adr"}
    rows = conn.execute(
        """SELECT a.loop_id FROM architecture_decisions a JOIN loops l ON l.id=a.loop_id
           WHERE a.status='accepted' AND json_extract(l.config_json,'$.target.path')=?
           ORDER BY a.decided_at DESC""",
        (project["path"],),
    )
    for row in rows:
        key = row["loop_id"]
        if key in curated:
            continue
        if source := catalog.source(project, "adr", key):
            yield {
                "id": key,
                "title": source["title"],
                "content": source["summary"],
                "kind": "decision",
                "version": None,
                "tags": [],
            }


@router.post("/advice")
def advise(data: Goal, request: Request):
    """No writes, model calls, or selection side effects. Exclude invalidated sources."""
    deliveries._owner(request)
    query = _terms(data.goal)
    by_term = {}
    for i, clause in enumerate(_clauses(data.goal)):
        for term in clause[1]:
            by_term.setdefault(term, []).append((i, clause))
    ranked, conflicts = [], []
    with db.get_conn() as conn:
        conn.execute("BEGIN")
        project = deliveries._project(conn, data.project_id)
        catalog = knowledge._Catalog(conn)
        notes = knowledge._notes(conn, catalog, data.project_id)
        entries = [n for n in notes if n["status"] == "active"]
        entries.extend(_accepted_adrs(conn, catalog, project, notes))
        usage = {
            (row["id"], row["version"]): row["n"]
            for row in conn.execute(
                """SELECT json_extract(ref.value,'$.id') AS id,
                          json_extract(ref.value,'$.version') AS version, count(*) AS n
                   FROM web_runs w JOIN loops l ON l.id=w.loop_id
                   JOIN json_each(l.config_json,'$.metadata.knowledge_refs') ref
                   WHERE w.kind='workflow' AND l.status='done'
                     AND json_extract(l.config_json,'$.metadata.registered_project')=?
                   GROUP BY 1, 2""",
                (data.project_id,),
            )
        }
    for entry in entries:
        ident = {key: entry[key] for key in ("id", "title", "kind", "version")}
        uses = usage.get((entry["id"], entry["version"]), 0)
        check = entry["kind"] in ("rule", "decision") or (
            (entry.get("source") or {}).get("type") in ("document", "adr")
        )
        start = len(conflicts)
        if check and by_term:
            conflicts.extend({**ident, **hit} for hit in _conflicts(by_term, entry["content"]))
        if entry["version"] and (score := _score(entry, query, uses)):
            weight, matched, excerpt = score
            ranked.append(
                (
                    (len(conflicts) > start, weight),
                    {
                        **ident,
                        "matched": matched,
                        "excerpt": excerpt,
                        "uses": uses,
                    },
                )
            )
    ranked.sort(key=lambda pair: pair[0], reverse=True)
    conflicts.sort(key=lambda item: data.goal.find(item["request"]))
    return {
        "project_id": data.project_id,
        "checked": len(entries),
        "suggestions": [item for _, item in ranked[:3]],
        "conflicts": conflicts[:6],
        "conflict_count": len(conflicts),
    }
