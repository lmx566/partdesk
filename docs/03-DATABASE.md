# 03 · 数据库与数据模型设计

## 1. 设计原则

- **零件即库存**：不拆分 `Part` 与 `StockItem` 表，单个元器件在 `parts` 表中直接维护当前数量、预警线与主位置，减少联表与界面操作层级。
- **双轨参数存储**：同时存储「原始展示值（如 `4.7kΩ`、`R0603`）」与「归一化索引值（如 `4700` + `OHM`、`0603`）」，既保留用户直观习惯，又支撑毫秒级等效搜索与 BOM 匹配。
- **可追溯与可撤销**：所有库存增减与 BOM 项目扣库均记录精简的 `stock_logs`，支持误操作回退。

## 2. 实体关系图（ER Diagram）

```mermaid
erDiagram
    containers ||--o{ parts : "stores"
    parts ||--o{ part_attachments : "has"
    parts ||--o{ stock_logs : "records"
    bom_projects ||--o{ bom_items : "contains"
    parts ||--o{ bom_items : "matched_by"
    parts ||--o{ bom_match_mappings : "mapped_to"

    containers {
        text id PK
        text name
        text type "free | grid"
        integer rows
        integer cols
        text label_prefix
        integer sort_order
        integer created_at
    }

    parts {
        text id PK
        text name
        text category
        text value_raw
        real value_norm
        text value_unit "OHM | PF | NH | V | A | NONE"
        text pkg_raw
        text pkg_norm
        integer qty
        integer min_qty
        text stock_level "exact | plenty | low | empty"
        real unit_price
        text channel
        text lcsc_code
        text datasheet_url
        text container_id FK
        text slot_code
        integer restock_flag
        text note
        text aliases_json
        text pinout_json
        integer created_at
        integer updated_at
    }

    app_settings {
        text key PK
        text value_json
        integer updated_at
    }

    part_attachments {
        text id PK
        text part_id FK
        text kind "photo | pinout | datasheet"
        text filename
        text mime_type
        text storage_path
        integer created_at
    }

    stock_logs {
        text id PK
        text part_id FK
        integer delta
        integer qty_after
        text reason "manual | restock | bom_deduct | bom_revert"
        text ref_id
        integer created_at
    }

    bom_projects {
        text id PK
        text name
        text version
        text filename
        integer board_qty
        text status "preparing | building | completed"
        integer archived
        text note
        integer created_at
        integer updated_at
    }

    bom_items {
        text id PK
        text project_id FK
        text designators
        text bom_name
        text bom_value
        text bom_pkg
        text bom_lcsc
        integer per_board
        integer issued_qty
        text matched_part_id FK
        text match_type "memory | exact | smart | candidate | missing"
        text match_note
        integer picked
    }

    bom_match_mappings {
        text id PK
        text bom_fingerprint UK
        text part_id FK
        integer hit_count
        integer updated_at
    }
```

## 3. 数据表详细定义

### 3.1 `containers`（收纳容器表）

支持自由堆放容器（快递盒、收纳袋）与规则网格容器（3D 打印分格盒）。

| 字段 | 类型 | 约束 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | TEXT | PK | UUID 或短 ID（如 `ctn_xxx`） |
| `name` | TEXT | NOT NULL | 容器名称（如 `1号快递盒`、`3D打印盒 A`） |
| `type` | TEXT | NOT NULL | `free`（自由容器）或 `grid`（网格容器） |
| `rows` | INTEGER | NULL | 网格行数（仅 `grid` 有效，如 `3`） |
| `cols` | INTEGER | NULL | 网格列数（仅 `grid` 有效，如 `4`） |
| `label_prefix` | TEXT | DEFAULT '' | 可选盒号前缀（如 `A`，生成 `A-B2`） |
| `is_inbox` | INTEGER | DEFAULT 0 | 是否为默认待整理容器（如 `1号快递盒` = `1`） |
| `sort_order` | INTEGER | DEFAULT 0 | 前端展示排序 |
| `created_at` | INTEGER | NOT NULL | Unix 毫秒时间戳 |

> **说明**：同一格位（`container_id + slot_code`）不强制唯一约束，允许用户在需要时往同一个大格子里放 2 袋零件；UI 默认优先高亮空位，提示已有零件的格子避免误覆盖。

### 3.2 `parts`（元器件主表）

