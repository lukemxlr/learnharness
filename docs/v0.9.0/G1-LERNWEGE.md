# G1 · Freies Lernen und geplante Lektion

## Nachprüfung der vier Entwurfsverluste am 24.12.2026

Die folgenden Änderungen betreffen den lokalen Stand nach P2. Der Bericht vom 23.12. weiter unten hält die ursprünglichen Fehler fest.

| Befund | Änderung | Gegenprobe |
|---|---|---|
| Hauptfeld nach Offline-Dialog leer | Electron hält das bisherige Remote-Fenster während der Wiederverbindung verborgen. Der lokale Dialog hat weiterhin ein eigenes Fenster und einen eigenen Preload. | Zweimal Server stoppen, offline neu laden, denselben Server starten und Reconnect wählen. Nach Öffnen derselben Sitzung stand der vorher eingetippte Text beide Male im Feld. Change Server URL schloss den bisherigen Tab. |
| Nebenfrage nach Neuladen leer | Gesonderter privater Entwurf je Nebenfrage und Chat | In freier Sitzung und Lektion dieselbe Nebenfrage erneut öffnen. Der Text steht wieder im Nebenfeld und bleibt vom Hauptfeld getrennt. |
| Antwort vor der Abgabe verloren | Bestätigte Eingaben der eingebauten Aufgabenfelder werden zur jeweiligen Frage gespeichert. | Freitext eingeben, neu laden und den Inhalt vor der Abgabe vergleichen. Ein zweiter Browser hat ein leeres Antwortfeld. |
| PNG-Vorschau verloren | Die Aufgabe stellt bereits hochgeladene Bildverweise wieder her. Beim Lesen prüft die App Typ, Kennung, Dateiname, Größe und URL. | Zeichnung anhängen, neu laden, genau eine Vorschau prüfen. Im zweiten Browser ist vor der Abgabe keine Vorschau vorhanden. |

Es gelten die [E2-Grenzen](E2-ENTWUERFE.md) für Tab, Anmeldung, Profil, Chat, Abmeldung und eine Stunde ab Bearbeitung. Im Entwurf werden keine Bildbytes dupliziert. Für die Anzeige muss der hochgeladene Anhang auf dem Server weiter verfügbar sein. Keine geräteübergreifende Synchronisation ungesendeter Eingaben. Ausstehende Uploads, Zwischenstände einer laufenden Aufnahme und das Schließen der App sind nicht abgedeckt.

**Testumgebungen.** Der Windows-Nachlauf nutzte die neu paketierte, entpackte Electron-App in einer neuen Windows Sandbox ohne Netzwerk und gemeinsame Zwischenablage. Als Gegenstelle diente der vorhandene G1-Server mit der bisherigen Hauptfeldspeicherung. Dadurch wurde der Fensterwechsel separat geprüft. Der neue Webcode wurde mit dem Produktionsbuild im Docker-Container getestet. Physisches iPad und erneute NSIS-Installation bleiben ungeprüft.

**Prüfergebnis.** 234/234 lokale Tests. Die ersten Regressionstests für die Ablage und das erhaltene Fenster scheiterten vor den Änderungen und bestanden danach. TypeScript, gezieltes ESLint, Syntaxprüfung der Electron-Hauptdatei und Diff-Prüfung bestanden. Mit dem alten lokalen Playwright 1.46.1 scheiterte T1-F11-04 beim Größenwechsel auch einzeln. Mit der vorgesehenen Version 1.56.1 und WebKit 26 bestanden auf demselben Server alle sieben Fälle in 6,4 Minuten. T1-F10-04, T1-F10-05, T1-F11-04, T3-14 und drei E2-Fälle decken auch das bewusste Leeren der Nebenfrage, Entfernen und erneute Anhängen des PNG, tatsächliches Laden der Vorschau und Versand mit genau einem Bild ab.

## Ausgangsbefunde vom 23.12.2026

