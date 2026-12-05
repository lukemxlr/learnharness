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


## Externes NO-GO und gezielte Nachbesserung (2026-12-05)

Externer GPT-6.2-Sol-Review auf `6522703895367ec7d5621ac0a7abbb88cb2b28ad` gegen `main` (`72f62de9`) ergab drei reproduzierte Blocker:

1. Rohes DB-Handle aus `withAppReadTransaction` sowie native `SQLTagStore`-Rueckgaben ermoeglichten Promise-Schreibfortsetzungen nach Rollback. Lesecallbacks erhalten jetzt ebenfalls ein zeitlich begrenztes Handle; TagStores, deren `db` und Iteratoren verwenden denselben Scope-Schutz.
2. Alt-Chats ohne `modifiedAt` wurden mit synthetischem Zeitstempel hydriert. Migration bewahrt die Abwesenheit mit leerem Sentinel in der bestehenden NOT-NULL-Spalte; Hydration laesst das Feld dann aus. Die vorhandene Backup-Konfliktlogik verwendet bei leerem Wert bereits `updated_at` als Fallback. Ein spaeteres Rename setzt wieder einen echten Zeitstempel.
3. Ein durch alten Leser blockierter TRUNCATE-Checkpoint wurde ignoriert. `snapshotAppDb` prueft jetzt das PRAGMA-Ergebnis und meldet Busy explizit, bevor eine Zieldatei erzeugt wird. Nach Freigabe des Lesers gelingt derselbe Snapshot.

Alle acht neuen Regressionen zuerst rot (Feldanwesenheit, sechs Handle-/TagStore-Pfade, Busy-Checkpoint), danach gruen. Die Promise-Proben erwarten die tatsaechliche Fortsetzung und pruefen anschliessend die persistierten Zeilen und die weitere Nutzbarkeit der Verbindung. TagStore-Proben laufen in Kindprozessen: Node 24.22.1 haelt unter Windows auch ohne unseren Wrapper nach `SQLTagStore.clear()` und `db.close()` einen Datei-Handle bis Prozessende; minimal separat reproduziert. Das ist keine geaenderte Produkt-Zusage zur nativen Ressourcenfreigabe.

Verifikation des finalen Nachbesserungsstands: **182/182 M0-Tests, 42 Suites, 0 Skips, Exit 0** (`paket-2-review-m0-final.log`); TypeScript und ESLint aller Paket-TS-Dateien Exit 0 (`paket-2-review-typecheck-final.log`, `paket-2-review-eslint-final.log`). M0 lief vor TypeScript/ESLint, nie parallel. `graphify update .`: Exit 0 (veraltete Community-Namen gemeldet; kein semantisches Relabeling), `git diff --check`: ohne Fehler. Eigener interner Review der drei Befunde und verbundenen Caller: keine weiteren bestaetigten Blocker; keine Wiederholung des allgemeinen Paketreviews.

Naechster Schritt: neuer finaler Commit, dann **nur** gezielter externer Nachreview der drei Befunde und Fix-Pfade (`db.ts`, `chats.ts`, `migrate-legacy.ts`, Regressionstest und dieser Checkpoint). Kein erneuter allgemeiner Paketreview. Bei externem GO fuer genau diesen Commit stoppen; keine weitere Code-/Dokuaenderung, kein Merge, kein Push.

## Zweiter gezielter Nachreview: gestartete Iteratoren (2026-12-05)

GPT 6.2 Sol meldete fuer `deca95c6e8d18d2abcac942c72f5e9c2a232a739` erneut NO-GO: Ein vor Promise-Ablehnung einmal gestarteter Statement-/TagStore-Iterator blieb nativ offen und blockierte den Folge-Commit. Die beiden anderen Befunde (Legacy-Zeitstempel und Busy-Snapshot) wurden bestaetigt geschlossen; keine Wiederholung ihres Reviews.

Kleiner Orchestrator-Fix nach WORKFLOW: Der Callback-Scope erfasst seine nativen Iteratoren und schliesst verbleibende Iteratoren vor COMMIT/ROLLBACK bzw. Savepoint-Ende. Vollstaendig verbrauchte Iteratoren werden aus der Menge entfernt. Derselbe Cleanup gilt fuer Schreib- und Lesecallbacks; spaetere Zugriffe bleiben gesperrt.

