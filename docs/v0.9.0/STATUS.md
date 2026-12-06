# LearnHarness v0.9.0 — Entwicklungsstand (Single Source of Truth)

> **Stand:** 2026-12-06 · **Git-Branch:** `m0/paket-5-budgets-streaming-enospc` (Basis `main` @ `81300519`, **noch nicht in `main` gemergt**) · Paket 5 (`T12`) mit externem Paket-GO (GPT 6.2 Sol High) auf exakt `e19783f709ebf9ce3b548e275e64a9dc518bb3d6` (Doku-Folgecommit auf Paketbranch), unpushed.
> **Autoritative Quellen:** [`v0.9.0-conceptual-spec.md`](./v0.9.0-conceptual-spec.md) · [`v0.9.0-implementation-plan.md`](./v0.9.0-implementation-plan.md) · [`v0.9.0-system-diagnosis.md`](./v0.9.0-system-diagnosis.md) · [`WORKFLOW.md`](./WORKFLOW.md)  
> **Audit & Reviews:** [`m0-audit/m0-code-review-report.md`](./m0-audit/m0-code-review-report.md) · [`m0-audit/REVIEWS.md`](./m0-audit/REVIEWS.md) · [`m0-audit/issues/`](./m0-audit/issues/)  
> *(Ersetzt das frühere unversionierte `.scratch/m0-audit/HANDOFF.md` als verbindlichen Stand.)*

---

## 1. Gesamtstatus gegen den Implementierungsplan (`M0`–`M5`)

**Paket 5 abgeschlossen auf Paketbranch `m0/paket-5-budgets-streaming-enospc` (2026-12-06, noch nicht auf `main` gemergt):** Externes GPT-6.2-Sol-High-GO für `T12` (`4.3` + Merge-Deckel-Anteil `3.10`) auf exakt `e19783f709ebf9ce3b548e275e64a9dc518bb3d6`. Auf `e19783f7` vollständig verifiziert (**268/268 M0-Tests, 58 Suites, 0 Fehler, 0 Skips**, getrennt `npx tsc --noEmit`, Paket-ESLint, `git diff --check`, `graphify update .` jeweils Exit 0). `T12` ist **ERLEDIGT auf Paketbranch** (alle 16 Vor-M0-07-Audit-Befunde extern geschlossen: 14 auf `main`, `4.3` + Restanteil `3.10` auf Paketbranch `m0/paket-5-budgets-streaming-enospc`). Gemäß Nutzerauftrag am externen Paket-GO gestoppt: **kein Merge nach `main`, kein Push, kein Start von `M0-07`**. `M0-07`/`M0-08` bleiben **UNVERIFIED**. Details im [Paket-5-Checkpoint](./PAKET-5-CHECKPOINT.md) und [Review-Protokoll](./m0-audit/REVIEWS.md).

**Paket 4 abgeschlossen auf `main` (2026-12-06):** Externes GPT-6.2-Sol-High-GO für `T11` (`3.5` + Transport-Anteil `3.10`) auf exakt `d0b95c3687b76b57f9f70d208410a1f132c1ab45` vom Nutzer akzeptiert. Nach Prüfung der Vorfahreneigenschaft und des reinen Doku-Folgecommits (`66b17c0b`) wurde `m0/paket-4-atomic-streaming-transport` per Fast-Forward von `d2f6ef64` auf `66b17c0b` in `main` integriert und auf `main` vollständig verifiziert. `T11` ist **ERLEDIGT auf `main`**; `_allowPreUploadedTargetAttachments` ist auf `main` vollständig entfernt. Audit-Befund `3.10` bleibt bis zum Abschluss von `T12` **teilweise offen** (Transport-Anteil erledigt, 256-MiB-Core-Deckel/Streaming-RAM-Spitzen/`ENOSPC` in `T12`). Pakete 1–4 sind auf `main` abgeschlossen. `M0-07`/`M0-08` bleiben **UNVERIFIED**. Kein Push, kein Start von Paket 5. Details im [Paket-4-Checkpoint](./PAKET-4-CHECKPOINT.md) und [Review-Protokoll](./m0-audit/REVIEWS.md).

