import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { DbContext } from '../db/index.js';
import { containers, parts } from '../db/schema.js';
import { getRawAiConfig, getSettings } from '../services/settings.js';
import { parseOrderWithAi, queryStockWithAi, testAiConnection } from '../services/ai.js';

export function registerAiRoutes(app: FastifyInstance, ctx: DbContext) {
  // Test AI connectivity (accepts unsaved form values or falls back to saved config)
  app.post('/api/v1/ai/test', async (req, reply) => {
    const schema = z.object({
      aiBaseUrl: z.string().optional(),
      aiApiKey: z.string().optional(),
      aiModel: z.string().optional(),
    });
    const parsed = schema.safeParse(req.body ?? {});
    const saved = getRawAiConfig(ctx);
    const cfg = {
      baseUrl: (parsed.success && parsed.data.aiBaseUrl?.trim()) || saved.baseUrl,
      apiKey: (parsed.success && parsed.data.aiApiKey?.trim()) || saved.apiKey,
      model: (parsed.success && parsed.data.aiModel?.trim()) || saved.model,
    };

    try {
      const res = await testAiConnection(cfg);
      return { ok: true, reply: res.reply };
    } catch (e) {
      return reply.code(400).send({
        error: { code: 'AI_TEST_FAILED', message: (e as Error).message },
      });
    }
  });

  // Parse PDD / Taobao order screenshot, component photo, or messy text into batch items
  app.post('/api/v1/ai/parse-order', async (req, reply) => {
    const cfg = getRawAiConfig(ctx);
    if (!cfg.enabled) {
      return reply.code(400).send({
        error: { code: 'AI_DISABLED', message: '请先在「设置」中开启并配置 AI 模型' },
      });
    }

    let text = '';
    let imageBase64 = '';
    let imageMime = '';

    if (req.isMultipart()) {
      const partsIter = req.parts();
      for await (const part of partsIter) {
        if (part.type === 'file') {
          const buf = await part.toBuffer();
          imageBase64 = buf.toString('base64');
          imageMime = part.mimetype || 'image/jpeg';
        } else if (part.fieldname === 'text') {
          text = String(part.value || '');
        }
      }
    } else {
      const schema = z.object({
        text: z.string().optional(),
        imageBase64: z.string().optional(),
        imageMime: z.string().optional(),
      });
      const parsed = schema.safeParse(req.body ?? {});
      if (parsed.success) {
        text = parsed.data.text || '';
        imageBase64 = parsed.data.imageBase64 || '';
        imageMime = parsed.data.imageMime || '';
      }
    }

    if (!text.trim() && !imageBase64) {
      return reply.code(400).send({
        error: { code: 'EMPTY_INPUT', message: '请粘贴截图、选择图片或输入订单文本' },
      });
    }

    try {
      const settings = getSettings(ctx);
      const items = await parseOrderWithAi(cfg, {
        text,
        imageBase64: imageBase64 || undefined,
        imageMime: imageMime || undefined,
        defaultChannel: settings.defaultChannel,
      });
      return { items, total: items.length };
    } catch (e) {
      return reply.code(502).send({
        error: { code: 'AI_PARSE_ERROR', message: (e as Error).message },
      });
    }
  });

  // Natural-language stock selection assistant
  app.post('/api/v1/ai/query-stock', async (req, reply) => {
    const cfg = getRawAiConfig(ctx);
    if (!cfg.enabled) {
      return reply.code(400).send({
        error: { code: 'AI_DISABLED', message: '请先在「设置」中开启并配置 AI 模型' },
      });
    }

    const schema = z.object({ question: z.string().min(1) });
    const parsed = schema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '请输入选型问题' } });
    }

    const containerMap = new Map(ctx.db.select().from(containers).all().map((c) => [c.id, c.name]));
    const allParts = ctx.db.select().from(parts).all().map((p) => ({
      id: p.id,
      name: p.name,
      category: p.category,
      valueRaw: p.valueRaw,
      pkgRaw: p.pkgRaw,
      qty: p.qty,
      loc: p.slotCode
        ? `${p.containerId ? containerMap.get(p.containerId) || '' : ''} ${p.slotCode}`.trim()
        : p.containerId
          ? containerMap.get(p.containerId) || ''
          : '',
      note: p.note.slice(0, 80),
    }));

    if (allParts.length === 0) {
      return { answer: '当前元件库为空。', matchedPartIds: [] };
    }

    try {
      return await queryStockWithAi(cfg, parsed.data.question, allParts);
    } catch (e) {
      return reply.code(502).send({
        error: { code: 'AI_QUERY_ERROR', message: (e as Error).message },
      });
    }
  });
}
