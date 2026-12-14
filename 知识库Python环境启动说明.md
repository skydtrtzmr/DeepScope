# 知识库Python环境启动说明

解压到可写目录，在该目录打开终端。以下两种方式任选一种。默认访问 http://localhost:9766/ 。新安装没有业务数据，首页显示空知识库是正常的。

## Python

建议使用 Python 3.12 和 pip。首次安装需联网，在解压目录创建独立环境，避免写入系统 Python 目录。无需管理员权限。

### **Windows PowerShell**

创建虚拟环境，安装依赖：

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r backend/knowledge/requirements.txt
```

启动服务：
```powershell
.\.venv\Scripts\python.exe start.py
```

### **Linux / macOS** 首次执行前两行，以后只执行最后一行。

```sh
python3 -m venv .venv
./.venv/bin/python -m pip install -r backend/knowledge/requirements.txt
./.venv/bin/python start.py
```

在启动服务的终端按 **Ctrl+C** 停止。

## 配置文件调整

- Python 端口和首页见 `config.json`。
- 默认服务跟随网页地址。对接第三方图谱服务时，在 `frontend/dist/app-config.json` 修改 `thirdPartyGraph.baseUrl`，打开 http://localhost:9766/?example=original 。远程访问时将 localhost 换成实际服务器地址。
- 升级前先停止服务并备份，保留原有配置、数据、Markdown原稿和附件。请勿直接覆盖现场配置。
