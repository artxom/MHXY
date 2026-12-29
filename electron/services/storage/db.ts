import fs from 'node:fs';
import path from 'node:path';
import initSqlJs, { type BindParams, type Database, type SqlValue } from 'sql.js';

const CURRENT_SCHEMA_VERSION = 1;

export type SqlRow = Record<string, SqlValue>;

function resolveSqlWasmPath(): string | undefined {
  const candidates: string[] = [];

  // 1. Packaged Electron app with asarUnpack (Windows / macOS)
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string })
    .resourcesPath;
  if (resourcesPath) {
    candidates.push(
      path.join(
        resourcesPath,
        'app.asar.unpacked',
        'node_modules',
        'sql.js',
        'dist',
        'sql-wasm.wasm',
      ),
    );
  }

  // 2. CommonJS require.resolve (inside bundled dist-electron/main.cjs)
  if (typeof require === 'function' && typeof require.resolve === 'function') {
    try {
      const resolved = require.resolve('sql.js/dist/sql-wasm.wasm');
      if (resolved.includes('app.asar')) {
        candidates.push(resolved.replace('app.asar', 'app.asar.unpacked'));
      }
      candidates.push(resolved);
    } catch {
      // ignore and fall through
    }
  }

  // 3. Development / Vitest workspace node_modules
  candidates.push(
    path.resolve(process.cwd(), 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm'),
  );

  for (const candidate of candidates) {
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

const SCHEMA_V1_SQL = `
CREATE TABLE IF NOT EXISTS squads (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  bracket INTEGER NOT NULL,
  goal TEXT NOT NULL,
  server_name TEXT,
  budget_gold REAL,
  budget_rmb REAL,
  notes TEXT,
  member_ids_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS characters (
  id TEXT PRIMARY KEY,
  squad_id TEXT,
  alias TEXT,
  role_override TEXT,
  is_candidate INTEGER NOT NULL DEFAULT 0,
  latest_snapshot_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_characters_squad ON characters(squad_id);
CREATE INDEX IF NOT EXISTS idx_characters_candidate ON characters(is_candidate);

CREATE TABLE IF NOT EXISTS character_snapshots (
  id TEXT PRIMARY KEY,
  character_id TEXT NOT NULL,
  captured_at TEXT NOT NULL,
  source_type TEXT NOT NULL,
  source_url TEXT,
  ordersn TEXT,
  server_id TEXT,
  raw_payload_hash TEXT,
  snapshot_json TEXT NOT NULL,
  raw_payload_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_snapshots_char_time
  ON character_snapshots(character_id, captured_at DESC);
CREATE INDEX IF NOT EXISTS idx_snapshots_ordersn
  ON character_snapshots(ordersn);

CREATE TABLE IF NOT EXISTS chat_sessions (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  squad_id TEXT,
  character_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_sessions_squad
  ON chat_sessions(squad_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  reasoning_content TEXT,
  tool_calls_json TEXT,
  model_used TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_messages_session
  ON chat_messages(session_id, created_at ASC);

CREATE TABLE IF NOT EXISTS calculation_logs (
  id TEXT PRIMARY KEY,
  squad_id TEXT,
  character_id TEXT,
  tool_name TEXT NOT NULL,
  input_json TEXT NOT NULL,
  output_json TEXT NOT NULL,
  summary_text TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_calc_logs_squad
  ON calculation_logs(squad_id, created_at DESC);

CREATE TABLE IF NOT EXISTS memory_entries (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  scope_id TEXT,
  category TEXT NOT NULL,
  content TEXT NOT NULL,
  status TEXT NOT NULL,
  source_session_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_memory_scope
  ON memory_entries(scope, scope_id, status);

CREATE TABLE IF NOT EXISTS search_documents (
  id TEXT PRIMARY KEY,
  source_type TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  squad_id TEXT,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  tokens TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_search_docs_type_squad
  ON search_documents(source_type, squad_id);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

export class SqlJsDatabase {
  private readonly db: Database;
  private readonly dbPath: string;
  private readonly writeDebounceMs: number;
  private dirty = false;
  private closed = false;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private inTransaction = false;

  private constructor(db: Database, dbPath: string, writeDebounceMs: number) {
    this.db = db;
    this.dbPath = dbPath;
    this.writeDebounceMs = writeDebounceMs;
  }

  static async open(
    dbPath: string,
    writeDebounceMs = 150,
  ): Promise<SqlJsDatabase> {
    const wasmPath = resolveSqlWasmPath();
    const SQL = await initSqlJs(
      wasmPath
        ? {
            locateFile: () => wasmPath,
          }
        : undefined,
    );

    const parentDir = path.dirname(dbPath);
    fs.mkdirSync(parentDir, { recursive: true });

    let db: Database;
    let loadedExisting = false;
    if (fs.existsSync(dbPath)) {
      const fileBuffer = fs.readFileSync(dbPath);
      db = new SQL.Database(new Uint8Array(fileBuffer));
      loadedExisting = true;
    } else {
      db = new SQL.Database();
    }

    const wrapper = new SqlJsDatabase(db, dbPath, writeDebounceMs);
    wrapper.migrate();

    if (!loadedExisting || wrapper.dirty) {
      wrapper.flush();
    }
    return wrapper;
  }

  private migrate(): void {
    const row = this.get<{ user_version: number }>('PRAGMA user_version');
    const currentVersion = Number(row?.user_version ?? 0);

    if (currentVersion < 1) {
      this.db.run(SCHEMA_V1_SQL);
      this.db.run(`PRAGMA user_version = ${CURRENT_SCHEMA_VERSION}`);
      this.dirty = true;
    }
  }

  run(sql: string, params?: BindParams): void {
    this.ensureOpen();
    if (params !== undefined) {
      this.db.run(sql, params);
    } else {
      this.db.run(sql);
    }
    if (!this.inTransaction) {
      this.scheduleSave();
    }
  }

  get<T extends SqlRow = SqlRow>(sql: string, params?: BindParams): T | null {
    this.ensureOpen();
    const stmt = this.db.prepare(sql);
    try {
      if (params !== undefined) {
        stmt.bind(params);
      }
      if (!stmt.step()) {
        return null;
      }
      return stmt.getAsObject() as T;
    } finally {
      stmt.free();
    }
  }

  all<T extends SqlRow = SqlRow>(sql: string, params?: BindParams): T[] {
    this.ensureOpen();
    const stmt = this.db.prepare(sql);
    const rows: T[] = [];
    try {
      if (params !== undefined) {
        stmt.bind(params);
      }
      while (stmt.step()) {
        rows.push(stmt.getAsObject() as T);
      }
      return rows;
    } finally {
      stmt.free();
    }
  }

  transaction<T>(fn: () => T): T {
    this.ensureOpen();
    if (this.inTransaction) {
      return fn();
    }
    this.inTransaction = true;
    this.db.run('BEGIN TRANSACTION');
    try {
      const result = fn();
      this.db.run('COMMIT');
      this.inTransaction = false;
      this.scheduleSave();
      return result;
    } catch (err) {
      this.inTransaction = false;
      try {
        this.db.run('ROLLBACK');
      } catch {
        // ignore rollback failure if already aborted
      }
      throw err;
    }
  }

  private scheduleSave(): void {
    this.dirty = true;
    if (this.closed) {
      return;
    }
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flush();
    }, this.writeDebounceMs);
    if (typeof this.saveTimer.unref === 'function') {
      this.saveTimer.unref();
    }
  }

  flush(): void {
    if (this.closed) {
      return;
    }
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.dirty && fs.existsSync(this.dbPath)) {
      return;
    }

    const parentDir = path.dirname(this.dbPath);
    fs.mkdirSync(parentDir, { recursive: true });

    const data = this.db.export();
    const tmpPath = `${this.dbPath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, Buffer.from(data));
    fs.renameSync(tmpPath, this.dbPath);
    this.dirty = false;
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.flush();
    this.closed = true;
    this.db.close();
  }

  private ensureOpen(): void {
    if (this.closed) {
      throw new Error('[storage] Database is already closed');
    }
  }
}
