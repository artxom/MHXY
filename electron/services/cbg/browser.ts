/**
 * Tier-2 Embedded Electron BrowserWindow extractor for CBG (藏宝阁).
 *
 * - Uses persistent session partition `persist:cbg` so the user logs in once manually.
 * - Attaches CDP `webContents.debugger` (`Network.enable` / `Network.getResponseBody`)
 *   to passively capture `get_equip_detail` (live price/highlights/status) and
 *   `get_equip_desc` / `static/equipdesc/*.json` responses as the user browses.
 * - Includes clean fallback to Tier-1 direct fetch (using current URL) and DOM read
 *   if network payloads were served from SPA memory cache.
 * - NEVER bypasses CAPTCHA, login walls, or anti-bot checks.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { MainEventEmitter } from '../../main';
import type {
  CbgBrowserEvent,
  CbgBrowserState,
  CbgGoldSessionStatus,
  CbgGoldSessionStatusValue,
  CbgImportResult,
} from '../../../src/shared/types';
import { decodeEquipDescToSnapshot } from './decoder';
import type { CbgDictionaryManager } from './dictionary';
import type {
  CbgDetailEnvelope,
  ElectronCbgBrowserWindow,
  ElectronCbgCookie,
  ElectronCbgRuntime,
} from './types';
import { parseCbgUrl } from './url-parser';

export const DEFAULT_CBG_HOME_URL = 'https://my.cbg.163.com/cgi/mweb/';
export const CBG_PARTITION = 'persist:cbg';
export const CBG_MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const CBG_SESSION_PROBE_ENDPOINT = 'https://my.cbg.163.com/cgi/api/query';
const SESSION_PROBE_TIMEOUT_MS = 10_000;

export interface ExportedCbgSessionCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires?: number;
  httpOnly?: boolean;
  secure?: boolean;
}

export interface ExportedCbgSessionFile {
  version: number;
  updated_at: string;
  source: 'electron_persist_cbg';
  user_agent: string;
  cookie_header: string;
  cookies: ExportedCbgSessionCookie[];
  verified_at: string | null;
  status: CbgGoldSessionStatusValue;
}

export interface OpenLoginSessionWindowOptions {
  sessionFilePath?: string;
  statusFilePath?: string;
  onSessionExported?: (status: CbgGoldSessionStatus) => void;
}

export interface ProbeSessionStatusOptions {
  sessionFilePath?: string;
  statusFilePath?: string;
  serverId?: number;
  liveProbe?: boolean;
  fetchFn?: typeof fetch;
}

function isNetEaseCbgCookieDomain(rawDomain?: string): boolean {
  const cleaned = (rawDomain ?? '').trim().toLowerCase().replace(/^\./, '');
  if (!cleaned) return false;
  return cleaned === '163.com' || cleaned.endsWith('.163.com');
}

function cookieDomainPriority(rawDomain?: string): number {
  const cleaned = (rawDomain ?? '').trim().toLowerCase().replace(/^\./, '');
  if (cleaned === 'my.cbg.163.com') return 3;
  if (cleaned === 'cbg.163.com' || cleaned.endsWith('.cbg.163.com')) return 2;
  if (cleaned === '163.com') return 1;
  return 0;
}

function writeJsonAtomicWithMode(
  targetPath: string,
  payload: unknown,
  mode?: number,
): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  const serialized = `${JSON.stringify(payload, null, 2)}\n`;
  fs.writeFileSync(tmpPath, serialized, {
    encoding: 'utf8',
    ...(mode !== undefined ? { mode } : {}),
  });
  if (mode !== undefined) {
    try {
      fs.chmodSync(tmpPath, mode);
    } catch {
      // Ignore chmod issues on filesystems without POSIX modes
    }
  }
  fs.renameSync(tmpPath, targetPath);
  if (mode !== undefined) {
    try {
      fs.chmodSync(targetPath, mode);
    } catch {
      // Ignore chmod issues on filesystems without POSIX modes
    }
  }
}

function readJsonFileSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function buildCookieHeader(cookies: ExportedCbgSessionCookie[]): string {
  const byName = new Map<string, { value: string; priority: number }>();
  for (const c of cookies) {
    if (!c.name) continue;
    const prio = cookieDomainPriority(c.domain);
    const prev = byName.get(c.name);
    if (!prev || prio >= prev.priority) {
      byName.set(c.name, { value: c.value, priority: prio });
    }
  }
  return Array.from(byName.entries())
    .map(([name, entry]) => `${name}=${entry.value}`)
    .join('; ');
}

function mapElectronCookiesToExport(
  rawCookies: ElectronCbgCookie[],
): ExportedCbgSessionCookie[] {
  const filtered: ExportedCbgSessionCookie[] = [];
  for (const c of rawCookies) {
    if (!c || !c.name || !isNetEaseCbgCookieDomain(c.domain)) continue;
    filtered.push({
      name: c.name,
      value: c.value ?? '',
      domain: c.domain ?? '.163.com',
      path: c.path ?? '/',
      ...(typeof c.expirationDate === 'number' && Number.isFinite(c.expirationDate)
        ? { expires: Math.floor(c.expirationDate) }
        : {}),
      ...(typeof c.httpOnly === 'boolean' ? { httpOnly: c.httpOnly } : {}),
      ...(typeof c.secure === 'boolean' ? { secure: c.secure } : {}),
    });
  }
  return filtered;
}

const SCHEME_PREFIX_RE = /^([a-zA-Z][a-zA-Z0-9+.-]*):/;

function isAllowedCbgHost(hostname: string, allowOAuthLogin = false): boolean {
  const host = hostname.toLowerCase();
  if (
    host === '163.com' ||
    host.endsWith('.163.com') ||
    host === 'netease.com' ||
    host.endsWith('.netease.com')
  ) {
    return true;
  }
  if (allowOAuthLogin && (host === 'open.weixin.qq.com' || host.endsWith('.126.net'))) {
    return true;
  }
  return false;
}

export type SafeBrowserUrlResult =
  | { ok: true; url: string; fellBackToHome?: boolean }
  | { ok: false; error: string };

/**
 * Validates any URL passed to the embedded CBG BrowserWindow.
 * - Explicitly blocks non-HTTP(S) schemes (`file:`, `javascript:`, `data:`, etc.).
 * - Restricts HTTP(S) destinations to NetEase/CBG domains (`*.163.com`, `*.netease.com`).
 * - Gracefully falls back to CBG home for plain non-URL text so `loadURL` never throws ERR_INVALID_URL.
 */
