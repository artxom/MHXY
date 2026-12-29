/**
 * MHXY CBG Squad Analyzer — Resilient 2026 MHXY Mobile Defaults & Rule Loader
 *
 * Provides authoritative 2026 梦幻西游手游 mechanics (69/89/115 caps, gem
 * stat curves, cultivation curve, sects, fabao, stunts, speed-chain rules,
 * and server reference prices) and dynamically merges hot-loaded JSON from
 * `sync-workspace/rules/*.json` whenever present.
 */

import type {
  CurrencyBreakdown,
  EquipmentSlot,
  LevelBracket,
  PlayGoal,
  RoleArchetype,
  ServerPrices,
  SixiangType,
} from '../../../src/shared/types';
import type {
  BracketRule,
  FabaoRule,
  GemRule,
  NormalizedEngineRules,
  PetPoolRule,
  SectRule,
  StatBenchmarkTarget,
  StuntRule,
} from './types';

// ============================================================================
// 1. Numeric & Currency Utilities
// ============================================================================

export function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round(value * 100) / 100;
}

export function makeCurrency(
  silver: number,
  gold: number,
  silverPerGold = 100,
  rmb?: number,
): CurrencyBreakdown {
  const safeSilver = Math.max(0, Math.round(silver));
  const safeGold = Math.max(0, Math.round(gold));
  const ratio = silverPerGold > 0 ? silverPerGold : 100;
  const equivalentGold = round2(safeGold + safeSilver / ratio);
  return rmb !== undefined
    ? { silver: safeSilver, gold: safeGold, rmb: round2(rmb), equivalentGold }
    : { silver: safeSilver, gold: safeGold, equivalentGold };
}

export function formatWan(value: number, unit: string): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  if (abs >= 100_000_000) {
    return `${sign}${round2(abs / 100_000_000)}亿${unit}`;
  }
  if (abs >= 10_000) {
    return `${sign}${round2(abs / 10_000)}万${unit}`;
  }
  return `${sign}${Math.round(abs)}${unit}`;
}

export function formatCurrencyBrief(cost: CurrencyBreakdown): string {
  const parts: string[] = [];
  if (cost.silver > 0) parts.push(formatWan(cost.silver, '银币'));
  if (cost.gold > 0) parts.push(formatWan(cost.gold, '金币'));
  if (cost.rmb && cost.rmb > 0) parts.push(`¥${round2(cost.rmb)}`);
  if (parts.length === 0) return '0成本(免费)';
  if (cost.silver > 0 && cost.gold === 0) {
    return `${parts.join(' + ')} (0金币, 折合${formatWan(cost.equivalentGold, '金')})`;
  }
  return parts.join(' + ');
}

export function resolveBracket(level: number, declared?: LevelBracket): LevelBracket {
  if (declared === 69 || declared === 89 || declared === 115) {
    return declared;
  }
  if (level <= 69) return 69;
  if (level <= 89) return 89;
  return 115;
}

// ============================================================================
// 2. Default Server Prices (2026 MHXY Mobile Reference Book)
// ============================================================================

export const DEFAULT_SERVER_PRICES: ServerPrices = {
  profileId: 'default-server',
  serverName: '默认常规区服(参考物价)',
  updatedAt: '2026-12-26T00:00:00Z',
  silverPerGold: 100,
  gemLevel1Silver: {
    太阳石: 46_800,
    月亮石: 46_800,
    舍利子: 46_800,
    光芒石: 42_000,
    黑宝石: 48_000,
    昆仑玉: 45_000,
    翡翠石: 46_800,
    红纹石: 45_000,
    神秘石: 38_000,
  },
  cultivationSilverPerExp: 2_000, // 20,000 silver = 10 exp (攻法修炼经验为防御类的1.5倍)
  fabaoEssenceSilver: 1_500_000,
  fabaoEssenceGold: 15_000,
  referenceGoldPrices: {
    stunt_luohan: { label: '罗汉金钟装备(常规/70-80级)', category: 'stunt', gold: 900_000 },
    stunt_jingqing: { label: '晶清诀/玉清诀装备', category: 'stunt', gold: 650_000 },
    stunt_xiaoli: { label: '笑里藏刀装备', category: 'stunt', gold: 180_000 },
    stunt_yeshou: { label: '野兽之力装备', category: 'stunt', gold: 150_000 },
    stunt_fangxia: { label: '放下屠刀装备', category: 'stunt', gold: 140_000 },
    stunt_ningzhi: { label: '凝滞术/流云诀装备', category: 'stunt', gold: 150_000 },
    stunt_poxue: { label: '破血狂攻/弱点击破装备', category: 'stunt', gold: 320_000 },
    stunt_bingqing: { label: '冰清诀/水清诀装备', category: 'stunt', gold: 160_000 },
    stunt_cihang: { label: '慈航普度装备', category: 'stunt', gold: 280_000 },
    stunt_suijia: { label: '碎甲术装备', category: 'stunt', gold: 120_000 },
    stunt_sanshi: { label: '散失咒装备', category: 'stunt', gold: 140_000 },
    equip_69_60_angry_belt: { label: '60级愤怒腰带', category: 'equipment', bracket: 69, gold: 350_000 },
    equip_89_80_angry_belt: { label: '80级愤怒腰带', category: 'equipment', bracket: 89, gold: 1_200_000 },
    equip_115_100_angry_belt: { label: '100级愤怒腰带', category: 'equipment', bracket: 115, gold: 4_500_000 },
    angry_belt_69: { label: '60/70级愤怒腰带', category: 'equipment', bracket: 69, gold: 350_000 },
    angry_belt_89: { label: '70/80级愤怒腰带', category: 'equipment', bracket: 89, gold: 750_000 },
    angry_belt_115: { label: '90/100级愤怒腰带', category: 'equipment', bracket: 115, gold: 2_500_000 },
    pet_starter_phys: { label: '实用首发攻宠(连必吸偷)', category: 'pet', gold: 650_000 },
    pet_starter_magic: { label: '实用认证群法宠', category: 'pet', gold: 550_000 },
    pet_speed_support: { label: '成品配速血宠(高敏高神高隐)', category: 'pet', gold: 450_000 },
    pet_turtle_revive: { label: '成品龟速拉人宠(迟钝高神高隐)', category: 'pet', gold: 380_000 },
    pet_anti_ghost: { label: '驱鬼/感知功能宠', category: 'pet', gold: 420_000 },
    pet_flash_magic: { label: '瞬法收割宠', category: 'pet', gold: 700_000 },
    pet_flash_phys: { label: '瞬击点杀宠', category: 'pet', gold: 700_000 },
    pet_equip_piece: { label: '单件成品宠物装备', category: 'pet', gold: 25_000 },
    pet_ornament_set: { label: '3件1-2级宠物纹饰套装', category: 'pet', gold: 18_000 },
    neidan_low_to_5: { label: '低级内丹1层升至5层(4颗)', category: 'pet', gold: 16_000 },
    neidan_high_to_5: { label: '高级内丹1层升至5层(4颗)', category: 'pet', gold: 220_000 },
    qiling_4pc_def: { label: '水火不侵/刀枪不入4件套器灵', category: 'qiling', gold: 1_600_000 },
    qiling_4pc_dps: { label: '风起雷涌/急火攻心4件套器灵', category: 'qiling', gold: 2_600_000 },
    qiling_4piece_def: { label: '水火不侵/刀枪不入4件套器灵', category: 'qiling', gold: 1_600_000 },
    qiling_4piece_off: { label: '风起雷涌/急火攻心4件套器灵', category: 'qiling', gold: 2_600_000 },
    qiling_6piece: { label: '6件套成型器灵', category: 'qiling', gold: 8_000_000 },
    xingyin_slot: { label: '单件实用双有效属性星印', category: 'xingyin', gold: 250_000 },
    xingyin_effect: { label: '带核心特效(先发/示弱/平衡等)星印', category: 'xingyin', gold: 600_000 },
    lunhui_usable_piece: { label: '单件实用珍品轮回令', category: 'lunhui', gold: 150_000 },
    lunhui_slot: { label: '单件实用珍品轮回令', category: 'lunhui', gold: 150_000 },
    meridian_crystal_green: { label: '高品质绿色/蓝色星辰晶石', category: 'meridians', gold: 18_000 },
    equip_melt_fix: { label: '单件装备基础熔炼补齐/修正负属性', category: 'equipment', gold: 15_000 },
    gold_per_rmb: { label: '金币与人民币参考汇率(每1元约合金币)', category: 'currency', gold: 2_500 },
  },
  notes: '内置2026梦幻西游手游常规区参考物价；支持在 sync-workspace/prices/*.json 中自定义覆盖。',
};

