"""DeepScope knowledge storage. The master database points each domain at its active revision."""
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
        db.execute("CREATE TABLE IF NOT EXISTS publications(domain TEXT PRIMARY KEY, revision TEXT NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS knowledge_graph_settings(domain TEXT PRIMARY KEY, settings TEXT NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS knowledge_directory_settings(domain TEXT PRIMARY KEY, settings TEXT NOT NULL)")
        db.execute("CREATE TABLE IF NOT EXISTS knowledge_domain_settings(domain TEXT PRIMARY KEY, title TEXT NOT NULL)")

def valid_domain(domain):
    return re.fullmatch(r"[\w-]+", domain) and not Path(domain).is_reserved()


def domains():
    with connection() as db:
        return [row[0] for row in db.execute("SELECT domain FROM publications ORDER BY domain")]


def new_snapshot_path(domain):
    # Keep room for the revision and extension within filesystem filename limits.
    prefix = domain.encode("utf-8")[:200].decode("utf-8", errors="ignore")
    return SNAPSHOTS / f"{prefix}--{uuid4().hex}.sqlite"


def current_revision(db, domain):
    row = db.execute("SELECT revision FROM publications WHERE domain=?", (domain,)).fetchone()
    return row[0] if row else None


def snapshot_path(domain):
    with connection() as db:
        revision = current_revision(db, domain)
    if not revision:
        raise HTTPException(404, "该业务域尚未发布")
    return SNAPSHOTS / revision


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
