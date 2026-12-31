"""Published Markdown knowledge pages, graphs and settings."""

import json
import logging
import sqlite3
from contextlib import closing, contextmanager
import re
from threading import Lock
from typing import Literal

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel, ConfigDict, Field

from . import folders
from .config import load_settings
from .configuration import ensure_domain
from .storage import CONFIG_DB, connection, domains, published_snapshot, reader


router = APIRouter(prefix="/api/knowledge/domains", tags=["知识库快照"])
logger = logging.getLogger(__name__)
_NUMERIC = re.compile(r"(\d+)")


# ---- 混合搜索语法（移植自 quartz-fullstack search-pro/src/util/searchQuery.ts）----

MARK_START, MARK_END = "\x01", "\x02"
CJK_RUN = re.compile(r"[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]+")
CANDIDATE_LIMIT = 1000


def parse_search_query(search_term):
    """Split a raw search string into yaml/tag/text queries plus exclusions (AND 语义)."""
    parsed = {
        "yaml_queries": [], "tags": [], "text": "",
        "exclude_yaml_queries": [], "exclude_tags": [], "exclude_texts": [],
    }
    text_parts = []
    for token in (search_term or "").split():
        is_exclude = token.startswith("-") and len(token) > 1
        actual = token[1:] if is_exclude else token
        if actual.startswith("@"):
            yaml_term = actual[1:]
            colon = yaml_term.find(":")
            target = parsed["exclude_yaml_queries"] if is_exclude else parsed["yaml_queries"]
            if colon == -1:
                key = yaml_term.strip()
                if key:
                    target.append({"type": "key-only", "key": key})
            else:
                key = yaml_term[:colon].strip()
                value = yaml_term[colon + 1:].strip()
                if not key and value:
                    target.append({"type": "value-only", "value": value})
                elif key and not value:
                    target.append({"type": "key-only", "key": key})
                elif key and value:
                    target.append({"type": "key-value", "key": key, "value": value})
        elif actual.startswith("#"):
            tag = actual[1:].strip()
            if tag:
                (parsed["exclude_tags"] if is_exclude else parsed["tags"]).append(tag)
        else:
            (parsed["exclude_texts"] if is_exclude else text_parts).append(actual)
    parsed["text"] = " ".join(text_parts)
    return parsed


def match_yaml_field(frontmatter, yaml_search):
    """Fuzzy-match one field query against frontmatter (case-insensitive substring)."""
    if not isinstance(frontmatter, dict):
        return False
    for key, value in frontmatter.items():
        if key in ("title", "tags"):
            continue
        lower_key = key.lower()
        if yaml_search["type"] == "key-only":
            if yaml_search.get("key", "").lower() in lower_key:
                return True
        elif value is None:
            continue
        else:
            if yaml_search["type"] == "key-value" and yaml_search.get("key", "").lower() not in lower_key:
                continue
            value_str = " ".join(str(v) for v in value) if isinstance(value, list) else str(value)
            if yaml_search.get("value", "").lower() in value_str.lower():
                return True
    return False


def frontmatter_tags(frontmatter):
    if not isinstance(frontmatter, dict):
        return []
    tags = frontmatter.get("tags")
    if isinstance(tags, str):
        tags = [tags]
    if isinstance(tags, list):
        return [str(tag) for tag in tags if isinstance(tag, str)]
    return []


def search_terms(text):
    """CJK 连续段作为整词 + ASCII 词，用于 Python 侧高亮与排除匹配。"""
    terms = [run for run in CJK_RUN.findall(text or "")]
    terms.extend(word for word in CJK_RUN.sub(" ", text or "").split())
    return terms


def fts_match_expression(text):
    """把自由文本转成 FTS5 MATCH 表达式：中文段为短语查询（单字相邻匹配）。"""
    phrases = ['"' + " ".join(run) + '"' for run in CJK_RUN.findall(text or "")]
    phrases.extend('"' + word.replace('"', '""') + '"'
                   for word in CJK_RUN.sub(" ", text or "").split())
    return " ".join(phrases)


def highlight_marks(text, terms):
    """在原文中把命中词包上 \x01/\x02 标记，前端切片渲染 <mark>。"""
    if not text:
        return text
    lowered = text.lower()
    ranges = []
    for term in terms:
        needle = term.lower()
        if not needle:
            continue
        start = lowered.find(needle)
        while start != -1:
            end = start + len(needle)
            if all(end <= r[0] or start >= r[1] for r in ranges):
                ranges.append((start, end))
            start = lowered.find(needle, start + 1)
    if not ranges:
        return text
    ranges.sort()
    parts, position = [], 0
    for start, end in ranges:
        parts.extend((text[position:start], MARK_START, text[start:end], MARK_END))
        position = end
    parts.append(text[position:])
    return "".join(parts)


def make_excerpt(body, terms, width=110):
    """围绕首个命中的摘要窗口；无命中取正文开头（轻量去掉行首标题井号）。"""
    text = re.sub(r"^#{1,6}\s*", "", (body or "").strip(), flags=re.MULTILINE)
    if not text:
        return ""
    lowered = text.lower()
    position = -1
    for term in terms:
        needle = term.lower()
        if needle:
            found = lowered.find(needle)
            if found != -1 and (position == -1 or found < position):
                position = found
    if position == -1:
        return text[:width]
    start = max(0, position - 30)
    end = min(len(text), start + width)
    return ("…" if start > 0 else "") + text[start:end] + ("…" if end < len(text) else "")


