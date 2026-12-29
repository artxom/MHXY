/**
 * MHXY CBG Squad Analyzer — Post-Chat Memory Distillation & Session Titling
 *
 * Uses the configured `fast` slot (automatically falling back to `reasoning`
 * if `fast.apiKey` is empty) to extract 0–3 durable, deduplicated memory
 * proposals (`budget`, `speed_goal`, `adopted_plan`, `shopping_list`,
 * `milestone`), persist them as `status: 'proposed'`, and push them to UI.
 */

import type {
  AppSettings,
  ChatSessionRecord,
  LlmModelSlotConfig,
  MemoryCategory,
  MemoryEntry,
  MemoryProposal,
} from '../../../src/shared/types';
import type { MainEventEmitter } from '../../main';
import {
  OpenAiCompatibleClient,
  isLocalhostUrl,
  isTemperatureUnsupportedError,
} from './client';
import type { LlmDataProvider } from './types';

const MAX_PROPOSALS = 3;

const VALID_CATEGORIES = new Set<MemoryCategory>([
  'budget',
  'speed_goal',
  'adopted_plan',
  'shopping_list',
  'milestone',
  'preference',
  'other',
]);

const DEFAULT_TITLES = new Set(['', '新对话', '未命名对话', 'New Chat']);

export function resolveFastOrFallbackSlot(settings: AppSettings): LlmModelSlotConfig {
  const fast = settings.llm.fast;
  if (fast.apiKey?.trim()) {
    return fast;
  }
  return settings.llm.reasoning;
}

function normalizeForDedup(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s,.;:!?，。；：！？、\-•·"'“”‘’()（）[\]【】{}《》]/g, '');
}

function isDuplicateContent(candidate: string, existingNormalized: string[]): boolean {
  const norm = normalizeForDedup(candidate);
  if (norm.length < 4) return true;
  for (const prev of existingNormalized) {
    if (!prev) continue;
    if (norm === prev) return true;
    // Catch near-duplicate substring variants
    const shorter = norm.length <= prev.length ? norm : prev;
    const longer = norm.length > prev.length ? norm : prev;
    if (shorter.length >= 10 && longer.includes(shorter)) {
      return true;
    }
  }
  return false;
}

interface RawProposalCandidate {
  scope?: string;
  category?: string;
  content?: string;
}

export function parseDistillationJson(rawText: string): RawProposalCandidate[] {
  // Strip inline <think>...</think> blocks if a reasoning model fell back
  const cleaned = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (!cleaned) return [];

  const candidatesToTry: string[] = [];

  // 1. Markdown fenced JSON block
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    candidatesToTry.push(fenceMatch[1].trim());
  }

  // 2. Full trimmed response
  candidatesToTry.push(cleaned);

  // 3. First [...] array substring
  const arrayStart = cleaned.indexOf('[');
  const arrayEnd = cleaned.lastIndexOf(']');
  if (arrayStart !== -1 && arrayEnd > arrayStart) {
    candidatesToTry.push(cleaned.slice(arrayStart, arrayEnd + 1));
  }

  for (const text of candidatesToTry) {
    try {
      const parsed: unknown = JSON.parse(text);
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (item): item is RawProposalCandidate =>
            Boolean(item) && typeof item === 'object',
        );
      }
      if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;
        const arr = obj.proposals ?? obj.memories ?? obj.items ?? obj.facts;
        if (Array.isArray(arr)) {
          return arr.filter(
            (item): item is RawProposalCandidate =>
              Boolean(item) && typeof item === 'object',
          );
        }
      }
    } catch {
      // Try next candidate slice
    }
  }

  return [];
}

function normalizeScope(
  rawScope: string | undefined,
  session: ChatSessionRecord,
): { scope: 'global' | 'squad' | 'character'; scopeId?: string } {
  if (rawScope === 'character' && session.characterId) {
    return { scope: 'character', scopeId: session.characterId };
  }
  if (rawScope === 'squad' && session.squadId) {
    return { scope: 'squad', scopeId: session.squadId };
  }
  if (rawScope === 'global') {
    return { scope: 'global', scopeId: undefined };
  }
  // Default to the most specific bound context
  if (session.squadId) {
    return { scope: 'squad', scopeId: session.squadId };
  }
  if (session.characterId) {
    return { scope: 'character', scopeId: session.characterId };
  }
  return { scope: 'global', scopeId: undefined };
}

