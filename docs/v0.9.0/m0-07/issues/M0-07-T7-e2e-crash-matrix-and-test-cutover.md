# M0-07-T7 — Bestands-Test-Cutover, echte Crash-/Build-/Multi-Route-E2E-Abnahme & M0-07-Gate

- **Ticket-ID:** `M0-07-T7`
- **Status:** `ERLEDIGT auf main` (Fast-Forward `f5bce134` → `a42a52f2`, unpushed; Ticket-DeepSeek-Review `GO` @ `7b5ddfc9478deca3bf772ad57931ae8b0ffd55c3`; kumulatives externes GPT-6.2-Sol-High-M0-07-Release-Gate **`GO`** @ `c6a0bdba433b0bcfb242a182cdd65538506d17d2`, Code-Stand unverändert seit `f9edf06e604f4016e2900d58fbeb931fbba72101`; Vollverifikation auf `main`: `npm test` 6.184/6.193 Pass / 0 Fail / 9 Windows-POSIX-Skips, alle 33 `tests/m0-*.test.ts` 426/426 Pass / 0 Skips)
- **Integrationsbranch:** `m0/m0-07-live-cutover`
- **Audit- / Plan-Bezug:** Audit `4.1`, `5.1`–`5.4` (lokaler Prozess-/HTTP-Nachweis), Implementierungsplan Task 0.5 (Latenz- & Streaming-Budget), Review-Abschnitt „Mittlere Befunde und fehlende Abnahmekriterien“
- **Priorität:** `Kritisch` (Abschluss-Gate auf `m0/m0-07-live-cutover` vor externem M0-07-Gesamtreview)
- **Konfliktachse:** Abschluss-Integration (`tests/**` & Verifikation; seriell zuletzt)

## Ziel / Ergebnis
1. **Bestands-Test-Cutover (ohne Aussagekraft abzuschwächen):**
   - Alle bestehenden Tests unter `tests/` (ca. 15–30 Dateien, die nach dem Live-Cutover von `stores.ts` und `app/api/backups/**` direkt JSON-Dateien unter `chats/`, `learner/`, `goals/`, `exams-sim/`, `jobs/`, `activity-index.json` inspizierten, alte `backups.ts`-API erwarteten oder ohne expliziten `bootstrapProfileStorage(tempDir)` liefen) werden sauber auf Store-APIs, V2-Backup-Verträge und expliziten Temp-Profil-Bootstrap umgestellt.
   - Bestehende Unit-Tests, die explizit die isolierten Legacy-JSON-Adapter (`src/store/chats.ts` etc.) prüfen, bleiben unverändert intakt.
2. **Neue E2E-, Build-, Multi-Bundle- & echte Prozessabbruch-Suite (`tests/m0-07-e2e-build-and-crash-matrix.test.ts`):**
   - **`next build`-Reinheit + Multi-Bundle-Runtime:**
     - Führt einen echten `next build` (`NODE_OPTIONS="--max-old-space-size=4096"`) mit synthetischem `LH_DATA_DIR` aus und prüft per Vorher-/Nachher-Dateivergleich, dass während des Builds **0** `.profile.lock`- oder `learnharness.db`-Dateien angelegt werden.
     - Startet anschließend den produzierten Next-/Standalone-Server gegen ein separates synthetisches Temp-Profil (einmal frisch, einmal v0.8.2-Legacy) und testet echte HTTP-Requests über mehrere getrennt kompilierte Route-Bundles hinweg (`/api/health`, `/api/backups`, `/api/backups/[id]`, `/api/backups/[id]/restore`, `/api/backups/import`, `/api/chats`, `/api/learner/memory`) — beweist gemeinsame `globalThis`-Koordination im realen Server-Prozess!
   - **Echte OS-Prozessabbrüche (`SIGKILL` / harter Kill eines Child-Prozesses):**
     - Abbruch (a) vor erstem Rename, (b) zwischen DB- und Dateiswap (V1- und V2-Journal inkl. `pre_db_swap` mit WAL), (c) nach `.restore-committed`.
     - Beweist die echte zweistufige Recovery-Sequenz: erster Neustart blockiert deterministisch mit Stale-Lock (`ProfileLockError` / `/api/health` endgültiges `503` mit `retryable: false`); nach dokumentierter Offline-Freigabe (`docs/setup-and-operation.md` §6.4: nur `.profile.lock` entfernen) stellt der nächste Start den eindeutigen Zustand her und wechselt über temporäres Boot-`503` (`retryable: true`) auf `200 { ok: true }`.
   - **Zweiter OS-Prozess & echtes Windows-Handle auf Rollback-Ziel:**
     - Pausierter Swap im ersten Prozess + Start eines zweiten Server-Prozesses → zweiter Prozess scheitert mit `ProfileLockError` (`active`) / `503`, Journal unberührt.
     - Gehaltener File-Handle unter Windows blockiert Rollback → Journal bleibt liegen, Profil wechselt in `quarantined` → Folgezugriffe & `/api/health` liefern dauerhaft `503`.
   - **Performance- & Budget-Nachweis (M0-Gate):**
     - Reguläre SQLite-Writes (`chat`, `evidence`, `goal`, `exam-sim`): gemessene Latenz < 25 ms.
     - Streaming-Download- & Restore-Stichprobe: belegt konstanten/begrenzten RSS (keine Vollpufferung ganzer Archive in RAM).
