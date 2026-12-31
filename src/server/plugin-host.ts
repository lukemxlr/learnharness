import { compareCommunityVersions, checksumPattern, repositoryPattern } from "../core/community-catalog.ts";
import { downloadSelectedRelease, type CatalogSelection } from "./community-plugin-catalog.ts";
import { verifyCommunityPluginPackage } from "./community-plugin-package.ts";
import { COMMUNITY_STAGE_PREFIX, catalogTreeDigest, publishCatalogFiles, publishCatalogInstall, removeCatalogFiles, recoverCatalogPublications, retireCatalogRecovery } from "./community-plugin-files.ts";
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import { PLUGIN_ID_PATTERN, parsePluginManifest } from "../core/plugins.ts";
import { validatePluginSchema } from "../core/plugin-validation.ts";
import { createPluginQuestionParameters, preparePluginQuestionType } from "../core/plugin-questions.ts";
import type { PluginQuestionVariant } from "../core/plugin-questions.ts";
import type { NativePluginQuestionDefinition } from "../agent/plugin-question-tools.ts";
import { preparePluginProblemType, createPluginProblemParameters, type NativePluginProblemDefinition } from "../core/plugin-problems.ts";
import type { NativePluginProblemContribution } from "../agent/plugin-problem-tools.ts";
import type { PluginAgentKind, PluginBackendContext, PluginBackendModule, PluginCleanup, PluginFrontendContext, PluginInfo, PluginInference, PluginInstructions, PluginLearningData, PluginManifest, PluginNotification, PluginToolContext, PluginTools } from "../core/plugins.ts";
import type { PluginAgentService } from "../core/plugin-agents.ts";
import type { PluginWorkerService } from "../core/plugin-workers.ts";
import type { ServerEvent } from "../core/events.ts";
import { safePluginDataDirectory } from "../store/plugin-data-paths.ts";
import { writeFileAtomicSync } from "../store/atomic-write.ts";
import {
	assertProfilePathWritable,
	beginLongRunningIfTrackedProfile,
	endLongRunningProfileOperation,
	getMaintenancePhase,
	isInsideProfileReloadScope,
	isProfileExclusiveLocked,
} from "../store/sqlite/profile-lock.ts";

/** Expected host/transport failure. Exceptions thrown by plugin handlers stay ordinary 500 errors. */
export class PluginHostError extends Error {
	constructor(public readonly status: number, message: string) {
		super(message); this.name = "PluginHostError";
		Object.defineProperty(this, Symbol.for("learnharness.plugin-host-error"), { value: true });
	}
}
/** Works across Next module instances holding the same process-global host. */
export function isPluginHostError(error: unknown): error is { status: number; message: string } {
	if (!error || typeof error !== "object") return false;
	try {
		const value = error as Record<string | symbol, unknown>;
		return value[Symbol.for("learnharness.plugin-host-error")] === true &&
			typeof value.message === "string" && typeof value.status === "number" &&
			[400, 404, 409, 413, 500, 503].includes(value.status);
	} catch { return false; }
}

const ACTIVE_PLUGIN_CALLS_KEY = "__lhActivePluginCalls_v1";

/** Process-global registry of in-flight `host.call()` plugin handlers (drain-visible across module instances). */
function activePluginCalls(): Set<symbol> {
	const g = globalThis as Record<string, unknown>;
	let calls = g[ACTIVE_PLUGIN_CALLS_KEY] as Set<symbol> | undefined;
	if (!calls) {
		calls = new Set<symbol>();
		g[ACTIVE_PLUGIN_CALLS_KEY] = calls;
	}
	return calls;
}

/** Whether any plugin handler is currently executing through `host.call()`. */
export function hasActivePluginCalls(): boolean {
	return activePluginCalls().size > 0;
}

export interface PluginHostDependencies {
	directory: string;
	safeMode?: boolean;
	/** App-owned flat built packages and a separate writable data root. */
	core?: { directory: string; dataDirectory: string; ids: readonly string[] };
	appVersion: string;
	createServices(info: { manifest: PluginManifest; directory: string; dataDirectory: string; signal: AbortSignal; cleanup: (fn: PluginCleanup) => void }): {
		learning: PluginLearningData; inference: PluginInference; agents: PluginAgentService; workers: PluginWorkerService;
		createBackgroundTool: PluginBackendContext["createBackgroundTool"];
		sessions?: PluginBackendContext["sessions"];
		learnerMemory?: PluginBackendContext["learnerMemory"];
	};
	/** One process-wide pure converter; no backend services are needed for uploads. */
	convertDocument?: (request: Request, signal: AbortSignal) => ReturnType<PluginFrontendContext["documents"]["toMarkdown"]>;
	onChange?: () => void;
	onNotification?: (notification: PluginNotification) => void;
	subscribeEvents?: (listener: (event: ServerEvent) => void) => () => void;
	/** Startup installation/recovery failures, including failures before a package directory exists. */
	installationErrors?: Record<string, string>;
}
interface Instructions { agents: Set<PluginAgentKind>; text: string }
interface Tools { agents: Set<PluginAgentKind>; create: PluginTools["create"] }
type QuestionDefinition = NativePluginQuestionDefinition;
/** Frozen per-turn provenance, admitted atomically with ordinary package contributions. */
export interface PluginQuestionContribution {
	pluginId: string;
	definition: QuestionDefinition;
	variant: PluginQuestionVariant;
	signal: AbortSignal;
	requireActive(): void;
}
export type PluginQuestionResolution =
	| { status: "available"; definition: QuestionDefinition; signal: AbortSignal; requireActive(): void }
	| { status: "incompatible" }
	| { status: "unavailable" };
export type PluginProblemResolution =
	| { status: "available"; definition: NativePluginProblemDefinition; signal: AbortSignal; requireActive(): void }
	| { status: "incompatible" | "unavailable" };
