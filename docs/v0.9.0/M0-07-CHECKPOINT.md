# M0-07 Checkpoint (`m0/m0-07-live-cutover`)

> **Stand:** 2026-12-08  
> **Branch:** `main` (Fast-Forward-Integration aus `m0/m0-07-live-cutover`: `f5bce134` → `a42a52f2`, unpushed)  
> **Letzter extern geprüfter Code-/Test-Commit (M0-07-GO):** `c6a0bdba433b0bcfb242a182cdd65538506d17d2` (kumulatives externes **GPT-6.2-Sol-High-M0-07-Release-Gate `GO`**; Produktionscode identisch zu `f9edf06e604f4016e2900d58fbeb931fbba72101`)  
> **Laufende Worker:** keine  
> **Merge nach `main` / Push:** Fast-Forward nach `main` abgeschlossen & vollständig verifiziert; **kein `git push`, kein Start von `M0-08`**

---

## 1. Ticket-Status auf `m0/m0-07-live-cutover`

| Ticket | Status | Geprüfter Code-Commit | Review-Nachweis |
|---|---|---|---|
| [`M0-07-T1`](./m0-07/issues/M0-07-T1-decoupling-lifecycle-and-boot.md) | **ERLEDIGT auf `m0/m0-07-live-cutover`** | `a67ec7137279b67b57d3af7f1ccd00fc536057c5` | Interner `/code-review` (Standards + Spec) → 1. DeepSeek-Read-only-Review (`b0be8d16`: `NO-GO`, 4 Befunde) → Fixes → DeepSeek-Read-only-Nachreview (`a67ec713`: **`GO`**, 0 offene Befunde) |
| [`M0-07-T2`](./m0-07/issues/M0-07-T2-stores-queues-and-b09-transactions.md) | **ERLEDIGT auf `m0/m0-07-live-cutover`** | `3dc6687efaf6fa9b12c26f3538cc0028ae5cf329` | Interner `/code-review` (Standards + Spec, 5 Befunde auf `53c3939a` direkt behoben → `3dc6687e`) → Unabhängiger DeepSeek-Read-only-Review (`3dc6687e`: **`GO`**, 0 offene Befunde) |
| [`M0-07-T3`](./m0-07/issues/M0-07-T3-exclusivity-drain-and-file-guards.md) | **ERLEDIGT auf `m0/m0-07-live-cutover`** | `0592a9a185fccb6d9378ca933c555f96ba34deda` | Interner `/code-review` (Standards + Spec, 5 Befunde auf `4a877d98` direkt behoben → `0592a9a1`) → Unabhängiger DeepSeek-Read-only-Review (`0592a9a1`: **`GO`**, 0 offene Befunde) |
| [`M0-07-T4`](./m0-07/issues/M0-07-T4-backup-routes-transfers-and-plugin-reload.md) | **ERLEDIGT auf `m0/m0-07-live-cutover`** | `43a214aa9a864553e2f809b48ba25bee555047e5` | Interner `/code-review` (4 Befunde auf `b4ffb87d` direkt behoben → `3eb133c8`) → 1. DeepSeek-Read-only-Review (`3eb133c8`: `NO-GO`, 2 Befunde: `POST /api/backups`-Admission & `413`-Regex) → Fixes → DeepSeek-Read-only-Nachreview (`43a214aa`: **`GO`**, 0 offene Befunde) |
| [`M0-07-T5`](./m0-07/issues/M0-07-T5-electron-wiring-and-graceful-shutdown.md) | **ERLEDIGT auf `m0/m0-07-live-cutover`** | `bf6798258489af57487fbe63ad074f5a3e9893b4` | Interner `/code-review` (Standards + Spec, Befunde auf `197b535c` direkt behoben → `bf679825`) → Unabhängiger DeepSeek-Read-only-Review (`bf679825`: **`GO`**, 0 offene Befunde) |
| [`M0-07-T6`](./m0-07/issues/M0-07-T6-legacy-cli-guards-and-backfill.md) | **ERLEDIGT auf `m0/m0-07-live-cutover`** | `48382315070a3c4c8c2b8f04515944bafa76d25e` | Interner `/code-review` (Standards + Spec, Befunde auf `139cef7a` → `0b9ae46c`) → DeepSeek-Read-only-Reviews (`0b9ae46c`: `NO-GO`, ABA-Prüfung unerreichbar → `fed3f33a`: `NO-GO`, Study-Library-Disk-Pfade & Attachment-Meta-ABA → `93e91fc8`: `NO-GO`, `library/catalog.json`-ABA → `82521056`: `NO-GO`, kopierte Ordner-`diskIdentity` & Future-`updatedAt` → Grundannahmen-Fix `onCatalogRawRead` → `48382315`: **`GO`**, 0 blockierende Befunde) |
| [`M0-07-T7`](./m0-07/issues/M0-07-T7-e2e-crash-matrix-and-test-cutover.md) | **ERLEDIGT auf `m0/m0-07-live-cutover`** | `7b5ddfc9478deca3bf772ad57931ae8b0ffd55c3` (Ticket) / `c6a0bdba433b0bcfb242a182cdd65538506d17d2` (M0-07-GO) | Interner `/code-review` (Standards + Spec) → Unabhängiger DeepSeek-Read-only-Ticket-Review (`7b5ddfc9`: **`GO`**, 0 Blocker) → Umfassender **GPT-6.2-Sol-High-Abschlussreview** (`7b5ddfc9`: `NO-GO`, 7 Blocker) → TDD-Fixes & gezielte Re-Reviews 1–6 (`f9edf06e`: **`GO`**) → Test-Anpassung (`c6a0bdba`, 0 Produktionscode-Änderungen) → GPT-6.2-Sol-High-Bestätigung (`c6a0bdba`: **`GO`**) |

---

## 2. Zusammenfassung `M0-07-T1` (`f5bce134..a67ec713`)

### Commits auf `m0/m0-07-live-cutover`
- `2764a0a3` — `feat(m0-07-t1): decouple boot recovery, add profile lifecycle authority and health gate`
- `1338ab4b` — `test(m0-07-t1): add boot/recovery/quarantine acceptance suite and explicit test bootstrap`
- `b0be8d16` — `fix(m0-07-t1): close shutdown admission, enforce BOOT_FAILED state and health barrel`
- `a67ec713` — `fix(m0-07-t1): restore dryrun foreign-lock race test, update proxy-trust health test, clean db import` *(geprüfter GO-Commit)*