function normalizeCategory(rawCategory: string | undefined): MemoryCategory {
  if (rawCategory && VALID_CATEGORIES.has(rawCategory as MemoryCategory)) {
    return rawCategory as MemoryCategory;
  }
  return 'other';
}

export interface DistillMemoryParams {
  sessionId: string;
  data: LlmDataProvider;
  client: OpenAiCompatibleClient;
  events: MainEventEmitter;
}

export async function distillSessionMemory(
  params: DistillMemoryParams,
): Promise<MemoryProposal[]> {
  const { sessionId, data, client, events } = params;

  const session = await data.chat.getSession(sessionId);
  if (!session) {
    throw new Error(`未找到对话会话: ${sessionId}`);
  }

  const messages = await data.chat.getMessages(sessionId);
  const relevantMessages = messages
    .filter((m) => (m.role === 'user' || m.role === 'assistant') && m.content.trim())
    .slice(-10);

  if (relevantMessages.length < 2) {
    return [];
  }

  const settings = await data.settings.get();
  const slotConfig = resolveFastOrFallbackSlot(settings);
  if (
    !slotConfig.baseUrl?.trim() ||
    !slotConfig.model?.trim() ||
    (!slotConfig.apiKey?.trim() && !isLocalhostUrl(slotConfig.baseUrl))
  ) {
    return [];
  }

  // Gather existing active & proposed memories for deduplication
  const existingQueries: Array<Promise<MemoryEntry[]>> = [
    data.memory.list({ scope: 'global', status: 'active' }),
    data.memory.list({ scope: 'global', status: 'proposed' }),
  ];
  if (session.squadId) {
    existingQueries.push(
      data.memory.list({ scope: 'squad', scopeId: session.squadId, status: 'active' }),
      data.memory.list({
        scope: 'squad',
        scopeId: session.squadId,
        status: 'proposed',
      }),
    );
  }
  if (session.characterId) {
    existingQueries.push(
      data.memory.list({
        scope: 'character',
        scopeId: session.characterId,
        status: 'active',
      }),
      data.memory.list({
        scope: 'character',
        scopeId: session.characterId,
        status: 'proposed',
      }),
    );
  }

  const existingGroups = await Promise.all(
    existingQueries.map((p) => p.catch(() => [] as MemoryEntry[])),
  );
  const existingEntries: MemoryEntry[] = [];
  const seenIds = new Set<string>();
  for (const group of existingGroups) {
    for (const item of group) {
      if (seenIds.has(item.id)) continue;
      seenIds.add(item.id);
      existingEntries.push(item);
    }
  }

  const existingListText =
    existingEntries.length > 0
      ? existingEntries.map((m) => `- [${m.category}] ${m.content}`).join('\n')
      : '（暂无已有记忆）';

  const transcript = relevantMessages
    .map((m) => {
      const roleLabel = m.role === 'user' ? '用户' : '顾问';
      const clipped =
        m.content.length > 1200 ? `${m.content.slice(0, 1200)}...` : m.content;
      return `${roleLabel}: ${clipped}`;
    })
    .join('\n\n');

  const prompt = `请从以下梦幻西游手游策略对话中，提炼 0 到 3 条高价值、可长期复用的事实或决策（不要重复已有记忆，不要提炼寒暄或通用常识）。

可选 category 仅限：
- "budget"（明确预算上限、货币约束、零金币/银币约束）
- "speed_goal"（队伍配速目标、速度梯队约定、配速宠速度线）
- "adopted_plan"（用户已确认或采纳的提升/改造方案）
- "shopping_list"（明确的藏宝阁或摆摊采购清单、目标装备/特技/召唤灵）
- "milestone"（已完成的阶段性进展或关键节点）

可选 scope：${session.squadId ? '"squad" 或 "global"' : session.characterId ? '"character" 或 "global"' : '"global"'}。

【已有记忆（禁止重复提炼）】：
${existingListText}

【对话记录】：
${transcript}

请严格只输出一个 JSON 数组（若无可提炼条目则输出 []），不要输出任何额外解释文字。格式示例：
[{"scope":"squad","category":"budget","content":"五开金币预算上限 50 万，优先用闲置银币补双孔低段宝石"}]`;

  let completion;
  try {
    completion = await client.completeChat({
      slot: slotConfig,
      messages: [
        {
          role: 'system',
          content:
            '你是精准的结构化记忆提炼助手。你只返回合法的 JSON 数组，不输出多余说明。',
        },
        { role: 'user', content: prompt },
      ],
      maxTokens: Math.min(slotConfig.maxTokens ?? 1024, 1024),
      temperature: 0.1,
    });
  } catch (err) {
    if (isTemperatureUnsupportedError(err)) {
      completion = await client.completeChat({
        slot: slotConfig,
        messages: [
          {
            role: 'system',
            content:
              '你是精准的结构化记忆提炼助手。你只返回合法的 JSON 数组，不输出多余说明。',
          },
          { role: 'user', content: prompt },
        ],
        maxTokens: Math.min(slotConfig.maxTokens ?? 1024, 1024),
        omitTemperature: true,
      });
    } else {
      throw err;
    }
  }

  const parsedCandidates = parseDistillationJson(completion.content);
  if (parsedCandidates.length === 0) {
    return [];
  }

  const existingNormalized = existingEntries.map((m) => normalizeForDedup(m.content));
  const newProposals: MemoryProposal[] = [];

  for (const raw of parsedCandidates) {
    if (newProposals.length >= MAX_PROPOSALS) break;
    const content = typeof raw.content === 'string' ? raw.content.trim() : '';
    if (!content) continue;
    if (isDuplicateContent(content, existingNormalized)) continue;

    const { scope, scopeId } = normalizeScope(raw.scope, session);
    const category = normalizeCategory(raw.category);

    const proposal: MemoryProposal = {
      scope,
      scopeId,
      category,
      content,
      status: 'proposed',
      sourceSessionId: sessionId,
    };

    await data.memory.create({
      scope: proposal.scope,
      scopeId: proposal.scopeId,
      category: proposal.category,
      content: proposal.content,
      status: 'proposed',
      sourceSessionId: sessionId,
    });

    existingNormalized.push(normalizeForDedup(content));
    newProposals.push(proposal);
  }

  if (newProposals.length > 0) {
    events.emitChatStream({
      type: 'memory_proposals',
      sessionId,
      proposals: newProposals,
    });
  }

  return newProposals;
}

