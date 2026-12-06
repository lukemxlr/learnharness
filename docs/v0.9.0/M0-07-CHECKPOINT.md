# M0-07 Checkpoint (`m0/m0-07-live-cutover`)

> **Stand:** 2026-12-06  
> **Integrationsbranch:** `m0/m0-07-live-cutover` (abgezweigt von `main` @ `f5bce134`)  
> **Geprüfter Code-Commit:** `a67ec7137279b67b57d3af7f1ccd00fc536057c5` (`M0-07-T1` — DeepSeek-Read-only-Review `GO`)  
> **Laufende Worker:** keine  
> **Merge nach `main` / Push:** nein (erst nach Abschluss aller Tickets `M0-07-T1`–`M0-07-T7` + GPT-6.2-Sol-High-Abschlussreview + Nutzerfreigabe)

---

## 1. Ticket-Status auf `m0/m0-07-live-cutover`

| Ticket | Status | Geprüfter Code-Commit | Review-Nachweis |
|---|---|---|---|
| [`M0-07-T1`](./m0-07/issues/M0-07-T1-decoupling-lifecycle-and-boot.md) | **ERLEDIGT auf `m0/m0-07-live-cutover`** | `a67ec7137279b67b57d3af7f1ccd00fc536057c5` | Interner `/code-review` (Standards + Spec) → 1. DeepSeek-Read-only-Review (`b0be8d16`: `NO-GO`, 4 Befunde) → Fixes → DeepSeek-Read-only-Nachreview (`a67ec713`: **`GO`**, 0 offene Befunde) |
| [`M0-07-T2`](./m0-07/issues/M0-07-T2-stores-queues-and-b09-transactions.md) | **OFFEN (entsperrt)** | — | — |
| [`M0-07-T3`](./m0-07/issues/M0-07-T3-exclusivity-drain-and-file-guards.md) | **OFFEN** *(benötigt `T2`)* | — | — |
| [`M0-07-T4`](./m0-07/issues/M0-07-T4-backup-routes-transfers-and-plugin-reload.md) | **OFFEN** *(benötigt `T3`)* | — | — |
| [`M0-07-T5`](./m0-07/issues/M0-07-T5-electron-wiring-and-graceful-shutdown.md) | **OFFEN (entsperrt, datei-disjunkt zu `T2`–`T4`/`T6`)** | — | — |
| [`M0-07-T6`](./m0-07/issues/M0-07-T6-legacy-cli-guards-and-backfill.md) | **OFFEN** *(benötigt `T2`)* | — | — |
| [`M0-07-T7`](./m0-07/issues/M0-07-T7-e2e-crash-matrix-and-test-cutover.md) | **OFFEN** *(benötigt `T4`, `T5`, `T6`)* | — | — |

---

## 2. Zusammenfassung `M0-07-T1` (`f5bce134..a67ec713`)

### Commits auf `m0/m0-07-live-cutover`
- `2764a0a3` — `feat(m0-07-t1): decouple boot recovery, add profile lifecycle authority and health gate`
- `1338ab4b` — `test(m0-07-t1): add boot/recovery/quarantine acceptance suite and explicit test bootstrap`
- `b0be8d16` — `fix(m0-07-t1): close shutdown admission, enforce BOOT_FAILED state and health barrel`
- `a67ec713` — `fix(m0-07-t1): restore dryrun foreign-lock race test, update proxy-trust health test, clean db import` *(geprüfter GO-Commit)*

