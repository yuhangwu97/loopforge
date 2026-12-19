"""Reviewable Markdown sections from a registered project's committed Git tree."""

from __future__ import annotations

import hashlib
import re
import time
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request

from loopforge import db, deliveries, projects

router = APIRouter(prefix="/api/v1/knowledge")

_MAX_FILES = 64
_MAX_FILE_BYTES = 256 * 1024
_MAX_TOTAL_BYTES = 2 * 1024 * 1024
_MAX_SECTIONS = 512
_MAX_TEXT = 2400
_SKIP = {
    "node_modules", "vendor", "dist", "build", "target", "venv", "generated", "archive",
    "archives", "tmp", "temp", "backup", "backups", "fixtures", "tests", "test", "examples",
}
_PRIVATE = re.compile(
    r"(?:^|[/._ -])(?:secrets?|credentials?|passwords?|tokens?|private|keys?|env|local|internal)"
    r"(?:$|[/._ -])|私有|私密|密钥|账号密码|保密|机密|归档|备份", re.IGNORECASE,
)
# Defense in depth. This is a local preview, and the owner must still review the
# excerpt before making any text visible to workspace members.
_SENSITIVE = re.compile(
    r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----|(?:https?|postgres(?:ql)?|mysql)://[^/:\s@]+:[^/\s@]+@"
    r"|\b(?:gh[pousr]_|github_pat_|glpat-|sk-|lf_|AKIA)[A-Za-z0-9_-]{12,}"
    r"|\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}"
    r"|\bbearer\s+[a-z0-9_./+=-]{10,}"
    r"|(?:token|password|passwd|secret|api[_ -]?key|access[_ -]?key|密码|口令|密钥)"
    r"""['"`*]{0,3}\s*[:=：]\s*['"`*]{0,3}[^\s'"`<>{}$*]""", re.IGNORECASE,
)
_HEADING = re.compile(r"^ {0,3}(#{1,6})[ \t]+(\S.*)$")
_FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def _classify(path: str):
    parts = path.casefold().split("/")
    if (
        any(p.startswith(".") or p in _SKIP for p in parts)
        or len(path) > 400 or not path.isprintable() or "\\" in path
        or _PRIVATE.search(path) or _SENSITIVE.search(path)
    ):
        return None
    name = parts[-1][:-3]
    if name == "agents":
        return "rule", "AGENTS"
    if name.startswith("readme"):
        return "practice", "README"
    if re.search(r"(?:^|[/_. -])adrs?(?:[/_. -]|\d|$)|架构决策", path[:-3], re.IGNORECASE):
        return "decision", "ADR"
    if re.search(r"(?:^|[/_. -])prds?(?:[/_. -]|\d|$)|需求文档|产品需求", path[:-3], re.IGNORECASE):
        return "rule", "PRD"
    if re.search(
        r"(?:^|[/_. -])(?:development|standards?|developer)(?:[/_. -]|$)"
        r"|contributing|(?:dev|developer|coding|style)[-_ ]?(?:guide|standards?|style)"
        r"|guidelines|conventions|开发规范|开发指南|工程规范|编码规范|开发约定", path, re.IGNORECASE,
    ):
        return "rule", "Guidelines"
    if re.search(r"runbooks?|运维手册|排障手册", path, re.IGNORECASE):
        return "practice", "Runbook"
    return None


@dataclass(frozen=True)
class _Document:
    path: str
    blob: str
    size: int
    kind: str
    tag: str


@lru_cache(maxsize=8)
def _index(root: Path, project_id: str, commit: str):
    """Cache only Git metadata. Never follow symlinks, submodules or worktree paths."""
    files = {}
    skipped = total = 0
    tree = projects._git(root, "--no-replace-objects", "ls-tree", "-rlz", commit)
    for record in tree.split(b"\0"):
        if not record.lower().endswith(b".md"):
            continue
        info, raw_path = record.split(b"\t", 1)
        mode, kind, sha, length = info.split()
        try:
            path = raw_path.decode()
        except UnicodeDecodeError:
            skipped += 1
            continue
        category = _classify(path)
        if (
            not category or mode not in (b"100644", b"100755")
            or kind != b"blob" or not length.isdigit()
        ):
            skipped += 1
            continue
        size = int(length)
        if (
            not 0 < size <= _MAX_FILE_BYTES or len(files) >= _MAX_FILES
            or total + size > _MAX_TOTAL_BYTES
        ):
            skipped += 1
            continue
        total += size
        key = _digest(project_id + "\0" + path)[:24]
        files[key] = _Document(path, sha.decode("ascii"), size, *category)
    return files, skipped


