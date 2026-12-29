import { useMemo, useState } from 'react';
import { Check, Search, X } from 'lucide-react';
import type { StallCatalogDto, StallCategoryName } from '@shared/types';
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

  return (
    <div className="space-y-1.5 relative">
      {allowCategorySwitch && (
        <div className="flex flex-wrap items-center gap-1">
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
                className={`px-2 py-0.5 rounded-md text-[11px] font-medium border transition-colors ${
                  active
                    ? 'border-blue-500 bg-blue-500/15 text-blue-600 dark:text-blue-300'
                    : 'app-panel app-muted hover:text-current'
                }`}
              >
                {catObj.displayName} ({catObj.items.length})
              </button>
            );
          })}
        </div>
      )}

      <div className="relative">
        <Search className="h-3.5 w-3.5 app-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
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
          className={`app-input w-full pl-8 pr-7 ${compact ? 'py-1.5 text-xs' : 'py-2 text-xs'}`}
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
            className="absolute right-2 top-1/2 -translate-y-1/2 app-muted hover:text-current"
            aria-label="清除搜索"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}

        {open && (
          <div
            className="absolute left-0 right-0 top-full mt-1 z-30 max-h-52 overflow-y-auto rounded-lg border shadow-xl p-1 space-y-0.5"
            style={{
              backgroundColor: 'var(--app-surface)',
              borderColor: 'var(--app-border-strong)',
            }}
          >
            {filteredItems.length === 0 ? (
              <div className="px-3 py-3 text-center text-xs app-muted">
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
                    className={`w-full text-left px-2.5 py-1.5 rounded-md text-xs flex items-center justify-between gap-2 transition-colors ${
                      selected
                        ? 'bg-blue-500/15 text-blue-600 dark:text-blue-300 font-semibold'
                        : 'hover:bg-slate-500/10'
                    }`}
                  >
                    <span className="truncate flex items-center gap-1.5">
                      {selected && <Check className="h-3 w-3 shrink-0" />}
                      <span>{entry.itemName}</span>
                    </span>
                    <span className="text-[10px] app-muted shrink-0">
                      {formatCategoryDisplay(entry.category)}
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
