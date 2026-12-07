# M0-07-T3 — Exklusivitäts-Gate, vollständiger Async-Drain & Dateischreiber-Guards

- **Ticket-ID:** `M0-07-T3`
- **Status:** `ERLEDIGT auf m0/m0-07-live-cutover` (geprüfter Code-Commit: `0592a9a185fccb6d9378ca933c555f96ba34deda`, DeepSeek-Read-only-Review `GO`)
- **Integrationsbranch:** `m0/m0-07-live-cutover`
- **Audit- / Plan-Bezug:** Audit `5.1` (Profilzugriff sperren, laufende Arbeit abfließen lassen, Queue-Ordnung `Learner → ExamSim`), Audit `4.1` (Dateiwächter-Schutz), Review-Befunde #3 & #4
- **Priorität:** `Kritisch`
- **Konfliktachse:** Async-Admission & Dateischreiber-Guards (seriell nach `M0-07-T2`, vor `M0-07-T4`)

## Ziel / Ergebnis
1. **Widerspruchsfreier Konflikt- vs. Drain-Vertrag (zwei klar getrennte Operationsklassen auf `globalThis`):**
   - **Klasse A — Langläufer / externe Async-Operationen (`activeLongRunningOps`):** Operationen mit ungebundenen externen `await`s (LLM-/Provider-Calls, Streams, Subagent-Jobs, Extraktionen, Memory Curator, Lazy-Repair, Compaction, Exam-Grading/-Clarification/-Generation, Goal-Coach-LLM, Plugin-Worker).
     - **Registrierungs-Vertrag:** Admission-Prüfung (`bootState === "ready"`, `!quarantined`, `maintenancePhase === "idle"`) und Registrierung (`beginLongRunningProfileOperation` / `withLongRunningProfileOperation`) erfolgen **synchron vor dem ersten profilabhängigen `await`** und bleiben bis **nach dem letzten Write + Folgeaktion** (`finally`) gehalten.
     - **Konflikt-Vertrag:** Ist beim Restore-Eintritt irgendeine Klasse-A-Operation aktiv → **sofortiger Konflikt (`409 BackupConflictError`)**, kein Warten auf externe Provider! Ab Übergang in `draining` werden neue Starts dieser Klasse ebenfalls sofort mit `409` abgewiesen.
   - **Klasse B — Kurze, lokal gebundene Store-/Queue-Operationen:** Bereits vor `draining` zugelassene lokale Arbeiten in den seriellen Queues (`library`, `goal`, `learner`, `exam-sim`, `activity` — insbesondere `commitExamSimulationToMemory`, das ohne externe LLM-`await`s von `enqueueSqliteLearnerWork` in `enqueueSqliteExamSimWork` verschachtelt) sowie kurze lokale `host.call()`-Mutationen ohne LLM-Wait.
     - **Drain-Vertrag:** Sind beim Restore-Eintritt **0** Klasse-A-Operationen aktiv, schaltet der Restore synchron auf `maintenancePhase = "draining"` (weist ab diesem Tick alle **neuen** Wurzel-Operationen beider Klassen mit `409` ab!) und lässt ausschließlich die bereits zugelassenen Klasse-B-Operationen über `withAllProfileWorkQueues` vollständig und deadlockfrei abfließen.
     - Eine bereits vor `draining` zugelassene Klasse-B-Wurzeloperation (z. B. `commitExamSimulationToMemory` in `enqueueSqliteLearnerWork`) darf ihre geschachtelte `enqueueSqliteExamSimWork`-Fortsetzung deadlockfrei betreten und abschließen; erst danach betritt der Restore `exclusive` und führt einen zweiten synchronen Klasse-A-Check aus.
   - **Konkrete Abdeckung der Klasse-A- & Klasse-B-Pfade:**
     - `src/server/exam-sim.ts`: `gradingInFlightIds` auf `globalThis` umstellen; `submitAndGradeExamSimulation`, `clarifyExamSimulationTask` und weitere asynchrone Exam-Provider-/Generation-Pfade als **Klasse A** registrieren (verhindert verspäteten Provider-Write nach Restore!); `commitExamSimulationToMemory` bleibt **Klasse B** (lokale Queue-Kaskade `Learner → ExamSim`).
     - `src/server/learner-memory.ts`: `curatorInFlight` und `legacyRepairInFlight` auf `globalThis` umstellen; `runMemoryCuratorNow` und `scheduleLazyCurator` als **Klasse A** registrieren.
     - `src/server/compaction.ts`: `hasAnyCompactionInFlight()` exportieren; `kickCompaction` / `ensureCompacted` als **Klasse A** registrieren.
     - `src/server/turn-liveness.ts`: `beginTurn()` prüft Admission-Gate (Klasse A: lehnt neue Turns während `draining`/`exclusive`/`reloading` ab).
     - `src/agent/subagents/aborts.ts` & `src/agent/subagents/extraction.ts`: sicherstellen, dass Live-Job- und Extraktions-Registries auf `globalThis` liegen und neue Starts als **Klasse A** am Admission-Gate geprüft werden.
     - `src/server/plugin-host.ts` (`host.call()`) & `src/server/plugin-worker-activity.ts`: Plugin-Worker als **Klasse A** (sofort `409`); laufende `host.call()`-Plugin-Handler über ein leichtgewichtiges `activePluginCalls`-Tracking/Drain abwarten (oder bei laufendem `host.call()` sauber mit `409` abweisen, wenn ein Handler selbst externe `await`s enthält — einheitlich dokumentiert und getestet, sodass während `exclusive` 0 Plugin-Handler aktiv sind!).
     - `src/server/goals.ts`: asynchrone Goal-LLM-/Provider-Pfade als **Klasse A** registrieren; lokale Store-Mutationen als **Klasse B** über `enqueueSqliteGoalWork`.
   - `src/server/backup-guards.ts::assertNoActiveLearningWork()`: prüft einheitlich `hasActiveLongRunningOperations(dataDir)` + Turns + Jobs + Extraktionen + Curator + Compaction + Plugin-Worker (löst **sofort `409`** aus, blockiert niemals den Drain lokaler Klasse-B-Queue-Arbeiten!).
