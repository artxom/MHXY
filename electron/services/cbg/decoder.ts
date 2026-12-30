/**
 * High-precision decoder: CBG raw `equip_desc` (+ optional `get_equip_detail` envelope)
 * -> frozen `CharacterSnapshot` domain model (`src/shared/types.ts`).
 *
 * Every single formula matches NetEase's official CBG client parsers (`79.js` & `8165.js`)
 * documented in `research/cbg-protocol.md`.
 */

import crypto from 'node:crypto';
import type {
  CharacterGoldAssetsSummary,
  CharacterSnapshot,
  CultivationStats,
  EquipmentItem,
  EquipmentQiling,
  EquipmentSlot,
  FabaoItem,
  FabaoOrb,
  GemSlot,
  InventoryHighlight,
  ItemTradeBreakdownEntry,
  ItemTradeState,
  LevelBracket,
  LunhuiItem,
  MeridiansSummary,
  MountItem,
  PetEquipment,
  PetItem,
  PetNeidan,
  PetOrnament,
  PetRoleTag,
  PetSkill,
  PotentialsSummary,
  QilingPiece,
  QilingSetSummary,
  SixiangType,
  SnapshotSourceType,
  StarChartSummary,
  XingyinItem,
} from '../../../src/shared/types';
import {
  SECT_METADATA,
  type CbgDetailEnvelope,
  type CbgDictionaries,
} from './types';

export interface DecodeEquipDescOptions {
  dict: CbgDictionaries;
  sourceType: SnapshotSourceType;
  sourceUrl?: string;
  serverId?: string;
  serverName?: string;
  ordersn?: string;
  sharePriceFen?: number;
  detailEnvelope?: CbgDetailEnvelope;
  capturedAt?: string;
  /** Override current Unix timestamp (seconds) for deterministic bound/temp-locked evaluation */
  nowSec?: number;
  extraWarnings?: string[];
}

export const CBG_ITEM_ID_SHENDOUDOU = 34022;
export const CBG_ITEM_ID_BAOSHICHUI = 35012;
/** NetEase chunk_79.js permanent-bind cutoff: iTrade > now + 720 days (62,208,000s) */
export const CBG_BOUND_TRADE_OFFSET_SEC = 62_208_000;

function isTruthyFlag(val: unknown): boolean {
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return Number.isFinite(val) && val !== 0;
  if (typeof val === 'string') {
    const cleaned = val.trim().toLowerCase();
    if (!cleaned || cleaned === '0' || cleaned === 'false' || cleaned === 'no') {
      return false;
    }
    const asNum = Number(cleaned);
    if (Number.isFinite(asNum)) return asNum !== 0;
    return true;
  }
  return Boolean(val);
}

function resolveRawItemAmount(
  item: Record<string, unknown>,
  ex: Record<string, unknown>,
): number {
  const raw =
    item.iAmount !== undefined && item.iAmount !== null
      ? item.iAmount
      : ex.iAmount !== undefined && ex.iAmount !== null
        ? ex.iAmount
        : 1;
  return Math.max(0, toNum(raw, 0));
}

/**
 * Exact NetEase `chunk_79.js` bound / temp-locked classification for bag/warehouse items.
 * - `bound`: `iBind || iSystemBind || iAllowAuctionMask === 1 || iCbgShowBound === 1 || (iTrade > nowSec + 62_208_000)`
 * - `temp_locked`: `!bound && iTrade > nowSec`
 * - `tradable`: otherwise
 */
export function classifyItemTradeState(
  exinfo: Record<string, unknown>,
  nowSec: number = Math.floor(Date.now() / 1000),
): { state: ItemTradeState; unlockTs: number | null } {
  const iAllowAuctionMask = toNum(exinfo.iAllowAuctionMask, 0);
  const iTrade = toNum(exinfo.iTrade, 0);

  const isBound = Boolean(
    isTruthyFlag(exinfo.iBind) ||
      isTruthyFlag(exinfo.iSystemBind) ||
      iAllowAuctionMask === 1 ||
      isTruthyFlag(exinfo.iCbgShowBound) ||
      (iTrade > 0 && iTrade > nowSec + CBG_BOUND_TRADE_OFFSET_SEC),
  );

  if (isBound) {
    return { state: 'bound', unlockTs: null };
  }

  if (iTrade > 0 && iTrade > nowSec) {
    return { state: 'temp_locked', unlockTs: iTrade };
  }

  return { state: 'tradable', unlockTs: null };
}

function resolveInventoryItemName(
  iTypeStr: string,
  ex: Record<string, unknown>,
  dict: CbgDictionaries,
): { name: string; category?: string } {
  const cfg = dict.infoitem[iTypeStr] ?? dict.infopetequipitem[iTypeStr];
  let name = cfg?.cName ?? `物品#${iTypeStr}`;
  const itemLv = toNum(ex.iLevel, 0);
  if (name.startsWith('制造书') && itemLv > 0) {
    name = `${itemLv}级${name}`;
  } else if ((name.includes('百炼精铁') || name.includes('洗炼石')) && itemLv > 0) {
    name = `${itemLv}级${name}`;
  } else if (name.includes('修复石') && cfg?.ymsg) {
    name = `${cfg.ymsg}级${name}`;
  }
  return {
    name,
    ...(cfg?.ytype ? { category: cfg.ytype } : {}),
  };
}

/**
 * Aggregates bag (`item_list`) + warehouse (`ware_item_list`) items by `iType` & trade state
 * (`tradable` / `tempLocked` / `bound`), tracks `timebag_item_list` separately, and strictly
 * excludes `recycle_item_list`.
 */
export function extractItemTradeBreakdown(
  itemEquip: Record<string, unknown>,
  dict: CbgDictionaries,
  nowSec: number = Math.floor(Date.now() / 1000),
): {
  itemTradeBreakdown: ItemTradeBreakdownEntry[];
  goldAssets: CharacterGoldAssetsSummary;
} {
  const byKey = new Map<string, ItemTradeBreakdownEntry>();

  const goldAssets: CharacterGoldAssetsSummary = {
    shendoudouTradable: 0,
    shendoudouTempLocked: 0,
    shendoudouBound: 0,
    shendoudouTimebag: 0,
    baoshichuiTradable: 0,
    baoshichuiTempLocked: 0,
    baoshichuiBound: 0,
    baoshichuiTimebag: 0,
    earliestUnlockTs: null,
  };

  const getOrCreate = (
    iTypeNum: number,
    name: string,
    category?: string,
  ): ItemTradeBreakdownEntry => {
    const mapKey = `${iTypeNum}:${name}`;
    let entry = byKey.get(mapKey);
    if (!entry) {
      entry = {
        iType: iTypeNum,
        name,
        ...(category ? { category } : {}),
        total: 0,
        tradable: 0,
        tempLocked: 0,
        bound: 0,
        timebag: 0,
        earliestUnlockTs: null,
      };
      byKey.set(mapKey, entry);
    }
    return entry;
  };

  const bagAndWare = [
    ...asArray(itemEquip.item_list),
    ...asArray(itemEquip.ware_item_list),
  ];

  for (const rawItem of bagAndWare) {
    const it = asRecord(rawItem);
    const iTypeStr = toStr(it.iType);
    const iTypeNum = toNum(it.iType, 0);
    const ex = asRecord(it.exinfo);
    const amount = resolveRawItemAmount(it, ex);
    if (amount <= 0) continue;

    const { name, category } = resolveInventoryItemName(iTypeStr, ex, dict);
    const entry = getOrCreate(iTypeNum, name, category);
    const { state, unlockTs } = classifyItemTradeState(ex, nowSec);

    entry.total += amount;
    if (state === 'bound') {
      entry.bound += amount;
    } else if (state === 'temp_locked') {
      entry.tempLocked += amount;
      if (
        unlockTs !== null &&
        (entry.earliestUnlockTs === null || unlockTs < entry.earliestUnlockTs)
      ) {
        entry.earliestUnlockTs = unlockTs;
      }
    } else {
      entry.tradable += amount;
    }

    if (iTypeNum === CBG_ITEM_ID_SHENDOUDOU) {
      if (state === 'bound') goldAssets.shendoudouBound += amount;
      else if (state === 'temp_locked') {
        goldAssets.shendoudouTempLocked += amount;
        if (
          unlockTs !== null &&
          (goldAssets.earliestUnlockTs === null || unlockTs < goldAssets.earliestUnlockTs)
        ) {
          goldAssets.earliestUnlockTs = unlockTs;
        }
      } else {
        goldAssets.shendoudouTradable += amount;
      }
    } else if (iTypeNum === CBG_ITEM_ID_BAOSHICHUI) {
      if (state === 'bound') goldAssets.baoshichuiBound += amount;
      else if (state === 'temp_locked') {
        goldAssets.baoshichuiTempLocked += amount;
        if (
          unlockTs !== null &&
          (goldAssets.earliestUnlockTs === null || unlockTs < goldAssets.earliestUnlockTs)
        ) {
          goldAssets.earliestUnlockTs = unlockTs;
        }
      } else {
        goldAssets.baoshichuiTradable += amount;
      }
    }
  }

  // Track timebag_item_list separately (excluded from tradable counts, never includes recycle_item_list)
  for (const rawItem of asArray(itemEquip.timebag_item_list)) {
    const it = asRecord(rawItem);
    const iTypeStr = toStr(it.iType);
    const iTypeNum = toNum(it.iType, 0);
    const ex = asRecord(it.exinfo);
    const amount = resolveRawItemAmount(it, ex);
    if (amount <= 0) continue;

    const { name, category } = resolveInventoryItemName(iTypeStr, ex, dict);
    const entry = getOrCreate(iTypeNum, name, category);
    entry.timebag += amount;

    if (iTypeNum === CBG_ITEM_ID_SHENDOUDOU) {
      goldAssets.shendoudouTimebag += amount;
    } else if (iTypeNum === CBG_ITEM_ID_BAOSHICHUI) {
      goldAssets.baoshichuiTimebag += amount;
    }
  }

  const itemTradeBreakdown = [...byKey.values()].sort(
    (a, b) => b.total + b.timebag - (a.total + a.timebag),
  );

  return { itemTradeBreakdown, goldAssets };
}

