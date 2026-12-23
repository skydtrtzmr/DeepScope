"""Build and publish a domain snapshot from its Markdown files."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import suppress
from datetime import datetime, timezone
from hashlib import sha256
import json
import logging
import shutil
from time import monotonic
from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from .builder import build_snapshot
from .config import load_settings
from .publication import activate, discard_temporary_file
from . import storage

router = APIRouter(tags=["快照构建"])
logger = logging.getLogger(__name__)
executor = ThreadPoolExecutor(max_workers=2)
TaskFilter = Literal["active", "all", "queued", "running", "cancelling", "cancelled", "succeeded", "failed", "interrupted"]


class BuildCancelled(Exception):
    pass


class BuildRequest(BaseModel):
    verify_content: bool = False


def timestamp():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def log_line(path, stage, *, detail=None):
    fields = [datetime.now().astimezone().isoformat(timespec="seconds"), f"stage={stage}"]
    if detail is not None:
        fields.append(json.dumps(detail, ensure_ascii=False))
    with path.open("a", encoding="utf-8") as stream:
        stream.write(" ".join(fields) + "\n")


def initialize():
    with storage.connection() as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""CREATE TABLE IF NOT EXISTS build_tasks (
            id TEXT PRIMARY KEY, domain TEXT NOT NULL, status TEXT NOT NULL,
            queued_at TEXT NOT NULL, started_at TEXT, finished_at TEXT,
            stage TEXT, processed INTEGER, total INTEGER, log_file TEXT NOT NULL,
            result TEXT, error TEXT
        )""")
        db.execute("""CREATE UNIQUE INDEX IF NOT EXISTS one_unfinished_build_per_domain
            ON build_tasks(domain) WHERE status IN ('queued', 'running', 'cancelling')""")
        db.execute("DROP INDEX IF EXISTS one_active_build_per_domain")
        db.execute("CREATE INDEX IF NOT EXISTS build_tasks_domain_history ON build_tasks(domain, queued_at DESC)")
        interrupted = db.execute("""UPDATE build_tasks SET status='interrupted', finished_at=?, error=?
            WHERE status IN ('queued', 'running', 'cancelling')""", (timestamp(), json.dumps("服务在任务完成前停止")))
        if interrupted.rowcount:
            logger.warning("Marked %s unfinished build tasks as interrupted after restart", interrupted.rowcount)


def task_view(row):
    task = dict(row)
    for key in ("result", "error"):
        value = task.pop(key)
        if value is not None:
            try:
                task[key] = json.loads(value)
            except (ValueError, TypeError):
                logger.warning("Build task %s has an invalid %s field", task["id"], key)
                if key == "error" and isinstance(value, str):
                    task[key] = value
    if task["total"] is not None and task["processed"] is not None:
        task["remaining"] = task["total"] - task["processed"]
    if task["status"] in {"failed", "interrupted"} and task["stage"] in {
        "publish_copy", "publish_validate", "publish_install",
    }:
        task["retry"] = {"method": "POST", "url": f"/api/domain/{task['domain']}/build",
                         "message": "解决发布错误后重新提交，构建会复用暂存快照中的未变更内容"}
    return task


def require_idle(db, domain):
    active = db.execute("""SELECT * FROM build_tasks
        WHERE domain=? AND status IN ('queued', 'running', 'cancelling')""", (domain,)).fetchone()
    if active:
        task = task_view(active)
        message = {"running": "业务域正在构建", "queued": "业务域构建任务正在排队",
                   "cancelling": "业务域构建任务正在取消"}[task["status"]]
        raise HTTPException(409, detail={"message": message, **task})


def finish_task(db, job_id, status, *, result=None, error=None):
    if status == "succeeded" and cancellation_requested(db, job_id):
        raise BuildCancelled
    db.execute("""UPDATE build_tasks SET status=?, finished_at=?, result=?, error=?
        WHERE id=? AND status IN ('queued', 'running', 'cancelling')""", (
        status, timestamp(), json.dumps(result) if result is not None else None,
        json.dumps(error) if error is not None else None, job_id,
    ))


