import chokidar, { type FSWatcher } from 'chokidar';
import fs from 'node:fs';
import path from 'node:path';
import type {
  KnowledgeDocContent,
  KnowledgeDocSummary,
  ReferenceGoldPriceItem,
  ServerPrices,
  WorkspaceFileStatus,
} from '../../../src/shared/types';
import type { CjkSearchIndex, UpsertSearchDocInput } from './search';

const BUILTIN_DEFAULT_PRICES: ServerPrices = {
  profileId: 'default-server',
  serverName: '默认参考区服',
  updatedAt: '2026-12-26T00:00:00.000Z',
  silverPerGold: 100,
  gemLevel1Silver: {
    太阳石: 65000,
    月亮石: 60000,
    舍利子: 75000,
    光芒石: 45000,
    黑宝石: 120000,
    红纹石: 70000,
    神秘石: 40000,
    翡翠石: 45000,
    昆仑玉: 65000,
  },
  cultivationSilverPerExp: 2000,
  fabaoEssenceSilver: 500000,
  fabaoEssenceGold: 5000,
  referenceGoldPrices: {
    high_shenyou: { label: '高级神佑复生', category: 'pet_book', gold: 260000 },
    high_touxi: { label: '高级偷袭', category: 'pet_book', gold: 180000 },
    high_bisha: { label: '高级必杀', category: 'pet_book', gold: 220000 },
    high_moxin: { label: '高级魔之心', category: 'pet_book', gold: 210000 },
    high_fabao: { label: '高级法术暴击', category: 'pet_book', gold: 240000 },
    neidan_cui_ling: { label: '催心浪', category: 'high_neidan', gold: 120000 },
    neidan_she_shen: { label: '舍身击', category: 'high_neidan', gold: 95000 },
    neidan_teng_nuo: { label: '腾挪劲', category: 'high_neidan', gold: 65000 },
  },
  notes: '内置默认回退物价（当 sync-workspace/prices/*.json 未创建时生效）',
};

const WINDOWS_RESERVED_BASENAME_RE =
  /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

