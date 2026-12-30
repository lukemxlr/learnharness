import type { AssistantMessage, AssistantMessageEvent, StreamFunction, Usage } from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { markUnadmittedUsage, usageWasAdmitted } from "./subscription-request-cycle.ts";

const POOL_KEY = Symbol.for("lh.worker-request-admission.pool.v1");
const WRAPPED_KEY = Symbol.for("lh.worker-request-admission.wrapped.v1");
/** Optional pre-admission guard attached to policy-managed background stream functions (C05).
 *  Re-evaluated both while queued (on settings change) and right after permit grant,
 *  before any provider request is dispatched. */
export const WORKER_BEFORE_ADMIT_KEY = Symbol.for("lh.worker-request-admission.beforeAdmit.v1");
/** Optional native usage recorder hook attached to policy-managed engines for ACP runs (C05). */
export const WORKER_RECORD_USAGE_KEY = Symbol.for("lh.worker-request-admission.recordUsage.v1");
/** Optional atomic reservation hook attached to policy-managed engines for native ACP runs (C05). */
export const WORKER_RESERVE_NATIVE_KEY = Symbol.for("lh.worker-request-admission.reserveNative.v1");
const DEFAULT_LIMIT = 8;
type Waiter = {
	state: "queued" | "active" | "cancelled";
	grant: (release: () => void) => void;
	release?: () => void;
	checkRevoked?: () => void;
	reject?: (error: unknown) => void;
};
type Pool = { getLimit: () => number; limit: number; active: number; queue: Waiter[] };
const shared = globalThis as typeof globalThis & { [POOL_KEY]?: Pool };
// Resolve at use time as well as across module copies; tests can replace this seam
// with a fresh, idle global pool without introducing a second production lane.
function pool(): Pool {
	return shared[POOL_KEY] ??= { getLimit: () => DEFAULT_LIMIT, limit: DEFAULT_LIMIT, active: 0, queue: [] };
}
function validLimit(value: number): number {
	if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError("Worker request concurrency must be a positive whole integer");
	return value;
}
function drain(state: Pool): void {
	// Never call application code/getters while releasing a permit. A failed
	// explicit refresh must not strand active requests or unrelated waiters.
	while (state.active < state.limit && state.queue.length) {
		const waiter = state.queue.shift()!;
		if (waiter.state !== "queued") continue;
		waiter.state = "active";
		state.active++;
		let released = false;
		const release = waiter.release = () => {
			if (released) return;
			released = true;
			waiter.state = "cancelled";
			state.active--;
			drain(state);
		};
		// Install cancellation ownership before handing off to transport setup.
		queueMicrotask(() => waiter.grant(release));
	}
}
function evictRevokedWaiters(state: Pool): void {
	const snapshot = [...state.queue];
	for (const waiter of snapshot) {
		if (waiter.state !== "queued" || !waiter.checkRevoked) continue;
		try {
			waiter.checkRevoked();
		} catch (error) {
			if (waiter.state !== "queued") continue;
			waiter.state = "cancelled";
			const idx = state.queue.indexOf(waiter);
			if (idx >= 0) state.queue.splice(idx, 1);
			queueMicrotask(() => waiter.reject?.(error));
		}
	}
}
function acquire(
	state: Pool,
	grant: Waiter["grant"],
	hooks?: { checkRevoked?: () => void; reject?: (error: unknown) => void },
): () => void {
	const waiter: Waiter = { state: "queued", grant, checkRevoked: hooks?.checkRevoked, reject: hooks?.reject };
	state.queue.push(waiter);
	drain(state);
	return () => {
		if (waiter.state === "active") waiter.release!();
		else if (waiter.state === "queued") {
			waiter.state = "cancelled";
			const idx = state.queue.indexOf(waiter);
			if (idx >= 0) state.queue.splice(idx, 1);
		}
	};
}

/** Native ACP owns its internal model requests. Its adapter uses the same
 * FIFO pool for each observable active span, releasing it while host tools
 * run and before settling a prompt. Never reserve a second logical lane. */
