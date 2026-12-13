"""Workflow integration tests use real Git repositories and subprocesses."""

import json
import subprocess
from pathlib import Path

import pytest
from typer.testing import CliRunner

from loopforge import db
from loopforge.llm.types import LLMResponse
from loopforge.main import app


class Model:
    def __init__(self, *answers):
        self.answers = iter(answers)
        self.total_tokens = 0
        self.calls = []

    async def chat(self, **kwargs):
        self.calls.append(kwargs)
        self.total_tokens += 11
        return LLMResponse(content=next(self.answers), model="fake")


def edit(path="code.py", old="broken", new="fixed"):
    return f"GOAL: Repair\nFILE: {path}\nSEARCH: <<<\n{old}\n>>>\nREPLACE: <<<\n{new}\n>>>"


FIX = {"name": "repair", "strategy": "fix", "evaluation": "grep -q fixed code.py"}
CHECK = {"name": "verify", "command": "grep -q fixed code.py"}
REVIEW = {"name": "audit", "review_model": "gpt-review"}


@pytest.fixture
def project(tmp_path, monkeypatch):
    root = tmp_path / "repo with spaces"
    root.mkdir()
    source = root / "code.py"
    source.write_text("broken\n")
    (root / "other.py").write_text("initial\n")
    for command in [
        ["init", "-q"],
        ["add", "."],
        ["-c", "user.email=test@example.org", "-c", "user.name=Tester", "commit", "-qm", "base"],
    ]:
        subprocess.run(["git", *command], cwd=root, check=True)
    source.write_bytes(b"broken\r\n# local change\r\n")
    (root / ".env").write_text("private")
    monkeypatch.setattr(db, "DB_PATH", str(tmp_path / "history.db"))
    monkeypatch.setenv("LOOPFORGE_MODEL", "deepseek-test")
    return root


def invoke(project, steps, *options, answer="y\n"):
    spec = project.parent / "workflow.yaml"
    spec.write_text(json.dumps({"version": 1, "name": "Test", "steps": steps}))
    return CliRunner().invoke(
        app,
        [
            "workflow",
            str(spec),
            "--target",
            str(project),
            *options,
        ],
        input=answer,
    )


def latest():
    return db.load_loop(db.list_loops()[0]["id"])


def test_isolated_apply_and_review(project, monkeypatch):
    editor = Model(edit())
    reviewer = Model('{"approve":true,"reason":"Tests cover this change."}')
    monkeypatch.setattr("loopforge.engine.get_llm", lambda **kw: editor)
    monkeypatch.setattr("loopforge.workflow.get_llm", lambda **kw: reviewer)
    result = invoke(
        project,
        [
            FIX,
            {
                **CHECK,
                "command": "test ! -e .env && test ! -d .git && touch tmp && grep -q fixed code.py",
            },
            REVIEW,
        ],
    )
    assert result.exit_code == 0, (result.output, result.exception)
    assert (project / "code.py").read_bytes() == b"fixed\r\n# local change\r\n"
    assert (project / ".env").read_text() == "private" and not (project / "tmp").exists()
    assert "+fixed" in reviewer.calls[0]["messages"][0].content
    assert latest().total_tokens == 22 and latest().status == "done"
    assert subprocess.check_output(["git", "diff", "--cached"], cwd=project) == b""


def test_decline_preserves_original(project, monkeypatch):
    monkeypatch.setattr("loopforge.engine.get_llm", lambda **kw: Model(edit()))
    result = invoke(project, [FIX, CHECK], answer="\n")
    assert result.exit_code == 1 and latest().status == "cancelled"
    assert (project / "code.py").read_bytes() == b"broken\r\n# local change\r\n"


def test_resume_skips_completed_loop(project, monkeypatch):
    ready = project.parent / "ready"
    steps = [FIX, {"name": "check", "command": f'test -e "{ready}"'}]
    editor = Model(edit())
    monkeypatch.setattr("loopforge.engine.get_llm", lambda **kw: editor)
    assert invoke(project, steps).exit_code == 1
    failed = latest()
    assert failed.status == "failed" and "broken" in (project / "code.py").read_text()
    ready.touch()
    result = invoke(project, steps, "--resume", failed.id)
    assert result.exit_code == 0, result.output
    assert "fixed" in (project / "code.py").read_text()
    assert len(editor.calls) == 1
    assert db.load_loop(failed.id).status == "failed"


@pytest.mark.parametrize(
    "answer",
    [
        '{"approve":false,"reason":"Broken API."}',
        '{"approve":"yes","reason":"ok"}',
        '{"approve":true,"reason":" "}',
        "looks good",
    ],
)
def test_independent_review_fails_closed(project, monkeypatch, answer):
    monkeypatch.setattr("loopforge.engine.get_llm", lambda **kw: Model(edit()))
    monkeypatch.setattr("loopforge.workflow.get_llm", lambda **kw: Model(answer))
    result = invoke(project, [FIX, REVIEW])
    assert result.exit_code == 1 and latest().status == "failed"
    assert latest().config.metadata["completed"] == 1
    assert "Apply these" not in result.output
    assert "broken" in (project / "code.py").read_text()


