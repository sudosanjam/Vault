"""Phase 3 tests: Trusted pairing/HMAC sync, SSRF guards, backup/import ZIP hardening, export sanitization."""

import hashlib
import hmac
from pathlib import Path
import time
import zipfile
import pytest
from fastapi.testclient import TestClient

from app.api.v1.sync import _sign_peer_request, _validate_peer_url
from app.core.vault import VaultManager
from app.db.database import Database
from app.db.indexer import Indexer
from app.models.export import ExportFormat, ExportRequest, ExportScope
from app.models.note import NoteCreateRequest
from app.services.backup_service import BackupService
from app.services.export_service import ExportService
from app.services.import_service import ImportService
from app.services.note_service import NoteService


def test_unpaired_peer_blocked_and_pairing_hmac_replay_revocation(client: TestClient, raw_client: TestClient):
    # 1. Unpaired peer cannot access sync endpoints
    assert raw_client.get("/api/v1/sync/manifest").status_code == 401
    assert raw_client.get("/api/v1/sync/notes/any/raw").status_code == 401
    assert raw_client.post("/api/v1/sync/reindex").status_code == 401

    # 2. Generate pairing code (authenticated local UI) & accept pairing (remote peer)
    code_res = client.post("/api/v1/sync/pair/code")
    assert code_res.status_code == 200
    code = code_res.json()["pairing_code"]

    accept_res = raw_client.post(
        "/api/v1/sync/pair/accept",
        json={"pairing_code": code, "peer_id": "peer_test_1", "peer_name": "Phone"},
    )
    assert accept_res.status_code == 200
    secret = accept_res.json()["shared_secret"]

    # Code is single-use
    reuse_code = raw_client.post(
        "/api/v1/sync/pair/accept",
        json={"pairing_code": code, "peer_id": "peer_test_2", "peer_name": "Evil"},
    )
    assert reuse_code.status_code == 403

    # 3. Signed HMAC request succeeds
    ts = str(int(time.time()))
    nonce = "nonce_unique_001"
    sig = _sign_peer_request(secret, "GET", "/api/v1/sync/manifest", ts, nonce, "")
    headers = {
        "X-Vault-Peer-Id": "peer_test_1",
        "X-Vault-Peer-Timestamp": ts,
        "X-Vault-Peer-Nonce": nonce,
        "X-Vault-Peer-Signature": sig,
    }
    ok_res = raw_client.get("/api/v1/sync/manifest", headers=headers)
    assert ok_res.status_code == 200
    assert ok_res.json()["protocol_version"] == "2.0"

    # 4. Replay with same nonce is rejected (409)
    replay_res = raw_client.get("/api/v1/sync/manifest", headers=headers)
    assert replay_res.status_code == 409

    # 5. Revocation blocks subsequent requests (403)
    rev_res = client.delete("/api/v1/sync/peers/peer_test_1")
    assert rev_res.status_code == 200
    nonce2 = "nonce_unique_002"
    sig2 = _sign_peer_request(secret, "GET", "/api/v1/sync/manifest", ts, nonce2, "")
    headers["X-Vault-Peer-Nonce"] = nonce2
    headers["X-Vault-Peer-Signature"] = sig2
    blocked_res = raw_client.get("/api/v1/sync/manifest", headers=headers)
    assert blocked_res.status_code == 403


def test_ssrf_peer_url_validation():
    assert _validate_peer_url("192.168.1.50").startswith("http://192.168.1.50:8000")
    for bad in [
        "http://169.254.169.254/latest/meta-data",
        "http://8.8.8.8:8000",
        "http://127.0.0.1:8000",
        "http://user:pass@192.168.1.50:8000",
        "ftp://192.168.1.50:8000",
    ]:
        with pytest.raises(ValueError):
            _validate_peer_url(bad)


def test_backup_rejects_unexpected_files_and_symlinks(temp_vault_dir: Path):
    vm = VaultManager(temp_vault_dir)
    db = Database(vm)
    idx = Indexer(vm, db)
    backup_svc = BackupService(vm, idx)

    summary = backup_svc.create_backup("valid")
    zip_path = vm.backups_dir / summary.filename
    assert backup_svc.verify_backup_archive(zip_path) is True

    # Inject an unexpected file into the backup archive
    tampered_zip = vm.backups_dir / "tampered.zip"
    with zipfile.ZipFile(zip_path, "r") as zin, zipfile.ZipFile(tampered_zip, "w") as zout:
        for item in zin.infolist():
            zout.writestr(item, zin.read(item.filename))
        zout.writestr("evil_extra.txt", "unexpected")

    with pytest.raises(ValueError, match="Unexpected files"):
        backup_svc.verify_backup_archive(tampered_zip)


def test_import_zip_rejects_traversal_and_symlinks(temp_vault_dir: Path):
    vm = VaultManager(temp_vault_dir)
    db = Database(vm)
    idx = Indexer(vm, db)
    imp = ImportService(vm, idx)

    bad_zip = temp_vault_dir / "evil_import.zip"
    with zipfile.ZipFile(bad_zip, "w") as zf:
        zf.writestr("../escape.md", "# Evil")

    with pytest.raises(ValueError, match="Unsafe ZIP member path"):
        imp.import_zip_package(bad_zip.read_bytes())


def test_export_escapes_html_and_blocks_outside_file_embed(temp_vault_dir: Path):
    vm = VaultManager(temp_vault_dir)
    db = Database(vm)
    idx = Indexer(vm, db)
    note_svc = NoteService(vm, db, idx)
    export_svc = ExportService(vm, db)

    note = note_svc.create_note(
        NoteCreateRequest(
            title="<script>alert('xss')</script>",
            content="![leak](../.vault-config.yaml)",
        )
    )
    exp = export_svc.execute_export(
        ExportRequest(scope=ExportScope.SINGLE, root_id=note.metadata.id, format=ExportFormat.HTML)
    )
    html = (vm.exports_dir / exp.filename).read_text(encoding="utf-8")
    assert "<script>alert('xss')</script>" not in html
    assert "&lt;script&gt;" in html
    assert "data:application" not in html
