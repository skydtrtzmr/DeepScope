"""Build a field deployment ZIP for the DeepScope knowledge service.

The archive intentionally contains no config.json, data, input, attachments,
virtual environments, node_modules, or hash files.
"""

from __future__ import annotations

import argparse
import shutil
import subprocess
import sys
import zipfile
from datetime import datetime
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
FRONTEND = ROOT / "frontend"
BACKEND_KNOWLEDGE = ROOT / "backend" / "knowledge"
FRONTEND_DIST = FRONTEND / "dist-knowledge-base"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Package DeepScope field deployment files")
    parser.add_argument(
        "--skip-build",
        action="store_true",
        help="Use the existing frontend/dist-knowledge-base without rebuilding",
    )
    parser.add_argument(
        "--output-dir",
        type=Path,
        default=ROOT / "release",
        help="Directory for the generated ZIP (default: deepscope/release)",
    )
    return parser.parse_args()


def require(path: Path, description: str) -> None:
    if not path.exists():
        raise FileNotFoundError(f"Missing {description}: {path}")


def run_build() -> None:
    npm = shutil.which("npm.cmd") or shutil.which("npm")
    npx = shutil.which("npx.cmd") or shutil.which("npx")
    if not npm or not npx:
        raise RuntimeError("npm/npx was not found. Install Node.js or use --skip-build.")

    print("Running TypeScript check and standard frontend build...")
    subprocess.run([npm, "run", "build"], cwd=FRONTEND, check=True)
    print("Building dist-knowledge-base...")
    subprocess.run(
        [npx, "--no-install", "vite", "build", "--config", "vite.workbench.config.ts"],
        cwd=FRONTEND,
        check=True,
    )


def iter_files(directory: Path):
    for path in sorted(directory.rglob("*")):
        if not path.is_file():
            continue
        if "__pycache__" in path.parts or path.suffix in {".pyc", ".pyo"}:
            continue
        yield path


def add_tree(archive: zipfile.ZipFile, source: Path, archive_root: str) -> int:
    count = 0
    for path in iter_files(source):
        archive.write(path, Path(archive_root, path.relative_to(source)).as_posix())
        count += 1
    return count


def main() -> int:
    args = parse_args()
    if not args.skip_build:
        run_build()

    require(BACKEND_KNOWLEDGE, "backend/knowledge")
    require(FRONTEND_DIST, "frontend/dist-knowledge-base")
    require(ROOT / "config.example.json", "config.example.json")
    # require(ROOT / "Docker部署.md", "Docker deployment guide")

    output_dir = args.output_dir.resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    package_name = f"deepscope-knowledge-{stamp}"
    zip_path = output_dir / f"{package_name}.zip"

    manifest = "\n".join(
        [
            f"Package: {package_name}",
            f"Created: {datetime.now().astimezone().isoformat(timespec='seconds')}",
            "",
            "Included:",
            "  backend/knowledge/",
            "  frontend/dist-knowledge-base/",
            "  config.example.json",
            "  Docker部署.md",
            "  release-manifest.txt",
            "",
            "Excluded:",
            "  config.json",
            "  data/",
            "  input/",
            "  attachments/ and FileAssets/",
            "  node_modules/",
            "  Python virtual environments and caches",
            "  hash files",
            "",
            "Update: stop the service, replace backend/knowledge/ and frontend/dist-knowledge-base/, then start the service.",
            "Create config.json from config.example.json on the target server without overwriting the existing config.json.",
            "",
        ]
    )

    with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        backend_count = add_tree(archive, BACKEND_KNOWLEDGE, "backend/knowledge")
        frontend_count = add_tree(archive, FRONTEND_DIST, "frontend/dist-knowledge-base")
        archive.write(ROOT / "config.example.json", "config.example.json")
        archive.write(ROOT / "Docker部署.md", "Docker部署.md")
        archive.writestr("release-manifest.txt", manifest.encode("utf-8"))

    with zipfile.ZipFile(zip_path) as archive:
        names = set(archive.namelist())
        if "config.json" in names:
            raise RuntimeError("Safety check failed: config.json is in the archive.")
        required = {
            "config.example.json",
            "Docker部署.md",
            # "release-manifest.txt",
            "frontend/dist-knowledge-base/index.html",
            "backend/knowledge/api.py",
        }
        missing = required - names
        if missing:
            raise RuntimeError(f"Safety check failed: missing {sorted(missing)}")

    print(f"Package created: {zip_path}")
    print(f"Backend files: {backend_count}; frontend files: {frontend_count}")
    print("The package excludes config.json and hash files.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (FileNotFoundError, RuntimeError, subprocess.CalledProcessError) as error:
        print(f"ERROR: {error}", file=sys.stderr)
        raise SystemExit(1)
