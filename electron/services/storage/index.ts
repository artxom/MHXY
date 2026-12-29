import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  CreateChatSessionInput,
  CreateMemoryInput,
  CreateSquadInput,
  SaveCharacterSnapshotInput,
  SearchQueryInput,
  UpdateCharacterInput,
  UpdateMemoryInput,
  UpdateSquadInput,
} from '../../../src/shared/ipc';
import type {
  AppSettings,
  CalculationLogRecord,
  CharacterRecord,
  CharacterSnapshot,
  ChatMessageRecord,
  ChatSessionRecord,
  LevelBracket,
  MemoryCategory,
  MemoryEntry,
  PlayGoal,
  RoleArchetype,
  ServerPrices,
  SquadRecord,
  ToolCallTrace,
} from '../../../src/shared/types';
import { SqlJsDatabase, type SqlRow } from './db';
import { computeSnapshotDiff } from './diff';
import type {
  AppendChatMessageInput,
  LogCalculationInput,
  StorageInternalApi,
  StorageServiceOptions,
} from './internal-api';
import { CjkSearchIndex } from './search';
import { SyncWorkspaceManager } from './workspace';

const MEMORY_CATEGORY_LABELS: Record<MemoryCategory, string> = {
  budget: '预算约束',
  speed_goal: '配速目标',
  adopted_plan: '已采纳方案',
  shopping_list: '待购清单',
  milestone: '历史里程碑',
  preference: '偏好与习惯',
  other: '其他备注',
};

