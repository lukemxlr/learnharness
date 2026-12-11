# M0-08-T5 — Runbook: Debian-13-LXC/`systemd`-Abnahme

> **Status:** Abnahme **PASS** (2026-12-09); Reviews ausstehend<br>
> **Zweck:** Reproduzierbare, isolierte reale Abnahme der `systemd`-Betriebs-, Shutdown-, Recovery-, Upgrade- und Rollback-Verträge auf einem separaten Debian-13-Test-LXC. Keine produktiven Profile, kein produktiver Lern-LXC, kein Merge/Push/M1.<br>
> **Ticket:** [`issues/M0-08-T5-linux-systemd-and-final-m0-gate.md`](./issues/M0-08-T5-linux-systemd-and-final-m0-gate.md) · **Checkpoint:** [`../M0-08-CHECKPOINT.md`](../M0-08-CHECKPOINT.md) §12

## 1. Testumgebung

| Merkmal | Wert |
|---|---|
| LXC | Proxmox-LXC **115**, Hostname `learnharness-m0-test`, ausschließlich für diese Abnahme |
| Adresse | `192.168.178.43`, SSH-Port `22`, `root` (Key-Auth im finalen Lauf) |
| OS | Debian GNU/Linux **13.6** (`trixie`), x86_64, `systemd-detect-virt --container = lxc` |
| Init | `systemd` als PID 1, `systemctl is-system-running = running` |
| Ressourcen | 4 GiB RAM, 20 GiB Disk (18 GiB frei), 4 vCPU |
| Node.js | **v26.14.0** unter `/usr/bin/node` → `/opt/node-v26.14.0-linux-x64/bin/node`; `npm 11.21.3` |
| Persistenz | `/opt/learnharness` (Bundle/Source/Testartefakte), `/var/lib/learnharness` (Daten/Auth), `/etc/learnharness/learnharness.env` |
| Unit | unverändert aus [`deploy/systemd/learnharness.service`](../../../deploy/systemd/learnharness.service), SHA-256 `4aab290169e1731724e1018c1e6c429adee93d99d25dfb4db3c8338fbb73ff84` |
| Test-Env | `HOSTNAME=127.0.0.1`, `PORT=3000`, `LH_REQUIRE_AUTH=0`, `LH_DATA_DIR=/var/lib/learnharness/data`, `LH_AUTH_FILE=/var/lib/learnharness/auth/auth.json`; **keine** Desktop-Capability-/Provider-Secrets |
| Evidenz | `/var/log/lh-t5` auf dem LXC; Rückkopie nach `artifacts/m0-08-t5/lxc-evidence/` |

**Zugangsdetails:** Der finale Lauf nutzte den zuvor in LXC 115 hinterlegten `hermes-companion`-Public-Key (`ssh -i`). Der untracked Helfer `artifacts/m0-08-t5/lh-ssh.sh` mit Passwort-Auth war nur ein initialer Zugangsversuch; er ist nicht Teil der committeten Evidenz und wird nicht benötigt.

**Sicherheits-Gate (vor jeder Änderung geprüft):**
- [x] Dedizierter, disponibler Test-LXC; nicht der produktive Lern-LXC.
- [x] `/opt/learnharness` und `/var/lib/learnharness` waren leer/nicht vorhanden.
- [x] Keine echten Profile, keine `%APPDATA%\LearnHarness`-/`repo/data`-Daten.
- [x] Node 26, `libatomic1`, `curl`, `ca-certificates` ausschließlich auf dem Test-LXC installiert.
- [x] Kein `git push`, kein Merge, kein Start von M1.

## 2. Artefakte

| Artefakt | SHA-256 / Größe | Quelle |
|---|---|---|
| Offizielles v0.8.2-Linux-Standalone | `1385785c36207d225559175a755597d28eae66d56a9ae08a51573572c576885a`, 67.176.761 B | GitHub-Release `v0.8.2` |
| M0-08-Testbundle | siehe Evidenz `m0-08-bundle.sha256` | Linux-x64-Node-26-Build aus dem finalen Code-Stand |
| Negativkontrolle (nur Rollback-Blockade) | `39d19c3f8659bee01419669b120d55099c9906a38ebd9249e9de8e83a6fd5784` | synthetisch, nur `server.js` liefert `503 retryable:false`; **nicht releasefähig** |
| `scripts/update-server.sh` | `8c35189382848dd56fdd44cdf058f2fa3acdd70abad40251ba057f63ed576658` | unverändert aus dem Repo |

