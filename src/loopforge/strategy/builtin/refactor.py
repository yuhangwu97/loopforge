"""Refactor strategy — complexity-driven refactoring loop.

Runs: check complexity → identify worst offenders → refactor → re-check → loop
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

REFACTOR_PLAN_PROMPT = """\
You are a code refactoring expert. Given complexity metrics and source code, find the most complex or messy function and propose a clean refactoring.

Rules:
1. Target ONE function per round — the one with highest complexity
2. Reduce cognitive load: split large functions, eliminate deep nesting, remove duplication
3. Keep all existing behavior — tests must still pass
4. Prefer clear, obvious transformations over clever rewrites

Output format exactly:
GOAL: <one sentence describing the refactoring>
FILE: <path to edit>
SEARCH: <<<
<exact lines to find in the file>
>>>
REPLACE: <<<
<replacement lines>
>>>
"""


class RefactorStrategy(EditStrategy):
    name = "refactor"
    description = "Complexity-driven refactoring — reduce complexity, keep tests green"

    def __init__(self, llm, **kwargs):
        super().__init__(llm=llm, **kwargs)
        self._baseline_complexity: int | None = None

    # ── Plan ────────────────────────────────────────────────────────

    async def plan(self, state: LoopState) -> ActionPlan:
        target = state.config.target
        eval_cmd = state.config.constraints.evaluation

        output = await self._precheck(state)
        complexity = self._parse_complexity(output)

        if self._baseline_complexity is None:
            self._baseline_complexity = complexity

        files = self._read_target_files(target, state)

        status = f"Complexity score: {complexity}"
        if self._baseline_complexity:
            delta = complexity - self._baseline_complexity
            status += f" (baseline: {self._baseline_complexity}, delta: {delta:+d})"

        ctx = f"""Evaluation command: `{eval_cmd}`

--- OUTPUT ---
{output[:6000]}

{status}

--- SOURCE FILES ---
{files}

Previous rounds: {len(state.rounds)}
Best score: {state.best_score}
"""

        resp = await self.llm.chat(
            messages=[LLMMessage(role="user", content=self._prompt(state, ctx))],
            system=REFACTOR_PLAN_PROMPT,
            max_tokens=2048,
            temperature=0.2,
        )

        goal, filepath, search, replace = self._parse_plan(resp.content)

        if not goal:
            return ActionPlan(
                goal="No refactoring target found.",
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
            complexity = self._parse_complexity(output)
            tests_pass = self.verified.code == 0

            if self._baseline_complexity is None:
                self._baseline_complexity = complexity

            if not tests_pass:
                return EvaluateResult(
                    score=0.0,
                    raw_output=output[:5000],
                    metrics={"complexity": complexity, "tests_pass": False},
                )

            # Score: lower complexity = higher score
            if self._baseline_complexity > 0:
                reduction = (self._baseline_complexity - complexity) / self._baseline_complexity
                score = 0.5 + 0.5 * max(reduction, -0.5)
            else:
                score = 0.5

            score = round(min(max(score, 0.0), 1.0), 3)

            return EvaluateResult(
                score=score,
                raw_output=output[:5000],
                metrics={
                    "complexity": complexity,
                    "baseline_complexity": self._baseline_complexity,
                    "tests_pass": tests_pass,
                    "regressed": complexity > self._parse_complexity(self.baseline.output),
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

        if len(history) >= 4:
            recent = history[-4:]
            if max(r.score for r in recent) <= history[-4].score + 0.05:
                return Decision.STOP

        return Decision.CONTINUE

    # ── Helpers ─────────────────────────────────────────────────────

    def _parse_complexity(self, output: str) -> int:
        """Extract a complexity score from evaluation output.

        Looks for patterns like:
            - "radon cc ... Average complexity: B (8)"
            - "mccabe: 12"
            - "complexity: 15"
            - "flake8 ... 3 issues"
            - counts "error", "warning", "issue" mentions as fallback
        """
        # Try explicit complexity numbers
        for pattern in [
            r"(?:average|avg|total)\s+complexity[:\s]+(?:is\s+)?[A-Fa-f]?\s*\(?(\d+)\)?",
            r"complexity[:\s]+(\d+)",
            r"mccabe[:\s]+(\d+)",
            r"cognitive\s+complexity[:\s]+(\d+)",
        ]:
            m = re.search(pattern, output, re.IGNORECASE)
            if m:
                return int(m.group(1))

        # Count issues/errors/warnings
        total = 0
        for kw in ("error", "warning", "issue", "violation"):
            total += len(re.findall(rf"\b{kw}\b", output, re.IGNORECASE))

        if total > 0:
            return total

        # Last resort: count lines as rough complexity proxy
        return max(output.count("\n"), 1)
