# Paket 3: Merge-Semantik und Pre-Activation

Stand: 2026-12-05. Paketbranch `m0/paket-3-merge-semantics`, Basis `main` / `5d51d0ec`.

## Grenzen und Ablauf

- Nutzerauftrag: T4–T7, TDD und Ponytail. Kein Push, kein Merge nach main. Bei externem Paket-GO auf exakt dem geprüften Commit stoppen.
- Serverachse strikt seriell: T4 → T5 → T6 → T7-Server, je Ticket frischer DeepSeek-Worker im eigenen Worktree auf aktualisierter Paketbasis.
- T7-Legacy unabhängig parallel, ausschließlich `migrate-legacy.ts` und eigene Tests.
- Implementer: OpenCode / OpenRouter `openrouter/deepseek/deepseek-v4.1-flash-1017`, `variant=high`.
- Vor externem Review: Integration, eigene Prüfungen, interner Standards-/Spec-Review. Externer Reviewer GPT 6.2 Sol; Nachreviews nur bestätigte Blocker und betroffene Fix-Pfade.
- Vollständige M0-Suite getrennt und zeitlich vor Typecheck/ESLint. Nur synthetische Temp-Profile. M0-07/08 bleiben UNVERIFIED.
- Vorbestehende Änderungen in `AGENTS.md`, `.scratch/`, `docs/agents/` erhalten und nicht Teil des Pakets.

## Initialer Zwischenstand

Noch kein Ticket integriert. Paket-Code unverändert auf `5d51d0ec`.

Laufende Worker:

- T4: `node:delegated-task:command%3Amcp%3Abaf3ea4b-9827-4487-b9ed-d1c4ea901b1b%3Adelegate-task%3A36f934dc-d5e6-4bf4-871d-404ef243b9d9`.
- T7-Legacy: `node:delegated-task:command%3Amcp%3Abaf3ea4b-9827-4487-b9ed-d1c4ea901b1b%3Adelegate-task%3A223849dc-d7b0-4314-b695-352b5f46f3ba`.

Nächster Schritt: Worker-Abschlussmeldungen lesen, Diff/Red-Green-Nachweise prüfen und einzeln integrieren. Erst danach frischen T5-Worker starten; T7-Legacy darf unabhängig integriert werden.

## Zwischenstand nach T7-Legacy-Integration

- Paket-Code-Commit: `2a269aa5` (Cherry-Pick von Worker-Commit `b443ad86`). Nur `src/store/sqlite/migrate-legacy.ts` und `tests/m0-audit-legacy-validation-3-9.test.ts` integriert.
- T7-Legacy umgesetzt und lokal geprüft: Snapshot-SHA-256 sowie Inhaltsvergleich bei vorhandenen IDs. T7 insgesamt bleibt offen bis Server-Validierung und Paket-Review.
- Worker meldete Red-Nachweis (Digest-Abweichung und Chat-ID-Konflikt) und Green. Eigene Diff-/Testinspektion durchgeführt; unabhängiger Paket-Review noch ausstehend.
- Vollständiger M0-Lauf auf `2a269aa5`: `node --import tsx --test` mit allen 18 `tests/m0-*.test.ts`: **186/186 bestanden**, 0 übersprungen (105 s). Log: `.scratch/paket3-legacy-m0.log`.
- Erst nach Ende dieses M0-Laufs separat: `npx tsc --noEmit` **Exit 0**, ESLint beider geänderter Dateien **Exit 0**, `git diff --check` **Exit 0**. Der vom Worker berichtete Plugin-Typecheck-Fehler besteht im Integrationscheckout nicht. Log: `.scratch/paket3-legacy-typecheck.log`.
- `graphify update .`: **Exit 0**, Graph aktualisiert; Hinweis auf veraltete Community-Namen ohne Einfluss auf Code-Gate. Log: `.scratch/paket3-legacy-graphify.log`.
- T7-Legacy-Worker abgeschlossen; T4-Abschlussmeldung weiterhin ausstehend. Nicht pollen oder ersetzen. T4-Task-ID siehe oben.
- Nächster Schritt: T4-Abschlussmeldung prüfen und integrieren, anschließend frischen DeepSeek-High-Worker für T5 auf aktualisiertem Paketbranch starten. Danach T6 und T7-Server seriell. Abschließend interne Reviews und externer GPT-6.2-Sol-Paketreview.
- Noch kein externes Paket-GO. Kein Merge nach main, kein Push. Vorbestehende Änderungen unverändert erhalten.

## Zwischenstand nach T4-Integration / T5-Start

