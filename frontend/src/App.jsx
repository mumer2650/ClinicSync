import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import apiClient, { ApiClientError } from "./api/client";
import {
  SEED_REFERENCE_DATE,
  SPECIALTIES,
  formatDateTimeLabel,
  formatShortDate,
} from "./api/constants";
import AdminPanel from "./components/AdminPanel";
import AppointmentCalendar from "./components/AppointmentCalendar";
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
    <div className="min-h-screen bg-[#F4F6FA] text-slate-900">
      {/* Top Application Navigation */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/95 shadow-[0_1px_3px_rgba(15,23,42,0.04)] backdrop-blur-md">
        <div className="mx-auto flex max-w-[1480px] flex-wrap items-center justify-between gap-4 px-4 py-3 sm:px-5">
          {/* Brand Logo */}
          <button
            type="button"
            onClick={() => setActiveTab("portal")}
            className="flex items-center gap-3 text-left focus:outline-none group"
          >
            <img
              src="/logo.svg"
              alt="ClinicSync"
              className="h-10 w-10 rounded-xl shadow-[0_6px_16px_-6px_rgba(37,99,235,0.55)] transition-transform duration-200 group-hover:scale-105"
            />
            <div className="leading-none">
              <span className="block text-[21px] font-extrabold tracking-tight text-slate-900">
                Clinic<span className="text-[#2563EB]">Sync</span>
              </span>
              <span className="block pt-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-slate-400">
                Outpatient AI
              </span>
            </div>
          </button>

          {/* Center Clean Tab Navigation */}
          <nav
            aria-label="Primary Navigation"
            className="order-3 mx-auto flex w-full justify-center md:order-2 md:w-auto"
          >
            <div className="inline-flex items-center gap-7">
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
                    className={`border-b-[2.5px] py-2.5 text-sm font-bold tracking-tight transition focus:outline-none ${
                      active
                        ? "border-[#2563EB] text-[#2563EB]"
                        : "border-transparent text-slate-600 hover:border-slate-300 hover:text-slate-900"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </nav>

          {/* Right Patient Profile Switcher */}
          <div className="order-2 flex items-center gap-2.5 md:order-3">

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
                              ? "bg-blue-50 text-blue-900 border border-blue-200"
                              : "hover:bg-[#F4F6FA] text-slate-900 border border-transparent"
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
                                  active ? "text-[#2E7CF6]" : "text-slate-400"
                                }`}
                              >
                                {p.preferred_branch || "Main Campus"}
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
      <main
        className={`mx-auto max-w-[1480px] px-4 pt-4 sm:px-5 ${
          activeTab === "assistant" ? "pb-3" : "pb-8"
        }`}
      >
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
              className="rounded-lg bg-[#2E7CF6] px-4 py-1.5 text-xs font-medium text-white transition hover:bg-[#1D63FF]"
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
            VIEW 1: CLINIC PORTAL (MEDICORE-INSPIRED LAYOUT)
           ================================================================ */}
        {activeTab === "portal" && (
          <div className="grid grid-cols-1 items-start gap-5 lg:grid-cols-12">
            {/* LEFT 8 COLUMNS: Heading + Specialty Pills + Hero Trio + Doctors */}
            <div className="space-y-4 lg:col-span-8">
              <div>
                <h1 className="text-[28px] font-extrabold tracking-tight text-slate-900">
                  Clinic Overview
                </h1>
                <p className="mt-0.5 text-sm text-slate-500">
                  Centralized outpatient scheduling, doctor availability, and AI assistance.
                </p>
              </div>

              {/* Specialty Filter Bar */}
              <div className="flex flex-wrap items-center gap-2">
                {["", ...SPECIALTIES].map((spec) => {
                  const active = selectedSpecialty === spec;
                  return (
                    <button
                      key={spec || "all"}
                      type="button"
                      onClick={() => handleSpecialtyChange(spec)}
                      className={`rounded-lg px-3.5 py-2 text-[13px] font-semibold transition ${
                        active
                          ? "bg-[#2563EB] text-white shadow-sm"
                          : "bg-white border border-slate-200/80 text-slate-700 hover:border-slate-300 hover:text-slate-900"
                      }`}
                    >
                      {spec || "All Specialties"}
                    </button>
                  );
                })}
              </div>

              {/* Top Metrics Trio Row */}
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-12">
                {/* 1. Patient Summary Card */}
                <BentoCard
                  dark
                  padding="p-6"
                  className="sm:col-span-5 flex flex-col justify-between gap-4"
                >
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-blue-100/90">
                      Current Patient
                    </p>
                    <p className="mt-1 text-2xl font-extrabold leading-tight tracking-tight text-white">
                      {selectedPatient?.name || "Patient"}
                    </p>
                    <p className="mt-1 text-sm font-medium text-blue-100">
                      {selectedPatient?.preferred_branch || "Main Campus"} ·{" "}
                      {(selectedPatient?.language_pref || "en").toUpperCase()}
                    </p>
                  </div>

                  <div className="flex items-end justify-between gap-3 border-t border-white/15 pt-3.5">
                    <p className="text-sm font-medium text-blue-50">
                      {selectedPatient?.episodic_memory?.length
                        ? `Prefers ${selectedPatient.episodic_memory
                            .map((m) => m.pref_value)
                            .slice(0, 2)
                            .join(" · ")}`
                        : "No saved preferences yet"}
                    </p>
                    <span className="tabular-nums shrink-0 text-sm font-bold text-white">
                      {appointments.filter(
                        (a) =>
                          a.status === "confirmed" ||
                          a.status === "pending_confirmation"
                      ).length}{" "}
                      upcoming
                    </span>
                  </div>
                </BentoCard>

                {/* 2. Available Slots Card */}
                <BentoCard
                  padding="p-6"
                  className="sm:col-span-4 flex flex-col justify-between gap-3"
                >
                  <div>
                    <p className="text-sm font-semibold text-slate-600">
                      Available Slots
                    </p>
                    <p className="tabular-nums mt-1.5 text-4xl font-extrabold leading-none tracking-tight text-slate-900">
                      {doctorsLoading ? "—" : slotStats.open}
                      <span className="ml-1.5 text-base font-semibold text-slate-400">
                        / {slotStats.total}
                      </span>
                    </p>
                  </div>

                  <div className="flex items-end justify-between gap-3 pt-2">
                    <svg
                      viewBox="0 0 120 38"
                      className="h-11 w-32 overflow-visible"
                      fill="none"
                    >
                      <path
                        d="M2 26 L16 20 L28 28 L42 12 L56 24 L70 16 L84 22 L98 8 L118 18"
                        stroke="#2563EB"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    </svg>
                    <p className="tabular-nums text-sm font-bold text-slate-700">
                      {slotStats.openPct}% free
                    </p>
                  </div>
                </BentoCard>

                {/* 3. Doctors On Duty with SVG Donut Ring */}
                <BentoCard
                  padding="p-5"
                  className="sm:col-span-3 flex flex-col items-center justify-center gap-2.5 text-center"
                >
                  <div className="relative flex h-24 w-24 items-center justify-center">
                    <svg viewBox="0 0 42 42" className="h-24 w-24 -rotate-90">
                      <circle
                        cx="21"
                        cy="21"
                        r="15.915"
                        fill="transparent"
                        stroke="#E2E8F0"
                        strokeWidth="5"
                      />
                      <circle
                        cx="21"
                        cy="21"
                        r="15.915"
                        fill="transparent"
                        stroke="#2563EB"
                        strokeWidth="5"
                        strokeDasharray={`${slotStats.activePct} ${100 - slotStats.activePct}`}
                        strokeLinecap="round"
                      />
                    </svg>
                    <span className="tabular-nums absolute text-2xl font-extrabold text-slate-900">
                      {doctorsLoading ? "—" : doctors.length}
                    </span>
                  </div>
                  <div>
                    <p className="text-sm font-bold text-slate-900">
                      Doctors On Duty
                    </p>
                    <p className="tabular-nums text-xs font-medium text-slate-500">
                      {slotStats.activePct}% active shifts
                    </p>
                  </div>
                </BentoCard>
              </div>

              {/* Doctors & Availability */}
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

            {/* RIGHT 4 COLUMNS: Calendar + My Appointments + Quick Action Bar */}
            <div className="space-y-5 lg:col-span-4">
              <AppointmentCalendar
                selectedDate={selectedDate}
                appointments={appointments}
                onSelectDate={handleDateChange}
              />

              <MyAppointments
                appointments={appointments}
                patientName={selectedPatient?.name}
                loading={appointmentsLoading}
                onCancelled={handleCancelled}
              />

              {/* Compact ClinicSync AI Quick Bar */}
              <BentoCard padding="p-4">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    launchAssistantWithPrompt(quickPromptDraft);
                  }}
                  className="flex items-center gap-2 rounded-full border border-slate-200/80 bg-slate-50 p-1.5 pl-4"
                >
                  <input
                    type="text"
                    value={quickPromptDraft}
                    onChange={(e) => setQuickPromptDraft(e.target.value)}
                    placeholder="Ask ClinicSync AI..."
                    className="w-full bg-transparent text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none"
                  />
                  <button
                    type="submit"
                    aria-label="Send to AI Assistant"
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#2E7CF6] text-white transition hover:bg-[#1D63FF]"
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

                {/* Medicore Bottom Action Bar: AI | Admin | Book an Appointment */}
                <div className="mt-3 flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveTab("assistant")}
                    title="Open AI Assistant"
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-900 text-white transition hover:bg-slate-800"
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
                        d="M13 10V3L4 14h7v7l9-11h-7z"
                      />
                    </svg>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab("admin")}
                    title="Clinic Admin"
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-slate-200 bg-white text-slate-700 transition hover:bg-slate-50"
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
                        d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"
                      />
                      <circle cx="12" cy="12" r="3" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    disabled={!slotStats.earliestSelection}
                    onClick={() => setBookingSelection(slotStats.earliestSelection)}
                    className="flex-1 rounded-full bg-[#2E7CF6] px-4 py-2.5 text-xs font-semibold text-white shadow-[0_8px_20px_-6px_rgba(46,124,246,0.6)] transition hover:bg-[#1D63FF] disabled:opacity-45"
                  >
                    Book an Appointment
                  </button>
                </div>
              </BentoCard>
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
