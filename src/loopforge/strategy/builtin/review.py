"""Review strategy — automated code review loop.

Analyzes code for bugs, security issues, and style problems. Scores based on issue severity and count.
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

REVIEW_PLAN_PROMPT = """\
You are a senior code reviewer. Review the given code for issues.

Look for:
1. Bugs and logic errors
2. Security vulnerabilities
3. Performance problems
4. Error handling gaps
5. Code style and readability issues

For each issue found, output a fix if it's straightforward.

Output format:
GOAL: <summary of findings>
FINDINGS:
- [severity] <file:line> — <description>
FILE: <path to edit>  (only if proposing a fix)
SEARCH: <<<
<exact lines>
>>>
REPLACE: <<<
<fixed lines>
>>>
"""


class ReviewStrategy(EditStrategy):
    name = "review"
    description = "Automated code review — find bugs, security issues, and style problems"

    def __init__(self, llm, **kwargs):
        super().__init__(llm=llm, **kwargs)
        self._total_issues_found: int = 0

    # ── Plan ────────────────────────────────────────────────────────

    async def plan(self, state: LoopState) -> ActionPlan:
        target = state.config.target
        eval_cmd = state.config.constraints.evaluation

        # Run lint/check tools first
        output = await self._precheck(state)
        files = self._read_target_files(target, state)

        # Count issues from tool output
        tool_issues = self._count_tool_issues(output)

        ctx = f"""Review command: `{eval_cmd}`

--- TOOL OUTPUT ---
{output[:4000]}

--- SOURCE CODE ---
{files}

Tool-reported issues: {tool_issues}
Previously found: {self._total_issues_found}
Round {state.current_round} of {state.config.constraints.max_rounds}
"""

        resp = await self.llm.chat(
            messages=[LLMMessage(role="user", content=self._prompt(state, ctx))],
            system=REVIEW_PLAN_PROMPT,
            max_tokens=2048,
            temperature=0.2,
        )

        goal, filepath, search, replace = self._parse_plan(resp.content)

        if not goal:
            return ActionPlan(
                goal="No issues found.",
                steps=[],
                reasoning=resp.content[:500],
            )

        steps = []
        if filepath and search is not None and replace is not None:
            steps.append(f"Fix {filepath}: {goal[:120]}")

        # Count findings
        findings = re.findall(r"\[(?:critical|high|medium|low)\]", resp.content, re.IGNORECASE)
        self._total_issues_found += len(findings)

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
            issues = self._count_tool_issues(output)

            # Score: fewer issues = higher score
            if self._total_issues_found > 0:
                score = max(0.0, 1.0 - (issues / max(self._total_issues_found, 1)) * 0.8)
            elif issues == 0:
                score = 1.0
            else:
                score = max(0.0, 1.0 - issues * 0.1)

            score = round(min(score, 1.0), 3)

            return EvaluateResult(
                score=score,
                raw_output=output[:5000],
                metrics={
                    "tool_issues": issues,
                    "total_found": self._total_issues_found,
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
            if all(r.score < 0.5 for r in recent):
                return Decision.STOP

        if history and score < history[-1].score - 0.1:
            return Decision.BACKTRACK

        if len(history) >= 4 and max(r.score for r in history[-4:]) <= history[-4].score + 0.03:
            return Decision.STOP

        return Decision.CONTINUE

    # ── Helpers ─────────────────────────────────────────────────────

    def _count_tool_issues(self, output: str) -> int:
        """Count issues from standard lint/check tool output."""
        total = 0
        for kw in ("error", "warning", "issue", "violation", "vulnerability"):
            matches = re.findall(rf"\b{kw}\b", output, re.IGNORECASE)
            total += len(matches)
        return total
