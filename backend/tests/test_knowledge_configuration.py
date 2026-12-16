import json
import sqlite3
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase
from unittest.mock import patch

from pydantic import ValidationError

from knowledge import api, builds, configuration, storage
from knowledge.config import load_settings
from knowledge.domains import DomainChange, create_domain, delete_domain, get_domain, update_domain
from knowledge.folders import SubjectChange, update_subject, reset_subject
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
        config = data / "config.json"
        config.write_text("{}", encoding="utf8")
        self.enterContext(patch.dict("os.environ", {"DEEPSCOPE_CONFIG": str(config)}))
        self.database = data / "knowledge.db"
        self.enterContext(patch.multiple(storage, CONFIG_DB=self.database, SNAPSHOTS=data / "snapshots"))
        self.enterContext(patch.object(api, "CONFIG_DB", self.database))
        self.enterContext(patch.object(api, "_dimension_cache", {"mtime": None, "entries": {}}))

    def test_legacy_migration_and_subject_inheritance(self):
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

        self.assertEqual(get_domain("demo")["title"], "Old title")
        self.assertEqual(api.graph_settings("demo").batch, 7)
        self.assertEqual(api.directory_settings("demo"), {
            "show_files": False, "threshold": 0, "orders": {"staff": []}, "hidden_folders": [],
        })
        self.assertEqual(api.dimension_settings("demo", "/staff"), {
            "aggregation": ["category", "status"], "properties": ["team"],
            "sort": {"field": "date", "order": "desc"}, "min_group_size": 4,
        })

        root = update_subject("demo", "", SubjectChange(aggregation_fields=["root-field"]))
        self.assertEqual(root["aggregation_fields"], ["root-field"])
        domain = update_domain("demo", DomainChange(title="New title"))
        self.assertEqual(domain, {"domain": "demo", "title": "New title", "aggregation_min_group_size": 4})
        update_subject("demo", "staff", SubjectChange(aggregation_fields=["team"]))
        self.assertEqual(reset_subject("demo", "staff")["effective_aggregation_fields"], ["root-field"])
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

    def test_hidden_folders_are_read_only_deployment_settings(self):
        storage.initialize()
        config = self.database.with_name("config.json")
        config.write_text(json.dumps({"hidden_folders": {
            "*": ["/Assets"],
            "demo": [r" staff\attachments ", "/staff/attachments/", "Assets"],
        }}), encoding="utf8")
        with patch.dict("os.environ", {"DEEPSCOPE_CONFIG": str(config)}):
            self.assertEqual(api.directory_settings("demo")["hidden_folders"], ["/Assets", "/staff/attachments"])
            self.assertEqual(api.directory_settings("other")["hidden_folders"], ["/Assets"])
            with self.assertRaises(ValidationError):
                api.DirectoryChange(hidden_folders=[])
            config.write_text(json.dumps({"hidden_folders": {"demo": ["/"]}}), encoding="utf8")
            with self.assertRaises(ValueError):
                load_settings()

    def test_workbench_import_copies_config_only(self):
        source = self.database.with_name("workbench.db")
        write_legacy(source)
        import_settings(source)
        with storage.connection() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM publications").fetchone()[0], 0)
            self.assertEqual({row[0] for row in db.execute(storage.REGISTERED)}, {"demo", "draft"})
        self.assertEqual(api.graph_settings("demo").batch, 7)
        self.assertEqual(create_domain("new", DomainChange())["title"], "new")
        with self.assertRaises(ValueError):
            import_settings(source)
