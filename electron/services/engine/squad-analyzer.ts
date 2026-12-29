/**
 * MHXY CBG Squad Analyzer — Squad Optimizer & Multi-Candidate CBG Comparison
 *
 * Implements:
 *  - `evaluateSquad`: merges all member audits + speed-chain + stunt coverage +
 *    pet pool + cross-character synergy recommendations + Optimal Team Budget Allocation Plan
 *  - `evaluateCandidateComparison`: side-by-side CBG purchase comparison computing
 *    hardware completeness, gap repair cost (Silver & Gold -> RMB), effective total cost,
 *    squad synergy fit, and clear winner verdict.
 */

import type {
  CandidateCompareEntry,
  CandidateCompareReport,
  CharacterPreCheckReport,
  LevelBracket,
  PlayGoal,
  ServerPrices,
  SquadAnalysisReport,
  SquadRecord,
  UpgradeRecommendation,
} from '../../../src/shared/types';
import { evaluateCharacter, sortRecommendations } from './character-analyzer';
import {
  formatCurrencyBrief,
  formatWan,
  getGoldPerRmb,
  getReferenceGoldPrice,
  makeCurrency,
  round2,
} from './defaults';
import {
  classifyPetRole,
  evaluatePetPoolDetailed,
  evaluateSpeedChain,
  evaluateStuntCoverage,
  getEquippedStunts,
  isCombatReadyPet,
  memberHasAngryBelt,
  roleToZh,
} from './squad-audits';
import type { NormalizedEngineRules, ResolvedSquadMember } from './types';

// ============================================================================
// 1. Squad Comprehensive Analysis & Optimal Budget Allocation
// ============================================================================

export interface EvaluateSquadOptions {
  squad: SquadRecord;
  members: ResolvedSquadMember[];
  budgetGold?: number;
  prices: ServerPrices;
  rules: NormalizedEngineRules;
}

