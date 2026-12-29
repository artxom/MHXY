/**
 * MHXY Stall Monitor Service (Electron Main Process)
 *
 * Bridges the pure-stdlib Python + Swift `tools/stall-monitor/` automation tool
 * into Electron IPC with:
 *  - Lossless atomic read/write of `tools/stall-monitor/config.json`
 *  - Managed periodic polling scheduler (start / stop / live reschedule / dispose)
 *  - Real-time `stderr` streaming into `recentLogs` and push events
 *  - Clean cancellation (`SIGTERM` -> 2s -> `SIGKILL`) on `stopScan`, `stopPolling`, `dispose`
 *  - Full dependency injection for deterministic Vitest unit testing
 *  - Graceful non-macOS (`platform !== 'darwin'`) fallback without spawning processes
 */

import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { MhxyApi } from '../../../src/shared/ipc';
import type {
  AdjustInventoryItemInput,
  ApplyInventoryItemsInput,
  BarkNotificationLevel,
  ClearInventoryInput,
  InventoryParseCandidate,
  InventoryParsedCell,
  InventoryParsedCellStatus,
  InventoryParseResult,
  InventoryParseStats,
  InventoryParseSummaryItem,
  LearnInventoryTemplateInput,
  LearnInventoryTemplateResult,
  ParseInventoryScreenshotInput,
  SquadSlotNumber,
  StallCatalogCategory,
  StallCatalogDto,
  StallCategoryName,
  StallChannelDelivery,
  StallInventoryAccount,
  StallInventoryAccountMeta,
  StallInventoryState,
  StallMonitorBarkConfig,
  StallMonitorConfigDto,
  StallMonitorConfigPatch,
  StallMonitorDoctorReport,
  StallMonitorEvent,
  StallMonitorGitHubSyncConfig,
  StallMonitorGitHubSyncStatus,
  StallMonitorLatestResult,
  StallMonitorLogEntry,
  StallMonitorRuntimeStatus,
  StallSellableHolder,
  StallSellableMatch,
  StallVacancyHit,
} from '../../../src/shared/types';

// ============================================================================
// Public Service Contract & DI Types
// ============================================================================

export interface StallMonitorServiceContract {
  stallMonitor: Omit<MhxyApi['stallMonitor'], 'onEvent'>;
  dispose(): Promise<void> | void;
}

export interface StallMonitorEventEmitter {
  emitStallMonitorEvent?(event: StallMonitorEvent): void;
}

export interface StallMonitorCommandRequest {
  pythonBin: string;
  /** Arguments passed to `python3 -u -m stall_monitor <...args>` */
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  onStderrLine?: (line: string) => void;
  onStdoutLine?: (line: string) => void;
}

export interface StallMonitorCommandResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  signal?: NodeJS.Signals | string | null;
  aborted?: boolean;
}

export type StallMonitorCommandRunner = (
  req: StallMonitorCommandRequest,
) => Promise<StallMonitorCommandResult>;

export interface CreateStallMonitorServiceOptions {
  /** Override path to `tools/stall-monitor` directory */
  baseDir?: string;
  /** Override path to `config.json` */
  configPath?: string;
  /** Override path to `state/` directory (holds `latest.json`) */
  stateDir?: string;
  /** Override `process.platform` (e.g. `'darwin'` or `'win32'` in tests) */
  platform?: NodeJS.Platform | string;
  /** Override Python executable path */
  pythonBin?: string;
  /** Event sink for pushing status/log/scan-finished events to renderer */
  events?: StallMonitorEventEmitter;
  /** Override subprocess execution for unit testing */
  runCommand?: StallMonitorCommandRunner;
  /** Optional Electron appPath hint when running in main process */
  appPath?: string;
  /** Optional Electron resourcesPath hint when running packaged */
  resourcesPath?: string;
  /** Override external URL opener (defaults to Electron `shell.openExternal`) */
  openExternal?: (url: string) => Promise<void>;
  /** Optional clock provider for deterministic testing */
  now?: () => Date;
  /** Optional temp directory override for screenshot/template temp files (defaults to `os.tmpdir()`) */
  tmpDir?: string;
  /** Optional debounce delay (ms) for inventory auto-sync to GitHub (defaults to 1500ms) */
  githubSyncDebounceMs?: number;
}

// ============================================================================
// Constants & Defaults
// ============================================================================

const MAX_RECENT_LOGS = 200;
const MIN_INTERVAL_MINUTES = 1;
const MAX_INTERVAL_MINUTES = 1440;
const DEFAULT_INTERVAL_MINUTES = 30;
const DEFAULT_TITLE_PREFIX = '梦幻摆摊空位提醒';
const SIGKILL_GRACE_MS = 2000;
const STOP_WAIT_TIMEOUT_MS = 2500;
const DEFAULT_GITHUB_SYNC_DEBOUNCE_MS = 1500;

const VALID_CATEGORIES: readonly StallCategoryName[] = [
  '低级兽诀',
  '低级内丹',
  '法宝',
];

const SQUAD_SLOTS: readonly SquadSlotNumber[] = [1, 2, 3, 4, 5];

const CATEGORY_ALIASES: Record<string, StallCategoryName> = {
  低级兽诀: '低级兽诀',
  低级兽决: '低级兽诀',
  低级魔兽要诀: '低级兽诀',
  魔兽要诀: '低级兽诀',
  兽诀: '低级兽诀',
  兽决: '低级兽诀',
  shoujue: '低级兽诀',
  低级内丹: '低级内丹',
  内丹: '低级内丹',
  neidan: '低级内丹',
  法宝: '法宝',
  法宝精华: '法宝',
  fabao: '法宝',
};

const CATEGORY_DISPLAY_NAMES: Record<StallCategoryName, string> = {
  低级兽诀: '低级兽诀',
  低级内丹: '低级内丹',
  法宝: '法宝精华',
};

// Canonical 102 items (mirrors tools/stall-monitor/src/stall_monitor/catalog.py)
const LOW_SHOUJUE_ITEMS: readonly string[] = [
  '必杀',
  '连击',
  '强力',
  '突进',
  '偷袭',
  '法术暴击',
  '法术连击',
  '法术波动',
  '魔之心',
  '会心',
  '冥思',
  '吸血',
  '再生',
  '神佑复生',
  '招架',
  '反震',
  '神迹',
  '反击',
  '敏捷',
  '防御',
  '固法',
  '幸运',
  '迟钝',
  '雷属性吸收',
  '土属性吸收',
  '水属性吸收',
  '火属性吸收',
  '鬼魂',
  '驱鬼',
  '永恒',
  '精神集中',
  '雷击',
  '落岩',
  '水攻',
  '烈火',
  '隐身',
  '感知',
  '强壮',
  '毒',
  '协力',
  '跃进',
  '法术跃进',
  '先发',
  '法术招架',
  '协防',
];

const LOW_NEIDAN_ITEMS: readonly string[] = [
  '迅敏',
  '狂怒',
  '阴伤',
  '连环',
  '勘破',
  '无畏',
  '愤恨',
  '奇袭',
  '焦渴',
  '静岳',
  '擅咒',
  '灵光',
  '灵身',
  '狙刺',
  '圣洁',
  '顺势',
  '矫健',
  '御法',
  '坚甲',
  '慧心',
  '自然',
  '护佑',
  '了然',
];

const FABAO_JINGHUA_ITEMS: readonly string[] = [
  '碧玉葫芦·精华',
  '飞剑·精华',
  '风袋·精华',
  '附灵玉·精华',
  '九黎战鼓·精华',
  '盘龙壁·精华',
  '神行飞剑·精华',
  '汇灵盏·精华',
  '八阵旗·精华',
  '琉璃罩·精华',
  '九梵清莲·精华',
  '金甲仙衣·精华',
  '无相灵印·精华',
  '落雨金钱·精华',
  '招魂幡·精华',
  '醒神笔·精华',
  '两仪灵鼓·精华',
  '降魔斗篷·精华',
  '七宝玲珑灯·精华',
  '乾坤玄火塔·精华',
  '苍白纸人·精华',
  '无尘扇·精华',
  '无魂傀儡·精华',
  '番天印·精华',
  '惊魂铃·精华',
  '混元伞·精华',
  '捆仙绳·精华',
  '暴雨梨花·精华',
  '通灵号·精华',
  '无量经·精华',
  '安魂咒·精华',
  '玄武甲·精华',
  '朱雀盾·精华',
  '清心咒·精华',
];

const CANONICAL_CATALOG_CATEGORIES: readonly StallCatalogCategory[] = [
  {
    key: '低级兽诀',
    displayName: '低级兽诀',
    isStackable: false,
    items: [...LOW_SHOUJUE_ITEMS],
  },
  {
    key: '低级内丹',
    displayName: '低级内丹',
    isStackable: false,
    items: [...LOW_NEIDAN_ITEMS],
  },
  {
    key: '法宝',
    displayName: '法宝精华',
    isStackable: true,
    items: [...FABAO_JINGHUA_ITEMS],
  },
];

export const SQUAD_ACCOUNT_DEFAULTS: Record<
  SquadSlotNumber,
  StallInventoryAccountMeta
> = {
  1: {
    slot: 1,
    speedLabel: '一速',
    roleLabel: '封系',
    sect: '女儿村',
    shortSect: '女儿村',
    characterName: '长孙静',
    shortLabel: '1速女儿',
    displayName: '一速（封系）· 女儿村 长孙静',
  },
  2: {
    slot: 2,
    speedLabel: '二速',
    roleLabel: '辅助',
    sect: '阴曹地府',
    shortSect: '地府',
    characterName: '喵千岁',
    shortLabel: '2速地府',
    displayName: '二速（辅助）· 地府 喵千岁',
  },
  3: {
    slot: 3,
    speedLabel: '三速',
    roleLabel: '治疗',
    sect: '普陀山',
    shortSect: '普陀山',
    characterName: '神天兵',
    shortLabel: '3速普陀',
    displayName: '三速（治疗）· 普陀山 神天兵',
  },
  4: {
    slot: 4,
    speedLabel: '四速',
    roleLabel: '物理',
    sect: '花果山',
    shortSect: '花果山',
    characterName: '龙太子',
    shortLabel: '4速花果',
    displayName: '四速（物理）· 花果山 龙太子',
  },
  5: {
    slot: 5,
    speedLabel: '五速',
    roleLabel: '法系',
    sect: '魔王寨',
    shortSect: '魔王',
    characterName: '巨魔王',
    shortLabel: '5速魔王',
    displayName: '五速（法系）· 魔王 巨魔王',
  },
};

function compactItemKey(text: string): string {
  return text
    .trim()
    .replace(/兽决/g, '兽诀')
    .replace(/[\s·•・‧.。\-_]+/g, '');
}

const CANONICAL_ITEM_LOOKUP: Record<
  StallCategoryName,
  { compact: Map<string, string>; base: Map<string, string> }
> = {
  低级兽诀: { compact: new Map(), base: new Map() },
  低级内丹: { compact: new Map(), base: new Map() },
  法宝: { compact: new Map(), base: new Map() },
};

for (const catSpec of CANONICAL_CATALOG_CATEGORIES) {
  const bucket = CANONICAL_ITEM_LOOKUP[catSpec.key];
  for (const item of catSpec.items) {
    bucket.compact.set(compactItemKey(item), item);
    if (catSpec.key === '法宝' && item.endsWith('·精华')) {
      bucket.base.set(compactItemKey(item.slice(0, -3)), item);
    }
  }
}

export function normalizeStallCategory(raw: unknown): StallCategoryName | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/[\s>〉》›»]+/g, '');
  if (!cleaned) return null;
  return (
    CATEGORY_ALIASES[cleaned] ??
    CATEGORY_ALIASES[cleaned.toLowerCase()] ??
    null
  );
}

export function normalizeStallItemName(
  category: StallCategoryName,
  rawItemName: string,
): string {
  const trimmed = String(rawItemName ?? '')
    .trim()
    .replace(/兽决/g, '兽诀')
    .replace(/[\s·•・‧.。\-_]+/g, '·')
    .replace(/^·+|·+$/g, '');
  if (!trimmed) return '';
  const ck = compactItemKey(trimmed);
  const bucket = CANONICAL_ITEM_LOOKUP[category];
  const exact = bucket.compact.get(ck);
  if (exact) return exact;
  if (category === '法宝') {
    const baseMatch = bucket.base.get(ck);
    if (baseMatch) return baseMatch;
  }
  return trimmed;
}

export function getCanonicalStallCatalog(): StallCatalogDto {
  const categories = CANONICAL_CATALOG_CATEGORIES.map((c) => ({
    key: c.key,
    displayName: c.displayName,
    isStackable: c.isStackable,
    items: [...c.items],
  }));
  const totalItems = categories.reduce((sum, c) => sum + c.items.length, 0);
  return {
    totalItems,
    categories,
  };
}

const VALID_BARK_LEVELS: readonly BarkNotificationLevel[] = [
  'active',
  'timeSensitive',
  'passive',
  'critical',
];

const PYTHON_CANDIDATES: readonly string[] = [
  '/Library/Frameworks/Python.framework/Versions/Current/bin/python3',
  '/opt/homebrew/bin/python3',
  '/usr/local/bin/python3',
  '/usr/bin/python3',
];

