# 知识库 Docker 运行环境镜像部署

镜像提供 Python 和 依赖包(./backend/knowledge/requirements.txt)。后端代码、构建后的前端、配置、MD文件、附件及数据库从宿主机挂载。代码或前端更新后重启容器，依赖变化时重新构建镜像。

区分开发环境（需联网）和生产环境（不需联网）。开发环境用于构建镜像，生产环境用于运行容器。

## 步骤1：开发环境-构建镜像

构建前，需确认生产环境如下信息：
```sh
cat /etc/os-release
uname -m
uname -r
docker version
```

### 构建镜像

准备可运行 Linux 容器的 Docker 和 Buildx。在 Windows 上使用 Docker Desktop 的 Linux 容器模式。以下从项目根目录执行：

确认 Docker 和 Buildx 可用：
```sh
docker version
docker buildx version
```

执行构建：
```sh
docker buildx build --platform linux/amd64 --provenance=false --sbom=false --load -f deploy/docker/runtime.Dockerfile -t deepscope-runtime:py312-v1 .
```

注意`--platform`参数，根据实际生产环境修改。

构建文件为 [runtime.Dockerfile](./deploy/docker/runtime.Dockerfile)。默认基础镜像是 `python:3.12-slim-bullseye`。。

### 导出镜像

构建成功后，从项目根目录执行。Windows PowerShell 和 Linux 命令相同：

（可选）检查镜像详细信息：
```sh
docker image inspect deepscope-runtime:py312-v1
```

（可选）检查安装的 Python 依赖：
```sh
docker run --rm deepscope-runtime:py312-v1 cat /opt/deepscope/installed-requirements.txt
```

**导出镜像**：
```sh
docker save -o deepscope-runtime-py312-v1.tar deepscope-runtime:py312-v1
```

tar 文件生成在项目根目录。

##### （可选）交付前记录 SHA256

Windows PowerShell：

```powershell
Get-FileHash .\deepscope-runtime-py312-v1.tar -Algorithm SHA256
```

Linux：

```sh
sha256sum deepscope-runtime-py312-v1.tar
```

镜像使用 Docker 格式导出，以便目标服务器通过 `docker load` 导入。

## 步骤2：开发环境-准备生产所需文件

构建前端，在开发环境的项目根目录执行：

```sh
cd frontend
npm ci
npm run build
cd ..
```

将下列文件复制到目标服务器，应用文件以 `/opt/DeepScope/` 为示例根目录，镜像 tar 可单独存放。实际部署目录可修改，后续挂载命令同步调整。

| 文件或目录 | 用途 |
| --- | --- |
| `deepscope-runtime-py312-v1.tar` | 已安装 Python 和全部运行依赖的镜像 |
| `backend/knowledge/` 整个目录 | 后端 Python 服务 |
| `frontend/dist/` 整个目录 | 前端构建产物 |
| `config.example.json` | 配置模板。首次部署复制为 `config.json`，升级时保留现有配置 |
| `data/` | （可选）迁移原有 SQLite 数据库|
| `input/` | （可选）迁移原有 Markdown 文件|
| `attachments/` | （可选）迁移原有附件 |

迁移已有数据库时先停止源服务，再复制完整 `data/`，保证主库和快照一致。Python 和依赖由镜像提供，宿主机可保留已有 Python。

## 步骤3：生产环境-导入文件并创建容器

（可选）确认 Docker 服务可用，核对文件 SHA256：

```sh
sudo docker version
sha256sum deepscope-runtime-py312-v1.tar
```

**导入镜像**：
```sh
sudo docker load -i deepscope-runtime-py312-v1.tar
```

如镜像在`/opt/DeepScope/deepscope-runtime-py312-v1.tar`中，可改为如下命令：
```sh
sudo docker load -i /opt/DeepScope/deepscope-runtime-py312-v1.tar
```

（可选）检查 Docker 镜像的操作系统类型和 CPU 架构：
```sh
sudo docker image inspect deepscope-runtime:py312-v1 --format '{{.Os}}/{{.Architecture}}'
```

最后一条应输出 `linux/amd64`。

首次部署在宿主机复制模板，已有配置会保留。

```sh
cd /opt/DeepScope
test -e ./config.json || cp ./config.example.json ./config.json
```

检查宿主机 `/opt/DeepScope/config.json`，本文挂载命令使用以下相对路径：

