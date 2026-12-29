/**
 * MHXY CBG Squad Analyzer — 3-Layer Context Assembler
 *
 * Layer 1 (Always-On):
 *   - Compact state of active Squad (or single Character) snapshot(s)
 *   - Deterministic Engine pre-check `compactMarkdownSummary`
 *   - Active long-term memory ledger (`global` + active `squadId` / `characterId`)
 *
 * Layer 2 (Top-K Recall):
 *   - CJK BM25 search across `knowledge`, `chat`, `calculation`, and `memory`
 *   - Injected as compact attributed citations
 *
 * Layer 3 (Live Tool Calling):
 *   - Handled in the streaming orchestrator (`index.ts`) using `tools.ts`
 */

import type {
  AppSettings,
  CharacterRecord,
  CharacterSnapshot,
  ChatSessionRecord,
  MemoryEntry,
  SearchHit,
  SquadRecord,
} from '../../../src/shared/types';
import type { EngineServiceContract } from '../../main';
import type { AssembledContext, LlmDataProvider, OpenAiMessage } from './types';

const MAX_HISTORY_MESSAGES = 20;
const MAX_HISTORY_CHARS = 18_000;
const MAX_RECALL_SNIPPET_CHARS = 320;

export const SYSTEM_PROMPT = `你是「梦幻西游手游」藏宝阁角色评估与五开低成本提升策略顾问。你必须遵循以下核心铁律：

1. **确定性数值优先，严禁心算**：
   - 严禁凭记忆心算宝石合成颗数（2^(n-1) 指数递增）、双孔非对称宝石差价、修炼经验与银币开销、速度差防乱敏比例（战斗 ±5% 波动，相邻梯队安全差需 >= 10%）或银币/金币折算。
   - 只要回答涉及具体计算、配速校验、特技覆盖、召唤灵审计、角色/队伍诊断或藏宝阁多号对比，必须调用对应的确定性数值工具（如 \`calc_gem_upgrade\`、\`calc_cultivation\`、\`check_speed_chain\`、\`check_stunt_coverage\`、\`check_pet_pool\`、\`analyze_squad\`、\`analyze_character\`、\`compare_candidates\`、\`get_server_prices\`），并严格以工具返回的数据作为依据。

2. **严格区分双货币（银币 vs 金币 / RMB）**：
   - 优先挖掘「零金币·纯闲置银币可立即提升」的免费战力（例如：利用号上闲置银币补齐双孔装备低段宝石如 8+9→9+9、点满未满修炼、升级核心被动法宝）。
   - 金币预算与银币分开核算（默认 100 银币 = 1 金币，具体以区服物价表为准），清晰标出每一项建议需要多少银币、多少金币以及单位属性性价比，绝不把银币花销混同为金币花销。

3. **五开协同与防乱敏铁律**：
   - 速度链遵循「封系 > 辅助 > 物理 > 法系 > 龟速」，配速血宠需高于对应人物速度 >= 10% 以防止 ±5% 战斗波动导致乱敏。
   - 发现乱敏风险时，优先推荐**零成本调整方案**（调整属性点，1 敏捷 = 1.5 速度；调整风袋/变身卡/星印微调），再考虑升级黑宝石。
   - 统筹五开全局：补齐核心大特技（罗汉金钟、晶清诀/玉清诀等）及对应愤怒腰带、避免无意义重复特技、补足召唤灵池短板（首发攻/群法/配速/龟速/功能宠）。

4. **输出风格**：
   - 客观、简洁、直接可落地。给出按「性价比 / 优先级」排序的执行清单（P0 零金币立升 -> P1 高性价比金币 -> P2 全队短板补齐 -> P3 长期规划），明确标注具体操作对象（角色名/装备位/宝石孔位）、花费与收益。
   - 若引用了知识库攻略、历史计算日志或长期记忆中的结论，简要注明来源。`;

const ROLE_LABELS: Record<string, string> = {
  seal: '封系',
  support: '辅助',
  physical: '物理',
  magic: '法系',
};

const GOAL_LABELS: Record<string, string> = {
  pve_hard: '难度PVE(地煞/星官/泡泡王)',
  pve_daily: '日常一条',
  pvp_arena: 'PVP剑会/帮战/华山',
  pvp_top: '顶尖PVP/X9',
  balanced: '难度PVE与PVP兼顾',
};

