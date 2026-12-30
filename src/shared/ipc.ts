/**
 * MHXY CBG Squad Analyzer — Frozen Electron IPC Contract
 *
 * All main <-> preload <-> renderer channels, payloads, push events, and the
 * strongly-typed `MhxyApi` exposed on `window.mhxyApi`.
 */

import type {
  AdjustInventoryItemInput,
  AppSettings,
  ApplyInventoryItemsInput,
  CandidateCompareReport,
  CbgBrowserEvent,
  CbgBrowserState,
  CbgGoldConfig,
  CbgGoldConfigPatch,
  CbgGoldEvent,
  CbgGoldLaunchdStatus,
  CbgGoldRuntimeStatus,
  CbgGoldSaveConfigResult,
  CbgGoldServerDirectoryEntry,
  CbgGoldSessionStatus,
  CbgGoldSnapshot,
  CbgGoldSyncStatus,
  CbgImportResult,
  CharacterPreCheckReport,
  CharacterRecord,
  CharacterSnapshot,
  ChatMessageRecord,
  ChatSessionRecord,
  ChatStreamEvent,
  ClearInventoryInput,
  CultivationUpgradeInput,
  CultivationUpgradeResult,
  GemUpgradeInput,
  GemUpgradeResult,
  InventoryParseResult,
  KnowledgeDocContent,
  KnowledgeDocSummary,
  LearnInventoryTemplateInput,
  LearnInventoryTemplateResult,
  LevelBracket,
  LlmSlotKey,
  LlmTestResult,
  MemoryCategory,
  MemoryEntry,
  MemoryProposal,
  ParsedCbgUrl,
  ParseInventoryScreenshotInput,
  PetPoolReport,
  PlayGoal,
  RoleArchetype,
  SearchHit,
  ServerPrices,
  SnapshotDiff,
  SpeedChainCheck,
  SquadAnalysisReport,
  SquadRecord,
  StallCatalogDto,
  StallChannelDelivery,
  StallInventoryState,
  StallMonitorConfigDto,
  StallMonitorConfigPatch,
  StallMonitorDoctorReport,
  StallMonitorEvent,
  StallMonitorGitHubSyncStatus,
  StallMonitorLatestResult,
  StallMonitorRuntimeStatus,
  StuntCoverageReport,
  WorkspaceFileStatus,
} from './types';

// ============================================================================
// 1. Frozen IPC Invoke Channels (renderer -> main)
// ============================================================================

