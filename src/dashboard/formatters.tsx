import type { SquadSlotNumber, StallCategoryName } from '@shared/types';
import type { PublicScanItem } from './types';

export interface HolderSummary {
  slot: SquadSlotNumber;
  shortLabel: string;
  characterName: string;
  quantity: number;
}

export interface SelectedItemDetail {
  category: StallCategoryName;
  itemName: string;
  market?: PublicScanItem;
  holders: HolderSummary[];
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export function formatShortTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatRelativeTime(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return '暂无记录';
  const ts = new Date(iso).getTime();
  if (Number.isNaN(ts)) return iso;
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 45) return '刚刚';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分钟前`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} 小时 ${mins % 60} 分前`;
  const days = Math.floor(hrs / 24);
  return `${days} 天前`;
}

export function formatDuration(seconds: number | undefined | null): string {
  if (!seconds || Number.isNaN(seconds) || seconds <= 0) return '—';
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  return `${mins}分${secs}秒`;
}

export function isFabaoCategory(category: string): boolean {
  return category === '法宝' || category === '法宝精华';
}

export function formatPriceRange(item: {
  category: string;
  occupied_slots: number;
  min_price: number | null;
  max_price: number | null;
}): string {
  const prefix = isFabaoCategory(item.category) ? '单价 ' : '';
  if (
    item.occupied_slots === 0 ||
    (item.min_price === null && item.max_price === null)
  ) {
    return '暂无上架';
  }
  if (item.min_price !== null && item.max_price !== null) {
    if (item.min_price === item.max_price) {
      return `${prefix}${item.min_price.toLocaleString('zh-CN')}`;
    }
    return `${prefix}${item.min_price.toLocaleString('zh-CN')} – ${item.max_price.toLocaleString('zh-CN')}`;
  }
  const single = item.min_price ?? item.max_price;
  return single !== null ? `${prefix}${single.toLocaleString('zh-CN')}` : '暂无上架';
}

export function formatSyncSource(source: string | undefined): string {
  if (source === 'scan_once') return '采集自动同步';
  if (source === 'inventory_update') return '库存变动同步';
  if (source === 'manual') return '手动同步';
  if (source === 'demo') return '演示预览数据';
  return source || '客户端同步';
}

/**
 * Minimalist Apple HIG 8-dot stall occupancy gauge.
 * Filled muted dots = occupied slots; crisp Apple System Green rings = open slots.
 */
export function SlotDots({
  occupied,
  empty,
  vacant,
  size = 'sm',
}: {
  occupied: number;
  empty: number;
  vacant: boolean;
  size?: 'sm' | 'md';
}) {
  const occ = Math.max(0, Math.min(8, occupied));
  const dotCls = size === 'md' ? 'w-2 h-2' : 'w-[6px] h-[6px]';
  return (
    <span
      className="inline-flex items-center gap-[3px] shrink-0"
      title={`已占 ${occ}/8 格${vacant ? `，空余 ${empty} 位` : ''}`}
      aria-label={`首页占用 ${occ}/8 格${vacant ? `，空余 ${empty} 位` : ''}`}
    >
      {Array.from({ length: 8 }).map((_, idx) => {
        const isOccupied = idx < occ;
        return (
          <span
            key={idx}
            className={`inline-block rounded-full transition-colors ${dotCls} ${
              isOccupied
                ? vacant
                  ? 'bg-black/30 dark:bg-white/35'
                  : 'bg-[#007AFF]/70 dark:bg-[#0A84FF]/70'
                : vacant
                  ? 'bg-[#34C759]/25 dark:bg-[#30D158]/25 ring-[1.25px] ring-[#34C759] dark:ring-[#30D158]'
                  : 'bg-black/10 dark:bg-white/15'
            }`}
          />
        );
      })}
    </span>
  );
}
