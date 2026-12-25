# U2 · Technischer Vergleich mit LearnHarness v0.9.3

Stand 24.12.2026 · [185 Originalcommits](U2-COMMITS.md) · [1.424 Pfade mit Objekt-IDs](U2-PFADE.csv) · [U1 und offene PRs](U1-UPSTREAM.md)

**Empfehlung C.** Den Fork vorerst auf seiner bisherigen Git-Basis weiterführen. Zusammengehörige Korrekturen aus dem Original in kleinen Gruppen prüfen und die gemeinsamen Schnittstellen möglichst unverändert halten. Mit jedem Schritt einen konkreten Unterschied zu v0.9.3 schließen oder die gewollte Abweichung mit einem Test belegen. Eine Umstellung der Basis bleibt eine eigene Entscheidung. Beta 2 bleibt zurückgestellt.

## Was „Basis“ hier bedeutet

Der letzte gemeinsame Commit ist `069a6a11fb99e6d1388fba0e6680bbc8cf7921ce`, genau ein Commit nach v0.7.0 (`0292b85b`). Er gelangte über `54f571c6` in den Fork. Der Versionsname des Forks bezeichnet dessen eigene Entwicklung. v0.9.3 ist die Referenz für Datenwechsel und Plugin-Verhalten. Die beiden späteren Änderungen bis `feda548a` bleiben in U1 separat erfasst.

| Vergleichspunkt | Stand |
|---|---|
| develop/v0.9.0 | `0e0a124e337dfbd5b22ac59798e69d9a29653862`, 389 Commits seit der Basis, davon 380 ohne Merge |
| Lokaler Arbeitsstand | Baum `8ae819539ffee888efb32cbd132f2bfba935a8f2` inklusive 102 lokaler Pfade vor U2, ohne desktop.ini. Nur temporär erzeugt |
| Original v0.9.3 | `0f4252e283bce5b37b1f91fe8e6f505287e307d5`, 185 Commits seit der Basis |

## Wie groß ist der Abstand?

Jede Zeile simuliert den vollständigen Abgleich des gleichen lokalen Baums mit genau einem Tag. Die Zahlen sind kumulativ und dürfen nicht addiert werden.

| Tag | SHA | Commits seit Basis | Konfliktpfade |
|---|---|---:|---:|
| v0.8.0 | 0aecb368 | 43 | 38 |
| v0.9.0 | cbc19121 | 131 | 126 |
| v0.9.1 | d283aa11 | 144 | 129 |
| v0.9.2 | 99b94760 | 151 | 131 |
| v0.9.3 | 0f4252e2 | 185 | 145 |

Von den 1.424 seit der Basis veränderten Pfaden haben zehn auf beiden Seiten denselben Endstand. **1.414 unterscheiden sich heute.** Von 246 beidseitig unterschiedlich geänderten Pfaden kann Git 101 automatisch zusammenführen. Auch diese brauchen fachliche Tests. Gegen den reinen Fork-Commit entstehen 143 Konfliktpfade. Lokal kommen `components/plugin-question-dock.tsx` und `components/plugin-ui-host.tsx` hinzu.

| Bereich | Nur Fork | Nur Original | Gleiches Ergebnis | Beidseitig verschieden | Davon Konflikte |
|---|---:|---:|---:|---:|---:|
| .github | 6 | 1 | 0 | 1 | 0 |
| Rest | 16 | 9 | 0 | 8 | 5 |
| app | 61 | 17 | 0 | 9 | 7 |
| components | 51 | 100 | 4 | 65 | 47 |
| docs | 81 | 17 | 2 | 11 | 6 |
| electron | 7 | 8 | 0 | 4 | 3 |
| plugins | 18 | 68 | 1 | 18 | 16 |
| scripts | 10 | 12 | 0 | 5 | 3 |
| src/agent | 15 | 47 | 0 | 18 | 9 |
| src/core | 26 | 31 | 1 | 15 | 8 |
| src/server | 39 | 33 | 0 | 16 | 14 |
| src/store | 21 | 2 | 0 | 3 | 3 |
| tests | 271 | 201 | 2 | 73 | 24 |
| **Gesamt** | **622** | **546** | **10** | **246** | **145** |

Die 546 nur im Original geänderten Pfade sind kein Paket zur pauschalen Übernahme. Ein neuer Aufrufer kann eine andere Speicherstruktur oder einen neuen Plugin-Host voraussetzen. Umgekehrt sind unter den 622 nur im Fork geänderten Pfaden allein 271 Testpfade. Die Zahl misst keine Entwicklungszeit.

