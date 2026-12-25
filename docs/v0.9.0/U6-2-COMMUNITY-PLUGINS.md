# U6.2 · Community-Plugins manuell verwalten

24.12.2026 · [Plan und Quellcommits](../superpowers/plans/2026-12-24-upstream-angleichung.md#u62--installation-update-und-entfernen--lokal-geprüft) · [Vorprüfung U6.1](U6-1-COMMUNITY-KATALOG.md)

## Bedienung

Der Katalog ist standardmäßig aus. Für den lokalen Versuch vor dem Start des Host-Prozesses in PowerShell `$env:LH_COMMUNITY_CATALOG = "1"` setzen. Der Host bietet die Funktion im Desktopbetrieb oder bei aktivierter Benutzeranmeldung im Webbetrieb an. Eine Anbieteranmeldung beim Tutor ist keine Benutzeranmeldung am Server. Diese Begrenzung schützt den ausführenden Rechner vor Installationsaufträgen an einen frei erreichbaren Webserver.

1. Unter **Settings → Community plugins → Browse catalog** nach Name oder Autor suchen. Erst dieser Schritt ruft den Feed ab. Quelle, Mindestversion und API vor der Auswahl prüfen.
2. **Install** zeigt die gewählte Quelle und Version. Erst **Confirm install** fordert ein Paket an. Die Installation bleibt ausgeschaltet. Beim Einschalten kann das Plugin auf Dateien und Netzwerk des Host-Rechners zugreifen. Ein passender Hash belegt keine Vertrauenswürdigkeit.
3. Für **Update** das Plugin ausschalten, den Katalog erneut öffnen und das angebotene neuere Release derselben Quelle bestätigen. Nach dem Austausch LearnHarness vollständig neu starten und das Plugin ausdrücklich wieder aktivieren. Ein Browser-Reload leert den Modulcache des Servers nicht.
4. Zum Entfernen das Plugin ausschalten und **Remove → Confirm remove** wählen. Das funktioniert auch bei nicht erreichbarem Feed. Das Build-Verzeichnis wird entfernt, die Daten unter `plugins/<id>/data` bleiben erhalten.
5. **Turn off catalog** schließt die Suche. Zum Abschalten des gesamten Zugangs `Remove-Item Env:LH_COMMUNITY_CATALOG -ErrorAction SilentlyContinue` ausführen und den Host neu starten. Installierte Plugins bleiben bestehen. Die bisherige lokale Installation ist unabhängig davon weiter nutzbar.

## Herkunft und Grenzen

Ausgangspunkt war der lokale Fork auf `0e0a124e337dfbd5b22ac59798e69d9a29653862` einschließlich U6.1. Die [Architektur des Originals](https://github.com/amosblomqvist/learnharness/blob/0f4252e283bce5b37b1f91fe8e6f505287e307d5/docs/plugin-architecture.md) nennt die Website als Quelle. Der [öffentliche Feed](https://learnharness.ai/community-plugins.json) antwortete am Prüftag mit HTTP 200, Schema 1 und 33 Einträgen. 26 hatten mindestens ein Release, dessen deklarierte App- und API-Version zur Beta passten. Die Funktion der Fremdpakete wurde nicht geprüft.

Auf der [Projektseite](https://learnharness.ai/) fand ich keine eigenen Nutzungsbedingungen für den Feed. Aus seiner Erreichbarkeit leite ich keine Erlaubnis zur Weiterverteilung ab. Keine Spiegelung, kein eigener Katalogdienst und keine Fremdpakete im Fork. Die vom Original übernommenen ZIP- und Dateifunktionen stammen aus dem [AGPL-lizenzierten Quellstand v0.9.3](https://github.com/amosblomqvist/learnharness/blob/0f4252e283bce5b37b1f91fe8e6f505287e307d5/LICENSE). Upstream-HEAD `feda548aa3cbadb89b4176761473bfbdc5df3584` entspricht dem U1-Abgleich.

## Implementierung

- [Einstellungen](../../components/settings/plugins-section.tsx), [Katalog](../../components/settings/community-catalog.tsx) und [Plugin-Manager](../../components/plugin-manager.ts) zeigen Quelle und Ausführungsrisiko sowie die gesonderte Bestätigung. [Host-Konfiguration](../../src/server/plugins.ts) und [HTTP-Adapter](../../src/server/plugin-transport.ts) nutzen die bestehende Plugin-API.
- [Feedprüfung](../../src/core/community-catalog.ts) und [Download](../../src/server/community-plugin-catalog.ts) binden die Auswahl an ID, Repository, Version und SHA-256. Der Host prüft den aktuellen Feed erneut. Nur GitHub-Release-Assets und die vorgesehenen GitHub-CDNs sind zugelassen.
- [ZIP-Leser](../../src/server/community-plugin-zip.ts) und [Manifestprüfung](../../src/server/community-plugin-package.ts) prüfen vor dem Schreiben unter anderem 16 MiB Archivgröße, 48 MiB entpackte Daten, maximal 768 Einträge, 32 KiB Manifest, Pfade, Dateitypen, Kollisionen, Prüfsummen, API und Mindestversion.
- [Plugin-Host](../../src/server/plugin-host.ts) und [Dateiaustausch](../../src/server/community-plugin-files.ts) prüfen den vollständigen installierten Dateibaum. Lokale und Core-Pakete sind keine Updateziele. Gegenüber dem [Upstream-Updatemodul](https://github.com/amosblomqvist/learnharness/blob/0f4252e283bce5b37b1f91fe8e6f505287e307d5/src/server/community-plugin-updates.ts) gibt es nur den manuellen Austausch. Keine automatische Suche, keine automatische Aktivierung und kein beim Start nachzuladendes ZIP. Bei einem abgebrochenen Austausch wird der belegte vorige Stand wiederhergestellt. Mehrdeutige Dateien bleiben zur Prüfung liegen. Die Rücknahme schützt den Dateiaustausch und kann spätere Aktionen eines aktivierten Plugins nicht rückgängig machen.
- [Export](../../src/server/upstream-transfer.ts) und [Rückweg](../../src/server/profile-switch.ts) melden fehlende Community-Pakete einzeln. Code und private Plugin-Daten bleiben im Quellprofil. Auch ohne Plugin-Schalterdatei im Original werden fremde Aktivierungen aus dem Archiv verworfen.

## Prüfnachweis

Der Hauptlauf bestand mit 59 von 59 Tests einschließlich der Originalreferenz. Im erneuten Katalog- und Transferlauf bestanden 14 von 14 Tests einschließlich zweier zusätzlicher Fälle. Beide Läufe überschneiden sich. TypeScript und ESLint bestanden.

Anfangs fehlten Paketverifikation und Host-Operation. Der erste Updateversuch zeigte außerdem, dass ein zweiter Host im selben Prozess das alte Backend aus dem Node-Cache laden konnte. Der Test verlangt jetzt einen echten Prozessneustart. Das selbst erstellte Testplugin meldete vor dem Update 1.0.0, nach dem Abbruch weiterhin 1.0.0 und nach dem Neustart 1.1.0. Die Datendatei blieb nach der Entfernung bytegleich. Tests decken zusätzlich Schreibfehler, unterbrochene Veröffentlichung und unklare lokale Änderungen ab.

Der [Browserprüfstand](../../tests/e2e/community-catalog.mjs) nutzt die echte Ansicht, einen simulierten lokalen Manager und feste HTTP-Antworten. Chrome unter Windows und WebKit mit emulierter iPad-Touchbedienung bestanden Suche, Bestätigungen, Abbruch, Update und Entfernen bei Offlinebetrieb. Die Hosttests führen ausschließlich das synthetische Paket aus. Ein physisches iPad, eine verpackte Electron-App und die Installation aus einem echten Drittanbieter-Release sind nicht abgenommen.

Für die Referenzfälle zeigen `LH_P1_UPSTREAM` und `LH_W1_UPSTREAM` auf das vorbereitete saubere Original v0.9.3. Tests mit isoliertem Profil aus dem Fork ausführen.

```powershell
node --import tsx --test --test-concurrency=1 tests/community-plugin-catalog.test.ts tests/plugin-install-local.test.ts tests/plugin-host.test.ts tests/plugin-transport.test.ts tests/plugin-settings.test.tsx tests/upstream-transfer.test.ts tests/upstream-profile-roundtrip.test.ts
node --import tsx tests/e2e/community-catalog.mjs
npm run typecheck
```
