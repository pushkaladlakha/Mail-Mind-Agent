"""
llm_client.py — OpenAI-compatible client for Mail Mind's self-hosted summariser.

The model is a fine-tuned Gemma 3 4B served by vLLM or llama.cpp (for example on
Modal). Any server that implements POST /v1/chat/completions with
`response_format: {"type": "json_schema"}` works. Settings come only from the
environment:

    LLM_BASE_URL         required; e.g. https://<app>.modal.run or http://localhost:8000/v1
    LLM_MODEL            served model name (default: mailmind-gemma3-4b)
    LLM_API_KEY          bearer token, if the server checks one (default: not-needed)
    LLM_TIMEOUT_SECONDS  per-request timeout (default: 30)

SYSTEM_PROMPT and format_email() are the model's input contract. Keep them in step
with the prompt format the model was fine-tuned on.
"""

from __future__ import annotations

import json
import logging
import math
import os
import re
import time
from dataclasses import dataclass, field
from datetime import date
from functools import lru_cache
from typing import Any, Mapping, Optional

import httpx

from summary_dates import remove_quoted_event_date

logger = logging.getLogger(__name__)

DEFAULT_MODEL = "mailmind-gemma3-4b"
DEFAULT_API_KEY = "not-needed"
DEFAULT_TIMEOUT_SECONDS = 30.0

TEMPERATURE = 0.1
DEFAULT_SUMMARY_LENGTH = 2
# The completion budget covers the entire structured response.
SUMMARY_OPTIONS = {
    1: ("Write one sentence with the main point and the most important action or deadline.", 256),
    2: ("Write one or two concise sentences covering the main point, requested action and relevant timing.", 256),
    3: ("Use up to four concise sentences covering distinct actions, deadlines, changes and conditions. Use fewer sentences for a simple email.", 384),
}
MAX_BODY_CHARS = 4000  # keeps the prompt inside a small served context window
RETRY_STATUSES = frozenset({429, 502, 503, 504})

CATEGORIES = ("Academic", "Admin", "Deadline", "Event", "Other")

EMAIL_INSIGHT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "summary": {
            "type": "string",
            "description": "English summary of the email",
        },
        "category": {"type": "string", "enum": list(CATEGORIES)},
        "deadline": {
            "anyOf": [
                {"type": "string", "pattern": r"^\d{4}-\d{2}-\d{2}$"},
                {"type": "null"},
            ],
            "description": "YYYY-MM-DD or null",
        },
        "action_required": {"type": "boolean"},
    },
    "required": ["summary", "category", "deadline", "action_required"],
    "additionalProperties": False,
}

RESPONSE_FORMAT = {
    "type": "json_schema",
    "json_schema": {"name": "email_insight", "strict": True, "schema": EMAIL_INSIGHT_SCHEMA},
}

_PROMPT_TEMPLATE = """\
You triage email for a university student in India. Read the email and reply with one JSON object:
- "summary": {summary_instruction} Preserve who is expected to act. Use only facts supported by the email. Translate Hindi or Hinglish into English.
- "category": "Academic" (courses, classes, exams, grades), "Admin" (hostel, fees, IT services, institute notices), "Deadline" (the main point is a due date for a submission, registration or payment), "Event" (talks, workshops, fests, club activities) or "Other".
- "deadline": the date by which the student must act, as YYYY-MM-DD, or null if there is none. Resolve relative dates such as "this Friday" from the received date.
- "action_required": true if the student must do something (submit, register, pay, reply, attend), otherwise false.
Reply with the JSON object only."""

SYSTEM_PROMPT = _PROMPT_TEMPLATE.format(summary_instruction=SUMMARY_OPTIONS[DEFAULT_SUMMARY_LENGTH][0])

_DATE = re.compile(r"\d{4}-\d{2}-\d{2}")
_FENCED = re.compile(r"^```(?:json)?\s*(.*?)\s*```$", re.DOTALL | re.IGNORECASE)


class LLMError(RuntimeError):
    """The model gave no usable answer: unreachable, HTTP error, timeout or invalid output."""


class LLMNotConfiguredError(LLMError):
    """LLM_BASE_URL is missing or malformed."""