23.12.2026 · [Plan](../superpowers/plans/2026-12-22-lernarbeit-und-kompatibilitaet.md) · [A4](A4-PRODUKTPRUEFUNG.md) · [Gerätecheckliste](../../tests/e2e/MANUAL_IPAD_AND_WINDOWS_CHECKLIST.md)

**Teilabnahme.** Basis `0e0a124e` mit lokalen Änderungen einschließlich P2, Paketversion 0.9.0-beta.1. Produktionsbuild, TypeScript und NSIS-Paketierung erfolgreich. Synthetische Konten und lokaler Testanbieter, keine produktiven Profile. Kein Zugriff auf ein physisches iPad. Die manuelle Freigabe bleibt offen.

## Ablauf ohne direkte Chatadresse

1. Über Learn eine freie Sitzung starten und „G1 atom question“ senden. Die Antwort abwarten. Das Testziel „G1 Chemistry“ mit einem Abschnitt „Redox“ über die API anlegen. In WebKit geschah das nach der freien Sitzung, in der Windows-App war das Ziel beim erfolgreichen Durchlauf schon vorhanden.
2. Unter Study Plans „Learn Topic: Redox“ wählen, „G1 redox control“ senden und die letzte Antwort vergleichen. Einen zweiten Text ungesendet stehen lassen. Jeweils die Nebenfrage öffnen, Text eintippen, schließen, wieder öffnen und neu laden.
3. Über Today → Continue Learning fortsetzen. In der Seitenleiste zur freien Sitzung und zurück zu „Chemistry: Redox“ wechseln. Über Study Plans → Open Study Plan → Continue Learning erneut öffnen. Erwartet sind dieselbe ID, dieselbe letzte Antwort genau einmal und der jeweilige Hauptentwurf.
4. Im Ziel Redox → More study options → Check Without Hints wählen. Danach im Ziel Start fresh wählen. Beide Einstiege müssen eigene IDs ohne die bisherige Antwort oder deren Entwurf ergeben. Ziel, Knoten und Lernmodus über den gespeicherten Verlauf nachprüfen.

## Installierte Windows-App

Windows Sandbox 10.0.26100.10248, Netzwerk und gemeinsame Zwischenablage abgeschaltet. NSIS-Installation im Benutzerprofil der VM, Electron 44.9.3 mit Chromium 152.0.7977.167. Die installierte App meldete 0.9.0-beta.1 und Remote-Modus. Der Server lief aus den installierten Ressourcen mit Node 24.22.1 auf Loopback in der VM. Die Prüfung automatisierte die echte App. WebKit lief separat mit einem eigenen Testkonto.

Installer SHA-256 `5819dc12f8f894f95d5ddcf3191e74477974acc3f03b29df4571fdc1094f8af4`.

| Einstieg | Ergebnis |
|---|---|
| Learn | `chat_my0bpjuj_ddf32cfc`, kein Ziel |
| Heute, Seitenleiste, Ziel | `chat_my0bpsdk_a7743538`, letzte Antwort genau einmal, Hauptentwurf erhalten, kein horizontaler Überlauf bei den Messungen |
| Check Without Hints | `chat_my0bq963_fc39dd03`, Modus `blind_retest` |
| Start fresh | `chat_my0bqdxw_1f610564`, Modus `teach` |

Die drei geplanten Sitzungen gehörten zu `goal_my0bnmjp_2ccddf`, Knoten `node_1`. Ein regulärer Serverneustart mit anschließendem Neuladen erhielt die Lektion samt Hauptentwurf. Die Nebenfrage blieb bei beiden Lernwegen nach Schließen und Wiederöffnen erhalten, nach Neuladen war sie leer.