def match_filters(meta, frontmatter, parsed):
    tags = frontmatter_tags(frontmatter)
    for tag in parsed["tags"]:
        if not any(tag.lower() in t.lower() for t in tags):
            return False
    for tag in parsed["exclude_tags"]:
        if any(tag.lower() in t.lower() for t in tags):
            return False
    if not all(match_yaml_field(frontmatter, query) for query in parsed["yaml_queries"]):
        return False
    if any(match_yaml_field(frontmatter, query) for query in parsed["exclude_yaml_queries"]):
        return False
    haystack = ((meta["title"] or "") + " " + (meta["body_md"] or "") + " " + " ".join(tags)).lower()
    return all(text.lower() not in haystack for text in parsed["exclude_texts"])


def fetch_rows(db, sql_template, ids):
    found = {}
    for i in range(0, len(ids), 400):
        chunk = ids[i:i + 400]
        sql = sql_template.format(placeholders=",".join("?" * len(chunk)))
        for row in db.execute(sql, chunk):
            found[row["id"]] = dict(row)
    return found


def natural_key(value):
    """Digit-aware sort key, matching the frontend's localeCompare({numeric: true})."""
    return [int(part) if part.isdigit() else part.casefold() for part in _NUMERIC.split(value or "")]


def frontmatter_fields(frontmatter):
    """Extract the display fields the folder listing needs (date, tags) from frontmatter JSON."""
    if not frontmatter:
        return {}
    try:
        data = json.loads(frontmatter)
    except ValueError:
        return {}
    if not isinstance(data, dict):
        return {}
    fields = {}
    tags = data.get("tags")
    if isinstance(tags, str):
        tags = [tags]
    if isinstance(tags, list):
        fields["tags"] = [tag for tag in tags if isinstance(tag, str)]
    date = data.get("date")
    dates = data.get("dates")
    if isinstance(dates, dict):
        date = date or dates.get("date") or dates.get("created") or dates.get("published") or dates.get("modified")
    if date:
        fields["date"] = str(date)
    return fields


# ---- 维度配置（knowledge.db，带 mtime 缓存）----

_dimension_cache = {"mtime": None, "entries": {}}
_dimension_lock = Lock()
_entity_cache = {}
_entity_lock = Lock()


def _normalize_scope(scope):
    return (scope or "").strip().strip("/")


@contextmanager
def config_reader():
    if not CONFIG_DB.is_file():
        yield None
        return
    with closing(sqlite3.connect(CONFIG_DB.as_uri() + "?mode=ro", uri=True)) as db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN")
        yield db


def dimension_settings(domain, folder):
    """目录主体的三段生效配置（聚合链 / 显示链 / 排序），主库 mtime 失效缓存。

    无配置时：聚合链为空、显示链 None（属性面板全显示）、排序回落 title asc。
    """
    folder = _normalize_scope(folder)
    try:
        mtime = CONFIG_DB.stat().st_mtime_ns
    except OSError:
        mtime = None
    with _dimension_lock:
        if _dimension_cache["mtime"] != mtime:
            _dimension_cache["mtime"] = mtime
            _dimension_cache["entries"] = {}
        record = _dimension_cache["entries"].get((domain, folder))
    if record is not None:
        return record
    record = {"aggregation": [], "properties": None,
              "sort": {"field": "title", "order": "asc"}, "min_group_size": 1}
    if mtime is not None:
        try:
            with config_reader() as c:
                if c is not None:
                    view = folders.subject_view(c, domain, folder)
                    params = c.execute("SELECT min_group_size FROM kb_domain_config WHERE domain=?", (domain,)).fetchone()
                    record = {
                        "aggregation": view["effective_aggregation_fields"],
                        "properties": view["effective_property_fields"] or None,
                        "sort": {"field": view["effective_sort_field"], "order": view["effective_sort_order"]},
                        "min_group_size": params[0] if params else 1,
                    }
        except sqlite3.Error as exc:
            logger.warning("Folder dimension config unavailable for %s/%s: %s", domain, folder, exc)
    with _dimension_lock:
        _dimension_cache["entries"][(domain, folder)] = record
    return record


def entity_index(domain):
    """域内全部实体页（frontmatter 已解析），发布新快照后刷新缓存。"""
    _, generation = published_snapshot(domain)
    with _entity_lock:
        cached = _entity_cache.get(domain)
        if cached and cached[0] == generation:
            return cached[1]
    with reader(domain) as db:
        pages = []
        for row in db.execute("SELECT id,title,folder_id,frontmatter FROM nodes WHERE type='entity'"):
            try:
                frontmatter = json.loads(row["frontmatter"] or "{}")
            except ValueError:
                frontmatter = {}
            if not isinstance(frontmatter, dict):
                frontmatter = {}
            pages.append({"id": row["id"], "title": row["title"],
                          "folder_id": row["folder_id"] or "/", "frontmatter": frontmatter})
    with _entity_lock:
        _entity_cache[domain] = (generation, pages)
    return pages


def _in_scope(page, scope_key):
    folder = page["folder_id"] or "/"
    if not scope_key:
        return True
    prefix = "/" + scope_key
    return folder == prefix or folder.startswith(prefix + "/")


