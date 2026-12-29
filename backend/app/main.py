"""FastAPI application entrypoint for ClinicSync."""

from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.db.session import init_db
from app.errors import ApiError
from app.routers import admin, chat, clinic


@asynccontextmanager
async def lifespan(_app: FastAPI):
    """Ensure SQLite domain tables exist on startup."""
    init_db()
    yield


app = FastAPI(
    title="ClinicSync API",
    description="Multi-Agent Outpatient Clinic & Appointment Assistant",
    version="0.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(ApiError)
async def api_error_handler(_request: Request, exc: ApiError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={
            "error": {
                "code": exc.code,
                "message": exc.message,
                "details": exc.details,
            }
        },
    )


@app.exception_handler(RequestValidationError)
async def validation_error_handler(_request: Request, exc: RequestValidationError) -> JSONResponse:
    return JSONResponse(
        status_code=422,
        content={
            "error": {
                "code": "VALIDATION_ERROR",
                "message": "Request validation failed.",
                "details": {"errors": exc.errors()},
            }
        },
    )


@app.exception_handler(Exception)
async def unhandled_error_handler(_request: Request, exc: Exception) -> JSONResponse:
    msg = str(exc)
    is_timeout = (
        "timeout" in type(exc).__name__.lower()
        or "timed out" in msg.lower()
        or "504" in msg
        or "deadline_exceeded" in msg.lower()
    )
    is_rate_limit = "429" in msg or "resource_exhausted" in msg.lower() or "quota" in msg.lower()
    is_overloaded = "503" in msg or "unavailable" in msg.lower() or "high demand" in msg.lower()

    if is_timeout:
        status_code, code = 504, "LLM_TIMEOUT"
        friendly = "The AI model timed out. Please try again in a moment."
    elif is_rate_limit:
        status_code, code = 429, "RATE_LIMIT"
        friendly = "The Gemini API rate limit was reached. Please wait a few seconds and retry."
    elif is_overloaded:
        status_code, code = 503, "MODEL_OVERLOADED"
        friendly = "Gemini is temporarily experiencing high demand (503). Please try again in a few seconds."
    else:
        status_code, code = 500, "INTERNAL_ERROR"
        friendly = f"Internal server error: {msg}"

    return JSONResponse(
        status_code=status_code,
        content={"error": {"code": code, "message": friendly, "details": {}}},
    )


app.include_router(chat.router)
app.include_router(clinic.router)
app.include_router(admin.router)


@app.get("/health")
def health_check() -> dict[str, str]:
    """Basic health check endpoint."""
    return {"status": "ok"}
