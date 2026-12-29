/**
 * MHXY CBG Squad Analyzer — Squad Synergy Audits
 *
 * Pure deterministic checks for 5-box / fixed squads:
 *  1. Speed-Chain & Anti-乱敏 Check (封系 -> 辅助 -> 物理 -> 法系 -> 龟速 + 配速宠)
 *  2. Stunt Coverage & 愤怒腰带 + Duplicate Detection
 *  3. Pet Pool Coverage & Hardware Defect Audit (equips, high/low neidan, ornaments)
 */

import type {
  CharacterRecord,
  CharacterSnapshot,
  EquipmentItem,
  EquipmentSlot,
  LevelBracket,
  PetItem,
  PetPoolBucket,
  PetPoolReport,
  PetRoleTag,
  PlayGoal,
  RoleArchetype,
  SpeedChainCheck,
  SpeedPairValidation,
  SpeedUnitNode,
  StuntCoverageItem,
  StuntCoverageReport,
} from '../../../src/shared/types';
import { round2 } from './defaults';
import type { NormalizedEngineRules, ResolvedSquadMember } from './types';

// ============================================================================
// 0. Shared Member & Equipment Helpers
// ============================================================================

export function resolveSquadMember(
  entry: { character: CharacterRecord; snapshot: CharacterSnapshot },
  rules: NormalizedEngineRules,
): ResolvedSquadMember {
  const { character, snapshot } = entry;
  const sect = snapshot.basic.sect || '未知门派';
  const role: RoleArchetype =
    character.roleOverride ??
    snapshot.basic.role ??
    rules.sects[sect]?.role ??
    'support';
  const displayName = character.alias?.trim() || snapshot.basic.name || character.id;
  return { character, snapshot, displayName, role, sect };
}

export function roleToZh(role: RoleArchetype): string {
  switch (role) {
    case 'seal':
      return '封系';
    case 'support':
      return '辅助';
    case 'physical':
      return '物理';
    case 'magic':
      return '法系';
  }
}

function equippedItemPriority(eq: EquipmentItem): number {
  const gemSum = (eq.gems?.[0]?.level ?? 0) + (eq.gems?.[1]?.level ?? 0);
  const qilingBonus = eq.qiling ? 500 : 0;
  const stuntBonus = (eq.stunts?.length ?? 0) * 150 + (eq.hasAngry ? 200 : 0);
  return gemSum * 1000 + qilingBonus + stuntBonus + (eq.score ?? 0) + (eq.level ?? 0);
}

/**
 * Returns strictly the worn equipment (at most 1 piece per EquipmentSlot).
 * Acts as defense-in-depth even for legacy snapshots imported before the `iWear` fix
 * where unequipped bag items were mistakenly marked `equipped: true`.
 */
export function getEquippedItems(snapshot: CharacterSnapshot): EquipmentItem[] {
  const bySlot = new Map<EquipmentSlot, EquipmentItem>();
  for (const eq of snapshot.equipments) {
    if (eq.equipped === false) continue;
    const prev = bySlot.get(eq.slot);
    if (!prev || equippedItemPriority(eq) > equippedItemPriority(prev)) {
      bySlot.set(eq.slot, eq);
    }
  }
  return Array.from(bySlot.values());
}

export function memberHasAngryBelt(snapshot: CharacterSnapshot): boolean {
  return getEquippedItems(snapshot).some(
    (eq) =>
      eq.slot === 'belt' &&
      (eq.hasAngry === true ||
        (eq.specialEffects ?? []).some((eff) => eff.includes('愤怒'))),
  );
}

export function getEquippedStunts(snapshot: CharacterSnapshot): string[] {
  const stunts: string[] = [];
  for (const eq of getEquippedItems(snapshot)) {
    for (const s of eq.stunts ?? []) {
      const trimmed = s.trim();
      if (trimmed) stunts.push(trimmed);
    }
  }
  return stunts;
}

// ============================================================================
// 1. Pet Classification & Defect Helpers
// ============================================================================

const GROUP_MAGIC_SKILLS = [
  '奔雷咒',
  '地狱烈火',
  '水漫金山',
  '泰山压顶',
  '震撼凝视',
  '上古灵符',
  '群法',
  '冰冻',
  '高级魔之心',
];

const PHYS_ATTACK_SKILLS = [
  '高级连击',
  '连击',
  '高级必杀',
  '必杀',
  '善恶有报',
  '壁垒击破',
  '剑荡四方',
  '力劈华山',
  '乘胜追击',
  '高级偷袭',
  '偷袭',
];

