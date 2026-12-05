# LearnHarness v0.9.0 — Entwicklungsstand (Single Source of Truth)

> **Stand:** 2026-12-04 · **Git-Branch:** `main` @ `b1829546` (`14` Commits ahead of `origin/main`, unpushed)  
> **Autoritative Quellen:** [`v0.9.0-conceptual-spec.md`](./v0.9.0-conceptual-spec.md) · [`v0.9.0-implementation-plan.md`](./v0.9.0-implementation-plan.md) · [`v0.9.0-system-diagnosis.md`](./v0.9.0-system-diagnosis.md) · [`WORKFLOW.md`](./WORKFLOW.md)  
> **Audit & Reviews:** [`m0-audit/m0-code-review-report.md`](./m0-audit/m0-code-review-report.md) · [`m0-audit/REVIEWS.md`](./m0-audit/REVIEWS.md) · [`m0-audit/issues/`](./m0-audit/issues/)  
> *(Ersetzt das frühere unversionierte `.scratch/m0-audit/HANDOFF.md` als verbindlichen Stand.)*

---

## 1. Gesamtstatus gegen den Implementierungsplan (`M0`–`M5`)

**Paket-1-Review (2026-12-05):** Externes GPT-6.2-Sol-NO-GO auf `aa3b9fd1`: Multipart-Merge-Reihenfolge, V2-Anhangsfilter, doppelte ausgeschlossene Library-Eintraege und Windows-Konsolennamen. Gezielt per TDD nachgebessert; erneutes GO auf dem finalen Korrekturcommit erforderlich. Details im Paket-Checkpoint. Kein Merge/Push.


**Paket-1-Fortsetzung (2026-12-05):** T3/T8 auf `m0/paket-1-paths-and-filters` implementiert; abschließendes externes Paket-Gate noch offen. Fehler im kombinierten Testlauf als Temp-Isolationsfehler reproduziert und korrigiert; konkrete Legacy-Merge-Reihenfolge-Regression per Rot/Grün behoben. Scope und nächster Schritt: [`PAKET-1-CHECKPOINT.md`](./PAKET-1-CHECKPOINT.md). Kein Merge/Push; der folgende Tabellenstand beschreibt weiterhin `main`.

| Meilenstein | Scope laut `v0.9.0-implementation-plan.md` | Status | Bemerkung |
|---|---|---|---|
| **M0 (HARD GATE)** | SQLite-Fundament, v0.8-Migration, V2-Backup/Merge, `local-migrate`, Live-Switch & Voll-Abnahme | **In Arbeit (Audit-Härtung vor M0-07)** | `M0-01`–`M0-06b` isoliert auf `main` (Live-Stores in `src/server/stores.ts` noch **nicht** umgestellt). Vor-M0-07-Audit: **5 von 16 Befunden geschlossen** (`3.1–3.3`, `T1`/`3.13`, `T2`/`3.4`), **11 Befunde in 10 Tickets (`T3`–`T12`) offen** *(Originalbericht nannte in der Überschrift „15“, listet aber 16 Einzelbefunde: `3.1`–`3.13` und `4.2`–`4.4`)*. |
| **M1 (Q1)** | Knowledge Graph Entkopplung & `problem.target` | **Nicht gestartet** | Gesperrt durch M0 Hard Gate. |
| **M2 (Q3)** | Study Library Kanonisierung, `DocumentIndex`, `search-index.db` FTS5 & Attachments-GC | **Nicht gestartet** | Gesperrt durch M0 Hard Gate (v0.8.2-Collapse-UI bleibt Pflicht-Randbedingung). |
| **M3 (Q2)** | Flashcards als Kernmodul & FSRS-6-Migration | **Nicht gestartet** | Gesperrt durch M0 + M1 + M2. |
| **M4 (Q4)** | Tutor-/Exam-Regelkreise, Code-Ehrlichkeit & Prompt-Entschlackung | **Nicht gestartet** | Gesperrt durch M0 + M1 + M2. |
| **M5 (Q5)** | 5-Bereich-UX, adaptives `Today`, `Progress`-Tabs & Onboarding | **Nicht gestartet** | Gesperrt durch M1–M4. |

