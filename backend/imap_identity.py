"""
Work out the mailbox owner's real display name from their own mail.

Stdlib only, so it can be unit-tested without the FastAPI / ML stack.
Nothing here changes read status: every SELECT is read-only and every
FETCH uses BODY.PEEK.

Order of checks:
  1. Sent folder: the `From` header of the latest 10 messages.
  2. INBOX: the `To` / `Cc` headers of the latest 30 messages.
  3. Nothing found: the email prefix (for example "tt1240909").
"""

from __future__ import annotations

import email
import logging
import re
from email.header import decode_header, make_header
from email.utils import getaddresses
from typing import Iterable, List, Optional, Tuple

logger = logging.getLogger(__name__)

SENT_FALLBACK_NAMES = ("Sent", "INBOX.Sent", "Sent Items", "Sent Messages", "INBOX/Sent")
SENT_LIMIT = 10
INBOX_LIMIT = 30

# `(\HasNoChildren \Sent) "/" "Sent Items"`, or an unquoted name / NIL delimiter.
_LIST_LINE = re.compile(r'^\((?P<flags>[^)]*)\)\s+(?:"(?:[^"\\]|\\.)*"|NIL)\s+(?P<name>.+)$')


def _decode_words(value: str) -> str:
    """Decode MIME encoded-words (=?UTF-8?B?...?=) in a header fragment."""
    try:
        return str(make_header(decode_header(value)))
    except Exception:
        return value


def clean_display_name(raw_name: str, user_email: str) -> Optional[str]:
    """Normalise a candidate name, or return None if it isn't a real name."""
    name = _decode_words(raw_name or "")
    name = re.sub(r"\s+", " ", name).strip().strip("\"'").strip()
    if not name:
        return None
    local_part = user_email.split("@")[0].lower()
    lowered = name.lower()
    # Reject anything that is just the address or the Kerberos ID again.
    if "@" in name or lowered == user_email.lower() or lowered == local_part:
        return None
    if name.isupper():
        name = name.title()
    return name


def _addresses_match(candidate: str, user_email: str) -> bool:
    """Same address, or same local part on the user's domain or one of its subdomains.

    IITD mail can arrive as user@iitd.ac.in or user@<dept>.iitd.ac.in.
    """
    candidate = (candidate or "").strip().lower()
    user_email = user_email.strip().lower()
    if not candidate or "@" not in candidate or "@" not in user_email:
        return False
    if candidate == user_email:
        return True
    c_local, c_domain = candidate.rsplit("@", 1)
    u_local, u_domain = user_email.rsplit("@", 1)
    return c_local == u_local and (c_domain == u_domain or c_domain.endswith("." + u_domain))


def name_from_headers(header_values: Iterable[str], user_email: str) -> Optional[str]:
    """First real display name paired with the user's address in these header values.

    Addresses are split *before* encoded-words are decoded, so a decoded name
    containing commas or quotes can't break the parsing.
    """
    for display, address in getaddresses([v for v in header_values if v]):
        if _addresses_match(address, user_email):
            cleaned = clean_display_name(display, user_email)
            if cleaned:
                return cleaned
    return None


def _list_mailboxes(conn) -> List[Tuple[str, str]]:
    """(flags, name) for each mailbox; literal-encoded names are skipped."""
    try:
        status, data = conn.list()
    except Exception:
        return []
    if status != "OK" or not data:
        return []
    boxes = []
    for line in data:
        if not isinstance(line, (bytes, str)):
            continue  # literal tuple: unusual names we don't need
        text = line.decode("utf-8", "replace") if isinstance(line, bytes) else line
        match = _LIST_LINE.match(text.strip())
        if not match:
            continue
        name = match.group("name").strip()
        if name.startswith('"') and name.endswith('"'):
            name = name[1:-1].replace('\\"', '"')
        boxes.append((match.group("flags"), name))
    return boxes


def find_sent_mailbox(conn) -> Optional[str]:
    boxes = _list_mailboxes(conn)
    for flags, name in boxes:
        if "\\sent" in flags.lower().split():
            return name
    by_lower = {name.lower(): name for _, name in boxes}
    for candidate in SENT_FALLBACK_NAMES:
        if candidate.lower() in by_lower:
            return by_lower[candidate.lower()]
    return None


def _quote(mailbox: str) -> str:
    return '"' + mailbox.replace("\\", "\\\\").replace('"', '\\"') + '"'


def latest_headers(conn, mailbox: str, fields: str, limit: int) -> List[email.message.Message]:
    """Header-only messages for the latest `limit` messages, newest first."""
    status, data = conn.select(_quote(mailbox), readonly=True)
    if status != "OK" or not data or not data[0]:
        return []
    try:
        total = int(data[0])
    except (TypeError, ValueError):
        return []
    if total <= 0:
        return []
    start = max(1, total - limit + 1)
    status, fetched = conn.fetch(f"{start}:{total}", f"(BODY.PEEK[HEADER.FIELDS ({fields})])")
    if status != "OK" or not fetched:
        return []
    messages = [email.message_from_bytes(item[1]) for item in fetched if isinstance(item, tuple)]
    messages.reverse()
    return messages


def find_display_name(imap_conn, user_email: str) -> Optional[str]:
    """The real display name, or None when the mail doesn't reveal one."""
    try:
        sent = find_sent_mailbox(imap_conn)
        if sent:
            for msg in latest_headers(imap_conn, sent, "FROM", SENT_LIMIT):
                name = name_from_headers(msg.get_all("From", []), user_email)
                if name:
                    return name
    except Exception as exc:
        logger.warning("Display name lookup in Sent failed: %s", exc)
    try:
        for msg in latest_headers(imap_conn, "INBOX", "TO CC", INBOX_LIMIT):
            name = name_from_headers(msg.get_all("To", []) + msg.get_all("Cc", []), user_email)
            if name:
                return name
    except Exception as exc:
        logger.warning("Display name lookup in INBOX failed: %s", exc)
    return None


def extract_user_display_name(imap_conn, user_email: str) -> str:
    """Real display name if one can be found, otherwise the email prefix. Never raises."""
    return find_display_name(imap_conn, user_email) or user_email.split("@")[0]
