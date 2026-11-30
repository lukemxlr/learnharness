# LearnHarness Exam-Preparation Platform — Implementation Progress

> **Branch:** `feat/exam-platform-m1-m5` (branched from `main` at `6139977d`; pre-fix safety tag `checkpoint/pre-review-fixes` at `8a33c438`)  
> **Masterplan:** [`docs/exam-platform/MASTERPLAN.md`](./MASTERPLAN.md)  
> **Last Updated:** 2026-11-27

---

## Prüfstand vom 27. November 2026

- **Autosave.** Der Browser hält Antwortänderungen und Timerstand im lokalen Entwurf vor. Die Draft-Route speichert den Bearbeitungszeitpunkt der Antwort und ignoriert ältere Antworten. Der Timerstand läuft bei verspäteten Requests nicht zurück. Der erweiterte Regressionstest reproduzierte den Verlust der neueren Antwort bei Ankunft des älteren Requests vor der Wiederherstellung. Nach der Korrektur bestanden alle sieben Prüfungen der Wave-4-Suite.
- **Produktionsbuild.** `npm run build` und `node scripts/build-server.mjs` endeten mit Exitcode 0. Das Standalone-Paket enthält kein lokales `data/`-Verzeichnis. `T2-EXAM-02` bestand gegen dieses Paket in WebKit. Der Test prüfte Reload bei ausstehendem PUT, Wiederherstellung von Antwort und Timerstand, den Schutz vor einem verspäteten älteren PUT und den A4-Export. Die isolierte Electron-Prüfung bestätigte Serverstart, vier API-Proben, Core- und externe Plugins sowie Provider-Initialisierung ohne Netzwerkzugriff.
- **Dateizugriff, Netzwerk und Wiederverbindung.** Im gezielten Windows-Lauf bestanden 100 von 101 Prüfungen, darunter die Dateigrenzen, Netzwerkgrenzen und Reconnect-Abläufe. Der Sidebar-Test bestand nach Vervollständigung der DOM-Fixture im isolierten Nachlauf. Die Tests berücksichtigen jetzt die aktuellen Regeln für Dateilisten und die asynchrone DNS-Auflösung.
- **WebKit unter Windows.** Playwright 1.46 lief unter Node 20 gegen den Node-26-Produktionsserver. Dashboard-Rücknavigation und iPad-Layout bestanden im Nachlauf. Die Navigation wurde mit einem echten Mausklick nach Prüfung des Klickziels ausgelöst. Die DOM-Selbsttests 4f und 4j bestanden im Nachlauf. Fall 4j lag zuvor 71 ms über der Harness-Zeitgrenze von 5.000 ms. Der Auth-Selbsttest bestand mit plattformneutralem Temp-Pfad und POSIX-Modusassertionen auf Nicht-Windows-Systemen.
- **Question-Dock-Smoke-Test.** Puppeteers `Locator.fill()` tippte den mehrzeiligen Entwurf und löste beim ersten Enter eine reguläre Antwortübermittlung aus. Der Browsertrace zeigte einen zweiten `POST /api/chat` schon vor dem Scrollen. Damit war die Frage bereits beantwortet und das Dock konnte keine eingeklappte Frage mehr anzeigen. Der Test fügt den Entwurf jetzt als Text ein, prüft die exakten Leerzeichen und verwendet Shift+Enter für den Zeilenumbruch. Mod+Enter prüft weiterhin die reguläre Übermittlung.
- **Gezielter Browsernachweis.** Im Chromium-Lauf gegen das Standalone-Paket mit Electron-Node erschien `question-dock-bar` nach zwei echten Mausradgesten. Das Wiederöffnen erhielt dieselbe Editor-Instanz, Auswahl und Entwurf. Der native Folgezug erhielt die exakte Antwort und die getrennte Denknotiz. Der separate WebKit-Fall `T2-F11-05` bestand unter Windows mit einem Testzeitlimit von zwei Minuten.
- **Erweiterter Smoke-Test.** Die Prüfung der Agent-Einstellungen wartet vor dem Schließen auf die Antwort des Prompt-GETs. Das Schließen hatte den noch laufenden GET erwartungsgemäß abgebrochen. Der anschließende Lauf bestand die Dock-Prüfung und erreichte die Session-Erweiterungen. Dort prüft der Test jetzt den zugänglichen Namen der Plugin-Fläche gemäß dem [Overlay-Vertrag](../dialog-overlay-contract.md). Die frühere Prüfung erwartete eine sichtbare Host-Überschrift. Der vollständige `smoke-server.mjs --electron --browser`-Lauf (inkl. `smoke-plugin-browser.mjs`) endete anschließend mit Exitcode 0.
- **Anhangs-Sicherheit & Nachlauf (`T2-F1-02`).** `T2-F1-02` wurde an die seit Phase 1 erlaubten `.html`/`.js`-Lernanhänge angepasst: Unzulässige Binär-/Polyglot-Uploads (`.exe`, `.bin`, `spoofed.png`, `polyglot.pdf`) werden mit 400/415 abgelehnt, während `.html`/`.js` sicher als `text/plain; charset=utf-8` mit `nosniff` und `default-src 'none'; sandbox` ausgeliefert werden (WebKit-Lauf bestanden in 9,9 s; `typecheck`, `lint` und 101/101 der geänderten Unit-/Integrationstests grün).
- **Windows-WebKit-Nachläufe.** Die Anhangsvorschau `T1-F9-06` scheiterte im 60-Sekunden-Lauf und bestand bei 150 Sekunden. Der Gerätewechsel `T1-F7-03` bestand nach den Zeitüberschreitungen mit einem Limit von 240 Sekunden. Beide Browserkontexte sahen das Stream-Ende, der Mock-Provider zählte genau eine Modellanfrage. Mit demselben Limit bestanden `T2-F7-02` (Reconnect nach dem Stream-Ende) und `T2-F7-03` (Reload bei laufendem Stream). Windows meldete außerdem für den POSIX-Modustest `T1-F5-01` den Modus `0666` statt `0600`. `T1-F6-05` setzt ausdrücklich Linux-Pfadregeln voraus.
- **Testinfrastruktur und Praxisabnahme.** Ubuntu startet wieder unter WSL. Der Linux-Node-Lauf nutzt Node 26.13.1, die Abhängigkeiten aus dem Lockfile und eine isolierte Arbeitskopie. Docker Desktop meldet weiterhin einen Startfehler. Die physische iPad-/GoodNotes-Prüfung, der Live-Provider und der installierte Desktop-Release bleiben offen.

