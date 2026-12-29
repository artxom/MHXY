import { useEffect, useState } from 'react';
import { X, Users } from 'lucide-react';
import type { LevelBracket, PlayGoal } from '@shared/types';
import { useApp } from '@/store/AppContext';
import { BRACKET_OPTIONS, GOAL_OPTIONS } from '@/store/format';

export function CreateSquadModal() {
  const {
    createSquadModalOpen,
    editingSquad,
    closeCreateSquadModal,
    createSquad,
    updateSquad,
  } = useApp();

  const [name, setName] = useState('');
  const [bracket, setBracket] = useState<LevelBracket>(69);
  const [goal, setGoal] = useState<PlayGoal>('pve_hard');
  const [serverName, setServerName] = useState('');
  const [budgetGold, setBudgetGold] = useState('');
  const [budgetRmb, setBudgetRmb] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!createSquadModalOpen) return;
    if (editingSquad) {
      setName(editingSquad.name);
      setBracket(editingSquad.bracket);
      setGoal(editingSquad.goal);
      setServerName(editingSquad.serverName ?? '');
      setBudgetGold(editingSquad.budgetGold !== undefined ? String(editingSquad.budgetGold) : '');
      setBudgetRmb(editingSquad.budgetRmb !== undefined ? String(editingSquad.budgetRmb) : '');
      setNotes(editingSquad.notes ?? '');
    } else {
      setName('');
      setBracket(69);
      setGoal('pve_hard');
      setServerName('');
      setBudgetGold('');
      setBudgetRmb('');
      setNotes('');
    }
  }, [createSquadModalOpen, editingSquad]);

  if (!createSquadModalOpen) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSubmitting(true);
    try {
      const parsedGold = budgetGold.trim() ? Number(budgetGold) : undefined;
      const parsedRmb = budgetRmb.trim() ? Number(budgetRmb) : undefined;
      if (editingSquad) {
        await updateSquad({
          id: editingSquad.id,
          name: name.trim(),
          bracket,
          goal,
          serverName: serverName.trim() || undefined,
          budgetGold: parsedGold !== undefined && !Number.isNaN(parsedGold) ? parsedGold : undefined,
          budgetRmb: parsedRmb !== undefined && !Number.isNaN(parsedRmb) ? parsedRmb : undefined,
          notes: notes.trim() || undefined,
        });
      } else {
        await createSquad({
          name: name.trim(),
          bracket,
          goal,
          serverName: serverName.trim() || undefined,
          budgetGold: parsedGold !== undefined && !Number.isNaN(parsedGold) ? parsedGold : undefined,
          budgetRmb: parsedRmb !== undefined && !Number.isNaN(parsedRmb) ? parsedRmb : undefined,
          notes: notes.trim() || undefined,
        });
      }
      closeCreateSquadModal();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4">
      <div className="app-card w-full max-w-lg shadow-2xl overflow-hidden">
        <div
          className="px-5 py-3.5 border-b flex items-center justify-between"
          style={{ borderColor: 'var(--app-border)' }}
        >
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-blue-500" />
            <h2 className="text-base font-semibold">
              {editingSquad ? '编辑五开队伍配置' : '新建五开 / 固定队伍'}
            </h2>
          </div>
          <button
            type="button"
            onClick={closeCreateSquadModal}
            className="app-muted hover:text-current p-1 rounded"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          <div>
            <label className="block text-xs font-medium app-secondary mb-1.5">
              队伍名称 <span className="text-red-500">*</span>
            </label>
            <input
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="例如：精锐69地煞五开 / 勇武89剑会固定队"
              className="app-input w-full"
              autoFocus
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium app-secondary mb-1.5">等级段</label>
              <div className="grid grid-cols-3 gap-1.5">
                {BRACKET_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => setBracket(opt.value)}
                    className={`px-2 py-2 rounded-lg text-xs font-medium border transition-colors ${
                      bracket === opt.value
                        ? 'bg-blue-600 text-white border-blue-500'
                        : 'app-panel hover:border-blue-500/50'
                    }`}
                  >
                    {opt.shortLabel}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium app-secondary mb-1.5">所在区服</label>
              <input
                type="text"
                value={serverName}
                onChange={(e) => setServerName(e.target.value)}
                placeholder="例如：再续前缘 / 紫禁之巅"
                className="app-input w-full"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium app-secondary mb-1.5">玩法目标</label>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {GOAL_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setGoal(opt.value)}
                  className={`p-2 rounded-lg text-left border transition-colors ${
                    goal === opt.value
                      ? 'bg-blue-600/15 border-blue-500 text-blue-600 dark:text-blue-300'
                      : 'app-panel hover:border-blue-500/40'
                  }`}
                >
                  <div className="text-xs font-semibold">{opt.label}</div>
                  <div className="text-[10px] app-muted mt-0.5 truncate">{opt.desc}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3.5">
            <div>
              <label className="block text-xs font-medium app-secondary mb-1.5">
                可用金币预算 (可选)
              </label>
              <input
                type="number"
                min={0}
                step={10000}
                value={budgetGold}
                onChange={(e) => setBudgetGold(e.target.value)}
                placeholder="如 500000"
                className="app-input w-full"
              />
            </div>
            <div>
              <label className="block text-xs font-medium app-secondary mb-1.5">
                RMB 采购预算 / 元 (可选)
              </label>
              <input
                type="number"
                min={0}
                step={100}
                value={budgetRmb}
                onChange={(e) => setBudgetRmb(e.target.value)}
                placeholder="如 3000"
                className="app-input w-full"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium app-secondary mb-1.5">队伍备注 (可选)</label>
            <textarea
              rows={2}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="例如：优先保方寸一速与化生二速配速链，预算以银币白嫖为主"
              className="app-input w-full resize-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={closeCreateSquadModal}
              className="app-btn-secondary"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={submitting || !name.trim()}
              className="app-btn-primary"
            >
              {submitting ? '保存中...' : editingSquad ? '保存修改' : '创建队伍'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
