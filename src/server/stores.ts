/**
 * THE COMPOSITION ROOT for storage — the single place concrete store
 * adapters are wired. Everything else (core, services, agents) codes against
 * the port types in core/ports.ts and receives instances through this
 * module. Swapping the fs adapter for SQLite later changes exactly this
 * file (and the adapter implementations in src/store/).
 *
 * Importing this module has ZERO side effects: the six live SQLite adapters
 * are lazily opened on first use, and runtime policy is applied explicitly by
 * `initializeRuntimeServices()` from `instrumentation.ts` only after the
 * profile storage bootstrap reached `bootState === "ready"`.
 */

import { createSqliteChatStore } from "../store/sqlite/chats.ts";
import { createSqliteJobStore } from "../store/sqlite/jobs.ts";
import { createSqliteLearnerStore } from "../store/sqlite/learner.ts";
import { createSqliteGoalsStore } from "../store/sqlite/goals.ts";
import { createSqliteActivityIndexStore } from "../store/sqlite/activity-index.ts";
import { createSqliteExamSimStore } from "../store/sqlite/exam-sim.ts";
import { createSqliteStudyCalendarStore } from "../store/sqlite/study-calendar.ts";
import { graphStore } from "../store/graph.ts";
import { sourceOrganizationStore } from "../store/source-organization.ts";
import { settingsStore } from "../store/settings.ts";
import { themeStore } from "../store/themes.ts";
import { resolveSettings, type EffectiveSettings } from "../core/settings-resolution.ts";
import { syncCustomProvider } from "./custom-provider.ts";
import { configureWorkerRequestAdmission } from "../agent/worker-request-admission.ts";

/** The wired adapters. Satisfies core/graph.ts's GraphDeps structurally. */
export const stores = {
	chatStore: createSqliteChatStore(),
	graphStore,
	sourceOrganizationStore,
	jobStore: createSqliteJobStore(),
	settingsStore,
	themeStore,
	learnerStore: createSqliteLearnerStore(),
	goalsStore: createSqliteGoalsStore(),
	activityIndexStore: createSqliteActivityIndexStore(),
	examSimStore: createSqliteExamSimStore(),
	studyCalendarStore: createSqliteStudyCalendarStore(),
};

export type Stores = typeof stores;

/**
 * The resolved view of the settings record (core/settings-resolution.ts):
 * every knob concrete over its factory default — EXCEPT MODELS (BYOK all
 * the way down, owner 2026-09-22): no factory pins exist, so unset model
 * slots resolve to null and per-need refusal gates fire downstream. Read
 * fresh on every call — the record is a small file and turns are rare, so
 * no caching layer (stale toggles after a settings PUT would be worse).
 */
export function effectiveSettings(): EffectiveSettings {
	return resolveSettings(stores.settingsStore.readSettings());
}

/**
 * Boot-time runtime policy wiring. Called exactly once from Step 4 of
 * `instrumentation.ts` after the profile storage bootstrap is ready, never as
 * a module import side effect. A failure here is a core-runtime boot failure
 * (`BOOT_FAILED`, `503 retryable: false`), not a ready server.
 */
export function initializeRuntimeServices(): void {
	// Runtime policy is supplied at the composition root, never imported by agents.
	configureWorkerRequestAdmission(() => effectiveSettings().agent.workerRequestConcurrency);

	// Register the custom endpoint (when configured) into piModels(); the
	// POST /api/custom-provider route re-syncs after every connect.
	syncCustomProvider();
}
