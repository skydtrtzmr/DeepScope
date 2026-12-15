"""Resolve folder configuration and adapt the existing domain and folder APIs."""

import json

from fastapi import HTTPException

from .configuration import ensure_domain, ensure_subject, normalize_folder, set_title
from .storage import reader, require_domain

SECTIONS = ("aggregation", "properties")


def _ancestor_chain(folder):
    """From the current folder up to the root subject (empty path)."""
    parts = [p for p in normalize_folder(folder).split("/") if p]
    return ["/".join(parts[:i]) for i in range(len(parts), -1, -1)]


def _set_section(c, domain, folder, section, fields):
    row_id = ensure_subject(c, domain, folder)
    c.execute("DELETE FROM kb_dimension_config WHERE subject_id=? AND section=?", (row_id, section))
    c.executemany("INSERT INTO kb_dimension_config (subject_id,section,field,row_no) VALUES (?,?,?,?)",
                  ((row_id, section, field, row_no) for row_no, field in enumerate(fields)))
    _prune(c, domain, folder)


def _set_sort(c, domain, folder, field, order):
    row_id = ensure_subject(c, domain, folder)
    c.execute("UPDATE kb_subject_config SET sort_field=?, sort_order=? WHERE id=?", (field, order, row_id))
    _prune(c, domain, folder)


def set_aggregation_order(c, domain, folder, order):
    folder = normalize_folder(folder)
    if order is None:
        c.execute("UPDATE kb_subject_config SET aggregation_order=NULL WHERE domain=? AND folder=?", (domain, folder))
        _prune(c, domain, folder)
    else:
        row_id = ensure_subject(c, domain, folder)
        c.execute("UPDATE kb_subject_config SET aggregation_order=? WHERE id=?",
                  (json.dumps(order, ensure_ascii=False), row_id))


def _prune(c, domain, folder):
    c.execute("""DELETE FROM kb_subject_config WHERE domain=? AND folder=?
        AND coalesce(sort_field, '')='' AND aggregation_order IS NULL
        AND NOT EXISTS (SELECT 1 FROM kb_dimension_config WHERE subject_id=kb_subject_config.id)""",
              (domain, folder))


def load_subjects(c, domain):
    records = {
        row["folder"]: {
            "id": row["id"], "aggregation": [], "properties": [],
            "sort": (row["sort_field"], row["sort_order"]), "aggregation_order": row["aggregation_order"],
        }
        for row in c.execute("SELECT id,folder,sort_field,sort_order,aggregation_order FROM kb_subject_config WHERE domain=?", (domain,))
    }
    for row in c.execute(
            "SELECT f.section,f.field,m.folder FROM kb_dimension_config f"
            " JOIN kb_subject_config m ON m.id=f.subject_id WHERE m.domain=? ORDER BY f.row_no", (domain,)):
        records[row["folder"]][row["section"]].append(row["field"])
    return records


def resolve_section(records, folder, section, *, inherit_only=False):
    candidates = _ancestor_chain(folder)
    if inherit_only:
        candidates = candidates[1:]
    for candidate in candidates:
        record = records.get(candidate)
        if record and record[section]:
            return candidate, record[section]
    return None, []


def resolve_sort(records, folder):
    for candidate in _ancestor_chain(folder):
        record = records.get(candidate)
        if record and record["sort"][0]:
            return {"folder": candidate, "field": record["sort"][0],
                    "order": record["sort"][1] or "asc"}
    return {"folder": None, "field": "title", "order": "asc"}


def domain_view(c, domain):
    records = load_subjects(c, domain)
    default = records.get("", {})
    folders = {}
    for folder, record in records.items():
        if folder and record["aggregation"]:
            folders[folder] = record["aggregation"]
    row = c.execute("SELECT title,folder_depth,min_group_size FROM kb_domain_config WHERE domain=?", (domain,)).fetchone()
    title = (row["title"] if row else None) or domain
    return {
        "domain": domain,
        "domain_name": domain,
        "display_name": title,
        "page_title": title,
        "aggregation": {
            "folder_depth": row["folder_depth"] if row else 1,
            "min_group_size": row["min_group_size"] if row else 1,
            # Legacy API alias for the root folder subject.
            "default": default.get("aggregation") or [],
            "folders": folders,
        },
    }


def folder_view(c, domain, folder, display=None):
    folder = display if display is not None else normalize_folder(folder)
    records = load_subjects(c, domain)
    own = normalize_folder(folder)
    view = {"domain": domain, "folder": folder}

    record = records.get(own, {})
    for section in SECTIONS:
        configured = bool(record.get(section))
        source, fields = resolve_section(records, own, section, inherit_only=True)
        view[section] = {
            "configured": configured,
            "fields": record[section] if configured else None,
            "inherit_from": source or "default",
            "inherit_fields": fields,
        }

    sort = resolve_sort(records, own)
    own_sort = record.get("sort")
    view["sort"] = {
        "configured": bool(own_sort and own_sort[0]),
        "field": own_sort[0] if own_sort and own_sort[0] else None,
        "order": own_sort[1] if own_sort and own_sort[0] else None,
        "effective": sort["field"],
        "effective_order": sort["order"],
        "from": sort["folder"] or "default",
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
    if "page_title" in body and "pageTitle" in body and body["page_title"] != body["pageTitle"]:
        raise HTTPException(422, "page_title 和 pageTitle 的值必须一致")
    if "page_title" in body or "pageTitle" in body:
        title = body.get("page_title", body.get("pageTitle"))
        if not isinstance(title, str) or not 1 <= len(title.strip()) <= 120:
            raise HTTPException(422, "业务域名称应为 1 到 120 个字符")
        set_title(c, domain, title.strip())
    for key in body:
        if key not in ("page_title", "pageTitle", "aggregation"):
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
            ensure_domain(c, domain)
            c.execute("UPDATE kb_domain_config SET folder_depth=? WHERE domain=?", (depth, domain))
        if "min_group_size" in aggregation:
            size = aggregation["min_group_size"]
            if not isinstance(size, int) or isinstance(size, bool) or size < 1:
                raise HTTPException(422, "min_group_size 须为 >=1 的整数")
            ensure_domain(c, domain)
            c.execute("UPDATE kb_domain_config SET min_group_size=? WHERE domain=?", (size, domain))
        if "default" in aggregation:
            _set_section(c, domain, "", "aggregation", _validate_fields(aggregation["default"]))
        folders = aggregation.get("folders")
        if folders is not None:
            if not isinstance(folders, dict):
                raise HTTPException(422, "aggregation.folders 须为对象")
            for name, fields in folders.items():
                folder = normalize_folder(name)
                _require_folder(domain, folder)
                _set_section(c, domain, folder, "aggregation", _validate_fields(fields))
    return {"status": "Saved", "domain_info": domain_view(c, domain), "warnings": warnings}


def folder_get(c, domain, folder):
    require_domain(c, domain)
    return folder_view(c, domain, folder)


def folder_put(c, domain, folder, body):
    require_domain(c, domain)
    display = folder
    folder = normalize_folder(folder)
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
