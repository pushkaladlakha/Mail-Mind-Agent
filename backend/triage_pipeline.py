"""
triage_pipeline.py — the per-email pipeline behind POST /api/classify (api.py) and
the frontend's local subprocess bridge (classify_and_summarize.py).

Stage 1: a regex urgency hint plus the TF-IDF random forest decide important or
         low_priority.
Stage 2: the self-hosted LLM (ai_analyzer.summarize) adds a summary, category,
         deadline and action_required.

Results use the shape that frontend/src/hooks/useAuth.tsx reads. If Stage 2 fails
(model unset, unreachable or returning bad output), the Stage 1 result is kept with
the start of the body as the summary and the tag "Summary unavailable".
"""

import concurrent.futures
import logging
import re
import time
from datetime import date, datetime
from typing import List, Optional

import pandas as pd

from ai_analyzer import IST, summarize
from llm_client import DEFAULT_SUMMARY_LENGTH, CustomLLMClient, EmailInsight, LLMError
from ml_classifier import load_custom_model, urgency_match

logger = logging.getLogger(__name__)

FALLBACK_TAG = "Summary unavailable"
MAX_WORKERS = 10

_IMPORTANT_LABELS = {
    "important", "1", "non-spam", "priority", "academic", "true", "yes", "not spam", "not_spam", "ham",
}
_EXAM = re.compile(r"\b(exams?|examination|quiz(zes)?|mid-?sem|end-?sem)\b", re.IGNORECASE)
_REPLY_PREFIX = re.compile(r"^((re|fwd?)\s*:\s*)+", re.IGNORECASE)


def run_stage1(subject: str, sender: str, body: str) -> dict:
    """Regex + random forest. Falls back to keyword rules when no model file is present."""
    hit = urgency_match(subject, body)
    stage1 = {
        "category": "low_priority",
        "ml_prediction": "Unknown",
        "ml_confidence": None,
        "ml_model_loaded": False,
        "trace": {"regex": hit or "No match"},
    }
    try:
        model = load_custom_model()
        if model is None:
            lowered = subject.lower()
            stage1["category"] = "important" if "exam" in lowered or "quiz" in lowered else "low_priority"
            stage1["ml_prediction"] = "Keyword Fallback"
            return stage1

        stage1["ml_model_loaded"] = True
        frame = pd.DataFrame([{
            "Subject": subject,
            "From": sender,
            "Body": body,
            "Urgency": "urgent" if hit else "normal",
            "Date": "",
        }])
        start = time.perf_counter()
        raw_pred = model.predict(frame)[0]
        stage1["ml_prediction"] = str(raw_pred)
        if str(raw_pred).lower().strip() in _IMPORTANT_LABELS:
            stage1["category"] = "important"
        if hasattr(model, "predict_proba"):
            proba = model.predict_proba(frame)[0]
            try:
                stage1["ml_confidence"] = int(round(float(proba[list(model.classes_).index(raw_pred)]) * 100))
            except Exception:
                pass
        stage1["trace"]["latency"] = round((time.perf_counter() - start) * 1000, 1)
    except Exception as exc:
        stage1["category"] = "low_priority"
        stage1["ml_prediction"] = f"Error: {exc}"
    return stage1


def kind_for(category: str, important: bool, text: str) -> str:
    """Map the model's category onto the frontend's EmailKind.

    Stage 1 owns importance. lib/triage.ts::bucketOf files kind "admin" under Admin
    before it checks low priority, so only important mail may become "admin".
    """
    if category == "Event":
        return "event"
    if not important:
        return "academic" if category in ("Academic", "Deadline") else "newsletter"
    if category == "Admin":
        return "admin"
    if category in ("Academic", "Deadline") and _EXAM.search(text):
        return "exam"
    return "academic"


def priority_for(important: bool, insight: EmailInsight, today: date) -> int:
    """0-100. bucketOf puts 95+ in Urgent; cards feature important mail at 90+."""
    needs_attention = insight.action_required or insight.deadline is not None
    if not important:
        return 40 if needs_attention else 20
    if insight.deadline:
        days_left = (date.fromisoformat(insight.deadline) - today).days
        if 0 <= days_left <= 2:
            return 95
    return 90 if needs_attention else 75


