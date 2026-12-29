/**
 * MHXY CBG Squad Analyzer — Deterministic Numerical & Optimization Engine Service
 *
 * Entrypoint implementing `EngineServiceContract` from `electron/main.ts` and
 * all 8 deterministic engine IPC methods from `src/shared/ipc.ts`.
 */

import type {
  AnalyzeCharacterInput,
  AnalyzeSquadInput,
  CompareCandidatesInput,
} from '../../../src/shared/ipc';
import type {
  CandidateCompareReport,
  CharacterPreCheckReport,
  CultivationUpgradeInput,
  CultivationUpgradeResult,
  GemUpgradeInput,
  GemUpgradeResult,
  PetPoolReport,
  ServerPrices,
  SpeedChainCheck,
  SquadAnalysisReport,
  StuntCoverageReport,
} from '../../../src/shared/types';
import type { EngineServiceContract } from '../../main';
import { calculateCultivation, calculateGemUpgrade } from './calculators';
import { evaluateCharacter } from './character-analyzer';
import {
  DEFAULT_SERVER_PRICES,
  resolveEngineRules,
  resolveServerPrices,
} from './defaults';
import { evaluateCandidateComparison, evaluateSquad } from './squad-analyzer';
import {
  evaluatePetPool,
  evaluateSpeedChain,
  evaluateStuntCoverage,
  resolveSquadMember,
} from './squad-audits';
import type {
  CreateEngineServiceOptions,
  EngineDataProvider,
  NormalizedEngineRules,
  ResolvedSquadMember,
} from './types';

export type {
  CreateEngineServiceOptions,
  EngineDataProvider,
  EngineLogCalculationInput,
  NormalizedEngineRules,
} from './types';

export {
  calculateCultivation,
  calculateGemUpgrade,
  getEquipmentGemCap,
  totalLevel1GemsAtLevel,
} from './calculators';
export { DEFAULT_RULES, DEFAULT_SERVER_PRICES, resolveEngineRules } from './defaults';
export { evaluateCharacter } from './character-analyzer';
export { evaluateCandidateComparison, evaluateSquad } from './squad-analyzer';
export {
  evaluatePetPool,
  evaluateSpeedChain,
  evaluateStuntCoverage,
} from './squad-audits';