```json
{
  "listen_addr": "0.0.0.0:9766",
  "input_dir": "./input/",
  "data_dir": "./data/",
  "frontend_dir": "./frontend/dist/",
  "attachments": {
    "directory": "./attachments/",
    "url_path": "FileAssets"
  }
}
```

附件`directory`按业务实际附件位置配置。
`listen_addr` 绑定容器内的 `0.0.0.0`。
前端、代码、配置和原稿只读挂载，数据库目录读写挂载。

确认操作用户能读应用文件、能写 `data/`。
创建需要挂载的目录：

```sh
cd /opt/DeepScope
mkdir -p data input attachments
```

（可选）检查关键文件是否存在：
```sh
test -f config.json
test -f backend/knowledge/__main__.py
test -f frontend/dist/index.html
```

三个 `test` 检查均应成功后再创建容器。

**创建容器**：
```sh
sudo docker create \
  --name deepscope \
  --init \
  --restart=unless-stopped \
  --user "$(id -u):$(id -g)" \
  --log-driver=json-file \
  --log-opt max-size=20m \
  --log-opt max-file=5 \
  -p 9766:9766 \
  --mount type=bind,src=/opt/DeepScope/backend/knowledge,dst=/app/backend/knowledge,readonly \
  --mount type=bind,src=/opt/DeepScope/frontend/dist,dst=/app/frontend/dist,readonly \
  --mount type=bind,src=/opt/DeepScope/config.json,dst=/app/config.json,readonly \
  --mount type=bind,src=/opt/DeepScope/data,dst=/app/data \
  --mount type=bind,src=/opt/DeepScope/input,dst=/app/input,readonly \
  --mount type=bind,src=/opt/DeepScope/attachments,dst=/app/attachments,readonly \
  deepscope-runtime:py312-v1
```

容器名称 `deepscope` 用于后续 systemd 配置。
容器默认使用当前部署用户的 UID 和 GID 运行。
- 使用 root 用户部署： 可直接执行上述命令，无须使用 sudo。
- 使用普通用户部署： 需确保该用户具有项目文件及目录的读取权限，以及 data/ 目录的读写权限。

若系统启用了 SELinux，且出现容器无法访问挂载目录的情况，需进一步检查 SELinux 访问策略。

**启动容器**：

```sh
sudo docker start deepscope
```

验证容器日志：
```sh
sudo docker logs --tail 100 deepscope
```

验证接口（列出业务域）：
```sh
curl --fail http://127.0.0.1:9766/api/knowledge/domains
```

浏览器访问 `http://服务器IP:9766/`验证是否有返回结果。

#### 业务域测试

准备一个小的测试业务域，例如 `input/test1/` 中放一份 Markdown，触发构建并确认任务成功：

```sh
curl --fail -X POST http://127.0.0.1:9766/api/knowledge/domains/test1/build
curl --fail http://127.0.0.1:9766/api/knowledge/domains/test1/build/{{JOB_ID}}
```

（第二条命令将 `JOB_ID` 换成构建请求返回的编号。）

## 步骤4：生产环境-注册 systemd 服务

手动验证完成后停止容器：

```sh
sudo docker stop -t 60 deepscope
```

确认Docker命令：

```sh
command -v docker
```

下面假设 Docker 命令为 `/usr/bin/docker`。
（如上条命令输出不同路径，修改 `ExecStart` 和 `ExecStop`。）

配置 systemd 服务：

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

（systemd 管理容器进程的启停和异常重启，因此步骤3中容器创建时使用 `--restart=no`。）

#### 常用管理命令：

```sh
sudo systemctl stop deepscope.service
sudo systemctl start deepscope.service
sudo systemctl restart deepscope.service
sudo journalctl -u deepscope.service -n 100 --no-pager
sudo docker logs --tail 100 deepscope
```

## 更新说明

更新代码或前端时，
1. 先停止服务： `sudo systemctl stop deepscope.service`；
2. 更新宿主机挂载的代码和前端文件，保留配置及数据；
3. 再启动服务： `sudo systemctl start deepscope.service`。
替换配置文件后，也通过停止再启动容器使新文件生效。

后端依赖变化时，以新镜像标签重新构建和导出。在目标服务器导入新镜像，停止服务，执行 `sudo docker rm deepscope` 删除已停止的容器，再按创建命令使用新镜像标签创建同名容器，最后启动服务。数据保存在挂载目录中。

