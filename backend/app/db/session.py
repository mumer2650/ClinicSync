"""Database session management for ClinicSync (read-write, read-only, and checkpoints)."""

from collections.abc import Generator
import os
from pathlib import Path
import sqlite3

from dotenv import load_dotenv
from sqlalchemy import Engine, create_engine, event
from sqlalchemy.orm import Session, sessionmaker

from app.db.models import Base

# Resolve project root: backend/app/db/session.py -> ClinicSync/
_PROJECT_ROOT = Path(__file__).resolve().parents[3]
load_dotenv(_PROJECT_ROOT / ".env")


def _resolve_path(env_var: str, default_relative: str) -> Path:
    """Resolve a path from an env var relative to project root if not absolute."""
    raw = os.getenv(env_var, default_relative)
    p = Path(raw)
    if not p.is_absolute():
        p = _PROJECT_ROOT / p
    p.parent.mkdir(parents=True, exist_ok=True)
    return p.resolve()


def get_clinic_db_path() -> Path:
    """Return the resolved path to clinic.db."""
    return _resolve_path("DB_PATH", "backend/data/clinic.db")


def get_checkpoints_db_path() -> Path:
    """Return the resolved path to checkpoints.db."""
    return _resolve_path("CHECKPOINTS_DB_PATH", "backend/data/checkpoints.db")


def _apply_sqlite_pragmas(dbapi_conn: sqlite3.Connection, _connection_record: object) -> None:
    """Configure WAL mode, busy timeout, and foreign keys on every SQLite connection."""
    cursor = dbapi_conn.cursor()
    cursor.execute("PRAGMA journal_mode=WAL;")
    cursor.execute("PRAGMA synchronous=NORMAL;")
    cursor.execute("PRAGMA busy_timeout=5000;")
    cursor.execute("PRAGMA foreign_keys=ON;")
    cursor.close()


def create_clinic_engine(db_path: Path | None = None) -> Engine:
    """Create a SQLAlchemy engine for clinic.db with WAL and foreign-key PRAGMAs."""
    target = db_path or get_clinic_db_path()
    target.parent.mkdir(parents=True, exist_ok=True)
    eng = create_engine(
        f"sqlite:///{target.as_posix()}",
        connect_args={"check_same_thread": False, "timeout": 5.0},
        future=True,
    )
    event.listen(eng, "connect", _apply_sqlite_pragmas)
    return eng


engine = create_clinic_engine()
SessionLocal = sessionmaker(bind=engine, autoflush=False, autocommit=False, expire_on_commit=False)


def init_db(target_engine: Engine | None = None) -> None:
    """Create all domain tables if they do not exist."""
    Base.metadata.create_all(bind=target_engine or engine)


def get_db() -> Generator[Session, None, None]:
    """FastAPI dependency yielding a read-write SQLAlchemy Session."""
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


def get_readonly_connection(db_path: Path | str | None = None) -> sqlite3.Connection:
    """Open a strict read-only SQLite URI connection (mode=ro) for agent read tools."""
    target = (Path(db_path) if db_path else get_clinic_db_path()).resolve()
    uri = f"file:{target.as_posix()}?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=5.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA busy_timeout=5000;")
    return conn


def reset_checkpoints_db(checkpoints_path: Path | None = None) -> None:
    """Remove checkpoints.db and its WAL/SHM sidecars so stale threads never leak."""
    target = checkpoints_path or get_checkpoints_db_path()
    for suffix in ("", "-wal", "-shm"):
        candidate = Path(f"{target}{suffix}")
        if candidate.exists():
            candidate.unlink()
