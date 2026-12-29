import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  computeSellableMatches,
  createStallMonitorService,
  decodeImageDataUrl,
  extractJsonFromStdout,
  type StallMonitorCommandRequest,
  type StallMonitorCommandResult,
  type StallMonitorServiceContract,
} from '../electron/services/stall-monitor';
import { IPC_CHANNELS, IPC_EVENTS } from '../src/shared/ipc';
import type { StallMonitorEvent, StallVacancyHit } from '../src/shared/types';

function makeFullRawConfigFixture(): Record<string, unknown> {
  return {
    window: {
      bundle_id: 'com.netease.my',
      owner_fallback: '梦幻西游',
      activate_wait_ms: 450,
      restore_previous_app: true,
    },
    scan: {
      interval_seconds: 1800,
      enabled_categories: ['低级兽诀', '低级内丹', '法宝'],
      include_items: [],
      exclude_items: ['法宝碎片'],
      notify_on_empty: false,
      exception_alert_cooldown_minutes: 120,
      jitter_ms: 120,
      click_hold_ms: 70,
      drag_steps: 18,
      drag_duration_ms: 320,
      drag_hold_end_ms: 120,
      load_initial_wait_ms: 700,
      load_poll_interval_ms: 250,
      load_timeout_ms: 3200,
      transient_wait_timeout_ms: 22000,
      reopen_picker_wait_ms: 400,
      scroll_settle_ms: 450,
      slot_std_rgb_threshold: 20.5,
      slot_std_luma_threshold: 16.25,
      benfu_blue_delta_threshold: 15.5,
      buy_tab_blue_delta_threshold: 14.8,
    },
    notifications: {
      timeout_seconds: 15,
      title_prefix: '梦幻摆摊空位提醒',
      macos: {
        enabled: true,
        sound: 'Glass',
      },
      bark: {
        enabled: false,
        server_url: 'https://api.day.app',
        device_key: '',
        device_keys: [],
        push_url: '',
        sound: 'bell',
        group: '梦幻摆摊',
        level: 'active',
      },
      pushplus: {
        enabled: true,
        token: 'PP_SECRET_TOKEN_123',
        template: 'txt',
        topic: 'team-alpha',
        channel: 'wechat',
      },
      serverchan: {
        enabled: false,
        sendkey: 'SCT_SECRET_KEY_456',
        url: 'https://sctapi.ftqq.com/SCT.send',
      },
      wxpusher: {
        enabled: true,
        app_token: 'AT_SECRET_WXPUSHER',
        uids: ['UID_ALPHA', 'UID_BETA'],
      },
      wecom_webhook: {
        enabled: true,
        webhook_url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=WECOM_KEY',
        msgtype: 'markdown',
      },
      custom_webhook: {
        enabled: true,
        url: 'https://hooks.example.internal/mhxy',
        headers: {
          Authorization: 'Bearer CUSTOM_TOKEN_999',
          'X-Team': 'squad-89',
        },
      },
    },
  };
}

function makeSampleScanOutcomeJson(overrides?: Record<string, unknown>): Record<string, unknown> {
  return {
    status: 'ok',
    started_at: '2026-12-28T20:17:35',
    finished_at: '2026-12-28T20:22:08',
    duration_seconds: 42.5,
    total_scanned: 96,
    vacant_count: 2,
    new_vacant_count: 1,
    continued_vacant_count: 1,
    skipped_items: [],
    error_code: '',
    error_message: '',
    screen_state: 'stall_ready',
    vacancies: [
      {
        category: '低级兽诀',
        item_name: '迟钝',
        is_vacant: true,
        occupied_slots: 4,
        empty_slots: 4,
        pagination_text: '1/1',
        prices: [4365, 5100, 5800, 6060],
        min_price: 4365,
        max_price: 6060,
      },
      {
        category: '法宝',
        item_name: '清心咒·精华',
        is_vacant: true,
        occupied_slots: 6,
        empty_slots: 2,
        pagination_text: '1/1',
        prices: [12000, 13500],
        min_price: 12000,
        max_price: 13500,
      },
    ],
    notifications: [
      {
        channel: 'bark[0]',
        ok: true,
        status_code: 200,
        detail: 'delivered',
      },
      {
        channel: 'macos',
        ok: true,
        status_code: null,
        detail: 'osascript ok',
      },
    ],
    ...overrides,
  };
}

