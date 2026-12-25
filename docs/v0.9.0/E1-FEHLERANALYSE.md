# E1 · Einordnung der 43 fehlgeschlagenen Tests

23.12.2026 · [Gesamtlauf und erste Fehlermeldung je Test](E1-GERAETETESTS.md) · [Umsetzungsplan](../superpowers/plans/2026-12-22-lernarbeit-und-kompatibilitaet.md)

## E1b · Nachprüfung am 23.12.2026

**13 von 14 E1b-Fällen bestanden.** Offen bleibt T2-EXAM-03 fast. Der Vergleichslauf mit dem Serverpaket aus E1 enthielt zusätzlich die langsame Navigation aus E1a und einen neuen Menütest. Damit bestanden 15 von 16 Tests bei regulären Zeitlimits. Kein erneuter Gesamtlauf und keine Abnahme auf einem echten iPad.

| Fälle | Ergebnis und Befund |
|---|---|
| T1-F10-04, T2-F10-04, T2-F10-05, T3-14, T4-01, T4-08 | Alle sechs PNG-Vergleiche bestanden unverändert. Beim Öffnen hatte die Zeichenfläche bereits 498 CSS-Pixel Höhe, während der interne Puffer noch 2118 statt 996 Pixel hoch war. Die [Testhilfe](../../tests/e2e/helpers/drawing-pad.mjs) wartet auf stabile Maße und die passende Pixelauflösung. |
| T1-F10-01 | Bestanden. Im Hochformat teilen sich Lektion und Zeichenblock gemäß [Layout](../../app/globals.css) die Arbeitsfläche. Der Test prüft die Hälfte der verfügbaren Höhe, den Platz für die Werkzeugleiste und die verbleibende Zeichenfläche. |
| T1-F11-04, T2-F11-03, T2-F12-04, T3-13, T4-04 | Alle fünf bestanden mit mobiler Emulation. Die [Größenwechsel](../../tests/e2e/helpers/viewport-matrix.mjs) wurden mit offenem und geschlossenem Zeichenblock protokolliert. Alle 13 Wechsel dauerten einzeln rund 0,6 bis 1,9 Sekunden. |
| T2-F2-03 | Bestanden. Der Test wartet auf das editierbare Eingabefeld und prüft nach dem Klick den Öffnungszustand und den Hinweis bei leerem Katalog. Die Ursache des früheren sporadischen Fehlers ist nicht eindeutig belegt. |
| T2-EXAM-03 fast | Weiterhin rot. Einzelheiten folgen unten. |

### Testumgebung

Mit dem bisherigen Linux-WebKit 18 blieb der Wechsel bei mobilem Layout nach dem Öffnen des Zeichenblocks in setViewportSize hängen. Eine einfache Kontrollseite ließ sich drehen. Auch die App ohne geöffneten Zeichenblock vor dem ersten Zeichnen ließ sich im Kontrollversuch drehen. Änderungen an Pixeldichte, Fokus und Fenstermodus lösten das Problem nicht. Unter Windows bestanden die fünf Fälle mit WebKit 18 und einem auf 180 Sekunden erhöhten Testzeitlimit.

Der [Docker-Runner](../../tests/e2e/Dockerfile) und das [E2E-Paket](../../tests/e2e/package.json) verwenden jetzt übereinstimmend Playwright 1.56.1 mit WebKit 26.0. Das Serverpaket blieb gleich. Der Wechsel der Testumgebung behebt die Blockade im untersuchten Aufbau. Eine einzelne verursachende Änderung innerhalb von WebKit ist damit nicht belegt. Vor dem nächsten Docker-Lauf das Image mit -BuildImage neu bauen. Lokale E2E-Installationen brauchen ebenfalls die neue Playwright-Version und das dazugehörige WebKit.

### Offener Befund bei direkter Navigation

Der [Navigationstest](../../tests/e2e/specs/tier2-exam-platform-m1-m5.spec.mjs) behält schnelle vollständige Seitenaufrufe und die Prüfung auf JavaScript-Fehler bei. Zusätzlich prüft er die Überschrift jeder Zielseite und in einem separaten Durchlauf die echten Menülinks einschließlich Insights. Die Menüvariante und die Variante mit Lesepause bestanden bei 820 und 507 Pixeln Breite.

Bei schnellen direkten Aufrufen bestanden alle zehn Layoutprüfungen. WebKit meldete bei 820 Pixeln rund 63 bzw. 74 Millisekunden nach Beginn des nächsten Seitenaufrufs Zugriffsfehler für RSC-Anfragen an /memory und /chat/new. Der Kontrolllauf mit dem aus dem Repo gebauten Image reproduzierte den Fehler bei 507 Pixeln beim Wechsel von /memory nach /activity für /chat/new. Der Kontrolllauf meldete außerdem einen internen Playwright-Fehler zur Schritt-ID beim Abschluss. Der erste Lauf zeigte den Seitenfehler unabhängig davon.

