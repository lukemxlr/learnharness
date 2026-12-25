/** Server-side transfer to LearnHarness v0.9.3. Never overlay an existing profile. */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import packageJson from "../../package.json";
import { sanitizeUserSettings } from "../core/settings.ts";
import { createSqliteChatStore } from "../store/sqlite/chats.ts";
import { closeAppDb, getAppDb } from "../store/sqlite/db.ts";
import { forgetTransferSnapshot, hasAnyActiveLocalWork } from "../store/sqlite/profile-lock.ts";
import { BACKUPS_SUBDIR } from "./backup-recovery-v2.ts";
import { createBackupSnapshotV2, hashFileStreamedSha256, stageTransferSnapshot } from "./backups-v2.ts";
import { bootstrapProfileStorage } from "./profile-bootstrap.ts";

export interface TransferItem {
	kind: string;
	id: string;
	result: "usable" | "converted" | "archived";
	reason?: string;
}

export const targetVersion = "0.9.3";
export const coreIds = new Set(["flashcards", "drawing-pad", "coding-questions", "rich-code-blocks", "session-notes"]);
// Only report IDs. Never traverse a community package or copy its switches.
export function reportMissingPlugins(items: TransferItem[], profile: string) {
	const stateFile = path.join(/* turbopackIgnore: true */ profile, "plugins-state.json");
	const state = fs.lstatSync(stateFile, { throwIfNoEntry: false })?.isFile() ? readConfig(stateFile) : {};
	const directory = path.join(/* turbopackIgnore: true */ profile, "plugins");
	const folders = fs.lstatSync(directory, { throwIfNoEntry: false })?.isDirectory() ? fs.readdirSync(directory) : [];
	const ids = new Set([...Object.keys(state.enabled ?? {}), ...Object.keys(state.catalog ?? {}), ...folders]);
	for (const id of [...ids].sort()) {
		if (coreIds.has(id) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id) || state.catalog?.[id]?.removed === true) continue;
		if (!items.some(i => i.kind === "Missing community plugin" && i.id === id)) items.push({
			kind: "Missing community plugin", id, result: "archived", reason: "Not transferred. Keep the source profile and reinstall manually.",
		});
	}
}
const portablePlugin = /^core-plugin-data\/([^/]+)\/([\w-]+\.(?:json|md))$/;
export const graphFiles = new Set(["nodes.jsonl", "chains.jsonl", "sessions.jsonl", "coverage.jsonl",
	"sources.json", "source-organization.json", "positions.json", "render-settings.json", "format.json"]);

function writeJson(file: string, value: unknown) {
	fs.writeFileSync(file, JSON.stringify(value) + "\n", { flag: "wx", mode: 0o600 });
}

export function readConfig(file: string) {
	return JSON.parse(fs.readFileSync(file, "utf8"), (key, value) => {
		if (value && /(?:api[_-]?key|password|secret|token|authorization|credentials)$/i.test(key)) {
			throw new Error("Credentials in profile configuration. Remove them before exporting.");
		}
		return value;
	});
}

