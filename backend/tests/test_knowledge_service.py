import json
import sqlite3
import time

import pytest

from fastapi.testclient import TestClient

from knowledge import api, builder, publication, storage
from knowledge.app import app


@pytest.fixture
def knowledge_client(tmp_path, monkeypatch):
    data = tmp_path / "data"
    input_dir = tmp_path / "input"
    config = tmp_path / "config.json"
    config.write_text(json.dumps({"input_dir": "input", "data_dir": "data"}), encoding="utf8")
    monkeypatch.setenv("DEEPSCOPE_CONFIG", str(config))
    monkeypatch.delenv("DEEPSCOPE_INPUT_DIR", raising=False)
    monkeypatch.delenv("DEEPSCOPE_DATA_DIR", raising=False)
    monkeypatch.setattr(storage, "CONFIG_DB", data / "knowledge.db")
    monkeypatch.setattr(api, "CONFIG_DB", data / "knowledge.db")
    monkeypatch.setattr(storage, "SNAPSHOTS", data / "snapshots")
    with TestClient(app) as client:
        yield client, input_dir


def test_quartz_domain_home_links(knowledge_client, tmp_path):
    from fastapi import FastAPI
    from knowledge.app import RootFiles

    client, _ = knowledge_client
    static = tmp_path / "static"
    static.mkdir()
    (static / "index.html").write_text("home", encoding="utf8")
    with storage.connection() as db:
        db.execute("INSERT INTO publications(domain, revision) VALUES ('wte-train', 'wte-train.sqlite')")
    # This also exercises source checkouts without a built frontend.
    test_app = FastAPI()
    test_app.mount("/", RootFiles(directory=static, html=True))
    with TestClient(test_app) as site:
        for url in ("/wte-train", "/wte-train/", "/wte-train/index.html?user=test&pwd=test"):
            response = site.get(url, follow_redirects=False)
            assert response.status_code == 307
            assert response.headers["location"] == "/deepscope/index.html?knowledge=wte-train"
        for url in ("/unknown/", "/wte-train/article.html", "/wte-train/folder/"):
            assert site.get(url, follow_redirects=False).status_code == 404
        assert site.get("/index.html").text == "home"
    assert client.get("/api/knowledge/domains").json() == ["wte-train"]


def test_configuration_and_atomic_publication(tmp_path, knowledge_client):
    client, _ = knowledge_client
    source = tmp_path / "input.sqlite"
    with sqlite3.connect(source) as db:
        db.executescript("""
            PRAGMA user_version=3;
            CREATE TABLE folders(id,parent_id,title,frontmatter,body_md);
            INSERT INTO folders(id,title) VALUES ('/','Root'),('/staff','Staff'),('/staff/east','East'),('/projects','Projects');
            CREATE TABLE nodes(id,title,type,folder_id,body_md,frontmatter);
            CREATE TABLE edges(source,target,type);
            CREATE VIRTUAL TABLE search_fts USING fts5(id,kind,title,tags,body);
        """)
    db.close()
    domain = "/api/domain/test"
    base = "/api/knowledge/domains/test"
    for invalid in ({"page_title": "old"}, {"config": {"pageTitle": "old"}}, {"layout": {}},
                    {"title": " "}, {"title": None}, {"aggregation_min_group_size": True}):
        assert client.post(domain, json=invalid).status_code == 422
    created = client.post(domain, json={"title": " Example ", "aggregation_min_group_size": 3})
    assert created.status_code == 201
    assert created.json() == {"domain": "test", "title": "Example", "aggregation_min_group_size": 3}
    assert client.get("/api/domains").json() == {"domains": [created.json()], "count": 1}
    assert client.post("/api/domain/no-body").json()["title"] == "no-body"
    assert client.delete("/api/domain/no-body").is_success
    assert client.get("/api/knowledge/domains").json() == []
    assert client.get(domain + "?published_only=true").status_code == 404
    assert client.put(base + "/snapshot", content=source.read_bytes()).is_success
    updated = client.put(domain, json={"title": "Updated"}).json()
    assert updated == {**created.json(), "title": "Updated"}
    for invalid in ({}, {"pageTitle": "old"}, {"title": "ignored", "folder_depth": 2},
                    {"aggregation": {"default": ["status"]}}, {"aggregation_min_group_size": 0}):
        assert client.put(domain, json=invalid).status_code == 422
    assert client.get(domain + "?published_only=true").json() == updated
    assert client.get("/api/knowledge/domains?include_names=true").json() == [{"domain": "test", "title": "Updated"}]
    root = domain + "/subject/"
    assert client.put(root, json={"aggregation_fields": ["status"]}).is_success
    staff = root + "staff"
    assert client.get(staff).json()["effective_aggregation_fields"] == ["status"]
    fields = {"aggregation_fields": ["team", "role"], "property_fields": ["name"], "sort_field": "name"}
    assert client.put(staff, json=fields).json()["effective_aggregation_fields"] == ["team", "role"]
    assert client.put(staff, json={"sort_order": "desc"}).json()["sort_order"] == "desc"
    assert client.get(root).json()["aggregation_fields"] == ["status"]
    assert client.get(staff + "/east").json()["effective_aggregation_fields"] == ["team", "role"]
    assert client.get(root + "projects").json()["effective_aggregation_fields"] == ["status"]
    assert api.dimension_settings("test", "/staff/east") == {
        "aggregation": ["team", "role"], "properties": ["name"],
        "sort": {"field": "name", "order": "desc"}, "min_group_size": 3,
    }
    assert client.get(domain).json() == updated
    for invalid in ({"aggregation_fields": ["team", " team "]}, {"property_fields": None},
                    {"title": "bad"}, {"aggregation_fields": [], "sort_field": None, "sort_order": "asc"}):
        assert client.put(staff, json=invalid).status_code == 422
    assert client.get(staff).json()["aggregation_fields"] == ["team", "role"]
    assert client.put(staff, json={"aggregation_fields": []}).json()["property_fields"] == ["name"]
    assert client.delete(staff).json()["effective_aggregation_fields"] == ["status"]
    revision = storage.snapshot_path("test")
    assert revision.name == "test.sqlite"
    assert client.put(base + "/snapshot", content=b"invalid").status_code == 422
    assert storage.snapshot_path("test") == revision
    assert client.get(base + "/directory").is_success
    assert client.delete(domain).is_success
    assert client.get(base + "/directory").status_code == 404

