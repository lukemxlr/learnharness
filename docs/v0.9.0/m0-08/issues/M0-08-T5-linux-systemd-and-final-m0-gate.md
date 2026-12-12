# M0-08-T5 — Echter Debian-13-Test-LXC/`systemd`-Nachweis, Paritäts-Volllauf & M0-Hard-Gate

- **Status:** **IN REVIEW auf `m0/m0-08-platform-acceptance`** — reale Debian-13.6-LXC-115/`systemd`-Abnahme (Node 26.14.0) **PASS**: v0.8.2-Baseline, SQLite-Migration/Upgrade, sauberer Stop/Start, `SIGKILL`/Stale-Lock/Offline-Recovery, Downgrade-Blockade und `SQLITE_PUBLISHED_ROLLBACK_BLOCKED` (2026-12-09); Windows-/Linux-Paritätsgates **PASS** (Windows-T11 21/21 mit unverändertem 450-MiB-Zweig; Linux-M0 **454 Tests/449 Pass/5 Skips**, T11 469.737.472 B < 600 MiB); T11-Budgetänderung Linux 600 MiB vom Nutzer genehmigt und 3/3 validiert; interner Zwei-Achsen-Review **GO (0 Blocker)**; DeepSeek-Erstreview **Standards GO / Spec NO-GO** (Doku-B1/B2, in `7ae7f854` behoben), DeepSeek-Re-Review **Standards GO / Spec GO (0 Blocker)**; kumulativer GPT-6.2-Sol-High-Review **NO-GO** (B1–B4 in `update-server.sh`), Fixes `80261494` + S1-Härtung `e5ca2159`; reale LXC-Gegenproben PASS; zweiter Frontier-Nachreview **NO-GO** (B1 optionale Glob-Muster, B2 Wiederanlauf, Doku §3.1), Fixes mit Regressionen 21/22 und realen LXC-Proben **PASS**; dritter Frontier-Nachreview **NO-GO** (B1-Manager/`%`, B2-Symlink, Vollsuite-Parität), Fixes mit Regressionen 23–25 und realen Proben **PASS**, Linux-Vollsuite **6.225/6.216/0/9** und M0 **454/449/5** PASS, Windows-Vollsuite **6.198/6.189/0/9** PASS; vierter Frontier-Nachreview **NO-GO** (B1-Glob/Environment-Roundtrip, Doku), B1 auf eine literale `EnvironmentFile=` begrenzt mit fail-closed für Glob/optional/Mehrfach/`Environment=`, reale Supported-/Unsupported-Proben PASS; B2 GO; B3/B4/S1/T11 unverändert. Gezielter GPT-6.2-Sol-High-Nachreview steht aus; **kein Merge/Push/M1**.
- **C1-Status (2026-12-11):** C1-Betriebsvertrag unabhängig bestätigt (GPT-6.2-Sol-High **GO** nach drei Korrekturen); Updater `1600ab2e…`, Vertragssuite **31/31**, reale LXC-115-Abnahme inkl. B1-/C1-Proben **PASS**; finaler Linux-M0 **460/455/0/5**, gezielt **40/40**, SIGTERM **2/2**; unabhängiger Implementierungsreview (DeepSeek Max) auf `79c771f3` **GO, akzeptiert**; kumulativer GPT-6.3-Astra-Abschlussreview ausstehend. Details im C1-Nachtrag unten.
- **Abhängigkeiten:** `M0-08-T1`, `M0-08-T2`, `M0-08-T3`, `M0-08-T4`
- **Plan-Referenz:** [`../m0-08-plan.md`](../m0-08-plan.md)

## Ziel

1. Reale `systemd`-Betriebs-, `SIGTERM`- und Upgrade-/Rollback-Abnahme auf einem **separaten Debian-13-Test-LXC** (Proxmox-Cluster; WSL2 mit `systemd=true` nur als Ausweichoption) — **niemals** auf dem produktiven Lern-LXC.
2. Plattformübergreifende Abschlussverifikation auf **exakt demselben finalen Commit-SHA** (Windows x64 + Linux x64 Docker Node 26), transparente Dokumentation plattformbedingt übersprungener Tests und ausstehender Release-Asset-Prüfungen.
3. Unabhängiger kumulativer Abschlussreview (**GPT 6.2 Sol High**) und — erst nach Nutzerfreigabe — Fast-Forward nach `main` sowie Abschluss des **M0 Hard Gates**.

## Konkreter Umfang

1. **Debian-13-Test-LXC / `systemd`-Abnahme (isoliert):**
   - `deploy/systemd/learnharness.service` (`Type=simple`, `Restart=on-failure`, `NoNewPrivileges=true`, `PrivateTmp=true`, `ProtectHome=true`, `ProtectSystem=strict`, `ReadWritePaths=/var/lib/learnharness`) mit Node 26 und isoliertem Test-Datenverzeichnis.
   - `systemctl start` → `/api/health` = `200 { ok: true }`, `learnharness.db` + `.profile.lock` unter `ReadWritePaths` ohne Hardening-Fehler (`EROFS`/`EACCES`).
   - Daten schreiben → `systemctl stop` (reales `systemd`-`SIGTERM`) → Exit `0`, `.profile.lock` entfernt → `systemctl start` → sofort `200 { ok: true }`, Daten erhalten.
   - `kill -9 <MainPID>` → Stale-Lock blockiert Neustart fail-closed (`503 retryable: false PROFILE_LOCKED` mit exaktem `lockPath`) → Offline-Freigabe nach `docs/setup-and-operation.md` §6.4 → `systemctl start` → sofort `200 { ok: true }`.
   - Realer `scripts/update-server.sh`-Lauf gegen die `systemd`-Unit (Upgrade `v0.8.2 legacy-json → M0-08 sqlite`, Downgrade-Blockade, Fail-Closed-Rollback-Blockade nach veröffentlichter `learnharness.db`).
