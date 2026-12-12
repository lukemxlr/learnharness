# M0 Audit — Externe Review-Ergebnisse

Konsolidiertes Protokoll aller unabhängigen externen Reviews für **Meilenstein 0 (SQLite-Fundament vor M0-07)**.  
Prüfmodell bislang: **GPT 6.2 Sol** (read-only Prüfung inkl. eigener Reproduktionen auf isolierten Temp-Profilen).

---

## 1. Initial-Audit `M0-01` bis `M0-06b` (`514a771b^..86be9a70`)

- **Datum:** 2026-12-03
- **Ergebnis:** **NO-GO für M0-07**
- **Vollbericht (unverändert):** [`m0-code-review-report.md`](./m0-code-review-report.md)
- **Kernaussage:**
  - Isolation gegenüber Live-Stores gewahrt (`config.ts`, `src/server/stores.ts` unberührt).
  - **16 zwingende Vor-M0-07-Befunde** (`3.1`–`3.13` = 13 + `4.2`–`4.4` = 3; die Zusammenfassungszeile des Originalberichts schrieb versehentlich „15“), darunter reproduzierter Lost Update bei parallelem Schreiben, Windows-Dry-Run-Mutation, Legacy-Migrations-Überschreibung, Anhangsintegrität, Merge-Semantik und Budget-/Streaming-Lücken.
  - **5 verbindliche M0-07/M0-08-Pflichtbedingungen** (`4.1`, `5.1`–`5.4`), ausdrücklich nicht vorzuziehen.

---

## 2. Re-Reviews Paket `3.1–3.3` (Gate P0 → Commit `fa6ca3b3`)

- **Datum:** 2026-12-03 bis 2026-12-04
- **Prüfrunden:**
  1. **Re-Review Audit Fixes `3.1–3.3`:** **NO-GO** — verwaiste Lock-Übernahme durch zwei Prozesse, später SQLite-Write nach letztem Merge-Abgleich, offene Dry-Run-Kanten.
  2. **Re-Review Korrekturpaket (`COPYFILE_EXCL`, Dry-Run, Offline-Lock-Recovery):** **NO-GO** — `COPYFILE_EXCL` & atomare Legacy-Veröffentlichung bestätigt, aber Dry-Run-SHM-Änderung bei geöffnetem Profil und Offline-Recovery-Löschblock noch nachzubessern.
  3. **Gezielter Re-Review `docs/setup-and-operation.md` §6.4 & Abschlussprüfung:** **GO** — Windows-Löschblock bestand alle 8 simulierten Fälle (laufwerksrelative Pfade & Attributfehler stoppen Löschung), Next.js-Ladereihenfolge für `desktop:dev` bestätigt.
- **Ergebnis:** **GO — in `main` integriert bei `fa6ca3b3`**
- **Verifikation vor Commit:** 60/60 betroffene M0-Tests grün (`m0-01`, `m0-05`, `m0-06a`, `m0-06b`, `m0-audit-fixes-3-1-to-3-3`, `m0-audit-dryrun-hardening`, `m0-audit-wal-recovery`), `npx tsc --noEmit` und ESLint 0 Fehler.

---

## 3. Review & Re-Review `T1` (`3.13`) & `T2` (`3.4`) (→ Commit `b1829546`)

- **Datum:** 2026-12-04
- **Runde 1 (`T1` `e1c82c88`, `T2` `5d3f1a80`):** **NO-GO für beide**
  - **Blocker T1 & T2:** Regulär hochladbare Anhänge namens `notes.extracted.json` und `meta.json` wurden fälschlich als Cache bzw. Metadaten herausgefiltert/abgewiesen.
  - **Blocker T2:** Dry-Run-Merge und Live-Merge reagierten uneinheitlich bei einer Zielpfadkollision (leeres Verzeichnis am Binär-/Metadatenpfad).
- **Runde 2 (`T1` `e1c86be0`, `T2` `d5ca9d0c`):** **GO für beide**
  - **T1 (`e1c86be0`) — GO:** `notes.extracted.json` und `meta.json` werden in Legacy- und SQLite-Profilen als reguläre Anhänge erkannt (Inspect, Vorschau inkl. HTTP-Mock, Safety-Copy bytegenau, Vorab-Upload verifiziert); echte PDF-Extraktionscaches bleiben ausgeschlossen. **22/22 Tests grün.**
  - **T2 (`d5ca9d0c`) — GO:** V2-Export und Replace-/Merge-Restore behandeln beide Dateinamen bytegenau; Dry-Run und Live-Merge lehnen Kollisionen am Binär- und Metadatenpfad identisch ab; echte Caches bleiben ausgeschlossen. **16/16 Tests grün.**
  - **Offene befristete Ausnahme:** `_allowPreUploadedTargetAttachments: true` in `src/server/backups-v2.ts` (`importChunkedProfileV2Async`) bleibt ausdrücklich bis `T11` bestehen.
- **Ergebnis:** **GO — in `main` integriert bei `b1829546`** (kombinierter Lauf auf `main`: **68/68 Tests grün**, `tsc` & ESLint 0 Fehler).

---

## Paket-Reviews (nach Freigabe des Workflows)

| Paket | Tickets | Geplantes Review-Gate | Status |
|---|---|---|---|
| **Paket 1** | `T3` (`4.2`), `T8` (`3.11`) | 1 externer Paket-Review (Diff ab `main`) | GO auf exakt `2cbca5f9`; per Fast-Forward in main integriert, abgeschlossen |
| **Paket 2** | `T9` (`3.12`), `T10` (`4.4`) | 1 externer Paket-Review + gezielte Nachreviews bestätigter Blocker | GO-Kette bis exakt `1d40751e`; per Fast-Forward in main integriert, abgeschlossen |
| **Paket 3** | `T4` (`3.6`), `T5` (`3.7`), `T6` (`3.8`), `T7` (`3.9`) | 1 externer Paket-Review + gezieltes Nachreview bestätigter Blocker | GO-Kette bis exakt `a4ddcfc5`; per Fast-Forward in main integriert, abgeschlossen |
| **Paket 4** | `T11` (`3.5` + Transport `3.10`) | 1 verpflichtender externer Paket-Review + gezielte Nachreviews bestätigter Blocker | GO-Kette bis exakt `d0b95c36`; per Fast-Forward in main integriert, abgeschlossen |
| **Paket 5** | `T12` (`4.3` + Merge-Deckel `3.10`) | 1 verpflichtender externer Abschluss-Review vor M0-07 + gezielte Nachreviews bestätigter Blocker | GO-Kette bis exakt `e19783f7`; per Fast-Forward in main integriert, abgeschlossen |


## Paket 1: externer Abschlussreview auf aa3b9fd1

- Datum: 2026-12-05; Reviewer: GPT 6.2 Sol; Basis: `main` @ `c59791060d3175b11802a371424c6c0518983ad6`.
- Ergebnis: **NO-GO** auf `aa3b9fd127ceb017a27cd3940e35b4bcfd8c4adb` trotz 157/157 gruener M0-Tests, TypeScript und ESLint.
- Reproduzierte Blocker: V1-Multipart aktiviert Library vor fehlgeschlagenem Core-Import; kanonische Extracted-Anhangsausnahme umgeht Secret-Filter; doppelte ausgeschlossene V1-Library-Eintraege schw?chen die Anzahlpruefung; reservierte Konsolennamen CONIN$/CONOUT$ passieren TAR-Validierung.
- Kleine Korrekturen und Regressionstests im Paket-Checkpoint dokumentiert; gezielter externer Re-Review auf neuem Commit erforderlich.
- Allgemeine V1-Merge-Gesamttransaktion vorbestehend und separat; M0-07/08 UNVERIFIED. Kein Merge, kein Push.

## Paket 1: gezielter Re-Review — externes GO auf 2cbca5f9

- Datum: 2026-12-05; Reviewer: GPT 6.2 Sol; gepruefter Commit: `2cbca5f9afbf71a927a5f5a0d9bc1ade16f267fc` auf `m0/paket-1-paths-and-filters`.
- Ergebnis: **Externes GO fuer Paket 1**. Alle vier bisherigen Blocker geschlossen; keine direkte Regression der Korrekturen im gezielten Re-Review gefunden.
- V1-Merge-Reihenfolge: Eigene EACCES-Pruefungen bestaetigen Multipart-Library nach Core-Import und Inline-JSON-Library vor Core-Import, einschliesslich erneutem Lesen der Library nach dem Fehler.
- V2-Anhangsfilter: Kanonische `.extracted.json`-Originale umgehen nur die Suffixpruefung; Secret-, Index- und Temp-Filter bleiben aktiv. Eigene V1-/V2-Restores erhalten regulaeres `review.EXTRACTED.JSON` bytegenau.
- Ausgeschlossene Library-Eintraege: IDs und Pfade werden vor Ausschluss registriert; gueltige ausgeschlossene Unterbaeume bleiben toleriert, doppelte IDs und unreferenzierte Dateien werden in Merge-/Replace-Vorschauen abgewiesen.
- TAR-Konsolennamen: `CONIN$`/`CONOUT$` sind unabhaengig von Grossschreibung, Erweiterung und Pfadposition gesperrt; Extraktion laesst Staging leer. Aehnlich benannte regulaere Dateien bleiben pack-/entpackbar.
- Eigene Reviewer-Verifikation: **44/44 gezielte Repository-Tests**, keine Skips; zusaetzliche synthetische Pruefungen mit isoliertem `LH_DATA_DIR`; `git diff --check` gegen `main` sauber. **162/162 M0-Tests**, TypeScript, Paket-ESLint und Rot/Gruen-Nachweise stammen vom vorangegangenen Orchestrator-Lauf.
- [Originaler Re-Review](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A07ffc19c-76a7-4070-8f8b-31373503598d%3Adelegate-task%3A8700eda9-2a29-4505-957a-9edbb4c6b543).
- Grenzen: GO gilt ausschliesslich fuer den genannten Commit. M0-07/08 bleiben **UNVERIFIED**. Allgemeine Legacy-V1-Merge-Transaktionalitaet bleibt separat; keine echten Profile oder Konsolengeraete geoeffnet. Auf Nutzeranweisung am externen GO gestoppt: kein Merge, kein Push, kein Folgepaket.

## Paket 1: Integration und Abschluss auf main (2026-12-05)

- Nutzer akzeptiert externes GO; `main` per `git merge --ff-only 2cbca5f9afbf71a927a5f5a0d9bc1ade16f267fc` von `c5979106` auf den exakt geprüften Code-Commit integriert. Anschließend ausschließlich Abschlussdokumentation, keine Codeänderung.
- Frischer Abschlussnachweis auf `main`: 162/162 M0-Tests, 33 Suites, 0 Skips; `npx tsc --noEmit`, ESLint aller Paket-TS-Dateien und `--no-ignore electron/local-migrate-v2.cjs`, `graphify update .`: jeweils Exit 0.
- Erster Gesamtlauf: 161/162, WAL-Crash-Kindprozess nach 20 Sekunden ohne stderr im Timeout. Ohne parallele Abschlussprüfungen: gezielte WAL-Suite 5/5 und gesamter Wiederholungslauf 162/162; keine Code- oder Timeoutänderung. Dies belegt die erfolgreiche Wiederholung, keine garantierte Flake-Freiheit.
- T3/T8: ERLEDIGT. Allgemeine Legacy-V1-Merge-Transaktionalitätslücke bleibt als separater OFFENER Restpunkt in STATUS §2.4. M0-07/08 UNVERIFIED.
- Cleanup und Erhalt fremder Änderungen im Paket-Checkpoint. Kein Push, kein Paket 2; nächste Pakete erst in neuer Session.

## Paket 2: externer Review und gezielte Nachreviews (2026-12-05)

- Reviewer: GPT 6.2 Sol über Codex, jeweils frische Session. Paketbasis: `main` @ `72f62de9`; T9 vor T10 umgesetzt.
- Paketreview auf `6522703895367ec7d5621ac0a7abbb88cb2b28ad`: **NO-GO**. Bestätigte Blocker: Promise-Fortsetzungen über rohe Read-TX-/SQLTagStore-Handles, synthetisches `modifiedAt` bei Legacy-Chats ohne dieses Feld, ignorierter Busy-Status des TRUNCATE-Checkpoints. Fixes und Rot/Grün-Nachweise im [Paket-Checkpoint](../PAKET-2-CHECKPOINT.md).
- Gezielter Nachreview auf `deca95c6e8d18d2abcac942c72f5e9c2a232a739`: **NO-GO ausschließlich wegen gestarteter, nativ offen gebliebener Iteratoren**, die den Folge-Commit blockierten. Legacy-Zeitstempel und Busy-Snapshot bestätigt geschlossen.
- Letzter Nachreview auf exakt `1d40751eb9b4309c1a5d90749e9224cd75045cd1`: **GO ausschließlich für den verbliebenen Iterator-Befund**. Keine blockierenden Befunde oder fehlende Abnahme im geprüften Scope. Kein erneuter allgemeiner Paketreview.
- Eigene Reviewer-Nachweise: **2/2 gezielte Regressionstests und 14/14 zusätzliche Proben**, Windows / Node 24.22.1, synthetische Temp-Profile und Kindprozesse. Statement-/TagStore-Iteratoren schließen vor COMMIT/ROLLBACK und Savepoint-Ende; spätere Zugriffe bleiben gesperrt. Folge-Commit auch über zweite Read-only-Verbindung bestätigt; äußere Iteratoren bleiben nach innerem Scope nutzbar.
- [Originaler gezielter Nachreview](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A819b32cc-e753-4b89-ba3d-1fd53f9cab1c%3Adelegate-task%3A6c67692f-956f-48d3-bc67-dfb4ad4d4b5a). Die vollständige M0-Suite wurde vom letzten Reviewer nicht wiederholt; 184/184 vor Integration stammen vom Orchestrator.

