import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  Database,
  Loader2,
  MessageSquare,
  Plus,
  Send,
  Settings,
  Sparkles,
  Square,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import type {
  ChatMessageRecord,
  ChatSessionRecord,
  ChatStreamEvent,
  LlmSlotKey,
  MemoryEntry,
  MemoryProposal,
  ToolCallTrace,
} from '@shared/types';
import { useApp } from '@/store/AppContext';
import { formatError, getMhxyApi } from '@/store/api';
import { MEMORY_CATEGORY_BADGE, MEMORY_CATEGORY_LABELS, formatDateTime } from '@/store/format';
import { ChatMessageBubble } from '@/components/advisor/ChatMessageBubble';
import { MemorySidebar } from '@/components/advisor/MemorySidebar';
import { PreviewModeBanner } from '@/components/EmptyStateBanner';

const STARTER_PROMPTS = [
  '当前五开最低成本怎么提升？',
  '检查全队配速有没有乱敏风险',
  '我有50万金币该优先花给哪个号？',
  '帮我对比候选藏宝阁号的性价比',
];

interface PendingProposalCard {
  key: string;
  persistedId?: string;
  proposal: MemoryProposal;
  draftContent: string;
}

export function AdvisorPage() {
  const {
    isElectron,
    activeSquad,
    characters,
    selectedCharacterId,
    settings,
    setActivePage,
    notify,
  } = useApp();

  const [sessions, setSessions] = useState<ChatSessionRecord[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessageRecord[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);

  const [memoryEntries, setMemoryEntries] = useState<MemoryEntry[]>([]);
  const [pendingProposals, setPendingProposals] = useState<PendingProposalCard[]>([]);

  // Composer & Controls
  const [inputText, setInputText] = useState('');
  const [enableRecall, setEnableRecall] = useState(true);
  const [enableTools, setEnableTools] = useState(true);
  const [slot, setSlot] = useState<LlmSlotKey>('reasoning');
  const [bindMode, setBindMode] = useState<'squad' | 'character'>('squad');

  const [streamingSessionId, setStreamingSessionId] = useState<string | null>(null);
  const [streamingMessageId, setStreamingMessageId] = useState<string | null>(null);
  const [distilling, setDistilling] = useState(false);

  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const activeSessionIdRef = useRef<string | null>(null);
  activeSessionIdRef.current = activeSessionId;

  const isStreamingThisSession =
    streamingSessionId !== null && streamingSessionId === activeSessionId;

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId],
  );

  const apiKeyMissing = useMemo(() => {
    if (!settings) return false;
    return !settings.llm[slot]?.apiKey?.trim();
  }, [settings, slot]);

  const loadSessions = useCallback(async () => {
    const api = getMhxyApi();
    if (!api) return;
    try {
      const list = await api.llm.listSessions();
      const sorted = [...list].sort(
        (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
      );
      setSessions(sorted);
      setActiveSessionId((prev) => {
        if (prev && sorted.some((s) => s.id === prev)) return prev;
        return sorted[0]?.id ?? null;
      });
    } catch (err) {
      notify('error', '加载对话列表失败', formatError(err));
    }
  }, [notify]);

  const loadMemory = useCallback(async (): Promise<MemoryEntry[]> => {
    const api = getMhxyApi();
    if (!api) return [];
    try {
      const list = await api.memory.list();
      setMemoryEntries(list);
      return list;
    } catch (err) {
      notify('error', '加载长期记忆账本失败', formatError(err));
      return [];
    }
  }, [notify]);

  const syncProposalsBanner = useCallback(
    async (incoming?: MemoryProposal[]) => {
      const latestEntries = await loadMemory();
      const persistedProposed = latestEntries.filter((e) => e.status === 'proposed');

      const cards: PendingProposalCard[] = persistedProposed.map((entry) => ({
        key: `persisted-${entry.id}`,
        persistedId: entry.id,
        proposal: {
          scope: entry.scope,
          scopeId: entry.scopeId,
          category: entry.category,
          content: entry.content,
          status: 'proposed',
          sourceSessionId: entry.sourceSessionId,
        },
        draftContent: entry.content,
      }));

      if (incoming && incoming.length > 0) {
        const existingContents = new Set(persistedProposed.map((e) => e.content.trim()));
        incoming.forEach((prop, idx) => {
          if (!existingContents.has(prop.content.trim())) {
            cards.push({
              key: `local-${Date.now()}-${idx}`,
              proposal: prop,
              draftContent: prop.content,
            });
          }
        });
      }

      setPendingProposals(cards);
    },
    [loadMemory],
  );

  useEffect(() => {
    void loadSessions();
    void syncProposalsBanner();
  }, [loadSessions, syncProposalsBanner]);

  // Load messages whenever activeSessionId changes
  useEffect(() => {
    const api = getMhxyApi();
    if (!api || !activeSessionId) {
      setMessages([]);
      return;
    }
    setLoadingMessages(true);
    api.llm
      .getMessages(activeSessionId)
      .then(setMessages)
      .catch((err) => notify('error', '加载历史消息失败', formatError(err)))
      .finally(() => setLoadingMessages(false));
  }, [activeSessionId, notify]);

  // Auto-scroll when messages update
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, streamingMessageId, messages[messages.length - 1]?.content]);

  // Subscribe to SSE ChatStream events
  useEffect(() => {
    const api = getMhxyApi();
    if (!api) return;

    const upsertAssistantMessage = (
      sessionId: string,
      messageId: string,
      updater: (msg: ChatMessageRecord) => ChatMessageRecord,
    ) => {
      if (activeSessionIdRef.current !== sessionId) return;
      setMessages((prev) => {
        const idx = prev.findIndex((m) => m.id === messageId);
        if (idx === -1) {
          const base: ChatMessageRecord = {
            id: messageId,
            sessionId,
            role: 'assistant',
            content: '',
            reasoningContent: '',
            toolCalls: [],
            createdAt: new Date().toISOString(),
          };
          return [...prev, updater(base)];
        }
        const next = [...prev];
        next[idx] = updater(next[idx]);
        return next;
      });
    };

    const unsub = api.llm.onChatStream((event: ChatStreamEvent) => {
      switch (event.type) {
        case 'delta': {
          setStreamingSessionId(event.sessionId);
          setStreamingMessageId(event.messageId);
          upsertAssistantMessage(event.sessionId, event.messageId, (m) => ({
            ...m,
            content: (m.content ?? '') + event.text,
          }));
          break;
        }
        case 'reasoning_delta': {
          setStreamingSessionId(event.sessionId);
          setStreamingMessageId(event.messageId);
          upsertAssistantMessage(event.sessionId, event.messageId, (m) => ({
            ...m,
            reasoningContent: (m.reasoningContent ?? '') + event.text,
          }));
          break;
        }
        case 'tool_start': {
          setStreamingSessionId(event.sessionId);
          setStreamingMessageId(event.messageId);
          upsertAssistantMessage(event.sessionId, event.messageId, (m) => {
            const existing = m.toolCalls ?? [];
            const idx = existing.findIndex((t) => t.id === event.trace.id);
            const nextTools: ToolCallTrace[] =
              idx === -1
                ? [...existing, event.trace]
                : existing.map((t, i) => (i === idx ? event.trace : t));
            return { ...m, toolCalls: nextTools };
          });
          break;
        }
        case 'tool_end': {
          upsertAssistantMessage(event.sessionId, event.messageId, (m) => {
            const existing = m.toolCalls ?? [];
            const idx = existing.findIndex((t) => t.id === event.trace.id);
            const nextTools: ToolCallTrace[] =
              idx === -1
                ? [...existing, event.trace]
                : existing.map((t, i) => (i === idx ? event.trace : t));
            return { ...m, toolCalls: nextTools };
          });
          break;
        }
        case 'memory_proposals': {
          void syncProposalsBanner(event.proposals);
          notify('info', 'AI 提炼出新的长期记忆建议', '请在输入框上方核对并选择采纳或忽略');
          break;
        }
        case 'done': {
          setStreamingSessionId(null);
          setStreamingMessageId(null);
          if (activeSessionIdRef.current === event.sessionId) {
            setMessages((prev) => {
              const idx = prev.findIndex((m) => m.id === event.message.id);
              if (idx === -1) return [...prev, event.message];
              const next = [...prev];
              next[idx] = event.message;
              return next;
            });
          }
          void loadSessions();
          break;
        }
        case 'error': {
          setStreamingSessionId(null);
          setStreamingMessageId(null);
          notify('error', 'AI 顾问响应异常', event.error);
          break;
        }
      }
    });

    return () => unsub();
  }, [loadSessions, notify, syncProposalsBanner]);

  const handleCreateSession = async (): Promise<ChatSessionRecord | null> => {
    const api = getMhxyApi();
    if (!api) {
      notify('warning', '预览模式无法创建对话');
      return null;
    }
    try {
      const targetChar = characters.find((c) => c.id === selectedCharacterId) ?? characters[0] ?? null;
      const created = await api.llm.createSession({
        title:
          bindMode === 'squad' && activeSquad
            ? `${activeSquad.name} · 策略咨询`
            : targetChar
              ? `${targetChar.alias || targetChar.latestSnapshot?.basic.name || '角色'} · 咨询`
              : '新策略对话',
        squadId: bindMode === 'squad' ? activeSquad?.id ?? null : null,
        characterId: bindMode === 'character' ? targetChar?.id ?? null : null,
      });
      await loadSessions();
      setActiveSessionId(created.id);
      setMessages([]);
      return created;
    } catch (err) {
      notify('error', '新建对话失败', formatError(err));
      return null;
    }
  };

  const handleDeleteSession = async (sessionId: string) => {
    const api = getMhxyApi();
    if (!api) return;
    try {
      await api.llm.deleteSession(sessionId);
      if (activeSessionId === sessionId) {
        setActiveSessionId(null);
        setMessages([]);
      }
      await loadSessions();
      notify('info', '已删除对话记录');
    } catch (err) {
      notify('error', '删除对话失败', formatError(err));
    }
  };

  const handleSend = async (explicitPrompt?: string) => {
    const api = getMhxyApi();
    if (!api) {
      notify('warning', '预览模式无法发送消息');
      return;
    }
    const content = (explicitPrompt ?? inputText).trim();
    if (!content || isStreamingThisSession) return;

    if (apiKeyMissing) {
      notify(
        'warning',
        '尚未配置模型 API Key',
        '请前往「模型与设置」填写 DeepSeek / SiliconFlow / OpenRouter 密钥后再对话',
      );
    }

    let targetSessionId = activeSessionId;
    if (!targetSessionId) {
      const created = await handleCreateSession();
      if (!created) return;
      targetSessionId = created.id;
    }

    setInputText('');

    try {
      const ack = await api.llm.sendMessage({
        sessionId: targetSessionId,
        content,
        slot,
        enableRecall,
        enableTools,
      });

      if (ack.accepted) {
        setStreamingSessionId(targetSessionId);
        setStreamingMessageId(ack.assistantMessageId);
        const now = new Date().toISOString();
        setMessages((prev) => [
          ...prev,
          {
            id: ack.userMessageId,
            sessionId: targetSessionId!,
            role: 'user',
            content,
            createdAt: now,
          },
          {
            id: ack.assistantMessageId,
            sessionId: targetSessionId!,
            role: 'assistant',
            content: '',
            reasoningContent: '',
            toolCalls: [],
            createdAt: now,
          },
        ]);
      }
    } catch (err) {
      setStreamingSessionId(null);
      setStreamingMessageId(null);
      notify('error', '发送消息失败', formatError(err));
    }
  };

  const handleAbort = async () => {
    const api = getMhxyApi();
    if (!api || !activeSessionId) return;
    try {
      await api.llm.abortStream(activeSessionId);
      setStreamingSessionId(null);
      setStreamingMessageId(null);
      notify('info', '已停止生成');
    } catch (err) {
      notify('error', '停止生成失败', formatError(err));
    }
  };

  const handleManualDistill = async () => {
    const api = getMhxyApi();
    if (!api || !activeSessionId) return;
    setDistilling(true);
    try {
      const proposals = await api.llm.distillMemory(activeSessionId);
      await syncProposalsBanner(proposals);
      if (proposals.length === 0) {
        notify('info', '本轮对话未检测到需要沉淀的新长期记忆');
      } else {
        notify('success', `已提炼 ${proposals.length} 条记忆建议`, '请确认后写入长期记忆账本');
      }
    } catch (err) {
      notify('error', '提炼本轮记忆失败', formatError(err));
    } finally {
      setDistilling(false);
    }
  };

  const handleApproveCard = async (card: PendingProposalCard) => {
    const api = getMhxyApi();
    if (!api) return;
    try {
      if (card.persistedId) {
        await api.memory.approveProposal(card.persistedId, card.draftContent.trim());
      } else {
        await api.memory.create({
          scope: card.proposal.scope,
          scopeId: card.proposal.scopeId ?? activeSquad?.id,
          category: card.proposal.category,
          content: card.draftContent.trim(),
          status: 'active',
          sourceSessionId: activeSessionId ?? undefined,
        });
      }
      setPendingProposals((prev) => prev.filter((p) => p.key !== card.key));
      await loadMemory();
      notify('success', '已采纳并写入长期记忆');
    } catch (err) {
      notify('error', '写入记忆失败', formatError(err));
    }
  };

  const handleDismissCard = async (card: PendingProposalCard) => {
    const api = getMhxyApi();
    setPendingProposals((prev) => prev.filter((p) => p.key !== card.key));
    if (api && card.persistedId) {
      try {
        await api.memory.update({ id: card.persistedId, status: 'archived' });
        await loadMemory();
      } catch {
        // ignore secondary cleanup error
      }
    }
  };

  return (
    <div className="h-full flex overflow-hidden">
      {/* Left Column: Chat Sessions */}
      <aside
        className="w-60 shrink-0 border-r flex flex-col h-full overflow-hidden"
        style={{ backgroundColor: 'var(--app-surface)', borderColor: 'var(--app-border)' }}
      >
        <div
          className="p-3 border-b space-y-2"
          style={{ borderColor: 'var(--app-border)' }}
        >
          <div className="grid grid-cols-2 gap-1 app-panel p-0.5 text-[11px]">
            <button
              type="button"
              onClick={() => setBindMode('squad')}
              className={`py-1 rounded font-medium ${
                bindMode === 'squad' ? 'bg-blue-600 text-white' : 'app-secondary'
              }`}
            >
              绑定队伍
            </button>
            <button
              type="button"
              onClick={() => setBindMode('character')}
              className={`py-1 rounded font-medium ${
                bindMode === 'character' ? 'bg-blue-600 text-white' : 'app-secondary'
              }`}
            >
              绑定单号
            </button>
          </div>
          <button
            type="button"
            disabled={!isElectron}
            onClick={() => void handleCreateSession()}
            className="app-btn-primary w-full text-xs py-2"
          >
            <Plus className="h-3.5 w-3.5" />
            新对话
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-2 space-y-1">
          {sessions.length === 0 ? (
            <div className="p-4 text-center text-xs app-muted">
              暂无历史会话，点击上方「+ 新对话」或直接发送提问即可开启。
            </div>
          ) : (
            sessions.map((s) => {
              const active = s.id === activeSessionId;
              return (
                <div
                  key={s.id}
                  onClick={() => setActiveSessionId(s.id)}
                  className={`group rounded-lg px-2.5 py-2 cursor-pointer border transition-colors flex items-start justify-between gap-1.5 ${
                    active
                      ? 'bg-blue-500/15 border-blue-500/35 text-blue-600 dark:text-blue-300'
                      : 'border-transparent hover:bg-slate-500/10'
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold truncate flex items-center gap-1.5">
                      <MessageSquare className="h-3 w-3 shrink-0 opacity-70" />
                      <span className="truncate">{s.title}</span>
                    </div>
                    <div className="text-[10px] app-muted mt-0.5 flex items-center gap-2">
                      <span>{s.messageCount} 条</span>
                      <span>{formatDateTime(s.updatedAt)}</span>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDeleteSession(s.id);
                    }}
                    className="opacity-0 group-hover:opacity-100 p-1 rounded hover:text-red-500 transition-opacity"
                    title="删除对话"
                  >
                    <Trash2 className="h-3 w-3" />
                  </button>
                </div>
              );
            })
          )}
        </div>
      </aside>

      {/* Center Column: Streaming Chat Workspace */}
      <section className="flex-1 min-w-0 flex flex-col h-full overflow-hidden">
        {/* Top Controls Header */}
        <div
          className="px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-2"
          style={{ backgroundColor: 'var(--app-surface)', borderColor: 'var(--app-border)' }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Bot className="h-4.5 w-4.5 text-amber-500 shrink-0" />
            <span className="text-sm font-bold truncate">
              {activeSession?.title ?? 'AI 梦幻策略顾问'}
            </span>
            {activeSquad && (
              <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-blue-500/15 text-blue-600 dark:text-blue-300 shrink-0">
                上下文：{activeSquad.name}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            {/* Model Slot Selector */}
            <select
              value={slot}
              onChange={(e) => setSlot(e.target.value as LlmSlotKey)}
              className="app-input py-1 px-2 text-xs"
              title="选择调用槽位"
            >
              <option value="reasoning">主推理模型 ({settings?.llm.reasoning.model || 'reasoning'})</option>
              <option value="fast">轻量模型 ({settings?.llm.fast.model || 'fast'})</option>
            </select>

            {/* Recall Toggle */}
            <button
              type="button"
              onClick={() => setEnableRecall((v) => !v)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors ${
                enableRecall
                  ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-700 dark:text-emerald-300'
                  : 'app-panel app-muted'
              }`}
              title="开启后将自动召回历史对话、记忆与知识库文档"
            >
              <Database className="h-3 w-3" />
              记忆/知识召回
            </button>

            {/* Engine Tools Toggle */}
            <button
              type="button"
              onClick={() => setEnableTools((v) => !v)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors ${
                enableTools
                  ? 'bg-blue-500/15 border-blue-500/35 text-blue-600 dark:text-blue-300'
                  : 'app-panel app-muted'
              }`}
              title="允许 LLM 实时调用确定性宝石/修炼/配速/特技计算引擎"
            >
              <Wrench className="h-3 w-3" />
              数值引擎工具
            </button>

            {/* Manual Memory Distill */}
            <button
              type="button"
              disabled={distilling || !activeSessionId || messages.length === 0 || !isElectron}
              onClick={() => void handleManualDistill()}
              className="app-btn-secondary py-1 px-2.5 text-xs"
            >
              {distilling ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3 text-amber-500" />}
              手动提炼记忆
            </button>
          </div>
        </div>

        {/* Chat Messages Scroll Region */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          <PreviewModeBanner />

          {apiKeyMissing && (
            <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-700 dark:text-amber-300">
              <span>当前所选槽位尚未配置 API Key，请先配置 OpenAI 兼容模型（支持 DeepSeek / 硅基流动 / OpenRouter）。</span>
              <button
                type="button"
                onClick={() => setActivePage('settings')}
                className="app-btn-gold py-1 px-2.5 text-xs"
              >
                <Settings className="h-3.5 w-3.5" />
                去配置模型
              </button>
            </div>
          )}

          {loadingMessages ? (
            <div className="flex items-center justify-center py-12 app-muted text-xs gap-2">
              <Loader2 className="h-4 w-4 animate-spin" />
              加载对话记录中...
            </div>
          ) : messages.length === 0 ? (
            <div className="max-w-2xl mx-auto pt-8 space-y-5">
              <div className="text-center space-y-2">
                <div className="h-12 w-12 rounded-2xl bg-gradient-to-br from-amber-400 to-amber-600 text-slate-950 flex items-center justify-center mx-auto shadow-md">
                  <Bot className="h-6 w-6" />
                </div>
                <h2 className="text-lg font-bold">梦幻西游手游 · 五开 AI 策略顾问</h2>
                <p className="text-xs app-muted leading-relaxed">
                  已接入确定性数值引擎（双槽宝石 / 修炼 / 防乱敏配速链 / 候选号估值）与本地长期记忆账本。提问时模型会自动调取真实面板与公式结果，拒绝拍脑袋估算。
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => void handleSend(prompt)}
                    className="app-card p-3.5 text-left text-xs font-medium hover:border-blue-500/60 hover:bg-blue-500/5 transition-all flex items-center justify-between gap-2"
                  >
                    <span>{prompt}</span>
                    <Send className="h-3.5 w-3.5 text-blue-500 shrink-0" />
                  </button>
                ))}
              </div>
            </div>
          ) : (
            messages.map((msg) => (
              <ChatMessageBubble
                key={msg.id}
                message={msg}
                isStreaming={isStreamingThisSession && msg.id === streamingMessageId}
              />
            ))
          )}
          <div ref={chatEndRef} />
        </div>

        {/* Post-Chat Memory Proposal Banner */}
        {pendingProposals.length > 0 && (
          <div
            className="mx-4 mb-2 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 space-y-2 max-h-52 overflow-y-auto"
          >
            <div className="flex items-center justify-between text-xs font-semibold text-amber-700 dark:text-amber-300">
              <span className="inline-flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5" />
                待确认长期记忆提炼 ({pendingProposals.length})
              </span>
              <span className="text-[11px] font-normal opacity-80">可编辑内容后采纳写入右侧账本</span>
            </div>
            <div className="space-y-2">
              {pendingProposals.map((card) => (
                <div
                  key={card.key}
                  className="app-card p-2.5 flex flex-col sm:flex-row sm:items-center gap-2"
                >
                  <span
                    className={`shrink-0 px-2 py-0.5 rounded text-[10px] font-semibold border self-start sm:self-center ${MEMORY_CATEGORY_BADGE[card.proposal.category]}`}
                  >
                    {MEMORY_CATEGORY_LABELS[card.proposal.category]}
                  </span>
                  <input
                    type="text"
                    value={card.draftContent}
                    onChange={(e) =>
                      setPendingProposals((prev) =>
                        prev.map((p) =>
                          p.key === card.key ? { ...p, draftContent: e.target.value } : p,
                        ),
                      )
                    }
                    className="app-input flex-1 py-1 text-xs"
                  />
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleApproveCard(card)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium"
                    >
                      <Check className="h-3.5 w-3.5" />
                      采纳写入长期记忆
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDismissCard(card)}
                      className="app-btn-secondary py-1 px-2 text-xs"
                    >
                      <X className="h-3.5 w-3.5" />
                      忽略
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Composer Footer */}
        <div
          className="p-3.5 border-t"
          style={{ backgroundColor: 'var(--app-surface)', borderColor: 'var(--app-border)' }}
        >
          <div className="flex items-end gap-2">
            <textarea
              rows={2}
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              placeholder="输入你的五开配速、低成本宝石升级、特技缺口或预算分配问题...（Enter 发送，Shift+Enter 换行）"
              className="app-input flex-1 resize-none text-sm leading-relaxed"
              disabled={isStreamingThisSession}
            />
            {isStreamingThisSession ? (
              <button
                type="button"
                onClick={() => void handleAbort()}
                className="app-btn-danger h-[60px] px-4 shrink-0"
              >
                <Square className="h-4 w-4 fill-current" />
                停止生成
              </button>
            ) : (
              <button
                type="button"
                disabled={!inputText.trim() || !isElectron}
                onClick={() => void handleSend()}
                className="app-btn-primary h-[60px] px-5 shrink-0"
              >
                <Send className="h-4 w-4" />
                发送
              </button>
            )}
          </div>
        </div>
      </section>

      {/* Right Column: Long-term Memory Ledger Sidebar */}
      <MemorySidebar entries={memoryEntries} onRefresh={async () => { await loadMemory(); }} />
    </div>
  );
}
