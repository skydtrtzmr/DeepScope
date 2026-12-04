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


def fts_upsert(connection, id_, kind, title, tags, body):
    connection.execute("DELETE FROM search_fts WHERE id=? AND kind=?", (id_, kind))
    connection.execute(
        "INSERT INTO search_fts(title, tags, body, id, kind) VALUES (?,?,?,?,?)",
        (fts_tokenize(title), fts_tokenize(tags), fts_tokenize(body), id_, kind),
    )


def fts_delete(connection, id_, kind):
    connection.execute("DELETE FROM search_fts WHERE id=? AND kind=?", (id_, kind))


def ensure_search_fts(connection):
    """Create the FTS index on fresh databases and backfill legacy snapshots."""
    if connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name='search_fts'"
    ).fetchone():
        return False
    connection.execute(FTS_SCHEMA)
    for row in connection.execute("SELECT id,title,frontmatter,body_md FROM folders"):
        fts_upsert(connection, row[0], "folder", row[1], fts_tags(row[2]), row[3] or "")
    for row in connection.execute("SELECT id,title,frontmatter,body_md FROM nodes WHERE type='entity'"):
        fts_upsert(connection, row[0], "page", row[1], fts_tags(row[2]), row[3] or "")
    return True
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


def resolve_link(href, names, folders):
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
            stat = path.stat()
            files[relative] = (stat.st_mtime_ns, stat.st_size)
    return files, folders


def folder_of(path):
    return "/" + "/".join(PurePosixPath(path).parts[:-1])


def update_files(connection, source, files, previous, verify_content, progress=None):
    added = changed = 0
    unseen = set(previous)
    total = len(files)
    for processed, (path, signature) in enumerate(files.items()):
        if progress:
            progress("files", processed, total)
        folder_id = folder_of(path)
        stem = PurePosixPath(path).stem
        is_index = stem.casefold() == "index"
        key = (folder_id, None if is_index else stem)
        unseen.discard(key)
        old = previous.get(key)
        if old and old[:2] == signature and not verify_content:
            continue
        raw = (source / path).read_bytes()
        digest = hashlib.sha256(BODY_VERSION + raw).hexdigest()
        if old and old[2] == digest:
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
            fts_upsert(connection, folder_id, "folder", title, fts_tags(attributes), body)
        else:
            connection.execute(
                "INSERT OR REPLACE INTO nodes VALUES (?, 'entity', ?, ?, ?, ?, ?, ?, ?, ?)",
                (stem, title, folder_id, *signature, digest, attributes, body, json.dumps(links, ensure_ascii=False)),
            )
            fts_upsert(connection, stem, "page", title, fts_tags(attributes), body)
        added += old is None
        changed += old is not None
    if progress:
        progress("files", total, total)
    for folder_id, stem in unseen:
        if stem is None:
            folder_title = PurePosixPath(folder_id).name or source.name
            connection.execute(
                "UPDATE folders SET title=?, frontmatter=NULL, body_md=NULL, mtime_ns=NULL, size=NULL, digest=NULL WHERE id=?",
                (folder_title, folder_id),
            )
            fts_upsert(connection, folder_id, "folder", folder_title, "", "")
        else:
            connection.execute("DELETE FROM nodes WHERE id=? AND folder_id=?", (stem, folder_id))
            fts_delete(connection, stem, "page")
    return {"added": added, "changed": changed, "deleted": len(unseen)}


def update_graph(connection, names, folders, check_cancel=None):
    connection.execute("DELETE FROM edges")
    connection.execute("DELETE FROM nodes WHERE folder_id IS NULL")
    edges, extra = set(), {}
    for page, metadata, links in connection.execute(
        "SELECT id, frontmatter, raw_links FROM nodes WHERE type='entity'"
    ):
        if check_cancel:
            check_cancel()
        for href in json.loads(links):
            target = resolve_link(href, names, folders)
            if target and target != page:
                edges.add((page, target, "link"))
                if target.casefold() not in names:
                    extra[target] = ("virtual", target)
        tags = json.loads(metadata).get("tags", [])
        if isinstance(tags, str):
            tags = [tags]
        if isinstance(tags, list):
            for tag in tags:
                if isinstance(tag, str) and tag.strip("# "):
                    label = tag.strip("# ")
                    target = "tags/" + label.replace(" ", "-")
                    edges.add((page, target, "tag"))
                    extra[target] = ("tag", label)
    connection.executemany("INSERT INTO nodes(id,type,title) VALUES(?,?,?)",
                           ((key, *value) for key, value in extra.items()))
    connection.executemany("INSERT INTO edges VALUES (?,?,?)", sorted(edges))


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
        ensure_search_fts(connection)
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
            fts_upsert(connection, folder_id, "folder", title, "", "")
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
        stats = update_files(connection, source, files, previous, verify_content, progress)
        removed_dirs = old_dirs - directory_ids
        connection.executemany("DELETE FROM folders WHERE id=?", [(id_,) for id_ in removed_dirs])
        connection.executemany(
            "DELETE FROM search_fts WHERE id=? AND kind='folder'", [(id_,) for id_ in removed_dirs]
        )
        content_changed = version != SCHEMA_VERSION or directory_ids != old_dirs or any(stats.values())
        if content_changed:
            if progress:
                progress("graph")
            update_graph(connection, names, folders, check_cancel)
        stats["nodes"] = connection.execute("SELECT count(*) FROM nodes").fetchone()[0]
        stats["edges"] = connection.execute("SELECT count(*) FROM edges").fetchone()[0]
        if progress:
            progress("verify_source")
        if (files, directory_ids) != scan(source, check_cancel):
            raise ValueError("Markdown files changed during the build; retry after the write batch finishes")
        if progress:
            progress("commit")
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