export const IPC_CHANNELS = {
  // App metadata & utilities
  APP_GET_INFO: 'app:get-info',
  APP_OPEN_EXTERNAL: 'app:open-external',

  // CBG link parsing, direct fetch & embedded BrowserWindow extraction
  CBG_PARSE_URL: 'cbg:parse-url',
  CBG_IMPORT_DIRECT: 'cbg:import-direct',
  CBG_OPEN_BROWSER: 'cbg:open-browser',
  CBG_CLOSE_BROWSER: 'cbg:close-browser',
  CBG_GET_BROWSER_STATE: 'cbg:get-browser-state',
  CBG_EXTRACT_FROM_BROWSER: 'cbg:extract-from-browser',
  CBG_IMPORT_JSON: 'cbg:import-json',

  // Squads (5-box / fixed team management)
  SQUAD_LIST: 'squad:list',
  SQUAD_GET: 'squad:get',
  SQUAD_CREATE: 'squad:create',
  SQUAD_UPDATE: 'squad:update',
  SQUAD_DELETE: 'squad:delete',
  SQUAD_SET_MEMBERS: 'squad:set-members',

  // Characters & historical Snapshots
  CHARACTER_LIST: 'character:list',
  CHARACTER_GET: 'character:get',
  CHARACTER_SAVE_SNAPSHOT: 'character:save-snapshot',
  CHARACTER_UPDATE: 'character:update',
  CHARACTER_DELETE: 'character:delete',
  CHARACTER_LIST_SNAPSHOTS: 'character:list-snapshots',
  CHARACTER_DIFF_SNAPSHOTS: 'character:diff-snapshots',

  // Deterministic Numerical & Cost-Efficiency Engine
  ENGINE_ANALYZE_CHARACTER: 'engine:analyze-character',
  ENGINE_ANALYZE_SQUAD: 'engine:analyze-squad',
  ENGINE_COMPARE_CANDIDATES: 'engine:compare-candidates',
  ENGINE_CALC_GEM_UPGRADE: 'engine:calc-gem-upgrade',
  ENGINE_CALC_CULTIVATION: 'engine:calc-cultivation',
  ENGINE_CHECK_SPEED_CHAIN: 'engine:check-speed-chain',
  ENGINE_CHECK_STUNT_COVERAGE: 'engine:check-stunt-coverage',
  ENGINE_CHECK_PET_POOL: 'engine:check-pet-pool',

  // Sync-Workspace (hot-reloaded rules/prices/knowledge/memory + CJK search)
  WORKSPACE_GET_STATUS: 'workspace:get-status',
  WORKSPACE_RELOAD: 'workspace:reload',
  WORKSPACE_PICK_DIRECTORY: 'workspace:pick-directory',
  WORKSPACE_LIST_PRICES: 'workspace:list-prices',
  WORKSPACE_GET_PRICES: 'workspace:get-prices',
  WORKSPACE_SAVE_PRICES: 'workspace:save-prices',
  WORKSPACE_LIST_KNOWLEDGE: 'workspace:list-knowledge',
  WORKSPACE_READ_KNOWLEDGE: 'workspace:read-knowledge',
  WORKSPACE_SAVE_KNOWLEDGE: 'workspace:save-knowledge',
  WORKSPACE_SEARCH: 'workspace:search',

  // Long-Term Memory Ledger (Layer 1 & post-chat distillation)
  MEMORY_LIST: 'memory:list',
  MEMORY_CREATE: 'memory:create',
  MEMORY_UPDATE: 'memory:update',
  MEMORY_DELETE: 'memory:delete',
  MEMORY_APPROVE_PROPOSAL: 'memory:approve-proposal',
  MEMORY_EXPORT_MARKDOWN: 'memory:export-markdown',

  // LLM Advisor Sessions, Streaming & Tool Calling
  LLM_LIST_SESSIONS: 'llm:list-sessions',
  LLM_CREATE_SESSION: 'llm:create-session',
  LLM_DELETE_SESSION: 'llm:delete-session',
  LLM_GET_MESSAGES: 'llm:get-messages',
  LLM_SEND_MESSAGE: 'llm:send-message',
  LLM_ABORT_STREAM: 'llm:abort-stream',
  LLM_TEST_CONNECTION: 'llm:test-connection',
  LLM_DISTILL_MEMORY: 'llm:distill-memory',

  // Application Settings
  SETTINGS_GET: 'settings:get',
  SETTINGS_SAVE: 'settings:save',

  // Stall Monitor (macOS 本服摆摊空位监控 & 五开库存可卖提醒)
  STALL_MONITOR_GET_STATUS: 'stall-monitor:get-status',
  STALL_MONITOR_GET_CONFIG: 'stall-monitor:get-config',
  STALL_MONITOR_SAVE_CONFIG: 'stall-monitor:save-config',
  STALL_MONITOR_GET_LATEST: 'stall-monitor:get-latest',
  STALL_MONITOR_DOCTOR: 'stall-monitor:doctor',
  STALL_MONITOR_TEST_NOTIFY: 'stall-monitor:test-notify',
  STALL_MONITOR_SCAN_NOW: 'stall-monitor:scan-now',
  STALL_MONITOR_STOP_SCAN: 'stall-monitor:stop-scan',
  STALL_MONITOR_START_POLLING: 'stall-monitor:start-polling',
  STALL_MONITOR_STOP_POLLING: 'stall-monitor:stop-polling',
  STALL_MONITOR_CLEAR_LOGS: 'stall-monitor:clear-logs',
  STALL_MONITOR_OPEN_PRIVACY: 'stall-monitor:open-privacy',
  STALL_MONITOR_GET_INVENTORY: 'stall-monitor:get-inventory',
  STALL_MONITOR_GET_CATALOG: 'stall-monitor:get-catalog',
  STALL_MONITOR_PARSE_INVENTORY_SCREENSHOT:
    'stall-monitor:parse-inventory-screenshot',
  STALL_MONITOR_APPLY_INVENTORY_ITEMS: 'stall-monitor:apply-inventory-items',
  STALL_MONITOR_ADJUST_INVENTORY_ITEM: 'stall-monitor:adjust-inventory-item',
  STALL_MONITOR_CLEAR_INVENTORY: 'stall-monitor:clear-inventory',
  STALL_MONITOR_LEARN_INVENTORY_TEMPLATE:
    'stall-monitor:learn-inventory-template',
  STALL_MONITOR_SYNC_GITHUB: 'stall-monitor:sync-github',

  // CBG Gold Account Monitor (藏宝阁金币号监控)
  CBG_GOLD_GET_STATUS: 'cbg-gold:get-status',
  CBG_GOLD_GET_CONFIG: 'cbg-gold:get-config',
  CBG_GOLD_SAVE_CONFIG: 'cbg-gold:save-config',
  CBG_GOLD_GET_LATEST: 'cbg-gold:get-latest',
  CBG_GOLD_LIST_SERVERS: 'cbg-gold:list-servers',
  CBG_GOLD_OPEN_LOGIN_WINDOW: 'cbg-gold:open-login-window',
  CBG_GOLD_SYNC_SESSION: 'cbg-gold:sync-session',
  CBG_GOLD_GET_SESSION_STATUS: 'cbg-gold:get-session-status',
  CBG_GOLD_SCAN_NOW: 'cbg-gold:scan-now',
  CBG_GOLD_STOP_SCAN: 'cbg-gold:stop-scan',
  CBG_GOLD_REEVALUATE: 'cbg-gold:reevaluate',
  CBG_GOLD_SYNC_CLOUD: 'cbg-gold:sync-cloud',
  CBG_GOLD_GET_LAUNCHD_STATUS: 'cbg-gold:get-launchd-status',
  CBG_GOLD_INSTALL_LAUNCHD: 'cbg-gold:install-launchd',
  CBG_GOLD_UNINSTALL_LAUNCHD: 'cbg-gold:uninstall-launchd',
  CBG_GOLD_CLEAR_LOGS: 'cbg-gold:clear-logs',
} as const;