@dataclass(frozen=True)
class LLMConfig:
    base_url: str
    model: str = DEFAULT_MODEL
    api_key: str = field(default=DEFAULT_API_KEY, repr=False)
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS

    @classmethod
    def from_env(cls, env: Optional[Mapping[str, str]] = None) -> "LLMConfig":
        env = os.environ if env is None else env
        base_url = (env.get("LLM_BASE_URL") or "").strip()
        if not base_url:
            raise LLMNotConfiguredError("LLM_BASE_URL is not set.")
        if not base_url.startswith(("http://", "https://")):
            raise LLMNotConfiguredError("LLM_BASE_URL must start with http:// or https://.")

        timeout = DEFAULT_TIMEOUT_SECONDS
        raw_timeout = (env.get("LLM_TIMEOUT_SECONDS") or "").strip()
        if raw_timeout:
            try:
                timeout = float(raw_timeout)
            except ValueError:
                timeout = math.nan
            if not (0 < timeout < math.inf):
                logger.warning(
                    "LLM_TIMEOUT_SECONDS=%r is not a positive number; using %gs.",
                    raw_timeout, DEFAULT_TIMEOUT_SECONDS,
                )
                timeout = DEFAULT_TIMEOUT_SECONDS

        return cls(
            base_url=base_url,
            model=(env.get("LLM_MODEL") or "").strip() or DEFAULT_MODEL,
            api_key=(env.get("LLM_API_KEY") or "").strip() or DEFAULT_API_KEY,
            timeout_seconds=timeout,
        )


@dataclass(frozen=True)
class EmailInsight:
    summary: str
    category: str  # one of CATEGORIES
    deadline: Optional[str]  # YYYY-MM-DD, or None
    action_required: bool
    model: str
    latency_ms: float
    completion_tokens: Optional[int] = None

    @property
    def tokens_per_second(self) -> Optional[float]:
        """Completion tokens over the whole request time; None when the server reports no usage."""
        if not self.completion_tokens or self.latency_ms <= 0:
            return None
        return round(self.completion_tokens / (self.latency_ms / 1000), 1)


def chat_completions_url(base_url: str) -> str:
    """{LLM_BASE_URL}/v1/chat/completions, accepting a base URL with or without /v1."""
    base = base_url.strip().rstrip("/")
    if base.endswith("/chat/completions"):
        return base
    if base.endswith("/v1"):
        return base + "/chat/completions"
    return base + "/v1/chat/completions"


def format_email(subject: str, sender: str, body: str, received_on: date, notes: str = "") -> str:
    """The user message: the received date (to resolve "this Friday"), headers, then the body."""
    text = (body or "").strip()
    if len(text) > MAX_BODY_CHARS:
        text = text[:MAX_BODY_CHARS].rstrip() + "\n[truncated]"
    lines = [
        f"Received: {received_on:%A}, {received_on.isoformat()}",
        f"From: {sender or 'Unknown sender'}",
        f"Subject: {subject or '(no subject)'}",
        "",
        text or "(empty body)",
    ]
    if notes.strip():
        lines += ["", "Attachments:", notes.strip()]
    return "\n".join(lines)


def parse_insight(content: Any) -> dict:
    """Check the model's JSON against the schema. Raises LLMError when it doesn't fit.

    A bad deadline is dropped (None) rather than failing the whole answer.
    """
    text = content.strip() if isinstance(content, str) else ""
    fenced = _FENCED.match(text)
    if fenced:  # a server that ignores response_format may still wrap JSON in a code fence
        text = fenced.group(1)
    try:
        obj = json.loads(text)
    except json.JSONDecodeError as exc:
        raise LLMError(f"The model's reply is not valid JSON ({exc.msg}).") from exc
    if not isinstance(obj, dict):
        raise LLMError("The model's reply is not a JSON object.")

    summary = obj.get("summary")
    summary = " ".join(summary.split()) if isinstance(summary, str) else ""
    if not summary:
        raise LLMError("The model's reply has no summary.")

    raw_category = obj.get("category")
    category = next(
        (c for c in CATEGORIES if isinstance(raw_category, str) and raw_category.strip().lower() == c.lower()),
        None,
    )
    if category is None:
        raise LLMError(f"The model returned an unknown category: {raw_category!r}.")

    action = obj.get("action_required")
    if isinstance(action, str) and action.strip().lower() in ("true", "false"):
        action = action.strip().lower() == "true"
    if not isinstance(action, bool):
        raise LLMError(f"action_required is not a boolean: {action!r}.")

    return {
        "summary": summary,
        "category": category,
        "deadline": _clean_deadline(obj.get("deadline")),
        "action_required": action,
    }


