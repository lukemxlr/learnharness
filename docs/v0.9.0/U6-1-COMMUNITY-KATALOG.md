# U6.1 · Community-Plugins entdecken

24.12.2026 · [Angleichungsplan mit den einzelnen Quellcommits](../superpowers/plans/2026-12-24-upstream-angleichung.md#u61--community-plugins-entdecken--lesetest-und-vorschlag) · [U1](U1-UPSTREAM.md)

**Folgestand** · [U6.2](U6-2-COMMUNITY-PLUGINS.md) ergänzt den optionalen Live-Zugang. Die folgenden Aussagen beschreiben die frühere reine Leseprüfung.

## Umfang

Der Vorschlag ergänzt die Community-Einstellungen direkt unter dem Vertrauenshinweis. Nur der Browserprüfstand übergibt den optionalen Katalog an `PluginsSection`. Der reguläre Fork zeigt weiterhin seine lokale Plugin-Verwaltung. Die Entscheidung über den Live-Betrieb aus U1 bleibt offen. Es gibt keinen neuen API-Endpunkt, keine dauerhafte Einstellung und keine Änderung installierter Pakete.

Als Referenz dienen [Feedformat](https://github.com/amosblomqvist/learnharness/blob/0f4252e283bce5b37b1f91fe8e6f505287e307d5/src/core/community-catalog.ts) und [Server](https://github.com/amosblomqvist/learnharness/blob/0f4252e283bce5b37b1f91fe8e6f505287e307d5/src/server/community-plugin-catalog.ts) aus v0.9.3 bei `0f4252e283bce5b37b1f91fe8e6f505287e307d5`. Der abgefragte Upstream-HEAD `feda548aa3cbadb89b4176761473bfbdc5df3584` entspricht U1. Die dort untersuchten PRs #1706 und #1707 betreffen Verlauf und Kopfleiste. Der lokale Ausgangsstand auf `develop/v0.9.0` bei `0e0a124e337dfbd5b22ac59798e69d9a29653862` bot manuelle Installation und Aktualisierung der lokalen Liste. Der erste neue Test scheiterte am fehlenden Katalogmodul.

## Ablauf und Grenzen

1. **Browse catalog** startet einen einzelnen Leseversuch. Der [Leser](../../src/server/community-plugin-catalog.ts) akzeptiert nur den festen Feed, begrenzt die Antwort auf 256 KiB und die Anfrage auf zehn Sekunden. Er unterbindet Weiterleitungen und sendet keine Anmeldedaten. Alle Tests geben ihm eine simulierte Antwort.
2. Der [Parser](../../src/core/community-catalog.ts) verwirft den gesamten Feed bei ungültigen Pflichtfeldern, reservierten Core-IDs oder doppelten IDs bzw. Releaseversionen. Die neueste nach App-Version und API passende Version erhält Vorrang. Eine Beta erfüllt die gleichnamige stabile Mindestversion nicht. Wenn keine Version passt, zeigt der Vorschlag die neueste mit Sperrgrund. Die Prüfung sagt nichts über die Funktionsfähigkeit oder Vertrauenswürdigkeit des Codes aus.
3. [Suche und Details](../../components/settings/community-catalog.tsx) arbeiten lokal. Namen, Autor, Quelle und Beschreibung erscheinen als Text. Die Ansicht lädt weder README noch Icons, Bilder oder Pakete. Beim Zuklappen bleibt die Suche erhalten. **Turn off catalog** bricht laufende Anfragen ab und verwirft die Treffer. Bei Fehlern bleiben die lokalen Bedienelemente erreichbar.
4. Zum Zurücknehmen genügt es, den optionalen Katalog wegzulassen. Genau das tut die reguläre App. Vor einem Live-Anschluss Herkunft, Bedingungen und Verfügbarkeit des Feeds prüfen. Installation, Aktualisierung und Entfernen gehören zu U6.2.

## Nachweis

Aus dem Fork mit installierten Testabhängigkeiten einschließlich der Browser in `tests/e2e` ausführen.

```powershell
node --import tsx --test --test-concurrency=1 tests/community-plugin-catalog.test.ts tests/plugin-install-local.test.ts tests/plugin-settings.test.tsx
node --import tsx tests/e2e/community-catalog.mjs
```

Der [Browserprüfstand](../../tests/e2e/community-catalog.mjs) rendert die echte [Plugin-Ansicht](../../components/settings/plugins-section.tsx) mit synthetischem lokalem Manager und blockiert externe Anfragen. Die lokale Installation wird separat getestet. Die iPad-Emulation ersetzt keine Geräteabnahme in Safari.

**Ergebnis.** Die vier [Katalogtests](../../tests/community-plugin-catalog.test.ts) und die 13 bestehenden Fälle zu lokaler Installation und Einstellungen bestanden. Windows-Chrome mit 1366 × 900 und WebKit mit iPad-Mini-Profil bei 768 × 1024 bestanden Suche, Aufklappen und Rückkehr, inaktive Fremdinhalte, Offlinebetrieb, erneuten Versuch und Abschalten bei verzögerter Antwort. Keine externe Browseranfrage. ESLint bestand für die betroffenen Dateien. Der Browser erhält über [den Core-Export](../../src/core/index.ts) ausschließlich den Typ der Anzeigeeinträge.
