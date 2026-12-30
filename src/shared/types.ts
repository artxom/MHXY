/**
 * MHXY CBG Squad Analyzer — Frozen Shared Domain Types
 *
 * Owned by: architect (frozen contract shared across electron/main, preload,
 * renderer UI, cbg-importer, storage, engine, and llm services).
 */

// ============================================================================
// 1. Core Gameplay & Currency Primitives
// ============================================================================

/** Supported level brackets: 精锐 (69) / 勇武 (89) / 神威 (115) */
export type LevelBracket = 69 | 89 | 115;

/** Target gameplay focus for benchmarks, stunt coverage & upgrade ROI */
export type PlayGoal =
  | 'pve_hard'   // 难度PVE: 地煞 / 星官 / 泡泡王 / 紫微 / 封妖变异
  | 'pve_daily'  // 日常一条 / 秘境 / 副本
  | 'pvp_arena'  // 剑会 / 帮战 / 华山 / 比武
  | 'pvp_top'    // 武神坛 / 巅峰赛 / X9顶尖
  | 'balanced';  // 兼顾难度PVE与日常PVP

/** High-level combat role in a 5-box / fixed squad */
export type RoleArchetype = 'seal' | 'support' | 'physical' | 'magic';

/** Character race (人 / 魔 / 仙) */
export type Race = 'human' | 'demon' | 'immortal';

/** Dual-currency system (100 Silver = 1 Gold) plus RMB for CBG valuation */
export type CurrencyUnit = 'silver' | 'gold' | 'rmb';

export interface CurrencyBreakdown {
  /** Direct Silver (银币) cost */
  silver: number;
  /** Direct Gold (金币) cost */
  gold: number;
  /** Optional RMB (人民币元) cost, e.g., CBG purchase */
  rmb?: number;
  /** Unified Gold equivalent using server silverPerGold (default 100:1) */
  equivalentGold: number;
}

export type EquipmentSlot =
  | 'weapon'
  | 'helmet'
  | 'necklace'
  | 'armor'
  | 'belt'
  | 'boots';

export type LiangyiPolarity = 'yang' | 'yin';

export type SixiangType =
  | 'taiyang'   // 太阳 (3阳)
  | 'shaoyang'  // 少阳 (2阳1阴)
  | 'taiyin'    // 太阴 (3阴)
  | 'shaoyin'   // 少阴 (2阴1阳)
  | 'none';

export type PetRoleTag =
  | 'starter_phys'   // 首发攻宠 (隐攻/连击/善恶/剑荡)
  | 'starter_magic'  // 首发群法 / 认证群法
  | 'speed_support'  // 配速血宠 / 卡速宠
  | 'turtle_revive'  // 龟速拉人宠
  | 'flash_magic'    // 瞬法须弥/收割
  | 'flash_phys'     // 瞬击点杀
  | 'anti_ghost'     // 驱鬼 / 感知功能宠
  | 'other';

// ============================================================================
// 2. Character & All MHXY Mobile (2026) Subsystems
// ============================================================================

export interface CharacterBasicInfo {
  name: string;
  serverId: string;
  serverName: string;
  ordersn: string;
  cbgUrl: string;
  /** 门派名称 (e.g. 方寸山, 普陀山, 化生寺, 月宫, 魔王寨, 须弥海, 东海渊...) */
  sect: string;
  race?: Race;
  role: RoleArchetype;
  level: number;
  bracket: LevelBracket;
  /** 综合评分 / 人物评分 */
  score: number;
  /** CBG 售价 (人民币元) */
  priceRmb: number;
  /** Raw CBG price in fen (分) if available */
  priceFen?: number;
  gender?: string;
  avatarUrl?: string;
  /** Highlight tags from CBG card (e.g. 满修, 罗汉, 愤怒, 6件套器灵) */
  highlightTags?: string[];
}

export interface CharacterCurrency {
  /** 银币 */
  silver: number;
  /** 金币 */
  gold: number;
  /** 仙玉 */
  xianyu?: number;
  /** 帮贡 */
  bangGong?: number;
  /** 武勋 */
  wuXun?: number;
  /** 经验 (当前可用/总经验) */
  jingYan?: number;
}

export interface CharacterPanelStats {
  // Primary attributes (属性点)
  constitution?: number;     // 体质
  magic?: number;            // 魔力
  strength?: number;         // 力量
  endurance?: number;        // 耐力
  agility?: number;          // 敏捷
  unassignedPoints?: number; // 潜力点

  // Combat panel (战斗面板)
  hp: number;                // 气血
  mp: number;                // 魔法
  physAtk: number;           // 物理伤害
  physDef: number;           // 物理防御
  magicAtk: number;          // 法术伤害
  magicDef: number;          // 法术防御
  speed: number;             // 速度
  healPower?: number;        // 治疗强度
  sealHit?: number;          // 封印命中
  sealResist?: number;       // 抵抗封印
  physCrit?: number;         // 物理暴击
  magicCrit?: number;        // 法术暴击
  physCritResist?: number;   // 物理抗暴
  magicCritResist?: number;  // 法术抗暴
  anger?: number;            // 愤怒上限
}

export interface AttributeScheme {
  name: string;
  active: boolean;
  stats: CharacterPanelStats;
}

/**
 * Each equipment piece has TWO INDEPENDENT gem slots (slotIndex 1 & 2).
 * Asymmetric gem upgrades (e.g., 9 + 7 -> 9 + 8) cost far less than symmetric high-tier upgrades.
 */
export interface GemSlot {
  slotIndex: 1 | 2;
  /** 宝石名称 (e.g. 黑宝石, 月亮石, 太阳石, 舍利子, 光芒石, 昆仑玉, 红纹石, 神秘石, 翡翠石) */
  gemType: string | null;
  /** 0 means empty slot */
  level: number;
  statName?: string;
  statValue?: number;
}

