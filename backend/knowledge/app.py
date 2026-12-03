"""Standalone Markdown knowledge service."""
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Body, FastAPI, HTTPException
from fastapi.responses import RedirectResponse
from fastapi.staticfiles import StaticFiles

from . import api, builds, folders
from .publication import publish
from .attachments import attachment_router
from .config import load_settings
from .storage import REGISTERED, connection, initialize, require_domain, valid_domain


@asynccontextmanager
async def lifespan(app):
    initialize()
    yield


app = FastAPI(title="DeepScope Markdown 知识库", lifespan=lifespan)
app.include_router(api.router)
app.include_router(builds.router)
app.include_router(attachment_router(load_settings().attachments))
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
        db.execute("INSERT INTO knowledge_domain_settings VALUES (?,?)", (domain, title))
        return {"status": "Created", "domain_info": folders.domain_view(db, domain)}


@app.delete("/api/domain/{domain}")
def delete_domain(domain: str):
    with builds.job_lock, connection() as db:
        if domain in builds.active:
            raise HTTPException(409, "业务域正在构建")
        db.execute("BEGIN IMMEDIATE")
        require_domain(db, domain)
        db.execute("DELETE FROM KB_FOLDER_CONFIG_FIELD WHERE PARENT_ID IN (SELECT ID FROM KB_FOLDER_CONFIG WHERE DOMAIN=?)", (domain,))
        for table in ("publications", "KB_FOLDER_CONFIG", "knowledge_graph_settings",
                      "knowledge_directory_settings", "knowledge_domain_settings"):
            db.execute(f"DELETE FROM {table} WHERE domain=?", (domain,))
    return {"status": "Deleted", "domain": domain}


@app.get('/api/domain/{domain}')
def folder_config_domain_get(domain: str):
    with connection() as c:
        return folders.domain_get(c, domain)


@app.put('/api/domain/{domain}')
def folder_config_domain_put(domain: str, body: dict = Body(...)):
    with connection() as c:
        return folders.domain_put(c, domain, body)


@app.get('/api/domain/{domain}/_folder/{folder:path}')
def folder_config_folder_get(domain: str, folder: str):
    with connection() as c:
        return folders.folder_get(c, domain, folder)


@app.put('/api/domain/{domain}/_folder/{folder:path}')
def folder_config_folder_put(domain: str, folder: str, body: dict = Body(...)):
    with connection() as c:
        return folders.folder_put(c, domain, folder, body)


@app.delete("/api/domain/{domain}/_folder/{folder:path}")
def reset_folder(domain: str, folder: str):
    with connection() as db:
        return folders.folder_put(db, domain, folder, {
            "aggregation": {"fields": []}, "properties": {"fields": []}, "sort": None,
        })


@app.get("/", include_in_schema=False)
def knowledge_home():
    return RedirectResponse("/deepscope/index.html?knowledge=")


frontend = Path(__file__).resolve().parents[2] / "frontend" / "dist-workbench"
if frontend.is_dir():
    app.mount("/deepscope", StaticFiles(directory=frontend, html=True), name="deepscope")
