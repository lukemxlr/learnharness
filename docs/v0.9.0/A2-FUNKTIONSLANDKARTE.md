# Phase A2 · Wie die beiden LearnHarness-Versionen zusammenpassen

**22.12.2026 · Bestandsaufnahme** — [Produktvision](../PRODUKTVISION.md) · [Technisches Inventar](A2-INVENTAR.md) · [Lernregeln](v0.9.0-conceptual-spec.md) · [Beta-2-Umfang](BETA-2-PLAN.md)

## Das Wichtigste auf einen Blick

**Der gemeinsame Mittelpunkt ist die Lernsitzung.** Beide Anwendungen erklären, stellen Aufgaben, nehmen Antworten entgegen und verknüpfen Wissen. Der Fork ergänzt vor allem die Zeit vor und nach einer Sitzung. Das Original hat zuletzt stärker ausgebaut, was während einer Sitzung nebeneinander geöffnet werden kann und was Plugins dort tun dürfen.

| Wenn ich … | Mein Einstieg im Fork | Wofür dieser Bereich zuständig ist |
|---|---|---|
| direkt eine Frage stellen will | Neue Sitzung | Ohne vorherige Planung lernen |
| wissen will, wo ich weitermache | Heute | Nächster Schritt, offene Ziele, fällige Karten und letzte Sitzungen |
| auf ein Ziel hinarbeite | Prüfungen und Lernziele | Stoff eingrenzen, Abschnitte planen, passende Lektion fortsetzen |
| meine Unterlagen brauche | Bibliothek | Dateien einmal ablegen und gezielt freigeben |
| etwas verstehen oder anwenden will | Unterricht und Übung | Erklären, nachfragen, rechnen, zeichnen, Feedback erhalten |
| Fakten festigen will | Flashcards | Fällige Abrufe planen und wiederholen |
| wissen will, was ich selbstständig kann | Lernstand | Belege, Schwächen und erneute Überprüfung |
| Zusammenhänge sehen will | Wissensgraph | Begriffe, Herleitungen und Quellen untersuchen |
| meinen Aufwand sehen will | Aktivität | Zeit und Verlauf betrachten |
| unter Prüfungsbedingungen üben will | Prüfungssimulation | Bearbeiten, abgeben, auswerten und nacharbeiten |

**Empfehlung für die Orientierung:** Die Tabelle beschreibt Aufgaben, keine zehn neuen Menüpunkte. Heute kann zu den vorhandenen Arbeitsorten führen. Eine freie Sitzung bleibt direkt erreichbar. Die wichtigste Vereinfachung wäre, dieselbe Aufgabe an mehreren Einstiegen immer in denselben gespeicherten Zustand zu führen.

## Vergleich nach Lernablauf

„Gemeinsam“ bezeichnet denselben Zweck. Tests auf identisches Verhalten, verlustfreien Datenaustausch und Bedienbarkeit am Gerät stehen separat aus.

