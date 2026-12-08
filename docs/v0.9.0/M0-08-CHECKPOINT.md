# M0-08 Checkpoint (`m0/m0-08-platform-acceptance`)

> **Stand:** 2026-12-08  
> **Basis:** `main` @ `bb2afd2e`  
> **Branch:** `m0/m0-08-platform-acceptance` (unpushed)  
> **Laufende Worker:** keine  
> **Merge nach `main` / Push:** Noch nicht integriert; **kein `git push`, kein Start von `M1`**

---

## 1. Ticket-Status auf `m0/m0-08-platform-acceptance`

| Ticket | Status | Geprüfter Code-Commit | Review-Nachweis |
|---|---|---|---|
| [`M0-08-T1`](./m0-08/issues/M0-08-T1-runtime-smoke-and-capability-marker.md) | **ERLEDIGT auf `m0/m0-08-platform-acceptance`** | `66e8fa414ddbc51601558a4c0f7b86310fb83755` | Interner `/code-review` (LF-Normalisierung, `.restore-*`/`.migrating*`-Leak-Guard, `timer.unref?.()`) → Unabhängiger DeepSeek-Read-only-Review (`opencode` / `deepseek/deepseek-flash`, `variant: "max"`): **`GO`** auf `66e8fa41` (0 Blocker; 13/13 `desktop-payload.test.ts`, `tsc`, `eslint`, `smoke-server --electron` & `--isolated` Exit 0) |
| [`M0-08-T2`](./m0-08/issues/M0-08-T2-update-server-upgrade-rollback-contract.md) | **ERLEDIGT auf `m0/m0-08-platform-acceptance`** | `92ec727e61ac54b7c8911092faef9d83f1620d52` | Interner Zwei-Achsen-`/code-review` (Poll-Intervall-Validierung, fail-closed `stop_service_and_verify`, Hot-`-journal`-Replay, `TAG`-Validierung, `\t`-Framing) → DeepSeek-Erstreview `NO-GO` auf `82f7763c` (B1: mehrzeilige `systemctl show -p EnvironmentFiles`-Ausgabe) → TDD-Fix `92ec727e` → Unabhängiger DeepSeek-Re-Review (`opencode` / `deepseek/deepseek-flash`, `variant: "max"`): **`GO`** auf `92ec727e` (0 Blocker; `bash -n`, 12/12 Linux-Vertragstests, `eslint`, `tsc`, `graphify update .` Exit 0) |
| [`M0-08-T3`](./m0-08/issues/M0-08-T3-linux-docker-posix-skips-and-sigterm.md) | **OFFEN** | — | — |
| [`M0-08-T4`](./m0-08/issues/M0-08-T4-windows-packaged-electron-and-nsis.md) | **OFFEN** | — | — |
| [`M0-08-T5`](./m0-08/issues/M0-08-T5-linux-systemd-and-final-m0-gate.md) | **OFFEN** | — | — |

---

## 2. Plattform-Paritätsmatrix (auf finalem Commit-SHA auszufüllen)

| Prüfung | Finaler SHA | Windows x64 (Node 24.22.1 / Electron 44.9.3) | Linux x64 (Docker `node:26-bookworm`) | Debian-13-Test-LXC (`systemd`) |
|---|---|---|---|---|
| `npm test` (Volllauf) | — | Ausstehend | Ausstehend (inkl. 9 POSIX-Skips) | — |
| `tests/m0-*.test.ts` | — | Ausstehend | Ausstehend | — |
| `smoke-server.mjs` (`node:sqlite` + FTS5 + `/api/health`) | — | Ausstehend (`--electron` & `--isolated`) | Ausstehend (`--isolated`) | — |
| `update-server.sh`-Vertrag | — | — | Ausstehend (Mock-Suite) | Ausstehend (real `systemd`) |
| Standalone-`SIGTERM` (deterministische Barriere) | — | N/A (POSIX) | Ausstehend | Ausstehend (`systemctl stop`) |
| Paketiertes Windows-Electron (Audit `5.4`) + NSIS-Upgrade | — | Ausstehend | — | — |

---

