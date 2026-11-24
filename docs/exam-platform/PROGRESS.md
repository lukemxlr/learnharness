# LearnHarness Exam-Preparation Platform — Implementation Progress

> **Branch:** `feat/exam-platform-m1-m5` (branched from `main` at `6139977d`)  
> **Masterplan:** [`docs/exam-platform/MASTERPLAN.md`](./MASTERPLAN.md)  
> **Last Updated:** 2026-11-24

---

## Current Status Snapshot

- **Active Phase:** **Beta Ready — All Waves (Wave 0–5 / M1–M5) Implemented & Locally Verified**
- **Completed Waves:** Step 0, Wave 0, Wave 1, Wave 2, Wave 3, Wave 4, Wave 5
- **Safety Boundaries Respected:** Local branch only (zero remote pushes), zero LXC deployment, zero modification of productive Windows user data (`%APPDATA%\LearnHarness` untouched), all tests isolated in temporary `LH_DATA_DIR`.

---

## Wave Checklist

| Wave | Scope | Status | Commit | Verification |
|---|---|---|---|---|
| **Step 0** | Branch setup, `MASTERPLAN.md`, `PROGRESS.md`, `THIRD-PARTY-NOTICES.md`, `npm ci`, plugin setup | Completed | `4cb1a1b5` | `npm ci` + `plugins:setup` + `plugins:build-core` passed |
| **Wave 0** | Shared contracts (`learner`, `goals`, `activity`, `exam-sim`), `config.ts`, `settings` + 5 AI roles, `ports.ts`, `events.ts`, `backups.ts`, `question-core.ts` (`confidenceTouched`), `pdf-page-inspector.ts` | Completed | `0c8a159e` | `tsc --noEmit` + `eslint .` + `wave0-contracts-and-pdf.test.ts` (8/8 pass) |
| **Wave 1** | M1 + M2 + M3 Core Backends (stores, domain logic, subagents, 11 API routes, chat-handler hooks, teacher-agent memory brief, Plugin API v1.x additive extensions) | Completed | `0c8a159e` | `tsc --noEmit` + `eslint .` + `wave1-m1-m2-m3-backend.test.ts` (7/7 pass, incl. 500-session benchmark) |
| **Wave 2** | Student-Friendly M1 + M2 + M3 UIs (`/memory`, Session Side Panel with spoiler guard, `/activity` 7-row Heatmap & Two-Track Insights, `/exams` + `/exams/[id]` Hybrid Visual/Structured Roadmap & Study Plan Setup, Settings role/interval pickers & Start Page toggle, Sidebar nav, `confidenceTouched`) | Completed | _(final checkpoint commit)_ | `tsc --noEmit` + `eslint .` + `next build` + Live Chrome Desktop/iPad Dark/Light E2E |
| **Wave 3** | M4 Dashboard (`/`) + always-reachable `/graph` route + Read-Only Flashcards FSRS-6 Bridge + `Settings → General → Start page` + Cold-Start UX | Completed | _(final checkpoint commit)_ | `wave3-dashboard-and-flashcards.test.ts` (4/4 pass) + Live Chrome E2E |
| **Wave 4** | M5 Exam Mode, Practice Exam Generator/Grader, Strict Server Rubric-Leak Guard, GoodNotes A4 PDF Export + Printable HTML Fallback + Vision Grading (`recognizedWork`, `needsReview`, `Clarify & Re-grade`, `Adjust Score`, explicit learner-confirmed Memory Commit) | Completed | _(final checkpoint commit)_ | `wave4-exam-sim-and-goodnotes.test.ts` (2/2 pass) + real 112 KB server-side Chrome A4 PDF + browser reload autosave survival |
| **Wave 5** | Golden Grading & Curator Eval Suite (Mock CI + opt-in `npm run test:eval:live`), Full M1–M5 Backup/Restore Roundtrip (Replace & Dedupe Merge), Full Regression (`typecheck`, `lint`, `build`, `npm test`), Plugin API Reference Sync, Live Headless Chrome Responsive E2E, `graphify update .` | Completed | _(final checkpoint commit)_ | 24/24 M1–M5 + Golden tests pass; 5,635/5,681 full repo tests pass (37 pre-existing Windows-only upstream fixture failures; `plugin-api-reference.test.ts` regenerated & verified green) |

---

## Architectural Decisions Log

