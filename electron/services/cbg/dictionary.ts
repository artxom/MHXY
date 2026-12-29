/**
 * Public CBG CDN dictionary fetcher & disk cache manager.
 *
 * Fetches:
 *  - https://cbg-my.res.netease.com/js/all_server_list.js (TTL 7 days)
 *  - https://cbg-my.res.netease.com/js/game_auto_config.js (TTL 24 hours)
 *
 * Strictly strips JS `var ... =` prefix and parses via JSON.parse() — NEVER uses eval() or vm.
 * Falls back gracefully to stale disk cache and then OFFLINE_FALLBACK_DICT.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OFFLINE_FALLBACK_DICT } from './offline-fallback';
import type { CbgDictionaries, CbgServerArea } from './types';

export const CBG_SERVER_LIST_URL = 'https://cbg-my.res.netease.com/js/all_server_list.js';
export const CBG_GAME_CONFIG_URL = 'https://cbg-my.res.netease.com/js/game_auto_config.js';

const SERVER_LIST_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const GAME_CONFIG_TTL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 12_000;

interface CacheEntryMeta {
  fetchedAt: number;
  etag?: string;
}

interface CacheMetaFile {
  servers?: CacheEntryMeta;
  gameConfig?: CacheEntryMeta;
}

/**
 * Safely extract a JSON object assigned to a JS global (e.g. `var CBG_GAME_CONFIG={...};`)
 * using pure JSON.parse without eval/vm.
 */
export function extractJsonObjectFromJs(jsSource: string): Record<string, unknown> {
  const firstBrace = jsSource.indexOf('{');
  const lastBrace = jsSource.lastIndexOf('}');
  if (firstBrace === -1 || lastBrace === -1 || lastBrace <= firstBrace) {
    throw new Error('未能从 JS 字典脚本中提取 JSON 对象边界');
  }
  const slice = jsSource.slice(firstBrace, lastBrace + 1);
  const parsed: unknown = JSON.parse(slice);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('解析得到的 CBG 字典根节点不是有效对象');
  }
  return parsed as Record<string, unknown>;
}

export function flattenServerData(raw: Record<string, unknown>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const areaVal of Object.values(raw)) {
    if (!areaVal || typeof areaVal !== 'object') continue;
    const area = areaVal as Partial<CbgServerArea>;
    const areaName = typeof area.area_name === 'string' ? area.area_name : '';
    if (!Array.isArray(area.servers)) continue;
    for (const srv of area.servers) {
      if (!srv || srv.serverid === undefined || !srv.server_name) continue;
      const key = String(srv.serverid);
      result[key] = areaName ? `${areaName}·${srv.server_name}` : String(srv.server_name);
    }
  }
  return result;
}

