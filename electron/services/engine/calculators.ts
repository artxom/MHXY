/**
 * MHXY CBG Squad Analyzer — Exact Deterministic Calculators
 *
 * Implements exact 梦幻西游手游 numerical formulas:
 *  - Binary gem synthesis tree: 2^(target - 1) - 2^(current - 1) (with L0 -> 0)
 *  - Equipment-level & bracket-level gem caps (69->9, 89->11, 115->13, plus 简易/精致)
 *  - Cultivation exp curve: Σ 10*(k^2 + 3k + 11) with exact silver cost & caps (69->12, 89->20, 115->25)
 */

import type {
  CultivationUpgradeInput,
  CultivationUpgradeResult,
  EquipmentItem,
  GemUpgradeInput,
  GemUpgradeResult,
  LevelBracket,
  ServerPrices,
} from '../../../src/shared/types';
import { formatWan, makeCurrency, round2 } from './defaults';
import type { GemRule, NormalizedEngineRules } from './types';

// ============================================================================
// 1. Gem Upgrade Exact Calculator
// ============================================================================

export function resolveGemRule(gemType: string, rules: NormalizedEngineRules): GemRule {
  const trimmed = gemType.trim();
  if (rules.gems[trimmed]) return rules.gems[trimmed];
  // Partial / alias lookup (e.g., "黑宝" -> "黑宝石")
  for (const [name, rule] of Object.entries(rules.gems)) {
    if (name.includes(trimmed) || trimmed.includes(name)) {
      return rule;
    }
  }
  return {
    name: trimmed || '未知宝石',
    statName: '属性',
    statPerLevel: 8,
    validSlots: ['weapon', 'helmet', 'necklace', 'armor', 'belt', 'boots'],
    defaultLevel1Silver: 80_000,
    roleWeights: { seal: 1, support: 1, physical: 1, magic: 1 },
  };
}

/**
 * Total Level-1 gems embodied in a single gem of `level`.
 * Level 0 (empty slot) = 0 gems; Level n (n >= 1) = 2^(n - 1).
 */
export function totalLevel1GemsAtLevel(level: number): number {
  const n = Math.max(0, Math.floor(level));
  if (n <= 0) return 0;
  return Math.pow(2, n - 1);
}

/**
 * Returns the maximum gem level allowed on a specific piece of equipment
 * under 2026 MHXY Mobile rules (60->7, 70->9, 80->11, 90->12, 100->13,
 * plus 精致 +1), constrained by the character's level bracket.
 */
export function getEquipmentGemCap(
  equip: Pick<EquipmentItem, 'level' | 'isSimple' | 'specialEffects'>,
  bracket: LevelBracket,
  rules: NormalizedEngineRules,
): number {
  const hasJingzhi = (equip.specialEffects ?? []).some((e) => e.includes('精致'));
  const jingzhiBonus = hasJingzhi ? 1 : 0;

  let itemCap: number;
  if (equip.level <= 50) {
    itemCap = 5;
  } else if (equip.level <= 60) {
    itemCap = 7;
  } else if (equip.level <= 70) {
    itemCap = 9;
  } else if (equip.level <= 80) {
    itemCap = 11;
  } else if (equip.level <= 90) {
    itemCap = 12;
  } else {
    itemCap = 13;
  }

  const bracketBaseCap = rules.brackets[bracket]?.gemCap ?? (bracket === 69 ? 9 : bracket === 89 ? 11 : 13);
  // 89 bracket with 90简易 reaches 12段 (as seen in real CBG 89女儿村 乾坤 12+12红纹石);
  // 69 bracket with 70简易 reaches 9段 (which already equals bracketBaseCap 9).
  const bracketMaxCap =
    bracket === 89 && equip.isSimple && equip.level >= 90
      ? Math.max(bracketBaseCap, 12)
      : bracketBaseCap;

  return Math.min(itemCap, bracketMaxCap) + jingzhiBonus;
}

