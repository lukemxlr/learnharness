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

- Paketbranch `m0/paket-4-atomic-streaming-transport` auf `d2f6ef64` angelegt.
- Nächster Schritt: Server-Atomarität & Verträge per TDD umsetzen und auf dem Paketbranch verifizieren, danach DeepSeek-Worker 1 (`local-migrate-v2.cjs` + bestehende Test-Mocks) starten.
