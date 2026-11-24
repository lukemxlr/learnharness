# LearnHarness Exam-Preparation & Learning Platform — Masterplan (v1.1)

> **Status:** Approved for Phase B full implementation (`M1–M5` / `Wave 0–5`) on branch `feat/exam-platform-m1-m5`  
> **Base Commit:** `6139977d` (`v0.7.3`, `AGPL-3.0-only`)  
> **Target:** Complete, cohesive, locally tested Beta ready for daily student use across Windows Desktop, iPad Safari (Portrait, Landscape, Split View), and Proxmox LXC.

---

## 1. Product Vision & Scope

Transform LearnHarness from a session-by-session tutor with a Knowledge Graph into a unified, evidence-based exam-preparation and long-term learning platform while keeping 100% compatibility with existing sessions, Knowledge Graph, Flashcards core plugin, backups, BYOK models, and Plugin API v1.

### Five Integrated Milestones

1. **M1 — Evidence-Based Learner Memory**
   - 3 strict separation layers:
     - **Layer 1 (`evidence.jsonl`):** Immutable, append-only objective learning events (Practice conclusions with rung/missClass/mode/retest, Quizzes, Free-Recall checks, Mock Exam criteria). Original entries are NEVER overwritten; corrections append to `adjustments[]` (`exclude | override | re_evaluate`).
     - **Layer 2 (`watchpoints.json`):** Actionable, falsifiable diagnostic error patterns & blind spots with automatic resolution on independent `R0` proofs.
     - **Layer 3 (`observations.json`):** Strict anti-psychologizing qualitative observations (`observed_pattern | effective_scaffold | open_check` ONLY). Personality labels or learning-style myths are strictly forbidden. Every observation requires a `falsificationCondition`, starts as `unconfirmed` (21-day TTL auto-archival) at 1 evidence link, and only becomes `confirmed` at ≥ 2 independent proofs or explicit learner confirmation.
   - **Competency Model & Orthogonal Status/Due Separation:**
     - `masteryStatus`: `untested | watchpoint | with_hints | provisional_independent | consolidated`
     - `dueState` (strictly orthogonal!): `none | blind_retest_due | refresh_due` (plus `dueReason` and `nextDueAt`)
     - A competency CAN be simultaneously `consolidated` AND `refresh_due`.
     - **Strict `Consolidated` Law (Addendum v1.1):** Requires **≥ 2 independent, unassisted (`R0` or `null` rung) solved proofs** separated by at least `consolidationMinGapHours` (default **24 hours**), with NO active unresolved watchpoint, NO pure multiple-choice-only evidence, and NO manual overrides counted as independent spaced proofs.
       - Therefore: `R3` (with hints) + one subsequent `R0` blind retest → `provisional_independent` (1/2), NEVER directly `consolidated`.
   - **Memory Curator (Single-Shot JSON-Diff Subagent):**
     - Runs on explicit button click (`Run Curator Now`), or lazily after session settlement / cooldown when new evidence exists (content-fingerprint watermark prevents duplicate runs).
     - Proposes structured JSON diffs (`watchpointUpserts`, `observationUpserts`, `competencyLinks`), validated against strict schema + anti-psychologizing filter before persistence.
   - **Manual & AI Re-Evaluation + Audit Trail:**
     - Learners can `Exclude` an evidence entry (with reason category: `typo | ui_issue | misinterpreted | off_topic | unfair_grading | other`), `Override` an assessment (marked `isManualOverride: true`, never counted as independent spaced `R0`), or `AI Re-evaluate` using the configurable `memoryReevaluator` role.
   - **Diagnostics Terminology (Addendum v1.1):**
     - Learner correction metrics in `/memory` MUST be titled **`User Adjustment Rate`** (never `Grading Accuracy`).
     - True **`Grading Accuracy`** is measured exclusively by controlled Golden Evaluation suites (Mock-Provider CI tests + opt-in Live-Model evaluation script).
   - **Quiet Right-Hand Session Side Panel:**
     - Collapsed by default; zero popup or toast spam while solving.
     - Desktop: right dock coordinated cleanly with `SideThread` (only one open at a time on narrow widths; clean layout on wide screens).
     - iPad `< 1024px` (Portrait / Split View): right overlay drawer with 44px touch targets.
     - **Strict Spoiler Protection:** While a Practice problem, Blind Retest, or Contrast Drill is active (before `conclude`), NEITHER the chat header NOR the side panel NOR badges may reveal the targeted watchpoint, error class, or method hint. `Active Tutor Context` stays collapsed by default during active tasks and redacts hidden diagnostic targets until concluded.

