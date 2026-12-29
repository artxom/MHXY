import type {
  CharacterSnapshot,
  EquipmentItem,
  EquipmentSlot,
  GemSlot,
  SnapshotDiff,
} from '../../../src/shared/types';

const EQUIP_SLOTS: EquipmentSlot[] = [
  'weapon',
  'helmet',
  'necklace',
  'armor',
  'belt',
  'boots',
];

const SLOT_LABELS: Record<EquipmentSlot, string> = {
  weapon: '武器',
  helmet: '头盔',
  necklace: '项链',
  armor: '衣服',
  belt: '腰带',
  boots: '鞋子',
};

function formatGemSlot(gem?: GemSlot): string {
  if (!gem || !gem.gemType || gem.level <= 0) {
    return '空';
  }
  return `${gem.level}级${gem.gemType}`;
}

function getEquippedBySlot(
  snapshot: CharacterSnapshot,
): Partial<Record<EquipmentSlot, EquipmentItem>> {
  const map: Partial<Record<EquipmentSlot, EquipmentItem>> = {};
  for (const eq of snapshot.equipments) {
    if (eq.equipped && !map[eq.slot]) {
      map[eq.slot] = eq;
    }
  }
  return map;
}

function sortedKeyValueString(record?: Record<string, number>): string {
  if (!record) return '';
  return Object.entries(record)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}:${v}`)
    .join(',');
}

export function computeSnapshotDiff(
  from: CharacterSnapshot,
  to: CharacterSnapshot,
): SnapshotDiff {
  const fromTime = Date.parse(from.capturedAt);
  const toTime = Date.parse(to.capturedAt);
  const capturedDeltaHours =
    Number.isFinite(fromTime) && Number.isFinite(toTime)
      ? Number(((toTime - fromTime) / 3600000).toFixed(2))
      : 0;

  // 1. Numeric stat & panel deltas
  const statPairs: Array<[string, number, number]> = [
    ['score', from.basic.score, to.basic.score],
    ['priceRmb', from.basic.priceRmb, to.basic.priceRmb],
    ['level', from.basic.level, to.basic.level],
    ['hp', from.panel.hp, to.panel.hp],
    ['mp', from.panel.mp, to.panel.mp],
    ['physAtk', from.panel.physAtk, to.panel.physAtk],
    ['physDef', from.panel.physDef, to.panel.physDef],
    ['magicAtk', from.panel.magicAtk, to.panel.magicAtk],
    ['magicDef', from.panel.magicDef, to.panel.magicDef],
    ['speed', from.panel.speed, to.panel.speed],
    ['healPower', from.panel.healPower ?? 0, to.panel.healPower ?? 0],
    ['sealHit', from.panel.sealHit ?? 0, to.panel.sealHit ?? 0],
    ['sealResist', from.panel.sealResist ?? 0, to.panel.sealResist ?? 0],
    ['physCrit', from.panel.physCrit ?? 0, to.panel.physCrit ?? 0],
    ['magicCrit', from.panel.magicCrit ?? 0, to.panel.magicCrit ?? 0],
    ['potentialFruits', from.potentials.totalFruits, to.potentials.totalFruits],
    ['meridianNodes', from.meridians.unlockedNodes, to.meridians.unlockedNodes],
  ];

  const statDeltas: SnapshotDiff['statDeltas'] = {};
  for (const [key, before, after] of statPairs) {
    const delta = Number((after - before).toFixed(2));
    if (delta !== 0) {
      statDeltas[key] = { before, after, delta };
    }
  }

  // 2. Dual gem slot & equipped gear changes
  const fromEquipMap = getEquippedBySlot(from);
  const toEquipMap = getEquippedBySlot(to);
  const gemChanges: SnapshotDiff['gemChanges'] = [];
  const equipmentChanges: SnapshotDiff['equipmentChanges'] = [];

  for (const slot of EQUIP_SLOTS) {
    const beforeEq = fromEquipMap[slot];
    const afterEq = toEquipMap[slot];

    for (const slotIndex of [1, 2] as const) {
      const beforeGem = beforeEq?.gems?.[slotIndex - 1];
      const afterGem = afterEq?.gems?.[slotIndex - 1];
      const beforeStr = formatGemSlot(beforeGem);
      const afterStr = formatGemSlot(afterGem);
      if (beforeStr !== afterStr) {
        gemChanges.push({
          slot,
          slotIndex,
          before: beforeStr,
          after: afterStr,
        });
      }
    }

    if (!beforeEq && afterEq) {
      equipmentChanges.push({
        slot,
        summary: `新增穿戴 ${afterEq.level}级 ${afterEq.name}`,
      });
    } else if (beforeEq && !afterEq) {
      equipmentChanges.push({
        slot,
        summary: `卸下 ${beforeEq.level}级 ${beforeEq.name}`,
      });
    } else if (beforeEq && afterEq) {
      const diffs: string[] = [];
      if (beforeEq.name !== afterEq.name || beforeEq.level !== afterEq.level) {
        diffs.push(
          `更换装备: ${beforeEq.level}级${beforeEq.name} -> ${afterEq.level}级${afterEq.name}`,
        );
      }
      const beforeStunts = [...beforeEq.stunts].sort().join(',');
      const afterStunts = [...afterEq.stunts].sort().join(',');
      if (beforeStunts !== afterStunts) {
        diffs.push(`特技: [${beforeStunts || '无'}] -> [${afterStunts || '无'}]`);
      }
      const beforeFx = [...beforeEq.specialEffects].sort().join(',');
      const afterFx = [...afterEq.specialEffects].sort().join(',');
      if (beforeFx !== afterFx) {
        diffs.push(`特效: [${beforeFx || '无'}] -> [${afterFx || '无'}]`);
      }
      if (
        sortedKeyValueString(beforeEq.meltStats) !==
        sortedKeyValueString(afterEq.meltStats)
      ) {
        diffs.push('熔炼属性变化');
      }
      if ((beforeEq.qiling?.setName ?? '') !== (afterEq.qiling?.setName ?? '')) {
        diffs.push(
          `器灵: ${beforeEq.qiling?.setName ?? '无'} -> ${afterEq.qiling?.setName ?? '无'}`,
        );
      }
      if (diffs.length > 0) {
        equipmentChanges.push({
          slot,
          summary: `${SLOT_LABELS[slot]}: ${diffs.join('；')}`,
        });
      }
    }
  }

  // 3. Cultivation changes (8 tracks)
  const cultTracks: Array<[string, number, number]> = [
    ['character.attack', from.cultivation.character.attack, to.cultivation.character.attack],
    ['character.physDef', from.cultivation.character.physDef, to.cultivation.character.physDef],
    ['character.magicDef', from.cultivation.character.magicDef, to.cultivation.character.magicDef],
    ['character.antiSeal', from.cultivation.character.antiSeal, to.cultivation.character.antiSeal],
    ['pet.attack', from.cultivation.pet.attack, to.cultivation.pet.attack],
    ['pet.physDef', from.cultivation.pet.physDef, to.cultivation.pet.physDef],
    ['pet.magicDef', from.cultivation.pet.magicDef, to.cultivation.pet.magicDef],
    ['pet.antiSeal', from.cultivation.pet.antiSeal, to.cultivation.pet.antiSeal],
  ];
  const cultivationChanges: SnapshotDiff['cultivationChanges'] = [];
  for (const [key, before, after] of cultTracks) {
    if (before !== after) {
      cultivationChanges.push({ key, before, after });
    }
  }

  // 4. Pet changes
  const petChanges: SnapshotDiff['petChanges'] = [];
  const fromPetById = new Map(from.pets.map((p) => [p.id || `${p.name}:${p.species}`, p]));
  const toPetById = new Map(to.pets.map((p) => [p.id || `${p.name}:${p.species}`, p]));

  for (const [key, pet] of toPetById) {
    const prev = fromPetById.get(key);
    if (!prev) {
      petChanges.push({
        name: pet.name,
        change: 'added',
        summary: `新增 ${pet.species} (评分 ${pet.score ?? '-'}, 速度 ${pet.stats.speed})`,
      });
    } else {
      const notes: string[] = [];
      if ((prev.score ?? 0) !== (pet.score ?? 0)) {
        notes.push(`评分 ${prev.score ?? 0}->${pet.score ?? 0}`);
      }
      if (prev.stats.speed !== pet.stats.speed) {
        notes.push(`速度 ${prev.stats.speed}->${pet.stats.speed}`);
      }
      if (prev.skills.length !== pet.skills.length) {
        notes.push(`技能数 ${prev.skills.length}->${pet.skills.length}`);
      }
      if (prev.neidan.length !== pet.neidan.length) {
        notes.push(`内丹数 ${prev.neidan.length}->${pet.neidan.length}`);
      }
      if (prev.equipments.length !== pet.equipments.length) {
        notes.push(`宠装数 ${prev.equipments.length}->${pet.equipments.length}`);
      }
      if (notes.length > 0) {
        petChanges.push({
          name: pet.name,
          change: 'updated',
          summary: notes.join('，'),
        });
      }
    }
  }

  for (const [key, prev] of fromPetById) {
    if (!toPetById.has(key)) {
      petChanges.push({
        name: prev.name,
        change: 'removed',
        summary: `移除 ${prev.species} (评分 ${prev.score ?? '-'})`,
      });
    }
  }

  // 5. Subsystem summaries (Fabao / Qiling / StarChart / Lunhui)
  const subsystemNotes: string[] = [];
  const fromQilingSet = `${from.qiling.activeSetName ?? '无'}(${from.qiling.activePieceCount}件)`;
  const toQilingSet = `${to.qiling.activeSetName ?? '无'}(${to.qiling.activePieceCount}件)`;
  if (fromQilingSet !== toQilingSet) {
    subsystemNotes.push(`器灵套装: ${fromQilingSet} -> ${toQilingSet}`);
  }
  const fromStar = `${from.starChart.activeSkillName ?? '无'}(${from.starChart.xingyins.filter((x) => x.equipped !== false).length}印)`;
  const toStar = `${to.starChart.activeSkillName ?? '无'}(${to.starChart.xingyins.filter((x) => x.equipped !== false).length}印)`;
  if (fromStar !== toStar) {
    subsystemNotes.push(`星盘/星印: ${fromStar} -> ${toStar}`);
  }
  const fromLunhuiCount = from.lunhui.filter((l) => l.equipped !== false).length;
  const toLunhuiCount = to.lunhui.filter((l) => l.equipped !== false).length;
  if (fromLunhuiCount !== toLunhuiCount) {
    subsystemNotes.push(`轮回令数量: ${fromLunhuiCount} -> ${toLunhuiCount}`);
  }
  const fromFabaoMap = new Map(from.fabao.map((f) => [f.name, f]));
  const fabaoDiffs: string[] = [];
  for (const f of to.fabao) {
    const prev = fromFabaoMap.get(f.name);
    if (!prev) {
      fabaoDiffs.push(`新增${f.name}(${f.level}级)`);
    } else if (prev.level !== f.level || prev.sixiang !== f.sixiang) {
      fabaoDiffs.push(
        `${f.name} ${prev.level}级/${prev.sixiang}->${f.level}级/${f.sixiang}`,
      );
    }
  }
  if (fabaoDiffs.length > 0) {
    subsystemNotes.push(`法宝变化: ${fabaoDiffs.slice(0, 6).join('；')}`);
  }

  const currencyDeltas = {
    silver: to.currency.silver - from.currency.silver,
    gold: to.currency.gold - from.currency.gold,
  };

  // 6. Concise human-readable Chinese summary
  const summaryParts: string[] = [];
  if (statDeltas.score) {
    summaryParts.push(
      `综合评分 ${statDeltas.score.before} -> ${statDeltas.score.after} (${statDeltas.score.delta > 0 ? '+' : ''}${statDeltas.score.delta})`,
    );
  }
  if (statDeltas.speed) {
    summaryParts.push(
      `速度 ${statDeltas.speed.before} -> ${statDeltas.speed.after} (${statDeltas.speed.delta > 0 ? '+' : ''}${statDeltas.speed.delta})`,
    );
  }
  if (currencyDeltas.silver !== 0 || currencyDeltas.gold !== 0) {
    summaryParts.push(
      `货币变化: 银币 ${currencyDeltas.silver >= 0 ? '+' : ''}${currencyDeltas.silver}, 金币 ${currencyDeltas.gold >= 0 ? '+' : ''}${currencyDeltas.gold}`,
    );
  }
  if (gemChanges.length > 0) {
    summaryParts.push(
      `宝石变化 ${gemChanges.length} 孔 (${gemChanges
        .slice(0, 4)
        .map((g) => `${SLOT_LABELS[g.slot]}#${g.slotIndex}:${g.before}->${g.after}`)
        .join('，')})`,
    );
  }
  if (equipmentChanges.length > 0) {
    summaryParts.push(`装备变化 ${equipmentChanges.length} 件`);
  }
  if (cultivationChanges.length > 0) {
    summaryParts.push(`修炼变化 ${cultivationChanges.length} 项`);
  }
  if (petChanges.length > 0) {
    summaryParts.push(`召唤灵变化 ${petChanges.length} 只`);
  }
  if (subsystemNotes.length > 0) {
    summaryParts.push(...subsystemNotes);
  }

  return {
    fromSnapshotId: from.id,
    toSnapshotId: to.id,
    characterId: to.characterId,
    capturedDeltaHours,
    statDeltas,
    gemChanges,
    equipmentChanges,
    cultivationChanges,
    petChanges,
    currencyDeltas,
    summaryText:
      summaryParts.length > 0 ? summaryParts.join('；') : '两个快照核心数据无显著变化',
  };
}
