import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import QRCode from 'qrcode';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Crosshair,
  Maximize2,
  Play,
  QrCode,
  ScanLine,
  Search,
  SlidersHorizontal,
  Smartphone,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  BomItemDTO,
  BomPcbAssetDTO,
  BomProjectDetailDTO,
  PcbModel3dOffset,
  PcbPlacementDTO,
  PcbSolderMaskColor,
} from '@partdesk/shared';
import { api } from '../api/client';
import { BarcodeScanner } from './BarcodeScanner';
import {
  buildComponentMesh,
  buildDesignatorSprite,
  buildProceduralPcbTexture,
  generateDemoPlacements,
  inferFootprintSpec,
  renderGerberSvgTexture,
  SOLDER_MASK_PALETTE,
} from '../lib/pcb3d-models';

interface Pcb3dSolderViewProps {
  project: BomProjectDetailDTO;
  onIssueItem: (itemId: string, qty: number) => void;
  onNotify: (msg: string, tone?: 'success' | 'error') => void;
}

interface PlacementNode {
  placement: PcbPlacementDTO;
  bomItemId: string | null;
  sceneX: number;
  sceneZ: number;
  baseY: number;
  signY: number; // +1 top, -1 bottom
  specW: number;
  specD: number;
  specH: number;
  root: THREE.Group;
  modelWrap: THREE.Group;
  cageMesh: THREE.Mesh;
  ringMesh: THREE.Mesh;
  padGlowMesh: THREE.Mesh;
  labelSprite: THREE.Sprite;
  hitMesh: THREE.Mesh;
  dropIndex: number;
}

interface CameraGoal {
  pos: THREE.Vector3;
  target: THREE.Vector3;
  startPos: THREE.Vector3;
  startTarget: THREE.Vector3;
  startZoom: number;
  endZoom: number;
  startTime: number;
  duration: number;
}

interface SolderRow {
  key: string;
  bomItem: BomItemDTO;
  designators: string[];
  topDes: string[];
  bottomDes: string[];
  solderedCount: number;
  allDone: boolean;
  matchedOnBoard: number;
}

const DEFAULT_OFFSET: PcbModel3dOffset = {
  dx: 0,
  dy: 0,
  dz: 0,
  rotX: 0,
  rotY: 0,
  rotZ: 0,
  scale: 1,
};

function splitDesignators(raw: string): string[] {
  return raw
    .split(/[,，\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function easeOutBounceLite(t: number): number {
  if (t >= 1) return 1;
  if (t <= 0) return 0;
  if (t < 0.78) {
    const p = t / 0.78;
    return p * p;
  }
  const p = (t - 0.78) / 0.22;
  return 1 - Math.sin(p * Math.PI) * 0.08;
}

function disposeObject3D(obj: THREE.Object3D) {
  obj.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    const mat = mesh.material;
    if (Array.isArray(mat)) {
      mat.forEach((m) => {
        const sm = m as THREE.MeshStandardMaterial;
        if (sm.map) sm.map.dispose();
        m.dispose();
      });
    } else if (mat) {
      const sm = mat as THREE.MeshStandardMaterial;
      if (sm.map) sm.map.dispose();
      mat.dispose();
    }
  });
}

/**
 * Upgrades EasyEDA Pro OBJ/MTL materials so reversed-winding triangles never render dark/black
 * (inspired by BagScan's double-sided normal-flipped shading) and metallic leads/shields look crisp.
 */
function upgradeEasyEdaObjMaterials(root: THREE.Object3D) {
  const convertOne = (mat: THREE.Material): THREE.Material => {
    const src = mat as THREE.MeshPhongMaterial;
    const col = src.color ? src.color.clone() : new THREE.Color(0x94a3b8);
    const hsl = { h: 0, s: 0, l: 0 };
    col.getHSL(hsl);
    // Silver/tin leads, RF shields, gold pads get realistic metallic reflection
    const isMetallic =
      (hsl.l > 0.56 && hsl.s < 0.22) ||
      (hsl.h > 0.08 && hsl.h < 0.16 && hsl.s > 0.45 && hsl.l > 0.35);

    return new THREE.MeshStandardMaterial({
      color: col,
      map: src.map ?? null,
      metalness: isMetallic ? 0.52 : 0.08,
      roughness: isMetallic ? 0.3 : 0.48,
      side: THREE.DoubleSide,
      flatShading: true,
    });
  };

  root.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) return;
    if (Array.isArray(mesh.material)) {
      const next = mesh.material.map((m) => {
        const upgraded = convertOne(m);
        m.dispose();
        return upgraded;
      });
      mesh.material = next;
    } else if (mesh.material) {
      const old = mesh.material;
      mesh.material = convertOne(old);
      old.dispose();
    }
  });
}

