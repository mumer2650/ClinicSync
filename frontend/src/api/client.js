/**
 * Production API client for ClinicSync.
 * Connects directly to the FastAPI backend (backend/app/routers/{chat,clinic,admin}.py)
 * using the Shared API Contract in IMPLEMENTATION_PLAN.md Section 1.
 */

const DEFAULT_API_BASE_URL =
  import.meta.env?.VITE_API_BASE_URL || "http://localhost:8000";

export function getApiBaseUrl() {
  return DEFAULT_API_BASE_URL.replace(/\/+$/, "");
}

/**
 * Structured error matching FastAPI's unified error envelope:
 * { error: { code, message, details } }
 */
export class ApiClientError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, code?: string, details?: Record<string, any> }} [meta]
   */
  constructor(
    message,
    { status = 500, code = "INTERNAL_ERROR", details = {} } = {}
  ) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function requestJson(path, { method = "GET", body, query, signal } = {}) {
  const url = new URL(`${getApiBaseUrl()}${path}`);
  if (query) {
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== "") {
        url.searchParams.set(key, String(value));
      }
    });
  }

  let response;
  try {
    response = await fetch(url.toString(), {
      method,
      signal,
      headers: {
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  } catch (networkErr) {
    if (networkErr?.name === "AbortError") throw networkErr;
    throw new ApiClientError(
      `Unable to reach ClinicSync API at ${getApiBaseUrl()}. Make sure the FastAPI backend is running.`,
      {
        status: 0,
        code: "NETWORK_ERROR",
        details: { cause: networkErr?.message || String(networkErr) },
      }
    );
  }

  let payload = null;
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json")) {
    payload = await response.json();
  }

  if (!response.ok) {
    const errObj = payload?.error || {};
    throw new ApiClientError(
      errObj.message || `Request failed with HTTP ${response.status}`,
      {
        status: response.status,
        code: errObj.code || "HTTP_ERROR",
        details: errObj.details || {},
      }
    );
  }

  return payload;
}

// ---------------------------------------------------------------------------
// Health & Clinic Portal Endpoints (Phase 2)
// ---------------------------------------------------------------------------

/** GET /health */
export function healthCheck(options = {}) {
  return requestJson("/health", options);
}

/** GET /api/patients */
export function getPatients(options = {}) {
  return requestJson("/api/patients", options);
}

/** GET /api/doctors?specialty=&date= */
export function getDoctors({ specialty, date } = {}, options = {}) {
  return requestJson("/api/doctors", {
    ...options,
    query: { specialty, date },
  });
}

/** GET /api/appointments?patient_id=&status= */
export function getAppointments({ patient_id, status } = {}, options = {}) {
  return requestJson("/api/appointments", {
    ...options,
    query: { patient_id, status },
  });
}

/** POST /api/appointments */
export function createAppointment(payload, options = {}) {
  return requestJson("/api/appointments", {
    ...options,
    method: "POST",
    body: payload,
  });
}

/** DELETE /api/appointments/{id} */
export function cancelAppointment(appointmentId, options = {}) {
  return requestJson(`/api/appointments/${appointmentId}`, {
    ...options,
    method: "DELETE",
  });
}

// ---------------------------------------------------------------------------
// Multi-Agent Chat & HITL Endpoints (Phase 3)
// ---------------------------------------------------------------------------

/** POST /chat */
export function sendChat(
  {
    thread_id,
    patient_id,
    message,
    config_flags = {
      architecture_mode: "full",
      use_memory: true,
      use_guardrail: true,
      use_hitl: true,
    },
  },
  options = {}
) {
  return requestJson("/chat", {
    ...options,
    method: "POST",
    body: {
      thread_id,
      patient_id,
      message,
      config_flags: {
        architecture_mode: config_flags.architecture_mode ?? "full",
        use_memory: config_flags.use_memory ?? true,
        use_guardrail: config_flags.use_guardrail ?? true,
        use_hitl: config_flags.use_hitl ?? true,
      },
    },
  });
}

/** POST /chat/resume */
export function resumeChat(
  { thread_id, approved, user_note = null },
  options = {}
) {
  return requestJson("/chat/resume", {
    ...options,
    method: "POST",
    body: { thread_id, approved, user_note },
  });
}

// ---------------------------------------------------------------------------
// Admin & Audit Endpoints (Phase 4)
// ---------------------------------------------------------------------------

/** GET /api/audit?thread_id= */
export function getAuditLogs({ thread_id } = {}, options = {}) {
  return requestJson("/api/audit", {
    ...options,
    query: { thread_id },
  });
}

/** PATCH /api/admin/shifts */
export function updateShift(
  { shift_id, status, delay_minutes = null },
  options = {}
) {
  return requestJson("/api/admin/shifts", {
    ...options,
    method: "PATCH",
    body: { shift_id, status, delay_minutes },
  });
}

/** POST /api/admin/seed-reset */
export function resetSeed(payload = {}, options = {}) {
  return requestJson("/api/admin/seed-reset", {
    ...options,
    method: "POST",
    body: payload?.reference_date ? { reference_date: payload.reference_date } : {},
  });
}

/** GET /api/admin/eval-results */
export function getEvalResults(options = {}) {
  return requestJson("/api/admin/eval-results", options);
}

export const apiClient = {
  getApiBaseUrl,
  healthCheck,
  getPatients,
  getDoctors,
  getAppointments,
  createAppointment,
  cancelAppointment,
  sendChat,
  resumeChat,
  getAuditLogs,
  updateShift,
  resetSeed,
  getEvalResults,
};

export default apiClient;
