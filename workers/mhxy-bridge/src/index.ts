import {
  CATEGORY_ORDER,
  CATEGORY_SLUG,
  CloudInventoryState,
  computeSellableMatches,
  createEmptyInventory,
  normalizeCanonicalItem,
  normalizeCategory,
  normalizeInventoryState,
  normalizeSlot,
} from './catalog';
import {
  GitHubConflictError,
  WorkerEnv,
  ensureOrphanBranchExists,
  getGitHubBinaryFile,
  getGitHubTextFile,
  putGitHubBase64File,
  putGitHubTextFile,
} from './github';
import { isVlmConfigured, runVlmRecognize, type VlmRecognizeRequest } from './vlm';

const WORKER_VERSION = '1.0.0';
const MAX_CONFLICT_RETRIES = 3;
const DEFAULT_CBG_GOLD_BRANCH = 'cbg-gold-data';
const DEFAULT_CBG_GOLD_PATH = 'cbg-gold.json';

// ============================================================================
// CORS & Security Helpers
// ============================================================================

function resolveAllowedOrigin(request: Request, env: WorkerEnv): string | null {
  const origin = request.headers.get('Origin');
  if (!origin) return '*';

  const configured = (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (configured.length === 0 || configured.includes('*')) {
    return origin;
  }
  if (configured.includes(origin)) {
    return origin;
  }
  // Support wildcard subdomain entries such as `https://*.ggezdota.com`
  for (const pattern of configured) {
    if (pattern.includes('://*.')) {
      const [scheme, hostSuffix] = pattern.split('://*.');
      if (
        scheme &&
        hostSuffix &&
        origin.startsWith(`${scheme}://`) &&
        origin.endsWith(`.${hostSuffix}`) &&
        origin.length > scheme.length + 3 + hostSuffix.length + 1
      ) {
        return origin;
      }
    }
  }
  // Allow same-origin or preview localhost ports cleanly
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) {
    return origin;
  }
  return null;
}

function corsHeaders(request: Request, env: WorkerEnv): Record<string, string> {
  const allowed = resolveAllowedOrigin(request, env);
  const headers: Record<string, string> = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-MHXY-Passcode',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (allowed) {
    headers['Access-Control-Allow-Origin'] = allowed;
  }
  return headers;
}

function jsonResponse(
  request: Request,
  env: WorkerEnv,
  payload: Record<string, unknown>,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders(request, env),
      ...(extraHeaders ?? {}),
    },
  });
}

async function sha256Bytes(text: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return new Uint8Array(digest);
}