### Umgesetzte Architektur- & Sicherheitsverträge
1. **Modul-Entkopplung:** `src/server/backup-guards.ts`, `src/server/backup-recovery-v2.ts` (0 Importe von `stores.ts`, `learner-memory.ts`, `backups.ts`, `backup-guards.ts`), schmaler Pre-Boot-Read-only-Barrel `src/server/profile-health.ts` (dokumentiert in `eslint.config.mjs` & `docs/architecture.md`).
2. **Zentrale `globalThis`-Koordinations-Autorität (`src/store/sqlite/profile-lock.ts`, `src/store/sqlite/queues.ts`):** Kanonische Pfadnormalisierung (`realpathSync.native` + Windows-Case-Folding, geteilt mit `db.ts`), Zustandsmodell (`bootState`, `serviceReady`, Quarantäne, `maintenancePhase`, `activeLongRunningOps`, Shutdown-Admission-Sperre), `ProfileQuarantinedError`/`ProfileNotBootstrappedError` (`503`), `withAllProfileWorkQueues` in kanonischer Ordnung `backup → library → goals → learner → exam-sim → activity`.
3. **Striktes Pre-Ready- & 13-Tabellen-Schema-Gate (`db.ts`, `schema.ts`, `migrate-legacy.ts`):** Reguläre Aufrufer vor `bootState === "ready"` oder bei Quarantäne/Shutdown fail-closed (`503`, 0 DB-/Lock-Dateien angelegt); `openAppDbWithToken` validiert aktiven Exclusive-Token; `ensureAppDbSchema` prüft alle 13 Pflicht-Tabellen auch bei bestehendem `user_version === 1`; `migrateLegacyProfileToSqlite` unterstützt `_exclusiveToken`.
4. **Boot-Sequenz, Shutdown & `/api/health` (`profile-bootstrap.ts`, `instrumentation.ts`, `app/api/health/route.ts`):** Ununterbrochene `withExclusiveProfileLockSync`-Klammer unter dauerhaftem `ProfileOwnerLease` (Recovery V1+V2 → Migration → `openAppDbWithToken` → `ready`); erwartete Boot-Fehler überführen in `BOOT_FAILED`/`PROFILE_LOCKED` ohne ungefangenen Throw und überspringen Catalog/Plugins; `PHASE_PRODUCTION_BUILD` überspringt Boot komplett; Shutdown-Handler schließt Admission, wartet auf aktive Maintenance-/Exclusive-Locks, schließt DBs und gibt Locks frei; `/api/health` unterscheidet `200`, `503 retryable: true` und `503 retryable: false`.

### Verifikation & Review-Ergebnisse
- **Vollständige M0-Suite (`tests/m0-*.test.ts`, 27 Dateien):** **290/290 Tests, 65 Suites, 0 Fehler, 0 Skips (Exit 0)** (inkl. `tests/m0-07-boot-recovery-and-quarantine.test.ts` 22/22 sowie 2-GiB-/256-MiB-/`ENOSPC`-Benchmarks).
- **Fokussierte Nachreview-Suite (`m0-audit-dryrun-hardening`, `proxy-trust`, `m0-07-boot-recovery-and-quarantine`):** **43/43 Tests, 11 Suites, 0 Fehler (Exit 0)** (`proxy-trust.test.ts` 6/6 grün).
- **`npx tsc --noEmit`:** Exit 0.
- **`npx eslint` auf allen geänderten/neuen Dateien:** Exit 0.
- **`graphify update .`:** Exit 0 (Graph aktuell).
- **Unabhängiger DeepSeek-Read-only-Ticket-Review:** **`GO`** auf exakt `a67ec7137279b67b57d3af7f1ccd00fc536057c5` (alle 4 Befunde aus dem Erstreview auf `b0be8d16` geschlossen, 0 neue Befunde).

---

## 3. Zusammenfassung `M0-07-T2` (`8c0f03f8..3dc6687e`)

### Commits auf `m0/m0-07-live-cutover`
- `53c3939a` — `feat(m0-07-t2): switch 6 live stores & queues to SQLite and enforce B-09 transactions`
- `3dc6687e` — `fix(m0-07-t2): preserve malformed evidence JSON, harden goal cleanup, and fix rollback/register tests` *(geprüfter GO-Commit)*

### Umgesetzte Architektur- & Sicherheitsverträge
1. **Live-Store-Cutover & Runtime-Init (`src/server/stores.ts`, `instrumentation.ts`, `src/server/observability.ts`):** Alle 6 vernetzten Stores (`chatStore`, `jobStore`, `learnerStore`, `goalsStore`, `activityIndexStore`, `examSimStore`) auf SQLite umgestellt; 4 Dateistores unverändert. Modul-Top-Level-Seiteneffekte aus `stores.ts` entfernt und in `initializeRuntimeServices()` ausgelagert; Aufruf erst in Schritt 4 von `instrumentation.ts` nach `boot.ok` (vor Catalog, Plugins und `markProfileServiceReady`), bei Fehler fail-closed auf `BOOT_FAILED` (`503 retryable: false`). `observability.ts` nutzt/re-exportiert `stores.chatStore`.
2. **`globalThis`-Queues & synchrone Activity (`goals.ts`, `learner-memory.ts`, `exam-sim.ts`, `library.ts`, `activity-index.ts`):** Alle seriellen Queues auf `enqueueSqliteGoalWork`, `enqueueSqliteLearnerWork`, `enqueueSqliteExamSimWork` bzw. `enqueueNamedSerialWork("library", fn)` umgestellt; `activity-index.ts` bleibt strikt synchron und nutzt `emitAppDbEvent(...)`.
3. **Vollständige B-09 Cross-Store-Transaktionen & Event-Parität (`goals.ts`, `learner-memory.ts`, `chats.ts`, `app/api/learner/memory/route.ts`):**
   - `deleteGoal(id)` bereinigt atomar `goals`, `competencies`, `exam_simulations`, `chats` (`goal_id`/`roadmap_node_id` + `learningContext` via `saveLearningContext`), `observations` und `evidence` (Spalten + `payload_json`) unter Schutz überlebender Goals mit gleichen per-Goal-Node-IDs (`node_1`, …).
   - `archiveCompetency(id)` bereinigt atomar `competencies`, `watchpoints`, `observations` und `goals`.
   - `finishChatRecordDeletion(chatId)` bereinigt atomar `jobs`, `chats`, `evidence` (`chat_id = NULL` + `payload_json.chatId`), `activity_index` und `goals.linkedSessionIds`; In-Memory-Folgeaktionen (`discardChatDeliveries`, `clearTurnFailure`, `sideChats.stopAll`) laufen erst nach Commit; vorgelagerte Dateigrenze `deleteChatTraces` explizit dokumentiert.
   - `updateSessionLearningContext(...)` kapselt `ensureCompetency` + `saveLearningContext` + `updateActivityIndexForChat` atomar im Server-Layer (ESLint-4-Zonen-konform) ohne doppelte `activity-index-changed`-Emission.
4. **Bugfix `legacyRepairV080At` (`learner-memory.ts::runMemoryCuratorNow`):** Erfolgreiche Curator-Läufe mergen `readCuratorState()`, erhalten `legacyRepairV080At` und bereinigen veraltetes `lastError`.