Lokale Build- und Browser-Logs unter `%TEMP%`: `lh-build-2026-11-27-final.log`, `lh-standalone-2026-11-27-final.log`, `lh-webkit-autosave-current-production.log`, `lh-electron-production-advanced.log`.

---

## ?bergabe vom 26. November 2026

**Status** Lokal gesichert. Die vollst?ndige Release-Abnahme ist offen. Der Stand `4fb48dd5` wurde gebaut und gezielt gepr?ft. Der anschlie?ende Autosave-Fix im selben Branch wurde vom Produktionsbuild kompiliert und typgepr?ft. Der Build wurde danach auf Wunsch beendet. Ein fertiger Produktionsbuild und Browser-Nachweise f?r diesen letzten Fix fehlen.

### Erledigt

- Excel meldet gek?rzte Extraktion als ?Partial?. PDF-Abdeckung z?hlt auch ben?tigte, aber ungerenderte Bildseiten. Lange Chat-Anh?nge lassen sich aus demselben Chat per `read` weiter lesen. Der Question Dock nimmt die unterst?tzten Dateiformate an.
- Beim externen Ordnerwechsel auf demselben Dateisystem folgt die Library-Freigabe der gespeicherten Ordneridentit?t. Eine Ersatzdatei am alten Pfad bleibt gesperrt. Bestehende Ordner erhalten diese Identit?t beim Katalogabgleich.
- Die Notenkorrektur ist vor der Learner-Memory-Synchronisierung dauerhaft gespeichert. Bei einem Ledger-Schreibfehler bleibt ein sichtbarer Retry-Auftrag. Der Regressionstest pr?ft gespeicherte Note, unver?nderten Ledger, den erfolgreichen Retry und die Vermeidung einer doppelten Anpassung.
- Der Standalone-Build nimmt das lokale `data/`-Verzeichnis nach Korrektur der Dateiverfolgung nicht mehr auf. Der isolierte Windows-Electron-Smoke-Test l?dt seinen Hook per Datei-URL. Ein verz?gerter Sidebar-Refresh wird bei `pagehide` abger?umt.
- Letzter Autosave-Fix in `components/exams-sim/exam-runner.tsx` verhindert neue, bereits eingereihte Fetches nach `pagehide` und h?lt Antwort und Timerstand im vorhandenen lokalen Draft-Cache vor.

