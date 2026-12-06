# M0-07 — Geprüfter Umsetzungs- und Testplan (Live-Umstellung & Exklusivitäts-Durchsetzung)

> **Stand:** 2026-12-06 · **Basis:** `main` @ `ff9f5f6f` (Code-Stand identisch zu `e19783f7`; alle 16 Vor-M0-07-Audit-Befunde `3.1`–`3.13`, `4.2`–`4.4` auf `main` abgeschlossen).  
> **Unabhängiger Architekturreview:** Durchgeführt von **GPT 6.2 Sol High** (statisch, read-only gegen `main` @ `ff9f5f6f`). Alle 8 kritischen/hohen Befunde, alle mittleren Abnahmelücken sowie die Verschärfungen zu `STATUS.md` §2.4 sind vollständig eingearbeitet.  
> **Umsetzungsmodus:** Ticketweise in frischen Agent-Sessions (`M0-07-T1`–`M0-07-T7`) auf dem gemeinsamen Integrationsbranch `m0/m0-07-live-cutover` (je Ticket: Implementierung + interner Orchestrator-`/code-review` + unabhängiger DeepSeek-Read-only-Ticket-Review); danach **genau 1 umfassender unabhängiger Abschlussreview (GPT 6.2 Sol High)** für das vollständige M0-07 vor Integration nach `main`.  
> **Tickets:** [`issues/`](./issues/) · **Gesamtstatus:** [`../STATUS.md`](../STATUS.md) · **Workflow:** [`../WORKFLOW.md`](../WORKFLOW.md)

---

## 1. Ziel, Scope-Grenze & Zuordnung aller Audit-Pflichtbedingungen

**Ziel von M0-07:** Geschlossene, crash-sichere Live-Umschaltung der 6 vernetzten Kern-Stores, der serialisierten Queues, aller Backup-/Restore-Routen, der Electron-Local-Migrate-/Shutdown-Verdrahtung und der Legacy-CLI-Schutzgrenzen auf SQLite (`learnharness.db`) unter durchgängiger Exklusivitäts-, Boot- und Transaktionskontrolle — **ohne** funktionale Features aus M1–M5.

| Quelle / ID | Verbindliche Anforderung | Ticket(s) |
|---|---|---|
| **Audit `4.1`** | Recovery-Kollisionen & blockierende Windows-Handles verhindern; bei Recovery- oder Rollback-Fehler bleibt Profil gesperrt | `M0-07-T1`, `M0-07-T3`, `M0-07-T4`, `M0-07-T7` |
| **Audit `5.1`** | Profilzugriff sperren, laufende Arbeit vollständig abfließen lassen, neue Arbeit abweisen, Dateischreiber schützen, Queue-Ordnung `Learner → ExamSim` | `M0-07-T1`, `M0-07-T2`, `M0-07-T3`, `M0-07-T7` |
| **Audit `5.2`** | Boot-Reihenfolge unter exklusivem Lease: Recovery (V1+V2) → Migration / DB-Tabellen-Validierung → Freigabe; bei Fehler gesperrt (`503`) | `M0-07-T1`, `M0-07-T5`, `M0-07-T7` |
| **Audit `5.3`** | Geschlossene Umschaltung aller 6 Stores, `observability.ts`, aller Queues, aller 5 Backup-Routen (inkl. SQLite-Counts & Streaming-Download) & Folgeaktionen | `M0-07-T2`, `M0-07-T4`, `M0-07-T7` |
| **Audit `5.4` (Codeanteil)** | Genau 1 Bestätigungsdialog am vertrauenswürdigen IPC-Einstieg, Origin-/Redirect-Bindung, WAL-schonender Snapshot, sauberer Windows-Shutdown | `M0-07-T5`, `M0-07-T7` |
| **Task 0.3 / B-09** | Atomare Cross-Store-Kaskaden (inkl. `observations`, `evidence.chat_id`, `chats.goal_id`), `emitAppDbEvent()`, `legacyRepairV080At`-Fix | `M0-07-T2`, `M0-07-T7` |
| **`STATUS.md` §2.4** | Legacy-V1-Merge-Transaktionalitätslücke: Live-Ablösung über V2 + TOCTOU-freie CLI-Absicherung + `backfill-graph.ts` | `M0-07-T1`, `M0-07-T4`, `M0-07-T6`, `M0-07-T7` |

