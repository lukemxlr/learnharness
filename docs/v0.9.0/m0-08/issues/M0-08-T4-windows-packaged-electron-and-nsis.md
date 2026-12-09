# M0-08-T4 — Paketiertes Windows-Electron (Audit `5.4`) & isolierte NSIS-Upgrade-Abnahme

- **Status:** **IN ABNAHME** auf `m0/m0-08-platform-acceptance` — automatisierte Build-/Smoke-/Packaging- und Audit-`5.4`-Szenario-Nachweise **PASS** auf `2dfd25c6` (2026-12-08); echte NSIS-Installation/Upgrade in isolierter Sandbox **PASS** (2026-12-09); visuelle GUI-Dialogabnahme noch ausstehend.
- **Abhängigkeiten:** `M0-08-T1` (kann parallel zu `M0-08-T3` laufen)
- **Plan-Referenz:** [`../m0-08-plan.md`](../m0-08-plan.md) · [`../../m0-audit/m0-code-review-report.md`](../../m0-audit/m0-code-review-report.md) (§5.4)

## Ziel

Vollständige Abnahme des paketierten Windows-x64-Electron-Builds (Audit-Pflichtbedingung `5.4`) sowohl im doppelt isolierten `dist/win-unpacked/LearnHarness.exe` als auch über eine **echte NSIS-Installation inklusive Upgrade von `v0.8.2`** in einer isolierten Testumgebung — ohne Berührung von `%APPDATA%\LearnHarness` oder `repo/data`.

## Erlaubte Dateien

- Keine geplanten Produktionscode-Änderungen (bei real aufgedecktem Packaging-/Electron-Defekt minimaler TDD-Fix).

## Verträge & Ablauf

1. **Automatisierte Windows-Build- & Packaging-Kette:**
   - Native-Renderer-Tests in Electrons Node (`ELECTRON_RUN_AS_NODE=1 NODE_ENV=test npx electron --import tsx --test tests/pdf-native-render.test.ts tests/pdf-ops.test.ts tests/svg-native-render.test.ts tests/browser-service.test.ts`).
   - `npm run build` (`NODE_OPTIONS="--max-old-space-size=4096"`) → `node scripts/smoke-provider-runtime.mjs` → `node scripts/build-server.mjs` → `node scripts/smoke-server.mjs --electron`.
   - `npx electron-builder --win --x64 --publish never` → `dist/win-unpacked/LearnHarness.exe` + `dist/LearnHarness-0.8.2-x64-setup.exe`.
   - Post-Package-Smokes:
     - `node scripts/smoke-provider-runtime.mjs --standalone dist/win-unpacked/resources/server/standalone`
     - `node scripts/smoke-provider-runtime.mjs --standalone dist/win-unpacked/resources/server/standalone --runtime dist/win-unpacked/LearnHarness.exe`
     - `node scripts/smoke-demo-runtime.mjs --standalone dist/win-unpacked/resources/server/standalone --runtime dist/win-unpacked/LearnHarness.exe --browser`
2. **Isolierte Live-Abnahme `dist/win-unpacked/LearnHarness.exe` (Audit `5.4`):**
   - **Doppelte Profil-Isolation:** `ELECTRON_RUN_AS_NODE` entfernt; Start mit `--user-data-dir=<temp>\ud` **und** `APPDATA=<temp>\roaming`, `LOCALAPPDATA=<temp>\local`. Vorher-/Nachher-Prüfung auf `%APPDATA%\LearnHarness` bestätigt 0 Änderungen.
   - **Szenario 1 (Lokal + Quit):** `--local` startet sauber, `/api/health` = `200 { ok: true }`, `learnharness.db` & `.profile.lock` vorhanden → reguläres Beenden → `.profile.lock` entfernt, 0 hängende Prozesse → Neustart sofort `200`.
   - **Szenario 2 (Remote-Migration v0.8.2-JSON):** Gegen isolierten Standalone-Server (`LH_REQUIRE_AUTH=1`): Abbruch im nativen Win32-Dialog (`Cancel`, genau 1 Dialog, 0 Mutationen) → Apply mit genau 1 Bestätigungsdialog → Prüfung Remote-DB, Datei-Hashes, Referenzen, `activity-index` und lokaler Sicherheitskopie.
   - **Szenario 3 (Remote-Migration v0.9-SQLite + WAL-only-Commit):** Uncheckpointed Commit in `learnharness.db-wal` → Apply (genau 1 Dialog) → Commit landet auf Server **und** Quell-`db`/`-wal`/`-shm` bleiben bytegenau unverändert; lokale Sicherheitskopie intakt.
   - **Szenario 4 (Fehlerfälle):** Session-Ablauf / Redirect → sauberer Abbruch; fehlgeschlagener Transfer → Zielprofil atomar unverändert, Quelle unverändert.
