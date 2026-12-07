# M0-07-T4 — Backup-API-Routen, Transfer-Lebensdauer & atomarer Plugin-Reload

- **Ticket-ID:** `M0-07-T4`
- **Status:** `ERLEDIGT auf m0/m0-07-live-cutover` (geprüfter Code-Commit `43a214aa9a864553e2f809b48ba25bee555047e5`, unabhängiger DeepSeek-Read-only-Review `GO`)
- **Integrationsbranch:** `m0/m0-07-live-cutover`
- **Audit- / Plan-Bezug:** Audit `5.3` (alle 5 Backup-Routen, SQLite-Counts, Streaming-Download, Folgeaktionen), Audit `4.1` (Live-Recovery-/Rollback-Quarantäne), `STATUS.md` §2.4 (Live-Ablösung von `backups.ts`), Review-Befunde #4, #5 & #6
- **Priorität:** `Hoch`
- **Konfliktachse:** Achse A (`src/server/backups-v2.ts`, `src/server/plugins.ts`, `src/server/library.ts`, `src/server/index.ts`, `app/api/backups/**`)

## Ziel / Ergebnis
1. **V2-Service-Komplettierung & Quarantäne-Härtung (`src/server/backups-v2.ts`):**
   - Ersetzt das modul-lokale `let v2RestoreInFlight = false` vollständig durch das zentrale `globalThis`-Maintenance-Gate (`draining` → `withAllProfileWorkQueues` → `exclusive` → `reloading` → `idle`).
   - **Quarantäne an beiden Fehlerstellen (`4.1`):** Sowohl ein Fehler der initialen Live-Recovery am Anfang von `runGuarded()` (`recoverInterruptedBackupRestoreV2`) als auch ein Fehler im Rollback (`rollBackReplaceV2`, z. B. Windows-Handle lässt `.replace-journal.json` liegen) ruft `quarantineProfile(targetDir, err)` auf, **bevor** `exclusive` verlassen wird.
   - **Neue V2-Exporte:**
     - `inspectDataDirCountsV2(dataDir?)`: Zählt SQLite-Tabellen in einer konsistenten `withAppReadTransaction` + dateibasierte Domänen (`graph/`, `attachments/`, `prompts/`, `themes/`, `core-plugin-data/flashcards/`) + `inspectLibraryStorageStats(dataDir)` nach Read-Only-/Quarantäne-Check.
     - `listBackupSnapshotsV2(dataDir?)`: Listet gespeicherte V1- und V2-Backups nach Read-Only-/Quarantäne-Check.
     - `openBackupArchiveStreamV2(id, dataDir?)`: Prüft ID & Read-Only-Zugriff unter `backup`-Serialisierung, öffnet einen konkreten File-Descriptor (`fs.openSync(archivePath, "r")`) + `fs.fstatSync(fd)` und liefert `{ meta, sizeBytes, stream }` (Web-`ReadableStream` über `fs.createReadStream("", { fd, autoClose: true })` mit garantiertem `close()` bei Ende, Fehler oder Client-`cancel` — konstanter RAM, deterministische Windows-Handle-Freigabe).
     - `deleteBackupSnapshotV2(id, dataDir?)`: Serialisiert über `enqueueNamedSerialWork("backup", ...)` + `assertProfileWritable`.
   - **Serialisierte Backup-Auswahl:** `restoreBackupSnapshotV2Async` führt Backup-ID-Lookup, Metadaten-Lesung und Öffnen innerhalb derselben `backup`-Serialisierung wie `deleteBackupSnapshotV2` / `pruneOldBackups` durch (bei Dry-Run über geöffneten Handle / Pinning abgesichert, ohne im Zielprofil zu schreiben).
2. **Transfer-Pinning (`src/server/library.ts` + `app/api/backups/import/library/route.ts`):**
   - `PUT /api/backups/import/library`: Prüft Admission/Profil-Lock **nach** `await file.arrayBuffer()` unmittelbar vor dem Disk-Write; `PUT`/`DELETE`/Expiry lehnen Änderungen an einem aktuell gepinnten Transfer (Assembly oder Dry-Run) mit `409` ab.
   - `importChunkedProfileV2Async` löst auch Legacy-`libraryTransferId` erst innerhalb der abgesicherten, gepinnten `_prepareTempArchive`-Phase auf (nicht mehr vorher ungeschützt in `route.ts`).
