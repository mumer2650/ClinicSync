# ClinicSync — Voice Agent Implementation Plan (Option 1: Browser-Native)

**Architecture Approach:** Pure Frontend Voice Wrapper using the **Web Speech API** (`SpeechRecognition` for Speech-to-Text + `window.speechSynthesis` for Text-to-Speech).

**Cost:** 100% Free (zero API keys, zero quota usage, zero backend dependencies).

**Target Browser:** Google Chrome & Microsoft Edge (Desktop & Android). `http://localhost:5173` is treated as a secure context by Chrome, so microphone access works locally without HTTPS.

---

## 1. Core Architectural Rule (Zero Backend Changes)

The Voice Agent **must not** bypass or modify the FastAPI / LangGraph backend. Instead, it wraps the existing `POST /chat` pipeline:

```text
User Speaks ──▶ Browser SpeechRecognition (STT) ──▶ Existing POST /chat
                                                          │
                                       (Guardrail → Supervisor → Tools → Verifier)
                                                          │
User Hears  ◀── Browser speechSynthesis (TTS)   ◀── Agent Reply + HITL Card
```

* **Full Research Integrity Preserved:** Every voice turn still goes through the Safety Guardrail, Supervisor `RouteDecision`, Hybrid Verifier, Confirmed-Only Memory, and `audit_logs` telemetry.
* **Non-Blocking UI:** The text reply, Agent Trace, and any HITL Approve/Reject card render immediately when `POST /chat` returns—the UI never waits for audio playback.
* **Expected Extra Latency:** ~0.5 to 1.0 second total (STT transcribes live while speaking; OS TTS starts almost instantly).

---

## 2. UI / UX Specification (Clinical Teal Design System)

### 2.1 AI Assistant Header Controls
* Add a **Voice Mode** toggle pill next to the active Architecture Mode pill (`Version C · Full + Verifier`):
  * **OFF (Default):** `bg-white text-slate-600 border border-slate-200` with a muted speaker/mic icon.
  * **ON:** `bg-teal-50 text-teal-800 border border-teal-200 font-medium` with an active speaker icon (`Voice Mode: On`).
* If `SpeechRecognition` is unsupported in the user's browser, hide or disable the toggle with a tooltip: *"Voice Mode requires Chrome or Edge."*

### 2.2 Chat Input Bar (Microphone Control)
* Add a circular **Mic Button** inside the chat input bar (next to the Send button):
  * **Idle:** `bg-slate-100 text-slate-600 hover:bg-teal-50 hover:text-teal-700`
  * **Listening:** `bg-rose-50 text-rose-600 border border-rose-200 animate-pulse`
* **Live Interim Transcript:** While the user is speaking, stream the interim recognized text directly into the chat input box so the user sees real-time feedback.
* **Disabled During HITL:** Keep the Mic button disabled whenever a `HitlCard` is awaiting Approve/Reject, matching the text input behavior.

### 2.3 Speaking Indicator & Barge-In Control
* While the agent is speaking, show a compact **`Speaking... [Stop]`** pill in the chat header or on the latest assistant message bubble.
* Clicking **Stop**, clicking the **Mic Button**, or sending a new text message immediately calls `window.speechSynthesis.cancel()` to interrupt playback cleanly.

---

## 3. Frontend Hook Specification (`frontend/src/hooks/useVoiceAgent.js`)

Encapsulate all browser speech logic in a single reusable React hook so `ChatWindow.jsx` stays clean.

### 3.1 Exposed Hook Interface
```javascript
const {
  isSupported,        // boolean: SpeechRecognition & speechSynthesis available
  voiceMode,          // boolean: master toggle for voice conversation
  setVoiceMode,       // (bool) => void
  isListening,        // boolean: microphone actively capturing speech
  isSpeaking,         // boolean: TTS currently playing audio
  interimTranscript,  // string: live partial speech text
  voiceError,         // string | null: user-friendly error message
  startListening,     // () => void
  stopListening,      // () => void
  speak,              // (text: string) => void
  stopSpeaking,       // () => void
} = useVoiceAgent({ onFinalTranscript });
```

### 3.2 Speech-to-Text (STT) Rules
* Initialize using `const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition`.
* Configuration:
  * `recognition.lang = "en-US"`
  * `recognition.continuous = false` (stops automatically when the user finishes a sentence)
  * `recognition.interimResults = true` (enables live text preview)
