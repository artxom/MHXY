import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppInfoResponse,
  CreateSquadInput,
  UpdateSquadInput,
} from '@shared/ipc';
import type {
  AppSettings,
  CbgBrowserEvent,
  CbgBrowserState,
  CbgGoldEvent,
  CbgGoldRuntimeStatus,
  CbgGoldSnapshot,
  CharacterRecord,
  CharacterSnapshot,
  SquadRecord,
  StallMonitorEvent,
  StallMonitorLatestResult,
  StallMonitorRuntimeStatus,
  WorkspaceFileStatus,
} from '@shared/types';
import { formatError, getMhxyApi, isElectronApiReady } from './api';

export type NavPageId =
  | 'import'
  | 'squad'
  | 'characters'
  | 'advisor'
  | 'workspace'
  | 'stall-monitor'
  | 'cbg-gold'
  | 'settings';

export type ToastLevel = 'success' | 'error' | 'info' | 'warning';

export interface ToastItem {
  id: string;
  level: ToastLevel;
  title: string;
  detail?: string;
}

interface AppContextValue {
  isElectron: boolean;
  loadingInitial: boolean;
  activePage: NavPageId;
  setActivePage: (page: NavPageId) => void;

  appInfo: AppInfoResponse | null;
  settings: AppSettings | null;
  theme: 'dark' | 'light';
  toggleTheme: () => Promise<void>;
  updateSettingsLocal: (next: AppSettings) => void;

  squads: SquadRecord[];
  activeSquadId: string | null;
  activeSquad: SquadRecord | null;
  setActiveSquadId: (id: string | null) => void;

  characters: CharacterRecord[];
  selectedCharacterId: string | null;
  setSelectedCharacterId: (id: string | null) => void;
  navigateToCharacter: (characterId: string) => void;

  workspaceStatus: WorkspaceFileStatus | null;
  cbgBrowserState: CbgBrowserState | null;
  stallMonitorStatus: StallMonitorRuntimeStatus | null;
  stallMonitorLatest: StallMonitorLatestResult | null;
  refreshStallMonitor: () => Promise<void>;
  setStallMonitorStatusLocal: (status: StallMonitorRuntimeStatus) => void;
  setStallMonitorLatestLocal: (latest: StallMonitorLatestResult) => void;
  cbgGoldStatus: CbgGoldRuntimeStatus | null;
  cbgGoldLatest: CbgGoldSnapshot | null;
  refreshCbgGold: () => Promise<void>;
  setCbgGoldStatusLocal: (status: CbgGoldRuntimeStatus) => void;
  setCbgGoldLatestLocal: (latest: CbgGoldSnapshot) => void;
  lastExtractedSnapshot: CharacterSnapshot | null;
  clearLastExtractedSnapshot: () => void;

  createSquadModalOpen: boolean;
  editingSquad: SquadRecord | null;
  openCreateSquadModal: (squadToEdit?: SquadRecord | null) => void;
  closeCreateSquadModal: () => void;

  refreshAll: () => Promise<void>;
  refreshSquads: () => Promise<SquadRecord[]>;
  refreshCharacters: () => Promise<CharacterRecord[]>;
  refreshWorkspace: () => Promise<WorkspaceFileStatus | null>;
  refreshSettings: () => Promise<AppSettings | null>;
  createSquad: (input: CreateSquadInput) => Promise<SquadRecord | null>;
  updateSquad: (input: UpdateSquadInput) => Promise<SquadRecord | null>;
  deleteSquad: (id: string) => Promise<boolean>;

  toasts: ToastItem[];
  notify: (level: ToastLevel, title: string, detail?: string) => void;
  dismissToast: (id: string) => void;
}

const AppContext = createContext<AppContextValue | null>(null);

const ACTIVE_SQUAD_STORAGE_KEY = 'mhxy_active_squad_id';
const THEME_STORAGE_KEY = 'mhxy_ui_theme';

