# Beta 2 · Lernarbeit und Einstieg

Basis `develop/v0.9.0@7e46c24c`. [Release-Grenzen](BETA-2-PLAN.md) §§1, 3 und externes `../ui-inventory/DESIGNVERSTAENDNIS.md`. Kolleg, Unterricht, Practice und die Aufnahmen 01–04 dienen dem Vergleich. Maßgeblich sind die vorhandenen Produktabläufe.

## Was bleibt

- Teaching und Practice behalten Verlauf, Aufgabenkarte, Composer, Dock, Anhänge, Diktat, Modell und Reasoning. Nebenfragen bleiben am Text verankert und anheftbar. Keine automatische Fokussierung, keine Änderung von Selbstkorrektur, Bewertung oder eingeklappter Lösung.
- Today behält Auswahl, Reihenfolge, Dauer, Alternativen, Zeitbudget, Einrichtung und Kaltstart. Alle Ziele, Suche, Ordner und Filter der Sidebar bleiben erreichbar.
- Ein optionales Blatt pro Aufgabe, ein Antwortentwurf. Plugin-Verträge, akzeptierte Abgaben und bestehende Snapshots bleiben verbindlich. Keine neuen Übermittlungswege.
- Ausschlüsse gemäß §1, insbesondere kein PR #44, keine Unterrichtssteuerung, generative UI, neue Engine, Papierart, Maximierung oder neue Demo.

## Reihenfolge und Abnahme

Jede Zeile ist ein eigener lokaler Commit. **Visuell** ändert ausschließlich Darstellung. **UX** beseitigt das genannte Bedienproblem.

| Slice | Art | Änderung und beobachtbarer Nachweis |
|---|---|---|
| 05a · Aufgabe einmal formulieren | UX | Wie [PR #3](https://github.com/lukemxlr/learnharness/pull/3) im Practice-Basisprompt für jede Aufgabe höchstens eine kurze Hinführung erlauben. Text, Code, Tabellen und Daten gehören allein in das Statement. Zusammengesetzten Prompt in `practice-agents` prüfen. Kein Filtern des Verlaufs. |
| 05b · Diktat fortsetzen | UX | [#22](https://github.com/lukemxlr/learnharness/issues/22) auf [Upstream #1189](https://github.com/amosblomqvist/learnharness/pull/1189) begrenzen. In `PathInput` nach inaktivem Anhängen beim nächsten Tastaturfokus einmal ans Ende. Klickposition, Undo, gewöhnliche Updates und Fokus anderer Felder in `path-input` prüfen. #5 (Server) und darauf aufbauend #6 (Live-Einfügen) bleiben außen vor. Der Hauptcomposer liest bereits den aktuellen Text über textRef. |
| 05c · Eigenarbeit | UX | In `question-dock` freiwillige Angabe kenntlich machen und auf schmaler Fläche die volle Zeile für den Regler nutzen. Messlayout mitführen. Unberührte und bewusst gewählte 50 % sowie „weiß nicht“ über `plugin-submission-components` und `answered-card-layout` prüfen. Freitext und Diktat vor und nach Auswahl erhalten. |
| 07a · Today (Pflicht) | Visuell | In `dashboard/dashboard-page` den ersten Vorschlag mit Begründung und Dauer führen, Fortsetzen und freien Start gut erkennbar halten. Vorhandene Titel-, Text- und Mono-Schriften sowie Theme-Tokens nutzen, Gold im dunklen Theme für die Hauptaktion erhalten. Die Tablet-Aufnahme zeigt diese Gewichtung bereits, die schmale Fortsetzen-Zeile braucht mehr Raum. Leere Liste, Kaltstart und Budgetgrenze mit Dashboard- und A08-Tests absichern. |
| 07b · Sidebar (Pflicht) | Visuell | In `sidebar` aktive Seite, Neustart und Verlauf durch Abstände, Kontrast, sichtbaren Tastaturfokus und ausreichend große Touch-Ziele trennen. `render-sidebar` und Ordner-Tests, langer Verlauf und eingeklappte Ansicht. |
| 06a · Tastatur am Blatt | UX | [Upstream #1030](https://github.com/amosblomqvist/learnharness/pull/1030) in `sheet.ts` prüfen. Wird die betätigte Schaltfläche deaktiviert, Fokus ans Blatt zurückgeben. Bei weiterer Tinte bleibt Undo fokussiert. Kurzbefehle im Browser prüfen. |
| 06b · Leeren widerrufen | UX | [Upstream #1115](https://github.com/amosblomqvist/learnharness/pull/1115) gegen lokale Historie und Export prüfen. Clear nur einmal, Undo stellt im offenen Blatt Tinte wieder her. Leeres Blatt darf keine alte Tinte senden oder nach Schließen wiederherstellen. Zustands-, Strich- und Browser-Tests. |
| 06c · Bewusste Abgabe | UX | In `state.ts`, `main.ts` und `submission.ts` Abwahl → Textabgabe → Wiederöffnen derselben Aufgabe prüfen. „Add to answer“ exportiert ein PNG, ruft stageSubmissionImage auf und schließt das Blatt. stagedKeys merkt das Hinzufügen, aber kein späteres Entfernen im Host. Der Interceptor ignoriert bisher den Abgabeinhalt. Vor dem Löschen die tatsächlich akzeptierten Bilder prüfen, auch bei fremden Anhängen und späteren Strichen. Auswahl, Entwurf und fehlgeschlagene Abgabe erhalten, bewusst mitgesendete Inhalte genau einmal übernehmen. |
| 06d · Blatt neben der Sitzung | UX | openSurface und die vorhandenen Einstellungen Light, Dark, App und Raster prüfen. Breite und schmale Ansicht mit kompakter Frage, parallelem Diktat und angehefteter Nebenfrage testen. Papierfarbe und Muster unabhängig vom App-Theme prüfen. Nur bestehende Host-Fähigkeiten nutzen. Bei fehlendem Vertrag vor Änderung stoppen und Optionen benennen. |

## Prüfroutine

Pro Slice frische temporäre LH_DATA_DIR und LH_AUTH_FILE vor Importen. Bei Verhalten zuerst rot am öffentlichen Einstieg, dann grün mit Gegenfall. Relevante Tests, `npm run typecheck`, `npm run lint` und Diff prüfen. Übernommene Upstream-SHA im Commit nennen. Unabhängige Prüfung vor Integration.

Desktop und Tablet in Default und Ivory, hell und dunkel, breit und Split View vergleichen. Fokusreihenfolge, Zeilenumbrüche, Leseposition, Touch und Entwurf mit Nebenfrage prüfen. Live-Diktat und tatsächliche Tutorantworten separat erproben. Auf echtem iPad Safari zusätzlich Pencil, Handballen, Fingerzoom, Verschieben, Undo und Abwahl bis zum erneuten Öffnen prüfen.
