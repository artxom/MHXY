import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import {
  IPC_CHANNELS,
  IPC_EVENTS,
  type AppInfoResponse,
  type MhxyApi,
} from '../src/shared/ipc';
import type {
  AppSettings,
  CbgBrowserEvent,
  CbgGoldEvent,
  ChatStreamEvent,
  StallMonitorEvent,
  WorkspaceFileStatus,
} from '../src/shared/types';
import { createCbgService, type CbgServiceInternalContract } from './services/cbg';
import {
  createCbgGoldService,
  type CbgGoldServiceContract,
} from './services/cbg-gold';
import { createEngineService } from './services/engine';
import { createLlmService } from './services/llm';
import {
  createStallMonitorService,
  type StallMonitorServiceContract,
} from './services/stall-monitor';
import {
  createStorageService,
  type StorageInternalApi,
} from './services/storage';

// ============================================================================
// Service Module Contracts (implemented by downstream workers in
// electron/services/{storage,cbg,engine,llm}/index.ts)
// ============================================================================

export interface MainEventEmitter {
  emitChatStream(event: ChatStreamEvent): void;
  emitCbgBrowserEvent(event: CbgBrowserEvent): void;
  emitWorkspaceChanged(status: WorkspaceFileStatus): void;
  emitStallMonitorEvent?(event: StallMonitorEvent): void;
  emitCbgGoldEvent?(event: CbgGoldEvent): void;
}

export interface StorageServiceContract {
  squad: MhxyApi['squad'];
  character: MhxyApi['character'];
  workspace: Omit<MhxyApi['workspace'], 'onChanged' | 'pickDirectory'> & {
    setDirectory(dirPath: string): Promise<WorkspaceFileStatus>;
  };
  memory: MhxyApi['memory'];
  settings: MhxyApi['settings'];
  dispose(): Promise<void> | void;
}

export interface CbgServiceContract {
  cbg: Omit<MhxyApi['cbg'], 'onBrowserEvent'>;
  dispose(): Promise<void> | void;
}

export interface EngineServiceContract {
  engine: MhxyApi['engine'];
}

export interface LlmServiceContract {
  llm: Omit<MhxyApi['llm'], 'onChatStream'>;
  dispose(): Promise<void> | void;
}

export interface ServiceRegistry {
  storage?: StorageInternalApi;
  cbg?: CbgServiceInternalContract;
  engine?: EngineServiceContract;
  llm?: LlmServiceContract;
  stallMonitor?: StallMonitorServiceContract;
  cbgGold?: CbgGoldServiceContract;
}

// ============================================================================
// Bootstrap State & Helpers
// ============================================================================

let mainWindow: BrowserWindow | null = null;
const services: ServiceRegistry = {};

function resolveDefaultSyncWorkspaceDir(): string {
  if (app.isPackaged) {
    const userWorkspace = path.join(app.getPath('userData'), 'sync-workspace');
    const bundledWorkspace = path.join(process.resourcesPath, 'sync-workspace');
    if (!fs.existsSync(userWorkspace) && fs.existsSync(bundledWorkspace)) {
      fs.cpSync(bundledWorkspace, userWorkspace, { recursive: true });
    }
    return userWorkspace;
  }
  return path.resolve(app.getAppPath(), 'sync-workspace');
}

function getDbPath(): string {
  return path.join(app.getPath('userData'), 'mhxy-analyzer.sqlite');
}

function getDefaultSettings(): AppSettings {
  return {
    syncWorkspaceDir: resolveDefaultSyncWorkspaceDir(),
    activePriceProfile: 'default-server',
    theme: 'dark',
    llm: {
      reasoning: {
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: '',
        model: 'deepseek-reasoner',
        temperature: 0.3,
        maxTokens: 4096,
        timeoutMs: 120000,
      },
      fast: {
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: '',
        model: 'deepseek-chat',
        temperature: 0.2,
        maxTokens: 2048,
        timeoutMs: 45000,
      },
      autoDistillMemory: true,
      contextTopK: 6,
    },
  };
}