export function acquireNativeWorkerRequest(
	signal: AbortSignal,
	beforeAdmit?: () => void | Promise<void>,
): Promise<() => void> {
	return new Promise((resolve, reject) => {
		const cancelled = () => new DOMException("Worker model request cancelled", "AbortError");
		if (signal.aborted) { reject(cancelled()); return; }
		let cancelAdmission: () => void;
		const release = () => {
			signal.removeEventListener("abort", abort);
			cancelAdmission();
		};
		const abort = () => { release(); reject(cancelled()); };
		cancelAdmission = acquire(
			pool(),
			() => {
				if (signal.aborted) { abort(); return; }
				void Promise.resolve()
					.then(() => beforeAdmit?.())
					.then(() => {
						if (signal.aborted) { abort(); return; }
						resolve(release);
					})
					.catch((err) => {
						release();
						reject(err);
					});
			},
			beforeAdmit
				? {
						checkRevoked: () => {
							const res = beforeAdmit();
							if (res && typeof (res as Promise<void>).catch === "function") {
								void (res as Promise<void>).catch(() => {});
							}
						},
						reject: (err) => {
							signal.removeEventListener("abort", abort);
							reject(err);
						},
					}
				: undefined,
		);
		signal.addEventListener("abort", abort, { once: true });
	});
}

/** Inject settings without importing stores/server code. Invalid getters leave the previous configuration intact. */
export function configureWorkerRequestAdmission(getLimit: () => number): void {
	const limit = validLimit(getLimit());
	const state = pool();
	state.getLimit = getLimit;
	state.limit = limit;
	evictRevokedWaiters(state);
	drain(state);
}
/** Increase drains immediately; decrease never cancels work already admitted.
 *  Queued waiters whose policy was revoked are evicted before draining permits. */
export function refreshWorkerRequestAdmission(): void {
	const state = pool();
	const limit = validLimit(state.getLimit());
	state.limit = limit;
	evictRevokedWaiters(state);
	drain(state);
}
/** Re-check all queued background waiters against current policy without changing concurrency. */
export function recheckQueuedWorkerRequests(): void {
	evictRevokedWaiters(pool());
}

type StreamArgs = Parameters<StreamFunction>;
type Terminal = Extract<AssistantMessageEvent, { type: "done" | "error" }>;
type Continuation = { message: AssistantMessage; handoff: (owner: AbortSignal) => (() => void) | undefined };
const CONTINUATIONS_KEY = Symbol.for("lh.worker-request-admission.continuations.v1");
const continuationGlobal = globalThis as typeof globalThis & { [CONTINUATIONS_KEY]?: WeakMap<AbortSignal, { offer?: Continuation }> };
const continuations = continuationGlobal[CONTINUATIONS_KEY] ??= new WeakMap();

/** The native Claude adapter offers a real, parked tool continuation. Key it
 * by the internal request signal so it survives Pi's lazy stream forwarding;
 * no provider ID, stop reason alone, or transcript field grants a handoff. */
export function offerWorkerContinuation(signal: AbortSignal | undefined, offer: Continuation): void {
	const request = signal && continuations.get(signal);
	if (request) request.offer = offer;
}

/** One pull-through consumer, no copied event queue. Native producers retain
 * their own buffering; result-only callers drain and discard rather than retain.
 * Source result observation is independent of downstream iteration, so a paused
 * consumer cannot retain a completed model-request permit. */
class WorkerRequestStream extends AssistantMessageEventStream {
	private source?: AssistantMessageEventStream;
	private iterator?: AsyncIterator<AssistantMessageEvent>;
	private partial?: AssistantMessage;
	private final?: AssistantMessage;
	private syntheticTerminal?: Terminal;
	private invoked = false;
	private constructing = false;
	private claimed = false;
	private deliveredContinuation = false;
	private retireContinuation?: () => void;
	private cancelAdmission?: () => void;
	private readonly controller = new AbortController();
	private readonly ready: Promise<void>;
	private resolveReady!: () => void;
	private readonly signal?: AbortSignal;
	private readonly onAbort = () => this.cancel();