// ============================================================================
// Low-level Helpers
// ============================================================================

// NetEase official KV prop remap from CBG client module 47307 (legacy wenshi/item prop IDs)
const LEGACY_PROP_KV_REMAP: Record<string, string> = {
  '13:100': '17:100',
  '16:100': '18:100',
  '12:50': '19:100',
  '15:50': '20:100',
};

function parseKV(str: unknown): Array<[string, string]> {
  if (typeof str !== 'string' || !str) return [];
  const pairs: Array<[string, string]> = [];
  for (const segment of str.split('|')) {
    if (!segment) continue;
    const colonIdx = segment.indexOf(':');
    if (colonIdx === -1) {
      pairs.push([segment, '']);
    } else {
      pairs.push([segment.slice(0, colonIdx), segment.slice(colonIdx + 1)]);
    }
  }
  return pairs;
}

function parsePropKV(str: unknown): Array<[string, string]> {
  if (typeof str !== 'string' || !str) return [];
  const pairs: Array<[string, string]> = [];
  for (const rawSegment of str.split('|')) {
    if (!rawSegment) continue;
    const segment = LEGACY_PROP_KV_REMAP[rawSegment] ?? rawSegment;
    const colonIdx = segment.indexOf(':');
    if (colonIdx === -1) {
      pairs.push([segment, '']);
    } else {
      pairs.push([segment.slice(0, colonIdx), segment.slice(colonIdx + 1)]);
    }
  }
  return pairs;
}

/**
 * Matches NetEase `79.js` `k(base, extra)`: merges refined/extra numeric KV pairs
 * (such as Lunhui `cExPercentProp` onto `cPercentProp`, or `cExAddProp` onto `cAddProp`).
 */
function mergeKVNumeric(baseStr: unknown, extraStr: unknown): Array<[string, number]> {
  const base = parsePropKV(baseStr).map(([k, v]): [string, number] => [k, toNum(v, 0)]);
  if (typeof extraStr !== 'string' || !extraStr) return base;
  const extra = parsePropKV(extraStr);
  for (let i = 0; i < base.length; i += 1) {
    if (extra[i] && base[i][0] === extra[i][0]) {
      base[i][1] += toNum(extra[i][1], 0);
    }
  }
  return base;
}

function addStat(target: Record<string, number>, key: string, delta: number): void {
  if (!Number.isFinite(delta)) return;
  const prev = target[key] ?? 0;
  target[key] = Number((prev + delta).toFixed(2));
}

function asRecord(val: unknown): Record<string, unknown> {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

function asArray(val: unknown): unknown[] {
  return Array.isArray(val) ? val : [];
}

function toNum(val: unknown, fallback = 0): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return fallback;
}

function toStr(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : val !== undefined && val !== null ? String(val) : fallback;
}

function propValue(dict: CbgDictionaries, propId: string, raw: string | number): number {
  const num = toNum(raw, 0);
  if (dict.info_PropPercentList[propId]) {
    return Number((num / 100).toFixed(1));
  }
  return num;
}

const SLOT_BY_POS: Record<number, EquipmentSlot> = {
  1: 'helmet',
  2: 'necklace',
  3: 'weapon',
  4: 'armor',
  5: 'belt',
  6: 'boots',
};

const SLOT_BY_USE_KIND: Record<string, EquipmentSlot> = {
  helmet: 'helmet',
  necklace: 'necklace',
  weapon: 'weapon',
  clothes: 'armor',
  armor: 'armor',
  belt: 'belt',
  shoe: 'boots',
  boots: 'boots',
};

const SLOT_ZH_LABEL: Record<EquipmentSlot, string> = {
  helmet: '头盔',
  necklace: '项链',
  weapon: '武器',
  armor: '衣服',
  belt: '腰带',
  boots: '鞋子',
};

const RUNE_POS_NAME: Record<number, string> = {
  832: '头部',
  833: '项链',
  834: '武器',
  835: '衣服',
  836: '腰带',
  837: '鞋子',
};

const XINGYIN_USEKIND_RE = /^(?:raw_)?yin[1-6]$/;

function isLunhuiItemType(iTypeNum: number): boolean {
  return (iTypeNum >= 43801 && iTypeNum <= 43818) || (iTypeNum >= 43919 && iTypeNum <= 43972);
}

/**
 * Standard elemental single/group magic skills (521..528) in `infobeastskill` have
 * `iSkillType === 3`, but are regular spell books — NOT special skills like 壁垒/力劈/善恶/法防.
 */
const NORMAL_ELEMENTAL_MAGIC_SKILL_IDS = new Set([521, 522, 523, 524, 525, 526, 527, 528]);

const FOUR_ATTR_MAP: Record<number, SixiangType> = {
  0: 'none',
  1: 'shaoyang',
  2: 'shaoyin',
  3: 'taiyin',
  4: 'taiyang',
};

const FOUR_EFFECT_KEY: Record<number, 'cSYangEffect' | 'cSYinEffect' | 'cTYinEffect' | 'cTYangEffect'> = {
  1: 'cSYangEffect',
  2: 'cSYinEffect',
  3: 'cTYinEffect',
  4: 'cTYangEffect',
};

const ATTR_LEV_PERCENT: Record<number, number> = {
  0: 40,
  1: 60,
  2: 80,
  3: 100,
};

const XINGPAN_ENHANCE_MAP: Record<number, string> = {
  1: '寻星踪',
  2: '登星阶',
  3: '揽星海',
};

const PET_POS_SLOT: Record<number, string> = {
  1: 'bracer',
  2: 'collar',
  3: 'armor',
};

const GROUP_MAGIC_SKILLS = new Set([
  '泰山压顶',
  '奔雷咒',
  '水漫金山',
  '地狱烈火',
  '震撼凝视',
  '上古灵符',
  '水无常形',
  '八凶法阵',
  '潜龙腾渊',
  '细雨茸茸',
]);

const MAGIC_CORE_SKILLS = new Set([
  '高级魔之心',
  '魔之心',
  '高级法术暴击',
  '法术暴击',
  '高级法术连击',
  '法术连击',
  '高级法术波动',
  '法术波动',
]);

const PHYS_CORE_SKILLS = new Set([
  '高级必杀',
  '必杀',
  '高级连击',
  '连击',
  '高级偷袭',
  '偷袭',
  '壁垒击破',
  '剑荡四方',
  '善恶有报',
  '力劈华山',
  '乘胜追击',
]);

// ============================================================================
// Payload Unwrapping & Snapshot Guard
// ============================================================================

export function isCharacterSnapshot(value: unknown): value is CharacterSnapshot {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  const basic = asRecord(v.basic);
  const panel = asRecord(v.panel);
  const currency = asRecord(v.currency);
  const cultivation = asRecord(v.cultivation);

  return (
    typeof v.id === 'string' &&
    typeof v.characterId === 'string' &&
    typeof basic.name === 'string' &&
    typeof basic.sect === 'string' &&
    typeof basic.level === 'number' &&
    typeof panel.hp === 'number' &&
    typeof panel.speed === 'number' &&
    typeof currency.silver === 'number' &&
    typeof currency.gold === 'number' &&
    Array.isArray(v.equipments) &&
    Array.isArray(v.fabao) &&
    Array.isArray(v.pets) &&
    typeof cultivation.maxCap === 'number'
  );
}

export interface UnwrappedCbgPayload {
  equipDesc: Record<string, unknown>;
  detailEnvelope?: CbgDetailEnvelope;
  rawCanonicalString: string;
}

/**
 * Unwraps any supported CBG JSON shape:
 *  1) `get_equip_desc` CDN response: `{ version, equip_desc: "<json>" | {...} }`
 *  2) `get_equip_detail` API response: `{ status: 1, equip: { price, serverid, ..., equip_desc } }`
 *  3) Direct inner `equip_desc` object: `{ basic, item_equip, summon_child, fabao, skill, ... }`
 */
