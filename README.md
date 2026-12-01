# Mail Mind

Mail Mind helps IIT Delhi students find deadlines and action items in their webmail. A Random Forest flags important messages, and a fine-tuned Gemma 3 4B summarizes who needs to do what and when. On Apple Silicon, both models run on the Mac and the mailbox lives in SQLite.

![Mail Mind’s sample inbox with priority folders, a message queue, and a selected assignment’s summary, extended deadline, and pipeline trace](docs/inbox-demo.png)

## Try the sample inbox

You need Node.js 22.12 or newer and npm. Run these commands from the repository root.

```sh
npm ci --prefix frontend
npm run dev
```

Open [the sign-in page](http://localhost:8080/connect) and choose **Try Demo Mode**. It uses fictional campus emails and works without IITD credentials, Firebase, Python, or model weights. Press `j` and `k` to move between messages, `/` to search, or drag the divider to give the reader more room.

## How an email reaches the inbox

1. **Fetch.** The desktop app signs in to IITD webmail over IMAP. It records each account’s message IDs and sync checkpoint in SQLite so fetching again skips mail already stored.
2. **Triage.** An urgency regex supplies a feature to the shipped TF-IDF and 200-tree Random Forest pipeline. The classifier predicts **important** or **low priority** and reports its confidence.
3. **Summarize.** Gemma reads the message and produces four fields, with an English summary for English, Hindi, or Hinglish mail. The inspector offers **Short**, **Medium**, and **Detailed** summaries. Each length is cached separately. If Gemma is unavailable, the inbox still shows the message and its Stage 1 result.
4. **File.** The app combines importance, message kind, and deadline proximity to choose **Urgent**, **Academic**, **Admin**, or **Low priority**. For example, an important academic assignment due tomorrow can appear under Urgent.

For example, a notice asking students to submit a lab report through Moodle by 5 December 2026 could produce this result.

```json
{
  "summary": "Submit the lab report through Moodle by 5 December.",
  "category": "Deadline",
  "deadline": "2026-12-05",
  "action_required": true
}
```

An unresolved deadline is stored as JSON `null`. The original email stays available beside the summary. [Triage logic](backend/triage_pipeline.py) · [Inbox rules](frontend/src/lib/triage.ts)

## Model evaluation

The same **702 held-out emails** were processed twice on the local Gemma 3 4B pretrained base, once with the Mail Mind LoRA adapter disabled and once with it enabled. Both runs used the Q4_K_M base, the Medium prompt, greedy decoding, a 256-token output budget, and one attempt per email with unconstrained generation.

| First-response metric | Adapter off | Adapter on |
| --- | ---: | ---: |
| Valid four-field JSON | 2/702 (0.3%) | **698/702 (99.4%)** |
| Category macro-F1 across five classes | 0.003 | **0.897** |
| Exact deadline among 67 emails with a labeled date | 0/67 | **57/67 (85.1%)** |
| Action-required F1 | 0.031 | **0.786** |

Four inputs exceeded the context window. Summary quality was evaluated separately. In a random sample of 70 adapter-on summaries, a single AI reviewer checked each against its source email. **46/70** had support for every checked factual claim, **40/70** covered the key information, and **27/70** met both criteria.

## Run your IITD mailbox on a Mac

**One-time setup.** Use an Apple Silicon Mac with native Python 3.12+, Node.js 22.12+, and npm. Allow roughly 10–15 GB of free disk space for setup. You need the separately supplied `mailmind-final.zip` archive containing the Mail Mind LoRA adapter, tokenizer, and training metadata. The Random Forest is included in the repository.

From the repository root, point `--archive` to your copy.

```sh
./scripts/setup-mac --archive "$HOME/Desktop/mail_mind/mailmind-final.zip"
```

Setup downloads and verifies the pretrained base and pinned llama.cpp runtime, converts the adapter, runs a model smoke test, and installs two Desktop shortcuts. Check the setup output for **Local Gemma smoke test passed**. A failed model check still allows inbox setup to finish. [Setup script](scripts/setup-mac) · [Adapter verification](scripts/prepare-model.py)

| Daily task | What to do |
| --- | --- |
| Start | Double-click **Mail Mind.command**. It opens the IITD sign-in page at `http://127.0.0.1:8080/connect` in your default browser. Opening it again reuses the running services. |
| Fetch | Sign in, open the inbox Sync menu, and choose **Fetch new mail**. The menu also lets you fetch older messages. |
| Stop | Double-click **Stop Mail Mind.command** to stop the UI, API, and Gemma and release model memory. |

**Storage and privacy.** The desktop app connects to IITD to fetch mail. Inference runs on loopback, and the local build bypasses Firebase. Fetched mail, summary variants, preferences, and sync checkpoints live in `~/Library/Application Support/Mail Mind/mailmind.sqlite3`. The account selection and webmail password stay in the current browser tab’s session for sync. Signing out clears that session and keeps the cached mailbox on the Mac.

<details>
<summary>Check the running instance or test the adapter separately</summary>

Check the supervisor from the repository root.

```sh
python3 scripts/local_supervisor.py status
```

The supervisor reports its readiness and model process ID. It prints `null` when the app is stopped. The UI, API, and model use loopback ports `8080`, `8765`, and `8766`. Service logs are in `~/Library/Application Support/Mail Mind/`.

Stop Mail Mind before running the standalone adapter check so the test can use port `8766`.

```sh
./scripts/setup-mac --model-only --archive "$HOME/Desktop/mail_mind/mailmind-final.zip"
```

After setup, you can rerun the smoke test against the prepared model.

```sh
support="$HOME/Library/Application Support/Mail Mind"
"$support/venv/bin/python" backend/tests/smoke_local_model.py "$support/model.json"
```

</details>

## Development and hosted mode

The frontend uses React, TanStack Start, and Vite. The desktop launcher selects the local build with `MAILMIND_MODE=local`. The regular web build supports Firebase Auth and Firestore, a FastAPI backend selected with `BACKEND_API_URL`, and a self-hosted OpenAI-compatible model server selected with `LLM_BASE_URL`. [Frontend configuration](frontend/.env.example) · [Backend configuration](backend/.env.example)

| Component | Entry point |
| --- | --- |
| Inbox UI and keyboard navigation | [TriageWorkspace.tsx](frontend/src/components/TriageWorkspace.tsx) |
| Local IITD sync and mailbox storage | [Local API](backend/local_api.py) · [SQLite store](backend/local_store.py) |
| Model inference | [Local llama.cpp client](backend/local_gemma.py) · [Hosted model client](backend/llm_client.py) |
| Hosted API and optional polling worker | [FastAPI app](backend/api.py) · [IMAP and calendar worker](backend/main.py) |

To build the frontend, run `npm run build --prefix frontend`. After Mac setup, run the backend fixture suite with the installed Python environment.

```sh
(cd backend && "$HOME/Library/Application Support/Mail Mind/venv/bin/python" -m unittest discover -s tests -v)
```

<details>
<summary>Hosted backend setup</summary>

From the repository root, create a development environment and start FastAPI.

```sh
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r backend/requirements.txt
(cd backend && python -m uvicorn api:app --reload)
```

Set `BACKEND_API_URL=http://127.0.0.1:8000` in `frontend/.env` to use that API during web development. Set `LLM_BASE_URL` in `backend/.env` for hosted summaries. The hosted web build targets Vercel. Set its backend URL explicitly when deploying your own instance.

The optional polling worker uses Neon PostgreSQL for processed message IDs and run logs, and Google Calendar for extracted events. Its IMAP, database, model, and calendar settings are separate from the desktop setup. [Worker configuration](backend/config.py) · [Calendar integration](backend/calendar_sync.py)

</details>
