import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Coins,
  Eye,
  FileText,
  FolderOpen,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
} from 'lucide-react';
import type {
  KnowledgeDocSummary,
  LevelBracket,
  ReferenceGoldPriceItem,
  SearchHit,
  ServerPrices,
} from '@shared/types';
import { useApp } from '@/store/AppContext';
import { formatError, getMhxyApi } from '@/store/api';
import { formatDateTime } from '@/store/format';
import { MarkdownView } from '@/components/MarkdownView';
import { PreviewModeBanner } from '@/components/EmptyStateBanner';

type WorkspaceSubTab = 'prices' | 'knowledge';
type EditorViewMode = 'split' | 'edit' | 'preview';

export function WorkspacePage() {
  const { isElectron, workspaceStatus, refreshWorkspace, notify } = useApp();

  const [subTab, setSubTab] = useState<WorkspaceSubTab>('prices');
  const [reloading, setReloading] = useState(false);
  const [pickingDir, setPickingDir] = useState(false);

  // Prices state
  const [priceProfiles, setPriceProfiles] = useState<
    Array<{ profileId: string; serverName: string; file: string }>
  >([]);
  const [selectedProfileId, setSelectedProfileId] = useState<string>('');
  const [prices, setPrices] = useState<ServerPrices | null>(null);
  const [pricesDirty, setPricesDirty] = useState(false);
  const [savingPrices, setSavingPrices] = useState(false);
  const [priceSearch, setPriceSearch] = useState('');
  const [newGemName, setNewGemName] = useState('');
  const [newGemPrice, setNewGemPrice] = useState('50000');
  const [newGoldKey, setNewGoldKey] = useState('');
  const [newGoldLabel, setNewGoldLabel] = useState('');
  const [newGoldCategory, setNewGoldCategory] = useState('兽决');
  const [newGoldValue, setNewGoldValue] = useState('100000');

  // Knowledge state
  const [knowledgeDocs, setKnowledgeDocs] = useState<KnowledgeDocSummary[]>([]);
  const [selectedDocPath, setSelectedDocPath] = useState<string>('');
  const [docContent, setDocContent] = useState<string>('');
  const [docDirty, setDocDirty] = useState(false);
  const [loadingDoc, setLoadingDoc] = useState(false);
  const [savingDoc, setSavingDoc] = useState(false);
  const [editorMode, setEditorMode] = useState<EditorViewMode>('split');
  const [newDocName, setNewDocName] = useState('');
  const [creatingDoc, setCreatingDoc] = useState(false);

  // CJK Search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchScope, setSearchScope] = useState<'all' | 'knowledge' | 'memory' | 'chat' | 'calculation'>('all');
  const [searching, setSearching] = useState(false);
  const [searchHits, setSearchHits] = useState<SearchHit[] | null>(null);

  const loadPriceProfilesAndCurrent = useCallback(async () => {
    const api = getMhxyApi();
    if (!api) return;
    try {
      const profiles = await api.workspace.listPrices();
      setPriceProfiles(profiles);
      const targetId = selectedProfileId || profiles[0]?.profileId || undefined;
      if (targetId && !selectedProfileId) {
        setSelectedProfileId(targetId);
      }
      const loaded = await api.workspace.getPrices(targetId);
      setPrices(loaded);
      setPricesDirty(false);
    } catch (err) {
      notify('error', '加载区服物价表失败', formatError(err));
    }
  }, [notify, selectedProfileId]);

  const loadKnowledgeList = useCallback(async () => {
    const api = getMhxyApi();
    if (!api) return;
    try {
      const list = await api.workspace.listKnowledge();
      setKnowledgeDocs(list);
      if (list.length > 0 && !selectedDocPath) {
        setSelectedDocPath(list[0].relativePath);
      }
    } catch (err) {
      notify('error', '加载知识库列表失败', formatError(err));
    }
  }, [notify, selectedDocPath]);

  useEffect(() => {
    void loadPriceProfilesAndCurrent();
    void loadKnowledgeList();
  }, [loadPriceProfilesAndCurrent, loadKnowledgeList, workspaceStatus?.lastReloadedAt]);

  // Read selected knowledge document
  useEffect(() => {
    const api = getMhxyApi();
    if (!api || !selectedDocPath) return;
    setLoadingDoc(true);
    api.workspace
      .readKnowledge(selectedDocPath)
      .then((doc) => {
        setDocContent(doc.content);
        setDocDirty(false);
      })
      .catch((err) => notify('error', '读取知识库文档失败', formatError(err)))
      .finally(() => setLoadingDoc(false));
  }, [selectedDocPath, notify]);

  const handlePickDirectory = async () => {
    const api = getMhxyApi();
    if (!api) return;
    setPickingDir(true);
    try {
      const res = await api.workspace.pickDirectory();
      if (!res.canceled) {
        await refreshWorkspace();
        await loadPriceProfilesAndCurrent();
        await loadKnowledgeList();
        notify('success', '已切换同步工作区目录', res.path);
      }
    } catch (err) {
      notify('error', '切换同步目录失败', formatError(err));
    } finally {
      setPickingDir(false);
    }
  };

  const handleReloadWorkspace = async () => {
    const api = getMhxyApi();
    if (!api) return;
    setReloading(true);
    try {
      await api.workspace.reload();
      await refreshWorkspace();
      await loadPriceProfilesAndCurrent();
      await loadKnowledgeList();
      notify('success', '同步工作区已热重载并重建 CJK 检索索引');
    } catch (err) {
      notify('error', '热重载工作区失败', formatError(err));
    } finally {
      setReloading(false);
    }
  };

  const handleSelectPriceProfile = async (profileId: string) => {
    setSelectedProfileId(profileId);
    const api = getMhxyApi();
    if (!api) return;
    try {
      const loaded = await api.workspace.getPrices(profileId);
      setPrices(loaded);
      setPricesDirty(false);
    } catch (err) {
      notify('error', '切换物价档案失败', formatError(err));
    }
  };

  const handleSavePrices = async () => {
    const api = getMhxyApi();
    if (!api || !prices) return;
    setSavingPrices(true);
    try {
      const saved = await api.workspace.savePrices({
        ...prices,
        updatedAt: new Date().toISOString(),
      });
      setPrices(saved);
      setPricesDirty(false);
      notify('success', '区服物价已写入同步目录 JSON', `${saved.serverName} (${saved.profileId})`);
    } catch (err) {
      notify('error', '保存物价表失败', formatError(err));
    } finally {
      setSavingPrices(false);
    }
  };

  const handleAddGem = () => {
    if (!prices || !newGemName.trim()) return;
    const val = Math.max(0, Number(newGemPrice) || 0);
    setPrices({
      ...prices,
      gemLevel1Silver: {
        ...prices.gemLevel1Silver,
        [newGemName.trim()]: val,
      },
    });
    setNewGemName('');
    setPricesDirty(true);
  };

  const handleAddGoldRef = () => {
    if (!prices || !newGoldLabel.trim()) return;
    const key =
      newGoldKey.trim() ||
      `custom_${Date.now().toString(36)}`;
    const nextItem: ReferenceGoldPriceItem = {
      label: newGoldLabel.trim(),
      category: newGoldCategory.trim() || '其他',
      gold: Math.max(0, Number(newGoldValue) || 0),
    };
    setPrices({
      ...prices,
      referenceGoldPrices: {
        ...prices.referenceGoldPrices,
        [key]: nextItem,
      },
    });
    setNewGoldKey('');
    setNewGoldLabel('');
    setPricesDirty(true);
  };

  const filteredGoldRefs = useMemo(() => {
    if (!prices) return [];
    const q = priceSearch.trim().toLowerCase();
    return Object.entries(prices.referenceGoldPrices).filter(([k, item]) => {
      if (!q) return true;
      return (
        k.toLowerCase().includes(q) ||
        item.label.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q) ||
        (item.notes ?? '').toLowerCase().includes(q)
      );
    });
  }, [prices, priceSearch]);

  const handleSaveKnowledgeDoc = async () => {
    const api = getMhxyApi();
    if (!api || !selectedDocPath) return;
    setSavingDoc(true);
    try {
      await api.workspace.saveKnowledge(selectedDocPath, docContent);
      setDocDirty(false);
      await loadKnowledgeList();
      notify('success', '知识库文档已保存并同步索引', selectedDocPath);
    } catch (err) {
      notify('error', '保存知识库文档失败', formatError(err));
    } finally {
      setSavingDoc(false);
    }
  };

  const handleCreateNewDoc = async () => {
    const api = getMhxyApi();
    if (!api || !newDocName.trim()) return;
    const cleanName = newDocName.trim().endsWith('.md')
      ? newDocName.trim()
      : `${newDocName.trim()}.md`;
    const relativePath = cleanName.includes('/') ? cleanName : cleanName;
    try {
      const initialContent = `# ${cleanName.replace(/\.md$/i, '')}\n\n在此编写梦幻西游手游攻略笔记、配速经验或区服物价备忘（支持 Git / Antigravity 双向同步）。\n`;
      const saved = await api.workspace.saveKnowledge(relativePath, initialContent);
      await loadKnowledgeList();
      setSelectedDocPath(saved.relativePath);
      setDocContent(saved.content);
      setDocDirty(false);
      setNewDocName('');
      setCreatingDoc(false);
      notify('success', '已新建知识库文档', saved.relativePath);
    } catch (err) {
      notify('error', '新建知识库文档失败', formatError(err));
    }
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    const api = getMhxyApi();
    if (!api || !searchQuery.trim()) return;
    setSearching(true);
    try {
      const hits = await api.workspace.search({
        query: searchQuery.trim(),
        topK: 10,
        sourceTypes: searchScope === 'all' ? undefined : [searchScope],
      });
      setSearchHits(hits);
    } catch (err) {
      notify('error', 'CJK 全文检索失败', formatError(err));
    } finally {
      setSearching(false);
    }
  };

  return (
    <div className="p-5 max-w-7xl mx-auto space-y-5">
      <PreviewModeBanner />

      {/* Sync-Workspace Header Card */}
      <div className="app-card p-5 space-y-3.5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg font-bold">同步工作区 · 区服物价与知识库</h1>
              <span
                className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                  workspaceStatus?.watching
                    ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35'
                    : 'app-panel app-muted'
                }`}
              >
                {workspaceStatus?.watching ? '● Chokidar 实时监听中' : '未监听'}
              </span>
            </div>
            <div className="text-xs app-muted font-mono truncate" title={workspaceStatus?.workspaceDir}>
              目录：{workspaceStatus?.workspaceDir ?? '（等待桌面端连接）'}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={pickingDir || !isElectron}
              onClick={() => void handlePickDirectory()}
              className="app-btn-secondary text-xs"
            >
              <FolderOpen className="h-3.5 w-3.5" />
              切换同步目录 (Git/网盘)
            </button>
            <button
              type="button"
              disabled={reloading || !isElectron}
              onClick={() => void handleReloadWorkspace()}
              className="app-btn-primary text-xs"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${reloading ? 'animate-spin' : ''}`} />
              立即热重载
            </button>
          </div>
        </div>

        {/* Watched Files Summary Strip */}
        {workspaceStatus && (
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="app-panel px-2.5 py-1">
              规则 JSON：<strong>{workspaceStatus.ruleFiles.length}</strong>
            </span>
            <span className="app-panel px-2.5 py-1">
              物价表：<strong>{workspaceStatus.priceFiles.length}</strong>
            </span>
            <span className="app-panel px-2.5 py-1">
              知识库 MD：<strong>{workspaceStatus.knowledgeFiles.length}</strong>
            </span>
            <span className="app-panel px-2.5 py-1">
              同步记忆 MD：<strong>{workspaceStatus.memoryFiles.length}</strong>
            </span>
            {workspaceStatus.lastReloadedAt && (
              <span className="app-muted ml-auto">
                最近重载：{formatDateTime(workspaceStatus.lastReloadedAt)}
              </span>
            )}
          </div>
        )}

        {/* Parse Errors Banner */}
        {workspaceStatus && workspaceStatus.parseErrors.length > 0 && (
          <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-300 space-y-1">
            <div className="font-semibold flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4" />
              检测到 {workspaceStatus.parseErrors.length} 个文件解析错误（已安全隔离，不影响其他模块）
            </div>
            {workspaceStatus.parseErrors.map((pe, i) => (
              <div key={i} className="font-mono text-[11px]">
                • {pe.file}: {pe.error}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Sub-tab Switcher */}
      <div className="inline-flex rounded-xl p-1 app-card">
        <button
          type="button"
          onClick={() => setSubTab('prices')}
          className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold transition-colors ${
            subTab === 'prices' ? 'bg-blue-600 text-white' : 'app-secondary hover:text-current'
          }`}
        >
          <Coins className="h-3.5 w-3.5" />
          区服物价表编辑器
        </button>
        <button
          type="button"
          onClick={() => setSubTab('knowledge')}
          className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold transition-colors ${
            subTab === 'knowledge' ? 'bg-blue-600 text-white' : 'app-secondary hover:text-current'
          }`}
        >
          <BookOpen className="h-3.5 w-3.5" />
          知识库浏览与编辑 (Antigravity 同步)
        </button>
      </div>

      {/* Sub-tab 1: Server Price Book Editor */}
      {subTab === 'prices' && (
        <div className="space-y-4">
          {!prices ? (
            <div className="app-card p-8 text-center text-xs app-muted">
              {isElectron ? '正在加载区服物价配置...' : '桌面客户端连接后可实时编辑 sync-workspace/prices/*.json'}
            </div>
          ) : (
            <>
              {/* Profile Header & Base Parameters */}
              <div className="app-card p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="text-sm font-bold">当前物价档案：</span>
                    <select
                      value={selectedProfileId || prices.profileId}
                      onChange={(e) => void handleSelectPriceProfile(e.target.value)}
                      className="app-input py-1.5 text-xs font-medium"
                    >
                      {priceProfiles.length > 0 ? (
                        priceProfiles.map((p) => (
                          <option key={p.profileId} value={p.profileId}>
                            {p.serverName} ({p.file})
                          </option>
                        ))
                      ) : (
                        <option value={prices.profileId}>{prices.serverName}</option>
                      )}
                    </select>
                    {pricesDirty && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-300">
                        有未保存修改
                      </span>
                    )}
                  </div>

                  <button
                    type="button"
                    disabled={savingPrices || !isElectron}
                    onClick={() => void handleSavePrices()}
                    className="app-btn-primary text-xs"
                  >
                    {savingPrices ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                    保存物价到同步目录
                  </button>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
                  <div>
                    <label className="block app-muted mb-1">区服名称</label>
                    <input
                      type="text"
                      value={prices.serverName}
                      onChange={(e) => {
                        setPrices({ ...prices, serverName: e.target.value });
                        setPricesDirty(true);
                      }}
                      className="app-input w-full text-xs"
                    />
                  </div>
                  <div>
                    <label className="block app-muted mb-1">金银汇率 (银币/1金币)</label>
                    <input
                      type="number"
                      min={1}
                      value={prices.silverPerGold}
                      onChange={(e) => {
                        setPrices({ ...prices, silverPerGold: Number(e.target.value) || 100 });
                        setPricesDirty(true);
                      }}
                      className="app-input w-full text-xs"
                    />
                  </div>
                  <div>
                    <label className="block app-muted mb-1">修炼单点经验银币</label>
                    <input
                      type="number"
                      min={0}
                      value={prices.cultivationSilverPerExp}
                      onChange={(e) => {
                        setPrices({
                          ...prices,
                          cultivationSilverPerExp: Number(e.target.value) || 2000,
                        });
                        setPricesDirty(true);
                      }}
                      className="app-input w-full text-xs"
                    />
                  </div>
                  <div>
                    <label className="block app-muted mb-1">法宝精华银币参考</label>
                    <input
                      type="number"
                      min={0}
                      value={prices.fabaoEssenceSilver ?? 0}
                      onChange={(e) => {
                        setPrices({
                          ...prices,
                          fabaoEssenceSilver: Number(e.target.value) || 0,
                        });
                        setPricesDirty(true);
                      }}
                      className="app-input w-full text-xs"
                    />
                  </div>
                  <div>
                    <label className="block app-muted mb-1">法宝精华金币参考</label>
                    <input
                      type="number"
                      min={0}
                      value={prices.fabaoEssenceGold ?? 0}
                      onChange={(e) => {
                        setPrices({
                          ...prices,
                          fabaoEssenceGold: Number(e.target.value) || 0,
                        });
                        setPricesDirty(true);
                      }}
                      className="app-input w-full text-xs"
                    />
                  </div>
                </div>
              </div>

              {/* Level-1 Gem Silver Prices */}
              <div className="app-card p-5 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold">商会 1 级宝石银币基准价</h3>
                    <p className="text-xs app-muted">
                      直接影响确定性引擎的双槽宝石 2^(n-1) 合成成本与每点属性 ROI 计算
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={newGemName}
                      onChange={(e) => setNewGemName(e.target.value)}
                      placeholder="新宝石名称"
                      className="app-input py-1 text-xs w-28"
                    />
                    <input
                      type="number"
                      value={newGemPrice}
                      onChange={(e) => setNewGemPrice(e.target.value)}
                      placeholder="银币价"
                      className="app-input py-1 text-xs w-24"
                    />
                    <button
                      type="button"
                      onClick={handleAddGem}
                      className="app-btn-secondary py-1 px-2.5 text-xs"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      添加
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2.5">
                  {Object.entries(prices.gemLevel1Silver).map(([gemName, silverVal]) => (
                    <div key={gemName} className="app-panel p-2.5 space-y-1">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold">{gemName}</span>
                        <span className="text-[10px] app-muted">银币</span>
                      </div>
                      <input
                        type="number"
                        min={0}
                        step={1000}
                        value={silverVal}
                        onChange={(e) => {
                          setPrices({
                            ...prices,
                            gemLevel1Silver: {
                              ...prices.gemLevel1Silver,
                              [gemName]: Math.max(0, Number(e.target.value) || 0),
                            },
                          });
                          setPricesDirty(true);
                        }}
                        className="app-input w-full py-1 text-xs font-mono"
                      />
                    </div>
                  ))}
                </div>
              </div>

              {/* Reference Gold Prices Table */}
              <div className="app-card p-5 space-y-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold">
                      常见兽决 / 内丹 / 器灵 / 星印 / 装备金币参考价 ({Object.keys(prices.referenceGoldPrices).length})
                    </h3>
                  </div>
                  <input
                    type="text"
                    value={priceSearch}
                    onChange={(e) => setPriceSearch(e.target.value)}
                    placeholder="筛选条目名称或分类..."
                    className="app-input py-1.5 text-xs w-56"
                  />
                </div>

                {/* Add new gold reference item */}
                <div className="app-panel p-3 grid grid-cols-2 sm:grid-cols-5 gap-2 items-center">
                  <input
                    type="text"
                    value={newGoldLabel}
                    onChange={(e) => setNewGoldLabel(e.target.value)}
                    placeholder="名称（如 高级神佑复生）"
                    className="app-input py-1.5 text-xs sm:col-span-2"
                  />
                  <input
                    type="text"
                    value={newGoldCategory}
                    onChange={(e) => setNewGoldCategory(e.target.value)}
                    placeholder="分类（兽决/内丹/装备）"
                    className="app-input py-1.5 text-xs"
                  />
                  <input
                    type="number"
                    min={0}
                    step={5000}
                    value={newGoldValue}
                    onChange={(e) => setNewGoldValue(e.target.value)}
                    placeholder="参考金币"
                    className="app-input py-1.5 text-xs font-mono"
                  />
                  <button
                    type="button"
                    onClick={handleAddGoldRef}
                    className="app-btn-secondary py-1.5 text-xs"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    新增参考项
                  </button>
                </div>

                {/* Editable Table */}
                <div className="overflow-x-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="border-b app-muted text-left" style={{ borderColor: 'var(--app-border)' }}>
                        <th className="py-2 px-2">名称</th>
                        <th className="py-2 px-2">分类</th>
                        <th className="py-2 px-2">等级段</th>
                        <th className="py-2 px-2">参考金币价</th>
                        <th className="py-2 px-2">备注</th>
                        <th className="py-2 px-2 w-10"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y" style={{ borderColor: 'var(--app-border)' }}>
                      {filteredGoldRefs.map(([key, item]) => (
                        <tr key={key} className="hover:bg-slate-500/5">
                          <td className="py-1.5 px-2">
                            <input
                              type="text"
                              value={item.label}
                              onChange={(e) => {
                                setPrices({
                                  ...prices,
                                  referenceGoldPrices: {
                                    ...prices.referenceGoldPrices,
                                    [key]: { ...item, label: e.target.value },
                                  },
                                });
                                setPricesDirty(true);
                              }}
                              className="app-input py-1 text-xs w-full min-w-[140px]"
                            />
                          </td>
                          <td className="py-1.5 px-2">
                            <input
                              type="text"
                              value={item.category}
                              onChange={(e) => {
                                setPrices({
                                  ...prices,
                                  referenceGoldPrices: {
                                    ...prices.referenceGoldPrices,
                                    [key]: { ...item, category: e.target.value },
                                  },
                                });
                                setPricesDirty(true);
                              }}
                              className="app-input py-1 text-xs w-24"
                            />
                          </td>
                          <td className="py-1.5 px-2">
                            <select
                              value={item.bracket ?? ''}
                              onChange={(e) => {
                                const v = e.target.value ? (Number(e.target.value) as LevelBracket) : undefined;
                                setPrices({
                                  ...prices,
                                  referenceGoldPrices: {
                                    ...prices.referenceGoldPrices,
                                    [key]: { ...item, bracket: v },
                                  },
                                });
                                setPricesDirty(true);
                              }}
                              className="app-input py-1 text-xs"
                            >
                              <option value="">通用</option>
                              <option value="69">69</option>
                              <option value="89">89</option>
                              <option value="115">115</option>
                            </select>
                          </td>
                          <td className="py-1.5 px-2">
                            <input
                              type="number"
                              min={0}
                              step={5000}
                              value={item.gold}
                              onChange={(e) => {
                                setPrices({
                                  ...prices,
                                  referenceGoldPrices: {
                                    ...prices.referenceGoldPrices,
                                    [key]: { ...item, gold: Math.max(0, Number(e.target.value) || 0) },
                                  },
                                });
                                setPricesDirty(true);
                              }}
                              className="app-input py-1 text-xs font-mono w-28"
                            />
                          </td>
                          <td className="py-1.5 px-2">
                            <input
                              type="text"
                              value={item.notes ?? ''}
                              onChange={(e) => {
                                setPrices({
                                  ...prices,
                                  referenceGoldPrices: {
                                    ...prices.referenceGoldPrices,
                                    [key]: { ...item, notes: e.target.value },
                                  },
                                });
                                setPricesDirty(true);
                              }}
                              placeholder="可选备注"
                              className="app-input py-1 text-xs w-full min-w-[140px]"
                            />
                          </td>
                          <td className="py-1.5 px-2 text-right">
                            <button
                              type="button"
                              onClick={() => {
                                const next = { ...prices.referenceGoldPrices };
                                delete next[key];
                                setPrices({ ...prices, referenceGoldPrices: next });
                                setPricesDirty(true);
                              }}
                              className="p-1 app-muted hover:text-red-500"
                              title="删除条目"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* Sub-tab 2: Knowledge Base Browser, Editor & CJK Search Test */}
      {subTab === 'knowledge' && (
        <div className="space-y-4">
          {/* CJK Full-Text Search Box */}
          <div className="app-card p-4 space-y-3">
            <form onSubmit={handleSearch} className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="h-4 w-4 app-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="测试中文 CJK Bigram BM25 全文检索（如：罗汉金钟、配速乱敏、不等级宝石、地煞）..."
                  className="app-input w-full pl-9 text-xs"
                />
              </div>
              <select
                value={searchScope}
                onChange={(e) =>
                  setSearchScope(
                    e.target.value as 'all' | 'knowledge' | 'memory' | 'chat' | 'calculation',
                  )
                }
                className="app-input py-1.5 text-xs"
              >
                <option value="all">全部来源</option>
                <option value="knowledge">知识库 MD</option>
                <option value="memory">长期记忆</option>
                <option value="chat">历史对话</option>
                <option value="calculation">计算日志</option>
              </select>
              <button
                type="submit"
                disabled={searching || !searchQuery.trim() || !isElectron}
                className="app-btn-primary text-xs"
              >
                {searching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Search className="h-3.5 w-3.5" />}
                检索知识与历史记录
              </button>
              {searchHits !== null && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchHits(null);
                    setSearchQuery('');
                  }}
                  className="app-btn-secondary text-xs"
                >
                  清除结果
                </button>
              )}
            </form>

            {searchHits !== null && (
              <div className="space-y-2 pt-1">
                <div className="text-xs app-muted">
                  共命中 <strong>{searchHits.length}</strong> 条相关文档片段
                </div>
                {searchHits.length === 0 ? (
                  <div className="app-panel p-3 text-xs app-muted">未找到匹配的中文词条</div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-60 overflow-y-auto">
                    {searchHits.map((hit) => {
                      const matchedDoc =
                        hit.sourceType === 'knowledge'
                          ? knowledgeDocs.find(
                              (d) =>
                                d.relativePath === hit.sourceRef ||
                                hit.sourceRef.endsWith(d.filename),
                            )
                          : undefined;
                      return (
                        <div
                          key={hit.id}
                          onClick={() => {
                            if (matchedDoc) {
                              setSelectedDocPath(matchedDoc.relativePath);
                            }
                          }}
                          className={`app-panel p-2.5 text-xs space-y-1 ${
                            matchedDoc ? 'cursor-pointer hover:border-blue-500/50 transition-colors' : ''
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold truncate">{hit.title}</span>
                            <span className="px-1.5 py-0.5 rounded text-[10px] bg-blue-500/15 text-blue-600 dark:text-blue-300 shrink-0">
                              {hit.sourceType} · {hit.score.toFixed(2)}
                            </span>
                          </div>
                          <p className="text-[11px] app-secondary line-clamp-2">{hit.snippet}</p>
                          <div className="text-[10px] font-mono app-muted truncate flex items-center justify-between gap-2">
                            <span className="truncate">{hit.sourceRef}</span>
                            {matchedDoc && <span className="text-blue-500 font-sans shrink-0">点击打开</span>}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Split Knowledge Editor */}
          <div className="app-card overflow-hidden grid grid-cols-1 lg:grid-cols-12 min-h-[540px]">
            {/* Left File List */}
            <div
              className="lg:col-span-3 border-b lg:border-b-0 lg:border-r flex flex-col"
              style={{ borderColor: 'var(--app-border)' }}
            >
              <div
                className="p-3 border-b flex items-center justify-between"
                style={{ borderColor: 'var(--app-border)' }}
              >
                <span className="text-xs font-bold">knowledge/*.md ({knowledgeDocs.length})</span>
                <button
                  type="button"
                  disabled={!isElectron}
                  onClick={() => setCreatingDoc((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs text-blue-500 hover:text-blue-400 font-medium"
                >
                  <Plus className="h-3.5 w-3.5" />
                  新建
                </button>
              </div>

              {creatingDoc && (
                <div className="p-2.5 border-b space-y-2 bg-blue-500/5" style={{ borderColor: 'var(--app-border)' }}>
                  <input
                    type="text"
                    value={newDocName}
                    onChange={(e) => setNewDocName(e.target.value)}
                    placeholder="文件名，如 69-pve-tips.md"
                    className="app-input w-full py-1 text-xs"
                  />
                  <div className="flex justify-end gap-1.5">
                    <button
                      type="button"
                      onClick={() => setCreatingDoc(false)}
                      className="app-btn-secondary py-1 px-2 text-xs"
                    >
                      取消
                    </button>
                    <button
                      type="button"
                      disabled={!newDocName.trim()}
                      onClick={() => void handleCreateNewDoc()}
                      className="app-btn-primary py-1 px-2.5 text-xs"
                    >
                      创建
                    </button>
                  </div>
                </div>
              )}

              <div className="flex-1 overflow-y-auto p-2 space-y-1">
                {knowledgeDocs.length === 0 ? (
                  <div className="p-4 text-center text-xs app-muted">暂无 Markdown 攻略文档</div>
                ) : (
                  knowledgeDocs.map((doc) => {
                    const active = doc.relativePath === selectedDocPath;
                    return (
                      <button
                        key={doc.relativePath}
                        type="button"
                        onClick={() => setSelectedDocPath(doc.relativePath)}
                        className={`w-full text-left px-2.5 py-2 rounded-lg border transition-colors ${
                          active
                            ? 'bg-blue-500/15 border-blue-500/35 text-blue-600 dark:text-blue-300'
                            : 'border-transparent hover:bg-slate-500/10'
                        }`}
                      >
                        <div className="text-xs font-semibold truncate flex items-center gap-1.5">
                          <FileText className="h-3.5 w-3.5 shrink-0 opacity-75" />
                          <span className="truncate">{doc.title || doc.filename}</span>
                        </div>
                        <div className="text-[10px] app-muted truncate mt-0.5 font-mono">
                          {doc.filename} · {(doc.sizeBytes / 1024).toFixed(1)}KB
                        </div>
                      </button>
                    );
                  })
                )}
              </div>
            </div>

            {/* Right Markdown Editor / Preview */}
            <div className="lg:col-span-9 flex flex-col">
              <div
                className="px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-2"
                style={{ borderColor: 'var(--app-border)' }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="text-xs font-mono font-semibold truncate">
                    {selectedDocPath || '未选择文档'}
                  </span>
                  {docDirty && (
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 text-amber-600 dark:text-amber-300">
                      未保存
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  <div className="inline-flex rounded-lg p-0.5 app-panel text-[11px]">
                    {(
                      [
                        { id: 'edit', label: '源码' },
                        { id: 'split', label: '分栏' },
                        { id: 'preview', label: '预览' },
                      ] as Array<{ id: EditorViewMode; label: string }>
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setEditorMode(m.id)}
                        className={`px-2 py-1 rounded font-medium ${
                          editorMode === m.id ? 'bg-blue-600 text-white' : 'app-secondary'
                        }`}
                      >
                        {m.label}
                      </button>
                    ))}
                  </div>

                  <button
                    type="button"
                    disabled={savingDoc || !selectedDocPath || !isElectron}
                    onClick={() => void handleSaveKnowledgeDoc()}
                    className="app-btn-primary py-1.5 px-3 text-xs"
                  >
                    {savingDoc ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
                    保存文档
                  </button>
                </div>
              </div>

              {loadingDoc ? (
                <div className="flex-1 flex items-center justify-center text-xs app-muted gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  读取文档中...
                </div>
              ) : !selectedDocPath ? (
                <div className="flex-1 flex items-center justify-center text-xs app-muted">
                  请从左侧选择或新建一个 Markdown 知识库文档
                </div>
              ) : (
                <div
                  className={`flex-1 grid min-h-[460px] ${
                    editorMode === 'split' ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'
                  }`}
                >
                  {(editorMode === 'edit' || editorMode === 'split') && (
                    <textarea
                      value={docContent}
                      onChange={(e) => {
                        setDocContent(e.target.value);
                        setDocDirty(true);
                      }}
                      className="w-full h-full min-h-[460px] p-4 font-mono text-xs leading-relaxed outline-none resize-none bg-transparent border-b md:border-b-0 md:border-r"
                      style={{ borderColor: 'var(--app-border)' }}
                      placeholder="在此编辑 Markdown 内容..."
                    />
                  )}
                  {(editorMode === 'preview' || editorMode === 'split') && (
                    <div className="p-4 overflow-y-auto max-h-[600px]">
                      <div className="text-[10px] app-muted uppercase tracking-wider mb-2 flex items-center gap-1">
                        <Eye className="h-3 w-3" /> Markdown 实时预览
                      </div>
                      <MarkdownView content={docContent} />
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
