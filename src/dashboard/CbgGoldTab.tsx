import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  CheckCircle2,
  Clock,
  Coins,
  ExternalLink,
  Flame,
  Hammer,
  Heart,
  Info,
  Loader2,
  Lock,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Tag,
  TrendingDown,
  Unlock,
} from 'lucide-react';
import type {
  CbgGoldCategory,
  CbgGoldListing,
  CbgGoldListingStage,
  CbgGoldSnapshot,
  CbgGoldValuation,
  SnapshotFetchChannel,
} from './types';
import { formatDateTime, formatRelativeTime } from './formatters';

export type CbgGoldCategoryFilter = 'all' | CbgGoldCategory;
export type CbgGoldStageFilter = 'all' | CbgGoldListingStage;
export type CbgGoldSortKey = 'total_ratio' | 'usable_ratio' | 'price_asc' | 'newest';

export interface SimulatedCbgGoldListing {
  listing: CbgGoldListing;
  valuation: CbgGoldValuation;
}

/**
 * Pure local valuation recalculation matching Canonical Shared Contract (v1):
 * - item_gold_after_tax = floor((shendoudou_tradable * P_sdd + baoshichui_tradable * P_bsc) * (1 - tax_rate))
 * - total_effective_gold = raw_gold + item_gold_after_tax
 * - frozen_gold = max(0, raw_gold - (level^2 * 100 + round(price_rmb * 1000)))
 * - unfrozen_raw_gold = max(0, raw_gold - frozen_gold)
 * - immediately_usable_gold = total_effective_gold - frozen_gold
 * - total_ratio = round(total_effective_gold / price_rmb, 1) (0 if price_rmb <= 0)
 * - usable_ratio = round(immediately_usable_gold / price_rmb, 1)
 */
export function recalculateCbgGoldValuation(
  listing: CbgGoldListing,
  shendoudouGold: number,
  baoshichuiGold: number,
  taxRate: number,
  thresholds: { item_ratio_threshold: number; gold_ratio_threshold: number },
): CbgGoldValuation {
  const safeSddPrice = Math.max(0, Number.isFinite(shendoudouGold) ? Math.round(shendoudouGold) : 0);
  const safeBscPrice = Math.max(0, Number.isFinite(baoshichuiGold) ? Math.round(baoshichuiGold) : 0);
  const safeTaxRate = Math.min(1, Math.max(0, Number.isFinite(taxRate) ? taxRate : 0.09));
  const netBps = Math.round((1 - safeTaxRate) * 10_000);

  const sddCount = Math.max(0, listing.assets.shendoudou_tradable || 0);
  const bscCount = Math.max(0, listing.assets.baoshichui_tradable || 0);
  const rawGold = Number.isFinite(listing.assets.raw_gold)
    ? Math.trunc(listing.assets.raw_gold)
    : 0;
  const priceRmb = Number.isFinite(listing.price_rmb) ? listing.price_rmb : 0;
  const level = Math.max(0, listing.level || 0);

  const sddGross = sddCount * safeSddPrice;
  const bscGross = bscCount * safeBscPrice;
  const shendoudou_gold_after_tax = Math.floor((sddGross * netBps) / 10_000);
  const baoshichui_gold_after_tax = Math.floor((bscGross * netBps) / 10_000);
  const item_gold_after_tax = Math.floor(((sddGross + bscGross) * netBps) / 10_000);
  const total_effective_gold = rawGold + item_gold_after_tax;

  const unfrozenCap = level * level * 100 + Math.round(priceRmb * 1000);
  const frozen_gold = Math.max(0, rawGold - unfrozenCap);
  const unfrozen_raw_gold = Math.max(0, rawGold - frozen_gold);
  const immediately_usable_gold = total_effective_gold - frozen_gold;

  const total_ratio =
    priceRmb > 0 ? Math.round((total_effective_gold / priceRmb) * 10) / 10 : 0;
  const usable_ratio =
    priceRmb > 0 ? Math.round((immediately_usable_gold / priceRmb) * 10) / 10 : 0;

  const applied_threshold =
    listing.category === 'gold'
      ? thresholds.gold_ratio_threshold
      : thresholds.item_ratio_threshold;
  const meets_threshold = priceRmb > 0 && total_ratio >= applied_threshold;

  return {
    shendoudou_gold_after_tax,
    baoshichui_gold_after_tax,
    item_gold_after_tax,
    total_effective_gold,
    unfrozen_raw_gold,
    frozen_gold,
    immediately_usable_gold,
    total_ratio,
    usable_ratio,
    meets_threshold,
    applied_threshold,
  };
}

function formatWanGold(gold: number): string {
  if (!Number.isFinite(gold) || gold === 0) return '0';
  const sign = gold < 0 ? '-' : '';
  const abs = Math.abs(gold);
  if (abs >= 10_000) {
    const wan = abs / 10_000;
    return `${sign}${wan >= 100 ? wan.toFixed(1) : wan.toFixed(2).replace(/\.?0+$/, '')}万`;
  }
  return `${sign}${Math.round(abs).toLocaleString('zh-CN')}`;
}

