import os
import sys
import json
import logging
import threading
import time
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from typing import List, Optional
from dotenv import load_dotenv
import re
import imaplib
import email
from email_reader import _decode_header_value, extract_body, _parse_date
from imap_identity import find_display_name
from datetime import datetime, timezone

# Ensure the backend directory is in the path
_CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
if _CURRENT_DIR not in sys.path:
    sys.path.append(_CURRENT_DIR)

load_dotenv()

# Configure Logging
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(message)s",
    handlers=[logging.StreamHandler(sys.stdout)],
)
logger = logging.getLogger(__name__)

from ml_classifier import load_custom_model
from triage_pipeline import triage_batch
from main import run_agent, load_config
import schedule

app = FastAPI(title="Mail Mind Agent API")

# Initialize and cache ML model at startup
try:
    load_custom_model()
except Exception as e:
    logger.error("Failed to pre-load custom ML model: %s", e)

# Background worker thread for continuous polling
def run_polling_loop():
    logger.info("Starting background IMAP polling loop...")
    # Load configuration
    try:
        cfg = load_config()
        interval = int(cfg.get("POLL_INTERVAL_MINUTES", 10))
    except Exception:
        interval = 10
        
    # Run once immediately
    try:
        run_agent()
    except Exception as e:
        logger.error("Error running initial agent polling: %s", e)
        
    # Schedule loop
    schedule.every(interval).minutes.do(run_agent)
    while True:
        try:
            schedule.run_pending()
        except Exception as e:
            logger.error("Error in scheduler loop: %s", e)
        time.sleep(1)

# Start thread on app start
@app.on_event("startup")
def startup_event():
    # Only start background polling if credentials are set (prevents crashing on incomplete deploys)
    imap_user = os.getenv("IMAP_USER")
    if imap_user and imap_user != "ee1240730":
        t = threading.Thread(target=run_polling_loop, daemon=True)
        t.start()
    else:
        logger.warning("IMAP_USER not configured or using default template. Background polling daemon disabled.")

def parse_single_message(uid: int, msg: email.message.Message) -> dict:
    subject = _decode_header_value(msg.get("Subject"))
    sender_raw = _decode_header_value(msg.get("From"))
    
    sender_name = sender_raw
    sender_email = "unknown@iitd.ac.in"
    if "<" in sender_raw and ">" in sender_raw:
        match = re.match(r"^(.*?)\s*<(.*?)>", sender_raw)
        if match:
            sender_name = match.group(1).strip() or match.group(2).strip()
            sender_email = match.group(2).strip()
            
    date_str = msg.get("Date")
    parsed_date = _parse_date(date_str)
    received_at = parsed_date.isoformat() if parsed_date else datetime.now(timezone.utc).isoformat()
    
    body = extract_body(msg, max_chars=3000)
    
    return {
        "id": f"live-{uid}",
        "uid": uid,
        "sender": sender_name or sender_raw or "Unknown",
        "senderEmail": sender_email,
        "subject": subject or "(No Subject)",
        "body": body or "(No content preview)",
        "receivedAt": received_at
    }

