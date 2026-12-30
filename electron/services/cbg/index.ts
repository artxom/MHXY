/**
 * MHXY CBG (藏宝阁) Importer Service — Entrypoint
 *
 * Implements `CbgServiceContract` (`electron/main.ts` & `src/shared/ipc.ts`):
 *  - Tier 1: Zero-login direct HTTP fetch via `GET /cgi/api/get_equip_desc` (307 -> CDN JSON)
 *            + cached official CDN dictionaries (`all_server_list.js`, `game_auto_config.js`)
 *            with complete offline fallback.
 *  - Tier 2: Embedded Electron `BrowserWindow` (`persist:cbg`) with CDP `Network.getResponseBody`
 *            capture of `get_equip_detail` (live price/highlights) and `get_equip_desc`.
 *  - Local JSON import supporting both raw CBG `equip_desc` JSON and decoded `CharacterSnapshot`.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { CbgServiceContract } from '../../main';
import type {
  CbgImportResult,
  CharacterSnapshot,
  ParsedCbgUrl,
} from '../../../src/shared/types';
import {
  CbgBrowserManager,
  resolveElectronRuntime,
  resolveSafeBrowserUrl,
} from './browser';
import {
  CBG_BOUND_TRADE_OFFSET_SEC,
  CBG_ITEM_ID_BAOSHICHUI,
  CBG_ITEM_ID_SHENDOUDOU,
  classifyItemTradeState,
  decodeEquipDescToSnapshot,
  extractItemTradeBreakdown,
  isCharacterSnapshot,
} from './decoder';
import { CbgDictionaryManager, extractJsonObjectFromJs } from './dictionary';
import { OFFLINE_FALLBACK_DICT } from './offline-fallback';
import type { CreateCbgServiceOptions } from './types';
import { parseCbgUrl } from './url-parser';

const DIRECT_FETCH_TIMEOUT_MS = 15_000;
const CBG_EQUIP_DESC_ENDPOINT = 'https://my.cbg.163.com/cgi/api/get_equip_desc';
const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';

function resolveDefaultCacheDir(explicitCacheDir?: string): string {
  if (explicitCacheDir) return explicitCacheDir;
  const rt = resolveElectronRuntime();
  try {
    if (rt?.app) {
      return path.join(rt.app.getPath('userData'), 'cbg-cache');
    }
  } catch {
    // app may not be ready yet in test context
  }
  return path.join(os.tmpdir(), 'mhxy-cbg-cache');
}

/**
 * Helper to load bundled real CBG fixture files (`fixtures/cbg-sample-raw.json` and
 * `fixtures/cbg-sample.json`) for demos, diagnostics, and tests.
 */
export function loadBundledSampleFixture(fixturesDir?: string): {
  rawJson: string;
  snapshot: CharacterSnapshot;
  rawPath: string;
  snapshotPath: string;
} {
  const baseDir = fixturesDir ?? path.resolve(process.cwd(), 'fixtures');
  const rawPath = path.join(baseDir, 'cbg-sample-raw.json');
  const snapshotPath = path.join(baseDir, 'cbg-sample.json');
  const rawJson = fs.readFileSync(rawPath, 'utf8');
  const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8')) as CharacterSnapshot;
  return { rawJson, snapshot, rawPath, snapshotPath };
}

export interface CbgServiceInternalContract extends CbgServiceContract {
  getBrowserManager(): CbgBrowserManager;
  getDictionaryManager(): CbgDictionaryManager;
}