> **Abgleich Plan vs. reale Granularität in M0:** Der ursprüngliche Plan gliederte M0 in `Task 0.1–0.5`. Um die Isolation vor dem Live-Cutover strikt zu wahren, wurde M0 sauber in isolierte Commits `M0-01` bis `M0-06b` aufgeteilt; der Live-Cutover (`Task 0.3`/`0.4`-Verdrahtung) liegt in **`M0-07`** und die finale Plattform-Abnahme (`Task 0.5`) in **`M0-08`**. Fachliche Anforderungen aus Spec und Plan sind unverändert.

---

## 2. Detailstand Meilenstein 0 (`main` @ `b1829546`)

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

**Letzte verifizierte Gesamtprüfung auf `main` (`b1829546`):**
- **68/68 Tests grün:** `m0-audit-local-migrate-3-13`, `m0-audit-attachments-3-4`, `m0-06a-sqlite-backup-replace`, `m0-06b-sqlite-merge-and-local-migrate`, `m0-audit-fixes-3-1-to-3-3`, `m0-audit-dryrun-hardening`, `m0-audit-wal-recovery`.
- `npx tsc --noEmit`: **0 Fehler** · ESLint auf allen betroffenen TS-/CJS-Dateien: **0 Fehler** · `graphify update .`: aktuell.

**Befristete Übergangs-Ausnahme (zwingend in `T11` zu entfernen):**
- `_allowPreUploadedTargetAttachments: true` in `src/server/backups-v2.ts` (`importChunkedProfileV2Async`), da `electron/local-migrate-v2.cjs` bis `T11` Anhänge noch vorab hochlädt.

---

### 2.2 Offen vor `M0-07` (10 Tickets / 11 Audit-Befunde)

| Ticket | Audit-ID | Schwere | Kurzbeschreibung | Hauptdateien | Blockiert durch | Paket |
|---|---|---|---|---|---|---|
| [`T03`](./m0-audit/issues/T03-4.2-tar-path-windows-case-and-reserved-names.md) | `4.2` | Hoch | TAR-Pfadprüfung: Case-Folding, Aliase, Windows-Gerätenamen | `src/core/contracts/migration.ts`, `src/server/backup-archive.ts`, ggf. `src/server/backups-v2.ts` | — | **Paket 1** |
| [`T08`](./m0-audit/issues/T08-3.11-exclusion-filters-and-v1-checksum-tolerance.md) | `3.11` | Hoch | Strikte Ausschlussfilter (Server + Desktop) & V1-Checksum-Toleranz *(T1/T2-Anhangsausnahme erhalten!)* | `src/server/backups-v2.ts`, `electron/local-migrate-v2.cjs` | `T1` *(erledigt)* | **Paket 1** |
| [`T09`](./m0-audit/issues/T09-3.12-sqlite-transaction-event-and-open-parity.md) | `3.12` | Mittel | `modifiedAt`, Savepoint-Events, Promise-Handle-Sperre, `user_version` vor WAL, `snapshotAppDb` | `src/store/sqlite/db.ts`, `chats.ts`, `jobs.ts` | — | **Paket 2** |
| [`T10`](./m0-audit/issues/T10-4.4-tiebreak-sorting-getchat-read-tx-and-examsim-summary.md) | `4.4` | Mittel | Tie-Break-Sortierung, `getChat()`-Read-TX, gemeinsame/versionierte ExamSim-Summary | `src/store/sqlite/goals.ts`, `chats.ts`, `exam-sim.ts`, `src/store/exam-sim.ts` | `T9` | **Paket 2** |
| [`T04`](./m0-audit/issues/T04-3.6-evidence-merge-id-remapping-and-corrections.md) | `3.6` | Hoch | Evidenz-Merge: ID-Remapping in Watchpoints/Observations & Korrektur-Reihenfolge | `src/server/backups-v2.ts` | — | **Paket 3** |
| [`T05`](./m0-audit/issues/T05-3.7-study-library-merge-apply-conflict-plan.md) | `3.7` | Hoch | Study-Library-Merge: `planLibraryRestore()` vollständig anwenden | `src/server/backups-v2.ts`, ggf. `src/server/library.ts` | — | **Paket 3** |
| [`T06`](./m0-audit/issues/T06-3.8-graph-and-chat-merge-parity.md) | `3.8` | Hoch | Graph-JSON-Merge & Chat-Konfliktzeitstempel-Parität zum Altimport | `src/server/backups-v2.ts` | — | **Paket 3** |
| [`T07`](./m0-audit/issues/T07-3.9-semantic-db-payload-and-legacy-target-validation.md) | `3.9` | Hoch | Fachliche DB-Payload-/Summary-Prüfung vor Aktivierung & Legacy-Zielsemantik | `src/server/backups-v2.ts`, `src/store/sqlite/migrate-legacy.ts` | `T4`–`T6`, `T10` | **Paket 3** |
| [`T11`](./m0-audit/issues/T11-3.5-3.10-atomic-streaming-desktop-transport.md) | `3.5` + `3.10` | Hoch | Atomarer, gestreamter Desktop→Server-Transport ohne Vorab-Uploads; Abbau `Map<string, Buffer>` | `electron/local-migrate-v2.cjs`, `src/server/backups-v2.ts`, `src/server/library.ts` | `T1`, `T2`, `T5`, `T8` | **Paket 4** |
| [`T12`](./m0-audit/issues/T12-4.3-3.10-merge-core-cap-streaming-and-enospc.md) | `4.3` + `3.10` | Hoch / Mittel | 256-MiB-Core-Deckel nach Merge, Streaming-RAM-Spitzen & `ENOSPC`-Härtung | `src/server/backups-v2.ts`, `src/server/backup-archive.ts` | `T3`–`T8`, `T11` | **Paket 5** |