export interface EquipmentQiling {
  setName?: string;
  pieceCount?: number;
  level?: number;
  stats?: Record<string, number>;
  rawText?: string;
}

export interface EquipmentItem {
  id: string;
  slot: EquipmentSlot;
  name: string;
  level: number;
  score?: number;
  /** 简易 (+10 equipment level cap) */
  isSimple?: boolean;
  /** 愤怒 (belt only: reduces stunt anger cost to 80%) */
  hasAngry?: boolean;
  /** 特效列表 (简易, 愤怒, 法暴, 物暴, 神佑, 神农, 封印命中+1%, 治疗强度等) */
  specialEffects: string[];
  /** 特技列表 (罗汉金钟, 晶清诀, 玉清诀, 水清诀, 冰清诀, 笑里藏刀, 破血狂攻等) */
  stunts: string[];
  /** 基础白字属性 */
  baseStats: Record<string, number>;
  /** 绿字附加属性 (e.g. { 敏捷: 24, 耐力: 22 }) */
  greenStats?: Record<string, number>;
  /** 熔炼属性 */
  meltStats?: Record<string, number>;
  /** Strictly two independent gem slots */
  gems: [GemSlot, GemSlot];
  /** 镶嵌器灵 */
  qiling?: EquipmentQiling;
  /** 耐久度 */
  durability?: number;
  /** true = 穿戴中; false = 背包/仓库备用装 */
  equipped: boolean;
  rawDesc?: string;
}

export interface QilingPiece {
  slot?: EquipmentSlot;
  name: string;
  setName?: string;
  level?: number;
  stats: Record<string, number>;
  equipped: boolean;
  rawDesc?: string;
}

export interface QilingSetSummary {
  activeSetName: string | null;
  activePieceCount: 0 | 2 | 4 | 6;
  pieces: QilingPiece[];
}

export interface XingyinItem {
  id: string;
  name: string;
  /** 圆印 (攻/法/速/封等) or 方印 (防/血/抗封等) */
  shape?: 'round' | 'square';
  /** 兔 / 龙 / 蛇 / 羊 or raw slot name */
  slot?: string;
  level: number;
  quality?: string;
  mainStat: { name: string; value: number };
  extraStats: Array<{ name: string; value: number }>;
  /** 特效 (e.g. 示弱, 凌强, 平衡, 扶弱, 后发, 先发...) */
  specialEffect?: string;
  score?: number;
  equipped: boolean;
  rawDesc?: string;
}

export interface StarChartSummary {
  /** 万象星盘激活技能名称 */
  activeSkillName?: string;
  activeSkillEffect?: string;
  activeBonus?: string;
  xingyins: XingyinItem[];
}

/** 轮回令 (2026 system — structured with flexible stats & affixes) */
export interface LunhuiItem {
  id: string;
  name: string;
  level?: number;
  grade?: string;
  mainStats?: Record<string, number>;
  affixes?: string[];
  effect?: string;
  score?: number;
  equipped?: boolean;
  rawDesc?: string;
}

export interface FabaoOrb {
  index: 1 | 2 | 3;
  polarity: LiangyiPolarity;
  valuePercent?: number;
  desc?: string;
}

export interface FabaoItem {
  id: string;
  name: string;
  category: 'passive' | 'active';
  level: number;
  maxLevel: number;
  /** Up to 3 两仪属性 (unlocked at level 5, 8, 10) */
  orbs: FabaoOrb[];
  sixiang: SixiangType;
  sixiangEffect?: string;
  equipped?: boolean;
  score?: number;
}

export interface PetAptitudes {
  attack: number;  // 攻击资质
  defense: number; // 防御资质
  hp: number;      // 体力资质
  magic: number;   // 法力资质
  speed: number;   // 速度资质
  growth: number;  // 成长 (e.g. 1.245)
}

export interface PetSkill {
  name: string;
  isAdvanced: boolean;
  isSpecial?: boolean; // 特殊技能 (善恶/壁垒/剑荡/法防/死亡/嘲讽/力劈/上古灵符等)
  isBound?: boolean;   // 认证技能
}

export interface PetNeidan {
  name: string;
  tier: 'low' | 'high';
  level: number;
  maxLevel?: number;
  resonant?: boolean;
}

export interface PetEquipment {
  slot: 'bracer' | 'collar' | 'armor' | string;
  name: string;
  level?: number;
  stats: Record<string, number>;
  setSkill?: string;
  rawDesc?: string;
}

export interface PetOrnament {
  slot?: string;
  name: string;
  level?: number;
  color?: 'red' | 'yellow' | 'blue' | string;
  stats: Record<string, number>;
  setEffect?: string;
}

export interface PetItem {
  id: string;
  name: string;
  species: string;
  level: number;
  score?: number;
  isSpecial?: boolean;
  inferredRole?: PetRoleTag;
  stats: {
    hp: number;
    mp?: number;
    physAtk: number;
    physDef: number;
    magicAtk: number;
    magicDef: number;
    speed: number;
  };
  aptitudes: PetAptitudes;
  skills: PetSkill[];
  neidan: PetNeidan[];
  exclusiveNeidan?: {
    name: string;
    level: number;
    effect?: string;
  };
  equipments: PetEquipment[];
  ornaments: PetOrnament[];
  ornamentSetEffect?: string;
  mountName?: string;
  rawDesc?: string;
}

export interface CultivationStats {
  character: {
    attack: number;   // 攻法修炼
    physDef: number;  // 物防修炼
    magicDef: number; // 法防修炼
    antiSeal: number; // 抗封修炼
  };
  pet: {
    attack: number;   // 宠物攻法修炼
    physDef: number;  // 宠物物防修炼
    magicDef: number; // 宠物法防修炼
    antiSeal: number; // 宠物抗封修炼
  };
  maxCap: number;
  schoolSkills?: Array<{ name: string; level: number }>;
  assistSkills?: Array<{ name: string; level: number }>;
}