def _page_date(page):
    front = page["frontmatter"]
    date = front.get("date")
    if not date and isinstance(front.get("dates"), dict):
        dates = front["dates"]
        date = dates.get("date") or dates.get("created") or dates.get("published") or dates.get("modified")
    return str(date) if date else None


UNCLASSIFIED = "未分类"


def present_values(raw):
    values = raw if isinstance(raw, list) else [raw]
    return [str(value) for value in values if value is not None and str(value).strip()]


def _match_value(raw, value):
    return value in (present_values(raw) or [UNCLASSIFIED])


def _apply_sort(all_pages, sort):
    """按生效排序字段重排（值缺失的页排在末尾，不参与升降序翻转）。"""
    field, order = sort.get("field") or "title", sort.get("order") or "asc"
    if field == "title":
        return sorted(all_pages, key=lambda row: natural_key(row["title"]), reverse=True) if order == "desc" else all_pages
    decorated = []
    for row in all_pages:
        try:
            front = json.loads(row["frontmatter"] or "{}")
        except ValueError:
            front = {}
        value = front.get(field) if isinstance(front, dict) else None
        decorated.append((row, value is not None, natural_key(str(value)) if value is not None else []))
    present = [item for item in decorated if item[1]]
    missing = [item for item in decorated if not item[1]]
    present.sort(key=lambda item: item[2], reverse=(order == "desc"))
    return [item[0] for item in present] + [item[0] for item in missing]


@router.get("")
def published_domains(include_names: bool = False):
    ids = domains()
    if not include_names:
        return ids

    names = {}
    with config_reader() as db:
        if db is not None:
            names.update({row["domain"]: row["title"] for row in db.execute("SELECT domain,title FROM kb_domain_config")})
    return [{"domain": domain, "title": names.get(domain) or domain} for domain in ids]


@router.get("/{domain}/directory")
def directory(domain: str):
    with reader(domain) as db:
        return {
            "folders": [dict(r) for r in db.execute("SELECT id,parent_id,title FROM folders ORDER BY id")],
            "pages": [dict(r) for r in db.execute(
                "SELECT id,folder_id,title FROM nodes WHERE type='entity' ORDER BY title,id")],
        }


def grouping_value(frontmatter, field):
    return next(iter(present_values(frontmatter.get(field))), UNCLASSIFIED)


def classification_filters(path):
    pairs = json.loads(path)
    if not isinstance(pairs, list) or not all(
        isinstance(pair, list) and len(pair) == 2 and all(isinstance(value, str) for value in pair)
        for pair in pairs
    ):
        raise ValueError("Invalid classification path")
    return pairs


def matches_classification(frontmatter, pairs, match_first_any=False):
    for i, (field, value) in enumerate(pairs):
        if i == 0 and match_first_any:
            if not _match_value(frontmatter.get(field), value):
                return False
        elif grouping_value(frontmatter, field) != value:
            return False
    return True


def direct_neighbor_ids(db, node_id):
    return {row[0] for row in db.execute(
        "SELECT target FROM edges WHERE type!='tag' AND source=? UNION "
        "SELECT source FROM edges WHERE type!='tag' AND target=?", (node_id, node_id),
    ) if row[0] != node_id}


@router.get("/{domain}/children")
def children(domain: str, folder: str = "/", order: str = "[]", branch: str = "[]", path: str = "", match_first_any: bool = False, offset: int = Query(0, ge=0), limit: int = Query(50, ge=1, le=200), include_folder_titles: bool = False, source_node: str = ""):
    """Direct children of a folder, shared by the directory tree and the folder listing.

    Folders are returned whole (usually few); pages are naturally sorted and paginated.
    ``kind`` is reserved so dynamic (dimension) folders can later reuse the same shape.
    """
    try:
        fields, values = json.loads(order), json.loads(branch)
        pairs = classification_filters(path) if path else []
        if (not isinstance(fields, list) or not isinstance(values, list)
                or not all(isinstance(v, str) for v in fields + values)
                or len(values) > len(fields)):
            raise ValueError
    except ValueError as exc:
        raise HTTPException(400, "无效的维度路径") from exc
    folder = folder or "/"
    with reader(domain) as db:
        if db.execute("SELECT 1 FROM folders WHERE id=?", (folder,)).fetchone() is None:
            raise HTTPException(404, "目录不存在")
        child_folders = sorted(
            db.execute("SELECT id,parent_id,title FROM folders WHERE parent_id=?", (folder,)).fetchall(),
            key=lambda r: (natural_key(r["title"]), r["id"]),
        )
        all_pages = db.execute(
            "SELECT id,title,folder_id,frontmatter FROM nodes WHERE type='entity' AND folder_id=?", (folder,)
        ).fetchall()
        if source_node:
            neighbors = direct_neighbor_ids(db, source_node)
            all_pages = [row for row in all_pages if row["id"] in neighbors]
        all_pages.sort(key=lambda r: (natural_key(r["title"]), r["id"]))
        all_pages = _apply_sort(all_pages, dimension_settings(domain, folder)["sort"])
        settings = dimension_settings(domain, folder)
        fields = list(dict.fromkeys(f for f in fields if f in settings["aggregation"]))
        if pairs:
            all_pages = [row for row in all_pages if matches_classification(
                json.loads(row["frontmatter"] or "{}"), pairs, match_first_any)]
            used = {field for field, _ in pairs}
            fields = [field for field in fields if field not in used]
        groups = []
        if fields:
            def field_value(row, field):
                return grouping_value(json.loads(row["frontmatter"] or "{}"), field)

            for field, value in zip(fields, values):
                all_pages = [row for row in all_pages if field_value(row, field) == value]
            if len(values) < len(fields):
                field = fields[len(values)]
                counts = {}
                for row in all_pages:
                    value = field_value(row, field)
                    counts[value] = counts.get(value, 0) + 1
                minimum = max(1, settings["min_group_size"])
                groups = [{"value": v, "count": counts[v]} for v in sorted(counts, key=lambda v: (v == UNCLASSIFIED, natural_key(v)))
                          if v == UNCLASSIFIED or counts[v] >= minimum]
                grouped = {group["value"] for group in groups}
                all_pages = [row for row in all_pages if field_value(row, field) not in grouped]
        total = len(all_pages)
        pages = []
        for row in all_pages[offset:offset + limit]:
            item = {"id": row["id"], "folder_id": row["folder_id"], "title": row["title"]}
            item.update(frontmatter_fields(row["frontmatter"]))
            pages.append(item)
        catalog = {}
        if include_folder_titles and folder == "/" and offset == 0:
            catalog["folder_titles"] = dict(db.execute("SELECT id,title FROM folders WHERE id != '/'"))
        return {
            **catalog,
            "folder": folder,
            "groups": groups,
            "folders": [{"id": r["id"], "parent_id": r["parent_id"], "title": r["title"], "kind": "static"} for r in child_folders if not values and not pairs and not source_node],
            "pages": pages,
            "page_total": total,
            "page_has_more": offset + limit < total,
            "sort": dimension_settings(domain, folder)["sort"],
        }