Das Zeitmuster passt zu unterbrochenen Vorabladevorgängen. Ein Fehler der Zugriffsregeln oder ein Verlust von Lerninhalten ist damit nicht nachgewiesen. Vor einer Gerätefreigabe in Safari direkte Seitenwechsel und Rückkehr in die Lektion prüfen. Dabei abgeschlossene und abgebrochene Anfragen sowie den sichtbaren Lernstand vergleichen. Keine Fehler ausfiltern.

## E1a · Nachprüfung am 23.12.2026

**29 von 29 Fällen bestanden, dazu ein neuer Gegencheck.** Zwei gezielte Docker-WebKit-Läufe verwendeten das vorhandene Serverpaket aus E1, die aktuellen Tests und die regulären Zeitlimits. Die Test-IDs wurden gegen die Gruppen A, B, C und die langsame Variante aus F geprüft. Der historische Gesamtlauf mit 157 Fällen wurde nicht wiederholt.

- Die [gemeinsame Testhilfe](../../tests/e2e/helpers/e2e-session.mjs) trennt Metadaten von Tutoraufrufen. Alle 20 Fälle aus A bestanden. Der [Gegencheck](../../tests/e2e/specs/harness-selfcheck.spec.mjs) prüft eine echte Anfrage zwischen Metadaten und lehnt sowohl null als auch zwei echte Anfragen ab.
- Die sechs Migrationstests aus B schließen die Offline-Übernahme vor dem ersten Serverstart ab. Die SQLite-Sperren und die Schutzprüfungen der CLI bleiben aktiv.
- Beide Fälle aus C bestanden mit einem 14 Tage in der Zukunft liegenden Prüfungstermin und einem vor dem Start angelegten Chat. Der Chat muss vor der Layoutprüfung über die API abrufbar sein.
- Die bereits in E1 eingeführte langsame Variante aus F bestand erneut. Die schnelle Variante bleibt ein separater Test.

**Ausgangslage für E1b.** Sechs Bildvergleiche aus D, fünf Größenwechsel aus E, die schnelle Navigation aus F und zwei Bedienfälle aus G ergeben 14 Fälle. Die folgenden Abschnitte dokumentieren den Befund vor E1a.

## Ausgangslage vor E1a

**Bilanz.** 29 Fehlschläge lassen sich auf den Testaufbau oder die Auswertung zurückführen (A, B, C und die Wartebedingung aus F). In sechs Fällen stimmt der Bildinhalt bei verschiedenen Flächengrößen überein (D). Acht Fälle brauchen weitere Diagnose (E, schnelle Navigation aus F und G). Kein Fall belegt für sich einen Verlust von Lerninhalten.

**Empfehlung vor E2.** Die schnelle Navigation aus F als eigenen Regressionstest erhalten. Für E2 zuerst den Verlust des ungesendeten Haupttexts in beiden Sitzungsarten mit einem eigenen Test belegen. Beim Senden die eigentliche Tutoranfrage und die gesendete Textrevision prüfen. Beim Neuladen und beim Wechsel der Sitzung zusätzlich auf verspätete Antworten achten. Die Fehler bei schneller Navigation dabei separat erfassen. Eine Gerätefreigabe bleibt offen.

## Zuordnung

Jede Zeile zählt den Fall einmal nach seinem aussagekräftigsten Befund. Zeitüberschreitungen mit einer zweiten, konkreteren Fehlermeldung stehen beim fachlichen Befund. Die IDs beziehen sich auf den ursprünglichen Docker-Lauf mit 114 bestandenen und 43 fehlgeschlagenen Tests. Ein erklärter Abbruch lässt spätere Prüfschritte offen.

| Gruppe | Fälle | Einordnung | Nächste Prüfung |
|---|---:|---|---|
| A · Modellaufrufe | 20 | Tutor und Metadaten getrennt auswerten | Bildzahl, PDF-Inhalt und Anzahl der Tutorantworten je Schritt prüfen |
| B · Migration | 6 | Unzulässiges Ziel für die alte CLI | Import vor dem ersten Start, danach Zugriff über SQLite prüfen |
| C · Testdaten | 2 | Veraltetes Datum und fehlender Chat | Voraussetzungen vor der eigentlichen Prüfung belegen |
| D · Zeichenfläche | 6 | PNG-Abmessungen verschieden, Bildinhalt pixelgleich | Layout stabilisieren und Größe separat prüfen |
| E · Größenwechsel | 5 | Zeitlimit oder geschlossene Seite | Größenwechsel mit und ohne offenen Zeichenblock vergleichen |
| F · Navigation | 2 | Ein reproduzierbarer WebKit-Befund und eine ungeeignete Wartebedingung | Schnelle Wechsel und vollständige Zielinhalte in Safari prüfen |
| G · Bedienung | 2 | Ursache offen | Zeichenhöhe und leeren Modellkatalog einzeln prüfen |

