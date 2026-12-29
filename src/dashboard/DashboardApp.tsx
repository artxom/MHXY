import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Backpack,
  BarChart3,
  CheckCircle2,
  Clock,
  ExternalLink,
  Flame,
  Github,
  Loader2,
  Moon,
  PackageCheck,
  Radar,
  RefreshCw,
  Search,
  Sparkles,
  Sun,
  TrendingUp,
} from 'lucide-react';
import {
  SQUAD_INVENTORY_SLOTS,
  getSquadSlotMeta,
} from '@/assets/squad-backdrops';
import {
  CATEGORY_OPTIONS,
  compactItemNameKey,
  formatCategoryDisplay,
  normalizeCategoryKey,
} from '@/components/stall-monitor/previewData';
import type { SquadSlotNumber, StallCategoryName } from '@shared/types';
import {
  buildRawSnapshotUrl,
  buildRepoUrl,
  fetchLiveSnapshot,
  resolveSnapshotCoords,
} from './snapshotClient';
import type {
  PublicInventoryAccount,
  PublicScanItem,
  PublicSellableMatch,
  PublicSnapshot,
  SnapshotFetchChannel,
} from './types';

type DashboardTab = 'vacancies' | 'inventory' | 'market';
type MarketStatusFilter = 'all' | 'vacant' | 'owned' | 'full_p1' | 'crowded';
type MarketSortKey = 'default' | 'vacancy' | 'price_desc' | 'price_asc' | 'pages_asc';

const THEME_KEY = 'mhxy_pages_theme';
const AUTO_REFRESH_MS = 60_000;

function readInitialTheme(): 'dark' | 'light' {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // ignore
  }
  if (
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-color-scheme: light)').matches
  ) {
    return 'light';
  }
  return 'dark';
}

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function formatRelativeTime(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return '暂无记录';
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 45) return '刚刚';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分钟前`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} 小时 ${mins % 60} 分钟前`;
  const days = Math.floor(hrs / 24);
  return `${days} 天前`;
}

function formatDuration(seconds: number | undefined | null): string {
  if (!seconds || Number.isNaN(seconds) || seconds <= 0) return '—';
  if (seconds < 60) return `${seconds.toFixed(1)} 秒`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return `${mins} 分 ${secs} 秒`;
}

function formatPriceRange(item: {
  category: string;
  occupied_slots: number;
  min_price: number | null;
  max_price: number | null;
}): string {
  const isFabao = item.category === '法宝' || item.category === '法宝精华';
  const prefix = isFabao ? '单价 ' : '';
  if (
    item.occupied_slots === 0 ||
    (item.min_price === null && item.max_price === null)
  ) {
    return '暂无上架';
  }
  if (item.min_price !== null && item.max_price !== null) {
    if (item.min_price === item.max_price) {
      return `${prefix}${item.min_price.toLocaleString('zh-CN')}`;
    }
    return `${prefix}${item.min_price.toLocaleString('zh-CN')} ~ ${item.max_price.toLocaleString('zh-CN')}`;
  }
  const single = item.min_price ?? item.max_price;
  return single !== null ? `${prefix}${single.toLocaleString('zh-CN')}` : '暂无上架';
}

function formatSyncSource(source: string | undefined): string {
  if (source === 'scan_once') return '采集完成自动同步';
  if (source === 'inventory_update') return '五开库存变动同步';
  if (source === 'manual') return '手动触发同步';
  return source || '客户端同步';
}

function SlotBar({
  occupied,
  empty,
  vacant,
}: {
  occupied: number;
  empty: number;
  vacant: boolean;
}) {
  const occ = Math.max(0, Math.min(8, occupied));
  return (
    <div
      className="inline-flex items-center gap-0.5 shrink-0"
      title={`已占 ${occ} 格${vacant ? `，空余 ${empty} 格` : ''}`}
    >
      {Array.from({ length: 8 }).map((_, idx) => (
        <span
          key={idx}
          className={`inline-block w-1.5 h-3 rounded-[2px] ${
            idx < occ
              ? vacant
                ? 'bg-slate-400/80 dark:bg-slate-500'
                : 'bg-blue-500/65 dark:bg-blue-400/60'
              : vacant
                ? 'bg-emerald-500/30 border border-emerald-500/80'
                : 'bg-slate-300/40 dark:bg-slate-700/60'
          }`}
        />
      ))}
    </div>
  );
}

interface HolderSummary {
  slot: SquadSlotNumber;
  shortLabel: string;
  characterName: string;
  quantity: number;
}

