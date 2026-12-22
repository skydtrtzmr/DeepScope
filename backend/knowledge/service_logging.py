"""Service log shared by the HTTP server and background workers."""
import gzip
import logging
from logging.handlers import RotatingFileHandler
from pathlib import Path
import shutil
import sys


class ConsoleFilter(logging.Filter):
    def filter(self, record):
        return (record.name != "knowledge.http" or record.levelno >= logging.WARNING
                or getattr(record, "http_method", None) in {"POST", "PUT", "PATCH", "DELETE"})


def _compress(source, destination):
    temporary = Path(str(destination) + ".tmp")
    try:
        with open(source, "rb") as input_file, gzip.open(temporary, "wb") as output_file:
            shutil.copyfileobj(input_file, output_file)
        temporary.replace(destination)
        Path(source).unlink()
    finally:
        temporary.unlink(missing_ok=True)


def configure(data_dir):
    """Write service events to console and a bounded, rotated file."""
    directory = Path(data_dir) / "logs"
    directory.mkdir(parents=True, exist_ok=True)
    file_handler = RotatingFileHandler(directory / "service.log", maxBytes=10 * 1024 * 1024,
                                       backupCount=3, encoding="utf-8")
    file_handler.namer = lambda name: name + ".gz"
    file_handler.rotator = _compress
    formatter = logging.Formatter("%(asctime)s %(levelname)s %(name)s %(message)s")
    console_handler = logging.StreamHandler(sys.stdout)
    console_handler.addFilter(ConsoleFilter())
    for handler in (file_handler, console_handler):
        handler.setFormatter(formatter)
    root = logging.getLogger()
    for handler in root.handlers[:]:
        root.removeHandler(handler)
        handler.close()
    root.addHandler(file_handler)
    root.addHandler(console_handler)
    root.setLevel(logging.INFO)
    for name in ("uvicorn", "uvicorn.error", "uvicorn.access"):
        uvicorn_logger = logging.getLogger(name)
        uvicorn_logger.handlers.clear()
        uvicorn_logger.propagate = True
