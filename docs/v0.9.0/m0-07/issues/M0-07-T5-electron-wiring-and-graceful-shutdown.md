# M0-07-T5 — Electron-V2-Verdrahtung, WAL-sicherer Snapshot & geordneter Windows-Shutdown

- **Ticket-ID:** `M0-07-T5`
- **Status:** `ERLEDIGT auf m0/m0-07-live-cutover` (geprüfter Code-Commit: `bf6798258489af57487fbe63ad074f5a3e9893b4`, DeepSeek-Read-only-Review `GO`)
- **Integrationsbranch:** `m0/m0-07-live-cutover`
- **Audit- / Plan-Bezug:** Audit `5.4` (Codeanteil: 1 Dialog, Origin-/Redirect-Bindung, WAL-schonender Snapshot), Audit `5.2` (Health-`200`-Prüfung), Review-Befunde #2 & #8
- **Priorität:** `Hoch`
- **Konfliktachse:** Achse B (`electron/main.cjs`, `electron/local-migrate-v2.cjs`) — **0 Datei-Überlappung** zu `M0-07-T2`, `M0-07-T3`, `M0-07-T4` und `M0-07-T6` (**parallel ausführbar** nach `M0-07-T1`!)

## Ziel / Ergebnis
1. **Umstellung von `electron/main.cjs` auf `local-migrate-v2.cjs` & vertrauenswürdige IPC-Bindung:**
   - Zeile 47: `require("./local-migrate-v2.cjs")` statt `./local-migrate.cjs`.
   - `lh:remote:migrate-local` (Z. 1591–1633):
     - Liest `const targetOrigin = activeRemoteOrigin;` **einmal** vor dem Dialog.
     - Zeigt **genau einen** Bestätigungsdialog am vertrauenswürdigen IPC-Einstieg (übt keine Doppelbestätigung durch Übergabe von `dialog` an `migrateLocalDataToServer` aus).
     - Prüft direkt **nach** dem Dialog erneut `trustedAppWindows.has(win)`, `trustedSender(event, getAllowedOrigin(), BrowserWindow)` **und** `activeRemoteOrigin === targetOrigin` (Abbruch bei Origin-/Fenster-Wechsel während Dialog).
     - Übergibt `serverOrigin: targetOrigin` unveränderlich an `migrateLocalDataToServer`.
2. **Differenzierte Health-Readiness in `electron/main.cjs::waitUntilUp()` (Z. 384):**
   - Fragt explizit `GET /api/health` ab und akzeptiert Betriebsbereitschaft **erst** bei `HTTP 200` **und** JSON-Body `ok === true`.
   - **Temporäres Boot-`503` (`retryable: true`, z. B. `code: "BOOT_IN_PROGRESS"` während Legacy-Migration):** `waitUntilUp()` pollt normal weiter bis zum regulären Start-Timeout (kein vorzeitiger Abbruch!).
   - **Endgültiges Boot-/Quarantäne-`503` (`retryable: false`, z. B. `PROFILE_LOCKED`, `PROFILE_QUARANTINED`, `BOOT_FAILED`):** `waitUntilUp()` bricht **sofort fail-fast** ab und zeigt/loggt eine klare Fehlermeldung inklusive exaktem `.profile.lock`-Pfad (falls vorhanden) und Verweis auf `docs/setup-and-operation.md` §6.4.
3. **Einziger idempotenter `shutdownServerGracefully()`-Pfad in `electron/main.cjs`:**
   - Ersetzt unkoordinierte `killServer()`-Aufrufe in **allen drei** Beendigungswegen:
     1. reguläres `before-quit` (mit `event.preventDefault()` + einmaligem Re-Quit-Flag bis Child-Exit),
     2. Updater-Neustart (`lh:update-install`, Z. 1141),
     3. Moduswechsel lokal → remote (Z. 1706, **vor** `app.exit()`).
   - Ablauf: sendet IPC `{ type: "lh:shutdown" }` an `serverProcess`, wartet max. 3–5 s auf `child.once("exit")` und fällt erst bei Timeout auf hartes `kill()` zurück (Timeout-Fall fällt dann regulär unter das dokumentierte Stale-Lock-Recovery §6.4).
   - Verhindert unter Windows, dass jeder normale Electron-Quit durch `TerminateProcess()` eine stale `.profile.lock` hinterlässt!
