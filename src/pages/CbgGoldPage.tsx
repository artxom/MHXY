import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpDown,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  CloudUpload,
  Coins,
  ExternalLink,
  Filter,
  Flame,
  Globe,
  Heart,
  KeyRound,
  Loader2,
  Lock,
  Package,
  Play,
  RefreshCw,
  Save,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Stethoscope,
  Tag,
  Terminal,
  Trash2,
  TrendingDown,
  Unlock,
  X,
} from 'lucide-react';
import type {
  CbgGoldCategory,
  CbgGoldConfig,
  CbgGoldConfigPatch,
  CbgGoldListing,
  CbgGoldListingStage,
  CbgGoldServerDirectoryEntry,
  CbgGoldSessionStatus,
  CbgGoldSessionStatusValue,
  CbgGoldSnapshot,
} from '@shared/types';
import { useApp } from '@/store/AppContext';
import { formatError, getMhxyApi } from '@/store/api';
import { formatCompactWan, formatDateTime, formatRmb } from '@/store/format';
import { PreviewModeBanner } from '@/components/EmptyStateBanner';

type CategoryFilter = 'all' | CbgGoldCategory;
type StageFilter = 'all' | CbgGoldListingStage;
type SortKey = 'total_ratio' | 'usable_ratio' | 'price_asc' | 'newest';

const INTERVAL_PRESET_MINUTES = [15, 30, 45, 60] as const;

function createDefaultConfig(): CbgGoldConfig {
  return {
    version: 1,
    enabled: true,
    server: {
      server_id: 213,
      area_name: '四区',
      server_name: '胭脂雪',
    },
    filters: {
      min_gold_wan: 300,
      max_gold_wan: 1000,
      min_shendoudou: 99,
      min_baoshichui: 99,
      include_fair_show: true,
      include_draw_period: true,
      max_pages_per_channel: 10,
    },
    benchmark_prices: {
      shendoudou: {
        gold: 37000,
        source: 'manual',
        auto_gold: null,
        updated_at: null,
      },
      baoshichui: {
        gold: 27000,
        source: 'manual',
        auto_gold: null,
        updated_at: null,
      },
      tax_rate: 0.09,
    },
    alerts: {
      enabled: true,
      item_ratio_threshold: 1200,
      gold_ratio_threshold: 1400,
      price_drop_min_pct: 5.0,
      price_drop_min_rmb: 50.0,
      cooldown_minutes: 360,
      session_alert_cooldown_minutes: 360,
      notify_fair_show: true,
    },
    schedule: {
      interval_seconds: 1800,
      quiet_hours_enabled: false,
      quiet_start_hour: 1,
      quiet_end_hour: 7,
      request_delay_min_sec: 2.0,
      request_delay_max_sec: 3.5,
    },
    github_sync: {
      enabled: true,
      branch: 'cbg-gold-data',
      snapshot_path: 'cbg-gold.json',
    },
  };
}

function createEmptySnapshot(config: CbgGoldConfig): CbgGoldSnapshot {
  return {
    schema_version: 1,
    generated_at: null,
    sync_source: 'never_run',
    dashboard_url: '',
    server: { ...config.server },
    benchmark_prices: {
      shendoudou: { ...config.benchmark_prices.shendoudou },
      baoshichui: { ...config.benchmark_prices.baoshichui },
      tax_rate: config.benchmark_prices.tax_rate,
    },
    filters: {
      min_gold_wan: config.filters.min_gold_wan,
      max_gold_wan: config.filters.max_gold_wan,
      min_shendoudou: config.filters.min_shendoudou,
      min_baoshichui: config.filters.min_baoshichui,
    },
    alert_thresholds: {
      item_ratio_threshold: config.alerts.item_ratio_threshold,
      gold_ratio_threshold: config.alerts.gold_ratio_threshold,
    },
    scan: {
      status: 'never_run',
      error_code: '',
      error_message: '',
      session_status: 'missing',
      started_at: null,
      finished_at: null,
      duration_seconds: 0,
      channel_counts: { shendoudou: 0, baoshichui: 0, gold: 0 },
      raw_unique_count: 0,
      filtered_out_count: 0,
      qualified_count: 0,
      new_count: 0,
      price_drop_count: 0,
      desc_cache_hits: 0,
      desc_fetched: 0,
    },
    listings: [],
  };
}

function getSessionMeta(status: CbgGoldSessionStatusValue): {
  label: string;
  pillClass: string;
  dotClass: string;
} {
  switch (status) {
    case 'valid':
      return {
        label: '会话有效',
        pillClass:
          'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
        dotClass: 'bg-emerald-500',
      };
    case 'expired':
      return {
        label: '登录已过期',
        pillClass:
          'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35',
        dotClass: 'bg-amber-500',
      };
    case 'captcha_required':
      return {
        label: '需过验证码',
        pillClass:
          'bg-red-500/15 text-red-700 dark:text-red-300 border-red-500/35',
        dotClass: 'bg-red-500 animate-pulse',
      };
    case 'missing':
      return {
        label: '未登录',
        pillClass:
          'bg-slate-500/15 text-slate-600 dark:text-slate-300 border-slate-500/30',
        dotClass: 'bg-slate-400',
      };
    default:
      return {
        label: '待校验',
        pillClass:
          'bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/35',
        dotClass: 'bg-blue-500',
      };
  }
}

function formatFairShowCountdown(endTime: string | null, nowMs: number): string | null {
  if (!endTime) return null;
  const parsed = Date.parse(endTime.replace(' ', 'T'));
  if (!Number.isFinite(parsed)) {
    return endTime;
  }
  const diffSec = Math.floor((parsed - nowMs) / 1000);
  if (diffSec <= 0) return '即将结束';
  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  if (days > 0) return `余${days}天${hours}时`;
  if (hours > 0) return `余${hours}时${mins}分`;
  return `余${mins}分`;
}