def cancellation_requested(db, job_id):
    return db.execute("SELECT 1 FROM build_tasks WHERE id=? AND status='cancelling'", (job_id,)).fetchone() is not None


def build_and_publish(job_id, domain, source, verify_content, progress, check_cancel):
    with storage.connection() as db:
        previous = storage.current_publication(db, domain)
    filename = storage.snapshot_filename(domain)
    # A different published generation or source must never reuse stale rows.
    identity = json.dumps([domain, str(source.resolve()), previous["generation"] if previous else None])
    staging = storage.SNAPSHOTS / ".staging" / sha256(identity.encode()).hexdigest()
    staging.mkdir(parents=True, exist_ok=True)
    try:
        return _build_staged(job_id, domain, source, verify_content, progress, check_cancel,
                             previous, filename, staging)
    finally:
        # A failed publication leaves a non-empty directory for retry.
        with suppress(OSError):
            staging.rmdir()


def _build_staged(job_id, domain, source, verify_content, progress, check_cancel,
                  previous, filename, staging):
    target = staging / filename
    recovering = target.is_file()
    if recovering:
        progress("reuse_staging", detail={"verify_content": verify_content})
    elif previous:
        progress("copy_baseline")
        baseline = staging / ".baseline.tmp"
        try:
            shutil.copyfile(storage.SNAPSHOTS / previous["revision"], baseline)
            baseline.replace(target)
        finally:
            discard_temporary_file(baseline)
    try:
        result = build_snapshot(source, staging, verify_content=verify_content, progress=progress,
                                check_cancel=check_cancel)
    except Exception:
        # A rolled-back first attempt contains no unpublished work.
        if not recovering:
            discard_temporary_file(target)
        raise
    if previous and previous["revision"] == filename and not recovering and not result["published"]:
        discard_temporary_file(target)
        return {**result, "snapshot": filename}
    progress("publish_copy")
    candidate = storage.new_publication_candidate()
    result = {**result, "published": True, "snapshot": filename}
    try:
        shutil.copyfile(target, candidate)
        progress("publish_validate")
        activate(domain, candidate, expected_generation=previous["generation"] if previous else None,
                 on_activate=lambda db: finish_task(db, job_id, "succeeded", result=result), progress=progress,
                 staged_source=target)
    finally:
        discard_temporary_file(candidate)
    return result


