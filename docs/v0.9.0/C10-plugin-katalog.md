# C10 · Plugin-Katalog

Unter **Settings → Plugins** öffnet sich die Liste der installierten Erweiterungen. Die Filter beziehen sich auf die aktuelle Ansicht. Ein Stern speichert den Favoriten im lokalen Speicher dieses Browsers oder dieser App. Fehlt der Schreibzugriff, gilt die Markierung bis zum Schließen der Ansicht.

| Ansicht | Verhalten |
| --- | --- |
| Installed | Alle installierten Erweiterungen durchsuchen, nach Status und Herkunft filtern, aktivieren, deaktivieren und konfigurieren. Deaktivieren erhält gespeicherte Inhalte. |
| Core plugins | Mitgelieferte Erweiterungen verwalten. Aktualisierungen erfolgen mit LearnHarness. |
| Community | Erst „Browse catalog“ ruft die Einträge ab. Installation erfordert eine Bestätigung und startet deaktiviert. |
| Updates | Zeigt neuere kompatible Versionen für dieselbe Plugin-ID und dasselbe verifizierte Repository. Vor dem Update deaktivieren, danach LearnHarness neu starten. |

Die lokalen Ansichten funktionieren auch ohne Verbindung und bei `LH_COMMUNITY_CATALOG=0`. Der bestehende Link `/settings?section=core-plugins` bleibt gültig. Direkte Ziele sind `plugins.installed`, `plugins.core`, `plugins.community` und `plugins.updates` über `/settings?target=…`.

## Optionale Katalogangaben

Der Feed bleibt bei `schemaVersion: 1`. Ein Eintrag kann zusätzlich folgende Listen enthalten. Fehlerhafte Zusatzangaben verhindern die Anzeige eines ansonsten gültigen Eintrags nicht.

| Feld | Inhalt |
| --- | --- |
| `categories` | Bis zu acht Kategorien mit jeweils maximal 48 Zeichen |
| `declaredAccess` | Bis zu 16 Angaben des Autors mit jeweils maximal 160 Zeichen |
| `screenshots` | Bis zu sechs HTTPS-Bildadressen mit jeweils maximal 512 Zeichen. PNG, JPEG oder WebP unter `learnharness.ai/screenshots/` oder `raw.githubusercontent.com/<owner>/<repo>/` des angegebenen Repositorys |

Erst „Load external screenshots“ fordert Bilder im Browser an. Die Desktop-App im Remote-Modus öffnet einzelne Screenshots per Link im Standardbrowser. Der Bildanbieter erhält dabei die Verbindungsdaten. Der Versionsverlauf stammt aus den veröffentlichten Releases im Feed. Die Angaben zum Zugriff sind Selbstauskünfte. Plugins laufen als vertrauenswürdiger lokaler Code mit weitreichendem Datei- und Netzwerkzugriff. Die Plugin-API und die Paketprüfung bleiben unverändert.

Die lokale Desktop-App speichert Favoriten in den App-Einstellungen, sodass sie bei einem Wechsel des lokalen Ports erhalten bleiben. Browser und Remote-Modus verwenden den lokalen Speicher der jeweiligen Serveradresse.

## Prüfungen

- `node --import tsx tests/e2e/community-catalog.mjs` prüft die Oberfläche mit synthetischem Katalog, simulierten Aktionen und blockiertem externem Netz.
- `tier1-plugin-catalog.spec.mjs` prüft den gepackten Server bei deaktiviertem Katalog, lokale Favoriten und die Navigation.
- `tests/community-plugin-catalog.test.ts` prüft das Einlesen der Angaben sowie die bestehenden Paket- und Downloadregeln.
