"""Trusted LAN Sync API endpoints — explicit pairing, HMAC-SHA256 peer auth, SSRF guards, and conflict detection."""

from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
import hashlib
import hmac
import ipaddress
import json
from pathlib import Path
import re
import secrets
import socket
import subprocess
import time
from typing import Any, Dict, List, Optional, Set, Tuple
from urllib.parse import urlparse
import uuid
from fastapi import APIRouter, Cookie, Depends, File, Form, Header, HTTPException, Request, UploadFile, status
from fastapi.responses import PlainTextResponse
import httpx
from pydantic import BaseModel

from app.api.deps import ServiceContainer, get_services
from app.config import load_session_state, save_session_state, settings
from app.core.security import SESSION_COOKIE_NAME, get_session_token, is_lan_mode_active

router = APIRouter(prefix="/sync", tags=["Sync"])
peer_router = APIRouter(prefix="/sync", tags=["Sync Peer"])

PROTOCOL_VERSION = "2.0"
MAX_MANIFEST_BYTES = 10 * 1024 * 1024  # 10 MB
MAX_NOTE_BYTES = 10 * 1024 * 1024      # 10 MB
MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024  # 50 MB
PAIRING_TTL_SECONDS = 300
REPLAY_WINDOW_SECONDS = 120

# In-memory pairing codes and replay-protection nonce cache
_ACTIVE_PAIRING_CODES: Dict[str, Dict[str, Any]] = {}  # code -> {expires_at, used}
_USED_NONCES: Dict[str, float] = {}  # nonce -> seen_timestamp


# ─── Identity & Pairing Helpers ───────────────────────────────────────────────

def _get_or_create_device_id() -> str:
    state = load_session_state()
    dev_id = state.get("device_id")
    if not dev_id:
        dev_id = f"dev_{uuid.uuid4().hex[:12]}"
        save_session_state({"device_id": dev_id})
    return dev_id


def _get_paired_peers() -> Dict[str, Dict[str, Any]]:
    state = load_session_state()
    return dict(state.get("paired_peers") or {})


def _save_paired_peers(peers: Dict[str, Dict[str, Any]]) -> None:
    save_session_state({"paired_peers": peers})


def _prune_nonces(now: float) -> None:
    expired = [n for n, ts in _USED_NONCES.items() if now - ts > REPLAY_WINDOW_SECONDS * 2]
    for n in expired:
        _USED_NONCES.pop(n, None)


def _sign_peer_request(
    shared_secret: str,
    method: str,
    path: str,
    timestamp: str,
    nonce: str,
    body_sha256: str = "",
) -> str:
    msg = f"{method.upper()}:{path}:{timestamp}:{nonce}:{body_sha256}".encode("utf-8")
    return hmac.new(shared_secret.encode("utf-8"), msg, hashlib.sha256).hexdigest()


def _build_peer_headers(shared_secret: str, method: str, path: str, body_bytes: bytes = b"") -> Dict[str, str]:
    ts = str(int(time.time()))
    nonce = secrets.token_hex(16)
    body_hash = hashlib.sha256(body_bytes).hexdigest() if body_bytes else ""
    sig = _sign_peer_request(shared_secret, method, path, ts, nonce, body_hash)
    return {
        "X-Vault-Peer-Id": _get_or_create_device_id(),
        "X-Vault-Peer-Timestamp": ts,
        "X-Vault-Peer-Nonce": nonce,
        "X-Vault-Peer-Signature": sig,
        "X-Vault-Body-SHA256": body_hash,
    }


