# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Overview

Mail Mind is an email triage app for IIT Delhi webmail. It is a monorepo with two halves:

- `frontend/`: a TanStack Start (React 19, Vite, Tailwind v4, shadcn/ui) app. It was scaffolded with Lovable and builds for Vercel through Nitro.
- `backend/`: Python. Stage 1 is a scikit-learn RandomForest+TF-IDF classifier (important vs. low priority). Stage 2 is a self-hosted, fine-tuned Gemma 3 4B behind an OpenAI-compatible server (vLLM or llama.cpp, e.g. on Modal) that returns a summary, category, deadline and action flag. The backend also writes Google Calendar events and stores data in Neon Postgres.

## Commands

Run these from the repo root. They forward to `frontend/` or `backend/`.

```bash
npm run dev              # frontend dev server, http://localhost:8080
npm run build            # frontend build, copies frontend/.vercel/output to ./.vercel/output
npm run lint             # eslint (prettier runs as an eslint plugin)
npm run format           # prettier --write

python3 -m venv .venv && source .venv/bin/activate   # venv must be at the repo root (see below)
npm run backend:install  # pip install -r backend/requirements.txt
npm run backend:run      # python3 backend/main.py — polling daemon (needs full backend/.env)

python3 backend/train.py                 # retrain → backend/models/random_forest_tfidf.joblib
python3 backend/predict.py               # quick single-email classification sanity check
cd backend && python -m uvicorn api:app --reload   # FastAPI service (what Render runs)
python backend/calendar_sync.py --auth   # one-time Google OAuth to generate token.json
```

The frontend has no tests. The backend has stdlib `unittest` tests (no pytest). They need `httpx` and `pandas`, but no network, model server or model file: the LLM is an `httpx.MockTransport` or a fake client, and the Google Calendar libraries are stubbed.

```bash
cd backend && python3 -m unittest discover -s tests -v              # all
cd backend && python3 -m unittest tests.test_llm_client -v          # one module
```

## Architecture

### Two classification paths

The server functions in `frontend/src/lib/api/webmail.functions.ts` (TanStack `createServerFn`) pick one of two backends:

1. **Remote**: if `BACKEND_API_URL` is set, or the code thinks it is in production, requests are proxied to the FastAPI service in `backend/api.py` (`/api/imap/login`, `/api/imap/fetch`, `/api/classify`). If the env var is missing in production, `getBackendUrl()` falls back to the hardcoded `https://mail-mind-agent.onrender.com`.
2. **Local subprocess**: otherwise the server function fetches IMAP itself (`imapflow`/`mailparser`). It then runs `backend/classify_and_summarize.py` via `execFileSync`, passing JSON on stdin and reading JSON from stdout. The Python interpreter it looks for is `<repo-root>/.venv/bin/python`, then `.venv/Scripts/python.exe`, then `$PYTHON_PATH`, then `python3`.

Inside `webmail.functions.ts`, the remote-vs-subprocess branching and the Python-path lookup are also copy-pasted between `classifyAndSummarizeEmailFn` (single email) and `classifyAndSummarizeEmailsBatchFn` (batch). The same goes for the test-account handling in `verifyWebmailCredentials` and `fetchRealEmails`. Edit both copies.

Both paths end in `backend/triage_pipeline.py::triage_batch`: `/api/classify` calls it directly, and the subprocess path calls it through `classify_and_summarize.py`, a stdin/stdout bridge. The result shape is what `useAuth.tsx` reads: `category`, `summary`, `extracted_dates`, `tags`, `kind`, `priorityScore`, `action_required`, `ml_confidence` and `trace`, among others. The subprocess inherits the dev server's environment and also loads `backend/.env`, so the `LLM_*` variables can live in either. Each email in the classify payload carries an optional `receivedAt`, so the model can resolve dates like "this Friday".

The local path also has hardcoded test accounts: `admin`/`admin123` (mock emails), `newinbox`/`admin123` (empty inbox), plus `error` and `offline` (simulated failures).

### Backend pipeline (`backend/`)

- `ml_classifier.py` loads and caches the model. It tries `models/random_forest_tfidf.joblib`, then `model.joblib`, then `model.pkl`. If none exists it falls back to keyword rules. The pickled pipeline depends on `preprocessing.EmailPreprocessor`, so `backend/` must be on `sys.path` before unpickling; each entry script does this itself. The model takes a DataFrame with columns `Subject, From, Body, Date, Urgency`. `urgency_match()` (regex) supplies the `Urgency` feature.
- `llm_client.py` is the only code that talks to the model.
  - `CustomLLMClient` POSTs to `{LLM_BASE_URL}/v1/chat/completions`; a base URL that already ends in `/v1` also works. It sends `response_format: json_schema` (`EMAIL_INSIGHT_SCHEMA`) with temperature 0.1 and `max_tokens` 256.
  - Configuration is env-only: `LLM_BASE_URL` (required), `LLM_MODEL` (`mailmind-gemma3-4b`), `LLM_API_KEY` (`not-needed`, sent as a bearer token) and `LLM_TIMEOUT_SECONDS` (30).
  - It retries once on connection errors and HTTP 429/502/503/504, never on a timeout.
  - `parse_insight` validates every reply. An invalid deadline becomes `None`; any other schema violation, or `finish_reason: "length"`, raises `LLMError`.
  - `SYSTEM_PROMPT` and `format_email()` are the model's input contract. Keep them in step with the prompt the model was fine-tuned on.