3. **Atomarer Plugin-Reload & ehrlicher Post-Commit-Fehlervertrag (`src/server/plugins.ts` & Restore-/Import-Routen):**
   - `reloadPluginsAfterDataChange()` setzt `global.__lhPlugins` **nicht** vor `await current.host.dispose()` auf `undefined`, sondern ersetzt den Holder atomar durch eine serialisierte Reload-Promise (`disposeOld().then(() => initNew())`), sodass parallele `getPluginHost()`-Aufrufer denselben neuen Host abwarten.
   - Nach dem veröffentlichten Swap-Commit (`.restore-committed`) und Verlassen der inneren Store-Queues bleibt Admission in Phase `"reloading"` geschlossen, während genau ein Plugin-Reload (ohne rekursive `backup`-Queue!) + `emit("activity-index-changed", {})` + relevante Domain-Events laufen; danach Übergang auf `"idle"`.
   - **Fehlervertrag:** Schlägt `reloadPluginsAfterDataChange()` nach bereits veröffentlichtem Swap fehl, melden die Routen keinen falschen Import-/Rollback-Fehler (`400`), sondern liefern das committed Restore-Ergebnis mit expliziter Reload-Warnung/`pluginReloadError` zurück.
4. **Geschlossene Umschaltung aller 5 Backup-API-Routen & Server-Barrel:**
   - `src/server/index.ts`: Entfernt `export * from "./backups.ts"` und exportiert ausschließlich die V2-Backup-API (`backups-v2.ts` + `backup-guards.ts`).
   - `app/api/backups/route.ts` (`GET`/`POST`), `app/api/backups/[id]/route.ts` (`GET` Streaming / `DELETE`), `app/api/backups/[id]/restore/route.ts` (`POST`), `app/api/backups/import/route.ts` (`POST` Multipart, `archiveTransferId` direkt über `importArchiveTransferV2Async`, Chunked JSON über `importChunkedProfileV2Async`), `app/api/backups/import/library/route.ts` (`PUT`/`DELETE`).
   - **Frühe Ablehnung inkompatibler v0.8-Desktop-Migrationen:** Im regulären v0.8-Desktop-Ablauf (`electron/local-migrate.cjs:281`) startet vor dem ersten Anhangs-Upload die Vorschau (`dryRun: true`) an `POST /api/backups/import` mit `{ files }` ohne die ausgelagerten Anhangs-Binaries (`attachments/<id>/<filename>`). `importChunkedProfileV2Async` weist derartige unvollständige Alt-Client-Payloads bereits im Dry-Run (und im Apply) mit einer klaren Upgrade-Fehlermeldung ab (z. B. Hinweis auf Desktop-App-Update oder `.tar.gz`-Backup), **bevor** ein einziger `POST /api/attachments`-Upload stattfindet. *(Dokumentierte verbleibende Einschränkung: Umgeht ein bereits ausgeliefertes v0.8-Binary den Dry-Run direkt auf `POST /api/attachments`, sind diese generischen Uploads serverseitig nicht von regulären Chat-/Goal-Uploads unterscheidbar; sie bleiben unreferenzierte Waisen bis zur Attachments-GC in M2, während der anschließende `POST /api/backups/import` weiterhin fail-closed ablehnt.)*
   - Einheitliches HTTP-Status-Mapping: `400` (ungültige ID/Payload/Prüfsumme/inkompatible Alt-Client-Payload), `404` (Backup/Transfer fehlt), `409` (Konflikt/Maintenance/Transfer gepinnt), `413` (Größenlimit/Quota), `503` (Lock/Quarantäne/Boot gesperrt).

