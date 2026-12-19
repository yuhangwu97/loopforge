"""LLM client abstraction — unified interface over multiple providers."""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import contextmanager
from typing import Any

from loopforge.llm.providers.cli import COMMANDS, CLIProvider
from loopforge.llm.settings import API_KEYS, default_model, load_settings, model_provider
from loopforge.llm.types import LLMMessage, LLMResponse, LLMStreamChunk


@contextmanager
def _safe_errors(provider: str | None):
    """Do not persist an API server's error body in task logs or the database."""
    try:
        yield
    except Exception as exc:
        if provider not in API_KEYS:
            raise
        status = getattr(exc, "status_code", None)
        reason = f" (HTTP {status})" if isinstance(status, int) else ""
        raise RuntimeError(
            f"{provider} request failed{reason}. Check the API key, model access and connection."
        ) from None


class LLMClient:
    """Multi-provider LLM client with unified interface.

    Supports: Claude (Anthropic), OpenAI, DeepSeek
    Explicit model IDs take priority over the saved setting and LOOPFORGE_MODEL.
    """

    def __init__(self, model: str | None = None):
        self.model = model or default_model()
        self._providers: dict[str, Any] = {}
        self._tokens_in: int = 0
        self._tokens_out: int = 0

    @property
    def total_tokens(self) -> int:
        return self._tokens_in + self._tokens_out

    @property
    def tokens_in(self) -> int:
        return self._tokens_in

    @property
    def tokens_out(self) -> int:
        return self._tokens_out

    def _resolve(self, model: str | None = None) -> tuple[Any, str]:
        m = model or self.model
        provider = model_provider(m)
        if provider is None:
            raise ValueError(
                "Unknown model. Choose a supported API model, codex or claude-code."
            )
        if provider in COMMANDS:
            return CLIProvider(provider), m
        if provider not in self._providers:
            config = load_settings()
            key = config.key(provider)
            if not key:
                raise RuntimeError(
                    f"{API_KEYS[provider]} not set. Add a key in Executors or select another model."
                )
            with _safe_errors(provider):
                if provider == "anthropic":
                    from loopforge.llm.providers.claude import ClaudeProvider

                    self._providers[provider] = ClaudeProvider(
                        api_key=key, official=provider in config.keys
                    )
                elif provider == "deepseek":
                    from loopforge.llm.providers.deepseek import DeepSeekProvider

                    self._providers[provider] = DeepSeekProvider(api_key=key)
                else:
                    from loopforge.llm.providers.openai import OpenAIProvider

                    self._providers[provider] = OpenAIProvider(api_key=key)
        return self._providers[provider], m

    async def chat(
        self,
        messages: list[LLMMessage],
        model: str | None = None,
        max_tokens: int = 4096,
        temperature: float = 0.3,
        system: str | None = None,
    ) -> LLMResponse:
        provider, resolved_model = self._resolve(model)

        msgs = []
        if system:
            msgs.append({"role": "system", "content": system})
        for msg in messages:
            msgs.append({"role": msg.role, "content": msg.content})

        with _safe_errors(model_provider(resolved_model)):
            resp = await provider.chat(
                messages=msgs,
                model=resolved_model,
                max_tokens=max_tokens,
                temperature=temperature,
            )
        self._tokens_in += resp.tokens_in
        self._tokens_out += resp.tokens_out
        return resp

    async def chat_stream(
        self,
        messages: list[LLMMessage],
        model: str | None = None,
        max_tokens: int = 4096,
        temperature: float = 0.3,
        system: str | None = None,
    ) -> AsyncIterator[LLMStreamChunk]:
        provider, resolved_model = self._resolve(model)
        msgs = []
        if system:
            msgs.append({"role": "system", "content": system})
        for msg in messages:
            msgs.append({"role": msg.role, "content": msg.content})

        with _safe_errors(model_provider(resolved_model)):
            async for chunk in provider.chat_stream(
                messages=msgs,
                model=resolved_model,
                max_tokens=max_tokens,
                temperature=temperature,
            ):
                yield chunk


def get_llm(model: str | None = None) -> LLMClient:
    """Keep model routing and usage counters private to one loop."""
    return LLMClient(model=model)
