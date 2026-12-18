# 04 · 核心算法与解析规则设计

本文档定义 PartDesk 区别于普通表格工具的三大核心算法，全部位于 `packages/shared` 与 `packages/server/src/services`，确保可单测、确定性强、离线零依赖运行。

---

## 1. 工程单位与封装归一化引擎

所有元器件入库、搜索关键词处理、以及 BOM 智能匹配均通过同一套归一化引擎处理。

### 1.1 电阻值归一化（基准单位：`OHM`）

将任意电阻写法统一换算为欧姆浮点数（`value_norm`）：

| 输入格式 | 正则 / 规则 | 归一化结果 (`OHM`) | 自动生成搜索别名 |
| :--- | :--- | :--- | :--- |
| 常规带单位 | `10k`、`10kΩ`、`4.7K`、`1M`、`100R`、`0R` | `10000`、`4700`、`1000000`、`100`、`0` | `10k`, `103` |
| 欧洲/丝印小数写法 | `4k7`、`2R2`、`0R1`、`1M5`（字母代小数点） | `4700`、`2.2`、`0.1`、`1500000` | `4.7k`, `472` |
| 3 位/4 位贴片丝印码 | 仅在明确为电阻上下文时解析：`103` → `10 × 10^3`；`4701` → `470 × 10^1` | `10000`、`4700` | `10k`, `4.7k` |

**容差比对**：浮点数比较采用相对误差 `|a - b| / max(a, b) < 1e-6`（避免 `4.7 * 1000` 浮点精度误差）。

### 1.2 电容值归一化（基准单位：`PF`，皮法）

| 输入格式 | 换算系数 | 示例 → `PF` | 自动生成搜索别名 |
| :--- | :--- | :--- | :--- |
| `pF` / `p` | `× 1` | `22pF` → `22` | `220` |
| `nF` / `n` | `× 1,000` | `100nF` → `100000` | `0.1uF`, `104` |
| `uF` / `μF` / `u` | `× 1,000,000` | `0.1uF` → `100000`、`10uF` → `10000000` | `100nF`, `104` / `106` |
| 3 位电容码 | `AB × 10^C` (pF)，在电容上下文或常见码（`104`/`105`/`106`/`103`/`220`）下生效 | `104` → `100000` | `0.1uF`, `100nF` |

### 1.3 电感值归一化（基准单位：`NH`，纳亨）

- `nH` → `× 1`；`uH` / `μH` → `× 1,000`；`mH` → `× 1,000,000`；`4R7`（电感上下文）→ `4700 nH`。

### 1.4 封装归一化（`pkg_norm`）

嘉立创 EDA 导出的封装名往往带有前缀、后缀或公制尺寸，需清洗为统一标准封装：

```text
清洗管道：
1. 转大写并去首尾空格
2. 匹配标准贴片英制封装：
   /(?:^|[^0-9])(0201|0402|0603|0805|1206|1210|2010|2512)(?:[^0-9]|$)/
   例：R0603 / C0603 / RES-SMD_0603-1608 / LED0603 / CAP-SMD_0603 → "0603"
3. 匹配常见 IC / 晶体管封装（去多余引脚数后缀或厂商后缀）：
   - SOT-23-3 / SOT23 / SOT-23-3L → "SOT-23"
   - SOT-23-5 / SOT23-5 → "SOT-23-5"
   - SOT-23-6 → "SOT-23-6"
   - SOT-223-3P / SOT223 → "SOT-223"
   - SOP-8 / SOIC-8 / SO-8 → "SOP-8"
   - TSSOP-20 / SSOP-16 / QFN-32 / LQFP-48 → 统一为 "系列-引脚数"
4. 匹配常见接插件特征：
   - 含 TYPE-C / USB-C + 16P → "TYPE-C-16P"
   - 含 TYPE-C / USB-C + 6P → "TYPE-C-6P"
   - 2.54mm 排针/排母 → 保留间距与规格（如 "HDR-2.54"）
5. 未命中上述规则时：保留去除多余空格后的大写原值
```

