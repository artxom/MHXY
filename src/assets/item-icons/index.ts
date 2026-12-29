export type CanonicalItemCategory = '低级兽诀' | '低级内丹' | '法宝';

export type ShoujueSkillFamily =
  | 'physical'
  | 'magic'
  | 'survival'
  | 'absorption'
  | 'utility';

export type AbsorptionElement = 'thunder' | 'earth' | 'water' | 'fire';

export interface ShoujueEmblemSpec {
  readonly canonicalName: string;
  readonly glyph: string;
  readonly family: ShoujueSkillFamily;
  readonly familyLabel: string;
  readonly element?: AbsorptionElement;
}

// ============================================================================
// Vite Static Asset Glob Maps (34 法宝精华 + 23 低级内丹 = 57 official PNGs)
// ============================================================================

const fabaoAssetModules = import.meta.glob('./fabao/*.png', {
  eager: true,
  import: 'default',
}) as Record<string, string>;

const neidanAssetModules = import.meta.glob('./neidan/*.png', {
  eager: true,
  import: 'default',
}) as Record<string, string>;

function extractSlugFromGlobPath(filePath: string): string {
  const filename = filePath.split('/').pop() ?? filePath;
  return filename.replace(/\.png$/i, '');
}

const fabaoUrlBySlug = new Map<string, string>();
for (const [filePath, url] of Object.entries(fabaoAssetModules)) {
  if (typeof url === 'string' && url.length > 0) {
    fabaoUrlBySlug.set(extractSlugFromGlobPath(filePath), url);
  }
}

const neidanUrlBySlug = new Map<string, string>();
for (const [filePath, url] of Object.entries(neidanAssetModules)) {
  if (typeof url === 'string' && url.length > 0) {
    neidanUrlBySlug.set(extractSlugFromGlobPath(filePath), url);
  }
}

// ============================================================================
// Canonical 102-Item Slug & Emblem Tables
// ============================================================================

export const CANONICAL_FABAO_SLUGS: readonly (readonly [string, string])[] = [
  ['碧玉葫芦·精华', 'bi-yu-hu-lu'],
  ['飞剑·精华', 'fei-jian'],
  ['风袋·精华', 'feng-dai'],
  ['附灵玉·精华', 'fu-ling-yu'],
  ['九黎战鼓·精华', 'jiu-li-zhan-gu'],
  ['盘龙壁·精华', 'pan-long-bi'],
  ['神行飞剑·精华', 'shen-xing-fei-jian'],
  ['汇灵盏·精华', 'hui-ling-zhan'],
  ['八阵旗·精华', 'ba-zhen-qi'],
  ['琉璃罩·精华', 'liu-li-zhao'],
  ['九梵清莲·精华', 'jiu-fan-qing-lian'],
  ['金甲仙衣·精华', 'jin-jia-xian-yi'],
  ['无相灵印·精华', 'wu-xiang-ling-yin'],
  ['落雨金钱·精华', 'luo-yu-jin-qian'],
  ['招魂幡·精华', 'zhao-hun-fan'],
  ['醒神笔·精华', 'xing-shen-bi'],
  ['两仪灵鼓·精华', 'liang-yi-ling-gu'],
  ['降魔斗篷·精华', 'xiang-mo-dou-peng'],
  ['七宝玲珑灯·精华', 'qi-bao-ling-long-deng'],
  ['乾坤玄火塔·精华', 'qian-kun-xuan-huo-ta'],
  ['苍白纸人·精华', 'cang-bai-zhi-ren'],
  ['无尘扇·精华', 'wu-chen-shan'],
  ['无魂傀儡·精华', 'wu-hun-kui-lei'],
  ['番天印·精华', 'fan-tian-yin'],
  ['惊魂铃·精华', 'jing-hun-ling'],
  ['混元伞·精华', 'hun-yuan-san'],
  ['捆仙绳·精华', 'kun-xian-sheng'],
  ['暴雨梨花·精华', 'bao-yu-li-hua'],
  ['通灵号·精华', 'tong-ling-hao'],
  ['无量经·精华', 'wu-liang-jing'],
  ['安魂咒·精华', 'an-hun-zhou'],
  ['玄武甲·精华', 'xuan-wu-jia'],
  ['朱雀盾·精华', 'zhu-que-dun'],
  ['清心咒·精华', 'qing-xin-zhou'],
] as const;