describe('StallMonitorService (Electron Main Integration)', () => {
  const cleanupDirs: string[] = [];
  const activeServices: StallMonitorServiceContract[] = [];

  function createTempEnv(): {
    baseDir: string;
    configPath: string;
    stateDir: string;
    latestPath: string;
  } {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mhxy-stall-monitor-'));
    cleanupDirs.push(baseDir);
    const stateDir = path.join(baseDir, 'state');
    fs.mkdirSync(stateDir, { recursive: true });
    return {
      baseDir,
      configPath: path.join(baseDir, 'config.json'),
      stateDir,
      latestPath: path.join(stateDir, 'latest.json'),
    };
  }

  function trackService(svc: StallMonitorServiceContract): StallMonitorServiceContract {
    activeServices.push(svc);
    return svc;
  }

  afterEach(async () => {
    vi.useRealTimers();
    while (activeServices.length > 0) {
      const svc = activeServices.pop()!;
      await svc.dispose();
    }
    while (cleanupDirs.length > 0) {
      const dir = cleanupDirs.pop()!;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  // --------------------------------------------------------------------------
  // 1. Config Load/Save Roundtrip & Lossless Preservation
  // --------------------------------------------------------------------------
  describe('Config load/save roundtrip', () => {
    it('preserves unrelated notification channels, window settings, and low-level scan thresholds when saving UI updates', async () => {
      const env = createTempEnv();
      const initialRaw = makeFullRawConfigFixture();
      fs.writeFileSync(env.configPath, JSON.stringify(initialRaw, null, 2), 'utf8');

      const events: StallMonitorEvent[] = [];
      const svc = trackService(
        createStallMonitorService({
          baseDir: env.baseDir,
          configPath: env.configPath,
          stateDir: env.stateDir,
          platform: 'darwin',
          events: { emitStallMonitorEvent: (e) => events.push(e) },
        }),
      );

      const loaded = await svc.stallMonitor.getConfig();
      expect(loaded.configPath).toBe(env.configPath);
      expect(loaded.intervalMinutes).toBe(30);
      expect(loaded.enabledCategories).toEqual(['低级兽诀', '低级内丹', '法宝']);
      expect(loaded.excludeItems).toEqual(['法宝碎片']);
      expect(loaded.notifyOnlyWhenInventoryMatches).toBe(false);
      expect(loaded.macosNotifyEnabled).toBe(true);
      expect(loaded.bark.enabled).toBe(false);
      expect(loaded.bark.deviceKeys).toEqual([]);

      // Save Bark (including multi-friend deviceKeys) + polling + category + macOS settings
      const saved = await svc.stallMonitor.saveConfig({
        intervalMinutes: 45,
        enabledCategories: ['低级兽诀', '法宝'],
        includeItems: ['迟钝', '偷袭', '迟钝'],
        excludeItems: ['法宝碎片', '法术抵抗'],
        notifyOnEmpty: true,
        notifyOnlyWhenInventoryMatches: true,
        restorePreviousApp: false,
        exceptionAlertCooldownMinutes: 60,
        titlePrefix: '五开摆摊雷达',
        macosNotifyEnabled: false,
        macosSound: 'Ping',
        bark: {
          enabled: true,
          serverUrl: 'https://bark.myhost.example',
          deviceKey: 'PRIMARY_KEY_AAA',
          deviceKeys: ['FRIEND_KEY_BBB', 'FRIEND_KEY_CCC', 'FRIEND_KEY_BBB', '  '],
          pushUrl: 'https://bark.myhost.example/push',
          sound: 'alarm',
          group: '梦幻五开群',
          level: 'timeSensitive',
        },
      });

      expect(saved.intervalMinutes).toBe(45);
      expect(saved.enabledCategories).toEqual(['低级兽诀', '法宝']);
      expect(saved.includeItems).toEqual(['迟钝', '偷袭']);
      expect(saved.excludeItems).toEqual(['法宝碎片', '法术抵抗']);
      expect(saved.notifyOnEmpty).toBe(true);
      expect(saved.notifyOnlyWhenInventoryMatches).toBe(true);
      expect(saved.restorePreviousApp).toBe(false);
      expect(saved.exceptionAlertCooldownMinutes).toBe(60);
      expect(saved.titlePrefix).toBe('五开摆摊雷达');
      expect(saved.macosNotifyEnabled).toBe(false);
      expect(saved.macosSound).toBe('Ping');
      expect(saved.bark).toEqual({
        enabled: true,
        serverUrl: 'https://bark.myhost.example',
        deviceKey: 'PRIMARY_KEY_AAA',
        deviceKeys: ['FRIEND_KEY_BBB', 'FRIEND_KEY_CCC'],
        pushUrl: 'https://bark.myhost.example/push',
        sound: 'alarm',
        group: '梦幻五开群',
        level: 'timeSensitive',
        url: '',
        attachDashboardUrl: true,
      });

      // Inspect raw JSON written on disk to prove lossless preservation & snake_case mapping
      const diskRaw = JSON.parse(fs.readFileSync(env.configPath, 'utf8')) as Record<
        string,
        Record<string, unknown>
      >;

      // Updated fields
      expect(diskRaw.scan.interval_seconds).toBe(2700);
      expect(diskRaw.scan.enabled_categories).toEqual(['低级兽诀', '法宝']);
      expect(diskRaw.scan.include_items).toEqual(['迟钝', '偷袭']);
      expect(diskRaw.scan.exclude_items).toEqual(['法宝碎片', '法术抵抗']);
      expect(diskRaw.scan.notify_on_empty).toBe(true);
      expect(diskRaw.scan.notify_only_when_inventory_matches).toBe(true);
      expect(diskRaw.scan.exception_alert_cooldown_minutes).toBe(60);
      expect(diskRaw.window.restore_previous_app).toBe(false);

      const diskNotifs = diskRaw.notifications as Record<string, Record<string, unknown>>;
      expect(diskNotifs.title_prefix).toBe('五开摆摊雷达');
      expect(diskNotifs.macos).toEqual({ enabled: false, sound: 'Ping' });
      expect(diskNotifs.bark).toEqual({
        enabled: true,
        server_url: 'https://bark.myhost.example',
        device_key: 'PRIMARY_KEY_AAA',
        device_keys: ['FRIEND_KEY_BBB', 'FRIEND_KEY_CCC'],
        push_url: 'https://bark.myhost.example/push',
        sound: 'alarm',
        group: '梦幻五开群',
        level: 'timeSensitive',
      });

      // Preserved unrelated notification channels (100% intact!)
      expect(diskNotifs.timeout_seconds).toBe(15);
      expect(diskNotifs.wecom_webhook).toEqual({
        enabled: true,
        webhook_url: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=WECOM_KEY',
        msgtype: 'markdown',
      });
      expect(diskNotifs.pushplus).toEqual({
        enabled: true,
        token: 'PP_SECRET_TOKEN_123',
        template: 'txt',
        topic: 'team-alpha',
        channel: 'wechat',
      });
      expect(diskNotifs.serverchan).toEqual({
        enabled: false,
        sendkey: 'SCT_SECRET_KEY_456',
        url: 'https://sctapi.ftqq.com/SCT.send',
      });
      expect(diskNotifs.wxpusher).toEqual({
        enabled: true,
        app_token: 'AT_SECRET_WXPUSHER',
        uids: ['UID_ALPHA', 'UID_BETA'],
      });
      expect(diskNotifs.custom_webhook).toEqual({
        enabled: true,
        url: 'https://hooks.example.internal/mhxy',
        headers: {
          Authorization: 'Bearer CUSTOM_TOKEN_999',
          'X-Team': 'squad-89',
        },
      });

      // Preserved low-level scan thresholds & window identity
      expect(diskRaw.window.bundle_id).toBe('com.netease.my');
      expect(diskRaw.window.owner_fallback).toBe('梦幻西游');
      expect(diskRaw.window.activate_wait_ms).toBe(450);
      expect(diskRaw.scan.jitter_ms).toBe(120);
      expect(diskRaw.scan.click_hold_ms).toBe(70);
      expect(diskRaw.scan.drag_steps).toBe(18);
      expect(diskRaw.scan.slot_std_rgb_threshold).toBe(20.5);
      expect(diskRaw.scan.slot_std_luma_threshold).toBe(16.25);
      expect(diskRaw.scan.benfu_blue_delta_threshold).toBe(15.5);
      expect(diskRaw.scan.buy_tab_blue_delta_threshold).toBe(14.8);

      // No leftover atomic temp files
      const leftoverTmp = fs
        .readdirSync(env.baseDir)
        .filter((name) => name.endsWith('.tmp'));
      expect(leftoverTmp).toEqual([]);

      // Verify status event emitted & fresh instance reloads identical DTO
      expect(events.some((e) => e.type === 'status' && e.status.intervalMinutes === 45)).toBe(
        true,
      );

      const reopened = trackService(
        createStallMonitorService({
          baseDir: env.baseDir,
          configPath: env.configPath,
          stateDir: env.stateDir,
          platform: 'darwin',
        }),
      );
      const reloaded = await reopened.stallMonitor.getConfig();
      expect(reloaded).toEqual(saved);
    });

    it('bootstraps from config.example.json when config.json is absent and clamps intervalMinutes to 1..1440', async () => {
      const env = createTempEnv();
      const examplePath = path.join(env.baseDir, 'config.example.json');
      const repoExample = fs.readFileSync(
        path.resolve(process.cwd(), 'tools/stall-monitor/config.example.json'),
        'utf8',
      );
      fs.writeFileSync(examplePath, repoExample, 'utf8');

      const svc = trackService(
        createStallMonitorService({
          baseDir: env.baseDir,
          configPath: env.configPath,
          stateDir: env.stateDir,
          platform: 'darwin',
        }),
      );

      // Placeholders should be sanitized cleanly before config.json even exists
      const initial = await svc.stallMonitor.getConfig();
      expect(fs.existsSync(env.configPath)).toBe(false);
      expect(initial.bark.deviceKey).toBe('');
      expect(initial.intervalMinutes).toBe(30);

      // Saving clamps extremes (0 -> 1, 9999 -> 1440) and creates config.json atomically
      const low = await svc.stallMonitor.saveConfig({ intervalMinutes: 0 });
      expect(low.intervalMinutes).toBe(1);
      expect(fs.existsSync(env.configPath)).toBe(true);

      const high = await svc.stallMonitor.saveConfig({ intervalMinutes: 5000 });
      expect(high.intervalMinutes).toBe(1440);
      const diskRaw = JSON.parse(fs.readFileSync(env.configPath, 'utf8')) as {
        scan: { interval_seconds: number; slot_std_rgb_threshold: number };
      };
      expect(diskRaw.scan.interval_seconds).toBe(1440 * 60);
      expect(diskRaw.scan.slot_std_rgb_threshold).toBe(20.0);
    });
  });

  // --------------------------------------------------------------------------
  // 2. Scheduler Lifecycle, Rescheduling, Concurrency Guard & Cleanup
  // --------------------------------------------------------------------------
  describe('Scheduler lifecycle and concurrency control', () => {
    it('supports startPolling, periodic ticks, live intervalMinutes reschedule, stopPolling, and dispose cleanup', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-28T10:00:00.000Z'));

      const env = createTempEnv();
      fs.writeFileSync(
        env.configPath,
        JSON.stringify(makeFullRawConfigFixture(), null, 2),
        'utf8',
      );

      const recordedCalls: StallMonitorCommandRequest[] = [];
      const events: StallMonitorEvent[] = [];

      const svc = trackService(
        createStallMonitorService({
          baseDir: env.baseDir,
          configPath: env.configPath,
          stateDir: env.stateDir,
          platform: 'darwin',
          now: () => new Date(),
          events: { emitStallMonitorEvent: (e) => events.push(e) },
          runCommand: async (req) => {
            recordedCalls.push(req);
            return {
              exitCode: 0,
              stdout: JSON.stringify(
                makeSampleScanOutcomeJson({
                  finished_at: new Date().toISOString(),
                }),
              ),
              stderr: '',
            };
          },
        }),
      );

      // Start polling with 10-minute interval, without immediate scan
      const started = await svc.stallMonitor.startPolling({
        intervalMinutes: 10,
        runImmediately: false,
      });
      expect(started.pollingActive).toBe(true);
      expect(started.scanning).toBe(false);
      expect(started.intervalMinutes).toBe(10);
      expect(started.startedAt).toBe('2026-12-28T10:00:00.000Z');
      expect(started.nextRunAt).toBe('2026-12-28T10:10:00.000Z');
      expect(recordedCalls).toHaveLength(0);

      // Advance 3 minutes, then live-reschedule intervalMinutes -> 2 minutes via saveConfig!
      await vi.advanceTimersByTimeAsync(3 * 60_000);
      expect(recordedCalls).toHaveLength(0);

      await svc.stallMonitor.saveConfig({ intervalMinutes: 2 });
      const rescheduledStatus = await svc.stallMonitor.getStatus();
      expect(rescheduledStatus.pollingActive).toBe(true);
      expect(rescheduledStatus.intervalMinutes).toBe(2);
      // Rescheduled from 10:03 + 2min = 10:05
      expect(rescheduledStatus.nextRunAt).toBe('2026-12-28T10:05:00.000Z');

      // Advance 2 minutes -> should fire scheduled scan at 10:05 (NOT wait until old 10:10!)
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(recordedCalls).toHaveLength(1);
      expect(recordedCalls[0].args).toContain('scan-once');

      const afterFirstTick = await svc.stallMonitor.getStatus();
      expect(afterFirstTick.pollingActive).toBe(true);
      expect(afterFirstTick.scanning).toBe(false);
      expect(afterFirstTick.lastRunAt).toBe('2026-12-28T10:05:00.000Z');
      expect(afterFirstTick.nextRunAt).toBe('2026-12-28T10:07:00.000Z');

      // Advance another 2 minutes -> second periodic scan fires at 10:07
      await vi.advanceTimersByTimeAsync(2 * 60_000);
      expect(recordedCalls).toHaveLength(2);

      // Stop polling -> clears timer, no further runs even after advancing an hour
      const stopped = await svc.stallMonitor.stopPolling();
      expect(stopped.pollingActive).toBe(false);
      expect(stopped.startedAt).toBeNull();
      expect(stopped.nextRunAt).toBeNull();

      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(recordedCalls).toHaveLength(2);

      // Re-start polling and verify dispose() cleans up all pending timers completely
      await svc.stallMonitor.startPolling({
        intervalMinutes: 1,
        runImmediately: false,
      });
      await svc.dispose();

      await vi.advanceTimersByTimeAsync(10 * 60_000);
      expect(recordedCalls).toHaveLength(2);
      expect(events.some((e) => e.type === 'scan-finished')).toBe(true);
    });

    it('prevents overlapping concurrent scans and aborts cleanly via stopScan / stopPolling / dispose', async () => {
      const env = createTempEnv();
      fs.writeFileSync(
        env.configPath,
        JSON.stringify(makeFullRawConfigFixture(), null, 2),
        'utf8',
      );

      let abortObserved = false;
      let releaseFirstScan!: (res: StallMonitorCommandResult) => void;
      let runCount = 0;

      const svc = trackService(
        createStallMonitorService({
          baseDir: env.baseDir,
          configPath: env.configPath,
          stateDir: env.stateDir,
          platform: 'darwin',
          runCommand: (req) => {
            runCount += 1;
            return new Promise<StallMonitorCommandResult>((resolve) => {
              releaseFirstScan = resolve;
              req.signal?.addEventListener(
                'abort',
                () => {
                  abortObserved = true;
                  resolve({
                    exitCode: null,
                    signal: 'SIGTERM',
                    stdout: '',
                    stderr: 'interrupted by SIGTERM',
                    aborted: true,
                  });
                },
                { once: true },
              );
            });
          },
        }),
      );

      // Start first scan (in-flight)
      const firstPromise = svc.stallMonitor.scanNow();
      expect((await svc.stallMonitor.getStatus()).scanning).toBe(true);

      // Second concurrent scanNow must reject cleanly without spawning a 2nd process
      await expect(svc.stallMonitor.scanNow()).rejects.toThrow(/正在进行中/);
      expect(runCount).toBe(1);

      // Trigger stopScan -> aborts via AbortSignal
      const statusAfterStop = await svc.stallMonitor.stopScan();
      const firstResult = await firstPromise;

      expect(abortObserved).toBe(true);
      expect(statusAfterStop.scanning).toBe(false);
      expect(firstResult.status).toBe('error');
      expect(firstResult.errorCode).toBe('aborted');
      expect(firstResult.errorMessage).toContain('手动终止');

      // Start polling with runImmediately: true, then immediately stopPolling -> aborts in-flight scan
      abortObserved = false;
      const pollingStatus = await svc.stallMonitor.startPolling({
        intervalMinutes: 15,
        runImmediately: true,
      });
      expect(pollingStatus.pollingActive).toBe(true);
      expect(pollingStatus.scanning).toBe(true);
      expect(runCount).toBe(2);

      const afterStopPolling = await svc.stallMonitor.stopPolling();
      expect(abortObserved).toBe(true);
      expect(afterStopPolling.pollingActive).toBe(false);
      expect(afterStopPolling.scanning).toBe(false);
      expect(afterStopPolling.nextRunAt).toBeNull();

      // Suppress unused local lint if releaseFirstScan wasn't needed
      expect(typeof releaseFirstScan).toBe('function');
    });
  });

  // --------------------------------------------------------------------------
  // 3. scanNow / testNotify / doctor / Log Streaming / latest.json / Error Handling
  // --------------------------------------------------------------------------
  describe('Subprocess execution, live log streaming, latest.json & structured errors', () => {
    it('streams live stderr logs, parses stdout JSON + latest.json status_tag, and emits scan-finished', async () => {
      const env = createTempEnv();
      fs.writeFileSync(
        env.configPath,
        JSON.stringify(makeFullRawConfigFixture(), null, 2),
        'utf8',
      );

      const events: StallMonitorEvent[] = [];
      let capturedReq: StallMonitorCommandRequest | null = null;

      const svc = trackService(
        createStallMonitorService({
          baseDir: env.baseDir,
          configPath: env.configPath,
          stateDir: env.stateDir,
          platform: 'darwin',
          pythonBin: '/usr/local/bin/python3-mock',
          events: { emitStallMonitorEvent: (e) => events.push(e) },
          runCommand: async (req) => {
            capturedReq = req;
            req.onStderrLine?.('20:17:36 [INFO] 开始扫描 低级兽诀...');
            req.onStderrLine?.('20:17:40 [INFO] [低级兽诀] 迟钝 vacant=True (4/8)');
            req.onStderrLine?.('20:17:42 [WARNING] 轻微识别波动，自动重试');
            req.onStderrLine?.('20:17:45 [ERROR] 单项 OCR 警告样本');

            // Simulate Python scanner writing state/latest.json with [新增]/[持续] tags
            const outcome = makeSampleScanOutcomeJson({
              state_file: env.latestPath,
            });
            const latestWithTags = {
              ...outcome,
              vacancies: (outcome.vacancies as Array<Record<string, unknown>>).map(
                (v, idx) => ({
                  ...v,
                  status_tag: idx === 0 ? '[新增]' : '[持续]',
                }),
              ),
            };
            fs.writeFileSync(
              env.latestPath,
              JSON.stringify(latestWithTags, null, 2),
              'utf8',
            );

            return {
              exitCode: 0,
              stdout: JSON.stringify(outcome),
              stderr: '',
            };
          },
        }),
      );

      const result = await svc.stallMonitor.scanNow({
        noNotify: true,
        maxItemsPerCategory: 5,
      });

      // Verify exact CLI invocation & environment
      expect(capturedReq).not.toBeNull();
      expect(capturedReq!.pythonBin).toBe('/usr/local/bin/python3-mock');
      expect(capturedReq!.cwd).toBe(env.baseDir);
      expect(capturedReq!.args).toEqual([
        'scan-once',
        '--config',
        env.configPath,
        '--json',
        '--no-notify',
        '--max-items',
        '5',
      ]);
      expect(capturedReq!.env.PYTHONPATH).toContain(path.join(env.baseDir, 'src'));
      expect(capturedReq!.env.PYTHONUNBUFFERED).toBe('1');
      expect(capturedReq!.env.PYTHONIOENCODING).toBe('utf-8');

      // Verify parsed StallMonitorLatestResult & status_tag -> isNew enrichment
      expect(result.status).toBe('ok');
      expect(result.scannedAt).toBe('2026-12-28T20:22:08');
      expect(result.durationSeconds).toBe(42.5);
      expect(result.totalScanned).toBe(96);
      expect(result.vacantCount).toBe(2);
      expect(result.newCount).toBe(1);
      expect(result.errorCode).toBeNull();
      expect(result.vacancies).toHaveLength(2);
      expect(result.vacancies[0]).toMatchObject({
        category: '低级兽诀',
        itemName: '迟钝',
        isVacant: true,
        occupiedSlots: 4,
        emptySlots: 4,
        paginationText: '1/1',
        minPrice: 4365,
        maxPrice: 6060,
        prices: [4365, 5100, 5800, 6060],
        isNew: true,
      });
      expect(result.vacancies[1]).toMatchObject({
        category: '法宝',
        itemName: '清心咒·精华',
        isNew: false,
      });
      expect(result.notificationResults).toHaveLength(2);
      expect(result.notificationResults[0]).toEqual({
        channel: 'bark[0]',
        ok: true,
        statusCode: 200,
        detail: 'delivered',
      });

      // Verify live stderr log events emitted with level classification + stored in recentLogs
      const logEvents = events.filter(
        (e): e is Extract<StallMonitorEvent, { type: 'log' }> => e.type === 'log',
      );
      expect(
        logEvents.some(
          (e) => e.entry.level === 'success' && e.entry.message.includes('vacant=True'),
        ),
      ).toBe(true);
      expect(
        logEvents.some(
          (e) => e.entry.level === 'warn' && e.entry.message.includes('[WARNING]'),
        ),
      ).toBe(true);
      expect(
        logEvents.some(
          (e) => e.entry.level === 'error' && e.entry.message.includes('[ERROR]'),
        ),
      ).toBe(true);

      const status = await svc.stallMonitor.getStatus();
      expect(status.recentLogs.length).toBeGreaterThanOrEqual(4);
      expect(status.lastError).toBeNull();

      // Verify scan-finished event
      const finishedEvt = events.find(
        (e): e is Extract<StallMonitorEvent, { type: 'scan-finished' }> =>
          e.type === 'scan-finished',
      );
      expect(finishedEvt).toBeDefined();
      expect(finishedEvt!.result.vacantCount).toBe(2);
      expect(finishedEvt!.status.scanning).toBe(false);

      // Verify clearLogs() empties recentLogs
      const cleared = await svc.stallMonitor.clearLogs();
      expect(cleared.recentLogs).toEqual([]);

      // Verify fresh service instance reads state/latest.json cleanly via getLatest()
      const coldService = trackService(
        createStallMonitorService({
          baseDir: env.baseDir,
          configPath: env.configPath,
          stateDir: env.stateDir,
          platform: 'darwin',
        }),
      );
      const fromDisk = await coldService.stallMonitor.getLatest();
      expect(fromDisk.status).toBe('ok');
      expect(fromDisk.vacantCount).toBe(2);
      expect(fromDisk.vacancies[0].isNew).toBe(true);
      expect(fromDisk.vacancies[1].isNew).toBe(false);
    });

    it('surfaces structured JSON errorCode cleanly on non-zero exit (e.g. missing_permissions)', async () => {
      const env = createTempEnv();
      const events: StallMonitorEvent[] = [];

      const svc = trackService(
        createStallMonitorService({
          baseDir: env.baseDir,
          configPath: env.configPath,
          stateDir: env.stateDir,
          platform: 'darwin',
          events: { emitStallMonitorEvent: (e) => events.push(e) },
          runCommand: async (req) => {
            req.onStderrLine?.('20:20:01 [ERROR] Missing ScreenRecording/Accessibility permissions');
            return {
              exitCode: 1,
              stdout: JSON.stringify({
                status: 'error',
                started_at: '2026-12-28T20:20:00',
                finished_at: '2026-12-28T20:20:01',
                duration_seconds: 0.4,
                total_scanned: 0,
                vacant_count: 0,
                new_vacant_count: 0,
                vacancies: [],
                notifications: [],
                error_code: 'missing_permissions',
                error_message: '未授予 macOS 屏幕录制或辅助功能权限',
              }),
              stderr: '[ERROR:missing_permissions] 未授予 macOS 屏幕录制或辅助功能权限',
            };
          },
        }),
      );

      const res = await svc.stallMonitor.scanNow();
      expect(res.status).toBe('error');
      expect(res.errorCode).toBe('missing_permissions');
      expect(res.errorMessage).toBe('未授予 macOS 屏幕录制或辅助功能权限');

      const status = await svc.stallMonitor.getStatus();
      expect(status.scanning).toBe(false);
      expect(status.lastError).toBe('未授予 macOS 屏幕录制或辅助功能权限');

      const finished = events.find(
        (e): e is Extract<StallMonitorEvent, { type: 'scan-finished' }> =>
          e.type === 'scan-finished',
      );
      expect(finished?.result.errorCode).toBe('missing_permissions');
    });

    it('parses doctor and testNotify JSON outputs cleanly (including partial failures and privacy links)', async () => {
      const env = createTempEnv();
      fs.writeFileSync(
        env.configPath,
        JSON.stringify(makeFullRawConfigFixture(), null, 2),
        'utf8',
      );

      const openedUrls: string[] = [];
      const seenArgs: string[][] = [];

      const svc = trackService(
        createStallMonitorService({
          baseDir: env.baseDir,
          configPath: env.configPath,
          stateDir: env.stateDir,
          platform: 'darwin',
          openExternal: async (url) => {
            openedUrls.push(url);
          },
          runCommand: async (req) => {
            seenArgs.push(req.args);
            if (req.args[0] === 'doctor') {
              return {
                exitCode: 0,
                stdout: JSON.stringify({
                  version: '0.1.0',
                  python: '3.14.2',
                  platform: 'macOS-15.4-arm64',
                  config_path: env.configPath,
                  enabled_channels: ['macos', 'bark'],
                  permissions: {
                    screen_recording: true,
                    accessibility: true,
                    screen_locked: false,
                  },
                  window: {
                    found: true,
                    pid: 43210,
                    window_id: 987,
                    is_onscreen: true,
                    bounds: { x: 100, y: 120, w: 1136, h: 640 },
                  },
                  screen: {
                    state: 'stall_ready',
                    is_benfu: true,
                    pagination: '1/1',
                  },
                }),
                stderr: '',
              };
            }
            if (req.args[0] === 'test-notify') {
              return {
                exitCode: 1, // non-zero when one channel fails, still valid JSON array!
                stdout: JSON.stringify([
                  {
                    channel: 'bark[0]',
                    ok: true,
                    status_code: 200,
                    detail: 'success',
                  },
                  {
                    channel: 'bark[1]',
                    ok: false,
                    status_code: 400,
                    error: 'invalid device key',
                  },
                ]),
                stderr: '',
              };
            }
            throw new Error(`Unexpected command: ${req.args.join(' ')}`);
          },
        }),
      );

      const doc = await svc.stallMonitor.doctor();
      expect(doc).toEqual({
        supported: true,
        platform: 'darwin',
        ok: true,
        pythonVersion: '3.14.2',
        configPath: env.configPath,
        enabledChannels: ['macos', 'bark'],
        permissions: {
          screenRecording: true,
          accessibility: true,
          screenLocked: false,
        },
        window: {
          found: true,
          pid: 43210,
          windowId: 987,
          onscreen: true,
          width: 1136,
          height: 640,
        },
        screen: {
          state: 'stall_ready',
          isBenfu: true,
          pagination: '1/1',
        },
      });

      const deliveries = await svc.stallMonitor.testNotify(['bark']);
      expect(seenArgs[1]).toEqual([
        'test-notify',
        '--config',
        env.configPath,
        '--json',
        '--channel',
        'bark',
      ]);
      expect(deliveries).toEqual([
        { channel: 'bark[0]', ok: true, statusCode: 200, detail: 'success' },
        {
          channel: 'bark[1]',
          ok: false,
          statusCode: 400,
          error: 'invalid device key',
        },
      ]);

      await svc.stallMonitor.openPrivacySettings('screen_recording');
      await svc.stallMonitor.openPrivacySettings('accessibility');
      expect(openedUrls).toEqual([
        'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
        'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
      ]);
    });

    it('extracts JSON cleanly even when stray prefix/suffix lines appear around stdout', () => {
      expect(extractJsonFromStdout('warning: xyz\n{"ok":true,"n":3}\ndone')).toEqual({
        ok: true,
        n: 3,
      });
      expect(extractJsonFromStdout('prefix\n[{"channel":"macos","ok":true}]\n')).toEqual([
        { channel: 'macos', ok: true },
      ]);
      expect(extractJsonFromStdout('   ')).toBeNull();
    });
  });

  // --------------------------------------------------------------------------
  // 4. Non-macOS Platform Fallback (win32)
  // --------------------------------------------------------------------------
  describe('Non-macOS platform fallback (win32)', () => {
    it('initializes cleanly on win32, reports supported: false, never spawns Python, and still allows config editing', async () => {
      const env = createTempEnv();
      const mockRunner = vi.fn<
        (req: StallMonitorCommandRequest) => Promise<StallMonitorCommandResult>
      >();

      const svc = trackService(
        createStallMonitorService({
          baseDir: env.baseDir,
          configPath: env.configPath,
          stateDir: env.stateDir,
          platform: 'win32',
          runCommand: mockRunner,
        }),
      );

      const status = await svc.stallMonitor.getStatus();
      expect(status.supported).toBe(false);
      expect(status.platform).toBe('win32');
      expect(status.pollingActive).toBe(false);
      expect(status.scanning).toBe(false);

      const latest = await svc.stallMonitor.getLatest();
      expect(latest.status).toBe('never_run');

      const doc = await svc.stallMonitor.doctor();
      expect(doc.supported).toBe(false);
      expect(doc.platform).toBe('win32');
      expect(doc.ok).toBe(false);
      expect(doc.error).toContain('macOS');

      await expect(svc.stallMonitor.scanNow()).rejects.toThrow(/macOS/);
      await expect(svc.stallMonitor.startPolling()).rejects.toThrow(/macOS/);
      await expect(svc.stallMonitor.testNotify()).rejects.toThrow(/macOS/);
      await expect(
        svc.stallMonitor.openPrivacySettings('screen_recording'),
      ).rejects.toThrow(/macOS/);

      // Config read/save still works cleanly on Windows so users can pre-edit config.json
      const saved = await svc.stallMonitor.saveConfig({
        intervalMinutes: 20,
        bark: { enabled: true, deviceKey: 'WIN_PRECONFIG_KEY' },
      });
      expect(saved.intervalMinutes).toBe(20);
      expect(saved.bark.deviceKey).toBe('WIN_PRECONFIG_KEY');

      // Subprocess runner was NEVER invoked!
      expect(mockRunner).not.toHaveBeenCalled();

      // Inventory CRUD & catalog still work cleanly on Windows without Python
      const catalog = await svc.stallMonitor.getCatalog();
      expect(catalog.totalItems).toBe(102);

      const inv = await svc.stallMonitor.applyInventoryItems({
        slot: 1,
        mode: 'merge',
        items: [{ category: '低级兽诀', itemName: '必杀', quantity: 2 }],
      });
      expect(inv.accounts[1].items['低级兽诀']['必杀']).toBe(2);

      // macOS-only vision parse & template learning return graceful { ok: false } on win32
      const tinyPngDataUrl =
        'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
      const parseRes = await svc.stallMonitor.parseInventoryScreenshot({
        imageDataUrl: tinyPngDataUrl,
      });
      expect(parseRes.ok).toBe(false);
      expect(parseRes.error).toContain('macOS');

      const learnRes = await svc.stallMonitor.learnInventoryTemplate({
        category: '低级内丹',
        itemName: '迅敏',
        imageDataUrl: tinyPngDataUrl,
      });
      expect(learnRes.ok).toBe(false);
      expect(learnRes.error).toContain('macOS');

      expect(mockRunner).not.toHaveBeenCalled();
    });
  });

  // --------------------------------------------------------------------------
  // 5. 5-Account Inventory CRUD, Canonical Catalog & state/inventory.json Schema
  // --------------------------------------------------------------------------
  describe('5-account inventory CRUD and canonical catalog', () => {
    it('returns canonical 102-item catalog grouped by 低级兽诀 (45), 低级内丹 (23), 法宝 (34)', async () => {
      const env = createTempEnv();
      const svc = trackService(
        createStallMonitorService({
          baseDir: env.baseDir,
          configPath: env.configPath,
          stateDir: env.stateDir,
          platform: 'darwin',
        }),
      );

      const catalog = await svc.stallMonitor.getCatalog();
      expect(catalog.totalItems).toBe(102);
      expect(catalog.categories).toHaveLength(3);

      const [shoujue, neidan, fabao] = catalog.categories;
      expect(shoujue.key).toBe('低级兽诀');
      expect(shoujue.isStackable).toBe(false);
      expect(shoujue.items).toHaveLength(45);
      expect(shoujue.items).toContain('必杀');
      expect(shoujue.items).toContain('迟钝');

      expect(neidan.key).toBe('低级内丹');
      expect(neidan.isStackable).toBe(false);
      expect(neidan.items).toHaveLength(23);
      expect(neidan.items).toContain('迅敏');
      expect(neidan.items).toContain('了然');

      expect(fabao.key).toBe('法宝');
      expect(fabao.displayName).toBe('法宝精华');
      expect(fabao.isStackable).toBe(true);
      expect(fabao.items).toHaveLength(34);
      expect(fabao.items).toContain('清心咒·精华');
      expect(fabao.items).not.toContain('法宝碎片');

      // Mutating returned array must not corrupt future calls
      shoujue.items.push('伪造测试项');
      const catalogAgain = await svc.stallMonitor.getCatalog();
      expect(catalogAgain.categories[0].items).toHaveLength(45);
    });

    it('supports slots 1..5 merge, replace_category, replace_slot, adjust (+/- and 0 auto-prune), clear, and atomic snake_case persistence', async () => {
      const env = createTempEnv();
      const events: StallMonitorEvent[] = [];
      let tick = 0;

      const svc = trackService(
        createStallMonitorService({
          baseDir: env.baseDir,
          configPath: env.configPath,
          stateDir: env.stateDir,
          platform: 'darwin',
          now: () => new Date(Date.parse('2026-12-29T01:00:00.000Z') + ++tick * 1000),
          events: { emitStallMonitorEvent: (e) => events.push(e) },
        }),
      );

      // Initial empty state has all 5 squad accounts with canonical metadata
      const initial = await svc.stallMonitor.getInventory();
      expect(initial.version).toBe(1);
      expect(initial.updatedAt).toBeNull();
      expect(initial.totalItems).toBe(0);
      expect(initial.accounts[1]).toMatchObject({
        slot: 1,
        speedLabel: '一速',
        roleLabel: '封系',
        sect: '女儿村',
        shortSect: '女儿村',
        characterName: '长孙静',
        shortLabel: '1速女儿',
      });
      expect(initial.accounts[2].characterName).toBe('喵千岁');
      expect(initial.accounts[3].characterName).toBe('神天兵');
      expect(initial.accounts[4].characterName).toBe('龙太子');
      expect(initial.accounts[5].characterName).toBe('巨魔王');

      // 1) merge mode accumulates duplicates & normalizes 法宝 base name
      const afterMerge = await svc.stallMonitor.applyInventoryItems({
        slot: 1,
        mode: 'merge',
        items: [
          { category: '低级兽诀', itemName: '必杀', quantity: 2 },
          { category: '低级兽诀', itemName: '必杀', quantity: 1 },
          { category: '低级内丹', itemName: '迅敏', quantity: 2 },
          { category: '法宝', itemName: '清心咒', quantity: 5 },
        ],
      });
      expect(afterMerge.accounts[1].items['低级兽诀']['必杀']).toBe(3);
      expect(afterMerge.accounts[1].items['低级内丹']['迅敏']).toBe(2);
      expect(afterMerge.accounts[1].items['法宝']['清心咒·精华']).toBe(5);
      expect(afterMerge.accounts[1].totalCount).toBe(10);
      expect(afterMerge.accounts[1].distinctItemCount).toBe(3);
      expect(afterMerge.totalItems).toBe(10);

      // 2) replace_category replaces ONLY 低级兽诀, preserving 低级内丹 & 法宝
      const afterReplaceCat = await svc.stallMonitor.applyInventoryItems({
        slot: 1,
        mode: 'replace_category',
        category: '低级兽诀',
        items: [{ category: '低级兽诀', itemName: '迟钝', quantity: 4 }],
      });
      expect(afterReplaceCat.accounts[1].items['低级兽诀']).toEqual({ 迟钝: 4 });
      expect(afterReplaceCat.accounts[1].items['低级内丹']).toEqual({ 迅敏: 2 });
      expect(afterReplaceCat.accounts[1].items['法宝']).toEqual({ '清心咒·精华': 5 });

      // Add items on slot 4 before testing replace_slot on slot 1
      await svc.stallMonitor.applyInventoryItems({
        slot: 4,
        mode: 'merge',
        items: [{ category: '低级兽诀', itemName: '偷袭', quantity: 2 }],
      });

      // 3) replace_slot wipes all 3 categories of slot 1 without touching slot 4
      const afterReplaceSlot = await svc.stallMonitor.applyInventoryItems({
        slot: 1,
        mode: 'replace_slot',
        items: [{ category: '低级内丹', itemName: '愤恨', quantity: 3 }],
      });
      expect(afterReplaceSlot.accounts[1].items['低级兽诀']).toEqual({});
      expect(afterReplaceSlot.accounts[1].items['低级内丹']).toEqual({ 愤恨: 3 });
      expect(afterReplaceSlot.accounts[1].items['法宝']).toEqual({});
      expect(afterReplaceSlot.accounts[4].items['低级兽诀']).toEqual({ 偷袭: 2 });

      // 4) adjustInventoryItem: delta +2, exact quantity, then delta down to 0 (auto-prune!)
      const inc = await svc.stallMonitor.adjustInventoryItem({
        slot: 1,
        category: '低级内丹',
        itemName: '愤恨',
        delta: 2,
      });
      expect(inc.accounts[1].items['低级内丹']['愤恨']).toBe(5);

      const exact = await svc.stallMonitor.adjustInventoryItem({
        slot: 1,
        category: '低级内丹',
        itemName: '愤恨',
        quantity: 2,
      });
      expect(exact.accounts[1].items['低级内丹']['愤恨']).toBe(2);

      const pruned = await svc.stallMonitor.adjustInventoryItem({
        slot: 1,
        category: '低级内丹',
        itemName: '愤恨',
        delta: -3,
      });
      expect(pruned.accounts[1].items['低级内丹']).toEqual({});
      expect('愤恨' in pruned.accounts[1].items['低级内丹']).toBe(false);

      // 5) clearInventory: single category vs whole slot
      await svc.stallMonitor.applyInventoryItems({
        slot: 4,
        mode: 'merge',
        items: [{ category: '法宝', itemName: '风袋·精华', quantity: 8 }],
      });
      const clearedCat = await svc.stallMonitor.clearInventory({
        slot: 4,
        category: '低级兽诀',
      });
      expect(clearedCat.accounts[4].items['低级兽诀']).toEqual({});
      expect(clearedCat.accounts[4].items['法宝']).toEqual({ '风袋·精华': 8 });

      // Verify exact Python-compatible snake_case schema on disk!
      const invPath = path.join(env.stateDir, 'inventory.json');
      const rawOnDisk = JSON.parse(fs.readFileSync(invPath, 'utf8')) as {
        version: number;
        updated_at: string;
        accounts: Record<
          string,
          {
            slot: number;
            speed_label: string;
            role_label: string;
            sect: string;
            short_sect: string;
            character_name: string;
            short_label: string;
            display_name: string;
            updated_at: string | null;
            items: Record<string, Record<string, number>>;
          }
        >;
      };
      expect(rawOnDisk.version).toBe(1);
      expect(typeof rawOnDisk.updated_at).toBe('string');
      expect(rawOnDisk.accounts['4']).toMatchObject({
        slot: 4,
        speed_label: '四速',
        role_label: '物理',
        sect: '花果山',
        short_sect: '花果山',
        character_name: '龙太子',
        short_label: '4速花果',
        items: {
          低级兽诀: {},
          低级内丹: {},
          法宝: { '风袋·精华': 8 },
        },
      });

      // Cold service reloads identical state from disk
      const coldSvc = trackService(
        createStallMonitorService({
          baseDir: env.baseDir,
          configPath: env.configPath,
          stateDir: env.stateDir,
          platform: 'darwin',
        }),
      );
      const reloaded = await coldSvc.stallMonitor.getInventory();
      expect(reloaded.accounts[4].items['法宝']).toEqual({ '风袋·精华': 8 });
      expect(reloaded.totalItems).toBe(8);

      // Clear entire slot 4
      const clearedAll = await svc.stallMonitor.clearInventory({ slot: 4 });
      expect(clearedAll.totalItems).toBe(0);

      // Invalid slot rejects cleanly
      await expect(
        svc.stallMonitor.clearInventory({ slot: 9 as unknown as 1 }),
      ).rejects.toThrow(/1~5/);

      // inventory_changed events emitted on mutations
      const invEvents = events.filter((e) => e.type === 'inventory_changed');
      expect(invEvents.length).toBeGreaterThanOrEqual(7);
    });
  });

  // --------------------------------------------------------------------------
  // 6. Live Cross-Matching (computeSellableMatches + Instant Post-Scan Updates)
  // --------------------------------------------------------------------------
  describe('Live vacancy-vs-inventory cross-matching (sellableMatches)', () => {
    it('computes multi-account holders, normalizes 法宝 vs 法宝精华 aliases, and ignores empty stock', async () => {
      const env = createTempEnv();
      const svc = trackService(
        createStallMonitorService({
          baseDir: env.baseDir,
          configPath: env.configPath,
          stateDir: env.stateDir,
          platform: 'darwin',
        }),
      );

      await svc.stallMonitor.applyInventoryItems({
        slot: 1,
        mode: 'merge',
        items: [
          { category: '低级兽诀', itemName: '迟钝', quantity: 2 },
          { category: '法宝', itemName: '清心咒·精华', quantity: 4 },
        ],
      });
      await svc.stallMonitor.applyInventoryItems({
        slot: 4,
        mode: 'merge',
        items: [{ category: '低级兽诀', itemName: '迟钝', quantity: 3 }],
      });
      await svc.stallMonitor.applyInventoryItems({
        slot: 5,
        mode: 'merge',
        items: [{ category: '低级内丹', itemName: '迅敏', quantity: 1 }],
      });

      const inventory = await svc.stallMonitor.getInventory();
      const vacancies: StallVacancyHit[] = [
        {
          category: '低级兽决', // alias with 决
          itemName: '迟钝',
          isVacant: true,
          occupiedSlots: 4,
          emptySlots: 4,
          paginationText: '1/1',
          minPrice: 4365,
          maxPrice: 6060,
          prices: [4365, 6060],
          isNew: true,
        },
        {
          category: '法宝精华', // alias for 法宝
          itemName: '清心咒•精华', // alternate dot
          isVacant: true,
          occupiedSlots: 6,
          emptySlots: 2,
          paginationText: '1/1',
          minPrice: 12000,
          maxPrice: 13500,
          prices: [12000, 13500],
          isNew: false,
        },
        {
          category: '低级兽诀',
          itemName: '必杀', // nobody owns it -> excluded!
          isVacant: true,
          occupiedSlots: 5,
          emptySlots: 3,
          paginationText: '1/1',
          minPrice: 8000,
          maxPrice: 9000,
          prices: [8000, 9000],
        },
        {
          category: '低级内丹',
          itemName: '迅敏',
          isVacant: false, // not vacant -> excluded!
          occupiedSlots: 8,
          emptySlots: 0,
          paginationText: '1/2',
          minPrice: 3000,
          maxPrice: 4000,
          prices: [3000, 4000],
        },
      ];

      const matches = computeSellableMatches(vacancies, inventory);
      expect(matches).toHaveLength(2);

      expect(matches[0]).toEqual({
        category: '低级兽诀',
        categoryDisplayName: '低级兽诀',
        itemName: '迟钝',
        isNew: true,
        occupiedSlots: 4,
        emptySlots: 4,
        paginationText: '1/1',
        minPrice: 4365,
        maxPrice: 6060,
        totalOwned: 5,
        holders: [
          {
            slot: 1,
            speedLabel: '一速',
            roleLabel: '封系',
            sect: '女儿村',
            shortSect: '女儿村',
            characterName: '长孙静',
            shortLabel: '1速女儿',
            quantity: 2,
          },
          {
            slot: 4,
            speedLabel: '四速',
            roleLabel: '物理',
            sect: '花果山',
            shortSect: '花果山',
            characterName: '龙太子',
            shortLabel: '4速花果',
            quantity: 3,
          },
        ],
      });

      expect(matches[1]).toMatchObject({
        category: '法宝',
        categoryDisplayName: '法宝精华',
        itemName: '清心咒·精华',
        isNew: false,
        totalOwned: 4,
        holders: [
          expect.objectContaining({ slot: 1, shortLabel: '1速女儿', quantity: 4 }),
        ],
      });
    });

    it('dynamically updates getLatest().sellableMatches and emits inventory_changed when inventory mutates AFTER a scan', async () => {
      const env = createTempEnv();
      fs.writeFileSync(
        env.latestPath,
        JSON.stringify(makeSampleScanOutcomeJson(), null, 2),
        'utf8',
      );

      const events: StallMonitorEvent[] = [];
      const svc = trackService(
        createStallMonitorService({
          baseDir: env.baseDir,
          configPath: env.configPath,
          stateDir: env.stateDir,
          platform: 'darwin',
          events: { emitStallMonitorEvent: (e) => events.push(e) },
        }),
      );

      // Before any inventory is uploaded, sellableMatches is empty
      const before = await svc.stallMonitor.getLatest();
      expect(before.vacancies).toHaveLength(2);
      expect(before.sellableMatches).toEqual([]);

      // User uploads inventory AFTER the scan (without triggering a new scan!)
      await svc.stallMonitor.applyInventoryItems({
        slot: 2,
        mode: 'merge',
        items: [
          { category: '低级兽诀', itemName: '迟钝', quantity: 2 },
          { category: '法宝', itemName: '清心咒·精华', quantity: 6 },
        ],
      });

      // inventory_changed event immediately carries the computed sellableMatches
      const invEvent = events.find(
        (e): e is Extract<StallMonitorEvent, { type: 'inventory_changed' }> =>
          e.type === 'inventory_changed',
      );
      expect(invEvent).toBeDefined();
      expect(invEvent!.sellableMatches).toHaveLength(2);
      expect(invEvent!.sellableMatches[0].itemName).toBe('迟钝');
      expect(invEvent!.sellableMatches[1].itemName).toBe('清心咒·精华');

      // getLatest() immediately reflects the new sellableMatches
      const afterAdd = await svc.stallMonitor.getLatest();
      expect(afterAdd.sellableMatches).toHaveLength(2);
      expect(afterAdd.sellableMatches[0].holders[0]).toMatchObject({
        slot: 2,
        shortLabel: '2速地府',
        quantity: 2,
      });

      // Decrementing 迟钝 to 0 removes it from live sellableMatches immediately
      await svc.stallMonitor.adjustInventoryItem({
        slot: 2,
        category: '低级兽诀',
        itemName: '迟钝',
        quantity: 0,
      });
      const afterRemove = await svc.stallMonitor.getLatest();
      expect(afterRemove.sellableMatches).toHaveLength(1);
      expect(afterRemove.sellableMatches[0].itemName).toBe('清心咒·精华');
    });
  });

  // --------------------------------------------------------------------------
  // 7. Vision Screenshot Parse & Custom Template Learning Bridge + Temp Cleanup
  // --------------------------------------------------------------------------
  describe('parseInventoryScreenshot and learnInventoryTemplate subprocess bridge', () => {
    const SAMPLE_PNG_DATA_URL =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

    it('invokes Python CLI with temp image file, maps snake_case response, and ALWAYS cleans up temp files on success and error', async () => {
      const env = createTempEnv();
      const isolatedTmpDir = path.join(env.baseDir, 'isolated-tmp');
      fs.mkdirSync(isolatedTmpDir, { recursive: true });
      fs.writeFileSync(
        env.configPath,
        JSON.stringify(makeFullRawConfigFixture(), null, 2),
        'utf8',
      );

      let seenParseArgs: string[] = [];
      let fileExistedDuringParse = false;
      let capturedByteLen = 0;

      const svc = trackService(
        createStallMonitorService({
          baseDir: env.baseDir,
          configPath: env.configPath,
          stateDir: env.stateDir,
          tmpDir: isolatedTmpDir,
          platform: 'darwin',
          runCommand: async (req) => {
            if (req.args[0] === 'inventory' && req.args[1] === 'parse') {
              seenParseArgs = req.args;
              const imgIdx = req.args.indexOf('--image');
              const imgPath = req.args[imgIdx + 1];
              fileExistedDuringParse = fs.existsSync(imgPath);
              if (fileExistedDuringParse) {
                capturedByteLen = fs.statSync(imgPath).size;
              }
              return {
                exitCode: 0,
                stdout: JSON.stringify({
                  ok: true,
                  image_path: imgPath,
                  image_width: 1707,
                  image_height: 1067,
                  layout_mode: 'full_window',
                  detected_category: '低级内丹',
                  warehouse_tab_text: '内·丹',
                  pagination_text: '6/19',
                  include_bag: true,
                  elapsed_ms: 380,
                  cells: [
                    {
                      grid: 'warehouse',
                      row: 0,
                      col: 0,
                      slot_index: 0,
                      occupied: true,
                      category: '低级内丹',
                      item_name: '迅敏',
                      quantity: 1,
                      confidence: 0.96,
                      status: 'matched',
                      needs_review: false,
                      raw_ocr_text: '',
                      raw_quantity_text: '',
                      ignore_reason: '',
                      candidates: [
                        { item_name: '迅敏', category: '低级内丹', confidence: 0.96 },
                        { item_name: '矫健', category: '低级内丹', confidence: 0.62 },
                      ],
                      crop_data_url: SAMPLE_PNG_DATA_URL,
                    },
                    {
                      grid: 'warehouse',
                      row: 4,
                      col: 0,
                      slot_index: 20,
                      occupied: true,
                      category: null,
                      item_name: null,
                      quantity: 10,
                      confidence: 0.12,
                      status: 'ignored_non_target',
                      needs_review: false,
                      raw_quantity_text: '10',
                      ignore_reason: '非低级内丹物品（检测到堆叠数量）',
                      candidates: [],
                      crop_data_url: SAMPLE_PNG_DATA_URL,
                    },
                  ],
                  summary: [
                    {
                      category: '低级内丹',
                      item_name: '迅敏',
                      quantity: 1,
                      slot_count: 1,
                      min_confidence: 0.96,
                      avg_confidence: 0.96,
                    },
                  ],
                  stats: {
                    total_cells_scanned: 25,
                    occupied_cells: 2,
                    matched_cells: 1,
                    low_confidence_cells: 0,
                    unrecognized_cells: 0,
                    ignored_cells: 1,
                  },
                  warnings: ['检测到 1 格非目标物品已忽略'],
                }),
                stderr: '',
              };
            }
            if (req.args[0] === 'inventory' && req.args[1] === 'learn-template') {
              const imgIdx = req.args.indexOf('--image');
              const imgPath = req.args[imgIdx + 1];
              expect(fs.existsSync(imgPath)).toBe(true);
              expect(req.args).toEqual([
                'inventory',
                'learn-template',
                '--config',
                env.configPath,
                '--category',
                '低级内丹',
                '--item',
                '迅敏',
                '--image',
                imgPath,
                '--json',
              ]);
              return {
                exitCode: 0,
                stdout: JSON.stringify({
                  ok: true,
                  category: '低级内丹',
                  item_name: '迅敏',
                  saved_path: '/tmp/custom_templates/低级内丹/迅敏_001.png',
                  template_count: 3,
                }),
                stderr: '',
              };
            }
            throw new Error(`Unexpected args: ${req.args.join(' ')}`);
          },
        }),
      );

      // Test parseInventoryScreenshot
      const parsed = await svc.stallMonitor.parseInventoryScreenshot({
        imageDataUrl: SAMPLE_PNG_DATA_URL,
        categoryHint: '低级内丹',
        includeBag: true,
      });

      expect(fileExistedDuringParse).toBe(true);
      expect(capturedByteLen).toBeGreaterThan(0);
      expect(seenParseArgs.slice(0, 4)).toEqual([
        'inventory',
        'parse',
        '--config',
        env.configPath,
      ]);
      expect(seenParseArgs).toContain('--category');
      expect(seenParseArgs).toContain('低级内丹');
      expect(seenParseArgs).toContain('--include-bag');
      expect(seenParseArgs).toContain('--json');

      expect(parsed.ok).toBe(true);
      expect(parsed.layoutMode).toBe('full_window');
      expect(parsed.detectedCategory).toBe('低级内丹');
      expect(parsed.warehouseTabText).toBe('内·丹');
      expect(parsed.paginationText).toBe('6/19');
      expect(parsed.includeBag).toBe(true);
      expect(parsed.cells).toHaveLength(2);
      expect(parsed.cells[0]).toMatchObject({
        grid: 'warehouse',
        row: 0,
        col: 0,
        category: '低级内丹',
        itemName: '迅敏',
        confidence: 0.96,
        status: 'matched',
        cropDataUrl: SAMPLE_PNG_DATA_URL,
      });
      expect(parsed.cells[0].candidates).toHaveLength(2);
      expect(parsed.cells[1].status).toBe('ignored_non_target');
      expect(parsed.summary).toEqual([
        {
          category: '低级内丹',
          itemName: '迅敏',
          quantity: 1,
          slotCount: 1,
          minConfidence: 0.96,
          avgConfidence: 0.96,
        },
      ]);
      expect(parsed.stats.matchedCells).toBe(1);
      expect(parsed.warnings).toEqual(['检测到 1 格非目标物品已忽略']);

      // Verify temp file was cleaned up!
      expect(fs.readdirSync(isolatedTmpDir)).toEqual([]);

      // Test learnInventoryTemplate
      const learned = await svc.stallMonitor.learnInventoryTemplate({
        category: '低级内丹',
        itemName: '迅敏',
        imageDataUrl: SAMPLE_PNG_DATA_URL,
      });
      expect(learned).toEqual({
        ok: true,
        category: '低级内丹',
        itemName: '迅敏',
        savedPath: '/tmp/custom_templates/低级内丹/迅敏_001.png',
        templateCount: 3,
      });
      expect(fs.readdirSync(isolatedTmpDir)).toEqual([]);

      // Verify cleanup even when subprocess throws an error!
      const failingSvc = trackService(
        createStallMonitorService({
          baseDir: env.baseDir,
          configPath: env.configPath,
          stateDir: env.stateDir,
          tmpDir: isolatedTmpDir,
          platform: 'darwin',
          runCommand: async (req) => {
            const imgPath = req.args[req.args.indexOf('--image') + 1];
            expect(fs.existsSync(imgPath)).toBe(true);
            throw new Error('simulated spawn crash');
          },
        }),
      );

      const failedParse = await failingSvc.stallMonitor.parseInventoryScreenshot({
        imageDataUrl: SAMPLE_PNG_DATA_URL,
      });
      expect(failedParse.ok).toBe(false);
      expect(failedParse.error).toContain('simulated spawn crash');
      expect(fs.readdirSync(isolatedTmpDir)).toEqual([]);

      const failedLearn = await failingSvc.stallMonitor.learnInventoryTemplate({
        category: '低级内丹',
        itemName: '迅敏',
        imageDataUrl: SAMPLE_PNG_DATA_URL,
      });
      expect(failedLearn.ok).toBe(false);
      expect(failedLearn.error).toContain('simulated spawn crash');
      expect(fs.readdirSync(isolatedTmpDir)).toEqual([]);

      // decodeImageDataUrl handles invalid inputs cleanly
      expect(decodeImageDataUrl('')).toBeNull();
      expect(decodeImageDataUrl('data:text/plain;base64,SGVsbG8=')).toBeNull();
      expect(decodeImageDataUrl(SAMPLE_PNG_DATA_URL)?.ext).toBe('.png');
    });
  });

  // --------------------------------------------------------------------------
  // 8. GitHub Bridge Sync Config, Manual Trigger & Debounced Inventory Sync
  // --------------------------------------------------------------------------
  describe('GitHub bridge sync integration', () => {
    it('round-trips githubSync & bark dashboard URL config losslessly and runs syncGitHub + debounced inventory auto-sync', async () => {
      const env = createTempEnv();
      const recordedCalls: StallMonitorCommandRequest[] = [];
      const emittedEvents: StallMonitorEvent[] = [];

      const svc = trackService(
        createStallMonitorService({
          baseDir: env.baseDir,
          configPath: env.configPath,
          stateDir: env.stateDir,
          platform: 'darwin',
          githubSyncDebounceMs: 25,
          events: {
            emitStallMonitorEvent: (ev) => emittedEvents.push(ev),
          },
          runCommand: async (req): Promise<StallMonitorCommandResult> => {
            recordedCalls.push(req);
            const srcIdx = req.args.indexOf('--source');
            const source = srcIdx >= 0 ? req.args[srcIdx + 1] : 'manual';
            return {
              exitCode: 0,
              stdout: JSON.stringify({
                ok: true,
                synced_at: '2026-12-29T09:10:00+08:00',
                source,
                remote_url: 'git@github.com:artxom/MHXY.git',
                branch: 'live-data',
                snapshot_path: 'snapshot.json',
                dashboard_url: 'https://artxom.github.io/MHXY/',
                commit_sha: 'abc1234',
                payload_bytes: 24576,
              }),
              stderr: '',
            };
          },
        }),
      );

      // Save githubSync + bark attachDashboardUrl config
      const saved = await svc.stallMonitor.saveConfig({
        bark: {
          attachDashboardUrl: true,
          url: '',
        },
        githubSync: {
          enabled: true,
          remoteUrl: 'git@github.com:artxom/MHXY.git',
          branch: 'live-data',
          dashboardUrl: 'https://artxom.github.io/MHXY/',
          autoSyncAfterScan: true,
          autoSyncOnInventoryChange: true,
          keepHistory: false,
        },
      });
      expect(saved.githubSync?.enabled).toBe(true);
      expect(saved.githubSync?.remoteUrl).toBe('git@github.com:artxom/MHXY.git');
      expect(saved.githubSync?.branch).toBe('live-data');
      expect(saved.bark.attachDashboardUrl).toBe(true);

      // Manual sync calls python `sync-github --source manual --json`
      const syncStatus = await svc.stallMonitor.syncGitHub({ source: 'manual' });
      expect(syncStatus.lastOk).toBe(true);
      expect(syncStatus.commitSha).toBe('abc1234');
      expect(syncStatus.payloadBytes).toBe(24576);
      expect(recordedCalls.length).toBe(1);
      expect(recordedCalls[0].args).toContain('sync-github');
      expect(recordedCalls[0].args).toContain('manual');

      // Rapid inventory adjustments debounce into ONE inventory_update sync
      await svc.stallMonitor.adjustInventoryItem({
        slot: 2,
        category: '法宝',
        itemName: '飞剑·精华',
        delta: 1,
      });
      await svc.stallMonitor.adjustInventoryItem({
        slot: 2,
        category: '法宝',
        itemName: '飞剑·精华',
        delta: 1,
      });

      await new Promise((r) => setTimeout(r, 80));
      expect(recordedCalls.length).toBe(2);
      expect(recordedCalls[1].args).toContain('inventory_update');
      expect(
        emittedEvents.some(
          (e) => e.type === 'github_sync_status' && e.githubSync.lastOk === true,
        ),
      ).toBe(true);
    });
  });

  // --------------------------------------------------------------------------
  // 9. Frozen IPC Channel Coverage
  // --------------------------------------------------------------------------
  describe('Frozen StallMonitor IPC contract', () => {
    it('exports all 20 invoke channels (12 monitor + 7 inventory + 1 github sync) and the STALL_MONITOR_EVENT push channel', () => {
      const requiredChannels = [
        IPC_CHANNELS.STALL_MONITOR_GET_STATUS,
        IPC_CHANNELS.STALL_MONITOR_GET_CONFIG,
        IPC_CHANNELS.STALL_MONITOR_SAVE_CONFIG,
        IPC_CHANNELS.STALL_MONITOR_GET_LATEST,
        IPC_CHANNELS.STALL_MONITOR_DOCTOR,
        IPC_CHANNELS.STALL_MONITOR_TEST_NOTIFY,
        IPC_CHANNELS.STALL_MONITOR_SCAN_NOW,
        IPC_CHANNELS.STALL_MONITOR_STOP_SCAN,
        IPC_CHANNELS.STALL_MONITOR_START_POLLING,
        IPC_CHANNELS.STALL_MONITOR_STOP_POLLING,
        IPC_CHANNELS.STALL_MONITOR_CLEAR_LOGS,
        IPC_CHANNELS.STALL_MONITOR_OPEN_PRIVACY,
        IPC_CHANNELS.STALL_MONITOR_GET_INVENTORY,
        IPC_CHANNELS.STALL_MONITOR_GET_CATALOG,
        IPC_CHANNELS.STALL_MONITOR_PARSE_INVENTORY_SCREENSHOT,
        IPC_CHANNELS.STALL_MONITOR_APPLY_INVENTORY_ITEMS,
        IPC_CHANNELS.STALL_MONITOR_ADJUST_INVENTORY_ITEM,
        IPC_CHANNELS.STALL_MONITOR_CLEAR_INVENTORY,
        IPC_CHANNELS.STALL_MONITOR_LEARN_INVENTORY_TEMPLATE,
        IPC_CHANNELS.STALL_MONITOR_SYNC_GITHUB,
      ];
      expect(new Set(requiredChannels).size).toBe(20);
      expect(IPC_EVENTS.STALL_MONITOR_EVENT).toBe('stall-monitor:event');
    });
  });
});
