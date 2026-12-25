# Phase A3 · Wechsel zwischen den Anwendungen und Plugin-Kompatibilität

**22.12.2026 · Technische Abnahme einzelner Fälle**
[Produktvision](../PRODUKTVISION.md) · [Funktionslandkarte](A2-FUNKTIONSLANDKARTE.md) · [Fork 0e0a124e](https://github.com/lukemxlr/learnharness/tree/0e0a124e337dfbd5b22ac59798e69d9a29653862) · [Original v0.9.3 · 0f4252e2](https://github.com/amosblomqvist/learnharness/tree/0f4252e283bce5b37b1f91fe8e6f505287e307d5)

## Entscheidung für den Maintainer

**Nachtrag vom 23.12.2026.** [W1](W1-PROFILWECHSEL.md) macht die Wechselversuche für v0.9.3 wiederholbar und prüft zusätzlich die Änderung einer bestehenden Karte über die Plugin-API.

**Einen Wechsel in beide Richtungen können wir noch nicht zusagen.** In einer Kopie eines Originalprofils konnte der Fork die getesteten Sitzungen übernehmen. Beim Rückweg öffnete das Original den alten Chatstand und gleichzeitig neuere Plugin-Daten. Beide Anwendungen zeigten plausible, aber unterschiedliche Verläufe. Das ist das wichtigste Hindernis für die [Produktvision](../PRODUKTVISION.md).

**Vier gemeinsame Kernplugins starten als gebaute Originalpakete im Testaufbau.** Die öffentlichen Typen weichen bereits ab. Session Notes benötigt weitere Funktionen des Hosts. Für beliebige Community-Plugins gibt es keine pauschale Freigabe.

| Frage | Befund | Was wir daraus ableiten können |
|---|---|---|
| Kann ich vom Original zum Fork wechseln? | **Teilweise nachgewiesen** | Der Profilstart konnte die untersuchten JSON-Sitzungen in SQLite übernehmen. Eine vollständige Übernahme aller Einstellungen und Provider-Zustände ist nicht belegt. |
| Kann ich mit meiner aktuellen Arbeit zurück? | **Nein, kein geprüfter vollständiger Weg** | Das Original sieht in Profilkopien alte JSON-Sitzungen oder eine leere Liste. Einen Export des aktuellen SQLite-Stands in das Originalformat haben wir im geprüften Stand nicht gefunden. |
| Schützt ein Fork-Backup meine Arbeit? | **Ja, in den geprüften Fork-Fällen** | V2-Backup und Wiederherstellung erhielten die geprüften Daten. Das Archiv ist kein bestätigtes Importformat des Originals. |
| Funktionieren bestehende Plugins? | **Je nach Paket und Funktion** | Vier gemeinsame Pakete starteten. Für zwei davon scheitert die Übersetzung der Originalquellen gegen die Typen des Forks. Session Notes lässt sich regulär nicht starten. |

Bis es einen geprüften Rückweg gibt, das unveränderte Quellprofil sichern und ausschließlich getrennte Profile verwenden. Eine Rückkehr zur Sicherung stellt den damaligen Stand wieder her. Spätere Änderungen müssen gesondert erhalten bleiben.

## 1 · Profilwechsel im Versuch

Getrennte Prozesse, je Schritt eine eigene Profilkopie oder ein kontrollierter Neustart desselben Testprofils. Alle Daten waren synthetisch. Die Proben nutzten die Speicheradapter und den tatsächlichen Profilstart. Sie simulieren keinen fertigen Wechselassistenten.

| Schritt | Beobachtung |
|---|---|
| Originalprofil anlegen | Über den [Original-ChatStore](https://github.com/amosblomqvist/learnharness/blob/0f4252e2/src/store/chats.ts) eine Unterrichts- und eine Übungssitzung erstellen. Eine Lernereingabe mit PNG und einen Bild-Snapshot speichern. Ein Graphknoten verweist auf Sitzung und Nachricht. Über den Original-Plugin-Host Karte, Notiz und Zeicheneinstellung speichern. |
| Kopie im Fork öffnen | [Profilstart](../../src/server/profile-bootstrap.ts) meldete `migrated`. Beide Chat-IDs, Nachrichten, Bildinhalt, Snapshot und Graphverweis ließen sich wieder lesen. Vergleich der ersten Nachricht, der Übungsnachrichten und des Graphen mit der Quelle erfolgreich. |
| Im Fork weiterarbeiten | Chat von „Triangle A3“ in „Fork A3“ umbenannt, zweite Nachricht gespeichert. Weitere Probe mit neuer SQLite-Sitzung. Nach Neustart blieben Änderungen und Bild erhalten. SQLite-Integritätsprüfung erfolgreich. |
| Kopie im Original öffnen | „Triangle A3“ mit einer Nachricht statt „Fork A3“ mit zwei. Die nur im Fork erzeugte Sitzung fehlte. Das Original las gleichzeitig den neuen Kartenstapel und geänderte Plugin-Einstellungen aus den Dateien. |
| Im Original weiterarbeiten und wieder wechseln | Dort den Chat erneut umbenannt und eine zusätzliche Sitzung erstellt. Beim erneuten Start der Kopie im Fork meldete die Migration `skipped_target_exists`. Der Fork zeigte „Fork A3“ mit zwei Nachrichten. Die neue Original-Sitzung war nur in den JSON-Dateien vorhanden. |

**Ursache.** Der [Importer](../../src/store/sqlite/migrate-legacy.ts) erhält die alten Dateien und überspringt eine bereits vorhandene Zieldatenbank. Der [Fork](../../src/server/stores.ts) schreibt danach Chats in SQLite. Das Original liest seine Chatdateien. Ein Rückwechsel per Kopie verbindet damit zwei unabhängige Stände. Das ist reproduzierbar, auch wenn beide Programme einzeln fehlerfrei starten.

### Was mit einzelnen Daten geschah

| Inhalt | Ergebnis |
|---|---|
| Bild im Chat | PNG in der Nachricht und Snapshot mit identischem Inhalt nach Übernahme, Bearbeitung und Fork-Restore. Kein allgemeiner PDF- oder Anhangsnachweis. |
| Eigenständiger Dateianhang | Zweites Fork-Profil mit einer Sitzung und einer referenzierten Textdatei über [storeAttachment](../../src/server/attachments.ts). Backup zählte einen Anhang. Nach Restore stimmten Inhalt und Referenz. Das Original listete in einer Kopie keine Sitzung. Eine Datei auf der Festplatte allein stellt den Zusammenhang nicht her. |
| Wissensgraph | Ein Knoten mit Verweis auf die Originalnachricht blieb erhalten. Änderungen an komplexen Ketten, gelöschten Knoten oder Konflikten wurden nicht im Produktwechsel geprüft. |
| Flashcards | Originalstapel „Geometry A3“ mit einer manuellen Karte im Fork lesbar. Ein im Fork mit dem Originalpaket angelegter zweiter Stapel war auch im Original sichtbar. Die eigene Fork-Version las im Kontrolllauf ebenfalls die ursprüngliche Karte. Bewertungsverlauf und abweichende Lernregeln sind separat zu prüfen. |
| Session Notes | Eine mit dem Originalplugin geschriebene Markdown-Notiz blieb nach Übernahme und V2-Restore bytegleich. Das Original las sie unter derselben Sitzungs-ID. Im Fork fehlte die zugehörige Bedienoberfläche. |
| Ziel, Kompetenzbeleg und Klausur | Ein weiteres Profil aus der [M0-Testvorlage](../../tests/m0-05-sqlite-migrate-legacy.test.ts) enthielt drei Ziele, zwei Simulationen und einen verknüpften Lernbeleg. Im Fork blieben Anzahl, geprüfter Beleg und geänderter Sitzungstitel nach Restore erhalten. Der Probelauf veränderte den Titel nicht. Das Original fand nach dem Restore keine Chatdateien. Eine Auswertung der Fork-spezifischen Daten im Original ist nicht belegt. |
| Einstellungen | Original mit deutscher Diktatsprache, Groq als Diktatdienst, deaktivierter automatischer Aktualisierung und ausgeblendeter Graphdarstellung. Beim ersten [Lesen im Fork](../../src/store/settings.ts) wurde Version 1 auf 2 umgeschrieben. Sprache, Updatewahl und Darstellung blieben erhalten. Die Wahl des Diktatdienstes entfiel auch in der Datei. Das Original konnte sie beim Rückweg nicht wiederherstellen. Keine Audioübertragung getestet. |
| Provider-Fortsetzung | Eine synthetische, vom Originaladapter akzeptierte Antigravity-Referenz war nach Übernahme in den geprüften SQLite-Chatzeilen nicht enthalten. Die Original-JSON blieb separat bestehen. Sichtbarer Verlauf und Fortsetzung einer nativen Providersitzung sind unterschiedliche Fähigkeiten. |
| Plugin-Zustand | Nach Aus- und Einschalten im Fork enthielt `plugins-state.json` weiterhin die Aktivierungswerte. Die Originalfelder `communityEnabled: false` und `catalog: {}` fehlten. [Der Fork schreibt nur Version und Aktivierungen](../../src/server/plugin-host.ts#L137). Der Test belegt den Feldverlust bei leerem Katalog. Ein befüllter Katalog wurde nicht übertragen. |

### Backup und Wiederherstellung

Das [V2-Archiv](../../src/server/backups-v2.ts) des gemischten Profils enthielt unter anderem SQLite-Datenbank, Graphdateien, Karten, Zeicheneinstellungen, Notiz, Plugin-Zustand und Einstellungen. Alte Chat-JSON-Dateien gehörten nicht zum Archiv. Nach dem Backup wurde eine weitere Sitzung hinzugefügt. Vorschau und anschließendes Ersetzen liefen erfolgreich. Nach Neustart waren die beiden gesicherten Sitzungen vorhanden, die spätere Sitzung erwartungsgemäß entfernt. Die Datenbank bestand die Integritätsprüfung.

Die vorhandenen Tests ergänzen diese Proben um abgebrochene Migration, fehlerhafte Altdaten, konkurrierende Schreibvorgänge, Absturz zwischen Datenbank- und Dateitausch und abgebrochene Archivübertragung. Das belegt keine Konfliktbehandlung für einen künftigen Wechselassistenten.

## 2 · Originalplugins im Fork

Die fünf Pakete wurden aus den unveränderten Quellen von Upstream v0.9.3 gebaut. Das Original konnte alle fünf aktivieren. Für den Vergleich wurden die vier gleichnamigen Pakete in einer isolierten Fork-Kopie in die Kernplugin-Verzeichnisse gelegt. Der [Fork-Katalog](../../core-plugins.json) blieb unverändert. Dieses Verfahren prüft den Host und ist keine Installationsanleitung. Der Host reserviert die IDs seiner Kernplugins.

| Originalpaket | Manifest im Fork | Aktivierung und Anzeige | Speichern und Neustart | Originalquelle gegen Fork-SDK |
|---|---|---|---|---|
| Flashcards | Akzeptiert | Bibliothek im Test-DOM geöffnet. Eine aktive Karte sichtbar. | Karte gelesen, Stapel angelegt, nach Neustart und Restore wieder gelesen. | JavaScript, kein vergleichbarer TypeScript-Lauf |
| Coding Questions | Akzeptiert | Frage- und Aufgabenrenderer registriert. Chrome zeigte im Editor `1+2` und meldete eine abgabebereite Antwort. | Erneute Registrierung erfolgreich. Keine Ausführung oder Bewertung von Lernendencode und keine vollständige Abgabe getestet. | 5 Diagnosen, unter anderem bevorzugte Breite und Bewertungsanzeigen |
| Drawing Pad | Akzeptiert | Zeichenaktion und Werkzeugaktionen registriert. Chrome erzeugte ein Canvas über den alternativen Öffnungsweg. | Bildskalierung von 71 auf 68 geändert. Nach Neustart, Restore und im Original wieder gelesen. Kein Nachweis für gespeicherte Stifteingaben. | 5 Diagnosen, unter anderem Fensterregistrierung, Panelkontext und `iconOnly` |
| Rich Code Blocks | Akzeptiert | TikZ-Renderer registriert und unvollständiges Fragment als Quelltext angezeigt. Keine fertige Grafik geprüft. | Diagrammoption aktiviert, nach Neustart, Restore und im Original wieder gelesen. | 0 Diagnosen |
| Session Notes | Abgelehnt | Kein Eintrag im Kernkatalog. Mindestversion 0.9.0. Bei gesonderter direkter Frontend-Probe fehlte `registerSidePanel`. | Original konnte schreiben und nach dem Rückweg lesen. Im Fork nur Dateierhalt nachgewiesen. | 11 Diagnosen einschließlich Folgefehlern |

**Lebenszyklus.** Alle vier gemeinsamen Pakete waren nach Neustart aktiv. Die Deaktivierung entfernte ihre aktiven Registrierungen. Nach erneutem Prozessstart blieben sie aus, die getesteten Backend-Aufrufe wurden abgewiesen. Nach Reaktivierung erschienen die Registrierungen und die zuvor gespeicherten Werte erneut.

**Versionsgrenze.** Die [Manifestprüfung](../../src/core/plugins.ts#L409) akzeptierte die vier gemeinsamen Manifeste für die echte Paketversion 0.9.0-beta.1 sowie die simulierten Versionswerte 0.9.0-beta.2 und 0.9.0. Session Notes scheiterte bei beiden Betawerten. Beim simulierten finalen Wert bestand nur das Manifest. Die separate Registrierungsprobe zeigt, weshalb eine Versionsänderung allein nicht genügt.

## 3 · Welche Schnittstellen fehlen?

Beide Anwendungen melden Plugin-API 1 und Chatversion 2. Der Vergleich der generierten Deklarationen zeigt folgende Unterschiede bei den öffentlichen Methoden. Namensgleichheit allein belegt keine gleichen Signaturen oder Lebenszyklen.

| Bereich | Im Original vorhanden, im Fork fehlend |
|---|---|
| [Frontend-Kontext](https://github.com/amosblomqvist/learnharness/blob/0f4252e2/src/core/plugins.ts) | `registerSidePanel`, `registerPageWindow`, `registerTopBarItem`, `registerSelectionAction`, `registerTranscriptEntryAction` |
| [Fenster und Editor](https://github.com/amosblomqvist/learnharness/blob/0f4252e2/src/core/plugin-ui.ts) | `openSidePanel`, `openFloatingWindow`, `openPopover`, `registerEditorTabHandler`, `highlightCode` |
| Eingabefelder und Auswahl | `mountCheckbox`, `mountInput`, `mountTextarea`, `mountSelect`, `mountSlider`, `mountToggle`, `mountSegmentedControl`, `mountDisclosure` |
| Antwort und Selbsteinschätzung | `mountOptionList`, `mountAnsweredOptions`, `mountConfidencePicker`, `mountConfidenceReadout` |
| Fragen und Aufgaben | `getPreferredContentWidth` an beiden Editor-Handles, `formatGradingBadge` und `formatProcessingBadge` an den Renderern. Die [Fork-Registrierung](../../components/plugin-manager.ts#L424) übernimmt nur die ihr bekannten Renderer-Funktionen. |
| Metadaten | Manifestfeld `icon`, Plugin-Informationen `repository` und `restartRequired`. |

Auch die Gegenrichtung zählt. Die Fork-Deklarationen enthalten `stageSubmissionImage`, `PluginStagedImageInput`, `learnerMemory`, `sessions` und `confidenceTouched` an Stellen, an denen das Original sie nicht anbietet. Ein Plugin, das darauf angewiesen ist, braucht dort einen Ausweichweg oder eine klare Meldung.

Die vier TypeScript-Projekte wurden jeweils mit demselben Upstream-Compiler und ihrer Projektkonfiguration für `src/**/*.ts` mit `noEmit` und `skipLibCheck` geprüft. Nur die Zuordnung von `learnharness-plugin-api` wechselte. Mit dem Original-SDK hatten alle vier null Diagnosen. Diagnosezahlen zählen Meldungen, keine unabhängigen Fehler. Die erfolgreiche Laufzeitprobe eines gebauten Pakets ersetzt diesen Quellcodevergleich nicht.

## 4 · Empfohlene technische Entscheidungen

1. **Zuerst den Rückweg absichern.** Ein Zielprofil aus dem aktuellen Speicherstand neu erzeugen. Vorhandene alte JSON-Dateien dürfen nicht als aktueller Export gelten. Vor dem Wechsel Unterschiede und fehlende Inhalte anzeigen. Bei getrennt weiterbearbeiteten Profilen nie stillschweigend einen Stand wählen.
2. **Nicht darstellbare Informationen erhalten.** Lernbelege, Ziele, Klausuren und nicht unterstützte Plugin-Daten mit stabilen Referenzen separat sichern. Beim Rückimport die Zuordnung nachweisen. Nur Inhalte als „übernommen“ ausweisen, die sich im Ziel tatsächlich öffnen lassen. Diktatdienst und native Providersitzungen vor weiterer Nutzung ausdrücklich prüfen.
3. **Plugin-Verträge vor neuen Oberflächen priorisieren.** Als erste Referenzfälle den Code-Editor und das Drawing Pad gegen beide SDKs prüfen. Session Notes anschließend als vollständigen Test für Auswahl, Panel, Editor und Speichern verwenden. Desktop und iPad dürfen die Oberfläche unterschiedlich anordnen.
4. **Kompatibilität dauerhaft messen.** Für jede künftig unterstützte Originalversion den Wechsel mit Änderungen in beiden Anwendungen, unbekannte Einstellungen, Plugin-Daten, Abbruch, Neuimport und Wiederherstellung testen. Erst danach konkrete Versionen als kompatibel ausweisen.

## Prüfprotokoll und Grenzen

- Windows, Node 24.22.1. Getrennte Quellkopien beider Git-Stände, temporäre Daten- und Auth-Pfade vor den Anwendungsimporten. Keine echten Lerndaten, Schlüssel, Modellaufrufe oder installierten Nutzerprofile. Der Fork verwendete die lokal installierten Abhängigkeiten. Die Referenzpakete wurden im Original mit dessen Plugin-Setup und Build erzeugt.
- **143 von 143 Tests bestanden** in den Fork-Suiten `m0-03-sqlite-learner-activity`, `m0-04-sqlite-goals-exam-sim`, `m0-05-sqlite-migrate-legacy`, `m0-06a-sqlite-backup-replace`, `m0-06b-sqlite-merge-and-local-migrate`, `m0-07-legacy-cli-guards`, `core-plugins`, `plugin-host`, `plugin-frontend` und `plugin-types`.
- **216 bestanden, einer übersprungen** in `claude-code-transcript`, `claude-code-stream`, `chatgpt-stream`, `compaction`, `plugin-question-frontend`, `plugin-problem-frontend`, `plugin-submission-contracts` und `migration`. Windows beendet den Testprozess vor dem simulierten verspäteten IPC-Rückruf. Beide Gruppen liefen mit `node --import tsx --test --test-concurrency=2` und expliziten Testpfaden. Die separaten Wechsel- und Plugin-Proben zählen nicht zu diesen 360 Tests.
- Im ersten DOM-Lauf fehlte dem Testaufbau die Browserfunktion zur Farbabfrage. Nach Ergänzung im Test und im separaten Chrome-Lauf startete das Drawing Pad. Die Frontend-Proben verwendeten den Fork-Manager, den Backend-Host und einen isolierten DOM-Aufbau. Im zusätzlichen Chrome-Test wurden Moduldateien lokal bereitgestellt, Plugin-Aufrufe direkt an den Host geleitet und die Zeichenfläche in einen Testcontainer eingehängt. Ein ungenutzter serverseitiger Hash-Import war durch eine bei Aufruf abbrechende Testfunktion ersetzt. Session Notes wurde separat ohne die vorgelagerte Versionsprüfung aufgerufen, ausschließlich zur Diagnose.
- Keine vollständige Electron-, Safari-, Pencil-, Cloud- oder Live-Tutor-Abnahme. Keine vollständige Prüfung fremder Community-Plugins, Modellkataloge, komplexer Providerverläufe oder aller Nutzerdaten. Diese Bestandsaufnahme verändert weder die App noch den [Beta-2-Umfang](BETA-2-PLAN.md).
