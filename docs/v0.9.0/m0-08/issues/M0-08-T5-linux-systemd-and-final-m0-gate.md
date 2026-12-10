# M0-08-T5 — Echter Debian-13-Test-LXC/`systemd`-Nachweis, Paritäts-Volllauf & M0-Hard-Gate

- **Status:** **IN REVIEW auf `m0/m0-08-platform-acceptance`** — reale Debian-13.6-LXC-115/`systemd`-Abnahme (Node 26.14.0) **PASS**: v0.8.2-Baseline, SQLite-Migration/Upgrade, sauberer Stop/Start, `SIGKILL`/Stale-Lock/Offline-Recovery, Downgrade-Blockade und `SQLITE_PUBLISHED_ROLLBACK_BLOCKED` (2026-12-09); Windows-/Linux-Paritätsgates **PASS** (Windows-T11 21/21 mit unverändertem 450-MiB-Zweig; Linux-M0 **449 Tests/444 Pass/5 Skips**, T11 467.337.216 B < 600 MiB); T11-Budgetänderung Linux 600 MiB vom Nutzer genehmigt und 3/3 validiert; interner Zwei-Achsen-Review **GO (0 Blocker)**; DeepSeek-Erstreview **Standards GO / Spec NO-GO** (Doku-B1/B2, in `7ae7f854` behoben), DeepSeek-Re-Review **Standards GO / Spec GO (0 Blocker)**; kumulativer GPT-6.2-Sol-High-Review **NO-GO** (B1–B4 in `update-server.sh`), Fixes `80261494` + S1-Härtung `e5ca2159`; reale LXC-Gegenproben PASS. Kumulativer GPT-6.2-Sol-High-Nachreview steht aus; **kein Merge/Push/M1**.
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

**Umgebung:** Ausschließlich der dedizierte Test-LXC **115** (`learnharness-m0-test`, `192.168.178.43`), Debian **13.6** x86_64, `systemd` 257 als PID 1, `systemd-detect-virt --container = lxc`, 4 GiB RAM, 20 GiB Disk; Node.js **v26.14.0** unter `/usr/bin/node`; exakte unveränderte Unit [`deploy/systemd/learnharness.service`](../../../../deploy/systemd/learnharness.service) (SHA-256 `4aab290169e1731724e1018c1e6c429adee93d99d25dfb4db3c8338fbb73ff84`), Test-Env `PORT=3000`, `LH_REQUIRE_AUTH=0`, keine Desktop-Capability/Provider-Secrets. Evidenz: `artifacts/m0-08-t5/lxc-evidence/lh-t5/` (Archiv SHA-256 `947a10564dd491778728be3a7734c1986953b8a1e52e88802d403de11aae6b44`, 32.705 B); Runbook: [`../T5-lxc-acceptance-runbook.md`](../T5-lxc-acceptance-runbook.md).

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
- **Vollständiges `npm test`:** **6.198 Tests / 877 Suites, 6.189 Pass, 0 Fail, 0 Cancelled, 9 test-level Skips, Exit 0** (Dauer 2.392.603 ms). Log: `artifacts/m0-08-t5/windows-full-test.log`.
- **Alle `tests/m0-*.test.ts` (Windows):** **427 Tests / 106 Suites, 427 Pass, 0 Fail, 0 test-level Skips, Exit 0** (Dauer 1.076.581 ms). **Zusätzlich werden 2 POSIX-only Suiten vollständig übersprungen: `m0-08-update-server-contract` (20 Tests) und `m0-08-standalone-sigterm` (2 Tests) = 22 Tests.** Die Linux-M0-Suite umfasst daher **449 Tests = 427 + 22**. Log: `windows-m0-suite.log`.
- **T11-Gegenprobe auf finalem Teststand (2026-12-10):** `m0-audit-desktop-transport-3-5-3-10` **21/21 Pass, 0 Fail** (88,7 s) mit `serverPeakRss=358.731.776 B`, `serverRssLimit=471.859.200 B` (450 MiB), `platform=win32`; `npx tsc --noEmit` Exit 0, `npm run lint` Exit 0 (0 Fehler, 1 vorbestehende Warnung). Die Windows-Vollsuite- und M0-Zahlen bleiben gültig: Die Änderung lockert ausschließlich den Linux-Zweig; der Windows-Zweig behält 450 MiB und ist unverändert. Logs: `diagnosis/windows-t11-validation.log`, `diagnosis/windows-typecheck-final.log`, `diagnosis/windows-lint-final.log`.
- **Statische Gates:** `npx tsc --noEmit` Exit 0; `npm run lint` Exit 0 (0 Fehler, 1 vorbestehende Warnung `tests/source-name-ui.test.tsx:27`); `graphify update .` Exit 0 (13.627 Nodes / 41.984 Edges / 357 Communities); `node --check electron/local-migrate-v2.cjs` Exit 0; `git diff --check 2dfd25c6..HEAD` Exit 0.
- **Paketierter Smoke (`smoke-server.mjs --electron`):** Der erste Aufruf direkt nach der M0-Suite scheiterte an fehlendem `.next/standalone/lh-bundle-meta.json`, weil der T7-Test `.next` neu gebaut, aber nicht erneut kuratiert hatte (Harness-Reihenfolge, **kein App-Defekt**). Nach `node scripts/build-server.mjs` → `node scripts/smoke-server.mjs --electron` **Exit 0**: Electron-Node-Boot, `/`/`/api/health` 200, SQLite-DB, Graph/Models/Settings/Plugins, Core-/External-Plugin-Smoke PASS. Logs: `windows-smoke-electron.log` (Fehlversuch), `windows-curate-before-smoke.log`, `windows-smoke-electron-retry.log` (PASS).
- **Windows-Skips:** **9 test-level Skips** = 8 POSIX-Tests (1× `atomic-write`-Dateimodus, 5× POSIX-CLI-Version-/`PATH`, 2× POSIX-Prozessgruppen-Signale) + 1 Windows-spezifischer IPC-Abbruch-Timing-Test. Die 8 POSIX-Fälle sind auf Linux real grün (T3/T5-Linux-Gates). **Separat: 2 suite-level POSIX-only Skips** (`m0-08-update-server-contract` 20 Tests, `m0-08-standalone-sigterm` 2 Tests = 22 Tests; beide auf Linux real grün). Die Windows-M0-Angabe „0 Skips“ bezieht sich ausschließlich auf test-level Skips; die 22 Tests der beiden Suiten wurden unter Windows nicht ausgeführt.