@router.get("/{domain}/resolve")
def resolve(domain: str, name: str):
    """Resolve a bare page name (filename stem) or folder path to a target, case-insensitively."""
    key = name.strip().casefold()
    if not key:
        raise HTTPException(404, "缺少名称")
    with reader(domain) as db:
        row = db.execute("SELECT id FROM nodes WHERE type='entity' AND lower(id)=?", (key,)).fetchone()
        if row:
            return {"kind": "page", "id": row["id"]}
        folder_row = db.execute("SELECT id FROM folders WHERE lower(id)=?", (key,)).fetchone()
        if folder_row:
            return {"kind": "folder", "id": folder_row["id"]}
        raise HTTPException(404, "未找到对应页面或目录")


@router.get("/{domain}/backlinks")
def snapshot_backlinks(domain: str, id: str):
    """Pages that link to the given page (incoming edges), for the right sidebar."""
    with reader(domain) as db:
        if db.execute("SELECT 1 FROM nodes WHERE id=?", (id,)).fetchone() is None:
            raise HTTPException(404, "页面不存在")
        rows = db.execute(
            "SELECT DISTINCT n.id, n.title, n.type FROM edges e JOIN nodes n ON n.id = e.source"
            " WHERE e.target = ? ORDER BY n.title",
            (id,),
        ).fetchall()
        return {"id": id, "sources": [{"id": r["id"], "title": r["title"], "type": r["type"]} for r in rows]}


@router.get("/{domain}/page")
def snapshot_page(domain: str, id: str, folder: bool = False):
    with reader(domain) as db:
        sql = ("SELECT id,title,body_md,frontmatter,'folder' AS type FROM folders WHERE id=?" if folder else
               "SELECT id,title,body_md,frontmatter,type,folder_id FROM nodes WHERE id=?")
        row = db.execute(sql, (id,)).fetchone()
        if row is None:
            raise HTTPException(404, "知识页不存在")
        result = {**dict(row), "frontmatter": json.loads(row["frontmatter"] or "{}")}
        # 属性面板显示链：实体页取其所在目录，目录页取目录主体自身
        settings = dimension_settings(domain, row["folder_id"] if row["type"] != "folder" else row["id"])
        result["display_fields"] = settings["properties"]
        return result


@router.get("/{domain}/dimensions")
def dimensions(domain: str, scope: str = ""):
    """按聚合链对 scope 子树内实体实时分组：每字段一组 [{value, count}]（minGroupSize 过滤）。"""
    scope_key = _normalize_scope(scope)
    settings = dimension_settings(domain, scope_key)
    fields = []
    if settings["aggregation"]:
        pages = [page for page in entity_index(domain) if _in_scope(page, scope_key)]
        minimum = settings["min_group_size"] or 1
        for field in settings["aggregation"]:
            counts = {}
            for page in pages:
                values = present_values(page["frontmatter"].get(field)) or [UNCLASSIFIED]
                for key in dict.fromkeys(values):
                    counts[key] = counts.get(key, 0) + 1
            entries = [{"value": value, "count": count} for value, count in counts.items()
                       if value == UNCLASSIFIED or count >= minimum]
            entries.sort(key=lambda item: (item["value"] == UNCLASSIFIED, -item["count"], natural_key(item["value"])))
            if entries:
                fields.append({"field": field, "values": entries})
    return {"scope": scope, "chain": settings["aggregation"], "min_group_size": settings["min_group_size"], "fields": fields}


