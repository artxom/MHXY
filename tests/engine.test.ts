import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type {
  CharacterRecord,
  CharacterSnapshot,
  EquipmentItem,
  PetItem,
  ServerPrices,
  SquadRecord,
} from '@shared/types';
import {
  createEngineService,
  DEFAULT_SERVER_PRICES,
  type EngineDataProvider,
  type EngineLogCalculationInput,
} from '../electron/services/engine';
import type { StorageInternalApi } from '../electron/services/storage/internal-api';

// ============================================================================
// Test Fixtures & In-Memory Mock EngineDataProvider
// ============================================================================

const REPO_ROOT = path.resolve(__dirname, '..');
const CBG_SAMPLE_PATH = path.join(REPO_ROOT, 'fixtures', 'cbg-sample.json');
const REAL_CBG_SNAPSHOT: CharacterSnapshot = JSON.parse(
  fs.readFileSync(CBG_SAMPLE_PATH, 'utf8'),
);

function loadRealSyncWorkspace(): {
  rules: Record<string, unknown>;
  prices: ServerPrices;
} {
  const rulesDir = path.join(REPO_ROOT, 'sync-workspace', 'rules');
  const rules: Record<string, unknown> = {};
  if (fs.existsSync(rulesDir)) {
    for (const file of fs.readdirSync(rulesDir)) {
      if (!file.endsWith('.json')) continue;
      const key = file.replace(/\.json$/, '');
      rules[key] = JSON.parse(fs.readFileSync(path.join(rulesDir, file), 'utf8'));
    }
  }
  const pricePath = path.join(REPO_ROOT, 'sync-workspace', 'prices', 'default-server.json');
  const prices: ServerPrices = fs.existsSync(pricePath)
    ? JSON.parse(fs.readFileSync(pricePath, 'utf8'))
    : DEFAULT_SERVER_PRICES;
  return { rules, prices };
}

interface MockStore {
  squads: Map<string, SquadRecord>;
  characters: Map<string, CharacterRecord>;
  snapshots: Map<string, CharacterSnapshot>;
  latestByChar: Map<string, CharacterSnapshot>;
  rules: Record<string, unknown>;
  prices: ServerPrices;
  logs: EngineLogCalculationInput[];
}

function createMockProvider(opts?: {
  rules?: Record<string, unknown>;
  prices?: ServerPrices;
}): { provider: EngineDataProvider; store: MockStore } {
  const store: MockStore = {
    squads: new Map(),
    characters: new Map(),
    snapshots: new Map(),
    latestByChar: new Map(),
    rules: opts?.rules ?? {},
    prices: opts?.prices ?? DEFAULT_SERVER_PRICES,
    logs: [],
  };

  const provider: EngineDataProvider = {
    squad: {
      get: vi.fn(async (id: string) => store.squads.get(id) ?? null),
    },
    character: {
      get: vi.fn(async (id: string) => store.characters.get(id) ?? null),
    },
    getLatestSnapshot: vi.fn(async (charId: string) => store.latestByChar.get(charId) ?? null),
    getSnapshotById: vi.fn(async (snapId: string) => store.snapshots.get(snapId) ?? null),
    getSquadMemberSnapshots: vi.fn(async (squadId: string) => {
      const sq = store.squads.get(squadId);
      if (!sq) return [];
      const result: Array<{ character: CharacterRecord; snapshot: CharacterSnapshot }> = [];
      for (const memberId of sq.memberIds) {
        const char = store.characters.get(memberId);
        const snap = store.latestByChar.get(memberId);
        if (char && snap) {
          result.push({ character: char, snapshot: snap });
        }
      }
      return result;
    }),
    getLoadedRules: vi.fn(() => store.rules),
    workspace: {
      getPrices: vi.fn(async () => store.prices),
    },
    logCalculation: vi.fn(async (entry: EngineLogCalculationInput) => {
      store.logs.push(entry);
      return `log_${store.logs.length}`;
    }),
  };

  return { provider, store };
}

function registerChar(
  store: MockStore,
  snapshot: CharacterSnapshot,
  opts?: { squadId?: string | null; isCandidate?: boolean; alias?: string },
): CharacterRecord {
  const record: CharacterRecord = {
    id: snapshot.characterId,
    squadId: opts?.squadId ?? null,
    alias: opts?.alias,
    isCandidate: opts?.isCandidate ?? false,
    latestSnapshotId: snapshot.id,
    createdAt: snapshot.capturedAt,
    updatedAt: snapshot.capturedAt,
  };
  store.characters.set(record.id, record);
  store.snapshots.set(snapshot.id, snapshot);
  store.latestByChar.set(record.id, snapshot);
  return record;
}

function makeEquip(
  slot: EquipmentItem['slot'],
  name: string,
  level: number,
  g1: [string | null, number],
  g2: [string | null, number],
  extras?: Partial<EquipmentItem>,
): EquipmentItem {
  return {
    id: `eq_${slot}_${name}`,
    slot,
    name,
    level,
    specialEffects: extras?.specialEffects ?? [],
    stunts: extras?.stunts ?? [],
    hasAngry: extras?.hasAngry ?? false,
    isSimple: extras?.isSimple ?? false,
    baseStats: extras?.baseStats ?? { 物理防御: 100 },
    meltStats: extras?.meltStats ?? { 物理防御: 12 },
    gems: [
      { slotIndex: 1, gemType: g1[0], level: g1[1] },
      { slotIndex: 2, gemType: g2[0], level: g2[1] },
    ],
    equipped: extras?.equipped ?? true,
  };
}

