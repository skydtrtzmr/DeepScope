# DeepScope 前端

> DeepScope 图谱与知识库共用同一套前端，基于 React + AntV G6 + Zustand + Tailwind CSS。

前后端的安装、构建和部署见[根目录 README](../Readme.md)。前端图标使用 [Lucide](https://lucide.dev/icons/)。

## 2. 配置文件 `app-config.json`

前端运行时加载同目录下的 `app-config.json`。部署时可直接修改，无需重新构建。所有字段均为可选，缺失时使用代码默认值。

| 场景 | 路径 |
|------|------|
| 开发 | `public/app-config.json` |
| 生产环境（所有入口） | `dist/app-config.json`，与 `index.html` 同目录 |

`knowledgeTitle` 控制知识库业务域首页顶部的标题，默认值为 `DeepScope 知识库`。生产环境修改与 `index.html` 同目录的配置文件后，刷新页面即可生效。

指定 `?knowledge=业务域编号` 时，`isolateKnowledgeDomain` 默认为 `true`。页面仅查询当前业务域，标题链接仍可返回该域首页。将其设为 `false` 可显示切换下拉和「全部业务域」。`?knowledge=` 仍打开业务域目录。该选项控制页面入口，服务端访问权限由部署配置单独管理。

完整示例见 [app-config.json](./public/app-config.json)。以 `_` 开头的中文字段仅用于说明，可保留。前端访问地址由托管服务决定。使用自带服务时，在 [config.json](../config.example.json) 调整监听端口和默认首页。

### 2.1 服务地址

| 字段 | 随包配置 | 请求范围 |
|------|------|------|
| `defaultApiBaseUrl` | `""` | 知识库、局部图谱、附件、工作台和实时聚合。目标服务需提供对应接口。 |

正文图片的 `$backend_url$` 在项目根目录 `config.json` 的 `backend_url` 中配置。前端通过 `GET /api/knowledge/runtime-config` 获取。配置为 `/proxy` 时，`$backend_url$/File/42.png` 解析为 `/proxy/File/42.png`。留空时使用当前站点根目录，修改后重启服务并刷新页面。
| `graphApi.baseUrl` | `"http://localhost:8002"` | 标准图谱查询、展开、邻居和令牌刷新。`?api=` 只覆盖这一项。 |

第三方服务的地址、接口路径和认证分别配置在 `graphApi` 的 `baseUrl`、`endpoints` 和 `auth` 下。兼容旧版 `thirdPartyGraph` 配置块和顶层 `apiBaseUrl`、`apiEndpoints` 和 `auth`，新旧字段并存时优先使用对应的新字段。

两个地址独立生效。留空或省略某一项时，该类请求使用当前站点。可以填写含协议的完整地址或站点内路径前缀，例如 `/internal`。接口路径已包含 `/api`，通常无需在地址末尾再加一次。默认服务与页面由同一 Python 服务提供时，保留空字符串即可。

远程部署时，`localhost` 指访问者的电脑。跨域访问需要对应后端允许前端来源，或使用同源反向代理。修改部署目录中的配置后刷新页面，重新构建前请同步修改 `public/app-config.json`。

### 2.2 `explore` — 多层展开设置

控制"多层展开"按钮的 BFS 深度/广度，以及 UI 滑块的可调范围。

| 字段 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `m` | int | 5 | 每层直接邻居数量上限 |
| `n` | int | 1 | 间接层数（深度） |
| `mMax` | int | 20 | UI 滑块中 `m` 的可调上限 |
| `nMax` | int | 5 | UI 滑块中 `n` 的可调上限 |

### 2.3 `batchLoad` — 更多邻居设置

控制"更多邻居"按钮每批请求的直接邻居数量。

| 字段 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `pageSize` | int | 10 | 每次"更多邻居"请求几个直接邻居 |
| `pageSizeMax` | int | 30 | UI 滑块中 `pageSize` 的可调上限 |

### 2.4 `highlight` — 高亮设置

控制选中节点时 BFS 高亮的可见范围。

| 字段 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `directRelations` | int | 5 | BFS 每层邻居数 |
| `depth` | int | 1 | BFS 深度 |
| `directRelationsMax` | int | 20 | UI 滑块中该值的上限 |
| `depthMax` | int | 3 | UI 滑块中该值的上限 |

### 2.5 `display` — 显示设置

| 字段 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `showEdgeArrows` | boolean | false | 是否显示边箭头 |
| `showEdgeLabels` | boolean | false | 是否显示边标签 |
| `trackSelectedNode` | boolean | true | 选中节点时是否自动聚焦 |
| `showCategoryLabel` | boolean | false | 通用图谱默认仅显示名称，可开启类别前缀（格式：`类别：名称`） |
| `expandTrigger` | string | `"dblclick"` | 节点展开触发方式 |

`expandTrigger` 可选值：

| 值 | 双击 | 右键 | 说明 |
|----|------|------|------|
| `"dblclick"` | 展开 | — | 默认 |
| `"rightclick"` | — | 展开 | 阻止浏览器右键菜单 |
| `"both"` | 展开 | 展开 | 阻止浏览器右键菜单 |
| `"none"` | — | — | 仅按钮触发 |

### 2.6 `maxTotalNodes` — 节点上限

| 字段 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `maxTotalNodes` | int | `0`（不限制） | 节点总数上限，超限后不再追加 |

> 设为 `0` 或不传则不限制。生产建议设置合理上限（如 200），防止画布性能问题。

### 2.6 `graphApi.auth` — Token 认证配置

| 字段 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `graphApi.auth.enabled` | boolean | `false` | 是否启用 Bearer Token 认证 |
| `graphApi.auth.tokenEndpoint` | string | `"/api/Auth/replaceToken"` | Token 刷新端点路径（POST），用于 token 即将过期时主动换新 |
| `graphApi.auth.tokenParam` | string | `"token"` | URL 参数名，外部跳转时通过该参数传入 JWT token |
| `graphApi.auth.refreshGraceSeconds` | int | `300` | Token 过期前多少秒开始主动刷新（设为 `0` 禁用主动刷新，仅保留 401 保底） |

**认证流程**：
1. Token 可通过 URL 参数（如 `?token=xxx`）传入，前端会自动携带 `Authorization: Bearer <token>` 请求头
2. **主动刷新**：每次请求前解析 JWT 的 `exp` 字段，若剩余时间 < `refreshGraceSeconds`（默认 300 秒 = 5 分钟），则提前调用 `tokenEndpoint` 换取新 token，确保请求始终携带有效 token
3. 并发请求仅触发一次刷新，其余排队等待
4. **被动保底**：若主动刷新未覆盖到（如无 `exp` 字段的 token），收到 401 时仍会触发刷新并重试

> 若 `enabled: false`（默认），则所有认证逻辑跳过，与现有行为一致。

### 2.7 配置生效方式

| 操作 | 生效 |
|------|------|
| 修改 `public/app-config.json` | 需重新 `vite build` |
| 修改 `dist/app-config.json` | 刷新浏览器即生效 |

