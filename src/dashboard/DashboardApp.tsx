import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  Github,
  Loader2,
  Moon,
  Radar,
  RefreshCw,
  Sun,
} from 'lucide-react';
import {
  compactItemNameKey,
  normalizeCategoryKey,
} from '@/components/stall-monitor/previewData';
import type { SquadSlotNumber } from '@shared/types';
import {
  buildRawSnapshotUrl,
  buildRepoUrl,
  fetchLiveSnapshot,
  resolveSnapshotCoords,
} from './snapshotClient';
import { createDemoSnapshot } from './demoSnapshot';
import {
  formatRelativeTime,
  type HolderSummary,
  type SelectedItemDetail,
} from './formatters';
import { WalletHeroCard } from './WalletHeroCard';
import { SellableMatchesCard } from './SellableMatchesCard';
import { VacanciesList } from './VacanciesList';
import { WalletPassDeck } from './WalletPassDeck';
import { MarketExplorer } from './MarketExplorer';
import { ItemDetailSheet } from './ItemDetailSheet';
import type {
  PublicInventoryAccount,
  PublicScanItem,
  PublicSellableMatch,
  PublicSnapshot,
  SnapshotFetchChannel,
} from './types';

type DashboardTab = 'vacancies' | 'inventory' | 'market';

const THEME_KEY = 'mhxy_pages_theme';
const AUTO_REFRESH_MS = 60_000;

function readInitialTheme(): 'dark' | 'light' {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved === 'dark' || saved === 'light') return saved;
  } catch {
    // ignore storage errors
  }
  if (
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-color-scheme: light)').matches
  ) {
    return 'light';
  }
  return 'dark';
}

function readInitialDemoFlag(): boolean {
  if (typeof window === 'undefined') return false;
  const val = new URLSearchParams(window.location.search).get('demo');
  return val === '1' || val === 'true';
}

