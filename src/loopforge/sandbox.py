"""Disposable Docker checks. Only a source archive crosses the container boundary."""

from __future__ import annotations

import asyncio
import os
import shutil
import subprocess
import tarfile
import tempfile
import uuid
from pathlib import Path

from loopforge.artifacts import read_archive, validate_path
from loopforge.paths import child_env

IMAGE = "loopforge-sandbox:local"
SKIP_DIRS = {".git", ".venv", "venv", "node_modules", "__pycache__", ".pytest_cache"}
MAX_SOURCE = 160 * 1024 * 1024
MAX_OUTPUT = 2 * 1024 * 1024


def sandbox_status() -> str:
    """Inspect only the configured local image. Do not pull, run or return Docker logs."""
    if not shutil.which("docker"):
        return "missing_cli"
    image = os.environ.get("LOOPFORGE_SANDBOX_IMAGE", IMAGE)
    if not image or image.startswith("-") or any(ch.isspace() for ch in image):
        return "invalid_image"

    def probe(*args: str) -> bool:
        return subprocess.run(
            ["docker", *args], env=child_env(), timeout=4, check=False,
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        ).returncode == 0

    try:
        if probe("image", "inspect", image):
            return "ready"
        if probe("version", "--format", "{{.Server.Version}}"):
            return "missing_image"
    except (OSError, subprocess.TimeoutExpired):
        pass
    return "unavailable"


def _archive(target: Path):
    single_file = target.is_file()
    if not single_file and not target.is_dir():
        raise ValueError(f"Missing Docker check target: {target}")
    root = target.parent if single_file else target
    stream = tempfile.TemporaryFile()  # noqa: SIM115 - caller owns the stream after archiving
    try:
        size = 0
        with tarfile.open(fileobj=stream, mode="w") as tar:
            entries = [(root, [], [target.name])] if single_file else os.walk(root)
            for folder, dirs, files in entries:
                dirs[:] = [d for d in dirs if d not in SKIP_DIRS and not d.startswith(".env")]
                for name in files:
                    path = Path(folder) / name
                    if name.startswith(".env") or name in (
                        ".git",
                        "loopforge.db",
                        "loopforge.db-wal",
                        "loopforge.db-shm",
                    ):
                        continue
                    if path.is_symlink() or not path.is_file():
                        continue
                    size += path.stat().st_size
                    if size > MAX_SOURCE:
                        raise ValueError("Docker check input exceeds 160 MiB")
                    tar.add(path, arcname=path.relative_to(root), recursive=False)
        stream.seek(0)
        return stream
    except BaseException:
        stream.close()
        raise


async def _remove(name: str):
    cleanup = await asyncio.create_subprocess_exec(
        "docker",
        "container",
        "rm",
        "--force",
        name,
        env=child_env(),
        stdout=asyncio.subprocess.DEVNULL,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        _, err = await asyncio.wait_for(cleanup.communicate(), 15)
    except asyncio.TimeoutError:
        cleanup.kill()
        await cleanup.wait()
        raise RuntimeError(f"Could not confirm removal of {name}") from None
    if cleanup.returncode and b"No such container" not in err:
        raise RuntimeError(
            f"Could not confirm removal of {name}: {err.decode(errors='replace')[:300]}"
        )


async def _read(proc):
    output = bytearray()
    while chunk := await proc.stdout.read(65536):
        output.extend(chunk)
        if len(output) > MAX_OUTPUT:
            raise RuntimeError("Docker check output exceeded 2 MiB")
    await proc.wait()
    return bytes(output)


async def docker_check(
    path: Path, command: str, timeout: int, *, outputs: dict[str, str] | None = None
) -> tuple[int, str]:
    name = "loopforge-check-" + uuid.uuid4().hex
    image = os.environ.get("LOOPFORGE_SANDBOX_IMAGE", IMAGE)
    if not image or image.startswith("-") or any(ch.isspace() for ch in image):
        raise ValueError("Invalid LOOPFORGE_SANDBOX_IMAGE")
    marker = uuid.uuid4().hex
    script = "mkdir work && cd work && tar -xf - || exit 125; "
    if outputs:
        for filename in outputs:
            validate_path(filename)
        # Keep the check unprivileged. Only parse requested regular tar members in memory.
        script += (
            '/bin/sh -c "$1" || exit $?; shift; '
            f'printf %s {marker}; tar --no-recursion -cf - -- "$@" || exit 125'
        )
    else:
        script += 'exec /bin/sh -c "$1"'
    args = [
        "docker",
        "run",
        "--rm",
        "--name",
        name,
        "--pull=never",
        "--interactive",
        "--network=none",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        "--read-only",
        "--user=65534:65534",
        "--memory=512m",
        "--memory-swap=512m",
        "--cpus=1",
        "--pids-limit=128",
        "--tmpfs=/tmp:rw,nosuid,nodev,size=256m,mode=1777",
        "--workdir=/tmp",
        "--env=HOME=/tmp",
        "--entrypoint=/bin/sh",
        image,
        "-c",
        script,
        "loopforge",
        command,
        *(outputs or {}),
    ]
    with await asyncio.to_thread(_archive, path) as source:
        try:
            proc = await asyncio.create_subprocess_exec(
                *args,
                stdin=source,
                env=child_env(),
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.STDOUT,
            )
        except FileNotFoundError as exc:
            raise RuntimeError("Docker CLI unavailable. Sandbox cannot run.") from exc
        try:
            try:
                output = await asyncio.wait_for(_read(proc), timeout)
            except asyncio.TimeoutError as exc:
                raise RuntimeError(f"Docker check timed out after {timeout}s") from exc
        except BaseException:
            if proc.returncode is None:
                try:
                    proc.kill()
                except ProcessLookupError:
                    pass
            try:
                await proc.communicate()
            finally:
                await _remove(name)
            raise
    if outputs and proc.returncode == 0:
        output, sep, archive = output.partition(marker.encode())
        if not sep:
            raise RuntimeError("Missing Docker output archive")
        outputs.update(read_archive(archive, list(outputs)))
    output = output.decode(errors="replace").strip()
    if proc.returncode in (125, 126, 127, 137) or proc.returncode < 0:
        raise RuntimeError(
            f"Docker check failed (exit {proc.returncode}, image {image}): {output[:500]}"
        )
    return proc.returncode, output
