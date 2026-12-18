# ClinicSync --- Multi-Agent Outpatient Clinic & Appointment Assistant

A research-oriented **Multi-Agent AI Outpatient Clinic & Appointment Assistant** built with **LangGraph**, **FastAPI**, **React (Vite + Tailwind CSS)**, and **SQLite**. The system combines a manual clinic booking web application with an intelligent multi-agent chatbot featuring **Supervisor routing**, **typed read-only SQL analytics**, **web search**, **Human-in-the-Loop (HITL) booking approvals**, **shared short-term/long-term episodic memory**, and a **full audit trail** for reproducible research evaluation.

---

## 1. Strict Architectural Rules (IDE / Coding Agent Guardrails)

> **IMPORTANT FOR AI CODING AGENTS (ANTIGRAVITY):** Read these constraints before generating or modifying any code. Do **NOT** deviate from these architectural decisions unless explicitly instructed by the developer.

1. **Single Shared LLM Instance:**
   - Use **one shared `gemini-3.1-flash-lite`** client configuration across all agents.
   - Differentiate agents strictly via **role-specific system prompts, tool bindings, and temperatures** (`temperature=0.0` for routing, SQL, and booking extraction).
   - Do **NOT** instantiate separate paid models or hardcode multi-account API key rotation.
2. **Structured Routing Only (No Keyword Matching):**
   - The Supervisor Agent **MUST** route using `llm.with_structured_output(RouteDecision)` (Pydantic `Literal[...]`) and return LangGraph `Command(goto=...)`.
   - **NEVER** use `if "book" in response` or regex/keyword parsing for agent routing.
   - Always enforce a `step_count` / `recursion_limit` cap (max 8 steps per turn) to prevent infinite loops.
3. **Strict Read/Write Database Separation:**
   - **Reads:** Use **typed, parameterized Python read tools** (e.g., `get_doctor_availability`, `get_clinic_stats`, `get_patient_appointments`) running on a **read-only SQLite URI connection** (`file:clinic.db?mode=ro`).
   - **Optional SQL Fallback:** If an ad-hoc analytical query is needed, restrict it strictly to single `SELECT` statements with a `LIMIT` cap and table allowlist.
   - **Writes:** **NEVER** allow the LLM to generate raw `INSERT`, `UPDATE`, `DELETE`, `DROP`, or `ALTER` SQL. All bookings, reschedules, cancellations, waitlist updates, and memory updates **MUST** execute through transactional Python/SQLAlchemy functions.
4. **Mandatory Human-in-the-Loop (HITL):**
   - Every state-changing booking/write action **MUST** pause via LangGraph `interrupt()` and wait for explicit user approval (`Command(resume=...)`) before committing to SQLite.
5. **Web Search Strategy:**
   - Primary: **Tavily** (`basic` depth to conserve free credits).
   - Fallback: **DuckDuckGo** (`DuckDuckGoSearchResults`) triggered automatically if Tavily fails or hits quota limits.
6. **Database & Synthetic Data:**
   - Use **SQLite** (via SQLAlchemy + `langgraph-checkpoint-sqlite` `SqliteSaver`). Do **NOT** introduce PostgreSQL, Docker, or Redis.
   - Use a deterministic Python seed script (`seed_db.py`) for synthetic outpatient data. Do **NOT** import raw Kaggle CSVs or real patient PHI.
7. **Clinical Safety & Scope:**
   - The assistant provides clinic navigation, scheduling, and general preparation info only—it does **NOT** diagnose or prescribe.
   - High-risk/emergency symptoms **MUST** trigger an immediate urgent-care escalation guardrail before normal routing and be logged in `audit_logs`.
   - Long-term episodic memory **MUST** update only after confirmed/completed actions—never from unconfirmed or hypothetical queries.

---

## 2. Tech Stack & System Overview

| Layer | Technology | Purpose |
| :--- | :--- | :--- |
| **Orchestration** | LangGraph (`StateGraph`, `Command`, `interrupt`, `SqliteSaver`) | Stateful multi-agent routing, short-term checkpoints, HITL pauses |
| **LLM & Tools** | LangChain (`langchain-google-genai`, `@tool`, Pydantic) | Shared `gemini-3.1-flash-lite` wrapper, structured output, tool schemas |
| **Web Search** | Tavily API (Primary) + DuckDuckGo (Backup) | General health prep, public guidelines, clinic policy retrieval |
| **Backend API** | FastAPI + Uvicorn + Pydantic | REST endpoints for chat, HITL resume, manual booking, admin & audit logs |
| **Database** | SQLite + SQLAlchemy | Clinic tables, episodic memory, audit logs, LangGraph checkpoints |
| **Frontend** | React (Vite) + Tailwind CSS | Chat interface, interactive HITL cards, manual booking UI, audit drawer |
| **Evaluation** | Python Eval Runner + Offline Judge (`Gemini 4 Hydrogen`) | Deterministic checks, LLM-as-a-judge, human calibration, ablations |

