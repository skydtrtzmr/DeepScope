# Docker 运行环境镜像部署

目标服务器为 Kylin Linux Advanced Server V10（Sword）、x86_64、内核 4.19.90，Docker Engine 19.03.0、API 1.40。本文适用于 Markdown 知识库服务。

镜像提供 Python 和 [知识库依赖](./backend/knowledge/requirements.txt)。后端代码、构建后的前端、配置、原稿、附件及数据库从宿主机挂载。代码或前端更新后重启容器，依赖变化时重新构建镜像。

## 联网机器构建镜像

准备可运行 Linux 容器的 Docker 和 Buildx。在 Windows 上使用 Docker Desktop 的 Linux 容器模式。从仓库根目录执行：

```sh
docker version
docker buildx version
docker buildx build --platform linux/amd64 --provenance=false --sbom=false --load -f deploy/docker/runtime.Dockerfile -t deepscope-runtime:py312-v1 .
```

构建文件为 [runtime.Dockerfile](./deploy/docker/runtime.Dockerfile)。默认基础镜像是 `python:3.12-slim-bullseye`，并在构建文件中固定其 SHA256 摘要，针对旧 Docker 选择 Debian Bullseye 的 glibc 基线。构建时检查依赖一致性、SQLite FTS5 和线程池执行，并在镜像内 `/opt/deepscope/installed-requirements.txt` 保存实际安装版本。

镜像按 `linux/amd64` 单平台构建。构建上下文由专用 dockerignore 限制到依赖清单及构建文件。基础镜像标签可能更新，正式交付时保存镜像 ID、基础镜像摘要和依赖版本，交付镜像使用唯一版本标签。再次构建请使用新标签。

