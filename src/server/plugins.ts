import { browserOnlyMode } from "./desktop-access.ts";
import { isAuthRequired } from "./user-auth.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import { PATHS, GRAPH_FORMAT_FILE, RENDER_SETTINGS_FILE } from "../../config.ts";
import packageJson from "../../package.json";
import { emit, subscribe } from "../core/events.ts";
import { createPluginAgentService } from "../agent/plugin-agents.ts";
import { createPluginWorkerService } from "../agent/plugin-workers.ts";
import { registerJobAbort, unregisterJobAbort } from "../agent/subagents/aborts.ts";
import { createPluginAgentRecordStore } from "../store/plugin-agent-records.ts";
import { createPluginTaskRecordStore, readPluginTaskRecord, recoverPluginTaskRecords } from "../store/plugin-task-records.ts";
import corePluginIds from "../../core-plugins.json";
import { assertGraphFormat } from "../store/graph-format.ts";
import {
	assertProfileReady,
	beginLongRunningProfileOperation,
	endLongRunningProfileOperation,
	getMaintenancePhase,
	isInsideProfileReloadScope,
} from "../store/sqlite/profile-lock.ts";
import { flashcardSource, flashcardWorkerMaterial, readFlashcardFile } from "./flashcard-sources.ts";
import { createPluginLearningData } from "./plugin-learning.ts";
import { createPluginInference } from "./plugin-inference.ts";
import { createPluginBackgroundTool, recoverPluginBackgroundJob } from "./plugin-background-tools.ts";
import { registerPluginWorkerActivity } from "./plugin-worker-activity.ts";
import { deliverJobResult, setPluginJobRecovery } from "./jobs.ts";
import { createPluginHost } from "./plugin-host.ts";
import { createPluginTransport } from "./plugin-transport.ts";
import { createPluginDocumentConverter } from "./plugin-documents.ts";
import type { AgentBuildOptions } from "../agent/teacher-agent.ts";
import { stores } from "./stores.ts";
import { getLearnerMemorySnapshot } from "./learner-memory.ts";
import { isTurnRunning } from "./turn-liveness.ts";
import { compactionInFlight } from "./compaction.ts";
import { sideChats } from "./side-chat.ts";

export const pluginDirectory = path.join(/* turbopackIgnore: true */ PATHS.data, "plugins");
// Explicitly staged by build-server, not discovered by Next's filesystem tracer.
const core = {
	directory: path.join(/* turbopackIgnore: true */ PATHS.root, "core-plugins"),
	dataDirectory: path.join(/* turbopackIgnore: true */ PATHS.data, "core-plugin-data"),
	ids: corePluginIds,
};
const coreData = { directory: core.dataDirectory, ids: core.ids };
type Host = ReturnType<typeof createPluginHost>;
interface Runtime { host: Host; ready: Promise<void> }
interface PluginGlobal { __lhPlugins?: Runtime }

/** Build one plugin runtime. `waitForBeforeInit` (a previous host's dispose promise) is awaited
 * BEFORE recovery/activation so concurrent callers always observe a single fully-initialized host. */
