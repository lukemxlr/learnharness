# M0-07 Checkpoint (`m0/m0-07-live-cutover`)

> **Stand:** 2026-12-06 (Zwischen-Checkpoint: `M0-07-T2` in Arbeit, Offline-Pause)  
> **Integrationsbranch:** `m0/m0-07-live-cutover` (abgezweigt von `main` @ `f5bce134`)  
> **Geprüfter Code-Commit (`M0-07-T1`):** `a67ec7137279b67b57d3af7f1ccd00fc536057c5` (`M0-07-T1` — DeepSeek-Read-only-Review `GO`)  
> **Gesicherter WIP-Commit (`M0-07-T2`):** `8d45a718b07036aab0c5a532f7b01fe0bb292847` auf Branch `t3/15eae058` (Worktree `C:/Users/User/.t3/worktrees/LearnHarness/t3-15eae058-06cccce53a3cdaaa/repo`) — **noch nicht auf `m0/m0-07-live-cutover` gemergt, noch ungetestet/ungeprüft**  
> **Laufende Worker:** keine (DeepSeek-Worker für `M0-07-T2` vor Offline-Pause sauber per `task_cancel` beendet)  
> **Merge nach `main` / Push:** nein (erst nach Abschluss aller Tickets `M0-07-T1`–`M0-07-T7` + GPT-6.2-Sol-High-Abschlussreview + Nutzerfreigabe)

---

## 1. Ticket-Status auf `m0/m0-07-live-cutover`

| Ticket | Status | Geprüfter Code-Commit | Review-Nachweis |
|---|---|---|---|
| [`M0-07-T1`](./m0-07/issues/M0-07-T1-decoupling-lifecycle-and-boot.md) | **ERLEDIGT auf `m0/m0-07-live-cutover`** | `a67ec7137279b67b57d3af7f1ccd00fc536057c5` | Interner `/code-review` (Standards + Spec) → 1. DeepSeek-Read-only-Review (`b0be8d16`: `NO-GO`, 4 Befunde) → Fixes → DeepSeek-Read-only-Nachreview (`a67ec713`: **`GO`**, 0 offene Befunde) |
| [`M0-07-T2`](./m0-07/issues/M0-07-T2-stores-queues-and-b09-transactions.md) | **IN ARBEIT (WIP gesichert @ `8d45a718` auf `t3/15eae058`)** | — *(ausstehend)* | Zwischen-Checkpoint vor Ticket-Gate, `/code-review` und DeepSeek-Read-only-Review |
| [`M0-07-T3`](./m0-07/issues/M0-07-T3-exclusivity-drain-and-file-guards.md) | **OFFEN** *(benötigt `T2`)* | — | — |
| [`M0-07-T4`](./m0-07/issues/M0-07-T4-backup-routes-transfers-and-plugin-reload.md) | **OFFEN** *(benötigt `T3`)* | — | — |
| [`M0-07-T5`](./m0-07/issues/M0-07-T5-electron-wiring-and-graceful-shutdown.md) | **OFFEN (entsperrt, datei-disjunkt zu `T2`–`T4`/`T6`)** | — | — |
| [`M0-07-T6`](./m0-07/issues/M0-07-T6-legacy-cli-guards-and-backfill.md) | **OFFEN** *(benötigt `T2`)* | — | — |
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

## 3. Zwischenstand `M0-07-T2` & konkreter nächster Schritt (Wiederaufnahme)

### Gesicherter WIP-Stand (`t3/15eae058` @ `8d45a718`)
- Alle 11 im Ticket `M0-07-T2` erlaubten Dateien wurden im isolierten DeepSeek-Worktree (`C:/Users/User/.t3/worktrees/LearnHarness/t3-15eae058-06cccce53a3cdaaa/repo`) bearbeitet und als WIP-Commit `8d45a718b07036aab0c5a532f7b01fe0bb292847` auf Branch `t3/15eae058` gesichert:
  - `src/server/stores.ts`, `src/server/observability.ts`, `src/server/goals.ts`, `src/server/learner-memory.ts`, `src/server/exam-sim.ts`, `src/server/chats.ts`, `src/server/activity-index.ts`, `src/server/library.ts`, `app/api/learner/memory/route.ts`, `instrumentation.ts`
  - `tests/m0-07-b09-transactions-and-store-cutover.test.ts` (1.362 Zeilen)
- **Wichtig:** Der DeepSeek-Worker wurde vor Abschluss seines Test-Gates sauber per `task_cancel` pausiert. Der Commit `8d45a718` ist daher **noch nicht** auf `m0/m0-07-live-cutover` integriert und noch nicht verifiziert.
- **Architektur-Vorgaben (bereits im Implementer-Brief fixiert):**
  - `stores.ts`: 6 SQLite-Stores verdrahtet, Top-Level-Seiteneffekte in explizites `initializeRuntimeServices()` ausgelagert, Aufruf in `instrumentation.ts` nach `bootState === "ready"` vor `initializeModelCatalog()`/`initializePlugins()`/`markProfileServiceReady()` (bei Fehler `quarantineProfile(..., "BOOT_FAILED")`).
  - `deleteGoal(id)`: Cross-Goal-Node-ID-Schutz (`node_1` usw. nicht global eindeutig → überlebende Goals und gemeinsame Node-IDs werden nicht beschädigt) über alle 5 Tabellen (`competencies`, `exam_simulations`, `chats`, `observations`, `evidence`).
  - `archiveCompetency(id)`, `finishChatRecordDeletion(chatId)` (In-Memory-Cleanup erst nach Commit), `updateSessionLearningContext(...)` (ohne doppelte `activity-index-changed`-Emission), `emitAppDbEvent(...)` für Event-Parität, `legacyRepairV080At`-Erhalt + `lastError`-Bereinigung in `runMemoryCuratorNow`.

### Konkrete nächste Schritte bei Fortsetzung
1. **Diff inspizieren & testen:** `git diff f8546418..8d45a718` im Repo prüfen; `8d45a718` auf `m0/m0-07-live-cutover` cherry-picken / mergen (oder erst im Worktree testen und ggf. kleine Korrekturen vornehmen) und das vollständige Ticket-Gate ausführen:
   - `node --import tsx --test tests/m0-07-b09-transactions-and-store-cutover.test.ts`
   - Alle `tests/m0-*.test.ts` (`$env:NODE_OPTIONS="--max-old-space-size=4096"`; `--test-concurrency=2`)
   - `npx tsc --noEmit`, `npx eslint` auf allen 11 Dateien, `graphify update .`
2. **Interner `/code-review` (Standards + Spec)** durch Orchestrator auf `f8546418..<T2-Commit>`, etwaige Befunde per `/tdd` beheben.
3. **Unabhängiger DeepSeek-Read-only-Ticket-Review** (`opencode` / `openrouter/deepseek/deepseek-v4.1-flash-1017`, `variant: "max"`) in frischer Read-only-Session (+ ggf. Nachreview bis `GO`).
4. **Ticket-Abschluss `M0-07-T2`:** Ticket-Datei, `STATUS.md` und diesen Checkpoint auf `ERLEDIGT` aktualisieren, erledigten Worktree `t3/15eae058` aufräumen, dann stoppen (kein Merge nach `main`, kein Push).
