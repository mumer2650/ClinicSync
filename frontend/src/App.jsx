import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import apiClient, { ApiClientError } from "./api/client";
import {
  SEED_REFERENCE_DATE,
  addDaysIso,
  formatDateTimeLabel,
  formatShortDate,
} from "./api/constants";
import AdminPanel from "./components/AdminPanel";
import AuditDrawer from "./components/AuditDrawer";
import BookingModal from "./components/BookingModal";
import ChatWindow from "./components/ChatWindow";
import DoctorList from "./components/DoctorList";
import EvalDashboard from "./components/EvalDashboard";
import MyAppointments from "./components/MyAppointments";
import {
  Avatar,
  BentoCard,
  IconBadge,
  OriginPill,
  StatusPill,
} from "./components/ui/Primitives";

const NAV_TABS = [
  { id: "portal", label: "Clinic Portal" },
  { id: "assistant", label: "AI Assistant" },
  { id: "admin", label: "Clinic Admin" },
  { id: "eval", label: "Evaluations" },
];

function createThreadId() {
  const stamp = Date.now().toString(36).slice(-5);
  return `thr_${SEED_REFERENCE_DATE.replace(/-/g, "")}_${stamp}`;
}

export default function App() {
  const [activeTab, setActiveTab] = useState("portal");
  const [backendStatus, setBackendStatus] = useState("connecting"); // connecting | online | offline
  const [errorMessage, setErrorMessage] = useState(null);
  const [toastMessage, setToastMessage] = useState(null);

  // Global patient & session state shared across Portal, AI Assistant & Admin
  const [patients, setPatients] = useState([]);
  const [selectedPatientId, setSelectedPatientId] = useState("pat_001");
  const [patientMenuOpen, setPatientMenuOpen] = useState(false);
  const patientMenuRef = useRef(null);

  const [threadId, setThreadId] = useState(() => createThreadId());
  const [queuedPrompt, setQueuedPrompt] = useState("");
  const [quickPromptDraft, setQuickPromptDraft] = useState("");

  // Clinic Portal (Phase 2) state
  const [selectedSpecialty, setSelectedSpecialty] = useState("");
  const [selectedDate, setSelectedDate] = useState(SEED_REFERENCE_DATE);
  const [doctors, setDoctors] = useState([]);
  const [doctorsLoading, setDoctorsLoading] = useState(true);
  const [bookingSelection, setBookingSelection] = useState(null);

  const [appointments, setAppointments] = useState([]);
  const [appointmentsLoading, setAppointmentsLoading] = useState(true);

  // AI Assistant & Admin audit trace state (Phases 3 & 4)
  const [auditLogs, setAuditLogs] = useState([]);
  const [threadAuditLogs, setThreadAuditLogs] = useState([]);
  const [threadAuditLoading, setThreadAuditLoading] = useState(false);
  const [auditDrawerOpen, setAuditDrawerOpen] = useState(true);

  const selectedPatient = useMemo(
    () => patients.find((p) => p.id === selectedPatientId) || null,
    [patients, selectedPatientId]
  );

  // Close patient menu when clicking outside
  useEffect(() => {
    if (!patientMenuOpen) return;
    const handleOutside = (e) => {
      if (patientMenuRef.current && !patientMenuRef.current.contains(e.target)) {
        setPatientMenuOpen(false);
      }
    };
    window.addEventListener("mousedown", handleOutside);
    return () => window.removeEventListener("mousedown", handleOutside);
  }, [patientMenuOpen]);

  // Derived Clinic Portal metrics
  const slotStats = useMemo(() => {
    let total = 0;
    let open = 0;
    let activeShifts = 0;
    let delayedShifts = 0;
    let cancelledShifts = 0;
    const bySpecialty = {};
    let earliestSelection = null;

    for (const doc of doctors) {
      for (const shift of doc.shifts || []) {
        if (shift.status === "active") activeShifts += 1;
        else if (shift.status === "delayed") delayedShifts += 1;
        else cancelledShifts += 1;

        for (const slot of shift.slots || []) {
          total += 1;
          if (slot.available) {
            open += 1;
            bySpecialty[doc.specialty] = (bySpecialty[doc.specialty] || 0) + 1;
            if (
              !earliestSelection ||
              slot.start_at < earliestSelection.slot.start_at
            ) {
              earliestSelection = { doctor: doc, shift, slot };
            }
          }
        }
      }
    }

    const totalShifts = activeShifts + delayedShifts + cancelledShifts;
    return {
      total,
      open,
      openPct: total > 0 ? Math.round((open / total) * 100) : 0,
      activeShifts,
      delayedShifts,
      cancelledShifts,
      totalShifts,
      activePct: totalShifts ? Math.round((activeShifts / totalShifts) * 100) : 0,
      delayedPct: totalShifts ? Math.round((delayedShifts / totalShifts) * 100) : 0,
      cancelledPct: totalShifts ? Math.round((cancelledShifts / totalShifts) * 100) : 0,
      specialtyBars: Object.entries(bySpecialty)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6),
      earliestSelection,
    };
  }, [doctors]);

  const nextUpcomingAppointment = useMemo(
    () =>
      appointments.find(
        (a) => a.status === "confirmed" || a.status === "pending_confirmation"
      ) || null,
    [appointments]
  );

  // Live API Loaders
  const fetchDoctors = useCallback(async (specialty, date) => {
    setDoctorsLoading(true);
    try {
      const res = await apiClient.getDoctors({
        specialty: specialty || undefined,
        date,
      });
      setDoctors(res.doctors || []);
    } catch (err) {
      setErrorMessage(err?.message || "Unable to fetch doctor schedules.");
    } finally {
      setDoctorsLoading(false);
    }
  }, []);

  const fetchAppointments = useCallback(async (patientId) => {
    setAppointmentsLoading(true);
    try {
      const res = await apiClient.getAppointments({ patient_id: patientId });
      setAppointments(res.appointments || []);
    } catch (err) {
      setErrorMessage(err?.message || "Unable to fetch appointments.");
    } finally {
      setAppointmentsLoading(false);
    }
  }, []);

  const fetchGlobalAudit = useCallback(async () => {
    try {
      const res = await apiClient.getAuditLogs();
      setAuditLogs(res.logs || []);
    } catch {
      // Non-fatal background refresh
    }
  }, []);

  const fetchThreadAudit = useCallback(async (targetThreadId) => {
    if (!targetThreadId) return;
    setThreadAuditLoading(true);
    try {
      const res = await apiClient.getAuditLogs({ thread_id: targetThreadId });
      setThreadAuditLogs(res.logs || []);
    } catch {
      // Non-fatal background refresh
    } finally {
      setThreadAuditLoading(false);
    }
  }, []);

  const loadWorkspace = useCallback(
    async (patientIdOverride) => {
      setBackendStatus("connecting");
      setDoctorsLoading(true);
      setAppointmentsLoading(true);
      setErrorMessage(null);

      try {
        await apiClient.healthCheck();
        setBackendStatus("online");

        const [patientsRes, doctorsRes, auditRes] = await Promise.all([
          apiClient.getPatients(),
          apiClient.getDoctors({
            specialty: selectedSpecialty || undefined,
            date: selectedDate,
          }),
          apiClient.getAuditLogs(),
        ]);

        const loadedPatients = patientsRes.patients || [];
        setPatients(loadedPatients);
        setDoctors(doctorsRes.doctors || []);
        setAuditLogs(auditRes.logs || []);

        const resolvedId =
          patientIdOverride ||
          (loadedPatients.some((p) => p.id === selectedPatientId)
            ? selectedPatientId
            : loadedPatients[0]?.id || "pat_001");

        if (resolvedId !== selectedPatientId) {
          setSelectedPatientId(resolvedId);
        }

        const apptsRes = await apiClient.getAppointments({
          patient_id: resolvedId,
        });
        setAppointments(apptsRes.appointments || []);
      } catch (err) {
        const isNetwork =
          err instanceof ApiClientError && err.code === "NETWORK_ERROR";
        setBackendStatus("offline");
        setErrorMessage(
          isNetwork
            ? err.message
            : err?.message || "Failed to connect to ClinicSync API."
        );
      } finally {
        setDoctorsLoading(false);
        setAppointmentsLoading(false);
      }
    },
    [selectedDate, selectedSpecialty, selectedPatientId]
  );

  useEffect(() => {
    loadWorkspace();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep thread trace in sync when switching threads
  useEffect(() => {
    setThreadAuditLogs([]);
  }, [threadId]);

  const handleSpecialtyChange = (nextSpec) => {
    setSelectedSpecialty(nextSpec);
    fetchDoctors(nextSpec, selectedDate);
  };

  const handleDateChange = (nextDate) => {
    if (!nextDate) return;
    setSelectedDate(nextDate);
    fetchDoctors(selectedSpecialty, nextDate);
  };

  const handlePatientSelect = async (newPatientId) => {
    setPatientMenuOpen(false);
    setSelectedPatientId(newPatientId);
    setThreadId(createThreadId());
    await fetchAppointments(newPatientId);
  };

  const handleNewThread = () => {
    setThreadId(createThreadId());
    setQueuedPrompt("");
    setThreadAuditLogs([]);
  };

  const handleBooked = async (created) => {
    setBookingSelection(null);
    setToastMessage(
      `Appointment #${created.id} confirmed with ${created.doctor_name} (${formatDateTimeLabel(
        created.start_at,
        created.end_at
      )}).`
    );
    await Promise.all([
      fetchDoctors(selectedSpecialty, selectedDate),
      fetchAppointments(selectedPatientId),
    ]);
  };

  const handleCancelled = async (result) => {
    const promo = result.waitlist_promoted
      ? ` Waitlist #${result.waitlist_promoted.waitlist_id} (${result.waitlist_promoted.patient_id}) promoted to ${result.waitlist_promoted.new_status}.`
      : "";
    setToastMessage(
      `Appointment #${result.cancelled_appointment_id} cancelled.${promo}`
    );
    await Promise.all([
      fetchDoctors(selectedSpecialty, selectedDate),
      fetchAppointments(selectedPatientId),
    ]);
  };

  // Sync Clinic Portal, Episodic Memory & Audit Logs whenever AI Assistant writes to SQLite
  const handleClinicDataMutated = useCallback(async () => {
    try {
      const [patientsRes] = await Promise.all([
        apiClient.getPatients(),
        fetchDoctors(selectedSpecialty, selectedDate),
        fetchAppointments(selectedPatientId),
        fetchGlobalAudit(),
      ]);
      if (patientsRes?.patients) {
        setPatients(patientsRes.patients);
      }
    } catch {
      // Non-fatal background sync
    }
  }, [
    selectedSpecialty,
    selectedDate,
    selectedPatientId,
    fetchDoctors,
    fetchAppointments,
    fetchGlobalAudit,
  ]);

  const handleTraceUpdated = useCallback(() => {
    fetchThreadAudit(threadId);
    fetchGlobalAudit();
  }, [threadId, fetchThreadAudit, fetchGlobalAudit]);

  const handleAdminResetComplete = async (res) => {
    const refDate = res?.reference_date || SEED_REFERENCE_DATE;
    setSelectedSpecialty("");
    setSelectedDate(refDate);
    setThreadId(createThreadId());
    setBookingSelection(null);
    setThreadAuditLogs([]);
    setToastMessage(
      `Database restored to ${refDate} baseline (${res?.counts?.doctors ?? 0} doctors, ${res?.counts?.patients ?? 0} patients).`
    );
    await loadWorkspace("pat_001");
  };

  const launchAssistantWithPrompt = (promptText) => {
    if (promptText?.trim()) {
      setQueuedPrompt(promptText.trim());
    }
    setQuickPromptDraft("");
    setActiveTab("assistant");
  };

  const maxSpecialtySlots = Math.max(
    1,
    ...slotStats.specialtyBars.map(([, count]) => count)
  );

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      {/* Top Application Navigation */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 backdrop-blur-md">
        <div className="mx-auto flex max-w-[1320px] flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6 lg:px-8">
          {/* Brand Logo */}
          <button
            type="button"
            onClick={() => setActiveTab("portal")}
            className="flex items-center gap-2.5 text-left focus:outline-none"
          >
            <span className="relative flex h-9 w-9 items-center justify-center rounded-lg bg-teal-700 shadow-sm">
              <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none">
                <rect
                  x="4"
                  y="10"
                  width="16"
                  height="4"
                  rx="2"
                  fill="#FFFFFF"
                />
                <rect
                  x="10"
                  y="4"
                  width="4"
                  height="16"
                  rx="2"
                  fill="#99F6E4"
                />
              </svg>
            </span>
            <span className="text-lg font-bold tracking-tight text-slate-900">
              ClinicSync
            </span>
          </button>

          {/* Center Floating Pill Navigation */}
          <nav
            aria-label="Primary Navigation"
            className="order-3 mx-auto flex w-full justify-center md:order-2 md:w-auto"
          >
            <div className="inline-flex items-center gap-1 rounded-xl border border-slate-200/80 bg-slate-50 p-1">
              {NAV_TABS.map((tab) => {
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(tab.id);
                      if (tab.id === "admin") fetchGlobalAudit();
                    }}
                    className={`rounded-lg px-4 py-1.5 text-xs transition ${
                      active
                        ? "bg-teal-50 text-teal-800 border border-teal-200 font-medium"
                        : "border border-transparent font-medium text-slate-500 hover:text-slate-900"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </nav>

          {/* Right Utility Controls + Patient Profile Switcher */}
          <div className="order-2 flex items-center gap-2.5 md:order-3">
            <button
              type="button"
              onClick={() => loadWorkspace(selectedPatientId)}
              title={
                backendStatus === "online"
                  ? `Connected to ${apiClient.getApiBaseUrl()} — click to refresh`
                  : `Backend offline (${apiClient.getApiBaseUrl()}) — click to retry`
              }
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-[11px] font-medium transition ${
                backendStatus === "online"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100/70"
                  : backendStatus === "connecting"
                    ? "border-amber-200 bg-amber-50 text-amber-700"
                    : "border-rose-200 bg-rose-50 text-rose-700"
              }`}
            >
              <span className="relative flex h-2 w-2">
                {backendStatus === "online" && (
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                )}
                <span
                  className={`relative inline-flex h-2 w-2 rounded-full ${
                    backendStatus === "online"
                      ? "bg-emerald-500"
                      : backendStatus === "connecting"
                        ? "bg-amber-500"
                        : "bg-rose-500"
                  }`}
                />
              </span>
              <span className="hidden sm:inline">
                {backendStatus === "online"
                  ? "System Online"
                  : backendStatus === "connecting"
                    ? "Connecting"
                    : "Offline"}
              </span>
            </button>

            <div className="relative" ref={patientMenuRef}>
              <button
                type="button"
                onClick={() => setPatientMenuOpen((prev) => !prev)}
                className="flex items-center gap-2.5 rounded-xl border border-slate-200/80 bg-white py-1.5 pl-1.5 pr-3 shadow-sm transition hover:border-slate-300"
              >
                <Avatar
                  name={selectedPatient?.name || "Patient"}
                  seed={selectedPatientId}
                  size="sm"
                />
                <div className="hidden text-left sm:block">
                  <p className="text-xs font-semibold leading-tight text-slate-900">
                    {selectedPatient?.name || "Select Patient"}
                  </p>
                  <p className="text-[10px] text-slate-400">
                    {selectedPatient?.preferred_branch || selectedPatientId}
                  </p>
                </div>
                <svg
                  className={`h-3.5 w-3.5 text-slate-400 transition ${
                    patientMenuOpen ? "rotate-180" : ""
                  }`}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    d="M19 9l-7 7-7-7"
                  />
                </svg>
              </button>

              {patientMenuOpen && (
                <div className="clean-scroll absolute right-0 mt-2 max-h-80 w-72 overflow-y-auto rounded-xl border border-slate-200/80 bg-white p-2 shadow-lg">
                  <div className="px-3 py-2">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                      Switch Patient Profile
                    </p>
                  </div>
                  {patients.length === 0 ? (
                    <p className="px-3 py-4 text-xs text-slate-400">
                      No patients loaded from backend yet.
                    </p>
                  ) : (
                    patients.slice(0, 30).map((p) => {
                      const active = p.id === selectedPatientId;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => handlePatientSelect(p.id)}
                          className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left transition ${
                            active
                              ? "bg-teal-50 text-teal-900 border border-teal-200"
                              : "hover:bg-slate-50 text-slate-900 border border-transparent"
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <Avatar name={p.name} seed={p.id} size="sm" />
                            <div className="min-w-0">
                              <p className="truncate text-xs font-semibold">
                                {p.name}
                              </p>
                              <p
                                className={`truncate text-[10px] ${
                                  active ? "text-teal-700" : "text-slate-400"
                                }`}
                              >
                                {p.id} · {p.preferred_branch || "Main Campus"}
                              </p>
                            </div>
                          </div>
                          {p.episodic_memory?.length > 0 && (
                            <span
                              className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium border ${
                                active
                                  ? "bg-white text-indigo-700 border-indigo-200"
                                  : "bg-indigo-50 text-indigo-700 border-indigo-200"
                              }`}
                            >
                              {p.episodic_memory.length} mem
                            </span>
                          )}
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {/* Main Bento Workspace */}
      <main className="mx-auto max-w-[1320px] px-4 pb-12 pt-2 sm:px-6 lg:px-8">
        {/* Offline / Error Banner */}
        {errorMessage && (
          <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-white px-5 py-3.5 shadow-sm">
            <div className="flex items-center gap-3">
              <IconBadge tone="red">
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
                    d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z"
                  />
                </svg>
              </IconBadge>
              <div>
                <p className="text-xs font-semibold text-slate-900">
                  Backend API Unavailable
                </p>
                <p className="text-xs text-slate-500">{errorMessage}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => loadWorkspace(selectedPatientId)}
              className="rounded-lg bg-teal-700 px-4 py-1.5 text-xs font-medium text-white transition hover:bg-teal-800"
            >
              Retry Connection
            </button>
          </div>
        )}

        {/* Success Toast */}
        {toastMessage && (
          <div className="mb-5 flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-white px-5 py-3 shadow-sm">
            <div className="flex items-center gap-2.5 text-xs font-medium text-slate-900">
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              <span>{toastMessage}</span>
            </div>
            <button
              type="button"
              onClick={() => setToastMessage(null)}
              className="text-xs font-semibold text-slate-400 hover:text-slate-900"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* ================================================================
            VIEW 1: CLINIC PORTAL (PHASE 2)
           ================================================================ */}
        {activeTab === "portal" && (
          <div className="space-y-5">
            {/* Top Bento Summary Row */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
              <BentoCard className="lg:col-span-5 flex flex-col justify-between">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2.5">
                    <IconBadge tone="blue">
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
                          d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"
                        />
                      </svg>
                    </IconBadge>
                    <span className="text-sm font-semibold text-slate-900">
                      Open Clinic Slots
                    </span>
                  </div>
                  <span className="rounded-full border border-slate-200/80 px-3 py-1 text-[11px] font-semibold text-slate-500">
                    {formatShortDate(selectedDate)}
                  </span>
                </div>

                <div className="mt-5 flex items-end justify-between gap-4">
                  <div>
                    <p className="tabular-nums text-[40px] font-bold leading-none tracking-tight text-slate-900">
                      {doctorsLoading ? "—" : slotStats.open}
                    </p>
                    <div className="mt-2.5 flex items-center gap-2">
                      <StatusPill tone="green">
                        {slotStats.openPct}% available
                      </StatusPill>
                      <span className="text-xs text-slate-400">
                        of {slotStats.total} total slots
                      </span>
                    </div>
                  </div>

                  <div className="hidden sm:flex items-end gap-1.5 h-16">
                    {slotStats.specialtyBars.map(([spec, count], idx) => {
                      const heightPct = Math.max(
                        22,
                        Math.round((count / maxSpecialtySlots) * 100)
                      );
                      return (
                        <div
                          key={spec}
                          title={`${spec}: ${count} open`}
                          className="flex flex-col items-center gap-1"
                        >
                          <div
                            style={{ height: `${heightPct}%` }}
                            className={`w-3.5 rounded-t-md transition-all ${
                              idx === 0
                                ? "bg-teal-700"
                                : idx === 1
                                  ? "bg-indigo-500"
                                  : "bg-teal-100"
                            }`}
                          />
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div className="mt-6 flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={!slotStats.earliestSelection}
                    onClick={() =>
                      setBookingSelection(slotStats.earliestSelection)
                    }
                    className="rounded-lg bg-teal-700 px-4 py-2 text-xs font-medium text-white transition hover:bg-teal-800 disabled:opacity-45"
                  >
                    + Quick Book Next Slot
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab("assistant")}
                    className="rounded-lg bg-indigo-50 border border-indigo-200 px-4 py-2 text-xs font-medium text-indigo-700 transition hover:bg-indigo-100"
                  >
                    Ask AI Assistant
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      handleDateChange(addDaysIso(SEED_REFERENCE_DATE, 1))
                    }
                    className="rounded-lg bg-slate-100 border border-slate-200/80 px-4 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-200/70"
                  >
                    Tomorrow
                  </button>
                </div>
              </BentoCard>

              <BentoCard className="lg:col-span-3 flex flex-col justify-between">
                <div className="flex items-center gap-2.5">
                  <IconBadge tone="green">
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
                        d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z"
                      />
                    </svg>
                  </IconBadge>
                  <span className="text-sm font-semibold text-slate-900">
                    Doctors On Duty
                  </span>
                </div>

                <div className="mt-4">
                  <p className="tabular-nums text-[34px] font-bold leading-none tracking-tight text-slate-900">
                    {doctorsLoading ? "—" : doctors.length}
                  </p>
                  <p className="mt-1.5 text-xs text-slate-400">
                    {slotStats.totalShifts} scheduled shifts
                  </p>
                </div>

                <div className="mt-5 space-y-2.5">
                  <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      style={{ width: `${slotStats.activePct}%` }}
                      className="bg-teal-600 transition-all"
                    />
                    <div
                      style={{ width: `${slotStats.delayedPct}%` }}
                      className="bg-amber-400 transition-all"
                    />
                    <div
                      style={{ width: `${slotStats.cancelledPct}%` }}
                      className="bg-rose-400 transition-all"
                    />
                  </div>
                  <div className="flex items-center justify-between text-[11px] font-medium text-slate-500 tabular-nums">
                    <span className="inline-flex items-center gap-1">
                      <span className="h-1.5 w-1.5 rounded-full bg-teal-600" />
                      Active ({slotStats.activeShifts})
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />
                      Delayed ({slotStats.delayedShifts})
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
                      Off ({slotStats.cancelledShifts})
                    </span>
                  </div>
                </div>
              </BentoCard>

              <BentoCard
                dark={Boolean(nextUpcomingAppointment)}
                className={`lg:col-span-4 flex flex-col justify-between ${
                  nextUpcomingAppointment
                    ? ""
                    : "!bg-teal-50/50 !border-teal-200/80"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`text-xs font-semibold uppercase tracking-wider ${
                      nextUpcomingAppointment ? "text-white/55" : "text-teal-800/70"
                    }`}
                  >
                    Next Visit
                  </span>
                  {nextUpcomingAppointment ? (
                    <OriginPill
                      createdBy={nextUpcomingAppointment.created_by}
                      dark
                    />
                  ) : (
                    <StatusPill tone="teal">No Visit</StatusPill>
                  )}
                </div>

                {nextUpcomingAppointment ? (
                  <div className="mt-4">
                    <p className="text-lg font-bold tracking-tight text-white">
                      {nextUpcomingAppointment.doctor_name}
                    </p>
                    <p className="mt-0.5 text-xs text-teal-100/75">
                      {nextUpcomingAppointment.specialty} · Ref #
                      {nextUpcomingAppointment.id}
                    </p>
                    <p className="tabular-nums mt-4 text-sm font-semibold text-emerald-300">
                      {formatDateTimeLabel(
                        nextUpcomingAppointment.start_at,
                        nextUpcomingAppointment.end_at
                      )}
                    </p>
                  </div>
                ) : (
                  <div className="mt-4">
                    <p className="text-base font-semibold text-slate-900">
                      No upcoming visit booked
                    </p>
                    <p className="mt-1 text-xs text-slate-600">
                      Pick any open 30-minute time pill below or ask ClinicSync
                      AI to find a slot for {selectedPatient?.name || "you"}.
                    </p>
                  </div>
                )}

                <div
                  className={`mt-5 flex flex-wrap items-center gap-1.5 border-t pt-3.5 ${
                    nextUpcomingAppointment ? "border-white/10" : "border-teal-200/70"
                  }`}
                >
                  <span
                    className={`text-[11px] ${
                      nextUpcomingAppointment ? "text-white/50" : "text-slate-500"
                    }`}
                  >
                    Saved preferences:
                  </span>
                  {selectedPatient?.episodic_memory?.length ? (
                    selectedPatient.episodic_memory.slice(0, 2).map((m) => (
                      <span
                        key={m.pref_key}
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                          nextUpcomingAppointment
                            ? "bg-white/10 text-white/90"
                            : "bg-white border border-teal-200/80 text-teal-800"
                        }`}
                      >
                        {m.pref_value}
                      </span>
                    ))
                  ) : (
                    <span
                      className={`text-[11px] ${
                        nextUpcomingAppointment ? "text-white/40" : "text-slate-400"
                      }`}
                    >
                      None yet
                    </span>
                  )}
                </div>
              </BentoCard>
            </div>

            {/* Main 2-Column Clinic Portal Grid */}
            <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
              <div className="lg:col-span-8">
                <DoctorList
                  doctors={doctors}
                  loading={doctorsLoading}
                  selectedSpecialty={selectedSpecialty}
                  selectedDate={selectedDate}
                  onSpecialtyChange={handleSpecialtyChange}
                  onDateChange={handleDateChange}
                  onSelectSlot={(sel) => setBookingSelection(sel)}
                  onRefresh={() => fetchDoctors(selectedSpecialty, selectedDate)}
                />
              </div>

              <div className="space-y-5 lg:col-span-4">
                <MyAppointments
                  appointments={appointments}
                  patientName={selectedPatient?.name}
                  loading={appointmentsLoading}
                  onCancelled={handleCancelled}
                />

                {/* ClinicSync AI Quick-Launch Bento Card */}
                <BentoCard padding="p-5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-slate-900">
                      ClinicSync AI
                    </h3>
                    <StatusPill tone="violet">Multi-Agent</StatusPill>
                  </div>

                  <div className="mt-3.5 grid grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        launchAssistantWithPrompt(
                          "Find the earliest Cardiology slot on 2026-05-13 morning."
                        )
                      }
                      className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 text-left transition hover:bg-white hover:border-teal-200"
                    >
                      <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-teal-200/70 bg-teal-50 text-teal-700">
                        <svg
                          className="h-3.5 w-3.5"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.2"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z"
                          />
                        </svg>
                      </span>
                      <p className="mt-2.5 text-xs font-semibold text-slate-900">
                        Smart Booking
                      </p>
                      <p className="mt-0.5 text-[11px] leading-snug text-slate-500">
                        Find open slots with approval cards
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        launchAssistantWithPrompt(
                          "How should I prepare for an outpatient fasting blood test?"
                        )
                      }
                      className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-3.5 text-left transition hover:bg-white hover:border-indigo-200"
                    >
                      <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg border border-indigo-200/70 bg-indigo-50 text-indigo-600">
                        <svg
                          className="h-3.5 w-3.5"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.2"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            d="M21 21l-4.35-4.35M10.5 18a7.5 7.5 0 100-15 7.5 7.5 0 000 15z"
                          />
                        </svg>
                      </span>
                      <p className="mt-2.5 text-xs font-semibold text-slate-900">
                        Prep &amp; Policies
                      </p>
                      <p className="mt-0.5 text-[11px] leading-snug text-slate-600">
                        Verified clinic prep guidance
                      </p>
                    </button>
                  </div>

                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      launchAssistantWithPrompt(quickPromptDraft);
                    }}
                    className="mt-3.5 flex items-center gap-2 rounded-lg border border-slate-200/80 bg-slate-50 p-1.5 pl-3.5"
                  >
                    <input
                      type="text"
                      value={quickPromptDraft}
                      onChange={(e) => setQuickPromptDraft(e.target.value)}
                      placeholder="Ask ClinicSync AI anything..."
                      className="w-full bg-transparent text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none"
                    />
                    <button
                      type="submit"
                      aria-label="Open AI Assistant"
                      className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-teal-700 text-white transition hover:bg-teal-800"
                    >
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
                          d="M5 12h14m-6-6l6 6-6 6"
                        />
                      </svg>
                    </button>
                  </form>
                </BentoCard>
              </div>
            </div>
          </div>
        )}

        {/* ================================================================
            VIEW 2: AI ASSISTANT WORKSPACE (PHASE 3)
           ================================================================ */}
        {activeTab === "assistant" && (
          <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
            <div
              className={
                auditDrawerOpen ? "lg:col-span-8" : "lg:col-span-12"
              }
            >
              <ChatWindow
                threadId={threadId}
                patient={selectedPatient}
                queuedPrompt={queuedPrompt}
                onConsumeQueuedPrompt={() => setQueuedPrompt("")}
                onNewThread={handleNewThread}
                auditDrawerOpen={auditDrawerOpen}
                onToggleAuditDrawer={() => setAuditDrawerOpen((prev) => !prev)}
                onTraceUpdated={handleTraceUpdated}
                onClinicDataMutated={handleClinicDataMutated}
              />
            </div>

            {auditDrawerOpen && (
              <div className="lg:col-span-4">
                <AuditDrawer
                  threadId={threadId}
                  logs={threadAuditLogs}
                  loading={threadAuditLoading}
                  onRefresh={() => fetchThreadAudit(threadId)}
                  onClose={() => setAuditDrawerOpen(false)}
                />
              </div>
            )}
          </div>
        )}

        {/* ================================================================
            VIEW 3: CLINIC ADMIN & AUDIT (PHASE 4)
           ================================================================ */}
        {activeTab === "admin" && (
          <AdminPanel
            auditLogs={auditLogs}
            onRefreshAudit={fetchGlobalAudit}
            onShiftUpdated={() => fetchDoctors(selectedSpecialty, selectedDate)}
            onResetComplete={handleAdminResetComplete}
          />
        )}

        {/* ================================================================
            VIEW 4: 3-ARCHITECTURE EVALUATION BENCHMARKS (PHASE 5)
           ================================================================ */}
        {activeTab === "eval" && <EvalDashboard />}
      </main>

      {/* Manual Booking Modal */}
      <BookingModal
        selection={bookingSelection}
        patient={selectedPatient}
        onClose={() => setBookingSelection(null)}
        onBooked={handleBooked}
      />
    </div>
  );
}
