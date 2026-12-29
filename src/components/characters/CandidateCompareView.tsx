import { useMemo, useState } from 'react';
import { Check, CheckCircle2, Loader2, Scale, Trophy, XCircle } from 'lucide-react';
import type {
  CandidateCompareReport,
  CharacterRecord,
  LevelBracket,
  PlayGoal,
} from '@shared/types';
import { useApp } from '@/store/AppContext';
import { formatError, getMhxyApi } from '@/store/api';
import {
  BRACKET_OPTIONS,
  GOAL_OPTIONS,
  ROLE_BADGE_CLASS,
  ROLE_LABELS,
  formatCompactWan,
  formatRmb,
} from '@/store/format';
import { MarkdownView } from '@/components/MarkdownView';

interface CandidateCompareViewProps {
  characters: CharacterRecord[];
}

export function CandidateCompareView({ characters }: CandidateCompareViewProps) {
  const { isElectron, squads, activeSquad, notify } = useApp();

  const sortedChars = useMemo(() => {
    return [...characters].sort((a, b) => Number(b.isCandidate) - Number(a.isCandidate));
  }, [characters]);

  const [selectedIds, setSelectedIds] = useState<string[]>(() => {
    const candidates = characters.filter((c) => c.isCandidate).map((c) => c.id);
    if (candidates.length >= 2) return candidates.slice(0, 4);
    return characters.slice(0, 2).map((c) => c.id);
  });

  const [bracket, setBracket] = useState<LevelBracket>(activeSquad?.bracket ?? 69);
  const [goal, setGoal] = useState<PlayGoal>(activeSquad?.goal ?? 'pve_hard');
  const [targetSquadId, setTargetSquadId] = useState<string>(activeSquad?.id ?? '');

  const [comparing, setComparing] = useState(false);
  const [report, setReport] = useState<CandidateCompareReport | null>(null);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const handleCompare = async () => {
    const api = getMhxyApi();
    if (!api) return;
    if (selectedIds.length < 2) {
      notify('warning', '请至少勾选 2 个候选角色进行 PK 对比');
      return;
    }
    setComparing(true);
    try {
      const res = await api.engine.compareCandidates({
        characterIds: selectedIds,
        bracket,
        goal,
        squadId: targetSquadId || undefined,
      });
      setReport(res);
      notify('success', '藏宝阁候选号 PK 对比完成');
    } catch (err) {
      notify('error', '候选号对比失败', formatError(err));
    } finally {
      setComparing(false);
    }
  };

  const winnerId = useMemo(() => {
    if (!report || report.candidates.length === 0) return null;
    return [...report.candidates].sort((a, b) => b.valueScore - a.valueScore)[0]?.characterId ?? null;
  }, [report]);

  return (
    <div className="space-y-5">
      <div className="app-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-bold flex items-center gap-2">
              <Scale className="h-4.5 w-4.5 text-amber-500" />
              藏宝阁候选号 PK 性价比对比
            </h2>
            <p className="text-xs app-muted mt-0.5">
              综合藏宝阁售价 (RMB)、硬件底子评分、硬伤补齐成本 (金币/银币) 与当前五开契合度，计算最终真实入手性价比。
            </p>
          </div>
        </div>

        {/* Comparison Settings */}
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
          <div>
            <label className="block text-xs font-medium app-secondary mb-1">目标等级段</label>
            <select
              value={bracket}
              onChange={(e) => setBracket(Number(e.target.value) as LevelBracket)}
              className="app-input w-full text-xs"
            >
              {BRACKET_OPTIONS.map((b) => (
                <option key={b.value} value={b.value}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium app-secondary mb-1">玩法定位</label>
            <select
              value={goal}
              onChange={(e) => setGoal(e.target.value as PlayGoal)}
              className="app-input w-full text-xs"
            >
              {GOAL_OPTIONS.map((g) => (
                <option key={g.value} value={g.value}>
                  {g.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium app-secondary mb-1">契合参考队伍 (可选)</label>
            <select
              value={targetSquadId}
              onChange={(e) => setTargetSquadId(e.target.value)}
              className="app-input w-full text-xs"
            >
              <option value="">不限定队伍</option>
              {squads.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            disabled={comparing || !isElectron || selectedIds.length < 2}
            onClick={() => void handleCompare()}
            className="app-btn-gold w-full"
          >
            {comparing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Scale className="h-4 w-4" />}
            开始 PK 对比 ({selectedIds.length})
          </button>
        </div>

        {/* Multi-select Candidate List */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {sortedChars.map((ch) => {
            const snap = ch.latestSnapshot;
            const checked = selectedIds.includes(ch.id);
            const role = ch.roleOverride ?? snap?.basic.role ?? 'support';
            return (
              <button
                key={ch.id}
                type="button"
                onClick={() => toggleSelect(ch.id)}
                className={`p-3 rounded-lg border text-left flex items-center justify-between gap-2 transition-colors ${
                  checked
                    ? 'border-amber-500 bg-amber-500/10'
                    : 'app-panel hover:border-amber-500/40'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-bold truncate">
                      {ch.alias || snap?.basic.name || '未命名'}
                    </span>
                    {ch.isCandidate && (
                      <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/20 text-amber-700 dark:text-amber-300">
                        候选
                      </span>
                    )}
                    <span className={`px-1.5 py-0.5 rounded text-[10px] border ${ROLE_BADGE_CLASS[role]}`}>
                      {ROLE_LABELS[role]}
                    </span>
                  </div>
                  <div className="text-[11px] app-muted mt-0.5 truncate">
                    {snap
                      ? `${snap.basic.sect} · 评分 ${snap.basic.score} · ${snap.basic.priceRmb > 0 ? formatRmb(snap.basic.priceRmb) : '无标价'}`
                      : '无快照'}
                  </div>
                </div>
                <span
                  className={`h-5 w-5 rounded-md border flex items-center justify-center shrink-0 ${
                    checked
                      ? 'bg-amber-500 border-amber-500 text-slate-950'
                      : 'border-slate-500/40'
                  }`}
                >
                  {checked && <Check className="h-3.5 w-3.5" />}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Comparison Results */}
      {report && (
        <div className="space-y-4">
          {/* Winner Verdict */}
          <div className="app-card p-5 border-amber-500/40 bg-gradient-to-r from-amber-500/10 via-transparent to-emerald-500/5">
            <div className="flex items-center gap-2 text-amber-600 dark:text-amber-400 font-bold text-sm mb-1.5">
              <Trophy className="h-4.5 w-4.5" />
              综合胜出结论 (Verdict)
            </div>
            <MarkdownView content={report.verdictSummary} />
          </div>

          {/* Side-by-side Candidate Cards */}
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {report.candidates.map((cand) => {
              const isWinner = cand.characterId === winnerId;
              const charObj = characters.find((c) => c.id === cand.characterId);
              const snap = charObj?.latestSnapshot;
              return (
                <div
                  key={cand.characterId}
                  className={`app-card p-4 space-y-3.5 flex flex-col justify-between ${
                    isWinner ? 'border-amber-500/60 ring-1 ring-amber-500/30' : ''
                  }`}
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5">
                          <h3 className="text-base font-bold">{cand.name}</h3>
                          {isWinner && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-500 text-slate-950">
                              性价比首选
                            </span>
                          )}
                        </div>
                        <div className="text-xs app-muted">{cand.sect}</div>
                      </div>
                      <div className="text-right">
                        <div className="text-[10px] app-muted">综合性价比分</div>
                        <div className="text-xl font-bold text-amber-600 dark:text-amber-400 tabular-nums">
                          {cand.valueScore.toFixed(1)}
                        </div>
                      </div>
                    </div>

                    {/* Core Financial & Score Metrics */}
                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <div className="app-panel p-2.5">
                        <div className="text-[10px] app-muted">藏宝阁标价</div>
                        <div className="text-sm font-bold tabular-nums mt-0.5">
                          {cand.priceRmb > 0 ? formatRmb(cand.priceRmb) : '未标价'}
                        </div>
                      </div>
                      <div className="app-panel p-2.5">
                        <div className="text-[10px] app-muted">硬件评分</div>
                        <div className="text-sm font-bold tabular-nums mt-0.5">
                          {cand.score.toLocaleString('zh-CN')}
                        </div>
                      </div>
                      <div className="app-panel p-2.5">
                        <div className="text-[10px] app-muted">补齐硬缺口净投入 (已抵扣号上资产)</div>
                        <div className="text-sm font-bold text-amber-600 dark:text-amber-400 tabular-nums mt-0.5">
                          {formatCompactWan(cand.estimatedUpgradeCostGold)} 金
                        </div>
                        <div className="text-[10px] app-muted tabular-nums">
                          约 {formatCompactWan(cand.estimatedUpgradeCostGold * 100)} 等效银
                        </div>
                      </div>
                      <div className="app-panel p-2.5">
                        <div className="text-[10px] app-muted">号上自带流动资产 (已抵扣)</div>
                        <div className="text-sm font-bold text-emerald-600 dark:text-emerald-400 tabular-nums mt-0.5">
                          {snap ? `${formatCompactWan(snap.currency.gold)} 金` : '—'}
                        </div>
                        <div className="text-[10px] app-muted tabular-nums">
                          银币 {snap ? `${formatCompactWan(snap.currency.silver)} 银` : '—'}
                        </div>
                      </div>
                    </div>

                    {/* Pros */}
                    {cand.pros.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                          核心亮点
                        </div>
                        {cand.pros.map((p, i) => (
                          <div key={i} className="flex items-start gap-1.5 text-xs app-secondary">
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500 shrink-0 mt-0.5" />
                            <span>{p}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Cons */}
                    {cand.cons.length > 0 && (
                      <div className="space-y-1">
                        <div className="text-[11px] font-semibold text-red-600 dark:text-red-400">
                          短板与补齐成本项
                        </div>
                        {cand.cons.map((c, i) => (
                          <div key={i} className="flex items-start gap-1.5 text-xs app-secondary">
                            <XCircle className="h-3.5 w-3.5 text-red-500 shrink-0 mt-0.5" />
                            <span>{c}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Squad Fit Notes */}
                    {cand.squadFitNotes.length > 0 && (
                      <div className="pt-2 border-t space-y-1" style={{ borderColor: 'var(--app-border)' }}>
                        <div className="text-[11px] font-semibold text-blue-600 dark:text-blue-400">
                          五开契合度评估
                        </div>
                        {cand.squadFitNotes.map((n, i) => (
                          <div key={i} className="text-xs app-muted">
                            • {n}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
