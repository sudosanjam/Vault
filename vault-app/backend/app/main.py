"""Main FastAPI application entrypoint for Vault."""

from contextlib import asynccontextmanager
from pathlib import Path
import os
from fastapi import Cookie, FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from app.api.deps import ServiceContainer
from app.api.v1.api import api_router, sync_peer_router
from app.config import settings
from app.core.security import (
    CSRF_HEADER_NAME,
    SESSION_COOKIE_NAME,
    get_allowed_origins,
    get_csrf_token,
    get_session_token,
    is_allowed_host,
    verify_same_origin_request,
)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup: Initialize service container & check index
    container = ServiceContainer.get_instance()
    vault_cfg = container.vault.get_config()
    
    # Auto backup on startup if enabled
    if vault_cfg.get("auto_backup_on_startup", False):
        try:
            print("[Vault] Creating automatic startup backup...")
            container.backup_service.create_backup("startup")
        except Exception as e:
            print(f"[Vault] Startup auto-backup failed: {e}")
            
    yield
    # Shutdown
    print("[Vault] Shutting down cleanly.")


app = FastAPI(
    title="Vault",
    description="Local-First Personal Knowledge Graph and Information Management System",
    version=settings.VERSION,
    lifespan=lifespan,
)

# CORS configuration — exact origin allowlist only (never wildcard with credentials)
app.add_middleware(
    CORSMiddleware,
    allow_origins=list(get_allowed_origins()),
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Content-Type", CSRF_HEADER_NAME],
)


@app.middleware("http")
async def security_boundary_middleware(request: Request, call_next):
    """Enforce strict Host header and same-origin validation across all requests."""
    if not is_allowed_host(request.headers.get("host")):
        return JSONResponse(status_code=403, content={"detail": "Forbidden: invalid Host header."})

    if request.method != "OPTIONS":
        try:
            verify_same_origin_request(request)
        except HTTPException as exc:
            return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})

    return await call_next(request)


@app.get("/api/v1/system/session", tags=["System"])
def bootstrap_session(request: Request, response: Response):
    """Bootstrap per-instance HttpOnly session cookie and in-memory CSRF token."""
    verify_same_origin_request(request)
    response.set_cookie(
        key=SESSION_COOKIE_NAME,
        value=get_session_token(),
        httponly=True,
        samesite="strict",
        secure=False,
        path="/",
    )
    return {"csrf_token": get_csrf_token()}


# Include v1 API routes (all protected by session + CSRF dependency)
app.include_router(api_router)
app.include_router(sync_peer_router, prefix="/api/v1")


@app.get("/health", tags=["System"])
def health_check():
    """Minimal readiness probe; does not disclose absolute vault path or host details."""
    container = ServiceContainer.get_instance()
    return {
        "status": "healthy",
        "app": "Vault",
        "version": settings.VERSION,
        "is_accessible": container.vault.root_path.exists(),
    }


# Frontend static files mounting (for single-origin deployment)
frontend_dist = Path(__file__).resolve().parent.parent.parent / "frontend" / "dist"
if settings.FRONTEND_DIST_DIR:
    frontend_dist = Path(settings.FRONTEND_DIST_DIR).resolve()


@app.api_route("/favicon.ico", methods=["GET", "HEAD"], include_in_schema=False)
async def get_favicon():
    """Explicitly serve favicon.ico for browser bookmarks and tabs."""
    ico_dist = frontend_dist / "favicon.ico"
    if ico_dist.exists():
        return FileResponse(ico_dist, media_type="image/x-icon")
    ico_public = Path(__file__).resolve().parent.parent.parent / "frontend" / "public" / "favicon.ico"
    if ico_public.exists():
        return FileResponse(ico_public, media_type="image/x-icon")
    return HTMLResponse(status_code=204)


@app.get("/attachments/{file_path:path}", include_in_schema=False)
async def serve_direct_attachment(
    file_path: str,
    vault_session: str | None = Cookie(default=None, alias=SESSION_COOKIE_NAME),
):
    """Direct URL access to vault media attachments (requires active session)."""
    import hmac
    if not vault_session or not hmac.compare_digest(vault_session, get_session_token()):
        raise HTTPException(status_code=401, detail="Missing or invalid Vault session.")
    container = ServiceContainer.get_instance()
    abs_path = container.vault.attachments_dir / file_path
    if (
        not container.vault.is_safe_path(abs_path, base_dir=container.vault.attachments_dir)
        or not abs_path.exists()
        or not abs_path.is_file()
    ):
        raise HTTPException(status_code=404, detail="Attachment not found.")
    return FileResponse(str(abs_path.resolve()))


if frontend_dist.exists() and (frontend_dist / "index.html").exists():
    app.mount("/assets", StaticFiles(directory=str(frontend_dist / "assets")), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    async def serve_spa(full_path: str):
        # Don't intercept API routes
        if full_path.startswith("api/") or full_path == "health":
            raise HTTPException(status_code=404, detail="API endpoint not found")
        file_path = frontend_dist / full_path
        if file_path.exists() and file_path.is_file():
            return FileResponse(file_path)
        return FileResponse(
            frontend_dist / "index.html",
            headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
        )