export function isCombatReadyPet(pet: PetItem, bracket: LevelBracket): boolean {
  const score = pet.score ?? 0;
  const hasBuild =
    pet.skills.length >= 4 ||
    score >= 2000 ||
    pet.equipments.length > 0 ||
    pet.neidan.length > 0;
  if (!hasBuild) return false;

  // Turtle revive pets are intentionally kept at lower levels to minimize speed (e.g. Lv93 蚌仙子 on 115 bracket)
  const isTurtleCandidate =
    pet.inferredRole === 'turtle_revive' ||
    (pet.stats.hp >= 3000 &&
      pet.stats.speed <= 450 &&
      pet.stats.physAtk < 1050 &&
      pet.stats.magicAtk < 900 &&
      (pet.equipments.length >= 2 || pet.neidan.length >= 2));
  const minLevel = isTurtleCandidate
    ? Math.max(50, bracket - 25)
    : Math.max(50, bracket - 15);
  return pet.level >= minLevel;
}

export function petHasAntiGhostOrDetect(pet: PetItem): boolean {
  return pet.skills.some((s) =>
    ['驱鬼', '高级驱鬼', '感知', '高级感知'].some((kw) => s.name.includes(kw)),
  );
}

export function classifyPetRole(
  pet: PetItem,
  ownerSpeed: number,
  bracket: LevelBracket,
): PetRoleTag {
  // Respect explicit non-'other' inferredRole ONLY when combat stats do not blatantly contradict it
  // (protects against legacy snapshots where blood/speed pets with certification 奔雷咒 were tagged starter_magic)
  if (pet.inferredRole && pet.inferredRole !== 'other') {
    const magicContradiction =
      pet.inferredRole === 'starter_magic' && pet.stats.magicAtk < 750;
    const physContradiction =
      pet.inferredRole === 'starter_phys' && pet.stats.physAtk < 850;
    if (!magicContradiction && !physContradiction) {
      return pet.inferredRole;
    }
  }

  const skillNames = pet.skills.map((s) => s.name);
  const neidanNames = pet.neidan.map((n) => n.name);
  const hasSkill = (kw: string) => skillNames.some((n) => n.includes(kw));

  if (hasSkill('瞬法') || neidanNames.some((n) => n.includes('瞬法'))) {
    return 'flash_magic';
  }
  if (hasSkill('瞬击') || neidanNames.some((n) => n.includes('瞬击'))) {
    return 'flash_phys';
  }

  const hasGroupMagic = GROUP_MAGIC_SKILLS.some((k) => hasSkill(k));
  const hasPhys = PHYS_ATTACK_SKILLS.some((k) => hasSkill(k));

  if (pet.stats.magicAtk >= pet.stats.physAtk * 1.15 && (pet.stats.magicAtk >= 950 || (pet.stats.magicAtk >= 750 && hasGroupMagic))) {
    return 'starter_magic';
  }
  if (pet.stats.physAtk >= pet.stats.magicAtk * 1.15 && (pet.stats.physAtk >= 1050 || (pet.stats.physAtk >= 850 && hasPhys))) {
    return 'starter_phys';
  }

  const turtleCap = bracket === 69 ? 320 : bracket === 89 ? 400 : 480;
  if (
    pet.stats.hp >= 3000 &&
    pet.stats.physAtk < 1050 &&
    pet.stats.magicAtk < 900 &&
    (hasSkill('迟钝') || (pet.stats.speed <= turtleCap && (pet.stats.hp >= 3500 || pet.stats.physDef >= 1200)))
  ) {
    return 'turtle_revive';
  }

  const minSpeedSupport = Math.max(bracket === 69 ? 650 : bracket === 89 ? 850 : 1050, ownerSpeed * 0.8);
  if (
    pet.stats.hp >= 2800 &&
    pet.stats.speed >= minSpeedSupport &&
    pet.stats.physAtk < 1200 &&
    pet.stats.magicAtk < 1000
  ) {
    return 'speed_support';
  }

  if (petHasAntiGhostOrDetect(pet)) {
    return 'anti_ghost';
  }
  return 'other';
}

export interface PetOrnamentAuditContext {
  /** Whether this pet is covered by a 3-piece ornament mount whose warebeastList was cleared by CBG */
  cbgUnboundMountCovered?: boolean;
}

/**
 * Computes CBG mount-ornament coverage across a snapshot's combat pets.
 * CBG clears `mount.warebeastList` upon listing, leaving `pet.ornaments = []` even when the
 * account owns multiple mounts with 3-piece ornaments (each mount controls up to 2 pets).
 */