export function createEngineService(
  opts: CreateEngineServiceOptions,
): EngineServiceContract {
  const data: EngineDataProvider | undefined =
    'data' in opts && opts.data ? opts.data : opts.storage;
  if (!data) {
    throw new Error(
      '[MHXY Engine] createEngineService requires either `{ data }` or `{ storage }` implementing EngineDataProvider.',
    );
  }

  async function loadContext(priceProfileId?: string): Promise<{
    rules: NormalizedEngineRules;
    prices: ServerPrices;
  }> {
    let rawRules: Record<string, unknown> = {};
    try {
      rawRules = data!.getLoadedRules() ?? {};
    } catch {
      rawRules = {};
    }
    let rawPrices: ServerPrices = DEFAULT_SERVER_PRICES;
    try {
      rawPrices = await data!.workspace.getPrices(priceProfileId);
    } catch {
      rawPrices = DEFAULT_SERVER_PRICES;
    }
    return {
      rules: resolveEngineRules(rawRules),
      prices: resolveServerPrices(rawPrices),
    };
  }

  async function safeLog(
    toolName: string,
    input: Record<string, unknown>,
    output: unknown,
    summaryText: string,
    ids?: { squadId?: string | null; characterId?: string | null },
  ): Promise<void> {
    try {
      await data!.logCalculation({
        squadId: ids?.squadId ?? null,
        characterId: ids?.characterId ?? null,
        toolName,
        input,
        output,
        summaryText,
      });
    } catch {
      // Never fail deterministic calculations if audit logging throws
    }
  }

  async function loadResolvedSquad(squadId: string, rules: NormalizedEngineRules) {
    const squad = await data!.squad.get(squadId);
    if (!squad) {
      throw new Error(`[MHXY Engine] Squad not found: ${squadId}`);
    }
    const rawMembers = await data!.getSquadMemberSnapshots(squadId);
    const members: ResolvedSquadMember[] = rawMembers.map((entry) =>
      resolveSquadMember(entry, rules),
    );
    return { squad, members };
  }

  return {
    engine: {
      async calcGemUpgrade(input: GemUpgradeInput): Promise<GemUpgradeResult> {
        const { rules, prices } = await loadContext();
        const result = calculateGemUpgrade(input, prices, rules);
        await safeLog(
          'calc_gem_upgrade',
          input as unknown as Record<string, unknown>,
          result,
          result.formulaProof,
        );
        return result;
      },

      async calcCultivation(
        input: CultivationUpgradeInput,
      ): Promise<CultivationUpgradeResult> {
        const { rules, prices } = await loadContext();
        const result = calculateCultivation(input, prices, rules);
        await safeLog(
          'calc_cultivation',
          input as unknown as Record<string, unknown>,
          result,
          result.formulaProof,
        );
        return result;
      },

      async checkSpeedChain(squadId: string): Promise<SpeedChainCheck> {
        const { rules } = await loadContext();
        const { squad, members } = await loadResolvedSquad(squadId, rules);
        const result = evaluateSpeedChain(members, squad.bracket, rules);
        await safeLog(
          'check_speed_chain',
          { squadId },
          result,
          result.summaryText,
          { squadId },
        );
        return result;
      },

      async checkStuntCoverage(squadId: string): Promise<StuntCoverageReport> {
        const { rules } = await loadContext();
        const { squad, members } = await loadResolvedSquad(squadId, rules);
        const result = evaluateStuntCoverage(members, squad.goal, rules);
        await safeLog(
          'check_stunt_coverage',
          { squadId },
          result,
          result.summaryText,
          { squadId },
        );
        return result;
      },

      async checkPetPool(squadId: string): Promise<PetPoolReport> {
        const { rules } = await loadContext();
        const { squad, members } = await loadResolvedSquad(squadId, rules);
        const result = evaluatePetPool(members, squad.goal, squad.bracket, rules);
        await safeLog(
          'check_pet_pool',
          { squadId },
          result,
          result.summaryText,
          { squadId },
        );
        return result;
      },

      async analyzeCharacter(
        input: AnalyzeCharacterInput,
      ): Promise<CharacterPreCheckReport> {
        const { rules, prices } = await loadContext(input.priceProfileId);
        const character = await data!.character.get(input.characterId);
        const snapshot = input.snapshotId
          ? await data!.getSnapshotById(input.snapshotId)
          : await data!.getLatestSnapshot(input.characterId);

        if (!snapshot) {
          throw new Error(
            `[MHXY Engine] Snapshot not found for character "${input.characterId}"` +
              (input.snapshotId ? ` (snapshotId=${input.snapshotId})` : ''),
          );
        }

        // Inherit squad bracket/goal defaults if character belongs to a squad and input didn't override
        let inheritedBracket = input.bracket;
        let inheritedGoal = input.goal;
        if (character?.squadId && (!inheritedBracket || !inheritedGoal)) {
          const squad = await data!.squad.get(character.squadId);
          if (squad) {
            inheritedBracket ??= squad.bracket;
            inheritedGoal ??= squad.goal;
          }
        }

        const result = evaluateCharacter({
          character,
          snapshot,
          bracket: inheritedBracket,
          goal: inheritedGoal,
          prices,
          rules,
        });

        await safeLog(
          'analyze_character',
          input as unknown as Record<string, unknown>,
          result,
          `单号体检：${result.characterName}（${result.bracket}级/${result.goal}），共生成${result.recommendations.length}条提升建议`,
          { squadId: character?.squadId ?? null, characterId: input.characterId },
        );
        return result;
      },

      async analyzeSquad(input: AnalyzeSquadInput): Promise<SquadAnalysisReport> {
        const { rules, prices } = await loadContext(input.priceProfileId);
        const { squad, members } = await loadResolvedSquad(input.squadId, rules);

        const result = evaluateSquad({
          squad,
          members,
          budgetGold: input.budgetGold,
          prices,
          rules,
        });

        await safeLog(
          'analyze_squad',
          input as unknown as Record<string, unknown>,
          result,
          `五开诊断：${squad.name}（${members.length}人），配速风险=${result.speedChain.hasChaosRisk}，特技覆盖=${result.stuntCoverage.overallCoveragePercent}%`,
          { squadId: squad.id },
        );
        return result;
      },

      async compareCandidates(
        input: CompareCandidatesInput,
      ): Promise<CandidateCompareReport> {
        const { rules, prices } = await loadContext(input.priceProfileId);

        const resolvedCandidates: ResolvedSquadMember[] = [];
        for (const charId of input.characterIds) {
          const character = await data!.character.get(charId);
          const snapshot = await data!.getLatestSnapshot(charId);
          if (!snapshot) {
            throw new Error(
              `[MHXY Engine] Candidate character "${charId}" has no snapshot to compare.`,
            );
          }
          const charRecord = character ?? {
            id: charId,
            squadId: null,
            isCandidate: true,
            latestSnapshotId: snapshot.id,
            createdAt: snapshot.capturedAt,
            updatedAt: snapshot.capturedAt,
          };
          resolvedCandidates.push(
            resolveSquadMember({ character: charRecord, snapshot }, rules),
          );
        }

        let squad = null;
        let squadMembers: ResolvedSquadMember[] = [];
        if (input.squadId) {
          squad = await data!.squad.get(input.squadId);
          if (squad) {
            const rawMembers = await data!.getSquadMemberSnapshots(input.squadId);
            squadMembers = rawMembers.map((entry) =>
              resolveSquadMember(entry, rules),
            );
          }
        }

        const result = evaluateCandidateComparison({
          candidates: resolvedCandidates,
          bracket: input.bracket,
          goal: input.goal,
          squad,
          squadMembers,
          prices,
          rules,
        });

        await safeLog(
          'compare_candidates',
          input as unknown as Record<string, unknown>,
          result,
          result.verdictSummary,
          { squadId: input.squadId ?? null },
        );
        return result;
      },
    },
  };
}
