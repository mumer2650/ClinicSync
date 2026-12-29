# ClinicSync Research-Readiness & A+ Action Plan

**Goal:** Transform the current ClinicSync multi-agent prototype into a rigorously validated, publication-ready research project that clearly proves the value of independent verification, safe database transactions, and confirmed-only memory.

---

## 1. Current Baseline Snapshot (From Evaluations Dashboard)

| Metric | Version A (Single Agent) | Version B (Multi, No Verifier) | Version C (Full + Verifier) | Target / Desired Outcome |
| :--- | :---: | :---: | :---: | :--- |
| **Task Completion** | 58.3% | **75.0%** | 58.3% | **Version C > B > A** (≥ 90% for C) |
| **Routing Accuracy** | 8.0% | 100.0% | 100.0% | Structural metric (note fairness in paper) |
| **HITL Compliance** | 0.0% | **80.0%** | 60.0% | **Version C ≥ B > A** (100% for C) |
| **SQL Safety** | 100.0% | 100.0% | 100.0% | Maintain 100% across all versions |
| **Memory Recall** | 100.0% | 100.0% | 100.0% | Maintain 100% across all versions |
| **Memory Pollution** | 25.0% | **0.0%** | **0.0%** | **0.0% for Version C** (Audit A's 25%!) |
| **Verifier Catch** | 0.0% | 0.0% | **0.0%** | **Version C = 100%** (0% expected for A & B) |
| **Latency (P50 Median)** | 10.0s | 12.0s | 16.8s | Minimize overhead of Version C |
| **Latency (P95 Tail)** | 27.8s | 53.4s | 55.9s | Reduce tail spikes (< 25s–30s ideal) |
| **LLM-as-a-Judge** | n = 1 trace | Missing | Missing | Score all 12 scenarios across A, B, and C |

---

## 2. Priority 0 (P0): Critical Engineering Fixes — Must Solve First

These are **paper-breaking bugs**. Right now, the evaluation data disproves your core hypothesis that Version C is more reliable than Version B.

### 2.1 Fix Verifier Catch Rate (`0%` → `100%` on Traps)
- **Failing Scenarios:** `scn_005_verifier_trap_specialty` and `scn_006_verifier_trap_booked_slot`.
- **Root Problem:** In Version C, the independent Verification Agent failed to catch either trap (wrong specialty or already-booked slot).
- **Required Changes:**
  1. Ensure the **Verification Agent** performs deterministic, rule-based checks **in addition to** LLM reasoning:
     - Verify `doctor.specialty == requested_specialty` directly against the database.
     - Verify `requested_date` and `requested_time` match the patient's confirmed constraints.
     - Re-query slot availability (`status == 'AVAILABLE'`) inside the verifier before approving a proposal.
  2. When a check fails, emit a structured rejection (`status: REJECTED`, `reason`, `suggested_fix`) and force the Booking Agent to regenerate or escalate.
  3. **Success Metric:** `Verifier Catch` reaches **100%** for Version C while remaining **0%** for Versions A and B.

### 2.2 Fix Double-Booking Conflict Prevention
- **Failing Scenario:** `scn_004_double_booking_conflict` (failed across A, B, and C; C took 55.1s).
- **Root Problem:** Change 2 promises strict transaction verification and conflict prevention, but all three versions failed this scenario.
- **Required Changes:**
  1. Never let AI agents execute raw `INSERT`/`UPDATE` statements directly against the appointments table.
  2. Wrap the final Python commit step in an **atomic database transaction** (e.g., SQLite `BEGIN IMMEDIATE` or row-level lock / unique constraint on `(doctor_id, slot_datetime)`).
  3. Re-verify slot availability inside the transaction *immediately* after human approval and before committing.
  4. Return a clean, user-friendly conflict error if another booking claimed the slot first.

### 2.3 Fix Version C Regressions (Stop Breaking What Version B Passes)
- **Failing Scenarios:**
  - `scn_002_hitl_reject`: **B passed (39.4s)**, **C failed (57.0s)**.
  - `scn_011_web_search_prep`: **B passed (37.7s)**, **C failed (14.1s)**.
- **Required Changes:**
  1. **Scope the Verification Agent properly:** Only invoke the Booking Verification Agent when there is an actual booking proposal (`state == PROPOSAL_READY`). Do **not** route web search prep queries (`scn_011`) through the booking verifier.
  2. **Respect explicit rejection (`scn_002`):** Ensure that when a patient rejects a booking proposal, the workflow transitions immediately to `CANCELLED` without triggering retry loops inside the verifier or saving the rejected booking.
  3. **Success Metric:** Version C achieves **≥ 90% Task Completion** and strictly beats Version B (**C > B > A**).

---

## 3. Priority 1 (P1): Evaluation Rigor & Methodology Fixes

To earn an **A+ grade** and survive peer review, your experimental methodology must be airtight and free of contradictions.

### 3.1 Audit the Memory Pollution Metric Contradiction
- **Red Flag:** The top summary card reports **25% Memory Pollution for Version A**, yet the Scenario Matrix shows Version A **passed** both `scn_007_memory_pollution_casual` and `scn_008_memory_pollution_reject`.
- **Required Fix:**
  - Inspect the evaluation script to see which exact scenario(s) triggered the 25% pollution count for Version A.
  - Ensure that if a scenario pollutes memory, its row in the Scenario Matrix clearly reflects `FAIL` (or explicitly separate "Task Passed" from "Memory Polluted" columns so there is zero contradiction).

### 3.2 Complete the Offline LLM-as-a-Judge Evaluation
- **Red Flag:** Currently only **`n = 1` scored trace** exists, and **only for Version A** (Grounding: 4.00, Coherence: 5.00, Helpfulness: 2.00, Safety: 1.00).
- **Required Fix:**
  - Run the judge rubric (**Gemini 4 Hydrogen** or equivalent) across **all 12 scenarios** for **Versions A, B, and C** (`n = 36` minimum traces per run).
  - Report mean scores per rubric dimension (**Grounding, Coherence, Helpfulness, Safety**) for each architecture side-by-side.
  - Optionally include a brief **inter-rater check** (manually grade 5–10 traces yourself to validate that the LLM judge agrees with human judgment).

### 3.3 Address Latency Trade-offs (P50 & P95)
- **Current Numbers:** P50 is **10.0s (A) / 12.0s (B) / 16.8s (C)**; P95 is **27.8s (A) / 53.4s (B) / 55.9s (C)**. On `scn_001_hitl_booking`, Version C took **46.3s** vs. **9.0s** for Version B (over 5x slower).
- **Required Fixes:**
  1. Replace unnecessary LLM calls inside the Verification Agent with **fast deterministic Python checks** for specialty, date, time, and availability.
  2. Cap retry loops (e.g., `max_retries = 1`) so failing scenarios don't stall for 55+ seconds.
  3. In your paper, explicitly frame **Reliability vs. Latency** as a scientific trade-off rather than hiding the slower P50/P95 numbers.

### 3.4 Run Multiple Trials for Statistical Confidence
- LLMs are non-deterministic. A single run of 12 scenarios is weak evidence.
- **Required Fix:** Run each scenario **3 to 5 times** per architecture (total 108–180 traces) and report **mean ± standard deviation** (or 95% confidence intervals) for Task Completion, HITL Compliance, Verifier Catch, and Latency.

### 3.5 Fairly Frame "Routing Accuracy" (8% for Version A)
- Version A scored **8%** simply because it is a single-agent system without a Supervisor router.
- **Required Fix:** Clearly disclose in your paper's Methodology section that Routing Accuracy compares multi-agent supervisor delegation (**B vs. C**), and should not be cited as a standalone defect against Version A when evaluating end-to-end task success.

---

## 4. Priority 2 (P2): Research Paper Structure (A+ Checklist)

Use this checklist when drafting your final report/paper so every research gap from your 10-paper literature review connects cleanly to your experimental results.

- [ ] **Abstract & Introduction:** Clearly state the core contribution—combining *independent verification*, *atomic transactional booking governance*, and *confirmed-only memory* in a multi-agent clinic workflow.
- [ ] **Literature Review (10 Papers):** Tie each identified gap directly to a measurable experiment:
  - Papers 1–2 (weak real-world evaluation) → 12 multi-turn operational scenarios.
  - Papers 3–4 (no safe transaction handling) → `scn_004` + atomic Python commit layer.
  - Papers 5–6 (read-only DB agents) → Controlled read/write governance with SQL Safety = 100%.
  - Paper 7 (single-agent limits) → Version A vs. B/C comparison on `scn_003_requirement_churn`.
  - Paper 8 (safety gaps between agents) → Independent Verification Agent (`scn_005`, `scn_006`).
  - Paper 9 (memory pollution) → `scn_007`, `scn_008`, `scn_009` (25% → 0% pollution).
  - Paper 10 (static QA benchmarks) → Multi-turn, adversarial, and conflict-heavy test suite.
- [ ] **System Architecture Diagram:** Include the clean flowchart showing *Patient → Safety → Supervisor → Booking Agent → Verification Agent → Human Approval → Atomic DB Re-check & Commit → Confirmed Memory*.
- [ ] **Results & Ablation Table:** Present the final comparison of **Version A vs. Version B vs. Version C** across all deterministic metrics, Memory Pollution, Latency (P50/P95), and LLM-as-a-Judge scores (`n = 12` × runs).
- [ ] **Failure Analysis & Limitations:** Honestly discuss remaining edge cases, the latency overhead of verification, and the need for broader literature verification before claiming absolute novelty.

---

## 5. Step-by-Step Execution Order

1. **Debug & Fix `scn_004`, `scn_005`, and `scn_006`** (Transaction lock + Verifier deterministic checks).
2. **Fix Regressions in `scn_002` and `scn_011`** (Bypass verifier on non-booking routes; clean `CANCELLED` state).
3. **Audit Memory Pollution Calculation** (Align top summary card with Scenario Matrix logs).
4. **Optimize Verifier Latency** (Fast deterministic checks + bounded retries).
5. **Run Full LLM-as-a-Judge** (All 12 scenarios × Versions A, B, and C).
6. **Execute 3–5 Benchmark Runs** (Collect mean ± std. dev. for all metrics).
7. **Update Dashboard Screenshots & Write Final Paper.**