---

## 2. 拼多多 / 淘宝杂乱标题解析规则

用于「粘贴解析」入库弹窗，纯本地规则毫秒级执行，实时回显到可编辑预览表单。

### 2.1 解析流水线

1. **渠道与立创编号提取**：
   - 含 `拼多多` / `PDD` → `拼多多`；含 `淘宝` / `天猫` → `淘宝`；含 `嘉立创` / `立创` 或命中 `/\bC\d{4,8}\b/` → `嘉立创`（并提取 `lcsc_code`）。
2. **价格与数量提取**：
   - 数量：`(\d+)\s*(?:个|只|颗|片|套|条|根|pcs|PCS)`（默认回落为 `10`）。
   - 总价与单价：命中 `(?:¥|￥)\s*(\d+(?:\.\d+)?)` 时，计算 `unit_price = round(total / qty, 4)`。
3. **分类推断（关键词打分）**：
   - 命中 `贴片电阻` / `电阻` / `Ω` / `欧姆` → `电阻`
   - 命中 `电容` / `MLCC` / `X7R` / `C0G` / `电解` / `uF` / `nF` / `pF` → `电容`
   - 命中 `电感` / `磁珠` / `uH` → `电感`
   - 命中 `LED` / `发光二极管` / `肖特基` / `稳压管` / `二极管` → `二极管/LED`
   - 命中 `MOS` / `三极管` / `NMOS` / `PMOS` → `MOS/三极管`
   - 命中 `Type-C` / `母座` / `排针` / `排母` / `端子` / `XH2.54` / `开关` / `按键` → `接插件`
   - 命中 `芯片` / `LDO` / `稳压` / `MCU` / `单片机` / `驱动` / `运放` / `DCDC` / `STM32` / `CH340` / `AMS1117` → `芯片 IC`
   - 命中 `模块` / `开发板` / `传感器` / `模组` / `ESP32` → `模块`
4. **参数值与封装提取**：
   - 复用第 1 节的封装归一化正则与工程单位提取器。
5. **名称净化**：
   - 剔除促销噪声词：`【.*?】`、`包邮`、`全新原装`、`买\d+送\d+`、`厂家直销`、`现货`、`拼多多/淘宝`、价格串与包装数量尾缀，截取简洁可读的器件名。

---

## 3. 嘉立创 EDA BOM 解析与 4 级智能匹配算法

### 3.1 嘉立创 EDA 表头自动适配

同时支持 **嘉立创 EDA 专业版** 与 **标准版** 导出的 CSV（UTF-8 / UTF-16LE / GBK）及 XLSX 文件。通过列头别名表自动映射，不依赖固定列顺序：

| 目标字段 | 兼容表头名称（不区分大小写） |
| :--- | :--- |
| `bom_name` | `Name`, `名称`, `器件名`, `Comment`, `器件名称` |
| `bom_value` | `Value`, `值`, `参数`, `器件值` |
| `designators` | `Designator`, `位号` |
| `bom_pkg` | `Footprint`, `封装`, `PCB Footprint` |
| `per_board` | `Quantity`, `数量`, `Qty`（若无此列，按 `designators` 逗号分隔个数自动计算） |
| `bom_lcsc` | `Supplier Part`, `立创编号`, `LCSC Part`, `LCSC`, `供应商编号`, `商城编号` |
| `mfg_part` | `Manufacturer Part`, `制造商编号`, `型号`, `MPN` |

**BOM 行预处理**：
- 自动过滤空行、注释行、测试点/定位孔（封装含 `FIDUCIAL` / `MOUNTING` / `TESTPOINT` 时标记忽略或允许用户取消勾选）。
- 若 `bom_name` 为空则回退取 `mfg_part` 或 `bom_value`。

### 3.2 四级渐进匹配逻辑

对解析出的每一行 BOM 器件 `item`，按严格优先级依次匹配本地 `parts` 库：