// ============================================================================
// 3. Default Benchmarks & Rules (69 精锐 / 89 勇武 / 115 神威)
// ============================================================================

function buildRoleBenchmarks(
  scale: {
    hp: [number, number];
    physDef: [number, number];
    magicDef: [number, number];
    sealSpeed: [number, number];
    supportSpeed: [number, number];
    physSpeed: [number, number];
    magicSpeed: [number, number];
    sealHit: [number, number];
    sealResist: [number, number];
    healPower: [number, number];
    physAtk: [number, number];
    magicAtk: [number, number];
  },
  goalMult: number,
): Record<RoleArchetype, StatBenchmarkTarget[]> {
  const m = (v: number) => Math.round(v * goalMult);
  return {
    seal: [
      { stat: 'speed', label: '速度', min: m(scale.sealSpeed[0]), good: m(scale.sealSpeed[1]) },
      { stat: 'hp', label: '气血', min: m(scale.hp[0]), good: m(scale.hp[1]) },
      { stat: 'physDef', label: '物理防御', min: m(scale.physDef[0]), good: m(scale.physDef[1]) },
      { stat: 'magicDef', label: '法术防御', min: m(scale.magicDef[0]), good: m(scale.magicDef[1]) },
      { stat: 'sealHit', label: '封印命中', min: m(scale.sealHit[0]), good: m(scale.sealHit[1]) },
      { stat: 'sealResist', label: '抵抗封印', min: m(scale.sealResist[0]), good: m(scale.sealResist[1]) },
    ],
    support: [
      { stat: 'hp', label: '气血', min: m(scale.hp[0] * 1.06), good: m(scale.hp[1] * 1.06) },
      { stat: 'physDef', label: '物理防御', min: m(scale.physDef[0] * 1.04), good: m(scale.physDef[1] * 1.04) },
      { stat: 'magicDef', label: '法术防御', min: m(scale.magicDef[0] * 1.02), good: m(scale.magicDef[1] * 1.02) },
      { stat: 'speed', label: '速度', min: m(scale.supportSpeed[0]), good: m(scale.supportSpeed[1]) },
      { stat: 'healPower', label: '治疗强度', min: m(scale.healPower[0]), good: m(scale.healPower[1]) },
    ],
    physical: [
      { stat: 'physAtk', label: '物理伤害', min: m(scale.physAtk[0]), good: m(scale.physAtk[1]) },
      { stat: 'speed', label: '速度', min: m(scale.physSpeed[0]), good: m(scale.physSpeed[1]) },
      { stat: 'hp', label: '气血', min: m(scale.hp[0] * 0.90), good: m(scale.hp[1] * 0.90) },
      { stat: 'physDef', label: '物理防御', min: m(scale.physDef[0] * 0.78), good: m(scale.physDef[1] * 0.78) },
      { stat: 'magicDef', label: '法术防御', min: m(scale.magicDef[0] * 0.76), good: m(scale.magicDef[1] * 0.76) },
    ],
    magic: [
      { stat: 'magicAtk', label: '法术伤害', min: m(scale.magicAtk[0]), good: m(scale.magicAtk[1]) },
      { stat: 'hp', label: '气血', min: m(scale.hp[0] * 0.92), good: m(scale.hp[1] * 0.92) },
      { stat: 'physDef', label: '物理防御', min: m(scale.physDef[0] * 0.78), good: m(scale.physDef[1] * 0.78) },
      { stat: 'magicDef', label: '法术防御', min: m(scale.magicDef[0] * 0.95), good: m(scale.magicDef[1] * 0.95) },
      { stat: 'speed', label: '速度', min: m(scale.magicSpeed[0]), good: m(scale.magicSpeed[1]) },
    ],
  };
}

