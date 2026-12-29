import {
  Backpack,
  BarChart3,
  Clock,
  Flame,
  Sparkles,
  Timer,
} from 'lucide-react';
import type { PublicSnapshot } from './types';
import {
  formatDateTime,
  formatDuration,
  formatRelativeTime,
  formatSyncSource,
} from './formatters';

interface WalletHeroCardProps {
  snapshot: PublicSnapshot;
  nowMs: number;
  totalSellableUnits: number;
  activeAccountCount: number;
  onJumpVacancies: (onlySellable: boolean) => void;
  onJumpInventory: () => void;
  onJumpMarket: () => void;
}

export function WalletHeroCard({
  snapshot,
  nowMs,
  totalSellableUnits,
  activeAccountCount,
  onJumpVacancies,
  onJumpInventory,
  onJumpMarket,
}: WalletHeroCardProps) {
  const sellableCount = snapshot.sellable_matches.length;
  const isActionable = sellableCount > 0;
  const { scan, inventory } = snapshot;

  return (
    <section className="space-y-3" aria-label="实时摆摊概览">
      {/* Signature Apple Wallet / Apple Cash Titanium Hero Pass */}
      <div
        className={`apple-wallet-hero px-5 py-5 sm:px-7 sm:py-6 ${
          isActionable ? 'is-actionable' : ''
        }`}
      >
        <div className="relative z-10 flex flex-col gap-5">
          {/* Top Pass Header */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex items-center gap-2">
              <span
                className={`inline-flex h-7 w-7 items-center justify-center rounded-full ${
                  isActionable
                    ? 'bg-[#30D158]/20 text-[#30D158]'
                    : 'bg-white/[0.12] text-white/90'
                }`}
              >
                {isActionable ? (
                  <Flame className="h-3.5 w-3.5" />
                ) : (
                  <Sparkles className="h-3.5 w-3.5" />
                )}
              </span>
              <span className="text-[13px] font-semibold tracking-tight text-white/90">
                MHXY · 摆摊实时卡
              </span>
              <span className="hidden sm:inline-block text-[11px] text-white/45">
                {formatSyncSource(snapshot.sync_source)}
              </span>
            </div>

            <div className="inline-flex items-center gap-1.5 rounded-full bg-white/[0.08] px-2.5 py-1 text-[11px] font-medium text-white/75 backdrop-blur-md">
              <Timer className="h-3 w-3 text-white/55" />
              <span className="apple-tabular">
                耗时 {formatDuration(scan.duration_seconds)}
              </span>
            </div>
          </div>

          {/* Center Display Metric */}
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[0.04em]">
                <span className={isActionable ? 'text-[#30D158]' : 'text-white/60'}>
                  {isActionable ? '可立即上架出货' : '本服第一页空位 · 实时监测'}
                </span>
                {scan.new_vacant_count > 0 && (
                  <span className="rounded-full bg-[#FF9F0A]/[0.22] px-2 py-0.5 text-[10px] font-semibold normal-case tracking-normal text-[#FFB340] apple-tabular">
                    新增 {scan.new_vacant_count}
                  </span>
                )}
              </div>

              {isActionable ? (
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="apple-display apple-tabular text-[40px] sm:text-[48px] font-bold leading-none text-white">
                    {sellableCount}
                    <span className="ml-1 text-[18px] sm:text-[20px] font-semibold text-white/65">
                      项命中
                    </span>
                  </span>
                  <span className="apple-tabular rounded-full bg-[#30D158]/20 px-2.5 py-1 text-[13px] font-semibold text-[#30D158]">
                    共 {totalSellableUnits} 件现货可上架
                  </span>
                </div>
              ) : (
                <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                  <span className="apple-display apple-tabular text-[40px] sm:text-[48px] font-bold leading-none text-white">
                    {scan.vacant_count}
                    <span className="ml-1 text-[18px] sm:text-[20px] font-semibold text-white/65">
                      项空位
                    </span>
                  </span>
                  <span className="apple-tabular rounded-full bg-white/[0.1] px-2.5 py-1 text-[12px] font-medium text-white/75">
                    库存重合 0 项 · 在库 {inventory.total_items} 件
                  </span>
                </div>
              )}

              <p className="text-[12.5px] text-white/55">
                {isActionable
                  ? '本服首页存在空位且五开仓库有现货，点击下方卡片查看价格明细与对应持仓账号。'
                  : `已扫描 ${scan.total_scanned} 个摆摊品类，当前首页空位暂与五开现有库存无重合。`}
              </p>
            </div>

            {/* Bottom-right Scan Timestamp */}
            <div className="flex sm:flex-col sm:items-end justify-between gap-1 border-t border-white/10 pt-3 sm:border-t-0 sm:pt-0 text-[12px]">
              <span className="inline-flex items-center gap-1.5 text-white/50">
                <Clock className="h-3.5 w-3.5" />
                最近采集
              </span>
              <div className="text-right">
                <div className="apple-tabular font-semibold text-white/90">
                  {formatDateTime(scan.finished_at)}
                </div>
                {scan.finished_at && (
                  <div className="apple-tabular text-[11px] text-white/45">
                    {formatRelativeTime(scan.finished_at, nowMs)}
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* 3 Secondary Apple Metric Bento Pills */}
      <div className="grid grid-cols-3 gap-2.5 sm:gap-3">
        <button
          type="button"
          onClick={() => onJumpVacancies(false)}
          className="apple-card group flex flex-col justify-between p-3.5 sm:p-4 text-left transition-all duration-150 hover:scale-[1.01] active:scale-[0.985]"
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11.5px] sm:text-[12.5px] font-medium text-[var(--apple-label-secondary)] truncate">
              本服空位
            </span>
            <span className="inline-flex h-6 w-6 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-full bg-[#FF9500]/[0.14] text-[#D97706] dark:bg-[#FF9F0A]/[0.18] dark:text-[#FF9F0A]">
              <Sparkles className="h-3.5 w-3.5" />
            </span>
          </div>
          <div className="mt-2.5 sm:mt-3">
            <div className="apple-display apple-tabular text-[22px] sm:text-[26px] font-bold leading-tight text-[var(--apple-label)]">
              {scan.vacant_count}
              <span className="ml-0.5 text-[12px] font-medium text-[var(--apple-label-tertiary)]">
                项
              </span>
            </div>
            <div className="mt-0.5 apple-tabular text-[11px] text-[var(--apple-label-secondary)] truncate">
              新增 {scan.new_vacant_count} · 持续 {scan.continued_vacant_count}
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={onJumpMarket}
          className="apple-card group flex flex-col justify-between p-3.5 sm:p-4 text-left transition-all duration-150 hover:scale-[1.01] active:scale-[0.985]"
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11.5px] sm:text-[12.5px] font-medium text-[var(--apple-label-secondary)] truncate">
              已扫品类
            </span>
            <span className="inline-flex h-6 w-6 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-full bg-[#007AFF]/[0.12] text-[#007AFF] dark:bg-[#0A84FF]/[0.18] dark:text-[#0A84FF]">
              <BarChart3 className="h-3.5 w-3.5" />
            </span>
          </div>
          <div className="mt-2.5 sm:mt-3">
            <div className="apple-display apple-tabular text-[22px] sm:text-[26px] font-bold leading-tight text-[var(--apple-label)]">
              {scan.total_scanned}
              <span className="ml-0.5 text-[12px] font-medium text-[var(--apple-label-tertiary)]">
                项
              </span>
            </div>
            <div className="mt-0.5 apple-tabular text-[11px] text-[var(--apple-label-secondary)] truncate">
              {scan.skipped_items.length > 0
                ? `跳过 ${scan.skipped_items.length} 项`
                : '全量扫描完成'}
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={onJumpInventory}
          className="apple-card group flex flex-col justify-between p-3.5 sm:p-4 text-left transition-all duration-150 hover:scale-[1.01] active:scale-[0.985]"
        >
          <div className="flex items-center justify-between gap-1.5">
            <span className="text-[11.5px] sm:text-[12.5px] font-medium text-[var(--apple-label-secondary)] truncate">
              五开库存
            </span>
            <span className="inline-flex h-6 w-6 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-full bg-[#AF52DE]/[0.14] text-[#AF52DE] dark:bg-[#BF5AF2]/[0.18] dark:text-[#BF5AF2]">
              <Backpack className="h-3.5 w-3.5" />
            </span>
          </div>
          <div className="mt-2.5 sm:mt-3">
            <div className="apple-display apple-tabular text-[22px] sm:text-[26px] font-bold leading-tight text-[var(--apple-label)]">
              {inventory.total_items}
              <span className="ml-0.5 text-[12px] font-medium text-[var(--apple-label-tertiary)]">
                件
              </span>
            </div>
            <div className="mt-0.5 apple-tabular text-[11px] text-[var(--apple-label-secondary)] truncate">
              {activeAccountCount}/5 号有货
            </div>
          </div>
        </button>
      </div>
    </section>
  );
}
