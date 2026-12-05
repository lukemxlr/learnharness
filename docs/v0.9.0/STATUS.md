# LearnHarness v0.9.0 — Entwicklungsstand (Single Source of Truth)

> **Stand:** 2026-12-05 · **Git-Branch:** `m0/paket-3-merge-semantics` · externes Paket-GO auf exakt `a4ddcfc5f4fccfac274b8b23e0150425422687cc`; Abschlussdokumentation als Folgecommit. Nicht nach `main` integriert, unpushed.
> **Autoritative Quellen:** [`v0.9.0-conceptual-spec.md`](./v0.9.0-conceptual-spec.md) · [`v0.9.0-implementation-plan.md`](./v0.9.0-implementation-plan.md) · [`v0.9.0-system-diagnosis.md`](./v0.9.0-system-diagnosis.md) · [`WORKFLOW.md`](./WORKFLOW.md)  
> **Audit & Reviews:** [`m0-audit/m0-code-review-report.md`](./m0-audit/m0-code-review-report.md) · [`m0-audit/REVIEWS.md`](./m0-audit/REVIEWS.md) · [`m0-audit/issues/`](./m0-audit/issues/)  
> *(Ersetzt das frühere unversionierte `.scratch/m0-audit/HANDOFF.md` als verbindlichen Stand.)*

---

## 1. Gesamtstatus gegen den Implementierungsplan (`M0`–`M5`)

**Paket 3 abgeschlossen auf Paketbranch (2026-12-05):** Externes GPT-6.2-Sol-GO auf exakt `a4ddcfc5f4fccfac274b8b23e0150425422687cc`. Alle vier bestätigten Blocker sind im gezielten Nachreview geschlossen; für die übrigen Paketpfade gilt der externe Review von `d7bd084f` fort. T4–T7 sind **ERLEDIGT auf dem Paketbranch**, noch nicht auf `main`. Vereinbarter Stop erreicht: kein Main-Merge, kein Push, kein Start von Paket 4. M0-07/08 bleiben **UNVERIFIED**. Details im [Paket-3-Checkpoint](./PAKET-3-CHECKPOINT.md) und [Review-Protokoll](./m0-audit/REVIEWS.md). Pakete 1 und 2 bleiben auf `main` abgeschlossen.

| Meilenstein | Scope laut `v0.9.0-implementation-plan.md` | Status | Bemerkung |
|---|---|---|---|
| **M0 (HARD GATE)** | SQLite-Fundament, v0.8-Migration, V2-Backup/Merge, `local-migrate`, Live-Switch & Voll-Abnahme | **In Arbeit (Audit-Härtung vor M0-07)** | `M0-01`–`M0-06b` isoliert auf `main` (Live-Stores in `src/server/stores.ts` noch **nicht** umgestellt). Vor-M0-07-Audit: **13 von 16 Befunden extern geschlossen**, davon 9 auf `main` und 4 (`T4`–`T7` / `3.6`–`3.9`) ausschließlich auf dem Paketbranch. **3 Befunde (`3.5`, `3.10`, `4.3`) in 2 Tickets (`T11`–`T12`) offen** *(Originalbericht nannte in der Überschrift „15“, listet aber 16 Einzelbefunde: `3.1`–`3.13` und `4.2`–`4.4`)*. |
| **M1 (Q1)** | Knowledge Graph Entkopplung & `problem.target` | **Nicht gestartet** | Gesperrt durch M0 Hard Gate. |
| **M2 (Q3)** | Study Library Kanonisierung, `DocumentIndex`, `search-index.db` FTS5 & Attachments-GC | **Nicht gestartet** | Gesperrt durch M0 Hard Gate (v0.8.2-Collapse-UI bleibt Pflicht-Randbedingung). |
| **M3 (Q2)** | Flashcards als Kernmodul & FSRS-6-Migration | **Nicht gestartet** | Gesperrt durch M0 + M1 + M2. |
| **M4 (Q4)** | Tutor-/Exam-Regelkreise, Code-Ehrlichkeit & Prompt-Entschlackung | **Nicht gestartet** | Gesperrt durch M0 + M1 + M2. |
| **M5 (Q5)** | 5-Bereich-UX, adaptives `Today`, `Progress`-Tabs & Onboarding | **Nicht gestartet** | Gesperrt durch M1–M4. |

