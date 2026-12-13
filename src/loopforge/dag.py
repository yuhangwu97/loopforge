"""Dependency graph shared by the YAML validator and workflow scheduler."""

from __future__ import annotations

import asyncio
from graphlib import CycleError, TopologicalSorter

from pydantic import BaseModel, ConfigDict, Field


class Position(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)

    x: float = Field(ge=-100000, le=100000)
    y: float = Field(ge=-100000, le=100000)


class DAG(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    needs: dict[str, list[str]] = Field(min_length=1, max_length=200)
    positions: dict[str, Position] = Field(default_factory=dict)
    concurrency: int = Field(default=3, ge=1, le=8)

    def ancestors(self, names: list[str]) -> dict[str, set[str]]:
        """Return the transitive dependencies in stable topological order."""
        known = set(names)
        if known != self.needs.keys():
            raise ValueError(
                f"Declare needs for exactly the steps: {sorted(known ^ self.needs.keys())}"
            )
        if self.positions.keys() - known:
            raise ValueError("DAG positions reference an unknown step")
        for name, parents in self.needs.items():
            if len(parents) != len(set(parents)):
                raise ValueError(f"Duplicate dependency for {name}")
            missing = set(parents) - known
            if missing:
                raise ValueError(f"Unknown dependencies for {name}: {sorted(missing)}")
        graph = TopologicalSorter({name: self.needs[name] for name in names})
        result: dict[str, set[str]] = {}
        try:
            for name in graph.static_order():
                result[name] = set(self.needs[name])
                for parent in self.needs[name]:
                    result[name].update(result[parent])
        except CycleError as exc:
            raise ValueError("Dependency cycle: " + " → ".join(exc.args[1])) from exc
        return result

    async def schedule(self, states, execute, checkpoint, ready=None):
        """Release successors immediately. Cancel and drain outstanding forks on failure."""
        running = {}

        async def run(name):
            try:
                await execute(name)
            except asyncio.CancelledError:
                states[name] = "cancelled"
                raise
            except Exception:
                states[name] = "failed"
                raise
            else:
                states[name] = "done"

        try:
            while True:
                if ready is not None and not ready.is_set() and not running:
                    await ready.wait()
                for name, status in states.items():
                    if ready is not None and not ready.is_set():
                        break
                    if len(running) >= self.concurrency:
                        break
                    if status == "pending" and all(states[p] == "done" for p in self.needs[name]):
                        states[name] = "running"
                        running[name] = asyncio.create_task(run(name))
                if not running:
                    if any(s != "done" for s in states.values()):
                        raise RuntimeError("No runnable DAG nodes")
                    return
                checkpoint(next(iter(running)))
                await asyncio.wait(running.values(), return_when=asyncio.FIRST_COMPLETED)
                for name, task in list(running.items()):
                    if task.done():
                        del running[name]
                        try:
                            task.result()
                        except Exception:
                            checkpoint(name)
                            raise
        finally:
            for task in running.values():
                task.cancel()
            await asyncio.gather(*running.values(), return_exceptions=True)
            for name in running:
                if states[name] == "running":
                    states[name] = "cancelled"