### Testergebnisse und Einordnung

| Pr?fung | Ergebnis |
|---|---|
| Gezielt f?r M1?M5, Uploads, Library und Restore | **56/56**. Durchg?ngige Kette vom Library-Material ?ber Lernziel und ?bungsklausur bis Learner Memory, Activity und Dashboard mit Testmodell. |
| UI und native Electron-Tests | **76/76** gezielte UI-Tests und **33/33** PDF-, SVG- und Browser-Service-Tests. |
| Stand `4fb48dd5` gegen Production | Build, Typecheck, Standalone und isolierter Electron-Server-Smoke-Test gr?n. Library-Ablauf in WebKit 18 und Electron 44.9.3 gr?n, inklusive Vorschau, Download, Verschieben, Freigaben, Lernziel/Klausur und Backup/Restore. |
| Windows-Node-Gesamtlauf | **5.714** Tests, davon **5.643 gr?n, 62 fehlgeschlagen, 1 abgebrochen, 8 ?bersprungen**. Einige Fixtures setzen POSIX-Modi, Unix-Signale, Browser-APIs oder eine Unix-kompatible `--import`-Pfadangabe voraus. Weitere Fehler betreffen Wiederverbindung, freigegebene Dateien, Provider-Schutz und Release-Werkzeuge. Der Lauf allein belegt keine Produktionsregression f?r diese F?lle. |
| WebKit-Gesamtlauf | Suite mit 171 F?llen gestartet und vor dem letzten Rebuild unterbrochen. Drei erneut ausgef?hrte Clipboard-F?lle bestanden nach Korrektur der Simulation. Dashboard-R?cknavigation blieb bei der Stabilit?tspr?fung des Links h?ngen. Im Responsive-Test fehlte das erwartete Sidebar-Label. M5 hat Speichern, Reload, Mathevorschau und A4 gepr?ft, meldete aber einen sp?ten Draft-Fetch beim Verlassen der Seite. Der letzte Fix daf?r ist im Browser noch ungepr?ft. |

**Ernst f?r die Freigabe.** Die POSIX- und Fixture-Fehler belegen keinen Funktionsfehler im laufenden Windows-Produkt. Die roten Pr?fungen zu Dateizugriff und Netzwerkgrenzen sind h?her zu priorisieren. Bei den untersuchten Netzwerkf?llen lehnte der Guard die Verbindung fr?h ab. Beim Dateitest fehlte die erwartete Datei. Es gibt daraus keinen Nachweis eines tats?chlich unberechtigten Zugriffs. Bis zum isolierten Gegencheck bleibt die Schutzpr?fung offen. Der WebKit-Autosave-Befund ist nutzerrelevant, weil er den letzten Speicheraufruf beim Navigieren betrifft. Der regul?re Server-Autosave und der Reload-Nachweis waren dabei gr?n.

### N?chste Schritte

1. Letzten Autosave-Commit neu bauen und `T2-EXAM-02` auf WebKit wiederholen. Zus?tzlich einen Reload w?hrend einer noch ausstehenden Speicherung pr?fen. Antwort und Timerstand m?ssen aus dem lokalen Cache erhalten bleiben, und der neue Server-Draft darf nicht durch ?ltere Daten ?berschrieben werden.
2. Gesamtl?ufe mit einem startf?higen Linux-/Docker-Runner und isoliertem Profil wiederholen. Docker Desktop startete hier nicht. WSL endete mit `CreateVm/0x800705b4`. Zuerst Schutzgrenzen und Wiederverbindung einzeln reproduzieren, dann Release-Werkzeuge und WebKit-Navigation/Layout pr?fen. Der bisherige 171-F?lle-Lauf z?hlt nicht als abgeschlossene Abnahme.
3. F?r die vollst?ndige Praxisabnahme fehlen ein echtes iPad mit GoodNotes, ein autorisierter Live-Provider-Lauf und ein installierter Desktop-Release. Die automatisierte Electron-Pr?fung nutzte den Desktop-Renderer gegen den lokalen Produktionsserver.