	constructor(
		private readonly streamFn: StreamFunction,
		private readonly args: StreamArgs,
		private readonly owner?: AbortSignal,
		private readonly beforeAdmit?: () => void | Promise<void>,
	) {
		super();
		const attachedGuard = (streamFn as StreamFunction & { [WORKER_BEFORE_ADMIT_KEY]?: () => void })[WORKER_BEFORE_ADMIT_KEY];
		const runSyncGuard = attachedGuard || beforeAdmit
			? () => {
					attachedGuard?.();
					if (beforeAdmit) {
						const r = beforeAdmit();
						if (r && typeof (r as Promise<void>).catch === "function") {
							void (r as Promise<void>).catch(() => {});
						}
					}
				}
			: undefined;
		this.ready = new Promise((resolve) => { this.resolveReady = resolve; });
		this.signal = args[2]?.signal;
		this.signal?.addEventListener("abort", this.onAbort, { once: true });
		if (this.signal?.aborted) this.cancel();
		else this.cancelAdmission = acquire(
			pool(),
			(release) => {
				if (this.final) { release(); return; }
				// acquire's cancellation function owns this same idempotent release.
				void this.start();
			},
			runSyncGuard
				? {
						checkRevoked: runSyncGuard,
						reject: (error) => {
							if (!this.final) this.finish(this.failure(false, error), true);
							this.resolveReady();
						},
					}
				: undefined,
		);
	}

