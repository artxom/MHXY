import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Ban,
  BellRing,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  CloudUpload,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  Info,
  Loader2,
  Monitor,
  Play,
  Plus,
  Radar,
  RefreshCw,
  Save,
  Send,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Square,
  Stethoscope,
  Terminal,
  Trash2,
  Users,
  XCircle,
} from 'lucide-react';
import type {
  BarkNotificationLevel,
  InventoryApplyMode,
  InventoryItemPatch,
  InventoryParseResult,
  LearnInventoryTemplateInput,
  LearnInventoryTemplateResult,
  SquadSlotNumber,
  StallCatalogDto,
  StallCategoryName,
  StallChannelDelivery,
  StallInventoryState,
  StallMonitorConfigDto,
  StallMonitorConfigPatch,
  StallMonitorDoctorReport,
  StallMonitorEvent,
  StallMonitorGitHubSyncConfig,
  StallSellableMatch,
} from '@shared/types';
import { getSquadSlotMeta } from '@/assets/squad-backdrops';
import { useApp } from '@/store/AppContext';
import { formatError, getMhxyApi } from '@/store/api';
import { formatDateTime } from '@/store/format';
import { PreviewModeBanner } from '@/components/EmptyStateBanner';
import {
  SquadBackdropLayer,
  type SwitchBannerPayload,
} from '@/components/stall-monitor/SquadBackdropLayer';
import { SquadAccountSwitcherBar } from '@/components/stall-monitor/SquadAccountSwitcherBar';
import { InventoryParseReviewPanel } from '@/components/stall-monitor/InventoryParseReviewPanel';
import { SellableMatchesHero } from '@/components/stall-monitor/SellableMatchesHero';
import { SquadInventoryPanel } from '@/components/stall-monitor/SquadInventoryPanel';
import { VacanciesBoard } from '@/components/stall-monitor/VacanciesBoard';
import '@/components/stall-monitor/stall-hig.css';
import {
  CATEGORY_OPTIONS,
  FALLBACK_STALL_CATALOG,
  adjustInventoryItemLocal,
  applyInventoryItemsLocal,
  clearInventoryLocal,
  createEmptyInventoryState,
  createPreviewInventory,
  createPreviewLatestResult,
  createPreviewStatus,
  createSimulatedParseResult,
  formatCategoryDisplay,
} from '@/components/stall-monitor/previewData';

const ACTIVE_SLOT_STORAGE_KEY = 'mhxy_stall_active_slot';
const INTERVAL_PRESETS = [15, 30, 45, 60] as const;

const BARK_SOUND_PRESETS: Array<{ value: string; label: string }> = [
  { value: 'bell', label: 'bell · 清脆铃声' },
  { value: 'alarm', label: 'alarm · 闹钟强提醒' },
  { value: 'calypso', label: 'calypso · 轻快旋律' },
  { value: 'minuet', label: 'minuet · 柔和提示' },
  { value: 'anticipate', label: 'anticipate · 期待提示' },
  { value: '', label: '留空 · 系统默认' },
];

const BARK_LEVEL_OPTIONS: Array<{ value: BarkNotificationLevel; label: string }> = [
  { value: 'timeSensitive', label: '时效性通知 timeSensitive（推荐）' },
  { value: 'active', label: '普通通知 active' },
  { value: 'passive', label: '静默通知 passive' },
  { value: 'critical', label: '重要警告 critical' },
];

const MACOS_SOUND_PRESETS: Array<{ value: string; label: string }> = [
  { value: 'Glass', label: 'Glass（清脆）' },
  { value: 'Ping', label: 'Ping（短促）' },
  { value: 'Pop', label: 'Pop（气泡）' },
  { value: 'Hero', label: 'Hero（醒目）' },
  { value: '', label: '静音' },
];

function createDefaultGitHubSyncConfig(): StallMonitorGitHubSyncConfig {
  return {
    enabled: false,
    remoteUrl: 'git@github.com:artxom/MHXY.git',
    branch: 'live-data',
    snapshotPath: 'snapshot.json',
    dashboardUrl: 'https://artxom.github.io/MHXY/',
    autoSyncAfterScan: true,
    autoSyncOnInventoryChange: true,
    keepHistory: false,
  };
}

function createDefaultConfig(): StallMonitorConfigDto {
  return {
    configPath: 'tools/stall-monitor/config.json',
    intervalMinutes: 30,
    enabledCategories: ['低级兽诀', '低级内丹', '法宝'],
    includeItems: [],
    excludeItems: ['法宝碎片'],
    notifyOnEmpty: false,
    notifyOnlyWhenInventoryMatches: false,
    restorePreviousApp: true,
    exceptionAlertCooldownMinutes: 120,
    titlePrefix: '梦幻摆摊空位提醒',
    macosNotifyEnabled: true,
    macosSound: 'Glass',
    bark: {
      enabled: true,
      serverUrl: 'https://api.day.app',
      deviceKey: '',
      deviceKeys: [],
      pushUrl: '',
      sound: 'bell',
      group: '梦幻摆摊',
      level: 'timeSensitive',
      url: '',
      attachDashboardUrl: true,
    },
    githubSync: createDefaultGitHubSyncConfig(),
  };
}

function readInitialActiveSlot(): SquadSlotNumber {
  try {
    const raw = Number(localStorage.getItem(ACTIVE_SLOT_STORAGE_KEY));
    if (raw >= 1 && raw <= 5) {
      return raw as SquadSlotNumber;
    }
  } catch {
    // ignore storage access issues
  }
  return 1;
}

const NON_TEXT_INPUT_TYPES = new Set([
  'checkbox',
  'radio',
  'button',
  'submit',
  'reset',
  'file',
  'range',
  'color',
  'image',
]);

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target instanceof HTMLInputElement) {
    const inputType = (target.type || 'text').toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(inputType);
  }
  const tag = target.tagName;
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  return Boolean(target.closest('[contenteditable="true"], [contenteditable=""]'));
}