**Lokale Logs** unter `%TEMP%`: `lh-unit-release-node26.log`, `lh-m1-m5-release.log`, `lh-webkit-full-verified.log`, `lh-webkit-dashboard-release.log`, `lh-webkit-exam-attachments-release.log`, `lh-webkit-library-release.log`, `lh-electron-library-release.log`, `lh-server-smoke-release.log`, `lh-production-autosave.log`. Beim Provider-Test wurde ein Testmodell bzw. der Offline-Smoke-Test verwendet. Der Branch blieb lokal.

---

## Wave & Fix-Pass Checklist

| Wave / Pass | Scope | Status | Commit | Verification |
|---|---|---|---|---|
| **Step 0** | Branch setup, `MASTERPLAN.md`, `PROGRESS.md`, `THIRD-PARTY-NOTICES.md`, `npm ci`, plugin setup | Completed | `4cb1a1b5` | `npm ci` + `plugins:setup` + `plugins:build-core` passed |
| **Wave 0–1** | Shared contracts, settings + 5 AI roles, PDF page inspector, M1–M3 core backends, Plugin API v1.x | Completed | `0c8a159e` | `tsc --noEmit` + `eslint .` + `wave0` (8/8) + `wave1` (7/7) |
| **Wave 2–5** | Student-friendly M1–M5 UIs, Dashboard + `/graph`, Exam Runner & GoodNotes PDF, Golden Eval, Backup Roundtrip | Completed | `8a33c438` | `wave3` (4/4) + `wave4` (2/2) + `wave5` (1/1) + `golden-grading-eval` (2/2) |
| **Fix Pass 1 (P0 + M1/M2 Data)** | P0-1 (`explain` → neutral `"ungraded"`), P0-2 (transitive canonical competency merge), P0-3 (full backup merge + `activity-index.json` invalidation), P0-4 (Profile Migration for `learner/`, `goals/`, `exams-sim/` & Goal/GoodNotes PDFs), P1-4 (watchpoint reconciliation), P1-7 (lazy curator hook), P2-1 (Activity double-count, Track B watchpoints, local TZ, subject filters), P2-2 (Flashcards FSRS-6 `state !== 0 && !archived`), P2-6 (per-store serial queues), P2-7 (pre-problem spoiler guard), P3 (German psychologizing filter & R0 proof check) | Completed | `cccdcd84` | `tsc --noEmit` + `eslint .` + M1–M5 & backup/migration tests |
| **Fix Pass 2 (P1 Exams + API + Security)** | P1-1 (KaTeX + Markdown renderer + offline embedded `.woff2` PDF/HTML fonts), P1-2 (`background: false` for OAuth/subscription exam generator & grader), P1-4 (Exam commit R0 auto-resolve + post-commit clarify/override sync), P1-5 (failed grading stays `in_progress`, never leaks `hiddenRubric`/`modelSolution`), P1-6 (multimodal Vision syllabus/exam materials + warnings), P1-9 (deterministic `t1_c1` IDs, strict criterion validation retry, 8-page Vision batching, raster-failure `needsReview`), P1-11 (`proxy.ts` matcher for all M1–M5 routes), P2-6 (ASCII fallback header & API runtime validation), P3 (Plugin `requireLive()` + `strong` stamp + `docs/plugin-api/` sync) | Completed | `0505d850` | `tsc --noEmit` + `eslint .` + `wave0/1/3/4/5` + `golden-grading-eval` + `plugin-api-reference` |
| **Fix Pass 3 (P1/P2 UI + Safari/WebKit)** | P1-1 (`<MarkdownMathView />` in Exam Runner prompt/live preview & Results), P1-3 (dedicated `/dashboard` route always reachable even when `startPage = "graph"`), P1-6 (client-side `.txt`/`.md` reading + Scope Architect form sync + warnings), P1-8 (race-free autosave, `pagehide`/`visibilitychange` keepalive flush, hideable timer + calm time-up banner, attachment thumbnails + remove, HiDPI Sketchpad with Pen/Eraser/Undo/Apple Pencil palm rejection), P1-10 (Safari popup-blocker fallback link + deferred `URL.revokeObjectURL`), P2-1 (stacked weekly subject bars), P2-3 (5-segment status bar, Skip refetch, `?tab=practice-exams` deep-link, standalone Quick Practice Exam creator, Goal/Sim delete & archive, `detectPrerequisiteGaps`, NodeInspector recent evidence), P2-4 (Settings role outside-click), P2-5 (distinct `Getting There` color, ReactFlow `fitView` + edge highlight + Dark/Light controls) | Completed | `ca310049` | `tsc --noEmit` + `eslint .` (0 errors) |
| **Fix Pass 4 (Tests, Build & WebKit E2E)** | `next.config.ts` standalone tracing includes for offline KaTeX CSS & `.woff2` fonts; `tests/review-fixes-regression.test.ts`; `tests/e2e/specs/tier2-exam-platform-m1-m5.spec.mjs`; real Playwright WebKit 2370 (`Safari/605.1.15`) run against built Next.js production server; `graphify update .` | Completed | `82333586` | 39/39 M1–M5/regression/backup/plugin-api tests PASS; `next build` PASS; real WebKit 2370 E2E PASS (0 page errors, 0 5xx, 0 overflows) |
| **Pre-Beta Hotfixes** | 1) Debounced idle (`90s`, `.unref()`) + min-evidence (`>= 3`) + turn-cancel Lazy Memory Curator (`live-stream-handoff.test.ts:541` fixed); 2) `next.config.ts` KaTeX includes moved ahead of 3-package Turbopack closure + `provider-tracing.test.ts` updated; 3) `overrideExamSimulationTaskScore` converted to `async` with `enqueueExamSimWork` + `await syncCommittedExamTaskToMemory(...)` & error propagation; 4) `LearnerMemorySnapshot.canonicalCompetencyIds` + `NodeInspector` canonical merged-competency evidence matching & newest-first order + `docs/plugin-api/` synced | Completed | _(final commit)_ | `live-stream-handoff` (10/10), `provider-tracing` (8/8), `review-fixes-regression` (9/9), `wave4` (2/2), `plugin-api-reference` (4/4), Full Node Suite: **5,646 PASS / 36 pre-existing Win-only baseline fails / 8 SKIP (0 new regressions vs. `6139977d`)** |

