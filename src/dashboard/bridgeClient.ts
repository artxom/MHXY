/**
 * Cloudflare Worker Bridge client for GitHub Pages live dashboard.
 *
 * Handles:
 *  - Public read-only bootstrap & cloud custom template discovery
 *  - Passcode verification (persisted locally in localStorage, never bundled in source)
 *  - Atomic cloud inventory mutations (apply / adjust / clear)
 *  - Cloud custom icon template learning
 *  - On-demand VLM assist (contact sheet cells mode & full screenshot mode)
 *  - Instant local recomputation of `sellable_matches` after every write
 */

import {
  compactItemNameKey,
  formatCategoryDisplay,
  normalizeCategoryKey,
} from '@/components/stall-monitor/previewData';
import type {
  InventoryApplyMode,
  InventoryItemPatch,
  SquadSlotNumber,
  StallCategoryName,
} from '@shared/types';
import type { CloudCustomTemplateRef } from './parser/templateMatcher';
import type {
  CbgGoldSnapshot,
  PublicInventoryState,
  PublicSellableHolder,
  PublicSellableMatch,
  PublicSnapshot,
} from './types';

const BRIDGE_URL_STORAGE_KEY = 'mhxy_bridge_url';
const BRIDGE_PASSCODE_STORAGE_KEY = 'mhxy_bridge_passcode';

