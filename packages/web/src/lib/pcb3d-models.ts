import * as THREE from 'three';
import type { BomItemDTO, PcbPlacementDTO, PcbSolderMaskColor } from '@partdesk/shared';

export interface ComponentFootprintSpec {
  kind:
    | 'resistor'
    | 'capacitor'
    | 'inductor'
    | 'led'
    | 'diode'
    | 'electrolytic'
    | 'ic'
    | 'qfn'
    | 'sot'
    | 'usb'
    | 'module'
    | 'switch'
    | 'connector';
  w: number; // X length (mm)
  d: number; // Z width (mm)
  h: number; // Y height (mm)
  pins?: number;
}

export const SOLDER_MASK_PALETTE: Record<
  PcbSolderMaskColor,
  { label: string; hex: string; svgMask: string; svgSilk: string; edgeHex: string }
> = {
  green: {
    label: '经典绿',
    hex: '#10542c',
    svgMask: '#0c5228',
    svgSilk: '#f8fafc',
    edgeHex: '#7a6f45',
  },
  black: {
    label: '哑光黑',
    hex: '#17191d',
    svgMask: '#16181c',
    svgSilk: '#f1f5f9',
    edgeHex: '#4f4c3d',
  },
  blue: {
    label: '嘉立创蓝',
    hex: '#133d7a',
    svgMask: '#123e7d',
    svgSilk: '#f8fafc',
    edgeHex: '#6c6848',
  },
  white: {
    label: '哑光白',
    hex: '#e5e7eb',
    svgMask: '#e2e5ea',
    svgSilk: '#1e293b',
    edgeHex: '#948d6f',
  },
  purple: {
    label: '极客紫',
    hex: '#3b1d5e',
    svgMask: '#3d1d63',
    svgSilk: '#f8fafc',
    edgeHex: '#6f664b',
  },
  red: {
    label: '中国红',
    hex: '#8c1b22',
    svgMask: '#8c1b22',
    svgSilk: '#f8fafc',
    edgeHex: '#736544',
  },
};

