/**
 * Internal Storage Service API extending the public IPC StorageServiceContract.
 *
 * Consumed by `electron/services/engine` and `electron/services/llm` while
 * keeping `electron/main.ts` decoupled from concrete storage internals.
 */

import type { MainEventEmitter, StorageServiceContract } from '../../main';
import type { CreateChatSessionInput } from '../../../src/shared/ipc';
import type {
  CalculationLogRecord,
  CharacterRecord,
  CharacterSnapshot,
  ChatMessageRecord,
  ChatSessionRecord,
  ToolCallTrace,
} from '../../../src/shared/types';

export interface LogCalculationInput {
  squadId?: string | null;
  characterId?: string | null;
  toolName: string;
  input: unknown;
  output: unknown;
  summaryText: string;
}

export interface AppendChatMessageInput {
  id?: string;
  sessionId: string;
  role: ChatMessageRecord['role'];
  content: string;
  reasoningContent?: string;
  toolCalls?: ToolCallTrace[];
  modelUsed?: string;
  createdAt?: string;
}

export interface StorageChatApi {
  listSessions(filter?: {
    squadId?: string;
    characterId?: string;
  }): Promise<ChatSessionRecord[]>;
  getSession(sessionId: string): Promise<ChatSessionRecord | null>;
  createSession(input: CreateChatSessionInput): Promise<ChatSessionRecord>;
  updateSessionTitle(sessionId: string, title: string): Promise<ChatSessionRecord>;
  deleteSession(sessionId: string): Promise<{ deleted: boolean }>;
  getMessages(sessionId: string): Promise<ChatMessageRecord[]>;
  appendMessage(input: AppendChatMessageInput): Promise<ChatMessageRecord>;
}

export interface StorageServiceOptions {
  dbPath: string;
  defaultWorkspaceDir: string;
  events: MainEventEmitter;
  /** Enable chokidar hot-reload watcher (default true). */
  enableWatcher?: boolean;
  /** Atomic SQLite flush debounce in ms (default 150). */
  writeDebounceMs?: number;
  /** Workspace file-change debounce in ms (default 300). */
  watcherDebounceMs?: number;
}

export interface StorageInternalApi extends StorageServiceContract {
  /** Parsed rules JSON files from sync-workspace/rules/*.json keyed by filename without .json */
  getLoadedRules(): Record<string, unknown>;
  getSnapshotById(snapshotId: string): Promise<CharacterSnapshot | null>;
  getLatestSnapshot(characterId: string): Promise<CharacterSnapshot | null>;
  getSquadMemberSnapshots(
    squadId: string,
  ): Promise<Array<{ character: CharacterRecord; snapshot: CharacterSnapshot }>>;
  logCalculation(entry: LogCalculationInput): Promise<string>;
  listCalculationLogs(filter?: {
    squadId?: string;
    characterId?: string;
    limit?: number;
  }): Promise<CalculationLogRecord[]>;
  chat: StorageChatApi;
  /** Immediately persist pending SQLite mutations atomically to disk. */
  flush(): void;
}