- Paket-Code-Commit: `3ac02107ed9ee41e5522e2480efcec78eb794abb` (T4, Cherry-Pick von `df017bf6`). T7-Legacy bleibt enthalten.
- T4-Diff und neue Tests gegen Ticket/`contracts/learner.ts` gelesen. Worker meldete drei rote Regressionen vor Implementierung. Eigener Integrationslauf: neue T4-Suite + M0-06b **7/7 bestanden** (26 s), Log `.scratch/paket3-t4-tests.log`.
- Anschließend separat: repo-weites `npx tsc --noEmit` **Exit 0** (Log `.scratch/paket3-t4-typecheck.log`); ESLint für `backups-v2.ts` und T4-Test **Exit 0**; `git diff --check` **Exit 0**. Vollständige M0-Suite zuletzt auf `2a269aa5` geprüft, nach T4 nur dieser Integrationslauf; komplettes Paket-Gate folgt nach T7-Server.
- T4 und T7-Legacy sind umgesetzt, noch nicht extern akzeptiert. Interner Review soll insbesondere ID-Namensraumkollisionen prüfen: Quell-Remapping darf legitime vorhandene Zielreferenzen nicht auf andere Evidenz umlenken (T4 remappt derzeit auch die vorhandene Hälfte gemeinsam gemergter Watchpoints/Observations). Zunächst reproduzieren, nur bestätigte Fehler beheben; nicht parallel zum T5-Worker `backups-v2.ts` bearbeiten.
- T4- und T7-Legacy-Worker abgeschlossen. Frischer T5-Worker auf Basis `3ac02107`: `node:delegated-task:command%3Amcp%3Ae3c7b9ab-7c41-420d-98fa-2854dbe2d600%3Adelegate-task%3A8960b05e-572e-4adb-9ca0-662d6f5e7b08`.
- Graphify nach T4 aktualisiert, **Exit 0**, Log `.scratch/paket3-t4-graphify.log`.
- T5: OpenCode/OpenRouter `openrouter/deepseek/deepseek-v4.1-flash-1017`, `variant=high`, eigener Worktree. Erlaubt nur `backups-v2.ts`, bei Bedarf `library.ts`, eigener T5-Test. TDD/Ponytail, keine weiteren Worker, kein Push/Main-Merge. Abschlussmeldung weckt den Orchestrator; nicht pollen oder warten.
- Nächster Schritt: T5-Abschluss prüfen, integrieren und lokal verifizieren; danach frischen T6-Worker starten (Ticket `T06-3.8-graph-and-chat-merge-parity.md`), danach T7-Server. Nach Ende aller Implementierung vollständige M0-Suite, anschließend Typecheck/ESLint, interne Standards-/Spec-Reviews, dann externer GPT-6.2-Sol-Paketreview.

## Destillierte Verträge für die nächsten Briefs

- T4: `contracts/learner.ts` wertet Korrekturen rückwärts nach Arrayreihenfolge aus. Kein Sortieren nach `at`. `dedupeKey` behält Ziel-ID; eingehende `evidenceIds` remappen. Korrektur-ID mit abweichender Payload kontrolliert ablehnen.
- T5: `planLibraryRestore()` liefert den vollständigen Zielkatalog UND `files: Map<id, Buffer|string>` mit gewählter Quelle. Bestehende IDs dürfen neuere Namen, Ordner und Bytes erhalten. Nicht alten Zielkatalog neu laden/IDs überspringen. Staging von geplantem Baum statt Überschreiben lebender Hardlinks; Dry-run muss denselben Plan prüfen und schreibfrei bleiben.
- T6: `effectiveChatModifiedAt` in `contracts/migration.ts` umfasst Kopf, Side-Chats, Turns und Extraktionen. Graph-Altimport in `server/migration.ts`: Sources nach importedAt plus Extraktionsunion nach startedAt; Organisation erhält Zielplatzierungen und ergänzt fehlende; Positionskonflikte nach updatedAt, bei Gleichstand Ziel bevorzugen.
- T7-Server erst nach T4–T6 und auf T10-Summary-Vertrag (`store/exam-sim-summary.ts`). Physische SQLite-Integrität genügt nicht; JSON-Payloads und Summary vor Aktivierung prüfen, Fehler ohne Zieländerung.

## Zwischenstand nach T5-Integration / T6-Start