function isSafePathInside(rootDir: string, targetPath: string): boolean {
  const rel = path.relative(path.resolve(rootDir), path.resolve(targetPath));
  return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function sanitizeProfileId(profileId: string): string {
  const trimmed = profileId.trim();
  if (
    !trimmed ||
    trimmed.includes('\0') ||
    trimmed.includes('..') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes(':')
  ) {
    throw new Error(`Invalid or unsafe price profileId: ${profileId}`);
  }
  const cleaned = trimmed.replace(/[^a-zA-Z0-9_\-\u4e00-\u9fff]/g, '-');
  if (
    !cleaned ||
    cleaned === '.' ||
    cleaned === '..' ||
    WINDOWS_RESERVED_BASENAME_RE.test(cleaned)
  ) {
    throw new Error(`Invalid or reserved price profileId: ${profileId}`);
  }
  return cleaned;
}

function extractMarkdownTitle(content: string, fallbackFilename: string): string {
  const match = content.match(/^#\s+(.+)$/m);
  if (match && match[1].trim()) {
    return match[1].trim();
  }
  return fallbackFilename.replace(/\.md$/i, '');
}

/**
 * Normalize parsed price JSON tolerantly so hand-edited or knowledge-author
 * variants map cleanly into `ServerPrices`.
 */
function normalizeServerPrices(
  raw: Record<string, unknown>,
  fallbackProfileId: string,
): ServerPrices {
  const profileId =
    typeof raw.profileId === 'string' && raw.profileId.trim()
      ? raw.profileId.trim()
      : fallbackProfileId;
  const serverName =
    typeof raw.serverName === 'string' && raw.serverName.trim()
      ? raw.serverName.trim()
      : typeof raw.server === 'string' && raw.server.trim()
        ? raw.server.trim()
        : profileId;
  const updatedAt =
    typeof raw.updatedAt === 'string' && raw.updatedAt.trim()
      ? raw.updatedAt.trim()
      : new Date().toISOString();

  const silverPerGold =
    typeof raw.silverPerGold === 'number' && raw.silverPerGold > 0
      ? raw.silverPerGold
      : typeof raw.silver_per_gold === 'number' && raw.silver_per_gold > 0
        ? raw.silver_per_gold
        : 100;

  const gemSource =
    (raw.gemLevel1Silver as Record<string, unknown> | undefined) ??
    (raw.gem_level1_silver as Record<string, unknown> | undefined) ??
    (raw.gems as Record<string, unknown> | undefined) ??
    {};
  const gemLevel1Silver: Record<string, number> = {
    ...BUILTIN_DEFAULT_PRICES.gemLevel1Silver,
  };
  for (const [k, v] of Object.entries(gemSource)) {
    if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
      gemLevel1Silver[k] = v;
    } else if (
      v &&
      typeof v === 'object' &&
      typeof (v as Record<string, unknown>).silver === 'number'
    ) {
      gemLevel1Silver[k] = (v as Record<string, unknown>).silver as number;
    }
  }

  const cultivationSilverPerExp =
    typeof raw.cultivationSilverPerExp === 'number' && raw.cultivationSilverPerExp > 0
      ? raw.cultivationSilverPerExp
      : typeof raw.cultivation_silver_per_exp === 'number' &&
          raw.cultivation_silver_per_exp > 0
        ? raw.cultivation_silver_per_exp
        : 2000;

  const refRaw =
    (raw.referenceGoldPrices as Record<string, unknown> | undefined) ??
    (raw.reference_gold_prices as Record<string, unknown> | undefined) ??
    {};
  const referenceGoldPrices: Record<string, ReferenceGoldPriceItem> = {};
  for (const [k, v] of Object.entries(refRaw)) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      referenceGoldPrices[k] = { label: k, category: 'general', gold: v };
    } else if (v && typeof v === 'object') {
      const obj = v as Record<string, unknown>;
      const goldVal =
        typeof obj.gold === 'number'
          ? obj.gold
          : typeof obj.priceGold === 'number'
            ? obj.priceGold
            : 0;
      referenceGoldPrices[k] = {
        label: typeof obj.label === 'string' ? obj.label : k,
        category: typeof obj.category === 'string' ? obj.category : 'general',
        bracket:
          obj.bracket === 69 || obj.bracket === 89 || obj.bracket === 115
            ? obj.bracket
            : undefined,
        gold: goldVal,
        unit: typeof obj.unit === 'string' ? obj.unit : undefined,
        notes: typeof obj.notes === 'string' ? obj.notes : undefined,
      };
    }
  }

  return {
    profileId,
    serverName,
    updatedAt,
    silverPerGold,
    gemLevel1Silver,
    cultivationSilverPerExp,
    fabaoEssenceSilver:
      typeof raw.fabaoEssenceSilver === 'number'
        ? raw.fabaoEssenceSilver
        : BUILTIN_DEFAULT_PRICES.fabaoEssenceSilver,
    fabaoEssenceGold:
      typeof raw.fabaoEssenceGold === 'number'
        ? raw.fabaoEssenceGold
        : BUILTIN_DEFAULT_PRICES.fabaoEssenceGold,
    referenceGoldPrices:
      Object.keys(referenceGoldPrices).length > 0
        ? referenceGoldPrices
        : { ...BUILTIN_DEFAULT_PRICES.referenceGoldPrices },
    notes: typeof raw.notes === 'string' ? raw.notes : undefined,
  };
}

export interface SyncWorkspaceOptions {
  workspaceDir: string;
  searchIndex: CjkSearchIndex;
  onChanged: (status: WorkspaceFileStatus) => void;
  enableWatcher?: boolean;
  watcherDebounceMs?: number;
}

export class SyncWorkspaceManager {
  private workspaceDir: string;
  private readonly searchIndex: CjkSearchIndex;
  private readonly onChanged: (status: WorkspaceFileStatus) => void;
  private readonly enableWatcher: boolean;
  private readonly watcherDebounceMs: number;

  private watcher: FSWatcher | null = null;
  private reloadTimer: ReturnType<typeof setTimeout> | null = null;
  private lastReloadedAt: string | null = null;

  private loadedRules: Record<string, unknown> = {};
  private loadedPrices: Map<string, { file: string; prices: ServerPrices }> =
    new Map();
  private knowledgeDocs: Map<string, KnowledgeDocContent> = new Map();
  private ruleFiles: string[] = [];
  private priceFiles: string[] = [];
  private knowledgeFiles: string[] = [];
  private memoryFiles: string[] = [];
  private parseErrors: Array<{ file: string; error: string }> = [];