def test_resume_rejects_input_drift(project, monkeypatch):
    monkeypatch.setattr("loopforge.engine.get_llm", lambda **kw: Model(edit()))
    steps = [FIX, {"name": "check", "command": "exit 7"}]
    assert invoke(project, steps).exit_code == 1
    previous = latest().id
    for changed in [[FIX, CHECK], steps]:
        if changed == steps:
            (project / "other.py").write_text("external change")
        result = invoke(project, changed, "--resume", previous)
        assert result.exit_code != 0 and "changed" in result.output
        assert "broken" in (project / "code.py").read_text()


def test_publication_rechecks_original_after_prompt(project, monkeypatch):
    monkeypatch.setattr("loopforge.engine.get_llm", lambda **kw: Model(edit()))

    def approve(*args, **kwargs):
        (project / "other.py").write_text("external change")
        return True

    monkeypatch.setattr("typer.confirm", approve)
    result = invoke(project, [FIX])
    assert result.exit_code == 1
    assert (project / "other.py").read_text() == "external change"
    assert "broken" in (project / "code.py").read_text()


def test_partial_publication_rolls_back(project, monkeypatch):
    from loopforge.strategy.edit import Edit

    editor = Model(edit(), edit("other.py", "initial", "better"))
    monkeypatch.setattr("loopforge.engine.get_llm", lambda **kw: editor)
    real_write = Edit.write

    def fail_second(self, **kwargs):
        if self.path == project / "other.py":
            raise OSError("simulated disk error")
        return real_write(self, **kwargs)

    monkeypatch.setattr(Edit, "write", fail_second)
    result = invoke(
        project, [FIX, {**FIX, "name": "improve", "evaluation": "grep better other.py"}]
    )
    assert result.exit_code == 1 and "simulated disk error" in result.output
    assert (project / "code.py").read_bytes() == b"broken\r\n# local change\r\n"
    assert (project / "other.py").read_text() == "initial\n"


def test_reject_check_side_effects_and_cleanup(project):
    log = project.parent / "cwd.txt"
    result = invoke(
        project, [{"name": "unexpected", "command": f'pwd > "{log}"; echo side-effect > code.py'}]
    )
    assert result.exit_code == 1 and "modified tracked file" in result.output
    assert not Path(log.read_text().strip()).exists()
    assert "broken" in (project / "code.py").read_text()


def test_generate_does_not_overwrite_untracked_files(project, monkeypatch):
    monkeypatch.setattr(
        "loopforge.engine.get_llm", lambda **kw: Model(edit(".env", "<<<FILE_START>>>", "new"))
    )
    result = invoke(project, [{**FIX, "strategy": "generate", "evaluation": "test -s .env"}])
    assert result.exit_code == 1 and "untracked" in result.output
    assert (project / ".env").read_text() == "private"


def test_new_file_is_replayed_and_published(project, monkeypatch):
    monkeypatch.setattr(
        "loopforge.engine.get_llm",
        lambda **kw: Model(edit("pkg/foo.py", "<<<FILE_START>>>", "code")),
    )
    result = invoke(
        project,
        [
            {**FIX, "strategy": "generate", "evaluation": "test -s pkg/foo.py"},
            {"name": "verify", "command": "grep -q code pkg/foo.py"},
        ],
    )
    assert result.exit_code == 0, result.output
    assert (project / "pkg/foo.py").read_text() == "code"


@pytest.mark.parametrize(
    "spec",
    [
        "version: 1\nname: test\nsteps: [{name: check, command: echo, unknown: true}]",
        "version: 1\nname: test\nsteps: [{name: check, command: echo, command: echo}]",
        "version: 1\nname: test\nsteps: [{name: audit, review_model: test}, {name: verify, command: echo}]",
        "version: 1\nname: test\nsteps: [{name: repeat, command: echo}, {name: repeat, command: echo}]",
        "version: 1\nname: test\nsteps: [{name: ambiguous, command: echo, review_model: test}]",
    ],
)
def test_yaml_rejects_ambiguous_steps(tmp_path, spec):
    path = tmp_path / "spec.yaml"
    path.write_text(spec)
    result = CliRunner().invoke(app, ["workflow", str(path), "--validate"])
    assert result.exit_code == 2, result.output


