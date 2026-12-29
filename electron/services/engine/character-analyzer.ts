/**
 * MHXY CBG Squad Analyzer — Single Character Deterministic Audit
 *
 * Performs a full dual-currency, subsystem-by-subsystem audit of a single
 * CharacterSnapshot:
 *  - Bracket & role panel benchmark check
 *  - Dual-slot gem audit (explicitly detecting asymmetric 8+9 slots & item-level caps)
 *  - 8-track cultivation audit
 *  - Fabao audit (missing core fabao, low level, suboptimal four-symbols)
 *  - 2026 systems audit (器灵 / 万象星盘星印 / 轮回令 / 潜能果 / 经脉晶石)
 *  - Equipment melting, stunts, 愤怒腰带 & combat pet hardware audit
 *  - Strictly ranked UpgradeRecommendation[] separating Zero-Gold Idle-Silver upgrades
 *    (P0_free_silver) from Gold ROI upgrades (P1/P2/P3)
 *  - Compact LLM-ready Markdown summary
 */

import type {
  BenchmarkStatCheck,
  CharacterPreCheckReport,
  CharacterRecord,
  CharacterSnapshot,
  EquipmentItem,
  EquipmentSlot,
  LevelBracket,
  PlayGoal,
  RecommendationPriority,
  RoleArchetype,
  ServerPrices,
  SixiangType,
  UpgradeRecommendation,
} from '../../../src/shared/types';
import {
  calculateCultivation,
  calculateGemUpgrade,
  getEquipmentGemCap,
  resolveGemRule,
} from './calculators';
import {
  formatCurrencyBrief,
  formatWan,
  getReferenceGoldPrice,
  makeCurrency,
  resolveBracket,
  round2,
} from './defaults';
import {
  auditPetDefects,
  classifyPetRole,
  computeCbgMountOrnamentCoverage,
  getEquippedItems,
  getEquippedStunts,
  isCombatReadyPet,
  memberHasAngryBelt,
  roleToZh,
} from './squad-audits';
import type { NormalizedEngineRules } from './types';

const SLOT_LABELS: Record<EquipmentSlot, string> = {
  weapon: '武器',
  helmet: '头盔',
  necklace: '项链',
  armor: '衣服',
  belt: '腰带',
  boots: '鞋子',
};

const SIXIANG_LABELS: Record<SixiangType, string> = {
  taiyang: '太阳',
  shaoyang: '少阳',
  taiyin: '太阴',
  shaoyin: '少阴',
  none: '未激活',
};

const PRIORITY_ORDER: Record<RecommendationPriority, number> = {
  P0_free_silver: 0,
  P1_high_roi: 1,
  P2_squad_gap: 2,
  P3_long_term: 3,
};

export function sortRecommendations(
  list: UpgradeRecommendation[],
): UpgradeRecommendation[] {
  return [...list].sort((a, b) => {
    const pDiff = PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority];
    if (pDiff !== 0) return pDiff;
    if (b.roiScore !== a.roiScore) return b.roiScore - a.roiScore;
    if (a.cost.equivalentGold !== b.cost.equivalentGold) {
      return a.cost.equivalentGold - b.cost.equivalentGold;
    }
    return a.id.localeCompare(b.id);
  });
}

function inferDefaultGemForSlot(slot: EquipmentSlot, role: RoleArchetype): string {
  switch (slot) {
    case 'weapon':
      if (role === 'seal') return '红纹石';
      if (role === 'support') return '昆仑玉';
      if (role === 'magic') return '舍利子';
      return '太阳石';
    case 'helmet':
      return role === 'physical' ? '太阳石' : '月亮石';
    case 'necklace':
      return role === 'magic' ? '舍利子' : '翡翠石';
    case 'armor':
      if (role === 'support') return '昆仑玉';
      return '月亮石';
    case 'belt':
      return role === 'magic' ? '光芒石' : '黑宝石';
    case 'boots':
      return role === 'magic' ? '神秘石' : '黑宝石';
  }
}

export interface EvaluateCharacterOptions {
  character?: CharacterRecord | null;
  snapshot: CharacterSnapshot;
  bracket?: LevelBracket;
  goal?: PlayGoal;
  prices: ServerPrices;
  rules: NormalizedEngineRules;
}