export type IpcChannel = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];

// ============================================================================
// 2. Frozen Push Event Channels (main -> renderer)
// ============================================================================

export const IPC_EVENTS = {
  LLM_CHAT_STREAM: 'llm:chat-stream',
  CBG_BROWSER_EVENT: 'cbg:browser-event',
  WORKSPACE_CHANGED: 'workspace:changed',
  STALL_MONITOR_EVENT: 'stall-monitor:event',
  CBG_GOLD_EVENT: 'cbg-gold:event',
} as const;

export type IpcEventChannel = (typeof IPC_EVENTS)[keyof typeof IPC_EVENTS];

// ============================================================================
// 3. Request & Response Payloads
// ============================================================================

export interface AppInfoResponse {
  name: string;
  version: string;
  electronVersion: string;
  nodeVersion: string;
  platform: string;
  userDataDir: string;
  dbPath: string;
  syncWorkspaceDir: string;
  servicesReady: {
    storage: boolean;
    cbg: boolean;
    engine: boolean;
    llm: boolean;
    stallMonitor?: boolean;
    cbgGold?: boolean;
  };
}

export interface CreateSquadInput {
  name: string;
  bracket: LevelBracket;
  goal: PlayGoal;
  serverName?: string;
  budgetGold?: number;
  budgetRmb?: number;
  notes?: string;
}