let fallbackSettings: AppSettings | null = null;

function requireService<T>(service: T | undefined, serviceName: string): T {
  if (!service) {
    throw new Error(
      `[MHXY] Service "${serviceName}" is not wired yet. Implement electron/services/${serviceName}/index.ts and mount it in electron/main.ts.`,
    );
  }
  return service;
}

function sendToMainWindow(channel: string, payload: unknown): void {
  if (
    mainWindow &&
    !mainWindow.isDestroyed() &&
    !mainWindow.webContents.isDestroyed()
  ) {
    mainWindow.webContents.send(channel, payload);
  }
}

export const mainEvents: MainEventEmitter = {
  emitChatStream(event) {
    sendToMainWindow(IPC_EVENTS.LLM_CHAT_STREAM, event);
  },
  emitCbgBrowserEvent(event) {
    sendToMainWindow(IPC_EVENTS.CBG_BROWSER_EVENT, event);
  },
  emitWorkspaceChanged(status) {
    sendToMainWindow(IPC_EVENTS.WORKSPACE_CHANGED, status);
  },
  emitStallMonitorEvent(event) {
    sendToMainWindow(IPC_EVENTS.STALL_MONITOR_EVENT, event);
  },
  emitCbgGoldEvent(event) {
    sendToMainWindow(IPC_EVENTS.CBG_GOLD_EVENT, event);
  },
};

// ============================================================================
// IPC Registration (matches frozen src/shared/ipc.ts 1:1)
// ============================================================================