### Umgesetzte Architektur- & Sicherheitsverträge
1. **Modul-Entkopplung:** `src/server/backup-guards.ts`, `src/server/backup-recovery-v2.ts` (0 Importe von `stores.ts`, `learner-memory.ts`, `backups.ts`, `backup-guards.ts`), schmaler Pre-Boot-Read-only-Barrel `src/server/profile-health.ts` (dokumentiert in `eslint.config.mjs` & `docs/architecture.md`).
2. **Zentrale `globalThis`-Koordinations-Autorität (`src/store/sqlite/profile-lock.ts`, `src/store/sqlite/queues.ts`):** Kanonische Pfadnormalisierung (`realpathSync.native` + Windows-Case-Folding, geteilt mit `db.ts`), Zustandsmodell (`bootState`, `serviceReady`, Quarantäne, `maintenancePhase`, `activeLongRunningOps`, Shutdown-Admission-Sperre), `ProfileQuarantinedError`/`ProfileNotBootstrappedError` (`503`), `withAllProfileWorkQueues` in kanonischer Ordnung `backup → library → goals → learner → exam-sim → activity`.
3. **Striktes Pre-Ready- & 13-Tabellen-Schema-Gate (`db.ts`, `schema.ts`, `migrate-legacy.ts`):** Reguläre Aufrufer vor `bootState === "ready"` oder bei Quarantäne/Shutdown fail-closed (`503`, 0 DB-/Lock-Dateien angelegt); `openAppDbWithToken` validiert aktiven Exclusive-Token; `ensureAppDbSchema` prüft alle 13 Pflicht-Tabellen auch bei bestehendem `user_version === 1`; `migrateLegacyProfileToSqlite` unterstützt `_exclusiveToken`.
4. **Boot-Sequenz, Shutdown & `/api/health` (`profile-bootstrap.ts`, `instrumentation.ts`, `app/api/health/route.ts`):** Ununterbrochene `withExclusiveProfileLockSync`-Klammer unter dauerhaftem `ProfileOwnerLease` (Recovery V1+V2 → Migration → `openAppDbWithToken` → `ready`); erwartete Boot-Fehler überführen in `BOOT_FAILED`/`PROFILE_LOCKED` ohne ungefangenen Throw und überspringen Catalog/Plugins; `PHASE_PRODUCTION_BUILD` überspringt Boot komplett; Shutdown-Handler schließt Admission, wartet auf aktive Maintenance-/Exclusive-Locks, schließt DBs und gibt Locks frei; `/api/health` unterscheidet `200`, `503 retryable: true` und `503 retryable: false`.

### Verifikation & Review-Ergebnisse
- **Vollständige M0-Suite (`tests/m0-*.test.ts`, 27 Dateien):** **290/290 Tests, 65 Suites, 0 Fehler, 0 Skips (Exit 0)** (inkl. `tests/m0-07-boot-recovery-and-quarantine.test.ts` 22/22 sowie 2-GiB-/256-MiB-/`ENOSPC`-Benchmarks).
- **Fokussierte Nachreview-Suite (`m0-audit-dryrun-hardening`, `proxy-trust`, `m0-07-boot-recovery-and-quarantine`):** **43/43 Tests, 11 Suites, 0 Fehler (Exit 0)** (`proxy-trust.test.ts` 6/6 grün).
- **`npx tsc --noEmit`:** Exit 0.
- **`npx eslint` auf allen geänderten/neuen Dateien:** Exit 0.
- **`graphify update .`:** Exit 0 (Graph aktuell).
- **Unabhängiger DeepSeek-Read-only-Ticket-Review:** **`GO`** auf exakt `a67ec7137279b67b57d3af7f1ccd00fc536057c5` (alle 4 Befunde aus dem Erstreview auf `b0be8d16` geschlossen, 0 neue Befunde).

---

## 3. Konkreter nächster Schritt (nach `/clear`)

- Frische Session starten und **`M0-07-T2`** ([`m0-07/issues/M0-07-T2-stores-queues-and-b09-transactions.md`](./m0-07/issues/M0-07-T2-stores-queues-and-b09-transactions.md)) auf `m0/m0-07-live-cutover` umsetzen (Live-Store-Cutover der 6 vernetzten Stores, `globalThis`-Queues, `initializeRuntimeServices()` in `instrumentation.ts`, vollständige B-09 Cross-Store-Transaktionen, `legacyRepairV080At`-Fix).
- Optional parallel/unabhängig in separater Session (0 Datei-Überlappung): **`M0-07-T5`** (Electron-V2-Verdrahtung, WAL-Snapshot & geordneter Windows-Shutdown).