### Multi-Agent Roles
1. **Safety & Urgency Guardrail:** Pre-routing check for emergency red flags; immediately escalates to urgent-care guidance and logs the event.
2. **Supervisor / Orchestrator Agent:** Central router using Pydantic `RouteDecision` (`sql_analytics_agent`, `web_search_agent`, `booking_agent`, `FINISH`) and logging `reason` to `audit_logs`.
3. **SQL Analytics Agent:** Answers availability, schedule, and clinic statistics queries using typed read-only SQL tools.
4. **Medical Info & Web Search Agent:** Answers general prep/policy questions via Tavily (with DuckDuckGo fallback), clearly separating external web info from internal clinic records.
5. **Booking & Conflict Agent:** Handles slot booking, rescheduling, cancellation, and waitlist placement; proposes ranked alternatives on conflict and triggers `interrupt()` for HITL confirmation.
6. **Memory & Audit Layer:** Manages short-term working state (active slots/holds) and long-term episodic memory (confirmed user preferences), logging every route, tool call, latency, and approval decision.

---

## 3. Repository Structure

```text
outpatient-clinic-assistant/
├── README.md
├── .env.example                  # GEMINI_API_KEY, TAVILY_API_KEY, DB_PATH
├── backend/
│   ├── app/
│   │   ├── main.py               # FastAPI app entrypoint & CORS
│   │   ├── config.py             # Shared settings & LLM factory
│   │   ├── db/
│   │   │   ├── models.py         # SQLAlchemy models / DDL
│   │   │   ├── session.py        # Read-write & read-only (mode=ro) connections
│   │   │   └── seed_db.py        # Deterministic synthetic data generator
│   │   ├── agents/
│   │   │   ├── state.py          # LangGraph State TypedDict & RouteDecision
│   │   │   ├── guardrail.py      # Emergency triage & escalation node
│   │   │   ├── supervisor.py     # Structured output router node
│   │   │   ├── sql_agent.py      # Read-only analytics agent
│   │   │   ├── web_agent.py      # Tavily + DuckDuckGo agent
│   │   │   ├── booking_agent.py  # Booking, waitlist & HITL interrupt node
│   │   │   └── graph.py          # Compiled StateGraph with SqliteSaver
│   │   ├── tools/
│   │   │   ├── sql_read_tools.py # Parameterized SELECT tools + safe fallback
│   │   │   ├── booking_tools.py  # Transactional write/waitlist functions
│   │   │   ├── memory_tools.py   # Episodic memory read/update functions
│   │   │   └── web_tools.py      # Tavily primary + DuckDuckGo fallback + cache
│   │   └── routers/
│   │       ├── chat.py           # /chat, /chat/resume
│   │       ├── clinic.py         # /api/doctors, /api/slots, /api/appointments
│   │       └── admin.py          # /api/audit, /api/admin/seed-reset, /api/admin/shifts
│   └── requirements.txt
├── frontend/
│   ├── src/
│   │   ├── api/client.js         # Typed/structured API client + mock mode
│   │   ├── components/
│   │   │   ├── ChatWindow.jsx    # Multi-turn chat interface
│   │   │   ├── HitlCard.jsx      # Interactive Approve / Reject booking card
│   │   │   ├── AuditDrawer.jsx   # Live agent routing & tool trace inspector
│   │   │   ├── DoctorList.jsx    # Manual doctor & slot browser
│   │   │   └── AdminPanel.jsx    # Shift toggle, delay simulator, DB reset
│   │   └── App.jsx
│   └── package.json
└── evaluation/
    ├── scenarios/                # 40–100 scripted multi-turn JSON test journeys
    ├── run_eval.py               # Deterministic checks + ablation runner
    ├── run_judge.py              # Offline LLM-as-a-judge rubric scorer
    ├── human_calibration.csv     # 20–30 trace human verification sheet
    └── results/                  # Generated metrics, logs, and paper charts
```

---

## 4. Shared API Contract (Contract-First Integration)

Both teammates must adhere to these JSON contracts so Frontend and Backend development proceed in parallel without blockers.

- **`POST /chat`**
  - Request: `{ "thread_id": "str", "patient_id": "str", "message": "str" }`
  - Response: `{ "thread_id": "str", "status": "completed | awaiting_approval | escalated", "reply": "str", "pending_action": { ... } | null, "trace": [ ... ] }`
- **`POST /chat/resume`**
  - Request: `{ "thread_id": "str", "approved": true | false, "user_note": "str | null" }`
  - Response: `{ "thread_id": "str", "status": "completed", "reply": "str", "booking": { ... } | null }`
