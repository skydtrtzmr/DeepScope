"""Folder-level dimension configuration stored in master/detail tables (config.db).

Contract mirrors the quartz go server: the request/response shapes of
`PUT /api/domain/{domain}` and `GET/PUT /api/domain/{domain}/_folder/{folder}`
stay identical, but the persistence layer swaps "patch quartz.config.yaml"
for writing these tables:

- KB_FOLDER_CONFIG        one row = one folder subject's config record
                          (FOLDER '' = the domain-level default subject);
                          carries the sort section and domain parameters
                          (FOLDER_DEPTH / MIN_GROUP_SIZE on the default row).
- KB_FOLDER_CONFIG_FIELD  one row = one field on a subject's chain
                          (SECTION 'aggregation' | 'properties', ROW_NO = order).
"""

import sqlite3
import uuid

from fastapi import HTTPException

from .storage import reader, require_domain

SECTIONS = ("aggregation", "properties")

def initialize(c):
    c.execute("""CREATE TABLE IF NOT EXISTS KB_FOLDER_CONFIG (
        ID TEXT PRIMARY KEY, DOMAIN TEXT NOT NULL, FOLDER TEXT NOT NULL DEFAULT '',
        FOLDER_DEPTH INTEGER, MIN_GROUP_SIZE INTEGER,
        SORT_FIELD TEXT, SORT_ORDER TEXT, ENABLED INTEGER NOT NULL DEFAULT 1,
        UNIQUE (DOMAIN, FOLDER))""")
    c.execute("""CREATE TABLE IF NOT EXISTS KB_FOLDER_CONFIG_FIELD (
        PARENT_ID TEXT NOT NULL, SECTION TEXT NOT NULL, FIELD TEXT NOT NULL, ROW_NO INTEGER NOT NULL,
        UNIQUE (PARENT_ID, SECTION, FIELD))""")
# ---- folder path helpers ----

def _normalize(folder):
    """'员工' 与 '/员工' 统一为相对路径形式；嵌套直拼（任务/年度）。"""
    return (folder or "").strip().strip("/")


def _ancestor_chain(folder):
    """最具体到最浅的祖先目录（不含 default）。"""
    parts = [p for p in _normalize(folder).split("/") if p]
    return ["/".join(parts[:i]) for i in range(len(parts), 0, -1)]


# ---- persistence helpers ----

def _ensure_row(c, domain, folder):
    row = c.execute("SELECT ID FROM KB_FOLDER_CONFIG WHERE DOMAIN=? AND FOLDER=?",
                    (domain, folder)).fetchone()
    if row is not None:
        return row["ID"]
    row_id = uuid.uuid4().hex
    c.execute("INSERT INTO KB_FOLDER_CONFIG (ID, DOMAIN, FOLDER) VALUES (?, ?, ?)",
              (row_id, domain, folder))
    return row_id


def _set_domain_params(c, domain, folder_depth, min_group_size):
    row_id = _ensure_row(c, domain, "")
    c.execute("UPDATE KB_FOLDER_CONFIG SET FOLDER_DEPTH=?, MIN_GROUP_SIZE=? WHERE ID=?",
              (folder_depth, min_group_size, row_id))


def _set_section(c, domain, folder, section, fields):
    row_id = _ensure_row(c, domain, folder)
    c.execute("DELETE FROM KB_FOLDER_CONFIG_FIELD WHERE PARENT_ID=? AND SECTION=?", (row_id, section))
    for row_no, field in enumerate(fields):
        c.execute("INSERT INTO KB_FOLDER_CONFIG_FIELD (PARENT_ID, SECTION, FIELD, ROW_NO) VALUES (?, ?, ?, ?)",
                  (row_id, section, field, row_no))
    _prune(c, domain, folder)


def _set_sort(c, domain, folder, field, order):
    row_id = _ensure_row(c, domain, folder)
    c.execute("UPDATE KB_FOLDER_CONFIG SET SORT_FIELD=?, SORT_ORDER=? WHERE ID=?",
              (field, order, row_id))
    _prune(c, domain, folder)


