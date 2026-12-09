# LearnHarness v0.9.0 — Entwicklungsstand (Single Source of Truth)

> **Stand:** 2026-12-09 · **Aktueller Branch:** `m0/m0-08-platform-acceptance` (unpushed). M0-07 auf `main` abgeschlossen; M0-08-T1/T2/T3 auf dem Integrationsbranch mit externem Ticket-GO abgeschlossen. T3-Code: `82c0c6d3a110ec5e2d15f5f9925d1b175b11d506`. **T4:** automatisierte Build-/Smoke-/Packaging-/Audit-`5.4`-Szenarien PASS auf `2dfd25c6` (85 Checks/0 Fail, echter Profilhash unverändert), TDD-Health-Fix; echte NSIS-Upgrade-/Migrations-/Restart-Abnahme in isolierter Sandbox **PASS** (2026-12-09); auch visuelle GUI-Abnahme **PASS** (Host: genau ein Dialog + migrierter Chat/Study Progress; Sandbox: manuelle Sichtprüfung ohne Screenshot); interner Zwei-Achsen-Review und unabhängiger DeepSeek-Ticket-Review **beide GO, 0 Blocker** auf `10c183e8` (+ Code `2dfd25c6`). **Externes Ticket-GO ausstehend. Gesamt-M0/M0-08 bleibt UNVERIFIED; T5 offen. Stop am T4-Gate, kein Merge/Push/M1.**
> **Autoritative Quellen:** [`v0.9.0-conceptual-spec.md`](./v0.9.0-conceptual-spec.md) · [`v0.9.0-implementation-plan.md`](./v0.9.0-implementation-plan.md) · [`v0.9.0-system-diagnosis.md`](./v0.9.0-system-diagnosis.md) · [`WORKFLOW.md`](./WORKFLOW.md)  
> **Audit & Reviews:** [`m0-audit/m0-code-review-report.md`](./m0-audit/m0-code-review-report.md) · [`m0-audit/REVIEWS.md`](./m0-audit/REVIEWS.md) · [`m0-audit/issues/`](./m0-audit/issues/)  
> **M0-07 Planung, Tickets & Checkpoint:** [`m0-07/m0-07-plan.md`](./m0-07/m0-07-plan.md) · [`m0-07/issues/`](./m0-07/issues/) · [`M0-07-CHECKPOINT.md`](./M0-07-CHECKPOINT.md)  
> *(Ersetzt das frühere unversionierte `.scratch/m0-audit/HANDOFF.md` als verbindlichen Stand.)*

---

## 1. Gesamtstatus gegen den Implementierungsplan (`M0`–`M5`)

**Paket 5 abgeschlossen auf `main` (2026-12-06):** Externes GPT-6.2-Sol-High-GO für `T12` (`4.3` + Merge-Deckel-Anteil `3.10`) auf exakt `e19783f709ebf9ce3b548e275e64a9dc518bb3d6` vom Nutzer akzeptiert. Nach Prüfung der Vorfahreneigenschaft (`e19783f7` Vorfahr von `5ffdfc3e`, ausschließlich Doku-Folgecommit `5ffdfc3e`) wurde `m0/paket-5-budgets-streaming-enospc` per Fast-Forward von `81300519` auf `5ffdfc3e` in `main` integriert und auf `main` vollständig unter identischen Testbedingungen verifiziert (**268/268 M0-Tests, 58 Suites, 0 Fehler, 0 Skips**, inkl. 256-MiB-/nahe-2-GiB-Großprofil- und `ENOSPC`-Tests; getrennt `npx tsc --noEmit`, Paket-ESLint, `graphify update .` jeweils Exit 0). `T12` ist **ERLEDIGT auf `main`**. Damit sind **alle 16 Vor-M0-07-Audit-Befunde** (`3.1`–`3.13`, `4.2`–`4.4`) und **alle 5 Pakete (Pakete 1–5)** extern geprüft und auf `main` abgeschlossen. Die allgemeine Legacy-V1-Merge-Transaktionalitätslücke bleibt als separater offener Restpunkt bestehen (§2.4). `M0-07`/`M0-08` bleiben **UNVERIFIED**. Kein Push, kein Start von `M0-07`. Details im [Paket-5-Checkpoint](./PAKET-5-CHECKPOINT.md) und [Review-Protokoll](./m0-audit/REVIEWS.md).