export function computeCbgMountOrnamentCoverage(
  snapshot: CharacterSnapshot,
  combatPets: PetItem[],
): {
  coveredPetIds: Set<string>;
  incompleteMounts: Array<{ name: string; skill?: string; current: number; missing: number }>;
} {
  const coveredPetIds = new Set<string>();
  const mounts = snapshot.mounts ?? [];
  const incompleteMounts: Array<{ name: string; skill?: string; current: number; missing: number }> = [];

  for (const m of mounts) {
    const count = m.ornaments?.length ?? 0;
    if (count > 0 && count < 3) {
      incompleteMounts.push({
        name: m.name,
        skill: m.skill,
        current: count,
        missing: 3 - count,
      });
    }
  }

  const hasCbgUnboundMounts =
    mounts.length > 0 &&
    mounts.every((m) => (m.controlledPetIds?.length ?? 0) === 0);

  if (!hasCbgUnboundMounts) {
    return { coveredPetIds, incompleteMounts };
  }

  const fullMountsCount = mounts.filter((m) => (m.ornaments?.length ?? 0) >= 3).length;
  const totalSlots = fullMountsCount * 2;
  if (totalSlots <= 0) {
    return { coveredPetIds, incompleteMounts };
  }

  // Pets already carrying `ornamentSetEffect` (mount_skill_id) consume slots first
  const petsWithEffect = combatPets.filter(
    (p) => (p.ornaments?.length ?? 0) < 3 && Boolean(p.ornamentSetEffect?.trim()),
  );
  for (const p of petsWithEffect) {
    coveredPetIds.add(p.id);
  }

  let remainingSlots = Math.max(0, totalSlots - petsWithEffect.length);
  // Allocate remaining mount control slots to highest-level / highest-score combat pets first
  const uncoveredPets = combatPets
    .filter((p) => (p.ornaments?.length ?? 0) < 3 && !coveredPetIds.has(p.id))
    .sort((a, b) => (b.level - a.level) || ((b.score ?? 0) - (a.score ?? 0)));

  for (const p of uncoveredPets) {
    if (remainingSlots <= 0) break;
    coveredPetIds.add(p.id);
    remainingSlots -= 1;
  }

  return { coveredPetIds, incompleteMounts };
}

export interface PetDefectSummary {
  ownerName: string;
  ownerId: string;
  petName: string;
  roleTag: PetRoleTag;
  missingEquipSlots: number;
  missingHighNeidan: boolean;
  lowLevelHighNeidan?: { name: string; level: number };
  lowLevelLowNeidans: Array<{ name: string; level: number }>;
  missingLowNeidanSlots: number;
  missingOrnaments: number;
  wastedSkills: string[];
}

export function auditPetDefects(
  pet: PetItem,
  ownerId: string,
  ownerName: string,
  ownerSpeed: number,
  bracket: LevelBracket,
  ornamentCtx?: PetOrnamentAuditContext,
): PetDefectSummary {
  const roleTag = classifyPetRole(pet, ownerSpeed, bracket);
  const missingEquipSlots = Math.max(0, 3 - (pet.equipments?.length ?? 0));
  const hasActiveMountEffect = Boolean(pet.ornamentSetEffect?.trim());
  const missingOrnaments =
    (pet.ornaments?.length ?? 0) >= 3 ||
    hasActiveMountEffect ||
    ornamentCtx?.cbgUnboundMountCovered
      ? 0
      : Math.max(0, 3 - (pet.ornaments?.length ?? 0));

  const highNeidans = (pet.neidan ?? []).filter((n) => n.tier === 'high');
  const lowNeidans = (pet.neidan ?? []).filter((n) => n.tier === 'low');

  const missingHighNeidan = highNeidans.length === 0;
  const primaryHigh = highNeidans[0];
  const lowLevelHighNeidan =
    primaryHigh && primaryHigh.level < (primaryHigh.maxLevel ?? 5)
      ? { name: primaryHigh.name, level: primaryHigh.level }
      : undefined;

  const lowLevelLowNeidans = lowNeidans
    .filter((n) => n.level < (n.maxLevel ?? 5))
    .map((n) => ({ name: n.name, level: n.level }));

  const targetLowSlots = bracket === 69 ? 3 : 4;
  const missingLowNeidanSlots = Math.max(0, targetLowSlots - lowNeidans.length);

  // Detect obvious wasted skills (e.g., magic damage skill on a physical pet)
  const wastedSkills: string[] = [];
  if (roleTag === 'starter_phys' || roleTag === 'flash_phys') {
    for (const sk of pet.skills) {
      if (['法术波动', '法术连击', '法术暴击', '魔之心'].some((k) => sk.name.includes(k))) {
        wastedSkills.push(sk.name);
      }
    }
  } else if (roleTag === 'starter_magic' || roleTag === 'flash_magic') {
    for (const sk of pet.skills) {
      if (['高级必杀', '高级连击', '高级偷袭', '高级吸血'].some((k) => sk.name.includes(k))) {
        wastedSkills.push(sk.name);
      }
    }
  }

  return {
    ownerName,
    ownerId,
    petName: pet.name,
    roleTag,
    missingEquipSlots,
    missingHighNeidan,
    lowLevelHighNeidan,
    lowLevelLowNeidans,
    missingLowNeidanSlots,
    missingOrnaments,
    wastedSkills,
  };
}

