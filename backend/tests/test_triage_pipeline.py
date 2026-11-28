"""Tests for ai_analyzer, triage_pipeline and the all-day path in calendar_sync.

Run from backend/: python3 -m unittest discover -s tests -v
The model is replaced by FakeClient; Stage 1 is stubbed so no model file is needed.
"""

import os
import sys
import types
import unittest
from datetime import date, datetime, timedelta, timezone
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import ai_analyzer  # noqa: E402
import triage_pipeline  # noqa: E402
from attachment_analyzer import AttachmentInfo, PersonalMatch  # noqa: E402
from llm_client import EmailInsight, LLMError  # noqa: E402

TODAY = date(2026, 11, 26)


def insight(**overrides):
    fields = dict(
        summary="Submit the CS301 report on the portal.",
        category="Deadline",
        deadline="2026-11-28",
        action_required=True,
        model="mailmind-gemma3-4b",
        latency_ms=800.0,
        completion_tokens=40,
    )
    fields.update(overrides)
    return EmailInsight(**fields)


class FakeClient:
    def __init__(self, answer=None, error=None):
        self.answer, self.error, self.calls = answer, error, []

    def summarize_email(self, **kwargs):
        self.calls.append(kwargs)
        if self.error:
            raise self.error
        return self.answer


def stage1(category="important"):
    return {
        "category": category,
        "ml_prediction": "Not Spam" if category == "important" else "Spam",
        "ml_confidence": 93,
        "ml_model_loaded": True,
        "trace": {"regex": "submission", "latency": 4.2},
    }


class SummaryRefreshTests(unittest.TestCase):
    @mock.patch.object(triage_pipeline, "run_stage1", side_effect=AssertionError("reclassified"))
    @mock.patch.object(triage_pipeline, "load_custom_model", side_effect=AssertionError("loaded RF"))
    def test_refresh_returns_only_requested_summary_or_error(self, _load, _classify):
        email = {"id": "notice", "subject": "Registration", "body": "Register Monday.",
                 "summaryOnly": True, "summaryLength": 3}
        client = FakeClient(insight())
        result, = triage_pipeline.triage_batch([email], client)
        self.assertEqual(client.calls[0]["summary_length"], 3)
        self.assertEqual(result, {"id": "notice", "summary": insight().summary, "summaryLength": 3})
        failed, = triage_pipeline.triage_batch([email], FakeClient(error=LLMError("invalid JSON")))
        self.assertEqual(failed, {"id": "notice", "error": "invalid JSON"})


class ReceivedDateTests(unittest.TestCase):
    def test_iso_utc_is_converted_to_ist(self):
        # 20:00 UTC on the 26th is 01:30 IST on the 27th.
        self.assertEqual(ai_analyzer.received_date("2026-11-26T20:00:00.000Z"), date(2026, 11, 27))

    def test_rfc2822_header(self):
        self.assertEqual(ai_analyzer.received_date("Thu, 26 Nov 2026 23:30:00 +0530"), date(2026, 11, 26))

    def test_naive_datetime_and_date(self):
        self.assertEqual(ai_analyzer.received_date(datetime(2026, 11, 26, 23, 59)), date(2026, 11, 26))
        self.assertEqual(ai_analyzer.received_date(date(2026, 1, 2)), date(2026, 1, 2))

    def test_unknown_means_today_in_ist(self):
        today_ist = datetime.now(ai_analyzer.IST).date()
        for value in (None, "", "not a date"):
            with self.subTest(value=value):
                self.assertEqual(ai_analyzer.received_date(value), today_ist)


class AnalyzeEmailTests(unittest.TestCase):
    """The daemon's analysis dict (main.py → calendar_sync.py / db.py)."""

    def email(self):
        return {"uid": "7", "subject": "Re: Seating plan", "sender": "Exam Cell", "body": "See attached.",
                "date": datetime(2026, 11, 26, 9, 0, tzinfo=timezone.utc)}

    def test_maps_the_answer_and_keeps_stage1_importance(self):
        client = FakeClient(insight(category="Academic", action_required=False))
        analysis, model = ai_analyzer.analyze_email(self.email(), "low_priority", client=client)
        self.assertEqual(model, "mailmind-gemma3-4b")
        self.assertIs(analysis["is_important"], False)
        self.assertEqual(analysis["event_title"], "Re: Seating plan")
        self.assertEqual(analysis["event_date"], "2026-11-28")
        self.assertEqual(client.calls[0]["received_on"], date(2026, 11, 26))

    def test_no_deadline_means_no_event(self):
        client = FakeClient(insight(deadline=None))
        analysis, _ = ai_analyzer.analyze_email(self.email(), "important", client=client)
        self.assertIsNone(analysis["event_title"])
        self.assertIsNone(analysis["event_date"])

    def test_attachment_fields_are_rule_based(self):
        match = PersonalMatch(found=True, entry_no_found=True, name_found=False,
                              matched_rows=["2024TT10708 | Block A | Seat 12"], header_row=None,
                              context="Row: 2024TT10708 | Block A | Seat 12", confidence="high")
        info = AttachmentInfo(filename="seating.pdf", content_type="application/pdf", size_bytes=1200,
                              category="seating_arrangement", must_check=True, extracted_text="...",
                              snippet="", personal_match=match, data=b"")
        client = FakeClient(insight())
        analysis, _ = ai_analyzer.analyze_email(self.email(), "important", attachment_infos=[info], client=client)
        self.assertTrue(analysis["has_attachment"])
        self.assertTrue(analysis["attachment_must_check"])
        self.assertTrue(analysis["student_entry_found"])
        self.assertIn("seating.pdf", analysis["student_entry_detail"])
        self.assertIn("seating.pdf", client.calls[0]["notes"])

    def test_model_failure_propagates(self):
        with self.assertRaises(LLMError):
            ai_analyzer.analyze_email(self.email(), "important", client=FakeClient(error=LLMError("down")))