**Paket 4 abgeschlossen auf `main` (2026-12-06):** Externes GPT-6.2-Sol-High-GO für `T11` (`3.5` + Transport-Anteil `3.10`) auf exakt `d0b95c3687b76b57f9f70d208410a1f132c1ab45` vom Nutzer akzeptiert. Nach Prüfung der Vorfahreneigenschaft und des reinen Doku-Folgecommits (`66b17c0b`) wurde `m0/paket-4-atomic-streaming-transport` per Fast-Forward von `d2f6ef64` auf `66b17c0b` in `main` integriert und auf `main` vollständig verifiziert. `T11` ist **ERLEDIGT auf `main`**; `_allowPreUploadedTargetAttachments` ist auf `main` vollständig entfernt. Audit-Befund `3.10` bleibt bis zum Abschluss von `T12` **teilweise offen** (Transport-Anteil erledigt, 256-MiB-Core-Deckel/Streaming-RAM-Spitzen/`ENOSPC` in `T12`). Pakete 1–4 sind auf `main` abgeschlossen. `M0-07`/`M0-08` bleiben **UNVERIFIED**. Kein Push, kein Start von Paket 5. Details im [Paket-4-Checkpoint](./PAKET-4-CHECKPOINT.md) und [Review-Protokoll](./m0-audit/REVIEWS.md).

**Paket 3 abgeschlossen auf `main` (2026-12-06):** Externes GPT-6.2-Sol-GO auf exakt `a4ddcfc5f4fccfac274b8b23e0150425422687cc` vom Nutzer akzeptiert. Nach Prüfung der Vorfahreneigenschaft und reiner Doku-Folgecommits (`7d84f8e7` Re-Review-Start-Checkpoint, `27a8b378` GO-Stop-Doku) wurde `m0/paket-3-merge-semantics` per Fast-Forward von `5d51d0ec` auf `27a8b378` in `main` integriert und auf `main` vollständig verifiziert. `T4`–`T7` sind **ERLEDIGT auf `main`**. Pakete 1–3 sind auf `main` abgeschlossen. Details im [Paket-3-Checkpoint](./PAKET-3-CHECKPOINT.md) und [Review-Protokoll](./m0-audit/REVIEWS.md).

| Meilenstein | Scope laut `v0.9.0-implementation-plan.md` | Status | Bemerkung |
|---|---|---|---|
| **M0 (HARD GATE)** | SQLite-Fundament, v0.8-Migration, V2-Backup/Merge, `local-migrate`, Live-Switch & Voll-Abnahme | **In Arbeit (`M0-07` vollständig ERLEDIGT & verifiziert auf `main` @ `a42a52f2`, externes GPT-6.2-Sol-High-`GO` @ `c6a0bdba`; `M0-08` UNVERIFIED)** | `M0-01`–`M0-06b`, alle 16 Vor-M0-07-Audit-Befunde (Pakete 1–5) und **`M0-07` (`T1`–`T7`)** auf `main` integriert & verifiziert (**`npm test` 6.184/6.193 Pass, 0 Fail, 9 plattformbedingte Windows-POSIX-Skips**; alle 33 `tests/m0-*.test.ts` **426/426 Pass, 0 Skips**; [`M0-07-CHECKPOINT.md`](./M0-07-CHECKPOINT.md), [`REVIEWS.md`](./m0-audit/REVIEWS.md)). Kein Push; **Gesamt-M0-08 bleibt UNVERIFIED; Linux/SIGTERM auf T3-SHA bestanden, T4/T5 offen**. |
| **M1 (Q1)** | Knowledge Graph Entkopplung & `problem.target` | **Nicht gestartet** | Gesperrt durch M0 Hard Gate. |
| **M2 (Q3)** | Study Library Kanonisierung, `DocumentIndex`, `search-index.db` FTS5 & Attachments-GC | **Nicht gestartet** | Gesperrt durch M0 Hard Gate (v0.8.2-Collapse-UI bleibt Pflicht-Randbedingung). |
| **M3 (Q2)** | Flashcards als Kernmodul & FSRS-6-Migration | **Nicht gestartet** | Gesperrt durch M0 + M1 + M2. |
| **M4 (Q4)** | Tutor-/Exam-Regelkreise, Code-Ehrlichkeit & Prompt-Entschlackung | **Nicht gestartet** | Gesperrt durch M0 + M1 + M2. |
| **M5 (Q5)** | 5-Bereich-UX, adaptives `Today`, `Progress`-Tabs & Onboarding | **Nicht gestartet** | Gesperrt durch M1–M4. |