export const CANONICAL_NEIDAN_SLUGS: readonly (readonly [string, string])[] = [
  ['迅敏', 'xun-min'],
  ['狂怒', 'kuang-nu'],
  ['阴伤', 'yin-shang'],
  ['连环', 'lian-huan'],
  ['勘破', 'kan-po'],
  ['无畏', 'wu-wei'],
  ['愤恨', 'fen-hen'],
  ['奇袭', 'qi-xi'],
  ['焦渴', 'jiao-ke'],
  ['静岳', 'jing-yue'],
  ['擅咒', 'shan-zhou'],
  ['灵光', 'ling-guang'],
  ['灵身', 'ling-shen'],
  ['狙刺', 'ju-ci'],
  ['圣洁', 'sheng-jie'],
  ['顺势', 'shun-shi'],
  ['矫健', 'jiao-jian'],
  ['御法', 'yu-fa'],
  ['坚甲', 'jian-jia'],
  ['慧心', 'hui-xin'],
  ['自然', 'zi-ran'],
  ['护佑', 'hu-you'],
  ['了然', 'liao-ran'],
] as const;

export const CANONICAL_SHOUJUE_SPECS: readonly ShoujueEmblemSpec[] = [
  // 物理攻 (12)
  { canonicalName: '必杀', glyph: '必杀', family: 'physical', familyLabel: '物理攻' },
  { canonicalName: '连击', glyph: '连击', family: 'physical', familyLabel: '物理攻' },
  { canonicalName: '强力', glyph: '强力', family: 'physical', familyLabel: '物理攻' },
  { canonicalName: '突进', glyph: '突进', family: 'physical', familyLabel: '物理攻' },
  { canonicalName: '偷袭', glyph: '偷袭', family: 'physical', familyLabel: '物理攻' },
  { canonicalName: '吸血', glyph: '吸血', family: 'physical', familyLabel: '物理攻' },
  { canonicalName: '反击', glyph: '反击', family: 'physical', familyLabel: '物理攻' },
  { canonicalName: '驱鬼', glyph: '驱鬼', family: 'physical', familyLabel: '物理攻' },
  { canonicalName: '毒', glyph: '毒', family: 'physical', familyLabel: '物理攻' },
  { canonicalName: '协力', glyph: '协力', family: 'physical', familyLabel: '物理攻' },
  { canonicalName: '跃进', glyph: '跃进', family: 'physical', familyLabel: '物理攻' },
  { canonicalName: '先发', glyph: '先发', family: 'physical', familyLabel: '物理攻' },

  // 法系 (10)
  { canonicalName: '法术暴击', glyph: '法暴', family: 'magic', familyLabel: '法系' },
  { canonicalName: '法术连击', glyph: '法连', family: 'magic', familyLabel: '法系' },
  { canonicalName: '法术波动', glyph: '法波', family: 'magic', familyLabel: '法系' },
  { canonicalName: '魔之心', glyph: '魔心', family: 'magic', familyLabel: '法系' },
  { canonicalName: '会心', glyph: '会心', family: 'magic', familyLabel: '法系' },
  { canonicalName: '法术跃进', glyph: '法跃', family: 'magic', familyLabel: '法系' },
  { canonicalName: '雷击', glyph: '雷击', family: 'magic', familyLabel: '法系' },
  { canonicalName: '落岩', glyph: '落岩', family: 'magic', familyLabel: '法系' },
  { canonicalName: '水攻', glyph: '水攻', family: 'magic', familyLabel: '法系' },
  { canonicalName: '烈火', glyph: '烈火', family: 'magic', familyLabel: '法系' },

  // 生存 (11)
  { canonicalName: '神佑复生', glyph: '神佑', family: 'survival', familyLabel: '生存' },
  { canonicalName: '再生', glyph: '再生', family: 'survival', familyLabel: '生存' },
  { canonicalName: '招架', glyph: '招架', family: 'survival', familyLabel: '生存' },
  { canonicalName: '反震', glyph: '反震', family: 'survival', familyLabel: '生存' },
  { canonicalName: '防御', glyph: '防御', family: 'survival', familyLabel: '生存' },
  { canonicalName: '固法', glyph: '固法', family: 'survival', familyLabel: '生存' },
  { canonicalName: '幸运', glyph: '幸运', family: 'survival', familyLabel: '生存' },
  { canonicalName: '鬼魂', glyph: '鬼魂', family: 'survival', familyLabel: '生存' },
  { canonicalName: '强壮', glyph: '强壮', family: 'survival', familyLabel: '生存' },
  { canonicalName: '法术招架', glyph: '法架', family: 'survival', familyLabel: '生存' },
  { canonicalName: '协防', glyph: '协防', family: 'survival', familyLabel: '生存' },

  // 吸收 (4)
  {
    canonicalName: '雷属性吸收',
    glyph: '雷吸',
    family: 'absorption',
    familyLabel: '吸收',
    element: 'thunder',
  },
  {
    canonicalName: '土属性吸收',
    glyph: '土吸',
    family: 'absorption',
    familyLabel: '吸收',
    element: 'earth',
  },
  {
    canonicalName: '水属性吸收',
    glyph: '水吸',
    family: 'absorption',
    familyLabel: '吸收',
    element: 'water',
  },
  {
    canonicalName: '火属性吸收',
    glyph: '火吸',
    family: 'absorption',
    familyLabel: '吸收',
    element: 'fire',
  },

  // 功能 (8)
  { canonicalName: '冥思', glyph: '冥思', family: 'utility', familyLabel: '功能' },
  { canonicalName: '神迹', glyph: '神迹', family: 'utility', familyLabel: '功能' },
  { canonicalName: '敏捷', glyph: '敏捷', family: 'utility', familyLabel: '功能' },
  { canonicalName: '迟钝', glyph: '迟钝', family: 'utility', familyLabel: '功能' },
  { canonicalName: '永恒', glyph: '永恒', family: 'utility', familyLabel: '功能' },
  { canonicalName: '精神集中', glyph: '精神', family: 'utility', familyLabel: '功能' },
  { canonicalName: '隐身', glyph: '隐身', family: 'utility', familyLabel: '功能' },
  { canonicalName: '感知', glyph: '感知', family: 'utility', familyLabel: '功能' },
] as const;