export interface UpdateSquadInput {
  id: string;
  name?: string;
  bracket?: LevelBracket;
  goal?: PlayGoal;
  serverName?: string;
  budgetGold?: number;
  budgetRmb?: number;
  notes?: string;
}

export interface SaveCharacterSnapshotInput {
  snapshot: CharacterSnapshot;
  squadId?: string | null;
  alias?: string;
  isCandidate?: boolean;
  /** If provided, attaches snapshot as a new version of an existing character */
  existingCharacterId?: string;
}

export interface UpdateCharacterInput {
  id: string;
  squadId?: string | null;
  alias?: string;
  roleOverride?: RoleArchetype | null;
  isCandidate?: boolean;
}

export interface AnalyzeCharacterInput {
  characterId: string;
  snapshotId?: string;
  bracket?: LevelBracket;
  goal?: PlayGoal;
  priceProfileId?: string;
}

export interface AnalyzeSquadInput {
  squadId: string;
  budgetGold?: number;
  priceProfileId?: string;
}

export interface CompareCandidatesInput {
  characterIds: string[];
  bracket: LevelBracket;
  goal: PlayGoal;
  squadId?: string;
  priceProfileId?: string;
}

export interface CreateMemoryInput {
  scope: 'global' | 'squad' | 'character';
  scopeId?: string;
  category: MemoryCategory;
  content: string;
  status?: 'active' | 'proposed';
  sourceSessionId?: string;
}

export interface UpdateMemoryInput {
  id: string;
  category?: MemoryCategory;
  content?: string;
  status?: 'active' | 'proposed' | 'archived';
}

export interface CreateChatSessionInput {
  title?: string;
  squadId?: string | null;
  characterId?: string | null;
}

export interface SendChatMessageInput {
  sessionId: string;
  content: string;
  /** Optional explicit override; defaults to reasoning slot */
  slot?: LlmSlotKey;
  /** Include top-K search recall from past chats + knowledge/*.md */
  enableRecall?: boolean;
  /** Enable live deterministic engine Tool Calling */
  enableTools?: boolean;
}

export interface SendChatMessageAck {
  accepted: boolean;
  userMessageId: string;
  assistantMessageId: string;
}

export interface SearchQueryInput {
  query: string;
  topK?: number;
  sourceTypes?: Array<'chat' | 'calculation' | 'knowledge' | 'memory' | 'snapshot'>;
  squadId?: string;
}

// ============================================================================
// 4. Strongly-Typed Preload Bridge Interface (`window.mhxyApi`)
// ============================================================================

export type UnsubscribeFn = () => void;

export interface MhxyApi {
  app: {
    getInfo(): Promise<AppInfoResponse>;
    openExternal(url: string): Promise<void>;
  };

  cbg: {
    parseUrl(url: string): Promise<ParsedCbgUrl>;
    importDirect(url: string): Promise<CbgImportResult>;
    openBrowser(url?: string): Promise<CbgBrowserState>;
    closeBrowser(): Promise<void>;
    getBrowserState(): Promise<CbgBrowserState>;
    extractFromBrowser(): Promise<CbgImportResult>;
    importJson(rawJson: string | Record<string, unknown>, sourceUrl?: string): Promise<CbgImportResult>;
    onBrowserEvent(listener: (event: CbgBrowserEvent) => void): UnsubscribeFn;
  };

  squad: {
    list(): Promise<SquadRecord[]>;
    get(id: string): Promise<SquadRecord | null>;
    create(input: CreateSquadInput): Promise<SquadRecord>;
    update(input: UpdateSquadInput): Promise<SquadRecord>;
    delete(id: string): Promise<{ deleted: boolean }>;
    setMembers(squadId: string, memberIds: string[]): Promise<SquadRecord>;
  };

