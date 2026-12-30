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

// ============================================================================
// CBG Gold Account Monitor (藏宝阁金币号 / 道具号监控) — Canonical Contract v1
// ============================================================================

export type CbgGoldCategory = 'item' | 'gold' | 'hybrid';
export type CbgGoldCategoryLabel = '道具号' | '金币号' | '混合号';
export type CbgGoldChannel = 'shendoudou' | 'baoshichui' | 'gold';
export type CbgGoldListingStage = 'onsale' | 'fair_show' | 'draw';
export type CbgGoldListingStageLabel = '在售' | '公示期' | '抽签中';
export type CbgGoldScanStatus =
  | 'ok'
  | 'session_expired'
  | 'captcha_required'
  | 'session_missing'
  | 'error'
  | 'never_run';
export type CbgGoldSessionStatus =
  | 'valid'
  | 'missing'
  | 'expired'
  | 'captcha_required'
  | 'unknown';

export interface CbgGoldServerInfo {
  server_id: number;
  area_name: string;
  server_name: string;
}

export interface CbgGoldBenchmarkPrice {
  gold: number;
  source: 'manual' | 'auto' | string;
  auto_gold: number | null;
  updated_at: string | null;
}

export interface CbgGoldBenchmarkPrices {
  shendoudou: CbgGoldBenchmarkPrice;
  baoshichui: CbgGoldBenchmarkPrice;
  tax_rate: number;
}

export interface CbgGoldFiltersSummary {
  min_gold_wan: number;
  max_gold_wan: number;
  min_shendoudou: number;
  min_baoshichui: number;
}

export interface CbgGoldAlertThresholds {
  item_ratio_threshold: number;
  gold_ratio_threshold: number;
}

export interface CbgGoldChannelCounts {
  shendoudou: number;
  baoshichui: number;
  gold: number;
}

export interface CbgGoldScanMeta {
  status: CbgGoldScanStatus | string;
  error_code: string;
  error_message: string;
  session_status: CbgGoldSessionStatus | string;
  started_at: string | null;
  finished_at: string | null;
  duration_seconds: number;
  channel_counts: CbgGoldChannelCounts;
  raw_unique_count: number;
  filtered_out_count: number;
  qualified_count: number;
  new_count: number;
  price_drop_count: number;
  desc_cache_hits: number;
  desc_fetched: number;
}

export interface CbgGoldAssets {
  raw_gold: number;
  silver: number;
  xianyu: number;
  shendoudou_tradable: number;
  shendoudou_temp_locked: number;
  shendoudou_bound: number;
  shendoudou_timebag: number;
  baoshichui_tradable: number;
  baoshichui_temp_locked: number;
  baoshichui_bound: number;
  baoshichui_timebag: number;
  earliest_unlock_ts: number | null;
}

export interface CbgGoldValuation {
  shendoudou_gold_after_tax: number;
  baoshichui_gold_after_tax: number;
  item_gold_after_tax: number;
  total_effective_gold: number;
  unfrozen_raw_gold: number;
  frozen_gold: number;
  immediately_usable_gold: number;
  total_ratio: number;
  usable_ratio: number;
  meets_threshold: boolean;
  applied_threshold: number;
}

export interface CbgGoldRisks {
  trade_credit_desc: string;
  ban_biding: boolean;
  ban_biding_expire: number | null;
  loan_break: boolean;
  has_warning: boolean;
  warnings: string[];
}

export interface CbgGoldTracking {
  is_new: boolean;
  is_price_drop: boolean;
  first_seen_at: string;
  previous_price_rmb: number | null;
  price_delta_rmb: number;
  min_seen_price_rmb: number;
}

export interface CbgGoldListing {
  game_ordersn: string;
  eid: string;
  server_id: number;
  server_name: string;
  area_name: string;
  role_name: string;
  level: number;
  school_id: number;
  school_name: string;
  price_fen: number;
  price_rmb: number;
  category: CbgGoldCategory;
  category_label: CbgGoldCategoryLabel | string;
  matched_channels: CbgGoldChannel[];
  status_code: number;
  listing_stage: CbgGoldListingStage;
  listing_stage_label: CbgGoldListingStageLabel | string;
  pass_fair_show: boolean;
  fair_show_end_time: string | null;
  is_draw_period: boolean;
  allow_bargain: boolean;
  collect_num: number;
  create_time: string | null;
  cbg_url: string;
  assets: CbgGoldAssets;
  valuation: CbgGoldValuation;
  risks: CbgGoldRisks;
  tracking: CbgGoldTracking;
}

export interface CbgGoldSnapshot {
  schema_version: number;
  generated_at: string;
  sync_source: string;
  dashboard_url: string;
  server: CbgGoldServerInfo;
  benchmark_prices: CbgGoldBenchmarkPrices;
  filters: CbgGoldFiltersSummary;
  alert_thresholds: CbgGoldAlertThresholds;
  scan: CbgGoldScanMeta;
  listings: CbgGoldListing[];
}

export interface CbgGoldFetchResult {
  initialized: boolean;
  snapshot: CbgGoldSnapshot | null;
  channel: SnapshotFetchChannel;
  notModified: boolean;
  fetchedAt: string;
  coords: SnapshotCoords;
}
