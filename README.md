<p align="center">
  <img src="docs/readme/banner.svg" width="100%" alt="PartDesk：手头有什么料一眼看清，焊板时放哪儿一扫亮板">
</p>

<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/logo-dark.svg">
    <img src="docs/readme/logo.svg" width="38" align="top" alt="">
  </picture>&nbsp;PartDesk
</h1>

<p align="center">
  <b>为个人硬件玩家打造的开源电子元器件管理台：多渠道随手入库、灵活收纳、多 BOM 智能配单、3D 亮板焊接、AI 画板现货优先</b><br>
  <i>工程单位等效检索 · 自由盒 ↔ 网格盒一键整理 · 嘉立创 EDA 联动 · 3D 焊接引导 & 手机遥控 · 原生 MCP 接口 · 数据全在本地</i>
</p>

<p align="center">
  ⚡ <a href="#快速开始">快速开始</a>
  &nbsp;·&nbsp; 🎯 <a href="#核心功能">核心功能</a>
  &nbsp;·&nbsp; 📱 <a href="#手机无线遥控--ai-画板联动">手机遥控 & AI MCP</a>
  &nbsp;·&nbsp; 📖 <a href="docs/README.md">设计文档</a>
  &nbsp;·&nbsp; 🛠️ <a href="#开发与项目结构">开发指南</a>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-4d5057" alt="Apache-2.0 License"></a>
  <img src="https://img.shields.io/badge/React-19-149eca?logo=react&logoColor=white" alt="React 19">
  <img src="https://img.shields.io/badge/TypeScript-5-3178c6?logo=typescript&logoColor=white" alt="TypeScript 5">
  <img src="https://img.shields.io/badge/Fastify-5-0f172a?logo=fastify&logoColor=white" alt="Fastify 5">
  <img src="https://img.shields.io/badge/SQLite-Drizzle_ORM-003b57?logo=sqlite&logoColor=white" alt="SQLite">
  <img src="https://img.shields.io/badge/Three.js-3D_PCB-049ef4?logo=threedotjs&logoColor=white" alt="Three.js">
  <img src="https://img.shields.io/badge/Docker-Self--Hosted-2496ed?logo=docker&logoColor=white" alt="Docker">
  <img src="https://img.shields.io/badge/MCP-Streamable_HTTP-16a34a" alt="MCP Ready">
</p>

<p align="center">
  <a href="#方式一docker-compose-一键部署推荐-nas--服务器"><img src="https://img.shields.io/badge/Docker_Compose_%C2%B7_%E4%B8%80%E9%94%AE%E9%83%A8%E7%BD%B2-2563eb?style=for-the-badge&logo=docker&logoColor=white" alt="Docker Compose 一键部署"></a>
  <a href="#方式二本地源码启动"><img src="https://img.shields.io/badge/%E6%9C%AC%E5%9C%B0%E6%BA%90%E7%A0%81_%C2%B7_pnpm_%E5%90%AF%E5%8A%A8-0f172a?style=for-the-badge&logo=pnpm&logoColor=white" alt="本地源码启动"></a>
  <a href="skills/partdesk-inventory/SKILL.md"><img src="https://img.shields.io/badge/AI_MCP_%2F_Skill_%C2%B7_%E7%8E%B0%E8%B4%A7%E4%BC%98%E5%85%88-16a34a?style=for-the-badge" alt="AI MCP / Skill 接入"></a>
</p>

> **轻量、顺手、不折腾**：市面上企业级 BOM/ERP 系统（如 InvenTree）概念太重，个人用起来像在填财务报表；而拼多多/淘宝散买 + 快递盒混放 + 嘉立创免费打板，才是大多数 DIY 玩家的真实日常。**PartDesk** 把整条「买料 → 入库 → 找料 → 核对 BOM → 缺料采购 → 3D 焊接」链路做成了一套单容器自托管 Web 应用，电脑、手机、NAS 都能直接开箱使用。

<br>

## 为什么做它

做一块板子，真正消磨耐心的往往不是写代码和画 PCB，而是「不知道手头有没有、翻半天找不到、焊的时候满板找位号、画板时忘了自己已经有现成电容电阻」。