function makePet(
  id: string,
  name: string,
  role: PetItem['inferredRole'],
  speed: number,
  overrides?: Partial<PetItem>,
): PetItem {
  return {
    id,
    name,
    species: name,
    level: 99,
    score: 3600,
    inferredRole: role,
    stats: {
      hp: role === 'speed_support' || role === 'turtle_revive' ? 6200 : 3200,
      physAtk: role === 'starter_phys' ? 1680 : 400,
      physDef: 850,
      magicAtk: role === 'starter_magic' ? 1580 : 400,
      magicDef: 780,
      speed,
    },
    aptitudes: { attack: 1500, defense: 1300, hp: 4800, magic: 2600, speed: 1350, growth: 1.24 },
    skills: overrides?.skills ?? [
      { name: '高级神佑复生', isAdvanced: true },
      { name: '高级强壮', isAdvanced: true },
      { name: '高级必杀', isAdvanced: true },
      { name: '高级连击', isAdvanced: true },
    ],
    neidan: overrides?.neidan ?? [
      { name: '腾挪劲', tier: 'high', level: 5 },
      { name: '矫健', tier: 'low', level: 5 },
      { name: '静岳', tier: 'low', level: 5 },
      { name: '迅敏', tier: 'low', level: 5 },
      { name: '狂怒', tier: 'low', level: 5 },
    ],
    equipments: overrides?.equipments ?? [
      { slot: 'bracer', name: '护腕', stats: { 物理伤害: 30 } },
      { slot: 'collar', name: '项圈', stats: { 速度: 35 } },
      { slot: 'armor', name: '铠甲', stats: { 物理防御: 60 } },
    ],
    ornaments: overrides?.ornaments ?? [
      { name: '红纹', color: 'red', stats: { 气血: 40 } },
      { name: '黄纹', color: 'yellow', stats: { 物理防御: 12 } },
      { name: '蓝纹', color: 'blue', stats: { 速度: 10 } },
    ],
    ...overrides,
  };
}

function makeSyntheticMember(opts: {
  id: string;
  name: string;
  sect: string;
  role: CharacterSnapshot['basic']['role'];
  speed: number;
  silver: number;
  gold: number;
  priceRmb?: number;
  score?: number;
  equipments: EquipmentItem[];
  pets: PetItem[];
  cultivation?: Partial<CharacterSnapshot['cultivation']['character']>;
  qilingCount?: 0 | 2 | 4 | 6;
}): CharacterSnapshot {
  const cultChar = {
    attack: opts.cultivation?.attack ?? 20,
    physDef: opts.cultivation?.physDef ?? 20,
    magicDef: opts.cultivation?.magicDef ?? 20,
    antiSeal: opts.cultivation?.antiSeal ?? 20,
  };
  return {
    id: `snap_${opts.id}`,
    characterId: opts.id,
    capturedAt: '2026-12-26T05:00:00Z',
    sourceType: 'manual_edit',
    basic: {
      name: opts.name,
      serverId: '832',
      serverName: '测试区',
      ordersn: `order_${opts.id}`,
      cbgUrl: `https://my.cbg.163.com/cgi/mweb/equip/832/order_${opts.id}`,
      sect: opts.sect,
      role: opts.role,
      level: 89,
      bracket: 89,
      score: opts.score ?? 44000,
      priceRmb: opts.priceRmb ?? 4500,
    },
    currency: {
      silver: opts.silver,
      gold: opts.gold,
    },
    panel: {
      hp: 4600,
      mp: 2200,
      physAtk: opts.role === 'physical' ? 2350 : 800,
      physDef: 1750,
      magicAtk: opts.role === 'magic' ? 1820 : 600,
      magicDef: 1250,
      speed: opts.speed,
      healPower: opts.role === 'support' ? 860 : 200,
      sealHit: opts.role === 'seal' ? 1900 : 0,
      sealResist: 1700,
    },
    equipments: opts.equipments,
    qiling: {
      activeSetName: (opts.qilingCount ?? 4) >= 4 ? '水火不侵·四件' : '水火不侵·两件',
      activePieceCount: opts.qilingCount ?? 4,
      pieces: [],
    },
    starChart: {
      activeSkillName: '锁千秋',
      xingyins: [
        { id: 'xy1', name: '环蛇印', level: 85, mainStat: { name: '速度', value: 20 }, extraStats: [], equipped: true, specialEffect: '平衡' },
        { id: 'xy2', name: '卧虎印', level: 85, mainStat: { name: '法术防御', value: 22 }, extraStats: [], equipped: true },
        { id: 'xy3', name: '游龙印', level: 85, mainStat: { name: '物理防御', value: 22 }, extraStats: [], equipped: true },
        { id: 'xy4', name: '斗牛印', level: 85, mainStat: { name: '法术防御', value: 22 }, extraStats: [], equipped: true },
      ],
    },
    lunhui: [
      { id: 'lh1', name: '冲冠令', level: 85, equipped: true },
      { id: 'lh2', name: '万法令', level: 85, equipped: true },
      { id: 'lh3', name: '衍兵令', level: 85, equipped: true },
      { id: 'lh4', name: '镇甲令', level: 85, equipped: true },
      { id: 'lh5', name: '归元令', level: 85, equipped: true },
      { id: 'lh6', name: '追风令', level: 85, equipped: true },
    ],
    fabao: [
      { id: 'fb1', name: '风袋', category: 'passive', level: 10, maxLevel: 10, orbs: [], sixiang: 'taiyin', equipped: true },
      { id: 'fb2', name: '金甲仙衣', category: 'passive', level: 10, maxLevel: 10, orbs: [], sixiang: 'shaoyang', equipped: true },
      { id: 'fb3', name: '降魔斗篷', category: 'passive', level: 10, maxLevel: 10, orbs: [], sixiang: 'taiyin', equipped: true },
      { id: 'fb4', name: '飞剑', category: 'passive', level: 10, maxLevel: 10, orbs: [], sixiang: 'taiyin', equipped: opts.role === 'physical' },
      { id: 'fb5', name: '附灵玉', category: 'passive', level: 10, maxLevel: 10, orbs: [], sixiang: 'taiyin', equipped: opts.role === 'magic' },
      { id: 'fb6', name: '碧玉葫芦', category: 'passive', level: 10, maxLevel: 10, orbs: [], sixiang: 'taiyin', equipped: opts.role === 'support' },
      { id: 'fb7', name: '七宝玲珑灯', category: 'passive', level: 10, maxLevel: 10, orbs: [], sixiang: 'taiyang', equipped: false },
      { id: 'fb8', name: '乾坤玄火塔', category: 'active', level: 10, maxLevel: 10, orbs: [], sixiang: 'shaoyang', equipped: false },
      { id: 'fb9', name: '苍白纸人', category: 'active', level: 10, maxLevel: 10, orbs: [], sixiang: 'shaoyin', equipped: false },
      { id: 'fb10', name: '九黎战鼓', category: 'passive', level: 10, maxLevel: 10, orbs: [], sixiang: 'taiyin', equipped: false },
      { id: 'fb11', name: '汇灵盏', category: 'passive', level: 10, maxLevel: 10, orbs: [], sixiang: 'taiyin', equipped: false },
      { id: 'fb12', name: '盘龙壁', category: 'passive', level: 10, maxLevel: 10, orbs: [], sixiang: 'taiyang', equipped: false },
      { id: 'fb13', name: '无魂傀儡', category: 'active', level: 10, maxLevel: 10, orbs: [], sixiang: 'shaoyang', equipped: false },
    ],
    pets: opts.pets,
    cultivation: {
      character: cultChar,
      pet: { attack: 20, physDef: 20, magicDef: 20, antiSeal: 20 },
      maxCap: 20,
    },
    meridians: {
      unlockedNodes: 16,
      totalNodes: 27,
      embeddedCrystals: [{ node: '主脉', quality: '绿', stat: '55%' }],
    },
    potentials: {
      totalFruits: 26,
      maxCap: 26,
      patterns: ['四时'],
    },
  };
}

