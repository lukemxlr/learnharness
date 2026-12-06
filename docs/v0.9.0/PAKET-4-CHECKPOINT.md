# Paket 4: Atomarer Streaming-Transport (T11)

Stand: 2026-12-06. Paketbranch `m0/paket-4-atomic-streaming-transport`, Basis `main` / `d2f6ef64`.

## Grenzen und Ablauf

- Nutzerauftrag: T11 (`3.5` + Transport-Anteil `3.10`), TDD und Ponytail. Kein Push, kein Merge nach `main`, kein Vorziehen von T12 oder M0-07. Stop bei externem Paket-GO auf exakt geprüftem Commit.
- Orchestrator verantwortet Protokolldesign, Schnittstellenverträge und Server-Atomarität (`src/server/backups-v2.ts` inkl. vollständiger Entfernung von `_allowPreUploadedTargetAttachments`, `src/server/library.ts` Abbau `Map<string, Buffer>`, `src/server/backup-archive.ts` Disk-Streaming, `src/server/backups.ts` Typ-/Streaming-Kompatibilität).
- Implementer-Delegation: DeepSeek über OpenCode / OpenRouter (`openrouter/deepseek/deepseek-v4.1-flash-1017`, `variant=max`), frische Worktrees, strikt TDD + Ponytail, 0 Datei-Überlappung:
  - Worker 1: Desktop-Client `electron/local-migrate-v2.cjs` + Aktualisierung der 3 bestehenden Desktop-Test-Mocks (`m0-06b`, `m0-audit-exclusion-filters-desktop-3-11`, `m0-audit-local-migrate-3-13`).
  - Worker 2: Umfassende Transportabbruch-, Datenintegritäts-, Snapshot-Konsistenz- sowie echte HTTP-Routen-/Spitzen-RSS-/Requestgrößen-Testsuite (`tests/m0-audit-desktop-transport-3-5-3-10.test.ts`).
- Externer Reviewer: GPT 6.2 Sol (`reasoningEffort: "high"`), genau 1 unabhängiger Paket-Review auf dem eingefrorenen Paket-Commit; Nachreviews ausschließlich bestätigte Blocker und betroffene Fix-Pfade.
- Vollständige M0-Testläufe strikt getrennt von Typecheck (`npx tsc --noEmit`) und ESLint. Nur synthetische Temp-Profile (`LH_DATA_DIR`).
- Vorbestehende Änderungen in `AGENTS.md`, `.scratch/`, `docs/agents/` unverändert erhalten und nicht Teil des Pakets.

## Protokoll- & Schnittstellenvertrag (T11)

1. **Kein Vorab-Upload von Anhängen (`3.5`):**
   - `electron/local-migrate-v2.cjs` ruft niemals `POST /api/attachments` auf und verschluckt niemals Anhangs- oder Uploadfehler über `skippedAttachments` (`ok: true` bei fehlenden/defekten Anhängen ausgeschlossen; `skippedAttachments: 0` bei Erfolg).
   - `src/server/backups-v2.ts` entfernt `_allowPreUploadedTargetAttachments` (und das ungenutzte `fallbackDir` in `verifyReferencedAttachmentsResolvable`) vollständig.
2. **Ein konsistenter Quellstand + gestreamtes `.tar.gz`-Archiv (`3.5` + `3.10`):**
   - SQLite-Snapshot (`snapshotSqliteDb`, unverändertes Open-Verhalten wegen `5.4`-Grenze) erfolgt **vor** Dateisammlung. Bei `!dryRun` bildet `localBackupPath` den eingefrorenen Quellstand für das Archiv (nur 1 `snapshotSqliteDb`-Aufruf; Sicherheitskopie und Upload stammen bytegenau aus demselben Stand). Bei `dryRun` wird ein temporärer SQLite-Snapshot mit Live-Dateien in ein temporäres `.tar.gz` gestreamt.
   - Reines Node-Built-in-Streaming (`fs` 64-KiB-Chunks + POSIX ustar/PAX + `zlib.createGzip`) ohne Voll-RAM-Base64-Pufferung; `backup-manifest.json` (Format 2 für SQLite, Format 1 für Legacy-JSON, `includesLibrary`, `fileChecksums`, `counts`) wird als letzter Eintrag geschrieben; `archiveSha256` wird beim Schreiben mitberechnet.
   - Anhangsintegrität beim Packen (Binary-SHA-256 === ID, `.meta.json`-Konsistenz inkl. regulärer `notes.extracted.json`/`meta.json`-Anhänge) wird strikt geprüft.
