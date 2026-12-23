"""Build a published SQLite knowledge snapshot from a Markdown directory."""

import argparse
from contextlib import closing
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import sqlite3
from urllib.parse import unquote, urlsplit

from markdown_it import MarkdownIt
import yaml


SCHEMA_VERSION = 3
SCHEMA = """
CREATE TABLE folders (
    id TEXT PRIMARY KEY, parent_id TEXT REFERENCES folders(id), title TEXT NOT NULL,
    frontmatter TEXT, body_md TEXT, mtime_ns INTEGER, size INTEGER, digest TEXT
);
CREATE TABLE nodes (
    id TEXT PRIMARY KEY, type TEXT NOT NULL, title TEXT NOT NULL,
    folder_id TEXT REFERENCES folders(id), mtime_ns INTEGER, size INTEGER, digest TEXT,
    frontmatter TEXT, body_md TEXT, raw_links TEXT
);
CREATE INDEX nodes_folder ON nodes(folder_id);
CREATE INDEX folders_parent ON folders(parent_id);
CREATE TABLE edges (
    source TEXT NOT NULL, target TEXT NOT NULL, type TEXT NOT NULL,
    PRIMARY KEY (source, target, type)
);
CREATE INDEX edges_target ON edges(target);
"""
FTS_SCHEMA = (
    "CREATE VIRTUAL TABLE search_fts USING fts5("
    "title, tags, body, id UNINDEXED, kind UNINDEXED, tokenize='unicode61')"
)
# CJK ideographs, kana and Hangul are split into single-character tokens so that
# two-character Chinese words can be matched as FTS5 phrase queries later.
CJK_CHAR = re.compile(r"([\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af])")


def fts_tokenize(text):
    """Space-separate each CJK character; keep ASCII/digits as whole tokens."""
    return CJK_CHAR.sub(r" \1 ", text or "")


def fts_tags(frontmatter_json):
    try:
        data = json.loads(frontmatter_json or "{}")
    except ValueError:
        return ""
    tags = data.get("tags") if isinstance(data, dict) else None
    if isinstance(tags, str):
        tags = [tags]
    if isinstance(tags, list):
        return " ".join(str(tag) for tag in tags if isinstance(tag, str))
    return ""


class SearchIndex:
    """FTS5 id and kind are UNINDEXED. Locate rows once per transaction."""
    def __init__(self, db):
        self.db = db
        self.rows = {}
        self.created = not db.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='search_fts'"
        ).fetchone()
        if self.created:
            db.execute(FTS_SCHEMA)
            for table, kind in (("folders", "folder"), ("nodes WHERE type='entity'", "page")):
                for key, title, meta, body in db.execute(f"SELECT id,title,frontmatter,body_md FROM {table}"):
                    self.upsert(key, kind, title, fts_tags(meta), body or "")
        else:
            for rowid, key, kind in db.execute("SELECT rowid,id,kind FROM search_fts"):
                self.rows[key, kind] = rowid

    def delete(self, key, kind):
        rowid = self.rows.pop((key, kind), None)
        if rowid is not None:
            self.db.execute("DELETE FROM search_fts WHERE rowid=?", (rowid,))

    def upsert(self, key, kind, title, tags, body):
        self.delete(key, kind)
        self.rows[key, kind] = self.db.execute(
            "INSERT INTO search_fts(title,tags,body,id,kind) VALUES (?,?,?,?,?)",
            (fts_tokenize(title), fts_tokenize(tags), fts_tokenize(body), key, kind),
        ).lastrowid


WIKI_LINK = re.compile(r"\[\[([^\[\]\n]+)\]\]")
def wiki_link(state, silent):
    match = WIKI_LINK.match(state.src, state.pos, state.posMax)
    if match is None:
        return False
    if not silent:
        token = state.push("wiki_link", "", 0)
        token.content = match[1].split("|", 1)[0].strip()
    state.pos = match.end()
    return True


MARKDOWN = MarkdownIt("commonmark")
MARKDOWN.inline.ruler.before("link", "wiki_link", wiki_link)


def link_destinations(tokens):
    for token in tokens:
        if token.type == "link_open":
            yield token.attrGet("href")
        elif token.type == "wiki_link":
            yield token.content
        if token.children:
            yield from link_destinations(token.children)


def property_links(value, visited):
    if isinstance(value, str):
        yield from link_destinations(MARKDOWN.parseInline(value))
    elif isinstance(value, (dict, list)) and id(value) not in visited:
        visited.add(id(value))
        for item in value.values() if isinstance(value, dict) else value:
            yield from property_links(item, visited)


# Body-processing version mixed into the content digest: bump whenever parse_markdown's
# output for unchanged files changes (e.g. stripping info callouts), so incremental builds
# rewrite existing rows instead of serving stale bodies.
BODY_VERSION = b"body-v2"