1. **Storage Layer (Wave 0):** Atomic JSON + append-only JSONL under `LH_DATA_DIR` (`learner/`, `goals/`, `exams-sim/`, `activity-index.json`) with per-store serial in-memory write queues behind hexagonal ports in `src/core/ports.ts`.
2. **Independent BYOK Model Roles (Wave 0–2):** Extended `RoleModelOverride` with optional `slot?: ModelSlotName` in addition to explicit `model?: { provider, id }` and `thinkingLevel`. All 5 new roles (`memoryCurator`, `memoryReevaluator`, `scopeArchitect`, `examGenerator`, `examGrader`) are independently configurable in `Settings → Agent`.
3. **Student-Friendly UI Terminology (Addendum v1.2):** Precise engineering identifiers retained internally (`evidence.jsonl`, `Watchpoint`, `masteryStatus: "consolidated"`, `R0..R5`, `dueState`), while visible English UI uses natural student-friendly wording (`Learning Profile`, `Learning History`, `Topics to Improve`, `Confident`, `Getting There`, `Not Started`, `With Hints`, `Check My Knowledge`, `Practice Weak Spots`, `Create Study Plan`, `Exam Preparation`, `Corrected Assessments`, `Without Help / With Hints`, `Study Notes`) with progressive disclosure (`Show details`).
4. **Knowledge Graph Preservation (Wave 3):** Dedicated `/graph` route always reachable via TopBar, Sidebar, and `⌘G`, while `/` defaults to `Dashboard` and switches cleanly to `Knowledge Graph` via `Settings → General → Start page`.
5. **GoodNotes PDF Export Strategy (Wave 4):** Server-side clean A4 PDF via `puppeteer-core` / detected Chrome (verified generating real 112 KB PDFs locally) with automatic Printable A4 HTML fallback (`?format=html`, header `X-LH-PDF-Fallback: html`) when Chromium is absent (e.g. minimal Proxmox LXC).
6. **Plugin API v1.x Backwards Compatibility (Wave 1 & 5):** Additive `sessions.create` and read-only `learnerMemory.snapshot` added on `PluginBackendContext` and synced into `docs/plugin-api/` (`contracts-learner.md`, `plugins.md`).

---

## Test & Verification Log

- **`npm run typecheck` (`tsc --noEmit`):** PASS (0 errors)
- **`npm run lint` (`eslint .`):** PASS (0 errors, 1 pre-existing warning in `tests/source-name-ui.test.tsx`)
- **`npm run build` (`plugins:build-core` + `plugins:build-authoring` + `next build`):** PASS (all routes and 4 core plugins built cleanly)
- **M1–M5 & Golden Test Suites (`wave0`, `wave1`, `wave3`, `wave4`, `golden-grading-eval`, `wave5-backup-and-e2e`):** **24/24 PASS** (0 failures, `repo/data` verified completely clean)
- **Plugin API Reference Sync (`tests/plugin-api-reference.test.ts`):** Regenerated `docs/plugin-api/` and verified PASS
- **Full Repository Regression (`tests/*.test.ts tests/*.test.tsx`):** **5,635 PASS**, 8 skipped, 38 fail — 1 was stale `docs/plugin-api/` (now fixed & verified green); remaining 37 are pre-existing Windows-only upstream test fixture incompatibilities (`ERR_UNSUPPORTED_ESM_URL_SCHEME` on `C:` drive paths, POSIX `SIGKILL`/chmod, Unix `claude` binary lookup without `.cmd`, `test must run under npm`). Zero regressions introduced by M1–M5!
- **Live Production Server + Headless Chrome E2E (isolated temp `LH_DATA_DIR`):**
  - Routes checked across **Desktop 1440×900 (Dark & Light)**, **iPad Landscape 1024×768**, **iPad Portrait 768×1024**, and **iPad Split View 512×1024**: `/`, `/graph`, `/exams`, `/exams/[id]`, `/memory`, `/activity`, `/exams/sim/[simId]`
  - Verified: 0 uncaught page errors, 0 console errors on all new M1–M5 routes (caught and fixed Flashcards `/plugins/flashcards/library` prefetch 404 and 512px `AI Hints Locked` pill), 0 horizontal overflows, Cold-Start + Populated Dashboard API, strict server-side rubric stripping, real Chrome A4 PDF export (112,095 bytes), and full browser-reload autosave survival.
- **Graphify Update:** `graphify update .` completed cleanly (rebuilt `repo/graphify-out/`).

---

## Remaining Real-Device / Live-Model Checks (for User Beta Testing)

- Real iPadOS Safari + Apple Pencil + GoodNotes PDF export → annotate → re-upload roundtrip
- Real Proxmox LXC deployment (including verifying Print-HTML fallback if Chromium is not installed in the container)
- Real paid/BYOK Live-Model evaluation via opt-in `npm run test:eval:live` (with `LH_ALLOW_LIVE_EVAL=1`)
