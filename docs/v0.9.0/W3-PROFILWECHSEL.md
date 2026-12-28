# W3 · Zwischen Fork und LearnHarness v0.9.3 wechseln

**Jeder Wechsel erstellt ein neues Profil auf dem Rechner, auf dem der Fork läuft.** Das gilt auch bei Bedienung auf dem iPad. Das aktuell geöffnete Profil bleibt aktiv, bis du die Zielanwendung mit dem neuen Ordner startest. Es gibt keine laufende Synchronisation.

## Vom Fork zum Original

1. Beende laufende Tutorantworten und schließe die Zielanwendung. Öffne im Fork **Settings → General → Switch LearnHarness profiles**.
2. Wähle **Export to original v0.9.3**. Gib einen neuen Namen wie `chemie` ein. Er darf 1 bis 40 Kleinbuchstaben, Ziffern, Bindestriche und Unterstriche enthalten und muss mit einem Buchstaben oder einer Ziffer beginnen.
3. Wähle **Preview transfer**. Prüfe Quelle, Ziel und Versionen. Öffne die Gruppen **usable** (direkt übernommen), **converted** (umgewandelt) und **archived** (separat gesichert). **Cancel** verwirft die Vorschau.
4. Wähle **Create new profile**. Notiere Exportname und die angezeigten Pfade. Bewahre den ganzen Exportordner einschließlich `.backups` und `transfer.json` auf. Er enthält persönliche Lerninhalte und ist nicht verschlüsselt.
5. Starte das Original mit dem angezeigten Ziel. Öffne einen bekannten Chat und prüfe die letzte Nachricht. Änderungen im Original werden erst beim Rückwechsel in ein weiteres Fork-Profil übernommen.

## Wieder zum Fork

1. Beende das Original. Starte den Fork mit dem Profil, aus dem du exportiert hast. Öffne denselben Dialog und wähle **Return from an export**.
2. Gib unter **Previous export name** beispielsweise `chemie` ein. Wähle einen neuen Namen wie `chemie-zurueck` und prüfe die Vorschau.
3. Bestätige erst nach Prüfung der Warnungen. Der aktuelle Verlauf aus dem Original hat Vorrang. Alte Nachrichten werden nicht darübergeschrieben. Fehlt ein Chat im Original, bleibt er nur im ursprünglichen Archiv. Lernziele, Prüfungen und Kompetenzbelege stammen aus dem Archiv. Anhänge werden über Chat- und Nachrichten-ID wieder zugeordnet.
4. Beende den Fork und starte ihn mit dem neuen Ziel. Prüfe die letzte Änderung aus dem Original und einen Lernbeleg. Bei Problemen kannst du das bisherige Profil wieder starten. Die bisherigen Ordner bleiben bestehen.

## Erstimport ohne früheren Export

Beende das Original. Setze vor dem Start des Forks auf dem Server `LH_UPSTREAM_PROFILE` auf den absoluten Pfad zum **data**-Ordner des Originals. Wähle **Import original only**. Über den Browser können keine beliebigen Serverpfade ausgewählt werden. Ohne Begleitarchiv fehlen frühere Fork-Zusatzdaten. Verwende diesen Weg nur für einen eigenständigen Import.

## Ziel starten

Die Desktop-App muss vollständig beendet sein. Ergänze den Start der installierten Zielanwendung um das im Dialog angezeigte Argument `--user-data-dir="…"`. Es bezeichnet den **übergeordneten Profilordner**. Für einen separat betriebenen Server verwende dagegen den angezeigten **data**-Pfad als `LH_DATA_DIR`. Beispiel für eine bereits gebaute Installation in einer neuen PowerShell im Projektverzeichnis der Zielversion:

```powershell
$env:LH_DATA_DIR = Read-Host "Angezeigter absoluter data-Pfad"
if (-not (Test-Path -LiteralPath $env:LH_DATA_DIR -PathType Container)) { throw "Zielordner fehlt" }
$env:LH_AUTH_FILE = Join-Path (Split-Path -Parent $env:LH_DATA_DIR) "auth.json"
npm run start
```

Melde dich bei Bedarf neu an. Der Wechsel überträgt keine Anbieteranmeldungen. Prüfe insbesondere das Diktat. Die Groq-Auswahl des Originals kann im Fork nicht angewendet werden. Einstellungen aus dem Original liegen zusätzlich als `original-settings.json` neben dem neuen Datenordner, sofern eine Einstellungsdatei vorlag. Session Notes zu übernommenen Lehr- und Übungssitzungen bleiben im Fork nutzbar (verwaiste oder nicht lesbare Dateien bleiben archiviert erhalten). Community-Plugins und ihre privaten Daten sind ausgeschlossen.

## Bei einer Fehlermeldung

- **Ziel belegt.** Einen anderen Namen wählen. Ein wiederholter Import erzeugt eine unabhängige Kopie.
- **Quelle geändert.** Andere Schreibvorgänge beenden und die Vorschau erneuern.
- **Archiv fehlt oder wurde verändert.** Den vollständigen ursprünglichen Export und dessen Namen prüfen. Die Rückkehr wird abgebrochen, damit Zusatzdaten nicht unbemerkt fehlen.

## Technischer Nachweis

Am 23.12.2026 bestanden lokal alle 28 ausgewählten Tests zu Migration, Sicherung und Profilwechsel sowie der WebKit-Test mit Serverneustart. Der Produktionsbuild und ESLint für die geprüften Dateien liefen fehlerfrei durch.

Die [W2-Schnittstelle](W2-EXPORT.md) verwendet für den geführten Export `data/` anstelle des direkten W2-Unterordners `profile/`. Der [Server](../../src/server/profile-switch.ts) legt Ziele neben dem aktiven Datenordner unter `.lh-transfers-<Kennung>` an. Die Kennung hängt vom absoluten Quellpfad ab. Bei einem Serverumzug wird ein früherer Export nicht automatisch wiedergefunden. Der Server benötigt Schreibrechte im Elternordner und Platz für temporäre Kopien.

Der [Referenztest](../../tests/upstream-profile-roundtrip.test.ts) verwendet die Original-Stores und -Plugins gemäß [W1](W1-PROFILWECHSEL.md). Die [Speichertests](../../tests/upstream-transfer.test.ts) prüfen zusätzlich den Erstimport und Konflikte. Der [WebKit-Test](../../tests/e2e/specs/upstream-transfer.spec.mjs) gehört zu Tier 2. Er bearbeitet Testdaten stellvertretend für das Original und startet eine neue Serverinstanz mit dem zurückgekehrten Profil. Installiertes Electron, echtes iPad, große persönliche Profile und Live-Anmeldungen sind separat abzunehmen.