def run_job(job_id, domain, source, verify_content, log_file):
    log_path = storage.CONFIG_DB.parent / log_file
    started_at = monotonic()
    last_write = started_at
    last_cancel_check = float("-inf")
    log_available = True

    def check_cancel(force=False):
        nonlocal last_cancel_check
        now = monotonic()
        if force or now - last_cancel_check >= 1:
            last_cancel_check = now
            with storage.connection() as db:
                if cancellation_requested(db, job_id):
                    raise BuildCancelled

    def progress(stage, processed=None, total=None, *, detail=None):
        nonlocal last_write, log_available
        now = monotonic()
        terminal = stage in {"succeeded", "failed", "cancelled"}
        if not terminal:
            check_cancel(force=processed is None or processed == 0)
        if processed is not None and 0 < processed < total and now - last_write < 1:
            return
        last_write = now
        if not terminal:
            file_stage = stage in {"prepare", "files"}
            with storage.connection() as db:
                db.execute("""UPDATE build_tasks SET stage=?, processed=COALESCE(?, processed),
                    total=COALESCE(?, total) WHERE id=? AND status='running'""",
                    (stage, processed if file_stage else None, total if file_stage else None, job_id))
        if not log_available:
            return
        log_timestamp = datetime.now().astimezone().isoformat(timespec="seconds")
        fields = [log_timestamp, f"stage={stage}", f"elapsed_s={now - started_at:.1f}"]
        if total is not None:
            fields.extend((f"processed={processed}", f"total={total}", f"remaining={total - processed}"))
        if detail is not None:
            fields.append(json.dumps(detail, ensure_ascii=False))
        try:
            log_path.parent.mkdir(parents=True, exist_ok=True)
            with log_path.open("a", encoding="utf-8") as stream:
                stream.write(" ".join(fields) + "\n")
        except OSError:
            log_available = False
            logger.exception("Cannot write knowledge build log %s", log_path)
    try:
        with storage.connection() as db:
            claimed = db.execute("UPDATE build_tasks SET status='running', started_at=? WHERE id=? AND status='queued'",
                                 (timestamp(), job_id)).rowcount
        if not claimed:
            return
        logger.info("Build %s started domain=%s log=%s", job_id, domain, log_file)
        progress("started", detail={"domain": domain, "job_id": job_id})
        result = build_and_publish(job_id, domain, source, verify_content, progress, check_cancel)
        if not result["published"]:
            with storage.connection() as db:
                db.execute("BEGIN IMMEDIATE")
                finish_task(db, job_id, "succeeded", result=result)
        progress("succeeded", detail=result)
        logger.info("Build %s succeeded domain=%s log=%s", job_id, domain, log_file)
    except Exception as exc:
        error = exc.detail if isinstance(exc, HTTPException) else str(exc)
        with storage.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            cancelled = isinstance(exc, BuildCancelled) or cancellation_requested(db, job_id)
            finish_task(db, job_id, "cancelled" if cancelled else "failed", error=None if cancelled else error)
        if cancelled:
            progress("cancelled")
            logger.info("Build %s cancelled domain=%s log=%s", job_id, domain, log_file)
        else:
            logger.exception("Build %s failed domain=%s log=%s", job_id, domain, log_file)
            progress("failed", detail={"error": error})


@router.post("/api/domain/{domain}/build", status_code=202)
@router.post("/api/knowledge/domains/{domain}/build", status_code=202)
def start_build(domain: str, request: BuildRequest | None = None):
    if not storage.valid_domain(domain):
        raise HTTPException(404, "无效业务域编号")
    root = load_settings().input_dir
    source = (root / domain).resolve()
    if source.parent != root or source.name != domain or not source.is_dir():
        raise HTTPException(404, "业务域 Markdown 目录不存在")

    created_path = None
    try:
        with storage.connection() as db:
            db.execute("BEGIN IMMEDIATE")
            require_idle(db, domain)
            base = datetime.now().astimezone().strftime("%Y%m%d-%H%M%S")
            sequence = 1
            while True:
                job_id = f"{base}-{sequence:02d}"
                filename = f"{domain}-{job_id}.log"
                # A valid domain alone may use up to 248 UTF-8 bytes.
                if len(filename.encode("utf-8")) > 255:
                    filename = f"{domain}/{job_id}.log"
                log_file = f"logs/tasks/{filename}"
                log_path = storage.CONFIG_DB.parent / log_file
                if not db.execute("SELECT 1 FROM build_tasks WHERE id=?", (job_id,)).fetchone() and not log_path.exists():
                    break
                sequence += 1
            log_path.parent.mkdir(parents=True, exist_ok=True)
            with log_path.open("x", encoding="utf-8") as stream:
                stream.write(f"{datetime.now().astimezone().isoformat(timespec='seconds')} stage=queued "
                             f"{json.dumps({'domain': domain, 'job_id': job_id}, ensure_ascii=False)}\n")
            created_path = log_path
            db.execute("INSERT INTO build_tasks (id, domain, status, queued_at, log_file) VALUES (?, ?, 'queued', ?, ?)",
                       (job_id, domain, timestamp(), log_file))
            task = db.execute("SELECT * FROM build_tasks WHERE id=?", (job_id,)).fetchone()
    except Exception as exc:
        if created_path is not None:
            created_path.unlink(missing_ok=True)
        if isinstance(exc, HTTPException):
            raise
        logger.exception("Cannot accept build for domain=%s", domain)
        raise HTTPException(503, detail={"message": "无法创建构建任务", "domain": domain}) from exc
    logger.info("Build %s queued domain=%s log=%s", job_id, domain, log_file)
    try:
        executor.submit(run_job, job_id, domain, source, request.verify_content if request else False, log_file)
    except RuntimeError as exc:
        with storage.connection() as db:
            finish_task(db, job_id, "failed", error=str(exc))
        try:
            log_line(log_path, "failed", detail={"error": str(exc)})
        except OSError:
            logger.exception("Cannot write build submission failure to %s", log_file)
        logger.exception("Build %s submission failed domain=%s log=%s", job_id, domain, log_file)
        raise HTTPException(503, detail={"message": "无法提交构建任务", "domain": domain, "id": job_id}) from exc
    return task_view(task)