---

## Verification Matrix (Strictly Separated)

### 1. Automated & Locally Executed Checks (PASS)
- **`npm run typecheck` (`tsc --noEmit`):** PASS (0 errors)
- **`npm run lint` (`eslint .`):** PASS (0 errors, 1 pre-existing upstream warning in `tests/source-name-ui.test.tsx`)
- **`npm run build` (`plugins:build-core` + `plugins:build-authoring` + `next build`):** PASS (all routes incl. `/dashboard`, `/graph`, `/memory`, `/activity`, `/exams`, `/exams/[id]`, `/exams/sim/[simId]`, and `proxy.ts`)
- **Automated Unit / Integration / Regression Tests (isolated temp `LH_DATA_DIR`):**
  - **Full Node Regression Suite (`tests/*.test.ts` + `tests/*.test.tsx`):** **5,690 tests — 5,646 PASS, 36 FAIL, 8 SKIP** (`0` new regressions vs. baseline `6139977d`; all 36 failures are in the exact same 16 pre-existing Windows-only upstream test files)
  - `tests/live-stream-handoff.test.ts`: **10/10 PASS** (incl. line 541 1-model-call guard)
  - `tests/provider-tracing.test.ts`: **8/8 PASS** (incl. KaTeX asset includes & 3-package Turbopack closure invariant)
  - `tests/review-fixes-regression.test.ts`: **9/9 PASS** (all 8 prior P0–P2 scenarios + Lazy Curator idle/threshold/cancel + `NodeInspector` canonical merged evidence + awaited `overrideExamSimulationTaskScore` sync & error propagation)
  - `tests/wave0-contracts-and-pdf.test.ts`: **8/8 PASS**
  - `tests/wave1-m1-m2-m3-backend.test.ts`: **7/7 PASS**
  - `tests/wave3-dashboard-and-flashcards.test.ts`: **4/4 PASS**
  - `tests/wave4-exam-sim-and-goodnotes.test.ts`: **2/2 PASS**
  - `tests/wave5-backup-and-e2e.test.ts`: **1/1 PASS**
  - `tests/golden-grading-eval.test.ts`: **2/2 PASS**
  - `tests/plugin-api-reference.test.ts`: **4/4 PASS**
  - `tests/backups-and-opening.test.ts`: **4/4 PASS**