2. **Paritäts-Volllauf auf demselben finalen Commit-SHA:**
   - **Windows x64:** `npm test`, alle `tests/m0-*.test.ts`, `npx tsc --noEmit`, `npm run lint`, `graphify update .`, `smoke-server.mjs --electron`.
   - **Linux x64 (Docker `node:26-bookworm`):** `npm test` (inkl. aller 9 Windows-POSIX-Skips), alle `tests/m0-*.test.ts`, `m0-08-update-server-contract`, `m0-08-standalone-sigterm`, `npm run typecheck`, `npm run lint`, `npm run build` + `smoke-server.mjs --isolated`.
3. **Transparente Restdokumentation im Checkpoint:**
   - Exakte Auflistung der auf Windows übersprungenen POSIX-Tests (grün auf Linux) und der auf Linux übersprungenen Windows-Tests (grün auf Windows).
   - Exakte Auflistung ausstehender Post-M5-Release-Asset-Prüfungen (macOS ARM64 DMG, Linux AppImage/`.deb`, GitHub Draft Release `verify-release.ts` auf Tag `v0.9.0`, CI-Matrix nach späterer Push-Freigabe).
4. **Abschlussreview & Integration:**
   - Kumulativer unabhängiger **GPT-6.2-Sol-High-Review** auf `main..<finaler Commit von m0/m0-08-platform-acceptance>`.
   - Erst nach `GO` und expliziter Nutzerfreigabe: Fast-Forward nach `main`, Vollverifikation auf `main`, Update von `docs/v0.9.0/M0-08-CHECKPOINT.md`, `docs/v0.9.0/STATUS.md` und `docs/v0.9.0/m0-audit/REVIEWS.md`. Kein `git push`, kein Start von `M1`.

## Abnahmekriterien

- [x] Debian-13-Test-LXC/`systemd`-Abnahme vollständig bestanden & protokolliert.
- [x] Windows x64 und Linux x64 (Node 26) auf **exakt demselben finalen Code-Stand** (`e5ca2159`; Teststand inkl. genehmigter T11-Budgetänderung) grün verifiziert.
- [x] Plattform-Skips und ausstehende Release-Asset-Prüfungen vollständig und ehrlich dokumentiert.
- [ ] Kumulatives externes GPT-6.2-Sol-High-**`GO`** auf exakt den finalen Commit.
- [ ] Nach Nutzerfreigabe: Fast-Forward nach `main` + Abschlussdoku; M0 Hard Gate abgeschlossen.

## Reale Debian-13-LXC/`systemd`-Abnahme (2026-12-09)

**Umgebung:** Ausschließlich der dedizierte Test-LXC **115** (`learnharness-m0-test`, `192.168.178.43`), Debian **13.6** x86_64, `systemd` 257 als PID 1, `systemd-detect-virt --container = lxc`, 4 GiB RAM, 20 GiB Disk; Node.js **v26.14.0** unter `/usr/bin/node`; exakte unveränderte Unit [`deploy/systemd/learnharness.service`](../../../../deploy/systemd/learnharness.service) (SHA-256 `4aab290169e1731724e1018c1e6c429adee93d99d25dfb4db3c8338fbb73ff84`), Test-Env `PORT=3000`, `LH_REQUIRE_AUTH=0`, keine Desktop-Capability/Provider-Secrets. Evidenz: `artifacts/m0-08-t5/lxc-evidence/lh-t5/` (Archiv nach den B1-Supported-/Unsupported-Proben SHA-256 `710479440f96e77795d12db48fdb9206493a620626fac71aea0a39c697351760`, 34.673 B, 115 Dateien; vorherige Stände `41a3c12c…`/33.661 B und `947a1056…`/32.705 B); Runbook: [`../T5-lxc-acceptance-runbook.md`](../T5-lxc-acceptance-runbook.md).

**Baseline & Artefakte:**
- Offizielles v0.8.2-Linux-Standalone: SHA-256 `1385785c36207d225559175a755597d28eae66d56a9ae08a51573572c576885a`, 67.176.761 B; kein `lh-bundle-meta.json`.
- M0-08-Testbundle (Linux x64, Node 26, Code-Stand `2dfd25c6` / Build-HEAD `35d80be4`): SHA-256 `89fc3dc919c9020297897c88a6b71779788d48f3fc3f5eeb9dc6a21d731607c5`, 67.156.373 B; `lh-bundle-meta.json = {storageEngine:"sqlite",dbSchemaVersion:1}`, `package.json.version = 0.8.2`.
- Negativkontrolle für den Rollback-Test (nur `503 retryable:false`, **nicht releasefähig**): SHA-256 `39d19c3f8659bee01419669b120d55099c9906a38ebd9249e9de8e83a6fd5784`.
- `scripts/update-server.sh` unverändert: SHA-256 `8c35189382848dd56fdd44cdf058f2fa3acdd70abad40251ba057f63ed576658`.

