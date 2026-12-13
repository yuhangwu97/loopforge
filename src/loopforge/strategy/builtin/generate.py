"""Generate strategy — spec-driven code generation loop.

Given a spec file or test file, generates implementation code that satisfies it.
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

GENERATE_PLAN_PROMPT = """\
You are a software engineer. Given a specification (docstring, test file, or requirements), generate the implementation code.

Rules:
1. Write complete, working code — no stubs or TODOs
2. Handle edge cases and errors properly
3. Follow the language idioms and best practices
4. Match the interfaces defined in the tests or spec exactly
5. Use <<<FILE_START>>> only for new files. For existing files use exact unique lines in SEARCH.

Output format exactly:
GOAL: <one sentence describing what you are implementing>
FILE: <path to the output file>
SEARCH: <<<
<<<FILE_START>>>
>>>
REPLACE: <<<
<the complete implementation code>
>>>
"""


class GenerateStrategy(EditStrategy):
    name = "generate"
    description = "Generate implementation code from specifications or tests"

    def __init__(self, llm, **kwargs):
        super().__init__(llm=llm, **kwargs)

    # ── Plan ────────────────────────────────────────────────────────

    async def plan(self, state: LoopState) -> ActionPlan:
        target = state.config.target
        eval_cmd = state.config.constraints.evaluation

        # Run evaluation to see current state
        output = await self._precheck(state)
        spec_files = self._read_target_files(target, state)

        ctx = f"""Evaluation command: `{eval_cmd}`

--- CURRENT OUTPUT ---
{output[:4000]}

--- SPEC / TEST FILES ---
{spec_files}

Round {state.current_round} of {state.config.constraints.max_rounds}
Current best score: {state.best_score}
"""

        resp = await self.llm.chat(
            messages=[LLMMessage(role="user", content=self._prompt(state, ctx))],
            system=GENERATE_PLAN_PROMPT,
            max_tokens=4096,
            temperature=0.2,
        )

        goal, filepath, search, replace = self._parse_plan(resp.content)

        if not goal:
            return ActionPlan(
                goal="Generate implementation from spec",
                steps=[],
                reasoning=resp.content[:500],
            )

        steps = []
        if filepath and replace:
            steps.append(f"Write {filepath}")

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

        if len(history) >= 3:
            recent = history[-3:]
            if all(r.score < 0.5 for r in recent):
                return Decision.STOP

        if history and score < history[-1].score - 0.1:
            return Decision.BACKTRACK

        if len(history) >= 4 and max(r.score for r in history[-4:]) <= history[-4].score + 0.03:
            return Decision.STOP

        return Decision.CONTINUE
