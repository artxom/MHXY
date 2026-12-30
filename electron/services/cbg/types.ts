/**
 * Internal types for the MHXY CBG (藏宝阁) Importer service.
 */

import type { MainEventEmitter } from '../../main';
import type { Race, RoleArchetype } from '../../../src/shared/types';

export interface CbgServerArea {
  area_name: string;
  servers: Array<{
    serverid: number | string;
    server_name: string;
  }>;
}

export interface CbgGemEntry {
  0: string;   // gem name (e.g. 黑宝石)
  1: string;   // stat name (e.g. 速度)
  2: number[]; // stat values for level 1..15
  3?: number[];
  4?: string;
}

export interface CbgItemEntry {
  cName: string;
  ytype?: string;
  useKind?: string;
  ymsg?: number | string;
}

export interface CbgTexiaoEntry {
  cName: string;
  cEffect: string;
  calcParams?: number[];
  iParamType?: number;
}

export interface CbgSpiritSuitEntry {
  cName: string;
  cDesc: string;
  suit_level?: string | number;
}

export interface CbgFabaoBasicEntry {
  name: string;
  iGroup: number;
  iMaxYang?: number;
  iMaxYin?: number;
  cYangEffect?: string;
  cYinEffect?: string;
  cSYangEffect?: string;
  cSYinEffect?: string;
  cTYangEffect?: string;
  cTYinEffect?: string;
}

export interface CbgRuneSeasonEntry {
  names: string[];
  iInvalidTime?: number;
  iTradeEndTime?: number;
}

export interface CbgRuneWhiteEntry {
  mxPercentRange1: [number, number];
  mxPercentRange2?: [number, number];
  mxPercentRange3?: [number, number];
  cProp1?: string;
  cProp2?: string;
  cProp3?: string;
}

export interface CbgDictionaries {
  /** Flat map: serverId -> "area_name·server_name" */
  servers: Record<string, string>;
  info_school: Array<[number, string]>;
  info_gem: Record<string, [string, string, number[], ...unknown[]]>;
  info_prop: Record<string, string>;
  info_PropPercentList: Record<string, number>;
  info_yskind2point: Record<string, string>;
  info_yseffect: Record<string, string>;
  infotexiao: Record<string, CbgTexiaoEntry>;
  infoequip_special: Record<string, { cName: string }>;
  infoequipspiritsuit: Record<string, CbgSpiritSuitEntry>;
  info_formation: Record<string, string>;
  infoorgskill: Record<string, { cName: string }>;
  infoskill: Record<string, { name: string }>;
  info_rune_season: Record<string, CbgRuneSeasonEntry>;
  info_rune_white: Record<string, Record<string, Record<string, CbgRuneWhiteEntry>>>;
  infoequip_rune?: Record<string, { iLv: number; iPos: number; iType: number; [key: string]: unknown }>;
  info_preciousbeast_fashioninfo?: Record<
    string,
    {
      fashion_id?: string | number;
      fashion_name?: string;
      skill_id?: string | number;
      precious_type?: string | number;
      [key: string]: unknown;
    }
  >;
  infoxingyinskill: Record<string, { cName: string; cDesc: string }>;
  xingyin: Record<string, { cName?: string } | string>;
  info_fb_basic_info: Record<string, CbgFabaoBasicEntry>;
  infobeast: Record<string, { name: string }>;
  infobeastskill: Record<string, { cName: string; iSkillType?: number }>;
  infopetequipitem: Record<string, { cName: string }>;
  infobeastgemskill: Record<string, { cDesc1: string; cDesc2: string }>;
  special_advanced_skill_pet_from_cbg: Record<string, unknown>;
  infomount: Record<string, { cName: string }>;
  info_meridian: Record<string, Record<string, { name: string }>>;
  infoitem: Record<string, CbgItemEntry>;
}

export interface CbgDetailEnvelope {
  price?: number;
  serverid?: number | string;
  server_name?: string;
  ordersn?: string;
  equip_name?: string;
  equip_level?: number;
  highlights?: string[] | string;
  equip_desc?: string | Record<string, unknown>;
  status?: number;
  fair_show_end_time?: string;
  collect_num?: number;
}

export interface CreateCbgServiceOptions {
  events?: Pick<MainEventEmitter, 'emitCbgBrowserEvent'>;
  cacheDir?: string;
  /** Custom fetch implementation (primarily for unit tests) */
  fetchFn?: typeof fetch;
  /** Disable live CDN dictionary fetch (e.g. offline test mode) */
  disableCdnDictionaries?: boolean;
  /** Optional custom dictionary override */
  dictionaryOverride?: Partial<CbgDictionaries>;
  /** Optional injected Electron runtime for testing BrowserWindow integration */
  electronRuntime?: ElectronCbgRuntime | null;
}

export interface ElectronCbgDebugger {
  attach(protocolVersion?: string): void;
  detach(): void;
  isAttached(): boolean;
  sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>;
  on(
    event: 'message',
    listener: (_event: unknown, method: string, params: Record<string, unknown>) => void,
  ): void;
  on(event: 'detach', listener: (_event: unknown, reason: string) => void): void;
}

export interface ElectronCbgWebContents {
  debugger: ElectronCbgDebugger;
  getURL(): string;
  executeJavaScript(code: string, userGesture?: boolean): Promise<unknown>;
  setWindowOpenHandler?: (
    handler: (details: { url: string }) => { action: 'allow' | 'deny' },
  ) => void;
  on(
    event: 'did-navigate' | 'did-navigate-in-page' | 'will-navigate',
    listener: (event: { preventDefault?: () => void }, url: string) => void,
  ): void;
  on(event: 'did-finish-load', listener: () => void): void;
}

export interface ElectronCbgBrowserWindow {
  webContents: ElectronCbgWebContents;
  isDestroyed(): boolean;
  loadURL(url: string, options?: { userAgent?: string }): Promise<void> | void;
  show(): void;
  focus(): void;
  close(): void;
  on(event: 'closed', listener: () => void): void;
}

export interface ElectronCbgCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expirationDate?: number;
  httpOnly?: boolean;
  secure?: boolean;
}

export interface ElectronCbgSession {
  cookies: {
    get(filter: Record<string, unknown>): Promise<ElectronCbgCookie[]>;
  };
}

export interface ElectronCbgRuntime {
  app?: {
    getPath(name: string): string;
  };
  session?: {
    fromPartition(partition: string): ElectronCbgSession;
  };
  BrowserWindow: new (options: Record<string, unknown>) => ElectronCbgBrowserWindow;
}

export const SECT_METADATA: Record<number, { race: Race; role: RoleArchetype }> = {
  1: { race: 'human', role: 'physical' },   // 大唐官府
  2: { race: 'human', role: 'seal' },       // 方寸山
  3: { race: 'immortal', role: 'magic' },   // 龙宫
  4: { race: 'immortal', role: 'support' }, // 普陀山
  5: { race: 'demon', role: 'support' },    // 阴曹地府
  6: { race: 'demon', role: 'physical' },   // 狮驼岭
  7: { race: 'demon', role: 'magic' },      // 魔王寨
  8: { race: 'human', role: 'support' },    // 化生寺
  9: { race: 'immortal', role: 'physical' },// 月宫
  11: { race: 'human', role: 'seal' },      // 女儿村
  12: { race: 'demon', role: 'magic' },     // 小雷音
  13: { race: 'immortal', role: 'physical' },// 花果山
  14: { race: 'immortal', role: 'magic' },  // 须弥海
  15: { race: 'demon', role: 'seal' },      // 盘丝洞
};