export function inferFootprintSpec(
  designator: string,
  pkgRaw: string,
  nameRaw: string
): ComponentFootprintSpec {
  const des = (designator || '').trim().toUpperCase();
  const pkg = (pkgRaw || '').trim().toUpperCase();
  const name = (nameRaw || '').trim().toUpperCase();
  const combined = `${pkg} ${name}`;

  // Wireless / ESP modules
  if (
    /ESP32|ESP-12|WROOM|WROVER|E72-|CC2652|NRF52|WIRELM|MODULE|WIFI|BLE/.test(combined)
  ) {
    return { kind: 'module', w: 18, d: 22, h: 3.2 };
  }

  // RJ45 Ethernet Jack
  if (/RJ45|HY931|HR911|ETHERNET/.test(combined)) {
    return { kind: 'usb', w: 16.0, d: 21.0, h: 13.5 };
  }

  // Buzzer
  if (/^BZ\d|BUZZER|蜂鸣器/.test(des) || /BUZZER|蜂鸣器/.test(combined)) {
    return { kind: 'electrolytic', w: 9.0, d: 9.0, h: 5.5 };
  }

  // USB Type-C / Micro-USB
  if (/TYPE-?C|USB-?C|USBC|MICRO-?USB/.test(combined)) {
    return { kind: 'usb', w: 9.0, d: 7.4, h: 3.2 };
  }

  // Switches / Buttons
  if (/^SW|^KEY|^BTN/.test(des) || /SW-SMD|TACT|按键|开关/.test(combined)) {
    return { kind: 'switch', w: 5.1, d: 5.1, h: 1.8 };
  }

  // Connectors / Headers / Terminals (handle 2-row headers like R2-C4 or 2x4 properly!)
  if (/^J|^P\d|^CN|^CON|^H\d/.test(des) || /XH2\.54|PH2\.0|HDR|CONN|HEADER|WAFER|排针|端子|插头/.test(combined)) {
    const pitch = /PH2\.0/.test(combined) ? 2.0 : /1\.25/.test(combined) ? 1.25 : 2.54;
    const rcMatch = combined.match(/R(\d+)-C(\d+)|(\d+)X(\d+)/);
    if (rcMatch) {
      const rows = Math.min(4, Math.max(1, Number(rcMatch[1] || rcMatch[3] || 1)));
      const cols = Math.min(20, Math.max(1, Number(rcMatch[2] || rcMatch[4] || 4)));
      return {
        kind: 'connector',
        w: Math.max(5, cols * pitch + 0.6),
        d: Math.max(2.6, rows * pitch + 0.6),
        h: 6.2,
        pins: cols,
      };
    }
    const pinMatch = combined.match(/(\d{1,2})\s*P\b/);
    const pins = Math.min(20, Math.max(2, Number(pinMatch?.[1] || 4)));
    return { kind: 'connector', w: Math.max(5, pins * pitch + 1.2), d: 5.2, h: 6.2, pins };
  }

  // SMD Electrolytic Capacitors
  if (/BD\d|CAP-SMD|SMD-?\d+(\.\d+)?\*\d|电解/.test(combined)) {
    const dm = combined.match(/BD(\d+(?:\.\d+)?)|SMD-?(\d+(?:\.\d+)?)\*/);
    const dia = Math.min(12, Math.max(4, Number(dm?.[1] || dm?.[2] || 6.3)));
    return { kind: 'electrolytic', w: dia, d: dia, h: dia * 0.95 };
  }

  // Power Inductors
  if (/^L\d/.test(des) || /IND-SMD|NR\d{4}|CD\d{2}|功率电感/.test(combined)) {
    if (/4018|4020|L4\.0/.test(combined)) return { kind: 'inductor', w: 4.0, d: 4.0, h: 2.0 };
    if (/6045|6028|L6\.0/.test(combined)) return { kind: 'inductor', w: 6.0, d: 6.0, h: 3.0 };
    if (/5040|5020/.test(combined)) return { kind: 'inductor', w: 5.0, d: 5.0, h: 2.4 };
    if (/0603/.test(combined)) return { kind: 'inductor', w: 1.6, d: 0.85, h: 0.8 };
    if (/0805/.test(combined)) return { kind: 'inductor', w: 2.0, d: 1.25, h: 0.9 };
    return { kind: 'inductor', w: 4.2, d: 4.2, h: 2.1 };
  }

  // Ferrite beads
  if (/^FB/.test(des) || /磁珠/.test(combined)) {
    if (/0805/.test(combined)) return { kind: 'inductor', w: 2.0, d: 1.25, h: 0.85 };
    return { kind: 'inductor', w: 1.6, d: 0.85, h: 0.7 };
  }

  // LQFP / QFP / QFN
  if (/LQFP|TQFP|QFP|QFN/.test(combined)) {
    const pm = combined.match(/(?:QFP|QFN)-?(\d+)/);
    const pins = Number(pm?.[1] || 32);
    const side = pins >= 64 ? 10 : pins >= 48 ? 7.5 : pins >= 32 ? 5.5 : 4.2;
    return { kind: /QFN/.test(combined) ? 'qfn' : 'ic', w: side, d: side, h: 1.3, pins };
  }

  // SOP / SOIC / MSOP / TSSOP / SSOP
  if (/SOP|SOIC|MSOP|TSSOP|SSOP/.test(combined)) {
    const pm = combined.match(/(?:SOP|SOIC|MSOP|TSSOP|SSOP)-?(\d+)/);
    const pins = Number(pm?.[1] || 8);
    const isNarrow = /MSOP|TSSOP|SSOP/.test(combined);
    const len = isNarrow ? Math.max(3.0, (pins / 2) * 0.65 + 0.6) : Math.max(4.8, (pins / 2) * 1.27);
    const wid = isNarrow ? 3.2 : 4.2;
    return { kind: 'ic', w: len, d: wid, h: 1.5, pins };
  }

  // TO-252 / DPAK / SOT-223 / SOT-89
  if (/TO-?252|DPAK/.test(combined)) return { kind: 'sot', w: 6.6, d: 6.2, h: 2.3 };
  if (/SOT-?223/.test(combined)) return { kind: 'sot', w: 6.5, d: 3.6, h: 1.7 };
  if (/SOT-?89/.test(combined)) return { kind: 'sot', w: 4.5, d: 2.6, h: 1.5 };

  // SOT-23 / SOT-23-5 / SOT-23-6 / SOT-323
  if (/SOT-?23|SOT-?323|SC-?70/.test(combined)) {
    return { kind: 'sot', w: 2.9, d: 1.6, h: 1.1 };
  }

  // Diodes (SMA / SMB / SMC / SOD-123 / SOD-323 / MBF bridge)
  if (/MBF|MBS|整流桥/.test(combined)) return { kind: 'diode', w: 4.8, d: 4.0, h: 1.6 };
  if (/SMC/.test(combined)) return { kind: 'diode', w: 6.8, d: 5.8, h: 2.3 };
  if (/SMB/.test(combined)) return { kind: 'diode', w: 4.6, d: 3.6, h: 2.2 };
  if (/SMA/.test(combined)) return { kind: 'diode', w: 4.3, d: 2.6, h: 2.1 };
  if (/SOD-?123/.test(combined)) return { kind: 'diode', w: 2.8, d: 1.7, h: 1.15 };
  if (/SOD-?323/.test(combined)) return { kind: 'diode', w: 1.8, d: 1.25, h: 0.9 };

  // LEDs
  if (/^LED/.test(des) || /LED|WS2812|5050|3528/.test(combined)) {
    if (/5050|WS2812/.test(combined)) return { kind: 'led', w: 5.0, d: 5.0, h: 1.6 };
    if (/0805/.test(combined)) return { kind: 'led', w: 2.0, d: 1.25, h: 0.8 };
    return { kind: 'led', w: 1.6, d: 0.85, h: 0.7 };
  }

  // Standard SMD Chip Passives (0402 / 0603 / 0805 / 1206 / 1210 / 2512)
  const passiveKind = /^C\d/.test(des)
    ? 'capacitor'
    : /^D\d/.test(des)
      ? 'diode'
      : /^L\d/.test(des)
        ? 'inductor'
        : 'resistor';

  if (/2512/.test(combined)) return { kind: passiveKind, w: 6.35, d: 3.2, h: 0.7 };
  if (/1210/.test(combined)) return { kind: passiveKind, w: 3.2, d: 2.5, h: 0.85 };
  if (/1206/.test(combined)) return { kind: passiveKind, w: 3.2, d: 1.6, h: 0.7 };
  if (/0805/.test(combined)) return { kind: passiveKind, w: 2.0, d: 1.25, h: 0.65 };
  if (/0402/.test(combined)) return { kind: passiveKind, w: 1.05, d: 0.55, h: 0.4 };
  if (/0603/.test(combined)) return { kind: passiveKind, w: 1.65, d: 0.85, h: 0.55 };

  // Generic IC / Transistor fallback by designator prefix
  if (/^U\d|^IC/.test(des)) return { kind: 'ic', w: 5.0, d: 4.0, h: 1.5, pins: 8 };
  if (/^Q\d/.test(des)) return { kind: 'sot', w: 2.9, d: 1.6, h: 1.1 };
  if (/^Y\d|^X\d/.test(des)) return { kind: 'ic', w: 3.2, d: 2.5, h: 0.8 };

  return { kind: passiveKind, w: 1.8, d: 1.0, h: 0.6 };
}