def test_explicit_new_source_only(project):
    (project / "new module.py").write_text("new")
    steps = [{"name": "check", "command": "test ! -e .env && grep new 'new module.py'"}]
    assert invoke(project, steps).exit_code == 1
    result = invoke(project, steps, "--include", "new module.py")
    assert result.exit_code == 0, result.output
    assert not subprocess.check_output(["git", "ls-files", "new module.py"], cwd=project)


@pytest.mark.parametrize(
    "path", [".env", "../outside", ".git/config", "not-present", "link.py", "*"]
)
def test_include_rejects_ignored_missing_or_unsafe_paths(project, path):
    (project / ".gitignore").write_text(".env\n")
    (project / "link.py").symlink_to(project / "code.py")
    result = invoke(project, [CHECK], "--include", path)
    assert result.exit_code == 2, result.output


@pytest.mark.parametrize("action", ["approve", "decline", "stop"])
async def test_dashboard_workflow_api(project, monkeypatch, action):
    import asyncio

    from httpx import ASGITransport, AsyncClient

    from loopforge import worker
    from loopforge.server import app as server

    monkeypatch.setattr(worker, "_worker", worker.LoopWorker())
    db.init_db()
    editor = Model(edit())
    monkeypatch.setattr("loopforge.engine.get_llm", lambda **kw: editor)
    monkeypatch.setattr(
        "loopforge.workflow.get_llm", lambda **kw: Model('{"approve":true,"reason":"ok"}')
    )
    base = "/api/v1/workflows"
    spec = {
        "version": 1,
        "name": "Web flow",
        "steps": [
            {**FIX, "goal": "Keep public interfaces", "model": "codex"},
            CHECK,
            {**REVIEW, "review_model": "claude-code"},
        ],
    }
    async with AsyncClient(transport=ASGITransport(app=server), base_url="http://test") as client:
        bad = await client.post(base + "/import", json={"yaml_text": "name: test\nname: duplicate"})
        assert bad.status_code == 422
        exported = (await client.post(base + "/validate", json=spec)).json()
        imported = await client.post(base + "/import", json=exported)
        assert imported.json()["steps"][0]["goal"] == "Keep public interfaces"
        response = await client.post(
            base + "/run", json={"target": str(project), "workflow": imported.json()}
        )
        assert response.status_code == 201, response.text
        url = "/api/v1/loops/" + response.json()["id"]

        async def wait_status(states):
            for _ in range(300):
                item = (await client.get(url)).json()
                if item["status"] in states:
                    return item
                await asyncio.sleep(0.01)
            pytest.fail(str(item))

        try:
            item = await wait_status(["awaiting_approval"])
            assert "Keep public interfaces" in editor.calls[0]["messages"][0].content
            assert "broken" in (project / "code.py").read_text()
            review = item["pending_review"]
            assert "+fixed" in review["diff"]
            decision = {"id": review["id"], "approve": action == "approve"}
            if action == "stop":
                await client.post(url + "/stop")
            else:
                assert (await client.post(url + "/review", json=decision)).status_code == 200
            assert (await client.post(url + "/review", json=decision)).status_code == 409
            item = await wait_status(["cancelled", "done"])
            assert item["config"]["metadata"]["published"] == (action == "approve")
            assert ("fixed" in (project / "code.py").read_text()) == (action == "approve")
        finally:
            await worker.get_worker().shutdown()


def group(*lanes, **options):
    return {
        "name": "fanout",
        "parallel": [{"name": f"lane-{i}", "steps": steps} for i, steps in enumerate(lanes)],
        **options,
    }


@pytest.mark.parametrize("code", [0, 1, 2, 127])
def test_branch_routes_only_expected_exit_codes(project, code):
    branch = {
        "name": "route",
        "condition": f"exit {code}",
        "then": [{"name": "left", "command": "echo left"}],
        "otherwise": [{"name": "right", "command": "echo right"}],
    }
    result = invoke(project, [branch])
    assert result.exit_code == int(code > 1), result.output
    state = latest()
    assert state.rounds[0].exit_code == code
    if code < 2:
        assert len(state.rounds) == 2
        assert state.rounds[1].evaluation_output == ("left" if not code else "right")
        assert ("otherwise" if code else "then") in state.rounds[0].plan
    else:
        assert len(state.rounds) == 1


def test_parallel_checks_really_overlap_and_keep_separate_workdirs(project):
    # Each process has to see the other's marker before either can finish.
    def lane(me, peer):
        return [
            {
                "name": "wait",
                "command": (
                    f'pwd > "{project.parent / me}"; '
                    f'for i in 1 2 3 4 5 6 7 8 9 10; do test -s "{project.parent / peer}" && exit 0; '
                    "sleep 0.2; done; exit 2"
                ),
            }
        ]

    result = invoke(project, [group(lane("a", "b"), lane("b", "a"))])
    assert result.exit_code == 0, result.output
    roots = {Path((project.parent / name).read_text().strip()) for name in ("a", "b")}
    assert len(roots) == 2 and not any(path.exists() for path in roots)
    assert [r.plan.split(" · ")[1] for r in latest().rounds] == ["lane-0 / wait", "lane-1 / wait"]


