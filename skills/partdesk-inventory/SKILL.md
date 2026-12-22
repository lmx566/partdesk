---
name: partdesk-inventory
description: >-
  Query and leverage the user's personal electronic components inventory in PartDesk
  (hosted at http://127.0.0.1:18300 or via PARTDESK_URL) during hardware design, schematic capture,
  PCB layout, component selection, or BOM checking. Works seamlessly alongside 嘉立创EDA
  (EasyEDA Pro) CLI workflows: checks on-hand stock first, returns verified LCSC C-codes
  for direct placement, surfaces in-stock package substitution hints, reads saved pinouts
  and caveats, and optionally syncs finished BOMs back to PartDesk.
  Trigger on: "画板", "原理图", "PCB", "元器件选型", "查库存", "现货优先", "PartDesk",
  "嘉立创EDA", "EasyEDA", "BOM核对", "schematic", "component selection".
---

# PartDesk Inventory-First Hardware Design Skill

This skill connects AI hardware design workflows (such as **嘉立创EDA / EasyEDA Pro CLI** `LCEDA-Pro`) directly to the user's live personal inventory in **PartDesk**.

- **Default PartDesk URL**: `http://127.0.0.1:18300` (override via `PARTDESK_URL` env or `--url`)
- **Authentication (when enabled)**: Set `PARTDESK_TOKEN=pd_...` env or pass `--token pd_...` (generate a `mcp`-scoped API Token in PartDesk Settings → 安全与访问控制)
- **MCP Endpoint (for external MCP clients)**: `https://<YOUR_DOMAIN>/mcp` with header `Authorization: Bearer pd_...`
- **CLI Script**: `scripts/partdesk.mjs` (zero external dependencies, requires Node.js 18+)

---

## Core Selection Policy: Flexible Inventory-First（灵活优先）

1. **Always check on-hand stock BEFORE finalizing component choices.**
   Prefer MCUs, power ICs, MOSFETs, diodes, connectors, and passive footprints already in stock.
2. **Use verified LCSC C-codes (`lcscCode`)** from PartDesk when placing parts in 嘉立创EDA CLI so schematic symbols, PCB footprints, and BOM C-codes match physical parts on the user's desk 1:1.
3. **Flexible substitutions — ask, don't force.**
   If the ideal footprint is missing (e.g. `22uF 0805`), but an equivalent value exists in another in-stock package (e.g. `22uF 1206 ×8`), present the substitute option clearly and let the user decide whether to switch footprints or purchase new parts.
4. **Never stall on missing parts.**
   When a needed part is not in inventory, propose a common LCSC component and summarize the shortfall list clearly.
5. **Read-only safety by default.**
   Inventory queries (`catalog`, `search`, `check`, `part`, `boms`) are strictly read-only. **NEVER** create or modify a BOM (`push-bom`, `update-bom`) unless the user explicitly asks or confirms; `push-bom` never deducts stock, and `update-bom` preserves existing `issuedQty` while only auto-reverting stock for removed already-issued rows.

---

## Standard 4-Step Hardware Design Workflow

### Step 1: Inspect On-Hand Catalog (Before Architecture / Part Selection)

Run once at the start of any circuit design task to see all in-stock active parts and grouped passive values:

```bash
node <SKILL_DIR>/scripts/partdesk.mjs catalog
```

Optional filters:
```bash
node <SKILL_DIR>/scripts/partdesk.mjs catalog --category "芯片 IC"
node <SKILL_DIR>/scripts/partdesk.mjs catalog --pkg 0603
```

Use this catalog to anchor your design around parts the user already owns (e.g., existing MCU modules, DC-DC / LDO regulators, MOSFETs, Schottky diodes, Type-C connectors, and stocked `0603` / `1206` / `2512` resistor & capacitor values).

### Step 2: Targeted Stock Search (When Picking Specific Parts)

Supports automatic engineering unit equivalence (`100nF = 0.1uF = 104`, `50mΩ = 0.05Ω`, `4k7 = 4.7kΩ`) and normalized footprint filtering (`R0603 -> 0603`, `SOP-8_L5.0 -> SOP-8`):

```bash
node <SKILL_DIR>/scripts/partdesk.mjs search "100nF" --pkg 0603
node <SKILL_DIR>/scripts/partdesk.mjs search "50mΩ" --pkg 2512
node <SKILL_DIR>/scripts/partdesk.mjs search "Type-C"
node <SKILL_DIR>/scripts/partdesk.mjs search "LDO" --json
```

### Step 3: Batch Pre-Check Candidate BOM & Inspect Pinouts (Before Placing Parts in EDA)

Before running EasyEDA CLI placement commands, batch-check your planned component list against live inventory:

```bash
node <SKILL_DIR>/scripts/partdesk.mjs check --boards 1 --json '[
  {"name":"ESP32-S3-WROOM-1U-N16R8","qty":1},
  {"name":"AMS1117-3.3","pkg":"SOT-89","qty":1},
  {"name":"100nF","pkg":"0603","qty":8},
  {"name":"22uF","pkg":"0805","qty":2},
  {"name":"50mΩ","pkg":"2512","qty":1}
]'
```

Review the output with the user:
- **`[现货]`**: Pass the returned `lcscCode` (e.g. `C3013946`, `C20628883`) directly into 嘉立创EDA CLI for placement.
- **`[不足]`**: Inform the user of the shortfall quantity.
- **`[替代]`**: Show the in-stock alternative (e.g. `1206 22uF ×8`) and ask if they prefer switching footprints to avoid buying new stock.
- **`[无货]`**: Recommend a standard LCSC part and include it in the new-purchase summary.

For key ICs, connectors, or modules from inventory, check saved pinouts and user notes before wiring:

```bash
node <SKILL_DIR>/scripts/partdesk.mjs part <partId>
```

### Step 4: Sync or Revision-Update BOM in PartDesk (Only After User Confirms)

After schematic capture is complete and exported (CSV / XLSX / JSON), ask the user if they want to create a new BOM project or update an existing project after a schematic revision:

**Create new BOM project (`push-bom`):**
```bash
node <SKILL_DIR>/scripts/partdesk.mjs push-bom \
  --name "MyBoard" \
  --version "v1.0" \
  --boards 2 \
  --file ./BOM_MyBoard.csv
```

Or directly from JSON items:
```bash
node <SKILL_DIR>/scripts/partdesk.mjs push-bom \
  --name "MyBoard" \
  --version "v1.0" \
  --json '[{"bomName":"10kΩ","bomPkg":"0603","designators":"R1,R2","perBoard":2,"bomLcsc":"C2906982"}]'
```

**Revision-update an existing BOM project (`boms` + `update-bom`):**
First list existing BOM projects to find the target `projectId`:
```bash
node <SKILL_DIR>/scripts/partdesk.mjs boms
```
Then push the revised BOM (preserves `issuedQty` & matched inventory bindings, auto-reverts stock if an already-issued component was removed, auto-bumps version e.g. `v1.0 → v1.1`, and prints the `+added / ~changed / -removed` diff):
```bash
node <SKILL_DIR>/scripts/partdesk.mjs update-bom \
  --id bom_xxxxxxxxxx \
  --file ./BOM_MyBoard_v1.1.csv
```
Or via JSON:
```bash
node <SKILL_DIR>/scripts/partdesk.mjs update-bom \
  --id bom_xxxxxxxxxx \
  --version "v1.1" \
  --json '[{"bomName":"10kΩ","bomPkg":"0603","designators":"R1,R2,R3","perBoard":3,"bomLcsc":"C2906982"}]'
```

---

## Optional: MCP Configuration for Other AI Clients

PartDesk also exposes a standard Streamable HTTP MCP endpoint directly on the NAS (zero extra services):

```json
{
  "mcpServers": {
    "partdesk": {
      "url": "http://<YOUR_HOST>:18300/mcp"
    }
  }
}
```

Available MCP tools: `partdesk_catalog`, `partdesk_search`, `partdesk_check_bom`, `partdesk_part_detail`, `partdesk_sync_bom`, `partdesk_list_boms`, `partdesk_update_bom`.