| Bereich | Gemeinsame Grundlage | Fork | Original v0.9.3 |
|---|---|---|---|
| Einstieg und Navigation | Startseite, Sitzungsverlauf, neuer Chat, Einstellungen | Heute als Werkseinstellung, Graph als Alternative, eigene Seiten für Fortschritt, Ziele und Bibliothek | Start über die Graph- bzw. Kettenansicht mit Eingabe und Modellauswahl |
| Unterricht und Übung | Vorwissen erfragen, Plan, Erklärungen, Quiz, Aufgaben, Rückmeldung und Nebenfragen | Verknüpfung mit Ziel, Abschnitt, Kompetenzen und freigegebenen Materialien. Freiwillige Selbsteinschätzung unterscheidet unberührt und bewusst gewählt | Eigene Darstellung abgeschlossener und verworfener Fragen, aufklappbare Antworten und Aktionen am Verlauf |
| Fortsetzen und Kontext | Chatverlauf, Streaming, Wiederholen, Kontextkürzung und Verbrauch | Fortsetzung im Zielkontext, Lernnachweise und Übergabe zwischen Geräten | Zusätzliche Tutor-Werkzeuge für die Suche in gespeicherten Sitzungen. Eigene Regeln für Wiedergabe und Kürzung |
| Materialien und Notizen | Dateien lesen, PDF-Werkzeuge, Quellen und Notizenimport | Bibliothek mit Verwendungshinweisen, Berechtigungen je Sitzung, Anhänge übernehmen, Dokumente für Prüfung und Unterricht | Session Notes als optionales Kernplugin für bearbeitbare Markdown-Notizen je Sitzung und Übernahme einer Textauswahl |
| Lernstand und Graph | Graph, Quellen, Extraktion, Positionen, Karten | Kompetenzverlauf, Lernbelege, Empfehlungen, spätere Überprüfung und Aktivitätsauswertung | Eigene Änderungen an Graphvereinfachung und Platzierung neuer Knoten |
| Ziele und Prüfungen | Übungsaufgaben und Unterrichtspläne als Ausgangspunkt | Lernziele, Stoffplanung, Bereitschaft, Simulation mit Entwurf, PDF, Abgabe, Bewertung und Nacharbeit | Kein entsprechender eigener Prüfungsbereich im verglichenen Seiten- und Routenbestand |
| Eingabe | Text, Diktat, Bilder, Zeichnungen und Plugin-Antworten | Paralleles Zeichenblatt, Entwurfsrevisionen, Anhänge und Fokuswechsel | Weitere Diktatdienste einschließlich lokaler Erkennung, Bildablage in weiteren Eingaben, anheftbare Fenster |
| Nebenansichten | Nebenfragen, interaktive Demos, Drawing Pad und Plugin-Ansichten | Eigenes Zusammenspiel von Blatt, Nebenfrage, Aufgabendock und Diktat | Gemeinsames rechtes Panel, Tabs, schwebende Fenster und Wiederherstellung einzelner Ansichten |
| Plugins | Flashcards, Coding Questions, Drawing Pad und Rich Code Blocks. Beide enthalten auch das Entwicklerbeispiel UI Showcase | Vier Kernplugins. Zusätzliche Verknüpfung von Karten mit Lernstand und Quellen | Fünftes Kernplugin Session Notes, Community-Katalog, Aktualisierungen, weitere UI-Steuerelemente und Erweiterungspunkte |
| Modelle und Werkzeuge | Anbieterwahl, Schlüssel, Abonnements, Claude Code, eigener Endpunkt, Recherche, Hintergrundaufträge | Eigene Rollen für Stoffplanung, Lernstand, Klausurerstellung und Bewertung | Antigravity, DeepSeek Search, erweiterte Claude-Code-Wiedergabe und andere Pi-Version |
| Betrieb | Webanwendung, Electron, Themes, Tastatursteuerung und lokale Einstellungen | Linux-Serverpaket, Browseranmeldung, Remote-Client, Live-Übergabe, Backups, Wiederherstellung und Profilmigration | Eigene Desktop-Integration für Fensteranordnung, Kontextmenü und Panel-Einstellungen |

## Welche Dinge wirken doppelt?

| Überschneidung | Fachliche Grenze | Konsequenz für die nächste Produktprüfung |
|---|---|---|
| Heute, Seitenleiste und Zielseite | Heute empfiehlt, die Seitenleiste navigiert, das Ziel hält den Plan. | Dieselbe begonnene Lektion von allen drei Orten öffnen. „Neu starten“ bewusst auslösen. E2-A schützt unabhängige Überprüfungen vor eingeblendeten Lösungen. |
| Graph, Lernstand und Aktivität | Der Graph zeigt Beziehungen, der Lernstand bewertet Anwendung, Aktivität misst Aufwand. | Eine Stunde Lernzeit oder eine bekannte Karte darf keine selbstständige Anwendung vortäuschen. Die vorhandene gemeinsame [Fortschrittsnavigation](../../components/progress-nav.tsx) als Ausgangspunkt nehmen. |
| Karten, Übung und Simulation | Abruf, Anwendung und Prüfung erzeugen unterschiedliche Belege. | Auf dieselben Quellen verweisen, aber Ergebnisse getrennt erklären. Beim Entfernen eines Graphknotens Karten gemäß E3-A archivieren. |
| Bibliothek, Anhänge, importierte Notizen und Session Notes | Eine Quelldatei, eine konkrete Abgabe und eine persönliche Mitschrift haben unterschiedliche Eigentümer und Lebenszeiten. | Notizen an stabile Sitzungs-IDs binden. Keine automatische Tutorfreigabe. Bei Löschung von Material E1-A und historische Nachweise beachten. |
| Nebenfrage, Zeichnung, Demo und Plugin-Fenster | Mehrere Werkzeuge beanspruchen dieselbe Bildschirmfläche, Eingabe und denselben Fokus. | Gemeinsame Regeln für Öffnen, Wechsel, Schließen und Wiederherstellen prüfen. Ein zusätzlicher Split-View-Modus würde sonst einen weiteren konkurrierenden Zustand einführen. |
| Remote-Zugriff, Backup und Wechsel zum Original | Remote-Zugriff nutzt ein laufendes Profil. Backup stellt einen Stand wieder her. Ein Produktwechsel übersetzt Daten in ein separates Profil. | Die drei Vorgänge getrennt benennen. Ein funktionierendes Server-Backup belegt keinen erfolgreichen Rückweg ins Original. |

