# LearnHarness Exam-Preparation Platform — Implementation Progress

> **Branch:** `feat/exam-platform-m1-m5` (branched from `main` at `6139977d`)  
> **Masterplan:** [`docs/exam-platform/MASTERPLAN.md`](./MASTERPLAN.md)  
> **Last Updated:** 2026-11-24

---

## Current Status Snapshot

- **Active Phase:** Step 0 (Branch setup, permanent planning docs, dependency install, baseline check) → entering **Wave 0**
- **Completed Waves:** None yet (Step 0 in progress)
- **Next Concrete Action:** Complete `npm ci` + commit Step 0 docs, then implement Wave 0 (shared contracts, ports, settings, events, backups, per-page PDF inspector).

---

## Wave Checklist

| Wave | Scope | Status | Commit | Verification |
|---|---|---|---|---|
| **Step 0** | Branch setup, `MASTERPLAN.md`, `PROGRESS.md`, `THIRD-PARTY-NOTICES.md`, baseline check | In Progress | — | Pending |
| **Wave 0** | Shared contracts (`learner`, `goals`, `activity`, `exam-sim`), `config.ts`, `settings` + 5 AI roles, `ports.ts`, `events.ts`, `backups.ts`, `question-core.ts` (`confidenceTouched`), `pdf-page-inspector.ts` | Pending | — | — |
| **Wave 1** | M1 + M2 + M3 Core Backends (stores, domain logic, subagents, API routes, chat-handler hooks, teacher-agent memory brief, Plugin API v1.x additive extensions) | Pending | — | — |
| **Wave 2** | M1 + M2 + M3 UIs (`/memory`, Session Side Panel, `/activity` 7-row Heatmap & Insights, `/exams` + `/exams/[id]` Hybrid Roadmap & Scope Architect, Settings role pickers, Sidebar nav) | Pending | — | — |
| **Wave 3** | M4 Dashboard (`/`) + `/graph` route + Read-Only Flashcards FSRS-6 Bridge + `Settings → General → Start page` | Pending | — | — |
| **Wave 4** | M5 Exam Mode, Probeklausur Generator/Grader, GoodNotes PDF Export + Print Fallback + Vision Grading, Distraction-Free Runner & Results Review | Pending | — | — |
| **Wave 5** | Golden Grading Suite (Mock CI + opt-in Live Eval script), Performance Benchmark, Backup/Restore Roundtrip, Full Regression (`typecheck`, `lint`, `test`, `build`), Playwright Desktop/iPad Verification, `graphify update .`, Final Report | Pending | — | — |

---

## Architectural Decisions Log

1. **Storage Layer (Wave 0):** Atomic JSON + append-only JSONL under `LH_DATA_DIR` (`learner/`, `goals/`, `exams-sim/`, `activity-index.json`) with per-store serial in-memory write queues behind hexagonal ports in `src/core/ports.ts`. Rationale: matches LearnHarness's zero-native-DB architecture for LXC/Electron while remaining cleanly swappable to SQLite later.
2. **Role Model Override Extension (Wave 0):** Extend `RoleModelOverride` with optional `slot?: ModelSlotName` in addition to explicit `model?: { provider, id }` and `thinkingLevel?: ThinkingLevel`. Rationale: lets users choose either a capability slot (`Strong`, `Cheap`, `Vision`) OR a specific provider/model for each of the 5 new AI roles independently.
3. **Knowledge Graph Route Preservation (Wave 3):** Add dedicated `/graph` route while making `/` switchable between `Dashboard` (default) and `Knowledge Graph` via `Settings → General → Start page`, plus 1-click header/sidebar toggles. Rationale: keeps Knowledge Graph always directly reachable regardless of start-page setting.
4. **PDF Export Strategy (Wave 4):** Server-side PDF export via `puppeteer-core` / detected browser (`resolveChromeExecutablePath` / Electron browser service) with clean HTML print-view fallback (`?format=html`) when headless Chromium is unavailable. Rationale: guarantees GoodNotes PDF export works on both Windows Desktop and minimal LXC containers without forcing a heavy bundled Chromium install.

---

## Test & Verification Log

- _Pending Step 0 baseline run._

---

## Known Issues, Risks & Open Follow-ups

- **Node dependencies in `repo/node_modules`:** Found empty `repo/node_modules` directory at start of Phase B; running `npm ci` to restore lockfile-pinned packages locally.
- **Playwright / Browser availability:** Need to check whether Chromium/WebKit or Playwright is installed locally for Wave 5 E2E checks; if unavailable, run server/DOM/API E2E + browser preview verification via available tools and report exact scope honestly.
- **Hardware & Live-Model testing (deferred to user Beta):** Real iPad Safari + GoodNotes pen-annotation roundtrip, real Proxmox LXC deployment, and paid Live-Model grading accuracy benchmark must be executed by the user after Beta handoff.
