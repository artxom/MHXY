import {
  CanonicalCategory,
  FABAO_JINGHUA_ITEMS,
  LOW_NEIDAN_ITEMS,
  LOW_SHOUJUE_ITEMS,
  normalizeCanonicalItem,
  normalizeCategory,
} from './catalog';
import type { WorkerEnv } from './github';

export interface VlmCellMeta {
  index: number;
  cellId: string;
  categoryHint?: string;
}

export interface VlmCellsRequest {
  mode: 'cells';
  imageDataUrl: string;
  categoryHint?: string;
  cells: VlmCellMeta[];
}

export interface VlmFullRequest {
  mode: 'full';
  imageDataUrl: string;
  categoryHint?: string;
  includeBag?: boolean;
}

export type VlmRecognizeRequest = VlmCellsRequest | VlmFullRequest;

export interface VlmCellPrediction {
  index: number;
  cellId: string;
  category: CanonicalCategory | null;
  itemName: string | null;
  quantity: number;
  confidence: number;
  isNonTarget: boolean;
  reason?: string;
}

export interface VlmFullPredictionItem {
  category: CanonicalCategory;
  itemName: string;
  quantity: number;
  confidence: number;
}

export function isVlmConfigured(env: WorkerEnv): boolean {
  return Boolean(
    env.VLM_BASE_URL?.trim() && env.VLM_API_KEY?.trim() && env.VLM_MODEL?.trim(),
  );
}

function buildCatalogPromptBlock(categoryHint?: string): string {
  const hintCat = categoryHint && categoryHint !== 'auto' ? normalizeCategory(categoryHint) : null;
  const sections: string[] = [];

  if (!hintCat || hintCat === '低级兽诀') {
    sections.push(`【低级兽诀（45种，不可堆叠，数量恒为1）】\n${LOW_SHOUJUE_ITEMS.join('、')}`);
  }
  if (!hintCat || hintCat === '低级内丹') {
    sections.push(`【低级内丹（23种，蓝色灵珠图标，不可堆叠，数量恒为1）】\n${LOW_NEIDAN_ITEMS.join('、')}`);
  }
  if (!hintCat || hintCat === '法宝') {
    sections.push(`【法宝精华（34种，可堆叠，看右下角白色数字角标，默认1；遇到“法宝碎片”一律标记 is_non_target=true）】\n${FABAO_JINGHUA_ITEMS.join('、')}`);
  }

  return sections.join('\n\n');
}

function extractJsonObject(raw: string): Record<string, unknown> {
  const trimmed = raw.trim();
  // Strip ```json ... ``` fences if present
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
  try {
    const parsed = JSON.parse(candidate);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fallback: locate outermost { ... }
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      const parsed = JSON.parse(candidate.slice(start, end + 1));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    }
  }
  throw new Error('视觉模型返回结果不是有效 JSON');
}

async function callOpenAiCompatibleVision(
  env: WorkerEnv,
  systemPrompt: string,
  userPrompt: string,
  imageDataUrl: string,
): Promise<Record<string, unknown>> {
  const baseUrl = env.VLM_BASE_URL!.trim().replace(/\/+$/, '');
  const endpoint = baseUrl.endsWith('/chat/completions')
    ? baseUrl
    : `${baseUrl}/chat/completions`;

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.VLM_API_KEY!.trim()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: env.VLM_MODEL!.trim(),
      temperature: 0.1,
      max_tokens: 2048,
      messages: [
        { role: 'system', content: systemPrompt },
        {
          role: 'user',
          content: [
            { type: 'text', text: userPrompt },
            {
              type: 'image_url',
              image_url: {
                url: imageDataUrl,
                detail: 'high',
              },
            },
          ],
        },
      ],
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`视觉模型接口返回 HTTP ${resp.status}: ${errText.slice(0, 260)}`);
  }

  const data = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string | Array<{ text?: string }> } }>;
  };
  const msgContent = data.choices?.[0]?.message?.content;
  let text = '';
  if (typeof msgContent === 'string') {
    text = msgContent;
  } else if (Array.isArray(msgContent)) {
    text = msgContent.map((p) => p.text ?? '').join('\n');
  }
  if (!text.trim()) {
    throw new Error('视觉模型返回空内容');
  }
  return extractJsonObject(text);
}