export interface MeridiansSummary {
  activeRoute?: string;
  unlockedNodes: number;
  totalNodes: number;
  embeddedCrystals?: Array<{ node: string; quality: string; stat: string }>;
  rawDesc?: string;
}

export interface PotentialsSummary {
  totalFruits: number;
  maxCap: number;
  /** 天象 / 四时组合名称 */
  patterns: string[];
  statsBonus?: Record<string, number>;
}

export interface MountItem {
  name: string;
  skill?: string;
  ornaments?: PetOrnament[];
  controlledPetIds?: string[];
}

export interface InventoryHighlight {
  name: string;
  count: number;
  category?: string;
  estimatedGold?: number;
}

export type ItemTradeState = 'tradable' | 'temp_locked' | 'bound';

export interface ItemTradeBreakdownEntry {
  iType: number;
  name: string;
  category?: string;
  total: number;
  tradable: number;
  tempLocked: number;
  bound: number;
  timebag: number;
  earliestUnlockTs: number | null;
}

export interface CharacterGoldAssetsSummary {
  shendoudouTradable: number;
  shendoudouTempLocked: number;
  shendoudouBound: number;
  shendoudouTimebag: number;
  baoshichuiTradable: number;
  baoshichuiTempLocked: number;
  baoshichuiBound: number;
  baoshichuiTimebag: number;
  earliestUnlockTs: number | null;
}

export type SnapshotSourceType =
  | 'cbg_direct'
  | 'cbg_browser'
  | 'cbg_json_import'
  | 'manual_edit';

export interface CharacterSnapshot {
  id: string;
  characterId: string;
  capturedAt: string; // ISO-8601
  sourceType: SnapshotSourceType;
  sourceUrl?: string;
  basic: CharacterBasicInfo;
  currency: CharacterCurrency;
  panel: CharacterPanelStats;
  attributeSchemes?: AttributeScheme[];
  equipments: EquipmentItem[];
  qiling: QilingSetSummary;
  starChart: StarChartSummary;
  lunhui: LunhuiItem[];
  fabao: FabaoItem[];
  pets: PetItem[];
  cultivation: CultivationStats;
  meridians: MeridiansSummary;
  potentials: PotentialsSummary;
  mounts?: MountItem[];
  inventoryHighlights?: InventoryHighlight[];
  itemTradeBreakdown?: ItemTradeBreakdownEntry[];
  goldAssets?: CharacterGoldAssetsSummary;
  rawPayloadHash?: string;
  completenessWarnings?: string[];
}

// ============================================================================
// 3. Squads, Characters, Snapshot Diff & Calculation Logs
// ============================================================================

