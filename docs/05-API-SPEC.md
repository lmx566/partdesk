# 05 · 后端 REST API 接口设计

## 1. 通用约定

- **Base URL**：`/api/v1`
- **编码与格式**：统一 `application/json; charset=utf-8`（文件上传使用 `multipart/form-data`）。
- **响应结构**：
  - 成功：直接返回业务数据对象或 `{ items: [...], total: number }`，HTTP 状态码 `200` / `201`。
  - 错误：`{ error: { code: string, message: string, details?: unknown } }`，配合语义 HTTP 状态码（`400` / `404` / `409` / `500`）。
- **输入校验**：全部请求参数使用 Zod 严格校验。

---

## 2. 元器件接口（Parts）

| Method | Path | 说明 |
| :--- | :--- | :--- |
| `GET` | `/parts` | 查询元器件列表，支持多关键词 + 工程单位等效搜索，以及可选服务端分页（`?page=1&pageSize=30`，上限 200；不传 `page` 返回全量） |
| `POST` | `/parts` | 新增元器件（自动计算 `value_norm`、`pkg_norm`、`aliases`） |
| `GET` | `/parts/:id` | 获取元器件详情（含附件列表与最近库存流水） |
| `PATCH` | `/parts/:id` | 更新元器件字段（名称、备注、位置、预警线、补货标记等） |
| `DELETE` | `/parts/:id` | 删除元器件（级联清理附件文件） |
| `PATCH` | `/parts/:id/stock` | 快捷增减库存（支持 `delta` 增量或 `qty` 绝对值，自动写 `stock_logs`） |
| `POST` | `/parts/parse-title` | 解析拼多多/淘宝/立创杂乱标题，返回结构化候选字段 |
| `POST` | `/parts/batch` | 批量建档入库（支持阻容模板或多行文本一次入库） |
| `POST` | `/parts/:id/attachments` | 上传附件（实物图 `photo` / 引脚截图 `pinout` / 规格书 `datasheet`） |
| `DELETE` | `/parts/:id/attachments/:attId` | 删除指定附件 |
| `POST` | `/parts/:id/sync-lcsc` | 按立创编号从嘉立创同步补全参数/封装/单价/独立规格书链接，并按系统设置自动缓存实物图与 PDF |
| `POST` | `/parts/:id/cache-datasheet` | 将该器件的在线 `datasheetUrl` 按需下载缓存为本地 PDF 附件 |

### 关键请求/响应示例

**`GET /api/v1/parts?q=100nF&category=电容&lowStock=false&containerId=`**
```json
{
  "items": [
    {
      "id": "prt_01",
      "name": "0603 贴片电容 0.1uF 50V X7R",
      "category": "电容",
      "valueRaw": "0.1uF",
      "valueNorm": 100000,
      "valueUnit": "PF",
      "pkgRaw": "0603",
      "pkgNorm": "0603",
      "qty": 140,
      "minQty": 30,
      "unitPrice": 0.02,
      "channel": "拼多多",
      "lcscCode": "",
      "containerId": "ctn_3d_a",
      "containerName": "3D打印盒 A",
      "slotCode": "A2",
      "restockFlag": false,
      "note": "退耦主力（104 / 100nF）"
    }
  ],
  "total": 1,
  "equivHint": "100nF = 0.1uF = 104"
}
```

**`PATCH /api/v1/parts/:id/stock`**
```json
// Request
{ "delta": -1, "reason": "manual" }
// Response
{ "id": "prt_01", "qty": 139, "updatedAt": 1796956800000 }
```

---

## 3. 收纳容器接口（Containers）

| Method | Path | 说明 |
| :--- | :--- | :--- |
| `GET` | `/containers` | 获取所有容器及每个容器内的零件数量、已占格数 |
| `POST` | `/containers` | 新建容器（`free` 自由盒 或 `grid` 指定 `rows × cols` 网格盒） |
| `PATCH` | `/containers/:id` | 修改容器名、类型（自由盒↔分格盒自动清理格位）、网格尺寸、默认待整理盒（保持唯一）与排序 |
| `POST` | `/containers/reorder` | 批量调整容器显示顺序（传入有序 `ids` 数组） |
| `DELETE` | `/containers/:id` | 删除容器（原容器内零件自动归回默认快递盒或置空，不误删零件） |
| `GET` | `/containers/:id/slots` | 获取指定容器内所有零件及格位分布 |
| `POST` | `/containers/migrate` | 整理模式迁移：将指定 `partId` 移动至目标 `containerId` + `slotCode` |