Die offenen Fork-PRs [#9](https://github.com/lukemxlr/learnharness/pull/9), [#44](https://github.com/lukemxlr/learnharness/pull/44) und [#47](https://github.com/lukemxlr/learnharness/pull/47) sind **keine Bestandteile** des geprüften Entwicklungsstands. Die beiden Planungsentwürfe würden eine weitere Quelle für Tagesprioritäten einführen. Vor einer Übernahme muss geklärt sein, welche Empfehlung bei widersprüchlichem Zeitbudget oder Lernstand gilt.

## Wo Upstream-Änderungen heute schwierig werden

Der Vergleich mit dem gemeinsamen Vorfahren zeigt die stärkste beidseitige Bearbeitung außerhalb der Tests unter `components/` mit 63 gemeinsam geänderten Dateien. Die Zahl lokalisiert Prüfaufwand. Sie sagt nichts über die Qualität der Varianten aus.

| Grenze | Konkreter Befund | Empfehlung |
|---|---|---|
| Chat und Eingabe | [Chat](../../components/chat.tsx), [Nachrichten](../../src/core/native-messages.ts), [Chat-Handler](../../src/server/chat-handler.ts) und [Tutor-Werkzeuge](../../src/agent/tools.ts) haben sich auf beiden Seiten verändert. | Kleine Änderungen an Darstellung, Eingabe und Tutorlogik getrennt vergleichen. Als Gegenprobe dieselbe Aufgabe mit Nebenfrage und Zeichnung vor und nach dem Wiederöffnen ausführen. |
| Speicherung | Die [Verdrahtung im Fork](../../src/server/stores.ts) nutzt SQLite für Chats, Jobs, Lernstand, Ziele, Aktivitätsindex und Simulation. Graph, Quellenorganisation, Einstellungen und Themes haben eigene Adapter. [Upstream](https://github.com/amosblomqvist/learnharness/blob/0f4252e2/src/server/stores.ts) nutzt für Chats den Dateiadapter. | Ein Kopieren der Datenbank würde Teile des Profils auslassen. Den bestehenden [Legacy-Import](../../src/store/sqlite/migrate-legacy.ts) und [Backup-Pfad](../../src/server/backups-v2.ts) als getrennte Ausgangspunkte prüfen. |
| Verlaufssuche | Die [Upstream-Sitzungsabfrage](https://github.com/amosblomqvist/learnharness/tree/0f4252e2/src/server/session-query) nutzt eigene Abfragelogik einschließlich SQLite. Die Quelle der gespeicherten Chats ist dort weiterhin der Dateiadapter. | Werkzeuge zur Suche über den Speichervertrag anbinden. Vorher klären, welche Sitzungen, Materialien und Lerninformationen der Tutor lesen darf. |
| Plugins | Beide Hosts melden API 1. Im [Fork-Vertrag](../../src/core/plugins.ts) fehlen gegenüber [Upstream](https://github.com/amosblomqvist/learnharness/blob/0f4252e2/src/core/plugins.ts) unter anderem `registerSidePanel`, `registerPageWindow`, `registerTopBarItem`, `registerSelectionAction` und `registerTranscriptEntryAction`. Die [UI-API](../../src/core/plugin-ui.ts) weicht zusätzlich ab. | Den erforderlichen Funktionsumfang je Plugin prüfen. Dieselbe öffentliche Aktion kann auf Desktop und iPad verschieden dargestellt werden. Registrierung, Rückgabewert, Zustand und Aufräumen müssen verlässlich bleiben. |
| Gerätewechsel | Der Fork ergänzt Remote-Verbindung und [Stream-Erhalt](../../src/server/stream-keepalive.ts). Das Original speichert eigene Panelzustände. Die [Diktatfunktion](../../components/dictation.tsx) erkennt unsichere Browserkontexte. | Sitzung, ungesendete Eingabe und lokale Fensteranordnung getrennt prüfen. Für Mikrofontests auf dem iPad einen sicheren HTTPS-Zugang verwenden. Ein erfolgreicher Seitenaufruf über WLAN allein reicht nicht. |

## Zwei greifbare Plugin-Beispiele

**Session Notes** ist der wichtigste Gegenfall zur Annahme, API 1 bedeute vollständige Kompatibilität. Das [Manifest](https://github.com/amosblomqvist/learnharness/blob/0f4252e2/plugins/session-notes/manifest.json) verlangt mindestens 0.9.0. Der Fork lehnt eine Vorabversion desselben Versionskerns ab. Auch nach einer Versionsanhebung fehlen die vom [Plugin](https://github.com/amosblomqvist/learnharness/blob/0f4252e2/plugins/session-notes/src/main.ts#L155) verwendeten Panel- und Auswahlaktionen. Ein reiner Versionswechsel würde das Problem also nicht lösen.

**Drawing Pad** prüft [im Original](https://github.com/amosblomqvist/learnharness/blob/0f4252e2/plugins/drawing-pad/src/main.ts#L269), ob die Fensterregistrierung verfügbar ist. Das ist ein Beispiel für optionale Unterstützung. Ob die gesamte Upstream-Version im Fork korrekt läuft, muss trotzdem praktisch geprüft werden.

## Was als Nächstes Klarheit bringt

Die Ergebnisse der beiden A3-Prüfungen stehen im [Kompatibilitätsbericht](A3-KOMPATIBILITAET.md). Die [Produktprüfung A4](A4-PRODUKTPRUEFUNG.md) dokumentiert die WebKit-Versuche und die ausstehende Geräteabnahme.

1. **A3 · Wechsel in beide Richtungen.** Mit getrennten synthetischen Profilen eine Sitzung mit Anhang, Karte, Graphbezug und Plugin-Notiz übertragen, im Ziel öffnen und bearbeiten, anschließend zurückwechseln. Zusätzlich ein Fork-Profil mit Lernziel, Kompetenzbeleg und Klausur prüfen. Pro Objekt unterscheiden, was nutzbar, separat erhalten, umgewandelt oder verloren ist. Die bisherigen [M0-Nachweise](M0-08-CHECKPOINT.md) betreffen andere Wechselwege.
2. **A3 · Plugin-Vertrag.** Erst die vier gemeinsamen Kernplugins in der jeweiligen Originalfassung und Session Notes prüfen. Versionsprüfung, Aktivierung, Anzeigen, Speichern, Deaktivierung und Neustart separat ausweisen. Erst danach eine Aussage zur unterstützten Upstream-Version treffen.
3. **A4 · Produktprüfung.** Auf Desktop und echtem iPad dieselbe freie Sitzung und dieselbe geplante Lektion durchspielen. Zwischendurch zeichnen, diktieren, eine Nebenfrage öffnen, das Gerät wechseln und nach einer Unterbrechung fortsetzen. Festhalten, wo Nutzer neu suchen müssen oder Eingaben verlieren.

**Prüfgrenze.** Statischer Vergleich von [Fork 0e0a124e](https://github.com/lukemxlr/learnharness/tree/0e0a124e337dfbd5b22ac59798e69d9a29653862) und [Upstream 0f4252e2](https://github.com/amosblomqvist/learnharness/tree/0f4252e283bce5b37b1f91fe8e6f505287e307d5). Das Inventar erfasst alle Seiten- und Routendateien sowie die Unterschiede der wichtigsten Quellverzeichnisse. Die Karte gruppiert Funktionen nach Nutzeraufgaben. Einzelne Einstellungen, Laufzeitparität, Bedienqualität und verlustfreie Migration sind damit nicht abgenommen.
