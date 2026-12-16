# LearnHarness v0.9.0-beta.2

## 1 · Release-Ziel und Grenzen

**Konsolidierung.** Lernstand, Sitzungen und Eingaben bleiben zuverlässig. Der tägliche Einstieg und die Lernarbeit wirken hochwertig und konsistent. **07 ist verbindlich. 04 erlaubt Änderungen ausschließlich bei reproduzierten Fehlern mit realen PDFs.** Umfang bestätigt am 16.12.2026. Umsetzung je Paket separat beauftragen.

### Bewusst nicht in beta.2

| Ausgeschlossen | Grund |
|---|---|
| `feat/course-study-planning-v2` / [PR #44][p44], intelligente Tagesplanung, adaptiver Vorwissenstest, Unterrichtssteuerung mit Teilzielen und Zeitbudget | Eigene Planungs- und Lernregeln |
| Komplettredesign, weitere isolierte HTML-Demos, generative UI, neue Visual Map | Bestehende Komponenten gezielt verbessern |
| Klausurarbeitsbereich neu bauen, frei einstellbare Klausurdauer, Coach mit Planvergleich, Wissenssammlung/Formelbibliothek, strukturierter Vergleich mehrerer Abgaben | Eigene Abläufe und Datenmodelle |
| Neue Papierarten, umfangreiche Zeichenwerkzeuge, neue Zeichenengine, Maximierungsmodus, zweiter Entwurf, neue Diktat-Engines oder lokale Spracherkennung | Vorhandene Eingabewege genügen |
| Pi-Komplettupgrade, neue Provider, Community-Plugin-Katalog, neue Plugin-Oberflächen | Zu breite Schnittstellenänderungen |
| Vollständige Upstream-Übernahme, pauschale Dependabot-Merges, vorsorgliche PDF-Umbauten | Nur belegte Lücken gezielt schließen |

## 2 · Abschnitt A – Stabilisieren

**Start je Paket 01–04.** Frische OpenCode-Session, DeepSeek V4.1 Flash 1214 (max), solo ohne Orchestrator. Nur diesen Startblock, das beauftragte Paket und §4 anwenden. Pfade ab Repo-Wurzel, Zeilenstand `develop/v0.9.0@f49e3cb7`. Bei Verschiebungen Symbole suchen. Paketnummern sind unabhängig von den historischen A01–A10.

1. [AGENTS.md](../../AGENTS.md), [Domain](../agents/domain.md), [STATUS](STATUS.md), [Workflow](WORKFLOW.md), [GitHub-Regeln](../agents/github-workflow.md) und betroffene Abschnitte von [Spezifikation](v0.9.0-conceptual-spec.md) und [Umsetzungsplan](v0.9.0-implementation-plan.md) lesen. `git status -sb`, `git rev-parse HEAD`, §4 abgleichen. Eigener Arbeitsbranch ab aktueller Entwicklungslinie. Fremde Änderungen erhalten.
2. Nur isoliertes synthetisches Profil. Vor erstem Import `LH_DATA_DIR` und `LH_AUTH_FILE` auf frische temporäre Pfade setzen. Kein Nutzerprofil, kein `repo/data`. Testpfade unten mit `node --import tsx --test <Pfade>` ausführen. Für jeden Logikfix zuerst **Rot am realen Einstieg**, kleinster Fix, derselbe Test **Grün** plus Gegenfall. Upstream einzeln prüfen, Herkunfts-SHA bei Übernahme im Committext nennen.
3. **Sofort stoppen** bei unklarer Produktentscheidung, Architekturwechsel, deutlich mehr betroffenen Dateien als gelistet oder Konflikt mit fremder Arbeit. Befund, Pfad, Nachweis und benötigte Entscheidung melden. Kein Ausweichen auf weitere Pakete.
4. Diff und Aufrufer lesen, `npm run typecheck` und `npm run lint` getrennt prüfen. Vollsuite `npm test` und Plattformnachweise nach Risiko gemäß Workflow. Abschluss mit Basis-/Prüf-SHA bzw. uncommittiertem Diff, Rot/Grün, Restbefunden und fehlenden Nachweisen als `UNVERIFIED`. **Dann stoppen.** Kein Selbst-GO, Push, Merge, Release oder GitHub-Schreibzugriff. Unabhängige Prüfung der exakten Commit-SHA vor Integration bleibt Pflicht. Frontier-Reviews unten sind Empfehlungen für die anschließende Übergabe.

### 01 · P0 – Import-CI und Sicherheitsabgleich

- **Ziel / Grenze.** [CI-Fehler][ci] ursächlich klären, relevante Risiken für `develop` einordnen. Keine pauschalen Dependency-Umbauten, Major-Upgrades, automatische Audit-Fixes oder Abschwächung von Assertions.
- **Einstieg.** `tests/notes-import-route.test.ts:43–78` (200/1-ms-Timer, `peak`, `requestIndex`) gegen `app/api/graph/import/route.ts:120,207–237` (`POST`, drei Worker). [.github/workflows/ci.yml](../../.github/workflows/ci.yml#L28) nutzt Node 26. [#37][i37] betrifft zunächst `main`, Details nur in der Maintainer-Sicherheitsansicht gemäß [SECURITY.md](../../SECURITY.md). [#27][i27] / [Upstream #1111][u1111] (`e672f28e`) mit `package-lock.json:1661,7988,8946,11368,18102` (@hono/node-server, cross-spawn, dompurify, hono, ws) und PRs aus §4 vergleichen.
- **Abhängigkeit.** Keine. Import und Sicherheitsabgleich getrennt abschließen. Fehlender privater Zugriff blockiert nur das Sicherheitsurteil.
- **Abnahme / Tests.** CI-Fehler als Ausgangsbeleg sichern. Bei Timingursache die ersten drei Testaufrufe synchronisieren und eine spätere Datei vor Index 0 kontrolliert abschließen lassen. Mehrfach einzeln und unter Last prüfen, weiterhin genau drei parallele Worker, alle Indizes, gemischte Ergebnisse und Fehlerdetails. `tests/notes-import-queue.test.ts` mitprüfen. Pflicht-CI auf Ziel-SHA separat belegen.
- **Sicherheitsabnahme.** Je zugänglichem #37-Befund privat Einstufung, Betroffenheit der Entwicklungslinie und weiteren Umgang festhalten. Keine Alerts schließen. Bei belegtem Update vorher/nachher `npm audit --omit=dev`, Lockfile-Diff, sauberes `npm ci`, `npm run plugins:setup`, Vollsuite und `npm run build`. Offene bestätigte schwere Befunde blockieren die Freigabe.
- **Solo-Stopp / Review.** Erlaubt sind Teststabilisierung und eindeutig erforderliche kompatible Lockfile-Einzelfixes. Bei echtem Importfehler, unklarer Betroffenheit, breiter Neuauflösung oder vertraulichem Fix stoppen und privat melden. Keine Alert-Details ins Repo. **Frontier 1-Shot empfohlen**, besonders für Lockfile-Diff und verbleibende Risiken.

### 02 · P0 – FSRS und freiwillige Selbsteinschätzung

- **Ziel / Grenze.** Korrekte Lernschritte und ehrliche Quiznachweise. Keine Neuberechnung historischer Karten, Migration, Änderung der Kompetenzgutschrift, neue Aufgabenarten oder Reglergestaltung.
- **Einstieg.** [Upstream #1464][u1464] (`7ce1864d`) gegen `plugins/flashcards/src/scheduler.cjs:120–131,150,193` (`learningInfo`, `rate`, `preview`). [#26][i26] auf Überschneidung prüfen, [#18][i18] als A09-Referenz. Quizpfad ab `components/question-dock.tsx:588–616` über `components/chat.tsx:872–894` (`prepareBuiltin`) und `src/core/plugin-submissions.ts:37,140–146,171–196` bis `src/core/question-core.ts:755–795,831–849` (`buildAnswer`, `compactAnswerForModel`). Verbraucher prüfen in `src/server/learner-memory.ts:751–752`, `src/core/side-chat.ts:393`, `components/answered-card.tsx:276–281`.
- **Abhängigkeit.** Unabhängig von 01. Beide Fehler getrennt rot/grün prüfen. 05 übernimmt die geprüfte Quizsemantik.
- **Abnahme / Tests.** `plugins/flashcards/tests/scheduler.test.cjs:15–68,87–124` schreibt den Fehler teils fest. Zuerst über `createSchedule` zeigen, dass Again → nach 1 min Good weitere **10 min** in Learning schuldet, erst danach Good → Review. Bei [2,20,60] muss Good → Good den 60-Minuten-Schritt erreichen. Vorschau = Bewertung. Easy, Relearning und gespeicherter Stand nach Neustart gegenprüfen. `npm --prefix plugins/flashcards test` und `tests/a09-flashcards.test.ts`.
- **Quizabnahme.** Direkt und über Plugin-Vorbereitung unangetastete 50 % (`confidenceTouched=false`) von gewählten 50 % (`true`) bis Verlauf, Tutor, Nebenfrage und Lernspeicher unterscheiden. Rohwert erhalten, unangetastet keine Selbstaussage zuschreiben. Altantwort ohne Flag kompatibel, „weiß nicht“ ohne Wert, ungültige Typen ablehnen. `tests/plugin-submission-components.test.tsx`, `tests/plugin-submission-contracts.test.ts`, `tests/wave0-contracts-and-pdf.test.ts`, `tests/answered-card-layout.test.tsx`, `tests/side-chat.test.ts`, `tests/a03-evidence.test.ts`. Ein isolierter `buildAnswer`-Test reicht nicht.
- **Solo-Stopp / Review.** Nur Schrittfortschaltung und verlustfreie Weitergabe/Auswertung der vorhandenen Angabe korrigieren. Bei nötigem SDK-Bruch, Schemawechsel oder Eingriff in Altbestände stoppen. **Frontier 1-Shot empfohlen** über beide Datenflüsse. Dauerhafter Kartenstatus ist Hochrisiko, vollständige Tests und unabhängige explizite Abnahme vor Integration.

### 03 · P1 – Lange Sitzungen fortsetzen

- **Ziel / Grenze.** Nach Komprimierung genau die noch geschuldete Reaktion auslösen. Keine neue Sitzungsarchitektur, Providerwechsel, Promptänderungen oder erneute Übernahme des Bildblock-Fixes #1004.
- **Einstieg.** [#26][i26] / [Upstream #1188][u1188] (`bcc01b08`) → `src/core/native-messages.ts:148,1032–1046,1107–1154` (`endsInDismissal`, `endsInQuestionRecovery`, `needsContinuation`). Aufrufer `components/session-core.ts:1333`, `src/server/jobs.ts:590`. [Upstream #1234][u1234] (`5c61c749`) → `src/core/compaction.ts:223–282,340` (`compactionCutIndex`, `keptIndexFor`), `src/server/compaction.ts:210–262`, `src/server/chat-handler.ts:432,518,618`, `src/core/native-messages.ts:720–733` (`toLlmMessages`).
- **Abhängigkeit.** Keine. [#11][i11] und [#13][i13] nur bei reproduzierbarer gleicher Ursache zuordnen.
- **Abnahme / Tests.** Je Fehler zuerst Rot. Marker `compaction`, `plan-block` und geschlossene Nebenfrage zwischen bzw. nach Tool-Ergebnissen testen. Echte Antwort → genau eine Fortsetzung nach Reload. Übersprungen, Recovery, offene Frage oder frisch gestellte Practice-Aufgabe → keine automatische Antwort. Großes Tool-Ergebnis + `error`/`aborted` → Retry. Fehlversuch weder als Schnittpunkt noch fürs Restbudget zählen. `firstKeptMessageId` bleibt auflösbar, Zusammenfassung einmal, aktives Problem und Nebenfrage erhalten. Normalen Verlauf gegenprüfen. `tests/compaction.test.ts`, `tests/compaction-service.test.ts`, `tests/side-chat-delivery.test.ts`, `tests/session-core.test.ts`, `tests/malformed-question-recovery.test.ts`.
- **Solo-Stopp / Review.** Nur nachgewiesene Lücken der Marker- und Schnittlogik an den Fork anpassen. Bei Änderungen an Persistenz, Jobsteuerung oder Provider-Replay stoppen. **Frontier 1-Shot empfohlen** für Fortsetzung, Abbruch und Retry über die Aufrufer hinweg.

### 04 · P1 – Nur reproduzierte PDF-Fehler

- **Ziel / Grenze.** Ausschließlich belegte Fehler mit realen PDFs beheben. Kein vorsorglicher Decoder-Einbau, kein allgemeines PDF-Tuning, OCR, Vision-Versand oder Ändern von Limits.
- **Einstieg.** [#26][i26] / [Upstream #1124][u1124] (`bc24ff5f`) als Hypothese für leere Scanseiten. Bibliothek über `src/server/pdf-page-inspector.ts:124,322` und `src/agent/subagents/pdf-ops.ts:54–78` (`loadBytes`, `openPdfBytes`), Tutor über `src/agent/subagents/pdf-reader.ts:302` und `src/agent/subagents/headless.ts:643–661` (`renderPdfPages`). Bei abweichendem Verhalten im Paket [#27][i27], `next.config.ts:67–79` und die Asset-Prüfung in `scripts/build-server.mjs:158–172` abgleichen.
- **Abhängigkeit.** Keine. Erforderlich ist ein freigegebenes reales Dokument mit unabhängig überprüfbarer Referenzseite. Ohne Dokument **UNVERIFIED**, ohne reproduzierten Fehler **kein Fix**. In beiden Fällen ohne Code- oder Teständerung beenden.
- **Abnahme / Tests.** Vor jeder Änderung lokal Hash, Seite, Build, Einstieg, Soll/Ist und reproduzierbare Schritte festhalten. Erst danach roten Regressionstest mit unbedenklichem Beispiel derselben Ursache schreiben. Synthetische Fixtures allein qualifizieren keinen Fix. Dasselbe reale PDF nachprüfen, lesbaren Inhalt mit Referenz vergleichen, Text-PDF als Gegenfall. `tests/pdf-native-render.test.ts`, `tests/pdf-ops.test.ts`, `tests/m2-a05-materials-and-retrieval.test.ts`. Bei Packaging zusätzlich [Electron-Prüfung](../../.github/workflows/ci.yml#L62), `tests/desktop-payload.test.ts`, `tests/provider-tracing.test.ts` und dieselbe Seite im betroffenen gepackten Build prüfen.
- **Solo-Stopp / Review.** Nur kleinste belegte Korrektur im betroffenen Pfad. Keine privaten PDFs oder Auszüge einchecken. Bei unklarer Ursache, neuen Abhängigkeiten oder weiterem Umbau stoppen. **Frontier 1-Shot bei Diff empfohlen**, ohne Diff entfällt er.

## 3 · Abschnitte B und C – Zielrahmen

Komponentenbezogene Planung erst nach Abschluss von A. Grundlage sind bestehender Produktcode und `../ui-inventory/DESIGNVERSTAENDNIS.md` (ab Repo-Wurzel, außerhalb des Git-Repos). Visuelle Modernisierung, gezielte UX-Verbesserung und funktionale Erweiterung getrennt entscheiden.

| Paket | Verbindliches Ziel |
|---|---|
| B · 05 Teaching und Practice | Wiederholungen reduzieren. Composer, Dock, prominentes Diktat, großzügigen Confidence-Regler, anheftbare Nebenfragen, Verlauf, Modell- und Reasoning-Auswahl bewahren. |
| B · 06 Drawing Pad | Optionales Blatt neben der Sitzung, gleichzeitig diktieren, Papier unabhängig einstellen, Übermittlung bewusst wählen. Entwurf nach Abwählen, Textabgabe und Wiederöffnen prüfen. Undo, Gesten und Apple Pencil am echten iPad abnehmen. |
| C · **07 Visuelle Konsolidierung und Today – Pflicht** | Today und Sidebar mit klarer Hauptaktion, Fortsetzen und Neustart. Konsistente Typografie, Abstände, Kontrast, Fokus und Touch-Ziele auf Desktop und Tablet. Empfehlungslogik und Navigation erhalten. Umfang schlank halten, Paket nicht streichen. |

## 4 · GitHub-Abgleich – jetzt nur lesen

Bei Start und Checkpoint [Project 1][board] gemäß Workflow prüfen. Später nur mit Freigabe aktualisieren. Vorhandene Einträge nutzen, keine Doppeltickets. Fehlt für eigenständige Arbeit ein Pflicht-Ticket, vor Umsetzung melden. Nr. ohne „Upstream“ beziehen sich auf `lukemxlr/learnharness`.

- **01** · [#37][i37] nur bereinigter Stand, [#27][i27] Lockfile-Entscheidung. Dependabot-PRs #38, #39, #41 sowie Gruppen #31/#42 auf Überschneidung prüfen.
- **02–04** · [#26][i26] einzelne Übernahmen mit Quell-SHA und Entscheidung nachführen, [#27][i27] bei Packaging. [#11][i11]/[#13][i13] nur bei belegtem Bezug. Abgeschlossene M1–M4 bleiben geschlossen.
- **05–07** · [PR #3][p3] und [#22][i22] mit PRs #5/#6 und [Upstream #1189][u1189] abgleichen. [#26][i26] für [#1115][u1115]/[#1030][u1030]. [#20][i20] bleibt bis zur Gesamtabnahme `In Progress`, [PR #44][p44] in `Inbox`.
- **Board** · Nur tatsächlichen Teilumfang, Branch, Prüf-SHA, CI, unabhängiges Urteil und Integration nachführen. Sammelissues nicht pauschal erledigen. `Released` erst nach bestätigter Veröffentlichung.

[board]: https://github.com/users/lukemxlr/projects/1
[ci]: https://github.com/lukemxlr/learnharness/actions/runs/49385103732
[i11]: https://github.com/lukemxlr/learnharness/issues/11
[i13]: https://github.com/lukemxlr/learnharness/issues/13
[i18]: https://github.com/lukemxlr/learnharness/issues/18
[i20]: https://github.com/lukemxlr/learnharness/issues/20
[i22]: https://github.com/lukemxlr/learnharness/issues/22
[i26]: https://github.com/lukemxlr/learnharness/issues/26
[i27]: https://github.com/lukemxlr/learnharness/issues/27
[i37]: https://github.com/lukemxlr/learnharness/issues/37
[p3]: https://github.com/lukemxlr/learnharness/pull/3
[p44]: https://github.com/lukemxlr/learnharness/pull/44
[u1111]: https://github.com/amosblomqvist/learnharness/pull/1111
[u1464]: https://github.com/amosblomqvist/learnharness/pull/1464
[u1188]: https://github.com/amosblomqvist/learnharness/pull/1188
[u1234]: https://github.com/amosblomqvist/learnharness/pull/1234
[u1124]: https://github.com/amosblomqvist/learnharness/pull/1124
[u1189]: https://github.com/amosblomqvist/learnharness/pull/1189
[u1115]: https://github.com/amosblomqvist/learnharness/pull/1115
[u1030]: https://github.com/amosblomqvist/learnharness/pull/1030
