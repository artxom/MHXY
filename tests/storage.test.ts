import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MainEventEmitter } from '../electron/main';
import {
  createStorageService,
  type StorageInternalApi,
} from '../electron/services/storage';
import type {
  CharacterSnapshot,
  WorkspaceFileStatus,
} from '../src/shared/types';

function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'mhxy-storage-test-'));
}

function loadRealCbgSample(): CharacterSnapshot {
  const fixturePath = path.resolve(process.cwd(), 'fixtures/cbg-sample.json');
  return JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as CharacterSnapshot;
}

function createEventRecorder() {
  const workspaceEvents: WorkspaceFileStatus[] = [];
  const events: MainEventEmitter = {
    emitChatStream: () => {},
    emitCbgBrowserEvent: () => {},
    emitWorkspaceChanged: (status) => {
      workspaceEvents.push(status);
    },
  };
  return { events, workspaceEvents };
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 3500,
): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe('Dual-Track Storage, CJK BM25 Search & Sync-Workspace Service', () => {
  const cleanupDirs: string[] = [];
  const activeServices: StorageInternalApi[] = [];

  afterEach(async () => {
    while (activeServices.length > 0) {
      const svc = activeServices.pop()!;
      await svc.dispose();
    }
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('persists squads, characters, snapshots, settings, chats, and calc logs atomically across restart', async () => {
    const tmpDir = createTempDir();
    cleanupDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'data', 'mhxy.sqlite');
    const wsDir = path.join(tmpDir, 'sync-workspace');
    fs.mkdirSync(wsDir, { recursive: true });

    const { events } = createEventRecorder();
    const storage1 = await createStorageService({
      dbPath,
      defaultWorkspaceDir: wsDir,
      events,
      enableWatcher: false,
    });
    activeServices.push(storage1);

    const squad = await storage1.squad.create({
      name: '勇武89五开地煞队',
      bracket: 89,
      goal: 'pve_hard',
      serverName: '七区·佳人有约',
      budgetGold: 500000,
      budgetRmb: 3000,
    });

    const sample = loadRealCbgSample();
    const { character, snapshot } = await storage1.character.saveSnapshot({
      snapshot: sample,
      squadId: squad.id,
      alias: '主力女儿村',
      isCandidate: false,
    });

    expect(character.squadId).toBe(squad.id);
    expect(character.latestSnapshotId).toBe(snapshot.id);
    expect(character.latestSnapshot?.basic.name).toBe('空白太黑');

    const members = await storage1.getSquadMemberSnapshots(squad.id);
    expect(members).toHaveLength(1);
    expect(members[0].snapshot.basic.sect).toBe('女儿村');

    const currentSettings = await storage1.settings.get();
    await storage1.settings.save({
      activePriceProfile: 'custom-832',
      llm: {
        ...currentSettings.llm,
        reasoning: {
          ...currentSettings.llm.reasoning,
          apiKey: 'sk-test-reasoning',
          model: 'deepseek-reasoner',
        },
      },
    });

    const session = await storage1.chat.createSession({
      title: '89地煞配速咨询',
      squadId: squad.id,
      characterId: character.id,
    });
    await storage1.chat.appendMessage({
      sessionId: session.id,
      role: 'user',
      content: '女儿村速度1383配速血宠需要多少速度才不会乱敏？',
    });
    await storage1.chat.appendMessage({
      sessionId: session.id,
      role: 'assistant',
      content: '为防止±5%战斗速度波动乱敏，配速宠速度建议至少比人物高10%，即 1522 以上。',
      modelUsed: 'deepseek-reasoner',
    });

    const calcId = await storage1.logCalculation({
      squadId: squad.id,
      characterId: character.id,
      toolName: 'check_speed_chain',
      input: { squadId: squad.id },
      output: { hasChaosRisk: false },
      summaryText: '女儿村 1383 速度链校验通过，建议配速血宠 1525 速度',
    });
    expect(calcId).toMatch(/^calc_/);

    // Close cleanly (triggers synchronous atomic flush) and reopen from disk
    activeServices.pop();
    await storage1.dispose();
    expect(fs.existsSync(dbPath)).toBe(true);

    const storage2 = await createStorageService({
      dbPath,
      defaultWorkspaceDir: wsDir,
      events,
      enableWatcher: false,
    });
    activeServices.push(storage2);

    const reloadedSquad = await storage2.squad.get(squad.id);
    expect(reloadedSquad?.name).toBe('勇武89五开地煞队');
    expect(reloadedSquad?.memberIds).toContain(character.id);

    const reloadedSnap = await storage2.getLatestSnapshot(character.id);
    expect(reloadedSnap?.basic.name).toBe('空白太黑');
    expect(reloadedSnap?.currency.silver).toBe(73319379);

    const reloadedSettings = await storage2.settings.get();
    expect(reloadedSettings.activePriceProfile).toBe('custom-832');
    expect(reloadedSettings.llm.reasoning.apiKey).toBe('sk-test-reasoning');

    const sessions = await storage2.chat.listSessions({ squadId: squad.id });
    expect(sessions).toHaveLength(1);
    expect(sessions[0].messageCount).toBe(2);

    const msgs = await storage2.chat.getMessages(session.id);
    expect(msgs).toHaveLength(2);
    expect(msgs[1].modelUsed).toBe('deepseek-reasoner');

    const logs = await storage2.listCalculationLogs({ squadId: squad.id });
    expect(logs).toHaveLength(1);
    expect(logs[0].toolName).toBe('check_speed_chain');
  });

  it('tracks versioned character snapshots, deduplicates identical saves, and computes detailed diffs', async () => {
    const tmpDir = createTempDir();
    cleanupDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'diff.sqlite');
    const wsDir = path.join(tmpDir, 'ws');
    fs.mkdirSync(wsDir, { recursive: true });

    const { events } = createEventRecorder();
    const storage = await createStorageService({
      dbPath,
      defaultWorkspaceDir: wsDir,
      events,
      enableWatcher: false,
    });
    activeServices.push(storage);

    const snap1 = loadRealCbgSample();
    const saved1 = await storage.character.saveSnapshot({
      snapshot: snap1,
      isCandidate: true,
    });

    // Identical re-save should dedup instead of creating duplicate version
    const savedDup = await storage.character.saveSnapshot({
      snapshot: snap1,
      existingCharacterId: saved1.character.id,
    });
    expect(savedDup.snapshot.id).toBe(saved1.snapshot.id);

    // Create upgraded v2 snapshot (boosted speed, upgraded gem slot 2, cultivation, added pet)
    const snap2: CharacterSnapshot = JSON.parse(JSON.stringify(snap1));
    snap2.id = 'snap_v2_upgraded';
    snap2.capturedAt = '2026-12-27T05:04:10Z';
    snap2.rawPayloadHash = undefined;
    snap2.basic.score += 420;
    snap2.panel.speed += 24;
    snap2.currency.silver -= 5000000;
    snap2.currency.gold -= 30000;
    const helmet = snap2.equipments.find((e) => e.slot === 'helmet' && e.equipped)!;
    helmet.gems[1] = {
      slotIndex: 2,
      gemType: '月亮石',
      level: 10,
      statName: '物理防御',
      statValue: 120,
    };
    snap2.cultivation.pet.antiSeal = Math.max(0, snap2.cultivation.pet.antiSeal - 2);
    snap2.pets.push({
      id: 'pet_new_speed_1',
      name: '新配速雾中仙',
      species: '雾中仙',
      level: 99,
      score: 4850,
      stats: {
        hp: 5800,
        physAtk: 400,
        physDef: 1400,
        magicAtk: 600,
        magicDef: 1200,
        speed: 1550,
      },
      aptitudes: {
        attack: 1000,
        defense: 1450,
        hp: 5200,
        magic: 2400,
        speed: 1550,
        growth: 1.26,
      },
      skills: [{ name: '高级敏捷', isAdvanced: true }],
      neidan: [],
      equipments: [],
      ornaments: [],
    });

    const saved2 = await storage.character.saveSnapshot({
      snapshot: snap2,
      existingCharacterId: saved1.character.id,
    });

    const history = await storage.character.listSnapshots(saved1.character.id);
    expect(history).toHaveLength(2);
    expect(history[0].id).toBe(saved2.snapshot.id);

    const diff = await storage.character.diffSnapshots(
      saved1.snapshot.id,
      saved2.snapshot.id,
    );
    expect(diff.capturedDeltaHours).toBe(24);
    expect(diff.statDeltas.score?.delta).toBe(420);
    expect(diff.statDeltas.speed?.delta).toBe(24);
    expect(diff.currencyDeltas).toEqual({ silver: -5000000, gold: -30000 });
    expect(diff.gemChanges).toEqual([
      {
        slot: 'helmet',
        slotIndex: 2,
        before: '9级月亮石',
        after: '10级月亮石',
      },
    ]);
    expect(diff.cultivationChanges).toHaveLength(1);
    expect(diff.petChanges.some((p) => p.name === '新配速雾中仙' && p.change === 'added')).toBe(true);
    expect(diff.summaryText).toContain('综合评分');
    expect(diff.summaryText).toContain('宝石变化');
  });

  it('persists updated snapshot when same rawPayloadHash is re-decoded with improved accuracy', async () => {
    const tmpDir = createTempDir();
    cleanupDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'redecode.sqlite');
    const wsDir = path.join(tmpDir, 'ws');
    fs.mkdirSync(wsDir, { recursive: true });

    const { events } = createEventRecorder();
    const storage = await createStorageService({
      dbPath,
      defaultWorkspaceDir: wsDir,
      events,
      enableWatcher: false,
    });
    activeServices.push(storage);

    const snap1 = loadRealCbgSample();
    const saved1 = await storage.character.saveSnapshot({
      snapshot: snap1,
      isCandidate: true,
    });

    const snap1Fixed: CharacterSnapshot = JSON.parse(JSON.stringify(snap1));
    snap1Fixed.id = 'snap_same_raw_hash_redecoded';
    snap1Fixed.equipments = snap1Fixed.equipments.map((eq, idx) =>
      idx === snap1Fixed.equipments.length - 1 ? { ...eq, equipped: false, name: `${eq.name}(修正)` } : eq,
    );

    const savedFixed = await storage.character.saveSnapshot({
      snapshot: snap1Fixed,
      existingCharacterId: saved1.character.id,
    });
    expect(savedFixed.snapshot.id).not.toBe(saved1.snapshot.id);
    expect(savedFixed.snapshot.equipments[savedFixed.snapshot.equipments.length - 1].name).toContain('(修正)');

    const latest = await storage.getLatestSnapshot(saved1.character.id);
    expect(latest?.id).toBe(savedFixed.snapshot.id);
  });

  it('performs accurate CJK BM25 search across knowledge, snapshots, chats, calc logs, and squad isolation', async () => {
    const tmpDir = createTempDir();
    cleanupDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'search.sqlite');
    const wsDir = path.join(tmpDir, 'ws');
    fs.mkdirSync(path.join(wsDir, 'knowledge'), { recursive: true });
    fs.writeFileSync(
      path.join(wsDir, 'knowledge', '01-stunts.md'),
      '# 特技与配速指南\n\n地煞难度PVE必备罗汉金钟与冰清诀（或晶清诀），同时注意五开配速防止乱敏。\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(wsDir, 'knowledge', '02-gems.md'),
      '# 双孔宝石优先级\n\n每件装备有两个独立宝石孔，优先把闲置银币砸向低等级宝石孔实现零金币提升。\n',
      'utf8',
    );

    const { events } = createEventRecorder();
    const storage = await createStorageService({
      dbPath,
      defaultWorkspaceDir: wsDir,
      events,
      enableWatcher: false,
    });
    activeServices.push(storage);

    const squadA = await storage.squad.create({
      name: '一队',
      bracket: 89,
      goal: 'pve_hard',
    });
    const squadB = await storage.squad.create({
      name: '二队',
      bracket: 69,
      goal: 'pvp_arena',
    });

    await storage.character.saveSnapshot({
      snapshot: loadRealCbgSample(),
      squadId: squadA.id,
    });

    const sessB = await storage.chat.createSession({
      title: '二队私密策略',
      squadId: squadB.id,
    });
    await storage.chat.appendMessage({
      sessionId: sessB.id,
      role: 'user',
      content: '二队专属暗号：冰清诀准备换慈航普度',
    });

    // Chinese term queries: 冰清诀, 罗汉金钟, 女儿村, 配速
    const hitBingqing = await storage.workspace.search({
      query: '冰清诀',
      squadId: squadA.id,
    });
    expect(hitBingqing.length).toBeGreaterThan(0);
    expect(hitBingqing[0].sourceType).toBe('knowledge');
    // Must NOT leak squadB private chat when searching within squadA
    expect(hitBingqing.some((h) => h.snippet.includes('二队专属暗号'))).toBe(false);

    const hitLuohan = await storage.workspace.search({ query: '罗汉金钟' });
    expect(hitLuohan.some((h) => h.sourceType === 'knowledge')).toBe(true);
    expect(hitLuohan.some((h) => h.sourceType === 'snapshot')).toBe(true);

    const hitNvercun = await storage.workspace.search({ query: '女儿村' });
    expect(hitNvercun[0].sourceType).toBe('snapshot');
    expect(hitNvercun[0].title).toContain('女儿村');

    const hitPeisu = await storage.workspace.search({ query: '配速' });
    expect(hitPeisu.some((h) => h.title.includes('特技与配速指南'))).toBe(true);
  });

  it('hot-reloads sync-workspace via chokidar and stays resilient to malformed JSON parseErrors', async () => {
    const tmpDir = createTempDir();
    cleanupDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'ws.sqlite');
    const wsDir = path.join(tmpDir, 'sync-workspace');
    fs.mkdirSync(path.join(wsDir, 'rules'), { recursive: true });
    fs.mkdirSync(path.join(wsDir, 'prices'), { recursive: true });
    fs.mkdirSync(path.join(wsDir, 'knowledge'), { recursive: true });

    fs.writeFileSync(
      path.join(wsDir, 'rules', 'gems.json'),
      JSON.stringify({ version: 1, maxLevel: { '89': 11 } }, null, 2),
      'utf8',
    );
    fs.writeFileSync(
      path.join(wsDir, 'rules', 'broken.json'),
      '{ invalid json !!!',
      'utf8',
    );
    fs.writeFileSync(
      path.join(wsDir, 'prices', 'default-server.json'),
      JSON.stringify({
        profileId: 'default-server',
        serverName: '测试一区',
        silverPerGold: 100,
        gemLevel1Silver: { 黑宝石: 135000, 月亮石: 62000 },
        cultivationSilverPerExp: 2000,
      }),
      'utf8',
    );

    const { events, workspaceEvents } = createEventRecorder();
    const storage = await createStorageService({
      dbPath,
      defaultWorkspaceDir: wsDir,
      events,
      enableWatcher: true,
      watcherDebounceMs: 120,
    });
    activeServices.push(storage);

    const status1 = await storage.workspace.getStatus();
    expect(status1.watching).toBe(true);
    expect(status1.parseErrors).toHaveLength(1);
    expect(status1.parseErrors[0].file).toBe('rules/broken.json');
    expect(storage.getLoadedRules().gems).toEqual({
      version: 1,
      maxLevel: { '89': 11 },
    });

    const prices = await storage.workspace.getPrices();
    expect(prices.serverName).toBe('测试一区');
    expect(prices.gemLevel1Silver['黑宝石']).toBe(135000);

    // Edit broken.json into valid JSON AND add a new knowledge doc on disk
    const initialEvents = workspaceEvents.length;
    fs.writeFileSync(
      path.join(wsDir, 'rules', 'broken.json'),
      JSON.stringify({ fixed: true }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(wsDir, 'knowledge', '09-hotreload.md'),
      '# 热重载测试\n\n万象星盘锁千秋配速策略。\n',
      'utf8',
    );

    await waitForCondition(
      () =>
        workspaceEvents.length > initialEvents &&
        workspaceEvents[workspaceEvents.length - 1].parseErrors.length === 0 &&
        workspaceEvents[workspaceEvents.length - 1].knowledgeFiles.includes(
          'knowledge/09-hotreload.md',
        ),
    );

    expect(storage.getLoadedRules().broken).toEqual({ fixed: true });
    const hotHits = await storage.workspace.search({ query: '锁千秋' });
    expect(hotHits.some((h) => h.sourceRef === 'knowledge/09-hotreload.md')).toBe(
      true,
    );

    // Save edited prices via API & verify persistence on disk
    const savedPrices = await storage.workspace.savePrices({
      ...prices,
      gemLevel1Silver: { ...prices.gemLevel1Silver, 黑宝石: 140000 },
    });
    expect(savedPrices.gemLevel1Silver['黑宝石']).toBe(140000);
    const diskPriceJson = JSON.parse(
      fs.readFileSync(path.join(wsDir, 'prices', 'default-server.json'), 'utf8'),
    );
    expect(diskPriceJson.gemLevel1Silver['黑宝石']).toBe(140000);
  });

  it('manages memory proposals, approves them into active search + sync-workspace Markdown', async () => {
    const tmpDir = createTempDir();
    cleanupDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'mem.sqlite');
    const wsDir = path.join(tmpDir, 'sync-workspace');
    fs.mkdirSync(wsDir, { recursive: true });

    const { events } = createEventRecorder();
    const storage = await createStorageService({
      dbPath,
      defaultWorkspaceDir: wsDir,
      events,
      enableWatcher: false,
    });
    activeServices.push(storage);

    const squad = await storage.squad.create({
      name: '精锐69剑会队',
      bracket: 69,
      goal: 'pvp_arena',
    });

    const proposal = await storage.memory.create({
      scope: 'squad',
      scopeId: squad.id,
      category: 'speed_goal',
      content: '方寸速度初定1100',
      status: 'proposed',
    });
    expect(proposal.status).toBe('proposed');

    // Proposed memory must not appear in active search before approval
    const beforeHits = await storage.workspace.search({
      query: '方寸速度',
      sourceTypes: ['memory'],
    });
    expect(beforeHits).toHaveLength(0);

    // Approve with user edit
    const approved = await storage.memory.approveProposal(
      proposal.id,
      '方寸山速度目标1180，配速千速血宠1310防乱敏',
    );
    expect(approved.status).toBe('active');
    expect(approved.content).toContain('1180');

    const afterHits = await storage.workspace.search({
      query: '防乱敏',
      sourceTypes: ['memory'],
      squadId: squad.id,
    });
    expect(afterHits).toHaveLength(1);
    expect(afterHits[0].snippet).toContain('1310');

    // Auto-synced Markdown file must exist in sync-workspace/memory/
    const exported = await storage.memory.exportMarkdown('squad', squad.id);
    expect(fs.existsSync(exported.filePath)).toBe(true);
    expect(exported.content).toContain('精锐69剑会队');
    expect(exported.content).toContain('配速目标');
    expect(exported.content).toContain('1310防乱敏');
  });

  it('rejects path traversal, drive paths, null bytes, and Windows reserved names in saveKnowledge/readKnowledge/savePrices', async () => {
    const tmpDir = createTempDir();
    cleanupDirs.push(tmpDir);
    const dbPath = path.join(tmpDir, 'sec.sqlite');
    const wsDir = path.join(tmpDir, 'sync-workspace');
    fs.mkdirSync(path.join(wsDir, 'knowledge'), { recursive: true });
    fs.mkdirSync(path.join(wsDir, 'prices'), { recursive: true });

    const { events } = createEventRecorder();
    const storage = await createStorageService({
      dbPath,
      defaultWorkspaceDir: wsDir,
      events,
      enableWatcher: false,
    });
    activeServices.push(storage);

    const maliciousKnowledgePaths = [
      '../evil.md',
      '..\\evil.md',
      'knowledge\\..\\..\\evil.md',
      'knowledge/../../evil.md',
      'C:\\evil.md',
      'knowledge/C:/evil.md',
      'CON.md',
      'NUL.md',
      'foo\0bar.md',
      'not-markdown.txt',
    ];

    for (const badPath of maliciousKnowledgePaths) {
      await expect(
        storage.workspace.saveKnowledge(badPath, '# bad'),
      ).rejects.toThrow();
      await expect(storage.workspace.readKnowledge(badPath)).rejects.toThrow();
    }

    const basePrices = await storage.workspace.getPrices();
    const maliciousProfileIds = [
      '../../evil',
      '..\\..\\evil',
      'dir/evil',
      'dir\\evil',
      'C:\\evil',
      'CON',
      'NUL',
      'COM1',
      'LPT1',
      'bad\0id',
    ];

    for (const badId of maliciousProfileIds) {
      await expect(
        storage.workspace.savePrices({ ...basePrices, profileId: badId }),
      ).rejects.toThrow();
    }
  });
});
