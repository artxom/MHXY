import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Flame,
  Loader2,
  Radar,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type {
  SquadSlotNumber,
  StallCategoryName,
  StallMonitorLatestResult,
  StallSellableMatch,
  StallVacancyHit,
} from '@shared/types';
import { getSquadSlotMeta } from '@/assets/squad-backdrops';
import { formatDateTime } from '@/store/format';
import {
  CATEGORY_OPTIONS,
  compactItemNameKey,
  formatCategoryDisplay,
  formatPriceRange,
  normalizeCategoryKey,
} from './previewData';

const ERROR_CODE_LABELS: Record<string, string> = {
  missing_permissions: '缺少 macOS 系统权限',
  window_not_found: '未检测到梦幻西游客户端',
  window_minimized: '游戏窗口不可见或已最小化',
  screen_unrecognized: '游戏界面状态无法识别',
  screen_locked: '系统处于锁屏状态',
  aborted: '已手动终止扫描',
  cancelled: '已手动终止扫描',
  helper_error: 'macOS 辅助组件异常',
};

function formatDuration(seconds: number | undefined | null): string {
  if (seconds === undefined || seconds === null || Number.isNaN(seconds) || seconds <= 0) {
    return '—';
  }
  if (seconds < 60) {
    return `${seconds.toFixed(1)} 秒`;
  }
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return `${mins} 分 ${secs} 秒`;
}

function formatChannelName(channel: string): string {
  if (channel === 'macos') return 'macOS 本地通知';
  if (channel === 'bark') return 'Bark 推送';
  if (channel.startsWith('bark[')) return `Bark ${channel.slice(4)}`;
  return channel;
}

interface VacanciesBoardProps {
  latest: StallMonitorLatestResult | null;
  sellableMatches: StallSellableMatch[];
  controlsDisabled: boolean;
  isScanning: boolean;
  triggeringScan: boolean;
  busyDecrementKey: string | null;
  onScanNow: () => void;
  onDecrementHolder: (
    slot: SquadSlotNumber,
    category: StallCategoryName,
    itemName: string,
  ) => void;
  onSelectSlot: (slot: SquadSlotNumber) => void;
}

