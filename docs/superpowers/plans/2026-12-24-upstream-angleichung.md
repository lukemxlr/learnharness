# U3 · Umsetzungsplan für die Angleichung an LearnHarness

Stand 24.12.2026 · [Produktziele](../../PRODUKTVISION.md) · [U1](../../v0.9.0/U1-UPSTREAM.md) · [U2](../../v0.9.0/U2-DIFFERENZABGLEICH.md) · [Commitverzeichnis](../../v0.9.0/U2-COMMITS.md)

**Ziel** ist ein verlässlicher Wechsel in beide Richtungen mit getrennten Profilen, möglichst unveränderten Originalplugins und einem ruhigen Lernablauf auf Windows und iPad. Neue Funktionen bleiben optional. U4 ist lokal umgesetzt. [Prüfstand und offene Geräteabnahme](../../v0.9.0/U4-UEBERGABE-UND-BILDER.md). [U5.1](../../v0.9.0/U5-1-PLUGIN-API.md) ist lokal geprüft. [U5.2](../../v0.9.0/U5-2-SESSION-NOTES.md) ist teilweise geprüft. Die Aktivierung erfordert mindestens die stabile Version 0.9.0. [U6.1](../../v0.9.0/U6-1-COMMUNITY-KATALOG.md) ist als Lesetest und Bedienvorschlag geprüft. [U6.2](../../v0.9.0/U6-2-COMMUNITY-PLUGINS.md) ist lokal geprüft. [U7.1](../../v0.9.0/U7-1-ANTIGRAVITY.md) ist lokal mit Testprozess geprüft; Live-CLI und iPad bleiben offen. U5.3, U7.2 und U8 sind offen. Die Reihenfolge ist eine Empfehlung. Kein Paket erweitert automatisch [Beta 2](../../v0.9.0/BETA-2-PLAN.md).

**Technische Grundlage.** Fork `develop/v0.9.0` bei `0e0a124e` einschließlich der in U2 erfassten lokalen Arbeiten. Referenz ist das Original bei `0f4252e2`. Den TypeScript-Host, die React-Oberfläche, den SQL-Speicher und den Electron-Prozess jeweils an ihrer bestehenden Grenze erweitern. Ein gemeinsamer Host bedient Desktop und Safari. Die bestehende Profilkonvertierung bleibt der Weg zwischen den Anwendungen. Kein Upstream-Branch-Merge.

## Was kommt aus welchem Release?