// ============================================================================
// 1. Exact Gem & Cultivation Calculators
// ============================================================================

describe('Deterministic MHXY Gem & Cultivation Calculators', () => {
  it('computes exact 2^(target-1) - 2^(current-1) gem counts, dual-currency costs, and cap warnings', async () => {
    const { rules, prices } = loadRealSyncWorkspace();
    const { provider, store } = createMockProvider({ rules, prices });
    const { engine } = createEngineService({ data: provider });

    // Asymmetric 8->9 vs 9->10 黑宝石 (price = 48,000 silver from sync-workspace/prices/default-server.json)
    const step8to9 = await engine.calcGemUpgrade({
      gemType: '黑宝石',
      currentLevel: 8,
      targetLevel: 9,
    });
    expect(step8to9.level1GemsNeeded).toBe(128); // 2^8 - 2^7 = 256 - 128
    expect(step8to9.cost.silver).toBe(128 * 48_000);
    expect(step8to9.cost.gold).toBe(0);
    expect(step8to9.cost.equivalentGold).toBe((128 * 48_000) / 100);
    expect(step8to9.statName).toBe('速度');
    expect(step8to9.statGain).toBe(8);
    expect(step8to9.goldPerStatPoint).toBe(7680);

    const step9to10 = await engine.calcGemUpgrade({
      gemType: '黑宝石',
      currentLevel: 9,
      targetLevel: 10,
    });
    expect(step9to10.level1GemsNeeded).toBe(256); // 2^9 - 2^8 = 512 - 256 (exactly 2x cost for identical +8 speed!)
    expect(step9to10.cost.silver).toBe(step8to9.cost.silver * 2);
    expect(step9to10.statGain).toBe(step8to9.statGain);
    expect(step9to10.formulaProof).toContain('精锐69上限(9段)');

    // From empty slot 0 -> 9 月亮石 (+108 物防, 256 level-1 gems)
    const fromEmpty = await engine.calcGemUpgrade({
      gemType: '月亮石',
      currentLevel: 0,
      targetLevel: 9,
      silverPerLevel1Gem: 50_000,
    });
    expect(fromEmpty.level1GemsNeeded).toBe(256);
    expect(fromEmpty.cost.silver).toBe(256 * 50_000);
    expect(fromEmpty.statName).toBe('物理防御');
    expect(fromEmpty.statGain).toBe(108);

    // Over 13段 triggers 神威115 cap warning
    const overCap = await engine.calcGemUpgrade({
      gemType: '太阳石',
      currentLevel: 12,
      targetLevel: 14,
    });
    expect(overCap.formulaProof).toContain('13段');

    // Verify calculation logging
    expect(store.logs.length).toBe(4);
    expect(store.logs[0].toolName).toBe('calc_gem_upgrade');
  });

  it('computes exact MHXY Mobile cultivation exp curves, attack 1.5x multiplier, and bracket caps (69/89/115)', async () => {
    const { rules, prices } = loadRealSyncWorkspace();
    const { provider } = createMockProvider({ rules, prices });
    // Also verify `{ storage }` alias works identically to `{ data }`
    const { engine } = createEngineService({ storage: provider });

    // 69 bracket cap = 12 (defense 0->12 = 9,560 exp -> 19,120,000 silver)
    const cap69 = await engine.calcCultivation({
      trackName: '人物物防修炼',
      currentLevel: 0,
      targetLevel: 20, // exceeds 69 cap -> capped at 12!
      bracket: 69,
    });
    expect(cap69.cappedTargetLevel).toBe(12);
    expect(cap69.expNeeded).toBe(9_560);
    expect(cap69.cost.silver).toBe(19_120_000);
    expect(cap69.cost.equivalentGold).toBe(191_200);
    expect(cap69.formulaProof).toContain('上限截断');

    // 89 bracket cap = 20 (defense 0->20 = 36,200 exp -> 72,400,000 silver)
    const def89 = await engine.calcCultivation({
      trackName: '人物法防修炼',
      currentLevel: 0,
      targetLevel: 20,
      bracket: 89,
    });
    expect(def89.cappedTargetLevel).toBe(20);
    expect(def89.expNeeded).toBe(36_200);
    expect(def89.cost.silver).toBe(72_400_000);

    // Attack track 0->20 = 1.5x defense exp = 54,300 exp -> 108,600,000 silver
    const atk89 = await engine.calcCultivation({
      trackName: '人物攻法修炼',
      currentLevel: 0,
      targetLevel: 25, // exceeds 89 cap -> capped at 20!
      bracket: 89,
    });
    expect(atk89.cappedTargetLevel).toBe(20);
    expect(atk89.expNeeded).toBe(54_300);
    expect(atk89.cost.silver).toBe(108_600_000);
    expect(atk89.cost.equivalentGold).toBe(1_086_000);

    // 115 bracket cap = 25 (defense 0->25 = 69,450 exp -> 138,900,000 silver)
    const def115 = await engine.calcCultivation({
      trackName: '宠物物防修炼',
      currentLevel: 0,
      targetLevel: 30,
      bracket: 115,
    });
    expect(def115.cappedTargetLevel).toBe(25);
    expect(def115.expNeeded).toBe(69_450);
    expect(def115.cost.silver).toBe(138_900_000);
  });
});

