# M0-07-T2 — Live-Store-Cutover, `globalThis`-Queues & B-09 Cross-Store-Transaktionen

- **Ticket-ID:** `M0-07-T2`
- **Status:** `ERLEDIGT auf m0/m0-07-live-cutover` (geprüfter Code-Commit: `3dc6687efaf6fa9b12c26f3538cc0028ae5cf329`, DeepSeek-Read-only-Review `GO`)
- **Integrationsbranch:** `m0/m0-07-live-cutover`
- **Audit- / Plan-Bezug:** Audit `5.3` (Store- & Queue-Bindings), Implementierungsplan Task 0.3 / B-09, `legacyRepairV080At`-Fix, Review-Befunde #1 (`stores.ts`), #3 (Activity-Rolle) & #7 (vollständige B-09-Kaskaden)
- **Priorität:** `Kritisch`
- **Konfliktachse:** Server-Stores & Domänen-Services (seriell nach `M0-07-T1`, vor `M0-07-T3`)

## Ziel / Ergebnis
1. **Geschlossene Umschaltung der 6 vernetzten Stores auf SQLite:**
   - `src/server/stores.ts`: Verdrahtet `createSqliteChatStore()`, `createSqliteJobStore()`, `createSqliteLearnerStore()`, `createSqliteGoalsStore()`, `createSqliteActivityIndexStore()` und `createSqliteExamSimStore()`. Die 4 dateibasierten Stores (`graphStore`, `sourceOrganizationStore`, `settingsStore`, `themeStore`) bleiben unverändert.
   - Modul-Top-Level-Seiteneffekte (`configureWorkerRequestAdmission`, `syncCustomProvider`) werden aus `stores.ts` entfernt und über eine explizite `initializeRuntimeServices()`-Funktion erst in Schritt 4 von `instrumentation.ts` (nach `bootState === "ready"`, **vor** `markProfileServiceReady(PATHS.data)`) aufgerufen. Scheitert `initializeRuntimeServices()`, setzt `instrumentation.ts` `bootState = "failed"` (endgültiges `503 { ok: false, retryable: false, code: "BOOT_FAILED" }`), statt fälschlich Betriebsbereitschaft (`200`) zu melden!
   - `src/server/observability.ts`: Entfernt direkten Import/Re-Export von `../store/chats.ts` und nutzt/re-exportiert `stores.chatStore` aus `./stores.ts`.
2. **Geschlossene Umschaltung aller seriellen Queues auf `globalThis`:**
   - `src/server/goals.ts` → `enqueueSqliteGoalWork` (statt `../store/goals.ts`).
   - `src/server/learner-memory.ts` → `enqueueSqliteLearnerWork` (statt `../store/learner.ts`).
   - `src/server/exam-sim.ts` → `enqueueSqliteExamSimWork` & `enqueueSqliteLearnerWork` (statt JSON-Queues).
   - `src/server/library.ts` → `enqueueLibraryWork` delegiert intern an `enqueueNamedSerialWork("library", fn)` (beseitigt modul-lokale Next.js-Bundle-Isolation!).
   - Alle bestehenden `src/server/activity-index.ts`-Funktionen bleiben strikt synchron (kein `await` innerhalb von `withAppTransaction()`).
3. **Vollständige B-09 Cross-Store-Transaktionen (`withAppTransaction`) & Event-Parität:**
   - **`src/server/goals.ts::deleteGoal(id)`** in einer `withAppTransaction`:
     - Goal löschen (`goals`),
     - `competencies`: `goalIds` & `roadmapNodeIds` bereinigen,
     - `exam_simulations`: `goalId` entfernen,
     - `chats`: `goal_id`-Spalte **und** `learningContext.goalId`/`roadmapNodeId` über `saveLearningContext()` bereinigen,
     - `observations` & `evidence`: `goalId`/`roadmapNodeId` in Spalte **und** `payload_json` bereinigen, sofern Referenzen auf das gelöschte Goal/gelöschte Nodes bestehen.
   - **`src/server/learner-memory.ts::archiveCompetency(id)`** in einer `withAppTransaction`:
     - Kompetenz archivieren,
     - `watchpoints` bereinigen/dismissen,
     - `observations`: betroffene `competencyIds` bereinigen,
     - `goals`-Roadmap-Knoten bereinigen.
   - **`src/server/chats.ts::finishChatRecordDeletion(chatId)`** in einer `withAppTransaction`:
     - `jobStore.deleteJobsForChat(chatId)`,
     - `chatStore.deleteChat(chatId)`,
     - `evidence`: `chat_id = NULL` **und** `chatId` im `evidence.payload_json` entfernen,
     - `removeChatFromActivityIndexNow(chatId)` (synchron in derselben Transaktion),
     - `goals.linkedSessionIds` bereinigen.
     - In-Memory-Folgeaktionen (`discardChatDeliveries`, `clearTurnFailure`, `sideChats.stopAll`) erst **nach** erfolgreichem Commit. *(Bewusst dokumentierte Fehlergrenze: die vorgelagerte Graph-Dateilöschung `deleteChatTraces` liegt außerhalb von SQLite.)*
   - **`app/api/learner/memory/route.ts::PATCH` (`kind === "session_context"`):**
     - Ausgelagert in `updateSessionLearningContext(...)` in `src/server/learner-memory.ts` (ESLint-4-Zonen-Gesetz!) innerhalb einer `withAppTransaction`: `ensureCompetency` + `saveLearningContext` + `updateActivityIndexForChat`; entfernt die bisherige doppelte `activity-index-changed`-Emission (`route.ts:85-86`).
   - **Event-Parität:** Alle `emit(...)`-Aufrufe in `src/server/activity-index.ts` und in den Kaskaden werden auf `emitAppDbEvent(...)` umgestellt, damit ein Rollback garantiert **0** Events emittiert.