export function createCbgService(options?: CreateCbgServiceOptions): CbgServiceInternalContract {
  const fetchFn = options?.fetchFn ?? globalThis.fetch;
  const dictManager = new CbgDictionaryManager({
    cacheDir: resolveDefaultCacheDir(options?.cacheDir),
    fetchFn,
    disableCdn: options?.disableCdnDictionaries,
    override: options?.dictionaryOverride,
  });

  async function fetchEquipDescRaw(
    serverId: string,
    ordersn: string,
  ): Promise<{
    ok: boolean;
    rawJson?: string;
    requiresBrowser?: boolean;
    error?: string;
  }> {
    const endpoint = `${CBG_EQUIP_DESC_ENDPOINT}?serverid=${encodeURIComponent(serverId)}&ordersn=${encodeURIComponent(ordersn)}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), DIRECT_FETCH_TIMEOUT_MS);

    try {
      const res = await fetchFn(endpoint, {
        method: 'GET',
        redirect: 'follow',
        headers: {
          'User-Agent': MOBILE_UA,
          Referer: `https://my.cbg.163.com/cgi/mweb/equip/${serverId}/${ordersn}`,
          Accept: 'application/json, text/plain, */*',
        },
        signal: controller.signal,
      });

      if (res.status === 404) {
        return {
          ok: false,
          requiresBrowser: true,
          error: '未找到该角色公开快照（可能已下架或链接编号有误），可尝试在内置浏览器中打开确认。',
        };
      }
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          requiresBrowser: true,
          error: `藏宝阁接口拒绝匿名访问 (HTTP ${res.status})，请使用内置浏览器登录后提取。`,
        };
      }
      if (!res.ok) {
        return {
          ok: false,
          requiresBrowser: true,
          error: `藏宝阁接口请求失败 (HTTP ${res.status})，请稍后重试或使用内置浏览器提取。`,
        };
      }

      const text = await res.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        return {
          ok: false,
          requiresBrowser: true,
          error: '藏宝阁返回非 JSON 内容（可能触发登录页或风控提示），请改用内置浏览器手动打开并提取。',
        };
      }

      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const obj = parsed as Record<string, unknown>;
        if (obj.status === 2 || obj.status_code === 'SESSION_TIMEOUT') {
          return {
            ok: false,
            requiresBrowser: true,
            error:
              typeof obj.msg === 'string'
                ? `${obj.msg}，请使用内置浏览器手动登录后点击「一键提取」。`
                : '藏宝阁要求登录后查看，请使用内置浏览器手动登录后提取。',
          };
        }
        if ('equip_desc' in obj || 'basic' in obj) {
          return { ok: true, rawJson: text };
        }
      }

      return {
        ok: false,
        requiresBrowser: true,
        error: '藏宝阁响应中缺少 equip_desc 角色数据，请改用内置浏览器提取。',
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === 'AbortError';
      return {
        ok: false,
        requiresBrowser: true,
        error: isAbort
          ? '直连藏宝阁超时（15s），请检查网络或尝试使用内置浏览器打开。'
          : `直连藏宝阁失败：${err instanceof Error ? err.message : String(err)}`,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  const browserManager = new CbgBrowserManager({
    events: options?.events,
    dictManager,
    directDescFetcher: fetchEquipDescRaw,
    electronRuntime: options?.electronRuntime,
    fetchFn,
  });

  return {
    getBrowserManager(): CbgBrowserManager {
      return browserManager;
    },
    getDictionaryManager(): CbgDictionaryManager {
      return dictManager;
    },
    cbg: {
      async parseUrl(url: string): Promise<ParsedCbgUrl> {
        return parseCbgUrl(url);
      },

      async importDirect(url: string): Promise<CbgImportResult> {
        const parsed = parseCbgUrl(url);
        if (!parsed.isValid) {
          return {
            ok: false,
            warnings: [],
            error: parsed.error ?? '无效的藏宝阁链接',
          };
        }

        const [fetched, dictResult] = await Promise.all([
          fetchEquipDescRaw(parsed.serverId, parsed.ordersn),
          dictManager.getDictionaries({ allowNetwork: true }),
        ]);

        if (!fetched.ok || !fetched.rawJson) {
          return {
            ok: false,
            warnings: dictResult.warnings,
            requiresBrowser: fetched.requiresBrowser ?? true,
            error: fetched.error ?? '直连拉取角色数据失败',
          };
        }

        try {
          const { snapshot, warnings } = decodeEquipDescToSnapshot(fetched.rawJson, {
            dict: dictResult.dict,
            sourceType: 'cbg_direct',
            sourceUrl: parsed.rawUrl,
            serverId: parsed.serverId,
            ordersn: parsed.ordersn,
            sharePriceFen: parsed.sharePriceFen,
            extraWarnings: dictResult.warnings,
          });
          return {
            ok: true,
            snapshot,
            rawPayload: JSON.parse(fetched.rawJson),
            warnings,
          };
        } catch (err) {
          return {
            ok: false,
            warnings: dictResult.warnings,
            requiresBrowser: true,
            error: `解析藏宝阁角色数据失败：${err instanceof Error ? err.message : String(err)}`,
          };
        }
      },

      async openBrowser(url?: string) {
        return browserManager.openBrowser(url);
      },

      async closeBrowser() {
        await browserManager.closeBrowser();
      },

      async getBrowserState() {
        return browserManager.getState();
      },

      async extractFromBrowser() {
        return browserManager.extractFromBrowser();
      },

      async importJson(
        rawJson: string | Record<string, unknown>,
        sourceUrl?: string,
      ): Promise<CbgImportResult> {
        let parsedObj: unknown;
        try {
          parsedObj = typeof rawJson === 'string' ? JSON.parse(rawJson) : rawJson;
        } catch (err) {
          return {
            ok: false,
            warnings: [],
            error: `JSON 解析失败：${err instanceof Error ? err.message : String(err)}`,
          };
        }

        if (!parsedObj || typeof parsedObj !== 'object' || Array.isArray(parsedObj)) {
          return {
            ok: false,
            warnings: [],
            error: '导入的 JSON 必须是有效的对象（支持原始 CBG equip_desc 或已解析的 CharacterSnapshot）',
          };
        }

        // Case 1: Already a decoded CharacterSnapshot
        if (isCharacterSnapshot(parsedObj)) {
          const cloned: CharacterSnapshot = {
            ...parsedObj,
            sourceType: 'cbg_json_import',
            ...(sourceUrl ? { sourceUrl } : {}),
          };
          return {
            ok: true,
            snapshot: cloned,
            rawPayload: parsedObj,
            warnings: cloned.completenessWarnings ?? [],
          };
        }

        // Case 2: Raw CBG equip_desc / get_equip_detail JSON
        const parsedUrl = sourceUrl ? parseCbgUrl(sourceUrl) : undefined;
        const { dict, warnings: dictWarnings } = await dictManager.getDictionaries({
          allowNetwork: false,
        });

        try {
          const { snapshot, warnings } = decodeEquipDescToSnapshot(
            typeof rawJson === 'string' ? rawJson : (parsedObj as Record<string, unknown>),
            {
              dict,
              sourceType: 'cbg_json_import',
              sourceUrl: parsedUrl?.isValid ? parsedUrl.rawUrl : sourceUrl,
              serverId: parsedUrl?.isValid ? parsedUrl.serverId : undefined,
              ordersn: parsedUrl?.isValid ? parsedUrl.ordersn : undefined,
              sharePriceFen: parsedUrl?.isValid ? parsedUrl.sharePriceFen : undefined,
              extraWarnings: dictWarnings,
            },
          );
          return {
            ok: true,
            snapshot,
            rawPayload: parsedObj,
            warnings,
          };
        } catch (err) {
          return {
            ok: false,
            warnings: dictWarnings,
            error: `未能识别为有效的藏宝阁原始数据或角色快照：${err instanceof Error ? err.message : String(err)}`,
          };
        }
      },
    },

    async dispose(): Promise<void> {
      await browserManager.closeBrowser();
    },
  };
}

export {
  parseCbgUrl,
  resolveSafeBrowserUrl,
  decodeEquipDescToSnapshot,
  classifyItemTradeState,
  extractItemTradeBreakdown,
  CBG_ITEM_ID_SHENDOUDOU,
  CBG_ITEM_ID_BAOSHICHUI,
  CBG_BOUND_TRADE_OFFSET_SEC,
  isCharacterSnapshot,
  extractJsonObjectFromJs,
  CbgBrowserManager,
  CbgDictionaryManager,
  OFFLINE_FALLBACK_DICT,
};
export type { CreateCbgServiceOptions, CbgDictionaries, CbgDetailEnvelope } from './types';
