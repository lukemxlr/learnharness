# Paket 2: SQLite-Store- und Lese-Paritaet

Stand: 2026-12-05. Branch: `m0/paket-2-sqlite-parity`, Basis `main` / `72f62de9`.

## Umsetzung

- T9 / Audit 3.12: `52c7e988` (modifiedAt, Commit-Events, Savepoints, Promise-Handle-Schutz, Zukunftsschema vor WAL, Snapshot-Checkpoint).
- T10 / Audit 4.4 nach T9: `cd3876d2`, `852155ac` (deterministische Sortierung, konsistentes getChat, gemeinsame versionierte ExamSim-Summary).
- Interner Review: Standards und Spec gegen `main...HEAD` vom Orchestrator selbst gelesen. Die externe Delegation erfolgt erst fuer den fertigen Paket-Commit.
- Interner T9-Befund: Ein innerhalb der abgelehnten Transaktion erzeugter `Statement.iterate()`-Iterator konnte `INSERT ... RETURNING` erst nach Rollback ausfuehren. Roter Regressionstest: `Missing expected exception`. Kleiner Fix schuetzt auch die lazy Iterator-Methoden durch denselben Transaktionsscope. Iteration innerhalb des aktiven Scopes bleibt nutzbar.

## Verifikation

- DeepSeek meldet RED/GREEN fuer beide Tickets, Pflichtsubset 43/43 und weitere M0-05/06-Tests 16/16, TypeScript und ESLint Exit 0. Das sind Worker-Nachweise.
- Eigener erster vollstaendiger M0-Lauf vor Iterator-Fix: 173/173 Tests, 42 Suites, 0 Skips, Exit 0.
- Eigener Iterator-Regressionstest vor Fix rot; danach beide neuen Paritaets-Suites 12/12, 0 Skips.
- `npx tsc --noEmit`: Exit 0; `npx eslint` fuer alle geaenderten Paket-TS-Dateien: Exit 0. Vollstaendige M0-Tests laufen nie parallel zu Typecheck oder ESLint.
- Vollstaendiger Lauf nach Iterator-Fix: 173/174 bestanden; WAL-Crash-Kindprozess erreichte den bestehenden 20-Sekunden-Timeout ohne stderr. Ohne Code-/Timeoutaenderung: isolierte WAL-Suite 5/5, danach vollstaendiger Wiederholungslauf **174/174 Tests, 42 Suites, 0 Skips, Exit 0**. Der erfolgreiche Wiederholungslauf belegt keine garantierte Flake-Freiheit.
- `graphify update .`: Exit 0, Codegraph aktualisiert. Hinweis auf veraltete Community-Namen; kein semantisches Relabeling gestartet.
- `git diff --check`: ohne Fehler. Prueflogs liegen im Workspace oberhalb von `repo/` als `paket-2-*.log` (insbesondere `paket-2-m0-retry.log`, `paket-2-wal-retry.log`, `paket-2-iterator-red.log`).

## Review-Gate und Grenzen

Naechster Schritt: unabhaengiger externer Review in frischer Codex-Session mit GPT 6.2 Sol auf genau dem finalen Commit, Diff gegen `main`. Bei NO-GO nur bestaetigte Blocker per TDD beheben und Befund plus beruehrte Pfade gezielt neu pruefen lassen. Bei externem GO stoppen: kein Merge nach main, kein Push, kein Folgepaket. Tickets und STATUS werden deshalb noch nicht als integriert/abgeschlossen markiert.

Nur synthetische Temp-Profile; M0-07/08 bleiben UNVERIFIED. Vorbestehende Aenderungen in `AGENTS.md`, `.scratch/` und `docs/agents/` bleiben unberuehrt und ausserhalb des Paket-Commits. Keine laufenden Implementierungsworker.
