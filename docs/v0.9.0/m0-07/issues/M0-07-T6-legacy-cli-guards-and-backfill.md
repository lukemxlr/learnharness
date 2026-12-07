# M0-07-T6 — Legacy-CLI-Fail-Closed-Guards (`migration.ts`) & `backfill-graph.ts`

- **Ticket-ID:** `M0-07-T6`
- **Status:** `ERLEDIGT auf m0/m0-07-live-cutover` (`48382315070a3c4c8c2b8f04515944bafa76d25e`, DeepSeek-Read-only-Review `GO`)
- **Integrationsbranch:** `m0/m0-07-live-cutover`
- **Audit- / Plan-Bezug:** `STATUS.md` §2.4 (offene Legacy-V1-Merge-Transaktionalitätslücke), Review-Abschnitt `§2.4`
- **Priorität:** `Hoch`
- **Konfliktachse:** Legacy-CLI-Achse (`src/server/migration.ts`, `scripts/migrate-profile.mjs`, `scripts/backfill-graph.ts`) — **0 Datei-Überlappung** zu `M0-07-T3`, `M0-07-T4` und `M0-07-T5` (**parallel ausführbar** nach `M0-07-T2`!)

## Ziel / Ergebnis
1. **TOCTOU-freie Absicherung von `src/server/migration.ts::importProfile()`:**
   - Erwirbt bei `!dryRun` **vor** Planung, Validierung und erstem Dateizugriff den gemeinsamen OS-Owner-Lease (`acquireProfileOwnerLock(targetDir)`) und hält ihn im `finally` bis nach dem letzten Write — verhindert jedes Zeitfenster gegen einen parallel startenden/laufenden v0.9-Server!
   - Prüft unter diesem Lease (und bei `dryRun` über `assertProfileAccessAllowedReadOnly(targetDir)`) atomar, ob im `targetDir` bereits `learnharness.db` oder ein unaufgelöstes `.restore-rollback-*`-Verzeichnis existiert → bricht fail-closed mit klarer Fehlermeldung ab und verweist auf den transaktionalen V2-Backup-Import (`POST /api/backups/import` bzw. In-App-Restore).
   - *(Bewusste Entscheidung: Keine nachträgliche Gesamttransaktion in der reinen v0.8-JSON-Pipeline; das Offline-CLI bleibt ausschließlich für reine v0.8-JSON-Verzeichnisse und ist gegen v0.9-SQLite-Profile sowie laufende Server hart abgesichert.)*
2. **TOCTOU-sichere Fail-Closed-Absicherung von `src/server/migration.ts::exportProfile()` (strikt read-only auf `--source`):**
   - Wahrung von `docs/setup-and-operation.md` §5.2 (*„Strictly read-only on `--source`“*, kompatibel zu `:ro`-Mounts — erstellt **0** Dateien/Locks in `sourceDir`!):
   - **Pre-Export-Prüfung (vor erstem Lesen):** `assertProfileAccessAllowedReadOnly(sourceDir)` + explizite Ablehnung bei bestehender `learnharness.db` (oder `-wal`/`-shm`/`-journal`), `.restore-rollback-*` oder `.migrating-*` — verhindert, dass nach einer SQLite-Migration versehentlich ein veraltetes v0.8-Bundle aus den aus Sicherheitsgründen belassenen Alt-JSON-Ordnern erzeugt wird.
   - **Post-Export-TOCTOU-Verifikation (nach dem Kopieren aller Dateien, unmittelbar vor dem Schreiben von `manifest.json`):**
     1. Erneute Prüfung `assertProfileAccessAllowedReadOnly(sourceDir)` sowie erneute Prüfung auf Abwesenheit von `.profile.lock`, `learnharness.db*`, `.restore-rollback-*` und `.migrating-*`.
     2. Erneutes Erfassen der exportierten Quell-Dateiliste und Re-Verifikation von Dateigröße + SHA-256 jeder kopierten Quelldatei gegen die gerade ins Bundle geschriebenen Checksums (plus Prüfung, dass keine neue relevante Datei hinzugekommen oder verschwunden ist).
     3. Bei jeder Abweichung (z. B. parallel gestarteter Server, laufende Migration, konkurrierender Dateischreibvorgang während des Exports): **kein** `manifest.json` veröffentlichen, halbfertiges Bundle sauber entfernen bzw. ungültig markieren und mit klarem Concurrency-/TOCTOU-Fehler abbrechen!