**Bewusst außerhalb von M0-07 (kein Scope Creep):**
- Keine Features aus M1–M5 (kein `search-index.db`/FTS5, kein Flashcards-Kernmodul, keine Graph-Entkopplung, keine UI-Umbauten).
- **M0-08** bleibt das Plattform- und Voll-Abnahme-Gate (`STATUS.md` §2.3): paketiertes Windows-Electron (NSIS/ExtraResources) mit V1- und WAL-only-Quelle, Bestätigung/Abbruch, Session-Ablauf, Transferfehler, lokaler Sicherheitskopie, Linux/`systemd`-Plattformtests, Upgrade-/Rollback-Vertrag für `scripts/update-server.sh` (kein stilles Zurückfallen auf eine alte JSON-Version nach veröffentlichter `learnharness.db`) sowie das vollständige M0-Release-Gate (`npm run build`, `smoke-server.mjs --electron`, `verify-release.ts`).

---

## 2. Ticket-Übersicht & Abhängigkeitsgraph (`M0-07-T1`–`M0-07-T7`)

```text
main (ff9f5f6f)
  └── m0/m0-07-live-cutover (gemeinsamer Integrationsbranch)
        │
        ▼
    M0-07-T1  Entkopplung, Profil-Lifecycle, Boot-Sequenz & Health-Gate
      ├──► M0-07-T5  Electron-V2-Verdrahtung, WAL-Snapshot & Windows-Shutdown ───┐
      └──► M0-07-T2  Live-Store-Cutover, globalThis-Queues & B-09-Transaktionen  │
             ├──► M0-07-T6  Legacy-CLI-Fail-Closed-Guards & backfill-graph.ts ───┤
             └──► M0-07-T3  Exklusivitäts-Gate, Async-Drain & Dateischreiber     │
                    └──► M0-07-T4  Backup-Routen, Transfer & Plugin-Reload ──────┤
                                                                                 ▼
                                   M0-07-T7  Bestands-Test-Cutover, E2E-Crash/Build & M0-07-Gate
                                                                                 │
                                                                                 ▼
                                 1 unabhängiger externer Abschlussreview (GPT 6.2 Sol High)
```