3. **Begrenzter Multi-Part-HTTP-Transport + atomare Server-Aktivierung (`3.5` + `3.10`):**
   - Upload in festen Parts (`PUT /api/backups/import/library?id=<archiveTransferId>`, `fileId = part_000000..`, Standard 16 MiB <= `MAX_LIBRARY_TRANSFER_FILE_BYTES = 25 MiB`, optional per `partSizeBytes` testbar).
   - Commit/Preview via kleinem JSON-Body an `POST /api/backups/import`: `{ archiveTransferId, partCount, archiveSha256, mode: "merge", dryRun }`.
   - Deterministisches Cleanup in `finally` (`DELETE /api/backups/import/library?id=<archiveTransferId>` + lokale Temp-Dateien).
   - Server-Ingest (`importArchiveTransferV2Async` / `importBackupArchiveV2Async` in `src/server/backups-v2.ts`) assembliert Parts gestreamt via `assembleBackupTransferToFile` (inkl. optionaler `expectedSha256`- & `maxBytes`-Prüfung) in `os.tmpdir()` und aktiviert ausschließlich über `restoreFromArchiveSourceV2Async`.
4. **Abbau `Map<string, Buffer>` (`3.10`):**
   - `readLibraryTransfer` in `src/server/library.ts` liefert verifizierte Dateipfade (`Map<string, string>`) statt `Map<string, Buffer>`.
   - `writeTarGzFile` in `src/server/backup-archive.ts` streamt `diskPath`-Einträge (`TarWriteEntry`) in 64-KiB-Chunks.
   - `importChunkedProfileV2Async` und `importChunkedProfile` akzeptieren `ReadonlyMap<string, Buffer | string>` ohne Vollpufferung.

## Aktueller Stand

- Server-Atomarität & Verträge umgesetzt und lokal verifiziert auf `ba287a714bf15e2356cac60575342ddee0f96ca1`:
  - `_allowPreUploadedTargetAttachments` (und `fallbackDir`) vollständig aus `src/server/backups-v2.ts` entfernt.
  - `readLibraryTransfer` liefert verifizierte Dateipfade (`Map<string, string>`) statt `Map<string, Buffer>`; `assembleBackupTransferToFile` prüft Existenz, Symlinks, `maxBytes` und optionales `expectedSha256`.
  - `writeTarGzFile` in `src/server/backup-archive.ts` streamt `diskPath`-Einträge in 64-KiB-Chunks.
  - `importArchiveTransferV2Async` und `importBackupArchiveV2Async` ergänzt; `importChunkedProfileV2Async` und `importChunkedProfile` ohne Vollpufferung.
  - Nachweise: `tests/m0-audit-desktop-transport-3-5-3-10.test.ts` + `tests/study-library.test.ts` **7/7 grün**; `tests/m0-audit-exclusion-filters-3-11.test.ts` **30/30 grün**; getrennt danach repo-weit `npx tsc --noEmit` **Exit 0**, `npx eslint` der 5 Server-/Testdateien **Exit 0**, `git diff --check` **Exit 0**.
- Worker 1 v2 (`db17e6e6`) geprüft, als `efe2094a` per Cherry-Pick integriert und um 4 Orchestrator-Härtungsfixes in `electron/local-migrate-v2.cjs` ergänzt (Per-Chunk-Buffer gegen asynchrones `gzip.write`-Buffer-Aliasing bei großen Dateien, `Transform`-Hash-Stream mit regulärem Backpressure, Windows-Close-Wait im Fehlerpfad, `Math.min(partSizeBytes, archiveSize)` + genaue `coreBytes`/`libraryBytes` im Manifest).
  - Nachweise: `m0-06b` + `m0-audit-exclusion-filters-desktop-3-11` + `m0-audit-local-migrate-3-13` + `m0-audit-desktop-transport-3-5-3-10`: **32/32 Tests, 4 Suites, 0 Fehler, 0 Skips, Exit 0**; separat `npx eslint` und `git diff --check` **Exit 0**.
