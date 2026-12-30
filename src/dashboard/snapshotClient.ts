import type {
  CbgGoldFetchResult,
  CbgGoldSnapshot,
  PublicSnapshot,
  SnapshotCoords,
  SnapshotFetchResult,
} from './types';
import {
  fetchBridgeBootstrap,
  fetchBridgeCbgGold,
  normalizeBridgeBaseUrl,
} from './bridgeClient';

const DEFAULT_COORDS: SnapshotCoords = {
  owner: 'artxom',
  repo: 'MHXY',
  branch: 'live-data',
  path: 'snapshot.json',
};

const DEFAULT_CBG_GOLD_BRANCH = 'cbg-gold-data';
const DEFAULT_CBG_GOLD_PATH = 'cbg-gold.json';

let cachedEtag: string | null = null;
let cachedSnapshot: PublicSnapshot | null = null;
let cachedCbgGoldEtag: string | null = null;
let cachedCbgGoldSnapshot: CbgGoldSnapshot | null = null;

export function resolveSnapshotCoords(): SnapshotCoords {
  let owner = DEFAULT_COORDS.owner;
  let repo = DEFAULT_COORDS.repo;
  let branch = DEFAULT_COORDS.branch;
  let path = DEFAULT_COORDS.path;

  if (typeof window !== 'undefined') {
    // Infer owner/repo automatically when hosted on <owner>.github.io/<repo>/
    const hostMatch = /^([a-zA-Z0-9-]+)\.github\.io$/i.exec(
      window.location.hostname,
    );
    if (hostMatch) {
      owner = hostMatch[1];
      const pathSegs = window.location.pathname.split('/').filter(Boolean);
      if (pathSegs.length > 0) {
        repo = pathSegs[0];
      }
    }

    const params = new URLSearchParams(window.location.search);
    const qOwner = params.get('owner')?.trim();
    const qRepo = params.get('repo')?.trim();
    const qBranch = params.get('branch')?.trim();
    const qPath = params.get('path')?.trim();
    if (qOwner) owner = qOwner;
    if (qRepo) repo = qRepo;
    if (qBranch) branch = qBranch;
    if (qPath) path = qPath.replace(/^\/+/, '');
  }

  return { owner, repo, branch, path };
}

export function resolveCbgGoldCoords(baseCoords?: SnapshotCoords): SnapshotCoords {
  const base = baseCoords ?? resolveSnapshotCoords();
  let branch = DEFAULT_CBG_GOLD_BRANCH;
  let path = DEFAULT_CBG_GOLD_PATH;

  if (typeof window !== 'undefined') {
    const params = new URLSearchParams(window.location.search);
    const qBranch = params.get('cbgBranch')?.trim();
    const qPath = params.get('cbgPath')?.trim();
    if (qBranch) branch = qBranch;
    if (qPath) path = qPath.replace(/^\/+/, '');
  }

  return {
    owner: base.owner,
    repo: base.repo,
    branch,
    path,
  };
}

export function buildRepoUrl(coords: SnapshotCoords): string {
  return `https://github.com/${encodeURIComponent(coords.owner)}/${encodeURIComponent(coords.repo)}`;
}

export function buildRawSnapshotUrl(
  coords: SnapshotCoords,
  cacheBust?: number,
): string {
  const base = `https://raw.githubusercontent.com/${encodeURIComponent(coords.owner)}/${encodeURIComponent(coords.repo)}/${encodeURIComponent(coords.branch)}/${coords.path
    .split('/')
    .map(encodeURIComponent)
    .join('/')}`;
  return cacheBust ? `${base}?t=${cacheBust}` : base;
}

function buildApiSnapshotUrl(coords: SnapshotCoords): string {
  const encodedPath = coords.path
    .split('/')
    .map(encodeURIComponent)
    .join('/');
  return `https://api.github.com/repos/${encodeURIComponent(coords.owner)}/${encodeURIComponent(coords.repo)}/contents/${encodedPath}?ref=${encodeURIComponent(coords.branch)}`;
}

