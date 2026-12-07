# M0-07 Checkpoint (`m0/m0-07-live-cutover`)

> **Stand:** 2026-12-07  
> **Integrationsbranch:** `m0/m0-07-live-cutover` (abgezweigt von `main` @ `f5bce134`)  
> **Letzter geprüfter Code-Commit:** `3dc6687efaf6fa9b12c26f3538cc0028ae5cf329` (`M0-07-T2` — DeepSeek-Read-only-Review `GO`)  
> **Laufende Worker:** keine  
> **Merge nach `main` / Push:** nein (erst nach Abschluss aller Tickets `M0-07-T1`–`M0-07-T7` + GPT-6.2-Sol-High-Abschlussreview + Nutzerfreigabe)

---

## 1. Ticket-Status auf `m0/m0-07-live-cutover`

| Ticket | Status | Geprüfter Code-Commit | Review-Nachweis |
|---|---|---|---|
| [`M0-07-T1`](./m0-07/issues/M0-07-T1-decoupling-lifecycle-and-boot.md) | **ERLEDIGT auf `m0/m0-07-live-cutover`** | `a67ec7137279b67b57d3af7f1ccd00fc536057c5` | Interner `/code-review` (Standards + Spec) → 1. DeepSeek-Read-only-Review (`b0be8d16`: `NO-GO`, 4 Befunde) → Fixes → DeepSeek-Read-only-Nachreview (`a67ec713`: **`GO`**, 0 offene Befunde) |
| [`M0-07-T2`](./m0-07/issues/M0-07-T2-stores-queues-and-b09-transactions.md) | **ERLEDIGT auf `m0/m0-07-live-cutover`** | `3dc6687efaf6fa9b12c26f3538cc0028ae5cf329` | Interner `/code-review` (Standards + Spec, 5 Befunde auf `53c3939a` direkt behoben → `3dc6687e`) → Unabhängiger DeepSeek-Read-only-Review (`3dc6687e`: **`GO`**, 0 offene Befunde) |
| [`M0-07-T3`](./m0-07/issues/M0-07-T3-exclusivity-drain-and-file-guards.md) | **OFFEN (entsperrt)** | — | — |
| [`M0-07-T4`](./m0-07/issues/M0-07-T4-backup-routes-transfers-and-plugin-reload.md) | **OFFEN** *(benötigt `T3`)* | — | — |
| [`M0-07-T5`](./m0-07/issues/M0-07-T5-electron-wiring-and-graceful-shutdown.md) | **OFFEN (entsperrt, datei-disjunkt zu `T3`–`T4`/`T6`)** | — | — |
| [`M0-07-T6`](./m0-07/issues/M0-07-T6-legacy-cli-guards-and-backfill.md) | **OFFEN (entsperrt, datei-disjunkt zu `T3`–`T5`)** | — | — |
| [`M0-07-T7`](./m0-07/issues/M0-07-T7-e2e-crash-matrix-and-test-cutover.md) | **OFFEN** *(benötigt `T4`, `T5`, `T6`)* | — | — |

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

## 4. Konkreter nächster Schritt (nach `/clear`)

- Frische Session starten und **`M0-07-T3`** ([`m0-07/issues/M0-07-T3-exclusivity-drain-and-file-guards.md`](./m0-07/issues/M0-07-T3-exclusivity-drain-and-file-guards.md)) auf `m0/m0-07-live-cutover` umsetzen (Exklusivitäts-Gate, vollständiger Async-Drain & Dateischreiber-Guards).
- Optional parallel/unabhängig in separaten Sessions (0 Datei-Überlappung): **`M0-07-T5`** (Electron-V2-Verdrahtung, WAL-Snapshot & geordneter Windows-Shutdown) und/oder **`M0-07-T6`** (Legacy-CLI-Fail-Closed-Guards & `backfill-graph.ts`).
