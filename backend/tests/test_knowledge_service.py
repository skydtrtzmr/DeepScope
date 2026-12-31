import gzip
import json
import re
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


def test_runtime_image_config(knowledge_client, tmp_path, monkeypatch):
    from knowledge import app as service
    from knowledge.config import load_settings

    config = tmp_path / "config.json"
    config.write_text(json.dumps({"backend_url": " https://files.example.org/proxy/ "}), encoding="utf8")
    monkeypatch.setattr(service, "settings", load_settings(config))
    client, _ = knowledge_client
    assert client.get("/api/knowledge/runtime-config").json() == {
        "backend_url": "https://files.example.org/proxy"
    }
    config.write_text("{}", encoding="utf8")
    monkeypatch.setattr(service, "settings", load_settings(config))
    assert client.get("/api/knowledge/runtime-config").json() == {"backend_url": ""}


def test_u3_request_log(knowledge_client, tmp_path):
    client, _ = knowledge_client
    logs = tmp_path / "data" / "u3-logs"
    logs.mkdir(exist_ok=True)
    previous = logs / "2000-01-01.log"
    previous.write_bytes(b"old log\n")
    domain = "/api/domain/sales"
    body = {"title": "销售管理"}
    created = client.post(domain, json=body)
    failed = client.put(domain + "/subject/员工?debug=1&pwd=secret", json={"sort_order": "bad"})
    missing = client.post(domain + "/build", json={})
    client.put(domain, json={"password": "secret"})
    client.get("/api/knowledge/domains")
    assert not previous.exists()
    assert gzip.decompress((logs / "2000-01-01.log.gz").read_bytes()) == b"old log\n"
    current, = logs.glob("*.log")
    text = current.read_text(encoding="utf8")
    assert "secret" not in text
    create, update, build, rejected = map(json.loads, text.splitlines())
    assert rejected["status"] == 422 and rejected["request"]["password"] == "***"
    assert create["method"] == "POST" and create["request"] == body
    assert create["status"] == 201 and create["response"] == created.json()
    assert update["path"] == domain + "/subject/员工" and update["query"]["debug"] == "1"
    assert update["status"] == 422 and update["response"] == failed.json()
    assert build["request"] == {} and build["status"] == 404 and build["response"] == missing.json()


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


def test_subject_before_publication(knowledge_client):
    client, _ = knowledge_client
    domain = "/api/domain/prebuild"
    subject = domain + "/subject/部门/员工"
    fields = {"aggregation_fields": ["岗位"], "property_fields": ["姓名"]}
    assert client.put(subject, json=fields).status_code == 404
    assert client.post(domain, json={}).status_code == 201
    assert client.put(subject, json=fields).status_code == 200
    assert client.get(subject + "/east").json()["effective_aggregation_fields"] == ["岗位"]
    for path in ("a/%2E%2E/b", "a/%2E/b", "a//b", "a%5Cb"):
        assert client.put(domain + "/subject/" + path, json=fields).status_code == 422
    assert client.delete(subject).json()["property_fields"] == []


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
    assert client.put(domain + "/subject/staff", json={"property_fields": ["name"]}).is_success
    assert client.put(base + "/snapshot", content=source.read_bytes()).is_success
    assert api.dimension_settings("test", "/staff")["properties"] == ["name"]
    assert client.put(domain + "/subject/new", json={"sort_field": "name"}).is_success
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
    task_ids = set()

    def build(url, *, verify_content=True):
        response = client.post(url, json={"verify_content": True} if verify_content else {})
        assert response.status_code == 202
        accepted = response.json()
        assert re.fullmatch(r"\d{8}-\d{6}-\d{2,}", accepted["id"])
        assert accepted["id"] not in task_ids
        task_ids.add(accepted["id"])
        assert accepted["log_file"] == f"logs/tasks/demo-build-{accepted['id']}.log"
        task_log = storage.CONFIG_DB.parent / accepted["log_file"]
        assert task_log.is_file()
        assert "stage=queued" in task_log.read_text(encoding="utf8")
        status_url = f"{base}/build/{accepted['id']}"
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
        retry = build(base + "/build", verify_content=False)
        assert retry["result"]["published"]
        assert retry["result"]["hashed"] == 0 and retry["result"]["skipped"] == 1
        log = (storage.CONFIG_DB.parent / retry["log_file"]).read_text(encoding="utf8")
        assert "stage=reuse_staging" in log and "stage=cleanup_files" in log
        assert "stage=cleanup_dirs" in log and "stage=verify_source" not in log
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