**Testaufbau.** Der erste Versuch traf den ausgeblendeten Menüknopf der schon offenen Seitenleiste. Die Wiederholung über die sichtbaren Einträge bestand. Bei einem späteren Zwischenablagetest schrieb der Treiber direkt nach Klick auf Learn noch in den alten Editor. Nach Warten auf die neue Seite bestand der Versuch. Eine doppelte Nachricht wurde dabei nicht gesendet.

### Verbindungsabbruch und Zwischenablage

**Reproduzierbarer Verlust beim Wiederverbinden.** Im Hauptfeld Text eingeben, im selben Fenster neu laden und den wiederhergestellten Text prüfen. Dann Server stoppen, offline neu laden, auf den Verbindungsdialog warten, Server auf derselben Adresse starten, Reconnect wählen und die Lektion über die Seitenleiste öffnen. Der Verlauf samt letzter Antwort ist wieder da, der Entwurf fehlt. Im ersten Versuch und mit dem separat eingetippten Text „Reconnect proof 31“ gleiches Ergebnis. Ein normaler Serverneustart ohne Offline-Navigation erhielt den Entwurf.

Der [Fensterwechsel](../../electron/main.cjs) schließt in `openSetupWindow` das bisherige Fenster. `openRemoteWindow` erzeugt ein neues. Die [Entwurfsablage](../../components/composer-draft.ts) ist auf den aktuellen Tab beschränkt. Der Befund betrifft damit die Desktop-Wiederverbindung. Eine geräteübergreifende Speicherung oder längere Aufbewahrung wurde nicht eingeführt.

| Checkliste | Ergebnis in der VM |
|---|---|
| B.1 und B.2 | Installiert, ungültige Adresse mit sichtbarer Fehlermeldung abgelehnt, gültige Adresse mit Login geöffnet |
| B.3 | Offline-Dialog, Reconnect und Change Server URL bis zum editierbaren Eingabefeld geprüft. Textverlust siehe oben. |
| B.4 | Remote-Bridge ohne lokale Ordnerauswahl und lokale OAuth-Methoden. Keine vollständige Sichtprüfung aller Einstellungsseiten. |
| B.5 | Kein isolierter Update-Feed eingerichtet. Ungeprüft. |
| B.6 | Strg+V mit echtem Text und einem programmgesteuerten Bildschirmausschnitt aus der VM. Freitext und Multiple-Choice-Begründung zeigten jeweils erst Text ohne Bild, dann Text und eine Vorschau. Freitext und Vorschau waren nach Neuladen leer. Win+Shift+S selbst ungeprüft. |

Die Sandbox wurde nach dem Test beendet.

## Windows-WebKit 18.0 mit Touch-Simulation und zweitem Browserkontext

820 × 1180, 507 × 1180 und 1180 × 820 CSS-Pixel, zweiter Kontext 1440 × 900. Der Testtreiber nutzte Playwright 1.46.1 direkt. Die Beobachtungen stammen aus einzelnen Schritten, kein vollständiger Playwright-Suitenlauf.

| Einstieg | Beobachtung |
|---|---|
| Learn | `chat_my0b4pjs_c6062c08`, kein Ziel, je eine Nachricht und Antwort |
| Heute, Seitenleiste, Ziel | `chat_my0b5cf6_6389959e`, identische letzte Antwort, genau ein Kontrolltext und eine zugehörige Antwort, kein horizontaler Überlauf bei den Messungen |
| Check Without Hints | `chat_my0b7nsb_0bddfba0`, Modus `blind_retest` |
| Start fresh | `chat_my0b83cy_220fa872`, Modus `teach` |

Alle drei geplanten Sitzungen gehörten zu `goal_my0b50mo_722c3f`, Knoten `node_1`. Nach Serverneustart unverändert. Beim Wechsel zum Touch-Kontext während der laufenden Antwort fehlte der letzte Abschnitt noch. Beide Kontexte erreichten 25/25 Abschnitte mit genau einer Tutoranforderung.

## Was bleibt erhalten?