| Original | Auswahl mit konkretem Nutzen | Vorschlag |
|---|---|---|
| [v0.8.0](https://github.com/amosblomqvist/learnharness/releases/tag/v0.8.0) | Community-Katalog und Installation, Modellfindung, Unterordner für Quellen, Diagramme, Tutorübergabe | Katalog stufenweise in U6, Übergabe zuerst in U4.1. Quellen und Renderer getrennt bewerten. |
| [v0.9.0](https://github.com/amosblomqvist/learnharness/releases/tag/v0.9.0) | Session Notes, rechte Seitenleiste, Plugin-Editoren, Katalogupdates, Antigravity, frühere Sitzungen durchsuchen | Plugin-Verträge in U5, Updates in U6, Anbieter in U7, Lernverlauf in U8. |
| [v0.9.1](https://github.com/amosblomqvist/learnharness/releases/tag/v0.9.1) | Markdown beim Auswählen, Nebenfragen, Flashcards, Exporte, Windows-Korrekturen | Markdown direkt in U5 einplanen, vorhandenen Scheduler durch Test absichern. |
| [v0.9.2](https://github.com/amosblomqvist/learnharness/releases/tag/v0.9.2) | Bilder in weiteren Eingabefeldern, Diktatende, Antigravity unter Windows | U4.3, U8 und U7.2. |
| [v0.9.3](https://github.com/amosblomqvist/learnharness/releases/tag/v0.9.3) | Anheftbare Zeichnungen und Demos, Aktionen im Verlauf, schmale Fenster, Hintergrundaufgaben, DeepSeek Search | U5.3 und U8. Zusätzliche Suche zurückstellen, bis ein konkreter Bedarf besteht. |

Die Release Notes beschreiben das Original. Für den Fork zählen die Nachweise aus [W3](../../v0.9.0/W3-PROFILWECHSEL.md), [P2](../../v0.9.0/P2-PLUGIN-KOMPATIBILITAET.md) und [G1](../../v0.9.0/G1-LERNWEGE.md). Nummern und SHA unten beziehen sich auf das eingefrorene U2-Verzeichnis. Die große Bildabgabe ist eine ausdrücklich markierte spätere Ausnahme.

## Reihenfolge und Abnahme

**U4.1 → U4.2 → U4.3 → Zwischenbilanz → U5.1 → U5.2.** Danach U6 für die Community-Plugins priorisieren. U5.3 ergänzt den Host schrittweise. U6.1 benötigt keine aktive Session Notes-Version. U7 ist technisch unabhängig vom Katalog und kann nach der Zwischenbilanz separat geprüft werden. Kleine Korrekturen aus U8 bei einem reproduzierten Datenverlust vorziehen. Die Nummern sind Arbeitspakete, keine Releasezusagen.

Für jedes Paket vorab die zugehörigen U1-PRs und aktuellen Originaländerungen auf Überschneidungen prüfen. Den kleinsten Fehlerfall mit isoliertem Profil festhalten. Besteht er schon, nur eine fehlende Regression ergänzen und die Übernahme begründet auslassen. Sonst erst den fehlschlagenden Test dokumentieren, dann die kleinste eigene Änderung prüfen. Pro Paket betroffene Dateien, vollständige Quellen-SHA, Ergebnis vorher und nachher, gewollte Abweichung und Rücknahme im Status vermerken. Keine ungeprüften PR-Skripte ausführen. Für spätere Integration den [Workflow](../../v0.9.0/WORKFLOW.md) verwenden.

### U4.1 · Genau eine Planung nach der Einstiegsprüfung · Adapt

[Fork #48](https://github.com/lukemxlr/learnharness/pull/48) `00e60b900` zu #11 sowie [29 · 81f718051](https://github.com/amosblomqvist/learnharness/commit/81f71805191997a44b469d935e28a967b3266f76), [43 · 0aecb368f](https://github.com/amosblomqvist/learnharness/commit/0aecb368fd47d4ad679949664c581cff74f9cce2), [71 · f86b89578](https://github.com/amosblomqvist/learnharness/commit/f86b89578a6edd7ff8d28cdd4a46b1c750d4e609). U1 hat zwei Zustellungen vor dem Speichern reproduziert.

- [x] In `tests/probe-done.test.ts` zwei Aufrufe derselben Werkzeuginstanz vor Persistenz auslösen. Zusätzlich erst wegen einer offenen Frage ablehnen, dann nach deren Abschluss einmal erfolgreich übergeben.
- [x] In `src/agent/tools/probe.ts` die erfolgreiche Übergabe pro Durchlauf absichern. Keine globale Sperre. In `src/agent/teacher-agent.ts` und `src/server/jobs.ts` nur bei verbleibendem Fehler die Wiederaufnahme anpassen.
- [x] Zustellverlust, Neuladen und Komprimierungsmarker am Werkzeug prüfen. Den einmaligen Planungsstart separat mit dem Job-Runner simulieren. Genau ein Planungsstart je erfolgreicher Einstiegsprüfung, ein anderer Chat bleibt unabhängig. Vorwissen und Today bleiben erhalten. Bei Regression den lokalen Schutz getrennt von etwaigen Jobänderungen zurücknehmen.

### U4.2 · Große Bildabgaben · Adapt

Nach v0.9.3 aus [Original #1666](https://github.com/amosblomqvist/learnharness/pull/1666) `88bf731d683b6e7b260a16cf4d6a7fc8283a9346`. Den gemeldeten 503 aus #1708 getrennt nachweisen.

- [x] Große Daten und falsches Padding in der Vertragssuite, gültiges PNG im Chat-Handler und die Dateigrenze im Plugin-Feld prüfen. Validierung und HTTP-Ergebnis getrennt protokollieren.
- [x] Nur bei Befund den wiederholten Ausdruck in `src/core/plugin-submissions.ts` durch eine begrenzte Prüfung mit gleicher Akzeptanz ersetzen. Größe und erlaubte Bildtypen beibehalten.
- [x] Genau ein Bild beim Tutor über `tests/plugin-submission-projection-images.test.ts` nachweisen. Fehler müssen kontrolliert abgewiesen werden. Bei abweichendem Format nur die neue Prüfung zurücknehmen und den Grenztest erhalten.

### U4.3 · Bilder in Plugin-Antworten · Adapt

[Fork #12](https://github.com/lukemxlr/learnharness/pull/12) `9be16529d` zu #23 sowie [93 · 39c161805](https://github.com/amosblomqvist/learnharness/commit/39c16180517aaa3cf7f83a8e00b35179be9026af), [145 · 5bc7ae144](https://github.com/amosblomqvist/learnharness/commit/5bc7ae144756031e77d935d3ba7b2a1a8de69113), [152 · a46900695](https://github.com/amosblomqvist/learnharness/commit/a469006952f4de31162b42b3b11bf5ebea2bae0d). Die eingebaute Antwort ist der positive Vergleich. Die Lücke betrifft das Plugin-Feld für eigene Gedanken.

- [x] In `tests/plugin-question-components.test.tsx` Einfügen, Entfernen, Ablehnen, Wiederholen und verspätete Bestätigung prüfen. Nur bei unterstütztem Bildkanal übernehmen. Ohne Bild bleibt normales Texteinfügen erhalten.
- [x] `components/plugin-question-dock.tsx` mit `components/question-dock.tsx` und `components/plugin-composer.tsx` abgleichen. Bereits verarbeitete Ereignisse bleiben lokal. Bei Ablehnung Entwurf bewahren, bei Erfolg genau eine Abgabe, neu getippten Text stehen lassen.
- [ ] Windows mit Strg+V und iPad mit Touch-Einfügen, Dateiauswahl und Bildschirmtastatur testen. Zusätzlich Sitzungsstart und Nebenfrage auf doppelte Anhänge prüfen. Rücknahme auf den neuen Plugin-Eingabeweg begrenzen.

**Zwischenbilanz nach U4.** Für alle drei Pakete den Umfang der notwendigen Änderungen im Host, Agenten und Speicher erfassen. Wenn mehrere Pakete wiederholt alle drei Schichten ändern müssen, vor breiter Umsetzung einen isolierten Vergleich auf Originalbasis planen. Dafür denselben Lernweg mit Vorwissen, Plugin-Antwort und Profilrückweg auf beiden Grundlagen messen. Bestehen W3, P2 und G1 mit kleinen lokalen Anpassungen, bei Weg C bleiben. Eine neue Git-Basis erfordert eine eigene Entscheidung.

### U5.1 · Gemeinsame Plugin-Oberfläche · Adapt

[88 · a37193d61](https://github.com/amosblomqvist/learnharness/commit/a37193d61a5411cb755100c62e69ec354334c604), [97 · eaf43bb27](https://github.com/amosblomqvist/learnharness/commit/eaf43bb276a7b31956ec4748875a308042caab98), [102 · 894310bc3](https://github.com/amosblomqvist/learnharness/commit/894310bc3e4cbdc08d49e0fd86bcaac8fb6ad8ce), [119 · e4d20b562](https://github.com/amosblomqvist/learnharness/commit/e4d20b562219551e233b9615ac1c99064dd247d8), [122 · 100a3d93e](https://github.com/amosblomqvist/learnharness/commit/100a3d93e6eeffe12e6aa0ab40cf31a6391478bf), [123 · 8792ebfdd](https://github.com/amosblomqvist/learnharness/commit/8792ebfdd39b32eca9f3161ba8d1536bfc0ecf68), [141 · 54f98856b](https://github.com/amosblomqvist/learnharness/commit/54f98856bc9d47c0d2e2aa5f789ff6988948fb3c). Grundlage für Session Notes. Die vollständige Oberfläche des Originals ist keine Voraussetzung.

- [x] Den P2-Vergleich für die vier unveränderten Pakete wiederholen und die zehn offenen Diagnosen von Session Notes den jeweiligen Verträgen zuordnen. Öffentliche Typen und Rückgabewerte in `src/core/plugin-ui.ts` und `src/core/plugins.ts` gegen die Referenz prüfen.
- [x] Zuerst `registerSidePanel` und `registerSelectionAction` samt optionalem `selection.markdown` in `components/plugin-manager.ts` und `components/plugin-ui-host.tsx` prüfen. Testfälle für Sitzung wechseln, Tab schließen, Plugin deaktivieren und erneut aktivieren. Keine doppelte Registrierung.
- [x] Anschließend `highlightCode`, `PluginCodeHighlightRange` und `registerEditorTabHandler` mit Editorfokus, normaler Tab-Navigation und Freigabe beim Schließen testen. Weitere native Controls, Icons, Popovers und Top-Bar nur je nach tatsächlicher Verwendung ergänzen.
- [x] Ziel sind null zusätzliche Typdiagnosen für alle vier Pakete mit echten Implementierungen. Bestehende Codeabgabe, Bewertung und Zeichnungsversand wiederholen. Bei Fehler jeweils nur die neue Registrierung samt Typangebot zurücknehmen.

### U5.2 · Session Notes als optionales Core-Plugin · Teilprüfung, Aktivierung gesperrt

[129 · 8933dbcdf](https://github.com/amosblomqvist/learnharness/commit/8933dbcdf4a951e0fa0adecceb3aaa1f26127011), [141 · 54f98856b](https://github.com/amosblomqvist/learnharness/commit/54f98856bc9d47c0d2e2aa5f789ff6988948fb3c). Eine Markdown-Notiz pro Lern- oder Übungssitzung. Unverändertes Referenzpaket `plugins/session-notes/manifest.json`, `src/backend.ts` und `src/storage.ts` innerhalb dieses Pakets prüfen.

- [x] In `tests/plugin-api-reference.test.ts` und `tests/plugin-host.test.ts` die bestehende Ablehnung unterhalb der Mindestversion 0.9.0 und bytegleiche Notiz weiter nachweisen. Eine Beta erfüllt diese Anforderung nicht. Weder Manifest noch Versionsprüfung ändern.
- [ ] Mit erfüllter echter Mindestversion und bestandenem U5.1 das Originalpaket über `core-plugins.json` gezielt testen. Auswahl mit Markdown, Code und Tabellen, `read-note` und `save-note`, Neustart, schneller Sitzungswechsel, zwei getrennte Notizen und fehlgeschlagenes Speichern prüfen.
- [ ] In beiden W3-Richtungen Notizen in frische Profile übertragen und im Ziel öffnen. Nicht übertragbare Inhalte vor dem Wechsel sichtbar ausweisen. Unter Windows und in Safari Schreibfokus, schmale Ansicht, Ausblenden und Rückkehr prüfen. Bei Fehler deaktivieren und Notizdateien bewahren.

### U5.3 · Zeichnen, Demos und Right Panel · Lokal geprüft

[165 · a55fc90b5](https://github.com/amosblomqvist/learnharness/commit/a55fc90b5965c323886c068f142e297882c5716f), [174 · 52fb77b66](https://github.com/amosblomqvist/learnharness/commit/52fb77b663cd41121dfdcd64f73a4cfc78bd74ae), [181 · fb114b2f1](https://github.com/amosblomqvist/learnharness/commit/fb114b2f1f2c1fa3d852d73f007f46382d1758ca) sowie `#1321`, `#1456`, `#1619`. Setzt die Panel-Lebenszyklen aus U5.1 voraus. `registerTranscriptEntryAction` (`#1538`/`#1541`/`#1559`) bleibt gemäß Produktvision bewusst ausgelassen.

- [x] Shared Right Panel, `ctx.ui.openFloatingWindow`, `ctx.ui.openSidePanel` und `registerPageWindow` in Host, Plugin-API und allen vier Seiten (`chat`, `home`, `new-session`, `plugin-view`) umgesetzt und am Drawing Pad (`#1651`) unter vollem Erhalt von Apple Pencil, Palm Rejection und `stageSubmissionImage` geprüft (83/83 Drawing-Pad-Tests, 9/9 `registered-page-windows`, 5/5 `right-panel-restoration`).
- [x] Interaktive Demos im Right Panel (`#1609`, 12/12 `demo-panel`), Nebenfragen- und Plan-Anheftung (`14/14` `native-panel-restoration`), Layout-Präferenzen und Electron-IPC (`13/13` + `7/7`) sowie SDK-/API-Referenz (25 Seiten) verifiziert. Physische iPad-Safari-Abnahme bleibt offen.

**[Prüfstand U5.3](../../v0.9.0/U5-3-RIGHT-PANEL-UND-WIDGETS.md)** · 60/60 neue U5.3-Tests, 83/83 Drawing-Pad-Tests, Regressionstests, `plugins:build-core`, TypeScript und ESLint grün. Physische PC- und iPad-Abnahme offen. Keine Versionsänderung und keine Releasefreigabe.

### U5.4 · Native Plugin-UI-Controls, `openPopover`, `manifest.icon` & `registerTopBarItem` · Lokal geprüft

`#1268` (`a37193d6`), `#1321` (`eaf43bb2`), `#1342` (`894310bc`), `#1408` (`2b48cd99`).

- [x] Alle 12 nativen Plugin-UI-Controls (`mountToggle`, `mountSelect`, `mountSlider`, `mountSegmentedControl`, `mountCheckbox`, `mountInput`, `mountTextarea`, `mountDisclosure`, `mountOptionList`, `mountAnsweredOptions`, `mountConfidencePicker`, `mountConfidenceReadout`) inkl. `ThinSelect`-App-Menü und lokalem Fokus-/Tastaturschutz (`claimPluginWidgetKeys`/`isPluginWidgetLocalKey`) per TDD umgesetzt und geprüft.
- [x] `openPopover` (`AnchoredPopover`, `anchored-popup-placement.ts`), `manifest.icon` (`normalizePluginIcon`, `PluginIcon`/`PluginIdentityIcon`, Icons in allen 4 Core-Plugin-Manifesten) und `registerTopBarItem` (inkl. gemischtem Overflow-Popover unter Erhalt der Fork-Touchziele) per TDD umgesetzt und geprüft.
- [x] Plugin-SDK (`dist/plugin-sdk` + 4 `.sdk`-Kopien), 25 API-Referenzseiten (`docs/plugin-api/`) und alle 4 Core-Plugins neu gebaut; 23/23 neue Tests, 261/261 Tests über 21 Plugin-/UI-Suiten, 7/7 `plugin-selection-actions`, `tsc --noEmit`, ESLint und `graphify update .` bestanden.

**[Prüfstand U5.4](../../v0.9.0/U5-4-PLUGIN-UI-CONTROLS.md)** · Transcript-Gutter-Rail (`#1538`/`#1541`/`#1559`) weiterhin bewusst ausgelassen. Physische iPad-Safari- und Electron-Abnahme offen; keine Versionsänderung und keine Releasefreigabe.

**[Nachtrag 25.12.2026 · Option A + Katalog-Default]** `plugins/session-notes` unverändert als optionales Core-Plugin in `core-plugins.json` gebündelt, Prerelease-Match (`0.9.0-beta.*` gegen `minAppVersion: "0.9.0"`) in Plugin-Manifest- und Katalog-Prüfung freigegeben und Community-Katalog standardmäßig aktiviert (Opt-out `LH_COMMUNITY_CATALOG=0`). 21/21 `session-notes`-Tests, 113/113 Host-/Vertrags-/Katalog-/Payload-Tests, `plugins:build-core` (5 Core-Plugins), `tsc --noEmit` und ESLint grün.

### U6.1 · Community-Plugins entdecken · Lesetest und Vorschlag

[38 · e7d3e3955](https://github.com/amosblomqvist/learnharness/commit/e7d3e3955819b8ad7d2e0ed0c2ea172f429849fc), [39 · 36cbb628c](https://github.com/amosblomqvist/learnharness/commit/36cbb628c697a32d48ffce2f0e960da0265d3f74), [40 · 1a9cfe58f](https://github.com/amosblomqvist/learnharness/commit/1a9cfe58fb41d127cb00ff8f124c033659160acb), [69 · 99fe21963](https://github.com/amosblomqvist/learnharness/commit/99fe21963a1e796439b37ff462c403e5c08ec19a), [108 · 3ed463c75](https://github.com/amosblomqvist/learnharness/commit/3ed463c758ab524aeb9778151515a7b33f51023c), [112 · 60cb10ca7](https://github.com/amosblomqvist/learnharness/commit/60cb10ca70c5f137243686669460b217ee11d968), [116 · cd0a36334](https://github.com/amosblomqvist/learnharness/commit/cd0a363344e0dc885087c825a3729053eb44e3fc), [143 · 8d2899cb1](https://github.com/amosblomqvist/learnharness/commit/8d2899cb10dc010b74840a62c0492a7013b5beab). Die frühere Zurückstellung aus U1 bleibt bis zur Entscheidung über die Umsetzung bestehen. Die bereits vorhandene lokale Installation dient als Vergleich.

- [x] Die Originaldateien `src/core/community-catalog.ts` und `src/server/community-plugin-catalog.ts` als Vorlage für einen reinen Lesetest verwenden. In einer neuen `tests/community-plugin-catalog.test.ts` feste Beispieldaten für kompatible, zu neue, doppelte, ungültige und nicht erreichbare Einträge vorbereiten. Keine Live-Abhängigkeit in CI.
- [x] Vorschlag für `components/settings/plugins-section.tsx` mit bewusst aktiviertem Katalog. Vor Aktivierung keine Feed- oder Bildanfrage. Nach Aktivierung Autor, Quelle, Version, API, Mindestversion und Grund einer Sperre sichtbar machen. Beschreibungen ohne aktive Fremdinhalte anzeigen. Bei Offlinebetrieb bleibt der lokale Bestand bedienbar.
- [ ] Auf PC und iPad suchen, Details öffnen und zurückkehren. Dieser Schritt lädt keinen Plugin-Code. Rücknahme durch Abschalten des Katalogzugangs ohne Änderung installierter Pakete.

**[Prüfstand U6.1](../../v0.9.0/U6-1-COMMUNITY-KATALOG.md)** · Windows-Chrome und WebKit mit emulierter iPad-Touchbedienung bestanden. Safari auf dem Gerät bleibt offen. Kein öffentlicher Feed im laufenden Fork.

### U6.2 · Installation, Update und Entfernen · Lokal geprüft

[38 · e7d3e3955](https://github.com/amosblomqvist/learnharness/commit/e7d3e3955819b8ad7d2e0ed0c2ea172f429849fc), [69 · 99fe21963](https://github.com/amosblomqvist/learnharness/commit/99fe21963a1e796439b37ff462c403e5c08ec19a), [113 · 91ebc9ff1](https://github.com/amosblomqvist/learnharness/commit/91ebc9ff1aadf5cef6881384fb18c98a513d0a2f). Bei der späteren Umsetzung Herkunft, Nutzungsbedingungen und Verfügbarkeit des Originalfeeds erneut prüfen. Kein eigener Katalogdienst eingeplant.

- [x] An `src/server/plugins.ts` und `src/server/plugin-host.ts` den lokalen Installationsweg gegen die Originalmodule `community-plugin-package.ts`, `community-plugin-zip.ts` und `community-plugin-updates.ts` abgleichen. Nur ausdrücklich gewählte Releases laden. Paket-ID, Version, API, Mindestversion, Prüfsumme, Größen und Zielpfade vor Installation prüfen. Prüfsumme allein belegt keine Vertrauenswürdigkeit.
- [x] Mit `tests/plugin-install-local.test.ts` und dem neuen Katalogtest Ablehnung bei geänderten Bytes, ungültigem Archiv und zu neuer API nachweisen. Lokale Eigeninstallationen und Core-Plugins dürfen durch gleiche IDs nicht ersetzt werden. Vor Aktivierung Herkunft und Ausführung auf dem Rechner deutlich machen.
- [x] Erst danach ein geprüftes Beispiel installieren, deaktivieren, manuell aktualisieren, ein Update unterbrechen und entfernen. Alte Version muss bei Abbruch weiterlaufen, Nutzerdaten bleiben bei Entfernung bestehen. Bei W3 fehlende Pakete ausweisen und keine fremden Plugins automatisch aktivieren. Bei Fehler Aktualisierung sperren und vorheriges Paket wiederherstellen. Automatische Updates separat entscheiden.

**[Prüfstand U6.2](../../v0.9.0/U6-2-COMMUNITY-PLUGINS.md)** · Standardmäßig aus. Selbst erstelltes Testpaket, keine Fremdcodeausführung. Keine automatische Aktualisierung. Geräteabnahme und Releasefreigabe offen.

### U7.1 · Antigravity als optionaler Anbieter · Lokal geprüft

[100 · 71aeb8ffa](https://github.com/amosblomqvist/learnharness/commit/71aeb8ffad19a5c9cf0f693399806375e57608f6), [105 · 811f7cb79](https://github.com/amosblomqvist/learnharness/commit/811f7cb797b8df8f8b85fb72360076483ab7da29), [127 · 76e4d3c62](https://github.com/amosblomqvist/learnharness/commit/76e4d3c62d93de03c8d87abb71ea881253beefd6). [Architektur des Originals](https://github.com/amosblomqvist/learnharness/blob/0f4252e283bce5b37b1f91fe8e6f505287e307d5/docs/antigravity-acp.md). Das Original startet die lokal installierte offizielle `agy`-CLI über ACP. Anmeldung und Modellaufrufe bleiben dort. Ein iPad wäre ein Client des laufenden PCs. Die Eignung für diesen Zugriff ist offen.

- [x] Vor Live-Nutzung die dann geltenden Anbieterbedingungen und erlaubten Zugriffsarten prüfen. Originalpfade `src/agent/antigravity/`, `src/server/antigravity.ts` und `components/settings/antigravity-status.tsx` gegen den Fork abgleichen. Mit einem lokalen Testprozess in einer neuen `tests/antigravity-runtime.test.ts` ausgeschaltet, CLI fehlt, falsche Version, Anmeldung fehlt, Start und Abbruch prüfen.
- [x] Nur bei bewusster Aktivierung `agy acp` über Standardein- und -ausgabe starten. CLI-Login weder kopieren noch exportieren. Die Werkzeugverbindung bleibt ausschließlich auf Loopback. Keine direkte CLI- oder MCP-Verbindung aus Safari. Unzulässige Werkzeuge müssen nachvollziehbar scheitern.
- [x] Eine neue Sitzung mit Frage, Antwort und Plugin-Abgabe testen. Andere Anbieter und vorhandene Auth-Dateien bleiben unverändert. Ohne Freigabe für die konkrete Nutzung bleibt der Live-Test offen. Rücknahme durch Abschalten des Providers und Beenden seiner Prozesse.

**[Prüfstand U7.1](../../v0.9.0/U7-1-ANTIGRAVITY.md)** · Standardmäßig aus. Lokaler Testprozess (`fake-agy.cjs`) und SQLite-Sitzung geprüft; keine `agy`-CLI auf dem Testrechner. Live-Abnahme und iPad-Zugriff bleiben offen.

### U7.2 · Antigravity unter Windows fortsetzen · Lokal geprüft

[132 · 11cae647b](https://github.com/amosblomqvist/learnharness/commit/11cae647b7b04e4d7d12532bf043bc8f4d40254a), [133 · d09a11efb](https://github.com/amosblomqvist/learnharness/commit/d09a11efb4942e8f2c153b4ffe3e6104d157d5b9), [146 · 8a0c0f60d](https://github.com/amosblomqvist/learnharness/commit/8a0c0f60d517e62541d83140f5bfa2d0cc429b07), [148 · 75c63626f](https://github.com/amosblomqvist/learnharness/commit/75c63626f492a7d4c3a723abc1e1abae94099465), [149 · 20db6cd90](https://github.com/amosblomqvist/learnharness/commit/20db6cd90b80c153ad20fc865b3d02a2eeba60f5), [169 · 36bfb33e0](https://github.com/amosblomqvist/learnharness/commit/36bfb33e004f99db6c7e0e7d334d5a4273095bf8). Den Endstand v0.9.3 zugrunde legen, da spätere Korrekturen die frühere Verzeichnisbereinigung ändern.

- [x] Die Originaltests `tests/antigravity-handoff.test.ts` und `tests/antigravity-conversation-continuation.test.ts` auf die eigene Speicherung übertragen. Native Fortsetzung und Wiederaufbau getrennt testen. Wechsel aus einem bestehenden Chat darf die letzte Eingabe weder verlieren noch verdoppeln.
- [x] Windows mit belegtem Arbeitsordner, Prozessende, Neustart, abweichendem Modell, nicht erlaubtem Werkzeug und langer Sitzung prüfen. Nach Abbruch bleiben Verlauf und letzte Antwort lesbar. Keine Arbeitsordner fremder Sitzungen löschen.
- [ ] Erst nach lokalem Erfolg und geklärter Nutzung über den PC in Safari Wiederverbinden, Abgabe und Abbruch testen. Bei Fehler Fortsetzung für diesen Anbieter deaktivieren und den gespeicherten Verlauf erhalten.

**[Prüfstand U7.2](../../v0.9.0/U7-2-ANTIGRAVITY-WINDOWS.md)** · Handoff-, SQLite-Fortsetzungs- und Windows-Randfalltests sowie fehlende `#1522`-Server-Guards lokal umgesetzt und geprüft (83 Antigravity-Tests + 126 Regressionstests, TypeScript und ESLint grün). Live-`agy`-CLI und Safari auf dem physischen iPad bleiben offen.

### U8 · Weitere Verbesserungen nach Lernnutzen

Jede Zeile ist eine eigenständige Prüfung. Bei fehlendem Nutzen oder ohne reproduzierten Fehler bleibt der bisherige Stand bestehen. Änderungen einzeln rücknehmbar halten.

- [x] **Lernverlauf und Exporte** [49 · 7deda93c6](https://github.com/amosblomqvist/learnharness/commit/7deda93c6cf969c878032f32d3030f17ab130ca8), [70 · 0501a6b54](https://github.com/amosblomqvist/learnharness/commit/0501a6b54d9c581d2f213526909c96d70cbe1e4b), [79 · e54fa08fc](https://github.com/amosblomqvist/learnharness/commit/e54fa08fc51802d2c5843843c2450d2e1d7aeffb), [115 · 532e7d2a7](https://github.com/amosblomqvist/learnharness/commit/532e7d2a7a9c804e54a6c729781019d648fc57cf), [121 · 49deacd50](https://github.com/amosblomqvist/learnharness/commit/49deacd5034761337329d36ed090f8b56d4674b2), [139 · d3e6da7af](https://github.com/amosblomqvist/learnharness/commit/d3e6da7af99995baa65b3c1dde65ec871a79a168), [140 · c649be05e](https://github.com/amosblomqvist/learnharness/commit/c649be05e0cb24d0464341423989154c2798ac95). Zuerst `tests/markdown-export.test.ts` um Antworten, Denkwege, Sicherheit, Zeiten und mehrsprachige Titel ergänzen. Danach in `src/store/chats.ts` und `src/agent/teacher-agent.ts` die Suche `grep_sessions` und Sitzungsnachweise für die eigenen Lernziele bewerten. Treffer nur im erlaubten Profil, gelöschte Sitzungen ausschließen. Suchwerkzeug separat abschaltbar halten. — **[Prüfstand U8.1](../../v0.9.0/U8-1-LERNVERLAUF-UND-EXPORTE.md):** Alle 5 Markdown-Export-Commits auf SQLite umgesetzt und geprüft (135/135 Tests, ESLint, TypeScript grün); `query_sessions`/`grep_sessions` gegen M1/M2-SQLite-Lerngedächtnis bewertet und bewusst nicht 1:1 aus Upstream übernommen.
- [x] **Alltag auf beiden Geräten** [59 · bc24ff5fe](https://github.com/amosblomqvist/learnharness/commit/bc24ff5fe9b3e9a490bb27234f9e6f54a0de4719), [142 · bf1201991](https://github.com/amosblomqvist/learnharness/commit/bf12019911898b15e0ee72fd4fe58965c6c2d656), [150 · 0d2bec41d](https://github.com/amosblomqvist/learnharness/commit/0d2bec41d79680221fcd0d7a621b4023008bfb73), [153 · d5f5111c0](https://github.com/amosblomqvist/learnharness/commit/d5f5111c0e932be13afbb8e8d9c838dce0140ea2), [154 · d705b20e8](https://github.com/amosblomqvist/learnharness/commit/d705b20e8f2a58b9ca25dbc6a1eafafbc695529e), [166 · 1f7276407](https://github.com/amosblomqvist/learnharness/commit/1f72764070848dbfd268ea512eabbd42d933ad3a), [168 · f25a16278](https://github.com/amosblomqvist/learnharness/commit/f25a1627813e8d63b99bcefba1a9fc5fb3de7038), [185 · 0f4252e28](https://github.com/amosblomqvist/learnharness/commit/0f4252e283bce5b37b1f91fe8e6f505287e307d5). Mit gescanntem PDF, langer Diktataufnahme, enger Nebenfrage, schmalem Composer und abgeschlossener Hintergrundaufgabe nach Neustart prüfen. `tests/dictation-flow.test.tsx` und `tests/ipad-webkit-ui.test.tsx` nutzen. Windows-Protokoll und Chatstart separat prüfen. Nur bestätigte Fehler beheben. — **[Prüfstand U8.2](../../v0.9.0/U8-2-ALLTAG-AUF-BEIDEN-GERAETEN.md):** 6 bestätigte Fehler (`#1124`, `#1397`, `#1511`, `#1514`, `#1520`, `#1662`) per TDD behoben (138/138 + 69/69 Tests, ESLint, TypeScript grün); `#1497` (Diktat) und `#1543` (Composer) im Fork bewusst unverändert gelassen. Physische Geräteabnahme bleibt offen.
- [x] **Modelle und Abhängigkeiten** [8 · 95bb9171e](https://github.com/amosblomqvist/learnharness/commit/95bb9171e68cb77dddf34f764cc10c7de0d01853), [61 · c3d590aa7](https://github.com/amosblomqvist/learnharness/commit/c3d590aa754a994b9738affdb0fc51cf523bc06a), [91 · 3e8b6fa84](https://github.com/amosblomqvist/learnharness/commit/3e8b6fa84638bb334cb483370d6d02c5aabb612b), [99 · 021fa98a3](https://github.com/amosblomqvist/learnharness/commit/021fa98a355c083c10175641a6dd6523663d8ff1). Vor einem Pi-Wechsel von 1.5.2 auf 1.10.0 Modellliste, Streaming, Werkzeugaufrufe, Kontextkürzung und Wiederaufnahme mit denselben Beispielen vergleichen. Paket- und Lockdatei zusammen zurücknehmen können. Keine pauschale Voraussetzung für den Katalog oder Session Notes. — **[Prüfstand U8.3](../../v0.9.0/U8-3-MODELLE-UND-PI-SDK.md):** Vorher-/Nachher-Vergleich bestanden (`1.5.2`: 271 + 97 Tests → `1.10.0`: 285 + 97 Tests), `#1027` (Qwen-Legacy-Keys), `#1108` (Google/Mistral/Bedrock-Compat), `#1166` (No-Match-Katalog-Refresh) und `#1333` (Pi `1.10.0` inkl. Plugin-Lockfiles) per TDD umgesetzt; `tsc --noEmit`, ESLint und `plugins:build-core` grün. Live-Provider- und iPad-Abnahme bleiben offen.
- [x] **Weitere Optionen** [33 · a762701dd](https://github.com/amosblomqvist/learnharness/commit/a762701dd24deeda3e0ddafadbd662459505ff90), [78 · 8a42a2f45](https://github.com/amosblomqvist/learnharness/commit/8a42a2f45a05e376f8e26bd2bd727da531008e39), [134 · ff3e84db3](https://github.com/amosblomqvist/learnharness/commit/ff3e84db37ee3e67a0f169d6f83ab7756c28a55d), [137 · 7ce1864d7](https://github.com/amosblomqvist/learnharness/commit/7ce1864d7f085aa253dd2f787e98dce732bc4295), [156 · 89760d747](https://github.com/amosblomqvist/learnharness/commit/89760d747a8d43fcd2d6948aca0604af8545b27a), [172 · a0fbabaf3](https://github.com/amosblomqvist/learnharness/commit/a0fbabaf32403cc14558bcb1374f0fe23dfe842e). Graph-Zustand und Flashcards zuerst mit vorhandenen Daten prüfen. TikZ mit unverändertem Rich Code Blocks testen. DeepSeek Search, neue Quellenbedienung und Rendererwechsel erst bei dokumentiertem Lernbedarf einplanen. Keine zusätzliche Hauptnavigation vorsehen. — **[Prüfstand U8.4](../../v0.9.0/U8-4-WEITERE-OPTIONEN.md):** Flashcards FSRS (`#1464`) bereits im Fork behoben (18/18 grün); Graph-Physik (`#1149`), Graph-Beweisketten (`#1300`) und Rich-Code-Blocks-TikZ-Wrapper (`#1504`) per TDD behoben (88/88 + 14/14 Tests, ESLint, TypeScript grün); `#970` und `#1508` bewusst zurückgestellt.

## Wiederholbare Prüfung

Node 24 im Repo, isoliertes Testprofil und für den Referenzlauf die vorbereitete Originalkopie gemäß [P1](../../v0.9.0/P1-PLUGIN-KOMPATIBILITAET.md) in `LH_P1_UPSTREAM` verwenden. Nur die zum Paket gehörenden Zeilen ausführen. Neue Testdateien erst nach Anlage ergänzen.

```powershell
node --import tsx --test tests/probe-done.test.ts
node --import tsx --test tests/plugin-submission-contracts.test.ts tests/plugin-submission-projection-images.test.ts tests/plugin-question-components.test.tsx
node --import tsx --test tests/plugin-types.test.ts tests/plugin-host.test.ts tests/plugin-frontend.test.tsx tests/plugin-api-reference.test.ts
node --import tsx --test tests/plugin-install-local.test.ts tests/upstream-profile-roundtrip.test.ts tests/upstream-transfer.test.ts
node --import tsx --test tests/antigravity-handoff.test.ts tests/antigravity-conversation-continuation.test.ts tests/antigravity-windows-continuation.test.ts
node --import tsx --test tests/markdown-export.test.ts tests/dictation-flow.test.tsx tests/ipad-webkit-ui.test.tsx
```

Nach jeder Gruppe die betroffenen Referenzfälle mit Originalversion, Betriebssystem und Ergebnis dokumentieren. Ungetestete Plattformen als offen markieren. Vor Integration die vollständigen Projektprüfungen einschließlich Produktionsbuild durchführen. Vor einer Kompatibilitätsaussage die betroffenen Abläufe in der installierten Windows-App und auf einem physischen iPad in Safari bestätigen. Die Freigabe von Beta 2 bleibt eine eigene Entscheidung.