const SLOT_LABELS: Record<string, string> = {
  weapon: '武器',
  helmet: '头盔',
  necklace: '项链',
  armor: '衣甲',
  belt: '腰带',
  boots: '鞋子',
};

function formatWan(num: number): string {
  if (!Number.isFinite(num)) return '0';
  if (Math.abs(num) >= 10_000) {
    return `${(num / 10_000).toFixed(1)}万`;
  }
  return String(Math.round(num));
}

function formatCompactSnapshot(
  snapshot: CharacterSnapshot,
  character?: CharacterRecord | null,
): string {
  const b = snapshot.basic;
  const p = snapshot.panel;
  const role = character?.roleOverride ?? b.role;
  const alias = character?.alias ? ` (${character.alias})` : '';

  const lines: string[] = [];
  lines.push(
    `### ${b.name}${alias} [characterId: \`${snapshot.characterId}\`] — ${b.level}级(${b.bracket}段) ${b.sect} (${ROLE_LABELS[role] ?? role}) | 评分 ${b.score} | CBG ¥${b.priceRmb}`,
  );
  lines.push(
    `- **货币**: 闲置银币 ${formatWan(snapshot.currency.silver)} (${snapshot.currency.silver.toLocaleString()}) | 金币 ${formatWan(snapshot.currency.gold)} (${snapshot.currency.gold.toLocaleString()})`,
  );

  const panelParts = [
    `气血 ${p.hp}`,
    `物伤 ${p.physAtk}`,
    `物防 ${p.physDef}`,
    `法伤 ${p.magicAtk}`,
    `法防 ${p.magicDef}`,
    `速度 ${p.speed}`,
  ];
  if (p.healPower) panelParts.push(`治疗 ${p.healPower}`);
  if (p.sealHit) panelParts.push(`封命中 ${p.sealHit}`);
  if (p.sealResist) panelParts.push(`抗封 ${p.sealResist}`);
  lines.push(`- **面板**: ${panelParts.join(' / ')}`);

  const equipped = snapshot.equipments.filter((e) => e.equipped);
  if (equipped.length > 0) {
    const eqSummary = equipped.map((eq) => {
      const slotLabel = SLOT_LABELS[eq.slot] ?? eq.slot;
      const g1 = eq.gems[0];
      const g2 = eq.gems[1];
      const gemStr = `${g1.level}+${g2.level}${g1.gemType || g2.gemType || '空'}`;
      const tags = [
        ...(eq.hasAngry ? ['愤怒'] : []),
        ...(eq.isSimple ? ['简易'] : []),
        ...eq.stunts,
      ];
      return `${slotLabel}(${eq.level}级,${gemStr}${tags.length ? `,${tags.join('/')}` : ''})`;
    });
    lines.push(`- **装备与双孔宝石**: ${eqSummary.join(' | ')}`);
  }

  const c = snapshot.cultivation;
  lines.push(
    `- **修炼 (上限${c.maxCap})**: 人物 攻${c.character.attack}/物防${c.character.physDef}/法防${c.character.magicDef}/抗封${c.character.antiSeal} | 宠物 攻${c.pet.attack}/物防${c.pet.physDef}/法防${c.pet.magicDef}/抗封${c.pet.antiSeal}`,
  );

  const sysParts: string[] = [];
  if (snapshot.qiling.activeSetName) {
    sysParts.push(
      `器灵:${snapshot.qiling.activeSetName}(${snapshot.qiling.activePieceCount}件)`,
    );
  } else {
    sysParts.push(`器灵:无套装(${snapshot.qiling.pieces.length}散件)`);
  }
  sysParts.push(
    `星盘:${snapshot.starChart.activeSkillName ?? '未激活'}(星印${snapshot.starChart.xingyins.filter((x) => x.equipped !== false).length})`,
  );
  sysParts.push(`轮回令:${snapshot.lunhui.filter((l) => l.equipped !== false).length}件`);
  sysParts.push(
    `法宝:${snapshot.fabao.length}件(满级${snapshot.fabao.filter((f) => f.level >= f.maxLevel).length})`,
  );
  sysParts.push(`潜能果:${snapshot.potentials.totalFruits}/${snapshot.potentials.maxCap}`);
  lines.push(`- **养成系统**: ${sysParts.join(' | ')}`);

  if (snapshot.pets.length > 0) {
    const petBriefs = snapshot.pets
      .slice(0, 6)
      .map(
        (pet) =>
          `${pet.name}(${pet.inferredRole ?? pet.species},速${pet.stats.speed},技${pet.skills.length})`,
      );
    const more = snapshot.pets.length > 6 ? ` 等共${snapshot.pets.length}只` : '';
    lines.push(`- **召唤灵 (${snapshot.pets.length}只)**: ${petBriefs.join('、')}${more}`);
  }

  return lines.join('\n');
}