const MEMORY_CATEGORY_ORDER: MemoryCategory[] = [
  'budget',
  'speed_goal',
  'adopted_plan',
  'shopping_list',
  'milestone',
  'preference',
  'other',
];

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function parseJsonSafe<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== 'string' || !raw) {
    return fallback;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function buildDefaultSettings(defaultWorkspaceDir: string): AppSettings {
  return {
    syncWorkspaceDir: path.resolve(defaultWorkspaceDir),
    activePriceProfile: 'default-server',
    theme: 'dark',
    llm: {
      reasoning: {
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: '',
        model: 'deepseek-reasoner',
        temperature: 0.3,
        maxTokens: 4096,
        timeoutMs: 120000,
      },
      fast: {
        baseUrl: 'https://api.deepseek.com/v1',
        apiKey: '',
        model: 'deepseek-chat',
        temperature: 0.2,
        maxTokens: 2048,
        timeoutMs: 45000,
      },
      autoDistillMemory: true,
      contextTopK: 6,
    },
  };
}

function mergeSettings(
  base: AppSettings,
  patch?: Partial<AppSettings> | null,
): AppSettings {
  if (!patch) return base;
  return {
    ...base,
    ...patch,
    llm: {
      ...base.llm,
      ...(patch.llm ?? {}),
      reasoning: {
        ...base.llm.reasoning,
        ...(patch.llm?.reasoning ?? {}),
      },
      fast: {
        ...base.llm.fast,
        ...(patch.llm?.fast ?? {}),
      },
    },
  };
}

function snapshotSemanticFingerprint(snap: CharacterSnapshot): string {
  return JSON.stringify({
    basic: snap.basic,
    currency: snap.currency,
    panel: snap.panel,
    equipments: snap.equipments,
    qiling: snap.qiling,
    starChart: snap.starChart,
    lunhui: snap.lunhui,
    fabao: snap.fabao,
    pets: snap.pets,
    cultivation: snap.cultivation,
    meridians: snap.meridians,
    potentials: snap.potentials,
    mounts: snap.mounts ?? [],
  });
}

function buildSnapshotSearchText(snapshot: CharacterSnapshot): string {
  const stunts = new Set<string>();
  const effects = new Set<string>();
  const gemLabels: string[] = [];

  for (const eq of snapshot.equipments) {
    for (const st of eq.stunts) stunts.add(st);
    for (const fx of eq.specialEffects) effects.add(fx);
    for (const g of eq.gems) {
      if (g.gemType && g.level > 0) {
        gemLabels.push(`${g.level}级${g.gemType}`);
      }
    }
  }

  const petSummary = snapshot.pets
    .map(
      (p) =>
        `${p.name}(${p.species}, 速${p.stats.speed}, ${p.skills.map((s) => s.name).join('/')})`,
    )
    .join('；');

  const fabaoSummary = snapshot.fabao
    .filter((f) => f.level >= 5)
    .map((f) => `${f.name}${f.level}级(${f.sixiang})`)
    .join('、');

  return [
    `角色 ${snapshot.basic.name} ${snapshot.basic.serverName} ${snapshot.basic.level}级 ${snapshot.basic.sect} (${snapshot.basic.role})`,
    `综合评分 ${snapshot.basic.score} 售价 ${snapshot.basic.priceRmb}元`,
    `面板: 气血${snapshot.panel.hp} 物伤${snapshot.panel.physAtk} 物防${snapshot.panel.physDef} 法伤${snapshot.panel.magicAtk} 法防${snapshot.panel.magicDef} 速度${snapshot.panel.speed}`,
    `货币: 银币${snapshot.currency.silver} 金币${snapshot.currency.gold}`,
    `特技: ${Array.from(stunts).join('、') || '无'}`,
    `特效: ${Array.from(effects).join('、') || '无'}`,
    `宝石: ${gemLabels.join('、')}`,
    `器灵: ${snapshot.qiling.activeSetName ?? '无'} (${snapshot.qiling.activePieceCount}件)`,
    `星盘: ${snapshot.starChart.activeSkillName ?? '无'} 星印${snapshot.starChart.xingyins.length}个 轮回令${snapshot.lunhui.length}个`,
    `法宝: ${fabaoSummary}`,
    `召唤灵: ${petSummary}`,
  ].join('\n');
}

function rowToSquad(row: SqlRow): SquadRecord {
  return {
    id: String(row.id),
    name: String(row.name),
    bracket: Number(row.bracket) as LevelBracket,
    goal: String(row.goal) as PlayGoal,
    serverName: row.server_name ? String(row.server_name) : undefined,
    budgetGold: row.budget_gold !== null ? Number(row.budget_gold) : undefined,
    budgetRmb: row.budget_rmb !== null ? Number(row.budget_rmb) : undefined,
    notes: row.notes ? String(row.notes) : undefined,
    memberIds: parseJsonSafe<string[]>(row.member_ids_json, []),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function rowToMemory(row: SqlRow): MemoryEntry {
  return {
    id: String(row.id),
    scope: String(row.scope) as MemoryEntry['scope'],
    scopeId: row.scope_id ? String(row.scope_id) : undefined,
    category: String(row.category) as MemoryCategory,
    content: String(row.content),
    status: String(row.status) as MemoryEntry['status'],
    sourceSessionId: row.source_session_id
      ? String(row.source_session_id)
      : undefined,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export async function createStorageService(
  options: StorageServiceOptions,
): Promise<StorageInternalApi> {
  const db = await SqlJsDatabase.open(
    options.dbPath,
    options.writeDebounceMs ?? 150,
  );
  const searchIndex = new CjkSearchIndex(db);

  // Load persisted settings before initializing sync-workspace
  const readSettings = (): AppSettings => {
    const defaults = buildDefaultSettings(options.defaultWorkspaceDir);
    const row = db.get('SELECT value_json FROM app_settings WHERE key = ?', [
      'app_settings',
    ]);
    if (!row) return defaults;
    const saved = parseJsonSafe<Partial<AppSettings>>(row.value_json, {});
    return mergeSettings(defaults, saved);
  };

  const initialSettings = readSettings();
  const workspaceManager = new SyncWorkspaceManager({
    workspaceDir: initialSettings.syncWorkspaceDir,
    searchIndex,
    onChanged: (status) => {
      options.events.emitWorkspaceChanged(status);
    },
    enableWatcher: options.enableWatcher ?? true,
    watcherDebounceMs: options.watcherDebounceMs ?? 300,
  });

  await workspaceManager.start();

  // ---- Internal helpers ----

  const loadSnapshotByIdSync = (snapshotId: string): CharacterSnapshot | null => {
    const row = db.get(
      'SELECT snapshot_json FROM character_snapshots WHERE id = ?',
      [snapshotId],
    );
    if (!row) return null;
    return parseJsonSafe<CharacterSnapshot | null>(row.snapshot_json, null);
  };

  const rowToCharacterSync = (row: SqlRow): CharacterRecord => {
    const latestSnapshotId = row.latest_snapshot_id
      ? String(row.latest_snapshot_id)
      : undefined;
    const latestSnapshot = latestSnapshotId
      ? (loadSnapshotByIdSync(latestSnapshotId) ?? undefined)
      : undefined;
    return {
      id: String(row.id),
      squadId: row.squad_id ? String(row.squad_id) : null,
      alias: row.alias ? String(row.alias) : undefined,
      roleOverride: row.role_override
        ? (String(row.role_override) as RoleArchetype)
        : undefined,
      isCandidate: Number(row.is_candidate) === 1,
      latestSnapshotId,
      latestSnapshot,
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    };
  };

  const removeMemberFromSquadJson = (squadId: string, characterId: string): void => {
    const squadRow = db.get('SELECT member_ids_json FROM squads WHERE id = ?', [
      squadId,
    ]);
    if (!squadRow) return;
    const members = parseJsonSafe<string[]>(squadRow.member_ids_json, []).filter(
      (id) => id !== characterId,
    );
    db.run(
      'UPDATE squads SET member_ids_json = ?, updated_at = ? WHERE id = ?',
      [JSON.stringify(members), nowIso(), squadId],
    );
  };

  const addMemberToSquadJson = (squadId: string, characterId: string): void => {
    const squadRow = db.get('SELECT member_ids_json FROM squads WHERE id = ?', [
      squadId,
    ]);
    if (!squadRow) return;
    const members = parseJsonSafe<string[]>(squadRow.member_ids_json, []);
    if (!members.includes(characterId)) {
      members.push(characterId);
      db.run(
        'UPDATE squads SET member_ids_json = ?, updated_at = ? WHERE id = ?',
        [JSON.stringify(members), nowIso(), squadId],
      );
    }
  };

  const indexMemoryEntry = (entry: MemoryEntry): void => {
    if (entry.status !== 'active') {
      searchIndex.deleteById(`mem:${entry.id}`);
      return;
    }
    const squadId = entry.scope === 'squad' ? (entry.scopeId ?? null) : null;
    searchIndex.upsert({
      id: `mem:${entry.id}`,
      sourceType: 'memory',
      sourceRef: entry.id,
      squadId,
      title: `[长期记忆·${MEMORY_CATEGORY_LABELS[entry.category]}]`,
      content: entry.content,
      updatedAt: entry.updatedAt,
    });
  };

  const exportMemoryMarkdownSync = (
    scope: 'global' | 'squad',
    scopeId?: string,
  ): { filePath: string; content: string } => {
    const rows =
      scope === 'global'
        ? db.all(
            `SELECT * FROM memory_entries
             WHERE scope = 'global' AND status = 'active'
             ORDER BY updated_at DESC`,
          )
        : db.all(
            `SELECT * FROM memory_entries
             WHERE scope = 'squad' AND scope_id = ? AND status = 'active'
             ORDER BY updated_at DESC`,
            [scopeId ?? ''],
          );

    const entries = rows.map(rowToMemory);
    let heading = '# 全局长期记忆账本';
    let filename = 'global.md';

    if (scope === 'squad' && scopeId) {
      const squadRow = db.get('SELECT name FROM squads WHERE id = ?', [scopeId]);
      const squadName = squadRow ? String(squadRow.name) : scopeId;
      heading = `# 队伍长期记忆账本 · ${squadName}`;
      const safeScopeId = scopeId.replace(/[^a-zA-Z0-9_\-\u4e00-\u9fff]/g, '-');
      filename = `squad-${safeScopeId}.md`;
    }

    const lines: string[] = [
      heading,
      '',
      `> 自动同步自本地 SQLite 长期记忆账本 · 更新时间：${nowIso()}`,
      '',
    ];

    if (entries.length === 0) {
      lines.push('_暂无已生效的长期记忆条目。_', '');
    } else {
      for (const cat of MEMORY_CATEGORY_ORDER) {
        const items = entries.filter((e) => e.category === cat);
        if (items.length === 0) continue;
        lines.push(`## ${MEMORY_CATEGORY_LABELS[cat]} (${cat})`, '');
        for (const item of items) {
          lines.push(`- ${item.content} _(更新于 ${item.updatedAt.slice(0, 10)})_`);
        }
        lines.push('');
      }
    }

    const content = `${lines.join('\n').trimEnd()}\n`;
    const memoryDir = path.join(workspaceManager.getDirectory(), 'memory');
    fs.mkdirSync(memoryDir, { recursive: true });
    const filePath = path.join(memoryDir, filename);
    const tmpPath = `${filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, filePath);

    return { filePath, content };
  };

  const syncMemoryMarkdownForEntry = (entry: MemoryEntry): void => {
    try {
      if (entry.scope === 'global') {
        exportMemoryMarkdownSync('global');
      } else if (entry.scope === 'squad' && entry.scopeId) {
        exportMemoryMarkdownSync('squad', entry.scopeId);
      }
    } catch {
      // Never fail primary DB write if sync-workspace directory is temporarily read-only
    }
  };

  // ---- Service API implementation ----

  const squadApi: StorageInternalApi['squad'] = {
    async list() {
      const rows = db.all('SELECT * FROM squads ORDER BY updated_at DESC');
      return rows.map(rowToSquad);
    },

    async get(id) {
      const row = db.get('SELECT * FROM squads WHERE id = ?', [id]);
      return row ? rowToSquad(row) : null;
    },

    async create(input: CreateSquadInput) {
      const id = makeId('sq');
      const ts = nowIso();
      db.run(
        `INSERT INTO squads
          (id, name, bracket, goal, server_name, budget_gold, budget_rmb, notes, member_ids_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?)`,
        [
          id,
          input.name.trim(),
          input.bracket,
          input.goal,
          input.serverName ?? null,
          input.budgetGold ?? null,
          input.budgetRmb ?? null,
          input.notes ?? null,
          ts,
          ts,
        ],
      );
      const created = db.get('SELECT * FROM squads WHERE id = ?', [id]);
      if (!created) throw new Error('Failed to create squad');
      return rowToSquad(created);
    },

    async update(input: UpdateSquadInput) {
      const existing = db.get('SELECT * FROM squads WHERE id = ?', [input.id]);
      if (!existing) {
        throw new Error(`Squad not found: ${input.id}`);
      }
      const current = rowToSquad(existing);
      const ts = nowIso();
      db.run(
        `UPDATE squads SET
          name = ?, bracket = ?, goal = ?, server_name = ?,
          budget_gold = ?, budget_rmb = ?, notes = ?, updated_at = ?
         WHERE id = ?`,
        [
          input.name !== undefined ? input.name.trim() : current.name,
          input.bracket ?? current.bracket,
          input.goal ?? current.goal,
          input.serverName !== undefined
            ? input.serverName
            : (current.serverName ?? null),
          input.budgetGold !== undefined
            ? input.budgetGold
            : (current.budgetGold ?? null),
          input.budgetRmb !== undefined
            ? input.budgetRmb
            : (current.budgetRmb ?? null),
          input.notes !== undefined ? input.notes : (current.notes ?? null),
          ts,
          input.id,
        ],
      );
      const updated = db.get('SELECT * FROM squads WHERE id = ?', [input.id]);
      return rowToSquad(updated!);
    },

    async delete(id) {
      const existing = db.get('SELECT id FROM squads WHERE id = ?', [id]);
      if (!existing) {
        return { deleted: false };
      }
      db.transaction(() => {
        db.run('UPDATE characters SET squad_id = NULL, updated_at = ? WHERE squad_id = ?', [
          nowIso(),
          id,
        ]);
        db.run('DELETE FROM squads WHERE id = ?', [id]);
      });
      return { deleted: true };
    },

    async setMembers(squadId, memberIds) {
      const existing = db.get('SELECT * FROM squads WHERE id = ?', [squadId]);
      if (!existing) {
        throw new Error(`Squad not found: ${squadId}`);
      }
      const uniqueIds = Array.from(new Set(memberIds));
      const ts = nowIso();

      db.transaction(() => {
        const previousMembers = parseJsonSafe<string[]>(
          existing.member_ids_json,
          [],
        );

        // Detach removed members
        for (const prevId of previousMembers) {
          if (!uniqueIds.includes(prevId)) {
            db.run(
              'UPDATE characters SET squad_id = NULL, updated_at = ? WHERE id = ? AND squad_id = ?',
              [ts, prevId, squadId],
            );
          }
        }

        // Attach new members (detaching from any prior squad cleanly)
        for (const memberId of uniqueIds) {
          const charRow = db.get('SELECT squad_id FROM characters WHERE id = ?', [
            memberId,
          ]);
          if (charRow && charRow.squad_id && String(charRow.squad_id) !== squadId) {
            removeMemberFromSquadJson(String(charRow.squad_id), memberId);
          }
          db.run(
            'UPDATE characters SET squad_id = ?, is_candidate = 0, updated_at = ? WHERE id = ?',
            [squadId, ts, memberId],
          );
        }

        db.run(
          'UPDATE squads SET member_ids_json = ?, updated_at = ? WHERE id = ?',
          [JSON.stringify(uniqueIds), ts, squadId],
        );
      });

      const updated = db.get('SELECT * FROM squads WHERE id = ?', [squadId]);
      return rowToSquad(updated!);
    },
  };

  const characterApi: StorageInternalApi['character'] = {
    async list(filter) {
      const where: string[] = [];
      const params: Array<string | number> = [];

      if (filter && 'squadId' in filter) {
        if (filter.squadId === null) {
          where.push('squad_id IS NULL');
        } else if (typeof filter.squadId === 'string') {
          where.push('squad_id = ?');
          params.push(filter.squadId);
        }
      }
      if (filter && typeof filter.isCandidate === 'boolean') {
        where.push('is_candidate = ?');
        params.push(filter.isCandidate ? 1 : 0);
      }

      const sql = `SELECT * FROM characters ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC`;
      return db.all(sql, params).map(rowToCharacterSync);
    },

    async get(id) {
      const row = db.get('SELECT * FROM characters WHERE id = ?', [id]);
      return row ? rowToCharacterSync(row) : null;
    },

    async saveSnapshot(input: SaveCharacterSnapshotInput) {
      const ts = nowIso();
      const rawSnapshot = input.snapshot;
      const computedHash =
        rawSnapshot.rawPayloadHash ??
        crypto
          .createHash('sha256')
          .update(
            JSON.stringify({
              basic: rawSnapshot.basic,
              currency: rawSnapshot.currency,
              panel: rawSnapshot.panel,
              equipments: rawSnapshot.equipments,
              pets: rawSnapshot.pets,
              fabao: rawSnapshot.fabao,
              cultivation: rawSnapshot.cultivation,
            }),
          )
          .digest('hex')
          .slice(0, 24);

      let targetCharId = input.existingCharacterId;
      if (!targetCharId && rawSnapshot.characterId) {
        const bySnapCharId = db.get('SELECT id FROM characters WHERE id = ?', [
          rawSnapshot.characterId,
        ]);
        if (bySnapCharId) {
          targetCharId = String(bySnapCharId.id);
        }
      }

      const finalCharId = targetCharId ?? rawSnapshot.characterId ?? makeId('char');
      const existingCharRow = db.get('SELECT * FROM characters WHERE id = ?', [
        finalCharId,
      ]);

      // Dedup identical latest snapshot ONLY when both rawPayloadHash AND decoded semantic content match.
      // This ensures re-importing the same CBG URL after a decoder fix or live price update refreshes SQLite!
      if (existingCharRow && existingCharRow.latest_snapshot_id) {
        const latestRow = db.get(
          'SELECT id, raw_payload_hash, snapshot_json FROM character_snapshots WHERE id = ?',
          [String(existingCharRow.latest_snapshot_id)],
        );
        if (latestRow && latestRow.raw_payload_hash === computedHash) {
          const existingSnap = parseJsonSafe<CharacterSnapshot>(
            latestRow.snapshot_json,
            rawSnapshot,
          );
          if (
            snapshotSemanticFingerprint(existingSnap) ===
            snapshotSemanticFingerprint(rawSnapshot)
          ) {
            // Still honor metadata updates (squadId / alias / isCandidate) if supplied
            if (
              input.squadId !== undefined ||
              input.alias !== undefined ||
              input.isCandidate !== undefined
            ) {
              const nextSquadId =
                input.squadId !== undefined
                  ? input.squadId
                  : existingCharRow.squad_id
                    ? String(existingCharRow.squad_id)
                    : null;
              const prevSquadId = existingCharRow.squad_id
                ? String(existingCharRow.squad_id)
                : null;
              db.transaction(() => {
                if (prevSquadId && prevSquadId !== nextSquadId) {
                  removeMemberFromSquadJson(prevSquadId, finalCharId);
                }
                if (nextSquadId) {
                  addMemberToSquadJson(nextSquadId, finalCharId);
                }
                db.run(
                  `UPDATE characters SET squad_id = ?, alias = ?, is_candidate = ?, updated_at = ?
                   WHERE id = ?`,
                  [
                    nextSquadId,
                    input.alias !== undefined
                      ? input.alias
                      : (existingCharRow.alias ?? null),
                    input.isCandidate !== undefined
                      ? input.isCandidate
                        ? 1
                        : 0
                      : Number(existingCharRow.is_candidate),
                    ts,
                    finalCharId,
                  ],
                );
              });
            }
            const updatedChar = db.get('SELECT * FROM characters WHERE id = ?', [
              finalCharId,
            ]);
            return {
              character: rowToCharacterSync(updatedChar!),
              snapshot: existingSnap,
            };
          }
        }
      }

      // Ensure unique snapshot ID for versioned history
      let snapshotId = rawSnapshot.id || makeId('snap');
      const idCollision = db.get(
        'SELECT id FROM character_snapshots WHERE id = ?',
        [snapshotId],
      );
      if (idCollision) {
        snapshotId = makeId('snap');
      }

      const normalizedSnapshot: CharacterSnapshot = {
        ...rawSnapshot,
        id: snapshotId,
        characterId: finalCharId,
        capturedAt: rawSnapshot.capturedAt || ts,
        rawPayloadHash: computedHash,
      };

      const resolvedSquadId =
        input.squadId !== undefined
          ? input.squadId
          : existingCharRow?.squad_id
            ? String(existingCharRow.squad_id)
            : null;
      const resolvedIsCandidate =
        input.isCandidate !== undefined
          ? input.isCandidate
          : existingCharRow
            ? Number(existingCharRow.is_candidate) === 1
            : resolvedSquadId === null;
      const resolvedAlias =
        input.alias !== undefined
          ? input.alias
          : existingCharRow?.alias
            ? String(existingCharRow.alias)
            : normalizedSnapshot.basic.name;

      db.transaction(() => {
        if (!existingCharRow) {
          db.run(
            `INSERT INTO characters
              (id, squad_id, alias, role_override, is_candidate, latest_snapshot_id, created_at, updated_at)
             VALUES (?, ?, ?, NULL, ?, ?, ?, ?)`,
            [
              finalCharId,
              resolvedSquadId,
              resolvedAlias,
              resolvedIsCandidate ? 1 : 0,
              snapshotId,
              ts,
              ts,
            ],
          );
        } else {
          const prevSquadId = existingCharRow.squad_id
            ? String(existingCharRow.squad_id)
            : null;
          if (prevSquadId && prevSquadId !== resolvedSquadId) {
            removeMemberFromSquadJson(prevSquadId, finalCharId);
          }
          db.run(
            `UPDATE characters
             SET squad_id = ?, alias = ?, is_candidate = ?, latest_snapshot_id = ?, updated_at = ?
             WHERE id = ?`,
            [
              resolvedSquadId,
              resolvedAlias,
              resolvedIsCandidate ? 1 : 0,
              snapshotId,
              ts,
              finalCharId,
            ],
          );
        }

        if (resolvedSquadId) {
          addMemberToSquadJson(resolvedSquadId, finalCharId);
        }

        db.run(
          `INSERT INTO character_snapshots
            (id, character_id, captured_at, source_type, source_url, ordersn, server_id, raw_payload_hash, snapshot_json, raw_payload_json)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
          [
            snapshotId,
            finalCharId,
            normalizedSnapshot.capturedAt,
            normalizedSnapshot.sourceType,
            normalizedSnapshot.sourceUrl ?? normalizedSnapshot.basic.cbgUrl ?? null,
            normalizedSnapshot.basic.ordersn || null,
            normalizedSnapshot.basic.serverId || null,
            computedHash,
            JSON.stringify(normalizedSnapshot),
          ],
        );

        searchIndex.upsert({
          id: `snap:${finalCharId}`,
          sourceType: 'snapshot',
          sourceRef: snapshotId,
          squadId: resolvedSquadId,
          title: `${normalizedSnapshot.basic.name} (${normalizedSnapshot.basic.level}级${normalizedSnapshot.basic.sect})`,
          content: buildSnapshotSearchText(normalizedSnapshot),
          updatedAt: normalizedSnapshot.capturedAt,
        });
      });

      const savedCharRow = db.get('SELECT * FROM characters WHERE id = ?', [
        finalCharId,
      ]);
      return {
        character: rowToCharacterSync(savedCharRow!),
        snapshot: normalizedSnapshot,
      };
    },

    async update(input: UpdateCharacterInput) {
      const existing = db.get('SELECT * FROM characters WHERE id = ?', [input.id]);
      if (!existing) {
        throw new Error(`Character not found: ${input.id}`);
      }
      const prevSquadId = existing.squad_id ? String(existing.squad_id) : null;
      const nextSquadId =
        input.squadId !== undefined ? input.squadId : prevSquadId;
      const nextAlias =
        input.alias !== undefined
          ? input.alias
          : existing.alias
            ? String(existing.alias)
            : null;
      const nextRole =
        input.roleOverride !== undefined
          ? input.roleOverride
          : existing.role_override
            ? String(existing.role_override)
            : null;
      const nextCandidate =
        input.isCandidate !== undefined
          ? input.isCandidate
            ? 1
            : 0
          : Number(existing.is_candidate);

      const ts = nowIso();
      db.transaction(() => {
        if (prevSquadId && prevSquadId !== nextSquadId) {
          removeMemberFromSquadJson(prevSquadId, input.id);
        }
        if (nextSquadId) {
          addMemberToSquadJson(nextSquadId, input.id);
        }
        db.run(
          `UPDATE characters
           SET squad_id = ?, alias = ?, role_override = ?, is_candidate = ?, updated_at = ?
           WHERE id = ?`,
          [nextSquadId, nextAlias, nextRole, nextCandidate, ts, input.id],
        );
        db.run(
          'UPDATE search_documents SET squad_id = ? WHERE id = ?',
          [nextSquadId, `snap:${input.id}`],
        );
      });

      const updated = db.get('SELECT * FROM characters WHERE id = ?', [input.id]);
      return rowToCharacterSync(updated!);
    },

    async delete(id) {
      const existing = db.get('SELECT squad_id FROM characters WHERE id = ?', [
        id,
      ]);
      if (!existing) {
        return { deleted: false };
      }
      const prevSquadId = existing.squad_id ? String(existing.squad_id) : null;
      db.transaction(() => {
        if (prevSquadId) {
          removeMemberFromSquadJson(prevSquadId, id);
        }
        db.run('DELETE FROM character_snapshots WHERE character_id = ?', [id]);
        db.run('DELETE FROM characters WHERE id = ?', [id]);
        searchIndex.deleteById(`snap:${id}`);
      });
      return { deleted: true };
    },

    async listSnapshots(characterId) {
      const rows = db.all(
        `SELECT snapshot_json FROM character_snapshots
         WHERE character_id = ?
         ORDER BY captured_at DESC`,
        [characterId],
      );
      const list: CharacterSnapshot[] = [];
      for (const row of rows) {
        const snap = parseJsonSafe<CharacterSnapshot | null>(
          row.snapshot_json,
          null,
        );
        if (snap) list.push(snap);
      }
      return list;
    },

    async diffSnapshots(fromSnapshotId, toSnapshotId) {
      const fromSnap = loadSnapshotByIdSync(fromSnapshotId);
      const toSnap = loadSnapshotByIdSync(toSnapshotId);
      if (!fromSnap) {
        throw new Error(`Snapshot not found: ${fromSnapshotId}`);
      }
      if (!toSnap) {
        throw new Error(`Snapshot not found: ${toSnapshotId}`);
      }
      return computeSnapshotDiff(fromSnap, toSnap);
    },
  };

  const settingsApi: StorageInternalApi['settings'] = {
    async get() {
      return readSettings();
    },

    async save(patch) {
      const current = readSettings();
      const merged = mergeSettings(current, patch);
      db.run(
        `INSERT INTO app_settings (key, value_json, updated_at)
         VALUES ('app_settings', ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`,
        [JSON.stringify(merged), nowIso()],
      );

      if (
        patch.syncWorkspaceDir &&
        path.resolve(patch.syncWorkspaceDir) !== workspaceManager.getDirectory()
      ) {
        await workspaceManager.setDirectory(patch.syncWorkspaceDir);
      }

      return merged;
    },
  };

  const workspaceApi: StorageInternalApi['workspace'] = {
    async getStatus() {
      return workspaceManager.getStatus();
    },

    async reload() {
      const status = workspaceManager.reloadSync();
      options.events.emitWorkspaceChanged(status);
      return status;
    },

    async setDirectory(dirPath: string) {
      const resolved = path.resolve(dirPath);
      const status = await workspaceManager.setDirectory(resolved);
      const current = readSettings();
      const next = mergeSettings(current, { syncWorkspaceDir: resolved });
      db.run(
        `INSERT INTO app_settings (key, value_json, updated_at)
         VALUES ('app_settings', ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`,
        [JSON.stringify(next), nowIso()],
      );
      return status;
    },

    async listPrices() {
      return workspaceManager.listPrices();
    },

    async getPrices(profileId?: string): Promise<ServerPrices> {
      const targetProfile = profileId ?? readSettings().activePriceProfile;
      return workspaceManager.getPrices(targetProfile);
    },

    async savePrices(prices: ServerPrices) {
      return workspaceManager.savePrices(prices);
    },

    async listKnowledge() {
      return workspaceManager.listKnowledge();
    },

    async readKnowledge(relativePath: string) {
      return workspaceManager.readKnowledge(relativePath);
    },

    async saveKnowledge(relativePath: string, content: string) {
      return workspaceManager.saveKnowledge(relativePath, content);
    },

    async search(input: SearchQueryInput) {
      return searchIndex.search(input);
    },
  };

  const memoryApi: StorageInternalApi['memory'] = {
    async list(filter) {
      const where: string[] = [];
      const params: string[] = [];
      if (filter?.scope) {
        where.push('scope = ?');
        params.push(filter.scope);
      }
      if (filter?.scopeId !== undefined) {
        where.push('scope_id = ?');
        params.push(filter.scopeId);
      }
      if (filter?.status) {
        where.push('status = ?');
        params.push(filter.status);
      }
      const sql = `SELECT * FROM memory_entries ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC`;
      return db.all(sql, params).map(rowToMemory);
    },

    async create(input: CreateMemoryInput) {
      const id = makeId('mem');
      const ts = nowIso();
      const status = input.status ?? 'active';
      db.run(
        `INSERT INTO memory_entries
          (id, scope, scope_id, category, content, status, source_session_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          input.scope,
          input.scopeId ?? null,
          input.category,
          input.content.trim(),
          status,
          input.sourceSessionId ?? null,
          ts,
          ts,
        ],
      );
      const entry = rowToMemory(
        db.get('SELECT * FROM memory_entries WHERE id = ?', [id])!,
      );
      indexMemoryEntry(entry);
      if (entry.status === 'active') {
        syncMemoryMarkdownForEntry(entry);
      }
      return entry;
    },

    async update(input: UpdateMemoryInput) {
      const existingRow = db.get('SELECT * FROM memory_entries WHERE id = ?', [
        input.id,
      ]);
      if (!existingRow) {
        throw new Error(`Memory entry not found: ${input.id}`);
      }
      const existing = rowToMemory(existingRow);
      const ts = nowIso();
      db.run(
        `UPDATE memory_entries
         SET category = ?, content = ?, status = ?, updated_at = ?
         WHERE id = ?`,
        [
          input.category ?? existing.category,
          input.content !== undefined ? input.content.trim() : existing.content,
          input.status ?? existing.status,
          ts,
          input.id,
        ],
      );
      const updated = rowToMemory(
        db.get('SELECT * FROM memory_entries WHERE id = ?', [input.id])!,
      );
      indexMemoryEntry(updated);
      syncMemoryMarkdownForEntry(updated);
      return updated;
    },

    async delete(id) {
      const existingRow = db.get('SELECT * FROM memory_entries WHERE id = ?', [
        id,
      ]);
      if (!existingRow) {
        return { deleted: false };
      }
      const existing = rowToMemory(existingRow);
      db.run('DELETE FROM memory_entries WHERE id = ?', [id]);
      searchIndex.deleteById(`mem:${id}`);
      if (existing.status === 'active') {
        syncMemoryMarkdownForEntry(existing);
      }
      return { deleted: true };
    },

    async approveProposal(id, editedContent) {
      const existingRow = db.get('SELECT * FROM memory_entries WHERE id = ?', [
        id,
      ]);
      if (!existingRow) {
        throw new Error(`Memory proposal not found: ${id}`);
      }
      const existing = rowToMemory(existingRow);
      const nextContent =
        editedContent !== undefined ? editedContent.trim() : existing.content;
      const ts = nowIso();
      db.run(
        `UPDATE memory_entries
         SET content = ?, status = 'active', updated_at = ?
         WHERE id = ?`,
        [nextContent, ts, id],
      );
      const approved = rowToMemory(
        db.get('SELECT * FROM memory_entries WHERE id = ?', [id])!,
      );
      indexMemoryEntry(approved);
      syncMemoryMarkdownForEntry(approved);
      return approved;
    },

    async exportMarkdown(scope, scopeId) {
      return exportMemoryMarkdownSync(scope, scopeId);
    },
  };

  const chatApi: StorageInternalApi['chat'] = {
    async listSessions(filter) {
      const where: string[] = [];
      const params: string[] = [];
      if (filter?.squadId) {
        where.push('s.squad_id = ?');
        params.push(filter.squadId);
      }
      if (filter?.characterId) {
        where.push('s.character_id = ?');
        params.push(filter.characterId);
      }
      const sql = `
        SELECT s.*, COUNT(m.id) AS message_count
        FROM chat_sessions s
        LEFT JOIN chat_messages m ON m.session_id = s.id
        ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        GROUP BY s.id
        ORDER BY s.updated_at DESC
      `;
      return db.all(sql, params).map((row) => ({
        id: String(row.id),
        title: String(row.title),
        squadId: row.squad_id ? String(row.squad_id) : null,
        characterId: row.character_id ? String(row.character_id) : null,
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
        messageCount: Number(row.message_count ?? 0),
      }));
    },

    async getSession(sessionId) {
      const row = db.get(
        `SELECT s.*, COUNT(m.id) AS message_count
         FROM chat_sessions s
         LEFT JOIN chat_messages m ON m.session_id = s.id
         WHERE s.id = ?
         GROUP BY s.id`,
        [sessionId],
      );
      if (!row) return null;
      return {
        id: String(row.id),
        title: String(row.title),
        squadId: row.squad_id ? String(row.squad_id) : null,
        characterId: row.character_id ? String(row.character_id) : null,
        createdAt: String(row.created_at),
        updatedAt: String(row.updated_at),
        messageCount: Number(row.message_count ?? 0),
      };
    },

    async createSession(input: CreateChatSessionInput): Promise<ChatSessionRecord> {
      const id = makeId('chat');
      const ts = nowIso();
      const title = input.title?.trim() || '新策略咨询对话';
      db.run(
        `INSERT INTO chat_sessions (id, title, squad_id, character_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [id, title, input.squadId ?? null, input.characterId ?? null, ts, ts],
      );
      return {
        id,
        title,
        squadId: input.squadId ?? null,
        characterId: input.characterId ?? null,
        createdAt: ts,
        updatedAt: ts,
        messageCount: 0,
      };
    },

    async updateSessionTitle(sessionId, title) {
      const existing = await chatApi.getSession(sessionId);
      if (!existing) {
        throw new Error(`Chat session not found: ${sessionId}`);
      }
      const ts = nowIso();
      db.run(
        'UPDATE chat_sessions SET title = ?, updated_at = ? WHERE id = ?',
        [title.trim(), ts, sessionId],
      );
      return { ...existing, title: title.trim(), updatedAt: ts };
    },

    async deleteSession(sessionId) {
      const existing = db.get('SELECT id FROM chat_sessions WHERE id = ?', [
        sessionId,
      ]);
      if (!existing) {
        return { deleted: false };
      }
      db.transaction(() => {
        db.run('DELETE FROM chat_messages WHERE session_id = ?', [sessionId]);
        db.run('DELETE FROM chat_sessions WHERE id = ?', [sessionId]);
        searchIndex.deleteByPrefix(`chat:${sessionId}:`);
      });
      return { deleted: true };
    },

    async getMessages(sessionId) {
      const rows = db.all(
        `SELECT * FROM chat_messages
         WHERE session_id = ?
         ORDER BY created_at ASC, rowid ASC`,
        [sessionId],
      );
      return rows.map((row): ChatMessageRecord => ({
        id: String(row.id),
        sessionId: String(row.session_id),
        role: String(row.role) as ChatMessageRecord['role'],
        content: String(row.content),
        reasoningContent: row.reasoning_content
          ? String(row.reasoning_content)
          : undefined,
        toolCalls: row.tool_calls_json
          ? parseJsonSafe<ToolCallTrace[]>(row.tool_calls_json, [])
          : undefined,
        modelUsed: row.model_used ? String(row.model_used) : undefined,
        createdAt: String(row.created_at),
      }));
    },

    async appendMessage(input: AppendChatMessageInput) {
      const session = db.get(
        'SELECT id, title, squad_id FROM chat_sessions WHERE id = ?',
        [input.sessionId],
      );
      if (!session) {
        throw new Error(`Chat session not found: ${input.sessionId}`);
      }
      const id = input.id || makeId('msg');
      const ts = input.createdAt || nowIso();

      db.transaction(() => {
        db.run(
          `INSERT INTO chat_messages
            (id, session_id, role, content, reasoning_content, tool_calls_json, model_used, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            input.sessionId,
            input.role,
            input.content,
            input.reasoningContent ?? null,
            input.toolCalls ? JSON.stringify(input.toolCalls) : null,
            input.modelUsed ?? null,
            ts,
          ],
        );
        db.run('UPDATE chat_sessions SET updated_at = ? WHERE id = ?', [
          ts,
          input.sessionId,
        ]);

        if (
          (input.role === 'user' || input.role === 'assistant') &&
          input.content.trim().length > 0
        ) {
          searchIndex.upsert({
            id: `chat:${input.sessionId}:${id}`,
            sourceType: 'chat',
            sourceRef: `${input.sessionId}#${id}`,
            squadId: session.squad_id ? String(session.squad_id) : null,
            title: `对话记录 · ${String(session.title)}`,
            content: input.content,
            updatedAt: ts,
          });
        }
      });

      return {
        id,
        sessionId: input.sessionId,
        role: input.role,
        content: input.content,
        reasoningContent: input.reasoningContent,
        toolCalls: input.toolCalls,
        modelUsed: input.modelUsed,
        createdAt: ts,
      };
    },
  };

  return {
    squad: squadApi,
    character: characterApi,
    workspace: workspaceApi,
    memory: memoryApi,
    settings: settingsApi,
    chat: chatApi,

    getLoadedRules() {
      return workspaceManager.getLoadedRules();
    },

    async getSnapshotById(snapshotId: string) {
      return loadSnapshotByIdSync(snapshotId);
    },

    async getLatestSnapshot(characterId: string) {
      const charRow = db.get(
        'SELECT latest_snapshot_id FROM characters WHERE id = ?',
        [characterId],
      );
      if (charRow?.latest_snapshot_id) {
        return loadSnapshotByIdSync(String(charRow.latest_snapshot_id));
      }
      const fallback = db.get(
        `SELECT snapshot_json FROM character_snapshots
         WHERE character_id = ?
         ORDER BY captured_at DESC LIMIT 1`,
        [characterId],
      );
      return fallback
        ? parseJsonSafe<CharacterSnapshot | null>(fallback.snapshot_json, null)
        : null;
    },

    async getSquadMemberSnapshots(squadId: string) {
      const squad = await squadApi.get(squadId);
      if (!squad) return [];

      const memberSet = new Set(squad.memberIds);
      const linkedChars = await characterApi.list({ squadId });
      for (const ch of linkedChars) {
        memberSet.add(ch.id);
      }

      const results: Array<{
        character: CharacterRecord;
        snapshot: CharacterSnapshot;
      }> = [];
      for (const memberId of memberSet) {
        const ch = await characterApi.get(memberId);
        if (ch && ch.latestSnapshot) {
          results.push({ character: ch, snapshot: ch.latestSnapshot });
        }
      }
      return results;
    },

    async logCalculation(entry: LogCalculationInput): Promise<string> {
      const id = makeId('calc');
      const ts = nowIso();
      db.transaction(() => {
        db.run(
          `INSERT INTO calculation_logs
            (id, squad_id, character_id, tool_name, input_json, output_json, summary_text, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            id,
            entry.squadId ?? null,
            entry.characterId ?? null,
            entry.toolName,
            JSON.stringify(entry.input ?? {}),
            JSON.stringify(entry.output ?? null),
            entry.summaryText,
            ts,
          ],
        );

        searchIndex.upsert({
          id: `calc:${id}`,
          sourceType: 'calculation',
          sourceRef: id,
          squadId: entry.squadId ?? null,
          title: `数值计算 · ${entry.toolName}`,
          content: entry.summaryText,
          updatedAt: ts,
        });
      });
      return id;
    },

    async listCalculationLogs(filter): Promise<CalculationLogRecord[]> {
      const where: string[] = [];
      const params: Array<string | number> = [];
      if (filter?.squadId) {
        where.push('squad_id = ?');
        params.push(filter.squadId);
      }
      if (filter?.characterId) {
        where.push('character_id = ?');
        params.push(filter.characterId);
      }
      const limit = Math.max(1, Math.min(filter?.limit ?? 50, 200));
      params.push(limit);

      const rows = db.all(
        `SELECT * FROM calculation_logs
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
         ORDER BY created_at DESC LIMIT ?`,
        params,
      );
      return rows.map((row) => ({
        id: String(row.id),
        squadId: row.squad_id ? String(row.squad_id) : null,
        characterId: row.character_id ? String(row.character_id) : null,
        toolName: String(row.tool_name),
        inputJson: parseJsonSafe<Record<string, unknown>>(row.input_json, {}),
        outputJson: parseJsonSafe<unknown>(row.output_json, null),
        summaryText: String(row.summary_text),
        createdAt: String(row.created_at),
      }));
    },

    flush() {
      db.flush();
    },

    async dispose() {
      await workspaceManager.dispose();
      db.close();
    },
  };
}

export type { StorageInternalApi, StorageServiceOptions } from './internal-api';
