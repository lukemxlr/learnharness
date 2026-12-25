# Umsetzungsplan nach A2–A4 · Lernarbeit erhalten und mit dem Original kompatibel bleiben

**Stand 22.12.2026 · Vorschlag zur Umsetzung in einzelnen Aufträgen.** Basis ist `develop/v0.9.0@0e0a124e`. Referenz ist [LearnHarness v0.9.3](https://github.com/amosblomqvist/learnharness/tree/0f4252e283bce5b37b1f91fe8e6f505287e307d5). Diese Version ist ein Prüfziel. Eine allgemeine Kompatibilitätszusage steht aus.

**Ziel.** Nutzer können in beiden Richtungen mit getrennten Profilen wechseln, auf Desktop und iPad an derselben Aufgabe weiterlernen und vorhandene Plugins möglichst unverändert verwenden.

**Ansatz.** Der Fork liest den aktuellen Stand über seine Speicherzugriffe und erzeugt eine separate Kopie für das Ziel. Der Gerätewechsel innerhalb des Forks nutzt weiterhin eine gemeinsame Serverinstanz. Die Plugin-API wird an echten Originalpaketen gemessen. Keine zweite Lernoberfläche für Upstream-Funktionen.

**Grundlagen.** [Produktvision](../../PRODUKTVISION.md) · [Funktionslandkarte](../../v0.9.0/A2-FUNKTIONSLANDKARTE.md) · [Wechsel und Plugins](../../v0.9.0/A3-KOMPATIBILITAET.md) · [Geräte und Eingaben](../../v0.9.0/A4-PRODUKTPRUEFUNG.md) · [Produktspezifikation](../../v0.9.0/v0.9.0-conceptual-spec.md)

## Was kommt als Nächstes?

**W1 bis W3 lokal geprüft am 23.12.2026.** Der [Referenzlauf](../../v0.9.0/W1-PROFILWECHSEL.md) bestätigt den veralteten Chatstand bei einer Profilkopie. Mit dem [W2-Export](../../v0.9.0/W2-EXPORT.md) liest das Original die aktuellen Nachrichten. Der [W3-Dialog](../../v0.9.0/W3-PROFILWECHSEL.md) erstellt pro Wechsel ein neues Profil und zeigt die Grenzen der Übernahme vorab.

| Reihenfolge | Ergebnis für Lernende | Voraussetzung |
|---|---|---|
| W1 → W2 → W3 | Wechsel mit aktuellem Verlauf und verständlicher Vorschau | W1 bis W3 lokal geprüft. Geräteabnahme steht aus. |
| E1 → E2 | Texte nach Unterbrechungen wiederfinden | E1a bestanden. In E1b bestanden 13 von 14 Fällen. Schnelle direkte Navigation offen. [E2](../../v0.9.0/E2-ENTWUERFE.md) im selben Tab umgesetzt. Geräteübergabe offen. |
| P1 → P2 | Gemeinsame Plugins zuverlässig verwenden | [P1 gemessen](../../v0.9.0/P1-PLUGIN-KOMPATIBILITAET.md), [P2 automatisiert geprüft](../../v0.9.0/P2-PLUGIN-KOMPATIBILITAET.md). Geräteabnahme offen. |
| G1 | Dieselbe Aufgabe am PC und iPad abschließen | E1 für belastbare Tests, E2 für Entwurfsabnahme, P2 bei betroffenen Plugins |
| U1 laufend | Sinnvolle Upstream-Änderungen übernehmen | Bei jedem Abgleich und vor Beginn eines Pakets |

Die Reihenfolge gilt für neue Aufträge. Der [Beta-2-Plan](../../v0.9.0/BETA-2-PLAN.md) bestimmt weiterhin den Releaseumfang. W, P und geräteübergreifendes Speichern sind keine zusätzlich beschlossenen Beta-2-Pflichten. E1 und G1 liefern Prüffälle für 05 (Unterricht und Übung), 06 (Zeichenblock) und das verbindliche Paket 07 (Heute und Seitenleiste). Die Voraussetzungen für 01–04 bleiben bestehen. Die Analyse A2–A4 ist von Abschnitt A des Beta-Plans zu unterscheiden.

## Arbeitsweise für jedes Paket

- Vor Umsetzung [Workflow](../../v0.9.0/WORKFLOW.md) anwenden, aktuelle Basis und Überschneidungen prüfen. Je Auftrag nur das gewählte Paket bearbeiten. Für die schrittweise Ausführung eignet sich der Skill `executing-plans`.
- TypeScript, vorhandene SQLite-Stores, Node-Testläufer und Playwright/WebKit verwenden. Dateipfade ab Repo-Wurzel. Neue Dateinamen und interne Schnittstellen unten sind Vorschläge. Bestehende öffentliche Schnittstellen nur nach Abgleich verändern.
- Zuerst den Fehler im benannten Test zeigen, dann die kleinste Änderung mit Gegenfall prüfen. Ausschließlich synthetische Profile. Keine echten Schlüssel, Konten oder Lernmaterialien in Testdaten oder Protokollen.
- Pro Paket Quell- und Prüfstand, Testergebnis, offene Grenzen und Rückweg dokumentieren. Neue Nachweise mit den Berichten A3/A4 verlinken. Vor Integration Typecheck, Lint, passende Gesamttests und unabhängige Prüfung gemäß Workflow. Freigaben für Integration und Veröffentlichung bleiben getrennt.

### W1 · Rückwechsel als reproduzierbarer Test

- [x] Neu in `tests/upstream-profile-roundtrip.test.ts` und `tests/fixtures/upstream-v0.9.3/` den A3-Fall aus synthetischen Daten aufbauen. Zwei Chats, PNG samt Snapshot, Graphbezug, Karte, Plugin-Notiz und Diktateinstellung erfassen. Als Vergleichswerte IDs, Reihenfolge, Texte und Dateiprüfsummen festhalten.
- [x] Über `src/store/sqlite/migrate-legacy.ts` ein frisches Fork-Profil initialisieren. Einen Chat umbenennen, eine Nachricht ergänzen, einen neuen Chat anlegen und die Karte ändern. Nach Neustart aus `src/store/sqlite/chats.ts` mit `listChats()` und `getChat(id)` lesen.
- [x] Eine weitere Kopie mit den Lesefunktionen des gepinnten Originals prüfen. Als Negativkontrolle muss eine blinde Kopie den alten Namen, eine statt zwei Nachrichten und die fehlende neue Sitzung zeigen. Geänderte Karte getrennt prüfen. Den Gegenversuch mit ausschließlich neuem SQLite-Profil aufnehmen.
- [x] Originalseitig eine Sitzung ergänzen und in ein schon benutztes Fork-Profil zurückkopieren. `skipped_target_exists` und die fehlende Sitzung nachweisen. Die positiven Erwartungen für W2 getrennt ausweisen. Keine dauerhaft fehlschlagende Standard-CI einführen.

**Abnahme.** `node --import tsx --test tests/upstream-profile-roundtrip.test.ts` belegt beide Negativkontrollen und den erfolgreichen Erstimport. Der echte Referenzlauf muss den Original-SHA ausgeben. Fehlt das Original, den Vergleich ausdrücklich als ungeprüft melden. Ein selbst geschriebener JSON-Leser genügt dafür nicht.

### W2 · Aktuellen Stand für das Original exportieren

- [x] Im W1-Test denselben Datensatz in ein leeres Ziel exportieren. Nach Neustart im Original müssen der neue Name, beide Nachrichten, der neue Chat und die bearbeitete Karte sichtbar sein. Ein veraltetes JSON neben SQLite darf das Ergebnis nicht verändern.
- [x] In `src/server/upstream-transfer.ts` eine reine Vorschau und einen getrennten Schreibschritt vorsehen. Vorschlag für die gemeinsame Auswertung je Objekt und Version:

```ts
type TransferItem = {
  kind: string
  id: string
  result: "usable" | "converted" | "archived" | "blocked"
  reason?: string
}
```

- [x] Konsistenten Stand aus den aktuellen Stores gewinnen. Nachrichten, Bilder und Anhänge mit Verweisen, Graph, Karten, Einstellungen und Plugin-Daten gegen die Originalformate prüfen. Weder alte Chat-JSONs noch Zugangsdaten, Tokens oder ausführbare Plugins kopieren. Für nicht übertragbare Providersitzungen die nötige Neuanmeldung anzeigen.
- [x] Lernziele, Prüfungen, Kompetenzbelege und unbekannte Felder separat wiederherstellbar sichern. `src/server/backups-v2.ts` auf Wiederverwendung prüfen. Archivinhalt, zulässige Daten und Zuordnung per ID testen. Ein Fork-Backup allein ist kein Originalprofil.
- [x] Nur in einem neuen temporären Ziel schreiben. Bei laufenden Änderungen, ungültigen Referenzen, fehlenden Dateien oder Abbruch kein fertiges Profil ausweisen. Quelle und vorhandenes Ziel vor und nach dem Versuch vergleichen.

**Abnahme.** W1 erneut ausführen, zusätzlich `node --import tsx --test tests/m0-05-sqlite-migrate-legacy.test.ts tests/m0-06a-sqlite-backup-replace.test.ts tests/m0-06b-sqlite-merge-and-local-migrate.test.ts`. Die Originalanwendung öffnet die exportierten Inhalte nach Neustart. Alle Abweichungen sind je Objekt erklärt. Eine Wiederherstellungsprobe belegt den Archivinhalt.

### W3 · Den Wechsel ohne Datenbankarbeit anbieten

- [x] **Entscheidung vor der Oberfläche.** Die erste Fassung erstellt je Wechsel ein neues, leeres Zielprofil. Bei belegtem Ziel anderes Ziel wählen oder abbrechen. Zusammenführen mit einem aktiven Profil bleibt eine eigene Entscheidung.
- [x] In der bestehenden Datenverwaltung bei `components/settings/backups-section.tsx` Quelle, Ziel, Versionen, Vorschau von W2, Ausnahmen und Wiederherstellung vor der Bestätigung zeigen. Nach Bestätigung die Quelle erneut prüfen. Bei Änderung Vorschau erneuern. Auf dem iPad den Server als Speicherort eindeutig benennen.
- [x] Im Original weiterarbeiten, Änderungen ins frische Fork-Profil übernehmen und archivierte Daten anhand der IDs zuordnen. Bei Konflikten keine neueren Nachrichten durch ein altes Backup ersetzen. Groq-Auswahl, unbekannte Einstellungen und Session Notes einzeln ausweisen.
- [x] Unter `tests/e2e/specs/upstream-transfer.spec.mjs` Abbruch, Neuversuch, belegtes Ziel, fehlendes Archiv, wiederholte Übernahme und Rückkehr nach Neustart prüfen. Test in die reguläre E2E-Auswahl aufnehmen.

**Abnahme.** Beide Richtungen jeweils mit Änderungen in der Zielanwendung durchspielen. Nutzbare und lediglich gesicherte Daten getrennt ausweisen. Eine Person kann den Wechsel mit der Anleitung ohne Eingriff in SQLite oder manuelles Kopieren von Profildateien abschließen.

### E1 · Die Geräteprüfungen aus A4 wiederholbar machen

- [x] In `tests/fixtures/e2e-synthetic/chats/chat_synth_teach_01.json` die Snapshot-ID und beide Verweise aus den PNG-Bytes ableiten. Vor dem Browserstart einen erfolgreichen Import belegen. Ein manipuliertes Bild muss weiterhin abgelehnt werden.
- [x] In `tests/e2e/specs/tier1-attachments-draw-ipad.spec.mjs` und `tier4-real-world.spec.mjs` das tatsächliche mobile Menü öffnen und schließen. Auf das Verschwinden warten. Für T4-01 und T4-04 Metadatenaufrufe anhand von `submit_session_metadata` getrennt zählen. Zwei echte Tutoraufrufe müssen den Test weiterhin scheitern lassen.
- [x] Das verpackte Serververzeichnis mit Kernplugins, Loader und Shiki verwenden. In `tests/e2e/harness/server-controller.mjs` reguläres Beenden und Prozessabbruch getrennt prüfen. `PROFILE_LOCKED` nach Abbruch dokumentieren, keine Sperre löschen. Nach regulärem Neustart müssen Verlauf und Bild zugänglich sein.
- [x] T2-EXAM-03 mit langsamer Navigation und schnellen Wechseln wiederholen. Fehlgeschlagene Anfragen mit Zielseite, Benutzeraktion und sichtbarer Auswirkung erfassen. Den Fehlercheck beibehalten. Erst nach Ursachenklärung App oder Test ändern.

**[Prüfbericht vom 23.12.2026](../../v0.9.0/E1-GERAETETESTS.md).** Prüfung durchgeführt, 43 Fehler im Gesamtlauf. Die [Fehleranalyse vor E2](../../v0.9.0/E1-FEHLERANALYSE.md) enthält die Kontrollläufe und offenen Diagnosen. Die Häkchen dokumentieren die Prüfarbeit. Die Geräteabnahme bleibt offen.

**Abnahme.** Unter PowerShell die vorhandenen Docker-Prüfungen mit `./tests/e2e/run-docker-e2e.ps1 -BuildImage -E2EArgs @('--build-app','--tier1','--tier2','--tier3','--tier4')` ausführen. T1-F11-01 bis 05, T2-EXAM-03, T2-F7-05, T3-14, T4-01, T4-04 und T4-08 ohne temporäre Teständerungen ausweisen. Offene Fehler einzeln behalten. Den Windows-Neustart auch in der isolierten Windows-VM prüfen.

#### E1a und E1b · Nachprüfung

- [x] E1a am 23.12.2026 mit 29 gezielten Fällen und einem Gegencheck bestanden. [Ergebnisse](../../v0.9.0/E1-FEHLERANALYSE.md).
- [x] E1b am 23.12.2026 geprüft. Sechs PNG-Vergleiche, fünf Größenwechsel und zwei Bedienfälle bestanden. [Befunde](../../v0.9.0/E1-FEHLERANALYSE.md).
- [ ] T2-EXAM-03 fast bleibt offen. Direkte Seitenwechsel in Safari nachvollziehen und die Prüfung auf Seitenfehler beibehalten.

### E2 · Ungesendeten Haupttext bewahren

**[Entscheidung und Tests vom 23.12.2026](../../v0.9.0/E2-ENTWUERFE.md).** Haupttext im selben Tab je Profil, Anmeldung und Chat eine Stunde ab letzter Bearbeitung wiederherstellen. Der zweite Browser behält seinen eigenen Entwurf.

- [x] In `tests/e2e/specs/tier3-cross-feature.spec.mjs` beide A4-Fälle wiederholen. Text eintippen, Nebenfrage öffnen und schließen, neu laden und in einem zweiten Kontext öffnen. Zuerst belegen, dass der Haupttext nach Reload fehlt. Nutzerwechsel, weitere Sitzung und anderes Eingabefeld dürfen den Text nie übernehmen.
- [x] **Entscheidung vor Speicherung.** Empfehlung ist zuerst Wiederherstellung im selben Browser je Nutzer und Sitzung. Speicherfrist, Verhalten bei Abmeldung und Nutzung auf gemeinsam genutzten Geräten festlegen. Das löst den Gerätewechsel noch nicht. Für die spätere Übergabe an ein zweites Gerät empfehle ich eine ausdrückliche Freigabe mit Versionsvergleich bei gleichzeitiger Bearbeitung.
- [x] In `components/chat.tsx` den bestehenden Hauptentwurf anbinden. Speicherlogik in `components/composer-draft.ts` kapseln und mit `tests/composer-draft.test.ts` prüfen. Nur bestätigten Text sichern. Keine Audiodaten, lokalen Dateipfade oder Inhalte anderer Eingabefelder übernehmen.
- [x] Bei Sendefehler Text erhalten. Nach erfolgreicher Übermittlung nur die gesendete Revision löschen. Ein verspäteter Erfolg darf eine neue Eingabe nicht löschen. Verwerfen, Abmeldung und Ablauf nach gewählter Regel prüfen.
- [ ] Für eine separat beauftragte Geräteübergabe Konflikte mit zwei offenen Browsern reproduzieren. Keine stille Überschreibung. Prüfen, dass ein privater Entwurf weder an den Tutor gesendet noch in den Verlauf aufgenommen wird.

**Abnahme.** `node --import tsx --test tests/composer-draft.test.ts tests/session-core.test.ts tests/dictation-flow.test.tsx tests/side-chat-ping.test.tsx` und Tier 3. Wiederherstellung im Browser und Übergabe an ein zweites Gerät als zwei getrennte Ergebnisse dokumentieren.

### P1 · Plugin-Kompatibilität messen

**[Prüfbericht vom 23.12.2026](../../v0.9.0/P1-PLUGIN-KOMPATIBILITAET.md).** A3 reproduziert. Die Antwort im Code-Editor wurde vom Test zurückgegeben. Abgabe im Lernverlauf und Zeichnungsversand wurden anschließend in P2 geprüft.

- [x] In `tests/plugin-types.test.ts` mit identischem Compiler dieselben Originalquellen einmal gegen das Original-SDK und einmal gegen die vom Fork erzeugten Typen prüfen. A3 als Ausgangswert dokumentieren. Coding Questions und Drawing Pad je fünf Diagnosen, Rich Code Blocks null, Session Notes elf. Flashcards als JavaScript-Paket separat testen.
- [x] In `tests/plugin-frontend.test.tsx` und `tests/plugin-host.test.ts` die unveränderten gebauten Pakete laden. Aktivieren, echte Aktion ausführen, speichern, deaktivieren, neu starten und wieder aktivieren. Originalpakete nur aus der kontrollierten Referenzkopie beziehen.
- [x] Für jedes Paket Mindestversion, Typprüfung, beobachtete Funktion und Datenerhalt getrennt berichten. Session Notes muss bei nicht erfüllter Mindestversion weiterhin abgewiesen werden.

**Abnahme.** `node --import tsx --test tests/plugin-types.test.ts tests/plugin-frontend.test.tsx tests/plugin-host.test.ts` plus Referenzlauf mit SHA. Eine neue Abweichung fällt im Vergleich auf. Die bloße Aktivierung gilt nicht als Funktionsprüfung.

### P2 · Lücken nach Nutzerbedarf schließen

**[P2-Prüfbericht](../../v0.9.0/P2-PLUGIN-KOMPATIBILITAET.md).** 102/102 Tests mit Originalreferenz und automatisierten G1-Prüfungen. Keine zusätzlichen Typdiagnosen für Coding Questions, Drawing Pad und Rich Code Blocks. Session Notes bleibt gesperrt. Die manuelle Wiederholung auf Windows und iPad steht aus.

- [x] Zuerst Coding Questions mit bearbeitbarer und absendbarer Lösung, dann Drawing Pad mit Zeichnung, Vorschau und Übermittlung. Pro Abweichung den P1-Test ergänzen, öffentliche Typen und tatsächliches Verhalten in `components/plugin-manager.ts` bzw. `src/server/plugins.ts` gemeinsam angleichen. Typen über `scripts/build-plugin-types.mjs` erzeugen.
- [x] Nur bei echtem Bedarf neue Bedienflächen vorsehen. Für Session Notes Auswahl, `registerSidePanel`, Editor und Speichern einzeln prüfen. Keine leeren Ersatzmethoden und keine Umgehung der Versionsprüfung. Bis zur vollständigen Freigabe Notizdaten erhalten und die fehlende Bearbeitung benennen.
- [ ] Mit den gemeinsamen Paketen den P1-Lauf und die betroffenen Gerätefälle aus G1 wiederholen. Pro freigegebenem TypeScript-Paket null zusätzliche Diagnosen gegenüber dem Original und erfolgreiche Laufzeitaktionen nachweisen.

### G1 · Gleiche Lernwege auf Desktop und echtem iPad

**24.12.2026.** [Vier Entwurfsverluste korrigiert und nachgeprüft](../../v0.9.0/G1-LERNWEGE.md). Hauptfeld beim Wiederverbinden in der Windows Sandbox, Nebenfrage, Aufgabentext und PNG-Vorschau in WebKit. Geräteabnahme mit physischem iPad weiterhin offen.

**[Teilabnahme vom 23.12.2026](../../v0.9.0/G1-LERNWEGE.md).** 12/12 Pflichtprüfungen und 146/146 ergänzende Tests bestanden. Beide Wege ohne Chat-Direktlink in der installierten Windows-App und in WebKit geprüft. Offene Textverluste und Grenzen der Simulation siehe Bericht. Die gemeinsamen Kästchen bleiben bis zum echten iPad-Durchlauf offen.

- [ ] `node --import tsx --test tests/m2-a04-session-resume.test.ts tests/ipad-webkit-ui.test.tsx` ausführen. Danach die [Gerätecheckliste](../../../tests/e2e/MANUAL_IPAD_AND_WINDOWS_CHECKLIST.md) und die beiden A4-Durchläufe mit einem isolierten Testkonto in der Windows-App und in Safari wiederholen.
- [ ] Ohne Direktlink frei beginnen und dieselbe geplante Lektion über Heute, Seitenleiste und Ziel öffnen. ID und letzte Antwort vergleichen. „Neu starten“ und unabhängige Überprüfung müssen eine frische Sitzung erzeugen. Freies Lernen bleibt ohne Ziel möglich.
- [ ] Nebenfrage, Pencil, Diktat, Tastatur, Split View, Hintergrundwechsel und Wechsel während einer Antwort kombinieren. Vor dem Senden und nach dem Neustart für jedes Feld festhalten, was erhalten, lokal geblieben oder verloren ist.
- [ ] Je Befund Gerät, Version, Einstieg, Schritte, Soll, Ist und erneuten Test erfassen. Bei 05–07 nur reproduzierte Reibung im zuständigen Paket bearbeiten. Keine zweite Navigation und keine neue Empfehlungslogik voraussetzen.

**Abnahme.** Beide Lernwege auf beiden Geräten ohne verdeckte Hauptaktion, falsche Zielzuordnung oder doppelte Nachricht abschließen. Jede verbleibende Einschränkung explizit dokumentieren. WebKit-Simulation allein lässt die Geräteabnahme offen.

### U1 · Upstream und bestehende PRs laufend einordnen

**[Sichtung vom 24.12.2026](../../v0.9.0/U1-UPSTREAM.md).** Abgleich für diese Runde abgeschlossen. Nächste Sichtung ab `feda548aa3cbadb89b4176761473bfbdc5df3584`. Die Aufgaben bleiben als wiederkehrende Prüfliste offen.

- [ ] Wöchentlich gemäß Workflow neue Tags und Änderungen seit dem letzten geprüften SHA mit offenen Fork-PRs und Issues abgleichen. Der Referenzstand aus A3 bleibt für Vergleiche erhalten. Für neuere Versionen die betroffenen Nachweise erneut führen.
- [ ] Je Änderung Quelle und SHA, betroffenen Lernweg, vorhandene Fork-Lösung, Auswirkungen auf Daten und Plugins, Aufwand für Desktop und iPad und zuständiges Paket notieren. Dubletten zusammenführen und offene PRs nur nach Einzelfallprüfung berücksichtigen.
- [ ] Mit Begründung `Pending`, `Cherry-pick`, `Adapt`, `Defer` oder `Reject` wählen. Gemeinsame Fehlerbehebungen zuerst prüfen. Bei neuen Features die Unterstützung der öffentlichen API getrennt von einer sichtbaren Funktion entscheiden. Herkunft und Regressionstest bei Übernahme mitführen.

**Abnahme je Sichtung.** Letzten geprüften Stand und offene Entscheidungen festhalten. Kein pauschaler Upstream-Merge. Für eine neue Kompatibilitätsaussage die genaue Versionskombination und die bestandenen Wechsel-, Plugin- und Gerätefälle nennen.

### U2 · Technischen Abstand zum Original bestimmen

- [x] [Vergleich vom 24.12.2026](../../v0.9.0/U2-DIFFERENZABGLEICH.md) mit 185 Originalcommits, 1.424 Pfaden und drei Integrationswegen abgeschlossen. v0.9.3 bleibt Referenz für den Profilwechsel und die Plugin-API. Die gemeinsame Git-Basis liegt einen Commit nach v0.7.0.

### U3 · Übernahmen planen

- [x] [U3 vom 24.12.2026](2026-12-24-upstream-angleichung.md) abgeschlossen. U4 beginnt mit der Tutorübergabe aus #48, großen Bildabgaben und Plugin-Eingaben aus #12. Danach die Git-Basis neu bewerten. U5 bis U8 ordnen Session Notes, Community-Plugins, Antigravity und weitere Verbesserungen ein. Die Umsetzung ist offen.
