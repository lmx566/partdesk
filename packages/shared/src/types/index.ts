export const PART_CATEGORIES = [
  '电阻',
  '电容',
  '电感',
  '芯片 IC',
  '二极管/LED',
  'MOS/三极管',
  '接插件',
  '模块',
  '其他',
] as const;

export type PartCategory = (typeof PART_CATEGORIES)[number];

export const PURCHASE_CHANNELS = ['拼多多', '淘宝', '嘉立创', '其他'] as const;
export type PurchaseChannel = (typeof PURCHASE_CHANNELS)[number];

export type ValueUnit = 'OHM' | 'PF' | 'NH' | 'NONE';
export type StockMode = 'exact' | 'fuzzy';
export type ContainerType = 'free' | 'grid';
export type AttachmentKind = 'photo' | 'pinout' | 'datasheet';
export type StockLogReason = 'manual' | 'restock' | 'bom_deduct' | 'bom_revert';
export type BomProjectStatus = 'preparing' | 'building' | 'completed';
export type BomMatchType = 'memory' | 'exact' | 'smart' | 'candidate' | 'missing';
export type BomItemStatus = 'issued' | 'partial' | 'ok' | 'low' | 'missing';

export interface PinoutItem {
  pin: string;
  name: string;
  desc: string;
}

export interface ContainerDTO {
  id: string;
  name: string;
  type: ContainerType;
  rows: number | null;
  cols: number | null;
  labelPrefix: string;
  isInbox: boolean;
  sortOrder: number;
  partCount: number;
  occupiedSlots: number;
  createdAt: number;
}

export interface PartAttachmentDTO {
  id: string;
  partId: string;
  kind: AttachmentKind;
  filename: string;
  mimeType: string;
  url: string;
  createdAt: number;
}

export interface PartDTO {
  id: string;
  name: string;
  category: string;
  valueRaw: string;
  valueNorm: number | null;
  valueUnit: ValueUnit;
  pkgRaw: string;
  pkgNorm: string;
  qty: number;
  minQty: number;
  stockMode: StockMode;
  unitPrice: number;
  channel: string;
  lcscCode: string;
  datasheetUrl: string;
  containerId: string | null;
  containerName: string;
  slotCode: string;
  restockFlag: boolean;
  inCart: boolean;
  note: string;
  aliases: string[];
  pinout: PinoutItem[];
  thumbUrl?: string;
  attachments?: PartAttachmentDTO[];
  createdAt: number;
  updatedAt: number;
}

export interface StockLogDTO {
  id: string;
  partId: string;
  delta: number;
  qtyAfter: number;
  reason: StockLogReason;
  refId: string;
  createdAt: number;
}

export interface ParsedTitleResult {
  name: string;
  category: PartCategory;
  valueRaw: string;
  valueNorm: number | null;
  valueUnit: ValueUnit;
  pkgRaw: string;
  pkgNorm: string;
  qty: number;
  unitPrice: number;
  channel: PurchaseChannel;
  lcscCode: string;
}

export interface BomCandidateDTO {
  partId: string;
  name: string;
  pkgRaw: string;
  valueRaw: string;
  qty: number;
  locationLabel: string;
  reason: string;
}

export interface BomItemDTO {
  id: string;
  projectId: string;
  designators: string;
  bomName: string;
  bomValue: string;
  bomPkg: string;
  bomLcsc: string;
  perBoard: number;
  needQty: number;
  issuedQty: number;
  remainingQty: number;
  matchedPartId: string | null;
  matchedPart: {
    id: string;
    name: string;
    pkgRaw: string;
    valueRaw: string;
    qty: number;
    unitPrice: number;
    containerId: string | null;
    containerName: string;
    slotCode: string;
    lcscCode: string;
  } | null;
  matchType: BomMatchType;
  matchNote: string;
  candidates: BomCandidateDTO[];
  picked: boolean;
  inCart: boolean;
  status: BomItemStatus;
  shortfall: number;
}