def verify_sync_caller(
    request: Request,
    vault_session: Optional[str] = Cookie(default=None, alias=SESSION_COOKIE_NAME),
    x_vault_peer_id: Optional[str] = Header(default=None, alias="X-Vault-Peer-Id"),
    x_vault_peer_ts: Optional[str] = Header(default=None, alias="X-Vault-Peer-Timestamp"),
    x_vault_peer_nonce: Optional[str] = Header(default=None, alias="X-Vault-Peer-Nonce"),
    x_vault_peer_sig: Optional[str] = Header(default=None, alias="X-Vault-Peer-Signature"),
    x_vault_body_sha: Optional[str] = Header(default="", alias="X-Vault-Body-SHA256"),
) -> str:
    """
    Authenticate either:
      1) Local browser session (HttpOnly cookie), OR
      2) Explicitly paired remote peer using HMAC-SHA256 + timestamp + nonce replay protection.
    """
    if vault_session and hmac.compare_digest(vault_session, get_session_token()):
        return "local-browser"

    if not (x_vault_peer_id and x_vault_peer_ts and x_vault_peer_nonce and x_vault_peer_sig):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Sync requires an authenticated local session or paired peer credentials.",
        )

    peers = _get_paired_peers()
    peer = peers.get(x_vault_peer_id)
    if not peer or peer.get("revoked"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Peer is not paired or has been revoked.")

    try:
        ts_val = int(x_vault_peer_ts)
    except ValueError:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Invalid peer timestamp.")

    now = time.time()
    if abs(now - ts_val) > REPLAY_WINDOW_SECONDS:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Peer request timestamp expired.")

    _prune_nonces(now)
    if x_vault_peer_nonce in _USED_NONCES:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="Replay detected: nonce already used.")

    expected_sig = _sign_peer_request(
        peer["shared_secret"],
        request.method,
        request.url.path,
        x_vault_peer_ts,
        x_vault_peer_nonce,
        x_vault_body_sha or "",
    )
    if not hmac.compare_digest(expected_sig, x_vault_peer_sig):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid peer HMAC signature.")

    _USED_NONCES[x_vault_peer_nonce] = now
    return x_vault_peer_id


# ─── Network & SSRF Helpers ───────────────────────────────────────────────────

def _is_private_lan_ip(ip: str) -> bool:
    """Return True if ip is a non-loopback, non-link-local private IPv4 address."""
    try:
        addr = ipaddress.IPv4Address(ip)
        return addr.is_private and not addr.is_loopback and not addr.is_link_local and not addr.is_multicast
    except Exception:
        return False


def _ip_priority(ip: str) -> int:
    if ip.startswith("192.168."):
        return 0
    if ip.startswith("172."):
        return 1
    if ip.startswith("10."):
        return 2
    return 3


def _get_all_lan_ips() -> List[str]:
    found: Set[str] = set()
    for target in [("8.8.8.8", 80), ("192.168.1.1", 80), ("10.0.0.1", 80)]:
        try:
            s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            s.settimeout(0.2)
            s.connect(target)
            ip = s.getsockname()[0]
            s.close()
            if ip and not ip.startswith("127.") and not ip.startswith("169.254."):
                found.add(ip)
        except Exception:
            pass

    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith("127.") and not ip.startswith("169.254."):
                found.add(ip)
    except Exception:
        pass

    for cmd in [["ip", "-4", "addr", "show"], ["ifconfig"]]:
        try:
            out = subprocess.check_output(cmd, stderr=subprocess.DEVNULL, text=True, timeout=1.5)
            for match in re.findall(r"\binet\s+(\d+\.\d+\.\d+\.\d+)", out):
                if not match.startswith("127.") and not match.startswith("169.254."):
                    found.add(match)
            if found:
                break
        except Exception:
            pass

    return sorted(found, key=_ip_priority)


def _get_lan_ip() -> str:
    ips = _get_all_lan_ips()
    return ips[0] if ips else "127.0.0.1"


def _sha256_file(path: Path) -> str:
    """Return hex SHA-256 of file contents."""
    try:
        h = hashlib.sha256()
        with open(path, "rb") as f:
            while chunk := f.read(65536):
                h.update(chunk)
        return h.hexdigest()
    except Exception:
        return ""


def _mtime_iso(path: Path) -> str:
    try:
        ts = path.stat().st_mtime
        return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat()
    except Exception:
        return ""