> **Abgleich Plan vs. reale Granularität in M0:** Der ursprüngliche Plan gliederte M0 in `Task 0.1–0.5`. Um die Isolation vor dem Live-Cutover strikt zu wahren, wurde M0 sauber in isolierte Commits `M0-01` bis `M0-06b` aufgeteilt; der Live-Cutover (`Task 0.3`/`0.4`-Verdrahtung) liegt in **`M0-07`** und die finale Plattform-Abnahme (`Task 0.5`) in **`M0-08`**. Fachliche Anforderungen aus Spec und Plan sind unverändert.

---

## 2. Detailstand Meilenstein 0 (`main` @ `e19783f7` + Abschlussdoku)

### 2.1 Abgeschlossen & verifiziert auf `main`

| Baustein | Commit(s) | Status | Inhalt / Nachweis |
|---|---|---|---|
| `M0-01` | `514a771b` | Umgesetzt (isoliert) | SQLite Connection-Manager, Schema v1, Savepoints, Snapshots |
| `M0-02` | `26f09c6e` | Umgesetzt (isoliert) | SQLite `ChatStore` & `JobStore` + Paritätstests |
| `M0-03` | `096ca5d5` | Umgesetzt (isoliert) | SQLite `LearnerStore`, `ActivityIndexStore`, `globalThis`-Queues |
| `M0-04` | `e27f8951` | Umgesetzt (isoliert) | SQLite `GoalsStore` & `ExamSimStore` + Paritätstests |
| `M0-05` | `c8ac8ff0` | Umgesetzt (isoliert) | Crash-sichere Legacy-v0.8.2→SQLite-Migration (`migrate-legacy.ts`) |
| `M0-06a` | `77c3c926` | Umgesetzt (isoliert) | V2-Backup-Export, Streaming-Replace-Restore & Crash-Recovery (`backups-v2.ts`) |
| `M0-06b` | `86be9a70` | Umgesetzt (isoliert) | Transaktionaler SQLite-Merge-Restore & v0.9 Desktop→Server (`local-migrate-v2.cjs`) |
| **Audit `3.1–3.3`** | `fa6ca3b3` | **ERLEDIGT (externes GO)** | `.profile.lock`, Dry-Run-Isolation, atomare Legacy-Veröffentlichung, persistente WAL-Journal-Phase, Doku `docs/setup-and-operation.md` §6.4 |
| **`T1` (`3.13`)** | `e1c82c88`, `e1c86be0` → `b1829546` | **ERLEDIGT (externes GO)** | Desktop-Erkennung kleiner Profile & Legacy-`activity-index.json` inkl. regulärer `notes.extracted.json`/`meta.json`-Anhänge |
| **`T2` (`3.4`)** | `ac0c95b6`, `5d3f1a80`, `d5ca9d0c` → `b1829546` | **ERLEDIGT (externes GO)** | Vollständige Anhangsintegrität bei V2-Export & Replace-/Merge-Aktivierung inkl. `notes.extracted.json`/`meta.json` & pfadweiser Dry-Run/Live-Merge-Parität |
| **`T3` (`4.2`)** | `2cbca5f9` | **ERLEDIGT (externes GO, Fast-Forward auf main)** | Windows-sichere TAR-Pfade, Case-Kollisionen, Aliase und reservierte Gerätenamen inklusive `CONIN$`/`CONOUT$` |
| **`T8` (`3.11`)** | `2cbca5f9` | **ERLEDIGT (externes GO, Fast-Forward auf main)** | Server-/Desktop-Ausschlussfilter, V1-Checksum-Toleranz, reguläre Anhänge erhalten; konkrete Restore-/Rollback-Regressionen geschlossen |
| **`T9` (`3.12`)** | `52c7e988`, `65227038`, `deca95c6`, `1d40751e` | **ERLEDIGT (externes GO, Fast-Forward auf main)** | Transaktions-/Event-Parität, scoped DB-/TagStore-Handles und Iterator-Cleanup, Legacy-modifiedAt, Zukunftsschema vor WAL, Busy-Snapshot-Abweisung |
| **`T10` (`4.4`)** | `cd3876d2`, `852155ac` → `1d40751e` | **ERLEDIGT (externes GO, Fast-Forward auf main)** | Deterministische Tie-Breaks, konsistentes getChat im Read-TX, gemeinsame/versionierte ExamSim-Summary |
| **`T4` (`3.6`)** | `3ac02107`, `d7bd084f`, `3e58727c` → `a4ddcfc5` | **ERLEDIGT (externes GO, Fast-Forward auf main)** | Evidenz-ID-Remapping in Watchpoints/Observations, Erhalt von Zielreferenzen und Korrekturreihenfolge; widersprüchliche Historien atomar abgewiesen |
| **`T5` (`3.7`)** | `480ac11a`, `7366c56d` → `a4ddcfc5` | **ERLEDIGT (externes GO, Fast-Forward auf main)** | Vollständiger Study-Library-Merge-Plan inkl. finalem Pfadbaum, Dateiquellen und Stable-ID-Moves |
| **`T6` (`3.8`)** | `50838f16` → `a4ddcfc5` | **ERLEDIGT (externes GO, Fast-Forward auf main)** | Graph-/Chat-Merge-Parität zum Altimport inkl. verschachtelter Chat-Zeitstempel und Recovery defekter bestehender `sources.json` |
| **`T7` (`3.9`)** | `2a269aa5`, `fbcb6859`, `d7bd084f` → `a4ddcfc5` | **ERLEDIGT (externes GO, Fast-Forward auf main)** | Semantische DB-Payload-/Summary-/`errorSplit`-Prüfung vor Aktivierung sowie Legacy-Snapshot-SHA-256- und Ziel-ID-Konfliktvalidierung |
| **`T11` (`3.5` + Transport-Anteil `3.10`)** | `ba287a71`, `efe2094a`, `3cefadf4`, `d7e0089c`, `0f6e20bb`, `aacdf9ba`, `71adf57e` → `d0b95c36` | **ERLEDIGT (externes GO, Fast-Forward auf main)** | Atomarer, gestreamter Desktop→Server-Multi-Part-Transport ohne Anhangs-Vorabuploads, Entfernung `_allowPreUploadedTargetAttachments`, Abbau `Map<string, Buffer>`, bytegenaue SQLite-Snapshot-Verifikation |
| **`T12` (`4.3` + Merge-Deckel-Anteil `3.10`)** | `a4c75a7f`, `bd40e91e`, `a8d58428`, `58e523df`, `4994c3b6`, `cf2f6c06`, `adc356ac` → `e19783f7` | **ERLEDIGT (externes GO, Fast-Forward auf main)** | 256-MiB-Core-Deckel nach Merge/Replace (Dry-Run & Live identisch, inkl. Symlink-/Junction-Schutz), Single-Pass-Streaming-Export, SQLite-`.iterate()`, On-Disk-SQLite-Scratch-Index (UTF-16LE-BLOB) für Graph-JSONL-Merges, Disk-Space-Budget, Zero-Alloc-Swap-Fenster, Commit-Marker `.restore-committed` & `ENOSPC`-Härtung |

