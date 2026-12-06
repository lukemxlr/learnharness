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

## Aktueller Stand — Externes Paket-5-GO auf `e19783f7` (STOPP)

- **Ergebnis:** **Externes Paket-5-GO (`T12`: Audit `4.3` + Merge-Deckel-Anteil `3.10`)** durch GPT 6.2 Sol (`reasoningEffort: "high"`) auf exakt **`e19783f709ebf9ce3b548e275e64a9dc518bb3d6`** (`m0/paket-5-budgets-streaming-enospc`, Basis `main` @ `81300519974bec76f28cfe8bdf4471baa10e1eb8`).
- **Commit-Verlauf (Code & Tests bis zum GO-Commit `e19783f7`):**
  1. `eaa8b021` — Start-Checkpoint `PAKET-5-CHECKPOINT.md` & Korrektur des veralteten Paket-4-Status in `docs/v0.9.0/m0-audit/REVIEWS.md`.
  2. `a4c75a7f` — Integration Worker 1 (DeepSeek / OpenCode, [Paket 5 Worker 1: Streaming archive & library primitives (TDD)](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3Ae620fd48-9989-44ac-8649-68b3a30aef0d%3Adelegate-task%3Apaket5-t12-worker1-streaming-primitives), `73d64eba`): `src/server/backup-archive.ts`, `src/server/library.ts`, `tests/m0-audit-streaming-primitives-4-3.test.ts` (11/11).
  3. `bd40e91e` — Orchestrator-Kernimplementierung (TDD): `src/server/backups-v2.ts`, `tests/m0-audit-budgets-enospc-core-4-3.test.ts`.
  4. `a8d58428` — Integration Worker 2 (DeepSeek / OpenCode, [Paket 5 Worker 2: Large-profile (~2 GiB / 256 MiB), RSS, disk & ENOSP...](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A09702f29-6ed6-440a-8d66-88188727632b%3Adelegate-task%3Apaket5-t12-worker2-large-profile-enospc-suite), `a191b2da`): `tests/m0-audit-budgets-enospc-4-3.test.ts` (6/6 Mehrprozess-Abnahmetests).
  5. `58e523df` — Interner Review-Hardening-Commit (`src/server/backups-v2.ts`).
  6. `4994c3b6`, `217467cd`, `cf2f6c06` — TDD-Fixes aller 6 Blocker aus externem Review 1 (`1`: `ENOSPC` in `forEachJsonlRecordInFileSync`, `2`: Commit-Marker `.restore-committed`, `3`: kurze `fs.writeSync`-Writes in TAR-Extraktion & JSONL-Streaming, `4`: kanonische `notes.extracted.json`-Rechnung im Dry-Run-Core-Cap, `5`: `settings.json`-Sanitizing im Replace vor Core-Cap, `6`: On-Disk-SQLite-Scratch-Index mit 4-MiB-Cache für 1,5M-Zeilen-Graph-JSONL-Merges).
  7. `adc356ac` — TDD-Fixes aller 4 Teil-Blocker aus gezieltem Nachreview 1 (`2b`: `removeCommittedRollbackDir` löscht `.restore-committed` erst nach allen Rollback-Inhalten; `4b`: `isNonSymlinkTargetEntry` für Dry-Run/Live-Parität bei Symlinks/Junctions an Anhangs-Untereinträgen; `5b`: `try/catch` strikt auf `JSON.parse`/reines In-Memory-Merge verengt, sodass `ENOSPC` aus atomaren Writes stets propagiert; `6b`: verlustfreie UTF-16LE-`BLOB`-Schlüssel im Graph-Scratch-Index für einsame Surrogate `\uD800` vs. `\uFFFD`).
  8. `e19783f7` — TDD-Fix für verbliebenen Teil-Blocker `4b` aus gezieltem Nachreview 2 (`cloneTreeLinkOrCopy`, `cloneTreeCopy`, `collectReadOnlyTreeKinds` lehnen Root-Symlinks/-Junctions via `fs.lstatSync` konsistent zu Dry-Run und Export ab).
