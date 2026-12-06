# LearnHarness v0.9.0 — Ausführungsworkflow

> Verbindlicher, modellunabhängiger Entwicklungsworkflow für `T3`–`T12` sowie die ticketweise Umsetzung von `M0-07` (und sinngemäß danach `M0-08` bis `M5`).  
> Aktueller Stand: [`STATUS.md`](./STATUS.md) · Review-Protokoll: [`m0-audit/REVIEWS.md`](./m0-audit/REVIEWS.md) · Audit-Tickets: [`m0-audit/issues/`](./m0-audit/issues/) · M0-07-Plan & Tickets: [`m0-07/m0-07-plan.md`](./m0-07/m0-07-plan.md) · [`m0-07/issues/`](./m0-07/issues/)

---

## 1. Rollenmodell & Review-Architektur

| Rolle | Standard-Modell | Zuständigkeit | Kontingent- & Qualitätszweck |
|---|---|---|---|
| **Orchestrator** | Gemini (wechselbar ohne Wissensverlust über `STATUS.md`) | Architekturentscheidungen, Code-Inspektion der Verträge, präzise Delegation, Branch-Integration, **interner `/code-review` pro Ticket**, kleine Review-Nachbesserungen direkt selbst fixen (`/implement`), Checkpoint-Pflege | Hält Architektur & Verträge konsistent und spart teuren Kontext auf Steuerung & Verifikation |
| **Implementer** | **DeepSeek** (`opencode` über OpenRouter: `openrouter/deepseek/deepseek-v4.1-flash-1017`, `variant: "max"` — Max Reasoning; via `delegate_task`, `isolation: "worktree"`) | Klar abgegrenzte Implementierungs- und Testaufgaben in frischen Worktrees, strikt testgetrieben (`/tdd`) | Hohe Umsetzungsgeschwindigkeit und tiefe Analyse bei klarer Dateigrenze |
| **Unabhängiger Ticket-Reviewer** | **DeepSeek** (`opencode` über OpenRouter: `openrouter/deepseek/deepseek-v4.1-flash-1017`, `variant: "max"` — Max Reasoning) in **frischer Read-only-Session**, strikt getrennt vom Implementer | Unabhängige Ticket-Reviews und gezielte Nachreviews pro Ticket auf `m0/m0-07-live-cutover` (Diff + Verifikation der Abnahmekriterien); **Freigabe gilt ausschließlich für den jeweils geprüften Commit** | Unabhängige Zweitmeinung auf Ticket-Ebene ohne Frontier-Review-Spam |
| **Umfassender Abschluss-Reviewer** | **GPT 6.2 Sol High** (`gpt-6.2-sol`, `reasoningEffort: "high"`) | Umfassender unabhängiger Abschlussreview des gesamten M0-07 (`main..<finaler Commit>`); **vorzeitige Eskalation nur bei ungelösten kritischen Architektur- oder Datenintegritätsproblemen**; **Freigabe gilt ausschließlich für den jeweils geprüften Commit** | Maximale unabhängige Prüfungstiefe am Meilenstein-Gate vor Integration nach `main` |

---

## 2. Zusammenspiel mit bestehenden Skills & verbindliche Arbeitsregeln

- **`/tdd` (verpflichtend)** — Für jeden Implementer-Brief und jede eigene Orchestrator-Änderung: erst roter Regressionstest, dann kleinster vollständiger Fix, dann grün + `tsc` + `eslint`.
- **`/code-review` (pro Ticket)** — Läuft als **interner Zwei-Achsen-Review** (Standards + Spec) des Orchestrators auf dem Ticket-Stand, **bevor** der unabhängige DeepSeek-Read-only-Ticket-Review bzw. der abschließende GPT-6.2-Sol-High-Review gestartet wird.
- **`/implement`** — Gemäß Workflow für eng gekoppelte Kernstücke oder kleine Review-Befunde direkt durch den Orchestrator (statt für Klein-Fixes einen neuen Delegate zu starten).
- **Ponytail** — Bei Bedarf gegen Overengineering, unnötige Komplexität und Scope Creep.
- **Grundannahmen-Regel:** *Wenn mehrere Befunde dieselbe Grundannahme infrage stellen, prüfe erst den Lösungsansatz, bevor du den nächsten Sonderfall einbaust.*
- **Review-Bindung:** Jede Review-Freigabe (`GO`) — sowohl bei DeepSeek-Ticket-Reviews als auch beim GPT-6.2-Sol-High-Abschlussreview — gilt **ausschließlich für den jeweils geprüften Commit**. Jede spätere Code-Änderung erfordert ein gezieltes Nachreview auf den neuen Commit.
- **Verifikations- & Sicherheitsregeln:** Sämtliche bestehenden Anforderungen aus [`STATUS.md` §3](./STATUS.md) (Produktivdaten-Tabu `%APPDATA%\LearnHarness` / `repo/data`, PowerShell 5.1, `NODE_OPTIONS="--max-old-space-size=4096"`, `graphify update .`, kein `git push`, fremde Änderungen unberührt) gelten unverändert.
- **`/implement-spec` (bewusste Anpassung):** Wir nutzen das Kernprinzip von `/implement-spec` (Task-Graph, frische Worker-Worktrees, 1 Integrationsbranch, Review-Gates), begrenzen aber bewusst auf **höchstens 1 Ticket/Paket pro Session** wegen Kontextgrenze (~150k Smart Zone) und serieller Dateikonflikt-Achsen.