```mermaid
flowchart TD
    Start["BOM 单行器件"] --> L1{"L1: 历史记忆映射表\nbom_match_mappings"}
    L1 -- 命中 --> Done1["match_type = memory\n直接绑定历史确认的 part_id"]
    L1 -- 未命中 --> L2{"L2: 立创编号 或 精确型号\nlcsc_code / 清洗后型号匹配"}
    L2 -- 命中 --> Done2["match_type = exact\n精确命中"]
    L2 -- 未命中 --> L3{"L3: 归一化值 + 归一化封装\n(value_unit, value_norm, pkg_norm)"}
    L3 -- 命中 --> Done3["match_type = smart\n阻容感无编号智能等价命中"]
    L3 -- 未命中 --> L4{"L4: 模糊候选打分\n同值异封装 / 型号前缀相似 / 关键词重合"}
    L4 -- 存在候选 --> Done4["match_type = candidate\n返回 Top 3 候选供一键确认替代"]
    L4 -- 无候选 --> Done5["match_type = missing\n标为缺料"]
```

**关键细节说明**：
- **L1 历史记忆指纹**：优先用 `lcsc:${bom_lcsc}`，若无立创编号则用 `nvp:${lower(bom_name)}::${pkg_norm}`。用户一旦在界面手动点选某个库内零件作为匹配/替代，立即写入 `bom_match_mappings`，后续所有新导入的 BOM 自动命中。
- **L2 型号清洗匹配**：对比 `bom_name` / `mfg_part` 与库内 `part.name` 时，剥离常见包装尾缀（如 `-TR`、`-REEL`、`-N4`、`T/R`）后做大小写无关精确包含匹配（例如 `AMS1117-3.3` 命中 `AMS1117-3.3V`）。
- **L3 阻容感值+封装匹配**：
  - 仅在 `value_unit !== 'NONE'` 且 `value_norm !== null` 时触发。
  - 若库内存在多条同值同封装记录（例如精度不同或在不同盒子），优先选择**库存量更大**的一条，并在候选列表保留其余条供切换。
- **L4 模糊候选推荐**：
  - 规则 A（同值不同封装）：如 BOM 要 `0603 10kΩ`，库里只有 `0805 10kΩ` → 推荐并标注 `封装不同 (0805)`。
  - 规则 B（同分类/型号前缀重合）：如 BOM 要 `LED-0603-WarmWhite`，库里有 `0805 暖白光 LED` → 按分词重合度排序推荐 Top 3。

### 3.3 逐项出库进度、追加套数与多项目合并缺料

#### 1) 实时需求、进度与成本计算
对项目内的每一行 BOM 器件：
- `needQty = perBoard * boardQty`（总需求量）
- `remainingQty = max(0, needQty - issuedQty)`（待出库量）
- `shortfall = matchedPart ? max(0, remainingQty - matchedPart.qty) : remainingQty`（**基于待出库量计算真实缺口**，已出库部分不再重复计缺）
- **行状态 `status`**：
  - `issued`：`issuedQty >= needQty`（已全部出库）
  - `partial`：`0 < issuedQty < needQty`（部分已出库，含追加套数后新增待出库）
  - `ok`：`issuedQty === 0` 且 `matchedPart.qty >= remainingQty`（就绪可出库）
  - `low`：`matchedPart` 存在但 `matchedPart.qty < remainingQty`（库存不足）
  - `missing`：`!matchedPart`（未匹配）
- **项目状态自动派生**：
  - 所有行均为 `issued` → `completed`
  - 任意行 `issuedQty > 0` → `building`
  - 全部行 `issuedQty === 0` → `preparing`
- **单板参考成本**：`unitCost = sum(perBoard * (matchedPart?.unitPrice || 0))`