**Letzte Gesamtprüfung auf `main` (`a42a52f2`, Code/Tests identisch zu `c6a0bdba` / Produktionscode `f9edf06e`, 2026-12-08):**
- **Vollständiges `npm test`** (`NODE_OPTIONS="--max-old-space-size=4096"`): **6.193 Tests, 875 Suites, 6.184 Pass, 0 Fail, 0 Cancelled, 9 plattformbedingte Windows-POSIX-Skips (Exit 0)** (1× POSIX-Dateimodus in `atomic-write`, 1× Windows-IPC-Abbruch-Timing, 5× POSIX-CLI-Version-Probe/`PATH`, 2× POSIX-Prozessgruppen-Signale — alle 0 Skips im M0-Scope).
- **Vollständige M0-Suite** (alle 33 `tests/m0-*.test.ts`, `--test-concurrency=2`, `NODE_OPTIONS="--max-old-space-size=4096"`): **426/426 Pass, 104 Suites, 0 Fail, 0 Skips (Exit 0)** inkl. realem `next build` (145,9 s, 0 Profil-Artefakte), Standalone-Multi-Bundle-HTTP-E2E, `SIGKILL`-Crash-Matrix, SQLite-Write-Latenzen (Mediane 7,03–8,19 ms, Max ≤ 10,27 ms < 25 ms), 64,10-MiB-Streaming-RSS-Deltas (Download 29,65 MiB, Restore 13,57 MiB) und T12 Near-2-GiB-Benchmarks (`export` 269,2 MiB, `replace` 287,5 MiB, `merge` 285,0 MiB RSS; 245,4-MiB-`coverage.jsonl` 440,1 MiB RSS).
- **Statische & Graph-Gates:** `node --check electron/local-migrate-v2.cjs`, `npx tsc --noEmit`, `npm run lint` (0 Fehler, 1 vorbestehende Warnung) und `graphify update .` (13.334 Nodes, 41.333 Edges, 346 Communities): jeweils **Exit 0**.
- **Plattform-Nachweise für `M0-08`:** Docker/Linux und echter Standalone-SIGTERM-Nachweis auf `82c0c6d3` abgeschlossen (T3, POSIX 9/9 PASS). Paketiertes Windows-Electron (T4) auf `2dfd25c6`: Build/Packaging/Smokes Exit 0, Audit-`5.4`-Szenarien S1–S4 **85/85 Checks PASS**, TDD-Health-Fix, reale Profile unverändert; echte NSIS-Installation/Upgrade, SQLite-Migration, Quit/Restart/Final in isolierter Sandbox und visuelle GUI-Abnahme **PASS**; interner und unabhängiger Review **GO, 0 Blocker** auf `10c183e8` (+ Code `2dfd25c6`), externes Ticket-GO ausstehend. Reales systemd und finale Windows/Linux-Parität auf gleichem SHA (T5) bleiben offen.