---

## 3. Session- & Checkpoint-Rhythmus (höchstens 1 Paket pro Session → `/clear`)

**Grundregel:** Eine Session bearbeitet **höchstens ein Paket**; ein größeres Paket darf bei Bedarf sauber über **mehrere Sessions** laufen.

1. **Session-Start (immer gleich):** Orchestrator liest [`STATUS.md`](./STATUS.md), diese Datei (`WORKFLOW.md`) und die Tickets des aktuellen Pakets (sowie bei Fortsetzung eines laufenden Pakets den letzten Zwischen-Checkpoint auf dem Paket-Branch).
2. **Paket-Branch anlegen / fortsetzen:** Aus aktuellem `main` ein Paket-Branch (z. B. `m0/paket-1-paths-and-filters`); jeder DeepSeek-Worker erhält einen frischen Worktree auf Basis des aktuellen Paket-/Main-Stands.
3. **Präzise Delegation & knappes Rückmeldeformat:** Jeder DeepSeek-Brief enthält:
   - Ziel & exakten Ticket-Pfad,
   - die explizite Liste erlaubter Dateien (**0 Datei-Überlappung** bei parallelen Workern!),
   - konkrete Code-Verträge & bekannte Randfälle (z. B. Erhalt der `T1`/`T2`-Regel für reguläre `notes.extracted.json`/`meta.json`-Anhänge),
   - `/tdd`-Pflicht (erst rot nachweisen, dann kleinster vollständiger Fix),
   - Verifikationskommandos (`node --import tsx --test ...`, `npx tsc --noEmit`, `npx eslint ...`),
   - **Rückmeldeformat:** Worker melden ausschließlich **Diff, Tests und offene Punkte**,
   - **kein Merge nach `main`, kein Push.**
4. **Zwischen-Checkpoint bei Session-Wechsel innerhalb eines Pakets:** Bevor ein laufendes Paket wegen Kontext- oder Zeitgrenze an eine neue Session übergeben wird, hält der Orchestrator auf dem Paket-Branch kurz fest:
   - aktuellen **Commit** auf dem Paket-Branch,
   - **erledigte Tickets** im Paket,
   - **laufende Worker** (falls noch aktiv, sonst „keine“),
   - konkreten **nächsten Schritt**.
5. **Integration & interner Gate-Check (Orchestrator):**
   - Worker-Commits auf den Paket-Branch mergen.
   - Kombinierte betroffene Testsuite + `npx tsc --noEmit` + `npx eslint` lokal ausführen.
   - Internen **`/code-review`** (Standards + Spec) gegen `main` fahren; kleine Lücken direkt selbst beheben, größere gezielt nachbessern.
6. **Externer Paket-Review:**
   - Genau **1 unabhängiger externer Review** auf den geprüften Paket-Commit (Diff `main..<commit>`) + klare `GO`/`NO-GO`-Entscheidung.
   - **Geltungsbereich:** Das externe GO gilt **ausschließlich für den geprüften Commit**. Jede spätere Code-Änderung am Paket-Branch erfordert vor dem Merge nach `main` einen gezielten Re-Review.
   - Bei `NO-GO`: nur die reproduzierten Blocker per TDD beheben und gezielten Re-Review auf den neuen Commit fahren.
