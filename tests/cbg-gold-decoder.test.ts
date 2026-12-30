import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CBG_BOUND_TRADE_OFFSET_SEC,
  CBG_ITEM_ID_BAOSHICHUI,
  CBG_ITEM_ID_SHENDOUDOU,
  CbgBrowserManager,
  CbgDictionaryManager,
  classifyItemTradeState,
  decodeEquipDescToSnapshot,
  extractItemTradeBreakdown,
  OFFLINE_FALLBACK_DICT,
} from '../electron/services/cbg';
import {
  createCbgGoldService,
  createDefaultCbgGoldConfig,
} from '../electron/services/cbg-gold';
import type {
  ElectronCbgBrowserWindow,
  ElectronCbgCookie,
  ElectronCbgRuntime,
} from '../electron/services/cbg/types';

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhxy-cbg-gold-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('CBG Gold Offline Fallback Dictionary & Item IDs', () => {
  it('contains exact item IDs 34022 (神兜兜) and 35012 (宝石锤) plus server 213 (四区·胭脂雪)', () => {
    expect(OFFLINE_FALLBACK_DICT.infoitem[String(CBG_ITEM_ID_SHENDOUDOU)]).toMatchObject({
      cName: '神兜兜',
      useKind: 'normal',
    });
    expect(OFFLINE_FALLBACK_DICT.infoitem[String(CBG_ITEM_ID_BAOSHICHUI)]).toMatchObject({
      cName: '宝石锤',
      useKind: 'normal',
    });
    expect(OFFLINE_FALLBACK_DICT.servers['213']).toBe('四区·胭脂雪');
  });
});