function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        resolve(reader.result);
      } else {
        reject(new Error('无法读取图片数据'));
      }
    };
    reader.onerror = () => reject(reader.error ?? new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

function splitItemList(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,，\n、]+/)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function extractBarkKeyToken(raw: string): string {
  const text = raw.trim();
  if (!text) return '';
  const urlMatch = text.match(/https?:\/\/[^\s'"]+/i);
  if (urlMatch) {
    try {
      const cleanedUrl = urlMatch[0].replace(/['"),;\\]+$/, '');
      const u = new URL(cleanedUrl);
      const segments = u.pathname.split('/').filter(Boolean);
      if (segments.length > 0 && segments[0].toLowerCase() !== 'push') {
        return segments[0];
      }
      const jsonKeyMatch = text.match(/"device_key"\s*:\s*"([^"]+)"/);
      if (jsonKeyMatch?.[1]) {
        return jsonKeyMatch[1].trim();
      }
    } catch {
      // fall through to raw cleanup
    }
  }
  const stripped = text.replace(/^['"`]+|['"`]+$/g, '').split(/[?#]/)[0];
  const segments = stripped.split('/').filter(Boolean);
  if (segments.length >= 2 && segments[0].includes('.')) {
    return segments[1];
  }
  return segments[0] ?? text;
}

function maskBarkKey(raw: string): string {
  const token = extractBarkKeyToken(raw) || raw.trim();
  if (!token) return '—';
  if (token.length <= 4) return '****';
  if (token.length <= 8) return `${token.slice(0, 2)}••••${token.slice(-2)}`;
  return `${token.slice(0, 4)}••••${token.slice(-4)}`;
}

function formatCountdown(nextRunAt: string | null, nowMs: number): string {
  if (!nextRunAt) return '--:--';
  const targetMs = new Date(nextRunAt).getTime();
  if (Number.isNaN(targetMs)) return '--:--';
  const diffSec = Math.max(0, Math.ceil((targetMs - nowMs) / 1000));
  if (diffSec === 0) return '即将开始';
  const hrs = Math.floor(diffSec / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (hrs > 0) {
    return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  }
  return `${pad(mins)}:${pad(secs)}`;
}

function formatChannelName(channel: string): string {
  if (channel === 'macos') return 'macOS 本地通知';
  if (channel === 'bark') return 'Bark 推送';
  if (channel.startsWith('bark[')) return `Bark ${channel.slice(4)}`;
  return channel;
}

function formatLogTimestamp(raw: string): string {
  if (!raw) return '--:--:--';
  if (/^\d{2}:\d{2}:\d{2}/.test(raw)) return raw.slice(0, 8);
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return d.toLocaleTimeString('zh-CN', {
    hour12: false,
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function getGameClientStatusView(doctor: StallMonitorDoctorReport): {
  label: string;
  detail?: string;
  tone: 'ok' | 'info' | 'warn' | 'error';
} {
  if (!doctor.window.found) {
    return { label: '未检测到客户端', detail: '请先打开《梦幻西游》客户端', tone: 'error' };
  }
  if (doctor.permissions.screenLocked) {
    return { label: '系统已锁屏', detail: '锁屏期间将自动跳过扫描', tone: 'warn' };
  }
  if (doctor.window.onscreen === false) {
    return { label: '窗口已隐藏 / 最小化', detail: '请将游戏窗口还原至桌面', tone: 'warn' };
  }
  const sizeHint =
    doctor.window.width && doctor.window.height
      ? `${doctor.window.width}×${doctor.window.height}`
      : undefined;
  const state = doctor.screen?.state;
  switch (state) {
    case 'stall_ready':
      return {
        label: '已就绪 · 本服摆摊',
        detail: [doctor.screen?.pagination ? `页码 ${doctor.screen.pagination}` : null, sizeHint]
          .filter(Boolean)
          .join(' · '),
        tone: 'ok',
      };
    case 'main_hud':
    case 'main_hud_npc_overlay':
      return {
        label: '主界面 · 自动进入',
        detail: [
          state === 'main_hud_npc_overlay'
            ? '将先关闭对话弹窗'
            : '扫描时自动点击商城进入摆摊',
          sizeHint,
        ]
          .filter(Boolean)
          .join(' · '),
        tone: 'info',
      };
    case 'stall_wrong_scope':
      return {
        label: '摆摊界面 · 自动切回本服',
        detail: sizeHint,
        tone: 'info',
      };
    case 'stall_wrong_top_tab':
      return {
        label: '摆摊界面 · 自动切至购买',
        detail: sizeHint,
        tone: 'info',
      };
    case 'trade_modal_other_tab':
      return {
        label: '交易界面 · 自动切至摆摊',
        detail: sizeHint,
        tone: 'info',
      };
    case 'obstructing_popup':
      return {
        label: '检测到遮挡弹窗 · 自动关闭',
        detail: ['扫描时将先关闭常规弹窗再进入摆摊', sizeHint].filter(Boolean).join(' · '),
        tone: 'info',
      };
    case 'unsafe_verification':
      return {
        label: '检测到验证界面 · 需人工处理',
        detail: ['安全/人机验证不会自动点击', sizeHint].filter(Boolean).join(' · '),
        tone: 'warn',
      };
    case 'unsafe_login_disconnect':
      return {
        label: '登录/断线/维护界面 · 已暂停',
        detail: ['请先恢复游戏在线状态', sizeHint].filter(Boolean).join(' · '),
        tone: 'warn',
      };
    case 'unsafe_combat':
      return {
        label: '角色处于战斗中 · 已暂停',
        detail: ['战斗结束后可正常扫描', sizeHint].filter(Boolean).join(' · '),
        tone: 'warn',
      };
    case 'unsafe_confirm_payment':
      return {
        label: '检测到确认/消费弹窗 · 已暂停',
        detail: ['为避免误操作不会自动点击', sizeHint].filter(Boolean).join(' · '),
        tone: 'warn',
      };
    default:
      return {
        label: doctor.permissions.screenRecording
          ? '客户端已运行 · 画面待确认'
          : '已检测到客户端',
        detail: [state && state !== 'unknown' ? state : null, sizeHint]
          .filter(Boolean)
          .join(' · '),
        tone: 'warn',
      };
  }
}

export function StallMonitorPage() {
  const {
    isElectron,
    theme,
    stallMonitorStatus,
    stallMonitorLatest,
    refreshStallMonitor,
    setStallMonitorStatusLocal,
    setStallMonitorLatestLocal,
    notify,
  } = useApp();

  // --------------------------------------------------------------------------
  // 5-Account Active Slot + Hotkey Switch Banner State
  // --------------------------------------------------------------------------
  const [activeSlot, setActiveSlot] = useState<SquadSlotNumber>(() =>
    readInitialActiveSlot(),
  );
  const [switchBanner, setSwitchBanner] = useState<SwitchBannerPayload | null>(null);
  const bannerTimerRef = useRef<number | null>(null);

  const selectSquadSlot = useCallback(
    (slot: SquadSlotNumber, triggerBanner = true) => {
      setActiveSlot(slot);
      try {
        localStorage.setItem(ACTIVE_SLOT_STORAGE_KEY, String(slot));
      } catch {
        // ignore
      }
      if (triggerBanner) {
        if (bannerTimerRef.current !== null) {
          window.clearTimeout(bannerTimerRef.current);
        }
        setSwitchBanner({ id: Date.now() + Math.random(), slot });
        bannerTimerRef.current = window.setTimeout(() => {
          setSwitchBanner(null);
          bannerTimerRef.current = null;
        }, 2500);
      }
    },
    [],
  );

  useEffect(() => {
    return () => {
      if (bannerTimerRef.current !== null) {
        window.clearTimeout(bannerTimerRef.current);
      }
    };
  }, []);

  // Zero-input-box global 1-5 hotkey listener
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.isComposing) return;
      if (isEditableEventTarget(e.target)) return;
      if (e.key >= '1' && e.key <= '5') {
        e.preventDefault();
        selectSquadSlot(Number(e.key) as SquadSlotNumber, true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectSquadSlot]);

  // --------------------------------------------------------------------------
  // Inventory, Catalog & Preview Mode State
  // --------------------------------------------------------------------------
  const [inventory, setInventory] = useState<StallInventoryState>(() =>
    isElectron ? createEmptyInventoryState() : createPreviewInventory(),
  );
  const [catalog, setCatalog] = useState<StallCatalogDto>(FALLBACK_STALL_CATALOG);
  const [sellableOverride, setSellableOverride] = useState<StallSellableMatch[] | null>(
    null,
  );
  const [previewStatus] = useState(() => createPreviewStatus());
  const [busyDecrementKey, setBusyDecrementKey] = useState<string | null>(null);

  // Screenshot paste/upload & interactive parse review state
  const [categoryHint, setCategoryHint] = useState<'auto' | StallCategoryName>('auto');
  const [includeBag, setIncludeBag] = useState(false);
  const [parsingScreenshot, setParsingScreenshot] = useState(false);
  const [parseResult, setParseResult] = useState<InventoryParseResult | null>(null);
  const [parseSourceDataUrl, setParseSourceDataUrl] = useState<string | null>(null);
  const [committingParse, setCommittingParse] = useState(false);
  const reviewAnchorRef = useRef<HTMLDivElement | null>(null);

  // Whenever authoritative latest result refreshes in Electron, reset live sellable override
  useEffect(() => {
    if (isElectron) {
      setSellableOverride(null);
    }
  }, [isElectron, stallMonitorLatest]);

  // Derived effective status, latest, and sellableMatches (seamlessly handles Electron & Preview!)
  const effectiveStatus = isElectron ? stallMonitorStatus : previewStatus;
  const effectiveLatest = useMemo(() => {
    if (isElectron) return stallMonitorLatest;
    return createPreviewLatestResult(inventory);
  }, [inventory, isElectron, stallMonitorLatest]);

  const effectiveSellableMatches: StallSellableMatch[] = useMemo(() => {
    if (!isElectron) {
      return effectiveLatest?.sellableMatches ?? [];
    }
    return sellableOverride ?? stallMonitorLatest?.sellableMatches ?? [];
  }, [effectiveLatest, isElectron, sellableOverride, stallMonitorLatest]);

  // --------------------------------------------------------------------------
  // Config & Monitor Controls State (existing features 100% preserved)
  // --------------------------------------------------------------------------
  const [draft, setDraft] = useState<StallMonitorConfigDto>(() => createDefaultConfig());
  const [includeText, setIncludeText] = useState('');
  const [excludeText, setExcludeText] = useState('法宝碎片');
  const [loadingConfig, setLoadingConfig] = useState(isElectron);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  // Bark input helpers
  const [showPrimaryKey, setShowPrimaryKey] = useState(false);
  const [newFriendKey, setNewFriendKey] = useState('');
  const [revealedFriendIdx, setRevealedFriendIdx] = useState<number | null>(null);

  // Controls & actions state
  const [runImmediately, setRunImmediately] = useState(true);
  const [togglingPolling, setTogglingPolling] = useState(false);
  const [triggeringScan, setTriggeringScan] = useState(false);
  const [stoppingScan, setStoppingScan] = useState(false);
  const [runningDoctor, setRunningDoctor] = useState(false);
  const [doctorReport, setDoctorReport] = useState<StallMonitorDoctorReport | null>(null);
  const [testingNotify, setTestingNotify] = useState(false);
  const [testNotifyResults, setTestNotifyResults] = useState<StallChannelDelivery[] | null>(
    null,
  );
  const [syncingGitHubManual, setSyncingGitHubManual] = useState(false);
  const [clearingLogs, setClearingLogs] = useState(false);

  // Log terminal auto-scroll
  const [autoScrollLogs, setAutoScrollLogs] = useState(true);
  const logContainerRef = useRef<HTMLDivElement | null>(null);

  // Live 1-second ticking clock when polling countdown is active
  const [nowMs, setNowMs] = useState(() => Date.now());
  const isSupported = effectiveStatus ? effectiveStatus.supported : true;
  const isScanning = Boolean(effectiveStatus?.scanning);
  const isPolling = Boolean(effectiveStatus?.pollingActive);

  useEffect(() => {
    if (!isPolling || isScanning || !effectiveStatus?.nextRunAt) return;
    setNowMs(Date.now());
    const timer = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isPolling, isScanning, effectiveStatus?.nextRunAt]);

  const applyLoadedConfig = useCallback((cfg: StallMonitorConfigDto) => {
    const cloned = structuredClone(cfg);
    setDraft({
      ...cloned,
      notifyOnlyWhenInventoryMatches: Boolean(cloned.notifyOnlyWhenInventoryMatches),
      bark: {
        ...cloned.bark,
        url: cloned.bark.url ?? '',
        attachDashboardUrl: cloned.bark.attachDashboardUrl ?? true,
      },
      githubSync: {
        ...createDefaultGitHubSyncConfig(),
        ...(cloned.githubSync ?? {}),
      },
    });
    setIncludeText(cfg.includeItems.join(', '));
    setExcludeText(cfg.excludeItems.join(', '));
    setDirty(false);
  }, []);

  const runDoctorCheck = useCallback(
    async (silentOnInit = false) => {
      const api = getMhxyApi();
      if (!api?.stallMonitor) {
        if (!silentOnInit) notify('warning', '预览模式无法执行环境体检');
        return;
      }
      setRunningDoctor(true);
      try {
        const report = await api.stallMonitor.doctor();
        setDoctorReport(report);
        if (!silentOnInit) {
          if (!report.supported) {
            notify('info', `当前平台 (${report.platform}) 不支持 macOS 客户端自动化扫描`);
          } else if (report.ok) {
            notify(
              'success',
              '环境体检通过',
              `已启用渠道：${report.enabledChannels.join(', ') || '无'}`,
            );
          } else {
            notify(
              'warning',
              '环境体检发现待处理项',
              report.error ||
                (!report.permissions.screenRecording || !report.permissions.accessibility
                  ? '请先授予 macOS 录屏与辅助功能权限'
                  : '请确认梦幻西游客户端状态'),
            );
          }
        }
      } catch (err) {
        if (!silentOnInit) {
          notify('error', '环境体检执行失败', formatError(err));
        }
      } finally {
        setRunningDoctor(false);
      }
    },
    [notify],
  );

  // Load config, inventory, catalog, monitor status/latest, and silent doctor on mount
  useEffect(() => {
    const api = getMhxyApi();
    if (!api?.stallMonitor) {
      setLoadingConfig(false);
      return;
    }
    let cancelled = false;
    setLoadingConfig(true);
    void (async () => {
      try {
        const [cfgRes, invRes, catRes] = await Promise.allSettled([
          api.stallMonitor.getConfig(),
          api.stallMonitor.getInventory(),
          api.stallMonitor.getCatalog(),
          refreshStallMonitor(),
        ]);
        if (cancelled) return;

        if (cfgRes.status === 'fulfilled') {
          applyLoadedConfig(cfgRes.value);
        } else {
          notify('error', '读取摆摊监控配置失败', formatError(cfgRes.reason));
        }

        if (invRes.status === 'fulfilled') {
          setInventory(invRes.value);
        } else {
          notify('warning', '读取五开仓库库存失败', formatError(invRes.reason));
        }

        if (catRes.status === 'fulfilled' && catRes.value.categories.length > 0) {
          setCatalog(catRes.value);
        }
      } finally {
        if (!cancelled) setLoadingConfig(false);
      }
      if (!cancelled) {
        void runDoctorCheck(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [applyLoadedConfig, notify, refreshStallMonitor, runDoctorCheck]);

  // Subscribe to `inventory_changed` push events for instant cross-view sync
  useEffect(() => {
    const api = getMhxyApi();
    if (!api?.stallMonitor) return;
    const unsub = api.stallMonitor.onEvent((event: StallMonitorEvent) => {
      if (event.type === 'inventory_changed') {
        setInventory(event.inventory);
        setSellableOverride(event.sellableMatches);
      }
    });
    return () => unsub();
  }, []);

  // Auto-scroll terminal logs when new entries stream in
  const logs = effectiveStatus?.recentLogs ?? [];
  useEffect(() => {
    if (!autoScrollLogs) return;
    const el = logContainerRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [logs.length, autoScrollLogs]);

  // --------------------------------------------------------------------------
  // Screenshot Paste / Drag-Drop / File Parse + Icon Learning + Commit
  // --------------------------------------------------------------------------
  const parseImageDataUrl = useCallback(
    async (imageDataUrl: string, source: 'clipboard' | 'drop' | 'file' | 'simulate') => {
      if (parsingScreenshot) return;
      setParsingScreenshot(true);
      setParseSourceDataUrl(source === 'simulate' ? null : imageDataUrl);
      try {
        const api = getMhxyApi();
        let result: InventoryParseResult;
        if (!api?.stallMonitor) {
          await new Promise((r) => window.setTimeout(r, 260));
          result = createSimulatedParseResult(imageDataUrl, categoryHint, includeBag);
        } else {
          result = await api.stallMonitor.parseInventoryScreenshot({
            imageDataUrl,
            categoryHint,
            includeBag,
          });
        }

        setParseResult(result);
        window.setTimeout(() => {
          reviewAnchorRef.current?.scrollIntoView({
            behavior: 'smooth',
            block: 'nearest',
          });
        }, 60);

        if (!result.ok) {
          notify('error', '仓库截图识别失败', result.error || '未能识别仓库格子');
        } else {
          const needCnt = result.cells.filter((c) => c.needsReview).length;
          const slotMeta = getSquadSlotMeta(activeSlot);
          notify(
            needCnt > 0 ? 'info' : 'success',
            `截图识别完成（目标：${slotMeta.shortBadge}）`,
            `自动命中 ${result.stats.matchedCells} 格${
              needCnt > 0 ? ` · ${needCnt} 格待人工核对` : ''
            }`,
          );
        }
      } catch (err) {
        notify('error', '解析仓库截图失败', formatError(err));
      } finally {
        setParsingScreenshot(false);
      }
    },
    [activeSlot, categoryHint, includeBag, notify, parsingScreenshot],
  );

  const handleImageFileSelected = useCallback(
    async (file: File, source: 'file' | 'drop') => {
      try {
        const dataUrl = await readFileAsDataUrl(file);
        await parseImageDataUrl(dataUrl, source);
      } catch (err) {
        notify('error', '读取截图文件失败', formatError(err));
      }
    },
    [notify, parseImageDataUrl],
  );

  // Global window paste listener (zero-friction ⌘V / Ctrl+V image capture)
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const clipboard = e.clipboardData;
      if (!clipboard) return;

      let imageBlob: File | null = null;
      if (clipboard.items) {
        for (const item of Array.from(clipboard.items)) {
          if (item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (file) {
              imageBlob = file;
              break;
            }
          }
        }
      }
      if (!imageBlob && clipboard.files) {
        for (const file of Array.from(clipboard.files)) {
          if (file.type.startsWith('image/')) {
            imageBlob = file;
            break;
          }
        }
      }

      // If clipboard only contains text, never interfere with normal form inputs
      if (!imageBlob) return;

      e.preventDefault();
      void readFileAsDataUrl(imageBlob)
        .then((dataUrl) => parseImageDataUrl(dataUrl, 'clipboard'))
        .catch((err) => notify('error', '读取剪贴板图片失败', formatError(err)));
    };

    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [notify, parseImageDataUrl]);

  const handleLearnTemplate = useCallback(
    async (
      input: LearnInventoryTemplateInput,
    ): Promise<LearnInventoryTemplateResult> => {
      const api = getMhxyApi();
      if (!api?.stallMonitor) {
        notify(
          'success',
          `[预览模式] 已学习「${input.itemName}」图标模板`,
          '桌面端将持久保存至自定义模板库',
        );
        return {
          ok: true,
          category: input.category,
          itemName: input.itemName,
          templateCount: 1,
        };
      }
      try {
        const res = await api.stallMonitor.learnInventoryTemplate(input);
        if (res.ok) {
          notify(
            'success',
            `已记住「${input.itemName}」图标模板`,
            res.templateCount !== undefined
              ? `当前该物品累计 ${res.templateCount} 个模板`
              : undefined,
          );
        } else {
          notify('warning', '图标模板学习失败', res.error || '请检查环境配置');
        }
        return res;
      } catch (err) {
        const msg = formatError(err);
        notify('error', '学习图标模板异常', msg);
        return { ok: false, error: msg };
      }
    },
    [notify],
  );

  const handleCommitParsedInventory = useCallback(
    async (
      mode: InventoryApplyMode,
      category: StallCategoryName | undefined,
      items: InventoryItemPatch[],
    ) => {
      const meta = getSquadSlotMeta(activeSlot);
      setCommittingParse(true);
      try {
        const api = getMhxyApi();
        if (!api?.stallMonitor) {
          setInventory((prev) =>
            applyInventoryItemsLocal(prev, {
              slot: activeSlot,
              mode,
              category,
              items,
            }),
          );
        } else {
          const updated = await api.stallMonitor.applyInventoryItems({
            slot: activeSlot,
            mode,
            category,
            items,
          });
          setInventory(updated);
        }

        const totalUnits = items.reduce((s, i) => s + i.quantity, 0);
        notify(
          'success',
          mode === 'replace_category' && category
            ? `已覆盖「${meta.shortBadge}」的${formatCategoryDisplay(category)}库存`
            : `已追加录入至「${meta.shortBadge}」库存`,
          `写入 ${items.length} 种物品 · 共 ${totalUnits} 件`,
        );
        setParseResult(null);
        setParseSourceDataUrl(null);
      } catch (err) {
        notify('error', '写入库存失败', formatError(err));
      } finally {
        setCommittingParse(false);
      }
    },
    [activeSlot, notify],
  );

  // --------------------------------------------------------------------------
  // Inventory Mutations (Quick "-1 已上架", +1/-1, Delete, Manual Add, Clear)
  // --------------------------------------------------------------------------
  const handleAdjustInventoryItem = useCallback(
    async (
      slot: SquadSlotNumber,
      category: StallCategoryName,
      itemName: string,
      delta: number,
      options?: { toastLabel?: string },
    ) => {
      const chipKey = `${slot}|${category}|${itemName}`;
      setBusyDecrementKey(chipKey);
      try {
        const api = getMhxyApi();
        if (!api?.stallMonitor) {
          setInventory((prev) =>
            adjustInventoryItemLocal(prev, { slot, category, itemName, delta }),
          );
        } else {
          const updated = await api.stallMonitor.adjustInventoryItem({
            slot,
            category,
            itemName,
            delta,
          });
          setInventory(updated);
        }

        if (options?.toastLabel) {
          const meta = getSquadSlotMeta(slot);
          notify(
            'success',
            options.toastLabel,
            `${meta.shortBadge} · ${itemName} (${delta > 0 ? `+${delta}` : delta})`,
          );
        }
      } catch (err) {
        notify('error', '更新库存数量失败', formatError(err));
      } finally {
        setBusyDecrementKey(null);
      }
    },
    [notify],
  );

  const handleDecrementHolderListed = useCallback(
    (slot: SquadSlotNumber, category: StallCategoryName, itemName: string) => {
      void handleAdjustInventoryItem(slot, category, itemName, -1, {
        toastLabel: '已扣减 1 件已上架库存',
      });
    },
    [handleAdjustInventoryItem],
  );

  const handleDeleteInventoryItem = useCallback(
    async (
      slot: SquadSlotNumber,
      category: StallCategoryName,
      itemName: string,
    ) => {
      try {
        const api = getMhxyApi();
        if (!api?.stallMonitor) {
          setInventory((prev) =>
            adjustInventoryItemLocal(prev, {
              slot,
              category,
              itemName,
              quantity: 0,
            }),
          );
        } else {
          const updated = await api.stallMonitor.adjustInventoryItem({
            slot,
            category,
            itemName,
            quantity: 0,
          });
          setInventory(updated);
        }
        const meta = getSquadSlotMeta(slot);
        notify('info', `已移除「${meta.shortBadge}」的 ${itemName}`);
      } catch (err) {
        notify('error', '删除库存物品失败', formatError(err));
      }
    },
    [notify],
  );

  const handleManualAddItem = useCallback(
    async (
      slot: SquadSlotNumber,
      category: StallCategoryName,
      itemName: string,
      quantity: number,
    ) => {
      try {
        const api = getMhxyApi();
        if (!api?.stallMonitor) {
          setInventory((prev) =>
            applyInventoryItemsLocal(prev, {
              slot,
              mode: 'merge',
              items: [{ category, itemName, quantity }],
            }),
          );
        } else {
          const updated = await api.stallMonitor.applyInventoryItems({
            slot,
            mode: 'merge',
            items: [{ category, itemName, quantity }],
          });
          setInventory(updated);
        }
        const meta = getSquadSlotMeta(slot);
        notify(
          'success',
          `已手动录入至「${meta.shortBadge}」`,
          `${itemName} × ${quantity}`,
        );
      } catch (err) {
        notify('error', '手动录入物品失败', formatError(err));
      }
    },
    [notify],
  );

  const handleClearInventory = useCallback(
    async (slot: SquadSlotNumber, category?: StallCategoryName) => {
      try {
        const api = getMhxyApi();
        if (!api?.stallMonitor) {
          setInventory((prev) => clearInventoryLocal(prev, { slot, category }));
        } else {
          const updated = await api.stallMonitor.clearInventory({ slot, category });
          setInventory(updated);
        }
        const meta = getSquadSlotMeta(slot);
        notify(
          'info',
          category
            ? `已清空「${meta.shortBadge}」的${formatCategoryDisplay(category)}库存`
            : `已清空「${meta.shortBadge}」全部库存`,
        );
      } catch (err) {
        notify('error', '清空库存失败', formatError(err));
      }
    },
    [notify],
  );

  // --------------------------------------------------------------------------
  // Config Update & Monitor Actions (existing flows preserved + new toggle)
  // --------------------------------------------------------------------------
  const patchDraft = (patch: Partial<StallMonitorConfigDto>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setDirty(true);
  };

  const patchBark = (patch: Partial<StallMonitorConfigDto['bark']>) => {
    setDraft((prev) => ({
      ...prev,
      bark: { ...prev.bark, ...patch },
    }));
    setDirty(true);
  };

  const patchGitHubSync = (patch: Partial<StallMonitorGitHubSyncConfig>) => {
    setDraft((prev) => ({
      ...prev,
      githubSync: {
        ...(prev.githubSync ?? createDefaultGitHubSyncConfig()),
        ...patch,
      },
    }));
    setDirty(true);
  };

  const toggleCategory = (cat: StallCategoryName) => {
    setDraft((prev) => {
      const exists = prev.enabledCategories.includes(cat);
      if (exists && prev.enabledCategories.length <= 1) {
        notify('warning', '请至少保留一个监控分类');
        return prev;
      }
      const next = exists
        ? prev.enabledCategories.filter((c) => c !== cat)
        : [...prev.enabledCategories, cat];
      const ordered = CATEGORY_OPTIONS.map((o) => o.value).filter((v) =>
        next.includes(v),
      );
      setDirty(true);
      return { ...prev, enabledCategories: ordered };
    });
  };

  const handleAddFriendKey = () => {
    const trimmed = newFriendKey.trim();
    if (!trimmed) return;
    const candidateToken = extractBarkKeyToken(trimmed);
    const primaryToken = extractBarkKeyToken(draft.bark.deviceKey);
    const existingTokens = draft.bark.deviceKeys.map((k) => extractBarkKeyToken(k));

    if (
      (primaryToken && candidateToken === primaryToken) ||
      draft.bark.deviceKey.trim() === trimmed
    ) {
      notify('warning', '该设备 Key 已配置为主设备，无需重复添加');
      return;
    }
    if (
      draft.bark.deviceKeys.includes(trimmed) ||
      (candidateToken && existingTokens.includes(candidateToken))
    ) {
      notify('warning', '该好友设备已在列表中');
      return;
    }

    patchBark({ deviceKeys: [...draft.bark.deviceKeys, trimmed] });
    setNewFriendKey('');
  };

  const handleRemoveFriendKey = (index: number) => {
    patchBark({
      deviceKeys: draft.bark.deviceKeys.filter((_, idx) => idx !== index),
    });
    if (revealedFriendIdx === index) {
      setRevealedFriendIdx(null);
    } else if (revealedFriendIdx !== null && revealedFriendIdx > index) {
      setRevealedFriendIdx(revealedFriendIdx - 1);
    }
  };

  const saveCurrentConfig = useCallback(
    async (options?: {
      silentSuccessToast?: boolean;
    }): Promise<StallMonitorConfigDto | null> => {
      const api = getMhxyApi();
      if (!api?.stallMonitor) {
        setDirty(false);
        notify('info', '预览模式已暂存表单改动（不会写入磁盘）');
        return draft;
      }

      if (draft.enabledCategories.length === 0) {
        notify('warning', '请至少选择一个监控分类');
        return null;
      }

      const clampedInterval = Math.min(
        1440,
        Math.max(1, Math.round(Number(draft.intervalMinutes) || 30)),
      );
      const clampedCooldown = Math.min(
        1440,
        Math.max(1, Math.round(Number(draft.exceptionAlertCooldownMinutes) || 120)),
      );

      const patch: StallMonitorConfigPatch = {
        intervalMinutes: clampedInterval,
        enabledCategories: draft.enabledCategories,
        includeItems: splitItemList(includeText),
        excludeItems: splitItemList(excludeText),
        notifyOnEmpty: draft.notifyOnEmpty,
        notifyOnlyWhenInventoryMatches: Boolean(draft.notifyOnlyWhenInventoryMatches),
        restorePreviousApp: draft.restorePreviousApp,
        exceptionAlertCooldownMinutes: clampedCooldown,
        titlePrefix: draft.titlePrefix.trim() || '梦幻摆摊空位提醒',
        macosNotifyEnabled: draft.macosNotifyEnabled,
        macosSound: draft.macosSound,
        bark: {
          enabled: draft.bark.enabled,
          serverUrl: draft.bark.serverUrl.trim() || 'https://api.day.app',
          deviceKey: draft.bark.deviceKey.trim(),
          deviceKeys: draft.bark.deviceKeys.map((k) => k.trim()).filter(Boolean),
          pushUrl: draft.bark.pushUrl.trim(),
          sound: draft.bark.sound,
          group: draft.bark.group.trim() || '梦幻摆摊',
          level: draft.bark.level,
          url: (draft.bark.url ?? '').trim(),
          attachDashboardUrl: draft.bark.attachDashboardUrl ?? true,
        },
        githubSync: {
          enabled: Boolean(draft.githubSync?.enabled),
          remoteUrl: (draft.githubSync?.remoteUrl ?? '').trim(),
          branch: (draft.githubSync?.branch ?? 'live-data').trim() || 'live-data',
          snapshotPath:
            (draft.githubSync?.snapshotPath ?? 'snapshot.json').trim() ||
            'snapshot.json',
          dashboardUrl: (draft.githubSync?.dashboardUrl ?? '').trim(),
          autoSyncAfterScan: draft.githubSync?.autoSyncAfterScan ?? true,
          autoSyncOnInventoryChange:
            draft.githubSync?.autoSyncOnInventoryChange ?? true,
          keepHistory: Boolean(draft.githubSync?.keepHistory),
        },
      };

      setSaving(true);
      try {
        const saved = await api.stallMonitor.saveConfig(patch);
        applyLoadedConfig(saved);
        const latestStatus = await api.stallMonitor.getStatus();
        setStallMonitorStatusLocal(latestStatus);
        if (!options?.silentSuccessToast) {
          notify('success', '摆摊监控配置已保存', saved.configPath);
        }
        return saved;
      } catch (err) {
        notify('error', '保存摆摊监控配置失败', formatError(err));
        return null;
      } finally {
        setSaving(false);
      }
    },
    [
      applyLoadedConfig,
      draft,
      excludeText,
      includeText,
      notify,
      setStallMonitorStatusLocal,
    ],
  );

  const handleTestNotify = async () => {
    const api = getMhxyApi();
    if (!api?.stallMonitor) {
      notify('warning', '预览模式无法发送测试推送');
      return;
    }
    setTestingNotify(true);
    try {
      if (dirty) {
        const saved = await saveCurrentConfig({ silentSuccessToast: true });
        if (!saved) return;
        notify('info', '已先自动保存最新配置，正在发送测试推送…');
      }
      const results = await api.stallMonitor.testNotify();
      setTestNotifyResults(results);
      const okCount = results.filter((r) => r.ok).length;
      const failCount = results.length - okCount;
      if (results.length === 0) {
        notify('warning', '未检测到已启用的通知渠道', '请先启用 Bark 推送或 macOS 本地通知');
      } else if (failCount === 0) {
        notify('success', `测试推送全部发送成功 (${okCount}/${results.length})`);
      } else if (okCount > 0) {
        notify(
          'warning',
          `测试推送部分成功 (${okCount}/${results.length})`,
          '请查看下方各渠道状态',
        );
      } else {
        notify(
          'error',
          '测试推送全部失败',
          results[0]?.error || '请检查 Bark Key 与网络连通性',
        );
      }
    } catch (err) {
      notify('error', '测试推送调用失败', formatError(err));
    } finally {
      setTestingNotify(false);
    }
  };

  const handleTogglePolling = async () => {
    const api = getMhxyApi();
    if (!api?.stallMonitor) {
      notify('warning', '预览模式无法启动本地巡检');
      return;
    }
    setTogglingPolling(true);
    try {
      if (isPolling) {
        const nextStatus = await api.stallMonitor.stopPolling();
        setStallMonitorStatusLocal(nextStatus);
        notify('info', '已停止定时轮询');
      } else {
        let interval = Math.min(
          1440,
          Math.max(1, Math.round(Number(draft.intervalMinutes) || 30)),
        );
        if (dirty) {
          const saved = await saveCurrentConfig({ silentSuccessToast: true });
          if (!saved) return;
          interval = saved.intervalMinutes;
        }
        const nextStatus = await api.stallMonitor.startPolling({
          intervalMinutes: interval,
          runImmediately,
        });
        setStallMonitorStatusLocal(nextStatus);
        notify(
          'success',
          `已开启定时轮询（每 ${nextStatus.intervalMinutes} 分钟）`,
          runImmediately ? '将立即执行首轮全量扫描' : '将在倒计时结束后自动扫描',
        );
      }
    } catch (err) {
      notify('error', isPolling ? '停止轮询失败' : '启动定时轮询失败', formatError(err));
    } finally {
      setTogglingPolling(false);
    }
  };

  const handleScanNow = async () => {
    const api = getMhxyApi();
    if (!api?.stallMonitor) {
      notify('warning', '预览模式无法执行扫描');
      return;
    }
    setTriggeringScan(true);
    try {
      if (dirty) {
        const saved = await saveCurrentConfig({ silentSuccessToast: true });
        if (!saved) return;
      }
      const result = await api.stallMonitor.scanNow();
      setStallMonitorLatestLocal(result);
    } catch (err) {
      notify('error', '触发即刻检查失败', formatError(err));
    } finally {
      setTriggeringScan(false);
    }
  };

  const handleStopScan = async () => {
    const api = getMhxyApi();
    if (!api?.stallMonitor) return;
    setStoppingScan(true);
    try {
      const nextStatus = await api.stallMonitor.stopScan();
      setStallMonitorStatusLocal(nextStatus);
      notify('info', '已发送终止本次扫描指令');
    } catch (err) {
      notify('error', '终止扫描失败', formatError(err));
    } finally {
      setStoppingScan(false);
    }
  };

  const handleClearLogs = async () => {
    const api = getMhxyApi();
    if (!api?.stallMonitor) return;
    setClearingLogs(true);
    try {
      const nextStatus = await api.stallMonitor.clearLogs();
      setStallMonitorStatusLocal(nextStatus);
    } catch (err) {
      notify('error', '清空日志失败', formatError(err));
    } finally {
      setClearingLogs(false);
    }
  };

  const handleOpenPrivacy = async (pane: 'screen_recording' | 'accessibility') => {
    const api = getMhxyApi();
    if (!api?.stallMonitor) return;
    try {
      await api.stallMonitor.openPrivacySettings(pane);
    } catch (err) {
      notify('error', '打开系统设置失败', formatError(err));
    }
  };

  const handleRefreshAll = async () => {
    const api = getMhxyApi();
    if (!api?.stallMonitor) return;
    await Promise.allSettled([
      refreshStallMonitor(),
      api.stallMonitor.getInventory().then((inv) => setInventory(inv)),
    ]);
  };

  const handleSyncGitHub = async () => {
    const api = getMhxyApi();
    if (!api?.stallMonitor) {
      notify('warning', '预览模式无法推送数据到 GitHub');
      return;
    }
    setSyncingGitHubManual(true);
    try {
      if (dirty) {
        const saved = await saveCurrentConfig({ silentSuccessToast: true });
        if (!saved) return;
      }
      const res = await api.stallMonitor.syncGitHub({ source: 'manual' });
      if (res.lastOk) {
        const sizeHint =
          res.payloadBytes !== null
            ? `${(res.payloadBytes / 1024).toFixed(1)} KB`
            : '';
        notify(
          'success',
          '已同步到 GitHub 实时看板',
          `分支 ${res.branch}${res.commitSha ? ` (${res.commitSha})` : ''}${sizeHint ? ` · ${sizeHint}` : ''}`,
        );
      } else {
        notify(
          'error',
          'GitHub 同步失败',
          res.lastError || '请检查 Git 仓库地址与本机 SSH 权限',
        );
      }
    } catch (err) {
      notify('error', 'GitHub 同步调用失败', formatError(err));
    } finally {
      setSyncingGitHubManual(false);
    }
  };

  const handleOpenDashboard = async () => {
    const url = (
      effectiveStatus?.githubSync?.dashboardUrl ||
      draft.githubSync?.dashboardUrl ||
      ''
    ).trim();
    if (!url) {
      notify('warning', '尚未配置在线看板地址');
      return;
    }
    const api = getMhxyApi();
    if (api?.app) {
      try {
        await api.app.openExternal(url);
      } catch (err) {
        notify('error', '打开在线看板失败', formatError(err));
      }
    } else {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const ghSyncDraft = draft.githubSync ?? createDefaultGitHubSyncConfig();
  const ghSyncLive = effectiveStatus?.githubSync;
  const isGitHubSyncing = Boolean(syncingGitHubManual || ghSyncLive?.syncing);
  const resolvedDashboardUrl = (
    ghSyncLive?.dashboardUrl ||
    ghSyncDraft.dashboardUrl ||
    ''
  ).trim();

  const barkDeviceCount =
    (draft.bark.deviceKey.trim() ? 1 : 0) +
    draft.bark.deviceKeys.filter((k) => k.trim()).length;

  const soundPresetExists = BARK_SOUND_PRESETS.some((s) => s.value === draft.bark.sound);
  const macosSoundPresetExists = MACOS_SOUND_PRESETS.some(
    (s) => s.value === draft.macosSound,
  );
  const clientView = doctorReport ? getGameClientStatusView(doctorReport) : null;
  const countdownText = formatCountdown(effectiveStatus?.nextRunAt ?? null, nowMs);
  const controlsDisabled = !isElectron || !isSupported;
  const activeSlotMeta = getSquadSlotMeta(activeSlot);

  return (
    <div className="relative min-h-full stall-hig-root">
      {/* Semi-Transparent Sect Character Backdrop Layer + Floating Switch Banner */}
      <SquadBackdropLayer
        activeSlot={activeSlot}
        theme={theme}
        switchBanner={switchBanner}
      />

      {/* Foreground Content */}
      <div className="relative z-10 p-5 sm:p-6 pb-16 max-w-[1440px] mx-auto space-y-5">
        <PreviewModeBanner />

        {/* Non-macOS graceful notice */}
        {isElectron && stallMonitorStatus && !stallMonitorStatus.supported && (
          <div
            className="rounded-[18px] px-4 py-3.5 flex items-start gap-3 text-xs backdrop-blur-md"
            style={{
              backgroundColor: 'var(--hig-blue-soft)',
              border: '0.5px solid var(--hig-blue-border)',
              color: 'var(--hig-blue)',
            }}
          >
            <Info className="h-4 w-4 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="font-bold">
                当前运行平台为 {stallMonitorStatus.platform}（本服摆摊自动巡检仅支持 macOS）
              </div>
              <div className="opacity-90">
                窗口视觉识别与辅助功能点击依赖 macOS 原生能力，因此在非 macOS 平台上无法直接启动巡检，但你仍可在此管理五开仓库库存或预配置{' '}
                <code>config.json</code> 与 Bark 推送参数。
              </div>
            </div>
          </div>
        )}

        {/* Page Header */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="hig-title-lg flex items-center gap-2.5">
              <span className="h-8 w-8 rounded-[10px] bg-gradient-to-br from-[#007aff] to-[#0055d4] dark:from-[#0a84ff] dark:to-[#0060df] text-white inline-flex items-center justify-center shadow-[0_4px_12px_-3px_rgba(0,122,255,0.5)] shrink-0">
                <Radar className="h-[18px] w-[18px]" />
              </span>
              <span>本服摆摊空位监控 &amp; 五开出货联动</span>
            </h1>
            <p className="hig-caption mt-1">
              自动巡检本服摆摊第一页空位，与五开仓库库存实时交叉匹配；按 <kbd className="hig-kbd">1</kbd>–<kbd className="hig-kbd">5</kbd> 切号后直接 <kbd className="hig-kbd">⌘V</kbd> 粘贴截图录入。
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span
              className="hidden md:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11.5px] font-semibold backdrop-blur-md"
              style={{
                backgroundColor: `${activeSlotMeta.accentColor}1c`,
                border: `0.5px solid ${activeSlotMeta.accentColor}55`,
                color: activeSlotMeta.accentColor,
              }}
            >
              <span
                className="h-2 w-2 rounded-full"
                style={{
                  backgroundColor: activeSlotMeta.accentColor,
                  boxShadow: `0 0 8px ${activeSlotMeta.accentColor}`,
                }}
              />
              {activeSlotMeta.displayTitle}
            </span>

            <button
              type="button"
              disabled={!isElectron || isGitHubSyncing}
              onClick={() => void handleSyncGitHub()}
              className="hig-btn hig-btn-secondary hig-btn-sm"
              title={
                ghSyncLive?.lastSyncedAt
                  ? `上次同步：${formatDateTime(ghSyncLive.lastSyncedAt)}${ghSyncLive.lastOk === false && ghSyncLive.lastError ? `（失败：${ghSyncLive.lastError}）` : ''}`
                  : '将最新摆摊采集情况与五开库存同步到 GitHub 数据分支'
              }
            >
              {isGitHubSyncing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#007aff] dark:text-[#0a84ff]" />
              ) : (
                <CloudUpload
                  className={`h-3.5 w-3.5 ${
                    ghSyncLive?.lastOk === false
                      ? 'text-[#ff3b30] dark:text-[#ff453a]'
                      : ghSyncLive?.lastOk
                        ? 'text-[#34c759] dark:text-[#30d158]'
                        : 'text-[#007aff] dark:text-[#0a84ff]'
                  }`}
                />
              )}
              {isGitHubSyncing
                ? '同步中…'
                : ghSyncLive?.pendingDebouncedSync
                  ? '即将自动同步'
                  : '同步到 GitHub'}
            </button>

            {resolvedDashboardUrl && (
              <button
                type="button"
                onClick={() => void handleOpenDashboard()}
                className="hig-btn hig-btn-secondary hig-btn-sm"
                title={`在浏览器中打开在线看板：${resolvedDashboardUrl}`}
              >
                <Globe className="h-3.5 w-3.5 text-[#34c759] dark:text-[#30d158]" />
                在线看板
                <ExternalLink className="h-3 w-3 opacity-65" />
              </button>
            )}

            <button
              type="button"
              disabled={!isElectron}
              onClick={() => void handleRefreshAll()}
              className="hig-btn hig-btn-secondary hig-btn-sm"
              title="刷新运行状态、库存与最新扫描结果"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              刷新状态
            </button>
          </div>
        </div>

        {/* 1. Zero-Input-Box 1-5 Hotkey Account Switcher + Zero-Friction Paste/Drop Upload Bar */}
        <SquadAccountSwitcherBar
          activeSlot={activeSlot}
          onSelectSlot={(slot) => selectSquadSlot(slot, true)}
          inventory={inventory}
          sellableMatches={effectiveSellableMatches}
          categoryHint={categoryHint}
          onCategoryHintChange={setCategoryHint}
          includeBag={includeBag}
          onIncludeBagChange={setIncludeBag}
          parsing={parsingScreenshot}
          isElectron={isElectron}
          onImageFileSelected={(file, source) => void handleImageFileSelected(file, source)}
          onSimulatePreviewParse={
            !isElectron
              ? () => void parseImageDataUrl('', 'simulate')
              : undefined
          }
        />

        {/* 1B. Interactive Screenshot Recognition Review & 1-Click Icon Learning Panel */}
        <div ref={reviewAnchorRef}>
          {parseResult && (
            <InventoryParseReviewPanel
              result={parseResult}
              sourceImageDataUrl={parseSourceDataUrl}
              activeSlot={activeSlot}
              catalog={catalog}
              committing={committingParse}
              onLearnTemplate={handleLearnTemplate}
              onCommit={handleCommitParsedInventory}
              onClose={() => {
                setParseResult(null);
                setParseSourceDataUrl(null);
              }}
            />
          )}
        </div>

        {/* 2. Top Hero Control Card (监控控制与环境状态) */}
        <section className="hig-glass-card p-5 space-y-4">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            {/* Live Status Indicator */}
            <div className="flex items-start gap-3.5 min-w-0">
              <div
                className="h-11 w-11 rounded-[14px] flex items-center justify-center shrink-0"
                style={
                  isScanning
                    ? {
                        backgroundColor: 'var(--hig-blue-soft)',
                        border: '0.5px solid var(--hig-blue-border)',
                        color: 'var(--hig-blue)',
                      }
                    : isPolling
                      ? {
                          backgroundColor: 'var(--hig-green-soft)',
                          border: '0.5px solid var(--hig-green-border)',
                          color: 'var(--hig-green)',
                        }
                      : {
                          backgroundColor: 'var(--hig-well-bg)',
                          border: '0.5px solid var(--hig-well-border)',
                          color: 'var(--hig-text-tertiary)',
                        }
                }
              >
                {isScanning ? (
                  <Loader2 className="h-5 w-5 animate-spin" />
                ) : (
                  <Radar className="h-5 w-5" />
                )}
              </div>

              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-2 hig-section-title text-base">
                    <span
                      className={`h-2.5 w-2.5 rounded-full shrink-0 ${
                        isScanning
                          ? 'bg-[#007aff] dark:bg-[#0a84ff] animate-pulse'
                          : isPolling
                            ? 'bg-[#34c759] dark:bg-[#30d158] shadow-[0_0_8px_rgba(48,209,88,0.65)]'
                            : 'bg-slate-400 dark:bg-slate-500'
                      }`}
                    />
                    {isScanning
                      ? '正在执行全量扫描…'
                      : isPolling
                        ? '定时轮询运行中'
                        : '未启动'}
                  </span>

                  {isPolling && !isScanning && effectiveStatus?.nextRunAt && (
                    <span className="hig-pill hig-pill-green font-mono hig-num">
                      <Clock className="h-3 w-3" />
                      距下次扫描 {countdownText}
                    </span>
                  )}

                  {isPolling && (
                    <span className="hig-pill hig-pill-neutral hig-num">
                      每 {effectiveStatus?.intervalMinutes ?? draft.intervalMinutes} 分钟
                    </span>
                  )}
                </div>

                <div className="hig-caption flex flex-wrap items-center gap-x-3 gap-y-0.5 hig-num">
                  {isScanning ? (
                    <span>正在逐项识别本服摆摊列表，请勿遮挡《梦幻西游》客户端窗口…</span>
                  ) : isPolling ? (
                    <span>
                      已于 {formatDateTime(effectiveStatus?.startedAt)} 启动
                      {effectiveStatus?.lastRunAt
                        ? ` · 上次扫描 ${formatDateTime(effectiveStatus.lastRunAt)}`
                        : ''}
                    </span>
                  ) : (
                    <span>
                      点击「开始定时轮询」按周期自动巡检，或点击「即刻检查」立即执行一轮扫描
                      {effectiveStatus?.lastRunAt
                        ? ` · 上次扫描 ${formatDateTime(effectiveStatus.lastRunAt)}`
                        : ''}
                    </span>
                  )}
                </div>

                {effectiveStatus?.lastError && !isScanning && (
                  <div className="text-xs text-[#d70015] dark:text-[#ff453a] flex items-center gap-1.5 pt-0.5">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">最近异常：{effectiveStatus.lastError}</span>
                  </div>
                )}
              </div>
            </div>

            {/* Prominent Apple Action Controls */}
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <label
                className={`hig-well inline-flex items-center gap-2 px-3 py-1.5 text-xs select-none transition-opacity ${
                  isPolling || controlsDisabled
                    ? 'opacity-55 cursor-not-allowed'
                    : 'cursor-pointer'
                }`}
                title="勾选后，点击「开始定时轮询」会立刻执行首轮扫描"
              >
                <span className="font-medium app-secondary">启动时立即检查</span>
                <input
                  type="checkbox"
                  checked={runImmediately}
                  disabled={isPolling || controlsDisabled}
                  onChange={(e) => setRunImmediately(e.target.checked)}
                  className="hig-switch"
                />
              </label>

              <button
                type="button"
                disabled={controlsDisabled || togglingPolling}
                onClick={() => void handleTogglePolling()}
                className={isPolling ? 'hig-btn hig-btn-danger' : 'hig-btn hig-btn-primary'}
              >
                {togglingPolling ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : isPolling ? (
                  <Square className="h-4 w-4" />
                ) : (
                  <Play className="h-4 w-4" />
                )}
                {isPolling ? '停止轮询' : '开始定时轮询'}
              </button>

              {isScanning ? (
                <button
                  type="button"
                  disabled={controlsDisabled || stoppingScan}
                  onClick={() => void handleStopScan()}
                  className="hig-btn hig-btn-danger"
                >
                  {stoppingScan ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Ban className="h-4 w-4" />
                  )}
                  终止本次扫描
                </button>
              ) : (
                <button
                  type="button"
                  disabled={controlsDisabled || triggeringScan}
                  onClick={() => void handleScanNow()}
                  className="hig-btn hig-btn-amber"
                >
                  {triggeringScan ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Sparkles className="h-4 w-4" />
                  )}
                  即刻检查
                </button>
              )}

              <button
                type="button"
                disabled={!isElectron || runningDoctor}
                onClick={() => void runDoctorCheck(false)}
                className="hig-btn hig-btn-secondary"
              >
                {runningDoctor ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Stethoscope className="h-4 w-4" />
                )}
                环境体检
              </button>
            </div>
          </div>

          {/* Compact Environment Health Strip */}
          <div
            className="pt-3.5 border-t space-y-2.5"
            style={{ borderColor: 'var(--hig-inset-divider)' }}
          >
            {!doctorReport ? (
              <div className="flex items-center justify-between text-xs app-muted">
                <span className="inline-flex items-center gap-1.5">
                  {runningDoctor ? (
                    <>
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-[#007aff] dark:text-[#0a84ff]" />
                      正在检查 macOS 权限与梦幻西游客户端状态…
                    </>
                  ) : (
                    <>
                      <Stethoscope className="h-3.5 w-3.5" />
                      点击右上角「环境体检」检查录屏权限、辅助功能权限与客户端画面状态
                    </>
                  )}
                </span>
              </div>
            ) : !doctorReport.supported ? (
              <div className="flex items-center gap-2 text-xs app-muted">
                <Info className="h-3.5 w-3.5 text-[#007aff] dark:text-[#0a84ff] shrink-0" />
                <span>
                  当前平台（{doctorReport.platform}）无需 macOS 录屏/辅助功能体检；已启用推送渠道：
                  {doctorReport.enabledChannels.length > 0
                    ? doctorReport.enabledChannels.map(formatChannelName).join('、')
                    : '无'}
                </span>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5 text-xs">
                  {/* Screen Recording Permission */}
                  <div
                    className="rounded-[14px] px-3.5 py-2.5 flex items-center justify-between gap-2"
                    style={
                      doctorReport.permissions.screenRecording
                        ? {
                            backgroundColor: 'var(--hig-green-soft)',
                            border: '0.5px solid var(--hig-green-border)',
                          }
                        : {
                            backgroundColor: 'var(--hig-red-soft)',
                            border: '0.5px solid var(--hig-red-border)',
                          }
                    }
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {doctorReport.permissions.screenRecording ? (
                        <ShieldCheck className="h-4 w-4 text-[#248a3d] dark:text-[#30d158] shrink-0" />
                      ) : (
                        <ShieldAlert className="h-4 w-4 text-[#d70015] dark:text-[#ff453a] shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="font-semibold truncate">macOS 录屏权限</div>
                        <div className="text-[11px] app-muted truncate">
                          用于后台截取客户端画面
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {doctorReport.permissions.screenRecording ? (
                        <span className="hig-pill hig-pill-green">OK</span>
                      ) : (
                        <>
                          <span className="hig-pill hig-pill-red">未授权</span>
                          <button
                            type="button"
                            onClick={() => void handleOpenPrivacy('screen_recording')}
                            className="hig-btn hig-btn-primary py-1 px-2 text-[11px] rounded-full"
                          >
                            去开启
                            <ExternalLink className="h-2.5 w-2.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* Accessibility Permission */}
                  <div
                    className="rounded-[14px] px-3.5 py-2.5 flex items-center justify-between gap-2"
                    style={
                      doctorReport.permissions.accessibility
                        ? {
                            backgroundColor: 'var(--hig-green-soft)',
                            border: '0.5px solid var(--hig-green-border)',
                          }
                        : {
                            backgroundColor: 'var(--hig-red-soft)',
                            border: '0.5px solid var(--hig-red-border)',
                          }
                    }
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      {doctorReport.permissions.accessibility ? (
                        <ShieldCheck className="h-4 w-4 text-[#248a3d] dark:text-[#30d158] shrink-0" />
                      ) : (
                        <ShieldAlert className="h-4 w-4 text-[#d70015] dark:text-[#ff453a] shrink-0" />
                      )}
                      <div className="min-w-0">
                        <div className="font-semibold truncate">辅助功能权限</div>
                        <div className="text-[11px] app-muted truncate">
                          用于自动切换分类与翻页
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {doctorReport.permissions.accessibility ? (
                        <span className="hig-pill hig-pill-green">OK</span>
                      ) : (
                        <>
                          <span className="hig-pill hig-pill-red">未授权</span>
                          <button
                            type="button"
                            onClick={() => void handleOpenPrivacy('accessibility')}
                            className="hig-btn hig-btn-primary py-1 px-2 text-[11px] rounded-full"
                          >
                            去开启
                            <ExternalLink className="h-2.5 w-2.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {/* MHXY Client Status */}
                  <div
                    className="rounded-[14px] px-3.5 py-2.5 flex items-center justify-between gap-2"
                    style={
                      clientView?.tone === 'ok'
                        ? {
                            backgroundColor: 'var(--hig-green-soft)',
                            border: '0.5px solid var(--hig-green-border)',
                          }
                        : clientView?.tone === 'info'
                          ? {
                              backgroundColor: 'var(--hig-blue-soft)',
                              border: '0.5px solid var(--hig-blue-border)',
                            }
                          : clientView?.tone === 'warn'
                            ? {
                                backgroundColor: 'var(--hig-orange-soft)',
                                border: '0.5px solid var(--hig-orange-border)',
                              }
                            : {
                                backgroundColor: 'var(--hig-red-soft)',
                                border: '0.5px solid var(--hig-red-border)',
                              }
                    }
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Monitor
                        className={`h-4 w-4 shrink-0 ${
                          clientView?.tone === 'ok'
                            ? 'text-[#248a3d] dark:text-[#30d158]'
                            : clientView?.tone === 'info'
                              ? 'text-[#007aff] dark:text-[#0a84ff]'
                              : clientView?.tone === 'warn'
                                ? 'text-[#c95f00] dark:text-[#ff9f0a]'
                                : 'text-[#d70015] dark:text-[#ff453a]'
                        }`}
                      />
                      <div className="min-w-0">
                        <div className="font-semibold truncate">梦幻西游客户端</div>
                        <div className="text-[11px] app-muted truncate">
                          {clientView?.detail ||
                            (doctorReport.pythonVersion
                              ? `Python ${doctorReport.pythonVersion}`
                              : '窗口检测')}
                        </div>
                      </div>
                    </div>
                    <span
                      className={`hig-pill shrink-0 ${
                        clientView?.tone === 'ok'
                          ? 'hig-pill-green'
                          : clientView?.tone === 'info'
                            ? 'hig-pill-blue'
                            : clientView?.tone === 'warn'
                              ? 'hig-pill-orange'
                              : 'hig-pill-red'
                      }`}
                    >
                      {clientView?.label}
                    </span>
                  </div>
                </div>

                {doctorReport.error && (
                  <div
                    className="rounded-[12px] px-3.5 py-2.5 text-xs flex items-start gap-2"
                    style={{
                      backgroundColor: 'var(--hig-red-soft)',
                      border: '0.5px solid var(--hig-red-border)',
                      color: 'var(--hig-red)',
                    }}
                  >
                    <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
                    <span className="break-all">体检报错：{doctorReport.error}</span>
                  </div>
                )}
              </>
            )}
          </div>
        </section>

        {/* Main Two-Column Content */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
          {/* Left Column (5 cols): 五开库存管理 + 监控与推送配置中心 */}
          <div className="xl:col-span-5 space-y-5">
            {/* 3. 5-Account Inventory Manager */}
            <SquadInventoryPanel
              activeSlot={activeSlot}
              onSelectSlot={(slot) => selectSquadSlot(slot, true)}
              inventory={inventory}
              catalog={catalog}
              vacancies={effectiveLatest?.vacancies ?? []}
              onAdjustItem={(slot, cat, name, delta) =>
                handleAdjustInventoryItem(slot, cat, name, delta)
              }
              onDeleteItem={handleDeleteInventoryItem}
              onManualAddItem={handleManualAddItem}
              onClearInventory={handleClearInventory}
            />

            {/* 4A. 定时轮询与监控范围卡片 */}
            <section className="hig-glass-card p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="hig-section-title flex items-center gap-2">
                    <Clock className="h-4 w-4 text-[#007aff] dark:text-[#0a84ff]" />
                    定时轮询与监控范围
                  </h2>
                  <p className="hig-caption mt-0.5">
                    直接读写 <code>tools/stall-monitor/config.json</code>，保留其他未改动字段。
                  </p>
                </div>
                {loadingConfig && (
                  <Loader2 className="h-4 w-4 animate-spin text-[#007aff] dark:text-[#0a84ff] shrink-0" />
                )}
              </div>

              {/* Interval Selector */}
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <label className="font-semibold app-secondary">轮询间隔（分钟）</label>
                  <span className="text-[11px] app-muted font-mono">1 ~ 1440 分钟</span>
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {INTERVAL_PRESETS.map((mins) => {
                    const active = draft.intervalMinutes === mins;
                    return (
                      <button
                        key={mins}
                        type="button"
                        onClick={() => patchDraft({ intervalMinutes: mins })}
                        className={`hig-filter-pill hig-num px-3 py-1.5 ${
                          active ? 'hig-filter-pill-active' : ''
                        }`}
                      >
                        {mins} 分
                      </button>
                    );
                  })}
                  <div className="flex items-center gap-1.5 ml-auto">
                    <input
                      type="number"
                      min={1}
                      max={1440}
                      value={draft.intervalMinutes}
                      onChange={(e) => {
                        const val = Number(e.target.value);
                        patchDraft({ intervalMinutes: Number.isFinite(val) ? val : 30 });
                      }}
                      className="hig-input w-20 py-1.5 text-xs font-mono text-center hig-num"
                      aria-label="自定义轮询间隔分钟数"
                    />
                    <span className="app-muted">分钟</span>
                  </div>
                </div>
              </div>

              {/* Category Check Chips */}
              <div className="space-y-2 text-xs">
                <label className="block font-semibold app-secondary">监控分类</label>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {CATEGORY_OPTIONS.map((opt) => {
                    const selected = draft.enabledCategories.includes(opt.value);
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => toggleCategory(opt.value)}
                        className="px-3 py-2.5 rounded-[14px] text-left transition-all flex items-center justify-between gap-1.5"
                        style={
                          selected
                            ? {
                                backgroundColor: 'var(--hig-blue-soft)',
                                border: '0.5px solid var(--hig-blue-border)',
                                color: 'var(--hig-blue)',
                              }
                            : {
                                backgroundColor: 'var(--hig-well-bg)',
                                border: '0.5px solid var(--hig-well-border)',
                                color: 'var(--hig-text-tertiary)',
                              }
                        }
                      >
                        <div className="min-w-0">
                          <div className="font-semibold truncate hig-num">
                            {opt.label} ({opt.count})
                          </div>
                          {opt.note && (
                            <div className="text-[10px] opacity-80 truncate mt-0.5">
                              {opt.note}
                            </div>
                          )}
                        </div>
                        <span
                          className={`h-[18px] w-[18px] rounded-full flex items-center justify-center shrink-0 text-[10px] font-bold transition-colors ${
                            selected
                              ? 'bg-[#007aff] dark:bg-[#0a84ff] text-white'
                              : 'border border-slate-400/50 bg-transparent'
                          }`}
                        >
                          {selected ? '✓' : ''}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Behavior Switches (iOS Inset-Grouped Settings List) */}
              <div className="hig-inset-group text-xs">
                <label
                  className={`hig-inset-row px-3.5 py-3 flex items-center justify-between gap-3 cursor-pointer ${
                    draft.notifyOnlyWhenInventoryMatches ? 'hig-inset-row-sellable' : ''
                  }`}
                >
                  <div className="min-w-0">
                    <div className="font-semibold flex items-center gap-1.5 flex-wrap">
                      <span>仅当五开库存命中空缺时才推送通知</span>
                      {draft.notifyOnlyWhenInventoryMatches && (
                        <span className="hig-pill hig-pill-green text-[10px] py-0 px-1.5">
                          精准降噪
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] app-muted mt-0.5">
                      开启后仅在五开仓库持有对应空位货物时才发送 Bark / macOS 提醒
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(draft.notifyOnlyWhenInventoryMatches)}
                    onChange={(e) =>
                      patchDraft({ notifyOnlyWhenInventoryMatches: e.target.checked })
                    }
                    className="hig-switch"
                  />
                </label>

                <label className="hig-inset-row px-3.5 py-3 flex items-center justify-between gap-3 cursor-pointer">
                  <div className="min-w-0">
                    <div className="font-semibold">扫描后自动切回原窗口</div>
                    <div className="text-[11px] app-muted mt-0.5">尽量不打断日常办公</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft.restorePreviousApp}
                    onChange={(e) =>
                      patchDraft({ restorePreviousApp: e.target.checked })
                    }
                    className="hig-switch"
                  />
                </label>

                <label className="hig-inset-row px-3.5 py-3 flex items-center justify-between gap-3 cursor-pointer">
                  <div className="min-w-0">
                    <div className="font-semibold">无空位时也推送</div>
                    <div className="text-[11px] app-muted mt-0.5">默认仅发现空位时提醒</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft.notifyOnEmpty}
                    onChange={(e) => patchDraft({ notifyOnEmpty: e.target.checked })}
                    className="hig-switch"
                  />
                </label>
              </div>

              {/* Collapsible Advanced Settings */}
              <div
                className="pt-2 border-t"
                style={{ borderColor: 'var(--hig-inset-divider)' }}
              >
                <button
                  type="button"
                  onClick={() => setAdvancedOpen((prev) => !prev)}
                  className="w-full flex items-center justify-between text-xs font-semibold app-secondary hover:text-[#007aff] dark:hover:text-[#0a84ff] transition-colors py-1"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Settings2 className="h-3.5 w-3.5" />
                    高级过滤与告警冷却设置
                  </span>
                  {advancedOpen ? (
                    <ChevronUp className="h-4 w-4" />
                  ) : (
                    <ChevronDown className="h-4 w-4" />
                  )}
                </button>

                {advancedOpen && (
                  <div className="mt-3 space-y-3 text-xs">
                    <div>
                      <label className="block font-medium app-secondary mb-1">
                        自定义白名单（includeItems，留空表示扫描全部分类物品）
                      </label>
                      <textarea
                        rows={2}
                        value={includeText}
                        onChange={(e) => {
                          setIncludeText(e.target.value);
                          setDirty(true);
                        }}
                        placeholder="例如：偷袭, 必杀, 迅敏（支持逗号或换行分隔）"
                        className="hig-input w-full text-xs"
                      />
                    </div>

                    <div>
                      <label className="block font-medium app-secondary mb-1">
                        自定义黑名单（excludeItems，默认排除法宝碎片）
                      </label>
                      <textarea
                        rows={2}
                        value={excludeText}
                        onChange={(e) => {
                          setExcludeText(e.target.value);
                          setDirty(true);
                        }}
                        placeholder="例如：法宝碎片"
                        className="hig-input w-full text-xs"
                      />
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <label className="block font-medium app-secondary mb-1">
                          异常告警冷却（分钟）
                        </label>
                        <input
                          type="number"
                          min={1}
                          max={1440}
                          value={draft.exceptionAlertCooldownMinutes}
                          onChange={(e) =>
                            patchDraft({
                              exceptionAlertCooldownMinutes: Number(e.target.value) || 120,
                            })
                          }
                          className="hig-input w-full text-xs font-mono hig-num"
                        />
                      </div>
                      <div>
                        <label className="block font-medium app-secondary mb-1">
                          推送标题前缀
                        </label>
                        <input
                          type="text"
                          value={draft.titlePrefix}
                          onChange={(e) => patchDraft({ titlePrefix: e.target.value })}
                          placeholder="梦幻摆摊空位提醒"
                          className="hig-input w-full text-xs"
                        />
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </section>

            {/* 4B. Bark 推送配置卡片 */}
            <section className="hig-glass-card p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="hig-section-title flex items-center gap-2">
                    <BellRing className="h-4 w-4 text-[#ff9500] dark:text-[#ff9f0a]" />
                    Bark &amp; 通知推送配置
                  </h2>
                  <p className="hig-caption mt-0.5">
                    支持本人 + 多位好朋友的 iPhone 同步接收空位与可出货推送。
                  </p>
                </div>
                <span
                  className={`hig-pill hig-num ${
                    draft.bark.enabled && barkDeviceCount > 0
                      ? 'hig-pill-green'
                      : 'hig-pill-neutral'
                  }`}
                >
                  {barkDeviceCount === 0
                    ? '未配置 Bark 设备'
                    : draft.bark.deviceKeys.length > 0
                      ? `本人 + ${draft.bark.deviceKeys.length} 位好友（共 ${barkDeviceCount} 台）`
                      : '已配置 1 台设备'}
                </span>
              </div>

              {/* Channel Switches (Inset-Grouped) */}
              <div className="hig-inset-group text-xs">
                <label className="hig-inset-row px-3.5 py-3 flex items-center justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="font-semibold">启用 Bark 推送</div>
                    <div className="text-[11px] app-muted mt-0.5">推送至 iPhone Bark App</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft.bark.enabled}
                    onChange={(e) => patchBark({ enabled: e.target.checked })}
                    className="hig-switch"
                  />
                </label>

                <label className="hig-inset-row px-3.5 py-3 flex items-center justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="font-semibold">同时启用 macOS 本地通知</div>
                    <div className="text-[11px] app-muted mt-0.5">右上角桌面横幅提醒</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft.macosNotifyEnabled}
                    onChange={(e) =>
                      patchDraft({ macosNotifyEnabled: e.target.checked })
                    }
                    className="hig-switch"
                  />
                </label>
              </div>

              {/* Bark Server & Primary Key */}
              <div className="space-y-3 text-xs">
                <div>
                  <label className="block font-medium app-secondary mb-1">
                    Bark 服务器地址
                  </label>
                  <input
                    type="text"
                    value={draft.bark.serverUrl}
                    onChange={(e) => patchBark({ serverUrl: e.target.value })}
                    placeholder="https://api.day.app"
                    className="hig-input w-full font-mono text-xs"
                  />
                </div>

                <div>
                  <label className="block font-medium app-secondary mb-1">
                    主设备 Key（本人 iPhone）
                  </label>
                  <div className="relative">
                    <input
                      type={showPrimaryKey ? 'text' : 'password'}
                      value={draft.bark.deviceKey}
                      onChange={(e) => patchBark({ deviceKey: e.target.value })}
                      placeholder="粘贴纯 Key、https://api.day.app/xxx/ 或 curl 命令"
                      className="hig-input w-full pr-9 font-mono text-xs"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPrimaryKey((prev) => !prev)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 app-muted hover:text-current"
                      aria-label="切换主设备 Key 可见性"
                    >
                      {showPrimaryKey ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </button>
                  </div>
                  <p className="text-[11px] app-muted mt-1">
                    提示：支持直接粘贴纯 Key、完整 Bark 链接或 curl 命令，推送时将自动识别提取。
                  </p>
                </div>
              </div>

              {/* Friend Devices List (deviceKeys) */}
              <div className="space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <label className="font-semibold app-secondary flex items-center gap-1.5">
                    <Users className="h-3.5 w-3.5 text-[#007aff] dark:text-[#0a84ff]" />
                    好朋友设备列表（多台 iPhone 同步推送）
                  </label>
                  <span className="text-[11px] app-muted hig-num">
                    已添加 {draft.bark.deviceKeys.length} 台
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={newFriendKey}
                    onChange={(e) => setNewFriendKey(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddFriendKey();
                      }
                    }}
                    placeholder="输入好友的 Bark Key 或完整推送链接…"
                    className="hig-input flex-1 font-mono text-xs"
                  />
                  <button
                    type="button"
                    onClick={handleAddFriendKey}
                    disabled={!newFriendKey.trim()}
                    className="hig-btn hig-btn-secondary hig-btn-sm py-2 shrink-0"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    添加
                  </button>
                </div>

                {draft.bark.deviceKeys.length === 0 ? (
                  <div
                    className="rounded-[14px] border border-dashed px-3.5 py-2.5 text-[11px] app-muted"
                    style={{ borderColor: 'var(--hig-glass-border)' }}
                  >
                    暂无好友设备。可添加多位好朋友的 Bark Key，发现摆摊空位时同时推送到每个人的手机。
                  </div>
                ) : (
                  <div className="hig-inset-group">
                    {draft.bark.deviceKeys.map((key, idx) => {
                      const revealed = revealedFriendIdx === idx;
                      return (
                        <div
                          key={`${key}-${idx}`}
                          className="hig-inset-row px-3.5 py-2.5 flex items-center justify-between gap-2"
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="hig-pill hig-pill-blue text-[10px] py-0 px-1.5 shrink-0 hig-num">
                              好友 #{idx + 1}
                            </span>
                            <span className="font-mono text-xs truncate">
                              {revealed ? key : maskBarkKey(key)}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                setRevealedFriendIdx(revealed ? null : idx)
                              }
                              className="p-1.5 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 app-muted hover:text-current transition-colors"
                              title={revealed ? '隐藏 Key' : '查看完整 Key'}
                            >
                              {revealed ? (
                                <EyeOff className="h-3.5 w-3.5" />
                              ) : (
                                <Eye className="h-3.5 w-3.5" />
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveFriendKey(idx)}
                              className="p-1.5 rounded-lg hover:bg-[#ff3b30]/15 text-[#ff3b30] dark:text-[#ff453a] transition-colors"
                              title="移除该好友设备"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Notification Style Controls */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block font-medium app-secondary mb-1">
                    Bark 提示铃声
                  </label>
                  <select
                    value={draft.bark.sound}
                    onChange={(e) => patchBark({ sound: e.target.value })}
                    className="hig-input w-full text-xs"
                  >
                    {!soundPresetExists && draft.bark.sound && (
                      <option value={draft.bark.sound}>{draft.bark.sound}（自定义）</option>
                    )}
                    {BARK_SOUND_PRESETS.map((s) => (
                      <option key={s.value || '__default'} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-medium app-secondary mb-1">
                    Bark 通知分组名
                  </label>
                  <input
                    type="text"
                    value={draft.bark.group}
                    onChange={(e) => patchBark({ group: e.target.value })}
                    placeholder="梦幻摆摊"
                    className="hig-input w-full text-xs"
                  />
                </div>

                <div className={draft.macosNotifyEnabled ? '' : 'sm:col-span-2'}>
                  <label className="block font-medium app-secondary mb-1">
                    Bark 通知优先级
                  </label>
                  <select
                    value={draft.bark.level}
                    onChange={(e) =>
                      patchBark({ level: e.target.value as BarkNotificationLevel })
                    }
                    className="hig-input w-full text-xs"
                  >
                    {BARK_LEVEL_OPTIONS.map((lv) => (
                      <option key={lv.value} value={lv.value}>
                        {lv.label}
                      </option>
                    ))}
                  </select>
                </div>

                {draft.macosNotifyEnabled && (
                  <div>
                    <label className="block font-medium app-secondary mb-1">
                      macOS 提示音
                    </label>
                    <select
                      value={draft.macosSound}
                      onChange={(e) => patchDraft({ macosSound: e.target.value })}
                      className="hig-input w-full text-xs"
                    >
                      {!macosSoundPresetExists && draft.macosSound && (
                        <option value={draft.macosSound}>{draft.macosSound}</option>
                      )}
                      {MACOS_SOUND_PRESETS.map((s) => (
                        <option key={s.value || '__mute'} value={s.value}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {/* Bark Dashboard URL Toggle */}
              <div className="hig-inset-group text-xs">
                <label className="hig-inset-row px-3.5 py-3 flex items-center justify-between gap-3 cursor-pointer">
                  <div className="min-w-0">
                    <div className="font-semibold">
                      推送附带在线看板链接（手机点击通知直达网页）
                    </div>
                    <div className="text-[11px] app-muted mt-0.5 truncate">
                      {resolvedDashboardUrl
                        ? `跳转目标：${resolvedDashboardUrl}`
                        : '请先在下方 GitHub 看板同步卡片中填写在线看板 URL'}
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={draft.bark.attachDashboardUrl ?? true}
                    onChange={(e) =>
                      patchBark({ attachDashboardUrl: e.target.checked })
                    }
                    className="hig-switch"
                  />
                </label>
              </div>

              {/* Bottom Action Bar: Save & Test Notify */}
              <div
                className="pt-3.5 border-t space-y-3"
                style={{ borderColor: 'var(--hig-inset-divider)' }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="text-xs">
                    {dirty ? (
                      <span className="inline-flex items-center gap-1.5 text-[#c95f00] dark:text-[#ff9f0a] font-semibold">
                        <span className="h-2 w-2 rounded-full bg-[#ff9500] animate-pulse" />
                        有未保存的配置改动
                      </span>
                    ) : (
                      <span className="app-muted">配置与本地文件已同步</span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => void saveCurrentConfig()}
                      className={
                        dirty
                          ? 'hig-btn hig-btn-primary ring-2 ring-[#ff9500]/45'
                          : 'hig-btn hig-btn-primary'
                      }
                    >
                      {saving ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Save className="h-4 w-4" />
                      )}
                      保存配置
                    </button>

                    <button
                      type="button"
                      disabled={!isElectron || testingNotify || saving}
                      onClick={() => void handleTestNotify()}
                      className="hig-btn hig-btn-secondary"
                      title={
                        dirty
                          ? '点击后将自动先保存配置，再发送测试推送'
                          : '向当前启用的所有推送渠道发送测试消息'
                      }
                    >
                      {testingNotify ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Send className="h-4 w-4" />
                      )}
                      发送测试推送
                    </button>
                  </div>
                </div>

                {/* Test Notify Results Badges */}
                {testNotifyResults && testNotifyResults.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold app-muted">
                      最近一次测试推送结果
                    </div>
                    <div className="flex flex-col gap-1.5">
                      {testNotifyResults.map((res, idx) => (
                        <div
                          key={`${res.channel}-${idx}`}
                          className="rounded-[12px] px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2"
                          style={
                            res.ok
                              ? {
                                  backgroundColor: 'var(--hig-green-soft)',
                                  border: '0.5px solid var(--hig-green-border)',
                                  color: 'var(--hig-green)',
                                }
                              : {
                                  backgroundColor: 'var(--hig-red-soft)',
                                  border: '0.5px solid var(--hig-red-border)',
                                  color: 'var(--hig-red)',
                                }
                          }
                        >
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`px-1.5 py-0.5 rounded-full font-mono text-[10px] font-bold shrink-0 text-white ${
                                res.ok
                                  ? 'bg-[#34c759] dark:bg-[#30d158]'
                                  : 'bg-[#ff3b30] dark:bg-[#ff453a]'
                              }`}
                            >
                              {res.ok ? 'OK' : 'FAIL'}
                            </span>
                            <span className="font-semibold truncate">
                              {formatChannelName(res.channel)}
                            </span>
                          </div>
                          <span className="text-[11px] font-mono break-all opacity-90">
                            {res.ok
                              ? res.detail ||
                                (res.statusCode ? `HTTP ${res.statusCode}` : '已送达')
                              : res.error ||
                                (res.statusCode ? `HTTP ${res.statusCode}` : '发送失败')}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </section>

            {/* 4C. GitHub 云端实时看板同步卡片 */}
            <section className="hig-glass-card p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h2 className="hig-section-title flex items-center gap-2">
                    <Globe className="h-4 w-4 text-[#34c759] dark:text-[#30d158]" />
                    GitHub 云端实时看板同步
                  </h2>
                  <p className="hig-caption mt-0.5">
                    采集或更新五开库存后，自动将脱敏快照推送至独立分支{' '}
                    <code>{ghSyncDraft.branch || 'live-data'}</code>，供 GitHub Pages 在线展示。
                  </p>
                </div>

                <span
                  className={`hig-pill ${
                    ghSyncDraft.enabled
                      ? ghSyncLive?.lastOk === false
                        ? 'hig-pill-red'
                        : 'hig-pill-green'
                      : 'hig-pill-neutral'
                  }`}
                >
                  {!ghSyncDraft.enabled
                    ? '未开启'
                    : isGitHubSyncing
                      ? '同步中…'
                      : ghSyncLive?.lastOk === false
                        ? '上次同步失败'
                        : ghSyncLive?.lastSyncedAt
                          ? '已连通'
                          : '已启用'}
                </span>
              </div>

              <div className="hig-inset-group text-xs">
                <label className="hig-inset-row px-3.5 py-3 flex items-center justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="font-semibold">启用 GitHub 数据桥梁同步</div>
                    <div className="text-[11px] app-muted mt-0.5">
                      绝不同步 config.json / Bark Key / 本地数据库，仅上传脱敏行情与五开库存
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={ghSyncDraft.enabled}
                    onChange={(e) =>
                      patchGitHubSync({ enabled: e.target.checked })
                    }
                    className="hig-switch"
                  />
                </label>

                <label className="hig-inset-row px-3.5 py-3 flex items-center justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="font-semibold">采集完成自动同步</div>
                    <div className="text-[11px] app-muted mt-0.5">
                      先上云再推 Bark，点通知即看最新
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={ghSyncDraft.autoSyncAfterScan}
                    onChange={(e) =>
                      patchGitHubSync({ autoSyncAfterScan: e.target.checked })
                    }
                    className="hig-switch"
                  />
                </label>

                <label className="hig-inset-row px-3.5 py-3 flex items-center justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="font-semibold">库存变动自动同步</div>
                    <div className="text-[11px] app-muted mt-0.5">
                      截图入库或点 -1 后 1.5s 防抖上传
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={ghSyncDraft.autoSyncOnInventoryChange}
                    onChange={(e) =>
                      patchGitHubSync({
                        autoSyncOnInventoryChange: e.target.checked,
                      })
                    }
                    className="hig-switch"
                  />
                </label>

                <label className="hig-inset-row px-3.5 py-3 flex items-center justify-between gap-3 cursor-pointer">
                  <div>
                    <div className="font-semibold">
                      仅保留最新快照（单提交覆盖，推荐）
                    </div>
                    <div className="text-[11px] app-muted mt-0.5">
                      独立数据分支始终只有 1 条最新提交，长期运行不膨胀仓库体积
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={!ghSyncDraft.keepHistory}
                    onChange={(e) =>
                      patchGitHubSync({ keepHistory: !e.target.checked })
                    }
                    className="hig-switch"
                  />
                </label>
              </div>

              <div className="space-y-3 text-xs">
                <div>
                  <label className="block font-medium app-secondary mb-1">
                    Git 仓库推送地址（SSH / HTTPS）
                  </label>
                  <input
                    type="text"
                    value={ghSyncDraft.remoteUrl}
                    onChange={(e) =>
                      patchGitHubSync({ remoteUrl: e.target.value })
                    }
                    placeholder="git@github.com:artxom/MHXY.git"
                    className="hig-input w-full font-mono text-xs"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-medium app-secondary mb-1">
                      独立数据分支名
                    </label>
                    <input
                      type="text"
                      value={ghSyncDraft.branch}
                      onChange={(e) =>
                        patchGitHubSync({ branch: e.target.value })
                      }
                      placeholder="live-data"
                      className="hig-input w-full font-mono text-xs"
                    />
                  </div>
                  <div>
                    <label className="block font-medium app-secondary mb-1">
                      在线看板地址（GitHub Pages）
                    </label>
                    <input
                      type="text"
                      value={ghSyncDraft.dashboardUrl}
                      onChange={(e) =>
                        patchGitHubSync({ dashboardUrl: e.target.value })
                      }
                      placeholder="https://artxom.github.io/MHXY/"
                      className="hig-input w-full font-mono text-xs"
                    />
                  </div>
                </div>
              </div>

              {/* Last Sync Telemetry & Actions */}
              <div
                className="pt-3 border-t space-y-2.5 text-xs"
                style={{ borderColor: 'var(--hig-inset-divider)' }}
              >
                {ghSyncLive?.lastSyncedAt && (
                  <div
                    className="rounded-[12px] px-3 py-2 flex flex-wrap items-center justify-between gap-2"
                    style={
                      ghSyncLive.lastOk === false
                        ? {
                            backgroundColor: 'var(--hig-red-soft)',
                            border: '0.5px solid var(--hig-red-border)',
                            color: 'var(--hig-red)',
                          }
                        : {
                            backgroundColor: 'var(--hig-green-soft)',
                            border: '0.5px solid var(--hig-green-border)',
                            color: 'var(--hig-green)',
                          }
                    }
                  >
                    <div className="flex items-center gap-1.5 min-w-0">
                      {ghSyncLive.lastOk === false ? (
                        <XCircle className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span className="truncate hig-num">
                        {ghSyncLive.lastOk === false
                          ? `同步失败：${ghSyncLive.lastError || '未知错误'}`
                          : `最近同步：${formatDateTime(ghSyncLive.lastSyncedAt)}`}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] opacity-85 shrink-0 hig-num">
                      {[
                        ghSyncLive.commitSha ? `#${ghSyncLive.commitSha}` : null,
                        ghSyncLive.payloadBytes !== null
                          ? `${(ghSyncLive.payloadBytes / 1024).toFixed(1)} KB`
                          : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void saveCurrentConfig()}
                    className="hig-btn hig-btn-secondary hig-btn-sm"
                  >
                    <Save className="h-3.5 w-3.5" />
                    保存同步配置
                  </button>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={!isElectron || isGitHubSyncing || saving}
                      onClick={() => void handleSyncGitHub()}
                      className="hig-btn hig-btn-primary hig-btn-sm"
                    >
                      {isGitHubSyncing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <CloudUpload className="h-3.5 w-3.5" />
                      )}
                      立即同步快照
                    </button>

                    {resolvedDashboardUrl && (
                      <button
                        type="button"
                        onClick={() => void handleOpenDashboard()}
                        className="hig-btn hig-btn-secondary hig-btn-sm"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        打开网页
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </section>
          </div>

          {/* Right Column (7 cols): 🔥 可立即上架出货 + 系统空位看板 + 实时扫描日志 */}
          <div className="xl:col-span-7 space-y-5">
            {/* 5A. 🔥 可立即上架出货 Hero Alert Panel */}
            <SellableMatchesHero
              sellableMatches={effectiveSellableMatches}
              hasVacancies={(effectiveLatest?.vacancies.length ?? 0) > 0}
              totalInventoryItems={inventory.totalItems}
              busyDecrementKey={busyDecrementKey}
              onDecrementHolder={handleDecrementHolderListed}
              onSelectSlot={(slot) => selectSquadSlot(slot, true)}
            />

            {/* 5B. Enhanced System Vacancies Board */}
            <VacanciesBoard
              latest={effectiveLatest}
              sellableMatches={effectiveSellableMatches}
              controlsDisabled={controlsDisabled}
              isScanning={isScanning}
              triggeringScan={triggeringScan}
              busyDecrementKey={busyDecrementKey}
              onScanNow={() => void handleScanNow()}
              onDecrementHolder={handleDecrementHolderListed}
              onSelectSlot={(slot) => selectSquadSlot(slot, true)}
            />

            {/* 5C. 实时扫描日志终端 */}
            <section className="hig-glass-card p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Terminal className="h-4 w-4 text-[#34c759] dark:text-[#30d158]" />
                  <h2 className="hig-section-title">实时扫描日志</h2>
                  <span className="hig-pill hig-pill-neutral font-mono hig-num">
                    {logs.length} 条
                  </span>
                </div>

                <div className="flex items-center gap-3 text-xs">
                  <label className="inline-flex items-center gap-2 cursor-pointer select-none app-muted hover:text-current">
                    <span>自动滚动</span>
                    <input
                      type="checkbox"
                      checked={autoScrollLogs}
                      onChange={(e) => setAutoScrollLogs(e.target.checked)}
                      className="hig-switch"
                    />
                  </label>

                  <button
                    type="button"
                    disabled={!isElectron || clearingLogs || logs.length === 0}
                    onClick={() => void handleClearLogs()}
                    className="hig-btn hig-btn-secondary hig-btn-sm"
                  >
                    {clearingLogs ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Trash2 className="h-3.5 w-3.5" />
                    )}
                    清空日志
                  </button>
                </div>
              </div>

              <div className="hig-terminal overflow-hidden">
                <div className="px-3.5 py-2 border-b border-white/[0.07] flex items-center justify-between">
                  <div className="flex items-center gap-1.5" aria-hidden="true">
                    <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]/85" />
                    <span className="h-2.5 w-2.5 rounded-full bg-[#febc2e]/85" />
                    <span className="h-2.5 w-2.5 rounded-full bg-[#28c840]/85" />
                  </div>
                  <span className="text-[10px] text-slate-400 font-mono">
                    stall-monitor · live stream
                  </span>
                </div>

                <div
                  ref={logContainerRef}
                  className="text-slate-200 p-3.5 h-72 overflow-y-auto text-[11px] leading-relaxed space-y-1.5 select-text"
                >
                  {logs.length === 0 ? (
                    <div className="h-full flex items-center justify-center text-slate-500 text-xs">
                      暂无运行日志。点击上方「即刻检查」或「开始定时轮询」后将在此实时输出扫描进度。
                    </div>
                  ) : (
                    logs.map((entry) => {
                      const levelColor =
                        entry.level === 'error'
                          ? 'text-[#ff6961]'
                          : entry.level === 'warn'
                            ? 'text-[#ffd426]'
                            : entry.level === 'success'
                              ? 'text-[#30d158]'
                              : 'text-slate-200';
                      const badgeColor =
                        entry.level === 'error'
                          ? 'text-[#ff453a]'
                          : entry.level === 'warn'
                            ? 'text-[#ff9f0a]'
                            : entry.level === 'success'
                              ? 'text-[#30d158]'
                              : 'text-[#64d2ff]';

                      return (
                        <div key={entry.id} className="flex items-start gap-2">
                          <span className="text-slate-500 shrink-0 whitespace-nowrap hig-num">
                            {formatLogTimestamp(entry.timestamp)}
                          </span>
                          <span
                            className={`uppercase text-[10px] font-bold shrink-0 min-w-[64px] whitespace-nowrap ${badgeColor}`}
                          >
                            [{entry.level}]
                          </span>
                          <span className={`min-w-0 flex-1 break-words ${levelColor}`}>
                            {entry.message}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
