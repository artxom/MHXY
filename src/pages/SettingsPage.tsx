import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Eye,
  EyeOff,
  Loader2,
  Moon,
  Save,
  Server,
  Sliders,
  Sparkles,
  Sun,
  Wifi,
  XCircle,
} from 'lucide-react';
import type { AppSettings, LlmModelSlotConfig, LlmSlotKey, LlmTestResult } from '@shared/types';
import { useApp } from '@/store/AppContext';
import { formatError, getMhxyApi } from '@/store/api';
import { LLM_PROVIDER_PRESETS, createDefaultSlotConfig } from '@/store/format';
import { PreviewModeBanner } from '@/components/EmptyStateBanner';

function buildFallbackSettings(theme: 'dark' | 'light'): AppSettings {
  return {
    syncWorkspaceDir: '',
    activePriceProfile: 'default-server',
    theme,
    llm: {
      reasoning: createDefaultSlotConfig('reasoning'),
      fast: createDefaultSlotConfig('fast'),
      autoDistillMemory: true,
      contextTopK: 6,
    },
  };
}

export function SettingsPage() {
  const {
    isElectron,
    settings,
    theme,
    appInfo,
    updateSettingsLocal,
    notify,
  } = useApp();

  const [draft, setDraft] = useState<AppSettings>(() =>
    settings ? structuredClone(settings) : buildFallbackSettings(theme),
  );
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);

  const [showKey, setShowKey] = useState<Record<LlmSlotKey, boolean>>({
    reasoning: false,
    fast: false,
  });
  const [testingSlot, setTestingSlot] = useState<LlmSlotKey | null>(null);
  const [testResults, setTestResults] = useState<Partial<Record<LlmSlotKey, LlmTestResult>>>({});

  useEffect(() => {
    if (settings) {
      setDraft(structuredClone(settings));
      setDirty(false);
    }
  }, [settings]);

  const updateSlot = (slot: LlmSlotKey, patch: Partial<LlmModelSlotConfig>) => {
    setDraft((prev) => ({
      ...prev,
      llm: {
        ...prev.llm,
        [slot]: {
          ...prev.llm[slot],
          ...patch,
        },
      },
    }));
    setDirty(true);
  };

  const applyPreset = (slot: LlmSlotKey, presetId: string) => {
    const preset = LLM_PROVIDER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    updateSlot(slot, {
      baseUrl: preset.baseUrl,
      model: preset.defaultModel[slot],
    });
  };

  const handleTestConnection = async (slot: LlmSlotKey) => {
    const api = getMhxyApi();
    if (!api) {
      notify('warning', '预览模式无法测试模型连通性');
      return;
    }
    const cfg = draft.llm[slot];
    if (!cfg.baseUrl.trim() || !cfg.model.trim()) {
      notify('warning', '请先填写 Base URL 和 Model ID');
      return;
    }
    setTestingSlot(slot);
    try {
      const res = await api.llm.testConnection(slot, cfg);
      setTestResults((prev) => ({ ...prev, [slot]: res }));
      if (res.ok) {
        notify(
          'success',
          `${slot === 'reasoning' ? '主推理模型' : '轻量模型'}连通性测试通过`,
          `延迟 ${res.latencyMs}ms${res.modelEcho ? ` · ${res.modelEcho}` : ''}`,
        );
      } else {
        notify('error', '模型连通性测试失败', res.error ?? '请检查 Base URL、API Key 或代理设置');
      }
    } catch (err) {
      const errMsg = formatError(err);
      setTestResults((prev) => ({
        ...prev,
        [slot]: { ok: false, slot, latencyMs: 0, error: errMsg },
      }));
      notify('error', '连通性测试异常', errMsg);
    } finally {
      setTestingSlot(null);
    }
  };

  const handleSaveSettings = async () => {
    const api = getMhxyApi();
    if (!api) {
      updateSettingsLocal(draft);
      setDirty(false);
      notify('info', '预览模式已暂存界面主题设置');
      return;
    }
    setSaving(true);
    try {
      const saved = await api.settings.save(draft);
      updateSettingsLocal(saved);
      setDraft(structuredClone(saved));
      setDirty(false);
      notify('success', '所有模型与系统设置已保存');
    } catch (err) {
      notify('error', '保存设置失败', formatError(err));
    } finally {
      setSaving(false);
    }
  };

  const renderSlotCard = (
    slot: LlmSlotKey,
    title: string,
    subtitle: string,
    accentClass: string,
  ) => {
    const cfg = draft.llm[slot];
    const testRes = testResults[slot];
    const isTesting = testingSlot === slot;

    return (
      <div className="app-card p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-bold flex items-center gap-2">
              <Cpu className={`h-4.5 w-4.5 ${accentClass}`} />
              {title}
            </h2>
            <p className="text-xs app-muted mt-0.5">{subtitle}</p>
          </div>

          <button
            type="button"
            disabled={isTesting || !isElectron}
            onClick={() => void handleTestConnection(slot)}
            className="app-btn-secondary text-xs"
          >
            {isTesting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Wifi className="h-3.5 w-3.5" />
            )}
            测试连通性
          </button>
        </div>

        {/* One-Click Provider Presets */}
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold app-muted">一键预设服务商</div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {LLM_PROVIDER_PRESETS.map((preset) => {
              const matched = cfg.baseUrl.trim() === preset.baseUrl;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => applyPreset(slot, preset.id)}
                  className={`p-2 rounded-lg border text-left transition-colors ${
                    matched
                      ? 'border-blue-500 bg-blue-500/10'
                      : 'app-panel hover:border-blue-500/40'
                  }`}
                >
                  <div className="text-xs font-semibold truncate">{preset.label}</div>
                  <div className="text-[10px] app-muted truncate mt-0.5">{preset.desc}</div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Form Fields */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
          <div>
            <label className="block font-medium app-secondary mb-1">Base URL (OpenAI 兼容)</label>
            <input
              type="text"
              value={cfg.baseUrl}
              onChange={(e) => updateSlot(slot, { baseUrl: e.target.value })}
              placeholder="https://api.deepseek.com/v1"
              className="app-input w-full font-mono text-xs"
            />
          </div>

          <div>
            <label className="block font-medium app-secondary mb-1">Model ID</label>
            <input
              type="text"
              value={cfg.model}
              onChange={(e) => updateSlot(slot, { model: e.target.value })}
              placeholder={slot === 'reasoning' ? 'deepseek-reasoner' : 'deepseek-chat'}
              className="app-input w-full font-mono text-xs"
            />
          </div>

          <div>
            <label className="block font-medium app-secondary mb-1">API Key</label>
            <div className="relative">
              <input
                type={showKey[slot] ? 'text' : 'password'}
                value={cfg.apiKey}
                onChange={(e) => updateSlot(slot, { apiKey: e.target.value })}
                placeholder="sk-..."
                className="app-input w-full pr-9 font-mono text-xs"
              />
              <button
                type="button"
                onClick={() => setShowKey((prev) => ({ ...prev, [slot]: !prev[slot] }))}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 app-muted hover:text-current"
                aria-label="切换密钥可见性"
              >
                {showKey[slot] ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            </div>
          </div>

          <div>
            <label className="block font-medium app-secondary mb-1">HTTP 代理地址 (可选)</label>
            <input
              type="text"
              value={cfg.proxyUrl ?? ''}
              onChange={(e) => updateSlot(slot, { proxyUrl: e.target.value })}
              placeholder="例如：http://127.0.0.1:7890"
              className="app-input w-full font-mono text-xs"
            />
          </div>

          <div className="grid grid-cols-3 gap-2 sm:col-span-2">
            <div>
              <label className="block font-medium app-secondary mb-1">Temperature</label>
              <input
                type="number"
                step={0.1}
                min={0}
                max={2}
                value={cfg.temperature ?? 0.3}
                onChange={(e) => updateSlot(slot, { temperature: Number(e.target.value) })}
                className="app-input w-full font-mono text-xs"
              />
            </div>
            <div>
              <label className="block font-medium app-secondary mb-1">Max Tokens</label>
              <input
                type="number"
                step={256}
                min={256}
                max={65536}
                value={cfg.maxTokens ?? 4096}
                onChange={(e) => updateSlot(slot, { maxTokens: Number(e.target.value) })}
                className="app-input w-full font-mono text-xs"
              />
            </div>
            <div>
              <label className="block font-medium app-secondary mb-1">超时 (ms)</label>
              <input
                type="number"
                step={5000}
                min={5000}
                value={cfg.timeoutMs ?? 120000}
                onChange={(e) => updateSlot(slot, { timeoutMs: Number(e.target.value) })}
                className="app-input w-full font-mono text-xs"
              />
            </div>
          </div>
        </div>

        {/* Live Connectivity Test Status Banner */}
        {testRes && (
          <div
            className={`rounded-lg border px-3.5 py-2 text-xs flex flex-wrap items-center justify-between gap-2 ${
              testRes.ok
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-red-500/40 bg-red-500/10 text-red-600 dark:text-red-300'
            }`}
          >
            <span className="inline-flex items-center gap-1.5 font-medium">
              {testRes.ok ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : (
                <XCircle className="h-4 w-4 shrink-0" />
              )}
              {testRes.ok
                ? `连接正常${testRes.modelEcho ? ` (${testRes.modelEcho})` : ''}`
                : `连接失败：${testRes.error ?? '未知错误'}`}
            </span>
            {testRes.ok && (
              <span className="font-mono font-semibold">延迟 {testRes.latencyMs} ms</span>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="p-5 max-w-6xl mx-auto space-y-5">
      <PreviewModeBanner />

      {/* Header & Save Button */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight">模型配置与系统设置</h1>
          <p className="text-xs app-muted mt-0.5">
            配置双槽位 OpenAI 兼容模型（主推理 + 轻量整理）、三层记忆召回参数与界面外观。
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          {dirty && (
            <span className="text-xs text-amber-600 dark:text-amber-400 font-medium">
              • 有未保存更改
            </span>
          )}
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleSaveSettings()}
            className="app-btn-primary"
          >
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            保存所有设置
          </button>
        </div>
      </div>

      {/* Dual-Slot LLM Cards */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        {renderSlotCard(
          'reasoning',
          '主推理模型 (reasoning)',
          '用于五开策略咨询、深度思考推理与确定性数值引擎 Tool Calling。',
          'text-blue-500',
        )}
        {renderSlotCard(
          'fast',
          '轻量整理模型 (fast)',
          '用于对话结束后自动提炼长期记忆建议、生成会话标题与轻量摘要。',
          'text-emerald-500',
        )}
      </div>

      {/* Memory, Retrieval & Theme Settings */}
      <div className="app-card p-5 space-y-4">
        <h2 className="text-base font-bold flex items-center gap-2">
          <Sliders className="h-4.5 w-4.5 text-amber-500" />
          记忆召回与界面偏好
        </h2>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
          <div className="app-panel p-3.5 flex items-center justify-between gap-3">
            <div>
              <div className="font-semibold flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-amber-500" />
                对话后自动提炼长期记忆
              </div>
              <div className="text-[11px] app-muted mt-0.5">
                每轮回答后由轻量模型提炼预算、配速与方案建议（需人工确认才生效）
              </div>
            </div>
            <input
              type="checkbox"
              checked={draft.llm.autoDistillMemory}
              onChange={(e) => {
                setDraft({
                  ...draft,
                  llm: { ...draft.llm, autoDistillMemory: e.target.checked },
                });
                setDirty(true);
              }}
              className="h-4 w-4 accent-blue-600 shrink-0"
            />
          </div>

          <div className="app-panel p-3.5 space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold">Layer-2 召回片段数 (contextTopK)</span>
              <span className="font-mono font-bold text-blue-500">{draft.llm.contextTopK}</span>
            </div>
            <input
              type="range"
              min={1}
              max={15}
              value={draft.llm.contextTopK}
              onChange={(e) => {
                setDraft({
                  ...draft,
                  llm: { ...draft.llm, contextTopK: Number(e.target.value) },
                });
                setDirty(true);
              }}
              className="w-full accent-blue-600"
            />
            <div className="text-[11px] app-muted">
              每次对话自动从知识库、历史聊天和数值计算记录召回最相关的 Top-K 条目
            </div>
          </div>

          <div className="app-panel p-3.5 space-y-2">
            <div className="font-semibold">桌面主题外观</div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setDraft({ ...draft, theme: 'dark' });
                  setDirty(true);
                }}
                className={`py-2 rounded-lg border text-xs font-semibold inline-flex items-center justify-center gap-1.5 ${
                  draft.theme === 'dark'
                    ? 'border-blue-500 bg-blue-500/15 text-blue-600 dark:text-blue-300'
                    : 'border-transparent bg-slate-500/10 app-secondary'
                }`}
              >
                <Moon className="h-3.5 w-3.5" />
                深色暗夜
              </button>
              <button
                type="button"
                onClick={() => {
                  setDraft({ ...draft, theme: 'light' });
                  setDirty(true);
                }}
                className={`py-2 rounded-lg border text-xs font-semibold inline-flex items-center justify-center gap-1.5 ${
                  draft.theme === 'light'
                    ? 'border-blue-500 bg-blue-500/15 text-blue-600 dark:text-blue-300'
                    : 'border-transparent bg-slate-500/10 app-secondary'
                }`}
              >
                <Sun className="h-3.5 w-3.5" />
                浅色明净
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Runtime Diagnostics */}
      <div className="app-card p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-bold flex items-center gap-2">
            <Server className="h-4.5 w-4.5 text-emerald-500" />
            运行环境与本地服务诊断
          </h2>
          {appInfo && (
            <span className="text-xs font-mono app-muted">
              v{appInfo.version} · {appInfo.platform}
            </span>
          )}
        </div>

        {!appInfo ? (
          <div className="app-panel p-4 text-xs app-muted">
            当前未连接到 Electron 主进程（预览模式）。
          </div>
        ) : (
          <div className="space-y-3">
            {/* Service Health Pills */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
              {(
                [
                  { key: 'storage', label: 'SQLite & 同步存储' },
                  { key: 'cbg', label: '藏宝阁提取服务' },
                  { key: 'engine', label: '确定性数值引擎' },
                  { key: 'llm', label: 'AI 策略顾问服务' },
                ] as const
              ).map((svc) => {
                const ok = appInfo.servicesReady[svc.key];
                return (
                  <div
                    key={svc.key}
                    className={`rounded-lg border px-3 py-2.5 flex items-center justify-between ${
                      ok
                        ? 'border-emerald-500/35 bg-emerald-500/5'
                        : 'border-amber-500/35 bg-amber-500/5'
                    }`}
                  >
                    <span className="font-medium">{svc.label}</span>
                    <span
                      className={`text-[11px] font-bold ${
                        ok ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-500'
                      }`}
                    >
                      {ok ? '● 就绪' : '○ 待加载'}
                    </span>
                  </div>
                );
              })}
            </div>

            {/* Paths & Versions */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
              <div className="app-panel p-3 space-y-1">
                <div className="text-[11px] app-muted">SQLite 数据库路径</div>
                <div className="font-mono text-[11px] break-all">{appInfo.dbPath}</div>
              </div>
              <div className="app-panel p-3 space-y-1">
                <div className="text-[11px] app-muted">同步工作区目录 (sync-workspace)</div>
                <div className="font-mono text-[11px] break-all">{appInfo.syncWorkspaceDir}</div>
              </div>
              <div className="app-panel p-3 space-y-1">
                <div className="text-[11px] app-muted">应用数据目录 (userData)</div>
                <div className="font-mono text-[11px] break-all">{appInfo.userDataDir}</div>
              </div>
              <div className="app-panel p-3 space-y-1">
                <div className="text-[11px] app-muted">运行时版本</div>
                <div className="font-mono text-[11px]">
                  Electron {appInfo.electronVersion} · Node {appInfo.nodeVersion} · {appInfo.platform}
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