**Nachweise je Phase:**
1. **v0.8.2-Baseline (legacy-json):** Health `200 {"ok":true}`; Chat `chat_mxh9bp0a_328e6744`, Goal `goal_mxh9bp23_9454a1`, Competency `comp_systems_m0-08-t5-legacy-competency_205a25` angelegt; Daten als `chats/*.json`, `goals/*.json`, `learner/competencies.json`; **keine** `learnharness.db`. `systemctl stop` beendet v0.8.2 erwartungsgemäß mit `ExecMainStatus=143` (Legacy-Bundle ohne M0-08-Drain), `systemctl start` → Health `200`, Daten erhalten; kein `.profile.lock` (v0.8.2). Evidenz: `v082-*`.
2. **Upgrade v0.8.2 legacy-json → M0-08 sqlite:** Unveränderter `update-server.sh v0.8.2` mit lokalem Download-Shim (nur Transport; SHA-256 erzwungen). Exit `0`; `Staged bundle: 0.8.2 (capability=sqlite, dbSchema=1)`; Health `200`; DB `PRAGMA user_version=1`, `integrity_check=ok`, 13 Tabellen; `chats=1`, `chat_messages=1`, `goals=1`, `competencies=1`; Legacy-JSON-Hashes aller drei Dateien **OK**; `standalone.prev` entfernt; `.profile.lock` vorhanden. Evidenz: `upgrade.log`, `db-upgrade.txt`, `post-upgrade-json-check.log`.
3. **M0-08 `systemd`-Stop/Start:** `systemctl stop` → `inactive/dead`, `Result=success`, `ExecMainStatus=0`, `.profile.lock` entfernt; DB-Kopie `user_version=1`/`integrity_check=ok`. `systemctl start` → Health `200`, Chat/Goal/Competency erhalten, Lock wieder vorhanden. Evidenz: `stop.state`, `stop.journal`, `db-after-stop.txt`, `restart.*`.
4. **`SIGKILL`/Stale-Lock/Offline-Recovery:** `kill -9` des MainPID; systemd startet neu (`NRestarts=1`); Health `503 {"ok":false,"retryable":false,"code":"PROFILE_LOCKED"}`, `lockPath=/var/lib/learnharness/data/.profile.lock`. Nach `systemctl stop` keine Prozesse/Timer/Cron-Reste; ausschließlich der bestätigte Lock nach §6.4 entfernt; Start → Health `200`, `integrity_check=ok`, `foreign_key_check=[]`, Daten erhalten. Härtungswerte der Unit: `NoNewPrivileges=yes`, `PrivateTmp=yes`, `ProtectHome=yes`, `ProtectSystem=strict`, `ReadWritePaths=/var/lib/learnharness`, `StateDirectory=learnharness`; keine `EROFS`/`EACCES`-Fehler. Evidenz: `sigkill.*`, `profile-locked.json`, `hardening.state`, `recovery.*`.
5. **Downgrade-Blockade:** Auf dem SQLite-Profil mit aktivem Dienst `update-server.sh v0.8.2` gegen das offizielle Legacy-Bundle → Exit `1`, `SQLITE_DOWNGRADE_BLOCKED` mit Markern `[.profile.lock, learnharness.db, learnharness.db-shm, learnharness.db-wal]`; Dienst blieb `active/running`, Health `200`; Standalone-/DB-Zustand unverändert. Evidenz: `downgrade-block.log`, `downgrade-block-exit.txt`, `downgrade-before/after-*`.
6. **Fehlgeschlagenes Upgrade / Rollback-Blockade:** Legacy-v0.8.2 als Vorgänger, SQLite-DB veröffentlicht; Negativkontroll-Bundle startet und liefert `503 retryable:false` (`T5_NEGATIVE_CONTROL`). `update-server.sh` → Exit `1`, `SQLITE_PUBLISHED_ROLLBACK_BLOCKED` mit Marker `[learnharness.db]`; Dienst bleibt `inactive/dead` (`ExecMainStatus=15` durch Stopp), `standalone.prev` unangetastet (v0.8.2, kein Meta), `standalone` bleibt Negativkontrolle; DB `user_version=1`/`integrity_check=ok`, `chats=1`, `goals=1`. Evidenz: `rollback-block.log`, `rollback-block-exit.txt`, `rollback-post.state`, `rollback-install-root.txt`, `db-after-rollback-block.txt`.

## Windows-x64-Paritätsgates (Code-Stand `e5ca2159`, Build-HEAD `35d80be4`, 2026-12-10)

- **Umgebung:** Windows x64, Node **v24.22.1** (Projekt-/Electron-Baseline), npm 11.19.1, `NODE_OPTIONS=--max-old-space-size=4096`; die im Ticket genannte Node-26-Vorgabe gilt für den Linux-Docker-Lauf.
- **Vollständiges `npm test` (finaler Stand 2026-12-11):** **6.198 Tests / 877 Suites, 6.189 Pass, 0 Fail, 0 Cancelled, 9 test-level Skips, Exit 0** (Dauer 2.099.130,119 ms; T11 365.793.280 B < 450 MiB). Log: `artifacts/m0-08-t5/windows-full-test-final.log`.
- **Alle `tests/m0-*.test.ts` (Windows):** **427 Tests / 106 Suites, 427 Pass, 0 Fail, 0 test-level Skips, Exit 0** (Dauer 1.076.581 ms). **Zusätzlich werden 2 POSIX-only Suiten vollständig übersprungen: `m0-08-update-server-contract` (25 Tests) und `m0-08-standalone-sigterm` (2 Tests) = 27 Tests.** Die Linux-M0-Suite umfasst daher **454 Tests = 427 + 27**. Log: `windows-m0-suite.log`.
- **T11-Gegenprobe auf finalem Teststand (2026-12-10):** `m0-audit-desktop-transport-3-5-3-10` **21/21 Pass, 0 Fail** (88,7 s) mit `serverPeakRss=358.731.776 B`, `serverRssLimit=471.859.200 B` (450 MiB), `platform=win32`; `npx tsc --noEmit` Exit 0, `npm run lint` Exit 0 (0 Fehler, 1 vorbestehende Warnung). Die Windows-Vollsuite- und M0-Zahlen bleiben gültig: Die Änderung lockert ausschließlich den Linux-Zweig; der Windows-Zweig behält 450 MiB und ist unverändert. Logs: `diagnosis/windows-t11-validation.log`, `diagnosis/windows-typecheck-final.log`, `diagnosis/windows-lint-final.log`.
- **Statische Gates:** `npx tsc --noEmit` Exit 0; `npm run lint` Exit 0 (0 Fehler, 1 vorbestehende Warnung `tests/source-name-ui.test.tsx:27`); `graphify update .` Exit 0 (13.627 Nodes / 41.984 Edges / 357 Communities); `node --check electron/local-migrate-v2.cjs` Exit 0; `git diff --check 2dfd25c6..HEAD` Exit 0.
- **Paketierter Smoke (`smoke-server.mjs --electron`):** Der erste Aufruf direkt nach der M0-Suite scheiterte an fehlendem `.next/standalone/lh-bundle-meta.json`, weil der T7-Test `.next` neu gebaut, aber nicht erneut kuratiert hatte (Harness-Reihenfolge, **kein App-Defekt**). Nach `node scripts/build-server.mjs` → `node scripts/smoke-server.mjs --electron` **Exit 0**: Electron-Node-Boot, `/`/`/api/health` 200, SQLite-DB, Graph/Models/Settings/Plugins, Core-/External-Plugin-Smoke PASS. Logs: `windows-smoke-electron.log` (Fehlversuch), `windows-curate-before-smoke.log`, `windows-smoke-electron-retry.log` (PASS).
- **Windows-Skips:** **9 test-level Skips** = 8 POSIX-Tests (1× `atomic-write`-Dateimodus, 5× POSIX-CLI-Version-/`PATH`, 2× POSIX-Prozessgruppen-Signale) + 1 Windows-spezifischer IPC-Abbruch-Timing-Test. Die 8 POSIX-Fälle sind auf Linux real grün (T3/T5-Linux-Gates). **Separat: 2 suite-level POSIX-only Skips** (`m0-08-update-server-contract` 25 Tests, `m0-08-standalone-sigterm` 2 Tests = 27 Tests; beide auf Linux real grün). Die Windows-M0-Angabe „0 Skips“ bezieht sich ausschließlich auf test-level Skips; die 27 Tests der beiden Suiten wurden unter Windows nicht ausgeführt.

