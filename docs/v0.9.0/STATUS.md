# LearnHarness v0.9.0 – Stand und Übergabe

**12.12.2026 · M0 abgeschlossen · Planung für M1–M5 genehmigt.** Die Freigabe umfasst die Produktspezifikation, die Reihenfolge A01–A10 und den risikobasierten Workflow. Die Umsetzung ist weder beauftragt noch begonnen.

- [Produktspezifikation und Entscheidungen](./v0.9.0-conceptual-spec.md#produktentscheidungen) – E1-A zum Löschen verknüpfter Dateien, E2-A zum Fortsetzen von Lektionen und E3-A zu Karten mit entferntem Graph-Knoten.
- [Plan für M1–M5](./v0.9.0-implementation-plan.md) – empfohlener erster Produktabschnitt A01–A03, erste durchgängige Lernprobe nach A07.
- [Entwicklungsworkflow](./WORKFLOW.md) – Prüftiefe, kombinierte Evidenz bei kleinen Nachfixes, Benchmarks als Orientierung und Freigaben. Das [GitHub Project](https://github.com/users/lukemxlr/projects/1) führt den laufenden Arbeitsstatus.

## M0 bleibt geschlossen

Der Maintainer hat das kumulative GO auf `caf2bf90d290c2ec11b324cd9b6b8d2f679b649a` akzeptiert. Der lokale Fast-Forward erfolgte bis `276294fe`. Der [Abschlussstand](https://github.com/lukemxlr/learnharness/commit/c07eb0fd64345d82b695bb0257f460984543043e) auf `develop/v0.9.0` enthält gegenüber dem geprüften Baum ausschließlich Ergebnisdokumentation. [#15](https://github.com/lukemxlr/learnharness/issues/15) ist geschlossen und steht auf `Ready for Release`. Die Veröffentlichung von v0.9.0 steht aus. Die stabile Linie `origin/main` blieb beim M0-Abschluss auf `3f5a8090`.

Maßgeblich sind [M0-08 §23](./M0-08-CHECKPOINT.md#23-integration-und-formaler-m0-abschluss-2026-12-12) und das [Reviewprotokoll](./m0-audit/REVIEWS.md). Plattformnachweise gelten für die dort benannten Prüfstände. Der [C1-Betriebsvertrag](./m0-08/B1-updater-operating-contract.md) und der dokumentierte Hinweis zum manuellen Rebuild bleiben bestehen. Die [frühere Statushistorie](https://github.com/lukemxlr/learnharness/blob/c07eb0fd64345d82b695bb0257f460984543043e/docs/v0.9.0/STATUS.md), [Audit](./m0-audit/m0-code-review-report.md) und [M0-07-Checkpoint](./M0-07-CHECKPOINT.md) sind Referenzen für konkrete Rückfragen.

**Bestandsgrenzen.** Das alte Offline-Werkzeug für v0.8-JSON besitzt keine Gesamttransaktion über alle Dateien. Für SQLite-Profile gilt der V2-Pfad. Einzelne Uploads abgebrochener Altclient-Importe können ohne Verknüpfung zurückbleiben. Daraus folgt keine Freigabe zur automatischen Löschung in M2. Neue konkrete Defekte erhalten einen abgegrenzten Nachweis im betroffenen Paket.

## Getrennte Aufträge nach M0

Die Voraussetzung „M0 integriert“ ist erfüllt. Jeder folgende Auftrag behält seine eigene Sitzung, Abnahme und Freigabe. Die drei Arbeiten sind keine pauschale Startsperre für M1.

| Auftrag | Abgrenzung und noch erforderlicher Nachweis |
|---|---|
| [#36 · Infrastrukturabgleich](https://github.com/lukemxlr/learnharness/issues/36) | [PR #29](https://github.com/lukemxlr/learnharness/pull/29) ist auf der stabilen Linie gemergt. Lokaler Sync-Stand auf Branch `sync/issue-36-infra-pr29` ab `cc01e861` vorbereitet: `663f37f1` → `3c665ad2`, `820894ad` → `37beee53` (jeweils inhaltsgleich, `range-diff` „=“); `ec33da9e` leer übersprungen, da die dynamische Datumslogik auf der v0.9.0-Linie bereits identisch vorhanden ist. Baumvergleich gegen das `main`-Ergebnis (`3f5a8090`): acht der neun berührten Dateien identisch; `tests/wave3-dashboard-and-flashcards.test.ts` nur um die M0-Bootstrap-Zeilen abweichend. Gezielte Prüfungen auf dem Sync-Stand: `startup-messages` 8/8, `wave3-dashboard-and-flashcards` 4/4, gezieltes ESLint 0 Fehler, Typecheck 0 Fehler, Dependabot-YAML parsebar, `artifacts/` + `.scratch/` per `git check-ignore` abgedeckt. Keine volle Suite (keine Produktcode-Änderung; PR-#29-CI auf `main` war vollständig grün). Unabhängiges Read-only-Review: **GO auf `7cd88596eb4fadc8433cc417a0311d4a99856bef`**, vom Maintainer am 12.12.2026 akzeptiert. Die Integration nach `develop/v0.9.0` erfolgte per Fast-Forward auf diesen Stand (einschließlich dieses Ergebnis-Doku-Commits; der Code-Baum ist gegenüber dem geprüften Stand unverändert) und wurde gepusht; `origin/main` (`3f5a8090`) blieb unverändert. |
| [#30 · Schutz von Plugin-Zugangsdaten](https://github.com/lukemxlr/learnharness/issues/30) | Kein separater v0.8.3-Release geplant. Der isolierte Stand `f1d60bd2` ist lokal gesichert und nur dort abgenommen. Die Anpassung an v0.9.0 einschließlich der vereinbarten Änderungen an Migration, Export und Unterstützung alter Sicherungen steht separat aus. Betroffene und volle Suite, Äquivalenznachweis und unabhängiges GO auf der neuen Integration sind **vor dem RC erforderlich**. |
| D9 · Agentenleitfäden | `AGENTS.md` und `docs/agents/` einschließlich des vorbereiteten GitHub-Leitfadens bleiben einem eigenen geprüften Dokumentationscommit vorbehalten. Die alte M0-Notiz zum Schutz fremder Dateien ist kein dauerhafter Ausschluss. Bei D9 den Verweis auf §20 des Infrastrukturplans an §24 anpassen und den Statusabgleich aus §23 erhalten. |

Empfohlen ist der Abgleich #36 vor der Übernahme von #30, da dessen Ausgangsstand bereits PR #29 enthält. Das ist eine Reihenfolge zur Konfliktvermeidung. Nur #30 hat unter diesen drei Arbeiten eine ausdrückliche Vor-RC-Bedingung.

## Übergabe der genehmigten Planung

Am 12.12. standen die [Epics #16–#20](./v0.9.0-implementation-plan.md#abgleich-mit-github) auf `Planning`. Ihre Texte und die zugehörigen Meilensteine beschreiben noch den früheren Umfang. Die Planfreigabe ändert diesen Status nicht.

Nach unabhängiger Prüfung des Dokumentationscommits bleiben Integration, Push und GitHub-Schreibzugriffe gesondert freizugeben. Erst wenn die geprüfte Fassung öffentlich erreichbar ist, die Epic-Verweise und Kurzbeschreibungen abgleichen. Für den Beginn von A01–A03 ist ein eigener Arbeitsauftrag erforderlich.