### Verifikation & Review-Ergebnisse (`3dc6687e`)
- **Ticket-Suite (`tests/m0-07-b09-transactions-and-store-cutover.test.ts`):** **31/31 Tests, 7 Suites, 0 Fehler, 0 Skips (Exit 0)** (inkl. echtem `instrumentation.register()`-Fehlerpfad, echten `captureEventsExpectThrow`-Rollback-Assertions an allen Kaskadenübergängen und statischem Import-Guard).
- **Vollständige M0-Suite (`tests/m0-*.test.ts`, 28 Dateien):** **321/321 Tests, 72 Suites, 0 Fehler, 0 Skips (Exit 0)** (inkl. T12-Near-2-GiB-/`ENOSPC`-Nachweisen; unabhängig erneut bestätigt im DeepSeek-Review auf `3dc6687e`).
- **`npx tsc --noEmit`**, **`npx eslint` auf allen 11 Dateien**, **`graphify update .`** & **`git diff --check`:** jeweils **Exit 0** / sauber.
- **Unabhängiger DeepSeek-Read-only-Ticket-Review:** **`GO`** auf exakt `3dc6687efaf6fa9b12c26f3538cc0028ae5cf329` (0 offene Befunde).

---

## 4. Zusammenfassung `M0-07-T3` (`018971e1..0592a9a1`)

### Commits auf `m0/m0-07-live-cutover`
- `5175b6a7` — `feat(m0-07-t3): add Class-A/B admission gates, ALS queue continuation, and atomic-write token guards`
- `9bf43689` — `feat(m0-07-t3): guard plugin and file writers against exclusive maintenance`
- `610dd694` — `feat(m0-07-t3): register Class-A operations and harden restore conflict guards`
- `4a877d98` — `test(m0-07-t3): add exclusivity/drain/file-guard acceptance suite and harden curator/job admission`
- `0592a9a1` — `fix(m0-07-t3): address internal code-review findings (re_evaluate Class-A, plugin-workers admission, abort retention, queue dataDir)` *(geprüfter GO-Commit)*

### Umgesetzte Architektur- & Sicherheitsverträge
1. **Zwei-Klassen-Admission & Deadlock-freier Drain (`profile-lock.ts`, `queues.ts`, `backups-v2.ts`, `backup-guards.ts`):**
   - **Klasse A (`activeLongRunningOps`):** `assertProfileAdmitsOperation`, `beginLongRunningProfileOperation` & `withLongRunningProfileOperation` prüfen synchron `bootState === "ready"`, `!quarantined`, `!shuttingDown`, `maintenancePhase === "idle"` und `!isProfileExclusiveLocked` vor dem ersten `await` und halten den Token bis `finally`. `globalThis.__lhProfileAdmissionBridge_v1` koppelt Zone-2-Agent-Module (`aborts.ts`, `extraction.ts`, `plugin-workers.ts`) ohne 4-Zonen-Verstoß an.
   - **Klasse B (deadlockfreier ALS-Drain):** `restoreFromArchiveSourceV2Async` schaltet synchron auf `draining` (weist neue Klasse-A- & Klasse-B-Wurzeln sofort mit `409` ab), während `enqueueNamedSerialWork` in `queues.ts` über `AsyncLocalStorage` bereits zugelassene Klasse-B-Fortsetzungen (insbesondere `commitExamSimulationToMemory`: `learner → exam-sim`) innerhalb von `withAllProfileWorkQueues` deadlockfrei zu Ende laufen lässt; danach zweiter synchroner Klasse-A-Check → `exclusive` → `idle`.
   - **Vollständige Klasse-A- & `globalThis`-Abdeckung:** `exam-sim.ts` (`gradingInFlightIds` auf `globalThis`; `create`/`attach`/`submit`/`clarify` als Klasse A, `commitExamSimulationToMemory` als Klasse B), `learner-memory.ts` (`curatorInFlight`/`legacyRepairInFlight`/`lazyCuratorTimer` auf `globalThis`; `runMemoryCuratorNow` & `adjustEvidenceEntry("re_evaluate")` als Klasse A), `compaction.ts` (`hasAnyCompactionInFlight()`, `ensureCompacted`/`kickCompaction`), `turn-liveness.ts` (`beginTurn`), `aborts.ts` (Token bleibt bis `unregisterJobAbort` in `finally` gehalten), `extraction.ts`, `plugin-workers.ts` (`start()`), `goals.ts` (`activeCoachSends` auf `globalThis`; LLM-Pfade Klasse A, lokale Mutationen Klasse B), `plugin-host.ts` (`hasActivePluginCalls()` auf `globalThis`) und `backup-guards.ts` (`assertNoActiveLearningWork` prüft alle Klasse-A-Quellen ohne Blockierung von Klasse B).
2. **Vollständige Dateischreiber- & Plugin-Guards vor erster FS-Nebenwirkung (`atomic-write.ts`, `backups-v2.ts`, `backup-recovery-v2.ts`, `plugin-host.ts`, `plugin-transport.ts`, `themes.ts`, `prompt-overrides.ts`, `graph.ts`, `attachments.ts`, `library.ts`):**
   - `writeFileAtomicSync`, `writeBytesAtomicSync`, `renameRetryingSync` und `removeLeftoverTemps` prüfen `assertProfilePathWritable(file, exclusiveToken)` vor dem ersten FS-Aufruf; interne Restore-/Recovery-Writes reichen `exclusiveToken` durch.
   - `plugin-host.ts` (`writeState`, `setEnabled`, `refresh`, `call`) und `plugin-transport.ts` blockieren Mutationen unter Maintenance (`409`) und Quarantäne/Shutdown (`503`).
   - `themes.ts`, `prompt-overrides.ts`, `graph.ts`, `attachments.ts` sowie `library.ts` inkl. `reconcileLibraryCatalog(dir, true)` (vor Recovery/`mkdir`/Write; `persist = false` bleibt strikt read-only) sind vollständig vor jeder FS-Nebenwirkung abgesichert.