export interface PluginAgentContributions { instructions: string[]; tools: AgentTool<any>[]; questionTypes?: PluginQuestionContribution[]; problemTypes?: NativePluginProblemContribution[] }
interface Activation {
	controller: AbortController;
	cleanups: PluginCleanup[];
	handlers: Map<string, (input: unknown) => unknown | Promise<unknown>>;
	instructions: Set<Instructions>;
	tools: Set<Tools>;
	questions: Map<string, QuestionDefinition>;
	problems: Map<string, NativePluginProblemDefinition>;
	ready: boolean;
}
interface Package {
	info: PluginInfo;
	observed?: Set<string>;
	rootDirectory: string;
	directory: string;
	files: Map<string, Buffer>;
	activation?: Activation;
	backend?: PluginBackendModule;
	restart?: string;
	blocked?: boolean;
	contributionWarning?: string;
}
interface PreviousBuild { slot: string; tree: string; revision: string; version: string }
interface Install { repository: string; tree: string; revision: string; removed?: boolean; previous?: PreviousBuild }
interface State { version: 1; enabled: Record<string, boolean>; catalog?: Record<string, Install> }
type CatalogChange = (CatalogSelection & { action: "install" }) | (CatalogSelection & { action: "update"; revision: string })
	| { action: "rollback"; id: string; repository: string; revision: string; version: string }
	| { action: "remove"; id: string; repository: string; revision: string };
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);
const exists = (p: string) => { try { fs.lstatSync(p); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return false; throw e; } };
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const operationId = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
// Common native provider subset: no punctuation, leading digit, or >64-char names.
const nativeToolName = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const agentKinds: readonly PluginAgentKind[] = ["prober", "teacher", "practice"];
function targets(agents: PluginAgentKind[]): Set<PluginAgentKind> {
	if (!Array.isArray(agents) || !agents.length || !agents.every(agent => agentKinds.includes(agent))) throw new Error("Plugin contributions require explicit nonempty prober/teacher/practice targets");
	return new Set(agents);
}
const safeSegment = (p: string) => /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(p);

export function readPluginState(filename: string): State {
	if (!exists(filename)) return { version: 1, enabled: Object.create(null) };
	if (!fs.lstatSync(filename).isFile() || fs.lstatSync(filename).isSymbolicLink()) throw new Error("Unsafe plugins-state.json");
	const value: unknown = JSON.parse(fs.readFileSync(/* turbopackIgnore: true */ filename, "utf8"));
	if (!object(value) || value.version !== 1 || !object(value.enabled)) throw new Error("Invalid or unsupported plugins-state.json");
	const enabled: Record<string, boolean> = Object.create(null);
	for (const [id, flag] of Object.entries(value.enabled)) {
		if (!PLUGIN_ID_PATTERN.test(id) || typeof flag !== "boolean") throw new Error("Invalid plugins-state.json enabled entry");
		enabled[id] = flag;
	}
	if (value.catalog === undefined) return { version: 1, enabled };
	if (!object(value.catalog)) throw new Error("Invalid plugin catalog state");
	const catalog: Record<string, Install> = Object.create(null);
	for (const [id, item] of Object.entries(value.catalog)) {
		if (!PLUGIN_ID_PATTERN.test(id) || !object(item) || typeof item.repository !== "string" || !repositoryPattern.test(item.repository)
			|| typeof item.tree !== "string" || !checksumPattern.test(item.tree) || typeof item.revision !== "string" || !checksumPattern.test(item.revision)) {
			throw new Error("Invalid plugin catalog record");
		}
		const previous = item.previous;
		const install: Install = { repository: item.repository, tree: item.tree, revision: item.revision, ...(item.removed === true ? { removed: true } : {}) };
		if (previous !== undefined) {
			if (!object(previous) || typeof previous.slot !== "string" ||
				!/^\.lh-previous-[a-zA-Z0-9]{6}$/.test(previous.slot) ||
				typeof previous.tree !== "string" || !checksumPattern.test(previous.tree) ||
				typeof previous.revision !== "string" || !checksumPattern.test(previous.revision) ||
				typeof previous.version !== "string" || !/^\d+\.\d+\.\d+$/.test(previous.version)) throw new Error("Invalid previous plugin build");
			install.previous = { slot: previous.slot, tree: previous.tree, revision: previous.revision, version: previous.version };
		}
		catalog[id] = install;
	}
	return { version: 1, enabled, catalog };
}
function writeState(filename: string, state: State): void {
	// Atomic write asserts profile writability before it creates the temp file.
	writeFileAtomicSync(filename, JSON.stringify(state), { mode: 0o600 });
}
function regularFile(root: string, relative: string): string {
	const segments = relative.split("/");
	if (!segments.every(safeSegment)) throw new Error("Invalid plugin file path");
	let current = root;
	if (!fs.lstatSync(root).isDirectory() || fs.lstatSync(root).isSymbolicLink()) throw new Error("Unsafe plugin directory");
	const realRoot = fs.realpathSync(/* turbopackIgnore: true */ root);
	for (let i = 0; i < segments.length; i++) {
		current = path.join(current, segments[i]!);
		const stat = fs.lstatSync(current);
		if (stat.isSymbolicLink() || (i === segments.length - 1 ? !stat.isFile() : !stat.isDirectory())) throw new Error("Symlinks and non-files are not plugin assets");
		const real = fs.realpathSync(/* turbopackIgnore: true */ current);
		if (!real.startsWith(realRoot + path.sep)) throw new Error("Plugin file escapes its package");
	}
	return current;
}
function pluginRoot(directory: string): void {
	const stat = fs.lstatSync(directory);
	if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error("Unsafe plugin directory");
}
function snapshot(rootDirectory: string, id: string, appVersion: string, origin: "core" | "community"): Package {
	pluginRoot(rootDirectory);
	const directory = origin === "core" ? rootDirectory : path.join(/* turbopackIgnore: true */ rootDirectory, "dist");
	if (!exists(directory)) throw new Error("Missing plugin build: expected dist/manifest.json. Build the plugin into dist/ or install a built package there.");
	pluginRoot(directory);
	const files = new Map<string, Buffer>();
	const manifestBytes = fs.readFileSync(/* turbopackIgnore: true */ regularFile(directory, "manifest.json"));
	const raw = JSON.parse(manifestBytes.toString("utf8"));
	const manifest = Object.freeze(parsePluginManifest(raw, id, appVersion));
	const labels = (value: unknown): string[] => Array.isArray(value) ? [...new Set(value.slice(0, 32)
		.filter((v): v is string => typeof v === "string" && v.length <= 160 && !!v.trim()))] : [];
	const pluginDependencies = labels(raw.pluginDependencies).filter(name => PLUGIN_ID_PATTERN.test(name));
	const declaredAccess = labels(raw.declaredAccess);
	function collect(relative: string): void {
		for (const name of fs.readdirSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ directory, relative)).sort()) {
			if (!safeSegment(name) || (!relative && name === "data")) continue;
			const file = relative ? `${relative}/${name}` : name;
			const stat = fs.lstatSync(path.join(directory, file));
			if (stat.isSymbolicLink()) throw new Error(`Symlinks are not allowed in plugin package files: ${file}`);
			if (stat.isDirectory()) {
				if (file === "assets" || file.startsWith("assets/")) collect(file);
			} else if (stat.isFile()) files.set(file, fs.readFileSync(/* turbopackIgnore: true */ regularFile(directory, file)));
			else throw new Error(`Invalid plugin file: ${file}`);
		}
	}
	collect("");
	for (const entry of [manifest.main, manifest.backend, manifest.styles]) if (entry && !files.has(entry)) throw new Error(`Missing plugin entry: ${entry}`);
	const hash = createHash("sha256");
	for (const [file, bytes] of files) { hash.update(`${file.length}:${file}:${bytes.length}:`); hash.update(bytes); }
	return { rootDirectory, directory, files, info: { id, origin, manifest, enabled: false, status: "disabled", revision: hash.digest("hex"),
		...(pluginDependencies.length ? { pluginDependencies } : {}), ...(declaredAccess.length ? { declaredAccess } : {}) } };
}
/** Only verified distribution bytes enter a rollback slot. Never copy the plugin's data directory. */
function retainBuild(root: string, install: Install, version: string): PreviousBuild {
	const slot = fs.mkdtempSync(path.join(/* turbopackIgnore: true */ root, ".lh-previous-"));
	const copy = path.join(/* turbopackIgnore: true */ slot, "dist");
	try {
		fs.cpSync(path.join(/* turbopackIgnore: true */ root, "dist"), copy, { recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true });
		if (catalogTreeDigest(copy) !== install.tree) throw new Error("Previous plugin build changed during copying");
		return { slot: path.basename(slot), version, tree: install.tree, revision: install.revision };
	} catch (error) {
		fs.rmSync(/* turbopackIgnore: true */ slot, { recursive: true, force: true });
		throw error;
	}
}

