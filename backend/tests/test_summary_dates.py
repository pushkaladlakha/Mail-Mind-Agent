"""Regression cases for the quoted-header date rule. All mail is fictional."""

import unittest

from summary_dates import remove_quoted_event_date


QUOTE = (
    "--- Quoted message ---\nCampus invitation\n\n2026-11-03 22:06\n\n"
    "Office <events@example.test>\n\nTime: 3:30 PM\nVenue: Seminar Hall"
)
SUMMARY = "The interaction is on 3 November 2026 at 3:30 PM in the Seminar Hall, with NSS hours for volunteers."
EXPECTED = "The interaction is at 3:30 PM in the Seminar Hall, with NSS hours for volunteers."


class SummaryDateTests(unittest.TestCase):
    def test_only_transmission_date_removed(self):
        self.assertEqual(remove_quoted_event_date(SUMMARY, "Reminder", QUOTE, "2026-11-04"), EXPECTED)

    def test_supported_and_ambiguous_dates_survive_header_collision(self):
        for subject, note, sent_at in [
            ("Reminder for Nov 3", "", None),
            ("Reminder", "Meet on 3 November 2026.", None),
            ("Reminder", "Meet 03/11/2026.", None),
            ("Reminder", "Meet tomorrow.", None),
            ("Reminder", "Meet Tuesday.", None),
            ("Reminder", "Meet on the 3rd.", None),
            ("Reminder", "", "2026-11-03T10:00:00+05:30"),
        ]:
            with self.subTest(subject=subject, note=note, sent_at=sent_at):
                self.assertEqual(remove_quoted_event_date(SUMMARY, subject, QUOTE + "\n" + note, sent_at), SUMMARY)

    def test_quoted_subject_is_also_evidence(self):
        body = QUOTE.replace("Campus invitation", "Campus invitation for November 3")
        self.assertEqual(remove_quoted_event_date(SUMMARY, "Reminder", body, None), SUMMARY)

    def test_unrelated_header_or_missing_time_keeps_summary(self):
        for body in (QUOTE.replace("11-03", "11-02"), QUOTE.replace("3:30 PM", "4 PM"),
                     QUOTE.replace("--- Quoted message ---", "Agenda")):
            with self.subTest(body=body):
                self.assertEqual(remove_quoted_event_date(SUMMARY, "Reminder", body, None), SUMMARY)
