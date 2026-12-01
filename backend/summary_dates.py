"""Remove a quoted transmission date mistakenly presented as an event date."""

from __future__ import annotations

import calendar
import re
from datetime import date

# Only the initial quoted header: optional quoted subject, full ISO stamp, sender.
# Require line breaks (do not interpret appointment schedules as headers).
HEADER = re.compile(
    r"(?im)^-{2,}[ \t]*(?:quoted|forwarded|original) message[ \t]*-{2,}[ \t]*\r?\n"
    r"(?:[ \t]*\r?\n)*(?:[^\r\n]{1,240}\r?\n(?:[ \t]*\r?\n)*)?"
    r"(?P<stamp>(?P<day>\d{4}-\d{2}-\d{2})[ T]\d{2}:\d{2}(?::\d{2})?)"
    r"[ \t]*\r?\n(?:[ \t]*\r?\n)*[^\r\n<>]{0,110}<[^<>\r\n]+>"
)
MONTHS = '|'.join(calendar.month_name[1:])
EVENT_DAY = re.compile(
    rf" on (\d{{1,2}}) ({MONTHS}) (\d{{4}})(?= at (\d{{1,2}}(?::\d{{2}})?\s*[ap]m)\b)", re.I
)
EVENT = re.compile(r"\b(?:event|interaction|lecture|seminar|talk|workshop|webinar|meeting|orientation|session|ceremony|competition)\b", re.I)
# Deliberately broad: other dates or relative-language evidence make the provenance uncertain.
DATE_CUE = re.compile(
    r"\b(?:today|tonight|tomorrow|yesterday|same day|next day|following day|next week|"
    r"(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?|"
    r"jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|"
    r"sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b|"
    r"\b\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}\b", re.I
)


def remove_quoted_event_date(summary: str, subject: str, body: str, sent_at: str | None) -> str:
    """Apply the evaluated rule to summary prose. Abstain on ambiguous provenance."""
    candidates = list(EVENT_DAY.finditer(summary))
    if len(candidates) != 1:
        return summary
    headers = list(HEADER.finditer(body))
    if not headers:
        return summary

    candidate = candidates[0]
    try:
        month = list(calendar.month_name).index(candidate[2].title())
        day = date(int(candidate[3]), month, int(candidate[1]))
    except ValueError:
        return summary
    if day.isoformat() == (sent_at or "")[:10] or day.isoformat() not in {h["day"] for h in headers}:
        return summary

    prefix = re.split(r"[.!?;]\s+", summary[:candidate.start()])[-1]
    if not EVENT.search(prefix) or re.search(
        r"\b(?:sent|emailed|forwarded|posted|issued|received|register|apply|submit|deadline)\b", prefix, re.I
    ):
        return summary

    # Mask only the transmission timestamps. Quoted subjects and bodies remain evidence.
    evidence = body
    for header in reversed(headers):
        start, end = header.span("stamp")
        evidence = evidence[:start] + " " + evidence[end:]
    evidence = subject + "\n" + evidence
    if DATE_CUE.search(evidence) or any(ch.isalpha() and not ch.isascii() for ch in evidence):
        return summary
    clock = re.escape(candidate[4].strip()).replace(r"\ ", r"\s*")
    if not re.search(r"\b" + clock + r"\b", evidence, re.I):
        return summary
    without_times = re.sub(r"\b\d{1,2}(?::\d{2})?\s*[ap]m\b", "", evidence, flags=re.I)
    if re.search(rf"(?<!\d)0?{day.day}(?:st|nd|rd|th)?(?!\d)", without_times, re.I):
        return summary
    return summary[:candidate.start()] + summary[candidate.end():]
