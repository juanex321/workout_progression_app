import sys
from pathlib import Path
import traceback

_here = Path(__file__).resolve().parent   # .../api/
_root = _here.parent                       # .../workout_progression_app/

# api/ first — api-specific modules (deps, schemas, routes, db, services) take priority.
# root second — shared modules (progression, plan) are imported from there directly,
# so there are no local copies that can drift out of sync.
sys.path.insert(0, str(_root))
sys.path.insert(0, str(_here))

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from routes import sessions, exercises, feedback
from db import (
    _hosted_runtime_detected,
    get_database_runtime_info,
    ensure_schema_columns,
    init_db,
    seed_default_data,
    switch_to_sqlite_fallback,
)

app = FastAPI(title="Workout Progression API")
STARTUP_ERROR: str | None = None

import os

_frontend_url = os.environ.get("FRONTEND_URL", "")
_allowed_origins = ["http://localhost:3000", "http://localhost:3001"]
if _frontend_url:
    _allowed_origins.append(_frontend_url)

app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(sessions.router, prefix="/api/sessions", tags=["sessions"])
app.include_router(exercises.router, prefix="/api", tags=["exercises"])
app.include_router(feedback.router, prefix="/api/feedback", tags=["feedback"])


from fastapi.responses import JSONResponse
from sqlalchemy.exc import DataError, IntegrityError


# Errors a retry can never fix get a 4xx so the offline outbox drops them
# instead of retrying forever. Unique violations stay 500: they come from
# insert races and succeed on retry. Mirrors frontend/src/server/http.ts.
@app.exception_handler(DataError)
async def _data_error(_request, exc):
    return JSONResponse({"detail": str(exc.orig)}, status_code=422)


@app.exception_handler(IntegrityError)
async def _integrity_error(_request, exc):
    message = str(exc.orig)
    if "unique" in message.lower() or "duplicate key" in message.lower():
        return JSONResponse({"detail": "Internal Server Error"}, status_code=500)
    return JSONResponse({"detail": message}, status_code=409)


# With APP_KEY set, /api/* answers only requests carrying it in x-app-key
# (the app sends NEXT_PUBLIC_APP_KEY). Mirrors frontend/src/proxy.ts.
@app.middleware("http")
async def _require_app_key(request, call_next):
    key = os.environ.get("APP_KEY")
    path = request.url.path
    if (
        key
        and path.startswith("/api/")
        and path != "/api/health"
        and request.method != "OPTIONS"
        and request.headers.get("x-app-key") != key
    ):
        return JSONResponse({"detail": "Unauthorized"}, status_code=401)
    return await call_next(request)


@app.on_event("startup")
def startup():
    # Create tables and seed baseline data for fresh deployments.
    global STARTUP_ERROR
    # Opt in only after running `python -m api.bootstrap` against this database.
    # Existing deployments and local development retain automatic initialization.
    if os.environ.get("SKIP_DB_INIT", "").strip().lower() in {"1", "true", "yes"}:
        # Still add new nullable columns: the ORM selects them on every query.
        ensure_schema_columns()
        return
    try:
        init_db()
        seed_default_data()
        STARTUP_ERROR = None
    except Exception as exc:
        STARTUP_ERROR = f"{type(exc).__name__}: {exc}"
        print("Startup initialization failed:")
        print(STARTUP_ERROR)
        print(traceback.format_exc())
        if _hosted_runtime_detected():
            # In production, surface the error rather than masking it with SQLite.
            raise
        # Local dev only: keep service available while DB credentials are being fixed.
        try:
            switch_to_sqlite_fallback(STARTUP_ERROR)
            init_db()
            seed_default_data()
        except Exception as fallback_exc:
            STARTUP_ERROR = f"{STARTUP_ERROR} | sqlite_fallback_failed: {type(fallback_exc).__name__}: {fallback_exc}"


@app.get("/api/health")
def health_check():
    payload = {"status": "ok", "database": get_database_runtime_info()}
    if STARTUP_ERROR:
        payload["startup_error"] = STARTUP_ERROR
    return payload