@router.post("/api/tasks/{job_id}/cancel")
def cancel_task(job_id: str):
    with storage.connection() as db:
        db.execute("BEGIN IMMEDIATE")
        task = db.execute("SELECT * FROM build_tasks WHERE id=?", (job_id,)).fetchone()
        if task is None:
            raise HTTPException(404, "构建任务不存在")
        if task["status"] == "queued":
            finish_task(db, job_id, "cancelled")
            try:
                log_line(storage.CONFIG_DB.parent / task["log_file"], "cancelled")
            except OSError:
                logger.exception("Cannot write cancellation to build log %s", task["log_file"])
            logger.info("Build %s cancelled while queued domain=%s log=%s", job_id, task["domain"], task["log_file"])
        elif task["status"] == "running":
            db.execute("UPDATE build_tasks SET status='cancelling' WHERE id=?", (job_id,))
        elif task["status"] not in {"cancelling", "cancelled"}:
            raise HTTPException(409, detail={"message": "构建任务已结束", **task_view(task)})
        task = db.execute("SELECT * FROM build_tasks WHERE id=?", (job_id,)).fetchone()
    return task_view(task)


@router.get("/api/tasks")
def list_tasks(status: TaskFilter = "active", domain: str | None = None,
               limit: int = Query(default=50, ge=1, le=200), offset: int = Query(default=0, ge=0)):
    filters, params = [], []
    if status == "active":
        filters.append("status IN ('queued', 'running', 'cancelling')")
    elif status != "all":
        filters.append("status=?")
        params.append(status)
    if domain is not None:
        filters.append("domain=?")
        params.append(domain)
    where = " WHERE " + " AND ".join(filters) if filters else ""
    with storage.connection() as db:
        db.execute("BEGIN")
        count = db.execute("SELECT COUNT(*) FROM build_tasks" + where, params).fetchone()[0]
        tasks = db.execute("SELECT * FROM build_tasks" + where + " ORDER BY queued_at DESC, rowid DESC LIMIT ? OFFSET ?",
                           [*params, limit, offset]).fetchall()
    return {"tasks": [task_view(task) for task in tasks], "count": count}


@router.get("/api/knowledge/domains/{domain}/build/{job_id}")
def build_status(domain: str, job_id: str):
    with storage.connection() as db:
        task = db.execute("SELECT * FROM build_tasks WHERE id=? AND domain=?", (job_id, domain)).fetchone()
    if task is None:
        raise HTTPException(404, "构建任务不存在")
    return task_view(task)


@router.get("/api/domain/{domain}/status")
def domain_status(domain: str):
    with storage.connection() as db:
        latest = db.execute("SELECT * FROM build_tasks WHERE domain=? ORDER BY queued_at DESC, rowid DESC LIMIT 1",
                            (domain,)).fetchone()
    return task_view(latest) if latest else {"domain": domain, "status": "idle"}
