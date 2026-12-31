# Plugin-Probleme eingrenzen

## Ohne Community-Plugins starten

Im Menü der lokalen Desktop-App **Restart without Community plugins** wählen. Falls das Fenster gar nicht öffnet, LearnHarness vollständig beenden und mit `--plugin-safe-mode` starten. Bei gespeicherter Remote-Verbindung zusätzlich `--local` verwenden, um das lokale Profil zu öffnen.

Auf einem Server setzt die betreibende Person `LH_PLUGIN_SAFE_MODE=1` vor dem Start des Prozesses. Für den nächsten normalen Start die Variable wieder entfernen. Der Modus gilt für alle verbundenen Browser. Eine entfernte Desktop-Verbindung kann ihn nicht für den Server einschalten.

Core-Plugins behalten ihre Einstellungen. Community-Plugins bleiben für diesen Lauf inaktiv. Unter **Settings → Plugins → Installed** lässt sich ein verdächtiges Plugin mit **Keep disabled after restart** dauerhaft abschalten. Beim normalen Neustart gelten wieder die gespeicherten Entscheidungen.

## Diagnose lesen

**Diagnostics** zeigt Status, API-Version und Mindestversion. Fehler stehen direkt am Plugin. Zwei optionale Listen in der ausgelieferten `manifest.json` ergänzen die Anzeige. `pluginDependencies` enthält Plugin-IDs und `declaredAccess` beschreibt Zugriffe in Textform. Fehlende Abhängigkeiten werden angezeigt. LearnHarness installiert oder aktiviert sie nicht automatisch.

Die Diagnose sammelt pro geladenem Plugin ausgewählte Namen von Host-Aufrufen im Arbeitsspeicher, etwa `handle`, `events.on` und `registerTools`. Argumente und Inhalte werden nicht protokolliert. Die Anzeige ist unvollständig. Direkte Datei- und Netzwerkzugriffe bleiben unsichtbar. Deklarationen schränken den Code nicht ein.

## Lokale Vorversion zurückholen

Bei einem Katalog-Update behält LearnHarness eine geprüfte Kopie des bisherigen Builds im Plugin-Ordner. Nach dem Neustart das Plugin deaktivieren oder im sicheren Modus öffnen. Unter **Diagnostics** die angebotene Version prüfen, **Restore version …** wählen und mit **Confirm rollback** bestätigen. Die Wiederherstellung benötigt keinen Katalogabruf. Sie prüft beide Builds erneut. Fehlende, veränderte oder inkompatible Kopien lassen sich nicht einspielen.

Anschließend normal neu starten und das Plugin bei Bedarf aktivieren. Der zurückgespielte Code bleibt zunächst deaktiviert. Die Rückkehr verbraucht die Kopie und verändert keine Plugin-Daten. Falls die neuere Version das Datenformat geändert hat, kann die ältere Version diese Daten möglicherweise nicht lesen. Vor der Aktivierung empfiehlt sich daher eine Datensicherung.