def _validate_peer_url(url: str, default_port: int = 8000, allow_loopback: bool = False) -> str:
    """Validate and normalize peer URL, preventing SSRF (schemes, creds, loopback/link-local/public IPs)."""
    clean = (url or "").strip()
    if not clean:
        raise ValueError("Peer URL or IP cannot be empty.")
    if not clean.startswith("http://") and not clean.startswith("https://"):
        clean = f"http://{clean}"

    parsed = urlparse(clean)
    if parsed.scheme not in {"http", "https"}:
        raise ValueError("Only http:// or https:// peer URLs are allowed.")
    if parsed.username or parsed.password:
        raise ValueError("Credentials in peer URLs are not allowed.")
    if not parsed.hostname:
        raise ValueError("Peer URL is missing a hostname.")

    port = parsed.port or (443 if parsed.scheme == "https" else default_port)
    if port < 1024 and port not in {80, 443}:
        raise ValueError(f"Unexpected peer port: {port}")

    # Resolve hostname and verify all returned IPs are permitted private LAN addresses
    try:
        infos = socket.getaddrinfo(parsed.hostname, port, socket.AF_INET, socket.SOCK_STREAM)
    except socket.gaierror as exc:
        raise ValueError(f"Cannot resolve peer hostname '{parsed.hostname}': {exc}") from exc

    if not infos:
        raise ValueError(f"No IPv4 address resolved for '{parsed.hostname}'.")

    for info in infos:
        resolved_ip = info[4][0]
        try:
            addr = ipaddress.IPv4Address(resolved_ip)
        except ValueError as exc:
            raise ValueError(f"Invalid resolved IP: {resolved_ip}") from exc

        if addr.is_loopback:
            if not allow_loopback:
                raise ValueError("Loopback peer addresses are blocked by SSRF policy.")
        elif addr.is_link_local or addr.is_multicast or addr.is_unspecified:
            raise ValueError(f"Unsafe peer address blocked: {resolved_ip}")
        elif not addr.is_private:
            raise ValueError(f"Public/non-LAN peer address blocked: {resolved_ip}")

    return f"{parsed.scheme}://{parsed.hostname}:{port}"


def _is_port_open(ip: str, port: int = 8000, timeout: float = 0.45) -> bool:
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    s.settimeout(timeout)
    try:
        return s.connect_ex((ip, port)) == 0
    except Exception:
        return False
    finally:
        try:
            s.close()
        except Exception:
            pass


def _probe_ip(ip: str, port: int = 8000) -> Optional[Dict[str, Any]]:
    if not _is_port_open(ip, port):
        return None
    url = f"http://{ip}:{port}/health"
    try:
        with httpx.Client(timeout=2.0, trust_env=False, follow_redirects=False) as client:
            resp = client.get(url)
            if resp.status_code == 200:
                data = resp.json()
                if data.get("app") == "Vault":
                    return {
                        "ip": ip,
                        "port": port,
                        "url": f"http://{ip}:{port}",
                        "vault_name": "Vault Peer",
                        "version": data.get("version", "1.0.0"),
                    }
    except Exception:
        pass
    return None


# ─── Schemas ──────────────────────────────────────────────────────────────────

class SyncConfigPayload(BaseModel):
    lan_enabled: bool = False
    lan_port: int = 8000


class PairInitiatePayload(BaseModel):
    peer_url: str
    pairing_code: str
    allow_loopback: bool = False


class PairAcceptPayload(BaseModel):
    pairing_code: str
    peer_id: str
    peer_name: str = "Vault Device"


class PeerSyncPayload(BaseModel):
    peer_url: str
    direction: str = "bidirectional"  # "bidirectional", "pull", "push"
    conflict_policy: str = "skip"     # "skip", "keep_local", "keep_remote"
    dry_run: bool = False
    allow_loopback: bool = False


# ─── Endpoints ────────────────────────────────────────────────────────────────

