# M0-08 — Geprüfter Umsetzungs- und Abnahmeplan (Plattform- & Voll-Abnahme)

> **Stand:** 2026-12-08 · **Basis:** `main` @ `bb2afd2e` (`M0-07` vollständig integriert & verifiziert; kumulatives externes GPT-6.2-Sol-High-`GO` @ `c6a0bdba`).  
> **Integrationsbranch:** `m0/m0-08-platform-acceptance` (kein direkter Merge einzelner Tickets nach `main`, kein `git push`, kein Start von `M1`).  
> **Umsetzungsmodus:** Ticketweise in frischen Sessions (`M0-08-T1`–`M0-08-T5`), strikt `/tdd`, interner Orchestrator-`/code-review`, unabhängiger DeepSeek-Read-only-Ticket-Review je Ticket; danach **1 kumulativer unabhängiger Abschlussreview (GPT 6.2 Sol High)** auf demselben finalen Commit nach plattformübergreifender Vollverifikation auf Windows und Linux.  
> **Tickets:** [`issues/`](./issues/) · **Checkpoint:** [`../M0-08-CHECKPOINT.md`](../M0-08-CHECKPOINT.md) · **Gesamtstatus:** [`../STATUS.md`](../STATUS.md) · **Workflow:** [`../WORKFLOW.md`](../WORKFLOW.md)

---

## 1. Ziel, Scope-Grenze & geschlossene Planungskorrekturen

**Ziel von M0-08:** Vollständiger plattformübergreifender Abschlussnachweis für das **M0 Hard Gate** (Windows x64 paketiertes Electron + NSIS, Linux x64 Docker/Node 26 inkl. aller 9 Windows-POSIX-Skips & Standalone-`SIGTERM`, echtes Linux/`systemd` auf isoliertem Debian-13-Test-LXC sowie der fail-closed Upgrade-/Rollback-Vertrag in `scripts/update-server.sh`) — **ohne** Architekturumbauten und **ohne** Features aus `M1`–`M5`.

### Vier verbindliche Planungskorrekturen (vor Ticket-Start eingearbeitet)

1. **Eindeutige Versions- & Fähigkeitsklassifikation trotz `package.json @ 0.8.2`:**
   - Da `package.json` bis zum Abschluss von `M5` auf `"0.8.2"` bleibt, reicht eine reine Semver-Prüfung (`>= 0.9.0`) **nicht** aus: Ein SQLite-fähiger M0-08-Entwicklungs-Standalone-Build trägt noch `version: "0.8.2"`, ein historisches Release-Tarball `v0.8.2` hingegen ist JSON-only.
   - **Verbindliche Lösung:** `scripts/build-server.mjs` schreibt ein schlankes, deterministisches Manifest **`lh-bundle-meta.json`** (`{ "storageEngine": "sqlite", "dbSchemaVersion": 1 }`) in `.next/standalone/` (`M0-08-T1`). `scripts/update-server.sh` (`M0-08-T2`) klassifiziert jedes Bundle (`STANDALONE_DIR`, `PREV_DIR`, `STAGE_DIR`) **primär über `lh-bundle-meta.json`** und nur sekundär (bei fehlendem Meta-File) über Semver:
     - `lh-bundle-meta.json` mit `storageEngine === "sqlite"` und ganzzahliger `dbSchemaVersion >= 1` → **`sqlite`** (eindeutig auch bei `package.json @ 0.8.2`).
     - Kein `lh-bundle-meta.json`, aber `package.json.version >= 0.9.0` → **`sqlite`** (defensiver Fallback).
     - Kein `lh-bundle-meta.json` und `package.json.version < 0.9.0` → **`legacy-json`** (z. B. echtes `v0.8.2`-Release).
     - Korruptes/ungültiges `lh-bundle-meta.json` oder unlesbare Version → **`unknown` (fail-closed: inkompatibel mit SQLite-Profilen)**.
   - Bei identischer `package.json.version` (z. B. `0.8.2` legacy-json → `0.8.2` sqlite im M0-08-Upgrade-Test) blockiert der „already on version“-Frühausstieg nicht, wenn sich die Storage-Fähigkeit ändert (`legacy-json` → `sqlite`) oder `LH_FORCE_UPDATE=1` gesetzt ist.
