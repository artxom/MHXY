export interface WorkerEnv {
  GITHUB_OWNER: string;
  GITHUB_REPO: string;
  LIVE_DATA_BRANCH: string;
  LIVE_SNAPSHOT_PATH: string;
  INVENTORY_BRANCH: string;
  INVENTORY_PATH: string;
  CBG_GOLD_BRANCH?: string;
  CBG_GOLD_PATH?: string;
  TEMPLATES_DIR: string;
  ALLOWED_ORIGINS?: string;
  GITHUB_TOKEN?: string;
  WRITE_PASSCODE?: string;
  VLM_BASE_URL?: string;
  VLM_API_KEY?: string;
  VLM_MODEL?: string;
}

const GITHUB_API = 'https://api.github.com';

export function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(bytes.length, i + chunkSize));
    let piece = '';
    for (let j = 0; j < sub.length; j += 1) {
      piece += String.fromCharCode(sub[j]);
    }
    binary += piece;
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const cleaned = b64.replace(/\s+/g, '');
  const binary = atob(cleaned);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function utf8ToBase64(text: string): string {
  return bytesToBase64(new TextEncoder().encode(text));
}

export function base64ToUtf8(b64: string): string {
  return new TextDecoder().decode(base64ToBytes(b64));
}

function encodePathSegments(filePath: string): string {
  return filePath
    .replace(/^\/+/, '')
    .split('/')
    .filter(Boolean)
    .map(encodeURIComponent)
    .join('/');
}

function githubHeaders(env: WorkerEnv, accept = 'application/vnd.github+json'): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: accept,
    'User-Agent': 'MHXY-Bridge-Worker/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (env.GITHUB_TOKEN && env.GITHUB_TOKEN.trim()) {
    headers.Authorization = `Bearer ${env.GITHUB_TOKEN.trim()}`;
  }
  return headers;
}

export interface GitHubFileRecord {
  text: string;
  sha: string;
}

export async function getGitHubTextFile(
  env: WorkerEnv,
  branch: string,
  filePath: string,
): Promise<GitHubFileRecord | null> {
  const url = `${GITHUB_API}/repos/${encodeURIComponent(env.GITHUB_OWNER)}/${encodeURIComponent(env.GITHUB_REPO)}/contents/${encodePathSegments(filePath)}?ref=${encodeURIComponent(branch)}`;
  const resp = await fetch(url, {
    headers: githubHeaders(env),
  });

  if (resp.status === 404) {
    return null;
  }
  if (!resp.ok) {
    const errBody = await resp.text().catch(() => '');
    throw new Error(`GitHub GET ${branch}:${filePath} failed (${resp.status}): ${errBody.slice(0, 240)}`);
  }

  const data = (await resp.json()) as {
    sha?: string;
    content?: string;
    encoding?: string;
    download_url?: string;
  };

  const sha = String(data.sha ?? '');
  if (typeof data.content === 'string' && data.encoding === 'base64') {
    return { text: base64ToUtf8(data.content), sha };
  }

  // Fallback for files > 1MB where GitHub omits inline content
  if (typeof data.download_url === 'string' && data.download_url) {
    const rawResp = await fetch(data.download_url, {
      headers: githubHeaders(env, 'application/octet-stream'),
    });
    if (rawResp.ok) {
      return { text: await rawResp.text(), sha };
    }
  }

  throw new Error(`GitHub GET ${branch}:${filePath} returned unsupported encoding`);
}

export async function getGitHubBinaryFile(
  env: WorkerEnv,
  branch: string,
  filePath: string,
): Promise<Uint8Array | null> {
  const url = `${GITHUB_API}/repos/${encodeURIComponent(env.GITHUB_OWNER)}/${encodeURIComponent(env.GITHUB_REPO)}/contents/${encodePathSegments(filePath)}?ref=${encodeURIComponent(branch)}`;
  const resp = await fetch(url, {
    headers: githubHeaders(env),
  });

  if (resp.status === 404) return null;
  if (!resp.ok) {
    throw new Error(`GitHub binary GET ${branch}:${filePath} failed (${resp.status})`);
  }

  const data = (await resp.json()) as { content?: string; encoding?: string; download_url?: string };
  if (typeof data.content === 'string' && data.encoding === 'base64') {
    return base64ToBytes(data.content);
  }
  if (typeof data.download_url === 'string' && data.download_url) {
    const rawResp = await fetch(data.download_url);
    if (rawResp.ok) {
      return new Uint8Array(await rawResp.arrayBuffer());
    }
  }
  return null;
}