**Befristete Übergangs-Ausnahme (`T11` — auf `main` entfernt):**
- `_allowPreUploadedTargetAttachments: true` in `src/server/backups-v2.ts` (samt ungenutztem `fallbackDir`) ist auf `main` (`d0b95c36`) **vollständig entfernt**.

---

### 2.2 Verbleibende Vor-M0-07-Tickets

**Keine offenen Vor-M0-07-Tickets mehr.** Alle 12 Tickets (`T1`–`T12`) bzw. **alle 16 Vor-M0-07-Audit-Befunde** (`3.1`–`3.13`, `4.2`–`4.4`) sind extern geprüft und per Fast-Forward auf `main` abgeschlossen. Kein Start von `M0-07` in dieser Session.

---

### 2.3 `M0-07` abgeschlossen & `M0-08` auf Integrationsbranch

- **`M0-07` (Live-Umstellung & Exklusivitäts-Durchsetzung): ERLEDIGT & verifiziert auf `main` (`a42a52f2`, Fast-Forward aus `m0/m0-07-live-cutover`, kumulatives externes GPT-6.2-Sol-High-`GO` @ `c6a0bdba`, unpushed).** Architektur- und Testplan: [`m0-07/m0-07-plan.md`](./m0-07/m0-07-plan.md) · Checkpoint: [`M0-07-CHECKPOINT.md`](./M0-07-CHECKPOINT.md):
  - [`M0-07-T1`](./m0-07/issues/M0-07-T1-decoupling-lifecycle-and-boot.md) — Entkopplung, Profil-Lifecycle, Boot-Sequenz & Health-Gate (`4.1`, `5.2`) — **ERLEDIGT auf `main`** (`a67ec713`, DeepSeek-Review `GO`)
  - [`M0-07-T2`](./m0-07/issues/M0-07-T2-stores-queues-and-b09-transactions.md) — Live-Store-Cutover, `globalThis`-Queues & B-09-Transaktionen (`5.3`, Task 0.3 / B-09) — **ERLEDIGT auf `main`** (`3dc6687e`, DeepSeek-Review `GO`)
  - [`M0-07-T3`](./m0-07/issues/M0-07-T3-exclusivity-drain-and-file-guards.md) — Exklusivitäts-Gate, vollständiger Async-Drain & Dateischreiber-Guards (`4.1`, `5.1`) — **ERLEDIGT auf `main`** (`0592a9a1`, DeepSeek-Review `GO`)
  - [`M0-07-T4`](./m0-07/issues/M0-07-T4-backup-routes-transfers-and-plugin-reload.md) — Backup-API-Routen, Transfer-Lebensdauer & atomarer Plugin-Reload (`4.1`, `5.3`, §2.4-Live-Ablösung) — **ERLEDIGT auf `main`** (`43a214aa`, DeepSeek-Review `GO`)
  - [`M0-07-T5`](./m0-07/issues/M0-07-T5-electron-wiring-and-graceful-shutdown.md) — Electron-V2-Verdrahtung, WAL-sicherer Snapshot & geordneter Windows-Shutdown (`5.2`, `5.4`-Code) — **ERLEDIGT auf `main`** (`bf679825`, DeepSeek-Review `GO`)
  - [`M0-07-T6`](./m0-07/issues/M0-07-T6-legacy-cli-guards-and-backfill.md) — Legacy-CLI-Fail-Closed-Guards (`migration.ts`) & `backfill-graph.ts` (§2.4) — **ERLEDIGT auf `main`** (`48382315`, DeepSeek-Review `GO`)
  - [`M0-07-T7`](./m0-07/issues/M0-07-T7-e2e-crash-matrix-and-test-cutover.md) — Bestands-Test-Cutover, echte Crash-/Build-/Multi-Route-E2E-Abnahme & M0-07-Gate (`4.1`, `5.1`–`5.4`-Code) — **ERLEDIGT auf `main`** (`7b5ddfc9` DeepSeek-Ticket-`GO`; kumulatives externes GPT-6.2-Sol-High-M0-07-Release-Gate **`GO`** @ `c6a0bdba`, Fast-Forward `a42a52f2`)
