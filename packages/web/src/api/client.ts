import type {
  AiParsedPartDTO,
  AiStockQueryResultDTO,
  ApiTokenDTO,
  ApiTokenScope,
  AppSettingsDTO,
  AuthSessionDTO,
  AuthStatusDTO,
  BomMappingDTO,
  BomPcbAssetDTO,
  BomProjectDetailDTO,
  BomProjectSummaryDTO,
  BomUpdateDiffDTO,
  ContainerDTO,
  LcscProductDTO,
  MergedShortfallResponseDTO,
  PartAttachmentDTO,
  PartDTO,
  ParsedBarcodeResult,
  ParsedTitleResult,
  PcbModel3dOffset,
  PcbSolderMaskColor,
  StockLogDTO,
  StorageUsageDTO,
  SystemStatsDTO,
} from '@partdesk/shared';

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = {};
  if (init?.body && !(init.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: { ...headers, ...(init?.headers as Record<string, string> | undefined) },
  });
  if (!res.ok) {
    if (res.status === 401 && !url.startsWith('/api/v1/auth/')) {
      window.dispatchEvent(new CustomEvent('partdesk:unauthorized'));
    }
    let msg = `请求失败 (${res.status})`;
    try {
      const err = await res.json();
      if (err?.error?.message) msg = err.error.message;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const api = {
  // System
  getStats: () => request<SystemStatsDTO>('/api/v1/system/stats'),
  restoreJson: (payload: unknown) =>
    request<{ restored: boolean; containers: number; parts: number; mappings: number }>(
      '/api/v1/system/restore/json',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  // Parts
  listParts: (params?: {
    q?: string;
    category?: string;
    lowStock?: boolean;
    containerId?: string;
    page?: number;
    pageSize?: number;
  }) => {
    const sp = new URLSearchParams();
    if (params?.q) sp.set('q', params.q);
    if (params?.category && params.category !== '全部') sp.set('category', params.category);
    if (params?.lowStock) sp.set('lowStock', 'true');
    if (params?.containerId) sp.set('containerId', params.containerId);
    if (params?.page !== undefined) sp.set('page', String(params.page));
    if (params?.pageSize !== undefined) sp.set('pageSize', String(params.pageSize));
    const qs = sp.toString();
    return request<{
      items: PartDTO[];
      total: number;
      page?: number;
      pageSize?: number;
      totalPages?: number;
      equivHint: string | null;
    }>(`/api/v1/parts${qs ? `?${qs}` : ''}`);
  },
  getPart: (id: string) => request<PartDTO & { logs: StockLogDTO[] }>(`/api/v1/parts/${id}`),
  createPart: (data: Record<string, unknown>) =>
    request<PartDTO>('/api/v1/parts', { method: 'POST', body: JSON.stringify(data) }),
  batchCreateParts: (items: Record<string, unknown>[]) =>
    request<{ created: number; ids: string[] }>('/api/v1/parts/batch', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),
  batchPartAction: (payload: {
    ids: string[];
    action: 'move' | 'restock' | 'unrestock' | 'delete';
    containerId?: string | null;
    slotCode?: string;
  }) =>
    request<{ affected: number; action: string }>('/api/v1/parts/batch-action', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updatePart: (id: string, data: Record<string, unknown>) =>
    request<PartDTO>(`/api/v1/parts/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  adjustStock: (id: string, body: { delta?: number; qty?: number; reason?: string }) =>
    request<{ id: string; qty: number }>(`/api/v1/parts/${id}/stock`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deletePart: (id: string) =>
    request<{ deleted: boolean }>(`/api/v1/parts/${id}`, { method: 'DELETE' }),
  parseTitle: (text: string) =>
    request<ParsedTitleResult>('/api/v1/parts/parse-title', {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),
  uploadAttachment: (partId: string, file: File, kind: 'photo' | 'pinout' | 'datasheet') => {
    const fd = new FormData();
    fd.append('kind', kind);
    fd.append('file', file);
    return request<PartAttachmentDTO>(`/api/v1/parts/${partId}/attachments`, {
      method: 'POST',
      body: fd,
    });
  },
  deleteAttachment: (partId: string, attId: string) =>
    request<{ deleted: boolean }>(`/api/v1/parts/${partId}/attachments/${attId}`, {
      method: 'DELETE',
    }),

  // Containers
  listContainers: () => request<{ items: ContainerDTO[] }>('/api/v1/containers'),
  createContainer: (data: {
    name: string;
    type: 'free' | 'grid';
    rows?: number | null;
    cols?: number | null;
  }) => request<ContainerDTO>('/api/v1/containers', { method: 'POST', body: JSON.stringify(data) }),
  updateContainer: (id: string, data: Record<string, unknown>) =>
    request<ContainerDTO>(`/api/v1/containers/${id}`, { method: 'PATCH', body: JSON.stringify(data) }),
  reorderContainers: (ids: string[]) =>
    request<{ reordered: number }>('/api/v1/containers/reorder', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),
  deleteContainer: (id: string) =>
    request<{ deleted: boolean }>(`/api/v1/containers/${id}`, { method: 'DELETE' }),
  migrateParts: (moves: Array<{ partId: string; containerId: string | null; slotCode: string }>) =>
    request<{ moved: number }>('/api/v1/containers/migrate', {
      method: 'POST',
      body: JSON.stringify({ moves }),
    }),

  // BOM
  listBomProjects: (archived?: 'false' | 'true' | 'all') => {
    const qs = archived && archived !== 'all' ? `?archived=${archived}` : '';
    return request<{ items: BomProjectSummaryDTO[] }>(`/api/v1/bom/projects${qs}`);
  },
  getBomProject: (id: string) => request<BomProjectDetailDTO>(`/api/v1/bom/projects/${id}`),
  importBomFile: (file: File, boardQty = 1) => {
    const fd = new FormData();
    fd.append('boardQty', String(boardQty));
    fd.append('file', file);
    return request<BomProjectDetailDTO>('/api/v1/bom/import', { method: 'POST', body: fd });
  },
  importBomCsvText: (filename: string, csvText: string, boardQty = 1) =>
    request<BomProjectDetailDTO>('/api/v1/bom/import', {
      method: 'POST',
      body: JSON.stringify({ filename, csvText, boardQty }),
    }),
  updateBomProject: (
    id: string,
    data: { name?: string; version?: string; note?: string; boardQty?: number; archived?: boolean }
  ) =>
    request<BomProjectDetailDTO>(`/api/v1/bom/projects/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  deleteBomProject: (id: string) =>
    request<{ deleted: boolean }>(`/api/v1/bom/projects/${id}`, { method: 'DELETE' }),
  updateBomItem: (
    projectId: string,
    itemId: string,
    data: {
      matchedPartId?: string | null;
      matchNote?: string;
      remember?: boolean;
      picked?: boolean;
      inCart?: boolean;
    }
  ) =>
    request<BomProjectDetailDTO>(`/api/v1/bom/projects/${projectId}/items/${itemId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  setBomItemsCart: (
    projectId: string,
    payload: { itemIds?: string[]; inCart?: boolean; clearAll?: boolean }
  ) =>
    request<BomProjectDetailDTO>(`/api/v1/bom/projects/${projectId}/items/cart`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  issueBomItem: (projectId: string, itemId: string, qty?: number) =>
    request<{ issued: number; project: BomProjectDetailDTO }>(
      `/api/v1/bom/projects/${projectId}/items/${itemId}/issue`,
      { method: 'POST', body: JSON.stringify(qty ? { qty } : {}) }
    ),
  revertBomItem: (projectId: string, itemId: string, qty?: number) =>
    request<{ reverted: number; project: BomProjectDetailDTO }>(
      `/api/v1/bom/projects/${projectId}/items/${itemId}/revert`,
      { method: 'POST', body: JSON.stringify(qty ? { qty } : {}) }
    ),
  issueReadyBom: (projectId: string) =>
    request<{ issuedCount: number; project: BomProjectDetailDTO }>(
      `/api/v1/bom/projects/${projectId}/issue-ready`,
      { method: 'POST' }
    ),
  rematchBom: (projectId: string) =>
    request<BomProjectDetailDTO>(`/api/v1/bom/projects/${projectId}/rematch`, { method: 'POST' }),
  deductBom: (projectId: string) =>
    request<{ deductedCount: number; project: BomProjectDetailDTO }>(
      `/api/v1/bom/projects/${projectId}/deduct`,
      { method: 'POST' }
    ),
  revertBom: (projectId: string) =>
    request<{ reverted: boolean; project: BomProjectDetailDTO }>(
      `/api/v1/bom/projects/${projectId}/revert`,
      { method: 'POST' }
    ),
  mergeBomShortfall: (projectIds: string[]) =>
    request<MergedShortfallResponseDTO>('/api/v1/bom/merge-shortfall', {
      method: 'POST',
      body: JSON.stringify({ projectIds }),
    }),
  updateBomRevision: (projectId: string, file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return request<{ diff: BomUpdateDiffDTO; project: BomProjectDetailDTO }>(
      `/api/v1/bom/projects/${projectId}/update-bom`,
      { method: 'POST', body: fd }
    );
  },
  listBomMappings: () => request<{ items: BomMappingDTO[] }>('/api/v1/bom/mappings'),
  deleteBomMapping: (id: string) =>
    request<{ deleted: boolean }>(`/api/v1/bom/mappings/${id}`, { method: 'DELETE' }),
  clearBomMappings: () =>
    request<{ cleared: boolean }>('/api/v1/bom/mappings', { method: 'DELETE' }),

  // 3D PCB Soldering Assistant
  getBomPcb: (projectId: string) =>
    request<{ asset: BomPcbAssetDTO | null }>(`/api/v1/bom/projects/${projectId}/pcb`),
  uploadBomCpl: (projectId: string, file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return request<{ asset: BomPcbAssetDTO; count: number }>(
      `/api/v1/bom/projects/${projectId}/pcb/cpl`,
      { method: 'POST', body: fd }
    );
  },
  uploadBomGerber: (projectId: string, file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return request<{ asset: BomPcbAssetDTO; layerCount: number }>(
      `/api/v1/bom/projects/${projectId}/pcb/gerber`,
      { method: 'POST', body: fd }
    );
  },
  uploadBomModel3d: (projectId: string, file: File) => {
    const fd = new FormData();
    fd.append('file', file);
    return request<{ asset: BomPcbAssetDTO }>(
      `/api/v1/bom/projects/${projectId}/pcb/model3d`,
      { method: 'POST', body: fd }
    );
  },
  uploadBomPcbAuto: (projectId: string, files: File[]) => {
    const fd = new FormData();
    for (const f of files) fd.append('files', f);
    return request<{
      asset: BomPcbAssetDTO | null;
      summary: {
        cplCount?: number;
        gerberLayers?: number;
        model3dFormat?: string;
        skipped: string[];
        errors: string[];
      };
    }>(`/api/v1/bom/projects/${projectId}/pcb/upload-auto`, { method: 'POST', body: fd });
  },
  resolveBomPcbScan: (projectId: string, raw: string, broadcast = false) =>
    request<{
      matched: boolean;
      bomItemId?: string;
      bomName?: string;
      bomPkg?: string;
      designators?: string[];
      matchedBy?: string;
      lcscCode?: string;
      storageLocation?: string;
      receivers?: number;
      message?: string;
    }>(`/api/v1/bom/projects/${projectId}/pcb/resolve-scan`, {
      method: 'POST',
      body: JSON.stringify({ raw, broadcast }),
    }),
  sendBomPcbRemote: (
    projectId: string,
    payload: {
      action: 'select' | 'solder' | 'flip';
      bomItemId?: string;
      designators?: string[];
      soldered?: boolean;
      autoIssue?: boolean;
      side?: 'top' | 'bottom';
      label?: string;
    }
  ) =>
    request<{
      ok: boolean;
      receivers: number;
      asset?: BomPcbAssetDTO;
      stockSync?: {
        issued: number;
        reverted: number;
        skippedUnmatched: number;
        skippedOutOfStock: number;
      };
    }>(`/api/v1/bom/projects/${projectId}/pcb/remote`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateBomPcb: (
    projectId: string,
    payload: {
      solderMask?: PcbSolderMaskColor;
      thickness?: number;
      model3dOffset?: Partial<PcbModel3dOffset>;
      solderedDesignators?: string[];
      toggleDesignators?: string[];
      soldered?: boolean;
      autoIssue?: boolean;
      clearSoldered?: boolean;
    }
  ) =>
    request<{
      asset: BomPcbAssetDTO;
      stockSync?: {
        issued: number;
        reverted: number;
        skippedUnmatched: number;
        skippedOutOfStock: number;
      };
    }>(`/api/v1/bom/projects/${projectId}/pcb`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  syncBomPcbIssue: (projectId: string) =>
    request<{
      asset: BomPcbAssetDTO;
      stockSync: {
        issued: number;
        reverted: number;
        skippedUnmatched: number;
        skippedOutOfStock: number;
      };
    }>(`/api/v1/bom/projects/${projectId}/pcb/sync-issue`, { method: 'POST' }),
  deleteBomPcb: (projectId: string, part?: 'gerber' | 'cpl' | 'model3d' | 'all') =>
    request<{ deleted: boolean; asset?: BomPcbAssetDTO | null }>(
      `/api/v1/bom/projects/${projectId}/pcb${part ? `?part=${part}` : ''}`,
      { method: 'DELETE' }
    ),

  // Restock
  listRestock: () => request<{ items: PartDTO[]; total: number }>('/api/v1/restock'),
  arriveRestock: (partId: string, addQty: number) =>
    request<{ id: string; qty: number }>(`/api/v1/restock/${partId}/arrive`, {
      method: 'POST',
      body: JSON.stringify({ addQty }),
    }),
  setRestockCart: (partId: string, inCart: boolean) =>
    request<{ id: string; inCart: boolean }>(`/api/v1/restock/${partId}/cart`, {
      method: 'PATCH',
      body: JSON.stringify({ inCart }),
    }),
  clearRestockCart: () =>
    request<{ cleared: boolean }>('/api/v1/restock/cart/clear', { method: 'POST' }),

  // LCSC / JLC & Barcode Scan
  searchLcsc: (q: string, limit = 6) =>
    request<{ items: LcscProductDTO[]; total: number }>(
      `/api/v1/lcsc/search?q=${encodeURIComponent(q)}&limit=${limit}`
    ),
  getLcscProduct: (code: string) =>
    request<LcscProductDTO>(`/api/v1/lcsc/product/${encodeURIComponent(code)}`),
  resolveScan: (raw: string) =>
    request<{
      parsed: ParsedBarcodeResult;
      product: LcscProductDTO | null;
      existingPartId: string | null;
      existingPartName: string | null;
      existingPartQty: number | null;
    }>('/api/v1/lcsc/resolve-scan', {
      method: 'POST',
      body: JSON.stringify({ raw }),
    }),
  syncPartLcsc: (
    partId: string,
    opts?:
      | string
      | {
          lcscCode?: string;
          updateName?: boolean;
          forceImage?: boolean;
          forceDatasheet?: boolean;
          replaceImage?: boolean;
        }
  ) =>
    request<{
      part: PartDTO;
      lcsc: LcscProductDTO;
      downloadedImage: boolean;
      downloadedDatasheet: boolean;
    }>(`/api/v1/parts/${partId}/sync-lcsc`, {
      method: 'POST',
      body: JSON.stringify(typeof opts === 'string' ? { lcscCode: opts } : opts ?? {}),
    }),
  batchSyncLcsc: (payload: {
    ids: string[];
    updateName?: boolean;
    forceImage?: boolean;
    forceDatasheet?: boolean;
  }) =>
    request<{
      total: number;
      matched: number;
      skipped: number;
      downloadedImages: number;
      downloadedDatasheets: number;
    }>('/api/v1/parts/batch-sync-lcsc', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  cachePartDatasheet: (partId: string) =>
    request<{ cached: boolean; attachmentId: string }>(`/api/v1/parts/${partId}/cache-datasheet`, {
      method: 'POST',
    }),

  // Settings
  getSettings: () =>
    request<{ settings: AppSettingsDTO; storage: StorageUsageDTO }>('/api/v1/settings'),
  updateSettings: (
    patch: Partial<AppSettingsDTO> & { aiApiKey?: string; clearAiApiKey?: boolean }
  ) =>
    request<{ settings: AppSettingsDTO; storage: StorageUsageDTO }>('/api/v1/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  // AI
  testAiConnection: (payload?: { aiBaseUrl?: string; aiApiKey?: string; aiModel?: string }) =>
    request<{ ok: boolean; reply: string }>('/api/v1/ai/test', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),
  aiParseOrder: (input: { file?: File | null; text?: string }) => {
    const fd = new FormData();
    if (input.text?.trim()) fd.append('text', input.text.trim());
    if (input.file) fd.append('file', input.file);
    return request<{ items: AiParsedPartDTO[]; total: number }>('/api/v1/ai/parse-order', {
      method: 'POST',
      body: fd,
    });
  },
  aiQueryStock: (question: string) =>
    request<AiStockQueryResultDTO>('/api/v1/ai/query-stock', {
      method: 'POST',
      body: JSON.stringify({ question }),
    }),

  // RTSP Camera
  testRtsp: (url?: string) =>
    request<{ ok: boolean; latencyMs: number; snapshotDataUrl: string }>('/api/v1/rtsp/test', {
      method: 'POST',
      body: JSON.stringify(url ? { url } : {}),
    }),

  // Auth & Security
  getAuthStatus: () => request<AuthStatusDTO>('/api/v1/auth/status'),
  setupAdmin: (payload: { username: string; password: string }) =>
    request<{ authenticated: boolean; username: string; totpEnabled: boolean }>(
      '/api/v1/auth/setup',
      { method: 'POST', body: JSON.stringify(payload) }
    ),
  login: (payload: {
    username: string;
    password: string;
    totpCode?: string;
    rememberMe?: boolean;
  }) =>
    request<{
      authenticated: boolean;
      requiresTotp?: boolean;
      username?: string;
      totpEnabled?: boolean;
    }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  logout: () => request<{ ok: boolean }>('/api/v1/auth/logout', { method: 'POST' }),
  changePassword: (payload: { currentPassword: string; newPassword: string }) =>
    request<{ ok: boolean; revokedOthers: number }>('/api/v1/auth/password', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  listSessions: () => request<{ items: AuthSessionDTO[] }>('/api/v1/auth/sessions'),
  revokeSession: (id: string) =>
    request<{ ok: boolean }>(`/api/v1/auth/sessions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  revokeOtherSessions: () =>
    request<{ ok: boolean; revoked: number }>('/api/v1/auth/sessions/revoke-others', {
      method: 'POST',
    }),
  setupTotp: () =>
    request<{ secret: string; otpauthUri: string }>('/api/v1/auth/totp/setup', {
      method: 'POST',
    }),
  enableTotp: (payload: { password: string; code: string }) =>
    request<{ enabled: boolean; recoveryCodes: string[] }>('/api/v1/auth/totp/enable', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  disableTotp: (payload: { password: string; code: string }) =>
    request<{ enabled: boolean }>('/api/v1/auth/totp/disable', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  listTokens: () => request<{ items: ApiTokenDTO[] }>('/api/v1/auth/tokens'),
  createToken: (payload: {
    name: string;
    scope: ApiTokenScope;
    expiresInDays?: number | null;
  }) =>
    request<{ token: string; item: ApiTokenDTO }>('/api/v1/auth/tokens', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteToken: (id: string) =>
    request<{ deleted: boolean }>(`/api/v1/auth/tokens/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};
