import { useState } from 'react';
import {
  Bot,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  User,
  Wrench,
  XCircle,
} from 'lucide-react';
import type { ChatMessageRecord, ToolCallTrace } from '@shared/types';
import { MarkdownView } from '@/components/MarkdownView';
import { formatDateTime } from '@/store/format';

interface ChatMessageBubbleProps {
  message: ChatMessageRecord;
  isStreaming?: boolean;
}

function ToolTraceRow({ trace }: { trace: ToolCallTrace }) {
  const [open, setOpen] = useState(false);

  return (
    <div className="rounded-lg border text-xs overflow-hidden" style={{ borderColor: 'var(--app-border)' }}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-3 py-2 flex items-center justify-between gap-2 hover:bg-slate-500/5 transition-colors text-left"
      >
        <div className="flex items-center gap-2 min-w-0">
          {open ? (
            <ChevronDown className="h-3.5 w-3.5 app-muted shrink-0" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 app-muted shrink-0" />
          )}
          {trace.status === 'running' ? (
            <Loader2 className="h-3.5 w-3.5 text-blue-500 animate-spin shrink-0" />
          ) : trace.status === 'error' ? (
            <XCircle className="h-3.5 w-3.5 text-red-500 shrink-0" />
          ) : (
            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0" />
          )}
          <code className="font-mono font-semibold text-blue-600 dark:text-blue-300 shrink-0">
            {trace.toolName}
          </code>
          {trace.resultSummary && (
            <span className="app-muted truncate">{trace.resultSummary}</span>
          )}
        </div>
        <span className="text-[10px] font-mono app-muted shrink-0">
          {trace.status === 'running' ? '计算中...' : `${trace.durationMs}ms`}
        </span>
      </button>

      {open && (
        <div
          className="px-3 py-2.5 border-t space-y-2 text-[11px] font-mono"
          style={{ backgroundColor: 'var(--app-panel)', borderColor: 'var(--app-border)' }}
        >
          <div>
            <div className="text-[10px] font-sans font-semibold app-muted mb-1">输入参数 (Args)</div>
            <pre className="whitespace-pre-wrap break-all max-h-40 overflow-y-auto p-2 rounded border" style={{ backgroundColor: 'var(--app-surface)', borderColor: 'var(--app-border)' }}>
              {JSON.stringify(trace.args ?? {}, null, 2)}
            </pre>
          </div>
          {trace.error ? (
            <div className="text-red-500 font-sans">错误：{trace.error}</div>
          ) : (
            <div>
              <div className="text-[10px] font-sans font-semibold app-muted mb-1">
                返回结果 (Output)
              </div>
              <pre className="whitespace-pre-wrap break-all max-h-56 overflow-y-auto p-2 rounded border" style={{ backgroundColor: 'var(--app-surface)', borderColor: 'var(--app-border)' }}>
                {trace.resultJson !== undefined
                  ? JSON.stringify(trace.resultJson, null, 2)
                  : trace.resultSummary || '（无输出）'}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ChatMessageBubble({ message, isStreaming = false }: ChatMessageBubbleProps) {
  const [reasoningOpen, setReasoningOpen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(true);

  if (message.role === 'user') {
    return (
      <div className="flex justify-end gap-2.5">
        <div className="max-w-[82%] rounded-2xl rounded-tr-sm bg-blue-600 text-white px-4 py-2.5 shadow-sm">
          <div className="text-sm whitespace-pre-wrap leading-relaxed">{message.content}</div>
          <div className="text-[10px] text-blue-100/80 text-right mt-1">
            {formatDateTime(message.createdAt)}
          </div>
        </div>
        <div className="h-7 w-7 rounded-full bg-blue-600/15 border border-blue-500/30 text-blue-500 flex items-center justify-center shrink-0 mt-0.5">
          <User className="h-3.5 w-3.5" />
        </div>
      </div>
    );
  }

  const hasReasoning = Boolean(message.reasoningContent && message.reasoningContent.trim());
  const hasTools = Boolean(message.toolCalls && message.toolCalls.length > 0);

  return (
    <div className="flex items-start gap-2.5">
      <div className="h-7 w-7 rounded-full bg-amber-500/15 border border-amber-500/35 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0 mt-0.5">
        <Bot className="h-4 w-4" />
      </div>

      <div className="flex-1 min-w-0 max-w-[90%] space-y-2">
        <div className="flex items-center gap-2 text-[11px] app-muted">
          <span className="font-semibold text-current">AI 策略顾问</span>
          {message.modelUsed && (
            <span className="px-1.5 py-0.5 rounded bg-slate-500/15 font-mono text-[10px]">
              {message.modelUsed}
            </span>
          )}
          <span>{formatDateTime(message.createdAt)}</span>
          {isStreaming && (
            <span className="inline-flex items-center gap-1 text-blue-500 font-medium">
              <Loader2 className="h-3 w-3 animate-spin" />
              生成中...
            </span>
          )}
        </div>

        {/* Collapsible Reasoning Block */}
        {hasReasoning && (
          <div className="app-panel overflow-hidden">
            <button
              type="button"
              onClick={() => setReasoningOpen((v) => !v)}
              className="w-full px-3 py-2 flex items-center justify-between text-xs font-medium text-purple-600 dark:text-purple-300 hover:bg-slate-500/5"
            >
              <span className="inline-flex items-center gap-1.5">
                {isStreaming && !message.content ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Brain className="h-3.5 w-3.5" />
                )}
                深度思考过程 ({message.reasoningContent?.length ?? 0} 字)
              </span>
              {reasoningOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </button>
            {reasoningOpen && (
              <div
                className="px-3.5 py-2.5 border-t text-xs app-muted whitespace-pre-wrap leading-relaxed max-h-72 overflow-y-auto"
                style={{ borderColor: 'var(--app-border)' }}
              >
                {message.reasoningContent}
              </div>
            )}
          </div>
        )}

        {/* Collapsible Deterministic Engine Tool Calls */}
        {hasTools && (
          <div className="app-panel overflow-hidden">
            <button
              type="button"
              onClick={() => setToolsOpen((v) => !v)}
              className="w-full px-3 py-2 flex items-center justify-between text-xs font-medium text-emerald-600 dark:text-emerald-400 hover:bg-slate-500/5"
            >
              <span className="inline-flex items-center gap-1.5">
                <Wrench className="h-3.5 w-3.5" />
                数值引擎工具调用记录 ({message.toolCalls!.length} 次)
              </span>
              {toolsOpen ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </button>
            {toolsOpen && (
              <div
                className="p-2 border-t space-y-1.5"
                style={{ borderColor: 'var(--app-border)' }}
              >
                {message.toolCalls!.map((tc) => (
                  <ToolTraceRow key={tc.id} trace={tc} />
                ))}
              </div>
            )}
          </div>
        )}

        {/* Main Assistant Answer */}
        <div className="app-card px-4 py-3">
          {message.content ? (
            <MarkdownView content={message.content} />
          ) : isStreaming ? (
            <div className="text-xs app-muted flex items-center gap-2 py-1">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-500" />
              正在结合数值引擎计算结果与历史记忆生成策略建议...
            </div>
          ) : (
            <div className="text-xs app-muted">（无文本回复）</div>
          )}
        </div>
      </div>
    </div>
  );
}
