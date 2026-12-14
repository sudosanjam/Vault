"""Phase 2 tests: locked note FTS5 exclusion, export redaction, and backup preservation."""

from pathlib import Path
import zipfile
from app.core.vault import VaultManager
from app.db.database import Database
from app.db.indexer import Indexer
from app.models.export import ExportFormat, ExportRequest, ExportScope
from app.models.note import NoteCreateRequest
from app.services.backup_service import BackupService
from app.services.export_service import ExportService
from app.services.note_service import NoteService
from app.services.search_service import SearchService

SAMPLE_V2_ENVELOPE = (
    "<!-- VAULT_ENCRYPTED_v2:kdf=pbkdf2-sha256;iter=600000;"
    "salt=00112233445566778899aabbccddeeff;iv=00112233445566778899aabb;"
    "aad=node_locked;ct=00112233445566778899aabbccddeeff00112233 -->"
)


def test_locked_note_excluded_from_fts_and_redacted_in_export(temp_vault_dir: Path):
    vm = VaultManager(temp_vault_dir)
    db = Database(vm)
    idx = Indexer(vm, db)
    note_svc = NoteService(vm, db, idx)
    search_svc = SearchService(db)
    export_svc = ExportService(vm, db)
    backup_svc = BackupService(vm, idx)

    locked = note_svc.create_note(
        NoteCreateRequest(
            title="Locked Secret Title",
            content=SAMPLE_V2_ENVELOPE,
            tags=["private"],
        )
    )
    # Mark is_locked in frontmatter via update or direct rewrite + reindex
    md_path = vm.root_path / locked.file_path
    raw = md_path.read_text(encoding="utf-8").replace("custom_properties: {}", "custom_properties:\n  is_locked: true\n  lock_version: 2")
    md_path.write_text(raw, encoding="utf-8")
    idx.rebuild_full_index()

    # 1. FTS5 must NOT index ciphertext/envelope string
    res_ct = search_svc.search(query="VAULT_ENCRYPTED_v2")
    assert res_ct["total"] == 0

    # Title metadata remains searchable
    res_title = search_svc.search(query="Locked Secret Title")
    assert res_title["total"] == 1

    # 2. Export must redact locked note body (never expose raw envelope or plaintext)
    exp = export_svc.execute_export(
        ExportRequest(
            scope=ExportScope.SINGLE,
            root_id=locked.metadata.id,
            format=ExportFormat.HTML,
        )
    )
    exported_text = (vm.exports_dir / exp.filename).read_text(encoding="utf-8")
    assert "VAULT_ENCRYPTED_v2" not in exported_text
    assert "Encrypted Note" in exported_text

    # 3. Backup must preserve encrypted .md payload verbatim
    backup = backup_svc.create_backup("locked_check")
    backup_zip = vm.backups_dir / backup.filename
    with zipfile.ZipFile(backup_zip, "r") as zf:
        archived = zf.read(locked.file_path).decode("utf-8")
        assert SAMPLE_V2_ENVELOPE in archived
