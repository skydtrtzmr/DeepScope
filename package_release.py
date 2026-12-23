"""Build a single DeepScope installation ZIP from the project root."""
from __future__ import annotations

import argparse
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZIP_DEFLATED

from backend.knowledge.config import validate_config_example

ROOT = Path(__file__).resolve().parent
FRONTEND = ROOT / "frontend"
DIST = FRONTEND / "dist"

# Only runtime files belong in a release. Never copy a deployment's live config.
MODULES = (
    "__init__", "__main__", "api", "app", "attachments", "builder", "builds",
    "config", "config_workbench", "configuration", "domains", "folders", "publication", "service_logging", "storage",
)


def release_files():
    for name in (
        "DeepScope.cmd", "DeepScope.cs",
        "start.py", "Readme.md", "知识库配置接口.md", "知识库Python环境启动说明.md", "知识库Docker部署文档.md",
        "backend/knowledge/requirements.txt",
        "deploy/docker/runtime.Dockerfile", "deploy/docker/runtime.Dockerfile.dockerignore",
    ):
        yield ROOT / name, name
    yield ROOT / "config.example.json", "config.example.json"
    for module in MODULES:
        name = f"backend/knowledge/{module}.py"
        yield ROOT / name, name

    yield FRONTEND / "public/app-config.json", "frontend/dist/app-config.json"
    for name in (
        "index.html", "workbench.html", "graph-preview.html", "favicon.svg",
        "doc/index.json", "doc/architecture.md", "doc/usage-guide.md",
    ):
        yield DIST / name, f"frontend/dist/{name}"
    for path in sorted((DIST / "assets").iterdir()):
        if path.suffix in {".js", ".css", ".woff2", ".svg", ".png", ".webp"}:
            yield path, path.relative_to(ROOT).as_posix()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--skip-build", action="store_true", help="Reuse frontend/dist")
    parser.add_argument("--output-dir", type=Path, default=ROOT / "release")
    args = parser.parse_args()
    validate_config_example(ROOT / "config.example.json")
    if not args.skip_build:
        npm = shutil.which("npm.cmd") or shutil.which("npm")
        if not npm:
            parser.error("Install Node.js or use --skip-build with a complete frontend/dist")
        subprocess.run([npm, "run", "build"], cwd=FRONTEND, check=True)

    output = args.output_dir.resolve() / "DeepScope.zip"
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent) as stage:
        temp = Path(stage) / output.name
        with ZipFile(temp, "w", compression=ZIP_DEFLATED, compresslevel=9) as archive:
            for path, name in release_files():
                if not path.is_file() or not path.resolve().is_relative_to(ROOT):
                    raise FileNotFoundError(path)
                archive.write(path, name)
        with ZipFile(temp) as archive:
            broken = archive.testzip()
            if broken or not any(name.endswith(".js") for name in archive.namelist()):
                raise RuntimeError(f"Incomplete package: {broken or 'missing JavaScript'}")
        temp.replace(output)
    print(f"Created {output}")


if __name__ == "__main__":
    main()