- Paket-Code-Commit: `480ac11a` (T5, Cherry-Pick von `19ee0ee3`). Diff und Tests gelesen; vollständiger Library-Plan einschließlich Dateiquellen, Umbenennungen, Folder-Moves und neueren Bytes umgesetzt. T4 und T7-Legacy bleiben enthalten.
- Eigener Integrationslauf mit M0-06a, M0-06b, Dry-run-Hardening, Study Library und neuer T5-Suite: **33/33 bestanden**, Exit 0 (54 s), Log `.scratch/paket3-t5-tests.log`. Neuer Test prüft auch zweiten Merge, verlustfreie Pfadkollision und unverändertes Ziel bei Ablehnung.
- Repo-weites `npx tsc --noEmit`: **Exit 0**, Log `.scratch/paket3-t5-typecheck.log`; der Worker-Pluginfehler besteht hier nicht. ESLint für `backups-v2.ts` und T5-Test sowie `git diff --check`: **Exit 0**. Vollständiges M0-Gate weiterhin am Paketende, getrennt vor Typecheck/ESLint.
- T5-Worker abgeschlossen. Frischer T6-Worker läuft mit OpenCode/OpenRouter `openrouter/deepseek/deepseek-v4.1-flash-1017`, `variant=high`, eigener Worktree auf Paketbasis mit T5: `node:delegated-task:command%3Amcp%3A5ab461c5-1238-40b7-8908-578d3d0a84e5%3Adelegate-task%3A663a25f0-4945-42fb-8885-1ff68a272d4b`.
- Erlaubte T6-Dateien: ausschließlich `src/server/backups-v2.ts` und eigener `tests/m0-audit-graph-chat-merge-3-8.test.ts`. TDD/Ponytail, Altimport/V2-Vergleich synthetischer Profile, keine weiteren Worker, kein Push/Main-Merge. Abschlussmeldung weckt den Orchestrator; nicht pollen oder warten.
- Nächster Schritt: T6-Abschluss lesen, Diff/Rot-Grün prüfen, integrieren und gezielt verifizieren. Danach frischen T7-Server-Worker starten. Bekannte T4-ID-Namensraum-Vermutung im internen Review reproduzieren, nur bestätigte Fehler beheben; Serverdatei während T6 nicht bearbeiten.
- Danach vollständige M0-Suite, separate Typecheck/ESLint-Gates, interner Standards-/Spec-Review und externer GPT-6.2-Sol-Paketreview. Stoppen bei externem GO auf exakt geprüftem Commit. Kein Merge nach main, kein Push. M0-07/08 bleiben UNVERIFIED. Vorbestehende Änderungen erhalten.
- Graphify nach T5 aktualisiert, **Exit 0**, Log `.scratch/paket3-t5-graphify.log` (Community-Namenshinweis ohne Einfluss auf Code-Gate).

## Zwischenstand nach T6-Integration / T7-Server-Start

- Paket-Code-Commit: `50838f16` (T6, Cherry-Pick von `ec90dd9f`). Diff und Tests gelesen: Graph-Sources/Extraktionen, Organisation und Positionen nach Altimport-Regeln; Chatkonflikte mit `effectiveChatModifiedAt` inklusive verschachtelter Aktivität. T4/T5 und T7-Legacy bleiben enthalten.
- Eigener Integrationslauf neue T6-Suite + M0-06b + migration: **19/19 bestanden**, Exit 0 (27 s), Log `.scratch/paket3-t6-tests.log`. Anschließend separat repo-weites `npx tsc --noEmit` **Exit 0**, ESLint beider T6-Dateien **Exit 0**, `git diff --check` **Exit 0**. Typecheck-Log `.scratch/paket3-t6-typecheck.log`.
- T6-Worker abgeschlossen. Frischer T7-Server-Worker im eigenen Worktree auf Paketbasis mit T6 gestartet: `node:delegated-task:command%3Amcp%3A371ab0ab-418c-462c-8c0b-7c65e947c88f%3Adelegate-task%3Aafe85f66-a9ef-441a-a25f-d344bd86b1c8`. OpenCode/OpenRouter `openrouter/deepseek/deepseek-v4.1-flash-1017`, `variant=high`. Nicht pollen oder warten; Abschluss weckt Orchestrator.
- Erlaubte T7-Server-Dateien ausschließlich `src/server/backups-v2.ts` und neuer `tests/m0-audit-semantic-validation-3-9.test.ts`. ReadOnly-Payloadvalidierung vor Replace/Merge und Dry-run, gemeinsamer T10-Summary-Vertrag, keine Live-Reparatur; nur synthetische Profile. TDD/Ponytail, keine weiteren Worker, kein Push/Main-Merge.
- Nächster Schritt: T7-Server-Abschluss prüfen, integrieren und gezielt verifizieren. Danach bekannte T4-ID-Namensraumvermutung im internen Review reproduzieren (bestehende Zielreferenzen dürfen nicht mit Quell-ID-Remap umgelenkt werden), nur bestätigte Fehler beheben. Während T7-Server keine parallele Implementierung auf `backups-v2.ts`.
- Abschließend vollständige M0-Suite getrennt vor Typecheck/ESLint, interne Standards-/Spec-Reviews, externer GPT-6.2-Sol-Paketreview auf exakt geprüftem Commit. Nachreviews ausschließlich bestätigte Blocker und betroffene Fix-Pfade. Bei externem Paket-GO stoppen. Kein Merge nach main, kein Push, M0-07/08 UNVERIFIED. Vorbestehende Änderungen in AGENTS.md/.scratch/docs/agents erhalten.
- Graphify nach T6 gestartet, beim Checkpoint noch aktiv (Exec-Session `94795`), Log `.scratch/paket3-t6-graphify.log`. Abschluss/Exit beim nächsten Einstieg prüfen; noch kein Erfolg behauptet.