| Ticket | Titel | Konfliktachse / Ownership | Benötigt | Parallelisierbar zu |
|---|---|---|---|---|
| [`M0-07-T1`](./issues/M0-07-T1-decoupling-lifecycle-and-boot.md) | Entkopplung, Profil-Lifecycle, Boot-Sequenz & Health-Gate | Kern-Fundament (`profile-lock.ts`, `queues.ts`, `db.ts`, `schema.ts`, `migrate-legacy.ts`, `backup-guards.ts`, `backup-recovery-v2.ts`, `profile-bootstrap.ts`, `instrumentation.ts`, `app/api/health/route.ts`) | `main` | Fundament (seriell zuerst) |
| [`M0-07-T2`](./issues/M0-07-T2-stores-queues-and-b09-transactions.md) | Live-Store-Cutover, `globalThis`-Queues & B-09-Transaktionen | Server-Stores & Domänen-Kaskaden (`stores.ts`, `observability.ts`, `goals.ts`, `learner-memory.ts`, `exam-sim.ts`, `chats.ts`, `activity-index.ts`, `library.ts` Queue, `app/api/learner/memory/route.ts`) | `M0-07-T1` | `M0-07-T5` |
| [`M0-07-T3`](./issues/M0-07-T3-exclusivity-drain-and-file-guards.md) | Exklusivitäts-Gate, vollständiger Async-Drain & Dateischreiber-Guards | Operation-Tracking & FS-Guards (`atomic-write.ts`, `backup-guards.ts`, `exam-sim.ts`, `learner-memory.ts`, `compaction.ts`, `aborts.ts`, `turn-liveness.ts`, `plugin-host.ts`, `graph.ts`, `themes.ts`, `prompt-overrides.ts`, `attachments.ts`, `library.ts` FS-Guards) | `M0-07-T2` | `M0-07-T5`, `M0-07-T6` |
| [`M0-07-T4`](./issues/M0-07-T4-backup-routes-transfers-and-plugin-reload.md) | Backup-API-Routen, Transfer-Lebensdauer & atomarer Plugin-Reload | Achse A (`backups-v2.ts`, `plugins.ts`, `library.ts` Transfer-Pinning, `src/server/index.ts`, `app/api/backups/**`) | `M0-07-T3` | `M0-07-T5`, `M0-07-T6` |
| [`M0-07-T5`](./issues/M0-07-T5-electron-wiring-and-graceful-shutdown.md) | Electron-V2-Verdrahtung, WAL-sicherer Snapshot & geordneter Windows-Shutdown | Achse B (`electron/main.cjs`, `electron/local-migrate-v2.cjs`) — **0 Datei-Überlappung** zu Server-Tickets | `M0-07-T1` | `M0-07-T2`, `M0-07-T3`, `M0-07-T4`, `M0-07-T6` |
| [`M0-07-T6`](./issues/M0-07-T6-legacy-cli-guards-and-backfill.md) | Legacy-CLI-Fail-Closed-Guards (`migration.ts`) & `backfill-graph.ts` | Legacy-CLI-Achse (`src/server/migration.ts`, `scripts/migrate-profile.mjs`, `scripts/backfill-graph.ts`) — **0 Datei-Überlappung** zu `T3`–`T5` | `M0-07-T2` | `M0-07-T3`, `M0-07-T4`, `M0-07-T5` |
| [`M0-07-T7`](./issues/M0-07-T7-e2e-crash-matrix-and-test-cutover.md) | Bestands-Test-Cutover, echte Crash-/Build-/Multi-Route-E2E-Abnahme & M0-07-Gate | Gesamtsuite (`tests/**`), realer `next build` + Multi-Bundle-Server, `SIGKILL`-Crash-Matrix, Windows-Handle-Quarantäne, Latenz-/Streaming-Nachweis, interner `/code-review` | `M0-07-T4`, `M0-07-T5`, `M0-07-T6` | Abschluss-Gate (seriell zuletzt) |

---

## 3. Verbindliche Architekturverträge (gelten ticketübergreifend)

### 3.1 Boot-Reihenfolge & Profil-Lifecycle (`M0-07-T1`)
1. **Einzige Koordinations-Autorität auf `globalThis`** (`src/store/sqlite/profile-lock.ts`, kanonische Pfadnormalisierung inkl. `fs.realpathSync.native` falls existent + Windows-Case-Folding):
   - `bootState: "uninitialized" | "bootstrapping" | "ready" | "failed"`
   - `serviceReady: boolean` (erst `true`, wenn Storage-Bootstrap `ready` **und** die zentralen Runtime-Dienste `initializeRuntimeServices()` in `T2` initialisiert sind)
   - `quarantinedReason: string | null` + `quarantinedCode: "PROFILE_LOCKED" | "PROFILE_QUARANTINED" | "BOOT_FAILED" | null`
   - `maintenancePhase: "idle" | "draining" | "exclusive" | "reloading"`
   - `activeLongRunningOps: Set<symbol>` (Operationen mit ungebundenen externen `await`s, die sofortigen `409`-Konflikt auslösen; getrennt von kurzen lokal gebundenen Queue-Arbeiten, die während `draining` abfließen)
   - Keine zweite Sperr-Autorität in `proxy.ts`, kein impliziter Lazy-Bootstrap für Tests.