function buildGoalBenchmarks(
  baseScale: Parameters<typeof buildRoleBenchmarks>[0],
): Record<PlayGoal, Record<RoleArchetype, StatBenchmarkTarget[]>> {
  return {
    pve_daily: buildRoleBenchmarks(baseScale, 0.85),
    pve_hard: buildRoleBenchmarks(baseScale, 1.0),
    balanced: buildRoleBenchmarks(baseScale, 1.03),
    pvp_arena: buildRoleBenchmarks(baseScale, 1.08),
    pvp_top: buildRoleBenchmarks(baseScale, 1.18),
  };
}

const DEFAULT_BRACKETS: Record<LevelBracket, BracketRule> = {
  69: {
    bracket: 69,
    label: '精锐组 (69级)',
    maxEquipLevel: 60,
    maxSimpleEquipLevel: 70,
    gemCap: 9,
    cultivationCap: 12,
    petMaxLevel: 79,
    potentialFruitsCap: 12,
    turtleSpeedThreshold: 420,
    benchmarks: buildGoalBenchmarks({
      hp: [3300, 4100],
      physDef: [1200, 1500],
      magicDef: [850, 1080],
      sealSpeed: [980, 1180],
      supportSpeed: [830, 980],
      physSpeed: [700, 840],
      magicSpeed: [480, 620],
      sealHit: [1200, 1450],
      sealResist: [1100, 1350],
      healPower: [580, 740],
      physAtk: [1650, 1950],
      magicAtk: [1250, 1480],
    }),
  },
  89: {
    bracket: 89,
    label: '勇武组 (89级)',
    maxEquipLevel: 80,
    maxSimpleEquipLevel: 90,
    gemCap: 11,
    cultivationCap: 20,
    petMaxLevel: 99,
    potentialFruitsCap: 26,
    turtleSpeedThreshold: 550,
    benchmarks: buildGoalBenchmarks({
      hp: [4300, 5200],
      physDef: [1650, 2000],
      magicDef: [1180, 1450],
      sealSpeed: [1300, 1520],
      supportSpeed: [1100, 1280],
      physSpeed: [920, 1100],
      magicSpeed: [620, 780],
      sealHit: [1750, 2050],
      sealResist: [1600, 1900],
      healPower: [780, 960],
      physAtk: [2200, 2580],
      magicAtk: [1680, 1980],
    }),
  },
  115: {
    bracket: 115,
    label: '神威组 (115级)',
    maxEquipLevel: 100,
    maxSimpleEquipLevel: 110,
    gemCap: 13,
    cultivationCap: 25,
    petMaxLevel: 125,
    potentialFruitsCap: 36,
    turtleSpeedThreshold: 680,
    benchmarks: buildGoalBenchmarks({
      hp: [5600, 6900],
      physDef: [2150, 2600],
      magicDef: [1550, 1900],
      sealSpeed: [1650, 1950],
      supportSpeed: [1420, 1650],
      physSpeed: [1180, 1420],
      magicSpeed: [780, 960],
      sealHit: [2250, 2650],
      sealResist: [2100, 2480],
      healPower: [980, 1220],
      physAtk: [2850, 3350],
      magicAtk: [2180, 2560],
    }),
  },
};

const DEFAULT_GEMS: Record<string, GemRule> = {
  太阳石: {
    name: '太阳石',
    statName: '物理伤害',
    statPerLevel: 8,
    validSlots: ['weapon', 'helmet'],
    defaultLevel1Silver: 46_800,
    roleWeights: { physical: 1.5, magic: 0.25, seal: 0.1, support: 0.1 },
  },
  月亮石: {
    name: '月亮石',
    statName: '物理防御',
    statPerLevel: 12,
    validSlots: ['helmet', 'armor'],
    defaultLevel1Silver: 46_800,
    roleWeights: { seal: 1.25, support: 1.3, physical: 1.0, magic: 1.05 },
  },
  舍利子: {
    name: '舍利子',
    statName: '法术伤害',
    statPerLevel: 6,
    validSlots: ['weapon', 'necklace'],
    defaultLevel1Silver: 46_800,
    roleWeights: { magic: 1.5, physical: 0.1, seal: 0.1, support: 0.1 },
  },
  光芒石: {
    name: '光芒石',
    statName: '气血',
    statPerLevel: 40,
    validSlots: ['armor', 'belt'],
    defaultLevel1Silver: 42_000,
    roleWeights: { magic: 1.1, support: 1.0, physical: 0.9, seal: 0.85 },
  },
  黑宝石: {
    name: '黑宝石',
    statName: '速度',
    statPerLevel: 8,
    validSlots: ['belt', 'boots'],
    defaultLevel1Silver: 48_000,
    roleWeights: { seal: 1.55, support: 1.3, physical: 1.2, magic: 0.7 },
  },
  昆仑玉: {
    name: '昆仑玉',
    statName: '治疗强度',
    statPerLevel: 8,
    validSlots: ['weapon', 'armor'],
    defaultLevel1Silver: 45_000,
    roleWeights: { support: 1.45, seal: 0.2, physical: 0.1, magic: 0.1 },
  },
  翡翠石: {
    name: '翡翠石',
    statName: '法术防御',
    statPerLevel: 8,
    validSlots: ['necklace', 'armor'],
    defaultLevel1Silver: 46_800,
    roleWeights: { seal: 1.15, support: 1.2, physical: 1.0, magic: 0.8 },
  },
  红纹石: {
    name: '红纹石',
    statName: '封印命中',
    statPerLevel: 6,
    validSlots: ['weapon'],
    defaultLevel1Silver: 45_000,
    roleWeights: { seal: 1.45, support: 0.1, physical: 0.1, magic: 0.1 },
  },
  神秘石: {
    name: '神秘石',
    statName: '抵抗封印',
    statPerLevel: 4,
    validSlots: ['belt', 'boots'],
    defaultLevel1Silver: 38_000,
    roleWeights: { magic: 0.95, support: 0.7, seal: 0.5, physical: 0.6 },
  },
};