| Feld | Vor Versand und beim Wechsel | Nach Neuladen bzw. Neustart |
|---|---|---|
| Haupttext | In beiden Lernwegen lokal, zweiter Kontext leer. Rückkehr zur jeweiligen Sitzung stellt deren eigenen Text bereit. | Nach Neuladen vorhanden. Der geplante Entwurf blieb auch über Serverneustart, Größenwechsel und laufende Antwort hinweg lokal. |
| Nebenfrage | Nach Schließen und Wiederöffnen im selben Chat vorhanden | In beiden Lernwegen nach Neuladen leer |
| Antwort einer offenen Freitextaufgabe | Beim Verkleinern auf 507 Pixel erhalten, im zweiten Kontext leer | Nach Neuladen vor dem Anhängen und erneut mit angehängtem PNG leer |
| Zeichnung | Simulierte Stifteingabe in der geplanten Lektion | Nach Neuladen bei gleicher Größe identisches Canvas-PNG, auch nach zuvor gewähltem „Add to answer“ |
| PNG-Vorschau | Lokal ein Bild, zweiter Kontext keines | Nach Neuladen null Bilder im Antwortfeld. Zeichnung erneut geöffnet und angehängt. |
| Gesendete Antwort mit Bild | Testanbieter meldete ein Bild bei einem Tutoraufruf. Beide Kontexte zeigten die Bestätigung. | Nach Serverneustart und Neuladen in beiden Kontexten ein Bild und Bestätigung sichtbar |

**Wiederholung.** Das erneute automatisierte Befüllen des bereits gefüllten Hauptfelds hängte denselben Text an. Nach explizitem Auswählen, Löschen und Tippen per Tastatur blieb genau ein Text nach Neuladen und Sitzungswechsel. Keine doppelte Sendung beobachtet. Eine erste Auswertung nahm fälschlich ein Lernziel bei freiem Lernen an. Die korrigierte Prüfung bestätigte das fehlende Ziel und alle drei geplanten Zuordnungen.

**Folgerung für 05 und 06.** Bei einer Unterbrechung müssen Lernende die Nebenfrage und die Freitextantwort erneut eingeben und die erhaltene Skizze erneut anhängen. Die Zusage von E2 gilt für das Hauptfeld. Eine Wiederherstellung weiterer Felder ist damit nicht zugesagt. Für 07 trat in den geprüften Einstiegen keine Fehlzuordnung auf.

## Offene Geräteabnahme

Alle physischen Safari-Punkte A.1–A.8 bleiben ungeprüft. Die beiden Lernwege oben mit demselben isolierten Konto in der Windows-App und auf dem echten iPad wiederholen. Dabei sichere Bildschirmränder, Pencil mit Handballen und Druck, Bildschirm- und Hardwaretastatur, Diktat mit Unterbrechung, Fotos und Dateien, Split View, Hintergrundwechsel und Touch-Bedienung der Nebenfrage prüfen. Vor und nach Wechsel während einer Antwort die letzte Nachricht, Entwurfsfelder und Bildzahl vergleichen. Die Tests auf dem Windows-Host und in der VM sind getrennte Läufe. Der Wechsel zwischen Geräten wurde nur mit zwei WebKit-Kontexten simuliert.

## Automatisierte Kontrolle

Node 24.22.1, 12/12 aus dem vorgesehenen G1-Befehl. Weitere 146/146 mit Testmodus für Diktat, Nebenfragen, Übergabe und Electron. Diese Tests ersetzen keine Mikrofonaufnahme.

```powershell
node --import tsx --test tests/m2-a04-session-resume.test.ts tests/ipad-webkit-ui.test.tsx
$env:NODE_ENV = 'test'
$files = Get-ChildItem tests -File | Where-Object { $_.Name -match '^(dictation-|live-stream-handoff|side-chat|electron-remote).*test\.tsx?$' }
node --import tsx --test --test-concurrency=2 @($files.FullName)
```
