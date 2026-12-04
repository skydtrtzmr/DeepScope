"""Publish a complete SQLite snapshot, switching readers only after validation."""
from contextlib import closing
import logging
from os.path import normcase
import sqlite3
from time import sleep
from uuid import uuid4

from fastapi import HTTPException, Request
from starlette.concurrency import run_in_threadpool

from . import storage
from .builder import SCHEMA_VERSION


_UNCONDITIONAL = object()
logger = logging.getLogger(__name__)


def discard_temporary_file(path):
    try:
        path.unlink(missing_ok=True)
    except OSError:
        logger.warning("Could not remove temporary snapshot %s", path, exc_info=True)


def install_snapshot(source, destination):
    for attempt in range(6):
        try:
            source.replace(destination)
            return
        except OSError as exc:
            if getattr(exc, "winerror", None) not in {5, 32, 33}:
                raise
            if attempt == 5:
                raise HTTPException(409, f"快照文件被占用，关闭打开该 SQLite 的程序后重试：{destination.name}") from exc
            sleep(0.2)


def activate(domain, path, *, expected_generation=_UNCONDITIONAL, on_activate=None, progress=None,
             staged_source=None):
    try:
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
            if db.execute("PRAGMA user_version").fetchone()[0] != SCHEMA_VERSION:
                raise ValueError("不支持的快照版本")
            if db.execute("PRAGMA quick_check").fetchone()[0] != "ok":
                raise ValueError("SQLite 快照损坏")
            for query in (
                "SELECT id,parent_id,title,frontmatter,body_md FROM folders LIMIT 0",
                "SELECT id,title,type,folder_id,body_md,frontmatter FROM nodes LIMIT 0",
                "SELECT source,target,type FROM edges LIMIT 0",
                "SELECT id,kind,title,tags,body FROM search_fts LIMIT 0",
            ):
                db.execute(query)
            if not db.execute("SELECT 1 FROM folders WHERE id='/'").fetchone():
                raise ValueError("快照缺少根目录")
    except (ValueError, sqlite3.DatabaseError) as exc:
        raise HTTPException(422, f"无效的知识库快照：{exc}") from exc
    filename = storage.snapshot_filename(domain)
    if progress:
        progress("publish_install")
    with storage.connection() as db:
        db.execute("BEGIN IMMEDIATE")
        current = storage.current_publication(db, domain)
        generation = current["generation"] if current else None
        if expected_generation is not _UNCONDITIONAL and generation != expected_generation:
            raise HTTPException(409, "业务域快照已更新，请重新构建")
        if any(normcase(row[0]) == normcase(filename) for row in db.execute(
            "SELECT revision FROM publications WHERE domain != ?", (domain,)
        )):
            raise HTTPException(409, "正式快照文件名与其他业务域冲突")
        db.execute("""INSERT INTO publications (domain, revision, generation) VALUES (?, ?, ?)
            ON CONFLICT(domain) DO UPDATE SET revision=excluded.revision, generation=excluded.generation""",
                   (domain, filename, uuid4().hex))
        if on_activate is not None:
            on_activate(db)
        install_snapshot(path, storage.SNAPSHOTS / filename)
        if staged_source is not None:
            discard_temporary_file(staged_source)
    return {"domain": domain, "revision": filename}


async def publish(domain: str, request: Request):
    if not storage.valid_domain(domain):
        raise HTTPException(422, "无效业务域编号")
    path = storage.new_publication_candidate()
    try:
        with path.open("xb") as output:
            async for chunk in request.stream():
                await run_in_threadpool(output.write, chunk)
    except BaseException:
        discard_temporary_file(path)
        raise

    def activate_upload():
        try:
            return activate(domain, path)
        finally:
            discard_temporary_file(path)

    return await run_in_threadpool(activate_upload)