2. **M2 — Adaptive Repetition, Diagnostics & Activity Insights**
   - **Deterministic Adaptive Scheduler:** Prioritizes due Blind Retests, Contrast Drills (discrimination between confusable methods/concepts), Refresh Checks (forgetting curve: default 4 days for `provisional_independent`, 12 days for `consolidated`, tightened to 5 days when an exam is within 3 days / sprint window), overdue Flashcards, and new Roadmap topics across `10m | 25m | 45m` time budgets.
   - **Blind Retests & Contrast Drills:** Launch real Practice sessions with spoiler-free `learningContext` (`mode: "blind_retest" | "contrast_drill"`), injected via Silent-Diagnostic Tutor Context so the agent verifies unassisted transfer without tipping off the learner.
   - **Incremental `activity-index.json`:** Updated incrementally on every settled turn / mock exam / flashcards read, with full `Rebuild Index` parity and O(1) incremental writes. 15-minute idle-gap session segmentation for realistic focused time.
   - **Activity Heatmap & `/activity` Insights Page:**
     - Classic calendar heatmap with **7 weekday rows (Mon–Sun)**, clickable day drilldown, and transparent legend thresholds.
     - **Zero Duolingo Streaks / Zero Guilt Metrics:** No "days streak" or "beat last week" pressure.
     - **Explicit Two-Track Separation:**
       - **Track A — Effort & Focus:** Weekly focused study minutes segmented by subject, weekday/hour study rhythm.
       - **Track B — Verified Mastery Progress:** Cumulative count of competencies reaching `provisional_independent` and `consolidated` over time.

3. **M3 — Exams, Free Learning Goals, Guided Scope Architect & Hybrid Roadmaps**
   - **Unified `Exams` Sidebar Section (`/exams` & `/exams/[id]`):**
     - Supports both **Exams** (with target date, syllabus Scope Contract, permitted aids, exclusions, exam format) and **Free Learning Goals** (self-paced, no exam date, no countdown pressure).
   - **Per-Page PDF Inspector (`src/server/pdf-page-inspector.ts`):**
     - Classifies every page individually (`text | scanned_image | annotated_handwriting | empty | unreadable`) instead of short-circuiting on document-wide text length.
     - Renders scanned, math-dense, and handwritten/annotated pages via `pdfjs-dist` + `@napi-rs/canvas` (chunked up to 24 pages for syllabus/GoodNotes workflows) and produces a visible page-coverage manifest for the UI.
   - **Guided Scope Architect:**
     - Upload syllabus/past-exam/notes PDFs (or paste topic list) → inspect coverage + existing M1 Learner Memory → optional 1–2 round structured Q&A (confirming scope, exclusions, aids, focus) → generates source-anchored, fully editable **Scope Contract** + **Roadmap DAG** (`modules` → `nodes` with prerequisites, operators, optional markers, competency mappings).
   - **Interactive Hybrid Roadmap:**
     - **Visual Graph View** (`@xyflow/react` + `dagre-d3-es` auto-layout): vertical/horizontal layout toggle, zoom/pan/fit, readable multi-line cards (no 15-char truncation!), 5-state mastery indicator + orthogonal `Refresh Due` / `Retest Due` pill, dashed styling for optional nodes, highlighted prerequisite edges.
     - **Structured View** (default on iPad `< 1024px`, toggleable on Desktop): grouped by module, full titles, exam operators, status/due filter chips, 44px touch targets.
     - **Node Inspector:** `Node | Errors | Architect` tabs; shows linked competencies, recent evidence, active watchpoints, and 1-click direct launch (`Teach`, `Practice`, `Blind Retest`, `Contrast Drill`) via clean core session creation (`POST /api/chats` with `learningContext`).
   - **6-Dimension Exam Readiness (Zero Fake Single %):**
     1. Scope Coverage (tested vs. untested syllabus topics)
     2. Independent Mastery (`consolidated` & `provisional_independent` ratio)
     3. Active Watchpoints (unresolved error patterns)
     4. Retention Health (refresh/retest currency)
     5. Exam Simulation Proof (mock exam exposure & score band)
     6. Evidence Confidence (`low | moderate | strong` — explicitly flags low evidence instead of inflating numbers).
   - **Additive Plugin API v1.x Extensions:**
     - Strictly backwards-compatible additions on `PluginBackendContext`: `sessions.create(...)` and read-only `learnerMemory` snapshot access. Zero breaking changes to existing v1 plugins.

