import {
  PART_CATEGORIES,
  PURCHASE_CHANNELS,
  normalizeEngineeringValue,
  normalizePackage,
  type AiParsedPartDTO,
  type AiStockQueryResultDTO,
  type PartCategory,
  type PurchaseChannel,
} from '@partdesk/shared';

export interface AiClientConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

function normalizeEndpoint(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (trimmed.endsWith('/chat/completions')) return trimmed;
  return `${trimmed}/chat/completions`;
}

function extractJsonBlock(rawText: string): unknown {
  const s = rawText.trim();
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : s;
  try {
    return JSON.parse(candidate);
  } catch {
    // Fallback: extract first [...] or {...} block
    const arrMatch = candidate.match(/\[[\s\S]*\]/);
    if (arrMatch) return JSON.parse(arrMatch[0]);
    const objMatch = candidate.match(/\{[\s\S]*\}/);
    if (objMatch) return JSON.parse(objMatch[0]);
    throw new Error('模型返回的内容不是有效 JSON');
  }
}

async function callOpenAiChat(
  cfg: AiClientConfig,
  messages: Array<Record<string, unknown>>,
  timeoutMs = 45000
): Promise<string> {
  if (!cfg.baseUrl.trim() || !cfg.model.trim()) {
    throw new Error('请先在「设置」中配置 AI 接口地址与模型名称');
  }
  const url = normalizeEndpoint(cfg.baseUrl);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (cfg.apiKey.trim()) {
    headers['Authorization'] = `Bearer ${cfg.apiKey.trim()}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: cfg.model.trim(),
        temperature: 0.1,
        messages,
      }),
      signal: controller.signal,
    });

    const text = await res.text();
    if (!res.ok) {
      let detail = text.slice(0, 200);
      try {
        const j = JSON.parse(text);
        detail = j?.error?.message || j?.message || detail;
      } catch {
        // ignore
      }
      throw new Error(`AI 接口错误 (${res.status}): ${detail}`);
    }

    const json = JSON.parse(text) as {
      choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
    };
    const content = json?.choices?.[0]?.message?.content;
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map((c) => c.text || '').join('\n');
    }
    throw new Error('AI 接口未返回有效文本');
  } finally {
    clearTimeout(timer);
  }
}

export async function testAiConnection(cfg: AiClientConfig): Promise<{ reply: string }> {
  const content = await callOpenAiChat(
    cfg,
    [{ role: 'user', content: 'Reply with OK only.' }],
    15000
  );
  return { reply: content.trim().slice(0, 60) };
}

function coerceCategory(raw: unknown): PartCategory {
  const s = String(raw || '').trim();
  if ((PART_CATEGORIES as readonly string[]).includes(s)) return s as PartCategory;
  if (/电容/.test(s)) return '电容';
  if (/电阻/.test(s)) return '电阻';
  if (/电感|磁珠/.test(s)) return '电感';
  if (/LED|二极管/i.test(s)) return '二极管/LED';
  if (/MOS|三极管/i.test(s)) return 'MOS/三极管';
  if (/接插|连接|USB|Type-C|开关/i.test(s)) return '接插件';
  if (/模块|开发板|传感器/.test(s)) return '模块';
  if (/芯片|IC|稳压|LDO|MCU/i.test(s)) return '芯片 IC';
  return '其他';
}

function coerceChannel(raw: unknown, fallback = '拼多多'): PurchaseChannel {
  const s = String(raw || '').trim();
  if ((PURCHASE_CHANNELS as readonly string[]).includes(s)) return s as PurchaseChannel;
  if (/拼多多|pdd/i.test(s)) return '拼多多';
  if (/淘宝|天猫/.test(s)) return '淘宝';
  if (/立创|嘉立创|lcsc/i.test(s)) return '嘉立创';
  return (PURCHASE_CHANNELS as readonly string[]).includes(fallback)
    ? (fallback as PurchaseChannel)
    : '拼多多';
}

export async function parseOrderWithAi(
  cfg: AiClientConfig,
  input: { text?: string; imageBase64?: string; imageMime?: string; defaultChannel?: string }
): Promise<AiParsedPartDTO[]> {
  const systemPrompt = `你是电子元器件入库解析助手。请从用户提供的电商订单截图（拼多多/淘宝/嘉立创）、器件照片或订单文本中，提取所有独立的电子元器件。
严格只输出 JSON 数组，不要输出任何额外解释文字。每项格式：
{
  "name": "简洁清晰的器件名或型号（去掉包邮/买10送1等营销废话）",
  "category": "必须从以下9项选一：电阻|电容|电感|芯片 IC|二极管/LED|MOS/三极管|接插件|模块|其他",
  "valueRaw": "核心参数值（如 10kΩ、0.1uF、3.3V，无则空串）",
  "pkgRaw": "标准封装（如 0603、SOT-223、SOP-8、TYPE-C-16P、Module，无则空串）",
  "qty": 数量整数（如一包100个买2份则填200，默认10）,
  "unitPrice": 单颗估算人民币单价数字（总价/总颗数，未知填0）,
  "channel": "拼多多|淘宝|嘉立创|其他",
  "lcscCode": "如看到Cxxxx立创编号则填，否则空串",
  "note": "耐压/精度/颜色等补充信息，无则空串"
}`;

  const userContent: Array<Record<string, unknown>> = [];
  if (input.imageBase64) {
    const mime = input.imageMime || 'image/jpeg';
    const dataUrl = input.imageBase64.startsWith('data:')
      ? input.imageBase64
      : `data:${mime};base64,${input.imageBase64}`;
    userContent.push({
      type: 'image_url',
      image_url: { url: dataUrl },
    });
  }
  userContent.push({
    type: 'text',
    text: input.text?.trim()
      ? `请解析以下内容并输出 JSON 数组：\n${input.text.trim()}`
      : '请识别图片中的所有电子元器件、数量、封装、参数和单价，输出 JSON 数组。',
  });

  const rawReply = await callOpenAiChat(cfg, [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userContent },
  ]);

  const parsed = extractJsonBlock(rawReply);
  const rawList = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as Record<string, unknown>)?.items)
      ? ((parsed as Record<string, unknown>).items as unknown[])
      : [parsed];

  const results: AiParsedPartDTO[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const name = String(obj.name || '').trim();
    if (!name) continue;

    const category = coerceCategory(obj.category);
    const rawVal = String(obj.valueRaw || '').trim();
    const normVal = normalizeEngineeringValue(rawVal || name, category);
    const valueRaw = normVal.valueNorm !== null ? normVal.display : rawVal;

    const rawPkg = String(obj.pkgRaw || '').trim();
    const pkgNorm = normalizePackage(rawPkg);
    const qty = Math.max(1, Math.round(Number(obj.qty) || 10));
    const unitPrice = Math.max(0, Number((Number(obj.unitPrice) || 0).toFixed(4)));
    const lcscMatch = String(obj.lcscCode || '').match(/\b(C\d{4,9})\b/i);

    results.push({
      name: name.slice(0, 60),
      category,
      valueRaw,
      pkgRaw: pkgNorm || rawPkg,
      qty,
      unitPrice,
      channel: coerceChannel(obj.channel, input.defaultChannel),
      lcscCode: lcscMatch ? lcscMatch[1].toUpperCase() : '',
      note: String(obj.note || '').trim().slice(0, 120),
    });
  }

  return results;
}

export async function queryStockWithAi(
  cfg: AiClientConfig,
  question: string,
  inventorySummary: Array<{
    id: string;
    name: string;
    category: string;
    valueRaw: string;
    pkgRaw: string;
    qty: number;
    loc: string;
    note: string;
  }>
): Promise<AiStockQueryResultDTO> {
  const systemPrompt = `你是个人电子元器件库存选型助手。根据用户提供的现有库存 JSON 列表，回答用户的选型问题。
严格只输出 JSON 对象，格式如下：
{
  "answer": "简明直接的中文结论（不超过 120 字，说明推荐哪几个以及理由/余量）",
  "matchedPartIds": ["匹配到的器件 id 数组，按推荐度排序，最多 6 个"]
}
规则：只能从库存列表中推荐真实存在的器件 id，库存为 0 的需特别提醒或排在后面。`;

  const compactStock = inventorySummary.slice(0, 300);
  const rawReply = await callOpenAiChat(cfg, [
    { role: 'system', content: systemPrompt },
    {
      role: 'user',
      content: `库存列表：\n${JSON.stringify(compactStock)}\n\n问题：${question.trim()}`,
    },
  ]);

  const parsed = extractJsonBlock(rawReply) as Record<string, unknown>;
  const validIds = new Set(compactStock.map((p) => p.id));
  const ids = Array.isArray(parsed?.matchedPartIds)
    ? parsed.matchedPartIds.map(String).filter((id) => validIds.has(id))
    : [];

  return {
    answer: String(parsed?.answer || '已完成检索').trim(),
    matchedPartIds: ids,
  };
}
