# M0-08-T4 — Paketiertes Windows-Electron (Audit `5.4`) & isolierte NSIS-Upgrade-Abnahme

- **Status:** OFFEN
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

- [ ] Alle Build-, Packaging- und Post-Package-Smokes Exit 0.
- [ ] Alle 4 Audit-`5.4`-Szenarien auf dem paketierten Windows-Build bestanden & protokolliert (`%APPDATA%\LearnHarness` nachweislich unberührt).
- [ ] Echte NSIS-Installation + Upgrade von `v0.8.2` in isolierter Testumgebung bestanden & protokolliert.
- [ ] Falls Code-Fixes nötig waren: TDD + interner `/code-review` + DeepSeek-Review **`GO`**.
