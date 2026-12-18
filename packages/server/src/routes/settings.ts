import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DbContext } from '../db/index.js';
import { getSettings, getStorageUsage, updateSettings } from '../services/settings.js';

const patchSettingsSchema = z.object({
  autoDownloadImage: z.boolean().optional(),
  autoDownloadDatasheet: z.boolean().optional(),
  maxDatasheetSizeMb: z.coerce.number().int().min(1).max(100).optional(),
  defaultContainerId: z.string().optional(),
  defaultChannel: z.string().optional(),
  defaultMinQty: z.coerce.number().int().min(0).max(10000).optional(),
  scanAutoAdd: z.boolean().optional(),
  scanOnDuplicateLcsc: z.enum(['prompt', 'stack']).optional(),
  theme: z.enum(['system', 'light', 'dark']).optional(),
  defaultInventoryView: z.enum(['table', 'card']).optional(),
  aiEnabled: z.boolean().optional(),
  aiBaseUrl: z.string().optional(),
  aiModel: z.string().optional(),
  aiApiKey: z.string().optional(),
  clearAiApiKey: z.boolean().optional(),
  rtspEnabled: z.boolean().optional(),
  rtspUrl: z.string().max(1024).optional(),
});

export function registerSettingsRoutes(app: FastifyInstance, ctx: DbContext) {
  app.get('/api/v1/settings', async () => {
    return {
      settings: getSettings(ctx),
      storage: getStorageUsage(ctx),
    };
  });

  app.patch('/api/v1/settings', async (req, reply) => {
    const parsed = patchSettingsSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({
        error: { code: 'VALIDATION_ERROR', message: '设置参数无效', details: parsed.error.flatten() },
      });
    }
    const settings = updateSettings(ctx, parsed.data);
    return {
      settings,
      storage: getStorageUsage(ctx),
    };
  });
}