function previousPackage(root: string, id: string, appVersion: string, prior: PreviousBuild) {
	const slot = path.join(/* turbopackIgnore: true */ root, prior.slot);
	pluginRoot(slot);
	const dist = path.join(/* turbopackIgnore: true */ slot, "dist");
	if (catalogTreeDigest(dist) !== prior.tree) throw new PluginHostError(409, "Previous build unavailable or modified");
	const pkg = snapshot(slot, id, appVersion, "community");
	if (pkg.info.revision !== prior.revision || pkg.info.manifest?.version !== prior.version ||
		catalogTreeDigest(dist, pkg.files) !== prior.tree) throw new PluginHostError(409, "Previous plugin build does not match");
	return pkg;
}

function retirePrevious(root: string, prior?: PreviousBuild) {
	if (!prior) return;
	try {
		pluginRoot(root);
		const slot = path.join(/* turbopackIgnore: true */ root, prior.slot);
		pluginRoot(slot);
		const dist = path.join(/* turbopackIgnore: true */ slot, "dist");
		if (catalogTreeDigest(dist) !== prior.tree) return;
		fs.rmSync(/* turbopackIgnore: true */ dist, { recursive: true });
		fs.rmdirSync(/* turbopackIgnore: true */ slot);
	} catch { /* Leave unexpected files untouched. A committed change must not roll back. */ }
}

const mimeTypes: Record<string, string> = {
	".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
	".woff": "font/woff", ".woff2": "font/woff2", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8",
};

// The native CommonJS loader retains modules across host recreation.
const loadedCatalogBuilds = new Map<string, string>();

