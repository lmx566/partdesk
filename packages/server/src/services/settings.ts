import fs from 'node:fs';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import type { AppSettingsDTO, StorageUsageDTO } from '@partdesk/shared';
import type { DbContext } from '../db/index.js';
import { appSettings, partAttachments } from '../db/schema.js';

export const DEFAULT_SETTINGS: AppSettingsDTO = {
  autoDownloadImage: true,
  autoDownloadDatasheet: false,
  maxDatasheetSizeMb: 15,
  defaultContainerId: 'ctn_inbox',
  defaultChannel: '拼多多',
  defaultMinQty: 5,
  scanAutoAdd: false,
  scanOnDuplicateLcsc: 'prompt',
  theme: 'system',
  defaultInventoryView: 'table',
  aiEnabled: false,
  aiBaseUrl: '',
  aiModel: '',
  rtspEnabled: false,
  rtspUrl: '',
};

const SECRET_KEYS = new Set(['aiApiKey']);

function maskKey(key: string): string {
  const s = key.trim();
  if (!s) return '';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

const RTSP_CRED_RE = /^(rtsps?:\/\/)([^:@/\s]+):([^@/\s]+)@(.*)$/i;

export function maskRtspUrl(url: string): string {
  const s = (url || '').trim();
  if (!s) return '';
  return s.replace(RTSP_CRED_RE, '$1$2:****@$4');
}

export function getRawRtspUrl(ctx: DbContext): string {
  const row = ctx.db.select().from(appSettings).where(eq(appSettings.key, 'rtspUrl')).get();
  if (!row) return '';
  try {
    const v = JSON.parse(row.valueJson);
    return typeof v === 'string' ? v : '';
  } catch {
    return '';
  }
}

export function resolveRtspUrlInput(ctx: DbContext, incoming?: string): string {
  const trimmed = (incoming || '').trim();
  const saved = getRawRtspUrl(ctx).trim();
  if (!trimmed) return saved;
  const incMatch = trimmed.match(RTSP_CRED_RE);
  if (incMatch && incMatch[3] === '****') {
    const savedMatch = saved.match(RTSP_CRED_RE);
    if (savedMatch && savedMatch[2] === incMatch[2]) {
      return `${incMatch[1]}${incMatch[2]}:${savedMatch[3]}@${incMatch[4]}`;
    }
  }
  return trimmed;
}

export function getRawAiConfig(ctx: DbContext): {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  model: string;
} {
  const settings = getSettings(ctx);
  const keyRow = ctx.db.select().from(appSettings).where(eq(appSettings.key, 'aiApiKey')).get();
  let apiKey = process.env.AI_API_KEY || '';
  if (keyRow) {
    try {
      const parsed = JSON.parse(keyRow.valueJson);
      if (typeof parsed === 'string') apiKey = parsed;
    } catch {
      // ignore
    }
  }
  return {
    enabled: settings.aiEnabled,
    baseUrl: settings.aiBaseUrl || process.env.AI_API_BASE_URL || '',
    apiKey,
    model: settings.aiModel || process.env.AI_MODEL || '',
  };
}

export function getSettings(ctx: DbContext): AppSettingsDTO {
  const rows = ctx.db.select().from(appSettings).all();
  const merged: AppSettingsDTO = { ...DEFAULT_SETTINGS };
  let rawApiKey = process.env.AI_API_KEY || '';
  for (const row of rows) {
    if (row.key === 'aiApiKey') {
      try {
        const v = JSON.parse(row.valueJson);
        if (typeof v === 'string') rawApiKey = v;
      } catch {
        // ignore
      }
      continue;
    }
    if (row.key in merged) {
      try {
        (merged as unknown as Record<string, unknown>)[row.key] = JSON.parse(row.valueJson);
      } catch {
        // ignore invalid stored value
      }
    }
  }
  return {
    ...merged,
    rtspUrl: maskRtspUrl(merged.rtspUrl),
    aiHasApiKey: Boolean(rawApiKey.trim()),
    aiApiKeyMasked: maskKey(rawApiKey),
  };
}

export function updateSettings(
  ctx: DbContext,
  patch: Partial<AppSettingsDTO> & { aiApiKey?: string; clearAiApiKey?: boolean }
): AppSettingsDTO {
  const now = Date.now();
  const tx = ctx.sqlite.transaction(() => {
    const upsert = (key: string, value: unknown) => {
      const valJson = JSON.stringify(value);
      const existing = ctx.db.select().from(appSettings).where(eq(appSettings.key, key)).get();
      if (existing) {
        ctx.db
          .update(appSettings)
          .set({ valueJson: valJson, updatedAt: now })
          .where(eq(appSettings.key, key))
          .run();
      } else {
        ctx.db.insert(appSettings).values({ key, valueJson: valJson, updatedAt: now }).run();
      }
    };

    if (patch.clearAiApiKey) {
      upsert('aiApiKey', '');
    } else if (typeof patch.aiApiKey === 'string' && patch.aiApiKey.trim()) {
      upsert('aiApiKey', patch.aiApiKey.trim());
    }

    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || SECRET_KEYS.has(key) || key === 'clearAiApiKey') continue;
      if (!(key in DEFAULT_SETTINGS)) continue;
      if (key === 'rtspUrl' && typeof value === 'string') {
        upsert('rtspUrl', value.trim() ? resolveRtspUrlInput(ctx, value) : '');
        continue;
      }
      upsert(key, value);
    }
  });
  tx();
  return getSettings(ctx);
}

export function getStorageUsage(ctx: DbContext): StorageUsageDTO {
  let dbBytes = 0;
  try {
    dbBytes = fs.statSync(ctx.dbPath).size;
  } catch {
    dbBytes = 0;
  }

  let photoCount = 0;
  let photoBytes = 0;
  let datasheetCount = 0;
  let datasheetBytes = 0;

  const atts = ctx.db.select().from(partAttachments).all();
  for (const att of atts) {
    const full = path.join(ctx.uploadsDir, att.storagePath);
    let sz = 0;
    try {
      sz = fs.statSync(full).size;
    } catch {
      sz = 0;
    }
    if (att.kind === 'datasheet' || att.mimeType === 'application/pdf') {
      datasheetCount++;
      datasheetBytes += sz;
    } else {
      photoCount++;
      photoBytes += sz;
    }
  }

  return { dbBytes, photoCount, photoBytes, datasheetCount, datasheetBytes };
}