3. **Echte NSIS-Installation & Upgrade von `v0.8.2` (isolierte Testumgebung, Nutzer-Mitwirkung):**
   - In einer isolierten Windows-Testumgebung (z. B. Windows Sandbox / isolierte Test-VM / dedizierter Test-Benutzer ohne echte Lerndaten):
     1. Original-`v0.8.2`-NSIS-Installer installieren, synthetisches v0.8.2-Lokalprofil anlegen, sauber beenden.
     2. Neu erzeugten M0-08-NSIS-Installer darüber installieren (Upgrade).
     3. Starten → automatische v0.8.2→SQLite-Migration läuft sauber, alle Testdaten sichtbar, `/api/health` = `200 { ok: true }`, regulärer Quit entfernt `.profile.lock`, Neustart sofort `200`.

## Abnahmekriterien

- [x] Alle Build-, Packaging- und Post-Package-Smokes Exit 0.
- [x] Alle 4 Audit-`5.4`-Szenarien auf dem paketierten Windows-Build bestanden & protokolliert (`%APPDATA%\LearnHarness` nachweislich unberührt).
- [x] Echte NSIS-Installation + Upgrade von `v0.8.2` in isolierter Testumgebung bestanden & protokolliert.
- [ ] Visuelle GUI-Bestätigung: genau ein nativer `Confirm Local Data Migration`-Dialog (Cancel/Apply) und sichtbare migrierte Testdaten.
- [ ] Falls Code-Fixes nötig waren: TDD + interner `/code-review` + DeepSeek-Review **`GO`**.

## Automatisierter Nachweis (2026-12-08)