// ============================================================================
// 2. Real CBG Fixture Audit (89级女儿村 `空白太黑`)
// ============================================================================

describe('Real CBG Fixture Analysis — 89级女儿村 空白太黑 (fixtures/cbg-sample.json)', () => {
  it('audits every subsystem accurately without false positives from unequipped gear or level-70 item caps', async () => {
    const { rules, prices } = loadRealSyncWorkspace();
    const { provider, store } = createMockProvider({ rules, prices });
    registerChar(store, REAL_CBG_SNAPSHOT);
    const { engine } = createEngineService({ data: provider });

    const report = await engine.analyzeCharacter({
      characterId: REAL_CBG_SNAPSHOT.characterId,
      bracket: 89,
      goal: 'pve_hard',
    });

    expect(report.characterName).toBe('空白太黑');
    expect(report.bracket).toBe(89);
    expect(report.goal).toBe('pve_hard');

    // All 8 cultivation tracks are 20/20 -> zero cultivation gaps
    expect(report.cultivationAudit.cap).toBe(20);
    expect(report.cultivationAudit.gaps).toHaveLength(0);

    // 6 equipped items: helmet(9+9=18) + necklace(11+11=22) + weapon(12+12=24) + armor(11+11=22) + belt(9+9=18) + boots(11+11=22) = 126
    expect(report.gemAudit.totalEquippedGemLevels).toBe(126);
    // All 6 equipped items are already at their equipment-level gem caps (Lv70->9, Lv80->11, Lv90简易->12)
    // Unequipped spare belt `圣王坠` (0+0) must NOT pollute asymmetricOpportunities!
    expect(report.gemAudit.asymmetricOpportunities).toHaveLength(0);

    // Core seal fabao are already Lv10 (only 碧玉葫芦 is Lv8 which is non-core for seal)
    expect(report.fabaoAudit.missingCoreFabao).toHaveLength(0);
    expect(report.fabaoAudit.lowLevelFabao.some((f) => f.name === '碧玉葫芦')).toBe(true);

    // Real gaps MUST be flagged accurately:
    const recTitles = report.recommendations.map((r) => r.title).join('\n');
    // 1. Missing 配速血宠 for 1383 speed seal (needs >= 1522 speed!)
    expect(recTitles).toContain('配速血宠');
    expect(recTitles).toContain('1522');
    // 2. White meridian crystal on 洛神赋
    expect(recTitles).toContain('白色经脉晶石');
    // 3. Negative weapon melting & missing belt/necklace melting
    expect(recTitles).toContain('熔炼');
    // 4. Pet ornaments & low-level neidan on 小恶魔泡泡/小惊奇泡泡/大海龟
    expect(recTitles).toContain('宠物纹饰');
    expect(recTitles).toContain('低级内丹');
    // 5. 2-piece mismatched qiling (风起雷涌 on a seal!)
    expect(report.systemAudit.qilingNote).toContain('风起雷涌');
    expect(recTitles).toContain('4件套');
    // 6. Lv70 helmet & belt bottleneck flagged as P3_long_term equipment upgrade
    expect(report.recommendations.some((r) => r.category === 'equipment' && r.priority === 'P3_long_term')).toBe(true);
    // 7. Missing secondary utility stunt (she has 愤怒 + 罗汉, needs 笑里/凝滞/冰清)
    expect(recTitles).toContain('小特技');

    // Recommendations must be strictly sorted by priority tier then ROI desc
    const tierOrder = { P0_free_silver: 0, P1_high_roi: 1, P2_squad_gap: 2, P3_long_term: 3 };
    for (let i = 1; i < report.recommendations.length; i += 1) {
      const prev = report.recommendations[i - 1];
      const curr = report.recommendations[i];
      const prevTier = tierOrder[prev.priority];
      const currTier = tierOrder[curr.priority];
      expect(prevTier).toBeLessThanOrEqual(currTier);
      if (prevTier === currTier) {
        expect(prev.roiScore).toBeGreaterThanOrEqual(curr.roiScore);
      }
    }

    // LLM-ready compactMarkdownSummary is non-empty and structured
    expect(report.compactMarkdownSummary).toContain('空白太黑');
    expect(report.compactMarkdownSummary).toContain('7331.94万银币');
  });

  it('audits real 115级普陀山 cbg-166-raw.json without bogus 0+0 bag weapon gem recommendations or 6x false ornament spam', async () => {
    const { decodeEquipDescToSnapshot, OFFLINE_FALLBACK_DICT } = await import(
      '../electron/services/cbg'
    );
    const raw166 = fs.readFileSync(path.join(REPO_ROOT, 'fixtures', 'cbg-166-raw.json'), 'utf8');
    const { snapshot } = decodeEquipDescToSnapshot(raw166, {
      dict: OFFLINE_FALLBACK_DICT,
      sourceType: 'cbg_direct',
      serverId: '166',
      ordersn: '202603140101716-166-JB6XOKEXEAQW',
    });

    const { rules, prices } = loadRealSyncWorkspace();
    const { provider, store } = createMockProvider({ rules, prices });
    registerChar(store, snapshot);
    const { engine } = createEngineService({ data: provider });

    const report = await engine.analyzeCharacter({
      characterId: snapshot.characterId,
      bracket: 115,
      goal: 'pve_hard',
    });

    // ZERO bogus 0+0 empty weapon gem opportunities!
    expect(
      report.gemAudit.asymmetricOpportunities.some(
        (op) => op.slot === 'weapon' && op.slot1.level === 0 && op.slot2.level === 0,
      ),
    ).toBe(false);
    // Cheapest real opportunity is asymmetric 11+10 armor翡翠石 -> slot 2 to Lv.11
    expect(report.gemAudit.asymmetricOpportunities[0]).toMatchObject({
      slot: 'armor',
      recommendedSlotIndex: 2,
      nextLevel: 11,
    });
    expect(report.gemAudit.totalEquippedGemLevels).toBe(123);

    // 3 mounts with 3-piece ornaments cover 6 combat pets -> should NOT spam 6 bogus per-pet ornament recs
    const ornamentRecs = report.recommendations.filter((r) => r.title.includes('宠物纹饰'));
    expect(ornamentRecs.length).toBeLessThanOrEqual(1);

    // Defense-in-depth: even a legacy snapshot where unequipped bag weapons were wrongly flagged equipped=true
    // must NOT emit bogus 0->1 weapon gem recommendations!
    const legacyBuggySnap: CharacterSnapshot = JSON.parse(JSON.stringify(snapshot));
    legacyBuggySnap.id = 'snap_legacy_buggy_166';
    for (const eq of legacyBuggySnap.equipments) {
      eq.equipped = true;
    }
    store.snapshots.set(legacyBuggySnap.id, legacyBuggySnap);
    const legacyReport = await engine.analyzeCharacter({
      characterId: snapshot.characterId,
      snapshotId: legacyBuggySnap.id,
      bracket: 115,
      goal: 'pve_hard',
    });
    expect(
      legacyReport.gemAudit.asymmetricOpportunities.some(
        (op) => op.slot === 'weapon' && op.slot1.level === 0,
      ),
    ).toBe(false);
    expect(legacyReport.gemAudit.totalEquippedGemLevels).toBe(123);
  });
});

