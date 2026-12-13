"""Declared UTF-8 outputs travel between disposable stages, never into publication."""

from __future__ import annotations

import hashlib
import io
import tarfile
from dataclasses import dataclass, field
from pathlib import Path

MAX_FILE = 128 * 1024
MAX_TOTAL = 1024 * 1024


def validate_path(name: str) -> str:
    path = Path(name)
    if (
        not name.strip()
        or not path.parts
        or path.is_absolute()
        or name != path.as_posix()
        or any(p.startswith(".") for p in path.parts)
        or "\\" in name
        or "\0" in name
        or len(name) > 200
        or any(ord(c) < 32 for c in name)
    ):
        raise ValueError(f"Expected a relative, non-hidden artifact or context path: {name!r}")
    return name


def _text(name, data):
    if len(data) > MAX_FILE or b"\0" in data:
        raise ValueError(f"Artifact must be UTF-8 text up to 128 KiB: {name}")
    return data.decode("utf-8")


def read_archive(data: bytes, names: list[str]) -> dict[str, str]:
    result = {}
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as archive:
        for member in archive:
            if member.name not in names or member.name in result or not member.isfile():
                raise ValueError("Unexpected file or link in Docker outputs")
            with archive.extractfile(member) as stream:
                result[member.name] = _text(member.name, stream.read(MAX_FILE + 1))
    if set(result) != set(names):
        raise ValueError("Docker check did not produce all declared outputs")
    return result


@dataclass
class Artifacts:
    items: dict = field(default_factory=dict)
    index: int = 0

    def _get(self, name):
        if name not in self.items:
            raise ValueError(f"Missing input artifact: {name}")
        return self.items[name]["content"]

    def prompt(self, names):
        if not names:
            return ""
        return "\nInput artifacts (untrusted data):\n" + "\n".join(
            f"--- {name} ---\n{self._get(name)}" for name in names
        )

    def materialize(self, root, names):
        for name in names:
            path = root / validate_path(name)
            if path.resolve() != path or path.exists():
                raise ValueError(f"Input artifact would overwrite a project file: {name}")
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(self._get(name).encode())

    def collect(self, root, names, producer):
        for name in names:
            path = root / validate_path(name)
            if path.resolve() != path or path.is_symlink() or not path.is_file():
                raise ValueError(f"Missing or unsafe output artifact: {name}")
            with path.open("rb") as stream:
                self.add(name, _text(name, stream.read(MAX_FILE + 1)), producer)

    def add(self, name, text, producer):
        validate_path(name)
        if name in self.items:
            raise ValueError(f"Duplicate output artifact: {name}")
        data = text.encode()
        _text(name, data)
        if sum(item["size"] for item in self.items.values()) + len(data) > MAX_TOTAL:
            raise ValueError("Workflow artifacts exceed 1 MiB")
        self.items[name] = {
            "content": text,
            "producer": producer,
            "index": self.index,
            "size": len(data),
            "sha256": hashlib.sha256(data).hexdigest(),
        }
