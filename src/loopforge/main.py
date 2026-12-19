"""CLI Entry Point."""

import asyncio
import os
from pathlib import Path
from typing import Annotated

import typer
from dotenv import load_dotenv
from rich.console import Console

from loopforge import __version__
from loopforge.llm.settings import default_model

app = typer.Typer(name="loopforge", help="AI-powered engineering loop engine")
console = Console()


@app.command()
def doctor():
    """Check local tools and model configuration without running a task."""
    from loopforge.llm.client import model_provider
    from loopforge.readiness import API_KEYS, environment

    env = environment()
    typer.echo(f"LoopForge v{env.version}")
    typer.echo(f"Default model: {env.default_model or 'check LOOPFORGE_MODEL'}")
    typer.echo("Commands")
    for name, found in {"git": env.git, "docker": env.docker, **env.runners}.items():
        typer.echo(f"  {name:<20} {'found' if found else 'missing'}")
    typer.echo("API keys")
    for name, present in env.api_keys.items():
        typer.echo(f"  {API_KEYS[name]:<20} {'configured' if present else 'unset'}")
    default = model_provider(env.default_model)
    if default and default in env.api_keys and not env.api_keys[default]:
        typer.echo(f"For the default model, set {API_KEYS[default]} or change LOOPFORGE_MODEL.")
    elif default and default in env.runners and not env.runners[default]:
        typer.echo(f"For the default model, install {default} or change LOOPFORGE_MODEL.")
    typer.echo("Local checks only. CLI logins, API access and Docker images are unverified.")
    typer.echo("Try loopforge demo without a model, API key or Docker.")


@app.command("open")
def open_dashboard(port: Annotated[int, typer.Option(min=1, max=65535)] = 8848):
    """Open a running local dashboard as the owner with a single-use sign-in ticket."""
    import webbrowser

    from loopforge.access import issue_ticket

    url = f"http://127.0.0.1:{port}/#login/{issue_ticket()}"
    if not webbrowser.open(url):
        raise typer.BadParameter("Could not open a browser. Sign in with your owner.key file.")


@app.command()
def serve(
    host: str = "127.0.0.1",
    port: int = 8848,
    reload: bool = False,
):
    """Start LoopForge as a background service (FastAPI + worker)."""
    import uvicorn

    console.print(f"[bold green]LoopForge v{__version__}[/]")
    console.print(f"  API:  http://{host}:{port}")
    console.print(f"  Docs: http://{host}:{port}/docs")
    console.print(f"  Health: http://{host}:{port}/health")
    console.print(f"  Local sign-in: loopforge open --port {port}")

    uvicorn.run(
        "loopforge.server:app",
        host=host,
        port=port,
        reload=reload,
        log_level="info",
    )


@app.command()
def run(
    strategy: str = typer.Option(
        ..., help="Strategy name: fix, optimize, refactor, generate, review"
    ),
    target: str = typer.Option(..., help="Target path or directory"),
    sandbox: bool = typer.Option(False, "--sandbox", help="Run checks in Docker"),
    review: bool = typer.Option(False, "--review", help="Review each diff before writing"),
    model: str = typer.Option("", help="Override LOOPFORGE_MODEL"),
    eval_cmd: str = typer.Option(
        "pytest", "--eval", "--eval-cmd", help="Evaluation command to run"
    ),
    max_rounds: int = typer.Option(10, help="Maximum loop rounds"),
    threshold: float = typer.Option(0.9, help="Score threshold to stop (0-1)"),
):
    """Run a one-shot loop task (no server needed)."""
    from loopforge.engine import LoopEngine
    from loopforge.models import Constraints, LoopConfig, LoopState, TargetSpec

    config = LoopConfig(
        name=f"{strategy}-{target.replace('/', '-')}",
        strategy=strategy,
        llm_model=model or default_model(),
        target=TargetSpec(path=target),
        constraints=Constraints(
            max_rounds=max_rounds,
            require_approval=review,
            sandbox=sandbox,
            evaluation=eval_cmd,
            threshold=threshold,
        ),
    )

    _execute(LoopEngine(LoopState(config=config)))


@app.command()
def workflow(
    file: Annotated[Path, typer.Argument(exists=True, dir_okay=False, readable=True)],
    target: Annotated[Path, typer.Option("--target", exists=True, file_okay=False)] = Path("."),
    include: Annotated[
        list[str] | None,
        typer.Option(
            "--include",
            help="Also copy this untracked file relative to the repository root. Repeat for multiple files.",
        ),
    ] = None,
    sandbox: bool = typer.Option(False, "--sandbox", help="Require Docker for every check"),
    resume: str | None = typer.Option(None, "--resume", help="Retry a failed workflow by ID"),
    validate: bool = typer.Option(False, "--validate", help="Check YAML without running steps"),
):
    """Run a YAML workflow in isolated copies of tracked files and review the final diff."""
    import yaml

    from loopforge import db
    from loopforge.models import LoopStatus
    from loopforge.workflow import Workflow, execute

    def report(text: str):
        console.print(text, markup=False, highlight=False)

    def confirm(diff: str, can_rework: bool = False) -> bool | str:
        report(diff)
        try:
            if can_rework:
                choice = (
                    typer.prompt("Apply, request rework or reject? [y/r/N]", default="n")
                    .strip()
                    .lower()
                )
                if choice == "r":
                    return typer.prompt("Feedback").strip()[:2000]
                return choice in ("y", "yes")
            return typer.confirm(
                "Apply these verified changes to the original project?", default=False
            )
        except typer.Abort:
            return False

    try:
        spec = Workflow.read(file)
        if sandbox:
            spec.sandbox = True
        if validate:
            report(f"Valid workflow: {spec.name} · {len(spec.steps)} steps")
            return
        db.init_db()
        state = asyncio.run(
            execute(
                spec,
                target,
                resume,
                confirm,
                report,
                tuple(include or ()),
                confirm_rework=lambda diff: confirm(diff, True),
            )
        )
    except (OSError, ValueError, yaml.YAMLError) as exc:
        raise typer.BadParameter(str(exc)) from exc
    for error in state.errors:
        report(error)
    report(f"{state.status.value} · {state.total_tokens} tokens")
    if state.status != LoopStatus.DONE:
        raise typer.Exit(1)