**Paket 3 abgeschlossen auf `main` (2026-12-06):** Externes GPT-6.2-Sol-GO auf exakt `a4ddcfc5f4fccfac274b8b23e0150425422687cc` vom Nutzer akzeptiert. Nach Prüfung der Vorfahreneigenschaft und reiner Doku-Folgecommits (`7d84f8e7` Re-Review-Start-Checkpoint, `27a8b378` GO-Stop-Doku) wurde `m0/paket-3-merge-semantics` per Fast-Forward von `5d51d0ec` auf `27a8b378` in `main` integriert und auf `main` vollständig verifiziert. `T4`–`T7` sind **ERLEDIGT auf `main`**. Pakete 1–3 sind auf `main` abgeschlossen. Details im [Paket-3-Checkpoint](./PAKET-3-CHECKPOINT.md) und [Review-Protokoll](./m0-audit/REVIEWS.md).

| Meilenstein | Scope laut `v0.9.0-implementation-plan.md` | Status | Bemerkung |
|---|---|---|---|
| **M0 (HARD GATE)** | SQLite-Fundament, v0.8-Migration, V2-Backup/Merge, `local-migrate`, Live-Switch & Voll-Abnahme | **In Arbeit (Vor-M0-07-Audit vollständig extern geschlossen; Paket 5 auf Paketbranch vor Main-Merge)** | `M0-01`–`M0-06b` isoliert auf `main` (Live-Stores in `src/server/stores.ts` noch **nicht** umgestellt). Vor-M0-07-Audit: **14 von 16 Befunden auf `main`** (`3.1`–`3.9`, `3.11`–`3.13`, `4.2`, `4.4`), **2 verbleibende Befunde (`4.3` + Restanteil `3.10` in `T12`) mit externem GO auf Paketbranch `m0/paket-5-budgets-streaming-enospc` @ `e19783f7`** (noch nicht in `main` gemergt). `M0-07`/`M0-08` bleiben **UNVERIFIED**. |
| **M1 (Q1)** | Knowledge Graph Entkopplung & `problem.target` | **Nicht gestartet** | Gesperrt durch M0 Hard Gate. |
| **M2 (Q3)** | Study Library Kanonisierung, `DocumentIndex`, `search-index.db` FTS5 & Attachments-GC | **Nicht gestartet** | Gesperrt durch M0 Hard Gate (v0.8.2-Collapse-UI bleibt Pflicht-Randbedingung). |
| **M3 (Q2)** | Flashcards als Kernmodul & FSRS-6-Migration | **Nicht gestartet** | Gesperrt durch M0 + M1 + M2. |
| **M4 (Q4)** | Tutor-/Exam-Regelkreise, Code-Ehrlichkeit & Prompt-Entschlackung | **Nicht gestartet** | Gesperrt durch M0 + M1 + M2. |
| **M5 (Q5)** | 5-Bereich-UX, adaptives `Today`, `Progress`-Tabs & Onboarding | **Nicht gestartet** | Gesperrt durch M1–M4. |

> **Abgleich Plan vs. reale Granularität in M0:** Der ursprüngliche Plan gliederte M0 in `Task 0.1–0.5`. Um die Isolation vor dem Live-Cutover strikt zu wahren, wurde M0 sauber in isolierte Commits `M0-01` bis `M0-06b` aufgeteilt; der Live-Cutover (`Task 0.3`/`0.4`-Verdrahtung) liegt in **`M0-07`** und die finale Plattform-Abnahme (`Task 0.5`) in **`M0-08`**. Fachliche Anforderungen aus Spec und Plan sind unverändert.

---

## 2. Detailstand Meilenstein 0 (`main` @ `d0b95c36` + Abschlussdoku)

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

**Letzte Gesamtprüfung auf `main` (`66b17c0b`, Code identisch zu `d0b95c36`, 2026-12-06):**
Auf `main` @ `66b17c0b`: **234/234 M0-Tests, 51 Suites, 0 Fehler, 0 Skips, Exit 0** (`node --import tsx --test` auf allen 23 `tests/m0-*.test.ts`); getrennt danach `npx tsc --noEmit`, `npx eslint` auf allen 9 TS-Dateien des Paket-Diffs `d2f6ef64..66b17c0b`, `node --check electron/local-migrate-v2.cjs` und `graphify update .`: jeweils **Exit 0**. Graphify meldet keine Code-Topologieänderung.

**Befristete Übergangs-Ausnahme (`T11` — auf `main` entfernt):**
- `_allowPreUploadedTargetAttachments: true` in `src/server/backups-v2.ts` (samt ungenutztem `fallbackDir`) ist auf `main` (`d0b95c36`) **vollständig entfernt**.

---

### 2.2 Verbleibende Vor-M0-07-Tickets (Paket 5)

**Paket 5 (`T12`) ERLEDIGT auf Paketbranch `m0/paket-5-budgets-streaming-enospc` @ `e19783f7` (externes GO, noch nicht nach `main` gemergt).** Gestoppt vor Main-Merge; kein Push, kein Start von `M0-07`.