## 3. Transparente Dokumentation: Plattformbedingte Skips & Ausstehende Release-Asset-Prüfungen

### 3.1 Plattformbedingt übersprungene Tests (gegenseitige Abdeckung)
- **Unter Windows übersprungen (9 POSIX-Tests → Verifikation in `M0-08-T3` auf Linux):**
  - `tests/atomic-write.test.ts:233`, `tests/claude-code-stream.test.ts:1364`, `tests/claude-code-version-runner.test.ts:35,40,57,62,71`, `tests/learner-image-smoke-lifetime.test.ts:27,43`.
- **Unter Linux übersprungen (Windows-spezifische Tests → Verifikation auf Windows):**
  - `tests/atomic-write.test.ts` (`onWindows`), `tests/m0-audit-exclusion-filters-3-11.test.ts:311,350` (Windows-Read-Lock), `tests/source-access.test.ts:320,347,374` (Windows-Case-Alias/Drive/UNC), `tests/m0-07-e2e-build-and-crash-matrix.test.ts` (Windows-`FileShare::None`-Handle-Test).

### 3.2 Noch ausstehende Release-Asset-Prüfungen (bewusst außerhalb M0-08, vor finalem v0.9.0-Release nach M5)
- macOS ARM64 `.dmg`-Build, Signing/Notarization (CI `macos-26`).
- Linux Desktop `AppImage` + `.deb`-Packaging & `latest-linux.yml` (CI `ubuntu-24.04`).
- GitHub-Draft-Release-Verifikation (`scripts/verify-release.ts`) auf Tag `v0.9.0` (erst nach Version-Bump am Ende von `M5` und Push-Freigabe).

---

## 4. Zusammenfassung `M0-08-T1` (`bb2afd2e..66e8fa41`)

- **Commits auf `m0/m0-08-platform-acceptance`:**
  - `b49f24b8` — `docs(m0-08): add M0-08 platform acceptance plan, tickets T1-T5, and checkpoint`
  - `66e8fa41` — `feat(m0-08-t1): add SQLite/FTS5/health smoke gate, bundle capability metadata, and profile artifact leak guard` *(geprüfter DeepSeek-`GO`-Commit)*
- **Umgesetzt & verifiziert:**
  - `scripts/build-server.mjs`: deterministisches `lh-bundle-meta.json` (`{ "storageEngine": "sqlite", "dbSchemaVersion": 1 }`) + Leak-Guard gegen `learnharness.db*`, `.migrating*`, `.restore-rollback-*`, `.restore-stage-*`, `.restore-committed`, `.replace-journal.json` und `.profile.lock`.
  - `scripts/smoke-server.mjs`: exportierte `verifyBundleStorageMeta` & `verifySqliteFts5Runtime` (`node:sqlite` + FTS5 `unicode61 remove_diacritics 2`, `trigram`, gewichtetes `bm25()`), Live-Prüfung `GET /api/health → 200 {"ok":true}` & `learnharness.db`-Anlage, konsistentes 15-s-`SIGTERM`-Shutdown-Budget + POSIX-`.profile.lock`-Freigabeprüfung (reale POSIX-Ausführung folgt in `M0-08-T3` auf Linux).
  - `tests/desktop-payload.test.ts`: **13/13 Pass, 0 Fail**; `npx tsc --noEmit`, `npx eslint`, `graphify update .` (13.339 Nodes, 41.344 Edges, 343 Communities), `npm run build`, `smoke-provider-runtime.mjs`, `build-server.mjs`, `smoke-server.mjs --electron` & `--isolated`: jeweils **Exit 0**.
  - Unabhängiger DeepSeek-Review (`opencode` / `deepseek/deepseek-flash`, `variant: "max"`): **`GO`** auf `66e8fa414ddbc51601558a4c0f7b86310fb83755` ([M0-08-T1 Independent DeepSeek Ticket Review (66e8fa41)](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3Ab8869dfc-31c1-4a8b-b597-2d9bdf5d8c51%3Adelegate-task%3Am0-08-t1-deepseek-review-66e8fa41)).