export interface SquadRecord {
  id: string;
  name: string;
  bracket: LevelBracket;
  goal: PlayGoal;
  serverName?: string;
  budgetGold?: number;
  budgetRmb?: number;
  notes?: string;
  memberIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CharacterRecord {
  id: string;
  squadId: string | null;
  alias?: string;
  roleOverride?: RoleArchetype;
  /** true = CBG prospective purchase / comparison candidate */
  isCandidate: boolean;
  latestSnapshotId?: string;
  latestSnapshot?: CharacterSnapshot;
  createdAt: string;
  updatedAt: string;
}

export interface SnapshotDiff {
  fromSnapshotId: string;
  toSnapshotId: string;
  characterId: string;
  capturedDeltaHours: number;
  statDeltas: Record<string, { before: number; after: number; delta: number }>;
  gemChanges: Array<{
    slot: EquipmentSlot;
    slotIndex: 1 | 2;
    before: string;
    after: string;
  }>;
  equipmentChanges: Array<{ slot: EquipmentSlot; summary: string }>;
  cultivationChanges: Array<{ key: string; before: number; after: number }>;
  petChanges: Array<{
    name: string;
    change: 'added' | 'removed' | 'updated';
    summary: string;
  }>;
  currencyDeltas: { silver: number; gold: number };
  summaryText: string;
}

export interface CalculationLogRecord {
  id: string;
  squadId?: string | null;
  characterId?: string | null;
  toolName: string;
  inputJson: Record<string, unknown>;
  outputJson: unknown;
  summaryText: string;
  createdAt: string;
}

// ============================================================================
// 4. CBG Extraction Types
// ============================================================================

export interface ParsedCbgUrl {
  rawUrl: string;
  serverId: string;
  ordersn: string;
  normalizedUrl: string;
  sharePriceFen?: number;
  isValid: boolean;
  error?: string;
}

export interface CbgImportResult {
  ok: boolean;
  snapshot?: CharacterSnapshot;
  rawPayload?: unknown;
  warnings: string[];
  /** true if direct fetch was blocked by login/anti-bot and embedded BrowserWindow is advised */
  requiresBrowser?: boolean;
  error?: string;
}

export interface CbgBrowserState {
  isOpen: boolean;
  currentUrl: string;
  canExtract: boolean;
  statusText: string;
  detectedServerId?: string;
  detectedOrdersn?: string;
}

export interface CbgBrowserEvent {
  type: 'navigated' | 'ready_to_extract' | 'extracted' | 'closed' | 'error';
  state: CbgBrowserState;
  snapshot?: CharacterSnapshot;
  error?: string;
}

// ============================================================================
// 5. Server Prices, Sync-Workspace & Search
// ============================================================================

export interface ReferenceGoldPriceItem {
  label: string;
  category: string;
  bracket?: LevelBracket;
  gold: number;
  unit?: string;
  notes?: string;
}

export interface ServerPrices {
  profileId: string;
  serverName: string;
  updatedAt: string;
  /** Conversion ratio: default 100 silver = 1 gold */
  silverPerGold: number;
  /** Level-1 gem silver price in 商会, keyed by gem name (e.g. 黑宝石, 太阳石) */
  gemLevel1Silver: Record<string, number>;
  /** Default 2000 silver per 1 cultivation exp (20,000 silver = 10 exp) */
  cultivationSilverPerExp: number;
  fabaoEssenceSilver?: number;
  fabaoEssenceGold?: number;
  referenceGoldPrices: Record<string, ReferenceGoldPriceItem>;
  notes?: string;
}

export interface WorkspaceFileStatus {
  workspaceDir: string;
  exists: boolean;
  watching: boolean;
  lastReloadedAt: string | null;
  ruleFiles: string[];
  priceFiles: string[];
  knowledgeFiles: string[];
  memoryFiles: string[];
  parseErrors: Array<{ file: string; error: string }>;
}

export interface KnowledgeDocSummary {
  filename: string;
  relativePath: string;
  title: string;
  updatedAt: string;
  sizeBytes: number;
}

export interface KnowledgeDocContent extends KnowledgeDocSummary {
  content: string;
}

export interface SearchHit {
  id: string;
  sourceType: 'chat' | 'calculation' | 'knowledge' | 'memory' | 'snapshot';
  title: string;
  snippet: string;
  score: number;
  sourceRef: string;
  timestamp?: string;
}

// ============================================================================
// 6. Deterministic Engine Inputs, Audits & Recommendations
// ============================================================================

export interface GemUpgradeInput {
  gemType: string;
  currentLevel: number;
  targetLevel: number;
  silverPerLevel1Gem?: number;
  silverPerGold?: number;
}

export interface GemUpgradeResult {
  gemType: string;
  currentLevel: number;
  targetLevel: number;
  level1GemsNeeded: number;
  cost: CurrencyBreakdown;
  statName: string;
  statGain: number;
  goldPerStatPoint: number;
  formulaProof: string;
}

export interface CultivationUpgradeInput {
  trackName: string;
  currentLevel: number;
  targetLevel: number;
  bracket: LevelBracket;
  silverPerExp?: number;
  silverPerGold?: number;
}

export interface CultivationUpgradeResult {
  trackName: string;
  currentLevel: number;
  targetLevel: number;
  cappedTargetLevel: number;
  expNeeded: number;
  cost: CurrencyBreakdown;
  formulaProof: string;
}

export type RecommendationCategory =
  | 'gem'
  | 'cultivation'
  | 'fabao'
  | 'potentials'
  | 'meridians'
  | 'equipment'
  | 'stunt'
  | 'qiling'
  | 'xingyin'
  | 'lunhui'
  | 'pet'
  | 'speed_tuning';

export type RecommendationPriority =
  | 'P0_free_silver' // Idle silver only (0 Gold spent!)
  | 'P1_high_roi'    // Lowest gold cost per unit stat / combat impact
  | 'P2_squad_gap'   // Critical 5-box synergy gap (speed-chain, stunt, pet role)
  | 'P3_long_term';  // Major gear / 6-piece qiling / high-tier pet upgrades

export interface UpgradeRecommendation {
  id: string;
  characterId?: string;
  characterName?: string;
  category: RecommendationCategory;
  title: string;
  actionDetail: string;
  priority: RecommendationPriority;
  cost: CurrencyBreakdown;
  expectedGainText: string;
  statGains?: Record<string, number>;
  /** Higher score = better efficiency */
  roiScore: number;
  usesIdleSilverOnly: boolean;
  rationale: string;
  /** Deterministic calculation formula trace */
  mathProof: string;
}

export interface SpeedUnitNode {
  id: string;
  name: string;
  ownerName?: string;
  unitType: 'character' | 'pet';
  role: string;
  speed: number;
  expectedRank: number;
}

export interface SpeedPairValidation {
  fasterName: string;
  slowerName: string;
  fasterSpeed: number;
  slowerSpeed: number;
  ratio: number;
  gapPercent: number;
  /** safe (>10%), warn_5pct (5%~10%, mild risk), risk_10pct (0%~5%, high 乱敏), inverted (<0%) */
  status: 'safe' | 'warn_5pct' | 'risk_10pct' | 'inverted';
  advice: string;
}

export interface SpeedChainCheck {
  orderedUnits: SpeedUnitNode[];
  pairs: SpeedPairValidation[];
  hasChaosRisk: boolean;
  summaryText: string;
}

export interface StuntCoverageItem {
  stunt: string;
  requiredCount: number;
  actualCount: number;
  holders: string[];
  hasAngryBeltHolder: boolean;
  status: 'ok' | 'missing' | 'no_angry_belt';
}

export interface StuntCoverageReport {
  goal: PlayGoal;
  items: StuntCoverageItem[];
  overallCoveragePercent: number;
  summaryText: string;
}

export interface PetPoolBucket {
  roleTag: PetRoleTag;
  label: string;
  targetCount: number;
  actualCount: number;
  pets: Array<{
    ownerName: string;
    petName: string;
    speed: number;
    score?: number;
  }>;
  status: 'ok' | 'shortage' | 'excess';
}

export interface PetPoolReport {
  goal: PlayGoal;
  buckets: PetPoolBucket[];
  summaryText: string;
}

export interface BenchmarkStatCheck {
  stat: string;
  label: string;
  actual: number;
  targetMin: number;
  targetGood: number;
  gap: number;
  status: 'below' | 'pass' | 'excellent';
}

export interface CharacterPreCheckReport {
  characterId: string;
  characterName: string;
  snapshotId: string;
  bracket: LevelBracket;
  goal: PlayGoal;
  generatedAt: string;
  benchmarkComparison: BenchmarkStatCheck[];
  gemAudit: {
    cap: number;
    totalEquippedGemLevels: number;
    asymmetricOpportunities: Array<{
      slot: EquipmentSlot;
      slot1: GemSlot;
      slot2: GemSlot;
      recommendedSlotIndex: 1 | 2;
      nextLevel: number;
      cost: CurrencyBreakdown;
      statGainText: string;
    }>;
  };
  cultivationAudit: {
    cap: number;
    gaps: Array<{
      key: string;
      label: string;
      current: number;
      cap: number;
      cost: CurrencyBreakdown;
    }>;
  };
  fabaoAudit: {
    missingCoreFabao: string[];
    lowLevelFabao: Array<{ name: string; level: number; target: number }>;
    suboptimalSixiang: Array<{
      name: string;
      current: SixiangType;
      recommended: SixiangType;
    }>;
  };
  systemAudit: {
    qilingNote: string;
    starChartNote: string;
    lunhuiNote: string;
    potentialsNote: string;
    meridiansNote: string;
  };
  recommendations: UpgradeRecommendation[];
  /** Compact markdown injected into Layer-1 LLM prompt */
  compactMarkdownSummary: string;
}

export interface SquadAnalysisReport {
  squadId: string;
  squadName: string;
  bracket: LevelBracket;
  goal: PlayGoal;
  generatedAt: string;
  memberReports: CharacterPreCheckReport[];
  speedChain: SpeedChainCheck;
  stuntCoverage: StuntCoverageReport;
  petPool: PetPoolReport;
  topRecommendations: UpgradeRecommendation[];
  budgetAllocationPlan?: {
    totalBudgetGold: number;
    allocatedGold: number;
    idleSilverUsed: number;
    items: UpgradeRecommendation[];
  };
  /** Compact markdown injected into Layer-1 LLM prompt */
  compactMarkdownSummary: string;
}

export interface CandidateCompareEntry {
  characterId: string;
  name: string;
  sect: string;
  priceRmb: number;
  score: number;
  estimatedUpgradeCostGold: number;
  valueScore: number;
  pros: string[];
  cons: string[];
  squadFitNotes: string[];
}

export interface CandidateCompareReport {
  bracket: LevelBracket;
  goal: PlayGoal;
  squadId?: string;
  candidates: CandidateCompareEntry[];
  verdictSummary: string;
}

// ============================================================================
// 7. 3-Layer Memory Ledger, Settings & LLM Streaming Chat
// ============================================================================

export type MemoryCategory =
  | 'budget'
  | 'speed_goal'
  | 'adopted_plan'
  | 'shopping_list'
  | 'milestone'
  | 'preference'
  | 'other';

export interface MemoryEntry {
  id: string;
  scope: 'global' | 'squad' | 'character';
  scopeId?: string;
  category: MemoryCategory;
  content: string;
  status: 'active' | 'proposed' | 'archived';
  sourceSessionId?: string;
  createdAt: string;
  updatedAt: string;
}

export type MemoryProposal = Omit<MemoryEntry, 'id' | 'createdAt' | 'updatedAt'>;

export type LlmSlotKey = 'reasoning' | 'fast';

export interface LlmModelSlotConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
  proxyUrl?: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
}