## Betroffene Dateien
- `[MODIFY]` `src/server/backups-v2.ts`
- `[MODIFY]` `src/server/plugins.ts`
- `[MODIFY]` `src/server/library.ts` (Transfer-Pinning & Admission nach Body-Read)
- `[MODIFY]` `src/server/index.ts`
- `[MODIFY]` `app/api/backups/route.ts`
- `[MODIFY]` `app/api/backups/[id]/route.ts`
- `[MODIFY]` `app/api/backups/[id]/restore/route.ts`
- `[MODIFY]` `app/api/backups/import/route.ts`
- `[MODIFY]` `app/api/backups/import/library/route.ts`
- `[NEW]` `tests/m0-07-backup-routes-and-plugin-reload.test.ts`

## Abhängigkeiten
- **Benötigt:** `M0-07-T3` (und `M0-07-T1`, `M0-07-T2`).
- **Entsperrt:** `M0-07-T7`.

## TDD-Abnahmekriterien
1. **Vollständige API-Parität über alle 5 Routen:**
   - Bestehendes V1-Backup über reguläre Routen listen, streamend laden, per Merge & Replace anwenden.
   - V2-Backup über `POST /api/backups` erzeugen, exakte SQLite-Counts über `GET /api/backups` prüfen (nicht 0!), streamend über `GET /api/backups/[id]` laden (Byte-Parität, Header, langsamer & abgebrochener Stream gibt Windows-FD sauber frei), per Merge & Replace über `POST /api/backups/[id]/restore` anwenden, über `DELETE /api/backups/[id]` löschen.
   - `POST /api/backups/import`: V1-Multipart, `archiveTransferId` (inkl. `PUT`/`DELETE` auf `import/library`, Prüfsummenfehler `400`, Transfer-`DELETE` während Assembly `409`), Legacy-Chunked JSON inkl. `libraryTransferId`.
   - **Inkompatible v0.8-Desktop-Preview:** Simulierter v0.8-Dry-Run (`dryRun: true`, `{ files }` mit Anhangs-Referenz/`<id>.meta.json` aber ohne Binary) wird sofort mit klarer Upgrade-Fehlermeldung abgewiesen (bevor ein Anhangs-Upload erfolgt); selbstcontained Chunked-Payloads mit Binaries funktionieren weiter.
2. **Dry-Run-Invariante:** Dry-Run auf allen Import-/Restore-Routen lässt die **gesamte** Zielstruktur (inkl. `.profile.lock`, `learnharness.db` und `-wal`/`-shm`-Sidecars) bytegenau unverändert.
3. **Concurrency & Lebensdauer:** Gleichzeitiges `DELETE`/Prune während Restore-Start wird serialisiert (`404` oder konsistente Ausführung ohne Halb-Zustand).
4. **Plugin-Reload & Activity-Neuberechnung:** Nach Commit liefern `getPluginHost()` und `getOrBuildActivityIndex()` sofort die neuen Daten (kein doppelter Host während `dispose()`); simulierter Plugin-Reload-Fehler meldet committed Restore + expliziten Reload-Fehler statt falschem `400`-Abbruch.
5. **Live-Recovery- & Rollback-Quarantäne:** Fehler in `recoverInterruptedBackupRestoreV2` am Anfang von `runGuarded()` **und** Fehler in `rollBackReplaceV2` versetzen das Profil dauerhaft in `quarantined` (`503` auf nachfolgende Routen & `/api/health`).
6. **Import-Entkopplung (§2.4):** Statischer Nachweis, dass weder `backups-v2.ts`, `src/server/index.ts` noch `app/api/backups/**` aus `src/server/backups.ts` importieren.
7. **Verifikation:** `tests/m0-07-backup-routes-and-plugin-reload.test.ts` + alle `tests/m0-*.test.ts` grün, `npx tsc --noEmit` Exit 0, ESLint Exit 0.

## Grenzen
- Keine Electron-Änderungen (`M0-07-T5`), keine CLI-Änderungen (`M0-07-T6`), kein `next build`-Gate (`M0-07-T7`).
- Keine echten Nutzerprofile, kein Push, kein Merge nach `main`.