def test_global_graph_hides_subtrees_only_in_aggregation(knowledge_client, tmp_path):
    client, root = knowledge_client
    config = tmp_path / "config.json"
    settings = json.loads(config.read_text(encoding="utf8"))
    settings["hidden_folders"] = {"*": ["/Assets"], "example": ["/Team/private"]}
    config.write_text(json.dumps(settings), encoding="utf8")
    source = root / "example"
    for path in ["Assets/nested/a.md", "Team/private/b.md", "Team/private2/c.md", "Assets2/d.md", "root.md"]:
        file = source / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text("[[a]] [[b]] [[c]]" if path == "root.md" else "body", encoding="utf8")
    builder.build_snapshot(source, storage.SNAPSHOTS)
    with storage.connection() as db:
        db.execute("INSERT INTO publications VALUES ('example','example.sqlite','v1')")
    base = "/api/knowledge/domains/example"
    graph = client.get(base + "/global-graph").json()
    assert graph["count"] == graph["subgraph"]["represented"] == 3
    assert {n["id"] for n in graph["subgraph"]["nodes"]} == {"subject:/Team", "subject:/Assets2", "root"}
    expanded = client.get(base + "/folder-graph", params={"folder": "/Team"}).json()
    assert expanded["count"] == 2
    assert {n["id"] for n in expanded["subgraph"]["nodes"]} == {"b", "c"}
    assert client.get(base + "/neighbors?id=root").json()["total"] == 3


def test_dimension_page_keeps_source_context_in_graph_and_members(knowledge_client):
    client, root = knowledge_client
    domain = "source-context"
    source = root / domain
    files = {
        "origin.md": "---\ntitle: 项目甲\n---\n[[outgoing]] [[closed]] [[origin]]",
        "Tasks/outgoing.md": "---\nOwner: Team\nStatus: Open\n---\n[[origin]] [[incoming]]",
        "Tasks/Sub/incoming.md": "---\nOwner: Team\nStatus: Open\n---\n[[origin]]",
        "Tasks/closed.md": "---\nOwner: Team\nStatus: Closed\n---\n",
        "Tasks/unrelated.md": "---\nOwner: Team\nStatus: Open\n---\n",
        "Other/outside.md": "---\nOwner: Team\nStatus: Open\n---\n[[origin]]",
    }
    assert client.post(f"/api/domain/{domain}", json={}).status_code == 201
    assert client.put(f"/api/domain/{domain}/subject/Tasks",
                      json={"aggregation_fields": ["Owner", "Status"]}).status_code == 200
    for path, content in files.items():
        file = source / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(content, encoding="utf8")
    builder.build_snapshot(source, storage.SNAPSHOTS)
    with storage.connection() as db:
        db.execute("INSERT INTO publications VALUES (?, ?, 'v1')", (domain, domain + ".sqlite"))

    base = f"/api/knowledge/domains/{domain}"
    response = client.post(base + "/neighbor-groups", json={"id": "origin", "fields": [], "path": ["/Tasks"]})
    assert response.status_code == 200, response.text
    group = next(item for item in response.json()["groups"] if item["value"] == "Open")
    assert group["path"] == ["/Tasks", None, "Open"]
    assert group["classification_path"] == [["Status", "Open"]]
    assert group["count"] == 2

    params = {"field": "Status", "value": "Open", "scope": "Tasks", "subtree": True,
              "path": json.dumps(group["classification_path"])}
    response = client.get(base + "/dimension-value", params={**params, "source_node": "origin"})
    assert response.status_code == 200
    filtered = response.json()
    assert filtered["source_node"] == {"id": "origin", "title": "项目甲"}
    assert filtered["count"] == 2
    assert {node["id"] for node in filtered["subgraph"]["nodes"]} == {"outgoing", "incoming"}
    assert filtered["subgraph"]["edges"] == [{"source": "outgoing", "target": "incoming"}]
    assert {page["id"] for item in filtered["groups"] for page in item["pages"]} == {"outgoing", "incoming"}

    members = client.get(base + "/children", params={"folder": "/Tasks", "path": params["path"],
                                                     "source_node": "origin"}).json()
    assert members["page_total"] == 1
    assert [page["id"] for page in members["pages"]] == ["outgoing"]
    expanded = client.get(base + "/dimension-value", params={**params, "scope": "Tasks/Sub",
                                                            "subtree": False, "source_node": "origin"}).json()
    assert [node["id"] for node in expanded["subgraph"]["nodes"]] == ["incoming"]
    cleared = client.get(base + "/dimension-value", params=params).json()
    assert "source_node" not in cleared
    assert cleared["count"] == 3
    assert {node["id"] for node in cleared["subgraph"]["nodes"]} == {"outgoing", "incoming", "unrelated"}
    assert client.get(base + "/dimension-value", params={**params, "source_node": "missing"}).json()["count"] == 0

    # Folder mode keeps direct members separate from descendants, even for the same status.
    request = {"id": "origin", "fields": [], "hierarchy": "folder"}
    peers = client.post(base + "/neighbor-groups", json=request).json()
    assert [(g["path"], g["count"]) for g in peers["groups"]] == [(["/Tasks"], 2)]
    assert {n["id"] for n in peers["nodes"]} == {"incoming", "outside"}
    direct = client.post(base + "/neighbor-groups", json={**request, "path": ["/Tasks"]}).json()
    assert {n["id"] for n in direct["nodes"]} == {"outgoing", "closed"}
    detail = client.get(base + "/dimension-value", params={
        "scope": "Tasks", "field": "", "value": "", "subtree": False, "source_node": "origin",
    }).json()
    assert detail["count"] == 2
    assert [item["folder"] for item in detail["groups"]] == ["/Tasks"]
