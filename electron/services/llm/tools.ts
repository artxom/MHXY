/**
 * MHXY CBG Squad Analyzer — Layer 3 Deterministic Tool Definitions & Executor
 *
 * Exposes all 10 deterministic engine / workspace tools to OpenAI-compatible
 * tool calling, executes them safely with session defaults, persists every
 * invocation into `calculation_logs`, and produces compact UI/LLM summaries.
 */

import type {
  LevelBracket,
  PlayGoal,
  ToolCallTrace,
} from '../../../src/shared/types';
import type { EngineServiceContract } from '../../main';
import type { LlmDataProvider, OpenAiToolDefinition } from './types';

const MAX_TOOL_OUTPUT_CHARS = 14_000;

export const TOOL_DEFINITIONS: OpenAiToolDefinition[] = [
  {
    type: 'function',
    function: {
      name: 'analyze_character',
      description:
        '对单个角色执行确定性客观体检：对比等级段达标线、双孔非对称宝石低成本机会、修炼缺口、法宝/器灵/星印/轮回令审计，并输出按性价比排序的银币/金币提升清单。',
      parameters: {
        type: 'object',
        properties: {
          characterId: {
            type: 'string',
            description: '目标角色 ID（省略时自动使用当前对话绑定的角色 ID）',
          },
          snapshotId: {
            type: 'string',
            description: '可选：指定历史快照 ID，默认使用最新快照',
          },
          bracket: {
            type: 'number',
            enum: [69, 89, 115],
            description: '可选：覆盖等级段 (69 精锐 / 89 勇武 / 115 神威)',
          },
          goal: {
            type: 'string',
            enum: ['pve_hard', 'pve_daily', 'pvp_arena', 'pvp_top', 'balanced'],
            description: '可选：玩法目标',
          },
          priceProfileId: {
            type: 'string',
            description: '可选：区服物价配置 ID',
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'analyze_squad',
      description:
        '对五开/固定队执行全队协同客观诊断：包含全员单体体检、防乱敏配速链检测、全队特技与愤怒腰带覆盖矩阵、召唤灵池缺口分析及跨角色最优预算分配方案。',
      parameters: {
        type: 'object',
        properties: {
          squadId: {
            type: 'string',
            description: '队伍 ID（省略时自动使用当前对话绑定的队伍 ID）',
          },
          budgetGold: {
            type: 'number',
            description: '可选：额外可用金币预算（用于生成跨角色预算分配方案）',
          },
          priceProfileId: {
            type: 'string',
            description: '可选：区服物价配置 ID',
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'calc_gem_upgrade',
      description:
        '精确计算单孔宝石升级所需的1级宝石颗数 2^(target-1) - 2^(current-1)、银币花费、折合金币花费、属性提升及每点属性金币成本。严禁心算宝石花费，必须调用此工具。',
      parameters: {
        type: 'object',
        properties: {
          gemType: {
            type: 'string',
            description:
              '宝石名称，如 黑宝石、月亮石、太阳石、舍利子、光芒石、昆仑玉、红纹石、神秘石、翡翠石',
          },
          currentLevel: {
            type: 'number',
            description: '当前宝石等级（0 表示空孔）',
          },
          targetLevel: {
            type: 'number',
            description: '目标宝石等级',
          },
          silverPerLevel1Gem: {
            type: 'number',
            description: '可选：覆盖区服1级宝石银币单价',
          },
          silverPerGold: {
            type: 'number',
            description: '可选：银币兑金币汇率（默认 100）',
          },
        },
        required: ['gemType', 'currentLevel', 'targetLevel'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'calc_cultivation',
      description:
        '精确计算人物或宠物单项修炼从 currentLevel 升至 targetLevel 所需经验、银币及折合金币成本，并校验 69/89/115 等级段修炼上限。',
      parameters: {
        type: 'object',
        properties: {
          trackName: {
            type: 'string',
            description: '修炼项目名称，如 攻法修炼、物防修炼、法防修炼、抗封修炼、宠物攻法修炼',
          },
          currentLevel: {
            type: 'number',
            description: '当前修炼等级',
          },
          targetLevel: {
            type: 'number',
            description: '目标修炼等级',
          },
          bracket: {
            type: 'number',
            enum: [69, 89, 115],
            description: '角色等级段：69 / 89 / 115',
          },
          silverPerExp: {
            type: 'number',
            description: '可选：每点修炼经验银币花费（默认 2000）',
          },
          silverPerGold: {
            type: 'number',
            description: '可选：银币兑金币汇率（默认 100）',
          },
        },
        required: ['trackName', 'currentLevel', 'targetLevel', 'bracket'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'check_speed_chain',
      description:
        '检测五开/固定队成员与配速宠的防乱敏速度链（按 封系>辅助>物理>法系>龟速 排序），计算相邻单位速度差百分比并标出 ±5% 波动（安全差 >= 10%）乱敏风险。',
      parameters: {
        type: 'object',
        properties: {
          squadId: {
            type: 'string',
            description: '队伍 ID（省略时自动使用当前对话绑定的队伍 ID）',
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'check_stunt_coverage',
      description:
        '检测队伍特技覆盖矩阵（罗汉金钟、晶清/玉清、笑里、野兽、放下、凝滞/流云、冰清/水清、破血、慈航等）及大特技持有者的愤怒腰带配置情况。',
      parameters: {
        type: 'object',
        properties: {
          squadId: {
            type: 'string',
            description: '队伍 ID（省略时自动使用当前对话绑定的队伍 ID）',
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'check_pet_pool',
      description:
        '审计队伍召唤灵池覆盖情况（首发攻宠、群法宠、配速血宠、龟速拉人宠、驱鬼/感知功能宠），并发现空缺宠物装备与低级/高级内丹短板。',
      parameters: {
        type: 'object',
        properties: {
          squadId: {
            type: 'string',
            description: '队伍 ID（省略时自动使用当前对话绑定的队伍 ID）',
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'compare_candidates',
      description:
        '横向对比多个藏宝阁候选角色（售价RMB、硬件评分、补齐核心短板的银币/金币成本、综合性价比与队伍契合度）。',
      parameters: {
        type: 'object',
        properties: {
          characterIds: {
            type: 'array',
            items: { type: 'string' },
            description: '要对比的候选角色 ID 列表（至少 2 个）',
          },
          bracket: {
            type: 'number',
            enum: [69, 89, 115],
            description: '目标等级段 (69 / 89 / 115)',
          },
          goal: {
            type: 'string',
            enum: ['pve_hard', 'pve_daily', 'pvp_arena', 'pvp_top', 'balanced'],
            description: '玩法目标',
          },
          squadId: {
            type: 'string',
            description: '可选：评估融入哪支队伍的契合度',
          },
          priceProfileId: {
            type: 'string',
            description: '可选：区服物价配置 ID',
          },
        },
        required: ['characterIds', 'bracket', 'goal'],
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_server_prices',
      description:
        '读取当前区服物价表（银币兑金币汇率、各类1级宝石银币价、修炼银币单价、法宝精华与常见兽决/内丹/器灵/星印金币参考价）。',
      parameters: {
        type: 'object',
        properties: {
          profileId: {
            type: 'string',
            description: '可选：物价配置 ID，不填则使用系统当前激活区服物价',
          },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_knowledge',
      description:
        '使用中文 CJK BM25 全文检索引擎搜索本地攻略知识库 (knowledge/*.md)、历史对话、历史计算日志与记忆条目。',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: '检索关键词或问题，如 冰清诀、罗汉金钟、配速乱敏、地煞配置',
          },
          topK: {
            type: 'number',
            description: '返回条数上限（默认 6）',
          },
          sourceTypes: {
            type: 'array',
            items: {
              type: 'string',
              enum: ['chat', 'calculation', 'knowledge', 'memory', 'snapshot'],
            },
            description: '可选：限定检索来源类型',
          },
          squadId: {
            type: 'string',
            description: '可选：限定队伍范围',
          },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
];

// ============================================================================
// Tool Execution Context & Helpers
// ============================================================================

export interface ToolExecutionContext {
  data: LlmDataProvider;
  engine: EngineServiceContract['engine'];
  sessionSquadId?: string | null;
  sessionCharacterId?: string | null;
  activePriceProfile?: string;
}

export interface ExecutedToolResult {
  trace: ToolCallTrace;
  llmContent: string;
}

function asNumber(value: unknown, fieldName: string): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) {
    throw new Error(`参数 ${fieldName} 必须是有效数字`);
  }
  return n;
}

function asOptionalNumber(value: unknown): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : undefined;
}

function asBracket(value: unknown): LevelBracket {
  const n = asNumber(value, 'bracket');
  if (n === 69 || n === 89 || n === 115) return n;
  if (n <= 69) return 69;
  if (n <= 89) return 89;
  return 115;
}

function asPlayGoal(value: unknown): PlayGoal {
  const valid: PlayGoal[] = ['pve_hard', 'pve_daily', 'pvp_arena', 'pvp_top', 'balanced'];
  if (typeof value === 'string' && valid.includes(value as PlayGoal)) {
    return value as PlayGoal;
  }
  return 'pve_hard';
}

export function safeParseToolArguments(rawArgs: string): {
  args: Record<string, unknown>;
  parseError?: string;
} {
  const trimmed = rawArgs.trim();
  if (!trimmed) {
    return { args: {} };
  }
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return { args: parsed as Record<string, unknown> };
    }
    return {
      args: { value: parsed },
      parseError: '工具参数不是 JSON 对象',
    };
  } catch (err) {
    return {
      args: { _raw: trimmed.slice(0, 500) },
      parseError: `工具参数 JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function summarizeToolResult(toolName: string, output: unknown): string {
  if (!output || typeof output !== 'object') {
    return String(output ?? '完成');
  }
  const obj = output as Record<string, unknown>;

  switch (toolName) {
    case 'calc_gem_upgrade': {
      const gemType = String(obj.gemType ?? '宝石');
      const cur = Number(obj.currentLevel ?? 0);
      const tgt = Number(obj.targetLevel ?? 0);
      const count = Number(obj.level1GemsNeeded ?? 0);
      const cost = obj.cost as { silver?: number; equivalentGold?: number } | undefined;
      return `${gemType} ${cur}→${tgt}级：需1级宝石 ${count} 颗，银币 ${Math.round(cost?.silver ?? 0).toLocaleString()}（折合 ${Math.round(cost?.equivalentGold ?? 0).toLocaleString()} 金币）`;
    }
    case 'calc_cultivation': {
      const track = String(obj.trackName ?? '修炼');
      const cur = Number(obj.currentLevel ?? 0);
      const tgt = Number(obj.cappedTargetLevel ?? obj.targetLevel ?? 0);
      const exp = Number(obj.expNeeded ?? 0);
      const cost = obj.cost as { silver?: number; equivalentGold?: number } | undefined;
      return `${track} ${cur}→${tgt}级：需经验 ${exp.toLocaleString()}，银币 ${Math.round(cost?.silver ?? 0).toLocaleString()}（折合 ${Math.round(cost?.equivalentGold ?? 0).toLocaleString()} 金币）`;
    }
    case 'check_speed_chain': {
      return typeof obj.summaryText === 'string' && obj.summaryText
        ? obj.summaryText
        : `配速链检测完成（乱敏风险: ${obj.hasChaosRisk ? '有' : '无'}）`;
    }
    case 'check_stunt_coverage': {
      return typeof obj.summaryText === 'string' && obj.summaryText
        ? obj.summaryText
        : `特技覆盖率 ${String(obj.overallCoveragePercent ?? 0)}%`;
    }
    case 'check_pet_pool': {
      return typeof obj.summaryText === 'string' && obj.summaryText
        ? obj.summaryText
        : '召唤灵池审计完成';
    }
    case 'analyze_character': {
      const name = String(obj.characterName ?? '角色');
      const recs = Array.isArray(obj.recommendations) ? obj.recommendations.length : 0;
      return `${name} 客观体检完成，生成 ${recs} 条按性价比排序的提升建议`;
    }
    case 'analyze_squad': {
      const name = String(obj.squadName ?? '队伍');
      const recs = Array.isArray(obj.topRecommendations) ? obj.topRecommendations.length : 0;
      return `队伍「${name}」全队诊断完成，生成 ${recs} 条协同提升建议`;
    }
    case 'compare_candidates': {
      return typeof obj.verdictSummary === 'string' && obj.verdictSummary
        ? obj.verdictSummary
        : '候选角色横向对比完成';
    }
    case 'get_server_prices': {
      const serverName = String(obj.serverName ?? '默认区服');
      const ratio = Number(obj.silverPerGold ?? 100);
      return `已读取区服「${serverName}」物价表（1金币 = ${ratio}银币）`;
    }
    case 'search_knowledge': {
      const hits = Array.isArray(output) ? output.length : 0;
      return `检索命中 ${hits} 条本地知识库/历史记录`;
    }
    default:
      return `${toolName} 执行完成`;
  }
}

function serializeForLlm(output: unknown): string {
  const raw = JSON.stringify(output);
  if (raw.length <= MAX_TOOL_OUTPUT_CHARS) {
    return raw;
  }

  // Preserve compactMarkdownSummary & key audit arrays when truncating large reports
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    const obj = output as Record<string, unknown>;
    const compact: Record<string, unknown> = {};
    for (const key of [
      'squadId',
      'squadName',
      'characterId',
      'characterName',
      'bracket',
      'goal',
      'compactMarkdownSummary',
      'speedChain',
      'stuntCoverage',
      'petPool',
      'budgetAllocationPlan',
      'verdictSummary',
      'candidates',
    ]) {
      if (key in obj) {
        compact[key] = obj[key];
      }
    }
    if (Array.isArray(obj.topRecommendations)) {
      compact.topRecommendations = obj.topRecommendations.slice(0, 15);
    }
    if (Array.isArray(obj.recommendations)) {
      compact.recommendations = obj.recommendations.slice(0, 15);
    }
    const compactStr = JSON.stringify(compact);
    if (compactStr.length <= MAX_TOOL_OUTPUT_CHARS) {
      return compactStr;
    }
    return `${compactStr.slice(0, MAX_TOOL_OUTPUT_CHARS - 60)}..."[truncated]"}`;
  }

  return `${raw.slice(0, MAX_TOOL_OUTPUT_CHARS - 40)}...[truncated]`;
}

export async function executeToolCall(
  toolCallId: string,
  toolName: string,
  rawArgs: string,
  ctx: ToolExecutionContext,
): Promise<ExecutedToolResult> {
  const startedAt = Date.now();
  const { args, parseError } = safeParseToolArguments(rawArgs);

  let resolvedSquadId: string | null | undefined = ctx.sessionSquadId;
  let resolvedCharacterId: string | null | undefined = ctx.sessionCharacterId;

  try {
    if (parseError) {
      throw new Error(parseError);
    }

    let output: unknown;
    let normalizedInput: Record<string, unknown> = { ...args };

    switch (toolName) {
      case 'analyze_character': {
        const characterId =
          typeof args.characterId === 'string' && args.characterId.trim()
            ? args.characterId.trim()
            : (ctx.sessionCharacterId ?? undefined);
        if (!characterId) {
          throw new Error('缺少 characterId 参数，且当前对话未绑定角色');
        }
        resolvedCharacterId = characterId;
        const input = {
          characterId,
          snapshotId: typeof args.snapshotId === 'string' ? args.snapshotId : undefined,
          bracket: args.bracket !== undefined ? asBracket(args.bracket) : undefined,
          goal: args.goal !== undefined ? asPlayGoal(args.goal) : undefined,
          priceProfileId:
            typeof args.priceProfileId === 'string'
              ? args.priceProfileId
              : ctx.activePriceProfile,
        };
        normalizedInput = input;
        output = await ctx.engine.analyzeCharacter(input);
        break;
      }

      case 'analyze_squad': {
        const squadId =
          typeof args.squadId === 'string' && args.squadId.trim()
            ? args.squadId.trim()
            : (ctx.sessionSquadId ?? undefined);
        if (!squadId) {
          throw new Error('缺少 squadId 参数，且当前对话未绑定队伍');
        }
        resolvedSquadId = squadId;
        const input = {
          squadId,
          budgetGold: asOptionalNumber(args.budgetGold),
          priceProfileId:
            typeof args.priceProfileId === 'string'
              ? args.priceProfileId
              : ctx.activePriceProfile,
        };
        normalizedInput = input;
        output = await ctx.engine.analyzeSquad(input);
        break;
      }

      case 'calc_gem_upgrade': {
        const gemType = typeof args.gemType === 'string' ? args.gemType.trim() : '';
        if (!gemType) {
          throw new Error('缺少必填参数 gemType（宝石名称）');
        }
        const input = {
          gemType,
          currentLevel: asNumber(args.currentLevel, 'currentLevel'),
          targetLevel: asNumber(args.targetLevel, 'targetLevel'),
          silverPerLevel1Gem: asOptionalNumber(args.silverPerLevel1Gem),
          silverPerGold: asOptionalNumber(args.silverPerGold),
        };
        normalizedInput = input;
        output = await ctx.engine.calcGemUpgrade(input);
        break;
      }

      case 'calc_cultivation': {
        const trackName =
          typeof args.trackName === 'string' && args.trackName.trim()
            ? args.trackName.trim()
            : '攻法修炼';
        const input = {
          trackName,
          currentLevel: asNumber(args.currentLevel, 'currentLevel'),
          targetLevel: asNumber(args.targetLevel, 'targetLevel'),
          bracket: asBracket(args.bracket),
          silverPerExp: asOptionalNumber(args.silverPerExp),
          silverPerGold: asOptionalNumber(args.silverPerGold),
        };
        normalizedInput = input;
        output = await ctx.engine.calcCultivation(input);
        break;
      }

      case 'check_speed_chain': {
        const squadId =
          typeof args.squadId === 'string' && args.squadId.trim()
            ? args.squadId.trim()
            : (ctx.sessionSquadId ?? undefined);
        if (!squadId) {
          throw new Error('缺少 squadId 参数，且当前对话未绑定队伍');
        }
        resolvedSquadId = squadId;
        normalizedInput = { squadId };
        output = await ctx.engine.checkSpeedChain(squadId);
        break;
      }

      case 'check_stunt_coverage': {
        const squadId =
          typeof args.squadId === 'string' && args.squadId.trim()
            ? args.squadId.trim()
            : (ctx.sessionSquadId ?? undefined);
        if (!squadId) {
          throw new Error('缺少 squadId 参数，且当前对话未绑定队伍');
        }
        resolvedSquadId = squadId;
        normalizedInput = { squadId };
        output = await ctx.engine.checkStuntCoverage(squadId);
        break;
      }

      case 'check_pet_pool': {
        const squadId =
          typeof args.squadId === 'string' && args.squadId.trim()
            ? args.squadId.trim()
            : (ctx.sessionSquadId ?? undefined);
        if (!squadId) {
          throw new Error('缺少 squadId 参数，且当前对话未绑定队伍');
        }
        resolvedSquadId = squadId;
        normalizedInput = { squadId };
        output = await ctx.engine.checkPetPool(squadId);
        break;
      }

      case 'compare_candidates': {
        const rawIds = Array.isArray(args.characterIds)
          ? args.characterIds.filter(
              (id): id is string => typeof id === 'string' && id.trim().length > 0,
            )
          : [];
        if (rawIds.length < 2) {
          throw new Error('compare_candidates 需要至少 2 个 characterIds');
        }
        const squadId =
          typeof args.squadId === 'string' && args.squadId.trim()
            ? args.squadId.trim()
            : (ctx.sessionSquadId ?? undefined);
        resolvedSquadId = squadId;
        const input = {
          characterIds: rawIds,
          bracket: asBracket(args.bracket),
          goal: asPlayGoal(args.goal),
          squadId,
          priceProfileId:
            typeof args.priceProfileId === 'string'
              ? args.priceProfileId
              : ctx.activePriceProfile,
        };
        normalizedInput = input;
        output = await ctx.engine.compareCandidates(input);
        break;
      }

      case 'get_server_prices': {
        const profileId =
          typeof args.profileId === 'string' && args.profileId.trim()
            ? args.profileId.trim()
            : ctx.activePriceProfile;
        normalizedInput = { profileId };
        output = await ctx.data.workspace.getPrices(profileId);
        break;
      }

      case 'search_knowledge': {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) {
          throw new Error('缺少必填参数 query（搜索关键词）');
        }
        const validSources = new Set([
          'chat',
          'calculation',
          'knowledge',
          'memory',
          'snapshot',
        ]);
        const sourceTypes = Array.isArray(args.sourceTypes)
          ? (args.sourceTypes.filter(
              (s): s is 'chat' | 'calculation' | 'knowledge' | 'memory' | 'snapshot' =>
                typeof s === 'string' && validSources.has(s),
            ))
          : undefined;
        const squadId =
          typeof args.squadId === 'string' && args.squadId.trim()
            ? args.squadId.trim()
            : (ctx.sessionSquadId ?? undefined);
        const input = {
          query,
          topK: asOptionalNumber(args.topK) ?? 6,
          sourceTypes: sourceTypes && sourceTypes.length > 0 ? sourceTypes : undefined,
          squadId,
        };
        normalizedInput = input;
        output = await ctx.data.workspace.search(input);
        break;
      }

      default:
        throw new Error(`未知的工具名称: ${toolName}`);
    }

    const durationMs = Math.max(0, Date.now() - startedAt);
    const resultSummary = summarizeToolResult(toolName, output);

    // Persist audit record to calculation_logs
    try {
      await ctx.data.logCalculation({
        squadId: resolvedSquadId ?? null,
        characterId: resolvedCharacterId ?? null,
        toolName,
        input: normalizedInput,
        output,
        summaryText: resultSummary,
      });
    } catch {
      // Never abort the conversation turn due to audit log write failure
    }

    const trace: ToolCallTrace = {
      id: toolCallId,
      toolName,
      args: normalizedInput,
      resultSummary,
      resultJson: output,
      durationMs,
      status: 'success',
    };

    return {
      trace,
      llmContent: serializeForLlm(output),
    };
  } catch (err) {
    const durationMs = Math.max(0, Date.now() - startedAt);
    const errorMsg = err instanceof Error ? err.message : String(err);

    try {
      await ctx.data.logCalculation({
        squadId: resolvedSquadId ?? null,
        characterId: resolvedCharacterId ?? null,
        toolName,
        input: args,
        output: { error: errorMsg },
        summaryText: `[错误] ${toolName}: ${errorMsg}`,
      });
    } catch {
      // Ignore audit error
    }

    const trace: ToolCallTrace = {
      id: toolCallId,
      toolName,
      args,
      resultSummary: `调用失败: ${errorMsg}`,
      durationMs,
      status: 'error',
      error: errorMsg,
    };

    return {
      trace,
      llmContent: JSON.stringify({ error: errorMsg }),
    };
  }
}