3. **Vollständiges M0-07-Vor-Review-Gate auf `m0/m0-07-live-cutover`:**
   - Alle `tests/m0-*.test.ts` (0 Fehler, 0 Skips).
   - Vollständiges `npm test` (`NODE_OPTIONS="--max-old-space-size=4096"`, 0 Fehler).
   - `npx tsc --noEmit` (Exit 0) und `npm run lint` (Exit 0).
   - `& "$env:LOCALAPPDATA\Graphify\venv\Scripts\graphify.exe" update .` aus `repo/` (Exit 0).
   - Interner Zwei-Achsen-`/code-review` (Standards + Spec) des Orchestrators sowie unabhängiger DeepSeek-Read-only-Ticket-Review für `M0-07-T7` auf `m0/m0-07-live-cutover`.
   - Erstellung/Aktualisierung des M0-07-Checkpoints als Eingabe für den **umfassenden unabhängigen Abschlussreview (GPT 6.2 Sol High)** des vollständigen M0-07 (`main..m0/m0-07-live-cutover`).

## Betroffene Dateien
- `[MODIFY]` Betroffene Bestands-Tests unter `tests/` (gemäß Audit-Inspektion, keine Produktionscode-Funktionsänderungen außer ggf. kleinen Integrations-Fixes)
- `[NEW]` `tests/m0-07-e2e-build-and-crash-matrix.test.ts`
- `[NEW/MODIFY]` `docs/v0.9.0/M0-07-CHECKPOINT.md` (Checkpoint-Nachweis für externen Abschlussreview)

## Abhängigkeiten
- **Benötigt:** `M0-07-T4`, `M0-07-T5` und `M0-07-T6` alle auf `m0/m0-07-live-cutover` integriert.
- **Entsperrt:** Unabhängigen externen Abschlussreview (GPT 6.2 Sol High) auf dem finalen Commit von `m0/m0-07-live-cutover` → danach Nutzerfreigabe für Fast-Forward-Integration nach `main` → danach Start von `M0-08`.

## TDD-Abnahmekriterien
1. `tests/m0-07-e2e-build-and-crash-matrix.test.ts` beweist alle 4 Blöcke (`next build` + Multi-Bundle-Server, 3 `SIGKILL`-Crash-Punkte inkl. Stale-Lock → Offline-Freigabe → Recovery, zweiter OS-Prozess + Windows-Handle-Quarantäne, Latenz-/Streaming-Budget).
2. Gesamtes `npm test` (alle ~5.755+ Bestands-Tests + alle `m0-*`-Tests) ist zu 100 % grün (0 Fehler, 0 Skips).
3. `npx tsc --noEmit`, `npm run lint` und `graphify update .` liefern jeweils Exit 0.
4. Interner Orchestrator-`/code-review` und unabhängiger DeepSeek-Read-only-Ticket-Review auf `M0-07-T7` melden keine offenen Blocker (danach folgt der umfassende unabhängige Abschlussreview durch GPT 6.2 Sol High auf dem gesamten Diff `main..HEAD`).

## Grenzen
- **Kein** Merge nach `main` und **kein** `git push` vor bestandenem externen Abschlussreview (GPT 6.2 Sol High) und expliziter Nutzerfreigabe!
- **Keine** M0-08-Plattformpaketierung (NSIS-Installer, Linux/`systemd`, `update-server.sh`-Rollback-Vertrag) in dieses Ticket ziehen.
- Fremde Arbeitsbaum-Änderungen (`AGENTS.md`, `.scratch/`, `docs/agents/`) bleiben vollständig unberührt.
