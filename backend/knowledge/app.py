"""Standalone Markdown knowledge service."""
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlencode

from anyio import to_thread
from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import api, builds, config_workbench, domains, folders
from .publication import publish
from .attachments import attachment_router
from .config import load_settings
from .storage import connection, current_publication, initialize, valid_domain


@asynccontextmanager
async def lifespan(app):
    initialize()
    builds.initialize()
    yield


settings = load_settings()
app = FastAPI(title="DeepScope Markdown 知识库", lifespan=lifespan)
app.include_router(domains.router)
app.include_router(folders.router)
app.include_router(api.router)
app.include_router(builds.router)
app.include_router(config_workbench.router)
app.include_router(attachment_router(settings.attachments))
app.put("/api/knowledge/domains/{domain}/snapshot")(publish)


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