<table>
<tr>
<th width="50%" align="left">以前</th>
<th width="50%" align="left">用 PartDesk</th>
</tr>
<tr>
<td>拼多多、淘宝、立创各买一点，标题乱七八糟，懒得录入</td>
<td>立创扫码 / RTSP 摄像机 / AI 拍照识别 / 粘贴标题自动拆解，几秒入库还自动抓图与规格书</td>
</tr>
<tr>
<td>搜 <code>100nF</code> 搜不到 <code>0.1uF</code> 或 <code>104</code>，重复下单买一堆</td>
<td>内置工程单位归一化，搜 <code>100nF</code> 自动等效命中 <code>0.1uF</code>、<code>104</code> 与封装同义词</td>
</tr>
<tr>
<td>快递盒堆成山，想整理进分格盒又怕改位置改到怀疑人生</td>
<td>自由盒随时先放着，后期在「整理模式」点格子一键搬家，支持自定义尺寸热敏标签打印</td>
</tr>
<tr>
<td>每次打板都要人肉对 BOM、手算缺料、重复记哪些加了购物车</td>
<td>多 BOM 项目 4 级智能匹配，逐行扣库/撤回、改版自动 Diff、缺料筛选与加购勾选一站搞定</td>
</tr>
<tr>
<td>焊板时对着电脑和板子来回找 <code>C27</code>、<code>R15</code>，翻面还要脑内镜像</td>
<td>拖入 Gerber + 坐标 + 3D OBJ，整板高清丝印 3D 渲染、扫码亮位号、自动翻面、手机遥控大屏</td>
</tr>
<tr>
<td>让 AI 帮忙画原理图，推荐的料号手头全没有，又要重新买</td>
<td>内置原生 <code>/mcp</code> 接口与 Agent Skill，AI 先查你的真实库存，优先复用手头现货和可替代封装</td>
</tr>
</table>

## 三步闭环

从快递拆包入库，到导入嘉立创 BOM 核对缺料，再到 3D 亮板把元器件一颗颗焊上去，全程在同一张工作台里完成。

<p align="center">
  <img src="docs/readme/workflow.svg" width="100%" alt="PartDesk 三步闭环：多渠道秒入库、BOM 4 级智能配单、3D 亮板焊接">
</p>

## 核心功能

<table>
<tr>
<td width="50%" valign="top">

### 多渠道极速入库 & 工程检索
**不挑渠道，不强迫规范填表**

- **六种入库方式**：立创料袋扫码 / 编号直查、本机摄像头与 **RTSP 监控摄像机**实时扫码、**AI 多模态拍照连续识别**、拼多多/淘宝杂乱标题解析、阻容样本本模板、多行批量入库。
- **自动补全立创资料**：非立创渠道买入的料也能一键匹配立创标准名称、实物缩略图、独立规格书链接与本地 PDF 缓存。
- **工程等效搜索**：自动归一化阻值、容值、感值与封装（`4k7 = 4.7kΩ = 472`，`100nF = 0.1uF = 104`，`R0603 = 0603`），支持服务端分页流畅浏览海量元件。

</td>
<td width="50%" valign="top">

### 灵活收纳 & 热敏标签打印
**兼容当下的快递盒与未来的分格盒**

- **双形态容器**：支持「自由盒（快递盒/零件袋）」与「网格盒（自定义行 × 列，如 A1–D6）」，容器支持编辑、排序、类型互转，删盒不误删零件。
- **整理模式一键搬家**：后期买了或打印了分格收纳盒，在整理视图里点一下格子即可把快递盒零件批量迁入。
- **自定义热敏标签**：内置多种常见热敏纸尺寸与缩放预览，按勾选批量生成带二维码、格位、突出参数值与立创编号的打印排版。

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 多 BOM 管理 & 采购缺料闭环
**不止匹配一次，而是管完整块板子的生命周期**

- **4 级智能匹配**：立创编号精确命中 → 历史人工记忆映射 → 工程参数 + 封装智能匹配 → 型号模糊匹配，支持一键记住替换关系。
- **逐行出库与改版 Diff**：按套数动态核算需求量与单板参考成本；支持单行出库、撤销与一键出库全部就绪项；原理图改版重新导入时自动对比增删改并保留已出库进度。
- **缺料单 & 购物车勾选**：按「库内无 / 库存不足 / 未加购」筛选并合并同料，支持通用采购 CSV 与立创商城 BOM 配单格式导出；BOM 缺料单与补货清单均支持持久化勾选「已加购」，到货入库自动清空。

</td>
<td width="50%" valign="top">

### 3D PCB 焊接引导
**把板子搬到浏览器里，扫码即亮位号**

- **多文件拖拽自动识别**：将嘉立创 EDA 导出的 Gerber ZIP、贴片坐标（CSV/XLSX，自动识别 `mm`/`mil`）以及真 3D OBJ/ZIP 一起拖入即可自动建图。
- **真实丝印 + 3D 融合**：服务端基于 `pcb-stackup` 渲染高清 Gerber 顶/底丝印铜皮并精准贴合至真 3D OBJ 板面；支持 6 种阻焊颜色、正交/透视切换、位号聚合/不聚合与已焊状态过滤。
- **整板交互体验**：单击高亮不乱缩放、双击聚焦定位、底层元件自动翻转且文字正向可读；支持扫描立创料袋或自定义标签二维码直接亮板。