function mergeDictionaries(
  base: CbgDictionaries,
  liveGameConfig?: Record<string, unknown> | null,
  liveServers?: Record<string, string> | null,
  override?: Partial<CbgDictionaries>,
): CbgDictionaries {
  const merged: CbgDictionaries = {
    ...base,
    servers: {
      ...base.servers,
      ...(liveServers ?? {}),
    },
  };

  if (liveGameConfig) {
    const mergeRecord = <T extends Record<string, unknown>>(
      fallbackRec: T,
      liveVal: unknown,
    ): T => {
      if (liveVal && typeof liveVal === 'object' && !Array.isArray(liveVal)) {
        return { ...fallbackRec, ...(liveVal as T) };
      }
      return fallbackRec;
    };

    if (Array.isArray(liveGameConfig.info_school)) {
      merged.info_school = liveGameConfig.info_school as CbgDictionaries['info_school'];
    }
    merged.info_gem = mergeRecord(base.info_gem, liveGameConfig.info_gem);
    merged.info_prop = mergeRecord(base.info_prop, liveGameConfig.info_prop);
    merged.info_PropPercentList = mergeRecord(
      base.info_PropPercentList,
      liveGameConfig.info_PropPercentList,
    );
    merged.info_yskind2point = mergeRecord(
      base.info_yskind2point,
      liveGameConfig.info_yskind2point,
    );
    merged.info_yseffect = mergeRecord(base.info_yseffect, liveGameConfig.info_yseffect);
    merged.infotexiao = mergeRecord(base.infotexiao, liveGameConfig.infotexiao);
    merged.infoequip_special = mergeRecord(
      base.infoequip_special,
      liveGameConfig.infoequip_special,
    );
    merged.infoequipspiritsuit = mergeRecord(
      base.infoequipspiritsuit,
      liveGameConfig.infoequipspiritsuit,
    );
    merged.info_formation = mergeRecord(base.info_formation, liveGameConfig.info_formation);
    merged.infoorgskill = mergeRecord(base.infoorgskill, liveGameConfig.infoorgskill);
    merged.infoskill = mergeRecord(base.infoskill, liveGameConfig.infoskill);
    merged.info_rune_season = mergeRecord(base.info_rune_season, liveGameConfig.info_rune_season);
    merged.info_rune_white = mergeRecord(base.info_rune_white, liveGameConfig.info_rune_white);
    merged.infoequip_rune = mergeRecord(base.infoequip_rune ?? {}, liveGameConfig.infoequip_rune);
    merged.info_preciousbeast_fashioninfo = mergeRecord(
      base.info_preciousbeast_fashioninfo ?? {},
      liveGameConfig.info_preciousbeast_fashioninfo,
    );
    merged.infoxingyinskill = mergeRecord(base.infoxingyinskill, liveGameConfig.infoxingyinskill);
    merged.xingyin = mergeRecord(base.xingyin, liveGameConfig.xingyin);
    merged.info_fb_basic_info = mergeRecord(
      base.info_fb_basic_info,
      liveGameConfig.info_fb_basic_info,
    );
    merged.infobeast = mergeRecord(base.infobeast, liveGameConfig.infobeast);
    merged.infobeastskill = mergeRecord(base.infobeastskill, liveGameConfig.infobeastskill);
    merged.infopetequipitem = mergeRecord(base.infopetequipitem, liveGameConfig.infopetequipitem);
    merged.infobeastgemskill = mergeRecord(
      base.infobeastgemskill,
      liveGameConfig.infobeastgemskill,
    );
    merged.special_advanced_skill_pet_from_cbg = mergeRecord(
      base.special_advanced_skill_pet_from_cbg,
      liveGameConfig.special_advanced_skill_pet_from_cbg,
    );
    merged.infomount = mergeRecord(base.infomount, liveGameConfig.infomount);
    merged.info_meridian = mergeRecord(base.info_meridian, liveGameConfig.info_meridian);
    merged.infoitem = mergeRecord(base.infoitem, liveGameConfig.infoitem);
  }

  if (override) {
    return {
      ...merged,
      ...override,
      servers: { ...merged.servers, ...(override.servers ?? {}) },
    };
  }

  return merged;
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export class CbgDictionaryManager {
  private readonly cacheDir: string;
  private readonly fetchFn: typeof fetch;
  private readonly disableCdn: boolean;
  private readonly override?: Partial<CbgDictionaries>;

  private memServers: Record<string, string> | null = null;
  private memGameConfig: Record<string, unknown> | null = null;
  private memMeta: CacheMetaFile | null = null;

  constructor(options?: {
    cacheDir?: string;
    fetchFn?: typeof fetch;
    disableCdn?: boolean;
    override?: Partial<CbgDictionaries>;
  }) {
    this.cacheDir =
      options?.cacheDir ?? path.join(os.tmpdir(), 'mhxy-cbg-dict-cache');
    this.fetchFn = options?.fetchFn ?? globalThis.fetch;
    this.disableCdn = Boolean(options?.disableCdn);
    this.override = options?.override;
  }

  private get metaPath(): string {
    return path.join(this.cacheDir, 'cache-meta.json');
  }

  private get serversCachePath(): string {
    return path.join(this.cacheDir, 'all_server_list.json');
  }

  private get gameConfigCachePath(): string {
    return path.join(this.cacheDir, 'game_auto_config.json');
  }

  private loadMeta(): CacheMetaFile {
    if (!this.memMeta) {
      this.memMeta = readJsonSafe<CacheMetaFile>(this.metaPath) ?? {};
    }
    return this.memMeta;
  }

  private updateMeta(patch: Partial<CacheMetaFile>): void {
    const merged: CacheMetaFile = {
      ...this.loadMeta(),
      ...patch,
    };
    this.memMeta = merged;
    try {
      writeJsonAtomic(this.metaPath, merged);
    } catch {
      // Non-fatal: disk cache write failure should not break decoding
    }
  }

  private async fetchJsObjectWithEtag(
    url: string,
    etag?: string,
  ): Promise<{ status: 200; data: Record<string, unknown>; etag?: string } | { status: 304 }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const headers: Record<string, string> = {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      };
      if (etag) {
        headers['If-None-Match'] = etag;
      }
      const res = await this.fetchFn(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      if (res.status === 304) {
        return { status: 304 };
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const text = await res.text();
      const data = extractJsonObjectFromJs(text);
      const nextEtag = res.headers.get('etag') ?? undefined;
      return { status: 200, data, etag: nextEtag };
    } finally {
      clearTimeout(timer);
    }
  }

  private async ensureServers(allowNetwork: boolean, warnings: string[]): Promise<Record<string, string> | null> {
    if (!this.memServers) {
      this.memServers = readJsonSafe<Record<string, string>>(this.serversCachePath);
    }
    const meta = this.loadMeta();
    const isFresh =
      this.memServers !== null &&
      meta.servers?.fetchedAt !== undefined &&
      Date.now() - meta.servers.fetchedAt < SERVER_LIST_TTL_MS;

    if (isFresh || !allowNetwork || this.disableCdn) {
      return this.memServers;
    }

    try {
      const fetched = await this.fetchJsObjectWithEtag(CBG_SERVER_LIST_URL, meta.servers?.etag);
      if (fetched.status === 304 && this.memServers) {
        this.updateMeta({ servers: { fetchedAt: Date.now(), etag: meta.servers?.etag } });
        return this.memServers;
      }
      if (fetched.status === 200) {
        const flat = flattenServerData(fetched.data);
        if (Object.keys(flat).length > 0) {
          this.memServers = flat;
          try {
            writeJsonAtomic(this.serversCachePath, flat);
          } catch {
            // ignore disk cache errors
          }
          this.updateMeta({ servers: { fetchedAt: Date.now(), etag: fetched.etag } });
        }
      }
    } catch {
      warnings.push('未能在线刷新藏宝阁区服列表，已使用本地/内置区服字典。');
    }
    return this.memServers;
  }

  private async ensureGameConfig(
    allowNetwork: boolean,
    warnings: string[],
  ): Promise<Record<string, unknown> | null> {
    if (!this.memGameConfig) {
      this.memGameConfig = readJsonSafe<Record<string, unknown>>(this.gameConfigCachePath);
    }
    const meta = this.loadMeta();
    const isFresh =
      this.memGameConfig !== null &&
      meta.gameConfig?.fetchedAt !== undefined &&
      Date.now() - meta.gameConfig.fetchedAt < GAME_CONFIG_TTL_MS;

    if (isFresh || !allowNetwork || this.disableCdn) {
      return this.memGameConfig;
    }

    try {
      const fetched = await this.fetchJsObjectWithEtag(
        CBG_GAME_CONFIG_URL,
        meta.gameConfig?.etag,
      );
      if (fetched.status === 304 && this.memGameConfig) {
        this.updateMeta({
          gameConfig: { fetchedAt: Date.now(), etag: meta.gameConfig?.etag },
        });
        return this.memGameConfig;
      }
      if (fetched.status === 200) {
        this.memGameConfig = fetched.data;
        try {
          writeJsonAtomic(this.gameConfigCachePath, fetched.data);
        } catch {
          // ignore disk cache errors
        }
        this.updateMeta({
          gameConfig: { fetchedAt: Date.now(), etag: fetched.etag },
        });
      }
    } catch {
      warnings.push('未能在线刷新藏宝阁游戏字典，已使用本地/内置离线字典。');
    }
    return this.memGameConfig;
  }

  async getDictionaries(options?: {
    allowNetwork?: boolean;
  }): Promise<{ dict: CbgDictionaries; warnings: string[] }> {
    const allowNetwork = options?.allowNetwork ?? true;
    const warnings: string[] = [];

    const [liveServers, liveGameConfig] = await Promise.all([
      this.ensureServers(allowNetwork, warnings),
      this.ensureGameConfig(allowNetwork, warnings),
    ]);

    const dict = mergeDictionaries(
      OFFLINE_FALLBACK_DICT,
      liveGameConfig,
      liveServers,
      this.override,
    );
    return { dict, warnings };
  }

  resolveServerName(serverId: string, dict: CbgDictionaries): string {
    if (!serverId) return '未知区服';
    return dict.servers[String(serverId)] ?? `区服#${serverId}`;
  }
}