2. **Entkoppelte Boot-Importkette:** `instrumentation.ts` lädt beim Boot (`NEXT_RUNTIME === "nodejs" && NEXT_PHASE !== PHASE_PRODUCTION_BUILD`) ausschließlich `profile-bootstrap.ts` → `backup-recovery-v2.ts` + `migrate-legacy.ts` + `db.ts` — **0 Importe** von `stores.ts`, `learner-memory.ts` oder `backups.ts`. Modul-Seiteneffekte (`configureWorkerRequestAdmission`, `syncCustomProvider`) werden aus `stores.ts` entfernt und erst nach `bootState === "ready"` ausgeführt.
3. **Verbindliche Boot-Sequenz (`bootstrapProfileStorage(dataDir)`):**
   1. Prozess-Shutdown-Handler registrieren (`SIGINT`, `SIGTERM`, Electron-IPC `{ type: "lh:shutdown" }`: Admission schließen → laufende profilverändernde Arbeit inkl. Restore-Swap bis zur sicheren Grenze abfließen lassen → `closeAllAppDbs()` → `releaseAllProfileLocks()` → Exit).
   2. Dauerhaften `ProfileOwnerLease` über `acquireProfileOwnerLock(dataDir)` erwerben (`.profile.lock` atomar via `wx` + `fsync`).
   3. Ununterbrochene exklusive Bootstrap-Klammer (`withExclusiveProfileLockSync(dataDir, "startup-bootstrap", (token) => ...)`):
      - **3a Recovery (V1 + V2):** `recoverInterruptedBackupRestoreV2(dataDir, token)`.
      - **3b Migration / DB-Validierung:** `migrateLegacyProfileToSqlite(dataDir, { _exclusiveToken: token })`, danach `openAppDbWithToken(dataDir, token)` (prüft `user_version <= CURRENT_DB_SCHEMA_VERSION` **vor** WAL-Switch, aktiviert WAL/FK/FULL und verifiziert bei bestehender DB explizit alle **13 Pflicht-Tabellen**).
   4. Erst bei `bootState === "ready"`: `initializeRuntimeServices()` (`configureWorkerRequestAdmission`, `syncCustomProvider` — in `M0-07-T2`), `initializeModelCatalog()`, `initializePlugins()`, und erst nach Abschluss von Storage-Bootstrap **und** `initializeRuntimeServices()` Freigabe der tatsächlichen Betriebsbereitschaft (`serviceReady = true`; Fehler einzelner Dritt-Plugins bleiben gemäß `instrumentation.ts:3-4` non-fatal).
4. **Fail-Closed & differenziertes `/api/health` (`retryable: true` vs. `false`):**
   - Reguläre Zugriffe ohne gültiges Bootstrap-/Exclusive-Token werden vor `bootState === "ready"` und bei `quarantinedReason !== null` ausnahmslos abgewiesen (`503`).
   - **Temporäres Boot-`503` (`retryable: true`):** Solange `bootState` `"uninitialized"` oder `"bootstrapping"` ist oder `serviceReady === false` ohne Fehler, antwortet `GET /api/health` mit `503 { ok: false, retryable: true, code: "BOOT_IN_PROGRESS", error }`. Electron `waitUntilUp()` (und Server-Health-Poller) **warten weiter** bis zum normalen Start-Timeout.
   - **Endgültiges Boot-/Quarantäne-`503` (`retryable: false`):** Erwartete Profil-Boot-Fehler (`ProfileLockError`, fehlgeschlagene Recovery/Migration, fehlende Tabellen, Zukunftsschema, fehlgeschlagene Core-Runtime-Init oder spätere Quarantäne) überführen den Server in `bootState = "failed"` / `quarantined`, überspringen Schritt 4 und werfen **nicht** ungefangen aus `instrumentation.ts::register()`. `GET /api/health` antwortet mit `503 { ok: false, retryable: false, code: "PROFILE_LOCKED" | "PROFILE_QUARANTINED" | "BOOT_FAILED", error, lockPath? }` → `waitUntilUp()` **bricht sofort fail-fast ab** und meldet Ursache + Lock-Pfad.
   - **Betriebsbereit (`200`):** `200 { ok: true }` erst bei `bootState === "ready" && serviceReady === true && !quarantinedReason`.
   - Nach hartem Kill (`SIGKILL` / Stromausfall) blockiert die verwaiste `.profile.lock` beim ersten Neustart deterministisch (`503`, `retryable: false`); erst nach dokumentierter Offline-Freigabe (`docs/setup-and-operation.md` §6.4) läuft die automatische Journal-Recovery an.

