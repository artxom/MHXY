/**
 * MHXY CBG Squad Analyzer — LLM Advisor Service Entrypoint
 *
 * Implements `LlmServiceContract` from `electron/main.ts` with:
 * - Dual-slot OpenAI-compatible routing (`reasoning` & `fast`)
 * - 3-Layer Context Assembler (Ground Truth + BM25 Recall + Live Tool Loop)
 * - SSE streaming (`delta`, `reasoning_delta`, `tool_start`, `tool_end`, `done`, `error`)
 * - Graceful HTTP 400 fallback when a reasoning model rejects `tools` or `temperature`
 * - Per-session `AbortController` cancellation
 * - Post-chat memory distillation & session titling
 */

import crypto from 'node:crypto';
import type {
  CreateChatSessionInput,
  SendChatMessageAck,
  SendChatMessageInput,
} from '../../../src/shared/ipc';
import type {
  ChatMessageRecord,
  LlmModelSlotConfig,
  LlmSlotKey,
  ToolCallTrace,
} from '../../../src/shared/types';
import type { EngineServiceContract, LlmServiceContract } from '../../main';
import {
  LlmAbortedError,
  OpenAiCompatibleClient,
  collectSlotSecrets,
  isLocalhostUrl,
  isTemperatureUnsupportedError,
  isToolsUnsupportedError,
  sanitizeSecret,
} from './client';
import { assembleContext } from './context';
import { distillSessionMemory, maybeGenerateSessionTitle } from './distill';
import { TOOL_DEFINITIONS, executeToolCall } from './tools';
import type {
  CreateLlmServiceOptions,
  LlmDataProvider,
  OpenAiMessage,
  StreamCompletionResult,
} from './types';

export type {
  AppendChatMessageInput,
  AssembledContext,
  CreateLlmServiceOptions,
  LlmDataProvider,
  LogCalculationInput,
  OpenAiMessage,
  OpenAiToolCall,
  OpenAiToolDefinition,
} from './types';

const MAX_TOOL_TURNS = 6;

function resolveEngine(
  engineOrContract: EngineServiceContract | EngineServiceContract['engine'],
): EngineServiceContract['engine'] {
  if ('engine' in engineOrContract) {
    return engineOrContract.engine;
  }
  return engineOrContract;
}

