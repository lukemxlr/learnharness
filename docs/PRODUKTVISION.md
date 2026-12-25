# Produktvision und Kompatibilität

**Leitentscheidung vom 22.12.2026 · gilt versionsübergreifend für den Fork.**

LearnHarness soll eine allgemeine Lernplattform bleiben, auf der Menschen auch über Monate gezielt lernen und sich auf Prüfungen vorbereiten können. Wer vom [Original](https://github.com/amosblomqvist/learnharness) kommt, soll sich zurechtfinden, seine Arbeit mitnehmen und später wieder zurückwechseln können. Desktop und iPad sind gleichwertige Lernorte.

Diese Leitlinien beschreiben das Ziel. Welche Wechselwege und Plugins tatsächlich funktionieren, muss für konkrete Versionen nachgewiesen werden. Sie erweitern weder den [Umfang von Beta 2](v0.9.0/BETA-2-PLAN.md) noch erteilen sie eine Releasefreigabe.

## Fünf Entscheidungen

| Entscheidung | Konsequenz für die Entwicklung |
|---|---|
| **Wechsel in beide Richtungen** | Import vom Original und Rückweg zum Original als gleichwertige Anwendungsfälle planen. Beide Anwendungen arbeiten mit getrennten Profilen. Ein Wechsel soll ohne manuelle Datenbankarbeit möglich sein. |
| **Gemeinsames Plugin-Ökosystem** | Bestehende und künftige Upstream-Plugins sollen möglichst unverändert funktionieren. Öffentliche Namen, Typen, Ereignisse, Lebenszyklen und Datenformate bewahren. Eigene Ergänzungen optional halten. |
| **Wiedererkennbare Bedienung** | Vertraute Begriffe und Abläufe erhalten. Darstellung und Eingabe an Fenstergröße, Tastatur, Touch und Pencil anpassen. Eine Lernaufgabe soll auf beiden Plattformen zum gleichen Ergebnis führen. |
| **Nähe zu Upstream** | Gemeinsame Lösungen bevorzugen. Bei jeder Neuerung getrennt entscheiden, welche Schnittstelle wir unterstützen und welche Funktion wir in unserer Oberfläche anbieten. Abweichungen mit konkretem Nutzen und Folgekosten begründen. |
| **Lernen im Mittelpunkt** | Freies Lernen bleibt möglich. Ziele, Materialien, Üben, Wiederholen und Prüfungsvorbereitung sollen zusammenarbeiten. Wer nur eine Frage stellen möchte, braucht dafür keinen Kurs und keinen Prüfungstermin. |

## Was ein guter Wechsel leistet

1. **Vorher verstehen.** Quelle, Ziel und Versionen erkennen. Vor dem Schreiben zeigen, welche Inhalte übernommen, umgewandelt, ausgelassen oder separat gesichert werden. Die Quelle bleibt unangetastet. Vor Änderungen am Ziel einen Wiederherstellungsweg anbieten.
2. **Arbeit erhalten.** Sitzungen, Anhänge, Lernstand, Graph, Karten, Einstellungen und Plugin-Daten samt ihren Verknüpfungen berücksichtigen. Zugangsdaten getrennt behandeln und nötige Neuanmeldungen benennen.
3. **Verluste sichtbar machen.** Kann das Ziel etwa eine Prüfungsplanung nicht darstellen, die zugehörigen Informationen separat wiederherstellbar erhalten. Ein Begleitarchiv zählt nicht als im Ziel nutzbare Funktion. Grenzen vor der Bestätigung nennen.
4. **Ergebnis belegen.** Beide Richtungen separat mit versionierten Testprofilen prüfen. Nach Neustart Inhalte öffnen, weiterarbeiten und erneut wechseln. Auch Abbruch, wiederholten Import und Wiederherstellung prüfen. Nur den tatsächlich getesteten Umfang als unterstützt ausweisen.

## Wie wir über Änderungen entscheiden

- **Erst den Lernweg benennen.** Welche konkrete Aufgabe wird einfacher? Lässt sich dafür eine vorhandene Funktion verbessern, zusammenführen oder vereinfachen? Beim Entfernen bestehender Wege Daten und Gewohnheiten berücksichtigen.
- **Gemeinsame Grenzen erhalten.** Bei Änderungen an Daten, Plugins oder Tutorabläufen die Upstream-Referenz und beobachtbares Verhalten vergleichen. Gleiche Versionsnummern allein reichen nicht. Fehlende Plugin-Funktionen früh erkennbar machen und einen nutzbaren Ersatz oder eine klare Inkompatibilitätsmeldung vorsehen.
- **Plattformen gemeinsam prüfen.** Bei betroffenen Abläufen Desktop mit Maus und Tastatur sowie iPad Safari mit Touch, Split View und gegebenenfalls Pencil prüfen. Beim Gerätewechsel sollen Sitzung, Eingaben und Lernfortschritt erhalten bleiben. Offen benennen, was nur simuliert wurde.
- **Abweichungen klein halten.** Im bestehenden Issue oder PR festhalten, welchen Unterschied wir brauchen, welche Daten oder Plugins er betrifft, wie wir ihn testen und wann wir ihn erneut bewerten. Der [Upstream-Abgleich](agents/github-workflow.md#upstream-intake) bleibt der Weg für Übernahmen.

Für konkrete Lernregeln gilt die [Produktspezifikation](v0.9.0/v0.9.0-conceptual-spec.md). Konflikte mit einer bestehenden Entscheidung vor der Umsetzung dem Maintainer vorlegen. Die [Entwicklungsregeln](v0.9.0/WORKFLOW.md) regeln Prüfung und Freigabe.