| 字段 | 类型 | 约束 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | TEXT | PK | 短 ID（如 `prt_xxx`） |
| `name` | TEXT | NOT NULL | 展示名称 / 型号（如 `0603 贴片电容 0.1uF 50V`） |
| `category` | TEXT | NOT NULL | 分类：`电阻` / `电容` / `电感` / `芯片 IC` / `二极管/LED` / `MOS/三极管` / `接插件` / `模块` / `其他` |
| `value_raw` | TEXT | DEFAULT '' | 原始参数展示值（如 `0.1uF`、`4.7kΩ`、`3.3V`） |
| `value_norm` | REAL | NULL | 归一化数值（欧姆/皮法/纳亨），用于等效搜索与 BOM 匹配 |
| `value_unit` | TEXT | DEFAULT 'NONE' | 归一化基准单位：`OHM` / `PF` / `NH` / `NONE` |
| `pkg_raw` | TEXT | DEFAULT '' | 原始封装展示值（如 `SOT-223`、`0603`、`SMD-16P`） |
| `pkg_norm` | TEXT | DEFAULT '' | 归一化标准封装（全大写去冗余前缀，如 `0603`、`SOT-223`） |
| `qty` | INTEGER | NOT NULL DEFAULT 0 | 当前库存数量 |
| `min_qty` | INTEGER | NOT NULL DEFAULT 5 | 低库存预警线（`qty <= min_qty` 自动进入补货清单） |
| `stock_mode` | TEXT | DEFAULT 'exact' | `exact`（精确计数）或 `fuzzy`（耗材模糊态：`plenty`/`low`/`empty`） |
| `unit_price` | REAL | DEFAULT 0 | 参考单价（人民币元） |
| `channel` | TEXT | DEFAULT '拼多多' | 常购渠道：`拼多多` / `淘宝` / `嘉立创` / `其他` |
| `lcsc_code` | TEXT | DEFAULT '' | 立创编号（选填，全大写，如 `C25804`） |
| `datasheet_url` | TEXT | DEFAULT '' | 独立规格书在线链接（完整 `https://` URL，与 `note` 彻底分离） |
| `container_id` | TEXT | FK → `containers.id` (SET NULL) | 所在收纳容器 |
| `slot_code` | TEXT | DEFAULT '' | 格位编码（仅网格容器，如 `A1`、`B3`） |
| `restock_flag` | INTEGER | DEFAULT 0 | 手动加入补货清单标记（`0` / `1`） |
| `note` | TEXT | DEFAULT '' | 个人踩坑笔记 |
| `aliases_json` | TEXT | DEFAULT '[]' | 搜索别名数组（自动生成等效代码如 `["104","100nf"]` + 用户自定义） |
| `pinout_json` | TEXT | DEFAULT '[]' | 结构化引脚速查 `[{"pin":"1","name":"GND","desc":"地"}]` |
| `created_at` | INTEGER | NOT NULL | 创建时间 |
| `updated_at` | INTEGER | NOT NULL | 更新时间 |

**索引设计**：
- `idx_parts_category (category)`
- `idx_parts_norm_val_pkg (value_unit, value_norm, pkg_norm)` — 加速 BOM 第 3 级值+封装智能匹配
- `idx_parts_lcsc (lcsc_code)` — 加速立创编号精确查询
- `idx_parts_container (container_id, slot_code)` — 加速收纳盒与格位渲染

### 3.3 `part_attachments`（附件表）

| 字段 | 类型 | 约束 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | TEXT | PK | 附件 ID |
| `part_id` | TEXT | FK → `parts.id` (CASCADE) | 所属元器件 |
| `kind` | TEXT | NOT NULL | `photo`（实物图）/ `pinout`（引脚截图）/ `datasheet`（PDF 规格书） |
| `filename` | TEXT | NOT NULL | 原始文件名 |
| `mime_type` | TEXT | NOT NULL | MIME 类型 |
| `storage_path` | TEXT | NOT NULL | 相对 `./data/uploads` 的存储路径 |
| `created_at` | INTEGER | NOT NULL | 上传时间 |

### 3.4 `stock_logs`（库存变更流水表）

| 字段 | 类型 | 约束 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | TEXT | PK | 流水 ID |
| `part_id` | TEXT | FK → `parts.id` (CASCADE) | 元器件 ID |
| `delta` | INTEGER | NOT NULL | 变化量（正数入库，负数出库） |
| `qty_after` | INTEGER | NOT NULL | 变更后余额 |
| `reason` | TEXT | NOT NULL | `manual` / `restock` / `bom_deduct` / `bom_revert` |
| `ref_id` | TEXT | DEFAULT '' | 关联对象 ID（如 `bom_projects.id`） |
| `created_at` | INTEGER | NOT NULL | 时间戳 |

### 3.5 `bom_projects` & `bom_items`（多 BOM 项目与逐项出库进度表）

**`bom_projects`**：持久保存每次打板项目，支持多项目并行、归档与分批追加套数。

| 字段 | 类型 | 约束 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | TEXT | PK | 项目 ID（`bom_xxx`） |
| `name` | TEXT | NOT NULL | 项目名称（可编辑） |
| `version` | TEXT | NOT NULL DEFAULT 'v1.0' | 版本标签（如 `v1.0`、`v1.2`） |
| `filename` | TEXT | NOT NULL | 原始导入文件名 |
| `board_qty` | INTEGER | NOT NULL DEFAULT 1 | 累计计划焊接套数（支持追加复焊） |
| `status` | TEXT | NOT NULL DEFAULT 'preparing' | `preparing`（备料中）/ `building`（焊接中）/ `completed`（已完工）；兼容旧库 `draft`/`deducted` 自动迁移 |
| `archived` | INTEGER | NOT NULL DEFAULT 0 | 归档标记（`0` 活跃 / `1` 已归档） |
| `note` | TEXT | NOT NULL DEFAULT '' | 项目备注 |
| `deducted_at` | INTEGER | NULL | 最近一次出库时间戳 |
| `created_at` / `updated_at` | INTEGER | NOT NULL | 创建与更新时间 |