def test_parallel_merge_runs_verify_and_keeps_previous_patches(project, monkeypatch):
    answers = {
        "base": edit(),
        "one": edit("code.py", "fixed", "updated"),
        "two": edit("other.py", "initial", "changed"),
    }
    monkeypatch.setattr("loopforge.engine.get_llm", lambda model: Model(answers[model]))
    join = "grep -q changed other.py && grep -q updated code.py"
    parallel = group(
        [
            {
                **FIX,
                "model": "one",
                "evaluation": "grep -q updated code.py && grep -q initial other.py",
            }
        ],
        [
            CHECK,
            {
                **FIX,
                "model": "two",
                "evaluation": "grep -q changed other.py && grep -q fixed code.py",
            },
        ],
        verify=join,
    )
    branch = {"name": "route", "condition": "grep -q fixed code.py", "then": [parallel]}
    result = invoke(project, [{**FIX, "model": "base"}, branch, {"name": "after", "command": join}])
    assert result.exit_code == 0, result.output
    assert latest().total_tokens == 33
    assert "Verify merge" in latest().rounds[-2].plan
    assert "updated" in (project / "code.py").read_text()
    assert (project / "other.py").read_text() == "changed\n"


@pytest.mark.parametrize("conflict", [True, False])
def test_parallel_conflict_or_failed_merge_never_writes(project, monkeypatch, conflict):
    monkeypatch.setattr("loopforge.engine.get_llm", lambda **kw: Model(edit()))
    other = FIX if conflict else {"name": "ok", "command": "true"}
    result = invoke(project, [group([FIX], [other], verify="exit 3")])
    assert result.exit_code == 1
    assert ("Parallel conflict on code.py" if conflict else "Verify merge") in result.output
    assert latest().config.metadata["patches"] == []
    assert "broken" in (project / "code.py").read_text()


def test_parallel_retry_replays_whole_group(project, monkeypatch):
    log = project.parent / "calls"
    ready = project.parent / "ready"
    monkeypatch.setattr("loopforge.engine.get_llm", lambda **kw: Model(edit()))
    steps = [
        FIX,
        group(
            [CHECK, {"name": "log", "command": f'echo ran >> "{log}"'}],
            [{"name": "wait", "command": f'test -f "{ready}"'}],
            concurrency=1,
        ),
    ]
    assert invoke(project, steps).exit_code == 1
    failed = latest()
    assert failed.config.metadata["completed"] == 1
    ready.touch()
    assert invoke(project, steps, "--resume", failed.id).exit_code == 0
    assert log.read_text().splitlines() == ["ran", "ran"] and latest().total_tokens == 0


@pytest.mark.parametrize(
    "step",
    [
        group([CHECK]),
        group([CHECK], [CHECK], concurrency=0),
        group([FIX], [CHECK]),
        group([REVIEW], [CHECK]),
        group([CHECK, CHECK], [CHECK]),
        group([{"name": "test", "condition": "true", "then": [group([CHECK], [CHECK])]}], [CHECK]),
        {"name": "test", "condition": "true", "then": []},
    ],
)
def test_reject_invalid_group(project, step):
    assert invoke(project, [step], "--validate").exit_code == 2


def test_failure_stops_queued_lane_before_launch(project):
    log = project.parent / "should-not-run"
    first = [{"name": "stop", "command": "exit 4"}]
    queued = [{"name": "queued", "command": f'touch "{log}"'}]
    result = invoke(project, [group(first, queued, concurrency=1)])
    assert result.exit_code == 1
    assert "lane-0" in result.output and not log.exists()


def test_cli_sandbox_override_applies_to_all_checks(project, monkeypatch):
    calls = []

    async def sandbox(path, command, timeout):
        calls.append(command)
        if command == "branch":
            return 1, ""
        if command == "agent":
            return int("broken" in (path / "code.py").read_text()), ""
        return 0, ""

    monkeypatch.setattr("loopforge.sandbox.docker_check", sandbox)
    monkeypatch.setattr("loopforge.engine.get_llm", lambda **kw: Model(edit()))
    branch = {
        "name": "choose",
        "condition": "branch",
        "then": [CHECK],
        "otherwise": [{**FIX, "evaluation": "agent"}],
    }
    step = group([branch], [{"name": "check", "command": "other"}], verify="merge")
    result = invoke(project, [step], "--sandbox")
    assert result.exit_code == 0, result.output
    assert sorted(calls) == ["agent", "agent", "branch", "merge", "other"]
    assert latest().config.constraints.sandbox