export interface BomProjectSummaryDTO {
  id: string;
  name: string;
  version: string;
  note: string;
  filename: string;
  boardQty: number;
  status: BomProjectStatus;
  archived: boolean;
  itemCount: number;
  issuedItemCount: number;
  readyItemCount: number;
  shortfallItemCount: number;
  unitCost: number;
  deductedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface BomProjectDetailDTO extends BomProjectSummaryDTO {
  totalCost: number;
  kpis: {
    total: number;
    issued: number;
    ok: number;
    low: number;
    missing: number;
  };
  items: BomItemDTO[];
}

export interface MergedShortfallSourceDTO {
  projectId: string;
  projectName: string;
  qty: number;
}

export interface MergedShortfallItemDTO {
  key: string;
  partId: string | null;
  name: string;
  pkg: string;
  lcscCode: string;
  totalNeed: number;
  stockQty: number;
  shortfall: number;
  conflict: boolean;
  sources: MergedShortfallSourceDTO[];
}

export interface MergedShortfallResponseDTO {
  projects: Array<{ id: string; name: string; version: string; boardQty: number }>;
  items: MergedShortfallItemDTO[];
  conflictCount: number;
}

export interface BomMappingDTO {
  id: string;
  bomFingerprint: string;
  partId: string;
  partName: string;
  partPkg: string;
  hitCount: number;
  updatedAt: number;
}

export interface BomUpdateDiffDTO {
  added: Array<{ bomName: string; bomPkg: string; perBoard: number; designators: string }>;
  removed: Array<{ bomName: string; bomPkg: string; perBoard: number; revertedQty: number }>;
  changed: Array<{
    bomName: string;
    bomPkg: string;
    oldPerBoard: number;
    newPerBoard: number;
  }>;
  unchangedCount: number;
}

export type PcbSolderMaskColor = 'green' | 'black' | 'blue' | 'white' | 'purple' | 'red';

export interface PcbPlacementDTO {
  designator: string;
  name: string;
  pkg: string;
  x: number;
  y: number;
  rotation: number;
  layer: 'top' | 'bottom';
}

export interface PcbModel3dOffset {
  dx: number;
  dy: number;
  dz: number;
  rotX: number;
  rotY: number;
  rotZ: number;
  scale: number;
}

export interface BomPcbAssetDTO {
  projectId: string;
  boardWidth: number;
  boardHeight: number;
  boardMinX: number;
  boardMinY: number;
  thickness: number;
  solderMask: PcbSolderMaskColor;
  topSvgUrl: string;
  bottomSvgUrl: string;
  gerberFilename: string;
  cplFilename: string;
  placements: PcbPlacementDTO[];
  model3dUrl: string;
  model3dMtlUrl: string;
  model3dFormat: '' | 'obj' | 'glb';
  model3dFilename: string;
  model3dOffset: PcbModel3dOffset;
  solderedDesignators: string[];
  updatedAt: number;
}

export interface SystemStatsDTO {
  totalParts: number;
  unsortedParts: number;
  restockCount: number;
  activeBomProjects: number;
  totalValue: number;
  organizedPct: number;
}

export interface LcscProductDTO {
  lcscCode: string;
  name: string;
  model: string;
  category: PartCategory;
  catalogName: string;
  valueRaw: string;
  pkgRaw: string;
  pkgNorm: string;
  brand: string;
  unitPrice: number;
  stock: number;
  imageUrl: string;
  datasheetUrl: string;
  lcscUrl: string;
  desc: string;
}

export interface AppSettingsDTO {
  autoDownloadImage: boolean;
  autoDownloadDatasheet: boolean;
  maxDatasheetSizeMb: number;
  defaultContainerId: string;
  defaultChannel: string;
  defaultMinQty: number;
  scanAutoAdd: boolean;
  scanOnDuplicateLcsc: 'prompt' | 'stack';
  theme: 'system' | 'light' | 'dark';
  defaultInventoryView: 'table' | 'card';
  aiEnabled: boolean;
  aiBaseUrl: string;
  aiModel: string;
  aiHasApiKey?: boolean;
  aiApiKeyMasked?: string;
  rtspEnabled: boolean;
  rtspUrl: string;
}

export interface AiParsedPartDTO {
  name: string;
  category: PartCategory;
  valueRaw: string;
  pkgRaw: string;
  qty: number;
  unitPrice: number;
  channel: PurchaseChannel;
  lcscCode: string;
  note: string;
}

export interface AiStockQueryResultDTO {
  answer: string;
  matchedPartIds: string[];
}

export interface StorageUsageDTO {
  dbBytes: number;
  photoCount: number;
  photoBytes: number;
  datasheetCount: number;
  datasheetBytes: number;
}

export type ApiTokenScope = 'read' | 'mcp' | 'admin';

export interface AuthStatusDTO {
  authEnabled: boolean;
  initialized: boolean;
  authenticated: boolean;
  username?: string;
  totpEnabled?: boolean;
  sessionId?: string;
  authMethod?: 'session' | 'token' | 'disabled';
}

export interface AuthSessionDTO {
  id: string;
  ip: string;
  userAgent: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  isCurrent: boolean;
}

export interface ApiTokenDTO {
  id: string;
  name: string;
  tokenPrefix: string;
  scope: ApiTokenScope;
  lastUsedAt: number | null;
  lastUsedIp: string;
  expiresAt: number | null;
  createdAt: number;
}