---

### 2.3 Separat nach Abschluss von `T3`–`T12` (nicht vorziehen)

- **`M0-07` (Live-Umstellung & Exklusivitäts-Durchsetzung):** Audit-Pflichtbedingungen `4.1` (Recovery-Kollision / Windows-Handles), `5.1` (Profilzugriff-Durchsetzung, Drain, Queue-Reihenfolge `Learner → ExamSim`), `5.2` (Boot-Reihenfolge unter exklusivem Lease), `5.3` (geschlossene Umschaltung aller Backup-Routen, Store-Bindings, Queues & Folgeaktionen).
- **`M0-08` (Plattform- & Voll-Abnahme):** Audit-Pflichtbedingung `5.4` (paketiertes Windows-Electron mit genau einem IPC-Dialog, Origin-Bindung, WAL-Handling; Linux/`systemd`-Plattformtests) sowie vollständiges M0-Gate (`npm test`, `npm run build`, Smokes).

---

## 3. Verbindliche Arbeits- & Sicherheitsregeln

- **Produktivdaten-Tabu:** Niemals echte Profile (`%APPDATA%\LearnHarness`, `repo/data`) antasten — immer isolierte Temp-Profile (`LH_DATA_DIR`).
- **PowerShell 5.1 & Tests:** `;` statt `&&`; gezielte Tests via `node --import tsx --test ...`; große Builds/Suiten mit `$env:NODE_OPTIONS="--max-old-space-size=4096"`.
- **Graphify:** Nach Codeänderungen im Repo `& "$env:LOCALAPPDATA\Graphify\venv\Scripts\graphify.exe" update .` aus `repo/` ausführen.
- **Git-Disziplin:** Kein `git push` und kein Start von `M0-07` ohne explizite Nutzerfreigabe.
- **Offenes Housekeeping (optional auf Nutzer-Go):** Bereits in `main` gemergte temporäre Ticket-Branches und Worktrees aus `T1`/`T2` können entfernt werden.
