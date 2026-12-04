"""Persistent domain, folder subject, and dimension configuration."""

import json
from uuid import uuid4


CONFIG_TABLES = ("kb_domain_config", "kb_subject_config", "kb_dimension_config")
LEGACY_TABLES = (
    "KB_FOLDER_CONFIG_FIELD",
    "KB_FOLDER_CONFIG",
    "knowledge_graph_settings",
    "knowledge_directory_settings",
    "knowledge_domain_settings",
)


def table_names(db):
    return {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def initialize(db):
    db.execute("""CREATE TABLE IF NOT EXISTS kb_domain_config (
        domain TEXT PRIMARY KEY NOT NULL,
        title TEXT,
        folder_depth INTEGER NOT NULL DEFAULT 1,
        min_group_size INTEGER NOT NULL DEFAULT 1,
        show_files INTEGER NOT NULL DEFAULT 1,
        hidden_folders TEXT NOT NULL DEFAULT '[]',
        related_expansion_threshold INTEGER NOT NULL DEFAULT 10,
        graph_settings TEXT
    )""")
    if "hidden_folders" not in {row[1] for row in db.execute("PRAGMA table_info(kb_domain_config)")}:
        db.execute("ALTER TABLE kb_domain_config ADD COLUMN hidden_folders TEXT NOT NULL DEFAULT '[]'")
    db.execute("""CREATE TABLE IF NOT EXISTS kb_subject_config (
        id TEXT PRIMARY KEY NOT NULL,
        domain TEXT NOT NULL REFERENCES kb_domain_config(domain) ON DELETE CASCADE,
        folder TEXT NOT NULL,
        sort_field TEXT,
        sort_order TEXT,
        aggregation_order TEXT,
        UNIQUE (domain, folder)
    )""")
    db.execute("""CREATE TABLE IF NOT EXISTS kb_dimension_config (
        subject_id TEXT NOT NULL REFERENCES kb_subject_config(id) ON DELETE CASCADE,
        section TEXT NOT NULL CHECK (section IN ('aggregation', 'properties')),
        field TEXT NOT NULL,
        row_no INTEGER NOT NULL,
        PRIMARY KEY (subject_id, section, field)
    )""")

    legacy = table_names(db).intersection(LEGACY_TABLES)
    if legacy:
        copy_legacy(db, db, legacy)
        for table in LEGACY_TABLES:
            if table in legacy:
                db.execute(f"DROP TABLE {table}")


def normalize_folder(folder):
    return (folder or "").strip().strip("/")


def ensure_domain(db, domain):
    db.execute("INSERT INTO kb_domain_config (domain) VALUES (?) ON CONFLICT(domain) DO NOTHING", (domain,))


def ensure_subject(db, domain, folder):
    ensure_domain(db, domain)
    db.execute("""INSERT INTO kb_subject_config (id, domain, folder) VALUES (?, ?, ?)
        ON CONFLICT(domain, folder) DO NOTHING""", (uuid4().hex, domain, folder))
    return db.execute("SELECT id FROM kb_subject_config WHERE domain=? AND folder=?", (domain, folder)).fetchone()[0]


def set_title(db, domain, title):
    db.execute("""INSERT INTO kb_domain_config (domain, title) VALUES (?, ?)
        ON CONFLICT(domain) DO UPDATE SET title=excluded.title""", (domain, title))


def copy_legacy(source, target, tables):
    if "KB_DOMAIN" in tables:
        for domain, title in source.execute("SELECT ID,coalesce(nullif(trim(NAME),''),ID) FROM KB_DOMAIN"):
            set_title(target, domain, title)
    if "knowledge_domain_settings" in tables:
        for domain, title in source.execute("SELECT domain,title FROM knowledge_domain_settings"):
            set_title(target, domain, title)
    if "KB_FOLDER_CONFIG" in tables:
        for subject_id, domain, folder, depth, size, field, order in source.execute(
            "SELECT ID,DOMAIN,FOLDER,FOLDER_DEPTH,MIN_GROUP_SIZE,SORT_FIELD,SORT_ORDER FROM KB_FOLDER_CONFIG"
        ):
            ensure_domain(target, domain)
            target.execute("""INSERT INTO kb_subject_config (id,domain,folder,sort_field,sort_order)
                VALUES (?,?,?,?,?)""", (subject_id, domain, folder, field, order))
            if not folder:
                target.execute("UPDATE kb_domain_config SET folder_depth=?, min_group_size=? WHERE domain=?",
                               (depth or 1, size or 1, domain))
    if "KB_FOLDER_CONFIG_FIELD" in tables:
        target.executemany("INSERT INTO kb_dimension_config (subject_id,section,field,row_no) VALUES (?,?,?,?)",
                           source.execute("SELECT PARENT_ID,SECTION,FIELD,ROW_NO FROM KB_FOLDER_CONFIG_FIELD"))
    if "knowledge_graph_settings" in tables:
        for domain, settings in source.execute("SELECT domain,settings FROM knowledge_graph_settings"):
            ensure_domain(target, domain)
            target.execute("UPDATE kb_domain_config SET graph_settings=? WHERE domain=?", (settings, domain))
    if "knowledge_directory_settings" in tables:
        for domain, settings_json in source.execute("SELECT domain,settings FROM knowledge_directory_settings"):
            settings = json.loads(settings_json)
            ensure_domain(target, domain)
            target.execute("""UPDATE kb_domain_config SET show_files=?, related_expansion_threshold=? WHERE domain=?""",
                           (settings.get("show_files", True), settings.get("threshold", 10), domain))
            for folder, order in settings.get("orders", {}).items():
                if order is not None:
                    subject_id = ensure_subject(target, domain, normalize_folder(folder))
                    target.execute("UPDATE kb_subject_config SET aggregation_order=? WHERE id=?",
                                   (json.dumps(order, ensure_ascii=False), subject_id))