export async function maybeGenerateSessionTitle(params: {
  session: ChatSessionRecord;
  userMessage: string;
  assistantReply: string;
  settings: AppSettings;
  data: LlmDataProvider;
  client: OpenAiCompatibleClient;
}): Promise<void> {
  const { session, userMessage, assistantReply, settings, data, client } = params;
  if (!DEFAULT_TITLES.has((session.title ?? '').trim())) {
    return;
  }

  const fallbackTitle = userMessage
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 18);

  const slotConfig = resolveFastOrFallbackSlot(settings);
  const canCallLlm =
    Boolean(slotConfig.baseUrl?.trim()) &&
    Boolean(slotConfig.model?.trim()) &&
    (Boolean(slotConfig.apiKey?.trim()) || isLocalhostUrl(slotConfig.baseUrl));

  if (!canCallLlm) {
    if (fallbackTitle) {
      await data.chat.updateSessionTitle(session.id, fallbackTitle);
    }
    return;
  }

  try {
    const res = await client.completeChat({
      slot: {
        ...slotConfig,
        timeoutMs: Math.min(slotConfig.timeoutMs ?? 15_000, 15_000),
      },
      messages: [
        {
          role: 'system',
          content:
            '请为以下梦幻西游手游策略问答生成一个极简中文会话标题，不超过 16 个汉字，不要加引号、书名号或标点。只输出标题本身。',
        },
        {
          role: 'user',
          content: `用户提问：${userMessage.slice(0, 300)}\n顾问回复摘要：${assistantReply.slice(0, 300)}`,
        },
      ],
      maxTokens: 32,
      omitTemperature: true,
    });

    const cleaned = res.content
      .replace(/<think>[\s\S]*?<\/think>/gi, '')
      .replace(/^["'“”《》【】\s]+|["'“”《》【】\s。！!？?]+$/g, '')
      .trim()
      .slice(0, 24);

    if (cleaned) {
      await data.chat.updateSessionTitle(session.id, cleaned);
      return;
    }
  } catch {
    // Fallback gracefully to truncated prompt
  }

  if (fallbackTitle) {
    await data.chat.updateSessionTitle(session.id, fallbackTitle);
  }
}
