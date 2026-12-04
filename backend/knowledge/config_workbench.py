"""Read-only subject and dimension configuration for the knowledge workbench."""

import json

from fastapi import APIRouter, HTTPException

from . import folders, storage
from .configuration import normalize_folder


router = APIRouter(prefix="/api/knowledge/config", tags=["知识库配置工作台"])


def folder_path(folder):
    return None if folder is None else f"/{folder}"


def configured_sort(record):
    field, order = record.get("sort", (None, None))
    return {"field": field, "order": order or "asc"} if field else None


@router.get("/subjects")
def list_subjects(domain: str | None = None):
    with storage.connection() as db:
        db.execute("BEGIN")
        domains = [{"id": row["domain"], "title": row["title"] or row["domain"], "published": bool(row["published"])}
                   for row in db.execute(f"""SELECT registered.domain, config.title, publication.domain IS NOT NULL AS published
                       FROM ({storage.REGISTERED}) AS registered
                       LEFT JOIN kb_domain_config AS config ON config.domain=registered.domain
                       LEFT JOIN publications AS publication ON publication.domain=registered.domain
                       ORDER BY registered.domain""")]
        if domain is None and domains:
            domain = domains[0]["id"]
        if domain is None:
            return {"domains": domains, "domain": None, "subjects": []}
        storage.require_domain(db, domain)
        records = folders.load_subjects(db, domain)

    subjects = []
    for folder in sorted(records.keys() | {""}):
        record = records.get(folder, {})
        subjects.append({
            "folder": folder_path(folder), "configured": bool(record), "sort": configured_sort(record),
            "aggregation_count": len(record.get("aggregation", [])), "properties_count": len(record.get("properties", [])),
        })
    return {"domains": domains, "domain": domain, "subjects": subjects}


@router.get("/subjects/detail")
def subject_detail(domain: str, folder: str = "/"):
    folder = normalize_folder(folder)
    with storage.connection() as db:
        db.execute("BEGIN")
        storage.require_domain(db, domain)
        records = folders.load_subjects(db, domain)
        row = db.execute("SELECT title FROM kb_domain_config WHERE domain=?", (domain,)).fetchone()

    if folder and folder not in records:
        raise HTTPException(404, "该目录尚无主体配置")
    record = records.get(folder, {})
    effective = {}
    for section in folders.SECTIONS:
        source, fields = folders.resolve_section(records, folder, section)
        effective[section] = {"folder": folder_path(source), "fields": fields}
    sort = folders.resolve_sort(records, folder)
    effective["sort"] = {**sort, "folder": folder_path(sort["folder"])}
    order = record.get("aggregation_order")
    return {
        "subject": {
            "id": record.get("id"), "domain": domain, "domain_title": (row["title"] if row else None) or domain,
            "folder": folder_path(folder), "sort": configured_sort(record),
            "aggregation_order": json.loads(order) if order is not None else None,
        },
        "items": [{"section": section, "field": field}
                  for section in folders.SECTIONS for field in record.get(section, [])],
        "effective": effective,
    }