async function verifyPasscode(request: Request, env: WorkerEnv): Promise<boolean> {
  const expected = env.WRITE_PASSCODE?.trim();
  if (!expected) return false;
  const provided = (request.headers.get('X-MHXY-Passcode') ?? '').trim();
  if (!provided) return false;

  const [a, b] = await Promise.all([sha256Bytes(expected), sha256Bytes(provided)]);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

function nowIso(): string {
  return new Date().toISOString();
}

// ============================================================================
// Inventory & Template Storage Operations
// ============================================================================

interface TemplateManifestEntry {
  id: string;
  category: string;
  item_name: string;
  file: string;
  created_at: string;
}

interface TemplateManifest {
  version: number;
  updated_at: string | null;
  templates: TemplateManifestEntry[];
}

async function ensureInventoryBranchInitialized(env: WorkerEnv): Promise<void> {
  const emptyInv = createEmptyInventory();
  const emptyManifest: TemplateManifest = {
    version: 1,
    updated_at: null,
    templates: [],
  };
  await ensureOrphanBranchExists(env, env.INVENTORY_BRANCH, [
    {
      path: 'README.md',
      content:
        '# MHXY Cloud Inventory Data Branch\n\n' +
        'Managed by `mhxy-bridge` Cloudflare Worker. Stores authoritative 5-account inventory (`inventory.json`) and shared custom icon templates (`custom_templates/`).\n',
    },
    {
      path: env.INVENTORY_PATH,
      content: JSON.stringify(emptyInv, null, 2) + '\n',
    },
    {
      path: `${env.TEMPLATES_DIR}/manifest.json`,
      content: JSON.stringify(emptyManifest, null, 2) + '\n',
    },
  ]);
}

async function readCloudInventory(env: WorkerEnv): Promise<{
  inventory: CloudInventoryState | null;
  sha: string | null;
}> {
  const rec = await getGitHubTextFile(env, env.INVENTORY_BRANCH, env.INVENTORY_PATH);
  if (!rec) {
    return { inventory: null, sha: null };
  }
  try {
    const parsed = JSON.parse(rec.text);
    return {
      inventory: normalizeInventoryState(parsed),
      sha: rec.sha,
    };
  } catch {
    return { inventory: createEmptyInventory(), sha: rec.sha };
  }
}

async function readTemplateManifest(env: WorkerEnv): Promise<{
  manifest: TemplateManifest;
  sha: string | null;
}> {
  const manifestPath = `${env.TEMPLATES_DIR}/manifest.json`;
  const rec = await getGitHubTextFile(env, env.INVENTORY_BRANCH, manifestPath);
  if (!rec) {
    return {
      manifest: { version: 1, updated_at: null, templates: [] },
      sha: null,
    };
  }
  try {
    const parsed = JSON.parse(rec.text) as Partial<TemplateManifest>;
    return {
      manifest: {
        version: Number(parsed.version ?? 1),
        updated_at: typeof parsed.updated_at === 'string' ? parsed.updated_at : null,
        templates: Array.isArray(parsed.templates) ? parsed.templates : [],
      },
      sha: rec.sha,
    };
  } catch {
    return {
      manifest: { version: 1, updated_at: null, templates: [] },
      sha: rec.sha,
    };
  }
}

interface InventoryMutationBody {
  op: 'apply' | 'adjust' | 'clear' | 'replace_all';
  slot?: number;
  mode?: 'merge' | 'replace_category' | 'replace_slot';
  category?: string;
  itemName?: string;
  item_name?: string;
  delta?: number;
  quantity?: number;
  items?: Array<{ category?: string; itemName?: string; item_name?: string; quantity?: number }>;
  inventory?: unknown;
}

function applyMutationToInventory(
  current: CloudInventoryState,
  body: InventoryMutationBody,
): { next: CloudInventoryState; summary: string } {
  const ts = nowIso();

  if (body.op === 'replace_all') {
    const next = normalizeInventoryState(body.inventory);
    next.updated_at = ts;
    return { next, summary: `replace_all (${next.total_items} items)` };
  }

  const slot = normalizeSlot(body.slot);
  if (!slot) {
    throw new Error('无效的账号槽位 slot（必须是 1~5）');
  }
  const next = normalizeInventoryState(current);
  const acc = next.accounts[String(slot)];

  if (body.op === 'clear') {
    if (body.category) {
      const cat = normalizeCategory(body.category);
      if (!cat) throw new Error(`无效的分类: ${body.category}`);
      acc.items[cat] = {};
      acc.updated_at = ts;
      next.updated_at = ts;
      return {
        next: normalizeInventoryState(next),
        summary: `clear slot=${slot} cat=${cat}`,
      };
    }
    acc.items = { 低级兽诀: {}, 低级内丹: {}, 法宝: {} };
    acc.updated_at = ts;
    next.updated_at = ts;
    return {
      next: normalizeInventoryState(next),
      summary: `clear slot=${slot}`,
    };
  }

  if (body.op === 'adjust') {
    const rawName = body.itemName ?? body.item_name ?? '';
    const norm = normalizeCanonicalItem(body.category, rawName);
    if (!norm) {
      throw new Error(`无效物品或分类: ${String(body.category)} / ${String(rawName)}`);
    }
    const bucket = acc.items[norm.category];
    const cur = bucket[norm.itemName] ?? 0;
    const hasQty = typeof body.quantity === 'number' && Number.isFinite(body.quantity);
    const hasDelta = typeof body.delta === 'number' && Number.isFinite(body.delta);
    if (!hasQty && !hasDelta) {
      throw new Error('adjust 操作需要提供 delta 或 quantity');
    }
    const updatedQty = hasQty
      ? Math.max(0, Math.floor(body.quantity!))
      : Math.max(0, cur + Math.floor(body.delta!));
    if (updatedQty <= 0) {
      delete bucket[norm.itemName];
    } else {
      bucket[norm.itemName] = updatedQty;
    }
    acc.updated_at = ts;
    next.updated_at = ts;
    return {
      next: normalizeInventoryState(next),
      summary: `adjust slot=${slot} ${norm.itemName}=${updatedQty}`,
    };
  }

  if (body.op === 'apply') {
    const mode = body.mode ?? 'merge';
    if (mode !== 'merge' && mode !== 'replace_category' && mode !== 'replace_slot') {
      throw new Error(`不支持的写入模式: ${String(mode)}`);
    }
    const explicitCat = body.category ? normalizeCategory(body.category) : null;
    const rawItems = Array.isArray(body.items) ? body.items : [];
    const normalizedEntries: Array<{ category: keyof typeof acc.items; itemName: string; quantity: number }> = [];
    const touchedCats = new Set<keyof typeof acc.items>();

    for (const item of rawItems) {
      if (!item) continue;
      const norm = normalizeCanonicalItem(
        item.category ?? explicitCat,
        item.itemName ?? item.item_name ?? '',
      );
      const qty = Math.floor(Number(item.quantity ?? 0));
      if (!norm || qty <= 0) continue;
      normalizedEntries.push({
        category: norm.category,
        itemName: norm.itemName,
        quantity: qty,
      });
      touchedCats.add(norm.category);
    }

    if (mode === 'replace_slot') {
      acc.items = { 低级兽诀: {}, 低级内丹: {}, 法宝: {} };
    } else if (mode === 'replace_category') {
      if (explicitCat) {
        acc.items[explicitCat] = {};
      } else {
        for (const c of touchedCats) {
          acc.items[c] = {};
        }
      }
    }

    for (const entry of normalizedEntries) {
      acc.items[entry.category][entry.itemName] =
        (acc.items[entry.category][entry.itemName] ?? 0) + entry.quantity;
    }

    acc.updated_at = ts;
    next.updated_at = ts;
    return {
      next: normalizeInventoryState(next),
      summary: `apply(${mode}) slot=${slot} +${normalizedEntries.length} items`,
    };
  }

  throw new Error(`未知操作 op: ${String((body as { op?: unknown }).op)}`);
}

// ============================================================================
// Route Handlers
// ============================================================================

async function handleBootstrap(request: Request, env: WorkerEnv): Promise<Response> {
  const [liveRec, cloudInvRes] = await Promise.all([
    getGitHubTextFile(env, env.LIVE_DATA_BRANCH, env.LIVE_SNAPSHOT_PATH),
    readCloudInventory(env).catch(() => ({ inventory: null, sha: null })),
  ]);

  if (!liveRec) {
    return jsonResponse(
      request,
      env,
      {
        ok: false,
        error: `未在 ${env.LIVE_DATA_BRANCH} 分支找到 ${env.LIVE_SNAPSHOT_PATH}`,
      },
      404,
    );
  }

  const snapshot = JSON.parse(liveRec.text) as Record<string, unknown>;
  const authoritativeInventory =
    cloudInvRes.inventory ?? normalizeInventoryState(snapshot.inventory);

  const scan = (snapshot.scan ?? {}) as Record<string, unknown>;
  const vacancies = Array.isArray(scan.vacancies)
    ? (scan.vacancies as Array<Record<string, unknown>>)
    : [];

  const mergedSnapshot = {
    ...snapshot,
    inventory: authoritativeInventory,
    sellable_matches: computeSellableMatches(vacancies, authoritativeInventory),
  };

  return jsonResponse(request, env, {
    ok: true,
    snapshot: mergedSnapshot,
    inventorySource: cloudInvRes.inventory ? 'inventory_branch' : 'live_snapshot_fallback',
    inventorySha: cloudInvRes.sha,
    vlmConfigured: isVlmConfigured(env),
    fetchedAt: nowIso(),
  });
}

async function handleGetInventory(request: Request, env: WorkerEnv): Promise<Response> {
  const res = await readCloudInventory(env);
  if (!res.inventory) {
    // Fallback to live-data snapshot inventory if inventory-data branch is not seeded yet
    const liveRec = await getGitHubTextFile(env, env.LIVE_DATA_BRANCH, env.LIVE_SNAPSHOT_PATH).catch(
      () => null,
    );
    if (liveRec) {
      try {
        const snap = JSON.parse(liveRec.text) as Record<string, unknown>;
        return jsonResponse(request, env, {
          ok: true,
          initialized: false,
          inventory: normalizeInventoryState(snap.inventory),
          sha: null,
        });
      } catch {
        // ignore
      }
    }
    return jsonResponse(request, env, {
      ok: true,
      initialized: false,
      inventory: createEmptyInventory(),
      sha: null,
    });
  }

  return jsonResponse(request, env, {
    ok: true,
    initialized: true,
    inventory: res.inventory,
    sha: res.sha,
  });
}

function resolveCbgGoldBranch(env: WorkerEnv): string {
  return (env.CBG_GOLD_BRANCH ?? DEFAULT_CBG_GOLD_BRANCH).trim() || DEFAULT_CBG_GOLD_BRANCH;
}

function resolveCbgGoldPath(env: WorkerEnv): string {
  return (env.CBG_GOLD_PATH ?? DEFAULT_CBG_GOLD_PATH).trim() || DEFAULT_CBG_GOLD_PATH;
}

async function handleGetCbgGold(request: Request, env: WorkerEnv): Promise<Response> {
  const branch = resolveCbgGoldBranch(env);
  const filePath = resolveCbgGoldPath(env);
  const fetchedAt = nowIso();

  const rec = await getGitHubTextFile(env, branch, filePath);
  if (!rec) {
    return jsonResponse(request, env, {
      ok: true,
      initialized: false,
      snapshot: null,
      sha: null,
      fetchedAt,
    });
  }

  let snapshot: unknown;
  try {
    snapshot = JSON.parse(rec.text);
  } catch {
    return jsonResponse(request, env, {
      ok: true,
      initialized: false,
      snapshot: null,
      sha: rec.sha || null,
      fetchedAt,
    });
  }

  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    return jsonResponse(request, env, {
      ok: true,
      initialized: false,
      snapshot: null,
      sha: rec.sha || null,
      fetchedAt,
    });
  }

  return jsonResponse(request, env, {
    ok: true,
    initialized: true,
    snapshot,
    sha: rec.sha || null,
    fetchedAt,
  });
}