7. **Abschluss-Checkpoint & `/clear` (erst nach externem `GO` auf den finalen Paket-Commit):**
   - Geprüften Paket-Commit in `main` integrieren; kombinierte M0-Suite + `tsc` + `eslint` + `graphify update .` auf `main` grün bestätigen.
   - Im Repo aktualisieren: Ticket-Dateien (`Status: ERLEDIGT` + Commit), [`STATUS.md`](./STATUS.md) und [`m0-audit/REVIEWS.md`](./m0-audit/REVIEWS.md).
   - Erledigte temporäre Worktrees/Branches aufräumen.
   - **`/clear`** (neues Paket startet in sauberer Session ohne Alt-Ballast; selbst ein Wechsel des Orchestrator-Modells verliert 0 Wissen).

---

## 4. Task-Graph `T3`–`T12`: Abhängigkeiten, Dateikonflikte & 5 Pakete

### 4.1 Dateikonflikt-Achsen (verhindert Merge-Konflikte bei parallelen Workern)

- **Achse A (seriell):** `src/server/backups-v2.ts` (+ `src/server/backup-archive.ts`, `src/server/library.ts`) → `T3`, `T8`-Server, `T4`, `T5`, `T6`, `T7`-Server, `T11`, `T12`.
- **Achse B (seriell):** `electron/local-migrate-v2.cjs` → `T8`-Desktop, `T11`.
- **Achse C (seriell untereinander, konfliktfrei zu A & B):** `src/store/sqlite/{db,chats,jobs,goals,exam-sim}.ts` (+ `src/store/exam-sim.ts`) → `T9`, `T10`.
- **Sonderdatei (konfliktfrei zu Achse A):** `src/store/sqlite/migrate-legacy.ts` → `T7`-Legacy.

### 4.2 Harte fachliche Abhängigkeiten

```text
T1 (done) ──► T8 ──────────────────────────► T11 ──► T12 ──► M0-07 ──► M0-08 ──► M1..M5
T2 (done) ─────────────────────────────────► T11
T9 ──► T10 (gemeinsame ExamSim-Summary) ───► T7  ──► T12
T4, T5, T6 ────────────────────────────────► T7  ──► T12
T5 (library.ts) ───────────────────────────► T11
T3 (TAR-Pfade) ────────────────────────────► T12
```

### 4.3 Paket-Zuschnitt (Reihenfolge: Paket 1 → 2 → 3 → 4 → 5)

| Paket (max. 1/Session) | Tickets | DeepSeek-Umsetzung (Worktrees, `/tdd`) | Orchestrator-Anteil (Gemini) | Review- & Test-Gate |
|---|---|---|---|---|
| **Paket 1**<br>*Pfad- & Filter-Sicherheit* | `T3` (`4.2`) + `T8` (`3.11`) | **DeepSeek über OpenRouter** — **Worker 1 (Achse A, seriell):** `T3` (`migration.ts`, `backup-archive.ts`, ggf. `backups-v2.ts`), danach `T8`-Server (`backups-v2.ts` Filter & V1-Checksum-Toleranz).<br>**Worker 2 (Achse B, parallel):** `T8`-Desktop (`local-migrate-v2.cjs`, erhält `T1`/`T2`-Ausnahme für `notes.extracted.json`/`meta.json`). | Briefs, Integration, interner `/code-review`, kombinierte Tests | `T3` + `T8` + `m0-06a`/`m0-06b`/`m0-audit-*`, `tsc`, `eslint` → **1 externer Paket-Review** (GO gilt für geprüften Commit) |
| **Paket 2**<br>*SQLite-Store- & Lese-Parität* | `T9` (`3.12`) + `T10` (`4.4`) | **Worker 1 (Achse C-1):** `T9` (`db.ts`, `chats.ts`, `jobs.ts`) + `T10` (`chats.ts` Read-TX, `jobs.ts` Tie-Break).<br>**Worker 2 (Achse C-2, parallel):** `T10` (`goals.ts` Tie-Break, `exam-sim.ts` & `src/store/exam-sim.ts` gemeinsame/versionierte Summary-Projektion). | Briefs gegen JSON-Adapter, strenger interner `/code-review` auf `db.ts` (Savepoints, Promise-Handle-Sperre, `user_version` vor WAL), Integration | `T9` + `T10` + `m0-01`/`m0-02`/`m0-04`, `tsc`, `eslint` → **1 externer Paket-Review** |
| **Paket 3**<br>*Merge-Semantik & Pre-Activation* | `T4` (`3.6`) + `T5` (`3.7`) + `T6` (`3.8`) + `T7` (`3.9`) | **Worker 1 (Achse A, seriell — je Ticket frischer Worker auf Paket-Branch, um Kontext sauber zu halten):** `T4` → `T5` → `T6` → `T7`-Server (`backups-v2.ts`, ggf. `library.ts`).<br>**Worker 2 (parallel, 0 Konflikt):** `T7`-Legacy (`migrate-legacy.ts`: SHA-256-Snapshot-Prüfung & Konfliktablehnung statt stillem `INSERT OR IGNORE`). | Verträge (`contracts/learner.ts`, `library.ts`, `migration.ts`, `T10`-Summary) vor jedem Ticket destillieren, Zwischen-Checks, interner `/code-review` | `T4`–`T7` + `m0-06a`/`m0-06b`/`m0-audit-*`, `tsc`, `eslint` → **1 externer Paket-Review** |
| **Paket 4**<br>*Atomarer Streaming-Transport* | `T11` (`3.5` + Transport `3.10`) | Klar abgegrenzte Slices nach festem Schnittstellen-Vertrag (z. B. Desktop-Client `local-migrate-v2.cjs` und/oder isolierte HTTP-Abbruch-/RSS-Testsuite). | **Protokoll-Design & Server-Atomarität** (`backups-v2.ts` inkl. Entfernung `_allowPreUploadedTargetAttachments`, `library.ts` Abbau `Map<string, Buffer>`) per `/implement` + `/tdd`, End-to-End-Abnahme, interner `/code-review` | `T11` + `m0-06b`/`m0-audit-*` + echte HTTP-Routen-/RSS-Prüfung, `tsc`, `eslint` → **1 verpflichtender externer Review** |
| **Paket 5**<br>*Core-Deckel, RAM & `ENOSPC`-Gate* | `T12` (`4.3` + Merge-Deckel `3.10`) | Klar abgegrenzte Teilaufgaben (z. B. Mehrprozess-Großprofil-/RSS-Benchmark-Testsuite oder isolierte Streaming-Refactors). | **256-MiB-Post-Merge-Check, RAM-Spitzen & `ENOSPC`-Injection im Swap-/Journal-Pfad** (`backups-v2.ts`, `backup-archive.ts`) per `/implement` + `/tdd`, interner `/code-review` | `T12` + gesamte Vor-M0-07-M0-Suite + 2-GiB/256-MiB-Nachweis, `tsc`, `eslint` → **1 verpflichtender externer Abschluss-Review** |