export function unwrapCbgPayload(rawInput: string | Record<string, unknown>): UnwrappedCbgPayload {
  const rawCanonicalString =
    typeof rawInput === 'string' ? rawInput : JSON.stringify(rawInput);

  let parsed: unknown;
  if (typeof rawInput === 'string') {
    parsed = JSON.parse(rawInput);
  } else {
    parsed = rawInput;
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('CBG 原始数据不是有效的 JSON 对象');
  }

  const root = parsed as Record<string, unknown>;
  let detailEnvelope: CbgDetailEnvelope | undefined;
  let equipDescSource: unknown;

  if (root.equip && typeof root.equip === 'object' && !Array.isArray(root.equip)) {
    detailEnvelope = root.equip as CbgDetailEnvelope;
    equipDescSource = detailEnvelope.equip_desc;
  } else if ('equip_desc' in root) {
    equipDescSource = root.equip_desc;
  } else if (root.basic && typeof root.basic === 'object') {
    equipDescSource = root;
  }

  if (typeof equipDescSource === 'string') {
    equipDescSource = JSON.parse(equipDescSource);
  }

  if (!equipDescSource || typeof equipDescSource !== 'object' || Array.isArray(equipDescSource)) {
    throw new Error('JSON 中缺少有效的角色详情字段 (equip_desc / basic)');
  }

  const equipDesc = equipDescSource as Record<string, unknown>;
  if (!equipDesc.basic || typeof equipDesc.basic !== 'object') {
    throw new Error('equip_desc 中缺少 basic 角色基础属性字段');
  }

  return { equipDesc, detailEnvelope, rawCanonicalString };
}

// ============================================================================
// Sub-System Decoders
// ============================================================================

function decodeEquipmentItem(
  raw: unknown,
  equipped: boolean,
  index: number,
  dict: CbgDictionaries,
): EquipmentItem {
  const eq = asRecord(raw);
  const iType = toStr(eq.iType);
  const item = dict.infoitem[iType];
  const ex = asRecord(eq.exinfo);

  const iPos = toNum(ex.iPos, 0);
  const slot: EquipmentSlot =
    SLOT_BY_POS[iPos] ?? (item?.useKind ? SLOT_BY_USE_KIND[item.useKind] : undefined) ?? 'weapon';

  const baseStats: Record<string, number> = {};
  for (const [k, v] of parsePropKV(ex.cProp)) {
    if (!k || k === '0') continue;
    addStat(baseStats, dict.info_prop[k] ?? `属性#${k}`, propValue(dict, k, v));
  }

  const greenStats: Record<string, number> = {};
  for (const [k, v] of parseKV(ex.AddPoint)) {
    if (!k || k === '0') continue;
    addStat(greenStats, dict.info_yskind2point[k] ?? `加点#${k}`, toNum(v, 0));
  }

  const meltStats: Record<string, number> = {};
  for (const [k, v] of parsePropKV(ex.cExProp)) {
    if (!k || k === '0') continue;
    addStat(meltStats, dict.info_prop[k] ?? `属性#${k}`, propValue(dict, k, v));
  }
  for (const [k, v] of parseKV(ex.cExAddPoint)) {
    if (!k || k === '0') continue;
    addStat(meltStats, dict.info_yskind2point[k] ?? `加点#${k}`, toNum(v, 0));
  }

  const parsedGems: GemSlot[] = parseKV(ex.Gem).slice(0, 2).map(([gid, lv], idx) => {
    const slotIndex: 1 | 2 = idx === 0 ? 1 : 2;
    const levelNum = toNum(lv, 0);
    if (!gid || gid === '0' || levelNum <= 0) {
      return { slotIndex, gemType: null, level: 0 };
    }
    const g = dict.info_gem[gid];
    const statArr = g ? g[2] : undefined;
    const computedStatValue =
      g && Array.isArray(statArr)
        ? (statArr[levelNum - 1] ?? (statArr[0] ? statArr[0] * levelNum : undefined))
        : undefined;
    return {
      slotIndex,
      gemType: g ? g[0] : `宝石#${gid}`,
      level: levelNum,
      ...(g && computedStatValue !== undefined
        ? { statName: g[1], statValue: computedStatValue }
        : {}),
    };
  });

  const gems: [GemSlot, GemSlot] = [
    parsedGems[0] ?? { slotIndex: 1, gemType: null, level: 0 },
    parsedGems[1] ?? { slotIndex: 2, gemType: null, level: 0 },
  ];

  const stunts = parseKV(ex.Special)
    .filter(([sid]) => Boolean(sid) && sid !== '0')
    .map(([sid]) => dict.infoequip_special[sid]?.cName ?? `特技#${sid}`);
  const specialEffects = parseKV(ex.Effect)
    .filter(([eid]) => Boolean(eid) && eid !== '0')
    .map(([eid]) => dict.info_yseffect[eid] ?? dict.infotexiao[eid]?.cName ?? `特效#${eid}`);

  const qilingStats: Record<string, number> = {};
  for (const [k, v] of parsePropKV(ex.cRefineReal || ex.cRefineProp)) {
    if (!k || k === '0') continue;
    addStat(qilingStats, dict.info_prop[k] ?? `属性#${k}`, propValue(dict, k, v));
  }
  const refineSuitId = toNum(ex.iRefineSuit, 0);
  const qilingSuit = refineSuitId ? dict.infoequipspiritsuit[String(refineSuitId)] : undefined;

  let qiling: EquipmentQiling | undefined;
  if (qilingSuit || Object.keys(qilingStats).length > 0) {
    const suitLv = toStr(qilingSuit?.suit_level);
    qiling = {
      ...(qilingSuit
        ? {
            setName: qilingSuit.cName,
            pieceCount: suitLv === '3' ? 6 : suitLv === '2' ? 4 : 2,
          }
        : {}),
      level: toNum(ex.iLevel, toNum(item?.ymsg, 0)),
      stats: qilingStats,
      ...(qilingSuit ? { rawText: `${qilingSuit.cName}: ${qilingSuit.cDesc}` } : {}),
    };
  }

  return {
    id: toStr(ex.cNewGblKey) || `eq_${equipped ? 'wear' : 'ware'}_${index}`,
    slot,
    name: item?.cName ?? `装备#${iType}`,
    level: toNum(ex.iLevel, toNum(item?.ymsg, 0)),
    ...(ex.iScore !== undefined ? { score: toNum(ex.iScore, 0) } : {}),
    isSimple: specialEffects.includes('简易'),
    hasAngry: specialEffects.includes('愤怒'),
    specialEffects,
    stunts,
    baseStats,
    ...(Object.keys(greenStats).length > 0 ? { greenStats } : {}),
    ...(Object.keys(meltStats).length > 0 ? { meltStats } : {}),
    gems,
    ...(qiling ? { qiling } : {}),
    ...(ex.iLast !== undefined ? { durability: toNum(ex.iLast, 0) } : {}),
    equipped,
    rawDesc: `iType=${iType}, iPos=${iPos}, cProp=${toStr(ex.cProp)}, cExProp=${toStr(ex.cExProp)}, Gem=${toStr(ex.Gem)}, ifail=${toNum(ex.ifail, 0)}`,
  };
}

function decodeStandaloneQilingPiece(
  raw: unknown,
  dict: CbgDictionaries,
): QilingPiece | null {
  const it = asRecord(raw);
  const iTypeStr = toStr(it.iType);
  const iTypeNum = toNum(it.iType, 0);
  const item = dict.infoitem[iTypeStr];
  const ex = asRecord(it.exinfo);

  const stats: Record<string, number> = {};
  for (const [k, v] of parsePropKV(ex.cRefineReal || ex.cRefineProp)) {
    if (!k || k === '0') continue;
    addStat(stats, dict.info_prop[k] ?? `属性#${k}`, propValue(dict, k, v));
  }

  const refineSuitId = toNum(ex.iRefineSuit, 0);
  const qilingSuit = refineSuitId ? dict.infoequipspiritsuit[String(refineSuitId)] : undefined;
  if (!qilingSuit && Object.keys(stats).length === 0) return null;

  // NetEase `79.js`: standalone qiling item ID = base equip iType + 40000
  const baseEquip = iTypeNum > 40000 ? dict.infoitem[String(iTypeNum - 40000)] : undefined;
  const iPos = toNum(ex.iPos, 0);
  const slot: EquipmentSlot | undefined =
    SLOT_BY_POS[iPos] ??
    (baseEquip?.useKind ? SLOT_BY_USE_KIND[baseEquip.useKind] : undefined);
  const level = toNum(ex.iLevel, toNum(item?.ymsg, 0));

  return {
    ...(slot ? { slot } : {}),
    name: item?.cName ?? (baseEquip?.cName ? `${baseEquip.cName}·器灵` : `器灵#${iTypeStr}`),
    ...(qilingSuit ? { setName: qilingSuit.cName } : {}),
    ...(level > 0 ? { level } : {}),
    stats,
    equipped: false,
    ...(qilingSuit ? { rawDesc: `${qilingSuit.cName}: ${qilingSuit.cDesc}` } : {}),
  };
}

