"""Offline checks for the actual strategy, filesystem, CLI and web worker."""

import asyncio
from pathlib import Path

import pytest
from typer.testing import CliRunner

from loopforge.engine import LoopEngine
from loopforge.llm.types import LLMResponse
from loopforge.main import app
from loopforge.models import Constraints, LoopConfig, LoopState, TargetSpec


class ScriptedModel:
    total_tokens = 0

    def __init__(self, *edits):
        self.edits = iter(edits)

    async def chat(self, **kwargs):
        path, old, new = next(self.edits)
        self.total_tokens += 17
        content = f"GOAL: Test\nFILE: {path}\nSEARCH: <<<\n{old}\n>>>\nREPLACE: <<<\n{new}\n>>>"
        return LLMResponse(content=content, model="test")


def task(root, cmd="grep -q good code.py", **limits):
    return LoopState(
        config=LoopConfig(
            name="test",
            target=TargetSpec(path=str(root)),
            constraints=Constraints(evaluation=cmd, **{"max_rounds": 1, **limits}),
        )
    )


async def test_clean_output_is_not_a_failure(tmp_path):
    state = task(tmp_path, "echo '0 errors' && echo run >> calls")
    result = await LoopEngine(state).run()
    assert result.status == "done" and result.best_score == 1
    assert (tmp_path / "calls").read_text() == "run\n"


async def test_nonzero_exit_cannot_pass_even_with_success_text(tmp_path, monkeypatch):
    (tmp_path / "code.py").write_text("bad")
    model = ScriptedModel(("code.py", "bad", "good"))
    monkeypatch.setattr("loopforge.engine.get_llm", lambda **kw: model)
    state = task(tmp_path, "echo ALL_TESTS_PASSED && exit 1", threshold=0.1)
    result = await LoopEngine(state).run()
    assert result.status == "failed"
    assert result.rounds[0].exit_code == 1
    assert result.best_score < 0.1


def test_demo_approval(tmp_path, monkeypatch):
    monkeypatch.setattr("loopforge.db.DB_PATH", str(tmp_path / "tasks.db"))
    result = CliRunner().invoke(app, ["demo"], input="y\n")
    assert result.exit_code == 0, result.output
    assert "-    return a - b" in result.output
    assert "+    return a + b" in result.output
    assert "2 + 3 = 5" in result.output


async def test_separate_round_usage_and_relative_paths(tmp_path, monkeypatch):
    source = tmp_path / "code.py"
    source.write_bytes(b"bad\r\n")
    model = ScriptedModel(("code.py", "bad", "better"), ("code.py", "better", "good"))
    monkeypatch.setattr("loopforge.engine.get_llm", lambda **kw: model)
    state = task(tmp_path, max_rounds=2)
    result = await LoopEngine(state).run()
    assert result.status == "done" and result.total_tokens == 34
    assert [r.tokens_used for r in result.rounds] == [17, 17]
    assert source.read_bytes() == b"good\r\n"


@pytest.mark.parametrize("strategy", ["fix", "review", "refactor", "optimize", "generate"])
async def test_only_approved_edit_is_written(tmp_path, strategy):
    path = tmp_path / "code.py"
    path.write_text("bad")
    state = task(tmp_path, require_approval=True)
    state.config.strategy = strategy
    engine = LoopEngine(state, llm=ScriptedModel(("code.py", "bad", "good")))

    async def decline(request):
        assert state.status == "awaiting_approval"
        assert "-bad" in request.diff and "+good" in request.diff
        assert path.read_text() == "bad"
        return False

    engine.reviewer = decline
    result = await engine.run()
    assert result.status == "cancelled" and result.rounds[0].review == "rejected"
    assert path.read_text() == "bad"


async def test_changed_during_review(tmp_path):
    path = tmp_path / "code.py"
    path.write_text("bad")
    state = task(tmp_path, require_approval=True)
    engine = LoopEngine(state, llm=ScriptedModel(("code.py", "bad", "good")))

    async def approve(request):
        path.write_text("someone else's work")
        return True

    engine.reviewer = approve
    result = await engine.run()
    assert result.status == "failed" and "changed" in result.errors[0]
    assert path.read_text() == "someone else's work"


@pytest.mark.parametrize(
    "file, search",
    [
        ("../other.py", "bad"),
        ("link.py", "bad"),
        ("code.py", "absent"),
        ("code.py", "bad"),
    ],
)
async def test_invalid_edit_never_writes(tmp_path, file, search):
    root = tmp_path / "project"
    root.mkdir()
    source = root / "code.py"
    source.write_text("bad bad")
    other = tmp_path / "other.py"
    other.write_text("bad")
    (root / "link.py").symlink_to(other)
    result = await LoopEngine(task(root), llm=ScriptedModel((file, search, "good"))).run()
    assert result.status == "failed"
    assert source.read_text() == "bad bad" and other.read_text() == "bad"