function formatSquadHeader(squad: SquadRecord): string {
  const parts = [
    `队伍「${squad.name}」 [squadId: \`${squad.id}\`]`,
    `等级段: ${squad.bracket}`,
    `目标: ${GOAL_LABELS[squad.goal] ?? squad.goal}`,
  ];
  if (squad.serverName) parts.push(`区服: ${squad.serverName}`);
  if (typeof squad.budgetGold === 'number') {
    parts.push(`金币预算: ${formatWan(squad.budgetGold)} (${squad.budgetGold.toLocaleString()})`);
  }
  if (typeof squad.budgetRmb === 'number') {
    parts.push(`RMB预算: ¥${squad.budgetRmb}`);
  }
  let out = parts.join(' | ');
  if (squad.notes?.trim()) {
    out += `\n- **队伍备注**: ${squad.notes.trim()}`;
  }
  return out;
}

function formatMemoryLedger(memories: MemoryEntry[]): string {
  if (memories.length === 0) return '';
  return memories
    .map((m) => `- [${m.scope}/${m.category}] ${m.content}`)
    .join('\n');
}

function formatRecallHits(hits: SearchHit[]): string {
  if (hits.length === 0) return '';
  return hits
    .map((hit, idx) => {
      const snippet = hit.snippet.trim().replace(/\s+/g, ' ');
      const clipped =
        snippet.length > MAX_RECALL_SNIPPET_CHARS
          ? `${snippet.slice(0, MAX_RECALL_SNIPPET_CHARS)}...`
          : snippet;
      return `[${idx + 1}] (来源: ${hit.sourceType} | 标题: ${hit.title} | 引用: ${hit.sourceRef})\n${clipped}`;
    })
    .join('\n\n');
}

export interface AssembleContextParams {
  session: ChatSessionRecord;
  userMessage: string;
  excludeMessageId?: string;
  enableRecall?: boolean;
  settings: AppSettings;
  data: LlmDataProvider;
  engine: EngineServiceContract['engine'];
}

