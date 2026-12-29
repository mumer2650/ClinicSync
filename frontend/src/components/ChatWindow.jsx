import { useCallback, useEffect, useRef, useState } from "react";
import apiClient, { ApiClientError } from "../api/client";
import { formatDateTimeLabel } from "../api/constants";
import HitlCard from "./HitlCard";
import useVoiceAgent from "../hooks/useVoiceAgent";
import FormattedMessage from "./ui/FormattedMessage";
import { BentoCard, IconBadge, OriginPill, StatusPill } from "./ui/Primitives";

const ARCH_MODE_LABELS = {
  full: "Version C · Full + Verifier",
  multi_no_verify: "Version B · Multi (No Verifier)",
  single_agent: "Version A · Single Agent",
};

const STARTER_CHIPS = [
  "Book a cardiologist tomorrow morning",
  "Which doctor has the most open slots?",
  "What are the prep instructions for an ECG?",
];

/**
 * ChatWindow — Production multi-turn AI Assistant interface backed by
 * POST /chat and POST /chat/resume, with interactive HITL approval cards,
 * alternative slot quick-selection, urgent-care escalation banners, and
 * cross-session episodic memory awareness.
 */
export default function ChatWindow({
  threadId,
  patient,
  queuedPrompt,
  onConsumeQueuedPrompt,
  onNewThread,
  auditDrawerOpen,
  onToggleAuditDrawer,
  onTraceUpdated,
  onClinicDataMutated,
}) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [escalatedBanner, setEscalatedBanner] = useState(null);
  const [chatError, setChatError] = useState(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [configFlags, setConfigFlags] = useState({
    architecture_mode: "full",
    use_memory: true,
    use_guardrail: true,
    use_hitl: true,
  });

  const scrollEndRef = useRef(null);
  const settingsRef = useRef(null);
  const inFlightRef = useRef(false);
  const lastQueuedPromptRef = useRef("");
  const sendMessageRef = useRef(null);

  const {
    isSupported: voiceSupported,
    voiceMode,
    setVoiceMode,
    isListening,
    isSpeaking,
    interimTranscript,
    voiceError,
    clearVoiceError,
    startListening,
    stopListening,
    speak,
    stopSpeaking,
  } = useVoiceAgent({
    onFinalTranscript: (finalText) => {
      if (sendMessageRef.current) {
        sendMessageRef.current(finalText);
      }
    },
  });

  const hasPendingHitl = messages.some(
    (m) => m.pendingAction && m.hitlState === "pending"
  );

  // Reset conversation transcript and stop any audio when threadId or patient changes
  useEffect(() => {
    stopSpeaking();
    stopListening();
    setMessages([]);
    setEscalatedBanner(null);
    setChatError(null);
  }, [threadId, patient?.id, stopSpeaking, stopListening]);

  // Auto-scroll to latest message
  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending]);

  // Close settings popover on outside click
  useEffect(() => {
    if (!settingsOpen) return;
    const handler = (e) => {
      if (settingsRef.current && !settingsRef.current.contains(e.target)) {
        setSettingsOpen(false);
      }
    };
    window.addEventListener("mousedown", handler);
    return () => window.removeEventListener("mousedown", handler);
  }, [settingsOpen]);

  const sendMessage = useCallback(
    async (rawText) => {
      const text = (rawText || "").trim();
      if (!text || !patient?.id || sending || resuming || hasPendingHitl || inFlightRef.current) {
        return;
      }

      inFlightRef.current = true;
      stopSpeaking();
      setChatError(null);
      setInput("");
      const userMsgId = `u_${Date.now()}`;
      setMessages((prev) => [
        ...prev,
        {
          id: userMsgId,
          role: "user",
          content: text,
          timestamp: new Date().toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          }),
        },
      ]);

      setSending(true);
      try {
        const res = await apiClient.sendChat({
          thread_id: threadId,
          patient_id: patient.id,
          message: text,
          config_flags: configFlags,
        });

        const primaryRoute =
          res.trace && res.trace.length > 0
            ? [...res.trace]
                .reverse()
                .find((row) => row.supervisor_route)?.supervisor_route || null
            : null;

        if (res.status === "escalated") {
          setEscalatedBanner(res.reply);
        }

        if (voiceMode) {
          if (res.status === "awaiting_approval" && res.pending_action) {
            const p = res.pending_action;
            if (p.action_type === "cancel_appointment") {
              speak(
                `Please confirm cancelling appointment number ${p.existing_appointment_id || ""} by clicking Approve or Reject on your screen.`
              );
            } else if (p.action_type === "join_waitlist") {
              speak(
                `I prepared a waitlist request for ${p.specialty || "the clinic"}. Please click Approve or Reject on your screen to confirm.`
              );
            } else {
              const slotLabel = p.start_at
                ? formatDateTimeLabel(p.start_at, p.end_at)
                : "your requested time";
              speak(
                `I found an open slot with ${p.doctor_name || "the doctor"} on ${slotLabel}. Please click Approve or Reject on your screen to confirm.`
              );
            }
          } else if (res.reply) {
            speak(res.reply);
          }
        }

        setMessages((prev) => [
          ...prev,
          {
            id: `a_${Date.now()}`,
            role: "assistant",
            content: res.reply,
            status: res.status,
            route: primaryRoute,
            turnNo: res.turn_no,
            pendingAction:
              res.status === "awaiting_approval" ? res.pending_action : null,
            hitlState:
              res.status === "awaiting_approval" ? "pending" : undefined,
            timestamp: new Date().toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            }),
          },
        ]);

        onTraceUpdated?.(res.trace || []);
        if (
          res.status === "completed" &&
          res.trace?.some((t) => t.sql_query_type === "WRITE")
        ) {
          onClinicDataMutated?.();
        }
      } catch (err) {
        const isApiErr = err instanceof ApiClientError;
        if (isApiErr && (err.code === "LLM_TIMEOUT" || err.code === "RATE_LIMIT")) {
          const content =
            err.code === "LLM_TIMEOUT"
              ? "⚠️ **The Gemini AI model is temporarily slow or unresponsive.**\n\nPlease retry your message in a few seconds, or use the **Clinic Portal** tab to browse doctors and book manually."
              : "⚠️ **The Gemini API rate limit was reached.**\n\nPlease wait a few seconds and send your message again.";
          setMessages((prev) => [
            ...prev,
            {
              id: `err_${Date.now()}`,
              role: "assistant",
              content,
              status: "completed",
              timestamp: new Date().toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
              }),
            },
          ]);
        } else {
          setChatError(
            isApiErr
              ? `[${err.code}] ${err.message}`
              : err?.message || "Failed to send message to ClinicSync AI."
          );
        }
      } finally {
        inFlightRef.current = false;
        setSending(false);
      }
    },
    [
      patient?.id,
      sending,
      resuming,
      hasPendingHitl,
      threadId,
      configFlags,
      voiceMode,
      speak,
      stopSpeaking,
      onTraceUpdated,
      onClinicDataMutated,
    ]
  );

  useEffect(() => {
    sendMessageRef.current = sendMessage;
  }, [sendMessage]);

  // Automatically dispatch a prompt handed off from the Clinic Portal quick bar (StrictMode-safe)
  useEffect(() => {
    if (!queuedPrompt) {
      lastQueuedPromptRef.current = "";
      return;
    }
    if (
      patient?.id &&
      !sending &&
      !hasPendingHitl &&
      !inFlightRef.current &&
      lastQueuedPromptRef.current !== queuedPrompt
    ) {
      lastQueuedPromptRef.current = queuedPrompt;
      const promptToSend = queuedPrompt;
      onConsumeQueuedPrompt?.();
      sendMessage(promptToSend);
    }
  }, [
    queuedPrompt,
    patient?.id,
    sending,
    hasPendingHitl,
    onConsumeQueuedPrompt,
    sendMessage,
  ]);

  const handleHitlDecision = async (messageId, approved, userNote) => {
    setResuming(true);
    setChatError(null);

    try {
      const res = await apiClient.resumeChat({
        thread_id: threadId,
        approved,
        user_note: userNote,
      });

      // Mark the HITL card resolved in history
      setMessages((prev) => [
        ...prev.map((m) =>
          m.id === messageId
            ? { ...m, hitlState: approved ? "approved" : "rejected" }
            : m
        ),
        {
          id: `r_${Date.now()}`,
          role: "assistant",
          content: res.reply,
          status: res.status,
          route: "booking_agent",
          booking: res.booking || null,
          alternatives: res.alternatives || [],
          timestamp: new Date().toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          }),
        },
      ]);

      onTraceUpdated?.();
      if (voiceMode && res.reply) {
        speak(res.reply);
      }
      if (approved) {
        onClinicDataMutated?.();
      }
    } catch (err) {
      if (err instanceof ApiClientError && err.code === "SLOT_CONFLICT") {
        const alts = err.details?.alternatives || [];
        setMessages((prev) => [
          ...prev.map((m) =>
            m.id === messageId ? { ...m, hitlState: "rejected" } : m
          ),
          {
            id: `c_${Date.now()}`,
            role: "assistant",
            content: err.message,
            status: "completed",
            route: "booking_agent",
            alternatives: alts,
            timestamp: new Date().toLocaleTimeString([], {
              hour: "2-digit",
              minute: "2-digit",
            }),
          },
        ]);
      } else {
        setChatError(
          err instanceof ApiClientError
            ? `[${err.code}] ${err.message}`
            : err?.message || "Failed to resume booking approval."
        );
      }
      onTraceUpdated?.();
    } finally {
      setResuming(false);
    }
  };

  const handlePickAlternative = (alt) => {
    const prompt = `Please book ${alt.doctor_name || "the doctor"} on ${alt.start_at.slice(
      0,
      10
    )} at ${alt.start_at.slice(11, 16)} instead.`;
    sendMessage(prompt);
  };

  return (
    <BentoCard padding="p-0" className="flex h-[680px] flex-col overflow-hidden">
      {/* Chat Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-6 py-4">
        <div className="flex items-center gap-3 min-w-0">
          <IconBadge tone="violet">
            <svg
              className="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M13 10V3L4 14h7v7l9-11h-7z"
              />
            </svg>
          </IconBadge>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[15px] font-semibold tracking-tight text-slate-900">
                ClinicSync AI Assistant
              </h2>
              <StatusPill tone="indigo">
                {ARCH_MODE_LABELS[configFlags.architecture_mode] || "Version C · Full + Verifier"}
              </StatusPill>
              <button
                type="button"
                disabled={!voiceSupported}
                onClick={() => {
                  if (voiceMode) {
                    stopSpeaking();
                    stopListening();
                    setVoiceMode(false);
                  } else {
                    setVoiceMode(true);
                  }
                }}
                title={
                  !voiceSupported
                    ? "Voice Mode requires Chrome or Edge."
                    : voiceMode
                      ? "Disable Voice Mode"
                      : "Enable Voice Mode (spoken replies)"
                }
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${
                  voiceMode
                    ? "border-teal-200 bg-teal-50 text-teal-800"
                    : "border-slate-200 bg-white text-slate-600 hover:border-teal-200 hover:text-teal-700"
                }`}
              >
                <svg
                  className="h-3 w-3"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M11 5L6 9H2v6h4l5 4V5zM15.54 8.46a5 5 0 010 7.07M19.07 4.93a10 10 0 010 14.14"
                  />
                </svg>
                {voiceMode ? "Voice Mode: On" : "Voice Mode"}
              </button>
              {isSpeaking && (
                <button
                  type="button"
                  onClick={stopSpeaking}
                  className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-[11px] font-medium text-amber-800 transition hover:bg-amber-100"
                >
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-500" />
                  Speaking... Stop
                </button>
              )}
            </div>
            <p className="truncate text-xs text-slate-400">
              {patient ? `${patient.name} (${patient.id})` : "Select a patient"} ·{" "}
              <span className="font-mono text-[11px]">{threadId}</span>
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {/* Runtime Safety/Memory Settings Popover */}
          <div className="relative" ref={settingsRef}>
            <button
              type="button"
              onClick={() => setSettingsOpen((prev) => !prev)}
              title="Agent runtime settings"
              className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-slate-100 text-slate-500 transition hover:bg-slate-200/70 hover:text-slate-900"
            >
              <svg
                className="h-3.5 w-3.5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4"
                />
              </svg>
            </button>

            {settingsOpen && (
              <div className="absolute right-0 z-20 mt-2 w-64 rounded-xl border border-slate-200/80 bg-white p-3.5 shadow-lg">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  Architecture Mode
                </p>
                <select
                  aria-label="Architecture Mode"
                  value={configFlags.architecture_mode}
                  onChange={(e) =>
                    setConfigFlags((prev) => ({
                      ...prev,
                      architecture_mode: e.target.value,
                    }))
                  }
                  className="mt-1.5 w-full rounded-xl border border-slate-200/80 bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-900 focus:border-teal-600 focus:outline-none"
                >
                  <option value="full">Version C — Full + Verifier</option>
                  <option value="multi_no_verify">Version B — Multi (No Verifier)</option>
                  <option value="single_agent">Version A — Single Agent</option>
                </select>
                <p className="mt-3 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                  Safety &amp; Memory Flags
                </p>
                <div className="mt-2 space-y-2 text-xs">
                  {[
                    { key: "use_memory", label: "Episodic Memory" },
                    { key: "use_guardrail", label: "Emergency Guardrail" },
                    { key: "use_hitl", label: "HITL Booking Approval" },
                  ].map((item) => (
                    <label
                      key={item.key}
                      className="flex cursor-pointer items-center justify-between rounded-xl px-2 py-1.5 hover:bg-slate-100"
                    >
                      <span className="font-medium text-slate-900">
                        {item.label}
                      </span>
                      <input
                        type="checkbox"
                        checked={configFlags[item.key]}
                        onChange={(e) =>
                          setConfigFlags((prev) => ({
                            ...prev,
                            [item.key]: e.target.checked,
                          }))
                        }
                        className="h-4 w-4 rounded accent-teal-700"
                      />
                    </label>
                  ))}
                </div>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onNewThread}
            className="rounded-full bg-slate-100 px-3.5 py-1.5 text-xs font-semibold text-slate-600 transition hover:bg-slate-200/70"
          >
            New Chat
          </button>

          <button
            type="button"
            onClick={onToggleAuditDrawer}
            className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
              auditDrawerOpen
                ? "bg-teal-700 text-white"
                : "bg-teal-50 text-teal-700 hover:bg-teal-100"
            }`}
          >
            {auditDrawerOpen ? "Hide Trace" : "Inspect Trace"}
          </button>
        </div>
      </div>

      {/* Urgent-Care Escalation Banner */}
      {escalatedBanner && (
        <div className="border-b border-rose-200 bg-rose-50 px-6 py-3.5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <span className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-rose-600 text-white">
                <svg
                  className="h-3.5 w-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"
                  />
                </svg>
              </span>
              <div className="text-xs">
                <p className="font-bold text-rose-700">
                  Urgent Care Escalation Triggered
                </p>
                <p className="mt-0.5 leading-relaxed text-rose-900/90">
                  Emergency symptoms were detected. Please call emergency
                  services (1122 / 911) or proceed to the nearest Emergency
                  Department immediately.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setEscalatedBanner(null)}
              className="text-xs font-semibold text-rose-600 hover:underline"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Message Stream */}
      <div className="clean-scroll flex-1 space-y-4 overflow-y-auto px-6 py-5">
        {messages.length === 0 && (
          <div className="flex h-full flex-col justify-center">
            <div className="mx-auto max-w-lg text-center">
              <h3 className="text-lg font-bold tracking-tight text-slate-900">
                How can I help {patient?.name?.split(" ")[0] || "you"} today?
              </h3>
              <p className="mt-1 text-xs leading-relaxed text-slate-400">
                Check real-time doctor availability, schedule or reschedule
                outpatient visits with explicit confirmation, or look up clinic
                preparation guidance.
              </p>

              {/* Active Patient Episodic Memory Pills */}
              {patient?.episodic_memory?.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
                  <span className="text-[11px] text-slate-400">
                    Remembered preferences:
                  </span>
                  {patient.episodic_memory.map((mem) => (
                    <StatusPill key={mem.pref_key} tone="violet">
                      {mem.pref_key.replace(/_/g, " ")}: {mem.pref_value}
                    </StatusPill>
                  ))}
                </div>
              )}

              {/* 3 Clickable Starter Prompt Chips */}
              <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
                {STARTER_CHIPS.map((promptText) => (
                  <button
                    key={promptText}
                    type="button"
                    disabled={sending}
                    onClick={() => sendMessage(promptText)}
                    className="rounded-full border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 shadow-sm transition-colors hover:border-teal-300 hover:bg-teal-50 hover:text-teal-800 disabled:opacity-50"
                  >
                    {promptText}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {messages.map((msg) => {
          const isUser = msg.role === "user";
          return (
            <div
              key={msg.id}
              className={`flex ${isUser ? "justify-end" : "justify-start"}`}
            >
              <div
                className={`max-w-[85%] sm:max-w-[78%] ${
                  isUser ? "items-end" : "items-start"
                }`}
              >
                <div
                  className={`rounded-xl px-4 py-3 text-[13px] leading-relaxed ${
                    isUser
                      ? "rounded-br-md bg-teal-700 text-white"
                      : msg.status === "escalated"
                        ? "rounded-bl-md border border-rose-200 bg-rose-50 text-rose-950"
                        : "rounded-bl-md border border-slate-200/70 bg-slate-50/70 text-slate-900"
                  }`}
                >
                  {!isUser && msg.route && (
                    <div className="mb-1.5 flex items-center gap-1.5">
                      <StatusPill
                        tone={
                          msg.status === "escalated"
                            ? "solidRed"
                            : msg.route === "booking_agent"
                              ? "green"
                              : msg.route === "web_search_agent"
                                ? "violet"
                                : "blue"
                        }
                      >
                        {msg.route.replace(/_/g, " ")}
                      </StatusPill>
                    </div>
                  )}

                  {isUser ? (
                    <p className="whitespace-pre-wrap">{msg.content}</p>
                  ) : (
                    <FormattedMessage content={msg.content} />
                  )}

                  {/* Interactive HITL Approval Card */}
                  {msg.pendingAction && (
                    <HitlCard
                      pendingAction={msg.pendingAction}
                      decisionState={msg.hitlState}
                      busy={resuming}
                      onDecision={(approved, note) =>
                        handleHitlDecision(msg.id, approved, note)
                      }
                    />
                  )}

                  {/* Confirmed Booking Receipt */}
                  {msg.booking && msg.booking.id && msg.booking.doctor_name && (
                    <div className="mt-3 rounded-xl border border-emerald-200/80 bg-emerald-50 p-3.5 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-bold text-emerald-700">
                          Booking Confirmed · Ref #{msg.booking.id}
                        </span>
                        <OriginPill createdBy={msg.booking.created_by || "agent"} />
                      </div>
                      <p className="mt-1.5 font-semibold text-slate-900">
                        {msg.booking.doctor_name} ({msg.booking.specialty})
                      </p>
                      <p className="tabular-nums mt-0.5 text-slate-600">
                        {formatDateTimeLabel(
                          msg.booking.start_at,
                          msg.booking.end_at
                        )}
                      </p>
                    </div>
                  )}

                  {/* Clickable Alternative Slots (after Rejection or 409 Conflict) */}
                  {msg.alternatives && msg.alternatives.length > 0 && (
                    <div className="mt-3 space-y-1.5">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                        Available Alternatives
                      </p>
                      {msg.alternatives.map((alt) => (
                        <button
                          key={`${alt.shift_id}-${alt.start_at}`}
                          type="button"
                          disabled={sending || resuming || hasPendingHitl}
                          onClick={() => handlePickAlternative(alt)}
                          className="flex w-full items-center justify-between rounded-2xl border border-slate-200/80 bg-white px-3.5 py-2 text-left text-xs transition hover:border-teal-600 hover:bg-teal-50/50 disabled:opacity-50"
                        >
                          <div>
                            <p className="font-semibold text-slate-900">
                              {alt.doctor_name || "Doctor"}
                            </p>
                            <p className="tabular-nums text-[11px] text-slate-500">
                              {formatDateTimeLabel(alt.start_at, alt.end_at)}
                            </p>
                          </div>
                          <span className="rounded-full bg-teal-50 px-2.5 py-1 text-[11px] font-semibold text-teal-700">
                            Select
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <p
                  className={`mt-1 px-1 text-[10px] text-slate-400 ${
                    isUser ? "text-right" : "text-left"
                  }`}
                >
                  {msg.timestamp}
                </p>
              </div>
            </div>
          );
        })}

        {sending && (
          <div className="flex justify-start">
            <div className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/70 bg-slate-50/70 px-4 py-2.5">
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-slate-400 [animation-delay:-0.2s]" />
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-slate-400 [animation-delay:-0.1s]" />
              <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-slate-400" />
            </div>
          </div>
        )}

        <div ref={scrollEndRef} />
      </div>

      {/* Inline Error Banner */}
      {(chatError || voiceError) && (
        <div className="mx-6 mb-2 flex items-center justify-between rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-medium text-rose-700">
          <span>{chatError || voiceError}</span>
          <button
            type="button"
            onClick={() => {
              setChatError(null);
              clearVoiceError();
            }}
            className="font-semibold hover:underline"
          >
            Dismiss
          </button>
        </div>
      )}

      {/* Composer Footer */}
      <div className="border-t border-slate-100 bg-white px-5 py-3.5">
        {hasPendingHitl && (
          <p className="mb-2 text-center text-[11px] font-medium text-amber-700">
            Please approve or reject the pending confirmation card above before
            sending a new message.
          </p>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            sendMessage(input);
          }}
          className={`flex items-center gap-2 rounded-full bg-slate-100 p-1.5 pl-4 transition ${
            hasPendingHitl ? "opacity-60" : "focus-within:ring-2 focus-within:ring-teal-600/20"
          }`}
        >
          <input
            type="text"
            value={isListening ? interimTranscript || "" : input}
            disabled={sending || resuming || hasPendingHitl}
            onChange={(e) => setInput(e.target.value)}
            placeholder={
              hasPendingHitl
                ? "Waiting for your approval decision..."
                : isListening
                  ? "Listening... speak now"
                  : "Ask about doctor availability, book a slot, or clinic prep..."
            }
            className="w-full bg-transparent text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none disabled:cursor-not-allowed"
          />
          {voiceSupported && (
            <button
              type="button"
              disabled={sending || resuming || hasPendingHitl}
              onClick={() => {
                if (isListening) {
                  stopListening();
                } else {
                  setVoiceMode(true);
                  startListening();
                }
              }}
              aria-label={isListening ? "Stop listening" : "Start voice input"}
              title={isListening ? "Stop listening" : "Speak your message"}
              className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full transition disabled:opacity-40 ${
                isListening
                  ? "animate-pulse border border-rose-200 bg-rose-50 text-rose-600"
                  : "bg-slate-200/70 text-slate-600 hover:bg-teal-50 hover:text-teal-700"
              }`}
            >
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M12 1a3 3 0 00-3 3v8a3 3 0 006 0V4a3 3 0 00-3-3z"
                />
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  d="M19 10v2a7 7 0 01-14 0v-2M12 19v4M8 23h8"
                />
              </svg>
            </button>
          )}
          <button
            type="submit"
            disabled={!input.trim() || sending || resuming || hasPendingHitl}
            aria-label="Send message"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-teal-700 text-white shadow-sm transition hover:bg-teal-800 disabled:opacity-40"
          >
            <svg
              className="h-4 w-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.3"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M5 12h14m-6-6l6 6-6 6"
              />
            </svg>
          </button>
        </form>
      </div>
    </BentoCard>
  );
}