### Verifikation & Review-Ergebnisse (`0592a9a1`)
- **Ticket-Suite (`tests/m0-07-exclusivity-drain-and-file-guards.test.ts`):** **8/8 Tests, 5 Suites, 0 Fehler, 0 Skips (Exit 0)** (AC1 Klasse-A-Sofortkonflikt & Barrieren, AC2 deadlockfreier `Learner → ExamSim`-Drain, AC3 alle Dateischreiber unter `exclusive`/`quarantined`, AC4 `exclusiveToken`-Writes & Live-Merge-Restore).
- **Vollständige M0-Suite (`tests/m0-*.test.ts`, alle 29 Dateien, `NODE_OPTIONS="--max-old-space-size=4096"`, `--test-concurrency=2` auf `m0/m0-07-live-cutover`):** **329/329 Tests, 77 Suites, 0 Fehler, 0 Skips (Exit 0)** (inkl. `m0-06a-sqlite-backup-replace`, `m0-07-boot-recovery-and-quarantine`, `m0-07-b09-transactions-and-store-cutover`, `m0-07-exclusivity-drain-and-file-guards`, T12-Near-2-GiB-/256-MiB-/`ENOSPC`-Benchmarks & WAL-Recovery; ergänzend `tests/plugin-workers.test.ts` 26/26 grün).
- **`npx tsc --noEmit`**, **`npx eslint` auf allen 24 geänderten Dateien** & **`graphify update .`:** jeweils **Exit 0**.
- **Unabhängiger DeepSeek-Read-only-Ticket-Review:** **`GO`** auf exakt `0592a9a185fccb6d9378ca933c555f96ba34deda` (0 offene Befunde; unabhängig bestätigt mit 8/8 T3, 22/22 T1, 31/31 T2, 7/7 m0-06a, 11/11 m0-04, `tsc` & `eslint` Exit 0).
- **Worktree-Housekeeping:** Alle 4 sicher integrierten temporären M0-07-Worker-Worktrees & -Branches (`t3/2f2d7669`, `t3/4f5fc10e`, `t3/decouple-backup-modules-slice-a`, `t3/m0-07-boot-recovery-tests`) aufgeräumt; `repo-beta-paket-1` (`fix/beta-v080-paket-1`) und fremde Änderungen (`AGENTS.md`, `.scratch/`, `docs/agents/`) unberührt.

---

## 5. Zusammenfassung `M0-07-T4` (`24b48d6b..43a214aa`)

### Commits auf `m0/m0-07-live-cutover`
- `b4ffb87d` — `feat(m0-07-t4): cut backup routes over to V2, pin transfers, and atomically reload plugins`
- `3eb133c8` — `fix(m0-07-t4): address internal code-review findings (strict chunked self-containment, 400 invalid ID, quarantine gates, audit test cutover)`
- `43a214aa` — `fix(m0-07-t4): enforce admission gate on POST /api/backups and broaden 413 size-limit classifier` *(geprüfter GO-Commit)*

### Umgesetzte Architektur- & Sicherheitsverträge
1. **Vollständige V2-Ablösung & Entkopplung (`src/server/index.ts`, `src/server/backups-v2.ts`, alle 5 Routen unter `app/api/backups/**`):**
   - `export * from "./backups.ts"` aus `src/server/index.ts` entfernt; `backups-v2.ts`, `src/server/index.ts` und sämtliche Routen unter `app/api/backups/**` sind nachweislich frei von Importen aus `src/server/backups.ts` (§2.4).
   - Modul-lokales `v2RestoreInFlight` vollständig entfernt und durch das zentrale `globalThis`-Maintenance-Gate (`draining → exclusive → reloading → idle`) ersetzt.
   - Neue V2-Exporte: `inspectDataDirCountsV2` (konsistente `withAppReadTransaction` + Dateidomänen + `inspectLibraryStorageStats`), `listBackupSnapshotsV2` (V1 + V2), `openBackupArchiveStreamV2` (unter `backup`-Serialisierung, konkreter FD + `fstatSync` + Web-`ReadableStream` mit Backpressure und deterministischem Windows-Handle-Close auf `cancel()`/`end`/`error`) sowie `deleteBackupSnapshotV2` (unter `backup`-Serialisierung + `assertProfileWritable`).
   - `restoreBackupSnapshotV2Async` serialisiert Backup-ID-Lookup, Metadaten und Archivauswahl unter der `backup`-Queue gegen paralleles `DELETE`/Prune (Apply direkt in `runGuarded` unter `withAllProfileWorkQueues`, Dry-Run serialisiert + `_verifyArchiveSourceForDryRun` ohne Zielprofil-Writes).
   - Einheitliches HTTP-Status-Mapping über `getBackupHttpStatus` + `isValidBackupId` + `assertProfileAdmitsOperation`/`assertProfileReady`: `400` (ungültige ID/Payload/Prüfsumme/inkompatible v0.8-Desktop-Payload), `404` (`BackupNotFoundError`/fehlender Transfer), `409` (`BackupConflictError`/Maintenance/gepinnter Transfer), `413` (`FormBodyLimitError`/`BackupPayloadTooLargeError`/Größen- & Quota-Limits), `503` (`ProfileLockError`/`ProfileQuarantinedError`/`ProfileNotBootstrappedError`).
2. **Quarantäne an beiden Fehlerstellen (`Audit 4.1`):**
   - Sowohl ein Fehler der initialen Live-Recovery (`recoverInterruptedBackupRestoreV2` am Anfang von `runGuarded`) als auch ein Fehler im Rollback (`rollBackReplaceV2` im Merge- wie Replace-Pfad) ruft `quarantineProfile(targetDir, err)` **vor** Freigabe von `exclusive` auf → dauerhafte `503`-Sperre auf allen Folge-Routen (inkl. `dryRun: true`) und `/api/health`.
3. **Transfer-Pinning & frühe v0.8-Desktop-Ablehnung (`src/server/library.ts`, `src/server/backups-v2.ts`, `app/api/backups/import/**`):**
   - `globalThis`-Referenzzähler (`__lhPinnedTransfers_v1`, `withPinnedLibraryTransfer`, `isLibraryTransferPinned`): `PUT`/`DELETE` lehnen gepinnte Transfers mit `409` ab, der Expiry-Sweep überspringt gepinnte Transfers; `PUT /api/backups/import/library` prüft Admission erst **nach** `await file.arrayBuffer()` unmittelbar vor dem Disk-Write.
   - `importChunkedProfileV2Async` löst `libraryTransferId` erst innerhalb der gepinnten `_prepareTempArchive`-Phase auf und lehnt unvollständige Legacy-v0.8-Desktop-Payloads (ohne Anhangs-Binaries, ohne Fallback auf vorab hochgeladene Ziel-Anhänge) bereits im Dry-Run mit explizitem Upgrade-Hinweis ab.
4. **Atomarer Plugin-Reload & Post-Commit-Fehlervertrag (`src/server/plugins.ts`, `src/server/backups-v2.ts`, `src/core/contracts/backups.ts`):**
   - `reloadPluginsAfterDataChange()` ersetzt `global.__lhPlugins` atomar durch die serialisierte nächste Runtime (`disposePrevious` → `recoverPluginTaskRecords` → `host.initialize`), sodass parallele `getPluginHost()`-Aufrufer niemals einen doppelten Host erzeugen.
   - Nach dem veröffentlichten Swap-Commit (`.restore-committed`) und Verlassen der inneren Store-Queues bleibt Admission in Phase `"reloading"` geschlossen, während `emit("activity-index-changed", {})` + relevante Domain-Events + genau ein `reloadPluginsAfterDataChange()` laufen; ein Reload-Fehler liefert `200` mit dem committed Restore-Ergebnis + `pluginReloadError` + Warnung (kein falscher `400`-Rollback-Fehler).