def _sections(text: str):
    """Ignore headings inside fenced blocks. Number siblings only for duplicate titles."""
    headings = []
    seen = {}
    fence = ""
    start = 1
    lines = text.splitlines(keepends=True)
    for number, line in enumerate(lines, 1):
        if boundary := _FENCE.match(line):
            marker = boundary[1]
            if not fence:
                fence = marker
            elif marker.startswith(fence) and not line[boundary.end():].strip():
                fence = ""
            continue
        match = _HEADING.match(line) if not fence else None
        if not match:
            continue
        yield headings, start, "".join(lines[start - 1:number - 1])
        level, title = len(match[1]), match[2].strip()
        headings = [h for h in headings if h[0] < level]
        key = (*headings, level, title)
        seen[key] = seen.get(key, 0) + 1
        headings.append((level, title, seen[key]))
        start = number + 1
    yield headings, start, "".join(lines[start - 1:])


def _chunks(text: str, line: int):
    # Keep the complete content available, even when a section exceeds a note's limit.
    while text:
        cut = len(text)
        if cut > _MAX_TEXT:
            cut = text.rfind("\n", 0, _MAX_TEXT) + 1 or _MAX_TEXT
        content = text[:cut]
        if content.strip():
            leading = len(content) - len(content.lstrip())
            yield line + content.count("\n", 0, leading), content.strip()
        text = text[cut:]
        line += content.count("\n")


class DocumentCatalog:
    """One immutable HEAD per request. A note ID selects its own file and heading."""

    def __init__(self, project: dict):
        self.root = Path(project["path"])
        self.project = project
        self.commit = ""
        self.files = {}
        self.skipped = 0
        self.loaded = {}
        self.deadline = time.monotonic() + 10

    def _load_index(self):
        if self.commit:
            return
        if time.monotonic() > self.deadline:
            raise HTTPException(504, "Git timed out. Check the repository and retry.")
        if projects._identity(self.root) != self.project["identity"]:
            raise HTTPException(409, "The project directory changed.")
        commit = projects._git(
            self.root, "--no-replace-objects", "rev-parse", "--verify", "HEAD^{commit}"
        ).decode("ascii").strip()
        self.files, self.skipped = _index(self.root, self.project["id"], commit)
        self.commit = commit

    def _read(self, key: str) -> dict:
        if key in self.loaded:
            return self.loaded[key]
        if time.monotonic() > self.deadline:
            raise HTTPException(504, "Git timed out. Check the repository and retry.")
        doc = self.files[key]
        results = {}
        self.loaded[key] = results
        raw = projects._git(self.root, "--no-replace-objects", "cat-file", "blob", doc.blob)
        try:
            text = raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = ""
        if not text or "\0" in text or len(raw) != doc.size or "PRIVATE KEY-----" in text:
            self.skipped += 1
            return results

        for headings, start, body in _sections(text):
            if not body.strip():
                continue
            if _SENSITIVE.search(body) or any(
                len(title) > 512 or _SENSITIVE.search(title) for _, title, _ in headings
            ):
                self.skipped += 1
                continue
            title = headings[-1][1] if headings else Path(doc.path).stem
            for part, (line, content) in enumerate(_chunks(body, start), 1):
                if len(results) >= _MAX_SECTIONS:
                    self.skipped += 1
                    return results
                suffix = "" if part == 1 else f" · {part}"
                uid = key + _digest(repr((headings, part)))[:24]
                results[uid] = {
                    "type": "document", "id": uid, "revision": _digest(content),
                    "path": doc.path, "line": line, "commit": self.commit,
                    "title": title[:100 - len(suffix)] + suffix, "summary": content,
                    "kind": doc.kind, "tags": [doc.tag],
                }
        return results

    def lookup(self, key: str) -> dict | None:
        """An inaccessible repository invalidates the reference without hiding other notes."""
        if not re.fullmatch("[0-9a-f]{48}", key):
            return None
        try:
            self._load_index()
            if key[:24] in self.files:
                return self._read(key[:24]).get(key)
        except HTTPException:
            if not self.commit:
                self.deadline = 0  # Do not retry a failed HEAD for every note in this request.
            return None
        return None

    def scan(self) -> dict:
        self._load_index()
        items = []
        for key in self.files:
            if len(items) == _MAX_SECTIONS:
                self.skipped += 1
                continue
            rows = list(self._read(key).values())
            remaining = _MAX_SECTIONS - len(items)
            self.skipped += max(0, len(rows) - remaining)
            items.extend(rows[:remaining])
        return {"revision": self.commit, "skipped": self.skipped, "items": items}


@router.get("/documents")
def documents(project_id: str, request: Request):
    deliveries._owner(request)
    with db.get_conn() as conn:
        project = deliveries._project(conn, project_id)
    return DocumentCatalog(project).scan()