</td>
</tr>
</table>

## 手机无线遥控 & AI 画板联动

<p align="center">
  <img src="docs/readme/mcp-remote.svg" width="100%" alt="手机扫码无线遥控大屏焊接 与 AI 画板 MCP 现货优先联动">
</p>

<table>
<tr>
<td width="50%" valign="top">

### 手机无线遥控大屏焊接
在电脑端 3D 焊接视图点击「手机遥控」，微信或浏览器扫一下局域网二维码即可连上，**无需安装任何 App**：

- 手机端实时显示当前物料、格位与待焊位号，支持**扫码亮板**、**上一组 / 下一组**、**切换顶底层**与**一键标记已焊**。
- 通过局域网 SSE 实时广播，电脑大屏同步高亮对应元器件并在焊完后变绿，彻底告别鼠标和电烙铁来回切换。

</td>
<td width="50%" valign="top">

### AI 画板优先复用现货（MCP + Skill）
PartDesk 内置标准 **Streamable HTTP MCP** 端点（`/mcp`，提供 7 个工具）与 REST 接口（`/api/v1/agent/*`），以及开箱即用的 Agent Skill（[skills/partdesk-inventory](skills/partdesk-inventory/SKILL.md)）：

- **查现货与替代件**：`partdesk_catalog`、`partdesk_search`、`partdesk_check_bom`、`partdesk_part_detail`，直接返回已验证的立创 C 编号、封装替代建议、引脚定义与避坑备注。
- **同步与改版 BOM**：`partdesk_sync_bom`、`partdesk_list_boms`、`partdesk_update_bom`，原理图画完或改版后自动同步到 PartDesk 项目（不误扣库存）。

</td>
</tr>
</table>

## 快速开始

### 方式一：Docker Compose 一键部署（推荐 NAS / 服务器）

容器已内置 `ffmpeg`（用于 RTSP 摄像机拉流扫码/截图）与局域网自签 HTTPS 证书支持，数据全部持久化在宿主机 `./data/` 目录。

```bash
git clone https://github.com/lmx566/partdesk.git
cd partdesk
docker compose up -d --build
```

启动完成后即可访问：

- **HTTP 地址**：`http://<你的IP>:18300`
- **HTTPS 地址**：`https://<你的IP>:18343`（手机浏览器调用摄像头扫码需要 HTTPS，可在 `http://<你的IP>:18300/ca.crt` 一键下载局域网根证书信任）
- **MCP 端点**：`http://<你的IP>:18300/mcp`

> [!TIP]
> 端口与环境变量可在 [docker-compose.yml](docker-compose.yml) 中按需修改；本地 SQLite 数据库（`partdesk.db`）、实物图、规格书 PDF、PCB Gerber/3D 资源与证书全部保存在 `./data` 目录，备份只需打包该目录即可。

### 方式二：本地源码启动

需要 **Node.js 20+** 与 **pnpm 9+**（如需 RTSP 摄像机扫码功能，本机需安装 `ffmpeg`）。

```bash
pnpm install
pnpm dev
```

- **前端开发服务器**：`http://localhost:5173`
- **后端 API 服务**：`http://localhost:3001`

生产构建与运行：

```bash
pnpm build
NODE_ENV=production pnpm start
```

### 接入 AI 编程 / 画板助手（MCP）

开启认证后，请先在 Web 界面 **「设置 → 安全与访问控制」** 创建一个 `MCP / Agent` 权限的 API Token（`pd_...`），并在 MCP 客户端配置中携带 `Authorization` 请求头：

```json
{
  "mcpServers": {
    "partdesk": {
      "url": "https://<你的域名>/mcp",
      "headers": {
        "Authorization": "Bearer pd_你的API_Token"
      }
    }
  }
}
```

也可以将仓库中的 [skills/partdesk-inventory](skills/partdesk-inventory/SKILL.md) 安装为 Agent Skill（配置 `PARTDESK_URL` 与 `PARTDESK_TOKEN` 环境变量），并与嘉立创 EDA CLI 流程联动，实现「画板先查库存 → 优先放置手头 C 编号 → 改版一键更新 BOM」。

### 公网 HTTPS 安全部署（Caddy 自动证书）

项目内置完整公网安全认证（`scrypt` 密码哈希、`HttpOnly + SameSite=Lax` 服务端会话、登录防爆破限流、CSRF 校验、可选 TOTP 2FA 两步验证与分级 API Token，覆盖所有 `/api/*`、`/uploads/*`、`/mcp` 与 RTSP 监控流）：