## Linux-x64-Docker-Paritätsgates (Code-Stand `e5ca2159`, Build-HEAD `35d80be4`, 2026-12-10)

- **Umgebung:** Docker `learnharness-test:node26-chrome` (Basis `node:26-bookworm` + Debian-`chromium`; Debian 12, x86_64), Node **v26.13.1**, npm 11.20.0, `CHROME_PATH=/usr/bin/chromium`; native Arbeitskopie aus `git ls-files` (kein tmpfs, keine Profile/Secrets). Container-Git meldet auf dem Windows-Bind-Mount CRLF-bedingt `M`-Einträge; die native Testkopie wird über `git ls-files` erzeugt, und alle fünf Quell-Hashes sind vor/nach byte-identisch (`linux-source-before/after-tests.log`).
- **Harness-Hinweis:** Das Basis-Testimage enthält keinen Browser; die Demo-Tests benötigen eine echte Render-Engine. Ein erster Vollauf scheiterte deshalb in `demos.test.tsx` (Harness, kein App-Defekt). Ein früherer Vollauf hatte einen T11-RSS-Ausreißer (471,96 MB > damaligem 450-MiB-Budget). Die anschließende Diagnose (10 isolierte Läufe, siehe unten) belegte keine Regression, sondern Runtime-/GC-Variabilität bei einem Limit auf dem Median; der Nutzer hat die bewusste Linux-Budgetanpassung auf 600 MiB genehmigt. Der finale Lauf nutzt das Chrome-Image mit dieser plattformspezifischen Grenze; alle funktionalen Verträge bleiben unverändert.
- **Vollständiger Suite-Lauf (finaler Stand 2026-12-11):** **6.225 Tests / 877 Suites, 6.216 Pass, 0 Fail, 0 Cancelled, 9 Windows-only-Skips, Exit 0** (Dauer 3.948.532,160 ms), serielle Dateiausführung `--test-concurrency=1` mit Node-Default-Heap; der frühere 6.220er-Lauf vor den fünf T2-Regressionen bestand ebenfalls. Log: `artifacts/m0-08-t5/linux-finalserial-full.log`.
- **Alle `tests/m0-*.test.ts` (Linux, finaler Teststand 2026-12-11):** **454 Tests / 106 Suites, 449 Pass, 0 Fail, 0 Cancelled, 5 Windows-only-Skips, Exit 0** (Dauer 1.288.739,421874 ms). **454 = 427 Windows-M0-Tests + 27 Tests der zwei unter Windows übersprungenen POSIX-only Suiten** (`m0-08-update-server-contract` 25, `m0-08-standalone-sigterm` 2). T11: `serverPeakRss=469.737.472 B`, `serverRssLimit=629.145.600 B`, `platform=linux`. Log: `artifacts/m0-08-t5/linux-m0final-m0.log`.
- **SIGTERM-/Vertragstests (final):** `m0-08-standalone-sigterm` **2/2 Pass** (SIGTERM-Barriere, 503, Exit 0, Lock/Freigabe, Restart/Commit); gezielte Suite `m0-08-update-server-contract`/`bounded-form-data`/`plugin-authoring-bundle` **34/34 Pass, 0 Fail, 0 Skips** (inkl. der neuen B1/B2-Regressionen 21/22). Logs: `linux-m0final-runner-fixture.log`, `linux-m0final-targeted.log`.
- **Statische/Build-Gates (final):** `npm run typecheck` Exit 0; `npm run lint` Exit 0 (0 Fehler, 1 vorbestehende Warnung); `build-server.mjs` + `smoke-provider-runtime` + `build-server.mjs` + `smoke-server.mjs --isolated` **PASS** (auch nach der Testsuite erneut PASS); Quell-Hashes vor==nach (`linux-m0final-source-before/after.log`). Logs: `linux-m0final-typecheck.log`, `linux-m0final-lint.log`, `linux-m0final-curate*.log`, `linux-m0final-provider-after.log`, `linux-m0final-smoke-after.log`.
- **Linux-Skips (9, Windows-spezifisch):** 1 Atomic-Rename, 1 FileShare.None, 4 Read-Lock (2 Transporte × 2 Arten), 2 Case-Alias, 1 Drive/UNC; die Windows-Gegenstücke liefen im finalen Windows-Gleich-SHA-Vollauf grün.

## Frontier-Review-Blocker B1–B4 (2026-12-10)

