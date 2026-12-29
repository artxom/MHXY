import { useState } from 'react';
import {
  Archive,
  BookMarked,
  Check,
  Download,
  Edit2,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import type { MemoryCategory, MemoryEntry } from '@shared/types';
import { useApp } from '@/store/AppContext';
import { formatError, getMhxyApi } from '@/store/api';
import {
  MEMORY_CATEGORY_BADGE,
  MEMORY_CATEGORY_LABELS,
  formatDateTime,
} from '@/store/format';

interface MemorySidebarProps {
  entries: MemoryEntry[];
  onRefresh: () => Promise<void>;
}

const CATEGORIES: MemoryCategory[] = [
  'budget',
  'speed_goal',
  'adopted_plan',
  'shopping_list',
  'milestone',
  'preference',
  'other',
];

export function MemorySidebar({ entries, onRefresh }: MemorySidebarProps) {
  const { isElectron, activeSquad, notify } = useApp();

  const [statusFilter, setStatusFilter] = useState<'active' | 'proposed' | 'archived'>('active');
  const [scopeFilter, setScopeFilter] = useState<'all' | 'squad' | 'global'>('all');

  const [adding, setAdding] = useState(false);
  const [newScope, setNewScope] = useState<'squad' | 'global'>(activeSquad ? 'squad' : 'global');
  const [newCategory, setNewCategory] = useState<MemoryCategory>('adopted_plan');
  const [newContent, setNewContent] = useState('');
  const [savingNew, setSavingNew] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editContent, setEditContent] = useState('');
  const [editCategory, setEditCategory] = useState<MemoryCategory>('other');

  const [exporting, setExporting] = useState(false);

  const filtered = entries.filter((e) => {
    if (e.status !== statusFilter) return false;
    if (scopeFilter === 'global') return e.scope === 'global';
    if (scopeFilter === 'squad') return e.scope === 'squad' && (!activeSquad || e.scopeId === activeSquad.id);
    return true;
  });

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const api = getMhxyApi();
    if (!api || !newContent.trim()) return;
    setSavingNew(true);
    try {
      await api.memory.create({
        scope: newScope === 'squad' && activeSquad ? 'squad' : 'global',
        scopeId: newScope === 'squad' && activeSquad ? activeSquad.id : undefined,
        category: newCategory,
        content: newContent.trim(),
        status: 'active',
      });
      setNewContent('');
      setAdding(false);
      await onRefresh();
      notify('success', '已写入长期记忆账本');
    } catch (err) {
      notify('error', '新增记忆失败', formatError(err));
    } finally {
      setSavingNew(false);
    }
  };

  const handleSaveEdit = async (id: string) => {
    const api = getMhxyApi();
    if (!api || !editContent.trim()) return;
    try {
      await api.memory.update({
        id,
        category: editCategory,
        content: editContent.trim(),
      });
      setEditingId(null);
      await onRefresh();
      notify('success', '已更新记忆条目');
    } catch (err) {
      notify('error', '更新记忆失败', formatError(err));
    }
  };

  const handleSetStatus = async (id: string, status: 'active' | 'archived') => {
    const api = getMhxyApi();
    if (!api) return;
    try {
      await api.memory.update({ id, status });
      await onRefresh();
      notify('info', status === 'archived' ? '已归档记忆' : '已恢复记忆');
    } catch (err) {
      notify('error', '操作失败', formatError(err));
    }
  };

  const handleApprove = async (id: string) => {
    const api = getMhxyApi();
    if (!api) return;
    try {
      await api.memory.approveProposal(id);
      await onRefresh();
      notify('success', '已采纳写入生效记忆');
    } catch (err) {
      notify('error', '采纳记忆失败', formatError(err));
    }
  };

  const handleDelete = async (id: string) => {
    const api = getMhxyApi();
    if (!api) return;
    try {
      await api.memory.delete(id);
      await onRefresh();
    } catch (err) {
      notify('error', '删除记忆失败', formatError(err));
    }
  };

  const handleExportMarkdown = async () => {
    const api = getMhxyApi();
    if (!api) return;
    setExporting(true);
    try {
      const scope = activeSquad ? 'squad' : 'global';
      const res = await api.memory.exportMarkdown(scope, activeSquad?.id);
      notify('success', '已导出同步 Markdown 记忆账本', res.filePath);
    } catch (err) {
      notify('error', '导出记忆 Markdown 失败', formatError(err));
    } finally {
      setExporting(false);
    }
  };

  const proposedCount = entries.filter((e) => e.status === 'proposed').length;

  return (
    <aside
      className="w-80 shrink-0 border-l flex flex-col h-full overflow-hidden"
      style={{ backgroundColor: 'var(--app-surface)', borderColor: 'var(--app-border)' }}
    >
      {/* Header */}
      <div
        className="px-3.5 py-3 border-b space-y-2.5"
        style={{ borderColor: 'var(--app-border)' }}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-sm font-bold">
            <BookMarked className="h-4 w-4 text-amber-500" />
            <span>长期记忆账本</span>
          </div>
          <button
            type="button"
            disabled={!isElectron}
            onClick={() => setAdding((v) => !v)}
            className="inline-flex items-center gap-1 text-xs font-medium text-blue-500 hover:text-blue-400"
          >
            <Plus className="h-3.5 w-3.5" />
            手动添加
          </button>
        </div>

        {/* Status Filter Pills */}
        <div className="grid grid-cols-3 gap-1 app-panel p-0.5 text-[11px]">
          <button
            type="button"
            onClick={() => setStatusFilter('active')}
            className={`py-1 rounded font-medium ${
              statusFilter === 'active' ? 'bg-blue-600 text-white' : 'app-secondary'
            }`}
          >
            生效中
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('proposed')}
            className={`py-1 rounded font-medium ${
              statusFilter === 'proposed' ? 'bg-amber-500 text-slate-950' : 'app-secondary'
            }`}
          >
            待确认{proposedCount > 0 ? `(${proposedCount})` : ''}
          </button>
          <button
            type="button"
            onClick={() => setStatusFilter('archived')}
            className={`py-1 rounded font-medium ${
              statusFilter === 'archived' ? 'bg-slate-600 text-white' : 'app-secondary'
            }`}
          >
            已归档
          </button>
        </div>

        {/* Scope Filter */}
        <div className="flex items-center gap-1 text-[11px]">
          {(
            [
              { id: 'all', label: '全部范围' },
              { id: 'squad', label: '当前队伍' },
              { id: 'global', label: '全局规则' },
            ] as const
          ).map((sc) => (
            <button
              key={sc.id}
              type="button"
              onClick={() => setScopeFilter(sc.id)}
              className={`px-2 py-0.5 rounded-full border transition-colors ${
                scopeFilter === sc.id
                  ? 'border-blue-500/40 bg-blue-500/15 text-blue-600 dark:text-blue-300'
                  : 'border-transparent app-muted hover:text-current'
              }`}
            >
              {sc.label}
            </button>
          ))}
        </div>
      </div>

      {/* Inline Create Form */}
      {adding && (
        <form
          onSubmit={handleCreate}
          className="p-3 border-b space-y-2 bg-blue-500/5"
          style={{ borderColor: 'var(--app-border)' }}
        >
          <div className="grid grid-cols-2 gap-1.5">
            <select
              value={newScope}
              onChange={(e) => setNewScope(e.target.value as 'squad' | 'global')}
              className="app-input py-1 text-[11px]"
            >
              {activeSquad && <option value="squad">队伍：{activeSquad.name}</option>}
              <option value="global">全局记忆</option>
            </select>
            <select
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value as MemoryCategory)}
              className="app-input py-1 text-[11px]"
            >
              {CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {MEMORY_CATEGORY_LABELS[cat]}
                </option>
              ))}
            </select>
          </div>
          <textarea
            rows={2}
            value={newContent}
            onChange={(e) => setNewContent(e.target.value)}
            placeholder="例如：化生寺速度目标稳定压在 830，低于方寸 12% 防乱敏"
            className="app-input w-full text-xs resize-none"
            required
          />
          <div className="flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setAdding(false)}
              className="app-btn-secondary py-1 px-2 text-xs"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={savingNew || !newContent.trim()}
              className="app-btn-primary py-1 px-2.5 text-xs"
            >
              保存记忆
            </button>
          </div>
        </form>
      )}

      {/* Memory Entries List */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {filtered.length === 0 ? (
          <div className="app-panel p-4 text-center text-xs app-muted">
            暂无此类记忆条目。对话中 AI 提炼的配速目标、预算或已采纳方案会自动出现在此。
          </div>
        ) : (
          filtered.map((item) => {
            const isEditing = editingId === item.id;
            return (
              <div key={item.id} className="app-panel p-2.5 space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1 min-w-0">
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-semibold border ${MEMORY_CATEGORY_BADGE[item.category]}`}
                    >
                      {MEMORY_CATEGORY_LABELS[item.category]}
                    </span>
                    <span className="text-[10px] app-muted">
                      {item.scope === 'global' ? '全局' : item.scope === 'squad' ? '队伍' : '角色'}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {item.status === 'proposed' && (
                      <button
                        type="button"
                        onClick={() => void handleApprove(item.id)}
                        className="p-1 rounded text-emerald-500 hover:bg-emerald-500/15"
                        title="采纳生效"
                      >
                        <Check className="h-3.5 w-3.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(item.id);
                        setEditContent(item.content);
                        setEditCategory(item.category);
                      }}
                      className="p-1 rounded app-muted hover:text-current"
                      title="编辑"
                    >
                      <Edit2 className="h-3 w-3" />
                    </button>
                    {item.status === 'archived' ? (
                      <button
                        type="button"
                        onClick={() => void handleSetStatus(item.id, 'active')}
                        className="p-1 rounded app-muted hover:text-emerald-500"
                        title="恢复生效"
                      >
                        <RotateCcw className="h-3 w-3" />
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleSetStatus(item.id, 'archived')}
                        className="p-1 rounded app-muted hover:text-amber-500"
                        title="归档"
                      >
                        <Archive className="h-3 w-3" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleDelete(item.id)}
                      className="p-1 rounded app-muted hover:text-red-500"
                      title="删除"
                    >
                      <Trash2 className="h-3 w-3" />
                    </button>
                  </div>
                </div>

                {isEditing ? (
                  <div className="space-y-1.5 pt-1">
                    <select
                      value={editCategory}
                      onChange={(e) => setEditCategory(e.target.value as MemoryCategory)}
                      className="app-input w-full py-1 text-[11px]"
                    >
                      {CATEGORIES.map((cat) => (
                        <option key={cat} value={cat}>
                          {MEMORY_CATEGORY_LABELS[cat]}
                        </option>
                      ))}
                    </select>
                    <textarea
                      rows={3}
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                      className="app-input w-full text-xs"
                    />
                    <div className="flex justify-end gap-1">
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="app-btn-secondary py-0.5 px-2 text-[11px]"
                      >
                        <X className="h-3 w-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSaveEdit(item.id)}
                        className="app-btn-primary py-0.5 px-2 text-[11px]"
                      >
                        保存
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="text-xs leading-relaxed break-words">{item.content}</p>
                )}

                <div className="text-[10px] app-muted">{formatDateTime(item.updatedAt)}</div>
              </div>
            );
          })
        )}
      </div>

      {/* Footer Export Button */}
      <div className="p-3 border-t" style={{ borderColor: 'var(--app-border)' }}>
        <button
          type="button"
          disabled={exporting || !isElectron}
          onClick={() => void handleExportMarkdown()}
          className="app-btn-secondary w-full text-xs"
        >
          <Download className="h-3.5 w-3.5" />
          {exporting ? '正在导出...' : '导出同步 Markdown'}
        </button>
      </div>
    </aside>
  );
}
