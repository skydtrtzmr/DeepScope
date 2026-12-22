"""Start the Markdown knowledge service using config.json."""
import uvicorn
import logging

from .app import app, settings
from .service_logging import configure


def main():
    configure(settings.data_dir)
    logging.getLogger(__name__).info("DeepScope service starting host=%s port=%s", settings.host, settings.port)
    host = {"0.0.0.0": "localhost", "::": "::1"}.get(settings.host, settings.host)
    if ":" in host:
        host = f"[{host}]"
    if (settings.frontend_dir / "index.html").is_file():
        print(f"DeepScope 前端访问地址 (直连): http://{host}:{settings.port}/", flush=True)
        print(f"默认首页: {settings.frontend_home_path}", flush=True)
    else:
        print(f"未找到前端首页: {settings.frontend_dir / 'index.html'}", flush=True)
    uvicorn.run(app, host=settings.host, port=settings.port, log_config=None, access_log=False)


if __name__ == "__main__":
    main()