def _clean_deadline(value: Any) -> Optional[str]:
    if value is None or (isinstance(value, str) and value.strip().lower() in ("", "null", "none")):
        return None
    if isinstance(value, str) and _DATE.fullmatch(value.strip()):
        try:
            return date.fromisoformat(value.strip()).isoformat()
        except ValueError:
            pass
    logger.warning("Dropping deadline %r: not a valid YYYY-MM-DD date.", value)
    return None


class CustomLLMClient:
    """Client for the self-hosted model. One instance is safe to share across threads."""

    def __init__(
        self,
        config: LLMConfig,
        *,
        transport: Optional[httpx.BaseTransport] = None,
        retry_delay: float = 1.0,
    ) -> None:
        self.config = config
        self.url = chat_completions_url(config.base_url)
        self.retry_delay = retry_delay
        self._http = httpx.Client(
            timeout=config.timeout_seconds,
            headers={"Authorization": f"Bearer {config.api_key}"},
            transport=transport,
        )

    @classmethod
    def from_env(cls) -> "CustomLLMClient":
        return cls(LLMConfig.from_env())

    def close(self) -> None:
        self._http.close()

    def summarize_email(
        self,
        *,
        subject: str,
        sender: str,
        body: str,
        received_on: date,
        notes: str = "",
        summary_length: int = DEFAULT_SUMMARY_LENGTH,
    ) -> EmailInsight:
        """Summary, category, deadline and action_required for one email. Raises LLMError."""
        instruction, budget = SUMMARY_OPTIONS[summary_length]
        payload = {
            "model": self.config.model,
            "messages": [
                {"role": "system", "content": _PROMPT_TEMPLATE.format(summary_instruction=instruction)},
                {"role": "user", "content": format_email(subject, sender, body, received_on, notes)},
            ],
            "temperature": TEMPERATURE,
            "max_tokens": budget,
            "response_format": RESPONSE_FORMAT,
        }
        started = time.perf_counter()
        data = self._post(payload)
        latency_ms = round((time.perf_counter() - started) * 1000, 1)

        try:
            choice = data["choices"][0]
            content = choice["message"]["content"]
        except (KeyError, IndexError, TypeError) as exc:
            raise LLMError("The server's reply has no choices[0].message.content.") from exc
        if choice.get("finish_reason") == "length":
            raise LLMError(f"The reply hit max_tokens ({budget}) before the JSON was complete.")
        fields = parse_insight(content)
        fields["summary"] = remove_quoted_event_date(fields["summary"], subject, body, received_on.isoformat())

        usage = data.get("usage")
        tokens = usage.get("completion_tokens") if isinstance(usage, dict) else None
        insight = EmailInsight(
            **fields,
            model=str(data.get("model") or self.config.model),
            latency_ms=latency_ms,
            completion_tokens=tokens if isinstance(tokens, int) and tokens > 0 else None,
        )
        logger.info(
            "LLM %s answered in %.0f ms (%s tok/s).",
            insight.model, latency_ms, insight.tokens_per_second or "n/a",
        )
        return insight

    def _post(self, payload: dict) -> dict:
        """POST the request. Retries once after a connection error or HTTP 429/502/503/504.

        A timeout is not retried: it has already used the whole time budget.
        """
        for attempt in (1, 2):
            final = attempt == 2
            try:
                response = self._http.post(self.url, json=payload)
            except httpx.TimeoutException as exc:
                raise LLMError(f"The model server sent no reply within {self.config.timeout_seconds:g}s.") from exc
            except httpx.TransportError as exc:
                if final:
                    raise LLMError(f"Could not reach the model server ({type(exc).__name__}).") from exc
                logger.warning("Could not reach the model server (%s); retrying once.", exc)
                time.sleep(self.retry_delay)
                continue

            if response.status_code in RETRY_STATUSES and not final:
                logger.warning("Model server returned HTTP %d; retrying once.", response.status_code)
                time.sleep(self.retry_delay)
                continue
            if response.is_error:
                logger.error("Model server returned HTTP %d: %s", response.status_code, response.text[:500])
                raise LLMError(f"The model server returned HTTP {response.status_code}.")
            try:
                data = response.json()
            except ValueError as exc:
                raise LLMError("The model server's reply is not JSON.") from exc
            if not isinstance(data, dict):
                raise LLMError("The model server's reply is not a JSON object.")
            return data
        raise AssertionError("unreachable")


@lru_cache(maxsize=1)
def _client_for(config: LLMConfig) -> CustomLLMClient:
    return CustomLLMClient(config)


def get_client() -> CustomLLMClient:
    """The shared client for the current LLM_* settings. Raises LLMNotConfiguredError."""
    return _client_for(LLMConfig.from_env())