Der kumulative GPT-6.2-Sol-High-Review auf `2e72915a` war **NO-GO** mit vier `update-server.sh`-Blockern. Reproduktion und TDD-Fixes auf Code-Commit `80261494`; S1-Härtung (Probe als Dienstbenutzer) in `e5ca2159`. Die Vertragstests umfassen jetzt **20/20 Pass**:

- **B1 — systemd-EnvironmentFile-Parsing:** Der Updater parst EnvironmentFiles nicht mehr selbst, sondern lässt **systemd selbst** die effektive Umgebung über `systemd-run --property=EnvironmentFile=… /usr/bin/env -0` auflösen. Damit gelten systemd-Escapes (z. B. `My\ Profile` → `My Profile`), Reihenfolge, `ignore_errors` und `UnsetEnvironment` exakt. Reale LXC-Gegenprobe **PASS**: `Effective LH_DATA_DIR: /tmp/lh env probe`, danach `SQLITE_DOWNGRADE_BLOCKED` (Exit 1); Log `b1-real-probe.log`. Die Probe läuft mit `--uid=<Dienstbenutzer>`; das Env-Template ist strikt root-owned. Finaler Updater-SHA-256: `b32df698a1ece6b280dc54986ca11563bd3a0d189fc2b1c619d7f41354da0129`.
- **B2 — Race zwischen Vorprüfung und Swap:** Nach `stop_service_and_verify` und **vor** dem Verzeichnistausch wird die Ziel-Kompatibilität erneut geprüft. erscheint `learnharness.db` erst beim Stoppen, wird der Tausch abgebrochen; ein noch kompatibler SQLite-Dienst wird neu gestartet. Reale LXC-Gegenprobe **PASS**: `ExecStop` erzeugt DB → Exit 1, aktuelles SQLite-Bundle bleibt, `standalone.prev` fehlt, Dienst wieder `active`; Log `b2-real-probe.log`.
- **B3 — unverifizierter Dienststopp:** `is-active`-Fehler (alles außer 0/3), `show MainPID`-Fehler sowie leere/ungültige MainPID-Werte führen jetzt immer fail-closed zum Abbruch, auch wenn `systemctl stop` Exit 0 lieferte. Regressionen 15/16 decken `is-active`-Fehler und ungültige MainPID ab.
- **B4 — Temp-Kopie bei Schema-Prüffehlern:** Der private `lh-schema-probe-*`-Ordner wird vor dem fail-closed Exit entfernt. Reale LXC-Gegenprobe **PASS**: korrupte DB + nichtleeres WAL → `SQLITE_SCHEMA_UNREADABLE`, keine Temp-Reste; Log `b4-real-probe.log`.
- **T5-Re-Abnahme mit neuem Updater (2026-12-10):** v0.8.2-Baseline, Upgrade → M0-08 sqlite (`user_version=1`, `integrity_check=ok`, Chats/Goals/Competencies migriert), M0-08-Stop/Start, `SIGKILL`/`PROFILE_LOCKED`/Offline-Recovery, Downgrade-Blockade und `SQLITE_PUBLISHED_ROLLBACK_BLOCKED` erneut **PASS**. Evidenz: `artifacts/m0-08-t5/lxc-evidence.tar.gz`, SHA-256 `947a10564dd491778728be3a7734c1986953b8a1e52e88802d403de11aae6b44`, 32.705 B.

### Frontier-Nachreview 2 — B1/B2-Nachfixes (2026-12-10)

Der zweite Frontier-Review auf `0f56d196` war **NO-GO** mit B1 (optionale `EnvironmentFile`-Glob-Muster), B2 (Wiederanlauf des bisherigen Bundles ohne Schema-/Profilprüfung) und einem Doku-Widerspruch (§3.1: 12+2/441 statt 20+2/449). B3, B4, S1 und die T11-Budgetänderung wurden bestätigt und nicht erneut aufgerollt.

- **B1:** Der Resolver prüft optionale/Glob-Specs nicht mehr mit `fs.existsSync()` als literalen Pfad, sondern übergibt sie unverändert an die systemd-Probe (optionales `-` bleibt erhalten, Glob-Expansion macht systemd); nur ein fehlender literaler Pflichtpfad wird früh fail-closed abgelehnt. Regression **Test 21**. Reale LXC-Probe **PASS**: `EnvironmentFile=-/tmp/lh-b1-glob-conf.d/*.conf` → `Effective LH_DATA_DIR: /tmp/lh-b1-glob-real` → `SQLITE_DOWNGRADE_BLOCKED`, Dienst/Bundle unverändert; Log `b1-glob-real-probe.log`.
- **B2:** `inspect_data_dir_compat` kennt jetzt `mode=current` (`SQLITE_SCHEMA_CURRENT_INCOMPATIBLE` / `CURRENT_DATA_DIR_UNREADABLE`); vor jedem `systemctl start` nach dem Post-Stop-Abbruch wird das bisherige Bundle gegen die veröffentlichte DB geprüft. Regression **Test 22**. Reale LXC-Probe **PASS**: `ExecStop` setzt `user_version=2`, aktuelles Bundle unterstützt Schema 1 → `SQLITE_SCHEMA_CURRENT_INCOMPATIBLE`, Dienst bleibt `inactive`, kein Swap; Log `b2-schema-real-probe.log`.
- **Doku:** Checkpoint §3.1 korrigiert auf **25 T2- + 2 SIGTERM-Tests = 27** und **Linux-M0 454 = 427 + 27**.
- **Updater/Evidenz:** `scripts/update-server.sh` SHA-256 `a2e9ed822e09938468df5336d4b9cb4740037d287680c3321c1d7b51c620b4fe`; Vertragssuite **22/22 Pass**; Evidenzarchiv `artifacts/m0-08-t5/lxc-evidence.tar.gz`, SHA-256 `53d9d2592b77456179b40621c1dc783caea76d3759835c15d25b09f7594b4c22`, 32.033 B, 103 Dateien.

### Frontier-Nachreview 3 — B1-Manager/`%` und B2-Symlink (2026-12-11)

