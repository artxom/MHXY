import { useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Coins,
  Download,
  Edit3,
  Gauge,
  Loader2,
  PawPrint,
  Play,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserPlus,
  Users,
  XCircle,
} from 'lucide-react';
import type {
  CharacterRecord,
  SquadAnalysisReport,
  UpgradeRecommendation,
} from '@shared/types';
import { useApp } from '@/store/AppContext';
import { formatError, getMhxyApi } from '@/store/api';
import {
  ROLE_BADGE_CLASS,
  ROLE_LABELS,
  formatCompactWan,
  formatDateTime,
  formatRmb,
  getBracketLabel,
  getGoalLabel,
} from '@/store/format';
import { RecommendationCard } from '@/components/RecommendationCard';
import { EmptyStateBanner, PreviewModeBanner } from '@/components/EmptyStateBanner';

type RecFilterTab = 'silver_only' | 'gold_roi' | 'all';

const SPEED_STATUS_STYLE = {
  safe: {
    badge: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
    label: '安全 (>10%)',
  },
  warn_5pct: {
    badge: 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30',
    label: '轻度预警 (5%-10%)',
  },
  risk_10pct: {
    badge: 'bg-red-500/15 text-red-600 dark:text-red-300 border-red-500/30',
    label: '乱敏高危 (<5%)',
  },
  inverted: {
    badge: 'bg-red-600/20 text-red-600 dark:text-red-300 border-red-500/50',
    label: '速度倒挂',
  },
} as const;