const EXTRA_MACOS_PATHS: readonly string[] = [
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/Library/Frameworks/Python.framework/Versions/Current/bin',
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
];

const PRIVACY_URLS: Record<'screen_recording' | 'accessibility', string> = {
  screen_recording:
    'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  accessibility:
    'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
};

// ============================================================================
// Electron Runtime Helper (Safe in Plain Node / Vitest)
// ============================================================================

interface LazyElectronRuntime {
  app?: { getAppPath(): string };
  shell?: { openExternal(url: string): Promise<void> };
}

function resolveElectronRuntime(): LazyElectronRuntime | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require('electron') as unknown;
    if (mod && typeof mod === 'object') {
      return mod as LazyElectronRuntime;
    }
    return null;
  } catch {
    return null;
  }
}

// ============================================================================
// Path & Python Resolution Helpers
// ============================================================================

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveStallMonitorBaseDir(options?: {
  baseDir?: string;
  appPath?: string;
  resourcesPath?: string;
}): string {
  if (options?.baseDir && options.baseDir.trim().length > 0) {
    return path.resolve(options.baseDir.trim());
  }

  const envDir = process.env.MHXY_STALL_MONITOR_DIR?.trim();
  if (envDir) {
    return path.resolve(envDir);
  }

  const electronRt = resolveElectronRuntime();
  let appPath = options?.appPath;
  if (!appPath) {
    try {
      appPath = electronRt?.app?.getAppPath();
    } catch {
      appPath = undefined;
    }
  }
  const resolvedAppPath = appPath || process.cwd();
  const devCandidate = path.resolve(resolvedAppPath, 'tools/stall-monitor');
  if (
    fs.existsSync(path.join(devCandidate, 'src', 'stall_monitor')) ||
    fs.existsSync(devCandidate)
  ) {
    return devCandidate;
  }

  const resourcesPath =
    options?.resourcesPath ??
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    const resCandidate = path.join(resourcesPath, 'tools/stall-monitor');
    if (fs.existsSync(resCandidate)) {
      return resCandidate;
    }
  }

  return devCandidate;
}