- **Geprüfter Code:** `2dfd25c6fe59a0b2ab4d1051b0a0053df086eead` (`fix(m0-08-t4): authenticate packaged health probe with desktop capability header`), aufbauend auf `781d5b05` (T3-Doku-HEAD). Keine weiteren Produktionscode-Änderungen.
- **Build-/Packaging-Kette (10/10 Schritte Exit 0):** Electron-Native-Renderer-Tests **33/33**; `npm run build`; `smoke-provider-runtime.mjs`; `build-server.mjs`; `smoke-server.mjs --electron`; `electron-builder --win --x64 --publish never`; drei Post-Package-Smokes (`--standalone`, `--runtime`, `--browser`); Packaging-Hygiene (`lh-bundle-meta.json = {storageEngine:"sqlite",dbSchemaVersion:1}`, keine Profil-DB/Secrets/Migrationsmarker im Standalone-Payload). Rohläufe/Summary: `artifacts/m0-08-t4/build-summary.json`, `build-01…10-*.log`.
- **Artefakte:** `dist/win-unpacked/LearnHarness.exe` **246.819.840 B / SHA-256 `c3ad40396c6c91c931771d94447fa106fe09cf791402c22b36b592884c7bb2c6`**; `dist/LearnHarness-0.8.2-x64-setup.exe` **177.619.210 B / SHA-256 `c75cf33241fa4b8a7fa3eee70d8b419004a988a604422da6ba8c94bb148fdc19`**; `latest.yml` version `0.8.2`.
- **Reproduzierter T4-Packaging-Defekt + TDD-Fix:** Im paketierten lokalen Modus startete das Kind mit `LH_DESKTOP_SERVER=1`; der bisherige `waitUntilUp()`-Health-Probe sendete keinen Desktop-Capability-Header und erhielt `HTTP 403` → fataler Startup-Fehler. Rot: `artifacts/m0-08-t4/tdd-t4-health-red.log` (1 Fail, `HTTP 403`); Fix in `electron/main.cjs` (Header `x-learnharness-desktop` nur bei gesetztem `desktopAPISecret`); Grün: `tdd-t4-health-green.log`, gesamte Datei `tdd-t4-electron-wiring-green.log` **22/22 Pass**.
- **Audit-`5.4`-Szenarien auf `dist/win-unpacked/LearnHarness.exe`:** `node artifacts/m0-08-t4/acceptance.mjs` → **85 Checks, 0 Fail, S1–S4 PASS**, echte Profile vor/nach identisch (`%APPDATA%\LearnHarness` `8cb688e2…`, 1064 Dateien; `repo/data` `d7f4532a…`, 171 Dateien). Details: `artifacts/m0-08-t4/acceptance-report.json` / `acceptance.log`.
  1. **S1 Lokal + Quit:** Health `200 {ok:true}`, `learnharness.db` + `.profile.lock`, regulärer Quit, Lock entfernt, 0 hängende Prozesse, sofortiger Neustart `200`, doppelte Lifecycle-Integrity `ok`.
  2. **S2 Remote v0.8.2-JSON:** Dry-run ohne Zielmutation/ohne Dialog; Cancel ohne Ziel-/Quellmutation; Apply mit **genau einem** kanonischen Warn-Dialog; Remote-DB (bestehender Chat erhalten + `chat_desk_v08`), Evidenz-Referenz `chatId`, Anhang-/Library-Bytes inkl. stabiler ID `lib_f_t4bio0001`, Graph-Knoten und Activity-Index; Local Safety Copy ohne Secrets/`search.db`.
  3. **S3 Remote v0.9-SQLite + WAL-only-Commit:** Quelle `db`/`-wal`/`-shm` (9 Dateien) byte-identisch nach Apply; Server-Commit von `chat_v09_wal` + Evidenz; Local Safety Copy als einzelne `learnharness.db` ohne WAL/SHM/Secrets.
  4. **S4 Fehlerpfade:** Session-Ablauf (`Please sign in…`), Cross-Origin-Redirect (`Server redirect was blocked…`) und abgebrochener Multipart-Transfer (`ERR_EMPTY_RESPONSE`) brechen sauber ab; Zielprofil atomar unverändert, Quelle unverändert, Local Safety Copy intakt.