## T7 integriert und interner Zwei-Achsen-Review

- T7-Server integriert als `fbcb6859` (Worker `94c7f5c6`): semantische ReadOnly-Prüfung vor Aktivierung, T10-Summary-Marker-Kompatibilität. Alle Implementierungsworker abgeschlossen.
- Interner Standards-Review auf `main...fbcb6859`: 0 harte Befunde; optional gemeinsame Graph-Merge-Helfer bei späterer Änderung, kein Paketblocker. Keine Erweiterung vorgenommen.
- Interner Spec-Review auf demselben Commit: 2 bestätigte Blocker, T4-Zielreferenzen bei ID-Namensraumkollision und T7-Grading-Listen. Beide durch Orchestrator mit roten Regressionstests reproduziert; kleine Fixes auf betroffenen Pfaden umgesetzt. T4 erhält gültige Ziel-IDs einschließlich resolvedByEvidenceId, eingehende IDs werden weiter remappt. T7 prüft criteria/clarifications samt Einträgen.
- T4-Rot: `.scratch/paket3-namespace-red.log`, 1/4 fehlgeschlagen (Ziel-ID collision verloren). T4+T7 vor Grading-Fix: 12/12 grün, `.scratch/paket3-t7-namespace-green.log`. T7-Rot: `.scratch/paket3-grading-red.log`, erwartete Ablehnung fehlte bei criteria=null.
- Vollständige M0-Suite vor Grading-Fix: 203/203, 48 Suites, 0 Skip, Exit 0 (104 s), `.scratch/paket3-full-m0.log`. Nach Fix vollständiger Lauf erneut gestartet: `.scratch/paket3-final-m0.log`; Typecheck/ESLint erst nach dessen Ende.
- T6-Graphify-Log endet mit erfolgreichem Graph-Update; alter Exec-Handle nach Kontextwechsel nicht verfügbar, daher kein nachträglicher Exit-Code behauptet. Graph wird am Paketende erneut verifiziert.
- Sicherheitsbackup bei ungültiger Live-Merge-Ziel-DB bleibt bestehendes Verhalten; verwaltete Daten unverändert. Kein ungefragtes Umordnen des Backup-/Lock-Protokolls; externer Reviewer erhält diesen Prüfpunkt.
- Nächster Schritt: aktuellen vollständigen M0-Lauf abschließen, separat Typecheck/ESLint, Fix-Commit und Graphify, dann genau ein unabhängiger GPT-6.2-Sol-Paketreview auf exakt geprüftem Commit. Nachreviews ausschließlich bestätigte Blocker/Fix-Pfade. Bei externem GO stoppen, kein Main-Merge/Push. M0-07/08 UNVERIFIED. Vorbestehende Änderungen erhalten.

## Verifizierter Stand vor externem Paketreview

- Vollständige M0-Suite mit beiden Produktionsfixes: **204/204**, 48 Suites, 0 Fail/Skip, Exit 0 (97,5 s), `.scratch/paket3-final-m0.log`.
- Danach separat Typecheck: zunächst drei TS2532 ausschließlich im neuen Test; explizite assert.ok für Watchpoint/Observation ergänzt. Betroffene T4-Suite erneut **4/4**, Exit 0, `.scratch/paket3-namespace-final.log`. Produktionscode seit vollständigem M0-Lauf unverändert.
- Erneut separat `npx tsc --noEmit`: **Exit 0**, `.scratch/paket3-final-typecheck.log`; ESLint aller sieben Paket-TS-Dateien **Exit 0**, `.scratch/paket3-final-eslint.log`. `git diff --check`: Exit 0.
- `graphify update .`: **Exit 0**, 12539 Knoten, `.scratch/paket3-final-graphify.log`; Warnung veralteter Community-Namen ohne Einfluss auf Code-Gate.
- T4–T7 umgesetzt, beide internen Spec-Blocker behoben; externe Paketakzeptanz steht aus. Keine laufenden Implementierungsworker. Nächster Schritt: unabhängiger GPT-6.2-Sol-Review auf dem nachfolgenden exakten Fix-Commit gegen main. Stop bei externem GO, kein Merge/Push.