### Verifikation & Review-Ergebnisse (`43a214aa`)
- **Ticket-Suite (`tests/m0-07-backup-routes-and-plugin-reload.test.ts`):** **20/20 Tests, 9 Suites, 0 Fehler, 0 Skips (Exit 0)**.
- **Vollständige M0-Suite (`tests/m0-*.test.ts`, alle 30 Dateien, `NODE_OPTIONS="--max-old-space-size=4096"`, `--test-concurrency=2` auf `43a214aa` / `e77a6473` nachgeholt):** **349/349 Tests, 86 Suites, 0 Fehler, 0 Skips (Exit 0)** (inkl. `m0-07-backup-routes-and-plugin-reload`, `m0-audit-desktop-transport-3-5-3-10`, `m0-audit-exclusion-filters-3-11`, T12-Near-2-GiB-/256-MiB-/`ENOSPC`-Benchmarks & WAL-Recovery).
- **`npx tsc --noEmit`**, **`npx eslint` auf allen geänderten Dateien** & **`graphify update .`:** jeweils **Exit 0**.
- **Unabhängiger DeepSeek-Read-only-Ticket-Review:** Erstreview (`3eb133c8`: `NO-GO`, 2 Befunde) → Fixes → Nachreview auf exakt `43a214aa9a864553e2f809b48ba25bee555047e5`: **`GO`** (0 offene Befunde; unabhängig bestätigt mit 20/20 T4, 23/23 Kern-Backup-/Exklusivitäts-Tests, `tsc` & `eslint` Exit 0).
- **Worktree-Housekeeping:** Temporärer M0-07-T4-Worker-Worktree (`t3/backup-routes-transfers-plugin-reload`) nach sicherem Unlink seiner `node_modules`-Junctions sauber aufgeräumt (Haupt-Worktree-Abhängigkeiten, `repo-beta-paket-1` und fremde Änderungen `AGENTS.md`, `.scratch/`, `docs/agents/` unberührt).

---

## 6. Zusammenfassung `M0-07-T5` (`e77a6473..bf679825`)

### Commits auf `m0/m0-07-live-cutover`
- `197b535c` — `feat(m0-07-t5): wire V2 migration, WAL-safe snapshots, and graceful shutdown`
- `bf679825` — `fix(m0-07-t5): address internal code-review findings (strict .profile.lock, before-quit re-entrancy, exited-child guards, session CF probe)` *(geprüfter GO-Commit)*

### Umgesetzte Architektur- & Sicherheitsverträge
1. **Gemeinsame Read-Only-Snapshot-Grenze & Konfliktschutz (`electron/local-migrate-v2.cjs`):**
   - `assertNoSourceProfileConflict()` lehnt jedes `.profile.lock` (aktiv oder stale), jedes nicht-leere oder symlinkte `learnharness.db-journal` sowie Symlinks auf DB/WAL bedingungslos ab (inkl. §6.4-Hinweis).
   - `withPrivateSqliteCopy()` kopiert `learnharness.db` (+ nicht-leeres `-wal`, ohne `-shm`) in ein privates Temp-Verzeichnis in `os.tmpdir()` mit Vorher-/Nachher-Voll-SHA-256-Stabilitätsprüfung und erneutem Konflikt-Check. Sowohl `readSqliteDbCounts()` (`inspectLocalDataDir`) als auch `snapshotSqliteDb()` (`VACUUM INTO ?` + `PRAGMA integrity_check`) öffnen ausschließlich diese private Kopie — Quell-`learnharness.db`, `-wal` und `-shm` bleiben bytegenau unverändert.
2. **Strikte Origin- & Redirect-Bindung auf allen 4 HTTP-Schritten (`electron/local-migrate-v2.cjs`):**
   - `fetchSameOrigin()` prüft Ziel-Origin gegen `new URL(serverOrigin).origin`, erzwingt `redirect: "manual"`, erkennt Cloudflare-Access-Redirects (auch bei Electron-`net.fetch`-`"Redirect was cancelled"` über die read-only Session-Probe `probeRedirectImpl`), bricht jeden unerwarteten/Cross-Origin-Redirect sofort ohne Body-/Cookie-Weiterleitung ab und weist auch gefolgte Cross-Origin-`res.url` ab. Gilt für `GET /api/auth/session`, `PUT /api/backups/import/library`, `POST /api/backups/import` und Cleanup-`DELETE`.
3. **Electron-V2-Verdrahtung, Single-Dialog & Re-Check (`electron/main.cjs`):**
   - `electron/main.cjs:47` nutzt `require("./local-migrate-v2.cjs")`.
   - `lh:remote:migrate-local` friert `targetOrigin = activeRemoteOrigin` vor dem Dialog ein, zeigt genau **einen** Bestätigungsdialog (ohne `dialog`-Passthrough), prüft unmittelbar nach dem Dialog `win`, `trustedAppWindows`, `trustedSender` und `activeRemoteOrigin === targetOrigin` erneut und übergibt `probeRedirectImpl` (`/api/auth/session`).
4. **Differenziertes Health-Readiness-Gate (`electron/main.cjs::waitUntilUp`):**
   - Fragt `GET /api/health` ab und akzeptiert Betriebsbereitschaft erst bei `200 && ok === true`; pollt bei temporärem `503 { ok: false, retryable: true }` (`BOOT_IN_PROGRESS`) weiter; bricht bei endgültigem `503 { ok: false, retryable: false }` (`PROFILE_LOCKED`, `PROFILE_QUARANTINED`, `BOOT_FAILED`) sofort fail-fast mit Code, exaktem `lockPath` und `docs/setup-and-operation.md` §6.4-Verweis ab; bricht ebenfalls sofort ab, wenn der überwachte Server-Child vorzeitig beendet wird.
5. **Einheitliches idempotentes `shutdownServerGracefully()` (`electron/main.cjs`):**
   - Sendet IPC `{ type: "lh:shutdown" }`, wartet max. 4 s auf `child.once("exit")` (kehrt bei bereits beendetem Child sofort zurück), fällt erst bei Timeout auf hartes `kill("SIGKILL")` zurück und ersetzt `killServer()` in allen drei Beendigungswegen (`before-quit` mit `event.preventDefault()` + Re-Entrancy-Guard + einmaligem Re-Quit, `lh:update-install`, Moduswechsel lokal → remote in `lh:setup:save`) sowie im Startup-Fehlerpfad.