> **Abgleich Plan vs. reale Granularität in M0:** Der ursprüngliche Plan gliederte M0 in `Task 0.1–0.5`. Um die Isolation vor dem Live-Cutover strikt zu wahren, wurde M0 sauber in isolierte Commits `M0-01` bis `M0-06b` aufgeteilt; der Live-Cutover (`Task 0.3`/`0.4`-Verdrahtung) liegt in **`M0-07`** und die finale Plattform-Abnahme (`Task 0.5`) in **`M0-08`**. Fachliche Anforderungen aus Spec und Plan sind unverändert.

---

## 2. Detailstand Meilenstein 0 (`main` @ `1d40751e`; Paket 3 separat @ `a4ddcfc5`)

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

**Letzte Gesamtprüfung auf `main` (`1d40751e`, 2026-12-05):**
Auf `main` @ `1d40751e`: **184/184 M0-Tests, 42 Suites, 0 Skips, Exit 0** (`node --import tsx --test` auf allen `tests/m0-*.test.ts`); `npx tsc --noEmit`, `npx eslint` auf allen 12 TS-Dateien des Paket-Diffs `72f62de9..1d40751e` und `graphify update .`: jeweils **Exit 0**. Graphify meldet keine Code-Topologieänderung.

**Befristete Übergangs-Ausnahme (zwingend in `T11` zu entfernen):**
- `_allowPreUploadedTargetAttachments: true` in `src/server/backups-v2.ts` (`importChunkedProfileV2Async`), da `electron/local-migrate-v2.cjs` bis `T11` Anhänge noch vorab hochlädt.

---

### 2.2 Paket 3 extern abgeschlossen; verbleibende Vor-M0-07-Tickets

**T4–T7: ERLEDIGT auf `m0/paket-3-merge-semantics`, externes GO auf exakt `a4ddcfc5f4fccfac274b8b23e0150425422687cc`, nicht nach `main` integriert.**

| Ticket | Audit-ID | Ergebnis |
|---|---|---|
| [T4](./m0-audit/issues/T04-3.6-evidence-merge-id-remapping-and-corrections.md) | `3.6` | ID-Remapping, Zielreferenzen und Korrekturreihenfolge erhalten; widersprüchliche Historien atomar abgewiesen. |
| [T5](./m0-audit/issues/T05-3.7-study-library-merge-apply-conflict-plan.md) | `3.7` | Vollständiger Library-Plan einschließlich finalem Pfadbaum, Dateiquellen und Stable-ID-Moves angewendet. |
| [T6](./m0-audit/issues/T06-3.8-graph-and-chat-merge-parity.md) | `3.8` | Graph-/Chat-Parität zum Altimport einschließlich Recovery defekter bestehender Quellen. |
| [T7](./m0-audit/issues/T07-3.9-semantic-db-payload-and-legacy-target-validation.md) | `3.9` | Semantische Payload-/Summary-Prüfung vor Aktivierung und Legacy-Zielvalidierung. |

Lokale Gates vor dem Nachreview: **209/209 M0-Tests, 48 Suites, 0 Fehler/Skips**, danach getrennt Typecheck und Paket-ESLint sowie Graphify jeweils Exit 0. Unabhängiger Reviewer: **12/12 gezielte Windows-Regressionstests**, 0 Fehler/Skips, Exit 0, nur synthetische Temp-Profile. Code/Test-Gleichheit zwischen geprüftem Commit und Dokumentationsfolgecommit `7d84f8e7` beim Abschluss bestätigt; kein neuer Testlauf für reine Abschlussdokumentation.

**Offen: 2 Tickets / 3 Audit-Befunde.** Keine Umsetzung in dieser Session begonnen.

| Ticket | Audit-ID | Schwere | Kurzbeschreibung | Hauptdateien | Blockiert durch | Paket |
|---|---|---|---|---|---|---|
| [`T11`](./m0-audit/issues/T11-3.5-3.10-atomic-streaming-desktop-transport.md) | `3.5` + `3.10` | Hoch | Atomarer, gestreamter Desktop→Server-Transport ohne Vorab-Uploads; Abbau `Map<string, Buffer>` | `electron/local-migrate-v2.cjs`, `src/server/backups-v2.ts`, `src/server/library.ts` | `T1`, `T2`, `T5`, `T8` | **Paket 4** |
| [`T12`](./m0-audit/issues/T12-4.3-3.10-merge-core-cap-streaming-and-enospc.md) | `4.3` + `3.10` | Hoch / Mittel | 256-MiB-Core-Deckel nach Merge, Streaming-RAM-Spitzen & `ENOSPC`-Härtung | `src/server/backups-v2.ts`, `src/server/backup-archive.ts` | `T3`–`T8`, `T11` | **Paket 5** |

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