| Ticket | Audit-ID | Schwere | Kurzbeschreibung | Hauptdateien | Blockiert durch | Paket |
|---|---|---|---|---|---|---|
| [`T12`](./m0-audit/issues/T12-4.3-3.10-merge-core-cap-streaming-and-enospc.md) | `4.3` + Restanteil `3.10` | Hoch / Mittel | 256-MiB-Core-Deckel nach Merge/Replace, Streaming-Export/Merge-RAM-Spitzen, Disk-Space-Budget & `ENOSPC`-/Recovery-Härtung | `src/server/backups-v2.ts`, `src/server/backup-archive.ts`, `src/server/library.ts` | `T3`–`T8`, `T11` | **Paket 5 — ERLEDIGT auf Paketbranch (`e19783f7`, externes GO; noch nicht auf `main`)** |

**Letzte Gesamtprüfung auf Paketbranch `m0/paket-5-budgets-streaming-enospc` (`e19783f7`, 2026-12-06):**
**268/268 M0-Tests, 58 Suites, 0 Fehler, 0 Skips, Exit 0** (`node --import tsx --test --test-concurrency=2` auf allen 26 `tests/m0-*.test.ts`); getrennt danach `npx tsc --noEmit`, `npx eslint` auf allen 6 Paket-5-TS-Dateien, `git diff --check main..HEAD` und `graphify update .`: jeweils **Exit 0**. Nach `e19783f7` ausschließlich Dokumentations-Folgecommit.

---

### 2.3 Separat nach Abschluss von `T3`–`T12` (nicht vorziehen)

- **`M0-07` (Live-Umstellung & Exklusivitäts-Durchsetzung): UNVERIFIED.** Audit-Pflichtbedingungen `4.1` (Recovery-Kollision / Windows-Handles), `5.1` (Profilzugriff-Durchsetzung, Drain, Queue-Reihenfolge `Learner → ExamSim`), `5.2` (Boot-Reihenfolge unter exklusivem Lease), `5.3` (geschlossene Umschaltung aller Backup-Routen, Store-Bindings, Queues & Folgeaktionen).
- **`M0-08` (Plattform- & Voll-Abnahme): UNVERIFIED.** Audit-Pflichtbedingung `5.4` (paketiertes Windows-Electron mit genau einem IPC-Dialog, Origin-Bindung, WAL-Handling; Linux/`systemd`-Plattformtests) sowie vollständiges M0-Gate (`npm test`, `npm run build`, Smokes).

---

### 2.4 Separater offener Restpunkt: allgemeine Legacy-V1-Merge-Transaktionalität

- **Status: OFFEN, separat zu disponieren; kein Teil des abgeschlossenen Pakets 1.** Legacy-V1-Merge besitzt keine Gesamttransaktion über Core-Import, Study Library und weitere Dateien. Fehler nach bereits erfolgreichen Teilschritten können Teiländerungen hinterlassen.
- Paket 1 behebt die konkrete neue Reihenfolge-/Rollback-Regression und erhält die bisherigen Transportreihenfolgen; daraus folgt keine allgemeine Atomaritätsgarantie.
- T5 behandelt Library-Konfliktsemantik, T11 atomaren Desktop→Server-/V2-Transport und T12 ENOSPC-/Swap-/Journal-Pfade. Keines dieser Tickets deckt pauschal sämtliche Legacy-V1-Merge-Fehlerpfade ab. Separaten Scope und Abnahmetests vor einer Umsetzung festlegen; hier keine Implementierung begonnen.

---

## 3. Verbindliche Arbeits- & Sicherheitsregeln

- **Produktivdaten-Tabu:** Niemals echte Profile (`%APPDATA%\LearnHarness`, `repo/data`) antasten — immer isolierte Temp-Profile (`LH_DATA_DIR`).
- **PowerShell 5.1 & Tests:** `;` statt `&&`; gezielte Tests via `node --import tsx --test ...`; große Builds/Suiten mit `$env:NODE_OPTIONS="--max-old-space-size=4096"`.
- **Graphify:** Nach Codeänderungen im Repo `& "$env:LOCALAPPDATA\Graphify\venv\Scripts\graphify.exe" update .` aus `repo/` ausführen.
- **Git-Disziplin:** Kein `git push` und kein Start von `M0-07` ohne explizite Nutzerfreigabe.
- **Housekeeping:** Abgeschlossene, saubere und sicher integrierte Worker-Worktrees/Branches gemäß Paket-Checkpoint aufgeräumt; fremde Änderungen und Beta-Worktree erhalten.
