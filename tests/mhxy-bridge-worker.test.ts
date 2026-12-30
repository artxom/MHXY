import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../workers/mhxy-bridge/src/index';
import type { WorkerEnv } from '../workers/mhxy-bridge/src/github';
import { utf8ToBase64 } from '../workers/mhxy-bridge/src/github';

function createEnv(overrides?: Partial<WorkerEnv>): WorkerEnv {
  return {
    GITHUB_OWNER: 'artxom',
    GITHUB_REPO: 'MHXY',
    LIVE_DATA_BRANCH: 'live-data',
    LIVE_SNAPSHOT_PATH: 'snapshot.json',
    INVENTORY_BRANCH: 'inventory-data',
    INVENTORY_PATH: 'inventory.json',
    TEMPLATES_DIR: 'custom_templates',
    ALLOWED_ORIGINS: 'https://artxom.github.io',
    GITHUB_TOKEN: 'ghp_test_token',
    WRITE_PASSCODE: 'my-secret-pin',
    VLM_BASE_URL: 'https://vlm.example.com/v1',
    VLM_API_KEY: 'sk-vlm-test',
    VLM_MODEL: 'qwen-vl-max',
    ...overrides,
  };
}

describe('Cloudflare Worker mhxy-bridge', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('serves public /api/health with CORS headers including wildcard custom subdomains', async () => {
    const req = new Request('https://api.ggezdota.com/api/health', {
      headers: { Origin: 'https://mhxy.ggezdota.com' },
    });
    const resp = await worker.fetch(
      req,
      createEnv({
        ALLOWED_ORIGINS: 'https://artxom.github.io,https://ggezdota.com,https://*.ggezdota.com',
      }),
    );
    expect(resp.status).toBe(200);
    expect(resp.headers.get('Access-Control-Allow-Origin')).toBe(
      'https://mhxy.ggezdota.com',
    );
    const body = (await resp.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.vlmConfigured).toBe(true);
    expect(body.inventoryBranch).toBe('inventory-data');
    expect(body.cbgGoldBranch).toBe('cbg-gold-data');
  });

  it('enforces passcode verification on /api/auth/verify', async () => {
    const env = createEnv();

    const badResp = await worker.fetch(
      new Request('https://mhxy-api.example.com/api/auth/verify', {
        method: 'POST',
        headers: { 'X-MHXY-Passcode': 'wrong-pin' },
        body: '{}',
      }),
      env,
    );
    expect(badResp.status).toBe(401);

    const okResp = await worker.fetch(
      new Request('https://mhxy-api.example.com/api/auth/verify', {
        method: 'POST',
        headers: { 'X-MHXY-Passcode': 'my-secret-pin' },
        body: '{}',
      }),
      env,
    );
    expect(okResp.status).toBe(200);
    const body = (await okResp.json()) as Record<string, unknown>;
    expect(body.ok).toBe(true);
    expect(body.vlmConfigured).toBe(true);
  });

  it('mutates cloud inventory and retries automatically on GitHub 409 SHA conflict', async () => {
    const env = createEnv();
    let putCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = init?.method ?? 'GET';

      if (url.includes('/git/ref/heads/inventory-data')) {
        return new Response(JSON.stringify({ ref: 'refs/heads/inventory-data' }), {
          status: 200,
        });
      }

      if (url.includes('/contents/inventory.json') && method === 'GET') {
        const currentInv = {
          version: 1,
          updated_at: null,
          total_items: 2,
          accounts: {
            '1': { items: { 低级兽诀: { 必杀: 2 }, 低级内丹: {}, 法宝: {} } },
          },
        };
        return new Response(
          JSON.stringify({
            sha: putCalls === 0 ? 'sha-old' : 'sha-fresh',
            encoding: 'base64',
            content: utf8ToBase64(JSON.stringify(currentInv)),
          }),
          { status: 200 },
        );
      }

      if (url.includes('/contents/inventory.json') && method === 'PUT') {
        putCalls += 1;
        if (putCalls === 1) {
          return new Response(JSON.stringify({ message: 'conflict' }), { status: 409 });
        }
        return new Response(
          JSON.stringify({
            content: { sha: 'sha-committed' },
            commit: { sha: 'abc123456789' },
          }),
          { status: 200 },
        );
      }

      return new Response('unexpected url ' + url, { status: 500 });
    });

    const resp = await worker.fetch(
      new Request('https://mhxy-api.example.com/api/inventory/mutate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-MHXY-Passcode': 'my-secret-pin',
        },
        body: JSON.stringify({
          op: 'adjust',
          slot: 1,
          category: '低级兽诀',
          itemName: '必杀',
          delta: -1,
        }),
      }),
      env,
    );

    expect(resp.status).toBe(200);
    expect(putCalls).toBe(2);
    const data = (await resp.json()) as {
      ok: boolean;
      inventory: { total_items: number; accounts: Record<string, { items: Record<string, Record<string, number>> }> };
      commitSha: string;
    };
    expect(data.ok).toBe(true);
    expect(data.commitSha).toBe('abc1234');
    expect(data.inventory.total_items).toBe(1);
    expect(data.inventory.accounts['1'].items['低级兽诀']['必杀']).toBe(1);
  });

  it('proxies VLM cells recognition and normalizes canonical items while rejecting 法宝碎片', async () => {
    const env = createEnv();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  cells: [
                    {
                      index: 1,
                      category: '低级兽诀',
                      item_name: '偷袭',
                      quantity: 1,
                      confidence: 0.96,
                      is_non_target: false,
                    },
                    {
                      index: 2,
                      category: '法宝',
                      item_name: '风袋',
                      quantity: 6,
                      confidence: 0.92,
                      is_non_target: false,
                    },
                    {
                      index: 3,
                      category: '法宝',
                      item_name: '法宝碎片',
                      quantity: 15,
                      confidence: 0.95,
                      is_non_target: false,
                    },
                  ],
                }),
              },
            },
          ],
        }),
        { status: 200 },
      );
    });

    const resp = await worker.fetch(
      new Request('https://mhxy-api.example.com/api/vlm/recognize', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-MHXY-Passcode': 'my-secret-pin',
        },
        body: JSON.stringify({
          mode: 'cells',
          imageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
          cells: [
            { index: 1, cellId: 'c1' },
            { index: 2, cellId: 'c2' },
            { index: 3, cellId: 'c3' },
          ],
        }),
      }),
      env,
    );

    expect(resp.status).toBe(200);
    const data = (await resp.json()) as {
      ok: boolean;
      predictions: Array<{
        cellId: string;
        itemName: string | null;
        quantity: number;
        isNonTarget: boolean;
      }>;
    };
    expect(data.ok).toBe(true);
    expect(data.predictions[0]).toMatchObject({
      cellId: 'c1',
      itemName: '偷袭',
      quantity: 1,
      isNonTarget: false,
    });
    expect(data.predictions[1]).toMatchObject({
      cellId: 'c2',
      itemName: '风袋·精华',
      quantity: 6,
      isNonTarget: false,
    });
    expect(data.predictions[2]).toMatchObject({
      cellId: 'c3',
      itemName: null,
      isNonTarget: true,
    });
  });

  it('serves GET /api/cbg-gold cleanly for 404 uninitialized, 200 initialized, and malformed JSON (never 500)', async () => {
    const env = createEnv({
      CBG_GOLD_BRANCH: 'cbg-gold-data',
      CBG_GOLD_PATH: 'cbg-gold.json',
    });

    // 1. 404 branch/file missing -> HTTP 200 { ok: true, initialized: false, snapshot: null }
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ message: 'Not Found' }), { status: 404 }),
    );
    const missingResp = await worker.fetch(
      new Request('https://mhxy-api.example.com/api/cbg-gold'),
      env,
    );
    expect(missingResp.status).toBe(200);
    const missingBody = (await missingResp.json()) as Record<string, unknown>;
    expect(missingBody).toMatchObject({
      ok: true,
      initialized: false,
      snapshot: null,
      sha: null,
    });
    expect(typeof missingBody.fetchedAt).toBe('string');

    // 2. 200 valid snapshot JSON -> HTTP 200 { ok: true, initialized: true, snapshot, sha }
    const sampleSnapshot = {
      schema_version: 1,
      server: { server_id: 213, area_name: '四区', server_name: '胭脂雪' },
      scan: { status: 'ok', qualified_count: 1 },
      listings: [],
    };
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (input) => {
      const url = typeof input === 'string' ? input : input.toString();
      expect(url).toContain('/contents/cbg-gold.json?ref=cbg-gold-data');
      return new Response(
        JSON.stringify({
          sha: 'cbg-sha-001',
          encoding: 'base64',
          content: utf8ToBase64(JSON.stringify(sampleSnapshot)),
        }),
        { status: 200 },
      );
    });
    const okResp = await worker.fetch(
      new Request('https://mhxy-api.example.com/api/cbg-gold'),
      env,
    );
    expect(okResp.status).toBe(200);
    const okBody = (await okResp.json()) as {
      ok: boolean;
      initialized: boolean;
      sha: string;
      snapshot: { server: { server_id: number } };
    };
    expect(okBody.ok).toBe(true);
    expect(okBody.initialized).toBe(true);
    expect(okBody.sha).toBe('cbg-sha-001');
    expect(okBody.snapshot.server.server_id).toBe(213);

    // 3. Malformed JSON in branch -> HTTP 200 { ok: true, initialized: false, snapshot: null } (never 500)
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          sha: 'cbg-sha-bad',
          encoding: 'base64',
          content: utf8ToBase64('{not-valid-json'),
        }),
        { status: 200 },
      ),
    );
    const badJsonResp = await worker.fetch(
      new Request('https://mhxy-api.example.com/api/cbg-gold'),
      env,
    );
    expect(badJsonResp.status).toBe(200);
    const badJsonBody = (await badJsonResp.json()) as Record<string, unknown>;
    expect(badJsonBody).toMatchObject({
      ok: true,
      initialized: false,
      snapshot: null,
      sha: 'cbg-sha-bad',
    });
  });
});
