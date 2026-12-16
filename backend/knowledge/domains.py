"""Business domain configuration. Subject fields belong to the subject API."""
from typing import Annotated

from fastapi import APIRouter, Body, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, model_validator

from . import builds, configuration
from .storage import REGISTERED, connection, reader, require_domain, valid_domain

router = APIRouter(tags=["业务域"])


class DomainChange(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=120)] | None = None
    aggregation_min_group_size: int | None = Field(None, ge=1, le=2**63 - 1)

    @model_validator(mode="after")
    def reject_null(self):
        if None in self.model_dump(exclude_unset=True).values():
            raise ValueError("已提供的业务域字段不能为空")
        return self


class DomainInfo(BaseModel):
    domain: str
    title: str
    aggregation_min_group_size: int


def domain_view(db, domain):
    row = db.execute("SELECT title,min_group_size FROM kb_domain_config WHERE domain=?", (domain,)).fetchone()
    return {"domain": domain, "title": (row["title"] if row else None) or domain,
            "aggregation_min_group_size": row["min_group_size"] if row else 1}


def save_domain(db, domain, body, *, create=False):
    if create or body.title is not None:
        configuration.set_title(db, domain, body.title or domain)
    if body.aggregation_min_group_size is not None:
        configuration.ensure_domain(db, domain)
        db.execute("UPDATE kb_domain_config SET min_group_size=? WHERE domain=?",
                   (body.aggregation_min_group_size, domain))
    return domain_view(db, domain)


@router.get("/api/domains")
def list_domains():
    with connection() as db:
        items = [domain_view(db, row[0]) for row in db.execute(REGISTERED + " ORDER BY domain")]
    return {"domains": items, "count": len(items)}


@router.post("/api/domain/{domain}", status_code=201, response_model=DomainInfo)
def create_domain(domain: str, body: DomainChange = Body(default_factory=DomainChange)):
    if not valid_domain(domain):
        raise HTTPException(422, "无效业务域编号")
    with connection() as db:
        db.execute("BEGIN IMMEDIATE")
        if db.execute(f"SELECT 1 FROM ({REGISTERED}) WHERE domain=?", (domain,)).fetchone():
            raise HTTPException(409, "业务域已存在")
        return save_domain(db, domain, body, create=True)


@router.get("/api/domain/{domain}", response_model=DomainInfo)
def get_domain(domain: str, published_only: bool = False):
    if published_only:
        with reader(domain):
            pass
    with connection() as db:
        require_domain(db, domain)
        return domain_view(db, domain)


@router.put("/api/domain/{domain}", response_model=DomainInfo)
def update_domain(domain: str, body: DomainChange):
    if not body.model_fields_set:
        raise HTTPException(422, "至少提供一个业务域字段")
    with connection() as db:
        db.execute("BEGIN IMMEDIATE")
        require_domain(db, domain)
        return save_domain(db, domain, body)


@router.delete("/api/domain/{domain}")
def delete_domain(domain: str):
    with connection() as db:
        db.execute("BEGIN IMMEDIATE")
        builds.require_idle(db, domain)
        require_domain(db, domain)
        db.execute("DELETE FROM publications WHERE domain=?", (domain,))
        db.execute("DELETE FROM kb_domain_config WHERE domain=?", (domain,))
    return {"status": "Deleted", "domain": domain}