## Paket 2: Integration und Abschluss auf main (2026-12-05)

- Nutzer akzeptiert externes GO. Paket-Branch vor Integration exakt auf `1d40751eb9b4309c1a5d90749e9224cd75045cd1` geprüft; `main` per `git merge --ff-only` von `72f62de9` auf diesen Commit integriert. Keine Code-/Teständerung nach dem GO; Folgecommit ausschließlich Abschlussdokumentation.
- Auf `main` @ `1d40751e`: **184/184 M0-Tests, 42 Suites, 0 Skips, Exit 0** (`node --import tsx --test` auf allen `tests/m0-*.test.ts`); `npx tsc --noEmit`, `npx eslint` auf allen 12 TS-Dateien des Paket-Diffs `72f62de9..1d40751e` und `graphify update .`: jeweils **Exit 0**. Graphify meldet keine Code-Topologieänderung.
- T9/T10: ERLEDIGT. M0-07/08 bleiben **UNVERIFIED**. Kein Push, kein Paket 3.
- Cleanup und Erhalt fremder Änderungen siehe [Paket-Checkpoint](../PAKET-2-CHECKPOINT.md).

## Paket 3: externer Paketreview und gezieltes Nachreview (2026-12-05)

- Reviewer: GPT-6.2-Sol High, jeweils frische unabhängige Session, read-only mit synthetischen Temp-Profilen. Paketbasis `main` @ `5d51d0eca9eef5b66f6655a7010ad560c58e999c`; Scope T4–T7.
- Paketreview auf `d7bd084f0bcbf9ab6ca7da10c22ccaa721f61fcb`: **NO-GO** wegen vier bestätigter Blocker: T4 Korrektur-Reihenfolge beim Rückmerge, T5 Prüfung veralteter Live-Pfade statt finalem Library-Plan, T6 Recovery syntaktisch defekter bestehender Graph-Quellen, T7 fehlende `errorSplit`-Validierung. Fixes und Rot/Grün-Nachweise im [Paket-Checkpoint](../PAKET-3-CHECKPOINT.md).
- [Gezieltes Nachreview](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A70068cce-c638-4b35-9e6c-def9c5d869a3%3Adelegate-task%3Aba739fc6-38c6-458e-8b51-4d9e2ec32b14): **GO für Paket 3 auf exakt `a4ddcfc5f4fccfac274b8b23e0150425422687cc`**. Alle vier Blocker geschlossen; für die übrigen Paketpfade gilt der externe Review von `d7bd084f` fort. Kein erneuter allgemeiner Paketreview.
- Reviewer-Nachweise: **12/12 gezielte Windows-Regressionstests**, 0 Fehler/Skips, Exit 0. Zusätzlich 4.225 Paare von Korrekturfolgen geprüft, darunter Ablehnung aller 2.292 widersprüchlichen Paare; finale Library-Datei-/Ordner-Kollisionen abgewiesen; nicht endliche Werte in allen vier `errorSplit`-Feldern auch bei veraltetem Summary-Marker abgewiesen. Vorschauen ohne Mutation; zwei Live-Merges erhalten Library-IDs/Pfade/Bytes und Graph-Recovery-Parität. Nur synthetische Temp-Profile.
- Lokale vollständige M0-Suite vor Nachreview: **209/209**, 48 Suites, 0 Fehler/Skips, Exit 0; danach getrennt Typecheck, Paket-ESLint und Graphify jeweils Exit 0. Diese vollständigen Gates stammen vom Orchestrator, nicht vom Reviewer. Code und Tests von `7d84f8e7` stimmen mit `a4ddcfc5` überein; Abschlussänderungen ausschließlich Dokumentation.
- T4–T7 **ERLEDIGT auf Paketbranch**, nicht nach `main` integriert. Gemäß Nutzerauftrag bei externem Paket-GO gestoppt: **kein Main-Merge, kein Push, kein Paket 4**. M0-07/08 bleiben **UNVERIFIED**; T11/T12 außerhalb dieses Reviews. Vorbestehende Änderungen erhalten.

## Paket 3: Integration und Abschluss auf main (2026-12-06)

- Nutzer akzeptiert externes GO. Vor Integration geprüft: `a4ddcfc5f4fccfac274b8b23e0150425422687cc` ist direkter Vorfahr des Paket-HEADs `27a8b378331cec0e92370dabf715df4aa4a8c6ac`; sämtliche Folgecommits betreffen ausschließlich `docs/v0.9.0/` (`7d84f8e7`: Re-Review-Start-Checkpoint nur in `PAKET-3-CHECKPOINT.md`; `27a8b378`: GO-Stop-Dokumentation in `STATUS.md`, `REVIEWS.md`, `PAKET-3-CHECKPOINT.md`, `T04`–`T07`). Keine Code- oder Teständerung nach `a4ddcfc5`.
- `main` per `git merge --ff-only m0/paket-3-merge-semantics` von `5d51d0ec` auf `27a8b378` integriert. Folgecommit auf `main` enthält ausschließlich Abschlussdokumentation.
- Frischer Abschlussnachweis auf `main` @ `27a8b378`: **209/209 M0-Tests, 48 Suites, 0 Fehler, 0 Skips, Exit 0** (`node --import tsx --test` auf allen 22 `tests/m0-*.test.ts`); getrennt danach `npx tsc --noEmit`, `npx eslint` auf allen 8 TS-Dateien des Paket-Diffs `5d51d0ec..27a8b378` und `graphify update .`: jeweils **Exit 0**. Graphify meldet keine Code-Topologieänderung.
- T4–T7: **ERLEDIGT auf `main`**. M0-07/08 bleiben **UNVERIFIED**. Kein Push, kein Paket 4.
- Cleanup sicher integrierter Worktrees/Branches und Erhalt fremder Änderungen siehe [Paket-Checkpoint](../PAKET-3-CHECKPOINT.md).

## Paket 4: externer Paketreview und gezielte Nachreviews (2026-12-06)

- Reviewer: GPT-6.2-Sol High über Codex, jeweils frische unabhängige Read-only-Session mit synthetischen Temp-Profilen. Paketbranch `m0/paket-4-atomic-streaming-transport` auf Basis `main` @ `d2f6ef6426ece1653209943fee4128d965e1dba2`; Scope `T11` (`3.5` + Transport-Anteil `3.10`).
- [Paketreview 1](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3Ab73d920e-ff3d-4ea3-9e8b-9ecacb17b4ed%3Adelegate-task%3Apaket4-t11-external-review-gpt62sol) auf `0f6e20bbd195d739f6c2bf59b565e62507bfc0b2`: **NO-GO** wegen 5 reproduzierter Blocker (1: Desktop-Snapshot-Konsistenz zwischen SQLite und Library/Dateien, 2: V1-JSON-`libraryTransferId`-Reihenfolge Library-vor-Core, 3: fehlende `archiveSha256`-Weiterleitung in V1-Route `/api/backups/import`, 4: v0.8-Desktop-Anhangsreferenzprüfung bei fehlender Meta+Binary, 5: nach V2-DB-Swap-Crash verbleibendes Transferarchiv in `os.tmpdir()`). Unbetroffene T11-Kernpfade (Streaming-Transport, ~100-MiB-RSS/Requestgröße, Part-2-Abbruch, Cloudflare-Redirect, Entfernung `_allowPreUploadedTargetAttachments`, `readLibraryTransfer` als Disk-Pfade, unverändertes `snapshotSqliteDb`-Open-Verhalten) bestätigt.
- Gezielte Nachreviews 1–6b auf bestätigte Blocker und betroffene Fix-Pfade:
  - [Nachreview 1](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A946cf952-c844-46a7-8c0e-90bf26084d7c%3Adelegate-task%3Apaket4-t11-targeted-rereview-gpt62sol) auf `aacdf9ba`: **Blocker 2 und Blocker 3 geschlossen**.
  - [Nachreview 2](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3Aaafb05bb-2ab9-485b-b377-d93a5b49310d%3Adelegate-task%3Apaket4-t11-targeted-rereview2-gpt62sol) auf `71adf57e`: **Blocker 4 und Blocker 5 geschlossen**.
  - [Nachreview 3](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3Ab7efb1f1-0b57-4a49-9e14-17dc0c97466d%3Adelegate-task%3Apaket4-t11-targeted-rereview3-blocker1-gpt62sol) (`71433d1d`), [Nachreview 4](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A2efb87c8-d2f0-4aa2-8489-45be1ff1945f%3Adelegate-task%3Apaket4-t11-targeted-rereview4-blocker1-gpt62sol) (`a85148df`), [Nachreview 5](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A75daf6d3-f00c-4a15-bedd-5fec4f9f61f1%3Adelegate-task%3Apaket4-t11-targeted-rereview5-blocker1-gpt62sol) (`bb3ebddf`) und [Nachreview 6b](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A9aeea6bd-bf29-4c2e-a4a7-3f029ab45b25%3Adelegate-task%3Apaket4-t11-targeted-rereview6b-blocker1-gpt62sol) (`b4a53f8e`): Blocker-1-Edge-Cases im SQL-Hasher geschlossen bis zur Ersetzung durch bytegenauen `VACUUM INTO`-Abgleich (`verifySqliteSnapshotUnchanged`, net -61 Zeilen).
- [Gezieltes abschließendes Nachreview 7](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A09f5de23-dec4-4dcf-8ff0-0d39ba37e9ac%3Adelegate-task%3Apaket4-t11-targeted-rereview7-blocker1-gpt62sol): **GO für Paket 4 (`T11`) auf exakt `d0b95c3687b76b57f9f70d208410a1f132c1ab45`**. **Blockierende Befunde: Keine.**
- Reviewer-Nachweise auf `d0b95c36`: Alle 7 `Blocker 1*`-Regressionstests (`1`–`1g`, inkl. drei überschatteter Rowid-Aliase im Live- und Dry-Run) grün; Fast-Path bei unverändertem Fingerprint, SHA-256-Abgleich bei reinem Auto-Checkpoint ohne Datenänderung, Abbruch vor Upload/Import bei WAL-Commit sowie Cleanup temporärer Verifikationsdateien isoliert bestätigt. Fortgeltung aller geschlossenen Blocker 2–5 und der unveränderten T11-Abnahmepfade aus dem Review-Verlauf.
- Lokale vollständige M0-Suite auf `d0b95c36` vor Nachreview 7: **234/234 Tests, 51 Suites, 0 Fehler, 0 Skips, Exit 0** (`node --import tsx --test` auf allen 23 `tests/m0-*.test.ts`); getrennt danach repo-weit `npx tsc --noEmit`, `npx eslint` auf allen 9 Paket-TS-Dateien, `node --check electron/local-migrate-v2.cjs`, `git diff --check` und `graphify update .`: jeweils **Exit 0**. Diese vollständigen Gates stammen vom Orchestrator, nicht vom Reviewer. Abschlussänderungen nach `d0b95c36` betreffen ausschließlich Dokumentation.
- `T11` **ERLEDIGT auf Paketbranch `m0/paket-4-atomic-streaming-transport`**, nicht nach `main` integriert. Gemäß Nutzerauftrag bei externem Paket-GO gestoppt: **kein Main-Merge, kein Push, kein Start von `T12` oder `M0-07`**. `M0-07`/`M0-08` bleiben **UNVERIFIED**; `T12` offen. Details im [Paket-Checkpoint](../PAKET-4-CHECKPOINT.md).

## Paket 4: Integration und Abschluss auf main (2026-12-06)

- Nutzer akzeptiert externes GO. Vor Integration geprüft: `d0b95c3687b76b57f9f70d208410a1f132c1ab45` ist direkter Vorfahr des Paket-HEADs `66b17c0b14987922652bad21907c260daaefdc40`; der einzige Folgecommit `66b17c0b` betrifft ausschließlich `docs/v0.9.0/` (`PAKET-4-CHECKPOINT.md`, `STATUS.md`, `REVIEWS.md`, `T11`). Keine Code- oder Teständerung nach `d0b95c36`.
- `main` per `git merge --ff-only m0/paket-4-atomic-streaming-transport` von `d2f6ef64` auf `66b17c0b` integriert. Folgecommit auf `main` enthält ausschließlich Abschlussdokumentation.
- Frischer Abschlussnachweis auf `main` @ `66b17c0b`: **234/234 M0-Tests, 51 Suites, 0 Fehler, 0 Skips, Exit 0** (`node --import tsx --test` auf allen 23 `tests/m0-*.test.ts`); getrennt danach `npx tsc --noEmit`, `npx eslint` auf allen 9 TS-Dateien des Paket-Diffs `d2f6ef64..66b17c0b`, `node --check electron/local-migrate-v2.cjs` und `graphify update .`: jeweils **Exit 0**. Graphify meldet keine Code-Topologieänderung.
- `T11`: **ERLEDIGT auf `main`** (`3.5` geschlossen; `3.10` bleibt bis zum Abschluss von `T12` **teilweise offen**). `M0-07`/`M0-08` bleiben **UNVERIFIED**. Kein Push, kein Start von Paket 5.
- Cleanup sicher integrierter Worktrees/Branches und Erhalt fremder Änderungen siehe [Paket-Checkpoint](../PAKET-4-CHECKPOINT.md).