- Worker 2 (`c4c04910`) als `d7e0089c` integriert; internes Zwei-Achsen-Review + kleine Härtungen als Prüfcommit `0f6e20bbd195d739f6c2bf59b565e62507bfc0b2` eingefroren.
- **Externer Paket-Review 1 (GPT 6.2 Sol High auf `0f6e20bbd195d739f6c2bf59b565e62507bfc0b2`):** **NO-GO** — 5 konkret reproduzierte Blocker:
  1. Desktop-Snapshot konnte SQLite und Study Library aus unterschiedlichen Quellständen mischen (`local-migrate-v2.cjs`).
  2. V1-JSON-Import mit `libraryTransferId` verschob Library-Aktivierung durch `stagedLibrary` hinter `importProfile` (`src/server/backups.ts`).
  3. V1-Route `app/api/backups/import/route.ts` reichte `archiveSha256` nicht an `assembleBackupTransferToFile` weiter.
  4. v0.8-Desktop-Migration zur V1-Route prüfte fehlende referenzierte Anhänge nicht, wenn Meta + Binary fehlten (`local-migrate-v2.cjs`).
  5. Abrupter Prozessabbruch nach V2-DB-Swap hinterließ assembliertes Transferarchiv in `os.tmpdir()` (`src/server/backups-v2.ts`).
- **TDD-Nachbesserung aller 5 Blocker (Orchestrator):**
  - Rotnachweis: 5 neue gezielte Regressionstests in `tests/m0-audit-desktop-transport-3-5-3-10.test.ts` vor Fix **0/5 bestanden** (alle 5 Blocker exakt reproduziert).
  - Enge Fixes:
    1. `electron/local-migrate-v2.cjs`: Vor-/Nach-Snapshot-Dateibaum- & SQLite-/WAL-Fingerprints in `createLocalSafetyCopy` und `dryRun`; inkonsistenter Snapshot wird verworfen und abgebrochen.
    2. `src/server/backups.ts`: Explizite `libraryOrder: "before-core"` in `importChunkedProfile` erhält Library-vor-Core-Reihenfolge ohne `Map<string, Buffer>`.
    3. `app/api/backups/import/route.ts`: Weiterleitung und Typprüfung von `archiveSha256` an `assembleBackupTransferToFile` (bei weiter unveränderter V1-Route ohne M0-07-Cutover).
    4. `electron/local-migrate-v2.cjs`: Vollständiger Scan referenzierter Anhangs-IDs (SQLite row-by-row `.iterate()` + Legacy-JSON/JSONL) und Fail-Closed-Prüfung vor Upload.
    5. `src/server/backups-v2.ts`: Live-Transferarchive werden als `.restore-transfer-<uuid>.tar.gz` in `targetDir` gestaged (Dry-Run weiter ausschließlich in `os.tmpdir()`) und von `recoverInterruptedBackupRestoreV2` bei Crash-Recovery bereinigt (mit `preserveTransferPath`-Schutz für laufenden Restore).
  - Grünnachweis nach Fix: 5/5 Blocker-Tests grün; danach vollständige M0-Suite (`tests/m0-*.test.ts`, 23 Dateien): **226/226 Tests, 51 Suites, 0 Fehler, 0 Skips, Exit 0** (`.scratch/paket4-blocker-full-m0.log`); V1-Regressionstests (`study-library.test.ts`, `backups-and-opening.test.ts`): **12/12, Exit 0**.
  - Getrennt danach: repo-weit `npx tsc --noEmit` **Exit 0**, `npx eslint` auf allen 9 Paket-TS-Dateien **Exit 0**, `node --check electron/local-migrate-v2.cjs` **Exit 0**, `git diff --check` **Exit 0**, `graphify update .` **Exit 0** (12.602 Knoten).