export async function ensureOrphanBranchExists(
  env: WorkerEnv,
  branch: string,
  initialFiles: Array<{ path: string; content: string }>,
): Promise<void> {
  if (!env.GITHUB_TOKEN?.trim()) {
    throw new Error('Worker 未配置 GITHUB_TOKEN 密钥，无法写入仓库');
  }

  const refUrl = `${GITHUB_API}/repos/${encodeURIComponent(env.GITHUB_OWNER)}/${encodeURIComponent(env.GITHUB_REPO)}/git/ref/heads/${encodeURIComponent(branch)}`;
  const checkResp = await fetch(refUrl, { headers: githubHeaders(env) });
  if (checkResp.ok) return;
  if (checkResp.status !== 404) {
    const txt = await checkResp.text().catch(() => '');
    throw new Error(`检查分支 ${branch} 失败 (${checkResp.status}): ${txt.slice(0, 200)}`);
  }

  // Create a clean orphan tree -> commit -> ref without touching `main`
  const treeResp = await fetch(
    `${GITHUB_API}/repos/${encodeURIComponent(env.GITHUB_OWNER)}/${encodeURIComponent(env.GITHUB_REPO)}/git/trees`,
    {
      method: 'POST',
      headers: { ...githubHeaders(env), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tree: initialFiles.map((f) => ({
          path: f.path,
          mode: '100644',
          type: 'blob',
          content: f.content,
        })),
      }),
    },
  );
  if (!treeResp.ok) {
    const txt = await treeResp.text().catch(() => '');
    throw new Error(`初始化 ${branch} 树对象失败 (${treeResp.status}): ${txt.slice(0, 200)}`);
  }
  const treeData = (await treeResp.json()) as { sha: string };

  const commitResp = await fetch(
    `${GITHUB_API}/repos/${encodeURIComponent(env.GITHUB_OWNER)}/${encodeURIComponent(env.GITHUB_REPO)}/git/commits`,
    {
      method: 'POST',
      headers: { ...githubHeaders(env), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: `chore(${branch}): initialize cloud inventory branch`,
        tree: treeData.sha,
        parents: [],
      }),
    },
  );
  if (!commitResp.ok) {
    const txt = await commitResp.text().catch(() => '');
    throw new Error(`初始化 ${branch} 提交失败 (${commitResp.status}): ${txt.slice(0, 200)}`);
  }
  const commitData = (await commitResp.json()) as { sha: string };

  const createRefResp = await fetch(
    `${GITHUB_API}/repos/${encodeURIComponent(env.GITHUB_OWNER)}/${encodeURIComponent(env.GITHUB_REPO)}/git/refs`,
    {
      method: 'POST',
      headers: { ...githubHeaders(env), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ref: `refs/heads/${branch}`,
        sha: commitData.sha,
      }),
    },
  );
  // 422 means another concurrent request just created the branch; safe to continue
  if (!createRefResp.ok && createRefResp.status !== 422) {
    const txt = await createRefResp.text().catch(() => '');
    throw new Error(`创建分支 ${branch} 失败 (${createRefResp.status}): ${txt.slice(0, 200)}`);
  }
}

export class GitHubConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitHubConflictError';
  }
}

export async function putGitHubBase64File(
  env: WorkerEnv,
  branch: string,
  filePath: string,
  base64Content: string,
  message: string,
  sha?: string,
): Promise<{ sha: string; commitSha: string }> {
  if (!env.GITHUB_TOKEN?.trim()) {
    throw new Error('Worker 未配置 GITHUB_TOKEN 密钥，无法写入仓库');
  }
  const url = `${GITHUB_API}/repos/${encodeURIComponent(env.GITHUB_OWNER)}/${encodeURIComponent(env.GITHUB_REPO)}/contents/${encodePathSegments(filePath)}`;
  const body: Record<string, unknown> = {
    message,
    content: base64Content,
    branch,
    committer: {
      name: 'MHXY Cloud Bridge',
      email: 'mhxy-bridge@users.noreply.github.com',
    },
  };
  if (sha) {
    body.sha = sha;
  }

  const resp = await fetch(url, {
    method: 'PUT',
    headers: { ...githubHeaders(env), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });

  if (resp.status === 409) {
    throw new GitHubConflictError(`SHA conflict writing ${branch}:${filePath}`);
  }
  if (!resp.ok) {
    const txt = await resp.text().catch(() => '');
    throw new Error(`GitHub PUT ${branch}:${filePath} failed (${resp.status}): ${txt.slice(0, 240)}`);
  }

  const data = (await resp.json()) as {
    content?: { sha?: string };
    commit?: { sha?: string };
  };
  return {
    sha: String(data.content?.sha ?? ''),
    commitSha: String(data.commit?.sha ?? '').slice(0, 7),
  };
}

export async function putGitHubTextFile(
  env: WorkerEnv,
  branch: string,
  filePath: string,
  text: string,
  message: string,
  sha?: string,
): Promise<{ sha: string; commitSha: string }> {
  return putGitHubBase64File(env, branch, filePath, utf8ToBase64(text), message, sha);
}
