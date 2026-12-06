# M0-07-T1 — Entkopplung, Profil-Lifecycle, Boot-Sequenz & Health-Gate

- **Ticket-ID:** `M0-07-T1`
- **Status:** `ERLEDIGT auf m0/m0-07-live-cutover` (unabhängiges DeepSeek-Read-only-Review-`GO` auf exakt Commit `a67ec7137279b67b57d3af7f1ccd00fc536057c5`, 2026-12-06)
- **Integrationsbranch:** `m0/m0-07-live-cutover` (abgezweigt vom M0-07-Planungscommit `f5bce134` auf `main`)
- **Audit- / Plan-Bezug:** Audit `4.1` (Boot-/Quarantäne-Fundament), Audit `5.2` (Boot-Reihenfolge & Pre-Ready-Sperre), Review-Befunde #1 & #2
- **Priorität:** `Kritisch` (Fundament für alle weiteren M0-07-Tickets)
- **Konfliktachse:** Kern-Fundament (seriell zuerst auf `m0/m0-07-live-cutover`)

## Ziel / Ergebnis
1. **Saubere Modul-Entkopplung vor dem Boot:**
   - `BackupConflictError` und `assertNoActiveWorkForRestore()`/`assertNoActiveLearningWork()` in ein schlankes Modul `src/server/backup-guards.ts` auslagern (`backups.ts` re-exportiert kompatibel).
   - `rollBackReplaceV2` und `recoverInterruptedBackupRestoreV2` (samt WAL-/Journal-Validierung) in `src/server/backup-recovery-v2.ts` auslagern — **0 Importe** von `stores.ts`, `learner-memory.ts` oder `backups.ts`. `backups-v2.ts` importiert und re-exportiert daraus.
   - `instrumentation.ts` darf beim Bootstrap niemals `stores.ts` oder `learner-memory.ts` laden, bevor Recovery und Migration abgeschlossen sind.
2. **Einzige zentrale Koordinations-Autorität auf `globalThis` (`src/store/sqlite/profile-lock.ts`):**
   - Kanonische Pfadnormalisierung pro `dataDir` (inkl. `fs.realpathSync.native` sofern vorhanden + Windows-Case-Folding), sodass Registry, DB und Dateiwächter stets denselben Schlüssel nutzen.
   - Zustandsmodell pro Profil:
     - `bootState: "uninitialized" | "bootstrapping" | "ready" | "failed"`
     - `serviceReady: boolean` (tatsächliche Betriebsbereitschaft: erst `true`, nachdem Storage-Bootstrap `ready` **und** die nachgelagerte Runtime-Initialisierung in `instrumentation.ts` — ab `T2` `initializeRuntimeServices()` — erfolgreich abgeschlossen sind)
     - `quarantinedReason: string | null` + `quarantinedCode: "PROFILE_LOCKED" | "PROFILE_QUARANTINED" | "BOOT_FAILED" | null` + `quarantinedLockPath: string | null`
     - `maintenancePhase: "idle" | "draining" | "exclusive" | "reloading"`
     - `activeLongRunningOps: Set<symbol>` (API für `M0-07-T3`: `beginLongRunningProfileOperation`, `endLongRunningProfileOperation`, `hasActiveLongRunningOperations` — strikt getrennt von kurzen lokalen Queue-Arbeiten, die während `draining` abfließen)
   - Exporte: `ProfileQuarantinedError` (HTTP `503`), `ProfileNotBootstrappedError` (HTTP `503`), `quarantineProfile(dataDir, err)`, `markProfileServiceReady(dataDir)`, `getProfileHealth(dataDir)`, `assertProfileReady(dataDir, exclusiveToken?)`, `assertProfilePathWritable(targetPath, exclusiveToken?)`, `setMaintenancePhase(...)`, sowie Test-Reset-Helfer `resetProfileLifecycleForTest(dataDir)`.
   - `src/store/sqlite/queues.ts`: Zentraler Helper `withAllProfileWorkQueues(fn)` mit verbindlicher Ordnung `backup → library → goal → learner → exam-sim → activity`.
