# P1 – Plugin-Kompatibilität mit LearnHarness v0.9.3

23.12.2026 · [Umsetzungsplan](../superpowers/plans/2026-12-22-lernarbeit-und-kompatibilitaet.md) · [A3](A3-KOMPATIBILITAET.md) · [Referenz 0f4252e283bce5b37b1f91fe8e6f505287e307d5](https://github.com/amosblomqvist/learnharness/tree/0f4252e283bce5b37b1f91fe8e6f505287e307d5)

Der Fork auf `develop/v0.9.0` hat die Paketversion `0.9.0-beta.1`. Alle fünf Originalpakete tragen Version 0.1.0 und API-Version 1. Die Werte gelten für diese Kombination. P1 misst die Unterschiede und ändert keine öffentliche Schnittstelle.

**Abnahme auf Windows mit Node 24.22.1.** Mit Referenz bestanden alle 61 Tests. Ohne Referenz bestanden 58 Tests, drei wurden als ungeprüft markiert. Projektweiter Typecheck, ESLint für die P1-Dateien und `git diff --check` bestanden.

## Ergebnisse je Originalpaket

Die beiden Zahlen nennen die Diagnosen mit Original-SDK und Fork-SDK. A3 ist der Vergleichswert.

| Paket | Mindestversion | Typen Original / Fork | Beobachtete Funktion im Fork | Nach Neustart und Reaktivierung |
|---|---|---|---|---|
| Coding Questions | 0.4.1 | 0 / 5 | Im Chrome-Editor `1+2` per Tastatur zu `1+2+3` ergänzt. Der Editor meldet `ready`. Frage und Aufgabe sind registriert. | Der Test speichert den zurückgegebenen Antwortwert und übergibt ihn erneut an den Editor. Er zeigt `1+2+3`. Speicherung im echten Lernverlauf, Abgabe und Bewertung bleiben offen. |
| Drawing Pad | 0.4.1 | 0 / 5 | Zeichenaktion öffnet das Canvas über den alternativen Weg auf einer vom Test bereitgestellten Fläche. Bildskalierung von 71 auf 68 geändert. | Skalierung 68 und Canvas erneut geprüft. Stiftstriche, Vorschau und Versand bleiben offen. |
| Rich Code Blocks | 0.4.1 | 0 / 0 | Technische Diagramme aktiviert. Der TikZ-Renderer zeigt ein unvollständiges Fragment als Quelltext. | Diagrammoption und Fragmentanzeige erneut geprüft. Keine Aussage zu vollständig gerenderten Grafiken. |
| Flashcards | 0.4.1 | JavaScript | Bibliothek zeigt eine neue Karte. Über das Backend den Stapel `P1 deck` angelegt. | Stapel, Kartenantwort `90 deg` und Anzeige einer neuen Karte erneut geprüft. |
| Session Notes | 0.9.0 | 0 / 11 | Die Manifestprüfung verweigert die Betaversion. Das Paket fehlt im Kernkatalog. Kein Aufruf über den Host möglich. | Vorhandene Markdown-Notiz bleibt bytegleich. Keine Bearbeitung im Fork. |

## Was der Test absichert

- Der gleiche TypeScript-Compiler 5.9.3 prüft dieselben Originalquellen in zwei Durchläufen. Beide SDKs entstehen frisch per `scripts/build-plugin-types.mjs`. Geprüft werden die Quelltexte unter `src` mit gemeinsamem Compilerprofil und `skipLibCheck`. Die Deklarationen selbst und die internen Tests der Plugins sind ausgenommen.
- Das Original muss ohne Diagnose kompilieren. Der Fork muss die [21 bekannten Diagnosen](../../tests/fixtures/plugin-v0.9.3-diagnostics.txt) nach Datei, Position, Code und erster Meldungszeile reproduzieren. Auch eine Verbesserung verlangt eine bewusste Anpassung des Vergleichswerts. Breite und Bewertungsanzeigen, Fenster und Panelkontext sowie Notiz- und Editorfunktionen bleiben die wesentlichen Lücken.
- Eine saubere Referenz und der vollständige Git-SHA sind Pflicht. Die gebauten Pakete stammen aus `core-plugins` der Referenz. Ihre Manifeste werden mit den Quellen verglichen. Die gemeinsame SHA-256-Prüfsumme der ausführbaren Dateien stimmt in den unabhängigen A3- und W1-Builds überein. Bei Abweichung die Herkunft prüfen, bevor der Vergleichswert geändert wird.
- Host und Browser verwenden je eine eigene temporäre Kopie des synthetischen W1-Profils. Der erste Prozess prüft die aktiven Plugins und speichert Änderungen. Der zweite liest sie und deaktiviert die Plugins. Der dritte prüft den deaktivierten Zustand und aktiviert sie wieder. Bei deaktivierten Plugins müssen Renderer, Aktionen und Ansichten verschwinden und die geprüften Host-Aufrufe scheitern.
- Chrome lädt die unveränderten Module mit dem Frontend-Manager des Forks. Der Test stellt die Sitzungsfläche bereit und leitet Plugin-Aufrufe an den echten Host weiter. Diese Prüfung ersetzt weder die vollständige App noch Safari oder Electron.

## Wiederholen

Die saubere Referenz wie im [W1-Nachweis](W1-PROFILWECHSEL.md) bis einschließlich `npm run plugins:build-core` vorbereiten. Im Fork mit installierten Abhängigkeiten, Node 24 und Chrome ausführen. Für einen abweichenden Browserpfad lässt sich `LH_P1_CHROME` setzen.

```powershell
$env:LH_P1_UPSTREAM = $ref
try {
    node --import tsx --test tests/plugin-types.test.ts tests/plugin-frontend.test.tsx tests/plugin-host.test.ts
    if ($LASTEXITCODE -ne 0) { throw "P1 fehlgeschlagen" }
} finally {
    Remove-Item Env:LH_P1_UPSTREAM -ErrorAction SilentlyContinue
}
```

Ohne `LH_P1_UPSTREAM` melden die drei Referenztests ausdrücklich `UNVERIFIED` und werden übersprungen. Dieser Lauf belegt nur die bestehenden Fork-Tests.