2. **Effektives `systemd`-Datenverzeichnis, vollständiger Dienststopp, sämtliche Marker & echte Rollback-Readiness (`scripts/update-server.sh`):**
   - `update-server.sh` ermittelt das **tatsächlich von `systemd` genutzte `LH_DATA_DIR`** über `systemctl show -p Environment,EnvironmentFiles,UnsetEnvironment "$SERVICE_NAME"` in exakter `systemd`-Präzedenz (`Environment=` → `EnvironmentFile=` in Reihenfolge → `UnsetEnvironment=`, analog [docs/setup-and-operation.md §6.4](../../setup-and-operation.md#L422-L425)), mit Fail-Closed-Abbruch bei mehrdeutigem/unauflösbarem Pfad (kein Raten von Defaults). Explizites `LH_DATA_DIR` aus der Umgebung dient nur als klar dokumentierter Test-/Operator-Override.
   - **Vollständiger Dienststopp vor finaler Rollback-Prüfung:** In `rollback()` wird der Dienst zuerst vollständig gestoppt (`systemctl stop` + Verifikation, dass weder Unit aktiv noch MainPID am Leben ist), **bevor** `LH_DATA_DIR` auf SQLite-/Recovery-/Migrationsmarker geprüft wird.
   - **Vollständige Marker-Menge:** Prüfung auf `learnharness.db`, `learnharness.db-wal`, `learnharness.db-shm`, `learnharness.db-journal`, `learnharness.db.migrating*`, `.migrating*`, `.restore-rollback-*`, `.restore-committed`, `.restore-stage-*`, `.replace-journal.json` sowie verwaistes `.profile.lock`. Ist mindestens ein SQLite-/Recovery-/Migrations-/Lock-Marker vorhanden und `PREV_CAPABILITY !== "sqlite"` → **Rollback hart blockiert** (Dienst bleibt gestoppt, `standalone.prev` bleibt unangetastet, Diagnose `SQLITE_PUBLISHED_ROLLBACK_BLOCKED`, Exit `1`).
   - **Tatsächliche Betriebsbereitschaft nach erlaubtem Rollback:** Nach `systemctl start` im erlaubten Rollback-Pfad wartet `rollback()` aktiv auf `systemctl is-active --quiet` **und** `GET /api/health` → `200 { ok: true }` (statt blind „Rollback complete“ zu melden).
3. **Deterministische Barriere & konsistente Shutdown-Zeitbudgets beim `SIGTERM`-Nachweis:**
   - Der Linux-Standalone-`SIGTERM`-Test (`M0-08-T3`) nutzt eine **deterministische Barriere** (nachweislich bereits zugelassene In-Flight-Profilarbeit vor dem `SIGTERM`-Signal statt zeitabhängigem Wettlauf).
   - Alle Shutdown-Zeitbudgets sind konsistent zum 15-s-Drain-Budget in [src/server/profile-bootstrap.ts:56](../../../src/server/profile-bootstrap.ts#L56) (`performGracefulProfileShutdown`): `scripts/smoke-server.mjs` wartet beim `SIGTERM`-Teardown bis zu **15 s** (statt bisher 3 s) vor einem etwaigen `SIGKILL`-Fallback; der `SIGTERM`-Test nutzt konsistente Drain-/Exit-Budgets (≥ 20 s).
4. **Beide Plattformen auf demselben finalen Code-Stand + transparente Lückendokumentation:**
   - Vor dem GPT-6.2-Sol-High-Abschlussreview werden **sowohl Windows x64 als auch Linux x64 (Docker `node:26-bookworm`)** auf **exakt demselben finalen Commit-SHA** verifiziert.
   - Plattformbedingt übersprungene Tests (9 POSIX-Tests auf Windows ↔ Windows-spezifische Rename-/Handle-/UNC-Tests auf Linux) sowie noch ausstehende Release-Asset-Prüfungen (macOS ARM64 DMG, Linux AppImage/`.deb`, GitHub Draft Release `verify-release.ts` auf Tag `v0.9.0`) werden im [M0-08-CHECKPOINT.md](../M0-08-CHECKPOINT.md) explizit und ehrlich dokumentiert.

---

## 2. Ticket-Übersicht & Abhängigkeitsgraph (`M0-08-T1`–`M0-08-T5`)

```text
main (bb2afd2e)
  └── m0/m0-08-platform-acceptance
        ├──► M0-08-T1  Runtime-Smoke-Gate (node:sqlite/FTS5/health), Capability-Marker & Leak-Guard
        ├──► M0-08-T2  Upgrade-/Downgrade-/Rollback-Vertrag (scripts/update-server.sh & Doku)
        │         │
        │         ▼
        ├──► M0-08-T3  Linux-Plattformnachweis (Docker Node 26: 9 POSIX-Skips, Build/Smoke, SIGTERM)
        ├──► M0-08-T4  Paketiertes Windows-Electron (Audit 5.4) & isolierte NSIS-Upgrade-Abnahme
        │         │
        │         ▼
        └──► M0-08-T5  Echter Debian-13-LXC/systemd-Nachweis, Paritäts-Volllauf, GPT-Review & M0-Gate
```

| Ticket | Titel | Ownership / Dateien | Benötigt | Mitwirkung / Umgebung |
|---|---|---|---|---|
| [`M0-08-T1`](./issues/M0-08-T1-runtime-smoke-and-capability-marker.md) | Runtime-Smoke-Gate, Capability-Marker & Leak-Guard | `scripts/build-server.mjs`, `scripts/smoke-server.mjs`, `tests/desktop-payload.test.ts` | `main @ bb2afd2e` | Vollautomatisiert |
| [`M0-08-T2`](./issues/M0-08-T2-update-server-upgrade-rollback-contract.md) | Upgrade-/Downgrade-/Rollback-Vertrag (`update-server.sh`) | `scripts/update-server.sh`, `docs/setup-and-operation.md`, `tests/m0-08-update-server-contract.test.ts` | `M0-08-T1` (für `lh-bundle-meta.json`-Format) | Vollautomatisiert (Linux-Bash/Docker) |
| [`M0-08-T3`](./issues/M0-08-T3-linux-docker-posix-skips-and-sigterm.md) | Linux-Plattformlauf (Docker Node 26), 9 POSIX-Skips & `SIGTERM` | `tests/m0-08-standalone-sigterm.test.ts` | `M0-08-T1`, `M0-08-T2` | Docker Desktop (`node:26-bookworm`) |
| [`M0-08-T4`](./issues/M0-08-T4-windows-packaged-electron-and-nsis.md) | Paketiertes Windows-Electron (Audit `5.4`) & NSIS-Upgrade | Build/Packaging + isolierte Abnahme | `M0-08-T1` | Kurze GUI-Bestätigung + isolierte NSIS-Testumgebung |
| [`M0-08-T5`](./issues/M0-08-T5-linux-systemd-and-final-m0-gate.md) | Echter Debian-13-Test-LXC/`systemd`-Nachweis & M0-Gate | Test-Runbook, Vollverifikation auf finalem SHA, Checkpoint, `STATUS.md`, `REVIEWS.md` | `M0-08-T1`–`T4` | Separater Debian-13-Test-LXC (Proxmox) bzw. WSL2-Fallback + Nutzerfreigabe |

---

## 3. Verbindliche Sicherheits- & Arbeitsregeln

- **Produktivdaten-Tabu:** Niemals `%APPDATA%\LearnHarness`, `repo/data` oder das produktive Lern-LXC antasten.
- **Doppel-Isolation für paketiertes Electron (`T4`):** `ELECTRON_RUN_AS_NODE` entfernen; `--user-data-dir=<temp>` **und** `APPDATA`/`LOCALAPPDATA` auf Temp-Ordner umleiten; Vorher-/Nachher-Hash-Prüfung auf `%APPDATA%\LearnHarness`.
- **Workflow-Disziplin:** Höchstens 1 Ticket pro Session; `/tdd`, interner `/code-review`, unabhängiger DeepSeek-Read-only-Ticket-Review je Ticket; kumulativer GPT-6.2-Sol-High-Abschlussreview vor Fast-Forward nach `main`; kein `git push`, kein Start von `M1`.