Der Updater wird unverändert ausgeführt. Da M0-08 noch nicht als GitHub-Release veröffentlicht ist, wird **ausschließlich der Download-Transport** über einen lokalen `curl`-Shim auf das lokale Testbundle umgebogen; `systemctl`, `LH_DATA_DIR`-Auflösung, Health-Polling, Schema-Guards, Swap und Rollback laufen real. Der Shim delegiert alle Health-/API-Aufrufe an `/usr/bin/curl` und protokolliert nur URLs (keine Secrets).

## 3. Ablauf und Nachweise

### Phase 0 — Preflight
- Debian 13.6, x86_64, `systemd` PID 1, LXC, 4 GiB RAM, 18 GiB frei.
- Kein Listener auf `127.0.0.1:3000`; `systemctl list-unit-files` ohne `learnharness`.
- Node `v26.14.0`, `node:sqlite` verfügbar; `libatomic1` vorhanden.
- Unit-Hash identisch zum Repo; Env ohne Desktop-/Provider-Secrets.
- Evidenz: `env.txt`, `preflight.txt`, `unit.sha256`, `env.sha256`.

### Phase 1 — v0.8.2-Baseline (legacy-json)
- Offizielles v0.8.2-Tarball heruntergeladen, SHA-256 und Größe geprüft, nach `/opt/learnharness/standalone` entpackt; kein `lh-bundle-meta.json`.
- `systemctl start learnharness` → Health `200 {"ok":true}`; Chat, Goal und Competency über die API angelegt.
- Daten: `chats/chat_*.json`, `goals/goal_*.json`, `learner/competencies.json`; **keine** `learnharness.db`; kein `.profile.lock` (v0.8.2 hat noch keinen SQLite-Lock).
- `systemctl stop` → `ExecMainStatus=143` (v0.8.2 beendet per SIGTERM ohne M0-08-Drain; dokumentiert), `systemctl start` → Health `200`, Daten erhalten.
- Evidenz: `v082-health.*`, `v082-chats-*`, `v082-seed-*.json`, `v082-data-*`, `v082-stop.*`, `v082-restart.*`, `v082-journal.txt`.

### Phase 2 — Upgrade v0.8.2 (legacy-json) → M0-08 (sqlite)
- M0-08-Bundle aus finalem Code-Stand (Linux x64, Node 26) gebaut; `lh-bundle-meta.json = {storageEngine:"sqlite",dbSchemaVersion:1}`, `package.json.version = 0.8.2`.
- `update-server.sh v0.8.2` mit lokalem Download-Shim ausgeführt.
- Erwartung/PASS: Exit `0`; Log `legacy-json` → `sqlite`; Health `200`; `learnharness.db` mit `user_version=1` und `integrity_check=ok`; Chat/Goal/Competency migriert; Legacy-JSON unverändert; `standalone.prev` entfernt.
- Evidenz: `upgrade.log`, `upgrade-exit.txt`, `m0-08-bundle.sha256`, `db-upgrade.*`, `standalone-post-upgrade.*`.

### Phase 3 — M0-08 `systemd`-Stop/Start
- `systemctl stop learnharness` → `inactive/dead`, `ExecMainStatus=0`, `Result=success`, `.profile.lock` entfernt.
- `systemctl start learnharness` → Health `200`, Daten erhalten, `.profile.lock` wieder vorhanden.
- Evidenz: `stop.state`, `stop.journal`, `restart.state`, `restart-health.json`, `restart-chats.json`, `lock-*`.

### Phase 4 — `SIGKILL`, Stale-Lock, Offline-Recovery
- `kill -9 <MainPID>`; systemd startet gemäß `Restart=on-failure` neu; Health `503 retryable:false` `PROFILE_LOCKED` mit exaktem `lockPath`.
- `systemctl stop`; Offline-Prüfung (keine Unit, kein MainPID, keine Timer/Cron-Reste); ausschließlich die bestätigte `.profile.lock` nach `docs/setup-and-operation.md` §6.4 entfernt.
- `systemctl start` → Health `200`; `integrity_check=ok`; Daten erhalten.
- Evidenz: `sigkill.state`, `sigkill.journal`, `profile-locked.json`, `lock.stat`, `lock.redacted.json`, `recovery-*`.

### Phase 5 — Downgrade-Blockade
- Auf dem SQLite-Profil `update-server.sh v0.8.2` mit dem offiziellen Legacy-Bundle als Ziel.
- Erwartung/PASS: Exit `1`, `SQLITE_DOWNGRADE_BLOCKED`, kein Dienststopp, Health/Service/Bundle/DB unverändert.
- Evidenz: `downgrade-block.log`, `downgrade-block-exit.txt`, `downgrade-before-after.*`.

