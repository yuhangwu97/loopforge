"""Run the SDK client against the actual stdio server and a local API process."""

import asyncio
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client


@pytest.fixture
def service(tmp_path, monkeypatch):
    project = tmp_path / "project"
    project.mkdir()
    (project / "sample.txt").write_text("ok")
    for cmd in [
        ["init", "-q"],
        ["add", "."],
        ["-c", "user.name=Test", "-c", "user.email=test@example.org", "commit", "-qm", "initial"],
    ]:
        subprocess.run(["git", *cmd], cwd=project, check=True)
    catalog = tmp_path / "catalog"
    catalog.mkdir()
    (catalog / "check.yaml").write_text("""version: 1
name: Checks
dag:
  needs: {save: [], gate: [save]}
steps:
  - name: save
    command: cat sample.txt > report.md
    outputs: [report.md]
  - name: gate
    inputs: [report.md]
    command: grep ok report.md && test -e "$READY"
""")
    (catalog / "slow.yaml").write_text(
        "version: 1\nname: Sleep\nsteps: [{name: slow, command: sleep 30}]"
    )
    ready = tmp_path / "ready"
    monkeypatch.setenv("READY", str(ready))
    monkeypatch.setenv("LOOPFORGE_DB", str(tmp_path / "mcp.db"))
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        process = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "loopforge.server:app", "--fd", str(sock.fileno())],
            pass_fds=(sock.fileno(),),
            stdout=subprocess.DEVNULL,
        )
        try:
            with httpx.Client(trust_env=False, timeout=1) as client:
                for _ in range(80):
                    try:
                        client.get(f"http://127.0.0.1:{port}/health").raise_for_status()
                        break
                    except httpx.RequestError:
                        time.sleep(0.1)
                else:
                    pytest.fail("API startup failed")
            yield project, catalog, port, ready
        finally:
            process.terminate()
            process.wait(timeout=10)


async def test_stdio_lifecycle(service):
    project, catalog, port, ready = service
    server = StdioServerParameters(
        command=str(Path(sys.prefix) / "bin" / "loopforge"),
        args=["mcp", "--target", str(project), "--workflows", str(catalog), "--port", str(port)],
        env={"PATH": os.environ["PATH"], "PYTHONDONTWRITEBYTECODE": "1"},
    )
    async with stdio_client(server) as streams, ClientSession(*streams) as client:
        await client.initialize()
        tools = await client.list_tools()
        assert {t.name for t in tools.tools} == {
            "list_workflows",
            "run_workflow",
            "get_run",
            "get_logs",
            "get_artifacts",
            "get_diff",
            "retry_node",
            "cancel_run",
        }

        async def call(tool, **params):
            result = await client.call_tool(tool, params)
            assert not result.isError, result.content
            return result.structuredContent

        async def wait(run_id, status):
            for _ in range(80):
                run = await call("get_run", run_id=run_id)
                if run["status"] == status:
                    return run
                await asyncio.sleep(0.05)
            pytest.fail(str(run))

        workflows = (await call("list_workflows"))["workflows"]
        assert len(workflows) == 2
        assert workflows[0]["needs"] == {"save": [], "gate": ["save"]}
        assert (await client.call_tool("run_workflow", {"workflow": "../bad.yaml"})).isError
        assert (await client.call_tool("get_run", {"run_id": "../../"})).isError
        run_id = (await call("run_workflow", workflow="check.yaml"))["id"]
        failed = await wait(run_id, "failed")
        assert failed["retryable"]
        assert failed["nodes"] == {"save": "done", "gate": "failed"}
        assert "ok" in (await call("get_logs", run_id=run_id))["rounds"][1]["evaluation_output"]
        assert "ok" in (await call("get_artifacts", run_id=run_id, name="report.md"))["text"]
        assert (await call("get_diff", run_id=run_id))["text"] == ""
        resource = await client.read_resource(f"loopforge://runs/{run_id}/artifacts")
        assert "report.md" in resource.contents[0].text
        assert (await client.call_tool("retry_node", {"run_id": run_id, "node": "save"})).isError
        ready.touch()
        resumed = await call("retry_node", run_id=run_id, node="gate")
        assert (await wait(resumed["id"], "done"))["completed"] == 2
        slow = (await call("run_workflow", workflow="slow.yaml"))["id"]
        await wait(slow, "acting")
        assert (await client.call_tool("cancel_run", {"run_id": slow, "confirm": False})).isError
        await call("cancel_run", run_id=slow, confirm=True)
        await wait(slow, "cancelled")
