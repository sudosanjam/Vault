"""Pytest configuration and shared test fixtures with isolated temporary vaults."""

from pathlib import Path
import shutil
import tempfile
import pytest
from fastapi.testclient import TestClient

from app.api.deps import ServiceContainer
from app.core.vault import VaultManager
from app.main import app


@pytest.fixture
def temp_vault_dir(monkeypatch):
    """Create an isolated temporary vault directory for tests."""
    temp_dir = tempfile.mkdtemp(prefix="vault_test_")
    vault_path = Path(temp_dir)
    monkeypatch.setattr("app.config.get_session_file", lambda: vault_path / ".vault_session_test.json")
    yield vault_path
    shutil.rmtree(temp_dir, ignore_errors=True)


@pytest.fixture
def test_container(temp_vault_dir):
    """Create a fresh ServiceContainer pointing to the temporary vault."""
    container = ServiceContainer(temp_vault_dir)
    return container


@pytest.fixture
def client(temp_vault_dir):
    """FastAPI TestClient with isolated test vault and bootstrapped session + CSRF."""
    ServiceContainer.reconfigure_vault_path(temp_vault_dir)
    with TestClient(app) as tc:
        sess_res = tc.get("/api/v1/system/session")
        assert sess_res.status_code == 200
        csrf = sess_res.json()["csrf_token"]
        tc.headers.update({"X-Vault-CSRF": csrf})
        yield tc


@pytest.fixture
def raw_client(temp_vault_dir):
    """Unauthenticated FastAPI TestClient for testing security boundaries."""
    ServiceContainer.reconfigure_vault_path(temp_vault_dir)
    with TestClient(app) as tc:
        yield tc