function projectProfile(stage: string, files: string[], profile: string) {
	const items: TransferItem[] = [];
	const db = getAppDb(stage);
	const store = createSqliteChatStore(stage);
	const anchors = new Map<string, Set<string>>();
	const sources = files.includes("graph/sources.json") ? readConfig(path.join(stage, "graph/sources.json")) : {};
	fs.mkdirSync(path.join(profile, "chats"), { recursive: true });
	for (const { id, message_count } of db.prepare("SELECT id, message_count FROM chats ORDER BY id").all()) {
		if (typeof id !== "string" || !/^[A-Za-z0-9_-]+$/.test(id)) throw new Error("Invalid chat ID");
		const chat = store.getChat(id);
		if (!chat || chat.messages.length !== message_count) {
			throw new Error("Unreadable chat: " + id);
		}
		anchors.set(id, new Set(chat.messages.map(message => message.id)));
		for (const [digest, image] of Object.entries(chat.imageSnapshots ?? {})) {
			if (createHash("sha256").update(Buffer.from(image.data, "base64")).digest("hex") !== digest) {
				throw new Error("Invalid image snapshot: " + id);
			}
		}
		const { learningContext, ...record } = chat;
		if (learningContext) items.push({ kind: "learningContext", id, result: "archived" });
		if (chat.settings) {
			const { model, thinkingLevel, libraryAccess, goalLibrarySync } = chat.settings;
			record.settings = { model, thinkingLevel };
			if (libraryAccess || goalLibrarySync) items.push({ kind: "libraryAccess", id, result: "archived" });
		}
		// v0.9.3 understands inline images, but has no fork attachment store.
		const messages = chat.messages.map(message => {
			if (!message.attachments) return message;
			for (const ref of message.attachments) {
				items.push({ kind: "attachment", id: ref.id, result: "archived",
					reason: "Fork attachment in chat " + id + ", message " + message.id });
			}
			const copy = { ...message };
			delete copy.attachments;
			return copy;
		});
		writeJson(path.join(profile, "chats", id + ".json"), { ...record, messages, version: 2 });
		items.push({ kind: "chat", id, result: "converted" });
	}
	for (const table of ["goals", "exam_simulations", "competencies", "evidence", "watchpoints", "observations", "jobs", "kv_state"]) {
		const key = table === "kv_state" ? "key" : "id";
		for (const row of db.prepare(`SELECT ${key} AS id FROM ${table} ORDER BY 1`).all()) {
			items.push({ kind: table, id: String(row.id), result: "archived" });
		}
	}
	for (const file of files) {
		const src = path.join(stage, file);
		const dest = path.join(profile, file);
		const plugin = portablePlugin.exec(file);
		if (file === "settings.json") {
			const raw = readConfig(src);
			const settings = sanitizeUserSettings(raw);
			if (!settings) throw new Error("Invalid settings");
			writeJson(dest, {
				version: 1, general: { autoUpdate: settings.general?.autoUpdate },
				dictation: { language: settings.dictation?.language }, graph: settings.graph,
				appearance: settings.appearance,
			});
			for (const name of Object.keys(raw)) {
				if (name !== "version") items.push({ kind: "settings", id: name,
					result: ["general", "dictation", "graph", "appearance"].includes(name) ? "converted" : "archived" });
			}
		} else if (file === "plugins-state.json") {
			const state = readConfig(src);
			const enabled = Object.fromEntries(Object.entries(state.enabled ?? {}).filter(([id, value]) =>
				coreIds.has(id) && typeof value === "boolean"));
			writeJson(dest, { version: 1, enabled, communityEnabled: false, catalog: {} });
			items.push({ kind: "plugins", id: file, result: "converted", reason: "Only built-in plugin switches" });
		} else if ((plugin && coreIds.has(plugin[1]!)) || (file.startsWith("graph/") && graphFiles.has(file.slice(6)))) {
			if (file.endsWith(".json")) readConfig(src);
			if (plugin?.[1] === "session-notes" && !anchors.has(path.basename(file, ".md"))) {
				items.push({ kind: "plugin", id: file, result: "archived", reason: "No matching chat" });
				continue;
			}
			if (file === "graph/nodes.jsonl") {
				for (const line of fs.readFileSync(src, "utf8").split(/\r?\n/).filter(Boolean)) {
					for (const ref of JSON.parse(line).provenance ?? []) {
						if (Object.hasOwn(sources, ref.chatId) && sources[ref.chatId]?.id === ref.chatId) continue;
						if (!anchors.get(ref.chatId)?.has(ref.messageId)) throw new Error("Missing graph reference: " + ref.chatId);
					}
				}
			}
			fs.mkdirSync(path.dirname(dest), { recursive: true });
			fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
			items.push({ kind: plugin ? "plugin" : "graph", id: file, result: "usable" });
		} else {
			if (file.startsWith("core-plugin-data/") && file.endsWith(".json")) readConfig(src);
			items.push({ kind: file.split("/")[0]!, id: file, result: "archived" });
		}
	}
	if (fs.existsSync(path.join(stage, "library"))) items.push({ kind: "library", id: "library", result: "archived" });
	return items;
}

function runTransfer(source: string, output?: { destination: string; revision: string; signal?: AbortSignal; desktop?: boolean }) {
	const data = fs.realpathSync(source);
	const parent = fs.realpathSync(output ? path.dirname(path.resolve(output.destination)) : os.tmpdir());
	const relative = path.relative(data, parent);
	if (!relative || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep))) {
		throw new Error("Transfer directory must be outside the source profile");
	}
	const target = output && path.join(parent, path.basename(path.resolve(output.destination)));
	function check() {
		output?.signal?.throwIfAborted();
		if (hasAnyActiveLocalWork()) throw new Error("Profile is busy");
		if (target && fs.lstatSync(target, { throwIfNoEntry: false })) throw new Error("Destination already exists");
	}
	check();
	const work = fs.mkdtempSync(path.join(parent, ".lh-transfer-"));
	const stage = path.join(work, "snapshot");
	const bundle = path.join(work, "bundle");
	let boot: ReturnType<typeof bootstrapProfileStorage> | undefined;
	try {
		fs.mkdirSync(stage);
		const snapshot = stageTransferSnapshot(data, stage);
		if (output && output.revision !== snapshot.revision) throw new Error("Profile changed since preview");
		boot = bootstrapProfileStorage(stage);
		if (!boot.ok) throw new Error(boot.error);
		const items = projectProfile(stage, snapshot.paths, path.join(bundle, output?.desktop ? "data" : "profile"));
		reportMissingPlugins(items, data);
		const report = { sourceVersion: packageJson.version, targetVersion, revision: snapshot.revision, items,
			warnings: ["Sign in again and check provider and dictation settings.", "Only the fork backup restores archived data.",
				"External graph source paths may need reconnecting.", "Community plugins and their private data are not included."] };
		// Reuse V2's attachment reference, digest and quota checks even for preview.
		const backup = createBackupSnapshotV2({ dataDir: stage, reason: "manual" });
		if (target) {
			fs.renameSync(path.join(stage, BACKUPS_SUBDIR), path.join(bundle, BACKUPS_SUBDIR));
			const archiveSha = hashFileStreamedSha256(path.join(bundle, BACKUPS_SUBDIR, backup.id + ".tar.gz"));
			writeJson(path.join(bundle, "transfer.json"), { ...report, backupId: backup.id, archiveSha });
		}
		snapshot.verify();
		check();
		if (target) fs.renameSync(bundle, target);
		return report;
	} finally {
		try {
			closeAppDb(stage);
			if (boot?.ok) boot.lease.release();
			if (boot) forgetTransferSnapshot(stage);
		} finally {
			fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 });
		}
	}
}

export function previewUpstreamTransfer(dataDir: string) {
	return runTransfer(dataDir);
}

export function exportUpstreamTransfer(dataDir: string, destination: string, revision: string, signal?: AbortSignal, desktop = false) {
	return runTransfer(dataDir, { destination, revision, signal, desktop });
}
