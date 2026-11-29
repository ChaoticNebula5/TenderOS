"""Phase 4: GeminiClient's two timeouts (agents/llm/gemini_adapter.py).

- every provider HTTP request is bounded (HttpOptions.timeout, 60 s), and
  the httpx.TimeoutException google-genai re-raises becomes LLMTimeoutError;
- one logical call, retries and backoffs included, is bounded by the call
  deadline (180 s), and running past it is LLMTimeoutError too;
- plan item 123a: a timed-out request is retried like a 5xx, on the same
  counter, and a 5xx's or a timeout's wait that would cross the deadline is
  not taken: the call raises its own error at once.

No network and no real LLM cost: the SDK's generate_content is replaced by
a stand-in, and Redis by a cache that is always empty. The api key is fake.
"""

import asyncio
import logging
import time
from types import SimpleNamespace

import httpx
import pytest
from google.genai import errors as genai_errors
from pydantic import BaseModel
from tenderos_backend.agents.llm import gemini_adapter
from tenderos_backend.agents.llm.client import LLMTimeoutError, TransientProviderError
from tenderos_backend.agents.llm.gemini_adapter import GeminiClient

pytestmark = pytest.mark.asyncio


class _Answer(BaseModel):
    text: str


class _EmptyCache:
    async def get(self, key: str) -> None:
        return None

    async def set(self, *args, **kwargs) -> None:
        return None


def _client_whose_provider(generate_content) -> GeminiClient:
    client = GeminiClient(api_key="fake-key", redis_client=_EmptyCache(), cache_ttl_seconds=60)
    client._client = SimpleNamespace(
        aio=SimpleNamespace(models=SimpleNamespace(generate_content=generate_content))
    )
    return client


async def _ask(client: GeminiClient):
    return await client.complete_structured(
        agent_name="fake_agent",
        model="fake-model",
        system_prompt="fake system prompt",
        user_prompt="fake user prompt",
        response_schema=_Answer,
    )


async def test_the_sdk_client_is_built_with_the_http_timeout(monkeypatch):
    captured: dict = {}

    def spy_client(**kwargs):
        captured.update(kwargs)
        return SimpleNamespace()

    monkeypatch.setattr(gemini_adapter.genai, "Client", spy_client)
    GeminiClient(api_key="fake-key", redis_client=_EmptyCache(), cache_ttl_seconds=60)

    # google-genai takes the timeout in milliseconds.
    assert captured["http_options"].timeout == 60_000


async def test_a_provider_request_timeout_becomes_llm_timeout_error(monkeypatch):
    # Plan item 123a: a request timeout is retried like a 5xx (it was raised
    # at once, after one request), so every request times out here and the
    # backoff is made short.
    monkeypatch.setattr(gemini_adapter, "_BASE_BACKOFF_SECONDS", 0.01)
    calls = 0

    async def hangs_up(**kwargs):
        nonlocal calls
        calls += 1
        raise httpx.ReadTimeout("fake read timeout")

    with pytest.raises(LLMTimeoutError, match="timed out after 60 s") as caught:
        await _ask(_client_whose_provider(hangs_up))
    # The first request and its 3 retries.
    assert calls == 4
    assert caught.value.measurement is not None
    assert caught.value.measurement.attempts == 4


def _answers_after(*failures: BaseException):
    """A provider that raises each of `failures` in turn, then answers."""
    requests = 0

    async def generate_content(**kwargs):
        nonlocal requests
        requests += 1
        if requests <= len(failures):
            raise failures[requests - 1]
        return SimpleNamespace(
            text='{"text": "ok"}',
            usage_metadata=SimpleNamespace(
                prompt_token_count=10, candidates_token_count=2, thoughts_token_count=None
            ),
        )

    return generate_content


def _unavailable() -> genai_errors.ServerError:
    return genai_errors.ServerError(503, {"error": {"message": "down", "status": "UNAVAILABLE"}})


async def test_a_timed_out_request_is_retried_and_its_answer_returned(monkeypatch, caplog):
    """Plan item 123a (Q1 a): the run's case, a request that timed out and a
    fresh one that answered, is now one call instead of a task retry."""
    monkeypatch.setattr(gemini_adapter, "_BASE_BACKOFF_SECONDS", 0.01)

    with caplog.at_level(logging.WARNING, logger="tenderos_backend.agents.llm.gemini_adapter"):
        result = await _ask(_client_whose_provider(_answers_after(httpx.ReadTimeout("slow"))))

    assert result.parsed.text == "ok"
    assert result.attempts == 2
    assert any("status=timeout" in r.getMessage() for r in caplog.records)


async def test_5xx_and_timeouts_share_one_counter_of_three_retries(monkeypatch):
    """A 5xx, a timeout, a 5xx and a timeout are the first request and its 3
    retries: the call raises the last one's error, and never makes a fifth
    request, even though the fifth would have answered."""
    monkeypatch.setattr(gemini_adapter, "_BASE_BACKOFF_SECONDS", 0.01)
    provider = _answers_after(
        _unavailable(), httpx.ReadTimeout("slow"), _unavailable(), httpx.ReadTimeout("slow")
    )

    with pytest.raises(LLMTimeoutError) as caught:
        await _ask(_client_whose_provider(provider))

    assert caught.value.measurement is not None
    assert caught.value.measurement.attempts == 4


async def test_a_5xx_whose_wait_would_cross_the_deadline_raises_its_own_error(monkeypatch):
    """Plan item 123a: a 5xx's wait checks the call deadline first. Before,
    the wait was slept and the deadline cancelled it, so an unavailable
    provider read as a timeout (and an import showed PROVIDER_TIMEOUT)."""
    monkeypatch.setattr(gemini_adapter, "_CALL_DEADLINE_SECONDS", 2.0)
    calls = 0

    async def unavailable(**kwargs):
        nonlocal calls
        calls += 1
        raise _unavailable()

    started = time.monotonic()
    with pytest.raises(TransientProviderError):
        await _ask(_client_whose_provider(unavailable))

    assert calls == 1
    assert time.monotonic() - started < 1.0


async def test_a_timeout_with_too_little_deadline_left_is_raised_without_another_request(
    monkeypatch,
):
    monkeypatch.setattr(gemini_adapter, "_CALL_DEADLINE_SECONDS", 2.0)
    calls = 0

    async def hangs_up(**kwargs):
        nonlocal calls
        calls += 1
        raise httpx.ReadTimeout("slow")

    started = time.monotonic()
    with pytest.raises(LLMTimeoutError, match="timed out after 60 s"):
        await _ask(_client_whose_provider(hangs_up))

    assert calls == 1
    assert time.monotonic() - started < 1.0


async def test_a_call_past_its_deadline_becomes_llm_timeout_error(monkeypatch):
    monkeypatch.setattr(gemini_adapter, "_CALL_DEADLINE_SECONDS", 0.05)

    async def never_answers(**kwargs):
        await asyncio.sleep(10)

    with pytest.raises(LLMTimeoutError, match="call deadline"):
        await asyncio.wait_for(_ask(_client_whose_provider(never_answers)), timeout=5)
