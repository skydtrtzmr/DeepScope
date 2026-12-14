"""Deployment settings shared by the DeepScope Markdown CLI and HTTP service."""
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re


PROJECT = Path(__file__).resolve().parents[2]


@dataclass(frozen=True)
class AttachmentSettings:
    directory: Path
    url_path: str


@dataclass(frozen=True)
class Settings:
    input_dir: Path
    data_dir: Path
    frontend_dir: Path
    host: str
    port: int
    attachments: AttachmentSettings | None
    frontend_home_path: str = "/deepscope/index.html?knowledge="


def load_settings():
    config_path = Path(os.environ.get("DEEPSCOPE_CONFIG", PROJECT / "config.json")).resolve()
    settings = json.loads(config_path.read_text(encoding="utf-8-sig"))
    if not isinstance(settings, dict):
        raise ValueError("DeepScope config.json must contain an object")

    host, separator, port = settings.get("listen_addr", "127.0.0.1:28087").rpartition(":")
    if not separator or not host or not port.isdecimal() or not 1 <= int(port) <= 65535:
        raise ValueError("listen_addr must use host:port format")
    frontend_dir = settings.get("frontend_dir", str(PROJECT / "frontend" / "dist"))
    if not isinstance(frontend_dir, str) or not frontend_dir.strip():
        raise ValueError("frontend_dir must be a non-empty directory path")
    home = settings.get("frontend_home_path", Settings.frontend_home_path)
    if not isinstance(home, str) or home.partition("?")[0] not in {"/index.html", "/deepscope/", "/deepscope/index.html"}:
        raise ValueError("frontend_home_path must point to the local index.html, optionally with query parameters")
    attachments = settings.get("attachments")
    if attachments is not None:
        if not isinstance(attachments, dict):
            raise ValueError("attachments must contain directory and url_path")
        directory = attachments.get("directory")
        path = attachments.get("url_path")
        if not isinstance(directory, str) or not directory.strip() or not isinstance(path, str):
            raise ValueError("attachments must contain directory and url_path")
        segment = path.strip("/")
        if not re.fullmatch(r"[A-Za-z0-9_-]+", segment) or segment.lower() in {"api", "deepscope", "docs", "redoc", "static"}:
            raise ValueError("attachments.url_path must be a non-reserved URL segment")
        attachments = AttachmentSettings((config_path.parent / directory).resolve(), f"/{segment}")
    return Settings(
        input_dir=(config_path.parent / os.environ.get("DEEPSCOPE_INPUT_DIR", settings.get("input_dir", "input"))).resolve(),
        data_dir=(config_path.parent / os.environ.get("DEEPSCOPE_DATA_DIR", settings.get("data_dir", "data"))).resolve(),
        frontend_dir=(config_path.parent / frontend_dir).resolve(),
        host=host.strip("[]"),
        port=int(port),
        attachments=attachments,
        frontend_home_path=home,
    )