> **Kontext-Schutzregel für Paket 3:** Weil `T4`–`T7` seriell auf `backups-v2.ts` (3.550+ Zeilen) laufen, wird pro Ticket ein **frischer DeepSeek-Worker** auf dem aktualisierten Paket-3-Branch gestartet (statt einen einzigen Worker über alle 4 Tickets laufen zu lassen). So bleiben sowohl der Orchestrator als auch jeder Worker sicher in der Smart Zone.

---

## 5. Ticketweise Umsetzung von `M0-07` (gemeinsamer Integrationsbranch)

Für größere, eng verzahnte Meilensteine wie **`M0-07`** ([`m0-07/m0-07-plan.md`](./m0-07/m0-07-plan.md), Tickets [`M0-07-T1`–`M0-07-T7`](./m0-07/issues/)) gelten ergänzend zu §1–§3 die folgenden verbindlichen Regeln:

1. **Ein gemeinsamer Integrationsbranch (`m0/m0-07-live-cutover`):**
   - Alle Tickets werden ausschließlich auf dem gemeinsamen Integrationsbranch (abgezweigt von `main`) zusammengeführt — **kein** direkter Merge einzelner Tickets nach `main` und **kein** `git push` vor Abschluss des gesamten Meilensteins.
2. **Höchstens 1 Ticket pro Session (Zwischen-Checkpoints bei Bedarf):**
   - Jedes Ticket startet in einer frischen Agent-Session; größere Tickets dürfen bei Kontext- oder Zeitgrenzen über Zwischen-Checkpoints in `docs/v0.9.0/M0-07-CHECKPOINT.md` sauber auf mehrere Sessions verteilt werden.
   - **Session-Start (immer identisch):** Agent liest [`STATUS.md`](./STATUS.md), diese Datei (`WORKFLOW.md`), [`m0-07/m0-07-plan.md`](./m0-07/m0-07-plan.md), die eigene Ticket-Datei (`m0-07/issues/M0-07-T*.md`) sowie `M0-07-CHECKPOINT.md` (falls vorhanden).
   - **Vorbedingungsprüfung:** Vor Beginn prüfen, dass alle im Ticket unter *Abhängigkeiten* genannten Vorgänger-Tickets auf `m0/m0-07-live-cutover` integriert und freigegeben sind.