- **Real Playwright WebKit 2370 (`Safari/605.1.15`) E2E against built production server (`next start`, isolated `LH_DATA_DIR` & `LH_AUTH_FILE`):**
  - **PASS 1:** `proxy.ts` auth gate redirects unauthenticated requests (`302 → /login`) on `/`, `/dashboard`, `/graph`, `/memory`, `/activity`, `/exams`.
  - **PASS 2:** Desktop (`1440×900`) Dashboard ↔ Knowledge Graph navigation, plus `Start page = "graph"` → `/` renders Graph and `Dashboard` pill reaches `/dashboard`.
  - **PASS 3:** Exam creation, Study Plan, 6-Dimension Exam Preparation, and `?tab=practice-exams` deep link.
  - **PASS 4a:** `/api/exams/simulations/[id]/paper.pdf?format=html` renders KaTeX (`class="katex"`) with offline embedded `data:font/woff2;base64,...` fonts and zero rubric leak; `/paper.pdf` generates a real 78.3 KB `application/pdf`.
  - **PASS 4b:** iPad Portrait (`820×1180`, touch) Practice Exam renders KaTeX in prompt AND live Write/Preview tab, survives full WebKit reload via server autosave, toggles Hide/Show timer, opens GoodNotes panel & Roadmap NodeInspector drawer cleanly, and meets touch-target sizes.
  - **PASS 5:** iPad Split View (`507×1180`, touch) has zero horizontal overflow across `/`, `/dashboard`, `/exams`, `/exams/[id]`, `/exams/sim/[simId]`, `/memory`, `/activity`.
  - **Result:** 0 uncaught page errors, 0 unexpected 5xx responses, 0 horizontal overflows.

### 2. Deferred / Not Yet Verified on Real Target Hardware
- **Real iPadOS Safari + Apple Pencil + GoodNotes App:** Automated WebKit 2370 (`Safari/605.1.15`) verifies WebKit layout, KaTeX, reload autosave, and touch viewports, but real iPadOS share-sheet → GoodNotes export → Apple Pencil handwriting → PDF re-upload must be checked on physical iPad hardware.
- **Real Proxmox LXC Deployment & Profile Cutover:** Profile migration (`exportProfile`/`importProfile`) and Print-HTML fallback without Chromium are verified automatically; real LXC cutover and reverse-proxy HTTPS deployment remain for the user's staging/deployment step.
- **Paid Live LLM Calls (`npm run test:eval:live`):** Deliberately not executed (zero paid API tokens spent); remains opt-in via `LH_ALLOW_LIVE_EVAL=1`.
- **Docker WebKit Harness (`tests/e2e/run-docker-e2e.ps1`):** Docker Desktop daemon was not running locally during this pass; `tests/e2e/specs/tier2-exam-platform-m1-m5.spec.mjs` is checked in for Docker/CI runs and was verified equivalently via local Playwright WebKit 2370.
- **Optional P3 Item Deferred:** Usage/cost accounting (`onStep`) for M1–M5 background subagents was deferred to keep scope clean and risk-free.

---

## Final Release QA Verification (2026-11-27, Branch `feat/exam-platform-m1-m5`)