def test_build_from_markdown_and_restore_previous_revision_on_failure(knowledge_client, monkeypatch):
    client, input_dir = knowledge_client
    source = input_dir / "demo-build"
    source.mkdir(parents=True)
    note = source / "note.md"
    note.write_text("# Example\n\ncontent before rebuild", encoding="utf8")
    base = "/api/knowledge/domains/demo-build"

    def build(url, *, verify_content=True):
        response = client.post(url, json={"verify_content": True} if verify_content else {})
        assert response.status_code == 202
        status_url = f"{base}/build/{response.json()['id']}"
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            job = client.get(status_url).json()
            if job["status"] not in {"running", "queued"}:
                return job
            time.sleep(0.02)
        pytest.fail("DeepScope build did not finish")

    assert client.post("/api/domain/unknown/build", json={}).status_code == 404
    assert build("/api/domain/demo-build/build", verify_content=False)["status"] == "succeeded"
    assert client.get("/api/domain/demo-build/status").json()["status"] == "succeeded"
    assert "content before rebuild" in client.get(base + "/page", params={"id": "note"}).text
    revision = storage.snapshot_path("demo-build")
    assert revision.name == "demo-build.sqlite"

    assert not build(base + "/build")["result"]["published"]
    assert storage.snapshot_path("demo-build") == revision

    duplicate = source / "nested" / "note.md"
    duplicate.parent.mkdir()
    duplicate.write_text("duplicate node id", encoding="utf8")
    assert build(base + "/build")["status"] == "failed"
    assert storage.snapshot_path("demo-build") == revision

    duplicate.unlink()
    note.write_text("# Example\n\ncontent after rebuild", encoding="utf8")
    with monkeypatch.context() as patch:
        def fail_install(source, destination):
            raise PermissionError("snapshot is open")

        patch.setattr(publication, "install_snapshot", fail_install)
        failed = build(base + "/build")
        assert failed["status"] == "failed"
        assert failed["stage"] == "publish_install"
        assert failed["retry"]["url"] == "/api/domain/demo-build/build"
        assert "content before rebuild" in client.get(base + "/page", params={"id": "note"}).text

    with monkeypatch.context() as patch:
        def unexpected_parse(raw):
            pytest.fail("retry reparsed unchanged Markdown")

        patch.setattr(builder, "parse_markdown", unexpected_parse)
        assert build(base + "/build")["result"]["published"]
    assert storage.snapshot_path("demo-build") == revision
    assert list(storage.SNAPSHOTS.glob("*.sqlite")) == [revision]
    assert "content after rebuild" in client.get(base + "/page", params={"id": "note"}).text

def test_active_task_with_legacy_error_returns_conflict(knowledge_client):
    client, input_dir = knowledge_client
    (input_dir / "demo").mkdir(parents=True)
    with storage.connection() as db:
        db.execute("""INSERT INTO build_tasks (id,domain,status,queued_at,log_file,result,error,total)
            VALUES ('legacy','demo','queued','2026-01-01','old.log','malformed','legacy error',10)""")

    response = client.post("/api/domain/demo/build", json={})
    assert response.status_code == 409
    assert response.json()["detail"]["id"] == "legacy"
    tasks = client.get("/api/tasks", params={"status": "all"}).json()["tasks"]
    assert tasks[0]["error"] == "legacy error"
    assert "result" not in tasks[0]
