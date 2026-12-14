"""Vault filesystem manager, atomic writes, safety checks, and configuration."""

import json
import os
from pathlib import Path
import re
import stat
import tempfile
from typing import Any, Dict, Optional
import yaml
from app.config import get_default_vault_path


CONFIG_FILE_NAME = ".vault-config.yaml"
LAYOUTS_FILE_NAME = "graph-layouts.json"


def sanitize_filename(title: str, max_length: int = 80) -> str:
    """Sanitize note title for safe filesystem naming while preserving readability."""
    clean = re.sub(r'[\\/*?:"<>|]', "", title)
    clean = re.sub(r"\s+", "-", clean.strip().lower())
    clean = re.sub(r"-+", "-", clean)
    clean = clean.strip("-")
    if not clean:
        clean = "untitled-note"
    return clean[:max_length]


class VaultManager:
    def __init__(self, root_path: Optional[Path] = None):
        self.root_path = Path(root_path or get_default_vault_path()).resolve()
        self.ensure_structure()

    @property
    def nodes_dir(self) -> Path:
        return self.root_path / "nodes"

    @property
    def attachments_dir(self) -> Path:
        return self.root_path / "attachments"

    @property
    def metadata_dir(self) -> Path:
        return self.root_path / "metadata"

    @property
    def exports_dir(self) -> Path:
        return self.root_path / "exports"

    @property
    def backups_dir(self) -> Path:
        return self.root_path / "backups"

    @property
    def cache_dir(self) -> Path:
        return self.root_path / ".vault-cache"

    @property
    def db_path(self) -> Path:
        return self.cache_dir / "vault-index.db"

    @property
    def config_path(self) -> Path:
        return self.root_path / CONFIG_FILE_NAME

    def ensure_structure(self) -> None:
        """Create standard Vault directory hierarchy if it does not exist."""
        if not self.root_path.exists():
            self.root_path.mkdir(parents=True, exist_ok=True)
        for sub in (
            self.nodes_dir,
            self.attachments_dir / "images",
            self.attachments_dir / "documents",
            self.attachments_dir / "other",
            self.metadata_dir,
            self.exports_dir,
            self.backups_dir,
            self.cache_dir,
        ):
            if not sub.exists():
                sub.mkdir(parents=True, exist_ok=True)

        # Cross-link notes and attachments folder for seamless access
        try:
            nodes_att = self.nodes_dir / "attachments"
            target_att = (self.attachments_dir / "images").resolve()
            if not nodes_att.exists():
                if os.name == "nt":
                    import subprocess
                    subprocess.run(["cmd", "/c", "mklink", "/J", str(nodes_att), str(target_att)], capture_output=True, check=False)
                else:
                    os.symlink(str(target_att), str(nodes_att), target_is_directory=True)
        except Exception:
            pass

        try:
            att_notes = self.attachments_dir / "notes_folder"
            target_notes = self.nodes_dir.resolve()
            if not att_notes.exists():
                if os.name == "nt":
                    import subprocess
                    subprocess.run(["cmd", "/c", "mklink", "/J", str(att_notes), str(target_notes)], capture_output=True, check=False)
                else:
                    os.symlink(str(target_notes), str(att_notes), target_is_directory=True)
        except Exception:
            pass

        # Write informative readme in attachments
        info_file = self.attachments_dir / "images" / "_README_MEDIA.txt"
        if not info_file.exists():
            try:
                info_file.write_text(
                    "Vault Media & Attachments Folder\n"
                    "================================\n"
                    "All images and files pasted or attached in your notes are preserved here.\n"
                    "This folder is directly accessible from the 'nodes/attachments' link inside your notes directory.\n",
                    encoding="utf-8"
                )
            except Exception:
                pass

        # Create default config if missing
        if not self.config_path.exists():
            default_config = {
                "vault_version": "1.0.0",
                "vault_name": "Vault",
                "created_at": "2026-10-10T21:57:38Z",
                "default_note_type": "concept",
                "autosave_debounce_ms": 2000,
                "backup_retention_count": 10,
                "auto_backup_on_startup": False,
                "auto_check_updates": True,
                "lan_enabled": False,
                "lan_port": 8000,
                "theme": "obsidian",
            }
            self.save_config(default_config)

    @staticmethod
    def _has_untrusted_reparse_point(path: Path, stop_at: Path) -> bool:
        """Return True if any path component strictly below stop_at up to path is a symlink/junction."""
        try:
            stop_resolved = stop_at.resolve()
        except Exception:
            return True

        cur = path
        while True:
            try:
                if cur.resolve() == stop_resolved:
                    break
            except Exception:
                return True
            try:
                st = os.lstat(str(cur))
                if stat.S_ISLNK(st.st_mode):
                    return True
                file_attrs = getattr(st, "st_file_attributes", 0)
                if file_attrs & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0):
                    return True
            except FileNotFoundError:
                pass
            except OSError:
                return True
            if cur.parent == cur:
                break
            cur = cur.parent
        return False

    def is_safe_path(
        self,
        target_path: Path,
        base_dir: Optional[Path] = None,
        allow_symlinks: bool = False,
    ) -> bool:
        """
        Verify that target_path is strictly contained within base_dir (default: vault root),
        rejecting traversal, UNC paths, null bytes, and untrusted symlinks/Windows junctions.
        """
        try:
            raw_str = str(target_path)
            if "\x00" in raw_str:
                return False
            if raw_str.startswith("\\\\") or raw_str.startswith("//"):
                return False

            anchor = (base_dir or self.root_path).resolve()
            candidate = Path(os.path.abspath(raw_str))
            if not allow_symlinks and self._has_untrusted_reparse_point(candidate, anchor):
                return False

            resolved = target_path.resolve()
            resolved.relative_to(anchor)
            return True
        except Exception:
            return False

    def atomic_write(self, target_path: Path, content: str) -> None:
        """Write text to temporary file in metadata/.tmp, flush+fsync, and atomically replace destination."""
        self.atomic_write_bytes(target_path, content.encode("utf-8"))

    def atomic_write_bytes(self, target_path: Path, data: bytes) -> None:
        """Write bytes to temporary file in metadata/.tmp, flush+fsync, and atomically replace destination."""
        if not self.is_safe_path(target_path):
            raise PermissionError(f"Access denied: path {target_path} is outside the vault boundary.")

        target_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_dir = self.metadata_dir / ".tmp"
        tmp_dir.mkdir(parents=True, exist_ok=True)

        temp_name: Optional[str] = None
        try:
            with tempfile.NamedTemporaryFile("wb", dir=str(tmp_dir), delete=False) as tf:
                temp_name = tf.name
                tf.write(data)
                tf.flush()
                os.fsync(tf.fileno())

            # Re-verify target containment immediately before replacement (TOCTOU guard)
            if not self.is_safe_path(target_path):
                raise PermissionError(f"Access denied: path {target_path} is outside the vault boundary.")
            os.replace(temp_name, str(target_path))
            temp_name = None
        finally:
            if temp_name and os.path.exists(temp_name):
                try:
                    os.unlink(temp_name)
                except OSError:
                    pass

    def read_file(self, target_path: Path) -> str:
        """Safely read text file within the vault boundary."""
        if not self.is_safe_path(target_path):
            raise PermissionError(f"Access denied: path {target_path} is outside the vault boundary.")
        with open(target_path, "r", encoding="utf-8") as f:
            return f.read()

    def delete_file(self, target_path: Path) -> None:
        """Safely delete file within vault."""
        if not self.is_safe_path(target_path):
            raise PermissionError(f"Access denied: path {target_path} is outside the vault boundary.")
        if target_path.exists():
            target_path.unlink()

    def get_config(self) -> Dict[str, Any]:
        """Read .vault-config.yaml."""
        if self.config_path.exists():
            try:
                with open(self.config_path, "r", encoding="utf-8") as f:
                    return yaml.safe_load(f) or {}
            except Exception:
                return {}
        return {}

    def save_config(self, config_data: Dict[str, Any]) -> None:
        """Save .vault-config.yaml."""
        yaml_content = yaml.dump(config_data, sort_keys=False, allow_unicode=True)
        self.atomic_write(self.config_path, yaml_content)

    def get_graph_layouts(self) -> Dict[str, Any]:
        """Load saved graph node layout positions."""
        layout_file = self.metadata_dir / LAYOUTS_FILE_NAME
        if layout_file.exists():
            try:
                with open(layout_file, "r", encoding="utf-8") as f:
                    return json.load(f)
            except Exception:
                return {}
        return {}

    def save_graph_layouts(self, layouts: Dict[str, Any]) -> None:
        """Save graph node layout positions."""
        layout_file = self.metadata_dir / LAYOUTS_FILE_NAME
        self.atomic_write(layout_file, json.dumps(layouts, indent=2))
