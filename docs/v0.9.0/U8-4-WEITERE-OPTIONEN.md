# U8.4 – Weitere Optionen (Graph, Flashcards, Rich Code Blocks)

**Stand:** 24.12.2026 · **Branch:** `develop/v0.9.0` (lokal, kein Commit, kein Push, keine Releasefreigabe) · **Upstream-Referenz:** LearnHarness `v0.9.3` (`0f4252e2`)

## 1. Bewertung und Umsetzung der U8.4-Commits

| Upstream-Commit | Bereich | Befund im Fork | Entscheidung |
|---|---|---|---|
| `7ce1864d` (#1464) | Flashcards FSRS-Scheduler (*Good* überspringt Lernschritt) | ✅ Bereits im Fork durch Commit `59bbd0e8` behoben | **Verifiziert** (`plugins/flashcards/tests/scheduler.test.cjs`: 18/18 grün) |
| `8a42a2f4` (#1149) | Graph-Physik: Gespeichertes Layout springt beim Laden der Physik-Einstellungen | ✅ Reproduziert (`setPhysicsTuning` heizte Sim beim Laden immer neu auf) | **Behoben** (`components/graph-canvas.ts`, `components/graph-view.tsx`) |
| `ff3e84db` (#1300) | Graph-Kettensimplifikation: Unabhängige Beweisketten bei fehlenden Co-Prämissen | ✅ Reproduziert (`simplifyChains` verwarf unabhängige Ketten und Zyklus-Einstiege) | **Behoben** (`src/core/graph.ts` `derivesPremises`-Nachweis) |
| `a0fbabaf` (#1504) | Rich Code Blocks: Nackte TikZ-Umgebungen (`tikzpicture`, `tikzcd`, `circuitikz`) ohne `\begin{document}` | ✅ Reproduziert (`prepareTexSource` wickelte nackte TikZ-Blöcke nicht ein) | **Behoben** (`plugins/rich-code-blocks/src/tex-source.ts` + Core-Plugin-Build) |
| `a762701d` (#970) | Graph-Extraktions-Readiness (14 Dateien, +1.421 Zeilen inkl. `chatgpt-bridge.ts`/`sidebar.tsx`) | ➖ Kein reproduzierter Hänger im Fork; Fork besitzt eigene M0-Class-A-Locks und M1-Lerngedächtnis | **Bewusst zurückgestellt** |
| `89760d74` (#1508) | DeepSeek Search als zusätzliche Such-Engine | ➖ Nur bei konkretem Bedarf einplanen (gemäß U8.4-Plan) | **Bewusst zurückgestellt** |

## 2. Frische Prüfergebnisse (Windows 11, Node 24)

| Prüfung | Ergebnis |
|---|---|
| TDD-RED-Vorprüfung (`#1149`, `#1300`, `#1504`) | ✅ Alle erwarteten Fehler vor dem Fix reproduziert |
| `tests/extraction.test.ts` (inkl. 6 neuer `#1300`-Kettentests) | ✅ 88/88 bestanden |
| `tests/graph-physics-tuning.test.ts` + `tests/graph-physics-layout.test.tsx` + `plugins/rich-code-blocks/tests/tex-source.test.ts` | ✅ 14/14 bestanden |
| `plugins/flashcards/tests/scheduler.test.cjs` | ✅ 18/18 bestanden |
| `npx eslint` (alle geänderten/neuen U8.4-Dateien) | ✅ 0 Fehler, 0 Warnungen |
| `npm run typecheck` (`tsc --noEmit`) | ✅ 0 Fehler |
| `graphify update .` & `git diff --check` | ✅ Exit 0 |

## 3. Rücknahme und nächste Schritte

- Alle drei Änderungen (`src/core/graph.ts`, `components/graph-canvas.ts`/`graph-view.tsx`, `plugins/rich-code-blocks/src/tex-source.ts`) sind klein, isoliert und ohne Schema-Änderung einzeln rücknehmbar.
- Keine Versionsänderung, kein Commit, kein Push; Beta 2 bleibt zurückgestellt.
- **Als Nächstes empfohlen:** **U8.3 (Pi-SDK `1.5.2 → 1.10.0` + Modellkatalog-Refresh `#1166`)**, danach **`#1559` (`registerTranscriptEntryAction`)** für Plugin-Aktionsbuttons an Verlaufsblöcken.