**`POST /api/v1/containers/migrate`**
```json
// Request
{
  "moves": [
    { "partId": "prt_08", "containerId": "ctn_3d_a", "slotCode": "B3" }
  ]
}
// Response
{ "moved": 1 }
```

---

## 4. 多 BOM 项目管理与智能匹配接口（BOM）

| Method | Path | 说明 |
| :--- | :--- | :--- |
| `GET` | `/bom/projects?archived=false` | 获取 BOM 项目列表（含版本号、状态、出库进度 `issuedCount/itemCount`、缺料数、单板参考成本、归档状态） |
| `POST` | `/bom/import` | 上传嘉立创 EDA CSV/XLSX 文件，创建新项目并执行 4 级智能匹配 |
| `GET` | `/bom/projects/:id` | 获取项目详情（含每行 `issuedQty`、`remainingQty`、`shortfall`、`status` 及项目 `unitCost`） |
| `PATCH` | `/bom/projects/:id` | 更新项目 `name`、`version`、`note`、`boardQty`（支持随时追加复焊套数）、`archived` |
| `DELETE` | `/bom/projects/:id` | 删除 BOM 项目记录 |
| `PATCH` | `/bom/projects/:id/items/:itemId` | 手动指定/更换匹配的 `partId`（可选 `remember: true` 写入记忆表）或切换 `picked` 勾选状态 |
| `POST` | `/bom/projects/:id/items/:itemId/issue` | **单行出库**（`{ qty?: number }`，默认出库本行剩余全部 `remainingQty`，原子扣库并推进项目状态） |
| `POST` | `/bom/projects/:id/items/:itemId/revert` | **单行撤销出库**（`{ qty?: number }`，默认退回本行全部 `issuedQty`，原子恢复库存） |
| `POST` | `/bom/projects/:id/issue-ready` | **一键出库全部就绪项**（仅出库已匹配、未出完且库存充足的行） |
| `POST` | `/bom/projects/:id/rematch` | 重新跑一次 4 级匹配（如刚补录完新零件后刷新） |
| `POST` | `/bom/projects/:id/deduct` | 兼容入口：等同全量出库当前已匹配待出库项 |
| `POST` | `/bom/projects/:id/revert` | 整单撤销该项目所有已出库项并恢复对应库存 |
| `GET` | `/bom/projects/:id/shortfall.csv?scope=all\|missing\|low&merge=1\|0&excludeCart=1\|0` | 下载单项目采购缺料清单 CSV（支持仅导出「库内无」或「库存不足」、`excludeCart=1` 跳过已加购项，默认合并同料并附带 `已加购` 列） |
| `GET` | `/bom/projects/:id/lcsc-shortfall.csv?scope=all\|missing\|low&merge=1\|0&excludeCart=1\|0` | 下载单项目立创商城 BOM 配单格式 CSV（同样支持 `scope` 筛选、`merge` 同料合并与 `excludeCart` 过滤） |
| `POST` | `/bom/projects/:id/items/cart` | 批量标记或取消 BOM 明细的「已加购」状态（`{ itemIds, inCart }`，或 `{ clearAll: true }` 清空本项目全部加购勾选） |
| `GET` | `/bom/projects/:id/pcb` | 获取 BOM 项目关联的 3D 焊接 PCB 资源（板尺寸、Gerber 顶/底 SVG、CPL 坐标列表、可选 3D 模型地址与已焊位号进度） |
| `POST` | `/bom/projects/:id/pcb/cpl` | 上传贴片坐标文件（嘉立创 EDA CSV/XLSX，自动识别 `mm`/`mil` 与正反面层） |
| `POST` | `/bom/projects/:id/pcb/gerber` | 上传 Gerber ZIP 压缩包，服务端通过 `pcb-stackup` 生成顶/底层 SVG 与真实板尺寸 |
| `POST` | `/bom/projects/:id/pcb/model3d` | 上传可选的嘉立创 3D 模型（OBJ+MTL `.zip`、`.obj` 或 `.glb`） |
| `POST` | `/bom/projects/:id/pcb/upload-auto` | 一次性多文件智能识别上传（自动区分 Gerber ZIP / CPL 坐标 / 3D OBJ ZIP 并完成解析） |
| `POST` | `/bom/projects/:id/pcb/resolve-scan` | 将扫描到的立创料袋码、自印 `partdesk:part:<id>` 标签码、C 编号或位号匹配到当前 BOM 项（可选 `broadcast: true` 实时推送给电脑大屏） |
| `GET` | `/bom/projects/:id/pcb/events` | SSE 实时推送通道，用于手机无线扫码遥控电脑大屏同步亮板、翻面与勾选已焊 |
| `POST` | `/bom/projects/:id/pcb/remote` | 发送手机遥控指令（`select` / `solder` / `flip`）并实时广播至同项目大屏 |
| `PATCH` | `/bom/projects/:id/pcb` | 更新阻焊板色、3D 模型对齐偏置或勾选/重置已焊位号（`toggleDesignators` / `clearSoldered`） |
| `DELETE` | `/bom/projects/:id/pcb` | 清除本项目已上传的 PCB 坐标 / Gerber / 3D 模型文件 |
| `POST` | `/bom/merge-shortfall` | **多项目合并缺料**：传入 `{ projectIds: string[] }`，返回合并缺口、跨项目抢料标记与来源项目分布 |
| `GET` | `/bom/merge-shortfall.csv?ids=id1,id2&format=lcsc` | 下载多项目合并缺料 CSV 或立创配单 CSV |

