# C09 · Passwortgeschützte Backup-Exporte

**Plan für einen separaten Umsetzungsschritt.** Die aktuelle App erzeugt weiterhin unverschlüsselte Archive. Das gilt auch für automatische Sicherungen und Kopien im synchronisierten Ordner.

## Umfang

Ein Nutzer kann eine fertige Sicherung zusätzlich als `.tar.gz.age` herunterladen. Die bisherige Sicherung bleibt als Rückweg erhalten. Die Oberfläche erklärt vor dem Export, welche Dateien unverschlüsselt bleiben, und weist darauf hin, dass LearnHarness eine vergessene Passphrase nicht wiederherstellen kann.

Vorgesehen ist der Passphrasenmodus des [age-v1-Formats](https://age-encryption.org/v1). Eine gepflegte Implementierung übernimmt das komplette Format. Vor der Auswahl müssen Streaming, Speichergrenzen, Abbruch, Lizenz und Kompatibilität mit der [age-Referenzimplementierung](https://github.com/FiloSottile/age) nachgewiesen sein. Keine eigene Kryptografie und kein zusätzliches proprietäres Dateiformat.

## Ablauf

1. **Export.** Die Passphrase zweimal eingeben. Die App verschlüsselt die fertigen Archivbytes möglichst direkt im Client. Sie schreibt zunächst eine temporäre Datei und gibt sie erst nach erfolgreichem Abschluss frei. Das bestehende Archiv wird weder überschrieben noch gelöscht.
2. **Import.** Den Dateityp anhand des Inhalts erkennen. Bei age-Dateien die Passphrase lokal abfragen und das Archiv vollständig entschlüsseln und authentifizieren. Vorher darf kein Import starten. Große Dateien unter denselben Größenlimits wie beim regulären Import verarbeiten. Temporäre Klartextdaten isolieren, nach Abbruch, Fehler oder Erfolg entfernen und nach einem Absturz bereinigen.
3. **Vorschau.** Das vollständig geprüfte Archiv über den vorhandenen V2-Import mit unveränderten Integritäts-, Abhängigkeits- und Größenprüfungen einlesen. Auswahl und Bestätigung an dieselben Archivbytes binden. Erst nach Bestätigung eine Schutzkopie erstellen und die vorhandene Wiederherstellung ausführen.
4. **Passphrase.** Nur für den laufenden Vorgang verwenden. Keine Speicherung in Profil, Browser-Speicher, Protokollen, URLs oder Telemetrie. Bei Abbruch Eingabefelder und Referenzen freigeben. Falls ein Client die nötigen Speicher- oder Streamingfunktionen nicht unterstützt, die Funktion dort mit Erklärung deaktivieren.

## Abnahme vor Freigabe

- Gegenseitiger Import und Export mit age sowie Vergleich der ursprünglichen Archivbytes nach dem Entschlüsseln.
- Falsche Passphrase, beschädigte oder abgeschnittene Datei, zu hoher Ressourcenbedarf, Platzmangel und Abbruch an jeder Stufe lassen Profil und vorhandene Archive unverändert.
- Kleines Archiv und mehrteiliger Upload über 64 MiB mit Bibliothek, Anhängen, Graph und Karten. Vollständige und selektive Vorschau und Wiederherstellung mit isolierten Profilen.
- Unverschlüsselte Altarchive, Zeitplan, Vor-Update-Sicherung und Ordnerkopie bleiben kompatibel. Keine automatische Umstellung. Desktop, Chrome und WebKit separat prüfen.
