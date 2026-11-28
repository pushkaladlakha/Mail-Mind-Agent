"""Loopback-only API for the desktop launcher."""

import hashlib
import hmac
import json
import logging
import os
import threading
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from llm_client import LLMError
from local_gemma import LocalGemma, ModelUnavailable
from iitd_imap import IMAPFetchRequest, IMAPLoginRequest, imap_login_endpoint, imap_fetch_endpoint
from triage_pipeline import run_stage1
from local_store import LocalStore

API_HOST = "127.0.0.1:8765"
logger = logging.getLogger(__name__)
Length = Literal[1, 2, 3]


class SyncRequest(BaseModel):
    password: str
    mode: Literal["latest_count", "since_last"]
    skipCount: int = 0
    count: int = 15
    length: Length = 2


class SummaryRequest(BaseModel):
    id: str
    length: Length
    retry: bool = False


class Mutation(BaseModel):
    action: Literal["read", "category", "archive", "archive-all", "recover-all", "reset", "preferences"]
    id: str | None = None
    value: bool | str | dict | None = None


def create_app(data_dir, api_key, model):
    store = LocalStore(data_dir / "mailmind.sqlite3")
    fingerprint = model.fingerprint if model else "unconfigured"
    sync_lock = threading.Lock()
    shutdown = threading.Event()

    def worker():
        while not shutdown.is_set():
            if not model or model.readiness() != "ready":
                shutdown.wait(1)
                continue
            job = store.claim(fingerprint)
            if job is None:
                shutdown.wait(0.25)
                continue
            try:
                insight = model.summarize(job, job["length"])
                store.finish(job, fingerprint, "ready", insight=insight)
            except ModelUnavailable:
                store.finish(job, fingerprint, "queued")
                shutdown.wait(2)
            except LLMError as exc:
                store.finish(job, fingerprint, "unavailable", error=str(exc))
            except Exception:
                logger.error("Local summarization failed.")
                store.finish(job, fingerprint, "unavailable", error="Could not summarize this email.")

    @asynccontextmanager
    async def lifespan(_):
        thread = threading.Thread(target=worker, daemon=True)
        thread.start()
        yield
        shutdown.set()
        thread.join(timeout=2)

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)

    @app.middleware("http")
    async def only_local(request: Request, call_next):
        if request.headers.get("host") != API_HOST:
            return JSONResponse({"detail": "Unexpected host."}, status_code=403)
        if not hmac.compare_digest(
            request.headers.get("authorization", ""), f"Bearer {api_key}",
        ):
            return JSONResponse({"detail": "Local Mail Mind credentials required."}, status_code=403)
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        return response

    @app.get("/health")
    def health():
        return {"mode": "local", "ready": True}

    @app.get("/accounts")
    def accounts():
        return {"accounts": store.accounts()}

    @app.post("/imap/login")
    def login(request: IMAPLoginRequest):
        if (request.imapHost, request.imapPort) != ("mailstore.iitd.ac.in", 993):
            raise HTTPException(400, "Expected the IITD webmail server.")
        result = imap_login_endpoint(request)
        if result["success"]:
            email = request.email.strip().casefold()
            account = hashlib.sha256(("iitd-imap:" + email).encode()).hexdigest()
            store.connect(account, email)
            if result.get("displayName"):
                store.mutate(account, "preferences", None, {"displayName": result["displayName"]})
        return result

    @app.get("/accounts/{uid}/mail")
    def mailbox(uid: str):
        emails, preferences = store.mailbox(uid, fingerprint)
        return {"emails": emails, "preferences": preferences,
                "lastUid": store.last_uid(uid), "model": model.readiness() if model else "unavailable"}

    @app.post("/accounts/{uid}/sync")
    def sync(uid: str, request: SyncRequest):
        with sync_lock:
            email = store.email(uid)
            if not email:
                raise HTTPException(404, "Unknown local mailbox.")
            last = store.last_uid(uid)
            result = imap_fetch_endpoint(IMAPFetchRequest(
                email=email, password=request.password, mode=request.mode, lastUid=last or None,
                count=100 if not last and request.mode == "since_last" else min(500, max(1, request.count)),
                skipCount=max(0, request.skipCount),
            ))
            if not result["success"]:
                raise HTTPException(400, result.get("error") or "Webmail sync failed.")
            known = store.known_ids(uid)
            messages = []
            for mail in result["emails"]:
                if mail["id"] in known:
                    continue
                messages.append({
                    "id": mail["id"], "thread": mail["id"], "sent_at": mail["receivedAt"],
                    "received_at": mail["receivedAt"], "sender": mail["sender"],
                    "address": mail["senderEmail"], "subject": mail["subject"], "body": mail["body"],
                    "unread": True, "stage1": run_stage1(mail["subject"], mail["sender"], mail["body"]),
                })
                known.add(mail["id"])
            store.commit_sync(uid, messages, request.length, fingerprint, last_uid=max(last, result["highestUid"]))
            return {"count": len(messages)}

    @app.post("/accounts/{uid}/summary")
    def request_summary(uid: str, request: SummaryRequest):
        store.request_summary(uid, request.id, request.length, fingerprint, request.retry)
        return {"ok": True}

    @app.post("/accounts/{uid}/mutate")
    def mutate(uid: str, request: Mutation):
        if request.action == "read" and type(request.value) is not bool:
            raise HTTPException(400, "Expected a read status.")
        if request.action == "category" and request.value not in ("important", "low_priority"):
            raise HTTPException(400, "Unknown priority category.")
        if request.action in ("read", "category", "archive") and not request.id:
            raise HTTPException(400, "Message ID required.")
        if request.action == "preferences":
            if not isinstance(request.value, dict):
                raise HTTPException(400, "Expected preferences.")
            request.value = {key: value for key, value in request.value.items()
                             if key in {"summaryLength", "displayName", "darkMode",
                                        "notifyImportant", "notifyDigest", "autoSyncCalendar"}}
            length = request.value.get("summaryLength", 2)
            if type(length) is not int or length not in (1, 2, 3):
                raise HTTPException(400, "Unknown summary length.")
        with sync_lock:
            store.mutate(uid, request.action, request.id, request.value)
        return {"ok": True}

    return app


def from_environment():
    if os.environ.get("MAILMIND_MODE") != "local":
        raise RuntimeError("Set MAILMIND_MODE=local to start the desktop API.")
    directory = Path(os.environ["MAILMIND_DATA_DIR"])
    config = json.loads((directory / "runtime.json").read_text())
    model = None
    try:
        model = LocalGemma(json.loads((directory / "model.json").read_text()))
    except (OSError, ValueError, KeyError, ImportError):
        logger.warning("Local model configuration is unavailable.")
    return create_app(directory, config["api_key"], model)
