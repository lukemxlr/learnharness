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
| [`M0-08-T2`](./m0-08/issues/M0-08-T2-update-server-upgrade-rollback-contract.md) | **OFFEN** | — | — |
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
- **Nächster Schritt (in frischer Session nach `/clear`):** `M0-08-T2` (`scripts/update-server.sh` Upgrade-/Downgrade-/Rollback-Vertrag & Doku) auf Basis von `m0/m0-08-platform-acceptance`.
