# W2 · Aktuellen Stand für LearnHarness v0.9.3 exportieren

Für den geführten Wechsel in der App gilt die [W3-Anleitung](W3-PROFILWECHSEL.md). Die folgenden Angaben beschreiben die darunterliegende W2-Schnittstelle.

23.12.2026 · [Umsetzungsplan](../superpowers/plans/2026-12-22-lernarbeit-und-kompatibilitaet.md) · [W1 und Referenzumgebung](W1-PROFILWECHSEL.md) · [Servermodul](../../src/server/upstream-transfer.ts)

**Stand.** W2 ist ein lokaler serverseitiger Export mit Vorschau. Die Bedienoberfläche, ein geführter Rückimport und das Zusammenführen bestehender Profile gehören zu späteren Entscheidungen. Es gibt noch keine allgemeine Freigabe für Nutzerprofile.

## Was im Ziel ankommt

| Bestandteil | Inhalt und Grenzen |
|---|---|
| `profile/` | Nur dieser Unterordner ist für das Original bestimmt. Chats werden aus dem aktuellen SQLite-Stand als JSON v2 erzeugt. Alte Profil-JSONs werden ignoriert. Geprüft sind Unterricht, Übung, Reihenfolge und IDs, eingebettetes PNG mit Snapshot, Graphbezug, die geänderte Lernkarte und Session Notes. |
| `profile/settings.json` | Bei vorhandenen Einstellungen werden Sprache des Diktats, automatische Updates, Erscheinungsbild und Graph-Einstellungen für das v1-Format ausgewählt. Im Referenzfall ist Deutsch erhalten. Die bereits beim Erstimport verlorene Groq-Auswahl lässt sich nicht rekonstruieren. Anbieter erneut anmelden und Einstellungen prüfen. |
| `profile/core-plugin-data/` | Daten bekannter Kernplugins in unterstützten Dateiformaten. Der Test öffnet die Karte und die Notiz mit den Originalplugins. Für weitere Plugin-Funktionen gilt weiterhin der [A3-Prüfumfang](A3-KOMPATIBILITAET.md). Keine Installation von Community-Plugins oder Übertragung ihrer privaten Verzeichnisse. |
| `.backups/` | Separates Fork-Backup V2 samt Metadaten. Das Original besitzt keinen passenden Speicher für Fork-Anhänge. Der Export entfernt diese Verweise aus den Hauptnachrichten der Originalkopie. Der Fork behält im Archiv die vollständigen Nachrichten mit Referenzen, Anhänge, Bibliothek, Lernziele, Prüfungen, Belege und zusätzliche Einstellungen. |
| `transfer.json` | Versionen, Revisionswert, Archiv-ID, Hinweise und Einträge je Objekt bzw. Datei. `usable` bezeichnet direkt kopierte Daten, `converted` eine Anpassung und `archived` ausschließlich im Fork-Backup gesicherte Daten. Blockierende Fehler brechen den Vorgang ab. |

Der Ordner enthält private Lerninhalte und ist nicht verschlüsselt. Anmeldedateien, Plugin-Zugangsdaten nach der Speicherkonvention und installierter Plugin-Code gehören nicht in das Paket. Benutzertexte, Notizen und Lernmaterialien werden nicht inhaltlich anonymisiert. Externe Dateipfade des Graphen können am Ziel ungültig sein.

## Einbindung für W3

1. `previewUpstreamTransfer(dataDir)` erzeugt einen temporären, geprüften Stand. Den Bericht mit Einschränkungen vor der Bestätigung anzeigen. Die Vorschau erzeugt kein bleibendes Ziel und rotierte im Test keine Backups im Quellprofil.
2. `exportUpstreamTransfer(dataDir, destination, preview.revision, signal)` erwartet einen noch nicht vorhandenen Ordner unter einem bestehenden Verzeichnis außerhalb der Quelle. Alle Pfade sind serverseitig. W3 muss ihre Auswahl auf erlaubte Orte beschränken.
3. Beide Aufrufe sind synchron und benötigen temporären Speicher für Datenbank, Dateien, konvertiertes Profil und Archiv. Für große Profile außerhalb des interaktiven Anfragepfads ausführen. Abbruch wird an den Prüfgrenzen vor Arbeit und Veröffentlichung kontrolliert. Kopieren und Komprimieren sind nicht mitten im einzelnen Arbeitsschritt unterbrechbar.
4. Bei einer Änderung erneut Vorschau und Bestätigung einholen. Die Quelle wird über den lesenden V2-Snapshot samt WAL und Dateivergleich abgesichert. Das Ergebnis wird erst nach Prüfungen im selben Dateisystem umbenannt. Ein Prozessabsturz kann ein temporäres Arbeitsverzeichnis hinterlassen.
5. Für die spätere Rückkehr den aktuellen Originalstand einlesen. Das V2-Archiv separat wiederherstellen und Fork-Zusatzdaten per ID zuordnen. Ein Ersetzen des weiterbearbeiteten Profils durch den alten Archivstand würde neuere Arbeit verwerfen.

## Reproduktion

**Lokales Ergebnis vom 23.12.2026.** Windows, Node 24.22.1, Basis `0e0a124e` mit lokalen Änderungen. 26 von 26 ausgewählten Tests bestanden, keiner übersprungen. Die vier W2-Tests bestanden auch nach der abschließenden Bereinigung der temporären Profilregistrierung. Typecheck und Lint erfolgreich, eine bestehende Warnung in `tests/source-name-ui.test.tsx` Zeile 27. Die gesamte Testsuite wurde nicht ausgeführt.

Die [W1-Anleitung](W1-PROFILWECHSEL.md) richtet die Originalkopie ein. Mit gesetztem `LH_W1_UPSTREAM` in der Fork-Wurzel ausführen.

```powershell
$env:NODE_ENV = 'test'
node --import tsx --test --test-concurrency=2 tests/upstream-transfer.test.ts tests/upstream-profile-roundtrip.test.ts tests/m0-05-sqlite-migrate-legacy.test.ts tests/m0-06a-sqlite-backup-replace.test.ts tests/m0-06b-sqlite-merge-and-local-migrate.test.ts
```

- Der [Referenztest](../../tests/upstream-profile-roundtrip.test.ts) öffnet das erzeugte Profil zweimal mit den echten Stores und Plugins des Originals bei `0f4252e283bce5b37b1f91fe8e6f505287e307d5`. Der Name „Fork W1“, zwei Nachrichten, „Fork only“ und die bearbeitete Karte müssen sichtbar sein. Die unkonvertierten Kontrollkopien aus W1 bleiben veraltet bzw. leer.
- Der [W2-Test](../../tests/upstream-transfer.test.ts) stellt das Archiv in einem neuen Fork-Profil wieder her und vergleicht unter anderem IDs, Nachrichten, Dateiinhalt und eine unbekannte Einstellung. Er prüft Abbruch, Konflikte, defekte Verweise, fehlende Dateien, aktive Arbeit, eingebettete Zugangsdaten in der Konfiguration und unveränderte Quell- und Zielbestände.
- Diese Tests verwenden synthetische Daten. Es gab keinen Test mit produktiven Profilen, echten Anbieteranmeldungen, einer installierten Desktop-App oder Safari.