class MappingTests(unittest.TestCase):
    def result(self, answer, category="important", subject="Final project submission"):
        return triage_pipeline.insight_result("live-1", subject, stage1(category), answer, today=TODAY)

    def test_important_deadline_due_soon(self):
        r = self.result(insight(), subject="Fwd: RE:  Final project   submission")
        self.assertEqual(r["category"], "important")
        self.assertEqual(r["summary"], "Submit the CS301 report on the portal.")
        self.assertEqual(r["tags"], ["Deadline"])
        self.assertIs(r["action_required"], True)
        self.assertEqual(r["extracted_dates"],
                         [{"date": "2026-11-28", "label": "Final project submission", "location": None}])
        self.assertEqual(r["priorityScore"], 95)  # due in two days: Urgent bucket
        self.assertEqual(r["kind"], "academic")
        self.assertEqual(r["trace"], {"regex": "submission", "latency": 4.2, "throughput": 50.0})
        self.assertEqual(r["model"], "mailmind-gemma3-4b")
        self.assertEqual((r["ml_prediction"], r["ml_confidence"], r["ml_model_loaded"]), ("Not Spam", 93, True))

    def test_priority_scores(self):
        cases = [
            ("important", dict(deadline="2026-12-20"), 90),
            ("important", dict(deadline="2026-11-20"), 90),  # already past
            ("important", dict(deadline=None, action_required=True), 90),
            ("important", dict(deadline=None, action_required=False), 75),
            ("low_priority", dict(deadline="2026-11-27"), 40),
            ("low_priority", dict(deadline=None, action_required=False), 20),
        ]
        for category, fields, expected in cases:
            with self.subTest(category=category, **fields):
                self.assertEqual(self.result(insight(**fields), category)["priorityScore"], expected)

    def test_kinds(self):
        cases = [
            ("important", "Admin", "Hostel fee notice", "admin"),
            ("low_priority", "Admin", "Hostel fee notice", "newsletter"),  # never pulled into the Admin bucket
            ("important", "Event", "Guest lecture", "event"),
            ("low_priority", "Event", "Fest auditions", "event"),
            ("important", "Academic", "Mid-sem schedule", "exam"),
            ("important", "Deadline", "Quiz 2 on Monday", "exam"),
            ("important", "Academic", "Course registration", "academic"),
            ("low_priority", "Academic", "Course newsletter", "academic"),
            ("important", "Other", "Note from your advisor", "academic"),
            ("low_priority", "Other", "50% off pizza", "newsletter"),
        ]
        for category, llm_category, subject, expected in cases:
            with self.subTest(subject=subject, category=category):
                answer = insight(category=llm_category, summary=subject + ".")
                self.assertEqual(self.result(answer, category, subject)["kind"], expected)

    def test_no_deadline_no_dates_no_throughput(self):
        r = self.result(insight(deadline=None, completion_tokens=None))
        self.assertEqual(r["extracted_dates"], [])
        self.assertNotIn("throughput", r["trace"])

    def test_long_subject_label_is_shortened(self):
        r = self.result(insight(), subject="A" * 120)
        self.assertEqual(len(r["extracted_dates"][0]["label"]), 80)
        self.assertTrue(r["extracted_dates"][0]["label"].endswith("…"))


