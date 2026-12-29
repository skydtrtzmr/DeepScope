"""Standalone Markdown knowledge service."""
import gzip
import json
import logging
import shutil
from contextlib import asynccontextmanager
from datetime import datetime
from pathlib import Path
from threading import Lock
from urllib.parse import urlencode

from anyio import to_thread
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import api, builds, config_workbench, domains, folders, storage
from .publication import publish
from .attachments import attachment_router
from .config import load_settings
from .storage import connection, current_publication, initialize, valid_domain


_log_lock = Lock()
_last_log = None
_sensitive = {"pwd", "password", "token", "access_token", "authorization", "api_key", "secret"}


def _redact(fields):
    # FastAPI 校验错误可能通过 detail[].input 回显被拒绝的字段值。
    if "input" in fields and isinstance(fields.get("loc"), list) and any(
        str(part).lower() in _sensitive for part in fields["loc"]
    ):
        fields["input"] = "***"
    return {key: "***" if key.lower() in _sensitive else value for key, value in fields.items()}


def _payload(data):
    if not data:
        return None
    try:
        return json.loads(data, object_hook=_redact)
    except ValueError:
        return data.decode("utf8", errors="replace")


def _write_u3_log(record):
    global _last_log
    with _log_lock:
        directory = storage.CONFIG_DB.parent / "u3-logs"
        now = datetime.now().astimezone()
        current = directory / f"{now.date()}.log"
        directory.mkdir(exist_ok=True)
        with current.open("a", encoding="utf8") as stream:
            stream.write(json.dumps({"time": now.isoformat(), **record}, ensure_ascii=False) + "\n")
        if current == _last_log:
            return
        for old in directory.glob("????-??-??.log"):
            if old.name >= current.name:
                continue
            temp = old.with_suffix(".log.gz.tmp")
            with old.open("rb") as source, gzip.open(temp, "wb") as target:
                shutil.copyfileobj(source, target)
            temp.replace(old.with_suffix(".log.gz"))
            old.unlink()
        _last_log = current


class U3RequestLog:
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith("/api/domain/"):
            return await self.app(scope, receive, send)
        request = Request(scope)
        incoming, outgoing = bytearray(), bytearray()
        status = 500

        async def read():
            message = await receive()
            if message["type"] == "http.request":
                incoming.extend(message.get("body", b""))
            return message

        async def write(message):
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            elif message["type"] == "http.response.body":
                outgoing.extend(message.get("body", b""))
            await send(message)

        try:
            await self.app(scope, read, write)
        finally:
            try:
                await to_thread.run_sync(_write_u3_log, {
                    "method": request.method, "path": scope["path"], "query": _redact(request.query_params),
                    "request": _payload(incoming), "status": status, "response": _payload(outgoing),
                })
            except Exception:
                logging.getLogger(__name__).exception("写入 U3 联调日志失败")


class ServiceRequestLog:
    """Record API outcomes without query strings or request bodies."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or not scope["path"].startswith("/api/"):
            return await self.app(scope, receive, send)
        status = 500

        async def record_status(message):
            nonlocal status
            if message["type"] == "http.response.start":
                status = message["status"]
            await send(message)

        try:
            await self.app(scope, receive, record_status)
        finally:
            logging.getLogger("knowledge.http").log(
                logging.WARNING if status >= 400 else logging.INFO,
                "HTTP %s %s status=%s", scope["method"], scope["path"], status,
                extra={"http_method": scope["method"]},
            )


@asynccontextmanager
async def lifespan(app):
    initialize()
    builds.initialize()
    yield


settings = load_settings()
app = FastAPI(title="DeepScope Markdown 知识库", lifespan=lifespan)
app.add_middleware(ServiceRequestLog)
app.add_middleware(U3RequestLog)
app.include_router(domains.router)
app.include_router(folders.router)
app.include_router(api.router)
app.include_router(builds.router)
app.include_router(config_workbench.router)
app.include_router(attachment_router(settings.attachments))
app.put("/api/knowledge/domains/{domain}/snapshot")(publish)


@app.get("/api/knowledge/runtime-config")
def runtime_config():
    return {"backend_url": settings.backend_url}


@app.get("/", include_in_schema=False)
def knowledge_home(request: Request):
    # Keep legacy /?node=... links and their query strings on the original URL.
    if request.query_params and (frontend / "index.html").is_file():
        return FileResponse(frontend / "index.html")
    return RedirectResponse(settings.frontend_home_path)


def published_domain(domain: str) -> bool:
    with connection() as db:
        return current_publication(db, domain) is not None


class RootFiles(StaticFiles):
    """Resolve old Quartz domain home links only after normal static lookup."""

    async def get_response(self, path, scope):
        try:
            return await super().get_response(path, scope)
        except StarletteHTTPException as error:
            if error.status_code != 404:
                raise
            # StaticFiles normalizes /domain and /domain/ to the same path.
            parts = Path(path).parts
            if not (len(parts) == 1 or (len(parts) == 2 and parts[1] == "index.html")):
                raise
            domain = parts[0]
            if not valid_domain(domain) or not await to_thread.run_sync(published_domain, domain):
                raise
        return RedirectResponse("/deepscope/index.html?" + urlencode({"knowledge": domain}))


frontend = settings.frontend_dir
if frontend.is_dir():
    static = StaticFiles(directory=frontend, html=True)
    app.mount("/deepscope", static, name="deepscope")
    # Register last so the API and the knowledge homepage take precedence.
    app.mount("/", RootFiles(directory=frontend, html=True), name="graph")