function formatRmb(rmb: number): string {
  if (!Number.isFinite(rmb)) return '¥0';
  return Number.isInteger(rmb)
    ? `¥${rmb.toLocaleString('zh-CN')}`
    : `¥${rmb.toLocaleString('zh-CN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

function formatRatio(ratio: number): string {
  if (!Number.isFinite(ratio)) return '0.0';
  return ratio.toLocaleString('zh-CN', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
}

function formatUnixShort(tsSec: number | null | undefined): string {
  if (!tsSec || !Number.isFinite(tsSec) || tsSec <= 0) return '';
  const ms = tsSec > 1e12 ? tsSec : tsSec * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function formatFairShowShort(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const d = new Date(trimmed.replace(' ', 'T'));
  if (Number.isNaN(d.getTime())) {
    return trimmed.slice(5, 16) || trimmed;
  }
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function sanitizeCbgUrl(url: string | null | undefined): string | null {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return null;
}

function resolveSessionAlert(scan: CbgGoldSnapshot['scan']): {
  tone: 'error' | 'warn';
  title: string;
  body: string;
} | null {
  const st = scan.status;
  if (st === 'session_expired') {
    return {
      tone: 'warn',
      title: '藏宝阁登录态已过期，请刷新 Cookie',
      body:
        scan.error_message ||
        '请打开 Mac 桌面端「金币号监控」，点击「登录 / 刷新藏宝阁」重新登录后同步 Cookie，下次巡检将自动恢复。',
    };
  }
  if (st === 'captcha_required') {
    return {
      tone: 'error',
      title: '触发藏宝阁安全验证（已安全暂停）',
      body:
        scan.error_message ||
        '藏宝阁请求人工安全校验，程序不会自动绕过验证码。请打开 Mac 桌面端「金币号监控」手动完成验证并同步 Cookie。',
    };
  }
  if (st === 'session_missing') {
    return {
      tone: 'warn',
      title: '尚未同步藏宝阁登录态',
      body:
        scan.error_message ||
        '请在 Mac 桌面端「金币号监控」中打开内置浏览器登录藏宝阁并点击「同步 Cookie」。',
    };
  }
  if (st === 'error') {
    return {
      tone: 'error',
      title: '最近一轮金币号巡检异常',
      body:
        scan.error_message ||
        '扫描过程中发生异常，请检查 Mac 客户端日志或稍后重试。',
    };
  }
  return null;
}

function parseTimestampMs(raw: string | null | undefined): number {
  if (!raw) return 0;
  const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T');
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : 0;
}

export interface CbgGoldTabProps {
  snapshot: CbgGoldSnapshot | null;
  initialized: boolean;
  loading: boolean;
  error: string | null;
  channel: SnapshotFetchChannel | null;
  nowMs: number;
  demoMode: boolean;
  onRefresh: () => void;
  refreshing: boolean;
}

export function CbgGoldTab({
  snapshot,
  initialized,
  loading,
  error,
  channel,
  nowMs,
  demoMode,
  onRefresh,
  refreshing,
}: CbgGoldTabProps) {
  // Local price simulator state (null means synced price)
  const syncedSdd = snapshot?.benchmark_prices?.shendoudou?.gold ?? 37_000;
  const syncedBsc = snapshot?.benchmark_prices?.baoshichui?.gold ?? 27_000;
  const taxRate = snapshot?.benchmark_prices?.tax_rate ?? 0.09;

  const [simSddInput, setSimSddInput] = useState<string>(String(syncedSdd));
  const [simBscInput, setSimBscInput] = useState<string>(String(syncedBsc));
  const [simOpen, setSimOpen] = useState(false);

  // Sync simulator inputs whenever a fresh snapshot arrives (unless user is actively simulating)
  const [isUserSimulating, setIsUserSimulating] = useState(false);
  useEffect(() => {
    if (!isUserSimulating) {
      setSimSddInput(String(syncedSdd));
      setSimBscInput(String(syncedBsc));
    }
  }, [syncedSdd, syncedBsc, isUserSimulating]);

  const parsedSimSdd = useMemo(() => {
    const n = Number(simSddInput);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : syncedSdd;
  }, [simSddInput, syncedSdd]);

  const parsedSimBsc = useMemo(() => {
    const n = Number(simBscInput);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : syncedBsc;
  }, [simBscInput, syncedBsc]);

  const isSimModified = parsedSimSdd !== syncedSdd || parsedSimBsc !== syncedBsc;

  const handleSddChange = (nextVal: string) => {
    setSimSddInput(nextVal);
    setIsUserSimulating(true);
  };

  const handleBscChange = (nextVal: string) => {
    setSimBscInput(nextVal);
    setIsUserSimulating(true);
  };

  const handleStepSdd = (delta: number) => {
    const next = Math.max(0, parsedSimSdd + delta);
    setSimSddInput(String(next));
    setIsUserSimulating(next !== syncedSdd || parsedSimBsc !== syncedBsc);
  };

  const handleStepBsc = (delta: number) => {
    const next = Math.max(0, parsedSimBsc + delta);
    setSimBscInput(String(next));
    setIsUserSimulating(parsedSimSdd !== syncedSdd || next !== syncedBsc);
  };

  const handleResetSim = () => {
    setSimSddInput(String(syncedSdd));
    setSimBscInput(String(syncedBsc));
    setIsUserSimulating(false);
  };

  // Filters & sorting
  const [categoryFilter, setCategoryFilter] = useState<CbgGoldCategoryFilter>('all');
  const [stageFilter, setStageFilter] = useState<CbgGoldStageFilter>('all');
  const [onlyQualified, setOnlyQualified] = useState(false);
  const [onlyBargain, setOnlyBargain] = useState(false);
  const [sortKey, setSortKey] = useState<CbgGoldSortKey>('total_ratio');

  // Recompute valuations in-memory when simulating
  const evaluatedListings = useMemo<SimulatedCbgGoldListing[]>(() => {
    const list = snapshot?.listings ?? [];
    const thresholds = snapshot?.alert_thresholds ?? {
      item_ratio_threshold: 1200,
      gold_ratio_threshold: 1400,
    };

    return list.map((listing) => {
      if (!isSimModified) {
        return { listing, valuation: listing.valuation };
      }
      return {
        listing,
        valuation: recalculateCbgGoldValuation(
          listing,
          parsedSimSdd,
          parsedSimBsc,
          taxRate,
          thresholds,
        ),
      };
    });
  }, [snapshot, isSimModified, parsedSimSdd, parsedSimBsc, taxRate]);

  // Summary counts (live-updated during local simulation)
  const summaryStats = useMemo(() => {
    let itemCount = 0;
    let hybridCount = 0;
    let goldCount = 0;
    let qualifiedCount = 0;
    let newCount = 0;
    let priceDropCount = 0;

    for (const { listing, valuation } of evaluatedListings) {
      if (listing.category === 'item') itemCount += 1;
      else if (listing.category === 'hybrid') hybridCount += 1;
      else goldCount += 1;

      if (valuation.meets_threshold) qualifiedCount += 1;
      if (listing.tracking?.is_new) newCount += 1;
      if (listing.tracking?.is_price_drop) priceDropCount += 1;
    }

    return {
      total: evaluatedListings.length,
      itemCount,
      hybridCount,
      goldCount,
      qualifiedCount,
      newCount,
      priceDropCount,
    };
  }, [evaluatedListings]);

  // Apply filter chips and sort order
  const visibleListings = useMemo(() => {
    const filtered = evaluatedListings.filter(({ listing, valuation }) => {
      if (categoryFilter !== 'all' && listing.category !== categoryFilter) return false;
      if (stageFilter !== 'all' && listing.listing_stage !== stageFilter) return false;
      if (onlyQualified && !valuation.meets_threshold) return false;
      if (onlyBargain && !listing.allow_bargain) return false;
      return true;
    });

    return [...filtered].sort((a, b) => {
      if (sortKey === 'total_ratio') {
        if (b.valuation.total_ratio !== a.valuation.total_ratio) {
          return b.valuation.total_ratio - a.valuation.total_ratio;
        }
        return b.valuation.usable_ratio - a.valuation.usable_ratio;
      }
      if (sortKey === 'usable_ratio') {
        if (b.valuation.usable_ratio !== a.valuation.usable_ratio) {
          return b.valuation.usable_ratio - a.valuation.usable_ratio;
        }
        return b.valuation.total_ratio - a.valuation.total_ratio;
      }
      if (sortKey === 'price_asc') {
        if (a.listing.price_rmb !== b.listing.price_rmb) {
          return a.listing.price_rmb - b.listing.price_rmb;
        }
        return b.valuation.total_ratio - a.valuation.total_ratio;
      }
      if (sortKey === 'newest') {
        const newDiff =
          Number(Boolean(b.listing.tracking?.is_new)) -
          Number(Boolean(a.listing.tracking?.is_new));
        if (newDiff !== 0) return newDiff;
        const aTime =
          parseTimestampMs(a.listing.tracking?.first_seen_at) ||
          parseTimestampMs(a.listing.create_time);
        const bTime =
          parseTimestampMs(b.listing.tracking?.first_seen_at) ||
          parseTimestampMs(b.listing.create_time);
        if (bTime !== aTime) return bTime - aTime;
        return b.valuation.total_ratio - a.valuation.total_ratio;
      }
      return 0;
    });
  }, [evaluatedListings, categoryFilter, stageFilter, onlyQualified, onlyBargain, sortKey]);

  // 1. Initial Loading Skeleton
  if (loading && !snapshot) {
    return (
      <section className="space-y-4" aria-label="藏宝阁金币号监控">
        <div className="apple-card p-6 flex flex-col items-center justify-center gap-2.5 text-center">
          <Loader2 className="h-5 w-5 animate-spin text-[#007AFF] dark:text-[#0A84FF]" />
          <p className="text-[13.5px] font-medium text-[var(--apple-label-secondary)]">
            正在拉取藏宝阁金币号实时行情…
          </p>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
          {[0, 1].map((idx) => (
            <div key={idx} className="apple-card h-[210px] animate-pulse opacity-60" />
          ))}
        </div>
      </section>
    );
  }

  // 2. Network/Fetch Error (when no cached snapshot available)
  if (error && !snapshot) {
    return (
      <section className="space-y-4" aria-label="藏宝阁金币号监控">
        <div className="apple-card border border-[#FF3B30]/35 dark:border-[#FF453A]/35 bg-[#FF3B30]/[0.05] dark:bg-[#FF453A]/[0.1] p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <AlertTriangle className="h-5 w-5 shrink-0 text-[#FF3B30] dark:text-[#FF453A] mt-0.5" />
            <div className="min-w-0 space-y-1 text-[13px]">
              <div className="font-semibold text-[#C81E1E] dark:text-[#FF6961]">
                拉取金币号快照失败
              </div>
              <div className="text-[var(--apple-label-secondary)] break-all">{error}</div>
            </div>
          </div>
          <button
            type="button"
            disabled={refreshing}
            onClick={onRefresh}
            className="inline-flex items-center justify-center gap-1.5 h-9 px-4 rounded-full bg-[#007AFF] dark:bg-[#0A84FF] text-[12.5px] font-semibold text-white shrink-0 transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            重试
          </button>
        </div>
      </section>
    );
  }

  // 3. Uninitialized / Never-Run Onboarding State
  if (!initialized || !snapshot || snapshot.scan.status === 'never_run') {
    return (
      <section className="space-y-4" aria-label="藏宝阁金币号监控">
        <div className="apple-card p-6 sm:p-8 text-center space-y-4">
          <div className="mx-auto h-12 w-12 rounded-[16px] bg-[#FF9500]/[0.14] dark:bg-[#FF9F0A]/[0.18] text-[#C26A00] dark:text-[#FFB340] flex items-center justify-center">
            <Coins className="h-6 w-6" />
          </div>
          <div className="space-y-1.5 max-w-md mx-auto">
            <h2 className="text-[16px] font-bold tracking-tight text-[var(--apple-label)]">
              金币号行情尚未首次同步
            </h2>
            <p className="text-[13px] leading-relaxed text-[var(--apple-label-secondary)]">
              当前云端分支 <code className="font-mono text-[12px]">cbg-gold-data</code> 尚无扫描快照。请在 Mac 桌面端打开「金币号监控」，登录藏宝阁并执行首次扫描后自动推送至此页面。
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 text-[11.5px] text-[var(--apple-label-tertiary)]">
            <span className="rounded-full bg-black/[0.045] dark:bg-white/[0.07] px-3 py-1">
              默认区服：四区·胭脂雪 (#213)
            </span>
            <span className="rounded-full bg-black/[0.045] dark:bg-white/[0.07] px-3 py-1">
              筛选：神兜兜≥99 / 宝石锤≥99 / 300~1000万金
            </span>
          </div>
          <div className="pt-1">
            <button
              type="button"
              disabled={refreshing}
              onClick={onRefresh}
              className="inline-flex items-center justify-center gap-1.5 h-9 px-4 rounded-full bg-[#007AFF] dark:bg-[#0A84FF] text-[12.5px] font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              重新检查云端快照
            </button>
          </div>
        </div>
      </section>
    );
  }

  const sessionAlert = resolveSessionAlert(snapshot.scan);
  const serverLabel = snapshot.server?.area_name
    ? `${snapshot.server.area_name}·${snapshot.server.server_name}`
    : snapshot.server?.server_name || `区服 #${snapshot.server?.server_id ?? ''}`;
  const taxPct = Math.round(taxRate * 100);
  const netBps = Math.round((1 - Math.min(1, Math.max(0, taxRate))) * 10_000);
  const sddUnitNet = Math.floor((parsedSimSdd * netBps) / 10_000);
  const bscUnitNet = Math.floor((parsedSimBsc * netBps) / 10_000);

  return (
    <section className="space-y-4" aria-label="藏宝阁金币号监控">
      {/* Inline fetch warning if stale snapshot is shown after refresh failure */}
      {error && (
        <div className="apple-card border border-[#FF9500]/35 dark:border-[#FF9F0A]/35 bg-[#FF9500]/[0.07] dark:bg-[#FF9F0A]/[0.12] px-4 py-2.5 flex items-center justify-between gap-2 text-[12.5px]">
          <div className="flex items-center gap-2 text-[#A85A00] dark:text-[#FFB340] min-w-0">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span className="truncate">刷新失败，当前展示上次缓存：{error}</span>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            className="text-[12px] font-semibold text-[#007AFF] dark:text-[#0A84FF] shrink-0"
          >
            重试
          </button>
        </div>
      )}

      {/* Session Expiry / Captcha Alert Banner */}
      {sessionAlert && (
        <div
          className={`apple-card px-4 py-3.5 border flex items-start gap-3 ${
            sessionAlert.tone === 'error'
              ? 'border-[#FF3B30]/40 dark:border-[#FF453A]/40 bg-[#FF3B30]/[0.06] dark:bg-[#FF453A]/[0.12]'
              : 'border-[#FF9500]/40 dark:border-[#FF9F0A]/40 bg-[#FF9500]/[0.07] dark:bg-[#FF9F0A]/[0.13]'
          }`}
        >
          <ShieldAlert
            className={`h-5 w-5 shrink-0 mt-0.5 ${
              sessionAlert.tone === 'error'
                ? 'text-[#FF3B30] dark:text-[#FF453A]'
                : 'text-[#C26A00] dark:text-[#FFB340]'
            }`}
          />
          <div className="min-w-0 space-y-1 text-[13px]">
            <div
              className={`font-semibold ${
                sessionAlert.tone === 'error'
                  ? 'text-[#C81E1E] dark:text-[#FF6961]'
                  : 'text-[#9A5200] dark:text-[#FFB340]'
              }`}
            >
              {sessionAlert.title}
            </div>
            <p className="text-[12.5px] leading-relaxed text-[var(--apple-label-secondary)]">
              {sessionAlert.body}
            </p>
          </div>
        </div>
      )}

      {/* 1. Status Header Card */}
      <div className="apple-card p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#FF9500]/[0.14] dark:bg-[#FF9F0A]/[0.18] px-3 py-1 text-[12.5px] font-bold text-[#B35F00] dark:text-[#FFB340]">
              <Coins className="h-3.5 w-3.5" />
              <span>{serverLabel}</span>
            </span>

            <span
              title={`同步时间：${formatDateTime(snapshot.generated_at)}`}
              className="inline-flex items-center gap-1.5 rounded-full bg-black/[0.045] dark:bg-white/[0.08] px-2.5 py-1 text-[11.5px] font-medium text-[var(--apple-label-secondary)] apple-tabular"
            >
              <span
                className={`h-2 w-2 rounded-full ${
                  snapshot.scan.status === 'ok'
                    ? 'bg-[#34C759] dark:bg-[#30D158]'
                    : 'bg-[#FF9500] dark:bg-[#FF9F0A]'
                }`}
              />
              <span>
                {demoMode
                  ? '演示数据'
                  : formatRelativeTime(
                      snapshot.scan.finished_at ?? snapshot.generated_at,
                      nowMs,
                    )}
              </span>
            </span>

            {channel && (
              <span className="hidden sm:inline-flex items-center rounded-full bg-black/[0.04] dark:bg-white/[0.06] px-2 py-0.5 text-[10.5px] font-medium text-[var(--apple-label-tertiary)]">
                {channel === 'bridge_worker'
                  ? 'Worker 实时'
                  : channel === 'github_api'
                    ? 'GitHub API'
                    : 'Raw CDN'}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--apple-label-tertiary)] apple-tabular">
            <span>
              兜兜≥{snapshot.filters.min_shendoudou} / 锤子≥{snapshot.filters.min_baoshichui} /{' '}
              {snapshot.filters.min_gold_wan}~{snapshot.filters.max_gold_wan}万金
            </span>
          </div>
        </div>

        {/* 4-Metric Summary Strip */}
        <div className="grid grid-cols-4 gap-2 sm:gap-3">
          <div className="apple-well rounded-[14px] px-3 py-2.5 text-center sm:text-left">
            <div className="text-[11px] font-medium text-[var(--apple-label-secondary)]">
              当前总数
            </div>
            <div className="apple-tabular text-[19px] sm:text-[22px] font-bold tracking-tight text-[var(--apple-label)] mt-0.5">
              {summaryStats.total}
            </div>
          </div>

          <div
            className={`rounded-[14px] px-3 py-2.5 text-center sm:text-left ${
              summaryStats.qualifiedCount > 0
                ? 'bg-[#34C759]/[0.12] dark:bg-[#30D158]/[0.16]'
                : 'apple-well'
            }`}
          >
            <div
              className={`text-[11px] font-medium ${
                summaryStats.qualifiedCount > 0
                  ? 'text-[#1D8A3E] dark:text-[#30D158]'
                  : 'text-[var(--apple-label-secondary)]'
              }`}
            >
              达标可买
            </div>
            <div
              className={`apple-tabular text-[19px] sm:text-[22px] font-bold tracking-tight mt-0.5 ${
                summaryStats.qualifiedCount > 0
                  ? 'text-[#1D8A3E] dark:text-[#30D158]'
                  : 'text-[var(--apple-label)]'
              }`}
            >
              {summaryStats.qualifiedCount}
            </div>
          </div>

          <div className="apple-well rounded-[14px] px-3 py-2.5 text-center sm:text-left">
            <div className="text-[11px] font-medium text-[var(--apple-label-secondary)]">
              本轮新增
            </div>
            <div
              className={`apple-tabular text-[19px] sm:text-[22px] font-bold tracking-tight mt-0.5 ${
                summaryStats.newCount > 0
                  ? 'text-[#C26A00] dark:text-[#FFB340]'
                  : 'text-[var(--apple-label)]'
              }`}
            >
              {summaryStats.newCount}
            </div>
          </div>

          <div className="apple-well rounded-[14px] px-3 py-2.5 text-center sm:text-left">
            <div className="text-[11px] font-medium text-[var(--apple-label-secondary)]">
              本轮降价
            </div>
            <div
              className={`apple-tabular text-[19px] sm:text-[22px] font-bold tracking-tight mt-0.5 ${
                summaryStats.priceDropCount > 0
                  ? 'text-[#0066D6] dark:text-[#5AC8FA]'
                  : 'text-[var(--apple-label)]'
              }`}
            >
              {summaryStats.priceDropCount}
            </div>
          </div>
        </div>

        {/* 2. Interactive Local Price Simulator Bar */}
        <div className="cbg-sim-well rounded-[16px] px-3.5 py-2.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 text-[12px] apple-tabular">
              <span className="inline-flex items-center gap-1 font-semibold text-[var(--apple-label)]">
                <SlidersHorizontal className="h-3.5 w-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
                基准价
              </span>
              <span className="rounded-full bg-[var(--apple-card)] border border-[var(--apple-card-border)] px-2.5 py-0.5 font-semibold text-[var(--apple-label)]">
                神兜兜 {parsedSimSdd.toLocaleString('zh-CN')}
              </span>
              <span className="rounded-full bg-[var(--apple-card)] border border-[var(--apple-card-border)] px-2.5 py-0.5 font-semibold text-[var(--apple-label)]">
                宝石锤 {parsedSimBsc.toLocaleString('zh-CN')}
              </span>
              <span className="rounded-full bg-black/[0.045] dark:bg-white/[0.08] px-2 py-0.5 text-[11px] font-medium text-[var(--apple-label-secondary)]">
                {taxPct}% 税 (×{((1 - taxRate) * 100).toFixed(0)}%)
              </span>
              {isSimModified && (
                <span className="rounded-full bg-[#FF9500]/[0.16] dark:bg-[#FF9F0A]/[0.22] px-2 py-0.5 text-[10.5px] font-bold text-[#B35F00] dark:text-[#FFB340]">
                  本地试算中
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {isSimModified && (
                <button
                  type="button"
                  onClick={handleResetSim}
                  className="inline-flex items-center gap-1 rounded-full bg-[#FF9500]/[0.14] dark:bg-[#FF9F0A]/[0.2] px-2.5 py-1 text-[11.5px] font-semibold text-[#B35F00] dark:text-[#FFB340] transition-opacity hover:opacity-85"
                >
                  <RotateCcw className="h-3 w-3" />
                  恢复同步价
                </button>
              )}
              <button
                type="button"
                onClick={() => setSimOpen((v) => !v)}
                className="inline-flex items-center gap-1 rounded-full bg-[var(--apple-card)] border border-[var(--apple-card-border)] px-2.5 py-1 text-[11.5px] font-semibold text-[#007AFF] dark:text-[#0A84FF] transition-opacity hover:opacity-85"
              >
                <span>{simOpen ? '收起试算' : '调价试算'}</span>
              </button>
            </div>
          </div>

          {simOpen && (
            <div className="pt-1 border-t border-[var(--apple-separator)] space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {/* 神兜兜 Price Stepper */}
                <div className="rounded-[12px] bg-[var(--apple-card)] border border-[var(--apple-card-border)] p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="font-semibold text-[var(--apple-label)]">
                      神兜兜单价（金币）
                    </span>
                    <span className="apple-tabular text-[var(--apple-label-tertiary)]">
                      税后 {sddUnitNet.toLocaleString('zh-CN')} 金/个
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleStepSdd(-1000)}
                      className="h-8 px-2.5 rounded-[10px] bg-black/[0.055] dark:bg-white/[0.1] text-[12px] font-semibold apple-tabular text-[var(--apple-label)] hover:opacity-80"
                    >
                      -1k
                    </button>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={0}
                      step={500}
                      value={simSddInput}
                      onChange={(e) => handleSddChange(e.target.value)}
                      aria-label="神兜兜模拟单价"
                      className="apple-search-field flex-1 min-w-0 h-8 px-2.5 text-[13px] font-semibold apple-tabular text-center"
                    />
                    <button
                      type="button"
                      onClick={() => handleStepSdd(1000)}
                      className="h-8 px-2.5 rounded-[10px] bg-black/[0.055] dark:bg-white/[0.1] text-[12px] font-semibold apple-tabular text-[var(--apple-label)] hover:opacity-80"
                    >
                      +1k
                    </button>
                  </div>
                </div>

                {/* 宝石锤 Price Stepper */}
                <div className="rounded-[12px] bg-[var(--apple-card)] border border-[var(--apple-card-border)] p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span className="font-semibold text-[var(--apple-label)]">
                      宝石锤单价（金币）
                    </span>
                    <span className="apple-tabular text-[var(--apple-label-tertiary)]">
                      税后 {bscUnitNet.toLocaleString('zh-CN')} 金/个
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleStepBsc(-1000)}
                      className="h-8 px-2.5 rounded-[10px] bg-black/[0.055] dark:bg-white/[0.1] text-[12px] font-semibold apple-tabular text-[var(--apple-label)] hover:opacity-80"
                    >
                      -1k
                    </button>
                    <input
                      type="number"
                      inputMode="numeric"
                      min={0}
                      step={500}
                      value={simBscInput}
                      onChange={(e) => handleBscChange(e.target.value)}
                      aria-label="宝石锤模拟单价"
                      className="apple-search-field flex-1 min-w-0 h-8 px-2.5 text-[13px] font-semibold apple-tabular text-center"
                    />
                    <button
                      type="button"
                      onClick={() => handleStepBsc(1000)}
                      className="h-8 px-2.5 rounded-[10px] bg-black/[0.055] dark:bg-white/[0.1] text-[12px] font-semibold apple-tabular text-[var(--apple-label)] hover:opacity-80"
                    >
                      +1k
                    </button>
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--apple-label-tertiary)]">
                <span>
                  仅在当前浏览器内存中实时重算比例与排序，不影响云端配置；阈值：道具/混合 ≥{' '}
                  <strong className="apple-tabular text-[var(--apple-label-secondary)]">
                    {snapshot.alert_thresholds.item_ratio_threshold}
                  </strong>{' '}
                  · 金币号 ≥{' '}
                  <strong className="apple-tabular text-[var(--apple-label-secondary)]">
                    {snapshot.alert_thresholds.gold_ratio_threshold}
                  </strong>
                </span>
                <span className="apple-tabular">
                  同步基准：兜 {syncedSdd.toLocaleString('zh-CN')} / 锤{' '}
                  {syncedBsc.toLocaleString('zh-CN')}
                </span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 3. Filter Chips & Sort Bar */}
      <div className="space-y-2.5">
        {/* Category Pills + Sort Dropdown */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 overflow-x-auto apple-no-scrollbar py-0.5">
            {(
              [
                { id: 'all', label: '全部', count: summaryStats.total },
                { id: 'item', label: '道具号', count: summaryStats.itemCount },
                { id: 'hybrid', label: '混合号', count: summaryStats.hybridCount },
                { id: 'gold', label: '金币号', count: summaryStats.goldCount },
              ] as Array<{ id: CbgGoldCategoryFilter; label: string; count: number }>
            ).map((pill) => {
              const active = categoryFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setCategoryFilter(pill.id)}
                  className={`rounded-full px-3 py-1.5 text-[12.5px] font-semibold shrink-0 transition-all ${
                    active
                      ? pill.id === 'item'
                        ? 'bg-[#34C759] dark:bg-[#30D158] text-white dark:text-[#04210C] shadow-sm'
                        : pill.id === 'hybrid'
                          ? 'bg-[#FF9500] dark:bg-[#FF9F0A] text-white dark:text-[#1c1000] shadow-sm'
                          : pill.id === 'gold'
                            ? 'bg-[#007AFF] dark:bg-[#0A84FF] text-white shadow-sm'
                            : 'bg-[var(--apple-label)] text-[var(--apple-canvas)]'
                      : 'bg-[var(--apple-card)] text-[var(--apple-label-secondary)] border border-[var(--apple-card-border)] hover:text-[var(--apple-label)]'
                  }`}
                >
                  {pill.label} <span className="apple-tabular opacity-85">{pill.count}</span>
                </button>
              );
            })}
          </div>

          <div className="relative inline-flex items-center shrink-0 self-start sm:self-auto">
            <ArrowUpDown className="pointer-events-none h-3.5 w-3.5 absolute left-2.5 text-[var(--apple-label-tertiary)]" />
            <select
              value={sortKey}
              onChange={(e) => setSortKey(e.target.value as CbgGoldSortKey)}
              aria-label="排序方式"
              className="apple-select h-9 pl-7 pr-3 text-[12.5px] font-semibold"
            >
              <option value="total_ratio">综合比例 ↓</option>
              <option value="usable_ratio">免解锁比例 ↓</option>
              <option value="price_asc">售价 ↑</option>
              <option value="newest">最新上架</option>
            </select>
          </div>
        </div>

        {/* Stage Pills + Quick Toggles */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 overflow-x-auto apple-no-scrollbar py-0.5">
            {(
              [
                { id: 'all', label: '全部阶段' },
                { id: 'onsale', label: '在售' },
                { id: 'fair_show', label: '公示期' },
                { id: 'draw', label: '抽签中' },
              ] as Array<{ id: CbgGoldStageFilter; label: string }>
            ).map((st) => {
              const active = stageFilter === st.id;
              return (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setStageFilter(st.id)}
                  className={`rounded-full px-2.5 py-1 text-[12px] font-medium shrink-0 transition-all ${
                    active
                      ? 'bg-[var(--apple-label)] text-[var(--apple-canvas)] font-semibold'
                      : 'bg-[var(--apple-card)] text-[var(--apple-label-secondary)] border border-[var(--apple-card-border)] hover:text-[var(--apple-label)]'
                  }`}
                >
                  {st.label}
                </button>
              );
            })}

            <span className="h-4 w-[1px] bg-[var(--apple-separator)] mx-0.5 shrink-0" />

            <button
              type="button"
              onClick={() => setOnlyQualified((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-semibold shrink-0 transition-all ${
                onlyQualified
                  ? 'bg-[#34C759] dark:bg-[#30D158] text-white dark:text-[#04210C] shadow-sm'
                  : 'bg-[var(--apple-card)] text-[var(--apple-label-secondary)] border border-[var(--apple-card-border)] hover:text-[var(--apple-label)]'
              }`}
            >
              <Flame className="h-3 w-3" />
              <span>仅看达标</span>
              <span className="apple-tabular opacity-85">{summaryStats.qualifiedCount}</span>
            </button>

            <button
              type="button"
              onClick={() => setOnlyBargain((v) => !v)}
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-semibold shrink-0 transition-all ${
                onlyBargain
                  ? 'bg-[#5856D6] dark:bg-[#5E5CE6] text-white shadow-sm'
                  : 'bg-[var(--apple-card)] text-[var(--apple-label-secondary)] border border-[var(--apple-card-border)] hover:text-[var(--apple-label)]'
              }`}
            >
              <Tag className="h-3 w-3" />
              <span>可还价</span>
            </button>
          </div>

          <span className="text-[11.5px] text-[var(--apple-label-tertiary)] apple-tabular">
            显示 {visibleListings.length} / {summaryStats.total} 条
          </span>
        </div>
      </div>

      {/* 4. Mobile-Friendly Listing Cards */}
      {visibleListings.length === 0 ? (
        <div className="apple-card py-12 px-6 text-center space-y-1.5">
          <p className="text-[14.5px] font-semibold text-[var(--apple-label)]">
            {summaryStats.total === 0 ? '当前区服暂无符合条件的金币号' : '没有符合当前筛选条件的账号'}
          </p>
          <p className="text-[12.5px] text-[var(--apple-label-secondary)]">
            {summaryStats.total === 0
              ? '下轮自动扫描若发现符合条件的新号或降价号，将第一时间更新并推送。'
              : '尝试关闭「仅看达标」/「可还价」，或切换分类与状态筛选。'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
          {visibleListings.map(({ listing, valuation }) => {
            const safeUrl = sanitizeCbgUrl(listing.cbg_url);
            const hasFrozen = valuation.frozen_gold > 0;
            const sddLocked = listing.assets.shendoudou_temp_locked || 0;
            const sddBound = listing.assets.shendoudou_bound || 0;
            const sddTimebag = listing.assets.shendoudou_timebag || 0;
            const bscLocked = listing.assets.baoshichui_temp_locked || 0;
            const bscBound = listing.assets.baoshichui_bound || 0;
            const bscTimebag = listing.assets.baoshichui_timebag || 0;
            const unlockText =
              sddLocked > 0 || bscLocked > 0
                ? formatUnixShort(listing.assets.earliest_unlock_ts)
                : '';

            const categoryBadgeClass =
              listing.category === 'item'
                ? 'bg-[#34C759]/[0.14] dark:bg-[#30D158]/[0.18] text-[#157A34] dark:text-[#30D158]'
                : listing.category === 'hybrid'
                  ? 'bg-[#FF9500]/[0.14] dark:bg-[#FF9F0A]/[0.2] text-[#B35F00] dark:text-[#FFB340]'
                  : 'bg-[#007AFF]/[0.12] dark:bg-[#0A84FF]/[0.18] text-[#0066D6] dark:text-[#5AC8FA]';

            const categoryBadgeText =
              listing.category === 'item'
                ? '道具号 · 免解锁'
                : listing.category === 'hybrid'
                  ? '混合号'
                  : '金币号 · 需解锁';

            const stageBadgeClass =
              listing.listing_stage === 'onsale'
                ? 'bg-black/[0.05] dark:bg-white/[0.08] text-[var(--apple-label-secondary)]'
                : listing.listing_stage === 'fair_show'
                  ? 'bg-[#AF52DE]/[0.13] dark:bg-[#BF5AF2]/[0.2] text-[#8E35BA] dark:text-[#DA8FFF]'
                  : 'bg-[#5856D6]/[0.13] dark:bg-[#5E5CE6]/[0.2] text-[#4341B5] dark:text-[#8E8CFF]';

            const stageLabel =
              listing.listing_stage_label ||
              (listing.listing_stage === 'onsale'
                ? '在售'
                : listing.listing_stage === 'fair_show'
                  ? '公示期'
                  : '抽签中');

            const riskMessages =
              listing.risks?.warnings && listing.risks.warnings.length > 0
                ? listing.risks.warnings
                : [
                    ...(listing.risks?.ban_biding ? ['禁止指定竞拍'] : []),
                    ...(listing.risks?.loan_break ? ['存在借贷违约记录'] : []),
                    ...(listing.risks?.trade_credit_desc
                      ? [listing.risks.trade_credit_desc]
                      : []),
                  ];

            return (
              <article
                key={listing.game_ordersn || listing.eid}
                className={`apple-card p-4 sm:p-4.5 flex flex-col justify-between gap-3.5 transition-all ${
                  valuation.meets_threshold
                    ? 'ring-1 ring-[#34C759]/35 dark:ring-[#30D158]/35'
                    : ''
                }`}
              >
                <div className="space-y-3">
                  {/* Top Badges Row */}
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-[2.5px] text-[11px] font-bold ${categoryBadgeClass}`}
                      >
                        {listing.category === 'item' ? (
                          <Unlock className="h-3 w-3" />
                        ) : listing.category === 'gold' ? (
                          <Lock className="h-3 w-3" />
                        ) : (
                          <Sparkles className="h-3 w-3" />
                        )}
                        <span>{categoryBadgeText}</span>
                      </span>

                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-[2.5px] text-[11px] font-semibold ${stageBadgeClass}`}
                      >
                        {listing.listing_stage === 'fair_show' && (
                          <Clock className="h-2.5 w-2.5" />
                        )}
                        <span>{stageLabel}</span>
                      </span>

                      {listing.tracking?.is_new && (
                        <span className="rounded-full bg-[#FF9500]/[0.16] dark:bg-[#FF9F0A]/[0.24] px-2 py-[2.5px] text-[10.5px] font-bold text-[#B35F00] dark:text-[#FFB340]">
                          NEW
                        </span>
                      )}

                      {listing.tracking?.is_price_drop && (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-[#007AFF]/[0.13] dark:bg-[#0A84FF]/[0.2] px-2 py-[2.5px] text-[10.5px] font-bold text-[#0066D6] dark:text-[#5AC8FA] apple-tabular">
                          <TrendingDown className="h-3 w-3" />
                          降价
                          {listing.tracking.price_delta_rmb < 0
                            ? ` -¥${Math.round(Math.abs(listing.tracking.price_delta_rmb))}`
                            : ''}
                        </span>
                      )}

                      {listing.allow_bargain && (
                        <span className="rounded-full bg-[#5856D6]/[0.12] dark:bg-[#5E5CE6]/[0.18] px-2 py-[2.5px] text-[10.5px] font-semibold text-[#4341B5] dark:text-[#9D9BFF]">
                          可还价
                        </span>
                      )}
                    </div>

                    {valuation.meets_threshold && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-[#34C759]/[0.15] dark:bg-[#30D158]/[0.2] px-2 py-[2.5px] text-[10.5px] font-bold text-[#157A34] dark:text-[#30D158] shrink-0">
                        <CheckCircle2 className="h-3 w-3" />
                        达标
                      </span>
                    )}
                  </div>

                  {/* Role Identity Line */}
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-baseline gap-2 min-w-0">
                      <h3 className="text-[15.5px] font-bold tracking-tight text-[var(--apple-label)] truncate">
                        {listing.role_name || '未命名角色'}
                      </h3>
                      <span className="text-[12.5px] font-medium text-[var(--apple-label-secondary)] whitespace-nowrap shrink-0 apple-tabular">
                        {listing.level}级 · {listing.school_name || `门派#${listing.school_id}`}
                      </span>
                    </div>

                    {listing.collect_num > 0 && (
                      <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--apple-label-tertiary)] apple-tabular shrink-0">
                        <Heart className="h-3 w-3" />
                        {listing.collect_num}
                      </span>
                    )}
                  </div>

                  {/* Hero Metrics: Ratio & Price */}
                  <div className="apple-well rounded-[16px] px-3.5 py-3 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-[11px] font-medium text-[var(--apple-label-secondary)]">
                        综合比例（含税后道具）
                      </div>
                      <div className="flex items-baseline gap-1.5 mt-0.5">
                        <span
                          className={`apple-tabular text-[26px] sm:text-[28px] font-extrabold leading-none tracking-tight ${
                            valuation.meets_threshold
                              ? 'text-[#1D8A3E] dark:text-[#30D158]'
                              : 'text-[var(--apple-label)]'
                          }`}
                        >
                          {formatRatio(valuation.total_ratio)}
                        </span>
                        <span className="text-[11.5px] font-medium text-[var(--apple-label-secondary)]">
                          金/元
                        </span>
                      </div>
                      <div className="text-[11.5px] text-[var(--apple-label-secondary)] mt-1 apple-tabular">
                        免解锁比例{' '}
                        <span
                          className={`font-semibold ${
                            valuation.usable_ratio < valuation.total_ratio
                              ? 'text-[#B35F00] dark:text-[#FFB340]'
                              : 'text-[var(--apple-label)]'
                          }`}
                        >
                          {formatRatio(valuation.usable_ratio)}
                        </span>{' '}
                        金/元
                      </div>
                    </div>

                    <div className="text-right shrink-0">
                      <div className="text-[11px] font-medium text-[var(--apple-label-secondary)]">
                        藏宝阁售价
                      </div>
                      <div className="apple-tabular text-[22px] sm:text-[24px] font-bold leading-tight text-[var(--apple-label)] mt-0.5">
                        {formatRmb(listing.price_rmb)}
                      </div>
                      {listing.tracking?.is_price_drop &&
                      listing.tracking.previous_price_rmb !== null &&
                      listing.tracking.previous_price_rmb > listing.price_rmb ? (
                        <div className="apple-tabular text-[11px] text-[var(--apple-label-tertiary)] line-through">
                          原价 {formatRmb(listing.tracking.previous_price_rmb)}
                        </div>
                      ) : (
                        <div className="apple-tabular text-[11px] text-[var(--apple-label-tertiary)]">
                          总折算 {formatWanGold(valuation.total_effective_gold)}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Asset Breakdown Row */}
                  <div className="grid grid-cols-2 gap-2 text-[12px]">
                    {/* Raw Gold & Freeze Breakdown */}
                    <div className="rounded-[12px] bg-black/[0.028] dark:bg-white/[0.04] px-3 py-2 space-y-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[11px] text-[var(--apple-label-secondary)]">
                          存量金币
                        </span>
                        <span
                          title={`${listing.assets.raw_gold.toLocaleString('zh-CN')} 金币`}
                          className="apple-tabular font-bold text-[var(--apple-label)]"
                        >
                          {formatWanGold(listing.assets.raw_gold)}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-1 text-[11px] apple-tabular">
                        <span className="text-[var(--apple-label-tertiary)]">
                          免解锁可用
                        </span>
                        <span className="font-semibold text-[#1D8A3E] dark:text-[#30D158]">
                          {formatWanGold(valuation.immediately_usable_gold)}
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-1 text-[11px] apple-tabular">
                        <span className="text-[var(--apple-label-tertiary)]">预计冻结</span>
                        {hasFrozen ? (
                          <span className="font-bold text-[#C26A00] dark:text-[#FFB340]">
                            {formatWanGold(valuation.frozen_gold)}
                          </span>
                        ) : (
                          <span className="font-medium text-[#1D8A3E] dark:text-[#30D158]">
                            0（免冻结）
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Tradable Items Breakdown (神兜兜 / 宝石锤) */}
                    <div className="rounded-[12px] bg-black/[0.028] dark:bg-white/[0.04] px-3 py-2 space-y-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="inline-flex items-center gap-1 text-[11px] text-[var(--apple-label-secondary)]">
                          <Sparkles className="h-3 w-3 text-[#FF9500] dark:text-[#FF9F0A]" />
                          神兜兜
                        </span>
                        <span className="apple-tabular font-bold text-[var(--apple-label)]">
                          {listing.assets.shendoudou_tradable} 个
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-1">
                        <span className="inline-flex items-center gap-1 text-[11px] text-[var(--apple-label-secondary)]">
                          <Hammer className="h-3 w-3 text-[#007AFF] dark:text-[#0A84FF]" />
                          宝石锤
                        </span>
                        <span className="apple-tabular font-bold text-[var(--apple-label)]">
                          {listing.assets.baoshichui_tradable} 个
                        </span>
                      </div>

                      <div className="flex items-center justify-between gap-1 text-[11px] apple-tabular">
                        <span className="text-[var(--apple-label-tertiary)]">道具税后</span>
                        <span className="font-semibold text-[var(--apple-label-secondary)]">
                          {formatWanGold(valuation.item_gold_after_tax)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Temp-Locked / Bound / Timebag subtle badges */}
                  {(sddLocked > 0 ||
                    sddBound > 0 ||
                    sddTimebag > 0 ||
                    bscLocked > 0 ||
                    bscBound > 0 ||
                    bscTimebag > 0) && (
                    <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] apple-tabular">
                      {sddLocked > 0 && (
                        <span className="rounded-full bg-[#FF9500]/[0.12] dark:bg-[#FF9F0A]/[0.18] px-2 py-[1.5px] font-medium text-[#B35F00] dark:text-[#FFB340]">
                          神兜兜临时锁 ×{sddLocked}
                        </span>
                      )}
                      {bscLocked > 0 && (
                        <span className="rounded-full bg-[#FF9500]/[0.12] dark:bg-[#FF9F0A]/[0.18] px-2 py-[1.5px] font-medium text-[#B35F00] dark:text-[#FFB340]">
                          宝石锤临时锁 ×{bscLocked}
                        </span>
                      )}
                      {unlockText && (
                        <span className="rounded-full bg-black/[0.045] dark:bg-white/[0.08] px-2 py-[1.5px] font-medium text-[var(--apple-label-secondary)]">
                          最早解锁 {unlockText}
                        </span>
                      )}
                      {sddBound > 0 && (
                        <span className="rounded-full bg-black/[0.05] dark:bg-white/[0.08] px-2 py-[1.5px] font-medium text-[var(--apple-label-tertiary)]">
                          神兜兜绑定 ×{sddBound}（不计入）
                        </span>
                      )}
                      {bscBound > 0 && (
                        <span className="rounded-full bg-black/[0.05] dark:bg-white/[0.08] px-2 py-[1.5px] font-medium text-[var(--apple-label-tertiary)]">
                          宝石锤绑定 ×{bscBound}（不计入）
                        </span>
                      )}
                      {sddTimebag > 0 && (
                        <span className="rounded-full bg-black/[0.05] dark:bg-white/[0.08] px-2 py-[1.5px] font-medium text-[var(--apple-label-tertiary)]">
                          临时包裹兜 ×{sddTimebag}
                        </span>
                      )}
                      {bscTimebag > 0 && (
                        <span className="rounded-full bg-black/[0.05] dark:bg-white/[0.08] px-2 py-[1.5px] font-medium text-[var(--apple-label-tertiary)]">
                          临时包裹锤 ×{bscTimebag}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Risk Warning Banner */}
                  {listing.risks?.has_warning && (
                    <div className="rounded-[12px] border border-[#FF3B30]/30 dark:border-[#FF453A]/35 bg-[#FF3B30]/[0.06] dark:bg-[#FF453A]/[0.12] px-3 py-2 flex items-start gap-2 text-[11.5px]">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[#FF3B30] dark:text-[#FF453A] mt-0.5" />
                      <div className="text-[#B71C1C] dark:text-[#FF6961] leading-snug">
                        <span className="font-semibold">风控提示：</span>
                        {riskMessages.length > 0
                          ? riskMessages.join(' · ')
                          : '该账号存在交易限制或异常记录，购买前请核实详情'}
                      </div>
                    </div>
                  )}
                </div>

                {/* Card Footer & CBG CTA */}
                <div className="pt-2.5 border-t border-[var(--apple-separator)] flex items-center justify-between gap-2">
                  <div className="min-w-0 text-[11px] text-[var(--apple-label-tertiary)] apple-tabular truncate">
                    {listing.listing_stage === 'fair_show' && listing.fair_show_end_time ? (
                      <span>公示至 {formatFairShowShort(listing.fair_show_end_time)}</span>
                    ) : listing.tracking?.first_seen_at ? (
                      <span>首次发现 {formatRelativeTime(listing.tracking.first_seen_at, nowMs)}</span>
                    ) : (
                      <span>{listing.game_ordersn}</span>
                    )}
                  </div>

                  {safeUrl ? (
                    <a
                      href={safeUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 h-8 px-3.5 rounded-full bg-[#007AFF] dark:bg-[#0A84FF] text-[12px] font-semibold text-white shrink-0 transition-opacity hover:opacity-90 active:opacity-80"
                    >
                      <span>去藏宝阁查看</span>
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  ) : (
                    <span className="text-[11.5px] text-[var(--apple-label-tertiary)]">
                      暂无链接
                    </span>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Footnote about scan channels & cache */}
      <div className="apple-card px-4 py-3 flex items-start gap-2.5 text-[11.5px] text-[var(--apple-label-secondary)]">
        <Info className="h-4 w-4 shrink-0 mt-0.5 text-[#007AFF] dark:text-[#0A84FF]" />
        <div className="leading-relaxed apple-tabular">
          三通道召回：神兜兜 {snapshot.scan.channel_counts?.shendoudou ?? 0} · 宝石锤{' '}
          {snapshot.scan.channel_counts?.baoshichui ?? 0} · 金币{' '}
          {snapshot.scan.channel_counts?.gold ?? 0}（去重 {snapshot.scan.raw_unique_count ?? 0}
          ，过滤 {snapshot.scan.filtered_out_count ?? 0}）。仅可交易道具计入估值，绑定与临时锁道具不计入。
        </div>
      </div>
    </section>
  );
}