### 3.2 Exklusivitäts-, Drain-, Admission- & Transaktionsgrenzen (`M0-07-T2`, `M0-07-T3`, `M0-07-T4`)
1. **Widerspruchsfreie Trennung zweier Operationsklassen (Konflikt vs. Drain):**
   - **Klasse A — Langläufer / externe Async-Operationen (`activeLongRunningOps`):** Operationen mit ungebundenen externen `await`s (Chat-Turns, Subagent-Jobs, Extraktionen, Memory Curator, Lazy-Repair, Compaction, Exam-Grading/-Clarification/-Generation, Goal-Coach-LLM, Plugin-Worker). Registrierung erfolgt **synchron vor dem ersten profilabhängigen `await`** und bleibt bis nach dem letzten Write + Folgeaktion gehalten. **Vertrag:** Ist beim Restore-Eintritt irgendeine Klasse-A-Operation aktiv → **sofortiger Konflikt (`409 BackupConflictError`)**, kein Warten auf externe Provider!
   - **Klasse B — Kurze, lokal gebundene Store-/Queue-Operationen:** Bereits vor `draining` zugelassene lokale Arbeiten in den seriellen Queues (`library`, `goal`, `learner`, `exam-sim`, `activity` — insbesondere `commitExamSimulationToMemory`, das ohne externe LLM-`await`s von `learner` in `exam-sim` verschachtelt) sowie kurze lokale `host.call()`-Mutationen ohne LLM-Wait. **Vertrag:** Sind 0 Klasse-A-Operationen aktiv, schaltet der Restore synchron auf `maintenancePhase = "draining"` (weist ab diesem Tick alle **neuen** Wurzel-Operationen beider Klassen mit `409` ab!) und lässt ausschließlich die bereits zugelassenen Klasse-B-Arbeiten über `withAllProfileWorkQueues` vollständig und deadlockfrei abfließen.
2. **Maintenance-Zustandsübergänge:**
   - `idle → draining` (synchron nach Prüfung auf `activeLongRunningOps.size === 0` & keine aktiven Turns/Jobs/Extraktionen/Curator/Compaction/Plugin-Worker): neue Wurzelaufträge beider Klassen erhalten `409`; bereits zugelassene Klasse-B-Aufträge (inkl. `Learner → ExamSim` in `commitExamSimulationToMemory`) dürfen ihre inneren Queues deadlockfrei beenden.
   - Zentrale Queue-Ordnung (`withAllProfileWorkQueues` in `src/store/sqlite/queues.ts`):
     `1: backup → 2: library → 3: goal → 4: learner → 5: exam-sim → 6: activity`.
   - `draining → exclusive` (innerhalb aller 6 Queues, zweiter synchroner Klasse-A-Check): sperrt sämtliche SQLite-Zugriffe und sämtliche Dateischreiber im Profilverzeichnis **vor** deren erster Nebenwirkung (`mkdir`, `open`, `rename`, `unlink`, `append` — inkl. `atomic-write.ts`, `plugin-host.ts::writeState`, `themes.ts`, `prompt-overrides.ts`, `graph.ts`, `attachments.ts` und `library.ts::reconcileLibraryCatalog`).
   - **Quarantäne bei Fehler (`4.1`):** Sowohl Fehler in der initialen Live-Recovery (`runGuarded`) als auch fehlgeschlagene Rollbacks (`rollBackReplaceV2`, z. B. Windows-Handle) setzen `quarantineProfile(targetDir, err)`, **bevor** `exclusive` verlassen wird → dauerhafte `503`-Sperre (`retryable: false`).
   - `exclusive → reloading → idle`: Nach Commit-Marker (`.restore-committed`) und Verlassen der inneren Store-Queues bleibt Admission während genau eines atomaren `reloadPluginsAfterDataChange()` geschlossen (`reloading`). Ein Reload-Fehler meldet einen Folgefehler eines **bereits übernommenen** Restores (kein falscher Rollback-Fehler `400`).
