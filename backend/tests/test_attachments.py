from fastapi import FastAPI
from fastapi.testclient import TestClient

from knowledge.attachments import attachment_router
from knowledge.config import AttachmentSettings


def test_attachment_download_preview_and_path_boundary(tmp_path):
    root = tmp_path / "files"
    reports = root / "reports"
    reports.mkdir(parents=True)
    (reports / "报告 一.pdf").write_bytes(b"%PDF-example")
    (root / "untrusted.html").write_text("<script>alert(1)</script>", encoding="utf8")
    outside = tmp_path / "outside.txt"
    outside.write_text("private", encoding="utf8")

    app = FastAPI()
    app.include_router(attachment_router(AttachmentSettings(root, "/files")))
    with TestClient(app) as client:
        assert client.get("/api/knowledge/attachments").json() == {"url_path": "/files"}
        url = "/files/reports/报告 一.pdf"
        response = client.get(url, headers={"Range": "bytes=0-3"})
        assert response.status_code == 206
        assert response.content == b"%PDF"
        assert response.headers["Content-Type"] == "application/pdf"
        response = client.head(url)
        assert response.status_code == 200 and not response.content
        assert response.headers["Content-Disposition"].startswith("inline")
        response = client.get(url, params={"download": "true"})
        assert response.content == b"%PDF-example"
        assert response.headers["Content-Disposition"].startswith("attachment; filename*=utf-8''")
        assert client.get("/files/untrusted.html").headers["Content-Disposition"].startswith("attachment")
        assert client.get("/files/reports").status_code == 404
        assert client.get("/files/missing.pdf").status_code == 404
        assert client.get("/files/%2e%2e/outside.txt").status_code == 404
        assert client.get("/files/reports%5c..%5c..%5coutside.txt").status_code == 404
        try:
            (root / "link.txt").symlink_to(outside)
        except OSError:
            return  # Symlink creation can require elevated permissions on Windows.
        assert client.get("/files/link.txt").status_code == 404
