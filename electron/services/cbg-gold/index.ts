/**
 * MHXY CBG Gold Account Monitor Service (Electron Main Process)
 *
 * Bridges the pure-stdlib Python `tools/stall-monitor/` (`cbg-gold` subcommands)
 * and Electron's `persist:cbg` session (`CbgBrowserManager`) into Electron IPC.
 *
 * Security & Compliance:
 *  - NEVER exposes raw cookie strings or `cbg_session.json` contents over IPC.
 *  - Only redacted `cbg_session_status.json` metadata crosses IPC.
 *  - NEVER attempts to bypass login walls or CAPTCHA challenges; opens the visible
 *    `persist:cbg` BrowserWindow so the user can manually log in / complete checks.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { MhxyApi } from '../../../src/shared/ipc';
import type {
  CbgBrowserState,
  CbgGoldConfig,
  CbgGoldConfigPatch,
  CbgGoldEvent,
  CbgGoldLaunchdStatus,
  CbgGoldLogEntry,
  CbgGoldRuntimeStatus,
  CbgGoldSaveConfigResult,
  CbgGoldScanStatus,
  CbgGoldServerDirectoryEntry,
  CbgGoldSessionStatus,
  CbgGoldSessionStatusValue,
  CbgGoldSnapshot,
  CbgGoldSyncStatus,
} from '../../../src/shared/types';
import type { CbgBrowserManager } from '../cbg/browser';
import type { CbgDictionaryManager } from '../cbg/dictionary';
import {
  defaultRunStallMonitorCommand,
  resolvePythonExecutable,
  resolveStallMonitorBaseDir,
  type StallMonitorCommandRunner,
} from '../stall-monitor';

// ============================================================================
// Public Contract & DI Options
// ============================================================================

export interface CbgGoldServiceContract {
  cbgGold: Omit<MhxyApi['cbgGold'], 'onEvent'>;
  dispose(): Promise<void> | void;
}

export interface CbgGoldEventEmitter {
  emitCbgGoldEvent?(event: CbgGoldEvent): void;
}

export interface CreateCbgGoldServiceOptions {
  baseDir?: string;
  configPath?: string;
  stateDir?: string;
  platform?: NodeJS.Platform | string;
  pythonBin?: string;
  appPath?: string;
  resourcesPath?: string;
  events?: CbgGoldEventEmitter;
  runCommand?: StallMonitorCommandRunner;
  browserManager?: Pick<
    CbgBrowserManager,
    'openLoginSessionWindow' | 'exportSessionToFile' | 'probeSessionStatus'
  >;
  dictManager?: Pick<CbgDictionaryManager, 'getDictionaries'>;
  now?: () => Date;
}

// ============================================================================
// Constants & Canonical v1 Defaults (Board #8)
// ============================================================================

const MAX_RECENT_LOGS = 200;
const STOP_WAIT_TIMEOUT_MS = 2500;
const CBG_GOLD_LAUNCHD_LABEL = 'com.mhxy.cbg-gold-monitor';

const EXTRA_MACOS_PATHS: readonly string[] = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/Library/Frameworks/Python.framework/Versions/Current/bin',
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
];

const VALID_SESSION_STATUSES: readonly CbgGoldSessionStatusValue[] = [
  'valid',
  'missing',
  'expired',
  'captcha_required',
  'unknown',
];

const VALID_SCAN_STATUSES: readonly CbgGoldScanStatus[] = [
  'ok',
  'session_expired',
  'captcha_required',
  'session_missing',
  'error',
  'never_run',
];

export function createDefaultCbgGoldConfig(): CbgGoldConfig {
  return {
    version: 1,
    enabled: true,
    server: {
      server_id: 213,
      area_name: '四区',
      server_name: '胭脂雪',
    },
    filters: {
      min_gold_wan: 300,
      max_gold_wan: 1000,
      min_shendoudou: 99,
      min_baoshichui: 99,
      include_fair_show: true,
      include_draw_period: true,
      max_pages_per_channel: 10,
    },
    benchmark_prices: {
      shendoudou: {
        gold: 37000,
        source: 'manual',
        auto_gold: null,
        updated_at: null,
      },
      baoshichui: {
        gold: 27000,
        source: 'manual',
        auto_gold: null,
        updated_at: null,
      },
      tax_rate: 0.09,
    },
    alerts: {
      enabled: true,
      item_ratio_threshold: 1200,
      gold_ratio_threshold: 1400,
      price_drop_min_pct: 5.0,
      price_drop_min_rmb: 50.0,
      cooldown_minutes: 360,
      session_alert_cooldown_minutes: 360,
      notify_fair_show: true,
    },
    schedule: {
      interval_seconds: 1800,
      quiet_hours_enabled: false,
      quiet_start_hour: 1,
      quiet_end_hour: 7,
      request_delay_min_sec: 2.0,
      request_delay_max_sec: 3.5,
    },
    github_sync: {
      enabled: true,
      branch: 'cbg-gold-data',
      snapshot_path: 'cbg-gold.json',
    },
  };
}

export function createEmptyCbgGoldSnapshot(config: CbgGoldConfig): CbgGoldSnapshot {
  return {
    schema_version: 1,
    generated_at: null,
    sync_source: 'never_run',
    dashboard_url: '',
    server: { ...config.server },
    benchmark_prices: {
      shendoudou: { ...config.benchmark_prices.shendoudou },
      baoshichui: { ...config.benchmark_prices.baoshichui },
      tax_rate: config.benchmark_prices.tax_rate,
    },
    filters: {
      min_gold_wan: config.filters.min_gold_wan,
      max_gold_wan: config.filters.max_gold_wan,
      min_shendoudou: config.filters.min_shendoudou,
      min_baoshichui: config.filters.min_baoshichui,
    },
    alert_thresholds: {
      item_ratio_threshold: config.alerts.item_ratio_threshold,
      gold_ratio_threshold: config.alerts.gold_ratio_threshold,
    },
    scan: {
      status: 'never_run',
      error_code: '',
      error_message: '',
      session_status: 'missing',
      started_at: null,
      finished_at: null,
      duration_seconds: 0,
      channel_counts: {
        shendoudou: 0,
        baoshichui: 0,
        gold: 0,
      },
      raw_unique_count: 0,
      filtered_out_count: 0,
      qualified_count: 0,
      new_count: 0,
      price_drop_count: 0,
      desc_cache_hits: 0,
      desc_fetched: 0,
    },
    listings: [],
  };
}

// ============================================================================
// Normalization & Disk IO Helpers
// ============================================================================

type JsonRecord = Record<string, unknown>;

function isRecord(val: unknown): val is JsonRecord {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function num(val: unknown, fallback: number): number {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function nullableNum(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const parsed = Number(val);
  return Number.isFinite(parsed) ? parsed : null;
}

function str(val: unknown, fallback = ''): string {
  return typeof val === 'string' ? val : fallback;
}

function nullableStr(val: unknown): string | null {
  if (typeof val === 'string' && val.trim().length > 0) return val;
  return null;
}

function bool(val: unknown, fallback: boolean): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

function normalizeSessionStatusValue(val: unknown): CbgGoldSessionStatusValue {
  const s = typeof val === 'string' ? val.trim() : '';
  return (VALID_SESSION_STATUSES as readonly string[]).includes(s)
    ? (s as CbgGoldSessionStatusValue)
    : 'unknown';
}

function normalizeScanStatus(val: unknown): CbgGoldScanStatus {
  const s = typeof val === 'string' ? val.trim() : '';
  return (VALID_SCAN_STATUSES as readonly string[]).includes(s)
    ? (s as CbgGoldScanStatus)
    : 'error';
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function readJsonSafe(filePath: string): unknown {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function normalizeCbgGoldConfig(raw: unknown): CbgGoldConfig {
  const def = createDefaultCbgGoldConfig();
  if (!isRecord(raw)) return def;

  const rawServer = isRecord(raw.server) ? raw.server : {};
  const rawFilters = isRecord(raw.filters) ? raw.filters : {};
  const rawBench = isRecord(raw.benchmark_prices) ? raw.benchmark_prices : {};
  const rawSdd = isRecord(rawBench.shendoudou) ? rawBench.shendoudou : {};
  const rawBsc = isRecord(rawBench.baoshichui) ? rawBench.baoshichui : {};
  const rawAlerts = isRecord(raw.alerts) ? raw.alerts : {};
  const rawSched = isRecord(raw.schedule) ? raw.schedule : {};
  const rawGh = isRecord(raw.github_sync) ? raw.github_sync : {};

  const minGold = Math.max(0, Math.round(num(rawFilters.min_gold_wan, def.filters.min_gold_wan)));
  const maxGold = Math.max(
    minGold,
    Math.round(num(rawFilters.max_gold_wan, def.filters.max_gold_wan)),
  );
  const delayMin = Math.max(
    0.5,
    num(rawSched.request_delay_min_sec, def.schedule.request_delay_min_sec),
  );
  const delayMax = Math.max(
    delayMin,
    num(rawSched.request_delay_max_sec, def.schedule.request_delay_max_sec),
  );

  return {
    version: Math.max(1, Math.round(num(raw.version, def.version))),
    enabled: bool(raw.enabled, def.enabled),
    server: {
      server_id: Math.max(1, Math.round(num(rawServer.server_id, def.server.server_id))),
      area_name: str(rawServer.area_name, def.server.area_name).trim() || def.server.area_name,
      server_name:
        str(rawServer.server_name, def.server.server_name).trim() || def.server.server_name,
    },
    filters: {
      min_gold_wan: minGold,
      max_gold_wan: maxGold,
      min_shendoudou: Math.max(
        0,
        Math.round(num(rawFilters.min_shendoudou, def.filters.min_shendoudou)),
      ),
      min_baoshichui: Math.max(
        0,
        Math.round(num(rawFilters.min_baoshichui, def.filters.min_baoshichui)),
      ),
      include_fair_show: bool(rawFilters.include_fair_show, def.filters.include_fair_show),
      include_draw_period: bool(rawFilters.include_draw_period, def.filters.include_draw_period),
      max_pages_per_channel: Math.max(
        1,
        Math.min(
          50,
          Math.round(num(rawFilters.max_pages_per_channel, def.filters.max_pages_per_channel)),
        ),
      ),
    },
    benchmark_prices: {
      shendoudou: {
        gold: Math.max(0, Math.round(num(rawSdd.gold, def.benchmark_prices.shendoudou.gold))),
        source: str(rawSdd.source, def.benchmark_prices.shendoudou.source) || 'manual',
        auto_gold: nullableNum(rawSdd.auto_gold),
        updated_at: nullableStr(rawSdd.updated_at),
      },
      baoshichui: {
        gold: Math.max(0, Math.round(num(rawBsc.gold, def.benchmark_prices.baoshichui.gold))),
        source: str(rawBsc.source, def.benchmark_prices.baoshichui.source) || 'manual',
        auto_gold: nullableNum(rawBsc.auto_gold),
        updated_at: nullableStr(rawBsc.updated_at),
      },
      tax_rate: Math.min(
        0.5,
        Math.max(0, num(rawBench.tax_rate, def.benchmark_prices.tax_rate)),
      ),
    },
    alerts: {
      enabled: bool(rawAlerts.enabled, def.alerts.enabled),
      item_ratio_threshold: Math.max(
        0,
        num(rawAlerts.item_ratio_threshold, def.alerts.item_ratio_threshold),
      ),
      gold_ratio_threshold: Math.max(
        0,
        num(rawAlerts.gold_ratio_threshold, def.alerts.gold_ratio_threshold),
      ),
      price_drop_min_pct: Math.max(
        0,
        num(rawAlerts.price_drop_min_pct, def.alerts.price_drop_min_pct),
      ),
      price_drop_min_rmb: Math.max(
        0,
        num(rawAlerts.price_drop_min_rmb, def.alerts.price_drop_min_rmb),
      ),
      cooldown_minutes: Math.max(
        0,
        Math.round(num(rawAlerts.cooldown_minutes, def.alerts.cooldown_minutes)),
      ),
      session_alert_cooldown_minutes: Math.max(
        0,
        Math.round(
          num(
            rawAlerts.session_alert_cooldown_minutes,
            def.alerts.session_alert_cooldown_minutes,
          ),
        ),
      ),
      notify_fair_show: bool(rawAlerts.notify_fair_show, def.alerts.notify_fair_show),
    },
    schedule: {
      interval_seconds: Math.max(
        60,
        Math.min(
          86400,
          Math.round(num(rawSched.interval_seconds, def.schedule.interval_seconds)),
        ),
      ),
      quiet_hours_enabled: bool(rawSched.quiet_hours_enabled, def.schedule.quiet_hours_enabled),
      quiet_start_hour: Math.max(
        0,
        Math.min(23, Math.round(num(rawSched.quiet_start_hour, def.schedule.quiet_start_hour))),
      ),
      quiet_end_hour: Math.max(
        0,
        Math.min(23, Math.round(num(rawSched.quiet_end_hour, def.schedule.quiet_end_hour))),
      ),
      request_delay_min_sec: delayMin,
      request_delay_max_sec: delayMax,
    },
    github_sync: {
      enabled: bool(rawGh.enabled, def.github_sync.enabled),
      branch: str(rawGh.branch, def.github_sync.branch).trim() || def.github_sync.branch,
      snapshot_path:
        str(rawGh.snapshot_path, def.github_sync.snapshot_path).trim() ||
        def.github_sync.snapshot_path,
    },
  };
}

function mergeConfigPatch(
  current: CbgGoldConfig,
  patch: CbgGoldConfigPatch,
  nowIso: string,
): { next: CbgGoldConfig; needsReevaluate: boolean } {
  const sddPatch = patch.benchmark_prices?.shendoudou;
  const bscPatch = patch.benchmark_prices?.baoshichui;

  const sddPriceChanged =
    sddPatch?.gold !== undefined &&
    Math.round(sddPatch.gold) !== current.benchmark_prices.shendoudou.gold;
  const bscPriceChanged =
    bscPatch?.gold !== undefined &&
    Math.round(bscPatch.gold) !== current.benchmark_prices.baoshichui.gold;

  const mergedRaw = {
    ...current,
    ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
    server: {
      ...current.server,
      ...(patch.server ?? {}),
    },
    filters: {
      ...current.filters,
      ...(patch.filters ?? {}),
    },
    benchmark_prices: {
      shendoudou: {
        ...current.benchmark_prices.shendoudou,
        ...(sddPatch ?? {}),
        ...(sddPriceChanged ? { updated_at: nowIso } : {}),
      },
      baoshichui: {
        ...current.benchmark_prices.baoshichui,
        ...(bscPatch ?? {}),
        ...(bscPriceChanged ? { updated_at: nowIso } : {}),
      },
      tax_rate:
        patch.benchmark_prices?.tax_rate !== undefined
          ? patch.benchmark_prices.tax_rate
          : current.benchmark_prices.tax_rate,
    },
    alerts: {
      ...current.alerts,
      ...(patch.alerts ?? {}),
    },
    schedule: {
      ...current.schedule,
      ...(patch.schedule ?? {}),
    },
    github_sync: {
      ...current.github_sync,
      ...(patch.github_sync ?? {}),
    },
  };

  const next = normalizeCbgGoldConfig(mergedRaw);
  const needsReevaluate =
    next.benchmark_prices.shendoudou.gold !== current.benchmark_prices.shendoudou.gold ||
    next.benchmark_prices.baoshichui.gold !== current.benchmark_prices.baoshichui.gold ||
    next.benchmark_prices.tax_rate !== current.benchmark_prices.tax_rate ||
    next.filters.min_gold_wan !== current.filters.min_gold_wan ||
    next.filters.max_gold_wan !== current.filters.max_gold_wan ||
    next.filters.min_shendoudou !== current.filters.min_shendoudou ||
    next.filters.min_baoshichui !== current.filters.min_baoshichui ||
    next.filters.include_fair_show !== current.filters.include_fair_show ||
    next.filters.include_draw_period !== current.filters.include_draw_period ||
    next.alerts.item_ratio_threshold !== current.alerts.item_ratio_threshold ||
    next.alerts.gold_ratio_threshold !== current.alerts.gold_ratio_threshold;

  return { next, needsReevaluate };
}

function buildPythonEnv(baseDir: string): NodeJS.ProcessEnv {
  const srcDir = path.join(baseDir, 'src');
  const existingPythonPath = process.env.PYTHONPATH?.trim();
  const pythonPath = existingPythonPath
    ? `${srcDir}${path.delimiter}${existingPythonPath}`
    : srcDir;

  const currentParts = (process.env.PATH ?? '')
    .split(path.delimiter)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  const seen = new Set(currentParts);
  for (const extra of EXTRA_MACOS_PATHS) {
    if (!seen.has(extra)) {
      currentParts.push(extra);
      seen.add(extra);
    }
  }

  return {
    ...process.env,
    PYTHONPATH: pythonPath,
    PYTHONUNBUFFERED: '1',
    PYTHONIOENCODING: 'utf-8',
    PATH: currentParts.join(path.delimiter),
  };
}

function extractJsonFromStdout(stdout: string): unknown {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Attempt extracting the final JSON object/array from mixed output
    const firstObj = trimmed.indexOf('{');
    const lastObj = trimmed.lastIndexOf('}');
    if (firstObj !== -1 && lastObj > firstObj) {
      try {
        return JSON.parse(trimmed.slice(firstObj, lastObj + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function inferLogLevel(line: string): CbgGoldLogEntry['level'] {
  const upper = line.toUpperCase();
  if (upper.includes('[ERROR]') || upper.includes('ERROR:') || upper.includes('FAIL')) {
    return 'error';
  }
  if (upper.includes('[WARNING]') || upper.includes('[WARN]') || upper.includes('WARN:')) {
    return 'warn';
  }
  if (upper.includes('完成') || upper.includes('同步成功') || upper.includes('OK')) {
    return 'success';
  }
  return 'info';
}

function mapSessionStatus(raw: unknown): CbgGoldSessionStatus {
  if (!isRecord(raw)) {
    return {
      status: 'missing',
      checked_at: null,
      session_updated_at: null,
      cookie_count: 0,
      last_error_code: 'session_missing',
      last_error_msg: '尚未同步藏宝阁登录会话，请先登录藏宝阁并同步 Cookie',
    };
  }
  return {
    status: normalizeSessionStatusValue(raw.status),
    checked_at: nullableStr(raw.checked_at),
    session_updated_at: nullableStr(raw.session_updated_at),
    cookie_count: Math.max(0, Math.round(num(raw.cookie_count, 0))),
    last_error_code: str(raw.last_error_code, ''),
    last_error_msg: str(raw.last_error_msg, ''),
  };
}

function mapSyncStatus(raw: unknown, config: CbgGoldConfig): CbgGoldSyncStatus {
  if (!isRecord(raw)) {
    return {
      ok: null,
      synced_at: null,
      source: null,
      branch: config.github_sync.branch,
      snapshot_path: config.github_sync.snapshot_path,
      dashboard_url: '',
      commit_sha: null,
      payload_bytes: null,
      error: null,
    };
  }
  return {
    ok: typeof raw.ok === 'boolean' ? raw.ok : null,
    synced_at: nullableStr(raw.synced_at),
    source: nullableStr(raw.source),
    branch: str(raw.branch, config.github_sync.branch),
    snapshot_path: str(raw.snapshot_path, config.github_sync.snapshot_path),
    dashboard_url: str(raw.dashboard_url, ''),
    commit_sha: nullableStr(raw.commit_sha),
    payload_bytes: nullableNum(raw.payload_bytes),
    ...(raw.listing_count !== undefined
      ? { listing_count: Math.round(num(raw.listing_count, 0)) }
      : {}),
    ...(raw.qualified_count !== undefined
      ? { qualified_count: Math.round(num(raw.qualified_count, 0)) }
      : {}),
    error: nullableStr(raw.error),
  };
}

function mapLaunchdStatus(
  raw: unknown,
  supported: boolean,
): CbgGoldLaunchdStatus {
  if (!supported) {
    return {
      supported: false,
      label: CBG_GOLD_LAUNCHD_LABEL,
      installed: false,
      loaded: false,
    };
  }
  if (!isRecord(raw)) {
    return {
      supported: true,
      label: CBG_GOLD_LAUNCHD_LABEL,
      installed: false,
      loaded: false,
    };
  }
  const plistExists =
    typeof raw.installed === 'boolean'
      ? raw.installed
      : typeof raw.plist_exists === 'boolean'
        ? raw.plist_exists
        : false;
  const loaded = typeof raw.loaded === 'boolean' ? raw.loaded : plistExists;
  return {
    supported: true,
    label: str(raw.label, CBG_GOLD_LAUNCHD_LABEL),
    ...(nullableStr(raw.plist_path) ? { plist_path: str(raw.plist_path) } : {}),
    installed: plistExists,
    loaded,
    interval_seconds: nullableNum(raw.interval_seconds),
    ...(nullableStr(raw.stdout_log) ? { stdout_log: str(raw.stdout_log) } : {}),
    ...(nullableStr(raw.stderr_log) ? { stderr_log: str(raw.stderr_log) } : {}),
    ...(nullableStr(raw.error) ? { error: str(raw.error) } : {}),
  };
}

function mapSnapshot(raw: unknown, config: CbgGoldConfig): CbgGoldSnapshot {
  const empty = createEmptyCbgGoldSnapshot(config);
  if (!isRecord(raw)) return empty;
  const rawScan = isRecord(raw.scan) ? raw.scan : {};
  const rawCounts = isRecord(rawScan.channel_counts) ? rawScan.channel_counts : {};
  const rawServer = isRecord(raw.server) ? raw.server : {};
  const rawBench = isRecord(raw.benchmark_prices) ? raw.benchmark_prices : {};
  const rawSdd = isRecord(rawBench.shendoudou) ? rawBench.shendoudou : {};
  const rawBsc = isRecord(rawBench.baoshichui) ? rawBench.baoshichui : {};
  const rawFilters = isRecord(raw.filters) ? raw.filters : {};
  const rawThresh = isRecord(raw.alert_thresholds) ? raw.alert_thresholds : {};

  return {
    schema_version: Math.max(1, Math.round(num(raw.schema_version, 1))),
    generated_at: nullableStr(raw.generated_at),
    sync_source: str(raw.sync_source, empty.sync_source),
    dashboard_url: str(raw.dashboard_url, ''),
    server: {
      server_id: Math.round(num(rawServer.server_id, config.server.server_id)),
      area_name: str(rawServer.area_name, config.server.area_name),
      server_name: str(rawServer.server_name, config.server.server_name),
    },
    benchmark_prices: {
      shendoudou: {
        gold: num(rawSdd.gold, config.benchmark_prices.shendoudou.gold),
        source: str(rawSdd.source, config.benchmark_prices.shendoudou.source),
        auto_gold: nullableNum(rawSdd.auto_gold),
        updated_at: nullableStr(rawSdd.updated_at),
      },
      baoshichui: {
        gold: num(rawBsc.gold, config.benchmark_prices.baoshichui.gold),
        source: str(rawBsc.source, config.benchmark_prices.baoshichui.source),
        auto_gold: nullableNum(rawBsc.auto_gold),
        updated_at: nullableStr(rawBsc.updated_at),
      },
      tax_rate: num(rawBench.tax_rate, config.benchmark_prices.tax_rate),
    },
    filters: {
      min_gold_wan: num(rawFilters.min_gold_wan, config.filters.min_gold_wan),
      max_gold_wan: num(rawFilters.max_gold_wan, config.filters.max_gold_wan),
      min_shendoudou: num(rawFilters.min_shendoudou, config.filters.min_shendoudou),
      min_baoshichui: num(rawFilters.min_baoshichui, config.filters.min_baoshichui),
    },
    alert_thresholds: {
      item_ratio_threshold: num(
        rawThresh.item_ratio_threshold,
        config.alerts.item_ratio_threshold,
      ),
      gold_ratio_threshold: num(
        rawThresh.gold_ratio_threshold,
        config.alerts.gold_ratio_threshold,
      ),
    },
    scan: {
      status: normalizeScanStatus(rawScan.status ?? 'never_run'),
      error_code: str(rawScan.error_code, ''),
      error_message: str(rawScan.error_message, ''),
      session_status: normalizeSessionStatusValue(rawScan.session_status ?? 'missing'),
      started_at: nullableStr(rawScan.started_at),
      finished_at: nullableStr(rawScan.finished_at),
      duration_seconds: num(rawScan.duration_seconds, 0),
      channel_counts: {
        shendoudou: Math.round(num(rawCounts.shendoudou, 0)),
        baoshichui: Math.round(num(rawCounts.baoshichui, 0)),
        gold: Math.round(num(rawCounts.gold, 0)),
      },
      raw_unique_count: Math.round(num(rawScan.raw_unique_count, 0)),
      filtered_out_count: Math.round(num(rawScan.filtered_out_count, 0)),
      qualified_count: Math.round(num(rawScan.qualified_count, 0)),
      new_count: Math.round(num(rawScan.new_count, 0)),
      price_drop_count: Math.round(num(rawScan.price_drop_count, 0)),
      desc_cache_hits: Math.round(num(rawScan.desc_cache_hits, 0)),
      desc_fetched: Math.round(num(rawScan.desc_fetched, 0)),
    },
    listings: Array.isArray(raw.listings) ? (raw.listings as CbgGoldSnapshot['listings']) : [],
  };
}

function parseServerDirectory(
  serversMap: Record<string, string>,
): CbgGoldServerDirectoryEntry[] {
  const entries: CbgGoldServerDirectoryEntry[] = [];
  for (const [idStr, label] of Object.entries(serversMap)) {
    const serverId = Number(idStr);
    if (!Number.isInteger(serverId) || serverId <= 0 || !label) continue;
    const dotIdx = label.indexOf('·');
    const areaName = dotIdx > 0 ? label.slice(0, dotIdx).trim() : '';
    const serverName = dotIdx > 0 ? label.slice(dotIdx + 1).trim() : label.trim();
    entries.push({
      serverId,
      areaName,
      serverName,
      fullLabel: areaName ? `${areaName}·${serverName}` : serverName,
    });
  }
  entries.sort((a, b) => a.serverId - b.serverId);
  return entries;
}

// ============================================================================
// Service Factory
// ============================================================================

export function createCbgGoldService(
  options?: CreateCbgGoldServiceOptions,
): CbgGoldServiceContract {
  const baseDir = resolveStallMonitorBaseDir({
    baseDir: options?.baseDir,
    appPath: options?.appPath,
    resourcesPath: options?.resourcesPath,
  });
  const mainConfigPath = options?.configPath
    ? path.resolve(options.configPath)
    : path.join(baseDir, 'config.json');
  const stateDir = options?.stateDir
    ? path.resolve(options.stateDir)
    : path.join(baseDir, 'state');

  const goldConfigPath = path.join(stateDir, 'cbg_gold_config.json');
  const goldLatestPath = path.join(stateDir, 'cbg_gold_latest.json');
  const sessionFilePath = path.join(stateDir, 'cbg_session.json');
  const sessionStatusPath = path.join(stateDir, 'cbg_session_status.json');
  const syncStatePath = path.join(stateDir, 'cbg_gold_sync_state.json');

  const platform = options?.platform ?? process.platform;
  const launchdSupported = platform === 'darwin';
  const pythonBin = resolvePythonExecutable(options?.pythonBin);
  const runCommand = options?.runCommand ?? defaultRunStallMonitorCommand;
  const events = options?.events;
  const browserManager = options?.browserManager;
  const dictManager = options?.dictManager;
  const now = options?.now ?? (() => new Date());

  let scanning = false;
  let syncing = false;
  let disposed = false;
  let lastError: string | null = null;
  let activeAbortController: AbortController | null = null;
  let activeScanPromise: Promise<CbgGoldSnapshot> | null = null;
  let logSeq = 0;
  const recentLogs: CbgGoldLogEntry[] = [];

  let cachedLaunchd: CbgGoldLaunchdStatus = {
    supported: launchdSupported,
    label: CBG_GOLD_LAUNCHD_LABEL,
    installed: false,
    loaded: false,
  };

  function ensureConfigOnDisk(): CbgGoldConfig {
    const raw = readJsonSafe(goldConfigPath);
    if (raw && isRecord(raw)) {
      return normalizeCbgGoldConfig(raw);
    }
    const defaults = createDefaultCbgGoldConfig();
    try {
      writeJsonAtomic(goldConfigPath, defaults);
    } catch {
      // Non-fatal if state dir is read-only
    }
    return defaults;
  }

  function readSessionStatusFromDisk(): CbgGoldSessionStatus {
    const raw = readJsonSafe(sessionStatusPath);
    if (raw) return mapSessionStatus(raw);
    // Fallback: inspect session file metadata without ever returning cookies
    const rawSession = readJsonSafe(sessionFilePath);
    if (isRecord(rawSession)) {
      const count = Array.isArray(rawSession.cookies) ? rawSession.cookies.length : 0;
      return {
        status: count > 0 ? normalizeSessionStatusValue(rawSession.status) : 'missing',
        checked_at: nullableStr(rawSession.verified_at),
        session_updated_at: nullableStr(rawSession.updated_at),
        cookie_count: count,
        last_error_code: count > 0 ? '' : 'session_missing',
        last_error_msg:
          count > 0 ? '' : '未检测到藏宝阁登录 Cookie，请先登录并同步 Cookie',
      };
    }
    return mapSessionStatus(null);
  }

  function readSyncStateFromDisk(config: CbgGoldConfig): CbgGoldSyncStatus {
    return mapSyncStatus(readJsonSafe(syncStatePath), config);
  }

  function readLatestSnapshotFromDisk(config: CbgGoldConfig): CbgGoldSnapshot {
    const raw = readJsonSafe(goldLatestPath);
    if (raw && isRecord(raw)) {
      return mapSnapshot(raw, config);
    }
    const empty = createEmptyCbgGoldSnapshot(config);
    empty.scan.session_status = readSessionStatusFromDisk().status;
    return empty;
  }

  function buildStatusSnapshot(): CbgGoldRuntimeStatus {
    const config = ensureConfigOnDisk();
    return {
      platform,
      launchdSupported,
      scanning,
      syncing,
      session: readSessionStatusFromDisk(),
      launchd: { ...cachedLaunchd },
      syncState: readSyncStateFromDisk(config),
      lastError,
      recentLogs: [...recentLogs],
    };
  }

  function emitStatus(): void {
    events?.emitCbgGoldEvent?.({
      type: 'status',
      status: buildStatusSnapshot(),
    });
  }

  function appendLog(level: CbgGoldLogEntry['level'], message: string): void {
    const cleaned = message.trim();
    if (!cleaned) return;
    logSeq += 1;
    const entry: CbgGoldLogEntry = {
      id: `cbg_gold_log_${Date.now()}_${logSeq}`,
      timestamp: now().toISOString(),
      level,
      message: cleaned,
    };
    recentLogs.push(entry);
    if (recentLogs.length > MAX_RECENT_LOGS) {
      recentLogs.splice(0, recentLogs.length - MAX_RECENT_LOGS);
    }
    events?.emitCbgGoldEvent?.({ type: 'log', entry });
  }

  function buildMainConfigArgs(): string[] {
    return fs.existsSync(mainConfigPath) ? ['--config', mainConfigPath] : [];
  }

  async function runCliSubcommand(
    subArgs: string[],
    opts?: { signal?: AbortSignal; streamStderr?: boolean },
  ) {
    return runCommand({
      pythonBin,
      args: ['cbg-gold', ...subArgs, ...buildMainConfigArgs(), '--json'],
      cwd: baseDir,
      env: buildPythonEnv(baseDir),
      signal: opts?.signal,
      onStderrLine: opts?.streamStderr
        ? (line) => appendLog(inferLogLevel(line), line)
        : undefined,
    });
  }

  async function refreshLaunchdStatusInternal(): Promise<CbgGoldLaunchdStatus> {
    if (!launchdSupported) {
      cachedLaunchd = mapLaunchdStatus(null, false);
      return { ...cachedLaunchd };
    }
    try {
      const res = await runCliSubcommand(['launchd-status']);
      const parsed = extractJsonFromStdout(res.stdout);
      if (isRecord(parsed)) {
        cachedLaunchd = mapLaunchdStatus(parsed, true);
        return { ...cachedLaunchd };
      }
      cachedLaunchd = {
        supported: true,
        label: CBG_GOLD_LAUNCHD_LABEL,
        installed: false,
        loaded: false,
        error: res.stderr.trim() || `launchd-status 返回 exit ${res.exitCode}`,
      };
      return { ...cachedLaunchd };
    } catch (err) {
      cachedLaunchd = {
        supported: true,
        label: CBG_GOLD_LAUNCHD_LABEL,
        installed: false,
        loaded: false,
        error: err instanceof Error ? err.message : String(err),
      };
      return { ...cachedLaunchd };
    }
  }

  async function runReevaluateInternal(noSync = false): Promise<{
    ok: boolean;
    snapshot: CbgGoldSnapshot;
    error?: string;
  }> {
    const config = ensureConfigOnDisk();
    const args = ['reevaluate'];
    if (noSync) args.push('--no-sync');
    try {
      const res = await runCliSubcommand(args, { streamStderr: true });
      const parsed = extractJsonFromStdout(res.stdout);
      if (res.exitCode === 0 && isRecord(parsed)) {
        const snap = isRecord(parsed.snapshot)
          ? mapSnapshot(parsed.snapshot, config)
          : 'listings' in parsed
            ? mapSnapshot(parsed, config)
            : readLatestSnapshotFromDisk(config);
        return { ok: true, snapshot: snap };
      }
      const errMsg =
        (isRecord(parsed) && nullableStr(parsed.error)) ||
        res.stderr.trim() ||
        `重算失败 (exit=${res.exitCode})`;
      return {
        ok: false,
        snapshot: readLatestSnapshotFromDisk(config),
        error: errMsg,
      };
    } catch (err) {
      return {
        ok: false,
        snapshot: readLatestSnapshotFromDisk(config),
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async function waitForActiveScanCleanup(timeoutMs: number): Promise<void> {
    const pending = activeScanPromise;
    if (!pending) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        pending.catch(() => undefined),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
          timer.unref?.();
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // ==========================================================================
  // Exposed IPC Methods
  // ==========================================================================

  const cbgGold: Omit<MhxyApi['cbgGold'], 'onEvent'> = {
    async getStatus(): Promise<CbgGoldRuntimeStatus> {
      return buildStatusSnapshot();
    },

    async getConfig(): Promise<CbgGoldConfig> {
      return ensureConfigOnDisk();
    },

    async saveConfig(patch: CbgGoldConfigPatch): Promise<CbgGoldSaveConfigResult> {
      const current = ensureConfigOnDisk();
      const { next, needsReevaluate } = mergeConfigPatch(
        current,
        patch,
        now().toISOString(),
      );
      writeJsonAtomic(goldConfigPath, next);
      appendLog(
        'info',
        `金币号配置已保存（区服: ${next.server.area_name}·${next.server.server_name} #${next.server.server_id}，神兜兜=${next.benchmark_prices.shendoudou.gold}金，宝石锤=${next.benchmark_prices.baoshichui.gold}金）`,
      );

      let reevaluated = false;
      let reevaluateError: string | undefined;
      let snapshot = readLatestSnapshotFromDisk(next);

      if (needsReevaluate && fs.existsSync(goldLatestPath)) {
        appendLog('info', '基准价或筛选阈值已变更，正在本地即时重算缓存角色...');
        const res = await runReevaluateInternal(false);
        reevaluated = res.ok;
        reevaluateError = res.error;
        snapshot = res.snapshot;
        if (res.ok) {
          appendLog(
            'success',
            `即时重算完成：保留 ${snapshot.listings.length} 个角色，其中 ${snapshot.scan.qualified_count} 个达标`,
          );
        } else if (res.error) {
          appendLog('warn', `本地即时重算未完成（配置已保存）：${res.error}`);
        }
      }

      const status = buildStatusSnapshot();
      events?.emitCbgGoldEvent?.({
        type: 'snapshot_updated',
        snapshot,
        status,
      });

      return {
        config: next,
        snapshot,
        reevaluated,
        ...(reevaluateError ? { reevaluateError } : {}),
      };
    },

    async getLatest(): Promise<CbgGoldSnapshot> {
      const config = ensureConfigOnDisk();
      return readLatestSnapshotFromDisk(config);
    },

    async listServers(): Promise<CbgGoldServerDirectoryEntry[]> {
      if (!dictManager) {
        const config = ensureConfigOnDisk();
        return [
          {
            serverId: config.server.server_id,
            areaName: config.server.area_name,
            serverName: config.server.server_name,
            fullLabel: `${config.server.area_name}·${config.server.server_name}`,
          },
        ];
      }
      const { dict } = await dictManager.getDictionaries({ allowNetwork: true });
      return parseServerDirectory(dict.servers);
    },

    async openLoginWindow(serverId?: number): Promise<CbgBrowserState> {
      if (!browserManager) {
        throw new Error('内置藏宝阁浏览器服务不可用');
      }
      const config = ensureConfigOnDisk();
      const targetServerId =
        typeof serverId === 'number' && Number.isFinite(serverId) && serverId > 0
          ? Math.floor(serverId)
          : config.server.server_id;

      appendLog(
        'info',
        `打开内置藏宝阁登录窗口（区服 #${targetServerId}），请手动登录或完成验证码后关闭/同步 Cookie`,
      );
      return browserManager.openLoginSessionWindow(targetServerId, {
        sessionFilePath,
        statusFilePath: sessionStatusPath,
        onSessionExported: (sessionStatus) => {
          appendLog(
            sessionStatus.cookie_count > 0 ? 'success' : 'warn',
            sessionStatus.cookie_count > 0
              ? `已自动同步藏宝阁会话 Cookie（共 ${sessionStatus.cookie_count} 项，本地 0600 保存）`
              : '关闭窗口时未检测到藏宝阁登录 Cookie',
          );
          events?.emitCbgGoldEvent?.({
            type: 'session_updated',
            session: sessionStatus,
            status: buildStatusSnapshot(),
          });
        },
      });
    },

    async syncSession(opts?: { probe?: boolean }): Promise<CbgGoldSessionStatus> {
      if (!browserManager) {
        throw new Error('内置藏宝阁浏览器服务不可用');
      }
      const config = ensureConfigOnDisk();
      appendLog('info', '正在从内置浏览器 persist:cbg 导出藏宝阁会话 Cookie...');
      let sessionStatus = await browserManager.exportSessionToFile(
        sessionFilePath,
        sessionStatusPath,
      );

      const shouldProbe = opts?.probe !== false;
      if (shouldProbe && sessionStatus.cookie_count > 0) {
        appendLog('info', '正在向藏宝阁单次礼貌校验登录态（不绕过任何验证码）...');
        sessionStatus = await browserManager.probeSessionStatus({
          sessionFilePath,
          statusFilePath: sessionStatusPath,
          serverId: config.server.server_id,
          liveProbe: true,
        });
      }

      appendLog(
        sessionStatus.status === 'valid'
          ? 'success'
          : sessionStatus.status === 'captcha_required' ||
              sessionStatus.status === 'expired'
            ? 'warn'
            : 'info',
        `会话同步结果：status=${sessionStatus.status}（Cookie ${sessionStatus.cookie_count} 项）${sessionStatus.last_error_msg ? ` · ${sessionStatus.last_error_msg}` : ''}`,
      );

      events?.emitCbgGoldEvent?.({
        type: 'session_updated',
        session: sessionStatus,
        status: buildStatusSnapshot(),
      });
      return sessionStatus;
    },

    async getSessionStatus(opts?: { probe?: boolean }): Promise<CbgGoldSessionStatus> {
      const config = ensureConfigOnDisk();
      if (browserManager && opts?.probe) {
        const probed = await browserManager.probeSessionStatus({
          sessionFilePath,
          statusFilePath: sessionStatusPath,
          serverId: config.server.server_id,
          liveProbe: true,
        });
        events?.emitCbgGoldEvent?.({
          type: 'session_updated',
          session: probed,
          status: buildStatusSnapshot(),
        });
        return probed;
      }
      if (browserManager) {
        return browserManager.probeSessionStatus({
          sessionFilePath,
          statusFilePath: sessionStatusPath,
          serverId: config.server.server_id,
          liveProbe: false,
        });
      }
      return readSessionStatusFromDisk();
    },

    async scanNow(opts?: {
      noNotify?: boolean;
      noSync?: boolean;
      dryRun?: boolean;
    }): Promise<CbgGoldSnapshot> {
      if (disposed) {
        throw new Error('金币号监控服务已关闭');
      }
      if (scanning) {
        throw new Error('当前已有金币号扫描正在进行中，请等待完成或先终止扫描');
      }

      const config = ensureConfigOnDisk();
      scanning = true;
      lastError = null;
      const controller = new AbortController();
      activeAbortController = controller;
      emitStatus();

      const args = ['scan'];
      if (opts?.dryRun) args.push('--dry-run');
      if (opts?.noNotify) args.push('--no-notify');
      if (opts?.noSync) args.push('--no-sync');

      appendLog(
        'info',
        `开始扫描藏宝阁金币号（${config.server.area_name}·${config.server.server_name} #${config.server.server_id}）...`,
      );

      const task = (async (): Promise<CbgGoldSnapshot> => {
        let snapshot: CbgGoldSnapshot;
        try {
          const cmdRes = await runCliSubcommand(args, {
            signal: controller.signal,
            streamStderr: true,
          });

          if (cmdRes.aborted || controller.signal.aborted) {
            lastError = '扫描已被手动终止';
            appendLog('warn', lastError);
            snapshot = readLatestSnapshotFromDisk(config);
          } else {
            const parsed = extractJsonFromStdout(cmdRes.stdout);
            if (isRecord(parsed) && isRecord(parsed.snapshot)) {
              snapshot = mapSnapshot(parsed.snapshot, config);
            } else if (isRecord(parsed) && ('listings' in parsed || 'scan' in parsed)) {
              snapshot = mapSnapshot(parsed, config);
            } else if (isRecord(parsed) && parsed.status === 'dry_run') {
              snapshot = readLatestSnapshotFromDisk(config);
              appendLog(
                'info',
                `[演练] 计划扫描 3 通道，当前会话状态：${isRecord(parsed.session_status) ? str(parsed.session_status.status, 'unknown') : 'unknown'}`,
              );
            } else {
              snapshot = readLatestSnapshotFromDisk(config);
              if (cmdRes.exitCode !== 0 || (isRecord(parsed) && parsed.ok === false)) {
                const errCode =
                  (isRecord(parsed) && nullableStr(parsed.error_code)) ||
                  (isRecord(parsed) && nullableStr(parsed.status)) ||
                  'scan_process_failed';
                const errDetail =
                  (isRecord(parsed) &&
                    (nullableStr(parsed.error_message) || nullableStr(parsed.error))) ||
                  cmdRes.stderr.trim() ||
                  `扫描进程返回 exit ${cmdRes.exitCode}`;
                lastError = errDetail;
                const mappedStatus = normalizeScanStatus(
                  isRecord(parsed) ? parsed.status : 'error',
                );
                snapshot = {
                  ...snapshot,
                  scan: {
                    ...snapshot.scan,
                    status: mappedStatus,
                    error_code: errCode,
                    error_message: errDetail,
                  },
                };
              }
            }

            const st = snapshot.scan.status;
            if (st === 'ok') {
              lastError = null;
              appendLog(
                'success',
                `扫描完成：有效 ${snapshot.listings.length} 个（达标 ${snapshot.scan.qualified_count} / 新增 ${snapshot.scan.new_count} / 降价 ${snapshot.scan.price_drop_count}），耗时 ${snapshot.scan.duration_seconds.toFixed(1)}s`,
              );
            } else if (
              st === 'session_expired' ||
              st === 'captcha_required' ||
              st === 'session_missing'
            ) {
              lastError = snapshot.scan.error_message || st;
              appendLog('warn', `扫描已安全中止（${st}）：${lastError}`);
            } else if (st === 'error') {
              lastError = snapshot.scan.error_message || '扫描执行异常';
              appendLog('error', `扫描失败：${lastError}`);
            }
          }
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          lastError = errMsg;
          appendLog('error', `启动金币号扫描失败：${errMsg}`);
          const prev = readLatestSnapshotFromDisk(config);
          snapshot = {
            ...prev,
            scan: {
              ...prev.scan,
              status: 'error',
              error_code: 'spawn_error',
              error_message: errMsg,
            },
          };
        } finally {
          scanning = false;
          if (activeAbortController === controller) {
            activeAbortController = null;
            activeScanPromise = null;
          }
        }

        const finalStatus = buildStatusSnapshot();
        events?.emitCbgGoldEvent?.({
          type: 'scan_finished',
          snapshot,
          status: finalStatus,
        });
        return snapshot;
      })();

      activeScanPromise = task;
      return task;
    },

    async stopScan(): Promise<CbgGoldRuntimeStatus> {
      if (scanning && activeAbortController) {
        appendLog('warn', '正在终止金币号扫描进程...');
        activeAbortController.abort();
        await waitForActiveScanCleanup(STOP_WAIT_TIMEOUT_MS);
      }
      return buildStatusSnapshot();
    },

    async reevaluate(opts?: { noSync?: boolean }): Promise<CbgGoldSnapshot> {
      const res = await runReevaluateInternal(Boolean(opts?.noSync));
      if (!res.ok && res.error) {
        lastError = res.error;
        appendLog('error', `本地重算失败：${res.error}`);
        throw new Error(res.error);
      }
      lastError = null;
      appendLog(
        'success',
        `本地重算完成：保留 ${res.snapshot.listings.length} 个角色（达标 ${res.snapshot.scan.qualified_count}）`,
      );
      events?.emitCbgGoldEvent?.({
        type: 'snapshot_updated',
        snapshot: res.snapshot,
        status: buildStatusSnapshot(),
      });
      return res.snapshot;
    },

    async syncCloud(opts?: {
      dryRun?: boolean;
      source?: 'manual' | 'scheduled' | 'config_change';
    }): Promise<CbgGoldSyncStatus> {
      const config = ensureConfigOnDisk();
      syncing = true;
      emitStatus();
      const args = ['sync', '--source', opts?.source ?? 'manual'];
      if (opts?.dryRun) args.push('--dry-run');
      appendLog('info', `正在同步金币号快照至 GitHub 分支 ${config.github_sync.branch}...`);
      try {
        const res = await runCliSubcommand(args, { streamStderr: true });
        const parsed = extractJsonFromStdout(res.stdout);
        const mapped = isRecord(parsed)
          ? mapSyncStatus(parsed, config)
          : readSyncStateFromDisk(config);
        if (mapped.ok === true) {
          lastError = null;
          appendLog(
            'success',
            `云端同步成功：${mapped.branch} (${mapped.commit_sha ?? 'ok'})`,
          );
        } else {
          const errMsg =
            mapped.error || res.stderr.trim() || `同步失败 (exit=${res.exitCode})`;
          mapped.ok = false;
          mapped.error = errMsg;
          lastError = errMsg;
          appendLog('error', `云端同步失败：${errMsg}`);
        }
        return mapped;
      } finally {
        syncing = false;
        emitStatus();
      }
    },

    async getLaunchdStatus(): Promise<CbgGoldLaunchdStatus> {
      const st = await refreshLaunchdStatusInternal();
      emitStatus();
      return st;
    },

    async installLaunchd(intervalSeconds?: number): Promise<CbgGoldLaunchdStatus> {
      if (!launchdSupported) {
        return mapLaunchdStatus(null, false);
      }
      const config = ensureConfigOnDisk();
      const interval =
        typeof intervalSeconds === 'number' && Number.isFinite(intervalSeconds) && intervalSeconds >= 60
          ? Math.round(intervalSeconds)
          : config.schedule.interval_seconds;

      appendLog('info', `正在安装 macOS 独立定时任务 (${CBG_GOLD_LAUNCHD_LABEL}, 间隔 ${interval}s)...`);
      const res = await runCliSubcommand(
        ['install-launchd', '--interval', String(interval)],
        { streamStderr: true },
      );
      const parsed = extractJsonFromStdout(res.stdout);
      if (res.exitCode !== 0) {
        const errMsg =
          (isRecord(parsed) && nullableStr(parsed.error)) ||
          res.stderr.trim() ||
          `安装 launchd 失败 (exit=${res.exitCode})`;
        lastError = errMsg;
        appendLog('error', errMsg);
        throw new Error(errMsg);
      }
      cachedLaunchd = mapLaunchdStatus(
        isRecord(parsed) ? { ...parsed, loaded: true, installed: true } : { installed: true, loaded: true, interval_seconds: interval },
        true,
      );
      appendLog('success', `已开启后台定时巡检（每 ${Math.round(interval / 60)} 分钟）`);
      emitStatus();
      return { ...cachedLaunchd };
    },

    async uninstallLaunchd(): Promise<CbgGoldLaunchdStatus> {
      if (!launchdSupported) {
        return mapLaunchdStatus(null, false);
      }
      appendLog('info', `正在卸载 macOS 独立定时任务 (${CBG_GOLD_LAUNCHD_LABEL})...`);
      const res = await runCliSubcommand(['uninstall-launchd'], { streamStderr: true });
      const parsed = extractJsonFromStdout(res.stdout);
      if (res.exitCode !== 0) {
        const errMsg =
          (isRecord(parsed) && nullableStr(parsed.error)) ||
          res.stderr.trim() ||
          `卸载 launchd 失败 (exit=${res.exitCode})`;
        lastError = errMsg;
        appendLog('error', errMsg);
        throw new Error(errMsg);
      }
      cachedLaunchd = {
        supported: true,
        label: CBG_GOLD_LAUNCHD_LABEL,
        installed: false,
        loaded: false,
        interval_seconds: null,
      };
      appendLog('info', '已关闭后台定时巡检任务');
      emitStatus();
      return { ...cachedLaunchd };
    },

    async clearLogs(): Promise<CbgGoldRuntimeStatus> {
      recentLogs.length = 0;
      const st = buildStatusSnapshot();
      emitStatus();
      return st;
    },
  };

  return {
    cbgGold,
    async dispose(): Promise<void> {
      disposed = true;
      if (activeAbortController) {
        activeAbortController.abort();
        await waitForActiveScanCleanup(STOP_WAIT_TIMEOUT_MS);
      }
    },
  };
}
