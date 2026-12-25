# U4 · Tutorübergabe und Bildabgaben

24.12.2026 · Lokaler Stand auf `0e0a124e` mit den bisherigen Arbeiten bis G1. [Plan und Quellen](../superpowers/plans/2026-12-24-upstream-angleichung.md) · [Vergleich](U2-DIFFERENZABGLEICH.md)

## U4.1 · Tutorübergabe

Zwei Aufrufe derselben Werkzeuginstanz vor dem Speichern ergaben zweimal Erfolg und zwei Übergaben. In `src/agent/tools/probe.ts` merkt sich das Werkzeug jetzt den ersten erfolgreichen Abschluss direkt vor dem Zustellversuch. Eine offene Frage verbraucht diesen Versuch nicht. Andere Chats bleiben unabhängig. Nach einem Zustellfehler bestimmt weiterhin der gespeicherte Verlauf die Phase.

`tests/probe-done.test.ts` prüft die Zahl der Übergaben und simuliert den Verlust der Benachrichtigung, das Einlesen des gespeicherten Ergebnisses mit Komprimierungsmarker und eine neue Werkzeuginstanz. Das belegt den Übergang in die Planungsphase. Ein kompletter Job-Neustart mit Live-Tutor und sämtliche Ursachen doppelter Ausgaben aus #11 sind damit nicht nachgewiesen.

Quelle im Fork #48 `00e60b9007bcf9686712179afa4fcbd620c0acb5`. Original `81f71805191997a44b469d935e28a967b3266f76`, `0aecb368fd47d4ad679949664c581cff74f9cce2`, `f86b89578a6edd7ff8d28cdd4a46b1c750d4e609`. Für eine Rücknahme genügt der lokale Schutz im Werkzeug. Agentenaufbau und Jobsteuerung blieben unverändert.

## U4.2 · Große Bilder

Die wiederholte Vierergruppe im regulären Ausdruck verursachte bei großen Eingaben einen Stacküberlauf. Ein gültiges unkomprimiertes PNG mit 1024 × 1024 Pixeln ergab im lokalen Chat-Handler HTTP 400, nach der Änderung HTTP 200. Der in #1708 gemeldete 503 wurde nicht reproduziert. Der Test verwendet einen lokalen Modellersatz.

`src/core/plugin-submissions.ts` prüft die durch vier teilbare Länge separat. Alphabet, Padding, Restbits und Bildtypen bleiben verbindlich. Diese Funktion hatte keine eigene Bytegrenze. Der Dateidialog prüft die bestehende Grenze von 20 MiB pro Bild. Der Grenztest simuliert die gemeldete Dateigröße bei genau 20 MiB und einem Byte darüber. Die Prüfung mit echten PNG-Daten läuft im Handler.

Tests in `tests/plugin-submission-contracts.test.ts` und `tests/plugin-submission-native.test.ts`, ergänzt durch die bestehende Projektionssuite. Quelle Original #1666 nach v0.9.3 `88bf731d683b6e7b260a16cf4d6a7fc8283a9346`. Rücknahme nur am Base64-Prüfer, Grenzfälle als Regression behalten.

## U4.3 · Eigene Gedanken bei Plugin-Fragen

Das Feld hatte keinen Bildempfang und der Chat übergab immer eine leere Bildliste. `components/plugin-question-dock.tsx` verarbeitet Dateien im sichtbaren Gedankenfeld. `components/session-core.ts` hält die Bilder am Aufgabenentwurf. `components/chat.tsx` reicht den Kanal an die vorhandene Abgabeprüfung weiter. Die Antwortdaten des Plugins bleiben unverändert. Die Bilder liegen bis zur Abgabe im Speicher der Seite. Das ist keine neue Wiederherstellung nach einem Reload.

`tests/plugin-question-components.test.tsx` prüft Entfernen, Ablehnung, erneutes Senden, ausgeblendete Kanäle, Fragewechsel und spätere Bestätigung. Solange eine Datei eingelesen wird, ist Senden gesperrt. Ein weiterer Einfügeversuch fordert zum Wiederholen auf. Der Sitzungsstart nutzt weiterhin den eigenen Upload mit Abgleich der Anhang-ID. Die Nebenfrage verwendet ein Textfeld ohne eigenen Bildempfang. Für diese beiden Wege liegt eine Codeprüfung mit Komponentenregression vor. Die direkte Geräteprüfung auf doppelte Anhänge steht aus.

Quelle im Fork #12 `9be16529da1fe4abd0b7acdd85fc3dbcc9803897`. Original `39c16180517aaa3cf7f83a8e00b35179be9026af`, `5bc7ae144756031e77d935d3ba7b2a1a8de69113`, `a469006952f4de31162b42b3b11bf5ebea2bae0d`. Zur Rücknahme nur Bildannahme, Entwurfsfeld und Weiterleitung im Plugin-Frageweg entfernen. Vorhandene P2- und G1-Änderungen in denselben Dateien erhalten.

## Lokale Prüfung

- Hauptlauf mit isoliertem Profil unter Windows und Node 24. 522 bestanden, vier Referenzfälle übersprungen. Der separate Lauf mit `LH_P1_UPSTREAM` und `LH_W1_UPSTREAM` auf `0f4252e283bce5b37b1f91fe8e6f505287e307d5` bestand 5/5 einschließlich aller vier ausgelassenen Fälle. Er prüft Plugin-Typen, Host, Chrome und den Profilwechsel in beide Richtungen.
- 91/91 im ergänzenden Lauf für Plugin-Fragen, native Abgabe und Sitzungsstart. Die Tests überschneiden sich mit dem Hauptlauf. Der Testanbieter erhielt das normalisierte Bild genau einmal.
- 31/31 für Vorwissen, Tutor-Kontext und Empfehlungen. Der erste Lauf scheiterte am abgelaufenen Prüfungstermin. In `tests/m4-a06-tutor-context-self-correction.test.ts` steht die Testuhr jetzt zwischen der früheren Beobachtung und der Prüfung. Die Produktlogik blieb unverändert.
- 11/11 im gefilterten Lauf für Übergabe und Wiederholung. `tests/jobs.test.ts` zählt nach Ende des laufenden Turns genau einen Aufruf des Test-Runners. `tests/retry-failed-turn.test.ts` prüft die Auswahl des Lehrers nach einem wiederholten Einstieg. Zustellverlust und Wiederaufnahme wurden getrennt simuliert.
- TypeScript, gezieltes ESLint und `git diff --check` bestanden.

## Zwischenbilanz

Weg C vorerst fortführen. U4.1 betrifft das Agentenwerkzeug, U4.2 die gemeinsame Prüfung und U4.3 den Host. Kein Paket erforderte eine Speicheränderung. Die gemeinsame Git-Basis bleibt einen Commit nach v0.7.0. Vor einem Basiswechsel ist weiterhin eine eigene Entscheidung erforderlich.

Offen sind der native Strg+V-Test im Windows-Plugin-Feld sowie Touch-Einfügen, Dateiauswahl und Bildschirmtastatur auf einem echten iPad. Die bisherigen G1-Gerätetests der eingebauten Aufgaben decken das neue Plugin-Feld nicht ab. Keine Freigabe für Beta 2.