- `ai_analyzer.py` wraps Stage 2. `summarize()` passes the received date, converted to IST, plus attachment notes. `analyze_email()` builds the daemon's analysis dict:
  - Importance comes from Stage 1.
  - A deadline becomes an all-day calendar event titled with the subject.
  - The attachment fields come from `attachment_analyzer.py` rules.
- `triage_pipeline.py` combines both stages into the UI result.
  - On `LLMError` (the model is unset, unreachable or returns bad output), it keeps the Stage 1 result, uses the first 180 characters of the body as the summary, and tags it `Summary unavailable`.
  - The model's category becomes `tags[0]` and is mapped to `kind`. `Admin` maps to `admin` only for important mail, because `bucketOf` checks `admin` before low priority.
  - `priorityScore` is 95 when important mail is due within two days, which puts it in the Urgent bucket.
- `main.py::run_agent` runs one daemon cycle: IMAP fetch (`email_reader.py`), a dedup check against Neon (`db.py`), attachment analysis, the ML category, the LLM, a Calendar event (`calendar_sync.py`), then a save to the DB.
  - Date-only deadlines become all-day events, and a deadline of today still counts as upcoming.
  - `config.py` raises at startup if any required env var is missing, including `LLM_BASE_URL`.
  - `api.py` starts this loop in a background thread on startup when `IMAP_USER` is set. That thread never calls `main.main()`, so `run_agent` reads an empty `_cfg` and every cycle fails with a `KeyError`. This bug predates the LLM migration.
- `GET /api/imap/diagnostic` in `api.py` checks DNS, TCP and TLS reachability of the hardcoded host `mailstore.iitd.ac.in:993`. Use it to debug IMAP failures from Render.
- `imap_identity.py` is stdlib-only, so it can be tested without FastAPI. It finds the mailbox owner's real name: the Sent `From` headers (latest 10), then the INBOX `To`/`Cc` headers (latest 30). It only uses read-only SELECT and BODY.PEEK.
  - `/api/imap/login` and `/api/imap/fetch` return it as `displayName`, or `null` when no real name is found.
  - `frontend/src/lib/imap-identity.server.ts` is the local-path twin, called from `fetchRealEmails`. Keep the two in step.
- `attachment_analyzer.py` extracts text from PDF, Excel and CSV attachments and looks for the student's row using `STUDENT_ENTRY_NO` and `STUDENT_NAME`.
- `app.py` (Streamlit), `predict.py` and `webmail_fetcher.py` are older standalone tools. The web app does not use them. Streamlit is not in `requirements.txt`.

### Frontend state (`frontend/src/`)

- `hooks/useAuth.tsx` is the main state hub: auth, the email list, preferences and the sync flow. It uses Firebase Auth and Firestore when `VITE_FIREBASE_*` is configured. Otherwise it runs in demo mode and stores data in `localStorage` (keys `mm_emails_<uid>`, `mm_prefs_<uid>`, `mm_lastuid_<uid>`).
- Sync fetches from IMAP (`since_last` by UID checkpoint, or `latest_count`) and classifies in **chunks of 5**. Each chunk is merged into state and persisted as soon as it finishes, so a quota failure partway through keeps the earlier results.
- Theme: `lib/theme.ts` owns it. The `mm_theme` localStorage key drives the `.dark` class on `<html>`, and `__root.tsx` inlines a `<head>` script that applies it before paint.
  - `useAuth().darkMode` / `setDarkMode` sync React state. The theme deliberately lives outside `preferences`, so resetting preferences can't undo it.
  - `preferences.darkMode` only applies on a device with no stored choice.
- Profile name: `useAuth().profileName` is the Settings display name, else the IMAP-detected name (`mm_imap_name_<email>`), else the email prefix.
  - The detected name is stored on `/connect` success and after every sync.
- Classify results are mapped in `useAuth.tsx`:
  - `toExtractedDates` turns a date-only deadline (`YYYY-MM-DD`) into 23:59 local time with `allDay: true`. Screens that show a time check `allDay`.
  - `actionFields` maps a boolean `action_required` to `actionRequired`. A string, from older results, becomes `actions`.
  - Never write `undefined` fields: Firestore rejects them.
