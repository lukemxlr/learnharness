# M0-08-T3 — Linux-Plattformnachweis (Docker Node 26), 9 POSIX-Skips & Standalone-`SIGTERM`

- **Status:** OFFEN
- **Abhängigkeiten:** `M0-08-T1`, `M0-08-T2` + Docker Desktop gestartet (`docker/Dockerfile.test`, `node:26-bookworm`)
- **Plan-Referenz:** [`../m0-08-plan.md`](../m0-08-plan.md)

## Ziel

Vollständiger automatisierter Linux-x64-Nachweis auf der produktiv unterstützten **Node-26-Basis** (`docker/Dockerfile.test` / `scripts/docker-test.ps1`): alle 9 unter Windows übersprungenen POSIX-Tests grün, vollständige M0-Suite + `update-server.sh`-Vertragstests grün, Linux-Standalone-Build & Smoke grün sowie ein deterministischer **Standalone-`SIGTERM`-Nachweis**.

## Erlaubte Dateien

- `[NEW]` `tests/m0-08-standalone-sigterm.test.ts`
- *(nur falls ein realer Linux-Defekt gefunden wird: minimaler TDD-Fix)*

## Verträge & Details

1. **Deterministischer Standalone-`SIGTERM`-Nachweis (`tests/m0-08-standalone-sigterm.test.ts`):**
   - Auf POSIX aktiv (`skip` unter `win32`).
   - Startet reales `.next/standalone/server.js` auf isoliertem `os.tmpdir()`-`LH_DATA_DIR`, verifiziert `GET /api/health` → `200 { ok: true }`, `.profile.lock` und `learnharness.db`.
   - **Fall A (Normalbetrieb + persistenter Write):** Schreibt Daten über HTTP-API → sendet reales OS-`SIGTERM` → geordneter Exit `0` innerhalb des konsistenten Shutdown-Budgets (≤ 20 s) → `.profile.lock` entfernt, `PRAGMA integrity_check === "ok"`, Daten erhalten → unmittelbarer Neustart eines zweiten Standalone-Servers liefert sofort `200 { ok: true }` und liest die Daten.
   - **Fall B (Deterministische Barriere für bereits angenommene Arbeit):** Nutzt eine deterministische Barriere (nachweislich bereits zugelassene/laufende profilverändernde Arbeit in der Profil-Queue vor `SIGTERM`, kein zeitabhängiger Wettlauf) → sendet `SIGTERM` → neue Admission wird sofort mit `503` abgewiesen, die bereits angenommene Arbeit läuft geordnet bis zur sicheren Grenze fertig, DB wird geschlossen, `.profile.lock` entfernt, Exit `0`, Neustart sofort `200 { ok: true }` mit abgeschlossenem Commit.
2. **Linux-Plattformlauf im bestehenden Docker-Setup (`node:26-bookworm`):**
   - `npm ci && npm run plugins:setup`, `npm run typecheck`, `npm run lint`.
   - Vollständiges `npm test` unter Linux: alle **9** unter Windows übersprungenen POSIX-Tests laufen real und bestehen:
     1. `tests/atomic-write.test.ts:233`
     2. `tests/claude-code-stream.test.ts:1364`
     3.–7. `tests/claude-code-version-runner.test.ts:35,40,57,62,71`
     8.–9. `tests/learner-image-smoke-lifetime.test.ts:27,43`
   - Vollständige M0-Suite (`tests/m0-*.test.ts`) + `tests/m0-08-update-server-contract.test.ts` + `tests/m0-08-standalone-sigterm.test.ts`.
   - Linux `npm run build` → `node scripts/smoke-provider-runtime.mjs` → `node scripts/build-server.mjs` → `node scripts/smoke-server.mjs --isolated`.
   - Dokumentation aller unter Linux plattformbedingt übersprungenen Windows-only-Tests (mit Verweis auf deren Windows-Nachweis).

## Abnahmekriterien

- [ ] `tests/m0-08-standalone-sigterm.test.ts` (inkl. deterministischer Barriere & konsistenter Budgets) unter Linux Node 26 grün.
- [ ] Alle 9 unter Windows übersprungenen POSIX-Tests unter Linux Node 26 **PASS** (0 Fail im gesamten `npm test`).
- [ ] Linux `build`, `smoke-provider-runtime`, `build-server`, `smoke-server --isolated` und `m0-08-update-server-contract` **Exit 0**.
- [ ] Interner `/code-review` + unabhängiger DeepSeek-Read-only-Ticket-Review **`GO`**.
