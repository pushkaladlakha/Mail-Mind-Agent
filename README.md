# Mail Mind Workspace — Email AI Agent Monorepo

Welcome to the **Mail Mind** workspace. This repository is organized as a full-stack monorepo separating a modern React web dashboard from a Python-powered Email Intelligence Worker. It uses an offline machine learning model for priority triage and a self-hosted, fine-tuned Gemma 3 4B model for summaries, categories and deadlines, which also drive Google Calendar sync.

```
├── backend/            # Python Email AI Agent Daemon (classification, self-hosted LLM, Calendar)
├── frontend/           # Vite + TanStack Start React Dashboard Application
├── package.json        # Root workspace controller scripts
└── README.md           # Workspace guide (this file)
```

---

## 🚀 Key Features

### 1. Offline RandomForest Priority Classification
* **Local Triage Engine**: Integrates a custom Scikit-Learn `RandomForestClassifier` pipeline combined with TF-IDF Vectorization, yielding **93.95% accuracy** on the university email dataset.
* **Unpickler Schema Safety**: Employs a custom preprocessor class (`preprocessing.EmailPreprocessor`) loaded dynamically upon script execution.
* **Confidence Progress Indicator**: Displays real-time prediction confidence percentages (e.g., `91% Confidence`) on the email details card calculated via the model's `predict_proba()` method.

### 2. Self-Hosted Summarisation Model
* **OpenAI-Compatible Client**: `backend/llm_client.py` calls `{LLM_BASE_URL}/v1/chat/completions` on a vLLM or llama.cpp server (for example on Modal) that serves the fine-tuned Gemma 3 4B. No third-party AI API or per-user key is involved.
* **Structured Output**: Each request asks for `response_format: json_schema` at temperature 0.1 and gets back `summary` (1–2 English sentences, even for Hindi/Hinglish mail), `category` (Academic, Admin, Deadline, Event or Other), `deadline` (`YYYY-MM-DD` or null) and `action_required`.
* **Graceful Fallback**: If the model server is unset, unreachable or returns invalid output, the email keeps its random-forest priority and the summary falls back to the start of the body, tagged "Summary unavailable".

### 3. Progressive 5-Email Chunked Sync
* **Live Dashboard Insertion**: Fetches IMAP mailboxes and processes them in parallel chunks of 5. As each chunk resolves, the emails instantly render on the dashboard list in real time, avoiding long loading screens.
* **Fail-Safe Persistence**: Saves progress to `localStorage` and `Firestore` after each chunk. If the model server fails partway through a sync, every chunk processed before it stays saved.

---

## 🛠️ Root Convenience Scripts

You can execute standard operations directly from the root of the project without changing directories:

### 💻 Frontend Web Application
* **Start Dev Server**: `npm run dev` (Runs on `http://localhost:8080/`)
* **Production Build**: `npm run build`
* **Preview Build**: `npm run preview`
* **Linting / Formatting**: `npm run lint` / `npm run format`

### 🐍 Python AI Agent Daemon
* **Install Python Dependencies**: `npm run backend:install`
* **Execute Python Worker**: `npm run backend:run`

---

## 📂 Folder Breakdown

### 💻 `frontend/`
A **Vite + TanStack Start** React web application.
* **Source Code**: Routes, CSS variables, icons, and state hooks live in [frontend/src/](frontend/src/).
* **Subprocess Bridge**: `webmail.functions.ts` handles spawning the virtual environment Python executable to run classification backend tasks.
* **Secrets Configuration**: Environment secrets live in `frontend/.env`.

### 🐍 `backend/`
The **Python Email AI Agent daemon** worker.
* **Main Script**: `backend/main.py` runs a continuous loop polling university webmails, loading the ML classifier, summarising with the self-hosted LLM, and syncing events.
* **Trained Model**: The unpickled RandomForest pipeline lives in `backend/models/random_forest_tfidf.joblib`.
* **Secrets Configuration**: Environment secrets live in `backend/.env`.

---

## 🚀 Setting Up & Launching Locally

1. **Clone and Install Frontend Dependencies**:
   ```bash
   npm install
   ```
2. **Set up Python Virtual Environment**:
   ```bash
   python3 -m venv .venv
   source .venv/bin/activate   # On Windows: .venv\Scripts\activate
   npm run backend:install
   ```
3. **Train the ML model**:
   ```bash
   python3 backend/train.py
   ```