### Verifikation & Review-Ergebnisse (`bf679825`)
- **Ticket-Suite (`tests/m0-07-electron-wiring-and-shutdown.test.ts`):** **18/18 Tests, 5 Suites, 0 Fehler, 0 Skips (Exit 0)** (inkl. WAL-only-Byte-Unveränderlichkeit, `.profile.lock`/Journal/Concurrent-Mutation, Cross-Origin-302/Electron-Redirect/CF-Access, Single-Dialog + Re-Check, differenziertes `waitUntilUp`, alle 3 Shutdown-Wege + Re-Entrancy + echter Node-Child-Prozess mit `lh:shutdown`-Drain).
- **Gezielte Regression (`m0-06b`, `m0-audit-desktop-transport-3-5-3-10`, `m0-audit-exclusion-filters-desktop-3-11`, `m0-audit-local-migrate-3-13`, `electron-remote`):** **61/61 Tests (gesamt 79/79), 0 Fehler (Exit 0)**.
- **Vollständige M0-Suite (`tests/m0-*.test.ts`, alle 31 Dateien, `NODE_OPTIONS="--max-old-space-size=4096"`, `--test-concurrency=2` auf `bf679825`):** **367/367 Tests, 92 Suites, 0 Fehler, 0 Skips (Exit 0)**.
- **`npx tsc --noEmit`**, **`npx eslint` auf allen geänderten Dateien** & **`graphify update .`:** jeweils **Exit 0**.
- **Unabhängiger DeepSeek-Read-only-Ticket-Review:** **`GO`** auf exakt `bf6798258489af57487fbe63ad074f5a3e9893b4` (0 blockierende Befunde; unabhängig bestätigt mit 18/18 T5, 61/61 Regression, 3/3 `ws2-security-hardening`, `tsc` & `eslint` Exit 0).
- **Worktree-Housekeeping:** Temporärer M0-07-T5-Worker-Worktree (`t3/electron-wiring-graceful-shutdown`) nach sicherer Prüfung/Entfernung etwaiger `node_modules`-Junctions sauber aufgeräumt (Haupt-Worktree-Abhängigkeiten, `repo-beta-paket-1` und fremde Änderungen `AGENTS.md`, `.scratch/`, `docs/agents/` unberührt).

---

## 7. Zusammenfassung `M0-07-T6` (`79704a0d..48382315`)

### Commits auf `m0/m0-07-live-cutover`
- `139cef7a` — `feat(m0-07-t6): fail-closed legacy CLI guards and SQLite backfill`
- `0b9ae46c` — `fix(m0-07-t6): address internal code-review findings (vanished sourceDir, clean error propagation, ABA check, backfill PATHS.data)`
- `fed3f33a` — `fix(m0-07-t6): verify read-time source snapshots post-export to close ABA TOCTOU window`
- `93e91fc8` — `fix(m0-07-t6): snapshot real Study Library disk paths and attachment meta files to close residual ABA`
- `82521056` — `fix(m0-07-t6): verify bundled Study Library catalog entries against read-time catalog snapshot (closes catalog ABA)`
- `48382315` — `fix(m0-07-t6): snapshot exact raw library/catalog.json bytes via onCatalogRawRead (eliminates catalog ABA and folder re-keying false positive)` *(geprüfter GO-Commit)*

### Umgesetzte Architektur- & Sicherheitsverträge
1. **Owner-Lease & Fail-Closed-Guards in `importProfile()` / `planProfileImport()` (`src/server/migration.ts`):**
   - `assertNoProfileLockReadOnly()` prüft strikt read-only (0 Dateien/Verzeichnisse) sowohl fremde/stale als auch In-Process-`.profile.lock`-Dateien (`ProfileLockError`).
   - `assertLegacyProfileDirCompatible()` lehnt v0.9-SQLite-Marker (`learnharness.db`, `-wal`, `-shm`, `-journal`, Windows-case-insensitiv & inkl. Symlinks) mit `SQLITE_PROFILE_UNSUPPORTED` und unaufgelöste Recovery-/Migrations-Marker (`.restore-rollback-*`, `.restore-committed`, `.migrating-*`) mit `PROFILE_RECOVERY_PENDING` ab und verweist auf V2-Backup/Restore.
   - `importProfile({ dryRun: false })` prüft read-only auf bestehendes `.profile.lock`, erwirbt den OS-Owner-Lease (`acquireProfileOwnerLock(resolvedTarget)`) **vor** Marker-Prüfung, Planung, Validierung und erstem Write, hält ihn im `finally` bis nach dem letzten Write und räumt ein neu angelegtes leeres Zielverzeichnis bei `!integrity.valid` nach `lease.release()` sauber wieder auf (erhält sämtliche `tests/migration.test.ts`-Verträge).
2. **Strikt schreibgeschützter Export & lückenlose Pre-/Post-Export-TOCTOU-/ABA-Absicherung (`src/server/migration.ts`, `src/server/library.ts`):**
   - `exportProfile()` legt **0** Dateien/Locks in `sourceDir` an (`:ro`-kompatibel), prüft vor dem ersten Lesen `assertNoProfileLockReadOnly` + `assertLegacyProfileDirCompatible` und erfasst das Vorher-Inventar aller exportierbaren Domänen.
   - Jeder tatsächliche Dateilesevorgang (inkl. `readExportSourceFile`, `attachments/<id>.meta.json` inkl. kanonischem Abgleich gegen `resolved.meta`, Attachment-Binaries, extern referenzierter Dateien, realer Study-Library-`entry.diskPath`-Dateien sowie exakter roher `library/catalog.json`-Bytes bzw. deren Abwesenheit über den rein additiven optionalen Callback `onCatalogRawRead` in `src/server/library.ts`) wird als Read-Time-Snapshot festgehalten.
   - Unmittelbar vor der Veröffentlichung von `manifest.json` prüft `exportProfile()` erneut `sourceDir`-Existenz/Nicht-Symlink, Lock-/Marker-Freiheit, Pre/Post-Inventar-Gleichheit, alle Read-Time-Snapshots & -Abwesenheiten (`verifyReadTimeSourceSnapshots`, schließt das ABA-Fenster ohne false positive bei kopierten §5.1-Library-Ordnern) sowie sämtliche geschriebenen Bundle-Payloads. Bei jeder Abweichung wird **kein** `manifest.json` veröffentlicht und das unvollständige Bundle bereinigt (`EXPORT_TOCTOU_CONFLICT`).
3. **Legacy-CLI (`scripts/migrate-profile.mjs`) & ehrliche Einschränkungs-Doku:**
   - Läuft unverändert nativ unter Node ohne `tsx`, gibt klare Ablehnungsmeldungen mit Exit-Code `1` und bei `--json` strukturiertes `{ ok: false, error, code, lockPath? }` aus.
   - Dokumentiert ehrlich in CLI-Header/Usage, `migration.ts`-JSDoc und `STATUS.md` §2.4, dass die Offline-v0.8-CLI keine domänenübergreifende Gesamttransaktion besitzt und strikt auf reine Offline-v0.8-JSON-Profile beschränkt ist.