3. **B-09 Cross-Store-Transaktionen (`M0-07-T2`):** Atomare `withAppTransaction`-Klammern in `deleteGoal` (inkl. `competencies`, `exam_simulations`, `chats.goal_id`/`learningContext`, `observations`, `evidence`), `archiveCompetency` (inkl. `watchpoints`, `observations`, `goals`), `finishChatRecordDeletion` (inkl. `jobs`, `chats`, `evidence.chat_id` + JSON, `activity_index`, `goals`; In-Memory-Cleanup nach Commit) und `updateSessionLearningContext` (ohne doppelte Activity-Emission); alle Events über `emitAppDbEvent()`; `legacyRepairV080At`-Fix in `runMemoryCuratorNow`.

### 3.3 Backup-Routen, Electron & Legacy-V1-Merge (§2.4) (`M0-07-T4`, `M0-07-T5`, `M0-07-T6`)
- **Backup-Routen & v0.8-Desktop-Kompatibilität (`M0-07-T4`):** Alle 5 Routen unter `app/api/backups/**` auf V2; `inspectDataDirCountsV2` (konsistente Read-TX + Dateidomänen + Library), `openBackupArchiveStreamV2` (geöffneter FD → Web-`ReadableStream` mit sauberem Handle-Close bei Abbruch), Backup-Lookup unter `backup`-Serialisierung, Transfer-Pinning gegen gleichzeitiges `PUT`/`DELETE`/Expiry, konsistentes `400/404/409/413/503`-Mapping. **Frühe Ablehnung inkompatibler v0.8-Desktop-Migrationen:** Im regulären v0.8-Desktop-Ablauf läuft vor jedem Anhangs-Upload zunächst `dryRun: true` gegen `POST /api/backups/import` mit `{ files }` ohne Anhangs-Binaries (`electron/local-migrate.cjs:281`); die V2-Route weist diese unvollständigen Legacy-Payloads bereits im Dry-Run mit expliziter Upgrade-Meldung ab, **bevor** der erste `POST /api/attachments`-Upload startet. *Verbleibende Einschränkung (bewusst dokumentiert):* Umgeht ein bereits ausgelieferter v0.8-Desktop-Client den Dry-Run und ruft direkt `POST /api/attachments` auf, sind diese generischen Uploads serverseitig nicht von regulären Chat-/Goal-Uploads unterscheidbar; sie bleiben dann unreferenzierte Waisen (bis zur Attachments-GC in M2), während der anschließende `POST /api/backups/import` weiterhin fail-closed ablehnt.
- **Electron (`M0-07-T5`):** `electron/main.cjs` auf `local-migrate-v2.cjs`, 1 Dialog + Sender-/Origin-Re-Check nach Dialog, `waitUntilUp()` unterscheidet temporäres Boot-`503` (`retryable: true` → weiter warten) von endgültigem `503` (`retryable: false` → sofortiger Fail-Fast-Abbruch) und verlangt `200 && ok === true`, einheitliches `shutdownServerGracefully()` für Quit, Updater und Moduswechsel; `local-migrate-v2.cjs` führt vor dem Transfer eine Server-Kompatibilitätsprüfung durch, nutzt private Read-Only-DB/WAL-Kopien für `inspectLocalDataDir()` **und** `snapshotSqliteDb()` (0 Mutation an Quell-WAL) + strikte Origin-/Redirect-Prüfung auf allen Requests (unter Beachtung des Electron-`net.fetch`-Verhaltens bei Redirects).
- **Legacy-V1-Merge (`STATUS.md` §2.4, `M0-07-T4` + `M0-07-T6`):** Keine Gesamttransaktion in `backups.ts::restoreFromEntries()`; alle Live-Pfade laufen über V2 (`backups.ts` aus `src/server/index.ts` entfernt, `backups-v2.ts` importfrei von `backups.ts`). `migration.ts::importProfile()` erwirbt bei Apply den gemeinsamen Owner-Lease (`.profile.lock`) vor Planung/Prüfung bis nach letztem Write und lehnt `learnharness.db`/`.restore-rollback-*` TOCTOU-frei ab; **`exportProfile()` bleibt strikt read-only auf `--source`** (kompatibel zu `:ro`-Mounts), lehnt SQLite-/gelockte Quellen ab **und sichert den gesamten Export gegen TOCTOU-Races** durch Pre- und Post-Export-Prüfung (Abwesenheit von `.profile.lock`/`learnharness.db*`/`.restore-rollback-*`/`.migrating-*` sowie Re-Verifikation von Dateiliste + SHA-256 gegen die geschriebenen Bundle-Checksums vor Veröffentlichung von `manifest.json`); `scripts/backfill-graph.ts` auf `stores.chatStore` nach explizitem Bootstrap umgestellt.

