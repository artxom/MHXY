import fs from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { FALLBACK_STALL_CATALOG } from '@/components/stall-monitor/previewData';
import {
  CANONICAL_FABAO_SLUGS,
  CANONICAL_NEIDAN_SLUGS,
  CANONICAL_SHOUJUE_SPECS,
  ITEM_ICON_COUNTS,
  ItemIcon,
  getItemIconUrl,
  getShoujueEmblemSpec,
  normalizeItemCategory,
  type ItemIconSize,
} from '@/components/stall-monitor/ItemIcon';

function getCatalogCategoryItems(key: '低级兽诀' | '低级内丹' | '法宝'): string[] {
  const entry = FALLBACK_STALL_CATALOG.categories.find((cat) => cat.key === key);
  if (!entry) {
    throw new Error(`Missing catalog category: ${key}`);
  }
  return entry.items;
}

describe('ItemIcon static asset pipeline and lookup contract', () => {
  it('covers the entire 102-item canonical catalog with exact category counts', () => {
    const shoujueItems = getCatalogCategoryItems('低级兽诀');
    const neidanItems = getCatalogCategoryItems('低级内丹');
    const fabaoItems = getCatalogCategoryItems('法宝');

    expect(shoujueItems).toHaveLength(45);
    expect(neidanItems).toHaveLength(23);
    expect(fabaoItems).toHaveLength(34);
    expect(FALLBACK_STALL_CATALOG.totalItems).toBe(102);

    expect(ITEM_ICON_COUNTS.fabao).toBe(34);
    expect(ITEM_ICON_COUNTS.neidan).toBe(23);
    expect(ITEM_ICON_COUNTS.shoujue).toBe(45);
    expect(ITEM_ICON_COUNTS.staticPngTotal).toBe(57);
    expect(ITEM_ICON_COUNTS.catalogTotal).toBe(102);
  });

  it('resolves non-null unique static icon URLs for all 34 法宝精华 items', () => {
    const fabaoItems = getCatalogCategoryItems('法宝');
    const urls = new Set<string>();

    for (const itemName of fabaoItems) {
      const fromCanonical = getItemIconUrl('法宝', itemName);
      const fromAlias = getItemIconUrl('法宝精华', itemName);
      const strippedEssence = itemName.replace('·精华', '');
      const fromBareName = getItemIconUrl('法宝精华', strippedEssence);
      const fromCompactEssence = getItemIconUrl('法宝', `${strippedEssence}精华`);
      const fromBulletVariant = getItemIconUrl('法宝', `${strippedEssence}•精华`);

      expect(fromCanonical, `missing fabao icon for ${itemName}`).toBeTruthy();
      expect(typeof fromCanonical).toBe('string');
      expect(fromAlias).toBe(fromCanonical);
      expect(fromBareName).toBe(fromCanonical);
      expect(fromCompactEssence).toBe(fromCanonical);
      expect(fromBulletVariant).toBe(fromCanonical);

      urls.add(fromCanonical as string);
    }

    expect(urls.size).toBe(34);
    // Excluded 法宝碎片 should NOT falsely alias to 法宝精华 icons
    expect(getItemIconUrl('法宝', '风袋·碎片')).toBeNull();
  });

  it('resolves non-null unique static icon URLs for all 23 低级内丹 items', () => {
    const neidanItems = getCatalogCategoryItems('低级内丹');
    const urls = new Set<string>();

    for (const itemName of neidanItems) {
      const url = getItemIconUrl('低级内丹', itemName);
      const fromAlias = getItemIconUrl('内丹', ` ${itemName} `);
      const fromSuffixed = getItemIconUrl('低级内丹', `${itemName}·内丹`);

      expect(url, `missing neidan icon for ${itemName}`).toBeTruthy();
      expect(typeof url).toBe('string');
      expect(fromAlias).toBe(url);
      expect(fromSuffixed).toBe(url);

      urls.add(url as string);
    }

    expect(urls.size).toBe(23);
  });

  it('normalizes all 45 低级兽诀 items and category aliases cleanly', () => {
    const shoujueItems = getCatalogCategoryItems('低级兽诀');
    const familiesSeen = new Set<string>();

    expect(normalizeItemCategory('法宝')).toBe('法宝');
    expect(normalizeItemCategory('法宝精华')).toBe('法宝');
    expect(normalizeItemCategory('低级内丹')).toBe('低级内丹');
    expect(normalizeItemCategory('内丹')).toBe('低级内丹');
    expect(normalizeItemCategory('低级兽诀')).toBe('低级兽诀');
    expect(normalizeItemCategory('低级兽决')).toBe('低级兽诀');
    expect(normalizeItemCategory('兽决')).toBe('低级兽诀');

    for (const itemName of shoujueItems) {
      // 低级兽诀 uses bespoke inline SVG scroll artwork instead of PNG URL
      expect(getItemIconUrl('低级兽诀', itemName)).toBeNull();
      expect(getItemIconUrl('低级兽决', itemName)).toBeNull();

      const spec = getShoujueEmblemSpec(itemName);
      const specWithPrefix = getShoujueEmblemSpec(`低级${itemName}`);
      const specWithSuffix = getShoujueEmblemSpec(`${itemName}兽决`);

      expect(spec, `missing shoujue emblem spec for ${itemName}`).not.toBeNull();
      expect(spec?.canonicalName).toBe(itemName);
      expect(Array.from(spec?.glyph ?? '').length).toBeGreaterThanOrEqual(1);
      expect(Array.from(spec?.glyph ?? '').length).toBeLessThanOrEqual(2);
      expect(specWithPrefix).toEqual(spec);
      expect(specWithSuffix).toEqual(spec);
      familiesSeen.add(spec!.family);
    }

    expect(CANONICAL_SHOUJUE_SPECS).toHaveLength(45);
    expect(familiesSeen).toEqual(
      new Set(['physical', 'magic', 'survival', 'absorption', 'utility']),
    );
  });

  it('stores all 57 static PNG files on disk with valid ASCII filenames and PNG signatures', () => {
    const rootDir = path.resolve(process.cwd(), 'src', 'assets', 'item-icons');
    const asciiSlugPattern = /^[a-z0-9-]+$/;
    const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    const checks: Array<[string, readonly (readonly [string, string])[]]> = [
      ['fabao', CANONICAL_FABAO_SLUGS],
      ['neidan', CANONICAL_NEIDAN_SLUGS],
    ];

    let totalFiles = 0;
    for (const [dirName, entries] of checks) {
      const slugs = new Set<string>();
      for (const [, slug] of entries) {
        expect(slug).toMatch(asciiSlugPattern);
        expect(slugs.has(slug)).toBe(false);
        slugs.add(slug);

        const filePath = path.join(rootDir, dirName, `${slug}.png`);
        expect(fs.existsSync(filePath), `missing PNG file: ${filePath}`).toBe(true);
        const bytes = fs.readFileSync(filePath);
        expect(bytes.subarray(0, 8).equals(pngSignature)).toBe(true);
        // Ensure files are non-trivial and stay above Vite's 4KB inline limit
        expect(bytes.length).toBeGreaterThan(4096);
        totalFiles += 1;
      }
    }

    expect(totalFiles).toBe(57);
  });

  it('renders ItemIcon cleanly across PNG items, 低级兽诀 SVG scrolls, sizes, badges, and highlights', () => {
    const fabaoHtml = renderToStaticMarkup(
      createElement(ItemIcon, {
        category: '法宝精华',
        itemName: '风袋·精华',
        size: 'lg',
        badge: '×4',
        highlight: 'sellable',
      }),
    );
    expect(fabaoHtml).toContain('<img');
    expect(fabaoHtml).toContain('loading="lazy"');
    expect(fabaoHtml).toContain('decoding="async"');
    expect(fabaoHtml).toContain('object-cover');
    expect(fabaoHtml).toContain('rounded-[22%]');
    expect(fabaoHtml).toContain('×4');

    const neidanHtml = renderToStaticMarkup(
      createElement(ItemIcon, {
        category: '低级内丹',
        itemName: '迅敏',
        size: 'md',
        highlight: 'vacant',
      }),
    );
    expect(neidanHtml).toContain('<img');
    expect(neidanHtml).toContain('alt="迅敏"');

    const shoujueHtml = renderToStaticMarkup(
      createElement(ItemIcon, {
        category: '低级兽决',
        itemName: '法术暴击',
        size: 'xl',
        badge: '新',
      }),
    );
    expect(shoujueHtml).not.toContain('<img');
    expect(shoujueHtml).toContain('<svg');
    expect(shoujueHtml).toContain('法暴');
    expect(shoujueHtml).toContain('新');
    expect(shoujueHtml).toContain('bg-[#1C1C1E]/[0.92]');
    expect(shoujueHtml).not.toContain('bg-[#1C1C1E]/92');

    const sizes: ItemIconSize[] = ['xs', 'sm', 'md', 'lg', 'xl'];
    for (const size of sizes) {
      const markup = renderToStaticMarkup(
        createElement(ItemIcon, {
          category: '低级兽诀',
          itemName: '偷袭',
          size,
        }),
      );
      expect(markup).toContain('偷袭');
    }

    // Unknown item renders graceful SVG fallback rather than broken img
    const fallbackHtml = renderToStaticMarkup(
      createElement(ItemIcon, {
        category: '未知分类',
        itemName: '神秘珍宝',
      }),
    );
    expect(fallbackHtml).not.toContain('<img');
    expect(fallbackHtml).toContain('<svg');
    expect(fallbackHtml).toContain('神秘');
  });
});
