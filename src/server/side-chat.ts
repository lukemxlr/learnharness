/** Combined side-question service: #487's durable, server-owned lifecycle
 * behind #451's floating companion. One thread per explanation/check segment.
 * Every main request captures new raw activity across all threads. Delivery
 * is append-only; a live helper never delays the teacher. */
import { createHash, randomUUID } from "node:crypto";
import { canSendSideThread, sideSafeHistory, sideThreadForModel, sourceCutoff } from "./side-source-access.ts";
import { PATHS } from "../../config.ts";
import { emit } from "../core/events.ts";
import {
	beginLongRunningProfileOperation,
	endLongRunningProfileOperation,
	ProfileExclusiveLockError,
	ProfileNotBootstrappedError,
	ProfileQuarantinedError,
} from "../store/sqlite/profile-lock.ts";
import type { ChatRecord, SideChatMessage, SideChatThread } from "../core/contracts.ts";
import type { ChatStore } from "../core/ports.ts";
import { failedOutputCallIds, newMessageId, userFacingTextOf } from "../core/native-messages.ts";
import {
	newSideQuestion, newSideThread, sideSegmentId, sideChatLessonDocument,
	sideChatModelTurns, sideThreadAwaitsAnswer, type SideAskInput,
} from "../core/side-chat.ts";
import { collectCitations } from "../core/citations.ts";
import { COMPACTION_RESERVE_TOKENS } from "../core/compaction.ts";
import { resolveSideQuestionSpec } from "../core/settings-resolution.ts";
import { modelsNotConfigured, providerKeyMissing as providerKeyMissingEnvelope } from "../core/settings.ts";
import { piEngineForSpec, type PiEngine } from "../agent/models.ts";
import { isSubscriptionProvider } from "../agent/subscription-connections.ts";
import { ANTIGRAVITY_PROVIDER } from "../core/contracts/antigravity.ts";
import { usageWasAdmitted } from "../agent/subscription-request-cycle.ts";
import { composeSideChatInstructions, nativeSideLessonHandoff, sideNativeMessages, streamSideAnswer } from "../agent/side-chat.ts";
import { closeLiveAcpSession, commitLiveAcpSession, verifyAcpResumePrefix, type RunAcpBinary } from "../agent/antigravity/acp-agent.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { projectNativePoseMessages } from "./antigravity-pose.ts";
import { providerKeyPresent } from "./keys.ts";
import { refreshConnectionCatalog } from "./model-catalog.ts";
import { awaitCompaction } from "./compaction.ts";
import { resolveStreamKeepaliveMs } from "./stream-keepalive.ts";

export type SideStreamEvent =
	| { type: "thread"; thread: SideChatThread }
	| { type: "text"; text: string }
	| { type: "ping" }
	| { type: "done"; thread: SideChatThread }
	| { type: "error"; error: string };
type SideEngine = PiEngine & { sideUsageAdmitted?: () => boolean };
type CachedSideEngine = SideEngine | "metadata-unavailable" | null;

export interface SideChatDeps {
	chatStore: ChatStore;
	engineFor: (record: ChatRecord) => Promise<SideEngine | Response>;
	/** Pure cached resolution for read projections; never probes a provider. */
	cachedEngineFor?: (record: ChatRecord) => CachedSideEngine;
	instructions: () => string;
	beforeAsk?: (chatId: string) => Promise<void>;
	heartbeatMs?: number;
	profileDir?: string;
	/** Host-only offline transport fixture. */
	runAcp?: RunAcpBinary;
}
interface SideRun {
	controller: AbortController;
	text: string;
	answerId: string;
	model: string;
	updatedAt: string;
	operationId?: string;
	listeners: Set<(event: SideStreamEvent) => void>;
	settled: Promise<void>;
}
export interface SideChatService {
	imageSupport(chatId: string): Promise<boolean | null>;
	list(chatId: string): { threads: SideChatThread[]; answering: Record<string, string> } | null;
	projectThreads(record: ChatRecord): SideChatThread[];
	ask(chatId: string, input: SideAskInput): Promise<Response>;
	watch(chatId: string, threadId: string): Response;
	/** Canonical delivery snapshot, including current streamed text. Never
	 * includes UI-only continuation availability: the caller publishes raw
	 * answer status and new deltas into the main transcript/model context. */
	snapshot(chatId: string): SideChatThread[];
	setOpen(chatId: string, threadId: string, open: boolean): SideChatThread | "unknown-chat" | "unknown-thread";
	stop(chatId: string, threadId: string): boolean;
	stopAll(chatId: string): void;
	settled(chatId: string, threadId: string): Promise<void>;
}
const runKey = (chatId: string, threadId: string) => `${chatId}\u0000${threadId}`;
const encoder = new TextEncoder();
const NATIVE_SIDE_SETTLEMENT_ERROR = "This Antigravity side answer is saved, but its native continuation is not synchronized.";
const nativeSideOwner = (chatId: string, thread: SideChatThread) => JSON.stringify(["side-thread", chatId, thread.id, thread.createdAt, thread.anchor]);
const sideSettlementOccurrence = (record: ChatRecord, thread: SideChatThread) => createHash("sha256")
	.update(JSON.stringify([record.createdAt, nativeSideOwner(record.id, thread), thread.messages])).digest("hex");
