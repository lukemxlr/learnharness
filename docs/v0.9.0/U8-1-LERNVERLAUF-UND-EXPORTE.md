# U8.1 – Lernverlauf und Exporte

**Stand:** 24.12.2026 · **Branch:** `develop/v0.9.0` (lokal, kein Commit, kein Push, keine Releasefreigabe) · **Upstream-Referenz:** LearnHarness `v0.9.3` (`0f4252e2`)

## 1. Abgeglichene Upstream-Commits

| Upstream-Commit | Inhalt | Entscheidung im Fork |
|---|---|---|
| `7deda93c6` (#1125) | Gewählte Optionen in Markdown-Exporten beim Namen nennen (statt `[object Object]`) | ✅ Übernommen |
| `0501a6b54` (#1217) | Denkwege (`thinking`, `readingThinking`, Practice-Notizen), Antworten, Sicherheit (`confidence`), aufgelöste Erklärungen und Zeitstempel mit lokaler Zeitzone + UTC-Offset | ✅ Übernommen |
| `e54fa08fc` (#1148) | Deutsche Umlaute und nicht-lateinische Titel im `filename*`-UTF-8-Dateinamen erhalten (inkl. 60-Zeichen-Begrenzung und ASCII-Fallback) | ✅ Übernommen |
| `d3e6da7af` (#1228) | Führende Code-Fences in Fragetexten sicher kapseln | ✅ Übernommen |
| `c649be05e` (#1473) | Führende Markdown-Blöcke (Tabellen, Codeblöcke, Fußnoten, Listen, Mathe) in markierten Quiz-Optionen erhalten | ✅ Übernommen |
| `532e7d2a7` (#1428) | `query_sessions` (Worker-Thread + flüchtige In-Memory-SQLite-Projektion über flache Chat-JSONs) | ⏸ Bewusst zurückgestellt (Bewertung in Abschnitt 3) |
| `49deacd50` (#1442) | `grep_sessions` (Volltextsuche auf derselben JSON-Worker-Infrastruktur) | ⏸ Bewusst zurückgestellt (Bewertung in Abschnitt 3) |

## 2. Umgesetzte Export-Verbesserungen (TDD: RED → GREEN)

- `src/core/answer-presentation.ts`: `answeredOptionLetters` und `answerForPresentation` unterstützen jetzt auch historische/partielle Antwortdatensätze (inkl. älterer String-Antworten), ohne bestehende Modell- oder Side-Chat-Projektionen zu verändern.
- `src/core/session-markdown.ts`:
  - Neuer Opt-in-Modus `learnerRecord: true` (ausschließlich für den Export; Modell- und Side-Chat-Dokumente bleiben bytegleich).
  - Exportiert Erstellungszeit und jeden Block mit lokaler Zeitangabe inkl. Sekunden und numerischem UTC-Offset (auch über Sommer-/Winterzeitwechsel hinweg).
  - Zeigt gewählte und korrekte Optionen in gespeicherter Anzeigereihenfolge, Sicherheit (`Confidence`, inkl. `0 %`), `Reading thinking`, `Thinking`, `Practice`-Denknotizen sowie aufgelöste Erklärungen/Musterlösungen – ohne Modell-Reasoning oder unaufgelöste Lösungen preiszugeben.
  - Kapselt Lerner-Markdown (inkl. ungeschlossener Code-Fences und Überschriften) sowie führende Blockelemente in Quiz-Optionen sauber über `mdast-util-from-markdown` + `micromark-extension-math`.
- `app/api/chats/[id]/markdown/route.ts`: Aktiviert `learnerRecord: true` mit `createdAt` und liefert sowohl ASCII-Fallback (`filename="..."`) als auch RFC-5987-UTF-8-Dateinamen (`filename*=UTF-8''...`, z. B. für deutsche Umlaute wie `übung-äquivalenz-maßtheorie.md` oder nicht-lateinische Skripte).

## 3. Bewertung von `query_sessions` (#1428) und `grep_sessions` (#1442)

Gemäß U8-Leitlinie (*„Bei fehlendem Nutzen oder ohne reproduzierten Fehler bleibt der bisherige Stand bestehen“*) wurden beide Suchwerkzeuge gegen die bestehende SQLite-Architektur des Forks bewertet:

- **Architekturunterschied:** Upstream speichert Chats als flache JSON-Dateien ohne eigenes Lerngedächtnis und lädt sie daher pro Anfrage in einem Worker-Thread (~2.100 Zeilen inkl. drei neuer `.cjs`-Bundles) in eine temporäre In-Memory-SQLite-Datenbank.
- **Bereits vorhanden im Fork:** Unser Fork speichert Sitzungen bereits persistent in SQLite (`learnharness.db`) und besitzt mit **M1 (`src/server/learner-memory.ts`)** ein strukturiertes Lerngedächtnis (Kompetenzen, deterministische `recordTurnEvidence`, Watchpoints, Beobachtungen, `buildTutorMemoryBriefForChat`) sowie **M2 (`activity-index`)** und zielgebundene Bibliotheksfreigaben.
- **Risiken einer 1:1-Übernahme:** Der Upstream-Scanner liest flache JSON-Dateien (`src/store/chats.ts`) statt unserer SQLite-Wahrheit (`stores.chatStore`), kennt weder unsere `memoryDisabled`-Isolation (*Fresh Practice*) noch unsere Lernziel-Grenzen (`excludedTopics`), und bringt erheblichen Pflege- und Build-Aufwand mit.
- **Empfehlung:** Nicht 1:1 aus Upstream übernehmen. Falls später eine explizite Volltextsuche über frühere Transkripte benötigt wird, sollte sie als dünnes, separat abschaltbares Read-only-Tool direkt auf `stores.chatStore` (SQLite) entstehen – mit strikter Beachtung von `memoryDisabled`, erlaubtem Profil und Ausschluss gelöschter Sitzungen.

## 4. Frische Prüfergebnisse (Windows 11, Node 24)

| Prüfung | Ergebnis |
|---|---|
| `tests/markdown-export.test.ts` (SQLite-gestützt) + `tests/session-markdown.test.ts` | ✅ 76/76 bestanden (vorher RED auf fehlenden Features) |
| Erweiterter Regressionstestlauf (`markdown-export`, `session-markdown`, `plugin-question-projection`, `side-plugin-assessments`, `side-chat`, `coverage`) | ✅ 135/135 bestanden |
| `npx eslint` (alle 5 geänderten U8.1-Dateien) | ✅ 0 Fehler, 0 Warnungen |
| `npm run typecheck` (`tsc --noEmit`) | ✅ 0 Fehler |
| `graphify update .` | ✅ Exit 0 |

## 5. Rücknahme und Grenzen

- **Rücknahme:** Die Export-Änderungen sind auf 3 isolierte Dateien (`src/core/answer-presentation.ts`, `src/core/session-markdown.ts`, `app/api/chats/[id]/markdown/route.ts`) begrenzt und vollständig ohne Daten- oder Schema-Auswirkung rücknehmbar.
- **Offen:** Dateidownload-Check in Safari auf einem physischen iPad (UTF-8-Dateiname mit Umlauten) bleibt Teil der späteren Geräteabnahme. Keine Versionsänderung, kein Commit, kein Push; Beta 2 bleibt zurückgestellt.