function validateSnapshot(raw: unknown): PublicSnapshot {
  if (!raw || typeof raw !== 'object') {
    throw new Error('快照数据格式无效');
  }
  const obj = raw as Partial<PublicSnapshot>;
  if (!obj.scan || !obj.inventory) {
    throw new Error('快照缺少 scan 或 inventory 字段');
  }
  return obj as PublicSnapshot;
}

export async function fetchLiveSnapshot(
  coordsInput?: SnapshotCoords,
  options?: { bypassEtag?: boolean; bridgeUrl?: string },
): Promise<SnapshotFetchResult> {
  const coords = coordsInput ?? resolveSnapshotCoords();
  const fetchedAt = new Date().toISOString();

  // 0. Preferred when configured: Cloudflare Worker Bridge (merges cloud inventory + avoids GitHub 60/hr limit)
  const bridgeBase = normalizeBridgeBaseUrl(options?.bridgeUrl);
  if (bridgeBase) {
    try {
      const res = await fetchBridgeBootstrap(bridgeBase);
      const data = validateSnapshot(res.snapshot);
      cachedSnapshot = data;
      return {
        snapshot: data,
        channel: 'bridge_worker',
        notModified: false,
        fetchedAt: res.fetchedAt || fetchedAt,
        coords,
        vlmConfigured: res.vlmConfigured,
      };
    } catch {
      // Fall through cleanly to public GitHub read-only channels
    }
  }

  // 1. Primary fallback: GitHub Contents API with raw media type -> immediate freshness (no 5-min raw CDN lag)
  const apiUrl = buildApiSnapshotUrl(coords);
  const apiHeaders: Record<string, string> = {
    Accept: 'application/vnd.github.raw+json',
  };
  if (cachedEtag && cachedSnapshot && !options?.bypassEtag) {
    apiHeaders['If-None-Match'] = cachedEtag;
  }

  let apiErrorMessage: string | null = null;
  try {
    const resp = await fetch(apiUrl, {
      headers: apiHeaders,
      cache: 'no-store',
    });

    if (resp.status === 304 && cachedSnapshot) {
      return {
        snapshot: cachedSnapshot,
        channel: 'github_api',
        notModified: true,
        fetchedAt,
        coords,
      };
    }

    if (resp.ok) {
      const data = validateSnapshot(await resp.json());
      const etag = resp.headers.get('etag');
      if (etag) cachedEtag = etag;
      cachedSnapshot = data;
      return {
        snapshot: data,
        channel: 'github_api',
        notModified: false,
        fetchedAt,
        coords,
      };
    }

    if (resp.status === 404) {
      apiErrorMessage = `分支 ${coords.branch} 尚未找到 ${coords.path}（请先在本地客户端点击「同步到 GitHub」）`;
    } else {
      apiErrorMessage = `GitHub API 返回 HTTP ${resp.status}`;
    }
  } catch (err) {
    apiErrorMessage = err instanceof Error ? err.message : String(err);
  }

  // 2. Fallback: raw.githubusercontent.com (immune to unauthenticated 60/hr API rate limit)
  const rawUrl = buildRawSnapshotUrl(coords, Date.now());
  const rawResp = await fetch(rawUrl, { cache: 'no-store' });
  if (rawResp.ok) {
    const data = validateSnapshot(await rawResp.json());
    cachedSnapshot = data;
    return {
      snapshot: data,
      channel: 'github_raw',
      notModified: false,
      fetchedAt,
      coords,
    };
  }

  if (rawResp.status === 404) {
    throw new Error(
      `未在 ${coords.owner}/${coords.repo} 的 ${coords.branch} 分支找到 ${coords.path}，请先在本地执行一次同步。`,
    );
  }

  throw new Error(
    apiErrorMessage
      ? `拉取快照失败（${apiErrorMessage}；Raw 降级返回 HTTP ${rawResp.status}）`
      : `拉取快照失败（HTTP ${rawResp.status}）`,
  );
}

function validateCbgGoldSnapshot(raw: unknown): CbgGoldSnapshot {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('金币号快照数据格式无效');
  }
  const obj = raw as Partial<CbgGoldSnapshot>;
  if (!obj.scan || !Array.isArray(obj.listings)) {
    throw new Error('金币号快照缺少 scan 或 listings 字段');
  }
  return obj as CbgGoldSnapshot;
}