async function handleMutateInventory(request: Request, env: WorkerEnv): Promise<Response> {
  const body = (await request.json().catch(() => null)) as InventoryMutationBody | null;
  if (!body || typeof body !== 'object') {
    return jsonResponse(request, env, { ok: false, error: '请求体必须是 JSON 对象' }, 400);
  }

  await ensureInventoryBranchInitialized(env);

  let lastErr: unknown = null;
  for (let attempt = 0; attempt < MAX_CONFLICT_RETRIES; attempt += 1) {
    try {
      const { inventory: current, sha } = await readCloudInventory(env);
      const baseInv = current ?? createEmptyInventory();
      const { next, summary } = applyMutationToInventory(baseInv, body);
      const serialized = JSON.stringify(next, null, 2) + '\n';
      const commitRes = await putGitHubTextFile(
        env,
        env.INVENTORY_BRANCH,
        env.INVENTORY_PATH,
        serialized,
        `chore(inventory): ${summary} (${next.total_items} total)`,
        sha ?? undefined,
      );
      return jsonResponse(request, env, {
        ok: true,
        inventory: next,
        sha: commitRes.sha,
        commitSha: commitRes.commitSha,
      });
    } catch (err) {
      if (err instanceof GitHubConflictError && attempt < MAX_CONFLICT_RETRIES - 1) {
        lastErr = err;
        continue;
      }
      throw err;
    }
  }

  throw lastErr ?? new Error('并发写入冲突，请重试');
}