describe('CBG Decoder chunk_79.js Bound / Temp-Locked / Tradable Rules', () => {
  const NOW_SEC = 1_760_000_000;

  it('classifies every NetEase chunk_79.js bound & temp-locked condition accurately', () => {
    // Freely tradable: no flags, iTrade=0 or in the past
    expect(classifyItemTradeState({}, NOW_SEC)).toEqual({
      state: 'tradable',
      unlockTs: null,
    });
    expect(classifyItemTradeState({ iTrade: 0, iAllowAuctionMask: 0 }, NOW_SEC)).toEqual({
      state: 'tradable',
      unlockTs: null,
    });
    expect(classifyItemTradeState({ iTrade: NOW_SEC - 10 }, NOW_SEC)).toEqual({
      state: 'tradable',
      unlockTs: null,
    });

    // Temp-locked: future iTrade within 720 days
    const unlockSoon = NOW_SEC + 86400 * 15;
    expect(classifyItemTradeState({ iTrade: unlockSoon }, NOW_SEC)).toEqual({
      state: 'temp_locked',
      unlockTs: unlockSoon,
    });

    // Boundary: exactly nowSec + 62_208_000 is still temp_locked; +1s crosses into permanent bound
    expect(
      classifyItemTradeState({ iTrade: NOW_SEC + CBG_BOUND_TRADE_OFFSET_SEC }, NOW_SEC),
    ).toEqual({
      state: 'temp_locked',
      unlockTs: NOW_SEC + CBG_BOUND_TRADE_OFFSET_SEC,
    });
    expect(
      classifyItemTradeState({ iTrade: NOW_SEC + CBG_BOUND_TRADE_OFFSET_SEC + 1 }, NOW_SEC),
    ).toEqual({
      state: 'bound',
      unlockTs: null,
    });

    // Explicit bound flags (numeric & boolean forms)
    expect(classifyItemTradeState({ iBind: 1 }, NOW_SEC).state).toBe('bound');
    expect(classifyItemTradeState({ iBind: true }, NOW_SEC).state).toBe('bound');
    expect(classifyItemTradeState({ iSystemBind: 1 }, NOW_SEC).state).toBe('bound');
    expect(classifyItemTradeState({ iSystemBind: true }, NOW_SEC).state).toBe('bound');
    expect(classifyItemTradeState({ iAllowAuctionMask: 1 }, NOW_SEC).state).toBe('bound');
    expect(classifyItemTradeState({ iCbgShowBound: 1 }, NOW_SEC).state).toBe('bound');
    expect(classifyItemTradeState({ iCbgShowBound: true }, NOW_SEC).state).toBe('bound');
    expect(classifyItemTradeState({ iBind: false, iSystemBind: false, iCbgShowBound: false }, NOW_SEC).state).toBe('tradable');
    expect(classifyItemTradeState({ iTrade: 2_100_000_000 }, NOW_SEC).state).toBe('bound');
    expect(classifyItemTradeState({ iTrade: 2_147_483_632 }, NOW_SEC).state).toBe('bound');

    // Bound takes priority over near-future iTrade
    expect(
      classifyItemTradeState({ iBind: 1, iTrade: unlockSoon }, NOW_SEC),
    ).toEqual({
      state: 'bound',
      unlockTs: null,
    });
  });

  it('decodes real fixtures/cbg-166-raw.json recognizing 2 tradable 宝石锤 (iType 35012)', () => {
    const raw166Path = path.resolve(process.cwd(), 'fixtures', 'cbg-166-raw.json');
    const raw166 = fs.readFileSync(raw166Path, 'utf8');

    const { snapshot } = decodeEquipDescToSnapshot(raw166, {
      dict: OFFLINE_FALLBACK_DICT,
      sourceType: 'cbg_direct',
      serverId: '166',
      ordersn: '202603140101716-166-JB6XOKEXEAQW',
      nowSec: NOW_SEC,
    });

    // Offline fallback now resolves 35012 -> "宝石锤"
    const hammerHighlight = snapshot.inventoryHighlights?.find((h) => h.name === '宝石锤');
    expect(hammerHighlight).toBeDefined();
    expect(hammerHighlight?.count).toBe(2);

    // Structured goldAssets breakdown
    expect(snapshot.goldAssets).toEqual({
      shendoudouTradable: 0,
      shendoudouTempLocked: 0,
      shendoudouBound: 0,
      shendoudouTimebag: 0,
      baoshichuiTradable: 2,
      baoshichuiTempLocked: 0,
      baoshichuiBound: 0,
      baoshichuiTimebag: 0,
      earliestUnlockTs: null,
    });

    // Breakdown tracks bound/tempLocked items across all bag+warehouse entries
    const hammerEntry = snapshot.itemTradeBreakdown?.find(
      (it) => it.iType === CBG_ITEM_ID_BAOSHICHUI,
    );
    expect(hammerEntry).toMatchObject({
      iType: 35012,
      name: '宝石锤',
      total: 2,
      tradable: 2,
      tempLocked: 0,
      bound: 0,
      timebag: 0,
    });
  });

  it('separates tradable, tempLocked, bound, timebag, and excludes recycle_item_list on synthetic items', () => {
    const unlockA = NOW_SEC + 86400 * 10;
    const unlockB = NOW_SEC + 86400 * 3; // earlier!

    const syntheticRaw = {
      basic: {
        cName: '道具号测试',
        iSchool: 11,
        iGrade: 89,
        iGold: 4_500_000,
        iSilver: 12_000_000,
        iXianYu: 200,
        iScore: 20000,
        iTotalScore: 30000,
      },
      item_equip: {
        equip_list: [],
        ware_equip_list: [],
        item_list: [
          // 80 tradable 神兜兜 in bag
          { iType: 34022, iAmount: 80, exinfo: { iTrade: 0, iAllowAuctionMask: 0 } },
          // 15 temp-locked 神兜兜 (unlocks in 10d)
          { iType: 34022, iAmount: 15, exinfo: { iTrade: unlockA } },
          // 20 permanently bound 神兜兜 via iSystemBind
          { iType: 34022, iAmount: 20, exinfo: { iSystemBind: 1 } },
          // 5 permanently bound 神兜兜 via iCbgShowBound
          { iType: 34022, iAmount: 5, exinfo: { iCbgShowBound: 1 } },
          // 10 permanently bound 神兜兜 via iAllowAuctionMask === 1
          { iType: 34022, iAmount: 10, exinfo: { iAllowAuctionMask: 1 } },
          // 30 tradable 宝石锤 in bag
          { iType: 35012, iAmount: 30, exinfo: {} },
        ],
        ware_item_list: [
          // 25 more tradable 神兜兜 in warehouse -> total tradable = 105
          { iType: 34022, iAmount: 25, exinfo: { iTrade: NOW_SEC - 60 } },
          // 70 tradable 宝石锤 in warehouse -> total tradable = 100
          { iType: 35012, iAmount: 70, exinfo: { iTrade: 0 } },
          // 8 temp-locked 宝石锤 (unlocks in 3d -> earliestUnlockTs!)
          { iType: 35012, iAmount: 8, exinfo: { iTrade: unlockB } },
          // 12 permanently bound 宝石锤 via far-future iTrade (2100000000)
          { iType: 35012, iAmount: 12, exinfo: { iTrade: 2_100_000_000 } },
          // 4 permanently bound 宝石锤 via iBind
          { iType: 35012, iAmount: 4, exinfo: { iBind: 1 } },
        ],
        timebag_item_list: [
          // Tracked separately, NEVER counted as tradable
          { iType: 34022, iAmount: 11, exinfo: {} },
          { iType: 35012, iAmount: 7, exinfo: {} },
        ],
        recycle_item_list: [
          // MUST be completely excluded from all counts
          { iType: 34022, iAmount: 99, exinfo: {} },
          { iType: 35012, iAmount: 99, exinfo: {} },
        ],
      },
      summon_child: { summon_list: [] },
      fabao: { fabao_list: [], sch_fabao_list: [] },
      skill: { sch_skill_list: [], org_skill_list: [], lineup_list: [] },
      jingmai: { jingmai: { cur_scheme_no: 1, jm_scheme_list: [] } },
      mount: { mount_list: [] },
      other: {},
    };

    const { snapshot } = decodeEquipDescToSnapshot(syntheticRaw, {
      dict: OFFLINE_FALLBACK_DICT,
      sourceType: 'cbg_direct',
      serverId: '213',
      ordersn: '202612290001-213-TEST0001',
      nowSec: NOW_SEC,
    });

    expect(snapshot.basic.serverName).toBe('四区·胭脂雪');
    expect(snapshot.goldAssets).toEqual({
      shendoudouTradable: 105,
      shendoudouTempLocked: 15,
      shendoudouBound: 35,
      shendoudouTimebag: 11,
      baoshichuiTradable: 100,
      baoshichuiTempLocked: 8,
      baoshichuiBound: 16,
      baoshichuiTimebag: 7,
      earliestUnlockTs: unlockB,
    });

    const direct = extractItemTradeBreakdown(
      syntheticRaw.item_equip,
      OFFLINE_FALLBACK_DICT,
      NOW_SEC,
    );
    const sdd = direct.itemTradeBreakdown.find((x) => x.iType === 34022)!;
    const bsc = direct.itemTradeBreakdown.find((x) => x.iType === 35012)!;
    expect(sdd).toMatchObject({
      name: '神兜兜',
      total: 155,
      tradable: 105,
      tempLocked: 15,
      bound: 35,
      timebag: 11,
      earliestUnlockTs: unlockA,
    });
    expect(bsc).toMatchObject({
      name: '宝石锤',
      total: 124,
      tradable: 100,
      tempLocked: 8,
      bound: 16,
      timebag: 7,
      earliestUnlockTs: unlockB,
    });

    // Verify exinfo.iAmount fallback when top-level item.iAmount is omitted (bag/ware & timebag)
    const fallbackAmountBreakdown = extractItemTradeBreakdown(
      {
        item_list: [{ iType: 34022, exinfo: { iAmount: 14, iTrade: 0 } }],
        ware_item_list: [{ iType: 35012, exinfo: { iAmount: 9, iBind: true } }],
        timebag_item_list: [{ iType: 34022, exinfo: { iAmount: 6 } }],
      },
      OFFLINE_FALLBACK_DICT,
      NOW_SEC,
    );
    expect(fallbackAmountBreakdown.goldAssets).toMatchObject({
      shendoudouTradable: 14,
      shendoudouTimebag: 6,
      baoshichuiTradable: 0,
      baoshichuiBound: 9,
    });
  });
});