**`bom_items`**：记录每行 BOM 器件的匹配结果与独立出库进度。

| 字段 | 类型 | 约束 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | TEXT | PK | 明细行 ID |
| `project_id` | TEXT | FK → `bom_projects.id` (CASCADE) | 所属项目 |
| `designators` | TEXT | DEFAULT '' | 位号（如 `C1, C2, C3`） |
| `bom_name` / `bom_value` / `bom_pkg` / `bom_lcsc` | TEXT | — | BOM 原始字段 |
| `per_board` | INTEGER | NOT NULL DEFAULT 1 | 单板用量 |
| `issued_qty` | INTEGER | NOT NULL DEFAULT 0 | **本行累计已出库数量**（持久化出库进度，追加套数时不丢失） |
| `matched_part_id` | TEXT | FK → `parts.id` (SET NULL) | 匹配到的库内器件 |
| `match_type` | TEXT | NOT NULL | `memory` / `exact` / `smart` / `candidate` / `missing` |
| `match_note` | TEXT | DEFAULT '' | 短匹配标注 |
| `candidate_ids_json` | TEXT | DEFAULT '[]' | 候选推荐 `part_id` 列表 |
| `picked` | INTEGER | NOT NULL DEFAULT 0 | 捡料勾选状态（`0` / `1`） |

> **旧库无损升级规则**：启动检测缺失列时自动 `ALTER TABLE` 补齐 `version`、`archived`、`note` 与 `issued_qty`；对旧库 `status = 'deducted'` 的项目，自动将已匹配行回填 `issued_qty = per_board * board_qty` 并将状态升级为 `completed`。

### 3.6 `bom_match_mappings`（历史匹配记忆表）

解决拼多多/淘宝件与嘉立创 EDA 命名不一致的核心记忆表。

| 字段 | 类型 | 约束 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | TEXT | PK | ID |
| `bom_fingerprint` | TEXT | UNIQUE NOT NULL | BOM 器件指纹：`lower(trim(bom_lcsc))` 或 `lower(trim(bom_name)) + "::" + pkg_norm` |
| `part_id` | TEXT | FK → `parts.id` (CASCADE) | 用户确认对应的库内元器件 |
| `hit_count` | INTEGER | DEFAULT 1 | 命中次数统计 |
| `updated_at` | INTEGER | NOT NULL | 最近使用时间 |

### 3.7 `app_settings`（系统配置表）

采用轻量键值表持久化个人偏好，后端读取时与默认配置合并，后续扩展新设置项无需改动表结构。

| 字段 | 类型 | 约束 | 说明 |
| :--- | :--- | :--- | :--- |
| `key` | TEXT | PK | 配置项键名（见下表） |
| `value_json` | TEXT | NOT NULL | JSON 序列化后的配置值 |
| `updated_at` | INTEGER | NOT NULL | 更新时间戳 |

**V1 规划配置项清单**：

| Key | 类型 | 默认值 | 说明 |
| :--- | :--- | :--- | :--- |
| `lcsc.autoDownloadImage` | boolean | `true` | 立创入库 / 同步时自动下载实物图到本地 `uploads/` |
| `lcsc.autoDownloadDatasheet` | boolean | `false` | 立创入库 / 同步时自动下载规格书 PDF 到本地 `uploads/` |
| `lcsc.maxDatasheetSizeMb` | number | `15` | 自动下载单份规格书 PDF 的最大体积限制（MB） |
| `entry.defaultContainerId` | string | `ctn_inbox` | 入库弹窗默认存放容器 |
| `entry.defaultChannel` | string | `'拼多多'` | 默认采购渠道 |
| `entry.defaultMinQty` | number | `5` | 新建器件默认低库存预警线 |
| `scan.autoAdd` | boolean | `false` | 扫码模式是否默认开启「连续自动入库」 |
| `scan.onDuplicateLcsc` | `'stack' \| 'prompt'` | `'prompt'` | 扫码命中已有立创编号时：自动叠加库存 或 提示确认 |
| `ui.theme` | `'system' \| 'light' \| 'dark'` | `'system'` | 主题模式 |
| `ui.defaultInventoryView` | `'table' \| 'card'` | `'table'` | 元件库默认视图 |

## 4. 数据备份与导出策略

- **单文件备份**：接口直接通过 SQLite `VACUUM INTO` 生成一致性快照文件 `partdesk-backup-YYYYMMDD.db` 供浏览器下载。
- **可读 JSON 导出**：导出包含 `containers`、`parts`、`bom_match_mappings` 的标准 JSON，便于跨版本迁移或人工审查。
- **初始化种子数据**：首次启动且数据库为空时，自动创建默认容器 `1号快递盒`（`is_inbox = 1`），保证用户打开即可直接入库。
