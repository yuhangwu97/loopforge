"""Run real containers only with an explicitly built local sandbox image."""

import asyncio
import shutil
import subprocess
from pathlib import Path

import pytest

from loopforge.sandbox import IMAGE, docker_check


@pytest.fixture
def docker(monkeypatch):
    if (
        not shutil.which("docker")
        or subprocess.run(
            ["docker", "image", "inspect", IMAGE], check=False, capture_output=True
        ).returncode
    ):
        pytest.skip("Build loopforge-sandbox:local to exercise Docker checks")
    monkeypatch.delenv("LOOPFORGE_SANDBOX_IMAGE", raising=False)


async def test_sandbox_has_no_host_mount_env_or_network(tmp_path, docker, monkeypatch):
    monkeypatch.setenv("LOOPFORGE_PRIVATE", "secret")
    source = tmp_path / "source.py"
    source.write_text("host")
    (tmp_path / ".env").write_text("secret")
    (tmp_path / "link").symlink_to(source)
    code, output = await docker_check(
        tmp_path,
        """
        set -e
        test "$(id -u)" = 65534
        test -z "$LOOPFORGE_PRIVATE"
        test ! -e .env && test ! -e link || exit 3
        test ! -e /var/run/docker.sock
        python -c 'import socket, errno; assert socket.socket().connect_ex(("192.0.2.1", 80)) == errno.ENETUNREACH'
        grep -q ' / .*ro,' /proc/mounts
        grep -q host source.py
        echo overwritten > source.py
        python -m pytest --version
        exit 1
    """,
        15,
    )
    assert code == 1 and "pytest" in output, output
    assert source.read_text() == "host"


async def test_no_host_fallback_for_missing_image(tmp_path, docker, monkeypatch):
    monkeypatch.setenv("LOOPFORGE_SANDBOX_IMAGE", "loopforge-missing-image:local")
    with pytest.raises(RuntimeError, match="Docker check failed"):
        await docker_check(tmp_path, f"touch '{tmp_path}/marker'", 10)
    assert not (tmp_path / "marker").exists()


@pytest.mark.parametrize("cancel", [True, False])
async def test_sandbox_timeout_and_cancel_cleanup(tmp_path, docker, monkeypatch, cancel):
    import uuid

    token = uuid.uuid4()
    monkeypatch.setattr("loopforge.sandbox.uuid.uuid4", lambda: token)
    name = "loopforge-check-" + token.hex

    def running():
        return subprocess.check_output(
            ["docker", "ps", "-a", "--filter", f"name={name}", "-q"]
        ).strip()

    task = asyncio.create_task(docker_check(tmp_path, "sleep 30", 30 if cancel else 1))
    if cancel:
        for _ in range(40):
            await asyncio.sleep(0.1)
            if running():
                break
        assert running()
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
    else:
        with pytest.raises(RuntimeError, match="timed out"):
            await task
    assert not running()


async def test_docker_example_runs_nested_steps_in_clean_copies(tmp_path, docker, monkeypatch):
    from loopforge import db
    from loopforge.workflow import Workflow, WorkflowEngine

    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "history.db"))
    db.init_db()
    project = tmp_path / "source"
    project.mkdir()
    (project / "test_example.py").write_text(
        "import os\ndef test_sandbox():\n"
        "    assert os.getuid() == 65534\n"
        "    open('sandbox-only', 'w').close()\n"
    )
    for cmd in [
        ["init", "-q"],
        ["add", "."],
        ["-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "base"],
    ]:
        await asyncio.to_thread(subprocess.run, ["git", *cmd], cwd=project, check=True)
    spec = Workflow.read(Path(__file__).parents[1] / "examples" / "parallel.yaml")
    state = await WorkflowEngine(spec, project).run()
    assert state.status == "done", state.errors
    assert state.config.constraints.sandbox
    assert [r.exit_code for r in state.rounds] == [0, 1, 0, 1]
    assert "otherwise" in state.rounds[2].plan
    assert not (project / "sandbox-only").exists()


async def test_capture_declared_docker_output_without_host_mount(tmp_path, docker):
    outputs = {"report.txt": ""}
    result = await docker_check(
        tmp_path, "echo ready; echo evidence > report.txt", 10, outputs=outputs
    )
    assert result == (0, "ready") and outputs["report.txt"] == "evidence\n"
    assert not (tmp_path / "report.txt").exists()
    with pytest.raises(ValueError, match="link"):
        await docker_check(tmp_path, "ln -s /etc/passwd report.txt", 10, outputs=outputs)