## Welche Unterschiede zählen für Nutzer?

Nummern in Klammern verweisen auf das Commitverzeichnis. Die folgenden Bewertungen trennen bereits beobachtetes Verhalten von noch offenen Prüfungen.

1. **Tutorübergabe (29, 43, 71).** U1 reproduzierte für Fork-PR #48 zwei erfolgreiche Aufrufe von `probe_done` mit zwei Zustellungen vor dem Speichern. Auch das Original liest in `src/agent/tools/probe.ts` den gespeicherten Verlauf vor `ctx.deliver`. Der Werkzeugcode allein belegt keinen Schutz im selben Durchlauf. Das Original behandelt zusätzlich das Beenden des Agenten, erfolgreiche Aufrufe im Verlauf und das Wiederaufnehmen von Jobs. Keiner der drei Patches passt einzeln. Gemeinsam prüfen, ob eine abgelehnte Übergabe erneut möglich bleibt, nach Erfolg genau eine Planung startet und nach verlorener Benachrichtigung oder Neustart genau eine Planung nachgeholt wird. Vorwissen, Verlauf nach Komprimierung und Today müssen erhalten bleiben.
2. **Profilwechsel und Lernnachweise (21, 46, 49, 70, 79, 115, 121, 126, 139, 140).** Das Original behandelt beschädigte Chatdateien in `src/store/chats.ts`. Im Fork müssen SQL-Speicher und Import alter Dateien getrennt geprüft werden. [W3](W3-PROFILWECHSEL.md) bleibt der Vertrag. In beide Richtungen in ein frisches Ziel wechseln, Quelle unverändert lassen, übernommene und ausgelassene Daten ausweisen und das Ergebnis in der Zielanwendung öffnen. Markdown-Export allein belegt keinen vollständigen Wechsel. Sitzungsnachweise und Suche gegen dieselben Beispieldaten vergleichen. Prüfungsplanung bleibt im Fork erhalten.
3. **Plugin-API (88, 97, 102, 119, 122, 129, 167).** Native Bedienelemente, rechte Seitenleiste, Icons, Hervorhebungen, Tabs, Editor und Aktionen im Verlauf einzeln mit unveränderten Originalpaketen prüfen. [P2](P2-PLUGIN-KOMPATIBILITAET.md) zeigt für Coding Questions, Drawing Pad und Rich Code Blocks keine zusätzlichen Typfehler. Session Notes hat zehn Diagnosen und verlangt mindestens die stabile 0.9.0. Versionsprüfung beibehalten, Notizen bewahren. Ein kompatibler Host kann die eigene Navigation behalten. Anheften und Rückkehr des Drawing Pad (165, 181) sind separat zu testen.
4. **Desktop und iPad (93, 124, 142, 145, 152).** Bildabgabe und Einfügen in allen Eingabefeldern einschließlich Plugins mit Fork-PR #12 abgleichen. Auch Nebenfrage, schmale Ansicht, reine Symbolschaltflächen und Entwurf bei verzögerter Bestätigung prüfen. Nach Absenden darf eine spätere Antwort keinen neuen Text löschen. [G1](G1-LERNWEGE.md) auf Windows und physischem iPad in Safari einschließlich Neuladen und Gerätewechsel wiederholen. Die WebKit-Simulation deckt die Geräteabnahme nur teilweise ab.
5. **Bereits vorhandene Lösungen (9, 25, 52, 57, 65, 74, 87, 89, 101, 137, 138).** Fokus und Rückgängig im Drawing Pad, Diktatcursor, beschädigte Auth-Datei, IDs im LAN, Zugangsdaten, abgebrochene Antworten und Editorbreite zuerst mit Originalfällen testen. Beispiele im Fork sind `fa50871b`, `8d0fcc04` und `38ba31f9`. Der Scheduler für „Good“ ist im Endstand dateigleich. Die Änderung am Lockfile ersetzt keine aktuelle Abhängigkeitsprüfung.
6. **Laufzeit und Abhängigkeiten.** Dateigrenzen (10–12), fehlende oder große PDFs und Bilder (26–28, 48, 59), fehlerhafte Antworten (75), Diktatabschluss (150), asynchrone Electron-Schreibfehler (168) und Chatstart (185) an kleinen Fehlerfällen prüfen. WASM-Änderungen erst bei reproduzierbarem PDF-Fehler einplanen. Next, React und Electron haben dieselben deklarierten Bereiche (`^16.4.6`, `^19.2.8`, `^44.9.3`). Bei Pi stehen 1.5.2 und 1.10.0 gegenüber (8, 99). Lockfile-Konflikt und Modellwechsel, Streaming, Werkzeugaufrufe und Wiederaufnahme gemeinsam testen.
7. **Bewusst getrennte Produktentscheidungen.** Neue Anbieter, Katalog, Graph, Layout und Releaseautomatisierung nur bei konkretem Bedarf übernehmen. Korrekturen an gemeinsamem Verhalten bleiben auch in diesen Gruppen relevant. Die drei Einstiege, Lern- und Prüfungsplanung sowie die Bedienung per Touch bleiben Abnahmekriterien.

