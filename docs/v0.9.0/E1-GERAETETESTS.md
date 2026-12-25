# E1 · Wiederholbare Geräteprüfungen

Stand 23.12.2026 auf develop/v0.9.0, Basis 0e0a124e mit lokalen Änderungen. [Ausgangsbefund A4](A4-PRODUKTPRUEFUNG.md). Die Tests verwenden synthetische Daten und einen lokalen Testanbieter. Eine Freigabe auf einem echten iPad oder in der installierten Desktop-App steht aus.

## Wiederholen

Im Projektverzeichnis unter PowerShell mit laufendem Docker Desktop ausführen.

```powershell
./tests/e2e/run-docker-e2e.ps1 -BuildImage -E2EArgs @('--build-app','--tier1','--tier2','--tier3','--tier4')
```

Der [Runner](../../tests/e2e/run-docker-e2e.sh) prüft beim App-Build vor WebKit mit der echten SQLite-Migration die [Testdaten](../../tests/e2e/check-profile.mjs). Die Bild-ID und beide Verweise entsprechen dem SHA-256 der dekodierten PNG-Bytes. Mit der alten ID schlug der Import mit invalid_digest fehl. Mit der korrigierten ID gelingt er. Eine Kopie mit verändertem Bild muss weiter an invalid_digest scheitern. Die Browser verwenden den durch scripts/build-server.mjs paketierten Server mit Kernplugins, Loader und Shiki.

## Neustart und Abbruch

Für die separate Prüfung unter Windows nach dem Produktionsbuild in einer neuen PowerShell ausführen.

```powershell
node scripts/build-server.mjs
$env:LH_REPO_DIR = "$PWD"
node tests/e2e/check-restart.mjs
```

Der [Neustarttest](../../tests/e2e/check-restart.mjs) erzeugt ein eigenes Testprofil. Der [Controller](../../tests/e2e/harness/server-controller.mjs) sendet unter Windows die Electron-Nachricht lh:shutdown. Unter Unix nutzt er SIGTERM. Er wartet auf das tatsächliche Prozessende und meldet einen erzwungenen Stopp beim Neustart als Fehler.

Auf dem Windows-Host und in einer isolierten Windows Sandbox ohne Netzwerk bestanden beide Prüfungen. Die VM verwendete eine lokale Kopie des Standalone-Pakets, Node, die Testdaten und den Controller. Nach regulärem Neustart waren die Nachricht und dieselben PNG-Bytes per API abrufbar. Nach anschließendem Prozessabbruch verweigerte der Server den Start mit PROFILE_LOCKED. Die Sperrdatei blieb bytegleich. Das synthetische Absturzprofil bleibt zur Diagnose liegen. Keine Sperre löschen oder umgehen.

## WebKit

Der [Navigationstest](../../tests/e2e/specs/tier2-exam-platform-m1-m5.spec.mjs) prüft bei 820 und 507 Pixeln die Startseite, Dashboard, Prüfungen, Gedächtnis und Aktivität. Der schnelle Durchlauf wechselt nach dem Laden und den Layoutprüfungen weiter. Die zweite Variante verwendet zwei Sekunden Lesezeit je Seite. Die Prüfung auf JavaScript-Fehler bleibt in beiden Varianten aktiv.

Im schnellen Windows-Lauf meldete WebKit beim erneuten Aufruf der Startseite unmittelbar nach dem Login Zugriffsfehler für models, subscriptions, activity, themes und plugins. Die Aufzeichnung enthält für diese Endpunkte HTTP 200. Der zeitliche Zusammenhang mit der Navigation ist ein Hinweis, die Ursache bleibt offen. Bei beiden Breiten bestanden Überlauf-, Menü- und Touch-Prüfungen. Über die Vollständigkeit der angezeigten Daten sagen sie nichts aus. Die langsame Variante bestand. Abgebrochene Ereignisstreams beim Verlassen einer Seite werden getrennt protokolliert.

## Ergebnisse

Docker mit Node 26.15.1 und WebKit führte alle 157 Fälle aus. 114 bestanden, 43 scheiterten. Der Windows-Lauf verwendete das lokale Serverpaket und WebKit. Dort bestanden 5 von 12 Fällen im ersten Durchlauf. In den Wiederholungen mit mehr Zeit bestanden die drei erneut geprüften F11-Fälle und alle drei T4-Fälle. Für F11-03 wartet der Test vor der Messung auf das mobile Menü.

| Fall | Docker-Gesamtlauf | Ergänzende Prüfungen |
|---|---|---|
| T1-F11-01, 02, 03, 05 | Bestanden | Windows bestanden |
| T1-F11-04 | Zeitlimit beim Größenwechsel | Docker verlor die Seite im Nachlauf. Windows bestanden |
| T2-EXAM-03 schnell | Zugriffsfehler | Auch im Nachlauf und unter Windows |
| T2-EXAM-03 langsam | Netzwerkruhe auf /exams nach 30 s ausgeblieben | Windows bestand mit Netzwerkruhe. Die endgültige Variante mit Lesepause bestand im Docker-Nachlauf |
| T2-F7-05 | Bestanden | Windows bestanden |
| T3-14 | PNG-Vergleich | Windows bestanden |
| T4-01 | Zeitlimit | Docker-Nachlauf scheiterte am PNG-Vergleich vor dem Neustart. Windows bestand einschließlich Neustart |
| T4-04 | Zeitlimit | Im Docker-Nachlauf auch nach 180 s beim Größenwechsel. Windows bestanden |
| T4-08 | PNG-Vergleich | Windows bestanden |

