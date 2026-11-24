# LearnHarness Exam-Preparation Platform — Implementation Progress

> **Branch:** `feat/exam-platform-m1-m5` (branched from `main` at `6139977d`)  
> **Masterplan:** [`docs/exam-platform/MASTERPLAN.md`](./MASTERPLAN.md)  
> **Last Updated:** 2026-11-24

---

## Current Status Snapshot

- **Active Phase:** Wave 2 (Student-friendly M1, M2, M3 UIs, Session Side Panel, Settings & Sidebar integration)
- **Completed Waves:** Step 0, Wave 0, Wave 1 (verified: `tsc --noEmit` 0 errors, `eslint .` 0 errors, 126/126 tests green)
- **Next Concrete Action:** Build Wave 2 student-friendly M1 + M2 + M3 UIs following Addendum v1.2, then proceed to Wave 3 (M4 Dashboard), Wave 4 (M5 Exam Mode & GoodNotes), and Wave 5 (Golden Eval, Full Regression, E2E, Graphify).

---

## Wave Checklist

| Wave | Scope | Status | Commit | Verification |
|---|---|---|---|---|
| **Step 0** | Branch setup, `MASTERPLAN.md`, `PROGRESS.md`, `THIRD-PARTY-NOTICES.md`, `npm ci`, plugin setup | Completed | `4cb1a1b5` | `npm ci` + `plugins:setup` + `plugins:build-core` passed |
| **Wave 0** | Shared contracts (`learner`, `goals`, `activity`, `exam-sim`), `config.ts`, `settings` + 5 AI roles, `ports.ts`, `events.ts`, `backups.ts`, `question-core.ts` (`confidenceTouched`), `pdf-page-inspector.ts` | Completed | _(committing with Wave 1)_ | `tsc --noEmit` + `eslint .` + `wave0-contracts-and-pdf.test.ts` passed |
| **Wave 1** | M1 + M2 + M3 Core Backends (stores, domain logic, subagents, 11 API routes, chat-handler hooks, teacher-agent memory brief, Plugin API v1.x additive extensions) | Completed | _(committing now)_ | `tsc --noEmit` + `eslint .` + 126/126 tests (incl. `wave1-m1-m2-m3-backend.test.ts`) passed |
| **Wave 2** | M1 + M2 + M3 UIs (`/memory`, Session Side Panel, `/activity` 7-row Heatmap & Insights, `/exams` + `/exams/[id]` Hybrid Roadmap & Scope Architect, Settings role pickers, Sidebar nav) | In Progress | — | Pending |
| **Wave 3** | M4 Dashboard (`/`) + `/graph` route + Read-Only Flashcards FSRS-6 Bridge + `Settings → General → Start page` | Pending | — | — |
| **Wave 4** | M5 Exam Mode, Probeklausur Generator/Grader, GoodNotes PDF Export + Print Fallback + Vision Grading, Distraction-Free Runner & Results Review | Pending | — | — |
| **Wave 5** | Golden Grading Suite (Mock CI + opt-in Live Eval script), Performance Benchmark, Backup/Restore Roundtrip, Full Regression (`typecheck`, `lint`, `test`, `build`), Desktop/iPad Verification, `graphify update .`, Final Report | Pending | — | — |

---

## Architectural Decisions Log

1. **Storage Layer (Wave 0):** Atomic JSON + append-only JSONL under `LH_DATA_DIR` (`learner/`, `goals/`, `exams-sim/`, `activity-index.json`) with per-store serial in-memory write queues behind hexagonal ports in `src/core/ports.ts`. Rationale: matches LearnHarness's zero-native-DB architecture for LXC/Electron while remaining cleanly swappable to SQLite later.
2. **Role Model Override Extension (Wave 0):** Extended `RoleModelOverride` with optional `slot?: ModelSlotName` in addition to explicit `model?: { provider, id }` and `thinkingLevel?: ThinkingLevel`. Kept `RolePins` backwards-compatible for Plugin API v1 consumers (`CoreBackgroundModelRole` required, `ExamPlatformModelRole` optional in type while runtime populates all 11).
3. **Student-Friendly UI Terminology (Addendum v1.2):** Keep precise engineering identifiers internally (`evidence.jsonl`, `Watchpoint`, `masteryStatus: "consolidated"`, `R0..R5`, `dueState`), while presenting simple, natural English labels (`Learning Profile`, `Learning History`, `Topics to Improve`, `Confident`, `Getting There`, `Not Started`, `With Hints`, `Check My Knowledge`, `Practice Weak Spots`, `Create Study Plan`, `Exam Preparation`, `Corrected Assessments`, `Without Help / With Hints`, `Study Notes`) and progressive disclosure (`Show details`) in the UI.
4. **Knowledge Graph Route Preservation (Wave 3):** Add dedicated `/graph` route while making `/` switchable between `Dashboard` (default) and `Knowledge Graph` via `Settings → General → Start page`, plus 1-click header/sidebar toggles.
5. **PDF Export Strategy (Wave 4):** Server-side PDF export via `puppeteer-core` / detected browser (`resolveChromeExecutablePath` / Electron browser service) with clean HTML print-view fallback (`?format=html`) when headless Chromium is unavailable.

---

## Test & Verification Log

- **2026-11-24 — Wave 0 + Wave 1 Verification (`task-424`):**
  - `npm run typecheck` (`tsc --noEmit`): **PASS** (0 errors)
  - `npm run lint` (`eslint .`): **PASS** (0 errors, 1 pre-existing warning in `tests/source-name-ui.test.tsx`)
  - Targeted test suite (`wave0-contracts-and-pdf`, `wave1-m1-m2-m3-backend`, `settings`, `settings-body`, `settings-resolution`, `cache-retention`, `backups-and-opening`, `plugin-integration`, `plugin-inference`): **126/126 PASS** (23 suites, 21.15s)
  - Verified: R3 + 1 R0 = `provisional_independent` (never `consolidated`); MC-only & manual overrides never count as spaced R0 proof; Session Side Panel spoiler protection during active problem; Memory Curator anti-psychologizing retry; idempotent turn capture + User Adjustment Rate; O(1) incremental vs full-rebuild Activity Index exact parity & 500-session benchmark (60ms); cyclic roadmap DAG sanitization & 6-dimension readiness.

---

## Known Issues, Risks & Open Follow-ups

- **Pre-existing Windows test fixture quirk (`tests/model-catalog.test.ts`):** Upstream `withClaudeInstalled` test checks Unix-style `claude` binary lookup without a `.cmd` shim on Windows; will verify in Wave 5 full regression and report transparently without altering unrelated upstream tests.
- **Hardware & Live-Model testing (deferred to user Beta):** Real iPad Safari + GoodNotes pen-annotation roundtrip, real Proxmox LXC deployment, and paid Live-Model grading accuracy benchmark must be executed by the user after Beta handoff.