def strip_info_callouts(body):
    """Remove [!info] callout blocks (blockquote lines starting with `>`) from the body.

    Those blocks duplicate frontmatter attributes in the source corpus; other callouts
    (warning/note/tip/summary) carry real content and are kept.
    """
    kept = []
    skipping = False
    for line in body.splitlines(keepends=True):
        if skipping:
            if line.lstrip().startswith(">"):
                continue
            skipping = False
            if not line.strip():
                continue
        if re.match(r"^>\s*\[!info\]", line, re.IGNORECASE):
            skipping = True
            continue
        kept.append(line)
    return "".join(kept)


def parse_markdown(content):
    text = content.decode("utf-8-sig")
    lines = text.splitlines(keepends=True)
    attributes = {}
    body = text
    if lines and lines[0].rstrip() == "---":
        end = next((i for i in range(1, len(lines)) if lines[i].rstrip() in {"---", "..."}), None)
        if end is not None:
            attributes = yaml.safe_load("".join(lines[1:end])) or {}
            if not isinstance(attributes, dict):
                raise ValueError("YAML frontmatter must be a mapping")
            body = "".join(lines[end + 1:])
    body = strip_info_callouts(body)
    links = set(link_destinations(MARKDOWN.parse(body)))
    links.update(property_links(attributes, set()))
    return json.dumps(attributes, ensure_ascii=False, default=str), body, sorted(filter(None, links))


def link_name(href):
    try:
        url = urlsplit(href)
    except ValueError:
        return None
    if url.scheme or url.netloc or not url.path:
        return None
    path = unquote(url.path).replace(chr(92), "/")
    if path.endswith("/"):
        return None
    name = PurePosixPath(path).name
    if name.lower().endswith((".md", ".html")):
        name = name.rsplit(".", 1)[0]
    key = name.casefold()
    if key == "index" or name in (".", "..", ""):
        return None
    return name


def resolve_link(href, names, folders):
    name = link_name(href)
    if not name:
        return None
    key = name.casefold()
    if key in names:
        return names[key]
    if key in folders or PurePosixPath(name).suffix:
        return None
    return name


def scan(source, check_cancel=None):
    files, folders = {}, {"/"}
    for path in sorted(source.rglob("*")):
        if check_cancel:
            check_cancel()
        relative = path.relative_to(source).as_posix()
        if not path.resolve().is_relative_to(source):
            raise ValueError(f"Path resolves outside the source: {path}")
        if path.is_dir():
            folders.add("/" + relative)
        elif path.suffix.lower() == ".md" and path.is_file():
            try:
                stat = path.stat()
            except FileNotFoundError:
                continue
            files[relative] = (stat.st_mtime_ns, stat.st_size)
    return files, folders


def folder_of(path):
    return "/" + "/".join(PurePosixPath(path).parts[:-1])