4. **M4 — Dashboard (`/`) & Flashcards Bridge**
   - **Optional Default Home (`/`):**
     - `Settings → General → Start page: Dashboard | Knowledge Graph` (default: `Dashboard`).
     - Permanent 1-click switch to `Knowledge Graph` (`/graph`) in top bar AND sidebar — the Knowledge Graph remains a first-class feature.
   - **Two-Zone Layout:**
     - **Top Cockpit:** Upcoming Exam Cards (sorted by date, showing 5-segment status bar + due pills + confidence), compact 12-week 7-weekday Activity Heatmap, Flashcards Due card (fault-tolerant read-only bridge over `core-plugin-data/flashcards/flashcards.json`), Recent Sessions, Quick Start buttons.
     - **Bottom Action Focus:** Time budget selector (`10m | 25m | 45m`) + top 3 deterministic, clearly explained next actions (each with reason, estimated duration, 1-click Start, and Skip).
   - **Clean Cold-Start State:** Welcoming guided actions for brand-new users (create first Exam/Goal, start a Teaching/Practice session, explore Knowledge Graph) with zero broken/empty charts.

5. **M5 — Exam Mode, Mock Exam Simulation & GoodNotes PDF Workflow**
   - **Flexible Mock Exam Generation:**
     - Generate from an Exam/Syllabus scope, uploaded reference docs, or a free text prompt.
     - Produces a fixed, immutable exam paper (`tasks[]`, points, time limit, permitted aids) paired with server-only `hiddenRubric` and `modelSolution`.
   - **Strict Server-Side Spoiler/Leak Gate:**
     - `GET /api/exams/simulations/[id]` MUST strip `hiddenRubric`, `modelSolution`, and grading keys while `status === "draft" || status === "in_progress"`.
   - **Distraction-Free Exam Runner (`/exams/sim/[simId]`):**
     - `AI Hints Locked` badge, optional countdown timer (pause/hideable), free task navigation + Flag for review, Markdown/LaTeX answer editor + Drawing Pad / image attachments, automatic server-side draft autosave surviving full page reloads.
   - **GoodNotes / External-Paper Workflow:**
     - **Export Clean Exam PDF (`GET /api/exams/simulations/[id]/paper.pdf`):** Server-side clean A4 PDF via `puppeteer-core` / detected Chromium (with `?grid=squared|lined|blank` and `?compact=1` options), NEVER including solutions or rubrics. Includes automatic clean Print-HTML fallback (`?format=html` or automatic fallback header/UI notice) when no Chromium executable is available (e.g., minimal LXC container).
     - **Upload Solved Annotated PDF:** Inspects every page via `pdf-page-inspector`, renders annotated/handwritten pages for Vision grading, supports manual/assisted page-to-task mapping.
   - **Rubric Partial-Credit Grading & Transparent Review:**
     - Criterion-by-criterion scoring with partial credit and alternative-method acceptance.
     - For handwritten/GoodNotes answers, displays `Recognized Work` transcription snippet alongside each criterion.
     - Flags low-legibility or ambiguous steps with `needsReview: true`.
     - Learner can `Clarify & Re-grade` (supplying clarification text for that task) or `Override Score` (audited).
     - **Explicit Memory Commit:** Results do NOT silently mutate Learner Memory; learner confirms via `Apply Verified Results to Memory & Roadmap`, writing traceable `exam_sim` Layer-1 evidence entries and updating Roadmap readiness.

---

## 2. Architecture & Codebase Invariants

### ESLint 4-Zone Import Law
- `components/**` → ONLY `@/src/core` (`src/core/index.ts`, 100% browser-safe, zero Node builtins).
- `app/**` → ONLY `@/src/core` and `@/src/server` (`src/server/index.ts`).
- `src/core/**` → Pure logic & types; NEVER imports `src/agent`, `src/server`, or `src/store`.
- `src/agent/**` → NEVER imports `src/server` or `src/store` (all stores/deps injected via factories).