// ============================================================================
// 2. Speed-Chain & Anti-乱敏 Check
// ============================================================================

function getMemberSpeedPriority(
  member: ResolvedSquadMember,
  bracket: LevelBracket,
  rules: NormalizedEngineRules,
): { priority: number; roleLabel: string; isTurtle: boolean } {
  const bracketRule = rules.brackets[bracket] ?? rules.brackets[89];
  const speed = member.snapshot.panel.speed;
  const isTurtle =
    (member.role === 'magic' || member.role === 'support') &&
    (speed <= bracketRule.turtleSpeedThreshold || member.displayName.includes('龟速'));

  if (isTurtle) {
    return { priority: 50, roleLabel: `龟速(${roleToZh(member.role)})`, isTurtle: true };
  }

  const sectRule = rules.sects[member.sect];
  if (sectRule && sectRule.role === member.role) {
    return {
      priority: sectRule.speedPriority,
      roleLabel: `${roleToZh(member.role)}·${member.sect}`,
      isTurtle: false,
    };
  }

  const roleDefaults: Record<RoleArchetype, number> = {
    seal: 12,
    support: 22,
    physical: 32,
    magic: 42,
  };
  return {
    priority: roleDefaults[member.role],
    roleLabel: `${roleToZh(member.role)}·${member.sect}`,
    isTurtle: false,
  };
}

function validateSpeedPair(
  fasterName: string,
  slowerName: string,
  fasterSpeed: number,
  slowerSpeed: number,
  isPetToOwner: boolean,
  rules: NormalizedEngineRules,
): SpeedPairValidation {
  const safeGap = rules.safeSpeedGapPercent; // 10%
  const warnGap = rules.warnSpeedGapPercent; // 5%
  const agiPerSpeed = rules.agilityToSpeed; // 1.5

  const safeDivisor = Math.max(1, slowerSpeed);
  const ratio = round2(fasterSpeed / safeDivisor);
  const gapPercent = round2(((fasterSpeed - slowerSpeed) / safeDivisor) * 100);

  // Target speed for >= 10% safe gap against ±5% fluctuation (1.05 / 0.95 ≈ 1.1053 -> >= 10%)
  const targetFasterSpeed = Math.ceil(slowerSpeed * (1 + safeGap / 100));
  const speedNeeded = Math.max(0, targetFasterSpeed - fasterSpeed);
  const agiNeeded = Math.max(1, Math.ceil(speedNeeded / agiPerSpeed));
  const blackGemLevelsEquivalent = Math.max(1, Math.ceil(speedNeeded / 8));

  let status: SpeedPairValidation['status'];
  let advice: string;

  if (gapPercent < 0) {
    status = 'inverted';
    if (isPetToOwner) {
      advice =
        `【配速倒挂】配速宠「${fasterName}」(${fasterSpeed})慢于主人「${slowerName}」(${slowerSpeed})，无法先手解封/顶血！` +
        `需提速至少+${speedNeeded}速至${targetFasterSpeed}+（优先免费调整宠物敏捷加点或更换高速宠物项圈/速度内丹矫健）。`;
    } else {
      advice =
        `【严重速度倒挂】「${fasterName}」(${fasterSpeed})反而慢于应后手的「${slowerName}」(${slowerSpeed})！` +
        `【免费优先】先通过加点微调（1敏捷=1.5速度）：将「${fasterName}」加约${agiNeeded}点敏捷（+${Math.round(agiNeeded * agiPerSpeed)}速），` +
        `或将「${slowerName}」减少敏捷转体/耐，0金币拉开≥${safeGap}%安全速差，避免花大钱硬砸${blackGemLevelsEquivalent}段黑宝石。`;
    }
  } else if (gapPercent < warnGap) {
    status = 'risk_10pct';
    if (isPetToOwner) {
      advice =
        `【高危乱敏】配速宠「${fasterName}」仅快主人${gapPercent}%（<${warnGap}%），实战±5%速度波动极易乱敏卡不住！` +
        `建议宠物敏捷加点微调或补速+${speedNeeded}至${targetFasterSpeed}+（拉开≥${safeGap}%）。`;
    } else {
      advice =
        `【高危乱敏】「${fasterName}」与「${slowerName}」仅差${gapPercent}%（<${warnGap}%），实战±5%速度波动大概率乱敏！` +
        `【免费优先】洗/微调约${agiNeeded}点敏捷（1敏捷=1.5速度，+${speedNeeded}速至${targetFasterSpeed}+，或让「${slowerName}」减敏转耐/体），` +
        `0金币消除乱敏，远优于硬升${blackGemLevelsEquivalent}段黑宝石。`;
    }
  } else if (gapPercent < safeGap) {
    status = 'warn_5pct';
    if (isPetToOwner) {
      advice =
        `【轻度乱敏】配速宠「${fasterName}」快主人${gapPercent}%（5%~10%区间），极限±5%波动仍有乱敏可能；` +
        `建议通过宠物加点/坐骑纹饰补+${speedNeeded}速至${targetFasterSpeed}+以达到100%防乱敏。`;
    } else {
      advice =
        `【轻度乱敏风险】「${fasterName}」快「${slowerName}」${gapPercent}%（处于5%~10%波动临界区）；` +
        `【免费优先】微调约${agiNeeded}点敏捷（1敏捷=1.5速度，拉开+${speedNeeded}速至≥${safeGap}%）即可彻底杜绝乱敏，无需先砸黑宝石。`;
    }
  } else {
    status = 'safe';
    advice = `速度差+${gapPercent}%（≥${safeGap}%），实战±5%波动下完全安全不乱敏。`;
  }

  return {
    fasterName,
    slowerName,
    fasterSpeed,
    slowerSpeed,
    ratio,
    gapPercent,
    status,
    advice,
  };
}

