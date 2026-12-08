# M0-08-T3 — Linux-Plattformnachweis (Docker Node 26), 9 POSIX-Skips & Standalone-`SIGTERM`

- **Status:** ERLEDIGT auf `m0/m0-08-platform-acceptance` — externes Ticket-GO auf `82c0c6d3a110ec5e2d15f5f9925d1b175b11d506` (2026-12-08)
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

- [x] `tests/m0-08-standalone-sigterm.test.ts` (inkl. deterministischer Barriere & konsistenter Budgets) unter Linux Node 26 grün.
- [x] Alle 9 unter Windows übersprungenen POSIX-Tests unter Linux Node 26 **PASS** (0 Fail im gesamten `npm test`).
- [x] Linux `build`, `smoke-provider-runtime`, `build-server`, `smoke-server --isolated` und `m0-08-update-server-contract` **Exit 0**.
- [x] Interner `/code-review` + unabhängiger DeepSeek-Read-only-Ticket-Review **`GO`**.

## Abschlussnachweis (2026-12-08)

- Geprüfter Code: `82c0c6d3a110ec5e2d15f5f9925d1b175b11d506`, Diff gegen `da972630`. Interner Standards-/Spec-Review GO; unabhängiger DeepSeek-Max-Review Standards **GO**, Spec **GO**, jeweils 0 Blocker.
- Docker `learnharness-test:node26`, Node 26.13.1 / Debian 12 / linux-amd64: Vollsuite **6.202 Pass, 0 Fail, 9 Windows-only-Skips** (6.211 Tests); separate M0-Suite **435 Pass, 0 Fail, 5 Windows-only-Skips** (440 Tests). Alle neun POSIX-Fälle real PASS. Setup, Build, Typecheck, Lint (1 bekannte Warnung), Provider/Curation/isolierter Smoke und Nach-Test-Smoke Exit 0.
- SIGTERM A/B PASS einschließlich nachweislicher Queue-Admission vor Signal, HTTP 503 bei geschlossener Barriere, Exit 0 innerhalb 20 s, Lock-Freigabe, Integrity und Neustart mit Commit. Ein Abbruch der ursprünglichen HTTP-Antwort beim Exit ist zulässig: Der vollständige Merge nach Neustart belegt die sichere Grenze. Für „sofortigen“ Neustart gibt es keine separate Millisekunden-Assertion; Lock-Freigabe vor Start und Health/Daten werden geprüft (nicht blockierender Review-Hinweis).
- **Begründete Dateierweiterung gemäß Defekt-Ausnahme:** Zusätzlich zum neuen Test wurden ausschließlich vier durch Rot/Grün belegte Stellen geändert: `scripts/build-server.mjs` (konkurrierender Next-Signalhandler), `scripts/run-tests.mjs` (private kuratierte Fixture gegen T7-Neubuild), `tests/m0-07-e2e-build-and-crash-matrix.test.ts` (echte POSIX-After-Commit-Barriere und fehlender Windows-FileShare-Guard), `lib/bounded-form-data.ts` (reproduzierte Upload-RSS-Überschreitung durch vollständige Kopien). Alle Grenzwerte und Daten-/Recovery-Assertions bleiben erhalten. Rohbelege und Umgebung: [Checkpoint](../../M0-08-CHECKPOINT.md) §§6–10; `artifacts/m0-08-t3/verification-report.log`, `final-full.log`, `final-m0.log`.
- Linux-Skips: 1 Atomic-Rename, 1 FileShare.None, 4 Read-Lock, 2 Case-Alias, 1 Drive/UNC. Historischer Windows-Nachweis: M0-07-Checkpoint §9 (`a42a52f2`, code-identisch `c6a0bdba`); Windows auf diesem SHA bleibt T5 offen.
- **Stop am externen T3-Ticket-GO.** T4/T5 und Gesamt-M0 bleiben offen; kein Merge/Push/M1.
- Unabhängiger Review: [M0-08-T3 independent DeepSeek review 82c0c6d3](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A6ffebd8b-c667-4395-91b0-b6a4036fe456%3Adelegate-task%3Am0-08-t3-independent-review-82c0c6d3)