function registerIpcHandlers(): void {
  // --- App ---
  ipcMain.handle(IPC_CHANNELS.APP_GET_INFO, async (): Promise<AppInfoResponse> => {
    const activeSettings = services.storage
      ? await services.storage.settings.get()
      : (fallbackSettings ?? getDefaultSettings());

    return {
      name: app.getName(),
      version: app.getVersion(),
      electronVersion: process.versions.electron,
      nodeVersion: process.versions.node,
      platform: process.platform,
      userDataDir: app.getPath('userData'),
      dbPath: getDbPath(),
      syncWorkspaceDir: activeSettings.syncWorkspaceDir,
      servicesReady: {
        storage: Boolean(services.storage),
        cbg: Boolean(services.cbg),
        engine: Boolean(services.engine),
        llm: Boolean(services.llm),
        stallMonitor: Boolean(services.stallMonitor),
        cbgGold: Boolean(services.cbgGold),
      },
    };
  });

  ipcMain.handle(IPC_CHANNELS.APP_OPEN_EXTERNAL, async (_event, url: string) => {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error(`Blocked non-HTTP(S) external URL: ${parsed.protocol}`);
    }
    await shell.openExternal(url);
  });

  // --- CBG ---
  ipcMain.handle(IPC_CHANNELS.CBG_PARSE_URL, (_e, url) =>
    requireService(services.cbg, 'cbg').cbg.parseUrl(url),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_IMPORT_DIRECT, (_e, url) =>
    requireService(services.cbg, 'cbg').cbg.importDirect(url),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_OPEN_BROWSER, (_e, url) =>
    requireService(services.cbg, 'cbg').cbg.openBrowser(url),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_CLOSE_BROWSER, () =>
    requireService(services.cbg, 'cbg').cbg.closeBrowser(),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_GET_BROWSER_STATE, () =>
    requireService(services.cbg, 'cbg').cbg.getBrowserState(),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_EXTRACT_FROM_BROWSER, () =>
    requireService(services.cbg, 'cbg').cbg.extractFromBrowser(),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_IMPORT_JSON, (_e, rawJson, sourceUrl) =>
    requireService(services.cbg, 'cbg').cbg.importJson(rawJson, sourceUrl),
  );

  // --- Squad ---
  ipcMain.handle(IPC_CHANNELS.SQUAD_LIST, () =>
    requireService(services.storage, 'storage').squad.list(),
  );
  ipcMain.handle(IPC_CHANNELS.SQUAD_GET, (_e, id) =>
    requireService(services.storage, 'storage').squad.get(id),
  );
  ipcMain.handle(IPC_CHANNELS.SQUAD_CREATE, (_e, input) =>
    requireService(services.storage, 'storage').squad.create(input),
  );
  ipcMain.handle(IPC_CHANNELS.SQUAD_UPDATE, (_e, input) =>
    requireService(services.storage, 'storage').squad.update(input),
  );
  ipcMain.handle(IPC_CHANNELS.SQUAD_DELETE, (_e, id) =>
    requireService(services.storage, 'storage').squad.delete(id),
  );
  ipcMain.handle(IPC_CHANNELS.SQUAD_SET_MEMBERS, (_e, squadId, memberIds) =>
    requireService(services.storage, 'storage').squad.setMembers(squadId, memberIds),
  );

  // --- Character & Snapshots ---
  ipcMain.handle(IPC_CHANNELS.CHARACTER_LIST, (_e, filter) =>
    requireService(services.storage, 'storage').character.list(filter),
  );
  ipcMain.handle(IPC_CHANNELS.CHARACTER_GET, (_e, id) =>
    requireService(services.storage, 'storage').character.get(id),
  );
  ipcMain.handle(IPC_CHANNELS.CHARACTER_SAVE_SNAPSHOT, (_e, input) =>
    requireService(services.storage, 'storage').character.saveSnapshot(input),
  );
  ipcMain.handle(IPC_CHANNELS.CHARACTER_UPDATE, (_e, input) =>
    requireService(services.storage, 'storage').character.update(input),
  );
  ipcMain.handle(IPC_CHANNELS.CHARACTER_DELETE, (_e, id) =>
    requireService(services.storage, 'storage').character.delete(id),
  );
  ipcMain.handle(IPC_CHANNELS.CHARACTER_LIST_SNAPSHOTS, (_e, characterId) =>
    requireService(services.storage, 'storage').character.listSnapshots(characterId),
  );
  ipcMain.handle(IPC_CHANNELS.CHARACTER_DIFF_SNAPSHOTS, (_e, fromId, toId) =>
    requireService(services.storage, 'storage').character.diffSnapshots(fromId, toId),
  );

  // --- Deterministic Engine ---
  ipcMain.handle(IPC_CHANNELS.ENGINE_ANALYZE_CHARACTER, (_e, input) =>
    requireService(services.engine, 'engine').engine.analyzeCharacter(input),
  );
  ipcMain.handle(IPC_CHANNELS.ENGINE_ANALYZE_SQUAD, (_e, input) =>
    requireService(services.engine, 'engine').engine.analyzeSquad(input),
  );
  ipcMain.handle(IPC_CHANNELS.ENGINE_COMPARE_CANDIDATES, (_e, input) =>
    requireService(services.engine, 'engine').engine.compareCandidates(input),
  );
  ipcMain.handle(IPC_CHANNELS.ENGINE_CALC_GEM_UPGRADE, (_e, input) =>
    requireService(services.engine, 'engine').engine.calcGemUpgrade(input),
  );
  ipcMain.handle(IPC_CHANNELS.ENGINE_CALC_CULTIVATION, (_e, input) =>
    requireService(services.engine, 'engine').engine.calcCultivation(input),
  );
  ipcMain.handle(IPC_CHANNELS.ENGINE_CHECK_SPEED_CHAIN, (_e, squadId) =>
    requireService(services.engine, 'engine').engine.checkSpeedChain(squadId),
  );
  ipcMain.handle(IPC_CHANNELS.ENGINE_CHECK_STUNT_COVERAGE, (_e, squadId) =>
    requireService(services.engine, 'engine').engine.checkStuntCoverage(squadId),
  );
  ipcMain.handle(IPC_CHANNELS.ENGINE_CHECK_PET_POOL, (_e, squadId) =>
    requireService(services.engine, 'engine').engine.checkPetPool(squadId),
  );

  // --- Sync-Workspace & Prices ---
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_GET_STATUS, () =>
    requireService(services.storage, 'storage').workspace.getStatus(),
  );
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_RELOAD, () =>
    requireService(services.storage, 'storage').workspace.reload(),
  );
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_PICK_DIRECTORY, async () => {
    const dialogOptions: Electron.OpenDialogOptions = {
      title: '选择 sync-workspace 同步目录',
      properties: ['openDirectory', 'createDirectory'],
    };
    const result = mainWindow
      ? await dialog.showOpenDialog(mainWindow, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions);
    if (result.canceled || result.filePaths.length === 0) {
      return { canceled: true };
    }
    const picked = result.filePaths[0];
    if (services.storage) {
      const status = await services.storage.workspace.setDirectory(picked);
      return { canceled: false, path: picked, status };
    }
    fallbackSettings = {
      ...(fallbackSettings ?? getDefaultSettings()),
      syncWorkspaceDir: picked,
    };
    return { canceled: false, path: picked };
  });
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_LIST_PRICES, () =>
    requireService(services.storage, 'storage').workspace.listPrices(),
  );
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_GET_PRICES, (_e, profileId) =>
    requireService(services.storage, 'storage').workspace.getPrices(profileId),
  );
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_SAVE_PRICES, (_e, prices) =>
    requireService(services.storage, 'storage').workspace.savePrices(prices),
  );
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_LIST_KNOWLEDGE, () =>
    requireService(services.storage, 'storage').workspace.listKnowledge(),
  );
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_READ_KNOWLEDGE, (_e, relativePath) =>
    requireService(services.storage, 'storage').workspace.readKnowledge(relativePath),
  );
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_SAVE_KNOWLEDGE, (_e, relativePath, content) =>
    requireService(services.storage, 'storage').workspace.saveKnowledge(
      relativePath,
      content,
    ),
  );
  ipcMain.handle(IPC_CHANNELS.WORKSPACE_SEARCH, (_e, input) =>
    requireService(services.storage, 'storage').workspace.search(input),
  );

  // --- Long-Term Memory Ledger ---
  ipcMain.handle(IPC_CHANNELS.MEMORY_LIST, (_e, filter) =>
    requireService(services.storage, 'storage').memory.list(filter),
  );
  ipcMain.handle(IPC_CHANNELS.MEMORY_CREATE, (_e, input) =>
    requireService(services.storage, 'storage').memory.create(input),
  );
  ipcMain.handle(IPC_CHANNELS.MEMORY_UPDATE, (_e, input) =>
    requireService(services.storage, 'storage').memory.update(input),
  );
  ipcMain.handle(IPC_CHANNELS.MEMORY_DELETE, (_e, id) =>
    requireService(services.storage, 'storage').memory.delete(id),
  );
  ipcMain.handle(IPC_CHANNELS.MEMORY_APPROVE_PROPOSAL, (_e, id, editedContent) =>
    requireService(services.storage, 'storage').memory.approveProposal(
      id,
      editedContent,
    ),
  );
  ipcMain.handle(IPC_CHANNELS.MEMORY_EXPORT_MARKDOWN, (_e, scope, scopeId) =>
    requireService(services.storage, 'storage').memory.exportMarkdown(scope, scopeId),
  );

  // --- LLM Advisor ---
  ipcMain.handle(IPC_CHANNELS.LLM_LIST_SESSIONS, (_e, filter) =>
    requireService(services.llm, 'llm').llm.listSessions(filter),
  );
  ipcMain.handle(IPC_CHANNELS.LLM_CREATE_SESSION, (_e, input) =>
    requireService(services.llm, 'llm').llm.createSession(input),
  );
  ipcMain.handle(IPC_CHANNELS.LLM_DELETE_SESSION, (_e, sessionId) =>
    requireService(services.llm, 'llm').llm.deleteSession(sessionId),
  );
  ipcMain.handle(IPC_CHANNELS.LLM_GET_MESSAGES, (_e, sessionId) =>
    requireService(services.llm, 'llm').llm.getMessages(sessionId),
  );
  ipcMain.handle(IPC_CHANNELS.LLM_SEND_MESSAGE, (_e, input) =>
    requireService(services.llm, 'llm').llm.sendMessage(input),
  );
  ipcMain.handle(IPC_CHANNELS.LLM_ABORT_STREAM, (_e, sessionId) =>
    requireService(services.llm, 'llm').llm.abortStream(sessionId),
  );
  ipcMain.handle(IPC_CHANNELS.LLM_TEST_CONNECTION, (_e, slot, overrideConfig) =>
    requireService(services.llm, 'llm').llm.testConnection(slot, overrideConfig),
  );
  ipcMain.handle(IPC_CHANNELS.LLM_DISTILL_MEMORY, (_e, sessionId) =>
    requireService(services.llm, 'llm').llm.distillMemory(sessionId),
  );

  // --- Settings ---
  ipcMain.handle(IPC_CHANNELS.SETTINGS_GET, async () => {
    if (services.storage) {
      return services.storage.settings.get();
    }
    fallbackSettings ??= getDefaultSettings();
    return fallbackSettings;
  });

  ipcMain.handle(
    IPC_CHANNELS.SETTINGS_SAVE,
    async (_e, patch: Partial<AppSettings>) => {
      if (services.storage) {
        return services.storage.settings.save(patch);
      }
      fallbackSettings = {
        ...(fallbackSettings ?? getDefaultSettings()),
        ...patch,
      };
      return fallbackSettings;
    },
  );

  // --- Stall Monitor (macOS 本服摆摊空位监控) ---
  ipcMain.handle(IPC_CHANNELS.STALL_MONITOR_GET_STATUS, () =>
    requireService(services.stallMonitor, 'stall-monitor').stallMonitor.getStatus(),
  );
  ipcMain.handle(IPC_CHANNELS.STALL_MONITOR_GET_CONFIG, () =>
    requireService(services.stallMonitor, 'stall-monitor').stallMonitor.getConfig(),
  );
  ipcMain.handle(IPC_CHANNELS.STALL_MONITOR_SAVE_CONFIG, (_e, patch) =>
    requireService(services.stallMonitor, 'stall-monitor').stallMonitor.saveConfig(
      patch,
    ),
  );
  ipcMain.handle(IPC_CHANNELS.STALL_MONITOR_GET_LATEST, () =>
    requireService(services.stallMonitor, 'stall-monitor').stallMonitor.getLatest(),
  );
  ipcMain.handle(IPC_CHANNELS.STALL_MONITOR_DOCTOR, () =>
    requireService(services.stallMonitor, 'stall-monitor').stallMonitor.doctor(),
  );
  ipcMain.handle(IPC_CHANNELS.STALL_MONITOR_TEST_NOTIFY, (_e, onlyChannels) =>
    requireService(services.stallMonitor, 'stall-monitor').stallMonitor.testNotify(
      onlyChannels,
    ),
  );
  ipcMain.handle(IPC_CHANNELS.STALL_MONITOR_SCAN_NOW, (_e, options) =>
    requireService(services.stallMonitor, 'stall-monitor').stallMonitor.scanNow(
      options,
    ),
  );
  ipcMain.handle(IPC_CHANNELS.STALL_MONITOR_STOP_SCAN, () =>
    requireService(services.stallMonitor, 'stall-monitor').stallMonitor.stopScan(),
  );
  ipcMain.handle(IPC_CHANNELS.STALL_MONITOR_START_POLLING, (_e, options) =>
    requireService(services.stallMonitor, 'stall-monitor').stallMonitor.startPolling(
      options,
    ),
  );
  ipcMain.handle(IPC_CHANNELS.STALL_MONITOR_STOP_POLLING, () =>
    requireService(services.stallMonitor, 'stall-monitor').stallMonitor.stopPolling(),
  );
  ipcMain.handle(IPC_CHANNELS.STALL_MONITOR_CLEAR_LOGS, () =>
    requireService(services.stallMonitor, 'stall-monitor').stallMonitor.clearLogs(),
  );
  ipcMain.handle(IPC_CHANNELS.STALL_MONITOR_OPEN_PRIVACY, (_e, pane) =>
    requireService(
      services.stallMonitor,
      'stall-monitor',
    ).stallMonitor.openPrivacySettings(pane),
  );
  ipcMain.handle(IPC_CHANNELS.STALL_MONITOR_GET_INVENTORY, () =>
    requireService(
      services.stallMonitor,
      'stall-monitor',
    ).stallMonitor.getInventory(),
  );
  ipcMain.handle(IPC_CHANNELS.STALL_MONITOR_GET_CATALOG, () =>
    requireService(
      services.stallMonitor,
      'stall-monitor',
    ).stallMonitor.getCatalog(),
  );
  ipcMain.handle(
    IPC_CHANNELS.STALL_MONITOR_PARSE_INVENTORY_SCREENSHOT,
    (_e, input) =>
      requireService(
        services.stallMonitor,
        'stall-monitor',
      ).stallMonitor.parseInventoryScreenshot(input),
  );
  ipcMain.handle(
    IPC_CHANNELS.STALL_MONITOR_APPLY_INVENTORY_ITEMS,
    (_e, input) =>
      requireService(
        services.stallMonitor,
        'stall-monitor',
      ).stallMonitor.applyInventoryItems(input),
  );
  ipcMain.handle(
    IPC_CHANNELS.STALL_MONITOR_ADJUST_INVENTORY_ITEM,
    (_e, input) =>
      requireService(
        services.stallMonitor,
        'stall-monitor',
      ).stallMonitor.adjustInventoryItem(input),
  );
  ipcMain.handle(IPC_CHANNELS.STALL_MONITOR_CLEAR_INVENTORY, (_e, input) =>
    requireService(
      services.stallMonitor,
      'stall-monitor',
    ).stallMonitor.clearInventory(input),
  );
  ipcMain.handle(
    IPC_CHANNELS.STALL_MONITOR_LEARN_INVENTORY_TEMPLATE,
    (_e, input) =>
      requireService(
        services.stallMonitor,
        'stall-monitor',
      ).stallMonitor.learnInventoryTemplate(input),
  );
  ipcMain.handle(IPC_CHANNELS.STALL_MONITOR_SYNC_GITHUB, (_e, options) =>
    requireService(
      services.stallMonitor,
      'stall-monitor',
    ).stallMonitor.syncGitHub(options),
  );

  // --- CBG Gold Account Monitor (藏宝阁金币号监控) ---
  ipcMain.handle(IPC_CHANNELS.CBG_GOLD_GET_STATUS, () =>
    requireService(services.cbgGold, 'cbg-gold').cbgGold.getStatus(),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_GOLD_GET_CONFIG, () =>
    requireService(services.cbgGold, 'cbg-gold').cbgGold.getConfig(),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_GOLD_SAVE_CONFIG, (_e, patch) =>
    requireService(services.cbgGold, 'cbg-gold').cbgGold.saveConfig(patch),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_GOLD_GET_LATEST, () =>
    requireService(services.cbgGold, 'cbg-gold').cbgGold.getLatest(),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_GOLD_LIST_SERVERS, () =>
    requireService(services.cbgGold, 'cbg-gold').cbgGold.listServers(),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_GOLD_OPEN_LOGIN_WINDOW, (_e, serverId) =>
    requireService(services.cbgGold, 'cbg-gold').cbgGold.openLoginWindow(serverId),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_GOLD_SYNC_SESSION, (_e, options) =>
    requireService(services.cbgGold, 'cbg-gold').cbgGold.syncSession(options),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_GOLD_GET_SESSION_STATUS, (_e, options) =>
    requireService(services.cbgGold, 'cbg-gold').cbgGold.getSessionStatus(options),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_GOLD_SCAN_NOW, (_e, options) =>
    requireService(services.cbgGold, 'cbg-gold').cbgGold.scanNow(options),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_GOLD_STOP_SCAN, () =>
    requireService(services.cbgGold, 'cbg-gold').cbgGold.stopScan(),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_GOLD_REEVALUATE, (_e, options) =>
    requireService(services.cbgGold, 'cbg-gold').cbgGold.reevaluate(options),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_GOLD_SYNC_CLOUD, (_e, options) =>
    requireService(services.cbgGold, 'cbg-gold').cbgGold.syncCloud(options),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_GOLD_GET_LAUNCHD_STATUS, () =>
    requireService(services.cbgGold, 'cbg-gold').cbgGold.getLaunchdStatus(),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_GOLD_INSTALL_LAUNCHD, (_e, intervalSeconds) =>
    requireService(services.cbgGold, 'cbg-gold').cbgGold.installLaunchd(
      intervalSeconds,
    ),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_GOLD_UNINSTALL_LAUNCHD, () =>
    requireService(services.cbgGold, 'cbg-gold').cbgGold.uninstallLaunchd(),
  );
  ipcMain.handle(IPC_CHANNELS.CBG_GOLD_CLEAR_LOGS, () =>
    requireService(services.cbgGold, 'cbg-gold').cbgGold.clearLogs(),
  );
}

