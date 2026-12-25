# A4 · Eine Sitzung auf Desktop und iPad fortsetzen

22.12.2026 · [Produktvision](../PRODUKTVISION.md) · [Prüfauftrag A2](A2-FUNKTIONSLANDKARTE.md) · develop/v0.9.0 bei `0e0a124e`

**Der gesendete Verlauf ist im zweiten Browser verfügbar. Der ungesendete Text im Hauptfeld fehlt dort und verschwindet auch beim Neuladen.** Das betrifft sowohl die freie Sitzung als auch den Unterricht zu einem geplanten Abschnitt. Die Abnahme mit echtem iPad und Windows-App bleibt offen.

## Zwei Durchläufe mit demselben Server

In zwei getrennten WebKit-Kontexten (Desktop 1440 × 900 und Touch 820 × 1180) mit demselben synthetischen Konto getestet. Einmal einen freien Chat angelegt, einmal das Prüfungsziel „A4 Chemie“ mit Abschnitt „Redox“ über die API erstellt und im Unterrichtsmodus gestartet. Beide Sitzungen über ihre direkte Chat-Adresse geöffnet. Die Navigation durch alle Einstiege war kein Teil dieses Versuchs.

| Schritt zum Nachstellen | Freie Sitzung | Geplante Lektion |
|---|---|---|
| Am Desktop einen eindeutigen Text senden und die simulierte Antwort abwarten. Einen zweiten Text ungesendet stehen lassen. | Verlauf sichtbar | Verlauf sichtbar |
| Nebenfrage öffnen, Text eintippen, schließen und erneut öffnen. Danach Hauptfeld kontrollieren. | Beide Entwürfe erhalten | Beide Entwürfe erhalten |
| Dieselbe Sitzung im Touch-Kontext öffnen. | Gesendeter Text vorhanden, Hauptfeld leer | Gesendeter Text vorhanden, Hauptfeld leer |
| Im Touch-Kontext beide Entwürfe erneut eingeben und die Nebenfrage schließen und öffnen. | Beide erhalten | Beide erhalten |
| Touch-Seite neu laden. | Verlauf vorhanden, Hauptfeld leer | Verlauf vorhanden, Hauptfeld leer |
| Denselben Abschnitt über die Sitzungs-API erneut starten. | Entfällt | Nach beiden Schritten dieselbe Chat-ID |

Der zweite Kontext musste den Entwurf neu eingeben. Ob die erste Seite den Text beim Wechsel weiter anzeigt, wurde nicht erneut gemessen. Die Wiederherstellung der Nebenfrage nach einem Reload ist ebenfalls offen. In beiden Chatansichten gab es zum Messzeitpunkt keinen horizontalen Seitenüberlauf.

## Wo Nutzer wieder suchen müssen

- **Unterricht fortsetzen.** Die [Tests für geplante Lektionen](../../tests/m2-a04-session-resume.test.ts) bestätigen die Zuordnung derselben Lektion aus verschiedenen Einstiegskontexten. Expliziter Neustart und unabhängige Überprüfungen beginnen separat. Ob der Weg über Heute, Seitenleiste und Zielseite gleich gut auffindbar ist, braucht einen Bedienversuch ohne Direktlink.
- **Nebenfrage.** Auf schmalen Bildschirmen liegt das [Seitenpanel](../../components/side-thread.tsx) über dem Lerninhalt. Für den Wechsel zurück zum Hauptfeld muss man es schließen. Der Versuch zeigt, dass das erneute Öffnen im selben Chat den Text bewahrt.
- **Diktat.** Die [Ablauftests](../../tests/dictation-flow.test.tsx) prüfen unter anderem die Zuordnung zum ursprünglichen Feld und das Beenden einer Aufnahme beim Schließen. Noch gepufferter Text kann beim Verlassen der Seite verworfen werden. Mikrofon, echte Transkription und Unterbrechung durch iPadOS wurden nicht getestet.
- **Zeichnen.** Der [Zeichenblock](../../plugins/drawing-pad/README.md) speichert Entwürfe pro Aufgabe lokal im Browser. Für einen Gerätewechsel sind die lokale Skizze, die angehängte Zeichnung und die abgesendete Antwort getrennt zu prüfen.

## Testgrundlage und Grenzen

272 ausgewählte Node-Tests bestanden, keine ausgelassen. Node 24.22.1, `NODE_ENV=test`, isolierte Profile und Testschlüssel aus den Tests. Auswahl unter `tests/` mit den Präfixen `dictation-`, `side-chat`, `ipad-webkit`, `live-stream-handoff`, `lesson-source`, `plugin-dictation`, `m2-a04-session-resume` und `session-core.`. Vorläufe ohne Testmodus bzw. mit blockierten Offline-Schlüsseln waren fehlerhaft.

WebKit 18.0 unter Windows, vorhandener lokaler Standalone-Build vom 20.12. in einer temporären Kopie mit statischen Dateien, lokalem Testanbieter und synthetischen Daten. Kein frischer Build und kein Live-Tutor. Da der Playwright-Runner hier keine Ergebnisse lieferte, wurden ausgewählte Testfunktionen direkt mit Playwright ausgeführt. Die Ergebnisse sind kein regulärer CI-Lauf.

Die [synthetische Sitzung](../../tests/fixtures/e2e-synthetic/chats/chat_synth_teach_01.json) verwendet als Bild-ID 64 Einsen. Die SQLite-Migration lehnte sie mit `invalid_digest` ab. Nur für diese Versuche wurden die ID und beide Verweise in der Profilkopie durch den SHA-256 der dekodierten PNG-Daten ersetzt. Beim Touch-Test T1-F11-03 wurde in der Testkopie der erwartete Menüname von „Open sidebar“ auf das tatsächlich verwendete „Open menu“ angepasst. Danach ließ sich die Nebenfrage per Touch öffnen.

