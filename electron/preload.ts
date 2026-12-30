import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  IPC_CHANNELS,
  IPC_EVENTS,
  type MhxyApi,
  type UnsubscribeFn,
} from '../src/shared/ipc';
import type {
  CbgBrowserEvent,
  CbgGoldEvent,
  ChatStreamEvent,
  StallMonitorEvent,
  WorkspaceFileStatus,
} from '../src/shared/types';

function subscribe<T>(
  channel: string,
  listener: (payload: T) => void,
): UnsubscribeFn {
  const wrapped = (_event: IpcRendererEvent, payload: T) => {
    listener(payload);
  };
  ipcRenderer.on(channel, wrapped);
  return () => {
    ipcRenderer.removeListener(channel, wrapped);
  };
}

const mhxyApi: MhxyApi = {
  app: {
    getInfo: () => ipcRenderer.invoke(IPC_CHANNELS.APP_GET_INFO),
    openExternal: (url) => ipcRenderer.invoke(IPC_CHANNELS.APP_OPEN_EXTERNAL, url),
  },

  cbg: {
    parseUrl: (url) => ipcRenderer.invoke(IPC_CHANNELS.CBG_PARSE_URL, url),
    importDirect: (url) => ipcRenderer.invoke(IPC_CHANNELS.CBG_IMPORT_DIRECT, url),
    openBrowser: (url) => ipcRenderer.invoke(IPC_CHANNELS.CBG_OPEN_BROWSER, url),
    closeBrowser: () => ipcRenderer.invoke(IPC_CHANNELS.CBG_CLOSE_BROWSER),
    getBrowserState: () => ipcRenderer.invoke(IPC_CHANNELS.CBG_GET_BROWSER_STATE),
    extractFromBrowser: () =>
      ipcRenderer.invoke(IPC_CHANNELS.CBG_EXTRACT_FROM_BROWSER),
    importJson: (rawJson, sourceUrl) =>
      ipcRenderer.invoke(IPC_CHANNELS.CBG_IMPORT_JSON, rawJson, sourceUrl),
    onBrowserEvent: (listener) =>
      subscribe<CbgBrowserEvent>(IPC_EVENTS.CBG_BROWSER_EVENT, listener),
  },

  squad: {
    list: () => ipcRenderer.invoke(IPC_CHANNELS.SQUAD_LIST),
    get: (id) => ipcRenderer.invoke(IPC_CHANNELS.SQUAD_GET, id),
    create: (input) => ipcRenderer.invoke(IPC_CHANNELS.SQUAD_CREATE, input),
    update: (input) => ipcRenderer.invoke(IPC_CHANNELS.SQUAD_UPDATE, input),
    delete: (id) => ipcRenderer.invoke(IPC_CHANNELS.SQUAD_DELETE, id),
    setMembers: (squadId, memberIds) =>
      ipcRenderer.invoke(IPC_CHANNELS.SQUAD_SET_MEMBERS, squadId, memberIds),
  },

  character: {
    list: (filter) => ipcRenderer.invoke(IPC_CHANNELS.CHARACTER_LIST, filter),
    get: (id) => ipcRenderer.invoke(IPC_CHANNELS.CHARACTER_GET, id),
    saveSnapshot: (input) =>
      ipcRenderer.invoke(IPC_CHANNELS.CHARACTER_SAVE_SNAPSHOT, input),
    update: (input) => ipcRenderer.invoke(IPC_CHANNELS.CHARACTER_UPDATE, input),
    delete: (id) => ipcRenderer.invoke(IPC_CHANNELS.CHARACTER_DELETE, id),
    listSnapshots: (characterId) =>
      ipcRenderer.invoke(IPC_CHANNELS.CHARACTER_LIST_SNAPSHOTS, characterId),
    diffSnapshots: (fromSnapshotId, toSnapshotId) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.CHARACTER_DIFF_SNAPSHOTS,
        fromSnapshotId,
        toSnapshotId,
      ),
  },

  engine: {
    analyzeCharacter: (input) =>
      ipcRenderer.invoke(IPC_CHANNELS.ENGINE_ANALYZE_CHARACTER, input),
    analyzeSquad: (input) =>
      ipcRenderer.invoke(IPC_CHANNELS.ENGINE_ANALYZE_SQUAD, input),
    compareCandidates: (input) =>
      ipcRenderer.invoke(IPC_CHANNELS.ENGINE_COMPARE_CANDIDATES, input),
    calcGemUpgrade: (input) =>
      ipcRenderer.invoke(IPC_CHANNELS.ENGINE_CALC_GEM_UPGRADE, input),
    calcCultivation: (input) =>
      ipcRenderer.invoke(IPC_CHANNELS.ENGINE_CALC_CULTIVATION, input),
    checkSpeedChain: (squadId) =>
      ipcRenderer.invoke(IPC_CHANNELS.ENGINE_CHECK_SPEED_CHAIN, squadId),
    checkStuntCoverage: (squadId) =>
      ipcRenderer.invoke(IPC_CHANNELS.ENGINE_CHECK_STUNT_COVERAGE, squadId),
    checkPetPool: (squadId) =>
      ipcRenderer.invoke(IPC_CHANNELS.ENGINE_CHECK_PET_POOL, squadId),
  },

  workspace: {
    getStatus: () => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_GET_STATUS),
    reload: () => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_RELOAD),
    pickDirectory: () => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_PICK_DIRECTORY),
    listPrices: () => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_LIST_PRICES),
    getPrices: (profileId) =>
      ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_GET_PRICES, profileId),
    savePrices: (prices) =>
      ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_SAVE_PRICES, prices),
    listKnowledge: () => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_LIST_KNOWLEDGE),
    readKnowledge: (relativePath) =>
      ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_READ_KNOWLEDGE, relativePath),
    saveKnowledge: (relativePath, content) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.WORKSPACE_SAVE_KNOWLEDGE,
        relativePath,
        content,
      ),
    search: (input) => ipcRenderer.invoke(IPC_CHANNELS.WORKSPACE_SEARCH, input),
    onChanged: (listener) =>
      subscribe<WorkspaceFileStatus>(IPC_EVENTS.WORKSPACE_CHANGED, listener),
  },

  memory: {
    list: (filter) => ipcRenderer.invoke(IPC_CHANNELS.MEMORY_LIST, filter),
    create: (input) => ipcRenderer.invoke(IPC_CHANNELS.MEMORY_CREATE, input),
    update: (input) => ipcRenderer.invoke(IPC_CHANNELS.MEMORY_UPDATE, input),
    delete: (id) => ipcRenderer.invoke(IPC_CHANNELS.MEMORY_DELETE, id),
    approveProposal: (id, editedContent) =>
      ipcRenderer.invoke(IPC_CHANNELS.MEMORY_APPROVE_PROPOSAL, id, editedContent),
    exportMarkdown: (scope, scopeId) =>
      ipcRenderer.invoke(IPC_CHANNELS.MEMORY_EXPORT_MARKDOWN, scope, scopeId),
  },

  llm: {
    listSessions: (filter) =>
      ipcRenderer.invoke(IPC_CHANNELS.LLM_LIST_SESSIONS, filter),
    createSession: (input) =>
      ipcRenderer.invoke(IPC_CHANNELS.LLM_CREATE_SESSION, input),
    deleteSession: (sessionId) =>
      ipcRenderer.invoke(IPC_CHANNELS.LLM_DELETE_SESSION, sessionId),
    getMessages: (sessionId) =>
      ipcRenderer.invoke(IPC_CHANNELS.LLM_GET_MESSAGES, sessionId),
    sendMessage: (input) =>
      ipcRenderer.invoke(IPC_CHANNELS.LLM_SEND_MESSAGE, input),
    abortStream: (sessionId) =>
      ipcRenderer.invoke(IPC_CHANNELS.LLM_ABORT_STREAM, sessionId),
    testConnection: (slot, overrideConfig) =>
      ipcRenderer.invoke(IPC_CHANNELS.LLM_TEST_CONNECTION, slot, overrideConfig),
    distillMemory: (sessionId) =>
      ipcRenderer.invoke(IPC_CHANNELS.LLM_DISTILL_MEMORY, sessionId),
    onChatStream: (listener) =>
      subscribe<ChatStreamEvent>(IPC_EVENTS.LLM_CHAT_STREAM, listener),
  },

  settings: {
    get: () => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_GET),
    save: (patch) => ipcRenderer.invoke(IPC_CHANNELS.SETTINGS_SAVE, patch),
  },

  stallMonitor: {
    getStatus: () => ipcRenderer.invoke(IPC_CHANNELS.STALL_MONITOR_GET_STATUS),
    getConfig: () => ipcRenderer.invoke(IPC_CHANNELS.STALL_MONITOR_GET_CONFIG),
    saveConfig: (patch) =>
      ipcRenderer.invoke(IPC_CHANNELS.STALL_MONITOR_SAVE_CONFIG, patch),
    getLatest: () => ipcRenderer.invoke(IPC_CHANNELS.STALL_MONITOR_GET_LATEST),
    doctor: () => ipcRenderer.invoke(IPC_CHANNELS.STALL_MONITOR_DOCTOR),
    testNotify: (onlyChannels) =>
      ipcRenderer.invoke(IPC_CHANNELS.STALL_MONITOR_TEST_NOTIFY, onlyChannels),
    scanNow: (options) =>
      ipcRenderer.invoke(IPC_CHANNELS.STALL_MONITOR_SCAN_NOW, options),
    stopScan: () => ipcRenderer.invoke(IPC_CHANNELS.STALL_MONITOR_STOP_SCAN),
    startPolling: (options) =>
      ipcRenderer.invoke(IPC_CHANNELS.STALL_MONITOR_START_POLLING, options),
    stopPolling: () =>
      ipcRenderer.invoke(IPC_CHANNELS.STALL_MONITOR_STOP_POLLING),
    clearLogs: () => ipcRenderer.invoke(IPC_CHANNELS.STALL_MONITOR_CLEAR_LOGS),
    openPrivacySettings: (pane) =>
      ipcRenderer.invoke(IPC_CHANNELS.STALL_MONITOR_OPEN_PRIVACY, pane),
    getInventory: () =>
      ipcRenderer.invoke(IPC_CHANNELS.STALL_MONITOR_GET_INVENTORY),
    getCatalog: () =>
      ipcRenderer.invoke(IPC_CHANNELS.STALL_MONITOR_GET_CATALOG),
    parseInventoryScreenshot: (input) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.STALL_MONITOR_PARSE_INVENTORY_SCREENSHOT,
        input,
      ),
    applyInventoryItems: (input) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.STALL_MONITOR_APPLY_INVENTORY_ITEMS,
        input,
      ),
    adjustInventoryItem: (input) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.STALL_MONITOR_ADJUST_INVENTORY_ITEM,
        input,
      ),
    clearInventory: (input) =>
      ipcRenderer.invoke(IPC_CHANNELS.STALL_MONITOR_CLEAR_INVENTORY, input),
    learnInventoryTemplate: (input) =>
      ipcRenderer.invoke(
        IPC_CHANNELS.STALL_MONITOR_LEARN_INVENTORY_TEMPLATE,
        input,
      ),
    syncGitHub: (options) =>
      ipcRenderer.invoke(IPC_CHANNELS.STALL_MONITOR_SYNC_GITHUB, options),
    onEvent: (listener) =>
      subscribe<StallMonitorEvent>(IPC_EVENTS.STALL_MONITOR_EVENT, listener),
  },

  cbgGold: {
    getStatus: () => ipcRenderer.invoke(IPC_CHANNELS.CBG_GOLD_GET_STATUS),
    getConfig: () => ipcRenderer.invoke(IPC_CHANNELS.CBG_GOLD_GET_CONFIG),
    saveConfig: (patch) =>
      ipcRenderer.invoke(IPC_CHANNELS.CBG_GOLD_SAVE_CONFIG, patch),
    getLatest: () => ipcRenderer.invoke(IPC_CHANNELS.CBG_GOLD_GET_LATEST),
    listServers: () => ipcRenderer.invoke(IPC_CHANNELS.CBG_GOLD_LIST_SERVERS),
    openLoginWindow: (serverId) =>
      ipcRenderer.invoke(IPC_CHANNELS.CBG_GOLD_OPEN_LOGIN_WINDOW, serverId),
    syncSession: (options) =>
      ipcRenderer.invoke(IPC_CHANNELS.CBG_GOLD_SYNC_SESSION, options),
    getSessionStatus: (options) =>
      ipcRenderer.invoke(IPC_CHANNELS.CBG_GOLD_GET_SESSION_STATUS, options),
    scanNow: (options) =>
      ipcRenderer.invoke(IPC_CHANNELS.CBG_GOLD_SCAN_NOW, options),
    stopScan: () => ipcRenderer.invoke(IPC_CHANNELS.CBG_GOLD_STOP_SCAN),
    reevaluate: (options) =>
      ipcRenderer.invoke(IPC_CHANNELS.CBG_GOLD_REEVALUATE, options),
    syncCloud: (options) =>
      ipcRenderer.invoke(IPC_CHANNELS.CBG_GOLD_SYNC_CLOUD, options),
    getLaunchdStatus: () =>
      ipcRenderer.invoke(IPC_CHANNELS.CBG_GOLD_GET_LAUNCHD_STATUS),
    installLaunchd: (intervalSeconds) =>
      ipcRenderer.invoke(IPC_CHANNELS.CBG_GOLD_INSTALL_LAUNCHD, intervalSeconds),
    uninstallLaunchd: () =>
      ipcRenderer.invoke(IPC_CHANNELS.CBG_GOLD_UNINSTALL_LAUNCHD),
    clearLogs: () => ipcRenderer.invoke(IPC_CHANNELS.CBG_GOLD_CLEAR_LOGS),
    onEvent: (listener) =>
      subscribe<CbgGoldEvent>(IPC_EVENTS.CBG_GOLD_EVENT, listener),
  },
};

contextBridge.exposeInMainWorld('mhxyApi', mhxyApi);
