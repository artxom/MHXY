import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MainEventEmitter } from '../electron/main';
import { createCbgService, loadBundledSampleFixture } from '../electron/services/cbg';
import { createEngineService } from '../electron/services/engine';
import { createLlmService } from '../electron/services/llm';
import { createStorageService } from '../electron/services/storage';
import type { ChatStreamEvent } from '../src/shared/types';

interface MockOpenAiRequest {
  model: string;
  stream?: boolean;
  messages: Array<{
    role: string;
    content: string | null;
    tool_call_id?: string;
    name?: string;
    tool_calls?: unknown[];
  }>;
  tools?: Array<{ type: string; function: { name: string } }>;
}

function writeSseChunk(res: http.ServerResponse, payload: unknown): void {
  res.write(`data: ${JSON.stringify(payload)}\n\n`);
}

function startMockOpenAiServer(): Promise<{
  baseUrl: string;
  requests: MockOpenAiRequest[];
  close: () => Promise<void>;
}> {
  const requests: MockOpenAiRequest[] = [];

  const server = http.createServer((req, res) => {
    if (req.method !== 'POST' || !req.url?.endsWith('/chat/completions')) {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }

    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as MockOpenAiRequest;
      requests.push(body);

      const sysContent = body.messages.find((m) => m.role === 'system')?.content ?? '';
      const hasToolResults = body.messages.some((m) => m.role === 'tool');

      // Fast-slot requests: memory distillation or session title generation
      if (body.model === 'mock-fast') {
        const isDistill =
          sysContent.includes('记忆') ||
          body.messages.some((m) => (m.content ?? '').includes('记忆'));
        const content = isDistill
          ? JSON.stringify([
              {
                category: 'shopping_list',
                content: '优先为89级女儿村空白太黑补齐一只速度≥1525的配速血宠防止乱敏',
              },
            ])
          : '89女儿村低成本配速提升';

        if (body.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
          writeSseChunk(res, {
            id: 'fast-1',
            model: 'mock-fast',
            choices: [{ index: 0, delta: { content }, finish_reason: null }],
          });
          writeSseChunk(res, {
            id: 'fast-1',
            model: 'mock-fast',
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          });
          res.write('data: [DONE]\n\n');
          res.end();
        } else {
          res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
          res.end(
            JSON.stringify({
              id: 'fast-1',
              model: 'mock-fast',
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content },
                  finish_reason: 'stop',
                },
              ],
            }),
          );
        }
        return;
      }

      // Reasoning-slot Turn 1: trigger REAL deterministic tools (`analyze_squad` + `calc_gem_upgrade`)
      if (!hasToolResults && body.tools && body.tools.length > 0) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        writeSseChunk(res, {
          id: 'r-turn-1',
          model: 'mock-reasoner',
          choices: [
            {
              index: 0,
              delta: {
                reasoning_content: '先调用全队诊断和宝石计算工具，获取精确数值，不做口算。',
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_squad_1',
                    type: 'function',
                    function: { name: 'analyze_squad', arguments: '{}' },
                  },
                  {
                    index: 1,
                    id: 'call_gem_1',
                    type: 'function',
                    function: {
                      name: 'calc_gem_upgrade',
                      arguments: JSON.stringify({
                        gemType: '黑宝石',
                        currentLevel: 8,
                        targetLevel: 9,
                      }),
                    },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        });
        writeSseChunk(res, {
          id: 'r-turn-1',
          model: 'mock-reasoner',
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
        });
        res.write('data: [DONE]\n\n');
        res.end();
        return;
      }

      // Reasoning-slot Turn 2: synthesize final advice from real engine tool results
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      writeSseChunk(res, {
        id: 'r-turn-2',
        model: 'mock-reasoner',
        choices: [
          {
            index: 0,
            delta: {
              reasoning_content: '工具返回了精确的配速与8升9黑宝石银币成本，整理最终方案。',
            },
            finish_reason: null,
          },
        ],
      });
      writeSseChunk(res, {
        id: 'r-turn-2',
        model: 'mock-reasoner',
        choices: [
          {
            index: 0,
            delta: {
              content:
                '根据确定性引擎计算：空白太黑(89级女儿村)当前闲置银币充足，8级升9级黑宝石需128颗1级宝石；首要缺口是补配速血宠(速度≥1525防乱敏)。',
            },
            finish_reason: null,
          },
        ],
      });
      writeSseChunk(res, {
        id: 'r-turn-2',
        model: 'mock-reasoner',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
      });
      res.write('data: [DONE]\n\n');
      res.end();
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('Failed to bind mock OpenAI server');
      }
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}/v1`,
        requests,
        close: () =>
          new Promise<void>((resClose) => {
            server.close(() => resClose());
          }),
      });
    });
  });
}

async function waitFor<T>(
  check: () => T | undefined | false,
  timeoutMs = 5000,
): Promise<T> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const val = check();
    if (val) return val;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

describe('Full 4-Service End-to-End Integration (CBG + Storage + Engine + LLM + Real sync-workspace)', () => {
  const cleanupDirs: string[] = [];
  let closeServer: (() => Promise<void>) | null = null;

  afterEach(async () => {
    if (closeServer) {
      await closeServer();
      closeServer = null;
    }
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs complete CBG import -> SQLite -> real sync-workspace -> deterministic engine -> LLM tool calls -> memory distillation -> restart persistence', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhxy-e2e-'));
    cleanupDirs.push(tmpDir);

    // Copy real sync-workspace/ into isolated temp workspace so real rules/prices/knowledge are tested without polluting repo
    const repoWorkspace = path.resolve(process.cwd(), 'sync-workspace');
    const tempWorkspace = path.join(tmpDir, 'sync-workspace');
    fs.cpSync(repoWorkspace, tempWorkspace, { recursive: true });

    const dbPath = path.join(tmpDir, 'mhxy-e2e.sqlite');
    const cbgCacheDir = path.join(tmpDir, 'cbg-cache');

    const streamEvents: ChatStreamEvent[] = [];
    const events: MainEventEmitter = {
      emitChatStream: (evt) => streamEvents.push(evt),
      emitCbgBrowserEvent: () => {},
      emitWorkspaceChanged: () => {},
    };

    const mockServer = await startMockOpenAiServer();
    closeServer = mockServer.close;

    // 1. Wire all 4 real services identically to electron/main.ts
    const storage = await createStorageService({
      dbPath,
      defaultWorkspaceDir: tempWorkspace,
      events,
      enableWatcher: false,
    });
    const cbg = createCbgService({
      events,
      cacheDir: cbgCacheDir,
      disableCdnDictionaries: true,
    });
    const engine = createEngineService({ storage });
    const llm = createLlmService({ storage, engine, events });

    // Verify real sync-workspace loaded with ZERO parseErrors
    const wsStatus = await storage.workspace.getStatus();
    expect(wsStatus.exists).toBe(true);
    expect(wsStatus.parseErrors).toEqual([]);
    expect(wsStatus.ruleFiles.length).toBeGreaterThanOrEqual(5);
    expect(wsStatus.knowledgeFiles.length).toBeGreaterThanOrEqual(4);
    expect(wsStatus.priceFiles).toContain('prices/default-server.json');

    const serverPrices = await storage.workspace.getPrices();
    expect(serverPrices.silverPerGold).toBe(100);
    expect(serverPrices.gemLevel1Silver['黑宝石']).toBeGreaterThan(0);

    // 2. Decode real CBG raw fixture via CBG service
    const sampleUrl =
      'https://my.cbg.163.com/cgi/mweb/equip/832/202612200001716-832-SSQVRM7XQDOQ?share_price=546600';
    const parsedUrl = await cbg.cbg.parseUrl(sampleUrl);
    expect(parsedUrl.isValid).toBe(true);
    expect(parsedUrl.serverId).toBe('832');

    const { rawJson } = loadBundledSampleFixture();
    const importResult = await cbg.cbg.importJson(rawJson, sampleUrl);
    expect(importResult.ok).toBe(true);
    expect(importResult.snapshot).toBeDefined();
    expect(importResult.snapshot!.basic.name).toBe('空白太黑');
    expect(importResult.snapshot!.basic.sect).toBe('女儿村');
    expect(importResult.snapshot!.basic.level).toBe(89);
    expect(importResult.snapshot!.equipments.length).toBeGreaterThanOrEqual(6);
    expect(importResult.snapshot!.lunhui.length).toBeGreaterThan(0);

    // 3. Create squad & persist character snapshot in SQLite
    const squad = await storage.squad.create({
      name: '勇武89五开测试队',
      bracket: 89,
      goal: 'pve_hard',
      serverName: '七区·佳人有约',
      budgetGold: 300000,
    });

    const saved = await storage.character.saveSnapshot({
      snapshot: importResult.snapshot!,
      squadId: squad.id,
      isCandidate: false,
    });
    const updatedSquad = await storage.squad.setMembers(squad.id, [
      saved.character.id,
    ]);
    expect(updatedSquad.memberIds).toEqual([saved.character.id]);

    // Seed an active memory entry to verify Layer-1 injection
    await storage.memory.create({
      scope: 'squad',
      scopeId: squad.id,
      category: 'budget',
      content: '本月金币预算上限30万，优先使用闲置银币零金币提升',
      status: 'active',
    });

    // 4. Run deterministic single-character & squad engine analysis using real rules/prices
    const charReport = await engine.engine.analyzeCharacter({
      characterId: saved.character.id,
      bracket: 89,
      goal: 'pve_hard',
    });
    expect(charReport.characterName).toBe('空白太黑');
    expect(charReport.benchmarkComparison.length).toBeGreaterThan(0);
    expect(charReport.recommendations.length).toBeGreaterThan(0);
    expect(charReport.compactMarkdownSummary).toContain('空白太黑');

    const squadReport = await engine.engine.analyzeSquad({
      squadId: squad.id,
      budgetGold: 300000,
    });
    expect(squadReport.memberReports).toHaveLength(1);
    expect(squadReport.speedChain.orderedUnits.length).toBeGreaterThan(0);
    expect(squadReport.stuntCoverage.items.length).toBeGreaterThan(0);
    expect(squadReport.petPool.buckets.length).toBeGreaterThan(0);

    // 5. Verify CJK BM25 search hits REAL sync-workspace/knowledge/*.md
    const knowledgeHits = await storage.workspace.search({
      query: '轮回令 宝石',
      squadId: squad.id,
      topK: 6,
    });
    expect(knowledgeHits.length).toBeGreaterThan(0);
    expect(
      knowledgeHits.some(
        (h) =>
          h.sourceType === 'knowledge' &&
          (h.sourceRef.includes('04-qiling-xingyin-lunhui') ||
            h.sourceRef.includes('01-lowest-cost-upgrade')),
      ),
    ).toBe(true);

    // 6. Configure dual-slot LLM pointing at local mock OpenAI SSE server
    const defaultSettings = await storage.settings.get();
    await storage.settings.save({
      llm: {
        ...defaultSettings.llm,
        autoDistillMemory: true,
        contextTopK: 5,
        reasoning: {
          ...defaultSettings.llm.reasoning,
          baseUrl: mockServer.baseUrl,
          apiKey: 'sk-e2e-reasoning',
          model: 'mock-reasoner',
        },
        fast: {
          ...defaultSettings.llm.fast,
          baseUrl: mockServer.baseUrl,
          apiKey: 'sk-e2e-fast',
          model: 'mock-fast',
        },
      },
    });

    const session = await llm.llm.createSession({
      title: '全链路策略分析',
      squadId: squad.id,
      characterId: saved.character.id,
    });

    const ack = await llm.llm.sendMessage({
      sessionId: session.id,
      content: '帮我看下轮回令和黑宝石怎么低成本提升，以及配速有没有缺口？',
      enableRecall: true,
      enableTools: true,
    });
    expect(ack.accepted).toBe(true);

    // Wait for assistant turn completion AND auto memory distillation proposals
    const doneEvent = await waitFor(() =>
      streamEvents.find(
        (e): e is Extract<ChatStreamEvent, { type: 'done' }> =>
          e.type === 'done' && e.sessionId === session.id,
      ),
    );
    const proposalEvent = await waitFor(() =>
      streamEvents.find(
        (e): e is Extract<ChatStreamEvent, { type: 'memory_proposals' }> =>
          e.type === 'memory_proposals' && e.sessionId === session.id,
      ),
    );

    expect(doneEvent.message.content).toContain('空白太黑');
    expect(doneEvent.message.reasoningContent).toContain('不');
    expect(doneEvent.message.toolCalls).toHaveLength(2);
    expect(doneEvent.message.toolCalls?.map((t) => t.toolName)).toEqual([
      'analyze_squad',
      'calc_gem_upgrade',
    ]);
    expect(doneEvent.message.toolCalls?.every((t) => t.status === 'success')).toBe(
      true,
    );

    // Verify Layer-1 ground truth & Layer-2 knowledge recall were injected into OpenAI request
    const firstReasoningReq = mockServer.requests.find(
      (r) => r.model === 'mock-reasoner',
    )!;
    const systemPrompt = firstReasoningReq.messages[0]?.content ?? '';
    expect(systemPrompt).toContain('空白太黑');
    expect(systemPrompt).toContain('本月金币预算上限30万');
    expect(systemPrompt).toContain('轮回令');

    // Verify Turn 2 received real deterministic engine tool outputs (`128` level-1 gems for 8->9!)
    const secondReasoningReq = mockServer.requests.filter(
      (r) => r.model === 'mock-reasoner',
    )[1];
    const gemToolMsg = secondReasoningReq.messages.find(
      (m) => m.role === 'tool' && m.tool_call_id === 'call_gem_1',
    );
    expect(gemToolMsg?.content).toContain('128');

    // Verify calculation_logs recorded real tool executions
    const calcLogs = await storage.listCalculationLogs({ squadId: squad.id });
    expect(calcLogs.some((l) => l.toolName === 'analyze_squad')).toBe(true);
    expect(calcLogs.some((l) => l.toolName === 'calc_gem_upgrade')).toBe(true);

    // 7. Approve distilled memory proposal & export Markdown into sync-workspace/memory/
    expect(proposalEvent.proposals.length).toBeGreaterThan(0);
    const proposedRows = await storage.memory.list({
      scope: 'squad',
      scopeId: squad.id,
      status: 'proposed',
    });
    expect(proposedRows.length).toBeGreaterThan(0);

    const approved = await storage.memory.approveProposal(proposedRows[0].id);
    expect(approved.status).toBe('active');
    expect(approved.content).toContain('配速血宠');

    const exportedMd = await storage.memory.exportMarkdown('squad', squad.id);
    expect(fs.existsSync(exportedMd.filePath)).toBe(true);
    expect(exportedMd.content).toContain('配速血宠');
    expect(exportedMd.content).toContain('本月金币预算上限30万');

    // 8. Dispose all services (reverse order, atomic SQLite flush) and verify restart persistence
    await llm.dispose();
    await cbg.dispose();
    await storage.dispose();

    const reopened = await createStorageService({
      dbPath,
      defaultWorkspaceDir: tempWorkspace,
      events,
      enableWatcher: false,
    });

    try {
      const persistedSquad = await reopened.squad.get(squad.id);
      expect(persistedSquad?.name).toBe('勇武89五开测试队');
      expect(persistedSquad?.memberIds).toEqual([saved.character.id]);

      const persistedChar = await reopened.character.get(saved.character.id);
      expect(persistedChar?.latestSnapshot?.basic.name).toBe('空白太黑');

      const persistedMsgs = await reopened.chat.getMessages(session.id);
      expect(persistedMsgs).toHaveLength(2);
      expect(persistedMsgs[1].toolCalls).toHaveLength(2);

      const persistedLogs = await reopened.listCalculationLogs({
        squadId: squad.id,
      });
      expect(persistedLogs.length).toBeGreaterThanOrEqual(2);

      const persistedMemories = await reopened.memory.list({
        scope: 'squad',
        scopeId: squad.id,
        status: 'active',
      });
      expect(persistedMemories).toHaveLength(2);
    } finally {
      await reopened.dispose();
    }
  });
});
