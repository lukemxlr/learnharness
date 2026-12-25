# P2 – Code abgeben und Zeichnungen senden

23.12.2026 · [P1 und Referenzaufbau](P1-PLUGIN-KOMPATIBILITAET.md) · [Umsetzungsplan](../superpowers/plans/2026-12-22-lernarbeit-und-kompatibilitaet.md)

Geprüft wurde der Fork 0.9.0-beta.1 mit den unveränderten Kernpaketen aus LearnHarness v0.9.3 (`0f4252e283bce5b37b1f91fe8e6f505287e307d5`). P1 dokumentiert den Ausgangsstand. Der Vergleich erzeugt beide SDKs neu und prüft die verbliebenen Diagnosen nach Datei, Position, Code und Text.

| Paket | Typdiagnosen im Fork P1 → P2 | Geprüft |
|---|---:|---|
| Coding Questions | 5 → 0 | Eingabe in Chrome, Originalprüfer, Ergebnisanzeige und SQLite-Verlauf nach Reaktivierung |
| Drawing Pad | 5 → 0 | Zeichnen, Wiederöffnen, Ablehnung, erneuter Versand und gespeichertes PNG |
| Rich Code Blocks | 0 → 0 | Einstellung und Quelltext eines unvollständigen Diagramms |
| Flashcards | JavaScript | Stapel, Antwort und Bibliothek nach Neustart |
| Session Notes | 11 → 10 | Versionssperre, abgewiesene Lese- und Schreibversuche, bytegleiche Notiz |

## Reichweite der Prüfung

- **Code.** Der Test ergänzt im Originaleditor per Tastatur `1+2` zu `1+2+3`. Der Server bereitet die Abgabe vor, der Originalprüfer kontrolliert die Antwortdatei mit einem festen Testprogramm. Nach dem Neustart gibt es genau eine bewertete Antwort und keine offene Frage. Beide Renderer liefern „Tests passed“. Separate Tests prüfen die Anzeige bei ungültigen oder gewechselten Renderern und die optionale Editorbreite im adaptiven Layout. Die vorhandenen Felder für eigene Gedanken bleiben erhalten.
- **Zeichnen.** Der Fork öffnet registrierte Seitenfenster auf seiner vorhandenen Sitzungsfläche. Ein veralteter Aufruf kann kein später geöffnetes Fenster schließen. Frei schwebende und angeheftete Fenster sind nicht verfügbar. Im Chrome-Test zeichnet die Maus auf der Originalfläche. Nach dem Wiederöffnen sind Striche sichtbar. Nach Ablehnung bleibt die Zeichnung ausstehend. Beim zweiten Versuch liefert das Originalplugin über den Abgabeablauf genau ein PNG. Der Test speichert es als Nutzernachricht und bestätigt die Annahme. Der Verlauf enthält auch nach Reaktivierung ein PNG. Der separate Knopf „Add to answer“ mit PNG-Vorschau gehört zum mitgelieferten Fork-Plugin.
- **Grenzen.** Der Referenztest verbindet Browser, Plugin-Host, Abgabelogik und SQLite über einen Testtreiber. Er prüft keinen Live-Tutor und keinen vollständigen Klickpfad der Originalplugins in der installierten App. Die bestehenden Serverfunktionen genügten. Die Geräteabnahme bleibt bei G1.

## Session Notes bleibt gesperrt

Das Paket benötigt mindestens 0.9.0. Die Beta erfüllt diese Bedingung nicht. Die Quellprüfung unter `plugins/session-notes/src` und der SDK-Vergleich ergeben folgende Grenzen.

| Teil | Befund |
|---|---|
| Auswahl | `registerSelectionAction` fehlt. Markierten Text oder Markdown zur Sitzungsnotiz hinzufügen ist nicht verfügbar. |
| Seitenleiste | `registerSidePanel` fehlt. Die neue Option `iconOnly` löst nur die Typabweichung des Buttons. |
| Editor | `highlightCode`, `PluginCodeHighlightRange` und `registerEditorTabHandler` fehlen. Der Editor wurde nicht aktiviert. |
| Speichern | Der Host lehnt `read-note` und `save-note` ab. Die vorhandene Markdown-Datei bleibt über die Prozesswechsel bytegleich. Bearbeiten und Speichern sind nicht freigegeben. |

## Wiederholen

Mit der vorbereiteten Referenz aus P1 und gesetztem `LH_P1_UPSTREAM` unter Node 24 im Repo ausführen.

```powershell
node --import tsx --test tests/plugin-types.test.ts tests/plugin-frontend.test.tsx tests/plugin-host.test.ts tests/plugin-editor-width.test.tsx tests/plugin-outcome-badges.test.tsx tests/m2-a04-session-resume.test.ts tests/ipad-webkit-ui.test.tsx
node --import tsx --test tests/plugin-api-reference.test.ts
```

102/102 Tests im ersten Befehl bestanden, darunter alle drei Referenztests. ESLint für die betroffenen Plugin-Dateien und der Produktionsbuild bestanden. Der zweite Befehl ergab lokal 3/4 wegen der zusätzlichen Windows-Datei `docs/plugin-api/desktop.ini`. Mit denselben 25 Markdown-Dateien in einem temporären Verzeichnis ohne Windows-Metadaten bestanden 4/4. Die Originaldatei blieb unangetastet.

**Weitere Regression.** 383/383 Tests für Fragen, Übungsaufgaben, Abgaben, Tastenkürzel, Oberflächen und deren Zuordnung bestanden mit zwei parallelen Testprozessen. Im ersten Lauf mit `LH_IGNORE_ENV_KEYS=1` bestanden 377/383. Dieser Schalter blendete auch die von den Tests bereitgestellten Platzhalterschlüssel aus. Die Wiederholung verwendete die vorgesehenen Testschlüssel und ein separates temporäres Profil.

**Docker und WebKit.** 11/11 mit dem paketierten Server in 9,4 Minuten. T1-F10-01 bis -06 prüften unter anderem PNG-Vorschau, Striche und getrennte Entwürfe. T1-F11-04 und T3-13 prüften Größenwechsel, T3-14 den simulierten Gerätewechsel während einer Antwort. Beide E2-Fälle bestanden. Diese Tests nutzen die mitgelieferten Fork-Pakete. Ein echter Apple Pencil und die installierte Windows-App wurden damit nicht geprüft.