Der Docker-Nachlauf nutzte dasselbe Serverpaket mit höherem Zeitlimit für sieben Fälle. Nur die langsame Navigation bestand. Die Lesepause ersetzt das Warten auf vollständige Netzwerkruhe, das bei laufenden Hintergrundanfragen keine verlässliche Benutzeraktion abbildet. Bei schnellem Wechsel in Split View meldete WebKit auf dem Weg zu Dashboard oder Prüfungen Fehler für /exams und beim Wechsel zu Aktivität für /chat/new, jeweils mit RSC-Parameter. Alle zehn Layoutprüfungen bestanden. Sichtbare Auswirkungen auf die Lerninhalte und die Ursache sind offen. Der Fehlercheck bleibt aktiv.

Bei T3-14, T4-01 und T4-08 zeigten die PNG-Paare im Docker-Nachlauf unterschiedliche Höhen. Der dekodierte Inhalt von 1640 × 996 Pixeln war mit je 561 Hintergrundzeilen oben und unten exakt identisch mit dem Bild von 1640 × 2118 Pixeln. In diesen Aufzeichnungen blieb die Zeichnung erhalten. Warum sich die Höhe ändert, ist offen. Die unveränderte Bildprüfung bleibt rot.

T4-01 und T4-04 trennen Metadaten über das Werkzeug submit_session_metadata ab. Pro geprüftem Schritt muss genau eine Tutor-Anfrage übrig bleiben. Die Bildprüfung bezieht sich auf diese Anfrage.

## Einzelbefunde im Docker-Gesamtlauf

Die [Fehleranalyse](E1-FEHLERANALYSE.md) ordnet alle 43 Fälle nach Ursache und Prüfbedarf ein.

Die Werte stammen aus den jeweiligen Assertions. Ein abweichender Aufrufzähler allein belegt keine doppelte Tutorantwort.

| Fall | Erste fehlgeschlagene Prüfung |
|---|---|
| T1-F9-01 | Erwartet 1, erhalten 0 |
| T1-F9-02 | Erwarteter PDF-Text fehlt im ausgewerteten Aufruf |
| T1-F9-04 | Erwartet 1, erhalten 0 |
| T1-F9-05 | Erwartet 1, erhalten 0 |
| T1-F10-01 | Erwartet > 600, erhalten 498 |
| T1-F10-04 | PNG-Vergleich fehlgeschlagen |
| T1-F11-04 | Zeitlimit von 60 s erreicht |
| T1-F6-03 | Erwartet 0, erhalten 1 |
| T1-F6-04 | Erwartet 0, erhalten 1 |
| T1-F7-03 | Erwartet 1, erhalten 2 |
| T1-F7-04 | Erwartet 1, erhalten 2 |
| T1-F7-05 | Erwartet 1, erhalten 2 |
| T1-F2-04 | Erwartet >= 1, erhalten 0 |
| T2-F9-04 | Erwartet 2, erhalten 0 |
| T2-F9-05 | Erwartet 1, erhalten 0 |
| T2-F10-04 | PNG-Vergleich fehlgeschlagen |
| T2-F10-05 | PNG-Vergleich fehlgeschlagen |
| T2-F11-03 | Zeitlimit von 60 s erreicht |
| T2-F11-04 | Wide Equation / Energy nicht sichtbar |
| T2-F12-04 | Zeitlimit von 60 s erreicht |
| T2-EXAM-02 | Erwartet 201, erhalten 400 |
| T2-EXAM-03 fast | WebKit-Zugriffsfehler beim schnellen Wechsel |
| T2-EXAM-03 settled | 30 s ohne Netzwerkruhe auf /exams |
| T2-F7-01 | Erwartet 1, erhalten 2 |
| T2-F7-02 | Bedingung nach 20 s nicht erreicht |
| T2-F7-03 | Erwartet 1, erhalten 2 |
| T2-F7-04 | Erwartet 1, erhalten 2 |
| T2-F2-03 | Modellauswahl nicht sichtbar |
| T2-F2-05 | Erwartet 2, erhalten 4 |
| T3-03 | Erwartet 1, erhalten 2 |
| T3-06 | Erwartet 0, erhalten 1 |
| T3-07 | Erwartet 0, erhalten 1 |
| T3-08 | Erwartet 0, erhalten 1 |
| T3-09 | Erwartet 1, erhalten 2 |
| T3-11 | Erwartet 2, erhalten 0 |
| T3-13 | Zeitlimit von 60 s erreicht |
| T3-14 | PNG-Vergleich fehlgeschlagen |
| T3-15 | Erwarteter PDF-Text fehlt im ausgewerteten Aufruf |
| T4-01 | Zeitlimit von 180 s erreicht |
| T4-02 | Erwartet 0, erhalten 1 |
| T4-03 | Zeitlimit von 60 s erreicht |
| T4-04 | Zeitlimit von 60 s erreicht |
| T4-08 | PNG-Vergleich fehlgeschlagen |