// ============================================================================
// 3. Full 5-Character Squad Audit (Speed Chain, Asymmetric Gems, Stunts, Pets, Budget)
// ============================================================================

describe('5-Character Squad Synergy & Optimal Budget Allocation', () => {
  function buildFiveBoxSquad() {
    const { rules, prices } = loadRealSyncWorkspace();
    const { provider, store } = createMockProvider({ rules, prices });

    // Member 1: 封系 女儿村 (speed 1340, has 配速宠 1410 -> 5.22% warn_5pct!, 罗汉+愤怒, asymmetric boots 9+8!)
    const m1 = makeSyntheticMember({
      id: 'char_seal',
      name: '一速女儿',
      sect: '女儿村',
      role: 'seal',
      speed: 1340,
      silver: 45_000_000, // plenty of idle silver for 8->9 gem upgrade (614.4万银)!
      gold: 300_000,
      equipments: [
        makeEquip('helmet', '80头', 80, ['月亮石', 11], ['月亮石', 11], { stunts: ['罗汉金钟'] }),
        makeEquip('necklace', '80链', 80, ['翡翠石', 11], ['翡翠石', 11]),
        makeEquip('weapon', '80武', 80, ['红纹石', 11], ['红纹石', 11]),
        makeEquip('armor', '80衣', 80, ['月亮石', 11], ['翡翠石', 11]),
        makeEquip('belt', '80愤怒腰', 80, ['黑宝石', 11], ['黑宝石', 11], { hasAngry: true, specialEffects: ['愤怒'] }),
        makeEquip('boots', '80鞋', 80, ['黑宝石', 9], ['黑宝石', 8]), // ASYMMETRIC 9+8!
      ],
      pets: [
        makePet('p1_spd', '雾中仙', 'speed_support', 1410), // 1410 vs 1340 = +5.22% -> warn_5pct!
        makePet('p1_atk', '芙蓉', 'starter_phys', 550),
      ],
    });

    // Member 2: 二速辅助 普陀山 (speed 1300 -> only 3.08% below 1340封系 -> risk_10pct 乱敏!, carries duplicate 野兽之力 + 罗汉 WITHOUT 愤怒)
    const m2 = makeSyntheticMember({
      id: 'char_pt',
      name: '二速普陀',
      sect: '普陀山',
      role: 'support',
      speed: 1300, // 1340 vs 1300 = 3.08% -> HIGH 乱敏 risk!
      silver: 60_000_000,
      gold: 250_000,
      cultivation: { attack: 20, physDef: 14, magicDef: 20, antiSeal: 20 }, // unfilled 14->20 physDef!
      equipments: [
        makeEquip('helmet', '80头', 80, ['月亮石', 10], ['月亮石', 10], { stunts: ['野兽之力'] }),
        makeEquip('necklace', '80链', 80, ['翡翠石', 10], ['翡翠石', 10], { stunts: ['放下屠刀'] }),
        makeEquip('weapon', '80武', 80, ['昆仑玉', 10], ['昆仑玉', 10]),
        makeEquip('armor', '80衣', 80, ['月亮石', 10], ['光芒石', 10]),
        makeEquip('belt', '80腰', 80, ['黑宝石', 10], ['黑宝石', 10]), // NO 愤怒!
        makeEquip('boots', '80鞋', 80, ['黑宝石', 10], ['黑宝石', 10]),
      ],
      pets: [
        makePet('p2_mag', '御风', 'starter_magic', 520, {
          equipments: [{ slot: 'bracer', name: '护腕', stats: { 法术伤害: 20 } }], // missing 2 pet equip slots!
          neidan: [{ name: '双星爆', tier: 'high', level: 1 }, { name: '灵光', tier: 'low', level: 1 }],
        }),
      ],
    });

    // Member 3: 三速辅助 化生寺 (speed 1020, carries DUPLICATE 野兽之力 + 冰清诀; slower than 四速月宫 1080 -> INVERTED!)
    const m3 = makeSyntheticMember({
      id: 'char_hs',
      name: '三速化生',
      sect: '化生寺',
      role: 'support',
      speed: 1020, // SLOWER than 1080 physical -> INVERTED!
      silver: 25_000_000,
      gold: 200_000,
      equipments: [
        makeEquip('helmet', '80头', 80, ['月亮石', 10], ['月亮石', 10], { stunts: ['野兽之力'] }), // duplicate 野兽!
        makeEquip('necklace', '80链', 80, ['翡翠石', 10], ['翡翠石', 10], { stunts: ['冰清诀'] }),
        makeEquip('weapon', '80武', 80, ['昆仑玉', 10], ['昆仑玉', 10]),
        makeEquip('armor', '80衣', 80, ['月亮石', 10], ['光芒石', 10]),
        makeEquip('belt', '80愤怒腰', 80, ['黑宝石', 10], ['黑宝石', 10], { hasAngry: true, specialEffects: ['愤怒'] }),
        makeEquip('boots', '80鞋', 80, ['黑宝石', 10], ['黑宝石', 10]),
      ],
      pets: [
        makePet('p3_atk', '巡游', 'starter_phys', 560),
      ],
    });

    // Member 4: 四速物理 月宫 (speed 1080, has 破血狂攻)
    const m4 = makeSyntheticMember({
      id: 'char_yg',
      name: '四速月宫',
      sect: '月宫',
      role: 'physical',
      speed: 1080,
      silver: 15_000_000,
      gold: 180_000,
      equipments: [
        makeEquip('helmet', '80头', 80, ['太阳石', 11], ['太阳石', 11], { stunts: ['破血狂攻'] }),
        makeEquip('necklace', '80链', 80, ['翡翠石', 10], ['翡翠石', 10]),
        makeEquip('weapon', '80武', 80, ['太阳石', 11], ['太阳石', 11]),
        makeEquip('armor', '80衣', 80, ['月亮石', 10], ['光芒石', 10]),
        makeEquip('belt', '80腰', 80, ['黑宝石', 10], ['黑宝石', 10]),
        makeEquip('boots', '80鞋', 80, ['黑宝石', 10], ['黑宝石', 10]),
      ],
      pets: [
        makePet('p4_atk', '吸血鬼', 'starter_phys', 600),
      ],
    });

    // Member 5: 五速法系 魔王寨 (speed 640, safe gap below 1080!)
    const m5 = makeSyntheticMember({
      id: 'char_mw',
      name: '五速魔王',
      sect: '魔王寨',
      role: 'magic',
      speed: 640,
      silver: 12_000_000,
      gold: 150_000,
      equipments: [
        makeEquip('helmet', '80头', 80, ['月亮石', 10], ['月亮石', 10]),
        makeEquip('necklace', '80链', 80, ['舍利子', 11], ['舍利子', 11]),
        makeEquip('weapon', '80武', 80, ['舍利子', 11], ['舍利子', 11]),
        makeEquip('armor', '80衣', 80, ['月亮石', 10], ['光芒石', 10]),
        makeEquip('belt', '80腰', 80, ['光芒石', 10], ['光芒石', 10]),
        makeEquip('boots', '80鞋', 80, ['神秘石', 10], ['神秘石', 10]),
      ],
      pets: [
        makePet('p5_mag', '珍露童子', 'starter_magic', 540),
      ],
    });

    const squad: SquadRecord = {
      id: 'sq_89_5box',
      name: '勇武89五开地煞队',
      bracket: 89,
      goal: 'pve_hard',
      serverName: '测试区',
      budgetGold: 1_000_000,
      memberIds: [m1.characterId, m2.characterId, m3.characterId, m4.characterId, m5.characterId],
      createdAt: '2026-12-26T00:00:00Z',
      updatedAt: '2026-12-26T00:00:00Z',
    };
    store.squads.set(squad.id, squad);
    for (const snap of [m1, m2, m3, m4, m5]) {
      registerChar(store, snap, { squadId: squad.id });
    }

    return { engine: createEngineService({ data: provider }).engine, store, squad };
  }

  it('detects 乱敏 risk pairs, inverted roles, pet speed warnings, and recommends FREE 加点微调 (1敏捷=1.5速度)', async () => {
    const { engine, squad } = buildFiveBoxSquad();
    const speedCheck = await engine.checkSpeedChain(squad.id);

    expect(speedCheck.hasChaosRisk).toBe(true);
    // 1. 封系 1340 vs 普陀 1300 -> 3.08% -> risk_10pct!
    const sealVsPt = speedCheck.pairs.find(
      (p) => p.fasterName.includes('一速女儿') && p.slowerName.includes('二速普陀'),
    );
    expect(sealVsPt).toBeDefined();
    expect(sealVsPt!.status).toBe('risk_10pct');
    expect(sealVsPt!.advice).toContain('1敏捷=1.5速度');

    // 2. 三速化生 1020 vs 四速月宫 1080 -> inverted!
    const hsVsYg = speedCheck.pairs.find(
      (p) => p.fasterName.includes('三速化生') && p.slowerName.includes('四速月宫'),
    );
    expect(hsVsYg).toBeDefined();
    expect(hsVsYg!.status).toBe('inverted');
    expect(hsVsYg!.gapPercent).toBeLessThan(0);

    // 3. 配速宠 雾中仙 1410 vs 一速女儿 1340 -> +5.22% -> warn_5pct!
    const petVsOwner = speedCheck.pairs.find(
      (p) => p.fasterName.includes('雾中仙') && p.slowerName.includes('一速女儿'),
    );
    expect(petVsOwner).toBeDefined();
    expect(petVsOwner!.status).toBe('warn_5pct');

    // 4. 四速月宫 1080 vs 五速魔王 640 -> safe!
    const ygVsMw = speedCheck.pairs.find(
      (p) => p.fasterName.includes('四速月宫') && p.slowerName.includes('五速魔王'),
    );
    expect(ygVsMw?.status).toBe('safe');
  });

  it('detects missing mandatory stunts, duplicate stunts, and pet pool shortages + hardware defects', async () => {
    const { engine, squad } = buildFiveBoxSquad();

    const stunts = await engine.checkStuntCoverage(squad.id);
    // Missing 晶清诀/玉清诀!
    const jingqing = stunts.items.find((i) => i.stunt === '晶清诀/玉清诀');
    expect(jingqing?.status).toBe('missing');
    // 罗汉金钟 is held by 一速女儿 with 愤怒腰带 -> ok
    const luohan = stunts.items.find((i) => i.stunt === '罗汉金钟');
    expect(luohan?.status).toBe('ok');
    expect(luohan?.hasAngryBeltHolder).toBe(true);
    // Duplicate 野兽之力 (held by 2 members) must be flagged in summaryText!
    expect(stunts.summaryText).toContain('重复浪费');
    expect(stunts.summaryText).toContain('野兽之力');

    const petPool = await engine.checkPetPool(squad.id);
    const turtleBucket = petPool.buckets.find((b) => b.roleTag === 'turtle_revive');
    expect(turtleBucket?.status).toBe('shortage');
    const antiGhostBucket = petPool.buckets.find((b) => b.roleTag === 'anti_ghost');
    expect(antiGhostBucket?.status).toBe('shortage');
    // Hardware defects on 二速普陀's 御风 (missing 2 pet equips, low neidan L1) reported
    expect(petPool.summaryText).toContain('缺宠装空槽');
    expect(petPool.summaryText).toContain('低级内丹');
  });

  it('produces asymmetric 8+9 idle-silver upgrades and an Optimal Team Budget Allocation Plan', async () => {
    const { engine, squad } = buildFiveBoxSquad();

    const squadReport = await engine.analyzeSquad({
      squadId: squad.id,
      budgetGold: 1_000_000,
    });

    expect(squadReport.memberReports).toHaveLength(5);

    // Verify member 1's asymmetric 9+8 boots picked slot 2 (8->9) as P0_free_silver!
    const sealReport = squadReport.memberReports.find((r) => r.characterId === 'char_seal')!;
    expect(sealReport.gemAudit.asymmetricOpportunities).toHaveLength(1);
    const asym = sealReport.gemAudit.asymmetricOpportunities[0];
    expect(asym.slot).toBe('boots');
    expect(asym.recommendedSlotIndex).toBe(2);
    expect(asym.nextLevel).toBe(9);
    expect(asym.cost.silver).toBe(128 * 48_000);

    const asymRec = sealReport.recommendations.find((r) => r.category === 'gem');
    expect(asymRec?.priority).toBe('P0_free_silver');
    expect(asymRec?.usesIdleSilverOnly).toBe(true);
    expect(asymRec?.cost.gold).toBe(0);

    // Verify member 2's unfilled 14->20 physDef cultivation is flagged as P0_free_silver!
    const ptReport = squadReport.memberReports.find((r) => r.characterId === 'char_pt')!;
    expect(ptReport.cultivationAudit.gaps).toHaveLength(1);
    const cultRec = ptReport.recommendations.find((r) => r.category === 'cultivation');
    expect(cultRec?.usesIdleSilverOnly).toBe(true);
    expect(cultRec?.cost.gold).toBe(0);

    // Verify Optimal Team Budget Allocation Plan
    const plan = squadReport.budgetAllocationPlan!;
    expect(plan).toBeDefined();
    expect(plan.totalBudgetGold).toBe(1_000_000);
    expect(plan.allocatedGold).toBeLessThanOrEqual(1_000_000);
    expect(plan.allocatedGold).toBeGreaterThan(0);
    expect(plan.idleSilverUsed).toBeGreaterThan(0);
    // Free speed tuning & idle-silver items appear in allocated plan!
    expect(plan.items.some((it) => it.category === 'speed_tuning' && it.cost.gold === 0)).toBe(true);
    expect(plan.items.some((it) => it.usesIdleSilverOnly && it.cost.silver > 0)).toBe(true);
    expect(squadReport.compactMarkdownSummary).toContain('最优跨号预算分配方案');
  });
});