## A · Modellaufrufe

[Metadatenerzeugung](../../src/server/session-metadata.ts) und [Testanbieter](../../tests/e2e/harness/mock-provider.mjs) verwenden denselben Anfrageverlauf. Das Werkzeug `submit_session_metadata` kennzeichnet Anfragen für Titel und Thema. Der letzte Eintrag kann deshalb eine Anfrage ohne Bilder oder PDF-Text sein. [Zwei Tests in Tier 4](../../tests/e2e/specs/tier4-real-world.spec.mjs) trennen diese bereits. Bei einer Korrektur müssen zwei echte Tutoraufrufe für einen einzelnen Sendeschritt weiter scheitern.

Die folgenden 20 Tests prüfen entweder den letzten Eintrag oder die Gesamtzahl. Bei T4-03 zeigte sich die PDF-Assertion erst in der zweiten Fehlermeldung neben dem Timeout. Bei T2-F7-02 verlangt schon die Wartebedingung genau einen Eintrag.

| Prüfung | Betroffene Fälle |
|---|---|
| Ein Bild | T1-F9-01, T1-F9-04, T1-F9-05, T1-F2-04, T2-F9-05 |
| Zwei Bilder | T2-F9-04, T3-11 |
| PDF-Text | T1-F9-02, T3-15, T4-03 |
| Eine Tutorantwort | T1-F7-03, T1-F7-04, T1-F7-05, T2-F7-01, T2-F7-02, T2-F7-03, T2-F7-04, T3-03, T3-09 |
| Zwei unabhängige Sitzungen | T2-F2-05 |

**Kontrolllauf.** In zwei Docker-Läufen mit dem vorhandenen Serverpaket wurden 23 Fälle wiederholt. Ein temporärer Beobachter protokollierte beim Lesen des Mock-Verlaufs pro Eintrag den Werkzeugtyp, die Bildzahl und das Vorkommen des gesuchten PDF-Texts. Die Assertions blieben unverändert. Das Zeitlimit pro Test betrug 150 Sekunden. Die 20 hier aufgeführten Tests scheiterten erneut. Nach Trennung der Metadaten passten in allen 20 Fällen die erwarteten Werte. Alle sieben Bildfälle hatten die richtige Bildzahl, alle drei PDF-Fälle enthielten den gesuchten Text in der Tutor-Anfrage. Bei zwei parallelen Sitzungen gab es zwei Tutor- und zwei Metadatenanfragen. Beim Wiederverbinden nach Abschluss verhinderte der zweite Eintrag das Erreichen der Wartebedingung. Die anschließende Stream-Prüfung steht noch aus.

## B · Migration

**T1-F6-03, T1-F6-04, T3-06, T3-07, T3-08, T4-02.** Alle sechs starten den Server vor dem Import und verwenden anschließend dessen Datenverzeichnis als Ziel der [alten JSON-CLI](../../scripts/migrate-profile.mjs). Die Assertions erwarten Exitcode 0 und erhalten 1. Im Kontrollversuch mit demselben synthetischen Export und dem paketierten Docker-Server ergaben sich drei Zustände.

| Ziel | Ergebnis |
|---|---|
| Laufender Server | Exit 1 mit PROFILE_LOCKED |
| Dasselbe Profil nach regulärem Stopp | Exit 1 mit SQLITE_PROFILE_UNSUPPORTED wegen learnharness.db |
| Neues leeres Ziel | Exit 0 |

Die Schutzmechanismen beibehalten. Für alte Profile zuerst offline importieren und dann den Server mit dem neuen Ziel starten. Für SQLite die V2-Wiederherstellung testen. Ob die späteren Prüfungen von Anhängen, Anmeldung und Gerätewechsel bestehen, bleibt offen.

## C · Testdaten