export interface LlmConfig {
  /** Primary advisory & tool-calling model (e.g. DeepSeek-Reasoner / DeepSeek-Pro / GPT-4.1) */
  reasoning: LlmModelSlotConfig;
  /** Lightweight model for memory distillation, titles & summaries (e.g. DeepSeek-Chat / Flash) */
  fast: LlmModelSlotConfig;
  autoDistillMemory: boolean;
  contextTopK: number;
}

export interface LlmTestResult {
  ok: boolean;
  slot: LlmSlotKey;
  latencyMs: number;
  modelEcho?: string;
  error?: string;
}

export interface AppSettings {
  syncWorkspaceDir: string;
  activePriceProfile: string;
  llm: LlmConfig;
  theme: 'dark' | 'light';
}

export interface ToolCallTrace {
  id: string;
  toolName: string;
  args: Record<string, unknown>;
  resultSummary: string;
  resultJson?: unknown;
  durationMs: number;
  status: 'running' | 'success' | 'error';
  error?: string;
}

export interface ChatSessionRecord {
  id: string;
  title: string;
  squadId?: string | null;
  characterId?: string | null;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
}

export interface ChatMessageRecord {
  id: string;
  sessionId: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  reasoningContent?: string;
  toolCalls?: ToolCallTrace[];
  modelUsed?: string;
  createdAt: string;
}

export type ChatStreamEvent =
  | { type: 'delta'; sessionId: string; messageId: string; text: string }
  | { type: 'reasoning_delta'; sessionId: string; messageId: string; text: string }
  | { type: 'tool_start'; sessionId: string; messageId: string; trace: ToolCallTrace }
  | { type: 'tool_end'; sessionId: string; messageId: string; trace: ToolCallTrace }
  | { type: 'memory_proposals'; sessionId: string; proposals: MemoryProposal[] }
  | { type: 'done'; sessionId: string; message: ChatMessageRecord }
  | { type: 'error'; sessionId: string; error: string };

// ============================================================================
// 8. Stall Monitor (本服摆摊空位监控 & 多渠道通知)
// ============================================================================

export type StallCategoryName = '低级兽诀' | '低级内丹' | '法宝';

export type SquadSlotNumber = 1 | 2 | 3 | 4 | 5;

export type BarkNotificationLevel =
  | 'active'
  | 'timeSensitive'
  | 'passive'
  | 'critical';

export interface StallMonitorBarkConfig {
  enabled: boolean;
  serverUrl: string;
  deviceKey: string;
  deviceKeys: string[];
  pushUrl: string;
  sound: string;
  group: string;
  level: BarkNotificationLevel;
  url?: string;
  attachDashboardUrl?: boolean;
}

export interface StallMonitorGitHubSyncConfig {
  enabled: boolean;
  remoteUrl: string;
  branch: string;
  snapshotPath: string;
  dashboardUrl: string;
  autoSyncAfterScan: boolean;
  autoSyncOnInventoryChange: boolean;
  keepHistory: boolean;
}