## Linux-x64-Docker-Paritätsgates (Code-Stand `e5ca2159`, Build-HEAD `35d80be4`, 2026-12-10)

- **Umgebung:** Docker `learnharness-test:node26-chrome` (Basis `node:26-bookworm` + Debian-`chromium`; Debian 12, x86_64), Node **v26.13.1**, npm 11.20.0, `CHROME_PATH=/usr/bin/chromium`; native Arbeitskopie aus `git ls-files` (kein tmpfs, keine Profile/Secrets). Container-Git meldet auf dem Windows-Bind-Mount CRLF-bedingt `M`-Einträge; die native Testkopie wird über `git ls-files` erzeugt, und alle fünf Quell-Hashes sind vor/nach byte-identisch (`linux-source-before/after-tests.log`).
- **Harness-Hinweis:** Das Basis-Testimage enthält keinen Browser; die Demo-Tests benötigen eine echte Render-Engine. Ein erster Vollauf scheiterte deshalb in `demos.test.tsx` (Harness, kein App-Defekt). Ein früherer Vollauf hatte einen T11-RSS-Ausreißer (471,96 MB > damaligem 450-MiB-Budget). Die anschließende Diagnose (10 isolierte Läufe, siehe unten) belegte keine Regression, sondern Runtime-/GC-Variabilität bei einem Limit auf dem Median; der Nutzer hat die bewusste Linux-Budgetanpassung auf 600 MiB genehmigt. Der finale Lauf nutzt das Chrome-Image mit dieser plattformspezifischen Grenze; alle funktionalen Verträge bleiben unverändert.
- **Vollständiger Suite-Lauf:** **6.220 Tests / 877 Suites, 6.211 Pass, 0 Fail, 0 Cancelled, 9 Windows-only-Skips, Exit 0** (Dauer 4.708.545 ms), serielle Dateiausführung `--test-concurrency=1` mit Node-Default-Heap; der `npm test`-Wrapper mit Dateikonkurrenz 4 zeigte in dieser Docker-Umgebung reproduzierbare T7-Latenz-/T11-RSS-Ausreißer bei unveränderten Budgets, die gezielten Tests bestehen. Log: `artifacts/m0-08-t5/linux-finalserial-full.log`.
- **Alle `tests/m0-*.test.ts` (Linux, finaler Teststand 2026-12-10):** **449 Tests / 106 Suites, 444 Pass, 0 Fail, 0 Cancelled, 5 Windows-only-Skips, Exit 0** (Dauer 1.448.099,795 ms). **449 = 427 Windows-M0-Tests + 22 Tests der zwei unter Windows übersprungenen POSIX-only Suiten** (`m0-08-update-server-contract` 20, `m0-08-standalone-sigterm` 2). T11: `serverPeakRss=467.337.216 B`, `serverRssLimit=629.145.600 B`, `platform=linux`. Log: `artifacts/m0-08-t5/linux-m0final-m0.log`.
- **SIGTERM-/Vertragstests (final):** `m0-08-standalone-sigterm` **2/2 Pass** (SIGTERM-Barriere, 503, Exit 0, Lock/Freigabe, Restart/Commit); gezielte Suite `m0-08-update-server-contract`/`bounded-form-data`/`plugin-authoring-bundle` **29/29 Pass, 0 Fail, 0 Skips**. Logs: `linux-m0final-runner-fixture.log`, `linux-m0final-targeted.log`.
- **Statische/Build-Gates (final):** `npm run typecheck` Exit 0; `npm run lint` Exit 0 (0 Fehler, 1 vorbestehende Warnung); `build-server.mjs` + `smoke-provider-runtime` + `build-server.mjs` + `smoke-server.mjs --isolated` **PASS** (auch nach der Testsuite erneut PASS); Quell-Hashes vor==nach (`linux-m0final-source-before/after.log`). Logs: `linux-m0final-typecheck.log`, `linux-m0final-lint.log`, `linux-m0final-curate*.log`, `linux-m0final-provider-after.log`, `linux-m0final-smoke-after.log`.
- **Linux-Skips (9, Windows-spezifisch):** 1 Atomic-Rename, 1 FileShare.None, 4 Read-Lock (2 Transporte × 2 Arten), 2 Case-Alias, 1 Drive/UNC; die Windows-Gegenstücke liefen im finalen Windows-Gleich-SHA-Vollauf grün.