## Paket 5: externer Paketreview und gezielte Nachreviews (2026-12-06)

- Reviewer: GPT-6.2-Sol High über Codex, jeweils frische unabhängige Read-only-Session mit synthetischen Temp-Profilen. Paketbranch `m0/paket-5-budgets-streaming-enospc` auf Basis `main` @ `81300519974bec76f28cfe8bdf4471baa10e1eb8`; Scope `T12` (`4.3` + Merge-Deckel-Anteil `3.10`).
- [Paket 5 (T12) External Review (GPT 6.2 Sol High) on 58e523df](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A611ee189-4cdb-48c3-8fff-610fd436ecb4%3Adelegate-task%3Apaket5-t12-external-review-gpt62sol): **NO-GO** wegen 6 reproduzierter Blocker (1: verschlucktes `ENOSPC` in `forEachJsonlRecordInFileSync`, 2: fehlender Commit-Marker bei unjournalisiertem Rollback-Cleanup, 3: ignorierter Rückgabewert kurzer `fs.writeSync`-Writes in TAR-Extraktion/JSONL-Streaming, 4: fehlende kanonische `notes.extracted.json`-Rechnung im Dry-Run-Core-Cap, 5: Replace-`settings.json`-Sanitizing erst nach Aktivierung statt vor Core-Cap, 6: unbegrenzte In-Memory-Maps bei 250-MiB-/1,5M-Zeilen-Graph-JSONL-Merges ~983 MiB RSS).
- Gezielte Nachreviews 1–2 auf bestätigte Blocker und betroffene Fix-Pfade:
  - [Paket 5 (T12) Targeted Re-Review 1 (GPT 6.2 Sol High) on cf2f6c06](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3Ab0db0325-ff2d-4064-9f06-19c936fac4c7%3Adelegate-task%3Apaket5-t12-targeted-rereview1-gpt62sol): **Blocker 1 (Graph-`ENOSPC`), Blocker 3 (TAR-Short-Writes) sowie Blocker-6-RSS (317,5 MiB) und `coverage.jsonl`-Reihenfolge geschlossen**; 4 schmale Teil-Blocker (`2b` Cleanup-Reihenfolge `.restore-committed`, `4b` Symlink/Junction an `attachments/<sha>.meta.json`, `5b` verschlucktes `ENOSPC` im Settings-Sanitizing, `6b` SQLite-`TEXT`-Kollision einsamer UTF-16-Surrogate `\uD800` vs. `\uFFFD`).
  - [Paket 5 (T12) Targeted Re-Review 2 (GPT 6.2 Sol High) on adc356ac](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A9b307a3e-e753-404d-9b4a-ffee787e1f49%3Adelegate-task%3Apaket5-t12-targeted-rereview2-gpt62sol): **Blocker `2b`, `5b` und `6b` geschlossen** (12/12 gezielte Tests + zusätzliche Fehler-/Surrogat-Proben); einziger Restpunkt: `4b` bei einer Junction am `attachments/`-Wurzelverzeichnis (`cloneTreeLinkOrCopy` folgte Root-Junction, Dry-Run übersprang sie).
- [Paket 5 (T12) Targeted Re-Review 3 (GPT 6.2 Sol High) on e19783f7](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3Ada814864-3d40-4ea5-9f88-0543d84ebc5e%3Adelegate-task%3Apaket5-t12-targeted-rereview3-gpt62sol): **Blocker 4b: CLOSED. GO für Paket 5 (`T12`) auf exakt `e19783f709ebf9ce3b548e275e64a9dc518bb3d6`.**
- Reviewer-Nachweise auf `e19783f7`: **2/2 Blocker-4b-Tests und 5/5 Audit-3.4-Tests** unter Windows ohne Skips bestanden; 2 zusätzliche Windows-Junction-Proben bestätigten identische Entscheidungen am 256-MiB-Deckel sowie Unversehrtheit externer Junction-Zieldateien. Fortgeltung aller zuvor geschlossenen Blocker (`1`, `2`/`2b`, `3`, `5`/`5b`, `6`/`6b`) aus den vorangegangenen Review-Runden.
- Lokale vollständige Orchestrator-Verifikation auf exakt `e19783f7`: **268/268 M0-Tests, 58 Suites, 0 Fehler, 0 Skips, Exit 0** (`node --import tsx --test --test-concurrency=2` auf allen 26 `tests/m0-*.test.ts`; Großprofil nahe 2 GiB: Export `peakRssMiB=286.4` / `peakDiskMiB=2003.7`, Replace `267.9` / `3908.1`, Merge `247.5` / `3704.5`; 245,4 MiB / 1,5M-Zeilen-`coverage.jsonl`-Merge `maxRssMiB=299.8`); streng getrennt danach `npx tsc --noEmit`, `npx eslint` auf allen 6 Paket-5-TS-Dateien, `git diff --check main..HEAD` und `graphify update .`: jeweils **Exit 0**. Diese vollständigen Gates stammen vom Orchestrator, nicht vom letzten Nachreviewer. Folgecommit nach `e19783f7` enthält ausschließlich Dokumentation.
- `T12` **ERLEDIGT auf Paketbranch `m0/paket-5-budgets-streaming-enospc`**, nicht nach `main` integriert. Gemäß Nutzerauftrag bei externem Paket-GO gestoppt: **kein Main-Merge, kein Push, kein Start von `M0-07`**. `M0-07`/`M0-08` bleiben **UNVERIFIED**. Details im [Paket-Checkpoint](../PAKET-5-CHECKPOINT.md).

## Paket 5: Integration und Abschluss auf main (2026-12-06)

- Nutzer akzeptiert externes GO. Vor Integration geprüft: `e19783f709ebf9ce3b548e275e64a9dc518bb3d6` ist direkter Vorfahr des Paket-HEADs `5ffdfc3e185d3292795f6cfa21db93f58a941049`; der einzige Folgecommit `5ffdfc3e` betrifft ausschließlich `docs/v0.9.0/` (`PAKET-5-CHECKPOINT.md`, `STATUS.md`, `REVIEWS.md`, `T12`). Keine Code- oder Teständerung nach `e19783f7`.
- `main` per `git merge --ff-only m0/paket-5-budgets-streaming-enospc` von `81300519` auf `5ffdfc3e` integriert. Folgecommit auf `main` enthält ausschließlich Abschlussdokumentation.
- Frischer Abschlussnachweis auf `main` @ `5ffdfc3e` unter identischen Testbedingungen: **268/268 M0-Tests, 58 Suites, 0 Fehler, 0 Skips, Exit 0** (`node --import tsx --test --test-concurrency=2` mit `NODE_OPTIONS=--max-old-space-size=4096` auf allen 26 `tests/m0-*.test.ts`; Merge-Deckel `150.33+150.33 MiB` abgelehnt / `220.40 MiB` + `220.40 MiB` Sicherheitsbackup akzeptiert; Großprofil nahe 2 GiB: Export `peakRssMiB=283.3` / `peakDiskMiB=2003.7`, Replace `274.3` / `3908.1`, Merge `254.4` / `3704.5`; 245,4-MiB-/1,5M-Zeilen-`coverage.jsonl`-Merge `maxRssMiB=333.2`); streng getrennt danach `npx tsc --noEmit`, `npx eslint` auf allen 6 TS-Dateien des Paket-5-Diffs `81300519..5ffdfc3e` und `graphify update .`: jeweils **Exit 0**. Graphify meldet keine Code-Topologieänderung.
- `T12`: **ERLEDIGT auf `main`** (`4.3` und Restanteil `3.10` geschlossen). Damit sind **alle 16 Vor-M0-07-Audit-Befunde** (`3.1`–`3.13`, `4.2`–`4.4`) auf `main` abgeschlossen. Die allgemeine Legacy-V1-Merge-Transaktionalitätslücke bleibt als separater offener Restpunkt bestehen (`STATUS.md` §2.4). `M0-07`/`M0-08` bleiben **UNVERIFIED**. Kein Push, kein Start von `M0-07`.
- Cleanup sicher integrierter Worktrees/Branches und Erhalt fremder Änderungen siehe [Paket-Checkpoint](../PAKET-5-CHECKPOINT.md).

---

## M0-07 Live Cutover (`main` @ `f5bce134` → `m0/m0-07-live-cutover` @ `c6a0bdba`): Ticket-Reviews & Externer Abschlussreview (2026-12-07 bis 2026-12-08)

- **Branch & Basis:** `m0/m0-07-live-cutover` abgezweigt von `main` @ `f5bce134a9270df68b3a47dc4c80db3db3e4701e`.
- **Ticket-Reviews (jeweils interner Zwei-Achsen-`/code-review` + unabhängiger DeepSeek-Read-only-Review):**
  - `M0-07-T1` (`a67ec713`), `M0-07-T2` (`3dc6687e`), `M0-07-T3` (`0592a9a1`), `M0-07-T4` (`43a214aa`), `M0-07-T5` (`bf679825`), `M0-07-T6` (`48382315`): jeweils **`GO`**.
  - `M0-07-T7` ([M0-07-T7 Independent DeepSeek Ticket Review (7b5ddfc9)](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A5142d1d5-ea1d-4d99-8b07-975effbeeb31%3Adelegate-task%3Am0-07-t7-deepseek-ticket-review-7b5ddfc9)): **`GO` auf exakt `7b5ddfc9478deca3bf772ad57931ae8b0ffd55c3`** (0 blockierende Befunde; 61 angepasste Bestands-Testdateien ohne Verlust an Assertions + neue E2E-/Build-/Crash-Matrix-Suite; Orchestrator-Volllauf auf `7b5ddfc9`: **6.166 Tests, 872 Suites, 6.157 Pass, 0 Fail, 9 vorbestehende Windows-POSIX-Skips**, davon alle 33 `tests/m0-*.test.ts` **399/399 Pass, 0 Fail, 0 Skips**).