export interface StallMonitorGitHubSyncStatus {
  enabled: boolean;
  syncing: boolean;
  pendingDebouncedSync: boolean;
  remoteUrl: string;
  branch: string;
  dashboardUrl: string;
  lastSyncedAt: string | null;
  lastOk: boolean | null;
  lastError: string | null;
  lastSource: string | null;
  commitSha: string | null;
  payloadBytes: number | null;
}

export interface StallMonitorConfigDto {
  configPath: string;
  intervalMinutes: number;
  enabledCategories: StallCategoryName[];
  includeItems: string[];
  excludeItems: string[];
  notifyOnEmpty: boolean;
  /** Always populated as boolean by getConfig()/saveConfig() (maps to scan.notify_only_when_inventory_matches, default false). */
  notifyOnlyWhenInventoryMatches?: boolean;
  restorePreviousApp: boolean;
  exceptionAlertCooldownMinutes: number;
  titlePrefix: string;
  macosNotifyEnabled: boolean;
  macosSound: string;
  bark: StallMonitorBarkConfig;
  githubSync?: StallMonitorGitHubSyncConfig;
}

export interface StallMonitorConfigPatch {
  intervalMinutes?: number;
  enabledCategories?: StallCategoryName[];
  includeItems?: string[];
  excludeItems?: string[];
  notifyOnEmpty?: boolean;
  notifyOnlyWhenInventoryMatches?: boolean;
  restorePreviousApp?: boolean;
  exceptionAlertCooldownMinutes?: number;
  titlePrefix?: string;
  macosNotifyEnabled?: boolean;
  macosSound?: string;
  bark?: Partial<StallMonitorBarkConfig>;
  githubSync?: Partial<StallMonitorGitHubSyncConfig>;
}

export interface StallMonitorDoctorReport {
  supported: boolean;
  platform: string;
  ok: boolean;
  pythonVersion?: string;
  configPath?: string;
  enabledChannels: string[];
  permissions: {
    screenRecording: boolean;
    accessibility: boolean;
    screenLocked: boolean;
  };
  window: {
    found: boolean;
    pid?: number;
    windowId?: number;
    onscreen?: boolean;
    width?: number;
    height?: number;
  };
  screen?: {
    state: string;
    isBenfu?: boolean | null;
    pagination?: string;
  };
  error?: string;
}

export interface StallVacancyHit {
  category: string;
  itemName: string;
  isVacant: boolean;
  occupiedSlots: number;
  emptySlots: number;
  paginationText: string;
  minPrice: number | null;
  maxPrice: number | null;
  prices: number[];
  isNew?: boolean;
}

export interface StallSellableHolder {
  slot: SquadSlotNumber;
  speedLabel: string;
  roleLabel: string;
  sect: string;
  shortSect: string;
  characterName: string;
  shortLabel: string;
  quantity: number;
}

export interface StallSellableMatch {
  category: StallCategoryName;
  categoryDisplayName: string;
  itemName: string;
  isNew?: boolean;
  occupiedSlots: number;
  emptySlots: number;
  paginationText: string;
  minPrice: number | null;
  maxPrice: number | null;
  totalOwned: number;
  holders: StallSellableHolder[];
}

export interface StallChannelDelivery {
  channel: string;
  ok: boolean;
  statusCode?: number | null;
  detail?: string;
  error?: string;
}

export interface StallMonitorLatestResult {
  status: 'ok' | 'error' | 'skipped_locked' | 'never_run';
  scannedAt: string | null;
  durationSeconds: number;
  totalScanned: number;
  vacantCount: number;
  newCount: number;
  vacancies: StallVacancyHit[];
  sellableMatches: StallSellableMatch[];
  notificationResults: StallChannelDelivery[];
  errorCode?: string | null;
  errorMessage?: string | null;
}

export interface StallCatalogCategory {
  key: StallCategoryName;
  displayName: string;
  isStackable: boolean;
  items: string[];
}

export interface StallCatalogDto {
  totalItems: number;
  categories: StallCatalogCategory[];
}

export interface StallInventoryAccountMeta {
  slot: SquadSlotNumber;
  speedLabel: string;
  roleLabel: string;
  sect: string;
  shortSect: string;
  characterName: string;
  shortLabel: string;
  displayName: string;
}

export interface StallInventoryAccount extends StallInventoryAccountMeta {
  updatedAt: string | null;
  items: Record<StallCategoryName, Record<string, number>>;
  totalCount: number;
  distinctItemCount: number;
}

export interface StallInventoryState {
  inventoryPath: string;
  version: number;
  updatedAt: string | null;
  totalItems: number;
  accounts: Record<SquadSlotNumber, StallInventoryAccount>;
}

export type InventoryApplyMode = 'merge' | 'replace_category' | 'replace_slot';

export interface InventoryItemPatch {
  category: StallCategoryName;
  itemName: string;
  quantity: number;
}

export interface ApplyInventoryItemsInput {
  slot: SquadSlotNumber;
  mode: InventoryApplyMode;
  category?: StallCategoryName;
  items: InventoryItemPatch[];
}

export interface AdjustInventoryItemInput {
  slot: SquadSlotNumber;
  category: StallCategoryName;
  itemName: string;
  delta?: number;
  quantity?: number;
}

export interface ClearInventoryInput {
  slot: SquadSlotNumber;
  category?: StallCategoryName;
}

export interface ParseInventoryScreenshotInput {
  imageDataUrl: string;
  categoryHint?: 'auto' | StallCategoryName;
  includeBag?: boolean;
}

export interface InventoryParseCandidate {
  category: StallCategoryName;
  itemName: string;
  confidence: number;
}

export type InventoryParsedCellStatus =
  | 'matched'
  | 'low_confidence'
  | 'unrecognized'
  | 'ignored_non_target';