async function handleListTemplates(request: Request, env: WorkerEnv): Promise<Response> {
  const { manifest } = await readTemplateManifest(env);
  const origin = new URL(request.url).origin;
  const templates = manifest.templates.map((t) => ({
    id: t.id || t.file,
    category: t.category,
    item_name: t.item_name,
    file: t.file,
    created_at: t.created_at,
    image_url: `${origin}/api/templates/image?file=${encodeURIComponent(t.file)}`,
  }));
  return jsonResponse(request, env, {
    ok: true,
    updated_at: manifest.updated_at,
    templates,
  });
}

async function handleTemplateImage(request: Request, env: WorkerEnv): Promise<Response> {
  const url = new URL(request.url);
  const relFile = (url.searchParams.get('file') ?? '').trim().replace(/^\/+/, '');
  if (!relFile || relFile.includes('..') || !/\.(png|jpg|jpeg|webp)$/i.test(relFile)) {
    return jsonResponse(request, env, { ok: false, error: '无效的模板文件路径' }, 400);
  }
  const fullPath = `${env.TEMPLATES_DIR}/${relFile}`;
  const bytes = await getGitHubBinaryFile(env, env.INVENTORY_BRANCH, fullPath);
  if (!bytes) {
    return jsonResponse(request, env, { ok: false, error: '模板图片不存在' }, 404);
  }
  const ext = relFile.split('.').pop()?.toLowerCase() ?? 'png';
  const contentType =
    ext === 'jpg' || ext === 'jpeg'
      ? 'image/jpeg'
      : ext === 'webp'
        ? 'image/webp'
        : 'image/png';

  const bodyBuf = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;

  return new Response(bodyBuf, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': 'public, max-age=86400',
      ...corsHeaders(request, env),
    },
  });
}