- **Umfassender unabhängiger M0-07-Abschlussreview & gezielte Nachreviews (GPT 6.2 Sol High über Codex, jeweils frische Read-only-Session auf isolierten Temp-Profilen):**
  1. [M0-07 Comprehensive Final Review (GPT 6.2 Sol High) on 7b5ddfc9](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A5142d1d5-ea1d-4d99-8b07-975effbeeb31%3Adelegate-task%3Am0-07-final-review-gpt62sol-high-7b5ddfc9): **`NO-GO`** auf `7b5ddfc9` mit **7 bestätigten Blockern** (1: Side-Chat Class-A-Exklusivität, 2: Write-Gates in `draining`/`reloading`, 3: Plugin-Init-/Aktivierungs-Lifecycle, 4: Multipart-Stream-`ENOSPC`-Crash & Pinned-Transfer-Quota, 5: Graceful-Shutdown-Queue-Drain, 6: Desktop-Migration bei offenem Restore-Journal, 7: Legacy-Export physische Grenze & Finalisierungs-TOCTOU).
  2. [M0-07 Targeted Re-Review 1 (GPT 6.2 Sol High) on 90beff9a](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A216df421-d654-4f77-a297-579790d91ae6%3Adelegate-task%3Am0-07-targeted-rereview1-gpt62sol-high-90beff9a): **`NO-GO`** — **Blocker 1, 2 und 4 GESCHLOSSEN**; 4 schmale Rest-Befunde (3: Cold-`GET /api/plugins`-Task-Mutation in `draining`; 5: Post-Shutdown-`DELETE` auf beschäftigter `backup`-Queue; 6: Legacy-`dryRun`-Marker nach `/api/auth/session` & `createLocalSafetyCopy`-Endcheck; 7a/7b: Subdir-Junction `bundle/prompts` & späte Payload-Mutation).
  3. [M0-07 Targeted Re-Review 2 (GPT 6.2 Sol High) on f7f7523f](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A7f1c19a1-9746-4b7e-9a0c-f1a24fe3db10%3Adelegate-task%3Am0-07-targeted-rereview2-gpt62sol-high-f7f7523f): **`NO-GO`** — **Blocker 3, 5, 6 und 7a GESCHLOSSEN**; 3 Befunde in `src/server/migration.ts` (7b bei bestehendem nicht-leerem Zielordner, Rollback auf konkurrierendem zweitem Export, `--out .` in leerem Windows-CWD `EBUSY`).
  4. [M0-07 Targeted Re-Review 3 (GPT 6.2 Sol High) on 8bfa8222](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3Ad8181a74-fc53-42d5-9bcf-9503ff64e92f%3Adelegate-task%3Am0-07-targeted-rereview3-gpt62sol-high-8bfa8222): **`NO-GO`** — Re-Review-2-Punkte #1 und #3 **GESCHLOSSEN**; 4 zusammengehörige Architekturpunkte in `exportProfile()` (Exklusivität gegen konkurrierenden Export, Post-Publish-Payload-Integrität, Windows-Rename-Retry + Backup-Restore bei bestehendem Bundle, kein `os.tmpdir()` bei `TEMP`/`TMP` = Quelle).
  5. Grundlegende Vereinheitlichung der Eigentums-, Exklusivitäts-, Publikations- und Rollback-Grenzen in `src/server/migration.ts` (`32c79102`, `f32dfaef`): [M0-07 Targeted Re-Review 4 (GPT 6.2 Sol High) on f32dfaef](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3Af573928b-bf83-4939-9b69-7eef43c2fbe4%3Adelegate-task%3Am0-07-targeted-rereview4-gpt62sol-high-f32dfaef) schließt Punkt 4 (Staging außerhalb Quelle) und benennt 3 gezielte Nachhärtungen (kanonischer NTFS-8.3-Lock-Name, Manifest-Invalidierung vor `rmSync` bei Windows-`EBUSY`, Erhalt vorbestehender leerer Verzeichnisse & `.prev-backup` bei fehlgeschlagenem Restore).
  6. [M0-07 Targeted Re-Review 5 (GPT 6.2 Sol High) on 29e12962](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A7067fd00-ffdb-46d7-9fb5-1340cbce7be1%3Adelegate-task%3Am0-07-targeted-rereview5-gpt62sol-high-29e12962): schließt kanonischen NTFS-Lock (#1) und benennt 2 letzte Edge-Cases in `invalidateManifestSync`/`rollbackExistingExportBundle` (nicht-werfendes `lstatSync`, finale Manifest-Prüfung nach `rmSync`, fail-closed Backup-Erhalt & Diagnose bei unaufgelöstem Manifest).
  7. [M0-07 Targeted Re-Review 6 (GPT 6.2 Sol High) on f9edf06e](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3Aef938f29-47b7-412d-ba7e-64f833880b17%3Adelegate-task%3Am0-07-targeted-rereview6-gpt62sol-high-f9edf06e): **Kumulatives externes `GO` für das M0-07-Release-Gate auf exakt `f9edf06e604f4016e2900d58fbeb931fbba72101`** (49/49 isolierte Windows-Tests in `m0-07-legacy-cli-guards` + `migration`, 0 Fehler, 0 Skips; alle früheren Blocker 1–7 nachweislich Vorfahren und geschlossen).
  8. Abschließender Gesamt-`npm test`-Lauf des Orchestrators auf `f9edf06e` (6.193 Tests, 875 Suites): **6.177 Pass, 9 vorbestehende Windows-POSIX-Skips, 7 reine Test-Anpassungen in 2 Dateien** (`tests/plugin-contributions.test.ts` wegen fehlendem Temp-Bootstrap vor Blocker-3-Guard; `tests/m0-audit-desktop-transport-3-5-3-10.test.ts` Blocker 1b–1g wegen `.profile.lock`-Seiteneffekt von `getAppDb` vor Blocker-6-Endcheck). Beide Testdateien ohne jede Produktionscode-Änderung in `c6a0bdba` angepasst (**36/36 Pass, 0 Fail, 0 Skips**; `npx tsc --noEmit`, `npm run lint` 0 Fehler, `git diff --check`, `graphify update .` jeweils Exit 0).
  9. [M0-07 Final GO Confirmation (GPT 6.2 Sol High) on c6a0bdba](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3Aa307b526-c01e-4e32-87f2-0a5fc7770862%3Adelegate-task%3Am0-07-final-go-confirm-gpt62sol-high-c6a0bdba): **Kumulatives externes `GO` für das M0-07-Release-Gate bestätigt auf exakt `c6a0bdba433b0bcfb242a182cdd65538506d17d2`** (0 Produktionsdateien geändert seit `f9edf06e`, keine Assertions abgeschwächt, 36/36 isoliert bestätigt: `plugin-contributions` 15/15, `m0-audit-desktop-transport-3-5-3-10` 21/21).
- **Grenzen & Status:** Externes M0-07-`GO` gilt exakt für `c6a0bdba433b0bcfb242a182cdd65538506d17d2` auf `m0/m0-07-live-cutover` (Folgecommit `a42a52f2` ausschließlich Dokumentation).

## M0-07: Integration und Abschluss auf `main` (2026-12-08)

- Nutzer akzeptiert kumulatives externes M0-07-`GO` auf exakt `c6a0bdba433b0bcfb242a182cdd65538506d17d2`.
- Vor Integration geprüft: `c6a0bdba433b0bcfb242a182cdd65538506d17d2` ist direkter Vorfahr von `a42a52f208ac209de4cbfc03467e5222e2264133`; `git diff --name-only c6a0bdba..a42a52f2` enthält ausschließlich die 4 Dokumentationsdateien unter `docs/v0.9.0/` (0 Code-/Teständerungen nach dem `GO`).
- `main` per `git merge --ff-only m0/m0-07-live-cutover` von `f5bce134` auf `a42a52f2` integriert (unpushed; fremde Arbeitsbaum-Änderungen `AGENTS.md`, `.scratch/`, `docs/agents/` und `repo-beta-paket-1` unberührt).
- **Frischer vollständiger Abschlussnachweis auf `main` @ `a42a52f2` (Windows, Node 24.22.1):**
  - **Vollständiges `npm test`** (`NODE_OPTIONS="--max-old-space-size=4096"`): **6.193 Tests, 875 Suites, 6.184 Pass, 0 Fail, 0 Cancelled, 9 Skips (Exit 0)**.
  - **Vollständige M0-Suite** (alle 33 `tests/m0-*.test.ts`, `--test-concurrency=2`, `NODE_OPTIONS="--max-old-space-size=4096"`): **426/426 Pass, 104 Suites, 0 Fail, 0 Skips (Exit 0)** inkl. realem `next build` (145,9 s, 0 Profil-Artefakte), Standalone-Multi-Bundle-HTTP-E2E, `SIGKILL`-Crash-Matrix, SQLite-Write-Latenzen (Mediane 7,03–8,19 ms, Max ≤ 10,27 ms), 64,10-MiB-Streaming-RSS-Deltas (Download 29,65 MiB, Restore 13,57 MiB) und T12 Near-2-GiB-Benchmarks (`export` 269,2 MiB, `replace` 287,5 MiB, `merge` 285,0 MiB RSS; 245,4-MiB-`coverage.jsonl` 440,1 MiB RSS).
  - **Statische & Graph-Gates:** `node --check electron/local-migrate-v2.cjs`, `npx tsc --noEmit`, `npm run lint` (0 Fehler, 1 vorbestehende Warnung in `tests/source-name-ui.test.tsx`), `graphify update .` (13.334 Nodes, 41.333 Edges, 346 Communities): jeweils **Exit 0**.
  - *(Hinweis zur Worktree-Bereinigung: Verschachtelte `plugins/*/node_modules`- & `.sdk`-Junctions der entfernten Worker-Worktrees wurden vor dem finalen `tsc`/`lint`/`npm test`-Lauf per `npm run sdk` + `npm ci` aus den committeten `package-lock.json` sauber wiederhergestellt, ohne Dateiänderungen im Git-Index.)*
- **Plattformbedingte Windows-Skips (9 von 6.193 Tests, 0 davon in `tests/m0-*.test.ts`):**
  1. `mode applies to the new file` (`# Windows has no POSIX modes`, `atomic-write`)
  2. `a late MCP compatibility error cannot restore a cancelled worker continuation` (`# Windows terminates the fixture before it can issue a late IPC callback`)
  3.–7. 5 POSIX-CLI-Version-Probe-/`PATH`-Tests (`production version runner/probe`, `relative PATH`)
  8.–9. 2 POSIX-Prozessgruppen-Signal-Tests (`transient EPERM group probe`, `owned descendant after detached group leader exits`)
- **Ausstehende Nachweise für `M0-08`:**
  - Vollständiger **Linux-Plattformnachweis** (inkl. der 9 unter Windows übersprungenen POSIX-Tests sowie Linux/`systemd`-Betriebstests).
  - **Standalone-`SIGTERM`-Nachweis** (geordneter Shutdown-Drain, DB-Schließung & `.profile.lock`-Freigabe bei echtem `SIGTERM` gegen einen laufenden Linux-Standalone-Server).
- **`M0-07` (`T1`–`T7`): ERLEDIGT auf `main`.** **Kein `git push`, kein Start von `M0-08`.** Details im [`M0-07-CHECKPOINT.md`](../M0-07-CHECKPOINT.md).

## M0-08-T3 — unabhängiges Ticket-GO (2026-12-08)

- **Exakter Code:** `82c0c6d3a110ec5e2d15f5f9925d1b175b11d506`, Diff `da972630...82c0c6d3`, fünf Dateien. Interner Orchestrator-Review: Standards GO / Spec GO. Frischer unabhängiger DeepSeek-Max-Read-only-Review (`opencode`, `deepseek/deepseek-flash`, `variant: max`): **Standards GO / Spec M0-08-T3 GO, 0 Blocker**. Vom mechanischen Verifikationsworker getrennt.
- **Evidenz:** Docker Node 26.13.1 / Debian 12 / linux-amd64, Image `sha256:4e596e306c835503c87fe7e2010ec9ea3f2f28ec7797a84935b57bb08dabd852`. Vollsuite 6.211 Tests / 877 Suites, **6.202 Pass, 0 Fail, 9 Windows-only-Skips**; separate M0-Suite 440 Tests / 106 Suites, **435 Pass, 0 Fail, 5 Skips**. POSIX **9/9 real PASS**, SIGTERM A/B PASS (Admission vor Signal, 503 während Barriere, Exit 0, Lock weg, Integrity, Neustart/Commit). Build/Typecheck/Lint/Provider/Curation/Smokes Exit 0; eine bekannte Lint-Warnung. Source-Hashes aller fünf Dateien entsprechen dem Commit.
- **TDD-Fixes:** konkurrierender Next-Signalhandler, kollidierende Standalone-Testfixture, POSIX-After-Commit-Barriere/Windows-FileShare-Guard, vollständige Uploadkopien mit realer RSS-Überschreitung. Grenzen und Datenassertions unverändert. Details/Rohlognamen: [Checkpoint](../M0-08-CHECKPOINT.md) §§6–10 und [Ticket](../m0-08/issues/M0-08-T3-linux-docker-posix-skips-and-sigterm.md).
- **Nicht blockierende Hinweise erledigt/dokumentiert:** Begründete Erweiterung um vier Fixdateien im Ticket explizit festgehalten; Graphify auf 13.367 Nodes / 41.404 Edges / 365 Communities berichtigt. Neustart hat keine separate Millisekunden-Assertion; Health/Daten und vorherige Lock-Freigabe werden geprüft. Keine Codeänderung nach GO erforderlich.
- **Review-Grenzen:** Keine erneute vollständige Pipeline durch Reviewer; Rohlogs, Hashes, Image, Implementierung und verbundene Caller geprüft, lokal Windows/Node 24.22.1 Multipart 2/2 und Skip-Pfad verifiziert. Synthetische Linux-Quellkopie mit eigenem Git-Index, kein pristine Checkout; Code-Hash-Parität bestätigt. Historische Windows-only-Nachweise in M0-07 §9 ersetzen keinen Windows-Lauf auf T3-SHA.
- **Ticket-GO, kein Gesamt-M0-GO.** T4/T5 bleiben offen. Keine Integration nach main, kein Push, kein T4/T5/M1. Nachfolgender Commit ausschließlich Abschlussdokumentation.
- Unabhängiger Review: [M0-08-T3 independent DeepSeek review 82c0c6d3](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A6ffebd8b-c667-4395-91b0-b6a4036fe456%3Adelegate-task%3Am0-08-t3-independent-review-82c0c6d3)

## M0-08-T4 — Zwischenstand Automatisierung (2026-12-08)

- **Code:** `2dfd25c6fe59a0b2ab4d1051b0a0053df086eead` auf `m0/m0-08-platform-acceptance` (TDD-Fix des paketierten Health-Probes; Basis `781d5b05`). Kein Merge, kein Push.
- **TDD-Defekt:** Paketierter lokaler Start scheiterte an `HTTP 403` des mit `LH_DESKTOP_SERVER=1` laufenden Kindes, weil `waitUntilUp()` keinen Desktop-Capability-Header sendete. Rot `artifacts/m0-08-t4/tdd-t4-health-red.log`; Fix in `electron/main.cjs`; Grün `tdd-t4-health-green.log`, `tdd-t4-electron-wiring-green.log` **22/22**. Neue Regression in `tests/m0-07-electron-wiring-and-shutdown.test.ts`.
- **Build/Packaging:** 10/10 Schritte Exit 0, Native **33/33**, Build/Provider/Build-Server/Smoke-Electron/Electron-Builder/Post-Package-Smokes/Hygiene PASS. Artefakte: `LearnHarness.exe` SHA-256 `c3ad40396c6c91c931771d94447fa106fe09cf791402c22b36b592884c7bb2c6`; NSIS `LearnHarness-0.8.2-x64-setup.exe` SHA-256 `c75cf33241fa4b8a7fa3eee70d8b419004a988a604422da6ba8c94bb148fdc19`.
- **Audit-`5.4`:** Paketierte S1–S4 **85 Checks / 0 Fail** (`artifacts/m0-08-t4/acceptance-orchestrator-pass.json`): lokaler Lifecycle/Quit/Restart; Remote-v0.8.2-JSON Dry-run/Cancel/Apply mit genau einem Dialog und vollständigen DB-/Datei-/Referenz-/Activity-Index-Nachweisen; Remote-v0.9-SQLite-WAL-only mit byte-identischer Quelle; Session-Ablauf/Redirect/fehlgeschlagener Transfer mit atomar unverändertem Ziel. Echte Profile vor/nach identisch (`%APPDATA%\LearnHarness` `8cb688e2…` 1064 Dateien, `repo/data` `d7f4532a…` 171 Dateien).
- **Statische Gates:** `npx tsc --noEmit` Exit 0; `npm run lint` 0 Fehler/1 bekannte Warnung; `git diff --check 781d5b05..HEAD` Exit 0; `node --check electron/main.cjs` Exit 0; `graphify update .` Exit 0 (13.520 Nodes / 41.878 Edges / 334 Communities).
- **Harness-Korrektur (kein App-Defekt):** Der erste Sandbox-Lauf scheiterte in `Wait-AppHttp` mit `403`, weil der Runner `/api/health`/`/api/chats` extern ohne `x-learnharness-desktop` probte. Die historische v0.8.2-Readiness ist ihre Basis-URL (`waitUntilUp(url)`), ihre API bleibt capability-gated. Der Runner nutzt jetzt trusted Main-Log `server up:` (neue App erst nach authentifiziertem Health 200) + öffentliches `GET /` 200 als Fallback, sichert die App-Logs und probt `/api` extern nicht mehr. Keine Sicherheitsabschwächung; Fehlversuch in `artifacts/m0-08-t4/manual-evidence/run-nsis-failure-20261208.log`.
- **Zweiter NSIS-Lauf (2026-12-09):** Migration und Quit erfolgreich (`verify-m008-running.txt`, `server exited (code=0)`, `.profile.lock=False`); Runner stoppte danach vor `Invoke-Verify "upgraded after quit"` (keine `verify-m008-quit/restart/final`, keine `running verify script`-Zeile). App/DB gesund; Einordnung als Evidenz-/Konsolen-I/O-Hang am gemappten Ordner nach Standby. `resume-nsis-acceptance.ps1` schloss die fehlenden Schritte ohne Reinstall/Migration ab: `RESUME COMPLETED`, `verify-m008-quit/restart/final` (DB `ok`, Chat/Evidenz, Lock-Lifecycle), `m008-restart-main.log` Exit 0, `resume-summary.txt` `finalLockPresent=False`, `copied=True`. Nicht blockierend: ein `Get-FileHash`-In-Use-Warnhinweis im Restart-`.err.log`; DB-Abfrage/Integrität `ok`, Harness behandelt den Fall inzwischen sauber. **NSIS-Abnahme PASS.**
- **Visuelle GUI-Abnahme (2026-12-09):** Sandbox: **manuelle Nutzerbestätigung ohne Screenshot** (migrierte Daten sichtbar). Host: **Screenshot-Evidenz** `04-single-confirmation-dialog.png` (genau ein nativer Dialog, Ziel `127.0.0.1:61559`, 1 Chat/1 Anhang, Cancel/Migrate, Secrets-Hinweis) und `06-migrated-local-data.png` (Chat „Desktop v0.8 Session (T4 manual)“ + Study Progress „Cells / Solved without help“); **automatisierte Nachweise** `gui-running.txt` (remote SQLite: chat/evidence/integrity/health/lock), `gui-quit.txt`, `manual-gui-isolation.txt` (`%APPDATA%\LearnHarness`/`repo/data` before==after). Damit sind alle T4-Abnahmekriterien belegt.
- **Reviews:** Interner Zwei-Achsen-Review und unabhängiger DeepSeek-Read-only-Ticket-Review sind unten dokumentiert; beide **GO** auf `10c183e8` (+ Code `2dfd25c6`), 0 Blocker.

## M0-08-T4 - interner Zwei-Achsen-Review (2026-12-09)

- **Geprüfter Stand:** `6d33fbde49eba09481ebe3484cce7d80e93e3828` (Dokumentation/Evidenz) plus Code-Commit `2dfd25c6fe59a0b2ab4d1051b0a0053df086eead`; Basis `781d5b05`.
- **Standards: GO (0 Blocker).** Der Code-Fix ist minimal und auf den reproduzierten paketierten Health-Probe begrenzt (`electron/main.cjs`, Regressionstest); keine Sicherheitsabschwächung, keine weiteren Produktionsdateien geändert. Doku-/Evidenzaussagen sind durch Logs, Hashes und Screenshots belegt; echte Profile blieben vor/nach identisch; fremde `AGENTS.md`/`.scratch/`/`docs/agents/`-Änderungen unberührt.
- **Spec: GO (0 Blocker).** T4-Abnahmekriterien belegt: Build/Packaging/Smokes 10/10 Exit 0 und Native 33/33; Audit-`5.4`-Szenarien S1–S4 85/85 Checks; echte NSIS-Installation/Upgrade v0.8.2→M0-08, SQLite-Migration, Quit/Restart/Final in isolierter Sandbox; visuelle Dialog-/Datenabnahme (Host-Screenshots + manuelle Sandbox-Sichtprüfung ohne Screenshot). TDD-Rot/Grün für den Health-Fix nachvollziehbar; `/api`-Capability-Gate wurde nicht abgeschwächt.
- **Nicht blockierende Hinweise:** `verify-m008-restart.err.log` enthält den erwartbaren `Get-FileHash`-In-Use-Warnhinweis (laufende App hält DB); DB-Integrität/Abfrage im Bericht `ok`, Harness behandelt den Fall inzwischen. `probe exit:` ist leer (kosmetisch; DB-Query-Output vorhanden). Der erste NSIS-Fehlversuch (Harness-403) bleibt separat dokumentiert.
- **Grenzen:** Interne Prüfung ersetzt nicht den unabhängigen DeepSeek-Ticket-Review. Freigabe gilt nur für den geprüften Stand; Doku-Folgecommit nach Review bleibt zulässig, sofern keine Code-/Teständerung.

## M0-08-T4 - unabhängiger DeepSeek-Ticket-Review (2026-12-09)

- **Geprüfter Stand:** `10c183e8790283871222a42d2d2f3b04a30b31a6` (Doku/Evidenz inkl. internem GO) plus Code-Commit `2dfd25c6fe59a0b2ab4d1051b0a0053df086eead`; Basis `781d5b05`; Branch `m0/m0-08-platform-acceptance` (unpushed). Der Review war strikt read-only: kein Testlauf, keine Installation, kein Commit, kein Push.
- **Urteil:** **GO** für genau diesen Stand — **Standards GO / Spec GO, 0 Blocker**. Frischer unabhängiger DeepSeek-Review (`opencode`, `deepseek/deepseek-flash`, `variant: max`), getrennt vom internen Zwei-Achsen-Review.
- **Standards:** Code-Fix ausschließlich in `electron/main.cjs` plus Regressionstest; der Header wird nur bei gesetztem `desktopAPISecret` an die lokale `/api/health`-URL gesendet. `src/server/desktop-access.ts:65-77` prüft weiter length-/timing-safe, unauthentifizierte `/api`-Requests bleiben `403`. Rot-Log (`tdd-t4-health-red.log`, echter `HTTP 403`) und Grün-Log (`tdd-t4-health-green.log` 1/1, `tdd-t4-electron-wiring-green.log` 22/22) nachvollzogen; `git diff 2dfd25c6..10c183e8` ist doku-only.
- **Spec:** Build 10/10 PASS, Native 33/33, paketierte S1–S4 **85 Checks / 0 Fail**; Artefakt-Hashes erneut geprüft (`LearnHarness.exe` `c3ad4039…`, M0-08-Setup `c75cf332…`, Alt-Installer `090eab84…`); NSIS v0.8.2→M0-08, SQLite-Migration, Quit/Restart/Final und Lock-Lifecycle PASS (`RESUME COMPLETED`, `copied=True`); visuelle Evidenz deckt genau einen nativen Dialog und migrierten Chat/Study Progress, die Sandbox-Sichtprüfung ist als manuelle Nutzerbestätigung ohne Screenshot dokumentiert. Der frühere 403-Fehlversuch ist korrekt als Harness-Fehler eingeordnet (v0.8.2 nutzt Basis-URL-Readiness; API bleibt capability-gated). Status `IN ABNAHME`, M0/M0-08 `UNVERIFIED`, T5 offen, kein Merge/Push/M1.
- **Blockierende Befunde:** keine.
- **Nicht blockierende Hinweise (Doku-Nachlauf, vor `ERLEDIGT` eingearbeitet):** interner Review war in Ticket/STATUS/Checkpoint noch als offen geführt; README nannte `run-nsis.log` als sofortigen Restart-Nachweis, obwohl der NSIS-Restart erst im Resume ca. 10,5 h später lief (sofortiger Restart ist durch S1 belegt); `gui-quit.txt` ist kein Shutdown-Beweis, weil der Report gegen den noch laufenden Remote-Server erzeugt wurde; `verify-m008-quit/final` zitieren die letzte trusted Health-Log-Zeile statt einer frischen Probe; `Get-FileHash`-In-Use-Warnung und leerer `probe exit` bleiben kosmetisch; `build-summary.json` ist manuell regeneriert (Step-Logs stützen 10/10); unterschiedliche reale Profil-Digests sind getrennte Läufe mit jeweils before==after; README-Skriptanzahl drei statt vier. Keine Code-/Teständerung erforderlich.
- **Unabhängiger Review:** [M0-08-T4 independent DeepSeek ticket review](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3Ae15300a6-766a-48c5-9630-60dab8e7486d%3Adelegate-task%3A994eab15-48ff-4aa8-8036-767919d464bb)
- **Grenzen:** Freigabe gilt nur für `10c183e8` (+ Code `2dfd25c6`); die manuelle Sandbox-Sichtprüfung ist naturgemäß nicht artefaktisch nachprüfbar, Screenshots wurden gesichtet, aber nicht forensisch geprüft. Externes Ticket-GO bleibt beim Nutzer.

## M0-08-T4 — externes Ticket-GO akzeptiert (2026-12-09)

- **Akzeptierter Stand:** Unabhängiges DeepSeek-Ticket-`GO` auf `10c183e8790283871222a42d2d2f3b04a30b31a6` (+ Code `2dfd25c6fe59a0b2ab4d1051b0a0053df086eead`), Doku-Abschlusscommit `35d80be49beadc21ea456de63ded9b60ceb95f4e`.
- **Nutzerentscheidung:** Das unabhängige `GO` für M0-08-T4 wird ausdrücklich akzeptiert. T4 ist damit abgeschlossen; der Branch bleibt unpushed. Kein Merge nach `main`, kein Push, kein Start von `M1`.
- **Nächster Meilenstein:** M0-08-T5 (reale Debian-13-LXC/`systemd`-Abnahme, finale Windows-/Linux-Parität auf demselben Code-Stand, kumulativer GPT-6.2-Sol-High-Abschlussreview). T5 ist noch **nicht** abgeschlossen; Gesamt-M0/M0-08 bleibt **UNVERIFIED**.

## M0-08-T5 — interner Zwei-Achsen-Review (2026-12-09)

- **Geprüfter Stand:** Doku-/Evidenz-Commit `f7313d2336db2d11272fafd0dba151e02a574501`; finaler Code-Baum `2dfd25c6fe59a0b2ab4d1051b0a0053df086eead`, Build-HEAD `35d80be49beadc21ea456de63ded9b60ceb95f4e`; Basis `main @ bb2afd2e`. `git diff --name-only 2dfd25c6..HEAD` enthält ausschließlich `docs/v0.9.0/`-Dateien.
- **Standards: GO (0 Blocker).** Keine Produktionscode-/Teständerung; nur Ticket-, Checkpoint-, STATUS-, REVIEWS- und Runbook-Dokumentation. Das Runbook beschreibt die Phasen und die ausführenden, untracked Harness-Skripte (`artifacts/m0-08-t5/lxc-*.sh`); es benennt den einzigen Test-Transport-Shim (Download) sowie die synthetische Negativkontrolle transparent. Keine Passwörter/Secrets in den committeten Dateien; der Test-LXC-Zugang liegt ausschließlich in untracked `artifacts/`. Fremde `AGENTS.md`-/`.scratch/`-/`docs/agents/`-Änderungen bleiben unberührt, `git diff --check 2dfd25c6..HEAD` ist Exit 0, relative Markdown-Links existieren.
- **Spec: GO (0 Blocker).** Die reale LXC-Abnahme deckt alle Ticketphasen ab: Debian 13.6/`systemd` 257/Node 26.14.0, exakte Unit, Health/DB/Lock ohne Härtungsfehler, v0.8.2-Baseline, Upgrade/Migration mit `user_version=1`/`integrity_check=ok` und erhaltener Legacy-JSON, sauberer M0-08-Stop (`ExecMainStatus=0`, Lock entfernt) und Start, `SIGKILL`→`PROFILE_LOCKED` mit exaktem `lockPath` und Offline-Recovery, `SQLITE_DOWNGRADE_BLOCKED` sowie `SQLITE_PUBLISHED_ROLLBACK_BLOCKED` mit gestopptem Dienst und unangetastetem `standalone.prev`. Windows-/Linux-Parität ist auf Code-Stand `2dfd25c6` belegt (Windows 6.189/6.198, Linux 6.203/6.212, je 0 Fail; M0 Windows 427/427 mit 0 test-level Skips, Linux 436/441 = 427 + 14; die 14 Tests der zwei POSIX-only Suiten sind unter Windows vollständig übersprungen). Skips und Post-M5-Release-Assets inklusive CI-Matrix sind im Checkpoint §3 ehrlich dokumentiert (B1/B2 des unabhängigen Reviews nachgebessert).
- **Nicht blockierende Hinweise (transparent, keine Codeänderung):** Der erste Windows-`smoke-server --electron`-Lauf scheiterte an fehlendem `.next/standalone/lh-bundle-meta.json`, weil der T7-Test `.next` ohne erneute Kuration gebaut hatte; nach `build-server.mjs` PASS (Harness-Reihenfolge, kein App-Defekt). Der Linux-Container-Git-Status meldet auf dem Windows-Bind-Mount CRLF-bedingte `M`-Einträge; die native Testkopie nutzt `git ls-files`, und die fünf relevanten Quell-Hashes sind vor==nach identisch. Die Rollback-Blockade nutzt ein klar gekennzeichnetes Negativkontroll-Bundle (nur Health `503 retryable:false`), damit der reale Updater-/`systemd`-/Marker-Pfad deterministisch geprüft werden kann; es ist nicht releasefähig. v0.8.2 beendet per SIGTERM mit `ExecMainStatus=143` (Legacy ohne M0-08-Drain); der M0-08-Stop wurde separat mit Exit 0 belegt.
- **Grenzen:** Der interne Review ersetzt nicht den unabhängigen DeepSeek-Ticket-Review und den kumulativen GPT-6.2-Sol-High-Review. Die Freigabe gilt für Code `2dfd25c6` plus den geprüften Doku-Stand; Doku-Folgecommits ohne Code-/Teständerung bleiben zulässig. **Kein Merge/Push/M1.**

## M0-08-T5 — unabhängiger DeepSeek-Ticket-Review 1 (2026-12-09)

- **Geprüfter Stand:** HEAD `5dabe66f3c379d91aeba455208e3c1fe919f7c3d`; finaler Code-Baum `2dfd25c6fe59a0b2ab4d1051b0a0053df086eead`, Build-HEAD `35d80be4`; Basis `main @ bb2afd2e`. Frischer DeepSeek-Max-Read-only-Review (getrennt vom Implementer/Orchestrator); keine Dateiänderung/Testlauf/Push.
- **Urteil:** **Standards GO (0 Blocker) / Spec NO-GO (2 Doku-Blocker).** Die technische LXC-/`systemd`-Abnahme und die Windows-/Linux-Parität wurden anhand der Rohlogs und Hashes bestätigt; die Spec-Abnahme scheiterte ausschließlich an Dokumentationspflichten aus T5-Kriterium 3.
- **B1 (Doku):** Die zwei unter Windows vollständig übersprungenen POSIX-only M0-08-Suiten (`m0-08-update-server-contract` 12 Tests, `m0-08-standalone-sigterm` 2 Tests = 14 Tests) fehlten in der Skip-Liste; die Aussage „0 Skips“ und die Differenz Windows-M0 427 vs. Linux-M0 441 waren irreführend. **Behoben:** Ticket, Checkpoint §2/§3.1, Runbook §4 und STATUS weisen nun 9 test-level Skips + 2 suite-level Skips (14 Tests) und `441 = 427 + 14` explizit aus.
- **B2 (Doku):** Die im Ticket verlangte CI-Matrix fehlte in Checkpoint §3.2. **Behoben:** vierter Bullet „CI-Matrix (GitHub Actions) nach späterer Push-Freigabe“ ergänzt.
- **Nicht blockierende Hinweise:** `git diff --check` qualifiziert (`2dfd25c6..HEAD`); Runbook-Formulierung zu den untracked Harness-Skripten präzisiert; Windows-Gate-Summary um den Retry-PASS ergänzt; `t5-summary.json` auf den finalen Stand gebracht; Evidenzarchiv nach Service-Deaktivierung/Entfernen des veralteten In-Archiv-Selbsthashes neu erzeugt (`c4ec629d…`, 32.325 B); Test-LXC-Dienst `disabled/inactive`. Die synthetische Negativkontrolle und der Download-Shim bleiben klar als nicht releasefähig bzw. reiner Testtransport dokumentiert.
- **Nächster Schritt:** gezieltes unabhängiges DeepSeek-Re-Review auf dem nachgebesserten Doku-Commit; danach kumulativer GPT-6.2-Sol-High-Review. **Kein Merge/Push/M1.**

## M0-08-T5 — gezieltes unabhängiges DeepSeek-Re-Review (2026-12-10)

- **Geprüfter Stand:** HEAD `e56cfd334115e69cd914919a3d8643cd4db02337` (Doku-/Pause-Commit), nach B1/B2-Fix `7ae7f854`; finaler Code-Baum `2dfd25c6fe59a0b2ab4d1051b0a0053df086eead`, Build-HEAD `35d80be4`; Basis `main @ bb2afd2e`. Frische Read-only-Session, getrennt vom Erstreview und vom Implementer.
- **Urteil:** **Standards GO / Spec GO — 0 Blocker.** B1 (Windows-Skip-Inventar: 9 test-level + 2 suite-level/14 Tests; Linux-M0 441 = 427 + 14) und B2 (CI-Matrix in Checkpoint §3.2) sind vollständig geschlossen; die Rohlogs (windows-m0/linux-m0/linux-targeted/linux-runner-fixture) bestätigen die Zahlen. `git diff 2dfd25c6..HEAD` enthält ausschließlich `docs/v0.9.0/`; `git diff --check 2dfd25c6..HEAD` Exit 0; Evidenzarchiv `c4ec629d…`/32.325 B stimmt; Test-LXC `disabled/inactive`; keine Secrets/echten Profile.
- **Nicht blockierende Resthinweise (in diesem Doku-Nachtrag erledigt):** GPT-Brief auf aktuellen Archivhash/Commit-Zahl/Dateizahl aktualisiert; Checkpoint §13 HEAD-Angabe präzisiert; T5-Ticket auf `git diff --check 2dfd25c6..HEAD` vereinheitlicht; Checkpoint §1-Doksliste ergänzt; AGENTS-Formulierung korrigiert; `windows-typecheck.log` mit Wrapper-Zeile versehen.
- **Nächster Schritt:** kumulativer GPT-6.2-Sol-High-Abschlussreview; danach Nutzerfreigabe-Gate. **Kein Merge/Push/M1.**

## M0-08 — kumulativer GPT-6.2-Sol-High-Review 1 (2026-12-10, NO-GO)

- **Geprüfter Stand:** `main @ bb2afd2e .. 2e72915a373888a135a1c47cf5f55796a55d82ce`, Code-Baum `2dfd25c6`; 30 Commits, 23 Dateien. Frontier-Review (GPT-6.2 Sol High, `reasoningEffort: high`), strikt read-only.
- **Urteil:** **NO-GO** mit vier Blockern in `scripts/update-server.sh`; die technische LXC-/Windows-/Linux-Abnahme und die Fortgeltung der übrigen M0-Verträge wurden bestätigt. Vom Nutzer akzeptiert.
- **B1:** EnvironmentFile-Escapes konnten zu einem anderen `LH_DATA_DIR` als dem systemd-Dienst führen (z. B. `My\ Profile`). **Fix:** systemd-resolved Probe via `systemd-run --property=EnvironmentFile=… /usr/bin/env -0`; reale LXC-Probe PASS.
- **B2:** Zwischen Vorprüfung und Swap konnte ein laufender SQLite-Dienst eine DB veröffentlichen. **Fix:** erneute Zielprüfung nach vollständigem Stopp und vor dem Swap; bei Abbruch Neustart des kompatiblen aktuellen Dienstes. Reale LXC-Probe PASS.
- **B3:** Fehler von `is-active`/`show MainPID` konnten als bestätigter Stopp gelten. **Fix:** jede Abfrageabweichung außer 0/3 bzw. ungültige MainPID fail-closed; Regressionen 15/16.
- **B4:** `process.exit(1)` im Schema-Prüf-Catch konnte eine private Profilkopie hinterlassen. **Fix:** Cleanup vor dem Exit; reale LXC-Probe PASS.
- **Fix-Commit:** `8026149459a40182cb52672435b7d3541e81ce66` (`fix(m0-08-t5): close updater blockers B1-B4 with systemd-resolved env and fail-closed guards`); T2-Vertragstests **17/17 Pass**; T5-Re-Abnahme mit neuem Updater PASS; Evidenz `6fb99683…`/30.070 B.
- **Nächster Schritt:** finale Windows-/Linux-Gates auf `80261494`, interner Zwei-Achsen-Review, unabhängiger DeepSeek-Nachreview und gezielter Frontier-Nachreview. **Kein Merge/Push/M1.**

## M0-08-T5 — unabhängiger DeepSeek-Review der B1–B4-Fixes (2026-12-10)

- **Geprüfter Stand:** Code `80261494` (B1–B4-Fixes), Diff `2e72915a..80261494`; strikt read-only.
- **Urteil:** **Standards NO-GO / Spec GO für den B1–B4-Fixumfang.** B1–B4 funktional behoben und durch Tests 13–17 sowie reale LXC-Proben belegt; ein neuer Standards-Blocker **S1**: Die `systemd-run`-Probe führte `/usr/bin/env` als root mit den EnvironmentFile-Variablen aus. Bei einer vom Dienstbenutzer schreibbaren Env-Datei (Template erlaubte `learnharness:learnharness`) wären `LD_PRELOAD`/`LD_AUDIT`/`GCONV_PATH` als root wirksam.
- **Nicht blockierende Hinweise:** Probe filterte nicht auf `LH_DATA_DIR`/`PORT`; EnvironmentFile-Pfad-Escaping ungetestet; B2-Nicht-SQLite-Zweig, `show MainPID`-Fehler/leere PID ungetestet; Doku/Skip-Zahlen auf 12-Test-Stand; `systemd-run` neue harte Voraussetzung.
- **Fix:** `e5ca2159` — Probe mit `--uid=<SERVICE_USER>`, nur `LH_DATA_DIR`/`PORT` aus dem Probe-Ergebnis, Env-Template strikt `root:learnharness 0640`, Tests 18–20 und verschärfter Test 13.

## M0-08-T5 — gezieltes DeepSeek-Re-Review der S1-Härtung (2026-12-10)

- **Geprüfter Stand:** Code `e5ca215922f1159ac502ef94edef1b491c822007`; strikt read-only.
- **Urteil:** **Standards GO / Spec GO (S1-Scope) — 0 Blocker.** S1 geschlossen: Probe läuft als Dienstbenutzer, nur `LH_DATA_DIR`/`PORT` werden übernommen, Env-Template root-owned; Test 13 prüft `--uid` und echte Probe-Autorität (Decoy im Env-File, echter Pfad nur im Probe-Ergebnis); Tests 18–20 decken B2-Nicht-SQLite, `show MainPID`-Fehler und leere PID ab; B1–B4 und M0-Verträge unverändert. Reale LXC-Proben B1/B2/B4 PASS mit dem e5ca-Updater (`final-config.sha256` `b32df698…`).
- **Nicht blockierende Resthinweise:** Doku-Traceability auf `e5ca2159`/20 Tests nachziehen; finale Windows-/Linux-Gates auf `e5ca2159`; Env-Datei-Owner wird nicht zur Laufzeit erzwungen (Template/Setup dokumentieren root-owned); ein direkter realer `--uid`-Argv-Log wäre stärker als Code+Test+Hash.
- **Grenze:** Kein T5-Gesamt-GO; finale Gates und Frontier-Nachreview stehen aus. **Kein Merge/Push/M1.**

## M0-08-T5 — T11-RSS-Budgetänderung (Nutzerentscheidung, 2026-12-10)

- **Anlass:** Der T11-Server-Peak-RSS war unter Linux/Node 26 instabil: Der grüne Volllauf lag mit 469.942.272 B (1,83 MiB) unter dem 450-MiB-Limit; weitere Läufe lagen bei 471.961.600 B (0,10 MiB über), 486.944.768 B, 495.095.808 B und 507.121.664 B.
- **Diagnose:** 10 isolierte Läufe im identischen Image/Kommando ergaben Median 469,1 MB, σ 26,4 MB, Spanne 435,9–530,4 MB, **3/10 FAIL**; Alt-Code `2dfd25c6` 462,3/466,8 MB; `git diff 2dfd25c6..HEAD` enthält keine T11-Code-/Teständerung; Client-Peak stabil 281–285 MB; Windows/Node 24 316–325 MB. Keine Regression, sondern Runtime-/GC-/Allocator-Variabilität bei einem 450-MiB-Limit auf dem Median. Bericht: `artifacts/m0-08-t5/diagnosis/t11-diagnosis-report.md`.
- **Entscheidung:** Linux/Node 26 **450 → 600 MiB** (629.145.600 B); Windows und alle Nicht-Linux-Plattformen bleiben bei **450 MiB**. Keine Heap-Begrenzung, keine Produktionscode-Änderung, keine Abschwächung der Streaming-, Request-Größen- oder Integritätsassertions. Umgesetzt als `T11_SERVER_RSS_LIMIT_BYTES`; Commit `4147cc66454fcf1ec2847a77f19bdac6363c0978`.
- **Validierung:** 3/3 isolierte Linux-T11-Läufe **PASS**, Peaks 472,6/467,0/510,1 MB, `serverRssLimit=629145600 platform=linux`.
- **Interner Delta-Review (2026-12-10): Standards GO / Spec GO für den Delta-Umfang.** Die Änderung ist auf die Testkonstante, die Log-Ausgabe und die Assertion-Meldung begrenzt; alle funktionalen T11-Assertions (maxRequestBytes ≤ 17 MiB, Commit < 4096 B, parts ≥ 5, Client < 380 MiB, Integrität/Datenübernahme) bleiben unverändert; der Plattformzweig ist korrekt (Linux 600, sonst 450); keine Produktionsdatei berührt.
- **Nächster Schritt:** finale Linux-M0-/Windows-T11-Nachweise, dann kumulativer GPT-6.2-Sol-High-Nachreview. **Kein Merge/Push/M1.**

## M0-08 — Frontier-Nachreview 2 (NO-GO) und B1/B2-Nachfixes (2026-12-10)

- **Geprüfter Stand:** `0f56d19614f14ed6f6793aa17f0d9b2036899e9b`; zweiter GPT-6.2-Sol-High-Review, strikt read-only. **NO-GO** mit B1 (optionale `EnvironmentFile`-Glob-Muster), B2 (Wiederanlauf des bisherigen Bundles ohne Schema-/Profilprüfung) und einem Doku-Widerspruch in Checkpoint §3.1. B3, B4, S1 und die T11-Budgetänderung wurden ausdrücklich bestätigt und nicht erneut aufgerollt.
- **TDD-Reproduktion:** Regression **21** (optionaler Glob mit Treffern und abweichendem Datenpfad) und **22** (beim Stopp veröffentlichte DB `user_version=2` gegen aktuelles Schema 1). Rot-Lauf `artifacts/m0-08-t5/diagnosis/b1-b2-red.log`; nach dem Fix **22/22 Pass**, `b1-b2-green.log`.
- **B1-Fix:** Optionale Dateien und Glob-Muster werden nicht mehr mit `fs.existsSync()` als literaler Pfad geprüft, sondern unverändert an die systemd-Probe übergeben (optionales `-` bleibt erhalten, Glob-Expansion macht systemd); nur fehlende literale Pflichtpfade fail-closed. Reale LXC-Probe **PASS**: `EnvironmentFile=-/tmp/lh-b1-glob-conf.d/*.conf` → `Effective LH_DATA_DIR: /tmp/lh-b1-glob-real` → `SQLITE_DOWNGRADE_BLOCKED`; `lxc-evidence/lh-t5/b1-glob-real-probe.log`.
- **B2-Fix:** `inspect_data_dir_compat` mit `mode=current` (`SQLITE_SCHEMA_CURRENT_INCOMPATIBLE` / `CURRENT_DATA_DIR_UNREADABLE`); vor jedem `systemctl start` nach dem Post-Stop-Abbruch wird das bisherige Bundle gegen die veröffentlichte DB geprüft. Reale LXC-Probe **PASS**: `ExecStop` setzt `user_version=2`, aktuelles Bundle Schema 1 → `SQLITE_SCHEMA_CURRENT_INCOMPATIBLE`, Dienst `inactive`, kein Swap; `lxc-evidence/lh-t5/b2-schema-real-probe.log`.
- **Updater/Evidenz:** `scripts/update-server.sh` SHA-256 `a2e9ed822e09938468df5336d4b9cb4740037d287680c3321c1d7b51c620b4fe`; Evidenzarchiv `53d9d2592b77456179b40621c1dc783caea76d3759835c15d25b09f7594b4c22`, 32.033 B, 103 Dateien.

## M0-08 — Frontier-Nachreview 3 (NO-GO) und Randfall-Fixes (2026-12-11)

- **Geprüfter Stand:** `d1adc93919e3add833d57dcc8dae75e275a9a1fc`; dritter GPT-6.2-Sol-High-Review, strikt read-only. **NO-GO** mit B1 (Manager-`DefaultEnvironment=` vs. Unit-`Environment=`, literalem `%` im Glob-Pfad), B2 (defekter `learnharness.db`-Symlink) und dem offenen Vollsuite-Paritätsgate. B3, B4, S1 und T11 wurden erneut bestätigt.
- **TDD:** Regressionen **23** (defekter DB-Symlink), **24** (Manager-Env vs. Unit-`Environment=` bei optionalem Glob ohne Treffer) und **25** (`%`-Glob mit Treffer). Alt-Code-Rot `b1b2-edge-old-red.log`; nach dem Fix **25/25 Pass** (`b1b2-edge-green2.log`).
- **B1-Fix:** Unit-`Environment=` wird in die Probe übernommen; `%` wird nicht mehr verdoppelt; Globs, die `systemd-run` nicht auflösen kann, werden nach einem Fehlversuch lokal expandiert und als literale Dateien erneut durch systemd geparst. Reale LXC-Proben **PASS** (`b1-manager-real-probe.log`, `b1-percent-real-probe.log`).
- **B2-Fix:** `lstatSync` erkennt jeden DB-Eintrag; defekter Symlink → `SQLITE_SCHEMA_UNREADABLE`, Dienst `inactive`, kein Neustart. Reale LXC-Probe **PASS** (`b2-symlink-real-probe.log`).
- **Updater/Evidenz:** `5d7417ca939854deb68ddb241090fc3c91511daec45b0e045020274aaa4e4c6b`; Evidenzarchiv `41a3c12c6ced4b55ebb81ff0c79de66d4d3238577b954de867701230ebab02ff`, 33.661 B, 110 Dateien.
- **Offen:** Vollsuite-Paritätsgate (Linux + Windows auf `28d89d07`) und anschließender gezielter Frontier-Nachreview. **Kein Merge/Push/M1.**
- **Doku:** Checkpoint §3.1 nach den Randfall-Fixes korrigiert auf **25 T2- + 2 SIGTERM-Tests = 27** und **Linux-M0 454 = 427 + 27**.
- **Finale Gates (2026-12-11):** Linux-Vollsuite **6.225/6.216/0/9** (3.948.532,160 ms), Linux-M0 **454/449/5** (1.273.892,925 ms; T11 493.322.240 B < 600 MiB), gezielt **34/34**, SIGTERM **2/2**, typecheck/lint/build/provider/curation/Smoke Exit 0, Quell-Hashes vor==nach; Windows-Vollsuite **6.198/6.189/0/9** (2.099.130,119 ms; T11 365.793.280 B < 450 MiB), Windows-M0 **427/427**, T11-Gegenprobe **21/21** (358.731.776 B < 450 MiB). **Gezielter GPT-6.2-Sol-High-Nachreview steht aus. Kein Merge/Push/M1.**

## M0-08 — Frontier-Nachreview 4 (NO-GO) und B1-Scope-Limitierung (2026-12-11)

- **Geprüfter Stand:** `39bfd9098fe93c4c3943f8d791cbab6661cd2c05`; vierter GPT-6.2-Sol-High-Review, strikt read-only. **NO-GO** mit B1 (Glob-Fallback-Reihenfolge/-zeichen, `Environment=`-Roundtrip) und Doku-Status; **B2 GO**, B3/B4/S1/T11 bestätigt.
- **Nutzerentscheidung:** automatische Updates nur für eindeutig auflösbare systemd-Konfigurationen; nicht unterstützte/mehrdeutige Konfigurationen fail-closed **vor** Dienststopp/Swap.
- **B1-Fix:** Genau eine verpflichtende, literale `EnvironmentFile=` mit sicherem absoluten Pfad; die Datei definiert `LH_DATA_DIR` (`PORT` optional). `Environment=`/`UnsetEnvironment=` für `LH_DATA_DIR`/`PORT`, mehrere Dateien, Globs, optionales `-` und unsichere Pfade werden mit `SYSTEMD_ENV_UNSUPPORTED` abgelehnt. Die Dateiwerte werden von systemd über `systemd-run --uid=… --property=EnvironmentFile=<literal path> /usr/bin/env -0` aufgelöst; kein Glob-Fallback und keine temporäre Unit mehr.
- **TDD:** Vertragssuite **25/25**; Tests 2/3/21/24/25 auf den unterstützten Umfang bzw. die Fail-closed-Diagnose angepasst. Reale LXC-Proben **PASS**: `b1-supported-real-probe.log` (Manager-Decoy, Leerzeichen im Wert, eine Datei) und `b1-unsupported-real-probe.log` (optionaler Glob/`Environment=LH_DATA_DIR` → `SYSTEMD_ENV_UNSUPPORTED`, Dienst aktiv, kein Download/Stop).
- **Updater/Evidenz:** `dca3f9a7ca9da64de429f7bfbb65a4a1b61912ca3de3af0005f91a12d4e8f2bc`; Evidenzarchiv `710479440f96e77795d12db48fdb9206493a620626fac71aea0a39c697351760`, 34.673 B, 115 Dateien.
- **Linux-M0-Rerun:** 454/449/5 **PASS**, T11 493.322.240 B < 600 MiB. **Offen:** Doku-Abschluss und gezielter Frontier-Nachreview. **Kein Merge/Push/M1.**

## M0-08 — Frontier-Nachreview 5 (NO-GO) und B1-Pfadidentität (2026-12-11)

- **Geprüfter Stand:** `91424045c6fb143416d3eac0e8ea1f82afed9416`; fünfter GPT-6.2-Sol-High-Review, strikt read-only. **NO-GO**: (1) `EnvironmentFiles` wurde shell-zerlegt, Quotes konnten einen anderen sicheren Pfad erzeugen; (2) die Probe konnte `LH_DATA_DIR` aus einem Manager-`DefaultEnvironment` beziehen; (3) `..`/Symlink-Pfadidentität war nicht gesichert; (4) Doku-SHA-Zuordnung widersprüchlich. B2 **GO**, B3/B4/S1/T11 bestätigt.
- **B1-Fix (`8d928c70`):** `EnvironmentFiles` wird als unveränderter `systemctl show`-Pfad plus separates `(ignore_errors=...)`-Flag geparst; Quotes/Backslashes/Leerzeichen werden vor der Probe fail-closed abgelehnt. Die Probe setzt `Environment=LH_DATA_DIR=`/`PORT=` und nimmt die Werte aus der Pflichtdatei; fehlt der Eintrag, wird abgebrochen. `LH_DATA_DIR` muss kanonisch sein (keine `.`/`..`-Segmente).
- **TDD:** Vertragssuite **25/25**; Tests 24/25 um fehlende Datei, Manager-Default, `..`-Pfad und literale Quote-Pfade erweitert. Reale LXC-Fälle A–D (Glob, `Environment=`, fehlendes `LH_DATA_DIR` + Manager-Default, `..`-Pfad) **PASS**, jeweils vor Download/Stop.
- **Updater/Evidenz:** `0c5f457068da163ba309fefa6ab7c76ba61ed4d4e198cee90b2d18621034df34`; Evidenzarchiv `94c5e1f23cdfc52b65dd4b689529074256dc0c9f10dcdf3bf9e98e2e42081e20`, 35.171 B, 116 Dateien.
- **Finaler M0-Rerun:** `8d928c70`, 454/449/5, T11 467.144.704 B < 600 MiB; SHA-Zuordnung in Checkpoint §2 (Vollsuite `28d89d07`; M0-Vorstände `28d89d07`/`7689da83`). Doku-Status konsolidiert.
- **Offen:** gezielter Frontier-Nachreview. **Kein Merge/Push/M1.**

## M0-08 — Frontier-Nachreview 6 (NO-GO) und Mount-/PORT-Fix (2026-12-11)

- **Geprüfter Stand:** `b80d77703e91a4be86f7e01427f041dc789a9eba`; sechster GPT-6.2-Sol-High-Review, strikt read-only. **NO-GO**: (1) service-spezifische Mount-Namespaces (`BindPaths=` u. a.) konnten ein anderes Profil einblenden; (2) ein fehlendes `PORT` in der Pflichtdatei konnte vom Manager-`DefaultEnvironment` abweichen; (3) Doku-SHA-/Archiv-Zuordnung. B2 **GO**, B3/B4/S1/T11 bestätigt.
- **B1-Fix (`bb6fc1b9`):** `BindPaths=`, `BindReadOnlyPaths=`, `RootImage=`, nicht-`/` `RootDirectory=`, `MountImages=`, `ExtensionImages=`, `TemporaryFileSystem=` sowie `PrivateTmp=`/`ProtectHome=`-Kollisionen werden fail-closed abgelehnt. Die Pflichtdatei muss `LH_DATA_DIR` **und** einen numerischen `PORT` definieren; ein Manager-`PORT` wird nicht inferiert.
- **TDD:** Vertragssuite **25/25**; Tests 24/25 um fehlendes `PORT`, `BindPaths` und `TemporaryFileSystem` erweitert. Reale LXC-Fälle A–F **PASS**.
- **T7-Streaming-Flake:** M0-Ausreißer 50,63 MiB (Schwelle 48,07); isoliert 4/4 PASS (5,5–8,4 MiB), Vollsuite 3,78 MiB, finaler M0 2,68 MiB. Kein Limit-/Testfix.
- **Finaler M0-Rerun:** `bb6fc1b9`, 454/449/5, 1.288.739,421874 ms, T11 469.737.472 B < 600 MiB, T7 2,68 MiB; gezielt 34/34, SIGTERM 2/2, Gates/Hashes PASS. Vollsuite `28d89d07` 6.225/6.216/0/9; Windows 6.198/6.189/0/9.
- **Updater/Evidenz:** `0ef780f4ccd67850d118ab48d47e7f3d3f8a4c8c5919a704867ccde998a8824d`; Evidenzarchiv `fc58535bd093e6d2f50aec5bae1daac67f6c85db3ffb08465e36659eee6c7779`, 35.535 B, 117 Dateien.

## M0-08 B1 C1 — Vertragsreview 1 (GPT-6.2 Sol High, 2026-12-11, NO-GO)

- **Geprüfter Stand:** Vertragsentwurf `docs/v0.9.0/m0-08/B1-updater-operating-contract.md`; Baseline `bb6fc1b9`; strikt read-only.
- **Urteil:** **NO-GO für die Implementierung in der vorliegenden Fassung**; drei akzeptierte **in-contract**-Blocker: (1) Fail-open in `inspect_data_dir_compat` bei fehlendem/unlesbarem Profil, (2) Env-Drift-Diagnose mit ungeprüftem Neustart und ungesicherter manueller Pfad, (3) unzureichende Erhaltung der bestehenden 25 Vertragstests/Fixture. Die enge Betriebsgrenze selbst wurde als verhältnismäßig bestätigt; Out-of-contract-Fälle sind keine Blocker.
- **Thread:** [M0-08 B1 C1 Betriebsvertrag Review (GPT-6.2 Sol High)](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A8c418eca-bdc9-4c8b-bb23-00e40d2750db%3Adelegate-task%3A6d34a18c-4880-4b50-990e-55e29f49b4f1).

## M0-08 B1 C1 — gezielte Vertragsnachprüfung 2 (GPT-6.2 Sol High, 2026-12-11, GO)

- **Geprüfter Stand:** revidierter Vertrag `b7117e9f9119de3c4e202c6a52d55b68d0df6b41d1dfb2ecc0a93babf7f4b235` (194 Zeilen); strikt read-only.
- **Urteil:** **GO für die drei Korrekturen, keine in-contract-Restblocker.** Fail-open geschlossen (alle vier Kompatibilitätsprüfungen, Abnahmefall), Env-Drift/manueller Pfad ohne ungeprüften Neustart, Testerhalt inkl. Fixture/B3/Test 12/Test 3 und sechs neuer Regressionen. T2/B2/B3/B4/S1/T11/T7 gelten fort; Scope auf Updater, POSIX-Vertragssuite und Doku begrenzt.
- **Thread:** [M0-08 B1 C1 Vertragsnachprüfung (GPT-6.2 Sol High)](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A729b18c0-e9e1-46c6-868f-4ef8ec0a37b7%3Adelegate-task%3Adb935687-fc78-4e12-b7a4-962f73324bb4).

## M0-08 B1 C1 — interner Zwei-Achsen-Review (2026-12-11, GO)

- **Geprüfter Stand:** Arbeitsbaum auf `de1f3b1e`, Code `1600ab2e…`, Tests `308c36fb…`, Vertrag `b7117e9f…`; strikt auf den C1-Scope begrenzt.
- **Standards: GO (0 Blocker).** Nur `scripts/update-server.sh`, die POSIX-Vertragssuite und Doku geändert; keine Anwendungskern-/Deploy-Unit-/UI-Änderung. Bash-Syntax, Typecheck und ESLint Exit 0; `git diff --check` auf den geänderten Dateien sauber; keine Secrets/echten Profile; Test-LXC 115 isoliert und am Ende `inactive/disabled`.
- **Spec: GO (0 Blocker).** Vertrag §4.1/§4.3/§5 vollständig umgesetzt: kein `LH_ENV_FILE`-Fallback/`LH_DATA_DIR`-Override, PORT `1..65535`, symlink-freies existierendes Profil, `/proc`-Env-Match, `PrivateNetwork=yes/no`, fail-closed bei fehlendem/unlesbarem Profil in allen Kompatibilitätsprüfungen; T2/B2/B3/B4/S1/T11/T7 durch die 25 Bestandsfälle plus neue Regressionen erhalten; manueller Pfad dokumentiert. Keine Assertion-Abschwächung.
- **Nicht blockierende Hinweise:** Die einfachen Fehlerzweige „`/proc` nicht lesbar“ und „`LH_DATA_DIR` ist kein Verzeichnis“ sind code-reviewed, aber nicht separat als Unit-Test ausgeführt; die realen LXC-Fälle decken die angrenzenden Pfade ab. Kein Merge/Push/M1.

## M0-08 B1 C1 — unabhängiger Implementierungsreview (2026-12-11, GO, akzeptiert)

- **Geprüfter Stand:** Commit `79c771f3986b58d922bad0caade79edd2914afb9`; Vertrag `b7117e9f…`, Updater `1600ab2e…`, Vertragssuite `308c36fb…`; strikt read-only (DeepSeek Max, frische Session).
- **Urteil:** **Standards GO / Spec GO, 0 Blocker; vom Nutzer akzeptiert.** Die drei Review-1-Blocker sind geschlossen (Fail-open, Env-Drift/manueller Pfad, Testerhalt/Fixture); Scope bleibt auf Updater, POSIX-Vertragssuite und Doku begrenzt; T2/B2/B3/B4/S1/T11/T7 gelten fort; Evidenz (31/31 Vertragstests, finaler Linux-M0 460/455/0/5, LXC-115) plausibel und konsistent. Nicht blockierende Hinweise (REVIEWS-Redaktion, Vertragskopf-SHA, historische Fallback-Texte, zwei nicht separat unit-getestete Fehlerzweige, Arbeitsbaum- statt Commit-Hash-Lauf bei identischen Quell-Hashes, PORT-Trim-Nuance) sind dokumentiert und ohne Nachfix vertagt.
- **Thread:** [M0-08 B1 C1 Implementierungsreview (DeepSeek Max)](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A1175ce6d-8396-4adb-ae43-0e56d467f6fb%3Adelegate-task%3Ac8fea0db-1b55-4ea6-9cdc-5a14fbb0fca0).
- **GitHub-Status (§10/§19/§23/§24):** Project `LearnHarness development` (#15 M0) folgt realen Ereignissen; `Ready for Release`/`Released` nur nach Integration/Release durch den Maintainer. `origin/main` bleibt die stabile v0.8.x-Linie, `origin/develop/v0.9.0` ist der öffentliche Entwicklungsbranch; Sync (#36), Sicherheitskorrektur (#30) und D9 erfolgen separat nach dem M0-Gate; kein separates v0.8.3-Release. **Offen:** kumulativer GPT-6.3-Astra-Abschlussreview (durch diese Session ausgelöst). **Kein Merge/Push/M1 ohne ausdrückliche Nutzerfreigabe.**

## M0-08 — kumulativer GPT-6.3-Astra-Abschlussreview (2026-12-12, NO-GO) und C1-Fixes B1/B2

- **Geprüfter Stand:** `efb69dc0` (Produktionsbaum = `79c771f3`); GPT-6.3-Astra, medium reasoning, strikt read-only. **Urteil: NO-GO** mit zwei akzeptierten Befunden: **B1** manueller Upgrade-Pfad (Tarball-`|| true`-Verschlucken + ungesicherter Source-Rebuild) und **B2** `PORT`-Trim vor dem Quellwertvergleich. Fortgeltung von T2/B2/B3/B4/S1/T11/T7, kombinierte Evidenz und GitHub-Prozessführung wurden bestätigt; keine redundanten Vollgates gefordert.
- **B2-Fix:** `probedPort` wird unverändert validiert und mit `/proc` verglichen (Normalisierung erst für die Health-URL). Tests **32** (Whitespace-`PORT` abgelehnt — Rot gegen alten Code) und **33** (`03000` beidseitig akzeptiert, Health-URL `3000`). Suite **33/33 Pass**.
- **B1-Fix:** `docs/setup-and-operation.md` §6.3 — beide manuelle Wege (Tarball und Source-Rebuild) teilen dieselbe fail-closed Vorprüfung: effektives Profil per `systemd-run`-Probe bestimmen, verifizierter Stopp (`is-active` + `MainPID=0`), Marker- und `PRAGMA user_version`-Abgleich gegen das Zielschema, Abbruch vor Löschen/Start, kein `|| true` auf Prüfungen. Nachweis: `artifacts/m0-08-t5/manual-path-check.sh` im Linux-Container — aktive/fehlende/inkompatible Fälle brechen ohne Bundle-Berührung/Start ab, kompatibler Fall läuft durch (`MANUAL_PATH_CHECK_PASS`).
- **Offen:** gezielte unabhängige Nachprüfung der B1/B2-Fixes auf dem neuen Commit. **Kein Merge/Push/M1.**

## M0-08 B1/B2 — gezielte Nachprüfung (GPT-6.3 Astra, medium, 2026-12-12, NO-GO) und B1-Nachfix

- **Geprüfter Stand:** `2ae44103`; **Urteil: NO-GO — B2 GO, B1 offen.** B1.1 Markerprüfung unverbindlich (`|| true`, ohne DB kein Schemaabgleich), B1.2 `EnvironmentFile` fest vorgegeben statt aus der Unit abgeleitet; Spiegel-Nachweis deckte Marker-ohne-DB, fehlgeschlagene Inspektion und falsche Profilzuordnung nicht ab.
- **B1-Nachfix:** §6.3 hat jetzt **eine** gemeinsame Vorprüfung für beide Varianten (keine Duplikation): `EnvironmentFile` wird aus `systemctl show -p EnvironmentFiles` abgeleitet (genau eine literal absolute Datei, sonst Abbruch); Marker sind bindend (unlesbares Profil → Abbruch, Recovery-/Migrationsmarker → Abbruch für jedes Ziel, beliebige Marker + Legacy-Ziel → Abbruch); Schemaabgleich wie zuvor. Nachweis: `artifacts/m0-08-t5/manual-path-check-b1.log` — 9/9 Fälle PASS (aktiv, fehlend, inkompatibel, legacy, Marker-only legacy/sqlite, kein Verzeichnis, Unit-Env-Bindung, kompatibel); alle drei Doku-Blöcke `bash -n` OK.
- **Offen:** gezielte Frontier-Nachprüfung nur zu B1.1/B1.2 auf dem neuen Commit. **Kein Merge/Push/M1.**

## M0-08 B1.1/B1.2 — Frontier-Nachprüfung (GPT-6.3 Astra, medium, 2026-12-12, NO-GO) und Restfix

- **Geprüfter Stand:** `3426cc8e`; **Urteil: NO-GO — beide Befunde verbessert, nicht vollständig geschlossen.** B1.1: `grep`-Auswertungen weiterhin mit `|| true` verschluckt (Fehler = leerer Trefferbestand, ohne DB `PREFLIGHT OK` möglich); Lesefehler- und Nicht-Recovery-Marker-Fälle unbelegt. B1.2: relatives `LH_DATA_DIR` akzeptiert (Auflösung in Shell ≠ App/`WorkingDirectory`).
- **Restfix (minimal):** Markerzählung per `grep -c` mit numerischer Validierung (Auswertungsfehler → `ABORT` statt leer=pass); `LH_DATA_DIR` muss absolut, kanonisch und symlink-frei sein (`realpath`-Identität), sonst `ABORT`. Keine neue Abstraktion, keine Scope-Erweiterung.
- **Nachweis mit den tatsächlichen dokumentierten Befehlen:** `artifacts/m0-08-t5/manual-actual-check.sh` extrahiert den §6.3-Block wörtlich aus der Doku und führt ihn aus (nur `systemctl`/`systemd-run`/`sudo` gestubbt) — **7/7 PASS**: relatives Profil, kompatibel, Marker-only (sqlite/legacy), grep-Ausfall (Exit 2), inkompatibles Schema, fehlende Env-Datei; Log `artifacts/m0-08-t5/manual-actual-check.log`.
- **Offen:** gezielte Frontier-Nachprüfung nur zu B1.1 (`grep`/Marker) und B1.2 (relatives `LH_DATA_DIR`) auf dem neuen Commit. **Kein Merge/Push/M1.**

## M0-08 B1.1 und B1.2 · Abschluss der gezielten Frontier-Nachprüfungen (2026-12-12)

- `80b1fd23` erhielt **B1.2 GO / B1.1 NO-GO**. Bei fehlender DB konnte eine trotz Exit 2 ausgegebene Null oder eine einzelne leere Zählung zu einer falschen Freigabe führen.
- `154a88e6fea33c7611fadccb63535862b27114ff` erhielt im unabhängigen Nachreview **B1.1 GO, 0 Restblocker**. Der Nutzer hat dieses GO akzeptiert. Beide Zählungen erfordern jeweils Exit 1 mit Null oder Exit 0 mit positiver Ganzzahl.
- Nachweis im wörtlich extrahierten Bash-Block aus §6.3, synthetisches Profil ohne DB, simulierte Dienstbefehle. Lokal unter `artifacts/m0-08-t5/` liegen `b11-counts.sh`, `b11-red.log` (6/10 fehlgeschlagen) und `b11-green.log` (14/14 bestanden, einschließlich vier zusätzlicher Markerkontrollen). Der Reviewer hat die Block-Hashes abgeglichen. Die Freigabe betrifft B1.1 allein.

## Kumulative M0-Freigabe (2026-12-12)

- **Unabhängiger Frontier-Review, technisches GO** auf `caf2bf90d290c2ec11b324cd9b6b8d2f679b649a`. Die lokale Basis `bb2afd2e` belegt M0 bis M0-07. Die Nachweise für M0-08 T1–T4 und die T5-Plattformabnahmen gelten fort. Der Reviewer hat die Änderungen seit `efb69dc0` mit der Reviewkette und den gezielten Nachweisen abgeglichen (33/33 Vertragstests, 14/14 Markerproben). Seit `154a88e6` änderte sich nur die Prüfdokumentation. Keine erneute Vollabnahme.
- **Nicht blockierender Bedienhinweis** zu [§6.3](../../setup-and-operation.md) beim manuellen Rebuild. Node kann `.next/standalone/lh-bundle-meta.json` ohne führendes `./` als Modulnamen behandeln. Mit vorhandener SQLite-Datenbank kann die Prüfung nach Dienststopp sicher abbrechen. Ein absoluter Zielpfad vermeidet das. Die bisherigen Proben verwendeten absolute Pfade. Keine Änderung der Anleitung in dieser Abschlussdokumentation.
- **Integrationsstopp** bis zur ausdrücklichen Nutzerfreigabe. Das technische GO ist an den genannten Commit gebunden. Keine Freigabe für Push, Release oder M1.

## M0 – Nutzerfreigabe und Integration (2026-12-12)

Der Nutzer hat das kumulative GO auf `caf2bf90d290c2ec11b324cd9b6b8d2f679b649a` akzeptiert und den Integrationsstopp aufgehoben. M0 ist nach dem Fast-Forward auf `276294fe` abgeschlossen. [Integrationsnachweis](../M0-08-CHECKPOINT.md) §23. Der Reviewstand bleibt unverändert.