- **Gezielte Nachreviews 1–6b (GPT 6.2 Sol High, jeweils frische Read-only-Session auf synthetischen Temp-Profilen):**
  - Nachreview 1 auf `aacdf9ba`: **Blocker 2 und Blocker 3 bestätigt geschlossen**; Restfälle in Blocker 1 (WAL-Commit direkt nach `VACUUM INTO`), Blocker 4 (`>1 MiB` Goal-/Chat-Anhangsreferenzen & JSON-escapte URLs) und Blocker 5 (paralleler Live-Import löscht fremdes `.restore-transfer-*`).
  - Nachreview 2 auf `71adf57e`: **Blocker 4 und Blocker 5 bestätigt geschlossen** (`_prepareTempArchive` im exklusiven Restore-Lock nach Recovery, `>16 MiB`-Grenze + escaped-slash-Regex); nur noch Blocker 1 (SQLite-Snapshot-Konsistenz) offen.
  - Nachreviews 3–6b (`71433d1d`, `a85148df`, `bb3ebddf`, `b4a53f8e`): schrittweise Schließung von Framing-/NUL-, Raw-TEXT-/Storage-Class-, `rowid`/`_rowid_`- und generierten `VIRTUAL`/`STORED`-Alias-Fällen in der SQL-Hash-Heuristik; Nachreview 6b auf `b4a53f8e` reproduzierte als letzten Fall das gleichzeitige Überschatten aller drei Rowid-Aliase (`rowid`, `_rowid_`, `oid`).
- **Endgültiger Fix Blocker 1g (`d0b95c3687b76b57f9f70d208410a1f132c1ab45`, net -61 Zeilen):**
  - Handgeschriebener SQL-Zustands-Hasher (`hashSqliteLogicalState`) vollständig entfernt und durch `verifySqliteSnapshotUnchanged` ersetzt: Fast-Path über Vor-/Nach-Snapshot-DB+WAL-Fingerprint (`preDb === postSnapDb === afterDb`), bei Abweichung (z. B. Auto-Checkpoint oder beliebige SQLite-/WAL-Mutation inkl. versteckter B-Tree-Rowids bei drei überschatteten Aliasen) bytegenauer gestreamter SHA-256-Abgleich gegen einen temporären Verifikations-`VACUUM INTO`-Snapshot (mit deterministischem `finally`-Cleanup).
  - Neue Regression `Blocker 1g` (alle 3 Rowid-Aliase überschattet, `INSERT OR REPLACE` nach `VACUUM INTO` im Live- und Dry-Run) vor Fix **ROT**, nach Fix **7/7 `Blocker 1*`-Tests GRÜN**.
  - Finale lokale Gates auf `d0b95c3687b76b57f9f70d208410a1f132c1ab45`:
    - Vollständige isolierte M0-Suite (`tests/m0-*.test.ts`, 23 Dateien): **234/234 Tests, 51 Suites, 0 Fehler, 0 Skips, Exit 0** (`.scratch/paket4-blocker7-full-m0.log`).
    - Getrennt danach: repo-weit `npx tsc --noEmit` **Exit 0**, `npx eslint` auf allen 9 Paket-TS-Dateien **Exit 0**, `node --check electron/local-migrate-v2.cjs` **Exit 0**, `git diff --check` **Exit 0**, `graphify update .` **Exit 0** (12.602 Knoten).

## Abschluss: externes Paket-GO / vereinbarter Stop (2026-12-06)

