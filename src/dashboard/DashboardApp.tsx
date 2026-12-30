import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Github,
  Loader2,
  Lock,
  Moon,
  Radar,
  RefreshCw,
  Sun,
  Unlock,
  Upload,
} from 'lucide-react';
import {
  compactItemNameKey,
  normalizeCategoryKey,
} from '@/components/stall-monitor/previewData';
import type {
  InventoryApplyMode,
  InventoryItemPatch,
  SquadSlotNumber,
  StallCategoryName,
} from '@shared/types';
import {
  BridgeUnauthorizedError,
  applyUpdatedInventoryToSnapshot,
  fetchCloudTemplates,
  mutateCloudInventory,
  readStoredBridgeUrl,
  readStoredPasscode,
  saveStoredBridgeUrl,
  saveStoredPasscode,
  verifyBridgePasscode,
  type CloudInventoryMutation,
} from './bridgeClient';
import { BridgeSettingsSheet } from './BridgeSettingsSheet';
import { CbgGoldTab } from './CbgGoldTab';
import { createDemoCbgGoldSnapshot, createDemoSnapshot } from './demoSnapshot';
import {
  formatRelativeTime,
  type HolderSummary,
  type SelectedItemDetail,
} from './formatters';
import { ItemDetailSheet } from './ItemDetailSheet';
import { MarketExplorer } from './MarketExplorer';
import type { CloudCustomTemplateRef } from './parser/templateMatcher';
import { SellableMatchesCard } from './SellableMatchesCard';
import {
  buildRawSnapshotUrl,
  buildRepoUrl,
  fetchCbgGoldSnapshot,
  fetchLiveSnapshot,
  resolveCbgGoldCoords,
  resolveSnapshotCoords,
} from './snapshotClient';
import type {
  CbgGoldSnapshot,
  PublicInventoryAccount,
  PublicScanItem,
  PublicSellableMatch,
  PublicSnapshot,
  SnapshotFetchChannel,
} from './types';
import { VacanciesList } from './VacanciesList';
import { WalletHeroCard } from './WalletHeroCard';
import { WalletPassDeck } from './WalletPassDeck';
import { WebUploadSheet } from './WebUploadSheet';

type DashboardTab = 'vacancies' | 'inventory' | 'market' | 'cbg-gold';

interface ToastBanner {
  id: number;
  tone: 'success' | 'info' | 'error';
  title: string;
  detail?: string;
}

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