export function buildComponentMesh(
  spec: ComponentFootprintSpec,
  state: 'pending' | 'active' | 'soldered'
): THREE.Group {
  const group = new THREE.Group();
  const isPending = state === 'pending';
  const isActive = state === 'active';
  const opacity = isPending ? 0.92 : 1.0;

  const makeMat = (color: number, metalness = 0.15, roughness = 0.45, emissive = 0x000000, emissiveIntensity = 0) =>
    new THREE.MeshStandardMaterial({
      color: isActive ? 0x22d3ee : color,
      metalness: isActive ? 0.1 : metalness,
      roughness: isActive ? 0.3 : roughness,
      transparent: false,
      opacity,
      emissive: isActive ? 0x06b6d4 : emissive,
      emissiveIntensity: isActive ? 0.48 : emissiveIntensity,
    });

  const silverMat = makeMat(0xd4dce6, 0.82, 0.22);
  const goldMat = makeMat(0xeab308, 0.85, 0.25);

  const { w, d, h } = spec;

  if (spec.kind === 'resistor' || spec.kind === 'capacitor' || spec.kind === 'inductor') {
    const bodyColor =
      spec.kind === 'resistor'
        ? 0x1e293b
        : spec.kind === 'capacitor'
          ? 0xb68952
          : 0x334155;
    const capW = Math.min(w * 0.24, 0.75);
    const bodyW = Math.max(0.2, w - capW * 2);

    const body = new THREE.Mesh(new THREE.BoxGeometry(bodyW, h, d), makeMat(bodyColor, 0.1, 0.5));
    body.position.y = h / 2;
    group.add(body);

    const leftCap = new THREE.Mesh(new THREE.BoxGeometry(capW, h * 1.02, d * 1.02), silverMat);
    leftCap.position.set(-(bodyW / 2 + capW / 2), h / 2, 0);
    group.add(leftCap);

    const rightCap = new THREE.Mesh(new THREE.BoxGeometry(capW, h * 1.02, d * 1.02), silverMat);
    rightCap.position.set(bodyW / 2 + capW / 2, h / 2, 0);
    group.add(rightCap);
  } else if (spec.kind === 'led') {
    const base = new THREE.Mesh(new THREE.BoxGeometry(w, h * 0.55, d), makeMat(0xf1f5f9, 0.05, 0.4));
    base.position.y = (h * 0.55) / 2;
    group.add(base);

    const lens = new THREE.Mesh(
      new THREE.BoxGeometry(w * 0.65, h * 0.55, d * 0.72),
      makeMat(isActive ? 0x38bdf8 : 0xfef08a, 0.05, 0.2, isActive ? 0x0ea5e9 : 0xfacc15, isActive ? 0.65 : 0.15)
    );
    lens.position.y = h * 0.72;
    group.add(lens);
  } else if (spec.kind === 'diode') {
    const body = new THREE.Mesh(new THREE.BoxGeometry(w * 0.76, h, d), makeMat(0x18181b, 0.12, 0.45));
    body.position.y = h / 2;
    group.add(body);

    // Cathode polarity band
    const band = new THREE.Mesh(
      new THREE.BoxGeometry(w * 0.12, h * 1.02, d * 1.02),
      makeMat(0xe2e8f0, 0.3, 0.4)
    );
    band.position.set(-w * 0.24, h / 2, 0);
    group.add(band);

    for (const dir of [-1, 1]) {
      const lead = new THREE.Mesh(new THREE.BoxGeometry(w * 0.16, h * 0.28, d * 0.55), silverMat);
      lead.position.set(dir * (w * 0.44), h * 0.14, 0);
      group.add(lead);
    }
  } else if (spec.kind === 'electrolytic') {
    const base = new THREE.Mesh(new THREE.BoxGeometry(w, h * 0.14, d), makeMat(0x1e293b, 0.1, 0.6));
    base.position.y = h * 0.07;
    group.add(base);

    const cyl = new THREE.Mesh(
      new THREE.CylinderGeometry(w * 0.44, w * 0.44, h * 0.86, 20),
      makeMat(0xdbe3ec, 0.82, 0.22)
    );
    cyl.position.y = h * 0.14 + h * 0.43;
    group.add(cyl);

    // Polarity stripe on top
    const stripe = new THREE.Mesh(
      new THREE.BoxGeometry(w * 0.28, 0.08, d * 0.72),
      makeMat(0x111827, 0.1, 0.5)
    );
    stripe.position.set(-w * 0.22, h + 0.02, 0);
    group.add(stripe);
  } else if (spec.kind === 'usb') {
    const shell = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), makeMat(0xcbd5e1, 0.88, 0.22));
    shell.position.y = h / 2;
    group.add(shell);
    const port = new THREE.Mesh(
      new THREE.BoxGeometry(w * 0.72, h * 0.42, 0.4),
      makeMat(0x0f172a, 0.2, 0.6)
    );
    port.position.set(0, h / 2, d / 2 - 0.1);
    group.add(port);
  } else if (spec.kind === 'module') {
    const sub = new THREE.Mesh(new THREE.BoxGeometry(w, 0.8, d), makeMat(0x0f172a, 0.1, 0.55));
    sub.position.y = 0.4;
    group.add(sub);
    const shield = new THREE.Mesh(
      new THREE.BoxGeometry(w * 0.84, h - 0.8, d * 0.66),
      makeMat(0xd4dce6, 0.86, 0.24)
    );
    shield.position.set(0, 0.8 + (h - 0.8) / 2, d * 0.1);
    group.add(shield);
    // Gold antenna meander accent
    const ant = new THREE.Mesh(new THREE.BoxGeometry(w * 0.6, 0.12, d * 0.18), goldMat);
    ant.position.set(0, 0.86, -d * 0.34);
    group.add(ant);
  } else if (spec.kind === 'switch') {
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h * 0.65, d), makeMat(0xcbd5e1, 0.75, 0.28));
    body.position.y = h * 0.325;
    group.add(body);
    const btn = new THREE.Mesh(
      new THREE.CylinderGeometry(w * 0.26, w * 0.28, h * 0.45, 16),
      makeMat(0x1e293b, 0.1, 0.4)
    );
    btn.position.y = h * 0.82;
    group.add(btn);
  } else if (spec.kind === 'connector') {
    const housing = new THREE.Mesh(new THREE.BoxGeometry(w, h * 0.82, d), makeMat(0xf1f5f9, 0.08, 0.5));
    housing.position.y = h * 0.41;
    group.add(housing);
    const pins = Math.min(12, spec.pins || 4);
    const step = (w * 0.78) / Math.max(1, pins - 1);
    for (let i = 0; i < pins; i++) {
      const px = pins === 1 ? 0 : -w * 0.39 + i * step;
      const pin = new THREE.Mesh(new THREE.BoxGeometry(0.45, h * 0.95, 0.45), goldMat);
      pin.position.set(px, h * 0.5, 0);
      group.add(pin);
    }
  } else {
    // IC / QFN / SOT
    const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), makeMat(0x1c2028, 0.16, 0.42));
    body.position.y = h / 2;
    group.add(body);

    // Pin 1 white polarity dot
    const dot = new THREE.Mesh(
      new THREE.CylinderGeometry(Math.min(w, d) * 0.08, Math.min(w, d) * 0.08, 0.08, 12),
      makeMat(isActive ? 0xfef08a : 0xe2e8f0, 0.05, 0.4, isActive ? 0xfacc15 : 0x000000, isActive ? 0.5 : 0)
    );
    dot.position.set(-w * 0.34, h + 0.03, -d * 0.3);
    group.add(dot);

    if (spec.kind === 'ic' || spec.kind === 'sot') {
      const sidePins = Math.min(8, Math.max(2, Math.floor((spec.pins || 6) / 2)));
      for (let i = 0; i < sidePins; i++) {
        const px = sidePins === 1 ? 0 : -w * 0.38 + (i * (w * 0.76)) / (sidePins - 1);
        for (const zDir of [-1, 1]) {
          const leg = new THREE.Mesh(new THREE.BoxGeometry(0.35, 0.25, 0.7), silverMat);
          leg.position.set(px, 0.13, zDir * (d / 2 + 0.25));
          group.add(leg);
        }
      }
    }
  }

  return group;
}

