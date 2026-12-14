# DeepScope

Markdown 知识库读取原稿、发布 SQLite 快照，并提供页面、搜索和图谱查询。原版通用图谱也可单独运行，使用自己的演示后端或已有图谱 API。

麒麟服务器使用 Docker 运行环境镜像部署时，按 [Docker 部署文档](./Docker部署.md)操作，包含镜像构建、离线交付、文件挂载及 systemd 服务配置。

- [服务器环境前提](#服务器环境前提)
- [知识库部署文件清单](#知识库部署文件清单)
- [Markdown 知识库联网安装与启动](#markdown-知识库联网安装与启动)
- [Markdown 知识库 Linux 离线部署](#markdown-知识库-linux-离线部署)
- [安装后启动知识库](#安装后启动知识库)
- [Linux systemd 服务部署](#linux-systemd-服务部署)
- [知识库配置、发布和迁移](#知识库配置发布和迁移)
- [原版通用图谱安装与部署](#原版通用图谱安装与部署)
- [接口设计](#接口设计) · [测试指南](#测试指南)

## 服务器环境前提

部署前先安装好所选版本的 Python。采用 uv 安装依赖时，也先安装好 uv。Python 和 uv 的安装作为服务器环境准备单独完成。项目的 `offline/` 只存放 Python 依赖包。

先确认 Python 命令能够输出实际版本。

**Windows PowerShell**

```powershell
python --version
```

如果已安装 Python 启动器，也可执行 `py --version`。需要选择版本时使用 `py -3.14`。如果 `python --version` 没有输出，先执行 `Get-Command python` 查看命令位置；若指向 WindowsApps，检查 Windows 的 Python 应用执行别名和实际 Python 安装路径。

**Linux**

```sh
python3 --version
```

若本机使用 `python` 命令，则执行 `python --version`。后文中的解释器命令均按实际安装情况调整。知识库可选择 CPython 3.12 或 3.14，原版图谱演示后端要求 Python 3.14 或更高版本。

使用 uv 时再检查 `uv --version`。使用 pip 时，创建虚拟环境后执行该环境的 `python -m pip --version`。第三方依赖统一按后面的安装步骤处理。

## 知识库部署文件清单

联网部署由服务器下载项目依赖，离线部署提前下载依赖包并复制到服务器。两种方式均先完成上面的服务器环境准备。两种方式均按下表复制到服务器的同一个 `DeepScope/` 目录，保留相对路径。下面采用在准备机完成前端构建、服务器提供页面和 API 的方式。

| 复制的文件或目录 | 联网服务器 | 离线服务器 | 说明 |
| --- | --- | --- | --- |
| `backend/knowledge/` 整个目录 | 必需 | 必需 | 包含所有 Python 模块及 `requirements.txt` |
| `config.json` | 必需 | 必需 | 放在部署根目录，检查监听地址及各目录路径 |
| `frontend/dist-knowledge-base/` 整个目录 | 必需 | 必需 | 先在准备机按下节构建。含 HTML、assets 和运行时配置，实际位置与 `frontend_dir` 一致 |
| `data/` 整个目录 | 迁移已有知识库时复制 | 迁移已有知识库时复制 | 同时包含 `knowledge.db` 和 `snapshots/`。全新部署会初始化数据目录 |
| `input/` | 需要在服务器从 Markdown 构建时复制 | 需要在服务器从 Markdown 构建时复制 | 保留业务域子目录 |
| `attachments/` | 使用本地附件时复制 | 使用本地附件时复制 | 实际位置按 `attachments.directory` 配置 |
| `offline/wheels/` | 由服务器联网安装依赖 | 必需 | 按服务器平台及所选 Python 版本准备 |

例如，使用已有知识库且服务器已有 Python 的部署目录为：

```text
DeepScope/
├── config.json
├── backend/
│   └── knowledge/
├── frontend/
│   └── dist-knowledge-base/
├── data/                         # 已有知识库
├── input/                        # 按需
├── attachments/                  # 按需
└── offline/
    └── wheels/                   # 离线安装时携带
```

联网部署时，在准备机构建前端、按表复制文件，然后在服务器的 `DeepScope/` 根目录执行[后端安装命令](#markdown-知识库联网安装与启动)，完成后按[启动步骤](#安装后启动知识库)运行。服务器直接提供已构建的前端。若选择在服务器构建前端，则先复制 `frontend/` 的源码、`public/`、HTML、`package.json`、`package-lock.json` 和构建配置，并在服务器准备 Node.js 后执行前端构建步骤。


离线部署时，先在联网准备机生成前端和离线材料，按表复制文件，再执行[离线安装](#在离线服务器安装)和[启动步骤](#安装后启动知识库)。虚拟环境在目标服务器上重新创建。

打包命令：
```
.\.venv-knowledge\Scripts\python.exe backend\tools\package_release.py --skip-build
```

迁移已有知识库时，先停止源服务，再复制完整 `data/`，保持主库和快照的一致性。配置使用自定义目录时，复制对应实际目录并更新服务器配置。

## Markdown 知识库联网安装与启动

构建前端需要 Node.js 22.12+。知识库的安装命令可以使用本机的 CPython，例如 3.12 或 3.14。原版图谱演示后端在 `backend/pyproject.toml` 中声明需要 Python 3.14 或更高版本。以下步骤从仓库根目录开始。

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
uv venv .venv-knowledge
uv pip install --python .venv-knowledge -r backend/knowledge/requirements.txt
```

`uv` 选择已准备好的 Python。若本机有多个 Python，可用 `uv venv --python 3.14 .venv-knowledge` 明确选择版本。

**用 Python 和 pip 安装后端（不使用 uv）**

Windows PowerShell：

```powershell
py --version
py -m venv .venv-knowledge
.\.venv-knowledge\Scripts\python.exe -m pip install -r backend/knowledge/requirements.txt
```

Linux：

```sh
python3 --version
python3 -m venv .venv-knowledge
./.venv-knowledge/bin/python -m pip install -r backend/knowledge/requirements.txt
```

先确认版本输出是准备使用的 Python。若默认解释器版本不同，Windows 可将 `py` 换成 `py -3.14`，Linux 可将 `python3` 换成 `python3.14` 或解释器完整路径。安装完成后按[安装后启动知识库](#安装后启动知识库)选择启动命令。

## Markdown 知识库 Linux 离线部署

以下以 Linux x86_64、glibc 2.17+、CPython 3.12 为示例。离线下载需要明确目标 Python 版本，选择 3.14 时按下面的版本对应表调整下载和创建环境命令。准备机可以是 Windows 或 Linux，下载的 wheels 必须匹配服务器平台及已安装的 Python。ARM64、Alpine 等环境需要调整目标平台参数。

### 在联网机器准备

1. 按[前端构建步骤](#markdown-知识库联网安装与启动)生成 `frontend/dist-knowledge-base/`。前端可以在 Windows 上构建。
2. 在 Windows PowerShell 或 Linux 上指定目标平台下载 wheels。从仓库根目录运行下面这条命令，下载 Linux x86_64 / CPython 3.12 的包：

   ```sh
   uv run --no-project --python 3.12 --with pip python -m pip download --only-binary=:all: --platform manylinux_2_17_x86_64 --platform manylinux2014_x86_64 --implementation cp --python-version 3.12 --abi cp312 --dest offline/wheels -r backend/knowledge/requirements.txt
   ```

   先按[服务器环境确认步骤](#确认服务器环境并填写平台参数)确认平台和目标 Python 版本，其余参数照抄。

3. 按[知识库部署文件清单](#知识库部署文件清单)的离线服务器列复制文件。`offline/wheels/` 中的 `.whl` 是普通文件，可直接在 Windows 下载、复制到 Linux。

### 确认服务器环境并填写平台参数

使用普通的 64 位 CPython 时，`--implementation cp` 和其他安装选项保持原样。需要确认平台，以及目标 Python 的主次版本。版本和 ABI 按下面的对应关系一起填写：

| 服务器已安装的 Python | 下载命令中的版本和 ABI | 离线创建环境 |
| --- | --- | --- |
| CPython 3.12 | `--python-version 3.12 --abi cp312` | `uv venv --offline --python 3.12` |
| CPython 3.14 | `--python-version 3.14 --abi cp314` | `uv venv --offline --python 3.14` |

完整下载命令中，`uv run --python 3.12` 选择准备机运行 pip 的解释器，可沿用准备机已有版本。`pip download --python-version` 和 `--abi` 必须对应目标服务器。选择 3.14 时，将下文目标服务器检查命令中的 `python3.12` 换成 `python3.14` 或实际解释器路径。

**第一步，在目标 Linux 服务器查看 CPU 架构。无需安装 Python。**

```sh
uname -m
```

输出 `x86_64` 时，使用下面表格中的 x86_64 参数。输出 `aarch64` 时，使用 ARM64 参数。

**第二步，在同一台服务器查看系统 C 库版本。无需安装 Python。**

```sh
getconf GNU_LIBC_VERSION
```

例如输出 `glibc 2.28`，表示 glibc 版本是 2.28，满足本文示例要求的 2.17 或更高版本。如果这条命令报错，再执行：

```sh
ldd --version
```

输出包含 `musl` 时，使用 musllinux 参数，版本从输出中的 `Version` 行读取。按两步输出选择下载命令中的平台参数：

| `uname -m` 输出 | C 库检查结果 | 下载命令使用的参数 |
| --- | --- | --- |
| `x86_64` | glibc 2.17 或更高 | `--platform manylinux_2_17_x86_64 --platform manylinux2014_x86_64`，可直接使用上面的完整命令 |
| `aarch64` | glibc 2.17 或更高 | `--platform manylinux_2_17_aarch64 --platform manylinux2014_aarch64`，替换上面完整命令的两个平台参数 |
| `x86_64` | musl 1.2.x | `--platform musllinux_1_2_x86_64`，替换上面完整命令的两个平台参数 |
| `aarch64` | musl 1.2.x | `--platform musllinux_1_2_aarch64`，替换上面完整命令的两个平台参数 |

`manylinux_2_17` 表示 wheel 要求的最低 glibc 版本为 2.17，服务器可以使用更高版本。`manylinux2014` 是这一基线的旧命名。以上是常见环境的取值，其他架构、更旧的 C 库需要按实际支持的标签选择。标签规则见 [Python wheel 平台标签规范](https://packaging.python.org/en/latest/specifications/platform-compatibility-tags/)。

**第三步，如果准备复用服务器已有的 Python，先查看默认解释器的版本。**

```sh
python3 --version
```

再用实际部署的解释器确认实现和位数。以下以 3.12 为例，使用 3.14 时替换为 `python3.14`：

```sh
python3.12 -c 'import platform, struct, sys; print(platform.python_version()); print(sys.implementation.name); print(struct.calcsize("P") * 8)'
```

预期依次输出所选版本的 `3.12.x` 或 `3.14.x`、`cpython`、`64`。如果找不到所选版本的解释器，先按服务器环境准备流程安装 Python，再重新检查。如果解释器安装在其他位置，使用其完整路径。

**下载提示某个依赖找不到匹配版本时，进一步确认服务器支持的平台标签。**

在目标服务器用部署时的 Python 执行，需要该解释器已安装 pip：

```sh
python3.12 -m pip debug --verbose
```

在输出的 `Compatible tags` 下查找以 `cp312-cp312-` 开头的行，3.14 则查看 `cp314-cp314-`。例如 `cp312-cp312-manylinux_2_28_x86_64` 表示该服务器也接受 `manylinux_2_28_x86_64`。如果依赖只提供该基线的 wheel，可在下载命令中再加 `--platform manylinux_2_28_x86_64`。保留较旧的平台参数，可以同时下载其他依赖提供的旧基线 wheels。命令说明见 [pip debug 文档](https://pip.pypa.io/en/stable/cli/pip_debug/)。

这些参数用于选择兼容的依赖包。服务器先完成前面的 Python 环境准备。本文示例的平台参数已显式指定，Windows 准备机可以直接下载 Linux wheels。跨平台下载的默认行为见 [pip download 文档](https://pip.pypa.io/en/stable/cli/pip_download/)。

### 在离线服务器安装

确认服务器环境检查通过后，在部署目录根目录执行。以下以服务器已安装 Python 3.12 为例，使用 3.14 时替换版本号。

```sh
uv venv --offline --python 3.12 .venv-knowledge
uv pip install --offline --no-index --only-binary=:all: --find-links offline/wheels --python .venv-knowledge -r backend/knowledge/requirements.txt
```

若服务器已安装所选版本的 Python、venv 和 pip，也可直接使用本地 wheels。确认下面 `python3` 的版本与下载 wheels 时指定的版本一致：

```sh
python3 --version
python3 -m venv .venv-knowledge
./.venv-knowledge/bin/python -m pip install --no-index --only-binary=:all: --find-links offline/wheels -r backend/knowledge/requirements.txt
```

两种安装方式都只使用本地 wheels。离线服务器直接使用前端产物，无需安装 Node.js。上线前核对 `config.json` 中的目录和监听地址。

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

## Linux systemd 服务部署

联网和离线安装完成后，使用同一份服务配置。以下示例将项目部署在 `/opt/DeepScope`，用现有的普通部署用户运行。根据实际情况修改部署路径，确保该用户能读取代码、配置、前端和原稿，能写入 `config.json` 中配置的 `data_dir` 及其内容，使用附件时也能读取附件目录。虚拟环境须在目标服务器创建，且运行用户能访问其 Python 解释器。

先以部署用户在终端确认启动正常，测试完成后按 Ctrl+C 退出：

```sh
cd /opt/DeepScope/backend
/opt/DeepScope/.venv-knowledge/bin/python -m knowledge
```

仍以该普通用户执行以下命令，创建 `/etc/systemd/system/deepscope.service`。其中 `$(id -un)` 会写入当前用户名，部署目录使用实际绝对路径。

```sh
sudo tee /etc/systemd/system/deepscope.service > /dev/null <<EOF
[Unit]
Description=DeepScope Knowledge Service
After=network.target

[Service]
Type=simple
User=$(id -un)
WorkingDirectory=/opt/DeepScope/backend
Environment=DEEPSCOPE_CONFIG=/opt/DeepScope/config.json
Environment=PYTHONUNBUFFERED=1
ExecStart=/opt/DeepScope/.venv-knowledge/bin/python -m knowledge
Restart=on-failure
RestartSec=5
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
EOF
```

服务直接使用已经装好依赖的虚拟环境 Python。uv 和 pip 创建的环境均可使用这份配置。单个服务进程同时提供知识库 API 和构建后的前端。

**加载配置、设置开机启动并立即启动**

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now deepscope.service
sudo systemctl status deepscope.service --no-pager
curl --fail http://127.0.0.1:9766/api/knowledge/domains
```

端口按 `config.json` 的 `listen_addr` 调整。状态应为 `active (running)`，接口检查应返回业务域 JSON。

**查看日志和管理服务**

```sh
sudo journalctl -u deepscope.service -n 100 --no-pager
sudo journalctl -u deepscope.service -f
sudo systemctl restart deepscope.service
sudo systemctl stop deepscope.service
```

这些命令按需分别执行。实时日志使用 Ctrl+C 退出。启动失败时先查看 `status` 和日志，核对 Python 路径、工作目录、配置、读写权限和端口占用。停止服务并取消开机启动可执行 `sudo systemctl disable --now deepscope.service`。

**更新部署**

先执行 `sudo systemctl stop deepscope.service`，更新后端和前端文件，保留已有配置及数据。依赖变化时，按联网或离线安装步骤更新同一个虚拟环境。完成后执行 `sudo systemctl start deepscope.service`，再次检查状态和接口。修改了 service 文件时，先执行 `sudo systemctl daemon-reload` 再启动。

如需把原版图谱演示后端也注册为独立服务，使用 `/etc/systemd/system/deepscope-graph.service`，沿用上面的配置，将 `Description` 改为图谱服务说明，`ExecStart` 改为 `/opt/DeepScope/backend/.venv/bin/python /opt/DeepScope/backend/server.py --port 8002`。`WorkingDirectory` 仍为 `/opt/DeepScope/backend`，环境须提前安装演示后端依赖。对应管理命令中的服务名也改为 `deepscope-graph.service`。

systemd 配置项说明见 [systemd.service](https://www.freedesktop.org/software/systemd/man/latest/systemd.service.html) 和 [systemd.exec](https://www.freedesktop.org/software/systemd/man/latest/systemd.exec.html)。

## 知识库配置、发布和迁移

### 服务配置

| 配置 | 用途 |
| --- | --- |
| `listen_addr` | HTTP 监听地址，仓库当前配置为 `0.0.0.0:9766`。 |
| `input_dir` | Markdown 根目录，按业务域分子目录，例如 `input/wte-train/`。 |
| `data_dir` | 存放主库 `knowledge.db`、正式快照 `snapshots/<业务域>.sqlite` 和构建日志 `build-logs/`。 |
| `frontend_dir` | 前端构建产物目录，当前配置为 `frontend/dist-knowledge-base/`。省略时后端回退到 `frontend/dist-workbench/`。 |
| `attachments` | 附件目录和 URL 前缀，当前配置将 `FileAssets/` 映射到 `/FileAssets/`。省略该项可关闭附件服务。 |

相对路径以配置文件所在目录为准。`DEEPSCOPE_CONFIG` 可指定配置文件，`DEEPSCOPE_INPUT_DIR` 和 `DEEPSCOPE_DATA_DIR` 可覆盖对应目录。业务域标题、聚合、属性展示与排序通过 API 写入主 SQLite。

主库的配置分为 `kb_domain_config`（业务域设置）、`kb_subject_config`（文件夹主体设置）和 `kb_dimension_config`（主体的聚合与属性字段明细）。根目录也是文件夹主体。首次以新版启动时，旧配置表会在同一事务内迁移。升级前可按上文的迁移方法备份 `data/`。原有配置接口仍可使用，其中域接口的 `aggregation.default` 映射到根目录主体。需要直接维护根目录时，可用 `/api/domain/{domain}/_folder/`。

通过独立地址 `/deepscope/index.html?knowledge-config=` 访问配置工作台。它提供只读的主体列表和主从详情。列表包含根目录和已配置的目录主体。详情显示本级主体、聚合与属性字段，以及继承来源。工作台使用 `GET /api/knowledge/config/subjects?domain=<域>` 和 `GET /api/knowledge/config/subjects/detail?domain=<域>&folder=<目录>`。

Markdown 可以用 `[下载原始报告](/FileAssets/供应商甲/原始报告.pdf)` 和 `![现场照片](/FileAssets/供应商甲/现场照片.png)` 引用当前站点的附件，路径前缀应与 `attachments.url_path` 一致。绝对 URL 保留原始地址。`Assets/编号.md` 指向业务域内的知识页。文件 URL 支持 GET、HEAD 和 Range，追加 `?download=true` 可强制下载。替换同名文件无需重建快照。使用网关时，将配置的附件 URL 前缀转发给知识库服务。

外部链接由浏览器直接访问。链接上的 `download` 会保留，浏览器未下载时会在新标签页打开原地址。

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
uv run --offline --no-project --directory backend --python ../.venv-knowledge python -m knowledge.builder ../input/wte-train ../exports/deepscope-export
```

## 原版通用图谱安装与部署

### 通用图谱部署文件清单

前端对接已有图谱 API 时，将 `frontend/dist/` 整个目录复制到静态服务器，并修改其中的 `app-config.json`。联网和离线服务器使用相同的前端文件。

如果同时部署本仓库的演示后端，按以下清单保留相对路径复制：

| 复制的文件或目录 | 联网服务器 | 离线服务器 |
| --- | --- | --- |
| `frontend/dist/` | 必需，先在准备机构建 | 必需，先在准备机构建 |
| `backend/server.py`、`backend/demo/` 整个目录 | 演示后端必需 | 演示后端必需 |
| `backend/pyproject.toml`、`backend/uv.lock` | 演示后端安装依赖时使用 | 作为演示后端的依赖版本依据 |
| `backend/*.db` 中要展示的业务域数据库 | 演示后端按需复制，每个数据库文件名对应一个域 | 相同 |
| 演示后端的离线依赖包 | 由服务器联网安装依赖 | 提前准备并携带，版本按 `backend/uv.lock` 导出，wheels 匹配服务器平台和 Python 3.14 |

演示后端的依赖包括 PyJWT。知识库的 `backend/knowledge/requirements.txt` 及其 wheels 适用于知识库服务，演示后端按自己的锁文件准备。安装完成后使用本节的启动命令。Nginx 部署时按[nginx示例](./nginx示例)设置前端目录及 API 代理。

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