* **On Final Result:** Call `onFinalTranscript(finalText)` which automatically submits the message to `POST /chat` when `voiceMode` is active.
* **Error Handling:** Map browser error codes cleanly without crashing:
  * `not-allowed` → *"Microphone permission denied. Please allow mic access in Chrome."*
  * `no-speech` → *"No speech detected. Try speaking again."*
  * `network` → *"Speech recognition network error. Please try again."*

### 3.3 Text-to-Speech (TTS) & Mandatory Chrome Quirk Fixes
Chrome has 4 well-known Web Speech API quirks that **must** be handled in `useVoiceAgent.js`:

1. **Fix the ~15-Second Cut-Off (Sentence Chunking):**
   * Chrome's online `"Google ..."` voices can silently stop mid-utterance after ~15 seconds.
   * Split cleaned text into sentences (`text.match(/[^.!?]+[.!?]+|[^.!?]+$/g)`) and queue each sentence as its own `SpeechSynthesisUtterance`.
2. **Prevent Stuck Speech Queue:**
   * Always call `window.speechSynthesis.cancel()` right before starting a new `speak()` call, and inside a `useEffect` cleanup on component unmount.
3. **Reliable Voice Loading (`onvoiceschanged`):**
   * `window.speechSynthesis.getVoices()` often returns `[]` on initial mount in Chrome.
   * Listen to `window.speechSynthesis.onvoiceschanged` to cache available voices, preferring a clear English voice (e.g., `Google US English`, `Microsoft Aria`, or the default `en-US` system voice).
4. **User-Gesture Audio Unlock:**
   * Chrome blocks audio until a user clicks the page. Toggling **Voice Mode** ON or clicking the **Mic Button** satisfies this requirement naturally.

### 3.4 Speech Text Sanitizer (`cleanTextForSpeech(rawText)`)
Before passing an agent reply to `speak()`, strip markdown and shorten dense data:
* Remove markdown syntax (`**`, `*`, `` ` ``, `#`, `[link](url)`).
* Replace bullet lists and pipe tables (`| ... |`) with natural pauses or a concise spoken summary (e.g., *"I have displayed the full schedule table on your screen."*).
* Cap spoken output to ~3–4 sentences so the voice feels snappy like a real receptionist.

---

## 4. Safety, HITL & Escalation Behavior

* **HITL Booking Proposals (`status === "awaiting_approval"`):**
  * **Never auto-approve via voice.** The user must still click **Approve** or **Reject** on `HitlCard.jsx` to preserve ClinicSync's deterministic HITL governance.
  * When `pending_action` is present, speak a concise prompt:
    > *"I found an open slot with [Doctor Name] on [Date] at [Time]. Please click Approve or Reject on your screen to confirm."*
* **Emergency Escalations (`status === "escalated"`):**
  * If Voice Mode is ON, immediately speak the urgent-care warning clearly while the red emergency banner renders on screen.
* **Post-Approval Confirmation (`/chat/resume`):**
  * If Voice Mode is ON when the user clicks Approve or Reject, speak the resulting confirmation or alternative slot summary.

---

## 5. Files to Create & Edit

| Action | File Path | Responsibility |
| :--- | :--- | :--- |
| **Create** | `frontend/src/hooks/useVoiceAgent.js` | STT (`SpeechRecognition`), TTS (`speechSynthesis`), Chrome quirk fixes, and markdown sanitizer. |
| **Edit** | `frontend/src/components/ChatWindow.jsx` | Add Voice Mode header toggle, Mic button with listening pulse, `Speaking... [Stop]` badge, and auto-speak on new assistant replies when `voiceMode === true`. |

*(No backend files, database tables, or API schemas need to be modified.)*

---

## 6. Verification Checklist (Acceptance Criteria)

- [ ] **Voice Mode Toggle:** Turning Voice Mode OFF ensures the assistant stays completely silent; turning it ON enables spoken replies.
- [ ] **Live Transcription:** Clicking the Mic button in Chrome captures speech, shows interim text live, and submits cleanly to `POST /chat`.
- [ ] **Long Reply Stability:** A multi-sentence response (e.g., ECG prep instructions from Web Search) plays completely without cutting off at 15 seconds.
- [ ] **Barge-In / Stop:** Clicking **Stop** or clicking the **Mic** mid-sentence immediately silences TTS.
- [ ] **HITL Integrity:** Booking via voice still pauses at `interrupt()`, renders `HitlCard.jsx`, and requires a manual click on Approve/Reject.
- [ ] **Zero Backend Regression:** All existing text chat, Architecture Mode switching (A/B/C), and Agent Trace features continue working identically.