Der dritte Frontier-Review auf `d1adc939` war **NO-GO** mit B1 (Manager-`DefaultEnvironment=` vs. Unit-`Environment=`, literalem `%` im Glob-Pfad), B2 (defekter `learnharness.db`-Symlink) und dem offenen Vollsuite-Paritätsgate. B3, B4, S1 und die T11-Budgetänderung wurden erneut bestätigt.

- **B1:** Das Unit-`Environment=` wird in die systemd-Probe übernommen; `%` wird im `systemd-run`-Pfad nicht mehr verdoppelt; nicht auflösbare Globs werden nach einem systemd-Fehlversuch lokal expandiert und als literale Dateien erneut durch systemd geparst. Regressionen **23/24/25**; reale LXC-Proben **PASS**: Manager-Env → `Effective LH_DATA_DIR: /tmp/lh-b1-manager-real` → `SQLITE_DOWNGRADE_BLOCKED`; `%`-Glob → `Effective LH_DATA_DIR: /tmp/lh-b1-percent-real` → `SQLITE_DOWNGRADE_BLOCKED`; Logs `b1-manager-real-probe.log`, `b1-percent-real-probe.log`.
- **B2:** `inspect_data_dir_compat` erkennt jeden `learnharness.db`-Eintrag per `lstatSync`; ein defekter Symlink endet fail-closed (`SQLITE_SCHEMA_UNREADABLE`), der Dienst bleibt `inactive`. Regression **23**; reale LXC-Probe **PASS** (`b2-symlink-real-probe.log`).
- **Updater/Evidenz:** SHA-256 `5d7417ca939854deb68ddb241090fc3c91511daec45b0e045020274aaa4e4c6b`; Vertragssuite **25/25 Pass**; Evidenzarchiv `artifacts/m0-08-t5/lxc-evidence.tar.gz`, SHA-256 `41a3c12c6ced4b55ebb81ff0c79de66d4d3238577b954de867701230ebab02ff`, 33.661 B, 110 Dateien.
- **Vollsuite-Paritätsgate:** Linux-Vollsuite **6.225/6.216/0/9** und M0 **454/449/5**, Windows-Vollsuite **6.198/6.189/0/9** — alle auf `28d89d07` **PASS**.

### Frontier-Nachreview 4 — B1 auf unterstützte systemd-Konfiguration begrenzt (2026-12-11)

Der vierte Review auf `39bfd909` war **NO-GO** (Glob-Reihenfolge/-zeichen, `Environment=`-Roundtrip, Doku-Status). Auf Nutzerentscheidung wird B1 auf einen klar auflösbaren systemd-Unterbau begrenzt:

- **Unterstützt:** genau eine verpflichtende, literale `EnvironmentFile=` mit sicherem absoluten Pfad (Buchstaben, Ziffern, `.`, `_`, `/`, `-`); die Datei definiert `LH_DATA_DIR` (`PORT` optional). Die Werte werden von systemd via `systemd-run --uid=… --property=EnvironmentFile=<literal path> /usr/bin/env -0` aufgelöst.
- **Fail-closed (`SYSTEMD_ENV_UNSUPPORTED`):** mehrere `EnvironmentFile=`-Einträge, Globs, optionales `-`, Pfade mit Leerzeichen/`%`/Quotes/Glob-Zeichen sowie `Environment=`/`UnsetEnvironment=` für `LH_DATA_DIR`/`PORT`. Abbruch **vor** Download, Dienststopp und Swap mit verständlicher Diagnose.
- **Reale Proben:** `b1-supported-real-probe.log` **PASS** (Manager-`DefaultEnvironment`-Decoy, Leerzeichen im Wert, eine literale Datei); `b1-unsupported-real-probe.log` **PASS** (optionaler Glob und `Environment=LH_DATA_DIR` → `SYSTEMD_ENV_UNSUPPORTED`, Dienst aktiv, kein Download/Stop).
- **TDD:** Vertragssuite **25/25**; Tests 2/3/21/24/25 an den unterstützten Umfang angepasst.
- **Updater/Evidenz:** `dca3f9a7ca9da64de429f7bfbb65a4a1b61912ca3de3af0005f91a12d4e8f2bc`; Evidenzarchiv `710479440f96e77795d12db48fdb9206493a620626fac71aea0a39c697351760`, 34.673 B, 115 Dateien.
- **Unverändert:** B2 **GO**; B3, B4, S1 und T11-Budget bestätigt.
- **Linux-M0-Rerun:** 454/449/5 **PASS**, T11 469.737.472 B < 600 MiB. **Doku abgeschlossen; offen:** gezielter Frontier-Nachreview. **Kein Merge/Push/M1.**

### Frontier-Nachreview 5 — B1-Pfadidentität (2026-12-11)

Der fünfte Review auf `91424045` war **NO-GO**: `EnvironmentFiles` wurde shell-zerlegt (Quotes konnten einen anderen sicheren Pfad erzeugen), die Probe konnte `LH_DATA_DIR` aus einem Manager-`DefaultEnvironment` beziehen, und ein `..`-Pfad konnte von `path.resolve` abweichen; zusätzlich Doku-SHA-Zuordnung. B2 blieb **GO**, B3/B4/S1/T11 bestätigt.