function decodeXingyins(
  rawList: unknown[],
  dict: CbgDictionaries,
  equipped = true,
): XingyinItem[] {
  return rawList.map((raw, i) => {
    const xy = asRecord(raw);
    const iType = toStr(xy.iType);
    const item = dict.infoitem[iType];
    const ex = asRecord(xy.exinfo);

    const mains = parsePropKV(ex.cProp)
      .filter(([k]) => Boolean(k) && k !== '0')
      .map(([k, v]) => ({
        name: dict.info_prop[k] ?? `属性#${k}`,
        value: propValue(dict, k, v),
      }));
    const exAddPairs = parseKV(ex.cExAddProp);
    const extras = parsePropKV(ex.cAddProp)
      .filter(([k]) => Boolean(k) && k !== '0')
      .map(([k, v], idx) => {
        const baseVal = propValue(dict, k, v);
        // NetEase `79.js` xingyin summary: cExAddProp[idx] matches cAddProp[idx] and stores value * 100
        const bonusVal =
          exAddPairs[idx] && exAddPairs[idx][0] === k && exAddPairs[idx][1]
            ? Number((toNum(exAddPairs[idx][1], 0) / 100).toFixed(2))
            : 0;
        return {
          name: dict.info_prop[k] ?? `属性#${k}`,
          value: Number((baseVal + bonusVal).toFixed(2)),
        };
      });
    const effs = parseKV(ex.Effect)
      .filter(([k]) => Boolean(k) && k !== '0')
      .map(([k]) => {
        const entry = dict.xingyin[k];
        if (typeof entry === 'string') return entry;
        return entry?.cName ?? `星印特效#${k}`;
      });

    const itemName = item?.cName ?? `星印#${iType}`;
    return {
      id: toStr(ex.cNewGblKey) || `xy_${equipped ? 'wear' : 'bag'}_${i}`,
      name: itemName,
      shape: item?.ytype === '方印' ? 'square' : 'round',
      slot: item?.cName ? item.cName.replace(/印$/, '') : toStr(ex.iPos),
      level: toNum(ex.iLevel, toNum(item?.ymsg, 0)),
      quality: toNum(ex.iGood, 0) ? '珍品' : '普通',
      mainStat: mains[0] ?? { name: '未知', value: 0 },
      extraStats: extras,
      ...(effs.length > 0 ? { specialEffect: effs.join('、') } : {}),
      ...(ex.iScore !== undefined ? { score: toNum(ex.iScore, 0) } : {}),
      equipped,
      rawDesc: `iType=${iType}, iPos=${toStr(ex.iPos)}, cProp=${toStr(ex.cProp)}, cAddProp=${toStr(ex.cAddProp)}, iLast=${toStr(ex.iLast)}`,
    };
  });
}

function decodeLunhui(
  rawList: unknown[],
  dict: CbgDictionaries,
  equipped = true,
): LunhuiItem[] {
  return rawList.map((raw, i) => {
    const r = asRecord(raw);
    const iType = toStr(r.iType);
    const item = dict.infoitem[iType];
    const ex = asRecord(r.exinfo);

    const seasonId = toStr(ex.iSeason);
    const runeMeta = dict.infoequip_rune?.[iType];
    const posNum = toNum(ex.iPos, runeMeta?.iPos ?? 0);
    const levelNum = toNum(ex.iLevel, runeMeta?.iLv ?? toNum(item?.ymsg, 0));
    const suitIdx = toNum(ex.iSuit, 0);

    const seasonCfg = dict.info_rune_season[seasonId];
    const suitName =
      seasonCfg && suitIdx >= 1 ? seasonCfg.names[suitIdx - 1] : undefined;

    const whiteLvKey = String(runeMeta?.iLv ?? levelNum);
    const whiteCfg =
      dict.info_rune_white[seasonId]?.[String(posNum)]?.[whiteLvKey] ??
      dict.info_rune_white[seasonId]?.[String(posNum)]?.[String(levelNum)];

    const mainStats: Record<string, number> = {};
    // NetEase `79.js`: merge cExPercentProp onto cPercentProp before applying mxPercentRange1
    for (const [k, rawNum] of mergeKVNumeric(ex.cPercentProp, ex.cExPercentProp)) {
      if (!k || k === '0') continue;
      const propName = dict.info_prop[k] ?? `属性#${k}`;
      const pct = whiteCfg
        ? Number(((rawNum * whiteCfg.mxPercentRange1[1]) / 10000).toFixed(2))
        : rawNum;
      addStat(mainStats, `${RUNE_POS_NAME[posNum] ?? ''}器灵${propName}(%)`, pct);
    }
    // NetEase `79.js`: merge cExAddProp onto cAddProp before dividing by 100
    for (const [k, rawNum] of mergeKVNumeric(ex.cAddProp, ex.cExAddProp)) {
      if (!k || k === '0') continue;
      const propName = dict.info_prop[k] ?? `属性#${k}`;
      addStat(mainStats, propName, Number((rawNum / 100).toFixed(2)));
    }

    const affixes: string[] = [];
    if (suitName) {
      affixes.push(`套装:${suitName}`);
    }

    let effectText: string | undefined;
    if (typeof ex.cValEffect === 'string' && ex.cValEffect) {
      const [eid, rawV] = ex.cValEffect.split(':');
      const tx = dict.infotexiao[eid];
      if (tx) {
        const calc =
          tx.calcParams && tx.calcParams.length >= 2 && tx.calcParams[0] !== 0
            ? Math.round((toNum(rawV, 0) / tx.calcParams[0]) * tx.calcParams[1] * 100) / 100
            : toNum(rawV, 0);
        const disp = tx.iParamType === 2 ? `${calc}%` : String(calc);
        affixes.push(`${tx.cName}:${disp}`);
        effectText = `${tx.cName}：${tx.cEffect.replace('%s', disp)}`;
      }
    }

    return {
      id: toStr(ex.cNewGblKey) || `lunhui_${equipped ? 'wear' : 'bag'}_${i}`,
      name: item?.cName ?? `轮回令#${iType}`,
      level: levelNum,
      grade: toNum(ex.iGood, 0) ? '珍品' : '普通',
      mainStats,
      affixes,
      ...(effectText ? { effect: effectText } : {}),
      ...(ex.iScore !== undefined ? { score: toNum(ex.iScore, 0) } : {}),
      equipped,
      rawDesc: `iType=${iType}, iPos=${posNum}, iSeason=${seasonId}, iSuit=${suitIdx}, cPercentProp=${toStr(ex.cPercentProp)}, cAddProp=${toStr(ex.cAddProp)}, cValEffect=${toStr(ex.cValEffect)}`,
    };
  });
}

function decodeFabao(fabaoObj: Record<string, unknown>, dict: CbgDictionaries): FabaoItem[] {
  const combined = [...asArray(fabaoObj.fabao_list), ...asArray(fabaoObj.sch_fabao_list)];
  return combined.map((raw) => {
    const fb = asRecord(raw);
    const idStr = toStr(fb.iId);
    const info = dict.info_fb_basic_info[idStr];
    const scheme = toNum(fb.iStageScheme, 1);

    const stagesRaw = scheme === 2 ? asArray(fb.stage2) : asArray(fb.stage);
    const fourCode = scheme === 2 ? toNum(fb.iFourAttr2, 0) : toNum(fb.iFourAttr, 0);
    const sixiang: SixiangType = FOUR_ATTR_MAP[fourCode] ?? 'none';
    const effectKey = FOUR_EFFECT_KEY[fourCode];
    const sixiangEffect = effectKey && info ? info[effectKey] : undefined;

    const orbs: FabaoOrb[] = stagesRaw
      .map((s) => asRecord(s))
      .sort((a, b) => toNum(a.iStageIdx, 0) - toNum(b.iStageIdx, 0))
      .map((st) => {
        const isYin = toNum(st.iAttr, 1) === 1;
        const maxV = isYin ? info?.iMaxYin : info?.iMaxYang;
        const idxRaw = toNum(st.iStageIdx, 1);
        const index: 1 | 2 | 3 = idxRaw === 2 ? 2 : idxRaw === 3 ? 3 : 1;
        const valuePercent =
          st.iAttrLev !== undefined
            ? ATTR_LEV_PERCENT[toNum(st.iAttrLev, 0)]
            : maxV
              ? Math.round((toNum(st.iAttrVal, 0) / maxV) * 100)
              : undefined;
        return {
          index,
          polarity: isYin ? 'yin' : 'yang',
          ...(valuePercent !== undefined ? { valuePercent } : {}),
          ...(info ? { desc: isYin ? info.cYinEffect : info.cYangEffect } : {}),
        };
      });

    return {
      id: idStr,
      name: info?.name ?? `法宝#${idStr}`,
      category: info?.iGroup === 1 ? 'active' : 'passive',
      level: toNum(fb.iGrade, 0),
      maxLevel: 10,
      orbs,
      sixiang,
      ...(sixiangEffect ? { sixiangEffect } : {}),
      equipped: toNum(fb.iWear, 0) > 0,
    };
  });
}