#### 2) 逐项出库 / 批量出库就绪项 / 单行撤销（原子事务）
- **单行出库（`issueItem`）**：默认出库 `remainingQty`（也支持自定义部分出库量 `qty`）。在单个 SQLite 事务中校验库存、扣减 `parts.qty`、累加 `bom_items.issued_qty`、写入 `stock_logs (reason = 'bom_deduct', ref_id = project.id)`，并自动更新项目状态。
- **一键出库就绪项（`issueReady`）**：单事务筛选所有 `matchedPart != null && remainingQty > 0 && matchedPart.qty >= remainingQty` 的行，批量完成出库并标记 `picked = 1`。
- **单行撤销（`revertItem`）**：支持撤销单行已出库量（默认退回全部 `issued_qty`），反向加回 `parts.qty`、扣减 `bom_items.issued_qty`、写入 `stock_logs (reason = 'bom_revert')` 并重算项目状态。
- **整单撤销（`revertProject`）**：将该项目中所有 `issued_qty > 0` 的行统一退回库存并清零 `issued_qty`。
- **追加焊接套数（复焊）**：用户将 `boardQty` 调大（如 `1 → 3`）时，原有 `issued_qty` 保持不变，系统自动计算出新增 2 套对应的 `remainingQty`，项目状态由 `completed` 自动回到 `building`。

#### 3) 多项目合并缺料算法（Cross-Project Merged Shortfall）
输入勾选的多个项目 ID 列表 `projectIds[]`：
1. 仅汇总各项目中 **尚未出库的待出库量（`remainingQty > 0`）**。
2. **已匹配库内器件的行**：按 `matchedPartId` 聚合总待出库量 `totalRemaining = sum(remainingQty)`，记录每个来源项目明细 `sources: [{ projectId, projectName, qty }]`。
   - 合并真实缺口：`mergedShortfall = max(0, totalRemaining - part.qty)`。
   - **跨项目抢料预警（`conflict = true`）**：当每个单项目内 `remainingQty <= part.qty`（单看都够），但多项目合并后 `totalRemaining > part.qty` 时触发，提醒用户提前多买。
3. **未匹配库内器件的行**：按 `bomFingerprint` 聚合 `totalRemaining`，`mergedShortfall = totalRemaining`。
4. 过滤出 `mergedShortfall > 0` 的汇总行，按缺口降序输出，支持一键复制及导出合并 CSV / 立创配单 CSV。

---

## 4. 立创料袋扫码解析与嘉立创接口联动规则

### 4.1 条码 / 二维码解析（`parseComponentBarcode`）

按优先级识别以下格式：
1. **立创发货袋结构化二维码**：如 `{pbn:PICK...,on:SO...,pc:C25804,pm:0603WAF1002T5E,qty:100}`、JSON 或 URL 参数格式，正则提取 `lcscCode`（`pc`）、`qty`、`model`（`pm`）、`orderNo`（`on`）。
2. **纯立创编号 / 商品链接**：如 `C25804` 或含 `productCode=C25804` 的链接，提取 `lcscCode`。
3. **通用条码 / 型号文本**：回落为关键词送入嘉立创器件搜索。

### 4.2 嘉立创公开器件库查询与 URL 规范化

- **主查询源**：`POST https://pro.lceda.cn/api/eda/product/search`（返回中文品名、封装、人民币阶梯价、商品图与规格书路径）。
- **兜底源**：`GET https://wmsc.lcsc.com/ftps/wm/product/detail?productCode=Cxxxx`。
- **规格书 URL 补全**：`pro.lceda.cn` 返回的 `pdfFileUrl` 若为相对路径（如 `/upload/public/pdf/source/...pdf`），必须自动补全为 `https://atta.szlcsc.com${pdfFileUrl}` 后再写入 `parts.datasheet_url` 或发起本地下载。
- **按系统设置执行本地缓存**：
  - `lcsc.autoDownloadImage === true` 时，后台抓取 `imageUrl` 落盘至 `uploads/` 并写入 `part_attachments (kind = 'photo')`。
  - `lcsc.autoDownloadDatasheet === true` 时，先检查 `Content-Length <= maxDatasheetSizeMb * 1024 * 1024`，再抓取 PDF 落盘并写入 `part_attachments (kind = 'datasheet')`。

