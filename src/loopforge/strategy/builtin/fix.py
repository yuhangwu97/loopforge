"""Fix strategy — find and fix issues iteratively.

Runs: check command → parse errors → fix each error → re-check → loop
"""

from __future__ import annotations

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

FIX_PLAN_PROMPT = """\
You are a precise code fixer. Given error output and file contents, produce a fix plan.

Rules:
1. Fix ONE issue per round — be minimal and surgical
2. Syntax errors take priority over logic errors
3. Read the full file context before proposing a change
4. Use the target-relative FILE path shown with the source, and match SEARCH exactly once

Output format exactly:
GOAL: <one sentence>
FILE: <path to edit>
SEARCH: <<<
<exact lines to find in the file>
>>>
REPLACE: <<<
<replacement lines>
>>>
"""


class FixStrategy(EditStrategy):
    name = "fix"
    description = "Iteratively find and fix errors — runs a check command, fixes issues, re-checks"

    def __init__(self, llm, **kwargs):
        super().__init__(llm=llm, **kwargs)

    # ── Plan ────────────────────────────────────────────────────────

    async def plan(self, state: LoopState) -> ActionPlan:
        target = state.config.target
        eval_cmd = state.config.constraints.evaluation

        errors = await self._precheck(state)

        if self.baseline.code == 0 and not (
            state.current_round == 1 and state.config.metadata.get("feedback")
        ):
            return ActionPlan(
                goal="No errors detected — all checks pass.",
                steps=[],
                reasoning="Evaluation command returned clean output.",
            )

        files = self._read_target_files(target, state)
        ctx = f"""Evaluation command: `{eval_cmd}` (exit {self.baseline.code})

--- ERRORS ---
{errors[:6000]}

--- FILES ---
{files}

Previous rounds: {len(state.rounds)}
Best score: {state.best_score}
"""

        resp = await self.llm.chat(
            messages=[LLMMessage(role="user", content=self._prompt(state, ctx))],
            system=FIX_PLAN_PROMPT,
            max_tokens=2048,
            temperature=0.2,
        )

        goal, filepath, search, replace = self._parse_plan(resp.content)

        if not goal:
            goal = "Fix detected errors"

        steps = []
        if filepath and search is not None and replace is not None:
            steps.append(f"Edit {filepath}: replace '{search[:80]}' with '{replace[:80]}'")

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
        return EvaluateResult(score=float(self.verified.code == 0), raw_output=output[:5000])

    # ── Decide ──────────────────────────────────────────────────────

    async def decide(
        self,
        score: float,
        history: list[RoundResult],
        constraints: Constraints,
    ) -> Decision:
        if score >= constraints.threshold:
            return Decision.STOP

        return Decision.CONTINUE