async function handleLearnTemplate(request: Request, env: WorkerEnv): Promise<Response> {
  const body = (await request.json().catch(() => null)) as {
    category?: string;
    itemName?: string;
    item_name?: string;
    imageDataUrl?: string;
  } | null;

  if (!body) {
    return jsonResponse(request, env, { ok: false, error: '无效的 JSON 请求体' }, 400);
  }

  const norm = normalizeCanonicalItem(body.category, body.itemName ?? body.item_name ?? '');
  if (!norm) {
    return jsonResponse(request, env, { ok: false, error: '无效的物品分类或标准名称' }, 400);
  }

  const dataUrl = String(body.imageDataUrl ?? '');
  const m = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
  if (!m) {
    return jsonResponse(request, env, { ok: false, error: '无效的图片 DataURL（需 PNG/JPG/WebP）' }, 400);
  }
  const ext = m[1].toLowerCase() === 'jpeg' ? 'jpg' : m[1].toLowerCase();
  const base64Body = m[2].replace(/\s+/g, '');
  if (base64Body.length > 350_000) {
    return jsonResponse(request, env, { ok: false, error: '模板小图过大（限制 <256KB）' }, 400);
  }

  await ensureInventoryBranchInitialized(env);

  const catSlug = CATEGORY_SLUG[norm.category];
  const rand = crypto.randomUUID().slice(0, 8);
  const id = `tpl_${Date.now()}_${rand}`;
  const relFile = `${catSlug}/${id}.${ext}`;
  const fullPath = `${env.TEMPLATES_DIR}/${relFile}`;

  await putGitHubBase64File(
    env,
    env.INVENTORY_BRANCH,
    fullPath,
    base64Body,
    `chore(templates): add ${norm.category}/${norm.itemName} (${id})`,
  );

  // Update manifest.json with retry on 409
  const manifestPath = `${env.TEMPLATES_DIR}/manifest.json`;
  const createdAt = nowIso();
  const entry: TemplateManifestEntry = {
    id,
    category: norm.category,
    item_name: norm.itemName,
    file: relFile,
    created_at: createdAt,
  };

  let templateCount = 1;
  for (let attempt = 0; attempt < MAX_CONFLICT_RETRIES; attempt += 1) {
    try {
      const { manifest, sha } = await readTemplateManifest(env);
      const nextTemplates = [...manifest.templates, entry];
      // Cap per-item custom templates at 8 (keep latest) to keep repo & download light
      const perItemIndices: number[] = [];
      nextTemplates.forEach((t, idx) => {
        if (t.category === norm.category && t.item_name === norm.itemName) {
          perItemIndices.push(idx);
        }
      });
      const dropSet = new Set(
        perItemIndices.length > 8
          ? perItemIndices.slice(0, perItemIndices.length - 8)
          : [],
      );
      const pruned = nextTemplates.filter((_, idx) => !dropSet.has(idx));
      templateCount = pruned.filter(
        (t) => t.category === norm.category && t.item_name === norm.itemName,
      ).length;

      const updatedManifest: TemplateManifest = {
        version: 1,
        updated_at: createdAt,
        templates: pruned,
      };
      await putGitHubTextFile(
        env,
        env.INVENTORY_BRANCH,
        manifestPath,
        JSON.stringify(updatedManifest, null, 2) + '\n',
        `chore(templates): register ${norm.itemName}`,
        sha ?? undefined,
      );
      break;
    } catch (err) {
      if (err instanceof GitHubConflictError && attempt < MAX_CONFLICT_RETRIES - 1) {
        continue;
      }
      throw err;
    }
  }

  const origin = new URL(request.url).origin;
  return jsonResponse(request, env, {
    ok: true,
    category: norm.category,
    itemName: norm.itemName,
    templateCount,
    template: {
      ...entry,
      image_url: `${origin}/api/templates/image?file=${encodeURIComponent(relFile)}`,
    },
  });
}

