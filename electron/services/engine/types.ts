/**
 * MHXY CBG Squad Analyzer — Deterministic Numerical Engine Types
 *
 * `EngineDataProvider` is intentionally structural so `createEngineService`
 * works seamlessly with both the live `StorageInternalApi` and lightweight
 * unit-test mocks.
 */

import type {
  CalculationLogRecord,
  CharacterRecord,
  CharacterSnapshot,
  EquipmentSlot,
  LevelBracket,
  PetRoleTag,
  PlayGoal,
  RoleArchetype,
  ServerPrices,
  SixiangType,
  SquadRecord,
} from '../../../src/shared/types';

// ============================================================================
// 1. Structural Data Provider Contract (compatible with StorageInternalApi)
// ============================================================================

export interface EngineLogCalculationInput {
  squadId?: string | null;
  characterId?: string | null;
  toolName: string;
  input: Record<string, unknown>;
  output: unknown;
  summaryText: string;
}

export interface EngineDataProvider {
  squad: {
    get(id: string): Promise<SquadRecord | null>;
  };
  character: {
    get(id: string): Promise<CharacterRecord | null>;
  };
  getLatestSnapshot(characterId: string): Promise<CharacterSnapshot | null>;
  getSnapshotById(snapshotId: string): Promise<CharacterSnapshot | null>;
  getSquadMemberSnapshots(
    squadId: string,
  ): Promise<Array<{ character: CharacterRecord; snapshot: CharacterSnapshot }>>;
  getLoadedRules(): Record<string, unknown>;
  workspace: {
    getPrices(profileId?: string): Promise<ServerPrices>;
  };
  logCalculation(
    entry: EngineLogCalculationInput,
  ): Promise<string | CalculationLogRecord | void>;
}

export type CreateEngineServiceOptions =
  | { data: EngineDataProvider; storage?: undefined }
  | { storage: EngineDataProvider; data?: undefined };

// ============================================================================
// 2. Normalized Rules Schema (merged from sync-workspace/rules/*.json + defaults)
// ============================================================================

export interface StatBenchmarkTarget {
  stat: keyof CharacterSnapshot['panel'];
  label: string;
  min: number;
  good: number;
}

export interface BracketRule {
  bracket: LevelBracket;
  label: string;
  maxEquipLevel: number;
  maxSimpleEquipLevel: number;
  gemCap: number;
  cultivationCap: number;
  petMaxLevel: number;
  potentialFruitsCap: number;
  /** Threshold below which a magic/support character is treated as 龟速 */
  turtleSpeedThreshold: number;
  benchmarks: Record<PlayGoal, Record<RoleArchetype, StatBenchmarkTarget[]>>;
}

export interface GemRule {
  name: string;
  statName: string;
  statPerLevel: number;
  validSlots: EquipmentSlot[];
  defaultLevel1Silver: number;
  /** Role relevance weights (higher = more valuable for that role) */
  roleWeights: Record<RoleArchetype, number>;
}

export interface SectRule {
  name: string;
  race: 'human' | 'demon' | 'immortal';
  role: RoleArchetype;
  /** Lower number = acts earlier in ideal 5-box speed chain */
  speedPriority: number;
  coreStats: string[];
}

export interface FabaoRule {
  name: string;
  category: 'passive' | 'active';
  maxLevel: number;
  coreRoles: RoleArchetype[];
  recommendedSixiang: Partial<Record<RoleArchetype, SixiangType>>;
}

export interface StuntRule {
  /** Display key used in StuntCoverageItem (may represent a functional group like 晶清诀/玉清诀) */
  key: string;
  /** Matched stunt names (any match counts toward this group) */
  aliases: string[];
  angerCost: number;
  angryBeltCost: number;
  isBigStunt: boolean;
  /** Max useful count before extra copies are flagged as wasteful duplicates in a 5-box squad */
  maxUsefulCount: number;
  /** Required squad count per goal */
  requiredByGoal: Record<PlayGoal, number>;
  /** Only required if the squad has at least one member of these roles */
  onlyIfSquadHasRoles?: RoleArchetype[];
  /** Preferred roles to carry this stunt */
  preferredRoles: RoleArchetype[];
  /** Key in prices.referenceGoldPrices for estimating acquisition cost */
  priceRefKey: string;
  defaultCostGold: number;
}

export interface PetPoolRule {
  roleTag: PetRoleTag;
  label: string;
  /** Target count for a full 5-member squad by goal */
  targetByGoal: Record<PlayGoal, number>;
  defaultCostGold: number;
}

export interface NormalizedEngineRules {
  silverPerGold: number;
  agilityToSpeed: number;
  safeSpeedGapPercent: number;
  warnSpeedGapPercent: number;
  brackets: Record<LevelBracket, BracketRule>;
  gems: Record<string, GemRule>;
  sects: Record<string, SectRule>;
  fabao: Record<string, FabaoRule>;
  stunts: StuntRule[];
  petPool: PetPoolRule[];
  /** Optional explicit per-level cultivation exp table (1-indexed: expForLevel[level] = exp for level-1 -> level) */
  cultivationExpByLevel?: Record<number, number>;
  cultivationAttackMultiplier: number;
  goldPerRmb: number;
}

// ============================================================================
// 3. Internal Squad Member Context
// ============================================================================

export interface ResolvedSquadMember {
  character: CharacterRecord;
  snapshot: CharacterSnapshot;
  displayName: string;
  role: RoleArchetype;
  sect: string;
}