function applyThemeToDom(theme: 'dark' | 'light') {
  const root = document.documentElement;
  if (theme === 'dark') {
    root.classList.add('dark');
  } else {
    root.classList.remove('dark');
  }
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage quota issues
  }
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const isElectron = isElectronApiReady();
  const [loadingInitial, setLoadingInitial] = useState(isElectron);
  const [activePage, setActivePage] = useState<NavPageId>('squad');

  const [appInfo, setAppInfo] = useState<AppInfoResponse | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      const saved = localStorage.getItem(THEME_STORAGE_KEY);
      if (saved === 'light' || saved === 'dark') return saved;
    } catch {
      // ignore
    }
    return 'dark';
  });

  const [squads, setSquads] = useState<SquadRecord[]>([]);
  const [activeSquadId, setActiveSquadIdState] = useState<string | null>(() => {
    try {
      return localStorage.getItem(ACTIVE_SQUAD_STORAGE_KEY);
    } catch {
      return null;
    }
  });
  const [characters, setCharacters] = useState<CharacterRecord[]>([]);
  const [selectedCharacterId, setSelectedCharacterId] = useState<string | null>(null);
  const [workspaceStatus, setWorkspaceStatus] = useState<WorkspaceFileStatus | null>(null);
  const [cbgBrowserState, setCbgBrowserState] = useState<CbgBrowserState | null>(null);
  const [stallMonitorStatus, setStallMonitorStatus] = useState<StallMonitorRuntimeStatus | null>(null);
  const [stallMonitorLatest, setStallMonitorLatest] = useState<StallMonitorLatestResult | null>(null);
  const [cbgGoldStatus, setCbgGoldStatus] = useState<CbgGoldRuntimeStatus | null>(null);
  const [cbgGoldLatest, setCbgGoldLatest] = useState<CbgGoldSnapshot | null>(null);
  const [lastExtractedSnapshot, setLastExtractedSnapshot] = useState<CharacterSnapshot | null>(null);

  const [createSquadModalOpen, setCreateSquadModalOpen] = useState(false);
  const [editingSquad, setEditingSquad] = useState<SquadRecord | null>(null);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastTimers = useRef<Map<string, number>>(new Map());

  const dismissToast = useCallback((id: string) => {
    const timer = toastTimers.current.get(id);
    if (timer) {
      window.clearTimeout(timer);
      toastTimers.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const notify = useCallback(
    (level: ToastLevel, title: string, detail?: string) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setToasts((prev) => [...prev.slice(-4), { id, level, title, detail }]);
      const timer = window.setTimeout(() => {
        dismissToast(id);
      }, level === 'error' ? 7000 : 4200);
      toastTimers.current.set(id, timer);
    },
    [dismissToast],
  );

  useEffect(() => {
    applyThemeToDom(theme);
  }, [theme]);

  const setActiveSquadId = useCallback((id: string | null) => {
    setActiveSquadIdState(id);
    try {
      if (id) {
        localStorage.setItem(ACTIVE_SQUAD_STORAGE_KEY, id);
      } else {
        localStorage.removeItem(ACTIVE_SQUAD_STORAGE_KEY);
      }
    } catch {
      // ignore
    }
  }, []);

  const refreshSquads = useCallback(async (): Promise<SquadRecord[]> => {
    const api = getMhxyApi();
    if (!api) return [];
    const list = await api.squad.list();
    setSquads(list);
    setActiveSquadIdState((prev) => {
      if (prev && list.some((s) => s.id === prev)) return prev;
      const next = list[0]?.id ?? null;
      try {
        if (next) localStorage.setItem(ACTIVE_SQUAD_STORAGE_KEY, next);
      } catch {
        // ignore
      }
      return next;
    });
    return list;
  }, []);

  const refreshCharacters = useCallback(async (): Promise<CharacterRecord[]> => {
    const api = getMhxyApi();
    if (!api) return [];
    const list = await api.character.list();
    setCharacters(list);
    setSelectedCharacterId((prev) => {
      if (prev && list.some((c) => c.id === prev)) return prev;
      return list[0]?.id ?? null;
    });
    return list;
  }, []);

  const refreshWorkspace = useCallback(async (): Promise<WorkspaceFileStatus | null> => {
    const api = getMhxyApi();
    if (!api) return null;
    const status = await api.workspace.getStatus();
    setWorkspaceStatus(status);
    return status;
  }, []);

  const refreshSettings = useCallback(async (): Promise<AppSettings | null> => {
    const api = getMhxyApi();
    if (!api) return null;
    const loaded = await api.settings.get();
    setSettings(loaded);
    if (loaded.theme === 'dark' || loaded.theme === 'light') {
      setTheme(loaded.theme);
    }
    return loaded;
  }, []);

  const refreshStallMonitor = useCallback(async (): Promise<void> => {
    const api = getMhxyApi();
    if (!api?.stallMonitor) return;
    const [statusRes, latestRes] = await Promise.allSettled([
      api.stallMonitor.getStatus(),
      api.stallMonitor.getLatest(),
    ]);
    if (statusRes.status === 'fulfilled') setStallMonitorStatus(statusRes.value);
    if (latestRes.status === 'fulfilled') setStallMonitorLatest(latestRes.value);
  }, []);

  const refreshCbgGold = useCallback(async (): Promise<void> => {
    const api = getMhxyApi();
    if (!api?.cbgGold) return;
    const [statusRes, latestRes] = await Promise.allSettled([
      api.cbgGold.getStatus(),
      api.cbgGold.getLatest(),
    ]);
    if (statusRes.status === 'fulfilled') setCbgGoldStatus(statusRes.value);
    if (latestRes.status === 'fulfilled') setCbgGoldLatest(latestRes.value);
  }, []);

  const refreshAll = useCallback(async () => {
    const api = getMhxyApi();
    if (!api) {
      setLoadingInitial(false);
      return;
    }
    try {
      const [
        infoRes,
        settingsRes,
        squadsRes,
        charsRes,
        wsRes,
        browserRes,
        stallStatusRes,
        stallLatestRes,
        cbgGoldStatusRes,
        cbgGoldLatestRes,
      ] = await Promise.allSettled([
        api.app.getInfo(),
        api.settings.get(),
        api.squad.list(),
        api.character.list(),
        api.workspace.getStatus(),
        api.cbg.getBrowserState(),
        api.stallMonitor ? api.stallMonitor.getStatus() : Promise.resolve(null),
        api.stallMonitor ? api.stallMonitor.getLatest() : Promise.resolve(null),
        api.cbgGold ? api.cbgGold.getStatus() : Promise.resolve(null),
        api.cbgGold ? api.cbgGold.getLatest() : Promise.resolve(null),
      ]);

      if (infoRes.status === 'fulfilled') setAppInfo(infoRes.value);
      if (settingsRes.status === 'fulfilled') {
        setSettings(settingsRes.value);
        if (settingsRes.value.theme === 'dark' || settingsRes.value.theme === 'light') {
          setTheme(settingsRes.value.theme);
        }
      }
      if (squadsRes.status === 'fulfilled') {
        const list = squadsRes.value;
        setSquads(list);
        setActiveSquadIdState((prev) => {
          if (prev && list.some((s) => s.id === prev)) return prev;
          return list[0]?.id ?? null;
        });
      }
      if (charsRes.status === 'fulfilled') {
        setCharacters(charsRes.value);
        setSelectedCharacterId((prev) => {
          if (prev && charsRes.value.some((c) => c.id === prev)) return prev;
          return charsRes.value[0]?.id ?? null;
        });
        // First-time onboarding: if no characters exist yet, land on Import or Squad smoothly
        if (charsRes.value.length === 0 && squadsRes.status === 'fulfilled' && squadsRes.value.length === 0) {
          setActivePage('import');
        }
      }
      if (wsRes.status === 'fulfilled') setWorkspaceStatus(wsRes.value);
      if (browserRes.status === 'fulfilled') setCbgBrowserState(browserRes.value);
      if (stallStatusRes.status === 'fulfilled' && stallStatusRes.value) {
        setStallMonitorStatus(stallStatusRes.value);
      }
      if (stallLatestRes.status === 'fulfilled' && stallLatestRes.value) {
        setStallMonitorLatest(stallLatestRes.value);
      }
      if (cbgGoldStatusRes.status === 'fulfilled' && cbgGoldStatusRes.value) {
        setCbgGoldStatus(cbgGoldStatusRes.value);
      }
      if (cbgGoldLatestRes.status === 'fulfilled' && cbgGoldLatestRes.value) {
        setCbgGoldLatest(cbgGoldLatestRes.value);
      }
    } catch (err) {
      notify('error', '初始化本地数据失败', formatError(err));
    } finally {
      setLoadingInitial(false);
    }
  }, [notify]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  // Subscribe to Main -> Renderer IPC push events cleanly
  useEffect(() => {
    const api = getMhxyApi();
    if (!api) return;

    const unsubWorkspace = api.workspace.onChanged((status) => {
      setWorkspaceStatus(status);
      if (status.parseErrors.length > 0) {
        notify(
          'warning',
          '同步目录存在文件解析错误',
          `${status.parseErrors[0].file}: ${status.parseErrors[0].error}`,
        );
      } else {
        notify('info', '同步工作区已自动热重载', status.workspaceDir);
      }
    });

    const unsubCbg = api.cbg.onBrowserEvent((event: CbgBrowserEvent) => {
      setCbgBrowserState(event.state);
      if (event.type === 'extracted' && event.snapshot) {
        setLastExtractedSnapshot(event.snapshot);
        notify('success', '已从内置浏览器提取角色数据', event.snapshot.basic.name);
      } else if (event.type === 'error' && event.error) {
        notify('error', '内置藏宝阁浏览器异常', event.error);
      }
    });

    const unsubStallMonitor = api.stallMonitor?.onEvent((event: StallMonitorEvent) => {
      if (event.type === 'status') {
        setStallMonitorStatus(event.status);
      } else if (event.type === 'log') {
        setStallMonitorStatus((prev) => {
          if (!prev) return prev;
          if (prev.recentLogs.some((entry) => entry.id === event.entry.id)) {
            return prev;
          }
          const nextLogs = [...prev.recentLogs, event.entry];
          return {
            ...prev,
            recentLogs: nextLogs.length > 200 ? nextLogs.slice(-200) : nextLogs,
          };
        });
      } else if (event.type === 'github_sync_status') {
        setStallMonitorStatus((prev) =>
          prev
            ? {
                ...prev,
                githubSync: event.githubSync,
              }
            : prev,
        );
      } else if (event.type === 'scan-finished') {
        setStallMonitorStatus(event.status);
        setStallMonitorLatest(event.result);
        if (event.result.status === 'ok') {
          if (event.result.vacantCount > 0) {
            notify(
              'success',
              `摆摊巡检发现 ${event.result.vacantCount} 个空位${
                event.result.newCount > 0 ? `（新增 ${event.result.newCount}）` : ''
              }`,
              `共扫描 ${event.result.totalScanned} 项 · 耗时 ${Math.round(event.result.durationSeconds)}s`,
            );
          } else {
            notify(
              'info',
              '本服摆摊扫描完成：当前暂无空位',
              `共扫描 ${event.result.totalScanned} 项 · 耗时 ${Math.round(event.result.durationSeconds)}s`,
            );
          }
        } else if (event.result.status === 'skipped_locked') {
          notify('info', '检测到屏幕锁定，已跳过本轮摆摊扫描');
        } else if (
          event.result.status === 'error' &&
          event.result.errorCode !== 'aborted' &&
          event.result.errorCode !== 'cancelled'
        ) {
          notify(
            'error',
            '本服摆摊扫描未完成',
            event.result.errorMessage || event.result.errorCode || '请查看环境体检与扫描日志',
          );
        }
      }
    });

    const unsubCbgGold = api.cbgGold?.onEvent((event: CbgGoldEvent) => {
      if (event.type === 'status') {
        setCbgGoldStatus(event.status);
      } else if (event.type === 'log') {
        setCbgGoldStatus((prev) => {
          if (!prev) return prev;
          if (prev.recentLogs.some((entry) => entry.id === event.entry.id)) {
            return prev;
          }
          const nextLogs = [...prev.recentLogs, event.entry];
          return {
            ...prev,
            recentLogs: nextLogs.length > 200 ? nextLogs.slice(-200) : nextLogs,
          };
        });
      } else if (event.type === 'session_updated') {
        setCbgGoldStatus(event.status);
      } else if (event.type === 'snapshot_updated') {
        setCbgGoldStatus(event.status);
        setCbgGoldLatest(event.snapshot);
      } else if (event.type === 'scan_finished') {
        setCbgGoldStatus(event.status);
        setCbgGoldLatest(event.snapshot);
        if (event.snapshot.scan.status === 'ok') {
          notify(
            event.snapshot.scan.qualified_count > 0 ? 'success' : 'info',
            `金币号扫描完成：共 ${event.snapshot.listings.length} 个（达标 ${event.snapshot.scan.qualified_count}）`,
            `新增 ${event.snapshot.scan.new_count} · 降价 ${event.snapshot.scan.price_drop_count} · 耗时 ${event.snapshot.scan.duration_seconds.toFixed(1)}s`,
          );
        } else if (
          event.snapshot.scan.status === 'session_expired' ||
          event.snapshot.scan.status === 'captcha_required' ||
          event.snapshot.scan.status === 'session_missing'
        ) {
          notify(
            'warning',
            '藏宝阁登录会话需要更新',
            event.snapshot.scan.error_message || '请前往「金币号监控」刷新登录并同步 Cookie',
          );
        }
      }
    });

    return () => {
      unsubWorkspace();
      unsubCbg();
      unsubStallMonitor?.();
      unsubCbgGold?.();
    };
  }, [notify]);

  const updateSettingsLocal = useCallback((next: AppSettings) => {
    setSettings(next);
    if (next.theme === 'dark' || next.theme === 'light') {
      setTheme(next.theme);
    }
  }, []);

  const toggleTheme = useCallback(async () => {
    const nextTheme: 'dark' | 'light' = theme === 'dark' ? 'light' : 'dark';
    setTheme(nextTheme);
    const api = getMhxyApi();
    if (api) {
      try {
        const saved = await api.settings.save({ theme: nextTheme });
        setSettings(saved);
      } catch {
        // Keep UI responsive even if backend save fails
      }
    }
  }, [theme]);

  const createSquad = useCallback(
    async (input: CreateSquadInput): Promise<SquadRecord | null> => {
      const api = getMhxyApi();
      if (!api) {
        notify('warning', '预览模式不可写入', '请在桌面客户端中创建队伍');
        return null;
      }
      try {
        const created = await api.squad.create(input);
        await refreshSquads();
        setActiveSquadId(created.id);
        notify('success', `已创建队伍「${created.name}」`);
        return created;
      } catch (err) {
        notify('error', '创建队伍失败', formatError(err));
        return null;
      }
    },
    [notify, refreshSquads, setActiveSquadId],
  );

  const updateSquad = useCallback(
    async (input: UpdateSquadInput): Promise<SquadRecord | null> => {
      const api = getMhxyApi();
      if (!api) return null;
      try {
        const updated = await api.squad.update(input);
        await refreshSquads();
        notify('success', `已更新队伍「${updated.name}」`);
        return updated;
      } catch (err) {
        notify('error', '更新队伍失败', formatError(err));
        return null;
      }
    },
    [notify, refreshSquads],
  );

  const deleteSquad = useCallback(
    async (id: string): Promise<boolean> => {
      const api = getMhxyApi();
      if (!api) return false;
      try {
        const res = await api.squad.delete(id);
        if (res.deleted) {
          await refreshSquads();
          await refreshCharacters();
          notify('success', '已删除队伍');
        }
        return res.deleted;
      } catch (err) {
        notify('error', '删除队伍失败', formatError(err));
        return false;
      }
    },
    [notify, refreshSquads, refreshCharacters],
  );

  const navigateToCharacter = useCallback((characterId: string) => {
    setSelectedCharacterId(characterId);
    setActivePage('characters');
  }, []);

  const openCreateSquadModal = useCallback((squadToEdit?: SquadRecord | null) => {
    setEditingSquad(squadToEdit ?? null);
    setCreateSquadModalOpen(true);
  }, []);

  const closeCreateSquadModal = useCallback(() => {
    setCreateSquadModalOpen(false);
    setEditingSquad(null);
  }, []);

  const clearLastExtractedSnapshot = useCallback(() => {
    setLastExtractedSnapshot(null);
  }, []);

  const activeSquad = useMemo(
    () => squads.find((s) => s.id === activeSquadId) ?? null,
    [squads, activeSquadId],
  );

  const value = useMemo<AppContextValue>(
    () => ({
      isElectron,
      loadingInitial,
      activePage,
      setActivePage,
      appInfo,
      settings,
      theme,
      toggleTheme,
      updateSettingsLocal,
      squads,
      activeSquadId,
      activeSquad,
      setActiveSquadId,
      characters,
      selectedCharacterId,
      setSelectedCharacterId,
      navigateToCharacter,
      workspaceStatus,
      cbgBrowserState,
      stallMonitorStatus,
      stallMonitorLatest,
      refreshStallMonitor,
      setStallMonitorStatusLocal: setStallMonitorStatus,
      setStallMonitorLatestLocal: setStallMonitorLatest,
      cbgGoldStatus,
      cbgGoldLatest,
      refreshCbgGold,
      setCbgGoldStatusLocal: setCbgGoldStatus,
      setCbgGoldLatestLocal: setCbgGoldLatest,
      lastExtractedSnapshot,
      clearLastExtractedSnapshot,
      createSquadModalOpen,
      editingSquad,
      openCreateSquadModal,
      closeCreateSquadModal,
      refreshAll,
      refreshSquads,
      refreshCharacters,
      refreshWorkspace,
      refreshSettings,
      createSquad,
      updateSquad,
      deleteSquad,
      toasts,
      notify,
      dismissToast,
    }),
    [
      isElectron,
      loadingInitial,
      activePage,
      appInfo,
      settings,
      theme,
      toggleTheme,
      updateSettingsLocal,
      squads,
      activeSquadId,
      activeSquad,
      setActiveSquadId,
      characters,
      selectedCharacterId,
      navigateToCharacter,
      workspaceStatus,
      cbgBrowserState,
      stallMonitorStatus,
      stallMonitorLatest,
      refreshStallMonitor,
      cbgGoldStatus,
      cbgGoldLatest,
      refreshCbgGold,
      lastExtractedSnapshot,
      clearLastExtractedSnapshot,
      createSquadModalOpen,
      editingSquad,
      openCreateSquadModal,
      closeCreateSquadModal,
      refreshAll,
      refreshSquads,
      refreshCharacters,
      refreshWorkspace,
      refreshSettings,
      createSquad,
      updateSquad,
      deleteSquad,
      toasts,
      notify,
      dismissToast,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useApp must be used inside AppProvider');
  }
  return ctx;
}