function formatUnlockDate(tsSec: number | null): string | null {
  if (!tsSec || !Number.isFinite(tsSec)) return null;
  const d = new Date(tsSec * 1000);
  if (Number.isNaN(d.getTime())) return null;
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${m}-${day} ${hh}:${mm}`;
}

function formatLogTime(iso: string): string {
  if (!iso) return '--:--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 8);
  return d.toLocaleTimeString('zh-CN', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function getCategoryBadgeMeta(category: CbgGoldCategory): {
  label: string;
  subTag: string;
  badgeClass: string;
  borderAccent: string;
} {
  switch (category) {
    case 'item':
      return {
        label: '道具号',
        subTag: '免解锁',
        badgeClass:
          'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35',
        borderAccent: 'border-l-emerald-500',
      };
    case 'hybrid':
      return {
        label: '混合号',
        subTag: '道具+金币',
        badgeClass:
          'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35',
        borderAccent: 'border-l-amber-500',
      };
    case 'gold':
    default:
      return {
        label: '金币号',
        subTag: '需解锁',
        badgeClass:
          'bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/35',
        borderAccent: 'border-l-sky-500',
      };
  }
}

function getStageBadgeMeta(stage: CbgGoldListingStage): {
  label: string;
  badgeClass: string;
} {
  switch (stage) {
    case 'fair_show':
      return {
        label: '公示期',
        badgeClass:
          'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
      };
    case 'draw':
      return {
        label: '抽签中',
        badgeClass:
          'bg-purple-500/15 text-purple-700 dark:text-purple-300 border-purple-500/30',
      };
    case 'onsale':
    default:
      return {
        label: '在售',
        badgeClass:
          'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
      };
  }
}

export function CbgGoldPage() {
  const {
    isElectron,
    cbgGoldStatus,
    cbgGoldLatest,
    refreshCbgGold,
    setCbgGoldStatusLocal,
    setCbgGoldLatestLocal,
    refreshCharacters,
    navigateToCharacter,
    notify,
  } = useApp();

  const [config, setConfig] = useState<CbgGoldConfig>(() => createDefaultConfig());
  const [draft, setDraft] = useState<CbgGoldConfig>(() => createDefaultConfig());
  const [configDirty, setConfigDirty] = useState(false);
  const [loadingInit, setLoadingInit] = useState(isElectron);

  // Quick inline benchmark price editing
  const [quickSdd, setQuickSdd] = useState('37000');
  const [quickBsc, setQuickBsc] = useState('27000');
  const [savingQuickPrices, setSavingQuickPrices] = useState(false);

  // Server directory for searchable server picker
  const [servers, setServers] = useState<CbgGoldServerDirectoryEntry[]>([]);
  const [serverQuery, setServerQuery] = useState('');
  const [serverDropdownOpen, setServerDropdownOpen] = useState(false);
  const serverPickerRef = useRef<HTMLDivElement | null>(null);

  // Action states
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [logsOpen, setLogsOpen] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [openingLogin, setOpeningLogin] = useState(false);
  const [syncingSession, setSyncingSession] = useState(false);
  const [startingScan, setStartingScan] = useState(false);
  const [stoppingScan, setStoppingScan] = useState(false);
  const [togglingLaunchd, setTogglingLaunchd] = useState(false);
  const [syncingCloud, setSyncingCloud] = useState(false);
  const [importingOrdersn, setImportingOrdersn] = useState<string | null>(null);

  // Filter & Sort states
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [stageFilter, setStageFilter] = useState<StageFilter>('all');
  const [onlyQualified, setOnlyQualified] = useState(false);
  const [onlyBargain, setOnlyBargain] = useState(false);
  const [hideRisks, setHideRisks] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortKey, setSortKey] = useState<SortKey>('total_ratio');

  // Clock tick for fair_show countdowns
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Close server dropdown on outside click
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        serverPickerRef.current &&
        !serverPickerRef.current.contains(e.target as Node)
      ) {
        setServerDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const applyConfigState = useCallback((loaded: CbgGoldConfig) => {
    setConfig(loaded);
    setDraft(structuredClone(loaded));
    setQuickSdd(String(loaded.benchmark_prices.shendoudou.gold));
    setQuickBsc(String(loaded.benchmark_prices.baoshichui.gold));
    setConfigDirty(false);
  }, []);

  // Load initial config, latest snapshot, launchd status, and server list
  useEffect(() => {
    const api = getMhxyApi();
    if (!api?.cbgGold) {
      setLoadingInit(false);
      return;
    }
    let cancelled = false;
    setLoadingInit(true);
    void (async () => {
      try {
        const [cfgRes, serversRes] = await Promise.allSettled([
          api.cbgGold.getConfig(),
          api.cbgGold.listServers(),
          refreshCbgGold(),
          api.cbgGold.getLaunchdStatus(),
        ]);
        if (cancelled) return;
        if (cfgRes.status === 'fulfilled') {
          applyConfigState(cfgRes.value);
        }
        if (serversRes.status === 'fulfilled') {
          setServers(serversRes.value);
        }
      } catch (err) {
        if (!cancelled) {
          notify('error', '初始化金币号监控失败', formatError(err));
        }
      } finally {
        if (!cancelled) setLoadingInit(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyConfigState, notify, refreshCbgGold]);

  const effectiveSnapshot = useMemo<CbgGoldSnapshot>(
    () => cbgGoldLatest ?? createEmptySnapshot(config),
    [cbgGoldLatest, config],
  );

  const effectiveSession: CbgGoldSessionStatus = cbgGoldStatus?.session ?? {
    status: effectiveSnapshot.scan.session_status ?? 'missing',
    checked_at: null,
    session_updated_at: null,
    cookie_count: 0,
    last_error_code: '',
    last_error_msg: '',
  };

  const isScanning = Boolean(cbgGoldStatus?.scanning);
  const isSyncing = Boolean(cbgGoldStatus?.syncing);
  const launchd = cbgGoldStatus?.launchd;
  const recentLogs = cbgGoldStatus?.recentLogs ?? [];

  const sessionMeta = getSessionMeta(effectiveSession.status);

  const showSessionBanner =
    effectiveSession.status === 'missing' ||
    effectiveSession.status === 'expired' ||
    effectiveSession.status === 'captcha_required' ||
    effectiveSnapshot.scan.status === 'session_expired' ||
    effectiveSnapshot.scan.status === 'captcha_required' ||
    effectiveSnapshot.scan.status === 'session_missing';

  // Quick inline price change detection
  const quickPricesChanged =
    Number(quickSdd) !== config.benchmark_prices.shendoudou.gold ||
    Number(quickBsc) !== config.benchmark_prices.baoshichui.gold;

  const handleApplyQuickPrices = async () => {
    const api = getMhxyApi();
    if (!api?.cbgGold) {
      notify('warning', '预览模式不可保存配置');
      return;
    }
    const sddVal = Math.max(0, Math.round(Number(quickSdd) || 0));
    const bscVal = Math.max(0, Math.round(Number(quickBsc) || 0));
    if (sddVal <= 0 || bscVal <= 0) {
      notify('warning', '请输入大于 0 的有效金币价格');
      return;
    }
    setSavingQuickPrices(true);
    try {
      const res = await api.cbgGold.saveConfig({
        benchmark_prices: {
          shendoudou: { gold: sddVal, source: 'manual' },
          baoshichui: { gold: bscVal, source: 'manual' },
        },
      });
      applyConfigState(res.config);
      setCbgGoldLatestLocal(res.snapshot);
      if (res.reevaluated) {
        notify(
          'success',
          '基准价已更新并即时重算',
          `神兜兜 ${sddVal.toLocaleString()} 金 · 宝石锤 ${bscVal.toLocaleString()} 金（达标 ${res.snapshot.scan.qualified_count} 个）`,
        );
      } else if (res.reevaluateError) {
        notify('warning', '基准价已保存，重算提示', res.reevaluateError);
      } else {
        notify(
          'success',
          '基准价已保存',
          `神兜兜 ${sddVal.toLocaleString()} 金 · 宝石锤 ${bscVal.toLocaleString()} 金`,
        );
      }
    } catch (err) {
      notify('error', '保存基准价失败', formatError(err));
    } finally {
      setSavingQuickPrices(false);
    }
  };

  const handleSaveFullConfig = async () => {
    const api = getMhxyApi();
    if (!api?.cbgGold) {
      notify('warning', '预览模式不可保存配置');
      return;
    }
    setSavingConfig(true);
    try {
      const patch: CbgGoldConfigPatch = {
        enabled: draft.enabled,
        server: { ...draft.server },
        filters: { ...draft.filters },
        benchmark_prices: {
          shendoudou: {
            gold: draft.benchmark_prices.shendoudou.gold,
            source: draft.benchmark_prices.shendoudou.source,
          },
          baoshichui: {
            gold: draft.benchmark_prices.baoshichui.gold,
            source: draft.benchmark_prices.baoshichui.source,
          },
          tax_rate: draft.benchmark_prices.tax_rate,
        },
        alerts: { ...draft.alerts },
        schedule: { ...draft.schedule },
        github_sync: { ...draft.github_sync },
      };
      const res = await api.cbgGold.saveConfig(patch);
      applyConfigState(res.config);
      setCbgGoldLatestLocal(res.snapshot);
      notify(
        'success',
        res.reevaluated ? '配置已保存并完成即时重算' : '金币号监控配置已保存',
        `${res.config.server.area_name}·${res.config.server.server_name} (#${res.config.server.server_id})`,
      );
    } catch (err) {
      notify('error', '保存监控配置失败', formatError(err));
    } finally {
      setSavingConfig(false);
    }
  };

  const handleOpenLoginWindow = async () => {
    const api = getMhxyApi();
    if (!api?.cbgGold) {
      notify('warning', '预览模式无法打开内置藏宝阁浏览器');
      return;
    }
    setOpeningLogin(true);
    try {
      await api.cbgGold.openLoginWindow(config.server.server_id);
      notify(
        'info',
        '已打开内置藏宝阁登录窗口',
        '请手动完成登录或验证；关闭窗口时会自动导出 Cookie，或点击「同步 Cookie」立即校验。',
      );
    } catch (err) {
      notify('error', '打开登录窗口失败', formatError(err));
    } finally {
      setOpeningLogin(false);
    }
  };

  const handleSyncSession = async () => {
    const api = getMhxyApi();
    if (!api?.cbgGold) {
      notify('warning', '预览模式无法同步 Cookie');
      return;
    }
    setSyncingSession(true);
    try {
      const st = await api.cbgGold.syncSession({ probe: true });
      if (st.status === 'valid') {
        notify('success', '藏宝阁会话同步并验证通过', `已保存 ${st.cookie_count} 项 Cookie`);
      } else if (st.status === 'captcha_required') {
        notify(
          'warning',
          '藏宝阁触发人机验证',
          st.last_error_msg || '请打开内置浏览器手动完成验证码后再同步',
        );
      } else if (st.status === 'expired' || st.status === 'missing') {
        notify(
          'warning',
          st.status === 'missing' ? '未检测到藏宝阁 Cookie' : '藏宝阁登录态已过期',
          st.last_error_msg || '请点击「登录 / 刷新藏宝阁」重新登录',
        );
      } else {
        notify(
          'info',
          `已导出 ${st.cookie_count} 项 Cookie`,
          st.last_error_msg || '状态待确认，可直接点击立即扫描验证',
        );
      }
    } catch (err) {
      notify('error', '同步 Cookie 失败', formatError(err));
    } finally {
      setSyncingSession(false);
    }
  };

  const handleScanNow = async () => {
    const api = getMhxyApi();
    if (!api?.cbgGold) {
      notify('warning', '预览模式无法执行扫描');
      return;
    }
    setStartingScan(true);
    try {
      const snap = await api.cbgGold.scanNow();
      setCbgGoldLatestLocal(snap);
    } catch (err) {
      notify('error', '启动金币号扫描失败', formatError(err));
    } finally {
      setStartingScan(false);
    }
  };

  const handleStopScan = async () => {
    const api = getMhxyApi();
    if (!api?.cbgGold) return;
    setStoppingScan(true);
    try {
      const st = await api.cbgGold.stopScan();
      setCbgGoldStatusLocal(st);
      notify('info', '已终止当前金币号扫描');
    } catch (err) {
      notify('error', '终止扫描失败', formatError(err));
    } finally {
      setStoppingScan(false);
    }
  };

  const handleToggleLaunchd = async () => {
    const api = getMhxyApi();
    if (!api?.cbgGold) return;
    setTogglingLaunchd(true);
    try {
      if (launchd?.loaded) {
        await api.cbgGold.uninstallLaunchd();
        notify('info', '已关闭后台独立定时巡检');
      } else {
        const res = await api.cbgGold.installLaunchd(config.schedule.interval_seconds);
        notify(
          'success',
          '已开启 macOS 后台定时巡检',
          `任务 ${res.label} · 每 ${Math.round((res.interval_seconds ?? config.schedule.interval_seconds) / 60)} 分钟执行一次`,
        );
      }
      await refreshCbgGold();
    } catch (err) {
      notify('error', '切换后台定时任务失败', formatError(err));
    } finally {
      setTogglingLaunchd(false);
    }
  };

  const handleSyncCloud = async () => {
    const api = getMhxyApi();
    if (!api?.cbgGold) {
      notify('warning', '预览模式无法同步云端看板');
      return;
    }
    setSyncingCloud(true);
    try {
      const res = await api.cbgGold.syncCloud({ source: 'manual' });
      if (res.ok) {
        notify(
          'success',
          '云端看板同步成功',
          `分支 ${res.branch} (${res.commit_sha ?? 'ok'})`,
        );
      } else {
        notify('error', '云端看板同步失败', res.error ?? '请检查 Git 配置或网络');
      }
    } catch (err) {
      notify('error', '云端看板同步异常', formatError(err));
    } finally {
      setSyncingCloud(false);
    }
  };

  const handleOpenListingCbg = async (listing: CbgGoldListing) => {
    const api = getMhxyApi();
    if (api?.app) {
      try {
        await api.app.openExternal(listing.cbg_url);
      } catch (err) {
        notify('error', '打开藏宝阁链接失败', formatError(err));
      }
    } else {
      window.open(listing.cbg_url, '_blank', 'noopener,noreferrer');
    }
  };

  const handleImportForDeepCheck = async (listing: CbgGoldListing) => {
    const api = getMhxyApi();
    if (!api?.cbg || !api?.character) {
      notify('warning', '预览模式无法导入角色深度体检');
      return;
    }
    setImportingOrdersn(listing.game_ordersn);
    try {
      const importUrl = `${listing.cbg_url}${listing.cbg_url.includes('?') ? '&' : '?'}share_price=${listing.price_fen}`;
      const res = await api.cbg.importDirect(importUrl);
      if (res.ok && res.snapshot) {
        const saved = await api.character.saveSnapshot({
          snapshot: res.snapshot,
          isCandidate: true,
          alias: `${listing.category_label}·${listing.role_name}`,
        });
        await refreshCharacters();
        notify(
          'success',
          `已导入「${listing.role_name}」至候选档案`,
          '正在跳转至角色深度体检视图...',
        );
        navigateToCharacter(saved.character.id);
      } else {
        notify(
          'warning',
          '直连导入未获取到完整角色数据',
          res.error ?? '可点击「去藏宝阁」或使用内置浏览器提取',
        );
      }
    } catch (err) {
      notify('error', '导入角色深度体检失败', formatError(err));
    } finally {
      setImportingOrdersn(null);
    }
  };

  // Searchable server list filtering
  const filteredServers = useMemo(() => {
    const q = serverQuery.trim().toLowerCase();
    if (!q) return servers.slice(0, 80);
    return servers
      .filter(
        (s) =>
          s.fullLabel.toLowerCase().includes(q) ||
          s.serverName.toLowerCase().includes(q) ||
          s.areaName.toLowerCase().includes(q) ||
          String(s.serverId).includes(q),
      )
      .slice(0, 80);
  }, [servers, serverQuery]);

  // Listing counts & filtered/sorted list
  const listings = effectiveSnapshot.listings ?? [];

  const counts = useMemo(() => {
    const byCat = { all: listings.length, item: 0, hybrid: 0, gold: 0 };
    const byStage = { all: listings.length, onsale: 0, fair_show: 0, draw: 0 };
    for (const item of listings) {
      if (item.category === 'item') byCat.item += 1;
      else if (item.category === 'hybrid') byCat.hybrid += 1;
      else byCat.gold += 1;

      if (item.listing_stage === 'fair_show') byStage.fair_show += 1;
      else if (item.listing_stage === 'draw') byStage.draw += 1;
      else byStage.onsale += 1;
    }
    return { byCat, byStage };
  }, [listings]);

  const filteredListings = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = listings.filter((item) => {
      if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;
      if (stageFilter !== 'all' && item.listing_stage !== stageFilter) return false;
      if (onlyQualified && !item.valuation.meets_threshold) return false;
      if (onlyBargain && !item.allow_bargain) return false;
      if (hideRisks && item.risks.has_warning) return false;
      if (q) {
        const hay = `${item.role_name} ${item.school_name} ${item.game_ordersn}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    return [...list].sort((a, b) => {
      if (sortKey === 'usable_ratio') {
        if (b.valuation.usable_ratio !== a.valuation.usable_ratio) {
          return b.valuation.usable_ratio - a.valuation.usable_ratio;
        }
        return b.valuation.total_ratio - a.valuation.total_ratio;
      }
      if (sortKey === 'price_asc') {
        if (a.price_rmb !== b.price_rmb) return a.price_rmb - b.price_rmb;
        return b.valuation.total_ratio - a.valuation.total_ratio;
      }
      if (sortKey === 'newest') {
        const aNew = Number(a.tracking.is_new);
        const bNew = Number(b.tracking.is_new);
        if (bNew !== aNew) return bNew - aNew;
        const tA = Date.parse(a.tracking.first_seen_at || '') || 0;
        const tB = Date.parse(b.tracking.first_seen_at || '') || 0;
        if (tB !== tA) return tB - tA;
        return b.valuation.total_ratio - a.valuation.total_ratio;
      }
      // default: total_ratio desc
      if (b.valuation.total_ratio !== a.valuation.total_ratio) {
        return b.valuation.total_ratio - a.valuation.total_ratio;
      }
      return b.valuation.usable_ratio - a.valuation.usable_ratio;
    });
  }, [
    listings,
    categoryFilter,
    stageFilter,
    onlyQualified,
    onlyBargain,
    hideRisks,
    searchQuery,
    sortKey,
  ]);

  const taxPctLabel = `${Math.round((config.benchmark_prices.tax_rate ?? 0.09) * 100)}% 摆摊税`;

  return (
    <div className="p-5 max-w-7xl mx-auto space-y-4">
      <PreviewModeBanner />

      {/* Header Bar */}
      <div className="app-card p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-gradient-to-br from-amber-400 to-amber-600 text-slate-950 flex items-center justify-center shadow-sm shrink-0">
              <Coins className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-lg font-bold tracking-tight">藏宝阁金币号监控</h1>
                <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                  {config.server.area_name}·{config.server.server_name} #{config.server.server_id}
                </span>
                {/* Session Health Pill */}
                <span
                  title={
                    effectiveSession.last_error_msg ||
                    `Cookie ${effectiveSession.cookie_count} 项 · 上次校验: ${effectiveSession.checked_at ? formatDateTime(effectiveSession.checked_at) : '未校验'}`
                  }
                  className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold border ${sessionMeta.pillClass}`}
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${sessionMeta.dotClass}`} />
                  <span>{sessionMeta.label}</span>
                  {effectiveSession.cookie_count > 0 && (
                    <span className="opacity-75 font-mono text-[11px]">
                      ({effectiveSession.cookie_count})
                    </span>
                  )}
                </span>
              </div>
              <p className="text-xs app-muted mt-0.5">
                三通道自动筛查（神兜兜 ≥{config.filters.min_shendoudou} / 宝石锤 ≥{config.filters.min_baoshichui} / 金币 {config.filters.min_gold_wan}~{config.filters.max_gold_wan}万），自动区分道具免解锁号与存量金币号并扣算 {taxPctLabel} 与冻结金。
              </p>
            </div>
          </div>

          {/* Primary Action Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={openingLogin || !isElectron}
              onClick={() => void handleOpenLoginWindow()}
              className="app-btn-secondary text-xs py-1.5"
              title="打开内置藏宝阁浏览器手动登录或过验证码"
            >
              {openingLogin ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Globe className="h-3.5 w-3.5 text-blue-500" />
              )}
              登录 / 刷新藏宝阁
            </button>

            <button
              type="button"
              disabled={syncingSession || !isElectron}
              onClick={() => void handleSyncSession()}
              className="app-btn-secondary text-xs py-1.5"
              title="从内置浏览器导出 Cookie（仅存本地 0600，不上传）并礼貌校验登录态"
            >
              {syncingSession ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <KeyRound className="h-3.5 w-3.5 text-amber-500" />
              )}
              同步 Cookie
            </button>

            {isScanning ? (
              <button
                type="button"
                disabled={stoppingScan}
                onClick={() => void handleStopScan()}
                className="app-btn-danger text-xs py-1.5"
              >
                {stoppingScan ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Square className="h-3.5 w-3.5" />
                )}
                终止扫描
              </button>
            ) : (
              <button
                type="button"
                disabled={startingScan || !isElectron}
                onClick={() => void handleScanNow()}
                className="app-btn-gold text-xs py-1.5"
              >
                {startingScan ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Play className="h-3.5 w-3.5" />
                )}
                立即扫描
              </button>
            )}

            {/* Independent launchd background schedule toggle */}
            {cbgGoldStatus?.launchdSupported !== false && (
              <button
                type="button"
                disabled={togglingLaunchd || !isElectron}
                onClick={() => void handleToggleLaunchd()}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                  launchd?.loaded
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35 hover:bg-emerald-500/20'
                    : 'app-panel app-secondary hover:border-blue-500/40'
                }`}
                title="管理独立 macOS launchd 后台定时任务（关闭应用后仍可定时巡检）"
              >
                {togglingLaunchd ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Clock className="h-3.5 w-3.5" />
                )}
                {launchd?.loaded
                  ? `后台巡检中 (${Math.round((launchd.interval_seconds ?? config.schedule.interval_seconds) / 60)}m)`
                  : '后台定时：关'}
              </button>
            )}

            <button
              type="button"
              disabled={syncingCloud || isSyncing || !isElectron}
              onClick={() => void handleSyncCloud()}
              className="app-btn-secondary text-xs py-1.5"
              title="将脱敏后的金币号快照推送至 cbg-gold-data 云端看板分支"
            >
              {syncingCloud || isSyncing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <CloudUpload className="h-3.5 w-3.5 text-emerald-500" />
              )}
              同步云端看板
            </button>

            <button
              type="button"
              onClick={() => setSettingsOpen((prev) => !prev)}
              className={`app-btn-secondary text-xs py-1.5 ${
                settingsOpen ? 'border-blue-500/50 text-blue-500' : ''
              }`}
            >
              <Settings2 className="h-3.5 w-3.5" />
              监控设置
              {settingsOpen ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Session / Captcha Warning Banner */}
      {showSessionBanner && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="flex items-start gap-2.5 text-amber-800 dark:text-amber-200">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-500" />
            <div className="space-y-0.5">
              <div className="font-semibold">
                {effectiveSession.status === 'captcha_required' ||
                effectiveSnapshot.scan.status === 'captcha_required'
                  ? '藏宝阁触发安全验证（已自动安全中止，绝不绕过验证码）'
                  : effectiveSession.status === 'expired' ||
                      effectiveSnapshot.scan.status === 'session_expired'
                    ? '藏宝阁登录会话已过期，需要重新登录'
                    : '尚未同步藏宝阁登录会话'}
              </div>
              <div className="opacity-85">
                {effectiveSnapshot.scan.error_message ||
                  effectiveSession.last_error_msg ||
                  '藏宝阁列表检索接口需要登录态。请点击右侧按钮打开内置浏览器手动完成登录/验证，然后点击「同步 Cookie」。'}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={!isElectron || openingLogin}
              onClick={() => void handleOpenLoginWindow()}
              className="app-btn-gold text-xs py-1.5"
            >
              <Globe className="h-3.5 w-3.5" />
              去内置浏览器登录
            </button>
            <button
              type="button"
              disabled={!isElectron || syncingSession}
              onClick={() => void handleSyncSession()}
              className="app-btn-secondary text-xs py-1.5"
            >
              <KeyRound className="h-3.5 w-3.5" />
              同步 Cookie
            </button>
          </div>
        </div>
      )}

      {/* Summary KPI Strip (Server, Inline Benchmark Prices, Counts, Last Scan) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
        {/* Benchmark Prices Quick Inline Editor */}
        <div className="app-card p-3.5 lg:col-span-5 flex flex-col justify-between gap-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold flex items-center gap-1.5">
              <Tag className="h-3.5 w-3.5 text-amber-500" />
              估值基准价
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-500/15 app-muted font-medium">
                {taxPctLabel} (×{(1 - (config.benchmark_prices.tax_rate ?? 0.09)).toFixed(2)})
              </span>
            </span>
            {quickPricesChanged && (
              <button
                type="button"
                disabled={savingQuickPrices || !isElectron}
                onClick={() => void handleApplyQuickPrices()}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-600 text-white text-[11px] font-semibold hover:bg-emerald-500 disabled:opacity-50"
              >
                {savingQuickPrices ? (
                  <Loader2 className="h-3 w-3 animate-spin" />
                ) : (
                  <RefreshCw className="h-3 w-3" />
                )}
                应用并即时重算
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div className="app-panel px-2.5 py-2 space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold">神兜兜</span>
                <span className="px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px]">
                  {config.benchmark_prices.shendoudou.source === 'auto' ? '自动' : '手动'}
                </span>
              </div>
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  min={0}
                  step={500}
                  value={quickSdd}
                  onChange={(e) => setQuickSdd(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && quickPricesChanged) {
                      void handleApplyQuickPrices();
                    }
                  }}
                  aria-label="神兜兜基准金币价"
                  className="app-input w-full py-1 px-2 text-xs font-mono font-semibold"
                />
                <span className="text-[11px] app-muted shrink-0">金</span>
              </div>
            </div>

            <div className="app-panel px-2.5 py-2 space-y-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="font-semibold">宝石锤</span>
                <span className="px-1.5 py-0.2 rounded bg-amber-500/15 text-amber-700 dark:text-amber-300 text-[10px]">
                  {config.benchmark_prices.baoshichui.source === 'auto' ? '自动' : '手动'}
                </span>
              </div>
              <div className="flex items-center gap-1">
                <input
                  type="number"
                  min={0}
                  step={500}
                  value={quickBsc}
                  onChange={(e) => setQuickBsc(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && quickPricesChanged) {
                      void handleApplyQuickPrices();
                    }
                  }}
                  aria-label="宝石锤基准金币价"
                  className="app-input w-full py-1 px-2 text-xs font-mono font-semibold"
                />
                <span className="text-[11px] app-muted shrink-0">金</span>
              </div>
            </div>
          </div>
        </div>

        {/* Metrics KPI Tiles */}
        <div className="lg:col-span-7 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div className="app-card p-3.5 flex flex-col justify-between">
            <div className="text-[11px] app-muted">有效扫描角色</div>
            <div className="text-2xl font-bold tabular-nums mt-1">
              {listings.length}
            </div>
            <div className="text-[11px] app-muted mt-1 tabular-nums">
              兜 {effectiveSnapshot.scan.channel_counts.shendoudou} · 锤{' '}
              {effectiveSnapshot.scan.channel_counts.baoshichui} · 金{' '}
              {effectiveSnapshot.scan.channel_counts.gold}
            </div>
          </div>

          <div className="app-card p-3.5 flex flex-col justify-between">
            <div className="text-[11px] app-muted flex items-center gap-1">
              <Flame className="h-3 w-3 text-emerald-500" />
              达标推荐
            </div>
            <div className="text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400 mt-1">
              {effectiveSnapshot.scan.qualified_count}
            </div>
            <div className="text-[11px] app-muted mt-1 tabular-nums">
              道具 ≥{config.alerts.item_ratio_threshold} / 金币 ≥{config.alerts.gold_ratio_threshold}
            </div>
          </div>

          <div className="app-card p-3.5 flex flex-col justify-between">
            <div className="text-[11px] app-muted flex items-center gap-1">
              <Sparkles className="h-3 w-3 text-amber-500" />
              新增 / 降价
            </div>
            <div className="text-2xl font-bold tabular-nums mt-1 flex items-baseline gap-1.5">
              <span className="text-amber-600 dark:text-amber-400">
                {effectiveSnapshot.scan.new_count}
              </span>
              <span className="text-xs app-muted font-normal">/</span>
              <span className="text-rose-600 dark:text-rose-400">
                {effectiveSnapshot.scan.price_drop_count}
              </span>
            </div>
            <div className="text-[11px] app-muted mt-1 tabular-nums">
              过滤 {effectiveSnapshot.scan.filtered_out_count} · 缓存命中{' '}
              {effectiveSnapshot.scan.desc_cache_hits}
            </div>
          </div>

          <div className="app-card p-3.5 flex flex-col justify-between">
            <div className="text-[11px] app-muted flex items-center gap-1">
              <Clock className="h-3 w-3 text-blue-500" />
              上次扫描
            </div>
            <div className="text-xs font-semibold tabular-nums mt-1.5 leading-snug">
              {effectiveSnapshot.scan.finished_at
                ? formatDateTime(effectiveSnapshot.scan.finished_at)
                : '尚未扫描'}
            </div>
            <div className="text-[11px] app-muted mt-1 truncate">
              {cbgGoldStatus?.syncState.synced_at
                ? `云端已同步 (${cbgGoldStatus.syncState.commit_sha ?? 'ok'})`
                : `分支 ${config.github_sync.branch}`}
            </div>
          </div>
        </div>
      </div>

      {/* Collapsible Settings Drawer */}
      {settingsOpen && (
        <div className="app-card p-5 space-y-4 border-blue-500/35">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b" style={{ borderColor: 'var(--app-border)' }}>
            <div className="flex items-center gap-2">
              <Settings2 className="h-4 w-4 text-blue-500" />
              <h2 className="text-sm font-bold">金币号监控参数配置</h2>
              {configDirty && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-300">
                  有未保存更改
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setDraft(structuredClone(config));
                  setConfigDirty(false);
                }}
                className="app-btn-secondary text-xs py-1.5"
              >
                还原
              </button>
              <button
                type="button"
                disabled={savingConfig || !isElectron}
                onClick={() => void handleSaveFullConfig()}
                className="app-btn-primary text-xs py-1.5"
              >
                {savingConfig ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Save className="h-3.5 w-3.5" />
                )}
                保存并重算
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-4 text-xs">
            {/* 1. Searchable Server Selector */}
            <div className="app-panel p-3.5 space-y-2.5" ref={serverPickerRef}>
              <div className="font-semibold text-amber-600 dark:text-amber-400">
                1. 目标服务器
              </div>
              <div className="relative">
                <label className="block app-muted mb-1">
                  当前：{draft.server.area_name}·{draft.server.server_name} (#{draft.server.server_id})
                </label>
                <div className="relative">
                  <Search className="h-3.5 w-3.5 app-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={serverQuery}
                    onFocus={() => setServerDropdownOpen(true)}
                    onChange={(e) => {
                      setServerQuery(e.target.value);
                      setServerDropdownOpen(true);
                    }}
                    placeholder="搜索区服名或编号（如 胭脂雪 / 213）..."
                    className="app-input w-full pl-8 py-1.5 text-xs"
                  />
                  {serverQuery && (
                    <button
                      type="button"
                      onClick={() => setServerQuery('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 app-muted hover:text-current"
                    >
                      <X className="h-3 w-3" />
                    </button>
                  )}
                </div>

                {serverDropdownOpen && (
                  <div
                    className="absolute z-30 mt-1 w-full max-h-56 overflow-y-auto rounded-lg border shadow-xl"
                    style={{
                      backgroundColor: 'var(--app-surface)',
                      borderColor: 'var(--app-border-strong)',
                    }}
                  >
                    {filteredServers.length === 0 ? (
                      <div className="p-2.5 text-center app-muted">
                        未匹配到区服
                      </div>
                    ) : (
                      filteredServers.map((srv) => {
                        const selected = srv.serverId === draft.server.server_id;
                        return (
                          <button
                            key={srv.serverId}
                            type="button"
                            onClick={() => {
                              setDraft((prev) => ({
                                ...prev,
                                server: {
                                  server_id: srv.serverId,
                                  area_name: srv.areaName,
                                  server_name: srv.serverName,
                                },
                              }));
                              setConfigDirty(true);
                              setServerDropdownOpen(false);
                              setServerQuery('');
                            }}
                            className={`w-full text-left px-3 py-1.5 flex items-center justify-between hover:bg-blue-500/10 ${
                              selected ? 'bg-blue-500/15 font-semibold text-blue-500' : ''
                            }`}
                          >
                            <span className="truncate">{srv.fullLabel}</span>
                            <span className="font-mono text-[11px] app-muted ml-2">
                              #{srv.serverId}
                            </span>
                          </button>
                        );
                      })
                    )}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <div>
                  <label className="block app-muted mb-1">神兜兜基准(金)</label>
                  <input
                    type="number"
                    min={0}
                    step={500}
                    value={draft.benchmark_prices.shendoudou.gold}
                    onChange={(e) => {
                      const val = Math.max(0, Number(e.target.value) || 0);
                      setDraft((prev) => ({
                        ...prev,
                        benchmark_prices: {
                          ...prev.benchmark_prices,
                          shendoudou: { ...prev.benchmark_prices.shendoudou, gold: val, source: 'manual' },
                        },
                      }));
                      setConfigDirty(true);
                    }}
                    className="app-input w-full py-1 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block app-muted mb-1">宝石锤基准(金)</label>
                  <input
                    type="number"
                    min={0}
                    step={500}
                    value={draft.benchmark_prices.baoshichui.gold}
                    onChange={(e) => {
                      const val = Math.max(0, Number(e.target.value) || 0);
                      setDraft((prev) => ({
                        ...prev,
                        benchmark_prices: {
                          ...prev.benchmark_prices,
                          baoshichui: { ...prev.benchmark_prices.baoshichui, gold: val, source: 'manual' },
                        },
                      }));
                      setConfigDirty(true);
                    }}
                    className="app-input w-full py-1 text-xs font-mono"
                  />
                </div>
              </div>
            </div>

            {/* 2. Search Filter Thresholds */}
            <div className="app-panel p-3.5 space-y-2.5">
              <div className="font-semibold text-emerald-600 dark:text-emerald-400">
                2. 三通道筛选条件
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block app-muted mb-1">最低金币(万)</label>
                  <input
                    type="number"
                    min={0}
                    value={draft.filters.min_gold_wan}
                    onChange={(e) => {
                      setDraft((prev) => ({
                        ...prev,
                        filters: { ...prev.filters, min_gold_wan: Math.max(0, Number(e.target.value) || 0) },
                      }));
                      setConfigDirty(true);
                    }}
                    className="app-input w-full py-1 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block app-muted mb-1">最高金币(万)</label>
                  <input
                    type="number"
                    min={0}
                    value={draft.filters.max_gold_wan}
                    onChange={(e) => {
                      setDraft((prev) => ({
                        ...prev,
                        filters: { ...prev.filters, max_gold_wan: Math.max(0, Number(e.target.value) || 0) },
                      }));
                      setConfigDirty(true);
                    }}
                    className="app-input w-full py-1 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block app-muted mb-1">神兜兜 ≥</label>
                  <input
                    type="number"
                    min={0}
                    value={draft.filters.min_shendoudou}
                    onChange={(e) => {
                      setDraft((prev) => ({
                        ...prev,
                        filters: { ...prev.filters, min_shendoudou: Math.max(0, Number(e.target.value) || 0) },
                      }));
                      setConfigDirty(true);
                    }}
                    className="app-input w-full py-1 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block app-muted mb-1">宝石锤 ≥</label>
                  <input
                    type="number"
                    min={0}
                    value={draft.filters.min_baoshichui}
                    onChange={(e) => {
                      setDraft((prev) => ({
                        ...prev,
                        filters: { ...prev.filters, min_baoshichui: Math.max(0, Number(e.target.value) || 0) },
                      }));
                      setConfigDirty(true);
                    }}
                    className="app-input w-full py-1 text-xs font-mono"
                  />
                </div>
              </div>
              <div className="flex flex-wrap gap-3 pt-1">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.filters.include_fair_show}
                    onChange={(e) => {
                      setDraft((prev) => ({
                        ...prev,
                        filters: { ...prev.filters, include_fair_show: e.target.checked },
                      }));
                      setConfigDirty(true);
                    }}
                    className="accent-blue-600"
                  />
                  <span>含公示期</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.filters.include_draw_period}
                    onChange={(e) => {
                      setDraft((prev) => ({
                        ...prev,
                        filters: { ...prev.filters, include_draw_period: e.target.checked },
                      }));
                      setConfigDirty(true);
                    }}
                    className="accent-blue-600"
                  />
                  <span>含抽签期</span>
                </label>
              </div>
            </div>

            {/* 3. Alert Thresholds */}
            <div className="app-panel p-3.5 space-y-2.5">
              <div className="font-semibold text-blue-600 dark:text-blue-400 flex items-center justify-between">
                <span className="inline-flex items-center gap-1">
                  <Bell className="h-3.5 w-3.5" />
                  3. 推送提醒阈值
                </span>
                <label className="inline-flex items-center gap-1 cursor-pointer font-normal">
                  <input
                    type="checkbox"
                    checked={draft.alerts.enabled}
                    onChange={(e) => {
                      setDraft((prev) => ({
                        ...prev,
                        alerts: { ...prev.alerts, enabled: e.target.checked },
                      }));
                      setConfigDirty(true);
                    }}
                    className="accent-blue-600"
                  />
                  <span>启用</span>
                </label>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block app-muted mb-1">道具/混合比例≥</label>
                  <input
                    type="number"
                    min={0}
                    step={50}
                    value={draft.alerts.item_ratio_threshold}
                    onChange={(e) => {
                      setDraft((prev) => ({
                        ...prev,
                        alerts: { ...prev.alerts, item_ratio_threshold: Math.max(0, Number(e.target.value) || 0) },
                      }));
                      setConfigDirty(true);
                    }}
                    className="app-input w-full py-1 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block app-muted mb-1">纯金币比例≥</label>
                  <input
                    type="number"
                    min={0}
                    step={50}
                    value={draft.alerts.gold_ratio_threshold}
                    onChange={(e) => {
                      setDraft((prev) => ({
                        ...prev,
                        alerts: { ...prev.alerts, gold_ratio_threshold: Math.max(0, Number(e.target.value) || 0) },
                      }));
                      setConfigDirty(true);
                    }}
                    className="app-input w-full py-1 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block app-muted mb-1">降价触发(%)</label>
                  <input
                    type="number"
                    min={0}
                    step={1}
                    value={draft.alerts.price_drop_min_pct}
                    onChange={(e) => {
                      setDraft((prev) => ({
                        ...prev,
                        alerts: { ...prev.alerts, price_drop_min_pct: Math.max(0, Number(e.target.value) || 0) },
                      }));
                      setConfigDirty(true);
                    }}
                    className="app-input w-full py-1 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block app-muted mb-1">冷却(分钟)</label>
                  <input
                    type="number"
                    min={0}
                    step={30}
                    value={draft.alerts.cooldown_minutes}
                    onChange={(e) => {
                      setDraft((prev) => ({
                        ...prev,
                        alerts: { ...prev.alerts, cooldown_minutes: Math.max(0, Number(e.target.value) || 0) },
                      }));
                      setConfigDirty(true);
                    }}
                    className="app-input w-full py-1 text-xs font-mono"
                  />
                </div>
              </div>
              <label className="inline-flex items-center gap-1.5 cursor-pointer pt-0.5">
                <input
                  type="checkbox"
                  checked={draft.alerts.notify_fair_show}
                  onChange={(e) => {
                    setDraft((prev) => ({
                      ...prev,
                      alerts: { ...prev.alerts, notify_fair_show: e.target.checked },
                    }));
                    setConfigDirty(true);
                  }}
                  className="accent-blue-600"
                />
                <span>公示期达标也发送通知</span>
              </label>
            </div>

            {/* 4. Schedule & Quiet Hours */}
            <div className="app-panel p-3.5 space-y-2.5">
              <div className="font-semibold text-purple-600 dark:text-purple-400">
                4. 调度间隔与静默时段
              </div>
              <div>
                <label className="block app-muted mb-1">扫描间隔（分钟）</label>
                <div className="flex flex-wrap gap-1.5 mb-1.5">
                  {INTERVAL_PRESET_MINUTES.map((mins) => {
                    const active = Math.round(draft.schedule.interval_seconds / 60) === mins;
                    return (
                      <button
                        key={mins}
                        type="button"
                        onClick={() => {
                          setDraft((prev) => ({
                            ...prev,
                            schedule: { ...prev.schedule, interval_seconds: mins * 60 },
                          }));
                          setConfigDirty(true);
                        }}
                        className={`px-2 py-0.5 rounded text-[11px] font-medium border ${
                          active
                            ? 'bg-blue-600 text-white border-blue-600'
                            : 'app-panel app-secondary hover:border-blue-500/40'
                        }`}
                      >
                        {mins}m
                      </button>
                    );
                  })}
                </div>
                <input
                  type="number"
                  min={1}
                  max={1440}
                  value={Math.round(draft.schedule.interval_seconds / 60)}
                  onChange={(e) => {
                    const mins = Math.max(1, Math.min(1440, Number(e.target.value) || 30));
                    setDraft((prev) => ({
                      ...prev,
                      schedule: { ...prev.schedule, interval_seconds: mins * 60 },
                    }));
                    setConfigDirty(true);
                  }}
                  className="app-input w-full py-1 text-xs font-mono"
                />
              </div>

              <div className="space-y-1.5 pt-1">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft.schedule.quiet_hours_enabled}
                    onChange={(e) => {
                      setDraft((prev) => ({
                        ...prev,
                        schedule: { ...prev.schedule, quiet_hours_enabled: e.target.checked },
                      }));
                      setConfigDirty(true);
                    }}
                    className="accent-blue-600"
                  />
                  <span>开启夜间静默时段（定时跳过）</span>
                </label>
                {draft.schedule.quiet_hours_enabled && (
                  <div className="flex items-center gap-1.5">
                    <input
                      type="number"
                      min={0}
                      max={23}
                      value={draft.schedule.quiet_start_hour}
                      onChange={(e) => {
                        setDraft((prev) => ({
                          ...prev,
                          schedule: {
                            ...prev.schedule,
                            quiet_start_hour: Math.max(0, Math.min(23, Number(e.target.value) || 0)),
                          },
                        }));
                        setConfigDirty(true);
                      }}
                      className="app-input w-16 py-1 text-xs font-mono text-center"
                    />
                    <span className="app-muted">点 ~</span>
                    <input
                      type="number"
                      min={0}
                      max={23}
                      value={draft.schedule.quiet_end_hour}
                      onChange={(e) => {
                        setDraft((prev) => ({
                          ...prev,
                          schedule: {
                            ...prev.schedule,
                            quiet_end_hour: Math.max(0, Math.min(23, Number(e.target.value) || 0)),
                          },
                        }));
                        setConfigDirty(true);
                      }}
                      className="app-input w-16 py-1 text-xs font-mono text-center"
                    />
                    <span className="app-muted">点</span>
                  </div>
                )}
              </div>

              <label className="inline-flex items-center gap-1.5 cursor-pointer pt-0.5">
                <input
                  type="checkbox"
                  checked={draft.github_sync.enabled}
                  onChange={(e) => {
                    setDraft((prev) => ({
                      ...prev,
                      github_sync: { ...prev.github_sync, enabled: e.target.checked },
                    }));
                    setConfigDirty(true);
                  }}
                  className="accent-blue-600"
                />
                <span>扫描后自动同步至云端看板</span>
              </label>
            </div>
          </div>
        </div>
      )}

      {/* Filter & Sort Toolbar */}
      <div className="app-card p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          {/* Category Pills */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: '全部', count: counts.byCat.all, activeClass: 'bg-blue-600 text-white border-blue-600' },
                { id: 'item', label: '道具号 · 免解锁', count: counts.byCat.item, activeClass: 'bg-emerald-600 text-white border-emerald-600' },
                { id: 'hybrid', label: '混合号', count: counts.byCat.hybrid, activeClass: 'bg-amber-500 text-slate-950 border-amber-500' },
                { id: 'gold', label: '金币号 · 需解锁', count: counts.byCat.gold, activeClass: 'bg-sky-600 text-white border-sky-600' },
              ] as const
            ).map((pill) => {
              const active = categoryFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setCategoryFilter(pill.id)}
                  className={`px-2.5 py-1 rounded-full text-xs font-semibold border transition-colors ${
                    active ? pill.activeClass : 'app-panel app-secondary hover:border-blue-500/40'
                  }`}
                >
                  {pill.label}{' '}
                  <span className="tabular-nums opacity-80">{pill.count}</span>
                </button>
              );
            })}
          </div>

          {/* Stage Pills */}
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                { id: 'all', label: '全状态', count: counts.byStage.all },
                { id: 'onsale', label: '在售', count: counts.byStage.onsale },
                { id: 'fair_show', label: '公示期', count: counts.byStage.fair_show },
                { id: 'draw', label: '抽签中', count: counts.byStage.draw },
              ] as const
            ).map((st) => {
              const active = stageFilter === st.id;
              return (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => setStageFilter(st.id)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors ${
                    active
                      ? 'bg-slate-800 text-white dark:bg-slate-100 dark:text-slate-950 border-transparent'
                      : 'app-panel app-secondary hover:border-slate-500/40'
                  }`}
                >
                  {st.label} <span className="tabular-nums opacity-75">{st.count}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Second Row: Quick Toggles, Search & Sort */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1 border-t" style={{ borderColor: 'var(--app-border)' }}>
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <span className="inline-flex items-center gap-1 app-muted font-medium">
              <Filter className="h-3.5 w-3.5" />
              快捷筛选:
            </span>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={onlyQualified}
                onChange={(e) => setOnlyQualified(e.target.checked)}
                className="accent-emerald-600"
              />
              <span>仅看达标</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={onlyBargain}
                onChange={(e) => setOnlyBargain(e.target.checked)}
                className="accent-amber-500"
              />
              <span>可还价</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={hideRisks}
                onChange={(e) => setHideRisks(e.target.checked)}
                className="accent-red-500"
              />
              <span>隐藏风控警告</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-48">
              <Search className="h-3.5 w-3.5 app-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜角色名 / 门派 / 编号..."
                className="app-input w-full pl-8 py-1 text-xs"
              />
            </div>

            <div className="relative inline-flex items-center">
              <ArrowUpDown className="h-3.5 w-3.5 app-muted absolute left-2.5 pointer-events-none" />
              <select
                value={sortKey}
                onChange={(e) => setSortKey(e.target.value as SortKey)}
                aria-label="排序方式"
                className="app-input pl-8 pr-3 py-1 text-xs font-medium"
              >
                <option value="total_ratio">综合比例 ↓</option>
                <option value="usable_ratio">免解锁比例 ↓</option>
                <option value="price_asc">售价 ↑</option>
                <option value="newest">最新发现</option>
              </select>
            </div>
          </div>
        </div>
      </div>

      {/* Listings Feed */}
      {loadingInit ? (
        <div className="app-card p-10 flex items-center justify-center gap-2.5 text-sm app-muted">
          <Loader2 className="h-5 w-5 animate-spin text-amber-500" />
          <span>正在加载金币号监控数据...</span>
        </div>
      ) : filteredListings.length === 0 ? (
        <div className="app-card p-10 text-center space-y-2.5">
          <Coins className="h-9 w-9 mx-auto text-amber-500/60" />
          <div className="text-sm font-semibold">
            {listings.length === 0
              ? '暂无金币号扫描结果'
              : '当前筛选条件下没有匹配的角色'}
          </div>
          <p className="text-xs app-muted max-w-md mx-auto leading-relaxed">
            {listings.length === 0
              ? '请先点击右上角「登录 / 刷新藏宝阁」完成一次登录并点击「同步 Cookie」，随后点击「立即扫描」拉取四区·胭脂雪全量金币号与道具号。'
              : '可尝试关闭「仅看达标」或切换分类/状态筛选查看全部已扫描角色。'}
          </p>
          {listings.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setCategoryFilter('all');
                setStageFilter('all');
                setOnlyQualified(false);
                setOnlyBargain(false);
                setHideRisks(false);
                setSearchQuery('');
              }}
              className="app-btn-secondary text-xs mx-auto"
            >
              重置全部筛选条件
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {filteredListings.map((item) => {
            const catMeta = getCategoryBadgeMeta(item.category);
            const stageMeta = getStageBadgeMeta(item.listing_stage);
            const countdown =
              item.listing_stage === 'fair_show'
                ? formatFairShowCountdown(item.fair_show_end_time, nowMs)
                : null;
            const unlockLabel = formatUnlockDate(item.assets.earliest_unlock_ts);
            const hasFrozenGold = item.valuation.frozen_gold > 0;
            const isImporting = importingOrdersn === item.game_ordersn;

            return (
              <article
                key={item.game_ordersn}
                className={`app-card border-l-4 ${catMeta.borderAccent} p-4 space-y-3 transition-colors hover:border-blue-500/40 ${
                  item.valuation.meets_threshold
                    ? 'ring-1 ring-inset ring-emerald-500/25'
                    : ''
                }`}
              >
                {/* Row 1: Identity, Badges, Hero Price & Ratios, Actions */}
                <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                  {/* Left: Classification + Role Meta */}
                  <div className="space-y-1.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {/* Category Badge */}
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold border ${catMeta.badgeClass}`}
                      >
                        {item.category === 'item' ? (
                          <Unlock className="h-3 w-3" />
                        ) : item.category === 'gold' ? (
                          <Lock className="h-3 w-3" />
                        ) : (
                          <Package className="h-3 w-3" />
                        )}
                        {item.category_label || catMeta.label}
                        <span className="opacity-75 font-medium text-[10px]">
                          · {catMeta.subTag}
                        </span>
                      </span>

                      {/* Stage Badge */}
                      <span
                        className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${stageMeta.badgeClass}`}
                      >
                        {item.listing_stage_label || stageMeta.label}
                        {countdown && (
                          <span className="font-mono text-[10px] opacity-90">
                            {countdown}
                          </span>
                        )}
                      </span>

                      {/* Meets Threshold Badge */}
                      {item.valuation.meets_threshold && (
                        <span className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[11px] font-bold bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 border border-emerald-500/40">
                          <CheckCircle2 className="h-3 w-3" />
                          达标 (≥{item.valuation.applied_threshold})
                        </span>
                      )}

                      {/* NEW & Price Drop Badges */}
                      {item.tracking.is_new && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-500 text-slate-950">
                          NEW
                        </span>
                      )}
                      {item.tracking.is_price_drop && item.tracking.price_delta_rmb < 0 && (
                        <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-bold bg-rose-500/20 text-rose-600 dark:text-rose-300 border border-rose-500/35 tabular-nums">
                          <TrendingDown className="h-3 w-3" />
                          降价 ¥{Math.abs(item.tracking.price_delta_rmb).toFixed(0)}
                        </span>
                      )}

                      {item.allow_bargain && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-blue-500/15 text-blue-600 dark:text-blue-300 border border-blue-500/30">
                          可还价
                        </span>
                      )}
                    </div>

                    {/* Role Identity */}
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                      <span className="text-sm font-bold">{item.role_name}</span>
                      <span className="app-secondary font-medium">
                        {item.level}级 · {item.school_name}
                      </span>
                      <span className="app-muted inline-flex items-center gap-1 tabular-nums">
                        <Heart className="h-3 w-3 text-rose-400" />
                        收藏 {item.collect_num}
                      </span>
                      <span className="app-muted font-mono text-[11px]">
                        {item.game_ordersn}
                      </span>
                    </div>
                  </div>

                  {/* Right: Hero Ratios + Price + Action Buttons */}
                  <div className="flex flex-wrap items-center gap-4 shrink-0">
                    {/* Price */}
                    <div className="text-right">
                      <div className="text-[11px] app-muted">售价</div>
                      <div className="text-lg font-bold text-amber-600 dark:text-amber-400 tabular-nums leading-tight">
                        {formatRmb(item.price_rmb)}
                      </div>
                      {item.tracking.previous_price_rmb !== null &&
                        item.tracking.previous_price_rmb !== item.price_rmb && (
                          <div className="text-[10px] app-muted line-through tabular-nums">
                            原 {formatRmb(item.tracking.previous_price_rmb)}
                          </div>
                        )}
                    </div>

                    {/* Total Ratio */}
                    <div className="text-right">
                      <div className="text-[11px] app-muted">综合比例</div>
                      <div
                        className={`text-xl font-extrabold tabular-nums leading-tight ${
                          item.valuation.meets_threshold
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : ''
                        }`}
                      >
                        {item.valuation.total_ratio.toLocaleString('zh-CN', {
                          maximumFractionDigits: 1,
                        })}
                        <span className="text-[11px] font-medium app-muted ml-0.5">
                          金/元
                        </span>
                      </div>
                      <div className="text-[10px] app-muted tabular-nums">
                        免解锁{' '}
                        <strong
                          className={
                            item.valuation.usable_ratio < item.valuation.total_ratio
                              ? 'text-amber-600 dark:text-amber-400'
                              : 'text-emerald-600 dark:text-emerald-400'
                          }
                        >
                          {item.valuation.usable_ratio.toLocaleString('zh-CN', {
                            maximumFractionDigits: 1,
                          })}
                        </strong>{' '}
                        金/元
                      </div>
                    </div>

                    {/* Buttons */}
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleOpenListingCbg(item)}
                        className="app-btn-gold text-xs py-1.5 px-3"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        去藏宝阁
                      </button>
                      <button
                        type="button"
                        disabled={isImporting || !isElectron}
                        onClick={() => void handleImportForDeepCheck(item)}
                        className="app-btn-secondary text-xs py-1.5 px-2.5"
                        title="导入为候选角色并进行装备/修/宝宝深度体检"
                      >
                        {isImporting ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Stethoscope className="h-3.5 w-3.5 text-blue-500" />
                        )}
                        导入深度体检
                      </button>
                    </div>
                  </div>
                </div>

                {/* Row 2: Asset & Gold Liquidity Breakdown Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs">
                  <div className="app-panel px-2.5 py-2">
                    <div className="text-[10px] app-muted">总折算金（税后）</div>
                    <div className="font-bold tabular-nums mt-0.5 text-amber-600 dark:text-amber-400">
                      {formatCompactWan(item.valuation.total_effective_gold)}
                    </div>
                  </div>

                  <div className="app-panel px-2.5 py-2">
                    <div className="text-[10px] app-muted">免解锁可用金</div>
                    <div className="font-bold tabular-nums mt-0.5 text-emerald-600 dark:text-emerald-400">
                      {formatCompactWan(item.valuation.immediately_usable_gold)}
                    </div>
                  </div>

                  <div
                    className={`app-panel px-2.5 py-2 ${
                      hasFrozenGold ? 'border-amber-500/40 bg-amber-500/5' : ''
                    }`}
                  >
                    <div className="text-[10px] app-muted">预计冻结金</div>
                    <div
                      className={`font-bold tabular-nums mt-0.5 ${
                        hasFrozenGold
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'app-muted'
                      }`}
                    >
                      {hasFrozenGold
                        ? formatCompactWan(item.valuation.frozen_gold)
                        : '0（无冻结）'}
                    </div>
                  </div>

                  <div className="app-panel px-2.5 py-2">
                    <div className="text-[10px] app-muted">存量金币</div>
                    <div className="font-bold tabular-nums mt-0.5">
                      {formatCompactWan(item.assets.raw_gold)}
                    </div>
                    {item.assets.raw_gold > 0 && hasFrozenGold && (
                      <div className="text-[10px] app-muted tabular-nums">
                        直用 {formatCompactWan(item.valuation.unfrozen_raw_gold)}
                      </div>
                    )}
                  </div>

                  {/* 神兜兜 */}
                  <div className="app-panel px-2.5 py-2">
                    <div className="flex items-center justify-between text-[10px] app-muted">
                      <span>可交易神兜兜</span>
                      {item.valuation.shendoudou_gold_after_tax > 0 && (
                        <span className="tabular-nums text-emerald-600 dark:text-emerald-400">
                          ≈{formatCompactWan(item.valuation.shendoudou_gold_after_tax)}
                        </span>
                      )}
                    </div>
                    <div className="font-bold tabular-nums mt-0.5 flex flex-wrap items-center gap-1">
                      <span
                        className={
                          item.assets.shendoudou_tradable > 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'app-muted'
                        }
                      >
                        {item.assets.shendoudou_tradable} 个
                      </span>
                      {item.assets.shendoudou_temp_locked > 0 && (
                        <span
                          title={unlockLabel ? `最早解锁: ${unlockLabel}` : '存在临时交易锁'}
                          className="px-1 py-0.2 rounded text-[10px] bg-amber-500/15 text-amber-700 dark:text-amber-300"
                        >
                          锁{item.assets.shendoudou_temp_locked}
                        </span>
                      )}
                      {item.assets.shendoudou_bound > 0 && (
                        <span className="px-1 py-0.2 rounded text-[10px] bg-slate-500/20 app-muted">
                          绑{item.assets.shendoudou_bound}
                        </span>
                      )}
                      {item.assets.shendoudou_timebag > 0 && (
                        <span className="px-1 py-0.2 rounded text-[10px] bg-purple-500/15 text-purple-600 dark:text-purple-300">
                          行囊{item.assets.shendoudou_timebag}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* 宝石锤 */}
                  <div className="app-panel px-2.5 py-2">
                    <div className="flex items-center justify-between text-[10px] app-muted">
                      <span>可交易宝石锤</span>
                      {item.valuation.baoshichui_gold_after_tax > 0 && (
                        <span className="tabular-nums text-emerald-600 dark:text-emerald-400">
                          ≈{formatCompactWan(item.valuation.baoshichui_gold_after_tax)}
                        </span>
                      )}
                    </div>
                    <div className="font-bold tabular-nums mt-0.5 flex flex-wrap items-center gap-1">
                      <span
                        className={
                          item.assets.baoshichui_tradable > 0
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'app-muted'
                        }
                      >
                        {item.assets.baoshichui_tradable} 个
                      </span>
                      {item.assets.baoshichui_temp_locked > 0 && (
                        <span
                          title={unlockLabel ? `最早解锁: ${unlockLabel}` : '存在临时交易锁'}
                          className="px-1 py-0.2 rounded text-[10px] bg-amber-500/15 text-amber-700 dark:text-amber-300"
                        >
                          锁{item.assets.baoshichui_temp_locked}
                        </span>
                      )}
                      {item.assets.baoshichui_bound > 0 && (
                        <span className="px-1 py-0.2 rounded text-[10px] bg-slate-500/20 app-muted">
                          绑{item.assets.baoshichui_bound}
                        </span>
                      )}
                      {item.assets.baoshichui_timebag > 0 && (
                        <span className="px-1 py-0.2 rounded text-[10px] bg-purple-500/15 text-purple-600 dark:text-purple-300">
                          行囊{item.assets.baoshichui_timebag}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {/* Row 3: Risk Warnings Strip (if any) */}
                {(item.risks.has_warning || unlockLabel) && (
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    {item.risks.has_warning && (
                      <div className="inline-flex flex-wrap items-center gap-1.5 rounded-lg border border-red-500/35 bg-red-500/10 px-2.5 py-1 text-red-700 dark:text-red-300">
                        <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                        <span className="font-semibold">风控警告：</span>
                        {item.risks.warnings.length > 0 ? (
                          item.risks.warnings.map((w, idx) => (
                            <span
                              key={idx}
                              className="px-1.5 py-0.2 rounded bg-red-500/15 font-medium"
                            >
                              {w}
                            </span>
                          ))
                        ) : (
                          <span>
                            {item.risks.ban_biding ? '禁止指定竞拍 ' : ''}
                            {item.risks.loan_break ? '借贷违约 ' : ''}
                            {item.risks.trade_credit_desc}
                          </span>
                        )}
                      </div>
                    )}
                    {unlockLabel && (
                      <span className="inline-flex items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-amber-700 dark:text-amber-300">
                        <Clock className="h-3 w-3" />
                        临时锁道具最早解锁：{unlockLabel}
                      </span>
                    )}
                    {!item.risks.has_warning && item.risks.trade_credit_desc && (
                      <span className="inline-flex items-center gap-1 app-muted">
                        <ShieldCheck className="h-3 w-3 text-emerald-500" />
                        交易信用：{item.risks.trade_credit_desc}
                      </span>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {/* Collapsible Live Scan Logs */}
      <div className="app-card overflow-hidden">
        <button
          type="button"
          onClick={() => setLogsOpen((prev) => !prev)}
          className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-semibold hover:bg-slate-500/5"
        >
          <span className="inline-flex items-center gap-2">
            <Terminal className="h-3.5 w-3.5 app-muted" />
            运行日志 ({recentLogs.length})
          </span>
          <span className="inline-flex items-center gap-2">
            {recentLogs.length > 0 && logsOpen && (
              <span
                role="button"
                tabIndex={0}
                onClick={(e) => {
                  e.stopPropagation();
                  void getMhxyApi()?.cbgGold?.clearLogs();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.stopPropagation();
                    void getMhxyApi()?.cbgGold?.clearLogs();
                  }
                }}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded app-panel app-muted hover:text-red-500"
              >
                <Trash2 className="h-3 w-3" />
                清空
              </span>
            )}
            {logsOpen ? (
              <ChevronUp className="h-4 w-4 app-muted" />
            ) : (
              <ChevronDown className="h-4 w-4 app-muted" />
            )}
          </span>
        </button>

        {logsOpen && (
          <div
            className="border-t p-3 max-h-56 overflow-y-auto font-mono text-[11px] space-y-1 bg-slate-950/60"
            style={{ borderColor: 'var(--app-border)' }}
          >
            {recentLogs.length === 0 ? (
              <div className="app-muted">暂无运行日志</div>
            ) : (
              recentLogs.map((entry) => (
                <div key={entry.id} className="flex items-start gap-2 leading-relaxed">
                  <span className="text-slate-500 shrink-0">
                    [{formatLogTime(entry.timestamp)}]
                  </span>
                  <span
                    className={
                      entry.level === 'error'
                        ? 'text-red-400'
                        : entry.level === 'warn'
                          ? 'text-amber-300'
                          : entry.level === 'success'
                            ? 'text-emerald-400'
                            : 'text-slate-300'
                    }
                  >
                    {entry.message}
                  </span>
                </div>
              ))
            )}
          </div>
        )}
      </div>
    </div>
  );
}
