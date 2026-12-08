# M0-08-T1 — Runtime-Smoke-Gate (`node:sqlite`, FTS5, `/api/health`), Capability-Marker & Leak-Guard

- **Status:** ERLEDIGT auf `m0/m0-08-platform-acceptance` (`66e8fa414ddbc51601558a4c0f7b86310fb83755`, DeepSeek-Review `GO`)
- **Abhängigkeiten:** `main` @ `bb2afd2e`
- **Plan-Referenz:** [`../m0-08-plan.md`](../m0-08-plan.md) · [`../../v0.9.0-implementation-plan.md`](../../v0.9.0-implementation-plan.md) (Task 0.4 / 0.5)

## Ziel

1. Eindeutigen Storage-Capability-Marker (`lh-bundle-meta.json`) im kuratierten `.next/standalone`-Payload erzeugen, damit `update-server.sh` (`M0-08-T2`) SQLite-fähige Entwicklungsfassungen (`package.json @ 0.8.2`) und spätere `v0.9+`-Releases eindeutig von historischen JSON-only-Releases (`v0.8.2`) unterscheiden kann.
2. `scripts/build-server.mjs` gegen versehentliches Mitpaketieren von `learnharness.db*` oder `.profile.lock` im Standalone-Root absichern.
3. `scripts/smoke-server.mjs` um die verbindlichen M0-Runtime-Prüfungen erweitern (`node:sqlite` + FTS5 `unicode61 remove_diacritics 2` & `trigram` + `bm25()`, `lh-bundle-meta.json`-Prüfung, `GET /api/health` → `200 { ok: true }`, `learnharness.db`-Existenz sowie konsistentes 15-s-Shutdown-Budget beim `SIGTERM`-Teardown inkl. `.profile.lock`-Freigabe auf POSIX).

## Erlaubte Dateien

- `scripts/build-server.mjs`
- `scripts/smoke-server.mjs`
- `tests/desktop-payload.test.ts`

## Verträge & Details

1. **Bundle-Capability-Marker (`scripts/build-server.mjs`):**
   - Schreibt `path.join(STANDALONE, "lh-bundle-meta.json")` mit deterministischem JSON:
     ```json
     {
       "storageEngine": "sqlite",
       "dbSchemaVersion": 1
     }
     ```
   - `dbSchemaVersion` entspricht `CURRENT_DB_SCHEMA_VERSION` (`1` in `src/store/sqlite/schema.ts`).
2. **Leak-Guard (`scripts/build-server.mjs`):**
   - Lehnt zusätzlich zu `data/` und Secrets jede Datei im `STANDALONE`-Root ab, die auf `^learnharness\.db(?:-(?:wal|shm|journal)|\.migrating.*)?$` oder `^\.profile\.lock$` passt (case-insensitiv).
3. **Runtime-Smoke-Gate (`scripts/smoke-server.mjs`):**
   - **Offline-SQLite-/FTS5-Probe im Ziel-`RUNTIME`** (sowohl Host-Node als auch `--electron` mit `ELECTRON_RUN_AS_NODE=1`):
     - Lädt `node:sqlite`, öffnet `:memory:`, prüft `CREATE VIRTUAL TABLE t_uni USING fts5(title, body, tokenize='unicode61 remove_diacritics 2')`, `CREATE VIRTUAL TABLE t_tri USING fts5(body, tokenize='trigram')`, Insert + `MATCH` + gewichtetes `bm25(t_uni, 3.0, 1.0)`.
   - **Bundle-Meta-Probe:** Verifiziert `lh-bundle-meta.json` in `standalone` (`storageEngine === "sqlite"` und `dbSchemaVersion >= 1`).
   - **Live-Health- & DB-Probe:**
     - `GET /api/health` liefert HTTP `200` und JSON `{ ok: true }`.
     - `<LH_DATA_DIR>/learnharness.db` existiert nach Boot.
   - **Konsistentes Shutdown-Budget:**
     - `kill()` wartet bis zu **15.000 ms** (konsistent zu `performGracefulProfileShutdown` in `src/server/profile-bootstrap.ts:56`) auf geordneten Exit nach `SIGTERM` statt 3.000 ms; auf POSIX (`process.platform !== "win32"`) wird zusätzlich verifiziert, dass nach sauberem `SIGTERM`-Exit kein `.profile.lock` in `dataDir` zurückbleibt.

## Abnahmekriterien

- [x] TDD: Rote Regressionstests in `tests/desktop-payload.test.ts` für `lh-bundle-meta.json` und `learnharness.db*`/`.profile.lock`-Refusal nachgewiesen, dann minimal umgesetzt und grün.
- [x] `node --import tsx --test tests/desktop-payload.test.ts` Exit 0 (13/13 Pass, 0 Fail).
- [x] `npm run build` → `node scripts/smoke-provider-runtime.mjs` → `node scripts/build-server.mjs` → `node scripts/smoke-server.mjs --electron` → `node scripts/smoke-server.mjs --isolated` jeweils Exit 0 (inkl. geloggter SQLite/FTS5-, Bundle-Meta- und `/api/health`-Checks).
- [x] `npx tsc --noEmit`, `npx eslint` auf geänderten Dateien, `graphify update .`: jeweils Exit 0.
- [x] Interner `/code-review` (Standards + Spec) + unabhängiger DeepSeek-Read-only-Ticket-Review **`GO`** auf exakt `66e8fa414ddbc51601558a4c0f7b86310fb83755` (0 blockierende Befunde; POSIX-`SIGTERM`/`.profile.lock`-Zweig wird real in `M0-08-T3` auf Linux ausgeführt).