@router.get("/{domain}/field-keys")
def field_keys(domain: str, folder: str = ""):
    """scope 子树内实体 frontmatter 键集合（排序），供配置页字段候选。"""
    scope_key = _normalize_scope(folder)
    keys = set()
    for page in entity_index(domain):
        if _in_scope(page, scope_key):
            keys.update(page["frontmatter"].keys())
    return {"fields": sorted(keys)}


def graph_dimension_groups(members, fields, value_of, minimum):
    """Choose a dimension for the entire sibling set, never filter individual buckets."""
    threshold = max(2, minimum or 1)
    if len(members) <= threshold:
        return None
    for field in fields:
        buckets = {}
        for member in members:
            buckets.setdefault(value_of(member, field), []).append(member)
        if len(buckets) > 1 and any(len(group) >= threshold for group in buckets.values()):
            return field, buckets
    return None


def classification_graph(domain, matched, filters, orders):
    by_folder = {}
    for page in matched:
        by_folder.setdefault(page["folder_id"], []).append(page)
    used = {field for field, _ in filters}
    nodes, represented = {}, {}
    for folder, pages in by_folder.items():
        settings = dimension_settings(domain, folder)
        allowed = settings["aggregation"]
        fields = [field for field in orders.get(_normalize_scope(folder), allowed)
                  if field in allowed and field not in used]
        selected = graph_dimension_groups(
            pages, fields, lambda page, field: grouping_value(page["frontmatter"], field),
            settings["min_group_size"],
        )
        if selected:
            field, buckets = selected
            for value, members in buckets.items():
                node_id = "classification:" + json.dumps((folder, field, value), ensure_ascii=False)
                nodes[node_id] = {"id": node_id, "title": value, "classification": {
                    "folder": folder, "field": field, "value": value, "count": len(members),
                }}
                for page in members:
                    represented[page["id"]] = node_id
        else:
            for page in pages:
                node_id = page["id"]
                node = {"id": node_id, "title": page["title"], "folder_id": folder}
                if fields and len(pages) > 1:
                    node["dimension_hint"] = {"field": fields[0], "value": grouping_value(page["frontmatter"], fields[0])}
                nodes[node_id] = node
                represented[node_id] = node_id
    # Reserve the limited canvas space for groups before individual documents.
    visible = sorted(nodes.values(), key=lambda node: "classification" not in node)[:100]
    visible.sort(key=lambda node: node.get("classification", {}).get("value") == UNCLASSIFIED)
    keep = {node["id"] for node in visible}
    represented = {source: node for source, node in represented.items() if node in keep}
    return visible, represented, len(visible) < len(nodes)


def scope_subgraph(domain, matched, filters, graph_orders):
    if graph_orders:
        try:
            orders = json.loads(graph_orders)
            if not isinstance(orders, dict) or not all(
                isinstance(order, list) and all(isinstance(key, str) for key in order)
                for order in orders.values()
            ):
                raise ValueError
        except ValueError as exc:
            raise HTTPException(400, "无效的图谱维度顺序") from exc
        nodes, represented, truncated = classification_graph(domain, matched, filters, orders)
    else:
        nodes = [{"id": page["id"], "title": page["title"], "folder_id": page["folder_id"]} for page in matched[:100]]
        represented = {node["id"]: node["id"] for node in nodes}
        truncated = len(nodes) < len(matched)
    ids = [source for source, visible in represented.items() if source == visible]
    edges = []
    if ids:
        with reader(domain) as db:
            placeholders = ",".join("?" for _ in ids)
            edges = [dict(row) for row in db.execute(
                f"SELECT source,target FROM edges WHERE type!='tag' AND source IN ({placeholders}) AND target IN ({placeholders})",
                (*ids, *ids),
            )]
    return {"nodes": nodes, "edges": edges, "truncated": truncated, "represented": len(represented)}


def domain_hidden_folders(domain):
    paths = load_settings().hidden_folders
    return list(dict.fromkeys([*paths.get("*", []), *paths.get(domain, [])]))


@router.get("/{domain}/global-graph")
def global_graph(domain: str):
    hidden = tuple(path + "/" for path in domain_hidden_folders(domain))
    with reader(domain) as db:
        titles = dict(db.execute("SELECT id,title FROM folders WHERE parent_id='/'"))
        sizes = {}
        root_files = []
        for entity, title, folder in db.execute("SELECT id,title,folder_id FROM nodes WHERE type='entity' ORDER BY id"):
            if hidden and folder and (folder + "/").startswith(hidden):
                continue
            subject = "/" + (folder or "").strip("/").split("/", 1)[0]
            if subject == "/":
                root_files.append({"id": entity, "title": title, "folder_id": "/"})
            else:
                sizes[subject] = sizes.get(subject, 0) + 1
        nodes = [{"id": "subject:" + key, "title": titles.get(key, key.strip("/")),
                  "classification": {"subject": True, "folder": key, "field": "主体", "value": key, "count": sizes[key]}}
                 for key in sorted(sizes, key=lambda key: (-sizes[key], key))]
        total = sum(sizes.values()) + len(root_files)
        visible = (nodes + root_files)[:100]
        return {"count": total, "subgraph": {"nodes": visible, "edges": [],
                "represented": sum(n.get("classification", {}).get("count", 1) for n in visible),
                "truncated": len(visible) < len(nodes) + len(root_files)}}