export function calculateGemUpgrade(
  input: GemUpgradeInput,
  prices: ServerPrices,
  rules: NormalizedEngineRules,
  bracket?: LevelBracket,
): GemUpgradeResult {
  const rule = resolveGemRule(input.gemType, rules);
  const currentLevel = Math.max(0, Math.floor(input.currentLevel));
  const targetLevel = Math.max(0, Math.floor(input.targetLevel));
  const silverPerGold =
    input.silverPerGold && input.silverPerGold > 0
      ? input.silverPerGold
      : prices.silverPerGold || rules.silverPerGold;

  const silverPerLevel1 =
    input.silverPerLevel1Gem && input.silverPerLevel1Gem > 0
      ? input.silverPerLevel1Gem
      : prices.gemLevel1Silver[rule.name] ?? rule.defaultLevel1Silver;

  if (targetLevel <= currentLevel) {
    return {
      gemType: rule.name,
      currentLevel,
      targetLevel,
      level1GemsNeeded: 0,
      cost: makeCurrency(0, 0, silverPerGold),
      statName: rule.statName,
      statGain: 0,
      goldPerStatPoint: 0,
      formulaProof: `${rule.name} 目标等级(${targetLevel})不高于当前等级(${currentLevel})，无需合成（0颗1级宝石，0银币）。`,
    };
  }

  const targetTotal = totalLevel1GemsAtLevel(targetLevel);
  const currentTotal = totalLevel1GemsAtLevel(currentLevel);
  const level1GemsNeeded = targetTotal - currentTotal;
  const silverCost = level1GemsNeeded * silverPerLevel1;
  const cost = makeCurrency(silverCost, 0, silverPerGold);

  const statGain = (targetLevel - currentLevel) * rule.statPerLevel;
  const silverPerStat = statGain > 0 ? round2(silverCost / statGain) : 0;
  const goldPerStatPoint = statGain > 0 ? round2(cost.equivalentGold / statGain) : 0;

  // Bracket cap warning
  let capWarning = '';
  if (bracket) {
    const cap = rules.brackets[bracket].gemCap;
    if (targetLevel > cap) {
      capWarning = ` 【上限警告：${bracket}级段位常规宝石上限为${cap}段，目标${targetLevel}段需确认是否佩戴简易/精致装备！】`;
    }
  } else {
    if (targetLevel > 13) {
      capWarning = ' 【上限警告：目标段位超过神威115常规上限(13段)！】';
    } else if (targetLevel > 11) {
      capWarning = ' 【提示：超过勇武89常规上限(11段)，仅限89穿90简易(12段)或神威115(13段)】';
    } else if (targetLevel > 9) {
      capWarning = ' 【提示：超过精锐69上限(9段)，仅限勇武89/神威115使用】';
    }
  }

  const expr =
    currentLevel === 0
      ? `2^(${targetLevel}-1) = ${targetTotal}`
      : `2^(${targetLevel}-1) - 2^(${currentLevel}-1) = ${targetTotal} - ${currentTotal} = ${level1GemsNeeded}`;

  const formulaProof =
    `${rule.name} ${currentLevel}→${targetLevel}级：需1级宝石 ${expr} 颗 × ${formatWan(silverPerLevel1, '银币')}/颗 = ` +
    `${formatWan(silverCost, '银币')} (0金币，按${silverPerGold}:1折合${formatWan(cost.equivalentGold, '金')})；` +
    `属性+${statGain}${rule.statName}，单点成本=${formatWan(silverPerStat, '银币')}/${rule.statName} (折合${goldPerStatPoint}金/点)。${capWarning}`;

  return {
    gemType: rule.name,
    currentLevel,
    targetLevel,
    level1GemsNeeded,
    cost,
    statName: rule.statName,
    statGain,
    goldPerStatPoint,
    formulaProof,
  };
}

// ============================================================================
// 2. Cultivation Exact Calculator
// ============================================================================

/**
 * Exact MHXY Mobile defense/anti-seal cultivation experience required for
 * upgrading `(level - 1) -> level` (1-indexed, level 1..25), synchronized with
 * `sync-workspace/rules/level-brackets.json`:
 *   - Levels 1..20 (n = level - 1 = 0..19): `10 * n^2 + 50 * n + 100`
 *     (L1=100, L2=160, L3=240, ..., L12=1860, ..., L20=4660; sum 0->12 = 9,560; 0->20 = 36,200)
 *   - Levels 21..25: 5250, 5850, 6550, 7350, 8250 (sum 0->25 = 69,450)
 * Attack tracks (人物攻法/宠物攻法) require `1.5x` experience at the same
 * `20,000 silver = 10 exp` (`2,000 silver/exp`) conversion rate.
 */