export function resolveSafeBrowserUrl(input?: string): SafeBrowserUrlResult {
  const trimmed = typeof input === 'string' ? input.trim() : '';
  if (!trimmed) {
    return { ok: true, url: DEFAULT_CBG_HOME_URL };
  }

  // First try extracting a valid my.cbg.163.com link (including from WeChat share copy)
  const cbgParsed = parseCbgUrl(trimmed);
  if (cbgParsed.isValid) {
    return { ok: true, url: cbgParsed.rawUrl };
  }

  // Explicitly block non-HTTP(S) URL schemes before attempting fallback
  const schemeMatch = trimmed.match(SCHEME_PREFIX_RE);
  if (schemeMatch) {
    const scheme = `${schemeMatch[1].toLowerCase()}:`;
    if (scheme !== 'http:' && scheme !== 'https:') {
      return {
        ok: false,
        error: `安全拦截：内置浏览器禁止打开非 HTTP(S) 协议链接（${scheme}）`,
      };
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    // Plain non-URL text (e.g. accidental share note without link) -> open CBG home safely
    return { ok: true, url: DEFAULT_CBG_HOME_URL, fellBackToHome: true };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      ok: false,
      error: `安全拦截：内置浏览器禁止打开非 HTTP(S) 协议链接（${parsed.protocol}）`,
    };
  }

  if (!isAllowedCbgHost(parsed.hostname, false)) {
    return {
      ok: false,
      error: `安全拦截：内置藏宝阁浏览器仅允许访问网易藏宝阁域名（*.163.com / *.netease.com），已拦截 ${parsed.hostname}`,
    };
  }

  return { ok: true, url: parsed.toString() };
}

function isSafeInWindowRedirect(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    return isAllowedCbgHost(u.hostname, true);
  } catch {
    return false;
  }
}

interface TrackedNetworkRequest {
  kind: 'detail' | 'desc';
  url: string;
}

interface DomFallbackSnapshot {
  href?: string;
  title?: string;
  priceText?: string;
  bodySnippet?: string;
}

/**
 * Lazily resolves Electron runtime when executing inside Electron's main process.
 * Returns null cleanly when running in plain Node.js (e.g. Vitest).
 */
export function resolveElectronRuntime(): ElectronCbgRuntime | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electronMod = require('electron') as unknown;
    if (
      electronMod &&
      typeof electronMod === 'object' &&
      'BrowserWindow' in electronMod &&
      typeof (electronMod as { BrowserWindow?: unknown }).BrowserWindow === 'function'
    ) {
      return electronMod as ElectronCbgRuntime;
    }
    return null;
  } catch {
    return null;
  }
}

export class CbgBrowserManager {
  private readonly events?: Pick<MainEventEmitter, 'emitCbgBrowserEvent'>;
  private readonly dictManager: CbgDictionaryManager;
  private readonly directDescFetcher: (
    serverId: string,
    ordersn: string,
  ) => Promise<{ ok: boolean; rawJson?: string; error?: string }>;
  private readonly runtimeOverride?: ElectronCbgRuntime | null;
  private readonly fetchFn: typeof fetch;

  private win: ElectronCbgBrowserWindow | null = null;
  private state: CbgBrowserState = {
    isOpen: false,
    currentUrl: '',
    canExtract: false,
    statusText: '内置藏宝阁浏览器未打开',
  };