- **Externe Review-Kette (GPT 6.2 Sol High, jeweils frische Read-only-Session):**
  - [Paket 5 (T12) External Review (GPT 6.2 Sol High) on 58e523df](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A611ee189-4cdb-48c3-8fff-610fd436ecb4%3Adelegate-task%3Apaket5-t12-external-review-gpt62sol) — **NO-GO** (6 reproduzierte Blocker).
  - [Paket 5 (T12) Targeted Re-Review 1 (GPT 6.2 Sol High) on cf2f6c06](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3Ab0db0325-ff2d-4064-9f06-19c936fac4c7%3Adelegate-task%3Apaket5-t12-targeted-rereview1-gpt62sol) — **NO-GO** (Blocker 1, 3 und Blocker-6-RSS/Order geschlossen; 4 schmale Teil-Blocker `2b`, `4b`, `5b`, `6b`).
  - [Paket 5 (T12) Targeted Re-Review 2 (GPT 6.2 Sol High) on adc356ac](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A9b307a3e-e753-404d-9b4a-ffee787e1f49%3Adelegate-task%3Apaket5-t12-targeted-rereview2-gpt62sol) — **NO-GO** (`2b`, `5b`, `6b` geschlossen; nur Root-Junction bei `4b` offen).
  - [Paket 5 (T12) Targeted Re-Review 3 (GPT 6.2 Sol High) on e19783f7](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3Ada814864-3d40-4ea5-9f88-0543d84ebc5e%3Adelegate-task%3Apaket5-t12-targeted-rereview3-gpt62sol) — **GO für Paket 5 (`T12`) auf exakt `e19783f709ebf9ce3b548e275e64a9dc518bb3d6`** (`4b` geschlossen; 2/2 Blocker-4b-Tests + 5/5 Audit-3.4-Tests + 2 zusätzliche Windows-Junction-Proben bestanden).
- **Vollständige Orchestrator-Verifikation auf exakt `e19783f7` (streng getrennt):**
  - Isolierte M0-Gesamtsuite (`26` `tests/m0-*.test.ts`-Dateien, `--test-concurrency=2`, `NODE_OPTIONS=--max-old-space-size=4096`): **268/268 Tests bestanden, 58 Suites, 0 Fehler, 0 Skips, Exit 0**.
  - Gemessene Abnahmewerte auf `e19783f7`:
    - Merge-Deckel >256 MiB (`150.33 + 150.33 MiB`): in Dry-Run und Live abgewiesen; akzeptierter Merge (`220.40 MiB`, 44 Chats) + Sicherheitsbackup (`220.40 MiB` <= 256 MiB) erfolgreich.
    - Großprofil nahe 2 GiB (`100.31 MiB` Core-DB + `72 × 25 MiB = 1800 MiB` Study Library ≈ `1900 MiB`, separate Kindprozesse mit externer Peak-RSS- & Disk-Messung):
      - Export: `peakRssMiB=286.4`, `peakDiskMiB=2003.7`, `finalDiskMiB=1903.4`
      - Replace: `peakRssMiB=267.9`, `peakDiskMiB=3908.1`, `finalDiskMiB=1906.4`
      - Merge: `peakRssMiB=247.5`, `peakDiskMiB=3704.5`, `finalDiskMiB=1902.3`
    - 245,4 MiB / 1.500.000-Zeilen-`coverage.jsonl`-Live-Merge: `maxRssMiB=299.8` (mit verlustfreien UTF-16LE-BLOB-Schlüsseln und exakter Einfügereihenfolge).
  - Streng danach getrennte statische Prüfungen: `npx tsc --noEmit` (Exit 0), `npx eslint` auf allen 6 Paket-5-TS-Dateien (Exit 0), `git diff --check main..HEAD` (Exit 0), `graphify update .` (Exit 0).
- **Dokumentations-Folgecommit:** Nach `e19783f7` wurden ausschließlich Dokumentationsdateien (`docs/v0.9.0/`) aktualisiert; `git diff e19783f7..HEAD -- src app electron tests` ist leer.
- **Stopp-Bedingung eingehalten:** Gemäß Nutzerauftrag bei externem Paket-GO gestoppt — **kein Merge nach `main`, kein `git push`, kein Start von `M0-07`, kein Worktree-Cleanup vor Nutzerfreigabe.** Vorbestehende fremde Änderungen (`AGENTS.md`, `.scratch/`, `docs/agents/`) blieben vollständig unberührt. `M0-07`/`M0-08` bleiben **UNVERIFIED**.

## Integration und Abschluss auf `main` (2026-12-06)