- **`M0-08` (Plattform- & Voll-Abnahme): IN ARBEIT, insgesamt UNVERIFIED.** T1 `66e8fa41`, T2 `92ec727e`, T3 `82c0c6d3` mit externem Ticket-GO auf `m0/m0-08-platform-acceptance`; nicht nach main integriert. T3: Linux-Vollsuite 6.202 Pass / 0 Fail / 9 Windows-only-Skips, separate M0-Suite 435 Pass / 0 Fail / 5 Skips, POSIX 9/9 und deterministischer Standalone-SIGTERM A/B PASS. Interner sowie unabhängiger DeepSeek-Standards-/Spec-Review GO, 0 Blocker. **T4:** TDD-Fix `2dfd25c6` (paketierter Health-Probe mit Desktop-Capability-Header), Build-/Packaging-Kette 10/10 Exit 0, paketierte Audit-`5.4`-Szenarien S1–S4 **85 Checks / 0 Fail** auf `dist/win-unpacked/LearnHarness.exe`, echte Profile vor/nach identisch. **Echte NSIS-Abnahme PASS (2026-12-09):** v0.8.2-Installation, M0-08-Upgrade, SQLite-Migration, Quit, Restart, Final-Verifikation, Lock/DB/Integrity/Chat/Evidenz; Resume ohne Reinstall abgeschlossen (`copied=True`). Erster Sandbox-Lauf deckte eine **Harness**-Lücke auf (externe `/api`-Probe gegen capability-gated v0.8.2 → korrekt 403; Runner nutzt jetzt trusted Main-Log/Public-Page-Readiness, kein App-Defekt, keine Sicherheitsabschwächung). Visuelle GUI-Abnahme **PASS** (Screenshot-Evidenz + manuelle Sandbox-Bestätigung ohne Screenshot). Interner Zwei-Achsen-Review und unabhängiger DeepSeek-Ticket-Review **GO, 0 Blocker** auf `10c183e8` (+ Code `2dfd25c6`); nur noch **externes Ticket-GO** ausstehend. **T5 offen**, darunter finaler Windows-Gleich-SHA-Nachweis, Debian-13-LXC/systemd und kumulativer Abschlussreview. [M0-08-Checkpoint](./M0-08-CHECKPOINT.md) §11. Stop am T4-Gate; kein Merge/Push/M1.