export interface InventoryParsedCell {
  grid: 'warehouse' | 'bag' | 'cropped';
  row: number;
  col: number;
  slotIndex: number;
  occupied: boolean;
  category: StallCategoryName | null;
  itemName: string | null;
  quantity: number;
  confidence: number;
  status: InventoryParsedCellStatus;
  needsReview: boolean;
  rawOcrText?: string;
  rawQuantityText?: string;
  ignoreReason?: string;
  candidates: InventoryParseCandidate[];
  cropDataUrl?: string;
}

export interface InventoryParseSummaryItem {
  category: StallCategoryName;
  itemName: string;
  quantity: number;
  slotCount: number;
  minConfidence: number;
  avgConfidence: number;
}

export interface InventoryParseStats {
  totalCellsScanned: number;
  occupiedCells: number;
  matchedCells: number;
  lowConfidenceCells: number;
  unrecognizedCells: number;
  ignoredCells: number;
}

export interface InventoryParseResult {
  ok: boolean;
  imageWidth?: number;
  imageHeight?: number;
  layoutMode: 'full_window' | 'cropped_grid' | 'unknown';
  detectedCategory: StallCategoryName | null;
  warehouseTabText?: string;
  paginationText?: string;
  includeBag: boolean;
  elapsedMs: number;
  cells: InventoryParsedCell[];
  summary: InventoryParseSummaryItem[];
  stats: InventoryParseStats;
  warnings: string[];
  error?: string;
}

export interface LearnInventoryTemplateInput {
  category: StallCategoryName;
  itemName: string;
  imageDataUrl: string;
}

export interface LearnInventoryTemplateResult {
  ok: boolean;
  category?: StallCategoryName;
  itemName?: string;
  savedPath?: string;
  templateCount?: number;
  error?: string;
}

export interface StallMonitorLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'success';
  message: string;
}

export interface StallMonitorRuntimeStatus {
  supported: boolean;
  platform: string;
  pollingActive: boolean;
  scanning: boolean;
  intervalMinutes: number;
  startedAt: string | null;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastError: string | null;
  recentLogs: StallMonitorLogEntry[];
  githubSync?: StallMonitorGitHubSyncStatus;
}

export type StallMonitorEvent =
  | { type: 'status'; status: StallMonitorRuntimeStatus }
  | { type: 'log'; entry: StallMonitorLogEntry }
  | {
      type: 'scan-finished';
      result: StallMonitorLatestResult;
      status: StallMonitorRuntimeStatus;
    }
  | {
      type: 'inventory_changed';
      inventory: StallInventoryState;
      sellableMatches: StallSellableMatch[];
    }
  | {
      type: 'github_sync_status';
      githubSync: StallMonitorGitHubSyncStatus;
    };

// ============================================================================
// 9. CBG Gold Account Monitor (藏宝阁金币号监控 — Canonical Contract v1)
// ============================================================================

export type CbgGoldSessionStatusValue =
  | 'valid'
  | 'missing'
  | 'expired'
  | 'captcha_required'
  | 'unknown';

export interface CbgGoldSessionStatus {
  status: CbgGoldSessionStatusValue;
  checked_at: string | null;
  session_updated_at: string | null;
  cookie_count: number;
  last_error_code: string;
  last_error_msg: string;
}

export interface CbgGoldServerConfig {
  server_id: number;
  area_name: string;
  server_name: string;
}

export interface CbgGoldFiltersConfig {
  min_gold_wan: number;
  max_gold_wan: number;
  min_shendoudou: number;
  min_baoshichui: number;
  include_fair_show: boolean;
  include_draw_period: boolean;
  max_pages_per_channel: number;
}

export interface CbgGoldBenchmarkPriceEntry {
  gold: number;
  source: 'manual' | 'auto' | string;
  auto_gold: number | null;
  updated_at: string | null;
}

export interface CbgGoldBenchmarkPricesConfig {
  shendoudou: CbgGoldBenchmarkPriceEntry;
  baoshichui: CbgGoldBenchmarkPriceEntry;
  tax_rate: number;
}

export interface CbgGoldAlertsConfig {
  enabled: boolean;
  item_ratio_threshold: number;
  gold_ratio_threshold: number;
  price_drop_min_pct: number;
  price_drop_min_rmb: number;
  cooldown_minutes: number;
  session_alert_cooldown_minutes: number;
  notify_fair_show: boolean;
}

export interface CbgGoldScheduleConfig {
  interval_seconds: number;
  quiet_hours_enabled: boolean;
  quiet_start_hour: number;
  quiet_end_hour: number;
  request_delay_min_sec: number;
  request_delay_max_sec: number;
}

export interface CbgGoldGitHubSyncConfig {
  enabled: boolean;
  branch: string;
  snapshot_path: string;
}

export interface CbgGoldConfig {
  version: number;
  enabled: boolean;
  server: CbgGoldServerConfig;
  filters: CbgGoldFiltersConfig;
  benchmark_prices: CbgGoldBenchmarkPricesConfig;
  alerts: CbgGoldAlertsConfig;
  schedule: CbgGoldScheduleConfig;
  github_sync: CbgGoldGitHubSyncConfig;
}

export interface CbgGoldConfigPatch {
  enabled?: boolean;
  server?: Partial<CbgGoldServerConfig>;
  filters?: Partial<CbgGoldFiltersConfig>;
  benchmark_prices?: {
    shendoudou?: Partial<CbgGoldBenchmarkPriceEntry>;
    baoshichui?: Partial<CbgGoldBenchmarkPriceEntry>;
    tax_rate?: number;
  };
  alerts?: Partial<CbgGoldAlertsConfig>;
  schedule?: Partial<CbgGoldScheduleConfig>;
  github_sync?: Partial<CbgGoldGitHubSyncConfig>;
}