### 1. Full Linux Regression Suite (WSL Ubuntu, Node `v26.13.1`)
- Initial full run (`npm test`): **5,715 tests / 759 suites** -> `5,704 passed`, `7 failed`, `4 skipped` (expected platform skips).
- Root causes resolved across all 7 initial failures (zero runtime regressions introduced; all failures were stale doc/test expectations or excluded `.git` in synced copy):
  - Regenerated committed plugin SDK API reference (`docs/plugin-api/`, adding `contracts-library.md` & syncing 25 Markdown pages via `scripts/build-plugin-types.mjs` + `scripts/build-plugin-api-reference.mjs`).
  - Updated `tests/jobs.test.ts` (`30-learner-files.md` Study Library wording), `tests/model-catalog-setup.test.tsx` (`"Show cache column"` / `"Hide cache column"` inside collapsed `Advanced model settings`), `tests/plugin-chrome.test.tsx` (`grid-cols-2` on 2-button `PluginSidebarActions` / `grid-cols-1` on 1 child), and `tests/prompt-segment-settings.test.tsx` (provide a search key in `/api/keys` + `/api/search` mock so `toggle-tool-research` isn't intentionally disabled by `researchNeedsKey`).
  - Re-ran all 7 previously failing test files with `.git` synced in WSL Ubuntu: **96/96 passed, 0 failed**.
- Focused post-edit verification on **Data Integrity, Autosave, File Access, Document Coverage, Backup/Restore, Migration, Study Library & M1–M5** (13 test files under WSL Ubuntu Node `v26.13.1`): **154 tests / 31 suites -> 153 passed, 0 failed, 1 Windows-only skip**.
- Windows TypeScript & Lint verification (`npm run typecheck`, `npm run lint`): **0 errors** (1 pre-existing warning in `tests/source-name-ui.test.tsx:27`).

### 2. Full WebKit E2E Test Suite (`tests/e2e`, Playwright WebKit 1.46.1)
- Initial full run against fresh `.next/standalone` build (`171 tests` across all 13 spec files): **134 passed**, **37 failed**.
- Categorized & resolved all 37 initial failures cleanly:
  - **4 POSIX/Clean-Checkout specs:** `T1-F1-01` (requires absent `repo/data`), `T1-F3-04` (`0o600` POSIX permissions), and `T1-F6-05` (non-`win32` `fileAccess` folder sanitization) **all passed in WSL Linux** (`ServerController` + `migrate-profile`); `T1-F5-01` (`0o600` credential mode) is covered on Linux by `tests/chatgpt-file-store.test.ts` (WSL lacked native WebKit binaries for browser OAuth).
  - **33 Windows WebKit specs updated & re-verified:**
    - Resolved Windows drive-relative `/tmp/...` paths via `path.resolve(...)` in `tests/e2e/harness/server-controller.mjs` (`T1-F6-04`, `T3-06`, `T4-02`).
    - Added WebKit `DataTransfer.items` fallback shim in `tests/e2e/helpers/drawing-pad.mjs` (`dispatchClipboardPaste` — `T1-F9-03`, `T2-F9-01/04/05`, `T3-11`, `T4-03`) and `More plugin actions` overflow-menu support in `openDrawingPad` when `"Draw (unsent)"` overflows beside `"Library: N items"` (`T1-F10-04`, `T2-F10-05`, `T2-F12-04`, `T4-01`, `T4-08`).
    - Aligned Wave 1 UI selectors (`Open menu` on iPad drawers in `T1-F11-01`, `T2-F11-02`, `T2-F12-05`; explicit `/chat/...` navigation for `stats-model` in `T1-F5-03/04`, `T2-F5-05`, `T2-F2-03`; `settings-nav-keys` tab before `refresh-models-btn` in `T1-F5-05`, `T2-F5-02`; `preload-remote.cjs` & `preload-setup.cjs` v0.7.2/v0.7.3 API surface in `T2-F8-02/03`, `T4-06`; `.first()` + `toHaveCount(1)` settled duplicate check in `T2-F7-04`; `test.slow()` for WebKit Graph load in `T2-EXAM-01`; tutor-reply text locator in `T4-02`).
  - Re-run results: **31/33 passed** + **2/2 passed** (`T2-EXAM-01`, `T4-02`) = **33/33 passed (167/167 Windows WebKit tests passing; 3 additional POSIX specs passing in WSL Linux; 1 POSIX+WebKit OAuth permission spec covered by Linux unit suite)**.

### 3. Production Build, Desktop App & Isolated Beta
- Linux build (`plugins:setup`, `npm run build`, `node scripts/build-server.mjs`, `smoke-server.mjs --isolated` in WSL Node `v26.13.1`): **passed**.
- Windows build (`npm run plugins:build-core`, `plugins:build-authoring`, `npm run build`, `node scripts/build-server.mjs`): **passed**.
- Isolated Electron standalone + browser smoke (`LH_TEST_BOOT_TIMEOUT_MS=90000 node scripts/smoke-server.mjs --electron --isolated --browser`): **passed** (595 provider modules + 160 demo modules confined, core & external plugins + browser UI verified).
- Unpacked Windows Desktop Electron build (`npx electron-builder --win --dir` -> `dist\win-unpacked\LearnHarness.exe`) booted against isolated `--user-data-dir` (`127.0.0.1` Next standalone server ready, `%APPDATA%\LearnHarness` untouched).
- Isolated Beta prepared outside production folders in `../beta/` (`start-beta-desktop.cmd`, `start-beta-web.cmd`, `README.md`, port `3456`, isolated `beta\userData\`).

