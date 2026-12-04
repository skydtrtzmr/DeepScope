"""DeepScope knowledge storage. Each published domain has one current snapshot."""
import re
from pathlib import Path
import sqlite3
from uuid import uuid4
from contextlib import closing, contextmanager

from fastapi import HTTPException

from .config import load_settings

DATA = load_settings().data_dir
CONFIG_DB = DATA / "knowledge.db"
SNAPSHOTS = DATA / "snapshots"


@contextmanager
def connection():
    with closing(sqlite3.connect(CONFIG_DB)) as db, db:
        db.row_factory = sqlite3.Row
        yield db


def initialize():
    SNAPSHOTS.mkdir(parents=True, exist_ok=True)
    with connection() as db:
        from .folders import initialize as initialize_folders
        initialize_folders(db)
        db.execute("CREATE TABLE IF NOT EXISTS publications(domain TEXT PRIMARY KEY, revision TEXT NOT NULL, generation TEXT)")
        columns = {row[1] for row in db.execute("PRAGMA table_info(publications)")}
        if "generation" not in columns:
            db.execute("ALTER TABLE publications ADD COLUMN generation TEXT")
        db.execute("CREATE TABLE IF NOT EXISTS knowledge_graph_settings(domain TEXT PRIMARY KEY, settings TEXT NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS knowledge_directory_settings(domain TEXT PRIMARY KEY, settings TEXT NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS knowledge_domain_settings(domain TEXT PRIMARY KEY, title TEXT NOT NULL)")

def valid_domain(domain):
    return re.fullmatch(r"[\w-]+", domain) and len(domain.encode("utf-8")) <= 248 and not Path(domain).is_reserved()


def domains():
    with connection() as db:
        return [row[0] for row in db.execute("SELECT domain FROM publications ORDER BY domain")]


def snapshot_filename(domain):
    return f"{domain}.sqlite"


def new_publication_candidate():
    return SNAPSHOTS / f".publish-{uuid4().hex}.tmp"


def current_publication(db, domain):
    return db.execute("SELECT revision, COALESCE(generation, revision) AS generation FROM publications WHERE domain=?",
                      (domain,)).fetchone()


def published_snapshot(domain):
    with connection() as db:
        publication = current_publication(db, domain)
    if publication is None:
        raise HTTPException(404, "该业务域尚未发布")
    return SNAPSHOTS / publication["revision"], publication["generation"]


def snapshot_path(domain):
    return published_snapshot(domain)[0]


@contextmanager
def reader(domain):
    path = snapshot_path(domain)
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN")
        yield db


REGISTERED = "SELECT domain FROM publications UNION SELECT domain FROM knowledge_domain_settings"


def require_domain(db, domain):
    if not db.execute(f"SELECT 1 FROM ({REGISTERED}) WHERE domain=?", (domain,)).fetchone():
        raise HTTPException(404, "业务域不存在")