export function SquadPage() {
  const {
    isElectron,
    activeSquad,
    characters,
    openCreateSquadModal,
    deleteSquad,
    refreshSquads,
    refreshCharacters,
    navigateToCharacter,
    setActivePage,
    notify,
  } = useApp();

  const [reportsBySquad, setReportsBySquad] = useState<Record<string, SquadAnalysisReport>>({});
  const [analyzing, setAnalyzing] = useState(false);
  const [recFilter, setRecFilter] = useState<RecFilterTab>('all');
  const [managingMembers, setManagingMembers] = useState(false);
  const [savingMembers, setSavingMembers] = useState(false);

  const squadMembers = useMemo<CharacterRecord[]>(() => {
    if (!activeSquad) return [];
    const memberSet = new Set(activeSquad.memberIds);
    const list = characters.filter((c) => memberSet.has(c.id) || c.squadId === activeSquad.id);
    // Preserve memberIds ordering first
    return list.sort((a, b) => {
      const ia = activeSquad.memberIds.indexOf(a.id);
      const ib = activeSquad.memberIds.indexOf(b.id);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return (b.latestSnapshot?.panel.speed ?? 0) - (a.latestSnapshot?.panel.speed ?? 0);
    });
  }, [activeSquad, characters]);

  const currentReport = activeSquad ? reportsBySquad[activeSquad.id] ?? null : null;

  // Scan members' combat-ready pets (excluding low-level embryos / wild pets) for empty equipments or missing/low neidan
  const petHardwareWarnings = useMemo(() => {
    const warnings: Array<{ owner: string; petName: string; issue: string }> = [];
    for (const member of squadMembers) {
      const snap = member.latestSnapshot;
      if (!snap) continue;
      const ownerName = member.alias || snap.basic.name;
      const bracket = snap.basic.bracket || 89;
      for (const pet of snap.pets) {
        const hasBuild =
          pet.skills.length >= 4 ||
          (pet.score ?? 0) >= 2000 ||
          pet.equipments.length > 0 ||
          pet.neidan.length > 0;
        const isTurtle =
          pet.inferredRole === 'turtle_revive' ||
          (pet.stats.hp >= 3000 && pet.stats.speed <= 450 && pet.equipments.length >= 2);
        const minLevel = isTurtle ? Math.max(50, bracket - 25) : Math.max(50, bracket - 15);
        if (!hasBuild || pet.level < minLevel) continue;

        if (!pet.equipments || pet.equipments.length < 3) {
          warnings.push({
            owner: ownerName,
            petName: pet.name,
            issue: `召唤灵装备槽未满 (${pet.equipments?.length ?? 0}/3)`,
          });
        }
        if (!pet.neidan || pet.neidan.length === 0) {
          warnings.push({
            owner: ownerName,
            petName: pet.name,
            issue: '未检测到内丹配置',
          });
        } else {
          const lowLevelNeidan = pet.neidan.filter((n) => n.level < 5);
          if (lowLevelNeidan.length > 0) {
            warnings.push({
              owner: ownerName,
              petName: pet.name,
              issue: `存在未满级内丹：${lowLevelNeidan.map((n) => `${n.name}(${n.level}层)`).join('、')}`,
            });
          }
        }
      }
    }
    return warnings;
  }, [squadMembers]);

  const filteredRecommendations = useMemo<UpgradeRecommendation[]>(() => {
    if (!currentReport) return [];
    const all = currentReport.topRecommendations;
    if (recFilter === 'silver_only') {
      return all.filter((r) => r.usesIdleSilverOnly || r.priority === 'P0_free_silver' || r.cost.gold === 0);
    }
    if (recFilter === 'gold_roi') {
      return all.filter((r) => !r.usesIdleSilverOnly && r.cost.gold > 0);
    }
    return all;
  }, [currentReport, recFilter]);

  const handleRunAnalysis = async () => {
    const api = getMhxyApi();
    if (!api || !activeSquad) {
      notify('warning', '请先创建并选择一支五开队伍');
      return;
    }
    if (squadMembers.length === 0) {
      notify('warning', '当前队伍暂无成员', '请先从藏宝阁导入角色或点击「管理成员」加入角色');
      return;
    }
    setAnalyzing(true);
    try {
      const report = await api.engine.analyzeSquad({
        squadId: activeSquad.id,
        budgetGold: activeSquad.budgetGold,
      });
      setReportsBySquad((prev) => ({ ...prev, [activeSquad.id]: report }));
      notify(
        'success',
        '全队客观诊断完成',
        `已生成配速链检测、特技矩阵、宠池盘点与 ${report.topRecommendations.length} 条提升建议`,
      );
    } catch (err) {
      notify('error', '全队诊断执行失败', formatError(err));
    } finally {
      setAnalyzing(false);
    }
  };

  const handleToggleMember = async (characterId: string, currentlyIn: boolean) => {
    const api = getMhxyApi();
    if (!api || !activeSquad) return;
    setSavingMembers(true);
    try {
      const currentIds = squadMembers.map((m) => m.id);
      const nextIds = currentlyIn
        ? currentIds.filter((id) => id !== characterId)
        : Array.from(new Set([...currentIds, characterId]));
      await api.squad.setMembers(activeSquad.id, nextIds);
      await Promise.all([refreshSquads(), refreshCharacters()]);
    } catch (err) {
      notify('error', '更新队伍成员失败', formatError(err));
    } finally {
      setSavingMembers(false);
    }
  };

  const handleDeleteSquad = async () => {
    if (!activeSquad) return;
    if (!window.confirm(`确认删除队伍「${activeSquad.name}」吗？（不会删除已保存的角色档案）`)) {
      return;
    }
    await deleteSquad(activeSquad.id);
  };

  const maxSpeedInChain = useMemo(() => {
    if (!currentReport || currentReport.speedChain.orderedUnits.length === 0) return 1000;
    return Math.max(100, ...currentReport.speedChain.orderedUnits.map((u) => u.speed));
  }, [currentReport]);

  if (!activeSquad) {
    return (
      <div className="p-5 max-w-6xl mx-auto space-y-5">
        <PreviewModeBanner />
        <EmptyStateBanner
          title="尚未创建五开 / 固定队伍"
          description="新建一支队伍设定等级段（精锐69 / 勇武89 / 神威115）与目标（难度PVE / 剑会PVP），然后导入 5 个角色即可一键诊断防乱敏配速链、全队特技覆盖与最低成本提升排序。"
        />
      </div>
    );
  }

  const totalGold = squadMembers.reduce((sum, m) => sum + (m.latestSnapshot?.currency.gold ?? 0), 0);
  const totalSilver = squadMembers.reduce((sum, m) => sum + (m.latestSnapshot?.currency.silver ?? 0), 0);

  return (
    <div className="p-5 max-w-7xl mx-auto space-y-5">
      <PreviewModeBanner />

      {/* Squad Header Card */}
      <div className="app-card p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight">{activeSquad.name}</h1>
            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-blue-500/15 text-blue-600 dark:text-blue-300 border border-blue-500/30">
              {getBracketLabel(activeSquad.bracket)}
            </span>
            <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
              {getGoalLabel(activeSquad.goal)}
            </span>
            {activeSquad.serverName && (
              <span className="text-xs app-muted">区服：{activeSquad.serverName}</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs app-secondary">
            <span>
              队伍人数：<strong>{squadMembers.length}</strong> / 5
            </span>
            <span>
              全队闲置金币：<strong className="text-amber-600 dark:text-amber-400">{formatCompactWan(totalGold)} 金</strong>
            </span>
            <span>
              全队闲置银币：<strong>{formatCompactWan(totalSilver)} 银</strong>
            </span>
            {activeSquad.budgetGold !== undefined && (
              <span>
                设定金币预算：<strong className="text-amber-600 dark:text-amber-400">{formatCompactWan(activeSquad.budgetGold)} 金</strong>
              </span>
            )}
            {activeSquad.budgetRmb !== undefined && (
              <span>
                RMB 预算：<strong>{formatRmb(activeSquad.budgetRmb)}</strong>
              </span>
            )}
          </div>
          {activeSquad.notes && (
            <p className="text-xs app-muted">{activeSquad.notes}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setManagingMembers((v) => !v)}
            className="app-btn-secondary text-xs"
          >
            <UserPlus className="h-3.5 w-3.5" />
            管理成员
          </button>
          <button
            type="button"
            onClick={() => openCreateSquadModal(activeSquad)}
            className="app-btn-secondary text-xs"
          >
            <Edit3 className="h-3.5 w-3.5" />
            编辑队伍
          </button>
          <button
            type="button"
            onClick={() => void handleDeleteSquad()}
            className="app-btn-danger px-2.5 text-xs"
            title="删除队伍"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={analyzing || !isElectron}
            onClick={() => void handleRunAnalysis()}
            className="app-btn-gold"
          >
            {analyzing ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                正在诊断全队...
              </>
            ) : (
              <>
                <Play className="h-4 w-4" />
                运行全队客观诊断
              </>
            )}
          </button>
        </div>
      </div>

      {/* Member Assignment Drawer */}
      {managingMembers && (
        <div className="app-card p-4 space-y-3 border-blue-500/40">
          <div className="flex items-center justify-between">
            <div className="text-sm font-semibold flex items-center gap-2">
              <Users className="h-4 w-4 text-blue-500" />
              勾选加入「{activeSquad.name}」的成员角色
            </div>
            <button
              type="button"
              onClick={() => setManagingMembers(false)}
              className="app-btn-secondary text-xs py-1"
            >
              完成
            </button>
          </div>
          {characters.length === 0 ? (
            <div className="text-xs app-muted py-2">
              本地档案中还没有任何角色，请先前往「藏宝阁导入」导入角色。
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {characters.map((ch) => {
                const isIn = squadMembers.some((m) => m.id === ch.id);
                const snap = ch.latestSnapshot;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    disabled={savingMembers}
                    onClick={() => void handleToggleMember(ch.id, isIn)}
                    className={`p-2.5 rounded-lg border text-left flex items-center justify-between gap-2 transition-colors ${
                      isIn
                        ? 'border-blue-500 bg-blue-500/10'
                        : 'app-panel hover:border-blue-500/40'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="text-xs font-semibold truncate">
                        {ch.alias || snap?.basic.name || '未命名角色'}
                        {ch.isCandidate && (
                          <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-600 dark:text-amber-300">
                            候选
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] app-muted truncate">
                        {snap ? `${snap.basic.sect} · ${snap.basic.level}级 · 速${snap.panel.speed}` : '无快照'}
                      </div>
                    </div>
                    <span
                      className={`text-xs font-semibold px-2 py-0.5 rounded ${
                        isIn ? 'bg-blue-600 text-white' : 'bg-slate-500/15 app-muted'
                      }`}
                    >
                      {isIn ? '在队' : '+ 加入'}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Squad Member Cards Grid */}
      {squadMembers.length === 0 ? (
        <div className="app-card p-8 text-center space-y-3">
          <Users className="h-8 w-8 app-muted mx-auto" />
          <div className="text-sm font-semibold">当前队伍暂无成员</div>
          <p className="text-xs app-muted max-w-md mx-auto">
            点击下方按钮前往藏宝阁导入角色，或者点击上方「管理成员」将已有档案角色编入本队。
          </p>
          <div className="flex justify-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => setActivePage('import')}
              className="app-btn-primary text-xs"
            >
              <Download className="h-3.5 w-3.5" />
              导入藏宝阁角色
            </button>
            <button
              type="button"
              onClick={() => setManagingMembers(true)}
              className="app-btn-secondary text-xs"
            >
              <Plus className="h-3.5 w-3.5" />
              从已有角色添加
            </button>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
          {squadMembers.map((member) => {
            const snap = member.latestSnapshot;
            const role = member.roleOverride ?? snap?.basic.role ?? 'support';
            const displayName = member.alias || snap?.basic.name || '未命名';
            const stunts = snap
              ? Array.from(new Set(snap.equipments.filter((e) => e.equipped).flatMap((e) => e.stunts)))
              : [];

            return (
              <div
                key={member.id}
                onClick={() => navigateToCharacter(member.id)}
                className="app-card p-3.5 cursor-pointer hover:border-blue-500/60 hover:-translate-y-0.5 transition-all flex flex-col justify-between gap-2.5"
              >
                <div>
                  <div className="flex items-start justify-between gap-1.5">
                    <div className="min-w-0">
                      <div className="text-sm font-bold truncate" title={displayName}>
                        {displayName}
                      </div>
                      <div className="text-[11px] app-muted truncate">
                        {snap ? `${snap.basic.sect} · ${snap.basic.level}级` : '暂无快照'}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-semibold border ${ROLE_BADGE_CLASS[role]}`}
                    >
                      {ROLE_LABELS[role]}
                    </span>
                  </div>

                  {snap && (
                    <div className="mt-2.5 grid grid-cols-2 gap-1.5 text-xs">
                      <div className="app-panel px-2 py-1.5">
                        <div className="text-[10px] app-muted">速度</div>
                        <div className="font-bold text-cyan-600 dark:text-cyan-400 tabular-nums">
                          {snap.panel.speed}
                        </div>
                      </div>
                      <div className="app-panel px-2 py-1.5">
                        <div className="text-[10px] app-muted">评分</div>
                        <div className="font-bold tabular-nums">
                          {snap.basic.score.toLocaleString('zh-CN')}
                        </div>
                      </div>
                      <div className="app-panel px-2 py-1.5">
                        <div className="text-[10px] app-muted">气血</div>
                        <div className="font-semibold tabular-nums">
                          {snap.panel.hp.toLocaleString('zh-CN')}
                        </div>
                      </div>
                      <div className="app-panel px-2 py-1.5">
                        <div className="text-[10px] app-muted">
                          {role === 'physical'
                            ? '物伤'
                            : role === 'magic'
                              ? '法伤'
                              : role === 'support'
                                ? '治疗/物防'
                                : '物防'}
                        </div>
                        <div className="font-semibold tabular-nums">
                          {role === 'physical'
                            ? snap.panel.physAtk
                            : role === 'magic'
                              ? snap.panel.magicAtk
                              : role === 'support' && snap.panel.healPower
                                ? snap.panel.healPower
                                : snap.panel.physDef}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {snap && (
                  <div className="pt-2 border-t space-y-1.5" style={{ borderColor: 'var(--app-border)' }}>
                    <div className="flex items-center justify-between text-[11px] tabular-nums">
                      <span className="text-amber-600 dark:text-amber-400 font-medium">
                        {formatCompactWan(snap.currency.gold)}金
                      </span>
                      <span className="app-muted">
                        {formatCompactWan(snap.currency.silver)}银
                      </span>
                    </div>
                    {stunts.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {stunts.slice(0, 3).map((st) => (
                          <span
                            key={st}
                            className="px-1.5 py-0.5 rounded text-[10px] bg-amber-500/10 text-amber-700 dark:text-amber-300 border border-amber-500/20"
                          >
                            {st}
                          </span>
                        ))}
                        {stunts.length > 3 && (
                          <span className="text-[10px] app-muted">+{stunts.length - 3}</span>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Diagnostic Report Dashboard */}
      {currentReport ? (
        <div className="space-y-5">
          {/* Diagnostic Timestamp Banner */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs app-muted px-1">
            <div className="flex items-center gap-2">
              <Activity className="h-3.5 w-3.5 text-emerald-500" />
              <span>确定性数值引擎诊断完成 · 生成时间：{formatDateTime(currentReport.generatedAt)}</span>
            </div>
            <div className="flex items-center gap-3">
              <span>
                配速风险：
                <strong className={currentReport.speedChain.hasChaosRisk ? 'text-red-500' : 'text-emerald-500'}>
                  {currentReport.speedChain.hasChaosRisk ? '存在乱敏隐患' : '安全稳定'}
                </strong>
              </span>
              <span>
                特技覆盖：
                <strong className="text-blue-500">
                  {Math.round(currentReport.stuntCoverage.overallCoveragePercent)}%
                </strong>
              </span>
            </div>
          </div>

          {/* 1. Speed Chain & Anti-Chaos Matrix */}
          <section className="app-card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-bold flex items-center gap-2">
                  <Gauge className="h-4.5 w-4.5 text-cyan-500" />
                  配速链与防乱敏检测图
                </h2>
                <p className="text-xs app-muted mt-0.5">{currentReport.speedChain.summaryText}</p>
              </div>
              <span
                className={`px-2.5 py-1 rounded-full text-xs font-semibold border ${
                  currentReport.speedChain.hasChaosRisk
                    ? 'bg-red-500/15 text-red-600 dark:text-red-300 border-red-500/35'
                    : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/35'
                }`}
              >
                {currentReport.speedChain.hasChaosRisk ? '检测到乱敏风险，建议免费加点微调' : '全队配速差 >10% 安全'}
              </span>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
              {/* Ordered Speed Ladder */}
              <div className="lg:col-span-6 space-y-2">
                <div className="text-xs font-semibold app-secondary">出手速度阶梯 (人物 + 配速召唤灵)</div>
                {currentReport.speedChain.orderedUnits.length === 0 ? (
                  <div className="app-panel p-4 text-xs app-muted">暂无可排序的速度节点</div>
                ) : (
                  <div className="space-y-1.5">
                    {currentReport.speedChain.orderedUnits.map((unit, idx) => {
                      const pct = Math.max(12, Math.round((unit.speed / maxSpeedInChain) * 100));
                      const isPet = unit.unitType === 'pet';
                      const isTurtlePet = isPet && unit.role.includes('龟速');
                      const roleLabel = unit.role || (isPet ? '配速宠' : '成员');
                      return (
                        <div key={`${unit.id}-${idx}`} className="app-panel px-3 py-2 space-y-1">
                          <div className="flex items-center justify-between text-xs gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-[11px] font-mono font-bold app-muted w-5">
                                #{idx + 1}
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-semibold shrink-0 ${
                                  isTurtlePet
                                    ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                    : isPet
                                      ? 'bg-purple-500/15 text-purple-600 dark:text-purple-300'
                                      : 'bg-blue-500/15 text-blue-600 dark:text-blue-300'
                                }`}
                              >
                                {roleLabel}
                              </span>
                              <span className="font-semibold truncate">
                                {unit.name}
                                {unit.ownerName ? ` (${unit.ownerName})` : ''}
                              </span>
                            </div>
                            <span className="font-bold font-mono text-cyan-600 dark:text-cyan-400 tabular-nums shrink-0">
                              {unit.speed}
                            </span>
                          </div>
                          <div className="h-2 rounded-full bg-slate-500/15 overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all ${
                                isTurtlePet
                                  ? 'bg-gradient-to-r from-amber-500 to-orange-400'
                                  : isPet
                                    ? 'bg-gradient-to-r from-purple-500 to-fuchsia-400'
                                    : 'bg-gradient-to-r from-blue-600 to-cyan-400'
                              }`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Adjacent Pair Validations & Free Stat Tuning Tips */}
              <div className="lg:col-span-6 space-y-2">
                <div className="text-xs font-semibold app-secondary">相邻速差校验 & 零成本加点微调建议</div>
                {currentReport.speedChain.pairs.length === 0 ? (
                  <div className="app-panel p-4 text-xs app-muted">成员不足 2 人，无法形成配速对校验</div>
                ) : (
                  <div className="space-y-2 max-h-[360px] overflow-y-auto pr-1">
                    {currentReport.speedChain.pairs.map((pair, idx) => {
                      const st = SPEED_STATUS_STYLE[pair.status];
                      const diff = pair.fasterSpeed - pair.slowerSpeed;
                      return (
                        <div key={idx} className="app-panel p-3 space-y-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="text-xs font-semibold">
                              <span>{pair.fasterName}</span>
                              <span className="app-muted mx-1.5">({pair.fasterSpeed})</span>
                              <span className="app-muted">→</span>
                              <span className="ml-1.5">{pair.slowerName}</span>
                              <span className="app-muted mx-1.5">({pair.slowerSpeed})</span>
                            </div>
                            <span className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${st.badge}`}>
                              {st.label} · {pair.gapPercent >= 0 ? `+${pair.gapPercent.toFixed(1)}%` : `${pair.gapPercent.toFixed(1)}%`} ({diff >= 0 ? `+${diff}` : diff})
                            </span>
                          </div>
                          <div className="text-[11px] app-secondary leading-relaxed">
                            {pair.advice}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </section>

          {/* 2. Stunt Coverage Matrix + 3. Pet Pool Gaps (2-column desktop split) */}
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
            {/* Stunt Coverage Matrix */}
            <section className="app-card p-5 space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold flex items-center gap-2">
                    <ShieldCheck className="h-4.5 w-4.5 text-amber-500" />
                    全队特技覆盖矩阵
                  </h2>
                  <p className="text-xs app-muted mt-0.5">{currentReport.stuntCoverage.summaryText}</p>
                </div>
                <div className="text-right shrink-0">
                  <div className="text-lg font-bold text-amber-600 dark:text-amber-400 tabular-nums">
                    {Math.round(currentReport.stuntCoverage.overallCoveragePercent)}%
                  </div>
                  <div className="text-[10px] app-muted">必备覆盖率</div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {currentReport.stuntCoverage.items.map((item) => {
                  const isOk = item.status === 'ok';
                  const noAngry = item.status === 'no_angry_belt';
                  return (
                    <div
                      key={item.stunt}
                      className={`p-3 rounded-lg border ${
                        isOk
                          ? 'border-emerald-500/30 bg-emerald-500/5'
                          : noAngry
                            ? 'border-amber-500/35 bg-amber-500/5'
                            : 'border-red-500/35 bg-red-500/5'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold">{item.stunt}</span>
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold">
                          {isOk ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-500" />
                          ) : noAngry ? (
                            <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />
                          ) : (
                            <XCircle className="h-3.5 w-3.5 text-red-500" />
                          )}
                          <span>
                            {item.actualCount}/{item.requiredCount}
                          </span>
                        </span>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center gap-1 text-[11px]">
                        {item.holders.length > 0 ? (
                          item.holders.map((h) => (
                            <span
                              key={h}
                              className="px-1.5 py-0.5 rounded bg-slate-500/15 font-medium"
                            >
                              {h}
                            </span>
                          ))
                        ) : (
                          <span className="text-red-500 dark:text-red-400">全队缺失</span>
                        )}
                      </div>

                      {item.holders.length > 0 && (
                        <div className="mt-1.5 text-[10px]">
                          {item.hasAngryBeltHolder ? (
                            <span className="text-emerald-600 dark:text-emerald-400">✓ 持有者已配愤怒腰带</span>
                          ) : (
                            <span className="text-amber-600 dark:text-amber-400 font-medium">
                              ⚠ 持有者缺少愤怒腰带（大特技释放门槛高）
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>

            {/* Pet Pool Report */}
            <section className="app-card p-5 space-y-4">
              <div>
                <h2 className="text-base font-bold flex items-center gap-2">
                  <PawPrint className="h-4.5 w-4.5 text-purple-500" />
                  召唤灵池缺口清单
                </h2>
                <p className="text-xs app-muted mt-0.5">{currentReport.petPool.summaryText}</p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {currentReport.petPool.buckets.map((bucket) => {
                  const shortage = bucket.status === 'shortage';
                  return (
                    <div
                      key={bucket.roleTag}
                      className={`p-3 rounded-lg border ${
                        shortage
                          ? 'border-red-500/35 bg-red-500/5'
                          : 'border-emerald-500/25 bg-emerald-500/5'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold">{bucket.label}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                            shortage
                              ? 'bg-red-500/15 text-red-600 dark:text-red-300'
                              : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          }`}
                        >
                          {bucket.actualCount}/{bucket.targetCount} · {shortage ? '缺口' : '达标'}
                        </span>
                      </div>

                      <div className="mt-2 space-y-1">
                        {bucket.pets.length === 0 ? (
                          <div className="text-[11px] app-muted">暂无此类召唤灵</div>
                        ) : (
                          bucket.pets.slice(0, 4).map((p, idx) => (
                            <div
                              key={`${p.ownerName}-${p.petName}-${idx}`}
                              className="flex items-center justify-between text-[11px] app-secondary"
                            >
                              <span className="truncate">
                                {p.petName} <span className="app-muted">({p.ownerName})</span>
                              </span>
                              <span className="font-mono text-[10px] app-muted shrink-0">
                                速{p.speed}
                              </span>
                            </div>
                          ))
                        )}
                        {bucket.pets.length > 4 && (
                          <div className="text-[10px] app-muted">+{bucket.pets.length - 4} 只更多</div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Pet Hardware / Empty Equip / Unleveled Neidan Warnings */}
              {petHardwareWarnings.length > 0 && (
                <div className="rounded-lg border border-amber-500/35 bg-amber-500/10 p-3 space-y-1.5">
                  <div className="text-xs font-semibold text-amber-700 dark:text-amber-300 flex items-center gap-1.5">
                    <ShieldAlert className="h-3.5 w-3.5" />
                    低成本宠装 / 内丹漏项排查 ({petHardwareWarnings.length})
                  </div>
                  <div className="space-y-1 max-h-28 overflow-y-auto text-[11px]">
                    {petHardwareWarnings.map((w, idx) => (
                      <div key={idx} className="app-secondary">
                        <strong>{w.owner}</strong> · {w.petName}：{w.issue}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>
          </div>

          {/* Budget Allocation Plan (if budget configured) */}
          {currentReport.budgetAllocationPlan && (
            <section className="app-card p-5 border-amber-500/35 bg-amber-500/5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-sm font-bold flex items-center gap-2 text-amber-700 dark:text-amber-300">
                  <Coins className="h-4 w-4" />
                  预算分配推荐方案（设定预算 {formatCompactWan(currentReport.budgetAllocationPlan.totalBudgetGold)} 金币）
                </h2>
                <div className="text-xs flex items-center gap-3">
                  <span>
                    已规划金币：<strong>{formatCompactWan(currentReport.budgetAllocationPlan.allocatedGold)} 金</strong>
                  </span>
                  <span>
                    利用闲置银币：<strong>{formatCompactWan(currentReport.budgetAllocationPlan.idleSilverUsed)} 银</strong>
                  </span>
                </div>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {currentReport.budgetAllocationPlan.items.map((item, idx) => (
                  <RecommendationCard key={item.id} rec={item} rank={idx + 1} />
                ))}
              </div>
            </section>
          )}

          {/* 4. Top Lowest-Cost Upgrade Recommendations */}
          <section className="app-card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-bold flex items-center gap-2">
                  <Sparkles className="h-4.5 w-4.5 text-emerald-500" />
                  最低成本提升 Top 优先级榜单
                </h2>
                <p className="text-xs app-muted mt-0.5">
                  基于双槽宝石不等级边际成本、修炼缺口与全队短板按 ROI 降序排列
                </p>
              </div>

              <div className="inline-flex rounded-lg p-1 app-panel">
                {(
                  [
                    { id: 'silver_only', label: '零金币·纯银币立升' },
                    { id: 'gold_roi', label: '高性价比金币方案' },
                    { id: 'all', label: `全部 (${currentReport.topRecommendations.length})` },
                  ] as Array<{ id: RecFilterTab; label: string }>
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setRecFilter(tab.id)}
                    className={`px-3 py-1 rounded-md text-xs font-medium transition-colors ${
                      recFilter === tab.id
                        ? 'bg-blue-600 text-white shadow-sm'
                        : 'app-secondary hover:text-current'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>
            </div>

            {filteredRecommendations.length === 0 ? (
              <div className="app-panel p-6 text-center text-xs app-muted">
                当前筛选条件下暂无建议条目，可切换至「全部」查看完整榜单。
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {filteredRecommendations.map((rec, idx) => (
                  <RecommendationCard key={rec.id} rec={rec} rank={idx + 1} />
                ))}
              </div>
            )}
          </section>
        </div>
      ) : (
        squadMembers.length > 0 && (
          <div className="app-card p-8 text-center space-y-3 border-dashed">
            <Activity className="h-8 w-8 text-blue-500 mx-auto" />
            <div className="text-sm font-semibold">队伍成员已就绪，点击运行客观数值诊断</div>
            <p className="text-xs app-muted max-w-lg mx-auto">
              确定性数值引擎将即时计算全队配速防乱敏链条、特技与愤怒腰带矩阵、召唤灵池缺口，以及按 ROI 排序的纯银币 / 低金币提升清单。
            </p>
            <button
              type="button"
              disabled={analyzing || !isElectron}
              onClick={() => void handleRunAnalysis()}
              className="app-btn-gold"
            >
              {analyzing ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
              立即运行全队客观诊断
            </button>
          </div>
        )
      )}
    </div>
  );
}