const DEFAULT_SECTS: Record<string, SectRule> = {
  女儿村: { name: '女儿村', race: 'human', role: 'seal', speedPriority: 10, coreStats: ['速度', '封印命中', '物理防御', '法术防御'] },
  方寸山: { name: '方寸山', race: 'human', role: 'seal', speedPriority: 12, coreStats: ['速度', '封印命中', '物理防御', '气血'] },
  盘丝洞: { name: '盘丝洞', race: 'demon', role: 'seal', speedPriority: 13, coreStats: ['速度', '封印命中', '气血', '物理防御'] },
  阴曹地府: { name: '阴曹地府', race: 'demon', role: 'support', speedPriority: 20, coreStats: ['速度', '物理防御', '气血', '法术防御'] },
  普陀山: { name: '普陀山', race: 'immortal', role: 'support', speedPriority: 22, coreStats: ['治疗强度', '速度', '物理防御', '气血'] },
  化生寺: { name: '化生寺', race: 'human', role: 'support', speedPriority: 24, coreStats: ['治疗强度', '速度', '物理防御', '法术防御'] },
  大唐官府: { name: '大唐官府', race: 'human', role: 'physical', speedPriority: 30, coreStats: ['物理伤害', '速度', '气血'] },
  月宫: { name: '月宫', race: 'immortal', role: 'physical', speedPriority: 31, coreStats: ['物理伤害', '速度', '气血'] },
  花果山: { name: '花果山', race: 'immortal', role: 'physical', speedPriority: 32, coreStats: ['物理伤害', '速度', '气血'] },
  狮驼岭: { name: '狮驼岭', race: 'demon', role: 'physical', speedPriority: 33, coreStats: ['物理伤害', '速度', '气血'] },
  魔王寨: { name: '魔王寨', race: 'demon', role: 'magic', speedPriority: 40, coreStats: ['法术伤害', '气血', '法术防御'] },
  小雷音: { name: '小雷音', race: 'demon', role: 'magic', speedPriority: 41, coreStats: ['法术伤害', '速度', '气血'] },
  须弥海: { name: '须弥海', race: 'immortal', role: 'magic', speedPriority: 42, coreStats: ['法术伤害', '气血', '法术防御'] },
  龙宫: { name: '龙宫', race: 'immortal', role: 'magic', speedPriority: 44, coreStats: ['法术伤害', '气血', '法术防御'] },
  东海渊: { name: '东海渊', race: 'immortal', role: 'magic', speedPriority: 45, coreStats: ['法术伤害', '气血', '法术防御'] },
};

const DEFAULT_FABAO: Record<string, FabaoRule> = {
  风袋: { name: '风袋', category: 'passive', maxLevel: 10, coreRoles: ['seal', 'support', 'physical'], recommendedSixiang: { seal: 'taiyin', support: 'taiyin', physical: 'taiyin' } },
  金甲仙衣: { name: '金甲仙衣', category: 'passive', maxLevel: 10, coreRoles: ['seal', 'support', 'physical', 'magic'], recommendedSixiang: { seal: 'shaoyang', support: 'shaoyang', physical: 'shaoyang', magic: 'shaoyang' } },
  降魔斗篷: { name: '降魔斗篷', category: 'passive', maxLevel: 10, coreRoles: ['seal', 'support', 'physical', 'magic'], recommendedSixiang: { seal: 'taiyin', support: 'taiyin', physical: 'taiyin', magic: 'taiyin' } },
  飞剑: { name: '飞剑', category: 'passive', maxLevel: 10, coreRoles: ['physical'], recommendedSixiang: { physical: 'taiyin' } },
  附灵玉: { name: '附灵玉', category: 'passive', maxLevel: 10, coreRoles: ['magic'], recommendedSixiang: { magic: 'taiyin' } },
  碧玉葫芦: { name: '碧玉葫芦', category: 'passive', maxLevel: 10, coreRoles: ['support'], recommendedSixiang: { support: 'taiyin' } },
  七宝玲珑灯: { name: '七宝玲珑灯', category: 'passive', maxLevel: 10, coreRoles: ['seal', 'support'], recommendedSixiang: { seal: 'taiyang', support: 'taiyang' } },
  九黎战鼓: { name: '九黎战鼓', category: 'passive', maxLevel: 10, coreRoles: ['physical'], recommendedSixiang: { physical: 'taiyin' } },
  汇灵盏: { name: '汇灵盏', category: 'passive', maxLevel: 10, coreRoles: ['magic'], recommendedSixiang: { magic: 'taiyin' } },
  盘龙壁: { name: '盘龙壁', category: 'passive', maxLevel: 10, coreRoles: ['support'], recommendedSixiang: { support: 'taiyang' } },
  乾坤玄火塔: { name: '乾坤玄火塔', category: 'active', maxLevel: 10, coreRoles: ['seal', 'support'], recommendedSixiang: { seal: 'shaoyang', support: 'shaoyang' } },
  苍白纸人: { name: '苍白纸人', category: 'active', maxLevel: 10, coreRoles: ['seal', 'support', 'physical', 'magic'], recommendedSixiang: { seal: 'shaoyin', support: 'shaoyin', physical: 'shaoyin', magic: 'shaoyin' } },
  无魂傀儡: { name: '无魂傀儡', category: 'active', maxLevel: 10, coreRoles: ['physical', 'magic'], recommendedSixiang: { physical: 'shaoyang', magic: 'shaoyang' } },
  番天印: { name: '番天印', category: 'active', maxLevel: 10, coreRoles: [], recommendedSixiang: { seal: 'shaoyin' } },
  惊魂铃: { name: '惊魂铃', category: 'active', maxLevel: 10, coreRoles: [], recommendedSixiang: { seal: 'taiyang' } },
};