- Frischer unabhängiger GPT-6.2-Sol-High-Nachreview 7 abgeschlossen: **GO für Paket 4 (`T11`) auf exakt `d0b95c3687b76b57f9f70d208410a1f132c1ab45`**. **Blockierende Befunde: Keine.**
- [Originales abschließendes Nachreview 7](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A09f5de23-dec4-4dcf-8ff0-0d39ba37e9ac%3Adelegate-task%3Apaket4-t11-targeted-rereview7-blocker1-gpt62sol) (Verlauf der vorgelagerten Reviews siehe [Review-Protokoll](./m0-audit/REVIEWS.md)).
- Reviewer-Verifikation (read-only, ausschließlich synthetische Temp-Profile): Fast-Path bei unverändertem Fingerprint, SHA-256-Übereinstimmung bei reinem WAL-Auto-Checkpoint ohne Datenänderung, Abbruch vor jedem Upload/Import bei WAL-Commit inkl. aller 7 `Blocker 1*`-Regressionen (`1`–`1g`), vollständiges Cleanup temporärer Verifikationsdateien; Fortgeltung von Blockern 2–5 sowie den unveränderten T11-Abnahmepfaden (begrenzte HTTP-Requestgröße & Spitzen-RSS ~100 MiB, Streaming ohne Anhangs-Vorabuploads, Entfernung `_allowPreUploadedTargetAttachments`, atomare Server-Aktivierung & Rollback).
- `T11` **ERLEDIGT auf Paketbranch `m0/paket-4-atomic-streaming-transport`**. `STATUS.md`, `REVIEWS.md`, `T11` und dieser Checkpoint entsprechend aktualisiert. Dieser Abschlusscommit enthält **ausschließlich Dokumentation** (`git diff d0b95c3687b76b57f9f70d208410a1f132c1ab45..HEAD -- src app electron tests` ist leer); das GO bleibt an den exakten Code-Commit `d0b95c3687b76b57f9f70d208410a1f132c1ab45` gebunden.
- **STOP erreicht. Kein Merge nach `main`, kein `git push`, kein Start von `T12` oder `M0-07`.** `M0-07`/`M0-08` bleiben **UNVERIFIED**; `T12` offen. Keine laufenden Implementierungs-/Reviewworker. Vorbestehende Änderungen in `AGENTS.md`, `.scratch/` und `docs/agents/` unverändert erhalten; kein Worktree-/Branch-Cleanup vor Nutzerfreigabe.

## Integration und Abschluss auf main (2026-12-06)

- Nutzer akzeptiert externes GO. Vor Integration geprüft: `d0b95c3687b76b57f9f70d208410a1f132c1ab45` ist direkter Vorfahr von `66b17c0b14987922652bad21907c260daaefdc40`; der einzige Folgecommit `66b17c0b` betrifft ausschließlich `docs/v0.9.0/` (`PAKET-4-CHECKPOINT.md`, `STATUS.md`, `REVIEWS.md`, `T11`). Code und Tests sind gegenüber `d0b95c36` unverändert.
- `main` per `git merge --ff-only m0/paket-4-atomic-streaming-transport` von `d2f6ef64` auf `66b17c0b` integriert.
- Frische Abschlussprüfungen auf `main` @ `66b17c0b`:
  - Vollständige isolierte M0-Testsuite: **234/234 Tests, 51 Suites, 0 Fehler, 0 Skips, Exit 0** (`node --import tsx --test` über alle 23 `tests/m0-*.test.ts`, `.scratch/paket4-main-final-m0.log`).
  - Getrennt danach: `npx tsc --noEmit` (**Exit 0**), `npx eslint` auf allen 9 TS-Dateien des Paket-Diffs `d2f6ef64..66b17c0b` (**Exit 0**), `node --check electron/local-migrate-v2.cjs` (**Exit 0**), `graphify update .` (**Exit 0**, keine Code-Topologieänderung).
- Dokumentation auf `main` abgeschlossen: `STATUS.md`, `REVIEWS.md`, `T11` (`ERLEDIGT` auf `main`; Audit `3.5` geschlossen, Audit `3.10` bleibt bis zum Abschluss von `T12` teilweise offen) und dieser Checkpoint.
- Cleanup sicher integrierter Worktrees/Branches durchgeführt: `m0/paket-4-atomic-streaming-transport` (`git branch -d`) sowie alle 3 sauberen, nachweislich in `main` integrierten Worker-Worktrees und -Branches (`t3/desktop-atomic-streaming-transport`, `t3/947b8351`, `t3/expand-t11-desktop-transport-e2e-tests`) entfernt und `git worktree prune` ausgeführt.
- Erhalten: `repo-beta-paket-1` (`fix/beta-v080-paket-1`), `feat/exam-platform-m1-m5` sowie vorbestehende Änderungen in `AGENTS.md`, `.scratch/` und `docs/agents/`.
- **`M0-07`/`M0-08` bleiben UNVERIFIED. Kein Push, kein Start von Paket 5 (`T12`).**