/**
 * Generates a realistic non-overlapping demo PCB layout from any BOM's real designators
 * so users can immediately experience the 3D animated soldering guide before uploading CPL/Gerber.
 */
export function generateDemoPlacements(items: BomItemDTO[]): {
  boardWidth: number;
  boardHeight: number;
  boardMinX: number;
  boardMinY: number;
  placements: PcbPlacementDTO[];
} {
  interface RawEntry {
    designator: string;
    name: string;
    pkg: string;
    spec: ComponentFootprintSpec;
    priority: number;
  }

  const entries: RawEntry[] = [];
  const seen = new Set<string>();

  for (const item of items) {
    const desList = item.designators
      .split(/[,，\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const list = desList.length > 0 ? desList : [`P${entries.length + 1}`];
    for (const des of list) {
      if (seen.has(des.toUpperCase())) continue;
      seen.add(des.toUpperCase());
      const spec = inferFootprintSpec(des, item.bomPkg, item.bomName);
      const priority =
        spec.kind === 'module'
          ? 0
          : spec.kind === 'usb' || spec.kind === 'connector'
            ? 1
            : spec.kind === 'ic' || spec.kind === 'qfn' || spec.kind === 'switch'
              ? 2
              : spec.kind === 'electrolytic' || spec.kind === 'inductor' || spec.kind === 'diode'
                ? 3
                : 4;
      entries.push({ designator: des, name: item.bomName, pkg: item.bomPkg, spec, priority });
    }
  }

  entries.sort((a, b) => a.priority - b.priority || b.spec.w * b.spec.d - a.spec.w * a.spec.d);

  // Estimate board width based on total footprint area
  const totalArea = entries.reduce((sum, e) => sum + (e.spec.w + 3.2) * (e.spec.d + 3.2), 0);
  const targetWidth = Math.min(130, Math.max(58, Math.ceil(Math.sqrt(totalArea * 1.45) / 5) * 5));

  const margin = 5.5;
  const gapX = 2.6;
  const gapY = 2.8;
  let curX = margin;
  let curY = margin;
  let rowHeight = 0;

  const placed: PcbPlacementDTO[] = [];

  for (const e of entries) {
    const itemW = Math.max(2.8, e.spec.w + 1.2);
    const itemD = Math.max(2.4, e.spec.d + 1.2);

    if (curX + itemW > targetWidth - margin && curX > margin) {
      curX = margin;
      curY += rowHeight + gapY;
      rowHeight = 0;
    }

    const cx = curX + itemW / 2;
    const cy = curY + itemD / 2;
    placed.push({
      designator: e.designator,
      name: e.name,
      pkg: e.pkg,
      x: Number(cx.toFixed(2)),
      y: Number(cy.toFixed(2)),
      rotation: 0,
      layer: 'top',
    });

    curX += itemW + gapX;
    if (itemD > rowHeight) rowHeight = itemD;
  }

  const boardHeight = Math.max(42, Math.ceil((curY + rowHeight + margin) / 5) * 5);

  // Flip Y so large modules/connectors sit nicely at top/bottom visually
  const placements = placed.map((p) => ({
    ...p,
    y: Number((boardHeight - p.y).toFixed(2)),
  }));

  return {
    boardWidth: targetWidth,
    boardHeight,
    boardMinX: 0,
    boardMinY: 0,
    placements,
  };
}

/**
 * Recolors a pcb-stackup SVG string to match the chosen solder mask palette
 * and rasterizes it into a high-resolution Three.js CanvasTexture.
 */
export async function renderGerberSvgTexture(
  svgUrl: string,
  maskColor: PcbSolderMaskColor,
  maxDim = 2048
): Promise<THREE.CanvasTexture> {
  const res = await fetch(svgUrl);
  if (!res.ok) throw new Error('Gerber 贴图加载失败');
  let svgText = await res.text();
  const pal = SOLDER_MASK_PALETTE[maskColor];

  // Recolor pcb-stackup solder mask & silkscreen CSS classes cleanly
  svgText = svgText
    .replace(/(\.[A-Za-z0-9_-]+_sm\s*\{[^}]*color:\s*)#[0-9a-fA-F]{3,8}/g, `$1${pal.svgMask}`)
    .replace(/(\.[A-Za-z0-9_-]+_sm\s*\{[^}]*opacity:\s*)[0-9.]+/g, `$10.86`)
    .replace(/(\.[A-Za-z0-9_-]+_ss\s*\{[^}]*color:\s*)#[0-9a-fA-F]{3,8}/g, `$1${pal.svgSilk}`);

  const blob = new Blob([svgText], { type: 'image/svg+xml;charset=utf-8' });
  const blobUrl = URL.createObjectURL(blob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('SVG 渲染失败'));
      el.src = blobUrl;
    });

    const aspect = img.naturalWidth > 0 && img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 1;
    const cw = aspect >= 1 ? maxDim : Math.max(256, Math.round(maxDim * aspect));
    const ch = aspect >= 1 ? Math.max(256, Math.round(maxDim / aspect)) : maxDim;

    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d')!;
    // Keep canvas transparent so rounded board corners & mounting holes cut out by pcb-stackup stay crisp!
    ctx.clearRect(0, 0, cw, ch);
    ctx.drawImage(img, 0, 0, cw, ch);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    tex.needsUpdate = true;
    return tex;
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}

/**
 * Generates a crisp procedural PCB surface texture (pads, mounting holes, silkscreen labels, subtle copper tracks)
 * used when CPL coordinates or demo layout are displayed without a Gerber ZIP.
 */
export function buildProceduralPcbTexture(
  boardWidth: number,
  boardHeight: number,
  boardMinX: number,
  boardMinY: number,
  placements: PcbPlacementDTO[],
  layer: 'top' | 'bottom',
  maskColor: PcbSolderMaskColor
): THREE.CanvasTexture {
  const pal = SOLDER_MASK_PALETTE[maskColor];
  const scale = Math.min(24, Math.max(12, Math.floor(1800 / Math.max(boardWidth, boardHeight))));
  const cw = Math.max(512, Math.round(boardWidth * scale));
  const ch = Math.max(512, Math.round(boardHeight * scale));

  const canvas = document.createElement('canvas');
  canvas.width = cw;
  canvas.height = ch;
  const ctx = canvas.getContext('2d')!;

  // Base solder mask
  ctx.fillStyle = pal.hex;
  ctx.fillRect(0, 0, cw, ch);

  // Subtle FR4 fiberglass grid texture
  ctx.strokeStyle = maskColor === 'white' ? 'rgba(0,0,0,0.04)' : 'rgba(255,255,255,0.045)';
  ctx.lineWidth = 1;
  const gridStep = Math.round(5 * scale);
  for (let x = 0; x < cw; x += gridStep) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, ch);
    ctx.stroke();
  }
  for (let y = 0; y < ch; y += gridStep) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(cw, y);
    ctx.stroke();
  }

  // Board outline silkscreen border + 4 corner mounting holes
  ctx.strokeStyle = pal.svgSilk;
  ctx.globalAlpha = 0.35;
  ctx.lineWidth = Math.max(2, scale * 0.14);
  ctx.strokeRect(scale * 0.6, scale * 0.6, cw - scale * 1.2, ch - scale * 1.2);
  ctx.globalAlpha = 1;

  const holeOff = Math.min(3.2, Math.min(boardWidth, boardHeight) * 0.08) * scale;
  for (const [hx, hy] of [
    [holeOff, holeOff],
    [cw - holeOff, holeOff],
    [holeOff, ch - holeOff],
    [cw - holeOff, ch - holeOff],
  ]) {
    ctx.fillStyle = '#d4af37';
    ctx.beginPath();
    ctx.arc(hx, hy, scale * 1.65, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#090d14';
    ctx.beginPath();
    ctx.arc(hx, hy, scale * 1.0, 0, Math.PI * 2);
    ctx.fill();
  }

  // Draw pads & silkscreen designators for this layer
  const layerParts = placements.filter((p) => p.layer === layer);
  for (const p of layerParts) {
    const spec = inferFootprintSpec(p.designator, p.pkg, p.name);
    const u = (p.x - boardMinX) / Math.max(1, boardWidth);
    const v = (p.y - boardMinY) / Math.max(1, boardHeight);
    // Bottom texture is viewed from -Y (horizontally mirrored)
    const cx = (layer === 'bottom' ? 1 - u : u) * cw;
    const cy = (1 - v) * ch;

    ctx.save();
    ctx.translate(cx, cy);
    const rotRad = ((layer === 'bottom' ? p.rotation : -p.rotation) * Math.PI) / 180;
    ctx.rotate(rotRad);

    const pw = spec.w * scale;
    const pd = spec.d * scale;

    // Gold/HASL pads
    ctx.fillStyle = '#d9b552';
    if (spec.kind === 'resistor' || spec.kind === 'capacitor' || spec.kind === 'inductor' || spec.kind === 'diode' || spec.kind === 'led') {
      const padW = Math.max(scale * 0.45, pw * 0.28);
      ctx.fillRect(-pw * 0.56, -pd * 0.48, padW, pd * 0.96);
      ctx.fillRect(pw * 0.56 - padW, -pd * 0.48, padW, pd * 0.96);
    } else {
      ctx.strokeStyle = '#d9b552';
      ctx.lineWidth = Math.max(1.5, scale * 0.22);
      ctx.strokeRect(-pw * 0.52, -pd * 0.52, pw * 1.04, pd * 1.04);
    }

    // Silkscreen courtyard box
    ctx.strokeStyle = pal.svgSilk;
    ctx.globalAlpha = 0.65;
    ctx.lineWidth = Math.max(1, scale * 0.08);
    ctx.strokeRect(-pw * 0.62, -pd * 0.62, pw * 1.24, pd * 1.24);
    ctx.globalAlpha = 1;

    // Crisp silkscreen designator text
    const fontSize = Math.max(9, Math.min(18, Math.round(scale * 0.95)));
    ctx.font = `600 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, monospace`;
    ctx.fillStyle = pal.svgSilk;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(p.designator, 0, -pd * 0.68);
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Creates a crisp billboard sprite label (e.g., "C1", "U1") floating above active components.
 */
export function buildDesignatorSprite(text: string): THREE.Sprite {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 96;
  const ctx = canvas.getContext('2d')!;

  // Pill background
  ctx.fillStyle = 'rgba(15, 23, 42, 0.9)';
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 6;
  const r = 20;
  ctx.beginPath();
  ctx.roundRect(10, 10, 236, 76, r);
  ctx.fill();
  ctx.stroke();

  ctx.font = '700 44px ui-monospace, SFMono-Regular, Menlo, monospace';
  ctx.fillStyle = '#f8fafc';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text.slice(0, 10), 128, 50);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
  const sprite = new THREE.Sprite(mat);
  sprite.scale.set(5.4, 2.0, 1);
  sprite.renderOrder = 999;
  return sprite;
}