  private trackedRequests = new Map<string, TrackedNetworkRequest>();
  private capturedDetail: CbgDetailEnvelope | null = null;
  private capturedEquipDescRaw: string | null = null;
  private capturedOrdersn: string | null = null;
  private sessionSyncBinding: OpenLoginSessionWindowOptions | null = null;
  private sessionSyncTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: {
    events?: Pick<MainEventEmitter, 'emitCbgBrowserEvent'>;
    dictManager: CbgDictionaryManager;
    directDescFetcher: (
      serverId: string,
      ordersn: string,
    ) => Promise<{ ok: boolean; rawJson?: string; error?: string }>;
    electronRuntime?: ElectronCbgRuntime | null;
    fetchFn?: typeof fetch;
  }) {
    this.events = options.events;
    this.dictManager = options.dictManager;
    this.directDescFetcher = options.directDescFetcher;
    this.runtimeOverride = options.electronRuntime;
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
  }

  private getRuntime(): ElectronCbgRuntime | null {
    if (this.runtimeOverride !== undefined) {
      return this.runtimeOverride;
    }
    return resolveElectronRuntime();
  }

  private emit(type: CbgBrowserEvent['type'], extra?: Partial<CbgBrowserEvent>): void {
    this.events?.emitCbgBrowserEvent({
      type,
      state: this.getState(),
      ...extra,
    });
  }

  getState(): CbgBrowserState {
    return { ...this.state };
  }

  private resetCapturedForNewOrder(nextOrdersn?: string): void {
    if (nextOrdersn && this.capturedOrdersn && nextOrdersn !== this.capturedOrdersn) {
      this.capturedDetail = null;
      this.capturedEquipDescRaw = null;
      this.capturedOrdersn = nextOrdersn;
    }
  }

  private updateNavigation(url: string): void {
    const parsed = parseCbgUrl(url);
    const hasIds = parsed.isValid;
    if (hasIds) {
      this.resetCapturedForNewOrder(parsed.ordersn);
    }

    const hasCapturedDesc = Boolean(
      this.capturedEquipDescRaw || this.capturedDetail?.equip_desc,
    );
    this.state = {
      isOpen: Boolean(this.win && !this.win.isDestroyed()),
      currentUrl: url,
      canExtract: hasCapturedDesc || hasIds,
      statusText: hasCapturedDesc
        ? '已捕获角色完整数据，可点击「一键提取当前角色」'
        : hasIds
          ? '已检测到角色详情页，可点击提取（若需实时改价/登录态请等待页面加载完成）'
          : '请在内置浏览器中打开任意梦幻西游手游藏宝阁角色详情页（如需登录请手动完成）',
      ...(hasIds
        ? { detectedServerId: parsed.serverId, detectedOrdersn: parsed.ordersn }
        : {}),
    };

    this.emit(hasCapturedDesc ? 'ready_to_extract' : 'navigated');
    this.schedulePassiveSessionExport(url);
  }

  private schedulePassiveSessionExport(url: string): void {
    const binding = this.sessionSyncBinding;
    if (!binding?.sessionFilePath) return;
    if (!/^https?:\/\/my\.cbg\.163\.com\//i.test(url)) return;
    if (this.sessionSyncTimer) {
      clearTimeout(this.sessionSyncTimer);
    }
    this.sessionSyncTimer = setTimeout(() => {
      this.sessionSyncTimer = null;
      void this.flushBoundSessionExport();
    }, 800);
    this.sessionSyncTimer.unref?.();
  }

  private async flushBoundSessionExport(): Promise<void> {
    const binding = this.sessionSyncBinding;
    if (!binding?.sessionFilePath) return;
    try {
      const status = await this.exportSessionToFile(
        binding.sessionFilePath,
        binding.statusFilePath,
      );
      binding.onSessionExported?.(status);
    } catch {
      // Non-fatal: manual "Sync Cookie" button remains available
    }
  }

  private attachNetworkCapture(win: ElectronCbgBrowserWindow): void {
    const dbg = win.webContents.debugger;
    try {
      if (!dbg.isAttached()) {
        dbg.attach('1.3');
      }
      void dbg.sendCommand('Network.enable');
    } catch {
      // Non-fatal: even if debugger attach fails, URL-based + DOM fallback still works
      return;
    }

    dbg.on('message', (_event, method, params) => {
      if (method === 'Network.responseReceived') {
        const requestId = typeof params.requestId === 'string' ? params.requestId : '';
        const response = params.response as { url?: string; status?: number } | undefined;
        const url = response?.url ?? '';
        if (!requestId || !url) return;

        if (url.includes('/cgi/api/get_equip_detail')) {
          this.trackedRequests.set(requestId, { kind: 'detail', url });
        } else if (
          url.includes('/cgi/api/get_equip_desc') ||
          /\/static\/equipdesc\/[^/]+\.json/i.test(url)
        ) {
          this.trackedRequests.set(requestId, { kind: 'desc', url });
        }
      } else if (method === 'Network.loadingFinished') {
        const requestId = typeof params.requestId === 'string' ? params.requestId : '';
        const tracked = this.trackedRequests.get(requestId);
        if (!tracked) return;
        this.trackedRequests.delete(requestId);
        void this.handleCapturedResponse(dbg, requestId, tracked);
      }
    });
  }

  private async handleCapturedResponse(
    dbg: ElectronCbgBrowserWindow['webContents']['debugger'],
    requestId: string,
    tracked: TrackedNetworkRequest,
  ): Promise<void> {
    try {
      const res = (await dbg.sendCommand('Network.getResponseBody', {
        requestId,
      })) as { body?: string; base64Encoded?: boolean } | null;

      if (!res?.body) return;
      const bodyText = res.base64Encoded
        ? Buffer.from(res.body, 'base64').toString('utf8')
        : res.body;

      const parsed = JSON.parse(bodyText) as Record<string, unknown>;

      if (tracked.kind === 'detail') {
        if (parsed.status === 1 && parsed.equip && typeof parsed.equip === 'object') {
          const equip = parsed.equip as CbgDetailEnvelope;
          const nextSn = equip.ordersn ?? this.state.detectedOrdersn;
          this.resetCapturedForNewOrder(nextSn);
          this.capturedDetail = equip;
          if (nextSn) this.capturedOrdersn = nextSn;

          const hasDesc = Boolean(equip.equip_desc || this.capturedEquipDescRaw);
          this.state = {
            ...this.state,
            canExtract: true,
            ...(equip.serverid !== undefined
              ? { detectedServerId: String(equip.serverid) }
              : {}),
            ...(equip.ordersn ? { detectedOrdersn: equip.ordersn } : {}),
            statusText: hasDesc
              ? '已捕获藏宝阁实时详情与角色数据，可点击「一键提取当前角色」'
              : '已捕获实时挂牌价格与元数据，正在等待角色详细数据...',
          };
          this.emit('ready_to_extract');
        }
      } else if (tracked.kind === 'desc') {
        if ('equip_desc' in parsed) {
          let descOrdersn: string | undefined;
          const snMatch = tracked.url.match(/\/([A-Za-z0-9_-]+)\.json/i);
          if (snMatch) {
            descOrdersn = snMatch[1];
          } else {
            try {
              const u = new URL(tracked.url);
              descOrdersn = u.searchParams.get('ordersn') || undefined;
            } catch {
              // ignore URL parse failures
            }
          }
          if (descOrdersn) {
            this.resetCapturedForNewOrder(descOrdersn);
            this.capturedOrdersn = descOrdersn;
          }
          this.capturedEquipDescRaw = bodyText;

          this.state = {
            ...this.state,
            canExtract: true,
            ...(descOrdersn ? { detectedOrdersn: descOrdersn } : {}),
            statusText: this.capturedDetail
              ? '已捕获实时价格与完整角色数据，可点击「一键提取当前角色」'
              : '已捕获完整角色数据，可点击「一键提取当前角色」',
          };
          this.emit('ready_to_extract');
        }
      }
    } catch {
      // Ignore malformed/aborted network responses
    }
  }

  async openBrowser(url?: string): Promise<CbgBrowserState> {
    const safeUrl = resolveSafeBrowserUrl(url);
    if (!safeUrl.ok) {
      this.emit('error', { error: safeUrl.error });
      throw new Error(safeUrl.error);
    }

    const runtime = this.getRuntime();
    if (!runtime) {
      const errorMsg = '当前环境未运行在 Electron 主进程中，无法打开内置藏宝阁浏览器';
      this.state = {
        isOpen: false,
        currentUrl: safeUrl.url,
        canExtract: false,
        statusText: errorMsg,
      };
      this.emit('error', { error: errorMsg });
      return this.getState();
    }

    const targetUrl = safeUrl.url;

    if (this.win && !this.win.isDestroyed()) {
      this.win.show();
      this.win.focus();
      if (url && url.trim()) {
        await this.win.loadURL(targetUrl, { userAgent: CBG_MOBILE_UA });
      }
      return this.getState();
    }

    this.capturedDetail = null;
    this.capturedEquipDescRaw = null;
    this.capturedOrdersn = null;
    this.trackedRequests.clear();

    const win = new runtime.BrowserWindow({
      width: 1120,
      height: 820,
      minWidth: 420,
      minHeight: 640,
      title: '藏宝阁内置浏览与一键提取（如需登录请手动操作）',
      autoHideMenuBar: true,
      webPreferences: {
        partition: 'persist:cbg',
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    this.win = win;

    // Prevent untracked popup windows (`window.open` / `target="_blank"`);
    // redirect valid CBG/NetEase HTTP(S) popups into the same tracked window.
    if (typeof win.webContents.setWindowOpenHandler === 'function') {
      win.webContents.setWindowOpenHandler(({ url: popupUrl }) => {
        if (popupUrl && isSafeInWindowRedirect(popupUrl) && !win.isDestroyed()) {
          void win.loadURL(popupUrl, { userAgent: CBG_MOBILE_UA });
        }
        return { action: 'deny' };
      });
    }

    // Block any renderer-initiated navigation to non-HTTP(S) schemes (e.g. file:, javascript:)
    win.webContents.on('will-navigate', (event, nextUrl) => {
      try {
        const parsed = new URL(nextUrl);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          event.preventDefault?.();
        }
      } catch {
        event.preventDefault?.();
      }
    });

    this.attachNetworkCapture(win);

    win.webContents.on('did-navigate', (_e, nextUrl) => {
      this.updateNavigation(nextUrl);
    });
    win.webContents.on('did-navigate-in-page', (_e, nextUrl) => {
      this.updateNavigation(nextUrl);
    });
    win.on('closed', () => {
      this.win = null;
      this.trackedRequests.clear();
      this.state = {
        isOpen: false,
        currentUrl: '',
        canExtract: false,
        statusText: '内置藏宝阁浏览器已关闭',
      };
      this.emit('closed');
      if (this.sessionSyncTimer) {
        clearTimeout(this.sessionSyncTimer);
        this.sessionSyncTimer = null;
      }
      if (this.sessionSyncBinding?.sessionFilePath) {
        void this.flushBoundSessionExport();
      }
    });

    this.state = {
      isOpen: true,
      currentUrl: targetUrl,
      canExtract: parseCbgUrl(targetUrl).isValid,
      statusText: safeUrl.fellBackToHome
        ? '输入内容不含有效链接，已为您打开藏宝阁首页'
        : '正在加载藏宝阁页面...',
    };

    await win.loadURL(targetUrl, { userAgent: CBG_MOBILE_UA });
    this.updateNavigation(win.webContents.getURL() || targetUrl);
    return this.getState();
  }

  /**
   * Opens the visible `persist:cbg` BrowserWindow directly to the CBG server listing page
   * so the user can manually log in or complete any CAPTCHA verification.
   * NEVER attempts to auto-solve or bypass login walls or CAPTCHAs.
   */
  async openLoginSessionWindow(
    serverId?: number,
    options?: OpenLoginSessionWindowOptions,
  ): Promise<CbgBrowserState> {
    if (options) {
      this.sessionSyncBinding = { ...options };
    }
    const targetUrl =
      typeof serverId === 'number' && Number.isFinite(serverId) && serverId > 0
        ? `https://my.cbg.163.com/cgi/mweb/pl?search_type=role&serverid=${Math.floor(serverId)}`
        : DEFAULT_CBG_HOME_URL;
    return this.openBrowser(targetUrl);
  }

  /**
   * Exports cookies from Electron's `persist:cbg` session (filtered to `*.163.com`)
   * to `targetPath` (`cbg_session.json`) with strict `0o600` permissions, and writes
   * a redacted `cbg_session_status.json` (zero cookie values) beside it.
   */
  async exportSessionToFile(
    targetPath: string,
    statusTargetPath?: string,
  ): Promise<CbgGoldSessionStatus> {
    const runtime = this.getRuntime();
    const resolvedStatusPath =
      statusTargetPath ?? path.join(path.dirname(targetPath), 'cbg_session_status.json');
    const nowIso = new Date().toISOString();

    if (!runtime?.session?.fromPartition) {
      const fallbackStatus: CbgGoldSessionStatus = {
        status: 'unknown',
        checked_at: nowIso,
        session_updated_at: null,
        cookie_count: 0,
        last_error_code: 'no_electron_session',
        last_error_msg: '当前运行环境无法访问 Electron persist:cbg 会话 Cookie',
      };
      return fallbackStatus;
    }

    const partitionSession = runtime.session.fromPartition(CBG_PARTITION);
    const rawCookies = await partitionSession.cookies.get({});
    const exportedCookies = mapElectronCookiesToExport(rawCookies);
    const cookieHeader = buildCookieHeader(exportedCookies);

    // Preserve previous verification status if cookies didn't vanish or change
    // (including when Python cbg_gold_client updated cbg_session_status.json to "valid"
    // without rewriting cbg_session.json).
    const existingSession = readJsonFileSafe<Partial<ExportedCbgSessionFile>>(targetPath);
    const existingStatus = readJsonFileSafe<Partial<CbgGoldSessionStatus>>(resolvedStatusPath);
    const cookieHeaderChanged =
      !existingSession || existingSession.cookie_header !== cookieHeader;

    let sessionStatus: CbgGoldSessionStatusValue;
    let verifiedAt: string | null = null;
    let checkedAt: string = nowIso;
    if (exportedCookies.length === 0 || !cookieHeader) {
      sessionStatus = 'missing';
    } else if (
      !cookieHeaderChanged &&
      (existingSession?.status === 'valid' || existingStatus?.status === 'valid')
    ) {
      sessionStatus = 'valid';
      verifiedAt = existingSession?.verified_at ?? existingStatus?.checked_at ?? null;
      checkedAt = existingStatus?.checked_at ?? existingSession?.verified_at ?? nowIso;
    } else {
      sessionStatus = 'unknown';
    }

    const sessionPayload: ExportedCbgSessionFile = {
      version: 1,
      updated_at: nowIso,
      source: 'electron_persist_cbg',
      user_agent: CBG_MOBILE_UA,
      cookie_header: cookieHeader,
      cookies: exportedCookies,
      verified_at: verifiedAt,
      status: sessionStatus,
    };

    writeJsonAtomicWithMode(targetPath, sessionPayload, 0o600);

    const statusPayload: CbgGoldSessionStatus = {
      status: sessionStatus,
      checked_at: checkedAt,
      session_updated_at: nowIso,
      cookie_count: exportedCookies.length,
      last_error_code: sessionStatus === 'missing' ? 'session_missing' : '',
      last_error_msg:
        sessionStatus === 'missing'
          ? '未检测到藏宝阁登录 Cookie，请在内置浏览器登录藏宝阁后再同步'
          : '',
    };

    writeJsonAtomicWithMode(resolvedStatusPath, statusPayload);
    return statusPayload;
  }

  /**
   * Checks CBG session health:
   *  - `liveProbe: false` (default): reads redacted `cbg_session_status.json` (zero network traffic).
   *  - `liveProbe: true`: performs a single polite GET to `/cgi/api/query` using current cookies,
   *    stops immediately on `SESSION_TIMEOUT` or `CAPTCHA_AUTH` (never bypasses CAPTCHA!),
   *    and persists redacted status to `cbg_session_status.json`.
   */
  async probeSessionStatus(
    options?: ProbeSessionStatusOptions,
  ): Promise<CbgGoldSessionStatus> {
    const sessionFilePath = options?.sessionFilePath;
    const statusFilePath =
      options?.statusFilePath ??
      (sessionFilePath
        ? path.join(path.dirname(sessionFilePath), 'cbg_session_status.json')
        : undefined);

    const cachedStatus = statusFilePath
      ? readJsonFileSafe<Partial<CbgGoldSessionStatus>>(statusFilePath)
      : null;

    const cachedSession = sessionFilePath
      ? readJsonFileSafe<Partial<ExportedCbgSessionFile>>(sessionFilePath)
      : null;

    if (!options?.liveProbe) {
      if (cachedStatus && typeof cachedStatus.status === 'string') {
        return {
          status: cachedStatus.status as CbgGoldSessionStatusValue,
          checked_at: cachedStatus.checked_at ?? null,
          session_updated_at:
            cachedStatus.session_updated_at ?? cachedSession?.updated_at ?? null,
          cookie_count:
            typeof cachedStatus.cookie_count === 'number'
              ? cachedStatus.cookie_count
              : Array.isArray(cachedSession?.cookies)
                ? cachedSession.cookies.length
                : 0,
          last_error_code: cachedStatus.last_error_code ?? '',
          last_error_msg: cachedStatus.last_error_msg ?? '',
        };
      }
      if (cachedSession && Array.isArray(cachedSession.cookies) && cachedSession.cookies.length > 0) {
        return {
          status: cachedSession.status ?? 'unknown',
          checked_at: cachedSession.verified_at ?? null,
          session_updated_at: cachedSession.updated_at ?? null,
          cookie_count: cachedSession.cookies.length,
          last_error_code: '',
          last_error_msg: '',
        };
      }
      return {
        status: 'missing',
        checked_at: null,
        session_updated_at: null,
        cookie_count: 0,
        last_error_code: 'session_missing',
        last_error_msg: '尚未同步藏宝阁登录会话，请先登录藏宝阁并同步 Cookie',
      };
    }

    // Live polite single-request probe (never retries or solves CAPTCHA)
    const nowIso = new Date().toISOString();
    let cookieHeader = cachedSession?.cookie_header ?? '';
    let cookieCount = Array.isArray(cachedSession?.cookies)
      ? cachedSession.cookies.length
      : 0;
    let userAgent = cachedSession?.user_agent || CBG_MOBILE_UA;
    let sessionUpdatedAt = cachedSession?.updated_at ?? null;

    const runtime = this.getRuntime();
    if (!cookieHeader && runtime?.session?.fromPartition) {
      try {
        const rawCookies = await runtime.session.fromPartition(CBG_PARTITION).cookies.get({});
        const mapped = mapElectronCookiesToExport(rawCookies);
        cookieHeader = buildCookieHeader(mapped);
        cookieCount = mapped.length;
      } catch {
        // ignore and proceed with empty header
      }
    }

    const persistRedacted = (next: CbgGoldSessionStatus): CbgGoldSessionStatus => {
      if (statusFilePath) {
        try {
          writeJsonAtomicWithMode(statusFilePath, next);
        } catch {
          // non-fatal
        }
      }
      if (sessionFilePath && cachedSession && typeof cachedSession.cookie_header === 'string') {
        try {
          writeJsonAtomicWithMode(
            sessionFilePath,
            {
              ...cachedSession,
              status: next.status,
              verified_at: next.status === 'valid' ? nowIso : cachedSession.verified_at ?? null,
            },
            0o600,
          );
        } catch {
          // non-fatal
        }
      }
      return next;
    };

    if (!cookieHeader || cookieCount === 0) {
      return persistRedacted({
        status: 'missing',
        checked_at: nowIso,
        session_updated_at: sessionUpdatedAt,
        cookie_count: 0,
        last_error_code: 'session_missing',
        last_error_msg: '未检测到藏宝阁 Cookie，请先点击「登录 / 刷新藏宝阁」完成登录',
      });
    }

    const serverId =
      typeof options.serverId === 'number' && Number.isFinite(options.serverId) && options.serverId > 0
        ? Math.floor(options.serverId)
        : 213;
    const probeUrl = `${CBG_SESSION_PROBE_ENDPOINT}?search_type=role&client_type=h5&page=1&count=1&serverid=${serverId}`;
    const fetcher = options.fetchFn ?? this.fetchFn;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SESSION_PROBE_TIMEOUT_MS);

    try {
      const resp = await fetcher(probeUrl, {
        method: 'GET',
        headers: {
          Cookie: cookieHeader,
          'User-Agent': userAgent,
          Referer: `https://my.cbg.163.com/cgi/mweb/pl?search_type=role&serverid=${serverId}`,
          Accept: 'application/json, text/plain, */*',
        },
        signal: controller.signal,
      });

      const robotBlock = resp.headers.get('cbg-robot-block');
      const text = await resp.text();
      let body: Record<string, unknown> | null = null;
      try {
        const parsed = JSON.parse(text) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          body = parsed as Record<string, unknown>;
        }
      } catch {
        body = null;
      }

      const statusNum = typeof body?.status === 'number' ? body.status : undefined;
      const statusCode = typeof body?.status_code === 'string' ? body.status_code : '';
      const msg = typeof body?.msg === 'string' ? body.msg : '';

      if (robotBlock === '1' || statusNum === 3 || statusCode === 'CAPTCHA_AUTH') {
        return persistRedacted({
          status: 'captcha_required',
          checked_at: nowIso,
          session_updated_at: sessionUpdatedAt,
          cookie_count: cookieCount,
          last_error_code: statusCode || 'CAPTCHA_AUTH',
          last_error_msg:
            msg || '藏宝阁触发人机验证，请打开内置浏览器手动完成验证后再同步 Cookie',
        });
      }

      if (statusNum === 2 || statusCode === 'SESSION_TIMEOUT') {
        return persistRedacted({
          status: 'expired',
          checked_at: nowIso,
          session_updated_at: sessionUpdatedAt,
          cookie_count: cookieCount,
          last_error_code: statusCode || 'SESSION_TIMEOUT',
          last_error_msg: msg || '藏宝阁登录会话已过期，请重新登录并同步 Cookie',
        });
      }

      if (resp.status === 401 || resp.status === 403) {
        return persistRedacted({
          status: 'expired',
          checked_at: nowIso,
          session_updated_at: sessionUpdatedAt,
          cookie_count: cookieCount,
          last_error_code: statusCode || `HTTP_${resp.status}`,
          last_error_msg:
            msg || `藏宝阁拒绝访问 (HTTP ${resp.status})，请重新登录并同步 Cookie`,
        });
      }

      if (resp.ok && statusNum === 1) {
        return persistRedacted({
          status: 'valid',
          checked_at: nowIso,
          session_updated_at: sessionUpdatedAt,
          cookie_count: cookieCount,
          last_error_code: '',
          last_error_msg: '',
        });
      }

      return persistRedacted({
        status: 'unknown',
        checked_at: nowIso,
        session_updated_at: sessionUpdatedAt,
        cookie_count: cookieCount,
        last_error_code: statusCode || `http_${resp.status}`,
        last_error_msg: msg || `会话校验返回非常规状态 (HTTP ${resp.status})`,
      });
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      return persistRedacted({
        status: 'unknown',
        checked_at: nowIso,
        session_updated_at: sessionUpdatedAt,
        cookie_count: cookieCount,
        last_error_code: isAbort ? 'probe_timeout' : 'probe_error',
        last_error_msg: isAbort
          ? '校验藏宝阁会话超时（10s），请检查网络后重试'
          : `校验藏宝阁会话失败：${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async closeBrowser(): Promise<void> {
    const win = this.win;
    if (!win || win.isDestroyed()) {
      this.win = null;
      this.state = {
        isOpen: false,
        currentUrl: '',
        canExtract: false,
        statusText: '内置藏宝阁浏览器未打开',
      };
      return;
    }

    try {
      if (win.webContents.debugger.isAttached()) {
        win.webContents.debugger.detach();
      }
    } catch {
      // ignore detach errors
    }

    win.close();
    this.win = null;
    this.trackedRequests.clear();
  }

  private async readDomFallback(win: ElectronCbgBrowserWindow): Promise<DomFallbackSnapshot | null> {
    try {
      const result = await win.webContents.executeJavaScript(
        `(() => {
          const text = (document.body?.innerText || '').slice(0, 4000);
          const priceMatch = text.match(/[¥￥]\\s*([\\d,.]+)/);
          return {
            href: window.location.href,
            title: document.title || '',
            priceText: priceMatch ? priceMatch[1] : '',
            bodySnippet: text.slice(0, 500)
          };
        })()`,
        false,
      );
      return (result as DomFallbackSnapshot) ?? null;
    } catch {
      return null;
    }
  }

  async extractFromBrowser(): Promise<CbgImportResult> {
    if (!this.win || this.win.isDestroyed()) {
      return {
        ok: false,
        warnings: [],
        error: '内置藏宝阁浏览器尚未打开，请先打开角色详情页后再提取。',
      };
    }

    const currentUrl = this.win.webContents.getURL() || this.state.currentUrl;
    let parsedUrl = parseCbgUrl(currentUrl);
    const warnings: string[] = [];

    // DOM fallback to recover URL & visible price if webContents.getURL() lagged SPA state
    let domPriceFen: number | undefined;
    if (!parsedUrl.isValid || (!this.capturedDetail?.price && !parsedUrl.sharePriceFen)) {
      const dom = await this.readDomFallback(this.win);
      if (dom?.href && !parsedUrl.isValid) {
        parsedUrl = parseCbgUrl(dom.href);
      }
      if (dom?.priceText) {
        const cleaned = Number(dom.priceText.replace(/,/g, ''));
        if (Number.isFinite(cleaned) && cleaned > 0) {
          domPriceFen = Math.round(cleaned * 100);
        }
      }
    }

    const serverId =
      parsedUrl.serverId ||
      (this.capturedDetail?.serverid !== undefined
        ? String(this.capturedDetail.serverid)
        : '') ||
      this.state.detectedServerId ||
      '';
    const ordersn =
      parsedUrl.ordersn ||
      this.capturedDetail?.ordersn ||
      this.state.detectedOrdersn ||
      '';

    // Guard against stale captured payloads from a previously viewed character
    const matchingDetail =
      this.capturedDetail &&
      (!ordersn || !this.capturedDetail.ordersn || this.capturedDetail.ordersn === ordersn)
        ? this.capturedDetail
        : null;
    const matchingDescRaw =
      this.capturedEquipDescRaw &&
      (!ordersn || !this.capturedOrdersn || this.capturedOrdersn === ordersn)
        ? this.capturedEquipDescRaw
        : null;

    // Determine raw equip_desc payload: matching CDP desc > matching CDP detail.equip_desc > Tier-1 desc fetch
    let rawSource: string | Record<string, unknown> | null = null;
    if (matchingDescRaw) {
      rawSource = matchingDescRaw;
    } else if (matchingDetail?.equip_desc) {
      rawSource = { equip: matchingDetail };
    } else if (serverId && ordersn) {
      const fetched = await this.directDescFetcher(serverId, ordersn);
      if (fetched.ok && fetched.rawJson) {
        rawSource = fetched.rawJson;
        warnings.push('页面数据来自缓存未触发网络回包，已自动通过公开 equip_desc 接口补全完整角色属性。');
      } else {
        return {
          ok: false,
          warnings,
          requiresBrowser: true,
          error:
            fetched.error ??
            '尚未捕获到角色详情数据，请在内置浏览器中完成登录并刷新当前角色详情页后重试。',
        };
      }
    } else {
      return {
        ok: false,
        warnings,
        requiresBrowser: true,
        error: '当前页面不是有效的梦幻西游手游藏宝阁角色详情页，请先进入某个角色详情后再点击提取。',
      };
    }

    const { dict, warnings: dictWarnings } = await this.dictManager.getDictionaries({
      allowNetwork: true,
    });
    warnings.push(...dictWarnings);

    const effectiveEnvelope: CbgDetailEnvelope | undefined = matchingDetail
      ? {
          ...matchingDetail,
          ...(matchingDetail.price === undefined && domPriceFen !== undefined
            ? { price: domPriceFen }
            : {}),
        }
      : domPriceFen !== undefined
        ? { price: domPriceFen }
        : undefined;

    try {
      const { snapshot, warnings: decodeWarnings } = decodeEquipDescToSnapshot(rawSource, {
        dict,
        sourceType: 'cbg_browser',
        sourceUrl: currentUrl || parsedUrl.normalizedUrl,
        serverId,
        ordersn,
        sharePriceFen: parsedUrl.sharePriceFen,
        detailEnvelope: effectiveEnvelope,
        extraWarnings: warnings,
      });

      this.emit('extracted', { snapshot });
      return {
        ok: true,
        snapshot,
        rawPayload: typeof rawSource === 'string' ? JSON.parse(rawSource) : rawSource,
        warnings: decodeWarnings,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.emit('error', { error: message });
      return {
        ok: false,
        warnings,
        error: `解析浏览器捕获的藏宝阁数据失败：${message}`,
      };
    }
  }
}
