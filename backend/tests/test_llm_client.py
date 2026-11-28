"""Tests for llm_client. Run from backend/: python3 -m unittest discover -s tests -v

No network: requests go to an httpx.MockTransport.
"""

import json
import os
import sys
import unittest
from datetime import date

import httpx

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from llm_client import (  # noqa: E402
    CATEGORIES,
    EMAIL_INSIGHT_SCHEMA,
    MAX_BODY_CHARS,
    SYSTEM_PROMPT,
    CustomLLMClient,
    LLMConfig,
    LLMError,
    LLMNotConfiguredError,
    chat_completions_url,
    parse_insight,
)

GOOD_ANSWER = {
    "summary": "Submit the CS301 project report on the course portal.",
    "category": "Deadline",
    "deadline": "2026-11-28",
    "action_required": True,
}


def completion(content, finish_reason="stop", usage=None, model="mailmind-gemma3-4b"):
    body = {
        "id": "cmpl-1",
        "object": "chat.completion",
        "model": model,
        "choices": [{
            "index": 0,
            "message": {"role": "assistant", "content": content if isinstance(content, str) else json.dumps(content)},
            "finish_reason": finish_reason,
        }],
    }
    if usage is not None:
        body["usage"] = usage
    return body


class Recorder:
    """MockTransport handler that replays queued responses and records requests."""

    def __init__(self, *responses):
        self.responses = list(responses)
        self.requests = []

    def __call__(self, request):
        self.requests.append(request)
        nxt = self.responses.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        status, body = nxt
        if isinstance(body, (dict, list)):
            return httpx.Response(status, json=body)
        return httpx.Response(status, text=body)


def make_client(recorder, base_url="http://llm.test/v1", **config):
    return CustomLLMClient(
        LLMConfig(base_url=base_url, **config),
        transport=httpx.MockTransport(recorder),
        retry_delay=0,
    )


def summarize(client, **overrides):
    args = dict(
        subject="Final project submission guidelines",
        sender="Dr. Meera Sharma",
        body="Please submit your report by Friday 11:59 PM.",
        received_on=date(2026, 11, 26),
    )
    args.update(overrides)
    return client.summarize_email(**args)


class ConfigTests(unittest.TestCase):
    def test_defaults(self):
        config = LLMConfig.from_env({"LLM_BASE_URL": "http://localhost:8000/v1"})
        self.assertEqual(config.model, "mailmind-gemma3-4b")
        self.assertEqual(config.api_key, "not-needed")
        self.assertEqual(config.timeout_seconds, 30.0)

    def test_reads_every_variable(self):
        config = LLMConfig.from_env({
            "LLM_BASE_URL": " https://x.modal.run ",
            "LLM_MODEL": "gemma-ft",
            "LLM_API_KEY": "secret-token",
            "LLM_TIMEOUT_SECONDS": "12.5",
        })
        self.assertEqual(
            (config.base_url, config.model, config.api_key, config.timeout_seconds),
            ("https://x.modal.run", "gemma-ft", "secret-token", 12.5),
        )
        self.assertNotIn("secret-token", repr(config))

    def test_missing_or_malformed_base_url(self):
        with self.assertRaises(LLMNotConfiguredError):
            LLMConfig.from_env({})
        with self.assertRaises(LLMNotConfiguredError):
            LLMConfig.from_env({"LLM_BASE_URL": "localhost:8000"})

    def test_bad_timeout_falls_back_to_default(self):
        for raw in ("soon", "0", "-5", "nan", "inf"):
            with self.subTest(raw=raw), self.assertLogs("llm_client", "WARNING"):
                config = LLMConfig.from_env({"LLM_BASE_URL": "http://h", "LLM_TIMEOUT_SECONDS": raw})
                self.assertEqual(config.timeout_seconds, 30.0)


class UrlTests(unittest.TestCase):
    def test_base_url_with_or_without_v1(self):
        expected = "http://localhost:8000/v1/chat/completions"
        for base in (
            "http://localhost:8000",
            "http://localhost:8000/",
            "http://localhost:8000/v1",
            "http://localhost:8000/v1/",
            "http://localhost:8000/v1/chat/completions",
        ):
            with self.subTest(base=base):
                self.assertEqual(chat_completions_url(base), expected)

    def test_modal_style_url(self):
        self.assertEqual(
            chat_completions_url("https://ws--mailmind-serve.modal.run"),
            "https://ws--mailmind-serve.modal.run/v1/chat/completions",
        )