@router.get("/info")
def get_sync_info(services: ServiceContainer = Depends(get_services)) -> Dict[str, Any]:
    """Return server identity, IP addresses, and LAN sync configuration."""
    cfg = services.vault.get_config()
    lan_enabled: bool = bool(cfg.get("lan_enabled", False))
    lan_port: int = int(cfg.get("lan_port", settings.PORT))
    vault_name = services.vault.root_path.name
    lan_reachable = is_lan_mode_active()
    lan_ip = _get_lan_ip() if lan_reachable else "127.0.0.1"

    return {
        "device_id": _get_or_create_device_id(),
        "protocol_version": PROTOCOL_VERSION,
        "vault_name": vault_name,
        "lan_enabled": lan_enabled,
        "lan_reachable": lan_reachable,
        "bound_host": settings.HOST,
        "server_ip": lan_ip,
        "port": lan_port,
        "local_url": f"http://127.0.0.1:{lan_port}",
        "lan_url": f"http://{lan_ip}:{lan_port}" if lan_reachable else f"http://127.0.0.1:{lan_port}",
        "vault_path": str(services.vault.root_path),
        "app": "Vault",
    }


@router.put("/config")
def update_sync_config(
    payload: SyncConfigPayload,
    services: ServiceContainer = Depends(get_services),
) -> Dict[str, Any]:
    current = services.vault.get_config()
    current["lan_enabled"] = payload.lan_enabled
    current["lan_port"] = payload.lan_port
    services.vault.save_config(current)
    return {
        "status": "saved",
        "lan_enabled": payload.lan_enabled,
        "lan_port": payload.lan_port,
        "message": "LAN sync settings updated successfully.",
    }


@router.post("/pair/code")
def generate_pairing_code() -> Dict[str, Any]:
    """Generate a single-use, short-lived pairing code for explicit device pairing."""
    now = time.time()
    # Prune expired codes
    for c in list(_ACTIVE_PAIRING_CODES.keys()):
        if _ACTIVE_PAIRING_CODES[c]["expires_at"] < now:
            _ACTIVE_PAIRING_CODES.pop(c, None)

    code = f"{secrets.randbelow(900000) + 100000}"
    _ACTIVE_PAIRING_CODES[code] = {"expires_at": now + PAIRING_TTL_SECONDS, "used": False}
    return {
        "pairing_code": code,
        "device_id": _get_or_create_device_id(),
        "expires_in_seconds": PAIRING_TTL_SECONDS,
    }


@peer_router.post("/pair/accept")
def accept_pairing(
    payload: PairAcceptPayload,
    services: ServiceContainer = Depends(get_services),
) -> Dict[str, Any]:
    """Accept a pairing request from a remote peer presenting a valid single-use pairing code."""
    now = time.time()
    matched_code = None
    for c in list(_ACTIVE_PAIRING_CODES.keys()):
        if hmac.compare_digest(c, payload.pairing_code.strip()):
            matched_code = c
            break

    if not matched_code:
        raise HTTPException(status_code=403, detail="Invalid pairing code.")

    entry = _ACTIVE_PAIRING_CODES[matched_code]
    if entry["used"] or entry["expires_at"] < now:
        _ACTIVE_PAIRING_CODES.pop(matched_code, None)
        raise HTTPException(status_code=403, detail="Pairing code expired or already used.")

    entry["used"] = True
    _ACTIVE_PAIRING_CODES.pop(matched_code, None)

    shared_secret = secrets.token_hex(32)
    peers = _get_paired_peers()
    peers[payload.peer_id] = {
        "peer_id": payload.peer_id,
        "peer_name": payload.peer_name,
        "shared_secret": shared_secret,
        "paired_at": datetime.now(tz=timezone.utc).isoformat(),
        "revoked": False,
    }
    _save_paired_peers(peers)

    return {
        "status": "paired",
        "peer_id": _get_or_create_device_id(),
        "peer_name": services.vault.root_path.name,
        "shared_secret": shared_secret,
        "protocol_version": PROTOCOL_VERSION,
    }


