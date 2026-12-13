"""Optimize strategy — benchmark-driven performance optimization loop.

Runs: benchmark → profile bottleneck → optimize → re-benchmark → loop
"""

from __future__ import annotations

import re

from loopforge.llm.types import LLMMessage
from loopforge.models import (
    Constraints,
    Decision,
    LoopState,
    RoundResult,
)
from loopforge.strategy.base import (
    ActionPlan,
    ActionResult,
    EvaluateResult,
)
from loopforge.strategy.edit import EditStrategy

OPTIMIZE_PLAN_PROMPT = """\
You are a performance engineer. Given benchmark output and source code, find the biggest bottleneck and propose a targeted optimization.

Rules:
1. Focus on ONE bottleneck per round — the one with the highest impact
2. Use profiling data to guide your choice, don't guess
3. Prefer algorithmic improvements over micro-optimizations
4. Keep the code correct — all existing behavior must be preserved

Output format exactly:
GOAL: <one sentence describing the optimization>
FILE: <path to edit>
SEARCH: <<<
<exact lines to find in the file>
>>>
REPLACE: <<<
<replacement lines>
>>>
"""


class OptimizeStrategy(EditStrategy):
    name = "optimize"
    description = "Benchmark-driven optimization — profile, optimize, measure, repeat"

    def __init__(self, llm, **kwargs):
        super().__init__(llm=llm, **kwargs)
        self._baseline: float | None = None
        self._last_metric: float | None = None

    # ── Plan ────────────────────────────────────────────────────────

    async def plan(self, state: LoopState) -> ActionPlan:
        target = state.config.target
        eval_cmd = state.config.constraints.evaluation

        bench_output = await self._precheck(state)
        current = self._parse_metric(bench_output)

        # Track baseline from first round
        if self._baseline is None and current is not None:
            self._baseline = current
        self._last_metric = current

        if self._baseline and current:
            improvement = ((self._baseline - current) / self._baseline) * 100
            perf_line = (
                f"Current: {current:.4f}, Baseline: {self._baseline:.4f} ({improvement:+.1f}%)"
            )
        elif current:
            perf_line = f"Current metric: {current:.4f}"
        else:
            perf_line = "No numeric metric found in benchmark output."

        files = self._read_target_files(target, state)

        ctx = f"""Benchmark command: `{eval_cmd}`

--- BENCHMARK OUTPUT ---
{bench_output[:6000]}

{perf_line}

--- SOURCE FILES ---
{files}

Previous rounds: {len(state.rounds)}
Best score: {state.best_score}
"""

        resp = await self.llm.chat(
            messages=[LLMMessage(role="user", content=self._prompt(state, ctx))],
            system=OPTIMIZE_PLAN_PROMPT,
            max_tokens=2048,
            temperature=0.2,
        )

        goal, filepath, search, replace = self._parse_plan(resp.content)

        if not goal:
            return ActionPlan(
                goal="No clear optimization target found.",
                steps=[],
                reasoning=resp.content[:500],
            )

        steps = []
        if filepath and search is not None and replace is not None:
            steps.append(f"Edit {filepath}: {goal[:120]}")

        return ActionPlan(
            goal=goal,
            steps=steps,
            reasoning=resp.content[:500],
            filepath=filepath,
            search=search,
            replace=replace,
        )

    # ── Evaluate ────────────────────────────────────────────────────

    async def evaluate(self, result: ActionResult, state: LoopState) -> EvaluateResult:
        output = await self._verify(state)
        try:
            current = self._parse_metric(output)

            if current is None:
                return EvaluateResult(
                    score=0.5,
                    raw_output=output[:5000],
                    metrics={
                        "error": "No metric found in output",
                        "regressed": self._last_metric is not None,
                    },
                )

            if self._baseline is None:
                self._baseline = current

            # Score: improvement over baseline, clamped to [0, 1]
            # Lower metric = better (e.g. time), so improvement = (baseline - current) / baseline
            if self._baseline > 0:
                ratio = current / self._baseline
                if ratio <= 1.0:
                    # Got faster or same
                    score = 0.5 + 0.5 * (1.0 - ratio)
                else:
                    # Got slower
                    score = max(0.0, 0.5 - 0.5 * min(ratio - 1.0, 1.0))
            else:
                score = 0.5

            score = round(min(max(score, 0.0), 1.0), 3)

            return EvaluateResult(
                score=score,
                raw_output=output[:5000],
                metrics={
                    "current": current,
                    "regressed": self._last_metric is not None and current > self._last_metric,
                    "baseline": self._baseline,
                    "improvement_pct": round((1.0 - current / self._baseline) * 100, 2)
                    if self._baseline > 0
                    else 0,
                },
            )
        except (ValueError, ArithmeticError) as e:
            return EvaluateResult(score=0.0, raw_output=str(e))

    # ── Decide ──────────────────────────────────────────────────────

    async def decide(
        self,
        score: float,
        history: list[RoundResult],
        constraints: Constraints,
    ) -> Decision:
        if score >= constraints.threshold:
            return Decision.STOP

        if len(history) >= 3:
            recent = history[-3:]
            if all(r.score < 0.55 for r in recent):
                return Decision.STOP

        if history and score < history[-1].score - 0.15:
            return Decision.BACKTRACK

        # Stop if no improvement for many rounds
        if len(history) >= 4:
            recent = history[-4:]
            if max(r.score for r in recent) <= history[-4].score + 0.05:
                return Decision.STOP

        return Decision.CONTINUE

    # ── Helpers ─────────────────────────────────────────────────────

    def _parse_metric(self, output: str) -> float | None:
        """Extract a numeric performance metric from benchmark output.

        Tries to find patterns like:
            - "Time: 0.1234s" or "time: 123ms"
            - "ops/sec: 1234.5"
            - "elapsed: 0.5"
            - plain number at end of line: "benchmark: 0.5432"
        """
        # Compare durations in seconds even when the benchmark changes units.
        duration = re.search(
            r"(?:time|elapsed|duration)[:=]\s*(\d+(?:\.\d+)?)\s*(ms|us|µs|ns|s)?",
            output,
            re.IGNORECASE,
        )
        if duration:
            unit = (duration.group(2) or "s").lower()
            scale = {"ms": 1e-3, "us": 1e-6, "µs": 1e-6, "ns": 1e-9}
            return float(duration.group(1)) * scale.get(unit, 1)
        seconds = re.search(
            r"(\d+(?:\.\d+)?)\s*(?:s|sec|seconds?)\s+(?:per|/)\s+", output, re.IGNORECASE
        )
        if seconds:
            return float(seconds.group(1))

        # Try ops/sec or throughput
        m = re.search(
            r"(?:ops|throughput|it)\s*(?:/|per)\s*sec[:=]\s*([\d.]+)", output, re.IGNORECASE
        )
        if m:
            throughput = float(m.group(1))
            return 1 / throughput if throughput > 0 else None

        # Try lines like "average: 0.123" or "mean: 42.5"
        for line in output.split("\n"):
            m = re.search(r"(?:avg|average|mean|median|total)[:=]\s*([\d.]+)", line, re.IGNORECASE)
            if m:
                return float(m.group(1))

        # Last resort: try any standalone number on its own line
        for line in reversed(output.split("\n")):
            line = line.strip()
            m = re.match(r"^([\d.]+)$", line)
            if m and "." in m.group(1):
                return float(m.group(1))

        return None