- **Nächster Schritt nach `M0-08-T1`:** `M0-08-T2` (erledigt, siehe §5).

---

## 5. Zusammenfassung `M0-08-T2` (`a3eeedac..92ec727e`)

- **Commits auf `m0/m0-08-platform-acceptance`:**
  - `82f7763c` — `feat(m0-08-t2): enforce fail-closed SQLite upgrade, schema, concurrency, and rollback contract in update-server.sh`
  - `92ec727e` — `fix(m0-08-t2): accumulate multi-line systemd EnvironmentFiles/Environment/UnsetEnvironment properties in order` *(geprüfter DeepSeek-`GO`-Commit)*
- **Umgesetzt & verifiziert:**
  - `scripts/update-server.sh`: exklusiver, nicht-blockierender `flock`-Lock (`.update-server.lock`, `UPDATE_ALREADY_IN_PROGRESS`, kein Löschen fremder `STAGE_DIR`); exakte mehrzeilige `systemd`-`Environment=`→`EnvironmentFiles=`→`UnsetEnvironment=`-Auflösung (fail-closed `DATA_DIR_UNRESOLVABLE`, `ENV_FILE`-Fallback nur bei nicht verfügbarem `systemctl show`, validierter expliziter `LH_DATA_DIR`-Override); primäre `lh-bundle-meta.json`- & sekundäre Semver-Klassifikation ohne falschen „already on version“-Abbruch bei `0.8.2 (legacy-json)` → `0.8.2 (sqlite)`; Pre-Upgrade-Downgrade-Guard über alle 11 SQLite-/Migrations-/Recovery-/Lock-Marker sowie tatsächliche `PRAGMA user_version`-Kompatibilitätsprüfung (inkl. uncheckpointetem `-wal` & Hot-`-journal` im privaten Temp-Dir ohne Mutation von `LH_DATA_DIR`); differenziertes `/api/health`-Polling (`200 ok:true`, `503 retryable:true` warten, `503 retryable:false` Fail-Fast inkl. `code`/`error`/`lockPath` & §6.4-Verweis); Fail-Closed-Rollback nach vollständigem Dienststopp + toter `MainPID`-Prüfung, sicherem Swap (`standalone.failed.$$`) und echter Betriebsbereitschaftsprüfung (`is-active` + `/api/health`).
  - `tests/m0-08-update-server-contract.test.ts`: **12/12 Pass, 0 Fail, 0 Skips** unter WSL2 Linux (Node v26.13.1 & unabhängig verifiziert auf Node v24.22.1), sauberer Plattform-Skip unter Windows; `bash -n scripts/update-server.sh` (0 CRLF), `npx eslint`, `npx tsc --noEmit`, `graphify update .` (13.357 Nodes, 41.378 Edges, 362 Communities): jeweils **Exit 0**.
  - `docs/setup-and-operation.md` (§1.2 / §6.3) & `docs/v0.9.0/WORKFLOW.md` (DeepSeek-Provider auf `deepseek/deepseek-flash`, `variant: "max"` aktualisiert).
  - Unabhängige DeepSeek-Read-only-Reviews (`opencode` / `deepseek/deepseek-flash`, `variant: "max"`): Erstreview `NO-GO` (B1) auf `82f7763c` ([M0-08-T2 Independent DeepSeek Ticket Review (82f7763c)](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A3a3826b1-c4f1-405e-b503-f0de17cbe41f%3Adelegate-task%3Am0-08-t2-deepseek-review-82f7763c)) → Re-Review **`GO`** auf `92ec727e61ac54b7c8911092faef9d83f1620d52` ([M0-08-T2 Independent DeepSeek Re-Review (92ec727e)](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3Aecc2373c-a56c-48a1-ab52-f1ca968a1f30%3Adelegate-task%3Am0-08-t2-deepseek-rereview-92ec727e)).
- **Nächster Schritt (in frischer Session nach `/clear`):** `M0-08-T3` (Linux-Plattformlauf Docker Node 26, 9 POSIX-Skips & deterministischer Standalone-`SIGTERM`-Nachweis) auf Basis von `m0/m0-08-platform-acceptance`.