4. **SQLite-kompatibles `scripts/backfill-graph.ts`:**
   - Nutzt `stores.chatStore` aus `src/server/stores.ts` nach explizitem `bootstrapProfileStorage(PATHS.data)` (kein Import mehr aus dem Legacy-JSON-Adapter `src/store/chats.ts`), bricht bei `!boot.ok` fail-closed ab und gibt im `finally` stets `closeAllAppDbs()` + `releaseAllProfileLocks()` frei.

### Verifikation & Review-Ergebnisse (`48382315`)
- **Ticket- & Regressionssuite (`tests/m0-07-legacy-cli-guards.test.ts` + `tests/migration.test.ts` + `tests/study-library.test.ts`):** **38/38 Tests, 8 Suites, 0 Fehler, 0 Skips (Exit 0)** (inkl. SQLite-/Lock-/Recovery-Ablehnung, aktiv gehaltenem `.profile.lock` gegen Parallelprozess, TOCTOU-Races `(a)`–`(d)`, ABA-Races `(e)` Chat / `(f)` Attachment-Meta / `(g)` `library/catalog.json` mit 3 Probes, kopiertem §5.1-Study-Library-Ordner-Profil, nativem CLI-`--json`-Fehlervertrag & SQLite-`backfill-graph.ts`-Subprozess).
- **Vollständige M0-Suite (`tests/m0-*.test.ts`, alle 32 Dateien, `NODE_OPTIONS="--max-old-space-size=4096"`, `--test-concurrency=2` auf `48382315`):** **388/388 Tests, 97 Suites, 0 Fehler, 0 Skips (Exit 0)**.
- **`npx tsc --noEmit`**, **`npx eslint` auf allen geänderten Dateien** & **`graphify update .`:** jeweils **Exit 0** (Graph aktuell: 13.100 Nodes, 41.080 Edges, 338 Communities).
- **Unabhängiger DeepSeek-Read-only-Ticket-Review:** **`GO`** auf exakt `48382315070a3c4c8c2b8f04515944bafa76d25e` (0 blockierende Befunde; zusätzlich unabhängige Read-only-Probe für `library/catalog.json` absent-at-read → present-at-post bestätigt).
- **Worktree-Housekeeping:** Temporärer M0-07-T6-Worker-Worktree (`t3/f6f9d9c0`) nach sicherem Unlink seiner `node_modules`-Junction abgemeldet und Branch gelöscht (Haupt-Worktree-Abhängigkeiten, `repo-beta-paket-1` und fremde Änderungen `AGENTS.md`, `.scratch/`, `docs/agents/` unberührt).

---

## 8. Zusammenfassung `M0-07-T7` & Externer M0-07-Abschlussreview (`86e1152c..c6a0bdba`)

### Commits auf `m0/m0-07-live-cutover`
- **Ticket `M0-07-T7` (Bestands-Test-Cutover & E2E-/Build-/Crash-Matrix-Suite):**
  - `89d70ede`, `eea2d91e`, `a00d4d28`, `855ad37c`, `3b4fb8cb`, `2566c7dd` — SQLite-Store-/Temp-Bootstrap-Cutover für alle 61 betroffenen Bestands-Testdateien ohne Abschwächung von Assertions + `timer?.unref?.()`-Absicherung in `electron/main.cjs:527,670`.
  - `2e8c8bf4` — Neue Suite `tests/m0-07-e2e-build-and-crash-matrix.test.ts` (alle 4 Blöcke: realer `next build` mit 0 Profil-/DB-Artefakten, Standalone-Multi-Bundle-HTTP-E2E auf frischem + v0.8.2-Legacy-Profil, reale OS-`SIGKILL`-Crash-Matrix über `pre_db_swap` + WAL / `db_swapped` / V1-Journal / `.restore-committed` inkl. zweistufiger Recovery, paralleler Standalone-Server `503 PROFILE_LOCKED`, reales Windows-`FileShare::None`-Handle-Quarantäne-`503`, SQLite-Write-Latenz < 25 ms, 64,10-MiB-Streaming-RSS-Budgets).
  - `7b5ddfc9` — Abschluss-Härtung nach internem `/code-review` *(DeepSeek-Ticket-Review **`GO`**)*.
- **Abschlussreview-Blocker-Fixes (GPT 6.2 Sol High, 7 Blocker → alle geschlossen):**
  - `88a86fed`, `f3fe3aa8`, `39017679`, `96823d89`, `90beff9a` — Blocker 1 (Side-Chat Class-A-Exklusivität), Blocker 2 (Write-Gates in `draining`/`reloading` + `backup`-Queue-Haltung über `reloading`), Blocker 3 (Plugin-Lifecycle/Fail-Closed), Blocker 4 (Multipart-Stream-`ENOSPC` & Pinned-Transfer-Quota), Blocker 5 (Graceful-Shutdown-Queue-Drain), Blocker 6 (Desktop-Migration bei offenen Restore-Markern), Blocker 7 (Legacy-Export physische Grenze & TOCTOU).
  - `f7f7523f` — Schließung Rest-Blocker 3 (Cold-`GET /api/plugins` Class-A vor Task-Recovery), 5 (sofortiges `503` auf externer `backup`-Queue nach `beginProcessShutdown()`), 6 (Legacy-`dryRun` Post-Session-Check & `createLocalSafetyCopy`-Endcheck), 7a (Subdir-Junction `bundle/prompts`), 7b (späte Payload-Mutation).
  - `8bfa8222`, `32c79102`, `f32dfaef`, `29e12962`, `f9edf06e` — Grundlegende Vereinheitlichung von `exportProfile()` in `src/server/migration.ts`: kanonischer NTFS-Export-Lock (`acquireBundleExportLock` via `realpathSync.native` gegen 8.3-Kurzname/Langname & Aliase), zielgebundenes Staging ohne `os.tmpdir()` (immun gegen `TEMP`/`TMP` = Quelle), Windows-Retry-Rename + `.prev-backup`-Sicherung & Wiederherstellung bei bestehenden Bundles (inkl. `--out .`), Post-Publish-Integritätsprüfung (Quelle + Payloads + Manifest-Hash), nicht-werfendes `invalidateManifestSync` + finale Post-`rmSync`-Prüfung sowie fail-closed Backup-Erhalt & Diagnose bei Wiederherstellungsfehlern *(kumulatives externes GPT-6.2-Sol-High-`GO` @ `f9edf06e`)*.
  - `c6a0bdba` — Reine Test-Anpassung in `tests/plugin-contributions.test.ts` (Temp-Bootstrap vor Blocker-3-Guard) und `tests/m0-audit-desktop-transport-3-5-3-10.test.ts` (direktes `DatabaseSync` ohne `.profile.lock` in den 6 WAL-Test-Hooks für Blocker 1b–1g); **0 Produktionscode-Änderungen** *(externes GPT-6.2-Sol-High-`GO` bestätigt @ `c6a0bdba`)*.

