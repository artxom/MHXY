/**
 * Vitest suite for MHXY LLM Advisor Service:
 * - Real local Node `http.createServer` mock OpenAI SSE server
 * - Streaming `reasoning_content` + `content` deltas (including chunked UTF-8 CJK)
 * - Multi-step Tool Calling loop with fragmented JSON arguments + `calculation_logs`
 * - 3-Layer Context Assembly verification (Layer 1 ground truth + precheck + active memories, Layer 2 BM25 hits)
 * - Graceful HTTP 400 fallback for reasoning models rejecting `tools` or `temperature`
 * - `abortStream` cancellation
 * - `testConnection` success, error handling, secret redaction, and `undici.ProxyAgent` forwarding
 * - Post-chat `distillMemory` (fast slot, fallback to reasoning slot, deduplication, `memory_proposals` event) & auto-titling
 */

import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import net from 'node:net';
import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AppSettings,
  CharacterRecord,
  CharacterSnapshot,
  ChatMessageRecord,
  ChatSessionRecord,
  ChatStreamEvent,
  MemoryEntry,
  SearchHit,
  ServerPrices,
  SquadRecord,
} from '../src/shared/types';
import type { EngineServiceContract, MainEventEmitter } from '../electron/main';
import type { StorageInternalApi } from '../electron/services/storage/internal-api';
import {
  createLlmService,
  type LlmDataProvider,
  type LogCalculationInput,
} from '../electron/services/llm';

// Compile-time guarantee: real `StorageInternalApi` is structurally assignable to `LlmDataProvider`
const _assertStorageAssignable: (api: StorageInternalApi) => LlmDataProvider = (api) => api;
void _assertStorageAssignable;

// ============================================================================
// Mock OpenAI HTTP / SSE Server Helpers
// ============================================================================

interface CapturedHttpRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}

type MockRouteHandler = (
  req: CapturedHttpRequest,
  res: ServerResponse,
  rawReq: IncomingMessage,
) => void | Promise<void>;

