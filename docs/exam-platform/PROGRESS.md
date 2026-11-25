# LearnHarness Exam-Preparation Platform — Implementation Progress

> **Branch:** `feat/exam-platform-m1-m5` (branched from `main` at `6139977d`; pre-fix safety tag `checkpoint/pre-review-fixes` at `8a33c438`)  
> **Masterplan:** [`docs/exam-platform/MASTERPLAN.md`](./MASTERPLAN.md)  
> **Last Updated:** 2026-11-25

---

## Current Status Snapshot

- **Active Phase:** **Beta Ready (Post-Review Fix Pass + Pre-Beta Hotfixes Complete — 0 New Regressions across 5,690 Full Node Tests)**
- **Completed Waves:** Step 0, Wave 0–5, **Independent Review Fix & Integration Pass**, plus **Pre-Beta Hotfix Pass** (Lazy Memory Curator idle/threshold/cooldown strategy, `next.config.ts` KaTeX tracing order + `provider-tracing.test.ts`, awaited `overrideExamSimulationTaskScore` memory sync, and `NodeInspector` canonical merged-competency evidence display).
- **Safety Boundaries Respected:** Local branch only (zero remote pushes), zero Proxmox LXC deployment, zero modification of productive Windows user data (`%APPDATA%\LearnHarness` untouched), zero paid live LLM calls, all tests isolated in temporary `LH_DATA_DIR`, `repo/data` verified clean.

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