4. **Bugfix `legacyRepairV080At` (`src/server/learner-memory.ts:1670-1675`):**
   - `runMemoryCuratorNow` mergt beim erfolgreichen `writeCuratorState(...)` den aktuellen Zustand aus `stores.learnerStore.readCuratorState()`, sodass `legacyRepairV080At` nicht länger überschrieben wird.

## Betroffene Dateien
- `[MODIFY]` `src/server/stores.ts`
- `[MODIFY]` `src/server/observability.ts`
- `[MODIFY]` `src/server/goals.ts`
- `[MODIFY]` `src/server/learner-memory.ts`
- `[MODIFY]` `src/server/exam-sim.ts` (Queue-Importe)
- `[MODIFY]` `src/server/chats.ts`
- `[MODIFY]` `src/server/activity-index.ts`
- `[MODIFY]` `src/server/library.ts` (nur `enqueueLibraryWork` auf `enqueueNamedSerialWork`)
- `[MODIFY]` `app/api/learner/memory/route.ts`
- `[MODIFY]` `instrumentation.ts` (Aufruf `initializeRuntimeServices()` in Schritt 4 nach `bootState === "ready"`)
- `[NEW]` `tests/m0-07-b09-transactions-and-store-cutover.test.ts`

## Abhängigkeiten
- **Benötigt:** `M0-07-T1`.
- **Entsperrt:** `M0-07-T3` und `M0-07-T6`.

## TDD-Abnahmekriterien
1. **Store-, Observability- & Betriebsbereitschafts-Cutover:** `stores.chatStore`/`jobStore`/`learnerStore`/`goalsStore`/`activityIndexStore`/`examSimStore` sowie `observability.ts::activityFeed()` lesen/schreiben ausschließlich gegen `learnharness.db` (0 Dateien unter `chats/`, `jobs/`, `learner/`, `goals/`, `exams-sim/`, `activity-index.json`). Import von `stores.ts` hat **0** Top-Level-Seiteneffekte; `/api/health` wechselt erst nach erfolgreichem `initializeRuntimeServices()` von `503 (retryable: true)` auf `200 { ok: true }` (und bei Fehler in `initializeRuntimeServices()` auf endgültiges `503 (retryable: false)`).
2. **B-09-Kaskaden mit Fehler-Injektion an jedem Kaskadenübergang:**
   - `deleteGoal`: Erfolgsfall bereinigt alle 5 Tabellen (Spalten **und** JSON-Payloads); Fehler-Injektion mitten in der Kaskade rollt Goal + alle Nachbartabellen vollständig zurück und emittiert **0** Events.
   - `archiveCompetency`: Bereinigt `watchpoints`, `observations`, `goals`; Fehler-Injektion rollt atomar zurück, **0** Events.
   - `finishChatRecordDeletion`: Bereinigt `jobs`, `chats`, `evidence.chat_id` (+ JSON), `activity_index`, `goals.linkedSessionIds`; Fehler-Injektion rollt atomar zurück, **0** Events, und `discardChatDeliveries`/`clearTurnFailure`/`sideChats.stopAll` laufen erst nach Commit.
   - `updateSessionLearningContext`: Fehler-Injektion rollt Kompetenz + Chat-Kontext + Activity-Index atomar zurück (**0** Events); Erfolgsfall emittiert `activity-index-changed` genau **1×** (nicht doppelt).
3. **`legacyRepairV080At`-Fix:** Nach erfolgreichem `runMemoryCuratorNow` bleibt ein zuvor gesetztes `legacyRepairV080At` erhalten.
4. **Statischer Import-Guard-Test:** Verifiziert, dass keine Live-Datei in `src/server/` (außer Legacy `backups.ts`/`migration.ts`) oder `app/` noch die 6 alten JSON-Store-Module (`src/store/{chats,jobs,learner,goals,exam-sim,activity-index}.ts`) direkt importiert.
5. **Verifikation:** `tests/m0-07-b09-transactions-and-store-cutover.test.ts` + alle `tests/m0-*.test.ts` grün, `npx tsc --noEmit` Exit 0, ESLint auf allen geänderten Dateien Exit 0.

## Grenzen
- Noch keine Backup-Routen-Umschaltung (`M0-07-T4`), noch kein Async-Drain-Tracking (`M0-07-T3`), noch keine globale Anpassung der übrigen nicht-`m0-*` Bestands-Tests (`M0-07-T7`).
- Keine funktionalen Änderungen aus M1–M5, kein Push, kein Merge nach `main`.