export function evaluateSpeedChain(
  members: ResolvedSquadMember[],
  bracket: LevelBracket,
  rules: NormalizedEngineRules,
): SpeedChainCheck {
  if (members.length === 0) {
    return {
      orderedUnits: [],
      pairs: [],
      hasChaosRisk: false,
      summaryText: '队伍暂无已导入快照成员，无法进行配速链检测。',
    };
  }

  // Sort characters by expected role priority (封系 -> 辅助 -> 物理 -> 法系 -> 龟速), then speed descending within identical priority
  const rankedChars = members
    .map((m) => ({
      member: m,
      ...getMemberSpeedPriority(m, bracket, rules),
    }))
    .sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return b.member.snapshot.panel.speed - a.member.snapshot.panel.speed;
    });

  const orderedUnits: SpeedUnitNode[] = [];
  const pairs: SpeedPairValidation[] = [];
  const missingSpeedPetMembers: string[] = [];

  let rankCounter = 1;
  for (const rc of rankedChars) {
    const ownerSpeed = rc.member.snapshot.panel.speed;
    const combatPets = rc.member.snapshot.pets.filter((p) => isCombatReadyPet(p, bracket));

    // Find equipped / available speed_support pets for this member
    const speedPets = combatPets
      .filter((p) => classifyPetRole(p, ownerSpeed, bracket) === 'speed_support')
      .sort((a, b) => b.stats.speed - a.stats.speed);

    if (speedPets.length > 0) {
      const primarySpeedPet = speedPets[0];
      orderedUnits.push({
        id: `${rc.member.character.id}:pet:${primarySpeedPet.id}`,
        name: `${rc.member.displayName}·${primarySpeedPet.name}`,
        ownerName: rc.member.displayName,
        unitType: 'pet',
        role: '配速血宠',
        speed: primarySpeedPet.stats.speed,
        expectedRank: rankCounter++,
      });

      pairs.push(
        validateSpeedPair(
          `${rc.member.displayName}·${primarySpeedPet.name}(配速)`,
          rc.member.displayName,
          primarySpeedPet.stats.speed,
          ownerSpeed,
          true,
          rules,
        ),
      );
    } else if (rc.member.role === 'seal' || rc.member.role === 'support') {
      missingSpeedPetMembers.push(`${rc.member.displayName}(${rc.roleLabel},${ownerSpeed}速)`);
    }

    orderedUnits.push({
      id: rc.member.character.id,
      name: rc.member.displayName,
      unitType: 'character',
      role: rc.roleLabel,
      speed: ownerSpeed,
      expectedRank: rankCounter++,
    });
  }

  // Pairwise adjacent character speed chain checks
  for (let i = 0; i < rankedChars.length - 1; i += 1) {
    const faster = rankedChars[i];
    const slower = rankedChars[i + 1];
    pairs.push(
      validateSpeedPair(
        `${faster.member.displayName}(${faster.roleLabel})`,
        `${slower.member.displayName}(${slower.roleLabel})`,
        faster.member.snapshot.panel.speed,
        slower.member.snapshot.panel.speed,
        false,
        rules,
      ),
    );
  }

  // Also append turtle_revive pets at tail and verify they are slower than the slowest non-turtle or slowest char
  const slowestChar = rankedChars[rankedChars.length - 1];
  for (const rc of rankedChars) {
    const ownerSpeed = rc.member.snapshot.panel.speed;
    const turtlePets = rc.member.snapshot.pets
      .filter((p) => isCombatReadyPet(p, bracket) && classifyPetRole(p, ownerSpeed, bracket) === 'turtle_revive')
      .sort((a, b) => a.stats.speed - b.stats.speed);
    if (turtlePets.length > 0) {
      const slowestTurtle = turtlePets[0];
      orderedUnits.push({
        id: `${rc.member.character.id}:pet:${slowestTurtle.id}`,
        name: `${rc.member.displayName}·${slowestTurtle.name}`,
        ownerName: rc.member.displayName,
        unitType: 'pet',
        role: '龟速拉人宠',
        speed: slowestTurtle.stats.speed,
        expectedRank: rankCounter++,
      });
      if (slowestTurtle.stats.speed >= slowestChar.member.snapshot.panel.speed * 0.95) {
        pairs.push(
          validateSpeedPair(
            `${slowestChar.member.displayName}(队尾人物)`,
            `${rc.member.displayName}·${slowestTurtle.name}(龟速宠)`,
            slowestChar.member.snapshot.panel.speed,
            slowestTurtle.stats.speed,
            true,
            rules,
          ),
        );
      }
    }
  }

  const riskPairs = pairs.filter((p) => p.status !== 'safe');
  const invertedCount = riskPairs.filter((p) => p.status === 'inverted').length;
  const highRiskCount = riskPairs.filter((p) => p.status === 'risk_10pct').length;
  const warnCount = riskPairs.filter((p) => p.status === 'warn_5pct').length;
  const hasChaosRisk = riskPairs.length > 0;

  const summaryParts: string[] = [];
  const chainStr = rankedChars
    .map((rc) => `${rc.member.displayName}[${rc.roleLabel} ${rc.member.snapshot.panel.speed}]`)
    .join(' → ');
  summaryParts.push(`理想出手序：${chainStr}。`);

  if (!hasChaosRisk) {
    summaryParts.push('全队相邻速差及配速宠均≥10%，防乱敏状态健康。');
  } else {
    summaryParts.push(
      `检出 ${riskPairs.length} 处速度问题（倒挂${invertedCount}、高危乱敏${highRiskCount}、轻度预警${warnCount}），优先通过「免费加点微调(1敏捷=1.5速度)」修正，再考虑砸黑宝石。`,
    );
  }
  if (missingSpeedPetMembers.length > 0) {
    summaryParts.push(`缺少专属配速血宠的核心高速位：${missingSpeedPetMembers.join('、')}。`);
  }

  return {
    orderedUnits,
    pairs,
    hasChaosRisk,
    summaryText: summaryParts.join(' '),
  };
}