- **Literal-Pfad:** `EnvironmentFiles` wird als unveränderter `systemctl show`-Pfad plus separates `(ignore_errors=...)`-Flag geparst; Quotes/Backslashes/Leerzeichen bleiben sichtbar und werden vor der Probe fail-closed abgelehnt.
- **Herkunft:** Die Probe setzt `Environment=LH_DATA_DIR=`/`PORT=` im transienten Kontext und nimmt die Werte aus der Pflichtdatei; fehlt `LH_DATA_DIR` in der Datei, bricht der Updater ab, statt einen Manager-Default zu akzeptieren.
- **Pfadidentität:** `LH_DATA_DIR` muss kanonisch sein (keine `.`/`..`-Segmente), passend zu `path.resolve` in LearnHarness; `..`-Pfade werden vor Stop/Swap abgelehnt.
- **TDD:** Vertragssuite **25/25**; Tests 24/25 um fehlende Datei, Manager-Default, `..`-Pfad und literale Quote-Pfade erweitert. Reale LXC-Fälle A–D (Glob, `Environment=`, fehlendes `LH_DATA_DIR` + Manager-Default, `..`-Pfad) **PASS**, jeweils vor Download/Stop.
- **Updater/Evidenz:** `0c5f457068da163ba309fefa6ab7c76ba61ed4d4e198cee90b2d18621034df34`; Evidenzarchiv `94c5e1f23cdfc52b65dd4b689529074256dc0c9f10dcdf3bf9e98e2e42081e20`, 35.171 B, 116 Dateien.
- **Finaler M0-Rerun:** `8d928c70`, 454/449/5, T11 467.144.704 B < 600 MiB; SHA-Zuordnung in Checkpoint §2. **Offen:** gezielter Frontier-Nachreview. **Kein Merge/Push/M1.**

### Frontier-Nachreview 6 — Mount-Namespace, Pflicht-PORT und T7 (2026-12-11)

Der sechste Review auf `b80d7770` war **NO-GO**: dienstspezifische Mount-Namespaces (`BindPaths=` u. a.) konnten ein anderes Profil einblenden; ein fehlendes `PORT` in der Pflichtdatei konnte vom Manager-`DefaultEnvironment` abweichen; die Doku-SHA-/Archiv-Zuordnung war noch nicht eindeutig. B2 blieb **GO**, B3/B4/S1/T11 bestätigt.

- **Mount-Namespace:** `BindPaths=`, `BindReadOnlyPaths=`, `RootImage=`, nicht-`/` `RootDirectory=`, `MountImages=`, `ExtensionImages=`, `TemporaryFileSystem=` sowie `PrivateTmp=`/`ProtectHome=`-Kollisionen mit dem Profilpfad werden vor Download/Stop/Swap abgelehnt.
- **PORT:** Die Pflichtdatei muss `LH_DATA_DIR` **und** einen numerischen `PORT` definieren; ein Manager-`PORT` wird nicht inferiert.
- **TDD:** Vertragssuite **25/25**; Tests 24/25 um fehlendes `PORT`, `BindPaths` und `TemporaryFileSystem` erweitert. Reale LXC-Fälle A–F **PASS**.
- **T7-Flake:** Ein M0-Lauf zeigte 50,63 MiB (Schwelle 48,07); isoliert 4/4 PASS (5,5–8,4 MiB), Vollsuite 3,78 MiB, finaler M0 2,68 MiB. Kein Limit-/Testfix.
- **Finaler M0-Rerun `bb6fc1b9`:** 454/449/5, 1.288.739,421874 ms, T11 469.737.472 B < 600 MiB, T7 2,68 MiB; gezielt 34/34, SIGTERM 2/2, Gates/Hashes PASS.
- **Updater/Evidenz:** `0ef780f4ccd67850d118ab48d47e7f3d3f8a4c8c5919a704867ccde998a8824d`; Evidenzarchiv `fc58535bd093e6d2f50aec5bae1daac67f6c85db3ffb08465e36659eee6c7779`, 35.535 B, 117 Dateien.
- **Offen:** gezielter Frontier-Nachreview. **Kein Merge/Push/M1.**

## T11-RSS-Budget für Linux/Node 26 (genehmigt 2026-12-10)

**Ausgangslage:** Der T11-Server-Peak-RSS (`~100 MiB`-Profil über echtes TCP) war unter Linux/Node 26 nicht stabil. Der grüne Volllauf lag mit 469.942.272 B (448,2 MiB) nur 1,83 MiB unter dem 450-MiB-Limit; weitere Läufe lagen bei 471.961.600 B (0,10 MiB über), 486.944.768 B, 495.095.808 B und 507.121.664 B.

**Messreihe (2026-12-10):** 10 isolierte T11-Läufe im unveränderten Image `learnharness-test:node26-chrome` (Node 26.13.1, Node-Default-Heap 4.192 MiB, kein cgroup-Memory-Limit), identische Kommandos und Datenmengen. Gemessen wird `process.resourceUsage().maxRSS` (Kernel-`VmHWM`); `serverMaxRss == serverPeakRss` in allen Läufen.

| Kontext | serverPeakRss (MB) | Ergebnis |
|---|---:|---|
| workspace (Bind-Mount) | 440,4 · 456,1 | 2/2 PASS |
| `/tmp`-Gate-Kopie | 461,2 · **530,4** · 471,3 · **475,0** | 2/4 FAIL |
| Alt-Code `2dfd25c6` | 466,8 · 462,3 | 2/2 PASS |
| nach T12-Vorlauf | **485,0** · 435,9 | 1/2 FAIL |

**Median 469,1 MB · σ 26,4 MB · Spanne 435,9–530,4 MB · 3/10 FAIL.** Client-Peak stabil 281–285 MB (Limit 380 MiB). `git diff 2dfd25c6..HEAD` enthält **keine** T11-Code-/Teständerung; die Alt-Code-Werte liegen im selben Band. Damit ist eine echte T11-Regression ausgeschlossen; die Ursache ist Runtime-/GC-/Allocator-Variabilität bei einem absoluten `VmHWM`-Limit, das praktisch auf dem Median lag. Windows/Node 24 misst 316–325 MB.

**Entscheidung des Nutzers:** Das absolute T11-Server-RSS-Limit wird für **Linux/Node 26 von 450 auf 600 MiB** (629.145.600 B) angehoben; **Windows behält 450 MiB**. Keine künstliche Heap-Begrenzung, keine Änderung am Produktionscode und keine Abschwächung der funktionalen Sicherheits-, Streaming-, Größen- oder Datenintegritätsverträge. Umgesetzt als plattformspezifische Konstante `T11_SERVER_RSS_LIMIT_BYTES` im Test; das Laufzeitlog weist `serverRssLimit` und `platform` aus. Commit `4147cc66454fcf1ec2847a77f19bdac6363c0978`.