4. **Point at the summarisation model**: copy `backend/.env.example` to `backend/.env` and set `LLM_BASE_URL` to your vLLM or llama.cpp server (for example `http://localhost:8000/v1`). Without it, emails are still classified, but summaries fall back to the start of the body.
5. **Run the backend tests** (no network or model server needed):
   ```bash
   cd backend && python3 -m unittest discover -s tests -v
   ```
6. **Launch Development Environment**:
   ```bash
   npm run dev
   ```

---

## 🌐 Production Hosting Guidelines

Mail Mind is designed as a **decoupled application** for production hosting. The frontend runs as a serverless web app on **Vercel**, and the Python intelligence engine runs as a web service + background polling daemon on **Render**.

---

### 1. 🐍 Python Backend (Render Web Service)

Deploy the `backend` folder to **Render** as a **Web Service**:

* **Root Directory:** `backend`
* **Build Command:** `pip install -r requirements.txt`
* **Start Command:** `python -m uvicorn api:app --host 0.0.0.0 --port $PORT`
* **Environment Variables on Render:**
  * `NEON_DATABASE_URL`: Connection string to your Neon PostgreSQL database (used for checking already processed email UIDs and logs).
  * `LLM_BASE_URL`: Base URL of the OpenAI-compatible server hosting the fine-tuned Gemma 3 4B (for example your Modal vLLM endpoint). Optional: `LLM_MODEL` (default `mailmind-gemma3-4b`), `LLM_API_KEY` (default `not-needed`), `LLM_TIMEOUT_SECONDS` (default `30`).
  * `IMAP_USER` / `IMAP_PASSWORD`: Credentials for the background continuous email polling loop. *(Leave empty if you want to disable background daemon polling and only allow manual user syncs on the website).*
  * `GOOGLE_CREDENTIALS_JSON_CONTENT`: A raw string of your `credentials.json` file. Allows Google Calendar integration without writing static credential files.
  * `GOOGLE_TOKEN_JSON_CONTENT`: A raw string of your generated `token.json` file. Allows background Google OAuth2 authentication in headless cloud environments (first run `python backend/calendar_sync.py --auth` locally to generate your token).

---

### 2. 💻 React Frontend (Vercel Web App)

Deploy the `frontend` folder to **Vercel** as a **Web Project**:

* **Root Directory:** `frontend`
* **Framework Preset:** Select **Other** (allows Nitro to configure Vercel output).
* **Build Command:** `npm run build`
* **Environment Variables on Vercel:**
  * `BACKEND_API_URL`: Set to your live Render backend URL (e.g. `https://mail-mind-agent.onrender.com`).
  * `NITRO_PRESET`: Set to `vercel`.


## Local Mail Mind on Apple Silicon

Use native arm64 Python 3.12+ and Node.js 22+. Allow about 10–15 GB of free
space for the one-time setup and downloaded model. Keep the Kaggle
`mailmind-final.zip` outside Git. Setup downloads the pretrained Gemma 3 4B
PT GGUF and a pinned Metal runtime, verifies their checksums, and converts
the supplied adapter. Drafted prompts and model calls use loopback during
daily use.

```sh
cd "$HOME/Desktop/mail_mind/Mail-Mind-Agent-git"
./scripts/setup-mac --model-only --archive "$HOME/Desktop/mail_mind/mailmind-final.zip"
./scripts/setup-mac --archive "$HOME/Desktop/mail_mind/mailmind-final.zip"
```

The first command is an optional standalone adapter check. Full setup repeats
the check and installs **Mail Mind.command** and **Stop Mail Mind.command** on
the Desktop. For subsequent standalone checks, use:

```sh
support="$HOME/Library/Application Support/Mail Mind"
"$support/venv/bin/python" backend/tests/smoke_local_model.py "$support/model.json"
```

Stop the app before the standalone check so it can use port 8766. After setup,
double-click **Mail Mind.command**. It opens the default browser at
`http://127.0.0.1:8080/`. Another launch opens the running instance.
Double-click **Stop Mail Mind.command** to stop the web, API, and model
processes. Logs are in the same Application Support folder.

Use the landing page’s sign-in action and enter your IITD webmail credentials.
Use the inbox Sync menu to fetch mail. Mail, summaries, preferences, and the
IMAP UID checkpoint are stored in `~/Library/Application Support/Mail Mind/mailmind.sqlite3`.
The existing sign-in flow keeps the password in the current browser tab’s
session for sync. Logging out clears it. Cached mail remains on this Mac.

Local mode is selected when building and starting the desktop app. Regular
`npm run dev` and the existing hosted configuration use the original path.