export function evaluateSquad(opts: EvaluateSquadOptions): SquadAnalysisReport {
  const { squad, members, prices, rules } = opts;
  const bracket = squad.bracket;
  const goal = squad.goal;
  const silverPerGold = prices.silverPerGold || rules.silverPerGold;

  // 1. Analyze every member individually
  const memberReports: CharacterPreCheckReport[] = members.map((m) =>
    evaluateCharacter({
      character: m.character,
      snapshot: m.snapshot,
      bracket,
      goal,
      prices,
      rules,
    }),
  );

  // 2. Run squad-level synergy audits
  const speedChain = evaluateSpeedChain(members, bracket, rules);
  const stuntCoverage = evaluateStuntCoverage(members, goal, rules);
  const { report: petPool } = evaluatePetPoolDetailed(members, goal, bracket, rules);

  // 3. Synthesize squad-level synergy recommendations
  const squadSynergyRecs: UpgradeRecommendation[] = [];

  // 3a. FREE speed-chain attribute reallocation (highest priority!)
  for (let i = 0; i < speedChain.pairs.length; i += 1) {
    const pair = speedChain.pairs[i];
    if (pair.status === 'safe') continue;
    const isUrgent = pair.status === 'inverted' || pair.status === 'risk_10pct';
    squadSynergyRecs.push({
      id: `squad:speed:${i}:${pair.fasterName}->${pair.slowerName}`,
      category: 'speed_tuning',
      title: `配速微调：${pair.fasterName} vs ${pair.slowerName}（${pair.status === 'inverted' ? '速度倒挂' : `速差${pair.gapPercent}%防乱敏`}）`,
      actionDetail: pair.advice,
      priority: 'P0_free_silver',
      cost: makeCurrency(0, 0, silverPerGold),
      expectedGainText: `0金币彻底消除实战±5%乱敏/倒挂风险`,
      roiScore: isUrgent ? 100 : 95,
      usesIdleSilverOnly: true,
      rationale: `调整人物/宠物敏捷加点（1敏捷=1.5速度）几乎零成本，必须在砸黑宝石之前优先完成全队配速链校验。`,
      mathProof: `${pair.fasterSpeed} vs ${pair.slowerSpeed}，当前速差 ${pair.gapPercent}%（安全线≥${rules.safeSpeedGapPercent}%，1敏捷=1.5速度）。`,
    });
  }

  // 3b. Missing mandatory squad stunts -> assign to best carrier in squad
  for (const item of stuntCoverage.items) {
    const rule = rules.stunts.find((r) => r.key === item.stunt);
    if (!rule) continue;

    if (item.status === 'missing') {
      // Pick the best member to acquire this stunt (preferred role + has 愤怒 belt + fewest stunts)
      const candidates = [...members].sort((a, b) => {
        const aPref = rule.preferredRoles.includes(a.role) ? 0 : 1;
        const bPref = rule.preferredRoles.includes(b.role) ? 0 : 1;
        if (aPref !== bPref) return aPref - bPref;
        if (rule.isBigStunt) {
          const aAngry = memberHasAngryBelt(a.snapshot) ? 0 : 1;
          const bAngry = memberHasAngryBelt(b.snapshot) ? 0 : 1;
          if (aAngry !== bAngry) return aAngry - bAngry;
        }
        return getEquippedStunts(a.snapshot).length - getEquippedStunts(b.snapshot).length;
      });
      const assignee = candidates[0];
      const costGold = getReferenceGoldPrice(prices, rule.priceRefKey, rule.defaultCostGold);

      squadSynergyRecs.push({
        id: `squad:stunt:missing:${item.stunt}`,
        characterId: assignee?.character.id,
        characterName: assignee?.displayName,
        category: 'stunt',
        title: `全队补齐必带特技「${item.stunt}」→ 推荐「${assignee?.displayName ?? '辅助/封系位'}」佩戴`,
        actionDetail: `全队当前「${item.stunt}」仅${item.actualCount}/${item.requiredCount}个，建议由「${assignee?.displayName ?? '合适成员'}」补齐该特技。`,
        priority: 'P2_squad_gap',
        cost: makeCurrency(0, costGold, silverPerGold),
        expectedGainText: `补齐五开${goal}刚需战术特技`,
        roiScore: rule.isBigStunt ? 90 : 85,
        usesIdleSilverOnly: false,
        rationale: `五开特技讲求互补不重复，优先由已有愤怒腰带且特技槽空闲的${assignee ? roleToZh(assignee.role) : '辅助'}承担。`,
        mathProof: `全队缺${item.requiredCount - item.actualCount}个「${item.stunt}」，参考装价约 ${formatWan(costGold, '金币')}。`,
      });
    } else if (item.status === 'no_angry_belt') {
      const beltKey = bracket === 69 ? 'angry_belt_69' : bracket === 89 ? 'angry_belt_89' : 'angry_belt_115';
      const beltGold = getReferenceGoldPrice(prices, beltKey, bracket === 69 ? 220_000 : bracket === 89 ? 450_000 : 900_000);
      squadSynergyRecs.push({
        id: `squad:stunt:angry:${item.stunt}`,
        category: 'stunt',
        title: `大特技「${item.stunt}」持有者补齐愤怒腰带`,
        actionDetail: `当前持有者（${item.holders.join('、')}）均无愤怒腰带，需${rule.angerCost}怒才可释放，必须为其之一配备愤怒腰带（降为${rule.angryBeltCost}怒）。`,
        priority: 'P2_squad_gap',
        cost: makeCurrency(0, beltGold, silverPerGold),
        expectedGainText: `大特技释放门槛从${rule.angerCost}怒降至${rule.angryBeltCost}怒`,
        roiScore: 92,
        usesIdleSilverOnly: false,
        rationale: `大特技无愤怒腰带在实战中极难放出，补一条过渡愤怒腰带立竿见影。`,
        mathProof: `愤怒腰带降低20%怒气消耗（${rule.angerCost}→${rule.angryBeltCost}），参考价 ${formatWan(beltGold, '金币')}。`,
      });
    }
  }

  // 3c. Squad pet pool shortages
  for (const bucket of petPool.buckets) {
    if (bucket.status !== 'shortage') continue;
    const shortageCount = bucket.targetCount - bucket.actualCount;
    const petRule = rules.petPool.find((p) => p.roleTag === bucket.roleTag);
    const unitGold = getReferenceGoldPrice(
      prices,
      `pet_${bucket.roleTag}`,
      petRule?.defaultCostGold ?? 250_000,
    );
    // Find a member lacking this pet role
    const assignee =
      members.find((m) => {
        const hasRole = m.snapshot.pets.some(
          (p) =>
            isCombatReadyPet(p, bracket) &&
            classifyPetRole(p, m.snapshot.panel.speed, bracket) === bucket.roleTag,
        );
        if (bucket.roleTag === 'speed_support') {
          return !hasRole && (m.role === 'seal' || m.role === 'support');
        }
        return !hasRole;
      }) ?? members[0];

    squadSynergyRecs.push({
      id: `squad:pet:shortage:${bucket.roleTag}`,
      characterId: assignee?.character.id,
      characterName: assignee?.displayName,
      category: 'pet',
      title: `全队补齐「${bucket.label}」（缺${shortageCount}只，优先补给${assignee?.displayName ?? '空缺号'}）`,
      actionDetail: `全队现有${bucket.actualCount}/${bucket.targetCount}只${bucket.label}，优先为「${assignee?.displayName ?? '缺口成员'}」补齐1只实用成品。`,
      priority: 'P2_squad_gap',
      cost: makeCurrency(0, unitGold, silverPerGold),
      expectedGainText: `补齐五开${bucket.label}关键战术位`,
      roiScore: bucket.roleTag === 'speed_support' || bucket.roleTag === 'turtle_revive' ? 84 : 78,
      usesIdleSilverOnly: false,
      rationale: `五开难度挑战中${bucket.label}是防灭队与提效率的基础配置。`,
      mathProof: `单只成品参考约 ${formatWan(unitGold, '金币')}（全队共缺${shortageCount}只）。`,
    });
  }

  // 4. Merge & deduplicate recommendations across squad + all members
  const allMemberRecs = memberReports.flatMap((r) => r.recommendations);
  const mergedMap = new Map<string, UpgradeRecommendation>();
  for (const rec of [...squadSynergyRecs, ...allMemberRecs]) {
    if (!mergedMap.has(rec.id)) {
      mergedMap.set(rec.id, rec);
    }
  }
  const allMerged = sortRecommendations(Array.from(mergedMap.values()));

  // 5. Optimal Cross-Character Team Budget Allocation Plan
  const totalMembersGold = members.reduce((sum, m) => sum + (m.snapshot.currency.gold || 0), 0);
  const totalBudgetGold =
    opts.budgetGold !== undefined
      ? Math.max(0, Math.round(opts.budgetGold))
      : squad.budgetGold !== undefined
        ? Math.max(0, Math.round(squad.budgetGold))
        : totalMembersGold;

  const remainingIdleSilverByChar = new Map<string, number>();
  for (const m of members) {
    remainingIdleSilverByChar.set(m.character.id, Math.max(0, m.snapshot.currency.silver || 0));
  }

  let remainingGold = totalBudgetGold;
  let allocatedGold = 0;
  let idleSilverUsed = 0;
  const allocatedItems: UpgradeRecommendation[] = [];
  const chosenIds = new Set<string>();

  // Phase A: Free speed-tuning (0 silver, 0 gold) + Idle-Silver-Only upgrades across each member
  const phaseACandidates = allMerged.filter(
    (r) => r.cost.gold === 0 && (r.cost.silver === 0 || r.characterId),
  );
  for (const item of phaseACandidates) {
    if (chosenIds.has(item.id)) continue;
    if (item.cost.silver === 0 && item.cost.gold === 0) {
      allocatedItems.push(item);
      chosenIds.add(item.id);
      continue;
    }
    if (item.characterId) {
      const availSilver = remainingIdleSilverByChar.get(item.characterId) ?? 0;
      if (availSilver >= item.cost.silver) {
        remainingIdleSilverByChar.set(item.characterId, availSilver - item.cost.silver);
        idleSilverUsed += item.cost.silver;
        allocatedItems.push({
          ...item,
          priority: 'P0_free_silver',
          usesIdleSilverOnly: true,
        });
        chosenIds.add(item.id);
      }
    }
  }

  // Phase B: Optimal Gold Spend across remaining items (prioritize P1_high_roi & P2_squad_gap by ROI, then P3)
  const phaseBCandidates = allMerged
    .filter((r) => !chosenIds.has(r.id))
    .sort((a, b) => {
      const tier = (p: UpgradeRecommendation['priority']) =>
        p === 'P0_free_silver' ? 0 : p === 'P1_high_roi' || p === 'P2_squad_gap' ? 1 : 2;
      const td = tier(a.priority) - tier(b.priority);
      if (td !== 0) return td;
      if (b.roiScore !== a.roiScore) return b.roiScore - a.roiScore;
      return a.cost.equivalentGold - b.cost.equivalentGold;
    });

  for (const item of phaseBCandidates) {
    if (remainingGold <= 0) break;
    // Compute net Gold needed after applying any remaining idle silver on that character
    let netGoldNeeded = item.cost.gold;
    let extraSilverUsed = 0;
    if (item.cost.silver > 0) {
      const availSilver = item.characterId ? (remainingIdleSilverByChar.get(item.characterId) ?? 0) : 0;
      const silverCovered = Math.min(availSilver, item.cost.silver);
      const silverShortfall = item.cost.silver - silverCovered;
      extraSilverUsed = silverCovered;
      netGoldNeeded += Math.ceil(silverShortfall / silverPerGold);
    }

    if (netGoldNeeded > 0 && netGoldNeeded <= remainingGold) {
      remainingGold -= netGoldNeeded;
      allocatedGold += netGoldNeeded;
      if (extraSilverUsed > 0 && item.characterId) {
        const prev = remainingIdleSilverByChar.get(item.characterId) ?? 0;
        remainingIdleSilverByChar.set(item.characterId, Math.max(0, prev - extraSilverUsed));
        idleSilverUsed += extraSilverUsed;
      }
      allocatedItems.push(item);
      chosenIds.add(item.id);
    }
  }

  const topRecommendations = allMerged.slice(0, 20);

  // 6. Compact LLM-Ready Markdown Summary
  const mdLines: string[] = [
    `## 五开队伍综合诊断：${squad.name}（${bracket}级 · 目标:${goal} · ${members.length}人）`,
    `| 成员 | 门派/定位 | 评分 | 速度 | 气血/双防 | 闲置银币 | 金币 | 愤怒腰带 |`,
    `|---|---|---:|---:|---|---:|---:|---|`,
  ];
  for (const m of members) {
    mdLines.push(
      `| ${m.displayName} | ${m.sect}(${roleToZh(m.role)}) | ${m.snapshot.basic.score} | ${m.snapshot.panel.speed} | ` +
        `${m.snapshot.panel.hp}/${m.snapshot.panel.physDef}/${m.snapshot.panel.magicDef} | ` +
        `${formatWan(m.snapshot.currency.silver, '银')} | ${formatWan(m.snapshot.currency.gold, '金')} | ` +
        `${memberHasAngryBelt(m.snapshot) ? '有' : '无'} |`,
    );
  }
  mdLines.push('');
  mdLines.push(`- **配速链检测**：${speedChain.summaryText}`);
  mdLines.push(`- **特技覆盖矩阵**：${stuntCoverage.summaryText}`);
  mdLines.push(`- **召唤灵池审计**：${petPool.summaryText}`);
  mdLines.push(
    `- **最优跨号预算分配方案**（预算 ${formatWan(totalBudgetGold, '金币')}）：已分配 **${formatWan(allocatedGold, '金币')}** + 零金币消化全队闲置银币 **${formatWan(idleSilverUsed, '银币')}**，共落地 **${allocatedItems.length}** 项提升：`,
  );
  for (const item of allocatedItems.slice(0, 10)) {
    const ownerTag = item.characterName ? `[${item.characterName}] ` : '[全队] ';
    mdLines.push(
      `  - ${ownerTag}**${item.title}**（${formatCurrencyBrief(item.cost)}）→ ${item.expectedGainText}`,
    );
  }

  return {
    squadId: squad.id,
    squadName: squad.name,
    bracket,
    goal,
    generatedAt: new Date().toISOString(),
    memberReports,
    speedChain,
    stuntCoverage,
    petPool,
    topRecommendations,
    budgetAllocationPlan: {
      totalBudgetGold,
      allocatedGold,
      idleSilverUsed,
      items: allocatedItems,
    },
    compactMarkdownSummary: mdLines.join('\n'),
  };
}

