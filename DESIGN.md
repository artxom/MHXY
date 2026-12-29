# MHXY CBG Squad Analyzer — System Architecture & Design

> **梦幻西游手游 · 藏宝阁链接分析与五开低成本提升顾问**
> Target platform: Windows x64 Desktop (`.exe` NSIS installer + Portable), developed on macOS (Node 26 / ARM64) with GitHub Actions Windows CI builds.

---

## 1. System Goals & Architectural Principles

1. **Zero-OCR Pure CBG Data Ingestion**: Characters are imported directly from NetEase 藏宝阁 (`my.cbg.163.com`) character share links via two seamless paths:
   - **Direct CBG Fetch / JSON Parse** (when endpoint payload is directly accessible).
   - **Embedded Electron `BrowserWindow` Extractor**: Users browse/log in/complete any human verification normally inside an isolated Electron window and click **「一键提取当前角色」** (never bypassing CAPTCHA/anti-bot gates).
2. **Deterministic Math First, LLM Advisor Second**: LLMs are prone to arithmetic drift on exponential gem trees (`2^(n-1)`), asymmetric dual gem slots, dual-currency Silver-vs-Gold (`100:1`) trade-offs, and anti-乱敏 speed thresholds (`±5%` / `±10%`). Every calculation is computed by a deterministic, unit-tested TypeScript engine exposed both as IPC endpoints and as OpenAI-compatible **Tool Calling** functions.
3. **5-Box / Fixed Squad Synergy + Candidate Comparison**: Evaluates single characters, full 5-character squads (speed chain, stunt coverage, pet pool gaps, budget allocation), and side-by-side CBG purchase candidates across `精锐 69` / `勇武 89` / `神威 115` brackets and `PVE难度 / PVP` goals.
4. **Dual-Track Local Persistence + 3-Layer Memory**:
   - Structured relational database (`mhxy-analyzer.sqlite` via WASM `sql.js`) for squads, versioned character snapshots, diffs, chat sessions, tool calculation logs, and CJK search index.
   - Configurable human-readable **`sync-workspace/`** directory (`rules/*.json`, `prices/*.json`, `knowledge/*.md`, `memory/*.md`), hot-reloaded via `chokidar` so the user can edit rules/knowledge/prices directly on macOS via Antigravity/Gemini and sync via Git or cloud drive to Windows.
5. **Zero Cross-Platform Native Build Pain**: Pure-JS/WASM runtime dependencies (`sql.js`, `chokidar` v4, `undici`) avoid `node-gyp` / `electron-rebuild` / MSVC ABI mismatches between macOS Node v26 and Windows x64 Electron.

---

## 2. High-Level Architecture

```text
┌────────────────────────────────────────────────────────────────────────────┐
│                           Electron Main Process                            │
│  electron/main.ts (IPC Router + Window Lifecycle + Service Registry)       │
│                                                                            │
│  ┌──────────────────────┐  ┌────────────────────────────────────────────┐  │
│  │ cbg Service          │  │ storage Service                            │  │
│  │ - URL Parser         │  │ - sql.js WASM SQLite (atomic disk flush)   │  │
│  │ - Direct Fetch       │  │ - CJK Bigram BM25 Search Index             │  │
│  │ - Embedded CBG       │  │ - chokidar sync-workspace Hot Loader       │  │
│  │   BrowserWindow +    │  │ - Squad / Character / Snapshot / Diff CRUD │  │
│  │   webContents Hook   │  │ - Memory Ledger + Markdown Exporter        │  │
│  └──────────────────────┘  └────────────────────────────────────────────┘  │
│                                                                            │
│  ┌──────────────────────┐  ┌────────────────────────────────────────────┐  │
│  │ engine Service       │  │ llm Service                                │  │
│  │ - Dual-Slot Gem ROI  │  │ - Dual-Slot OpenAI Client (reasoning/fast) │  │
│  │ - Dual-Currency Calc │  │ - Per-Slot Proxy Support (undici)          │  │
│  │ - Speed-Chain Matrix │  │ - 3-Layer Context Assembler                │  │
│  │ - Stunt & Pet Audits │  │ - Live Tool Calling Loop -> engine Service │  │
│  │ - Candidate Valuer   │  │ - SSE Streaming + Post-Chat Memory Distill │  │
│  └──────────────────────┘  └────────────────────────────────────────────┘  │
└───────────────────▲────────────────────────────────────┬───────────────────┘
                    │ ipcMain.handle / webContents.send  │
                    │ (Frozen src/shared/ipc.ts)         │
┌───────────────────┴────────────────────────────────────▼───────────────────┐
│                   Preload Bridge (electron/preload.ts)                     │
│        contextIsolation: true, sandbox: true -> window.mhxyApi             │
└───────────────────▲────────────────────────────────────┬───────────────────┘
                    │                                    │
┌───────────────────┴────────────────────────────────────▼───────────────────┐
│                Renderer UI (React 18 + Vite + Tailwind CSS)                │
│  - Squad Overview & Speed-Chain / Stunt / Pet Matrices                     │
│  - CBG Link Importer & Embedded Browser Extractor Controls                 │
│  - Character Deep-Dive, Snapshot Diff & Candidate Comparison               │
│  - Dual-Slot LLM Advisor Chat (Streaming + Tool Trace + Memory Approval)   │
│  - Sync-Workspace Price Book, Knowledge Browser & Settings                 │
└────────────────────────────────────────────────────────────────────────────┘
```

