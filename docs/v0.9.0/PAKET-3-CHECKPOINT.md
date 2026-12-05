# Paket 3: Merge-Semantik und Pre-Activation

Stand: 2026-12-05. Paketbranch `m0/paket-3-merge-semantics`, Basis `main` / `5d51d0ec`.

## Grenzen und Ablauf

- Nutzerauftrag: T4–T7, TDD und Ponytail. Kein Push, kein Merge nach main. Bei externem Paket-GO auf exakt dem geprüften Commit stoppen.
- Serverachse strikt seriell: T4 → T5 → T6 → T7-Server, je Ticket frischer DeepSeek-Worker im eigenen Worktree auf aktualisierter Paketbasis.
- T7-Legacy unabhängig parallel, ausschließlich `migrate-legacy.ts` und eigene Tests.
- Implementer: OpenCode / OpenRouter `openrouter/deepseek/deepseek-v4.1-flash-1017`, `variant=high`.
- Vor externem Review: Integration, eigene Prüfungen, interner Standards-/Spec-Review. Externer Reviewer GPT 6.2 Sol; Nachreviews nur bestätigte Blocker und betroffene Fix-Pfade.
- Vollständige M0-Suite getrennt und zeitlich vor Typecheck/ESLint. Nur synthetische Temp-Profile. M0-07/08 bleiben UNVERIFIED.
- Vorbestehende Änderungen in `AGENTS.md`, `.scratch/`, `docs/agents/` erhalten und nicht Teil des Pakets.

## Initialer Zwischenstand

Noch kein Ticket integriert. Paket-Code unverändert auf `5d51d0ec`.

Laufende Worker:

- T4: `node:delegated-task:command%3Amcp%3Abaf3ea4b-9827-4487-b9ed-d1c4ea901b1b%3Adelegate-task%3A36f934dc-d5e6-4bf4-871d-404ef243b9d9`.
- T7-Legacy: `node:delegated-task:command%3Amcp%3Abaf3ea4b-9827-4487-b9ed-d1c4ea901b1b%3Adelegate-task%3A223849dc-d7b0-4314-b695-352b5f46f3ba`.

Nächster Schritt: Worker-Abschlussmeldungen lesen, Diff/Red-Green-Nachweise prüfen und einzeln integrieren. Erst danach frischen T5-Worker starten; T7-Legacy darf unabhängig integriert werden.

## Destillierte Verträge für die nächsten Briefs

- T4: `contracts/learner.ts` wertet Korrekturen rückwärts nach Arrayreihenfolge aus. Kein Sortieren nach `at`. `dedupeKey` behält Ziel-ID; eingehende `evidenceIds` remappen. Korrektur-ID mit abweichender Payload kontrolliert ablehnen.
- T5: `planLibraryRestore()` liefert den vollständigen Zielkatalog UND `files: Map<id, Buffer|string>` mit gewählter Quelle. Bestehende IDs dürfen neuere Namen, Ordner und Bytes erhalten. Nicht alten Zielkatalog neu laden/IDs überspringen. Staging von geplantem Baum statt Überschreiben lebender Hardlinks; Dry-run muss denselben Plan prüfen und schreibfrei bleiben.
- T6: `effectiveChatModifiedAt` in `contracts/migration.ts` umfasst Kopf, Side-Chats, Turns und Extraktionen. Graph-Altimport in `server/migration.ts`: Sources nach importedAt plus Extraktionsunion nach startedAt; Organisation erhält Zielplatzierungen und ergänzt fehlende; Positionskonflikte nach updatedAt, bei Gleichstand Ziel bevorzugen.
- T7-Server erst nach T4–T6 und auf T10-Summary-Vertrag (`store/exam-sim-summary.ts`). Physische SQLite-Integrität genügt nicht; JSON-Payloads und Summary vor Aktivierung prüfen, Fehler ohne Zieländerung.