export function resolvePythonExecutable(overrideBin?: string): string {
  if (overrideBin && overrideBin.trim().length > 0) {
    return overrideBin.trim();
  }

  const envPython = process.env.MHXY_PYTHON?.trim();
  if (envPython) {
    return envPython;
  }

  for (const candidate of PYTHON_CANDIDATES) {
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }

  return 'python3';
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

// ============================================================================
// Default Subprocess Runner
// ============================================================================

export function defaultRunStallMonitorCommand(
  req: StallMonitorCommandRequest,
): Promise<StallMonitorCommandResult> {
  return new Promise<StallMonitorCommandResult>((resolve, reject) => {
    const child = spawn(
      req.pythonBin,
      ['-u', '-m', 'stall_monitor', ...req.args],
      {
        cwd: req.cwd,
        env: req.env,
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    let stdoutAll = '';
    let stderrAll = '';
    let stdoutBuf = '';
    let stderrBuf = '';
    let aborted = false;
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
      if (req.signal) {
        req.signal.removeEventListener('abort', onAbort);
      }
    };

    const onAbort = () => {
      if (aborted) return;
      aborted = true;
      try {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGTERM');
        }
      } catch {
        // ignore if already exited
      }
      killTimer = setTimeout(() => {
        try {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill('SIGKILL');
          }
        } catch {
          // ignore if already exited
        }
      }, SIGKILL_GRACE_MS);
      killTimer.unref?.();
    };

    if (req.signal) {
      if (req.signal.aborted) {
        onAbort();
      } else {
        req.signal.addEventListener('abort', onAbort, { once: true });
      }
    }

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
      stdoutAll += chunk;
      if (req.onStdoutLine) {
        stdoutBuf += chunk;
        const lines = stdoutBuf.split(/\r?\n/);
        stdoutBuf = lines.pop() ?? '';
        for (const line of lines) {
          req.onStdoutLine(line);
        }
      }
    });

    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      stderrAll += chunk;
      if (req.onStderrLine) {
        stderrBuf += chunk;
        const lines = stderrBuf.split(/\r?\n/);
        stderrBuf = lines.pop() ?? '';
        for (const line of lines) {
          req.onStderrLine(line);
        }
      }
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        new Error(
          `启动 Python 失败 (${req.pythonBin}): ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    });

    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (req.onStdoutLine && stdoutBuf.length > 0) {
        req.onStdoutLine(stdoutBuf);
      }
      if (req.onStderrLine && stderrBuf.length > 0) {
        req.onStderrLine(stderrBuf);
      }
      resolve({
        exitCode: code,
        signal,
        stdout: stdoutAll,
        stderr: stderrAll,
        aborted,
      });
    });
  });
}

// ============================================================================
// Pure Conversion, Validation & Parsing Helpers
// ============================================================================

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asOptionalString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const s = String(item ?? '').trim();
    if (s.length > 0 && !seen.has(s)) {
      out.push(s);
      seen.add(s);
    }
  }
  return out;
}

function toFiniteNumber(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function clampIntervalMinutes(value: number): number {
  if (!Number.isFinite(value)) {
    throw new Error('轮询间隔 intervalMinutes 必须是有效数字');
  }
  return Math.min(
    MAX_INTERVAL_MINUTES,
    Math.max(MIN_INTERVAL_MINUTES, Math.round(value)),
  );
}

function normalizeCategories(raw: unknown): StallCategoryName[] {
  if (!Array.isArray(raw)) {
    return [...VALID_CATEGORIES];
  }
  const out: StallCategoryName[] = [];
  const seen = new Set<StallCategoryName>();
  for (const item of raw) {
    const mapped = normalizeStallCategory(item);
    if (mapped && !seen.has(mapped)) {
      out.push(mapped);
      seen.add(mapped);
    }
  }
  return out;
}

function normalizeBarkLevel(raw: unknown): BarkNotificationLevel {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if ((VALID_BARK_LEVELS as readonly string[]).includes(s)) {
    return s as BarkNotificationLevel;
  }
  return 'active';
}

function buildDefaultRawConfig(): JsonRecord {
  return {
    window: {
      bundle_id: 'com.netease.my',
      owner_fallback: '梦幻西游',
      activate_wait_ms: 450,
      restore_previous_app: true,
    },
    scan: {
      interval_seconds: DEFAULT_INTERVAL_MINUTES * 60,
      enabled_categories: [...VALID_CATEGORIES],
      include_items: [],
      exclude_items: ['法宝碎片'],
      notify_on_empty: false,
      notify_only_when_inventory_matches: false,
      exception_alert_cooldown_minutes: 120,
    },
    notifications: {
      timeout_seconds: 12,
      title_prefix: DEFAULT_TITLE_PREFIX,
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
        url: '',
        attach_dashboard_url: true,
      },
    },
    github_sync: {
      enabled: false,
      remote_url: '',
      branch: 'live-data',
      snapshot_path: 'snapshot.json',
      dashboard_url: '',
      auto_sync_after_scan: true,
      auto_sync_on_inventory_change: true,
      keep_history: false,
      timeout_seconds: 30,
    },
  };
}

function cloneJson<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj)) as T;
}

function sanitizeTemplatePlaceholders(raw: JsonRecord): JsonRecord {
  const cloned = cloneJson(raw);
  const notifs = isRecord(cloned.notifications) ? cloned.notifications : null;
  const bark = notifs && isRecord(notifs.bark) ? notifs.bark : null;
  if (bark && bark.device_key === 'YOUR_BARK_DEVICE_KEY') {
    bark.device_key = '';
  }
  return cloned;
}

function readRawConfigTemplate(
  baseDir: string,
  configPath: string,
): { raw: JsonRecord; fromDisk: boolean } {
  if (fs.existsSync(configPath)) {
    const content = fs.readFileSync(configPath, 'utf8');
    const parsed: unknown = JSON.parse(content);
    if (!isRecord(parsed)) {
      throw new Error(`配置文件根节点必须是 JSON 对象: ${configPath}`);
    }
    return { raw: parsed, fromDisk: true };
  }

  const examplePath = path.join(baseDir, 'config.example.json');
  if (fs.existsSync(examplePath)) {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(examplePath, 'utf8'));
      if (isRecord(parsed)) {
        return { raw: sanitizeTemplatePlaceholders(parsed), fromDisk: false };
      }
    } catch {
      // fall back to built-in defaults
    }
  }

  return { raw: buildDefaultRawConfig(), fromDisk: false };
}

function rawConfigToDto(
  raw: JsonRecord,
  configPath: string,
): StallMonitorConfigDto {
  const win = isRecord(raw.window) ? raw.window : {};
  const scan = isRecord(raw.scan) ? raw.scan : {};
  const notifs = isRecord(raw.notifications) ? raw.notifications : {};
  const macos = isRecord(notifs.macos) ? notifs.macos : {};
  const bark = isRecord(notifs.bark) ? notifs.bark : {};
  const ghSync = isRecord(raw.github_sync) ? raw.github_sync : {};

  const intervalSeconds = toFiniteNumber(
    scan.interval_seconds,
    DEFAULT_INTERVAL_MINUTES * 60,
  );
  const intervalMinutes = clampIntervalMinutes(intervalSeconds / 60);

  const barkDto: StallMonitorBarkConfig = {
    enabled: Boolean(bark.enabled ?? false),
    serverUrl:
      typeof bark.server_url === 'string' && bark.server_url.trim().length > 0
        ? bark.server_url.trim()
        : 'https://api.day.app',
    deviceKey: typeof bark.device_key === 'string' ? bark.device_key : '',
    deviceKeys: asStringArray(bark.device_keys),
    pushUrl: typeof bark.push_url === 'string' ? bark.push_url : '',
    sound: typeof bark.sound === 'string' ? bark.sound : '',
    group:
      typeof bark.group === 'string' && bark.group.trim().length > 0
        ? bark.group.trim()
        : '梦幻摆摊',
    level: normalizeBarkLevel(bark.level),
    url: typeof bark.url === 'string' ? bark.url.trim() : '',
    attachDashboardUrl:
      bark.attach_dashboard_url !== undefined
        ? Boolean(bark.attach_dashboard_url)
        : true,
  };

  const githubSyncDto: StallMonitorGitHubSyncConfig = {
    enabled: Boolean(ghSync.enabled ?? false),
    remoteUrl:
      typeof ghSync.remote_url === 'string' ? ghSync.remote_url.trim() : '',
    branch:
      typeof ghSync.branch === 'string' && ghSync.branch.trim().length > 0
        ? ghSync.branch.trim()
        : 'live-data',
    snapshotPath:
      typeof ghSync.snapshot_path === 'string' &&
      ghSync.snapshot_path.trim().length > 0
        ? ghSync.snapshot_path.trim()
        : 'snapshot.json',
    dashboardUrl:
      typeof ghSync.dashboard_url === 'string'
        ? ghSync.dashboard_url.trim()
        : '',
    autoSyncAfterScan:
      ghSync.auto_sync_after_scan !== undefined
        ? Boolean(ghSync.auto_sync_after_scan)
        : true,
    autoSyncOnInventoryChange:
      ghSync.auto_sync_on_inventory_change !== undefined
        ? Boolean(ghSync.auto_sync_on_inventory_change)
        : true,
    keepHistory: Boolean(ghSync.keep_history ?? false),
  };

  return {
    configPath,
    intervalMinutes,
    enabledCategories: normalizeCategories(scan.enabled_categories),
    includeItems: asStringArray(scan.include_items),
    excludeItems:
      scan.exclude_items !== undefined
        ? asStringArray(scan.exclude_items)
        : ['法宝碎片'],
    notifyOnEmpty: Boolean(scan.notify_on_empty ?? false),
    notifyOnlyWhenInventoryMatches: Boolean(
      scan.notify_only_when_inventory_matches ?? false,
    ),
    restorePreviousApp:
      win.restore_previous_app !== undefined
        ? Boolean(win.restore_previous_app)
        : true,
    exceptionAlertCooldownMinutes: Math.max(
      0,
      Math.round(toFiniteNumber(scan.exception_alert_cooldown_minutes, 120)),
    ),
    titlePrefix:
      typeof notifs.title_prefix === 'string' &&
      notifs.title_prefix.trim().length > 0
        ? notifs.title_prefix.trim()
        : DEFAULT_TITLE_PREFIX,
    macosNotifyEnabled:
      macos.enabled !== undefined ? Boolean(macos.enabled) : true,
    macosSound: typeof macos.sound === 'string' ? macos.sound : 'Glass',
    bark: barkDto,
    githubSync: githubSyncDto,
  };
}

function applyPatchToRawConfig(
  raw: JsonRecord,
  patch: StallMonitorConfigPatch,
): JsonRecord {
  const next = cloneJson(raw);

  const win: JsonRecord = isRecord(next.window) ? next.window : {};
  const scan: JsonRecord = isRecord(next.scan) ? next.scan : {};
  const notifs: JsonRecord = isRecord(next.notifications)
    ? next.notifications
    : {};
  const macos: JsonRecord = isRecord(notifs.macos) ? notifs.macos : {};
  const bark: JsonRecord = isRecord(notifs.bark) ? notifs.bark : {};

  next.window = win;
  next.scan = scan;
  next.notifications = notifs;
  notifs.macos = macos;
  notifs.bark = bark;

  if (patch.intervalMinutes !== undefined) {
    const clamped = clampIntervalMinutes(patch.intervalMinutes);
    scan.interval_seconds = Math.round(clamped * 60);
  }
  if (patch.enabledCategories !== undefined) {
    scan.enabled_categories = normalizeCategories(patch.enabledCategories);
  }
  if (patch.includeItems !== undefined) {
    scan.include_items = asStringArray(patch.includeItems);
  }
  if (patch.excludeItems !== undefined) {
    scan.exclude_items = asStringArray(patch.excludeItems);
  }
  if (patch.notifyOnEmpty !== undefined) {
    scan.notify_on_empty = Boolean(patch.notifyOnEmpty);
  }
  if (patch.notifyOnlyWhenInventoryMatches !== undefined) {
    scan.notify_only_when_inventory_matches = Boolean(
      patch.notifyOnlyWhenInventoryMatches,
    );
  }
  if (patch.restorePreviousApp !== undefined) {
    win.restore_previous_app = Boolean(patch.restorePreviousApp);
  }
  if (patch.exceptionAlertCooldownMinutes !== undefined) {
    if (!Number.isFinite(patch.exceptionAlertCooldownMinutes)) {
      throw new Error('exceptionAlertCooldownMinutes 必须是有效数字');
    }
    scan.exception_alert_cooldown_minutes = Math.max(
      0,
      Math.round(patch.exceptionAlertCooldownMinutes),
    );
  }
  if (patch.titlePrefix !== undefined) {
    const trimmed = String(patch.titlePrefix).trim();
    notifs.title_prefix = trimmed.length > 0 ? trimmed : DEFAULT_TITLE_PREFIX;
  }
  if (patch.macosNotifyEnabled !== undefined) {
    macos.enabled = Boolean(patch.macosNotifyEnabled);
  }
  if (patch.macosSound !== undefined) {
    macos.sound = String(patch.macosSound);
  }
  if (patch.bark !== undefined) {
    if (patch.bark.enabled !== undefined) {
      bark.enabled = Boolean(patch.bark.enabled);
    }
    if (patch.bark.serverUrl !== undefined) {
      const trimmed = String(patch.bark.serverUrl).trim();
      bark.server_url = trimmed.length > 0 ? trimmed : 'https://api.day.app';
    }
    if (patch.bark.deviceKey !== undefined) {
      bark.device_key = String(patch.bark.deviceKey).trim();
    }
    if (patch.bark.deviceKeys !== undefined) {
      bark.device_keys = asStringArray(patch.bark.deviceKeys);
    }
    if (patch.bark.pushUrl !== undefined) {
      bark.push_url = String(patch.bark.pushUrl).trim();
    }
    if (patch.bark.sound !== undefined) {
      bark.sound = String(patch.bark.sound).trim();
    }
    if (patch.bark.group !== undefined) {
      bark.group = String(patch.bark.group).trim();
    }
    if (patch.bark.level !== undefined) {
      bark.level = normalizeBarkLevel(patch.bark.level);
    }
    if (patch.bark.url !== undefined) {
      bark.url = String(patch.bark.url).trim();
    }
    if (patch.bark.attachDashboardUrl !== undefined) {
      bark.attach_dashboard_url = Boolean(patch.bark.attachDashboardUrl);
    }
  }

  if (patch.githubSync !== undefined) {
    const ghSync: JsonRecord = isRecord(next.github_sync)
      ? next.github_sync
      : {};
    next.github_sync = ghSync;

    if (patch.githubSync.enabled !== undefined) {
      ghSync.enabled = Boolean(patch.githubSync.enabled);
    }
    if (patch.githubSync.remoteUrl !== undefined) {
      ghSync.remote_url = String(patch.githubSync.remoteUrl).trim();
    }
    if (patch.githubSync.branch !== undefined) {
      const trimmed = String(patch.githubSync.branch).trim();
      ghSync.branch = trimmed.length > 0 ? trimmed : 'live-data';
    }
    if (patch.githubSync.snapshotPath !== undefined) {
      const trimmed = String(patch.githubSync.snapshotPath).trim();
      ghSync.snapshot_path = trimmed.length > 0 ? trimmed : 'snapshot.json';
    }
    if (patch.githubSync.dashboardUrl !== undefined) {
      ghSync.dashboard_url = String(patch.githubSync.dashboardUrl).trim();
    }
    if (patch.githubSync.autoSyncAfterScan !== undefined) {
      ghSync.auto_sync_after_scan = Boolean(patch.githubSync.autoSyncAfterScan);
    }
    if (patch.githubSync.autoSyncOnInventoryChange !== undefined) {
      ghSync.auto_sync_on_inventory_change = Boolean(
        patch.githubSync.autoSyncOnInventoryChange,
      );
    }
    if (patch.githubSync.keepHistory !== undefined) {
      ghSync.keep_history = Boolean(patch.githubSync.keepHistory);
    }
  }

  return next;
}

function writeJsonAtomic(filePath: string, data: JsonRecord): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const payload = `${JSON.stringify(data, null, 2)}\n`;
  try {
    fs.writeFileSync(tmpPath, payload, 'utf8');
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    throw err;
  }
}

export function extractJsonFromStdout(stdout: string): unknown | null {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // Try isolating JSON payload if stray text surrounds it
  }

  const firstObj = trimmed.indexOf('{');
  const firstArr = trimmed.indexOf('[');
  let start = -1;
  let endChar = '}';
  if (firstObj !== -1 && (firstArr === -1 || firstObj < firstArr)) {
    start = firstObj;
    endChar = '}';
  } else if (firstArr !== -1) {
    start = firstArr;
    endChar = ']';
  }
  if (start === -1) return null;

  const end = trimmed.lastIndexOf(endChar);
  if (end <= start) return null;

  try {
    return JSON.parse(trimmed.slice(start, end + 1));
  } catch {
    return null;
  }
}

function mapChannelDelivery(raw: unknown): StallChannelDelivery {
  const rec = isRecord(raw) ? raw : {};
  const detail = asOptionalString(rec.detail);
  const error = asOptionalString(rec.error);
  const rawStatusCode =
    rec.status_code !== undefined ? rec.status_code : rec.statusCode;

  return {
    channel: String(rec.channel ?? 'unknown'),
    ok: Boolean(rec.ok),
    statusCode:
      typeof rawStatusCode === 'number' && Number.isFinite(rawStatusCode)
        ? rawStatusCode
        : rawStatusCode === null
          ? null
          : undefined,
    ...(detail ? { detail } : {}),
    ...(error ? { error } : {}),
  };
}

function mapVacancyHit(
  raw: unknown,
  statusTagOverrides?: Map<string, boolean>,
): StallVacancyHit {
  const rec = isRecord(raw) ? raw : {};
  const category = String(rec.category ?? '');
  const itemName = String(rec.item_name ?? rec.itemName ?? '');

  let isNew: boolean | undefined;
  if (typeof rec.is_new === 'boolean') {
    isNew = rec.is_new;
  } else if (typeof rec.isNew === 'boolean') {
    isNew = rec.isNew;
  } else if (typeof rec.status_tag === 'string') {
    isNew = rec.status_tag.includes('新增');
  } else if (statusTagOverrides) {
    const key = `${category}::${itemName}`;
    if (statusTagOverrides.has(key)) {
      isNew = statusTagOverrides.get(key);
    }
  }

  const prices = Array.isArray(rec.prices)
    ? rec.prices.filter(
        (p): p is number => typeof p === 'number' && Number.isFinite(p),
      )
    : [];

  return {
    category,
    itemName,
    isVacant:
      rec.is_vacant !== undefined
        ? Boolean(rec.is_vacant)
        : rec.isVacant !== undefined
          ? Boolean(rec.isVacant)
          : true,
    occupiedSlots: toFiniteNumber(rec.occupied_slots ?? rec.occupiedSlots, 0),
    emptySlots: toFiniteNumber(rec.empty_slots ?? rec.emptySlots, 0),
    paginationText: String(rec.pagination_text ?? rec.paginationText ?? ''),
    minPrice: toNullableNumber(rec.min_price ?? rec.minPrice),
    maxPrice: toNullableNumber(rec.max_price ?? rec.maxPrice),
    prices,
    ...(isNew !== undefined ? { isNew } : {}),
  };
}

function mapLatestResult(
  raw: JsonRecord,
  statusTagOverrides?: Map<string, boolean>,
): StallMonitorLatestResult {
  const rawStatus = String(raw.status ?? 'error');
  let status: StallMonitorLatestResult['status'];
  if (rawStatus === 'ok' || rawStatus === 'dry_run') {
    status = 'ok';
  } else if (rawStatus === 'skipped_locked') {
    status = 'skipped_locked';
  } else if (rawStatus === 'never_run') {
    status = 'never_run';
  } else {
    status = 'error';
  }

  const rawVacancies = Array.isArray(raw.vacancies) ? raw.vacancies : [];
  const vacancies = rawVacancies.map((v) =>
    mapVacancyHit(v, statusTagOverrides),
  );

  const rawNotifications = Array.isArray(raw.notifications)
    ? raw.notifications
    : Array.isArray(raw.notification_results)
      ? raw.notification_results
      : Array.isArray(raw.notificationResults)
        ? raw.notificationResults
        : [];
  const notificationResults = rawNotifications.map(mapChannelDelivery);

  const scannedAt =
    asOptionalString(raw.finished_at) ??
    asOptionalString(raw.scannedAt) ??
    asOptionalString(raw.started_at) ??
    null;

  const vacantCount = toFiniteNumber(
    raw.vacant_count ?? raw.vacantCount,
    vacancies.length,
  );
  const newCount = toFiniteNumber(
    raw.new_vacant_count ?? raw.new_count ?? raw.newCount,
    vacancies.filter((v) => v.isNew === true).length,
  );

  const errorCode =
    asOptionalString(raw.error_code) ?? asOptionalString(raw.errorCode) ?? null;
  const errorMessage =
    asOptionalString(raw.error_message) ??
    asOptionalString(raw.errorMessage) ??
    null;

  return {
    status,
    scannedAt,
    durationSeconds: toFiniteNumber(
      raw.duration_seconds ?? raw.durationSeconds,
      0,
    ),
    totalScanned: toFiniteNumber(raw.total_scanned ?? raw.totalScanned, 0),
    vacantCount,
    newCount,
    vacancies,
    sellableMatches: [],
    notificationResults,
    errorCode,
    errorMessage,
  };
}

function makeNeverRunResult(): StallMonitorLatestResult {
  return {
    status: 'never_run',
    scannedAt: null,
    durationSeconds: 0,
    totalScanned: 0,
    vacantCount: 0,
    newCount: 0,
    vacancies: [],
    sellableMatches: [],
    notificationResults: [],
    errorCode: null,
    errorMessage: null,
  };
}

// ============================================================================
// Inventory Persistence, Live Cross-Matching & Screenshot Parse Helpers
// ============================================================================

function assertValidSlot(slot: unknown): SquadSlotNumber {
  if (
    typeof slot === 'number' &&
    Number.isInteger(slot) &&
    slot >= 1 &&
    slot <= 5
  ) {
    return slot as SquadSlotNumber;
  }
  throw new Error(`账号槽位必须是 1~5 的整数（收到: ${String(slot)}）`);
}

function assertValidCategory(category: unknown): StallCategoryName {
  const mapped = normalizeStallCategory(category);
  if (!mapped) {
    throw new Error(
      `不支持的摆摊分类: ${String(category)}（支持: 低级兽诀 / 低级内丹 / 法宝）`,
    );
  }
  return mapped;
}

function makeEmptyCategoryMap(): Record<
  StallCategoryName,
  Record<string, number>
> {
  return {
    低级兽诀: {},
    低级内丹: {},
    法宝: {},
  };
}

function computeAccountStats(
  items: Record<StallCategoryName, Record<string, number>>,
): { totalCount: number; distinctItemCount: number } {
  let totalCount = 0;
  let distinctItemCount = 0;
  for (const cat of VALID_CATEGORIES) {
    const bucket = items[cat] ?? {};
    for (const qty of Object.values(bucket)) {
      if (typeof qty === 'number' && Number.isFinite(qty) && qty > 0) {
        totalCount += Math.round(qty);
        distinctItemCount += 1;
      }
    }
  }
  return { totalCount, distinctItemCount };
}

function buildAccountFromRaw(
  slot: SquadSlotNumber,
  rawAcc?: JsonRecord,
): StallInventoryAccount {
  const defaults = SQUAD_ACCOUNT_DEFAULTS[slot];
  const items = makeEmptyCategoryMap();

  const rawItems = rawAcc && isRecord(rawAcc.items) ? rawAcc.items : {};
  for (const [rawCat, rawBucket] of Object.entries(rawItems)) {
    const cat = normalizeStallCategory(rawCat);
    if (!cat || !isRecord(rawBucket)) continue;
    for (const [rawItemName, rawQty] of Object.entries(rawBucket)) {
      const qty = Math.round(toFiniteNumber(rawQty, 0));
      if (qty <= 0) continue;
      const itemName = normalizeStallItemName(cat, rawItemName);
      if (!itemName) continue;
      items[cat][itemName] = (items[cat][itemName] ?? 0) + qty;
    }
  }

  const { totalCount, distinctItemCount } = computeAccountStats(items);
  const updatedAt =
    asOptionalString(rawAcc?.updated_at) ??
    asOptionalString(rawAcc?.updatedAt) ??
    null;

  return {
    slot,
    speedLabel:
      asOptionalString(rawAcc?.speed_label ?? rawAcc?.speedLabel) ??
      defaults.speedLabel,
    roleLabel:
      asOptionalString(rawAcc?.role_label ?? rawAcc?.roleLabel) ??
      defaults.roleLabel,
    sect: asOptionalString(rawAcc?.sect) ?? defaults.sect,
    shortSect:
      asOptionalString(rawAcc?.short_sect ?? rawAcc?.shortSect) ??
      defaults.shortSect,
    characterName:
      asOptionalString(rawAcc?.character_name ?? rawAcc?.characterName) ??
      defaults.characterName,
    shortLabel:
      asOptionalString(rawAcc?.short_label ?? rawAcc?.shortLabel) ??
      defaults.shortLabel,
    displayName:
      asOptionalString(rawAcc?.display_name ?? rawAcc?.displayName) ??
      defaults.displayName,
    updatedAt,
    items,
    totalCount,
    distinctItemCount,
  };
}

function buildDefaultInventoryState(inventoryPath: string): StallInventoryState {
  const accounts = {} as Record<SquadSlotNumber, StallInventoryAccount>;
  for (const slot of SQUAD_SLOTS) {
    accounts[slot] = buildAccountFromRaw(slot);
  }
  return {
    inventoryPath,
    version: 1,
    updatedAt: null,
    totalItems: 0,
    accounts,
  };
}

function readInventoryState(inventoryPath: string): StallInventoryState {
  if (!fs.existsSync(inventoryPath)) {
    return buildDefaultInventoryState(inventoryPath);
  }

  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(inventoryPath, 'utf8'));
    if (!isRecord(parsed)) {
      return buildDefaultInventoryState(inventoryPath);
    }

    const rawAccountsBySlot = new Map<SquadSlotNumber, JsonRecord>();
    if (isRecord(parsed.accounts)) {
      for (const [key, val] of Object.entries(parsed.accounts)) {
        if (!isRecord(val)) continue;
        const slotNum = Number(val.slot ?? key);
        if (Number.isInteger(slotNum) && slotNum >= 1 && slotNum <= 5) {
          rawAccountsBySlot.set(slotNum as SquadSlotNumber, val);
        }
      }
    } else if (Array.isArray(parsed.accounts)) {
      for (const entry of parsed.accounts) {
        if (!isRecord(entry)) continue;
        const slotNum = Number(entry.slot);
        if (Number.isInteger(slotNum) && slotNum >= 1 && slotNum <= 5) {
          rawAccountsBySlot.set(slotNum as SquadSlotNumber, entry);
        }
      }
    }

    const accounts = {} as Record<SquadSlotNumber, StallInventoryAccount>;
    let totalItems = 0;
    for (const slot of SQUAD_SLOTS) {
      const account = buildAccountFromRaw(slot, rawAccountsBySlot.get(slot));
      accounts[slot] = account;
      totalItems += account.totalCount;
    }

    return {
      inventoryPath,
      version: Math.max(1, Math.round(toFiniteNumber(parsed.version, 1))),
      updatedAt:
        asOptionalString(parsed.updated_at) ??
        asOptionalString(parsed.updatedAt) ??
        null,
      totalItems,
      accounts,
    };
  } catch {
    return buildDefaultInventoryState(inventoryPath);
  }
}

function serializeInventoryForDisk(state: StallInventoryState): JsonRecord {
  const accountsRaw: Record<string, JsonRecord> = {};
  for (const slot of SQUAD_SLOTS) {
    const acc = state.accounts[slot];
    const cleanedItems: Record<StallCategoryName, Record<string, number>> = {
      低级兽诀: {},
      低级内丹: {},
      法宝: {},
    };
    for (const cat of VALID_CATEGORIES) {
      const bucket = acc.items[cat] ?? {};
      for (const [name, rawQty] of Object.entries(bucket)) {
        const qty = Math.round(toFiniteNumber(rawQty, 0));
        if (qty > 0 && name.trim().length > 0) {
          cleanedItems[cat][name] = qty;
        }
      }
    }

    accountsRaw[String(slot)] = {
      slot,
      speed_label: acc.speedLabel,
      role_label: acc.roleLabel,
      sect: acc.sect,
      short_sect: acc.shortSect,
      character_name: acc.characterName,
      short_label: acc.shortLabel,
      display_name: acc.displayName,
      updated_at: acc.updatedAt,
      items: cleanedItems,
    };
  }

  return {
    version: state.version || 1,
    updated_at: state.updatedAt,
    accounts: accountsRaw,
  };
}

function recalcInventoryTotals(state: StallInventoryState): StallInventoryState {
  let totalItems = 0;
  for (const slot of SQUAD_SLOTS) {
    const acc = state.accounts[slot];
    const stats = computeAccountStats(acc.items);
    acc.totalCount = stats.totalCount;
    acc.distinctItemCount = stats.distinctItemCount;
    totalItems += stats.totalCount;
  }
  state.totalItems = totalItems;
  return state;
}

export function computeSellableMatches(
  vacancies: readonly StallVacancyHit[],
  inventory: StallInventoryState,
): StallSellableMatch[] {
  if (!vacancies || vacancies.length === 0) return [];

  const matches: StallSellableMatch[] = [];
  const seenKeys = new Set<string>();

  for (const vacancy of vacancies) {
    if (vacancy.isVacant === false) continue;
    const normCat = normalizeStallCategory(vacancy.category);
    if (!normCat) continue;
    const normItem = normalizeStallItemName(normCat, vacancy.itemName);
    if (!normItem) continue;

    const dedupeKey = `${normCat}::${normItem}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const holders: StallSellableHolder[] = [];
    for (const slot of SQUAD_SLOTS) {
      const acc = inventory.accounts[slot];
      if (!acc) continue;
      const bucket = acc.items[normCat];
      if (!bucket) continue;

      let qty = 0;
      if (typeof bucket[normItem] === 'number' && bucket[normItem] > 0) {
        qty = Math.round(bucket[normItem]);
      } else {
        // Fallback scan in case an unnormalized alias key exists in memory
        for (const [k, v] of Object.entries(bucket)) {
          if (
            typeof v === 'number' &&
            v > 0 &&
            normalizeStallItemName(normCat, k) === normItem
          ) {
            qty += Math.round(v);
          }
        }
      }

      if (qty > 0) {
        holders.push({
          slot,
          speedLabel: acc.speedLabel,
          roleLabel: acc.roleLabel,
          sect: acc.sect,
          shortSect: acc.shortSect,
          characterName: acc.characterName,
          shortLabel: acc.shortLabel,
          quantity: qty,
        });
      }
    }

    if (holders.length > 0) {
      const totalOwned = holders.reduce((sum, h) => sum + h.quantity, 0);
      matches.push({
        category: normCat,
        categoryDisplayName: CATEGORY_DISPLAY_NAMES[normCat],
        itemName: normItem,
        ...(vacancy.isNew !== undefined ? { isNew: vacancy.isNew } : {}),
        occupiedSlots: vacancy.occupiedSlots,
        emptySlots: vacancy.emptySlots,
        paginationText: vacancy.paginationText,
        minPrice: vacancy.minPrice,
        maxPrice: vacancy.maxPrice,
        totalOwned,
        holders,
      });
    }
  }

  return matches;
}