	private failure(aborted: boolean, error?: unknown): AssistantMessage {
		const model = this.args[0];
		const message: AssistantMessage = {
			...(this.partial ?? { role: "assistant", api: model.api, provider: model.provider, model: model.id,
				content: [], timestamp: Date.now(), usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }),
			stopReason: aborted ? "aborted" : "error",
			errorMessage: aborted ? "Worker model request cancelled" : error instanceof Error ? error.message : "Worker model request failed or ended without a terminal response",
		};
		// Invocation is not proof of billing, but neither is a failed invocation
		// proof of NO dispatch. Preserve native usage/identity whenever available.
		if (!this.invoked) markUnadmittedUsage(message.usage);
		return message;
	}
	private finish(message: AssistantMessage, synthetic = false): void {
		if (this.final) return;
		this.final = message;
		if (synthetic) this.syntheticTerminal = { type: "error", reason: message.stopReason === "aborted" ? "aborted" : "error", error: message };
		const signal = this.controller.signal;
		const offer = continuations.get(signal)?.offer;
		if (message.stopReason === "toolUse" && offer?.message === message && this.owner && !this.owner.aborted && !signal.aborted && !this.signal?.aborted) {
			this.retireContinuation = offer.handoff(this.owner);
		}
		continuations.delete(signal);
		this.signal?.removeEventListener("abort", this.onAbort);
		this.cancelAdmission?.();
		// Release BEFORE resolving result or yielding any terminal to Agent/tools.
		super.end(message);
	}
	private stopSource(): void {
		this.controller.abort();
		// Signal/end are the native cancellation contract: wake SDK waits and
		// discard subsequent pushes. Our own waits are bounded independently;
		// an uncooperative custom provider's actual network cannot be forced shut.
		try { this.source?.end(this.final); } catch { /* cancellation is best effort */ }
		try { void Promise.resolve(this.iterator?.return?.()).catch(() => {}); } catch { /* likewise */ }
	}
	private cancel(): void {
		if (this.constructing && !this.final) {
			// A synchronous factory can abort its caller before returning the
			// source. Deliver abort now, but observe that returned source's native
			// result before scheduling synthetic cancellation below.
			this.controller.abort();
			return;
		}
		const complete = () => {
			if (!this.final) this.finish(this.failure(true), true);
			this.stopSource();
			this.resolveReady();
		};
		if (this.source && !this.final) {
			// Give a native abort handler's synchronously supplied terminal/result
			// first refusal, preserving its actual usage rather than replacing it.
			this.controller.abort();
			queueMicrotask(complete);
		} else complete();
	}
	private async start(): Promise<void> {
		try {
			if (this.final) return;
			const attachedGuard = (this.streamFn as StreamFunction & { [WORKER_BEFORE_ADMIT_KEY]?: () => void })[WORKER_BEFORE_ADMIT_KEY];
			attachedGuard?.();
			await this.beforeAdmit?.();
			if (this.final || this.signal?.aborted || this.controller.signal.aborted) {
				if (!this.final) this.finish(this.failure(true), true);
				return;
			}
			this.invoked = true;
			const [model, context, options] = this.args;
			if (this.owner) continuations.set(this.controller.signal, {});
			// Runtime thenables are tolerated for faulty/custom setup, even though
			// the native StreamFunction contract itself returns synchronously.
			let source: AssistantMessageEventStream;
			this.constructing = true;
			try { source = this.streamFn(model, context, { ...options, signal: this.controller.signal }); }
			finally { this.constructing = false; }
			const pendingSetup = typeof (source as unknown as { then?: unknown })?.then === "function";
			// Runtime async setup is not the native contract. It may never settle;
			// do not defer cancellation while waiting for an unavailable source.
			if (pendingSetup && this.controller.signal.aborted) this.cancel();
			this.source = pendingSetup ? await source : source;
			if (this.final) { this.stopSource(); return; }
			// PluginStream.result() starts a competing drain unless its iterator
			// is claimed FIRST. Native SDK result() itself is passive.
			this.iterator = this.source[Symbol.asyncIterator]();
			void Promise.resolve(this.source.result()).then(
				(message) => this.finish(message),
				(error: unknown) => { this.finish(this.failure(false, error), true); this.stopSource(); },
			).catch(() => {});
			if (this.controller.signal.aborted) this.cancel();
		} catch (error) {
			this.finish(this.failure(this.controller.signal.aborted, error), true);
			this.stopSource();
		} finally { this.resolveReady(); }
	}
	private async next(): Promise<IteratorResult<AssistantMessageEvent>> {
		const signal = this.controller.signal;
		const aborted = () => new DOMException("Worker model request cancelled", "AbortError");
		if (signal.aborted) throw aborted();
		let onAbort!: () => void;
		const cancelled = new Promise<never>((_resolve, reject) => {
			onAbort = () => reject(aborted());
			signal.addEventListener("abort", onAbort, { once: true });
		});
		try {
			// Race attaches rejection handlers to the source next() even if it
			// settles after cancellation. No extra consumer or buffered history.
			return await Promise.race([this.iterator!.next(), cancelled]);
		} finally { signal.removeEventListener("abort", onAbort); }
	}
	private async *events(): AsyncGenerator<AssistantMessageEvent> {
		let terminal = false;
		try {
			await this.ready;
			if (!this.iterator) {
				terminal = true;
				if (this.syntheticTerminal) yield this.syntheticTerminal;
				return;
			}
			while (true) {
				const next = await this.next();
				if (next.done) break;
				const event = next.value;
				if ("partial" in event) this.partial = event.partial;
				if (event.type === "done" || event.type === "error") {
					this.finish(event.type === "done" ? event.message : event.error);
					this.deliveredContinuation = event.type === "done" && event.message === this.final && !!this.retireContinuation;
					terminal = true;
				}
				yield event;
				if (terminal) return;
			}
			// end(message) is a valid native result-only completion. end() without
			// a message strands native result(), so never await it at this seam.
			if (!this.final) this.finish(this.failure(false), true);
			terminal = true;
			if (this.syntheticTerminal) yield this.syntheticTerminal;
		} catch (error) {
			if (!this.final) this.finish(this.failure(this.controller.signal.aborted, error), true);
			terminal = true;
			if (this.syntheticTerminal) yield this.syntheticTerminal;
			else if (this.final?.stopReason === "error" || this.final?.stopReason === "aborted") {
				// A native abort result can win before bounded next() unwinds.
				// Retain that actual message/usage rather than fabricating a failure.
				yield { type: "error", reason: this.final.stopReason, error: this.final };
			}
		} finally {
			if (!this.deliveredContinuation) this.retireContinuation?.();
			if (!terminal) this.cancel();
			else this.stopSource();
		}
	}
	override [Symbol.asyncIterator](): AsyncGenerator<AssistantMessageEvent> {
		if (this.claimed) throw new Error("Worker request streams support one consumer");
		this.claimed = true;
		const iterator = this.events();
		// An unstarted async generator's return() skips its finally block. Also
		// cancel BEFORE a pending next(), rather than queuing return behind it.
		const originalReturn = iterator.return.bind(iterator);
		iterator.return = (value) => {
			// Pi returns from for-await after consuming a done event. An early
			// return instead abandons a continuation not yet seen by the caller.
			if (!this.deliveredContinuation) this.retireContinuation?.();
			this.cancel();
			return originalReturn(value);
		};
		return iterator;
	}
	// Existing PluginStream cancellation closes its source via end(message).
	// Treat that public SDK seam as ownership cleanup too, not just resolution.
	override end(message?: AssistantMessage): void {
		if (!this.final) this.finish(message ?? this.failure(true), message === undefined);
		this.retireContinuation?.();
		this.stopSource();
		this.resolveReady();
	}
	override result(): Promise<AssistantMessage> {
		if (!this.claimed) void (async () => {
			for await (const _event of this) { /* bounded: discard, never retain */ }
		})().catch(() => {});
		return super.result();
	}
}

