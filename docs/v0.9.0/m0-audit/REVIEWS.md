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
- **Noch offen:** interner Zwei-Achsen-Review, frischer unabhängiger DeepSeek-Read-only-Ticket-Review. **Kein Review-GO in diesem Zwischenstand.**

## M0-08-T4 - interner Zwei-Achsen-Review (2026-12-09)

- **Geprüfter Stand:** `6d33fbde49eba09481ebe3484cce7d80e93e3828` (Dokumentation/Evidenz) plus Code-Commit `2dfd25c6fe59a0b2ab4d1051b0a0053df086eead`; Basis `781d5b05`.
- **Standards: GO (0 Blocker).** Der Code-Fix ist minimal und auf den reproduzierten paketierten Health-Probe begrenzt (`electron/main.cjs`, Regressionstest); keine Sicherheitsabschwächung, keine weiteren Produktionsdateien geändert. Doku-/Evidenzaussagen sind durch Logs, Hashes und Screenshots belegt; echte Profile blieben vor/nach identisch; fremde `AGENTS.md`/`.scratch/`/`docs/agents/`-Änderungen unberührt.
- **Spec: GO (0 Blocker).** T4-Abnahmekriterien belegt: Build/Packaging/Smokes 10/10 Exit 0 und Native 33/33; Audit-`5.4`-Szenarien S1–S4 85/85 Checks; echte NSIS-Installation/Upgrade v0.8.2→M0-08, SQLite-Migration, Quit/Restart/Final in isolierter Sandbox; visuelle Dialog-/Datenabnahme (Host-Screenshots + manuelle Sandbox-Sichtprüfung ohne Screenshot). TDD-Rot/Grün für den Health-Fix nachvollziehbar; `/api`-Capability-Gate wurde nicht abgeschwächt.
- **Nicht blockierende Hinweise:** `verify-m008-restart.err.log` enthält den erwartbaren `Get-FileHash`-In-Use-Warnhinweis (laufende App hält DB); DB-Integrität/Abfrage im Bericht `ok`, Harness behandelt den Fall inzwischen. `probe exit:` ist leer (kosmetisch; DB-Query-Output vorhanden). Der erste NSIS-Fehlversuch (Harness-403) bleibt separat dokumentiert.
- **Grenzen:** Interne Prüfung ersetzt nicht den unabhängigen DeepSeek-Ticket-Review. Freigabe gilt nur für den geprüften Stand; Doku-Folgecommit nach Review bleibt zulässig, sofern keine Code-/Teständerung.