const DEFAULT_STUNTS: StuntRule[] = [
  {
    key: '罗汉金钟',
    aliases: ['罗汉金钟'],
    angerCost: 150,
    angryBeltCost: 120,
    isBigStunt: true,
    maxUsefulCount: 2,
    requiredByGoal: { pve_daily: 1, pve_hard: 1, balanced: 1, pvp_arena: 2, pvp_top: 2 },
    preferredRoles: ['support', 'seal'],
    priceRefKey: 'stunt_luohan',
    defaultCostGold: 800_000,
  },
  {
    key: '晶清诀/玉清诀',
    aliases: ['晶清诀', '玉清诀'],
    angerCost: 150,
    angryBeltCost: 120,
    isBigStunt: true,
    maxUsefulCount: 2,
    requiredByGoal: { pve_daily: 0, pve_hard: 1, balanced: 1, pvp_arena: 1, pvp_top: 2 },
    preferredRoles: ['support', 'seal'],
    priceRefKey: 'stunt_jingqing',
    defaultCostGold: 650_000,
  },
  {
    key: '笑里藏刀',
    aliases: ['笑里藏刀'],
    angerCost: 40,
    angryBeltCost: 32,
    isBigStunt: false,
    maxUsefulCount: 2,
    requiredByGoal: { pve_daily: 0, pve_hard: 0, balanced: 1, pvp_arena: 1, pvp_top: 2 },
    preferredRoles: ['seal', 'support'],
    priceRefKey: 'stunt_xiaoli',
    defaultCostGold: 180_000,
  },
  {
    key: '野兽之力',
    aliases: ['野兽之力'],
    angerCost: 40,
    angryBeltCost: 32,
    isBigStunt: false,
    maxUsefulCount: 1,
    requiredByGoal: { pve_daily: 0, pve_hard: 1, balanced: 1, pvp_arena: 1, pvp_top: 1 },
    onlyIfSquadHasRoles: ['physical'],
    preferredRoles: ['support', 'physical'],
    priceRefKey: 'stunt_yeshou',
    defaultCostGold: 150_000,
  },
  {
    key: '放下屠刀',
    aliases: ['放下屠刀'],
    angerCost: 40,
    angryBeltCost: 32,
    isBigStunt: false,
    maxUsefulCount: 1,
    requiredByGoal: { pve_daily: 0, pve_hard: 1, balanced: 1, pvp_arena: 1, pvp_top: 1 },
    preferredRoles: ['support', 'seal'],
    priceRefKey: 'stunt_fangxia',
    defaultCostGold: 140_000,
  },
  {
    key: '凝滞术/流云诀',
    aliases: ['凝滞术', '流云诀'],
    angerCost: 40,
    angryBeltCost: 32,
    isBigStunt: false,
    maxUsefulCount: 2,
    requiredByGoal: { pve_daily: 0, pve_hard: 0, balanced: 1, pvp_arena: 1, pvp_top: 2 },
    preferredRoles: ['seal', 'support'],
    priceRefKey: 'stunt_ningzhi',
    defaultCostGold: 150_000,
  },
  {
    key: '破血狂攻/弱点击破',
    aliases: ['破血狂攻', '弱点击破'],
    angerCost: 80,
    angryBeltCost: 64,
    isBigStunt: false,
    maxUsefulCount: 2,
    requiredByGoal: { pve_daily: 0, pve_hard: 1, balanced: 1, pvp_arena: 1, pvp_top: 1 },
    onlyIfSquadHasRoles: ['physical'],
    preferredRoles: ['physical'],
    priceRefKey: 'stunt_poxue',
    defaultCostGold: 320_000,
  },
  {
    key: '冰清诀/水清诀',
    aliases: ['冰清诀', '水清诀'],
    angerCost: 50,
    angryBeltCost: 40,
    isBigStunt: false,
    maxUsefulCount: 2,
    requiredByGoal: { pve_daily: 0, pve_hard: 1, balanced: 1, pvp_arena: 1, pvp_top: 2 },
    preferredRoles: ['support', 'seal'],
    priceRefKey: 'stunt_bingqing',
    defaultCostGold: 160_000,
  },
  {
    key: '慈航普度',
    aliases: ['慈航普度'],
    angerCost: 150,
    angryBeltCost: 120,
    isBigStunt: true,
    maxUsefulCount: 1,
    requiredByGoal: { pve_daily: 0, pve_hard: 0, balanced: 0, pvp_arena: 0, pvp_top: 1 },
    preferredRoles: ['support', 'seal'],
    priceRefKey: 'stunt_cihang',
    defaultCostGold: 280_000,
  },
  {
    key: '碎甲术',
    aliases: ['碎甲术'],
    angerCost: 65,
    angryBeltCost: 52,
    isBigStunt: false,
    maxUsefulCount: 1,
    requiredByGoal: { pve_daily: 0, pve_hard: 0, balanced: 0, pvp_arena: 0, pvp_top: 0 },
    onlyIfSquadHasRoles: ['physical'],
    preferredRoles: ['support', 'physical'],
    priceRefKey: 'stunt_suijia',
    defaultCostGold: 120_000,
  },
  {
    key: '散失咒',
    aliases: ['散失咒'],
    angerCost: 70,
    angryBeltCost: 56,
    isBigStunt: false,
    maxUsefulCount: 1,
    requiredByGoal: { pve_daily: 0, pve_hard: 0, balanced: 0, pvp_arena: 0, pvp_top: 0 },
    preferredRoles: ['seal', 'support'],
    priceRefKey: 'stunt_sanshi',
    defaultCostGold: 140_000,
  },
];

