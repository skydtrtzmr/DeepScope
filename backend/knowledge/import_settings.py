"""One-time import of effective knowledge settings into an independent master DB."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from .storage import connection, initialize

TABLES = {
    "knowledge_graph_settings": "domain,settings",
    "knowledge_directory_settings": "domain,settings",
    "KB_FOLDER_CONFIG": "ID,DOMAIN,FOLDER,FOLDER_DEPTH,MIN_GROUP_SIZE,SORT_FIELD,SORT_ORDER,ENABLED",
    "KB_FOLDER_CONFIG_FIELD": "PARENT_ID,SECTION,FIELD,ROW_NO",
}


def import_settings(source):
    initialize()
    with closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)) as old, connection() as db:
        old.execute("BEGIN")
        db.execute("BEGIN IMMEDIATE")
        tables = {row[0] for row in old.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        titles = {}
        if "KB_DOMAIN" in tables:
            titles.update(old.execute("SELECT ID,coalesce(nullif(trim(NAME),''),ID) FROM KB_DOMAIN"))
        if "knowledge_domain_settings" in tables:
            titles.update(old.execute("SELECT domain,title FROM knowledge_domain_settings"))
        if any(db.execute(f"SELECT 1 FROM {table} LIMIT 1").fetchone()
               for table in (*TABLES, "knowledge_domain_settings")):
            raise ValueError("目标知识库已有配置，请使用空配置库导入")
        db.executemany("INSERT INTO knowledge_domain_settings VALUES (?,?)", titles.items())
        for table, columns in TABLES.items():
            if table in tables:
                fields = columns.split(",")
                placeholders = ",".join("?" for field in fields)
                db.executemany(f"INSERT INTO {table} ({columns}) VALUES ({placeholders})",
                               old.execute(f"SELECT {columns} FROM {table}"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    import_settings(parser.parse_args().source)