---

### 2.4 Separater offener Restpunkt: allgemeine Legacy-V1-Merge-Transaktionalität

- **Status: ERLEDIGT auf `main` (`M0-07-T4` @ `43a214aa`, `M0-07-T6` @ `48382315` + Abschlussreview-Härtung bis `f9edf06e` / `c6a0bdba`, externes GPT-6.2-Sol-High-`GO`, Fast-Forward nach `main` @ `a42a52f2`).** Legacy-V1-Merge (`backups.ts::restoreFromEntries`, `migration.ts::importProfile`) besitzt bewusst keine Gesamttransaktion über Core-Import, Study Library und weitere Dateien.
- **Umgesetzte Entscheidung (Architekturreview GPT 6.2 Sol High):** Keine nachträgliche Gesamttransaktion im abgelösten V1-JSON-Merge-Pfad. Stattdessen sind in `M0-07-T4` alle Live-Routen und Server-Exports vollständig auf die transaktionale V2-Engine umgestellt (inkl. Entkopplung von `backups-v2.ts` und früher Ablehnung inkompatibler v0.8-Desktop-Previews vor dem ersten Anhangs-Upload), und in `M0-07-T6` sind `migration.ts::importProfile()` (Owner-Lease + Ablehnung bei `learnharness.db*`/`.restore-rollback-*`/`.restore-committed`/`.migrating-*`/`.profile.lock`), `migration.ts::exportProfile()` (strikt read-only auf `--source`, Ablehnung bei SQLite-/gelockten Quellen + Pre-/Post-Export-TOCTOU- & Read-Time-ABA-Verifikation inkl. `library/catalog.json` & `attachments/<id>.meta.json`), `scripts/migrate-profile.mjs` (Exit-Code `1` + strukturiertes `--json`-Fehlerformat) sowie `scripts/backfill-graph.ts` (`stores.chatStore` + `bootstrapProfileStorage(PATHS.data)` + `closeAllAppDbs()`/`releaseAllProfileLocks()`) fail-closed abgesichert.
- **Ehrlich dokumentierte Resteinschränkungen:**
  1. Das Offline-CLI (`scripts/migrate-profile.mjs` / `src/server/migration.ts`) bleibt eine reine Offline-v0.8-JSON-Pipeline **ohne** domänenübergreifende Gesamttransaktion (bei Absturz mitten im `--apply` auf ein v0.8-JSON-Verzeichnis bleiben bereits geschriebene JSON-/Library-Dateien stehen; wiederholtes `--apply` ist jedoch idempotent). Für v0.9-SQLite-Profile ist ausschließlich der transaktionale V2-Backup-/Restore-Pfad zulässig.
  2. Umgeht ein älterer v0.8-Desktop-Client den regulären Dry-Run und ruft direkt `POST /api/attachments` auf, sind diese generischen Uploads serverseitig nicht von regulären Chat-/Goal-Uploads unterscheidbar und bleiben bis zur Attachments-GC (M2) unreferenzierte Waisen, während der nachfolgende `POST /api/backups/import` weiterhin fail-closed ablehnt.

---

## 3. Verbindliche Arbeits- & Sicherheitsregeln

- **Produktivdaten-Tabu:** Niemals echte Profile (`%APPDATA%\LearnHarness`, `repo/data`) antasten — immer isolierte Temp-Profile (`LH_DATA_DIR`).
- **PowerShell 5.1 & Tests:** `;` statt `&&`; gezielte Tests via `node --import tsx --test ...`; große Builds/Suiten mit `$env:NODE_OPTIONS="--max-old-space-size=4096"`.
- **Graphify:** Nach Codeänderungen im Repo `& "$env:LOCALAPPDATA\Graphify\venv\Scripts\graphify.exe" update .` aus `repo/` ausführen.
- **Git-Disziplin:** Kein `git push` und kein Start von `M0-07` ohne explizite Nutzerfreigabe.
- **Housekeeping:** Abgeschlossene, saubere und sicher integrierte Worker-Worktrees/Branches gemäß Paket-Checkpoint aufgeräumt; fremde Änderungen und Beta-Worktree erhalten.
