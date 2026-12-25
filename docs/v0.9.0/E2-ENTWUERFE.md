# E2 – Ungesendeter Haupttext

**Ergänzung vom 24.12.2026.** [G1](G1-LERNWEGE.md) erweitert den unten dokumentierten ursprünglichen Umfang um Nebenfragen, Aufgabentext und die Referenzen hochgeladener Aufgabenbilder. Electron verwendet beim Wiederverbinden mit demselben Server den bisherigen Tab weiter.

Stand 23.12.2026 · [Umsetzungsplan](../superpowers/plans/2026-12-22-lernarbeit-und-kompatibilitaet.md)

## Wiederherstellung im Browser

Beim erneuten Öffnen derselben freien oder geplanten Sitzung im selben Tab erscheint der bestätigte Haupttext wieder. Die Zuordnung gilt für das Datenprofil, die Anmeldung und die Chat-ID. Ohne Anmeldung gilt das lokale Profil. Die Speicherung erfolgt im `sessionStorage` des Tabs. Ein regulärer Tab-Schluss beendet diese Speicherung. Browser können beim Duplizieren oder Wiederherstellen eines Tabs dessen Speicher kopieren.

- Der Entwurf ist ab der letzten Änderung eine Stunde wiederherstellbar. Beim Öffnen eines Chats werden abgelaufene Einträge und Einträge einer anderen Anmeldung entfernt. Der sichtbare Text bleibt beim Arbeiten erhalten.
- Leeren des Felds verwirft den Entwurf. Abmelden löscht die Hauptentwürfe des Tabs und benachrichtigt andere aktive Chat-Tabs desselben Ursprungs über den Logout. Auf gemeinsam genutzten Geräten abmelden und alle Tabs schließen. Wer denselben offenen Tab mit derselben Anmeldung nutzt, kann den Text sehen.
- Das Hauptfeld speichert bestätigte Eingaben einschließlich fertiger Diktate. Nebenfragen, andere Eingabefelder, Anhänge, Audio und Zwischenergebnisse bleiben außen vor. Mit erkanntem lokalem Dateipfad entfällt die Wiederherstellung des gesamten Texts. Bei blockiertem oder vollem Browserspeicher bleibt das Feld bedienbar, ein Neuladen kann den Text verlieren.
- Ein abgelehnter Versand lässt den Text stehen. Die Bestätigung löscht nur die abgeschickte Fassung. Auch eine erneut eingegebene identische Zeichenfolge ist eine neue Fassung.

## Zweiter Browser und Gerätewechsel

Eine unabhängige Anmeldung sieht den bisherigen Verlauf und hat einen eigenen Entwurf. Der Entwurf wird beim Wiederöffnen weder verschickt noch in den Verlauf geschrieben. Es gibt keine Übertragung per Server, Backup oder Plugin-API. Eine ausdrückliche Geräteübergabe mit Konfliktprüfung bleibt separat zu beauftragen.

## Prüfung

Vor der Änderung ging in beiden A4-Fällen der Haupttext erst beim Neuladen verloren. Öffnen und Schließen der Nebenfrage allein erhielt ihn.

- Die vier im Plan genannten Testdateien bestanden mit 131 von 131 Tests. ESLint für die geänderten E2-Dateien und `git diff --check` bestanden.
- Docker mit Node 26.15.1 erstellte den Produktionsbuild und den eigenständigen Server. WebKit prüfte die freie Sitzung, die geplante Redox-Lektion und den Versand mit Ablehnung, verzögerter Bestätigung, Verwerfen und Abmelden. Alle drei E2-Fälle bestanden. Die Tests verwendeten synthetische Daten und einen simulierten Tutor.
- Im ersten vollständigen Tier-3-Lauf bestanden 18 von 19 Fällen. T3-04 wartete vergeblich auf das Modellmenü. Der unveränderte Einzellauf auf demselben Build bestand. Im zweiten vollständigen Lauf bestanden alle 19 Fälle. Die Ursache des einmaligen Ausfalls ist offen.

Die [manuelle Checkliste](../../tests/e2e/MANUAL_IPAD_AND_WINDOWS_CHECKLIST.md) enthält die Gegenprobe auf dem iPad und in der Windows-VM. Beide E2-Geräteprüfungen und T2-EXAM-03 fast aus E1b bleiben offen.