def fetch_emails_via_imap(host: str, port: int, user: str, password: str, mode: str = "latest_count", last_uid: Optional[int] = None, count: int = 15, skip_count: int = 0, with_display_name: bool = False):
    """Fetch INBOX mail. With with_display_name=True, also returns the owner's real name (or None)."""
    username = user.split("@")[0]
    
    import ssl
    try:
        context = ssl._create_unverified_context()
    except AttributeError:
        context = None
    conn = imaplib.IMAP4_SSL(host, port, ssl_context=context)
    conn.login(username, password)
    try:
        status, select_data = conn.select("INBOX", readonly=True)
        if status != "OK":
            raise RuntimeError(f"Select INBOX failed with status: {status}")
            
        total_inbox = int(select_data[0])
        emails_list = []
        highest_uid = last_uid or 0
        
        if mode == "since_last" and last_uid and last_uid > 0:
            status, search_data = conn.uid("SEARCH", None, f"UID {last_uid + 1}:*")
            if status == "OK" and search_data[0]:
                uid_bytes = search_data[0].split()
                uids = [int(u) for u in uid_bytes if int(u) > last_uid]
                
                for uid in uids:
                    status, fetch_data = conn.uid("FETCH", str(uid), "(RFC822)")
                    if status == "OK" and fetch_data[0]:
                        msg = email.message_from_bytes(fetch_data[0][1])
                        parsed = parse_single_message(uid, msg)
                        emails_list.append(parsed)
                        if uid > highest_uid:
                            highest_uid = uid
        else:
            remaining = max(0, total_inbox - skip_count)
            fetch_count = min(count, remaining)
            
            if fetch_count > 0:
                start_seq = max(1, remaining - fetch_count + 1)
                end_seq = remaining
                
                status, fetch_data = conn.fetch(f"{start_seq}:{end_seq}", "(UID RFC822)")
                if status == "OK":
                    for item in fetch_data:
                        if isinstance(item, tuple):
                            meta = item[0].decode()
                            uid_match = re.search(r"UID\s+(\d+)", meta)
                            uid = int(uid_match.group(1)) if uid_match else 0
                            
                            msg = email.message_from_bytes(item[1])
                            parsed = parse_single_message(uid, msg)
                            
                            if last_uid and uid <= last_uid and skip_count == 0:
                                continue
                                
                            emails_list.append(parsed)
                            if uid > highest_uid:
                                highest_uid = uid
                                
        emails_list.sort(key=lambda x: x["uid"], reverse=True)
        if with_display_name:
            # Runs after the INBOX fetch because it selects other mailboxes (read-only, BODY.PEEK).
            return emails_list, highest_uid, total_inbox, find_display_name(conn, user)
        return emails_list, highest_uid, total_inbox
    finally:
        try:
            conn.logout()
        except Exception:
            pass

# Request schemas
class EmailItem(BaseModel):
    id: str
    subject: str
    sender: str
    body: str
    # ISO 8601. Lets the model resolve relative dates ("this Friday"); today is used when absent.
    receivedAt: Optional[str] = None

class BatchRequest(BaseModel):
    emails: List[EmailItem]

class IMAPLoginRequest(BaseModel):
    email: str
    password: str
    imapHost: str = "mailstore.iitd.ac.in"
    imapPort: int = 993

class IMAPFetchRequest(BaseModel):
    email: str
    password: str
    imapHost: str = "mailstore.iitd.ac.in"
    imapPort: int = 993
    mode: str = "latest_count"
    lastUid: Optional[int] = None
    count: int = 15
    skipCount: int = 0

@app.get("/")
@app.head("/")
def read_root():
    return {"status": "healthy", "service": "Mail Mind Agent REST API"}

@app.post("/api/classify")
def classify_emails_endpoint(request: BatchRequest):
    """Stage 1 (random forest) and Stage 2 (self-hosted LLM) for each email, in request order."""
    emails = [
        {
            "id": item.id,
            "subject": item.subject,
            "sender": item.sender,
            "body": item.body,
            "received_at": item.receivedAt,
        }
        for item in request.emails
    ]
    return {"success": True, "results": triage_batch(emails)}

@app.post("/api/imap/login")
def imap_login_endpoint(request: IMAPLoginRequest):
    username = request.email.split("@")[0]
    
    # Bypass for test accounts
    if username == "admin" and request.password == "admin123":
        return {"success": True}
    if username == "newinbox" and request.password == "admin123":
        return {"success": True}
        
    try:
        import ssl
        try:
            context = ssl._create_unverified_context()
        except AttributeError:
            context = None
        conn = imaplib.IMAP4_SSL(request.imapHost, request.imapPort, ssl_context=context)
        conn.login(username, request.password)
        try:
            # None when the mail doesn't reveal a real name; the client then uses the email prefix.
            display_name = find_display_name(conn, request.email)
        finally:
            try:
                conn.logout()
            except Exception:
                pass
        return {"success": True, "displayName": display_name}
    except Exception as e:
        logger.error("IMAP login verification failed for user %s: %s", username, e)
        return {"success": False, "error": str(e)}