// ============================================================================
// 4. Multi-Candidate CBG Comparison (including real 空白太黑 vs Trap vs Whale)
// ============================================================================

describe('Multi-Candidate CBG Comparison (compareCandidates)', () => {
  it('ranks real CBG 空白太黑 above an under-built cheap trap account and explains effective total cost + squad fit', async () => {
    const { rules, prices } = loadRealSyncWorkspace();
    const { provider, store } = createMockProvider({ rules, prices });

    // Candidate A: Real 89级女儿村 空白太黑 (¥5466, 满修, 7332万银 + 69.7万金, 罗汉+愤怒, 90简易12段武器)
    registerChar(store, REAL_CBG_SNAPSHOT, { isCandidate: true });

    // Candidate B: Cheap "trap" 89级女儿村 (¥3800, low cult 12/20, no 愤怒, no 罗汉, 8段 gems, 0 currency, 1 pet)
    const trapCandidate = makeSyntheticMember({
      id: 'cand_trap_seal',
      name: '低价坑号女儿',
      sect: '女儿村',
      role: 'seal',
      speed: 1210, // below 89 seal benchmark
      silver: 1_000_000,
      gold: 10_000,
      priceRmb: 3800,
      score: 36500,
      cultivation: { attack: 12, physDef: 12, magicDef: 12, antiSeal: 12 },
      qilingCount: 0,
      equipments: [
        makeEquip('helmet', '70头', 70, ['月亮石', 7], ['月亮石', 7]),
        makeEquip('necklace', '80链', 80, ['翡翠石', 8], ['翡翠石', 8]),
        makeEquip('weapon', '80武', 80, ['红纹石', 8], ['红纹石', 8]),
        makeEquip('armor', '80衣', 80, ['月亮石', 8], ['翡翠石', 8]),
        makeEquip('belt', '70腰', 70, ['黑宝石', 7], ['黑宝石', 7]), // NO 愤怒!
        makeEquip('boots', '80鞋', 80, ['黑宝石', 8], ['黑宝石', 8]),
      ],
      pets: [makePet('trap_p1', '吸血鬼', 'starter_phys', 500)],
    });
    registerChar(store, trapCandidate, { isCandidate: true });

    // Existing 4-man squad missing a `seal` role AND missing `罗汉金钟`!
    const existingSupport = makeSyntheticMember({
      id: 'sq_mem_pt',
      name: '队内普陀',
      sect: '普陀山',
      role: 'support',
      speed: 1180,
      silver: 10_000_000,
      gold: 100_000,
      equipments: [
        makeEquip('helmet', '80头', 80, ['月亮石', 10], ['月亮石', 10], { stunts: ['晶清诀'] }),
        makeEquip('belt', '80愤怒腰', 80, ['黑宝石', 10], ['黑宝石', 10], { hasAngry: true, specialEffects: ['愤怒'] }),
      ],
      pets: [makePet('sq_p1', '配速', 'speed_support', 1320)],
    });
    registerChar(store, existingSupport, { squadId: 'sq_need_seal' });
    store.squads.set('sq_need_seal', {
      id: 'sq_need_seal',
      name: '缺封系四开队',
      bracket: 89,
      goal: 'pve_hard',
      memberIds: ['sq_mem_pt'],
      createdAt: '2026-12-26T00:00:00Z',
      updatedAt: '2026-12-26T00:00:00Z',
    });

    const { engine } = createEngineService({ data: provider });
    const cmp = await engine.compareCandidates({
      characterIds: [REAL_CBG_SNAPSHOT.characterId, trapCandidate.characterId],
      bracket: 89,
      goal: 'pve_hard',
      squadId: 'sq_need_seal',
    });

    expect(cmp.candidates).toHaveLength(2);
    // Real 空白太黑 has FAR lower gap repair cost and higher valueScore than the under-built trap!
    const realEntry = cmp.candidates.find((c) => c.characterId === REAL_CBG_SNAPSHOT.characterId)!;
    const trapEntry = cmp.candidates.find((c) => c.characterId === trapCandidate.characterId)!;

    expect(trapEntry.estimatedUpgradeCostGold).toBeGreaterThan(realEntry.estimatedUpgradeCostGold);
    expect(cmp.candidates[0].characterId).toBe(REAL_CBG_SNAPSHOT.characterId);
    expect(realEntry.valueScore).toBeGreaterThan(trapEntry.valueScore);
    // Squad fit recognizes filling missing seal role + missing 罗汉金钟 + compatible speed (1383 vs 1180 = +17.2% safe!)
    const fitText = realEntry.squadFitNotes.join('\n');
    expect(fitText).toContain('缺少封系');
    expect(fitText).toContain('罗汉金钟');
    expect(fitText).toContain('配速兼容');
    expect(cmp.verdictSummary).toContain('空白太黑');
    expect(cmp.verdictSummary).toContain('实际落地成本');
  });
});