## Externer Paketreview gestartet

- Exakt geprüfter Paketcommit: `d7bd084f0bcbf9ab6ca7da10c22ccaa721f61fcb`, Basis main `5d51d0eca9eef5b66f6655a7010ad560c58e999c`. Produktionscode eingefroren bis Review-Ergebnis.
- Unabhängiger Reviewer GPT-6.2-Sol, High: `node:delegated-task:command%3Amcp%3A32905c68-8f79-41fc-ae9d-8cdc635f0a31%3Adelegate-task%3A10464d8f-c567-4c1b-878d-59059901aa2f`. Read only, T4–T7, genaues Paket-GO/NO-GO. Abschluss weckt Orchestrator; nicht pollen/warten.
- Dieser Folgecommit enthält ausschließlich Review-Metadaten. Kein Code seit Prüfcommit verändert.
- Nächster Schritt: Review-Ergebnis lesen, Blocker gegebenenfalls reproduzieren und klein per TDD korrigieren; Nachreview ausschließlich bestätigte Blocker und betroffene Fix-Pfade. Bei externem Paket-GO stoppen. Kein Merge nach main, kein Push. M0-07/08 UNVERIFIED. Vorbestehende Änderungen unverändert erhalten.

## Externes NO-GO und gezielte Nachbesserung (2026-12-05)

- Externer GPT-6.2-Sol-Review auf exakt d7bd084f: NO-GO. Vier synthetisch reproduzierte Blocker, je einer in T4/T5/T6/T7. Die bisherigen beiden internen Fixes wurden bestätigt. Kein allgemeiner neuer Paketreview erforderlich: Nachreview nur diese vier Blocker und betroffene Fix-Pfade.
- T4: Hin-/Rückmerge gemeinsamer restore-ID verändert [exclude, restore] zu [restore, exclude]. Arrayreihenfolge ist fachlich maßgeblich; kein Timestamp-Sortieren. mergeEvidenceAdjustments/Vertragsfunktionen gelesen, Befund durch Map-Insertionsreihenfolge nachvollziehbar. Rotnachweis durch frischen Worker vor Fix vorgeschrieben.
- T5: Live-Baum-Vorprüfung reserviert alte Pfade trotz vollständigem neuen Library-Plan. Derselbe Stable-ID-Move topic.md -> moved.md mit neuem Ordner topic.md ist im bestehenden Dry-run-Hardening-Test fälschlich als Ablehnung spezifiziert. Diesen Test im T5-Fix korrigieren; Vorschau bleibt schreibfrei, zwei Live-Merges müssen IDs/Pfade/Bytes bewahren. Echte Konflikte im finalen Plan weiter ablehnen.
- T6: JSON.parse(existingText) wirft bei defektem Ziel-sources.json; äußerer Catch behält defekte Datei. Altimport behandelt dieses Ziel als leere gültige Quellenmenge und übernimmt eingehende Quellen. Enger Fix nur in Sources-Merge; Altimport/V2-Vergleich auf synthetischen Zielkopien.
- T7: errorSplit wird bisher nicht validiert, scoring.ts liest conceptual/execution/careless. Regression mit aktueller konsistenter Summary und errorSplit=null in Replace/Merge/Dry-run muss vor Aktivierung abweisen und verwaltetes Ziel unverändert lassen. Kleiner Fix direkt durch Orchestrator gemäß Workflow; keine zusätzlichen Validierungsprojekte.
- Aktueller Code unverändert seit d7bd084f; Paketbranch vor diesem Dokumentationscommit 218ae935. M0 204/204, Typecheck/ESLint sind historische Nachweise vor den nun nötigen Fixes, keine Akzeptanz dieser Blocker.
- Frischer T4-DeepSeek-Worker: node:delegated-task:command%3Amcp%3A32905c68-8f79-41fc-ae9d-8cdc635f0a31%3Adelegate-task%3A4a33b738-d335-4386-b852-6512a933234f. OpenCode/OpenRouter openrouter/deepseek/deepseek-v4.1-flash-1017, variant=high, isolation=worktree auf lokaler Paketbasis 218ae935. Erlaubt nur backups-v2.ts und T4-Test. TDD/Ponytail, keine weiteren Worker. Abschluss weckt Orchestrator; nicht pollen/warten.
- Nächster Schritt: T4-Ergebnis lesen, Rot/Grün und Diff prüfen, integrieren. Danach T5 seriell mit frischem DeepSeek-Worker; kleine T6/T7-Befunde gemäß Workflow direkt selbst per TDD. Keine parallelen Änderungen an backups-v2.ts. Abschließend vollständiger M0-Lauf getrennt vor Typecheck/ESLint, Graphify, exakter Fix-Commit und unabhängiges GPT-6.2-Sol-Nachreview nur der vier Blocker/Fix-Pfade.
- Stop bei externem Paket-GO. Kein Main-Merge, kein Push. M0-07/08 UNVERIFIED. Vorbestehende Änderungen AGENTS.md/.scratch/docs/agents bleiben erhalten.