---

## 3. SQLite & Chinese Full-Text Search Decision

### Why `sql.js` (WASM) + Pure-TS CJK Bigram BM25?
- **ABI & Cross-Build Reliability**: Native addons (`better-sqlite3`) frequently fail prebuild lookup on bleeding-edge Node v26 (macOS ARM64) and require Electron-version-specific ABI rebuilds on Windows CI. `sql.js` compiles SQLite3 to WebAssembly (`sql-wasm.wasm`), requiring **zero** C++ toolchains and behaving identically across macOS dev, Vitest unit tests, and packaged Windows `.exe`.
- **Atomic Disk Persistence**: On writes, `storage` exports `db.export()` and writes atomically via `mhxy-analyzer.sqlite.tmp` -> `fs.renameSync(...)` (coalesced with a short debounce + synchronous flush on `before-quit`). Database sizes for personal 5-box snapshots & chats stay comfortably under 5–50 MB, making in-memory queries sub-millisecond and atomic flushes <20 ms.
- **Superior Chinese Search Recall**: Default SQLite FTS5 (`unicode61`) does not segment unspaced Chinese strings (`冰清诀`, `罗汉金钟`, `配速乱敏`). Our `search_documents` table stores pre-computed **CJK bigrams + alphanumeric tokens** and scores matches with pure-TypeScript **BM25**, yielding high precision and recall for MHXY game terms without native FTS extensions.
- **Packaging Note**: `electron-builder.yml` explicitly includes:
  ```yaml
  asarUnpack:
    - "**/node_modules/sql.js/dist/sql-wasm.wasm"
  ```
  `storage` resolves the `.wasm` path via `locateFile` checking the unpacked path (`app.asar.unpacked/...`) first when `app.isPackaged` is true.

---

## 4. SQLite Database Schema

Managed by `electron/services/storage/db.ts` (schema version tracked via `PRAGMA user_version`):