Zwei neue Abnahmetests (Statement und SQLTagStore) starten INSERT RETURNING mit next(), warten die wirklich ausgefuehrte Promise-Fortsetzung ab, pruefen Rollback und verlangen einen erfolgreichen Folge-Commit samt Kontrollzeile auf derselben Verbindung. Beide zuerst rot mit SQL statements in progress (`paket-2-started-iterator-red.log`), danach gezielte Suite 17/17 gruen (`paket-2-started-iterator-green.log`). Ausschliesslich synthetische Temp-Profile, TagStore-Proben in Kindprozessen fuer Windows-Cleanup.

Verifikation: **184/184 M0-Tests, 42 Suites, 0 Skips, Exit 0** (`paket-2-iterator-m0-final.log`); TypeScript und ESLint aller Paket-TS-Dateien Exit 0 (`paket-2-iterator-typecheck-final.log`, `paket-2-iterator-eslint-final.log`). M0 vollstaendig vor TypeScript/ESLint, nie parallel. Gezielter interner Review (Standards + Spec) von Scope-Lebensdauer, Iterator-Freigabe, Schreib-/Lesecallbacks, Savepoints und verbundenen Store-Callern: keine weiteren bestaetigten Blocker. `git diff --check`: ohne Fehler. `graphify update .`: Exit 0 (Community-Namen nicht semantisch aktualisiert).
Naechster Schritt: Fix-Commit, frische GPT-6.2-Sol-Session fuer ausschliesslich den verbliebenen Iterator-Befund und die drei Fix-Pfade (db.ts, Regressionstest, Checkpoint). Bei GO fuer genau diesen Commit stoppen, keine weiteren Aenderungen, kein Merge, kein Push. M0-07/08 bleiben UNVERIFIED. Vorbestehende fremde Aenderungen bleiben unberuehrt.

## Akzeptiertes externes GO und Paketabschluss (2026-12-05)

Dieser Abschluss ersetzt die historischen Nächster-Schritt-Angaben oben.

- GPT 6.2 Sol erteilte **GO für exakt `1d40751eb9b4309c1a5d90749e9224cd75045cd1` ausschließlich im verbliebenen Iterator-Scope**: 2/2 gezielte Regressionen und 14/14 zusätzliche eigene synthetische Proben bestanden. Die übrigen Befunde waren im vorherigen Nachreview geschlossen. [Originaler gezielter Nachreview](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A819b32cc-e753-4b89-ba3d-1fd53f9cab1c%3Adelegate-task%3A6c67692f-956f-48d3-bc67-dfb4ad4d4b5a).
- Nutzer akzeptiert das GO und autorisiert Integration/Abschluss. Paket-Branch vor Integration exakt auf dem geprüften Commit; `main` ist dessen Vorfahr. `git merge --ff-only` integriert von `72f62de9` auf `1d40751e`. Keine Code-/Teständerung; reiner Dokumentations-Folgecommit für STATUS, REVIEWS, T9/T10 und diesen Checkpoint.
- Auf `main` @ `1d40751e`: **184/184 M0-Tests, 42 Suites, 0 Skips, Exit 0** (`node --import tsx --test` auf allen `tests/m0-*.test.ts`); `npx tsc --noEmit`, `npx eslint` auf allen 12 TS-Dateien des Paket-Diffs `72f62de9..1d40751e` und `graphify update .`: jeweils **Exit 0**. Graphify meldet keine Code-Topologieänderung.
- Logs im Workspace oberhalb von `repo/`: `paket-2-close-m0.log`, `paket-2-close-typecheck.log`, `paket-2-close-eslint.log`, `paket-2-close-graphify.log`. Der vollständige M0-Lauf war vor Typecheck/ESLint beendet, keine parallele Ausführung dieser Prüfungen.
- Cleanup: Integrierten Paket-Branch `m0/paket-2-sqlite-parity` mit `git branch -d` entfernt, nachdem sein exakter Head und die Integration bestätigt waren. Keine temporären Paket-2-Worker-Worktrees mehr registriert. Beta-Worktree/Branch und `feat/exam-platform-m1-m5` unverändert erhalten.
- Fremde Änderungen in `AGENTS.md`, `.scratch/` und `docs/agents/` per SHA-256-Dateiliste bytegenau unverändert bestätigt; AGENTS-Diff ebenfalls identisch. Nur fünf explizite Abschlussdokumente werden committed.
- T9/T10 ERLEDIGT. M0-07/08 **UNVERIFIED**. Kein Push, kein Start von Paket 3; STOP nach Abschluss, Folgepaket erst in neuer Session.
