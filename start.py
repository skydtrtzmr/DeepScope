"""Start DeepScope from the project or extracted installation directory."""
import os
from pathlib import Path
import signal
import subprocess
import sys

ROOT = Path(__file__).resolve().parent


def windows_launcher():
    source = ROOT / "DeepScope.cs"
    launcher = ROOT / ".venv" / "Scripts" / "DeepScope.exe"
    if not source.is_file() or not (launcher.parent / "python.exe").is_file():
        return None
    if launcher.is_file() and launcher.stat().st_mtime_ns >= source.stat().st_mtime_ns:
        return launcher
    compiler = Path(os.environ["SystemRoot"]) / "Microsoft.NET/Framework64/v4.0.30319/csc.exe"
    if not compiler.is_file():
        return None
    subprocess.run([str(compiler), "/nologo", "/platform:x64", f"/out:{launcher}", str(source)], check=True)
    return launcher


def start():
    if sys.platform == "win32" and Path(sys.executable).name.lower() != "deepscope.exe":
        launcher = windows_launcher()
        if launcher:
            # Both console processes receive Ctrl+C. Let Uvicorn finish its shutdown.
            with subprocess.Popen([str(launcher), str(ROOT / "start.py"), *sys.argv[1:]]) as service:
                signal.signal(signal.SIGINT, signal.SIG_IGN)
                return service.wait()
        print("DeepScope.exe unavailable. Starting with Python.", file=sys.stderr)

    from backend.knowledge.__main__ import main
    return main()


if __name__ == "__main__":
    sys.exit(start())