旧 Docker/runc 对较新 glibc 存在线程创建兼容问题。上述基础镜像选择旨在降低该风险，最终须在目标服务器验证启动和一次 Markdown 构建。相关背景见 [Moby 兼容问题](https://github.com/moby/moby/issues/42680)。

### 导出镜像

构建成功后，从仓库根目录执行。Windows PowerShell 和 Linux 命令相同：

```sh
docker image inspect deepscope-runtime:py312-v1
docker run --rm deepscope-runtime:py312-v1 cat /opt/deepscope/installed-requirements.txt
docker save -o deepscope-runtime-py312-v1.tar deepscope-runtime:py312-v1
```

tar 文件生成在仓库根目录。交付前记录 SHA256。

Windows PowerShell：

```powershell
Get-FileHash .\deepscope-runtime-py312-v1.tar -Algorithm SHA256
```

Linux：

```sh
sha256sum deepscope-runtime-py312-v1.tar
```

大文件可保存在仓库之外。镜像使用 Docker 格式导出，以便目标服务器通过 `docker load` 导入。说明见 [Docker 镜像导出](https://docs.docker.com/reference/cli/docker/image/save/)。

## 准备前端和交付文件

在联网准备机的仓库根目录执行：

```sh
cd frontend
npm ci
npx vite build --config vite.workbench.config.ts
cd ..
```

将下列文件复制到目标服务器，应用文件以 `/opt/DeepScope/` 为示例根目录，镜像 tar 可单独存放。实际部署目录可修改，后续挂载命令同步调整。

| 文件或目录 | 用途 |
| --- | --- |
| `deepscope-runtime-py312-v1.tar` | 已安装 Python 和全部运行依赖的镜像 |
| `backend/knowledge/` 整个目录 | 后端 Python 模块 |
| `frontend/dist-knowledge-base/` 整个目录 | HTML、assets、运行时前端配置等构建产物 |
| `config.json` | 服务监听、数据和前端目录配置 |
| `data/` | 迁移已有知识库时复制主库、全部快照及构建日志，首次部署自动初始化 |
| `input/` | 需要从原稿构建的业务域目录 |
| `attachments/` | 原稿引用的附件，按需复制 |

迁移已有数据库时先停止源服务，再复制完整 `data/`，保证主库和快照一致。Python 和依赖由镜像提供，宿主机可保留已有 Python。

## 在目标服务器导入并创建容器

先确认 Docker 服务可用，核对文件 SHA256，再导入：

```sh
sudo docker version
sha256sum deepscope-runtime-py312-v1.tar
sudo docker load -i deepscope-runtime-py312-v1.tar
sudo docker image inspect deepscope-runtime:py312-v1 --format '{{.Os}}/{{.Architecture}}'
```

```sh
sudo docker load -i /opt/DeepScope/deepscope-runtime-py312-v1.tar
```

最后一条应输出 `linux/amd64`。

检查宿主机 `/opt/DeepScope/config.json`，本文挂载命令使用以下相对路径：

```json
{
  "listen_addr": "0.0.0.0:9766",
  "input_dir": "./input/",
  "data_dir": "./data/",
  "frontend_dir": "./frontend/dist-knowledge-base/",
  "attachments": {
    "directory": "./attachments/",
    "url_path": "FileAssets"
  }
}
```

附件 URL 前缀按业务实际配置，已有 Markdown 的引用应与其一致。`listen_addr` 绑定容器内的 `0.0.0.0`。前端、代码、配置和原稿只读挂载，数据库目录读写挂载。

以下以现有普通部署用户操作。确认该用户能读应用文件、能写 `data/`。创建需要挂载的目录，再创建容器：

```sh
cd /opt/DeepScope
mkdir -p data input attachments
test -f config.json
test -f backend/knowledge/__main__.py
test -f frontend/dist-knowledge-base/index.html
sudo docker create --name deepscope --init --restart=no --user "$(id -u):$(id -g)" -p 9766:9766 --mount type=bind,src=/opt/DeepScope/backend/knowledge,dst=/app/backend/knowledge,readonly --mount type=bind,src=/opt/DeepScope/frontend/dist-knowledge-base,dst=/app/frontend/dist-knowledge-base,readonly --mount type=bind,src=/opt/DeepScope/config.json,dst=/app/config.json,readonly --mount type=bind,src=/opt/DeepScope/data,dst=/app/data --mount type=bind,src=/opt/DeepScope/input,dst=/app/input,readonly --mount type=bind,src=/opt/DeepScope/attachments,dst=/app/attachments,readonly deepscope-runtime:py312-v1
```

三个 `test` 检查均应成功后再创建容器。容器名称 `deepscope` 用于后续 systemd 配置。命令中的用户 ID 和组 ID 来自当前部署用户。如果 `/opt/DeepScope` 由管理员创建，先由管理员按实际账号配置读取权限和数据目录写入权限。系统启用 SELinux 时，目录还须满足容器访问策略，出现拒绝访问时结合审计日志处理。

若服务器已有直接运行的 DeepScope 服务占用 9766，先停止该服务。然后手动启动容器并验证：

```sh
sudo docker start deepscope
sudo docker logs --tail 100 deepscope
curl --fail http://127.0.0.1:9766/api/knowledge/domains
```

浏览器访问 `http://服务器IP:9766/`。接口返回业务域 JSON，首页可以加载前端资源。

准备一个小的测试业务域，例如 `input/docker-smoke/` 中放一份 Markdown，触发构建并确认任务成功：

```sh
curl --fail -X POST http://127.0.0.1:9766/api/knowledge/domains/docker-smoke/build
curl --fail http://127.0.0.1:9766/api/knowledge/domains/docker-smoke/build/JOB_ID
```

第二条命令将 `JOB_ID` 换成构建请求返回的编号。首次响应可能仍在运行，继续查询至 `succeeded` 或 `failed`。测试须覆盖线程池、FTS5 和数据库写入。失败时查看任务错误及容器日志。

## 注册 systemd 服务

手动验证完成后停止容器：

```sh
sudo docker stop -t 60 deepscope
command -v docker
```

下面假设 Docker 命令为 `/usr/bin/docker`，如上条命令输出不同路径，修改 `ExecStart` 和 `ExecStop`。

```sh
sudo tee /etc/systemd/system/deepscope.service > /dev/null <<'EOF'
[Unit]
Description=DeepScope Knowledge Container
Requires=docker.service
After=docker.service

[Service]
Type=simple
ExecStart=/usr/bin/docker start --attach deepscope
ExecStop=/usr/bin/docker stop -t 60 deepscope
Restart=on-failure
RestartSec=5
TimeoutStopSec=90

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now deepscope.service
sudo systemctl status deepscope.service --no-pager
```

systemd 管理容器进程的启停和异常重启，容器创建时使用 `--restart=no`。已有同名的直接 Python 服务时，先停止旧服务，再用此配置替换其 unit 文件。

常用管理命令分别执行：

```sh
sudo systemctl stop deepscope.service
sudo systemctl start deepscope.service
sudo systemctl restart deepscope.service
sudo journalctl -u deepscope.service -n 100 --no-pager
sudo docker logs --tail 100 deepscope
```

## 更新和回退

更新代码或前端时，先 `sudo systemctl stop deepscope.service`，更新宿主机挂载的代码和前端文件，保留配置及数据，再 `sudo systemctl start deepscope.service`。整体替换被挂载的配置文件后也通过停止再启动容器使新文件生效。

依赖变化时，以新镜像标签重新构建和导出。在目标服务器导入新镜像，停止服务，执行 `sudo docker rm deepscope` 删除已停止的容器，再按创建命令使用新镜像标签创建同名容器，最后启动服务。数据保存在挂载目录中。

回退时使用保留的旧版镜像和匹配的代码、前端。更新前备份配置和数据，涉及数据格式变化时核对回退兼容性。

## 验证记录

2026-12-04 首次构建及本机挂载验证完成。

| 项目 | 本次结果 |
| --- | --- |
| 镜像标签 | `deepscope-runtime:py312-v1` |
| 平台 | `linux/amd64` |
| Python / glibc / SQLite | 3.12.11 / 2.31 / 3.34.1 |
| 直接依赖 | FastAPI 0.165.1、Uvicorn 0.55.0、PyYAML 6.0.4、markdown-it-py 4.1.0 |
| 导出文件 | `deepscope-runtime-py312-v1.tar`，51,016,704 字节，约 48.7 MiB |
| SHA256 | `d6dc6952996d0cc440d91558ed0a1c48751bd9bb28ecb93796ef2a688c51bf8e` |
| 镜像 ID（本机 inspect 输出） | `sha256:3ea617ff0853dbb04323c8d3d458519fd56f6cea89171294295f75d70161834e` |

已通过依赖一致性、FTS5、线程池、只读代码和前端挂载、非 root 容器用户、首页与前端静态资源、附件下载、Markdown 构建发布、容器重启后的已发布业务域读取。测试使用独立临时数据目录。

导出的 tar 包包含 Docker `manifest.json`，使用 API 1.40 在本机 Docker Engine 29.10.1 完成了重新导入。旧版 Docker 19.03、runc 及麒麟内核的实际兼容性，以及目标服务器上的 systemd 启停仍待现场验证。
