import type { SquadSlotNumber, StallCategoryName } from '@shared/types';

export interface PublicScanItem {
  category: StallCategoryName | string;
  category_display: string;
  item_name: string;
  is_vacant: boolean;
  occupied_slots: number;
  empty_slots: number;
  page_current: number | null;
  page_total: number | null;
  pagination_text: string;
  prices: number[];
  min_price: number | null;
  max_price: number | null;
  stack_counts: number[];
  is_new: boolean;
  status_tag?: string;
}

export interface PublicSellableHolder {
  slot: SquadSlotNumber;
  speed_label: string;
  role_label: string;
  sect: string;
  short_sect: string;
  character_name: string;
  short_label: string;
  quantity: number;
}

export interface PublicSellableMatch {
  category: StallCategoryName | string;
  category_display: string;
  item_name: string;
  is_new: boolean;
  occupied_slots: number;
  empty_slots: number;
  pagination_text: string;
  min_price: number | null;
  max_price: number | null;
  total_owned: number;
  holders: PublicSellableHolder[];
}

export interface PublicInventoryAccount {
  slot: SquadSlotNumber;
  speed_label: string;
  role_label: string;
  sect: string;
  short_sect: string;
  character_name: string;
  short_label: string;
  display_name: string;
  updated_at: string | null;
  total_count: number;
  distinct_item_count: number;
  items: Record<string, Record<string, number>>;
}

export interface PublicInventoryState {
  version: number;
  updated_at: string | null;
  total_items: number;
  accounts: Record<string, PublicInventoryAccount>;
}

export interface PublicScanState {
  status: 'ok' | 'error' | 'skipped_locked' | 'never_run' | string;
  started_at: string | null;
  finished_at: string | null;
  duration_seconds: number;
  total_scanned: number;
  vacant_count: number;
  new_vacant_count: number;
  continued_vacant_count: number;
  skipped_items: string[];
  error_code: string;
  error_message: string;
  vacancies: PublicScanItem[];
  all_results: PublicScanItem[];
}

export interface PublicSnapshot {
  schema_version: number;
  synced_at: string;
  sync_source: 'scan_once' | 'inventory_update' | 'manual' | string;
  dashboard_url: string;
  scan: PublicScanState;
  sellable_matches: PublicSellableMatch[];
  inventory: PublicInventoryState;
}

export interface SnapshotCoords {
  owner: string;
  repo: string;
  branch: string;
  path: string;
}

export type SnapshotFetchChannel = 'bridge_worker' | 'github_api' | 'github_raw';

export interface SnapshotFetchResult {
  snapshot: PublicSnapshot;
  channel: SnapshotFetchChannel;
  notModified: boolean;
  fetchedAt: string;
  coords: SnapshotCoords;
  vlmConfigured?: boolean;
}
