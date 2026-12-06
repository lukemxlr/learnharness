# Paket 5: Core-Deckel, RAM & `ENOSPC`-Gate (`T12`)

Stand: 2026-12-06. Paketbranch `m0/paket-5-budgets-streaming-enospc`, Basis `main` @ `81300519`.

## Grenzen und Ablauf

- Nutzerauftrag: `T12` (`4.3` + Merge-Deckel-Anteil `3.10`), strikt TDD und Ponytail bei Bedarf. Kein Merge nach `main`, kein `git push`, kein Start von `M0-07`. Stopp bei externem Paket-GO auf exakt geprüftem Commit.
- Orchestrator verantwortet die Architekturentscheidungen sowie Kern-Server-Änderungen in `src/server/backups-v2.ts` (256-MiB-Core-Deckel nach Merge/Replace, Streaming-Export ohne Voll-RAM-Reads, SQLite `.iterate()`-Scans/-Merges, Streaming-Graph-JSONL-Merge, Manifest-Limits, Disk-Space-Budget, Zero-Alloc-Swap-Fenster in Replace, `ENOSPC`-/Recovery-Härtung).
- Implementer-Delegation an DeepSeek über OpenCode / OpenRouter (`openrouter/deepseek/deepseek-v4.1-flash-1017`, `variant: "max"`), frische Worktrees, strikt TDD, 0 Datei-Überlappung:
  - **Worker 1:** Streaming-Primitives in `src/server/backup-archive.ts` (`onDigested` im Single-Pass-`diskPath`-Packer, `onBeforeExtract`-Callback nach Pass-1-Größenvalidierung, Erhalt echter FS-Errnos wie `ENOSPC` statt Umverpackung) und `src/server/library.ts` (`iterateLibraryArchiveDiskEntries` + Streaming-Header-Sniff/SHA-256 für PDF/Bilder in `reconcileLibraryCatalog`/`parseLibraryArchive`) + Unit-Tests (`tests/m0-audit-streaming-primitives-4-3.test.ts`).
  - **Worker 2 (nach Integration von Worker 1 + Orchestrator-Kern):** Mehrprozess-Abnahmesuite in `tests/m0-audit-budgets-enospc-4-3.test.ts` (256-MiB-Core-Deckel mit ~150+150 MiB und akzeptiertem <=256-MiB-Merge + Sicherheitsbackup; Export, Replace und Merge nahe 2 GiB in separaten Prozessen mit externer Spitzen-RSS- und Plattenplatzmessung; `ENOSPC`-Injection vor sowie im Swap-/Journal-Pfad inkl. Recovery).
- Externer Abschlussreview: GPT 6.2 Sol (`reasoningEffort: "high"`), read-only auf synthetischen Temp-Profilen; Nachreviews strikt auf bestätigte Blocker und betroffene Fix-Pfade beschränkt.
- Vollständige M0-Testläufe strikt getrennt von `npx tsc --noEmit` und ESLint.
- Vorbestehende Änderungen in `AGENTS.md`, `.scratch/`, `docs/agents/` bleiben unberührt.

## Architekturentscheidungen (`T12`)

1. **Single-Pass Streaming-Archiver & Errno-Treue (`src/server/backup-archive.ts`):**
   - `TarWriteEntry` (`diskPath`-Variante) erhält optionales `onDigested?: (sha256: string, sizeBytes: number) => void`: `tarChunks` berechnet SHA-256 im selben 64-KiB-Lesedurchlauf und meldet den Digest direkt nach EOF-Prüfung (0 TOCTOU, 1x Disk-I/O, O(64 KiB) RAM).
   - `validateTarFilePaths` liefert `{ totalBytes, entryCount }`; `UnpackTarOptions` erhält `onBeforeExtract?: (summary: { totalBytes: number; entryCount: number }) => void` für zentralen Disk-Budget-Check vor dem ersten Datei-Write.
   - `extractTarGzToDir` und `validateTarFilePaths` lassen echte FS-Errnos (`ENOSPC`, `EDQUOT`, `EACCES`, `EPERM`, `EROFS`, `EMFILE`, `ENFILE`, `EIO`, `EISDIR`, `ENOTDIR`) mit `.code` unverfälscht durch statt sie als `"Invalid or oversized backup archive"` zu maskieren.