3. **Striktes Pre-Ready- & Schema-Gate (`db.ts`, `schema.ts`, `migrate-legacy.ts`):**
   - `migrateLegacyProfileToSqlite(dataDir, options)` akzeptiert optionales `_exclusiveToken?: symbol` (analog `recoverInterruptedBackupRestoreV2`), damit Recovery + Migration + DB-Prüfung innerhalb **einer ununterbrochenen** exklusiven Bootstrap-Klammer laufen.
   - `src/store/sqlite/db.ts`: `getOrOpenEntry()` weist reguläre Aufrufer (ohne gültigen Bootstrap-/Exclusive-Token) **grundsätzlich** ab, solange `bootState !== "ready"` oder `quarantinedReason !== null` (`503`). Interner/exportierter Helfer `openAppDbWithToken(dataDir, exclusiveToken)` erlaubt kontrolliertes Öffnen während des Bootstraps.
   - `src/store/sqlite/schema.ts`: Für bestehende DBs mit `user_version === CURRENT_DB_SCHEMA_VERSION` wird nicht nur das Pragma geprüft, sondern explizit die Existenz aller **13 Pflicht-Tabellen** (`schema_meta`, `chats`, `chat_messages`, `chat_image_snapshots`, `jobs`, `competencies`, `evidence`, `evidence_competencies`, `watchpoints`, `observations`, `goals`, `exam_simulations`, `kv_state`). Fehlende Tabellen werfen deterministisch.
4. **Verbindliche Boot-Sequenz, Shutdown-Handler & `/api/health`:**
   - `[NEW] src/server/profile-bootstrap.ts`: `bootstrapProfileStorage(dataDir)` führt unter dauerhaftem `ProfileOwnerLease` (`acquireProfileOwnerLock`) in einer ununterbrochenen `withExclusiveProfileLockSync(dataDir, "startup-bootstrap", (token) => ...)`-Klammer nacheinander aus:
     1. Einmalige Registrierung der Shutdown-Handler (`SIGINT`, `SIGTERM`, Electron-IPC `{ type: "lh:shutdown" }`): schließt Admission, wartet bis aktive Maintenance/Swap-Grenze frei ist, ruft `closeAllAppDbs()` + `releaseAllProfileLocks()` auf und beendet sauber.
     2. `recoverInterruptedBackupRestoreV2(dataDir, token)` (V1- und V2-Journale).
     3. `migrateLegacyProfileToSqlite(dataDir, { _exclusiveToken: token })`.
     4. `openAppDbWithToken(dataDir, token)` (Schema-/13-Tabellen-Validierung).
     5. Setzt `bootState = "ready"`.
   - Bei erwarteten Profilfehlern (`ProfileLockError`, Recovery-/Migrations-/Schema-Fehler): `bootState = "failed"` + `quarantineProfile(...)`, Rückgabe `{ ok: false, ... }` (kein ungefanger Throw aus `instrumentation.ts::register()`), **kein** Start von `initializeModelCatalog()`, `syncCustomProvider()` oder `initializePlugins()`.
   - `instrumentation.ts`: Ruft für `NEXT_RUNTIME === "nodejs" && NEXT_PHASE !== PHASE_PRODUCTION_BUILD` als allererstes `bootstrapProfileStorage(PATHS.data)` auf; startet nachgelagerte Dienste (`initializeModelCatalog()`, `initializePlugins()`, ab `T2` davor `initializeRuntimeServices()`) nur bei `ok === true` und setzt **erst nach deren Abschluss** `markProfileServiceReady(PATHS.data)` (Fehler einzelner Dritt-Plugins bleiben gemäß `instrumentation.ts:3-4` non-fatal; Fehler in der Kern-Runtime-Initialisierung setzen `bootState = "failed"`).
   - `app/api/health/route.ts`: Liest ausschließlich `getProfileHealth(PATHS.data)` (ohne DB zu öffnen) und unterscheidet explizit drei Zustände:
     1. **Betriebsbereit (`200`):** `{ ok: true }` nur bei `bootState === "ready" && serviceReady === true && !quarantinedReason`.
     2. **Temporäres Boot-`503` (`retryable: true`):** `{ ok: false, retryable: true, code: "BOOT_IN_PROGRESS", error }` solange `bootState` `"uninitialized"` oder `"bootstrapping"` ist oder `serviceReady === false` ohne Fehler.
     3. **Endgültiges Boot-/Quarantäne-`503` (`retryable: false`):** `{ ok: false, retryable: false, code: "PROFILE_LOCKED" | "PROFILE_QUARANTINED" | "BOOT_FAILED", error, lockPath? }` bei `bootState === "failed"` oder `quarantinedReason !== null`.