const DEFAULT_PET_POOL: PetPoolRule[] = [
  {
    roleTag: 'starter_phys',
    label: '首发物理攻宠',
    targetByGoal: { pve_daily: 3, pve_hard: 5, balanced: 5, pvp_arena: 4, pvp_top: 5 },
    defaultCostGold: 380_000,
  },
  {
    roleTag: 'starter_magic',
    label: '首发/认证群法宠',
    targetByGoal: { pve_daily: 5, pve_hard: 5, balanced: 5, pvp_arena: 4, pvp_top: 5 },
    defaultCostGold: 320_000,
  },
  {
    roleTag: 'speed_support',
    label: '配速血宠/卡速宠',
    targetByGoal: { pve_daily: 1, pve_hard: 2, balanced: 2, pvp_arena: 3, pvp_top: 4 },
    defaultCostGold: 220_000,
  },
  {
    roleTag: 'turtle_revive',
    label: '龟速拉人宠',
    targetByGoal: { pve_daily: 1, pve_hard: 2, balanced: 2, pvp_arena: 2, pvp_top: 3 },
    defaultCostGold: 180_000,
  },
  {
    roleTag: 'anti_ghost',
    label: '驱鬼/感知功能宠',
    targetByGoal: { pve_daily: 1, pve_hard: 2, balanced: 2, pvp_arena: 2, pvp_top: 3 },
    defaultCostGold: 260_000,
  },
  {
    roleTag: 'flash_magic',
    label: '瞬法收割宠',
    targetByGoal: { pve_daily: 0, pve_hard: 0, balanced: 1, pvp_arena: 2, pvp_top: 3 },
    defaultCostGold: 450_000,
  },
  {
    roleTag: 'flash_phys',
    label: '瞬击点杀宠',
    targetByGoal: { pve_daily: 0, pve_hard: 0, balanced: 0, pvp_arena: 1, pvp_top: 2 },
    defaultCostGold: 450_000,
  },
];

export const DEFAULT_RULES: NormalizedEngineRules = {
  silverPerGold: 100,
  agilityToSpeed: 1.5,
  safeSpeedGapPercent: 10,
  warnSpeedGapPercent: 5,
  brackets: DEFAULT_BRACKETS,
  gems: DEFAULT_GEMS,
  sects: DEFAULT_SECTS,
  fabao: DEFAULT_FABAO,
  stunts: DEFAULT_STUNTS,
  petPool: DEFAULT_PET_POOL,
  cultivationAttackMultiplier: 1.5,
  goldPerRmb: 2_500,
};

// ============================================================================
// 4. Defensive Dynamic Rule Merger (reads sync-workspace/rules/*.json if loaded)
// ============================================================================

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function normalizeSixiang(value: unknown): SixiangType | undefined {
  if (typeof value !== 'string') return undefined;
  const v = value.toLowerCase().trim();
  if (v === 'taiyang' || v === '太阳') return 'taiyang';
  if (v === 'shaoyang' || v === '少阳') return 'shaoyang';
  if (v === 'taiyin' || v === '太阴') return 'taiyin';
  if (v === 'shaoyin' || v === '少阴') return 'shaoyin';
  return undefined;
}

function normalizeRole(value: unknown): RoleArchetype | undefined {
  if (typeof value !== 'string') return undefined;
  const v = value.toLowerCase().trim();
  if (v === 'seal' || v === '封系') return 'seal';
  if (v === 'support' || v === '辅助') return 'support';
  if (v === 'physical' || v === '物理') return 'physical';
  if (v === 'magic' || v === '法系') return 'magic';
  return undefined;
}

/**
 * Merges hot-loaded JSON files from `data.getLoadedRules()` (`level-brackets`,
 * `gems`, `sects`, `fabao`, `stunts-and-squad`) onto `DEFAULT_RULES` without
 * throwing on schema differences or partial edits.
 */
