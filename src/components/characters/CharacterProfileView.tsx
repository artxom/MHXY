import { useMemo, useState } from 'react';
import {
  Activity,
  Award,
  Coins,
  Compass,
  Flame,
  Gem,
  Loader2,
  PawPrint,
  Play,
  Shield,
  Sparkles,
  Star,
  Trash2,
  Wand2,
} from 'lucide-react';
import type {
  CharacterPreCheckReport,
  CharacterRecord,
  EquipmentItem,
  PlayGoal,
  RoleArchetype,
} from '@shared/types';
import { useApp } from '@/store/AppContext';
import { formatError, getMhxyApi } from '@/store/api';
import {
  GOAL_OPTIONS,
  PET_ROLE_LABELS,
  ROLE_BADGE_CLASS,
  ROLE_LABELS,
  SIXIANG_LABELS,
  SLOT_LABELS,
  SLOT_ORDER,
  formatCompactWan,
  formatCurrencyBreakdown,
  formatDateShort,
  formatRmb,
  getBracketLabel,
} from '@/store/format';
import { RecommendationCard } from '@/components/RecommendationCard';

interface CharacterProfileViewProps {
  character: CharacterRecord;
}

function renderStatMap(stats?: Record<string, number>, colorClass = '') {
  if (!stats) return null;
  const entries = Object.entries(stats).filter(([, v]) => v !== 0 && v !== undefined);
  if (entries.length === 0) return null;
  return (
    <div className="flex flex-wrap gap-1.5">
      {entries.map(([k, v]) => (
        <span key={k} className={`text-[11px] font-medium tabular-nums ${colorClass}`}>
          {k} {v > 0 ? `+${v}` : v}
        </span>
      ))}
    </div>
  );
}

function EquipmentCard({ eq }: { eq: EquipmentItem }) {
  const [slot1, slot2] = eq.gems;
  const isAsymmetric =
    slot1.level !== slot2.level && (slot1.level > 0 || slot2.level > 0);

  return (
    <div className="app-panel p-3.5 space-y-2.5 flex flex-col justify-between">
      <div className="space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-blue-500/15 text-blue-600 dark:text-blue-300">
                {SLOT_LABELS[eq.slot] ?? eq.slot}
              </span>
              <span className="text-xs font-bold truncate">{eq.name}</span>
              <span className="text-[11px] app-muted">{eq.level}级</span>
              {eq.isSimple && (
                <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-cyan-500/15 text-cyan-600 dark:text-cyan-300">
                  简易
                </span>
              )}
              {eq.hasAngry && (
                <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-red-500/15 text-red-600 dark:text-red-300">
                  愤怒
                </span>
              )}
            </div>
          </div>
          {eq.score !== undefined && eq.score > 0 && (
            <span className="text-[11px] font-mono app-muted shrink-0">评分 {eq.score}</span>
          )}
        </div>

        {/* Stunts & Special Effects */}
        {(eq.stunts.length > 0 || eq.specialEffects.length > 0) && (
          <div className="flex flex-wrap gap-1">
            {eq.stunts.map((st) => (
              <span
                key={st}
                className="px-2 py-0.5 rounded text-[11px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30"
              >
                特技：{st}
              </span>
            ))}
            {eq.specialEffects.map((ef) => (
              <span
                key={ef}
                className="px-2 py-0.5 rounded text-[11px] font-medium bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border border-indigo-500/25"
              >
                特效：{ef}
              </span>
            ))}
          </div>
        )}

        {/* Base / Green / Melt Stats */}
        <div className="space-y-1 text-xs">
          {Object.keys(eq.baseStats ?? {}).length > 0 && (
            <div className="flex items-start gap-1.5">
              <span className="text-[10px] app-muted shrink-0 mt-0.5">白字</span>
              {renderStatMap(eq.baseStats)}
            </div>
          )}
          {eq.greenStats && Object.keys(eq.greenStats).length > 0 && (
            <div className="flex items-start gap-1.5">
              <span className="text-[10px] text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5">绿字</span>
              {renderStatMap(eq.greenStats, 'text-emerald-600 dark:text-emerald-400')}
            </div>
          )}
          {eq.meltStats && Object.keys(eq.meltStats).length > 0 && (
            <div className="flex items-start gap-1.5">
              <span className="text-[10px] text-amber-600 dark:text-amber-400 shrink-0 mt-0.5">熔炼</span>
              {renderStatMap(eq.meltStats, 'text-amber-600 dark:text-amber-400')}
            </div>
          )}
        </div>
      </div>

      {/* Dual Independent Gem Slots + Qiling */}
      <div className="pt-2 border-t space-y-2" style={{ borderColor: 'var(--app-border)' }}>
        <div className="flex items-center justify-between text-[10px] app-muted">
          <span className="inline-flex items-center gap-1 font-semibold">
            <Gem className="h-3 w-3 text-blue-400" />
            双独立宝石槽
          </span>
          {isAsymmetric && (
            <span className="text-emerald-600 dark:text-emerald-400 font-semibold">
              不等级槽位（低级槽性价比更高）
            </span>
          )}
        </div>
        <div className="grid grid-cols-2 gap-1.5">
          {[slot1, slot2].map((g) => (
            <div
              key={g.slotIndex}
              className="rounded-md px-2 py-1.5 border text-[11px] flex items-center justify-between gap-1"
              style={{
                backgroundColor: 'var(--app-surface)',
                borderColor: 'var(--app-border)',
              }}
            >
              <span className="truncate font-medium">
                {g.level > 0 && g.gemType ? `${g.level}级${g.gemType}` : `槽${g.slotIndex} 空`}
              </span>
              {g.statName && g.statValue ? (
                <span className="text-[10px] app-muted shrink-0">
                  +{g.statValue}
                </span>
              ) : null}
            </div>
          ))}
        </div>

        {eq.qiling && (eq.qiling.setName || eq.qiling.rawText || (eq.qiling.stats && Object.keys(eq.qiling.stats).length > 0)) && (
          <div className="text-[11px] rounded px-2 py-1 bg-purple-500/10 border border-purple-500/25 text-purple-700 dark:text-purple-300">
            <span className="font-semibold">
              器灵{eq.qiling.setName ? ` · ${eq.qiling.setName}` : ''}
              {eq.qiling.pieceCount ? `(${eq.qiling.pieceCount}件)` : ''}
              {eq.qiling.level ? ` Lv.${eq.qiling.level}` : ''}：
            </span>
            {eq.qiling.stats && Object.keys(eq.qiling.stats).length > 0
              ? Object.entries(eq.qiling.stats)
                  .map(([k, v]) => `${k}+${v}`)
                  .join(' / ')
              : eq.qiling.rawText}
          </div>
        )}
      </div>
    </div>
  );
}