// ============================================================================
// Normalization & Lookup Indices
// ============================================================================

const SEPARATOR_PATTERN = /[\s·•・‧.。\-_－—]+/g;

export function normalizeItemCategory(category: string): CanonicalItemCategory | null {
  const trimmed = category.trim();
  const lower = trimmed.toLowerCase();
  if (
    trimmed === '法宝' ||
    trimmed === '法宝精华' ||
    lower === 'fabao' ||
    lower === 'fabao_jinghua'
  ) {
    return '法宝';
  }
  if (
    trimmed === '低级内丹' ||
    trimmed === '内丹' ||
    lower === 'neidan' ||
    lower === 'low_neidan'
  ) {
    return '低级内丹';
  }
  if (
    trimmed === '低级兽诀' ||
    trimmed === '低级兽决' ||
    trimmed === '兽诀' ||
    trimmed === '兽决' ||
    trimmed === '魔兽要诀' ||
    trimmed === '魔兽要决' ||
    lower === 'shoujue' ||
    lower === 'low_shoujue'
  ) {
    return '低级兽诀';
  }
  return null;
}

export function compactItemLookupName(itemName: string): string {
  return itemName
    .trim()
    .replace(/兽决/g, '兽诀')
    .replace(SEPARATOR_PATTERN, '');
}

