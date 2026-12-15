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
            INSERT INTO folders(id,title) VALUES ('/','Root'),('/staff','Staff');
            CREATE TABLE nodes(id,title,type,folder_id,body_md,frontmatter);
            CREATE TABLE edges(source,target,type);
            CREATE VIRTUAL TABLE search_fts USING fts5(id,kind,title,tags,body);
        """)
    db.close()
    domain = "/api/domain/test"
    base = "/api/knowledge/domains/test"
    assert client.post(domain, json={"page_title": "Example"}).status_code == 201
    assert client.get("/api/knowledge/domains").json() == []
    assert client.put(base + "/snapshot", content=source.read_bytes()).is_success
    assert client.put(domain, json={"page_title": "Updated", "aggregation": {"default": ["status"]}}).is_success
    assert client.get(base + "/domain-settings").json() == {"title": "Updated"}

    response = client.put(domain, json={"pageTitle": "U3 title"})
    assert response.is_success
    assert response.json()["domain_info"]["page_title"] == "U3 title"
    assert response.json()["warnings"] == []
    assert client.get(base + "/domain-settings").json() == {"title": "U3 title"}
    assert client.put(domain, json={"pageTitle": "Same", "page_title": "Same"}).is_success
    assert client.put(domain, json={"pageTitle": "One", "page_title": "Two"}).status_code == 422
    assert client.get(base + "/domain-settings").json() == {"title": "Same"}
    folder = domain + "/_folder/staff"
    assert client.put(folder, json={"aggregation": {"fields": ["team"]}}).is_success
    assert client.delete(folder).json()["aggregation"]["inherit_fields"] == ["status"]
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

    def build(url):
        response = client.post(url, json={"verify_content": True})
        assert response.status_code == 202
        status_url = f"{base}/build/{response.json()['id']}"
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            job = client.get(status_url).json()
            if job["status"] not in {"running", "queued"}:
                return job
            time.sleep(0.02)
        pytest.fail("DeepScope build did not finish")

    assert build("/api/domain/demo-build/build")["status"] == "succeeded"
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
