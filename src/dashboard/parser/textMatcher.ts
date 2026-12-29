/**
 * Pure text normalization, OCR confusion correction, fuzzy matching, and
 * stack-quantity / pagination parsing for MHXY warehouse screenshots.
 *
 * Mirrors `tools/stall-monitor/src/stall_monitor/inventory_parser.py`.
 */

import { FALLBACK_STALL_CATALOG } from '@/components/stall-monitor/previewData';
import type { InventoryParseCandidate, StallCategoryName } from '@shared/types';

const LOW_SHOUJUE_ITEMS: readonly string[] =
  FALLBACK_STALL_CATALOG.categories.find((c) => c.key === '低级兽诀')?.items ?? [];
const LOW_NEIDAN_ITEMS: readonly string[] =
  FALLBACK_STALL_CATALOG.categories.find((c) => c.key === '低级内丹')?.items ?? [];
const FABAO_JINGHUA_ITEMS: readonly string[] =
  FALLBACK_STALL_CATALOG.categories.find((c) => c.key === '法宝')?.items ?? [];

const LOW_SHOUJUE_SET = new Set(LOW_SHOUJUE_ITEMS);
const LOW_NEIDAN_SET = new Set(LOW_NEIDAN_ITEMS);

const CJK_ONLY_RE = /[^\u4e00-\u9fff]+/g;
const PAGINATION_RE = /(\d{1,2})\s*\/\s*(\d{1,2})/;

// Common Vision & Tesseract OCR confusions on tiny white-stroked 兽诀 labels
const SHOUJUE_OCR_CONFUSIONS: Record<string, string> = {
  偷袋: '偷袭',
  偷爽: '偷袭',
  偷装: '偷袭',
  偷表: '偷袭',
  国法: '固法',
  因法: '固法',
  同法: '固法',
  团法: '固法',
  回法: '固法',
  必茶: '必杀',
  必余: '必杀',
  连缶: '连击',
  连市: '连击',
  连出: '连击',
  反市: '反击',
  反辰: '反震',
  反展: '反震',
  招驾: '招架',
  法术招驾: '法术招架',
  迟纯: '迟钝',
  迟顿: '迟钝',
  驱免: '驱鬼',
  驱魔: '驱鬼',
  落石: '落岩',
  落岸: '落岩',
  水功: '水攻',
  水政: '水攻',
  烈人: '烈火',
  跃讲: '跃进',
  法术跃讲: '法术跃进',
  协仿: '协防',
  先友: '先发',
  魔之必: '魔之心',
  神佑复主: '神佑复生',
  神佑复牛: '神佑复生',
  精神集申: '精神集中',
  法术波功: '法术波动',
  法术连市: '法术连击',
  法术暴市: '法术暴击',
  鬼魂术: '鬼魂',
  雷吸: '雷属性吸收',
  土吸: '土属性吸收',
  水吸: '水属性吸收',
  火吸: '火属性吸收',
  雷吸收: '雷属性吸收',
  土吸收: '土属性吸收',
  水吸收: '水属性吸收',
  火吸收: '火属性吸收',
};

export function extractCjkOnly(text: string): string {
  return (text || '').replace(CJK_ONLY_RE, '');
}

export function cleanTabPillText(rawTexts: readonly string[]): string {
  const joined = rawTexts
    .map((t) => (t || '').trim())
    .filter(Boolean)
    .join(' ')
    .trim();
  if (!joined) return '';
  return joined
    .replace(/[\s]*[Vv∨ˇ>]+$/, '')
    .trim()
    .replace(/\s*[·•・‧.]+\s*/g, '·')
    .replace(/\s+/g, '·');
}

export function inferCategoryFromTabText(tabText: string): StallCategoryName | null {
  if (!tabText) return null;
  const compact = extractCjkOnly(tabText);
  if (!compact) return null;
  if (LOW_SHOUJUE_SET.has(compact) || LOW_NEIDAN_SET.has(compact)) return null;
  if (compact.includes('法术') || compact === '固法' || compact === '御法') return null;

  if (
    compact.includes('兽诀') ||
    compact.includes('兽决') ||
    compact.includes('要诀') ||
    compact.includes('魔兽') ||
    compact === '兽'
  ) {
    return '低级兽诀';
  }
  if (compact.includes('内丹') || compact === '内' || compact === '丹') {
    return '低级内丹';
  }
  if (compact.includes('法宝') || compact.includes('精华') || compact === '法' || compact === '宝') {
    return '法宝';
  }
  return null;
}

export function extractPagination(rawTexts: readonly string[]): string {
  for (const t of rawTexts) {
    const m = PAGINATION_RE.exec(t || '');
    if (m) {
      return `${Number(m[1])}/${Number(m[2])}`;
    }
  }
  return '';
}

export function parseStackQuantity(rawTexts: readonly string[]): {
  value: number | null;
  raw: string;
} {
  const cleaned = rawTexts.map((t) => (t || '').trim()).filter(Boolean);
  const raw = cleaned.join(' ');
  for (const txt of cleaned) {
    if (/[A-Za-z\u4e00-\u9fff]{2,}/.test(txt)) continue;
    const digits = txt.replace(/\D+/g, '');
    if (!digits) continue;
    const val = Number(digits);
    if (Number.isInteger(val) && val >= 1 && val <= 999) {
      return { value: val, raw: txt };
    }
  }
  return { value: null, raw };
}