@router.get("/{domain}/folder-graph")
def folder_graph(domain: str, folder: str = "/", graph_orders: str = "{}", root_files_only: bool = False):
    scope = _normalize_scope(folder)
    folder_id = "/" + scope
    with reader(domain) as db:
        if db.execute("SELECT 1 FROM folders WHERE id=?", (folder_id,)).fetchone() is None:
            raise HTTPException(404, "目录不存在")
    matched = [page for page in entity_index(domain) if _in_scope(page, scope)]
    if root_files_only:
        matched = [page for page in matched if not _normalize_scope(page["folder_id"])]
    return {"count": len(matched), "subgraph": scope_subgraph(domain, matched, [], graph_orders)}


@router.get("/{domain}/dimension-value")
def dimension_value(domain: str, field: str = Query(...), value: str = Query(...), scope: str = "", path: str = "", match_first_any: bool = False, graph_orders: str = "", source_node: str = "", subtree: bool = False):
    """某个维度值下的实体集合：按目录分组的列表 + 两端均在集合内的关系子图（最多 100 个节点）。"""
    scope_key = _normalize_scope(scope)
    pages = [page for page in entity_index(domain) if _in_scope(page, scope_key)]
    with reader(domain) as db:
        folder_titles = dict(db.execute("SELECT id,title FROM folders"))
        source = None
        if source_node:
            neighbors = direct_neighbor_ids(db, source_node)
            pages = [page for page in pages if page["id"] in neighbors]
            row = db.execute("SELECT title FROM nodes WHERE id=?", (source_node,)).fetchone()
            source = {"id": source_node, "title": row["title"] if row else source_node}
    if path:
        try:
            filters = classification_filters(path)
            if not filters or filters[-1] != [field, value]:
                raise ValueError
        except ValueError as exc:
            raise HTTPException(400, "无效的分类路径") from exc
        folder_id = "/" + scope_key.strip("/")
        matched = [page for page in pages if (subtree or page["folder_id"] == folder_id) and
                   matches_classification(page["frontmatter"], filters, match_first_any)]
    elif scope_key and not field and not value:
        filters = []
        matched = pages if subtree else [page for page in pages if page["folder_id"] == "/" + scope_key]
    else:
        filters = [[field, value]]
        matched = [page for page in pages if _match_value(page["frontmatter"].get(field), value)]
    groups_map = {}
    for page in matched:
        groups_map.setdefault(page["folder_id"], []).append(
            {"id": page["id"], "title": page["title"], "date": _page_date(page)})
    groups = []
    for folder_id, items in groups_map.items():
        items.sort(key=lambda item: (natural_key(item["title"]), item["id"]))
        groups.append({"folder": folder_id, "title": folder_titles.get(folder_id, folder_id), "pages": items})
    groups.sort(key=lambda group: (natural_key(group["title"]), group["folder"]))
    return {
        "field": field, "value": value, "scope": scope, "count": len(matched),
        "groups": groups,
        **({"source_node": source} if source is not None else {}),
        "subgraph": scope_subgraph(domain, matched, filters, graph_orders),
    }


@router.get("/{domain}/search")
def search(domain: str, q: str = "", limit: int = Query(12, ge=1, le=100)):
    """混合语法全文搜索：自由文本（FTS5 短语查询 + bm25）+ #标签 + @yaml属性 + -排除，AND 语义。"""
    parsed = parse_search_query(q)
    terms = search_terms(parsed["text"])
    has_filters = bool(parsed["yaml_queries"] or parsed["tags"] or parsed["exclude_yaml_queries"]
                       or parsed["exclude_tags"] or parsed["exclude_texts"])
    if not terms and not has_filters:
        return {"results": [], "total": 0}
    with reader(domain) as db:
        if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='search_fts'").fetchone() is None:
            raise HTTPException(409, "快照缺少搜索索引，请先重建知识库")
        candidates = []
        if terms:
            expression = fts_match_expression(parsed["text"])
            try:
                candidates = [dict(row) for row in db.execute(
                    "SELECT id, kind, bm25(search_fts, 10.0, 3.0, 1.0) AS rank FROM search_fts"
                    " WHERE search_fts MATCH ? ORDER BY rank LIMIT ?",
                    (expression, CANDIDATE_LIMIT),
                ).fetchall()]
            except sqlite3.OperationalError:
                logger.warning("Invalid FTS expression for query %r", q)
                return {"results": [], "total": 0}
        else:
            candidates = [dict(row) for row in db.execute(
                "SELECT id, 'page' AS kind FROM nodes WHERE type='entity'"
                " UNION ALL SELECT id, 'folder' AS kind FROM folders").fetchall()]
        if not candidates:
            return {"results": [], "total": 0}
        pages = fetch_rows(db,
                           "SELECT id,title,folder_id,frontmatter,body_md FROM nodes"
                           " WHERE type='entity' AND id IN ({placeholders})",
                           [c["id"] for c in candidates if c["kind"] == "page"])
        folders = fetch_rows(db,
                             "SELECT id,title,parent_id AS folder_id,frontmatter,body_md FROM folders"
                             " WHERE id IN ({placeholders})",
                             [c["id"] for c in candidates if c["kind"] == "folder"])
        results = []
        for candidate in candidates:
            meta = pages.get(candidate["id"]) if candidate["kind"] == "page" else folders.get(candidate["id"])
            if meta is None:
                continue
            frontmatter = json.loads(meta["frontmatter"] or "{}")
            if not isinstance(frontmatter, dict):
                frontmatter = {}
            if not match_filters(meta, frontmatter, parsed):
                continue
            body = meta["body_md"] or ""
            if terms:
                excerpt = make_excerpt(body, terms)
                title_marked = highlight_marks(meta["title"] or "", terms)
            else:
                excerpt, title_marked = body.strip()[:100], meta["title"] or ""
            results.append({
                "kind": candidate["kind"],
                "id": candidate["id"],
                "title": meta["title"],
                "title_marked": title_marked,
                "excerpt": highlight_marks(excerpt, terms) if terms else excerpt,
                "folder_id": meta["folder_id"],
            })
        if not terms:
            results.sort(key=lambda item: (natural_key(item["title"]), item["id"]))
        return {"results": results[:limit], "total": len(results)}