2. **Vollständige Dateischreiber-Guards VOR jeder FS-Nebenwirkung (`mkdir`, `open`, `rename`, `unlink`, `append`):**
   - `src/store/atomic-write.ts`: `writeFileAtomicSync`, `writeBytesAtomicSync` und `renameRetryingSync` akzeptieren ein optionales `exclusiveToken?: symbol` und prüfen vor dem ersten `openSync`/`renameSync` über `assertProfilePathWritable(file, exclusiveToken)` (blockiert alle Schreibvorgänge im Profilverzeichnis während `exclusive` oder `quarantined`, erlaubt interne Restore-Writes nur mit gültigem Token).
   - `src/server/plugin-host.ts:123` (`writeState` für `plugins-state.json`): Guard vor `openSync` (bzw. auf `writeFileAtomicSync` umstellen).
   - `src/store/themes.ts:57` (`deleteTheme`), `src/store/prompt-overrides.ts` (`deleteOverride`), `src/store/graph.ts` (`append*`), `src/server/attachments.ts` (`save`/`delete`), `src/server/plugin-transport.ts` (mutierende Plugin-HTTP-Requests → `409`).
   - `src/server/library.ts`: alle FS-Mutationen (`mkdir`, Move, Rename, Delete, Upload, Catalog-Write) **einschließlich `reconcileLibraryCatalog(dataDir, persist = true)`** (`library.ts:375`) — bei `persist = true` muss der Guard **vor** `recoverLibraryRestore()`/`recoverLibraryMove()`/`writeLibraryCatalogSync()` greifen, damit ein Library-GET während Maintenance niemals Recovery oder Dateien auf Platte mutiert!

