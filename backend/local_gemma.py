"""Text-only Gemma inference against the launcher-owned loopback server."""

import hashlib
import json
import re
import time
from datetime import date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx

from summary_dates import remove_quoted_event_date
from llm_client import CATEGORIES, EMAIL_INSIGHT_SCHEMA, SUMMARY_OPTIONS, EmailInsight, LLMError, parse_insight

MODEL_URL = "http://127.0.0.1:8766"
CONTEXT = 2048
IST = ZoneInfo("Asia/Kolkata")
SHORT_SENTENCE = r"^[^.!?\r\n]{1,180}[.!?]$"
SHORT_SCHEMA = {**EMAIL_INSIGHT_SCHEMA, "properties": {
    **EMAIL_INSIGHT_SCHEMA["properties"],
    "summary": {"type": "string", "pattern": SHORT_SENTENCE},
}}
FIELDS = {"summary", "category", "deadline", "action_required"}


class ModelUnavailable(LLMError):
    pass


class LocalGemma:
    def __init__(self, manifest: dict, *, transport=None):
        from tokenizers import Tokenizer

        self.instruction = manifest["instruction"]
        cache_key = json.dumps([manifest["fingerprint"], SUMMARY_OPTIONS, SHORT_SENTENCE, 1])
        self.fingerprint = hashlib.sha256(cache_key.encode()).hexdigest()
        self.adapter = Path(manifest["adapter"]).resolve()
        try:
            self.tokenizer = Tokenizer.from_file(manifest["tokenizer"])
        except Exception as exc:
            raise ValueError("The local model tokenizer could not be loaded.") from exc
        self.bos = self.tokenizer.token_to_id("<bos>")
        if self.bos is None or self.instruction.count("summary (1-2 sentences)") != 1:
            raise ValueError("The model manifest does not match the Mail Mind training prompt.")
        self.http = httpx.Client(
            base_url=MODEL_URL, headers={"Authorization": f'Bearer {manifest["model_key"]}'},
            timeout=httpx.Timeout(120, connect=2), trust_env=False, follow_redirects=False,
            transport=transport,
        )

    def readiness(self):
        try:
            health = self.http.get("/health", timeout=2)
            if health.status_code == 503:
                return "loading"
            health.raise_for_status()
            response = self.http.get("/lora-adapters", timeout=2)
            response.raise_for_status()
            if any(Path(item["path"]).resolve() == self.adapter and item["scale"] == 1
                   for item in response.json()):
                return "ready"
        except (httpx.HTTPError, ValueError, KeyError, TypeError):
            pass
        return "unavailable"

    def prompt_ids(self, subject, body, sent_at, length):
        instruction = self.instruction
        if length != 2:
            rule, _ = SUMMARY_OPTIONS[length]
            instruction = instruction.replace("summary (1-2 sentences)", f"summary ({rule})")
        sent = "Unknown"
        if sent_at:
            stamp = datetime.fromisoformat(sent_at)
            sent = stamp.astimezone(IST).isoformat() if stamp.tzinfo else stamp.replace(tzinfo=IST).isoformat()
        # Keep literal turn delimiters inside an email from creating a new role.
        subject = escape_turn_tokens(subject)
        body = escape_turn_tokens(body)
        prompt = (f"<start_of_turn>user\n{instruction}\nSent: {sent}\nSubject: {subject}\n"
                  f"Body:\n{body}<end_of_turn>\n<start_of_turn>model\n")
        return [self.bos, *self.tokenizer.encode(prompt, add_special_tokens=False).ids]

    def complete(self, ids, budget, **options):
        if any(token >= 262144 for token in ids):
            raise LLMError("This email includes a token that requires the vision model.")
        if len(ids) + budget > CONTEXT:
            raise LLMError("This email is too long for the local model’s context.")
        try:
            response = self.http.post("/completion", json={
                "prompt": ids, "n_predict": budget, "temperature": -1,
                "stream": False, "stop": ["<end_of_turn>"], **options,
            })
            response.raise_for_status()
            return response.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise ModelUnavailable("Local Gemma is unavailable.") from exc

    def summarize(self, mail, length):
        started = time.monotonic()
        result = self.complete(
            self.prompt_ids(mail["subject"], mail["body"], mail["sent_at"], length),
            SUMMARY_OPTIONS[length][1],
            **({"json_schema": SHORT_SCHEMA} if length == 1 else {}),
        )
        if result.get("truncated") or result.get("stop_type") not in ("eos", "word"):
            raise LLMError("Local Gemma did not complete the JSON response.")
        fields = strict_insight(result.get("content"))
        if length == 1 and not re.fullmatch(SHORT_SENTENCE, fields["summary"]):
            raise LLMError("Local Gemma did not return one short sentence.")
        fields["summary"] = remove_quoted_event_date(fields["summary"], mail["subject"], mail["body"], mail["sent_at"])
        tokens = result.get("tokens_predicted")
        return EmailInsight(**fields, model="Mail Mind Gemma", latency_ms=(time.monotonic()-started)*1000,
                            completion_tokens=tokens if isinstance(tokens, int) else None)


def escape_turn_tokens(text):
    return re.sub(r"<(start_of_turn|end_of_turn|bos|eos|start_of_image|end_of_image|image_soft_token)>", r"‹\1›", text)


def strict_insight(text):
    try:
        fields = json.loads(text)
        if not isinstance(fields, dict) or fields.keys() != FIELDS:
            raise ValueError("fields")
        if fields["category"] not in CATEGORIES or type(fields["action_required"]) is not bool:
            raise ValueError("field types")
        deadline = fields["deadline"]
        if deadline is not None and date.fromisoformat(deadline).isoformat() != deadline:
            raise ValueError("deadline")
    except (ValueError, TypeError) as exc:
        raise LLMError("Local Gemma returned invalid Mail Mind JSON.") from exc
    return parse_insight(text)


def server_command(manifest):
    return [
        manifest["llama_server"], "--model", manifest["base"], "--lora", manifest["adapter"],
        "--host", "127.0.0.1", "--port", "8766", "--ctx-size", str(CONTEXT),
        "--parallel", "1", "--device", "MTL0", "--n-gpu-layers", "999", "--no-ui",
        "--api-key-file", manifest["model_key_file"],
    ]