### Verifikation & Messwerte
- **E2E-Performance- & Budget-Nachweis (`tests/m0-07-e2e-build-and-crash-matrix.test.ts`):**
  - SQLite-Write-Latenzen (`chat`, `evidence`, `goal`, `exam-sim`): alle Mediane ~6,85–7,19 ms, Max ≤ 11,04 ms (< 25 ms Gate).
  - Streaming-Budgets (64,10 MiB): Download-RSS-Delta 33,71 MiB, Restore-RSS-Delta 4,18 MiB.
- **Vollständiges `npm test` (`NODE_OPTIONS="--max-old-space-size=4096"`):**
  - Auf `7b5ddfc9`: **6.166 Tests, 872 Suites, 6.157 Pass, 0 Fail, 0 Cancelled, 9 vorbestehende Windows-POSIX-Skips** (alle 33 `tests/m0-*.test.ts`: **399/399 Pass, 0 Fail, 0 Skips**).
  - Auf `f9edf06e`: **6.193 Tests, 875 Suites, 6.177 Pass, 9 vorbestehende Windows-POSIX-Skips, 7 reine Test-Anpassungen** in 2 Dateien (`plugin-contributions.test.ts` & `m0-audit-desktop-transport-3-5-3-10.test.ts`).
  - Auf `c6a0bdba` (0 Produktionsdateien geändert seit `f9edf06e`): beide angepassten Testdateien **36/36 Pass, 0 Fail, 0 Skips** (unabhängig bestätigt im externen Review-`GO`); zudem `m0-07-legacy-cli-guards` + `migration` **49/49 Pass, 0 Fail, 0 Skips** (auf `f9edf06e`, unverändert in `c6a0bdba`).
- **Statische & Graph-Gates auf `c6a0bdba`:**
  - `node --check electron/local-migrate-v2.cjs`: Exit 0.
  - `npx tsc --noEmit`: Exit 0.
  - `npm run lint`: Exit 0 (0 Fehler, 1 vorbestehende Warnung in `tests/source-name-ui.test.tsx`).
  - `git diff --check`: Exit 0.
  - `graphify update .`: Exit 0 (13.325 Nodes, 41.309 Edges, 379 Communities; keine Topologieänderung in `c6a0bdba`).
- **Externe Reviews (vollständige Kette in [`m0-audit/REVIEWS.md`](./m0-audit/REVIEWS.md)):**
  - DeepSeek-Ticket-Review `M0-07-T7` (`7b5ddfc9`): **`GO`**.
  - GPT-6.2-Sol-High-Abschlussreview + Re-Reviews 1–6 + finale Bestätigung (`c6a0bdba433b0bcfb242a182cdd65538506d17d2`): **`GO`**.

---

## 9. Integration & Voll-Verifikation auf `main` (2026-12-08)

- **Vorfahren- & Diff-Prüfung:** `c6a0bdba433b0bcfb242a182cdd65538506d17d2` ist direkter Vorfahr von `a42a52f208ac209de4cbfc03467e5222e2264133`; `git diff --name-only c6a0bdba..a42a52f2` betrifft ausschließlich die 4 Dateien unter `docs/v0.9.0/`.
- **Fast-Forward nach `main`:** `git merge --ff-only m0/m0-07-live-cutover` (`f5bce134` → `a42a52f2`).
- **Vollständige Quality-Gates auf `main` @ `a42a52f2` (Windows, Node 24.22.1):**
  - **`npm test`** (`NODE_OPTIONS="--max-old-space-size=4096"`): **6.193 Tests, 875 Suites, 6.184 Pass, 0 Fail, 0 Cancelled, 9 Skips (Exit 0)**.
  - **Gesamte M0-Suite** (alle 33 `tests/m0-*.test.ts`, `--test-concurrency=2`, `NODE_OPTIONS="--max-old-space-size=4096"`): **426/426 Pass, 104 Suites, 0 Fail, 0 Skips (Exit 0)**.
  - **Build / E2E / Performance / Budgets (frisch auf `main` gemessen):**
    - `next build`: OK in **145,9 s**, Profil-Artefakte = **0**.
    - SQLite-Write-Latenzen (`n = 25`): `chat` Median 8,19 ms (Max 10,27 ms), `evidence` Median 7,03 ms (Max 8,09 ms), `goal` Median 7,04 ms (Max 8,86 ms), `exam-sim` Median 7,04 ms (Max 10,08 ms) — alle < 25 ms Gate.
    - 64,10-MiB-Streaming-RSS-Deltas: Download **29,65 MiB**, Restore **13,57 MiB**.
    - T12 Near-2-GiB-Benchmarks: `export` Peak-RSS 269,2 MiB (Peak-Disk 2003,7 MiB), `replace` 287,5 MiB (3908,1 MiB), `merge` 285,0 MiB (3704,5 MiB), 245,4-MiB-/1,5M-Zeilen-`coverage.jsonl` 440,1 MiB RSS.
  - **Statische & Graph-Gates:** `node --check electron/local-migrate-v2.cjs`, `npx tsc --noEmit`, `npm run lint` (0 Fehler, 1 vorbestehende Warnung in `tests/source-name-ui.test.tsx`), `graphify update .` (13.334 Nodes, 41.333 Edges, 346 Communities): jeweils **Exit 0**.
- **Plattformbedingte Windows-Skips (9 Tests in `npm test`, 0 in `tests/m0-*.test.ts`):**
  - `mode applies to the new file` (POSIX-Dateimodus in `atomic-write`), `a late MCP compatibility error cannot restore a cancelled worker continuation` (Windows-IPC-Abbruch-Timing), 5 POSIX-CLI-Version-Probe-/`PATH`-Tests, 2 POSIX-Prozessgruppen-Signal-Tests (`EPERM` group probe / detached group leader).
- **Ausstehende Nachweise für `M0-08`:**
  1. **Linux-Plattformnachweis** (inkl. der 9 unter Windows übersprungenen POSIX-Tests und Linux/`systemd`-Betriebstests).
  2. **Standalone-`SIGTERM`-Nachweis** (geordneter Shutdown-Drain, DB-Schließung und `.profile.lock`-Freigabe bei echtem `SIGTERM` gegen den Linux-Standalone-Server).
- **Abschlussstatus:** **`M0-07` vollständig ERLEDIGT & verifiziert auf `main`.** Gestoppt nach Integration und Verifikation — **kein `git push`, kein Start von `M0-08`.** Echte Benutzerprofile und fremde Änderungen (`AGENTS.md`, `.scratch/`, `docs/agents/`, `repo-beta-paket-1`) blieben vollständig unberührt.