- **Manuelle NSIS-Abnahme (ausstehend):** vorbereitet in `artifacts/m0-08-t4/manual/` (`m0-08-t4.wsb`, `run-nsis-silent.ps1`, `seed-v082-profile.ps1`, `verify-packaged-app.ps1`, `prepare-manual-gui.ps1`, `resume-nsis-acceptance.ps1`, `README-MANUAL-NSIS.md`). Der Runner erhält getrennte Pfade `manual-input\old\…` und `manual-input\new\…`, prüft **verbindlich** beide SHA-256-Werte (`090eab84…` alt, `c75cf332…` neu), verweigert identische Pfade/unbekannte Pakete und bricht vor jeder Installation ab. Die Sandbox mountet nur `manual-input` (die zwei Installer), `manual-runner` (vier Skripte inkl. Resume) und `manual-evidence` (writable); der Host-Desktop wird nicht gemountet. Die GUI-Abnahme läuft ausschließlich mit `--user-data-dir` + umgeleitetem `APPDATA`/`LOCALAPPDATA`/`TEMP` unter einem Temp-Root, prüft den isolierten `userData`/Remote-Window im App-Log und hasht `%APPDATA%\LearnHarness`/`repo/data` vor/nach (Abbruch bei Änderung). Isolations-Smoke ohne Migration: Exit 0, before==after.
- **Harness-Korrektur nach Sandbox-Fehlversuch (2026-12-08):** Der erste reale NSIS-Lauf brach in `Wait-AppHttp` ab, weil der Runner `/api/health` und `/api/chats` von außen ohne den per-Launch-Header `x-learnharness-desktop` probte; beide Builds antworten darauf **korrekt mit 403**. Die historische v0.8.2-Readiness nutzt laut `v0.8.2`-Quelle ihre Basis-URL (`waitUntilUp(url)`, nicht `/api/health`), ihre API bleibt capability-gated. **Kein Anwendungsdefekt, keine Abschwächung:** Der Runner startet beide Apps explizit mit `--local`, nutzt die trusted Main-Log-Zeile `server up:` (neue App: erst nach authentifiziertem `/api/health` 200; v0.8.2: Basis-URL-Readiness) und als Fallback öffentliches `GET /` 200; `/api` wird extern nicht mehr geprobt. App-Logs werden als `v082-main.log`/`m008-main.log`/`m008-restart-main.log` mitgesichert; `verify-packaged-app.ps1` meldet für lokale Builds entsprechend `trusted main log` statt eines erwartbaren 403. Evidenz des Fehlversuchs: `artifacts/m0-08-t4/manual-evidence/run-nsis-failure-20261208.log`; Harness-Gegenproben: `manual-harness-readiness-test.log`, `manual-verify-legacy-branch.log`, `manual-verify-new-branch.log`.
- **Zweiter realer NSIS-Lauf (2026-12-09):** v0.8.2-Installation/Readiness OK, M0-08-Upgrade OK, automatische SQLite-Migration OK (`verify-m008-running.txt`: `user_version 1`, `integrity_check=ok`, `chat_desk_v08` + `ev_desk_v08`), App sauber beendet (`server exited (code=0)`), `.profile.lock = False`. Danach stoppte der Runner vor `Invoke-Verify "upgraded after quit"`; `verify-m008-quit/restart/final` fehlten, keine `running verify script`-Zeile. App/DB/Lock gesund; Ursache ist der Evidenz-/Konsolen-I/O-Übergang zum gemappten Ordner nach dem langen Standby, nicht die Anwendung. **Kein Reinstall nötig:** `resume-nsis-acceptance.ps1` schloss Quit-/Restart-/Final-Verifikation ohne erneute Installation/Migration ab (lokales Workdir + Timeout-Kopie).
- **NSIS-Abnahme abgeschlossen (2026-12-09):** `resume-nsis.log` → **RESUME COMPLETED**; `verify-m008-quit.txt` (Lock false, DB-Integrity `ok`, Chat/Evidenz), `verify-m008-restart.txt` (Lock true, trusted `server up` 200, DB `ok`, 5 App-Prozesse), `verify-m008-final.txt` (Lock false, DB `ok`, keine Prozesse), `m008-restart-main.log` (`server exited (code=0)`), `resume-summary.txt` (`finalLockPresent: False`). Installierte Exe SHA-256 `c3ad4039…`, `lh-bundle-meta.json` sqlite/1, Profil `learnharness.db` 172.032 B, Chat `chat_desk_v08`, Evidenz `ev_desk_v08`; Local Safety/Pre-Upgrade 13 Dateien. Nicht blockierender Harness-Hinweis: `verify-m008-restart.err.log` enthält einen `Get-FileHash`-In-Use-Warnhinweis, weil die laufende App die DB hält; die DB-Abfrage/Integrität im Bericht ist `ok`, und `verify-packaged-app.ps1` behandelt diesen Fall inzwischen ohne Error-Rauschen.
- **Noch offen:** visuelle GUI-Dialogabnahme (genau ein native `Confirm Local Data Migration`-Dialog, Cancel/Apply, migrierte Daten), interner Zwei-Achsen-Review und unabhängiger DeepSeek-Read-only-Ticket-Review auf finalem Commit.