```bash
cp .env.example .env                # 设置 PARTDESK_DOMAIN=parts.example.com
cp Caddyfile.example Caddyfile
docker compose -f docker-compose.public.yml up -d --build
```

部署完成后打开 `https://<你的域名>`，按首次初始化向导创建管理员账号即可。

## 开发与项目结构

<details>
<summary><b>常用开发与测试命令</b></summary>

<br>

```bash
pnpm install       # 安装工作区依赖
pnpm dev           # 同时启动前端（Vite）与后端（Fastify）热更新
pnpm build         # 依次构建 shared、server、web 生产产物
pnpm typecheck     # 全工作区 TypeScript 严格类型检查
pnpm test          # 运行核心算法单元测试（shared）与全链路 API 集成测试（server）
```

</details>

<details>
<summary><b>项目目录结构</b></summary>

<br>

| 目录 / 文件 | 说明 |
|---|---|
| `packages/shared/` | 前后端共享类型定义、工程单位归一化引擎（阻/容/感/封装）、标题解析器、条码解析与 BOM 4 级匹配算法 |
| `packages/server/` | Fastify 5 + SQLite（better-sqlite3 & Drizzle ORM）后端服务、立创抓取、AI 视觉代理、RTSP 抽帧、Gerber/CPL/OBJ 解析、SSE 遥控广播与 `/mcp` 端点 |
| `packages/web/` | React 19 + Vite + Tailwind CSS v4 + TanStack Query + Three.js 前端单页应用（含移动端适配与独立手机遥控页） |
| `skills/partdesk-inventory/` | 配套 Agent Skill 与命令行辅助脚本，用于在硬件设计对话中查询库存、校验 BOM 与同步改版 |
| `docs/` | 完整系统设计文档，详见 [文档索引](docs/README.md) |
| `Dockerfile` / `docker-compose.yml` | 多阶段构建镜像配置（内置 `ffmpeg`）与容器编排文件 |

</details>

<details>
<summary><b>完整设计文档索引</b></summary>

<br>

| 文档 | 内容 |
|---|---|
| [01-PRD.md](docs/01-PRD.md) | 产品需求、使用场景与核心交互流程 |
| [02-ARCHITECTURE.md](docs/02-ARCHITECTURE.md) | 技术栈选型、前后端架构与部署方案 |
| [03-DATABASE.md](docs/03-DATABASE.md) | SQLite 表结构设计与索引规划 |
| [04-CORE-ALGORITHMS.md](docs/04-CORE-ALGORITHMS.md) | 工程单位归一化、标题解析与 BOM 4 级智能匹配算法 |
| [05-API-SPEC.md](docs/05-API-SPEC.md) | 后端 REST API、SSE 事件流与 MCP 接口规范 |
| [06-UI-DESIGN.md](docs/06-UI-DESIGN.md) | 视觉规范、界面布局与移动端适配说明 |
| [07-DEV-PLAN.md](docs/07-DEV-PLAN.md) | 里程碑迭代记录与功能演进清单 |

</details>

<details>
<summary><b>可选环境变量与进阶配置</b></summary>

<br>

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `3000`（生产）/ `3001`（开发） | HTTP 监听端口 |
| `HTTPS_PORT` | `3443`（Docker 默认启用） | 原生 HTTPS 监听端口，走 Caddy/Nginx 反代时设为 `0` |
| `AUTH_ENABLED` | 生产 `true` / 开发 `false` | 全局认证开关；公网部署必须保持 `true` |
| `TRUST_PROXY` | 生产 `true` / 开发 `false` | 反代后透传真实客户端 IP（用于防爆破限流）与 `https` 协议判断 |
| `PARTDESK_ADMIN_USER` | 空 | 可选：首次启动自动初始化管理员用户名 |
| `PARTDESK_ADMIN_PASSWORD` | 空 | 可选：首次启动自动初始化管理员密码（至少 8 位） |
| `CORS_ORIGIN` | 空（同源） | 可选：逗号分隔的跨域白名单 |
| `ENABLE_LAN_CA` | `false` | 是否允许 `/ca.crt` 下载局域网自签根证书 |
| `DATA_DIR` | `./data` | SQLite 数据库、附件、PCB 资源与证书存储路径 |
| `TZ` | `Asia/Shanghai` | 容器时区 |

> AI 视觉识别 API Key、RTSP 摄像机地址、自动缓存立创图片/规格书 PDF 等开关均可在 Web 界面 **「设置」** 中直接配置并持久化，无需手改环境变量。

</details>

## 许可证

[Apache-2.0](LICENSE)

---

<p align="center">
  如果 PartDesk 帮你少翻了一次快递盒、少焊错了一颗电阻，欢迎点一个 ⭐ Star！
</p>