  character: {
    list(filter?: { squadId?: string | null; isCandidate?: boolean }): Promise<CharacterRecord[]>;
    get(id: string): Promise<CharacterRecord | null>;
    saveSnapshot(input: SaveCharacterSnapshotInput): Promise<{ character: CharacterRecord; snapshot: CharacterSnapshot }>;
    update(input: UpdateCharacterInput): Promise<CharacterRecord>;
    delete(id: string): Promise<{ deleted: boolean }>;
    listSnapshots(characterId: string): Promise<CharacterSnapshot[]>;
    diffSnapshots(fromSnapshotId: string, toSnapshotId: string): Promise<SnapshotDiff>;
  };

  engine: {
    analyzeCharacter(input: AnalyzeCharacterInput): Promise<CharacterPreCheckReport>;
    analyzeSquad(input: AnalyzeSquadInput): Promise<SquadAnalysisReport>;
    compareCandidates(input: CompareCandidatesInput): Promise<CandidateCompareReport>;
    calcGemUpgrade(input: GemUpgradeInput): Promise<GemUpgradeResult>;
    calcCultivation(input: CultivationUpgradeInput): Promise<CultivationUpgradeResult>;
    checkSpeedChain(squadId: string): Promise<SpeedChainCheck>;
    checkStuntCoverage(squadId: string): Promise<StuntCoverageReport>;
    checkPetPool(squadId: string): Promise<PetPoolReport>;
  };

  workspace: {
    getStatus(): Promise<WorkspaceFileStatus>;
    reload(): Promise<WorkspaceFileStatus>;
    pickDirectory(): Promise<{ canceled: boolean; path?: string; status?: WorkspaceFileStatus }>;
    listPrices(): Promise<Array<{ profileId: string; serverName: string; file: string }>>;
    getPrices(profileId?: string): Promise<ServerPrices>;
    savePrices(prices: ServerPrices): Promise<ServerPrices>;
    listKnowledge(): Promise<KnowledgeDocSummary[]>;
    readKnowledge(relativePath: string): Promise<KnowledgeDocContent>;
    saveKnowledge(relativePath: string, content: string): Promise<KnowledgeDocContent>;
    search(input: SearchQueryInput): Promise<SearchHit[]>;
    onChanged(listener: (status: WorkspaceFileStatus) => void): UnsubscribeFn;
  };

  memory: {
    list(filter?: { scope?: 'global' | 'squad' | 'character'; scopeId?: string; status?: 'active' | 'proposed' | 'archived' }): Promise<MemoryEntry[]>;
    create(input: CreateMemoryInput): Promise<MemoryEntry>;
    update(input: UpdateMemoryInput): Promise<MemoryEntry>;
    delete(id: string): Promise<{ deleted: boolean }>;
    approveProposal(id: string, editedContent?: string): Promise<MemoryEntry>;
    exportMarkdown(scope: 'global' | 'squad', scopeId?: string): Promise<{ filePath: string; content: string }>;
  };

  llm: {
    listSessions(filter?: { squadId?: string; characterId?: string }): Promise<ChatSessionRecord[]>;
    createSession(input: CreateChatSessionInput): Promise<ChatSessionRecord>;
    deleteSession(sessionId: string): Promise<{ deleted: boolean }>;
    getMessages(sessionId: string): Promise<ChatMessageRecord[]>;
    sendMessage(input: SendChatMessageInput): Promise<SendChatMessageAck>;
    abortStream(sessionId: string): Promise<{ aborted: boolean }>;
    testConnection(slot: LlmSlotKey, overrideConfig?: AppSettings['llm'][LlmSlotKey]): Promise<LlmTestResult>;
    distillMemory(sessionId: string): Promise<MemoryProposal[]>;
    onChatStream(listener: (event: ChatStreamEvent) => void): UnsubscribeFn;
  };

