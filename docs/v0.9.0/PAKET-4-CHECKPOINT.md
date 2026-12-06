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
- Nächster Schritt: Gezieltes externes GPT-6.2-Sol-Nachreview ausschließlich für die 5 bestätigten Blocker und betroffenen Fix-Pfade seit `0f6e20bbd195d739f6c2bf59b565e62507bfc0b2`. Stop bei externem Paket-GO; kein Merge nach `main`, kein Push.