async function startMockServer(handler: MockRouteHandler): Promise<{
  baseUrl: string;
  port: number;
  requests: CapturedHttpRequest[];
  close: () => Promise<void>;
}> {
  const requests: CapturedHttpRequest[] = [];
  const server = http.createServer((rawReq, res) => {
    const chunks: Buffer[] = [];
    rawReq.on('data', (c: Buffer) => chunks.push(c));
    rawReq.on('end', () => {
      const rawBody = Buffer.concat(chunks).toString('utf8');
      let body: Record<string, unknown> = {};
      if (rawBody.trim()) {
        try {
          body = JSON.parse(rawBody) as Record<string, unknown>;
        } catch {
          body = { _raw: rawBody };
        }
      }
      const captured: CapturedHttpRequest = {
        method: rawReq.method ?? 'POST',
        url: rawReq.url ?? '/',
        headers: rawReq.headers,
        body,
      };
      requests.push(captured);
      Promise.resolve(handler(captured, res, rawReq)).catch((err) => {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
        }
        res.end(JSON.stringify({ error: { message: String(err) } }));
      });
    });
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind mock HTTP server');
  }

  return {
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    port: addr.port,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

function writeSseChunk(res: ServerResponse, payload: unknown): void {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function createSampleSnapshot(): CharacterSnapshot {
  return {
    id: 'snap_1',
    characterId: 'char_nec_1',
    capturedAt: '2026-12-26T05:00:00Z',
    sourceType: 'cbg_direct',
    basic: {
      name: '空白太黑',
      serverId: '832',
      serverName: '七区·佳人有约',
      ordersn: '202612200001716-832-SSQVRM7XQDOQ',
      cbgUrl: 'https://my.cbg.163.com/cgi/mweb/equip/832/test',
      sect: '女儿村',
      race: 'human',
      role: 'seal',
      level: 89,
      bracket: 89,
      score: 47215,
      priceRmb: 5466,
    },
    currency: {
      silver: 73_319_379,
      gold: 697_554,
    },
    panel: {
      hp: 4449,
      mp: 2277,
      physAtk: 776,
      physDef: 1818,
      magicAtk: 514,
      magicDef: 1305,
      speed: 1383,
      sealHit: 1957,
      sealResist: 1800,
    },
    equipments: [
      {
        id: 'eq_boots',
        slot: 'boots',
        name: '追星踏月履',
        level: 80,
        isSimple: false,
        hasAngry: false,
        specialEffects: [],
        stunts: ['笑里藏刀'],
        baseStats: { 速度: 105, 法术防御: 80 },
        gems: [
          { slotIndex: 1, gemType: '黑宝石', level: 11, statName: '速度', statValue: 88 },
          { slotIndex: 2, gemType: '黑宝石', level: 9, statName: '速度', statValue: 72 },
        ],
        equipped: true,
      },
      {
        id: 'eq_belt',
        slot: 'belt',
        name: '百战腰带',
        level: 80,
        hasAngry: true,
        specialEffects: ['愤怒'],
        stunts: ['罗汉金钟'],
        baseStats: { 气血: 680, 物理防御: 88 },
        gems: [
          { slotIndex: 1, gemType: '黑宝石', level: 10, statName: '速度', statValue: 80 },
          { slotIndex: 2, gemType: '黑宝石', level: 8, statName: '速度', statValue: 64 },
        ],
        equipped: true,
      },
    ],
    qiling: {
      activeSetName: '水火不侵·两件',
      activePieceCount: 2,
      pieces: [],
    },
    starChart: {
      activeSkillName: '锁千秋',
      xingyins: [],
    },
    lunhui: [],
    fabao: [
      {
        id: 'fb_1',
        name: '风袋',
        category: 'passive',
        level: 10,
        maxLevel: 10,
        orbs: [],
        sixiang: 'taiyang',
      },
    ],
    pets: [
      {
        id: 'pet_1',
        name: '配速雾中仙',
        species: '雾中仙',
        level: 99,
        inferredRole: 'speed_support',
        stats: {
          hp: 5200,
          physAtk: 600,
          physDef: 1200,
          magicAtk: 500,
          magicDef: 900,
          speed: 1450,
        },
        aptitudes: {
          attack: 1000,
          defense: 1450,
          hp: 5000,
          magic: 2400,
          speed: 1550,
          growth: 1.25,
        },
        skills: [{ name: '高级神佑复生', isAdvanced: true }],
        neidan: [],
        equipments: [],
        ornaments: [],
      },
    ],
    cultivation: {
      character: { attack: 20, physDef: 20, magicDef: 20, antiSeal: 20 },
      pet: { attack: 20, physDef: 18, magicDef: 18, antiSeal: 16 },
      maxCap: 20,
    },
    meridians: { unlockedNodes: 12, totalNodes: 12 },
    potentials: { totalFruits: 36, maxCap: 36, patterns: ['天关'] },
  };
}

// ============================================================================
// In-Memory Harness for Storage (`LlmDataProvider`), Engine & Event Bus
// ============================================================================

function createTestHarness(opts: {
  reasoningBaseUrl: string;
  fastBaseUrl?: string;
  reasoningApiKey?: string;
  fastApiKey?: string;
  autoDistillMemory?: boolean;
  proxyUrl?: string;
}) {
  const snapshot = createSampleSnapshot();
  const squad: SquadRecord = {
    id: 'squad_89',
    name: '勇武89五开地煞队',
    bracket: 89,
    goal: 'pve_hard',
    serverName: '七区·佳人有约',
    budgetGold: 500_000,
    budgetRmb: 3000,
    notes: '稳刷五星地煞与紫微',
    memberIds: ['char_nec_1'],
    createdAt: '2026-12-26T00:00:00Z',
    updatedAt: '2026-12-26T00:00:00Z',
  };
  const character: CharacterRecord = {
    id: 'char_nec_1',
    squadId: 'squad_89',
    alias: '一速女儿',
    isCandidate: false,
    latestSnapshotId: snapshot.id,
    latestSnapshot: snapshot,
    createdAt: '2026-12-26T00:00:00Z',
    updatedAt: '2026-12-26T00:00:00Z',
  };

  const settings: AppSettings = {
    syncWorkspaceDir: '/tmp/mhxy-sync',
    activePriceProfile: 'default-server',
    theme: 'dark',
    llm: {
      reasoning: {
        baseUrl: opts.reasoningBaseUrl,
        apiKey: opts.reasoningApiKey ?? 'sk-reasoning-test-key-1234',
        model: 'deepseek-reasoner',
        proxyUrl: opts.proxyUrl,
        temperature: 0.3,
        maxTokens: 2048,
        timeoutMs: 15_000,
      },
      fast: {
        baseUrl: opts.fastBaseUrl ?? opts.reasoningBaseUrl,
        apiKey: opts.fastApiKey ?? 'sk-fast-test-key-5678',
        model: 'deepseek-chat',
        temperature: 0.2,
        maxTokens: 1024,
        timeoutMs: 15_000,
      },
      autoDistillMemory: opts.autoDistillMemory ?? false,
      contextTopK: 4,
    },
  };

  const sessions = new Map<string, ChatSessionRecord>();
  const messagesBySession = new Map<string, ChatMessageRecord[]>();
  const calculationLogs: LogCalculationInput[] = [];
  const memories: MemoryEntry[] = [
    {
      id: 'mem_global_1',
      scope: 'global',
      category: 'preference',
      content: '优先零金币银币方案，严禁推荐溢价无级别装备',
      status: 'active',
      createdAt: '2026-12-26T00:00:00Z',
      updatedAt: '2026-12-26T00:00:00Z',
    },
    {
      id: 'mem_squad_1',
      scope: 'squad',
      scopeId: 'squad_89',
      category: 'speed_goal',
      content: '一速女儿村保持1400以上速度，配速宠需高于1540防乱敏',
      status: 'active',
      createdAt: '2026-12-26T00:00:00Z',
      updatedAt: '2026-12-26T00:00:00Z',
    },
    {
      id: 'mem_archived_1',
      scope: 'squad',
      scopeId: 'squad_89',
      category: 'budget',
      content: '已废弃的旧预算计划（绝不应注入Layer1）',
      status: 'archived',
      createdAt: '2026-12-25T00:00:00Z',
      updatedAt: '2026-12-25T00:00:00Z',
    },
    {
      id: 'mem_proposed_1',
      scope: 'squad',
      scopeId: 'squad_89',
      category: 'shopping_list',
      content: '待确认的晶清项链采购条目（绝不应注入Layer1）',
      status: 'proposed',
      createdAt: '2026-12-25T00:00:00Z',
      updatedAt: '2026-12-25T00:00:00Z',
    },
  ];

  const searchHits: SearchHit[] = [
    {
      id: 'hit_1',
      sourceType: 'knowledge',
      title: '勇武89五开防乱敏与宝石指南',
      snippet: '战斗中存在±5%速度波动，配速宠速度需至少高于人物10%；鞋子双孔9+11先补低孔9→10最省银币。',
      score: 12.5,
      sourceRef: 'knowledge/89-speed-and-gems.md',
    },
    {
      id: 'hit_2',
      sourceType: 'calculation',
      title: '黑宝石9→10计算记录',
      snippet: '黑宝石 9→10 需 256 颗1级黑宝石，约 1536 万银币（折合 15.36 万金币）。',
      score: 9.2,
      sourceRef: 'calc_log_prev_1',
    },
  ];

  const prices: ServerPrices = {
    profileId: 'default-server',
    serverName: '七区·佳人有约',
    updatedAt: '2026-12-26T00:00:00Z',
    silverPerGold: 100,
    gemLevel1Silver: { 黑宝石: 60_000, 月亮石: 50_000 },
    cultivationSilverPerExp: 2000,
    referenceGoldPrices: {
      rohan_70_helmet: { label: '70罗汉头盔', category: 'equipment', gold: 280_000 },
    },
  };

  const searchSpy = vi.fn(async () => searchHits);

  const data: LlmDataProvider = {
    settings: {
      get: vi.fn(async () => settings),
    },
    squad: {
      get: vi.fn(async (id: string) => (id === squad.id ? squad : null)),
    },
    character: {
      get: vi.fn(async (id: string) => (id === character.id ? character : null)),
    },
    getLatestSnapshot: vi.fn(async (id: string) => (id === character.id ? snapshot : null)),
    getSquadMemberSnapshots: vi.fn(async (id: string) =>
      id === squad.id ? [{ character, snapshot }] : [],
    ),
    memory: {
      list: vi.fn(async (filter) =>
        memories.filter((m) => {
          if (filter?.scope && m.scope !== filter.scope) return false;
          if (filter?.scopeId && m.scopeId !== filter.scopeId) return false;
          if (filter?.status && m.status !== filter.status) return false;
          return true;
        }),
      ),
      create: vi.fn(async (input) => {
        const entry: MemoryEntry = {
          id: `mem_${crypto.randomUUID().slice(0, 8)}`,
          scope: input.scope,
          scopeId: input.scopeId,
          category: input.category,
          content: input.content,
          status: input.status ?? 'active',
          sourceSessionId: input.sourceSessionId,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        memories.push(entry);
        return entry;
      }),
    },
    workspace: {
      search: searchSpy,
      getPrices: vi.fn(async () => prices),
    },
    logCalculation: vi.fn(async (entry: LogCalculationInput) => {
      calculationLogs.push(entry);
      return `log_${calculationLogs.length}`;
    }),
    chat: {
      listSessions: vi.fn(async () => Array.from(sessions.values())),
      getSession: vi.fn(async (id: string) => sessions.get(id) ?? null),
      createSession: vi.fn(async (input) => {
        const rec: ChatSessionRecord = {
          id: `sess_${crypto.randomUUID().slice(0, 8)}`,
          title: input.title ?? '新对话',
          squadId: input.squadId ?? null,
          characterId: input.characterId ?? null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          messageCount: 0,
        };
        sessions.set(rec.id, rec);
        messagesBySession.set(rec.id, []);
        return rec;
      }),
      updateSessionTitle: vi.fn(async (id: string, title: string) => {
        const s = sessions.get(id);
        if (s) {
          s.title = title;
          s.updatedAt = new Date().toISOString();
        }
        return s ?? null;
      }),
      deleteSession: vi.fn(async (id: string) => {
        const existed = sessions.delete(id);
        messagesBySession.delete(id);
        return { deleted: existed };
      }),
      getMessages: vi.fn(async (id: string) => [...(messagesBySession.get(id) ?? [])]),
      appendMessage: vi.fn(async (input) => {
        const list = messagesBySession.get(input.sessionId) ?? [];
        const rec: ChatMessageRecord = {
          id: input.id ?? `msg_${crypto.randomUUID().slice(0, 8)}`,
          sessionId: input.sessionId,
          role: input.role,
          content: input.content,
          reasoningContent: input.reasoningContent,
          toolCalls: input.toolCalls,
          modelUsed: input.modelUsed,
          createdAt: new Date().toISOString(),
        };
        list.push(rec);
        messagesBySession.set(input.sessionId, list);
        const s = sessions.get(input.sessionId);
        if (s) s.messageCount = list.length;
        return rec;
      }),
    },
  };

  const engine: EngineServiceContract['engine'] = {
    analyzeCharacter: vi.fn<EngineServiceContract['engine']['analyzeCharacter']>(async () => ({
      characterId: character.id,
      characterName: snapshot.basic.name,
      snapshotId: snapshot.id,
      bracket: 89,
      goal: 'pve_hard',
      generatedAt: '2026-12-26T00:00:00Z',
      benchmarkComparison: [],
      gemAudit: { cap: 11, totalEquippedGemLevels: 38, asymmetricOpportunities: [] },
      cultivationAudit: { cap: 20, gaps: [] },
      fabaoAudit: { missingCoreFabao: [], lowLevelFabao: [], suboptimalSixiang: [] },
      systemAudit: {
        qilingNote: '水火不侵2件套',
        starChartNote: '锁千秋已激活',
        lunhuiNote: '轮回令空缺',
        potentialsNote: '潜能果满36个',
        meridiansNote: '经脉12/12',
      },
      recommendations: [],
      compactMarkdownSummary: '【单体预检】空白太黑(89女儿村)：闲置银币7331万可优先将鞋子2孔9级黑宝石补至10级，腰带2孔8级黑宝石补至9级。',
    })),
    analyzeSquad: vi.fn<EngineServiceContract['engine']['analyzeSquad']>(async () => ({
      squadId: squad.id,
      squadName: squad.name,
      bracket: 89,
      goal: 'pve_hard',
      generatedAt: '2026-12-26T00:00:00Z',
      memberReports: [],
      speedChain: {
        orderedUnits: [],
        pairs: [],
        hasChaosRisk: true,
        summaryText: '【预检配速】配速雾中仙(1450) 仅比 空白太黑(1383) 快 4.8%，存在严重乱敏风险！',
      },
      stuntCoverage: {
        goal: 'pve_hard',
        items: [],
        overallCoveragePercent: 60,
        summaryText: '【预检特技】已有罗汉+愤怒腰带，缺晶清诀/玉清诀。',
      },
      petPool: {
        goal: 'pve_hard',
        buckets: [],
        summaryText: '【预检召唤灵】缺群法宠与龟速拉人宠。',
      },
      topRecommendations: [],
      compactMarkdownSummary:
        '【全队确定性预检摘要】1) 空白太黑配速宠1450仅快人物1383约4.8%，高乱敏风险；2) 鞋子黑宝石11+9、腰带10+8，闲置7331万银币可零金币补低孔宝石；3) 缺晶清诀。',
    })),
    compareCandidates: vi.fn<EngineServiceContract['engine']['compareCandidates']>(async () => ({
      bracket: 89,
      goal: 'pve_hard',
      candidates: [],
      verdictSummary: '候选A性价比更高',
    })),
    calcGemUpgrade: vi.fn<EngineServiceContract['engine']['calcGemUpgrade']>(async (input) => {
      const level1GemsNeeded =
        Math.pow(2, input.targetLevel - 1) -
        (input.currentLevel > 0 ? Math.pow(2, input.currentLevel - 1) : 0);
      const unitSilver = input.silverPerLevel1Gem ?? 60_000;
      const silver = level1GemsNeeded * unitSilver;
      const ratio = input.silverPerGold ?? 100;
      const equivalentGold = silver / ratio;
      const statGain = (input.targetLevel - input.currentLevel) * 8;
      return {
        gemType: input.gemType,
        currentLevel: input.currentLevel,
        targetLevel: input.targetLevel,
        level1GemsNeeded,
        cost: { silver, gold: 0, equivalentGold },
        statName: '速度',
        statGain,
        goldPerStatPoint: equivalentGold / Math.max(1, statGain),
        formulaProof: `2^(${input.targetLevel}-1) - 2^(${input.currentLevel}-1) = ${level1GemsNeeded}颗1级${input.gemType}`,
      };
    }),
    calcCultivation: vi.fn<EngineServiceContract['engine']['calcCultivation']>(async (input) => ({
      trackName: input.trackName,
      currentLevel: input.currentLevel,
      targetLevel: input.targetLevel,
      cappedTargetLevel: Math.min(input.targetLevel, 20),
      expNeeded: 1000,
      cost: { silver: 2_000_000, gold: 0, equivalentGold: 20_000 },
      formulaProof: '1000 exp * 2000 silver = 2,000,000 silver',
    })),
    checkSpeedChain: vi.fn<EngineServiceContract['engine']['checkSpeedChain']>(async () => ({
      orderedUnits: [
        { id: 'pet_1', name: '配速雾中仙', ownerName: '空白太黑', unitType: 'pet', role: 'speed_support', speed: 1450, expectedRank: 1 },
        { id: 'char_nec_1', name: '空白太黑', unitType: 'character', role: 'seal', speed: 1383, expectedRank: 2 },
      ],
      pairs: [
        {
          fasterName: '配速雾中仙',
          slowerName: '空白太黑',
          fasterSpeed: 1450,
          slowerSpeed: 1383,
          ratio: 1.0484,
          gapPercent: 4.84,
          status: 'risk_10pct',
          advice: '配速宠速度仅高出 4.84%，建议拉至 >= 1522（高出 >=10%）防乱敏',
        },
      ],
      hasChaosRisk: true,
      summaryText: '检测到 1 组高乱敏风险：配速雾中仙(1450) vs 空白太黑(1383) 仅差 4.84%',
    })),
    checkStuntCoverage: vi.fn<EngineServiceContract['engine']['checkStuntCoverage']>(async () => ({
      goal: 'pve_hard',
      items: [],
      overallCoveragePercent: 60,
      summaryText: '已有罗汉+愤怒腰带，缺晶清诀',
    })),
    checkPetPool: vi.fn<EngineServiceContract['engine']['checkPetPool']>(async () => ({
      goal: 'pve_hard',
      buckets: [],
      summaryText: '缺群法宠与龟速宠',
    })),
  };

  const emittedEvents: ChatStreamEvent[] = [];
  const waiters: Array<(ev: ChatStreamEvent) => void> = [];

  const events: MainEventEmitter = {
    emitChatStream(ev) {
      emittedEvents.push(ev);
      for (const fn of [...waiters]) {
        fn(ev);
      }
    },
    emitCbgBrowserEvent: vi.fn(),
    emitWorkspaceChanged: vi.fn(),
  };

  function waitForEvent(
    predicate: (ev: ChatStreamEvent) => boolean,
    timeoutMs = 5000,
  ): Promise<ChatStreamEvent> {
    const existing = emittedEvents.find(predicate);
    if (existing) return Promise.resolve(existing);

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = waiters.indexOf(listener);
        if (idx >= 0) waiters.splice(idx, 1);
        reject(new Error(`Timed out waiting for ChatStreamEvent after ${timeoutMs}ms`));
      }, timeoutMs);

      const listener = (ev: ChatStreamEvent) => {
        if (predicate(ev)) {
          clearTimeout(timer);
          const idx = waiters.indexOf(listener);
          if (idx >= 0) waiters.splice(idx, 1);
          resolve(ev);
        }
      };
      waiters.push(listener);
    });
  }

  return {
    settings,
    squad,
    character,
    memories,
    calculationLogs,
    data,
    engine,
    events,
    emittedEvents,
    searchSpy,
    waitForEvent,
  };
}

