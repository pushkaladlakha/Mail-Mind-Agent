"""
classify_and_summarize.py — stdin/stdout bridge for the frontend's local subprocess
path (frontend/src/lib/api/webmail.functions.ts). It runs the same pipeline as
POST /api/classify (triage_pipeline.py).

stdin:  {"emails": [{"id", "subject", "sender", "body", "received_at"}, ...]}
        A bare list of emails, or a single email object, is also accepted.
stdout: {"success": true, "results": [...]}, or {"success": true, ...result} for a
        single email, or {"success": false, "error": "..."}.

The model settings (LLM_BASE_URL and friends) come from the environment or backend/.env.
"""

import json
import os
import sys

from dotenv import load_dotenv

# Ensure the backend directory is in the path
_CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
if _CURRENT_DIR not in sys.path:
    sys.path.append(_CURRENT_DIR)

load_dotenv()

from triage_pipeline import triage_batch, triage_email  # noqa: E402


def main() -> None:
    try:
        payload = json.loads(sys.stdin.read())
        if isinstance(payload, list) or (isinstance(payload, dict) and "emails" in payload):
            emails = payload if isinstance(payload, list) else payload.get("emails") or []
            print(json.dumps({"success": True, "results": triage_batch(emails)}))
        else:
            print(json.dumps({"success": True, **triage_email(payload)}))
    except Exception as exc:
        print(json.dumps({"success": False, "error": str(exc)}))


if __name__ == "__main__":
    main()