// ============================================================================
// 2. Multi-Candidate CBG Comparison
// ============================================================================

export interface EvaluateCandidateCompareOptions {
  candidates: ResolvedSquadMember[];
  bracket: LevelBracket;
  goal: PlayGoal;
  squad?: SquadRecord | null;
  squadMembers?: ResolvedSquadMember[];
  prices: ServerPrices;
  rules: NormalizedEngineRules;
}

export function evaluateCandidateComparison(
  opts: EvaluateCandidateCompareOptions,
): CandidateCompareReport {
  const { candidates, bracket, goal, squad, squadMembers = [], prices, rules } = opts;
  const silverPerGold = prices.silverPerGold || rules.silverPerGold;
  const goldPerRmb = getGoldPerRmb(prices, rules);

  // Precompute existing squad gaps if squadId was supplied
  const existingSquadRoles = new Set(squadMembers.map((m) => m.role));
  const existingStuntReport =
    squad && squadMembers.length > 0
      ? evaluateStuntCoverage(squadMembers, goal, rules)
      : null;
  const missingSquadStunts = new Set(
    existingStuntReport?.items
      .filter((it) => it.status === 'missing')
      .map((it) => it.stunt) ?? [],
  );
  const existingPetPool =
    squad && squadMembers.length > 0
      ? evaluatePetPoolDetailed(squadMembers, goal, bracket, rules).report
      : null;
  const shortagePetRoles = new Set(
    existingPetPool?.buckets
      .filter((b) => b.status === 'shortage')
      .map((b) => b.roleTag) ?? [],
  );

  interface RawCandidateEval {
    entry: CandidateCompareEntry;
    effectiveTotalRmb: number;
    hardwareScore: number;
    gapCostRmb: number;
    idleSilver: number;
    idleGold: number;
  }

  const evaluated: RawCandidateEval[] = candidates.map((cand) => {
    const report = evaluateCharacter({
      character: cand.character,
      snapshot: cand.snapshot,
      bracket,
      goal,
      prices,
      rules,
    });

    const idleSilver = Math.max(0, cand.snapshot.currency.silver || 0);
    const idleGold = Math.max(0, cand.snapshot.currency.gold || 0);

    // 1. Estimate mandatory gap repair cost (Silver shortfalls + Gold mandatory/high-ROI gaps)
    const totalSilverGap =
      report.cultivationAudit.gaps.reduce((s, g) => s + g.cost.silver, 0) +
      report.gemAudit.asymmetricOpportunities.reduce((s, o) => s + o.cost.silver, 0);
    const netSilverShortfall = Math.max(0, totalSilverGap - idleSilver);
    const silverShortfallGold = Math.ceil(netSilverShortfall / silverPerGold);

    const mandatoryGoldGaps = report.recommendations
      .filter((r) => !r.usesIdleSilverOnly && (r.priority === 'P1_high_roi' || r.priority === 'P2_squad_gap'))
      .reduce((s, r) => s + r.cost.gold, 0);

    // Account's own liquid Gold offsets gap repair cost (capped at gap cost so it doesn't go negative)
    const grossGapGold = silverShortfallGold + mandatoryGoldGaps;
    const netUpgradeCostGold = Math.max(0, grossGapGold - Math.round(idleGold * 0.8));
    const gapCostRmb = round2(netUpgradeCostGold / goldPerRmb);
    const priceRmb = Math.max(0, cand.snapshot.basic.priceRmb || 0);
    const effectiveTotalRmb = round2(priceRmb + gapCostRmb);

    // 2. Compute objective hardware quality score (0..100)
    const passCount = report.benchmarkComparison.filter((b) => b.status !== 'below').length;
    const excCount = report.benchmarkComparison.filter((b) => b.status === 'excellent').length;
    const benchRatio = report.benchmarkComparison.length > 0 ? passCount / report.benchmarkComparison.length : 0.5;
    const excRatio = report.benchmarkComparison.length > 0 ? excCount / report.benchmarkComparison.length : 0;

    const cultCompleted = 8 - report.cultivationAudit.gaps.length;
    const cultRatio = cultCompleted / 8;

    const expectedFullGemTotal = report.gemAudit.cap * 12;
    const gemRatio = Math.min(1, report.gemAudit.totalEquippedGemLevels / Math.max(1, expectedFullGemTotal));

    const combatPets = cand.snapshot.pets.filter((p) => isCombatReadyPet(p, bracket));
    const petRatio = Math.min(1, combatPets.length / 4);

    const qilingBonus =
      cand.snapshot.qiling.activePieceCount >= 6
        ? 10
        : cand.snapshot.qiling.activePieceCount >= 4
          ? 7
          : cand.snapshot.qiling.activePieceCount >= 2
            ? 3
            : 0;
    const equippedXingyinCount = (cand.snapshot.starChart.xingyins ?? []).filter((x) => x.equipped !== false).length;
    const equippedLunhuiCount = (cand.snapshot.lunhui ?? []).filter((l) => l.equipped !== false).length;
    const xingyinBonus = Math.min(6, equippedXingyinCount * 1.5);
    const lunhuiBonus = Math.min(6, equippedLunhuiCount * 1);

    const hardwareScore = round2(
      benchRatio * 30 +
        excRatio * 8 +
        cultRatio * 20 +
        gemRatio * 14 +
        petRatio * 6 +
        qilingBonus +
        xingyinBonus +
        lunhuiBonus,
    );

    // 3. Build pros, cons, and squadFitNotes
    const pros: string[] = [];
    const cons: string[] = [];
    const squadFitNotes: string[] = [];

    if (report.cultivationAudit.gaps.length === 0) {
      pros.push(`人宠满修（${report.cultivationAudit.cap}/${report.cultivationAudit.cap}），省去数亿银币点修成本`);
    } else {
      cons.push(`修炼未满（缺${report.cultivationAudit.gaps.length}项，需补${formatWan(report.cultivationAudit.gaps.reduce((s, g) => s + g.cost.silver, 0), '银币')}）`);
    }

    if (idleSilver >= 30_000_000 || idleGold >= 300_000) {
      pros.push(`自带丰厚流动货币（${formatWan(idleSilver, '银币')} + ${formatWan(idleGold, '金币')}）`);
    }

    const equippedStunts = getEquippedStunts(cand.snapshot);
    const hasAngry = memberHasAngryBelt(cand.snapshot);
    if (hasAngry && equippedStunts.length > 0) {
      pros.push(`自带愤怒腰带 + 核心特技（${equippedStunts.join('、')}）`);
    } else if (equippedStunts.length > 0) {
      pros.push(`已佩戴特技：${equippedStunts.join('、')}`);
    }
    if ((cand.role === 'seal' || cand.role === 'support') && !hasAngry) {
      cons.push('缺少愤怒腰带，大特技释放受限');
    }

    if (cand.snapshot.qiling.activePieceCount >= 4) {
      pros.push(`成型${cand.snapshot.qiling.activePieceCount}件套器灵（${cand.snapshot.qiling.activeSetName}）`);
    } else {
      cons.push(`器灵仅${cand.snapshot.qiling.activePieceCount}件套，中后期需投入补齐4/6件套`);
    }

    const belowBench = report.benchmarkComparison.filter((b) => b.status === 'below');
    if (belowBench.length === 0) {
      pros.push(`${bracket}级${goal}核心面板全部达标（总评分${cand.snapshot.basic.score}）`);
    } else {
      cons.push(`面板低于段位线：${belowBench.map((b) => `${b.label}差${Math.abs(b.gap)}`).join('、')}`);
    }

    if (report.gemAudit.asymmetricOpportunities.length > 0) {
      cons.push(`装备宝石尚有${report.gemAudit.asymmetricOpportunities.length}处未满段孔位`);
    } else {
      pros.push(`现有装备宝石已全满段（共${report.gemAudit.totalEquippedGemLevels}段）`);
    }

    if (combatPets.length >= 4) {
      pros.push(`成品参战召唤灵较齐（${combatPets.length}只）`);
    } else {
      cons.push(`成品参战召唤灵偏少（仅${combatPets.length}只）`);
    }

    if (grossGapGold > 0) {
      cons.push(
        `补齐硬缺口净需约 ${formatWan(netUpgradeCostGold, '金币')}（按${goldPerRmb}金/元折合约 ¥${gapCostRmb}，实际总落地成本 ≈ ¥${effectiveTotalRmb}）`,
      );
    }

    // 4. Squad fit evaluation when target squadId is provided
    let squadFitBonus = 0;
    if (squad && squadMembers.length > 0) {
      if (!existingSquadRoles.has(cand.role)) {
        squadFitBonus += 6;
        squadFitNotes.push(`【补齐稀缺定位】当前队伍「${squad.name}」缺少${roleToZh(cand.role)}位，该号可直接入队成型。`);
      } else {
        squadFitNotes.push(`队伍已有${roleToZh(cand.role)}位，需确认是否作为替换号或双${roleToZh(cand.role)}体系。`);
      }

      for (const rule of rules.stunts) {
        if (!missingSquadStunts.has(rule.key)) continue;
        const carriesIt = equippedStunts.some((s) => rule.aliases.some((a) => s.includes(a)));
        if (carriesIt) {
          squadFitBonus += 4;
          squadFitNotes.push(`【补齐队伍缺失特技】自带全队紧缺的「${rule.key}」${hasAngry ? '(且有愤怒腰带)' : ''}！`);
        }
      }

      const candPetRoles = new Set(
        combatPets.map((p) => classifyPetRole(p, cand.snapshot.panel.speed, bracket)),
      );
      for (const pr of shortagePetRoles) {
        if (candPetRoles.has(pr)) {
          squadFitBonus += 2;
          squadFitNotes.push(`【缓解宠池缺口】自带队伍短缺的「${pr}」类型成品召唤灵。`);
        }
      }

      // Check speed-chain compatibility if this candidate joins the squad
      const testSpeedChain = evaluateSpeedChain([...squadMembers, cand], bracket, rules);
      const involvedRisks = testSpeedChain.pairs.filter(
        (p) =>
          p.status !== 'safe' &&
          (p.fasterName.includes(cand.displayName) || p.slowerName.includes(cand.displayName)),
      );
      if (involvedRisks.length === 0) {
        squadFitBonus += 2;
        squadFitNotes.push(`【配速兼容】当前速度(${cand.snapshot.panel.speed})与现有队员速差≥10%，入队无乱敏风险。`);
      } else {
        squadFitNotes.push(
          `【配速提醒】入队后与现有队员存在${involvedRisks.length}处速差偏近/倒挂（${involvedRisks[0].fasterName} vs ${involvedRisks[0].slowerName}，差${involvedRisks[0].gapPercent}%），入队后需免费微调敏捷加点。`,
        );
      }
    }

    return {
      entry: {
        characterId: cand.character.id,
        name: cand.displayName,
        sect: cand.sect,
        priceRmb,
        score: cand.snapshot.basic.score,
        estimatedUpgradeCostGold: netUpgradeCostGold,
        valueScore: hardwareScore + squadFitBonus, // finalized after relative cost normalization below
        pros,
        cons,
        squadFitNotes,
      },
      effectiveTotalRmb,
      hardwareScore: hardwareScore + squadFitBonus,
      gapCostRmb,
      idleSilver,
      idleGold,
    };
  });

  // Normalize valueScore (0..100) using hardwareScore + cost-efficiency relative to effectiveTotalRmb
  const positiveEffectiveCosts = evaluated.map((e) => e.effectiveTotalRmb).filter((c) => c > 0);
  const avgEffectiveCost =
    positiveEffectiveCosts.length > 0
      ? positiveEffectiveCosts.reduce((s, v) => s + v, 0) / positiveEffectiveCosts.length
      : 3000;

  for (const item of evaluated) {
    // Cost efficiency ratio: lower effectiveTotalRmb per point of hardwareScore -> higher score!
    const costFactor =
      item.effectiveTotalRmb > 0
        ? Math.min(1.35, Math.max(0.65, avgEffectiveCost / item.effectiveTotalRmb))
        : 1.0;
    const rawValue = item.hardwareScore * 0.72 + item.hardwareScore * 0.28 * costFactor;
    item.entry.valueScore = round2(Math.min(100, Math.max(0, rawValue)));
  }

  evaluated.sort((a, b) => {
    if (b.entry.valueScore !== a.entry.valueScore) {
      return b.entry.valueScore - a.entry.valueScore;
    }
    return a.effectiveTotalRmb - b.effectiveTotalRmb;
  });

  const sortedEntries = evaluated.map((e) => e.entry);

  let verdictSummary: string;
  if (evaluated.length === 0) {
    verdictSummary = '未提供任何候选角色，无法执行藏宝阁横向对比。';
  } else if (evaluated.length === 1) {
    const only = evaluated[0];
    verdictSummary =
      `单号估值「${only.entry.name}」(${only.entry.sect})：挂牌价 ¥${only.entry.priceRmb}，评分 ${only.entry.score}，` +
      `补齐核心缺口净需 ${formatWan(only.entry.estimatedUpgradeCostGold, '金币')}（折合 ¥${only.gapCostRmb}），` +
      `综合落地成本约 **¥${only.effectiveTotalRmb}**，性价比评分 **${only.entry.valueScore}/100**。`;
  } else {
    const winner = evaluated[0];
    const runnerUp = evaluated[1];
    const costDiff = round2(runnerUp.effectiveTotalRmb - winner.effectiveTotalRmb);
    const lines = [
      `**首选推荐：「${winner.entry.name}」（${winner.entry.sect}，性价比 ${winner.entry.valueScore} 分）**`,
      `- 挂牌价 ¥${winner.entry.priceRmb} + 补缺口净投入 ${formatWan(winner.entry.estimatedUpgradeCostGold, '金币')}(≈¥${winner.gapCostRmb}) = **实际落地成本 ¥${winner.effectiveTotalRmb}**（按${goldPerRmb}金/元折算）。`,
      `- 对比次选「${runnerUp.entry.name}」（性价比 ${runnerUp.entry.valueScore} 分，落地成本 ¥${runnerUp.effectiveTotalRmb}）：` +
        `${costDiff > 0 ? `实际落地省 ¥${costDiff}` : costDiff < 0 ? `虽贵 ¥${Math.abs(costDiff)} 但底子/修/特技/适配度优势明显` : '落地成本持平但综合硬件更优'}。`,
      `- 候选落地总价排序：${evaluated.map((e, idx) => `${idx + 1}. ${e.entry.name}(¥${e.entry.priceRmb}+补¥${e.gapCostRmb}=¥${e.effectiveTotalRmb}, ${e.entry.valueScore}分)`).join(' | ')}`,
    ];
    verdictSummary = lines.join('\n');
  }

  return {
    bracket,
    goal,
    squadId: squad?.id,
    candidates: sortedEntries,
    verdictSummary,
  };
}
