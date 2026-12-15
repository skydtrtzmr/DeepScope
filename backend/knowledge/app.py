"""Standalone Markdown knowledge service."""
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlencode

from anyio import to_thread
from fastapi import Body, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import api, builds, config_workbench, configuration, folders
from .publication import publish
from .attachments import attachment_router
from .config import load_settings
from .storage import REGISTERED, connection, current_publication, initialize, require_domain, valid_domain


@asynccontextmanager
async def lifespan(app):
    initialize()
    builds.initialize()
    yield


settings = load_settings()
app = FastAPI(title="DeepScope Markdown 知识库", lifespan=lifespan)
app.include_router(api.router)
app.include_router(builds.router)
app.include_router(config_workbench.router)
app.include_router(attachment_router(settings.attachments))
app.put("/api/knowledge/domains/{domain}/snapshot")(publish)


@app.get("/api/domains")
def list_domains():
    with connection() as db:
        items = [folders.domain_view(db, row[0]) for row in db.execute(REGISTERED + " ORDER BY domain")]
    return {"domains": items, "count": len(items)}


@app.post("/api/domain/{domain}", status_code=201)
def create_domain(domain: str, body: dict = Body(default_factory=dict)):
    if not valid_domain(domain):
        raise HTTPException(422, "无效业务域编号")
    title = body.get("page_title", domain)
    if not isinstance(title, str) or not 1 <= len(title.strip()) <= 120:
        raise HTTPException(422, "业务域名称应为 1 到 120 个字符")
    title = title.strip()
    with connection() as db:
        db.execute("BEGIN IMMEDIATE")
        if db.execute(f"SELECT 1 FROM ({REGISTERED}) WHERE domain=?", (domain,)).fetchone():
            raise HTTPException(409, "业务域已存在")
        configuration.set_title(db, domain, title)
        return {"status": "Created", "domain_info": folders.domain_view(db, domain)}


@app.delete("/api/domain/{domain}")
def delete_domain(domain: str):
    with connection() as db:
        db.execute("BEGIN IMMEDIATE")
        builds.require_idle(db, domain)
        require_domain(db, domain)
        db.execute("DELETE FROM publications WHERE domain=?", (domain,))
        db.execute("DELETE FROM kb_domain_config WHERE domain=?", (domain,))
    return {"status": "Deleted", "domain": domain}


@app.get('/api/domain/{domain}')
def folder_config_domain_get(domain: str):
    with connection() as c:
        return folders.domain_get(c, domain)


@app.put('/api/domain/{domain}')
def folder_config_domain_put(domain: str, body: dict = Body(...)):
    with connection() as c:
        c.execute("BEGIN IMMEDIATE")
        return folders.domain_put(c, domain, body)


@app.get('/api/domain/{domain}/_folder/{folder:path}')
def folder_config_folder_get(domain: str, folder: str):
    with connection() as c:
        return folders.folder_get(c, domain, folder)


@app.put('/api/domain/{domain}/_folder/{folder:path}')
def folder_config_folder_put(domain: str, folder: str, body: dict = Body(...)):
    with connection() as c:
        c.execute("BEGIN IMMEDIATE")
        return folders.folder_put(c, domain, folder, body)


@app.delete("/api/domain/{domain}/_folder/{folder:path}")
def reset_folder(domain: str, folder: str):
    with connection() as db:
        db.execute("BEGIN IMMEDIATE")
        return folders.folder_put(db, domain, folder, {
            "aggregation": {"fields": []}, "properties": {"fields": []}, "sort": None,
        })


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