## T4-Blocker integriert, T5 gezielt delegiert (2026-12-05)

- T4-Worker 1525709e nach Diff-/Vertragspruefung als 3e58727cdc43f63f3d15ad4c85819805946b522f integriert. Gemeinsame Korrektur-IDs dienen als Reihenfolgeanker, widerspruechliche Historien werden abgelehnt; unabhaengige Korrekturen bleiben target-first, keine Timestamp-Sortierung.
- Worker-Rotnachweis: 3 neue Regressionen rot, 4 bestehende gruen. Lokal nach Integration T4 + M0-06b erneut 11/11 Tests, 2 Suites, 0 Skip, Exit 0. ESLint beider T4-Dateien separat Exit 0. Typecheck separat gestartet (Abschluss siehe Folgeeintrag).
- Frischer T5-Worker: node:delegated-task:command%3Amcp%3A155ecb3c-f047-4849-b52c-f4b70eb20490%3Adelegate-task%3Aab064379-19e2-4df7-b039-9654f0a50c78. OpenCode/OpenRouter openrouter/deepseek/deepseek-v4.1-flash-1017, variant=high, isolation=worktree, lokale Basis 3e58727c. Nur backups-v2.ts, T5-Test und dryrun-hardening-Test erlaubt, TDD/Ponytail. Keine weiteren Server-Aenderungen bis Integration; Abschluss weckt Orchestrator, nicht pollen/warten.
- T5-Brief: gueltigen Stable-ID-Move topic.md -> moved.md samt neuer topic.md/child.md zulassen, finale Planpfade statt veraltetem Live-Baum pruefen; falsche Ablehnungsregression korrigieren. Vorschau ohne Mutation/Live-Hardlinks, zwei echte Merges mit IDs/Pfaden/Hashes/Bytes und Idempotenz pruefen; finale echte Konflikte weiterhin abweisen.
- T6/T7-Pfade read-only bestaetigt: mergeGraphSourcesText parst defektes bestehendes JSON ohne lokalen Fallback; Grading-Validator liest errorSplit bisher nicht. Noch keine Aenderungen an diesen Pfaden.
- Naechster Schritt: T5-Ergebnis lesen, Diff/Rot/Grün pruefen und integrieren. Danach kleine T6/T7-Blocker selbst seriell per TDD; gesamte M0-Suite getrennt vor Typecheck/ESLint, Graphify, exakter Fix-Commit und unabhaengiges GPT-6.2-Sol-Nachreview nur der vier Blocker/Fix-Pfade.
- Paket bleibt NO-GO bis externem Paket-GO. Kein Main-Merge, kein Push; M0-07/08 UNVERIFIED. Vorbestehende AGENTS.md/.scratch/docs/agents unveraendert erhalten.
- Abschluss T4-Integrationsgate: separat npx tsc --noEmit ebenfalls Exit 0. Vollstaendige M0-Neuabnahme folgt erst nach allen vier Blocker-Fixes.

## T5 integriert, kleine T6/T7-Blocker per TDD behoben (2026-12-05)