@router.post("/pair/initiate")
async def initiate_pairing(
    payload: PairInitiatePayload,
    services: ServiceContainer = Depends(get_services),
) -> Dict[str, Any]:
    """Initiate explicit pairing with a remote peer using its displayed pairing code."""
    try:
        target_url = _validate_peer_url(payload.peer_url, allow_loopback=payload.allow_loopback)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    my_id = _get_or_create_device_id()
    async with httpx.AsyncClient(timeout=httpx.Timeout(10.0, connect=4.0), trust_env=False, follow_redirects=False) as client:
        resp = await client.post(
            f"{target_url}/api/v1/sync/pair/accept",
            json={
                "pairing_code": payload.pairing_code.strip(),
                "peer_id": my_id,
                "peer_name": services.vault.root_path.name,
            },
        )
        if resp.status_code != 200:
            raise HTTPException(status_code=resp.status_code, detail=f"Pairing rejected: {resp.text[:200]}")
        data = resp.json()

    peers = _get_paired_peers()
    peers[data["peer_id"]] = {
        "peer_id": data["peer_id"],
        "peer_name": data.get("peer_name", "Vault Peer"),
        "peer_url": target_url,
        "shared_secret": data["shared_secret"],
        "paired_at": datetime.now(tz=timezone.utc).isoformat(),
        "revoked": False,
    }
    _save_paired_peers(peers)
    return {
        "status": "paired",
        "peer_id": data["peer_id"],
        "peer_name": data.get("peer_name", "Vault Peer"),
        "peer_url": target_url,
    }


@router.get("/paired-peers")
def list_paired_peers() -> List[Dict[str, Any]]:
    """List paired peers without exposing shared secrets."""
    peers = _get_paired_peers()
    return [
        {
            "peer_id": p["peer_id"],
            "peer_name": p.get("peer_name", "Vault Peer"),
            "peer_url": p.get("peer_url", ""),
            "paired_at": p.get("paired_at", ""),
            "revoked": bool(p.get("revoked", False)),
        }
        for p in peers.values()
        if not p.get("revoked", False)
    ]


@router.delete("/peers/{peer_id}")
def revoke_paired_peer(peer_id: str) -> Dict[str, Any]:
    """Revoke a paired peer immediately."""
    peers = _get_paired_peers()
    if peer_id not in peers:
        raise HTTPException(status_code=404, detail="Paired peer not found.")
    peers[peer_id]["revoked"] = True
    _save_paired_peers(peers)
    return {"status": "revoked", "peer_id": peer_id}


@peer_router.get("/manifest")
def get_sync_manifest(
    caller: str = Depends(verify_sync_caller),
    services: ServiceContainer = Depends(get_services),
) -> Dict[str, Any]:
    """Return SHA-256 sync manifest for authenticated local session or paired peer."""
    notes_dir = services.vault.nodes_dir
    images_dir = services.vault.attachments_dir / "images"

    notes_manifest: List[Dict[str, Any]] = []
    if notes_dir.exists():
        for md_file in sorted(notes_dir.glob("*.md")):
            try:
                if md_file.is_symlink() or not md_file.is_file():
                    continue
                notes_manifest.append({
                    "id": md_file.stem,
                    "filename": md_file.name,
                    "file_hash": _sha256_file(md_file),
                    "modified_at": _mtime_iso(md_file),
                    "size_bytes": md_file.stat().st_size,
                })
            except OSError:
                continue

    attachments_manifest: List[Dict[str, Any]] = []
    if images_dir.exists():
        for img_file in sorted(images_dir.iterdir()):
            try:
                if img_file.is_symlink() or not img_file.is_file() or img_file.name.startswith("."):
                    continue
                rel_path = f"attachments/images/{img_file.name}"
                attachments_manifest.append({
                    "name": img_file.name,
                    "relative_path": rel_path,
                    "file_hash": _sha256_file(img_file),
                    "modified_at": _mtime_iso(img_file),
                    "size_bytes": img_file.stat().st_size,
                })
            except OSError:
                continue

    return {
        "protocol_version": PROTOCOL_VERSION,
        "device_id": _get_or_create_device_id(),
        "vault_name": services.vault.root_path.name,
        "generated_at": datetime.now(tz=timezone.utc).isoformat(),
        "notes_count": len(notes_manifest),
        "attachments_count": len(attachments_manifest),
        "notes": notes_manifest,
        "attachments": attachments_manifest,
    }


