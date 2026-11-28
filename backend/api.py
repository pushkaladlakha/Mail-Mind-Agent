import os
import sys
import json
import logging
import threading
import time
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel
from typing import List, Literal, Optional
from dotenv import load_dotenv
from iitd_imap import imap_login_endpoint, imap_fetch_endpoint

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

# Request schemas
class EmailItem(BaseModel):
    id: str
    subject: str
    sender: str
    body: str
    # ISO 8601. Lets the model resolve relative dates ("this Friday"); today is used when absent.
    receivedAt: Optional[str] = None
    summaryLength: Literal[1, 2, 3] = 2
    summaryOnly: bool = False

class BatchRequest(BaseModel):
    emails: List[EmailItem]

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
            "summaryLength": item.summaryLength,
            "summaryOnly": item.summaryOnly,
        }
        for item in request.emails
    ]
    return {"success": True, "results": triage_batch(emails)}

app.post("/api/imap/login")(imap_login_endpoint)
app.post("/api/imap/fetch")(imap_fetch_endpoint)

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