export function CharacterProfileView({ character }: CharacterProfileViewProps) {
  const {
    isElectron,
    squads,
    activeSquad,
    refreshCharacters,
    refreshSquads,
    notify,
  } = useApp();

  const snap = character.latestSnapshot;
  const [schemeIdx, setSchemeIdx] = useState(() => {
    const activeIdx = snap?.attributeSchemes?.findIndex((s) => s.active) ?? -1;
    return activeIdx >= 0 ? activeIdx : 0;
  });
  const [showBackupEquips, setShowBackupEquips] = useState(false);

  const [goalForCheck, setGoalForCheck] = useState<PlayGoal>(activeSquad?.goal ?? 'pve_hard');
  const [checking, setChecking] = useState(false);
  const [checkReports, setCheckReports] = useState<Record<string, CharacterPreCheckReport>>({});

  const [editingMeta, setEditingMeta] = useState(false);
  const [aliasInput, setAliasInput] = useState(character.alias ?? '');
  const [roleOverride, setRoleOverride] = useState<RoleArchetype | ''>(character.roleOverride ?? '');
  const [squadIdInput, setSquadIdInput] = useState<string>(character.squadId ?? '');
  const [isCandidateInput, setIsCandidateInput] = useState(character.isCandidate);
  const [savingMeta, setSavingMeta] = useState(false);

  const report = checkReports[character.id] ?? null;

  const activePanel = useMemo(() => {
    if (!snap) return null;
    if (snap.attributeSchemes && snap.attributeSchemes.length > 0) {
      return snap.attributeSchemes[schemeIdx]?.stats ?? snap.panel;
    }
    return snap.panel;
  }, [snap, schemeIdx]);

  const sortedEquips = useMemo(() => {
    if (!snap) return { equipped: [] as EquipmentItem[], backup: [] as EquipmentItem[] };
    const order = (s: EquipmentItem['slot']) => {
      const idx = SLOT_ORDER.indexOf(s);
      return idx === -1 ? 99 : idx;
    };
    const equipped = snap.equipments
      .filter((e) => e.equipped)
      .sort((a, b) => order(a.slot) - order(b.slot));
    const backup = snap.equipments
      .filter((e) => !e.equipped)
      .sort((a, b) => order(a.slot) - order(b.slot));
    return { equipped, backup };
  }, [snap]);

  if (!snap || !activePanel) {
    return (
      <div className="app-card p-8 text-center text-sm app-muted">
        该角色暂无快照数据，请先前往「藏宝阁导入」补充数据。
      </div>
    );
  }

  const effectiveRole = character.roleOverride ?? snap.basic.role;

  const handleRunPreCheck = async () => {
    const api = getMhxyApi();
    if (!api) return;
    setChecking(true);
    try {
      const res = await api.engine.analyzeCharacter({
        characterId: character.id,
        snapshotId: snap.id,
        bracket: snap.basic.bracket,
        goal: goalForCheck,
      });
      setCheckReports((prev) => ({ ...prev, [character.id]: res }));
      notify('success', `「${character.alias || snap.basic.name}」单号体检完成`);
    } catch (err) {
      notify('error', '单号客观体检失败', formatError(err));
    } finally {
      setChecking(false);
    }
  };

  const openMetaEditor = () => {
    setAliasInput(character.alias ?? '');
    setRoleOverride(character.roleOverride ?? '');
    setSquadIdInput(character.squadId ?? '');
    setIsCandidateInput(character.isCandidate);
    setEditingMeta(true);
  };

  const handleSaveMeta = async () => {
    const api = getMhxyApi();
    if (!api) return;
    setSavingMeta(true);
    try {
      await api.character.update({
        id: character.id,
        alias: aliasInput.trim() || undefined,
        roleOverride: roleOverride || null,
        squadId: squadIdInput || null,
        isCandidate: isCandidateInput,
      });
      await Promise.all([refreshCharacters(), refreshSquads()]);
      setEditingMeta(false);
      notify('success', '已更新角色归属与标签');
    } catch (err) {
      notify('error', '更新角色失败', formatError(err));
    } finally {
      setSavingMeta(false);
    }
  };

  const handleDeleteCharacter = async () => {
    const api = getMhxyApi();
    if (!api) return;
    if (!window.confirm(`确认删除角色「${character.alias || snap.basic.name}」及其所有历史快照吗？`)) {
      return;
    }
    try {
      await api.character.delete(character.id);
      await Promise.all([refreshCharacters(), refreshSquads()]);
      notify('success', '已删除角色档案');
    } catch (err) {
      notify('error', '删除角色失败', formatError(err));
    }
  };

  const cultTracks = [
    { label: '人物攻法修炼', value: snap.cultivation.character.attack, group: 'char' },
    { label: '人物物防修炼', value: snap.cultivation.character.physDef, group: 'char' },
    { label: '人物法防修炼', value: snap.cultivation.character.magicDef, group: 'char' },
    { label: '人物抗封修炼', value: snap.cultivation.character.antiSeal, group: 'char' },
    { label: '宠物攻法修炼', value: snap.cultivation.pet.attack, group: 'pet' },
    { label: '宠物物防修炼', value: snap.cultivation.pet.physDef, group: 'pet' },
    { label: '宠物法防修炼', value: snap.cultivation.pet.magicDef, group: 'pet' },
    { label: '宠物抗封修炼', value: snap.cultivation.pet.antiSeal, group: 'pet' },
  ];

  return (
    <div className="space-y-5">
      {/* Header Identity & Quick Meta Actions */}
      <div className="app-card p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold">
                {character.alias && character.alias !== snap.basic.name
                  ? `${character.alias} (${snap.basic.name})`
                  : snap.basic.name}
              </h2>
              <span className={`px-2 py-0.5 rounded-full text-xs font-semibold border ${ROLE_BADGE_CLASS[effectiveRole]}`}>
                {snap.basic.sect} · {ROLE_LABELS[effectiveRole]}
              </span>
              <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-slate-500/15">
                {snap.basic.level}级 · {getBracketLabel(snap.basic.bracket)}
              </span>
              {character.isCandidate && (
                <span className="px-2 py-0.5 rounded-full text-xs font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                  藏宝阁候选号
                </span>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs app-muted">
              <span>区服：{snap.basic.serverName || snap.basic.serverId}</span>
              <span>评分：<strong className="text-current">{snap.basic.score.toLocaleString('zh-CN')}</strong></span>
              {snap.basic.priceRmb > 0 && (
                <span>售价：<strong className="text-amber-600 dark:text-amber-400">{formatRmb(snap.basic.priceRmb)}</strong></span>
              )}
              <span>快照采集：{formatDateShort(snap.capturedAt)}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={goalForCheck}
              onChange={(e) => setGoalForCheck(e.target.value as PlayGoal)}
              className="app-input py-1.5 text-xs"
            >
              {GOAL_OPTIONS.map((g) => (
                <option key={g.value} value={g.value}>
                  体检目标：{g.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={checking || !isElectron}
              onClick={() => void handleRunPreCheck()}
              className="app-btn-gold text-xs py-1.5"
            >
              {checking ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              单号客观体检
            </button>
            <button
              type="button"
              onClick={editingMeta ? () => setEditingMeta(false) : openMetaEditor}
              className="app-btn-secondary text-xs"
            >
              管理归属
            </button>
            <button
              type="button"
              disabled={!isElectron}
              onClick={() => void handleDeleteCharacter()}
              className="app-btn-danger px-2.5 text-xs"
              title="删除此角色"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Inline Metadata Editor */}
        {editingMeta && (
          <div className="app-panel p-3.5 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
            <div>
              <label className="block text-[11px] app-muted mb-1">自定义别称</label>
              <input
                type="text"
                value={aliasInput}
                onChange={(e) => setAliasInput(e.target.value)}
                placeholder={snap.basic.name}
                className="app-input w-full text-xs py-1.5"
              />
            </div>
            <div>
              <label className="block text-[11px] app-muted mb-1">定位覆写</label>
              <select
                value={roleOverride}
                onChange={(e) => setRoleOverride(e.target.value as RoleArchetype | '')}
                className="app-input w-full text-xs py-1.5"
              >
                <option value="">自动识别 ({ROLE_LABELS[snap.basic.role]})</option>
                <option value="seal">封系</option>
                <option value="support">辅助</option>
                <option value="physical">物理</option>
                <option value="magic">法系</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] app-muted mb-1">归属队伍</label>
              <select
                value={squadIdInput}
                onChange={(e) => setSquadIdInput(e.target.value)}
                className="app-input w-full text-xs py-1.5"
              >
                <option value="">不归属任何队伍</option>
                {squads.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center justify-between gap-2">
              <label className="inline-flex items-center gap-1.5 text-xs cursor-pointer">
                <input
                  type="checkbox"
                  checked={isCandidateInput}
                  onChange={(e) => setIsCandidateInput(e.target.checked)}
                />
                藏宝阁候选号
              </label>
              <button
                type="button"
                disabled={savingMeta}
                onClick={() => void handleSaveMeta()}
                className="app-btn-primary text-xs py-1.5 px-3"
              >
                保存
              </button>
            </div>
          </div>
        )}

        {/* Currency Bar */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs">
          <div className="app-panel px-3 py-2">
            <div className="text-[10px] app-muted flex items-center gap-1">
              <Coins className="h-3 w-3 text-amber-500" /> 金币
            </div>
            <div className="text-sm font-bold text-amber-600 dark:text-amber-400 tabular-nums mt-0.5">
              {formatCompactWan(snap.currency.gold)}
            </div>
          </div>
          <div className="app-panel px-3 py-2">
            <div className="text-[10px] app-muted">银币</div>
            <div className="text-sm font-bold tabular-nums mt-0.5">
              {formatCompactWan(snap.currency.silver)}
            </div>
          </div>
          <div className="app-panel px-3 py-2">
            <div className="text-[10px] app-muted">仙玉</div>
            <div className="text-sm font-semibold tabular-nums mt-0.5">
              {(snap.currency.xianyu ?? 0).toLocaleString('zh-CN')}
            </div>
          </div>
          <div className="app-panel px-3 py-2">
            <div className="text-[10px] app-muted">帮贡</div>
            <div className="text-sm font-semibold tabular-nums mt-0.5">
              {(snap.currency.bangGong ?? 0).toLocaleString('zh-CN')}
            </div>
          </div>
          <div className="app-panel px-3 py-2">
            <div className="text-[10px] app-muted">武勋</div>
            <div className="text-sm font-semibold tabular-nums mt-0.5">
              {(snap.currency.wuXun ?? 0).toLocaleString('zh-CN')}
            </div>
          </div>
          <div className="app-panel px-3 py-2">
            <div className="text-[10px] app-muted">可用经验</div>
            <div className="text-sm font-semibold tabular-nums mt-0.5">
              {formatCompactWan(snap.currency.jingYan ?? 0)}
            </div>
          </div>
        </div>
      </div>

      {/* Single-Character Objective Pre-Check & Lowest-Cost Recommendations */}
      {report && (
        <section className="app-card p-5 border-amber-500/40 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-base font-bold flex items-center gap-2">
              <Activity className="h-4.5 w-4.5 text-amber-500" />
              单号客观体检 & 最低成本提升清单
            </h3>
            <span className="text-xs app-muted">
              宝石上限 Lv.{report.gemAudit.cap} · 当前已镶嵌总段数 {report.gemAudit.totalEquippedGemLevels} 段
            </span>
          </div>

          {/* Benchmark Comparison Grid */}
          {report.benchmarkComparison.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              {report.benchmarkComparison.map((bm) => {
                const statusColor =
                  bm.status === 'excellent'
                    ? 'border-emerald-500/35 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300'
                    : bm.status === 'pass'
                      ? 'border-blue-500/30 bg-blue-500/5 text-blue-600 dark:text-blue-300'
                      : 'border-red-500/35 bg-red-500/5 text-red-600 dark:text-red-300';
                return (
                  <div key={bm.stat} className={`rounded-lg border p-2.5 ${statusColor}`}>
                    <div className="text-[11px] font-semibold">{bm.label}</div>
                    <div className="text-base font-bold tabular-nums mt-0.5">
                      {bm.actual.toLocaleString('zh-CN')}
                    </div>
                    <div className="text-[10px] opacity-80 mt-0.5 tabular-nums">
                      达标 {bm.targetMin} / 优秀 {bm.targetGood}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Gem Upgrade Opportunities */}
          {report.gemAudit.asymmetricOpportunities.length > 0 && (
            <div className="app-panel p-3.5 space-y-2">
              <div className="text-xs font-semibold flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
                <Gem className="h-3.5 w-3.5" />
                可升级宝石孔位 ({report.gemAudit.asymmetricOpportunities.length})
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-xs">
                {report.gemAudit.asymmetricOpportunities.map((op, i) => {
                  const isAsymmetric = op.slot1.level !== op.slot2.level;
                  return (
                    <div
                      key={i}
                      className="rounded-lg border p-2.5 flex items-center justify-between gap-2"
                      style={{ backgroundColor: 'var(--app-surface)', borderColor: 'var(--app-border)' }}
                    >
                      <div>
                        <div className="font-semibold flex items-center gap-1.5 flex-wrap">
                          <span>
                            {SLOT_LABELS[op.slot]} · 槽{op.recommendedSlotIndex} 升至 {op.nextLevel}级
                          </span>
                          {isAsymmetric && (
                            <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                              不对称捡漏
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] app-muted">
                          当前：{op.slot1.level}级{op.slot1.gemType ?? '空'} + {op.slot2.level}级{op.slot2.gemType ?? '空'} → {op.statGainText}
                        </div>
                      </div>
                      <div className="text-right text-[11px] font-semibold text-amber-600 dark:text-amber-400 shrink-0">
                        {formatCurrencyBreakdown(op.cost)}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* System Audit Notes */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 text-[11px]">
            {[
              { label: '器灵', text: report.systemAudit.qilingNote },
              { label: '星盘/星印', text: report.systemAudit.starChartNote },
              { label: '轮回令', text: report.systemAudit.lunhuiNote },
              { label: '潜能果', text: report.systemAudit.potentialsNote },
              { label: '经脉', text: report.systemAudit.meridiansNote },
            ].map((item) => (
              <div key={item.label} className="app-panel p-2.5">
                <div className="font-semibold app-secondary">{item.label}</div>
                <div className="app-muted mt-1 leading-relaxed">{item.text}</div>
              </div>
            ))}
          </div>

          {/* Recommendations */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {report.recommendations.map((rec, idx) => (
              <RecommendationCard key={rec.id} rec={rec} rank={idx + 1} />
            ))}
          </div>
        </section>
      )}

      {/* Combat Panel & 5-Point Allocation */}
      <section className="app-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-bold flex items-center gap-2">
            <Shield className="h-4 w-4 text-blue-500" />
            战斗面板与五维加点
          </h3>
          {snap.attributeSchemes && snap.attributeSchemes.length > 1 && (
            <div className="inline-flex gap-1 app-panel p-1">
              {snap.attributeSchemes.map((sc, idx) => (
                <button
                  key={`${sc.name}-${idx}`}
                  type="button"
                  onClick={() => setSchemeIdx(idx)}
                  className={`px-2.5 py-1 rounded text-xs font-medium ${
                    schemeIdx === idx ? 'bg-blue-600 text-white' : 'app-secondary'
                  }`}
                >
                  {sc.name}
                  {sc.active ? ' (当前)' : ''}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* 5-point base attributes */}
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-xs">
          {[
            { label: '体质', val: activePanel.constitution },
            { label: '魔力', val: activePanel.magic },
            { label: '力量', val: activePanel.strength },
            { label: '耐力', val: activePanel.endurance },
            { label: '敏捷', val: activePanel.agility },
            { label: '潜力点', val: activePanel.unassignedPoints },
          ].map((attr) => (
            <div key={attr.label} className="app-panel px-3 py-2 flex items-center justify-between">
              <span className="app-muted">{attr.label}</span>
              <span className="font-bold tabular-nums">{attr.val ?? '—'}</span>
            </div>
          ))}
        </div>

        {/* Full Combat & Advanced Stats */}
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2 text-xs">
          {[
            { label: '气血', val: activePanel.hp },
            { label: '魔法', val: activePanel.mp },
            { label: '物理伤害', val: activePanel.physAtk },
            { label: '物理防御', val: activePanel.physDef },
            { label: '法术伤害', val: activePanel.magicAtk },
            { label: '法术防御', val: activePanel.magicDef },
            { label: '速度', val: activePanel.speed, accent: true },
            { label: '治疗强度', val: activePanel.healPower },
            { label: '封印命中', val: activePanel.sealHit },
            { label: '抵抗封印', val: activePanel.sealResist },
            { label: '物理暴击', val: activePanel.physCrit },
            { label: '法术暴击', val: activePanel.magicCrit },
            { label: '物理抗暴', val: activePanel.physCritResist },
            { label: '法术抗暴', val: activePanel.magicCritResist },
          ].map((st) => (
            <div key={st.label} className="app-panel px-3 py-2">
              <div className="text-[10px] app-muted">{st.label}</div>
              <div
                className={`text-sm font-bold tabular-nums mt-0.5 ${
                  st.accent ? 'text-cyan-600 dark:text-cyan-400' : ''
                }`}
              >
                {st.val !== undefined ? st.val.toLocaleString('zh-CN') : '—'}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Equipments (6+ pieces with dual gem slots) & Qiling Summary */}
      <section className="app-card p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold flex items-center gap-2">
              <Gem className="h-4 w-4 text-blue-500" />
              装备面板与双槽宝石 (穿戴 {sortedEquips.equipped.length} 件)
            </h3>
            <div className="text-xs app-muted mt-0.5">
              器灵套装：
              <strong className="text-purple-600 dark:text-purple-300">
                {snap.qiling.activeSetName
                  ? `${snap.qiling.activeSetName} (${snap.qiling.activePieceCount}件套)`
                  : '未激活套装'}
              </strong>
              {snap.qiling.pieces.length > 0 && ` · 共收录 ${snap.qiling.pieces.length} 件器灵`}
            </div>
          </div>

          {sortedEquips.backup.length > 0 && (
            <button
              type="button"
              onClick={() => setShowBackupEquips((v) => !v)}
              className="app-btn-secondary text-xs"
            >
              {showBackupEquips ? '隐藏' : '查看'}背包/备用装备 ({sortedEquips.backup.length})
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {sortedEquips.equipped.map((eq) => (
            <EquipmentCard key={eq.id} eq={eq} />
          ))}
        </div>

        {showBackupEquips && sortedEquips.backup.length > 0 && (
          <div className="pt-3 border-t space-y-2.5" style={{ borderColor: 'var(--app-border)' }}>
            <div className="text-xs font-semibold app-muted">背包 / 仓库备用装备</div>
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
              {sortedEquips.backup.map((eq) => (
                <EquipmentCard key={eq.id} eq={eq} />
              ))}
            </div>
          </div>
        )}
      </section>

      {/* Lunhui (6 slots) + StarChart / Xingyin */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        {/* Lunhui */}
        <section className="app-card p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold flex items-center gap-2">
              <Compass className="h-4 w-4 text-emerald-500" />
              轮回令 ({snap.lunhui.filter((lh) => lh.equipped !== false).length}/6 槽
              {snap.lunhui.some((lh) => lh.equipped === false)
                ? ` · 备用 ${snap.lunhui.filter((lh) => lh.equipped === false).length}`
                : ''})
            </h3>
          </div>
          {snap.lunhui.length === 0 ? (
            <div className="app-panel p-4 text-xs app-muted">暂无轮回令数据</div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {snap.lunhui.map((lh) => (
                <div key={lh.id} className="app-panel p-3 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-bold truncate">{lh.name}</span>
                      {lh.equipped === false && (
                        <span className="px-1 py-0.5 rounded text-[10px] bg-slate-500/15 app-muted shrink-0">
                          备用
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] app-muted shrink-0">
                      {lh.grade ? `${lh.grade} · ` : ''}
                      {lh.level !== undefined ? `Lv.${lh.level}` : ''}
                    </span>
                  </div>
                  {renderStatMap(lh.mainStats, 'text-emerald-600 dark:text-emerald-400')}
                  {lh.affixes && lh.affixes.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {lh.affixes.map((a, i) => (
                        <span key={i} className="px-1.5 py-0.5 rounded text-[10px] bg-blue-500/10 text-blue-600 dark:text-blue-300">
                          {a}
                        </span>
                      ))}
                    </div>
                  )}
                  {lh.effect && <div className="text-[11px] app-muted">{lh.effect}</div>}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* Star Chart & Xingyin */}
        <section className="app-card p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-bold flex items-center gap-2">
              <Star className="h-4 w-4 text-amber-500" />
              万象星盘与星印 ({snap.starChart.xingyins.filter((xy) => xy.equipped !== false).length}/4
              {snap.starChart.xingyins.some((xy) => xy.equipped === false)
                ? ` · 备用 ${snap.starChart.xingyins.filter((xy) => xy.equipped === false).length}`
                : ''})
            </h3>
            {snap.starChart.activeSkillName && (
              <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 border border-amber-500/30">
                星盘技能：{snap.starChart.activeSkillName}
              </span>
            )}
          </div>
          {(snap.starChart.activeSkillEffect || snap.starChart.activeBonus) && (
            <div className="app-panel px-3 py-2 text-[11px] app-secondary">
              {snap.starChart.activeSkillEffect} {snap.starChart.activeBonus}
            </div>
          )}
          {snap.starChart.xingyins.length === 0 ? (
            <div className="app-panel p-4 text-xs app-muted">暂无星印数据</div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {snap.starChart.xingyins.map((xy) => (
                <div key={xy.id} className="app-panel p-3 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between gap-1.5">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="px-1.5 py-0.5 rounded text-[10px] bg-slate-500/15 font-medium shrink-0">
                        {xy.shape === 'round' ? '圆印' : xy.shape === 'square' ? '方印' : xy.slot || '星印'}
                      </span>
                      <span className="font-bold truncate">{xy.name}</span>
                      {xy.equipped === false && (
                        <span className="px-1 py-0.5 rounded text-[10px] bg-slate-500/15 app-muted shrink-0">
                          备用
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] app-muted shrink-0">{xy.level}级</span>
                  </div>
                  <div className="text-[11px] font-semibold text-blue-600 dark:text-blue-300">
                    主：{xy.mainStat.name} +{xy.mainStat.value}
                  </div>
                  {xy.extraStats.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 text-[11px] text-emerald-600 dark:text-emerald-400">
                      {xy.extraStats.map((es, idx) => (
                        <span key={idx}>
                          {es.name} +{es.value}
                        </span>
                      ))}
                    </div>
                  )}
                  {xy.specialEffect && (
                    <span className="inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300">
                      特效：{xy.specialEffect}
                    </span>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Fabao (Liangyi Orbs + Sixiang) */}
      <section className="app-card p-5 space-y-3">
        <h3 className="text-sm font-bold flex items-center gap-2">
          <Wand2 className="h-4 w-4 text-purple-500" />
          法宝面板 · 两仪阴阳珠与四象 ({snap.fabao.length})
        </h3>
        {snap.fabao.length === 0 ? (
          <div className="app-panel p-4 text-xs app-muted">暂无法宝数据</div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {snap.fabao.map((fb) => (
              <div key={fb.id} className="app-panel p-3 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold truncate">{fb.name}</span>
                  <span className="font-mono text-[11px] font-semibold shrink-0">
                    Lv.{fb.level}/{fb.maxLevel}
                  </span>
                </div>

                {/* Liangyi Orbs Visual */}
                <div className="flex items-center gap-1.5">
                  {[1, 2, 3].map((slotIdx) => {
                    const orb = fb.orbs.find((o) => o.index === slotIdx);
                    if (!orb) {
                      return (
                        <span
                          key={slotIdx}
                          className="px-2 py-0.5 rounded-full text-[10px] border border-dashed app-muted"
                          style={{ borderColor: 'var(--app-border-strong)' }}
                        >
                          未启
                        </span>
                      );
                    }
                    const isYang = orb.polarity === 'yang';
                    return (
                      <span
                        key={slotIdx}
                        title={orb.desc}
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                          isYang
                            ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/35'
                            : 'bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/35'
                        }`}
                      >
                        {isYang ? '☀ 阳' : '☾ 阴'}
                        {orb.valuePercent ? ` ${orb.valuePercent}%` : ''}
                      </span>
                    );
                  })}
                </div>

                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-medium text-purple-600 dark:text-purple-300">
                    {SIXIANG_LABELS[fb.sixiang] ?? fb.sixiang}
                  </span>
                  <span className="app-muted">{fb.category === 'passive' ? '被动' : '主动'}</span>
                </div>
                {fb.sixiangEffect && (
                  <div className="text-[10px] app-muted line-clamp-2">{fb.sixiangEffect}</div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Cultivation (8 progress bars) + Meridians & Potentials */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
        <section className="app-card p-5 xl:col-span-7 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold flex items-center gap-2">
              <Flame className="h-4 w-4 text-orange-500" />
              攻防修炼 (8项进度 · 上限 Lv.{snap.cultivation.maxCap})
            </h3>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {cultTracks.map((tr) => {
              const cap = Math.max(1, snap.cultivation.maxCap);
              const pct = Math.min(100, Math.round((tr.value / cap) * 100));
              const isFull = tr.value >= cap;
              return (
                <div key={tr.label} className="app-panel p-2.5 space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium">{tr.label}</span>
                    <span className={`font-mono font-bold ${isFull ? 'text-emerald-500' : 'text-amber-500'}`}>
                      {tr.value} / {cap}
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-500/15 overflow-hidden">
                    <div
                      className={`h-full rounded-full ${
                        isFull
                          ? 'bg-emerald-500'
                          : tr.group === 'char'
                            ? 'bg-blue-500'
                            : 'bg-purple-500'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          {((snap.cultivation.schoolSkills && snap.cultivation.schoolSkills.length > 0) ||
            (snap.cultivation.assistSkills && snap.cultivation.assistSkills.length > 0)) && (
            <div className="pt-2 border-t grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-[11px]" style={{ borderColor: 'var(--app-border)' }}>
              {snap.cultivation.schoolSkills && snap.cultivation.schoolSkills.length > 0 && (
                <div>
                  <div className="app-muted font-semibold mb-1">门派技能</div>
                  <div className="flex flex-wrap gap-1">
                    {snap.cultivation.schoolSkills.map((sk) => (
                      <span key={sk.name} className="px-1.5 py-0.5 rounded bg-blue-500/10 text-blue-600 dark:text-blue-300">
                        {sk.name} {sk.level}级
                      </span>
                    ))}
                  </div>
                </div>
              )}
              {snap.cultivation.assistSkills && snap.cultivation.assistSkills.length > 0 && (
                <div>
                  <div className="app-muted font-semibold mb-1">帮派辅助技能</div>
                  <div className="flex flex-wrap gap-1">
                    {snap.cultivation.assistSkills.map((sk) => (
                      <span key={sk.name} className="px-1.5 py-0.5 rounded bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
                        {sk.name} {sk.level}级
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </section>

        <section className="app-card p-5 xl:col-span-5 space-y-3">
          <h3 className="text-sm font-bold flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-cyan-500" />
            经脉与潜能果
          </h3>

          <div className="app-panel p-3.5 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold">奇经八脉</span>
              <span className="font-mono font-bold text-blue-500">
                {snap.meridians.unlockedNodes} / {snap.meridians.totalNodes} 节点
              </span>
            </div>
            {snap.meridians.activeRoute && (
              <div className="text-[11px] app-secondary">当前流派：{snap.meridians.activeRoute}</div>
            )}
            {snap.meridians.embeddedCrystals && snap.meridians.embeddedCrystals.length > 0 && (
              <div className="flex flex-wrap gap-1 pt-1">
                {snap.meridians.embeddedCrystals.map((c, i) => (
                  <span key={i} className="px-1.5 py-0.5 rounded text-[10px] bg-cyan-500/15 text-cyan-700 dark:text-cyan-300">
                    {c.node} · {c.quality} ({c.stat})
                  </span>
                ))}
              </div>
            )}
          </div>

          <div className="app-panel p-3.5 space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="font-semibold">潜能果</span>
              <span className="font-mono font-bold text-emerald-500">
                {snap.potentials.totalFruits} / {snap.potentials.maxCap} 颗
              </span>
            </div>
            {snap.potentials.patterns.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {snap.potentials.patterns.map((p, i) => (
                  <span key={i} className="px-1.5 py-0.5 rounded text-[10px] bg-amber-500/15 text-amber-700 dark:text-amber-300">
                    {p}
                  </span>
                ))}
              </div>
            )}
            {renderStatMap(snap.potentials.statsBonus, 'text-emerald-600 dark:text-emerald-400')}
          </div>
        </section>
      </div>

      {/* Pets List */}
      <section className="app-card p-5 space-y-4">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold flex items-center gap-2">
            <PawPrint className="h-4 w-4 text-purple-500" />
            召唤灵仓库 ({snap.pets.length} 只)
          </h3>
        </div>

        {snap.pets.length === 0 ? (
          <div className="app-panel p-5 text-center text-xs app-muted">暂无召唤灵数据</div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
            {snap.pets.map((pet) => (
              <div key={pet.id} className="app-panel p-4 space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="text-sm font-bold">{pet.name}</span>
                      <span className="text-xs app-muted">
                        ({pet.species} · {pet.level}级)
                      </span>
                      {pet.inferredRole && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-purple-500/15 text-purple-600 dark:text-purple-300">
                          {PET_ROLE_LABELS[pet.inferredRole] ?? pet.inferredRole}
                        </span>
                      )}
                      {pet.isSpecial && (
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300">
                          神兽/珍兽
                        </span>
                      )}
                    </div>
                  </div>
                  {pet.score !== undefined && (
                    <span className="text-xs font-mono font-bold text-amber-600 dark:text-amber-400 shrink-0">
                      评分 {pet.score}
                    </span>
                  )}
                </div>

                {/* Pet Combat Stats & Aptitudes */}
                <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5 text-[11px]">
                  <div className="rounded px-2 py-1 border" style={{ backgroundColor: 'var(--app-surface)', borderColor: 'var(--app-border)' }}>
                    <span className="app-muted block text-[10px]">气血</span>
                    <strong>{pet.stats.hp}</strong>
                  </div>
                  <div className="rounded px-2 py-1 border" style={{ backgroundColor: 'var(--app-surface)', borderColor: 'var(--app-border)' }}>
                    <span className="app-muted block text-[10px]">物伤</span>
                    <strong>{pet.stats.physAtk}</strong>
                  </div>
                  <div className="rounded px-2 py-1 border" style={{ backgroundColor: 'var(--app-surface)', borderColor: 'var(--app-border)' }}>
                    <span className="app-muted block text-[10px]">法伤</span>
                    <strong>{pet.stats.magicAtk}</strong>
                  </div>
                  <div className="rounded px-2 py-1 border" style={{ backgroundColor: 'var(--app-surface)', borderColor: 'var(--app-border)' }}>
                    <span className="app-muted block text-[10px]">物防</span>
                    <strong>{pet.stats.physDef}</strong>
                  </div>
                  <div className="rounded px-2 py-1 border" style={{ backgroundColor: 'var(--app-surface)', borderColor: 'var(--app-border)' }}>
                    <span className="app-muted block text-[10px]">速度</span>
                    <strong className="text-cyan-600 dark:text-cyan-400">{pet.stats.speed}</strong>
                  </div>
                  <div className="rounded px-2 py-1 border" style={{ backgroundColor: 'var(--app-surface)', borderColor: 'var(--app-border)' }}>
                    <span className="app-muted block text-[10px]">成长</span>
                    <strong className="text-emerald-600 dark:text-emerald-400">{pet.aptitudes.growth.toFixed(3)}</strong>
                  </div>
                </div>

                <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px] app-muted tabular-nums">
                  <span>攻资 {pet.aptitudes.attack}</span>
                  <span>防资 {pet.aptitudes.defense}</span>
                  <span>体资 {pet.aptitudes.hp}</span>
                  <span>法资 {pet.aptitudes.magic}</span>
                  <span>速资 {pet.aptitudes.speed}</span>
                </div>

                {/* Skills Badges */}
                {pet.skills.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {pet.skills.map((sk, idx) => (
                      <span
                        key={`${sk.name}-${idx}`}
                        className={`px-1.5 py-0.5 rounded text-[10px] font-medium border ${
                          sk.isSpecial
                            ? 'bg-red-500/15 text-red-600 dark:text-red-300 border-red-500/35'
                            : sk.isBound
                              ? 'bg-blue-500/15 text-blue-600 dark:text-blue-300 border-blue-500/35'
                              : sk.isAdvanced
                                ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30'
                                : 'bg-slate-500/15 app-secondary border-transparent'
                        }`}
                      >
                        {sk.name}
                        {sk.isBound ? '(认证)' : ''}
                      </span>
                    ))}
                  </div>
                )}

                {/* Neidan (Exclusive + High + Low) */}
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <Award className="h-3.5 w-3.5 text-amber-500 shrink-0" />
                  {pet.exclusiveNeidan && (
                    <span className="px-1.5 py-0.5 rounded bg-purple-500/15 text-purple-700 dark:text-purple-300 font-semibold">
                      专属·{pet.exclusiveNeidan.name} {pet.exclusiveNeidan.level}层
                    </span>
                  )}
                  {pet.neidan.map((nd, idx) => (
                    <span
                      key={`${nd.name}-${idx}`}
                      className={`px-1.5 py-0.5 rounded ${
                        nd.tier === 'high'
                          ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300 font-semibold'
                          : 'bg-slate-500/15 app-secondary'
                      }`}
                    >
                      {nd.name} {nd.level}层
                    </span>
                  ))}
                  {!pet.exclusiveNeidan && pet.neidan.length === 0 && (
                    <span className="app-muted">无内丹记录</span>
                  )}
                </div>

                {/* Pet Equipments & Ornaments */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t text-[11px]" style={{ borderColor: 'var(--app-border)' }}>
                  <div>
                    <div className="app-muted font-medium mb-1">
                      宠物装备 ({pet.equipments.length}/3)
                    </div>
                    {pet.equipments.length === 0 ? (
                      <span className="text-amber-600 dark:text-amber-400">⚠ 空宠装槽</span>
                    ) : (
                      <div className="space-y-0.5">
                        {pet.equipments.map((pe, i) => (
                          <div key={i} className="truncate app-secondary">
                            {pe.name}：{Object.entries(pe.stats).map(([k, v]) => `${k}+${v}`).join(' ')}
                            {pe.setSkill ? ` [${pe.setSkill}]` : ''}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <div>
                    <div className="app-muted font-medium mb-1">
                      坐骑纹饰 ({pet.ornaments.length}) {pet.ornamentSetEffect ? `· ${pet.ornamentSetEffect}` : ''}
                    </div>
                    {pet.ornaments.length === 0 ? (
                      <span className="app-muted">
                        {pet.ornamentSetEffect
                          ? `已激活${pet.ornamentSetEffect}（CBG上架解除坐骑绑定）`
                          : (snap.mounts ?? []).some((m) => (m.ornaments?.length ?? 0) >= 3)
                            ? 'CBG上架解除坐骑绑定（号上已有满纹饰坐骑）'
                            : '暂无纹饰'}
                      </span>
                    ) : (
                      <div className="space-y-0.5">
                        {pet.ornaments.map((orn, i) => (
                          <div key={i} className="truncate app-secondary">
                            {orn.name}：{Object.entries(orn.stats).map(([k, v]) => `${k}+${v}`).join(' ')}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