export function decodeImageDataUrl(
  imageDataUrl: string,
): { buffer: Buffer; ext: string } | null {
  if (typeof imageDataUrl !== 'string') return null;
  const trimmed = imageDataUrl.trim();
  if (!trimmed) return null;

  let ext = '.png';
  let b64Payload = trimmed;

  const dataUrlMatch = /^data:image\/([a-zA-Z0-9.+-]+);base64,([\s\S]+)$/i.exec(
    trimmed,
  );
  if (dataUrlMatch) {
    const mimeSubtype = dataUrlMatch[1].toLowerCase();
    b64Payload = dataUrlMatch[2];
    if (mimeSubtype === 'jpeg' || mimeSubtype === 'jpg') {
      ext = '.jpg';
    } else if (mimeSubtype === 'webp') {
      ext = '.webp';
    } else if (mimeSubtype === 'heic' || mimeSubtype === 'heif') {
      ext = '.heic';
    } else {
      ext = '.png';
    }
  } else if (trimmed.startsWith('data:')) {
    // Unsupported or non-base64 data URL
    return null;
  }

  const normalizedB64 = b64Payload.replace(/\s+/g, '');
  if (!normalizedB64 || !/^[A-Za-z0-9+/=_-]+$/.test(normalizedB64)) {
    return null;
  }

  const buffer = Buffer.from(normalizedB64, 'base64');
  if (buffer.length === 0) return null;

  if (!dataUrlMatch) {
    // Infer extension from magic header bytes when raw base64 was supplied
    if (
      buffer.length >= 3 &&
      buffer[0] === 0xff &&
      buffer[1] === 0xd8 &&
      buffer[2] === 0xff
    ) {
      ext = '.jpg';
    } else if (
      buffer.length >= 4 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47
    ) {
      ext = '.png';
    }
  }

  return { buffer, ext };
}

function safeUnlink(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore cleanup error
  }
}

function makeFailedParseResult(
  error: string,
  includeBag = false,
): InventoryParseResult {
  return {
    ok: false,
    layoutMode: 'unknown',
    detectedCategory: null,
    includeBag,
    elapsedMs: 0,
    cells: [],
    summary: [],
    stats: {
      totalCellsScanned: 0,
      occupiedCells: 0,
      matchedCells: 0,
      lowConfidenceCells: 0,
      unrecognizedCells: 0,
      ignoredCells: 0,
    },
    warnings: [],
    error,
  };
}

function normalizeCellStatus(raw: unknown): InventoryParsedCellStatus {
  const s = String(raw ?? '').trim();
  if (
    s === 'matched' ||
    s === 'low_confidence' ||
    s === 'unrecognized' ||
    s === 'ignored_non_target'
  ) {
    return s;
  }
  if (s === 'ignored' || s === 'skipped_non_target') {
    return 'ignored_non_target';
  }
  return 'unrecognized';
}

function mapParsedCell(raw: unknown): InventoryParsedCell {
  const rec = isRecord(raw) ? raw : {};
  const rawGrid = String(rec.grid ?? rec.source ?? 'warehouse').trim();
  const grid: InventoryParsedCell['grid'] =
    rawGrid === 'bag'
      ? 'bag'
      : rawGrid === 'cropped' || rawGrid === 'grid'
        ? 'cropped'
        : 'warehouse';

  const category = normalizeStallCategory(rec.category);
  const rawName = asOptionalString(rec.item_name ?? rec.itemName);
  const itemName =
    rawName && category
      ? normalizeStallItemName(category, rawName)
      : rawName ?? null;

  const status = normalizeCellStatus(rec.status);
  const confidence = Math.max(
    0,
    Math.min(1, toFiniteNumber(rec.confidence, 0)),
  );
  const rawCandidates = Array.isArray(rec.candidates) ? rec.candidates : [];
  const candidates: InventoryParseCandidate[] = [];
  for (const c of rawCandidates) {
    if (!isRecord(c)) continue;
    const cCat = normalizeStallCategory(c.category) ?? category;
    const cNameRaw = asOptionalString(c.item_name ?? c.itemName);
    if (!cCat || !cNameRaw) continue;
    const cName = normalizeStallItemName(cCat, cNameRaw);
    if (!cName) continue;
    candidates.push({
      category: cCat,
      itemName: cName,
      confidence: Math.max(0, Math.min(1, toFiniteNumber(c.confidence, 0))),
    });
  }

  const rawOcrText = asOptionalString(rec.raw_ocr_text ?? rec.rawOcrText ?? rec.ocr_text);
  const rawQuantityText = asOptionalString(
    rec.raw_quantity_text ?? rec.rawQuantityText ?? rec.quantity_text,
  );
  const ignoreReason = asOptionalString(
    rec.ignore_reason ?? rec.ignoreReason ?? rec.reason,
  );
  const cropDataUrl = asOptionalString(rec.crop_data_url ?? rec.cropDataUrl);

  return {
    grid,
    row: Math.max(0, Math.round(toFiniteNumber(rec.row, 0))),
    col: Math.max(0, Math.round(toFiniteNumber(rec.col, 0))),
    slotIndex: Math.max(0, Math.round(toFiniteNumber(rec.slot_index ?? rec.slotIndex, 0))),
    occupied: rec.occupied !== undefined ? Boolean(rec.occupied) : true,
    category,
    itemName,
    quantity: Math.max(0, Math.round(toFiniteNumber(rec.quantity, itemName ? 1 : 0))),
    confidence,
    status,
    needsReview:
      rec.needs_review !== undefined
        ? Boolean(rec.needs_review)
        : rec.needsReview !== undefined
          ? Boolean(rec.needsReview)
          : status === 'low_confidence' || status === 'unrecognized',
    ...(rawOcrText ? { rawOcrText } : {}),
    ...(rawQuantityText ? { rawQuantityText } : {}),
    ...(ignoreReason ? { ignoreReason } : {}),
    candidates,
    ...(cropDataUrl ? { cropDataUrl } : {}),
  };
}

