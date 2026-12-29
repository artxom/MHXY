import { useEffect, useState } from 'react';
import { ArrowRight, GitCompare, History, Loader2 } from 'lucide-react';
import type { CharacterRecord, CharacterSnapshot, SnapshotDiff } from '@shared/types';
import { useApp } from '@/store/AppContext';
import { formatError, getMhxyApi } from '@/store/api';
import { SLOT_LABELS, formatCompactWan, formatDateShort } from '@/store/format';

interface SnapshotDiffViewProps {
  characters: CharacterRecord[];
  initialCharacterId: string | null;
}

export function SnapshotDiffView({ characters, initialCharacterId }: SnapshotDiffViewProps) {
  const { isElectron, notify } = useApp();
  const [charId, setCharId] = useState<string>(initialCharacterId ?? characters[0]?.id ?? '');
  const [snapshots, setSnapshots] = useState<CharacterSnapshot[]>([]);
  const [loadingSnapshots, setLoadingSnapshots] = useState(false);

  const [fromId, setFromId] = useState<string>('');
  const [toId, setToId] = useState<string>('');
  const [diff, setDiff] = useState<SnapshotDiff | null>(null);
  const [diffing, setDiffing] = useState(false);

  useEffect(() => {
    if (initialCharacterId && !charId) {
      setCharId(initialCharacterId);
    }
  }, [initialCharacterId, charId]);

  useEffect(() => {
    const api = getMhxyApi();
    if (!api || !charId) {
      setSnapshots([]);
      setDiff(null);
      return;
    }
    setLoadingSnapshots(true);
    setDiff(null);
    api.character
      .listSnapshots(charId)
      .then((list) => {
        // Sort newest first
        const sorted = [...list].sort(
          (a, b) => new Date(b.capturedAt).getTime() - new Date(a.capturedAt).getTime(),
        );
        setSnapshots(sorted);
        if (sorted.length >= 2) {
          setToId(sorted[0].id);
          setFromId(sorted[1].id);
        } else if (sorted.length === 1) {
          setToId(sorted[0].id);
          setFromId(sorted[0].id);
        } else {
          setToId('');
          setFromId('');
        }
      })
      .catch((err) => notify('error', '加载历史快照失败', formatError(err)))
      .finally(() => setLoadingSnapshots(false));
  }, [charId, notify]);

  const handleComputeDiff = async () => {
    const api = getMhxyApi();
    if (!api || !fromId || !toId) return;
    if (fromId === toId) {
      notify('warning', '请选择两个不同的历史快照进行对比');
      return;
    }
    setDiffing(true);
    try {
      const res = await api.character.diffSnapshots(fromId, toId);
      setDiff(res);
    } catch (err) {
      notify('error', '计算快照差异失败', formatError(err));
    } finally {
      setDiffing(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="app-card p-5 space-y-4">
        <div className="flex items-center gap-2">
          <History className="h-4.5 w-4.5 text-blue-500" />
          <h2 className="text-base font-bold">历史快照对比 (Snapshot Diff)</h2>
        </div>
        <p className="text-xs app-muted">
          选择同一个角色在不同时间点采集的两个快照，自动核对属性面板变化、宝石升段、装备更换、修炼提升与银币/金币消耗。
        </p>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 items-end">
          <div>
            <label className="block text-xs font-medium app-secondary mb-1">选择角色</label>
            <select
              value={charId}
              onChange={(e) => setCharId(e.target.value)}
              className="app-input w-full text-xs"
            >
              {characters.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.alias || c.latestSnapshot?.basic.name || c.id} ({c.latestSnapshot?.basic.sect ?? '未知'})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium app-secondary mb-1">基准快照 (Before)</label>
            <select
              value={fromId}
              onChange={(e) => setFromId(e.target.value)}
              disabled={loadingSnapshots || snapshots.length === 0}
              className="app-input w-full text-xs"
            >
              {snapshots.map((s) => (
                <option key={s.id} value={s.id}>
                  {formatDateShort(s.capturedAt)} · 评分 {s.basic.score}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium app-secondary mb-1">目标快照 (After)</label>
            <select
              value={toId}
              onChange={(e) => setToId(e.target.value)}
              disabled={loadingSnapshots || snapshots.length === 0}
              className="app-input w-full text-xs"
            >
              {snapshots.map((s) => (
                <option key={s.id} value={s.id}>
                  {formatDateShort(s.capturedAt)} · 评分 {s.basic.score}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            disabled={diffing || !isElectron || snapshots.length < 2 || fromId === toId}
            onClick={() => void handleComputeDiff()}
            className="app-btn-primary w-full"
          >
            {diffing ? <Loader2 className="h-4 w-4 animate-spin" /> : <GitCompare className="h-4 w-4" />}
            生成差异报告
          </button>
        </div>

        {!loadingSnapshots && snapshots.length < 2 && (
          <div className="app-panel p-3.5 text-xs app-muted">
            该角色目前仅有 <strong>{snapshots.length}</strong> 条快照记录。在「藏宝阁导入」中选择「更新已有角色 (新增快照)」保存至少 2 个时间点即可开启前后成长对比。
          </div>
        )}
      </div>

      {diff && (
        <div className="space-y-4">
          {/* Summary & Currency Delta */}
          <div className="app-card p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-bold">变化摘要</div>
              <span className="text-xs app-muted">
                间隔约 {diff.capturedDeltaHours.toFixed(1)} 小时
              </span>
            </div>
            <p className="text-xs app-secondary leading-relaxed">{diff.summaryText}</p>
            <div className="grid grid-cols-2 gap-3 pt-1">
              <div className="app-panel p-3 flex items-center justify-between text-xs">
                <span className="app-muted">金币变动</span>
                <span
                  className={`font-bold tabular-nums ${
                    diff.currencyDeltas.gold >= 0 ? 'text-emerald-500' : 'text-amber-500'
                  }`}
                >
                  {diff.currencyDeltas.gold >= 0 ? '+' : ''}
                  {formatCompactWan(diff.currencyDeltas.gold)} 金
                </span>
              </div>
              <div className="app-panel p-3 flex items-center justify-between text-xs">
                <span className="app-muted">银币变动</span>
                <span
                  className={`font-bold tabular-nums ${
                    diff.currencyDeltas.silver >= 0 ? 'text-emerald-500' : 'text-amber-500'
                  }`}
                >
                  {diff.currencyDeltas.silver >= 0 ? '+' : ''}
                  {formatCompactWan(diff.currencyDeltas.silver)} 银
                </span>
              </div>
            </div>
          </div>

          {/* Panel Stat Deltas */}
          <div className="app-card p-5 space-y-3">
            <h3 className="text-sm font-bold">属性面板变化</h3>
            {Object.keys(diff.statDeltas).length === 0 ? (
              <div className="text-xs app-muted">核心战斗面板无数值变动</div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2.5 text-xs">
                {Object.entries(diff.statDeltas).map(([statKey, d]) => (
                  <div key={statKey} className="app-panel p-3 space-y-1">
                    <div className="app-muted text-[11px]">{statKey}</div>
                    <div className="flex items-center gap-1.5 font-mono">
                      <span>{d.before}</span>
                      <ArrowRight className="h-3 w-3 app-muted" />
                      <span className="font-bold">{d.after}</span>
                    </div>
                    <div
                      className={`text-[11px] font-bold tabular-nums ${
                        d.delta > 0 ? 'text-emerald-500' : d.delta < 0 ? 'text-red-500' : 'app-muted'
                      }`}
                    >
                      {d.delta > 0 ? `+${d.delta}` : d.delta}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Gem, Equipment, Cultivation & Pet Changes */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="app-card p-5 space-y-3">
              <h3 className="text-sm font-bold">宝石与装备变更</h3>
              {diff.gemChanges.length === 0 && diff.equipmentChanges.length === 0 ? (
                <div className="text-xs app-muted">无宝石或装备变更</div>
              ) : (
                <div className="space-y-2 text-xs">
                  {diff.gemChanges.map((g, i) => (
                    <div key={i} className="app-panel px-3 py-2 flex items-center justify-between gap-2">
                      <span className="font-semibold">
                        {SLOT_LABELS[g.slot]} 槽{g.slotIndex}
                      </span>
                      <span className="app-secondary">
                        {g.before} → <strong className="text-emerald-500">{g.after}</strong>
                      </span>
                    </div>
                  ))}
                  {diff.equipmentChanges.map((e, i) => (
                    <div key={i} className="app-panel px-3 py-2">
                      <span className="font-semibold mr-2">{SLOT_LABELS[e.slot]}</span>
                      <span className="app-secondary">{e.summary}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="app-card p-5 space-y-3">
              <h3 className="text-sm font-bold">修炼与召唤灵变更</h3>
              {diff.cultivationChanges.length === 0 && diff.petChanges.length === 0 ? (
                <div className="text-xs app-muted">无修炼或召唤灵变更</div>
              ) : (
                <div className="space-y-2 text-xs">
                  {diff.cultivationChanges.map((c, i) => (
                    <div key={i} className="app-panel px-3 py-2 flex items-center justify-between">
                      <span className="font-semibold">{c.key}</span>
                      <span>
                        Lv.{c.before} → <strong className="text-emerald-500">Lv.{c.after}</strong>
                      </span>
                    </div>
                  ))}
                  {diff.petChanges.map((p, i) => (
                    <div key={i} className="app-panel px-3 py-2 flex items-center justify-between gap-2">
                      <span className="font-semibold">{p.name}</span>
                      <span className="text-[11px] app-secondary">
                        [{p.change === 'added' ? '新增' : p.change === 'removed' ? '移除' : '更新'}] {p.summary}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