// ============================================================================
// 5. Additional Edge Cases: no_angry_belt, PVP vs PVE Stunts, SnapshotById,
//    Resilient Fallbacks & StorageInternalApi Structural Compatibility
// ============================================================================

describe('Edge Cases, PVP Stunts, SnapshotById & StorageInternalApi Compatibility', () => {
  it('detects no_angry_belt on big-stunt carriers and differentiates PVE vs PVP mandatory stunts', async () => {
    const { rules, prices } = loadRealSyncWorkspace();
    const { provider, store } = createMockProvider({ rules, prices });

    // Carrier has 罗汉金钟 + 晶清诀, but NO 愤怒腰带!
    const carrierNoAngry = makeSyntheticMember({
      id: 'char_no_angry',
      name: '无愤怒辅助',
      sect: '普陀山',
      role: 'support',
      speed: 1180,
      silver: 10_000_000,
      gold: 100_000,
      equipments: [
        makeEquip('helmet', '80头', 80, ['月亮石', 10], ['月亮石', 10], { stunts: ['罗汉金钟'] }),
        makeEquip('necklace', '80链', 80, ['翡翠石', 10], ['翡翠石', 10], { stunts: ['晶清诀'] }),
        makeEquip('belt', '80白板腰带', 80, ['黑宝石', 10], ['黑宝石', 10], { hasAngry: false }),
      ],
      pets: [],
    });
    registerChar(store, carrierNoAngry, { squadId: 'sq_pvp_check' });

    const pvpSquad: SquadRecord = {
      id: 'sq_pvp_check',
      name: '剑会PVP测试队',
      bracket: 89,
      goal: 'pvp_arena',
      memberIds: ['char_no_angry'],
      createdAt: '2026-12-26T00:00:00Z',
      updatedAt: '2026-12-26T00:00:00Z',
    };
    store.squads.set(pvpSquad.id, pvpSquad);

    const { engine } = createEngineService({ data: provider });
    const pvpStunts = await engine.checkStuntCoverage('sq_pvp_check');

    // 晶清诀 has actualCount=1 >= requiredCount=1 in pvp_arena, but NO angry belt -> 'no_angry_belt'!
    const jingqing = pvpStunts.items.find((i) => i.stunt === '晶清诀/玉清诀');
    expect(jingqing?.status).toBe('no_angry_belt');
    expect(jingqing?.hasAngryBeltHolder).toBe(false);
    // PVP requires 笑里藏刀 & 凝滞术/流云诀 -> missing!
    expect(pvpStunts.items.find((i) => i.stunt === '笑里藏刀')?.status).toBe('missing');
    expect(pvpStunts.items.find((i) => i.stunt === '凝滞术/流云诀')?.status).toBe('missing');
    expect(pvpStunts.summaryText).toContain('愤怒腰带告警');

    // Switch same squad to pve_hard -> 笑里藏刀 & 凝滞术/流云诀 are optional (requiredCount=0, status='ok')
    store.squads.set(pvpSquad.id, { ...pvpSquad, goal: 'pve_hard' });
    const pveStunts = await engine.checkStuntCoverage('sq_pvp_check');
    expect(pveStunts.items.find((i) => i.stunt === '笑里藏刀')?.requiredCount).toBe(0);
    expect(pveStunts.items.find((i) => i.stunt === '凝滞术/流云诀')?.requiredCount).toBe(0);
    expect(pveStunts.items.find((i) => i.stunt === '罗汉金钟')?.status).toBe('no_angry_belt');
  });

  it('supports historical snapshotId lookup, resilient defaults on failing providers, and StorageInternalApi type compatibility', async () => {
    // Compile-time guarantee that live StorageInternalApi satisfies EngineDataProvider
    const acceptStorage = (s: StorageInternalApi): EngineDataProvider => s;
    expect(typeof acceptStorage).toBe('function');

    const { provider, store } = createMockProvider();
    // Simulate rules/prices provider failures -> engine must gracefully fall back to built-in MHXY defaults
    provider.getLoadedRules = () => {
      throw new Error('rules unavailable');
    };
    provider.workspace.getPrices = async () => {
      throw new Error('prices unavailable');
    };

    const historicalSnap: CharacterSnapshot = {
      ...REAL_CBG_SNAPSHOT,
      id: 'snap_hist_v1',
      panel: { ...REAL_CBG_SNAPSHOT.panel, speed: 1290 },
    };
    registerChar(store, REAL_CBG_SNAPSHOT);
    store.snapshots.set(historicalSnap.id, historicalSnap);

    const { engine } = createEngineService({ data: provider });
    const histReport = await engine.analyzeCharacter({
      characterId: REAL_CBG_SNAPSHOT.characterId,
      snapshotId: 'snap_hist_v1',
      bracket: 89,
      goal: 'pve_hard',
    });

    expect(histReport.snapshotId).toBe('snap_hist_v1');
    const speedCheck = histReport.benchmarkComparison.find((b) => b.stat === 'speed');
    expect(speedCheck?.actual).toBe(1290);
    expect(speedCheck?.status).toBe('below'); // 1290 < 1300 default 89 seal pve_hard min

    // Gem calculator still works with resilient defaults even when prices throw
    const gem = await engine.calcGemUpgrade({
      gemType: '黑宝石',
      currentLevel: 8,
      targetLevel: 9,
    });
    expect(gem.level1GemsNeeded).toBe(128);
    expect(gem.cost.silver).toBe(128 * 48_000);
  });
});