@pytest.mark.parametrize("generate", [False, True])
async def test_regression_reverts_only_the_edited_file(tmp_path, generate):
    source = tmp_path / "code.py"
    if not generate:
        source.write_bytes(b"good\r\n")
    state = task(tmp_path, "echo run >> log; ! grep -q bad code.py")
    state.config.strategy = "generate" if generate else "refactor"
    model = ScriptedModel(("code.py", "<<<FILE_START>>>" if generate else "good", "bad"))
    result = await LoopEngine(state, llm=model).run()
    assert result.status == "failed" and result.rounds[0].decision == "backtrack"
    assert (tmp_path / "log").read_text() == "run\nrun\n"
    if generate:
        assert not source.exists()
    else:
        assert source.read_bytes() == b"good\r\n"


async def test_timeout_reverts_edit(tmp_path):
    path = tmp_path / "code.py"
    path.write_text("bad")
    state = task(tmp_path, "grep -q good code.py && sleep 10", timeout_per_round=1)
    engine = LoopEngine(state, llm=ScriptedModel(("code.py", "bad", "good")))
    result = await asyncio.wait_for(engine.run(), timeout=4)
    assert "timed out" in result.errors[0] and result.status == "failed"
    assert path.read_text() == "bad"


async def test_paused_task_can_be_cancelled(tmp_path):
    engine = LoopEngine(task(tmp_path))
    engine.pause()
    future = asyncio.create_task(engine.run())
    await asyncio.sleep(0)
    engine.cancel()
    result = await asyncio.wait_for(future, timeout=2)
    assert result.status == "cancelled" and not result.rounds


@pytest.mark.parametrize("action", ["approve", "reject", "stop"])
async def test_web_demo_review_and_history(tmp_path, monkeypatch, action):
    from httpx import ASGITransport, AsyncClient

    from loopforge import db, worker
    from loopforge.server import app

    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "db.sqlite"))
    monkeypatch.setattr(worker, "_worker", worker.LoopWorker())
    db.init_db()

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:

        async def wait_for(url, statuses):
            for _ in range(200):
                item = (await client.get(url)).json()
                if item["status"] in statuses:
                    return item
                await asyncio.sleep(0.01)
            pytest.fail(str(item))

        loop_id = (await client.post("/api/v1/demo")).json()["id"]
        url = f"/api/v1/loops/{loop_id}"
        try:
            pending = await wait_for(url, {"awaiting_approval"})
            directory = Path(pending["config"]["target"]["path"])
            assert directory.exists()
            data = {"id": "stale", "approve": True}
            assert (await client.post(url + "/review", json=data)).status_code == 409
            assert (await client.get("/api/v1/loops?status=awaiting_approval")).json()[0][
                "id"
            ] == loop_id
            data = {"id": pending["pending_review"]["id"], "approve": action == "approve"}
            if action == "stop":
                await client.post(url + "/stop")
            else:
                assert (await client.post(url + "/review", json=data)).status_code == 200
            assert (await client.post(url + "/review", json=data)).status_code == 409
            item = await wait_for(url, {"done", "cancelled"})
            assert not directory.exists()
            assert item["status"] == ("done" if action == "approve" else "cancelled")
            record = db.load_loop(loop_id).rounds[0]
            assert db.load_rounds(loop_id)[0]["diff"] == record.diff
            assert record.diff == pending["pending_review"]["diff"]
            assert record.exit_code == (0 if action == "approve" else None)
            assert record.baseline_exit_code == 1
        finally:
            await worker.get_worker().shutdown()


@pytest.mark.parametrize(
    "strategy,before,after,expected",
    [
        ("optimize", "time: 0.2s", "time: 100ms", "done"),
        ("optimize", "time: 0.1", "time: 0.2", "failed"),
        ("optimize", "time: 0.2", "time: 0.1", "done"),
        ("optimize", "ops/sec: 50", "ops/sec: 100", "done"),
        ("refactor", "complexity: 4", "complexity: 10", "failed"),
        ("refactor", "complexity: 10", "complexity: 4", "done"),
    ],
)
async def test_metric_regression_even_when_check_exits_zero(
    tmp_path, strategy, before, after, expected
):
    path = tmp_path / "code.py"
    path.write_text(before)
    state = task(tmp_path, "cat code.py", threshold=0.6)
    state.config.strategy = strategy
    result = await LoopEngine(state, llm=ScriptedModel(("code.py", before, after))).run()
    assert result.status == expected, result.errors
    assert result.rounds[0].exit_code == 0
    assert path.read_text() == (after if expected == "done" else before)
    assert (result.rounds[0].decision == "backtrack") == (expected == "failed")


def test_cli_review_rejects_by_default(tmp_path, monkeypatch):
    from loopforge import db

    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "db.sqlite"))
    path = tmp_path / "code.py"
    path.write_text("bad")
    model = ScriptedModel(("code.py", "bad", "good"))
    monkeypatch.setattr("loopforge.engine.get_llm", lambda **kw: model)
    result = CliRunner().invoke(
        app,
        [
            "run",
            "--strategy",
            "fix",
            "--target",
            str(path),
            "--eval",
            "grep -q good code.py",
            "--review",
        ],
        input="\n",
    )
    assert result.exit_code == 1 and "cancelled" in result.output
    assert path.read_text() == "bad"
    assert db.list_loops()[0]["status"] == "cancelled"


def test_separate_model_clients():
    from loopforge.llm.client import get_llm

    first = get_llm("deepseek-chat")
    second = get_llm("gpt-4o")
    assert first.model == "deepseek-chat" and second.model == "gpt-4o"
    assert first is not second