function mapParseResult(
  raw: JsonRecord,
  fallbackIncludeBag: boolean,
): InventoryParseResult {
  const rawLayout = String(raw.layout_mode ?? raw.layoutMode ?? raw.layout ?? 'unknown').trim();
  const layoutMode: InventoryParseResult['layoutMode'] =
    rawLayout === 'full_window'
      ? 'full_window'
      : rawLayout === 'cropped_grid' || rawLayout === 'grid_crop'
        ? 'cropped_grid'
        : 'unknown';

  const detectedCategory = normalizeStallCategory(
    raw.detected_category ?? raw.detectedCategory,
  );

  const rawCells = Array.isArray(raw.cells) ? raw.cells : [];
  const cells = rawCells.map(mapParsedCell);

  const rawSummary = Array.isArray(raw.summary)
    ? raw.summary
    : Array.isArray(raw.aggregated_items)
      ? raw.aggregated_items
      : [];

  let summary: InventoryParseSummaryItem[] = [];
  if (rawSummary.length > 0) {
    for (const s of rawSummary) {
      if (!isRecord(s)) continue;
      const cat = normalizeStallCategory(s.category);
      const rawName = asOptionalString(s.item_name ?? s.itemName);
      if (!cat || !rawName) continue;
      const itemName = normalizeStallItemName(cat, rawName);
      const quantity = Math.max(0, Math.round(toFiniteNumber(s.quantity, 0)));
      if (!itemName || quantity <= 0) continue;
      const avgConf = toFiniteNumber(s.avg_confidence ?? s.avgConfidence ?? s.confidence, 0);
      const minConf = toFiniteNumber(s.min_confidence ?? s.minConfidence, avgConf);
      summary.push({
        category: cat,
        itemName,
        quantity,
        slotCount: Math.max(1, Math.round(toFiniteNumber(s.slot_count ?? s.slotCount ?? s.cell_count, 1))),
        minConfidence: Math.max(0, Math.min(1, minConf)),
        avgConfidence: Math.max(0, Math.min(1, avgConf)),
      });
    }
  } else if (cells.length > 0) {
    // Fallback aggregation from matched/low_confidence cells if summary omitted
    const aggMap = new Map<
      string,
      {
        category: StallCategoryName;
        itemName: string;
        quantity: number;
        slotCount: number;
        minConfidence: number;
        sumConfidence: number;
      }
    >();
    for (const cell of cells) {
      if (
        !cell.occupied ||
        !cell.category ||
        !cell.itemName ||
        cell.quantity <= 0 ||
        (cell.status !== 'matched' && cell.status !== 'low_confidence')
      ) {
        continue;
      }
      const key = `${cell.category}::${cell.itemName}`;
      const existing = aggMap.get(key);
      if (existing) {
        existing.quantity += cell.quantity;
        existing.slotCount += 1;
        existing.minConfidence = Math.min(existing.minConfidence, cell.confidence);
        existing.sumConfidence += cell.confidence;
      } else {
        aggMap.set(key, {
          category: cell.category,
          itemName: cell.itemName,
          quantity: cell.quantity,
          slotCount: 1,
          minConfidence: cell.confidence,
          sumConfidence: cell.confidence,
        });
      }
    }
    summary = Array.from(aggMap.values()).map((entry) => ({
      category: entry.category,
      itemName: entry.itemName,
      quantity: entry.quantity,
      slotCount: entry.slotCount,
      minConfidence: entry.minConfidence,
      avgConfidence: Number((entry.sumConfidence / entry.slotCount).toFixed(4)),
    }));
  }

  const rawStats = isRecord(raw.stats) ? raw.stats : {};
  const stats: InventoryParseStats = {
    totalCellsScanned: Math.max(
      0,
      Math.round(
        toFiniteNumber(
          rawStats.total_cells_scanned ?? rawStats.totalCellsScanned,
          cells.length,
        ),
      ),
    ),
    occupiedCells: Math.max(
      0,
      Math.round(
        toFiniteNumber(
          rawStats.occupied_cells ?? rawStats.occupiedCells,
          cells.filter((c) => c.occupied).length,
        ),
      ),
    ),
    matchedCells: Math.max(
      0,
      Math.round(
        toFiniteNumber(
          rawStats.matched_cells ?? rawStats.matchedCells,
          cells.filter((c) => c.status === 'matched').length,
        ),
      ),
    ),
    lowConfidenceCells: Math.max(
      0,
      Math.round(
        toFiniteNumber(
          rawStats.low_confidence_cells ?? rawStats.lowConfidenceCells,
          cells.filter((c) => c.status === 'low_confidence').length,
        ),
      ),
    ),
    unrecognizedCells: Math.max(
      0,
      Math.round(
        toFiniteNumber(
          rawStats.unrecognized_cells ?? rawStats.unrecognizedCells,
          cells.filter((c) => c.status === 'unrecognized').length,
        ),
      ),
    ),
    ignoredCells: Math.max(
      0,
      Math.round(
        toFiniteNumber(
          rawStats.ignored_cells ?? rawStats.ignoredCells,
          cells.filter((c) => c.status === 'ignored_non_target').length,
        ),
      ),
    ),
  };

  const imageWidth = toNullableNumber(raw.image_width ?? raw.imageWidth);
  const imageHeight = toNullableNumber(raw.image_height ?? raw.imageHeight);
  const warehouseTabText = asOptionalString(
    raw.warehouse_tab_text ?? raw.warehouseTabText ?? raw.warehouse_title,
  );
  const paginationText = asOptionalString(
    raw.pagination_text ?? raw.paginationText,
  );
  const errorText = asOptionalString(raw.error ?? raw.error_message);

  return {
    ok: raw.ok !== undefined ? Boolean(raw.ok) : !errorText,
    ...(imageWidth !== null ? { imageWidth } : {}),
    ...(imageHeight !== null ? { imageHeight } : {}),
    layoutMode,
    detectedCategory,
    ...(warehouseTabText ? { warehouseTabText } : {}),
    ...(paginationText ? { paginationText } : {}),
    includeBag:
      raw.include_bag !== undefined
        ? Boolean(raw.include_bag)
        : raw.includeBag !== undefined
          ? Boolean(raw.includeBag)
          : fallbackIncludeBag,
    elapsedMs: Math.max(
      0,
      Math.round(toFiniteNumber(raw.elapsed_ms ?? raw.elapsedMs, 0)),
    ),
    cells,
    summary,
    stats,
    warnings: asStringArray(raw.warnings),
    ...(errorText ? { error: errorText } : {}),
  };
}

function mapDoctorReport(
  raw: JsonRecord,
  exitCode: number | null,
  platform: string,
  fallbackConfigPath: string,
): StallMonitorDoctorReport {
  const perms = isRecord(raw.permissions) ? raw.permissions : {};
  const win = isRecord(raw.window) ? raw.window : {};
  const bounds = isRecord(win.bounds) ? win.bounds : {};
  const scr = isRecord(raw.screen) ? raw.screen : {};

  const screenRecording = Boolean(
    perms.screen_recording ?? perms.screenRecording ?? false,
  );
  const accessibility = Boolean(perms.accessibility ?? false);
  const screenLocked = Boolean(
    perms.screen_locked ?? perms.screenLocked ?? false,
  );

  const width = toNullableNumber(bounds.w ?? bounds.width ?? win.width);
  const height = toNullableNumber(bounds.h ?? bounds.height ?? win.height);
  const pid = toNullableNumber(win.pid);
  const windowId = toNullableNumber(win.window_id ?? win.windowId);
  const onscreen =
    typeof win.is_onscreen === 'boolean'
      ? win.is_onscreen
      : typeof win.onscreen === 'boolean'
        ? win.onscreen
        : undefined;

  const hasScreen = typeof scr.state === 'string' && scr.state.length > 0;
  const isBenfuRaw =
    scr.is_benfu !== undefined ? scr.is_benfu : scr.isBenfu;
  const isBenfu =
    typeof isBenfuRaw === 'boolean'
      ? isBenfuRaw
      : isBenfuRaw === null
        ? null
        : undefined;
  const pagination = asOptionalString(scr.pagination);

  const errorText = asOptionalString(raw.error);
  const ok =
    exitCode === 0 && !errorText && screenRecording && accessibility;

  return {
    supported: true,
    platform,
    ok,
    pythonVersion:
      asOptionalString(raw.python) ?? asOptionalString(raw.pythonVersion),
    configPath:
      asOptionalString(raw.config_path) ??
      asOptionalString(raw.configPath) ??
      fallbackConfigPath,
    enabledChannels: asStringArray(
      raw.enabled_channels ?? raw.enabledChannels,
    ),
    permissions: {
      screenRecording,
      accessibility,
      screenLocked,
    },
    window: {
      found: Boolean(win.found),
      ...(pid !== null ? { pid } : {}),
      ...(windowId !== null ? { windowId } : {}),
      ...(onscreen !== undefined ? { onscreen } : {}),
      ...(width !== null ? { width } : {}),
      ...(height !== null ? { height } : {}),
    },
    ...(hasScreen
      ? {
          screen: {
            state: String(scr.state),
            ...(isBenfu !== undefined ? { isBenfu } : {}),
            ...(pagination ? { pagination } : {}),
          },
        }
      : {}),
    ...(errorText ? { error: errorText } : {}),
  };
}

function inferLogLevel(line: string): StallMonitorLogEntry['level'] {
  if (/\[(ERROR|CRITICAL)\]/i.test(line) || /^Traceback\b/.test(line)) {
    return 'error';
  }
  if (/\[(WARN|WARNING)\]/i.test(line)) {
    return 'warn';
  }
  if (/vacant=True\b/i.test(line)) {
    return 'success';
  }
  return 'info';
}

function extractProcessFailureMessage(res: StallMonitorCommandResult): string {
  const stderr = res.stderr.trim();
  if (stderr) {
    const lines = stderr.split(/\r?\n/).filter((l) => l.trim().length > 0);
    return lines[lines.length - 1] ?? stderr;
  }
  const stdout = res.stdout.trim();
  if (stdout) {
    const lines = stdout.split(/\r?\n/).filter((l) => l.trim().length > 0);
    return lines[lines.length - 1] ?? stdout;
  }
  return `子进程异常退出 (code=${String(res.exitCode)}, signal=${String(res.signal ?? 'none')})`;
}

function readStatusTagMapFromLatestFile(
  latestFilePath: string,
  expectedFinishedAt: string | null,
): Map<string, boolean> | undefined {
  try {
    if (!fs.existsSync(latestFilePath)) return undefined;
    const parsed: unknown = JSON.parse(fs.readFileSync(latestFilePath, 'utf8'));
    if (!isRecord(parsed)) return undefined;
    if (
      expectedFinishedAt &&
      typeof parsed.finished_at === 'string' &&
      parsed.finished_at !== expectedFinishedAt
    ) {
      return undefined;
    }
    const rawVacancies = Array.isArray(parsed.vacancies) ? parsed.vacancies : [];
    const map = new Map<string, boolean>();
    for (const v of rawVacancies) {
      if (!isRecord(v)) continue;
      if (typeof v.status_tag === 'string') {
        const key = `${String(v.category ?? '')}::${String(v.item_name ?? '')}`;
        map.set(key, v.status_tag.includes('新增'));
      }
    }
    return map.size > 0 ? map : undefined;
  } catch {
    return undefined;
  }
}

// ============================================================================
// Service Factory
// ============================================================================

