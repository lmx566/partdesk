import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { FastifyInstance } from 'fastify';

describe('PartDesk API Integration', () => {
  let tmpDir: string;
  let app: FastifyInstance;

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'partdesk-test-'));
    const built = await buildApp({ dataDir: tmpDir, logger: false });
    app = built.app;
  });

  afterEach(async () => {
    await app.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('supports parts CRUD, engineering equivalence search, and quick stock adjust', async () => {
    // Create PDD 0.1uF cap
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: {
        name: '0603 贴片电容 0.1uF 50V',
        category: '电容',
        valueRaw: '0.1uF',
        pkgRaw: '0603',
        qty: 100,
        minQty: 20,
        unitPrice: 0.02,
        channel: '拼多多',
      },
    });
    expect(createRes.statusCode).toBe(201);
    const cap = createRes.json();
    expect(cap.valueUnit).toBe('PF');
    expect(cap.valueNorm).toBe(100_000);
    expect(cap.pkgNorm).toBe('0603');
    expect(cap.containerName).toBe('1号快递盒');

    // Search using equivalent notation "100nF" and "104"
    const s1 = await app.inject({ method: 'GET', url: '/api/v1/parts?q=100nF' });
    expect(s1.json().items.length).toBe(1);
    expect(s1.json().items[0].id).toBe(cap.id);

    const s2 = await app.inject({ method: 'GET', url: '/api/v1/parts?q=104' });
    expect(s2.json().items.length).toBe(1);

    // Quick stock adjust -5
    const adj = await app.inject({
      method: 'PATCH',
      url: `/api/v1/parts/${cap.id}/stock`,
      payload: { delta: -5 },
    });
    expect(adj.statusCode).toBe(200);
    expect(adj.json().qty).toBe(95);
  });

  it('supports 3D grid container creation and migration from inbox', async () => {
    const pRes = await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: { name: '0603 10k 电阻', category: '电阻', valueRaw: '10kΩ', pkgRaw: '0603', qty: 50 },
    });
    const part = pRes.json();

    const cRes = await app.inject({
      method: 'POST',
      url: '/api/v1/containers',
      payload: { name: '3D打印盒 A', type: 'grid', rows: 3, cols: 4 },
    });
    expect(cRes.statusCode).toBe(201);
    const box = cRes.json();

    const mRes = await app.inject({
      method: 'POST',
      url: '/api/v1/containers/migrate',
      payload: { moves: [{ partId: part.id, containerId: box.id, slotCode: 'A1' }] },
    });
    expect(mRes.statusCode).toBe(200);

    const detail = await app.inject({ method: 'GET', url: `/api/v1/parts/${part.id}` });
    expect(detail.json().containerId).toBe(box.id);
    expect(detail.json().slotCode).toBe('A1');
  });

  it('runs EasyEDA BOM 4-level matching, memory persistence, atomic deduct, and revert', async () => {
    // Seed 3 local parts (PDD/Taobao without LCSC codes + 1 LCSC part)
    const capRes = await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: { name: '0603 贴片电容 0.1uF', category: '电容', valueRaw: '0.1uF', pkgRaw: '0603', qty: 50 },
    });
    const cap = capRes.json();

    const ledRes = await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: { name: '0805 暖白 LED', category: '二极管/LED', valueRaw: '暖白', pkgRaw: '0805', qty: 20 },
    });
    const led = ledRes.json();

    const mcuRes = await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: { name: 'ESP32-C3-WROOM-02', category: '模块', pkgRaw: 'Module', qty: 5, lcscCode: 'C2934560' },
    });
    const mcu = mcuRes.json();

    const easyEdaCsv = [
      'Name,Designator,Footprint,Quantity,Supplier Part',
      'ESP32-C3-WROOM-02-N4,U1,WIFI-SMD_ESP32,1,C2934560',
      '100nF,"C1,C2,C3,C4",C0603,4,C14663',
      'LED-0603-WarmWhite,"LED1,LED2",LED0603,2,',
      'SHT40-AD1B,U3,DFN-4,1,C2919944',
    ].join('\n');

    const impRes = await app.inject({
      method: 'POST',
      url: '/api/v1/bom/import',
      payload: { filename: 'nightlight_v1.csv', csvText: easyEdaCsv, boardQty: 2 },
    });
    expect(impRes.statusCode).toBe(201);
    const bom = impRes.json();
    expect(bom.items.length).toBe(4);

    // U1 matched by LCSC exact
    const u1 = bom.items.find((i: any) => i.designators === 'U1');
    expect(u1.matchType).toBe('exact');
    expect(u1.matchedPartId).toBe(mcu.id);
    expect(u1.needQty).toBe(2);

    // C1..C4 matched by smart value+pkg (100nF -> 0.1uF, C0603 -> 0603)
    const c1 = bom.items.find((i: any) => i.bomName === '100nF');
    expect(c1.matchType).toBe('smart');
    expect(c1.matchedPartId).toBe(cap.id);
    expect(c1.needQty).toBe(8);

    // LED1..LED2 suggested as fuzzy candidate (0805 warm white LED)
    const ledItem = bom.items.find((i: any) => i.bomName === 'LED-0603-WarmWhite');
    expect(ledItem.matchType).toBe('candidate');
    expect(ledItem.candidates.some((c: any) => c.partId === led.id)).toBe(true);

    // Confirm LED substitute and remember mapping
    const bindRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/bom/projects/${bom.id}/items/${ledItem.id}`,
      payload: { matchedPartId: led.id, remember: true, matchNote: '0805替代' },
    });
    expect(bindRes.statusCode).toBe(200);

    // Re-import the same BOM -> LED must now hit L1 memory automatically!
    const impRes2 = await app.inject({
      method: 'POST',
      url: '/api/v1/bom/import',
      payload: { filename: 'nightlight_v2.csv', csvText: easyEdaCsv, boardQty: 1 },
    });
    const ledItem2 = impRes2.json().items.find((i: any) => i.bomName === 'LED-0603-WarmWhite');
    expect(ledItem2.matchType).toBe('memory');
    expect(ledItem2.matchedPartId).toBe(led.id);

    // Deduct stock on first BOM (boardQty=2 -> cap -8, mcu -2, led -4)
    const dedRes = await app.inject({
      method: 'POST',
      url: `/api/v1/bom/projects/${bom.id}/deduct`,
    });
    expect(dedRes.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: `/api/v1/parts/${cap.id}` })).json().qty).toBe(42);
    expect((await app.inject({ method: 'GET', url: `/api/v1/parts/${mcu.id}` })).json().qty).toBe(3);
    expect((await app.inject({ method: 'GET', url: `/api/v1/parts/${led.id}` })).json().qty).toBe(16);

    // Revert deduction -> stock restored exactly
    const revRes = await app.inject({
      method: 'POST',
      url: `/api/v1/bom/projects/${bom.id}/revert`,
    });
    expect(revRes.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: `/api/v1/parts/${cap.id}` })).json().qty).toBe(50);
    expect((await app.inject({ method: 'GET', url: `/api/v1/parts/${mcu.id}` })).json().qty).toBe(5);
    expect((await app.inject({ method: 'GET', url: `/api/v1/parts/${led.id}` })).json().qty).toBe(20);
  });

  it('persists app settings and keeps datasheetUrl separate from note', async () => {
    const s0 = await app.inject({ method: 'GET', url: '/api/v1/settings' });
    expect(s0.statusCode).toBe(200);
    expect(s0.json().settings.autoDownloadImage).toBe(true);
    expect(s0.json().settings.autoDownloadDatasheet).toBe(false);

    const patch = await app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      payload: { autoDownloadDatasheet: true, defaultMinQty: 12, scanOnDuplicateLcsc: 'stack' },
    });
    expect(patch.statusCode).toBe(200);
    expect(patch.json().settings.autoDownloadDatasheet).toBe(true);
    expect(patch.json().settings.defaultMinQty).toBe(12);
    expect(patch.json().settings.scanOnDuplicateLcsc).toBe('stack');

    const pRes = await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: {
        name: 'AMS1117-3.3',
        category: '芯片 IC',
        datasheetUrl: 'https://atta.szlcsc.com/upload/public/pdf/source/test.pdf',
      },
    });
    expect(pRes.statusCode).toBe(201);
    const created = pRes.json();
    expect(created.minQty).toBe(12);
    expect(created.datasheetUrl).toBe('https://atta.szlcsc.com/upload/public/pdf/source/test.pdf');
    expect(created.note).toBe('');
  });

  it('supports multi-BOM per-item issue progress, adding sets, and cross-project merged shortfall conflict detection', async () => {
    // 12 pcs of 10uF 0603 cap in stock
    const capRes = await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: { name: '0603 10uF 电容', category: '电容', valueRaw: '10uF', pkgRaw: '0603', qty: 12, unitPrice: 0.1 },
    });
    const cap = capRes.json();

    const csvA = ['Name,Designator,Footprint,Quantity,Supplier Part', '10uF,"C1,C2,C3,C4",C0603,4,C19702'].join('\n');
    const csvB = ['Name,Designator,Footprint,Quantity,Supplier Part', '10uF,"C1,C2,C3,C4",C0603,4,C19702'].join('\n');

    // Project A (2 sets -> needs 8) and Project B (2 sets -> needs 8). Individually <= 12, combined = 16 > 12!
    const projA = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/bom/import',
        payload: { filename: 'boardA_v1.0.csv', csvText: csvA, boardQty: 2 },
      })
    ).json();
    const projB = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/bom/import',
        payload: { filename: 'boardB_v1.0.csv', csvText: csvB, boardQty: 2 },
      })
    ).json();

    expect(projA.unitCost).toBeCloseTo(0.4, 2);

    // Merged shortfall must detect conflict = true and shortfall = 4
    const mergedRes = await app.inject({
      method: 'POST',
      url: '/api/v1/bom/merge-shortfall',
      payload: { projectIds: [projA.id, projB.id] },
    });
    expect(mergedRes.statusCode).toBe(200);
    const merged = mergedRes.json();
    expect(merged.conflictCount).toBe(1);
    expect(merged.items[0].totalNeed).toBe(16);
    expect(merged.items[0].stockQty).toBe(12);
    expect(merged.items[0].shortfall).toBe(4);
    expect(merged.items[0].conflict).toBe(true);

    // Per-item issue on Project A (8 pcs) -> Project A becomes completed, stock becomes 4
    const itemA = projA.items[0];
    const issRes = await app.inject({
      method: 'POST',
      url: `/api/v1/bom/projects/${projA.id}/items/${itemA.id}/issue`,
      payload: {},
    });
    expect(issRes.statusCode).toBe(200);
    expect(issRes.json().project.status).toBe('completed');
    expect(issRes.json().project.items[0].issuedQty).toBe(8);
    expect((await app.inject({ method: 'GET', url: `/api/v1/parts/${cap.id}` })).json().qty).toBe(4);

    // Add 1 more set to Project A (2 -> 3 sets): status reverts to building, remaining = 4!
    const addSetRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/bom/projects/${projA.id}`,
      payload: { boardQty: 3 },
    });
    expect(addSetRes.json().status).toBe('building');
    expect(addSetRes.json().items[0].issuedQty).toBe(8);
    expect(addSetRes.json().items[0].remainingQty).toBe(4);

    // Revert single item on Project A -> stock restored to 12, status back to preparing
    const revItemRes = await app.inject({
      method: 'POST',
      url: `/api/v1/bom/projects/${projA.id}/items/${itemA.id}/revert`,
      payload: {},
    });
    expect(revItemRes.statusCode).toBe(200);
    expect(revItemRes.json().project.status).toBe('preparing');
    expect((await app.inject({ method: 'GET', url: `/api/v1/parts/${cap.id}` })).json().qty).toBe(12);
  });

  it('never recommends wrong resistance value (100Ω must not match 10kΩ 100mW)', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: {
        name: '0603 厚膜电阻 10kΩ ±1% 100mW',
        category: '电阻',
        valueRaw: '10kΩ',
        pkgRaw: '0603',
        qty: 100,
      },
    });
    const csv = ['Name,Designator,Footprint,Quantity', '100Ω,"R1,R2",R0603,2'].join('\n');
    const bom = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/bom/import',
        payload: { filename: 'res_check.csv', csvText: csv, boardQty: 1 },
      })
    ).json();
    expect(bom.items[0].matchType).toBe('missing');
    expect(bom.items[0].candidates.length).toBe(0);
  });

  it('supports BOM revision diff update preserving issuedQty, batch part actions, and mapping management', async () => {
    const r10k = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/parts',
        payload: { name: '0603 10k 电阻', category: '电阻', valueRaw: '10kΩ', pkgRaw: '0603', qty: 50 },
      })
    ).json();
    const c100n = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/parts',
        payload: { name: '0603 100nF 电容', category: '电容', valueRaw: '100nF', pkgRaw: '0603', qty: 50 },
      })
    ).json();

    // Batch restock flag
    const batchRes = await app.inject({
      method: 'POST',
      url: '/api/v1/parts/batch-action',
      payload: { ids: [r10k.id, c100n.id], action: 'restock' },
    });
    expect(batchRes.statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/v1/restock' })).json().total).toBe(2);

    // Import v1.0 BOM and issue r10k
    const csvV1 = [
      'Name,Designator,Footprint,Quantity',
      '10kΩ,"R1,R2",R0603,2',
      '100nF,"C1,C2",C0603,2',
    ].join('\n');
    const p1 = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/bom/import',
        payload: { filename: 'lamp_v1.0.csv', csvText: csvV1, boardQty: 1 },
      })
    ).json();

    const rItem = p1.items.find((i: any) => i.bomName === '10kΩ');
    await app.inject({
      method: 'POST',
      url: `/api/v1/bom/projects/${p1.id}/items/${rItem.id}/issue`,
      payload: {},
    });

    // Update to v1.1: 10kΩ changes qty 2->4, 100nF removed, 4.7kΩ added
    const csvV2 = [
      'Name,Designator,Footprint,Quantity',
      '10kΩ,"R1,R2,R3,R4",R0603,4',
      '4.7kΩ,"R5",R0603,1',
    ].join('\n');
    const updRes = await app.inject({
      method: 'POST',
      url: `/api/v1/bom/projects/${p1.id}/update-bom`,
      payload: { filename: 'lamp_v1.1.csv', csvText: csvV2 },
    });
    expect(updRes.statusCode).toBe(200);
    const { diff, project } = updRes.json();
    expect(project.version).toBe('v1.1');
    expect(diff.added.length).toBe(1);
    expect(diff.removed.length).toBe(1);
    expect(diff.changed.length).toBe(1);
    // Preserved issuedQty = 2 for 10kΩ, so remaining = 2!
    const updated10k = project.items.find((i: any) => i.bomName === '10kΩ');
    expect(updated10k.issuedQty).toBe(2);
    expect(updated10k.remainingQty).toBe(2);
  });

  it('masks AI API key in settings and guards AI endpoints when disabled', async () => {
    const disabledRes = await app.inject({
      method: 'POST',
      url: '/api/v1/ai/query-stock',
      payload: { question: '有 3.3V LDO 吗' },
    });
    expect(disabledRes.statusCode).toBe(400);

    const saveRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      payload: {
        aiEnabled: true,
        aiBaseUrl: 'https://api.example.com/v1',
        aiModel: 'qwen-vl-max',
        aiApiKey: 'sk-1234567890abcdef',
      },
    });
    expect(saveRes.statusCode).toBe(200);
    const s = saveRes.json().settings;
    expect(s.aiEnabled).toBe(true);
    expect(s.aiHasApiKey).toBe(true);
    expect(s.aiApiKeyMasked).toBe('sk-1****cdef');
    expect((s as any).aiApiKey).toBeUndefined();
  });

  it('persists RTSP camera settings and rejects invalid RTSP URLs', async () => {
    const badRes = await app.inject({
      method: 'POST',
      url: '/api/v1/rtsp/test',
      payload: { url: 'http://not-rtsp.local/video' },
    });
    expect(badRes.statusCode).toBe(400);

    const disabledStream = await app.inject({
      method: 'GET',
      url: '/api/v1/rtsp/stream',
    });
    expect(disabledStream.statusCode).toBe(400);

    const saveRes = await app.inject({
      method: 'PATCH',
      url: '/api/v1/settings',
      payload: {
        rtspEnabled: true,
        rtspUrl: 'rtsp://admin:pass@192.168.124.200:554/stream1',
      },
    });
    expect(saveRes.statusCode).toBe(200);
    const s = saveRes.json().settings;
    expect(s.rtspEnabled).toBe(true);
    expect(s.rtspUrl).toBe('rtsp://admin:****@192.168.124.200:554/stream1');
  });

  it('supports editing containers, switching type/inbox, and reordering', async () => {
    const boxA = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/containers',
        payload: { name: 'A盒', type: 'grid', rows: 2, cols: 2 },
      })
    ).json();
    const boxB = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/containers',
        payload: { name: 'B袋', type: 'free' },
      })
    ).json();

    // Put a part into A1 of boxA
    const part = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/parts',
        payload: { name: 'TEST_IC', containerId: boxA.id, slotCode: 'A1', qty: 5 },
      })
    ).json();
    expect(part.slotCode).toBe('A1');

    // Convert boxA to free & set as inbox -> clears slotCode and makes boxA sole inbox
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/containers/${boxA.id}`,
      payload: { name: '改名大盒', type: 'free', isInbox: true },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().name).toBe('改名大盒');
    expect(patchRes.json().isInbox).toBe(true);

    const refreshedPart = (await app.inject({ method: 'GET', url: `/api/v1/parts/${part.id}` })).json();
    expect(refreshedPart.slotCode).toBe('');

    // Reorder containers so boxB is first
    const reorderRes = await app.inject({
      method: 'POST',
      url: '/api/v1/containers/reorder',
      payload: { ids: [boxB.id, boxA.id, 'ctn_inbox'] },
    });
    expect(reorderRes.statusCode).toBe(200);

    const list = (await app.inject({ method: 'GET', url: '/api/v1/containers' })).json().items;
    expect(list[0].id).toBe(boxB.id);
    expect(list.filter((c: any) => c.isInbox).length).toBe(1);
    expect(list.find((c: any) => c.id === boxA.id).isInbox).toBe(true);
  });

  it('prevents pure-Chinese empty model match, pin-count mismatch, and matches milliohm & SMD electrolytic caps', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: { name: '贴片电解电容', category: '电容', valueRaw: '100uF', pkgRaw: 'SMD-5*5.4MM', qty: 6 },
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: { name: 'RLP25FEER050 合金电阻', category: '电阻', valueRaw: '0.05Ω', pkgRaw: '2512', qty: 9 },
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: { name: 'XH2.54连接器胶壳插头', category: '接插件', valueRaw: '2P', pkgRaw: 'XH2.54', qty: 25 },
    });

    const csv = [
      'Name,Designator,Footprint,Quantity',
      'CH340C,U2,SOP-16_L10.0-W3.9-P1.27,1',
      '12.4k 0603 1%,R1,R0603,1',
      '50mΩ,R2,R2512,1',
      '100uF,C1,CAP-SMD_BD5.0-L5.3-W5.3-FD,1',
      'WAFER-XH2.54-12PWT-W1-P,J1,CONN-SMD_12P-P2.50,1',
      'MB10S 整流桥,D1,MBF_L4.8-W3.9-P2.50-LS6.7-TL,1',
    ].join('\n');

    const bom = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/bom/import',
        payload: { filename: 'regression.csv', csvText: csv, boardQty: 1 },
      })
    ).json();

    const byName = (n: string) => bom.items.find((i: any) => i.bomName === n);
    // CH340C & 12.4k must NOT falsely match 贴片电解电容
    expect(byName('CH340C').matchType).toBe('missing');
    expect(byName('12.4k 0603 1%').matchType).toBe('missing');
    // 50mΩ 2512 MUST smart-match 0.05Ω RLP25FEER050
    expect(byName('50mΩ').matchType).toBe('smart');
    expect(byName('50mΩ').matchedPart.name).toContain('RLP25FEER050');
    // 100uF CAP-SMD_BD5.0 MUST smart-match 100uF SMD-5*5.4MM
    expect(byName('100uF').matchType).toBe('smart');
    expect(byName('100uF').matchedPart.name).toBe('贴片电解电容');
    // 12P connector MUST NOT match 2P XH2.54 housing
    expect(byName('WAFER-XH2.54-12PWT-W1-P').matchType).toBe('missing');
    // MB10S bridge rectifier MUST NOT recommend alloy resistor
    expect(byName('MB10S 整流桥').matchType).toBe('missing');
  });

  it('exposes agent selection APIs (/api/v1/agent/*) and Streamable HTTP MCP (/mcp)', async () => {
    const p1 = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/parts',
        payload: {
          name: 'AMS1117-3.3',
          category: '芯片 IC',
          valueRaw: '3.3V',
          pkgRaw: 'SOT-89',
          qty: 10,
          lcscCode: 'C20628883',
          note: '输出端需接 10uF 电容',
          pinout: [
            { pin: '1', name: 'GND', desc: '接地' },
            { pin: '2', name: 'VOUT', desc: '3.3V 输出' },
            { pin: '3', name: 'VIN', desc: '输入 5V' },
          ],
        },
      })
    ).json();
    await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: {
        name: '1206 22uF ±20% 25V',
        category: '电容',
        valueRaw: '22uF',
        pkgRaw: '1206',
        qty: 8,
        lcscCode: 'C7432786',
      },
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: {
        name: '缺货测试芯片',
        category: '芯片 IC',
        qty: 0,
      },
    });

    // 1. Catalog excludes qty=0 by default
    const catRes = await app.inject({ method: 'GET', url: '/api/v1/agent/catalog' });
    expect(catRes.statusCode).toBe(200);
    const cat = catRes.json();
    expect(cat.total).toBe(2);
    expect(cat.compactText).toContain('AMS1117-3.3');
    expect(cat.compactText).toContain('C20628883');
    expect(cat.compactText).not.toContain('缺货测试芯片');

    // 2. Search with engineering equivalence
    const searchRes = await app.inject({
      method: 'GET',
      url: '/api/v1/agent/search?q=22uF&pkg=1206',
    });
    expect(searchRes.statusCode).toBe(200);
    expect(searchRes.json().items.length).toBe(1);
    expect(searchRes.json().items[0].lcscCode).toBe('C7432786');

    // 3. Batch check-bom (in_stock + substitute + missing)
    const checkRes = await app.inject({
      method: 'POST',
      url: '/api/v1/agent/check-bom',
      payload: {
        boards: 1,
        items: [
          { name: 'AMS1117-3.3', pkg: 'SOT-89', qty: 1 },
          { name: '22uF', pkg: '0805', qty: 2 },
          { name: 'W5500', pkg: 'LQFP-48', qty: 1 },
        ],
      },
    });
    expect(checkRes.statusCode).toBe(200);
    const chk = checkRes.json();
    expect(chk.summary).toEqual({ total: 3, inStock: 1, lowStock: 0, substitute: 1, missing: 1 });
    expect(chk.readyLcscCodes).toContain('C20628883');
    expect(chk.items[1].status).toBe('substitute');
    expect(chk.items[1].substitutes[0].pkg).toBe('1206');

    // 4. Part detail includes pinout & note
    const detRes = await app.inject({ method: 'GET', url: `/api/v1/agent/part/${p1.id}` });
    expect(detRes.statusCode).toBe(200);
    expect(detRes.json().pinout.length).toBe(3);
    expect(detRes.json().note).toContain('10uF');

    // 5. Sync BOM project without deducting stock
    const syncRes = await app.inject({
      method: 'POST',
      url: '/api/v1/agent/sync-bom',
      payload: {
        name: 'AI_PowerBoard',
        version: 'v1.0',
        boardQty: 2,
        items: [{ bomName: 'AMS1117-3.3', bomPkg: 'SOT-89', designators: 'U1', perBoard: 1 }],
      },
    });
    expect(syncRes.statusCode).toBe(201);
    expect(syncRes.json().kpis.ok).toBe(1);
    // Stock must remain untouched (10)
    expect((await app.inject({ method: 'GET', url: `/api/v1/parts/${p1.id}` })).json().qty).toBe(10);

    // 6. Streamable HTTP MCP protocol (/mcp)
    const initRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } },
    });
    expect(initRes.statusCode).toBe(200);
    expect(initRes.json().result.serverInfo.name).toBe('partdesk');

    const listRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    });
    expect(listRes.statusCode).toBe(200);
    expect(listRes.json().result.tools.map((t: any) => t.name)).toContain('partdesk_check_bom');

    const callRes = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'partdesk_catalog', arguments: { inStock: true } },
      },
    });
    expect(callRes.statusCode).toBe(200);
    expect(callRes.json().result.content[0].text).toContain('AMS1117-3.3');

    // 7. Agent BOM listing & revision update (REST + MCP)
    const syncedId = syncRes.json().projectId;
    const bomsRes = await app.inject({ method: 'GET', url: '/api/v1/agent/boms' });
    expect(bomsRes.statusCode).toBe(200);
    expect(bomsRes.json().items.some((b: any) => b.id === syncedId)).toBe(true);

    // Issue the AMS1117-3.3 item once before revision update to verify preservation
    const projBefore = (await app.inject({ method: 'GET', url: `/api/v1/bom/projects/${syncedId}` })).json();
    const amsItem = projBefore.items[0];
    await app.inject({
      method: 'POST',
      url: `/api/v1/bom/projects/${syncedId}/items/${amsItem.id}/issue`,
      payload: { qty: 1 },
    });

    const revRes = await app.inject({
      method: 'POST',
      url: `/api/v1/agent/boms/${syncedId}/update-bom`,
      payload: {
        items: [
          { bomName: 'AMS1117-3.3', bomPkg: 'SOT-89', designators: 'U1,U2', perBoard: 2 },
          { bomName: 'W5500', bomPkg: 'LQFP-48', designators: 'U3', perBoard: 1 },
        ],
      },
    });
    expect(revRes.statusCode).toBe(200);
    expect(revRes.json().project.version).toBe('v1.1');
    expect(revRes.json().diff.added.length).toBe(1);
    expect(revRes.json().diff.changed.length).toBe(1);

    // MCP partdesk_list_boms + partdesk_update_bom
    expect(listRes.json().result.tools.map((t: any) => t.name)).toContain('partdesk_list_boms');
    expect(listRes.json().result.tools.map((t: any) => t.name)).toContain('partdesk_update_bom');

    const mcpListBoms = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: {
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'partdesk_list_boms', arguments: {} },
      },
    });
    expect(mcpListBoms.statusCode).toBe(200);
    expect(mcpListBoms.json().result.structuredContent.items[0].version).toBe('v1.1');

    // Remove AMS1117-3.3 via MCP update-bom -> auto-reverts the 1 issued unit back to 10
    const mcpUpdateBom = await app.inject({
      method: 'POST',
      url: '/mcp',
      payload: {
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: {
          name: 'partdesk_update_bom',
          arguments: {
            projectId: syncedId,
            version: 'v2.0',
            items: [{ bomName: 'W5500', bomPkg: 'LQFP-48', designators: 'U3', perBoard: 1 }],
          },
        },
      },
    });
    expect(mcpUpdateBom.statusCode).toBe(200);
    expect(mcpUpdateBom.json().result.structuredContent.project.version).toBe('v2.0');
    expect(mcpUpdateBom.json().result.structuredContent.diff.removed[0].revertedQty).toBe(1);
    expect((await app.inject({ method: 'GET', url: `/api/v1/parts/${p1.id}` })).json().qty).toBe(10);
  });

  it('filters and merges shortfall CSV exports by scope (all / missing / low) and merge flag', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: { name: '0603 电阻 10kΩ', category: '电阻', valueRaw: '10kΩ', pkgRaw: '0603', qty: 1 },
    });

    const csv = [
      'Name,Designator,Footprint,Quantity,LCSC Part',
      '10kΩ,"R1,R2,R3",R0603,3,',
      '10uF,"C1,C2",C0603,2,C15849',
      '10uF,"C3",C0603,1,C15849',
      'W5500,"U1",LQFP-48,1,C32843',
    ].join('\n');

    const bom = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/bom/import',
        payload: { filename: 'shortfall_scope.csv', csvText: csv, boardQty: 1 },
      })
    ).json();

    // Default (scope=all, merge=1): 10kΩ (low, need 3, stock 1, shortfall 2), 10uF merged (missing, qty 3), W5500 (missing, qty 1)
    const allMerged = (
      await app.inject({ method: 'GET', url: `/api/v1/bom/projects/${bom.id}/shortfall.csv?scope=all&merge=1` })
    ).body
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\n');
    expect(allMerged.length).toBe(4); // header + 3 rows
    expect(allMerged.some((l) => l.includes('C1,C2,C3') && l.includes(',3,0,3,C15849,库内无'))).toBe(true);

    // scope=missing, merge=1: excludes 10kΩ (low stock), keeps 10uF merged + W5500
    const missingOnly = (
      await app.inject({ method: 'GET', url: `/api/v1/bom/projects/${bom.id}/shortfall.csv?scope=missing&merge=1` })
    ).body
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\n');
    expect(missingOnly.length).toBe(3);
    expect(missingOnly.join('\n')).not.toContain('10k');
    expect(missingOnly.join('\n')).toContain('W5500');

    // scope=missing, merge=0: keeps the two 10uF rows unmerged + W5500
    const missingUnmerged = (
      await app.inject({ method: 'GET', url: `/api/v1/bom/projects/${bom.id}/shortfall.csv?scope=missing&merge=0` })
    ).body
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\n');
    expect(missingUnmerged.length).toBe(4);

    // scope=low, merge=1: only 10kΩ
    const lowOnly = (
      await app.inject({ method: 'GET', url: `/api/v1/bom/projects/${bom.id}/lcsc-shortfall.csv?scope=low&merge=1` })
    ).body
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\n');
    expect(lowOnly.length).toBe(2);
    expect(lowOnly[1]).toContain('10kΩ');

    // Mark both merged 10uF rows as inCart, verify excludeCart=1 skips 10uF in CSV
    const tenUfIds = bom.items.filter((i: any) => i.bomName === '10uF').map((i: any) => i.id);
    const cartRes = await app.inject({
      method: 'POST',
      url: `/api/v1/bom/projects/${bom.id}/items/cart`,
      payload: { itemIds: tenUfIds, inCart: true },
    });
    expect(cartRes.statusCode).toBe(200);
    expect(
      cartRes.json().items.filter((i: any) => i.bomName === '10uF').every((i: any) => i.inCart)
    ).toBe(true);

    const pendingCsv = (
      await app.inject({
        method: 'GET',
        url: `/api/v1/bom/projects/${bom.id}/shortfall.csv?scope=missing&merge=1&excludeCart=1`,
      })
    ).body
      .replace(/^\uFEFF/, '')
      .trim()
      .split('\n');
    expect(pendingCsv.length).toBe(2); // header + W5500 only (10uF excluded)
    expect(pendingCsv[1]).toContain('W5500');

    // Clear all cart flags on project
    const clearRes = await app.inject({
      method: 'POST',
      url: `/api/v1/bom/projects/${bom.id}/items/cart`,
      payload: { clearAll: true },
    });
    expect(clearRes.statusCode).toBe(200);
    expect(clearRes.json().items.some((i: any) => i.inCart)).toBe(false);

    // Restock cart toggle & auto-clear on arrive
    const restockList = (await app.inject({ method: 'GET', url: '/api/v1/restock' })).json().items;
    const lowPart = restockList[0];
    const rcRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/restock/${lowPart.id}/cart`,
      payload: { inCart: true },
    });
    expect(rcRes.statusCode).toBe(200);
    expect(rcRes.json().inCart).toBe(true);
    await app.inject({
      method: 'POST',
      url: `/api/v1/restock/${lowPart.id}/arrive`,
      payload: { addQty: 20 },
    });
    const partAfterArrive = (await app.inject({ method: 'GET', url: `/api/v1/parts/${lowPart.id}` })).json();
    expect(partAfterArrive.inCart).toBe(false);
  });

  it('parses CPL coordinates, Gerber ZIP, and persists 3D soldering progress per BOM project', async () => {
    const bomCsv = [
      'Name,Designator,Footprint,Quantity',
      '10kΩ,"R1,R2",R0603,2',
      'AMS1117-3.3,"U1",SOT-89,1',
    ].join('\n');

    const bom = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/bom/import',
        payload: { filename: 'solder3d_test.csv', csvText: bomCsv, boardQty: 1 },
      })
    ).json();

    // 1. Upload CPL via JSON CSV text (mix of mm, mil, Top, Bottom)
    const cplCsv = [
      'Designator,Comment,Footprint,Mid X,Mid Y,Layer,Rotation',
      'R1,10kΩ,R0603,10.5mm,20.0mm,Top,90',
      'R2,10kΩ,R0603,1000mil,1000mil,Bottom,180',
      'U1,AMS1117-3.3,SOT-89,30.0mm,15.0mm,T,0',
    ].join('\n');

    const cplRes = await app.inject({
      method: 'POST',
      url: `/api/v1/bom/projects/${bom.id}/pcb/cpl`,
      payload: { filename: 'PickAndPlace.csv', csvText: cplCsv },
    });
    expect(cplRes.statusCode).toBe(200);
    expect(cplRes.json().count).toBe(3);
    const r2 = cplRes.json().asset.placements.find((p: any) => p.designator === 'R2');
    expect(r2.layer).toBe('bottom');
    expect(r2.x).toBeCloseTo(25.4, 1);

    // 2. Upload Gerber ZIP via multipart and verify SVG generation & board bounds
    const zip = new JSZip();
    zip.file(
      'Gerber_BoardOutlineLayer.GKO',
      '%FSLAX36Y36*%\n%MOMM*%\n%ADD10C,0.1*%\nD10*\nX0Y0D02*\nX60000000Y0D01*\nX60000000Y40000000D01*\nX0Y40000000D01*\nX0Y0D01*\nM02*\n'
    );
    zip.file(
      'Gerber_TopLayer.GTL',
      '%FSLAX36Y36*%\n%MOMM*%\n%ADD10C,2.0*%\nD10*\nX10500000Y20000000D03*\nM02*\n'
    );
    const zipBuf = await zip.generateAsync({ type: 'nodebuffer' });
    const boundary = '----PartDeskGerberTest';
    const body = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="gerber.zip"\r\nContent-Type: application/zip\r\n\r\n`
      ),
      zipBuf,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const gerberRes = await app.inject({
      method: 'POST',
      url: `/api/v1/bom/projects/${bom.id}/pcb/gerber`,
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: body,
    });
    expect(gerberRes.statusCode).toBe(200);
    expect(gerberRes.json().asset.boardWidth).toBeCloseTo(60, 1);
    expect(gerberRes.json().asset.boardHeight).toBeCloseTo(40, 1);
    expect(gerberRes.json().asset.topSvgUrl).toContain('/uploads/pcb/');

    // 3. Toggle soldered designators & solder mask color
    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/bom/projects/${bom.id}/pcb`,
      payload: { solderMask: 'black', toggleDesignators: ['R1', 'R2'], soldered: true },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().asset.solderMask).toBe('black');
    expect(patchRes.json().asset.solderedDesignators).toEqual(['R1', 'R2']);

    // 3b. Resolve scanned designator & remote solder command
    const scanRes = await app.inject({
      method: 'POST',
      url: `/api/v1/bom/projects/${bom.id}/pcb/resolve-scan`,
      payload: { raw: 'U1', broadcast: true },
    });
    expect(scanRes.statusCode).toBe(200);
    expect(scanRes.json().matched).toBe(true);
    expect(scanRes.json().bomName).toBe('AMS1117-3.3');

    const remoteRes = await app.inject({
      method: 'POST',
      url: `/api/v1/bom/projects/${bom.id}/pcb/remote`,
      payload: { action: 'solder', designators: ['U1'], soldered: true },
    });
    expect(remoteRes.statusCode).toBe(200);
    expect(remoteRes.json().asset.solderedDesignators).toContain('U1');

    // 3c. Multi-file auto-detect upload (Gerber ZIP + CPL CSV together)
    const autoBoundary = '----PartDeskAutoUpload';
    const autoBody = Buffer.concat([
      Buffer.from(
        `--${autoBoundary}\r\nContent-Disposition: form-data; name="files"; filename="gerber_auto.zip"\r\nContent-Type: application/zip\r\n\r\n`
      ),
      zipBuf,
      Buffer.from(
        `\r\n--${autoBoundary}\r\nContent-Disposition: form-data; name="files"; filename="cpl_auto.csv"\r\nContent-Type: text/csv\r\n\r\n${cplCsv}\r\n--${autoBoundary}--\r\n`
      ),
    ]);
    const autoRes = await app.inject({
      method: 'POST',
      url: `/api/v1/bom/projects/${bom.id}/pcb/upload-auto`,
      headers: { 'content-type': `multipart/form-data; boundary=${autoBoundary}` },
      payload: autoBody,
    });
    expect(autoRes.statusCode).toBe(200);
    expect(autoRes.json().summary.gerberLayers).toBe(2);
    expect(autoRes.json().summary.cplCount).toBe(3);

    // 4. Delete PCB assets cleanly
    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/bom/projects/${bom.id}/pcb`,
    });
    expect(delRes.statusCode).toBe(200);
    const afterDel = (await app.inject({ method: 'GET', url: `/api/v1/bom/projects/${bom.id}/pcb` })).json();
    expect(afterDel.asset).toBeNull();
  });

  it('supports optional server-side pagination on GET /api/v1/parts while keeping default full-list compatibility', async () => {
    for (let i = 1; i <= 5; i++) {
      await app.inject({
        method: 'POST',
        url: '/api/v1/parts',
        payload: { name: `PAG_PART_${i}`, category: '电阻', valueRaw: `${i}kΩ`, pkgRaw: '0603', qty: i * 10 },
      });
    }

    // Without page param -> returns all 5 items (backwards compatible)
    const allRes = await app.inject({ method: 'GET', url: '/api/v1/parts' });
    expect(allRes.statusCode).toBe(200);
    expect(allRes.json().total).toBe(5);
    expect(allRes.json().items.length).toBe(5);
    expect(allRes.json().page).toBe(1);
    expect(allRes.json().totalPages).toBe(1);

    // page=1&pageSize=2 -> first 2 items
    const p1Res = await app.inject({ method: 'GET', url: '/api/v1/parts?page=1&pageSize=2' });
    expect(p1Res.statusCode).toBe(200);
    const p1 = p1Res.json();
    expect(p1.total).toBe(5);
    expect(p1.page).toBe(1);
    expect(p1.pageSize).toBe(2);
    expect(p1.totalPages).toBe(3);
    expect(p1.items.length).toBe(2);

    // page=2&pageSize=2 -> next 2 non-overlapping items
    const p2 = (await app.inject({ method: 'GET', url: '/api/v1/parts?page=2&pageSize=2' })).json();
    expect(p2.page).toBe(2);
    expect(p2.items.length).toBe(2);
    const ids1 = new Set(p1.items.map((x: any) => x.id));
    expect(p2.items.every((x: any) => !ids1.has(x.id))).toBe(true);

    // page=99&pageSize=2 -> clamps to last page (page 3, 1 item)
    const pLast = (await app.inject({ method: 'GET', url: '/api/v1/parts?page=99&pageSize=2' })).json();
    expect(pLast.page).toBe(3);
    expect(pLast.items.length).toBe(1);
  });

  it('matches branded semiconductor MPNs, ferrite beads, power inductors, and dual-row headers accurately', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: { name: 'JSCO 1N4148W 贴片开关二极管', category: '二极管/LED', valueRaw: '100V 150mA', pkgRaw: 'SOD-123', qty: 20 },
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: { name: 'SS8050LT1 双S大电流三极管', category: 'MOS/三极管', pkgRaw: 'SOT-23', qty: 20 },
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: { name: 'SS34 肖特基二极管', category: '二极管/LED', valueRaw: '40V 3A', pkgRaw: 'SMA', qty: 10 },
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: { name: 'MDD SS310 肖特基二极管', category: '二极管/LED', valueRaw: '100V/3A', pkgRaw: 'SMA', qty: 10 },
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: { name: 'SMAJ58A TVS瞬变抑制二极管', category: '二极管/LED', valueRaw: '58V', pkgRaw: 'SMA', qty: 10 },
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: { name: '风华 0805贴片磁珠 600R', category: '电感', valueRaw: '600Ω', pkgRaw: '0805', qty: 50 },
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: { name: 'Sunlord 4020贴片功率电感 2.2uH', category: '电感', valueRaw: '2.2uH', pkgRaw: 'SMD-4020', qty: 5 },
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: { name: 'Sunlord SWPA6045S330MT 绕线SMD功率电感', category: '电感', valueRaw: '33uH', pkgRaw: '6045', qty: 5 },
    });
    await app.inject({
      method: 'POST',
      url: '/api/v1/parts',
      payload: { name: '2*4P 双排母座', category: '接插件', valueRaw: '2*4P', pkgRaw: '2.54MM', qty: 10 },
    });

    const csv = [
      'Name,Designator,Footprint,Quantity',
      '1N4148W 续流二极管,D5,SOD-123F_L2.7-W1.6-LS3.8-RD,1',
      'SS8050 NPN三极管,Q3,SOT-23-3_L2.9-W1.3-P1.90-LS2.4-BR,1',
      'SS34 (USB防倒灌),D1,SMA_L4.3-W2.6-LS5.2-RD,1',
      'SS310 (100V 3A 肖特基),D6,SMA_L4.3-W2.7-LS5.1-RD,1',
      'SMAJ58A (58V 400W 单向TVS),D7,SMA_L4.3-W2.7-LS5.1-RD,1',
      '600R@100MHz 2A 磁珠,FB1,L0805,1',
      '600Ω 0805 电阻,R99,R0805,1',
      '2.2uH 2A 功率电感,L1,IND-SMD_L4.0-W4.0_NR4018T,1',
      '33uH 1.45A 功率电感,L2,IND-SMD_L6.0-W6.0,1',
      '2x4P 2.54mm排母座(插E07-M1101D-TH),J3,HDR-TH_8P-P2.54-V-M-R2-C4-S2.54,1',
    ].join('\n');

    const bom = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/bom/import',
        payload: { filename: 'arrived_parts_regression.csv', csvText: csv, boardQty: 1 },
      })
    ).json();

    const byDes = (d: string) => bom.items.find((i: any) => i.designators === d);
    expect(byDes('D5').matchedPart?.name).toContain('1N4148W');
    expect(byDes('Q3').matchedPart?.name).toContain('SS8050LT1');
    expect(byDes('D1').matchedPart?.name).toContain('SS34');
    expect(byDes('D6').matchedPart?.name).toContain('SS310');
    expect(byDes('D7').matchedPart?.name).toContain('SMAJ58A');
    expect(byDes('FB1').matchedPart?.name).toContain('磁珠');
    // Ordinary 600Ω resistor MUST NOT match 600R ferrite bead!
    expect(byDes('R99').matchType).toBe('missing');
    expect(byDes('L1').matchedPart?.name).toContain('2.2uH');
    expect(byDes('L2').matchedPart?.name).toContain('SWPA6045S330MT');
    // 2x4P header recommends 2*4P 双排母座 as candidate
    expect(byDes('J3').candidates.length).toBeGreaterThan(0);
  });

  it('auto-issues and auto-reverts inventory stock when toggling 3D soldered designators and supports catch-up sync', async () => {
    const rPart = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/parts',
        payload: { name: '0603 10kΩ', category: '电阻', valueRaw: '10kΩ', pkgRaw: '0603', qty: 10 },
      })
    ).json();

    const bom = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/bom/import',
        payload: {
          filename: 'auto_issue_3d.csv',
          csvText: ['Name,Designator,Footprint,Quantity', '10kΩ,"R1,R2,R3",R0603,3'].join('\n'),
          boardQty: 1,
        },
      })
    ).json();

    // 1. Mark R1 soldered -> auto-issues 1 (stock 10 -> 9, issuedQty = 1)
    const s1 = await app.inject({
      method: 'PATCH',
      url: `/api/v1/bom/projects/${bom.id}/pcb`,
      payload: { toggleDesignators: ['R1'], soldered: true },
    });
    expect(s1.statusCode).toBe(200);
    expect(s1.json().stockSync.issued).toBe(1);
    expect((await app.inject({ method: 'GET', url: `/api/v1/parts/${rPart.id}` })).json().qty).toBe(9);

    // 2. Mark R1 + R2 soldered -> only deducts R2 (1 more, no double-deduction on R1! stock 9 -> 8)
    const s2 = await app.inject({
      method: 'PATCH',
      url: `/api/v1/bom/projects/${bom.id}/pcb`,
      payload: { toggleDesignators: ['R1', 'R2'], soldered: true },
    });
    expect(s2.json().stockSync.issued).toBe(1);
    expect((await app.inject({ method: 'GET', url: `/api/v1/parts/${rPart.id}` })).json().qty).toBe(8);

    // 3. Unmark R2 -> auto-reverts 1 (stock 8 -> 9)
    const s3 = await app.inject({
      method: 'PATCH',
      url: `/api/v1/bom/projects/${bom.id}/pcb`,
      payload: { toggleDesignators: ['R2'], soldered: false },
    });
    expect(s3.json().stockSync.reverted).toBe(1);
    expect((await app.inject({ method: 'GET', url: `/api/v1/parts/${rPart.id}` })).json().qty).toBe(9);

    // 4. Mark R2 + R3 with autoIssue=false -> no stock deduction yet (still 9)
    const s4 = await app.inject({
      method: 'PATCH',
      url: `/api/v1/bom/projects/${bom.id}/pcb`,
      payload: { toggleDesignators: ['R2', 'R3'], soldered: true, autoIssue: false },
    });
    expect(s4.json().stockSync).toBeUndefined();
    expect((await app.inject({ method: 'GET', url: `/api/v1/parts/${rPart.id}` })).json().qty).toBe(9);

    // 5. Catch-up sync-issue -> deducts remaining 2 (R2 + R3, stock 9 -> 7, BOM status = completed)
    const syncRes = await app.inject({
      method: 'POST',
      url: `/api/v1/bom/projects/${bom.id}/pcb/sync-issue`,
    });
    expect(syncRes.statusCode).toBe(200);
    expect(syncRes.json().stockSync.issued).toBe(2);
    expect((await app.inject({ method: 'GET', url: `/api/v1/parts/${rPart.id}` })).json().qty).toBe(7);
    const bomDetail = (await app.inject({ method: 'GET', url: `/api/v1/bom/projects/${bom.id}` })).json();
    expect(bomDetail.status).toBe('completed');
    expect(bomDetail.items[0].issuedQty).toBe(3);

    // 6. clearSoldered preserves already-issued stock (stock remains 7)
    await app.inject({
      method: 'PATCH',
      url: `/api/v1/bom/projects/${bom.id}/pcb`,
      payload: { clearSoldered: true },
    });
    expect((await app.inject({ method: 'GET', url: `/api/v1/parts/${rPart.id}` })).json().qty).toBe(7);
  });
});
