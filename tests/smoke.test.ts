import { describe, expect, it } from 'vitest';
import initSqlJs from 'sql.js';
import { IPC_CHANNELS, IPC_EVENTS } from '@shared/ipc';
import type { CharacterSnapshot, EquipmentItem } from '@shared/types';

function tokenizeCjkBigrams(input: string): string[] {
  const normalized = input.toLowerCase().trim();
  const tokens = new Set<string>();
  const latinMatches = normalized.match(/[a-z0-9_]+/g) ?? [];
  for (const m of latinMatches) {
    tokens.add(m);
  }
  const cjkRuns = normalized.match(/[\u4e00-\u9fff]+/g) ?? [];
  for (const run of cjkRuns) {
    if (run.length === 1) {
      tokens.add(run);
    } else {
      for (let i = 0; i < run.length - 1; i += 1) {
        tokens.add(run.slice(i, i + 2));
      }
    }
  }
  return Array.from(tokens);
}

describe('MHXY scaffold & sql.js WASM smoke tests', () => {
  it('ensures all frozen IPC invoke and event channel names are unique', () => {
    const invokeValues = Object.values(IPC_CHANNELS);
    const eventValues = Object.values(IPC_EVENTS);
    expect(new Set(invokeValues).size).toBe(invokeValues.length);
    expect(new Set(eventValues).size).toBe(eventValues.length);

    const overlap = invokeValues.filter((ch) =>
      (eventValues as readonly string[]).includes(ch),
    );
    expect(overlap).toEqual([]);
  });

  it('initializes sql.js WASM, runs SQLite CRUD with CJK UTF-8 data, and round-trips binary persistence', async () => {
    const SQL = await initSqlJs();
    const db = new SQL.Database();

    db.run(`
      CREATE TABLE squads (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        bracket INTEGER NOT NULL,
        goal TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE search_documents (
        id TEXT PRIMARY KEY,
        source_type TEXT NOT NULL,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        tokens TEXT NOT NULL
      );
    `);

    const noteContent = '方寸山配速血宠需高于人物速度10%防止乱敏，优先补齐罗汉金钟与冰清诀';
    const tokens = tokenizeCjkBigrams(noteContent).join(' ');

    db.run(
      'INSERT INTO squads (id, name, bracket, goal, created_at) VALUES (?, ?, ?, ?, ?)',
      ['sq-1', '精锐69五开地煞队', 69, 'pve_hard', '2026-12-26T00:00:00Z'],
    );
    db.run(
      'INSERT INTO search_documents (id, source_type, title, content, tokens) VALUES (?, ?, ?, ?, ?)',
      ['doc-1', 'knowledge', '配速与特技指南', noteContent, tokens],
    );

    // Export binary buffer and reload into a fresh SQLite DB instance (atomic persistence smoke test)
    const exportedBytes = db.export();
    db.close();

    const reloaded = new SQL.Database(exportedBytes);
    const squadRows = reloaded.exec('SELECT id, name, bracket, goal FROM squads');
    expect(squadRows).toHaveLength(1);
    expect(squadRows[0].values[0]).toEqual([
      'sq-1',
      '精锐69五开地煞队',
      69,
      'pve_hard',
    ]);

    const queryBigrams = tokenizeCjkBigrams('冰清诀');
    expect(queryBigrams).toEqual(['冰清', '清诀']);

    const stmt = reloaded.prepare(
      'SELECT title, tokens FROM search_documents WHERE tokens LIKE ? AND tokens LIKE ?',
    );
    stmt.bind([`%${queryBigrams[0]}%`, `%${queryBigrams[1]}%`]);
    expect(stmt.step()).toBe(true);
    const matched = stmt.getAsObject();
    expect(matched.title).toBe('配速与特技指南');
    stmt.free();
    reloaded.close();
  });

  it('enforces dual independent gem slots per equipment in shared domain types', () => {
    const boots: EquipmentItem = {
      id: 'eq-boots-1',
      slot: 'boots',
      name: '平步青云履',
      level: 70,
      isSimple: true,
      specialEffects: ['简易'],
      stunts: ['罗汉金钟'],
      baseStats: { 速度: 92, 法术防御: 66 },
      gems: [
        { slotIndex: 1, gemType: '黑宝石', level: 9, statName: '速度', statValue: 72 },
        { slotIndex: 2, gemType: '黑宝石', level: 7, statName: '速度', statValue: 56 },
      ],
      equipped: true,
    };

    const snapshotMock: Pick<CharacterSnapshot, 'equipments'> = {
      equipments: [boots],
    };

    expect(snapshotMock.equipments[0].gems).toHaveLength(2);
    expect(snapshotMock.equipments[0].gems[0].level).toBe(9);
    expect(snapshotMock.equipments[0].gems[1].level).toBe(7);
  });
});