export type CbgGoldCategory = 'item' | 'gold' | 'hybrid';
export type CbgGoldCategoryLabel = '道具号' | '金币号' | '混合号';
export type CbgGoldChannel = 'shendoudou' | 'baoshichui' | 'gold';
export type CbgGoldListingStage = 'onsale' | 'fair_show' | 'draw';
export type CbgGoldListingStageLabel = '在售' | '公示期' | '抽签中';

export interface CbgGoldListingAssets {
  raw_gold: number;
  silver: number;
  xianyu: number;
  shendoudou_tradable: number;
  shendoudou_temp_locked: number;
  shendoudou_bound: number;
  shendoudou_timebag: number;
  baoshichui_tradable: number;
  baoshichui_temp_locked: number;
  baoshichui_bound: number;
  baoshichui_timebag: number;
  earliest_unlock_ts: number | null;
}

export interface CbgGoldListingValuation {
  shendoudou_gold_after_tax: number;
  baoshichui_gold_after_tax: number;
  item_gold_after_tax: number;
  total_effective_gold: number;
  unfrozen_raw_gold: number;
  frozen_gold: number;
  immediately_usable_gold: number;
  total_ratio: number;
  usable_ratio: number;
  meets_threshold: boolean;
  applied_threshold: number;
}

export interface CbgGoldListingRisks {
  trade_credit_desc: string;
  ban_biding: boolean;
  ban_biding_expire: number | null;
  loan_break: boolean;
  has_warning: boolean;
  warnings: string[];
}

export interface CbgGoldListingTracking {
  is_new: boolean;
  is_price_drop: boolean;
  first_seen_at: string;
  previous_price_rmb: number | null;
  price_delta_rmb: number;
  min_seen_price_rmb: number;
}

export interface CbgGoldListing {
  game_ordersn: string;
  eid: string;
  server_id: number;
  server_name: string;
  area_name: string;
  role_name: string;
  level: number;
  school_id: number;
  school_name: string;
  price_fen: number;
  price_rmb: number;
  category: CbgGoldCategory;
  category_label: CbgGoldCategoryLabel;
  matched_channels: CbgGoldChannel[];
  status_code: number;
  listing_stage: CbgGoldListingStage;
  listing_stage_label: CbgGoldListingStageLabel;
  pass_fair_show: boolean;
  fair_show_end_time: string | null;
  is_draw_period: boolean;
  allow_bargain: boolean;
  collect_num: number;
  create_time: string | null;
  cbg_url: string;
  assets: CbgGoldListingAssets;
  valuation: CbgGoldListingValuation;
  risks: CbgGoldListingRisks;
  tracking: CbgGoldListingTracking;
}

export type CbgGoldScanStatus =
  | 'ok'
  | 'session_expired'
  | 'captcha_required'
  | 'session_missing'
  | 'error'
  | 'never_run';

export interface CbgGoldScanMeta {
  status: CbgGoldScanStatus;
  error_code: string;
  error_message: string;
  session_status: CbgGoldSessionStatusValue;
  started_at: string | null;
  finished_at: string | null;
  duration_seconds: number;
  channel_counts: {
    shendoudou: number;
    baoshichui: number;
    gold: number;
  };
  raw_unique_count: number;
  filtered_out_count: number;
  qualified_count: number;
  new_count: number;
  price_drop_count: number;
  desc_cache_hits: number;
  desc_fetched: number;
}

export interface CbgGoldSnapshot {
  schema_version: number;
  generated_at: string | null;
  sync_source: string;
  dashboard_url: string;
  server: CbgGoldServerConfig;
  benchmark_prices: CbgGoldBenchmarkPricesConfig;
  filters: {
    min_gold_wan: number;
    max_gold_wan: number;
    min_shendoudou: number;
    min_baoshichui: number;
  };
  alert_thresholds: {
    item_ratio_threshold: number;
    gold_ratio_threshold: number;
  };
  scan: CbgGoldScanMeta;
  listings: CbgGoldListing[];
}

export interface CbgGoldSyncStatus {
  ok: boolean | null;
  synced_at: string | null;
  source: string | null;
  branch: string;
  snapshot_path: string;
  dashboard_url: string;
  commit_sha: string | null;
  payload_bytes: number | null;
  listing_count?: number;
  qualified_count?: number;
  error: string | null;
}

export interface CbgGoldLaunchdStatus {
  supported: boolean;
  label: string;
  plist_path?: string;
  installed: boolean;
  loaded: boolean;
  interval_seconds?: number | null;
  stdout_log?: string;
  stderr_log?: string;
  error?: string;
}

export interface CbgGoldLogEntry {
  id: string;
  timestamp: string;
  level: 'info' | 'warn' | 'error' | 'success';
  message: string;
}

export interface CbgGoldServerDirectoryEntry {
  serverId: number;
  areaName: string;
  serverName: string;
  fullLabel: string;
}

export interface CbgGoldSaveConfigResult {
  config: CbgGoldConfig;
  snapshot: CbgGoldSnapshot;
  reevaluated: boolean;
  reevaluateError?: string;
}

export interface CbgGoldRuntimeStatus {
  platform: string;
  launchdSupported: boolean;
  scanning: boolean;
  syncing: boolean;
  session: CbgGoldSessionStatus;
  launchd: CbgGoldLaunchdStatus;
  syncState: CbgGoldSyncStatus;
  lastError: string | null;
  recentLogs: CbgGoldLogEntry[];
}

export type CbgGoldEvent =
  | { type: 'status'; status: CbgGoldRuntimeStatus }
  | { type: 'log'; entry: CbgGoldLogEntry }
  | { type: 'session_updated'; session: CbgGoldSessionStatus; status: CbgGoldRuntimeStatus }
  | { type: 'snapshot_updated'; snapshot: CbgGoldSnapshot; status: CbgGoldRuntimeStatus }
  | { type: 'scan_finished'; snapshot: CbgGoldSnapshot; status: CbgGoldRuntimeStatus };