3. **`scripts/migrate-profile.mjs`:**
   - Gibt die klaren Ablehnungsmeldungen (inkl. Exit-Code `1` und `--json`-Ausgabe) konsistent weiter.
4. **`scripts/backfill-graph.ts`:**
   - Ersetzt den direkten Import von `../src/store/chats.ts` (Z. 8) durch `stores.chatStore` nach explizitem `bootstrapProfileStorage(PATHS.data)` (3 Zeilen, inkl. sauberem `closeAllAppDbs()` + `releaseAllProfileLocks()` im `finally`), sodass das Backfill-Skript auf v0.9-SQLite-Profilen korrekt arbeitet und keinen stale Lock hinterlässt.

## Betroffene Dateien
- `[MODIFY]` `src/server/migration.ts`
- `[MODIFY]` `src/server/library.ts` *(rein additiver optionaler `onCatalogRawRead`-Callback für exakt konsistentes `library/catalog.json`-ABA-Snapshotting ohne Heuristiken)*
- `[MODIFY]` `scripts/migrate-profile.mjs`
- `[MODIFY]` `scripts/backfill-graph.ts`
- `[NEW]` `tests/m0-07-legacy-cli-guards.test.ts`

## Abhängigkeiten
- **Benötigt:** `M0-07-T2` (für `stores.ts` in `backfill-graph.ts` sowie `profile-lock.ts` / `profile-bootstrap.ts` aus `M0-07-T1`).
- **Entsperrt:** `M0-07-T7`.

## TDD-Abnahmekriterien
1. **`importProfile` gegen SQLite-/gelocktes Ziel:**
   - Ziel mit bestehender `learnharness.db` → sowohl `--dry-run` als auch `--apply` brechen fail-closed ab; 0 Bytes in `targetDir` verändert.
   - Ziel mit aktivem `.profile.lock` oder `.restore-rollback-*` → bricht fail-closed ab (`ProfileLockError` / Recovery-Ablehnung).
   - Während eines laufenden `importProfile({ dryRun: false })` auf einem reinen v0.8-Zielverzeichnis ist `.profile.lock` aktiv gehalten (ein paralleler `acquireProfileOwnerLock(targetDir)` schlägt fehl) und wird nach Abschluss sauber wieder entfernt.
2. **`exportProfile` gegen SQLite-/gelockte Quelle & TOCTOU-Races:**
   - Quelle mit `learnharness.db` (auch wenn Alt-JSON-Ordner noch daneben liegen!) oder `.profile.lock` / `.restore-rollback-*` / `.migrating-*` → bricht fail-closed ab und erzeugt kein veraltetes v0.8-Bundle.
   - **TOCTOU-Race-Test (kontrollierter Haltepunkt mitten im Export):** Während `exportProfile` kopiert, (a) taucht `.profile.lock` + `learnharness.db` in `sourceDir` auf, (b) wird eine Quelldatei mutiert, (c) wird eine neue Chat-JSON-Datei angelegt → in allen 3 Fällen bricht `exportProfile` vor `manifest.json`-Veröffentlichung ab (0 Dateien in `sourceDir` angelegt, kein gültiges Bundle veröffentlicht!).
   - Reine v0.8-Quelle ohne `learnharness.db` und ohne konkurrierende Änderungen (auch auf read-only-Quelle) → bestehender Export/Import bleibt unverändert funktionsfähig (`tests/migration.test.ts` grün).
3. **`scripts/backfill-graph.ts`:** Statische + funktionale Prüfung gegen SQLite-Profil (liest über `stores.chatStore`, gibt Lock nach Ende frei).
4. **Verifikation:** `tests/m0-07-legacy-cli-guards.test.ts` + `tests/migration.test.ts` + `tests/m0-*.test.ts` grün, `npx tsc --noEmit` Exit 0, ESLint Exit 0.

## Grenzen
- Keine Nachrüstung einer Gesamttransaktion in `src/server/backups.ts` oder `src/server/migration.ts`.
- Keine Änderungen an Backup-API-Routen (`M0-07-T4`) oder Electron (`M0-07-T5`).
- Keine echten Nutzerprofile, kein Push, kein Merge nach `main`.