function inferPetRole(
  grade: number,
  hp: number,
  physAtk: number,
  physDef: number,
  magicAtk: number,
  speed: number,
  skillNames: string[],
  neidanNames: string[],
): PetRoleTag {
  if (grade < 50) return 'other';
  const hasSkill = (kw: string) => skillNames.some((s) => s.includes(kw));
  const hasNeidan = (kw: string) => neidanNames.some((n) => n.includes(kw));

  if (hasSkill('瞬法') || hasNeidan('瞬法')) return 'flash_magic';
  if (hasSkill('瞬击') || hasNeidan('瞬击')) return 'flash_phys';

  // Offensive roles require matching offensive panel stats!
  // A high-speed/blood pet carrying a certification group-magic spell (e.g. 奔雷咒 on 2101-speed 雾中仙)
  // with low magicAtk (< 750) must NEVER be misclassified as starter_magic.
  const hasGroupMagic = skillNames.some((s) => GROUP_MAGIC_SKILLS.has(s));
  const hasMagicCore = skillNames.some((s) => MAGIC_CORE_SKILLS.has(s));
  if (
    magicAtk >= 950 &&
    magicAtk >= physAtk * 1.15
  ) {
    return 'starter_magic';
  }
  if (
    magicAtk >= 750 &&
    magicAtk >= physAtk * 1.25 &&
    (hasGroupMagic || hasMagicCore)
  ) {
    return 'starter_magic';
  }

  const hasPhysCore = skillNames.some((s) => PHYS_CORE_SKILLS.has(s));
  if (
    physAtk >= 1050 &&
    physAtk >= magicAtk * 1.15
  ) {
    return 'starter_phys';
  }
  if (
    physAtk >= 850 &&
    physAtk >= magicAtk * 1.25 &&
    hasPhysCore
  ) {
    return 'starter_phys';
  }

  // Non-DPS blood / turtle / speed-support pets
  if (
    hp >= 3000 &&
    physAtk < 1050 &&
    magicAtk < 900 &&
    (hasSkill('迟钝') || (speed <= 450 && (hp >= 3500 || physDef >= 1200)))
  ) {
    return 'turtle_revive';
  }
  if (hp >= 2800 && speed >= 950 && physAtk < 1150 && magicAtk < 900) {
    return 'speed_support';
  }

  if (skillNames.some((s) => s.includes('驱鬼'))) return 'anti_ghost';
  return 'other';
}

function decodePets(summonChild: Record<string, unknown>, dict: CbgDictionaries): PetItem[] {
  const specialSkillIds = new Set(
    Object.keys(dict.special_advanced_skill_pet_from_cbg).map(Number),
  );
  const fashionSkillIds = new Set<number>();
  for (const entry of Object.values(dict.info_preciousbeast_fashioninfo ?? {})) {
    const sid = toNum(entry?.skill_id, 0);
    if (sid > 0) fashionSkillIds.add(sid);
  }

  const buildSkillEntry = (id: number, lockskill: number): PetSkill => {
    const cfg = dict.infobeastskill[String(id)];
    const name = cfg?.cName ?? `技能#${id}`;
    const isNormalElementalMagic = NORMAL_ELEMENTAL_MAGIC_SKILL_IDS.has(id);
    const isSpecial =
      !isNormalElementalMagic &&
      (cfg?.iSkillType === 6 ||
        specialSkillIds.has(id) ||
        fashionSkillIds.has(id) ||
        (id >= 500 && cfg?.iSkillType !== 1));
    const isAdvanced =
      cfg?.iSkillType === 2 ||
      name.startsWith('高级') ||
      (cfg?.iSkillType === undefined && id >= 400 && id < 500);
    return {
      name,
      isAdvanced,
      isSpecial,
      isBound: lockskill > 0 && id === lockskill,
    };
  };

  return asArray(summonChild.summon_list).map((raw, idx) => {
    const s = asRecord(raw);
    const iType = toStr(s.iType);
    const sp = dict.infobeast[iType];
    const isBianyi = toNum(s.bianyi, 0) > 0;
    const species = (isBianyi ? '变异' : '') + (sp?.name ?? `召唤灵#${iType}`);
    const lockskill = toNum(s.lockskill, 0);

    const seenSkillIds = new Set<number>();
    const skills: PetSkill[] = [];
    for (const skRaw of asArray(s.skill)) {
      const sk = asRecord(skRaw);
      const id = toNum(sk.id, 0);
      if (!id || seenSkillIds.has(id)) continue;
      seenSkillIds.add(id);
      skills.push(buildSkillEntry(id, lockskill));
    }

    // NetEase `79.js` appends precious beast fashion skill and pendant_skill to pet skills
    const fashionId = toNum(s.fashion_id, 0);
    if (fashionId > 0) {
      const fSkillId = toNum(dict.info_preciousbeast_fashioninfo?.[String(fashionId)]?.skill_id, 0);
      if (fSkillId > 0 && !seenSkillIds.has(fSkillId)) {
        seenSkillIds.add(fSkillId);
        skills.push(buildSkillEntry(fSkillId, lockskill));
      }
    }
    for (const psRaw of asArray(s.pendant_skill)) {
      const ps = asRecord(psRaw);
      const id = toNum(ps.id, 0);
      if (!id || seenSkillIds.has(id)) continue;
      seenSkillIds.add(id);
      skills.push(buildSkillEntry(id, lockskill));
    }

    const rawNeidans = asArray(s.drugskill).map((x) => asRecord(x));
    const resonantLowIds = new Set<number>();
    for (const nd of rawNeidans) {
      if (toNum(nd.iHight, 0) === 1 && Array.isArray(nd.gongmingIds)) {
        for (const g of nd.gongmingIds) {
          const gm = asRecord(g);
          const gid = toNum(gm.id, 0);
          if (gid) resonantLowIds.add(gid);
        }
      }
    }

    const neidan: PetNeidan[] = [];
    let exclusiveNeidan: PetItem['exclusiveNeidan'];
    for (const nd of rawNeidans) {
      const nid = toNum(nd.id, 0);
      const name = dict.infoitem[String(nid)]?.cName ?? `内丹#${nid}`;
      const tierCode = toNum(nd.iHight, 0);
      const level = toNum(nd.iLevel, 1);
      if (tierCode === 2) {
        exclusiveNeidan = { name, level };
      } else {
        neidan.push({
          name,
          tier: tierCode === 1 ? 'high' : 'low',
          level,
          maxLevel: 5,
          ...(tierCode === 0 && resonantLowIds.has(nid) ? { resonant: true } : {}),
        });
      }
    }

    const equipments: PetEquipment[] = asArray(s.equip).map((eqRaw) => {
      const eq = asRecord(eqRaw);
      const eqType = toStr(eq.iType);
      const it = dict.infopetequipitem[eqType] ?? dict.infoitem[eqType];
      const stats: Record<string, number> = {};
      for (const [k, v] of parsePropKV(eq.cProp)) {
        if (!k || k === '0') continue;
        addStat(stats, dict.info_prop[k] ?? `属性#${k}`, propValue(dict, k, v));
      }
      for (const [k, v] of parseKV(eq.AddPoint)) {
        if (!k || k === '0') continue;
        addStat(stats, dict.info_yskind2point[k] ?? `加点#${k}`, toNum(v, 0));
      }
      const setSkills = parseKV(eq.Special)
        .filter(([id]) => Boolean(id) && id !== '0')
        .map(([id]) => dict.infobeast[id]?.name ?? `套装#${id}`);

      let starDesc = '';
      if (eq.beast_gem && typeof eq.beast_gem === 'object') {
        const bg = asRecord(eq.beast_gem);
        const bgType = toStr(bg.type);
        const gName = dict.infoitem[bgType]?.cName ?? `星石#${bgType}`;
        const bpKey = toStr(bg.base_prop);
        const bp = dict.info_prop[bpKey] ?? bpKey;
        const upPropsText = asArray(bg.up_props)
          .map((upRaw) => {
            const up = asRecord(upRaw);
            const pk = toStr(up.prop);
            const pname = dict.info_yskind2point[pk] ?? dict.info_prop[pk] ?? pk;
            const pval = toNum(up.val, 0);
            return pname && pval ? `${pname}+${pval}` : '';
          })
          .filter(Boolean)
          .join('/');
        const suitCfg = dict.infobeastgemskill[toStr(bg.suit)];
        const extraParts = [
          `${bp}+${toNum(bg.base_val, 0)}`,
          ...(upPropsText ? [upPropsText] : []),
          ...(suitCfg ? [`套装:${suitCfg.cDesc1}${suitCfg.cDesc2}`] : []),
        ];
        starDesc = `星石:${toNum(bg.level, 0)}级${gName}(${extraParts.join(',')})`;
      }

      const pos = toNum(eq.pos, 0);
      return {
        slot: PET_POS_SLOT[pos] ?? String(pos),
        name: it?.cName ?? `宠物装#${eqType}`,
        ...(eq.iLevel !== undefined ? { level: toNum(eq.iLevel, 0) } : {}),
        stats,
        ...(setSkills.length > 0 ? { setSkill: setSkills.join('/') } : {}),
        ...(starDesc ? { rawDesc: starDesc } : {}),
      };
    });

    const mountSkillId = toNum(s.mount_skill_id, 0);
    const mountSkillName = mountSkillId
      ? dict.infobeastskill[String(mountSkillId)]?.cName
      : undefined;

    const grade = toNum(s.iGrade, 0);
    const hp = toNum(s.iHp_Max, toNum(s.iHp, 0));
    const mp = toNum(s.iMp_Max, toNum(s.iMp, 0));
    const physAtk = toNum(s.iDamage, 0);
    const physDef = toNum(s.iDefense, 0);
    const magicAtk = toNum(s.iMagDam, 0);
    const magicDef = toNum(s.iMagDef, 0);
    const speed = toNum(s.iSpeed, 0);

    return {
      id: toStr(s.cNewGblKey) || toStr(s.cGblKey) || `pet_${idx}`,
      name: toStr(s.cName) || species,
      species,
      level: grade,
      ...(s.mark !== undefined ? { score: toNum(s.mark, 0) } : {}),
      isSpecial: Boolean(
        toNum(s.supersum, 0) ||
          toNum(s.precioussum, 0) ||
          isBianyi ||
          toNum(s.confinesum, 0),
      ),
      inferredRole: inferPetRole(
        grade,
        hp,
        physAtk,
        physDef,
        magicAtk,
        speed,
        skills.map((x) => x.name),
        neidan.map((x) => x.name),
      ),
      stats: { hp, mp, physAtk, physDef, magicAtk, magicDef, speed },
      aptitudes: {
        attack: toNum(s.qDam, 0),
        defense: toNum(s.qDef, 0),
        hp: toNum(s.qCor, 0),
        magic: toNum(s.qMagDam, 0),
        speed: toNum(s.qSpe, 0),
        growth: Number((toNum(s.growup, 0) / 1000).toFixed(3)),
      },
      skills,
      neidan,
      ...(exclusiveNeidan ? { exclusiveNeidan } : {}),
      equipments,
      ornaments: [],
      ...(mountSkillName ? { ornamentSetEffect: `统御技能:${mountSkillName}` } : {}),
      rawDesc: `iType=${iType}, life=${toNum(s.life, 0)}, mount_skill_id=${mountSkillId}, iBound=${toNum(s.iBound, 0)}`,
    };
  });
}