def insight_result(
    email_id: str,
    subject: str,
    stage1: dict,
    insight: EmailInsight,
    today: Optional[date] = None,
) -> dict:
    important = stage1["category"] == "important"
    trace = dict(stage1["trace"])
    if insight.tokens_per_second is not None:
        trace["throughput"] = insight.tokens_per_second
    return {
        "id": email_id,
        "category": stage1["category"],
        "summary": insight.summary,
        "is_important": important,
        "action_required": insight.action_required,
        # Date only (YYYY-MM-DD). The frontend makes it an all-day date in the reader's timezone.
        "extracted_dates": (
            [{"date": insight.deadline, "label": _deadline_label(subject), "location": None}]
            if insight.deadline
            else []
        ),
        "tags": [insight.category],
        "kind": kind_for(insight.category, important, f"{subject} {insight.summary}"),
        "priorityScore": priority_for(important, insight, today or datetime.now(IST).date()),
        "model": insight.model,
        "ml_prediction": stage1["ml_prediction"],
        "ml_confidence": stage1["ml_confidence"],
        "ml_model_loaded": stage1["ml_model_loaded"],
        "trace": trace,
    }


def fallback_result(email_id: str, body: str, stage1: dict, error: str) -> dict:
    """Stage 2 failed: keep Stage 1 and use the start of the body as the summary."""
    important = stage1["category"] == "important"
    return {
        "id": email_id,
        "category": stage1["category"],
        "summary": _excerpt(body),
        "is_important": important,
        "extracted_dates": [],
        "tags": [FALLBACK_TAG],
        "kind": "academic",
        "priorityScore": 75 if important else 25,
        "error": error,
        "ml_prediction": stage1["ml_prediction"],
        "ml_confidence": stage1["ml_confidence"],
        "ml_model_loaded": stage1["ml_model_loaded"],
        "trace": stage1["trace"],
    }


def error_result(email: dict, exc: Exception) -> dict:
    """The pipeline itself crashed for this email."""
    return {
        "id": email.get("id", ""),
        "category": "low_priority",
        "summary": _excerpt(email.get("body") or ""),
        "is_important": False,
        "extracted_dates": [],
        "tags": ["Error"],
        "kind": "academic",
        "priorityScore": 25,
        "error": str(exc),
        "ml_prediction": "Error",
        "ml_confidence": None,
        "ml_model_loaded": False,
    }


def triage_email(email: dict, client: Optional[CustomLLMClient] = None) -> dict:
    """Both stages for one email: {"id", "subject", "sender", "body", "received_at"}."""
    email_id = email.get("id", "")
    subject = email.get("subject") or ""
    sender = email.get("sender") or ""
    body = email.get("body") or ""

    length = email.get("summaryLength", DEFAULT_SUMMARY_LENGTH)
    stage1 = None if email.get("summaryOnly") else run_stage1(subject, sender, body)
    try:
        insight = summarize(
            {"subject": subject, "sender": sender, "body": body, "date": email.get("received_at")},
            client=client, summary_length=length,
        )
    except LLMError as exc:
        logger.warning("Stage 2 skipped for %s: %s", email_id or "email", exc)
        if stage1 is None:
            return {"id": email_id, "error": str(exc)}
        return fallback_result(email_id, body, stage1, str(exc))
    if stage1 is None:
        return {"id": email_id, "summary": insight.summary, "summaryLength": length}
    return {**insight_result(email_id, subject, stage1, insight), "summaryLength": length}


def triage_batch(emails: List[dict], client: Optional[CustomLLMClient] = None) -> List[dict]:
    """triage_email for each email, up to MAX_WORKERS at a time. Results keep the input order."""
    if not emails:
        return []
    if any(not email.get("summaryOnly") for email in emails):
        load_custom_model()  # load once before starting classification workers
    with concurrent.futures.ThreadPoolExecutor(max_workers=min(len(emails), MAX_WORKERS)) as pool:
        futures = [pool.submit(triage_email, email, client) for email in emails]
    results = []
    for email, future in zip(emails, futures):
        try:
            results.append(future.result())
        except Exception as exc:
            logger.error("Triage failed for %s: %s", email.get("id"), exc, exc_info=True)
            results.append(error_result(email, exc))
    return results


def _excerpt(body: str, limit: int = 180) -> str:
    return body[:limit] + "..." if len(body) > limit else body


def _deadline_label(subject: str, limit: int = 80) -> str:
    label = _REPLY_PREFIX.sub("", " ".join(subject.split()))
    if len(label) > limit:
        label = label[: limit - 1].rstrip() + "…"
    return label or "Deadline"
