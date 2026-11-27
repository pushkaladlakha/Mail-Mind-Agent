"""Tests for imap_identity. Run from backend/: python3 -m unittest discover -s tests -v"""

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from imap_identity import (  # noqa: E402
    clean_display_name,
    extract_user_display_name,
    find_display_name,
    name_from_headers,
)

USER = "tt1240909@iitd.ac.in"


class FakeIMAP:
    """Returns imaplib-shaped responses and records every command it receives."""

    def __init__(self, mailboxes, list_lines=None):
        # mailboxes: {name: [raw header bytes, oldest first]}
        self.mailboxes = mailboxes
        self.list_lines = list_lines if list_lines is not None else [
            f'(\\HasNoChildren) "/" "{name}"'.encode() for name in mailboxes
        ]
        self.selected = None
        self.selects = []
        self.fetches = []

    def list(self):
        return "OK", self.list_lines

    def select(self, mailbox, readonly=False):
        name = mailbox.strip('"')
        self.selects.append((mailbox, readonly))
        if name not in self.mailboxes:
            return "NO", [b"Mailbox does not exist"]
        self.selected = name
        return "OK", [str(len(self.mailboxes[name])).encode()]

    def fetch(self, message_set, spec):
        self.fetches.append((message_set, spec))
        start, end = (int(x) for x in message_set.split(":"))
        items = []
        for seq in range(start, end + 1):
            raw = self.mailboxes[self.selected][seq - 1]
            items.append((f"{seq} (BODY[HEADER.FIELDS] {{{len(raw)}}}".encode(), raw))
            items.append(b")")
        return "OK", items


class DisplayNameTests(unittest.TestCase):
    def assert_read_only(self, conn):
        self.assertTrue(conn.selects, "expected at least one SELECT")
        for mailbox, readonly in conn.selects:
            self.assertTrue(readonly, f"{mailbox} was selected read-write")
        for _, spec in conn.fetches:
            self.assertIn("BODY.PEEK", spec, "FETCH without PEEK would mark mail as read")

    def test_quoted_mime_encoded_utf8_name_from_sent(self):
        # "Pushkal Ādlakha" as a quoted, Base64 UTF-8 encoded-word.
        encoded = '"=?UTF-8?B?UHVzaGthbCDEgGRsYWtoYQ==?="'
        conn = FakeIMAP(
            {
                "INBOX": [b"To: someone@iitd.ac.in\r\n\r\n"],
                "Sent Items": [f"From: {encoded} <{USER}>\r\n\r\n".encode()],
            },
            list_lines=[
                b'(\\HasNoChildren) "/" "INBOX"',
                b'(\\HasNoChildren \\Sent) "/" "Sent Items"',
            ],
        )
        self.assertEqual(extract_user_display_name(conn, USER), "Pushkal Ādlakha")
        self.assertIn(('"Sent Items"', True), conn.selects, "mailbox names with spaces must be quoted")
        self.assert_read_only(conn)

    def test_sent_found_by_name_when_no_special_use_flag(self):
        conn = FakeIMAP({"INBOX": [], "INBOX.Sent": [f"From: Meera Rao <{USER}>\r\n\r\n".encode()]})
        self.assertEqual(extract_user_display_name(conn, USER), "Meera Rao")

    def test_latest_sent_message_wins(self):
        conn = FakeIMAP(
            {
                "Sent": [
                    f"From: Old Name <{USER}>\r\n\r\n".encode(),
                    f"From: New Name <{USER}>\r\n\r\n".encode(),
                ]
            }
        )
        self.assertEqual(extract_user_display_name(conn, USER), "New Name")

    def test_falls_back_to_inbox_to_header(self):
        conn = FakeIMAP(
            {
                "Sent": [],  # empty Sent folder
                "INBOX": [
                    f"To: Students <students@iitd.ac.in>, PUSHKAL ADLAKHA <{USER}>\r\n\r\n".encode(),
                    b"To: someone-else@iitd.ac.in\r\n\r\n",
                ],
            }
        )
        # ALL CAPS is normalised to title case.
        self.assertEqual(extract_user_display_name(conn, USER), "Pushkal Adlakha")
        self.assert_read_only(conn)

    def test_inbox_cc_header_on_department_subdomain(self):
        conn = FakeIMAP(
            {"INBOX": [b"To: list@iitd.ac.in\r\nCc: Ria Sen <tt1240909@textile.iitd.ac.in>\r\n\r\n"]}
        )
        self.assertEqual(find_display_name(conn, USER), "Ria Sen")

    def test_falls_back_to_prefix_when_no_name_exists(self):
        conn = FakeIMAP(
            {
                "Sent": [f"From: {USER}\r\n\r\n".encode(), f"From: Tt1240909 <{USER}>\r\n\r\n".encode()],
                "INBOX": [f"To: {USER}\r\n\r\n".encode()],
            }
        )
        self.assertIsNone(find_display_name(conn, USER))
        self.assertEqual(extract_user_display_name(conn, USER), "tt1240909")
        self.assert_read_only(conn)

    def test_empty_mailboxes_never_issue_invalid_ranges(self):
        conn = FakeIMAP({"Sent": [], "INBOX": []})
        self.assertEqual(extract_user_display_name(conn, USER), "tt1240909")
        self.assertEqual(conn.fetches, [], "1:0 is not a valid IMAP range")

    def test_server_errors_fall_back_instead_of_raising(self):
        class Broken:
            def list(self):
                raise OSError("connection reset")

            def select(self, *_args, **_kwargs):
                raise OSError("connection reset")

        self.assertEqual(extract_user_display_name(Broken(), USER), "tt1240909")

    def test_other_peoples_names_are_ignored(self):
        self.assertIsNone(name_from_headers(["Dr. Meera Sharma <meera@cse.iitd.ac.in>"], USER))

    def test_clean_display_name(self):
        self.assertEqual(clean_display_name("  'Ana   María'  ", USER), "Ana María")
        self.assertIsNone(clean_display_name("TT1240909", USER))
        self.assertIsNone(clean_display_name("", USER))
        self.assertIsNone(clean_display_name(USER, USER))


if __name__ == "__main__":
    unittest.main()