export async function fetchCbgGoldSnapshot(options?: {
  coords?: SnapshotCoords;
  bypassEtag?: boolean;
  bridgeUrl?: string;
}): Promise<CbgGoldFetchResult> {
  const coords = options?.coords ?? resolveCbgGoldCoords();
  const fetchedAt = new Date().toISOString();

  // 1. Preferred when configured: Cloudflare Worker GET /api/cbg-gold
  const bridgeBase = normalizeBridgeBaseUrl(options?.bridgeUrl);
  if (bridgeBase) {
    try {
      const res = await fetchBridgeCbgGold(bridgeBase);
      if (!res.initialized || !res.snapshot) {
        return {
          initialized: false,
          snapshot: null,
          channel: 'bridge_worker',
          notModified: false,
          fetchedAt: res.fetchedAt || fetchedAt,
          coords,
        };
      }
      const data = validateCbgGoldSnapshot(res.snapshot);
      cachedCbgGoldSnapshot = data;
      return {
        initialized: true,
        snapshot: data,
        channel: 'bridge_worker',
        notModified: false,
        fetchedAt: res.fetchedAt || fetchedAt,
        coords,
      };
    } catch {
      // Fall through cleanly to public GitHub read-only channels
    }
  }

  // 2. Fallback: GitHub Contents API with raw media type & ETag caching
  const apiUrl = buildApiSnapshotUrl(coords);
  const apiHeaders: Record<string, string> = {
    Accept: 'application/vnd.github.raw+json',
  };
  if (cachedCbgGoldEtag && cachedCbgGoldSnapshot && !options?.bypassEtag) {
    apiHeaders['If-None-Match'] = cachedCbgGoldEtag;
  }

  let apiErrorMessage: string | null = null;
  try {
    const resp = await fetch(apiUrl, {
      headers: apiHeaders,
      cache: 'no-store',
    });

    if (resp.status === 304 && cachedCbgGoldSnapshot) {
      return {
        initialized: true,
        snapshot: cachedCbgGoldSnapshot,
        channel: 'github_api',
        notModified: true,
        fetchedAt,
        coords,
      };
    }

    if (resp.ok) {
      const data = validateCbgGoldSnapshot(await resp.json());
      const etag = resp.headers.get('etag');
      if (etag) cachedCbgGoldEtag = etag;
      cachedCbgGoldSnapshot = data;
      return {
        initialized: true,
        snapshot: data,
        channel: 'github_api',
        notModified: false,
        fetchedAt,
        coords,
      };
    }

    if (resp.status === 404) {
      return {
        initialized: false,
        snapshot: null,
        channel: 'github_api',
        notModified: false,
        fetchedAt,
        coords,
      };
    }

    apiErrorMessage = `GitHub API 返回 HTTP ${resp.status}`;
  } catch (err) {
    apiErrorMessage = err instanceof Error ? err.message : String(err);
  }

  // 3. Fallback: raw.githubusercontent.com (immune to unauthenticated 60/hr API rate limit)
  const rawUrl = buildRawSnapshotUrl(coords, Date.now());
  const rawResp = await fetch(rawUrl, { cache: 'no-store' });
  if (rawResp.ok) {
    const data = validateCbgGoldSnapshot(await rawResp.json());
    cachedCbgGoldSnapshot = data;
    return {
      initialized: true,
      snapshot: data,
      channel: 'github_raw',
      notModified: false,
      fetchedAt,
      coords,
    };
  }

  if (rawResp.status === 404) {
    return {
      initialized: false,
      snapshot: null,
      channel: 'github_raw',
      notModified: false,
      fetchedAt,
      coords,
    };
  }

  throw new Error(
    apiErrorMessage
      ? `拉取金币号快照失败（${apiErrorMessage}；Raw 降级返回 HTTP ${rawResp.status}）`
      : `拉取金币号快照失败（HTTP ${rawResp.status}）`,
  );
}