### Phase 6 — Fehlgeschlagenes Upgrade / Rollback-Blockade
- Separat zurückgesetzter Zustand: Legacy-v0.8.2-Bundle als Vorgänger, SQLite-`learnharness.db` bereits veröffentlicht.
- Klar gekennzeichnetes Negativkontroll-Bundle (nur Health `503 retryable:false`) als Ziel; `update-server.sh` läuft real.
- Erwartung/PASS: Exit `1`, `SQLITE_PUBLISHED_ROLLBACK_BLOCKED`; Dienst bleibt gestoppt; `standalone.prev` unangetastet (v0.8.2 ohne Meta); `learnharness.db` integer; Legacy-JSON unverändert.
- Evidenz: `rollback-block.log`, `rollback-block-exit.txt`, `rollback-state.*`, `standalone-prev.*`, `db-rollback.*`.

### Phase 7 — Abschluss/Cleanup
- Evidenz-Archiv mit Hashes, Logs, DB-Kopie (redigiert) und `systemctl`-/`journalctl`-Auszügen.
- Testdienst stoppen/deaktivieren; LXC kann anschließend verworfen oder aus dem Proxmox-Snapshot zurückgesetzt werden.
- Keine echten Profile, kein `git push`, kein Merge, kein M1.

## 4. Plattform-Paritätsgates (finaler Code-Stand `e5ca2159` + T11-Budget, Build-HEAD `35d80be4`)

- **Windows x64 (Node 24.22.1):** vollständiges `npm test` **6.198 Tests / 877 Suites, 6.189 Pass, 0 Fail, 9 test-level Skips** (2.099.130,119 ms; T11 365.793.280 B < 450 MiB); alle `tests/m0-*.test.ts` **427/427 Pass, 0 Fail, 0 test-level Skips**, zusätzlich **2 POSIX-only Suiten (T2 25 + T3 2 = 27 Tests) vollständig übersprungen**; T11-Gegenprobe **21/21 Pass** (`serverPeakRss=358.731.776 B`, Limit 450 MiB, `platform=win32`); `npx tsc --noEmit` Exit 0; `npm run lint` Exit 0 (0 Fehler, 1 bekannte Warnung); `graphify update .` Exit 0 (13.627 Nodes / 41.984 Edges / 357 Communities); `node --check electron/local-migrate-v2.cjs` Exit 0; `smoke-server.mjs --electron` PASS nach `build-server.mjs`-Kuration. Logs: `artifacts/m0-08-t5/windows-full-test-final.log`, `windows-*.log`, `diagnosis/windows-t11-validation.log`.
- **Linux x64 Docker `learnharness-test:node26-chrome` (Node 26.13.1 / Debian 12):** vollständige serielle Suite **6.225 Tests / 877 Suites, 6.216 Pass, 0 Fail, 9 Windows-only-Skips** (3.948.532,160 ms; Volllsuite `28d89d07`; die fünf neuen T2-Regressionen sind in der M0-Suite enthalten; T11 457.355.264 B); alle `tests/m0-*.test.ts` **454 Tests (= 427 + 27), 449 Pass, 0 Fail, 5 Windows-only-Skips** (Dauer 1.288.739,421874 ms; M0-Rerun `bb6fc1b9`); `m0-08-update-server-contract` **25/25**; gezielte Suite **34/34**; `m0-08-standalone-sigterm` **2/2**; T11 **469.737.472 B** bei Limit 600 MiB, T7 2,68 MiB; `npm run typecheck`/`npm run lint`/`build-server.mjs`/Provider-/Curation-/`smoke-server.mjs --isolated` Exit 0; Quell-Hashes vor==nach. Logs: `artifacts/m0-08-t5/linux-m0final-*.log`, `linux-finalserial-*.log`.
- **Skips:** 9 test-level Skips unter Windows (8 POSIX + 1 Windows-IPC) plus 2 suite-level POSIX-only Skips (27 Tests); 9 Windows-spezifische Fälle unter Linux (Windows-Gegenstücke im finalen Windows-Vollauf grün). Beide Listen werden im Checkpoint §2/§3 exakt geführt.
- **Release-Assets außerhalb M0-08:** macOS ARM64 DMG, Linux AppImage/`.deb`, GitHub-Draft-Release/`verify-release.ts` auf Tag `v0.9.0` und CI-Matrix bleiben Post-M5-Aufgaben.