describe('CbgBrowserManager session export & CbgGoldService integration', () => {
  it('exports persist:cbg cookies with 0600 permissions and redacts cbg_session_status.json', async () => {
    const tmpDir = makeTempDir();
    const sessionPath = path.join(tmpDir, 'cbg_session.json');
    const statusPath = path.join(tmpDir, 'cbg_session_status.json');

    const mockCookies: ElectronCbgCookie[] = [
      { name: 'urs_token', value: 'SECRET_TOKEN_XYZ', domain: '.163.com', path: '/', httpOnly: true, secure: true },
      { name: 'cbg_sid', value: 'SID_SPECIFIC', domain: 'my.cbg.163.com', path: '/' },
      { name: 'cbg_sid', value: 'SID_BROAD', domain: '.163.com', path: '/' },
      { name: 'unrelated', value: 'SHOULD_NOT_EXPORT', domain: '.example.com', path: '/' },
    ];

    class StubWindow implements ElectronCbgBrowserWindow {
      webContents = {
        debugger: {
          attach: vi.fn(),
          detach: vi.fn(),
          isAttached: () => false,
          sendCommand: vi.fn(async () => ({})),
          on: vi.fn(),
        },
        getURL: () => '',
        executeJavaScript: vi.fn(async () => null),
        on: vi.fn(),
      };
      isDestroyed = () => false;
      loadURL = vi.fn(async () => undefined);
      show = vi.fn();
      focus = vi.fn();
      close = vi.fn();
      on = vi.fn();
    }

    const mockRuntime: ElectronCbgRuntime = {
      BrowserWindow: StubWindow,
      session: {
        fromPartition: vi.fn(() => ({
          cookies: {
            get: vi.fn(async () => mockCookies),
          },
        })),
      },
    };

    const dictManager = new CbgDictionaryManager({
      cacheDir: tmpDir,
      disableCdn: true,
    });
    const manager = new CbgBrowserManager({
      dictManager,
      directDescFetcher: async () => ({ ok: false }),
      electronRuntime: mockRuntime,
    });

    const exportedStatus = await manager.exportSessionToFile(sessionPath, statusPath);
    expect(exportedStatus.cookie_count).toBe(3); // excludes .example.com
    expect(exportedStatus.status).toBe('unknown');

    // Verify 0o600 permissions on private session file (POSIX)
    if (process.platform !== 'win32') {
      const mode = fs.statSync(sessionPath).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    // Verify private session file matches #8 schema and prefers specific domain cookie
    const sessionFile = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));
    expect(sessionFile.version).toBe(1);
    expect(sessionFile.source).toBe('electron_persist_cbg');
    expect(sessionFile.cookie_header).toContain('urs_token=SECRET_TOKEN_XYZ');
    expect(sessionFile.cookie_header).toContain('cbg_sid=SID_SPECIFIC');
    expect(sessionFile.cookie_header).not.toContain('SHOULD_NOT_EXPORT');

    // Verify redacted status file contains ZERO raw cookie values
    const statusRaw = fs.readFileSync(statusPath, 'utf8');
    expect(statusRaw).not.toContain('SECRET_TOKEN_XYZ');
    expect(statusRaw).not.toContain('SID_SPECIFIC');

    // Probe detects CAPTCHA_AUTH immediately without retrying
    const captchaFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({ status: 3, status_code: 'CAPTCHA_AUTH', msg: '请输入验证码！' }),
        { status: 200, headers: { 'cbg-robot-block': '1' } },
      ),
    );
    const probed = await manager.probeSessionStatus({
      sessionFilePath: sessionPath,
      statusFilePath: statusPath,
      serverId: 213,
      liveProbe: true,
      fetchFn: captchaFetch as unknown as typeof fetch,
    });
    expect(probed.status).toBe('captcha_required');
    expect(probed.last_error_code).toBe('CAPTCHA_AUTH');
    expect(captchaFetch).toHaveBeenCalledTimes(1);

    // HTTP 401 and 403 map to expired (aligned with Python cbg_gold_client.py)
    for (const code of [401, 403]) {
      const deniedFetch = vi.fn(async () => new Response('Forbidden', { status: code }));
      const deniedStatus = await manager.probeSessionStatus({
        sessionFilePath: sessionPath,
        statusFilePath: statusPath,
        serverId: 213,
        liveProbe: true,
        fetchFn: deniedFetch as unknown as typeof fetch,
      });
      expect(deniedStatus.status).toBe('expired');
      expect(deniedStatus.last_error_code).toBe(`HTTP_${code}`);
    }

    // Preserves "valid" status & checked_at when Python updated cbg_session_status.json
    // without rewriting cbg_session.json and cookies remain unchanged
    const pyCheckedAt = '2026-12-29T12:34:56.000Z';
    fs.writeFileSync(
      sessionPath,
      JSON.stringify({ ...sessionFile, status: 'unknown', verified_at: null }, null, 2),
      { encoding: 'utf8', mode: 0o600 },
    );
    fs.writeFileSync(
      statusPath,
      JSON.stringify(
        {
          status: 'valid',
          checked_at: pyCheckedAt,
          session_updated_at: sessionFile.updated_at,
          cookie_count: 3,
          last_error_code: '',
          last_error_msg: '',
        },
        null,
        2,
      ),
      'utf8',
    );
    const reExported = await manager.exportSessionToFile(sessionPath, statusPath);
    expect(reExported.status).toBe('valid');
    expect(reExported.checked_at).toBe(pyCheckedAt);
    const persistedSessionAfter = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));
    expect(persistedSessionAfter.status).toBe('valid');
    expect(persistedSessionAfter.verified_at).toBe(pyCheckedAt);
  });

  it('creates default cbg_gold_config.json (server 213, 37000/27000) and triggers reevaluate on price edit', async () => {
    const tmpDir = makeTempDir();
    const stateDir = path.join(tmpDir, 'state');
    fs.mkdirSync(stateDir, { recursive: true });

    // Seed an existing latest snapshot so saveConfig triggers reevaluate
    const seedLatest = {
      schema_version: 1,
      generated_at: '2026-12-29T12:00:00Z',
      sync_source: 'manual',
      dashboard_url: '',
      server: { server_id: 213, area_name: '四区', server_name: '胭脂雪' },
      benchmark_prices: createDefaultCbgGoldConfig().benchmark_prices,
      filters: { min_gold_wan: 300, max_gold_wan: 1000, min_shendoudou: 99, min_baoshichui: 99 },
      alert_thresholds: { item_ratio_threshold: 1200, gold_ratio_threshold: 1400 },
      scan: { status: 'ok', qualified_count: 1 },
      listings: [],
    };
    fs.writeFileSync(
      path.join(stateDir, 'cbg_gold_latest.json'),
      JSON.stringify(seedLatest),
      'utf8',
    );

    const invokedArgs: string[][] = [];
    const mockRunner = vi.fn(async (req) => {
      invokedArgs.push(req.args);
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          ...seedLatest,
          scan: { ...seedLatest.scan, qualified_count: 2 },
        }),
        stderr: '',
      };
    });

    const dictManager = new CbgDictionaryManager({
      cacheDir: tmpDir,
      disableCdn: true,
    });

    const svc = createCbgGoldService({
      baseDir: tmpDir,
      stateDir,
      platform: 'darwin',
      runCommand: mockRunner,
      dictManager,
    });

    const cfg = await svc.cbgGold.getConfig();
    expect(cfg.server).toEqual({ server_id: 213, area_name: '四区', server_name: '胭脂雪' });
    expect(cfg.benchmark_prices.shendoudou.gold).toBe(37000);
    expect(cfg.benchmark_prices.baoshichui.gold).toBe(27000);
    expect(cfg.benchmark_prices.tax_rate).toBe(0.09);

    const servers = await svc.cbgGold.listServers();
    expect(servers.some((s) => s.serverId === 213 && s.serverName === '胭脂雪')).toBe(true);

    const saved = await svc.cbgGold.saveConfig({
      benchmark_prices: {
        shendoudou: { gold: 38500, source: 'manual' },
      },
    });
    expect(saved.config.benchmark_prices.shendoudou.gold).toBe(38500);
    expect(saved.reevaluated).toBe(true);
    expect(saved.snapshot.scan.qualified_count).toBe(2);
    expect(invokedArgs[0]).toContain('cbg-gold');
    expect(invokedArgs[0]).toContain('reevaluate');

    await svc.dispose();
  });
});