### Storage & Concurrency (`LH_DATA_DIR`)
- Hexagonal ports defined in `src/core/ports.ts`, wired once in `src/server/stores.ts`.
- Adapters under `src/store/` using atomic temp-file + rename (`writeFileAtomicSync`) and per-store serial in-memory write queues so concurrent API/turn requests never corrupt or drop writes:
  - `LH_DATA_DIR/learner/` (`competencies.json`, `evidence.jsonl`, `watchpoints.json`, `observations.json`, `curator-state.json`)
  - `LH_DATA_DIR/goals/` (`<goalId>.json`)
  - `LH_DATA_DIR/exams-sim/` (`<simId>.json`, plus rendered page caches)
  - `LH_DATA_DIR/activity-index.json` (rebuildable incremental index)
- `src/server/backups.ts`: `MANAGED_TOP_DIRS` extended with `learner`, `goals`, `exams-sim` (while strictly preserving secret exclusion of `auth.json`, `user-auth.json*`, `.env*`, `*-credentials.json*`).

### Independent BYOK Model Roles
All 5 new AI roles are independently configurable in `Settings → Agent` (choosing either a slot tier `strong | cheap | vision` OR an explicit provider/model + thinking level):
- `memoryCurator` (default slot: `cheap`)
- `memoryReevaluator` (default slot: `strong`)
- `scopeArchitect` (default slot: `strong`)
- `examGenerator` (default slot: `strong`)
- `examGrader` (default slot: `strong`; checks Vision input capability for handwritten PDFs and refuses honestly if non-vision model is selected)

### UI/UX & Localization Standards
- All UI labels, messages, tooltips, empty/loading/error states in **clear, student-friendly English** (no raw internal identifiers like `rubric_ai` or `dedupeKey`).
- Full Dark & Light theme compatibility via LearnHarness CSS variables (`--background`, `--card`, `--border`, `--foreground`, `--muted-foreground`, `--lh-accent`, `--lh-success`, `--lh-warning`, `--lh-error`) and typography (`JetBrains Mono` chrome, `Source Sans 3` prose, `CMU Serif` `<TopBar />` titles).
- Responsive across Desktop, iPad Portrait (`768px`), iPad Landscape (`1024px`), and iPad Split View (`512px`) with ≥ 44px touch targets on touch controls.

### Safety & Testing Discipline
- Never touch productive Windows data (`%APPDATA%\LearnHarness`), never deploy to LXC, never push to remote.
- Every automated test uses isolated temporary `LH_DATA_DIR` directories.
- Controlled Golden Evaluation suite runs deterministically in CI via Mock Provider; Live-Model evaluation lives in a separate opt-in script (`npm run test:eval:live`) that never executes during `npm test`.

---

## 3. Student-Friendly UI/UX Guidelines & Vocabulary (Addendum v1.2)

Internal data models, API contracts, and domain rules retain their exact engineering terms (`evidence.jsonl`, `Watchpoint`, `masteryStatus: "consolidated"`, `R0..R5`, `dueState: "blind_retest_due"`). Visible UI surfaces MUST present a calm, intuitive modern learning app usable without technical background:

### Visible English UI Vocabulary
| Internal Technical Term | Visible Student-Friendly UI Term |
|---|---|
| `Evidence Ledger` | **Learning History** |
| `Watchpoints` | **Topics to Improve** (status pill: **Needs Practice**) |
| `Consolidated` | **Confident** |
| `Provisional Independent` | **Getting There** |
| `Untested` | **Not Started** |
| `With Hints` | **With Hints** |
| `Blind Retest` | **Check My Knowledge** |
| `Contrast Drill` | **Practice Weak Spots** |
| `Scope Architect` | **Create Study Plan** |
| `Exam Readiness` | **Exam Preparation** |
| `User Adjustment Rate` | **Corrected Assessments** |
| `R0` / `R3` | **Without Help** / **With Hints** |
| `Qualitative Observations` | **Study Notes** |

### Progressive Disclosure & Visual Simplicity
- Default views answer three questions at a glance: **What am I learning? How far along am I? What should I do next?**
- Technical diagnostics, detailed scoring criteria, AI rationale, and full correction audit trails remain 100% accessible inside collapsible detail sections (`Show details`), never crowding the default card layout.
- Minimize simultaneous badges, status tags, and controls — prioritize clean hierarchy and fewest clicks to start learning, especially on `/exams`, Roadmaps, and `/memory`.