// ============================================================================
// 3. Stunt Coverage & Duplicate Check
// ============================================================================

export function evaluateStuntCoverage(
  members: ResolvedSquadMember[],
  goal: PlayGoal,
  rules: NormalizedEngineRules,
): StuntCoverageReport {
  const squadRoles = new Set(members.map((m) => m.role));
  const memberStuntInfo = members.map((m) => ({
    member: m,
    stunts: getEquippedStunts(m.snapshot),
    hasAngry: memberHasAngryBelt(m.snapshot),
  }));

  const items: StuntCoverageItem[] = [];
  const duplicates: string[] = [];
  const missingMandatory: string[] = [];
  const noAngryAlerts: string[] = [];
  const roleMismatches: string[] = [];

  for (const rule of rules.stunts) {
    const roleCondMet =
      !rule.onlyIfSquadHasRoles ||
      rule.onlyIfSquadHasRoles.some((r) => squadRoles.has(r));
    const requiredCount = roleCondMet ? (rule.requiredByGoal[goal] ?? 0) : 0;

    const matchedHolders: string[] = [];
    let hasAngryBeltHolder = false;

    for (const info of memberStuntInfo) {
      const matchedName = info.stunts.find((s) =>
        rule.aliases.some((alias) => s.includes(alias) || alias.includes(s)),
      );
      if (matchedName) {
        const tag = info.hasAngry ? `${info.member.displayName}(愤怒)` : `${info.member.displayName}(无愤怒)`;
        matchedHolders.push(tag);
        if (info.hasAngry) hasAngryBeltHolder = true;

        // Detect obvious role-mismatched stunts
        if (
          rule.key === '破血狂攻/弱点击破' &&
          info.member.role !== 'physical'
        ) {
          roleMismatches.push(`${info.member.displayName}(${roleToZh(info.member.role)})佩戴了物理特技${matchedName}`);
        }
      }
    }

    const actualCount = matchedHolders.length;
    let status: StuntCoverageItem['status'] = 'ok';
    if (actualCount < requiredCount) {
      status = 'missing';
      missingMandatory.push(`${rule.key}(缺${requiredCount - actualCount}个)`);
    } else if (actualCount > 0 && rule.isBigStunt && !hasAngryBeltHolder) {
      status = 'no_angry_belt';
      noAngryAlerts.push(`${rule.key}(持有者均无愤怒腰带, 需${rule.angerCost}怒难释放)`);
    }

    if (actualCount > rule.maxUsefulCount) {
      duplicates.push(
        `${rule.key} 重复携带 ${actualCount} 个（推荐上限${rule.maxUsefulCount}个，持有：${matchedHolders.join('、')}），可置换为队伍稀缺特技`,
      );
    }

    items.push({
      stunt: rule.key,
      requiredCount,
      actualCount,
      holders: matchedHolders,
      hasAngryBeltHolder,
      status,
    });
  }

  // Overall coverage percentage across mandatory items (requiredCount > 0)
  const mandatoryItems = items.filter((it) => it.requiredCount > 0);
  let overallCoveragePercent = 100;
  if (mandatoryItems.length > 0) {
    let earned = 0;
    for (const it of mandatoryItems) {
      if (it.status === 'ok') {
        earned += 1;
      } else if (it.status === 'no_angry_belt') {
        earned += 0.5;
      } else if (it.actualCount > 0) {
        earned += Math.min(1, it.actualCount / it.requiredCount) * 0.6;
      }
    }
    overallCoveragePercent = Math.round((earned / mandatoryItems.length) * 100);
  }

  const summaryParts: string[] = [
    `目标[${goal}]核心特技覆盖率 ${overallCoveragePercent}%（共检${members.length}人已穿戴装备）。`,
  ];
  if (missingMandatory.length > 0) {
    summaryParts.push(`缺失必带特技：${missingMandatory.join('、')}。`);
  }
  if (noAngryAlerts.length > 0) {
    summaryParts.push(`愤怒腰带告警：${noAngryAlerts.join('；')}。`);
  }
  if (duplicates.length > 0) {
    summaryParts.push(`重复浪费提醒：${duplicates.join('；')}。`);
  }
  if (roleMismatches.length > 0) {
    summaryParts.push(`门派错配：${roleMismatches.join('；')}。`);
  }
  if (missingMandatory.length === 0 && noAngryAlerts.length === 0 && duplicates.length === 0) {
    summaryParts.push('队伍核心特技搭配与愤怒腰带配置完整。');
  }

  return {
    goal,
    items,
    overallCoveragePercent,
    summaryText: summaryParts.join(' '),
  };
}

