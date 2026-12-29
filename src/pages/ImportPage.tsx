import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardPaste,
  Coins,
  ExternalLink,
  FileJson,
  Globe,
  Link2,
  Loader2,
  RefreshCw,
  Save,
  Sparkles,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import type { CharacterSnapshot, ParsedCbgUrl } from '@shared/types';
import { useApp } from '@/store/AppContext';
import { formatError, getMhxyApi } from '@/store/api';
import {
  ROLE_BADGE_CLASS,
  ROLE_LABELS,
  formatCompactWan,
  formatRmb,
  getBracketLabel,
} from '@/store/format';
import { PreviewModeBanner } from '@/components/EmptyStateBanner';

type SaveTargetMode = 'squad' | 'candidate' | 'update_existing';

export function ImportPage() {
  const {
    isElectron,
    squads,
    activeSquadId,
    characters,
    cbgBrowserState,
    lastExtractedSnapshot,
    clearLastExtractedSnapshot,
    refreshCharacters,
    refreshSquads,
    openCreateSquadModal,
    navigateToCharacter,
    setActivePage,
    notify,
  } = useApp();

  const [rawInput, setRawInput] = useState('');
  const [parsedUrl, setParsedUrl] = useState<ParsedCbgUrl | null>(null);
  const [parsingUrl, setParsingUrl] = useState(false);

  const [directLoading, setDirectLoading] = useState(false);
  const [browserLoading, setBrowserLoading] = useState(false);
  const [extractLoading, setExtractLoading] = useState(false);
  const [requiresBrowserHint, setRequiresBrowserHint] = useState(false);

  const [showJsonPanel, setShowJsonPanel] = useState(false);
  const [rawJsonText, setRawJsonText] = useState('');
  const [jsonLoading, setJsonLoading] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [previewSnapshot, setPreviewSnapshot] = useState<CharacterSnapshot | null>(null);
  const [importWarnings, setImportWarnings] = useState<string[]>([]);

  // Save target options
  const [targetMode, setTargetMode] = useState<SaveTargetMode>('squad');
  const [targetSquadId, setTargetSquadId] = useState<string>(activeSquadId ?? '');
  const [existingCharId, setExistingCharId] = useState<string>('');
  const [alias, setAlias] = useState('');
  const [saving, setSaving] = useState(false);
  const [savedCharacterId, setSavedCharacterId] = useState<string | null>(null);

  // Sync default target squad when activeSquadId or squads list changes
  useEffect(() => {
    if (activeSquadId && (!targetSquadId || !squads.some((s) => s.id === targetSquadId))) {
      setTargetSquadId(activeSquadId);
    }
  }, [activeSquadId, squads, targetSquadId]);

  // Accept snapshot pushed asynchronously from embedded browser event
  useEffect(() => {
    if (lastExtractedSnapshot) {
      setPreviewSnapshot(lastExtractedSnapshot);
      setImportWarnings(
        Array.from(
          new Set((lastExtractedSnapshot.completenessWarnings ?? []).map((w) => w.trim()).filter(Boolean)),
        ),
      );
      setAlias('');
      setSavedCharacterId(null);
      clearLastExtractedSnapshot();
    }
  }, [lastExtractedSnapshot, clearLastExtractedSnapshot]);

  // Debounced live URL parser
  useEffect(() => {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      setParsedUrl(null);
      setRequiresBrowserHint(false);
      return;
    }

    const api = getMhxyApi();
    if (!api) {
      // Lightweight preview-mode client fallback display
      const match = trimmed.match(/https?:\/\/[^\s]+/i);
      setParsedUrl(
        match
          ? {
              rawUrl: trimmed,
              serverId: '预览模式',
              ordersn: '预览模式',
              normalizedUrl: match[0],
              isValid: true,
            }
          : null,
      );
      return;
    }

    const timer = window.setTimeout(() => {
      setParsingUrl(true);
      api.cbg
        .parseUrl(trimmed)
        .then((res) => {
          setParsedUrl(res);
          setRequiresBrowserHint(false);
        })
        .catch(() => {
          setParsedUrl(null);
        })
        .finally(() => setParsingUrl(false));
    }, 260);

    return () => window.clearTimeout(timer);
  }, [rawInput]);

  const applyImportedSnapshot = (snapshot: CharacterSnapshot, warnings: string[]) => {
    setPreviewSnapshot(snapshot);
    setImportWarnings(
      Array.from(
        new Set(
          [...warnings, ...(snapshot.completenessWarnings ?? [])]
            .map((w) => w.trim())
            .filter(Boolean),
        ),
      ),
    );
    setSavedCharacterId(null);
    setRequiresBrowserHint(false);

    // Auto-suggest matching existing character if ordersn or name+server matches
    const matched = characters.find(
      (c) =>
        (c.latestSnapshot?.basic.ordersn &&
          snapshot.basic.ordersn &&
          c.latestSnapshot.basic.ordersn === snapshot.basic.ordersn) ||
        (c.latestSnapshot?.basic.name === snapshot.basic.name &&
          c.latestSnapshot?.basic.serverId === snapshot.basic.serverId),
    );
    if (matched) {
      setExistingCharId(matched.id);
    }
    if (!targetSquadId && activeSquadId) {
      setTargetSquadId(activeSquadId);
    }
    if (squads.length === 0) {
      setTargetMode('candidate');
    }
  };

  const handleDirectImport = async () => {
    const api = getMhxyApi();
    if (!api) {
      notify('warning', '预览模式无法直连抓取', '请在桌面客户端中使用直连解析');
      return;
    }
    const urlToUse = parsedUrl?.isValid ? parsedUrl.rawUrl : rawInput.trim();
    if (!urlToUse) {
      notify('warning', '请先粘贴藏宝阁链接或微信分享文案');
      return;
    }
    setDirectLoading(true);
    setRequiresBrowserHint(false);
    try {
      const res = await api.cbg.importDirect(urlToUse);
      if (res.ok && res.snapshot) {
        applyImportedSnapshot(res.snapshot, res.warnings ?? []);
        notify('success', '直连解析成功', `已读取「${res.snapshot.basic.name}」完整数据`);
      } else {
        if (res.requiresBrowser) {
          setRequiresBrowserHint(true);
        }
        notify('warning', '直连解析未获取到完整数据', res.error ?? '建议使用内置浏览器打开并一键提取');
      }
    } catch (err) {
      notify('error', '直连解析失败', formatError(err));
    } finally {
      setDirectLoading(false);
    }
  };

  const handleOpenBrowser = async () => {
    const api = getMhxyApi();
    if (!api) {
      notify('warning', '预览模式无法打开内置浏览器');
      return;
    }
    const urlToOpen = parsedUrl?.isValid
      ? parsedUrl.rawUrl
      : rawInput.trim() || undefined;
    setBrowserLoading(true);
    try {
      await api.cbg.openBrowser(urlToOpen);
      notify('info', '已打开内置藏宝阁浏览器', '如遇验证请正常完成后点击「一键提取当前角色」');
    } catch (err) {
      notify('error', '打开内置浏览器失败', formatError(err));
    } finally {
      setBrowserLoading(false);
    }
  };

  const handleExtractFromBrowser = async () => {
    const api = getMhxyApi();
    if (!api) return;
    setExtractLoading(true);
    try {
      const res = await api.cbg.extractFromBrowser();
      if (res.ok && res.snapshot) {
        applyImportedSnapshot(res.snapshot, res.warnings ?? []);
        notify('success', '浏览器一键提取成功', `已解析「${res.snapshot.basic.name}」`);
      } else {
        notify('warning', '未能提取当前页面角色', res.error ?? '请确认已在角色详情页并加载完毕');
      }
    } catch (err) {
      notify('error', '提取角色失败', formatError(err));
    } finally {
      setExtractLoading(false);
    }
  };

  const handleCloseBrowser = async () => {
    const api = getMhxyApi();
    if (!api) return;
    try {
      await api.cbg.closeBrowser();
      notify('info', '已关闭内置藏宝阁浏览器');
    } catch (err) {
      notify('error', '关闭浏览器失败', formatError(err));
    }
  };

  const handleImportJsonContent = async (jsonStr: string, sourceHint?: string) => {
    const api = getMhxyApi();
    if (!api) {
      notify('warning', '预览模式无法调用后端 JSON 解析器');
      return;
    }
    if (!jsonStr.trim()) {
      notify('warning', '请粘贴或选择有效的 JSON 文件');
      return;
    }
    setJsonLoading(true);
    try {
      const res = await api.cbg.importJson(jsonStr, sourceHint);
      if (res.ok && res.snapshot) {
        applyImportedSnapshot(res.snapshot, res.warnings ?? []);
        setShowJsonPanel(false);
        notify('success', 'JSON 导入解析成功', `已解码「${res.snapshot.basic.name}」`);
      } else {
        notify('error', 'JSON 解析失败', res.error ?? 'JSON 格式不符合藏宝阁角色数据结构');
      }
    } catch (err) {
      notify('error', 'JSON 导入异常', formatError(err));
    } finally {
      setJsonLoading(false);
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      setRawJsonText(text);
      await handleImportJsonContent(text, file.name);
    } catch (err) {
      notify('error', '读取本地 JSON 文件失败', formatError(err));
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handlePasteClipboard = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        setRawInput(text);
      }
    } catch {
      notify('info', '请使用 Ctrl+V / Cmd+V 直接粘贴到输入框');
    }
  };

  const handleSaveSnapshot = async () => {
    const api = getMhxyApi();
    if (!api || !previewSnapshot) return;

    if (targetMode === 'squad' && !targetSquadId) {
      notify('warning', '请先选择目标队伍或新建队伍');
      return;
    }
    if (targetMode === 'update_existing' && !existingCharId) {
      notify('warning', '请选择要追加新版本快照的已有角色');
      return;
    }

    setSaving(true);
    try {
      const res = await api.character.saveSnapshot({
        snapshot: previewSnapshot,
        squadId:
          targetMode === 'squad'
            ? targetSquadId
            : targetMode === 'update_existing'
              ? undefined
              : null,
        isCandidate:
          targetMode === 'update_existing' ? undefined : targetMode === 'candidate',
        existingCharacterId: targetMode === 'update_existing' ? existingCharId : undefined,
        alias: alias.trim() || undefined,
      });

      await Promise.all([refreshCharacters(), refreshSquads()]);
      setSavedCharacterId(res.character.id);
      notify(
        'success',
        '角色档案已保存到本地 SQLite',
        targetMode === 'update_existing'
          ? `已为角色追加新版本快照，可前往快照对比查看变化`
          : `已保存「${res.character.alias || previewSnapshot.basic.name}」`,
      );
    } catch (err) {
      notify('error', '保存角色失败', formatError(err));
    } finally {
      setSaving(false);
    }
  };

  const equippedCount = previewSnapshot
    ? previewSnapshot.equipments.filter((e) => e.equipped).length
    : 0;
  const stuntsSummary = previewSnapshot
    ? Array.from(
        new Set(
          previewSnapshot.equipments
            .filter((e) => e.equipped)
            .flatMap((e) => e.stunts),
        ),
      )
    : [];

  return (
    <div className="p-5 max-w-6xl mx-auto space-y-5">
      <PreviewModeBanner />

      {/* Page Title */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold tracking-tight flex items-center gap-2">
            <span>藏宝阁角色导入</span>
            <span className="text-xs font-medium px-2 py-0.5 rounded-full bg-blue-500/15 text-blue-600 dark:text-blue-300 border border-blue-500/30">
              零 OCR 结构化解析
            </span>
          </h1>
          <p className="text-xs app-muted mt-1">
            支持粘贴藏宝阁分享链接 / 微信分享文案直连抓取、内置浏览器一键提取（安全合规过验证），以及本地 JSON 样本导入。
          </p>
        </div>

        {/* Live Browser Status Pill */}
        {cbgBrowserState && (
          <div
            className={`px-3 py-1.5 rounded-full border text-xs flex items-center gap-2 ${
              cbgBrowserState.isOpen
                ? cbgBrowserState.canExtract
                  ? 'bg-emerald-500/10 border-emerald-500/40 text-emerald-700 dark:text-emerald-300'
                  : 'bg-blue-500/10 border-blue-500/40 text-blue-700 dark:text-blue-300'
                : 'app-panel app-muted'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                cbgBrowserState.isOpen
                  ? cbgBrowserState.canExtract
                    ? 'bg-emerald-500 animate-pulse'
                    : 'bg-blue-500 animate-pulse'
                  : 'bg-slate-400'
              }`}
            />
            <span className="font-medium">
              内置浏览器：{cbgBrowserState.isOpen ? cbgBrowserState.statusText || '运行中' : '未打开'}
            </span>
            {cbgBrowserState.detectedOrdersn && (
              <span className="font-mono text-[11px] opacity-80">
                ({cbgBrowserState.detectedOrdersn.slice(0, 12)}…)
              </span>
            )}
          </div>
        )}
      </div>

      {/* Main Paste Box & Action Bar */}
      <div className="app-card p-5 space-y-4">
        <div className="flex items-center justify-between">
          <label className="text-sm font-semibold flex items-center gap-1.5">
            <Link2 className="h-4 w-4 text-blue-500" />
            粘贴藏宝阁链接或微信/QQ分享文案
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePasteClipboard}
              className="app-btn-secondary py-1 px-2.5 text-xs"
            >
              <ClipboardPaste className="h-3.5 w-3.5" />
              从剪贴板粘贴
            </button>
            {rawInput && (
              <button
                type="button"
                onClick={() => {
                  setRawInput('');
                  setParsedUrl(null);
                  setRequiresBrowserHint(false);
                }}
                className="app-btn-secondary py-1 px-2 text-xs"
              >
                清空
              </button>
            )}
          </div>
        </div>

        <textarea
          rows={3}
          value={rawInput}
          onChange={(e) => setRawInput(e.target.value)}
          placeholder="直接粘贴任意文本，例如：&#10;【梦幻西游手游藏宝阁】我在藏宝阁发现了一个超棒的69方寸山角色，售价 ¥3200 https://my.cbg.163.com/cgi/mweb/equip/..."
          className="app-input w-full font-mono text-xs leading-relaxed resize-y"
        />

        {/* Live URL Parse Preview Strip */}
        {(parsingUrl || parsedUrl) && (
          <div
            className={`rounded-lg border px-3.5 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2 ${
              parsedUrl?.isValid
                ? 'border-emerald-500/35 bg-emerald-500/5'
                : 'border-amber-500/35 bg-amber-500/5'
            }`}
          >
            {parsingUrl ? (
              <div className="flex items-center gap-2 app-muted">
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                正在解析藏宝阁链接参数...
              </div>
            ) : parsedUrl?.isValid ? (
              <>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span className="inline-flex items-center gap-1 font-semibold text-emerald-600 dark:text-emerald-400">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    链接识别成功
                  </span>
                  <span>
                    <span className="app-muted">Server ID: </span>
                    <code className="font-mono font-semibold">{parsedUrl.serverId}</code>
                  </span>
                  <span>
                    <span className="app-muted">OrderSN: </span>
                    <code className="font-mono font-semibold">{parsedUrl.ordersn}</code>
                  </span>
                  {parsedUrl.sharePriceFen !== undefined && parsedUrl.sharePriceFen > 0 && (
                    <span className="font-semibold text-amber-600 dark:text-amber-400">
                      分享价 {formatRmb(parsedUrl.sharePriceFen / 100)}
                    </span>
                  )}
                </div>
                {isElectron && (
                  <button
                    type="button"
                    onClick={() => void getMhxyApi()?.app.openExternal(parsedUrl.normalizedUrl)}
                    className="inline-flex items-center gap-1 text-blue-500 hover:text-blue-400 font-medium"
                  >
                    系统浏览器查看
                    <ExternalLink className="h-3 w-3" />
                  </button>
                )}
              </>
            ) : (
              <div className="flex items-center gap-2 text-amber-700 dark:text-amber-300">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{parsedUrl?.error ?? '未识别到有效的梦幻手游藏宝阁角色链接 (my.cbg.163.com)'}</span>
              </div>
            )}
          </div>
        )}

        {/* Three Seamless Import Action Cards */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
          {/* Action 1: Direct Fetch */}
          <div className="app-panel p-3.5 flex flex-col justify-between gap-3">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-blue-600 dark:text-blue-400">
                <Zap className="h-3.5 w-3.5" />
                方式一 · Tier-1 免登录直连
              </div>
              <p className="text-[11px] app-muted mt-1 leading-relaxed">
                直接请求藏宝阁公开角色详情接口，1 秒内极速解码装备、双槽宝石、星印、轮回令与召唤灵。
              </p>
            </div>
            <button
              type="button"
              disabled={directLoading || !rawInput.trim()}
              onClick={() => void handleDirectImport()}
              className="app-btn-primary w-full"
            >
              {directLoading ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  直连解析中...
                </>
              ) : (
                <>
                  <Zap className="h-4 w-4" />
                  直连解析导入
                </>
              )}
            </button>
          </div>

          {/* Action 2: Embedded Browser & One-Click Extract */}
          <div className="app-panel p-3.5 flex flex-col justify-between gap-3">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                <Globe className="h-3.5 w-3.5" />
                方式二 · 内置浏览器安全提取
              </div>
              <p className="text-[11px] app-muted mt-1 leading-relaxed">
                直连受限或需登录/人机验证时，在内置隔离窗口正常浏览角色页后，点击一键无损提取。
              </p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                disabled={browserLoading}
                onClick={() => void handleOpenBrowser()}
                className="app-btn-secondary flex-1 text-xs py-2"
              >
                {browserLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Globe className="h-3.5 w-3.5" />}
                {cbgBrowserState?.isOpen ? '跳转页面' : '打开浏览器'}
              </button>
              <button
                type="button"
                disabled={extractLoading || !cbgBrowserState?.isOpen}
                onClick={() => void handleExtractFromBrowser()}
                className="app-btn-gold flex-1 text-xs py-2"
              >
                {extractLoading ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                一键提取当前角色
              </button>
              {cbgBrowserState?.isOpen && (
                <button
                  type="button"
                  onClick={() => void handleCloseBrowser()}
                  className="app-btn-danger px-2.5 py-2 text-xs"
                  title="关闭内置浏览器"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>

          {/* Action 3: Local JSON / Raw JSON Paste */}
          <div className="app-panel p-3.5 flex flex-col justify-between gap-3">
            <div>
              <div className="flex items-center gap-1.5 text-xs font-semibold text-purple-600 dark:text-purple-400">
                <FileJson className="h-3.5 w-3.5" />
                方式三 · 导入本地 / 原始 JSON
              </div>
              <p className="text-[11px] app-muted mt-1 leading-relaxed">
                支持导入 <code>fixtures/*.json</code> 样本文件或从浏览器 DevTools 复制的藏宝阁原始 JSON 响应。
              </p>
            </div>
            <div className="flex gap-1.5">
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={(e) => void handleFileChange(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={jsonLoading}
                onClick={() => fileInputRef.current?.click()}
                className="app-btn-secondary flex-1 text-xs py-2"
              >
                <Upload className="h-3.5 w-3.5" />
                选择 .json 文件
              </button>
              <button
                type="button"
                onClick={() => setShowJsonPanel((v) => !v)}
                className="app-btn-secondary text-xs py-2 px-3"
              >
                粘贴 JSON
              </button>
            </div>
          </div>
        </div>

        {/* Fallback Hint if Direct Fetch Needed Browser */}
        {requiresBrowserHint && (
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex items-center gap-2 text-amber-700 dark:text-amber-300">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>该链接触发了藏宝阁登录态或风控校验，建议使用内置浏览器正常打开页面后点击「一键提取当前角色」。</span>
            </div>
            <button
              type="button"
              onClick={() => void handleOpenBrowser()}
              className="app-btn-gold py-1.5 text-xs"
            >
              立即用内置浏览器打开
            </button>
          </div>
        )}

        {/* Collapsible Raw JSON Paste Drawer */}
        {showJsonPanel && (
          <div className="app-panel p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold">粘贴藏宝阁原始 JSON 载荷</span>
              <button
                type="button"
                onClick={() => setShowJsonPanel(false)}
                className="app-muted hover:text-current"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <textarea
              rows={6}
              value={rawJsonText}
              onChange={(e) => setRawJsonText(e.target.value)}
              placeholder='{"equip": { ... }} 或已解析的 CharacterSnapshot JSON'
              className="app-input w-full font-mono text-xs"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setRawJsonText('')}
                className="app-btn-secondary text-xs"
              >
                清空
              </button>
              <button
                type="button"
                disabled={jsonLoading || !rawJsonText.trim()}
                onClick={() => void handleImportJsonContent(rawJsonText, 'manual_paste.json')}
                className="app-btn-primary text-xs"
              >
                {jsonLoading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileJson className="h-3.5 w-3.5" />}
                解析 JSON 预览
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Rich Decoded Character Preview Card */}
      {previewSnapshot && (
        <div className="app-card overflow-hidden border-blue-500/40 shadow-lg">
          {/* Header Banner */}
          <div
            className="px-5 py-4 border-b bg-gradient-to-r from-blue-500/10 via-transparent to-amber-500/10 flex flex-wrap items-center justify-between gap-4"
            style={{ borderColor: 'var(--app-border)' }}
          >
            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold">{previewSnapshot.basic.name}</h2>
                <span
                  className={`px-2 py-0.5 rounded-full text-xs font-semibold border ${ROLE_BADGE_CLASS[previewSnapshot.basic.role]}`}
                >
                  {previewSnapshot.basic.sect} · {ROLE_LABELS[previewSnapshot.basic.role]}
                </span>
                <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-slate-500/15">
                  {previewSnapshot.basic.level}级 · {getBracketLabel(previewSnapshot.basic.bracket)}
                </span>
                <span className="text-xs app-muted">
                  {previewSnapshot.basic.serverName || `区服 ${previewSnapshot.basic.serverId}`}
                </span>
              </div>

              {previewSnapshot.basic.highlightTags && previewSnapshot.basic.highlightTags.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {previewSnapshot.basic.highlightTags.map((tag, idx) => (
                    <span
                      key={`${tag}-${idx}`}
                      className="px-2 py-0.5 rounded text-[11px] font-medium bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/25"
                    >
                      {tag}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="flex items-center gap-5 text-right">
              <div>
                <div className="text-[11px] app-muted">人物评分</div>
                <div className="text-lg font-bold tabular-nums">
                  {previewSnapshot.basic.score.toLocaleString('zh-CN')}
                </div>
              </div>
              <div>
                <div className="text-[11px] app-muted">藏宝阁售价</div>
                <div className="text-xl font-bold text-amber-600 dark:text-amber-400 tabular-nums">
                  {previewSnapshot.basic.priceRmb > 0
                    ? formatRmb(previewSnapshot.basic.priceRmb)
                    : '未标价'}
                </div>
              </div>
            </div>
          </div>

          <div className="p-5 space-y-5">
            {/* Warnings if any */}
            {importWarnings.length > 0 && (
              <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-700 dark:text-amber-300 space-y-1">
                <div className="font-semibold flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  数据完整度提示 ({importWarnings.length})
                </div>
                <ul className="list-disc pl-5 space-y-0.5">
                  {importWarnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            )}

            {/* Quick Numeric Overview Grid */}
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2.5">
              <div className="app-panel p-3">
                <div className="text-[11px] app-muted flex items-center gap-1">
                  <Coins className="h-3 w-3 text-amber-500" />
                  金币 / 银币
                </div>
                <div className="text-sm font-bold text-amber-600 dark:text-amber-400 mt-1 tabular-nums">
                  {formatCompactWan(previewSnapshot.currency.gold)} 金
                </div>
                <div className="text-xs app-secondary tabular-nums">
                  {formatCompactWan(previewSnapshot.currency.silver)} 银
                </div>
              </div>

              <div className="app-panel p-3">
                <div className="text-[11px] app-muted">核心面板</div>
                <div className="text-sm font-bold mt-1 tabular-nums">
                  气血 {previewSnapshot.panel.hp.toLocaleString('zh-CN')}
                </div>
                <div className="text-xs text-cyan-600 dark:text-cyan-400 font-semibold tabular-nums">
                  速度 {previewSnapshot.panel.speed}
                </div>
              </div>

              <div className="app-panel p-3">
                <div className="text-[11px] app-muted">攻防属性</div>
                <div className="text-xs font-semibold mt-1 tabular-nums">
                  物伤 {previewSnapshot.panel.physAtk} / 法伤 {previewSnapshot.panel.magicAtk}
                </div>
                <div className="text-xs app-secondary tabular-nums">
                  物防 {previewSnapshot.panel.physDef} / 法防 {previewSnapshot.panel.magicDef}
                </div>
              </div>

              <div className="app-panel p-3">
                <div className="text-[11px] app-muted">装备与特技</div>
                <div className="text-sm font-bold mt-1 tabular-nums">
                  穿戴 {equippedCount} 件 / 共 {previewSnapshot.equipments.length} 件
                </div>
                <div className="text-[11px] app-secondary truncate" title={stuntsSummary.join('、')}>
                  {stuntsSummary.length > 0 ? stuntsSummary.join('、') : '暂无特技'}
                </div>
              </div>

              <div className="app-panel p-3">
                <div className="text-[11px] app-muted">召唤灵 & 法宝</div>
                <div className="text-sm font-bold mt-1 tabular-nums">
                  {previewSnapshot.pets.length} 只宠物 · {previewSnapshot.fabao.length} 法宝
                </div>
                <div className="text-[11px] app-secondary">
                  器灵：{previewSnapshot.qiling.activeSetName
                    ? `${previewSnapshot.qiling.activeSetName} (${previewSnapshot.qiling.activePieceCount}件)`
                    : '未成套装'}
                </div>
              </div>

              <div className="app-panel p-3">
                <div className="text-[11px] app-muted">轮回令 & 星印</div>
                <div className="text-sm font-bold mt-1 tabular-nums">
                  轮回 {previewSnapshot.lunhui.filter((l) => l.equipped !== false).length} 枚 · 星印{' '}
                  {previewSnapshot.starChart.xingyins.filter((x) => x.equipped !== false).length} 枚
                </div>
                <div className="text-[11px] app-secondary truncate">
                  星盘：{previewSnapshot.starChart.activeSkillName || '未激活'}
                </div>
              </div>
            </div>

            {/* Save Target Selector */}
            <div className="app-panel p-4 space-y-3.5">
              <div className="text-xs font-semibold uppercase tracking-wider app-muted">
                选择保存归属位置
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                <button
                  type="button"
                  onClick={() => setTargetMode('squad')}
                  className={`p-3 rounded-lg border text-left transition-colors ${
                    targetMode === 'squad'
                      ? 'border-blue-500 bg-blue-500/10'
                      : 'border-transparent bg-slate-500/5 hover:border-blue-500/40'
                  }`}
                >
                  <div className="text-xs font-semibold">加入五开队伍</div>
                  <div className="text-[11px] app-muted mt-0.5">作为队伍正式成员参与协同与配速诊断</div>
                </button>

                <button
                  type="button"
                  onClick={() => setTargetMode('candidate')}
                  className={`p-3 rounded-lg border text-left transition-colors ${
                    targetMode === 'candidate'
                      ? 'border-amber-500 bg-amber-500/10'
                      : 'border-transparent bg-slate-500/5 hover:border-amber-500/40'
                  }`}
                >
                  <div className="text-xs font-semibold">标记为藏宝阁候选号</div>
                  <div className="text-[11px] app-muted mt-0.5">用于后续「候选号 PK 对比」评估性价比</div>
                </button>

                <button
                  type="button"
                  onClick={() => setTargetMode('update_existing')}
                  disabled={characters.length === 0}
                  className={`p-3 rounded-lg border text-left transition-colors disabled:opacity-45 ${
                    targetMode === 'update_existing'
                      ? 'border-emerald-500 bg-emerald-500/10'
                      : 'border-transparent bg-slate-500/5 hover:border-emerald-500/40'
                  }`}
                >
                  <div className="text-xs font-semibold">更新已有角色 (新增快照)</div>
                  <div className="text-[11px] app-muted mt-0.5">保留历史记录，支持前后快照成长对比</div>
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                {targetMode === 'squad' && (
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-xs font-medium app-secondary">目标队伍</label>
                      <button
                        type="button"
                        onClick={() => openCreateSquadModal(null)}
                        className="text-[11px] text-blue-500 hover:text-blue-400"
                      >
                        + 新建队伍
                      </button>
                    </div>
                    <select
                      value={targetSquadId}
                      onChange={(e) => setTargetSquadId(e.target.value)}
                      className="app-input w-full text-xs"
                    >
                      <option value="">-- 请选择队伍 --</option>
                      {squads.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name} ({getBracketLabel(s.bracket)})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                {targetMode === 'update_existing' && (
                  <div>
                    <label className="block text-xs font-medium app-secondary mb-1">
                      选择要追加快照的角色
                    </label>
                    <select
                      value={existingCharId}
                      onChange={(e) => setExistingCharId(e.target.value)}
                      className="app-input w-full text-xs"
                    >
                      <option value="">-- 请选择已有角色 --</option>
                      {characters.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.alias || c.latestSnapshot?.basic.name || c.id} (
                          {c.latestSnapshot?.basic.sect ?? '未知门派'})
                        </option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <label className="block text-xs font-medium app-secondary mb-1">
                    自定义备注名 / 别称 (可选)
                  </label>
                  <input
                    type="text"
                    value={alias}
                    onChange={(e) => setAlias(e.target.value)}
                    placeholder="例如：队长方寸 / 备选化生A号"
                    className="app-input w-full text-xs"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t" style={{ borderColor: 'var(--app-border)' }}>
                {savedCharacterId ? (
                  <div className="flex flex-wrap items-center gap-2 text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                    <CheckCircle2 className="h-4 w-4" />
                    <span>已保存到本地档案！</span>
                    <button
                      type="button"
                      onClick={() => navigateToCharacter(savedCharacterId)}
                      className="app-btn-secondary py-1 px-2.5 text-xs"
                    >
                      查看角色深度档案
                      <ArrowRight className="h-3 w-3" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setActivePage('squad')}
                      className="app-btn-secondary py-1 px-2.5 text-xs"
                    >
                      前往五开总览
                    </button>
                  </div>
                ) : (
                  <span className="text-xs app-muted">
                    保存后将自动建立 CJK 搜索索引并支持确定性数值诊断。
                  </span>
                )}

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setPreviewSnapshot(null);
                      setImportWarnings([]);
                      setSavedCharacterId(null);
                    }}
                    className="app-btn-secondary text-xs"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    清除预览
                  </button>
                  <button
                    type="button"
                    disabled={saving || !isElectron}
                    onClick={() => void handleSaveSnapshot()}
                    className="app-btn-primary"
                  >
                    {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                    保存到本地档案
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