export function Pcb3dSolderView({ project, onIssueItem, onNotify }: Pcb3dSolderViewProps) {
  const qc = useQueryClient();
  const autoUploadRef = useRef<HTMLInputElement>(null);

  const stageRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<Map<string, HTMLDivElement>>(new Map());

  const [groupMode, setGroupMode] = useState<'grouped' | 'single'>('grouped');
  const [displayMode, setDisplayMode] = useState<'all' | 'hide_done' | 'only_done'>('all');
  const [autoIssue, setAutoIssue] = useState<boolean>(() => {
    try {
      return localStorage.getItem('partdesk_3d_auto_issue') !== '0';
    } catch {
      return true;
    }
  });
  const [boardSide, setBoardSide] = useState<'top' | 'bottom'>('top');
  const [projMode, setProjMode] = useState<'ortho' | 'persp'>('ortho');
  const [activeRowKey, setActiveRowKey] = useState<string | null>(null);
  const [listQuery, setListQuery] = useState('');
  const [localMask, setLocalMask] = useState<PcbSolderMaskColor>('green');
  const [renderMode, setRenderMode] = useState<'pad3d' | 'model3d'>('pad3d');
  const [showAlignPanel, setShowAlignPanel] = useState(false);
  const [modelLoading, setModelLoading] = useState(false);
  const [modelSurfaceY, setModelSurfaceY] = useState<{ topY: number; botY: number } | null>(null);
  const [animSeq, setAnimSeq] = useState(0);
  const [dragOver, setDragOver] = useState(false);

  // Scan-to-highlight & Phone Remote Control modals
  const [scanModalOpen, setScanModalOpen] = useState(false);
  const [remoteModalOpen, setRemoteModalOpen] = useState(false);
  const [remoteUseHttps, setRemoteUseHttps] = useState(() => window.location.protocol === 'https:');
  const [remoteQrDataUrl, setRemoteQrDataUrl] = useState('');
  const [sseConnected, setSseConnected] = useState(false);

  const { data: pcbRes } = useQuery({
    queryKey: ['bom-pcb', project.id],
    queryFn: () => api.getBomPcb(project.id),
  });
  const asset = pcbRes?.asset ?? null;

  const { data: settingsRes } = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.getSettings(),
  });
  const rtspEnabled = Boolean(settingsRes?.settings?.rtspEnabled);

  useEffect(() => {
    if (asset?.solderMask) setLocalMask(asset.solderMask);
  }, [asset?.solderMask]);

  const autoPickedModelRef = useRef<string>('');
  useEffect(() => {
    if (!asset?.model3dUrl) {
      if (renderMode === 'model3d') setRenderMode('pad3d');
      return;
    }
    if (autoPickedModelRef.current !== `${project.id}:${asset.model3dUrl}`) {
      autoPickedModelRef.current = `${project.id}:${asset.model3dUrl}`;
      setRenderMode('model3d');
    }
  }, [project.id, asset?.model3dUrl, renderMode]);

  const autoUploadMut = useMutation({
    mutationFn: (files: File[]) => api.uploadBomPcbAuto(project.id, files),
    onSuccess: (res) => {
      if (res.asset) qc.setQueryData(['bom-pcb', project.id], { asset: res.asset });
      const parts: string[] = [];
      if (res.summary.gerberLayers) parts.push(`Gerber(${res.summary.gerberLayers}层)`);
      if (res.summary.cplCount) parts.push(`坐标(${res.summary.cplCount}个)`);
      if (res.summary.model3dFormat) {
        parts.push(`3D(${res.summary.model3dFormat.toUpperCase()})`);
        setRenderMode('model3d');
      }
      if (parts.length > 0) {
        onNotify(`已导入：${parts.join(' + ')}`);
      } else if (res.summary.errors.length > 0) {
        onNotify(res.summary.errors[0], 'error');
      } else {
        onNotify('未识别到可导入的 Gerber / 坐标 / 3D 模型文件', 'error');
      }
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const scanResolveMut = useMutation({
    mutationFn: (raw: string) => api.resolveBomPcbScan(project.id, raw, false),
    onSuccess: (res) => {
      if (!res.matched || !res.bomItemId) {
        onNotify(res.message || '当前 BOM 中未找到该器件', 'error');
        return;
      }
      setScanModalOpen(false);
      // Select matching row in current groupMode
      const targetRow = allRowsRef.current.find((r) => r.bomItem.id === res.bomItemId);
      if (targetRow) {
        selectRowRef.current(targetRow);
      }
      onNotify(`已亮板：${res.bomName}（${res.matchedBy}）`);
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const updatePcbMut = useMutation({
    mutationFn: (payload: Parameters<typeof api.updateBomPcb>[1]) =>
      api.updateBomPcb(project.id, payload),
    onMutate: async (payload) => {
      const prev = qc.getQueryData<{ asset: BomPcbAssetDTO | null }>(['bom-pcb', project.id]);
      if (prev?.asset) {
        const nextSet = new Set(prev.asset.solderedDesignators);
        if (payload.clearSoldered) nextSet.clear();
        else if (payload.toggleDesignators && payload.soldered !== undefined) {
          for (const d of payload.toggleDesignators) {
            if (payload.soldered) nextSet.add(d);
            else nextSet.delete(d);
          }
        }
        qc.setQueryData(['bom-pcb', project.id], {
          asset: {
            ...prev.asset,
            ...(payload.solderMask ? { solderMask: payload.solderMask } : {}),
            ...(payload.model3dOffset
              ? { model3dOffset: { ...prev.asset.model3dOffset, ...payload.model3dOffset } }
              : {}),
            solderedDesignators: Array.from(nextSet),
          },
        });
      }
      return { prev };
    },
    onError: (e, _vars, ctx) => {
      if (ctx?.prev) qc.setQueryData(['bom-pcb', project.id], ctx.prev);
      onNotify((e as Error).message, 'error');
    },
    onSuccess: (res) => {
      qc.setQueryData(['bom-pcb', project.id], { asset: res.asset });
      const sync = res.stockSync;
      if (sync && (sync.issued > 0 || sync.reverted > 0)) {
        qc.invalidateQueries({ queryKey: ['bom-project', project.id] });
        qc.invalidateQueries({ queryKey: ['bom-projects'] });
        qc.invalidateQueries({ queryKey: ['parts'] });
        qc.invalidateQueries({ queryKey: ['stats'] });
        qc.invalidateQueries({ queryKey: ['restock'] });
        if (sync.issued > 0) {
          const extra =
            sync.skippedOutOfStock > 0 ? `（另有 ${sync.skippedOutOfStock} 个库存不足）` : '';
          onNotify(`已自动出库 ${sync.issued} 个${extra}`);
        } else if (sync.reverted > 0) {
          onNotify(`已退回库存 ${sync.reverted} 个`);
        }
      } else if (sync && sync.skippedOutOfStock > 0) {
        onNotify(`已标记焊接，但库内库存不足（缺 ${sync.skippedOutOfStock} 个未扣库）`, 'error');
      }
    },
  });

  const syncIssueMut = useMutation({
    mutationFn: () => api.syncBomPcbIssue(project.id),
    onSuccess: (res) => {
      qc.invalidateQueries({ queryKey: ['bom-project', project.id] });
      qc.invalidateQueries({ queryKey: ['bom-projects'] });
      qc.invalidateQueries({ queryKey: ['parts'] });
      qc.invalidateQueries({ queryKey: ['stats'] });
      qc.invalidateQueries({ queryKey: ['restock'] });
      const { issued, skippedOutOfStock, skippedUnmatched } = res.stockSync;
      if (issued > 0) {
        const notes: string[] = [];
        if (skippedOutOfStock > 0) notes.push(`${skippedOutOfStock} 个库存不足`);
        if (skippedUnmatched > 0) notes.push(`${skippedUnmatched} 个未关联库存`);
        onNotify(`补扣完成：已出库 ${issued} 个${notes.length ? `（${notes.join('，')}）` : ''}`);
      } else {
        onNotify('已焊器件均已出库或未关联可用库存');
      }
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const deletePcbMut = useMutation({
    mutationFn: (part: 'gerber' | 'cpl' | 'model3d' | 'all') => api.deleteBomPcb(project.id, part),
    onSuccess: (res) => {
      qc.setQueryData(['bom-pcb', project.id], { asset: res.asset ?? null });
      onNotify('已清除 PCB 文件');
    },
    onError: (e) => onNotify((e as Error).message, 'error'),
  });

  const demoLayout = useMemo(() => generateDemoPlacements(project.items), [project.items]);
  const isDemoMode = !asset || asset.placements.length === 0;

  const boardMeta = useMemo(() => {
    if (!isDemoMode && asset) {
      return {
        boardWidth: Math.max(15, asset.boardWidth || 60),
        boardHeight: Math.max(15, asset.boardHeight || 45),
        boardMinX: asset.boardMinX,
        boardMinY: asset.boardMinY,
        thickness: asset.thickness || 1.6,
        placements: asset.placements,
      };
    }
    return {
      boardWidth: demoLayout.boardWidth,
      boardHeight: demoLayout.boardHeight,
      boardMinX: demoLayout.boardMinX,
      boardMinY: demoLayout.boardMinY,
      thickness: 1.6,
      placements: demoLayout.placements,
    };
  }, [isDemoMode, asset, demoLayout]);

  const placementMap = useMemo(() => {
    const m = new Map<string, PcbPlacementDTO>();
    for (const p of boardMeta.placements) {
      m.set(p.designator.toUpperCase(), p);
    }
    return m;
  }, [boardMeta.placements]);

  const desToBomMap = useMemo(() => {
    const map = new Map<string, BomItemDTO>();
    for (const item of project.items) {
      for (const d of splitDesignators(item.designators)) {
        map.set(d.toUpperCase(), item);
      }
    }
    return map;
  }, [project.items]);

  const solderedSet = useMemo(
    () => new Set((asset?.solderedDesignators ?? []).map((s) => s.toUpperCase())),
    [asset?.solderedDesignators]
  );

  const allRows = useMemo<SolderRow[]>(() => {
    const rows: SolderRow[] = [];
    if (groupMode === 'grouped') {
      for (const item of project.items) {
        const desList = splitDesignators(item.designators);
        const topDes: string[] = [];
        const bottomDes: string[] = [];
        let matchedOnBoard = 0;
        for (const d of desList) {
          const p = placementMap.get(d.toUpperCase());
          if (p) {
            matchedOnBoard++;
            if (p.layer === 'bottom') bottomDes.push(d);
            else topDes.push(d);
          } else {
            topDes.push(d);
          }
        }
        const solderedCount = desList.filter((d) => solderedSet.has(d.toUpperCase())).length;
        rows.push({
          key: item.id,
          bomItem: item,
          designators: desList,
          topDes,
          bottomDes,
          solderedCount,
          allDone: desList.length > 0 && solderedCount >= desList.length,
          matchedOnBoard,
        });
      }
    } else {
      for (const item of project.items) {
        const desList = splitDesignators(item.designators);
        for (const d of desList) {
          const p = placementMap.get(d.toUpperCase());
          const isBot = p?.layer === 'bottom';
          const done = solderedSet.has(d.toUpperCase());
          rows.push({
            key: `${item.id}::${d}`,
            bomItem: item,
            designators: [d],
            topDes: isBot ? [] : [d],
            bottomDes: isBot ? [d] : [],
            solderedCount: done ? 1 : 0,
            allDone: done,
            matchedOnBoard: p ? 1 : 0,
          });
        }
      }
    }
    return rows;
  }, [project.items, groupMode, placementMap, solderedSet]);

  useEffect(() => {
    if (activeRowKey && allRows.some((r) => r.key === activeRowKey)) return;
    setActiveRowKey(allRows[0]?.key ?? null);
  }, [allRows, activeRowKey]);

  const totalDesignators = useMemo(() => {
    const all = new Set<string>();
    for (const item of project.items) {
      for (const d of splitDesignators(item.designators)) all.add(d.toUpperCase());
    }
    return all.size;
  }, [project.items]);

  const totalSolderedCount = useMemo(() => {
    let c = 0;
    for (const item of project.items) {
      for (const d of splitDesignators(item.designators)) {
        if (solderedSet.has(d.toUpperCase())) c++;
      }
    }
    return c;
  }, [project.items, solderedSet]);

  const filteredRows = useMemo(() => {
    const kw = listQuery.trim().toLowerCase();
    return allRows.filter((row) => {
      if (displayMode === 'hide_done' && row.allDone) return false;
      if (displayMode === 'only_done' && !row.allDone) return false;
      if (!kw) return true;
      const hay = [
        row.designators.join(' '),
        row.bomItem.bomName,
        row.bomItem.bomPkg,
        row.bomItem.matchedPart?.name ?? '',
        row.bomItem.matchedPart?.containerName ?? '',
        row.bomItem.matchedPart?.slotCode ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(kw);
    });
  }, [allRows, displayMode, listQuery]);

  const activeRow = useMemo(
    () => allRows.find((r) => r.key === activeRowKey) ?? null,
    [allRows, activeRowKey]
  );

  const activeDesignatorSet = useMemo(
    () => new Set((activeRow?.designators ?? []).map((d) => d.toUpperCase())),
    [activeRow]
  );

  useEffect(() => {
    if (!activeRowKey) return;
    rowRefs.current.get(activeRowKey)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [activeRowKey]);

  // Build Phone Remote URL & QR code when modal opens
  const remoteUrl = useMemo(() => {
    const loc = window.location;
    let origin = loc.origin;
    if (remoteUseHttps && loc.protocol === 'http:') {
      const httpsPort = loc.port === '18300' ? '18343' : loc.port === '3000' ? '3443' : loc.port;
      origin = `https://${loc.hostname}${httpsPort ? `:${httpsPort}` : ''}`;
    } else if (!remoteUseHttps && loc.protocol === 'https:') {
      const httpPort = loc.port === '18343' ? '18300' : loc.port === '3443' ? '3000' : loc.port;
      origin = `http://${loc.hostname}${httpPort ? `:${httpPort}` : ''}`;
    }
    return `${origin}/?remoteSolder=${encodeURIComponent(project.id)}`;
  }, [project.id, remoteUseHttps]);

  useEffect(() => {
    if (!remoteModalOpen) return;
    QRCode.toDataURL(remoteUrl, { width: 220, margin: 1 })
      .then(setRemoteQrDataUrl)
      .catch(() => setRemoteQrDataUrl(''));
  }, [remoteModalOpen, remoteUrl]);

  // ==================== THREE.JS 3D SCENE ENGINE (ORTHO + PERSP) ====================
  const sceneCtxRef = useRef<{
    scene: THREE.Scene;
    perspCamera: THREE.PerspectiveCamera;
    orthoCamera: THREE.OrthographicCamera;
    activeCamera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
    projMode: 'ortho' | 'persp';
    orthoHalfHeight: number;
    renderer: THREE.WebGLRenderer;
    controls: OrbitControls;
    boardGroup: THREE.Group;
    boardCoreMesh: THREE.Mesh | null;
    topSurfacePlane: THREE.Mesh | null;
    botSurfacePlane: THREE.Mesh | null;
    partsGroup: THREE.Group;
    model3dGroup: THREE.Group;
    nodes: PlacementNode[];
    cameraGoal: CameraGoal | null;
    animStartMs: number;
    activeKeySet: Set<string>;
    solderedKeySet: Set<string>;
    displayMode: 'all' | 'hide_done' | 'only_done';
    renderMode: 'pad3d' | 'model3d';
    boardWidth: number;
    boardHeight: number;
    thickness: number;
    initializedBoardKey: string;
  } | null>(null);

  const updateOrthoFrustum = (aspect: number, boardW: number, boardH: number) => {
    const sc = sceneCtxRef.current;
    if (!sc) return;
    const halfH = Math.max(boardH * 0.62, (boardW * 0.62) / Math.max(0.3, aspect));
    sc.orthoHalfHeight = halfH;
    sc.orthoCamera.left = -halfH * aspect;
    sc.orthoCamera.right = halfH * aspect;
    sc.orthoCamera.top = halfH;
    sc.orthoCamera.bottom = -halfH;
    sc.orthoCamera.updateProjectionMatrix();
  };

  const computeFitDistance = (w: number, h: number) => {
    const sc = sceneCtxRef.current;
    const aspect = sc ? sc.perspCamera.aspect : 1.4;
    const vFov = ((sc ? sc.perspCamera.fov : 36) * Math.PI) / 180;
    const distForH = h / (2 * Math.tan(vFov / 2));
    const hFov = 2 * Math.atan(Math.tan(vFov / 2) * aspect);
    const distForW = w / (2 * Math.tan(hFov / 2));
    return Math.max(distForH, distForW) * 1.18;
  };

  const fitWholeBoard = (side: 'top' | 'bottom', tilt = 0.03, instant = false) => {
    const sc = sceneCtxRef.current;
    if (!sc) return;
    setBoardSide(side);
    const dist = computeFitDistance(sc.boardWidth, sc.boardHeight);
    const sign = side === 'top' ? 1 : -1;
    // Top: (+Y, +Z tilt) => Right=+X, Up=-Z. Bottom: (-Y, -Z tilt) => Right=-X, Up=-Z (exact horizontal flip!).
    const pos = new THREE.Vector3(0, sign * dist * Math.cos(tilt), sign * dist * Math.sin(tilt));
    const target = new THREE.Vector3(0, 0, 0);

    if (instant) {
      sc.cameraGoal = null;
      sc.perspCamera.position.copy(pos);
      sc.orthoCamera.position.copy(pos);
      sc.orthoCamera.zoom = 1;
      sc.orthoCamera.updateProjectionMatrix();
      sc.controls.target.copy(target);
      sc.controls.update();
      return;
    }

    sc.cameraGoal = {
      pos,
      target,
      startPos: sc.activeCamera.position.clone(),
      startTarget: sc.controls.target.clone(),
      startZoom: sc.orthoCamera.zoom,
      endZoom: 1,
      startTime: performance.now(),
      duration: 440,
    };
  };

  const zoomToDesignators = (desList: string[]) => {
    const sc = sceneCtxRef.current;
    if (!sc) return;
    const set = new Set(desList.map((d) => d.toUpperCase()));
    const targetNodes = sc.nodes.filter((n) => set.has(n.placement.designator.toUpperCase()));
    if (targetNodes.length === 0) {
      fitWholeBoard(boardSide);
      return;
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let botCount = 0;

    for (const n of targetNodes) {
      if (n.sceneX < minX) minX = n.sceneX;
      if (n.sceneX > maxX) maxX = n.sceneX;
      if (n.sceneZ < minZ) minZ = n.sceneZ;
      if (n.sceneZ > maxZ) maxZ = n.sceneZ;
      if (n.placement.layer === 'bottom') botCount++;
    }

    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    const span = Math.max(maxX - minX + 10, maxZ - minZ + 10, 20);
    const fitDist = computeFitDistance(sc.boardWidth, sc.boardHeight);
    const dist = Math.min(fitDist * 0.85, Math.max(26, span * 1.45));
    const side: 'top' | 'bottom' = botCount > targetNodes.length / 2 ? 'bottom' : 'top';
    setBoardSide(side);
    const sign = side === 'top' ? 1 : -1;

    const targetZoom = Math.min(4.2, Math.max(1.3, (sc.orthoHalfHeight * 1.55) / span));

    sc.cameraGoal = {
      pos:
        sc.projMode === 'ortho'
          ? new THREE.Vector3(cx, sign * fitDist * 0.99, cz + sign * fitDist * 0.08)
          : new THREE.Vector3(cx, sign * dist * 0.9, cz + sign * dist * 0.36),
      target: new THREE.Vector3(cx, 0, cz),
      startPos: sc.activeCamera.position.clone(),
      startTarget: sc.controls.target.clone(),
      startZoom: sc.orthoCamera.zoom,
      endZoom: targetZoom,
      startTime: performance.now(),
      duration: 480,
    };
  };

  const selectRow = (row: SolderRow) => {
    setActiveRowKey(row.key);
    setAnimSeq((s) => s + 1);

    const sc = sceneCtxRef.current;
    if (!sc) return;
    sc.animStartMs = performance.now();

    if (row.matchedOnBoard > 0) {
      const onlyBottom = row.bottomDes.length > 0 && row.topDes.length === 0;
      const onlyTop = row.topDes.length > 0 && row.bottomDes.length === 0;
      const curSide: 'top' | 'bottom' = sc.activeCamera.position.y >= 0 ? 'top' : 'bottom';
      if (onlyBottom && curSide === 'top') {
        fitWholeBoard('bottom');
      } else if (onlyTop && curSide === 'bottom') {
        fitWholeBoard('top');
      }
    }
  };

  const advanceToNextUnsoldered = (justCompletedKey: string) => {
    const idx = allRows.findIndex((r) => r.key === justCompletedKey);
    for (let step = 1; step <= allRows.length; step++) {
      const cand = allRows[(idx + step) % allRows.length];
      if (cand.key === justCompletedKey) continue;
      if (!cand.allDone) {
        selectRow(cand);
        return;
      }
    }
  };

  const allRowsRef = useRef(allRows);
  allRowsRef.current = allRows;
  const selectRowRef = useRef(selectRow);
  selectRowRef.current = selectRow;
  const fitWholeBoardRef = useRef(fitWholeBoard);
  fitWholeBoardRef.current = fitWholeBoard;

  // Live SSE listener for Phone Remote Control -> Instant PC 3D Board Sync!
  useEffect(() => {
    const es = new EventSource(`/api/v1/bom/projects/${encodeURIComponent(project.id)}/pcb/events`);
    es.onopen = () => setSseConnected(true);
    es.onerror = () => setSseConnected(false);
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as {
          type?: string;
          bomItemId?: string;
          solderedDesignators?: string[];
          side?: 'top' | 'bottom';
          label?: string;
        };
        if (msg.type === 'connected') {
          setSseConnected(true);
          return;
        }
        if (msg.type === 'select' && msg.bomItemId) {
          const row = allRowsRef.current.find((r) => r.bomItem.id === msg.bomItemId);
          if (row) {
            selectRowRef.current(row);
            onNotify(`手机遥控：${msg.label || row.bomItem.bomName}`);
          }
        } else if ((msg.type === 'solder' || msg.type === 'sync') && Array.isArray(msg.solderedDesignators)) {
          qc.setQueryData<{ asset: BomPcbAssetDTO | null }>(['bom-pcb', project.id], (prev) => {
            if (!prev?.asset) return prev;
            return {
              asset: { ...prev.asset, solderedDesignators: msg.solderedDesignators! },
            };
          });
          qc.invalidateQueries({ queryKey: ['bom-project', project.id] });
          qc.invalidateQueries({ queryKey: ['bom-projects'] });
          qc.invalidateQueries({ queryKey: ['parts'] });
          qc.invalidateQueries({ queryKey: ['stats'] });
          if (msg.type === 'solder' && msg.label) {
            onNotify(`手机同步：${msg.label}`);
          }
        } else if (msg.type === 'flip' && (msg.side === 'top' || msg.side === 'bottom')) {
          fitWholeBoardRef.current(msg.side);
        }
      } catch {
        // ignore malformed SSE chunk
      }
    };
    return () => {
      es.close();
      setSseConnected(false);
    };
  }, [project.id, qc, onNotify]);

  // 1. Initialize WebGLRenderer + Dual Cameras (Ortho & Persp) + Scene + Lighting + Animation Loop
  useEffect(() => {
    const container = stageRef.current;
    if (!container) return;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#aeb6c6');

    const w = Math.max(1, container.clientWidth);
    const h = Math.max(1, container.clientHeight);
    const aspect = w / h;

    const perspCamera = new THREE.PerspectiveCamera(36, aspect, 0.2, 2000);
    perspCamera.position.set(0, 110, 4);

    const orthoHalf = 42;
    const orthoCamera = new THREE.OrthographicCamera(
      -orthoHalf * aspect,
      orthoHalf * aspect,
      orthoHalf,
      -orthoHalf,
      -1000,
      2000
    );
    orthoCamera.position.set(0, 110, 4);

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h);
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const controls = new OrbitControls(orthoCamera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minDistance = 12;
    controls.maxDistance = 420;
    controls.minZoom = 0.45;
    controls.maxZoom = 8;
    controls.maxPolarAngle = Math.PI - 0.015;
    controls.minPolarAngle = 0.015;

    const onControlStart = () => {
      if (sceneCtxRef.current) sceneCtxRef.current.cameraGoal = null;
    };
    controls.addEventListener('start', onControlStart);

    // Bright, balanced top+bottom lighting (eliminates dark shadows on bottom layer & EasyEDA OBJ faces)
    scene.add(new THREE.HemisphereLight(0xffffff, 0xf1f5f9, 1.35));
    const topLight = new THREE.DirectionalLight(0xffffff, 1.05);
    topLight.position.set(45, 130, 55);
    scene.add(topLight);

    const botLight = new THREE.DirectionalLight(0xffffff, 1.0);
    botLight.position.set(-45, -130, -55);
    scene.add(botLight);

    const rimLight = new THREE.DirectionalLight(0xf8fafc, 0.45);
    rimLight.position.set(-60, 70, -70);
    scene.add(rimLight);

    const boardGroup = new THREE.Group();
    const partsGroup = new THREE.Group();
    const model3dGroup = new THREE.Group();
    scene.add(boardGroup);
    scene.add(partsGroup);
    scene.add(model3dGroup);

    sceneCtxRef.current = {
      scene,
      perspCamera,
      orthoCamera,
      activeCamera: orthoCamera,
      projMode: 'ortho',
      orthoHalfHeight: orthoHalf,
      renderer,
      controls,
      boardGroup,
      boardCoreMesh: null,
      topSurfacePlane: null,
      botSurfacePlane: null,
      partsGroup,
      model3dGroup,
      nodes: [],
      cameraGoal: null,
      animStartMs: performance.now(),
      activeKeySet: new Set(),
      solderedKeySet: new Set(),
      displayMode: 'all',
      renderMode: 'pad3d',
      boardWidth: 70,
      boardHeight: 50,
      thickness: 1.6,
      initializedBoardKey: '',
    };

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    let downX = 0;
    let downY = 0;

    const onPointerDown = (e: PointerEvent) => {
      downX = e.clientX;
      downY = e.clientY;
    };

    const onPointerUp = (e: PointerEvent) => {
      const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
      if (moved > 6) return;
      const sc = sceneCtxRef.current;
      if (!sc || sc.nodes.length === 0) return;

      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, sc.activeCamera);

      const hitMeshes = sc.nodes.map((n) => n.hitMesh);
      const hits = raycaster.intersectObjects(hitMeshes, false);
      if (hits.length > 0) {
        const matchedNode = sc.nodes.find((n) => n.hitMesh === hits[0].object);
        if (matchedNode) {
          const desUpper = matchedNode.placement.designator.toUpperCase();
          const row = allRowsRef.current.find((r) =>
            r.designators.some((d) => d.toUpperCase() === desUpper)
          );
          if (row) selectRowRef.current(row);
        }
      }
    };

    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    const ro = new ResizeObserver(() => {
      const cw = Math.max(1, container.clientWidth);
      const ch = Math.max(1, container.clientHeight);
      const asp = cw / ch;
      const sc = sceneCtxRef.current;
      perspCamera.aspect = asp;
      perspCamera.updateProjectionMatrix();
      if (sc) updateOrthoFrustum(asp, sc.boardWidth, sc.boardHeight);
      renderer.setSize(cw, ch);
    });
    ro.observe(container);

    let rafId = 0;
    const animate = (now: number) => {
      rafId = requestAnimationFrame(animate);
      const sc = sceneCtxRef.current;
      if (!sc) return;

      if (sc.cameraGoal) {
        const g = sc.cameraGoal;
        const rawT = Math.min(1, (now - g.startTime) / g.duration);
        const t = easeOutCubic(rawT);
        sc.activeCamera.position.lerpVectors(g.startPos, g.pos, t);
        sc.controls.target.lerpVectors(g.startTarget, g.target, t);
        if (sc.projMode === 'ortho') {
          sc.orthoCamera.zoom = g.startZoom + (g.endZoom - g.startZoom) * t;
          sc.orthoCamera.updateProjectionMatrix();
        }
        if (rawT >= 1) sc.cameraGoal = null;
      }

      const elapsed = now - sc.animStartMs;
      const pulsePhase = (now * 0.0055) % (Math.PI * 2);
      const pulseScale = 1 + Math.sin(pulsePhase) * 0.24;
      const pulseOpacity = 0.65 + Math.sin(pulsePhase) * 0.3;

      for (const node of sc.nodes) {
        const key = node.placement.designator.toUpperCase();
        const isActive = sc.activeKeySet.has(key);
        const isSoldered = sc.solderedKeySet.has(key);

        if (isActive) {
          const delay = node.dropIndex * 45;
          const t = Math.min(1, Math.max(0, (elapsed - delay) / 440));
          const dropOffset = (1 - easeOutBounceLite(t)) * 10;
          node.modelWrap.position.y = node.signY * dropOffset;

          node.cageMesh.visible = sc.renderMode === 'model3d';
          if (node.cageMesh.visible) {
            node.cageMesh.position.y = node.signY * (node.specH / 2 + 0.12 + dropOffset * 0.6);
            (node.cageMesh.material as THREE.MeshBasicMaterial).opacity =
              0.38 + Math.sin(pulsePhase) * 0.16;
          }

          node.ringMesh.visible = true;
          node.ringMesh.scale.set(pulseScale, pulseScale, 1);
          (node.ringMesh.material as THREE.MeshBasicMaterial).opacity = pulseOpacity;

          node.labelSprite.visible = true;
          node.labelSprite.position.y =
            node.signY * (node.specH + 3.4 + dropOffset * 0.4 + Math.sin(pulsePhase) * 0.25);

          node.padGlowMesh.visible = true;
          (node.padGlowMesh.material as THREE.MeshBasicMaterial).color.setHex(0x06f0d8);
          (node.padGlowMesh.material as THREE.MeshBasicMaterial).opacity =
            0.5 + Math.sin(pulsePhase) * 0.22;
        } else {
          node.modelWrap.position.y = 0;
          node.cageMesh.visible = false;
          node.ringMesh.visible = false;
          node.labelSprite.visible = false;

          node.padGlowMesh.visible = isSoldered && sc.displayMode !== 'hide_done';
          if (node.padGlowMesh.visible) {
            (node.padGlowMesh.material as THREE.MeshBasicMaterial).color.setHex(0x22c55e);
            (node.padGlowMesh.material as THREE.MeshBasicMaterial).opacity = 0.28;
          }
        }
      }

      controls.update();
      renderer.render(scene, sc.activeCamera);
    };
    rafId = requestAnimationFrame(animate);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      controls.removeEventListener('start', onControlStart);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      controls.dispose();
      disposeObject3D(scene);
      renderer.dispose();
      sceneCtxRef.current = null;
    };
  }, []);

  // Swap Orthographic vs Perspective camera cleanly keeping current orientation
  useEffect(() => {
    const sc = sceneCtxRef.current;
    if (!sc || sc.projMode === projMode) return;
    const prevCam = sc.activeCamera;
    const nextCam = projMode === 'ortho' ? sc.orthoCamera : sc.perspCamera;
    nextCam.position.copy(prevCam.position);
    nextCam.up.copy(prevCam.up);
    if (projMode === 'ortho') {
      const container = stageRef.current;
      const asp = container ? Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight) : 1.4;
      updateOrthoFrustum(asp, sc.boardWidth, sc.boardHeight);
      sc.orthoCamera.zoom = 1;
      sc.orthoCamera.updateProjectionMatrix();
    }
    sc.projMode = projMode;
    sc.activeCamera = nextCam;
    sc.controls.object = nextCam;
    sc.controls.update();
  }, [projMode]);

  // 2. Rebuild PCB Slab & Textures + Fit Whole Board
  useEffect(() => {
    const sc = sceneCtxRef.current;
    if (!sc) return;

    let cancelled = false;
    sc.boardWidth = boardMeta.boardWidth;
    sc.boardHeight = boardMeta.boardHeight;
    sc.thickness = boardMeta.thickness;

    const container = stageRef.current;
    if (container) {
      updateOrthoFrustum(
        Math.max(1, container.clientWidth) / Math.max(1, container.clientHeight),
        boardMeta.boardWidth,
        boardMeta.boardHeight
      );
    }

    const boardKey = `${project.id}:${boardMeta.boardWidth}:${boardMeta.boardHeight}:${isDemoMode}`;
    if (sc.initializedBoardKey !== boardKey) {
      sc.initializedBoardKey = boardKey;
      fitWholeBoard('top', 0.03, true);
    }

    const pal = SOLDER_MASK_PALETTE[localMask];

    const buildBoard = async () => {
      let topTex: THREE.CanvasTexture;
      let bottomTex: THREE.CanvasTexture;
      const hasGerber = Boolean(!isDemoMode && asset?.topSvgUrl && asset?.bottomSvgUrl);

      if (hasGerber && asset) {
        try {
          [topTex, bottomTex] = await Promise.all([
            renderGerberSvgTexture(asset.topSvgUrl, localMask, 2560),
            renderGerberSvgTexture(asset.bottomSvgUrl, localMask, 2560),
          ]);
        } catch {
          topTex = buildProceduralPcbTexture(
            boardMeta.boardWidth,
            boardMeta.boardHeight,
            boardMeta.boardMinX,
            boardMeta.boardMinY,
            boardMeta.placements,
            'top',
            localMask
          );
          bottomTex = buildProceduralPcbTexture(
            boardMeta.boardWidth,
            boardMeta.boardHeight,
            boardMeta.boardMinX,
            boardMeta.boardMinY,
            boardMeta.placements,
            'bottom',
            localMask
          );
        }
      } else {
        topTex = buildProceduralPcbTexture(
          boardMeta.boardWidth,
          boardMeta.boardHeight,
          boardMeta.boardMinX,
          boardMeta.boardMinY,
          boardMeta.placements,
          'top',
          localMask
        );
        bottomTex = buildProceduralPcbTexture(
          boardMeta.boardWidth,
          boardMeta.boardHeight,
          boardMeta.boardMinX,
          boardMeta.boardMinY,
          boardMeta.placements,
          'bottom',
          localMask
        );
      }

      if (cancelled) {
        topTex.dispose();
        bottomTex.dispose();
        return;
      }

      while (sc.boardGroup.children.length > 0) {
        const c = sc.boardGroup.children[0];
        sc.boardGroup.remove(c);
        disposeObject3D(c);
      }

      const edgeMat = new THREE.MeshStandardMaterial({
        color: pal.edgeHex,
        roughness: 0.72,
        metalness: 0.08,
      });
      const topMat = new THREE.MeshStandardMaterial({
        map: topTex,
        roughness: 0.36,
        metalness: 0.12,
        transparent: true,
        alphaTest: 0.12,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });
      const botMat = new THREE.MeshStandardMaterial({
        map: bottomTex,
        roughness: 0.36,
        metalness: 0.12,
        transparent: true,
        alphaTest: 0.12,
        polygonOffset: true,
        polygonOffsetFactor: -1,
        polygonOffsetUnits: -1,
      });

      const boardGeo = new THREE.BoxGeometry(
        boardMeta.boardWidth,
        boardMeta.thickness,
        boardMeta.boardHeight
      );
      const boardCore = new THREE.Mesh(boardGeo, edgeMat);
      boardCore.visible = renderMode === 'pad3d';
      sc.boardGroup.add(boardCore);
      sc.boardCoreMesh = boardCore;

      const topY =
        renderMode === 'model3d' && modelSurfaceY
          ? modelSurfaceY.topY + 0.025
          : boardMeta.thickness / 2 + 0.008;
      const botY =
        renderMode === 'model3d' && modelSurfaceY
          ? modelSurfaceY.botY - 0.025
          : -(boardMeta.thickness / 2 + 0.008);

      const topPlane = new THREE.Mesh(
        new THREE.PlaneGeometry(boardMeta.boardWidth, boardMeta.boardHeight),
        topMat
      );
      topPlane.rotation.x = -Math.PI / 2;
      topPlane.position.y = topY;
      topPlane.visible = renderMode === 'pad3d' || hasGerber;
      sc.boardGroup.add(topPlane);
      sc.topSurfacePlane = topPlane;

      const botPlane = new THREE.Mesh(
        new THREE.PlaneGeometry(boardMeta.boardWidth, boardMeta.boardHeight),
        botMat
      );
      botPlane.rotation.order = 'ZYX';
      botPlane.rotation.set(-Math.PI / 2, 0, Math.PI);
      botPlane.position.y = botY;
      botPlane.visible = renderMode === 'pad3d' || hasGerber;
      sc.boardGroup.add(botPlane);
      sc.botSurfacePlane = botPlane;

      sc.boardGroup.visible = true;
    };

    buildBoard();
    return () => {
      cancelled = true;
    };
  }, [
    project.id,
    boardMeta.boardWidth,
    boardMeta.boardHeight,
    boardMeta.boardMinX,
    boardMeta.boardMinY,
    boardMeta.thickness,
    boardMeta.placements,
    asset?.topSvgUrl,
    asset?.bottomSvgUrl,
    isDemoMode,
    localMask,
    renderMode,
    modelSurfaceY,
  ]);

  // 3. Load Optional Uploaded 3D Model (OBJ+MTL or GLB) with BagScan-inspired double-sided shading upgrade
  useEffect(() => {
    const sc = sceneCtxRef.current;
    if (!sc) return;

    const clearModel = () => {
      while (sc.model3dGroup.children.length > 0) {
        const c = sc.model3dGroup.children[0];
        sc.model3dGroup.remove(c);
        disposeObject3D(c);
      }
    };

    if (!asset?.model3dUrl) {
      clearModel();
      return;
    }

    let cancelled = false;
    setModelLoading(true);
    clearModel();

    const loadModel = async () => {
      try {
        let loadedObj: THREE.Object3D;
        if (asset.model3dFormat === 'glb') {
          const gltf = await new GLTFLoader().loadAsync(asset.model3dUrl);
          loadedObj = gltf.scene;
        } else {
          const objLoader = new OBJLoader();
          if (asset.model3dMtlUrl) {
            const mtlLoader = new MTLLoader();
            const baseDir = asset.model3dMtlUrl.slice(0, asset.model3dMtlUrl.lastIndexOf('/') + 1);
            mtlLoader.setResourcePath(baseDir);
            const materials = await mtlLoader.loadAsync(asset.model3dMtlUrl);
            materials.preload();
            objLoader.setMaterials(materials);
          }
          loadedObj = await objLoader.loadAsync(asset.model3dUrl);
          upgradeEasyEdaObjMaterials(loadedObj);
        }

        if (cancelled) {
          disposeObject3D(loadedObj);
          return;
        }

        const box = new THREE.Box3().setFromObject(loadedObj);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());

        const wrapper = new THREE.Group();
        const inner = new THREE.Group();

        const isEasyEdaNative =
          asset.model3dFormat === 'obj' &&
          size.x > boardMeta.boardWidth * 0.7 &&
          size.x < boardMeta.boardWidth * 1.6 &&
          size.y > boardMeta.boardHeight * 0.7 &&
          size.y < boardMeta.boardHeight * 1.6 &&
          Math.abs(box.min.x - boardMeta.boardMinX) < 25 &&
          Math.abs(box.min.y - boardMeta.boardMinY) < 25 &&
          box.min.z <= 0.5 &&
          box.max.z >= -0.5;

        if (isEasyEdaNative) {
          inner.add(loadedObj);
          inner.rotation.x = -Math.PI / 2;
          inner.position.set(
            -(boardMeta.boardMinX + boardMeta.boardWidth / 2),
            boardMeta.thickness / 2,
            boardMeta.boardMinY + boardMeta.boardHeight / 2
          );
        } else {
          loadedObj.position.sub(center);
          inner.add(loadedObj);
          if (size.z > 0 && size.z < size.x * 0.55 && size.z < size.y * 0.55) {
            inner.rotation.x = -Math.PI / 2;
          }
          const normBox = new THREE.Box3().setFromObject(inner);
          const normSize = normBox.getSize(new THREE.Vector3());
          const maxBoardSpan = Math.max(boardMeta.boardWidth, boardMeta.boardHeight);
          const maxModelSpan = Math.max(normSize.x, normSize.z, 0.001);
          inner.scale.setScalar(maxBoardSpan / maxModelSpan);
        }

        wrapper.add(inner);
        sc.model3dGroup.add(wrapper);

        wrapper.updateMatrixWorld(true);
        let detectedTopY = boardMeta.thickness / 2;
        let detectedBotY = -(boardMeta.thickness / 2);
        let foundSubstrate = false;

        if (isEasyEdaNative) {
          detectedBotY = -(boardMeta.thickness / 2 + 0.165);
          wrapper.traverse((child) => {
            const mesh = child as THREE.Mesh;
            if (!mesh.isMesh || !mesh.geometry) return;
            const mBox = new THREE.Box3().setFromObject(mesh);
            const mSize = mBox.getSize(new THREE.Vector3());
            if (
              mSize.x >= boardMeta.boardWidth * 0.8 &&
              mSize.z >= boardMeta.boardHeight * 0.8 &&
              mSize.y >= 0.4 &&
              mSize.y <= 4.5
            ) {
              detectedTopY = mBox.max.y;
              detectedBotY = mBox.min.y;
              foundSubstrate = true;
            }
          });
          if (!foundSubstrate) {
            wrapper.traverse((child) => {
              const mesh = child as THREE.Mesh;
              if (!mesh.isMesh || !mesh.geometry) return;
              const posAttr = mesh.geometry.getAttribute('position');
              if (!posAttr) return;
              const v = new THREE.Vector3();
              let minEdgeY = Infinity;
              let maxEdgeY = -Infinity;
              for (let i = 0; i < posAttr.count; i++) {
                v.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
                if (
                  Math.abs(v.x) > boardMeta.boardWidth * 0.48 &&
                  Math.abs(v.z) < boardMeta.boardHeight * 0.48 &&
                  v.y > -3 &&
                  v.y < 3
                ) {
                  if (v.y < minEdgeY) minEdgeY = v.y;
                  if (v.y > maxEdgeY) maxEdgeY = v.y;
                }
              }
              if (minEdgeY < maxEdgeY && maxEdgeY - minEdgeY >= 0.4 && maxEdgeY - minEdgeY <= 4.0) {
                detectedTopY = maxEdgeY;
                detectedBotY = minEdgeY;
              }
            });
          }
        }
        setModelSurfaceY({ topY: detectedTopY, botY: detectedBotY });
      } catch (e) {
        if (!cancelled) onNotify(`3D 模型加载失败: ${(e as Error).message}`, 'error');
      } finally {
        if (!cancelled) setModelLoading(false);
      }
    };

    loadModel();
    return () => {
      cancelled = true;
    };
  }, [
    asset?.model3dUrl,
    asset?.model3dMtlUrl,
    asset?.model3dFormat,
    boardMeta.boardWidth,
    boardMeta.boardHeight,
    boardMeta.boardMinX,
    boardMeta.boardMinY,
    boardMeta.thickness,
  ]);

  useEffect(() => {
    const sc = sceneCtxRef.current;
    if (!sc) return;
    sc.renderMode = renderMode;
    const hasGerber = Boolean(!isDemoMode && asset?.topSvgUrl && asset?.bottomSvgUrl);
    if (sc.boardCoreMesh) sc.boardCoreMesh.visible = renderMode === 'pad3d';
    if (sc.topSurfacePlane) sc.topSurfacePlane.visible = renderMode === 'pad3d' || hasGerber;
    if (sc.botSurfacePlane) sc.botSurfacePlane.visible = renderMode === 'pad3d' || hasGerber;
    sc.boardGroup.visible = true;
    sc.model3dGroup.visible = renderMode === 'model3d' && Boolean(asset?.model3dUrl);

    const off = asset?.model3dOffset ?? DEFAULT_OFFSET;
    sc.model3dGroup.position.set(off.dx, off.dy, off.dz);
    sc.model3dGroup.rotation.set(
      (off.rotX * Math.PI) / 180,
      (off.rotY * Math.PI) / 180,
      (off.rotZ * Math.PI) / 180
    );
    sc.model3dGroup.scale.setScalar(off.scale || 1);

    for (const node of sc.nodes) {
      node.modelWrap.visible = renderMode === 'pad3d';
    }
  }, [renderMode, asset?.model3dUrl, asset?.model3dOffset, asset?.topSvgUrl, asset?.bottomSvgUrl, isDemoMode]);

  // 4. Rebuild Placement Nodes
  useEffect(() => {
    const sc = sceneCtxRef.current;
    if (!sc) return;

    while (sc.partsGroup.children.length > 0) {
      const c = sc.partsGroup.children[0];
      sc.partsGroup.remove(c);
      disposeObject3D(c);
    }

    const halfW = boardMeta.boardWidth / 2;
    const halfH = boardMeta.boardHeight / 2;
    const halfT = boardMeta.thickness / 2;

    const nodes: PlacementNode[] = [];
    let activeDropIdx = 0;

    for (const p of boardMeta.placements) {
      const key = p.designator.toUpperCase();
      const bomItem = desToBomMap.get(key) ?? null;
      const spec = inferFootprintSpec(
        p.designator,
        p.pkg || bomItem?.bomPkg || '',
        p.name || bomItem?.bomName || ''
      );

      const isActive = activeDesignatorSet.has(key);
      const isSoldered = solderedSet.has(key);
      const hiddenByFilter =
        !isActive &&
        ((displayMode === 'hide_done' && isSoldered) ||
          (displayMode === 'only_done' && !isSoldered));

      const state: 'pending' | 'active' | 'soldered' = isActive
        ? 'active'
        : isSoldered
          ? 'soldered'
          : 'pending';

      const sceneX = p.x - boardMeta.boardMinX - halfW;
      const sceneZ = -(p.y - boardMeta.boardMinY - halfH);
      const signY = p.layer === 'bottom' ? -1 : 1;
      const baseY =
        renderMode === 'model3d' && modelSurfaceY
          ? p.layer === 'bottom'
            ? modelSurfaceY.botY - 0.06
            : modelSurfaceY.topY + 0.06
          : signY * (halfT + 0.04);

      const root = new THREE.Group();
      root.position.set(sceneX, baseY, sceneZ);

      const modelWrap = new THREE.Group();
      if (!hiddenByFilter) {
        const mesh = buildComponentMesh(spec, state);
        mesh.rotation.y = (p.rotation * Math.PI) / 180;
        if (p.layer === 'bottom') mesh.rotation.z = Math.PI;
        modelWrap.add(mesh);
      }
      modelWrap.visible = renderMode === 'pad3d' && !hiddenByFilter;
      root.add(modelWrap);

      const cageGeo = new THREE.BoxGeometry(
        Math.max(1.8, spec.w * 1.15),
        Math.max(1.1, spec.h * 1.12),
        Math.max(1.4, spec.d * 1.15)
      );
      const cageMat = new THREE.MeshBasicMaterial({
        color: 0x06f0d8,
        transparent: true,
        opacity: 0.44,
        depthWrite: false,
      });
      const cageMesh = new THREE.Mesh(cageGeo, cageMat);
      cageMesh.rotation.y = (p.rotation * Math.PI) / 180;
      cageMesh.position.y = signY * (Math.max(1.1, spec.h * 1.12) / 2 + 0.06);
      cageMesh.visible = isActive && renderMode === 'model3d';
      cageMesh.renderOrder = 25;
      root.add(cageMesh);

      const minRingR = Math.max(2.1, Math.hypot(spec.w, spec.d) * 0.64);
      const ringGeo = new THREE.RingGeometry(minRingR, minRingR + Math.max(0.55, minRingR * 0.2), 32);
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0x06f0d8,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.94,
        depthWrite: false,
      });
      const ringMesh = new THREE.Mesh(ringGeo, ringMat);
      ringMesh.rotation.x = -Math.PI / 2;
      ringMesh.position.y = signY * 0.12;
      ringMesh.visible = isActive;
      ringMesh.renderOrder = 30;
      root.add(ringMesh);

      const padGlowGeo = new THREE.PlaneGeometry(
        Math.max(2.2, spec.w * 1.35),
        Math.max(1.8, spec.d * 1.35)
      );
      const padGlowMat = new THREE.MeshBasicMaterial({
        color: isActive ? 0x06f0d8 : 0x22c55e,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: isActive ? 0.58 : 0.28,
        depthWrite: false,
      });
      const padGlowMesh = new THREE.Mesh(padGlowGeo, padGlowMat);
      padGlowMesh.rotation.x = -Math.PI / 2;
      padGlowMesh.rotation.z = (p.rotation * Math.PI) / 180;
      padGlowMesh.position.y = signY * 0.06;
      padGlowMesh.visible = isActive || (isSoldered && displayMode !== 'hide_done');
      padGlowMesh.renderOrder = 20;
      root.add(padGlowMesh);

      const labelSprite = buildDesignatorSprite(p.designator);
      labelSprite.position.set(0, signY * (spec.h + 3.4), 0);
      labelSprite.visible = isActive;
      root.add(labelSprite);

      const hitW = Math.max(2.8, spec.w * 1.35);
      const hitD = Math.max(2.8, spec.d * 1.35);
      const hitH = Math.max(2.2, spec.h + 0.8);
      const hitMesh = new THREE.Mesh(
        new THREE.BoxGeometry(hitW, hitH, hitD),
        new THREE.MeshBasicMaterial({ visible: false })
      );
      hitMesh.position.y = signY * (hitH / 2);
      root.add(hitMesh);

      sc.partsGroup.add(root);

      nodes.push({
        placement: p,
        bomItemId: bomItem?.id ?? null,
        sceneX,
        sceneZ,
        baseY,
        signY,
        specW: spec.w,
        specD: spec.d,
        specH: spec.h,
        root,
        modelWrap,
        cageMesh,
        ringMesh,
        padGlowMesh,
        labelSprite,
        hitMesh,
        dropIndex: isActive ? activeDropIdx++ : 0,
      });
    }

    sc.nodes = nodes;
    sc.activeKeySet = new Set(activeDesignatorSet);
    sc.solderedKeySet = new Set(solderedSet);
    sc.displayMode = displayMode;
    sc.animStartMs = performance.now();
  }, [
    boardMeta,
    desToBomMap,
    activeDesignatorSet,
    solderedSet,
    renderMode,
    displayMode,
    animSeq,
    modelSurfaceY,
  ]);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (scanModalOpen || remoteModalOpen) return;
      if (!filteredRows.length) return;

      const idx = filteredRows.findIndex((r) => r.key === activeRowKey);
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') {
        e.preventDefault();
        const next = filteredRows[(idx + 1) % filteredRows.length];
        if (next) selectRow(next);
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') {
        e.preventDefault();
        const prev = filteredRows[(idx - 1 + filteredRows.length) % filteredRows.length];
        if (prev) selectRow(prev);
      } else if (e.key === ' ') {
        e.preventDefault();
        setAnimSeq((s) => s + 1);
      } else if (e.key === 'Escape') {
        fitWholeBoard(boardSide);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [filteredRows, activeRowKey, boardSide, scanModalOpen, remoteModalOpen]);

  const activeIdx = activeRow ? filteredRows.findIndex((r) => r.key === activeRow.key) : -1;
  const pct = totalDesignators > 0 ? Math.round((totalSolderedCount / totalDesignators) * 100) : 0;

  // Count already-soldered matched designators that still have un-issued BOM quantity (for one-click catch-up)
  const pendingSyncCount = useMemo(() => {
    let cnt = 0;
    for (const item of project.items) {
      if (!item.matchedPartId || !item.matchedPart || item.matchedPart.qty <= 0) continue;
      const itemDes = Array.from(
        new Set(
          item.designators
            .split(/[,，\s]+/)
            .map((s) => s.trim().toUpperCase())
            .filter(Boolean)
        )
      );
      let sCnt = 0;
      for (const d of itemDes) {
        if (solderedSet.has(d)) sCnt++;
      }
      const needQty = item.perBoard * project.boardQty;
      const target = Math.min(needQty, sCnt);
      if (target > item.issuedQty) {
        cnt += Math.min(target - item.issuedQty, item.matchedPart.qty);
      }
    }
    return cnt;
  }, [project.items, project.boardQty, solderedSet]);

  const toggleDesignators = (desList: string[], soldered: boolean) => {
    if (!desList.length) return;
    updatePcbMut.mutate({ toggleDesignators: desList, soldered, autoIssue });
  };

  const handleMaskChange = (color: PcbSolderMaskColor) => {
    setLocalMask(color);
    updatePcbMut.mutate({ solderMask: color });
  };

  const curOffset = asset?.model3dOffset ?? DEFAULT_OFFSET;
  const patchOffset = (patch: Partial<PcbModel3dOffset>) => {
    updatePcbMut.mutate({ model3dOffset: patch });
  };

  const handleFilesDrop = (files: FileList | File[]) => {
    const arr = Array.from(files);
    if (arr.length > 0) autoUploadMut.mutate(arr);
  };

  return (
    <div
      className="space-y-2.5 relative"
      onDragOver={(e) => {
        e.preventDefault();
        if (!dragOver) setDragOver(true);
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDragOver(false);
      }}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (e.dataTransfer?.files?.length) {
          handleFilesDrop(e.dataTransfer.files);
        }
      }}
    >
      {/* Drag-and-Drop Overlay */}
      {dragOver && (
        <div
          onDragLeave={() => setDragOver(false)}
          className="absolute inset-0 z-40 rounded border-2 border-dashed border-[var(--primary)] bg-[var(--card)]/90 flex flex-col items-center justify-center gap-2 text-sm font-medium text-[var(--primary)]"
        >
          <Upload className="w-7 h-7" />
          <span>松开一次性导入（自动识别 Gerber ZIP / 坐标文件 / 3D OBJ 模型）</span>
        </div>
      )}

      {/* Multi-file Auto-Detect Input */}
      <input
        ref={autoUploadRef}
        type="file"
        multiple
        accept=".zip,.csv,.xlsx,.xls,.tsv,.obj,.glb,.gltf"
        className="hidden"
        onChange={(e) => {
          if (e.target.files?.length) handleFilesDrop(e.target.files);
          e.target.value = '';
        }}
      />

      {/* Top Toolbar */}
      <div className="px-3 py-2 bg-[var(--card)] border border-[var(--border)] rounded flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={autoUploadMut.isPending}
            onClick={() => autoUploadRef.current?.click()}
            className="px-2.5 py-1 rounded bg-[var(--primary)] text-[var(--primary-fg)] font-medium flex items-center gap-1 cursor-pointer hover:opacity-90 disabled:opacity-50"
            title="支持多选或直接拖入 Gerber ZIP + 坐标文件 + 3D 模型"
          >
            <Upload className="w-3.5 h-3.5" />
            <span>{autoUploadMut.isPending ? '解析中…' : '导入 PCB 文件'}</span>
          </button>

          {/* Compact Loaded File Status */}
          <div className="flex items-center gap-1.5 font-mono text-[11px] text-[var(--muted)]">
            <span className={asset?.cplFilename ? 'text-[var(--success)]' : ''}>
              {asset?.cplFilename ? `✓坐标(${asset.placements.length})` : '○坐标'}
            </span>
            <span className={asset?.topSvgUrl ? 'text-[var(--success)]' : ''}>
              {asset?.topSvgUrl ? '✓Gerber' : '○Gerber'}
            </span>
            <span className={asset?.model3dUrl ? 'text-[var(--primary)]' : ''}>
              {asset?.model3dUrl ? `✓${asset.model3dFormat.toUpperCase()}` : '○3D模型'}
            </span>
          </div>

          {asset && (asset.cplFilename || asset.topSvgUrl || asset.model3dUrl) && (
            <button
              type="button"
              onClick={() => {
                if (confirm('清除本项目已上传的 PCB 文件？')) deletePcbMut.mutate('all');
              }}
              className="p-1 text-[var(--muted)] hover:text-[var(--error)] cursor-pointer"
              title="清除 PCB 文件"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}

          <span className="text-[var(--border)]">|</span>

          {/* Scan-to-Highlight + Phone Remote Control */}
          <button
            type="button"
            onClick={() => setScanModalOpen(true)}
            className="px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] flex items-center gap-1 cursor-pointer"
            title="扫立创料袋码或自印标签，直接亮出要焊位号"
          >
            <ScanLine className="w-3.5 h-3.5 text-[var(--primary)]" />
            <span>扫码亮板</span>
          </button>

          <button
            type="button"
            onClick={() => setRemoteModalOpen(true)}
            className="px-2.5 py-1 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] flex items-center gap-1 cursor-pointer"
            title="手机扫码当无线扫码枪，实时遥控电脑大屏亮板"
          >
            <Smartphone className="w-3.5 h-3.5 text-[var(--primary)]" />
            <span>手机遥控</span>
            {sseConnected && (
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--success)]" title="实时同步已就绪" />
            )}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {/* Display Mode */}
          <div className="flex items-center gap-2 text-[var(--muted)]">
            {(
              [
                ['all', '显示全部'],
                ['hide_done', '隐藏已焊'],
                ['only_done', '仅看已焊'],
              ] as const
            ).map(([k, lbl]) => (
              <label key={k} className="inline-flex items-center gap-1 cursor-pointer select-none">
                <input
                  type="radio"
                  name="pcb-display-mode"
                  checked={displayMode === k}
                  onChange={() => setDisplayMode(k)}
                  className="accent-[var(--primary)] cursor-pointer"
                />
                <span className={displayMode === k ? 'text-[var(--fg)] font-medium' : ''}>
                  {lbl}
                </span>
              </label>
            ))}
          </div>

          {/* 3D Model vs Pad 3D toggle */}
          {asset?.model3dUrl && (
            <div className="inline-flex rounded border border-[var(--border)] overflow-hidden">
              <button
                type="button"
                onClick={() => setRenderMode('pad3d')}
                className={`px-2 py-1 cursor-pointer ${
                  renderMode === 'pad3d'
                    ? 'bg-[var(--primary)] text-[var(--primary-fg)] font-medium'
                    : 'bg-[var(--bg)] text-[var(--muted)]'
                }`}
              >
                简图
              </button>
              <button
                type="button"
                onClick={() => setRenderMode('model3d')}
                className={`px-2 py-1 cursor-pointer ${
                  renderMode === 'model3d'
                    ? 'bg-[var(--primary)] text-[var(--primary-fg)] font-medium'
                    : 'bg-[var(--bg)] text-[var(--muted)]'
                }`}
              >
                真 3D
              </button>
            </div>
          )}

          {/* Ortho vs Perspective camera toggle */}
          <div className="inline-flex rounded border border-[var(--border)] overflow-hidden">
            <button
              type="button"
              onClick={() => setProjMode('ortho')}
              className={`px-2 py-1 cursor-pointer ${
                projMode === 'ortho'
                  ? 'bg-[var(--primary)] text-[var(--primary-fg)] font-medium'
                  : 'bg-[var(--bg)] text-[var(--muted)]'
              }`}
              title="正交俯视（无透视变形）"
            >
              正交
            </button>
            <button
              type="button"
              onClick={() => setProjMode('persp')}
              className={`px-2 py-1 cursor-pointer ${
                projMode === 'persp'
                  ? 'bg-[var(--primary)] text-[var(--primary-fg)] font-medium'
                  : 'bg-[var(--bg)] text-[var(--muted)]'
              }`}
              title="3D 透视视角"
            >
              透视
            </button>
          </div>

          {renderMode === 'model3d' && asset?.model3dUrl && (
            <button
              type="button"
              onClick={() => setShowAlignPanel((v) => !v)}
              className={`px-2 py-1 rounded border flex items-center gap-1 cursor-pointer ${
                showAlignPanel
                  ? 'border-[var(--primary)] text-[var(--primary)]'
                  : 'border-[var(--border)] text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              <SlidersHorizontal className="w-3 h-3" />
              <span>对齐</span>
            </button>
          )}

          {/* Top / Bottom Layer Switch */}
          <div className="inline-flex rounded border border-[var(--border)] overflow-hidden">
            <button
              type="button"
              onClick={() => fitWholeBoard('top')}
              className={`px-2.5 py-1 cursor-pointer ${
                boardSide === 'top'
                  ? 'bg-[var(--primary)] text-[var(--primary-fg)] font-medium'
                  : 'bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              顶层
            </button>
            <button
              type="button"
              onClick={() => fitWholeBoard('bottom')}
              className={`px-2.5 py-1 cursor-pointer ${
                boardSide === 'bottom'
                  ? 'bg-[var(--primary)] text-[var(--primary-fg)] font-medium'
                  : 'bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--fg)]'
              }`}
            >
              底层
            </button>
          </div>
        </div>
      </div>

      {/* Optional 3D Model Alignment Fine-Tune Strip */}
      {showAlignPanel && renderMode === 'model3d' && asset?.model3dUrl && (
        <div className="px-3.5 py-2 bg-[var(--card)] border border-[var(--border)] rounded flex flex-wrap items-center gap-3 text-xs font-mono">
          <span className="font-sans text-[var(--muted)]">模型对齐</span>
          {(
            [
              ['dx', 'X(mm)', 0.5],
              ['dy', 'Y(mm)', 0.5],
              ['dz', 'Z(mm)', 0.5],
              ['rotZ', '旋转°', 90],
              ['scale', '缩放', 0.05],
            ] as const
          ).map(([key, label, step]) => (
            <label key={key} className="inline-flex items-center gap-1">
              <span className="text-[var(--muted)]">{label}</span>
              <input
                type="number"
                step={step}
                value={curOffset[key]}
                onChange={(e) => {
                  const v = Number(e.target.value);
                  if (Number.isFinite(v)) patchOffset({ [key]: v });
                }}
                className="w-16 px-1.5 py-0.5 rounded bg-[var(--bg)] border border-[var(--border)] text-xs"
              />
            </label>
          ))}
          <button
            type="button"
            onClick={() => patchOffset({ rotX: (curOffset.rotX + 90) % 360 })}
            className="px-2 py-0.5 rounded border border-[var(--border)] font-sans hover-surface cursor-pointer"
          >
            翻转 X +90°
          </button>
          <button
            type="button"
            onClick={() => patchOffset({ rotY: (curOffset.rotY + 90) % 360 })}
            className="px-2 py-0.5 rounded border border-[var(--border)] font-sans hover-surface cursor-pointer"
          >
            水平旋转 +90°
          </button>
          <button
            type="button"
            onClick={() => patchOffset(DEFAULT_OFFSET)}
            className="px-2 py-0.5 text-[var(--muted)] hover:text-[var(--fg)] font-sans hover:underline cursor-pointer"
          >
            重置
          </button>
        </div>
      )}

      {/* Main Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-[360px_1fr] gap-3 items-stretch">
        {/* Left Panel: Grouped / Single Designator List */}
        <div className="bg-[var(--card)] border border-[var(--border)] rounded flex flex-col overflow-hidden h-[360px] lg:h-[640px]">
          <div className="grid grid-cols-2 border-b border-[var(--border)] text-xs shrink-0">
            {(
              [
                ['grouped', '位号聚合'],
                ['single', '位号不聚合'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setGroupMode(k)}
                className={`py-2 font-medium cursor-pointer border-b-2 transition ${
                  groupMode === k
                    ? 'border-[var(--primary)] text-[var(--fg)] bg-[var(--card)]'
                    : 'border-transparent text-[var(--muted)] bg-[var(--bg)] hover:text-[var(--fg)]'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <div className="p-2.5 border-b border-[var(--border)] space-y-2 shrink-0">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="text-[var(--muted)]">
                已焊{' '}
                <strong className="font-mono text-[var(--fg)]">
                  {totalSolderedCount}/{totalDesignators}
                </strong>{' '}
                <span className="font-mono">({pct}%)</span>
              </span>
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-[var(--muted)]">单击选 · 双击放大</span>
                {totalSolderedCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      if (confirm('重置本项目全部焊接标记？（不会撤销已出库记录）')) {
                        updatePcbMut.mutate({ clearSoldered: true });
                      }
                    }}
                    className="text-[var(--muted)] hover:text-[var(--error)] hover:underline cursor-pointer"
                  >
                    重置
                  </button>
                )}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 text-xs">
              <label className="inline-flex items-center gap-1.5 text-[var(--muted)] hover:text-[var(--fg)] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={autoIssue}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setAutoIssue(next);
                    try {
                      localStorage.setItem('partdesk_3d_auto_issue', next ? '1' : '0');
                    } catch {
                      // ignore storage errors
                    }
                  }}
                  className="accent-[var(--primary)] cursor-pointer"
                />
                <span>焊接自动出库</span>
              </label>
              {pendingSyncCount > 0 && (
                <button
                  type="button"
                  disabled={syncIssueMut.isPending}
                  onClick={() => syncIssueMut.mutate()}
                  className="px-2 py-0.5 rounded bg-[var(--primary)] text-[var(--primary-fg)] text-[11px] font-medium hover:opacity-90 disabled:opacity-50 cursor-pointer"
                  title="把此前已标记焊接但尚未扣库的器件一次性补扣出库"
                >
                  {syncIssueMut.isPending ? '补扣中…' : `补扣已焊 (${pendingSyncCount})`}
                </button>
              )}
            </div>

            <div className="relative">
              <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)]" />
              <input
                value={listQuery}
                onChange={(e) => setListQuery(e.target.value)}
                placeholder="搜位号、器件、封装、位置…"
                className="w-full pl-8 pr-6 py-1 rounded bg-[var(--bg)] border border-[var(--border)] text-xs focus:outline-none focus:border-[var(--primary)]"
              />
              {listQuery && (
                <button
                  type="button"
                  onClick={() => setListQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--muted)] cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>
          </div>

          <div className="px-2.5 py-1.5 bg-[var(--bg)] border-b border-[var(--border)] grid grid-cols-[24px_1fr_auto] gap-2 text-[11px] text-[var(--muted)] font-medium shrink-0">
            <span>焊</span>
            <span>位号 / 器件 / 收纳位置</span>
            <span>封装</span>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-[var(--border)]">
            {filteredRows.length === 0 ? (
              <div className="p-8 text-center text-xs text-[var(--muted)]">暂无器件</div>
            ) : (
              filteredRows.map((row) => {
                const isSelected = row.key === activeRowKey;
                return (
                  <div
                    key={row.key}
                    ref={(el) => {
                      if (el) rowRefs.current.set(row.key, el);
                      else rowRefs.current.delete(row.key);
                    }}
                    onClick={() => selectRow(row)}
                    onDoubleClick={() => {
                      selectRow(row);
                      zoomToDesignators(row.designators);
                    }}
                    className={`px-2.5 py-2 grid grid-cols-[24px_1fr_auto] gap-2 items-start cursor-pointer transition text-xs border-l-2 ${
                      isSelected
                        ? 'bg-[var(--bg)] border-l-[var(--primary)]'
                        : 'border-l-transparent hover-surface'
                    } ${row.allDone && !isSelected ? 'opacity-55' : ''}`}
                  >
                    <label
                      onClick={(e) => e.stopPropagation()}
                      className="pt-0.5 cursor-pointer"
                      title={row.allDone ? '取消已焊' : '标记已焊'}
                    >
                      <input
                        type="checkbox"
                        checked={row.allDone}
                        onChange={() => toggleDesignators(row.designators, !row.allDone)}
                        className="accent-[var(--primary)] w-3.5 h-3.5 cursor-pointer"
                      />
                    </label>

                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-baseline gap-1.5 flex-wrap">
                        <span
                          className={`font-mono font-semibold text-[var(--fg)] break-all ${
                            row.allDone ? 'line-through text-[var(--muted)]' : ''
                          }`}
                        >
                          {row.designators.join(', ') || '—'}
                        </span>
                        {row.bottomDes.length > 0 && (
                          <span className="text-[10px] font-mono text-[var(--warning)]">
                            [底]
                          </span>
                        )}
                      </div>
                      <div className="text-[var(--fg)] truncate">{row.bomItem.bomName}</div>
                      <div className="font-mono text-[11px] text-[var(--muted)] truncate">
                        {row.bomItem.matchedPart
                          ? `${
                              row.bomItem.matchedPart.slotCode
                                ? `${row.bomItem.matchedPart.containerName} · ${row.bomItem.matchedPart.slotCode}`
                                : row.bomItem.matchedPart.containerName
                            } · 余 ${row.bomItem.matchedPart.qty}`
                          : '库内未匹配'}
                      </div>
                    </div>

                    <div className="text-right font-mono text-[11px] text-[var(--muted)] shrink-0 max-w-[82px]">
                      <div className="truncate">{row.bomItem.bomPkg || '-'}</div>
                      {row.designators.length > 1 && (
                        <div className="text-[var(--primary)] mt-0.5">
                          {row.solderedCount}/{row.designators.length}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right Panel: Whole-Board 3D Stage + Bottom Action Bar */}
        <div className="bg-[#aeb6c6] border border-[var(--border)] rounded overflow-hidden flex flex-col h-[500px] lg:h-[640px]">
          <div className="relative flex-1 min-h-0">
            <div ref={stageRef} className="w-full h-full cursor-grab active:cursor-grabbing" />

            <div className="absolute top-2.5 left-2.5 flex items-center gap-1.5 text-[11px] font-mono pointer-events-none">
              <span className="px-2 py-0.5 rounded bg-slate-900/75 text-white">
                {boardMeta.boardWidth.toFixed(1)} × {boardMeta.boardHeight.toFixed(1)} mm ·{' '}
                {boardMeta.placements.length} 器件
              </span>
              {isDemoMode && (
                <span className="px-2 py-0.5 rounded bg-amber-600/90 text-white font-sans">
                  演示板（拖入 Gerber / 坐标 / 3D 切换真实板）
                </span>
              )}
              {modelLoading && (
                <span className="px-2 py-0.5 rounded bg-sky-600/90 text-white font-sans">
                  加载 3D 模型…
                </span>
              )}
            </div>

            <div className="absolute top-2.5 right-2.5 flex flex-wrap items-center justify-end gap-1.5 text-xs">
              {(renderMode === 'pad3d' || Boolean(asset?.topSvgUrl)) && (
                <div
                  className="px-1.5 py-1 rounded bg-slate-900/70 flex items-center gap-1"
                  title="阻焊板色"
                >
                  {(Object.keys(SOLDER_MASK_PALETTE) as PcbSolderMaskColor[]).map((c) => (
                    <button
                      key={c}
                      type="button"
                      title={SOLDER_MASK_PALETTE[c].label}
                      onClick={() => handleMaskChange(c)}
                      className={`w-3.5 h-3.5 rounded-sm border cursor-pointer transition ${
                        localMask === c
                          ? 'ring-2 ring-sky-400 border-white scale-110'
                          : 'border-white/40 opacity-85 hover:opacity-100'
                      }`}
                      style={{ backgroundColor: SOLDER_MASK_PALETTE[c].hex }}
                    />
                  ))}
                </div>
              )}

              <button
                type="button"
                onClick={() => fitWholeBoard(boardSide)}
                className="px-2 py-1 rounded bg-slate-900/75 hover:bg-slate-900 text-white flex items-center gap-1 cursor-pointer"
                title="显示整板全景 (Esc)"
              >
                <Maximize2 className="w-3 h-3" />
                <span>全板</span>
              </button>

              {activeRow && activeRow.matchedOnBoard > 0 && (
                <button
                  type="button"
                  onClick={() => zoomToDesignators(activeRow.designators)}
                  className="px-2 py-1 rounded bg-slate-900/75 hover:bg-slate-900 text-white flex items-center gap-1 cursor-pointer"
                  title="拉近定位当前选中器件（或双击左侧列表）"
                >
                  <Crosshair className="w-3 h-3" />
                  <span>定位</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setAnimSeq((s) => s + 1)}
                className="px-2 py-1 rounded bg-slate-900/75 hover:bg-slate-900 text-cyan-300 flex items-center gap-1 cursor-pointer"
                title="重播 3D 落位动画 (空格)"
              >
                <Play className="w-3 h-3" />
                <span className="hidden sm:inline">落位</span>
              </button>
            </div>
          </div>

          {activeRow && (
            <div className="px-3.5 py-2.5 bg-[var(--card)] border-t border-[var(--border)] space-y-2 shrink-0 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <div className="flex items-baseline gap-2 flex-wrap">
                    <span className="font-semibold text-sm text-[var(--fg)]">
                      {activeRow.bomItem.bomName}
                    </span>
                    <span className="font-mono text-[var(--muted)]">
                      {activeRow.bomItem.bomPkg || '-'}
                    </span>
                    {activeRow.bomItem.matchedPart ? (
                      <span className="font-mono text-[var(--primary)]">
                        {activeRow.bomItem.matchedPart.slotCode
                          ? `${activeRow.bomItem.matchedPart.containerName} · ${activeRow.bomItem.matchedPart.slotCode}`
                          : activeRow.bomItem.matchedPart.containerName}{' '}
                        (余 {activeRow.bomItem.matchedPart.qty})
                      </span>
                    ) : (
                      <span className="text-[var(--error)]">库内未匹配</span>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      if (!filteredRows.length) return;
                      const prev =
                        filteredRows[(activeIdx - 1 + filteredRows.length) % filteredRows.length];
                      if (prev) selectRow(prev);
                    }}
                    className="p-1.5 rounded border border-[var(--border)] bg-[var(--bg)] hover-surface cursor-pointer"
                    title="上一项 (←)"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (!filteredRows.length) return;
                      const next = filteredRows[(activeIdx + 1) % filteredRows.length];
                      if (next) selectRow(next);
                    }}
                    className="p-1.5 rounded border border-[var(--border)] bg-[var(--bg)] hover-surface cursor-pointer"
                    title="下一项 (→)"
                  >
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>

                  {activeRow.bomItem.matchedPart &&
                    activeRow.bomItem.remainingQty > 0 &&
                    activeRow.bomItem.matchedPart.qty > 0 && (
                      <button
                        type="button"
                        onClick={() =>
                          onIssueItem(
                            activeRow.bomItem.id,
                            Math.min(
                              activeRow.bomItem.remainingQty,
                              activeRow.bomItem.matchedPart!.qty
                            )
                          )
                        }
                        className="px-2.5 py-1.5 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--primary)] font-mono cursor-pointer"
                      >
                        出库 ×
                        {Math.min(
                          activeRow.bomItem.remainingQty,
                          activeRow.bomItem.matchedPart.qty
                        )}
                      </button>
                    )}

                  <button
                    type="button"
                    onClick={() => {
                      const nextState = !activeRow.allDone;
                      toggleDesignators(activeRow.designators, nextState);
                      if (nextState) advanceToNextUnsoldered(activeRow.key);
                    }}
                    className={`px-3 py-1.5 rounded font-medium flex items-center gap-1 cursor-pointer ${
                      activeRow.allDone
                        ? 'border border-[var(--success)] text-[var(--success)] bg-[var(--bg)]'
                        : 'bg-[var(--primary)] text-[var(--primary-fg)] hover:opacity-90'
                    }`}
                  >
                    <Check className="w-3.5 h-3.5" />
                    <span>{activeRow.allDone ? '已焊（点此撤销）' : '已焊 → 下一项'}</span>
                  </button>
                </div>
              </div>

              {activeRow.designators.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[var(--muted)] shrink-0">
                    位号 ({activeRow.solderedCount}/{activeRow.designators.length})：
                  </span>
                  {activeRow.designators.map((des) => {
                    const done = solderedSet.has(des.toUpperCase());
                    const onBoard = placementMap.has(des.toUpperCase());
                    return (
                      <button
                        key={des}
                        type="button"
                        onClick={() => toggleDesignators([des], !done)}
                        onDoubleClick={() => onBoard && zoomToDesignators([des])}
                        title={
                          onBoard
                            ? done
                              ? '单击取消已焊，双击放大定位'
                              : '单击标记已焊，双击放大定位'
                            : '坐标文件中未找到该位号'
                        }
                        className={`px-2 py-0.5 rounded border font-mono cursor-pointer transition ${
                          done
                            ? 'border-[var(--success)] text-[var(--success)] line-through opacity-75'
                            : onBoard
                              ? 'border-[var(--primary)] text-[var(--primary)] bg-[var(--bg)]'
                              : 'border-[var(--border)] text-[var(--muted)]'
                        }`}
                      >
                        {des}
                      </button>
                    );
                  })}
                  {!isDemoMode && activeRow.matchedOnBoard === 0 && (
                    <span className="text-[var(--warning)] ml-1">
                      坐标文件中未匹配到上述位号
                    </span>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Scan-to-Highlight Modal */}
      {scanModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 drawer-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setScanModalOpen(false);
          }}
        >
          <div className="w-full max-w-md bg-[var(--card)] border border-[var(--border)] rounded-md shadow-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between">
              <div className="flex items-center gap-2 font-semibold text-sm">
                <ScanLine className="w-4 h-4 text-[var(--primary)]" />
                <span>扫料袋 / 标签亮板</span>
              </div>
              <button
                onClick={() => setScanModalOpen(false)}
                className="p-1 rounded hover-surface text-[var(--muted)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4">
              <BarcodeScanner
                rtspEnabled={rtspEnabled}
                loading={scanResolveMut.isPending}
                onDecoded={(txt) => scanResolveMut.mutate(txt)}
                onSearchSubmit={(txt) => scanResolveMut.mutate(txt)}
              />
            </div>
          </div>
        </div>
      )}

      {/* Phone Remote Control QR Modal */}
      {remoteModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 drawer-backdrop"
          onClick={(e) => {
            if (e.target === e.currentTarget) setRemoteModalOpen(false);
          }}
        >
          <div className="w-full max-w-sm bg-[var(--card)] border border-[var(--border)] rounded-md shadow-xl overflow-hidden">
            <div className="px-4 py-3 border-b border-[var(--border)] flex items-center justify-between">
              <div className="flex items-center gap-2 font-semibold text-sm">
                <QrCode className="w-4 h-4 text-[var(--primary)]" />
                <span>手机扫码遥控大屏</span>
              </div>
              <button
                onClick={() => setRemoteModalOpen(false)}
                className="p-1 rounded hover-surface text-[var(--muted)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 text-center text-xs">
              <div className="inline-flex p-2 bg-white rounded border border-[var(--border)]">
                {remoteQrDataUrl ? (
                  <img src={remoteQrDataUrl} alt="手机遥控二维码" className="w-48 h-48" />
                ) : (
                  <div className="w-48 h-48 flex items-center justify-center text-slate-400">
                    生成中…
                  </div>
                )}
              </div>

              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setRemoteUseHttps(true)}
                  className={`px-2.5 py-1 rounded border cursor-pointer ${
                    remoteUseHttps
                      ? 'border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-fg)] font-medium'
                      : 'border-[var(--border)] text-[var(--muted)]'
                  }`}
                >
                  HTTPS（支持手机摄像头）
                </button>
                <button
                  type="button"
                  onClick={() => setRemoteUseHttps(false)}
                  className={`px-2.5 py-1 rounded border cursor-pointer ${
                    !remoteUseHttps
                      ? 'border-[var(--primary)] bg-[var(--primary)] text-[var(--primary-fg)] font-medium'
                      : 'border-[var(--border)] text-[var(--muted)]'
                  }`}
                >
                  HTTP
                </button>
              </div>

              <div className="px-2 py-1.5 rounded bg-[var(--bg)] border border-[var(--border)] font-mono text-[11px] text-[var(--muted)] break-all">
                {remoteUrl}
              </div>

              <div className="text-[var(--muted)]">
                手机扫码打开后，扫立创料袋或自印标签，当前电脑 3D 板会实时翻面亮出位号
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