/** Idempotent across duplicated Next modules, with explicit shared metadata. */
export function workerRequestStream(
	streamFn: StreamFunction,
	owner?: AbortSignal,
	beforeAdmit?: () => void | Promise<void>,
): StreamFunction {
	if ((streamFn as StreamFunction & { [WRAPPED_KEY]?: boolean })[WRAPPED_KEY]) return streamFn;
	const wrapped: StreamFunction = (...args) => new WorkerRequestStream(streamFn, args, owner, beforeAdmit);
	Object.defineProperty(wrapped, WRAPPED_KEY, { value: true });
	return wrapped;
}

/** One owner per background run, not per admitted model request. Closing the
 * scope also retires a parked child when the job exits on a tool turn. */
export function createWorkerRequestScope(
	streamFn: StreamFunction,
	signal?: AbortSignal,
	beforeAdmit?: () => void | Promise<void>,
) {
	const scope = new AbortController();
	const owner = signal ? AbortSignal.any([signal, scope.signal]) : scope.signal;
	return { streamFn: workerRequestStream(streamFn, owner, beforeAdmit), close: () => scope.abort() };
}

export interface NativeAcpReservation {
	release: () => void;
	commit: (outcome: "ok" | "error" | "aborted", usage?: Usage, actualModel?: string) => void;
}

export interface NativeAcpPolicyHooks {
	acquireRequest: (signal: AbortSignal) => Promise<() => void>;
	onPromptDispatched: () => void;
	onUsage: (usage: Usage, actualModel?: string) => void;
	onAssistantMessageEnd: (message: AssistantMessage) => void;
	finish: (fallbackOutcome?: "ok" | "error" | "aborted") => void;
}

/** Shared C05 admission, atomic reservation, and terminal-outcome accounting
 *  hooks for ALL native Antigravity ACP background workers (runSubagent,
 *  pdf-reader, visual-maker). Keeps the reservation alive across pool-permit
 *  release until terminal message_end or final cleanup so admitted aborts and
 *  usage-free responses never escape accounting and usage is never prematurely
 *  committed as "ok" before terminal outcome is confirmed. */