- Preferences: `knownPrefs` keeps only the keys in `PREF_KEYS`. `satisfies` keeps that list in step with `UserPreferences`, so keys an older version stored are dropped on load. A Firestore save writes the whole doc, not a merge, so those keys are removed there too.
- `lib/mock-data.ts` defines the `Email` type and sample data. `lib/triage.ts` maps emails to UI buckets (`bucketOf`). `lib/email-service.ts` holds mock classifier and summarizer helpers used only in demo mode.
- Routing is file-based (`src/routes/`). `_app.*.tsx` routes share the authenticated layout in `_app.tsx`, which redirects to `/connect`. `/dashboard` renders the full `components/TriageWorkspace.tsx` without the sidebar shell. `/` is the public landing page (`routes/index.tsx` + `components/landing.css`). Every landing class is prefixed `lp-`. The page embeds `<TriageWorkspace embedded />`, whose layout lives in `triage.css` under `.triage.embedded`. In embedded mode the rail and mobile hamburger aren't rendered, it always uses sample mail, and keyboard shortcuts only fire while focus is inside the frame. `routeTree.gen.ts` is generated; never edit it.
- `vite.config.ts` uses `@lovable.dev/vite-tanstack-config`. That package already includes tanstackStart, React, Tailwind, tsconfig paths and nitro, so do not add those plugins again. Server-only modules use the `*.server.ts` suffix. The `server-only` npm package is banned by ESLint.
- `.lovable/plan.md` describes an older "Academic Glass" design and route layout. It is out of date; do not follow it.

## Frontend design rules

These supersede the older palette and fonts in `agents.md`. Tokens live in `frontend/src/styles.css`.

- Surfaces: canvas `#F7F6F2` (`--background`), panels `#FFFFFF` (`--surface`), hairlines `1px solid rgba(23, 23, 21, 0.08)` (`--border`). Depth comes only from surface plus hairline: no box-shadows, gradients, glows or blobs.
- Ink `#171715`, muted `#64635E`. There is one accent, forest `#1E4D3B` (hover `#163B2D`, `--forest`). Use it only for the primary button, the active row/tab indicator and one focal metric.
- Fonts (self-hosted via `@fontsource`):
  - Newsreader (`--editorial`) for display headlines and key numbers only.
  - Instrument Sans (`--ui`, `--font-sans`) for all UI and body text.
  - IBM Plex Mono (`--mono`) only for latency, probabilities and tok/s.
  - Inter, JetBrains Mono and Instrument Serif were removed; don't reintroduce them.
- Weights stay at 400–500. Labels use sentence case at normal letter-spacing, never all caps.
- Spacing uses only 4, 8, 12, 16, 24, 32, 48, 64, 96 and 128px. Avoid `clamp()`/`vw` spacing, which computes to off-grid values.
- Radii: badges 4–6px, buttons and inputs 8–10px, cards and frames 12–16px. A nested container uses `max(4px, outer - padding)`.
- Motion: one curve, `--ease: cubic-bezier(0.22, 1, 0.36, 1)`, at 150ms for hover/press and 360ms for panels. Motion is user-triggered only: no looping or ambient animation. Respect `prefers-reduced-motion`.
- Avoid sparkle emojis, "AI-powered" badges, icon tiles, fake testimonials and appended `→`/`↗` arrows.
- When a task is frontend styling or layout work, do not change backend API routes or ML pipeline logic.
- The landing hero preview and the "How it works" cards share one selection state (`routes/index.tsx`), fed by `lib/landing-samples.ts`. `TriageWorkspace` takes `embedded`, `messages`, `selectedId` and `onSelect` for this.

## Config

- `backend/.env` (template in `backend/.env.example`): IMAP, `LLM_BASE_URL`/`LLM_MODEL`/`LLM_API_KEY`/`LLM_TIMEOUT_SECONDS`, `NEON_DATABASE_URL`, Google Calendar, `STUDENT_ENTRY_NO`/`STUDENT_NAME`. The student identity is only used for attachment row-matching; it is not sent to the model. On Render, the Google credentials can be passed as raw JSON in `GOOGLE_CREDENTIALS_JSON_CONTENT` and `GOOGLE_TOKEN_JSON_CONTENT`. See `GOOGLE_CALENDAR_SETUP.md`.
- `frontend/.env` (template in `frontend/.env.example`): `VITE_FIREBASE_*`, `BACKEND_API_URL`. Leave `BACKEND_API_URL` empty to use the local subprocess path.
- Deployment: `backend/` deploys to Render with the start command `python -m uvicorn api:app --host 0.0.0.0 --port $PORT`. `frontend/` deploys to Vercel with `NITRO_PRESET=vercel`. `frontend/.vercel/output/` is build output. `backend/email-agent.service` is an alternative way to run the backend: a systemd unit that runs `main.py` as a standalone daemon on a VM, without FastAPI.
