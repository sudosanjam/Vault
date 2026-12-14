"""Phase 1 security boundary, filesystem containment, and SQLite recovery tests."""

import os
from pathlib import Path
import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.core.vault import VaultManager
from app.db.database import Database
from app.db.indexer import Indexer
from app.models.note import NoteCreateRequest, NoteUpdateRequest
from app.services.note_service import NoteService


def test_default_loopback_and_prefixed_env_settings(monkeypatch):
    """Default Settings must bind to 127.0.0.1 with LAN disabled, and read VAULT_* env vars."""
    monkeypatch.delenv("VAULT_HOST", raising=False)
    monkeypatch.delenv("VAULT_ALLOW_LAN", raising=False)
    monkeypatch.delenv("VAULT_PORT", raising=False)

    default_cfg = Settings(_env_file=None)
    assert default_cfg.HOST == "127.0.0.1"
    assert default_cfg.ALLOW_LAN is False

    monkeypatch.setenv("VAULT_HOST", "0.0.0.0")
    monkeypatch.setenv("VAULT_ALLOW_LAN", "true")
    monkeypatch.setenv("VAULT_PORT", "8123")
    env_cfg = Settings(_env_file=None)
    assert env_cfg.HOST == "0.0.0.0"
    assert env_cfg.ALLOW_LAN is True
    assert env_cfg.PORT == 8123


def test_health_does_not_leak_vault_path(raw_client: TestClient):
    res = raw_client.get("/health")
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "healthy"
    assert "vault_path" not in body


def test_invalid_host_and_origin_rejected(raw_client: TestClient):
    # DNS rebinding Host header
    res_host = raw_client.get("/health", headers={"Host": "evil.example.com:8000"})
    assert res_host.status_code == 403

    # Cross-site Origin on session bootstrap
    res_origin = raw_client.get(
        "/api/v1/system/session",
        headers={"Origin": "https://evil.example.com"},
    )
    assert res_origin.status_code == 403

    # Sec-Fetch-Site: cross-site
    res_fetch = raw_client.get(
        "/api/v1/system/session",
        headers={"Sec-Fetch-Site": "cross-site"},
    )
    assert res_fetch.status_code == 403


def test_all_sensitive_routes_require_session_and_csrf(raw_client: TestClient):
    # Without session cookie -> 401 on every sensitive router
    protected_gets = [
        "/api/v1/notes",
        "/api/v1/graph",
        "/api/v1/search?q=test",
        "/api/v1/attachments/list",
        "/api/v1/backups",
        "/api/v1/sync/info",
        "/api/v1/system/config",
        "/api/v1/system/browse-folders",
        "/attachments/images/test.png",
    ]
    for path in protected_gets:
        r = raw_client.get(path)
        assert r.status_code == 401, f"Expected 401 for unauthenticated GET {path}, got {r.status_code}"

    protected_posts = [
        ("POST", "/api/v1/notes", {"title": "Unauth"}),
        ("POST", "/api/v1/exports/preview", {"format": "markdown", "scope": "all"}),
        ("POST", "/api/v1/system/switch-vault", {"vault_path": "C:\\temp"}),
        ("POST", "/api/v1/system/apply-update", {"confirm": True}),
        ("PUT", "/api/v1/sync/config", {"lan_enabled": True, "lan_port": 8000}),
    ]
    for method, path, payload in protected_posts:
        r = raw_client.request(method, path, json=payload)
        assert r.status_code == 401, f"Expected 401 for unauthenticated {method} {path}, got {r.status_code}"

    # Bootstrap session cookie, then omit/corrupt CSRF token -> 403 on state-changing routes
    sess = raw_client.get("/api/v1/system/session")
    assert sess.status_code == 200

    no_csrf = raw_client.post("/api/v1/notes", json={"title": "Missing CSRF"})
    assert no_csrf.status_code == 403

    bad_csrf = raw_client.post(
        "/api/v1/notes",
        json={"title": "Bad CSRF"},
        headers={"X-Vault-CSRF": "invalid-token"},
    )
    assert bad_csrf.status_code == 403