| Table | Primary Key & Key Columns | Purpose |
|---|---|---|
| `squads` | `id`, `name`, `bracket`, `goal`, `server_name`, `budget_gold`, `budget_rmb`, `notes`, `member_ids_json`, `created_at`, `updated_at` | 5-box / fixed team definitions |
| `characters` | `id`, `squad_id`, `alias`, `role_override`, `is_candidate`, `latest_snapshot_id`, `created_at`, `updated_at` | Tracked characters & CBG purchase candidates |
| `character_snapshots` | `id`, `character_id`, `captured_at`, `source_type`, `source_url`, `ordersn`, `server_id`, `raw_payload_hash`, `snapshot_json`, `raw_payload_json` | Immutable versioned captures for progress diffing |
| `chat_sessions` | `id`, `title`, `squad_id`, `character_id`, `created_at`, `updated_at` | Persistent LLM consultation threads |
| `chat_messages` | `id`, `session_id`, `role`, `content`, `reasoning_content`, `tool_calls_json`, `model_used`, `created_at` | Full Q&A transcript with reasoning & tool traces |
| `calculation_logs` | `id`, `squad_id`, `character_id`, `tool_name`, `input_json`, `output_json`, `summary_text`, `created_at` | Audit trail of deterministic engine calculations |
| `memory_entries` | `id`, `scope`, `scope_id`, `category`, `content`, `status`, `source_session_id`, `created_at`, `updated_at` | Long-term editable & distilled memory ledger |
| `search_documents` | `id`, `source_type`, `source_ref`, `squad_id`, `title`, `content`, `tokens`, `updated_at` | Unified CJK bigram index across chats, logs, snapshots, `knowledge/*.md`, and `memory/*.md` |
| `app_settings` | `key`, `value_json`, `updated_at` | Local app settings (workspace path, active price profile, LLM configs) |

---

## 5. Sync-Workspace Plain-Text Contract

Default location:
- **Dev**: `<repo>/sync-workspace/`
- **Packaged Windows App**: Initialized from `process.resourcesPath/sync-workspace` into `%APPDATA%/mhxy-cbg-squad-analyzer/sync-workspace`, and freely re-pointed by the user via **Settings -> Choose Directory** to any Git repo or cloud-synced folder (OneDrive / iCloud / Syncthing).

Directory layout watched live by `chokidar`:

```text
sync-workspace/
├── rules/
│   ├── level-brackets.json     # 69/89/115 caps & PVE/PVP stat benchmarks
│   ├── gems.json               # Gem slots, stat/level, 2^(n-1) costs
│   ├── sects.json              # Sects, races, roles, speed priority, attr formulas
│   ├── fabao.json              # Fabao max levels, liangyi/sixiang & role recs
│   └── stunts-and-squad.json   # Stunt anger costs, squad targets, speed & pet rules
├── prices/
│   └── default-server.json     # User-editable server price book (silver & gold)
├── knowledge/
│   └── *.md                    # Human-edited MHXY strategy guides (auto-indexed)
└── memory/
    ├── README.md               # Ledger format spec
    └── <squad-or-global>.md    # Syncable Markdown exports of memory ledger
```

Whenever any file changes in `sync-workspace/`, `storage` debounces (300 ms), re-parses JSON/Markdown safely (recording per-file `parseErrors` without crashing), refreshes the CJK search index, and emits `IPC_EVENTS.WORKSPACE_CHANGED` to the UI.

---

## 6. 3-Layer LLM Context Injection & Tool Calling

### Dual-Slot OpenAI-Compatible Routing
- **`reasoning` slot** (e.g., `deepseek-reasoner`, `gpt-4.1`, `claude-sonnet`): Used for main squad/character consultation, upgrade planning, and multi-step tool calling. Supports `reasoning_content` streaming deltas when returned by DeepSeek-compatible APIs.
- **`fast` slot** (e.g., `deepseek-chat`, `gemini-2.5-flash`): Used for post-chat **memory distillation**, session title generation, and lightweight summarization.
- Each slot has independent `baseUrl`, `apiKey`, `model`, optional `proxyUrl` (via `undici.ProxyAgent`), `temperature`, `maxTokens`, and a live `testConnection` check.

### 3-Layer Context Pipeline (assembled per user message)
1. **Layer 1 — Always-On Compact Ground Truth**:
   - Latest compact snapshot summary of the active squad (or single character).
   - Latest deterministic pre-check summary (`compactMarkdownSummary`: benchmark gaps, asymmetric gem opportunities, speed-chain risks, stunt & pet pool gaps).
   - Active long-term memory ledger bullets (`memory_entries` with `status = 'active'` for `global` + active `squadId`/`characterId`).
2. **Layer 2 — Top-K CJK BM25 Recall**:
   - Searches `search_documents` using the user's latest prompt (`topK` configurable, default 6) across `knowledge/*.md`, prior `chat_messages`, and past `calculation_logs`.