export function normalizeBridgeBaseUrl(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (!/^https?:\/\//i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

export function getEnvDefaultBridgeUrl(): string {
  const envVal = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
    ?.VITE_MHXY_BRIDGE_URL;
  return normalizeBridgeBaseUrl(envVal);
}

export function readStoredBridgeUrl(): string {
  if (typeof window !== 'undefined') {
    const q = new URLSearchParams(window.location.search).get('bridge')?.trim();
    if (q) return normalizeBridgeBaseUrl(q);
  }
  try {
    const saved = localStorage.getItem(BRIDGE_URL_STORAGE_KEY);
    if (saved && saved.trim()) {
      return normalizeBridgeBaseUrl(saved);
    }
  } catch {
    // ignore storage access issues
  }
  return getEnvDefaultBridgeUrl();
}

export function saveStoredBridgeUrl(url: string): string {
  const norm = normalizeBridgeBaseUrl(url);
  try {
    if (norm) {
      localStorage.setItem(BRIDGE_URL_STORAGE_KEY, norm);
    } else {
      localStorage.removeItem(BRIDGE_URL_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
  return norm;
}

export function readStoredPasscode(): string {
  try {
    return (localStorage.getItem(BRIDGE_PASSCODE_STORAGE_KEY) ?? '').trim();
  } catch {
    return '';
  }
}

export function saveStoredPasscode(passcode: string): void {
  const cleaned = passcode.trim();
  try {
    if (cleaned) {
      localStorage.setItem(BRIDGE_PASSCODE_STORAGE_KEY, cleaned);
    } else {
      localStorage.removeItem(BRIDGE_PASSCODE_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

export class BridgeUnauthorizedError extends Error {
  constructor(message = '口令不正确或已失效，请重新解锁') {
    super(message);
    this.name = 'BridgeUnauthorizedError';
  }
}

async function parseJsonOrThrow<T>(resp: Response): Promise<T> {
  const text = await resp.text();
  let data: Record<string, unknown> | null = null;
  try {
    data = text ? (JSON.parse(text) as Record<string, unknown>) : null;
  } catch {
    data = null;
  }

  if (resp.status === 401) {
    throw new BridgeUnauthorizedError(
      typeof data?.error === 'string' ? data.error : '口令不正确或已失效',
    );
  }

  if (!resp.ok || data?.ok === false) {
    const msg =
      typeof data?.error === 'string'
        ? data.error
        : `云端接口返回 HTTP ${resp.status}`;
    throw new Error(msg);
  }

  return (data ?? {}) as T;
}

export interface BridgeHealthResponse {
  ok: true;
  version: string;
  owner: string;
  repo: string;
  liveDataBranch: string;
  inventoryBranch: string;
  cbgGoldBranch?: string;
  tokenConfigured: boolean;
  passcodeConfigured: boolean;
  vlmConfigured: boolean;
}

export async function fetchBridgeHealth(baseUrl: string): Promise<BridgeHealthResponse> {
  const url = `${normalizeBridgeBaseUrl(baseUrl)}/api/health`;
  const resp = await fetch(url, { cache: 'no-store' });
  return parseJsonOrThrow<BridgeHealthResponse>(resp);
}

export interface BridgeBootstrapResponse {
  ok: true;
  snapshot: PublicSnapshot;
  inventorySource: string;
  inventorySha: string | null;
  vlmConfigured: boolean;
  fetchedAt: string;
}

export async function fetchBridgeBootstrap(baseUrl: string): Promise<BridgeBootstrapResponse> {
  const url = `${normalizeBridgeBaseUrl(baseUrl)}/api/bootstrap`;
  const resp = await fetch(url, { cache: 'no-store' });
  return parseJsonOrThrow<BridgeBootstrapResponse>(resp);
}

export interface BridgeCbgGoldResponse {
  ok: true;
  initialized: boolean;
  snapshot: CbgGoldSnapshot | null;
  sha?: string | null;
  fetchedAt: string;
}

export async function fetchBridgeCbgGold(baseUrl: string): Promise<BridgeCbgGoldResponse> {
  const url = `${normalizeBridgeBaseUrl(baseUrl)}/api/cbg-gold`;
  const resp = await fetch(url, { cache: 'no-store' });
  return parseJsonOrThrow<BridgeCbgGoldResponse>(resp);
}

export async function fetchCloudTemplates(
  baseUrl: string,
): Promise<CloudCustomTemplateRef[]> {
  const norm = normalizeBridgeBaseUrl(baseUrl);
  if (!norm) return [];
  const resp = await fetch(`${norm}/api/templates`, { cache: 'no-store' });
  const data = await parseJsonOrThrow<{
    ok: true;
    templates?: Array<{
      id: string;
      category: string;
      item_name: string;
      image_url: string;
    }>;
  }>(resp);
  return (data.templates ?? []).map((t) => ({
    id: t.id,
    category: normalizeCategoryKey(t.category),
    itemName: t.item_name,
    imageUrl: t.image_url,
  }));
}

export interface BridgeAuthVerifyResponse {
  ok: true;
  vlmConfigured: boolean;
  vlmModel: string | null;
}

export async function verifyBridgePasscode(
  baseUrl: string,
  passcode: string,
): Promise<BridgeAuthVerifyResponse> {
  const norm = normalizeBridgeBaseUrl(baseUrl);
  if (!norm) throw new Error('请先填写 Cloudflare Worker 域名地址');
  const resp = await fetch(`${norm}/api/auth/verify`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-MHXY-Passcode': passcode.trim(),
    },
    body: '{}',
  });
  return parseJsonOrThrow<BridgeAuthVerifyResponse>(resp);
}

export type CloudInventoryMutation =
  | {
      op: 'apply';
      slot: SquadSlotNumber;
      mode: InventoryApplyMode;
      category?: StallCategoryName;
      items: InventoryItemPatch[];
    }
  | {
      op: 'adjust';
      slot: SquadSlotNumber;
      category: StallCategoryName;
      itemName: string;
      delta?: number;
      quantity?: number;
    }
  | {
      op: 'clear';
      slot: SquadSlotNumber;
      category?: StallCategoryName;
    };

export async function mutateCloudInventory(
  baseUrl: string,
  passcode: string,
  mutation: CloudInventoryMutation,
): Promise<{
  ok: true;
  inventory: PublicInventoryState;
  sha: string;
  commitSha: string;
}> {
  const norm = normalizeBridgeBaseUrl(baseUrl);
  if (!norm) throw new Error('未配置云端桥梁地址');
  const resp = await fetch(`${norm}/api/inventory/mutate`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-MHXY-Passcode': passcode.trim(),
    },
    body: JSON.stringify(mutation),
  });
  return parseJsonOrThrow(resp);
}

export async function learnCloudTemplate(
  baseUrl: string,
  passcode: string,
  input: {
    category: StallCategoryName;
    itemName: string;
    imageDataUrl: string;
  },
): Promise<{
  ok: true;
  category: StallCategoryName;
  itemName: string;
  templateCount: number;
  template: {
    id: string;
    category: string;
    item_name: string;
    image_url: string;
  };
}> {
  const norm = normalizeBridgeBaseUrl(baseUrl);
  if (!norm) throw new Error('未配置云端桥梁地址');
  const resp = await fetch(`${norm}/api/templates/learn`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-MHXY-Passcode': passcode.trim(),
    },
    body: JSON.stringify(input),
  });
  return parseJsonOrThrow(resp);
}

export interface BridgeVlmCellPrediction {
  index: number;
  cellId: string;
  category: StallCategoryName | null;
  itemName: string | null;
  quantity: number;
  confidence: number;
  isNonTarget: boolean;
  reason?: string;
}

export async function callBridgeVlmCells(
  baseUrl: string,
  passcode: string,
  payload: {
    imageDataUrl: string;
    categoryHint?: string;
    cells: Array<{ index: number; cellId: string; categoryHint?: string }>;
  },
): Promise<{
  ok: true;
  mode: 'cells';
  model: string;
  predictions: BridgeVlmCellPrediction[];
}> {
  const norm = normalizeBridgeBaseUrl(baseUrl);
  if (!norm) throw new Error('未配置云端桥梁地址');
  const resp = await fetch(`${norm}/api/vlm/recognize`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-MHXY-Passcode': passcode.trim(),
    },
    body: JSON.stringify({
      mode: 'cells',
      ...payload,
    }),
  });
  return parseJsonOrThrow(resp);
}

export interface BridgeVlmFullResponse {
  ok: true;
  mode: 'full';
  model: string;
  detectedCategory: StallCategoryName | null;
  warehouseTabText: string;
  paginationText: string;
  items: Array<{
    category: StallCategoryName;
    itemName: string;
    quantity: number;
    confidence: number;
  }>;
}

export async function callBridgeVlmFull(
  baseUrl: string,
  passcode: string,
  payload: {
    imageDataUrl: string;
    categoryHint?: string;
    includeBag?: boolean;
  },
): Promise<BridgeVlmFullResponse> {
  const norm = normalizeBridgeBaseUrl(baseUrl);
  if (!norm) throw new Error('未配置云端桥梁地址');
  const resp = await fetch(`${norm}/api/vlm/recognize`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-MHXY-Passcode': passcode.trim(),
    },
    body: JSON.stringify({
      mode: 'full',
      ...payload,
    }),
  });
  return parseJsonOrThrow<BridgeVlmFullResponse>(resp);
}