def test_path_traversal_unc_and_symlink_escape_rejected(temp_vault_dir: Path):
    vm = VaultManager(temp_vault_dir)

    assert vm.is_safe_path(temp_vault_dir / "nodes" / "note.md") is True
    assert vm.is_safe_path(temp_vault_dir / "nodes" / ".." / ".." / "etc" / "passwd") is False
    assert vm.is_safe_path(Path("\\\\evil-server\\share\\secret.txt")) is False
    assert vm.is_safe_path(temp_vault_dir / "nodes\x00.md") is False

    # Symlink escape test (best-effort on Windows if symlink privilege exists)
    outside = temp_vault_dir.parent / f"{temp_vault_dir.name}_outside.txt"
    outside.write_text("secret", encoding="utf-8")
    link_path = temp_vault_dir / "nodes" / "escape_link.md"
    try:
        os.symlink(str(outside), str(link_path))
        assert vm.is_safe_path(link_path) is False
    except (OSError, NotImplementedError):
        pass
    finally:
        if outside.exists():
            outside.unlink()


def test_attachment_traversal_and_system_guards(client: TestClient):
    # Attachment endpoint must not disclose .vault-config.yaml or notes
    r1 = client.get("/api/v1/attachments/file/.vault-config.yaml")
    assert r1.status_code == 404
    r2 = client.get("/api/v1/attachments/file/../../.vault-config.yaml")
    assert r2.status_code == 404

    # UNC path rejected on switch-vault & browse-folders
    r_unc = client.post("/api/v1/system/switch-vault", json={"vault_path": "\\\\evil\\share"})
    assert r_unc.status_code == 400
    r_browse = client.get("/api/v1/system/browse-folders?path=%5C%5Cevil%5Cshare")
    assert r_browse.status_code == 400

    # apply-update requires confirm=True
    r_upd = client.post("/api/v1/system/apply-update", json={"confirm": False})
    assert r_upd.status_code == 400


def test_sqlite_rebuild_after_corruption(temp_vault_dir: Path):
    vm = VaultManager(temp_vault_dir)
    db = Database(vm)
    idx = Indexer(vm, db)
    svc = NoteService(vm, db, idx)
    created = svc.create_note(NoteCreateRequest(title="Recoverable Note", content="Persistent markdown"))

    # Corrupt the SQLite database file on disk
    vm.db_path.write_bytes(b"NOT A VALID SQLITE DATABASE 12345")

    # Re-initializing Database & Indexer must recover cleanly from Markdown
    recovered_db = Database(vm)
    recovered_idx = Indexer(vm, recovered_db)
    res = recovered_idx.rebuild_full_index()
    assert res["notes_indexed"] == 1

    with recovered_db.get_connection() as conn:
        row = conn.execute("SELECT title FROM nodes WHERE id = ?", (created.metadata.id,)).fetchone()
        assert row is not None
        assert row["title"] == "Recoverable Note"


def test_stale_content_hash_and_atomic_write_cleanup(temp_vault_dir: Path, monkeypatch):
    vm = VaultManager(temp_vault_dir)
    db = Database(vm)
    idx = Indexer(vm, db)
    svc = NoteService(vm, db, idx)

    note = svc.create_note(NoteCreateRequest(title="Concurrency Note", content="v1"))
    stale_hash = note.metadata.content_hash
    svc.update_note(note.metadata.id, NoteUpdateRequest(content="v2", expected_hash=stale_hash))

    with pytest.raises(ValueError, match="Conflict"):
        svc.update_note(note.metadata.id, NoteUpdateRequest(content="v3", expected_hash=stale_hash))

    # Failed atomic write must leave destination intact and no orphaned .tmp files
    target = vm.nodes_dir / "atomic_check.md"
    vm.atomic_write(target, "original-content")

    def boom(src, dst):
        raise OSError("simulated replace failure")

    monkeypatch.setattr(os, "replace", boom)
    with pytest.raises(OSError):
        vm.atomic_write(target, "corrupted-content")

    assert target.read_text(encoding="utf-8") == "original-content"
    tmp_dir = vm.metadata_dir / ".tmp"
    assert list(tmp_dir.glob("*")) == []