4. **Gemeinsame Read-Only-Snapshot-Grenze & Redirect-Schutz in `electron/local-migrate-v2.cjs`:**
   - **Sowohl `inspectLocalDataDir()` (Z. 171) als auch `snapshotSqliteDb()` (Z. 201)** öffnen die Quell-DB **niemals** schreibbar oder direkt über Live-SQLite (vermeidet jede Mutation an Quell-`-wal` und `-shm`!).
   - Stattdessen gemeinsame Read-Only-Kopie-Funktion:
     - Prüft auf `.profile.lock` (aktiv/stale) oder nicht-leeres `-journal` → klarer Konflikt-Abbruch statt stillem Zugriff auf ein aktives Profil.
     - Kopiert `learnharness.db` (+ `learnharness.db-wal`, wenn vorhanden und nicht leer) in ein privates Temp-Verzeichnis in `os.tmpdir()` mit Vorher-/Nachher-SHA-256-Stabilitätsprüfung (synchronisiert gegen den Dateidomänen-Fingerprint für eine konsistente Quell-Generation).
     - Führt Zählung bzw. `VACUUM INTO ?` + `PRAGMA integrity_check` ausschließlich auf der **privaten Kopie** aus.
   - **Origin-/Redirect-Bindung & Server-Kompatibilität auf allen HTTP-Schritten:**
     - Vor dem Transfer prüft `local-migrate-v2.cjs` Session und Server-Erreichbarkeit (`GET /api/auth/session`); der neue Client überträgt Anhänge **niemals** vorab an `POST /api/attachments`, sondern ausschließlich im atomaren Multi-Part-Archiv (`archiveTransferId` → `POST /api/backups/import`), sodass inkompatible/abgebrochene Läufe 0 Waisen-Anhänge auf dem Server hinterlassen. *(Die dokumentierte Resteinschränkung gilt ausschließlich für bereits früher ausgelieferte v0.8-Binaries, die den Dry-Run umgehen; siehe `M0-07-T4`.)*
     - Alle HTTP-Schritte (Sessionprüfung, Part-Uploads `PUT /api/backups/import/library`, Finalisierung `POST /api/backups/import`, Cleanup `DELETE`) prüfen die Origin-Bindung strikt gegen `new URL(serverOrigin).origin`: Cloudflare-Access-Redirects bleiben gezielt als Session-Ablauf erkennbar; unerwartete Cross-Origin-Redirects werden abgebrochen (dabei beachten, dass Electron `net.fetch` bei `redirect: "manual"` `"Redirect was cancelled"` wirft — vgl. Kommentar in `electron/local-migrate.cjs:238` — daher kompatible Redirect-/Origin-Prüfung verwenden, die sowohl mit Node `fetch` als auch mit Electron `net.fetch` funktioniert und keinen Cross-Origin-Upload zulässt!).

## Betroffene Dateien
- `[MODIFY]` `electron/main.cjs`
- `[MODIFY]` `electron/local-migrate-v2.cjs`
- `[NEW]` `tests/m0-07-electron-wiring-and-shutdown.test.ts`

## Abhängigkeiten
- **Benötigt:** `M0-07-T1` (definiert `/api/health` `503`-Format und den Child-seitigen `lh:shutdown`-IPC-Vertrag).
- **Entsperrt:** `M0-07-T7`.

## TDD-Abnahmekriterien
1. **WAL-schonender Snapshot & Inspect:** Synthetische SQLite-Quelle mit bestätigtem, uncheckpointetem WAL-only-Commit → sowohl `inspectLocalDataDir()` als auch `migrateLocalDataToServer()` (Dry-Run & Apply) erfassen den WAL-Commit im Zähler/Snapshot, während Quell-`learnharness.db`, Quell-`-wal` und Quell-`-shm` (Größe + SHA-256) **bytegenau unverändert** bleiben.
2. **Quell-Lock-/Journal-Konflikt:** Vorhandene `.profile.lock` oder nicht-leeres `-journal` im Quellprofil wird sauber als Konflikt abgewiesen; parallele Änderung während der Kopie bricht ab.
3. **Origin- & Redirect-Schutz:** Ein `302`-Redirect auf eine fremde Origin bei Sessionprüfung, Part-Upload, Finalisierung oder Cleanup wird sofort abgebrochen (keine Daten/Cookies an Fremd-Origin); Cloudflare-Access-Redirect meldet weiterhin sauber Session-Ablauf.
4. **Main-Process-Verträge (`electron/main.cjs`):**
   - Genau **1** Bestätigungsdialog pro Apply (kein `dialog`-Passthrough an `migrateLocalDataToServer`), Abbruch bei Origin-/Sender-Wechsel nach Dialog.
   - `waitUntilUp()` pollt bei temporärem `503 { ok: false, retryable: true, code: "BOOT_IN_PROGRESS" }` weiter bis `200 { ok: true }` kommt, und bricht bei endgültigem `503 { ok: false, retryable: false, code: "PROFILE_LOCKED", lockPath }` sofort ohne unnötige Retries ab.
   - Geordneter Shutdown-Test mit echtem Node-Child-Prozess (`stdio: [..., "ipc"]`): `lh:shutdown` veranlasst den Child-Prozess, `learnharness.db` sauber zu schließen und `.profile.lock` zu entfernen, sodass ein zweiter Start sofort erfolgreich ist (und ein laufender Swap erst bis zur sicheren Grenze beendet wird).
5. **Verifikation:** `tests/m0-07-electron-wiring-and-shutdown.test.ts` + `tests/m0-06b-*` + `tests/m0-audit-desktop-transport-*` + `tests/m0-audit-local-migrate-*` grün, `npx tsc --noEmit` Exit 0, ESLint Exit 0.

## Grenzen
- Paketierter Windows-Electron-Build (`electron-builder` / NSIS / ExtraResources) und die finale Plattformabnahme (`5.4` paketiert) bleiben in **M0-08**.
- Keine Änderungen an Server-Routen oder SQLite-Stores, kein Push, kein Merge nach `main`.
