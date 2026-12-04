# DeepScope

Markdown 知识库读取原稿、发布 SQLite 快照，并提供页面、搜索和图谱查询。原版通用图谱也可单独运行，使用自己的演示后端或已有图谱 API。

- [Markdown 知识库联网安装与启动](#markdown-知识库联网安装与启动)
- [Markdown 知识库 Linux 离线部署](#markdown-知识库-linux-离线部署)
- [安装后启动知识库](#安装后启动知识库)
- [知识库配置、发布和迁移](#知识库配置发布和迁移)
- [原版通用图谱安装与部署](#原版通用图谱安装与部署)
- [接口设计](#接口设计) · [测试指南](#测试指南)

## Markdown 知识库联网安装与启动

构建前端需要 Node.js 22.12+。以下步骤从仓库根目录开始。

**构建前端**

```sh
cd frontend
npm ci
npx vite build --config vite.workbench.config.ts
cd ..
```

产物位于 `frontend/dist-knowledge-base/`。知识库后端会按根目录 [config.json](./config.json) 的 `frontend_dir` 将该目录挂载到 `/deepscope/`。

**用 uv 安装后端（Windows PowerShell / Linux）**

```sh
uv venv --python 3.12 .venv-knowledge
uv pip install --python .venv-knowledge -r backend/knowledge/requirements.txt
```

`uv` 默认会使用可用的 Python 3.12，找不到时自动下载。

**用 Python 和 pip 安装后端（不使用 uv）**

Windows PowerShell：

```powershell
py -3.12 -m venv .venv-knowledge
.\.venv-knowledge\Scripts\python.exe -m pip install -r backend/knowledge/requirements.txt
```

Linux：

```sh
python3.12 -m venv .venv-knowledge
./.venv-knowledge/bin/python -m pip install -r backend/knowledge/requirements.txt
```

安装完成后按[安装后启动知识库](#安装后启动知识库)选择启动命令。

## Markdown 知识库 Linux 离线部署

以下以 Linux x86_64、glibc、CPython 3.12 为例。ARM64、Alpine 等环境需要为各自平台准备 Python 和 wheels。

### 在联网机器准备

1. 按[前端构建步骤](#markdown-知识库联网安装与启动)生成 `frontend/dist-knowledge-base/`。前端可以在 Windows 上构建。
2. 在与目标服务器系统、架构和 glibc 兼容的 Linux 环境下载 wheels。Windows 准备机可以使用符合条件的 WSL 或容器。从仓库根目录运行：

   ```sh
   uv run --no-project --python 3.12 --with pip python -m pip download --only-binary=:all: --dest offline/wheels -r backend/knowledge/requirements.txt
   ```

3. 如果采用 uv 安装，准备与服务器匹配的 Linux 版 `uv`。服务器缺少 Python 3.12 时，在联网的 Linux 准备环境额外执行：

   ```sh
   uv python install 3.12 --install-dir offline/python --no-bin
   ```

4. 按原目录结构复制以下内容。传输 `offline/python/` 时保留文件权限和符号链接，例如在 Linux 上用 tar 打包。

   | 路径 | 用途 |
   | --- | --- |
   | `backend/knowledge/`、`config.json` | 后端代码、依赖清单和服务配置 |
   | `frontend/dist-knowledge-base/` | 前端静态文件。若更改了 `frontend_dir`，使用实际配置的目录 |
   | `offline/wheels/` | Python 依赖 |
   | `offline/python/` | 服务器缺少 Python 3.12 时使用的运行时 |
   | `data/` | 已有知识库的主库和全部快照 |
   | `input/`、`attachments/` | 按需携带 Markdown 原稿和附件 |

### 在离线服务器安装

在部署目录根目录执行。使用 uv 且随包带了 `offline/python/` 时，先运行：

```sh
export UV_PYTHON_INSTALL_DIR="$PWD/offline/python"
```

```sh
uv venv --offline --python 3.12 .venv-knowledge
uv pip install --offline --no-index --only-binary=:all: --find-links offline/wheels --python .venv-knowledge -r backend/knowledge/requirements.txt
uv run --offline --no-project --directory backend --python ../.venv-knowledge python -c 'import sqlite3; sqlite3.connect(":memory:").execute("CREATE VIRTUAL TABLE t USING fts5(body)")'
```

若服务器已安装 Python 3.12、venv 和 pip，也可直接使用本地 wheels：

```sh
python3.12 -m venv .venv-knowledge
./.venv-knowledge/bin/python -m pip install --no-index --only-binary=:all: --find-links offline/wheels -r backend/knowledge/requirements.txt
./.venv-knowledge/bin/python -c 'import sqlite3; sqlite3.connect(":memory:").execute("CREATE VIRTUAL TABLE t USING fts5(body)")'
```

两种安装方式都只使用本地 wheels，最后一条命令验证 SQLite 全文检索所需的 FTS5。离线服务器直接使用前端产物，无需安装 Node.js。上线前核对 `config.json` 中的目录和监听地址。

## 安装后启动知识库

下面三种方式都从仓库根目录开始，均无需激活虚拟环境。前端由知识库后端提供，启动一次即可。请使用单工作进程部署，构建任务由该进程调度，任务记录保存在 `data_dir` 下的 `knowledge.db` 中。

**用 uv（Windows PowerShell / Linux，联网和离线均可）**

```sh
uv run --offline --no-project --directory backend --python ../.venv-knowledge python -m knowledge
```

**直接用 Python（Windows PowerShell）**

```powershell
cd backend
..\.venv-knowledge\Scripts\python.exe -m knowledge
```

**直接用 Python（Linux）**

```sh
cd backend
../.venv-knowledge/bin/python -m knowledge
```

启动后打开 [DeepScope 知识库](http://127.0.0.1:9766/) 或 [API 文档](http://127.0.0.1:9766/docs)。远程访问时换成部署服务器的域名或 IP，端口以 `listen_addr` 为准。

## 知识库配置、发布和迁移

### 服务配置

| 配置 | 用途 |
| --- | --- |
| `listen_addr` | HTTP 监听地址，仓库当前配置为 `0.0.0.0:9766`。 |
| `input_dir` | Markdown 根目录，按业务域分子目录，例如 `input/wte-train/`。 |
| `data_dir` | 存放主库 `knowledge.db`、正式快照 `snapshots/<业务域>.sqlite` 和构建日志 `build-logs/`。 |
| `frontend_dir` | 前端构建产物目录，当前配置为 `frontend/dist-knowledge-base/`。省略时后端回退到 `frontend/dist-workbench/`。 |
| `attachments` | 附件目录和 URL 前缀，当前配置将 `attachments/` 映射到 `/assets/`。省略该项可关闭附件服务。 |

相对路径以配置文件所在目录为准。`DEEPSCOPE_CONFIG` 可指定配置文件，`DEEPSCOPE_INPUT_DIR` 和 `DEEPSCOPE_DATA_DIR` 可覆盖对应目录。业务域标题、聚合、属性展示与排序通过 API 写入主 SQLite。

Markdown 可以用 `[下载原始报告](/assets/供应商甲/原始报告.pdf)` 和 `![现场照片](/assets/供应商甲/现场照片.png)` 引用附件，也支持 `assets/…`、`./assets/…` 和 `../assets/…`。文件 URL 支持 GET、HEAD 和 Range，追加 `?download=true` 可强制下载并保留文件名。替换同名文件无需重建快照。使用网关时，将配置的附件 URL 前缀转发给知识库服务。

### 从 Markdown 构建和发布

已有快照可直接启动。首次构建时，将 Markdown 放到 `input/wte-train/` 或对应业务域的目录，启动服务后从另一个终端执行。Windows PowerShell 中使用 `curl.exe`。

```sh
curl --fail-with-body -X POST http://127.0.0.1:9766/api/knowledge/domains/wte-train/build
curl --fail-with-body http://127.0.0.1:9766/api/knowledge/domains/wte-train/build/JOB_ID
```

将 `JOB_ID` 换成第一条请求返回的任务编号。也可通过 `POST /api/domain/{domain}/build` 触发，用 `GET /api/domain/{domain}/status` 查询最近任务。新快照通过校验后才会切换，构建异常时旧版仍可查询。

每个业务域的正式快照为 `snapshots/<业务域>.sqlite`。发布会先复制和校验 SQLite，再原子替换正式文件。任务状态和日志会区分 `publish_copy`、`publish_validate` 和 `publish_install`。如果发布失败，任务响应会提供重试地址。处理文件占用等原因后，重新提交同域构建即可复用暂存快照里内容未变的 Markdown 记录。已有带版本号的快照仍可读取，该域下次成功发布时切换到固定文件名。已有历史文件保留在磁盘上。

`GET /api/tasks` 默认列出排队和运行中的构建。用 `?status=all` 查询历史，用 `domain`、`limit` 和 `offset` 筛选和分页。任务带有 UTC 格式的 `queued_at`、`started_at`、`finished_at`，运行时可以查看 `stage` 和文件计数。待执行任务的开始时间为 `null`。同一个业务域已有活跃任务时，重复提交返回 `409` 和原任务的域、编号、状态及日志路径。任务结束后，可以再次提交构建。

服务重启时，遗留的排队和运行记录会标为 `interrupted`，其 `finished_at` 记录发现中断的时间。已完成任务和日志可继续查询。

`POST /api/tasks/JOB_ID/cancel` 取消单个构建。排队任务立即变为 `cancelled`。运行任务先返回 `cancelling`，等工作线程到达下一处检查点才变为 `cancelled`。已经完成的任务返回 `409`。取消会保留当前已发布的快照，其他业务域的构建可继续运行。

任务响应的 `log_file` 是相对于 `data_dir` 的日志路径，格式为 `build-logs/<业务域>/<任务 ID>.log`。任务开始时创建文件，记录开始时间、Markdown 文件总数、已处理数和剩余数。处理文件时最多每秒写入一次进度，阶段切换和任务结果会立即写入。增量构建中检查后跳过的文件也计入已处理数。

使用默认的 `data_dir` 时，可以从项目根目录在 PowerShell 中实时查看日志：

```powershell
Get-Content -LiteralPath .\data\build-logs\wte-train\JOB_ID.log -Encoding UTF8 -Wait
```

### 迁移旧工作台

从旧工作台的配置库导入生效设置时，目标配置库须为空。从仓库根目录执行，并替换源数据库路径：

```sh
uv run --offline --no-project --directory backend --python ../.venv-knowledge python -m knowledge.import_settings /path/to/workbench/data/config.db
```

如有现成快照，可在服务启动后直接上传。后续仍可从 Markdown 重新构建。

```sh
curl --fail-with-body -X PUT -H "Content-Type: application/octet-stream" --data-binary "@wte-train.sqlite" http://127.0.0.1:9766/api/knowledge/domains/wte-train/snapshot
```

也可单独运行构建器，将快照输出到指定目录：

```sh
uv run --offline --no-project --directory backend --python ../.venv-knowledge python -m knowledge.builder ../input/wte-train ../offline/deepscope-export
```

## 原版通用图谱安装与部署

### 本地开发和预览

从仓库根目录执行。演示后端使用 `backend/pyproject.toml` 和 `backend/uv.lock`，需要 Python 3.14 或更高版本，默认监听 `8002`。

**用 uv（Windows PowerShell / Linux）**

```sh
uv run --directory backend --locked python server.py --port 8002
```

**直接用 Python**

以下命令使用已装好演示后端依赖的 `backend/.venv/`，也可将解释器路径换成实际环境的路径。

Windows PowerShell：

```powershell
cd backend
.\.venv\Scripts\python.exe server.py --port 8002
```

Linux：

```sh
cd backend
./.venv/bin/python server.py --port 8002
```

**启动前端开发服务（Windows PowerShell / Linux）**

另开终端，在仓库根目录执行。已经安装过前端依赖时，可直接运行第二条命令。

```sh
npm --prefix frontend ci
npm --prefix frontend run dev
```

开发页默认在 [localhost:5173](http://localhost:5173/)。前端通常通过 `app-config.json` 访问后端。使用相对 API 地址时，开发模式下 Vite 按 [vite.config.ts](./frontend/vite.config.ts) 的规则代理，普通图谱 API 默认走 `8002`，部分工作台接口走 `28085`。

### 构建和部署

在联网机器安装前端依赖后构建。如需本地预览，再运行第二条命令。

```sh
npm --prefix frontend run build
npm --prefix frontend run preview
```

将 `frontend/dist/` 整个复制到服务器，用 Nginx 等静态服务托管。示例见 [nginx示例](./nginx示例)。服务器可以离线托管这份产物，无需 Node.js。部署时直接编辑 `dist/app-config.json`，源码对应 `frontend/public/app-config.json`。将 `apiBaseUrl` 设为空字符串以通过同域 `/api/` 反向代理，或设为浏览器可访问的后端地址并配置 CORS。更多字段见 [通用图谱前端配置](./frontend/Readme.md)。

如果图谱和知识库部署在同一服务，也可用 `/deepscope/index.html?domain=demo-region&node=人员/person-00022&expand=0` 访问原版图谱，图谱请求仍按前端配置发送。

## 接口设计

原版通用图谱的基础接口如下，详细参数和模型定义见 [API 文档](./API文档.md)。

| 方法 | 路径 | 说明 |
|------|------|------|
| GET | `/api/domains` | 获取可用业务域列表 |
| GET | `/api/graph/initial` | 初始图谱加载（由后端配置决定） |
| POST | `/api/graph/expand` | BFS 多层展开（后端全量返回，前端去重） |
| POST | `/api/graph/neighbors` | 分页加载直接邻居（后端排除 excludeIds） |
| GET | `/api/graph/nodes` | 按 ID 查询节点（URL 首屏定位用） |

### 节点探索 API（双版本）

202605 旧版本中只有一个节点探索接口，同时包含深度、广度指定和分批加载功能。
202606 经考虑，旧版本存在多级深度下的设计逻辑问题，将该接口拆分为两个独立版本：

> 两个 API 本身都是**幂等**的（相同请求体 = 相同响应）。区别在于**前端按钮**行为：
> - **多层展开按钮**：前端的 `m`、`n` 不变的情况下，每次发相同参数；适合首屏触发和 URL 指定
> - **更多邻居按钮**：每次需要前端根据已加载数据计算 `excludeIds`，参数随状态变化

- **expand**：后端根据 `m`（每层邻居数）、`n`（深度）参数，全量返回发现的所有节点和边，**不接收 `excludeIds`**，前端负责去重合并。避免跨节点展开时桥接边丢失。
- **neighbors**：后端接收 `excludeIds` 排除已加载邻居，根据 `limit`（每批数量）参数返回下一批。由于始终查询同一节点，排除不会导致边丢失。后端决定返回节点的范围（例如多层查询的层数限制）。

## 测试指南

### URL 首屏节点参数测试

假设前端运行在 `http://localhost:4173`，后端已启动并包含 `demo-region` domain：

1. **自动展开邻居（默认）**
   ```
   http://localhost:4173/?domain=demo-region&node=人员/person-00022
   ```
   - 预期：首屏只显示 `person-00022` 一个节点，然后高亮选中并自动展开邻居子图（展开参数走 UI 默认配置）。

2. **指定展开广度/深度（独立于 UI）**
   ```
   http://localhost:4173/?domain=demo-region&node=人员/person-00022&m=5&n=2
   ```
   - 预期：高亮选中后自动展开子图，m=5（每层 5 个邻居）、n=2（深度 2 层）。UI 滑块配置不受影响。

3. **仅指定广度**
   ```
   http://localhost:4173/?domain=demo-region&node=人员/person-00022&m=3
   ```
   - 预期：m=3（每层 3 个邻居），n 走 exploreConfig 默认值（通常 n=1）。

4. **仅渲染中心节点，不自动展开**
   ```
   http://localhost:4173/?domain=demo-region&node=人员/person-00022&expand=0
   ```
   - 预期：首屏只显示 `person-00022`，节点被选中，但不调用 `expandNode`，画布保持单节点状态。

5. **不指定 domain（使用默认）**
   ```
   http://localhost:4173/?node=人员/person-00022
   ```
   - 预期：使用首个可用 domain 查询节点。

6. **指定多个节点（逗号分隔）**
   ```
   http://localhost:4173/?domain=demo-region&node=项目/proj-00093,项目/proj-00171,项目/proj-00172
   ```
   - 预期：首屏同时显示三个项目节点，可分别点击展开各自的邻居。

7. **节点 ID 不存在**
   ```
   http://localhost:4173/?node=不存在的节点
   ```
   - 预期：`/api/graph/nodes` 返回空数组，画布无节点，显示空白或 loading 状态。

8. **通过 filter 参数传递筛选条件**
   ```
   http://localhost:4173/?filter=%7B%22project%22%3A%22aaa%22%2C%22type%22%3A%5B%22%E9%A1%B9%E7%9B%AE%22%5D%7D
   ```
   - 预期：页面加载后筛选条件解析存入全局状态，后续点击节点展开（`POST /api/graph/expand`）或加载更多邻居（`POST /api/graph/neighbors`）时，请求体自动附带 `filter` 字段。
   - 编码前 JSON：`{"project":"aaa","type":["项目"]}`

### Bruno API 测试

项目内置 Bruno 测试集合，位于 `backend/tests/bruno/DeepScope/`，覆盖所有 5 个接口。用 [Bruno](https://www.usebruno.com/) 打开该目录即可使用。

---

**文档版本**：2.0  
**最后更新**：2026-06-09  
