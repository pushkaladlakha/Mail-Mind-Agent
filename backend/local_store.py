"""SQLite mailbox storage. Every mailbox operation is scoped to an account."""

import json
import sqlite3
from contextlib import closing, contextmanager

from summary_dates import remove_quoted_event_date
from triage_pipeline import fallback_result, insight_result

SCHEMA = """
CREATE TABLE accounts (
  id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, connected INTEGER NOT NULL,
  last_uid INTEGER NOT NULL DEFAULT 0, preferences TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE messages (
  account TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  id TEXT NOT NULL, thread TEXT NOT NULL, sent_at TEXT, received_at TEXT NOT NULL,
  sender TEXT NOT NULL, address TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
  unread INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0, category_override TEXT,
  stage1 TEXT NOT NULL, triage TEXT,
  PRIMARY KEY (account, id)
);
CREATE TABLE variants (
  account TEXT NOT NULL, id TEXT NOT NULL, length INTEGER NOT NULL,
  fingerprint TEXT NOT NULL, state TEXT NOT NULL, summary TEXT, error TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (account, id, length, fingerprint),
  FOREIGN KEY (account, id) REFERENCES messages(account, id) ON DELETE CASCADE
);
CREATE INDEX message_date ON messages(account, received_at DESC);
CREATE INDEX pending_jobs ON variants(state, priority DESC);
PRAGMA user_version=2;
"""


class LocalStore:
    def __init__(self, path):
        self.path = path
        path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        path.touch(mode=0o600, exist_ok=True)
        with self.tx() as db:
            db.execute("PRAGMA journal_mode=WAL")
            version, = db.execute("PRAGMA user_version").fetchone()
            if not version:
                db.executescript("BEGIN IMMEDIATE; " + SCHEMA)
            elif version == 1:
                # Preserve the retired Gmail store separately. IMAP UIDs belong to a different mailbox.
                db.executescript("""BEGIN IMMEDIATE;
                    ALTER TABLE variants RENAME TO legacy_gmail_variants;
                    ALTER TABLE messages RENAME TO legacy_gmail_messages;
                    ALTER TABLE accounts RENAME TO legacy_gmail_accounts;
                    DROP INDEX message_date;
                    DROP INDEX pending_jobs;
                """ + SCHEMA)
            elif version != 2:
                raise RuntimeError("Unsupported local mailbox database version.")
            db.execute("UPDATE variants SET state='queued' WHERE state='generating'")

    @contextmanager
    def tx(self):
        with closing(sqlite3.connect(self.path, timeout=10)) as db, db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA foreign_keys=ON")
            yield db

    def accounts(self):
        with self.tx() as db:
            return [dict(r) for r in db.execute("SELECT id, email, connected FROM accounts ORDER BY email")]

    def connect(self, account, email):
        with self.tx() as db:
            db.execute("""INSERT INTO accounts(id,email,connected) VALUES(?,?,1)
                          ON CONFLICT(id) DO UPDATE SET connected=1,email=excluded.email""",
                       (account, email))

    def email(self, account):
        with self.tx() as db:
            row = db.execute("SELECT email FROM accounts WHERE id=?", (account,)).fetchone()
            return row[0] if row else None

    def last_uid(self, account):
        with self.tx() as db:
            row = db.execute("SELECT last_uid FROM accounts WHERE id=?", (account,)).fetchone()
            return row[0] if row else 0

    def known_ids(self, account):
        with self.tx() as db:
            return {r[0] for r in db.execute("SELECT id FROM messages WHERE account=?", (account,))}

    def commit_sync(self, account, messages, length, fingerprint, *, last_uid):
        with self.tx() as db:
            for item in messages:
                inserted = db.execute(
                    """INSERT INTO messages(account,id,thread,sent_at,received_at,sender,
                       address,subject,body,unread,stage1) VALUES(?,?,?,?,?,?,?,?,?,?,?)
                       ON CONFLICT(account,id) DO NOTHING""",
                    (account, item["id"], item["thread"], item["sent_at"], item["received_at"],
                     item["sender"], item["address"], item["subject"], item["body"], item["unread"],
                     json.dumps(item["stage1"])),
                ).rowcount
                if inserted:
                    self._queue(db, account, item["id"], length, fingerprint)
            db.execute("UPDATE accounts SET last_uid=MAX(last_uid,?) WHERE id=?", (last_uid, account))

    @staticmethod
    def _queue(db, account, message, length, fingerprint, priority=0, retry=False):
        db.execute(
            """INSERT INTO variants(account,id,length,fingerprint,state,priority)
               VALUES (?,?,?,?,'queued',?)
               ON CONFLICT(account,id,length,fingerprint) DO UPDATE SET
                   priority=MAX(excluded.priority,priority),
                   state=CASE WHEN ? AND state='unavailable' THEN 'queued' ELSE state END""",
            (account, message, length, fingerprint, priority, retry),
        )

    def request_summary(self, account, message, length, fingerprint, retry=False):
        with self.tx() as db:
            if db.execute("SELECT 1 FROM messages WHERE account=? AND id=?", (account, message)).fetchone():
                self._queue(db, account, message, length, fingerprint, priority=1, retry=retry)

    def claim(self, fingerprint):
        with self.tx() as db:
            db.execute("BEGIN IMMEDIATE")
            job = db.execute(
                """SELECT m.*, v.length FROM variants v JOIN messages m USING(account,id)
                   WHERE v.state='queued' AND v.fingerprint=?
                   ORDER BY v.priority DESC, m.received_at DESC LIMIT 1""", (fingerprint,)
            ).fetchone()
            if job:
                db.execute("""UPDATE variants SET state='generating' WHERE account=? AND id=?
                              AND length=? AND fingerprint=?""",
                           (job["account"], job["id"], job["length"], fingerprint))
            return job

    def finish(self, job, fingerprint, state, *, insight=None, error=None):
        with self.tx() as db:
            updated = db.execute(
                """UPDATE variants SET state=?,summary=?,error=? WHERE account=? AND id=?
                   AND length=? AND fingerprint=? AND state='generating'""",
                (state, insight.summary if insight else None, error,
                 job["account"], job["id"], job["length"], fingerprint),
            ).rowcount
            if updated and insight:
                canonical = insight_result(job["id"], job["subject"], json.loads(job["stage1"]), insight)
                canonical["summaryLength"] = job["length"]
                db.execute("UPDATE messages SET triage=? WHERE account=? AND id=? AND triage IS NULL",
                           (json.dumps(canonical), job["account"], job["id"]))

    def mailbox(self, account, fingerprint):
        with self.tx() as db:
            db.execute("BEGIN")
            prefs = db.execute("SELECT preferences FROM accounts WHERE id=?", (account,)).fetchone()
            if not prefs:
                return [], {}
            variants = {}
            for row in db.execute("SELECT * FROM variants WHERE account=? AND fingerprint=?", (account, fingerprint)):
                variants.setdefault(row["id"], {})[str(row["length"])] = row
            emails = [to_email(row, variants.get(row["id"], {})) for row in db.execute(
                "SELECT * FROM messages WHERE account=? ORDER BY received_at DESC", (account,))]
            return emails, json.loads(prefs[0])

    def mutate(self, account, action, message, value):
        with self.tx() as db:
            if action == "read":
                db.execute("UPDATE messages SET unread=? WHERE account=? AND id=?", (value, account, message))
            elif action == "category":
                db.execute("UPDATE messages SET category_override=? WHERE account=? AND id=?", (value, account, message))
            elif action == "archive":
                db.execute("UPDATE messages SET archived=1 WHERE account=? AND id=?", (account, message))
            elif action in ("archive-all", "recover-all"):
                db.execute("UPDATE messages SET archived=? WHERE account=?", (action == "archive-all", account))
            elif action == "reset":
                db.execute("DELETE FROM messages WHERE account=?", (account,))
                db.execute("UPDATE accounts SET last_uid=0 WHERE id=?", (account,))
            elif action == "preferences":
                prefs = db.execute("SELECT preferences FROM accounts WHERE id=?", (account,)).fetchone()
                if prefs:
                    merged = {**json.loads(prefs[0]), **value}
                    db.execute("UPDATE accounts SET preferences=? WHERE id=?", (json.dumps(merged), account))


