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

import type { MainEventEmitter } from '../../main';
import type {
  CbgBrowserEvent,
  CbgBrowserState,
  CbgImportResult,
} from '../../../src/shared/types';
import { decodeEquipDescToSnapshot } from './decoder';
import type { CbgDictionaryManager } from './dictionary';
import type {
  CbgDetailEnvelope,
  ElectronCbgBrowserWindow,
  ElectronCbgRuntime,
} from './types';
import { parseCbgUrl } from './url-parser';

const DEFAULT_CBG_HOME_URL = 'https://my.cbg.163.com/cgi/mweb/';
const CBG_MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';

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

  constructor(options: {
    events?: Pick<MainEventEmitter, 'emitCbgBrowserEvent'>;
    dictManager: CbgDictionaryManager;
    directDescFetcher: (
      serverId: string,
      ordersn: string,
    ) => Promise<{ ok: boolean; rawJson?: string; error?: string }>;
    electronRuntime?: ElectronCbgRuntime | null;
  }) {
    this.events = options.events;
    this.dictManager = options.dictManager;
    this.directDescFetcher = options.directDescFetcher;
    this.runtimeOverride = options.electronRuntime;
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