- **T2-EXAM-02.** Der [Test](../../tests/e2e/specs/tier2-exam-platform-m1-m5.spec.mjs) setzt den Prüfungstermin auf den 15.12.2026. Am 23.12. war der Termin verstrichen. Auch der Kontrolllauf ergab HTTP 400. Die [Ziel-API](../../app/api/goals/route.ts) weist ihn mit HTTP 400 ab. Ein künftiges Datum relativ zum Testtag verwenden und den Vergangenheitsfall separat prüfen.
- **T2-F11-04.** Der [Test](../../tests/e2e/specs/tier2-attachments-draw-ipad.spec.mjs) schreibt nach dem Serverstart eine JSON-Datei. Der SQLite-Store kennt diesen Chat nicht. Die Aufzeichnung zeigt HTTP 404 für `chat_synth_wide_content`. Vor dem Start importieren oder über die App anlegen und HTTP 200 prüfen. Die Darstellung breiter Tabellen wurde noch nicht erreicht.

## D · Zeichenfläche

**T1-F10-04, T2-F10-04, T2-F10-05, T3-14, T4-01, T4-08.** In allen sechs Originalaufzeichnungen wurden die beiden PNGs aus dem fehlgeschlagenen Vergleich dekodiert. Die Flächen messen 1640 × 996 und 1640 × 2118 Pixel. Nach Ergänzung von je 561 Hintergrundzeilen oben und unten stimmten alle RGBA-Bytes überein. Das gilt auch beim Rückgängigmachen in T2-F10-04. T4-01 meldete zusätzlich das Zeitlimit von 180 Sekunden.

Der [Zeichenblock](../../plugins/drawing-pad/src/sheet.ts) zeichnet nach Größenänderungen erneut. Die [Testhilfe](../../tests/e2e/helpers/drawing-pad.mjs) wartet beim Öffnen auf Sichtbarkeit. Vor dem Vergleich stabile Maße und den abgeschlossenen Zeichenvorgang prüfen. Eine ungewollte Änderung der nutzbaren Fläche muss separat erkennbar bleiben. Die sechs Bildpaare belegen keinen Strichverlust. Über andere Entwürfe oder den noch ausstehenden weiteren Testverlauf sagen sie nichts aus.

## E · Größenwechsel

- **T1-F11-04, T2-F11-03, T2-F12-04, T3-13.** Das 60-Sekunden-Limit fiel in den Aufruf von `setViewportSize`. T1-F11-04 bestand unter Windows mit zusätzlicher Zeit. Im Docker-Nachlauf war die Seite beim Größenwechsel geschlossen.
- **T4-04.** Im Gesamtlauf war das Zeitbudget nach 60 Sekunden beim Prüfen des angehängten Bildes erschöpft. Im Docker-Nachlauf hing der Größenwechsel auch mit 180 Sekunden. Unter Windows bestand der längere Lauf.

Für diese fünf Fälle je Schritt Dauer, Viewport und Zustand der Seite vor und nach der Rotation erfassen. Den Browserabbruch und einen möglichen Verlust von Auswahl, Text oder Skizze getrennt prüfen. Ein pauschal längeres Zeitlimit klärt die Ursache nicht.

## F · Navigation

- **T2-EXAM-03 fast.** Bei 507 Pixeln meldete WebKit wiederholt Zugriffsfehler für RSC-Anfragen an /exams und /chat/new. Layout, Menü und Touch-Ziele bestanden. Ob Inhalte fehlen, ist offen. In Safari über die normale Navigation wechseln, in die Lektion zurückkehren und Daten sowie Bedienbarkeit prüfen. Die Prüfung auf Seitenfehler bleibt aktiv.
- **T2-EXAM-03 settled.** Auf /exams wurde innerhalb von 30 Sekunden keine Netzwerkruhe erreicht. Die im [Test](../../tests/e2e/specs/tier2-exam-platform-m1-m5.spec.mjs) inzwischen verwendete Variante `paced` mit zwei Sekunden Lesepause bestand auf beiden Breiten. Dieser Nachlauf ersetzt das historische Ergebnis nicht.

## G · Bedienung

- **T1-F10-01.** Der erste Messwert für die Zeichenhöhe war 498 CSS-Pixel bei erwarteten mehr als 600. Das entspricht bei doppelter Pixeldichte der kleineren Fläche aus D. Die Messung von 498 Pixeln wiederholte sich im Kontrolllauf. Ob die Oberfläche zu klein bleibt, muss nach Abschluss des Layouts geprüft werden.
- **T2-F2-03.** Die API lieferte den erwarteten leeren Modellkatalog. Nach dem Klick wurde das Menü innerhalb von zehn Sekunden nicht sichtbar. Im Kontrolllauf bestand der unveränderte Test. Die Ursache des ersten Ausfalls ist offen. Den Öffnungszustand und den Hinweis bei leerem Katalog in der [Modellauswahl](../../components/model-picker.tsx) prüfen.