@app.command()
def demo():
    """Try a checked edit in a temporary folder, without an API key."""
    from loopforge.demo import DemoEngine

    _execute(DemoEngine())


async def _confirm(request):
    console.print(f"Before (exit {request.baseline_exit_code})")
    console.print(request.baseline_output, markup=False, highlight=False)
    console.print(request.diff, markup=False, highlight=False)
    return typer.confirm("Apply this change?", default=False)


def _execute(engine):
    from loopforge.db import init_db, save_loop
    from loopforge.models import LoopStatus

    init_db()
    engine.reviewer = _confirm
    engine.checkpoint = save_loop
    config = engine.state.config
    console.print(f"{config.name} · {config.constraints.evaluation}", markup=False)
    state = asyncio.run(engine.run())
    save_loop(state)
    for record in state.rounds:
        if record.exit_code is not None:
            console.print(
                f"Round {record.round_number} · exit {record.exit_code} · {record.decision.value}"
            )
            console.print(record.evaluation_output, markup=False, highlight=False)
    console.print(
        f"{state.status.value} · best {state.best_score:.2f} · {state.total_tokens} tokens"
    )
    for error in state.errors:
        console.print(error, style="red", markup=False)
    if state.status != LoopStatus.DONE:
        raise typer.Exit(1)


@app.command()
def bot(
    repo: str = typer.Option(..., help="GitHub repository: owner/repo"),
    port: int = typer.Option(8848, help="Port to listen on"),
):
    """Serve a local PR event endpoint for a trusted, authenticated relay."""
    import uvicorn

    console.print("The PR endpoint requires an authenticated owner relay, Docker and approval.")
    console.print(f"Expected repository: {repo}", markup=False)
    os.environ["LOOPFORGE_BOT_REPO"] = repo
    uvicorn.run("loopforge.server:app", host="127.0.0.1", port=port, log_level="info")


@app.command()
def worker(
    concurrency: int = 1,
    queues: str = "celery",
):
    """Start a Celery worker for background task processing."""
    from loopforge.celery_app import celery_app, is_redis_available

    if not is_redis_available():
        console.print("[red]Redis is not available.[/]")
        console.print("Set LOOPFORGE_REDIS_URL or start Redis first.")
        console.print("  e.g. docker run -d -p 6379:6379 redis:7")
        raise typer.Exit(1)

    console.print("[bold green]Starting LoopForge worker[/]")
    console.print(f"  Broker: {celery_app.conf.broker_url}")
    console.print(f"  Concurrency: {concurrency}")

    argv = [
        "worker",
        "--loglevel=info",
        f"--concurrency={concurrency}",
        f"--queues={queues}",
    ]
    celery_app.worker_main(argv)


@app.command()
def artifacts(
    run_id: str,
    name: str = typer.Option("", "--name", help="Print the content of one named output"),
):
    """List or read workflow artifacts from the local database."""
    from loopforge import db

    db.init_db()
    state = db.load_loop(run_id)
    if not state or state.config.strategy != "workflow":
        raise typer.BadParameter("Workflow run not found")
    items = state.config.metadata.get("artifacts", {})
    if name:
        if name not in items:
            raise typer.BadParameter("Unknown artifact. Omit --name to list outputs.")
        typer.echo(items[name]["content"], nl=False)
        return
    for path, item in items.items():
        typer.echo(f"{path}  {item['size']} bytes  {item['producer']}  {item['sha256']}")


@app.command()
def mcp(
    target: Annotated[
        Path, typer.Option("--target", exists=True, file_okay=False, help="Fixed Git project root")
    ],
    workflows: Annotated[
        Path,
        typer.Option("--workflows", exists=True, file_okay=False, help="Trusted YAML directory"),
    ],
    port: Annotated[int, typer.Option("--port", min=1, max=65535)] = 8848,
    sandbox: bool = typer.Option(False, "--sandbox", help="Force Docker for all catalog checks"),
):
    """Serve MCP over stdio, using a local LoopForge API for execution and approvals."""
    import yaml

    from loopforge.mcp_server import create_server

    try:
        server = create_server(target, workflows, port, sandbox)
    except (ValueError, OSError, yaml.YAMLError) as exc:
        raise typer.BadParameter(str(exc)) from exc
    server.run(transport="stdio")


@app.command()
def strategies():
    """List available strategies."""
    from loopforge.strategy.registry import list_strategies

    for s in list_strategies():
        console.print(f"  [bold]{s['name']}[/] — {s['description']}")


def cli():
    load_dotenv(".env")
    app()