function readTabFromHash(): DashboardTab | null {
  if (typeof window === 'undefined') return null;
  const raw = window.location.hash.replace(/^#\/?/, '').trim().toLowerCase();
  if (raw === 'cbg-gold') return 'cbg-gold';
  if (raw === 'vacancies') return 'vacancies';
  if (raw === 'inventory') return 'inventory';
  if (raw === 'market') return 'market';
  return null;
}

export function DashboardApp() {
  const coords = useMemo(() => resolveSnapshotCoords(), []);
  const cbgGoldCoords = useMemo(() => resolveCbgGoldCoords(coords), [coords]);
  const [demoMode, setDemoMode] = useState<boolean>(() => readInitialDemoFlag());
  const [theme, setTheme] = useState<'dark' | 'light'>(() => readInitialTheme());
  const [snapshot, setSnapshot] = useState<PublicSnapshot | null>(() =>
    readInitialDemoFlag() ? createDemoSnapshot() : null,
  );
  const [channel, setChannel] = useState<SnapshotFetchChannel | null>(null);
  const [loading, setLoading] = useState(() => !readInitialDemoFlag());
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // CBG Gold Account Monitor snapshot state
  const [cbgGoldSnapshot, setCbgGoldSnapshot] = useState<CbgGoldSnapshot | null>(() =>
    readInitialDemoFlag() ? createDemoCbgGoldSnapshot() : null,
  );
  const [cbgGoldInitialized, setCbgGoldInitialized] = useState<boolean>(() =>
    readInitialDemoFlag(),
  );
  const [cbgGoldChannel, setCbgGoldChannel] = useState<SnapshotFetchChannel | null>(null);
  const [cbgGoldLoading, setCbgGoldLoading] = useState(() => !readInitialDemoFlag());
  const [cbgGoldRefreshing, setCbgGoldRefreshing] = useState(false);
  const [cbgGoldError, setCbgGoldError] = useState<string | null>(null);

  const [autoRefresh, setAutoRefresh] = useState(true);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Cloudflare Worker Bridge & passcode unlock state
  const [bridgeUrl, setBridgeUrl] = useState<string>(() => readStoredBridgeUrl());
  const [passcode, setPasscode] = useState<string>(() => readStoredPasscode());
  const [unlocked, setUnlocked] = useState<boolean>(false);
  const [vlmConfigured, setVlmConfigured] = useState<boolean>(false);
  const [cloudTemplates, setCloudTemplates] = useState<CloudCustomTemplateRef[]>([]);

  // Sheets & modals
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsReason, setSettingsReason] = useState<string | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadInitialSlot, setUploadInitialSlot] = useState<SquadSlotNumber>(1);
  const [uploadInitialFiles, setUploadInitialFiles] = useState<File[] | undefined>(undefined);
  const [busyActionKey, setBusyActionKey] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastBanner | null>(null);

  // Navigation & interactive state (respect #cbg-gold / hash deep-link)
  const [activeTab, setActiveTab] = useState<DashboardTab>(
    () => readTabFromHash() ?? 'vacancies',
  );
  const [vacOnlySellable, setVacOnlySellable] = useState(false);
  const [selectedSlot, setSelectedSlot] = useState<'all' | SquadSlotNumber>('all');
  const [selectedItem, setSelectedItem] = useState<SelectedItemDetail | null>(null);

  const tabsAnchorRef = useRef<HTMLDivElement | null>(null);
  const hasLoadedRef = useRef<boolean>(readInitialDemoFlag());
  const hasLoadedCbgGoldRef = useRef<boolean>(readInitialDemoFlag());
  const didInitialHashScrollRef = useRef<boolean>(false);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback(
    (tone: ToastBanner['tone'], title: string, detail?: string) => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      setToast({ id: Date.now(), tone, title, detail });
      toastTimerRef.current = window.setTimeout(() => {
        setToast(null);
        toastTimerRef.current = null;
      }, 3600);
    },
    [],
  );

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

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

  // Silently re-verify saved passcode & preload cloud custom templates when bridgeUrl is present
  useEffect(() => {
    if (!bridgeUrl || demoMode) return;
    let cancelled = false;

    void fetchCloudTemplates(bridgeUrl)
      .then((list) => {
        if (!cancelled) setCloudTemplates(list);
      })
      .catch(() => {
        // non-fatal
      });

    if (passcode) {
      void verifyBridgePasscode(bridgeUrl, passcode)
        .then((res) => {
          if (!cancelled) {
            setUnlocked(true);
            setVlmConfigured(res.vlmConfigured);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setUnlocked(false);
          }
        });
    }

    return () => {
      cancelled = true;
    };
  }, [bridgeUrl, passcode, demoMode]);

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
          bridgeUrl,
        });
        hasLoadedRef.current = true;
        setSnapshot(res.snapshot);
        setChannel(res.channel);
        if (typeof res.vlmConfigured === 'boolean') {
          setVlmConfigured(res.vlmConfigured);
        }
        setError(null);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
        setRefreshing(false);
        setNowMs(Date.now());
      }
    },
    [bridgeUrl, coords, demoMode],
  );

  const loadCbgGoldSnapshot = useCallback(
    async (opts?: { manual?: boolean }) => {
      if (demoMode) {
        setCbgGoldSnapshot(createDemoCbgGoldSnapshot());
        setCbgGoldInitialized(true);
        setCbgGoldChannel(null);
        setCbgGoldError(null);
        setCbgGoldLoading(false);
        setCbgGoldRefreshing(false);
        setNowMs(Date.now());
        return;
      }

      if (opts?.manual) {
        setCbgGoldRefreshing(true);
      } else if (!hasLoadedCbgGoldRef.current) {
        setCbgGoldLoading(true);
      }

      try {
        const res = await fetchCbgGoldSnapshot({
          coords: cbgGoldCoords,
          bypassEtag: Boolean(opts?.manual),
          bridgeUrl,
        });
        hasLoadedCbgGoldRef.current = true;
        setCbgGoldInitialized(res.initialized);
        setCbgGoldSnapshot(res.snapshot);
        setCbgGoldChannel(res.channel);
        setCbgGoldError(null);
      } catch (err) {
        setCbgGoldError(err instanceof Error ? err.message : String(err));
      } finally {
        setCbgGoldLoading(false);
        setCbgGoldRefreshing(false);
        setNowMs(Date.now());
      }
    },
    [bridgeUrl, cbgGoldCoords, demoMode],
  );

  const handleRefreshAll = useCallback(async () => {
    await Promise.all([
      loadSnapshot({ manual: true }),
      loadCbgGoldSnapshot({ manual: true }),
    ]);
  }, [loadSnapshot, loadCbgGoldSnapshot]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  useEffect(() => {
    void loadCbgGoldSnapshot();
  }, [loadCbgGoldSnapshot]);

  useEffect(() => {
    if (!autoRefresh || demoMode) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void loadSnapshot();
        void loadCbgGoldSnapshot();
      }
    }, AUTO_REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [autoRefresh, demoMode, loadSnapshot, loadCbgGoldSnapshot]);

  // Listen for URL hash changes (e.g. Bark notification link #cbg-gold)
  useEffect(() => {
    const onHashChange = () => {
      const target = readTabFromHash();
      if (target) {
        setActiveTab(target);
        if (target === 'cbg-gold') {
          window.setTimeout(() => {
            tabsAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 40);
        }
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  // One-time deep-link scroll when landing directly on #cbg-gold
  useEffect(() => {
    if (didInitialHashScrollRef.current) return;
    if (readTabFromHash() !== 'cbg-gold') return;
    if (!snapshot && loading) return;
    didInitialHashScrollRef.current = true;
    window.setTimeout(() => {
      tabsAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 80);
  }, [snapshot, loading]);

  // Global Windows Ctrl+V image paste -> opens upload sheet directly and starts parsing!
  useEffect(() => {
    if (uploadOpen) return;
    const onPaste = (e: ClipboardEvent) => {
      const cb = e.clipboardData;
      if (!cb) return;
      const files: File[] = [];
      for (const item of Array.from(cb.items ?? [])) {
        if (item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length === 0) return;
      e.preventDefault();
      setUploadInitialSlot(selectedSlot === 'all' ? 1 : selectedSlot);
      setUploadInitialFiles(files);
      setUploadOpen(true);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [selectedSlot, uploadOpen]);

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

  // Keep open ItemDetailSheet synced with live holder counts after -1 deducts
  const liveSelectedItem = useMemo<SelectedItemDetail | null>(() => {
    if (!selectedItem) return null;
    const key = `${selectedItem.category}::${compactItemNameKey(selectedItem.itemName)}`;
    return {
      ...selectedItem,
      market: marketLookup.get(key) ?? selectedItem.market,
      holders: holdersByItem.get(key) ?? [],
    };
  }, [holdersByItem, marketLookup, selectedItem]);

  const requestUnlock = useCallback((reason: string) => {
    setSettingsReason(reason);
    setSettingsOpen(true);
  }, []);

  const handleUnauthorized = useCallback(() => {
    setUnlocked(false);
    setPasscode('');
    saveStoredPasscode('');
  }, []);

  // Unified cloud mutation executor (handles auth gate, demo mode, live snapshot recompute, and errors)
  const executeInventoryMutation = useCallback(
    async (
      mutation: CloudInventoryMutation,
      busyKey: string,
      successTitle: string,
      successDetail?: string,
    ): Promise<boolean> => {
      if (demoMode) {
        showToast('info', '演示模式不会写入云端', '点击右上角「切回实时」后再编辑库存');
        return false;
      }
      if (!unlocked || !bridgeUrl || !passcode) {
        requestUnlock('修改云端五开库存需先输入一次编辑口令解锁');
        return false;
      }

      setBusyActionKey(busyKey);
      try {
        const res = await mutateCloudInventory(bridgeUrl, passcode, mutation);
        setSnapshot((prev) =>
          prev ? applyUpdatedInventoryToSnapshot(prev, res.inventory) : prev,
        );
        showToast('success', successTitle, successDetail);
        return true;
      } catch (err) {
        if (err instanceof BridgeUnauthorizedError) {
          handleUnauthorized();
          requestUnlock('编辑口令已失效，请重新输入');
        } else {
          showToast(
            'error',
            '云端库存保存失败',
            err instanceof Error ? err.message : String(err),
          );
        }
        return false;
      } finally {
        setBusyActionKey(null);
      }
    },
    [
      bridgeUrl,
      demoMode,
      handleUnauthorized,
      passcode,
      requestUnlock,
      showToast,
      unlocked,
    ],
  );

  const handleQuickDeduct = useCallback(
    (slot: SquadSlotNumber, category: StallCategoryName, itemName: string) => {
      const key = `${slot}|${category}|${itemName}`;
      void executeInventoryMutation(
        { op: 'adjust', slot, category, itemName, delta: -1 },
        key,
        `已扣减：${itemName} -1`,
        '云端库存已更新，Mac 下轮扫描将自动同步',
      );
    },
    [executeInventoryMutation],
  );

  const handleAdjustItem = useCallback(
    async (
      slot: SquadSlotNumber,
      category: StallCategoryName,
      itemName: string,
      delta: number,
    ) => {
      const key = `${slot}|${category}|${itemName}`;
      await executeInventoryMutation(
        { op: 'adjust', slot, category, itemName, delta },
        key,
        `库存已更新：${itemName} ${delta > 0 ? `+${delta}` : delta}`,
      );
    },
    [executeInventoryMutation],
  );

  const handleDeleteItem = useCallback(
    async (
      slot: SquadSlotNumber,
      category: StallCategoryName,
      itemName: string,
    ) => {
      const key = `${slot}|${category}|${itemName}`;
      await executeInventoryMutation(
        { op: 'adjust', slot, category, itemName, quantity: 0 },
        key,
        `已移除库存：${itemName}`,
      );
    },
    [executeInventoryMutation],
  );

  const handleManualAddItem = useCallback(
    async (
      slot: SquadSlotNumber,
      category: StallCategoryName,
      itemName: string,
      quantity: number,
    ) => {
      const key = `add|${slot}|${category}|${itemName}`;
      await executeInventoryMutation(
        {
          op: 'apply',
          slot,
          mode: 'merge',
          items: [{ category, itemName, quantity }],
        },
        key,
        `已录入：${itemName} ×${quantity}`,
      );
    },
    [executeInventoryMutation],
  );

  const handleClearSlot = useCallback(
    async (slot: SquadSlotNumber, category?: StallCategoryName) => {
      const key = `clear|${slot}|${category ?? 'all'}`;
      await executeInventoryMutation(
        { op: 'clear', slot, category },
        key,
        category ? `已清空 ${slot} 号「${category}」库存` : `已清空 ${slot} 号全部库存`,
      );
    },
    [executeInventoryMutation],
  );

  const handleCommitBatchUpload = useCallback(
    async (
      slot: SquadSlotNumber,
      mode: InventoryApplyMode,
      category: StallCategoryName | undefined,
      items: InventoryItemPatch[],
    ) => {
      const total = items.reduce((s, it) => s + it.quantity, 0);
      const ok = await executeInventoryMutation(
        { op: 'apply', slot, mode, category, items },
        `commit|${slot}`,
        `已同步 ${total} 件库存至 ${slot} 号`,
        'Mac 下轮摆摊巡检前会自动拉取该最新库存',
      );
      if (!ok) {
        throw new Error('写入未完成');
      }
    },
    [executeInventoryMutation],
  );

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

  const selectTab = useCallback((nextTab: DashboardTab) => {
    setActiveTab(nextTab);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (nextTab === 'cbg-gold') {
        url.hash = '#cbg-gold';
      } else if (url.hash.toLowerCase() === '#cbg-gold') {
        url.hash = '';
      }
      window.history.replaceState({}, '', url.toString());
    }
  }, []);

  const handleJumpSlot = useCallback(
    (slot: SquadSlotNumber) => {
      setSelectedSlot(slot);
      selectTab('inventory');
      scrollToTabs();
    },
    [scrollToTabs, selectTab],
  );

  const handleJumpVacancies = useCallback(
    (onlySellable: boolean) => {
      setVacOnlySellable(onlySellable);
      selectTab('vacancies');
      scrollToTabs();
    },
    [scrollToTabs, selectTab],
  );

  const handleJumpInventory = useCallback(() => {
    selectTab('inventory');
    scrollToTabs();
  }, [scrollToTabs, selectTab]);

  const handleJumpMarket = useCallback(() => {
    selectTab('market');
    scrollToTabs();
  }, [scrollToTabs, selectTab]);

  const handleOpenUpload = useCallback(
    (slot?: SquadSlotNumber) => {
      setUploadInitialSlot(slot ?? (selectedSlot === 'all' ? 1 : selectedSlot));
      setUploadInitialFiles(undefined);
      setUploadOpen(true);
    },
    [selectedSlot],
  );

  const exitDemoMode = useCallback(() => {
    hasLoadedRef.current = false;
    hasLoadedCbgGoldRef.current = false;
    setDemoMode(false);
    setSnapshot(null);
    setCbgGoldSnapshot(null);
    setCbgGoldInitialized(false);
    setLoading(true);
    setCbgGoldLoading(true);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.delete('demo');
      window.history.replaceState({}, '', url.toString());
    }
  }, []);

  const cbgGoldQualifiedCount = cbgGoldSnapshot?.scan.qualified_count ?? 0;

  const tabs: Array<{
    id: DashboardTab;
    label: string;
    mobileLabel: string;
    count: number | null;
    highlightCount?: boolean;
  }> = [
    {
      id: 'vacancies',
      label: '摆摊空位',
      mobileLabel: '空位',
      count: vacancies.length,
    },
    {
      id: 'inventory',
      label: '五开卡包（库存）',
      mobileLabel: '卡包',
      count: snapshot?.inventory.total_items ?? 0,
    },
    {
      id: 'market',
      label: '已扫品类',
      mobileLabel: '行情',
      count: allResults.length,
    },
    {
      id: 'cbg-gold',
      label: '金币号',
      mobileLabel: '金币号',
      count: cbgGoldQualifiedCount > 0 ? cbgGoldQualifiedCount : null,
      highlightCount: cbgGoldQualifiedCount > 0,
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

          {/* Right: Upload CTA, Lock/Unlock Pill, Auto-Refresh, Refresh, Theme */}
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
              onClick={() => handleOpenUpload()}
              aria-label="上传仓库截图"
              title="上传仓库截图（支持 Windows Ctrl+V / iPhone 相册多选）"
              className="inline-flex items-center justify-center gap-1.5 h-8 px-2.5 sm:px-3 rounded-full bg-[#34C759]/[0.14] dark:bg-[#30D158]/[0.18] text-[12px] font-semibold text-[#1D8A3E] dark:text-[#30D158] transition-opacity hover:opacity-85"
            >
              <Upload className="h-3.5 w-3.5" />
              <span className="hidden xs:inline sm:inline">传图</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setSettingsReason(null);
                setSettingsOpen(true);
              }}
              aria-label={unlocked ? '已解锁编辑权限' : '解锁编辑权限'}
              title={unlocked ? '已解锁云端编辑（点击管理或锁定）' : '点击输入编辑口令'}
              className={`inline-flex items-center justify-center gap-1 h-8 px-2.5 rounded-full text-[11.5px] font-semibold transition-all ${
                unlocked
                  ? 'bg-[#007AFF]/[0.12] dark:bg-[#0A84FF]/[0.18] text-[#0066D6] dark:text-[#409CFF]'
                  : 'bg-black/[0.055] dark:bg-white/[0.1] text-[var(--apple-label-secondary)] hover:text-[var(--apple-label)]'
              }`}
            >
              {unlocked ? (
                <Unlock className="h-3.5 w-3.5" />
              ) : (
                <Lock className="h-3.5 w-3.5" />
              )}
              <span className="hidden md:inline">{unlocked ? '已解锁' : '解锁'}</span>
            </button>

            <button
              type="button"
              onClick={() => setAutoRefresh((prev) => !prev)}
              aria-pressed={autoRefresh}
              title={autoRefresh ? '每 60 秒自动刷新已开启' : '自动刷新已暂停'}
              className={`hidden lg:inline-flex items-center gap-1.5 h-8 rounded-full px-3 text-[12px] font-medium transition-all ${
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
            </button>

            <button
              type="button"
              disabled={refreshing || cbgGoldRefreshing || (loading && cbgGoldLoading)}
              onClick={() => void handleRefreshAll()}
              aria-label="立即刷新数据"
              className="inline-flex items-center justify-center gap-1.5 h-8 w-8 sm:w-auto sm:px-3 rounded-full bg-[#007AFF] dark:bg-[#0A84FF] text-[12px] font-semibold text-white transition-opacity hover:opacity-90 active:opacity-80 disabled:opacity-50"
            >
              {refreshing || cbgGoldRefreshing || loading ? (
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

      {/* Floating Apple Toast Notification */}
      {toast && (
        <div className="fixed top-16 left-1/2 -translate-x-1/2 z-50 px-4 w-full max-w-[420px] pointer-events-none">
          <div
            className={`apple-sheet-panel pointer-events-auto rounded-[18px] px-4 py-3 shadow-xl border backdrop-blur-xl flex items-start gap-2.5 text-[13px] ${
              toast.tone === 'success'
                ? 'bg-[#1c1c1e]/95 text-white border-[#30D158]/40'
                : toast.tone === 'error'
                  ? 'bg-[#2c1215]/95 text-white border-[#FF453A]/50'
                  : 'bg-[#1c1c1e]/95 text-white border-white/15'
            }`}
          >
            {toast.tone === 'success' ? (
              <CheckCircle2 className="h-4 w-4 text-[#30D158] shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle
                className={`h-4 w-4 shrink-0 mt-0.5 ${
                  toast.tone === 'error' ? 'text-[#FF453A]' : 'text-[#0A84FF]'
                }`}
              />
            )}
            <div className="min-w-0">
              <div className="font-semibold">{toast.title}</div>
              {toast.detail && (
                <div className="text-[11.5px] text-white/70 mt-0.5 break-words">
                  {toast.detail}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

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
              unlocked={unlocked}
              busyActionKey={busyActionKey}
              onQuickDeduct={handleQuickDeduct}
              onSelectItem={setSelectedItem}
              onJumpSlot={handleJumpSlot}
              onJumpVacancies={() => handleJumpVacancies(false)}
              onJumpInventory={handleJumpInventory}
            />
          </>
        )}

        {/* 3. Authentic iOS Segmented Control Navigation (always accessible for #cbg-gold too) */}
        {(snapshot || activeTab === 'cbg-gold') && (
          <div ref={tabsAnchorRef} className="scroll-mt-20 space-y-4">
            <nav aria-label="视图切换" className="apple-segmented">
              <div className="relative grid grid-cols-4">
                {/* Sliding Elevated Thumb */}
                <div
                  aria-hidden="true"
                  className="apple-segmented-thumb pointer-events-none absolute inset-y-0 left-0 w-1/4 transition-transform duration-200 ease-out"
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
                      onClick={() => selectTab(tab.id)}
                      className={`relative z-10 h-10 px-1 sm:px-2 flex items-center justify-center gap-1 sm:gap-1.5 text-[12px] sm:text-[13.5px] font-semibold transition-colors ${
                        active
                          ? 'text-[var(--apple-label)]'
                          : 'text-[var(--apple-label-secondary)] hover:text-[var(--apple-label)]'
                      }`}
                    >
                      <span className="sm:hidden truncate">{tab.mobileLabel}</span>
                      <span className="hidden sm:inline truncate">{tab.label}</span>
                      {tab.count !== null && (
                        <span
                          className={`apple-tabular rounded-full px-1.5 py-[1px] text-[10.5px] sm:text-[11px] font-semibold transition-colors shrink-0 ${
                            tab.highlightCount
                              ? 'bg-[#34C759]/[0.16] dark:bg-[#30D158]/[0.22] text-[#157A34] dark:text-[#30D158]'
                              : active
                                ? 'bg-black/[0.07] dark:bg-white/[0.12] text-[var(--apple-label)]'
                                : 'bg-black/[0.04] dark:bg-white/[0.06] text-[var(--apple-label-tertiary)]'
                          }`}
                        >
                          {tab.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            </nav>

            {/* Active View */}
            {activeTab === 'vacancies' && snapshot && (
              <VacanciesList
                vacancies={vacancies}
                sellableLookup={sellableLookup}
                holdersByItem={holdersByItem}
                onlySellable={vacOnlySellable}
                onChangeOnlySellable={setVacOnlySellable}
                onSelectItem={setSelectedItem}
              />
            )}

            {activeTab === 'inventory' && snapshot && (
              <WalletPassDeck
                inventory={snapshot.inventory}
                accountsList={accountsList}
                activeAccountCount={activeAccountCount}
                selectedSlot={selectedSlot}
                onSelectSlot={setSelectedSlot}
                marketLookup={marketLookup}
                onSelectItem={setSelectedItem}
                unlocked={unlocked}
                busyActionKey={busyActionKey}
                onOpenUpload={(slot) => handleOpenUpload(slot)}
                onAdjustItem={handleAdjustItem}
                onDeleteItem={handleDeleteItem}
                onManualAddItem={handleManualAddItem}
                onClearSlot={handleClearSlot}
              />
            )}

            {activeTab === 'market' && snapshot && (
              <MarketExplorer
                allResults={allResults}
                skippedItems={snapshot.scan.skipped_items}
                holdersByItem={holdersByItem}
                onSelectItem={setSelectedItem}
              />
            )}

            {activeTab === 'cbg-gold' && (
              <CbgGoldTab
                snapshot={cbgGoldSnapshot}
                initialized={cbgGoldInitialized}
                loading={cbgGoldLoading}
                error={cbgGoldError}
                channel={cbgGoldChannel}
                nowMs={nowMs}
                demoMode={demoMode}
                refreshing={cbgGoldRefreshing}
                onRefresh={() => void loadCbgGoldSnapshot({ manual: true })}
              />
            )}
          </div>
        )}

        {/* Minimalist Apple Footer */}
        <footer className="pt-4 border-t border-[var(--apple-separator)] flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--apple-label-tertiary)]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="apple-tabular">
              {activeTab === 'cbg-gold'
                ? `${cbgGoldCoords.owner}/${cbgGoldCoords.repo}@${cbgGoldCoords.branch}`
                : `${coords.owner}/${coords.repo}@${coords.branch}`}
            </span>
            {(activeTab === 'cbg-gold' ? cbgGoldChannel : channel) && (
              <span className="rounded-full bg-black/[0.05] dark:bg-white/[0.07] px-2 py-0.5 text-[10.5px] font-medium text-[var(--apple-label-secondary)]">
                {(activeTab === 'cbg-gold' ? cbgGoldChannel : channel) === 'bridge_worker'
                  ? 'Cloudflare Worker 实时桥梁'
                  : (activeTab === 'cbg-gold' ? cbgGoldChannel : channel) === 'github_api'
                    ? 'GitHub API 实时通道'
                    : 'Raw CDN 备用通道'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-4">
            <a
              href={buildRawSnapshotUrl(
                activeTab === 'cbg-gold' ? cbgGoldCoords : coords,
              )}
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
        detail={liveSelectedItem}
        busyActionKey={busyActionKey}
        onQuickDeduct={handleQuickDeduct}
        onClose={() => setSelectedItem(null)}
        onJumpSlot={handleJumpSlot}
      />

      {/* Bridge Settings & Passcode Unlock Sheet */}
      <BridgeSettingsSheet
        open={settingsOpen}
        bridgeUrl={bridgeUrl}
        unlocked={unlocked}
        vlmConfigured={vlmConfigured}
        reasonHint={settingsReason}
        onClose={() => setSettingsOpen(false)}
        onUnlocked={(nextUrl, nextPasscode, hasVlm) => {
          const savedUrl = saveStoredBridgeUrl(nextUrl);
          saveStoredPasscode(nextPasscode);
          setBridgeUrl(savedUrl);
          setPasscode(nextPasscode);
          setUnlocked(true);
          setVlmConfigured(hasVlm);
          showToast('success', '已解锁云端编辑权限', '本设备后续操作免重复输入口令');
        }}
        onSaveBridgeUrlOnly={(nextUrl, hasVlm) => {
          const savedUrl = saveStoredBridgeUrl(nextUrl);
          setBridgeUrl(savedUrl);
          setVlmConfigured(hasVlm);
        }}
        onLock={() => {
          handleUnauthorized();
          showToast('info', '已退出编辑锁定', '当前恢复为只读浏览模式');
        }}
      />

      {/* Batch Multi-Image Warehouse Screenshot Upload & Review Sheet */}
      <WebUploadSheet
        open={uploadOpen}
        initialSlot={uploadInitialSlot}
        initialFiles={uploadInitialFiles}
        bridgeUrl={bridgeUrl}
        passcode={passcode}
        unlocked={unlocked}
        vlmConfigured={vlmConfigured}
        customTemplates={cloudTemplates}
        onClose={() => {
          setUploadOpen(false);
          setUploadInitialFiles(undefined);
        }}
        onRequestUnlock={requestUnlock}
        onUnauthorized={handleUnauthorized}
        onTemplateLearned={(ref) => {
          setCloudTemplates((prev) => [...prev, ref]);
        }}
        onCommit={handleCommitBatchUpload}
        onToast={showToast}
      />
    </div>
  );
}

export default DashboardApp;