// ============================================================================
// 4. Pet Pool Coverage & Hardware Defect Audit
// ============================================================================

export interface PetPoolAuditExtended {
  report: PetPoolReport;
  defects: PetDefectSummary[];
}

export function evaluatePetPoolDetailed(
  members: ResolvedSquadMember[],
  goal: PlayGoal,
  bracket: LevelBracket,
  rules: NormalizedEngineRules,
): PetPoolAuditExtended {
  const memberCount = Math.max(1, members.length);
  const scaleFactor = memberCount / 5;
  const sealAndSupportCount = members.filter((m) => m.role === 'seal' || m.role === 'support').length;

  const bucketMap = new Map<PetRoleTag, PetPoolBucket>();
  for (const pr of rules.petPool) {
    const rawTarget = pr.targetByGoal[goal] ?? 0;
    let scaledTarget =
      rawTarget === 0
        ? 0
        : pr.roleTag === 'speed_support'
          ? Math.max(1, Math.min(rawTarget, Math.max(sealAndSupportCount, Math.ceil(rawTarget * scaleFactor))))
          : Math.max(1, Math.round(rawTarget * scaleFactor));

    if (memberCount === 1 && pr.roleTag === 'speed_support' && sealAndSupportCount === 0) {
      scaledTarget = 0;
    }

    bucketMap.set(pr.roleTag, {
      roleTag: pr.roleTag,
      label: pr.label,
      targetCount: scaledTarget,
      actualCount: 0,
      pets: [],
      status: 'ok',
    });
  }

  const defects: PetDefectSummary[] = [];
  let totalCombatPets = 0;

  for (const m of members) {
    const ownerSpeed = m.snapshot.panel.speed;
    const combatPets = m.snapshot.pets.filter((p) => isCombatReadyPet(p, bracket));
    const mountOrnamentCoverage = computeCbgMountOrnamentCoverage(m.snapshot, combatPets);
    for (const pet of combatPets) {
      totalCombatPets += 1;
      const roleTag = classifyPetRole(pet, ownerSpeed, bracket);
      const petEntry = {
        ownerName: m.displayName,
        petName: pet.name,
        speed: pet.stats.speed,
        score: pet.score,
      };

      const primaryBucket = bucketMap.get(roleTag);
      if (primaryBucket) {
        primaryBucket.actualCount += 1;
        primaryBucket.pets.push(petEntry);
      }

      // A combat pet carrying 驱鬼/感知 also counts toward anti_ghost functional coverage
      if (roleTag !== 'anti_ghost' && petHasAntiGhostOrDetect(pet)) {
        const antiGhostBucket = bucketMap.get('anti_ghost');
        if (antiGhostBucket) {
          antiGhostBucket.actualCount += 1;
          antiGhostBucket.pets.push(petEntry);
        }
      }

      const defect = auditPetDefects(pet, m.character.id, m.displayName, ownerSpeed, bracket, {
        cbgUnboundMountCovered: mountOrnamentCoverage.coveredPetIds.has(pet.id),
      });
      if (
        defect.missingEquipSlots > 0 ||
        defect.missingHighNeidan ||
        defect.lowLevelHighNeidan ||
        defect.lowLevelLowNeidans.length > 0 ||
        defect.missingLowNeidanSlots > 0 ||
        defect.missingOrnaments > 0 ||
        defect.wastedSkills.length > 0
      ) {
        defects.push(defect);
      }
    }
  }

  const buckets: PetPoolBucket[] = [];
  const shortages: string[] = [];
  for (const bucket of bucketMap.values()) {
    // Include buckets that either have target > 0 or actually have pets
    if (bucket.targetCount === 0 && bucket.actualCount === 0) continue;
    if (bucket.actualCount < bucket.targetCount) {
      bucket.status = 'shortage';
      shortages.push(`${bucket.label}(现有${bucket.actualCount}/目标${bucket.targetCount})`);
    } else if (bucket.targetCount > 0 && bucket.actualCount > bucket.targetCount + Math.max(2, Math.ceil(memberCount * 0.6))) {
      bucket.status = 'excess';
    } else {
      bucket.status = 'ok';
    }
    buckets.push(bucket);
  }

  const equipGapCount = defects.filter((d) => d.missingEquipSlots > 0).length;
  const highNeidanGapCount = defects.filter((d) => d.missingHighNeidan || d.lowLevelHighNeidan).length;
  const lowNeidanGapCount = defects.filter((d) => d.lowLevelLowNeidans.length > 0 || d.missingLowNeidanSlots > 0).length;
  const ornamentGapCount = defects.filter((d) => d.missingOrnaments > 0).length;

  const summaryParts: string[] = [
    `全队有效参战召唤灵共 ${totalCombatPets} 只（已自动过滤低级胚子/野生宠）。`,
  ];
  if (shortages.length > 0) {
    summaryParts.push(`功能池缺口：${shortages.join('、')}。`);
  } else {
    summaryParts.push('各类核心功能召唤灵数量已达标。');
  }

  const fixNotes: string[] = [];
  if (equipGapCount > 0) fixNotes.push(`${equipGapCount}只缺宠装空槽`);
  if (lowNeidanGapCount > 0) fixNotes.push(`${lowNeidanGapCount}只低级内丹未满5层(极低成本立升)`);
  if (highNeidanGapCount > 0) fixNotes.push(`${highNeidanGapCount}只高级内丹缺失或未满5层`);
  if (ornamentGapCount > 0) fixNotes.push(`${ornamentGapCount}只未打满3件纹饰`);
  if (fixNotes.length > 0) {
    summaryParts.push(`低成本细节补强点：${fixNotes.join('、')}。`);
  }

  return {
    report: {
      goal,
      buckets,
      summaryText: summaryParts.join(' '),
    },
    defects,
  };
}

export function evaluatePetPool(
  members: ResolvedSquadMember[],
  goal: PlayGoal,
  bracket: LevelBracket,
  rules: NormalizedEngineRules,
): PetPoolReport {
  return evaluatePetPoolDetailed(members, goal, bracket, rules).report;
}