## Entscheidung zwischen drei Wegen

| Weg | Technischer Aufwand | Wechsel und Plugins | Eigene Lernwege und Wartung |
|---|---|---|---|
| A · Original vollständig in den Fork integrieren | 145 Konfliktpfade plus Prüfung automatischer Ergebnisse. Ein direkter Upstream-Merge widerspricht dem [Workflow](WORKFLOW.md). | Originalcode käme breit mit. SQL-Import, Export und Host bleiben Konfliktstellen. | Navigation, Agent und Releaseablauf müssten gleichzeitig abgestimmt werden. Künftige Differenzen bleiben bestehen. |
| B · Auf v0.9.3 neu aufsetzen | Beim vollständigen Rückübertragen dieselben 145 Konfliktpfade. Für eine gezielte Portierung sind 868 abweichende Fork-Pfade zu sichten, ein Teil davon könnte entfallen. | Original-Host als Ausgangspunkt erleichtert Vergleich. Beide Wechselrichtungen und bestehende Fork-Profile müssten erneut abgesichert werden. | Langfristig attraktiv, wenn sich die eigenen Funktionen isolieren lassen. Höchstes Risiko, bei der Portierung Lernwege und Tests zu verlieren. |
| C · Technische Änderungen gruppenweise angleichen | 38 einzeln passende und 147 anzupassende Patches. Nur benötigte Änderungen mit Quellen-SHA und Test übernehmen. | Gemeinsame Formate und SDK-Verhalten mit Referenzfällen absichern. Neue APIs bleiben bis zum Nachweis offen. | Kleine, einzeln rücknehmbare Schritte. Regelmäßiger Abgleich bleibt nötig, die Git-Basis rückt dadurch nicht vor. |

**Entscheidungspunkt für U3.** Zuerst #48 mit den drei Originaländerungen planen, danach Bildabgabe und #12. Je Gruppe Original-SHA, reproduzierbaren Fehler, betroffene Verträge, Tests und Rücknahme festlegen. Protokollieren, welche Unterschiede entfallen und welche eigenen Anpassungen künftig mitgeführt werden müssen. Wenn dieselben Änderungen wiederholt parallele Eingriffe in Agent, Speicher und Plugin-Host erfordern, Weg B mit einem isolierten Lernweg erproben und anhand derselben W3-, P2- und G1-Fälle vergleichen. U2 umfasst die Analyse. Umsetzung und Veröffentlichung bleiben offen.

## Methode und Grenzen

In einer temporären Git-Datenbank die gemeinsame Basis mit `git merge-base` bestimmt und die lokalen Änderungen mit einem eigenen Index als Baum eingefroren. Für jeden Tag `git merge-tree --write-tree --name-only --merge-base=<Basis> <Baum> <Tag>` ausgeführt, für v0.9.3 auch umgekehrt. Pfade anhand von Modus und Objekt-ID verglichen, Umbenennungen als Abgang und Zugang gezählt. CSV-Codes A, D, M und = bedeuten hinzugefügt, gelöscht, geändert und unverändert. Die Nummern verweisen auf historische Berührungen, auch bei späterer Rücknahme. Nur zwischenzeitlich existierende Pfade fehlen im Endvergleich.

`git cherry` findet für die 185 Commits keine vollständige Patch-Entsprechung im Fork-HEAD. Jeden Binärdiff ohne Umbenennungserkennung einzeln mit `git apply --cached --check` gegen denselben lokalen Baum geprüft. Kein vollständiger Patch passt rückwärts. Die Prüfungen messen weder funktionale Gleichheit noch die Anwendbarkeit als Serie. Keine fremden Programme ausgeführt, keine Laufzeitabnahme in U2.
