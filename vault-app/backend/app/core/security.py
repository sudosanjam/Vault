"""Local-browser security boundary: Host/Origin validation, per-instance session & CSRF."""

import hmac
import ipaddress
import os
import secrets
from typing import Iterable, Optional, Set
from urllib.parse import urlparse

from fastapi import Cookie, Header, HTTPException, Request, status

from app.config import settings

# Per-running-instance secret material (in-memory only; never written to disk, URLs, or logs)
_SESSION_TOKEN: str = secrets.token_urlsafe(32)
_CSRF_TOKEN: str = secrets.token_urlsafe(32)

SESSION_COOKIE_NAME = "vault_session"
CSRF_HEADER_NAME = "X-Vault-CSRF"
STATE_CHANGING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
LOOPBACK_HOSTS = {"127.0.0.1", "localhost", "::1", "[::1]"}


def get_session_token() -> str:
    """Return the current in-memory instance session token."""
    return _SESSION_TOKEN


def get_csrf_token() -> str:
    """Return the current in-memory instance CSRF token."""
    return _CSRF_TOKEN


def _extract_hostname(host_header: str) -> tuple[str, Optional[int]]:
    """Parse Host header into (hostname_lower, port_or_none)."""
    raw = host_header.strip()
    if not raw:
        return "", None
    # Handle IPv6 bracketed host: [::1]:8000
    if raw.startswith("["):
        end_idx = raw.find("]")
        if end_idx == -1:
            return "", None
        host = raw[: end_idx + 1].lower()
        rest = raw[end_idx + 1 :]
        if rest.startswith(":"):
            try:
                return host, int(rest[1:])
            except ValueError:
                return "", None
        return host, None
    if ":" in raw:
        host_part, port_part = raw.rsplit(":", 1)
        try:
            return host_part.lower(), int(port_part)
        except ValueError:
            return "", None
    return raw.lower(), None


def is_lan_mode_active() -> bool:
    """Return True only when LAN mode is explicitly enabled in runtime settings."""
    return bool(settings.ALLOW_LAN or settings.HOST == "0.0.0.0")


def is_allowed_host(host_header: Optional[str]) -> bool:
    """Validate Host header against loopback hosts (or LAN IPs if LAN mode is active)."""
    if not host_header:
        return False

    hostname, port = _extract_hostname(host_header)
    if not hostname:
        return False

    # Starlette TestClient uses 'testserver'
    if hostname == "testserver" and os.environ.get("VAULT_TESTING", "1") == "1":
        return True

    # Port check: if a port is specified, it must match configured server port (or Vite dev port 5173)
    if port is not None and port not in {settings.PORT, 5173}:
        return False

    if hostname in LOOPBACK_HOSTS:
        return True

    if is_lan_mode_active():
        if settings.HOST not in {"0.0.0.0", "127.0.0.1", "localhost"} and hostname == settings.HOST.lower():
            return True
        try:
            addr = ipaddress.IPv4Address(hostname)
            return addr.is_private and not addr.is_loopback and not addr.is_link_local
        except ValueError:
            return False

    return False


def get_allowed_origins() -> Set[str]:
    """Build exact CORS/Origin allowlist (never wildcard)."""
    port = settings.PORT
    origins = {
        f"http://127.0.0.1:{port}",
        f"http://localhost:{port}",
        f"http://[::1]:{port}",
        "http://127.0.0.1:5173",
        "http://localhost:5173",
    }
    for origin in settings.CORS_ORIGINS:
        if origin and origin != "*":
            origins.add(origin.rstrip("/"))
    return origins


def is_allowed_origin(origin_header: Optional[str]) -> bool:
    """Validate browser Origin header against exact allowlist (plus private LAN origin if LAN active)."""
    if not origin_header:
        return True
    clean = origin_header.strip().rstrip("/")
    if clean in get_allowed_origins():
        return True

    if is_lan_mode_active():
        try:
            parsed = urlparse(clean)
            if parsed.scheme == "http" and parsed.hostname and parsed.port in {settings.PORT, None}:
                addr = ipaddress.IPv4Address(parsed.hostname)
                if addr.is_private and not addr.is_loopback and not addr.is_link_local:
                    return True
        except Exception:
            pass
    return False


def verify_same_origin_request(request: Request) -> None:
    """Reject cross-site browser requests based on Host, Origin, Referer, and Sec-Fetch-Site."""
    host = request.headers.get("host")
    if not is_allowed_host(host):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Forbidden: invalid Host header.",
        )

    sec_fetch_site = (request.headers.get("sec-fetch-site") or "").strip().lower()
    if sec_fetch_site == "cross-site":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Forbidden: cross-site request blocked.",
        )

    origin = request.headers.get("origin")
    if origin and not is_allowed_origin(origin):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Forbidden: untrusted Origin.",
        )

    if not origin and request.method in STATE_CHANGING_METHODS:
        referer = request.headers.get("referer")
        if referer:
            parsed = urlparse(referer)
            ref_origin = f"{parsed.scheme}://{parsed.netloc}" if parsed.scheme and parsed.netloc else ""
            if ref_origin and not is_allowed_origin(ref_origin):
                raise HTTPException(
                    status_code=status.HTTP_403_FORBIDDEN,
                    detail="Forbidden: untrusted Referer.",
                )


async def require_session_and_csrf(
    request: Request,
    vault_session: Optional[str] = Cookie(default=None, alias=SESSION_COOKIE_NAME),
    x_vault_csrf: Optional[str] = Header(default=None, alias=CSRF_HEADER_NAME),
) -> None:
    """
    Central FastAPI dependency protecting all /api/v1/* endpoints.
    Requires a valid per-instance HttpOnly session cookie, and for state-changing
    methods also requires the matching X-Vault-CSRF header.
    """
    verify_same_origin_request(request)

    if not vault_session or not hmac.compare_digest(vault_session, _SESSION_TOKEN):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or invalid Vault session.",
        )

    if request.method in STATE_CHANGING_METHODS:
        if not x_vault_csrf or not hmac.compare_digest(x_vault_csrf, _CSRF_TOKEN):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Missing or invalid CSRF token.",
            )