## Ergänzende WebKit-Szenarien

Die folgenden Versuche verwenden eigene Sitzungen. Sie belegen einzelne Schritte, keinen durchgehenden Versuch mit allen Werkzeugen in der geplanten Lektion.

- [T1-F11-01 bis 05](../../tests/e2e/specs/tier1-attachments-draw-ipad.spec.mjs) bestanden mit der oben genannten Anpassung für 03. Bei Rotation und Verkleinerung bis 375 × 1024 blieben Auswahl, Begründung und lokale Skizze erhalten. Die Tastatur wurde über die Größe des sichtbaren Bereichs simuliert. Für den Zeichenversuch mussten wie bei der [Server-Paketierung](../../scripts/build-server.mjs) alle vier gebauten Kernplugins und der Loader in die temporäre Kopie übernommen werden.
- [T2-F7-05](../../tests/e2e/specs/tier2-handoff-electron.spec.mjs) bestätigte, dass sich eine unterbrochene Nebenfrage ohne erneute Modellantwort verfolgen ließ.
- [T3-14](../../tests/e2e/specs/tier3-cross-feature.spec.mjs) bestätigte die Wiederherstellung der Zeichnung nach Reload im selben Browser und die Anzeige des abgesendeten Bildes am Desktop. [T4-08](../../tests/e2e/specs/tier4-real-world.spec.mjs) zeigte ein leeres Blatt für die nächste Aufgabe und die zweite Sitzung. Beide gesendeten Zeichnungen waren im ersten Verlauf auf beiden Seiten sichtbar.
- [T2-EXAM-03](../../tests/e2e/specs/tier2-exam-platform-m1-m5.spec.mjs) scheiterte. Bei 820 und 507 Pixeln Breite bestanden die Prüfungen auf Überlauf, Menü und Touch-Ziel auf Startseite, Dashboard, Prüfungen, Gedächtnis und Aktivität. WebKit meldete beim schnellen Seitenwechsel jedoch Zugriffsfehler für mehrere `?_rsc=`-Anfragen. Vor einer Freigabe mit normaler Navigation und Rückkehr in die Lektion auf Safari reproduzieren. Eine sichtbare Fehlfunktion ist daraus allein nicht ableitbar.

- **T4-01 und T4-04** zählten im Originaltest alle Anfragen zusammen oder prüften nur die letzte. Der Diagnoseversuch trennte Aufrufe mit dem Werkzeug `submit_session_metadata` für Titel und Thema von Tutorantworten. Beim Wechsel während der Antwort erreichten beide Browser den letzten Abschnitt. Der Testanbieter sah eine Tutor- und eine Metadatenanfrage. Die Auswertung des Bildes erfolgte deshalb gezielt an der Tutor-Anfrage. Der simulierte Anbieter lieferte keine gültigen Metadaten.
- **T4-04** bestand nach dieser Anpassung und dem Schließen über „Close menu“ mit 600 ms Wartezeit für das Menü. Der ursprüngliche Test suchte „Close sidebar“ und prüfte das noch offene Menü auf Überlappung. Auswahl, Begründung und angehängtes Bild blieben bis zum Absenden in Split View erhalten.
- **T4-01** zeigte das abgesendete Bild in beiden Browsern. Der anschließende Serverneustart scheiterte auch nach Ergänzung der Shiki-Abhängigkeiten gemäß Paketierung. Der neue Prozess meldete `PROFILE_LOCKED` nach dem Stoppen des alten Prozesses durch den Windows-Testaufbau. Kein Umgehen der Sperre. Fortsetzen nach regulärem Beenden der Windows-App bleibt zu prüfen. Aus diesem Versuch ergibt sich kein Nachweis eines Verlusts gespeicherter Nachrichten.

## Abnahme auf Geräten

Mit einem isolierten Testkonto auf derselben Serverinstanz in der Windows-App und in Safari beide Durchläufe wiederholen. Ergänzend gilt die [Gerätecheckliste](../../tests/e2e/MANUAL_IPAD_AND_WINDOWS_CHECKLIST.md).

1. Frei beginnen, anschließend eine Lektion aus einem Lernziel öffnen. Für die Lektion über Heute, Seitenleiste und Zielseite jeweils ohne Direktlink zurückkehren. Titel, letzte Antwort und Abschnitt vergleichen.
2. Mit eingeblendeter Tastatur eine Antwort beginnen, per Pencil zeichnen, Nebenfrage öffnen und jeweils ins Neben- und Hauptfeld diktieren. Prüfen, ob Eingaben im richtigen Feld landen und die Schaltfläche zum Absenden erreichbar bleibt.
3. Drehen, Split View öffnen, Safari in den Hintergrund schicken und zurückkehren. Entwürfe vor und nach jedem Schritt vergleichen. Den Test mit Neuladen wiederholen.
4. Vor dem Senden und während der Tutor antwortet das Gerät wechseln, dann zurückwechseln. Pro Schritt fehlende Texte, Zeichnungen, doppelte Antworten und nötige Suchwege protokollieren. Erhaltene Eingaben erst nach dem Vergleich abschicken.

**Empfehlung für die nächste Produktentscheidung.** Zuerst klären, wie ungesendete Eingaben nach einer Unterbrechung wiederhergestellt werden sollen und wo ihr Speicherort erkennbar sein muss. Eine geräteübergreifende Speicherung erfordert eine Entscheidung über private Entwürfe und gleichzeitige Bearbeitung. Die Migration zwischen Fork und Original bleibt ein [separates Problem aus A3](A3-KOMPATIBILITAET.md).
