"""Serve files supplied alongside recognized Markdown."""
from mimetypes import guess_type
import stat

from fastapi import APIRouter, HTTPException
from fastapi.responses import FileResponse

from .config import AttachmentSettings


def attachment_router(settings: AttachmentSettings | None):
    router = APIRouter(tags=["附件"])

    @router.get("/api/knowledge/attachments")
    def get_attachment_settings():
        return {"url_path": settings.url_path if settings else None}

    if settings is None:
        return router

    @router.head(settings.url_path + "/{name:path}", include_in_schema=False)
    @router.get(settings.url_path + "/{name:path}")
    def serve_attachment(name: str, download: bool = False, filename: str | None = None):
        if any(part in {"", ".", ".."} or ":" in part or "\\" in part for part in name.split("/")):
            raise HTTPException(404, "附件不存在")
        try:
            path = (settings.directory / name).resolve()
            if not path.is_relative_to(settings.directory):
                raise HTTPException(404, "附件不存在")
            info = path.stat()
        except (OSError, ValueError, RuntimeError) as exc:
            raise HTTPException(404, "附件不存在") from exc
        if not stat.S_ISREG(info.st_mode):
            raise HTTPException(404, "附件不存在")

        media_type = guess_type(path.name)[0] or "application/octet-stream"
        inline = media_type.startswith(("image/", "audio/", "video/")) or media_type == "application/pdf"
        disposition = "inline" if inline and not download and media_type != "image/svg+xml" else "attachment"
        if not download or not filename or filename in {".", ".."} or any(
            char in '/\\:"' or ord(char) < 32 or ord(char) == 127 for char in filename
        ):
            filename = name.rsplit("/", 1)[-1]
        return FileResponse(
            path, stat_result=info, media_type=media_type, filename=filename,
            content_disposition_type=disposition,
            headers={"Cache-Control": "private, no-cache", "X-Content-Type-Options": "nosniff"},
        )

    return router