// ============================================================================
// Tests
// ============================================================================

describe('MHXY LLM Advisor Service', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it('streams DeepSeek reasoning_content + content deltas (with split UTF-8 chunks) and persists message', async () => {
    const server = await startMockServer(async (_req, res) => {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
      });

      // Split a multi-byte UTF-8 SSE line right in the middle to verify TextDecoder streaming
      const sseLine1 = `data: ${JSON.stringify({
        model: 'deepseek-reasoner-v3',
        choices: [{ delta: { reasoning_content: '先核对女儿村闲置银币与双孔宝石差距。' } }],
      })}\n\n`;
      const buf = Buffer.from(sseLine1, 'utf8');
      const splitAt = Math.floor(buf.length / 2);
      res.write(buf.subarray(0, splitAt));
      await new Promise((r) => setTimeout(r, 10));
      res.write(buf.subarray(splitAt));

      writeSseChunk(res, {
        model: 'deepseek-reasoner-v3',
        choices: [{ delta: { reasoning_content: '再验证配速差。' } }],
      });
      writeSseChunk(res, {
        model: 'deepseek-reasoner-v3',
        choices: [{ delta: { content: '建议先用闲置银币' } }],
      });
      writeSseChunk(res, {
        model: 'deepseek-reasoner-v3',
        choices: [{ delta: { content: '把腰带8级黑宝石升至9级。' }, finish_reason: 'stop' }],
      });
      res.write('data: [DONE]\n\n');
      res.end();
    });
    cleanups.push(server.close);

    const h = createTestHarness({ reasoningBaseUrl: server.baseUrl });
    const service = createLlmService({
      storage: h.data,
      engine: { engine: h.engine },
      events: h.events,
    });
    cleanups.push(async () => service.dispose());

    const session = await service.llm.createSession({
      title: '勇武89咨询',
      squadId: h.squad.id,
    });

    const ack = await service.llm.sendMessage({
      sessionId: session.id,
      content: '怎么花最少钱提升？',
    });
    expect(ack.accepted).toBe(true);
    expect(ack.userMessageId).toBeTruthy();
    expect(ack.assistantMessageId).toBeTruthy();

    const doneEvent = await h.waitForEvent((e) => e.type === 'done');
    expect(doneEvent.type).toBe('done');
    if (doneEvent.type === 'done') {
      expect(doneEvent.message.content).toBe('建议先用闲置银币把腰带8级黑宝石升至9级。');
      expect(doneEvent.message.reasoningContent).toBe(
        '先核对女儿村闲置银币与双孔宝石差距。再验证配速差。',
      );
      expect(doneEvent.message.modelUsed).toBe('deepseek-reasoner-v3');
    }

    const reasoningText = h.emittedEvents
      .filter((e): e is Extract<ChatStreamEvent, { type: 'reasoning_delta' }> => e.type === 'reasoning_delta')
      .map((e) => e.text)
      .join('');
    const contentText = h.emittedEvents
      .filter((e): e is Extract<ChatStreamEvent, { type: 'delta' }> => e.type === 'delta')
      .map((e) => e.text)
      .join('');
    expect(reasoningText).toBe('先核对女儿村闲置银币与双孔宝石差距。再验证配速差。');
    expect(contentText).toBe('建议先用闲置银币把腰带8级黑宝石升至9级。');

    const storedMessages = await service.llm.getMessages(session.id);
    expect(storedMessages).toHaveLength(2);
    expect(storedMessages[0].role).toBe('user');
    expect(storedMessages[1].role).toBe('assistant');
  });

  it('assembles 3-Layer Context (Layer 1 snapshot + engine precheck + active memories + Layer 2 BM25 hits) into HTTP request body', async () => {
    const server = await startMockServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      writeSseChunk(res, {
        model: 'deepseek-reasoner',
        choices: [{ delta: { content: '收到完整上下文。' }, finish_reason: 'stop' }],
      });
      res.write('data: [DONE]\n\n');
      res.end();
    });
    cleanups.push(server.close);

    const h = createTestHarness({ reasoningBaseUrl: server.baseUrl });
    const service = createLlmService({ data: h.data, engine: h.engine, events: h.events });
    cleanups.push(async () => service.dispose());

    const session = await service.llm.createSession({
      title: '3层上下文验证',
      squadId: h.squad.id,
    });

    // Seed a prior assistant turn with reasoningContent to verify reasoning is NOT sent back
    await h.data.chat.appendMessage({
      sessionId: session.id,
      role: 'user',
      content: '之前聊过罗汉头盔',
    });
    await h.data.chat.appendMessage({
      sessionId: session.id,
      role: 'assistant',
      content: '好的，已知你已有70罗汉头盔。',
      reasoningContent: 'INTERNAL_REASONING_MUST_NOT_BE_RESENT',
    });

    await service.llm.sendMessage({
      sessionId: session.id,
      content: '检查一下黑宝石和配速有没有乱敏风险',
      enableRecall: true,
    });
    await h.waitForEvent((e) => e.type === 'done');

    expect(server.requests).toHaveLength(1);
    const reqBody = server.requests[0].body;
    const messages = reqBody.messages as Array<{ role: string; content: string }>;

    expect(messages[0].role).toBe('system');
    const systemText = messages[0].content;

    // System Prompt rules
    expect(systemText).toContain('严禁凭记忆心算');
    // Layer 1: Squad & Character Snapshot
    expect(systemText).toContain('勇武89五开地煞队');
    expect(systemText).toContain('空白太黑');
    expect(systemText).toContain('char_nec_1');
    expect(systemText).toContain('11+9黑宝石');
    // Layer 1: Deterministic Engine pre-check compactMarkdownSummary
    expect(systemText).toContain('【全队确定性预检摘要】');
    // Layer 1: Active memories only (no archived / proposed)
    expect(systemText).toContain('优先零金币银币方案');
    expect(systemText).toContain('一速女儿村保持1400以上速度');
    expect(systemText).not.toContain('已废弃的旧预算计划');
    expect(systemText).not.toContain('待确认的晶清项链采购条目');
    // Layer 2: Top-K CJK BM25 Search Recall hits with citations
    expect(systemText).toContain('勇武89五开防乱敏与宝石指南');
    expect(systemText).toContain('knowledge/89-speed-and-gems.md');
    expect(systemText).toContain('calc_log_prev_1');

    // Prior history included, without leaking old reasoning_content
    expect(messages.some((m) => m.role === 'user' && m.content === '之前聊过罗汉头盔')).toBe(true);
    expect(messages.some((m) => m.role === 'assistant' && m.content === '好的，已知你已有70罗汉头盔。')).toBe(true);
    expect(JSON.stringify(messages)).not.toContain('INTERNAL_REASONING_MUST_NOT_BE_RESENT');
    expect(messages[messages.length - 1]).toEqual({
      role: 'user',
      content: '检查一下黑宝石和配速有没有乱敏风险',
    });

    // Also verify enableRecall: false skips workspace.search
    h.searchSpy.mockClear();
    const session2 = await service.llm.createSession({
      title: '关闭召回验证',
      squadId: h.squad.id,
    });
    await service.llm.sendMessage({
      sessionId: session2.id,
      content: '不要召回知识库',
      enableRecall: false,
    });
    await h.waitForEvent((e) => e.type === 'done' && e.sessionId === session2.id);
    expect(h.searchSpy).not.toHaveBeenCalled();
    const req2Messages = server.requests[1].body.messages as Array<{ role: string; content: string }>;
    expect(req2Messages[0].content).not.toContain('Layer 2');
  });

  it('executes multi-step Tool Calling loop with fragmented streamed JSON args and persists calculation_logs', async () => {
    let callCount = 0;
    const server = await startMockServer((req, res) => {
      callCount += 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });

      if (callCount === 1) {
        // Verify tool definitions are sent in request
        const tools = req.body.tools as Array<{ function: { name: string } }>;
        expect(tools.map((t) => t.function.name)).toEqual(
          expect.arrayContaining([
            'analyze_character',
            'analyze_squad',
            'calc_gem_upgrade',
            'calc_cultivation',
            'check_speed_chain',
            'check_stunt_coverage',
            'check_pet_pool',
            'compare_candidates',
            'get_server_prices',
            'search_knowledge',
          ]),
        );

        // Stream TWO tool calls with heavily fragmented JSON arguments
        writeSseChunk(res, {
          model: 'deepseek-reasoner',
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_gem_1',
                    type: 'function',
                    function: { name: 'calc_gem_upgrade', arguments: '{"gemType":' },
                  },
                ],
              },
            },
          ],
        });
        writeSseChunk(res, {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    function: { arguments: '"黑宝石","currentLevel":8,' },
                  },
                  {
                    index: 1,
                    id: 'call_speed_1',
                    type: 'function',
                    function: { name: 'check_speed_chain', arguments: '{}' },
                  },
                ],
              },
            },
          ],
        });
        writeSseChunk(res, {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    function: { arguments: '"targetLevel":9}' },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        });
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      if (callCount === 2) {
        // Verify both tool outputs were fed back to LLM
        const msgs = req.body.messages as Array<{ role: string; tool_call_id?: string; content?: string }>;
        const toolMsgs = msgs.filter((m) => m.role === 'tool');
        expect(toolMsgs).toHaveLength(2);
        expect(toolMsgs[0].tool_call_id).toBe('call_gem_1');
        expect(toolMsgs[0].content).toContain('"level1GemsNeeded":128');
        expect(toolMsgs[1].tool_call_id).toBe('call_speed_1');
        expect(toolMsgs[1].content).toContain('"hasChaosRisk":true');

        // Step 2: invoke a third tool (`get_server_prices`) to prove multi-step loop
        writeSseChunk(res, {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_price_2',
                    type: 'function',
                    function: { name: 'get_server_prices', arguments: '{}' },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        });
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      // Step 3: final synthesis answer
      writeSseChunk(res, {
        model: 'deepseek-reasoner',
        choices: [
          {
            delta: {
              content:
                '经确定性引擎测算：腰带8→9级黑宝石需128颗1级宝石（768万银币/0金币）；配速雾中仙1450仅快人物4.84%有乱敏风险，建议先微调加点至1522以上。',
            },
            finish_reason: 'stop',
          },
        ],
      });
      res.write('data: [DONE]\n\n');
      res.end();
    });
    cleanups.push(server.close);

    const h = createTestHarness({ reasoningBaseUrl: server.baseUrl });
    const service = createLlmService({ data: h.data, engine: h.engine, events: h.events });
    cleanups.push(async () => service.dispose());

    const session = await service.llm.createSession({
      title: '多步工具调用测试',
      squadId: h.squad.id,
    });

    await service.llm.sendMessage({
      sessionId: session.id,
      content: '算一下腰带8升9黑宝石花多少银币，顺便看配速稳不稳',
    });

    const doneEvent = await h.waitForEvent((e) => e.type === 'done');
    expect(callCount).toBe(3);

    // Engine & workspace tools invoked with parsed args & auto-filled squadId
    expect(h.engine.calcGemUpgrade).toHaveBeenCalledWith(
      expect.objectContaining({
        gemType: '黑宝石',
        currentLevel: 8,
        targetLevel: 9,
      }),
    );
    expect(h.engine.checkSpeedChain).toHaveBeenCalledWith('squad_89');
    expect(h.data.workspace.getPrices).toHaveBeenCalled();

    // All 3 tool calls persisted to calculation_logs
    expect(h.calculationLogs).toHaveLength(3);
    expect(h.calculationLogs.map((l) => l.toolName)).toEqual([
      'calc_gem_upgrade',
      'check_speed_chain',
      'get_server_prices',
    ]);
    expect(h.calculationLogs[0].squadId).toBe('squad_89');

    // UI stream events emitted tool_start & tool_end for all 3 tools
    const toolStarts = h.emittedEvents.filter((e) => e.type === 'tool_start');
    const toolEnds = h.emittedEvents.filter((e) => e.type === 'tool_end');
    expect(toolStarts).toHaveLength(3);
    expect(toolEnds).toHaveLength(3);

    if (doneEvent.type === 'done') {
      expect(doneEvent.message.toolCalls).toHaveLength(3);
      expect(doneEvent.message.content).toContain('128颗1级宝石');
    }
  });

  it('gracefully falls back on HTTP 400 when a reasoning endpoint rejects tools or temperature', async () => {
    let attempt = 0;
    const server = await startMockServer((req, res) => {
      attempt += 1;
      if (attempt === 1 && req.body.tools) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              message: 'deepseek-reasoner does not support Function Calling / tools',
              type: 'invalid_request_error',
            },
          }),
        );
        return;
      }
      if (attempt === 2 && req.body.temperature !== undefined) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              message: "Unsupported parameter: 'temperature' is not supported by this model",
              type: 'invalid_request_error',
            },
          }),
        );
        return;
      }

      // Attempt 3: no tools AND no temperature, and system prompt contains pre-computed summary
      expect(req.body.tools).toBeUndefined();
      expect(req.body.temperature).toBeUndefined();
      const msgs = req.body.messages as Array<{ role: string; content: string }>;
      expect(msgs[0].role).toBe('system');
      expect(msgs[0].content).toContain('【系统回退模式】');
      expect(msgs[0].content).toContain('【全队确定性预检摘要】');

      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      writeSseChunk(res, {
        model: 'deepseek-reasoner',
        choices: [{ delta: { content: '已基于预计算摘要完成分析。' }, finish_reason: 'stop' }],
      });
      res.write('data: [DONE]\n\n');
      res.end();
    });
    cleanups.push(server.close);

    const h = createTestHarness({ reasoningBaseUrl: server.baseUrl });
    const service = createLlmService({ data: h.data, engine: h.engine, events: h.events });
    cleanups.push(async () => service.dispose());

    const session = await service.llm.createSession({
      title: '回退测试',
      squadId: h.squad.id,
    });

    await service.llm.sendMessage({
      sessionId: session.id,
      content: '给出五开提升顺序',
    });

    const doneEvent = await h.waitForEvent((e) => e.type === 'done');
    expect(attempt).toBe(3);

    // Fallback trace emitted to inform UI
    const fallbackTrace = h.emittedEvents.find(
      (e) => e.type === 'tool_end' && e.trace.toolName === 'tool_calling_fallback',
    );
    expect(fallbackTrace).toBeDefined();

    if (doneEvent.type === 'done') {
      expect(doneEvent.message.content).toBe('已基于预计算摘要完成分析。');
    }
  });

  it('aborts an active SSE stream promptly via abortStream(sessionId) and emits clean done event', async () => {
    let intervalHandle: NodeJS.Timeout | undefined;
    const server = await startMockServer((_req, res, rawReq) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      writeSseChunk(res, {
        model: 'deepseek-reasoner',
        choices: [{ delta: { content: '第一段分析内容...' } }],
      });

      let count = 0;
      intervalHandle = setInterval(() => {
        count += 1;
        if (res.writableEnded || rawReq.destroyed) {
          if (intervalHandle) clearInterval(intervalHandle);
          return;
        }
        writeSseChunk(res, {
          choices: [{ delta: { content: `片段${count}` } }],
        });
        if (count >= 25) {
          if (intervalHandle) clearInterval(intervalHandle);
          res.write('data: [DONE]\n\n');
          res.end();
        }
      }, 150);

      rawReq.on('close', () => {
        if (intervalHandle) clearInterval(intervalHandle);
      });
    });
    cleanups.push(async () => {
      if (intervalHandle) clearInterval(intervalHandle);
      await server.close();
    });

    const h = createTestHarness({ reasoningBaseUrl: server.baseUrl });
    const service = createLlmService({ data: h.data, engine: h.engine, events: h.events });
    cleanups.push(async () => service.dispose());

    const session = await service.llm.createSession({ title: '中止测试' });
    await service.llm.sendMessage({
      sessionId: session.id,
      content: '写一篇长报告',
    });

    // Wait for first streamed delta before aborting
    await h.waitForEvent((e) => e.type === 'delta');

    const startedAbort = Date.now();
    const abortRes = await service.llm.abortStream(session.id);
    expect(abortRes).toEqual({ aborted: true });

    const doneEvent = await h.waitForEvent((e) => e.type === 'done', 2000);
    expect(Date.now() - startedAbort).toBeLessThan(1500);
    if (doneEvent.type === 'done') {
      expect(doneEvent.message.content).toContain('第一段分析内容...');
      expect(doneEvent.message.content).toContain('[已停止生成]');
    }

    // Second abort returns aborted: false since stream is no longer active
    const secondAbort = await service.llm.abortStream(session.id);
    expect(secondAbort).toEqual({ aborted: false });
  });

  it('tests connection with latency/modelEcho, redacts API keys on error, and routes via ProxyAgent', async () => {
    const secretKey = 'sk-topsecret-never-leak-99999';
    const server = await startMockServer((req, res) => {
      if (req.headers.authorization === `Bearer ${secretKey}`) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              message: `Invalid API key provided: ${secretKey}`,
              type: 'authentication_error',
            },
          }),
        );
        return;
      }

      expect(req.body.max_tokens).toBe(16);
      expect(req.body.stream).toBe(false);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'cmpl_probe',
          model: 'deepseek-chat-echo',
          choices: [{ message: { role: 'assistant', content: 'pong' }, finish_reason: 'stop' }],
        }),
      );
    });
    cleanups.push(server.close);

    // Local HTTP forward & CONNECT tunnel proxy to verify `undici.ProxyAgent` routing
    let proxyHits = 0;
    const proxyServer = http.createServer((clientReq, clientRes) => {
      proxyHits += 1;
      const targetUrl = new URL(clientReq.url ?? '/');
      const forwardReq = http.request(
        {
          hostname: targetUrl.hostname,
          port: targetUrl.port,
          path: targetUrl.pathname + targetUrl.search,
          method: clientReq.method,
          headers: clientReq.headers,
        },
        (upstreamRes) => {
          clientRes.writeHead(upstreamRes.statusCode ?? 200, upstreamRes.headers);
          upstreamRes.pipe(clientRes);
        },
      );
      clientReq.pipe(forwardReq);
    });
    proxyServer.on('connect', (req, clientSocket, head) => {
      proxyHits += 1;
      const [host, portStr] = (req.url ?? '').split(':');
      const upstreamSocket = net.connect(Number(portStr) || 80, host, () => {
        clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) upstreamSocket.write(head);
        upstreamSocket.pipe(clientSocket);
        clientSocket.pipe(upstreamSocket);
      });
      upstreamSocket.on('error', () => clientSocket.destroy());
      clientSocket.on('error', () => upstreamSocket.destroy());
    });
    await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', () => resolve()));
    const proxyAddr = proxyServer.address();
    if (!proxyAddr || typeof proxyAddr === 'string') {
      throw new Error('Failed to start proxy server');
    }
    const proxyUrl = `http://127.0.0.1:${proxyAddr.port}`;
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          proxyServer.closeAllConnections?.();
          proxyServer.close(() => resolve());
        }),
    );

    const h = createTestHarness({ reasoningBaseUrl: server.baseUrl });
    const service = createLlmService({ data: h.data, engine: h.engine, events: h.events });
    cleanups.push(async () => service.dispose());

    // 1. Success probe
    const okRes = await service.llm.testConnection('reasoning');
    expect(okRes.ok).toBe(true);
    expect(okRes.slot).toBe('reasoning');
    expect(okRes.modelEcho).toBe('deepseek-chat-echo');
    expect(okRes.latencyMs).toBeGreaterThanOrEqual(0);

    // 2. Error probe — must redact secret key
    const errRes = await service.llm.testConnection('reasoning', {
      baseUrl: server.baseUrl,
      apiKey: secretKey,
      model: 'deepseek-reasoner',
    });
    expect(errRes.ok).toBe(false);
    expect(errRes.error).toContain('401');
    expect(errRes.error).not.toContain(secretKey);
    expect(errRes.error).toContain('[REDACTED]');

    // 3. ProxyAgent routing probe
    const proxyRes = await service.llm.testConnection('fast', {
      baseUrl: server.baseUrl,
      apiKey: 'sk-proxy-ok-1234',
      model: 'deepseek-chat',
      proxyUrl,
    });
    expect(proxyRes.ok).toBe(true);
    expect(proxyHits).toBe(1);
  });

  it('distills deduplicated memory proposals via fast slot, falls back to reasoning when fast.apiKey is empty, and runs autoDistillMemory', async () => {
    const fastServer = await startMockServer((req, res) => {
      const messages = req.body.messages as Array<{ role: string; content: string }>;
      const isTitling = messages[0]?.content?.includes('会话标题');

      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (isTitling) {
        res.end(
          JSON.stringify({
            model: 'deepseek-chat',
            choices: [{ message: { role: 'assistant', content: '89女儿村配速与宝石规划' } }],
          }),
        );
        return;
      }

      // Return 4 candidates: 1 duplicate of existing active memory + 3 valid new facts
      // wrapped in markdown ```json code fence to test resilient parsing
      const jsonPayload = [
        {
          scope: 'squad',
          category: 'speed_goal',
          content: '一速女儿村保持1400以上速度，配速宠需高于1540防乱敏', // Duplicate!
        },
        {
          scope: 'squad',
          category: 'budget',
          content: '本月金币总预算锁定 50 万，先不动金币只用闲置银币',
        },
        {
          scope: 'squad',
          category: 'adopted_plan',
          content: '决定先用7331万闲置银币把腰带2孔黑宝石从8级补到9级',
        },
        {
          scope: 'squad',
          category: 'shopping_list',
          content: '关注七区80级简易晶清诀项链（目标价45万金币以内）',
        },
      ];

      res.end(
        JSON.stringify({
          model: 'deepseek-chat',
          choices: [
            {
              message: {
                role: 'assistant',
                content: `以下是提炼结果：\n\`\`\`json\n${JSON.stringify(jsonPayload)}\n\`\`\``,
              },
            },
          ],
        }),
      );
    });
    cleanups.push(fastServer.close);

    const reasoningServer = await startMockServer((req, res) => {
      if (req.body.stream === false) {
        // Fallback distillation request when fast.apiKey is empty
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            model: 'deepseek-reasoner',
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: JSON.stringify([
                    {
                      scope: 'squad',
                      category: 'milestone',
                      content: '已完成89五开首次配速与特技摸底体检',
                    },
                  ]),
                },
              },
            ],
          }),
        );
        return;
      }

      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      writeSseChunk(res, {
        model: 'deepseek-reasoner',
        choices: [{ delta: { content: '已为您制定50万金币以内五开方案。' }, finish_reason: 'stop' }],
      });
      res.write('data: [DONE]\n\n');
      res.end();
    });
    cleanups.push(reasoningServer.close);

    // Part 1: autoDistillMemory = true + auto session titling via fast slot
    const h = createTestHarness({
      reasoningBaseUrl: reasoningServer.baseUrl,
      fastBaseUrl: fastServer.baseUrl,
      autoDistillMemory: true,
    });
    const service = createLlmService({ data: h.data, engine: h.engine, events: h.events });
    cleanups.push(async () => service.dispose());

    const session = await service.llm.createSession({
      squadId: h.squad.id,
    });
    expect(session.title).toBe('新对话');

    await service.llm.sendMessage({
      sessionId: session.id,
      content: '我只有50万金币，先用闲置银币补黑宝石，再蹲个晶清项链',
    });

    await h.waitForEvent((e) => e.type === 'done');
    const proposalEvent = await h.waitForEvent((e) => e.type === 'memory_proposals');

    expect(proposalEvent.type).toBe('memory_proposals');
    if (proposalEvent.type === 'memory_proposals') {
      // Duplicate was filtered out; 3 unique proposals emitted!
      expect(proposalEvent.proposals).toHaveLength(3);
      expect(proposalEvent.proposals.map((p) => p.category)).toEqual([
        'budget',
        'adopted_plan',
        'shopping_list',
      ]);
      expect(proposalEvent.proposals.every((p) => p.status === 'proposed')).toBe(true);
      expect(proposalEvent.proposals.every((p) => p.sourceSessionId === session.id)).toBe(true);
    }

    // Verify fast server received both titling & distillation calls
    expect(fastServer.requests.length).toBeGreaterThanOrEqual(2);
    const updatedSession = await h.data.chat.getSession(session.id);
    expect(updatedSession?.title).toBe('89女儿村配速与宝石规划');

    // Persisted in memory store with status === 'proposed'
    const proposedInStore = await h.data.memory.list({ status: 'proposed' });
    expect(
      proposedInStore.some((m) => m.content.includes('本月金币总预算锁定 50 万')),
    ).toBe(true);

    // Part 2: When fast.apiKey is empty, manual distillMemory falls back to reasoning slot
    h.settings.llm.fast.apiKey = '';
    const fallbackProposals = await service.llm.distillMemory(session.id);
    expect(fallbackProposals).toHaveLength(1);
    expect(fallbackProposals[0].category).toBe('milestone');
    expect(fallbackProposals[0].content).toContain('首次配速与特技摸底体检');
  });

  it('handles single-character context, all remaining deterministic tools, and malformed JSON tool-arg recovery', async () => {
    let step = 0;
    const server = await startMockServer((req, res) => {
      step += 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });

      if (step === 1) {
        // Verify single-character Layer 1 context (no squadId bound)
        const msgs = req.body.messages as Array<{ role: string; content: string }>;
        expect(msgs[0].content).toContain('当前绑定角色快照');
        expect(msgs[0].content).toContain('【单体预检】空白太黑');

        // Trigger multiple remaining tools + 1 malformed JSON call
        writeSseChunk(res, {
          model: 'deepseek-reasoner',
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_char',
                    type: 'function',
                    function: { name: 'analyze_character', arguments: '{}' },
                  },
                  {
                    index: 1,
                    id: 'call_cult',
                    type: 'function',
                    function: {
                      name: 'calc_cultivation',
                      arguments: JSON.stringify({
                        trackName: '宠物抗封修炼',
                        currentLevel: 16,
                        targetLevel: 20,
                        bracket: 89,
                      }),
                    },
                  },
                  {
                    index: 2,
                    id: 'call_stunt',
                    type: 'function',
                    function: {
                      name: 'check_stunt_coverage',
                      arguments: JSON.stringify({ squadId: 'squad_89' }),
                    },
                  },
                  {
                    index: 3,
                    id: 'call_pet',
                    type: 'function',
                    function: {
                      name: 'check_pet_pool',
                      arguments: JSON.stringify({ squadId: 'squad_89' }),
                    },
                  },
                  {
                    index: 4,
                    id: 'call_compare',
                    type: 'function',
                    function: {
                      name: 'compare_candidates',
                      arguments: JSON.stringify({
                        characterIds: ['char_nec_1', 'char_nec_2'],
                        bracket: 89,
                        goal: 'pve_hard',
                      }),
                    },
                  },
                  {
                    index: 5,
                    id: 'call_search',
                    type: 'function',
                    function: {
                      name: 'search_knowledge',
                      arguments: JSON.stringify({ query: '配速乱敏', topK: 3 }),
                    },
                  },
                  {
                    index: 6,
                    id: 'call_bad_json',
                    type: 'function',
                    function: {
                      name: 'calc_gem_upgrade',
                      arguments: '{not-valid-json',
                    },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        });
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      // Step 2: verify malformed tool call returned clean error payload without crashing
      const msgs = req.body.messages as Array<{ role: string; tool_call_id?: string; content?: string }>;
      const badToolMsg = msgs.find((m) => m.tool_call_id === 'call_bad_json');
      expect(badToolMsg?.content).toContain('JSON 解析失败');

      writeSseChunk(res, {
        model: 'deepseek-reasoner',
        choices: [{ delta: { content: '全量工具审计已完成并忽略异常参数。' }, finish_reason: 'stop' }],
      });
      res.write('data: [DONE]\n\n');
      res.end();
    });
    cleanups.push(server.close);

    const h = createTestHarness({ reasoningBaseUrl: server.baseUrl });
    const service = createLlmService({ data: h.data, engine: h.engine, events: h.events });
    cleanups.push(async () => service.dispose());

    const session = await service.llm.createSession({
      title: '单角色全工具测试',
      characterId: h.character.id,
    });

    await service.llm.sendMessage({
      sessionId: session.id,
      content: '全面检查空白太黑并检索配速攻略',
    });

    const doneEvent = await h.waitForEvent((e) => e.type === 'done');
    expect(h.engine.analyzeCharacter).toHaveBeenCalled();
    expect(h.engine.calcCultivation).toHaveBeenCalled();
    expect(h.engine.checkStuntCoverage).toHaveBeenCalledWith('squad_89');
    expect(h.engine.checkPetPool).toHaveBeenCalledWith('squad_89');
    expect(h.engine.compareCandidates).toHaveBeenCalled();
    expect(h.data.workspace.search).toHaveBeenCalled();
    expect(h.calculationLogs).toHaveLength(7);

    const badEnd = h.emittedEvents.find(
      (e) => e.type === 'tool_end' && e.trace.id === 'call_bad_json',
    );
    expect(badEnd?.type === 'tool_end' && badEnd.trace.status).toBe('error');
    if (doneEvent.type === 'done') {
      expect(doneEvent.message.content).toBe('全量工具审计已完成并忽略异常参数。');
    }
  });

  it('caps tool calling at 6 turns and forces a tool-free final synthesis turn', async () => {
    let turnsSeen = 0;
    const server = await startMockServer((req, res) => {
      turnsSeen += 1;
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });

      if (turnsSeen <= 6) {
        expect(Array.isArray(req.body.tools)).toBe(true);
        writeSseChunk(res, {
          model: 'deepseek-reasoner',
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: `call_loop_${turnsSeen}`,
                    type: 'function',
                    function: { name: 'get_server_prices', arguments: '{}' },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        });
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      // 7th turn must NOT pass `tools` so model synthesizes final answer
      expect(req.body.tools).toBeUndefined();
      writeSseChunk(res, {
        model: 'deepseek-reasoner',
        choices: [{ delta: { content: '已达到6轮工具上限，汇总最终结论。' }, finish_reason: 'stop' }],
      });
      res.write('data: [DONE]\n\n');
      res.end();
    });
    cleanups.push(server.close);

    const h = createTestHarness({ reasoningBaseUrl: server.baseUrl });
    const service = createLlmService({ data: h.data, engine: h.engine, events: h.events });
    cleanups.push(async () => service.dispose());

    const session = await service.llm.createSession({ title: '工具上限测试' });
    await service.llm.sendMessage({
      sessionId: session.id,
      content: '不断查物价',
      enableRecall: false,
    });

    const doneEvent = await h.waitForEvent((e) => e.type === 'done');
    expect(turnsSeen).toBe(7);
    expect(h.calculationLogs).toHaveLength(6);
    if (doneEvent.type === 'done') {
      expect(doneEvent.message.content).toBe('已达到6轮工具上限，汇总最终结论。');
    }
  });

  it('returns clean Chinese errors for blank API key on cloud endpoints and redacts non-sk API keys and proxy credentials in HTTP 200 JSON/SSE errors', async () => {
    const customToken = 'custom-provider-token-9f8e7d6c5b4a';
    const proxyPass = 'super_secret_proxy_pw_777';
    const proxyWithCreds = `http://alice:${proxyPass}@proxy.example.com:8080`;

    const server = await startMockServer((req, res) => {
      if (req.body.stream === false) {
        // HTTP 200 JSON error body echoing non-sk token + proxy credential URL
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              message: `Upstream rejected key=${customToken} via ${proxyWithCreds}`,
              code: `err_${customToken}`,
              type: 'auth_error',
            },
          }),
        );
        return;
      }

      // HTTP 200 SSE error chunk echoing non-sk token + proxy credential URL
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      writeSseChunk(res, {
        error: {
          message: `Stream auth failed for ${customToken} through ${proxyWithCreds}`,
          type: 'stream_auth_error',
        },
      });
      res.write('data: [DONE]\n\n');
      res.end();
    });
    cleanups.push(server.close);

    // 1. Blank API key on non-localhost cloud endpoint -> clean Chinese errors on BOTH testConnection & sendMessage
    const cloudHarness = createTestHarness({
      reasoningBaseUrl: 'https://api.deepseek.com/v1',
      reasoningApiKey: '',
    });
    const cloudService = createLlmService({
      data: cloudHarness.data,
      engine: cloudHarness.engine,
      events: cloudHarness.events,
    });
    cleanups.push(async () => cloudService.dispose());

    const testBlank = await cloudService.llm.testConnection('reasoning');
    expect(testBlank.ok).toBe(false);
    expect(testBlank.error).toContain('未配置 API Key');

    const cloudSession = await cloudService.llm.createSession({ title: '空Key测试' });
    await cloudService.llm.sendMessage({
      sessionId: cloudSession.id,
      content: '你好',
    });
    const blankKeyErr = await cloudHarness.waitForEvent((e) => e.type === 'error');
    expect(blankKeyErr.type).toBe('error');
    if (blankKeyErr.type === 'error') {
      expect(blankKeyErr.error).toContain('API Key');
    }

    // 2. HTTP 200 JSON error (testConnection) & HTTP 200 SSE error (sendMessage) redact non-sk key & proxy password
    const h = createTestHarness({
      reasoningBaseUrl: server.baseUrl,
      reasoningApiKey: customToken,
    });
    const service = createLlmService({ data: h.data, engine: h.engine, events: h.events });
    cleanups.push(async () => service.dispose());

    const jsonErrRes = await service.llm.testConnection('reasoning');
    expect(jsonErrRes.ok).toBe(false);
    expect(jsonErrRes.error).not.toContain(customToken);
    expect(jsonErrRes.error).not.toContain(proxyPass);
    expect(jsonErrRes.error).toContain('[REDACTED]');
    expect(jsonErrRes.error).toContain('http://alice:[REDACTED]@proxy.example.com:8080');

    const sseSession = await service.llm.createSession({ title: 'SSE脱敏测试' });
    await service.llm.sendMessage({
      sessionId: sseSession.id,
      content: '触发200 SSE错误',
      enableRecall: false,
    });
    const sseErrEvent = await h.waitForEvent((e) => e.type === 'error');
    expect(sseErrEvent.type).toBe('error');
    if (sseErrEvent.type === 'error') {
      expect(sseErrEvent.error).not.toContain(customToken);
      expect(sseErrEvent.error).not.toContain(proxyPass);
      expect(sseErrEvent.error).toContain('[REDACTED]');
      expect(sseErrEvent.error).toContain('http://alice:[REDACTED]@proxy.example.com:8080');
    }

    // 3. Invalid proxyUrl with credentials redacts password in getDispatcher error
    const badProxyRes = await service.llm.testConnection('fast', {
      baseUrl: server.baseUrl,
      apiKey: customToken,
      model: 'deepseek-chat',
      proxyUrl: `ftp://bob:${proxyPass}@proxy.example.com:21`,
    });
    expect(badProxyRes.ok).toBe(false);
    expect(badProxyRes.error).not.toContain(proxyPass);
    expect(badProxyRes.error).toContain('ftp://bob:[REDACTED]@proxy.example.com:21');
  });
});