function normalizeFabaoLookupKey(itemName: string): string {
  const compact = compactItemLookupName(itemName);
  if (compact.endsWith('精华')) {
    return compact.slice(0, -2);
  }
  return compact;
}

const fabaoUrlByKey = new Map<string, string>();
for (const [canonicalName, slug] of CANONICAL_FABAO_SLUGS) {
  const url = fabaoUrlBySlug.get(slug);
  if (url) {
    fabaoUrlByKey.set(normalizeFabaoLookupKey(canonicalName), url);
  }
}

const neidanUrlByKey = new Map<string, string>();
for (const [canonicalName, slug] of CANONICAL_NEIDAN_SLUGS) {
  const url = neidanUrlBySlug.get(slug);
  if (url) {
    neidanUrlByKey.set(compactItemLookupName(canonicalName), url);
  }
}

const shoujueSpecByKey = new Map<string, ShoujueEmblemSpec>();
for (const spec of CANONICAL_SHOUJUE_SPECS) {
  shoujueSpecByKey.set(compactItemLookupName(spec.canonicalName), spec);
}

export function resolveItemIconUrl(category: string, itemName: string): string | null {
  const trimmedName = itemName.trim();
  if (!trimmedName) return null;

  const normalizedCategory = normalizeItemCategory(category);

  if (normalizedCategory === '法宝') {
    return fabaoUrlByKey.get(normalizeFabaoLookupKey(trimmedName)) ?? null;
  }

  if (normalizedCategory === '低级内丹') {
    const compact = compactItemLookupName(trimmedName);
    const direct = neidanUrlByKey.get(compact);
    if (direct) return direct;
    if (compact.endsWith('内丹')) {
      return neidanUrlByKey.get(compact.slice(0, -2)) ?? null;
    }
    return null;
  }

  if (normalizedCategory === '低级兽诀') {
    return null;
  }

  // Category omitted or unrecognized: attempt exact lookup across static icon sets.
  const fabaoFallback = fabaoUrlByKey.get(normalizeFabaoLookupKey(trimmedName));
  if (fabaoFallback) return fabaoFallback;

  const compact = compactItemLookupName(trimmedName);
  return neidanUrlByKey.get(compact) ?? null;
}

export function getShoujueEmblemSpec(itemName: string): ShoujueEmblemSpec | null {
  const compact = compactItemLookupName(itemName);
  if (!compact) return null;

  const direct = shoujueSpecByKey.get(compact);
  if (direct) return direct;

  let stripped = compact;
  if (stripped.startsWith('低级')) {
    stripped = stripped.slice(2);
  }
  if (stripped.endsWith('魔兽要诀')) {
    stripped = stripped.slice(0, -4);
  } else if (stripped.endsWith('兽诀')) {
    stripped = stripped.slice(0, -2);
  }
  return shoujueSpecByKey.get(stripped) ?? null;
}

export function getFallbackGlyph(itemName: string): string {
  const cleaned = compactItemLookupName(itemName)
    .replace(/精华$/u, '')
    .replace(/属性吸收$/u, '吸');
  if (!cleaned) return '物';
  const chars = Array.from(cleaned);
  return chars.slice(0, 2).join('');
}

export const ITEM_ICON_COUNTS = {
  fabao: CANONICAL_FABAO_SLUGS.length,
  neidan: CANONICAL_NEIDAN_SLUGS.length,
  shoujue: CANONICAL_SHOUJUE_SPECS.length,
  staticPngTotal: fabaoUrlByKey.size + neidanUrlByKey.size,
  catalogTotal:
    CANONICAL_FABAO_SLUGS.length +
    CANONICAL_NEIDAN_SLUGS.length +
    CANONICAL_SHOUJUE_SPECS.length,
} as const;