@peer_router.get("/notes/{note_id}/raw", response_class=PlainTextResponse)
def get_note_raw(
    note_id: str,
    caller: str = Depends(verify_sync_caller),
    services: ServiceContainer = Depends(get_services),
) -> str:
    safe_id = Path(note_id).name
    if not safe_id or safe_id != note_id or safe_id.startswith("."):
        raise HTTPException(status_code=400, detail="Invalid note_id.")
    md_file = services.vault.nodes_dir / f"{safe_id}.md"
    if not services.vault.is_safe_path(md_file, base_dir=services.vault.nodes_dir) or not md_file.exists():
        raise HTTPException(status_code=404, detail=f"Note '{note_id}' not found.")
    return md_file.read_text(encoding="utf-8")


@peer_router.post("/push/note")
async def push_note(
    note_id: str = Form(...),
    content: str = Form(...),
    expected_sha256: Optional[str] = Form(None),
    reindex: bool = Form(True),
    caller: str = Depends(verify_sync_caller),
    services: ServiceContainer = Depends(get_services),
) -> Dict[str, Any]:
    safe_id = Path(note_id).name
    if not safe_id or safe_id != note_id or safe_id.startswith("."):
        raise HTTPException(status_code=400, detail="Invalid note_id.")

    raw_bytes = content.encode("utf-8")
    if len(raw_bytes) > MAX_NOTE_BYTES:
        raise HTTPException(status_code=413, detail="Note payload exceeds maximum allowed size.")

    actual_hash = hashlib.sha256(raw_bytes).hexdigest()
    if expected_sha256 and not hmac.compare_digest(actual_hash, expected_sha256):
        raise HTTPException(status_code=400, detail="SHA-256 integrity verification failed.")

    md_file = services.vault.nodes_dir / f"{safe_id}.md"
    existed = md_file.exists()
    old_hash = _sha256_file(md_file) if existed else ""

    services.vault.atomic_write_bytes(md_file, raw_bytes)
    changed = old_hash != actual_hash
    if reindex and (not existed or changed):
        services.indexer.rebuild_full_index()

    return {
        "status": "ok",
        "action": "updated" if existed else "created",
        "note_id": safe_id,
        "sha256": actual_hash,
        "changed": changed,
    }


@peer_router.post("/push/image")
async def push_image(
    file: UploadFile = File(...),
    expected_sha256: Optional[str] = Form(None),
    caller: str = Depends(verify_sync_caller),
    services: ServiceContainer = Depends(get_services),
) -> Dict[str, Any]:
    if not file.filename:
        raise HTTPException(status_code=400, detail="Filename missing.")
    safe_name = Path(file.filename).name
    if not safe_name or safe_name != file.filename or safe_name.startswith("."):
        raise HTTPException(status_code=400, detail="Invalid filename.")

    data = await file.read()
    if len(data) > MAX_ATTACHMENT_BYTES:
        raise HTTPException(status_code=413, detail="Attachment exceeds maximum allowed size.")

    new_hash = hashlib.sha256(data).hexdigest()
    if expected_sha256 and not hmac.compare_digest(new_hash, expected_sha256):
        raise HTTPException(status_code=400, detail="Attachment SHA-256 integrity verification failed.")

    local_path = services.vault.attachments_dir / "images" / safe_name
    existed = local_path.exists()
    old_hash = _sha256_file(local_path) if existed else ""
    if old_hash == new_hash:
        return {"status": "ok", "action": "skipped", "filename": safe_name, "changed": False}

    services.vault.atomic_write_bytes(local_path, data)
    return {
        "status": "ok",
        "action": "updated" if existed else "created",
        "filename": safe_name,
        "sha256": new_hash,
        "changed": True,
        "size_bytes": len(data),
    }


@peer_router.post("/reindex")
def sync_reindex(
    caller: str = Depends(verify_sync_caller),
    services: ServiceContainer = Depends(get_services),
) -> Dict[str, Any]:
    result = services.indexer.rebuild_full_index()
    return {"status": "ok", **result}