**Gezielte Validierung:** 3/3 isolierte Linux-T11-Läufe **PASS** mit Peaks 472,6 / 467,0 / 510,1 MB und `serverRssLimit=629145600 platform=linux`; Logs `artifacts/m0-08-t5/diagnosis/t11-gate-validation-{1,2,3}.log`.

**Evidenz:** vollständiger Bericht `artifacts/m0-08-t5/diagnosis/t11-diagnosis-report.md`, Messreihe `t11-diagnosis-series.log`, gesicherte Altlogs `artifacts/m0-08-t5/diagnosis/logs-snapshot-2026-12-10T2028/` (SHA-256-Manifest).

**Review-Stand:** Interner Zwei-Achsen-Review **GO (0 Blocker)**; DeepSeek-Erstreview **Standards GO / Spec NO-GO** (B1/B2), nachbessert in `7ae7f854`; DeepSeek-Re-Review **Standards GO / Spec GO (0 Blocker)** auf `e56cfd33`; Frontier-Review **NO-GO** (B1–B4), Fixes `80261494` + S1-Härtung `e5ca2159`; DeepSeek-Re-Review der S1-Härtung **Standards GO / Spec GO (0 Blocker)**; Budgetänderung T11 **vom Nutzer genehmigt (2026-12-10)**; zweiter Frontier-Nachreview **NO-GO** (B1/B2 + Doku), Fixes mit Regressionen 21/22 und realen LXC-Proben **PASS**; dritter Frontier-Nachreview **NO-GO** (B1-Manager/`%`, B2-Symlink, Vollsuite-Parität), Fixes mit Regressionen 23–25 und realen LXC-Proben **PASS**; vierter Frontier-Nachreview **NO-GO** (B1-Glob/`Environment=`-Roundtrip, Doku), B1 auf supported subset begrenzt; fünfter Frontier-Nachreview **NO-GO** (Literal-Pfad, Manager-Herkunft, `..`-Identität, Doku), Fixes `8d928c70`; sechster Frontier-Nachreview **NO-GO** (Mount-Namespace, Pflicht-PORT, Doku/T7), Fixes `bb6fc1b9`. Linux-Vollsuite **6.225/6.216/0/9** (Teststand `28d89d07`) und finaler M0 **454/449/5** (Teststand `bb6fc1b9`, 1.288.739,421874 ms, T11 469.737.472 B < 600 MiB, T7 2,68 MiB); Windows-T11 21/21, 450 MiB; Windows-Vollsuite 6.198/6.189/0/9 PASS; Evidenz `fc58535b…`/35.535 B/117 Dateien; gezielter GPT-6.2-Sol-High-Nachreview **ausstehend**. Siehe [`../../m0-audit/REVIEWS.md`](../../m0-audit/REVIEWS.md). **Kein Merge/Push/M1.**

## C1-Nachtrag — begrenzter Standardinstallations-Vertrag (2026-12-11)

- **Vertrag:** [`../B1-updater-operating-contract.md`](../B1-updater-operating-contract.md), Fassung `b7117e9f9119de3c4e202c6a52d55b68d0df6b41d1dfb2ecc0a93babf7f4b235`; unabhängiger GPT-6.2-Sol-High-Vertragsreview **GO** (drei in-contract-Korrekturen geschlossen, keine Restblocker).
- **Updater:** `scripts/update-server.sh` SHA-256 `1600ab2e981f427add5797a6fd904a5de73aeb6cc50a3e7a00cb33a240e3e126`; keine Anwendungskern-/Deploy-Unit-Änderung.
- **Technische Ergänzungen:** kein `LH_ENV_FILE`-Fallback und kein `LH_DATA_DIR`-Override; `PORT` `1..65535`; `LH_DATA_DIR` existiert, ist Verzeichnis und symlink-frei; bei aktivem Dienst muss `/proc/<MainPID>/environ` mit der einen `EnvironmentFile=` übereinstimmen; `PrivateNetwork=yes`/`NetworkNamespacePath=` fail-closed, `PrivateNetwork=no` zulässig; jede Kompatibilitätsprüfung inkl. Post-Stop fail-closed bei fehlendem/unlesbarem Profil.
- **TDD:** Vertragssuite **31/31 Pass**; Rot-Lauf gegen `bb6fc1b9` **24 Pass / 7 Fail** (sechs neue Regressionen plus angepasste Fälle 3/12; positiver Match-Fall 29 bleibt grün).
- **Reale LXC-115-Abnahme:** unterstützter Upgrade, Stop/Start, `SIGKILL`/Recovery, Downgrade-Blockade, Rollback-Blockade, B1-Supported-/Unsupported-Proben und acht C1-Proben **PASS**; Evidenzarchiv `artifacts/m0-08-t5/lxc-evidence-c1.tar.gz` (SHA-256 `628b9d6ef2ce37f1ad984f9ae2842eb92cb135a633881d20f7ed7fe0d4ae2c78`, 35.166 B).
- **Gates/Evidenz:** Finaler Linux-M0 **460/455/0/5** (1.390.836,795 ms; T11 435.965.952 B < 600 MiB; T7 3,50/9,75 MiB), gezielt **40/40**, SIGTERM **2/2**, Typecheck/Lint/Build/Provider-/Curation-/Smoke Exit 0, Quell-Hashes vor==nach. Kombinierte Plattformevidenz (Windows-Vollsuite/Windows-M0 `28d89d07`/`e5ca2159`; Linux-Vollsuite `28d89d07`) siehe [`../../M0-08-CHECKPOINT.md`](../../M0-08-CHECKPOINT.md) §21. Unabhängiger Implementierungsreview (DeepSeek Max) auf `79c771f3` **GO, vom Nutzer akzeptiert**; kumulativer GPT-6.3-Astra-Abschlussreview ausstehend. Kein Merge/Push/M1.
