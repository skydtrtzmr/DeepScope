"""Subject configuration and inheritance by folder path."""

import json

from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, ConfigDict, StringConstraints, field_validator

from .configuration import ensure_subject, normalize_folder
from .storage import connection, reader, require_domain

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


def resolve_section(records, folder, section):
    candidates = _ancestor_chain(folder)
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


router = APIRouter(prefix="/api/domain/{domain}/subject", tags=["主体"])
FieldName = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1)]


class SubjectChange(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    aggregation_fields: list[FieldName] | None = None
    property_fields: list[FieldName] | None = None
    sort_field: FieldName | None = None
    sort_order: Literal["asc", "desc"] | None = None

    @field_validator("aggregation_fields", "property_fields")
    @classmethod
    def validate_fields(cls, fields):
        if fields is None or len(fields) != len(set(fields)):
            raise ValueError("字段须为不重复的字符串数组")
        return fields

    @field_validator("sort_order")
    @classmethod
    def validate_order(cls, value):
        if value is None:
            raise ValueError("sort_order 只能为 asc 或 desc")
        return value


class SubjectInfo(BaseModel):
    domain: str
    subject: str
    aggregation_fields: list[str]
    property_fields: list[str]
    sort_field: str | None
    sort_order: str | None
    effective_aggregation_fields: list[str]
    effective_property_fields: list[str]
    effective_sort_field: str
    effective_sort_order: str


def subject_view(c, domain, subject):
    subject = normalize_folder(subject)
    records = load_subjects(c, domain)
    record = records.get(subject, {})
    field, order = record.get("sort", (None, None))
    sort = resolve_sort(records, subject)
    view = {
        "domain": domain, "subject": subject or "/",
        "sort_field": field, "sort_order": order,
        "effective_sort_field": sort["field"], "effective_sort_order": sort["order"],
    }
    for section, key in (("aggregation", "aggregation_fields"), ("properties", "property_fields")):
        view[key] = record.get(section, [])
        view["effective_" + key] = resolve_section(records, subject, section)[1]
    return view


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

@router.get("/{subject:path}", response_model=SubjectInfo)
def get_subject(domain: str, subject: str):
    with connection() as db:
        require_domain(db, domain)
        return subject_view(db, domain, subject)


@router.put("/{subject:path}", response_model=SubjectInfo)
def update_subject(domain: str, subject: str, body: SubjectChange):
    if not body.model_fields_set:
        raise HTTPException(422, "至少提供一个主体字段")
    subject = normalize_folder(subject)
    with connection() as db:
        db.execute("BEGIN IMMEDIATE")
        require_domain(db, domain)
        _require_folder(domain, subject)
        if body.aggregation_fields is not None:
            _set_section(db, domain, subject, "aggregation", body.aggregation_fields)
        if body.property_fields is not None:
            _set_section(db, domain, subject, "properties", body.property_fields)
        if body.model_fields_set & {"sort_field", "sort_order"}:
            current = db.execute("SELECT sort_field,sort_order FROM kb_subject_config WHERE domain=? AND folder=?",
                                 (domain, subject)).fetchone()
            field, order = current or (None, None)
            if "sort_field" in body.model_fields_set:
                field = body.sort_field
            if not field and body.sort_order:
                raise HTTPException(422, "设置 sort_order 需要本主体的 sort_field")
            _set_sort(db, domain, subject, field, (body.sort_order or order or "asc") if field else None)
        return subject_view(db, domain, subject)


@router.delete("/{subject:path}", response_model=SubjectInfo)
def reset_subject(domain: str, subject: str):
    return update_subject(domain, subject, SubjectChange(aggregation_fields=[], property_fields=[], sort_field=None))
