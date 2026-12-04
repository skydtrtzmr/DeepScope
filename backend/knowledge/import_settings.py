"""One-time import of effective knowledge settings into an independent master DB."""
import argparse
from contextlib import closing
from pathlib import Path
import sqlite3

from .configuration import CONFIG_TABLES, copy_legacy, table_names
from .storage import connection, initialize


def import_settings(source):
    initialize()
    with closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)) as old, connection() as db:
        old.execute("BEGIN")
        db.execute("BEGIN IMMEDIATE")
        if any(db.execute(f"SELECT 1 FROM {table} LIMIT 1").fetchone() for table in CONFIG_TABLES):
            raise ValueError("目标知识库已有配置，请使用空配置库导入")
        copy_legacy(old, db, table_names(old))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    import_settings(parser.parse_args().source)