function decodeMounts(mountObj: Record<string, unknown>, dict: CbgDictionaries): MountItem[] {
  const mounts: MountItem[] = [];
  for (const mRaw of asArray(mountObj.mount_list)) {
    const m = asRecord(mRaw);
    const info = asRecord(m.info);
    if (toNum(info.iExpire, 0) !== 0) continue;

    const iType = toStr(info.iType);
    const mcfg = dict.infomount[iType];
    const skillId = toNum(info.iSkill, 0);
    const skill = skillId ? dict.infobeastskill[String(skillId)]?.cName : undefined;

    const ornaments: PetOrnament[] = asArray(info.badgeList).map((bdRaw, i) => {
      const bd = asRecord(bdRaw);
      const bType = toStr(bd.iType);
      const bi = dict.infoitem[bType];
      const name = bi?.cName ?? `纹饰#${bType}`;
      const color = name.includes('红')
        ? 'red'
        : name.includes('黄')
          ? 'yellow'
          : name.includes('蓝')
            ? 'blue'
            : undefined;
      const gradeNum = toNum(bd.iGrade, 0);
      const lvMatch = name.match(/(\d+)级/);
      const level = gradeNum > 0 ? gradeNum : lvMatch ? Number(lvMatch[1]) : undefined;
      const stats: Record<string, number> = {};
      // Accumulate duplicate prop keys (e.g. "1:40|1:40|1:40|1:40" => 气血 +160, not +40!)
      for (const [k, v] of parsePropKV(bd.cProp)) {
        if (!k || k === '0') continue;
        addStat(stats, dict.info_prop[k] ?? `属性#${k}`, propValue(dict, k, v));
      }
      return {
        slot: `纹饰${i + 1}`,
        name,
        ...(level !== undefined ? { level } : {}),
        ...(color ? { color } : {}),
        stats,
      };
    });

    mounts.push({
      name: mcfg?.cName ?? `坐骑#${iType}`,
      ...(skill ? { skill } : {}),
      ...(ornaments.length > 0 ? { ornaments } : {}),
      controlledPetIds: asArray(info.warebeastList).map((x) => toStr(x)),
    });
  }
  return mounts;
}

// ============================================================================
// Main Decoder Entrypoint
// ============================================================================

