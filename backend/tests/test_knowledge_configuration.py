import json
import sqlite3
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from fastapi import HTTPException

from knowledge import api, builds, configuration, storage
from knowledge.app import create_domain, delete_domain, folder_config_domain_put, folder_config_folder_put, reset_folder
from knowledge.import_settings import import_settings


def write_legacy(path):
    with closing(sqlite3.connect(path)) as db, db:
        db.executescript("""
            CREATE TABLE knowledge_domain_settings (domain TEXT PRIMARY KEY, title TEXT);
            INSERT INTO knowledge_domain_settings VALUES ('demo', 'Old title'), ('draft', 'Unpublished');
            CREATE TABLE knowledge_graph_settings (domain TEXT PRIMARY KEY, settings TEXT);
            INSERT INTO knowledge_graph_settings VALUES ('demo', '{"batch": 7}');
            CREATE TABLE knowledge_directory_settings (domain TEXT PRIMARY KEY, settings TEXT);
            INSERT INTO knowledge_directory_settings VALUES
                ('demo', '{"show_files": false, "threshold": 0, "orders": {"staff": []}}');
            CREATE TABLE KB_FOLDER_CONFIG (
                ID TEXT PRIMARY KEY, DOMAIN TEXT, FOLDER TEXT, FOLDER_DEPTH INTEGER,
                MIN_GROUP_SIZE INTEGER, SORT_FIELD TEXT, SORT_ORDER TEXT, ENABLED INTEGER
            );
            INSERT INTO KB_FOLDER_CONFIG VALUES ('root', 'demo', '', 3, 4, 'date', 'desc', 1),
                ('staff', 'demo', 'staff', NULL, NULL, NULL, NULL, 1);
            CREATE TABLE KB_FOLDER_CONFIG_FIELD (PARENT_ID TEXT, SECTION TEXT, FIELD TEXT, ROW_NO INTEGER);
            INSERT INTO KB_FOLDER_CONFIG_FIELD VALUES ('root', 'aggregation', 'status', 1),
                ('root', 'aggregation', 'category', 0), ('staff', 'properties', 'team', 0);
            CREATE TABLE publications (domain TEXT PRIMARY KEY, revision TEXT NOT NULL);
            INSERT INTO publications VALUES ('demo', 'old-version.sqlite'), ('published-only', 'published.sqlite');
        """)