function withNativeSideSettlementError(thread: SideChatThread): SideChatThread {
	return { ...thread, messages: [...thread.messages.slice(0, -1), { ...thread.messages.at(-1)!, error: NATIVE_SIDE_SETTLEMENT_ERROR }] };
}

function cachedNativeSideEngine(record: ChatRecord): CachedSideEngine {
	const spec = resolveSideQuestionSpec(record.settings, stores.settingsStore.readSettings());
	if (spec?.provider !== ANTIGRAVITY_PROVIDER) return null;
	try { return piEngineForSpec(spec); }
	catch { return "metadata-unavailable"; }
}

export function createSideChatService(deps: SideChatDeps): SideChatService {
	const runs = new Map<string, SideRun>();
	const unsavedSettlementErrors = new Map<string, Map<string, string>>();
	const nativeNamespace = randomUUID();
	const announce = (chatId: string) => emit("side-chats-changed", { chatId });
	function read(chatId: string): ChatRecord | null {
		const record = deps.chatStore.getChat(chatId);
		if (!record) unsavedSettlementErrors.delete(chatId);
		return record;
	}
	function clearSettlementError(chatId: string, threadId: string): void {
		const failures = unsavedSettlementErrors.get(chatId);
		if (failures?.delete(threadId) && !failures.size) unsavedSettlementErrors.delete(chatId);
	}
	function projectThreads(record: ChatRecord): SideChatThread[] {
		const threads = record.sideChats ?? [];
		const failures = unsavedSettlementErrors.get(record.id);
		if (!failures) return threads;
		const matched = new Set<string>();
		const projected = threads.map(thread => {
			const occurrence = failures.get(thread.id);
			if (!occurrence || sideSettlementOccurrence(record, thread) !== occurrence) return thread;
			matched.add(thread.id);
			return withNativeSideSettlementError(thread);
		});
		for (const threadId of failures.keys()) if (!matched.has(threadId)) clearSettlementError(record.id, threadId);
		return projected;
	}
	function selectionStillCurrent(record: ChatRecord, engine: SideEngine): boolean {
		if (!deps.cachedEngineFor) return true;
		const selected = deps.cachedEngineFor(record);
		return !!selected && selected !== "metadata-unavailable" && selected.model.provider === ANTIGRAVITY_PROVIDER && selected.model.id === engine.model.id && selected.level === engine.level;
	}
	function saveNativeSideSettlementError(chatId: string, thread: SideChatThread, unavailable: SideChatThread): boolean {
		try {
			deps.chatStore.saveSideAntigravityResume(chatId, thread, deps.chatStore.getSideAntigravityResume(chatId, thread.id), undefined, unavailable.messages);
			return true;
		} catch (error) {
			console.error(`[chat ${chatId}] could not save native side continuation error`, error);
			return false;
		}
	}

	function list(chatId: string) {
		const record = read(chatId);
		if (!record) return null;
		const answering: Record<string, string> = {};
		for (const thread of record.sideChats ?? []) {
			const run = runs.get(runKey(chatId, thread.id));
			if (run) answering[thread.id] = run.text;
		}
		return { threads: projectThreads(record), answering };
	}

	function responseFor(chatId: string, thread: SideChatThread, run?: SideRun): Response {
		let detach = () => {};
		const heartbeatMs = deps.heartbeatMs ?? resolveStreamKeepaliveMs();
		const body = new ReadableStream<Uint8Array>({
			start(stream) {
				let closed = false;
				let heartbeat: ReturnType<typeof setInterval> | undefined;
				const stopHeartbeat = () => {
					if (heartbeat !== undefined) {
						clearInterval(heartbeat);
						heartbeat = undefined;
					}
				};
				const write = (event: SideStreamEvent) => {
					if (!closed) {
						try { stream.enqueue(encoder.encode(`${JSON.stringify(event)}\n`)); }
						catch { closed = true; stopHeartbeat(); }
					}
				};
				const close = () => {
					stopHeartbeat();
					if (closed) return;
					closed = true;
					try { stream.close(); } catch { /* detached view */ }
				};
				const listener = (event: SideStreamEvent) => {
					write(event);
					if (event.type === "done" || event.type === "error") { run?.listeners.delete(listener); close(); }
				};
				write({ type: "thread", thread });
				if (!run) { write({ type: "done", thread }); close(); return; }
				write({ type: "text", text: run.text });
				run.listeners.add(listener);
				detach = () => { closed = true; stopHeartbeat(); run.listeners.delete(listener); };
				if (!closed && heartbeatMs > 0) {
					heartbeat = setInterval(() => {
						if (closed) { stopHeartbeat(); return; }
						write({ type: "ping" });
					}, heartbeatMs);
					(heartbeat as { unref?: () => void }).unref?.();
				}
				void run.settled.then(() => {
					if (closed) return;
					const record = read(chatId);
					const latest = record && projectThreads(record).find((entry) => entry.id === thread.id && entry.createdAt === thread.createdAt && JSON.stringify(entry.anchor) === JSON.stringify(thread.anchor));
					write(latest ? { type: "done", thread: latest } : { type: "error", error: "The session is gone." });
					run.listeners.delete(listener);
					close();
				});
			},
			cancel() { detach(); },
		});
		return new Response(body, { headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" } });
	}

	function watch(chatId: string, threadId: string): Response {
		const record = read(chatId);
		if (!record) return Response.json({ error: "Unknown chat" }, { status: 404 });
		const thread = projectThreads(record).find((entry) => entry.id === threadId);
		return thread ? responseFor(chatId, thread, runs.get(runKey(chatId, threadId))) : Response.json({ error: "Unknown side conversation" }, { status: 404 });
	}

	const profileDir = deps.profileDir ?? (deps.chatStore === stores.chatStore ? PATHS.data : undefined);

	async function ask(chatId: string, input: SideAskInput): Promise<Response> {
		let opToken: symbol | null = null;
		let handedOffToRun = false;
		if (profileDir) {
			try {
				opToken = beginLongRunningProfileOperation(profileDir, "side-chat-ask");
			} catch (err) {
				if (
					err instanceof ProfileExclusiveLockError ||
					err instanceof ProfileQuarantinedError ||
					err instanceof ProfileNotBootstrappedError
				) {
					return Response.json({ error: err.message }, { status: err.status });
				}
				throw err;
			}
		}
		try {
		await deps.beforeAsk?.(chatId);
		const initial = read(chatId);
		if (!initial) return Response.json({ error: "Unknown chat" }, { status: 404 });
		const engine = await deps.engineFor(initial);
		if (engine instanceof Response) return engine;
		// No awaits between reading, deduplicating, saving and registration.
		const record = read(chatId);
		if (!record) return Response.json({ error: "Unknown chat" }, { status: 404 });
		const threads = record.sideChats ?? [];
		const publicThreads = projectThreads(record);
		let target = input.threadId ? threads.find((thread) => thread.id === input.threadId) : undefined;
		if (input.threadId && !target) return Response.json({ error: "Unknown side conversation" }, { status: 404 });
		if (!target && input.anchor) {
			const segment = sideSegmentId(record.messages, input.anchor.messageId);
			if (!segment) return Response.json({ error: "The source is not a teaching segment in this session" }, { status: 400 });
			target = threads.find((thread) => thread.anchor.messageId === segment) ?? newSideThread({
				...input.anchor, messageId: segment, partId: `${segment}-t0`, blockIndex: 0,
				blockText: userFacingTextOf(record.messages.find((message) => message.id === segment && message.role === "assistant")?.content ?? [], failedOutputCallIds(record.messages)).join("\n\n").slice(0, 4_000) || "This teaching segment and its associated question.",
			});
		}
		if (!target) return Response.json({ error: "A teaching segment or threadId is required" }, { status: 400 });
		const cutoff = sourceCutoff(record);
		if (input.quoteCitations) {
			if (input.quoteCitations.length !== input.quotes.length) return Response.json({ error: "Quote sources do not match the passages" }, { status: 400 });
			for (const [index, link] of input.quoteCitations.entries()) {
				const citations = collectCitations(link);
				const citation = citations[0]?.citation;
				const source = citation && record.messages.find((message) => message.id === citation.messageId && message.role === "assistant");
				if (citations.length !== 1 || citations[0]!.source !== link || !citation || citation.chatId !== chatId || citation.text.trim() !== input.quotes[index] || !source || sideSegmentId(record.messages, source.id) !== target.anchor.messageId) {
					return Response.json({ error: "The quoted source is not in this teaching segment" }, { status: 400 });
				}
				if (cutoff && source.timestamp <= cutoff) {
					return Response.json({ error: "The quoted source is no longer shared with this session." }, { status: 403 });
				}
			}
		}
		const publicTarget = publicThreads.find(entry => entry.id === target.id) ?? target;
		const key = runKey(chatId, target.id);
		const active = runs.get(key);
		if (input.requestId && (active?.operationId === input.requestId || target.messages.some((message) => message.id === input.requestId || message.requestId === input.requestId))) {
			return responseFor(chatId, publicTarget, active);
		}
		if (active) return Response.json({ error: "This side conversation is still being answered" }, { status: 409 });

		let thread = target;
		let modelThread = target;
		if (input.retry) {
			const last = publicTarget.messages.at(-1);
			if (last?.role === "assistant" && last.error !== undefined) {
				if (publicTarget !== target) {
					if (!saveNativeSideSettlementError(chatId, target, publicTarget)) return Response.json({ error: "Could not save the previous side answer's failure. Try again when storage is available." }, { status: 503 });
					clearSettlementError(chatId, target.id);
					thread = publicTarget;
				}
				modelThread = { ...thread, messages: thread.messages.slice(0, thread.messages.findLastIndex((message) => message.role === "user") + 1) };
			} else if (!sideThreadAwaitsAnswer(target)) return Response.json({ error: "Nothing to retry" }, { status: 409 });
		} else {
			const question = newSideQuestion(input.text, input.quotes);
			if (input.quoteCitations?.length) question.quoteCitations = [...input.quoteCitations];
			if (input.source) question.source = input.source;
			if (input.image) question.image = input.image;
			if (input.requestId) question.id = input.requestId;
			thread = { ...target, open: true, messages: [...target.messages, question] };
			modelThread = thread;
		}
		// Follow-ups and retries replay earlier quotes too.
		if (!canSendSideThread(modelThread, record)) {
			return Response.json({ error: "The document changed or is no longer shared with this session." }, { status: 403 });
		}
		modelThread = sideThreadForModel(modelThread, record, cutoff);
		const lesson = sideSafeHistory(record, projectNativePoseMessages(record));
		const native = engine.model.provider === ANTIGRAVITY_PROVIDER;
		const supportsImages = !native && engine.model.input?.includes("image");
		if (!supportsImages && modelThread.messages.at(-1)?.image) {
			return Response.json({ error: "This side tutor cannot receive images. Choose a vision model or ask a text question instead." }, { status: 400 });
		}
		const writeOptions = native ? { nativeSettlement: true } : undefined;
		const reference = native ? deps.chatStore.getSideAntigravityResume(chatId, thread.id) : undefined;
		const inputStart = thread.messages.findLastIndex(message => message.role === "user");
		if (native && inputStart < 0) return Response.json({ error: "No side question to answer" }, { status: 409 });
		const turns = native ? [] : sideChatModelTurns(modelThread, sideChatLessonDocument(lesson));
		if (!supportsImages) for (const turn of turns) {
			if (turn.image) { delete turn.image; turn.text += "\n[Earlier image unavailable on this model]"; }
		}
		const working = input.working?.trim();
		const workingContext = working ? `Learner's current working (not submitted):\n${working}` : undefined;
		if (!native && workingContext) turns[turns.length - 1]!.text += `\n\n${workingContext}`;
		const instructions = deps.instructions();
		const estimatedTokens = Math.ceil((instructions.length + turns.reduce((sum, turn) => sum + turn.text.length + (turn.image ? 8192 : 0), 0)) / 4);
		if (engine.model.provider !== ANTIGRAVITY_PROVIDER && engine.model.contextWindow > 0 && estimatedTokens > Math.max(1, engine.model.contextWindow - Math.min(COMPACTION_RESERVE_TOKENS, engine.model.maxTokens))) {
			return Response.json({ error: "This side conversation and lesson exceed the selected model's context window. Select a model with a larger context window." }, { status: 400 });
		}
		const stored = deps.chatStore.updateSideChats(chatId, (current) => current.some((entry) => entry.id === thread.id)
			? current.map((entry) => entry.id === thread.id ? thread : entry) : [...current, thread], writeOptions);
		if (!stored) return Response.json({ error: "Unknown chat" }, { status: 404 });
		clearSettlementError(chatId, thread.id);
		const nativeKey = JSON.stringify(["side-thread", nativeNamespace, chatId, thread.id]);
		const owner = nativeSideOwner(chatId, thread);
		// Native sessions also remember the original lesson outside the side transcript.
		const nativeOwner = cutoff ? JSON.stringify([owner, cutoff]) : owner;
		const nativeHistory = (saved: SideChatThread) => sideNativeMessages(sideThreadForModel(saved, record, cutoff).messages, engine);
		const run: SideRun = {
			controller: new AbortController(), text: "", answerId: newMessageId(), updatedAt: new Date().toISOString(),
			model: `${engine.model.provider}:${engine.model.id}`, operationId: input.requestId,
			listeners: new Set(), settled: Promise.resolve(),
		};
		runs.set(key, run);
		const broadcast = (event: SideStreamEvent) => {
			for (const listener of [...run.listeners]) { try { listener(event); } catch { /* detached view */ } }
		};
		announce(chatId);
		run.settled = (async () => {
			let settledThread: SideChatThread | undefined;
			let nativePublished = false;
			try {
				const result = await streamSideAnswer({ engine, instructions, turns, signal: run.controller.signal, chatId, runId: run.answerId, runAcp: deps.runAcp,
					...(native ? { nativeThread: {
						messages: sideThreadForModel(thread, record, cutoff).messages, answerId: run.answerId,
						options: { chatId: nativeKey, resumeOwner: nativeOwner, resume: reference,
							invalidateResume: () => deps.chatStore.saveSideAntigravityResume(chatId, thread, reference),
							historyHandoff: { inputStart },
							sidePromptContext: { freshLesson: () => nativeSideLessonHandoff(lesson, modelThread, inputStart === 0), after: workingContext },
						},
						prepare: async () => {
							const current = deps.chatStore.getChat(chatId);
							if (!current) throw new Error("The session is gone.");
							if (sourceCutoff(current) !== cutoff) throw new Error("Source access changed. Retry the question.");
							const selected = await deps.engineFor(current);
							if (selected instanceof Response || selected.model.provider !== engine.model.provider || selected.model.id !== engine.model.id || selected.level !== engine.level) throw new Error("Native side model selection changed before dispatch");
						},
					} } : {}),
					onText: (text) => { run.text = text; run.updatedAt = new Date().toISOString(); broadcast({ type: "text", text }); },
				});
				const at = result.nativeAnswerAt ?? new Date().toISOString();
				const answer: SideChatMessage = {
					id: run.answerId, role: "assistant", text: result.text, at, model: run.model, requestId: input.requestId,
					...(result.outcome === "aborted" ? { stopped: true } : {}),
					...(result.outcome === "error" ? { error: result.errorMessage ?? "The model call failed." } : {}),
				};
				deps.chatStore.updateSideChats(chatId, (current) => current.map((entry) => {
					if (entry.id !== thread.id || native && (entry.createdAt !== thread.createdAt || JSON.stringify(entry.anchor) !== JSON.stringify(thread.anchor) || JSON.stringify(entry.messages) !== JSON.stringify(thread.messages))) return entry;
					settledThread = { ...entry, messages: [...entry.messages, answer] };
					return settledThread;
				}), writeOptions);
				if (result.usage && usageWasAdmitted(result.usage) && engine.sideUsageAdmitted?.() !== false) {
					try {
						deps.chatStore.appendTurnUsage(chatId, { id: run.answerId, messageId: answer.id, at, model: run.model, steps: [{
							inputTokens: result.usage.input, outputTokens: result.usage.output, cacheReadTokens: result.usage.cacheRead,
							cacheWriteTokens: result.usage.cacheWrite, cacheWrite1hTokens: result.usage.cacheWrite1h ?? 0,
							reasoningTokens: result.usage.reasoning ?? 0,
						}] }, writeOptions);
					} catch { /* deleted session has no usage destination */ }
				}
				if (native && settledThread && result.outcome === "done") {
					const current = deps.chatStore.getChat(chatId);
					const unchanged = current && selectionStillCurrent(current, engine) && current.createdAt === record.createdAt && JSON.stringify(current.settings) === JSON.stringify(record.settings) && JSON.stringify(current.messages.slice(0, record.messages.length)) === JSON.stringify(record.messages) && !current.messages.slice(record.messages.length).some(message => message.role === "custom" && message.customType === "compaction");
					try {
						const synchronized = unchanged ? commitLiveAcpSession(nativeKey, nativeHistory(settledThread)) : undefined;
						if (synchronized) {
							deps.chatStore.saveSideAntigravityResume(chatId, settledThread, undefined, synchronized);
							const saved = deps.chatStore.getSideAntigravityResume(chatId, settledThread.id);
							nativePublished = verifyAcpResumePrefix({ owner: nativeOwner, reference: saved, messages: nativeHistory(settledThread), modelId: engine.model.id, thinkingLevel: engine.level ?? "off" });
						}
					} catch (error) { console.error(`[chat ${chatId}] could not publish native side reference`, error); }
				}
			} catch (error) {
				console.error(`[chat ${chatId}] side answer failed to save:`, error);
				broadcast({ type: "error", error: "The side answer could not be saved." });
			} finally {
				if (native) await closeLiveAcpSession(nativeKey);
				runs.delete(key);
				const finalParent = native ? read(chatId) : null;
				const current = finalParent?.sideChats?.find(entry => entry.id === thread.id);
				const actualLast = current?.messages.at(-1);
				let terminal = !native ? settledThread : undefined;
				if (finalParent && finalParent.createdAt === record.createdAt && settledThread && current && nativeSideOwner(chatId, current) === owner && actualLast?.id === run.answerId && JSON.stringify(current.messages) === JSON.stringify(settledThread.messages)) {
					terminal = current;
					if (actualLast.error === undefined && !actualLast.stopped && (!nativePublished || !selectionStillCurrent(finalParent, engine) || !verifyAcpResumePrefix({ owner: nativeOwner, reference: deps.chatStore.getSideAntigravityResume(chatId, current.id), messages: nativeHistory(current), modelId: engine.model.id, thinkingLevel: engine.level ?? "off" }))) {
						terminal = withNativeSideSettlementError(current);
						if (!saveNativeSideSettlementError(chatId, current, terminal)) {
							const failures = unsavedSettlementErrors.get(chatId) ?? new Map<string, string>();
							failures.set(current.id, sideSettlementOccurrence(finalParent, current));
							unsavedSettlementErrors.set(chatId, failures);
						}
					}
				}
				announce(chatId);
				emit("record-changed", { chatId });
				if (terminal) broadcast({ type: "done", thread: terminal });
				else if (native) broadcast({ type: "error", error: "The side conversation changed or was removed." });
				run.listeners.clear();
				if (opToken) endLongRunningProfileOperation(opToken, profileDir);
			}
		})();
		handedOffToRun = true;
		return responseFor(chatId, thread, run);
		} finally {
			if (opToken && !handedOffToRun) {
				endLongRunningProfileOperation(opToken, profileDir);
			}
		}
	}

	function snapshot(chatId: string): SideChatThread[] {
		const record = deps.chatStore.getChat(chatId);
		if (!record) return [];
		return (record.sideChats ?? []).filter(thread => canSendSideThread(thread, record)).map((thread) => {
			const run = runs.get(runKey(chatId, thread.id));
			const messages = run ? [...thread.messages, {
				id: run.answerId, role: "assistant" as const, text: run.text, at: run.updatedAt, model: run.model, pending: true,
			}] : [...thread.messages];
			return sideThreadForModel({ ...thread, messages }, record);
		});
	}
	function setOpen(chatId: string, threadId: string, open: boolean) {
		let found: SideChatThread | undefined;
		const stored = deps.chatStore.updateSideChats(chatId, (current) => current.map((thread) => {
			if (thread.id !== threadId) return thread;
			found = { ...thread, open }; return found;
		}));
		if (!stored) {
			unsavedSettlementErrors.delete(chatId);
			return "unknown-chat" as const;
		}
		if (!found) {
			clearSettlementError(chatId, threadId);
			return "unknown-thread" as const;
		}
		const record = unsavedSettlementErrors.has(chatId) ? read(chatId) : null;
		announce(chatId);
		return (record && projectThreads(record).find(thread => thread.id === threadId)) ?? found;
	}
	function stop(chatId: string, threadId: string): boolean {
		const run = runs.get(runKey(chatId, threadId));
		if (!run) return false;
		run.controller.abort(); return true;
	}
	function stopAll(chatId: string): void {
		unsavedSettlementErrors.delete(chatId);
		for (const [key, run] of runs) if (key.startsWith(`${chatId}\u0000`)) run.controller.abort();
	}
	async function imageSupport(chatId: string) {
		const record = read(chatId);
		if (!record) return null;
		const engine = await deps.engineFor(record);
		return engine instanceof Response ? null : engine.model.provider !== ANTIGRAVITY_PROVIDER && !!engine.model.input?.includes("image");
	}

	return { list, imageSupport, projectThreads, ask, watch, snapshot, setOpen, stop, stopAll,
		settled: (chatId, threadId) => runs.get(runKey(chatId, threadId))?.settled ?? Promise.resolve() };
}

async function productionEngineFor(record: ChatRecord): Promise<SideEngine | Response> {
	const spec = resolveSideQuestionSpec(record.settings, stores.settingsStore.readSettings());
	if (!spec) return Response.json(modelsNotConfigured(["strong"]), { status: 503 });
	if (isSubscriptionProvider(spec.provider) || spec.provider === ANTIGRAVITY_PROVIDER) await refreshConnectionCatalog(spec.provider);
	if (!providerKeyPresent(spec.provider)) return Response.json(providerKeyMissingEnvelope(spec.provider, ["strong"]), { status: 503 });
	try {
		let denied = false;
		const engine = piEngineForSpec(spec, false, { captured() {}, beforeDispatch() {}, noDispatch() { denied = true; } },
			() => stores.settingsStore.readSettings()?.models?.strong?.cacheRetention);
		return { ...engine, sideUsageAdmitted: () => !denied };
	} catch { return Response.json({ error: "The selected model is unavailable." }, { status: 503 }); }
}
interface SideChatGlobal { __lhSideChatService?: SideChatService }
export const sideChats: SideChatService = ((globalThis as typeof globalThis & SideChatGlobal).__lhSideChatService ??= createSideChatService({
	chatStore: stores.chatStore, engineFor: productionEngineFor, cachedEngineFor: cachedNativeSideEngine, beforeAsk: awaitCompaction,
	instructions: () => composeSideChatInstructions(effectiveSettings().agent.prompts),
}));
