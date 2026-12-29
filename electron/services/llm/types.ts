/**
 * MHXY CBG Squad Analyzer — LLM Service Types & Structural Data Provider
 *
 * `LlmDataProvider` is intentionally structural so `createLlmService` works
 * seamlessly with both the live `StorageInternalApi` and lightweight test mocks.
 */

import type {
  CreateChatSessionInput,
  CreateMemoryInput,
  SearchQueryInput,
} from '../../../src/shared/ipc';
import type {
  AppSettings,
  CalculationLogRecord,
  CharacterRecord,
  CharacterSnapshot,
  ChatMessageRecord,
  ChatSessionRecord,
  MemoryEntry,
  SearchHit,
  ServerPrices,
  SquadRecord,
  ToolCallTrace,
} from '../../../src/shared/types';
import type { EngineServiceContract, MainEventEmitter } from '../../main';

// ============================================================================
// 1. Structural Storage Provider Contract (compatible with StorageInternalApi)
// ============================================================================

export interface AppendChatMessageInput {
  id?: string;
  sessionId: string;
  role: ChatMessageRecord['role'];
  content: string;
  reasoningContent?: string;
  toolCalls?: ToolCallTrace[];
  modelUsed?: string;
}

export interface LogCalculationInput {
  squadId?: string | null;
  characterId?: string | null;
  toolName: string;
  input: Record<string, unknown>;
  output: unknown;
  summaryText: string;
}

export interface LlmDataProvider {
  settings: {
    get(): Promise<AppSettings>;
  };
  squad: {
    get(id: string): Promise<SquadRecord | null>;
  };
  character: {
    get(id: string): Promise<CharacterRecord | null>;
  };
  getLatestSnapshot(characterId: string): Promise<CharacterSnapshot | null>;
  getSquadMemberSnapshots(
    squadId: string,
  ): Promise<Array<{ character: CharacterRecord; snapshot: CharacterSnapshot }>>;
  memory: {
    list(filter?: {
      scope?: 'global' | 'squad' | 'character';
      scopeId?: string;
      status?: 'active' | 'proposed' | 'archived';
    }): Promise<MemoryEntry[]>;
    create(input: CreateMemoryInput): Promise<MemoryEntry>;
  };
  workspace: {
    search(input: SearchQueryInput): Promise<SearchHit[]>;
    getPrices(profileId?: string): Promise<ServerPrices>;
  };
  logCalculation(
    entry: LogCalculationInput,
  ): Promise<string | CalculationLogRecord | void>;
  chat: {
    listSessions(filter?: {
      squadId?: string;
      characterId?: string;
    }): Promise<ChatSessionRecord[]>;
    getSession(sessionId: string): Promise<ChatSessionRecord | null>;
    createSession(input: CreateChatSessionInput): Promise<ChatSessionRecord>;
    updateSessionTitle(
      sessionId: string,
      title: string,
    ): Promise<ChatSessionRecord | null | void>;
    deleteSession(sessionId: string): Promise<{ deleted: boolean }>;
    getMessages(sessionId: string): Promise<ChatMessageRecord[]>;
    appendMessage(input: AppendChatMessageInput): Promise<ChatMessageRecord>;
  };
}

export type CreateLlmServiceOptions = (
  | { data: LlmDataProvider; storage?: undefined }
  | { storage: LlmDataProvider; data?: undefined }
) & {
  engine: EngineServiceContract | EngineServiceContract['engine'];
  events: MainEventEmitter;
};

// ============================================================================
// 2. OpenAI-Compatible Wire Protocol Types
// ============================================================================

export interface OpenAiToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export type OpenAiMessage =
  | {
      role: 'system';
      content: string;
    }
  | {
      role: 'user';
      content: string;
    }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: OpenAiToolCall[];
    }
  | {
      role: 'tool';
      tool_call_id: string;
      name?: string;
      content: string;
    };

export interface OpenAiToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface StreamCompletionCallbacks {
  onContentDelta?: (text: string) => void;
  onReasoningDelta?: (text: string) => void;
}

export interface StreamCompletionResult {
  content: string;
  reasoningContent: string;
  toolCalls: OpenAiToolCall[];
  finishReason: string | null;
  model?: string;
}

// ============================================================================
// 3. 3-Layer Context Assembly Types
// ============================================================================

export interface AssembledContext {
  messages: OpenAiMessage[];
  precheckSummary?: string;
  activeMemories: MemoryEntry[];
  recallHits: SearchHit[];
  hasPriorHistory: boolean;
}