// ============================================================================
// Service Initialization Hook
// ============================================================================

async function initializeServices(): Promise<void> {
  fallbackSettings = getDefaultSettings();

  const storage = await createStorageService({
    dbPath: getDbPath(),
    defaultWorkspaceDir: resolveDefaultSyncWorkspaceDir(),
    events: mainEvents,
  });
  const cbg = createCbgService({
    events: mainEvents,
    cacheDir: path.join(app.getPath('userData'), 'cbg-cache'),
  });
  const engine = createEngineService({ storage });
  const llm = createLlmService({ storage, engine, events: mainEvents });
  const stallMonitor = createStallMonitorService({
    events: mainEvents,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
  });
  const cbgGold = createCbgGoldService({
    events: mainEvents,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    browserManager: cbg.getBrowserManager(),
    dictManager: cbg.getDictionaryManager(),
  });

  services.storage = storage;
  services.cbg = cbg;
  services.engine = engine;
  services.llm = llm;
  services.stallMonitor = stallMonitor;
  services.cbgGold = cbgGold;
}

// ============================================================================
// Window Lifecycle
// ============================================================================

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1120,
    minHeight: 720,
    backgroundColor: '#0c1017',
    title: 'MHXY 藏宝阁五开分析与低成本提升顾问',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    void win.loadURL(devServerUrl);
  } else {
    void win.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  return win;
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  void app.whenReady().then(async () => {
    await initializeServices();
    registerIpcHandlers();
    mainWindow = createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        mainWindow = createMainWindow();
      }
    });
  });

  let isQuitting = false;

  app.on('window-all-closed', () => {
    if (isQuitting || process.platform !== 'darwin') {
      app.quit();
    }
  });

  app.on('before-quit', (event) => {
    if (isQuitting) {
      return;
    }
    isQuitting = true;
    event.preventDefault();

    const withTimeout = async (
      task: Promise<unknown>,
      timeoutMs: number,
    ): Promise<void> => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        await Promise.race([
          task.catch(() => undefined),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, timeoutMs);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    // 1. Flush SQLite synchronously first so no pending writes can be lost
    try {
      services.storage?.flush();
    } catch {
      // continue graceful shutdown
    }

    // 2. Dispose LLM & CBG first (aborts active streams/browsers before closing DB),
    //    then flush + close storage, then exit cleanly so macOS never leaves a 0-window zombie.
    void (async () => {
      await withTimeout(
        Promise.allSettled([
          Promise.resolve(services.llm?.dispose()),
          Promise.resolve(services.cbg?.dispose()),
          Promise.resolve(services.stallMonitor?.dispose()),
          Promise.resolve(services.cbgGold?.dispose()),
        ]),
        3000,
      );
      await withTimeout(Promise.resolve(services.storage?.dispose()), 3000);
      app.exit(0);
    })();
  });
}