export function resolveEngineRules(
  loadedRules: Record<string, unknown> | null | undefined,
): NormalizedEngineRules {
  const rules: NormalizedEngineRules = {
    ...DEFAULT_RULES,
    brackets: {
      69: { ...DEFAULT_RULES.brackets[69] },
      89: { ...DEFAULT_RULES.brackets[89] },
      115: { ...DEFAULT_RULES.brackets[115] },
    },
    gems: { ...DEFAULT_RULES.gems },
    sects: { ...DEFAULT_RULES.sects },
    fabao: { ...DEFAULT_RULES.fabao },
    stunts: DEFAULT_RULES.stunts.map((s) => ({ ...s, requiredByGoal: { ...s.requiredByGoal } })),
    petPool: DEFAULT_RULES.petPool.map((p) => ({ ...p, targetByGoal: { ...p.targetByGoal } })),
  };

  if (!loadedRules || !isRecord(loadedRules)) {
    return rules;
  }

  // --- 1. level-brackets.json ---
  const lb = loadedRules['level-brackets'] ?? loadedRules['levelBrackets'];
  if (isRecord(lb)) {
    const conv = isRecord(lb['currencyConversion']) ? lb['currencyConversion'] : lb;
    const ratio = asNumber(conv['silverPerGold'] ?? conv['silver_per_gold']);
    if (ratio && ratio > 0) rules.silverPerGold = ratio;

    const cultFormula = isRecord(lb['cultivationFormula']) ? lb['cultivationFormula'] : null;
    if (cultFormula) {
      const atkMult = asNumber(cultFormula['attackCostMultiplier']);
      if (atkMult && atkMult > 0) rules.cultivationAttackMultiplier = atkMult;
      const defArr = cultFormula['defenseExpPerLevel'];
      if (Array.isArray(defArr) && defArr.length > 0) {
        const parsed: Record<number, number> = {};
        defArr.forEach((v, idx) => {
          const n = asNumber(v);
          if (n && n > 0) parsed[idx + 1] = n;
        });
        if (Object.keys(parsed).length > 0) {
          rules.cultivationExpByLevel = parsed;
        }
      }
    }

    const bracketsRaw = isRecord(lb['brackets']) ? lb['brackets'] : lb;
    for (const key of ['69', '89', '115'] as const) {
      const bNum = Number(key) as LevelBracket;
      const entry = bracketsRaw[key];
      if (!isRecord(entry)) continue;
      const base = rules.brackets[bNum];
      const gemCap = asNumber(entry['gemCap'] ?? entry['maxGemLevel'] ?? entry['max_gem_level']);
      const cultCap = asNumber(entry['cultivationCap'] ?? entry['maxCultivationLevel'] ?? entry['max_cultivation_level']);
      const petCap = asNumber(entry['petMaxLevel'] ?? entry['maxPetLevel'] ?? entry['max_pet_level']);
      const potCap = asNumber(entry['potentialFruitsCap'] ?? entry['maxPotentialFruits'] ?? entry['max_potential_fruits']);
      if (gemCap && gemCap > 0) base.gemCap = gemCap;
      if (cultCap && cultCap > 0) base.cultivationCap = cultCap;
      if (petCap && petCap > 0) base.petMaxLevel = petCap;
      if (potCap && potCap > 0) base.potentialFruitsCap = potCap;

      // Merge per-goal role benchmarks from sync-workspace/rules/level-brackets.json
      const bmRaw = entry['benchmarks'];
      if (isRecord(bmRaw)) {
        const mergedBenchmarks = { ...base.benchmarks };
        for (const goalKey of ['pve_daily', 'pve_hard', 'balanced', 'pvp_arena', 'pvp_top'] as PlayGoal[]) {
          const goalObj = bmRaw[goalKey];
          if (!isRecord(goalObj)) continue;
          const roleMap = { ...mergedBenchmarks[goalKey] };
          for (const roleKey of ['seal', 'support', 'physical', 'magic'] as RoleArchetype[]) {
            const roleStats = goalObj[roleKey];
            if (!isRecord(roleStats)) continue;
            const targets: StatBenchmarkTarget[] = [];
            for (const [statKey, spec] of Object.entries(roleStats)) {
              if (!isRecord(spec)) continue;
              const min = asNumber(spec['min']);
              const good = asNumber(spec['good']);
              const label = asString(spec['label']) ?? statKey;
              if (min !== undefined && good !== undefined) {
                targets.push({
                  stat: statKey as StatBenchmarkTarget['stat'],
                  label,
                  min,
                  good,
                });
              }
            }
            if (targets.length > 0) {
              roleMap[roleKey] = targets;
            }
          }
          mergedBenchmarks[goalKey] = roleMap;
        }
        base.benchmarks = mergedBenchmarks;
      }
    }

    const expTable = lb['cultivationExpByLevel'] ?? lb['cultivation_exp_by_level'];
    if (isRecord(expTable)) {
      const parsed: Record<number, number> = {};
      for (const [lvlKey, expVal] of Object.entries(expTable)) {
        const lvl = Number(lvlKey);
        const exp = asNumber(expVal);
        if (Number.isInteger(lvl) && lvl >= 1 && exp && exp > 0) {
          parsed[lvl] = exp;
        }
      }
      if (Object.keys(parsed).length > 0) {
        rules.cultivationExpByLevel = parsed;
      }
    }
  }

  // --- 2. gems.json ---
  const gemsRaw = loadedRules['gems'];
  if (isRecord(gemsRaw)) {
    const gemList = Array.isArray(gemsRaw['gems'])
      ? gemsRaw['gems']
      : isRecord(gemsRaw['gems'])
        ? Object.entries(gemsRaw['gems']).map(([name, v]) => (isRecord(v) ? { name, ...v } : null))
        : Object.entries(gemsRaw).map(([name, v]) => (isRecord(v) ? { name, ...v } : null));

    for (const item of gemList) {
      if (!isRecord(item)) continue;
      const name = asString(item['name'] ?? item['gemType']);
      if (!name) continue;
      const existing = rules.gems[name];
      const statPerLevel = asNumber(
        item['gainPerLevel'] ?? item['statPerLevel'] ?? item['stat_per_level'] ?? item['perLevel'],
      );
      const statName = asString(item['statName'] ?? item['stat_name'] ?? item['stat']);
      const defaultSilver = asNumber(item['defaultLevel1Silver'] ?? item['level1Silver']);
      const rawSlots = Array.isArray(item['validSlots'] ?? item['slots'])
        ? ((item['validSlots'] ?? item['slots']) as unknown[]).filter(
            (s): s is EquipmentSlot =>
              typeof s === 'string' &&
              ['weapon', 'helmet', 'necklace', 'armor', 'belt', 'boots'].includes(s),
          )
        : undefined;

      if (existing) {
        rules.gems[name] = {
          ...existing,
          ...(statName ? { statName } : {}),
          ...(statPerLevel && statPerLevel > 0 ? { statPerLevel } : {}),
          ...(defaultSilver && defaultSilver > 0 ? { defaultLevel1Silver: defaultSilver } : {}),
          ...(rawSlots && rawSlots.length > 0 ? { validSlots: rawSlots } : {}),
        };
      } else if (statName && statPerLevel && statPerLevel > 0) {
        rules.gems[name] = {
          name,
          statName,
          statPerLevel,
          validSlots: rawSlots && rawSlots.length > 0 ? rawSlots : ['weapon'],
          defaultLevel1Silver: defaultSilver ?? 46_800,
          roleWeights: { seal: 1, support: 1, physical: 1, magic: 1 },
        };
      }
    }
  }

  // --- 3. sects.json ---
  const sectsRaw = loadedRules['sects'];
  if (isRecord(sectsRaw)) {
    const attrConv = isRecord(sectsRaw['attributeConversion']) ? sectsRaw['attributeConversion'] : null;
    const formulas = attrConv && isRecord(attrConv['formulas']) ? attrConv['formulas'] : null;
    const agilityObj = formulas && isRecord(formulas['agility']) ? formulas['agility'] : null;
    const agi = asNumber(
      agilityObj?.['speed'] ??
        sectsRaw['agilityToSpeed'] ??
        (isRecord(sectsRaw['attributeFormulas']) ? sectsRaw['attributeFormulas']['agilityToSpeed'] : undefined),
    );
    if (agi && agi > 0) rules.agilityToSpeed = agi;

    const sectItems = Array.isArray(sectsRaw['sects'])
      ? sectsRaw['sects']
      : isRecord(sectsRaw['sects'])
        ? Object.entries(sectsRaw['sects']).map(([name, v]) => (isRecord(v) ? { name, ...v } : null))
        : [];
    for (const item of sectItems) {
      if (!isRecord(item)) continue;
      const name = asString(item['name']);
      if (!name) continue;
      const role = normalizeRole(item['role']);
      const rawRank = asNumber(item['speedPriorityRank']);
      const priority =
        asNumber(item['speedPriority'] ?? item['speed_priority']) ??
        (rawRank !== undefined ? rawRank * 10 : undefined);
      const existing = rules.sects[name];
      if (existing) {
        rules.sects[name] = {
          ...existing,
          ...(role ? { role } : {}),
          // Keep finer intra-role tie-breaking if existing priority is already in same 10-band
          ...(priority !== undefined && Math.floor(existing.speedPriority / 10) !== Math.floor(priority / 10)
            ? { speedPriority: priority }
            : {}),
        };
      } else if (role) {
        rules.sects[name] = {
          name,
          race: (item['race'] as 'human' | 'demon' | 'immortal') || 'human',
          role,
          speedPriority: priority ?? 35,
          coreStats: Array.isArray(item['coreStats']) ? (item['coreStats'] as string[]) : [],
        };
      }
    }
  }

  // --- 4. fabao.json ---
  const fabaoRaw = loadedRules['fabao'];
  if (isRecord(fabaoRaw)) {
    const fbItems = Array.isArray(fabaoRaw['fabao'])
      ? fabaoRaw['fabao']
      : Array.isArray(fabaoRaw['items'])
        ? fabaoRaw['items']
        : [];
    for (const item of fbItems) {
      if (!isRecord(item)) continue;
      const name = asString(item['name']);
      if (!name) continue;
      const existing = rules.fabao[name];
      const maxLevel = asNumber(item['maxLevel'] ?? item['max_level']);
      const recMap: Partial<Record<RoleArchetype, SixiangType>> = existing ? { ...existing.recommendedSixiang } : {};

      const recRaw = item['recommendedSixiang'];
      if (isRecord(recRaw)) {
        for (const [rKey, sxVal] of Object.entries(recRaw)) {
          const rNorm = normalizeRole(rKey);
          const sxNorm = normalizeSixiang(sxVal);
          if (rNorm && sxNorm) recMap[rNorm] = sxNorm;
        }
      }
      const recByRole = item['recommendedByRole'];
      if (isRecord(recByRole)) {
        for (const [rKey, roleObj] of Object.entries(recByRole)) {
          const rNorm = normalizeRole(rKey);
          if (!rNorm || !isRecord(roleObj)) continue;
          const pref = Array.isArray(roleObj['preferred']) ? roleObj['preferred'][0] : roleObj['preferred'];
          const sxNorm = normalizeSixiang(pref);
          if (sxNorm) recMap[rNorm] = sxNorm;
        }
      }

      const coreRolesRaw = Array.isArray(item['coreForRoles'])
        ? (item['coreForRoles'] as unknown[])
            .map((r) => normalizeRole(r))
            .filter((r): r is RoleArchetype => Boolean(r))
        : undefined;

      if (existing) {
        rules.fabao[name] = {
          ...existing,
          ...(maxLevel && maxLevel > 0 ? { maxLevel } : {}),
          ...(coreRolesRaw && coreRolesRaw.length > 0 ? { coreRoles: coreRolesRaw } : {}),
          recommendedSixiang: recMap,
        };
      }
    }
  }

  // --- 5. stunts-and-squad.json ---
  const squadRaw = loadedRules['stunts-and-squad'] ?? loadedRules['stuntsAndSquad'];
  if (isRecord(squadRaw)) {
    const speedRaw =
      squadRaw['speedChainRules'] ??
      squadRaw['speedRules'] ??
      squadRaw['speed_rules'] ??
      squadRaw['speed'];
    if (isRecord(speedRaw)) {
      const safeGap = asNumber(speedRaw['safeGapPercent'] ?? speedRaw['safe_gap_percent']);
      const warnGap = asNumber(speedRaw['warnGapPercent'] ?? speedRaw['warn_gap_percent']);
      if (safeGap && safeGap > 0) rules.safeSpeedGapPercent = safeGap;
      if (warnGap && warnGap > 0) rules.warnSpeedGapPercent = warnGap;
    }
  }

  return rules;
}