3. **Konfliktachsen & sichere Parallelisierung:**
   - Tickets auf derselben Konfliktachse laufen strikt seriell (`M0-07-T1 → T2 → T3 → T4 → T7`).
   - Ausdrücklich datei-disjunkte Tickets (`M0-07-T5` nach `T1`; `M0-07-T6` nach `T2`) dürfen parallel in **frischen, isolierten Worktrees** auf Basis des aktuellen Stands von `m0/m0-07-live-cutover` laufen (**0 Datei-Überlappung!**) und werden seriell auf `m0/m0-07-live-cutover` integriert.
4. **Verbindliches Ticket-Gate & unabhängiger DeepSeek-Ticket-Review pro Ticket:**
   - **Umsetzung (`/tdd`):** DeepSeek (`opencode` / `openrouter/deepseek/deepseek-v4.1-flash-1017`, `variant: "max"`) in frischem Worktree (bzw. Orchestrator per `/implement` bei eng gekoppeltem Kernstück oder kleinen Review-Nachbesserungen; Ponytail bei Bedarf).
   - **Lokales Gate:** Ticket-Tests + betroffene `tests/m0-*.test.ts` + `npx tsc --noEmit` + `npx eslint` auf allen geänderten Dateien liefern **Exit 0**.
   - **Interner `/code-review` (Orchestrator):** Zwei-Achsen-Prüfung (Standards + Spec) auf dem Ticket-Diff. Stellen mehrere Befunde dieselbe Grundannahme infrage, wird zuerst der Lösungsansatz geprüft, bevor ein weiterer Sonderfall eingebaut wird.
   - **Unabhängiger Ticket-Review (DeepSeek Max Reasoning, frische Read-only-Session, strikt getrennt vom Implementer):** Prüft den konkreten Ticket-Commit gegen Plan, Ticket-Vertrag und Abnahmekriterien. Bei `NO-GO`: nur reproduzierte Befunde per `/tdd` beheben und gezieltes Nachreview auf den neuen Commit fahren. **Freigabe gilt ausschließlich für den jeweils geprüften Commit.**
   - **Vorzeitige Eskalation an GPT 6.2 Sol High:** Nur bei ungelösten kritischen Architektur- oder Datenintegritätsproblemen.
   - **Ticket-Abschluss:** Ticket-Datei (`Status: ERLEDIGT auf m0/m0-07-live-cutover` + geprüfter Commit-SHA) und `docs/v0.9.0/M0-07-CHECKPOINT.md` aktualisieren → danach **`/clear`** vor dem nächsten Ticket.
5. **Abschluss-Gate & umfassender unabhängiger Abschlussreview für das vollständige `M0-07` (GPT 6.2 Sol High):**
   - Das finale Integrationsticket (`M0-07-T7`) schließt Bestands-Test-Cutover, echte Build-/Multi-Route-/Crash-E2E-Abnahme, das volle Gate (`npm test` mit `NODE_OPTIONS="--max-old-space-size=4096"`, `npx tsc --noEmit`, `npm run lint`, `graphify update .`), den internen `/code-review` und den DeepSeek-Ticket-Review für `T7` ab.
   - Danach führt **GPT 6.2 Sol High** (`gpt-6.2-sol`, `reasoningEffort: "high"`) den **umfassenden unabhängigen Abschlussreview des gesamten M0-07** (`main..<finaler Commit von m0/m0-07-live-cutover>`) durch. Die Freigabe gilt **ausschließlich für den jeweils geprüften Commit**; bei `NO-GO` folgen TDD-Fixes und gezieltes Nachreview auf den neuen Commit.
   - Erst nach GPT-6.2-Sol-High-`GO` und expliziter Nutzerfreigabe erfolgt die Integration nach `main` (inkl. erneuter Vollverifikation auf `main`, Update von `STATUS.md` & `REVIEWS.md`, Worktree-Aufräumen, kein Push ohne Freigabe).

---

## 6. Nach Abschluss von `M0-07` (strikt separat)

1. **`M0-08`** (Plattform- & Voll-Abnahme `5.4` paketiertes Windows-Electron, Linux/`systemd`, `scripts/update-server.sh`-Upgrade-/Rollback-Vertrag, `npm test`, `npm run build`, Smokes) — schließt das M0 Hard Gate.
2. **`M1`–`M5`** — nach demselben Ticket-/Integrationsbranch-/Checkpoint-Rhythmus gemäß Parallelisierungs-Matrix in [`v0.9.0-implementation-plan.md`](./v0.9.0-implementation-plan.md).