@app.post("/api/imap/fetch")
def imap_fetch_endpoint(request: IMAPFetchRequest):
    username = request.email.split("@")[0]
    
    # Bypass for admin test account
    if username == "admin" and request.password == "admin123":
        admin_emails = [
            {
                "id": "live-1001",
                "uid": 1001,
                "sender": "Office of Academic Affairs",
                "senderEmail": "academics@iitd.ac.in",
                "subject": "Course Registration Guidelines Autumn 2026",
                "body": "Dear Students,\n\nPlease note that the course registration portal will open on June 1st. Make sure to clear all your dues before registering.\n\nBest regards,\nOffice of Academic Affairs.",
                "receivedAt": datetime.now(timezone.utc).isoformat()
            },
            {
                "id": "live-1002",
                "uid": 1002,
                "sender": "CSC Helpdesk",
                "senderEmail": "csc_help@iitd.ac.in",
                "subject": "Scheduled Network Maintenance this Sunday",
                "body": "Hello All,\n\nThere will be a scheduled network maintenance on Sunday between 2:00 AM and 6:00 AM. Intranet and internet services may be briefly interrupted.\n\nThanks,\nCSC Team.",
                "receivedAt": datetime.now(timezone.utc).isoformat()
            }
        ]
        
        # Filter since_last
        if request.mode == "since_last" and request.lastUid:
            filtered = [e for e in admin_emails if e["uid"] > request.lastUid]
        else:
            filtered = admin_emails
            
        return {
            "success": True,
            "emails": filtered,
            "highestUid": max([e["uid"] for e in admin_emails]) if admin_emails else 0,
            "totalInbox": len(admin_emails)
        }
        
    if username == "newinbox" and request.password == "admin123":
        return {
            "success": True,
            "emails": [],
            "highestUid": 0,
            "totalInbox": 0
        }
        
    try:
        emails, highest_uid, total_inbox, display_name = fetch_emails_via_imap(
            host=request.imapHost,
            port=request.imapPort,
            user=request.email,
            password=request.password,
            mode=request.mode,
            last_uid=request.lastUid,
            count=request.count,
            skip_count=request.skipCount,
            with_display_name=True,
        )
        return {
            "success": True,
            "emails": emails,
            "highestUid": highest_uid,
            "totalInbox": total_inbox,
            "displayName": display_name,
        }
    except Exception as e:
        logger.error("IMAP email fetch failed for user %s: %s", username, e, exc_info=True)
        return {"success": False, "error": str(e)}

import socket
import ssl

@app.get("/api/imap/diagnostic")
def imap_diagnostic():
    results = {}
    host = "mailstore.iitd.ac.in"
    port = 993
    
    # 1. DNS Resolution
    try:
        ips = socket.gethostbyname_ex(host)
        results["dns"] = {"success": True, "ips": ips[2]}
    except Exception as e:
        results["dns"] = {"success": False, "error": str(e)}
        return results
        
    # 2. TCP socket connection
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.settimeout(5.0)
        sock.connect((host, port))
        results["tcp"] = {"success": True}
        sock.close()
    except Exception as e:
        results["tcp"] = {"success": False, "error": str(e)}
        return results
        
    # 3. SSL/TLS Handshake
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.settimeout(5.0)
        context = ssl._create_unverified_context()
        ssl_sock = context.wrap_socket(sock, server_hostname=host)
        ssl_sock.connect((host, port))
        cert = ssl_sock.getpeercert(binary_form=True)
        results["ssl"] = {"success": True, "cert_length": len(cert) if cert else 0}
        ssl_sock.close()
    except Exception as e:
        results["ssl"] = {"success": False, "error": str(e)}
        
    return results