## Betroffene Dateien
- `[NEW]` `src/server/backup-guards.ts`
- `[NEW]` `src/server/backup-recovery-v2.ts`
- `[NEW]` `src/server/profile-bootstrap.ts`
- `[NEW]` `src/server/profile-health.ts` (schmaler Read-only-Pre-Boot-Barrel für `/api/health`, dokumentiert in `eslint.config.mjs` & `docs/architecture.md`)
- `[MODIFY]` `eslint.config.mjs` & `docs/architecture.md` (Ausnahme für `src/server/profile-health.ts`)
- `[MODIFY]` `src/store/sqlite/profile-lock.ts`
- `[MODIFY]` `src/store/sqlite/queues.ts`
- `[MODIFY]` `src/store/sqlite/db.ts`
- `[MODIFY]` `src/store/sqlite/schema.ts`
- `[MODIFY]` `src/store/sqlite/migrate-legacy.ts`
- `[MODIFY]` `src/server/backups.ts` (nur Re-Export von `BackupConflictError`/`assertNoActiveWorkForRestore`/`assertNoActiveLearningWork` aus `backup-guards.ts`)
- `[MODIFY]` `src/server/backups-v2.ts` (nur Import/Re-Export von `backup-recovery-v2.ts` & `backup-guards.ts`)
- `[MODIFY]` `instrumentation.ts`
- `[MODIFY]` `app/api/health/route.ts`
- `[MODIFY]` Betroffene bestehende `tests/m0-*.test.ts` (21 Dateien, ausschließlich expliziter Bootstrap-Aufruf für Temp-Profile, **0 Abschwächung** bestehender Assertions) & `tests/proxy-trust.test.ts` (Pre-Boot-Health-Vertrag `503 BOOT_IN_PROGRESS`)
- `[NEW]` `tests/m0-07-boot-recovery-and-quarantine.test.ts`

## Abhängigkeiten
- **Benötigt:** `main` @ `ff9f5f6f` (alle 16 Vor-M0-07-Audit-Befunde erledigt).
- **Entsperrt:** `M0-07-T2` und `M0-07-T5`.

## TDD-Abnahmekriterien
1. **Pre-Ready-Gate:** Direktes `getAppDb(tempDir)` vor `bootstrapProfileStorage(tempDir)` wirft **immer** (`ProfileNotBootstrappedError`) — sowohl auf leerem Verzeichnis als auch auf bestehender DB, auch bei vorhandenem Restore-Journal oder Legacy-JSONs; legt keine DB-Datei an.
2. **Schema-Prüfung:** Bestehende `learnharness.db` mit `PRAGMA user_version = 1`, aber fehlender Pflicht-Tabelle (z. B. `observations` gelöscht) → Boot schlägt fail-closed fehl (`bootState = "failed"`, `quarantined`), `/api/health` antwortet `503`.
3. **V1- & V2-Recovery vor Migration:** Synthetische Profile mit (a) V1-`.replace-journal.json` (ohne `phase`), (b) V2-Journal `pre_db_swap` inkl. gültigem WAL, (c) V2-Journal `db_swapped`, (d) `.restore-committed` → `bootstrapProfileStorage` räumt/rollt vor Migration und vor DB-Öffnen sauber zurück.
4. **v0.8.2-Migration beim Boot:** Profil mit Legacy-JSONs + verwaisten `.migrating-*` → einmalige Migration beim ersten Boot, zweiter Boot öffnet bestehende DB direkt ohne Duplikate.
5. **Differenzierter Lock-, Boot- & Quarantine-Health-Vertrag:**
   - Vor Abschluss von Boot + Service-Init (`uninitialized` / `bootstrapping` / `serviceReady = false`) liefert `/api/health` `503 { ok: false, retryable: true, code: "BOOT_IN_PROGRESS" }`.
   - Bestehende aktive/stale/leere `.profile.lock` sowie widersprüchlicher Journal-/WAL-Stand oder Schema-Fehler → `bootstrapProfileStorage` überführt in endgültig gesperrten Zustand, `/api/health` liefert `503 { ok: false, retryable: false, code, error, lockPath? }`, Plugins/DB bleiben ungeöffnet.
   - Erst nach `bootState === "ready"` **und** `markProfileServiceReady(...)` liefert `/api/health` `200 { ok: true }`.
6. **Zweiter OS-Prozess:** Zweiter Child-Prozess auf demselben `LH_DATA_DIR` während aktivem Lease/Swap scheitert deterministisch mit `ProfileLockError` (`active`) und rührt kein Journal an.
7. **Entkopplungs-Test:** Import von `profile-bootstrap.ts` / `backup-recovery-v2.ts` triggert keinen Import von `stores.ts`.
8. **Verifikation:** `tests/m0-07-boot-recovery-and-quarantine.test.ts` + alle bestehenden `tests/m0-*.test.ts` grün, `npx tsc --noEmit` Exit 0, ESLint auf allen geänderten Dateien Exit 0.

## Grenzen
- **Noch kein** Umschalten von `src/server/stores.ts` auf SQLite (erfolgt in `M0-07-T2`).
- **Kein** Lazy-Bootstrap in `stores.ts` und **keine** Profil-Sperre in `proxy.ts`.
- Keine echten Nutzerprofile (`%APPDATA%\LearnHarness`, `repo/data`), kein Push, kein Merge nach `main`.
