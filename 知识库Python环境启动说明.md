# 知识库Python环境启动说明

解压到可写目录，在该目录打开终端。默认访问 http://localhost:9766/ 。新安装没有业务数据，首页显示空知识库是正常的。

## 配置文件

首次部署时把 `config.example.json` 复制为 `config.json`，再按环境调整。升级时保留原有配置。

```powershell
if (-not (Test-Path ./config.json)) { Copy-Item ./config.example.json ./config.json }
```

Linux / macOS：

```sh
test -e ./config.json || cp ./config.example.json ./config.json
```

## Python

建议使用 Python 3.12 和 pip。首次安装需联网，在解压目录创建独立环境，避免写入系统 Python 目录。无需管理员权限。

### **Windows PowerShell**

创建虚拟环境，安装依赖：

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/knowledge/requirements.txt
```

直接使用虚拟环境中的 Python 启动服务。

```powershell
.\.venv\Scripts\python.exe start.py
```

在启动窗口按 Ctrl+C 停止服务。

### **Linux / macOS**

创建虚拟环境，安装依赖：

```sh
python3 -m venv .venv
./.venv/bin/python -m pip install -r backend/knowledge/requirements.txt
```

启动服务：
```sh
./.venv/bin/python start.py
```

在启动服务的终端按 **Ctrl+C** 停止。

## 配置文件调整

- Python 端口和首页见 `config.json`。
- 知识库首页为 http://localhost:9766/ ，局部图谱跟随知识库服务。
- 通用图谱直接传参，例如 http://localhost:9766/?node=项目/proj-00093&m=3&n=2 。节点 ID 由图谱服务提供。未指定节点时打开 http://localhost:9766/?graph 。
- 第三方图谱服务地址在 `frontend/dist/app-config.json` 的 `graphApi.baseUrl` 中设置。远程访问时将 localhost 换成对应服务器地址。
- 升级前先停止服务并备份，保留原有配置、数据、Markdown原稿和附件。请勿直接覆盖现场配置。

## 隐藏文件夹

在服务端 `config.json` 的 `hidden_folders` 中指定要隐藏的目录。`"*"` 对所有业务域生效，与各域单独配置的路径合并。例如，所有业务域隐藏 `/Assets`，`demo-new` 额外隐藏 `/附件` 和 `/资料/归档`：

```json
"hidden_folders": {
  "*": ["/Assets"],
  "demo-new": ["/附件", "/资料/归档"]
}
```

路径相对于该业务域的根目录。规则用于目录树、目录列表和全局图谱。全局图谱按一级目录聚合时排除隐藏目录及其子目录。展开目录、查询关联节点和直接访问文章不受影响。刷新页面会读取新配置。