export function createNativeAcpPolicyHooks(
	engine: { model: { provider: string; id: string }; streamFn: StreamFunction },
	opts: {
		bypassWorkerRequestAdmission?: boolean;
		beforeRequest?: () => void | Promise<void>;
		onUsage?: (usage: Usage, actualModel?: string) => void;
	} = {},
): NativeAcpPolicyHooks {
	const attachedBeforeAdmit = (
		engine.streamFn as StreamFunction & { [WORKER_BEFORE_ADMIT_KEY]?: () => void }
	)[WORKER_BEFORE_ADMIT_KEY];
	const attachedRecordUsage = (
		engine.streamFn as StreamFunction & {
			[WORKER_RECORD_USAGE_KEY]?: (
				usage: Usage,
				actualModel?: string,
				outcome?: "ok" | "error" | "aborted",
			) => void;
		}
	)[WORKER_RECORD_USAGE_KEY];
	const attachedReserveNative = (
		engine.streamFn as StreamFunction & {
			[WORKER_RESERVE_NATIVE_KEY]?: () => NativeAcpReservation;
		}
	)[WORKER_RESERVE_NATIVE_KEY];

	const checkBeforeAdmit = () => {
		attachedBeforeAdmit?.();
		return opts.beforeRequest?.();
	};

	const fallbackModelKey = `${engine.model.provider}:${engine.model.id}`;
	let pendingReservation: NativeAcpReservation | undefined;
	let unaccountedDispatches = 0;
	let lastReportedUsage: Usage | undefined;
	let lastReportedModel: string | undefined;

	return {
		acquireRequest: async (signal: AbortSignal) => {
			// Settle any lingering reservation from a prior step that finished without message_end
			if (pendingReservation) {
				const stale = pendingReservation;
				const wasDispatched = unaccountedDispatches > 0;
				const staleUsage = lastReportedUsage;
				const staleModel = lastReportedModel;
				pendingReservation = undefined;
				unaccountedDispatches = Math.max(0, unaccountedDispatches - (wasDispatched ? 1 : 0));
				lastReportedUsage = undefined;
				lastReportedModel = undefined;
				if (wasDispatched || (staleUsage && usageWasAdmitted(staleUsage))) {
					stale.commit("ok", staleUsage, staleModel ?? fallbackModelKey);
				} else {
					stale.release();
				}
			}
			const releasePool = opts.bypassWorkerRequestAdmission
				? undefined
				: await acquireNativeWorkerRequest(signal, checkBeforeAdmit);
			let reservation: NativeAcpReservation | undefined;
			try {
				if (opts.bypassWorkerRequestAdmission) await checkBeforeAdmit();
				reservation = attachedReserveNative?.();
			} catch (err) {
				releasePool?.();
				throw err;
			}
			pendingReservation = reservation;
			unaccountedDispatches = 0;
			lastReportedUsage = undefined;
			lastReportedModel = undefined;
			let poolReleased = false;
			return () => {
				if (poolReleased) return;
				poolReleased = true;
				// Release ONLY the concurrency pool permit here; reservation settlement
				// happens deterministically in onAssistantMessageEnd / finish().
				releasePool?.();
			};
		},
		onPromptDispatched: () => {
			unaccountedDispatches += 1;
		},
		onUsage: (usage: Usage, actualModel?: string) => {
			lastReportedUsage = usage;
			lastReportedModel = actualModel ?? fallbackModelKey;
			opts.onUsage?.(usage, lastReportedModel);
		},
		onAssistantMessageEnd: (message: AssistantMessage) => {
			const res = pendingReservation;
			const hasUnaccountedDispatch = unaccountedDispatches > 0;
			const reported = lastReportedUsage;
			const reportedModel = lastReportedModel;
			pendingReservation = undefined;
			lastReportedUsage = undefined;
			lastReportedModel = undefined;

			const actualModel = reportedModel ?? `${message.provider}:${message.model}`;
			const outcome: "ok" | "error" | "aborted" =
				message.stopReason === "aborted"
					? "aborted"
					: message.stopReason === "error"
						? "error"
						: "ok";
			if (res) {
				const admitted =
					hasUnaccountedDispatch ||
					usageWasAdmitted(message.usage) ||
					(reported !== undefined && usageWasAdmitted(reported));
				if (hasUnaccountedDispatch) unaccountedDispatches -= 1;
				if (!admitted) res.release();
				else res.commit(outcome, reported ?? message.usage, actualModel);
			} else if (hasUnaccountedDispatch) {
				// Only record a reservation-less message_end when a genuine new wire dispatch
				// (e.g. a steered prompt) occurred since the previous settlement — never double-count
				// a post-toolUse abort termination for an already-settled dispatch.
				unaccountedDispatches -= 1;
				attachedRecordUsage?.(reported ?? message.usage, actualModel, outcome);
			}
		},
		finish: (fallbackOutcome: "ok" | "error" | "aborted" = "error") => {
			const res = pendingReservation;
			const hasUnaccountedDispatch = unaccountedDispatches > 0;
			const reported = lastReportedUsage;
			const reportedModel = lastReportedModel;
			pendingReservation = undefined;
			unaccountedDispatches = 0;
			lastReportedUsage = undefined;
			lastReportedModel = undefined;
			if (!res) return;
			if (hasUnaccountedDispatch || (reported !== undefined && usageWasAdmitted(reported))) {
				res.commit(fallbackOutcome, reported, reportedModel ?? fallbackModelKey);
			} else {
				res.release();
			}
		},
	};
}
