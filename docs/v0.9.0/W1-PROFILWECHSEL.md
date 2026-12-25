# W1 · Was beim Kopieren eines Profils passiert

[Auftrag W1](../superpowers/plans/2026-12-22-lernarbeit-und-kompatibilitaet.md) · [Befunde A3](A3-KOMPATIBILITAET.md) · [Test](../../tests/upstream-profile-roundtrip.test.ts) · [Prozess je Prüfschritt](../../tests/helpers/upstream-profile.mjs)

**Die W1-Kontrollen bestätigen die Grenzen einer Profilkopie.** Im selben Referenzlauf prüft [W2](W2-EXPORT.md) zusätzlich den positiven Fall mit einem gezielt erzeugten Export. Echte Profile weiterhin getrennt halten.

**Lokaler Nachweis vom 23.12.2026.** Windows, Node 24.22.1, Fork `0e0a124e` mit lokalen W1-Tests, Original `0f4252e283bce5b37b1f91fe8e6f505287e307d5`. Sowohl mit den Originalpaketen aus A3 als auch mit frisch gebauten Originalplugins bestanden beide Tests. Ohne Referenz bestand der Erstimport und der zweite Test wurde ausdrücklich übersprungen. Die drei bestehenden Suiten M0-05, M0-06a und M0-06b bestanden mit 20/20 Tests. Typecheck erfolgreich. Lint meldete nur die bestehende Warnung in `tests/source-name-ui.test.tsx` Zeile 27. Keine vollständige Testsuite und keine UI-Abnahme.

## Reproduzieren

Im Fork mit installierten Abhängigkeiten aus der Repo-Wurzel ausführen. Für den ersten Test genügt der Fork. Ohne gesetztes `LH_W1_UPSTREAM` meldet der zweite Test `UNVERIFIED` und wird übersprungen.

```powershell
node --import tsx --test tests/upstream-profile-roundtrip.test.ts
```

Für den Referenzlauf eine vertrauenswürdige, separate Kopie des Originals verwenden. Der Test startet Code aus dem angegebenen Verzeichnis. Die folgende Vorbereitung ist für eine neue PowerShell im Fork mit bereits installierten Fork-Abhängigkeiten gedacht. Sie erstellt eine temporäre Referenzkopie und baut die Kernplugins beider Projekte. Die Referenzkopie bleibt für weitere Läufe erhalten.

```powershell
$ref = Join-Path $env:TEMP ("lh-reference-" + [guid]::NewGuid())
git clone --depth 1 --branch v0.9.3 https://github.com/amosblomqvist/learnharness.git $ref
if ($LASTEXITCODE -ne 0) { throw "Klonen fehlgeschlagen" }
if ((git -C $ref rev-parse HEAD) -ne "0f4252e283bce5b37b1f91fe8e6f505287e307d5") { throw "Falsche Referenz" }
Push-Location $ref
try {
    npm ci --ignore-scripts
    if ($LASTEXITCODE -ne 0) { throw "Installation fehlgeschlagen" }
    npm run plugins:setup
    if ($LASTEXITCODE -ne 0) { throw "Plugin-Setup fehlgeschlagen" }
    npm run plugins:build-core
    if ($LASTEXITCODE -ne 0) { throw "Plugin-Build fehlgeschlagen" }
} finally {
    Pop-Location
}
npm run plugins:setup
if ($LASTEXITCODE -ne 0) { throw "Fork-Plugin-Setup fehlgeschlagen" }
npm run plugins:build-core
if ($LASTEXITCODE -ne 0) { throw "Fork-Plugin-Build fehlgeschlagen" }
$env:LH_W1_UPSTREAM = $ref
node --import tsx --test tests/upstream-profile-roundtrip.test.ts
```

Bei gesetztem Pfad müssen beide Tests laufen und der vollständige SHA im Protokoll stehen. Eine falsche oder veränderte Referenz führt zum Fehler. Der Git-Abgleich erfasst keine ignorierten Buildprodukte. Bei unklarer Herkunft frisch bauen.

## Was die Tests vergleichen

Das [synthetische Profil](../../tests/fixtures/upstream-v0.9.3/) stammt aus dem A3-Versuch mit dem Original. Die Chat- und Graph-Stores erzeugten Unterricht und Übung, einen Bildbeitrag mit Snapshot und einen Graphknoten mit Bezug zur Nachricht. Die Originalplugins erstellten die manuelle Karte und die Notiz. Der Original-Settings-Store ergänzte Deutsch und Groq. Die versionierten Daten enthalten keine Anmeldedaten.

Jeder Schritt läuft in einem eigenen Node-Prozess. Vor dem ersten App-Import zeigen `LH_DATA_DIR` und `LH_AUTH_FILE` in ein neues temporäres Testverzeichnis. Nach dem Schließen des Stores werden nur Testkopien weitergegeben. Der Test kontrolliert IDs und Nachrichtenreihenfolge, Bild- und Notizprüfsummen, Graphbezug sowie Karteninhalt und Diktateinstellung.

| Kontrolle | Erwarteter Befund mit v0.9.3 |
|---|---|
| Erstimport und Neustart im Fork | Beide ursprünglichen Chats lesbar. Danach „Fork W1“ mit zwei Nachrichten und eine neue Sitzung „Fork only“. Deutsch bleibt erhalten, die Groq-Auswahl entfällt. |
| Kopie zurück zum Original | „Triangle A3“ mit einer Nachricht, „Fork only“ fehlt. Dieselbe Karte zeigt bereits „90 degrees (W1)“. Session Notes liest die unveränderte Notiz. |
| Im Original umbenennen und „Original only“ anlegen | Das Original liest seine Änderungen nach Neustart. Im Fork bleibt bei vorhandener SQLite-Datei der zuvor gespeicherte Stand maßgeblich. Die Migration meldet `skipped_target_exists`. |
| Reines SQLite-Profil | Im Fork eine Sitzung, im Original eine leere Liste. |

**W2 ist bestanden, wenn** die Originalanwendung aus einem gezielt erzeugten frischen Export den aktuellen Namen, beide Nachrichten, die neue Sitzung und die bearbeitete Karte liest. Die obigen Negativkontrollen bleiben für unkonvertierte Kopien bestehen. Eine fehlende Anzeige allein beweist keine Löschung der Quelldaten.