2. **Streaming-Library-Export & Low-RAM-Dateiinspektion (`src/server/library.ts`):**
   - `iterateLibraryArchiveDiskEntries` liefert `library/catalog.json` als `Buffer` und Dateien als `{ path, diskPath, size, expectedSha256, relPath }` (`iterateLibraryArchive` bleibt unverändert für V1).
   - PDF- und Bild-Dateien (bis 25 MiB) werden über 1-KiB-Header gesnifft und in 64-KiB-Chunks gehasht (kein 25-MiB-`readFileSync` bzw. `scratch`-Buffer pro Datei); ZIP/Text/ipynb behalten ihre bestehende Vollprüfung.
3. **256-MiB-Core-Deckel nach Merge & Replace (`src/server/backups-v2.ts`):**
   - Gemeinsamer Core-Größenrechner identisch zu `createBackupSnapshotV2` (`learnharness.db` + sämtliche verwalteten Core-Dateien aus `V2_FILE_MANAGED_TOP_FILES` und `V2_FILE_MANAGED_TOP_DIRS`, inkl. unberührter Live-Core-Ordner beim Merge).
   - Identische Prüfung in Dry-Run und Live-Merge (vor Journal/Swap) sowie Replace; optionales `VACUUM` auf `mergedDbPath` in Staging nur falls `freelist_count > 0` das Ergebnis unter 256 MiB senken kann.
4. **Abbau verbleibender RAM-Spitzen (`src/server/backups-v2.ts`):**
   - `createBackupSnapshotV2` streamt `tmpDbSnapshot`, alle verwalteten Dateien und Study-Library-Dateien über `diskPath` + `onDigested`.
   - Alle `.all()`-Abfragen in `collectReferencedAttachmentIdsFromDb`, `validateStoredJsonPayloads`, `mergeSqliteDatabasesInStaging` und `PRAGMA foreign_key_check` auf `.iterate()` umgestellt.
   - Streaming-Zeilenleser (`StringDecoder` + 64-KiB-Buffer) für JSONL-Zählung und atomaren Merge von `graph/{nodes,chains,sessions,coverage}.jsonl`.
   - Größenbegrenzung für `backup-manifest.json` (32 MiB) und kleine JSON-Metadateien.
5. **Plattenplatz-Budget, Zero-Alloc-Swap & `ENOSPC`-/Recovery-Härtung (`src/server/backups-v2.ts`):**
   - `assertSufficientDiskSpace` via `fs.statfsSync` (sicherer Fallback bei `ENOSYS`/`ENOTSUP`) vor Export-`VACUUM INTO`, vor Extraktion (`onBeforeExtract`), vor Live-Merge-DB-Kopie und vor Swap-Journal.
   - Frühzeitige Freigabe von `preparedArchivePath` direkt nach `extractTarGzToDir` und von `stagedDbPath` direkt nach `mergeSqliteDatabasesInStaging`.
   - Replace-Modus baut `stageDir/.replace-library` (per Rename + atomarer `catalog.json`) vor dem Swap auf, sodass Phase 2c ein einzelner O(1)-Ordner-Rename ohne Disk-Allokation ist.
   - `recoverInterruptedBackupRestoreV2` bereinigt nach Journal-Recovery sicher verwaiste `.restore-stage-*`, `.restore-transfer-*.tar.gz`, `.backups/.snapshot-*`/`.backups/*.tmp-*` sowie nachweislich abgelöste/leere `.restore-rollback-*` (niemals Löschung auf Verdacht bei fehlender Live-DB).

## Aktueller Stand

- Branch `m0/paket-5-budgets-streaming-enospc` auf Basis `main` @ `81300519` erstellt.
- Veralteter Paket-4-Status in der Übersichtstabelle von `docs/v0.9.0/m0-audit/REVIEWS.md` korrigiert.
- Nächster Schritt: Worker 1 (Streaming-Primitives in `backup-archive.ts` & `library.ts`) delegieren.