/** Injectable, trusted-local-code host. Importing this module does no IO. */
export function createPluginHost(deps: PluginHostDependencies) {
	// Installed packages/state are runtime inputs, not build-time dependencies.
	const directory = path.resolve(/* turbopackIgnore: true */ deps.directory);
	const safeMode = deps.safeMode === true;
	const profileDir = path.resolve(/* turbopackIgnore: true */ directory, "..");
	const stateFile = path.resolve(/* turbopackIgnore: true */ directory, "..", "plugins-state.json");
	const core = deps.core ? { ...deps.core, ids: Object.freeze([...deps.core.ids]) } : undefined;
	const coreIds = new Set(core?.ids ?? []);
	if (core && (coreIds.size !== core.ids.length || core.ids.some(id => typeof id !== "string" || !PLUGIN_ID_PATTERN.test(id)))) throw new Error("Invalid core plugin catalog");
	if (core) {
		const code = path.resolve(/* turbopackIgnore: true */ core.directory);
		const data = path.resolve(/* turbopackIgnore: true */ core.dataDirectory);
		const relative = path.relative(code, data);
		if (relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))) throw new Error("Core plugin data must be outside app-owned code");
	}
	const coreData = core ? { directory: core.dataDirectory, ids: core.ids } : undefined;
	let conflicts: { id: string; error: string }[] = [];
	const packages = new Map<string, Package>();
	const questionControllers = new WeakMap<QuestionDefinition, AbortController>();
	const problemControllers = new WeakMap<NativePluginProblemDefinition, AbortController>();
	let initialized = false, disposed = false;
	let serial: Promise<unknown> = Promise.resolve();
	let disposing: Promise<void> | undefined;
	const assertOpen = () => { if (disposed) throw new PluginHostError(503, "Plugin host is disposed"); };
	const change = () => { if (disposed) return; try { deps.onChange?.(); } catch { /* Observers do not own host lifecycle. */ } };
	const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
		const result = serial.then(fn); serial = result.catch(() => {}); return result;
	};
	const get = (id: string) => { const pkg = packages.get(id); if (!pkg) throw new PluginHostError(404, `Unknown plugin: ${id}`); return pkg; };
	const live = (pkg: Package, activation: Activation) => !disposed && pkg.activation === activation && !activation.controller.signal.aborted;
	// Rejects with 503 from the file-writer guard when quarantined/shutting down, and with 409
	// for every maintenance phase (draining/exclusive/reloading) or an active exclusive lock.
	const assertPluginProfileAdmitted = (targetProfileDir: string): void => {
		assertProfilePathWritable(stateFile);
		if (getMaintenancePhase(targetProfileDir) !== "idle" || isProfileExclusiveLocked(targetProfileDir)) {
			throw new PluginHostError(409, "Plugin profile is in maintenance; plugin operations are blocked");
		}
	};

	async function deactivate(pkg: Package): Promise<string[]> {
		const activation = pkg.activation;
		if (!activation) return [];
		pkg.activation = undefined; // Invalidate callbacks BEFORE abort listeners and cleanup run.
		activation.ready = false;
		activation.handlers.clear();
		activation.instructions.clear();
		activation.tools.clear();
		activation.questions.clear();
		activation.problems.clear();
		activation.controller.abort();
		const failures: string[] = [];
		for (const cleanup of activation.cleanups.splice(0).reverse()) {
			try { await cleanup(); } catch (e) { failures.push(errorText(e)); }
		}
		return failures;
	}
	async function activate(pkg: Package): Promise<void> {
		assertOpen();
		if (safeMode && pkg.info.origin === "community") throw new PluginHostError(409, "Community plugins are paused in safe mode");
		if (!pkg.info.manifest || pkg.blocked || pkg.restart) {
			pkg.info.status = "error";
			return;
		}
		const manifest = pkg.info.manifest;
		const activation: Activation = { controller: new AbortController(), cleanups: [], handlers: new Map(), instructions: new Set(), tools: new Set(), questions: new Map(), problems: new Map(), ready: false };
		pkg.activation = activation;
		const requireLive = () => { if (!live(pkg, activation)) throw new Error("Plugin activation is no longer active"); };
		const cleanup = (fn: PluginCleanup) => {
			if (typeof fn !== "function") throw new Error("Plugin cleanup must be a function");
			if (live(pkg, activation)) activation.cleanups.push(fn);
			else { try { Promise.resolve(fn()).catch(() => {}); } catch { /* Late cleanup still gets a chance to release resources. */ } }
		};
		try {
			if (manifest.backend) {
				pluginRoot(pkg.rootDirectory);
				const dataDirectory = safePluginDataDirectory(directory, manifest.id, coreData, true)!;
				const services = deps.createServices({ manifest, directory: pkg.directory, dataDirectory, signal: activation.controller.signal, cleanup });
				cleanup(() => services.agents.dispose());
				cleanup(() => services.workers.dispose());
				const observed = pkg.observed ??= new Set<string>();
				const ctx: PluginBackendContext = {
					manifest, directory: pkg.directory, dataDirectory, signal: activation.controller.signal, cleanup, ...services,
					createBackgroundTool(context, definition) { requireLive(); observed.add("createBackgroundTool"); return services.createBackgroundTool(context, definition); },
					registerInstructions(contribution: PluginInstructions) {
						requireLive();
						observed.add("registerInstructions");
						const agents = targets(contribution?.agents);
						if (typeof contribution.text !== "string" || !contribution.text.trim()) throw new Error("Plugin instructions must contain nonempty text");
						const registered = { agents, text: contribution.text };
						activation.instructions.add(registered);
						return () => { activation.instructions.delete(registered); };
					},
					registerTools(contribution: PluginTools) {
						requireLive();
						observed.add("registerTools");
						const agents = targets(contribution?.agents);
						if (typeof contribution.create !== "function") throw new Error("Plugin tools require a native tool factory");
						const registered = { agents, create: contribution.create.bind(contribution) };
						activation.tools.add(registered);
						return () => { activation.tools.delete(registered); };
					},
					registerQuestionType(definition) {
						requireLive();
						observed.add("registerQuestionType");
						const registered = preparePluginQuestionType(definition);
						if (activation.questions.has(registered.id)) throw new Error(`Duplicate plugin question type: ${registered.id}`);
						const controller = new AbortController();
						questionControllers.set(registered, controller);
						activation.questions.set(registered.id, registered);
						if (activation.ready) change();
						return () => {
							if (activation.questions.get(registered.id) !== registered) return;
							activation.questions.delete(registered.id);
							controller.abort();
							if (activation.ready && live(pkg, activation)) change();
						};
					},
					registerProblemType(definition) {
						requireLive();
						observed.add("registerProblemType");
						const registered = preparePluginProblemType(definition);
						if (activation.problems.has(registered.id)) throw new Error(`Duplicate plugin problem type: ${registered.id}`);
						const controller = new AbortController();
						problemControllers.set(registered, controller);
						activation.problems.set(registered.id, registered);
						if (activation.ready) change();
						return () => {
							if (activation.problems.get(registered.id) !== registered) return;
							activation.problems.delete(registered.id);
							controller.abort();
							if (activation.ready && live(pkg, activation)) change();
						};
					},
					handle(name, handler) {
						requireLive();
						observed.add("handle");
						if (!operationId.test(name) || typeof handler !== "function") throw new Error("Invalid plugin operation id or handler");
						if (activation.handlers.has(name)) throw new Error(`Duplicate plugin operation: ${name}`);
						// Unique token prevents a stale unregister from deleting a replacement.
						const registered = (input: unknown) => handler(input);
						activation.handlers.set(name, registered);
						return () => { if (activation.handlers.get(name) === registered) activation.handlers.delete(name); };
					},
					events: {
						on(listener) {
							requireLive();
							observed.add("events.on");
							if (typeof listener !== "function") throw new Error("Invalid plugin event listener");
							let subscribed = true;
							const unsubscribe = deps.subscribeEvents?.(event => {
								if (!subscribed || !live(pkg, activation)) return;
								try { Promise.resolve(listener(event)).catch(() => {}); } catch { /* Isolate plugin listeners. */ }
							});
							const off = () => { if (subscribed) { subscribed = false; unsubscribe?.(); } };
							cleanup(off); return off;
						},
						emit(topic, data) {
							if (!live(pkg, activation)) return;
							observed.add("events.emit");
							if (!operationId.test(topic)) throw new Error("Invalid plugin notification topic");
							try { deps.onNotification?.({ pluginId: manifest.id, topic, data }); } catch { /* Isolate observers. */ }
						},
					},
				};
				if (!pkg.backend) {
					const entry = regularFile(pkg.directory, manifest.backend);
					// This absolute runtime path is deliberately NOT an import/require in
					// Next's module graph. Ship scripts/plugin-loader.cjs alongside app.
					const sidecar = path.join(process.cwd(), "scripts", "plugin-loader.cjs");
					const nativeRequire = createRequire(sidecar);
					const loader = nativeRequire(sidecar) as { load(filename: string): PluginBackendModule };
					if (pkg.info.repository) {
						const tree = catalogTreeDigest(pkg.directory);
						if (!tree || tree !== readPluginState(stateFile).catalog?.[pkg.info.id]?.tree) throw new Error("Catalog build changed");
						loadedCatalogBuilds.set(pkg.directory, tree);
					}
					pkg.backend = loader.load(entry);
					if (!pkg.backend || typeof pkg.backend.activate !== "function") throw new Error("Plugin backend must export activate(context)");
				}
				const returned = await pkg.backend.activate(ctx);
				if (returned !== undefined) cleanup(returned);
			}
			if (!live(pkg, activation)) { await deactivate(pkg); pkg.info.status = "disabled"; return; }
			activation.ready = true;
			pkg.info.status = "active";
			delete pkg.contributionWarning;
			delete pkg.info.error;
		} catch (e) {
			const failures = await deactivate(pkg);
			pkg.info.status = "error";
			pkg.info.error = [errorText(e), ...failures.map(f => `Cleanup: ${f}`)].join("; ");
		}
	}

	const recoveryErrors: Record<string, string> = Object.create(null);
	const needsRestart = new Set<string>();
	async function discover(state: State): Promise<void> {
		const installationErrors = { ...deps.installationErrors, ...recoveryErrors };
		const failed = (id: string) => Object.hasOwn(installationErrors, id);
		const communityIds = fs.readdirSync(/* turbopackIgnore: true */ directory).filter(id => {
			if (id.startsWith(COMMUNITY_STAGE_PREFIX)) return false;
			const stat = fs.lstatSync(path.join(/* turbopackIgnore: true */ directory, id));
			if (stat.isDirectory() && state.catalog?.[id]?.removed && !exists(path.join(/* turbopackIgnore: true */ directory, id, "dist"))) return false;
			return stat.isDirectory() || stat.isSymbolicLink();
		});
		conflicts = communityIds.filter(id => coreIds.has(id)).sort().map(id => ({ id, error: `Community package ${id} was skipped: this ID is reserved for a Core plugin. Its files were not changed.` }));
		const ids = new Set([...communityIds.filter(id => !coreIds.has(id)), ...coreIds, ...Object.keys(installationErrors)]);
		for (const id of [...ids].sort()) {
			const origin = coreIds.has(id) ? "core" : "community";
			const root = path.join(/* turbopackIgnore: true */ origin === "core" ? core!.directory : directory, id);
			let candidate: Package;
			try {
				if (failed(id)) throw new Error(`Plugin startup failed: ${installationErrors[id]}`);
				if (origin === "core") pluginRoot(core!.directory);
				candidate = snapshot(root, id, deps.appVersion, origin);
				const installed = state.catalog?.[id];
				if (origin === "community" && installed && !installed.removed) {
					if (candidate.info.revision !== installed.revision || catalogTreeDigest(candidate.directory) !== installed.tree) throw new Error("Catalog build changed locally");
					candidate.info.repository = installed.repository;
					if (installed.previous) {
						try {
							previousPackage(root, id, deps.appVersion, installed.previous);
							candidate.info.previousVersion = installed.previous.version;
						} catch { /* A missing or incompatible fallback never blocks the live build. */ }
					}
					const loaded = loadedCatalogBuilds.get(candidate.directory);
					if (loaded && loaded !== installed.tree) {
						needsRestart.add(id);
						candidate.blocked = true;
						candidate.info.error = "Restart required before enabling the updated plugin";
						candidate.info.status = "error";
					}
				}
			} catch (e) {
				candidate = { rootDirectory: root, directory: origin === "core" ? root : path.join(/* turbopackIgnore: true */ root, "dist"), files: new Map(), info: { id, origin, enabled: false, status: "error", error: errorText(e), revision: "" }, blocked: true };
			}
			const current = packages.get(id);
			// An unbuilt/invalid package has never admitted executable code. Its
			// first valid build is ordinary discovery, not a code reload.
			if (current && !(current.blocked && !current.info.manifest)) {
				if (failed(id)) {
					await deactivate(current); current.blocked = true; current.info.status = "error";
					current.info.error = candidate.info.error;
				} else if (candidate.info.revision !== current.info.revision || candidate.info.error !== undefined) {
					current.restart = `Restart required: plugin package changed${candidate.info.error ? ` (${candidate.info.error})` : ""}`;
					current.info.error = [current.restart, current.contributionWarning].filter(Boolean).join("; ");
				}
				continue;
			}
			if (safeMode && origin === "community") candidate.info.pausedBySafeMode = state.enabled[id] === true;
			else candidate.info.enabled = state.enabled[id] === true;
			packages.set(id, candidate);
			if (candidate.info.enabled && !candidate.blocked) await activate(candidate);
		}
		for (const [id, pkg] of packages) if (!ids.has(id)) {
			pkg.restart = "Restart required: plugin package removed";
			pkg.info.error = [pkg.restart, pkg.contributionWarning].filter(Boolean).join("; ");
		}
	}
	async function initializeInternal(): Promise<void> {
		assertOpen();
		if (initialized) return;
		assertProfilePathWritable(directory);
		const state = readPluginState(stateFile); // Never hide corrupt/future state or execute code first.
		fs.mkdirSync(directory, { recursive: true });
		if (!fs.lstatSync(directory).isDirectory() || fs.lstatSync(directory).isSymbolicLink()) throw new Error("Unsafe plugins directory");
		if (state.catalog) {
			const recovery = recoverCatalogPublications(directory, state.catalog, coreIds, {
				allowCompletion: false, proveSettingsCandidate: () => false,
				commit() { throw new Error("Manual updates require explicit confirmation"); },
			});
			Object.assign(recoveryErrors, recovery.errors);
			for (const [id, transaction] of recovery.publications) {
				try { retireCatalogRecovery(transaction, state.catalog[id]!.tree, true); }
				catch { recoveryErrors[id] = "Review the interrupted catalog update before continuing."; }
			}
		}
		await discover(state);
		initialized = true; change();
	}

	/** One synchronous per-turn snapshot. Failed packages contribute nothing, not even instructions. */
	function agentContributions(context: PluginToolContext, reservedToolNames: readonly string[]): PluginAgentContributions {
		assertOpen();
		if (!initialized) throw new PluginHostError(503, "Plugin host is not initialized");
		if (!context || typeof context.chatId !== "string" || !context.chatId.trim() || !agentKinds.includes(context.agent)) throw new PluginHostError(400, "Invalid plugin tool context");
		const turn = Object.freeze({ chatId: context.chatId, agent: context.agent });
		const names = new Set(reservedToolNames);
		const result: PluginAgentContributions = { instructions: [], tools: [] };
		// Capture ALL registration lists before any factory can change registrations.
		const contributions = [...packages.keys()].sort().flatMap(id => {
			const pkg = packages.get(id)!, activation = pkg.activation;
			return pkg.info.enabled && activation?.ready && live(pkg, activation)
				? [{ pkg, activation, instructions: [...activation.instructions], factories: [...activation.tools], questions: [...activation.questions.values()], problems: [...activation.problems.values()] }]
				: [];
		});
		for (const { pkg, activation, instructions, factories, questions, problems } of contributions) {
			try {
				const texts = instructions.filter(item => item.agents.has(turn.agent)).map(item => item.text);
				const tools: AgentTool<any>[] = [];
				const packageNames = new Set<string>();
				for (const factory of factories.filter(item => item.agents.has(turn.agent))) {
					if (!live(pkg, activation)) break;
					const created: unknown = factory.create(turn);
					if (!Array.isArray(created)) {
						// A contract-violating async factory must not leak an unhandled rejection.
						if (created && typeof (created as { then?: unknown }).then === "function") void Promise.resolve(created).catch(() => {});
						throw new Error("Plugin tool factory must synchronously return a native tool array");
					}
					for (const tool of created as AgentTool<any>[]) {
						if (!tool || typeof tool.name !== "string" || !nativeToolName.test(tool.name)) throw new Error("Invalid native plugin tool name (letter/underscore first, letters/digits/_/-, max 64 characters)");
						if (names.has(tool.name) || packageNames.has(tool.name)) throw new Error(`Plugin tool name collision: ${tool.name}`);
						if (typeof tool.execute !== "function" || typeof tool.label !== "string" || typeof tool.description !== "string" ||
							(tool.prepareArguments !== undefined && typeof tool.prepareArguments !== "function") ||
							(tool.executionMode !== undefined && tool.executionMode !== "parallel" && tool.executionMode !== "sequential") ||
							(tool.replay !== undefined && tool.replay !== "safe" && tool.replay !== "never")) throw new Error(`Invalid native plugin tool definition: ${tool.name}`);
						try {
							validatePluginSchema(tool.parameters);
							if (tool.outputSchema !== undefined) validatePluginSchema(tool.outputSchema);
						} catch (error) { throw new Error(`Invalid native plugin tool schema (${tool.name}): ${errorText(error)}`); }
						packageNames.add(tool.name);
						const execute = tool.execute, prepare = tool.prepareArguments;
						const requireActive = () => { if (!live(pkg, activation)) throw new PluginHostError(409, `Plugin ${pkg.info.id} is disabled or unavailable`); };
						tools.push({
							...tool,
							...(prepare ? { prepareArguments: args => { requireActive(); return prepare.call(tool, args); } } : {}),
							async execute(toolCallId, input, signal, onUpdate) {
								requireActive();
								const combined = signal ? AbortSignal.any([signal, activation.controller.signal]) : activation.controller.signal;
								combined.throwIfAborted();
								const output = await execute.call(tool, toolCallId, input, combined, onUpdate ? update => {
									if (live(pkg, activation) && !combined.aborted) onUpdate(update);
								} : undefined);
								combined.throwIfAborted();
								return output;
							},
						});
					}
				}
				const questionTypes: PluginQuestionContribution[] = [];
				const variant = turn.agent === "prober" ? "probe" : turn.agent === "teacher" ? "teach" : undefined;
				if (variant) for (const definition of questions) {
					const tool = definition[variant];
					if (!tool) continue;
					if (names.has(tool.toolName) || packageNames.has(tool.toolName)) throw new Error(`Plugin tool name collision: ${tool.toolName}`);
					validatePluginSchema(createPluginQuestionParameters(definition, variant));
					packageNames.add(tool.toolName);
					questionTypes.push(Object.freeze({
						pluginId: pkg.info.id, definition, variant, signal: activation.controller.signal,
						requireActive() { if (!live(pkg, activation)) throw new PluginHostError(409, `Plugin ${pkg.info.id} is disabled or unavailable`); },
					}));
				}
				const problemTypes: NativePluginProblemContribution[] = [];
				if (turn.agent === "practice") for (const definition of problems) {
					const tool = definition.tool;
					if (names.has(tool.toolName) || packageNames.has(tool.toolName)) throw new Error(`Plugin tool name collision: ${tool.toolName}`);
					validatePluginSchema(createPluginProblemParameters(definition));
					packageNames.add(tool.toolName);
					problemTypes.push(Object.freeze({ pluginId: pkg.info.id, definition,
						signal: AbortSignal.any([activation.controller.signal, problemControllers.get(definition)!.signal]),
						requireActive() {
							if (!live(pkg, activation) || activation.problems.get(definition.id) !== definition) throw new PluginHostError(409, `Plugin ${pkg.info.id} is disabled or unavailable`);
						} }));
				}
				if (!live(pkg, activation)) continue;
				for (const name of packageNames) names.add(name);
				result.instructions.push(...texts);
				result.tools.push(...tools);
				if (questionTypes.length) (result.questionTypes ??= []).push(...questionTypes);
				if (problemTypes.length) (result.problemTypes ??= []).push(...problemTypes);
				if (pkg.contributionWarning !== undefined) {
					delete pkg.contributionWarning;
					if (pkg.restart) pkg.info.error = pkg.restart;
					else delete pkg.info.error;
					change(); // The current loadout recovered; independent package diagnostics remain.
				}
			} catch (e) {
				if (!live(pkg, activation)) continue;
				const warning = `Agent contributions (${turn.agent}): ${errorText(e)}`;
				if (pkg.contributionWarning !== warning) {
					pkg.contributionWarning = warning;
					pkg.info.error = [pkg.restart, warning].filter(Boolean).join("; ");
					change(); // Activation stays active: views, assets and operations remain usable.
				}
			}
		}
		return result;
	}

	return {
		hostId: randomUUID(),
		safeMode,
		initialize: async () => {
			assertOpen();
			const opToken = isInsideProfileReloadScope(profileDir)
				? null
				: beginLongRunningIfTrackedProfile(profileDir, "plugin-initialize");
			if (!opToken && !isInsideProfileReloadScope(profileDir)) {
				assertProfilePathWritable(directory);
			}
			try {
				return await enqueue(initializeInternal);
			} finally {
				if (opToken) endLongRunningProfileOperation(opToken, profileDir);
			}
		},
		agentContributions,
		resolveQuestionType(pluginId: string, typeId: string, contractVersion: number): PluginQuestionResolution {
			assertOpen();
			if (!initialized) throw new PluginHostError(503, "Plugin host is not initialized");
			const pkg = packages.get(pluginId), activation = pkg?.activation;
			if (!pkg || !pkg.info.enabled || !activation?.ready || !live(pkg, activation)) return { status: "unavailable" };
			const definition = activation.questions.get(typeId);
			if (!definition) return { status: "unavailable" };
			if (definition.incompatibleContractVersions?.includes(contractVersion)) return { status: "incompatible" };
			if (definition.contractVersion !== contractVersion) return { status: "unavailable" };
			return { status: "available", definition, signal: AbortSignal.any([activation.controller.signal, questionControllers.get(definition)!.signal]),
				requireActive() {
					if (!live(pkg, activation) || activation.questions.get(typeId) !== definition) throw new PluginHostError(409, `Plugin ${pkg.info.id} is disabled or unavailable`);
				} };
		},
		resolveProblemType(pluginId: string, typeId: string, contractVersion: number): PluginProblemResolution {
			assertOpen();
			if (!initialized) throw new PluginHostError(503, "Plugin host is not initialized");
			const pkg = packages.get(pluginId), activation = pkg?.activation;
			if (!pkg || !pkg.info.enabled || !activation?.ready || !live(pkg, activation)) return { status: "unavailable" };
			const definition = activation.problems.get(typeId);
			if (!definition) return { status: "unavailable" };
			if (definition.incompatibleContractVersions?.includes(contractVersion)) return { status: "incompatible" };
			if (definition.contractVersion !== contractVersion) return { status: "unavailable" };
			return { status: "available", definition, signal: AbortSignal.any([activation.controller.signal, problemControllers.get(definition)!.signal]),
				requireActive() {
					if (!live(pkg, activation) || activation.problems.get(typeId) !== definition) throw new PluginHostError(409, `Plugin ${pkg.info.id} is disabled or unavailable`);
				} };
		},
		conflicts(): { id: string; error: string }[] { assertOpen(); return conflicts.map(value => ({ ...value })); },
		list(): PluginInfo[] {
			assertOpen();
			return [...packages.values()].map(({ info, observed }) => ({ ...info,
				...(observed?.size ? { observedCalls: [...observed].sort() } : {}),
				...(info.manifest ? { manifest: { ...info.manifest } } : {}) })).sort((a, b) => a.id.localeCompare(b.id));
		},
		async changeCatalog(request: CatalogChange, signal: AbortSignal, fetcher: typeof fetch) {
			assertOpen();
			const { id, repository, action } = request;
			if (!PLUGIN_ID_PATTERN.test(id) || id.length > 80 || /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i.test(id)
				|| coreIds.has(id) || !repositoryPattern.test(repository)) throw new PluginHostError(400, "Invalid or reserved plugin");
			const token = beginLongRunningIfTrackedProfile(profileDir, "plugin-catalog");
			try {
				assertPluginProfileAdmitted(profileDir);
				signal.throwIfAborted();
				const download = request.action === "remove" || request.action === "rollback" ? null : await downloadSelectedRelease(request, signal, fetcher);
				const files = download && verifyCommunityPluginPackage(download.zip, download.selected, deps.appVersion);
				return await enqueue(async () => {
					assertOpen();
					assertPluginProfileAdmitted(profileDir);
					await initializeInternal();
					signal.throwIfAborted();
					pluginRoot(directory);
					const state = readPluginState(stateFile);
					const previous = state.catalog?.[id];
					const current = packages.get(id);
					const root = path.join(/* turbopackIgnore: true */ directory, id);
					const dist = path.join(/* turbopackIgnore: true */ root, "dist");
					if (needsRestart.has(id) || recoveryErrors[id] || current?.restart || current?.activation || current?.info.enabled ||
						(action === "update" && state.enabled[id] === true)) {
						throw new PluginHostError(409, "Disable the plugin or resolve pending changes first");
					}
					const save = (install: Install) => {
						signal.throwIfAborted();
						writeState(stateFile, { version: 1, enabled: { ...state.enabled, [id]: false }, catalog: { ...state.catalog, [id]: install } });
					};
					if (action === "install" && files) {
						const retained = fs.lstatSync(root, { bigint: true, throwIfNoEntry: false });
						if (current || (previous && previous.repository !== repository) || (retained && (!previous?.removed || !retained.isDirectory() || exists(dist)))) {
							throw new PluginHostError(409, "A local package already owns this ID");
						}
						publishCatalogInstall(directory, id, files, retained, (staged, tree) => {
							const revision = snapshot(staged, id, deps.appVersion, "community").info.revision;
							save({ repository, tree, revision });
							return () => writeState(stateFile, state);
						});
					} else {
						pluginRoot(root);
						if (request.action === "install" || !previous || previous.removed || previous.repository !== repository
							|| current?.info.repository !== repository || previous.revision !== request.revision
							|| current.info.revision !== previous.revision || catalogTreeDigest(dist) !== previous.tree) {
							throw new PluginHostError(409, "The selected catalog build is no longer installed");
						}
						if (request.action === "remove") {
							removeCatalogFiles(directory, id, previous.tree, () => save({ repository, tree: previous.tree, revision: previous.revision, removed: true }));
							retirePrevious(root, previous.previous);
							packages.delete(id);
						} else if (request.action === "rollback") {
							const prior = previous.previous;
							if (!prior || prior.version !== request.version) throw new PluginHostError(409, "Previous version unavailable");
							const restored = previousPackage(root, id, deps.appVersion, prior);
							publishCatalogFiles(directory, id, restored.files, tree => {
								const revision = snapshot(root, id, deps.appVersion, "community").info.revision;
								if (tree !== prior.tree || revision !== prior.revision || catalogTreeDigest(dist) !== tree) throw new Error("Restored package changed");
								save({ repository, tree, revision });
							}, previous.tree);
							retirePrevious(root, prior);
							needsRestart.add(id);
							delete current.info.previousVersion;
							delete current.info.pausedBySafeMode;
						} else if (files) {
							if (compareCommunityVersions(request.version, current.info.manifest!.version) <= 0) throw new PluginHostError(409, "Expected a newer release");
							const retained = retainBuild(root, previous, current.info.manifest!.version);
							try {
								publishCatalogFiles(directory, id, files, tree => {
									const revision = snapshot(root, id, deps.appVersion, "community").info.revision;
									if (catalogTreeDigest(dist, files) !== tree) throw new Error("Published package changed");
									save({ repository, tree, revision, previous: retained });
								}, previous.tree);
							} catch (error) {
								retirePrevious(root, retained);
								throw error;
							}
							retirePrevious(root, previous.previous);
							delete current.info.previousVersion;
							needsRestart.add(id);
						}
					}
					await discover(readPluginState(stateFile));
					change();
				});
			} finally { if (token) endLongRunningProfileOperation(token, profileDir); }
		},
		async setEnabled(id: string, enabled: boolean): Promise<void> {
			assertOpen();
			const opToken = beginLongRunningIfTrackedProfile(profileDir, "plugin-set-enabled");
			if (!opToken) assertPluginProfileAdmitted(profileDir);
			try {
				// Let a cooperative in-flight activation finish so queued teardown cannot deadlock.
				if (!enabled) {
					const activation = packages.get(id)?.activation;
					if (activation && !activation.ready) activation.controller.abort();
				}
				return await enqueue(async () => {
					assertOpen();
					assertPluginProfileAdmitted(profileDir);
					await initializeInternal();
					if (!PLUGIN_ID_PATTERN.test(id) || typeof enabled !== "boolean") throw new PluginHostError(400, "Invalid plugin enable request");
					const pkg = get(id);
					if (enabled && safeMode && pkg.info.origin === "community") throw new PluginHostError(409, "Community plugins are paused in safe mode");
					const state = readPluginState(stateFile); // Recheck before overwriting externally changed state.
					if (enabled && needsRestart.has(id)) throw new PluginHostError(409, "Restart required before enabling the updated plugin");
					if (enabled && pkg.info.repository && catalogTreeDigest(pkg.directory) !== state.catalog?.[id]?.tree) throw new PluginHostError(409, "Catalog build changed locally");
					state.enabled[id] = enabled; writeState(stateFile, state);
					if (enabled && pkg.activation?.ready) return;
					pkg.info.enabled = enabled;
					if (!enabled) delete pkg.info.pausedBySafeMode;
					if (!enabled) {
						delete pkg.contributionWarning;
						const failures = await deactivate(pkg);
						pkg.info.status = failures.length || pkg.blocked ? "error" : "disabled";
						pkg.info.error = failures.length ? `Cleanup: ${failures.join("; ")}` : pkg.restart ?? (pkg.blocked ? pkg.info.error : undefined);
					} else {
						// Discover edits BEFORE first native evaluation or reactivation.
						await discover(state);
						await activate(pkg);
					}
					change();
				});
			} finally {
				if (opToken) endLongRunningProfileOperation(opToken, profileDir);
			}
		},
		async refresh(): Promise<void> {
			assertOpen();
			const opToken = beginLongRunningIfTrackedProfile(profileDir, "plugin-refresh");
			if (!opToken) assertPluginProfileAdmitted(profileDir);
			try {
				return await enqueue(async () => {
					assertOpen();
					assertPluginProfileAdmitted(profileDir);
					await initializeInternal();
					await discover(readPluginState(stateFile));
					change();
				});
			} finally {
				if (opToken) endLongRunningProfileOperation(opToken, profileDir);
			}
		},
		async call(id: string, operation: string, input?: unknown): Promise<unknown> {
			assertOpen();
			assertPluginProfileAdmitted(profileDir);
			const pkg = get(id), activation = pkg.activation;
			if (!pkg.info.enabled || !activation?.ready || !live(pkg, activation)) throw new PluginHostError(409, "Plugin is disabled or unavailable");
			if (!operationId.test(operation)) throw new PluginHostError(400, "Invalid plugin operation id");
			const handler = activation.handlers.get(operation);
			if (!handler) throw new PluginHostError(404, `Unknown plugin operation: ${operation}`);
			const active = Symbol("learnharness-active-plugin-call");
			activePluginCalls().add(active);
			try {
				// Await inside the try so the registration lives until the handler settles,
				// even when the plugin handler throws or rejects.
				return await handler(input);
			} finally {
				activePluginCalls().delete(active);
			}
		},
		async convertDocument(id: string, request: Request): ReturnType<PluginFrontendContext["documents"]["toMarkdown"]> {
			assertOpen();
			const pkg = get(id), activation = pkg.activation;
			if (!pkg.info.enabled || !activation?.ready || !live(pkg, activation)) throw new PluginHostError(409, "Plugin is disabled or unavailable");
			const requireCurrent = () => {
				assertOpen();
				if (!pkg.info.enabled || !activation.ready || !live(pkg, activation)) throw new PluginHostError(409, "Plugin is disabled or unavailable");
				if (request.signal.aborted) throw new PluginHostError(409, "Document conversion was cancelled");
			};
			requireCurrent();
			if (!deps.convertDocument) throw new PluginHostError(503, "Document conversion is unavailable");
			(pkg.observed ??= new Set()).add("documents.toMarkdown");
			const signal = AbortSignal.any([activation.controller.signal, request.signal]);
			try {
				const result = await deps.convertDocument(request, signal);
				requireCurrent();
				return result;
			} catch (error) { requireCurrent(); throw error; }
		},
		asset(id: string, segments: string[]): { bytes: Uint8Array; contentType: string } {
			assertOpen();
			const pkg = get(id), manifest = pkg.info.manifest;
			if (!pkg.info.enabled || pkg.info.status !== "active" || !manifest || pkg.blocked) throw new PluginHostError(409, "Plugin assets are disabled or unavailable");
			if (!segments.length || !segments.every(safeSegment)) throw new PluginHostError(400, "Invalid plugin asset path");
			const file = segments.join("/");
			if (!(segments.length === 1 && (file === manifest.main || file === manifest.styles)) && !(segments.length > 1 && segments[0] === "assets")) throw new PluginHostError(404, "Plugin asset is not allowlisted");
			if (segments.some(s => s === "data") || file === manifest.backend) throw new PluginHostError(404, "Private plugin file");
			try {
				if (pkg.info.origin === "core") pluginRoot(core!.directory);
				pluginRoot(pkg.rootDirectory); regularFile(pkg.directory, file);
			} catch { throw new PluginHostError(404, "Unknown or unsafe plugin asset"); }
			const bytes = pkg.files.get(file);
			if (!bytes) throw new PluginHostError(404, "Unknown plugin asset");
			return { bytes: Uint8Array.from(bytes), contentType: mimeTypes[path.extname(file).toLowerCase()] ?? "application/octet-stream" };
		},
		dispose(): Promise<void> {
			if (disposing) return disposing;
			disposed = true; // Immediately fence callers, including queued work.
			for (const pkg of packages.values()) pkg.activation?.controller.abort();
			disposing = enqueue(async () => {
				for (const pkg of packages.values()) { await deactivate(pkg); pkg.info.status = "disabled"; }
			});
			return disposing;
		},
	};
}