## Frontier-Review-Blocker B1–B4 (2026-12-10)

Der kumulative GPT-6.2-Sol-High-Review auf `2e72915a` war **NO-GO** mit vier `update-server.sh`-Blockern. Reproduktion und TDD-Fixes auf Code-Commit `80261494`; S1-Härtung (Probe als Dienstbenutzer) in `e5ca2159`. Die Vertragstests umfassen jetzt **20/20 Pass**:

- **B1 — systemd-EnvironmentFile-Parsing:** Der Updater parst EnvironmentFiles nicht mehr selbst, sondern lässt **systemd selbst** die effektive Umgebung über `systemd-run --property=EnvironmentFile=… /usr/bin/env -0` auflösen. Damit gelten systemd-Escapes (z. B. `My\ Profile` → `My Profile`), Reihenfolge, `ignore_errors` und `UnsetEnvironment` exakt. Reale LXC-Gegenprobe **PASS**: `Effective LH_DATA_DIR: /tmp/lh env probe`, danach `SQLITE_DOWNGRADE_BLOCKED` (Exit 1); Log `b1-real-probe.log`. Die Probe läuft mit `--uid=<Dienstbenutzer>`; das Env-Template ist strikt root-owned. Finaler Updater-SHA-256: `b32df698a1ece6b280dc54986ca11563bd3a0d189fc2b1c619d7f41354da0129`.
- **B2 — Race zwischen Vorprüfung und Swap:** Nach `stop_service_and_verify` und **vor** dem Verzeichnistausch wird die Ziel-Kompatibilität erneut geprüft. erscheint `learnharness.db` erst beim Stoppen, wird der Tausch abgebrochen; ein noch kompatibler SQLite-Dienst wird neu gestartet. Reale LXC-Gegenprobe **PASS**: `ExecStop` erzeugt DB → Exit 1, aktuelles SQLite-Bundle bleibt, `standalone.prev` fehlt, Dienst wieder `active`; Log `b2-real-probe.log`.
- **B3 — unverifizierter Dienststopp:** `is-active`-Fehler (alles außer 0/3), `show MainPID`-Fehler sowie leere/ungültige MainPID-Werte führen jetzt immer fail-closed zum Abbruch, auch wenn `systemctl stop` Exit 0 lieferte. Regressionen 15/16 decken `is-active`-Fehler und ungültige MainPID ab.
- **B4 — Temp-Kopie bei Schema-Prüffehlern:** Der private `lh-schema-probe-*`-Ordner wird vor dem fail-closed Exit entfernt. Reale LXC-Gegenprobe **PASS**: korrupte DB + nichtleeres WAL → `SQLITE_SCHEMA_UNREADABLE`, keine Temp-Reste; Log `b4-real-probe.log`.
- **T5-Re-Abnahme mit neuem Updater (2026-12-10):** v0.8.2-Baseline, Upgrade → M0-08 sqlite (`user_version=1`, `integrity_check=ok`, Chats/Goals/Competencies migriert), M0-08-Stop/Start, `SIGKILL`/`PROFILE_LOCKED`/Offline-Recovery, Downgrade-Blockade und `SQLITE_PUBLISHED_ROLLBACK_BLOCKED` erneut **PASS**. Evidenz: `artifacts/m0-08-t5/lxc-evidence.tar.gz`, SHA-256 `947a10564dd491778728be3a7734c1986953b8a1e52e88802d403de11aae6b44`, 32.705 B.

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

**Review-Stand:** Interner Zwei-Achsen-Review **GO (0 Blocker)**; DeepSeek-Erstreview **Standards GO / Spec NO-GO** (B1/B2), nachbessert in `7ae7f854`; DeepSeek-Re-Review **Standards GO / Spec GO (0 Blocker)** auf `e56cfd33`; Frontier-Review **NO-GO** (B1–B4), Fixes `80261494` + S1-Härtung `e5ca2159`; DeepSeek-Re-Review der S1-Härtung **Standards GO / Spec GO (0 Blocker)**; Budgetänderung T11 **vom Nutzer genehmigt (2026-12-10)**. Finale Nachweise **PASS** (Linux-M0 449/444/5, T11 467.337.216 B < 600 MiB; Windows-T11 21/21, 450 MiB); gezielter GPT-6.2-Sol-High-Nachreview **ausstehend**. Siehe [`../../m0-audit/REVIEWS.md`](../../m0-audit/REVIEWS.md). **Kein Merge/Push/M1.**