class TriageTests(unittest.TestCase):
    def email(self, i=1, **extra):
        return dict(id=f"live-{i}", subject="Project submission", sender="Prof", body="b" * 300,
                    received_at="2026-11-26T04:00:00.000Z", **extra)

    def test_passes_received_date_to_the_model(self):
        client = FakeClient(insight())
        with mock.patch.object(triage_pipeline, "run_stage1", return_value=stage1()):
            r = triage_pipeline.triage_email(self.email(), client=client)
        self.assertEqual(client.calls[0]["received_on"], date(2026, 11, 26))
        self.assertEqual(client.calls[0]["subject"], "Project submission")
        self.assertEqual(r["tags"], ["Deadline"])

    def test_model_failure_keeps_stage1(self):
        client = FakeClient(error=LLMError("The model server returned HTTP 503."))
        with mock.patch.object(triage_pipeline, "run_stage1", return_value=stage1()), \
                self.assertLogs("triage_pipeline", "WARNING"):
            r = triage_pipeline.triage_email(self.email(), client=client)
        self.assertEqual(r["tags"], ["Summary unavailable"])
        self.assertEqual(r["summary"], "b" * 180 + "...")
        self.assertEqual((r["category"], r["priorityScore"], r["extracted_dates"]), ("important", 75, []))
        self.assertEqual(r["error"], "The model server returned HTTP 503.")
        self.assertNotIn("action_required", r)

    def test_unset_base_url_falls_back(self):
        env = {k: v for k, v in os.environ.items() if not k.startswith("LLM_")}
        with mock.patch.dict(os.environ, env, clear=True), \
                mock.patch.object(triage_pipeline, "run_stage1", return_value=stage1("low_priority")), \
                self.assertLogs("triage_pipeline", "WARNING"):
            r = triage_pipeline.triage_email(self.email())
        self.assertEqual((r["tags"], r["priorityScore"]), (["Summary unavailable"], 25))
        self.assertIn("LLM_BASE_URL", r["error"])

    def test_keyword_stage1_without_a_model_file(self):
        with mock.patch.object(triage_pipeline, "load_custom_model", return_value=None):
            s1 = triage_pipeline.run_stage1("Quiz 2 announcement", "Prof", "Submission due tomorrow")
        self.assertEqual(s1["category"], "important")
        self.assertEqual(s1["ml_prediction"], "Keyword Fallback")
        self.assertFalse(s1["ml_model_loaded"])
        self.assertIn("regex", s1["trace"])

    def test_batch_keeps_order_and_isolates_crashes(self):
        class Flaky(FakeClient):
            def summarize_email(self, **kwargs):
                if kwargs["subject"] == "boom":
                    raise RuntimeError("unexpected")
                return insight(summary=kwargs["subject"] + ".")

        emails = [self.email(1, ), dict(self.email(2), subject="boom"), dict(self.email(3), subject="Third")]
        with mock.patch.object(triage_pipeline, "load_custom_model"), \
                mock.patch.object(triage_pipeline, "run_stage1", return_value=stage1()), \
                self.assertLogs("triage_pipeline", "ERROR"):
            results = triage_pipeline.triage_batch(emails, client=Flaky())
        self.assertEqual([r["id"] for r in results], ["live-1", "live-2", "live-3"])
        self.assertEqual(results[1]["tags"], ["Error"])
        self.assertEqual(results[2]["summary"], "Third.")
        self.assertEqual(triage_pipeline.triage_batch([]), [])


def import_calendar_sync():
    """calendar_sync imports the Google client libraries at module level; stub them."""
    stubs = {
        "google": None, "google.auth": None, "google.auth.transport": None,
        "google.auth.transport.requests": {"Request": object},
        "google.oauth2": None, "google.oauth2.credentials": {"Credentials": object},
        "google_auth_oauthlib": None, "google_auth_oauthlib.flow": {"InstalledAppFlow": object},
        "googleapiclient": None, "googleapiclient.discovery": {"build": None},
        "googleapiclient.errors": {"HttpError": type("HttpError", (Exception,), {})},
        "google.auth.exceptions": {"RefreshError": type("RefreshError", (Exception,), {})},
    }
    modules = {}
    for name, attrs in stubs.items():
        module = types.ModuleType(name)
        for key, value in (attrs or {}).items():
            setattr(module, key, value)
        modules[name] = module
    with mock.patch.dict(sys.modules, modules):
        sys.modules.pop("calendar_sync", None)
        import calendar_sync
    return calendar_sync


class CalendarAllDayTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cal = import_calendar_sync()

    def test_today_counts_for_all_day_deadlines(self):
        today = datetime.now(self.cal._IST).date()
        ok = lambda d: self.cal.should_create_event({"is_important": True, "event_date": d.isoformat()})  # noqa: E731
        self.assertTrue(ok(today))
        self.assertTrue(ok(today + timedelta(days=3)))
        self.assertFalse(ok(today - timedelta(days=1)))
        self.assertFalse(self.cal.should_create_event({"is_important": False, "event_date": today.isoformat()}))

    def test_creates_an_all_day_event(self):
        inserted = {}

        class Events:
            def insert(self, calendarId, body):
                inserted.update(body)
                return types.SimpleNamespace(execute=lambda: {"id": "evt-1"})

        service = types.SimpleNamespace(events=lambda: Events())
        with mock.patch.object(self.cal, "get_calendar_service", return_value=service):
            event_id = self.cal.create_or_update_calendar_event(
                {"event_title": "Final project submission", "event_date": "2026-11-28",
                 "summary": "Submit the report.", "is_reschedule": False},
                "primary", "credentials.json", "token.json",
            )
        self.assertEqual(event_id, "evt-1")
        self.assertEqual(inserted["start"], {"date": "2026-11-28"})
        self.assertEqual(inserted["end"], {"date": "2026-11-29"})
        self.assertEqual(inserted["summary"], "Final project submission")

    def test_timed_events_still_work(self):
        self.assertTrue(self.cal.should_create_event(
            {"is_important": True, "event_date": (datetime.now() + timedelta(days=2)).isoformat(timespec="seconds")}
        ))


if __name__ == "__main__":
    unittest.main()
