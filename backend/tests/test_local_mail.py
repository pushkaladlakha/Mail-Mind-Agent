"""IITD webmail, queue persistence and API boundary tests using fictional messages."""

import importlib.util
import os
import tempfile
import time
import unittest
from pathlib import Path
from unittest.mock import patch

for dependency in ("fastapi", "tokenizers"):
    if not importlib.util.find_spec(dependency):
        raise unittest.SkipTest("Install the local and model requirements to test desktop mode.")

from fastapi.testclient import TestClient
from llm_client import EmailInsight, LLMError
from local_api import create_app
from local_gemma import strict_insight
from local_store import LocalStore

class FixtureModel:
    fingerprint = "fixture"
    status = "ready"

    def __init__(self):
        self.requests = []

    def readiness(self):
        return self.status

    def summarize(self, mail, length):
        self.requests.append((mail["id"], length))
        return EmailInsight(f"Summary variant {length}.", "Academic", "2026-11-30", True, "fixture", 2)


class LocalStoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name)
        self.store = LocalStore(self.path / "mailmind.sqlite3")
        self.account = "account-a"
        self.store.connect(self.account, "one@example.test")

    def test_repeat_sync_and_account_isolation(self):
        with TestClient(create_app(self.path, "secret", None), base_url="http://127.0.0.1:8765",
                        headers={"Authorization": "Bearer secret"}) as client:
            login = {"email": "admin@fixture.test", "password": "admin123"}
            self.assertTrue(client.post("/imap/login", json=login).json()["success"])
            accounts = client.get("/accounts").json()["accounts"]
            uid = next(a["id"] for a in accounts if a["email"] == login["email"])
            sync = {"password": login["password"], "mode": "since_last"}
            self.assertEqual(client.post(f"/accounts/{uid}/sync", json=sync).json(), {"count": 2})
            self.assertEqual(client.post(f"/accounts/{uid}/sync", json=sync).json(), {"count": 0})
            self.assertEqual(self.store.last_uid(uid), 1002)
            self.assertEqual(self.store.known_ids(self.account), set())
            self.assertEqual(client.post("/oauth/start").status_code, 404)

    def test_pending_work_and_canonical_triage_survive_restart(self):
        mail = dict(id="a", thread="a", sent_at=None, received_at="2026-11-28",
                    sender="Student", address="student@example.test", subject="Registration",
                    body="Visit on Monday.", unread=True,
                    stage1={"category": "important", "ml_prediction": "important",
                            "ml_confidence": 0.9, "ml_model_loaded": True, "trace": {}})
        self.store.commit_sync(self.account, [mail], 2, "fixture", last_uid=1)
        self.store.claim("fixture")
        reopened = LocalStore(self.path / "mailmind.sqlite3")
        first = reopened.claim("fixture")
        fake = FixtureModel()
        reopened.finish(first, "fixture", "ready", insight=fake.summarize(first, 2))
        before = reopened.mailbox(self.account, "fixture")[0][0]
        reopened.request_summary(self.account, first["id"], 1, "fixture")
        short = reopened.claim("fixture")
        self.assertEqual(short["length"], 1)
        reopened.finish(short, "fixture", "ready",
                        insight=EmailInsight("Short.", "Other", None, False, "fixture", 1))
        after = reopened.mailbox(self.account, "fixture")[0][0]
        for key in ("category", "kind", "priorityScore", "actionRequired", "extractedDates"):
            self.assertEqual(before[key], after[key])
        self.assertEqual(after["summariesByLength"], {"2": "Summary variant 2.", "1": "Short."})

    def test_local_api_ready_unavailable_and_authenticated(self):
        store = self.store
        model = FixtureModel()
        model.status = "unavailable"
        with patch.dict(os.environ, {"LLM_BASE_URL": "https://unused.example.test"}):
            app = create_app(self.path, "secret", model)
        with TestClient(app, base_url="http://127.0.0.1:8765") as client:
            self.assertEqual(client.get("/accounts").status_code, 403)
            client.headers["authorization"] = "Bearer secret"
            client.post("/imap/login", json={"email": "admin@fixture.test", "password": "admin123"}).raise_for_status()
            account = next(a["id"] for a in store.accounts() if a["email"] == "admin@fixture.test")
            base = f"/accounts/{account}"
            self.assertEqual(client.post(base + "/sync", json={"mode": "since_last", "password": "admin123"}).json(), {"count": 2})
            self.assertEqual(client.post(base + "/sync", json={"mode": "since_last", "password": "admin123"}).json(), {"count": 0})
            state = client.get(base + "/mail").json()
            self.assertEqual(state["model"], "unavailable")
            self.assertEqual(state["emails"][0]["summaryStates"]["2"]["state"], "queued")
            client.post(base + "/summary", json={"id": state["emails"][0]["id"], "length": 3}).raise_for_status()
            model.status = "ready"
            for _ in range(75):
                if client.get(base + "/mail").json()["emails"][0]["summariesByLength"].get("3"):
                    break
                time.sleep(0.04)
            else:
                self.fail("The requested summary was never generated.")
            self.assertEqual(model.requests[0], (state["emails"][0]["id"], 3))
            self.assertEqual(store.known_ids(account), {"live-1001", "live-1002"})

    def test_strict_json(self):
        good = '{"summary":"One sentence.","category":"Academic","deadline":null,"action_required":true}'
        self.assertEqual(strict_insight(good)["summary"], "One sentence.")
        for invalid in (good.replace("true", '"true"'), good.replace('null', '"yesterday"'),
                        good[:-1] + ', "extra":1}', '{}'):
            with self.assertRaises(LLMError):
                strict_insight(invalid)
