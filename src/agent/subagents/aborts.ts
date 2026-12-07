/**
 * Job abort registry — WHO can actually kill a running sub-agent.
 *
 * The runner creates one AbortController per running job and registers it
 * here; the abort path (src/server/jobs.ts abortJob, driven by the dock's
 * END button via POST /api/jobs/[jobId]/abort) fires it through fireJobAbort.
 * Two module trees meet: the runner (src/agent) and the endpoint
 * (src/server) — the registry lives on globalThis for the same reason as
 * the turn registry and the wake pipeline: Next dev gives each route entry
 * its own module instances, so a module-level Map would be a different
 * object in each. Placed under src/agent (server→agent imports are an
 * established direction; agent→server is not — see chat-handler).
 *
 * 2026-09 abort semantics (user-decided): REAL KILL, not mark-and-abandon —
 * the controller aborts the in-flight model call (agent.generate /
 * generateText abortSignal); headless tool runs are best-effort (the next
 * model call is where a hung one dies). The route owns the bookkeeping
 * (status error "Aborted by learner" + the abort steer); the runner only unwinds.
 *
 * Class-A admission: a live job is a long-running operation for profile
 * maintenance purposes. Registration occurs synchronously before the job's
 * first profile-dependent await through the process-global admission bridge
 * (the agent layer must not import src/store or src/server — ESLint 4-zone
 * import law), and the release runs on every unregister/abort path.
 */

interface LhAbortGlobal {
	__lhJobAborts?: Map<string, AbortController>;
	__lhJobOpReleases?: Map<string, () => void>;
}

interface ProfileAdmissionBridgeLike {
	beginLongRunning(label: string, dataDir?: string): () => void;
}

function registry(): Map<string, AbortController> {
	const g = globalThis as typeof globalThis & LhAbortGlobal;
	return (g.__lhJobAborts ??= new Map());
}

function opReleases(): Map<string, () => void> {
	const g = globalThis as typeof globalThis & LhAbortGlobal;
	return (g.__lhJobOpReleases ??= new Map());
}

function beginJobOp(jobId: string): void {
	const bridge = (globalThis as Record<string, unknown>).__lhProfileAdmissionBridge_v1 as
		| ProfileAdmissionBridgeLike
		| undefined;
	const release = bridge?.beginLongRunning(`subagent-job:${jobId}`);
	if (release) {
		const prev = opReleases().get(jobId);
		if (prev) prev();
		opReleases().set(jobId, release);
	}
}

function releaseJobOp(jobId: string): void {
	const releases = opReleases();
	const release = releases.get(jobId);
	if (!release) return;
	releases.delete(jobId);
	release();
}

/** The runner registers its controller at job start (idempotent overwrite). */
export function registerJobAbort(jobId: string, controller: AbortController): void {
	beginJobOp(jobId);
	registry().set(jobId, controller);
}

/** The runner unregisters in its finally block (job settled or unwound). */
export function unregisterJobAbort(jobId: string): void {
	registry().delete(jobId);
	releaseJobOp(jobId);
}

/** True while the job's loop is EXECUTING (a controller is registered) —
 *  the liveness gate for the stale-job sweep: a "running" record with a
 *  live registration belongs to a loop this process owns (hung or slow, it
 *  is the one truth — never re-spawn beside it); without one the record is
 *  an orphan of a process death and recovers immediately. The registration
 *  spans computation and cleanup only. Finished outcomes have independent,
 *  persisted delivery obligations; no worker waits for their consumption. */
export function isJobLive(jobId: string): boolean {
	return registry().has(jobId);
}

/** True when any background job is currently executing in this process. */
export function hasAnyLiveJob(): boolean {
	return registry().size > 0;
}

/** Abort a running job's loop. Returns false when no controller is live —
 *  the job's loop is not executing. The endpoint separately refuses abort
 *  for a finished worker, even while its session delivery remains pending. */
export function fireJobAbort(jobId: string): boolean {
	const controller = registry().get(jobId);
	if (!controller) return false;
	registry().delete(jobId);
	// Keep the Class-A op token active until `unregisterJobAbort(jobId)` runs in the
	// runner's `finally` block (after final `jobStore.updateJob` persistence completes).
	controller.abort();
	return true;
}