export function resolveServerPrices(prices: ServerPrices | null | undefined): ServerPrices {
  if (!prices) return DEFAULT_SERVER_PRICES;
  return {
    ...DEFAULT_SERVER_PRICES,
    ...prices,
    silverPerGold: prices.silverPerGold > 0 ? prices.silverPerGold : DEFAULT_SERVER_PRICES.silverPerGold,
    cultivationSilverPerExp:
      prices.cultivationSilverPerExp > 0
        ? prices.cultivationSilverPerExp
        : DEFAULT_SERVER_PRICES.cultivationSilverPerExp,
    gemLevel1Silver: {
      ...DEFAULT_SERVER_PRICES.gemLevel1Silver,
      ...(prices.gemLevel1Silver ?? {}),
    },
    referenceGoldPrices: {
      ...DEFAULT_SERVER_PRICES.referenceGoldPrices,
      ...(prices.referenceGoldPrices ?? {}),
    },
  };
}

export function getReferenceGoldPrice(
  prices: ServerPrices,
  key: string,
  fallbackGold: number,
): number {
  const item = prices.referenceGoldPrices?.[key];
  if (item && typeof item.gold === 'number' && item.gold > 0) {
    return item.gold;
  }
  return fallbackGold;
}

export function getGoldPerRmb(prices: ServerPrices, rules: NormalizedEngineRules): number {
  return getReferenceGoldPrice(prices, 'gold_per_rmb', rules.goldPerRmb);
}