class GraphPreferences(BaseModel):
    depth: int = Field(2, ge=0, le=3)
    neighbors: int = Field(99, ge=0, le=99)
    layers: int = Field(3, ge=1, le=6)
    breadth: int = Field(5, ge=1, le=20)
    batch: int = Field(5, ge=1, le=10)
    tracking: bool = True


@router.get("/{domain}/graph-settings")
def graph_settings(domain: str):
    with config_reader() as db:
        if db is not None:
            row = db.execute("SELECT graph_settings FROM kb_domain_config WHERE domain=?", (domain,)).fetchone()
            if row and row[0] is not None:
                return GraphPreferences(**json.loads(row[0]))
    return GraphPreferences()


@router.put("/{domain}/graph-settings")
def save_graph_settings(domain: str, settings: GraphPreferences):
    with reader(domain):
        pass
    with connection() as db:
        db.execute("""INSERT INTO kb_domain_config (domain, graph_settings) VALUES (?, ?)
            ON CONFLICT(domain) DO UPDATE SET graph_settings=excluded.graph_settings""",
                   (domain, settings.model_dump_json()))
    return settings


class DirectoryChange(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scope: str | None = None
    order: list[str] | None = None
    show_files: bool | None = None
    threshold: int | None = Field(None, ge=0)


def directory_options(db, domain):
    hidden_folders = domain_hidden_folders(domain)
    if db is None:
        return {"orders": {}, "show_files": True, "threshold": 10, "hidden_folders": hidden_folders}
    row = db.execute("SELECT show_files,related_expansion_threshold FROM kb_domain_config WHERE domain=?",
                     (domain,)).fetchone()
    orders = {
        folder: json.loads(order) for folder, order in db.execute(
            "SELECT folder,aggregation_order FROM kb_subject_config WHERE domain=? AND aggregation_order IS NOT NULL",
            (domain,))
    }
    return {
        "orders": orders,
        "show_files": bool(row[0]) if row else True,
        "threshold": row[1] if row else 10,
        "hidden_folders": hidden_folders,
    }


@router.get("/{domain}/directory-settings")
def directory_settings(domain: str):
    with config_reader() as db:
        return directory_options(db, domain)


@router.patch("/{domain}/directory-settings")
def update_directory_settings(domain: str, change: DirectoryChange):
    with reader(domain):
        pass
    with connection() as db:
        db.execute("BEGIN IMMEDIATE")
        ensure_domain(db, domain)
        db.execute("""UPDATE kb_domain_config SET show_files=coalesce(?,show_files),
            related_expansion_threshold=coalesce(?,related_expansion_threshold) WHERE domain=?""",
                   (change.show_files, change.threshold, domain))
        if change.scope is not None:
            folders.set_aggregation_order(db, domain, change.scope, change.order)
        return directory_options(db, domain)


class NeighborGroupQuery(BaseModel):
    id: str
    fields: list[str]
    orders: dict[str, list[str]] = Field(default_factory=dict)
    path: list[str | None] = Field(default_factory=list)
    limit: int = Field(5, ge=1, le=100)
    minimum: int = Field(1, ge=1)
    offset: int = Field(0, ge=0)
    hierarchy: Literal["compact", "full", "folder"] = "compact"
    member_ids: list[str] | None = None


@router.post("/{domain}/neighbor-groups")
def neighbor_groups(domain: str, request: NeighborGroupQuery):
    with reader(domain) as db:
        rows = db.execute("SELECT id,title,type,folder_id,frontmatter FROM nodes WHERE id != ? AND type != 'tag' AND id IN "
                          "(SELECT target FROM edges WHERE type!='tag' AND source=? UNION SELECT source FROM edges WHERE type!='tag' AND target=?) ORDER BY id",
                          (request.id, request.id, request.id)).fetchall()
        # Only group new peers loaded for this anchor, across all exploration batches.
        if request.member_ids is not None:
            included = set(request.member_ids)
            rows = [row for row in rows if row["id"] in included]
        buckets, loose, matching = {}, [], []
        branch = list(request.path)
        compact = request.hierarchy != "full"
        by_folder = request.hierarchy == "folder"
        fields = []
        minimum = request.minimum
        if request.path:
            scope = request.path[0]
            if not scope:
                raise HTTPException(400, "无效的主体路径")
            settings = dimension_settings(domain, scope)
            allowed = settings["aggregation"]
            fields = [f for f in request.orders.get(_normalize_scope(scope), allowed) if f in allowed]
            minimum = settings["min_group_size"] or 1
        titles = dict(db.execute("SELECT id,title FROM folders" if by_folder else
                                 "SELECT id,title FROM folders WHERE parent_id='/'"))
        for row in rows:
            folder = row["folder_id"] or "/"
            subject = folder if by_folder else "/" + folder.strip("/").split("/", 1)[0]
            if subject == "/":
                if not request.path:
                    loose.append(row)
                continue
            if request.path and subject != request.path[0]:
                continue
            if not branch:
                buckets.setdefault(subject, []).append(row)
                continue
            fm = json.loads(row["frontmatter"] or "{}")
            values = [subject, *(grouping_value(fm, field) for field in fields)]
            if len(branch) <= len(values) and all(
                expected is None or expected == actual for expected, actual in zip(branch, values)
            ):
                matching.append((row, values))
        hints = {}
        if branch:
            if compact:
                selected = graph_dimension_groups(
                    matching, range(len(branch), len(fields) + 1),
                    lambda item, index: item[1][index], minimum,
                )
                if selected:
                    index, partitions = selected
                    # Skipped dimensions can have different values. Null keeps their positions
                    # without restricting a later expansion to just one member's path.
                    branch.extend([None] * (index - len(branch)))
                    buckets = {value: [row for row, _ in items] for value, items in partitions.items()}
                else:
                    loose.extend(row for row, _ in matching)
                    if len(matching) > 1 and len(branch) <= len(fields):
                        hints = {row["id"]: {"field": fields[len(branch)-1], "value": values[len(branch)]}
                                 for row, values in matching}
            elif len(branch) > len(fields):
                loose.extend(row for row, _ in matching)
            else:
                for row, values in matching:
                    buckets.setdefault(values[len(branch)], []).append(row)
        groups = []
        for value, members in sorted(buckets.items(), key=lambda pair: (pair[0] == UNCLASSIFIED, pair[0])):
            if not branch and compact and len(members) == 1:
                loose.extend(members)
            elif compact or not branch or value == UNCLASSIFIED or len(members) >= minimum:
                subject = branch[0] if branch else value
                title = titles.get(subject, subject.strip("/") or "根目录")
                label = f"{title} / {fields[len(branch)-1]}：{value}" if branch else title
                dimension = fields[len(branch)-1] if branch else None
                groups.append({
                    "value": value,
                    "label": label,
                    "kind": "dimension-group" if dimension else "subject-group",
                    "subject": title,
                    "dimension": dimension,
                    "dimensionLabel": dimension,
                    "count": len(members),
                    "path": [*branch, value],
                    "classification_path": [[field, entry] for field, entry in zip(fields, [*branch[1:], value])
                                            if entry is not None] if dimension else [],
                })
            else:
                loose.extend(members)
        loose.sort(key=lambda row: row["id"])
        result = neighbor_records(db, request.id, loose[request.offset:request.offset + request.limit], request.offset + request.limit < len(loose), len(loose))
        for node in result["nodes"]:
            if node["id"] in hints:
                node["dimension_hint"] = hints[node["id"]]
        return {**result, "groups": groups}


@router.get("/{domain}/neighbors")
def snapshot_neighbors(domain: str, id: str, offset: int = Query(0, ge=0), limit: int = Query(12, ge=1, le=100)):
    with reader(domain) as db:
        neighbors = "SELECT target AS id FROM edges WHERE type!='tag' AND source=? UNION SELECT source FROM edges WHERE type!='tag' AND target=?"
        total = db.execute(f"SELECT count(*) FROM nodes n JOIN ({neighbors}) r ON n.id=r.id WHERE n.type!='tag' AND n.id!=?",
                           (id, id, id)).fetchone()[0]
        rows = db.execute(f"SELECT n.id,n.title,n.type,n.folder_id,n.frontmatter FROM nodes n JOIN ({neighbors}) r ON n.id=r.id "
                          "WHERE n.type!='tag' AND n.id!=? ORDER BY n.id LIMIT ? OFFSET ?", (id, id, id, limit + 1, offset)).fetchall()
        return neighbor_records(db, id, rows[:limit], len(rows) > limit, total)


def neighbor_records(db, id, rows, more, total):
    subjects = {row["id"]: row["title"] for row in db.execute(
        "SELECT id,title FROM folders WHERE parent_id='/'"
    )} if rows else {}
    nodes = []
    for row in rows:
        try:
            frontmatter = json.loads(row["frontmatter"] or "{}")
        except ValueError:
            frontmatter = {}
        if not isinstance(frontmatter, dict):
            frontmatter = {}
        folder_id = row["folder_id"]
        # A snapshot's first-level directories are its subject groups.
        subject_id = "/" + folder_id.strip("/").split("/", 1)[0] if folder_id else None
        subject = None
        if subject_id is not None:
            subject = {"id": subject_id, "title": subjects.get(subject_id, subject_id[1:] or "根目录")}
        nodes.append({"id": row["id"], "title": row["title"], "type": row["type"],
                      "folder_id": folder_id, "subject": subject, "frontmatter": frontmatter})
    ids = [n["id"] for n in nodes]
    placeholders = ",".join("?" for _ in ids)
    edges = db.execute(f"SELECT source,target,type FROM edges WHERE "
                       f"(source=? AND target IN ({placeholders})) OR (target=? AND source IN ({placeholders}))",
                       (id, *ids, id, *ids)).fetchall() if ids else []
    return {"nodes": nodes, "edges": [dict(r) for r in edges], "more": more, "total": total}