def _prune(c, domain, folder):
    """A folder row with no chain and no sort is an unconfigured subject: drop it."""
    if not folder:
        return  # default 行还承载域级参数，保留
    row = c.execute("SELECT ID, SORT_FIELD FROM KB_FOLDER_CONFIG WHERE DOMAIN=? AND FOLDER=?",
                    (domain, folder)).fetchone()
    if row is None:
        return
    used = c.execute("SELECT 1 FROM KB_FOLDER_CONFIG_FIELD WHERE PARENT_ID=? LIMIT 1",
                     (row["ID"],)).fetchone()
    if used is None and not row["SORT_FIELD"]:
        c.execute("DELETE FROM KB_FOLDER_CONFIG WHERE ID=?", (row["ID"],))


# ---- reads / resolution ----

def _load(c, domain):
    """{folder: {"aggregation": [...], "properties": [...], "sort": (field, order),
                 "folder_depth": n, "min_group_size": n}}"""
    records = {}
    for row in c.execute("SELECT * FROM KB_FOLDER_CONFIG WHERE DOMAIN=?", (domain,)):
        records[row["FOLDER"]] = {
            "aggregation": [], "properties": [], "sort": (row["SORT_FIELD"], row["SORT_ORDER"]),
            "folder_depth": row["FOLDER_DEPTH"], "min_group_size": row["MIN_GROUP_SIZE"],
        }
    for row in c.execute(
            "SELECT f.SECTION, f.FIELD, f.ROW_NO, m.FOLDER FROM KB_FOLDER_CONFIG_FIELD f"
            " JOIN KB_FOLDER_CONFIG m ON m.ID=f.PARENT_ID WHERE m.DOMAIN=? ORDER BY f.ROW_NO", (domain,)):
        record = records.get(row["FOLDER"])
        if record is not None and row["SECTION"] in SECTIONS:
            record[row["SECTION"]].append(row["FIELD"])
    return records


def _resolve_section(records, folder, section):
    """(source, fields)：最具体到 default 第一个配置了该段的目录。"""
    for candidate in _ancestor_chain(folder) + [""]:
        record = records.get(candidate)
        if record and record[section]:
            return ("default" if candidate == "" else candidate), record[section]
    return None, []


def _resolve_sort(records, folder):
    for candidate in _ancestor_chain(folder) + [""]:
        record = records.get(candidate)
        if record and record["sort"][0]:
            source = "default" if candidate == "" else candidate
            return {"configured_source": source, "field": record["sort"][0],
                    "order": record["sort"][1] or "asc"}
    return {"configured_source": "default", "field": "title", "order": "asc"}


def effective_chain(c, domain, folder):
    """聚合字段链（最具体覆盖 → default）；供聚合计算与图谱分组复用。"""
    return _resolve_section(_load(c, domain), _normalize(folder), "aggregation")[1]


def domain_view(c, domain):
    records = _load(c, domain)
    default = records.get("", {})
    folders = {}
    for folder, record in records.items():
        if folder and record["aggregation"]:
            folders[folder] = record["aggregation"]
    row = c.execute("SELECT title FROM knowledge_domain_settings WHERE domain=?", (domain,)).fetchone()
    title = row[0] if row else domain
    return {
        "domain": domain,
        "domain_name": domain,
        "display_name": title,
        "page_title": title,
        "aggregation": {
            "folder_depth": default.get("folder_depth") or 1,
            "min_group_size": default.get("min_group_size") or 1,
            "default": default.get("aggregation") or [],
            "folders": folders,
        },
    }


def folder_view(c, domain, folder, display=None):
    folder = display if display is not None else _normalize(folder)
    records = _load(c, domain)
    own = _normalize(folder)
    view = {"domain": domain, "folder": folder}

    for section in SECTIONS:
        record = records.get(own)
        configured = bool(record and record[section])
        # 继承来源：不含自身的祖先链 + default
        source, fields = _resolve_section(
            {key: value for key, value in records.items() if key != own} if configured else records,
            own, section)
        if source is None:
            source, fields = "default", []
        view[section] = {
            "configured": configured,
            "fields": record[section] if configured else None,
            "inherit_from": source,
            "inherit_fields": fields,
        }

    sort = _resolve_sort(records, own)
    own_sort = records.get(own, {}).get("sort")
    view["sort"] = {
        "configured": bool(own_sort and own_sort[0]),
        "field": own_sort[0] if own_sort and own_sort[0] else None,
        "order": own_sort[1] if own_sort and own_sort[0] else None,
        "effective": sort["field"],
        "effective_order": sort["order"],
        "from": sort["configured_source"],
    }
    return view


# ---- request validation ----