def update_files(connection, source, files, previous, verify_content, search, dirty, names, progress=None):
    added = changed = skipped = metadata_only = 0
    vanished = 0
    unseen = set(previous)

    def counts():
        return dict(added=added, changed=changed, skipped=skipped, metadata_only=metadata_only,
                    vanished=vanished, parsed=added + changed, hashed=hashed)

    hashed = 0
    total = len(files)
    for processed, (path, signature) in enumerate(files.items()):
        if progress:
            progress("files", processed, total, detail=counts())
        folder_id = folder_of(path)
        stem = PurePosixPath(path).stem
        is_index = stem.casefold() == "index"
        key = (folder_id, None if is_index else stem)
        unseen.discard(key)
        old = previous.get(key)
        if old and old[:2] == signature and not verify_content:
            skipped += 1
            continue
        try:
            raw = (source / path).read_bytes()
        except (FileNotFoundError, NotADirectoryError, IsADirectoryError):
            # Keep an existing page until the next scan. A new page has no
            # previously committed body and must not become a link target.
            vanished += 1
            if not old and not is_index:
                names.pop(stem.casefold())
            continue
        hashed += 1
        digest = hashlib.sha256(BODY_VERSION + raw).hexdigest()
        if old and old[2] == digest:
            if old[:2] == signature:
                continue
            metadata_only += 1
            if is_index:
                connection.execute("UPDATE folders SET mtime_ns=?, size=? WHERE id=?", (*signature, folder_id))
            else:
                connection.execute("UPDATE nodes SET mtime_ns=?, size=? WHERE id=?", (*signature, stem))
            continue
        try:
            attributes, body, links = parse_markdown(raw)
        except (ValueError, yaml.YAMLError) as exc:
            raise ValueError(f"{path}: {exc}") from exc
        default_title = (PurePosixPath(folder_id).name or source.name) if is_index else stem
        title = str(json.loads(attributes).get("title") or default_title)
        if is_index:
            connection.execute(
                "UPDATE folders SET title=?, frontmatter=?, body_md=?, mtime_ns=?, size=?, digest=? WHERE id=?",
                (title, attributes, body, *signature, digest, folder_id),
            )
            search.upsert(folder_id, "folder", title, fts_tags(attributes), body)
        else:
            connection.execute(
                "INSERT OR REPLACE INTO nodes VALUES (?, 'entity', ?, ?, ?, ?, ?, ?, ?, ?)",
                (stem, title, folder_id, *signature, digest, attributes, body, json.dumps(links, ensure_ascii=False)),
            )
            dirty.add(stem)
            search.upsert(stem, "page", title, fts_tags(attributes), body)
        added += old is None
        changed += old is not None
    if progress:
        progress("files", total, total, detail=counts())
        progress("cleanup_files", 0, len(unseen))
    for count, (folder_id, stem) in enumerate(sorted(unseen, key=lambda item: (item[0], item[1] or "")), 1):
        if stem is None:
            folder_title = PurePosixPath(folder_id).name or source.name
            connection.execute(
                "UPDATE folders SET title=?, frontmatter=NULL, body_md=NULL, mtime_ns=NULL, size=NULL, digest=NULL WHERE id=?",
                (folder_title, folder_id),
            )
            search.upsert(folder_id, "folder", folder_title, "", "")
        else:
            # A move keeps its page id. Preserve the replacement's search row.
            if connection.execute("DELETE FROM nodes WHERE id=? AND folder_id=?", (stem, folder_id)).rowcount:
                search.delete(stem, "page")
                dirty.add(stem)
        if progress:
            progress("cleanup_files", count, len(unseen))
    return {**counts(), "deleted": len(unseen)}


def update_graph(db, names, folders, dirty, changed_keys, progress):
    # Keep even unresolved names: a new page can turn a previously ignored
    # href (e.g. a dotted filename) into a valid link.
    migrating = not db.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='link_refs'"
    ).fetchone()
    if migrating:
        if progress:
            progress("index_references")
        db.execute("CREATE TABLE link_refs(key TEXT, source TEXT, PRIMARY KEY(key,source)) WITHOUT ROWID")
        db.execute("CREATE INDEX refs_source ON link_refs(source)")
        dirty.update(names.values())
    else:
        for key in changed_keys:
            dirty.update(row[0] for row in db.execute("SELECT source FROM link_refs WHERE key=?", (key,)))

    if progress:
        progress("graph", 0, len(dirty))
    touched = set()
    for count, page in enumerate(sorted(dirty), 1):
        old = set(db.execute("SELECT target,type FROM edges WHERE source=?", (page,)))
        db.execute("DELETE FROM link_refs WHERE source=?", (page,))
        row = db.execute("SELECT frontmatter,raw_links FROM nodes WHERE id=? AND type='entity'", (page,)).fetchone()
        edges = set()
        if row:
            links = json.loads(row[1])
            keys = {name.casefold() for href in links if (name := link_name(href))}
            db.executemany("INSERT INTO link_refs VALUES (?,?)", ((key, page) for key in keys))
            for href in links:
                target = resolve_link(href, names, folders)
                if target and target != page:
                    edges.add((target, "link"))
                    if target.casefold() not in names:
                        db.execute("INSERT OR IGNORE INTO nodes(id,type,title) VALUES (?,'virtual',?)", (target, target))
            tags = json.loads(row[0]).get("tags", [])
            if isinstance(tags, str):
                tags = [tags]
            if isinstance(tags, list):
                for tag in tags:
                    if isinstance(tag, str) and tag.strip("# "):
                        label = tag.strip("# ")
                        target = "tags/" + label.replace(" ", "-")
                        edges.add((target, "tag"))
                        db.execute("INSERT OR IGNORE INTO nodes(id,type,title) VALUES (?,'tag',?)", (target, label))
        touched.update(target for target, kind in old - edges)
        db.executemany("DELETE FROM edges WHERE source=? AND target=? AND type=?",
                       ((page, *edge) for edge in old - edges))
        db.executemany("INSERT INTO edges VALUES (?,?,?)", ((page, *edge) for edge in edges - old))
        if progress:
            progress("graph", count, len(dirty))
    db.executemany("DELETE FROM nodes WHERE id=? AND folder_id IS NULL "
                   "AND NOT EXISTS (SELECT 1 FROM edges WHERE target=?)", ((key, key) for key in touched))
    return migrating


