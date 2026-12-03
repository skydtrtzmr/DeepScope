# DeepScope Markdown 知识库

服务读取 Markdown，生成并发布 SQLite 快照，再提供页面、搜索和图谱查询。前端和后端可以一起部署。

## 启动后查看知识库

服务启动后，直接在浏览器打开 [DeepScope 知识库](http://127.0.0.1:9766/)。从首页选择已发布的业务域即可查看。从另一台机器访问时，将 `127.0.0.1` 换成部署服务器的 IP 或域名，端口以 `config.json` 的 `listen_addr` 为准。

## 联网开发环境安装

从 DeepScope 仓库根目录执行。构建前端需要 Node.js 22.12+，后端示例使用 Python 3.12。

```sh
(cd frontend && npm ci && npx vite build --config vite.workbench.config.ts)
python3.12 -m venv .venv-knowledge
.venv-knowledge/bin/pip install -r backend/knowledge/requirements.txt
```

## Linux 离线部署

Markdown 知识库后端的直接依赖见 [requirements.txt](requirements.txt)。在联网的准备机上提前构建前端和下载 Python wheels，再把产物一起复制到离线服务器。以下以 Linux x86_64、glibc 和 CPython 3.12 为例。服务器提前准备 Python 3.12 及其 venv、pip，并确认 Python 的 SQLite 支持 FTS5。ARM64 或 Alpine 需要为各自平台准备 wheels。

在联网机器上执行。下面的 wheel 下载命令也可从 Windows 准备 Linux x86_64 的依赖。

```sh
(cd frontend && npm ci && npx vite build --config vite.workbench.config.ts)
python -m pip download --only-binary=:all: \
  --platform manylinux_2_17_x86_64 --platform manylinux2014_x86_64 \
  --implementation cp --python-version 3.12 --abi cp312 \
  --dest ./offline/linux-x86_64-cp312/wheels/ \
  -r ./backend/knowledge/requirements.txt
```

将 `backend/knowledge/`、`config.json`、`frontend/dist-workbench/` 和 `offline/linux-x86_64-cp312/wheels/` 按原目录结构复制到服务器。已有知识库带上整个 `data/`，需要重建或下载附件时加上 `input/`、`attachments/`。按服务器实际目录核对 `config.json`。

从离线服务器的 DeepScope 项目根目录执行：

```sh
python3.12 -m venv .venv-knowledge
.venv-knowledge/bin/python -m pip install --no-index --only-binary=:all: \
  --find-links ./offline/linux-x86_64-cp312/wheels/ \
  -r ./backend/knowledge/requirements.txt
.venv-knowledge/bin/python -c 'import sqlite3; sqlite3.connect(":memory:").execute("CREATE VIRTUAL TABLE t USING fts5(body)")'
PYTHONPATH=./backend/ .venv-knowledge/bin/python -m knowledge
```

`--no-index` 让 pip 只使用本地 wheels。服务启动后打开 [DeepScope 知识库](http://127.0.0.1:9766/)。

## 服务配置

DeepScope 根目录的 `config.json` 包含以下服务级设置。

| 配置 | 用途 |
| --- | --- |
| `listen_addr` | HTTP 监听地址。仓库当前配置为 `0.0.0.0:9766`。 |
| `input_dir` | Markdown 根目录，按业务域分子目录，例如 `input/wte-train/`。 |
| `data_dir` | 主库 `knowledge.db` 和版本化内容快照 `snapshots/` 的存放位置。 |
| `attachments` | 附件的本地目录与 URL 前缀，省略该项即可关闭。 |

相对路径以配置文件所在目录为准。可用 `DEEPSCOPE_CONFIG` 指向部署配置，`DEEPSCOPE_INPUT_DIR` 和 `DEEPSCOPE_DATA_DIR` 可覆盖目录。业务域标题、聚合、属性展示与排序通过 API 写入主 SQLite。原版 URL 参数图谱的请求配置仍由前端 `app-config.json` 和 URL 参数管理。

与 Quartz Go Server 的配置对应关系如下。

| Quartz 配置 | DeepScope 用法 |
| --- | --- |
| `listen_addr`、`input_dir` | 保留。 |
| `output_dir`、`settings_dir`、`cache_dir` | 归入 `data_dir`。主库保存配置和快照版本指针，增量构建复用上一版快照。 |
| `command`、`optional_param`、`build_mode` | 由内置 Python 构建器和任务队列处理。构建请求可传 `verify_content: true` 校验全部 Markdown 内容。 |
| `base_url`、`template_file`、`version` | Quartz 静态站点的地址、模板和版本配置。DeepScope 按请求路径访问 SPA 和 API。 |
| `auth`、`forbidden_page` | 对外部署时在网关控制管理和发布接口的访问。 |
| `attachments` | 保留 `directory` 与 `url_path`，提供独立的文件下载入口。 |
| `compression`、`chunked_transfer` | 由 HTTP 服务及反向代理处理。 |
| `cleanup_ignore` | 服务保留旧快照，运维时统一备份主库和快照目录。 |

## 文件附件

默认配置把 DeepScope 的 `attachments/` 目录映射为 `/assets/`。将接收的附件按相对路径放入此目录，将识别后的 Markdown 放入对应业务域的输入目录。PDF、图片等文件留在磁盘上，Markdown 引用保存在快照里。

```markdown
[下载原始报告](/assets/供应商甲/原始报告.pdf)
![现场照片](/assets/供应商甲/现场照片.png)
```

也接受 `assets/…`、`./assets/…` 和 `../assets/…` 这类指向共享附件前缀的路径。下载保留原文件名。文件 URL 支持 GET、HEAD 和 Range，直接访问 PDF 等可预览文件时可以加 `?download=true` 强制下载。替换同名附件后，请求会重新校验文件，无需重建快照。部署在网关后时，将配置的附件 URL 前缀转发到知识库服务。

## 从 Markdown 构建并发布

已有快照时可直接启动。需要从原稿构建时，把 Markdown 放到 `input/wte-train/`。

Windows 联网开发环境的快捷方式，从 DeepScope 项目根目录执行：

```powershell
cd ./backend/
uv run --no-project --python 3.12 --with-requirements ./knowledge/requirements.txt python -m knowledge
```

Linux 从 DeepScope 项目根目录使用安装步骤创建的虚拟环境：

```sh
PYTHONPATH=backend .venv-knowledge/bin/python -m knowledge
```

从另一个终端触发构建。

```sh
curl --fail-with-body -X POST http://127.0.0.1:9766/api/knowledge/domains/wte-train/build
curl --fail-with-body http://127.0.0.1:9766/api/knowledge/domains/wte-train/build/JOB_ID
```

将 `JOB_ID` 换成第一条请求返回的任务编号。也可以通过 `POST /api/domain/{domain}/build` 触发、用 `GET /api/domain/{domain}/status` 查看最近任务。任务成功后，打开 [DeepScope 知识库](http://127.0.0.1:9766/)。构建结果经校验后切换，构建异常时旧版仍可查询。当前构建任务状态保存在服务进程中，请使用单工作进程部署。

## 迁移既有数据

可选。从旧工作台的配置库提取生效设置。目标配置库须为空。

```sh
PYTHONPATH=backend .venv-knowledge/bin/python -m knowledge.import_settings /path/to/workbench/data/config.db
```

可以直接上传已有快照。之后修改 Markdown，仍可按上节从原稿构建。

```sh
curl --fail-with-body -X PUT -H 'Content-Type: application/octet-stream' \
  --data-binary @wte-train.sqlite http://127.0.0.1:9766/api/knowledge/domains/wte-train/snapshot
```

也可只调用构建器输出文件，例如 `PYTHONPATH=backend .venv-knowledge/bin/python -m knowledge.builder input/wte-train /tmp/deepscope-export`。

原版通用图谱继续通过 `/deepscope/index.html?domain=demo-region&node=人员/person-00022&expand=0` 查询配置的通用图谱后端。接口文档可见 [DeepScope API](http://127.0.0.1:9766/docs)。