export async function runVlmRecognize(
  env: WorkerEnv,
  req: VlmRecognizeRequest,
): Promise<Record<string, unknown>> {
  if (!isVlmConfigured(env)) {
    throw new Error('Worker 尚未配置视觉大模型（VLM_BASE_URL / VLM_API_KEY / VLM_MODEL）');
  }

  if (!req.imageDataUrl || !req.imageDataUrl.startsWith('data:image/')) {
    throw new Error('缺少有效的图片 DataURL');
  }
  if (req.imageDataUrl.length > 4_500_000) {
    throw new Error('图片体积过大，请压缩后再试');
  }

  const catalogBlock = buildCatalogPromptBlock(req.categoryHint);

  if (req.mode === 'cells') {
    const cells = Array.isArray(req.cells) ? req.cells.slice(0, 25) : [];
    if (cells.length === 0) {
      throw new Error('待识别格子列表为空');
    }

    const systemPrompt =
      '你是《梦幻西游》手游仓库物品视觉识别专家。你必须严格仅输出纯 JSON，不要输出任何额外说明文字。' +
      '所有物品名称必须严格从给定的标准目录中选取，严禁编造目录外名称。';

    const userPrompt = [
      `下面是一张拼图，包含 ${cells.length} 个带编号（#1 ~ #${cells.length}）的游戏物品格子截图。`,
      '请逐个识别每个编号格子的物品分类、标准名称和堆叠数量：',
      '- 低级兽诀看卷轴底部的白色描边中文名称（不可堆叠，quantity=1）；',
      '- 低级内丹看蓝色灵珠内部白色图腾（不可堆叠，quantity=1）；',
      '- 法宝精华看图标与右下角堆叠数字（无数字则 quantity=1；如果图标是“法宝碎片”或其它杂物/宝石/金柳露/强化石等非目标物品，请设 is_non_target=true）。',
      '',
      catalogBlock,
      '',
      '严格返回如下 JSON 结构：',
      '{"cells":[{"index":1,"category":"低级兽诀|低级内丹|法宝|null","item_name":"标准名称或null","quantity":1,"confidence":0.95,"is_non_target":false,"reason":""}]}',
    ].join('\n');

    const rawObj = await callOpenAiCompatibleVision(
      env,
      systemPrompt,
      userPrompt,
      req.imageDataUrl,
    );

    const rawCells = Array.isArray(rawObj.cells) ? rawObj.cells : [];
    const byIndex = new Map<number, Record<string, unknown>>();
    for (const entry of rawCells) {
      if (entry && typeof entry === 'object') {
        const rec = entry as Record<string, unknown>;
        const idx = Number(rec.index);
        if (Number.isFinite(idx)) {
          byIndex.set(idx, rec);
        }
      }
    }

    const predictions: VlmCellPrediction[] = cells.map((meta) => {
      const rec = byIndex.get(meta.index);
      if (!rec) {
        return {
          index: meta.index,
          cellId: meta.cellId,
          category: null,
          itemName: null,
          quantity: 0,
          confidence: 0,
          isNonTarget: false,
          reason: '模型未返回该格结果',
        };
      }

      const isNonTarget = Boolean(rec.is_non_target);
      const rawCat = rec.category ?? meta.categoryHint ?? req.categoryHint;
      const rawName = rec.item_name;
      if (isNonTarget || String(rawName ?? '').includes('碎片')) {
        return {
          index: meta.index,
          cellId: meta.cellId,
          category: normalizeCategory(rawCat),
          itemName: null,
          quantity: 0,
          confidence: Number(rec.confidence ?? 0.9) || 0.9,
          isNonTarget: true,
          reason: String(rec.reason ?? '非目标摆摊物品'),
        };
      }

      // Try explicit category first, then search all 3 categories if model omitted/mis-tagged category
      let normalized = normalizeCanonicalItem(rawCat, rawName);
      if (!normalized && typeof rawName === 'string') {
        for (const fallbackCat of ['低级兽诀', '低级内丹', '法宝'] as const) {
          normalized = normalizeCanonicalItem(fallbackCat, rawName);
          if (normalized) break;
        }
      }

      const rawQty = Math.max(1, Math.min(999, Math.floor(Number(rec.quantity ?? 1) || 1)));
      const conf = Math.max(0, Math.min(0.99, Number(rec.confidence ?? 0.88) || 0.88));

      if (!normalized) {
        return {
          index: meta.index,
          cellId: meta.cellId,
          category: normalizeCategory(rawCat),
          itemName: null,
          quantity: 0,
          confidence: 0,
          isNonTarget: false,
          reason: rawName ? `识别结果「${String(rawName)}」不在标准目录内` : '无法辨认',
        };
      }

      return {
        index: meta.index,
        cellId: meta.cellId,
        category: normalized.category,
        itemName: normalized.itemName,
        quantity: normalized.category === '法宝' ? rawQty : 1,
        confidence: conf,
        isNonTarget: false,
      };
    });

    return {
      ok: true,
      mode: 'cells',
      model: env.VLM_MODEL,
      predictions,
    };
  }

  // Full screenshot VLM recognition mode
  const systemPrompt =
    '你是《梦幻西游》手游仓库截图盘点专家。你必须严格仅输出纯 JSON，不要包含 Markdown 以外的任何解释。' +
    '只统计标准目录内的【低级兽诀】【低级内丹】【法宝精华】，忽略法宝碎片与其它杂物。';

  const scopeHint = req.includeBag
    ? '请同时盘点左侧“仓库”和右侧“我的包裹”中的目标物品。'
    : '仅盘点左侧“仓库”网格（或裁剪截图中的仓库格子）里的目标物品，忽略右侧“我的包裹”。';

  const userPrompt = [
    scopeHint,
    '注意：同一物品如果占了多个格子，请累加总数量；法宝精华若有右下角白色堆叠数字，请按数字累加（无数字记为1）；法宝碎片请直接忽略。',
    '',
    catalogBlock,
    '',
    '严格返回如下 JSON：',
    '{"detected_category":"低级兽诀|低级内丹|法宝|null","warehouse_tab_text":"","pagination_text":"","items":[{"category":"低级兽诀|低级内丹|法宝","item_name":"标准名称","quantity":1,"confidence":0.95}]}',
  ].join('\n');

  const rawObj = await callOpenAiCompatibleVision(
    env,
    systemPrompt,
    userPrompt,
    req.imageDataUrl,
  );

  const rawItems = Array.isArray(rawObj.items) ? rawObj.items : [];
  const merged = new Map<string, VlmFullPredictionItem>();

  for (const entry of rawItems) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const rawName = rec.item_name;
    if (String(rawName ?? '').includes('碎片')) continue;
    let normalized = normalizeCanonicalItem(rec.category ?? req.categoryHint, rawName);
    if (!normalized && typeof rawName === 'string') {
      for (const fallbackCat of ['低级兽诀', '低级内丹', '法宝'] as const) {
        normalized = normalizeCanonicalItem(fallbackCat, rawName);
        if (normalized) break;
      }
    }
    if (!normalized) continue;
    const qty = Math.max(1, Math.min(999, Math.floor(Number(rec.quantity ?? 1) || 1)));
    const conf = Math.max(0.5, Math.min(0.99, Number(rec.confidence ?? 0.9) || 0.9));
    const key = `${normalized.category}::${normalized.itemName}`;
    const prev = merged.get(key);
    if (prev) {
      prev.quantity += qty;
      prev.confidence = Math.min(prev.confidence, conf);
    } else {
      merged.set(key, {
        category: normalized.category,
        itemName: normalized.itemName,
        quantity: qty,
        confidence: conf,
      });
    }
  }

  return {
    ok: true,
    mode: 'full',
    model: env.VLM_MODEL,
    detectedCategory: normalizeCategory(rawObj.detected_category),
    warehouseTabText: String(rawObj.warehouse_tab_text ?? ''),
    paginationText: String(rawObj.pagination_text ?? ''),
    items: Array.from(merged.values()),
  };
}