export function createStallMonitorService(
  options?: CreateStallMonitorServiceOptions,
): StallMonitorServiceContract {
  const platform = options?.platform ?? process.platform;
  const supported = platform === 'darwin';
  const baseDir = resolveStallMonitorBaseDir({
    baseDir: options?.baseDir,
    appPath: options?.appPath,
    resourcesPath: options?.resourcesPath,
  });
  const configPath = options?.configPath
    ? path.resolve(options.configPath)
    : path.join(baseDir, 'config.json');
  const stateDir = options?.stateDir
    ? path.resolve(options.stateDir)
    : path.join(baseDir, 'state');
  const latestFilePath = path.join(stateDir, 'latest.json');
  const inventoryFilePath = path.join(stateDir, 'inventory.json');
  const githubSyncStatePath = path.join(stateDir, 'github_sync_state.json');
  const tmpDir = options?.tmpDir ? path.resolve(options.tmpDir) : os.tmpdir();
  const githubSyncDebounceMs = Math.max(
    0,
    options?.githubSyncDebounceMs ?? DEFAULT_GITHUB_SYNC_DEBOUNCE_MS,
  );
  const pythonBin = resolvePythonExecutable(options?.pythonBin);
  const runCommand = options?.runCommand ?? defaultRunStallMonitorCommand;
  const events = options?.events;
  const now = options?.now ?? (() => new Date());

  let pollingActive = false;
  let scanning = false;
  let intervalMinutes = DEFAULT_INTERVAL_MINUTES;
  let startedAt: string | null = null;
  let nextRunAt: string | null = null;
  let lastRunAt: string | null = null;
  let lastError: string | null = null;
  let recentLogs: StallMonitorLogEntry[] = [];
  let logSeq = 0;

  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let activeAbortController: AbortController | null = null;
  let activeScanPromise: Promise<StallMonitorLatestResult> | null = null;
  let disposed = false;

  let lastScanResult: StallMonitorLatestResult | null = null;
  let lastObservedLatestFileMtimeMs: number | null = null;

  let githubSyncConfig: StallMonitorGitHubSyncConfig = {
    enabled: false,
    remoteUrl: '',
    branch: 'live-data',
    snapshotPath: 'snapshot.json',
    dashboardUrl: '',
    autoSyncAfterScan: true,
    autoSyncOnInventoryChange: true,
    keepHistory: false,
  };
  let githubSyncing = false;
  let githubSyncPendingTimer: ReturnType<typeof setTimeout> | null = null;
  let githubSyncQueuedAfterActive = false;
  let activeGitHubSyncPromise: Promise<StallMonitorGitHubSyncStatus> | null =
    null;
  let githubSyncLastSyncedAt: string | null = null;
  let githubSyncLastOk: boolean | null = null;
  let githubSyncLastError: string | null = null;
  let githubSyncLastSource: string | null = null;
  let githubSyncCommitSha: string | null = null;
  let githubSyncPayloadBytes: number | null = null;

  function applyGitHubSyncRecord(raw: JsonRecord): void {
    const syncedAt = asOptionalString(raw.synced_at ?? raw.syncedAt);
    if (syncedAt) githubSyncLastSyncedAt = syncedAt;
    if (typeof raw.ok === 'boolean') githubSyncLastOk = raw.ok;
    const errText = asOptionalString(raw.error);
    githubSyncLastError = raw.ok === true ? null : errText ?? githubSyncLastError;
    const src = asOptionalString(raw.source);
    if (src) githubSyncLastSource = src;
    const sha = asOptionalString(raw.commit_sha ?? raw.commitSha);
    if (sha) githubSyncCommitSha = sha;
    const bytes = toNullableNumber(raw.payload_bytes ?? raw.payloadBytes);
    if (bytes !== null) githubSyncPayloadBytes = Math.round(bytes);
  }

  function refreshGitHubSyncStateFromDisk(): void {
    try {
      if (fs.existsSync(githubSyncStatePath)) {
        const parsed: unknown = JSON.parse(
          fs.readFileSync(githubSyncStatePath, 'utf8'),
        );
        if (isRecord(parsed)) {
          applyGitHubSyncRecord(parsed);
        }
      }
    } catch {
      // ignore unreadable github_sync_state.json
    }
  }

  // Bootstrap initial interval, githubSync config & lastRunAt cleanly without failing on missing files
  try {
    const { raw } = readRawConfigTemplate(baseDir, configPath);
    const dto = rawConfigToDto(raw, configPath);
    intervalMinutes = dto.intervalMinutes;
    if (dto.githubSync) {
      githubSyncConfig = dto.githubSync;
    }
  } catch {
    intervalMinutes = DEFAULT_INTERVAL_MINUTES;
  }

  refreshGitHubSyncStateFromDisk();

  try {
    if (fs.existsSync(latestFilePath)) {
      const stat = fs.statSync(latestFilePath);
      const parsed: unknown = JSON.parse(fs.readFileSync(latestFilePath, 'utf8'));
      if (isRecord(parsed)) {
        const mapped = mapLatestResult(parsed);
        lastScanResult = mapped;
        lastObservedLatestFileMtimeMs = stat.mtimeMs;
        lastRunAt = mapped.scannedAt;
      }
    }
  } catch {
    // ignore corrupt/unreadable latest.json at boot
  }

  function loadCurrentInventory(): StallInventoryState {
    return readInventoryState(inventoryFilePath);
  }

  function refreshLatestFromDiskIfChanged(): StallMonitorLatestResult {
    try {
      if (fs.existsSync(latestFilePath)) {
        const stat = fs.statSync(latestFilePath);
        if (
          lastScanResult === null ||
          lastObservedLatestFileMtimeMs === null ||
          stat.mtimeMs !== lastObservedLatestFileMtimeMs
        ) {
          const parsed: unknown = JSON.parse(
            fs.readFileSync(latestFilePath, 'utf8'),
          );
          if (isRecord(parsed)) {
            const mapped = mapLatestResult(parsed);
            lastScanResult = mapped;
            lastObservedLatestFileMtimeMs = stat.mtimeMs;
            if (!lastRunAt && mapped.scannedAt) {
              lastRunAt = mapped.scannedAt;
            }
          }
        }
      }
    } catch {
      // Fall through to in-memory result or never_run
    }
    return lastScanResult ?? makeNeverRunResult();
  }

  function attachLiveSellableMatches(
    base: StallMonitorLatestResult,
    inventory?: StallInventoryState,
  ): StallMonitorLatestResult {
    const inv = inventory ?? loadCurrentInventory();
    const sellableMatches = computeSellableMatches(base.vacancies, inv);
    return {
      ...base,
      sellableMatches,
    };
  }

  function persistAndEmitInventoryChange(
    state: StallInventoryState,
  ): StallInventoryState {
    recalcInventoryTotals(state);
    writeJsonAtomic(inventoryFilePath, serializeInventoryForDisk(state));
    const latestBase = refreshLatestFromDiskIfChanged();
    const sellableMatches = computeSellableMatches(latestBase.vacancies, state);
    if (lastScanResult) {
      lastScanResult = {
        ...lastScanResult,
        sellableMatches,
      };
    }
    events?.emitStallMonitorEvent?.({
      type: 'inventory_changed',
      inventory: state,
      sellableMatches,
    });
    scheduleDebouncedInventoryGitHubSync();
    return state;
  }

  function getGitHubSyncStatusSnapshot(): StallMonitorGitHubSyncStatus {
    return {
      enabled: githubSyncConfig.enabled,
      syncing: githubSyncing,
      pendingDebouncedSync: githubSyncPendingTimer !== null,
      remoteUrl: githubSyncConfig.remoteUrl,
      branch: githubSyncConfig.branch,
      dashboardUrl: githubSyncConfig.dashboardUrl,
      lastSyncedAt: githubSyncLastSyncedAt,
      lastOk: githubSyncLastOk,
      lastError: githubSyncLastError,
      lastSource: githubSyncLastSource,
      commitSha: githubSyncCommitSha,
      payloadBytes: githubSyncPayloadBytes,
    };
  }

  function emitGitHubSyncStatus(): void {
    events?.emitStallMonitorEvent?.({
      type: 'github_sync_status',
      githubSync: getGitHubSyncStatusSnapshot(),
    });
  }

  function clearPendingGitHubSyncTimer(): void {
    if (githubSyncPendingTimer) {
      clearTimeout(githubSyncPendingTimer);
      githubSyncPendingTimer = null;
    }
  }

  function runGitHubSyncNow(
    source: 'manual' | 'scan_once' | 'inventory_update',
  ): Promise<StallMonitorGitHubSyncStatus> {
    if (disposed) {
      return Promise.resolve(getGitHubSyncStatusSnapshot());
    }
    clearPendingGitHubSyncTimer();

    if (activeGitHubSyncPromise) {
      if (source === 'inventory_update' || source === 'manual') {
        githubSyncQueuedAfterActive = true;
      }
      return activeGitHubSyncPromise;
    }

    const task = (async (): Promise<StallMonitorGitHubSyncStatus> => {
      let currentSource = source;
      do {
        githubSyncQueuedAfterActive = false;
        githubSyncing = true;
        emitGitHubSyncStatus();
        emitStatus();

        appendLog(
          'info',
          `正在同步摆摊行情与五开库存到 GitHub（分支: ${githubSyncConfig.branch}，来源: ${currentSource}）...`,
        );

        try {
          const cmdRes = await runCommand({
            pythonBin,
            args: [
              'sync-github',
              ...buildConfigArgs(),
              '--source',
              currentSource,
              '--json',
            ],
            cwd: baseDir,
            env: buildPythonEnv(baseDir),
            onStderrLine: (line) => {
              appendLog(inferLogLevel(line), line);
            },
          });

          const parsed = extractJsonFromStdout(cmdRes.stdout);
          if (isRecord(parsed)) {
            applyGitHubSyncRecord(parsed);
            if (parsed.ok) {
              const kb =
                githubSyncPayloadBytes !== null
                  ? `${(githubSyncPayloadBytes / 1024).toFixed(1)} KB`
                  : '';
              appendLog(
                'success',
                `GitHub 同步完成：${githubSyncConfig.branch}${githubSyncCommitSha ? ` (${githubSyncCommitSha})` : ''}${kb ? ` · ${kb}` : ''}`,
              );
            } else {
              const errMsg =
                asOptionalString(parsed.error) ??
                extractProcessFailureMessage(cmdRes);
              githubSyncLastOk = false;
              githubSyncLastError = errMsg;
              appendLog('warn', `GitHub 同步失败：${errMsg}`);
            }
          } else {
            const errMsg = extractProcessFailureMessage(cmdRes);
            githubSyncLastOk = false;
            githubSyncLastError = errMsg;
            githubSyncLastSyncedAt = now().toISOString();
            githubSyncLastSource = currentSource;
            appendLog('warn', `GitHub 同步异常：${errMsg}`);
          }
        } catch (err) {
          const errMsg = err instanceof Error ? err.message : String(err);
          githubSyncLastOk = false;
          githubSyncLastError = errMsg;
          githubSyncLastSyncedAt = now().toISOString();
          githubSyncLastSource = currentSource;
          appendLog('warn', `GitHub 同步启动失败：${errMsg}`);
        } finally {
          githubSyncing = false;
        }

        currentSource = 'inventory_update';
      } while (githubSyncQueuedAfterActive && !disposed);

      activeGitHubSyncPromise = null;
      const snap = getGitHubSyncStatusSnapshot();
      emitGitHubSyncStatus();
      emitStatus();
      return snap;
    })();

    activeGitHubSyncPromise = task;
    return task;
  }

  function scheduleDebouncedInventoryGitHubSync(): void {
    if (
      disposed ||
      !githubSyncConfig.enabled ||
      !githubSyncConfig.autoSyncOnInventoryChange
    ) {
      return;
    }
    clearPendingGitHubSyncTimer();
    githubSyncPendingTimer = setTimeout(() => {
      githubSyncPendingTimer = null;
      if (!disposed) {
        void runGitHubSyncNow('inventory_update');
      }
    }, githubSyncDebounceMs);
    githubSyncPendingTimer.unref?.();
    emitGitHubSyncStatus();
  }

  function getStatusSnapshot(): StallMonitorRuntimeStatus {
    return {
      supported,
      platform,
      pollingActive,
      scanning,
      intervalMinutes,
      startedAt,
      nextRunAt,
      lastRunAt,
      lastError,
      recentLogs: [...recentLogs],
      githubSync: getGitHubSyncStatusSnapshot(),
    };
  }

  function emitStatus(): void {
    events?.emitStallMonitorEvent?.({
      type: 'status',
      status: getStatusSnapshot(),
    });
  }

  function appendLog(
    level: StallMonitorLogEntry['level'],
    rawMessage: string,
  ): void {
    const message = rawMessage.replace(/\r$/, '').trim();
    if (!message) return;
    logSeq += 1;
    const entry: StallMonitorLogEntry = {
      id: `sm-log-${logSeq}`,
      timestamp: now().toISOString(),
      level,
      message,
    };
    recentLogs.push(entry);
    if (recentLogs.length > MAX_RECENT_LOGS) {
      recentLogs.splice(0, recentLogs.length - MAX_RECENT_LOGS);
    }
    events?.emitStallMonitorEvent?.({ type: 'log', entry });
  }

  function clearPollTimer(): void {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function assertSupported(actionName: string): void {
    if (!supported) {
      throw new Error(
        `摆摊空位监控（${actionName}）仅支持 macOS 平台（当前平台: ${platform}）`,
      );
    }
    if (disposed) {
      throw new Error('摆摊空位监控服务已关闭');
    }
  }

  function buildConfigArgs(): string[] {
    return fs.existsSync(configPath) ? ['--config', configPath] : [];
  }

  function scheduleNextPoll(): void {
    clearPollTimer();
    if (!pollingActive || disposed) {
      nextRunAt = null;
      return;
    }
    const delayMs = Math.max(1, intervalMinutes) * 60_000;
    nextRunAt = new Date(now().getTime() + delayMs).toISOString();
    pollTimer = setTimeout(() => {
      pollTimer = null;
      nextRunAt = null;
      void handleScheduledTick();
    }, delayMs);
    pollTimer.unref?.();
  }

  async function handleScheduledTick(): Promise<void> {
    if (!pollingActive || disposed) return;
    if (scanning) {
      appendLog('warn', '上一轮扫描仍在进行中，跳过本次定时触发并顺延至下个周期');
      scheduleNextPoll();
      emitStatus();
      return;
    }
    try {
      await executeScan({}, 'poll');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      lastError = msg;
      appendLog('error', `定时扫描异常: ${msg}`);
      if (pollingActive && !disposed) {
        scheduleNextPoll();
      }
      emitStatus();
    }
  }

  function executeScan(
    scanOptions: { noNotify?: boolean; maxItemsPerCategory?: number },
    trigger: 'manual' | 'poll',
  ): Promise<StallMonitorLatestResult> {
    scanning = true;
    lastError = null;
    // Pause pending poll timer while scanning; rescheduled in finally if pollingActive
    clearPollTimer();
    nextRunAt = null;

    const controller = new AbortController();
    activeAbortController = controller;

    emitStatus();

    const flagHints: string[] = [];
    if (scanOptions.noNotify) flagHints.push('跳过推送');
    if (
      typeof scanOptions.maxItemsPerCategory === 'number' &&
      scanOptions.maxItemsPerCategory > 0
    ) {
      flagHints.push(`每类最多 ${Math.floor(scanOptions.maxItemsPerCategory)} 项`);
    }
    appendLog(
      'info',
      `${trigger === 'poll' ? '定时轮询' : '手动触发'}：开始执行本服摆摊空位扫描${flagHints.length > 0 ? `（${flagHints.join('，')}）` : ''}...`,
    );

    const args = ['scan-once', ...buildConfigArgs(), '--json'];
    if (scanOptions.noNotify) {
      args.push('--no-notify');
    }
    if (
      typeof scanOptions.maxItemsPerCategory === 'number' &&
      Number.isFinite(scanOptions.maxItemsPerCategory) &&
      scanOptions.maxItemsPerCategory > 0
    ) {
      args.push('--max-items', String(Math.floor(scanOptions.maxItemsPerCategory)));
    }

    const startedMs = now().getTime();

    const task = (async (): Promise<StallMonitorLatestResult> => {
      let result: StallMonitorLatestResult;
      try {
        const cmdRes = await runCommand({
          pythonBin,
          args,
          cwd: baseDir,
          env: buildPythonEnv(baseDir),
          signal: controller.signal,
          onStderrLine: (line) => {
            appendLog(inferLogLevel(line), line);
          },
        });

        const elapsedSec = Math.max(
          0,
          Number(((now().getTime() - startedMs) / 1000).toFixed(2)),
        );

        if (cmdRes.aborted || controller.signal.aborted) {
          result = {
            status: 'error',
            scannedAt: now().toISOString(),
            durationSeconds: elapsedSec,
            totalScanned: 0,
            vacantCount: 0,
            newCount: 0,
            vacancies: [],
            sellableMatches: [],
            notificationResults: [],
            errorCode: 'aborted',
            errorMessage: '扫描已被手动终止',
          };
          lastRunAt = result.scannedAt;
          lastError = result.errorMessage ?? '扫描已被手动终止';
          appendLog('warn', '本次扫描已被手动终止');
        } else {
          const parsed = extractJsonFromStdout(cmdRes.stdout);
          if (isRecord(parsed)) {
            const stateFileHint = asOptionalString(parsed.state_file);
            const tagMap =
              String(parsed.status) === 'ok'
                ? readStatusTagMapFromLatestFile(
                    stateFileHint || latestFilePath,
                    asOptionalString(parsed.finished_at) ?? null,
                  )
                : undefined;

            result = mapLatestResult(parsed, tagMap);
            lastRunAt = result.scannedAt ?? now().toISOString();

            if (result.status === 'error') {
              const codeTag = result.errorCode ? `[${result.errorCode}] ` : '';
              const errMsg =
                result.errorMessage ||
                result.errorCode ||
                extractProcessFailureMessage(cmdRes);
              result.errorMessage = errMsg;
              lastError = errMsg;
              appendLog('error', `扫描失败：${codeTag}${errMsg}`);
            } else if (result.status === 'skipped_locked') {
              lastError = null;
              appendLog('warn', '检测到 macOS 屏幕已锁定，已跳过本轮扫描');
            } else {
              lastError = null;
              appendLog(
                result.vacantCount > 0 ? 'success' : 'info',
                `扫描完成：共检查 ${result.totalScanned} 项，发现 ${result.vacantCount} 个空位（新增 ${result.newCount} 个），耗时 ${result.durationSeconds.toFixed(1)}s`,
              );
            }
          } else {
            const errMsg = extractProcessFailureMessage(cmdRes);
            result = {
              status: 'error',
              scannedAt: now().toISOString(),
              durationSeconds: elapsedSec,
              totalScanned: 0,
              vacantCount: 0,
              newCount: 0,
              vacancies: [],
              sellableMatches: [],
              notificationResults: [],
              errorCode: 'process_failed',
              errorMessage: errMsg,
            };
            lastRunAt = result.scannedAt;
            lastError = errMsg;
            appendLog('error', `扫描进程异常：${errMsg}`);
          }
        }
      } catch (err) {
        const elapsedSec = Math.max(
          0,
          Number(((now().getTime() - startedMs) / 1000).toFixed(2)),
        );
        const errMsg = err instanceof Error ? err.message : String(err);
        result = {
          status: 'error',
          scannedAt: now().toISOString(),
          durationSeconds: elapsedSec,
          totalScanned: 0,
          vacantCount: 0,
          newCount: 0,
          vacancies: [],
          sellableMatches: [],
          notificationResults: [],
          errorCode: 'spawn_error',
          errorMessage: errMsg,
        };
        lastRunAt = result.scannedAt;
        lastError = errMsg;
        appendLog('error', `启动扫描失败：${errMsg}`);
      } finally {
        scanning = false;
        if (activeAbortController === controller) {
          activeAbortController = null;
          activeScanPromise = null;
        }
      }

      // Sync latest.json observation timestamp, refresh GitHub sync state, and enrich with live sellableMatches
      try {
        if (fs.existsSync(latestFilePath)) {
          lastObservedLatestFileMtimeMs = fs.statSync(latestFilePath).mtimeMs;
        }
      } catch {
        // ignore stat errors
      }
      refreshGitHubSyncStateFromDisk();
      result = attachLiveSellableMatches(result);
      lastScanResult = result;

      if (pollingActive && !disposed) {
        scheduleNextPoll();
      }

      const finalStatus = getStatusSnapshot();
      emitGitHubSyncStatus();
      events?.emitStallMonitorEvent?.({
        type: 'scan-finished',
        result,
        status: finalStatus,
      });

      return result;
    })();

    activeScanPromise = task;
    return task;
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

  const stallMonitor: Omit<MhxyApi['stallMonitor'], 'onEvent'> = {
    async getStatus(): Promise<StallMonitorRuntimeStatus> {
      return getStatusSnapshot();
    },

    async getConfig(): Promise<StallMonitorConfigDto> {
      const { raw } = readRawConfigTemplate(baseDir, configPath);
      const dto = rawConfigToDto(raw, configPath);
      if (!pollingActive) {
        intervalMinutes = dto.intervalMinutes;
      }
      if (dto.githubSync) {
        githubSyncConfig = dto.githubSync;
      }
      return dto;
    },

    async saveConfig(
      patch: StallMonitorConfigPatch,
    ): Promise<StallMonitorConfigDto> {
      const { raw } = readRawConfigTemplate(baseDir, configPath);
      const updatedRaw = applyPatchToRawConfig(raw, patch);
      writeJsonAtomic(configPath, updatedRaw);

      const dto = rawConfigToDto(updatedRaw, configPath);
      const prevInterval = intervalMinutes;
      intervalMinutes = dto.intervalMinutes;
      if (dto.githubSync) {
        githubSyncConfig = dto.githubSync;
      }

      if (pollingActive && intervalMinutes !== prevInterval && !disposed) {
        if (!scanning) {
          scheduleNextPoll();
        }
        appendLog(
          'info',
          `轮询间隔已更新为 ${intervalMinutes} 分钟，已重新安排下次扫描`,
        );
      }

      emitGitHubSyncStatus();
      emitStatus();
      return dto;
    },

    async getLatest(): Promise<StallMonitorLatestResult> {
      const base = refreshLatestFromDiskIfChanged();
      const enriched = attachLiveSellableMatches(base);
      if (lastScanResult) {
        lastScanResult = enriched;
      }
      return enriched;
    },

    async doctor(): Promise<StallMonitorDoctorReport> {
      if (!supported) {
        return {
          supported: false,
          platform,
          ok: false,
          configPath,
          enabledChannels: [],
          permissions: {
            screenRecording: false,
            accessibility: false,
            screenLocked: false,
          },
          window: { found: false },
          error: `摆摊空位监控仅支持 macOS 平台（当前平台: ${platform}）`,
        };
      }

      appendLog('info', '正在执行 macOS 摆摊监控环境体检...');
      try {
        const cmdRes = await runCommand({
          pythonBin,
          args: ['doctor', ...buildConfigArgs(), '--json'],
          cwd: baseDir,
          env: buildPythonEnv(baseDir),
          onStderrLine: (line) => {
            appendLog(inferLogLevel(line), line);
          },
        });

        const parsed = extractJsonFromStdout(cmdRes.stdout);
        if (isRecord(parsed)) {
          const report = mapDoctorReport(
            parsed,
            cmdRes.exitCode,
            platform,
            configPath,
          );
          appendLog(
            report.ok ? 'success' : 'warn',
            report.ok
              ? `环境体检通过（窗口: ${report.window.found ? '已检测' : '未运行'}，渠道: ${report.enabledChannels.join(', ') || '无'}）`
              : `环境体检未完全通过：${report.error || '请检查录屏/辅助功能权限'}`,
          );
          return report;
        }

        const errMsg = extractProcessFailureMessage(cmdRes);
        appendLog('error', `环境体检异常：${errMsg}`);
        return {
          supported: true,
          platform,
          ok: false,
          configPath,
          enabledChannels: [],
          permissions: {
            screenRecording: false,
            accessibility: false,
            screenLocked: false,
          },
          window: { found: false },
          error: errMsg,
        };
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        appendLog('error', `环境体检启动失败：${errMsg}`);
        return {
          supported: true,
          platform,
          ok: false,
          configPath,
          enabledChannels: [],
          permissions: {
            screenRecording: false,
            accessibility: false,
            screenLocked: false,
          },
          window: { found: false },
          error: errMsg,
        };
      }
    },

    async testNotify(onlyChannels?: string[]): Promise<StallChannelDelivery[]> {
      assertSupported('测试推送');

      const args = ['test-notify', ...buildConfigArgs(), '--json'];
      const cleanedChannels = asStringArray(onlyChannels);
      if (cleanedChannels.length > 0) {
        args.push('--channel', cleanedChannels.join(','));
      }

      appendLog(
        'info',
        `正在发送测试通知${cleanedChannels.length > 0 ? `（指定渠道: ${cleanedChannels.join(', ')}）` : ''}...`,
      );

      const cmdRes = await runCommand({
        pythonBin,
        args,
        cwd: baseDir,
        env: buildPythonEnv(baseDir),
        onStderrLine: (line) => {
          appendLog(inferLogLevel(line), line);
        },
      });

      const parsed = extractJsonFromStdout(cmdRes.stdout);
      if (Array.isArray(parsed)) {
        const deliveries = parsed.map(mapChannelDelivery);
        const okCount = deliveries.filter((d) => d.ok).length;
        appendLog(
          deliveries.length > 0 && okCount === deliveries.length
            ? 'success'
            : 'warn',
          deliveries.length === 0
            ? '未启用任何通知渠道，请先在配置中开启 Bark 或 macOS 通知'
            : `测试通知完成：${okCount}/${deliveries.length} 个渠道投递成功`,
        );
        return deliveries;
      }

      const errMsg = extractProcessFailureMessage(cmdRes);
      appendLog('error', `测试通知执行失败：${errMsg}`);
      throw new Error(`测试通知失败：${errMsg}`);
    },

    async scanNow(scanOptions?: {
      noNotify?: boolean;
      maxItemsPerCategory?: number;
    }): Promise<StallMonitorLatestResult> {
      assertSupported('立即扫描');
      if (scanning) {
        throw new Error('当前已有扫描正在进行中，请等待完成或先终止本次扫描');
      }
      return executeScan(scanOptions ?? {}, 'manual');
    },

    async stopScan(): Promise<StallMonitorRuntimeStatus> {
      if (scanning && activeAbortController) {
        appendLog('warn', '正在终止当前扫描进程...');
        activeAbortController.abort();
        await waitForActiveScanCleanup(STOP_WAIT_TIMEOUT_MS);
      }
      return getStatusSnapshot();
    },

    async startPolling(pollOptions?: {
      intervalMinutes?: number;
      runImmediately?: boolean;
    }): Promise<StallMonitorRuntimeStatus> {
      assertSupported('定时轮询');

      if (pollOptions?.intervalMinutes !== undefined) {
        intervalMinutes = clampIntervalMinutes(pollOptions.intervalMinutes);
      } else {
        try {
          const { raw } = readRawConfigTemplate(baseDir, configPath);
          intervalMinutes = rawConfigToDto(raw, configPath).intervalMinutes;
        } catch {
          // keep current intervalMinutes
        }
      }

      clearPollTimer();
      pollingActive = true;
      startedAt = now().toISOString();
      lastError = null;

      appendLog('info', `已启动定时轮询（每 ${intervalMinutes} 分钟扫描一次）`);

      if (pollOptions?.runImmediately && !scanning) {
        // Trigger asynchronously so startPolling returns promptly while scanning=true
        void executeScan({}, 'poll').catch(() => undefined);
      } else {
        if (!scanning) {
          scheduleNextPoll();
        }
        emitStatus();
      }

      return getStatusSnapshot();
    },

    async stopPolling(): Promise<StallMonitorRuntimeStatus> {
      clearPollTimer();
      const wasActive = pollingActive;
      pollingActive = false;
      startedAt = null;
      nextRunAt = null;

      if (wasActive) {
        appendLog('info', '已停止定时轮询');
      }

      if (scanning && activeAbortController) {
        appendLog('warn', '正在终止当前进行中的扫描...');
        activeAbortController.abort();
        await waitForActiveScanCleanup(STOP_WAIT_TIMEOUT_MS);
      }

      emitStatus();
      return getStatusSnapshot();
    },

    async clearLogs(): Promise<StallMonitorRuntimeStatus> {
      recentLogs = [];
      emitStatus();
      return getStatusSnapshot();
    },

    async openPrivacySettings(
      pane: 'screen_recording' | 'accessibility',
    ): Promise<void> {
      assertSupported('打开系统隐私设置');
      const targetUrl = PRIVACY_URLS[pane];
      if (!targetUrl) {
        throw new Error(`未知的系统隐私设置面板: ${String(pane)}`);
      }
      if (options?.openExternal) {
        await options.openExternal(targetUrl);
        return;
      }
      const rt = resolveElectronRuntime();
      if (!rt?.shell?.openExternal) {
        throw new Error('当前运行环境不支持调用系统外部设置链接');
      }
      await rt.shell.openExternal(targetUrl);
    },

    async getInventory(): Promise<StallInventoryState> {
      return loadCurrentInventory();
    },

    async getCatalog(): Promise<StallCatalogDto> {
      return getCanonicalStallCatalog();
    },

    async parseInventoryScreenshot(
      input: ParseInventoryScreenshotInput,
    ): Promise<InventoryParseResult> {
      const includeBag = Boolean(input?.includeBag);
      if (!supported) {
        return makeFailedParseResult(
          `截图库存识别仅支持 macOS 平台（当前平台: ${platform}）`,
          includeBag,
        );
      }
      if (disposed) {
        return makeFailedParseResult('摆摊空位监控服务已关闭', includeBag);
      }

      const decoded = decodeImageDataUrl(input?.imageDataUrl ?? '');
      if (!decoded) {
        return makeFailedParseResult(
          '无效的截图数据，请粘贴或选择有效的 PNG/JPG 图片',
          includeBag,
        );
      }

      const categoryArg =
        input?.categoryHint && input.categoryHint !== 'auto'
          ? normalizeStallCategory(input.categoryHint) ?? 'auto'
          : 'auto';

      fs.mkdirSync(tmpDir, { recursive: true });
      const tmpFilePath = path.join(
        tmpDir,
        `mhxy-inventory-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${decoded.ext}`,
      );

      const startedMs = now().getTime();
      try {
        fs.writeFileSync(tmpFilePath, decoded.buffer);

        const args = [
          'inventory',
          'parse',
          ...buildConfigArgs(),
          '--image',
          tmpFilePath,
          '--category',
          categoryArg,
        ];
        if (includeBag) {
          args.push('--include-bag');
        }
        args.push('--json');

        appendLog(
          'info',
          `正在解析仓库截图（分类提示: ${categoryArg}${includeBag ? '，含包裹' : ''}）...`,
        );

        const cmdRes = await runCommand({
          pythonBin,
          args,
          cwd: baseDir,
          env: buildPythonEnv(baseDir),
          onStderrLine: (line) => {
            appendLog(inferLogLevel(line), line);
          },
        });

        const parsed = extractJsonFromStdout(cmdRes.stdout);
        if (isRecord(parsed)) {
          const result = mapParseResult(parsed, includeBag);
          if (result.elapsedMs === 0) {
            result.elapsedMs = Math.max(0, now().getTime() - startedMs);
          }
          if (!result.ok && !result.error) {
            result.error = extractProcessFailureMessage(cmdRes);
          }
          appendLog(
            result.ok ? 'success' : 'warn',
            result.ok
              ? `截图解析完成：识别 ${result.stats.matchedCells}/${result.stats.occupiedCells} 格（${result.summary.length} 种物品，耗时 ${result.elapsedMs}ms）`
              : `截图解析失败：${result.error ?? '未知错误'}`,
          );
          return result;
        }

        const errMsg = extractProcessFailureMessage(cmdRes);
        appendLog('error', `截图解析异常：${errMsg}`);
        return makeFailedParseResult(errMsg, includeBag);
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        appendLog('error', `截图解析启动失败：${errMsg}`);
        return makeFailedParseResult(errMsg, includeBag);
      } finally {
        safeUnlink(tmpFilePath);
      }
    },

    async applyInventoryItems(
      input: ApplyInventoryItemsInput,
    ): Promise<StallInventoryState> {
      const slot = assertValidSlot(input?.slot);
      const mode = input?.mode;
      if (
        mode !== 'merge' &&
        mode !== 'replace_category' &&
        mode !== 'replace_slot'
      ) {
        throw new Error(
          `不支持的库存写入模式: ${String(mode)}（支持: merge / replace_category / replace_slot）`,
        );
      }

      const state = loadCurrentInventory();
      const account = state.accounts[slot];
      const normalizedEntries: Array<{
        category: StallCategoryName;
        itemName: string;
        quantity: number;
      }> = [];

      const rawList = Array.isArray(input.items) ? input.items : [];
      for (const entry of rawList) {
        if (!entry) continue;
        const cat = assertValidCategory(entry.category);
        const itemName = normalizeStallItemName(cat, entry.itemName);
        const quantity = Math.round(toFiniteNumber(entry.quantity, 0));
        if (!itemName || quantity <= 0) continue;
        normalizedEntries.push({ category: cat, itemName, quantity });
      }

      if (mode === 'replace_slot') {
        account.items = makeEmptyCategoryMap();
      } else if (mode === 'replace_category') {
        const targetCats = new Set<StallCategoryName>();
        if (input.category !== undefined) {
          targetCats.add(assertValidCategory(input.category));
        }
        for (const entry of normalizedEntries) {
          targetCats.add(entry.category);
        }
        for (const cat of targetCats) {
          account.items[cat] = {};
        }
      }

      for (const entry of normalizedEntries) {
        const bucket = account.items[entry.category];
        bucket[entry.itemName] = (bucket[entry.itemName] ?? 0) + entry.quantity;
      }

      const ts = now().toISOString();
      account.updatedAt = ts;
      state.updatedAt = ts;

      return persistAndEmitInventoryChange(state);
    },

    async adjustInventoryItem(
      input: AdjustInventoryItemInput,
    ): Promise<StallInventoryState> {
      const slot = assertValidSlot(input?.slot);
      const category = assertValidCategory(input?.category);
      const itemName = normalizeStallItemName(category, input?.itemName ?? '');
      if (!itemName) {
        throw new Error('物品名称不能为空');
      }

      const hasQuantity =
        typeof input?.quantity === 'number' && Number.isFinite(input.quantity);
      const hasDelta =
        typeof input?.delta === 'number' && Number.isFinite(input.delta);
      if (!hasQuantity && !hasDelta) {
        throw new Error('必须提供有效的 quantity 或 delta');
      }

      const state = loadCurrentInventory();
      const account = state.accounts[slot];
      const bucket = account.items[category];
      const currentQty = bucket[itemName] ?? 0;

      const nextQty = hasQuantity
        ? Math.round(input.quantity!)
        : currentQty + Math.round(input.delta!);

      if (nextQty <= 0) {
        delete bucket[itemName];
      } else {
        bucket[itemName] = nextQty;
      }

      const ts = now().toISOString();
      account.updatedAt = ts;
      state.updatedAt = ts;

      return persistAndEmitInventoryChange(state);
    },

    async clearInventory(
      input: ClearInventoryInput,
    ): Promise<StallInventoryState> {
      const slot = assertValidSlot(input?.slot);
      const state = loadCurrentInventory();
      const account = state.accounts[slot];

      if (input?.category !== undefined) {
        const cat = assertValidCategory(input.category);
        account.items[cat] = {};
      } else {
        account.items = makeEmptyCategoryMap();
      }

      const ts = now().toISOString();
      account.updatedAt = ts;
      state.updatedAt = ts;

      return persistAndEmitInventoryChange(state);
    },

    async learnInventoryTemplate(
      input: LearnInventoryTemplateInput,
    ): Promise<LearnInventoryTemplateResult> {
      if (!supported) {
        return {
          ok: false,
          error: `自定义图标模板学习仅支持 macOS 平台（当前平台: ${platform}）`,
        };
      }
      if (disposed) {
        return {
          ok: false,
          error: '摆摊空位监控服务已关闭',
        };
      }

      const category = normalizeStallCategory(input?.category);
      if (!category) {
        return {
          ok: false,
          error: `不支持的分类: ${String(input?.category)}`,
        };
      }
      const itemName = normalizeStallItemName(category, input?.itemName ?? '');
      if (!itemName) {
        return {
          ok: false,
          error: '物品名称不能为空',
        };
      }

      const decoded = decodeImageDataUrl(input?.imageDataUrl ?? '');
      if (!decoded) {
        return {
          ok: false,
          category,
          itemName,
          error: '无效的图标切片数据',
        };
      }

      fs.mkdirSync(tmpDir, { recursive: true });
      const tmpFilePath = path.join(
        tmpDir,
        `mhxy-tpl-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}${decoded.ext}`,
      );

      try {
        fs.writeFileSync(tmpFilePath, decoded.buffer);

        const args = [
          'inventory',
          'learn-template',
          ...buildConfigArgs(),
          '--category',
          category,
          '--item',
          itemName,
          '--image',
          tmpFilePath,
          '--json',
        ];

        appendLog('info', `正在学习自定义图标模板：[${category}] ${itemName}...`);

        const cmdRes = await runCommand({
          pythonBin,
          args,
          cwd: baseDir,
          env: buildPythonEnv(baseDir),
          onStderrLine: (line) => {
            appendLog(inferLogLevel(line), line);
          },
        });

        const parsed = extractJsonFromStdout(cmdRes.stdout);
        if (isRecord(parsed)) {
          const ok =
            parsed.ok !== undefined
              ? Boolean(parsed.ok) && (cmdRes.exitCode === 0 || cmdRes.exitCode === null)
              : cmdRes.exitCode === 0;
          const savedPath = asOptionalString(
            parsed.saved_path ?? parsed.savedPath,
          );
          const templateCount = toNullableNumber(
            parsed.template_count ?? parsed.templateCount,
          );
          const errText = asOptionalString(parsed.error ?? parsed.error_message);
          appendLog(
            ok ? 'success' : 'warn',
            ok
              ? `已保存图标模板：[${category}] ${itemName}（累计 ${templateCount ?? 1} 个样本）`
              : `保存图标模板失败：${errText ?? extractProcessFailureMessage(cmdRes)}`,
          );
          return {
            ok,
            category: normalizeStallCategory(parsed.category) ?? category,
            itemName:
              asOptionalString(parsed.item_name ?? parsed.itemName) ?? itemName,
            ...(savedPath ? { savedPath } : {}),
            ...(templateCount !== null ? { templateCount } : {}),
            ...(!ok
              ? { error: errText ?? extractProcessFailureMessage(cmdRes) }
              : errText
                ? { error: errText }
                : {}),
          };
        }

        const errMsg = extractProcessFailureMessage(cmdRes);
        appendLog('error', `学习图标模板异常：${errMsg}`);
        return {
          ok: false,
          category,
          itemName,
          error: errMsg,
        };
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        appendLog('error', `学习图标模板启动失败：${errMsg}`);
        return {
          ok: false,
          category,
          itemName,
          error: errMsg,
        };
      } finally {
        safeUnlink(tmpFilePath);
      }
    },

    async syncGitHub(syncOptions?: {
      source?: 'manual' | 'scan_once' | 'inventory_update';
    }): Promise<StallMonitorGitHubSyncStatus> {
      if (disposed) {
        throw new Error('摆摊空位监控服务已关闭');
      }
      // Refresh config from disk in case user edited config.json externally
      try {
        const { raw } = readRawConfigTemplate(baseDir, configPath);
        const dto = rawConfigToDto(raw, configPath);
        if (dto.githubSync) {
          githubSyncConfig = dto.githubSync;
        }
      } catch {
        // keep in-memory config
      }
      return runGitHubSyncNow(syncOptions?.source ?? 'manual');
    },
  };

  async function dispose(): Promise<void> {
    disposed = true;
    clearPollTimer();
    clearPendingGitHubSyncTimer();
    pollingActive = false;
    nextRunAt = null;
    if (activeAbortController) {
      activeAbortController.abort();
      await waitForActiveScanCleanup(STOP_WAIT_TIMEOUT_MS);
    }
  }

  return {
    stallMonitor,
    dispose,
  };
}
