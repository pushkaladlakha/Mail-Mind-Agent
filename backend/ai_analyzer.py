"""
ai_analyzer.py — Stage 2: summarise one email with Mail Mind's self-hosted model.

llm_client.py talks to the model. This module hands it one email, with the
received date so that "this Friday" resolves to a real date, plus attachment notes
when the daemon has them. For the daemon (main.py) it also turns the answer into
the analysis dict that calendar_sync.py and db.py read.

Importance always comes from the Stage 1 classifier; the model's schema has no
importance field.
"""

import logging
from datetime import date, datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from typing import List, Optional, Tuple

from attachment_analyzer import (
    AttachmentInfo,
    any_must_check,
    any_personal_found,
    attachment_summary_for_prompt,
    personal_match_summary,
)
from llm_client import DEFAULT_SUMMARY_LENGTH, CustomLLMClient, EmailInsight, get_client

logger = logging.getLogger(__name__)

# Campus time: relative dates in mail ("tomorrow") resolve against the IST received date.
IST = timezone(timedelta(hours=5, minutes=30), "IST")


def received_date(value) -> date:
    """The email's received date in IST, or today's IST date when it is missing or unreadable.

    Accepts a datetime, a date, an ISO 8601 string (as the frontend sends) or an
    RFC 2822 Date header. A naive datetime is taken to be campus time already.
    """
    if isinstance(value, str) and value.strip():
        text = value.strip()
        try:
            value = datetime.fromisoformat(text.replace("Z", "+00:00"))
        except ValueError:
            try:
                value = parsedate_to_datetime(text)
            except (TypeError, ValueError):
                value = None
    if isinstance(value, datetime):
        return value.astimezone(IST).date() if value.tzinfo else value.date()
    if isinstance(value, date):
        return value
    return datetime.now(IST).date()


def summarize(
    email_data: dict,
    attachment_infos: Optional[List[AttachmentInfo]] = None,
    client: Optional[CustomLLMClient] = None,
    summary_length: int = DEFAULT_SUMMARY_LENGTH,
) -> EmailInsight:
    """Ask the model about one email.

    email_data keys: subject, sender, body, date (received). Raises llm_client.LLMError,
    including LLMNotConfiguredError when LLM_BASE_URL is unset.
    """
    return (client or get_client()).summarize_email(
        subject=email_data.get("subject") or "",
        sender=email_data.get("sender") or "",
        body=email_data.get("body") or "",
        summary_length=summary_length,
        received_on=received_date(email_data.get("date")),
        notes=attachment_summary_for_prompt(attachment_infos or []),
    )


def analyze_email(
    email_data: dict,
    category: str,
    attachment_infos: Optional[List[AttachmentInfo]] = None,
    client: Optional[CustomLLMClient] = None,
) -> Tuple[dict, str]:
    """Daemon entry point: (analysis dict, model name). Raises LLMError if the model fails.

    A deadline becomes an all-day calendar event titled with the subject;
    calendar_sync.should_create_event only lets it through for important mail.
    The attachment fields come from the rule-based attachment_analyzer.
    """
    infos = attachment_infos or []
    insight = summarize(email_data, infos, client)
    subject = " ".join((email_data.get("subject") or "").split())
    personal_found = any_personal_found(infos)

    analysis = {
        "is_important": category == "important",
        "summary": insight.summary,
        "category": insight.category,
        "action_required": insight.action_required,
        "event_title": (subject or "Deadline") if insight.deadline else None,
        "event_date": insight.deadline,  # YYYY-MM-DD
        "event_location": None,
        "is_reschedule": False,
        "has_attachment": bool(infos),
        "attachment_must_check": any_must_check(infos),
        "attachment_summary": None,
        "attachment_action": None,
        "student_entry_found": personal_found,
        "student_entry_detail": (personal_match_summary(infos)[:1000] or None) if personal_found else None,
    }

    logger.info(
        "Analysis done | UID=%s | important=%s | category=%s | deadline=%s | action=%s "
        "| has_att=%s | must_check=%s | model=%s | %.0f ms",
        email_data.get("uid"),
        analysis["is_important"],
        insight.category,
        insight.deadline,
        insight.action_required,
        analysis["has_attachment"],
        analysis["attachment_must_check"],
        insight.model,
        insight.latency_ms,
    )
    return analysis, insight.model
