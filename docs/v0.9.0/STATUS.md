# LearnHarness v0.9.0 – Stand und Übergabe

**13.12.2026 · M0 und M1 abgeschlossen (`Ready for Release`).** `origin/develop/v0.9.0` trägt den abgenommenen M1-Stand (`c52eda1b` / Doku `b0474aa8`); `origin/main` bleibt unverändert auf `3f5a8090`. Nächster erlaubter Produktabschnitt nach gesondertem Auftrag ist **M2 (A04–A05, [#17](https://github.com/lukemxlr/learnharness/issues/17))**. Die Veröffentlichung von v0.9.0 steht aus.

- [Produktspezifikation und Entscheidungen](./v0.9.0-conceptual-spec.md#produktentscheidungen) (E1-A, E2-A, E3-A) · [Plan für M1–M5](./v0.9.0-implementation-plan.md) · [Entwicklungsworkflow](./WORKFLOW.md) · [GitHub Project](https://github.com/users/lukemxlr/projects/1)

## Abgeschlossene Stände auf `develop/v0.9.0`

| Abschnitt | Geprüfte SHA (Doku) | Status | Wesentliche Nachweise und Referenzen |
|---|---|---|---|
| **M0 · [#15](https://github.com/lukemxlr/learnharness/issues/15)** | `caf2bf90` (`c07eb0fd`) | Geschlossen · `Ready for Release` | SQLite-Fundament, Migration, V2-Backup/Merge, Windows/Linux-Plattformabnahme. Maßgeblich: [M0-08 §23](./M0-08-CHECKPOINT.md#23-integration-und-formaler-m0-abschluss-2026-12-12), [Reviewprotokoll](./m0-audit/REVIEWS.md), [C1-Betriebsvertrag](./m0-08/B1-updater-operating-contract.md), [M0-Statushistorie](https://github.com/lukemxlr/learnharness/blob/c07eb0fd64345d82b695bb0257f460984543043e/docs/v0.9.0/STATUS.md). |
| **[#36](https://github.com/lukemxlr/learnharness/issues/36) · Infra PR #29** | `7cd88596` (`308376ee`) | Integriert | Sync ab `main` (`3f5a8090`); gezielte Tests, Typecheck, Lint und unabhängiges GO. |
| **[#30](https://github.com/lukemxlr/learnharness/issues/30) · Plugin-Zugangsdaten** | `9d8ba918` (`117f43eb`) | Integriert (Vor-RC erfüllt) | Guard-/Backup-/Migration-Schutz äquivalent zu `f1d60bd2`; Vollsuite auf `a9373c20` (6195 pass / 0 fail / 9 skipped) + `migration.test.ts` 16/16, Typecheck, Lint und kumulatives GO auf `9d8ba918`. |
| **D9 · Agentenleitfäden** | `fd96d231` (`93c2f919`) | Integriert | `AGENTS.md` und [`docs/agents/`](../agents/github-workflow.md); unabhängiges GO. |
| **M1 · [#16](https://github.com/lukemxlr/learnharness/issues/16) (A01–A03)** | `c52eda1b` (`b0474aa8`) | Geschlossen · `Ready for Release` | Kumulatives M1-Gesamt-GO auf `c52eda1baa75ab397b49e906dbba3cdba7b17f03` (Meilenstein M1 geschlossen). Kombinierte Evidenz: 34/34 gezielte Tests (`a02-target-attribution` 11/11, `a03-evidence` 22/22, `backup-crash-recovery` 1/1), `tsc --noEmit` und gezieltes ESLint (je 0 Fehler) auf `c52eda1b`; 74/74 gezielte Tests inkl. aller 9 behobenen Settings-Testregressionen auf `49e7dce2`; Zwei-Prozess-Verbundprobe und Vorabnahmen A01 (`ecf8c32e`), A02 (`9921f430`), A03 (`b90cc297`). [Ausführliche M1-Historie](https://github.com/lukemxlr/learnharness/blob/b0474aa8655efed92a8ba84d232c15cae310ef61/docs/v0.9.0/STATUS.md). |

## Gültige Produktentscheidungen (M1)

- **Getrennte Namespaces (A02, 12.12.2026):** Kompetenz-IDs und Graph-Propositions-IDs bleiben getrennt; Kompetenz-Targets funktionieren ohne Graph, die Graph-Mastery-Spur bleibt ohne automatische Kompetenzgutschrift erhalten.
- **Fail-closed bei Mehrdeutigkeit (A02):** Keine pauschale Kompetenzgutschrift bei mehrdeutiger Zuordnung (einschließlich bewerteter Teach-/Plugin-Fragen); Interaktionen und Nachweise bleiben erhalten, Gutschrift und Watchpoint-Abschluss entfallen.
- **Extraktions-Standard (A02):** Bestehende Profile (mit `settings.json` v1, dateilos bei Bootstrap oder nach Live-Replace-Restore) behalten ihre wirksame Einstellung (`graph.enabled = true`, sofern nicht explizit aus); nur neue Profile starten ohne automatische Extraktion. Manuelle Extraktion bleibt unberührt.

## Bestandsgrenzen, offene P3-Hinweise und Prüfgrenzen

- **M0-Grenzen:** Das alte Offline-Werkzeug für v0.8-JSON besitzt keine Gesamttransaktion über alle Dateien (für SQLite gilt V2). Einzelne abgebrochene Altclient-Uploads können verwaist zurückbleiben — daraus folgt keine Freigabe zur automatischen Löschung in M2.
- **Offene nicht-blockierende P3-/Folgepunkte:**
  - `#30`: Ausgeschlossene Referenzen können beim Restore zusätzlich `skipped_orphan` melden.
  - `M1/A02`: Eine handbearbeitete, komplett *versionslose* `settings.json` würde im Replace-Staging (`sanitizeStagedSettingsJson` in `src/server/backups-v2.ts:4213`) vor dem Lazy-Stempel auf v2 gehoben; reguläre v1-Dateien (`version: 1`) sind nicht betroffen.
  - `M1/A02` (Folgepakete, keine neuen Anforderungen): doppelte Graph-Namen (`chains.ts` first-match) bei A09/A10 prüfen, falls dort angefasst; `roadmapNodeId`-Graphsession bei A04-Starts mitprüfen; korrupte Settings-Datei behält Factory-Vertrag.
- **Prüfgrenzen M1:** Keine erneute Vollsuite und keine neuen Build-, Plattform- oder Live-Modellproben auf `c52eda1b`. Remote-CI für `c52eda1b`/`b0474aa8` war `UNVERIFIED` (Push-CI für `develop/v0.9.0` greift erst ab dem folgenden Workflow-Update).
- **Offene Epics:** [#17 (M2)](https://github.com/lukemxlr/learnharness/issues/17), [#18 (M3)](https://github.com/lukemxlr/learnharness/issues/18), [#19 (M4)](https://github.com/lukemxlr/learnharness/issues/19) und [#20 (M5)](https://github.com/lukemxlr/learnharness/issues/20) bleiben bis zur jeweiligen Einzelbeauftragung offen.