def to_email(row, variants):
    # Apply the same rule to summaries cached by earlier versions, without regenerating them.
    def display_summary(summary):
        return remove_quoted_event_date(summary, row["subject"], row["body"], row["sent_at"]) if summary else summary

    triage = json.loads(row["triage"]) if row["triage"] else fallback_result(
        row["id"], row["body"], json.loads(row["stage1"]), "Local summary pending",
    )
    return {
        "id": row["id"], "sender": row["sender"], "senderEmail": row["address"],
        "receivedAt": row["received_at"], "subject": row["subject"], "bodySnippet": row["body"],
        "unread": bool(row["unread"]), "deleted": bool(row["archived"]),
        "category": row["category_override"] or triage["category"], "kind": triage["kind"],
        "priorityScore": triage["priorityScore"], "tags": triage["tags"],
        "mlConfidence": triage["ml_confidence"], "mlPrediction": triage["ml_prediction"],
        "mlModelLoaded": triage["ml_model_loaded"], "trace": triage["trace"],
        "actionRequired": triage.get("action_required"),
        "summary": display_summary(triage["summary"]) if row["triage"] else "",
        "summaryLength": triage.get("summaryLength"),
        "summariesByLength": {n: display_summary(r["summary"]) for n, r in variants.items() if r["state"] == "ready"},
        "summaryStates": {n: {"state": r["state"], "error": r["error"]} for n, r in variants.items()},
        "extractedDates": [
            {"date": entry["date"] + "T23:59:00", "label": entry["label"], "allDay": True}
            for entry in triage["extracted_dates"]
        ],
    }