const HIGH_TIER_DEFENSE_EXP: Record<number, number> = {
  21: 5250,
  22: 5850,
  23: 6550,
  24: 7350,
  25: 8250,
};

export function cultivationExpForSingleLevel(
  level: number,
  rules: NormalizedEngineRules,
): number {
  const k = Math.floor(level);
  if (k <= 0) return 0;
  const override = rules.cultivationExpByLevel?.[k];
  if (override && override > 0) return override;
  if (k <= 20) {
    const n = k - 1;
    return 10 * n * n + 50 * n + 100;
  }
  if (HIGH_TIER_DEFENSE_EXP[k]) {
    return HIGH_TIER_DEFENSE_EXP[k];
  }
  return 8250 + (k - 25) * 1000;
}

export function isAttackCultivationTrack(trackName: string): boolean {
  const lower = trackName.toLowerCase();
  return (
    trackName.includes('攻法') ||
    trackName.includes('法术修炼') ||
    trackName.includes('物理攻') ||
    trackName.includes('宠攻') ||
    lower.includes('attack')
  );
}

export function calculateCultivation(
  input: CultivationUpgradeInput,
  prices: ServerPrices,
  rules: NormalizedEngineRules,
): CultivationUpgradeResult {
  const bracketRule = rules.brackets[input.bracket] ?? rules.brackets[89];
  const cap = bracketRule.cultivationCap;
  const currentLevel = Math.max(0, Math.floor(input.currentLevel));
  const targetLevel = Math.max(0, Math.floor(input.targetLevel));
  const cappedTargetLevel = Math.min(targetLevel, cap);

  const silverPerGold =
    input.silverPerGold && input.silverPerGold > 0
      ? input.silverPerGold
      : prices.silverPerGold || rules.silverPerGold;

  const isAttack = isAttackCultivationTrack(input.trackName);
  const expMultiplier = isAttack ? rules.cultivationAttackMultiplier : 1;
  const silverPerExp =
    input.silverPerExp && input.silverPerExp > 0
      ? input.silverPerExp
      : prices.cultivationSilverPerExp || 2_000;

  if (cappedTargetLevel <= currentLevel) {
    const capNote =
      targetLevel > cap
        ? `${input.bracket}级段位修炼上限为${cap}级（已达上限或超限）。`
        : `目标等级(${targetLevel})不高于当前等级(${currentLevel})。`;
    return {
      trackName: input.trackName,
      currentLevel,
      targetLevel,
      cappedTargetLevel: Math.max(currentLevel, cappedTargetLevel),
      expNeeded: 0,
      cost: makeCurrency(0, 0, silverPerGold),
      formulaProof: `${input.trackName} ${currentLevel}→${targetLevel}级：${capNote} 无需消耗银币。`,
    };
  }

  let baseExpNeeded = 0;
  for (let k = currentLevel + 1; k <= cappedTargetLevel; k += 1) {
    baseExpNeeded += cultivationExpForSingleLevel(k, rules);
  }
  const expNeeded = Math.round(baseExpNeeded * expMultiplier);

  const silverCost = expNeeded * silverPerExp;
  const cost = makeCurrency(silverCost, 0, silverPerGold);
  const clicks = round2(expNeeded / 10);
  const silverPerClick = silverPerExp * 10;

  const capNote =
    targetLevel > cap
      ? ` 【上限截断：${input.bracket}级段位修炼上限为${cap}级，已自动按${currentLevel}→${cappedTargetLevel}级计算】`
      : '';
  const trackKind = isAttack
    ? `攻法类(防御基础经验${baseExpNeeded.toLocaleString()} × ${expMultiplier}倍 = ${expNeeded.toLocaleString()}点)`
    : `防御/抗封类(${expNeeded.toLocaleString()}点)`;

  const formulaProof =
    `${input.trackName} ${currentLevel}→${cappedTargetLevel}级（${input.bracket}级上限${cap}）：` +
    `需修炼经验 ${trackKind}，按${formatWan(silverPerClick, '银币')}/10经验（共${clicks}次点修）计算，` +
    `总计 ${formatWan(silverCost, '银币')} (0金币，折合${formatWan(cost.equivalentGold, '金')})。${capNote}`;

  return {
    trackName: input.trackName,
    currentLevel,
    targetLevel,
    cappedTargetLevel,
    expNeeded,
    cost,
    formulaProof,
  };
}