- T5-Worker 941abf46 nach Diff-/Aufruferpruefung als 7366c56d integriert. Vollstaendiger Library-Plan statt veraltetem Live-Baum validiert. Lokal betroffene T5/Dry-run/M0-06b-Suiten: 22/22, 5 Suites, 0 Skip, Exit 0.
- T6: Neue Regression ueber exportProfile/importProfile und V2-Restore auf synthetischen Zielen mit identisch defektem sources.json. Vor Fix rot beim Lesen des weiterhin defekten V2-Ergebnisses; Altimport-Recovery erfolgreich. Kleiner lokaler JSON-Parse-Fallback fuer bestehende Quellen; eingehende Syntaxpruefung unveraendert. Danach T6-Suite 3/3, Exit 0, inklusive Vorschau ohne Mutation und zwei Live-Merges.
- T7: Neue Regression mit aktueller konsistenter Summary und errorSplit=null (zusaetzlich falscher Zahlentyp/fehlendes omitted). Vor Fix rot: Replace aktivierte ungueltige Payload. Validator prueft errorSplit-Objekt und alle vier numerischen Vertragsfelder. Danach T7-Suite 10/10, Exit 0; Replace/Merge/Dry-run mit unveraenderten Ziel-Fingerprints.
- Vollstaendige M0-Neuabnahme laeuft in .scratch/paket3-blocker-final-m0.log; Typecheck/ESLint erst nach Abschluss. Graphify separat gestartet. Alle vier Fixes werden danach auf exaktem Commit an frischen GPT-6.2-Sol-Nachreview delegiert, ausschliesslich bestaetigte Blocker und betroffene Fix-Pfade.
- Kein allgemeiner Wiederholungsreview, kein Main-Merge/Push. Paket weiterhin NO-GO bis externer Abnahme. M0-07/08 UNVERIFIED. Vorbestehende AGENTS.md/.scratch/docs/agents erhalten. Keine laufenden Implementierungsworker.

## Finale lokale Gates der vier Blocker-Fixes

- Vollstaendige M0-Suite nach allen vier Fixes: 209/209 Tests, 48 Suites, 0 Fail/Skip, Exit 0 (118,6 s), .scratch/paket3-blocker-final-m0.log. Danach separat npx tsc --noEmit: Exit 0, .scratch/paket3-blocker-typecheck.log. ESLint aller acht Paket-TS-Dateien gegen main separat Exit 0, .scratch/paket3-blocker-eslint.log. Worker-Plugin-Typecheckfehler tritt auf dem Paketbranch nicht auf.
- Graphify update .: Exit 0, 12541 Knoten, .scratch/paket3-blocker-graphify.log. Warnung zu Community-Namen; kein fehlgeschlagener Code-Gate.
- Interne gezielte Diff-/Vertragspruefung der vier Fixes: gemeinsame Korrektur-IDs erhalten beide Ordnungen, Widersprueche werden atomar abgewiesen; vollstaendiger Library-Katalog wird gegen seinen finalen Pfadbaum validiert, Attachments unveraendert; Graph-Fallback nur fuer syntaktisch defektes bestehendes sources.json; errorSplit wird nach ExamTaskGradeResult-Vertrag vor Aktivierung geprueft. Bestehende Summary-Rebuild-Kompatibilitaet bleibt erhalten. Keine weiteren internen Blocker in diesen Fix-Pfaden.
- Naechster Schritt: frischer unabhaengiger GPT-6.2-Sol-Nachreview auf dem folgenden exakten Fix-Commit gegen den urspruenglich geprueften d7bd084f. Nur vier bestaetigte Blocker und betroffene Fix-Pfade, keine erneute allgemeine Paketpruefung. Bis externem GO weiterhin NO-GO. Stop bei GO, kein Main-Merge/Push.

## Gezieltes externes Nachreview gestartet

- Exakter Fix-Commit: a4ddcfc5f4fccfac274b8b23e0150425422687cc. Keine Codeaenderungen bis Review-Ergebnis.
- Frischer unabhaengiger Reviewer GPT-6.2-Sol High: node:delegated-task:command%3Amcp%3A70068cce-c638-4b35-9e6c-def9c5d869a3%3Adelegate-task%3Aba739fc6-38c6-458e-8b51-4d9e2ec32b14. Read-only, nur die vier bestaetigten Blocker und betroffenen Fix-Pfade seit d7bd084f. Kein allgemeiner erneuter Review. Abschluss weckt Orchestrator; nicht pollen/warten.
- Naechster Schritt: Ergebnis lesen; bei GO fuer exakten Fix-Commit Abschluss dokumentieren und STOPPEN, kein Main-Merge/Push. Bei NO-GO nur reproduzierte verbleibende Blocker per TDD korrigieren. M0-07/08 UNVERIFIED. Vorbestehende Aenderungen erhalten.
- Dieser Folgecommit enthaelt nur Review-Metadaten; gepruefter Code unveraendert.

## Abschluss: externes Paket-GO / vereinbarter Stop (2026-12-05)