export function VacanciesBoard({
  latest,
  sellableMatches,
  controlsDisabled,
  isScanning,
  triggeringScan,
  busyDecrementKey,
  onScanNow,
  onDecrementHolder,
  onSelectSlot,
}: VacanciesBoardProps) {
  const [categoryFilter, setCategoryFilter] = useState<'all' | StallCategoryName>('all');
  const [onlySellable, setOnlySellable] = useState(false);

  const vacancies = latest?.vacancies ?? [];

  // Map normalized (category, itemName) -> sellable match for fast inline badge rendering
  const sellableLookup = useMemo(() => {
    const map = new Map<string, StallSellableMatch>();
    for (const match of sellableMatches) {
      map.set(`${match.category}::${compactItemNameKey(match.itemName)}`, match);
    }
    return map;
  }, [sellableMatches]);

  const getRowSellableMatch = (hit: StallVacancyHit): StallSellableMatch | undefined => {
    const cat = normalizeCategoryKey(hit.category);
    return sellableLookup.get(`${cat}::${compactItemNameKey(hit.itemName)}`);
  };

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const hit of vacancies) {
      const normCat = normalizeCategoryKey(hit.category);
      counts[normCat] = (counts[normCat] ?? 0) + 1;
    }
    return counts;
  }, [vacancies]);

  const effectiveCategoryFilter: 'all' | StallCategoryName =
    categoryFilter !== 'all' && (categoryCounts[categoryFilter] ?? 0) > 0
      ? categoryFilter
      : 'all';

  const groupedVacancies = useMemo(() => {
    const map = new Map<string, StallVacancyHit[]>();
    const canonicalOrder: string[] = ['低级兽诀', '低级内丹', '法宝'];
    for (const hit of vacancies) {
      const normCat = normalizeCategoryKey(hit.category);
      if (effectiveCategoryFilter !== 'all' && normCat !== effectiveCategoryFilter) continue;
      if (onlySellable && !getRowSellableMatch(hit)) continue;
      const list = map.get(normCat) ?? [];
      list.push(hit);
      map.set(normCat, list);
    }
    const orderedKeys = [
      ...canonicalOrder.filter((k) => map.has(k)),
      ...Array.from(map.keys()).filter((k) => !canonicalOrder.includes(k)),
    ];
    return orderedKeys.map((catKey) => ({
      key: catKey,
      displayName: formatCategoryDisplay(catKey),
      items: map.get(catKey) ?? [],
    }));
  }, [vacancies, effectiveCategoryFilter, onlySellable, sellableLookup]);

  return (
    <section className="stall-glass-card p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-amber-500" />
            最新一轮可转金空位看板
          </h2>
          <p className="text-xs app-muted mt-0.5">
            仅展示本服摆摊「1/1 页」且仍有空位（&lt; 8 格）的物品；五开持仓已实时标注。
          </p>
        </div>

        {vacancies.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {/* Filter Pill: 仅看可出货 */}
            <button
              type="button"
              onClick={() => setOnlySellable((prev) => !prev)}
              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border font-semibold transition-colors ${
                onlySellable
                  ? 'border-emerald-500 bg-emerald-500/20 text-emerald-700 dark:text-emerald-300 shadow-sm'
                  : 'stall-glass-panel app-secondary hover:border-emerald-500/50'
              }`}
            >
              <Flame
                className={`h-3 w-3 ${
                  onlySellable ? 'text-amber-500' : 'text-amber-500/80'
                }`}
              />
              仅看可出货 ({sellableMatches.length})
            </button>

            <button
              type="button"
              onClick={() => setCategoryFilter('all')}
              className={`px-2.5 py-1 rounded-lg border font-medium transition-colors ${
                effectiveCategoryFilter === 'all'
                  ? 'border-blue-500 bg-blue-500/15 text-blue-600 dark:text-blue-300'
                  : 'stall-glass-panel app-muted hover:text-current'
              }`}
            >
              全部 ({vacancies.length})
            </button>
            {CATEGORY_OPTIONS.map((opt) => {
              const cnt = categoryCounts[opt.value] ?? 0;
              if (cnt === 0) return null;
              const active = effectiveCategoryFilter === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => setCategoryFilter(opt.value)}
                  className={`px-2.5 py-1 rounded-lg border font-medium transition-colors ${
                    active
                      ? 'border-blue-500 bg-blue-500/15 text-blue-600 dark:text-blue-300'
                      : 'stall-glass-panel app-muted hover:text-current'
                  }`}
                >
                  {opt.label} ({cnt})
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Top Stats Bar */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div className="stall-glass-panel p-3 space-y-1">
          <div className="text-[11px] app-muted">上次扫描时间</div>
          <div className="text-sm font-bold tabular-nums truncate">
            {latest?.scannedAt ? formatDateTime(latest.scannedAt) : '尚未扫描'}
          </div>
        </div>

        <div className="stall-glass-panel p-3 space-y-1">
          <div className="text-[11px] app-muted">扫描耗时</div>
          <div className="text-sm font-bold tabular-nums">
            {formatDuration(latest?.durationSeconds)}
          </div>
        </div>

        <div className="stall-glass-panel p-3 space-y-1">
          <div className="text-[11px] app-muted">总扫描项数</div>
          <div className="text-sm font-bold tabular-nums">
            {latest && latest.status !== 'never_run' ? `${latest.totalScanned} 项` : '—'}
          </div>
        </div>

        <div
          className={`rounded-lg border p-3 space-y-1 ${
            (latest?.vacantCount ?? 0) > 0
              ? 'border-emerald-500/45 bg-gradient-to-br from-emerald-500/15 via-emerald-500/5 to-amber-500/10'
              : 'stall-glass-panel'
          }`}
        >
          <div className="text-[11px] font-medium app-muted flex items-center justify-between gap-1">
            <span>可转金空位数</span>
            {(latest?.newCount ?? 0) > 0 && (
              <span className="px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/40">
                新增 {latest?.newCount}
              </span>
            )}
          </div>
          <div
            className={`text-lg font-extrabold leading-tight tabular-nums ${
              (latest?.vacantCount ?? 0) > 0
                ? 'text-emerald-600 dark:text-emerald-400'
                : ''
            }`}
          >
            {latest && latest.status !== 'never_run' ? latest.vacantCount : '0'}
          </div>
        </div>
      </div>

      {/* Error or Locked Banner */}
      {latest?.status === 'error' && (
        <div className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-600 dark:text-red-300 flex items-start gap-2.5">
          <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
          <div className="space-y-1 min-w-0">
            <div className="font-bold flex flex-wrap items-center gap-2">
              <span>
                上次扫描发生错误
                {latest.errorCode && ERROR_CODE_LABELS[latest.errorCode]
                  ? `：${ERROR_CODE_LABELS[latest.errorCode]}`
                  : ''}
              </span>
              {latest.errorCode && (
                <code className="px-1.5 py-0.5 rounded bg-red-500/15 text-[10px] font-mono">
                  {latest.errorCode}
                </code>
              )}
            </div>
            {latest.errorMessage && (
              <div className="break-words opacity-95">{latest.errorMessage}</div>
            )}
          </div>
        </div>
      )}

      {latest?.status === 'skipped_locked' && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-xs text-amber-700 dark:text-amber-300 flex items-center gap-2.5">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>最近一轮计划扫描因 macOS 锁屏而自动跳过，解锁后下一轮将继续正常运行。</span>
        </div>
      )}

      {/* Last scan notification delivery strip */}
      {latest && latest.notificationResults.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span className="app-muted font-medium">本轮推送记录：</span>
          {latest.notificationResults.map((nr, i) => (
            <span
              key={`${nr.channel}-${i}`}
              title={nr.error || nr.detail || ''}
              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border font-medium ${
                nr.ok
                  ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-red-500/35 bg-red-500/10 text-red-600 dark:text-red-300'
              }`}
            >
              {nr.ok ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
              {formatChannelName(nr.channel)}
            </span>
          ))}
        </div>
      )}

      {/* Grouped Vacancies Table / Empty States */}
      {groupedVacancies.length === 0 ? (
        onlySellable && vacancies.length > 0 ? (
          <div className="stall-glass-panel p-7 text-center space-y-2.5">
            <div className="text-sm font-semibold">当前筛选下无可出货空位</div>
            <p className="text-xs app-muted">
              本轮共有 {vacancies.length} 个摆摊空位，但当前筛选分类下暂无五开库存命中。
            </p>
            <button
              type="button"
              onClick={() => setOnlySellable(false)}
              className="app-btn-secondary text-xs"
            >
              显示全部空位 ({vacancies.length})
            </button>
          </div>
        ) : (
          <div className="stall-glass-panel p-8 text-center space-y-3">
            <div className="mx-auto h-10 w-10 rounded-full bg-blue-500/10 text-blue-500 flex items-center justify-center">
              <Radar className="h-5 w-5" />
            </div>
            <div className="space-y-1">
              <div className="text-sm font-semibold">
                {!latest || latest.status === 'never_run'
                  ? '尚未执行过本服摆摊扫描'
                  : '当前本服摆摊第一页暂无空位'}
              </div>
              <p className="text-xs app-muted max-w-md mx-auto">
                {!latest || latest.status === 'never_run'
                  ? '确保《梦幻西游》客户端已登录并完成环境体检后，点击下方按钮即可开始首次全量巡检。'
                  : `最近一轮已完整扫描 ${latest.totalScanned} 项，目前均已满 8 格或超过 1 页。`}
              </p>
            </div>
            <div>
              <button
                type="button"
                disabled={controlsDisabled || isScanning || triggeringScan}
                onClick={onScanNow}
                className="app-btn-primary text-xs"
              >
                {isScanning || triggeringScan ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
                {isScanning ? '正在扫描中…' : '即刻检查'}
              </button>
            </div>
          </div>
        )
      ) : (
        <div className="space-y-4">
          {groupedVacancies.map((group) => (
            <div
              key={group.key}
              className="rounded-xl border overflow-hidden"
              style={{ borderColor: 'var(--app-border)' }}
            >
              <div
                className="px-3.5 py-2 flex items-center justify-between text-xs font-semibold border-b"
                style={{
                  backgroundColor: 'var(--app-panel)',
                  borderColor: 'var(--app-border)',
                }}
              >
                <span>{group.displayName}</span>
                <span className="px-2 py-0.5 rounded-full text-[11px] bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 tabular-nums">
                  {group.items.length} 项空位
                </span>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr
                      className="text-[11px] app-muted border-b text-left"
                      style={{ borderColor: 'var(--app-border)' }}
                    >
                      <th className="py-2 px-3.5 font-medium">物品名称 / 五开持仓</th>
                      <th className="py-2 px-2.5 font-medium">状态</th>
                      <th className="py-2 px-2.5 font-medium">8 格占用情况</th>
                      <th className="py-2 px-3.5 font-medium text-right">当前价格区间</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y" style={{ borderColor: 'var(--app-border)' }}>
                    {group.items.map((hit, idx) => {
                      const occupied = Math.max(0, Math.min(8, hit.occupiedSlots));
                      const empty = Math.max(0, hit.emptySlots);
                      const matched = getRowSellableMatch(hit);
                      const normCat = normalizeCategoryKey(hit.category);

                      return (
                        <tr
                          key={`${group.key}-${hit.itemName}-${idx}`}
                          className={`transition-colors ${
                            matched
                              ? 'bg-emerald-500/[0.07] hover:bg-emerald-500/[0.12]'
                              : 'hover:bg-slate-500/5'
                          }`}
                          style={{ borderColor: 'var(--app-border)' }}
                        >
                          <td className="py-2.5 px-3.5">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold whitespace-nowrap">
                                {hit.itemName}
                              </span>
                              {matched &&
                                matched.holders.map((holder) => {
                                  const slotMeta = getSquadSlotMeta(holder.slot);
                                  const chipKey = `${holder.slot}|${normCat}|${matched.itemName}`;
                                  const busy = busyDecrementKey === chipKey;
                                  return (
                                    <span
                                      key={chipKey}
                                      className={`inline-flex items-center rounded-md border text-[10px] overflow-hidden ${slotMeta.accentBgClass} ${slotMeta.accentBorderClass}`}
                                    >
                                      <button
                                        type="button"
                                        onClick={() => onSelectSlot(holder.slot)}
                                        className={`px-1.5 py-0.5 font-bold hover:opacity-80 ${slotMeta.accentTextClass}`}
                                        title={`切换至 ${slotMeta.displayTitle}`}
                                      >
                                        {slotMeta.shortBadge} ×{holder.quantity}
                                      </button>
                                      <button
                                        type="button"
                                        disabled={busy}
                                        onClick={() =>
                                          onDecrementHolder(
                                            holder.slot,
                                            normCat,
                                            matched.itemName,
                                          )
                                        }
                                        className="px-1.5 py-0.5 border-l bg-emerald-600/90 hover:bg-emerald-500 text-white font-bold transition-colors disabled:opacity-60"
                                        style={{ borderColor: `${slotMeta.accentColor}44` }}
                                        title={`已上架 1 件，从 ${slotMeta.shortBadge} 扣减`}
                                      >
                                        {busy ? '…' : '-1'}
                                      </button>
                                    </span>
                                  );
                                })}
                            </div>
                          </td>
                          <td className="py-2.5 px-2.5 whitespace-nowrap">
                            {hit.isNew ? (
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-700 dark:text-amber-300 border border-amber-500/40">
                                新增
                              </span>
                            ) : (
                              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-500/15 app-secondary border border-slate-500/20">
                                持续
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-2.5 whitespace-nowrap">
                            <div className="flex items-center gap-2">
                              <div
                                className="inline-flex items-center gap-0.5"
                                title={`已占 ${occupied} 格，空余 ${empty} 格`}
                              >
                                {Array.from({ length: 8 }).map((_, slotIdx) => {
                                  const filled = slotIdx < occupied;
                                  return (
                                    <span
                                      key={slotIdx}
                                      className={`inline-block w-2 h-3.5 rounded-[2px] ${
                                        filled
                                          ? 'bg-slate-400/80 dark:bg-slate-500'
                                          : 'bg-emerald-500/25 border border-emerald-500/70'
                                      }`}
                                    />
                                  );
                                })}
                              </div>
                              <span className="font-mono text-[11px] tabular-nums">
                                <span className="app-secondary">{occupied}/8</span>
                                <span className="app-muted"> · </span>
                                <span className="font-semibold text-emerald-600 dark:text-emerald-400">
                                  空{empty}格
                                </span>
                              </span>
                              {hit.paginationText && (
                                <span className="text-[10px] font-mono app-muted">
                                  ({hit.paginationText})
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-3.5 text-right font-mono font-medium tabular-nums whitespace-nowrap">
                            {formatPriceRange(hit)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