export async function assembleContext(
  params: AssembleContextParams,
): Promise<AssembledContext> {
  const {
    session,
    userMessage,
    excludeMessageId,
    enableRecall = true,
    settings,
    data,
    engine,
  } = params;

  // ==========================================================================
  // Layer 1: Always-On Compact Ground Truth + Pre-Check + Active Memories
  // ==========================================================================
  const layer1Sections: string[] = [];
  let precheckSummary: string | undefined;

  if (session.squadId) {
    const [squad, members] = await Promise.all([
      data.squad.get(session.squadId),
      data.getSquadMemberSnapshots(session.squadId),
    ]);

    if (squad) {
      layer1Sections.push(`## 当前绑定队伍\n${formatSquadHeader(squad)}`);
    }
    if (members.length > 0) {
      const memberCards = members
        .map(({ character, snapshot }) => formatCompactSnapshot(snapshot, character))
        .join('\n\n');
      layer1Sections.push(`## 队伍成员实时快照 (${members.length}人)\n${memberCards}`);

      try {
        const squadReport = await engine.analyzeSquad({
          squadId: session.squadId,
          budgetGold: squad?.budgetGold,
          priceProfileId: settings.activePriceProfile,
        });
        const summary =
          squadReport.compactMarkdownSummary?.trim() ||
          [
            squadReport.speedChain?.summaryText,
            squadReport.stuntCoverage?.summaryText,
            squadReport.petPool?.summaryText,
          ]
            .filter(Boolean)
            .join('\n');
        if (summary) {
          precheckSummary = summary;
          layer1Sections.push(`## 确定性引擎预检摘要 (Layer 1)\n${summary}`);
        }
      } catch {
        // Degrade cleanly if engine pre-check cannot run on partial data
      }
    }
  } else if (session.characterId) {
    const character = await data.character.get(session.characterId);
    const snapshot =
      character?.latestSnapshot ?? (await data.getLatestSnapshot(session.characterId));

    if (snapshot) {
      layer1Sections.push(
        `## 当前绑定角色快照\n${formatCompactSnapshot(snapshot, character)}`,
      );
      try {
        const charReport = await engine.analyzeCharacter({
          characterId: session.characterId,
          snapshotId: snapshot.id,
          priceProfileId: settings.activePriceProfile,
        });
        if (charReport.compactMarkdownSummary?.trim()) {
          precheckSummary = charReport.compactMarkdownSummary.trim();
          layer1Sections.push(
            `## 确定性引擎预检摘要 (Layer 1)\n${precheckSummary}`,
          );
        }
      } catch {
        // Degrade cleanly
      }
    }
  }

  // Active long-term memories: global + bound squad + bound character
  const memoryQueries: Array<Promise<MemoryEntry[]>> = [
    data.memory.list({ scope: 'global', status: 'active' }),
  ];
  if (session.squadId) {
    memoryQueries.push(
      data.memory.list({
        scope: 'squad',
        scopeId: session.squadId,
        status: 'active',
      }),
    );
  }
  if (session.characterId) {
    memoryQueries.push(
      data.memory.list({
        scope: 'character',
        scopeId: session.characterId,
        status: 'active',
      }),
    );
  }

  const memoryGroups = await Promise.all(
    memoryQueries.map((p) => p.catch(() => [] as MemoryEntry[])),
  );
  const seenMemIds = new Set<string>();
  const activeMemories: MemoryEntry[] = [];
  for (const group of memoryGroups) {
    for (const entry of group) {
      if (entry.status !== 'active') continue;
      if (seenMemIds.has(entry.id)) continue;
      seenMemIds.add(entry.id);
      activeMemories.push(entry);
    }
  }

  if (activeMemories.length > 0) {
    layer1Sections.push(
      `## 长期记忆账本 (已生效 Active Memories)\n${formatMemoryLedger(activeMemories)}`,
    );
  }

  // ==========================================================================
  // Layer 2: Top-K CJK BM25 Recall (knowledge / chat / calculation / memory)
  // ==========================================================================
  let recallHits: SearchHit[] = [];
  if (enableRecall && userMessage.trim().length > 0) {
    const topK =
      typeof settings.llm.contextTopK === 'number' && settings.llm.contextTopK > 0
        ? settings.llm.contextTopK
        : 6;
    try {
      recallHits = await data.workspace.search({
        query: userMessage,
        topK,
        sourceTypes: ['knowledge', 'chat', 'calculation', 'memory'],
        squadId: session.squadId ?? undefined,
      });
    } catch {
      recallHits = [];
    }
  }

  // Build unified System Prompt (index 0) for maximum cross-provider compatibility
  const systemParts: string[] = [SYSTEM_PROMPT];
  if (layer1Sections.length > 0) {
    systemParts.push(
      `---\n# Layer 1 · 当前档案、确定性预检与长期记忆\n\n${layer1Sections.join('\n\n')}`,
    );
  }
  if (recallHits.length > 0) {
    systemParts.push(
      `---\n# Layer 2 · 相关知识库与历史记录召回 (Top-${recallHits.length})\n\n${formatRecallHits(recallHits)}`,
    );
  }

  const messages: OpenAiMessage[] = [
    {
      role: 'system',
      content: systemParts.join('\n\n'),
    },
  ];

  // ==========================================================================
  // Prior Conversation History (bounded window, no prior reasoning_content)
  // ==========================================================================
  const allMessages = await data.chat.getMessages(session.id);
  const priorRecords = allMessages.filter(
    (m) =>
      m.id !== excludeMessageId &&
      (m.role === 'user' || m.role === 'assistant') &&
      m.content.trim().length > 0,
  );

  const selectedHistory: OpenAiMessage[] = [];
  let charBudget = MAX_HISTORY_CHARS;
  const windowed = priorRecords.slice(-MAX_HISTORY_MESSAGES);
  for (let i = windowed.length - 1; i >= 0; i -= 1) {
    const msg = windowed[i];
    if (charBudget <= 0 && selectedHistory.length > 0) break;
    charBudget -= msg.content.length;
    selectedHistory.unshift(
      msg.role === 'user'
        ? { role: 'user', content: msg.content }
        : { role: 'assistant', content: msg.content },
    );
  }

  messages.push(...selectedHistory);
  messages.push({ role: 'user', content: userMessage });

  return {
    messages,
    precheckSummary,
    activeMemories,
    recallHits,
    hasPriorHistory: priorRecords.length > 0,
  };
}