export function decodeEquipDescToSnapshot(
  rawInput: string | Record<string, unknown>,
  options: DecodeEquipDescOptions,
): { snapshot: CharacterSnapshot; warnings: string[] } {
  const { dict } = options;
  const warnings: string[] = [...(options.extraWarnings ?? [])];

  const { equipDesc, detailEnvelope: unwrappedEnvelope, rawCanonicalString } =
    unwrapCbgPayload(rawInput);

  const envelope = options.detailEnvelope ?? unwrappedEnvelope;
  const rawPayloadHash = crypto
    .createHash('sha256')
    .update(rawCanonicalString)
    .digest('hex');

  const b = asRecord(equipDesc.basic);
  const itemEquip = asRecord(equipDesc.item_equip);
  const summonChild = asRecord(equipDesc.summon_child);
  const fabaoObj = asRecord(equipDesc.fabao);
  const skillObj = asRecord(equipDesc.skill);
  const jingmaiOuter = asRecord(equipDesc.jingmai);
  const mountObj = asRecord(equipDesc.mount);

  // Identifiers & server
  const serverId =
    options.serverId || (envelope?.serverid !== undefined ? String(envelope.serverid) : '') || '';
  const ordersn = options.ordersn || envelope?.ordersn || '';
  const serverName =
    options.serverName ||
    envelope?.server_name ||
    (serverId ? dict.servers[serverId] ?? `区服#${serverId}` : '未知区服');

  // Price resolution: live envelope price (fen) > URL share_price (fen) > 0
  let priceFen: number | undefined;
  if (typeof envelope?.price === 'number' && Number.isFinite(envelope.price) && envelope.price > 0) {
    priceFen = Math.round(envelope.price);
  } else if (
    typeof options.sharePriceFen === 'number' &&
    Number.isFinite(options.sharePriceFen) &&
    options.sharePriceFen > 0
  ) {
    priceFen = Math.round(options.sharePriceFen);
    warnings.push(
      `价格来自链接参数 share_price=${priceFen}（${Number((priceFen / 100).toFixed(2))}元）；若需核验实时改价、公示期或下架状态，请通过内置浏览器登录藏宝阁后刷新。`,
    );
  } else {
    warnings.push(
      '未在数据或链接中获取到售价（share_price / get_equip_detail.price），售价暂记为 0 元，可通过内置浏览器刷新或手动编辑。',
    );
  }
  const priceRmb = priceFen !== undefined ? Number((priceFen / 100).toFixed(2)) : 0;

  // School / sect / bracket
  const schoolId = toNum(b.iSchool, 0);
  const schoolEntry = dict.info_school.find(([id]) => id === schoolId);
  const sect = schoolEntry?.[1] ?? `门派#${schoolId}`;
  const sectMeta = SECT_METADATA[schoolId] ?? { race: 'human', role: 'support' };

  const level = toNum(b.iGrade, 69);
  const bracket: LevelBracket = level <= 69 ? 69 : level <= 89 ? 89 : 115;
  const xiuCap = bracket === 69 ? 12 : bracket === 89 ? 20 : 25;
  const fruitCap = bracket === 69 ? 12 : bracket === 89 ? 26 : 36;

  // Equipments: NetEase `79.js` separates `equip_list` by `iWear === 1` (worn) vs `iWear === 0` (bag)!
  const equipments: EquipmentItem[] = [
    ...asArray(itemEquip.equip_list).map((e, i) => {
      const rec = asRecord(e);
      const isWorn = rec.iWear !== undefined ? toNum(rec.iWear, 0) === 1 : true;
      return decodeEquipmentItem(e, isWorn, i, dict);
    }),
    ...asArray(itemEquip.ware_equip_list).map((e, i) => decodeEquipmentItem(e, false, i, dict)),
  ];

  // Extract standalone unequipped 器灵 / 星印 / 轮回令 sitting in bag/warehouse (matches `79.js`)
  const bagAndWareItems = [...asArray(itemEquip.item_list), ...asArray(itemEquip.ware_item_list)];
  const unequippedQilingPieces: QilingPiece[] = [];
  const unequippedXingyinRaw: unknown[] = [];
  const unequippedLunhuiRaw: unknown[] = [];
  for (const rawItem of bagAndWareItems) {
    const it = asRecord(rawItem);
    const iTypeStr = toStr(it.iType);
    const iTypeNum = toNum(it.iType, 0);
    const cfg = dict.infoitem[iTypeStr];
    if (isLunhuiItemType(iTypeNum)) {
      unequippedLunhuiRaw.push(rawItem);
    } else if (cfg?.ytype === '器灵' || cfg?.useKind === 'equip_spirit') {
      const piece = decodeStandaloneQilingPiece(rawItem, dict);
      if (piece) unequippedQilingPieces.push(piece);
    } else if (cfg?.useKind && XINGYIN_USEKIND_RE.test(cfg.useKind)) {
      unequippedXingyinRaw.push(rawItem);
    }
  }

  // Qiling summary
  const weaponSuitId = toNum(b.iWeaponSpiritSuit, 0);
  const activeWeaponSuit = weaponSuitId
    ? dict.infoequipspiritsuit[String(weaponSuitId)]
    : undefined;
  const suitLevel = toNum(b.iEquipSpiritSuitLevel, 0);
  const suitLevelToCount: Record<number, 0 | 2 | 4 | 6> = { 0: 0, 1: 2, 2: 4, 3: 6 };
  const activePieceCount: 0 | 2 | 4 | 6 =
    activeWeaponSuit && suitLevel > 0 ? (suitLevelToCount[suitLevel] ?? 2) : 0;
  const qilingPieces: QilingPiece[] = [
    ...equipments
      .filter((e) => e.qiling)
      .map((e) => ({
        slot: e.slot,
        name: `${e.name}·器灵`,
        ...(e.qiling?.setName ? { setName: e.qiling.setName } : {}),
        ...(e.qiling?.level !== undefined ? { level: e.qiling.level } : {}),
        stats: e.qiling?.stats ?? {},
        equipped: e.equipped,
        ...(e.qiling?.rawText ? { rawDesc: e.qiling.rawText } : {}),
      })),
    ...unequippedQilingPieces,
  ];

  const qiling: QilingSetSummary = {
    activeSetName: activePieceCount > 0 && activeWeaponSuit ? activeWeaponSuit.cName : null,
    activePieceCount,
    pieces: qilingPieces,
  };

  // Star Chart / Xingyin (equipped in star chart + unequipped in bag/warehouse)
  const xingPanSkillId = toNum(b.iXingPanSkill, 0);
  const xingPanSkillCfg = xingPanSkillId
    ? dict.infoxingyinskill[String(xingPanSkillId)]
    : undefined;
  const xingPanEnhance = toNum(b.iXingPanEnhance, 0);
  const xingyins = [
    ...decodeXingyins(asArray(itemEquip.xingyin_list), dict, true),
    ...decodeXingyins(unequippedXingyinRaw, dict, false),
  ];

  const starChart: StarChartSummary = {
    ...(xingPanSkillCfg
      ? {
          activeSkillName: xingPanSkillCfg.cName,
          activeSkillEffect: xingPanSkillCfg.cDesc,
        }
      : {}),
    ...(xingPanEnhance && XINGPAN_ENHANCE_MAP[xingPanEnhance]
      ? { activeBonus: XINGPAN_ENHANCE_MAP[xingPanEnhance] }
      : {}),
    xingyins,
  };

  // Lunhui Ling (equipped + unequipped in bag/warehouse)
  const equippedLunhuiRaw = asArray(itemEquip.rune_list);
  const lunhui = [
    ...decodeLunhui(equippedLunhuiRaw, dict, true),
    ...decodeLunhui(unequippedLunhuiRaw, dict, false),
  ];
  const activeLunhuiSuits: string[] = [];
  if (equippedLunhuiRaw.length > 0) {
    const firstSeason = toStr(asRecord(asRecord(equippedLunhuiRaw[0]).exinfo).iSeason);
    const seasonCfg = dict.info_rune_season[firstSeason];
    if (seasonCfg) {
      const lSuit = toNum(b.iLRuneSuit, 0);
      const rSuit = toNum(b.iRRuneSuit, 0);
      if (lSuit > 0 && seasonCfg.names[lSuit - 1]) {
        activeLunhuiSuits.push(seasonCfg.names[lSuit - 1]);
      }
      if (rSuit > 0 && seasonCfg.names[rSuit - 1]) {
        activeLunhuiSuits.push(seasonCfg.names[rSuit - 1]);
      }
    }
  }

  // Fabao
  const fabao = decodeFabao(fabaoObj, dict);

  // Pets
  const pets = decodePets(summonChild, dict);

  // Cultivation & Skills
  const cultivation: CultivationStats = {
    character: {
      attack: toNum(skillObj.iAttackXiu, 0),
      physDef: toNum(skillObj.iPhyDefXiu, 0),
      magicDef: toNum(skillObj.iMagDefXiu, 0),
      antiSeal: toNum(skillObj.iReFengXiu, 0),
    },
    pet: {
      attack: toNum(skillObj.iBBAttackXiu, 0),
      physDef: toNum(skillObj.iBBPhyDefXiu, 0),
      magicDef: toNum(skillObj.iBBMagDefXiu, 0),
      antiSeal: toNum(skillObj.iBBReFengXiu, 0),
    },
    maxCap: xiuCap,
    schoolSkills: asArray(skillObj.sch_skill_list).map((raw) => {
      const sk = asRecord(raw);
      const id = toStr(sk.skill_id);
      return {
        name: dict.infoskill[id]?.name ?? `门派技能#${id}`,
        level: toNum(sk.skill_lv, 0),
      };
    }),
    assistSkills: asArray(skillObj.org_skill_list)
      .map((raw) => asRecord(raw))
      .filter((sk) => toNum(sk.skill_lv, 0) > 0)
      .map((sk) => {
        const id = toStr(sk.skill_id);
        return {
          name: dict.infoorgskill[id]?.cName ?? `帮派技能#${id}`,
          level: toNum(sk.skill_lv, 0),
        };
      }),
  };

  // Meridians
  const jm = asRecord(jingmaiOuter.jingmai);
  const jmSchemes = asArray(jm.jm_scheme_list).map((x) => asRecord(x));
  const curSchemeNo = toNum(jm.cur_scheme_no, 1);
  const curJm =
    jmSchemes.find((s) => toNum(s.scheme_no, 0) === curSchemeNo) ?? jmSchemes[0] ?? {};
  const schJm = dict.info_meridian[String(schoolId)] ?? {};

  const unlockedNodeItems = [
    ...asArray(curJm.active_info).map((n) => ({
      node: asRecord(n),
      idKey: 'jm_no',
      branch: '主脉',
    })),
    ...asArray(curJm.ren_active_info).map((n) => ({
      node: asRecord(n),
      idKey: 'ren_no',
      branch: '任脉',
    })),
    ...asArray(curJm.du_active_info).map((n) => ({
      node: asRecord(n),
      idKey: 'du_no',
      branch: '督脉',
    })),
  ];

  const embeddedCrystals: NonNullable<MeridiansSummary['embeddedCrystals']> = [];
  for (const { node, idKey } of unlockedNodeItems) {
    const stoneId = toNum(node.xc_stone_itemtype, 0);
    if (stoneId > 0) {
      const stoneName = dict.infoitem[String(stoneId)]?.cName ?? `晶石#${stoneId}`;
      const nodeId = toStr(node[idKey]);
      const nodeName = schJm[nodeId]?.name ?? `节点#${nodeId}`;
      embeddedCrystals.push({
        node: nodeName,
        quality: stoneName.includes('·') ? stoneName.split('·')[1] : stoneName,
        stat: `${stoneName}(效果${toNum(node.xcs_self_effect_ratio, 0)}%,耐久${toNum(node.xc_stone_last, 0)})`,
      });
    }
  }

  const qydInfo = asRecord(jm.qyd_info);
  const qxdInfo = asRecord(jm.qxd_info);
  const meridians: MeridiansSummary = {
    activeRoute: `方案${curSchemeNo}(乾元丹${toNum(curJm.use_qyd_num, 0)}/${toNum(qydInfo.own_qyd_num, 0)},乾坤丹${toNum(curJm.use_qxd_num, 0)}/${toNum(qxdInfo.own_num, 0)})`,
    unlockedNodes: unlockedNodeItems.length,
    totalNodes: Object.keys(schJm).length || 27,
    embeddedCrystals,
    rawDesc: unlockedNodeItems
      .map(({ node, idKey, branch }) => {
        const nid = toStr(node[idKey]);
        return `${branch}:${schJm[nid]?.name ?? nid}`;
      })
      .join(', '),
  };

  // Potentials
  const totalFruits = toNum(b.fruit_num, 0);
  const extendedFruitCap = bracket === 69 ? 14 : bracket === 89 ? 26 : 60;
  const effectiveFruitCap =
    totalFruits > fruitCap ? Math.max(totalFruits, extendedFruitCap) : fruitCap;
  const potentials: PotentialsSummary = {
    totalFruits,
    maxCap: effectiveFruitCap,
    patterns: [],
    statsBonus: {
      体质: toNum(b.ptfruit_pCor, 0),
      魔力: toNum(b.ptfruit_pMag, 0),
      力量: toNum(b.ptfruit_pStr, 0),
      耐力: toNum(b.ptfruit_pRes, 0),
      敏捷: toNum(b.ptfruit_pDex, 0),
    },
  };
  warnings.push(
    '藏宝阁 equip_desc 仅提供潜能果总颗数与各属性果分布，不含天象/四时摆放阵型（patterns 留空）。',
  );

  // Mounts & link ornaments to pets whenever warebeastList is populated
  const mounts = decodeMounts(mountObj, dict);
  const petById = new Map(pets.map((p) => [p.id, p]));
  for (const mount of mounts) {
    if (!mount.controlledPetIds?.length) continue;
    for (const pid of mount.controlledPetIds) {
      const pet = petById.get(pid);
      if (!pet) continue;
      pet.mountName = mount.name;
      if (mount.ornaments && mount.ornaments.length > 0) {
        pet.ornaments = mount.ornaments;
      }
      if (mount.skill && !pet.ornamentSetEffect) {
        pet.ornamentSetEffect = `统御技能:${mount.skill}`;
      }
    }
  }
  if (
    mounts.length > 0 &&
    mounts.every((m) => (m.controlledPetIds?.length ?? 0) === 0) &&
    (pets.some((p) => Boolean(p.ornamentSetEffect)) ||
      mounts.some((m) => (m.ornaments?.length ?? 0) > 0))
  ) {
    warnings.push(
      '角色上架登记时系统会自动解除坐骑统御关联（warebeastList 为空），坐骑纹饰详见坐骑栏，召唤灵侧保留统御技能信息。',
    );
  }

  // Inventory highlights (bag + warehouse aggregated by item name, with level prefix per `79.js`)
  const invCounts = new Map<string, InventoryHighlight>();
  for (const rawItem of bagAndWareItems) {
    const it = asRecord(rawItem);
    const iType = toStr(it.iType);
    const ex = asRecord(it.exinfo);
    const { name, category } = resolveInventoryItemName(iType, ex, dict);
    const existing = invCounts.get(name) ?? {
      name,
      count: 0,
      ...(category ? { category } : {}),
    };
    existing.count += toNum(it.iAmount, 1);
    invCounts.set(name, existing);
  }
  const inventoryHighlights = [...invCounts.values()].sort((a, bItem) => bItem.count - a.count);

  const effectiveNowSec =
    options.nowSec !== undefined && Number.isFinite(options.nowSec)
      ? Math.floor(options.nowSec)
      : Math.floor(Date.now() / 1000);
  const { itemTradeBreakdown, goldAssets } = extractItemTradeBreakdown(
    itemEquip,
    dict,
    effectiveNowSec,
  );

  // Highlight tags (merge envelope highlights + deterministic highlights)
  const envelopeHighlights: string[] = Array.isArray(envelope?.highlights)
    ? envelope.highlights.filter((x): x is string => typeof x === 'string' && x.length > 0)
    : [];

  const totalScore = toNum(b.iTotalScore, toNum(b.iScore, 0));
  const isAllCultivationMaxed =
    cultivation.character.attack >= xiuCap &&
    cultivation.character.physDef >= xiuCap &&
    cultivation.character.magicDef >= xiuCap &&
    cultivation.character.antiSeal >= xiuCap &&
    cultivation.pet.attack >= xiuCap &&
    cultivation.pet.physDef >= xiuCap &&
    cultivation.pet.magicDef >= xiuCap &&
    cultivation.pet.antiSeal >= xiuCap;

  const standardEquipMax = bracket === 69 ? 60 : bracket === 89 ? 80 : 100;
  const simpleEquipTags = equipments
    .filter((e) => e.equipped && e.isSimple && e.level > standardEquipMax)
    .map((e) => `${e.level}简易${SLOT_ZH_LABEL[e.slot]}`);

  const computedTags: string[] = [
    `${bracket}级${sect}`,
    `总评分${totalScore}`,
    ...(isAllCultivationMaxed ? ['人宠满修'] : []),
    ...(equipments.some((e) => e.equipped && e.stunts.includes('罗汉金钟')) ? ['罗汉金钟'] : []),
    ...(equipments.some((e) => e.equipped && e.slot === 'belt' && e.hasAngry) ? ['愤怒腰带'] : []),
    ...simpleEquipTags,
    ...(qiling.activeSetName ? [qiling.activeSetName] : []),
    ...(starChart.activeSkillName ? [`星盘:${starChart.activeSkillName}`] : []),
    ...activeLunhuiSuits.map((s) => `轮回:${s}`),
  ];
  const highlightTags = [...new Set([...envelopeHighlights, ...computedTags])];

  // Currency (64-bit high/low split uses 1e9 multiplier per 79.js!)
  const silver = 1e9 * toNum(b.iSilverHi, 0) + toNum(b.iSilver, 0);
  const jingYan = 1e9 * toNum(b.iUpExpHi, 0) + toNum(b.iUpExp, 0);

  const normalizedCbgUrl =
    serverId && ordersn
      ? `https://my.cbg.163.com/cgi/mweb/equip/${serverId}/${ordersn}`
      : options.sourceUrl ?? '';

  const stableKey =
    serverId && ordersn
      ? `${serverId}_${ordersn.split('-')[0] || ordersn}`
      : rawPayloadHash.slice(0, 12);

  const snapshot: CharacterSnapshot = {
    id: `snap_cbg_${stableKey}_${Date.now()}`,
    characterId: `char_cbg_${stableKey}`,
    capturedAt: options.capturedAt ?? new Date().toISOString(),
    sourceType: options.sourceType,
    ...(options.sourceUrl ? { sourceUrl: options.sourceUrl } : {}),
    basic: {
      name: toStr(b.cName, '未命名角色'),
      serverId,
      serverName,
      ordersn,
      cbgUrl: normalizedCbgUrl,
      sect,
      race: sectMeta.race,
      role: sectMeta.role,
      level,
      bracket,
      score: totalScore,
      priceRmb,
      ...(priceFen !== undefined ? { priceFen } : {}),
      gender: toNum(b.iSex, 1) === 1 ? '男' : '女',
      highlightTags,
    },
    currency: {
      silver,
      gold: toNum(b.iGold, 0),
      xianyu: toNum(b.iXianYu, 0),
      bangGong: toNum(b.orgsc, 0),
      wuXun: toNum(b.wuxun, 0),
      jingYan,
    },
    panel: {
      constitution:
        toNum(b.pCor, 0) +
        toNum(b.pCorExtra, 0) +
        toNum(b.ptfruit_pCor, 0) +
        toNum(b.pCorXingPan, 0),
      magic:
        toNum(b.pMag, 0) +
        toNum(b.pMagExtra, 0) +
        toNum(b.ptfruit_pMag, 0) +
        toNum(b.pMagXingPan, 0),
      strength:
        toNum(b.pStr, 0) +
        toNum(b.pStrExtra, 0) +
        toNum(b.ptfruit_pStr, 0) +
        toNum(b.pStrXingPan, 0),
      endurance:
        toNum(b.pRes, 0) +
        toNum(b.pResExtra, 0) +
        toNum(b.ptfruit_pRes, 0) +
        toNum(b.pResXingPan, 0),
      agility:
        toNum(b.pDex, 0) +
        toNum(b.pDexExtra, 0) +
        toNum(b.ptfruit_pDex, 0) +
        toNum(b.pDexXingPan, 0),
      unassignedPoints: toNum(b.iPointFree, 0),
      hp: toNum(b.iHp_Max, 0),
      mp: toNum(b.iMp_Max, 0),
      physAtk: toNum(b.iDamage, 0),
      physDef: toNum(b.iDefense, 0),
      magicAtk: toNum(b.iMagDam, 0),
      magicDef: toNum(b.iMagDef, 0),
      speed: toNum(b.iSpeed, 0),
      healPower: toNum(b.iHeal, 0),
      sealHit: toNum(b.iFengAttack, 0),
      sealResist: toNum(b.iFengDodge, 0),
      physCrit: Number((toNum(b.iCritical, 0) / 30).toFixed(2)),
      magicCrit: Number((toNum(b.iMagCritical, 0) / 30).toFixed(2)),
      physCritResist: Number((toNum(b.iReCritical, 0) / 30).toFixed(2)),
      magicCritResist: Number((toNum(b.iReMagCritical, 0) / 30).toFixed(2)),
      anger: 150,
    },
    equipments,
    qiling,
    starChart,
    lunhui,
    fabao,
    pets,
    cultivation,
    meridians,
    potentials,
    mounts,
    inventoryHighlights,
    itemTradeBreakdown,
    goldAssets,
    rawPayloadHash,
    completenessWarnings: warnings,
  };

  return { snapshot, warnings };
}
