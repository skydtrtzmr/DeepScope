"""Build and publish a domain snapshot from its Markdown files."""
from concurrent.futures import ThreadPoolExecutor
import logging
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
from threading import Lock
from uuid import uuid4

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from .builder import build_snapshot
from .config import load_settings
from .publication import activate
from . import storage

router = APIRouter(tags=["快照构建"])
logger = logging.getLogger(__name__)
executor = ThreadPoolExecutor(max_workers=2)
job_lock = Lock()
jobs = {}
active = {}


class BuildRequest(BaseModel):
    verify_content: bool = False


def build_and_publish(domain, source, verify_content):
    with storage.connection() as db:
        previous = storage.current_revision(db, domain)
    with TemporaryDirectory(dir=storage.SNAPSHOTS) as staging:
        target = Path(staging) / f"{domain}.sqlite"
        if previous:
            shutil.copyfile(storage.SNAPSHOTS / previous, target)
        result = build_snapshot(source, target.parent, verify_content=verify_content)
        if previous and not result["published"]:
            return {**result, "snapshot": previous}
        candidate = storage.new_snapshot_path(domain)
        target.replace(candidate)
        try:
            published = activate(domain, candidate, expected_revision=previous)
        except Exception:
            candidate.unlink(missing_ok=True)
            raise
        return {**result, "published": True, "snapshot": published["revision"]}


def run_job(job_id, domain, source, verify_content):
    with job_lock:
        jobs[job_id]["status"] = "running"
    try:
        outcome = {"status": "succeeded", "result": build_and_publish(domain, source, verify_content)}
    except Exception as exc:
        logger.exception("Knowledge snapshot build failed for %s", domain)
        outcome = {"status": "failed", "error": exc.detail if isinstance(exc, HTTPException) else str(exc)}

    with job_lock:
        jobs[job_id].update(outcome)
        del active[domain]
        completed = [key for key, job in jobs.items() if job["status"] in {"succeeded", "failed"}]
        for key in completed[:-200]:
            del jobs[key]


@router.post("/api/domain/{domain}/build", status_code=202)
@router.post("/api/knowledge/domains/{domain}/build", status_code=202)
def start_build(domain: str, request: BuildRequest | None = None):
    if not storage.valid_domain(domain):
        raise HTTPException(404, "无效业务域编号")
    root = load_settings().input_dir
    source = (root / domain).resolve()
    if source.parent != root or source.name != domain or not source.is_dir():
        raise HTTPException(404, "业务域 Markdown 目录不存在")

    with job_lock:
        if domain in active:
            raise HTTPException(409, detail={"message": "业务域正在构建", "id": active[domain]})
        job_id = uuid4().hex
        jobs[job_id] = {"id": job_id, "domain": domain, "status": "queued"}
        active[domain] = job_id
        executor.submit(run_job, job_id, domain, source, request.verify_content if request else False)
        return dict(jobs[job_id])


@router.get("/api/knowledge/domains/{domain}/build/{job_id}")
def build_status(domain: str, job_id: str):
    with job_lock:
        job = jobs.get(job_id)
        if job is None or job["domain"] != domain:
            raise HTTPException(404, "构建任务不存在")
        return dict(job)


@router.get("/api/domain/{domain}/status")
def domain_status(domain: str):
    with job_lock:
        latest = next((job for job in reversed(jobs.values()) if job["domain"] == domain), None)
        return dict(latest) if latest else {"domain": domain, "status": "idle"}