  constructor(opts: SyncWorkspaceOptions) {
    this.workspaceDir = path.resolve(opts.workspaceDir);
    this.searchIndex = opts.searchIndex;
    this.onChanged = opts.onChanged;
    this.enableWatcher = opts.enableWatcher ?? true;
    this.watcherDebounceMs = opts.watcherDebounceMs ?? 300;
  }

  async start(): Promise<WorkspaceFileStatus> {
    const status = this.reloadSync();
    if (this.enableWatcher) {
      await this.startWatcher();
    }
    return status;
  }

  async setDirectory(newDir: string): Promise<WorkspaceFileStatus> {
    await this.stopWatcher();
    this.workspaceDir = path.resolve(newDir);
    const status = this.reloadSync();
    if (this.enableWatcher) {
      await this.startWatcher();
    }
    this.onChanged(status);
    return status;
  }

  getDirectory(): string {
    return this.workspaceDir;
  }

  getStatus(): WorkspaceFileStatus {
    return {
      workspaceDir: this.workspaceDir,
      exists: fs.existsSync(this.workspaceDir),
      watching: this.watcher !== null,
      lastReloadedAt: this.lastReloadedAt,
      ruleFiles: [...this.ruleFiles],
      priceFiles: [...this.priceFiles],
      knowledgeFiles: [...this.knowledgeFiles],
      memoryFiles: [...this.memoryFiles],
      parseErrors: [...this.parseErrors],
    };
  }

  getLoadedRules(): Record<string, unknown> {
    return this.loadedRules;
  }

  listPrices(): Array<{ profileId: string; serverName: string; file: string }> {
    if (this.loadedPrices.size === 0) {
      return [
        {
          profileId: BUILTIN_DEFAULT_PRICES.profileId,
          serverName: BUILTIN_DEFAULT_PRICES.serverName,
          file: 'prices/default-server.json (builtin)',
        },
      ];
    }
    return Array.from(this.loadedPrices.values())
      .map((entry) => ({
        profileId: entry.prices.profileId,
        serverName: entry.prices.serverName,
        file: entry.file,
      }))
      .sort((a, b) => a.profileId.localeCompare(b.profileId));
  }

  getPrices(profileId?: string): ServerPrices {
    if (profileId) {
      const exact = this.loadedPrices.get(profileId);
      if (exact) return exact.prices;
    }
    const defaultEntry = this.loadedPrices.get('default-server');
    if (defaultEntry) return defaultEntry.prices;
    const first = this.loadedPrices.values().next().value;
    if (first) return first.prices;
    return { ...BUILTIN_DEFAULT_PRICES };
  }

  savePrices(prices: ServerPrices): ServerPrices {
    const safeProfileId = sanitizeProfileId(prices.profileId || 'default-server');
    const normalized: ServerPrices = {
      ...prices,
      profileId: safeProfileId,
      updatedAt: new Date().toISOString(),
    };

    const pricesDir = path.resolve(this.workspaceDir, 'prices');
    fs.mkdirSync(pricesDir, { recursive: true });
    const targetPath = path.resolve(pricesDir, `${safeProfileId}.json`);
    if (!isSafePathInside(pricesDir, targetPath)) {
      throw new Error(`Path escapes prices directory: ${prices.profileId}`);
    }
    const tmpPath = `${targetPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, `${JSON.stringify(normalized, null, 2)}\n`, 'utf8');
    fs.renameSync(tmpPath, targetPath);

    const relFile = `prices/${safeProfileId}.json`;
    this.loadedPrices.set(safeProfileId, { file: relFile, prices: normalized });
    if (!this.priceFiles.includes(relFile)) {
      this.priceFiles = [...this.priceFiles, relFile].sort();
    }
    this.lastReloadedAt = new Date().toISOString();
    this.onChanged(this.getStatus());
    return normalized;
  }

  listKnowledge(): KnowledgeDocSummary[] {
    return Array.from(this.knowledgeDocs.values())
      .map(({ content: _c, ...summary }) => summary)
      .sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  }

  readKnowledge(relativePath: string): KnowledgeDocContent {
    const { normalizedRel, fullPath } = this.resolveKnowledgePath(relativePath);
    if (!fs.existsSync(fullPath)) {
      throw new Error(`Knowledge document not found: ${normalizedRel}`);
    }
    const stat = fs.statSync(fullPath);
    const content = fs.readFileSync(fullPath, 'utf8');
    const filename = path.basename(fullPath);
    const doc: KnowledgeDocContent = {
      filename,
      relativePath: normalizedRel,
      title: extractMarkdownTitle(content, filename),
      updatedAt: stat.mtime.toISOString(),
      sizeBytes: stat.size,
      content,
    };
    this.knowledgeDocs.set(normalizedRel, doc);
    return doc;
  }

  saveKnowledge(relativePath: string, content: string): KnowledgeDocContent {
    const { normalizedRel, fullPath } = this.resolveKnowledgePath(relativePath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    const tmpPath = `${fullPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, fullPath);

    const doc = this.readKnowledge(normalizedRel);
    if (!this.knowledgeFiles.includes(normalizedRel)) {
      this.knowledgeFiles = [...this.knowledgeFiles, normalizedRel].sort();
    }
    this.searchIndex.upsert({
      id: `ws:knowledge:${normalizedRel}`,
      sourceType: 'knowledge',
      sourceRef: normalizedRel,
      squadId: null,
      title: doc.title,
      content: doc.content,
      updatedAt: doc.updatedAt,
    });
    this.lastReloadedAt = new Date().toISOString();
    this.onChanged(this.getStatus());
    return doc;
  }