// ============================================================================
// Worker Entrypoint
// ============================================================================

export default {
  async fetch(request: Request, env: WorkerEnv): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: corsHeaders(request, env),
      });
    }

    const url = new URL(request.url);
    const pathname = url.pathname.replace(/\/+$/, '') || '/';

    try {
      // Public read-only endpoints
      if (request.method === 'GET' && pathname === '/api/health') {
        return jsonResponse(request, env, {
          ok: true,
          version: WORKER_VERSION,
          owner: env.GITHUB_OWNER,
          repo: env.GITHUB_REPO,
          liveDataBranch: env.LIVE_DATA_BRANCH,
          inventoryBranch: env.INVENTORY_BRANCH,
          cbgGoldBranch: resolveCbgGoldBranch(env),
          tokenConfigured: Boolean(env.GITHUB_TOKEN?.trim()),
          passcodeConfigured: Boolean(env.WRITE_PASSCODE?.trim()),
          vlmConfigured: isVlmConfigured(env),
          categories: CATEGORY_ORDER,
        });
      }

      if (request.method === 'GET' && pathname === '/api/bootstrap') {
        return await handleBootstrap(request, env);
      }

      if (request.method === 'GET' && pathname === '/api/inventory') {
        return await handleGetInventory(request, env);
      }

      if (request.method === 'GET' && pathname === '/api/cbg-gold') {
        return await handleGetCbgGold(request, env);
      }

      if (request.method === 'GET' && pathname === '/api/templates') {
        return await handleListTemplates(request, env);
      }

      if (request.method === 'GET' && pathname === '/api/templates/image') {
        return await handleTemplateImage(request, env);
      }

      // Passcode-protected write & AI endpoints
      if (
        request.method === 'POST' &&
        (pathname === '/api/auth/verify' ||
          pathname === '/api/inventory/mutate' ||
          pathname === '/api/templates/learn' ||
          pathname === '/api/vlm/recognize')
      ) {
        if (!env.WRITE_PASSCODE?.trim()) {
          return jsonResponse(
            request,
            env,
            { ok: false, error: 'Worker 尚未配置 WRITE_PASSCODE 密钥' },
            503,
          );
        }

        const authed = await verifyPasscode(request, env);
        if (!authed) {
          return jsonResponse(
            request,
            env,
            { ok: false, code: 'unauthorized', error: '口令不正确或已失效，请重新输入' },
            401,
          );
        }

        if (pathname === '/api/auth/verify') {
          return jsonResponse(request, env, {
            ok: true,
            vlmConfigured: isVlmConfigured(env),
            vlmModel: env.VLM_MODEL?.trim() || null,
          });
        }

        if (pathname === '/api/inventory/mutate') {
          return await handleMutateInventory(request, env);
        }

        if (pathname === '/api/templates/learn') {
          return await handleLearnTemplate(request, env);
        }

        if (pathname === '/api/vlm/recognize') {
          const body = (await request.json().catch(() => null)) as VlmRecognizeRequest | null;
          if (!body || (body.mode !== 'cells' && body.mode !== 'full')) {
            return jsonResponse(
              request,
              env,
              { ok: false, error: '无效的识别模式（支持 cells / full）' },
              400,
            );
          }
          const result = await runVlmRecognize(env, body);
          return jsonResponse(request, env, result);
        }
      }

      return jsonResponse(request, env, { ok: false, error: `Not found: ${pathname}` }, 404);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return jsonResponse(request, env, { ok: false, error: message }, 500);
    }
  },
};
