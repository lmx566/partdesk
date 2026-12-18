# 02 · 系统架构与技术选型

## 1. 架构目标

面向个人自托管（本地电脑 / 家庭 NAS / 轻量云主机），架构遵循三个原则：
1. **单进程零依赖**：前后端打包为一个轻量服务 + 一个 SQLite 文件 + 一个本地附件目录，拒绝微服务和复杂中间件。
2. **前后端同构 TypeScript**：核心的工程单位换算、封装归一化、标题解析逻辑放进 `shared/`，前端实时预览与后端入库校验共享同一套代码，零行为偏差。
3. **开箱即用**：开发态一键热重载，生产态支持 `docker compose up -d` 或单命令直接启动。

## 2. 技术选型

| 层级 | 选型 | 理由 |
| :--- | :--- | :--- |
| **包管理与工程** | pnpm Workspace (Monorepo) | 清晰拆分 `web` / `server` / `shared`，共享类型与解析引擎 |
| **前端框架** | React 19 + TypeScript + Vite | 生态成熟、构建极快、交互状态管理直接 |
| **样式与组件** | Tailwind CSS v4 + Lucide Icons | 极易还原已确认的极简工具风 UI，响应式与暗黑模式天然友好 |
| **前端状态/请求** | TanStack Query + Zustand | 服务端缓存同步（改库存、搬家后自动刷新关联视图）+ 极简 UI 状态 |
| **后端框架** | Fastify + TypeScript + Zod | 高性能、原生静态资源托管、Schema 校验严谨、生态简洁 |
| **数据库与 ORM** | SQLite (`better-sqlite3`) + Drizzle ORM | 单文件、同步读写速度极快、零运维、支持事务与 FTS5、类型安全 |
| **表格解析** | `papaparse` (CSV) + `xlsx` (SheetJS) | 完整兼容嘉立创 EDA 专业版/标准版导出的 UTF-8 / GBK / UTF-16 BOM 文件 |
| **附件存储** | 本地文件系统 (`./data/uploads`) | 图片、引脚截图、Datasheet PDF 直接落盘，通过静态路由按需访问 |
| **容器部署** | Docker + Multi-stage Dockerfile | 单镜像（约 150MB）内置前端静态产物与 Node 后端，挂载 `./data` 卷即可持久化 |

## 3. 系统架构图

```mermaid
flowchart TB
    subgraph Client["浏览器（桌面端 / 局域网手机端）"]
        UI["React + Tailwind UI"]
        SharedClient["shared/ 实时标题解析 & 单位换算"]
        UI --> SharedClient
    end

    subgraph Server["PartDesk 单体服务（Fastify + Node.js）"]
        Static["静态资源托管（Web 构建产物 + /uploads 附件）"]
        API["REST API (/api/*)"]
        Engine["业务引擎：BOM 4级匹配 / 工程单位归一化 / 标题解析"]
        ORM["Drizzle ORM"]
        API --> Engine
        Engine --> ORM
    end

    subgraph Storage["本地持久化卷 (./data)"]
        DB[("partdesk.db (SQLite)")]
        Files["uploads/ (图片 / 引脚图 / PDF)"]
    end

    Client -- "HTTP / JSON" --> API
    Client -- "静态加载" --> Static
    ORM --> DB
    API --> Files
    Static --> Files
```

## 4. 目录结构规划

```text
partdesk/
├── docs/                       # 项目全套设计文档
├── data/                       # 运行时持久化目录（.gitignore 忽略）
│   ├── partdesk.db             # SQLite 单文件数据库
│   └── uploads/                # 图片、引脚截图、Datasheet PDF
├── packages/
│   ├── shared/                 # 前后端共享代码
│   │   └── src/
│   │       ├── types/          # 共享 DTO / 实体类型定义
│   │       ├── normalize/      # 工程单位换算 & 封装归一化引擎
│   │       └── parser/         # 拼多多/淘宝/立创标题解析规则
│   ├── server/                 # Fastify 后端服务
│   │   └── src/
│   │       ├── db/             # Drizzle schema、迁移、数据库连接
│   │       ├── routes/         # parts / containers / bom / restock / backup
│   │       ├── services/       # BOM 4级匹配引擎、库存事务、附件管理
│   │       └── index.ts        # 服务入口（API + 静态前端托管）
│   └── web/                    # React + Vite 前端
│       └── src/
│           ├── components/     # 通用 UI、详情抽屉、入库弹窗
│           ├── pages/          # Inventory / Storage / Bom / Restock
│           ├── api/            # API Client & TanStack Query Hooks
│           └── stores/         # UI 状态（搜索、主题、整理模式）
├── Dockerfile
├── docker-compose.yml
└── package.json
```

## 5. 可选 AI 增强扩展点（预留架构）

V1 默认**完全离线可用**（纯本地正则与规则解析，零 API 费用）。

为方便 V2 无痛接入视觉/文本大模型（用于解析淘宝/拼多多订单截图或极度杂乱的文本），后端在 `services/ai-parser.ts` 预留统一接口：
- 环境变量配置：`AI_API_BASE_URL`、`AI_API_KEY`、`AI_MODEL`（兼容 OpenAI / DeepSeek / 通义千问 / 本地 Ollama）。
- 未配置时自动隐藏或降级为纯本地规则引擎，不影响核心功能使用。

## 6. 部署与访问方案

1. **本地开发**：`pnpm dev` 同时启动 Vite（`:5173`）与 Fastify（`:3001`，Vite 代理 `/api` 与 `/uploads`）。
2. **本机生产运行**：`pnpm build && pnpm start`，单端口 `:3000` 同时提供 Web 页面与 API。
3. **NAS / Docker 部署**：
   ```yaml
   services:
     partdesk:
       build: .
       ports:
         - "3000:3000"
       volumes:
         - ./data:/app/data
       restart: unless-stopped
   ```
   同局域网下手机直接访问 `http://<NAS_IP>:18300` 或 `https://<NAS_IP>:18343`（挂载 `data/certs/server.crt` 与 `server.key` 后自动启用原生 HTTPS，并可通过 `/ca.crt` 下载根证书），即可在工作台边看盒子位置、捡料、改库存与实时扫码。
   Docker 运行镜像内置 `ffmpeg`，开启 RTSP 摄像机扫码后由服务端按需拉取 `rtsp://` 流转为低延迟 MJPEG 输出给前端 `BarcodeDetector + jsQR` 解码，客户端关闭后立即释放 `ffmpeg` 进程。