## Betroffene Dateien
- `[MODIFY]` `src/store/atomic-write.ts`
- `[MODIFY]` `src/server/backup-guards.ts`
- `[MODIFY]` `src/server/exam-sim.ts`
- `[MODIFY]` `src/server/learner-memory.ts`
- `[MODIFY]` `src/server/compaction.ts`
- `[MODIFY]` `src/server/turn-liveness.ts`
- `[MODIFY]` `src/agent/subagents/aborts.ts` (falls noch nicht `globalThis`)
- `[MODIFY]` `src/agent/subagents/extraction.ts` (Admission-Check beim Start)
- `[MODIFY]` `src/server/goals.ts` (Async-Mutationen)
- `[MODIFY]` `src/server/plugin-host.ts` (`writeState`-Guard & `host.call()`-Tracking)
- `[MODIFY]` `src/server/plugin-transport.ts`
- `[MODIFY]` `src/store/graph.ts`
- `[MODIFY]` `src/store/themes.ts`
- `[MODIFY]` `src/store/prompt-overrides.ts`
- `[MODIFY]` `src/server/attachments.ts`
- `[MODIFY]` `src/server/library.ts` (`reconcileLibraryCatalog` + FS-Mutationen)
- `[MODIFY]` `src/server/backups-v2.ts` (Durchreichen von `exclusiveToken` an interne `writeFileAtomicSync`/`renameRetryingSync`-Aufrufe)
- `[NEW]` `tests/m0-07-exclusivity-drain-and-file-guards.test.ts`

## Abhängigkeiten
- **Benötigt:** `M0-07-T2` (und `M0-07-T1`).
- **Entsperrt:** `M0-07-T4`.

## TDD-Abnahmekriterien (mit kontrollierten Haltepunkten / Barrieren)
1. **Sofortiger Konflikt bei Klasse A (Exam-Grading-Pause-Test):** `submitAndGradeExamSimulation` (und analog `clarifyExamSimulationTask`, `runMemoryCuratorNow`, Compaction, Plugin-Worker) vor Provider-Antwort an einer Barriere pausieren → Restore schlägt **sofort** mit `409 BackupConflictError` fehl (wartet nicht auf Provider); während `draining`/`exclusive` gestartete Klasse-A-Operationen werden sofort mit `409` abgewiesen → kein verspäteter Provider-Write überschreibt ein restauriertes Profil.
2. **Widerspruchsfreier Drain & Deadlock-Freiheit bei Klasse B (`Learner → ExamSim`):** Ein bereits zugelassener `commitExamSimulationToMemory`-Lauf pausiert in `enqueueSqliteLearnerWork`, Restore schaltet ohne Fehlkonflikt synchron auf `draining` und wartet in `withAllProfileWorkQueues` → neue Wurzel-Operationen (Klasse A und Klasse B) erhalten währenddessen `409`, während der bereits zugelassene Learner-Lauf fortgesetzt wird, `enqueueSqliteExamSimWork` erfolgreich betritt und abschließt; erst danach startet `exclusive`.
3. **Vollständige Dateischreiber-Guards:** Unter aktivem `exclusive` (und separat unter `quarantined`) werfen `writeFileAtomicSync`, `writeBytesAtomicSync`, `plugin-host::writeState`, `deleteTheme`, `promptOverrides.delete`, `graphStore.append*`, `attachments`, `library` Move/Delete, `reconcileLibraryCatalog(dir, true)`, `getOrBuildActivityIndex()` und ein verspäteter Plugin-`host.call()` deterministisch **vor** jeder FS-Nebenwirkung (`409` bzw. `503`); live-Dateien bleiben bytegenau unverändert.
4. **Restore-interne Writes mit Token:** Interne Journal-/Staging-/Swap-Writes mit gültigem `exclusiveToken` funktionieren weiter uneingeschränkt.
5. **Verifikation:** `tests/m0-07-exclusivity-drain-and-file-guards.test.ts` + alle `tests/m0-*.test.ts` grün, `npx tsc --noEmit` Exit 0, ESLint auf allen geänderten Dateien Exit 0.

## Grenzen
- Noch keine Backup-API-Routen-Umschaltung (`M0-07-T4`), keine Electron-Änderungen (`M0-07-T5`), keine CLI-Änderungen (`M0-07-T6`).
- Keine echten Nutzerprofile, kein Push, kein Merge nach `main`.