- **`GET /api/doctors?specialty=&date=`** — Returns doctors and open slots for manual UI.
- **`POST /api/appointments` & `DELETE /api/appointments/{id}`** — Manual booking and cancellation (tagged `created_by="manual"`).
- **`GET /api/audit?thread_id=`** — Returns `audit_logs` rows for the trace drawer and evaluation.
- **`POST /api/admin/seed-reset`** — Resets SQLite to the deterministic seed state for repeatable demos and benchmarks.

---

## 5. Phase-by-Phase Implementation Plan

### Member 1 (Umer) — Core Agentic Engine, Database & Backend APIs

#### Phase 1: Repository Setup, SQLite Schema & Deterministic Seed Data
- Initialize the `backend/` Python environment (`langgraph`, `langchain-google-genai`, `langchain-tavily`, `langchain-community`, `fastapi`, `uvicorn`, `sqlalchemy`, `pydantic`, `faker`).
- Create the SQLite schema in `backend/app/db/models.py`:
  - `patients` (`id`, `name`, `phone`, `language_pref`, `preferred_branch`)
  - `doctors` (`id`, `name`, `specialty`, `department`, `branch`, `consultation_fee`, `active`)
  - `doctor_shifts` (`id`, `doctor_id`, `date`, `start_time`, `end_time`, `status`)
  - `appointments` (`id`, `patient_id`, `doctor_id`, `shift_id`, `start_at`, `end_at`, `urgency`, `status`, `visit_reason`, `created_by`)
  - `waitlist` (`id`, `patient_id`, `doctor_id`, `specialty`, `desired_window`, `priority`, `status`)
  - `episodic_memory` (`id`, `patient_id`, `pref_key`, `pref_value`, `source`, `updated_at`)
  - `audit_logs` (`id`, `thread_id`, `patient_id`, `turn_no`, `supervisor_route`, `route_reason`, `agent_name`, `tool_name`, `sql_query_type`, `model_used`, `hitl_decision`, `latency_ms`, `timestamp`)
- Implement `session.py` with two helpers: standard read-write session and strict read-only URI connection (`file:clinic.db?mode=ro`).
- Build deterministic `seed_db.py` (fixed random seed) generating 15–25 doctors across 5–6 specialties, 2–4 weeks of shifts, 100+ synthetic patients, historical appointments (including no-shows/cancellations), and edge-case waitlist entries.

#### Phase 2: Typed Read Tools, Guarded SQL Fallback & Web Search
- Implement `sql_read_tools.py` with 4–5 parameterized Pydantic tools:
  - `get_doctor_availability(specialty, date, window)`
  - `get_clinic_stats(metric, specialty, date_from, date_to)`
  - `get_patient_appointments(patient_id, status)`
  - `get_waitlist_status(patient_id, specialty)`
- Add an optional guarded read-only SQL fallback tool (`run_readonly_sql`) that validates single `SELECT`-only syntax, enforces table allowlists, applies `LIMIT 50`, and executes on `mode=ro`.
- Implement `web_tools.py`: Tavily (`basic` depth) as primary search with automatic fallback to DuckDuckGo on error/rate-limit, plus a local JSON cache for repeatable test runs.
- Implement `booking_tools.py`: transactional booking, rescheduling, cancellation, overlap/double-booking prevention, and waitlist promotion functions.

#### Phase 3: LangGraph Core, Supervisor Routing & Safety Guardrail
- Create `config.py` with a single shared `gemini-3.1-flash-lite` factory and exponential backoff on HTTP `429`.
- Define `AgentState` and `RouteDecision` in `state.py`.
- Implement `guardrail.py` (pre-routing emergency symptom detector that escalates immediately and logs to `audit_logs`).
- Implement `supervisor.py` using `llm.with_structured_output(RouteDecision)` + `Command(goto=...)` + `step_count <= 8` cap.
- Wire `sql_agent.py`, `web_agent.py`, and `booking_agent.py` into `graph.py` with `SqliteSaver` checkpointing.

#### Phase 4: HITL `interrupt()`, Episodic Memory & Audit Logging
- Add LangGraph `interrupt()` inside `booking_agent.py` before any write tool executes, returning a structured `pending_action` payload.
- Handle `Command(resume=...)`: commit transaction if approved; cancel and suggest alternatives if rejected.
- Implement `memory_tools.py`: load patient preferences into context at session start, and write updates to `episodic_memory` **only** after confirmed bookings or explicit preference confirmations.
- Ensure every routing decision, tool invocation, fallback trigger, and HITL outcome writes a complete row to `audit_logs`.

#### Phase 5: FastAPI Endpoints & Integration Hardening
- Expose `/chat`, `/chat/resume`, `/api/doctors`, `/api/appointments`, `/api/audit`, `/api/admin/shifts`, and `/api/admin/seed-reset`.
- Add unit tests for read-only SQL enforcement, double-booking prevention, HITL blocking on reject, and seed-reset determinism.
- Support Member 2 during end-to-end UI integration and ablation configuration toggles (e.g., flags to disable memory or guardrails for paper ablations).

