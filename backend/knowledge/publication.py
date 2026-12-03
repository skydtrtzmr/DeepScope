"""Publish a complete SQLite snapshot, switching readers only after validation."""
from contextlib import closing
import sqlite3

from fastapi import HTTPException, Request
from starlette.concurrency import run_in_threadpool

from . import storage
from .builder import SCHEMA_VERSION


_UNCONDITIONAL = object()


def activate(domain, path, *, expected_revision=_UNCONDITIONAL):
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
    with storage.connection() as db:
        db.execute("BEGIN IMMEDIATE")
        if expected_revision is not _UNCONDITIONAL and storage.current_revision(db, domain) != expected_revision:
            raise HTTPException(409, "业务域快照已更新，请重新构建")
        db.execute("INSERT INTO publications VALUES (?,?) ON CONFLICT(domain) DO UPDATE SET revision=excluded.revision", (domain, path.name))
    return {"domain": domain, "revision": path.name}


async def publish(domain: str, request: Request):
    if not storage.valid_domain(domain):
        raise HTTPException(422, "无效业务域编号")
    path = storage.new_snapshot_path(domain)
    try:
        with path.open("xb") as output:
            async for chunk in request.stream():
                await run_in_threadpool(output.write, chunk)
    except BaseException:
        path.unlink(missing_ok=True)
        raise

    def activate_upload():
        try:
            return activate(domain, path)
        except Exception:
            path.unlink(missing_ok=True)
            raise

    return await run_in_threadpool(activate_upload)