**`POST /api/v1/bom/merge-shortfall`**
```json
// Request
{ "projectIds": ["bom_01", "bom_02"] }
// Response
{
  "projects": [
    { "id": "bom_01", "name": "ESP32小夜灯", "boardQty": 2 },
    { "id": "bom_02", "name": "桌面焊台", "boardQty": 1 }
  ],
  "items": [
    {
      "key": "part:prt_06",
      "name": "0603 贴片电容 10uF 16V",
      "pkg": "0603",
      "lcscCode": "C19702",
      "totalNeed": 10,
      "stockQty": 3,
      "shortfall": 7,
      "conflict": true,
      "sources": [
        { "projectId": "bom_01", "projectName": "ESP32小夜灯", "qty": 4 },
        { "projectId": "bom_02", "projectName": "桌面焊台", "qty": 6 }
      ]
    }
  ]
}
```

**`PATCH /api/v1/bom/projects/:id/items/:itemId`**
```json
// Request（确认替代件并记住映射）
{
  "matchedPartId": "prt_09",
  "remember": true,
  "matchNote": "0805 替代"
}
```

---

## 5. 嘉立创联动与扫码解析接口（LCSC）

| Method | Path | 说明 |
| :--- | :--- | :--- |
| `GET` | `/lcsc/search?q=&limit=` | 按立创编号或中英文关键词检索嘉立创器件库（返回规范化后的完整 HTTPS 规格书与图片地址） |
| `GET` | `/lcsc/product/:code` | 精确查询单个 `Cxxxx` 立创器件详情 |
| `POST` | `/lcsc/resolve-scan` | 解析立创料袋二维码/条码文本，返回解析出的数量/编号、嘉立创详情及本地库内是否已存在 |
| `POST` | `/parts/:id/sync-lcsc` | 为任意渠道器件绑定立创编号并同步资料（支持 `updateName` / `forceImage` / `forceDatasheet` / `replaceImage`，保留原采购渠道与单价，原名自动保留到别名） |
| `POST` | `/parts/batch-sync-lcsc` | 批量智能匹配选中器件的立创编号、实物图与规格书链接（按型号、参数值与封装精准评分，保留原渠道与单价） |

---

## 6. 补货、系统设置与备份接口（Restock / Settings / System）