/** Longest-common-subsequence similarity ratio in [0, 1] (approximates difflib.SequenceMatcher). */
function sequenceRatio(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const m = a.length;
  const n = b.length;
  const dp: number[] = new Array(n + 1).fill(0);
  for (let i = 1; i <= m; i += 1) {
    let prev = 0;
    for (let j = 1; j <= n; j += 1) {
      const temp = dp[j];
      if (a[i - 1] === b[j - 1]) {
        dp[j] = prev + 1;
      } else {
        dp[j] = Math.max(dp[j], dp[j - 1]);
      }
      prev = temp;
    }
  }
  return (2 * dp[n]) / (m + n);
}

function sharedCharCount(a: string, b: string): number {
  const setA = new Set(a);
  let shared = 0;
  for (const ch of new Set(b)) {
    if (setA.has(ch)) shared += 1;
  }
  return shared;
}

export function matchShoujueOcrTexts(
  primTexts: readonly string[],
  altTexts: readonly string[],
): { candidates: InventoryParseCandidate[]; rawText: string } {
  const inputs: Array<{ cjk: string; weight: number }> = [];
  const seen = new Set<string>();
  let rawText = '';

  const add = (text: string, weight: number, isPrimary: boolean) => {
    const trimmed = (text || '').trim();
    if (!trimmed) return;
    if (isPrimary && !rawText) rawText = trimmed;
    const cjk = extractCjkOnly(trimmed);
    if (cjk && !seen.has(cjk)) {
      seen.add(cjk);
      inputs.push({ cjk, weight });
    }
  };

  for (const t of primTexts) add(t, 1.0, true);
  if (primTexts.length >= 2) add(primTexts.join(''), 0.99, true);
  for (const t of altTexts) add(t, 0.94, false);
  if (altTexts.length >= 2) add(altTexts.join(''), 0.93, false);
  if (!rawText && altTexts.length > 0) rawText = altTexts.join('').trim();

  if (inputs.length === 0) {
    return { candidates: [], rawText };
  }

  const bestByItem = new Map<string, number>();
  const record = (item: string, score: number) => {
    const s = Math.round(Math.min(0.999, Math.max(0, score)) * 10000) / 10000;
    if (s > (bestByItem.get(item) ?? 0)) {
      bestByItem.set(item, s);
    }
  };

  for (const { cjk, weight } of inputs) {
    if (LOW_SHOUJUE_SET.has(cjk)) {
      record(cjk, 0.99 * weight);
      continue;
    }

    const mapped = SHOUJUE_OCR_CONFUSIONS[cjk];
    if (mapped && LOW_SHOUJUE_SET.has(mapped)) {
      record(mapped, 0.93 * weight);
    }

    for (const item of LOW_SHOUJUE_ITEMS) {
      if (item === cjk) {
        record(item, 0.99 * weight);
      } else if (item.length >= 2 && cjk.includes(item) && cjk.length <= item.length + 2) {
        record(item, 0.90 * weight);
      } else if (cjk.length >= 2 && item.includes(cjk) && item.length <= cjk.length + 2) {
        const ratio = cjk.length / item.length;
        record(item, (0.68 + 0.20 * ratio) * weight);
      } else {
        const shared = sharedCharCount(cjk, item);
        if (shared === 0) continue;
        if (item.length === 1) {
          if (cjk === item) record(item, 0.99 * weight);
          continue;
        }
        const ratio = sequenceRatio(cjk, item);
        const lenBonus = cjk.length === item.length ? 0.08 : 0;
        const score = (ratio * 0.84 + lenBonus) * weight;
        if (score >= 0.42) {
          record(item, score);
        }
      }
    }
  }

  const candidates: InventoryParseCandidate[] = Array.from(bestByItem.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
    .slice(0, 3)
    .map(([itemName, confidence]) => ({
      category: '低级兽诀',
      itemName,
      confidence,
    }));

  return { candidates, rawText };
}

export function matchFabaoOcrTexts(
  primTexts: readonly string[],
  altTexts: readonly string[],
): {
  candidates: InventoryParseCandidate[];
  rawText: string;
  isSuipian: boolean;
} {
  const allTexts = [...primTexts, ...altTexts]
    .map((t) => (t || '').trim())
    .filter(Boolean);
  const rawText = allTexts[0] ?? '';

  for (const t of allTexts) {
    const cjk = extractCjkOnly(t);
    if (cjk.includes('碎片')) {
      return { candidates: [], rawText: rawText || '法宝碎片', isSuipian: true };
    }
  }

  const bestByItem = new Map<string, number>();
  allTexts.forEach((t, idx) => {
    const cjk = extractCjkOnly(t);
    if (!cjk) return;
    const w = idx < primTexts.length ? 1.0 : 0.94;
    for (const item of FABAO_JINGHUA_ITEMS) {
      const base = item.endsWith('·精华') ? item.slice(0, -3) : item;
      if (base.length >= 2 && (base === cjk || cjk.includes(base))) {
        bestByItem.set(item, Math.max(bestByItem.get(item) ?? 0, Math.round(0.92 * w * 10000) / 10000));
      } else {
        const ratio = sequenceRatio(cjk, base);
        if (ratio >= 0.65 && sharedCharCount(cjk, base) >= 2) {
          bestByItem.set(
            item,
            Math.max(bestByItem.get(item) ?? 0, Math.round(ratio * 0.85 * w * 10000) / 10000),
          );
        }
      }
    }
  });

  const candidates: InventoryParseCandidate[] = Array.from(bestByItem.entries())
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'zh-CN'))
    .slice(0, 3)
    .map(([itemName, confidence]) => ({
      category: '法宝',
      itemName,
      confidence,
    }));

  return { candidates, rawText, isSuipian: false };
}