export function DashboardApp() {
  const coords = useMemo(() => resolveSnapshotCoords(), []);
  const [demoMode, setDemoMode] = useState<boolean>(() => readInitialDemoFlag());
  const [theme, setTheme] = useState<'dark' | 'light'>(() => readInitialTheme());
  const [snapshot, setSnapshot] = useState<PublicSnapshot | null>(() =>
    readInitialDemoFlag() ? createDemoSnapshot() : null,
  );
  const [channel, setChannel] = useState<SnapshotFetchChannel | null>(null);
  const [loading, setLoading] = useState(() => !readInitialDemoFlag());
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Navigation & interactive state
  const [activeTab, setActiveTab] = useState<DashboardTab>('vacancies');
  const [vacOnlySellable, setVacOnlySellable] = useState(false);
  const [selectedSlot, setSelectedSlot] = useState<'all' | SquadSlotNumber>('all');
  const [selectedItem, setSelectedItem] = useState<SelectedItemDetail | null>(null);

  const tabsAnchorRef = useRef<HTMLDivElement | null>(null);
  const hasLoadedRef = useRef<boolean>(readInitialDemoFlag());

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
      // ignore storage errors
    }
  }, [theme]);

  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 15_000);
    return () => window.clearInterval(t);
  }, []);

  const loadSnapshot = useCallback(
    async (opts?: { manual?: boolean }) => {
      if (demoMode) {
        setSnapshot(createDemoSnapshot());
        setChannel(null);
        setError(null);
        setLoading(false);
        setRefreshing(false);
        setNowMs(Date.now());
        return;
      }

      if (opts?.manual) {
        setRefreshing(true);
      } else if (!hasLoadedRef.current) {
        setLoading(true);
      }
      try {
        const res = await fetchLiveSnapshot(coords, {
          bypassEtag: Boolean(opts?.manual),
        });
        hasLoadedRef.current = true;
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
    [coords, demoMode],
  );

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  useEffect(() => {
    if (!autoRefresh || demoMode) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadSnapshot();
      }
    }, AUTO_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [autoRefresh, demoMode, loadSnapshot]);

  // O(1) lookup maps cross-referencing market, vacancies & 5-account inventory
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

  const scrollToTabs = useCallback(() => {
    tabsAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);

  const handleJumpSlot = useCallback(
    (slot: SquadSlotNumber) => {
      setSelectedSlot(slot);
      setActiveTab('inventory');
      scrollToTabs();
    },
    [scrollToTabs],
  );

  const handleJumpVacancies = useCallback(
    (onlySellable: boolean) => {
      setVacOnlySellable(onlySellable);
      setActiveTab('vacancies');
      scrollToTabs();
    },
    [scrollToTabs],
  );

  const handleJumpInventory = useCallback(() => {
    setActiveTab('inventory');
    scrollToTabs();
  }, [scrollToTabs]);

  const handleJumpMarket = useCallback(() => {
    setActiveTab('market');
    scrollToTabs();
  }, [scrollToTabs]);

  const exitDemoMode = useCallback(() => {
    hasLoadedRef.current = false;
    setDemoMode(false);
    setSnapshot(null);
    setLoading(true);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('demo');
      window.history.replaceState({}, '', url.toString());
    }
  }, []);

  const tabs: Array<{
    id: DashboardTab;
    label: string;
    mobileLabel: string;
    count: number;
  }> = [
    {
      id: 'vacancies',
      label: '摆摊空位',
      mobileLabel: '摆摊空位',
      count: vacancies.length,
    },
    {
      id: 'inventory',
      label: '五开卡包（库存）',
      mobileLabel: '五开卡包',
      count: snapshot?.inventory.total_items ?? 0,
    },
    {
      id: 'market',
      label: '全部行情',
      mobileLabel: '全部行情',
      count: allResults.length,
    },
  ];

  const activeTabIndex = Math.max(
    0,
    tabs.findIndex((t) => t.id === activeTab),
  );

  const scanStatus = snapshot?.scan.status;
  const isLiveOk = scanStatus === 'ok';

  return (
    <div className="min-h-screen bg-[var(--apple-canvas)] text-[var(--apple-label)]">
      {/* Translucent Frosted Sticky Navigation Bar */}
      <header className="apple-nav sticky top-0 z-30">
        <div className="max-w-[1040px] mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-2">
          {/* Left: Compact Brand Mark + Live Status Pill */}
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-8 w-8 rounded-[10px] bg-gradient-to-b from-[#2C2C2E] to-[#0A0A0C] dark:from-[#3A3A3C] dark:to-[#1C1C1E] text-white flex items-center justify-center shadow-sm ring-1 ring-inset ring-white/15 shrink-0">
              <Radar className="h-4 w-4 text-[#30D158]" />
            </div>

            <div className="flex items-center gap-2 min-w-0">
              <h1 className="apple-title text-[15.5px] sm:text-[16.5px] font-bold tracking-tight whitespace-nowrap shrink-0">
                梦幻摆摊
                <span className="hidden sm:inline font-medium text-[var(--apple-label-secondary)]">
                  {' '}
                  · 实时行情
                </span>
              </h1>

              {snapshot && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-black/[0.05] dark:bg-white/[0.08] px-2 sm:px-2.5 py-1 text-[11px] font-medium text-[var(--apple-label-secondary)] whitespace-nowrap min-w-0">
                  <span className="relative flex h-2 w-2 shrink-0">
                    {isLiveOk && (
                      <span className="apple-live-ring absolute inline-flex h-full w-full rounded-full bg-[#34C759] dark:bg-[#30D158]" />
                    )}
                    <span
                      className={`relative inline-flex h-2 w-2 rounded-full ${
                        isLiveOk
                          ? 'bg-[#34C759] dark:bg-[#30D158]'
                          : scanStatus === 'never_run'
                            ? 'bg-[#8E8E93]'
                            : 'bg-[#FF9500] dark:bg-[#FF9F0A]'
                      }`}
                    />
                  </span>
                  <span className="apple-tabular truncate">
                    {demoMode
                      ? '演示模式'
                      : formatRelativeTime(
                          snapshot.synced_at ?? snapshot.scan.finished_at,
                          nowMs,
                        )}
                  </span>
                </span>
              )}
            </div>
          </div>

          {/* Right: Auto-Refresh Pill, Refresh Button, Theme Toggle */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {demoMode && (
              <button
                type="button"
                onClick={exitDemoMode}
                className="rounded-full bg-[#FF9500]/15 dark:bg-[#FF9F0A]/20 px-2.5 py-1.5 text-[11.5px] font-semibold text-[#C26A00] dark:text-[#FFB340] transition-opacity hover:opacity-85 whitespace-nowrap"
              >
                切回实时
              </button>
            )}

            <button
              type="button"
              onClick={() => setAutoRefresh((prev) => !prev)}
              aria-pressed={autoRefresh}
              title={autoRefresh ? '每 60 秒自动刷新已开启' : '自动刷新已暂停'}
              className={`hidden sm:inline-flex items-center gap-1.5 h-8 rounded-full px-3 text-[12px] font-medium transition-all ${
                autoRefresh && !demoMode
                  ? 'bg-[#34C759]/[0.12] dark:bg-[#30D158]/[0.16] text-[#1D8A3E] dark:text-[#30D158]'
                  : 'bg-black/[0.05] dark:bg-white/[0.08] text-[var(--apple-label-secondary)]'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  autoRefresh && !demoMode
                    ? 'bg-[#34C759] dark:bg-[#30D158]'
                    : 'bg-black/25 dark:bg-white/30'
                }`}
              />
              <span className="apple-tabular">60s</span>
              <span>自动</span>
            </button>

            <button
              type="button"
              disabled={refreshing || loading}
              onClick={() => void loadSnapshot({ manual: true })}
              aria-label="立即刷新数据"
              className="inline-flex items-center justify-center gap-1.5 h-8 w-8 sm:w-auto sm:px-3 rounded-full bg-[#007AFF] dark:bg-[#0A84FF] text-[12px] font-semibold text-white transition-opacity hover:opacity-90 active:opacity-80 disabled:opacity-50"
            >
              {refreshing || loading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              <span className="hidden sm:inline">刷新</span>
            </button>

            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              aria-label={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
              title={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
              className="h-8 w-8 rounded-full bg-black/[0.055] dark:bg-white/[0.1] flex items-center justify-center text-[var(--apple-label)] transition-colors hover:bg-black/[0.09] dark:hover:bg-white/[0.16]"
            >
              {theme === 'dark' ? (
                <Sun className="h-4 w-4 text-[#FF9F0A]" />
              ) : (
                <Moon className="h-4 w-4 text-[#1C1C1E]" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="max-w-[1040px] mx-auto px-4 sm:px-6 pt-5 pb-14 space-y-6">
        {/* Initial Loading Skeleton */}
        {loading && !snapshot && (
          <div className="space-y-4">
            <div className="apple-wallet-hero h-[190px] p-6 flex flex-col justify-center items-center gap-3">
              <Loader2 className="h-6 w-6 animate-spin text-[#30D158]" />
              <span className="text-[13px] font-medium text-white/75">
                正在同步本服摆摊与五开卡包快照…
              </span>
            </div>
            <div className="grid grid-cols-3 gap-3">
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="apple-card h-[96px] animate-pulse opacity-60"
                />
              ))}
            </div>
          </div>
        )}

        {/* Error Alert */}
        {error && (
          <div className="apple-card border border-[#FF3B30]/35 dark:border-[#FF453A]/35 bg-[#FF3B30]/[0.06] dark:bg-[#FF453A]/[0.12] px-4 py-3.5 flex items-start gap-3">
            <AlertTriangle className="h-5 w-5 shrink-0 text-[#FF3B30] dark:text-[#FF453A] mt-0.5" />
            <div className="min-w-0 space-y-0.5 text-[13px]">
              <div className="font-semibold text-[#C81E1E] dark:text-[#FF6961]">
                拉取实时快照失败
              </div>
              <div className="break-all text-[var(--apple-label-secondary)]">
                {error}
              </div>
            </div>
          </div>
        )}

        {snapshot && (
          <>
            {/* 1. Signature Apple Wallet Hero Pass + 3-Metric Bento */}
            <WalletHeroCard
              snapshot={snapshot}
              nowMs={nowMs}
              totalSellableUnits={totalSellableUnits}
              activeAccountCount={activeAccountCount}
              onJumpVacancies={handleJumpVacancies}
              onJumpInventory={handleJumpInventory}
              onJumpMarket={handleJumpMarket}
            />

            {/* 2. Actionable "可立即上架出货" Apple Pay Highlight Card */}
            <SellableMatchesCard
              matches={sellableMatches}
              totalSellableUnits={totalSellableUnits}
              vacantCount={snapshot.scan.vacant_count}
              totalInventoryItems={snapshot.inventory.total_items}
              marketLookup={marketLookup}
              onSelectItem={setSelectedItem}
              onJumpSlot={handleJumpSlot}
              onJumpVacancies={() => handleJumpVacancies(false)}
              onJumpInventory={handleJumpInventory}
            />

            {/* 3. Authentic iOS Segmented Control Navigation */}
            <div ref={tabsAnchorRef} className="scroll-mt-20 space-y-4">
              <nav aria-label="视图切换" className="apple-segmented">
                <div className="relative grid grid-cols-3">
                  {/* Sliding Elevated Thumb */}
                  <div
                    aria-hidden="true"
                    className="apple-segmented-thumb pointer-events-none absolute inset-y-0 left-0 w-1/3 transition-transform duration-200 ease-out"
                    style={{
                      transform: `translateX(${activeTabIndex * 100}%)`,
                    }}
                  />

                  {tabs.map((tab) => {
                    const active = activeTab === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setActiveTab(tab.id)}
                        className={`relative z-10 h-10 px-2 flex items-center justify-center gap-1.5 text-[13px] sm:text-[13.5px] font-semibold transition-colors ${
                          active
                            ? 'text-[var(--apple-label)]'
                            : 'text-[var(--apple-label-secondary)] hover:text-[var(--apple-label)]'
                        }`}
                      >
                        <span className="sm:hidden truncate">{tab.mobileLabel}</span>
                        <span className="hidden sm:inline truncate">{tab.label}</span>
                        <span
                          className={`apple-tabular rounded-full px-1.5 py-[1px] text-[11px] font-semibold transition-colors ${
                            active
                              ? 'bg-black/[0.07] dark:bg-white/[0.12] text-[var(--apple-label)]'
                              : 'bg-black/[0.04] dark:bg-white/[0.06] text-[var(--apple-label-tertiary)]'
                          }`}
                        >
                          {tab.count}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </nav>

              {/* Active View */}
              {activeTab === 'vacancies' && (
                <VacanciesList
                  vacancies={vacancies}
                  sellableLookup={sellableLookup}
                  holdersByItem={holdersByItem}
                  onlySellable={vacOnlySellable}
                  onChangeOnlySellable={setVacOnlySellable}
                  onSelectItem={setSelectedItem}
                />
              )}

              {activeTab === 'inventory' && (
                <WalletPassDeck
                  inventory={snapshot.inventory}
                  accountsList={accountsList}
                  activeAccountCount={activeAccountCount}
                  selectedSlot={selectedSlot}
                  onSelectSlot={setSelectedSlot}
                  marketLookup={marketLookup}
                  onSelectItem={setSelectedItem}
                />
              )}

              {activeTab === 'market' && (
                <MarketExplorer
                  allResults={allResults}
                  skippedItems={snapshot.scan.skipped_items}
                  holdersByItem={holdersByItem}
                  onSelectItem={setSelectedItem}
                />
              )}
            </div>
          </>
        )}

        {/* Minimalist Apple Footer */}
        <footer className="pt-4 border-t border-[var(--apple-separator)] flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--apple-label-tertiary)]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="apple-tabular">
              {coords.owner}/{coords.repo}@{coords.branch}
            </span>
            {channel && (
              <span className="rounded-full bg-black/[0.05] dark:bg-white/[0.07] px-2 py-0.5 text-[10.5px] font-medium text-[var(--apple-label-secondary)]">
                {channel === 'github_api' ? 'GitHub API 实时通道' : 'Raw CDN 备用通道'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-4">
            <a
              href={buildRawSnapshotUrl(coords)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-[var(--apple-label-secondary)] hover:text-[#007AFF] dark:hover:text-[#0A84FF] transition-colors"
            >
              JSON 原文
              <ExternalLink className="h-3 w-3" />
            </a>
            <a
              href={buildRepoUrl(coords)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-[var(--apple-label-secondary)] hover:text-[#007AFF] dark:hover:text-[#0A84FF] transition-colors"
            >
              <Github className="h-3.5 w-3.5" />
              GitHub 仓库
            </a>
          </div>
        </footer>
      </main>

      {/* Apple Pay-Style Interactive Item Detail Sheet */}
      <ItemDetailSheet
        detail={selectedItem}
        onClose={() => setSelectedItem(null)}
        onJumpSlot={handleJumpSlot}
      />
    </div>
  );
}

export default DashboardApp;