class RequestTests(unittest.TestCase):
    def test_request_shape(self):
        rec = Recorder((200, completion(GOOD_ANSWER)))
        summarize(make_client(rec, base_url="http://llm.test", model="gemma-ft", api_key="tok"))

        (request,) = rec.requests
        self.assertEqual(request.method, "POST")
        self.assertEqual(str(request.url), "http://llm.test/v1/chat/completions")
        self.assertEqual(request.headers["authorization"], "Bearer tok")
        body = json.loads(request.content)
        self.assertEqual(body["model"], "gemma-ft")
        self.assertEqual(body["temperature"], 0.1)
        self.assertEqual(body["response_format"]["type"], "json_schema")
        self.assertEqual(body["response_format"]["json_schema"]["schema"], EMAIL_INSIGHT_SCHEMA)
        self.assertEqual([m["role"] for m in body["messages"]], ["system", "user"])
        self.assertEqual(body["messages"][0]["content"], SYSTEM_PROMPT)
        user = body["messages"][1]["content"]
        self.assertTrue(user.startswith("Received: Thursday, 2026-11-26\nFrom: Dr. Meera Sharma\n"))
        self.assertIn("Subject: Final project submission guidelines", user)
        self.assertIn("by Friday 11:59 PM", user)

    def test_summary_lengths_only_change_summary_instruction_and_output_budget(self):
        expected = ("Write one sentence", "Write one or two concise sentences", "Use up to four concise sentences")
        requests = []
        for length, instruction in enumerate(expected, 1):
            rec = Recorder((200, completion(GOOD_ANSWER)))
            summarize(make_client(rec), summary_length=length)
            payload = json.loads(rec.requests[0].content)
            prompt = payload["messages"][0]["content"]
            self.assertIn(instruction, prompt)
            self.assertTrue(all(other not in prompt for other in expected if other != instruction))
            self.assertNotIn("sentences", str(payload["response_format"]))
            self.assertIn("Translate Hindi", prompt)
            requests.append(payload)
        self.assertGreater(requests[2]["max_tokens"], requests[1]["max_tokens"])
        for request in requests[1:]:
            self.assertEqual(request["response_format"], requests[0]["response_format"])
            self.assertEqual(request["messages"][1], requests[0]["messages"][1])
            self.assertEqual(request["messages"][0]["content"].split('- "category":')[1],
                             requests[0]["messages"][0]["content"].split('- "category":')[1])

    def test_schema_matches_the_contract(self):
        props = EMAIL_INSIGHT_SCHEMA["properties"]
        self.assertEqual(set(props), {"summary", "category", "deadline", "action_required"})
        self.assertEqual(set(EMAIL_INSIGHT_SCHEMA["required"]), set(props))
        self.assertFalse(EMAIL_INSIGHT_SCHEMA["additionalProperties"])
        self.assertEqual(props["category"]["enum"], ["Academic", "Admin", "Deadline", "Event", "Other"])
        self.assertEqual(props["action_required"], {"type": "boolean"})
        self.assertIn({"type": "null"}, props["deadline"]["anyOf"])

    def test_default_api_key_is_sent(self):
        rec = Recorder((200, completion(GOOD_ANSWER)))
        summarize(make_client(rec))
        self.assertEqual(rec.requests[0].headers["authorization"], "Bearer not-needed")

    def test_long_body_is_truncated(self):
        rec = Recorder((200, completion(GOOD_ANSWER)))
        summarize(make_client(rec), body="x" * (MAX_BODY_CHARS + 500))
        user = json.loads(rec.requests[0].content)["messages"][1]["content"]
        self.assertIn("x" * MAX_BODY_CHARS + "\n[truncated]", user)
        self.assertNotIn("x" * (MAX_BODY_CHARS + 1), user)

    def test_attachment_notes_are_appended(self):
        rec = Recorder((200, completion(GOOD_ANSWER)))
        summarize(make_client(rec), notes="Attachment 1:\n  Filename : seating.pdf")
        user = json.loads(rec.requests[0].content)["messages"][1]["content"]
        self.assertTrue(user.endswith("Attachments:\nAttachment 1:\n  Filename : seating.pdf"))