- **Nutzerfreigabe & Vorprüfungen:** Externes GO akzeptiert. Geprüft vor Integration:
  - `git merge-base --is-ancestor e19783f709ebf9ce3b548e275e64a9dc518bb3d6 5ffdfc3e` = Exit 0 (`e19783f7` ist direkter Vorfahr des Paket-HEADs `5ffdfc3e`).
  - `git diff --name-only e19783f7..5ffdfc3e` enthält ausschließlich 4 Dokumentationsdateien unter `docs/v0.9.0/` (`PAKET-5-CHECKPOINT.md`, `STATUS.md`, `m0-audit/REVIEWS.md`, `m0-audit/issues/T12-...md`); keine Code- oder Teständerung nach dem GO-Commit.
- **Fast-Forward-Integration:** `main` per `git merge --ff-only m0/paket-5-budgets-streaming-enospc` von `81300519974bec76f28cfe8bdf4471baa10e1eb8` auf `5ffdfc3e185d3292795f6cfa21db93f58a941049` integriert. Folgecommit auf `main` enthält ausschließlich Abschlussdokumentation.
- **Frische Abschlussprüfungen auf `main` @ `5ffdfc3e` (identische Testbedingungen, streng getrennt):**
  - Isolierte M0-Gesamtsuite (`26` `tests/m0-*.test.ts`-Dateien, `--test-concurrency=2`, `NODE_OPTIONS=--max-old-space-size=4096`): **268/268 Tests bestanden, 58 Suites, 0 Fehler, 0 Skips, Exit 0**.
    - Merge-Deckel: `150.33 + 150.33 MiB` in Dry-Run und Live abgelehnt; `220.40 MiB` akzeptiert inkl. `220.40 MiB`-Sicherheitsbackup (`<= 256 MiB`, 44 Chats).
    - Großprofil nahe 2 GiB (`100.31 MiB` Core-DB + `72 × 25 MiB` Library in separaten Prozessen):
      - Export: `peakRssMiB=283.3`, `peakDiskMiB=2003.7`, `finalDiskMiB=1903.4`
      - Replace: `peakRssMiB=274.3`, `peakDiskMiB=3908.1`, `finalDiskMiB=1906.4`
      - Merge: `peakRssMiB=254.4`, `peakDiskMiB=3704.5`, `finalDiskMiB=1902.3`
    - 245,4 MiB / 1.500.000-Zeilen-`coverage.jsonl`-Merge: `maxRssMiB=333.2`.
  - Getrennte statische Prüfungen: `npx tsc --noEmit` (Exit 0), `npx eslint` auf allen 6 Paket-5-TS-Dateien (Exit 0), `graphify update .` (Exit 0, keine Code-Topologieänderung).
- **Cleanup nachweislich integrierter Worktrees & Branches:**
  - Nach Clean- und `git cherry -v main`-Nachweis (`- 73d64eba`, `- a191b2da`, `m0/paket-5-budgets-streaming-enospc` Vorfahr von `main`) entfernt:
    - Worktree `C:/Users/User/.t3/worktrees/LearnHarness/t3-b54ccd54-52e03b973211cd24/repo` + Branch `t3/streaming-core-enospc-backup` (`73d64eba`)
    - Worktree `C:/Users/User/.t3/worktrees/LearnHarness/t3-46b59dc8-917c21241513cd63/repo` + Branch `t3/t12-multiprocess-enospc-acceptance-tests` (`a191b2da`)
    - Branch `m0/paket-5-budgets-streaming-enospc` (`5ffdfc3e`)
  - Unberührt erhalten: fremder Worktree `C:/Users/User/Desktop/LearnHarness/repo-beta-paket-1` (`fix/beta-v080-paket-1`), Branch `feat/exam-platform-m1-m5` sowie vorbestehende fremde Arbeitsbaum-Änderungen (`M AGENTS.md`, `?? .scratch/`, `?? docs/agents/`).
- **Abschlussstatus:** **Alle 16 Vor-M0-07-Audit-Befunde** (`3.1`–`3.13`, `4.2`–`4.4`) sind auf `main` abgeschlossen. Die allgemeine Legacy-V1-Merge-Transaktionalitätslücke bleibt separat offen (`STATUS.md` §2.4). `M0-07`/`M0-08` bleiben **UNVERIFIED**. Kein Push, kein Start von `M0-07`.
