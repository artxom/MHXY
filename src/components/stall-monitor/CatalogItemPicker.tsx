import { useMemo, useState } from 'react';
import { Check, Search, X } from 'lucide-react';
import type { StallCatalogDto, StallCategoryName } from '@shared/types';
import { ItemIcon } from '@/components/stall-monitor/ItemIcon';
import { formatCategoryDisplay } from './previewData';

interface CatalogItemPickerProps {
  catalog: StallCatalogDto;
  category: StallCategoryName;
  value: string;
  onChange: (nextCategory: StallCategoryName, nextItemName: string) => void;
  allowCategorySwitch?: boolean;
  compact?: boolean;
  placeholder?: string;
}

export function CatalogItemPicker({
  catalog,
  category,
  value,
  onChange,
  allowCategorySwitch = true,
  compact = false,
  placeholder = '搜索 102 项摆摊物品（如 偷袭 / 迅敏 / 风袋）…',
}: CatalogItemPickerProps) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    const activeCatObj = catalog.categories.find((c) => c.key === category);

    // If searching with non-empty query AND allowCategorySwitch is true,
    // prioritize current category first, then show matches from other categories so the user never misses!
    if (q && allowCategorySwitch) {
      const results: Array<{ category: StallCategoryName; itemName: string; isOtherCat: boolean }> = [];
      for (const catObj of catalog.categories) {
        const isOtherCat = catObj.key !== category;
        for (const itemName of catObj.items) {
          if (itemName.toLowerCase().includes(q)) {
            results.push({ category: catObj.key, itemName, isOtherCat });
          }
        }
      }
      results.sort((a, b) => Number(a.isOtherCat) - Number(b.isOtherCat));
      return results;
    }

    const baseList = activeCatObj?.items ?? [];
    return baseList
      .filter((name) => !q || name.toLowerCase().includes(q))
      .map((itemName) => ({ category, itemName, isOtherCat: false }));
  }, [allowCategorySwitch, catalog.categories, category, query]);

  const showSelectedIcon = Boolean(value && !open);

  return (
    <div className={`space-y-2 relative ${open ? 'z-40' : ''}`}>
      {allowCategorySwitch && (
        <div className="flex flex-wrap items-center gap-1.5">
          {catalog.categories.map((catObj) => {
            const active = catObj.key === category;
            return (
              <button
                key={catObj.key}
                type="button"
                onClick={() => {
                  onChange(catObj.key, active ? value : '');
                  setOpen(true);
                }}
                className={`hig-filter-pill hig-num text-[11px] ${
                  active ? 'hig-filter-pill-active' : ''
                }`}
              >
                {catObj.displayName} ({catObj.items.length})
              </button>
            );
          })}
        </div>
      )}

      <div className="relative">
        {showSelectedIcon ? (
          <div className="absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none">
            <ItemIcon category={category} itemName={value} size="xs" />
          </div>
        ) : (
          <Search className="h-3.5 w-3.5 app-muted absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        )}

        <input
          type="text"
          value={open ? query : value || query}
          onFocus={() => {
            setOpen(true);
            setQuery('');
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!open) setOpen(true);
          }}
          onBlur={() => {
            // Allow mousedown on option button before closing
            window.setTimeout(() => setOpen(false), 140);
          }}
          placeholder={value ? `已选：${value}（点击重新搜索）` : placeholder}
          className={`hig-input w-full pr-8 ${
            showSelectedIcon ? 'pl-10' : 'pl-9'
          } ${compact ? 'py-1.5 text-xs' : 'py-2 text-xs'}`}
        />

        {(value || query) && (
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              setQuery('');
              onChange(category, '');
              setOpen(true);
            }}
            className="absolute right-2.5 top-1/2 -translate-y-1/2 h-5 w-5 rounded-full flex items-center justify-center app-muted hover:text-current hover:bg-black/5 dark:hover:bg-white/10 transition-colors"
            aria-label="清除搜索"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}

        {open && (
          <div className="hig-popover absolute left-0 right-0 top-full mt-1.5 z-50 max-h-64 overflow-y-auto p-1.5 space-y-0.5">
            {filteredItems.length === 0 ? (
              <div className="px-3 py-4 text-center text-xs app-muted">
                未找到匹配的规范物品
              </div>
            ) : (
              filteredItems.slice(0, 60).map((entry) => {
                const selected = entry.category === category && entry.itemName === value;
                return (
                  <button
                    key={`${entry.category}-${entry.itemName}`}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      onChange(entry.category, entry.itemName);
                      setQuery('');
                      setOpen(false);
                    }}
                    className={`w-full text-left px-2 py-1.5 rounded-[11px] text-xs flex items-center justify-between gap-2.5 transition-colors ${
                      selected
                        ? 'bg-[#007aff]/[0.12] dark:bg-[#0a84ff]/20 text-[#007aff] dark:text-[#409cff] font-semibold'
                        : 'hover:bg-black/[0.045] dark:hover:bg-white/[0.06]'
                    }`}
                  >
                    <span className="truncate flex items-center gap-2.5 min-w-0">
                      <ItemIcon
                        category={entry.category}
                        itemName={entry.itemName}
                        size="sm"
                        className="shrink-0"
                      />
                      <span className="truncate font-medium">{entry.itemName}</span>
                    </span>

                    <span className="flex items-center gap-1.5 shrink-0">
                      <span className="hig-pill hig-pill-neutral text-[10px] py-0.5 px-1.5">
                        {formatCategoryDisplay(entry.category)}
                      </span>
                      {selected && (
                        <Check className="h-3.5 w-3.5 shrink-0 text-[#007aff] dark:text-[#0a84ff]" />
                      )}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        )}
      </div>
    </div>
  );
}
