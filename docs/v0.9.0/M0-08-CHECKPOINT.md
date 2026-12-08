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
| [`M0-08-T1`](./m0-08/issues/M0-08-T1-runtime-smoke-and-capability-marker.md) | **IN ARBEIT** | — | Ausstehend (interner `/code-review` + DeepSeek-Read-only-Review) |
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