export function createLlmService(
  options: CreateLlmServiceOptions,
): LlmServiceContract {
  const data: LlmDataProvider = options.data ?? options.storage;
  const engine = resolveEngine(options.engine);
  const events = options.events;
  const client = new OpenAiCompatibleClient();

  /** Active AbortControllers keyed by `sessionId` */
  const activeStreams = new Map<string, AbortController>();
  let isDisposed = false;

  function appendToSystemPrompt(messages: OpenAiMessage[], extraNote: string): void {
    const first = messages[0];
    if (first && first.role === 'system') {
      messages[0] = {
        role: 'system',
        content: `${first.content}\n\n${extraNote}`,
      };
    } else {
      messages.unshift({ role: 'system', content: extraNote });
    }
  }

  async function runAssistantTurn(params: {
    sessionId: string;
    userMessage: string;
    userMessageId: string;
    assistantMessageId: string;
    input: SendChatMessageInput;
    controller: AbortController;
  }): Promise<void> {
    const {
      sessionId,
      userMessage,
      userMessageId,
      assistantMessageId,
      input,
      controller,
    } = params;

    let slotConfigForSanitize: LlmModelSlotConfig | undefined;
    let accumulatedContent = '';
    let accumulatedReasoning = '';
    const allToolTraces: ToolCallTrace[] = [];
    let modelUsed: string | undefined;

    try {
      const session = await data.chat.getSession(sessionId);
      if (!session) {
        events.emitChatStream({
          type: 'error',
          sessionId,
          error: `会话不存在: ${sessionId}`,
        });
        return;
      }

      const settings = await data.settings.get();
      const slotKey: LlmSlotKey = input.slot ?? 'reasoning';
      const slotConfig = settings.llm[slotKey];
      slotConfigForSanitize = slotConfig;
      modelUsed = slotConfig.model;

      if (!slotConfig.baseUrl?.trim() || !slotConfig.model?.trim()) {
        events.emitChatStream({
          type: 'error',
          sessionId,
          error: `请先在「模型与系统设置」中配置 ${slotKey === 'reasoning' ? '主推理' : '轻量'} 模型的 Base URL 与模型名称。`,
        });
        return;
      }

      if (!slotConfig.apiKey?.trim() && !isLocalhostUrl(slotConfig.baseUrl)) {
        events.emitChatStream({
          type: 'error',
          sessionId,
          error: `请先在「模型与系统设置」中配置 ${slotKey === 'reasoning' ? '主推理' : '轻量'} 模型的 API Key。`,
        });
        return;
      }

      // 3-Layer Context Assembly (Layer 1 + Layer 2 + prior chat history)
      const assembled = await assembleContext({
        session,
        userMessage,
        excludeMessageId: userMessageId,
        enableRecall: input.enableRecall !== false,
        settings,
        data,
        engine,
      });

      const workingMessages: OpenAiMessage[] = [...assembled.messages];
      let toolsEnabled = input.enableTools !== false;
      let omitTemperature = false;
      let retriedWithoutTools = false;
      let retriedWithoutTemp = false;

      // Layer 3: Live Tool Calling Loop (up to MAX_TOOL_TURNS tool rounds + final synthesis)
      for (let turn = 0; turn <= MAX_TOOL_TURNS; turn += 1) {
        if (controller.signal.aborted) {
          throw new LlmAbortedError();
        }

        const isFinalSynthesisTurn = turn === MAX_TOOL_TURNS;
        if (isFinalSynthesisTurn && allToolTraces.length > 0) {
          appendToSystemPrompt(
            workingMessages,
            '【系统提示】工具调用已达到单轮上限，请直接根据已获取的全部确定性引擎计算结果，为用户输出清晰、完整的最终策略建议。',
          );
        }

        let turnResult: StreamCompletionResult | null = null;
        let turnContent = '';
        let turnReasoning = '';

        // Inner retry loop handles graceful 400 fallback for reasoning models
        // that reject `tools` or `temperature`
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const activeTools =
            toolsEnabled && !isFinalSynthesisTurn ? TOOL_DEFINITIONS : undefined;

          turnContent = '';
          turnReasoning = '';

          try {
            turnResult = await client.streamChatCompletion({
              slot: slotConfig,
              messages: workingMessages,
              tools: activeTools,
              omitTemperature,
              signal: controller.signal,
              callbacks: {
                onReasoningDelta: (text) => {
                  if (controller.signal.aborted) return;
                  if (
                    turnReasoning.length === 0 &&
                    accumulatedReasoning.length > 0 &&
                    !accumulatedReasoning.endsWith('\n')
                  ) {
                    accumulatedReasoning += '\n';
                    events.emitChatStream({
                      type: 'reasoning_delta',
                      sessionId,
                      messageId: assistantMessageId,
                      text: '\n',
                    });
                  }
                  turnReasoning += text;
                  accumulatedReasoning += text;
                  events.emitChatStream({
                    type: 'reasoning_delta',
                    sessionId,
                    messageId: assistantMessageId,
                    text,
                  });
                },
                onContentDelta: (text) => {
                  if (controller.signal.aborted) return;
                  if (
                    turnContent.length === 0 &&
                    accumulatedContent.length > 0 &&
                    !accumulatedContent.endsWith('\n')
                  ) {
                    accumulatedContent += '\n';
                    events.emitChatStream({
                      type: 'delta',
                      sessionId,
                      messageId: assistantMessageId,
                      text: '\n',
                    });
                  }
                  turnContent += text;
                  accumulatedContent += text;
                  events.emitChatStream({
                    type: 'delta',
                    sessionId,
                    messageId: assistantMessageId,
                    text,
                  });
                },
              },
            });
            break;
          } catch (err) {
            // Only retry if no tokens were streamed yet on this attempt
            const canRetry = turnContent.length === 0 && turnReasoning.length === 0;

            if (canRetry && activeTools && !retriedWithoutTools && isToolsUnsupportedError(err)) {
              retriedWithoutTools = true;
              toolsEnabled = false;

              const fallbackTraceId = `fallback_tools_${crypto.randomUUID().slice(0, 8)}`;
              const runningTrace: ToolCallTrace = {
                id: fallbackTraceId,
                toolName: 'tool_calling_fallback',
                args: { reason: err instanceof Error ? err.message : 'tools unsupported' },
                resultSummary: '检测到当前推理模型不支持 Tool Calling，正在切换预计算引擎摘要重试...',
                durationMs: 0,
                status: 'running',
              };
              events.emitChatStream({
                type: 'tool_start',
                sessionId,
                messageId: assistantMessageId,
                trace: runningTrace,
              });

              const fallbackSummaryText =
                assembled.precheckSummary ||
                '当前会话未绑定完整队伍/角色快照，请基于已知上下文提供建议并注明需进一步确认的数据。';

              appendToSystemPrompt(
                workingMessages,
                `【系统回退模式】注意：当前模型端点不支持动态 Tool Calling，已自动回退为静态预计算模式。请直接参考以下确定性引擎预检摘要作答，严禁编造未经验证的数值：\n\n${fallbackSummaryText}`,
              );

              const doneTrace: ToolCallTrace = {
                ...runningTrace,
                status: 'success',
                resultSummary:
                  '模型端点不支持 Tool Calling (HTTP 400)，已自动注入确定性引擎预检摘要并无工具重试。',
              };
              allToolTraces.push(doneTrace);
              events.emitChatStream({
                type: 'tool_end',
                sessionId,
                messageId: assistantMessageId,
                trace: doneTrace,
              });
              continue;
            }

            if (canRetry && !omitTemperature && !retriedWithoutTemp && isTemperatureUnsupportedError(err)) {
              retriedWithoutTemp = true;
              omitTemperature = true;
              continue;
            }

            throw err;
          }
        }

        if (!turnResult) {
          throw new Error('模型未返回有效响应');
        }

        if (turnResult.model) {
          modelUsed = turnResult.model;
        }

        // If no tool calls requested (or synthesis turn), we are done!
        if (turnResult.toolCalls.length === 0 || isFinalSynthesisTurn) {
          break;
        }

        // Append assistant tool_calls turn to message history
        workingMessages.push({
          role: 'assistant',
          content: turnResult.content || null,
          tool_calls: turnResult.toolCalls,
        });

        // Execute every requested deterministic tool call sequentially
        for (const tc of turnResult.toolCalls) {
          if (controller.signal.aborted) {
            throw new LlmAbortedError();
          }

          const startTrace: ToolCallTrace = {
            id: tc.id,
            toolName: tc.function.name,
            args: {},
            resultSummary: `正在调用 ${tc.function.name}...`,
            durationMs: 0,
            status: 'running',
          };
          events.emitChatStream({
            type: 'tool_start',
            sessionId,
            messageId: assistantMessageId,
            trace: startTrace,
          });

          const executed = await executeToolCall(
            tc.id,
            tc.function.name,
            tc.function.arguments,
            {
              data,
              engine,
              sessionSquadId: session.squadId,
              sessionCharacterId: session.characterId,
              activePriceProfile: settings.activePriceProfile,
            },
          );

          allToolTraces.push(executed.trace);
          events.emitChatStream({
            type: 'tool_end',
            sessionId,
            messageId: assistantMessageId,
            trace: executed.trace,
          });

          workingMessages.push({
            role: 'tool',
            tool_call_id: tc.id,
            name: tc.function.name,
            content: executed.llmContent,
          });
        }
      }

      if (controller.signal.aborted) {
        throw new LlmAbortedError();
      }

      // Persist final assistant message
      const savedMessage = await data.chat.appendMessage({
        id: assistantMessageId,
        sessionId,
        role: 'assistant',
        content: accumulatedContent,
        reasoningContent: accumulatedReasoning || undefined,
        toolCalls: allToolTraces.length > 0 ? allToolTraces : undefined,
        modelUsed,
      });

      events.emitChatStream({
        type: 'done',
        sessionId,
        message: savedMessage,
      });

      // Post-chat async hooks: session titling & automatic memory distillation
      if (!isDisposed && !controller.signal.aborted && !assembled.hasPriorHistory) {
        await maybeGenerateSessionTitle({
          session,
          userMessage,
          assistantReply: accumulatedContent,
          settings,
          data,
          client,
        }).catch(() => {
          // Never fail chat turn on titling error
        });
      }

      if (!isDisposed && !controller.signal.aborted && settings.llm.autoDistillMemory) {
        await distillSessionMemory({
          sessionId,
          data,
          client,
          events,
        }).catch(() => {
          // Never break completed turn if post-chat distillation fails
        });
      }
    } catch (err) {
      if (err instanceof LlmAbortedError || controller.signal.aborted) {
        const finalContent = accumulatedContent.trim()
          ? `${accumulatedContent}\n\n[已停止生成]`
          : '[已停止生成]';
        let saved: ChatMessageRecord;
        try {
          saved = await data.chat.appendMessage({
            id: assistantMessageId,
            sessionId,
            role: 'assistant',
            content: finalContent,
            reasoningContent: accumulatedReasoning || undefined,
            toolCalls: allToolTraces.length > 0 ? allToolTraces : undefined,
            modelUsed,
          });
        } catch {
          saved = {
            id: assistantMessageId,
            sessionId,
            role: 'assistant',
            content: finalContent,
            reasoningContent: accumulatedReasoning || undefined,
            toolCalls: allToolTraces.length > 0 ? allToolTraces : undefined,
            modelUsed,
            createdAt: new Date().toISOString(),
          };
        }
        events.emitChatStream({
          type: 'done',
          sessionId,
          message: saved,
        });
        return;
      }

      const safeMessage = sanitizeSecret(
        err instanceof Error ? err.message : String(err),
        collectSlotSecrets(slotConfigForSanitize),
      );
      events.emitChatStream({
        type: 'error',
        sessionId,
        error: safeMessage,
      });
    } finally {
      if (activeStreams.get(sessionId) === controller) {
        activeStreams.delete(sessionId);
      }
    }
  }

  return {
    llm: {
      async listSessions(filter) {
        return data.chat.listSessions(filter);
      },

      async createSession(input: CreateChatSessionInput) {
        const normalized: CreateChatSessionInput = {
          ...input,
          title: input.title?.trim() || '新对话',
        };
        return data.chat.createSession(normalized);
      },

      async deleteSession(sessionId: string) {
        const existing = activeStreams.get(sessionId);
        if (existing) {
          existing.abort(new LlmAbortedError());
          activeStreams.delete(sessionId);
        }
        return data.chat.deleteSession(sessionId);
      },

      async getMessages(sessionId: string) {
        return data.chat.getMessages(sessionId);
      },

      async sendMessage(input: SendChatMessageInput): Promise<SendChatMessageAck> {
        const session = await data.chat.getSession(input.sessionId);
        if (!session) {
          throw new Error(`未找到对话会话: ${input.sessionId}`);
        }

        const content = input.content.trim();
        if (!content) {
          throw new Error('消息内容不能为空');
        }

        // Cancel any in-flight stream on this session before starting a new turn
        const previousController = activeStreams.get(input.sessionId);
        if (previousController) {
          previousController.abort(new LlmAbortedError());
          activeStreams.delete(input.sessionId);
        }

        const userRecord = await data.chat.appendMessage({
          sessionId: input.sessionId,
          role: 'user',
          content,
        });

        const assistantMessageId = crypto.randomUUID();
        const controller = new AbortController();
        activeStreams.set(input.sessionId, controller);

        // Run streaming pipeline asynchronously and return ACK immediately
        void runAssistantTurn({
          sessionId: input.sessionId,
          userMessage: content,
          userMessageId: userRecord.id,
          assistantMessageId,
          input,
          controller,
        });

        return {
          accepted: true,
          userMessageId: userRecord.id,
          assistantMessageId,
        };
      },

      async abortStream(sessionId: string) {
        const controller = activeStreams.get(sessionId);
        if (!controller) {
          return { aborted: false };
        }
        controller.abort(new LlmAbortedError());
        return { aborted: true };
      },

      async testConnection(slot, overrideConfig) {
        const settings = await data.settings.get();
        const effectiveConfig = overrideConfig ?? settings.llm[slot];
        return client.testConnection(slot, effectiveConfig);
      },

      async distillMemory(sessionId: string) {
        return distillSessionMemory({
          sessionId,
          data,
          client,
          events,
        });
      },
    },

    async dispose() {
      isDisposed = true;
      for (const controller of activeStreams.values()) {
        controller.abort(new LlmAbortedError());
      }
      activeStreams.clear();
      await client.dispose();
    },
  };
}