@router.get("/peers")
def get_peers(scan: bool = True) -> Dict[str, Any]:
    all_ips = _get_all_lan_ips()
    my_ip = all_ips[0] if all_ips else "127.0.0.1"
    self_ips = set(all_ips)
    session = load_session_state()
    remembered_peer = session.get("last_peer_url")
    last_sync_time = session.get("last_sync_time")

    discovered: List[Dict[str, Any]] = []
    seen_urls: Set[str] = set()

    if scan:
        probe_targets: List[Tuple[str, int]] = []
        subnets_seen: Set[str] = set()
        for local_ip in all_ips:
            if not _is_private_lan_ip(local_ip):
                continue
            parts = local_ip.split(".")
            subnet = f"{parts[0]}.{parts[1]}.{parts[2]}."
            if subnet in subnets_seen:
                continue
            subnets_seen.add(subnet)
            for i in range(1, 255):
                candidate = f"{subnet}{i}"
                if candidate not in self_ips:
                    probe_targets.append((candidate, 8000))
            if len(subnets_seen) >= 3:
                break

        unique_targets = list(dict.fromkeys(probe_targets))
        if unique_targets:
            with ThreadPoolExecutor(max_workers=100) as executor:
                future_to_target = {executor.submit(_probe_ip, ip, port): (ip, port) for ip, port in unique_targets}
                for future in as_completed(future_to_target):
                    res = future.result()
                    if res and res["url"] not in seen_urls:
                        seen_urls.add(res["url"])
                        discovered.append(res)

    return {
        "my_ip": my_ip,
        "lan_ips": all_ips,
        "my_port": settings.PORT,
        "my_url": f"http://{my_ip}:{settings.PORT}",
        "remembered_peer": remembered_peer,
        "last_sync_time": last_sync_time,
        "discovered_peers": discovered,
    }