  reloadSync(): WorkspaceFileStatus {
    const nextRules: Record<string, unknown> = {};
    const nextPrices = new Map<string, { file: string; prices: ServerPrices }>();
    const nextKnowledge = new Map<string, KnowledgeDocContent>();
    const ruleFiles: string[] = [];
    const priceFiles: string[] = [];
    const knowledgeFiles: string[] = [];
    const memoryFiles: string[] = [];
    const parseErrors: Array<{ file: string; error: string }> = [];
    const indexedDocs: UpsertSearchDocInput[] = [];

    if (fs.existsSync(this.workspaceDir)) {
      // 1. rules/*.json
      const rulesDir = path.join(this.workspaceDir, 'rules');
      if (fs.existsSync(rulesDir)) {
        for (const entry of fs.readdirSync(rulesDir).sort()) {
          if (!entry.endsWith('.json')) continue;
          const rel = `rules/${entry}`;
          const full = path.join(rulesDir, entry);
          if (!fs.statSync(full).isFile()) continue;
          ruleFiles.push(rel);
          try {
            const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as unknown;
            const key = entry.replace(/\.json$/i, '');
            nextRules[key] = parsed;
          } catch (err) {
            parseErrors.push({
              file: rel,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }

      // 2. prices/*.json
      const pricesDir = path.join(this.workspaceDir, 'prices');
      if (fs.existsSync(pricesDir)) {
        for (const entry of fs.readdirSync(pricesDir).sort()) {
          if (!entry.endsWith('.json')) continue;
          const rel = `prices/${entry}`;
          const full = path.join(pricesDir, entry);
          if (!fs.statSync(full).isFile()) continue;
          priceFiles.push(rel);
          try {
            const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
              throw new Error('Price file root must be a JSON object');
            }
            const fallbackId = entry.replace(/\.json$/i, '');
            const normalized = normalizeServerPrices(
              parsed as Record<string, unknown>,
              fallbackId,
            );
            nextPrices.set(normalized.profileId, { file: rel, prices: normalized });
          } catch (err) {
            parseErrors.push({
              file: rel,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        }
      }

      // 3. knowledge/*.md
      const knowledgeDir = path.join(this.workspaceDir, 'knowledge');
      if (fs.existsSync(knowledgeDir)) {
        for (const entry of fs.readdirSync(knowledgeDir).sort()) {
          if (!entry.endsWith('.md')) continue;
          const rel = `knowledge/${entry}`;
          const full = path.join(knowledgeDir, entry);
          const stat = fs.statSync(full);
          if (!stat.isFile()) continue;
          knowledgeFiles.push(rel);
          const content = fs.readFileSync(full, 'utf8');
          const title = extractMarkdownTitle(content, entry);
          const updatedAt = stat.mtime.toISOString();
          nextKnowledge.set(rel, {
            filename: entry,
            relativePath: rel,
            title,
            updatedAt,
            sizeBytes: stat.size,
            content,
          });
          indexedDocs.push({
            id: `ws:knowledge:${rel}`,
            sourceType: 'knowledge',
            sourceRef: rel,
            squadId: null,
            title,
            content,
            updatedAt,
          });
        }
      }

      // 4. memory/*.md (external human/Antigravity notes synced via Git/cloud)
      const memoryDir = path.join(this.workspaceDir, 'memory');
      if (fs.existsSync(memoryDir)) {
        for (const entry of fs.readdirSync(memoryDir).sort()) {
          if (!entry.endsWith('.md')) continue;
          const rel = `memory/${entry}`;
          const full = path.join(memoryDir, entry);
          const stat = fs.statSync(full);
          if (!stat.isFile()) continue;
          memoryFiles.push(rel);
          if (entry.toLowerCase() === 'readme.md') {
            continue;
          }
          const content = fs.readFileSync(full, 'utf8');
          const title = extractMarkdownTitle(content, entry);
          const squadMatch = entry.match(/^squad-(.+)\.md$/i);
          indexedDocs.push({
            id: `ws:memory:${rel}`,
            sourceType: 'memory',
            sourceRef: rel,
            squadId: squadMatch ? squadMatch[1] : null,
            title,
            content,
            updatedAt: stat.mtime.toISOString(),
          });
        }
      }
    }

    this.loadedRules = nextRules;
    this.loadedPrices = nextPrices;
    this.knowledgeDocs = nextKnowledge;
    this.ruleFiles = ruleFiles;
    this.priceFiles = priceFiles;
    this.knowledgeFiles = knowledgeFiles;
    this.memoryFiles = memoryFiles;
    this.parseErrors = parseErrors;
    this.lastReloadedAt = new Date().toISOString();

    this.searchIndex.replaceByPrefix('ws:', indexedDocs);
    return this.getStatus();
  }

  private resolveKnowledgePath(relativePath: string): {
    normalizedRel: string;
    fullPath: string;
  } {
    const rawTrimmed = relativePath.trim();
    if (
      !rawTrimmed ||
      rawTrimmed.includes('\0') ||
      rawTrimmed.includes(':')
    ) {
      throw new Error(`Invalid knowledge path: ${relativePath}`);
    }

    const trimmed = rawTrimmed.replace(/\\/g, '/').replace(/^\/+/, '');
    const stripped = trimmed.startsWith('knowledge/')
      ? trimmed.slice('knowledge/'.length)
      : trimmed;

    const segments = stripped.split('/');
    if (
      !stripped ||
      !stripped.toLowerCase().endsWith('.md') ||
      segments.some(
        (seg) =>
          !seg ||
          seg === '.' ||
          seg === '..' ||
          seg.includes('..') ||
          WINDOWS_RESERVED_BASENAME_RE.test(seg),
      )
    ) {
      throw new Error(`Invalid knowledge path: ${relativePath}`);
    }

    const knowledgeRoot = path.resolve(this.workspaceDir, 'knowledge');
    const fullPath = path.resolve(knowledgeRoot, stripped);
    if (!isSafePathInside(knowledgeRoot, fullPath)) {
      throw new Error(`Path escapes knowledge directory: ${relativePath}`);
    }
    return {
      normalizedRel: `knowledge/${stripped}`,
      fullPath,
    };
  }

  private async startWatcher(): Promise<void> {
    if (!fs.existsSync(this.workspaceDir)) {
      fs.mkdirSync(this.workspaceDir, { recursive: true });
    }
    const watcher = chokidar.watch(this.workspaceDir, {
      ignoreInitial: true,
      persistent: true,
      depth: 2,
      ignored: /(^|[/\\])(\.|.*\.tmp$)/,
    });

    const scheduleReload = () => {
      if (this.reloadTimer) {
        clearTimeout(this.reloadTimer);
      }
      this.reloadTimer = setTimeout(() => {
        this.reloadTimer = null;
        const status = this.reloadSync();
        this.onChanged(status);
      }, this.watcherDebounceMs);
      if (typeof this.reloadTimer.unref === 'function') {
        this.reloadTimer.unref();
      }
    };

    watcher.on('add', scheduleReload);
    watcher.on('change', scheduleReload);
    watcher.on('unlink', scheduleReload);
    watcher.on('error', () => {
      // keep app alive on transient filesystem errors
    });

    this.watcher = watcher;

    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      watcher.once('ready', done);
      setTimeout(done, 1000).unref?.();
    });
  }

  private async stopWatcher(): Promise<void> {
    if (this.reloadTimer) {
      clearTimeout(this.reloadTimer);
      this.reloadTimer = null;
    }
    if (this.watcher) {
      const current = this.watcher;
      this.watcher = null;
      await current.close();
    }
  }

  async dispose(): Promise<void> {
    await this.stopWatcher();
  }
}