class ResponseTests(unittest.TestCase):
    def test_parses_a_valid_answer(self):
        rec = Recorder((200, completion(GOOD_ANSWER, usage={"prompt_tokens": 300, "completion_tokens": 48})))
        insight = summarize(make_client(rec))
        self.assertEqual(insight.summary, GOOD_ANSWER["summary"])
        self.assertEqual(insight.category, "Deadline")
        self.assertEqual(insight.deadline, "2026-11-28")
        self.assertIs(insight.action_required, True)
        self.assertEqual(insight.model, "mailmind-gemma3-4b")
        self.assertEqual(insight.completion_tokens, 48)
        self.assertGreater(insight.tokens_per_second, 0)

    def test_no_usage_means_no_throughput(self):
        rec = Recorder((200, completion(GOOD_ANSWER)))
        self.assertIsNone(summarize(make_client(rec)).tokens_per_second)

    def test_lenient_on_case_fences_and_whitespace(self):
        content = '```json\n{"summary": "  Hostel  water off\\n on Sunday. ", "category": "admin", ' \
                  '"deadline": null, "action_required": "false"}\n```'
        fields = parse_insight(content)
        self.assertEqual(fields, {
            "summary": "Hostel water off on Sunday.",
            "category": "Admin",
            "deadline": None,
            "action_required": False,
        })

    def test_invalid_deadline_becomes_none(self):
        for bad in ("2026-02-30", "next Friday", "28/11/2026", 20261128):
            with self.subTest(bad=bad), self.assertLogs("llm_client", "WARNING"):
                answer = dict(GOOD_ANSWER, deadline=bad)
                self.assertIsNone(parse_insight(json.dumps(answer))["deadline"])

    def test_null_like_deadline_is_none(self):
        for empty in (None, "null", ""):
            with self.subTest(empty=empty):
                self.assertIsNone(parse_insight(json.dumps(dict(GOOD_ANSWER, deadline=empty)))["deadline"])

    def test_missing_deadline_key_is_none(self):
        answer = {k: v for k, v in GOOD_ANSWER.items() if k != "deadline"}
        self.assertIsNone(parse_insight(json.dumps(answer))["deadline"])

    def test_rejects_answers_that_break_the_schema(self):
        cases = {
            "not json": "Here is the summary: ...",
            "array": "[]",
            "no summary": json.dumps(dict(GOOD_ANSWER, summary="   ")),
            "unknown category": json.dumps(dict(GOOD_ANSWER, category="Spam")),
            "non-boolean action": json.dumps(dict(GOOD_ANSWER, action_required="maybe")),
        }
        for label, content in cases.items():
            with self.subTest(label), self.assertRaises(LLMError):
                parse_insight(content)

    def test_truncated_reply_is_an_error(self):
        rec = Recorder((200, completion('{"summary": "Submit the', finish_reason="length")))
        with self.assertRaisesRegex(LLMError, "max_tokens"):
            summarize(make_client(rec))

    def test_reply_without_choices_is_an_error(self):
        rec = Recorder((200, {"object": "error"}))
        with self.assertRaises(LLMError):
            summarize(make_client(rec))

    def test_categories_constant(self):
        self.assertEqual(CATEGORIES, ("Academic", "Admin", "Deadline", "Event", "Other"))


class RetryTests(unittest.TestCase):
    def test_retries_once_on_503(self):
        rec = Recorder((503, "warming up"), (200, completion(GOOD_ANSWER)))
        with self.assertLogs("llm_client", "WARNING"):
            self.assertEqual(summarize(make_client(rec)).category, "Deadline")
        self.assertEqual(len(rec.requests), 2)

    def test_retries_once_on_connection_error_then_gives_up(self):
        rec = Recorder(httpx.ConnectError("refused"), httpx.ConnectError("refused"))
        with self.assertLogs("llm_client", "WARNING"), self.assertRaisesRegex(LLMError, "Could not reach"):
            summarize(make_client(rec))
        self.assertEqual(len(rec.requests), 2)

    def test_never_retries_a_timeout(self):
        rec = Recorder(httpx.ReadTimeout("slow"))
        with self.assertRaisesRegex(LLMError, "no reply within 30s"):
            summarize(make_client(rec))
        self.assertEqual(len(rec.requests), 1)

    def test_no_retry_on_client_errors(self):
        rec = Recorder((400, {"error": "bad request"}))
        with self.assertLogs("llm_client", "ERROR"), self.assertRaisesRegex(LLMError, "HTTP 400"):
            summarize(make_client(rec))
        self.assertEqual(len(rec.requests), 1)

    def test_second_failure_is_reported(self):
        rec = Recorder((502, "bad gateway"), (502, "bad gateway"))
        with self.assertLogs("llm_client", "WARNING"), self.assertRaisesRegex(LLMError, "HTTP 502"):
            summarize(make_client(rec))
        self.assertEqual(len(rec.requests), 2)


if __name__ == "__main__":
    unittest.main()
