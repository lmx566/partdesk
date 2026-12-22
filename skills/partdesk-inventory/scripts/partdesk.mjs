#!/usr/bin/env node
/**
 * PartDesk Inventory CLI (zero external dependencies, Node 18+)
 * Used by AI agents during schematic / PCB design to query personal component stock,
 * pre-check candidate BOMs with LCSC C-codes, inspect pinouts/notes, and push finished BOMs.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function loadLocalCredentials() {
  const credPath = path.join(os.homedir(), '.config', 'partdesk', 'credentials.env');
  const out = {};
  try {
    if (!fs.existsSync(credPath)) return out;
    const lines = fs.readFileSync(credPath, 'utf8').split(/\r?\n/);
    for (const raw of lines) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq <= 0) continue;
      const k = line.slice(0, eq).trim().replace(/^export\s+/, '');
      let v = line.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      out[k] = v;
    }
  } catch {
    // ignore unreadable credential file
  }
  return out;
}

const LOCAL_CREDS = loadLocalCredentials();
const DEFAULT_URL =
  process.env.PARTDESK_URL || LOCAL_CREDS.PARTDESK_URL || 'http://127.0.0.1:18300';
let AUTH_TOKEN = (process.env.PARTDESK_TOKEN || LOCAL_CREDS.PARTDESK_TOKEN || '').trim();

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i++;
      }
    } else {
      positionals.push(a);
    }
  }
  return { positionals, flags };
}

async function apiFetch(baseUrl, endpoint, init = {}) {
  const url = `${baseUrl.replace(/\/+$/, '')}${endpoint}`;
  const headers = { ...(init.headers || {}) };
  if (AUTH_TOKEN && !headers.Authorization && !headers.authorization) {
    headers.Authorization = `Bearer ${AUTH_TOKEN}`;
  }
  const res = await fetch(url, { ...init, headers });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const msg = data?.error?.message || data?.message || `HTTP ${res.status}`;
    throw new Error(`${msg} (${url})`);
  }
  return data;
}

function parseSimpleCsvBom(csvText) {
  const lines = csvText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];
  const splitRow = (line) => {
    const out = [];
    let cur = '';
    let inQ = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQ && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQ = !inQ;
        }
      } else if ((ch === ',' || ch === '\t') && !inQ) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };
  const headers = splitRow(lines[0]).map((h) => h.toLowerCase());
  const findCol = (pats) => headers.findIndex((h) => pats.some((p) => h.includes(p)));
  const nameIdx = findCol(['name', 'comment', 'value', '名称', '型号', '器件']);
  const valIdx = findCol(['value', '参数', '阻值', '容值']);
  const pkgIdx = findCol(['footprint', 'package', '封装']);
  const qtyIdx = findCol(['quantity', 'qty', '数量']);
  const lcscIdx = findCol(['supplier part', 'lcsc', '立创', '商品编号']);
  const desIdx = findCol(['designator', '位号']);

  const items = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = splitRow(lines[i]);
    const name = cols[nameIdx >= 0 ? nameIdx : 0] || '';
    if (!name) continue;
    items.push({
      name,
      value: valIdx >= 0 && valIdx !== nameIdx ? cols[valIdx] || '' : '',
      pkg: pkgIdx >= 0 ? cols[pkgIdx] || '' : '',
      qty: Math.max(1, parseInt(cols[qtyIdx] || '1', 10) || 1),
      lcscCode: lcscIdx >= 0 ? cols[lcscIdx] || '' : '',
      designators: desIdx >= 0 ? cols[desIdx] || '' : '',
    });
  }
  return items;
}

function printHelp() {
  console.log(`PartDesk Inventory CLI (target: ${DEFAULT_URL})

Usage:
  node partdesk.mjs catalog [--category 芯片 IC] [--pkg 0603] [--all] [--json]
  node partdesk.mjs search <query> [--category ...] [--pkg ...] [--min-qty 1] [--all] [--limit 20] [--json]
  node partdesk.mjs check --json '[{"name":"10kΩ","pkg":"0603","qty":4}]' [--boards 1] [--raw]
  node partdesk.mjs check --file <bom.json|bom.csv> [--boards 1] [--raw]
  node partdesk.mjs part <partId> [--json]
  node partdesk.mjs boms [--all] [--archived] [--json]
  node partdesk.mjs push-bom --name <projectName> --file <bom.csv|bom.xlsx|bom.json> [--version v1.0] [--boards 1] [--note ...]
  node partdesk.mjs update-bom --id <projectId> --file <bom.csv|bom.xlsx|bom.json> [--version v1.1] [--json '[...]']

Global options:
  --url <baseUrl>     Override PartDesk URL (default: env PARTDESK_URL or ${DEFAULT_URL})
  --token <pd_...>    API Token for Bearer auth (default: env PARTDESK_TOKEN)
`);
}

async function main() {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const cmd = positionals[0];
  const baseUrl = typeof flags.url === 'string' ? flags.url : DEFAULT_URL;
  if (typeof flags.token === 'string' && flags.token.trim()) {
    AUTH_TOKEN = flags.token.trim();
  }

  if (!cmd || cmd === 'help' || flags.help) {
    printHelp();
    return;
  }

  if (cmd === 'catalog') {
    const qs = new URLSearchParams();
    if (flags.all) qs.set('inStock', 'false');
    if (typeof flags.category === 'string') qs.set('category', flags.category);
    if (typeof flags.pkg === 'string') qs.set('pkg', flags.pkg);
    const data = await apiFetch(baseUrl, `/api/v1/agent/catalog${qs.toString() ? `?${qs}` : ''}`);
    if (flags.json) {
      console.log(JSON.stringify(data, null, 2));
    } else {
      console.log(data.compactText);
    }
    return;
  }

  if (cmd === 'search') {
    const query = positionals.slice(1).join(' ').trim();
    const qs = new URLSearchParams();
    if (query) qs.set('q', query);
    if (flags.all) qs.set('inStock', 'false');
    if (typeof flags.category === 'string') qs.set('category', flags.category);
    if (typeof flags.pkg === 'string') qs.set('pkg', flags.pkg);
    if (typeof flags['min-qty'] === 'string') qs.set('minQty', flags['min-qty']);
    if (typeof flags.limit === 'string') qs.set('limit', flags.limit);

    const data = await apiFetch(baseUrl, `/api/v1/agent/search?${qs}`);
    if (flags.json) {
      console.log(JSON.stringify(data, null, 2));
      return;
    }
    if (data.equivHint) console.log(`等效换算: ${data.equivHint}`);
    console.log(`命中 ${data.total} 项（展示 ${data.items.length} 项）:`);
    for (const p of data.items) {
      const meta = [
        p.pkg || '-',
        p.value || p.category,
        `×${p.qty}`,
        p.lcscCode || '无立创号',
        p.location,
        p.hasPinout ? '含引脚表' : '',
        p.note ? `备注:${p.note}` : '',
      ]
        .filter(Boolean)
        .join(' | ');
      console.log(`- [${p.id}] ${p.name} (${meta})`);
    }
    return;
  }

  if (cmd === 'check') {
    const boards = typeof flags.boards === 'string' ? Math.max(1, parseInt(flags.boards, 10) || 1) : 1;
    let items;
    if (typeof flags.json === 'string') {
      const parsed = JSON.parse(flags.json);
      items = Array.isArray(parsed) ? parsed : parsed.items;
    } else if (typeof flags.file === 'string') {
      const raw = fs.readFileSync(flags.file, 'utf8');
      if (flags.file.toLowerCase().endsWith('.json')) {
        const parsed = JSON.parse(raw);
        items = Array.isArray(parsed) ? parsed : parsed.items;
      } else {
        items = parseSimpleCsvBom(raw);
      }
    } else {
      throw new Error('请通过 --json 或 --file 提供待校验器件列表');
    }

    const data = await apiFetch(baseUrl, '/api/v1/agent/check-bom', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ boards, items }),
    });

    if (flags.raw) {
      console.log(JSON.stringify(data, null, 2));
      return;
    }

    const s = data.summary;
    console.log(
      `BOM 库存预检 (${data.boards} 套，共 ${s.total} 项): 现货直用 ${s.inStock} | 库存不足 ${s.lowStock} | 可替代现货 ${s.substitute} | 需新购 ${s.missing}`
    );
    if (data.readyLcscCodes.length > 0) {
      console.log(`现货立创编号 (可直接给立创EDA): ${data.readyLcscCodes.join(', ')}`);
    }
    console.log('');
    for (const row of data.items) {
      const reqDesc = `${row.request.name}${row.request.pkg ? ` [${row.request.pkg}]` : ''} ×${row.request.needQty}`;
      if (row.status === 'in_stock') {
        console.log(
          `[现货] ${reqDesc} => ${row.part.name} (余 ${row.part.qty}, ${row.part.lcscCode || '无C号'}, id:${row.part.id})`
        );
      } else if (row.status === 'low_stock') {
        console.log(
          `[不足] ${reqDesc} => ${row.part.name} (余 ${row.part.qty}, 缺 ${row.shortfall}, ${row.part.lcscCode || '无C号'})`
        );
      } else if (row.status === 'substitute') {
        const cands = row.substitutes
          .map((c) => `${c.name}[${c.pkg}] 余${c.qty} ${c.lcscCode || ''} (${c.reason})`)
          .join(' ; ');
        console.log(`[替代] ${reqDesc} => ${cands}`);
      } else {
        console.log(`[无货] ${reqDesc}`);
      }
    }
    return;
  }

  if (cmd === 'part') {
    const id = positionals[1];
    if (!id) throw new Error('请提供器件 ID，例如: part prt_xxxx');
    const p = await apiFetch(baseUrl, `/api/v1/agent/part/${encodeURIComponent(id)}`);
    if (flags.json) {
      console.log(JSON.stringify(p, null, 2));
      return;
    }
    console.log(`${p.name} [${p.id}]`);
    console.log(`分类: ${p.category} | 参数: ${p.value || '-'} | 封装: ${p.pkg || '-'}`);
    console.log(`库存: ${p.qty} (预警 ${p.minQty}) | 位置: ${p.location} | 立创编号: ${p.lcscCode || '-'}`);
    if (p.datasheetUrl) console.log(`规格书: ${p.datasheetUrl}`);
    if (p.note) console.log(`备注: ${p.note}`);
    if (p.pinout && p.pinout.length > 0) {
      console.log('引脚定义:');
      for (const pin of p.pinout) {
        console.log(`  Pin ${pin.pin}: ${pin.name}${pin.desc ? ` — ${pin.desc}` : ''}`);
      }
    }
    return;
  }

  if (cmd === 'boms') {
    const qs = new URLSearchParams();
    if (flags.all) qs.set('archived', 'all');
    else if (flags.archived) qs.set('archived', 'true');
    const data = await apiFetch(baseUrl, `/api/v1/agent/boms${qs.toString() ? `?${qs}` : ''}`);
    if (flags.json) {
      console.log(JSON.stringify(data, null, 2));
      return;
    }
    console.log(`PartDesk BOM 项目（共 ${data.total} 个）:`);
    for (const b of data.items) {
      const arch = b.archived ? ' [已归档]' : '';
      console.log(
        `- [${b.id}] ${b.name} ${b.version}${arch} | ${b.boardQty}套 | 已出 ${b.issuedItemCount}/${b.itemCount} | 缺料 ${b.shortfallItemCount} 项 (就绪 ${b.kpis.ok} / 不足 ${b.kpis.low} / 库内无 ${b.kpis.missing})`
      );
    }
    return;
  }

  if (cmd === 'update-bom') {
    const projectId =
      (typeof flags.id === 'string' && flags.id.trim()) || (positionals[1] || '').trim();
    if (!projectId) {
      throw new Error('请通过 --id <projectId> 指定要改版更新的 BOM 项目 ID（可先运行 boms 查询）');
    }
    const file = typeof flags.file === 'string' ? flags.file : '';
    const version = typeof flags.version === 'string' ? flags.version.trim() : '';

    let res;
    if (file && /\.(csv|xlsx|xls|tsv)$/i.test(file)) {
      const fd = new FormData();
      if (version) fd.append('version', version);
      const buf = fs.readFileSync(file);
      fd.append('file', new Blob([buf]), path.basename(file));
      res = await apiFetch(baseUrl, `/api/v1/bom/projects/${encodeURIComponent(projectId)}/update-bom`, {
        method: 'POST',
        body: fd,
      });
    } else {
      let items;
      if (typeof flags.json === 'string') {
        const parsed = JSON.parse(flags.json);
        items = Array.isArray(parsed) ? parsed : parsed.items;
      } else if (file) {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        items = Array.isArray(parsed) ? parsed : parsed.items;
      } else {
        throw new Error('请通过 --file 或 --json 提供新版 BOM 数据');
      }

      const normalized = items.map((i) => ({
        bomName: i.bomName || i.name,
        bomValue: i.bomValue ?? i.value ?? '',
        bomPkg: i.bomPkg ?? i.pkg ?? '',
        designators: i.designators ?? '',
        perBoard: Math.max(1, parseInt(i.perBoard ?? i.qty ?? 1, 10) || 1),
        bomLcsc: i.bomLcsc ?? i.lcscCode ?? '',
        mfgPart: i.mfgPart ?? '',
      }));

      res = await apiFetch(baseUrl, `/api/v1/agent/boms/${encodeURIComponent(projectId)}/update-bom`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...(version ? { version } : {}),
          ...(file ? { filename: path.basename(file) } : {}),
          items: normalized,
        }),
      });
    }

    if (flags.raw) {
      console.log(JSON.stringify(res, null, 2));
      return;
    }

    const p = res.project;
    const d = res.diff;
    console.log(
      `✅ 已改版更新 BOM: ${p.name} → ${p.version} (${p.projectId || p.id})，共 ${p.itemCount} 项（就绪 ${p.kpis.ok} / 不足 ${p.kpis.low} / 库内无 ${p.kpis.missing}）`
    );
    console.log(
      `变更对比: +${d.added.length} 新增 | ~${d.changed.length} 用量变更 | -${d.removed.length} 删减 | ${d.unchangedCount} 未变`
    );
    for (const a of d.added) {
      console.log(`  + ${a.bomName} (${a.bomPkg || '-'}) ×${a.perBoard}${a.designators ? ` [${a.designators}]` : ''}`);
    }
    for (const c of d.changed) {
      console.log(`  ~ ${c.bomName} (${c.bomPkg || '-'}): ${c.oldPerBoard} → ${c.newPerBoard}`);
    }
    for (const r of d.removed) {
      console.log(
        `  - ${r.bomName} (${r.bomPkg || '-'}) ×${r.perBoard}${r.revertedQty > 0 ? `（已退回库存 +${r.revertedQty}）` : ''}`
      );
    }
    return;
  }

  if (cmd === 'push-bom') {
    const file = typeof flags.file === 'string' ? flags.file : '';
    const boards = typeof flags.boards === 'string' ? Math.max(1, parseInt(flags.boards, 10) || 1) : 1;
    const version = typeof flags.version === 'string' ? flags.version : 'v1.0';
    const note = typeof flags.note === 'string' ? flags.note : '';

    if (file && /\.(csv|xlsx|xls|tsv)$/i.test(file)) {
      const fd = new FormData();
      fd.append('boardQty', String(boards));
      const buf = fs.readFileSync(file);
      fd.append('file', new Blob([buf]), path.basename(file));
      const created = await apiFetch(baseUrl, '/api/v1/bom/import', {
        method: 'POST',
        body: fd,
      });
      if (typeof flags.name === 'string' || version !== 'v1.0' || note) {
        await apiFetch(baseUrl, `/api/v1/bom/projects/${created.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...(typeof flags.name === 'string' ? { name: flags.name } : {}),
            version,
            note,
          }),
        });
      }
      console.log(
        `✅ 已创建 PartDesk BOM 项目: ${flags.name || created.name} (${created.id})，共 ${created.itemCount} 项（就绪 ${created.kpis.ok} / 不足 ${created.kpis.low} / 未匹配 ${created.kpis.missing}）`
      );
      return;
    }

    let items;
    if (typeof flags.json === 'string') {
      const parsed = JSON.parse(flags.json);
      items = Array.isArray(parsed) ? parsed : parsed.items;
    } else if (file) {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      items = Array.isArray(parsed) ? parsed : parsed.items;
    } else {
      throw new Error('请通过 --file 或 --json 提供 BOM 数据');
    }

    const name =
      (typeof flags.name === 'string' && flags.name.trim()) ||
      (file ? path.basename(file, path.extname(file)) : 'AI_Schematic_BOM');

    const normalized = items.map((i) => ({
      bomName: i.bomName || i.name,
      bomValue: i.bomValue ?? i.value ?? '',
      bomPkg: i.bomPkg ?? i.pkg ?? '',
      designators: i.designators ?? '',
      perBoard: Math.max(1, parseInt(i.perBoard ?? i.qty ?? 1, 10) || 1),
      bomLcsc: i.bomLcsc ?? i.lcscCode ?? '',
      mfgPart: i.mfgPart ?? '',
    }));

    const res = await apiFetch(baseUrl, '/api/v1/agent/sync-bom', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, version, note, boardQty: boards, items: normalized }),
    });
    console.log(
      `✅ 已同步 BOM 至 PartDesk: ${res.name} ${res.version} (${res.projectId})，共 ${res.itemCount} 项（就绪 ${res.kpis.ok} / 不足 ${res.kpis.low} / 未匹配 ${res.kpis.missing}）`
    );
    return;
  }

  throw new Error(`未知命令: ${cmd}（运行 --help 查看用法）`);
}

main().catch((err) => {
  console.error(`PartDesk CLI 错误: ${err.message}`);
  process.exit(1);
});