3. **Layer 3 — Live Deterministic Tool Calling**:
   - Exposes engine functions to the LLM (`analyze_character`, `analyze_squad`, `calc_gem_upgrade`, `calc_cultivation`, `check_speed_chain`, `check_stunt_coverage`, `check_pet_pool`, `compare_candidates`, `get_server_prices`, `search_knowledge`).
   - Every tool invocation emits `tool_start` / `tool_end` stream events to the UI and logs an immutable record into `calculation_logs`.
4. **Post-Chat Memory Distillation**:
   - After an assistant turn completes (if `autoDistillMemory` is enabled or triggered manually), `fast` model proposes concise new memory bullets (`budget`, `speed_goal`, `adopted_plan`, `shopping_list`, `milestone`).
   - Proposals are emitted as `memory_proposals` events and stored with `status = 'proposed'` until the user approves/edits or dismisses them.

---

## 7. Frozen Contracts & Module Ownership Boundaries

### Frozen Shared Contracts (DO NOT BREAK)
- `src/shared/types.ts`: All domain entities (`SquadRecord`, `CharacterSnapshot`, `EquipmentItem` with `[GemSlot, GemSlot]`, `QilingSetSummary`, `StarChartSummary`, `LunhuiItem`, `FabaoItem`, `PetItem`, `CultivationStats`, `ServerPrices`, `AnalysisReport`, `UpgradeRecommendation`, `MemoryEntry`, `LlmConfig`, `ChatStreamEvent`).
- `src/shared/ipc.ts`: All `IPC_CHANNELS`, `IPC_EVENTS`, request/response payloads, and `MhxyApi` (`window.mhxyApi`).

### Downstream Worker Module Boundaries

| Module Path | Responsible Worker | Primary Export Contract |
|---|---|---|
| `electron/services/storage/index.ts` | `storage` worker | `createStorageService(opts: { dbPath: string; defaultWorkspaceDir: string; events: MainEventEmitter }): Promise<StorageServiceContract & StorageInternalApi>` |
| `electron/services/cbg/index.ts` | `cbg-importer` worker | `createCbgService(opts: { events: MainEventEmitter }): CbgServiceContract` |
| `electron/services/engine/index.ts` | `engine` worker | `createEngineService(opts: { storage: StorageInternalApi }): EngineServiceContract` |
| `electron/services/llm/index.ts` | `llm` worker | `createLlmService(opts: { storage: StorageInternalApi; engine: EngineServiceContract; events: MainEventEmitter }): LlmServiceContract` |
| `src/components/**`, `src/pages/**`, `src/store/**`, `src/App.tsx` | `ui` worker | Renderer UI consuming `window.mhxyApi` exclusively |
| `sync-workspace/**` | `knowledge-author` worker | Rules JSON, default server prices, Chinese strategy docs, memory README |
| `research/**`, `fixtures/**` | `cbg-researcher` worker | CBG protocol spec & captured real character JSON fixtures |

---

## 8. Build, Test & Windows Packaging Workflow

### Local Commands (macOS or Windows)
- `npm run dev` — Starts Vite renderer (`:5173`) + esbuild Electron bundle + launches Electron.
- `npm run typecheck` — Strict TypeScript check across both `tsconfig.json` (renderer + tests) and `tsconfig.node.json` (electron + shared).
- `npm run build` — Production Vite bundle (`dist/`) + esbuild Electron CJS bundles (`dist-electron/main.cjs`, `dist-electron/preload.cjs`).
- `npm test` — Runs Vitest unit & integration test suites (`tests/**/*.test.ts`).
- `npm run package:win` — Builds Windows x64 NSIS installer (`*-win-x64-setup.exe`) and Portable executable (`*-win-x64-portable.exe`) into `release/<version>/`.

### GitHub Actions Windows CI (`.github/workflows/build-windows.yml`)
Runs on `windows-latest` with Node 22 LTS on push/PR/tag/manual dispatch:
1. `npm ci`
2. `npm run typecheck`
3. `npm test`
4. `npm run package:win` (unsigned local distribution with `CSC_IDENTITY_AUTO_DISCOVERY=false`)
5. Uploads both NSIS setup `.exe` and portable `.exe` artifacts for direct download onto Windows.