/**
 * Recompute `sellable_matches` immediately in the browser whenever inventory changes.
 */
export function applyUpdatedInventoryToSnapshot(
  snapshot: PublicSnapshot,
  nextInventory: PublicInventoryState,
): PublicSnapshot {
  const vacancies = snapshot.scan.vacancies ?? [];
  const matches: PublicSellableMatch[] = [];
  const seen = new Set<string>();

  for (const vac of vacancies) {
    if (!vac.is_vacant) continue;
    const cat = normalizeCategoryKey(vac.category);
    const targetKey = compactItemNameKey(vac.item_name);
    const dedupe = `${cat}::${targetKey}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);

    const holders: PublicSellableHolder[] = [];
    for (const slot of [1, 2, 3, 4, 5] as SquadSlotNumber[]) {
      const acc = nextInventory.accounts?.[String(slot)];
      if (!acc) continue;
      const bucket = acc.items?.[cat] ?? {};
      let qty = 0;
      for (const [ownedName, ownedQty] of Object.entries(bucket)) {
        if (ownedQty > 0 && compactItemNameKey(ownedName) === targetKey) {
          qty += ownedQty;
        }
      }
      if (qty > 0) {
        holders.push({
          slot,
          speed_label: acc.speed_label,
          role_label: acc.role_label,
          sect: acc.sect,
          short_sect: acc.short_sect,
          character_name: acc.character_name,
          short_label: acc.short_label,
          quantity: qty,
        });
      }
    }

    if (holders.length > 0) {
      matches.push({
        category: cat,
        category_display: formatCategoryDisplay(cat),
        item_name: vac.item_name,
        is_new: Boolean(vac.is_new),
        occupied_slots: vac.occupied_slots,
        empty_slots: vac.empty_slots,
        pagination_text: vac.pagination_text,
        min_price: vac.min_price,
        max_price: vac.max_price,
        total_owned: holders.reduce((s, h) => s + h.quantity, 0),
        holders,
      });
    }
  }

  matches.sort((a, b) => {
    const newDiff = Number(b.is_new) - Number(a.is_new);
    if (newDiff !== 0) return newDiff;
    if (b.empty_slots !== a.empty_slots) return b.empty_slots - a.empty_slots;
    return a.item_name.localeCompare(b.item_name, 'zh-CN');
  });

  return {
    ...snapshot,
    synced_at: nextInventory.updated_at ?? snapshot.synced_at,
    sync_source: 'inventory_update',
    inventory: nextInventory,
    sellable_matches: matches,
  };
}