- Frischer unabhängiger GPT-6.2-Sol-High-Nachreview abgeschlossen: **GO für Paket 3 auf exakt `a4ddcfc5f4fccfac274b8b23e0150425422687cc`**. Alle vier bestätigten Blocker geschlossen. Für die übrigen Paketpfade gilt der externe Review von `d7bd084f` fort; kein allgemeiner Wiederholungsreview.
- [Originales Nachreview](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A70068cce-c638-4b35-9e6c-def9c5d869a3%3Adelegate-task%3Aba739fc6-38c6-458e-8b51-4d9e2ec32b14). Ergebnis beim Abschluss direkt aus dem Reviewer-Thread gelesen.
- Reviewer: **12/12 gezielte Windows-Regressionstests**, 0 Fehler/Skips, Exit 0, ausschließlich synthetische Temp-Profile. Zusatzprüfungen: 4.225 Korrekturfolgen-Paare (alle 2.292 widersprüchlichen Paare abgewiesen), echte finale Library-Pfadkollisionen und nicht endliche `errorSplit`-Werte bei veraltetem Summary-Marker. Read-only Review; keine Codeänderung.
- Lokale Gates vor Nachreview siehe oben: 209/209 M0-Tests, getrennte Typecheck-/ESLint-Läufe, Graphify jeweils Exit 0. Beim Abschluss bestätigt: `7d84f8e7` unterscheidet sich von `a4ddcfc5` ausschließlich im Checkpoint; Code und Tests unverändert. Kein neuer Testlauf für reine Abschlussdokumentation.
- T4–T7 **ERLEDIGT auf Paketbranch**. STATUS, Ticket-Dateien und Review-Protokoll entsprechend aktualisiert. Abschlusscommit enthält nur Dokumentation; das GO bleibt an den exakten Code-Commit gebunden.
- **STOP erreicht. Kein Merge nach `main`, kein Push, kein Start von Paket 4.** M0-07/08 bleiben **UNVERIFIED**; T11/T12 offen. Keine laufenden Implementierungs-/Reviewworker. Vorbestehende Änderungen in `AGENTS.md`, `.scratch/` und `docs/agents/` erhalten; kein Worktree-/Branch-Cleanup in diesem Abschluss.

## Integration und Abschluss auf main (2026-12-06)

- Nutzer akzeptiert externes GO. Vor Integration geprüft: `a4ddcfc5f4fccfac274b8b23e0150425422687cc` ist direkter Vorfahr von `27a8b378331cec0e92370dabf715df4aa4a8c6ac`; sämtliche nachfolgenden Commits betreffen ausschließlich `docs/v0.9.0/` (`7d84f8e7`: Re-Review-Start-Checkpoint nur in `PAKET-3-CHECKPOINT.md`; `27a8b378`: GO-Stop-Dokumentation in `STATUS.md`, `REVIEWS.md`, `PAKET-3-CHECKPOINT.md`, `T04`–`T07`). Code und Tests sind gegenüber `a4ddcfc5` unverändert.
- `main` per `git merge --ff-only m0/paket-3-merge-semantics` von `5d51d0ec` auf `27a8b378` integriert.
- Frische Abschlussprüfungen auf `main` @ `27a8b378`:
  - Vollständige M0-Testsuite (isoliert): **209/209 Tests, 48 Suites, 0 Fehler, 0 Skips, Exit 0** (`node --import tsx --test` über alle 22 `tests/m0-*.test.ts`).
  - Getrennt danach: `npx tsc --noEmit` (**Exit 0**), `npx eslint` auf allen 8 TS-Dateien des Paket-Diffs `5d51d0ec..27a8b378` (**Exit 0**), `graphify update .` (**Exit 0**, keine Code-Topologieänderung).
- Dokumentation auf `main` abgeschlossen: `STATUS.md`, `REVIEWS.md`, `T04`–`T07` (`ERLEDIGT` auf `main`) und dieser Checkpoint.
- Cleanup sicher integrierter Worktrees/Branches durchgeführt: `m0/paket-3-merge-semantics` (`git branch -d`) sowie alle 7 sauberen, patch-äquivalent in `main` integrierten Worker-Worktrees und -Branches (`t3/t4-evidence-merge-remapping`, `t3/fix-t5-library-merge-staging-paths`, `t3/t7-legacy-import-validation`, `t3/77e92bc7`, `t3/t5-study-library-merge-apply`, `t3/graph-chat-merge-parity`, `t3/fix-evidence-merge-id-ordering`) entfernt und `git worktree prune` ausgeführt.
- Erhalten: `repo-beta-paket-1` (`fix/beta-v080-paket-1`), `feat/exam-platform-m1-m5` sowie vorbestehende Änderungen in `AGENTS.md`, `.scratch/` und `docs/agents/`.
- **M0-07/08 bleiben UNVERIFIED. Kein Push, kein Start von Paket 4.**