function createRuntime(waitForBeforeInit?: Promise<void>): Runtime {
	const learning = createPluginLearningData({
		directory: PATHS.data, chatStore: stores.chatStore, graphStore: stores.graphStore,
		isBusy: isTurnRunning, isCompacting: compactionInFlight,
		projectSideThreads: sideChats.projectThreads,
		readMetadata(name) {
			assertGraphFormat();
			try { return JSON.parse(fs.readFileSync(name === "format.json" ? GRAPH_FORMAT_FILE : RENDER_SETTINGS_FILE, "utf8")); }
			catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
		},
	});
	const installationErrors: Record<string, string> = Object.create(null);
	const host = createPluginHost({
		directory: pluginDirectory, core, appVersion: packageJson.version, installationErrors,
		safeMode: process.env.LH_PLUGIN_SAFE_MODE === "1",
		// The process-global runtime owns one admission slot across all plugins
		// and every separately compiled Next route module.
		convertDocument: createPluginDocumentConverter().convert,
		createServices({ manifest, dataDirectory, signal }) {
			const inference = createPluginInference({ signal, dataDirectory });
			const agents = createPluginAgentService({
				store: createPluginAgentRecordStore(path.join(/* turbopackIgnore: true */ dataDirectory, "agents")),
				engineFor: inference.engineFor, onUsage: inference.onUsage, signal,
				onChange: () => { if (!signal.aborted) emit("plugin-message", { pluginId: manifest.id, topic: "agents-changed" }); },
			});
			const workerActivity = registerPluginWorkerActivity({
				pluginId: manifest.id, pluginName: manifest.name, signal,
				cancel: taskId => workers.cancel(taskId),
			});
			const workers = createPluginWorkerService({
				store: createPluginTaskRecordStore(path.join(/* turbopackIgnore: true */ dataDirectory, "tasks")),
				engineFor: inference.engineFor, onUsage: inference.onUsage, signal,
				onChange: workerActivity,
				...(manifest.id === "flashcards" ? { materialFor: flashcardWorkerMaterial } : {}),
			});
			const requireLive = () => {
				if (signal.aborted) {
					throw new Error(`Plugin "${manifest.id}" is no longer active.`);
				}
			};
			return { learning, inference: inference.inference, agents, workers,
				...(manifest.id === "flashcards" ? { flashcardSource, readFlashcardFile } : {}),
				sessions: {
					create(input) {
						requireLive();
						const created = stores.chatStore.createChat(
							input.title,
							input.kind === "practice" ? "practice" : undefined,
							input.learningContext,
						);
						const strong = stores.settingsStore.readSettings()?.models?.strong;
						if (strong?.model) {
							stores.chatStore.saveSettings(created.id, {
								model: { provider: strong.model.provider, id: strong.model.id },
								thinkingLevel: strong.thinkingLevel,
							});
						}
						return { id: created.id, title: created.title };
					},
				},
				learnerMemory: {
					snapshot: () => {
						requireLive();
						return getLearnerMemorySnapshot();
					},
				},
				createBackgroundTool(context, definition) {
					return createPluginBackgroundTool({
						pluginId: manifest.id, context, definition, workers, signal, jobStore: stores.jobStore,
						deliver: deliverJobResult, isActive: () => !signal.aborted,
						registerAbort: registerJobAbort, unregisterAbort: unregisterJobAbort,
					});
				},
			};
		},
		subscribeEvents: subscribe,
		onChange: () => { if (getMaintenancePhase(PATHS.data) !== "reloading") emit("plugins-changed", {}); },
		onNotification: (notification) => emit("plugin-message", notification),
	});
	// Defer recovery/activation until the process-wide holder is published.
	const ready = (async () => {
		if (waitForBeforeInit) {
			try {
				await waitForBeforeInit;
			} catch {
				/* best-effort: previous host dispose already swallowed its own errors */
			}
		}
		setPluginJobRecovery(job => recoverPluginBackgroundJob(job, {
			jobStore: stores.jobStore, deliver: deliverJobResult,
			readTask: (pluginId, taskId, requestId) => readPluginTaskRecord(pluginDirectory, pluginId, taskId, requestId, coreData),
			registerAbort: registerJobAbort, unregisterAbort: unregisterJobAbort,
		}));
		// Exclusive bootstrap sweep, including disabled packages whose services
		// will not construct. Read-only job recovery never activates plugin code.
		for (const [id, error] of Object.entries(recoverPluginTaskRecords(pluginDirectory, coreData))) {
			installationErrors[id] = `Task recovery failed: ${error}`;
		}
		await host.initialize();
	})();
	return { host, ready };
}

/** Single composition for every Next entry. Importing this module does not load
 * plugin code or touch plugin storage; instrumentation (or a route) initializes it. */