export function DashboardApp() {
  const coords = useMemo(() => resolveSnapshotCoords(), []);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => readInitialTheme());
  const [snapshot, setSnapshot] = useState<PublicSnapshot | null>(null);
  const [channel, setChannel] = useState<SnapshotFetchChannel | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Navigation & Filter States
  const [activeTab, setActiveTab] = useState<DashboardTab>('vacancies');
  const [vacCategory, setVacCategory] = useState<'all' | StallCategoryName>('all');
  const [vacOnlySellable, setVacOnlySellable] = useState(false);
  const [vacQuery, setVacQuery] = useState('');

  const [selectedSlot, setSelectedSlot] = useState<'all' | SquadSlotNumber>('all');
  const [invCategory, setInvCategory] = useState<'all' | StallCategoryName>('all');
  const [invOnlyVacant, setInvOnlyVacant] = useState(false);
  const [invQuery, setInvQuery] = useState('');

  const [marketCategory, setMarketCategory] = useState<'all' | StallCategoryName>('all');
  const [marketStatus, setMarketStatus] = useState<MarketStatusFilter>('all');
  const [marketSort, setMarketSort] = useState<MarketSortKey>('default');
  const [marketQuery, setMarketQuery] = useState('');

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore
    }
  }, [theme]);

  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(t);
  }, []);

  const loadSnapshot = useCallback(
    async (opts?: { manual?: boolean }) => {
      if (opts?.manual) {
        setRefreshing(true);
      } else if (!snapshot) {
        setLoading(true);
      }
      try {
        const res = await fetchLiveSnapshot(coords, {
          bypassEtag: Boolean(opts?.manual),
        });
        setSnapshot(res.snapshot);
        setChannel(res.channel);
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
        setRefreshing(false);
        setNowMs(Date.now());
      }
    },
    [coords, snapshot],
  );

  useEffect(() => {
    void loadSnapshot();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [coords.owner, coords.repo, coords.branch, coords.path]);

  useEffect(() => {
    if (!autoRefresh) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadSnapshot();
      }
    }, AUTO_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [autoRefresh, loadSnapshot]);

  // Lookup maps for O(1) cross-referencing between inventory, vacancies & full market
  const {
    sellableLookup,
    marketLookup,
    holdersByItem,
    accountsList,
    activeAccountCount,
  } = useMemo(() => {
    const sMap = new Map<string, PublicSellableMatch>();
    const mMap = new Map<string, PublicScanItem>();
    const hMap = new Map<string, HolderSummary[]>();
    const accList: PublicInventoryAccount[] = [];
    let activeAccs = 0;

    if (snapshot) {
      for (const m of snapshot.sellable_matches ?? []) {
        const key = `${normalizeCategoryKey(m.category)}::${compactItemNameKey(m.item_name)}`;
        sMap.set(key, m);
      }
      for (const item of snapshot.scan.all_results ?? []) {
        const key = `${normalizeCategoryKey(item.category)}::${compactItemNameKey(item.item_name)}`;
        mMap.set(key, item);
      }
      for (const slot of [1, 2, 3, 4, 5] as SquadSlotNumber[]) {
        const acc = snapshot.inventory.accounts?.[String(slot)];
        if (!acc) continue;
        accList.push(acc);
        if (acc.total_count > 0) activeAccs += 1;

        for (const [rawCat, bucket] of Object.entries(acc.items ?? {})) {
          const cat = normalizeCategoryKey(rawCat);
          for (const [itemName, qty] of Object.entries(bucket ?? {})) {
            if (!qty || qty <= 0) continue;
            const key = `${cat}::${compactItemNameKey(itemName)}`;
            const arr = hMap.get(key) ?? [];
            arr.push({
              slot,
              shortLabel: acc.short_label,
              characterName: acc.character_name,
              quantity: qty,
            });
            hMap.set(key, arr);
          }
        }
      }
    }

    return {
      sellableLookup: sMap,
      marketLookup: mMap,
      holdersByItem: hMap,
      accountsList: accList,
      activeAccountCount: activeAccs,
    };
  }, [snapshot]);

  const vacancies = snapshot?.scan.vacancies ?? [];
  const allResults = snapshot?.scan.all_results ?? [];
  const sellableMatches = snapshot?.sellable_matches ?? [];
  const totalSellableUnits = useMemo(
    () => sellableMatches.reduce((sum, m) => sum + m.total_owned, 0),
    [sellableMatches],
  );

  // Filtered vacancies grouped by category
  const groupedVacancies = useMemo(() => {
    const q = vacQuery.trim().toLowerCase();
    const map = new Map<StallCategoryName, PublicScanItem[]>();
    for (const hit of vacancies) {
      const cat = normalizeCategoryKey(hit.category);
      if (vacCategory !== 'all' && cat !== vacCategory) continue;
      const key = `${cat}::${compactItemNameKey(hit.item_name)}`;
      if (vacOnlySellable && !sellableLookup.has(key)) continue;
      if (q && !hit.item_name.toLowerCase().includes(q)) continue;
      const list = map.get(cat) ?? [];
      list.push(hit);
      map.set(cat, list);
    }
    const order: StallCategoryName[] = ['低级兽诀', '低级内丹', '法宝'];
    return order
      .filter((k) => map.has(k))
      .map((catKey) => ({
        key: catKey,
        displayName: formatCategoryDisplay(catKey),
        items: map.get(catKey) ?? [],
      }));
  }, [vacancies, vacCategory, vacOnlySellable, vacQuery, sellableLookup]);

  // Filtered inventory rows (either aggregated across all 5 accounts or single slot)
  const inventoryRows = useMemo(() => {
    if (!snapshot) return [];
    const q = invQuery.trim().toLowerCase();
    const agg = new Map<
      string,
      {
        category: StallCategoryName;
        itemName: string;
        totalQuantity: number;
        holders: HolderSummary[];
        market: PublicScanItem | undefined;
      }
    >();

    const targetSlots: SquadSlotNumber[] =
      selectedSlot === 'all' ? [1, 2, 3, 4, 5] : [selectedSlot];

    for (const slot of targetSlots) {
      const acc = snapshot.inventory.accounts?.[String(slot)];
      if (!acc) continue;
      for (const [rawCat, bucket] of Object.entries(acc.items ?? {})) {
        const cat = normalizeCategoryKey(rawCat);
        if (invCategory !== 'all' && cat !== invCategory) continue;
        for (const [itemName, qty] of Object.entries(bucket ?? {})) {
          if (!qty || qty <= 0) continue;
          if (q && !itemName.toLowerCase().includes(q)) continue;
          const key = `${cat}::${compactItemNameKey(itemName)}`;
          const market = marketLookup.get(key);
          if (invOnlyVacant && !market?.is_vacant) continue;

          const existing = agg.get(key);
          const holder: HolderSummary = {
            slot,
            shortLabel: acc.short_label,
            characterName: acc.character_name,
            quantity: qty,
          };
          if (existing) {
            existing.totalQuantity += qty;
            existing.holders.push(holder);
          } else {
            agg.set(key, {
              category: cat,
              itemName,
              totalQuantity: qty,
              holders: [holder],
              market,
            });
          }
        }
      }
    }

    const catRank: Record<StallCategoryName, number> = {
      低级兽诀: 0,
      低级内丹: 1,
      法宝: 2,
    };

    return Array.from(agg.values()).sort((a, b) => {
      const vacDiff = Number(Boolean(b.market?.is_vacant)) - Number(Boolean(a.market?.is_vacant));
      if (vacDiff !== 0) return vacDiff;
      const qtyDiff = b.totalQuantity - a.totalQuantity;
      if (qtyDiff !== 0) return qtyDiff;
      const catDiff = catRank[a.category] - catRank[b.category];
      if (catDiff !== 0) return catDiff;
      return a.itemName.localeCompare(b.itemName, 'zh-CN');
    });
  }, [snapshot, selectedSlot, invCategory, invOnlyVacant, invQuery, marketLookup]);

  // Filtered & sorted full market rows
  const filteredMarketRows = useMemo(() => {
    const q = marketQuery.trim().toLowerCase();
    const list = allResults.filter((item) => {
      const cat = normalizeCategoryKey(item.category);
      if (marketCategory !== 'all' && cat !== marketCategory) return false;
      if (q && !item.item_name.toLowerCase().includes(q)) return false;

      const key = `${cat}::${compactItemNameKey(item.item_name)}`;
      if (marketStatus === 'vacant') return item.is_vacant;
      if (marketStatus === 'owned') return (holdersByItem.get(key)?.length ?? 0) > 0;
      if (marketStatus === 'full_p1') {
        return !item.is_vacant && item.page_total === 1;
      }
      if (marketStatus === 'crowded') {
        return (item.page_total ?? 0) > 1;
      }
      return true;
    });

    if (marketSort === 'default') return list;

    return [...list].sort((a, b) => {
      if (marketSort === 'vacancy') {
        const vDiff = Number(b.is_vacant) - Number(a.is_vacant);
        if (vDiff !== 0) return vDiff;
        return b.empty_slots - a.empty_slots;
      }
      if (marketSort === 'price_desc') {
        return (b.min_price ?? -1) - (a.min_price ?? -1);
      }
      if (marketSort === 'price_asc') {
        const ap = a.min_price ?? Number.MAX_SAFE_INTEGER;
        const bp = b.min_price ?? Number.MAX_SAFE_INTEGER;
        return ap - bp;
      }
      if (marketSort === 'pages_asc') {
        const ap = a.page_total ?? 999;
        const bp = b.page_total ?? 999;
        if (ap !== bp) return ap - bp;
        return a.occupied_slots - b.occupied_slots;
      }
      return 0;
    });
  }, [
    allResults,
    marketCategory,
    marketStatus,
    marketSort,
    marketQuery,
    holdersByItem,
  ]);

  const activeSlotBackdrop =
    activeTab === 'inventory' && selectedSlot !== 'all'
      ? getSquadSlotMeta(selectedSlot)
      : null;

  return (
    <div
      className="min-h-screen relative overflow-x-hidden"
      style={{ backgroundColor: 'var(--app-bg)', color: 'var(--app-text)' }}
    >
      {/* Subtle Ambient Background */}
      <div className="pointer-events-none fixed inset-0 z-0 overflow-hidden">
        {activeSlotBackdrop ? (
          <>
            <img
              src={activeSlotBackdrop.backdropUrl}
              alt=""
              className="w-full h-full object-cover object-top opacity-15 dark:opacity-20 transition-opacity duration-500 scale-105 blur-[1px]"
            />
            <div
              className="absolute inset-0"
              style={{
                background:
                  theme === 'dark'
                    ? 'linear-gradient(180deg, rgba(11,15,23,0.78) 0%, rgba(11,15,23,0.92) 55%, rgba(11,15,23,0.98) 100%)'
                    : 'linear-gradient(180deg, rgba(244,246,250,0.75) 0%, rgba(244,246,250,0.92) 60%, rgba(244,246,250,0.98) 100%)',
              }}
            />
          </>
        ) : (
          <div
            className="absolute inset-0"
            style={{
              background:
                theme === 'dark'
                  ? 'radial-gradient(ellipse 80% 45% at 50% -10%, rgba(37, 99, 235, 0.16), transparent 65%), radial-gradient(ellipse 50% 35% at 90% 10%, rgba(16, 185, 129, 0.10), transparent 60%)'
                  : 'radial-gradient(ellipse 80% 45% at 50% -10%, rgba(37, 99, 235, 0.09), transparent 65%), radial-gradient(ellipse 50% 35% at 90% 10%, rgba(16, 185, 129, 0.07), transparent 60%)',
            }}
          />
        )}
      </div>

      {/* Main Container */}
      <div className="relative z-10 max-w-6xl mx-auto px-3.5 sm:px-6 py-4 sm:py-6 pb-14 space-y-5">
        {/* Top Bar */}
        <header className="stall-glass-card p-4 sm:p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-start gap-3 min-w-0">
              <div className="h-10 w-10 rounded-xl bg-gradient-to-br from-blue-500 to-emerald-500 text-white flex items-center justify-center shadow-md shrink-0">
                <Radar className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h1 className="text-lg sm:text-xl font-extrabold tracking-tight">
                    梦幻西游 · 摆摊 &amp; 五开库存实时看板
                  </h1>
                  {snapshot && (
                    <span
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                        snapshot.scan.status === 'ok'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35'
                          : snapshot.scan.status === 'never_run'
                            ? 'bg-slate-500/15 app-muted border-slate-500/25'
                            : 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35'
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          snapshot.scan.status === 'ok'
                            ? 'bg-emerald-500'
                            : snapshot.scan.status === 'never_run'
                              ? 'bg-slate-400'
                              : 'bg-amber-500'
                        }`}
                      />
                      {snapshot.scan.status === 'ok'
                        ? '在线同步正常'
                        : snapshot.scan.status === 'never_run'
                          ? '等待首次采集'
                          : snapshot.scan.status === 'skipped_locked'
                            ? '锁屏跳过'
                            : '采集异常'}
                    </span>
                  )}
                </div>

                <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs app-muted">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5" />
                    最近采集：
                    <strong className="app-secondary font-mono">
                      {formatDateTime(snapshot?.scan.finished_at)}
                    </strong>
                    {snapshot?.scan.finished_at && (
                      <span className="text-[11px] opacity-80">
                        ({formatRelativeTime(snapshot.scan.finished_at, nowMs)})
                      </span>
                    )}
                  </span>
                  {snapshot?.synced_at && (
                    <span>
                      云端同步：
                      <span className="font-mono">
                        {formatRelativeTime(snapshot.synced_at, nowMs)}
                      </span>
                      {' · '}
                      {formatSyncSource(snapshot.sync_source)}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Header Controls */}
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-xs stall-glass-panel cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={autoRefresh}
                  onChange={(e) => setAutoRefresh(e.target.checked)}
                  className="h-3.5 w-3.5 accent-blue-600"
                />
                <span className="app-secondary">60s 自动刷新</span>
              </label>

              <button
                type="button"
                disabled={refreshing || loading}
                onClick={() => void loadSnapshot({ manual: true })}
                className="app-btn-primary py-1.5 px-3 text-xs"
              >
                {refreshing || loading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="h-3.5 w-3.5" />
                )}
                立即刷新
              </button>

              <button
                type="button"
                onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
                className="app-btn-secondary py-1.5 px-2.5 text-xs"
                title="切换明暗主题"
                aria-label="切换明暗主题"
              >
                {theme === 'dark' ? (
                  <Sun className="h-3.5 w-3.5 text-amber-400" />
                ) : (
                  <Moon className="h-3.5 w-3.5 text-slate-600" />
                )}
              </button>
            </div>
          </div>

          {/* 4 KPI Cards */}
          {snapshot && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3 pt-1">
              <button
                type="button"
                onClick={() => {
                  setActiveTab('vacancies');
                  setVacOnlySellable(sellableMatches.length > 0);
                }}
                className={`rounded-xl border p-3 text-left transition-all hover:shadow-sm ${
                  sellableMatches.length > 0
                    ? 'border-emerald-500/45 bg-emerald-500/10'
                    : 'stall-glass-panel'
                }`}
              >
                <div className="text-[11px] app-muted font-medium flex items-center justify-between">
                  <span>可立即出货命中</span>
                  <Flame
                    className={`h-3.5 w-3.5 ${
                      sellableMatches.length > 0 ? 'text-amber-500' : 'opacity-40'
                    }`}
                  />
                </div>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span
                    className={`text-2xl font-extrabold font-mono tabular-nums ${
                      sellableMatches.length > 0
                        ? 'text-emerald-600 dark:text-emerald-400'
                        : ''
                    }`}
                  >
                    {sellableMatches.length}
                  </span>
                  <span className="text-xs app-muted">
                    项 · {totalSellableUnits} 件现货
                  </span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setActiveTab('vacancies');
                  setVacOnlySellable(false);
                }}
                className="rounded-xl border p-3 text-left stall-glass-panel transition-all hover:border-amber-500/40"
              >
                <div className="text-[11px] app-muted font-medium flex items-center justify-between">
                  <span>本服第一页空位</span>
                  <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                </div>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="text-2xl font-extrabold font-mono tabular-nums text-amber-600 dark:text-amber-400">
                    {snapshot.scan.vacant_count}
                  </span>
                  <span className="text-xs app-muted">
                    项 · 新增 {snapshot.scan.new_vacant_count}
                  </span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('market')}
                className="rounded-xl border p-3 text-left stall-glass-panel transition-all hover:border-blue-500/40"
              >
                <div className="text-[11px] app-muted font-medium flex items-center justify-between">
                  <span>本轮已扫品类</span>
                  <BarChart3 className="h-3.5 w-3.5 text-blue-500" />
                </div>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="text-2xl font-extrabold font-mono tabular-nums text-blue-600 dark:text-blue-400">
                    {snapshot.scan.total_scanned}
                  </span>
                  <span className="text-xs app-muted">
                    项 · {formatDuration(snapshot.scan.duration_seconds)}
                  </span>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setActiveTab('inventory')}
                className="rounded-xl border p-3 text-left stall-glass-panel transition-all hover:border-violet-500/40"
              >
                <div className="text-[11px] app-muted font-medium flex items-center justify-between">
                  <span>五开仓库库存</span>
                  <Backpack className="h-3.5 w-3.5 text-violet-500" />
                </div>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="text-2xl font-extrabold font-mono tabular-nums text-violet-600 dark:text-violet-400">
                    {snapshot.inventory.total_items}
                  </span>
                  <span className="text-xs app-muted">
                    件 · {activeAccountCount}/5 号有货
                  </span>
                </div>
              </button>
            </div>
          )}
        </header>

        {/* Loading / Error Banners */}
        {loading && !snapshot && (
          <div className="stall-glass-card p-10 flex flex-col items-center justify-center gap-3 text-sm app-muted">
            <Loader2 className="h-7 w-7 animate-spin text-blue-500" />
            <span>正在从 GitHub 实时分支拉取最新摆摊与库存快照…</span>
          </div>
        )}

        {error && (
          <div className="rounded-xl border border-red-500/40 bg-red-500/10 p-4 flex items-start gap-3 text-xs sm:text-sm text-red-700 dark:text-red-300">
            <AlertTriangle className="h-5 w-5 shrink-0 mt-0.5" />
            <div className="space-y-1 min-w-0">
              <div className="font-bold">拉取云端数据遇到问题</div>
              <div className="break-all opacity-90">{error}</div>
            </div>
          </div>
        )}

        {snapshot && (
          <>
            {/* HERO SECTION: 🔥 可立即上架出货 */}
            {sellableMatches.length > 0 ? (
              <section
                className="stall-glass-card p-4 sm:p-5 space-y-3.5 border-2"
                style={{
                  borderColor: 'rgba(16, 185, 129, 0.55)',
                  backgroundImage:
                    'linear-gradient(135deg, rgba(16, 185, 129, 0.13) 0%, rgba(245, 158, 11, 0.08) 55%, transparent 100%)',
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div className="h-9 w-9 rounded-xl bg-gradient-to-br from-amber-400 to-emerald-500 text-slate-950 flex items-center justify-center shadow-md shrink-0">
                      <Flame className="h-5 w-5" />
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="text-base font-extrabold tracking-tight">
                          可立即上架出货
                        </h2>
                        <span className="px-2 py-0.5 rounded-full text-xs font-extrabold bg-emerald-500 text-white tabular-nums">
                          {sellableMatches.length} 项命中
                        </span>
                      </div>
                      <p className="text-xs app-secondary mt-0.5">
                        以下物品本服第一页仍有空位且五开仓库有现货（合计{' '}
                        <strong className="font-mono">{totalSellableUnits}</strong> 件），可直接切对应账号上架。
                      </p>
                    </div>
                  </div>
                  <span className="hidden sm:inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30">
                    <TrendingUp className="h-3.5 w-3.5" />
                    库存 × 空位实时匹配
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {sellableMatches.map((match) => (
                    <div
                      key={`${match.category}::${match.item_name}`}
                      className="rounded-xl border p-3.5 space-y-2.5"
                      style={{
                        backgroundColor: 'var(--app-surface)',
                        borderColor: match.is_new
                          ? 'rgba(245, 158, 11, 0.55)'
                          : 'var(--app-border)',
                      }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="text-sm font-extrabold">
                            {match.item_name}
                          </span>
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-medium stall-glass-panel app-secondary">
                            {formatCategoryDisplay(match.category)}
                          </span>
                          {match.is_new ? (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/40">
                              新增
                            </span>
                          ) : (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-500/15 app-secondary">
                              持续
                            </span>
                          )}
                        </div>
                        <div className="text-xs font-mono font-bold tabular-nums text-amber-700 dark:text-amber-300 shrink-0">
                          {formatPriceRange(match)}
                        </div>
                      </div>

                      <div className="flex items-center gap-2 text-[11px] font-mono">
                        <SlotBar
                          occupied={match.occupied_slots}
                          empty={match.empty_slots}
                          vacant
                        />
                        <span className="app-secondary">
                          {match.occupied_slots}/8
                        </span>
                        <span className="font-bold text-emerald-600 dark:text-emerald-400">
                          空{match.empty_slots}位
                        </span>
                        <span className="app-muted ml-auto">
                          分页 {match.pagination_text || '1/1'}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                        {match.holders.map((h) => {
                          const meta = getSquadSlotMeta(h.slot);
                          return (
                            <button
                              key={h.slot}
                              type="button"
                              onClick={() => {
                                setSelectedSlot(h.slot);
                                setActiveTab('inventory');
                              }}
                              className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border text-[11px] font-semibold transition-transform hover:scale-[1.02] ${meta.accentBgClass} ${meta.accentTextClass} ${meta.accentBorderClass}`}
                            >
                              <span
                                className="h-1.5 w-1.5 rounded-full"
                                style={{ backgroundColor: meta.accentColor }}
                              />
                              <span>
                                {meta.shortBadge} {h.character_name}
                              </span>
                              <span className="font-mono font-extrabold">
                                ×{h.quantity}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ) : (
              <section className="stall-glass-card px-4 py-3 flex items-center gap-3">
                <div className="h-9 w-9 rounded-xl bg-slate-500/10 border border-slate-500/20 flex items-center justify-center shrink-0 app-muted">
                  <PackageCheck className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold flex items-center gap-2">
                    <span>可立即上架出货</span>
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-500/15 app-muted">
                      0 项命中
                    </span>
                  </div>
                  <p className="text-xs app-muted mt-0.5">
                    {snapshot.inventory.total_items === 0
                      ? '当前五开库存为空，在本地客户端录入仓库后会自动同步到此页面并高亮匹配。'
                      : `当前本服共有 ${snapshot.scan.vacant_count} 个第一页空位，暂与五开现有 ${snapshot.inventory.total_items} 件库存无重合。`}
                  </p>
                </div>
              </section>
            )}

            {/* Tab Navigation */}
            <nav className="flex flex-wrap items-center gap-2">
              {(
                [
                  {
                    id: 'vacancies' as const,
                    label: '本服空位看板',
                    count: vacancies.length,
                    icon: Sparkles,
                  },
                  {
                    id: 'inventory' as const,
                    label: '五开仓库库存',
                    count: snapshot.inventory.total_items,
                    icon: Backpack,
                  },
                  {
                    id: 'market' as const,
                    label: '全部品类行情',
                    count: allResults.length,
                    icon: BarChart3,
                  },
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setActiveTab(tab.id)}
                    className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl border text-xs sm:text-sm font-bold transition-all ${
                      active
                        ? 'border-blue-500 bg-blue-600 text-white shadow-sm'
                        : 'stall-glass-card app-secondary hover:border-blue-500/45'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    <span>{tab.label}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded-md font-mono text-[11px] tabular-nums ${
                        active
                          ? 'bg-white/20 text-white'
                          : 'bg-slate-500/15 app-muted'
                      }`}
                    >
                      {tab.count}
                    </span>
                  </button>
                );
              })}
            </nav>

            {/* TAB 1: 本服摆摊空位看板 */}
            {activeTab === 'vacancies' && (
              <section className="stall-glass-card p-4 sm:p-5 space-y-4">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setVacOnlySellable((p) => !p)}
                      className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border font-semibold transition-colors ${
                        vacOnlySellable
                          ? 'border-emerald-500 bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                          : 'stall-glass-panel app-secondary hover:border-emerald-500/45'
                      }`}
                    >
                      <Flame className="h-3 w-3 text-amber-500" />
                      仅看可出货 ({sellableMatches.length})
                    </button>

                    <button
                      type="button"
                      onClick={() => setVacCategory('all')}
                      className={`px-2.5 py-1.5 rounded-lg border font-medium transition-colors ${
                        vacCategory === 'all'
                          ? 'border-blue-500 bg-blue-500/15 text-blue-600 dark:text-blue-300'
                          : 'stall-glass-panel app-muted'
                      }`}
                    >
                      全部 ({vacancies.length})
                    </button>
                    {CATEGORY_OPTIONS.map((opt) => {
                      const cnt = vacancies.filter(
                        (v) => normalizeCategoryKey(v.category) === opt.value,
                      ).length;
                      if (cnt === 0) return null;
                      const active = vacCategory === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setVacCategory(opt.value)}
                          className={`px-2.5 py-1.5 rounded-lg border font-medium transition-colors ${
                            active
                              ? 'border-blue-500 bg-blue-500/15 text-blue-600 dark:text-blue-300'
                              : 'stall-glass-panel app-muted'
                          }`}
                        >
                          {opt.label} ({cnt})
                        </button>
                      );
                    })}
                  </div>

                  <div className="relative w-full md:w-56">
                    <Search className="h-3.5 w-3.5 absolute left-3 top-1/2 -translate-y-1/2 app-muted" />
                    <input
                      type="text"
                      value={vacQuery}
                      onChange={(e) => setVacQuery(e.target.value)}
                      placeholder="搜索空位物品名…"
                      className="app-input w-full pl-8 py-1.5 text-xs"
                    />
                  </div>
                </div>

                {groupedVacancies.length === 0 ? (
                  <div className="py-10 text-center text-xs sm:text-sm app-muted">
                    {vacancies.length === 0
                      ? '本轮采集暂未发现第一页空位物品。'
                      : '当前筛选条件下没有匹配的空位物品。'}
                  </div>
                ) : (
                  <div className="space-y-5">
                    {groupedVacancies.map((group) => (
                      <div key={group.key} className="space-y-2.5">
                        <div className="flex items-center justify-between text-xs">
                          <h3 className="font-bold flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full bg-amber-500" />
                            {group.displayName}
                          </h3>
                          <span className="app-muted font-mono">
                            {group.items.length} 项空位
                          </span>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                          {group.items.map((hit) => {
                            const key = `${group.key}::${compactItemNameKey(hit.item_name)}`;
                            const holders = holdersByItem.get(key) ?? [];
                            const isSellable = holders.length > 0;
                            return (
                              <div
                                key={key}
                                className={`rounded-xl border p-3.5 space-y-2 transition-colors ${
                                  isSellable
                                    ? 'border-emerald-500/45 bg-emerald-500/5'
                                    : 'stall-glass-panel'
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span className="text-sm font-bold truncate">
                                      {hit.item_name}
                                    </span>
                                    {hit.is_new ? (
                                      <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/40 shrink-0">
                                        新增
                                      </span>
                                    ) : (
                                      <span className="px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-500/15 app-muted shrink-0">
                                        持续
                                      </span>
                                    )}
                                  </div>
                                  <span className="font-mono text-xs font-bold tabular-nums text-amber-700 dark:text-amber-300 shrink-0">
                                    {formatPriceRange(hit)}
                                  </span>
                                </div>

                                <div className="flex flex-wrap items-center gap-2 text-[11px] font-mono">
                                  <SlotBar
                                    occupied={hit.occupied_slots}
                                    empty={hit.empty_slots}
                                    vacant
                                  />
                                  <span className="app-secondary">
                                    {hit.occupied_slots}/8
                                  </span>
                                  <span className="font-bold text-emerald-600 dark:text-emerald-400">
                                    空{hit.empty_slots}位
                                  </span>
                                  <span className="app-muted">
                                    页码 {hit.pagination_text || '1/1'}
                                  </span>
                                  {hit.stack_counts.length > 0 && (
                                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-600 dark:text-blue-300">
                                      堆叠 {hit.stack_counts.join('/')}
                                    </span>
                                  )}
                                </div>

                                {hit.prices.length > 0 && (
                                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                                    <span className="text-[10px] app-muted mr-0.5">
                                      在售:
                                    </span>
                                    {hit.prices.map((p, idx) => (
                                      <span
                                        key={`${p}-${idx}`}
                                        className="px-1.5 py-0.5 rounded text-[10px] font-mono tabular-nums bg-slate-500/10 app-secondary"
                                      >
                                        {p.toLocaleString('zh-CN')}
                                      </span>
                                    ))}
                                  </div>
                                )}

                                {holders.length > 0 && (
                                  <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-emerald-500/20">
                                    <span className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                                      五开现货：
                                    </span>
                                    {holders.map((h) => {
                                      const meta = getSquadSlotMeta(h.slot);
                                      return (
                                        <span
                                          key={h.slot}
                                          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold border ${meta.accentBgClass} ${meta.accentTextClass} ${meta.accentBorderClass}`}
                                        >
                                          {meta.shortBadge} ×{h.quantity}
                                        </span>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* TAB 2: 五开仓库库存总览 */}
            {activeTab === 'inventory' && (
              <section className="stall-glass-card p-4 sm:p-5 space-y-4">
                {/* 5-Account Selector Strip */}
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedSlot('all')}
                    className={`rounded-xl border p-2.5 text-left transition-all ${
                      selectedSlot === 'all'
                        ? 'border-blue-500 bg-blue-500/15 ring-1 ring-blue-500/40'
                        : 'stall-glass-panel hover:border-blue-500/40'
                    }`}
                  >
                    <div className="text-xs font-bold">全部五开汇总</div>
                    <div className="text-[11px] app-muted mt-1 font-mono">
                      共 {snapshot.inventory.total_items} 件
                    </div>
                  </button>

                  {SQUAD_INVENTORY_SLOTS.map((meta) => {
                    const acc = accountsList.find((a) => a.slot === meta.slot);
                    const total = acc?.total_count ?? 0;
                    const active = selectedSlot === meta.slot;
                    return (
                      <button
                        key={meta.slot}
                        type="button"
                        onClick={() => setSelectedSlot(meta.slot)}
                        className={`rounded-xl border p-2.5 text-left transition-all ${
                          active
                            ? `${meta.accentBgClass} ${meta.accentBorderClass} ring-1`
                            : 'stall-glass-panel hover:border-slate-400/50'
                        }`}
                        style={
                          active ? { borderColor: meta.accentColor } : undefined
                        }
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span
                            className="text-xs font-bold truncate"
                            style={{ color: active ? meta.accentColor : undefined }}
                          >
                            {meta.shortBadge}
                          </span>
                          <span className="font-mono text-[11px] font-extrabold tabular-nums">
                            {total}
                          </span>
                        </div>
                        <div className="text-[11px] app-muted truncate mt-0.5">
                          {acc?.character_name || meta.characterName} ·{' '}
                          {meta.roleLabel}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {/* Inventory Filters */}
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setInvOnlyVacant((p) => !p)}
                      className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border font-semibold transition-colors ${
                        invOnlyVacant
                          ? 'border-emerald-500 bg-emerald-500/20 text-emerald-700 dark:text-emerald-300'
                          : 'stall-glass-panel app-secondary'
                      }`}
                    >
                      <Flame className="h-3 w-3 text-amber-500" />
                      仅看当前有空位
                    </button>

                    <button
                      type="button"
                      onClick={() => setInvCategory('all')}
                      className={`px-2.5 py-1.5 rounded-lg border font-medium ${
                        invCategory === 'all'
                          ? 'border-blue-500 bg-blue-500/15 text-blue-600 dark:text-blue-300'
                          : 'stall-glass-panel app-muted'
                      }`}
                    >
                      全部分类
                    </button>
                    {CATEGORY_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setInvCategory(opt.value)}
                        className={`px-2.5 py-1.5 rounded-lg border font-medium ${
                          invCategory === opt.value
                            ? 'border-blue-500 bg-blue-500/15 text-blue-600 dark:text-blue-300'
                            : 'stall-glass-panel app-muted'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <div className="relative w-full md:w-56">
                    <Search className="h-3.5 w-3.5 absolute left-3 top-1/2 -translate-y-1/2 app-muted" />
                    <input
                      type="text"
                      value={invQuery}
                      onChange={(e) => setInvQuery(e.target.value)}
                      placeholder="搜索库存物品…"
                      className="app-input w-full pl-8 py-1.5 text-xs"
                    />
                  </div>
                </div>

                {inventoryRows.length === 0 ? (
                  <div className="py-10 text-center text-xs sm:text-sm app-muted">
                    {selectedSlot === 'all'
                      ? '当前筛选条件下暂无库存物品。'
                      : `${getSquadSlotMeta(selectedSlot).displayTitle} 暂未录入对应库存。`}
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {inventoryRows.map((row) => {
                      const isVacant = Boolean(row.market?.is_vacant);
                      return (
                        <div
                          key={`${row.category}::${row.itemName}`}
                          className={`rounded-xl border p-3 space-y-2 ${
                            isVacant
                              ? 'border-emerald-500/50 bg-emerald-500/10'
                              : 'stall-glass-panel'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="text-sm font-bold truncate">
                                  {row.itemName}
                                </span>
                                <span className="px-1.5 py-0.5 rounded text-[10px] bg-slate-500/15 app-muted shrink-0">
                                  {formatCategoryDisplay(row.category)}
                                </span>
                              </div>
                            </div>
                            <span className="px-2 py-0.5 rounded-lg font-mono text-xs font-extrabold tabular-nums bg-blue-500/15 text-blue-600 dark:text-blue-300 shrink-0">
                              ×{row.totalQuantity}
                            </span>
                          </div>

                          {/* Live market price & vacancy link */}
                          {row.market ? (
                            <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                              {row.market.is_vacant ? (
                                <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 font-bold">
                                  <CheckCircle2 className="h-3 w-3" />
                                  空{row.market.empty_slots}位 (
                                  {row.market.occupied_slots}/8)
                                </span>
                              ) : (
                                <span className="app-muted">
                                  已满 · {row.market.pagination_text || '—'}
                                </span>
                              )}
                              <span className="text-amber-700 dark:text-amber-300 font-semibold">
                                {formatPriceRange(row.market)}
                              </span>
                            </div>
                          ) : (
                            <div className="text-[11px] app-muted">
                              本轮未采集该品类行情
                            </div>
                          )}

                          {/* Holders chips */}
                          <div className="flex flex-wrap gap-1 pt-0.5">
                            {row.holders.map((h) => {
                              const meta = getSquadSlotMeta(h.slot);
                              return (
                                <span
                                  key={h.slot}
                                  className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-semibold border ${meta.accentBgClass} ${meta.accentTextClass} ${meta.accentBorderClass}`}
                                >
                                  {meta.shortBadge} ×{h.quantity}
                                </span>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {snapshot.inventory.updated_at && (
                  <div className="text-[11px] app-muted text-right font-mono">
                    库存最后更新：{formatDateTime(snapshot.inventory.updated_at)}
                  </div>
                )}
              </section>
            )}

            {/* TAB 3: 全部品类行情表 (90+ items searchable & sortable) */}
            {activeTab === 'market' && (
              <section className="stall-glass-card p-4 sm:p-5 space-y-4">
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setMarketCategory('all')}
                      className={`px-2.5 py-1.5 rounded-lg border font-medium ${
                        marketCategory === 'all'
                          ? 'border-blue-500 bg-blue-500/15 text-blue-600 dark:text-blue-300'
                          : 'stall-glass-panel app-muted'
                      }`}
                    >
                      全部 ({allResults.length})
                    </button>
                    {CATEGORY_OPTIONS.map((opt) => {
                      const cnt = allResults.filter(
                        (r) => normalizeCategoryKey(r.category) === opt.value,
                      ).length;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => setMarketCategory(opt.value)}
                          className={`px-2.5 py-1.5 rounded-lg border font-medium ${
                            marketCategory === opt.value
                              ? 'border-blue-500 bg-blue-500/15 text-blue-600 dark:text-blue-300'
                              : 'stall-glass-panel app-muted'
                          }`}
                        >
                          {opt.label} ({cnt})
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <select
                      value={marketStatus}
                      onChange={(e) =>
                        setMarketStatus(e.target.value as MarketStatusFilter)
                      }
                      className="app-input py-1.5 text-xs"
                      aria-label="筛选状态"
                    >
                      <option value="all">全部状态</option>
                      <option value="vacant">仅看有空位</option>
                      <option value="owned">仅看我有库存</option>
                      <option value="full_p1">1/1 满页（8/8）</option>
                      <option value="crowded">多页拥挤（1/2+）</option>
                    </select>

                    <div className="inline-flex items-center gap-1">
                      <ArrowUpDown className="h-3.5 w-3.5 app-muted" />
                      <select
                        value={marketSort}
                        onChange={(e) =>
                          setMarketSort(e.target.value as MarketSortKey)
                        }
                        className="app-input py-1.5 text-xs"
                        aria-label="排序方式"
                      >
                        <option value="default">默认采集顺序</option>
                        <option value="vacancy">空位数量优先</option>
                        <option value="price_desc">最低价从高到低</option>
                        <option value="price_asc">最低价从低到高</option>
                        <option value="pages_asc">页数从少到多</option>
                      </select>
                    </div>

                    <div className="relative flex-1 sm:w-48">
                      <Search className="h-3.5 w-3.5 absolute left-3 top-1/2 -translate-y-1/2 app-muted" />
                      <input
                        type="text"
                        value={marketQuery}
                        onChange={(e) => setMarketQuery(e.target.value)}
                        placeholder="搜索任意物品查价…"
                        className="app-input w-full pl-8 py-1.5 text-xs"
                      />
                    </div>
                  </div>
                </div>

                {filteredMarketRows.length === 0 ? (
                  <div className="py-10 text-center text-xs sm:text-sm app-muted">
                    没有符合条件的品类行情数据。
                  </div>
                ) : (
                  <>
                    {/* Desktop Table */}
                    <div className="hidden md:block overflow-x-auto rounded-xl border" style={{ borderColor: 'var(--app-border)' }}>
                      <table className="w-full text-xs border-collapse">
                        <thead>
                          <tr
                            className="text-left app-muted border-b"
                            style={{
                              backgroundColor: 'var(--app-panel)',
                              borderColor: 'var(--app-border)',
                            }}
                          >
                            <th className="py-2.5 px-3 font-semibold">物品</th>
                            <th className="py-2.5 px-3 font-semibold">分类</th>
                            <th className="py-2.5 px-3 font-semibold">摊位状态</th>
                            <th className="py-2.5 px-3 font-semibold">首页占用 / 页码</th>
                            <th className="py-2.5 px-3 font-semibold text-right">
                              当前价格区间
                            </th>
                            <th className="py-2.5 px-3 font-semibold">五开持仓</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y" style={{ borderColor: 'var(--app-border)' }}>
                          {filteredMarketRows.map((item) => {
                            const cat = normalizeCategoryKey(item.category);
                            const key = `${cat}::${compactItemNameKey(item.item_name)}`;
                            const holders = holdersByItem.get(key) ?? [];
                            return (
                              <tr
                                key={key}
                                className={`transition-colors ${
                                  item.is_vacant && holders.length > 0
                                    ? 'bg-emerald-500/10'
                                    : item.is_vacant
                                      ? 'bg-amber-500/5'
                                      : 'hover:bg-slate-500/5'
                                }`}
                              >
                                <td className="py-2.5 px-3 font-bold">
                                  <div className="flex items-center gap-1.5">
                                    <span>{item.item_name}</span>
                                    {item.is_vacant && item.is_new && (
                                      <span className="px-1 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-700 dark:text-amber-300">
                                        新增
                                      </span>
                                    )}
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 app-muted">
                                  {formatCategoryDisplay(item.category)}
                                </td>
                                <td className="py-2.5 px-3">
                                  {item.is_vacant ? (
                                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/35">
                                      空 {item.empty_slots} 位
                                    </span>
                                  ) : (item.page_total ?? 0) > 1 ? (
                                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-blue-500/10 text-blue-600 dark:text-blue-300">
                                      多页拥挤
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-medium bg-slate-500/15 app-muted">
                                      1/1 满页
                                    </span>
                                  )}
                                </td>
                                <td className="py-2.5 px-3 font-mono">
                                  <div className="inline-flex items-center gap-2">
                                    <SlotBar
                                      occupied={item.occupied_slots}
                                      empty={item.empty_slots}
                                      vacant={item.is_vacant}
                                    />
                                    <span className="app-secondary">
                                      {item.occupied_slots}/8
                                    </span>
                                    <span className="app-muted">
                                      ({item.pagination_text || '—'})
                                    </span>
                                  </div>
                                </td>
                                <td className="py-2.5 px-3 text-right font-mono font-semibold tabular-nums text-amber-700 dark:text-amber-300">
                                  {formatPriceRange(item)}
                                </td>
                                <td className="py-2.5 px-3">
                                  {holders.length === 0 ? (
                                    <span className="app-muted">—</span>
                                  ) : (
                                    <div className="flex flex-wrap gap-1">
                                      {holders.map((h) => {
                                        const meta = getSquadSlotMeta(h.slot);
                                        return (
                                          <span
                                            key={h.slot}
                                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${meta.accentBgClass} ${meta.accentTextClass} ${meta.accentBorderClass}`}
                                          >
                                            {meta.shortBadge} ×{h.quantity}
                                          </span>
                                        );
                                      })}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Mobile Compact Cards */}
                    <div className="md:hidden space-y-2">
                      {filteredMarketRows.map((item) => {
                        const cat = normalizeCategoryKey(item.category);
                        const key = `${cat}::${compactItemNameKey(item.item_name)}`;
                        const holders = holdersByItem.get(key) ?? [];
                        return (
                          <div
                            key={key}
                            className={`rounded-xl border p-3 space-y-1.5 ${
                              item.is_vacant && holders.length > 0
                                ? 'border-emerald-500/45 bg-emerald-500/10'
                                : item.is_vacant
                                  ? 'border-amber-500/35 bg-amber-500/5'
                                  : 'stall-glass-panel'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <span className="text-sm font-bold truncate">
                                  {item.item_name}
                                </span>
                                <span className="text-[10px] app-muted shrink-0">
                                  {formatCategoryDisplay(item.category)}
                                </span>
                              </div>
                              <span className="font-mono text-xs font-bold text-amber-700 dark:text-amber-300 shrink-0">
                                {formatPriceRange(item)}
                              </span>
                            </div>

                            <div className="flex items-center justify-between text-[11px] font-mono">
                              <div className="inline-flex items-center gap-2">
                                <SlotBar
                                  occupied={item.occupied_slots}
                                  empty={item.empty_slots}
                                  vacant={item.is_vacant}
                                />
                                <span>
                                  {item.occupied_slots}/8 ·{' '}
                                  {item.pagination_text || '—'}
                                </span>
                              </div>
                              {item.is_vacant ? (
                                <span className="font-bold text-emerald-600 dark:text-emerald-400">
                                  空{item.empty_slots}位
                                </span>
                              ) : (
                                <span className="app-muted">已满</span>
                              )}
                            </div>

                            {holders.length > 0 && (
                              <div className="flex flex-wrap gap-1 pt-0.5">
                                {holders.map((h) => {
                                  const meta = getSquadSlotMeta(h.slot);
                                  return (
                                    <span
                                      key={h.slot}
                                      className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${meta.accentBgClass} ${meta.accentTextClass} ${meta.accentBorderClass}`}
                                    >
                                      {meta.shortBadge} ×{h.quantity}
                                    </span>
                                  );
                                })}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}

                {snapshot.scan.skipped_items.length > 0 && (
                  <div className="rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-[11px] app-secondary">
                    <span className="font-semibold text-amber-700 dark:text-amber-300">
                      本轮跳过品类 ({snapshot.scan.skipped_items.length})：
                    </span>
                    {snapshot.scan.skipped_items.join('、')}
                  </div>
                )}
              </section>
            )}
          </>
        )}

        {/* Footer */}
        <footer className="flex flex-wrap items-center justify-between gap-2 text-[11px] app-muted px-1 pt-2">
          <div className="flex flex-wrap items-center gap-2">
            <span>
              数据桥梁：{coords.owner}/{coords.repo}@{coords.branch}
            </span>
            {channel && (
              <span className="px-1.5 py-0.5 rounded bg-slate-500/10 font-mono">
                {channel === 'github_api' ? 'GitHub API 实时通道' : 'Raw CDN 备用通道'}
              </span>
            )}
          </div>
          <div className="flex items-center gap-3">
            <a
              href={buildRawSnapshotUrl(coords)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 hover:text-blue-500 transition-colors"
            >
              JSON 原文
              <ExternalLink className="h-3 w-3" />
            </a>
            <a
              href={buildRepoUrl(coords)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 hover:text-blue-500 transition-colors"
            >
              <Github className="h-3.5 w-3.5" />
              GitHub 仓库
            </a>
          </div>
        </footer>
      </div>
    </div>
  );
}

export default DashboardApp;