export function evaluateCharacter(opts: EvaluateCharacterOptions): CharacterPreCheckReport {
  const { character, snapshot, prices, rules } = opts;
  const bracket = opts.bracket ?? resolveBracket(snapshot.basic.level, snapshot.basic.bracket);
  const goal: PlayGoal = opts.goal ?? 'pve_hard';
  const sect = snapshot.basic.sect || '未知门派';
  const role: RoleArchetype =
    character?.roleOverride ??
    snapshot.basic.role ??
    rules.sects[sect]?.role ??
    'support';
  const charId = character?.id ?? snapshot.characterId;
  const charName = character?.alias?.trim() || snapshot.basic.name || charId;
  const silverPerGold = prices.silverPerGold || rules.silverPerGold;
  const bracketRule = rules.brackets[bracket] ?? rules.brackets[89];

  // -------------------------------------------------------------------------
  // 1. Panel Benchmark Comparison
  // -------------------------------------------------------------------------
  const benchmarkTargets = bracketRule.benchmarks[goal]?.[role] ?? bracketRule.benchmarks.pve_hard[role];
  const benchmarkComparison: BenchmarkStatCheck[] = benchmarkTargets.map((t) => {
    const rawVal = snapshot.panel[t.stat];
    const actual = typeof rawVal === 'number' && Number.isFinite(rawVal) ? rawVal : 0;
    const gap = round2(actual - t.min);
    const status: BenchmarkStatCheck['status'] =
      actual < t.min ? 'below' : actual >= t.good ? 'excellent' : 'pass';
    return {
      stat: String(t.stat),
      label: t.label,
      actual,
      targetMin: t.min,
      targetGood: t.good,
      gap,
      status,
    };
  });

  // Track silver-only candidate recommendations separately first so we can
  // allocate the character's idle silver cleanly in ROI order!
  interface SilverCandidate {
    rec: UpgradeRecommendation;
    silverCost: number;
  }
  const silverCandidates: SilverCandidate[] = [];
  const goldRecs: UpgradeRecommendation[] = [];

  // -------------------------------------------------------------------------
  // 2. Dual-Slot Equipment Gem Audit (strictly 1 worn piece per slot!)
  // -------------------------------------------------------------------------
  const equippedItems = getEquippedItems(snapshot);
  let totalEquippedGemLevels = 0;
  const asymmetricOpportunities: CharacterPreCheckReport['gemAudit']['asymmetricOpportunities'] = [];
  const lowLevelGearBottlenecks: Array<{ eq: EquipmentItem; itemCap: number }> = [];

  for (const eq of equippedItems) {
    const slot1 = eq.gems?.[0] ?? { slotIndex: 1 as const, gemType: null, level: 0 };
    const slot2 = eq.gems?.[1] ?? { slotIndex: 2 as const, gemType: null, level: 0 };
    totalEquippedGemLevels += (slot1.level || 0) + (slot2.level || 0);

    const itemCap = getEquipmentGemCap(eq, bracket, rules);
    const minSlotLevel = Math.min(slot1.level || 0, slot2.level || 0);

    // Detect under-level gear capping gems below bracket cap (e.g., 89 char wearing Lv70 gear maxed at 9段)
    if (itemCap < bracketRule.gemCap && minSlotLevel >= itemCap) {
      lowLevelGearBottlenecks.push({ eq, itemCap });
    }

    if (minSlotLevel < itemCap) {
      const recSlotIdx: 1 | 2 = (slot1.level || 0) <= (slot2.level || 0) ? 1 : 2;
      const targetSlot = recSlotIdx === 1 ? slot1 : slot2;
      const otherSlot = recSlotIdx === 1 ? slot2 : slot1;
      const gemType =
        targetSlot.gemType ||
        otherSlot.gemType ||
        inferDefaultGemForSlot(eq.slot, role);
      const nextLevel = (targetSlot.level || 0) + 1;
      const gemCalc = calculateGemUpgrade(
        { gemType, currentLevel: targetSlot.level || 0, targetLevel: nextLevel },
        prices,
        rules,
        bracket,
      );

      const isAsymmetric = (slot1.level || 0) !== (slot2.level || 0);
      asymmetricOpportunities.push({
        slot: eq.slot,
        slot1,
        slot2,
        recommendedSlotIndex: recSlotIdx,
        nextLevel,
        cost: gemCalc.cost,
        statGainText: `+${gemCalc.statGain}${gemCalc.statName}`,
      });

      const gemRule = resolveGemRule(gemType, rules);
      const roleWeight = gemRule.roleWeights[role] ?? 1.0;
      const asymBonus = isAsymmetric ? 14 : 0;
      const rawRoi =
        gemCalc.goldPerStatPoint > 0
          ? Math.min(98, round2((1200 * roleWeight) / Math.sqrt(gemCalc.goldPerStatPoint) + asymBonus))
          : 90;

      const slotLabel = SLOT_LABELS[eq.slot];
      const asymText = isAsymmetric
        ? `不对称双孔(${slot1.level}+${slot2.level})优先补低段位孔${recSlotIdx}，成本仅为高段位孔的50%`
        : `双孔(${slot1.level}+${slot2.level})未达该装备上限(${itemCap}段)`;

      silverCandidates.push({
        silverCost: gemCalc.cost.silver,
        rec: {
          id: `gem:${charId}:${eq.slot}:s${recSlotIdx}:${targetSlot.level}->${nextLevel}`,
          characterId: charId,
          characterName: charName,
          category: 'gem',
          title: `${slotLabel}孔${recSlotIdx} ${gemType} ${targetSlot.level}→${nextLevel}级`,
          actionDetail: `将${slotLabel}「${eq.name}」第${recSlotIdx}孔${gemType}从${targetSlot.level}级升至${nextLevel}级（${asymText}）。`,
          priority: 'P0_free_silver',
          cost: gemCalc.cost,
          expectedGainText: `+${gemCalc.statGain} ${gemCalc.statName}`,
          statGains: { [gemCalc.statName]: gemCalc.statGain },
          roiScore: rawRoi,
          usesIdleSilverOnly: true,
          rationale: isAsymmetric
            ? `${slotLabel}存在${slot1.level}+${slot2.level}不对称双孔，按2^(n-1)指数树，先补低孔收益相同但银币仅一半且消耗0金币！`
            : `${slotLabel}宝石未满段（上限${itemCap}段），纯银币提升稳定面板属性。`,
          mathProof: gemCalc.formulaProof,
        },
      });
    }
  }

  // Sort asymmetric opportunities cheapest first
  asymmetricOpportunities.sort((a, b) => a.cost.silver - b.cost.silver);

  // -------------------------------------------------------------------------
  // 3. 8-Track Cultivation Audit
  // -------------------------------------------------------------------------
  const cultCap = Math.min(
    bracketRule.cultivationCap,
    snapshot.cultivation.maxCap > 0 ? snapshot.cultivation.maxCap : bracketRule.cultivationCap,
  );
  const cultTracks: Array<{
    key: string;
    label: string;
    current: number;
    roleWeight: number;
  }> = [
    {
      key: 'character.attack',
      label: '人物攻法修炼',
      current: snapshot.cultivation.character.attack,
      roleWeight: role === 'support' ? 0.85 : 1.5,
    },
    {
      key: 'character.physDef',
      label: '人物物防修炼',
      current: snapshot.cultivation.character.physDef,
      roleWeight: 1.25,
    },
    {
      key: 'character.magicDef',
      label: '人物法防修炼',
      current: snapshot.cultivation.character.magicDef,
      roleWeight: 1.2,
    },
    {
      key: 'character.antiSeal',
      label: '人物抗封修炼',
      current: snapshot.cultivation.character.antiSeal,
      roleWeight: role === 'seal' || role === 'support' ? 1.25 : 1.0,
    },
    {
      key: 'pet.attack',
      label: '宠物攻法修炼',
      current: snapshot.cultivation.pet.attack,
      roleWeight: 1.35,
    },
    {
      key: 'pet.physDef',
      label: '宠物物防修炼',
      current: snapshot.cultivation.pet.physDef,
      roleWeight: 1.15,
    },
    {
      key: 'pet.magicDef',
      label: '宠物法防修炼',
      current: snapshot.cultivation.pet.magicDef,
      roleWeight: 1.1,
    },
    {
      key: 'pet.antiSeal',
      label: '宠物抗封修炼',
      current: snapshot.cultivation.pet.antiSeal,
      roleWeight: 0.9,
    },
  ];

  const cultivationGaps: CharacterPreCheckReport['cultivationAudit']['gaps'] = [];
  for (const track of cultTracks) {
    if (track.current < cultCap) {
      const calcFull = calculateCultivation(
        {
          trackName: track.label,
          currentLevel: track.current,
          targetLevel: cultCap,
          bracket,
        },
        prices,
        rules,
      );
      cultivationGaps.push({
        key: track.key,
        label: track.label,
        current: track.current,
        cap: cultCap,
        cost: calcFull.cost,
      });

      const levelsGap = cultCap - track.current;
      // Also compute affordable next-step or full-cap recommendation
      const silverPerLevel = calcFull.cost.silver / Math.max(1, levelsGap);
      const roi = Math.min(
        96,
        round2((85 * track.roleWeight) / Math.pow(Math.max(1, silverPerLevel / 5_000_000), 0.35)),
      );

      silverCandidates.push({
        silverCost: calcFull.cost.silver,
        rec: {
          id: `cult:${charId}:${track.key}:${track.current}->${cultCap}`,
          characterId: charId,
          characterName: charName,
          category: 'cultivation',
          title: `${track.label} ${track.current}→${cultCap}级`,
          actionDetail: `使用银币/九转金丹将${track.label}从${track.current}级补满至${bracket}级上限${cultCap}级（每级+2%全局倍率收益）。`,
          priority: 'P0_free_silver',
          cost: calcFull.cost,
          expectedGainText: `+${levelsGap}级修炼（约+${levelsGap * 2}%伤害/减伤/命中倍率）`,
          roiScore: roi,
          usesIdleSilverOnly: true,
          rationale: `修炼是全局百分比乘区，对难度PVE与PVP均为最高保底硬件，且纯银币0金币即可提升。`,
          mathProof: calcFull.formulaProof,
        },
      });
    }
  }

  // -------------------------------------------------------------------------
  // 4. Fabao Audit
  // -------------------------------------------------------------------------
  const fabaoByName = new Map(snapshot.fabao.map((f) => [f.name, f]));
  const missingCoreFabao: string[] = [];
  const lowLevelFabao: Array<{ name: string; level: number; target: number }> = [];
  const suboptimalSixiang: Array<{ name: string; current: SixiangType; recommended: SixiangType }> = [];

  for (const fbRule of Object.values(rules.fabao)) {
    const isCore = fbRule.coreRoles.includes(role);
    const owned = fabaoByName.get(fbRule.name);
    if (!owned) {
      if (isCore) {
        missingCoreFabao.push(fbRule.name);
        const estSilver = 8_000_000;
        silverCandidates.push({
          silverCost: estSilver,
          rec: {
            id: `fabao:missing:${charId}:${fbRule.name}`,
            characterId: charId,
            characterName: charName,
            category: 'fabao',
            title: `补齐核心法宝「${fbRule.name}」并升至10级`,
            actionDetail: `合成${roleToZh(role)}核心法宝「${fbRule.name}」并升满10级解锁四象。`,
            priority: 'P0_free_silver',
            cost: makeCurrency(estSilver, 0, silverPerGold),
            expectedGainText: `解锁${fbRule.name}满级面板/触发特效`,
            roiScore: 84,
            usesIdleSilverOnly: true,
            rationale: `${fbRule.name}为${roleToZh(role)}核心必带法宝，纯银币+法宝碎片即可成型。`,
            mathProof: `0→10级预估消耗约800万银币（含法宝碎片/进阶），折合${formatWan(estSilver / silverPerGold, '金')}。`,
          },
        });
      }
      continue;
    }

    const targetLevel = Math.min(owned.maxLevel || 10, fbRule.maxLevel);
    if (owned.level < targetLevel) {
      lowLevelFabao.push({ name: owned.name, level: owned.level, target: targetLevel });
      if (isCore || owned.equipped) {
        const lvlDiff = targetLevel - owned.level;
        const estSilver = lvlDiff * 1_200_000;
        silverCandidates.push({
          silverCost: estSilver,
          rec: {
            id: `fabao:lvl:${charId}:${owned.name}:${owned.level}->${targetLevel}`,
            characterId: charId,
            characterName: charName,
            category: 'fabao',
            title: `法宝「${owned.name}」${owned.level}→${targetLevel}级`,
            actionDetail: `使用银币与法宝精华将「${owned.name}」升至${targetLevel}级以解锁完整两仪/四象。`,
            priority: 'P0_free_silver',
            cost: makeCurrency(estSilver, 0, silverPerGold),
            expectedGainText: `法宝满级+${lvlDiff}级基础属性并激活四象`,
            roiScore: isCore ? 82 : 65,
            usesIdleSilverOnly: true,
            rationale: `低级法宝升级仅需银币与日常碎片，性价比极高。`,
            mathProof: `差${lvlDiff}级 × 约120万银币/级 = ${formatWan(estSilver, '银币')} (0金币)。`,
          },
        });
      }
    }

    const recSixiang = fbRule.recommendedSixiang[role];
    if (isCore && recSixiang && owned.level >= targetLevel && owned.sixiang !== recSixiang) {
      suboptimalSixiang.push({
        name: owned.name,
        current: owned.sixiang,
        recommended: recSixiang,
      });
    }
  }

  // Also check any equipped/non-rule fabao that is below maxLevel
  for (const owned of snapshot.fabao) {
    if (rules.fabao[owned.name]) continue;
    if (owned.level < owned.maxLevel) {
      lowLevelFabao.push({ name: owned.name, level: owned.level, target: owned.maxLevel });
    }
  }

  // -------------------------------------------------------------------------
  // 5. Potentials & Meridians Audit
  // -------------------------------------------------------------------------
  const potCap = Math.max(snapshot.potentials.maxCap || 0, bracketRule.potentialFruitsCap);
  const missingFruits = Math.max(0, potCap - snapshot.potentials.totalFruits);
  let potentialsNote: string;
  if (missingFruits > 0) {
    potentialsNote = `潜能果 ${snapshot.potentials.totalFruits}/${potCap}（缺${missingFruits}颗，优先用经验+银币兑换补满）`;
    const estSilver = missingFruits * 500_000;
    silverCandidates.push({
      silverCost: estSilver,
      rec: {
        id: `potentials:${charId}:${snapshot.potentials.totalFruits}->${potCap}`,
        characterId: charId,
        characterName: charName,
        category: 'potentials',
        title: `补满潜能果 ${snapshot.potentials.totalFruits}→${potCap}颗`,
        actionDetail: `利用角色储备经验兑换剩余${missingFruits}颗潜能果，并摆放对应天象/四时阵型。`,
        priority: 'P0_free_silver',
        cost: makeCurrency(estSilver, 0, silverPerGold),
        expectedGainText: `+${missingFruits}点属性点及天象/四时额外加成`,
        roiScore: 86,
        usesIdleSilverOnly: true,
        rationale: `潜能果不花金币，直接提供永久属性点与天象套装加成。`,
        mathProof: `缺${missingFruits}颗潜能果，每颗直接+1主属性及天象联动收益，纯经验/银币获取。`,
      },
    });
  } else {
    potentialsNote =
      snapshot.potentials.patterns.length > 0
        ? `潜能果已满 ${snapshot.potentials.totalFruits}/${potCap}（阵型：${snapshot.potentials.patterns.join('、')}）`
        : `潜能果已满 ${snapshot.potentials.totalFruits}/${potCap}（CBG未导阵型，建议核查天象/四时摆放）`;
  }

  const crystals = snapshot.meridians.embeddedCrystals ?? [];
  const whiteCrystals = crystals.filter((c) => c.quality === '白' || c.stat.includes('·白'));
  const meridiansNote =
    `经脉已开 ${snapshot.meridians.unlockedNodes}/${snapshot.meridians.totalNodes} 节点` +
    (crystals.length > 0
      ? `，镶嵌${crystals.length}颗晶石${whiteCrystals.length > 0 ? `（含${whiteCrystals.length}颗低效白色晶石：${whiteCrystals.map((c) => c.node).join('、')}）` : '（品质良好）'}`
      : '（未检出镶嵌晶石信息）');

  if (whiteCrystals.length > 0) {
    const unitGold = getReferenceGoldPrice(prices, 'meridian_crystal_green', 18_000);
    const totalGold = whiteCrystals.length * unitGold;
    goldRecs.push({
      id: `meridian:white:${charId}`,
      characterId: charId,
      characterName: charName,
      category: 'meridians',
      title: `替换${whiteCrystals.length}颗白色经脉晶石（${whiteCrystals.map((c) => c.node).join('/')}）`,
      actionDetail: `将经脉节点「${whiteCrystals.map((c) => c.node).join('、')}」上的白色星辰晶石替换为≥50%效果的绿色/蓝色晶石。`,
      priority: 'P1_high_roi',
      cost: makeCurrency(0, totalGold, silverPerGold),
      expectedGainText: `关键经脉节点效果从~29%提升至50%+`,
      roiScore: 83,
      usesIdleSilverOnly: false,
      rationale: `白色晶石仅发挥约25~30%节点效果，花极少金币换高数值绿/蓝晶石即可直接放大核心经脉收益。`,
      mathProof: `${whiteCrystals.length}颗 × ${formatWan(unitGold, '金')}/颗 = ${formatWan(totalGold, '金币')}。`,
    });
  }

  // -------------------------------------------------------------------------
  // 6. 2026 Systems Audit: 器灵 (Qiling), 万象星盘 (StarChart), 轮回令 (Lunhui)
  // -------------------------------------------------------------------------
  const equippedQiling = snapshot.qiling.pieces.filter((p) => p.equipped !== false);
  const qilingSets = new Map<string, number>();
  for (const qp of equippedQiling) {
    if (qp.setName) {
      const base = qp.setName.split('·')[0];
      qilingSets.set(base, (qilingSets.get(base) ?? 0) + 1);
    }
  }
  const activePieceCount = snapshot.qiling.activePieceCount || 0;
  const mismatchedQiling = equippedQiling.filter((qp) => {
    const sn = qp.setName ?? '';
    if ((role === 'seal' || role === 'support') && (sn.includes('风起雷涌') || sn.includes('石破天惊') || sn.includes('急火攻心'))) {
      return true;
    }
    if (role === 'physical' && (sn.includes('急火攻心') || sn.includes('烽火连天') || sn.includes('妙手回春'))) {
      return true;
    }
    if (role === 'magic' && (sn.includes('风起雷涌') || sn.includes('石破天惊') || sn.includes('妙手回春'))) {
      return true;
    }
    return false;
  });

  const qilingNote =
    activePieceCount >= 6
      ? `已成6件套器灵「${snapshot.qiling.activeSetName}」`
      : activePieceCount >= 4
        ? `当前4件套器灵「${snapshot.qiling.activeSetName}」（后期可冲6件套）`
        : `当前仅${activePieceCount}件套器灵「${snapshot.qiling.activeSetName ?? '无套装'}」（散拼套装：${Array.from(qilingSets.entries()).map(([k, v]) => `${k}×${v}`).join(' / ') || '无'}）` +
          (mismatchedQiling.length > 0 ? `；存在门派错配器灵：${mismatchedQiling.map((m) => m.setName).join('、')}` : '');

  if (activePieceCount < 4) {
    const qilingKey = role === 'seal' || role === 'support' ? 'qiling_4piece_def' : 'qiling_4piece_off';
    const estGold = getReferenceGoldPrice(prices, qilingKey, role === 'seal' || role === 'support' ? 900_000 : 1_200_000);
    const recSetLabel =
      role === 'seal' || role === 'support'
        ? '水火不侵/刀枪不入/百折不摧 4件套'
        : role === 'physical'
          ? '风起雷涌/石破天惊 4件套'
          : '急火攻心/烽火连天 4件套';
    goldRecs.push({
      id: `qiling:4pc:${charId}`,
      characterId: charId,
      characterName: charName,
      category: 'qiling',
      title: `器灵从${activePieceCount}件套升级至4件套（${recSetLabel}）`,
      actionDetail:
        `当前仅激活${activePieceCount}件套${snapshot.qiling.activeSetName ? `(${snapshot.qiling.activeSetName})` : ''}` +
        `${mismatchedQiling.length > 0 ? `且存在无效错配件(${mismatchedQiling.map((m) => m.setName).join('、')})` : ''}，中期建议收齐${recSetLabel}。`,
      priority: 'P3_long_term',
      cost: makeCurrency(0, estGold, silverPerGold),
      expectedGainText: `4件套器灵激活高额核心面板/生存套装特效`,
      roiScore: 54,
      usesIdleSilverOnly: false,
      rationale: `2件套到4件套是中期硬件质变点；但在银币项、内丹纹饰与核心特技补齐前不建议过早重金投入。`,
      mathProof: `参考区服4件套成套价约 ${formatWan(estGold, '金币')}。`,
    });
  }

  // Star Chart & Xingyin (4 slots)
  const equippedXingyins = (snapshot.starChart.xingyins ?? []).filter((x) => x.equipped !== false);
  const missingXingyinSlots = Math.max(0, 4 - equippedXingyins.length);
  const xingyinsWithEffect = equippedXingyins.filter((x) => Boolean(x.specialEffect?.trim()));
  const starChartNote =
    `星盘技能「${snapshot.starChart.activeSkillName ?? '未激活'}」，已装 ${equippedXingyins.length}/4 件星印` +
    (equippedXingyins.length > 0
      ? `（带特效${xingyinsWithEffect.length}件${xingyinsWithEffect.length === 0 ? '，无先发/示弱/平衡等星印特效' : ''}）`
      : '（全空，亟需补齐）');

  if (missingXingyinSlots > 0) {
    const unitGold = getReferenceGoldPrice(prices, 'xingyin_slot', 120_000);
    const totalGold = missingXingyinSlots * unitGold;
    goldRecs.push({
      id: `xingyin:empty:${charId}`,
      characterId: charId,
      characterName: charName,
      category: 'xingyin',
      title: `补齐${missingXingyinSlots}个空缺星印槽位`,
      actionDetail: `当前仅佩戴${equippedXingyins.length}/4件星印，购买${missingXingyinSlots}件双有效属性星印以补齐属性并激活星盘。`,
      priority: 'P1_high_roi',
      cost: makeCurrency(0, totalGold, silverPerGold),
      expectedGainText: `直接补齐${missingXingyinSlots}件星印主+副属性与星盘联动`,
      roiScore: 78,
      usesIdleSilverOnly: false,
      rationale: `空槽星印性价比极高，入门双绿/珍品星印即可提供显著面板与星盘技能。`,
      mathProof: `${missingXingyinSlots}槽 × ${formatWan(unitGold, '金')}/件 = ${formatWan(totalGold, '金币')}。`,
    });
  } else if (xingyinsWithEffect.length === 0 && (goal === 'pvp_arena' || goal === 'pvp_top' || goal === 'pve_hard')) {
    const effectGold = getReferenceGoldPrice(prices, 'xingyin_effect', 260_000);
    const recEff = role === 'seal' ? '先发/示弱/平衡' : role === 'support' ? '平衡/扶弱/示弱' : '凌强/后发/九宫';
    goldRecs.push({
      id: `xingyin:effect:${charId}`,
      characterId: charId,
      characterName: charName,
      category: 'xingyin',
      title: `置换1件带核心特效（${recEff}）星印`,
      actionDetail: `当前4件星印均无特效，可择优更换1件带「${recEff}」特效的实用星印。`,
      priority: 'P3_long_term',
      cost: makeCurrency(0, effectGold, silverPerGold),
      expectedGainText: `激活实战增益星印特效（${recEff}）`,
      roiScore: 58,
      usesIdleSilverOnly: false,
      rationale: `4件满槽后，补充1件低价有效特效星印能进一步放大${roleToZh(role)}实战表现。`,
      mathProof: `参考带特效实用星印置换差价约 ${formatWan(effectGold, '金币')}。`,
    });
  }

  // Lunhui Ling (6 slots, 2026 system)
  const equippedLunhui = (snapshot.lunhui ?? []).filter((l) => l.equipped !== false);
  const missingLunhuiSlots = Math.max(0, 6 - equippedLunhui.length);
  const lunhuiSets = new Map<string, number>();
  for (const lh of equippedLunhui) {
    for (const af of lh.affixes ?? []) {
      if (af.startsWith('套装:')) {
        const setName = af.replace('套装:', '').trim();
        lunhuiSets.set(setName, (lunhuiSets.get(setName) ?? 0) + 1);
      }
    }
  }
  const lunhuiSetDesc =
    lunhuiSets.size > 0
      ? Array.from(lunhuiSets.entries())
          .map(([k, v]) => `${k}×${v}`)
          .join('/')
      : '无套装标签';
  const lunhuiNote = `轮回令已装 ${equippedLunhui.length}/6 槽（${lunhuiSetDesc}）`;

  if (missingLunhuiSlots > 0) {
    const unitGold = getReferenceGoldPrice(prices, 'lunhui_slot', 90_000);
    const totalGold = missingLunhuiSlots * unitGold;
    goldRecs.push({
      id: `lunhui:empty:${charId}`,
      characterId: charId,
      characterName: charName,
      category: 'lunhui',
      title: `补齐${missingLunhuiSlots}个空缺轮回令槽位`,
      actionDetail: `购买${missingLunhuiSlots}件适配${roleToZh(role)}器灵比例增幅的轮回令填满6槽。`,
      priority: 'P1_high_roi',
      cost: makeCurrency(0, totalGold, silverPerGold),
      expectedGainText: `放大对应部位器灵属性40%~80%并激活轮回令特效`,
      roiScore: 76,
      usesIdleSilverOnly: false,
      rationale: `空槽轮回令损失大量器灵百分比加成与特效，低价过渡珍品性价比突出。`,
      mathProof: `${missingLunhuiSlots}槽 × ${formatWan(unitGold, '金')}/件 = ${formatWan(totalGold, '金币')}。`,
    });
  }

  // -------------------------------------------------------------------------
  // 7. Equipment Melting, Stunts & Under-Level Gear Bottlenecks
  // -------------------------------------------------------------------------
  const negativeMeltItems: string[] = [];
  const unmeltedItems: string[] = [];
  for (const eq of equippedItems) {
    const melts = eq.meltStats ?? {};
    const entries = Object.entries(melts);
    if (entries.length === 0) {
      unmeltedItems.push(`${SLOT_LABELS[eq.slot]}(${eq.name})`);
    } else {
      const negs = entries.filter(([, v]) => v < 0);
      if (negs.length > 0) {
        negativeMeltItems.push(
          `${SLOT_LABELS[eq.slot]}(${negs.map(([k, v]) => `${k}${v}`).join('/')})`,
        );
      }
    }
  }
  if (negativeMeltItems.length > 0 || unmeltedItems.length >= 2) {
    const fixCount = negativeMeltItems.length + Math.min(2, unmeltedItems.length);
    const unitGold = getReferenceGoldPrice(prices, 'equip_melt_fix', 15_000);
    const totalGold = fixCount * unitGold;
    goldRecs.push({
      id: `equip:melt:${charId}`,
      characterId: charId,
      characterName: charName,
      category: 'equipment',
      title: `修正装备负熔炼与空熔炼（${fixCount}件）`,
      actionDetail:
        `${negativeMeltItems.length > 0 ? `修正负熔炼：${negativeMeltItems.join('、')}；` : ''}` +
        `${unmeltedItems.length > 0 ? `补基础正熔炼：${unmeltedItems.slice(0, 3).join('、')}` : ''}`,
      priority: 'P1_high_roi',
      cost: makeCurrency(0, totalGold, silverPerGold),
      expectedGainText: `每件可稳定补回10~35点面板主/双加属性`,
      roiScore: 79,
      usesIdleSilverOnly: false,
      rationale: `装备基础熔炼与清理负熔炼成本极低，是金币最省钱的面板补强手段之一。`,
      mathProof: `${fixCount}件 × 约${formatWan(unitGold, '金')}/件 = ${formatWan(totalGold, '金币')}。`,
    });
  }

  // Single-character core stunt & 愤怒 belt check
  const equippedStunts = getEquippedStunts(snapshot);
  const hasAngryBelt = memberHasAngryBelt(snapshot);
  const hasBigStunt = equippedStunts.some((s) =>
    ['罗汉金钟', '晶清诀', '玉清诀', '慈航普度'].some((b) => s.includes(b)),
  );

  if ((role === 'seal' || role === 'support') && !hasAngryBelt) {
    const beltKey = bracket === 69 ? 'angry_belt_69' : bracket === 89 ? 'angry_belt_89' : 'angry_belt_115';
    const beltGold = getReferenceGoldPrice(prices, beltKey, bracket === 69 ? 220_000 : bracket === 89 ? 450_000 : 900_000);
    goldRecs.push({
      id: `stunt:angry-belt:${charId}`,
      characterId: charId,
      characterName: charName,
      category: 'stunt',
      title: `补齐「愤怒腰带」${hasBigStunt ? '(已带大特技急需!)' : ''}`,
      actionDetail: `${roleToZh(role)}必须佩戴愤怒腰带以将大特技怒气消耗降至80%（150→120怒）。`,
      priority: 'P2_squad_gap',
      cost: makeCurrency(0, beltGold, silverPerGold),
      expectedGainText: `所有特技怒气消耗-20%，大特技实战可稳定释放`,
      roiScore: hasBigStunt ? 92 : 84,
      usesIdleSilverOnly: false,
      rationale: `没有愤怒腰带的封系/辅助几乎无法在高压战局中放出罗汉/晶清。`,
      mathProof: `参考${bracket}级段位愤怒腰带价约 ${formatWan(beltGold, '金币')}。`,
    });
  }

  if (role === 'seal' || role === 'support') {
    const hasLuohan = equippedStunts.some((s) => s.includes('罗汉'));
    const hasCleanse = equippedStunts.some((s) => s.includes('晶清') || s.includes('玉清') || s.includes('冰清') || s.includes('水清'));
    const hasSmallUtility = equippedStunts.some((s) =>
      ['笑里藏刀', '放下屠刀', '凝滞术', '流云诀', '野兽之力', '散失咒'].some((k) => s.includes(k)),
    );
    if (!hasLuohan && !hasCleanse) {
      const luohanGold = getReferenceGoldPrice(prices, 'stunt_luohan', 800_000);
      goldRecs.push({
        id: `stunt:core-big:${charId}`,
        characterId: charId,
        characterName: charName,
        category: 'stunt',
        title: `补充核心大特技（罗汉金钟 或 晶清/玉清诀）`,
        actionDetail: `当前${roleToZh(role)}未佩戴任何核心群体大特技，建议在项链/头盔/鞋子位补齐罗汉或玉清/晶清。`,
        priority: 'P2_squad_gap',
        cost: makeCurrency(0, luohanGold, silverPerGold),
        expectedGainText: `难度PVE/PVP核心减伤或群解封能力`,
        roiScore: 81,
        usesIdleSilverOnly: false,
        rationale: `封系/辅助至少需承担1个核心大特技以分摊队伍怒气与战术职责。`,
        mathProof: `参考罗汉/晶清装备约 ${formatWan(luohanGold, '金币')}（预算紧张可优先选择玉清诀降本）。`,
      });
    } else if (!hasSmallUtility && equippedStunts.length < 2) {
      const smallName = role === 'seal' ? '笑里藏刀/凝滞术/冰清诀' : '放下屠刀/野兽之力/冰清诀';
      const smallGold = getReferenceGoldPrice(prices, 'stunt_xiaoli', 160_000);
      goldRecs.push({
        id: `stunt:small-util:${charId}`,
        characterId: charId,
        characterName: charName,
        category: 'stunt',
        title: `补充低怒实用小特技（${smallName}）`,
        actionDetail: `当前仅带${equippedStunts.length}个特技（${equippedStunts.join('、') || '无'}），在空白项链/鞋子位补充低怒小特技「${smallName}」。`,
        priority: 'P2_squad_gap',
        cost: makeCurrency(0, smallGold, silverPerGold),
        expectedGainText: `提升控怒/控速/解封灵活度，充分利用愤怒腰带`,
        roiScore: 77,
        usesIdleSilverOnly: false,
        rationale: `已有愤怒腰带但仅携带1个大特技时，空槽补1个低价小特技投入产出比极高。`,
        mathProof: `参考实用小特技装约 ${formatWan(smallGold, '金币')}（愤怒腰带下仅需32~40怒）。`,
      });
    }
  } else if (role === 'physical') {
    const hasPoxue = equippedStunts.some((s) => s.includes('破血') || s.includes('弱点'));
    if (!hasPoxue) {
      const poxueGold = getReferenceGoldPrice(prices, 'stunt_poxue', 320_000);
      goldRecs.push({
        id: `stunt:poxue:${charId}`,
        characterId: charId,
        characterName: charName,
        category: 'stunt',
        title: `补齐物理核心特技（破血狂攻 / 弱点击破）`,
        actionDetail: `物理门派在头盔/项链/鞋子位补充破血狂攻或弱点击破，提升残血爆发与防点杀/休息回合衔接。`,
        priority: 'P2_squad_gap',
        cost: makeCurrency(0, poxueGold, silverPerGold),
        expectedGainText: `关键回合稳定双连斩/破防爆发`,
        roiScore: 80,
        usesIdleSilverOnly: false,
        rationale: `破血/弱点是物理门派打难度地煞与PK的刚需特技。`,
        mathProof: `参考破血/弱点装约 ${formatWan(poxueGold, '金币')}。`,
      });
    }
  }

  // Under-level gear blocking gem progression (e.g., 89 char wearing Lv70 belt stuck at 9段黑宝石)
  for (const bn of lowLevelGearBottlenecks) {
    const upgradeCostGold = bn.eq.hasAngry
      ? getReferenceGoldPrice(prices, bracket === 89 ? 'angry_belt_89' : 'angry_belt_115', 600_000)
      : bn.eq.stunts.length > 0
        ? 550_000
        : 220_000;
    const extraGemLevels = (bracketRule.gemCap - bn.itemCap) * 2;
    goldRecs.push({
      id: `equip:cap-bottleneck:${charId}:${bn.eq.slot}`,
      characterId: charId,
      characterName: charName,
      category: 'equipment',
      title: `${SLOT_LABELS[bn.eq.slot]}受限于${bn.eq.level}级装备卡${bn.itemCap}段宝石`,
      actionDetail: `当前${SLOT_LABELS[bn.eq.slot]}「${bn.eq.name}」为${bn.eq.level}级装，宝石已锁死${bn.itemCap}段；若需突破面板上限，中后期需换${bracketRule.maxEquipLevel}级装备（解锁+${extraGemLevels}段双孔空间）。`,
      priority: 'P3_long_term',
      cost: makeCurrency(0, upgradeCostGold, silverPerGold),
      expectedGainText: `解锁双孔至${bracketRule.gemCap}段上限（+${extraGemLevels}段宝石空间）及更高白字`,
      roiScore: 52,
      usesIdleSilverOnly: false,
      rationale: `${bn.eq.level}级装备在${bracket}级段位存在宝石段数天花板，但更换特技/愤怒高段装成本高，属于中后期升级项。`,
      mathProof: `当前上限${bn.itemCap}段 vs ${bracket}级常规上限${bracketRule.gemCap}段（差${extraGemLevels}孔段）；换装参考约${formatWan(upgradeCostGold, '金币')}。`,
    });
  }

  // -------------------------------------------------------------------------
  // 8. Single-Character Pet Hardware & Role Audit
  // -------------------------------------------------------------------------
  const combatPets = snapshot.pets.filter((p) => isCombatReadyPet(p, bracket));
  const petRoles = new Set(combatPets.map((p) => classifyPetRole(p, snapshot.panel.speed, bracket)));

  if ((role === 'seal' || role === 'support') && !petRoles.has('speed_support')) {
    const petGold = getReferenceGoldPrice(prices, 'pet_speed_support', 220_000);
    const minSafePetSpeed = Math.ceil(snapshot.panel.speed * (1 + rules.safeSpeedGapPercent / 100));
    goldRecs.push({
      id: `pet:missing-speed-support:${charId}`,
      characterId: charId,
      characterName: charName,
      category: 'pet',
      title: `补齐专属配速血宠（目标速度≥${minSafePetSpeed}）`,
      actionDetail: `${charName}(${roleToZh(role)}, ${snapshot.panel.speed}速)目前无成型配速宠，需配置1只速度≥${minSafePetSpeed}（高于人物10%防乱敏）的高隐/高神血宠用于解封顶血。`,
      priority: 'P2_squad_gap',
      cost: makeCurrency(0, petGold, silverPerGold),
      expectedGainText: `关键解封/卡药保命能力，避免被封罚站`,
      roiScore: 86,
      usesIdleSilverOnly: false,
      rationale: `高速封系/辅助没有配速宠在难度地煞和PK中容错率极低。`,
      mathProof: `人物速度 ${snapshot.panel.speed} × 1.10 = ${minSafePetSpeed} 安全配速线；成品配速血宠参考价 ${formatWan(petGold, '金币')}。`,
    });
  }

  const mountOrnamentCoverage = computeCbgMountOrnamentCoverage(snapshot, combatPets);

  for (const incMount of mountOrnamentCoverage.incompleteMounts) {
    const unitGold = Math.round(getReferenceGoldPrice(prices, 'pet_ornament_set', 18_000) / 3);
    const totalGold = incMount.missing * unitGold;
    goldRecs.push({
      id: `mount:ornament:${charId}:${incMount.name}`,
      characterId: charId,
      characterName: charName,
      category: 'pet',
      title: `坐骑「${incMount.name}」补齐${incMount.missing}件宠物纹饰（当前${incMount.current}/3）`,
      actionDetail: `坐骑「${incMount.name}」${incMount.skill ? `(${incMount.skill})` : ''}仅镶嵌${incMount.current}/3件纹饰，补齐剩余${incMount.missing}件即可激活完整统御纹饰套装效果。`,
      priority: 'P1_high_roi',
      cost: makeCurrency(0, totalGold, silverPerGold),
      expectedGainText: `补齐坐骑3件纹饰激活完整统御特效（可同时统御2只召唤灵）`,
      roiScore: 85,
      usesIdleSilverOnly: false,
      rationale: `坐骑已有${incMount.current}件纹饰，花极少金币补齐剩余${incMount.missing}件即可直接激活整套统御特效。`,
      mathProof: `缺${incMount.missing}件实用纹饰 × 约${formatWan(unitGold, '金')}/件 = ${formatWan(totalGold, '金币')}。`,
    });
  }

  for (const pet of combatPets) {
    const defect = auditPetDefects(pet, charId, charName, snapshot.panel.speed, bracket, {
      cbgUnboundMountCovered: mountOrnamentCoverage.coveredPetIds.has(pet.id),
    });
    if (defect.missingEquipSlots > 0) {
      const unitGold = getReferenceGoldPrice(prices, 'pet_equip_piece', 25_000);
      const totalGold = defect.missingEquipSlots * unitGold;
      goldRecs.push({
        id: `pet:equip:${charId}:${pet.id}`,
        characterId: charId,
        characterName: charName,
        category: 'pet',
        title: `召唤灵「${pet.name}」补齐${defect.missingEquipSlots}件空缺宠装`,
        actionDetail: `为参战宠「${pet.name}」补齐剩余${defect.missingEquipSlots}个宠物装备空槽（护腕/项圈/铠甲）。`,
        priority: 'P1_high_roi',
        cost: makeCurrency(0, totalGold, silverPerGold),
        expectedGainText: `补齐基础宠装面板与套装技能`,
        roiScore: 88,
        usesIdleSilverOnly: false,
        rationale: `宠装空槽是召唤灵最便宜的纯属性损失，极低金币即可立刻生效。`,
        mathProof: `${defect.missingEquipSlots}件 × ${formatWan(unitGold, '金')} = ${formatWan(totalGold, '金币')}。`,
      });
    }

    if (defect.missingOrnaments > 0) {
      const ornGold = getReferenceGoldPrice(prices, 'pet_ornament_set', 18_000);
      goldRecs.push({
        id: `pet:ornament:${charId}:${pet.id}`,
        characterId: charId,
        characterName: charName,
        category: 'pet',
        title: `召唤灵「${pet.name}」补齐${defect.missingOrnaments}件宠物纹饰`,
        actionDetail: `为「${pet.name}」搭配3件1~2级纹饰激活共患/不屈/硬化等统御套装效果。`,
        priority: 'P1_high_roi',
        cost: makeCurrency(0, ornGold, silverPerGold),
        expectedGainText: `激活统御纹饰套装特效与基础属性`,
        roiScore: 85,
        usesIdleSilverOnly: false,
        rationale: `1~2级纹饰几乎是全游戏性价比最高的宠物防御/功能提升（几万金币甚至背包自有库存即可完成）。`,
        mathProof: `3件1~2级实用纹饰约 ${formatWan(ornGold, '金币')}。`,
      });
    }

    if (defect.lowLevelLowNeidans.length > 0 || defect.missingLowNeidanSlots > 0) {
      const unitGold = getReferenceGoldPrice(prices, 'neidan_low_to_5', 16_000);
      const count = defect.lowLevelLowNeidans.length + defect.missingLowNeidanSlots;
      const totalGold = count * unitGold;
      goldRecs.push({
        id: `pet:low-neidan:${charId}:${pet.id}`,
        characterId: charId,
        characterName: charName,
        category: 'pet',
        title: `召唤灵「${pet.name}」低级内丹补满5层（${count}项）`,
        actionDetail:
          `补齐/升满「${pet.name}」的低级内丹至5层` +
          `${defect.lowLevelLowNeidans.length > 0 ? `（当前未满：${defect.lowLevelLowNeidans.map((n) => `${n.name}L${n.level}`).join('、')}）` : ''}` +
          `${defect.missingLowNeidanSlots > 0 ? `，并补齐${defect.missingLowNeidanSlots}个空槽` : ''}。`,
        priority: 'P1_high_roi',
        cost: makeCurrency(0, totalGold, silverPerGold),
        expectedGainText: `显著提升宠物理/法术/生存面板与共鸣触发`,
        roiScore: 84,
        usesIdleSilverOnly: false,
        rationale: `低级内丹1→5层单颗价格低廉，优先拉满所有主力宠低级内丹再考虑高内丹。`,
        mathProof: `${count}项 × 约${formatWan(unitGold, '金')}/项 = ${formatWan(totalGold, '金币')}。`,
      });
    }

    if (defect.missingHighNeidan || defect.lowLevelHighNeidan) {
      const highFullGold = getReferenceGoldPrice(prices, 'neidan_high_to_5', 140_000);
      const curLvl = defect.lowLevelHighNeidan?.level ?? 0;
      const neededCopies = Math.max(1, 5 - curLvl);
      const estGold = Math.round((highFullGold / 4) * neededCopies);
      goldRecs.push({
        id: `pet:high-neidan:${charId}:${pet.id}`,
        characterId: charId,
        characterName: charName,
        category: 'pet',
        title: defect.missingHighNeidan
          ? `召唤灵「${pet.name}」补镶高级内丹`
          : `召唤灵「${pet.name}」高内丹「${defect.lowLevelHighNeidan!.name}」${curLvl}→5层`,
        actionDetail: `将主力宠「${pet.name}」高级内丹提升至5层以激活完整共鸣与核心特效。`,
        priority: 'P1_high_roi',
        cost: makeCurrency(0, estGold, silverPerGold),
        expectedGainText: `高内丹满层+低内丹共鸣全开`,
        roiScore: 70,
        usesIdleSilverOnly: false,
        rationale: `主力参战宠高级内丹升至5层不仅提升主特效，还能解锁4个低级内丹共鸣加成。`,
        mathProof: `需补约${neededCopies}颗高内丹 × ${formatWan(highFullGold / 4, '金')} = ${formatWan(estGold, '金币')}。`,
      });
    }
  }

  // -------------------------------------------------------------------------
  // 9. Dual-Currency Allocation of Character Idle Silver -> Strict Ranking
  // -------------------------------------------------------------------------
  let remainingIdleSilver = Math.max(0, snapshot.currency.silver || 0);
  // Sort silver candidates by ROI descending, then cheaper silver first
  silverCandidates.sort((a, b) => {
    if (b.rec.roiScore !== a.rec.roiScore) return b.rec.roiScore - a.rec.roiScore;
    return a.silverCost - b.silverCost;
  });

  const finalizedSilverRecs: UpgradeRecommendation[] = [];
  for (const item of silverCandidates) {
    if (item.silverCost <= remainingIdleSilver) {
      remainingIdleSilver -= item.silverCost;
      finalizedSilverRecs.push({
        ...item.rec,
        priority: 'P0_free_silver',
        usesIdleSilverOnly: true,
      });
    } else {
      const deficitSilver = item.silverCost - remainingIdleSilver;
      finalizedSilverRecs.push({
        ...item.rec,
        priority: item.rec.roiScore >= 72 ? 'P1_high_roi' : 'P3_long_term',
        usesIdleSilverOnly: false,
        rationale: `${item.rec.rationale}（当前闲置银币余量不足，还差${formatWan(deficitSilver, '银币')}，可日常攒银币0金币完成）`,
      });
    }
  }

  const recommendations = sortRecommendations([...finalizedSilverRecs, ...goldRecs]);

  // -------------------------------------------------------------------------
  // 10. Build Compact LLM-Ready Markdown Summary
  // -------------------------------------------------------------------------
  const p0Recs = recommendations.filter((r) => r.usesIdleSilverOnly);
  const goldTopRecs = recommendations.filter((r) => !r.usesIdleSilverOnly);
  const belowBenchmarks = benchmarkComparison.filter((b) => b.status === 'below');

  const mdLines: string[] = [
    `### 角色客观体检：${charName}（${bracket}级 · ${sect} · ${roleToZh(role)} · 目标:${goal}）`,
    `- **基础与货币**：评分 ${snapshot.basic.score} | CBG售价 ¥${snapshot.basic.priceRmb} | 闲置银币 **${formatWan(snapshot.currency.silver, '银币')}** | 金币 **${formatWan(snapshot.currency.gold, '金币')}**`,
    `- **核心面板**：气血 ${snapshot.panel.hp} / 物防 ${snapshot.panel.physDef} / 法防 ${snapshot.panel.magicDef} / 速度 ${snapshot.panel.speed}` +
      (role === 'seal'
        ? ` / 封命 ${snapshot.panel.sealHit ?? 0} / 抗封 ${snapshot.panel.sealResist ?? 0}`
        : role === 'support'
          ? ` / 治疗 ${snapshot.panel.healPower ?? 0}`
          : role === 'physical'
            ? ` / 物伤 ${snapshot.panel.physAtk}`
            : ` / 法伤 ${snapshot.panel.magicAtk}`),
    `- **段位基准达标**：${
      belowBenchmarks.length === 0
        ? '全部核心面板已达到段位最低标准'
        : `未达标项：${belowBenchmarks.map((b) => `${b.label} ${b.actual}/${b.targetMin}(差${Math.abs(b.gap)})`).join('、')}`
    }`,
    `- **宝石与修炼**：总宝石段数 ${totalEquippedGemLevels}（${bracket}级常规上限${bracketRule.gemCap}段，可补孔位${asymmetricOpportunities.length}处）；修炼缺口 ${cultivationGaps.length} 项（上限${cultCap}级）`,
    `- **特技与系统**：已装特技[${equippedStunts.join('、') || '无'}] | 愤怒腰带:${hasAngryBelt ? '有' : '无'} | ${qilingNote} | ${starChartNote} | ${lunhuiNote} | ${potentialsNote} | ${meridiansNote}`,
    `- **法宝与召唤灵**：核心法宝缺失[${missingCoreFabao.join('、') || '无'}]，未满级${lowLevelFabao.length}件${
      suboptimalSixiang.length > 0
        ? `，四象可优化[${suboptimalSixiang.map((s) => `${s.name}:${SIXIANG_LABELS[s.current]}→${SIXIANG_LABELS[s.recommended]}`).join('、')}]`
        : ''
    }；有效参战宠 ${combatPets.length}/${snapshot.pets.length} 只`,
  ];

  if (p0Recs.length > 0) {
    mdLines.push(`- **零金币·闲置银币立升（${p0Recs.length}项）**：`);
    p0Recs.slice(0, 5).forEach((r, idx) => {
      mdLines.push(`  ${idx + 1}. **${r.title}** — ${formatCurrencyBrief(r.cost)} → ${r.expectedGainText} (ROI ${r.roiScore})`);
    });
  } else {
    mdLines.push(`- **零金币·闲置银币立升**：当前修炼与现有装备宝石槽已基本满段（闲置银币 ${formatWan(snapshot.currency.silver, '银币')} 可留作换高段装后直接打宝石）。`);
  }

  if (goldTopRecs.length > 0) {
    mdLines.push(`- **高性价比金币/协同提升 Top ${Math.min(6, goldTopRecs.length)}**：`);
    goldTopRecs.slice(0, 6).forEach((r, idx) => {
      mdLines.push(`  ${idx + 1}. [${r.priority}] **${r.title}** — ${formatCurrencyBrief(r.cost)} → ${r.expectedGainText} (ROI ${r.roiScore})`);
    });
  }

  return {
    characterId: charId,
    characterName: charName,
    snapshotId: snapshot.id,
    bracket,
    goal,
    generatedAt: new Date().toISOString(),
    benchmarkComparison,
    gemAudit: {
      cap: bracketRule.gemCap,
      totalEquippedGemLevels,
      asymmetricOpportunities,
    },
    cultivationAudit: {
      cap: cultCap,
      gaps: cultivationGaps,
    },
    fabaoAudit: {
      missingCoreFabao,
      lowLevelFabao,
      suboptimalSixiang,
    },
    systemAudit: {
      qilingNote,
      starChartNote,
      lunhuiNote,
      potentialsNote,
      meridiansNote,
    },
    recommendations,
    compactMarkdownSummary: mdLines.join('\n'),
  };
}