function runtime(): Runtime {
	// Fail closed BEFORE constructing any host, recovering tasks, or creating `plugins/`
	// when the profile failed boot, is locked, quarantined, or uninitialized.
	assertProfileReady(PATHS.data);
	const global = globalThis as typeof globalThis & PluginGlobal;
	if (global.__lhPlugins) return global.__lhPlugins;
	// Cold initialization performs task recovery and activates plugins on disk:
	// reject synchronously during `draining`/`exclusive`/`reloading` (409) BEFORE
	// constructing a host or mutating task records, and track cold init as Class A
	// until `ready` settles (unless running inside restore's internal reload scope).
	const opToken = isInsideProfileReloadScope(PATHS.data)
		? null
		: beginLongRunningProfileOperation(PATHS.data, "plugin-runtime-init");
	let next: Runtime;
	try {
		next = createRuntime();
	} catch (err) {
		if (opToken) endLongRunningProfileOperation(opToken, PATHS.data);
		throw err;
	}
	global.__lhPlugins = next;
	next.ready.then(
		() => {
			if (opToken) endLongRunningProfileOperation(opToken, PATHS.data);
		},
		() => {
			if (opToken) endLongRunningProfileOperation(opToken, PATHS.data);
			if (global.__lhPlugins === next) global.__lhPlugins = undefined;
		},
	);
	return next;
}

export async function initializePlugins(): Promise<void> { await runtime().ready; }
/**
 * Atomically replace the active plugin runtime after an on-disk backup restore or migration.
 *
 * The holder is swapped synchronously to the next runtime BEFORE awaiting the old host's
 * dispose, so every concurrent `getPluginHost()` caller awaits the same single new host and
 * no duplicate hosts are created.
 */
export async function reloadPluginsAfterDataChange(): Promise<void> {
	const global = globalThis as typeof globalThis & PluginGlobal;
	const current = global.__lhPlugins;
	if (!current) return;
	const disposePrevious = (async () => {
		try {
			await current.ready.catch(() => {});
			await current.host.dispose();
		} catch {
			/* best-effort dispose before re-initializing from disk */
		}
	})();
	const next = createRuntime(disposePrevious);
	global.__lhPlugins = next;
	try {
		await next.ready;
	} catch (err) {
		if (global.__lhPlugins === next) global.__lhPlugins = undefined;
		throw err;
	}
}
export async function getPluginHost(): Promise<Host> {
	const { host, ready } = runtime();
	await ready;
	return host;
}
/** Await startup once; actual factories run synchronously during per-turn Agent construction. */
export async function getPluginAgentContributions(): Promise<NonNullable<AgentBuildOptions["pluginContributions"]>> {
	return (await getPluginHost()).agentContributions;
}
/** Await startup before reading canonical truth; the returned resolver itself is synchronous. */
export async function getPluginQuestionTypeResolver(): Promise<Host["resolveQuestionType"]> {
	return (await getPluginHost()).resolveQuestionType;
}
/** Community catalog is enabled by default on desktop and authenticated web servers.
 * Set LH_COMMUNITY_CATALOG=0 to explicitly disable it. Unauthenticated browser-only servers
 * never expose catalog writes because enabling a plugin runs trusted code on the host. */
export function isCommunityCatalogEnabled(
	env: Readonly<Record<string, string | undefined>> = process.env,
	browserOnly = browserOnlyMode(),
	authRequired = isAuthRequired(),
): boolean {
	return env.LH_COMMUNITY_CATALOG !== "0" && (!browserOnly || authRequired);
}

// Enabling a downloaded plugin runs trusted code on this machine. Never
// expose catalog writes to clients of an unauthenticated network server.
export const pluginTransport = createPluginTransport({
	getHost: getPluginHost, directory: pluginDirectory,
	get allowRollback() { return !browserOnlyMode() || isAuthRequired(); },
	get catalogFetch() {
		return isCommunityCatalogEnabled() ? fetch : undefined;
	},
});