def _validate_fields(fields):
    if not isinstance(fields, list) or any(not isinstance(f, str) or not f.strip() for f in fields):
        raise HTTPException(422, "字段链须为非空字符串数组")
    if len(set(fields)) != len(fields):
        raise HTTPException(422, "字段链不能有重复字段")
    return [f.strip() for f in fields]


def _require_folder(domain, folder):
    if not folder:
        return
    try:
        with reader(domain) as db:
            exists = db.execute("SELECT 1 FROM folders WHERE id=?", ("/" + folder,)).fetchone() is not None
    except HTTPException as exc:
        raise HTTPException(422, f"目录无法校验（{exc.detail}）：{folder}") from exc
    if not exists:
        raise HTTPException(422, f"目录不存在：{folder}")


# ---- endpoint handlers (registered in app.py) ----

def domain_get(c, domain):
    require_domain(c, domain)
    return domain_view(c, domain)


def domain_put(c, domain, body):
    require_domain(c, domain)
    warnings = []
    if "page_title" in body:
        title = body["page_title"]
        if not isinstance(title, str) or not 1 <= len(title.strip()) <= 120:
            raise HTTPException(422, "业务域名称应为 1 到 120 个字符")
        c.execute("INSERT INTO knowledge_domain_settings VALUES (?,?) ON CONFLICT(domain) DO UPDATE SET title=excluded.title", (domain, title.strip()))
    for key in body:
        if key not in ("page_title", "aggregation"):
            warnings.append(f"非白名单键已忽略：{key}")
    aggregation = body.get("aggregation")
    if aggregation is not None:
        if not isinstance(aggregation, dict):
            raise HTTPException(422, "aggregation 须为对象")
        for key in aggregation:
            if key not in ("folder_depth", "default", "folders", "min_group_size"):
                warnings.append(f"aggregation.{key} 已忽略")
        if "folder_depth" in aggregation:
            depth = aggregation["folder_depth"]
            if not isinstance(depth, int) or isinstance(depth, bool) or depth < 1:
                raise HTTPException(422, "folder_depth 须为 >=1 的整数")
            _ensure_row(c, domain, "")
            c.execute("UPDATE KB_FOLDER_CONFIG SET FOLDER_DEPTH=? WHERE DOMAIN=? AND FOLDER=''",
                      (depth, domain))
        if "min_group_size" in aggregation:
            size = aggregation["min_group_size"]
            if not isinstance(size, int) or isinstance(size, bool) or size < 1:
                raise HTTPException(422, "min_group_size 须为 >=1 的整数")
            _ensure_row(c, domain, "")
            c.execute("UPDATE KB_FOLDER_CONFIG SET MIN_GROUP_SIZE=? WHERE DOMAIN=? AND FOLDER=''",
                      (size, domain))
        if "default" in aggregation:
            _set_section(c, domain, "", "aggregation", _validate_fields(aggregation["default"]))
        folders = aggregation.get("folders")
        if folders is not None:
            if not isinstance(folders, dict):
                raise HTTPException(422, "aggregation.folders 须为对象")
            for name, fields in folders.items():
                folder = _normalize(name)
                _require_folder(domain, folder)
                _set_section(c, domain, folder, "aggregation", _validate_fields(fields))
    return {"status": "Saved", "domain_info": domain_view(c, domain), "warnings": warnings}


def folder_get(c, domain, folder):
    require_domain(c, domain)
    return folder_view(c, domain, folder)


def folder_put(c, domain, folder, body):
    require_domain(c, domain)
    display = folder
    folder = _normalize(folder)
    _require_folder(domain, folder)
    for section in SECTIONS:
        if section not in body:
            continue  # 区块未出现 = 不动
        block = body[section]
        if not isinstance(block, dict) or "fields" not in block:
            raise HTTPException(400, f"{section} 区块缺少 fields")
        _set_section(c, domain, folder, section, _validate_fields(block["fields"]))
    if "sort" in body:
        sort = body["sort"]
        if sort is None:
            _set_sort(c, domain, folder, None, None)
        elif isinstance(sort, dict) and sort.get("field"):
            order = sort.get("order", "asc")
            if order not in ("asc", "desc"):
                raise HTTPException(422, "sort.order 只能为 asc 或 desc")
            _set_sort(c, domain, folder, str(sort["field"]).strip(), order)
        else:
            raise HTTPException(400, "sort 需要 field 字段")
    return folder_view(c, domain, folder, display=display)
