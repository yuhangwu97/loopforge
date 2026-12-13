"""Select bounded source excerpts, favoring the files named by failing checks."""

from __future__ import annotations

import os
import re
from pathlib import Path

EXTENSIONS = {
    ".py",
    ".js",
    ".jsx",
    ".ts",
    ".tsx",
    ".vue",
    ".go",
    ".rs",
    ".java",
    ".c",
    ".cpp",
    ".h",
    ".sql",
    ".yaml",
    ".yml",
    ".json",
    ".toml",
    ".css",
    ".html",
    ".sh",
    ".rb",
    ".php",
    ".kt",
    ".swift",
    ".cs",
}
SKIP = {"node_modules", "venv", "target", "__pycache__", "dist", "build"}
MAX_CONTEXT = 24000


def _candidates(root, patterns, generate):
    for directory, dirs, names in os.walk(root):
        dirs[:] = sorted(d for d in dirs if not d.startswith(".") and d not in SKIP)
        for name in sorted(names):
            file = Path(directory) / name
            if name.startswith(".") or file.is_symlink() or not file.is_file():
                continue
            rel = file.relative_to(root)
            if patterns:
                if not any(file.match(str(root / p)) or root / p in file.parents for p in patterns):
                    continue
            elif file.suffix not in EXTENSIONS and not (
                generate and file.suffix in {".md", ".txt"}
            ):
                continue
            yield rel


def _excerpt(file, line, limit):
    with file.open(errors="replace") as f:
        if not line:
            return f.read(limit)
        # Keep the reported line visible even in a long file.
        before = []
        for n, text in enumerate(f, 1):
            if n == line:
                return "".join(before)[-limit // 3 :] + text[:limit] + f.read(limit)
            before = [*before[-14:], text[:300]]
        f.seek(0)
        return f.read(limit)


def source_context(path: Path, evidence="", patterns=(), *, generate=False):
    root = path.resolve(strict=True)
    # Resolve references against enumerated candidates only. Never open paths from logs.
    evidence = evidence[:32000].replace(str(root.parent if root.is_file() else root) + "/", "")
    references = {}
    for hit in re.finditer(r"""([\w./@+-]+\.[\w]+)(?::(\d+)|["'], line (\d+))?""", evidence):
        key = hit[1].removeprefix("./")
        references.setdefault(key, 0)
        if hit[2] or hit[3]:
            references[key] = int((hit[2] or hit[3])[:8])
    if root.is_file():
        excerpt = _excerpt(root, references.get(root.name, 0), 8000)
        return f"=== {root.name} ===\n{excerpt[:8000]}"
    files = list(_candidates(root, patterns, generate))
    if patterns and not files:
        raise ValueError("No source files matched the configured context paths")
    related = {Path(key).stem.removeprefix("test_").removesuffix("_test") for key in references}

    def rank(rel):
        if rel.as_posix() in references:
            return 0
        if rel.name in references:
            return 1
        if rel.stem in related:
            return 2
        if rel.parts[0] in {"src", "lib", "app", "pkg"}:
            return 3
        return 4

    result = ""
    for rel in sorted(files, key=rank):
        line = references.get(rel.as_posix(), references.get(rel.name, 0))
        limit = 6000 if rank(rel) < 3 else 2400
        excerpt = _excerpt(root / rel, line, limit)[:limit]
        if "\0" not in excerpt:
            result += f"=== {rel.as_posix()} ===\n{excerpt}\n\n"
        if len(result) >= MAX_CONTEXT:
            break
    return result[:MAX_CONTEXT]