@router.post("/sync-with-peer")
async def sync_with_peer(
    payload: PeerSyncPayload,
    services: ServiceContainer = Depends(get_services),
) -> Dict[str, Any]:
    """Authenticated, SHA-256 verified, conflict-aware peer synchronization."""
    try:
        target_url = _validate_peer_url(payload.peer_url, allow_loopback=payload.allow_loopback)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    # Find paired peer credentials matching target_url
    peers = _get_paired_peers()
    matched_peer = next(
        (p for p in peers.values() if not p.get("revoked") and p.get("peer_url") == target_url),
        None,
    )
    if not matched_peer:
        raise HTTPException(
            status_code=403,
            detail="Target peer is not paired. Complete device pairing before syncing.",
        )

    shared_secret = matched_peer["shared_secret"]
    session_state = load_session_state()
    last_synced_hashes: Dict[str, str] = dict((session_state.get("last_synced_hashes") or {}).get(matched_peer["peer_id"], {}))

    lan_timeout = httpx.Timeout(30.0, connect=5.0)
    async with httpx.AsyncClient(timeout=lan_timeout, trust_env=False, follow_redirects=False) as client:
        manifest_path = "/api/v1/sync/manifest"
        manifest_resp = await client.get(
            f"{target_url}{manifest_path}",
            headers=_build_peer_headers(shared_secret, "GET", manifest_path),
        )
        if manifest_resp.status_code != 200:
            raise HTTPException(
                status_code=502,
                detail=f"Failed to fetch peer manifest from {target_url} (HTTP {manifest_resp.status_code}).",
            )
        if len(manifest_resp.content) > MAX_MANIFEST_BYTES:
            raise HTTPException(status_code=502, detail="Peer manifest exceeds maximum allowed size.")
        remote_manifest = manifest_resp.json()

        remote_notes = remote_manifest.get("notes", [])
        remote_attachments = remote_manifest.get("attachments", [])
        remote_note_hashes = {n["id"]: n.get("file_hash", "") for n in remote_notes}
        remote_img_hashes = {a["name"]: a.get("file_hash", "") for a in remote_attachments}

        local_notes_dir = services.vault.nodes_dir
        local_images_dir = services.vault.attachments_dir / "images"
        local_notes_dir.mkdir(parents=True, exist_ok=True)
        local_images_dir.mkdir(parents=True, exist_ok=True)

        notes_pulled = 0
        images_pulled = 0
        notes_pushed = 0
        images_pushed = 0
        conflicts: List[Dict[str, Any]] = []

        direction = payload.direction.lower()
        do_pull = direction in ["bidirectional", "pull"]
        do_push = direction in ["bidirectional", "push"]

        if do_pull:
            for r_note in remote_notes:
                note_id = r_note["id"]
                remote_hash = r_note.get("file_hash", "")
                filename = Path(r_note.get("filename", f"{note_id}.md")).name
                local_file = local_notes_dir / filename
                local_hash = _sha256_file(local_file) if local_file.exists() else ""
                base_hash = last_synced_hashes.get(f"note:{note_id}", "")

                if local_hash == remote_hash:
                    continue

                # Divergent edit detection
                if local_hash and base_hash and local_hash != base_hash and remote_hash != base_hash:
                    if payload.conflict_policy == "skip":
                        conflicts.append({"type": "note", "id": note_id, "reason": "divergent_edits"})
                        continue
                    elif payload.conflict_policy == "keep_local":
                        continue

                if payload.dry_run:
                    notes_pulled += 1
                    continue

                raw_path = f"/api/v1/sync/notes/{note_id}/raw"
                resp = await client.get(
                    f"{target_url}{raw_path}",
                    headers=_build_peer_headers(shared_secret, "GET", raw_path),
                )
                if resp.status_code == 200:
                    raw_bytes = resp.text.encode("utf-8")
                    if hashlib.sha256(raw_bytes).hexdigest() != remote_hash:
                        raise HTTPException(status_code=502, detail=f"SHA-256 mismatch pulling note '{note_id}'.")
                    services.vault.atomic_write_bytes(local_file, raw_bytes)
                    last_synced_hashes[f"note:{note_id}"] = remote_hash
                    notes_pulled += 1

        if do_push:
            for md_file in sorted(local_notes_dir.glob("*.md")):
                if md_file.is_symlink():
                    continue
                note_id = md_file.stem
                local_hash = _sha256_file(md_file)
                remote_hash = remote_note_hashes.get(note_id, "")
                if remote_hash == local_hash:
                    continue

                base_hash = last_synced_hashes.get(f"note:{note_id}", "")
                if remote_hash and base_hash and local_hash != base_hash and remote_hash != base_hash:
                    if payload.conflict_policy in {"skip", "keep_remote"}:
                        continue

                if payload.dry_run:
                    notes_pushed += 1
                    continue

                content = md_file.read_text(encoding="utf-8")
                push_path = "/api/v1/sync/push/note"
                resp = await client.post(
                    f"{target_url}{push_path}",
                    data={"note_id": note_id, "content": content, "expected_sha256": local_hash, "reindex": "false"},
                    headers=_build_peer_headers(shared_secret, "POST", push_path),
                )
                if resp.status_code == 200:
                    last_synced_hashes[f"note:{note_id}"] = local_hash
                    notes_pushed += 1

            if not payload.dry_run and (notes_pushed > 0 or images_pushed > 0):
                reindex_path = "/api/v1/sync/reindex"
                await client.post(
                    f"{target_url}{reindex_path}",
                    headers=_build_peer_headers(shared_secret, "POST", reindex_path),
                )

    if not payload.dry_run and (notes_pulled > 0 or images_pulled > 0):
        services.indexer.rebuild_full_index()

    now_iso = datetime.now(tz=timezone.utc).isoformat()
    if not payload.dry_run:
        all_synced = dict(session_state.get("last_synced_hashes") or {})
        all_synced[matched_peer["peer_id"]] = last_synced_hashes
        save_session_state({
            "last_peer_url": target_url,
            "last_sync_time": now_iso,
            "last_synced_hashes": all_synced,
        })

    return {
        "status": "dry_run" if payload.dry_run else "success",
        "protocol_version": PROTOCOL_VERSION,
        "peer_url": target_url,
        "peer_vault_name": remote_manifest.get("vault_name", "Vault"),
        "direction": direction,
        "notes_pulled": notes_pulled,
        "notes_pushed": notes_pushed,
        "images_pulled": images_pulled,
        "images_pushed": images_pushed,
        "conflicts": conflicts,
        "total_synced": notes_pulled + images_pulled + notes_pushed + images_pushed,
        "synced_at": now_iso,
        "message": f"Synced {notes_pulled + notes_pushed} notes, {images_pulled + images_pushed} images ({len(conflicts)} conflicts).",
    }