  settings: {
    get(): Promise<AppSettings>;
    save(patch: Partial<AppSettings>): Promise<AppSettings>;
  };

  stallMonitor: {
    getStatus(): Promise<StallMonitorRuntimeStatus>;
    getConfig(): Promise<StallMonitorConfigDto>;
    saveConfig(patch: StallMonitorConfigPatch): Promise<StallMonitorConfigDto>;
    getLatest(): Promise<StallMonitorLatestResult>;
    doctor(): Promise<StallMonitorDoctorReport>;
    testNotify(onlyChannels?: string[]): Promise<StallChannelDelivery[]>;
    scanNow(options?: {
      noNotify?: boolean;
      maxItemsPerCategory?: number;
    }): Promise<StallMonitorLatestResult>;
    stopScan(): Promise<StallMonitorRuntimeStatus>;
    startPolling(options?: {
      intervalMinutes?: number;
      runImmediately?: boolean;
    }): Promise<StallMonitorRuntimeStatus>;
    stopPolling(): Promise<StallMonitorRuntimeStatus>;
    clearLogs(): Promise<StallMonitorRuntimeStatus>;
    openPrivacySettings(
      pane: 'screen_recording' | 'accessibility',
    ): Promise<void>;
    getInventory(): Promise<StallInventoryState>;
    getCatalog(): Promise<StallCatalogDto>;
    parseInventoryScreenshot(
      input: ParseInventoryScreenshotInput,
    ): Promise<InventoryParseResult>;
    applyInventoryItems(
      input: ApplyInventoryItemsInput,
    ): Promise<StallInventoryState>;
    adjustInventoryItem(
      input: AdjustInventoryItemInput,
    ): Promise<StallInventoryState>;
    clearInventory(input: ClearInventoryInput): Promise<StallInventoryState>;
    learnInventoryTemplate(
      input: LearnInventoryTemplateInput,
    ): Promise<LearnInventoryTemplateResult>;
    syncGitHub(options?: {
      source?: 'manual' | 'scan_once' | 'inventory_update';
    }): Promise<StallMonitorGitHubSyncStatus>;
    onEvent(listener: (event: StallMonitorEvent) => void): UnsubscribeFn;
  };

  cbgGold: {
    getStatus(): Promise<CbgGoldRuntimeStatus>;
    getConfig(): Promise<CbgGoldConfig>;
    saveConfig(patch: CbgGoldConfigPatch): Promise<CbgGoldSaveConfigResult>;
    getLatest(): Promise<CbgGoldSnapshot>;
    listServers(): Promise<CbgGoldServerDirectoryEntry[]>;
    openLoginWindow(serverId?: number): Promise<CbgBrowserState>;
    syncSession(options?: { probe?: boolean }): Promise<CbgGoldSessionStatus>;
    getSessionStatus(options?: { probe?: boolean }): Promise<CbgGoldSessionStatus>;
    scanNow(options?: {
      noNotify?: boolean;
      noSync?: boolean;
      dryRun?: boolean;
    }): Promise<CbgGoldSnapshot>;
    stopScan(): Promise<CbgGoldRuntimeStatus>;
    reevaluate(options?: { noSync?: boolean }): Promise<CbgGoldSnapshot>;
    syncCloud(options?: {
      dryRun?: boolean;
      source?: 'manual' | 'scheduled' | 'config_change';
    }): Promise<CbgGoldSyncStatus>;
    getLaunchdStatus(): Promise<CbgGoldLaunchdStatus>;
    installLaunchd(intervalSeconds?: number): Promise<CbgGoldLaunchdStatus>;
    uninstallLaunchd(): Promise<CbgGoldLaunchdStatus>;
    clearLogs(): Promise<CbgGoldRuntimeStatus>;
    onEvent(listener: (event: CbgGoldEvent) => void): UnsubscribeFn;
  };
}
