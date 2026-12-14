"""Exports API endpoints."""

from pathlib import Path
from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse

from app.api.deps import ServiceContainer, get_services
from app.models.export import ExportPreview, ExportRequest, ExportResult

router = APIRouter(prefix="/exports", tags=["Exports"])


@router.post("/preview", response_model=ExportPreview)
def preview_export(req: ExportRequest, services: ServiceContainer = Depends(get_services)):
    """Preview export scope, note count, attachments count, and filename before generating."""
    return services.export_service.preview_export(req)


@router.post("/generate", response_model=ExportResult)
def generate_export(req: ExportRequest, services: ServiceContainer = Depends(get_services)):
    """Generate export in PDF, HTML, Markdown, JSON, or ZIP format."""
    try:
        return services.export_service.execute_export(req)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/download/{filename}")
def download_export(filename: str, services: ServiceContainer = Depends(get_services)):
    """Download generated export file safely."""
    if not filename or Path(filename).name != filename or filename in {".", ".."}:
        raise HTTPException(status_code=400, detail="Invalid export filename.")
    candidate = services.vault.exports_dir / filename
    if (
        not services.vault.is_safe_path(candidate, base_dir=services.vault.exports_dir)
        or not candidate.exists()
        or not candidate.is_file()
    ):
        raise HTTPException(status_code=404, detail="Export file not found.")

    return FileResponse(path=str(candidate.resolve()), filename=filename)
