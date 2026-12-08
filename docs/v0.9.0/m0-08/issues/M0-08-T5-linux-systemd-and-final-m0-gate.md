# M0-08-T5 — Echter Debian-13-Test-LXC/`systemd`-Nachweis, Paritäts-Volllauf & M0-Hard-Gate

- **Status:** OFFEN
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

- [ ] Debian-13-Test-LXC/`systemd`-Abnahme vollständig bestanden & protokolliert.
- [ ] Windows x64 und Linux x64 (Node 26) auf **exakt demselben finalen Commit-SHA** grün verifiziert.
- [ ] Plattform-Skips und ausstehende Release-Asset-Prüfungen vollständig und ehrlich dokumentiert.
- [ ] Kumulatives externes GPT-6.2-Sol-High-**`GO`** auf exakt den finalen Commit.
- [ ] Nach Nutzerfreigabe: Fast-Forward nach `main` + Abschlussdoku; M0 Hard Gate abgeschlossen.