---

### Member 2 (Mutaf) — Frontend UI, Manual Clinic App & Evaluation Harness

#### Phase 1: React (Vite + Tailwind) Setup & Contract-First API Client
- Initialize the `frontend/` project with Vite and Tailwind CSS.
- Build `src/api/client.js` matching the Shared API Contract in Section 4.
- Include a toggleable **Mock Mode** so all UI components can be built and tested before Member 1 finishes the live LangGraph endpoints.
- Design the main 2-column / tabbed layout: **Clinic Portal (Manual)**, **AI Assistant (Chat)**, and **Admin / Audit View**.

#### Phase 2: Manual Clinic Booking & Doctor Availability UI
- Build `DoctorList.jsx` with specialty/date filters, slot cards, and doctor metadata (fee, branch, department).
- Build the manual booking modal and "My Appointments" list (book, view status, cancel) connected to `/api/doctors` and `/api/appointments`.
- Ensure manual bookings visually distinguish `created_by="manual"` vs. `created_by="agent"` so demos clearly prove shared SQLite state.

#### Phase 3: Agentic Chatbot UI, Interactive HITL Cards & Audit Drawer
- Build `ChatWindow.jsx` supporting multi-turn conversations, `thread_id` persistence, patient selector (to test episodic memory across sessions), and urgent-care escalation banners.
- Build `HitlCard.jsx`: renders whenever `/chat` returns `status: "awaiting_approval"`, displaying exact doctor, slot, and action details with **[Approve]** and **[Reject]** buttons wired to `/chat/resume`.
- Build `AuditDrawer.jsx`: a collapsible side panel fetching `/api/audit?thread_id=...` to display supervisor routes, `route_reason`, tools called, latency, and HITL status in real time.

#### Phase 4: Receptionist / Admin Panel & End-to-End Integration
- Build `AdminPanel.jsx` with controls to toggle doctor shifts, simulate a doctor delay/cancellation (to test conflict & waitlist flows), and trigger `/api/admin/seed-reset`.
- Switch `client.js` from Mock Mode to Member 1's live FastAPI backend and run full end-to-end integration tests across all user journeys (stats lookup, web search, HITL approve, HITL reject, emergency escalation, and cross-session memory recall).

#### Phase 5: Hybrid Evaluation Harness, Ablations & Research Paper Artifacts
- Author **40–100 scripted multi-turn test scenarios** in `evaluation/scenarios/` covering:
  - SQL availability & clinic stats (ground-truth checked)
  - Web search prep/policy queries
  - Multi-turn booking with slot changes & conflicts
  - HITL approval & rejection enforcement
  - Cross-session episodic memory recall
  - Emergency red-flag escalations
- Build `run_eval.py` to reset the DB before each run and compute **deterministic metrics**:
  - Supervisor routing accuracy, `SELECT`-only safety rate, exact SQL stat match, HITL compliance rate, memory recall accuracy, task completion rate, and latency.
- Run **3 Ablation Configurations** on the identical test suite:
  1. **Baseline** (No Episodic Memory / No Audit Guardrail)
  2. **Memory-Enabled** (Short-Term + Long-Term Memory)
  3. **Full System** (Memory + Strict Read/Write & HITL Guardrails)
- Build `run_judge.py` using a separate stronger judge model (`Gemini 4 Hydrogen`, low temperature, 1–5 single-dimension rubric for grounding, coherence, helpfulness, and safety) on a curated subset.
- Conduct the **Human Calibration Check** (`human_calibration.csv`, 20–30 traces scored manually by both teammates) to report judge-human agreement and generate final tables/charts for the research paper.

---

## 6. Quick Start (Local Development)

```bash
# 1. Clone & configure environment
cp .env.example .env
# Add GEMINI_API_KEY and TAVILY_API_KEY to .env

# 2. Backend setup (Member 1)
cd backend
python -m venv venv && source venv/bin/activate  # Windows: venv\Scripts\activate
pip install -r requirements.txt
python -m app.db.seed_db
uvicorn app.main:app --reload --port 8000

# 3. Frontend setup (Member 2)
cd frontend
npm install
npm run dev
```

## 7. Git & Collaboration Workflow
- **`main`**: Always stable and demo-ready.
- **`member1/*` branches**: LangGraph, SQLite, tools, and FastAPI work.
- **`member2/*` branches**: React UI, admin panel, and `evaluation/` scripts.
- **Sync Checkpoints:**
  1. Lock API JSON contracts after Phase 1.
  2. Joint HITL approve/reject integration test after Phase 4.
  3. Joint 20–30 trace human calibration review during Phase 5.