---

## 4. Verhalten bei parallelen Zugriffen & Prozessabbrüchen (Verifikationsmatrix)

| Szenario | Verbindliches Verhalten | Nachgewiesen in |
|---|---|---|
| Zweiter Server startet auf demselben `LH_DATA_DIR` | Scheitert beim Boot mit `ProfileLockError` (`active`) → Health `503`; keine DB-Öffnung, keine Recovery, kein Eingriff in laufenden Swap | `M0-07-T1`, `M0-07-T7` |
| Asynchroner Provider-Write (`submitAndGradeExamSimulation`) vor/während Restore | Vor Restore gestartet → Restore mit `409` abgewiesen; während `draining`/`exclusive` gestartet → mit `409` abgewiesen; kein später Write überschreibt restaurierten Stand | `M0-07-T3` |
| Laufender `Learner → ExamSim`-Commit während `draining` | Darf innere `exam-sim`-Queue deadlockfrei betreten und abschließen; `exclusive` startet erst danach | `M0-07-T3` |
| Dateischreiber / `reconcileLibraryCatalog` / `writeState` / `deleteTheme` während `exclusive` | Vor erster FS-Nebenwirkung mit `409` abgewiesen | `M0-07-T3` |
| Windows-Handle blockiert Rollback oder Live-Recovery wirft | Journal bleibt erhalten, Profil wechselt vor Lock-Ende auf `quarantined` → alle Folgezugriffe & `/api/health` liefern `503` | `M0-07-T4`, `M0-07-T7` |
| `SIGKILL` vor erstem Rename, zwischen DB-/Dateiswap oder nach `.restore-committed` | Erster Neustart meldet Stale-Lock (`503`); nach Offline-Freigabe (§6.4) stellt Neustart konsistenten Zustand wieder her (Rollback inkl. WAL-Erhalt bei `pre_db_swap` bzw. Cleanup nach `.restore-committed`) | `M0-07-T1`, `M0-07-T7` |
| Normaler Windows-Electron-Quit, Updater-Neustart oder Moduswechsel | Einheitliches `shutdownServerGracefully()` via IPC `lh:shutdown` → Child drainiert, schließt SQLite & löscht `.profile.lock` → nächster Start sofort `200` | `M0-07-T5`, `M0-07-T7` |
| `next build` mit synthetischem `LH_DATA_DIR` | 0 angelegte Lock-/DB-Dateien während Build; anschließender Start des produzierten Servers bedient mehrere Route-Bundles sauber | `M0-07-T7` |