def build_snapshot(source, directory, *, verify_content=False, progress=None, check_cancel=None):
    source, directory = Path(source).resolve(), Path(directory).resolve()
    if not source.is_dir() or directory.is_relative_to(source):
        raise ValueError("Use an existing Markdown directory and a separate SQLite directory")
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / (source.name + ".sqlite")
    with closing(sqlite3.connect(target, timeout=5)) as connection, connection:
        connection.execute("PRAGMA foreign_keys=ON")
        connection.execute("BEGIN IMMEDIATE")
        connection.execute("PRAGMA defer_foreign_keys=ON")
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        if version == 1:
            tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if tables != {"files", "nodes", "edges", "page_links", "snapshot_metadata"}:
                raise ValueError("Unrecognized version 1 knowledge database")
            for table in ("edges", "page_links", "files", "nodes", "snapshot_metadata"):
                connection.execute(f"DROP TABLE {table}")
        if version == 2:
            tables = {name for name, in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if tables != {"nodes", "edges"}:
                raise ValueError("Unrecognized version 2 knowledge database")
            connection.execute("DROP TABLE edges")
            connection.execute("DROP TABLE nodes")
        if version in (0, 1, 2):
            if connection.execute("SELECT 1 FROM sqlite_master LIMIT 1").fetchone():
                raise ValueError("Output database is not a knowledge snapshot")
            for statement in SCHEMA.split(";"):
                if statement.strip():
                    connection.execute(statement)
            connection.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")
        elif version != SCHEMA_VERSION:
            raise ValueError("Unsupported knowledge database schema")
        if progress:
            progress("prepare_search")
        search = SearchIndex(connection)
        if progress:
            progress("scan")
        files, directory_ids = scan(source, check_cancel)
        if progress:
            progress("prepare", 0, len(files))
        old_dirs = {row[0] for row in connection.execute("SELECT id FROM folders")}
        for folder_id in sorted(directory_ids - old_dirs):
            folder = PurePosixPath(folder_id)
            parent = str(folder.parent) if folder_id != "/" else None
            title = folder.name or source.name
            connection.execute("INSERT INTO folders(id,parent_id,title) VALUES(?,?,?)",
                               (folder_id, parent, title))
            search.upsert(folder_id, "folder", title, "", "")
        names, seen = {}, {}
        folders = {PurePosixPath(id_).name.casefold() for id_ in directory_ids}
        for path in files:
            if check_cancel:
                check_cancel()
            file = PurePosixPath(path)
            key = file.stem.casefold()
            identity = (folder_of(path), key) if key == "index" else key
            if identity in seen:
                raise ValueError(f"Duplicate page name: {seen[identity]} and {path}")
            seen[identity] = path
            if key != "index":
                names[key] = file.stem
        previous = {
            (folder_id, stem): (mtime, size, digest)
            for folder_id, stem, mtime, size, digest in connection.execute(
                "SELECT folder_id,id,mtime_ns,size,digest FROM nodes WHERE type='entity' "
                "UNION ALL SELECT id,NULL,mtime_ns,size,digest FROM folders WHERE digest IS NOT NULL"
            )
        }
        dirty = set()
        stats = update_files(connection, source, files, previous, verify_content, search, dirty, names, progress)
        old_names = {stem.casefold(): stem for _, stem in previous if stem is not None}
        changed_keys = {key for key in old_names.keys() | names.keys() if old_names.get(key) != names.get(key)}
        changed_keys.update(folders ^ {PurePosixPath(path).name.casefold() for path in old_dirs})
        removed_dirs = old_dirs - directory_ids
        if progress:
            progress("cleanup_dirs", 0, len(removed_dirs))
        for count, folder_id in enumerate(sorted(removed_dirs, reverse=True), 1):
            connection.execute("DELETE FROM folders WHERE id=?", (folder_id,))
            search.delete(folder_id, "folder")
            if progress:
                progress("cleanup_dirs", count, len(removed_dirs))
        content_changed = (version != SCHEMA_VERSION or search.created or directory_ids != old_dirs
                           or any(stats[key] for key in ("added", "changed", "deleted", "metadata_only")))
        migrated = update_graph(connection, names, folders, dirty, changed_keys, progress)
        content_changed |= migrated
        stats["graph_pages"] = len(dirty)
        stats["nodes"] = connection.execute("SELECT count(*) FROM nodes").fetchone()[0]
        stats["edges"] = connection.execute("SELECT count(*) FROM edges").fetchone()[0]
        # The next build picks up writes after a page was read.
        if progress:
            progress("commit", detail=stats)
        return {**stats, "snapshot": target.name, "published": content_changed}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--verify-content", action="store_true", help="Hash all files even if timestamps and sizes match")
    args = parser.parse_args()
    print(json.dumps(build_snapshot(args.source, args.output, verify_content=args.verify_content)))


if __name__ == "__main__":
    main()