| Method | Path | 说明 |
| :--- | :--- | :--- |
| `GET` | `/restock` | 获取补货列表（`qty <= min_qty` 或 `restock_flag = 1`） |
| `POST` | `/restock/:partId/arrive` | 快捷到货入库（传入 `addQty`，增加库存并清除 `restock_flag` 与 `in_cart`） |
| `PATCH` | `/restock/:partId/cart` | 切换补货清单器件的「已加购」状态（`{ inCart: boolean }`） |
| `POST` | `/restock/cart/clear` | 清空补货清单全部「已加购」勾选 |
| `GET` | `/settings` | 获取全部系统设置（含自动下载开关、入库默认值、外观偏好）及本地存储占用统计（DB/图片/PDF 体积） |
| `PATCH` | `/settings` | 增量更新系统设置项 |
| `GET` | `/system/stats` | 获取侧边栏汇总数据（器件总数、待整理数、低库存数、库存估值、归位率） |
| `GET` | `/system/backup/db` | 下载一致性 SQLite 数据库备份（`.db`） |
| `GET` | `/system/backup/json` | 导出全量 JSON 数据 |
| `POST` | `/system/restore/json` | 从 JSON 备份导入恢复（支持合并或覆盖模式） |

---

## 7. AI 智能识别与选型接口（AI，OpenAI 兼容）

| Method | Path | 说明 |
| :--- | :--- | :--- |
| `POST` | `/ai/test` | 测试 AI 接口连通性（支持传入未保存的表单参数或使用已保存配置） |
| `POST` | `/ai/parse-order` | 上传电商订单截图（multipart 图片）和/或杂乱文本，返回标准化后的多条候选元器件列表 |
| `POST` | `/ai/query-stock` | 自然语言库存选型问答，返回简明建议与匹配到的库内 `partId` 列表 |

---

## 8. RTSP 摄像机扫码与局域网证书接口（RTSP / TLS）

| Method | Path | 说明 |
| :--- | :--- | :--- |
| `POST` | `/rtsp/test` | 通过 `ffmpeg` 抓取一帧测试 RTSP 连通性，返回延迟毫秒数与 Base64 预览图 |
| `GET` | `/rtsp/stream` | 按需拉取已配置的 RTSP 流并输出低延迟 MJPEG 流（`?zoom=1\|1.5\|2\|3` 中心放大裁切；客户端断开立即终止 `ffmpeg`） |
| `GET` | `/rtsp/snapshot.jpg` | 抓取单帧 JPEG 快照（支持 `?zoom=1\|1.5\|2\|3`） |
| `GET` | `/ca.crt` | （根路径，非 `/api/v1`）当 `data/certs/ca.crt` 存在时，下载局域网私有根证书供手机/电脑信任 HTTPS |

---

## 9. 外部 AI 画板选型接口与 MCP 端点（Agent / MCP）

| Method | Path | 说明 |
| :--- | :--- | :--- |
| `GET` | `/agent/catalog` | 现货库存精简总览（按阻容感封装归组 + 主动器件逐项列 `lcscCode` 与余量，附高密度 `compactText`） |
| `GET` | `/agent/search` | 现货精准检索（支持工程单位等效换算、`pkg` 归一化、`inStock` 与 `minQty` 过滤） |
| `POST` | `/agent/check-bom` | 批量预检候选器件清单，返回 `in_stock` / `low_stock` / `substitute`（同值不同封装现货）/ `missing` 与 `readyLcscCodes` |
| `GET` | `/agent/part/:id` | 获取单颗器件完整引脚定义（`pinout`）、用户备注（`note`）、规格书链接与收纳位置 |
| `POST` | `/agent/sync-bom` | 画板完成后将最终 BOM 推送到 PartDesk 建项目（不自动扣减库存） |
| `GET` | `/agent/boms?archived=false\|true\|all` | 列出已有 BOM 项目列表（含 `id`、版本号、出库进度与缺料统计，供改版更新前定位 `projectId`） |
| `POST` | `/agent/boms/:id/update-bom` | 原理图改版一键更新已有 BOM 项目（保留已出库进度与映射，自动退回被删已出库行库存，自动递增版本号并返回 Diff） |
| `POST` | `/mcp` | （根路径）标准 Streamable HTTP MCP 服务端点（JSON-RPC 2.0），暴露 `partdesk_catalog` / `partdesk_search` / `partdesk_check_bom` / `partdesk_part_detail` / `partdesk_sync_bom` / `partdesk_list_boms` / `partdesk_update_bom` |