## 5. Review- und Gate-Reihenfolge

1. Interner Zwei-Achsen-Review (Standards + Spec) auf dem finalen T5-Stand.
2. Frischer unabhängiger DeepSeek-Read-only-Ticket-Review auf exakt demselben Stand.
3. Kumulativer unabhängiger **GPT-6.2-Sol-High**-Abschlussreview über `main..<finaler M0-08-Commit>`; Fokus auf ticketübergreifende Auswirkungen und Fortgeltung der M0-Sicherheitsverträge.
4. **Stop:** kein Merge nach `main`, kein Push, kein Start von M1 ohne kumulatives Frontier-`GO` und ausdrückliche Nutzerfreigabe.

## 6. Ergebnis der realen Abnahme (2026-12-09)

**PASS** auf LXC 115 / Debian 13.6 / `systemd` 257 / Node 26.14.0. Evidenz-Archiv (nach den finalen Mount/PORT-Proben): `artifacts/m0-08-t5/lxc-evidence.tar.gz`, SHA-256 `fc58535bd093e6d2f50aec5bae1daac67f6c85db3ffb08465e36659eee6c7779`, 35.535 B, 117 Dateien. Vorherige Stände: `94c5e1f2…`/35.171 B, `71047944…`/34.673 B, `41a3c12c…`/33.661 B und `947a1056…`/32.705 B.

| Phase | Ergebnis | Kernbeleg |
|---|---|---|
| 1. v0.8.2-Baseline | **PASS** | Health `200`; Chat/Goal/Competency; keine DB; Stop/Start-Daten erhalten |
| 2. Upgrade → M0-08 sqlite | **PASS** | Exit `0`; DB `user_version=1`, `integrity_check=ok`; 13 Tabellen; Daten migriert; Legacy-JSON unverändert |
| 3. M0-08 Stop/Start | **PASS** | Stop `ExecMainStatus=0`, Lock weg; Start Health `200`, Daten + Lock zurück |
| 4. `SIGKILL`/Recovery | **PASS** | `503 retryable:false PROFILE_LOCKED` mit exaktem `lockPath`; Offline-Freigabe; Start `200`, Integrity `ok` |
| 5. Downgrade-Blockade | **PASS** | Exit `1`; `SQLITE_DOWNGRADE_BLOCKED`; Dienst/Health/DB unverändert |
| 6. Rollback-Blockade | **PASS** | Exit `1`; `SQLITE_PUBLISHED_ROLLBACK_BLOCKED`; Dienst gestoppt; `standalone.prev` unangetastet; DB integer |

**Nachbesserung nach Frontier-NO-GO (2026-12-10, Code `80261494`):** Die vier `update-server.sh`-Blocker wurden per TDD behoben und mit realen systemd-Gegenproben belegt:

| Blocker | Fix | Reale LXC-Probe |
|---|---|---|
| B1 EnvironmentFile-Escapes | systemd löst die Dateien selbst via `systemd-run --property=EnvironmentFile=… /usr/bin/env -0` auf | **PASS**: `/tmp/lh\ env\ probe` → `Effective LH_DATA_DIR: /tmp/lh env probe` → `SQLITE_DOWNGRADE_BLOCKED` |
| B2 Stop/Swap-Race | erneute Zielprüfung nach vollständigem Stop, vor dem Swap | **PASS**: `ExecStop` erzeugt DB → Abbruch, aktuelles Bundle intakt, `standalone.prev` fehlt, Dienst wieder `active` |
| B3 unverifizierter Stopp | `is-active`/`show MainPID`/PID-Validierung immer fail-closed | Unit-Regressionen 15/16; normaler realer systemd-Stopp in B2/T5 PASS |
| B4 Temp-Kopie | Cleanup vor fail-closed Exit | **PASS**: korrupte DB + WAL → `SQLITE_SCHEMA_UNREADABLE`, keine `lh-schema-probe-*`-Reste |

**Nachreview 2 (2026-12-10, Updater `a2e9ed82…`):** B1 (optionale `EnvironmentFile`-Glob-Muster) und B2 (Wiederanlauf des bisherigen Bundles) wurden per TDD (Regressionen 21/22) und realen `systemd`-Proben behoben; B3, B4, S1 und die T11-Budgetänderung blieben unverändert:

| Blocker | Fix | Reale LXC-Probe |
|---|---|---|
| B1 optionale Glob-Muster | optionale/Glob-Specs gehen unverändert an die systemd-Probe (kein `existsSync` auf den literalen Pfad); nur fehlende literale Pflichtpfade fail-closed | **PASS**: `EnvironmentFile=-/tmp/lh-b1-glob-conf.d/*.conf` → `Effective LH_DATA_DIR: /tmp/lh-b1-glob-real` → `SQLITE_DOWNGRADE_BLOCKED`; `b1-glob-real-probe.log` |
| B2 Current-Schema | `inspect_data_dir_compat mode=current` vor jedem `systemctl start` nach dem Post-Stop-Abbruch | **PASS**: `ExecStop` setzt `user_version=2`, aktuelles Bundle Schema 1 → `SQLITE_SCHEMA_CURRENT_INCOMPATIBLE`, Dienst `inactive`, kein Swap; `b2-schema-real-probe.log` |

**Nachreview 3 (2026-12-11, Updater `5d7417ca…`):** B1-Randfälle (Manager-`DefaultEnvironment=`, literalem `%` im Pfad) und B2 (defekter DB-Symlink) wurden per TDD (Regressionen 23–25) und realen `systemd`-Proben behoben; B3, B4, S1 und T11 blieben unverändert:

| Blocker | Fix | Reale LXC-Probe |
|---|---|---|
| B1 Manager-Env | Unit-`Environment=` wird in die Probe übernommen; Manager-`DefaultEnvironment` kann es nicht überschreiben | **PASS**: Manager-Decoy, Unit-Realwert → `Effective LH_DATA_DIR: /tmp/lh-b1-manager-real` → `SQLITE_DOWNGRADE_BLOCKED`; `b1-manager-real-probe.log` |
| B1 `%`-Glob | `%` wird nicht verdoppelt; systemd-Fehlversuch wird mit lokal expandierten literalen Dateien wiederholt | **PASS**: `%`-Verzeichnis → `Effective LH_DATA_DIR: /tmp/lh-b1-percent-real` → `SQLITE_DOWNGRADE_BLOCKED`; `b1-percent-real-probe.log` |
| B2 defekter Symlink | `lstatSync` erkennt jeden DB-Eintrag; nicht prüfbares Ziel → fail-closed | **PASS**: `learnharness.db` → fehlendes Ziel → `SQLITE_SCHEMA_UNREADABLE`, Dienst `inactive`, kein Swap; `b2-symlink-real-probe.log` |

**Nachreview 4/5/6 (2026-12-11, Updater `0ef780f4…`):** B1 wurde auf einen klar auflösbaren systemd-Unterbau begrenzt. Unterstützt wird genau **eine verpflichtende, literale `EnvironmentFile=`** mit sicherem absoluten Pfad; die Datei definiert `LH_DATA_DIR` **und** einen numerischen `PORT`, und `LH_DATA_DIR` muss kanonisch sein. Mehrere Dateien, Globs, optionales `-`, unsichere Pfade, `Environment=`/`UnsetEnvironment=` für `LH_DATA_DIR`/`PORT`, `BindPaths=`/`BindReadOnlyPaths=`/`RootImage=`/nicht-`/` `RootDirectory=`/`MountImages=`/`ExtensionImages=`/`TemporaryFileSystem=` sowie `PrivateTmp=`/`ProtectHome=`-Kollisionen werden mit `SYSTEMD_ENV_UNSUPPORTED` **vor** Download/Stop/Swap abgelehnt. `EnvironmentFiles` wird als unveränderter `systemctl show`-Pfad plus separates Flag geparst; die Probe neutralisiert Manager-`LH_DATA_DIR`/`PORT`. Reale Proben: `b1-supported-real-probe.log` **PASS**; `b1-unsupported-real-probe.log` **PASS** (Fälle A–F: Glob, `Environment=LH_DATA_DIR`, fehlendes `LH_DATA_DIR`, `..`-Pfad, fehlendes `PORT`, `BindPaths`; jeweils Fail-closed, Dienst aktiv, kein Download). B2 bleibt **GO**. T7-Streaming-Flake: isoliert 4/4 PASS, finaler M0 2,68 MiB, kein Limit-/Testfix.

**Details:** Ticket [`issues/M0-08-T5-linux-systemd-and-final-m0-gate.md`](./issues/M0-08-T5-linux-systemd-and-final-m0-gate.md) und Checkpoint [`../M0-08-CHECKPOINT.md`](../M0-08-CHECKPOINT.md) §12/§14/§17/§18/§19.
