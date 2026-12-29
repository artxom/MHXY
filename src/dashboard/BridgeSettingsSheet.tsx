import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Cloud,
  KeyRound,
  Loader2,
  Lock,
  Settings2,
  Sparkles,
  Unlock,
  X,
} from 'lucide-react';
import {
  fetchBridgeHealth,
  getEnvDefaultBridgeUrl,
  normalizeBridgeBaseUrl,
  verifyBridgePasscode,
} from './bridgeClient';

interface BridgeSettingsSheetProps {
  open: boolean;
  bridgeUrl: string;
  unlocked: boolean;
  vlmConfigured: boolean;
  reasonHint?: string | null;
  onClose: () => void;
  onUnlocked: (nextBridgeUrl: string, passcode: string, vlmConfigured: boolean) => void;
  onSaveBridgeUrlOnly: (nextBridgeUrl: string, vlmConfigured: boolean) => void;
  onLock: () => void;
}

export function BridgeSettingsSheet({
  open,
  bridgeUrl,
  unlocked,
  vlmConfigured,
  reasonHint,
  onClose,
  onUnlocked,
  onSaveBridgeUrlOnly,
  onLock,
}: BridgeSettingsSheetProps) {
  const envDefault = getEnvDefaultBridgeUrl();
  const [urlInput, setUrlInput] = useState(bridgeUrl);
  const [passcodeInput, setPasscodeInput] = useState('');
  const [showUrlEditor, setShowUrlEditor] = useState(!bridgeUrl);
  const [submitting, setSubmitting] = useState(false);
  const [testingHealth, setTestingHealth] = useState(false);
  const [healthText, setHealthText] = useState<string | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setUrlInput(bridgeUrl);
    setShowUrlEditor(!bridgeUrl);
    setPasscodeInput('');
    setErrorText(null);
    setHealthText(null);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, bridgeUrl, onClose]);

  if (!open) return null;

  const handleTestHealth = async () => {
    const norm = normalizeBridgeBaseUrl(urlInput);
    if (!norm) {
      setErrorText('请先填写你的 Cloudflare Worker 域名（如 https://mhxy-api.yourdomain.com）');
      return;
    }
    setTestingHealth(true);
    setErrorText(null);
    setHealthText(null);
    try {
      const h = await fetchBridgeHealth(norm);
      onSaveBridgeUrlOnly(norm, h.vlmConfigured);
      setHealthText(
        `连接成功 · 仓库 ${h.owner}/${h.repo}@${h.inventoryBranch}${
          h.vlmConfigured ? ' · 已启用 AI 视觉补认' : ' · 仅本地离线识别'
        }`,
      );
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingHealth(false);
    }
  };

  const handleUnlockSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const norm = normalizeBridgeBaseUrl(urlInput);
    if (!norm) {
      setShowUrlEditor(true);
      setErrorText('请先填写 Cloudflare Worker 域名地址');
      return;
    }
    if (!passcodeInput.trim()) {
      setErrorText('请输入编辑口令');
      return;
    }
    setSubmitting(true);
    setErrorText(null);
    try {
      const res = await verifyBridgePasscode(norm, passcodeInput.trim());
      onUnlocked(norm, passcodeInput.trim(), res.vlmConfigured);
      onClose();
    } catch (err) {
      setErrorText(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="编辑解锁与云端连接设置"
    >
      <div
        onClick={onClose}
        className="apple-sheet-backdrop fixed inset-0 bg-black/45 dark:bg-black/70 backdrop-blur-md"
      />

      <div className="apple-sheet-panel relative z-10 w-full sm:max-w-[440px] max-h-[90vh] overflow-y-auto rounded-t-[28px] sm:rounded-[28px] bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.12] shadow-[0_24px_64px_-12px_rgba(0,0,0,0.45)]">
        <div className="sm:hidden flex justify-center pt-2.5 pb-1">
          <span className="h-1 w-9 rounded-full bg-black/20 dark:bg-white/25" />
        </div>

        <div className="flex items-center justify-between px-5 pt-3 sm:pt-4 pb-2">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-[#007AFF]/[0.12] dark:bg-[#0A84FF]/20 text-[#007AFF] dark:text-[#409CFF]">
              {unlocked ? <Unlock className="h-3.5 w-3.5" /> : <KeyRound className="h-3.5 w-3.5" />}
            </span>
            <span className="text-[15px] font-bold text-[var(--apple-label)]">
              {unlocked ? '已解锁编辑权限' : '解锁云端编辑与上传'}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭设置"
            className="h-7 w-7 rounded-full bg-black/[0.08] dark:bg-white/[0.12] text-[var(--apple-label-secondary)] hover:text-[var(--apple-label)] flex items-center justify-center"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form
          onSubmit={(e) => void handleUnlockSubmit(e)}
          className="px-5 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-2 space-y-4"
        >
          {reasonHint && !unlocked && (
            <div className="rounded-[16px] bg-[#007AFF]/[0.1] dark:bg-[#0A84FF]/[0.15] px-3.5 py-2.5 text-[12.5px] text-[#0066D6] dark:text-[#64B5FF]">
              {reasonHint}
            </div>
          )}

          {/* Current Unlock Status Card */}
          {unlocked && (
            <div className="rounded-[18px] bg-white dark:bg-[#2C2C2E] p-4 border border-[#34C759]/35 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[#1D8A3E] dark:text-[#30D158]">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  本设备已解锁（免重复输入口令）
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onLock();
                    onClose();
                  }}
                  className="inline-flex items-center gap-1 rounded-full bg-[#FF3B30]/[0.12] dark:bg-[#FF453A]/[0.18] px-2.5 py-1 text-[11.5px] font-semibold text-[#FF3B30] dark:text-[#FF6961] hover:opacity-85"
                >
                  <Lock className="h-3 w-3" />
                  退出锁定
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--apple-label-secondary)]">
                <span className="inline-flex items-center gap-1">
                  <Cloud className="h-3.5 w-3.5" />
                  {bridgeUrl || '未配置'}
                </span>
                {vlmConfigured && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-[#AF52DE]/15 px-2 py-0.5 text-[10.5px] font-semibold text-[#AF52DE] dark:text-[#DA8FFF]">
                    <Sparkles className="h-3 w-3" />
                    AI 视觉补认可用
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Passcode Input */}
          {!unlocked && (
            <div className="rounded-[18px] bg-white dark:bg-[#2C2C2E] p-4 border border-black/[0.05] dark:border-white/[0.07] space-y-2.5">
              <label className="block text-[12.5px] font-semibold text-[var(--apple-label)]">
                编辑口令（仅存本机浏览器）
              </label>
              <input
                type="password"
                autoFocus
                autoComplete="current-password"
                value={passcodeInput}
                onChange={(e) => setPasscodeInput(e.target.value)}
                placeholder="输入 Worker 中设置的 WRITE_PASSCODE"
                className="apple-search-field w-full h-11 px-3.5 text-[14px]"
              />
              <p className="text-[11.5px] text-[var(--apple-label-secondary)] leading-relaxed">
                查看摆摊行情与五开卡包始终免密；解锁后可上传截图、一键「已上架 -1」、手动改库存并同步给 Mac 发 Bark 提醒。
              </p>
            </div>
          )}

          {/* Worker Bridge URL Configuration */}
          <div className="rounded-[18px] bg-white dark:bg-[#2C2C2E] p-4 border border-black/[0.05] dark:border-white/[0.07] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--apple-label)]">
                <Settings2 className="h-3.5 w-3.5 text-[var(--apple-label-secondary)]" />
                Cloudflare Worker 地址
              </span>
              {bridgeUrl && !showUrlEditor && (
                <button
                  type="button"
                  onClick={() => setShowUrlEditor(true)}
                  className="text-[12px] font-medium text-[#007AFF] dark:text-[#409CFF] hover:underline"
                >
                  修改地址
                </button>
              )}
            </div>

            {!showUrlEditor && bridgeUrl ? (
              <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--apple-label-secondary)]">
                <span className="truncate font-mono">{bridgeUrl}</span>
                <button
                  type="button"
                  disabled={testingHealth}
                  onClick={() => void handleTestHealth()}
                  className="shrink-0 rounded-full bg-black/[0.06] dark:bg-white/[0.1] px-2.5 py-1 text-[11px] font-semibold text-[var(--apple-label)]"
                >
                  {testingHealth ? '检测中…' : '测连通'}
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                <input
                  type="url"
                  value={urlInput}
                  onChange={(e) => setUrlInput(e.target.value)}
                  placeholder="https://mhxy-api.yourdomain.com"
                  className="apple-search-field w-full h-10 px-3 text-[13px] font-mono"
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[var(--apple-label-tertiary)]">
                    {envDefault ? `默认：${envDefault}` : '填写绑定到 Cloudflare 的自有域名'}
                  </span>
                  <button
                    type="button"
                    disabled={testingHealth}
                    onClick={() => void handleTestHealth()}
                    className="inline-flex items-center gap-1 rounded-full bg-black/[0.06] dark:bg-white/[0.1] px-3 py-1 text-[11.5px] font-semibold text-[var(--apple-label)] hover:opacity-85 disabled:opacity-50"
                  >
                    {testingHealth && <Loader2 className="h-3 w-3 animate-spin" />}
                    测试并保存地址
                  </button>
                </div>
              </div>
            )}

            {healthText && (
              <div className="text-[11.5px] font-medium text-[#1D8A3E] dark:text-[#30D158]">
                {healthText}
              </div>
            )}
          </div>

          {errorText && (
            <div className="rounded-[14px] bg-[#FF3B30]/[0.1] dark:bg-[#FF453A]/[0.16] px-3.5 py-2.5 text-[12.5px] font-medium text-[#C81E1E] dark:text-[#FF6961]">
              {errorText}
            </div>
          )}

          {!unlocked ? (
            <button
              type="submit"
              disabled={submitting}
              className="w-full h-11 rounded-[15px] bg-[#007AFF] dark:bg-[#0A84FF] text-white text-[15px] font-semibold flex items-center justify-center gap-2 transition-opacity hover:opacity-90 disabled:opacity-50"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              验证口令并解锁
            </button>
          ) : (
            <button
              type="button"
              onClick={onClose}
              className="w-full h-11 rounded-[15px] bg-[#007AFF] dark:bg-[#0A84FF] text-white text-[15px] font-semibold transition-opacity hover:opacity-90"
            >
              完成
            </button>
          )}
        </form>
      </div>
    </div>
  );
}
