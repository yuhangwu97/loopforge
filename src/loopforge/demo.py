"""Reproducible local demo. Only the model response is scripted."""

import shlex
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

from loopforge.engine import LoopEngine
from loopforge.llm.types import LLMResponse
from loopforge.models import Constraints, LoopConfig, LoopState


class DemoModel:
    total_tokens = 0

    async def chat(self, **kwargs):
        return LLMResponse(
            model="offline",
            content="""GOAL: Fix addition
FILE: addition.py
SEARCH: <<<
    return a - b
>>>
REPLACE: <<<
    return a + b
>>>""",
        )


class DemoEngine(LoopEngine):
    def __init__(self):
        config = LoopConfig(
            name="Demo · Fix addition",
            llm_model="offline",
            constraints=Constraints(
                max_rounds=1,
                require_approval=True,
                evaluation=f"{shlex.quote(sys.executable)} -I -B addition.py",
            ),
        )
        super().__init__(LoopState(config=config), llm=DemoModel())

    async def run(self):
        with TemporaryDirectory(prefix="loopforge-demo-") as directory:
            self.state.config.target.path = directory
            Path(directory, "addition.py").write_text(
                "def add(a, b):\n    return a - b\n\n"
                "result = add(2, 3)\nprint(f'2 + 3 = {result}')\n"
                "raise SystemExit(0 if result == 5 else 1)\n"
            )
            return await super().run()
