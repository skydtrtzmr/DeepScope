"""Start the Markdown knowledge service using config.json."""
import uvicorn

from .app import app, settings


def main():
    host = {"0.0.0.0": "localhost", "::": "::1"}.get(settings.host, settings.host)
    if ":" in host:
        host = f"[{host}]"
    if (settings.frontend_dir / "index.html").is_file():
        print(f"DeepScope 前端访问地址 (直连): http://{host}:{settings.port}/", flush=True)
        print(f"默认首页: {settings.frontend_home_path}", flush=True)
    else:
        print(f"未找到前端首页: {settings.frontend_dir / 'index.html'}", flush=True)
    uvicorn.run(app, host=settings.host, port=settings.port)


if __name__ == "__main__":
    main()