class KnowledgeConfigurationTest(TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        data = Path(temp.name)
        self.database = data / "knowledge.db"
        self.enterContext(patch.multiple(storage, CONFIG_DB=self.database, SNAPSHOTS=data / "snapshots"))
        self.enterContext(patch.object(api, "CONFIG_DB", self.database))
        self.enterContext(patch.object(api, "_dimension_cache", {"mtime": None, "entries": {}}))

    def test_legacy_migration_and_existing_api_shapes(self):
        write_legacy(self.database)
        builds.initialize()
        with storage.connection() as db:
            db.execute("""INSERT INTO build_tasks (id,domain,status,queued_at,log_file)
                VALUES ('old-build','demo','succeeded','2026-01-01','build-logs/demo/old-build.log')""")
        storage.initialize()
        storage.initialize()
        with storage.connection() as db:
            self.assertEqual(configuration.table_names(db), {*configuration.CONFIG_TABLES, "publications", "build_tasks"})
            self.assertEqual(list(db.execute("PRAGMA foreign_key_check")), [])
            self.assertEqual(tuple(storage.current_publication(db, "demo")), ("old-version.sqlite", "old-version.sqlite"))
            self.assertEqual({row[0] for row in db.execute(storage.REGISTERED)}, {"demo", "draft", "published-only"})
        with closing(sqlite3.connect(storage.snapshot_path("demo"))) as db, db:
            db.executescript("CREATE TABLE folders (id TEXT PRIMARY KEY); INSERT INTO folders VALUES ('/'),('/staff');")

        self.assertEqual(api.domain_settings("demo"), {"title": "Old title"})
        self.assertEqual(api.graph_settings("demo").batch, 7)
        self.assertEqual(api.directory_settings("demo"), {
            "show_files": False, "threshold": 0, "orders": {"staff": []}, "hidden_folders": [],
        })
        self.assertEqual(api.dimension_settings("demo", "/staff"), {
            "aggregation": ["category", "status"], "properties": ["team"],
            "sort": {"field": "date", "order": "desc"}, "min_group_size": 4,
        })

        folder_config_domain_put("demo", {"aggregation": {"default": ["legacy"], "folder_depth": 5}})
        root = folder_config_folder_put("demo", "", {"aggregation": {"fields": ["root-field"]}})
        self.assertEqual(root["aggregation"]["inherit_fields"], [])
        self.assertEqual(root["aggregation"]["fields"], ["root-field"])
        domain = folder_config_domain_put("demo", {"page_title": "New title"})["domain_info"]
        self.assertEqual(domain["aggregation"]["default"], ["root-field"])
        self.assertEqual(domain["aggregation"]["folder_depth"], 5)
        self.assertEqual(api.domain_settings("demo"), {"title": "New title"})

        folder_config_folder_put("demo", "staff", {"aggregation": {"fields": ["team"]}})
        self.assertEqual(reset_folder("demo", "staff")["aggregation"]["inherit_fields"], ["root-field"])
        self.assertEqual(api.directory_settings("demo")["orders"], {"staff": []})
        self.assertEqual(api.update_directory_settings("demo", api.DirectoryChange(scope="staff"))["orders"], {})
        self.assertEqual(api.update_directory_settings("demo", api.DirectoryChange(show_files=True))["threshold"], 0)
        self.assertEqual(api.save_graph_settings("demo", api.GraphPreferences(batch=4)).batch, 4)

        delete_domain("demo")
        with storage.connection() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM kb_dimension_config").fetchone()[0], 0)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM kb_subject_config").fetchone()[0], 0)
            self.assertEqual(tuple(db.execute("SELECT id,status FROM build_tasks").fetchone()), ("old-build", "succeeded"))

    def test_failed_migration_rolls_back(self):
        write_legacy(self.database)
        with storage.connection() as db:
            db.execute("UPDATE knowledge_directory_settings SET settings='invalid'")
        with self.assertRaises(json.JSONDecodeError):
            storage.initialize()
        with storage.connection() as db:
            self.assertEqual(configuration.table_names(db), {*configuration.LEGACY_TABLES, "publications"})
            self.assertEqual(db.execute("SELECT COUNT(*) FROM KB_FOLDER_CONFIG_FIELD").fetchone()[0], 3)

    def test_hidden_folder_settings_upgrade_and_validate_paths(self):
        storage.initialize()
        with storage.connection() as db:
            db.execute("ALTER TABLE kb_domain_config DROP COLUMN hidden_folders")
            db.execute("INSERT INTO kb_domain_config (domain, title, show_files) VALUES ('demo', 'Demo', 0)")
            db.execute("INSERT INTO publications (domain, revision) VALUES ('demo', 'demo.sqlite')")
        storage.initialize()
        with closing(sqlite3.connect(storage.snapshot_path("demo"))) as db, db:
            db.executescript("CREATE TABLE folders (id TEXT PRIMARY KEY); INSERT INTO folders VALUES ('/'),('/staff/attachments');")

        self.assertEqual(api.directory_settings("demo")["hidden_folders"], [])
        result = api.update_directory_settings("demo", api.DirectoryChange(
            hidden_folders=[" staff\\attachments ", "/staff/attachments/"]))
        self.assertEqual(result["hidden_folders"], ["/staff/attachments"])
        self.assertFalse(result["show_files"])
        self.assertEqual(api.directory_settings("other")["hidden_folders"], [])
        for invalid_path in ("/", "/missing"):
            with self.assertRaises(HTTPException) as error:
                api.update_directory_settings("demo", api.DirectoryChange(hidden_folders=[invalid_path]))
            self.assertEqual(error.exception.status_code, 422)
        self.assertEqual(api.directory_settings("demo")["hidden_folders"], ["/staff/attachments"])
        self.assertEqual(api.update_directory_settings("demo", api.DirectoryChange(hidden_folders=[]))["hidden_folders"], [])

    def test_workbench_import_copies_config_only(self):
        source = self.database.with_name("workbench.db")
        write_legacy(source)
        import_settings(source)
        with storage.connection() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM publications").fetchone()[0], 0)
            self.assertEqual({row[0] for row in db.execute(storage.REGISTERED)}, {"demo", "draft"})
        self.assertEqual(api.graph_settings("demo").batch, 7)
        self.assertEqual(create_domain("new", {})["domain_info"]["page_title"], "new")
        with self.assertRaises(ValueError):
            import_settings(source)
