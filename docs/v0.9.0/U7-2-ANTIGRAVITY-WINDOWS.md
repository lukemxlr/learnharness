# U7.2 – Antigravity unter Windows fortsetzen

**Stand:** 24.12.2026 · **Branch:** `develop/v0.9.0` (lokal, kein Commit, kein Push, keine Releasefreigabe) · **Upstream-Referenz:** LearnHarness `v0.9.3` (`0f4252e2`)

## 1. Umfang und abgeglichene Upstream-Commits

Grundlage ist der Endstand von Upstream `v0.9.3` für die sechs U7.2-Commits:

| Upstream-Commit | Inhalt | Stand im Fork |
|---|---|---|
| `11cae647` (#1466) | Bereinigung des Arbeitsordners nach Prozessende mit Retry | In `src/agent/antigravity/` enthalten und unter Windows geprüft |
| `d09a11ef` (#1389) | Modell-Drift nach `session/set_config_option` vor Prompt-Versand ablehnen | In `src/agent/antigravity/model-selection.ts` enthalten und getestet |
| `8a0c0f60` (#1489) | Leere eigene Arbeitsordner unter Windows wiederverwenden statt abzulehnen | In `src/agent/antigravity/scratch-directory.ts` enthalten und getestet |
| `75c63626` (#1494) | Klare, neutrale Meldung nach nicht genehmigtem nativem Werkzeug | In `acp-agent.ts` / `acp-client.ts` enthalten und getestet |
| `20db6cd9` (#1496) | Deterministischen Arbeitsordner fortsetzbarer Sitzungen erhalten; One-Shot getrennt | In `acp-agent.ts` / `scratch-directory.ts` enthalten und getestet |
| `36bfb33e` (#1522) | Letzte Lernereingabe bei Sitzungs-Wiederaufbau erhalten und automatische Wakes nach Replay-Ablehnung parken | Fehlende Server-Guards per TDD (RED → GREEN) nachgezogen |

## 2. Behobene Server-Lücke aus `#1522`

Bei der Prüfung gegen `36bfb33e` wurden drei fehlende Server-Guards sowie eine abweichende Fehlerantwort im Fork gefunden und per TDD geschlossen:

- `src/server/turn-liveness.ts`: `beginTurn` nutzt jetzt `clearTurnFailureNotice(chatId)` statt `clearTurnFailure(chatId)`, sodass ein aktives `foregroundRequired`-Flag bei Vorbereitungs- oder Speicherfehlern nicht vorzeitig gelöscht wird.
- `src/server/jobs.ts`: `automaticFollowUpAllowed(chatId, agent)` prüft ohne aktiven Agenten `turnRequiresForeground(chatId)` und hält Hintergrund-Wakes nach einer Replay-Ablehnung zuverlässig geparkt.
- `src/server/chat-handler.ts`:
  - Sowohl `steers` als auch `continue` werden bei `turnRequiresForeground(chatId)` einheitlich mit HTTP `403` (statt zuvor `409` für `steers`, was die Wake-Pumpe in eine Retry-Schleife geschickt hätte) vor Vorprüfung und erneut direkt vor `beginTurn` abgewiesen; `continue` liefert dabei die gespeicherte Ablehnungsmeldung (`failedResponseAtEnd`).
  - `registerLiveAgent` und `clearForegroundTurnRequirement` nutzen gemeinsam `!automaticTurn` (`steers` und `continue` heben die Vordergrund-Sperre nicht auf; erst ein expliziter Lernerzug – z. B. nach Anbieterwechsel – löst sie).

## 3. Übertragene und ergänzte Tests auf SQLite und Windows

Alle Laufzeittests laufen auf Windows mit isolierten temporären Profilen (`LH_DATA_DIR`, `LH_AUTH_FILE`) und lokalen Node.js-Kindprozessen als ACP-Fixture (kein echtes `agy.exe`, keine Netzwerk- oder Live-Modellaufrufe):

1. **`tests/antigravity-handoff.test.ts`** (11 Tests): Portierte Original-Unit-Tests für `renderAcpHistoryHandoff` und `selectAcpHistoryHandoff` (Reihenfolge, Kompaktionsschnitt, 64-/256-KiB-Budgets, UTF-8-/Escaping-Zählung, exakte Tool-Call-Zuordnung ohne Duplizierung).
2. **`tests/antigravity-conversation-continuation.test.ts`** (19 Tests): Portiert auf den realen SQLite-Store des Forks (`createSqliteChatStore` + `bootstrapProfileStorage` + `closeAppDb`) sowie `createPluginAgentRecordStore`:
   - Haupt-Lektion in SQLite: native Fortsetzung (`session/resume`) und Sitzungs-Wiederaufbau (`session/new` + Handoff nach Modellwechsel oder Wechsel aus Nicht-AGY-Chat) getrennt geprüft; letzte Eingabe geht weder verloren noch wird sie verdoppelt.
   - Nebenfragen (Side Chats) in SQLite: Modell-/Anbieterwechsel, Kompaktionsschnitt, spoilerfreie offene Aufgabe, Schutz gegen späte Kompaktionsmarker, Kürzung alter Hauptzüge, Fremdsitzungs-Referenzschutz.
   - Managed Plugin-Agenten: Modell-/Anbieterwechsel, unvollständige Tool-Batches außerhalb des Handoffs, genau einmalige Beantwortung ausstehender Eingaben, Kopplung mit vorbereiteten Argumenten, Schema-Ablehnung, atomare Speicherfehler-Sicherheit, Fremdstore-Isolation.
3. **`tests/antigravity-windows-continuation.test.ts`** (5 Tests):
   - **SQLite-Resume-Vertrag & Rollback:** Referenzen bleiben lokal in `kv_state`, werden bei Bearbeitung/Kompaktion invalidiert, fehlerhaftes JSON in `kv_state` wird ohne Verlaufsverlust ignoriert; Abschalten von Antigravity und Löschen der Referenz erhalten den gesamten Verlauf für andere Anbieter.
   - **Windows-Arbeitsordner (`#1466`, `#1489`, `#1496`):** Wiederverwendung desselben deterministischen Ordners über mehrere Züge ohne `EEXIST`; Ablehnung belegter Dateien und Windows-Junctions ohne Löschen der fremden Datei bzw. des Ziels; One-Shot-Bereinigung löscht niemals Arbeitsordner fremder Sitzungen.
   - **Prozessabbruch, Neustart, Modell-Drift, unzulässiges Werkzeug & Abbruch:** Prozessabsturz mitten im Zug, simulierter Neustart mit abgelaufener Referenz (automatischer Wiederaufbau ohne Eingabeverlust/-duplizierung), Modell-Drift (`#1389`), unzulässige native Werkzeuganfrage (`#1494`, neutrale Meldung ohne Pfad-Leak) und Abbruch per `session/cancel` – in allen Fällen bleiben Verlauf und letzte abgeschlossene Antwort in SQLite lesbar.
   - **TDD-Nachweis `#1522` (RED → GREEN):** `beginTurn` bewahrt `foregroundRequired`, `automaticFollowUpAllowed` parkt Idle-Wakes, und `handleChatInput` über SQLite verweigert übergroße Eingaben (> 192 KiB Prompt-Budget) vor dem CLI-Start, speichert die Eingabe dauerhaft, blockt `steers` und `continue` mit `403` und entsperrt nach explizitem Wechsel auf einen anderen Anbieter.

## 4. Frische Prüfergebnisse (Windows 11, Node 24)

| Prüfung | Ergebnis |
|---|---|
| `tests/antigravity-*.test.ts` (8 Dateien) | ✅ 83 bestanden, 0 fehlgeschlagen, 1 übersprungen (POSIX-Prozessgruppen-Test unter Windows) |
| Gezielte Nachprüfung `tests/antigravity-windows-continuation.test.ts` | ✅ 5/5 bestanden |
| Regressionstests (`jobs`, `turn-recovery`, `side-chat-cli-budget`, `settings-body`, `upstream-transfer`, `plugin-agents`) | ✅ 126/126 bestanden |
| `npx eslint` (alle 6 geänderten/neuen U7.2-Dateien) | ✅ 0 Fehler, 0 Warnungen |
| `npm run typecheck` (`tsc --noEmit`) | ✅ 0 Fehler |
| `graphify update .` | ✅ Aktualisiert (Exit 0) |

## 5. Rücknahme / Rollback

Bei Problemen in einer Sitzung lässt sich Antigravity in **Settings → Providers → External CLI** ausschalten oder die Lektion auf einen anderen Anbieter umstellen. Gespeicherte Nachrichten und Antworten bleiben in SQLite vollständig lesbar; lokale Fortsetzungsreferenzen in `kv_state` werden nicht exportiert und können ohne Verlaufsverlust verworfen werden.

## 6. Offene Punkte

- **Echte `agy`-CLI unter Windows:** Auf diesem Rechner ist keine offizielle `agy.exe` installiert; Live-Anmeldung und echte ACP-Sitzungen mit `agy` stehen noch aus.
- **Physisches iPad mit Safari über lokalen PC:** Wiederverbinden, Abgabe und Abbruch über den laufenden PC in Safari sind erst nach geklärter Live-Nutzung und Geräteabnahme prüfbar und bleiben ausdrücklich offen.
- **Keine Releasefreigabe:** Keine Versionsänderung, kein Commit, kein Push; Beta 2 bleibt zurückgestellt.
