"""Package editable DeepScope sources without building or requiring Git."""
import argparse
from pathlib import Path
from stat import FILE_ATTRIBUTE_HIDDEN, FILE_ATTRIBUTE_REPARSE_POINT
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

from backend.knowledge.config import validate_config_example

ROOT = Path(__file__).resolve().parent

# Keep the inputs needed to rebuild the installation ZIP, including in-app help.
FILES = (
    "DeepScope.cmd", "DeepScope.cs",
    "start.py", "package_source.py", "package_release.py", "config.example.json",
    "Readme.md", "知识库配置接口.md", "知识库Python环境启动说明.md", "知识库Docker部署文档.md",
    "backend/knowledge/requirements.txt",
    "deploy/docker/runtime.Dockerfile", "deploy/docker/runtime.Dockerfile.dockerignore",
    "frontend/index.html", "frontend/workbench.html", "frontend/graph-preview.html",
    "frontend/package.json", "frontend/package-lock.json", "frontend/vite.config.ts",
    "frontend/tsconfig.json", "frontend/tsconfig.node.json", "frontend/postcss.config.mjs",
    "frontend/public/app-config.json", "frontend/public/favicon.svg",
    "frontend/public/doc/index.json", "frontend/public/doc/architecture.md",
    "frontend/public/doc/usage-guide.md", "frontend/src/lib/aggregation/demo.json",
    "graph-demo/pyproject.toml", "graph-demo/uv.lock",
    "graph-demo/demo/mock_graph.json",
)
TREES = {
    "backend/knowledge": {".py"},
    "backend/tests": {".py"},
    "frontend/src": {".ts", ".tsx", ".css"},
    "frontend/tests": {".mjs"},
    "graph-demo": {".py", ".mjs"},
}
SKIP = {"node_modules", "dist", "build", "coverage", "venv", "__pycache__", "release"}


def hidden_or_link(path):
    flags = getattr(path.lstat(), "st_file_attributes", 0)
    return path.name.startswith(".") or path.is_symlink() or bool(
        flags & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_REPARSE_POINT)
    )


def sources(folder, extensions):
    for path in sorted(folder.iterdir()):
        if path.name in SKIP or hidden_or_link(path):
            continue
        if path.is_dir():
            yield from sources(path, extensions)
        elif path.suffix in extensions and path.is_file():
            yield path


def source_files():
    for name in FILES:
        path = ROOT / name
        if not path.is_file() or hidden_or_link(path):
            raise FileNotFoundError(name)
        yield path
    for name, extensions in TREES.items():
        folder = ROOT / name
        if hidden_or_link(folder):
            raise ValueError(f"Unexpected source directory: {name}")
        yield from sources(folder, extensions)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, default=ROOT / "release")
    output = parser.parse_args().output_dir.resolve() / "DeepScope-source.zip"
    validate_config_example(ROOT / "config.example.json")
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=output.parent) as stage:
        temp = Path(stage) / output.name
        with ZipFile(temp, "w", compression=ZIP_DEFLATED, compresslevel=9) as archive:
            for path in source_files():
                if path.resolve() != path:
                    raise ValueError(f"Unexpected linked path: {path}")
                archive.write(path, path.relative_to(ROOT).as_posix())
        with ZipFile(temp) as archive:
            for name in ("backend/knowledge/app.py", "frontend/src/main.tsx",
                         "graph-demo/server.py"):
                archive.getinfo(name)
            if broken := archive.testzip():
                raise RuntimeError(f"Corrupt file: {broken}")
        temp.replace(output)
    print(f"Created {output}")


if __name__ == "__main__":
    main()
