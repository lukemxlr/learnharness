import forkCoreIds from "../../core-plugins.json";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PATHS } from "../../config.ts";
import pkg from "../../package.json";
import { sanitizeUserSettings } from "../core/settings.ts";
import { createSqliteChatStore } from "../store/sqlite/chats.ts";
import { closeAppDb, getAppDb, verifyDbIntegrity, resolveAppDbPath } from "../store/sqlite/db.ts";
import { importLegacyJsonToSqlite } from "../store/sqlite/migrate-legacy.ts";
import { forgetTransferSnapshot } from "../store/sqlite/profile-lock.ts";
import { hashFileStreamedSha256, importBackupArchiveV2Async } from "./backups-v2.ts";
import { bootstrapProfileStorage } from "./profile-bootstrap.ts";
import {
	coreIds, reportMissingPlugins, exportUpstreamTransfer, graphFiles, previewUpstreamTransfer, readConfig, targetVersion, type TransferItem,
} from "./upstream-transfer.ts";

function name(value: unknown) {
	if (typeof value !== "string" || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(value)) {
		throw new Error("Use a profile name with 1–40 lowercase letters, numbers, - or _.");
	}
	return value;
}

function checked(file: string, directory = false) {
	const stat = fs.lstatSync(file);
	if (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) throw new Error("Unsupported profile link or file.");
	return file;
}

function unused(file: string) {
	if (fs.lstatSync(file, { throwIfNoEntry: false })) throw new Error("Destination already exists. Choose another name.");
}

export function isValidSessionNoteId(id: string): boolean {
	return /^[A-Za-z0-9_-]{1,250}$/.test(id) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(id);
}

function isValidUtf8File(file: string): boolean {
	const fd = fs.openSync(file, "r");
	try {
		const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
		const chunk = Buffer.allocUnsafe(64 * 1024);
		for (;;) {
			const bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null);
			try {
				// The empty read at EOF flushes any incomplete UTF-8 sequence.
				decoder.decode(chunk.subarray(0, bytesRead), { stream: bytesRead > 0 });
			} catch (error) {
				if (error instanceof TypeError) return false;
				throw error;
			}
			if (bytesRead === 0) return true;
		}
	} finally {
		fs.closeSync(fd);
	}
}

// Only inspect known data files. Never accept a path from the browser, follow
// a plugin directory link, or import an executable or a credentials file.
function originalFiles(source: string) {
	checked(source, true);
	if (fs.existsSync(path.join(source, "learnharness.db"))) throw new Error("Expected an original JSON profile.");
	const files: string[] = [];
	for (const file of ["settings.json", "plugins-state.json"]) {
		if (fs.existsSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ source, file))) files.push(file);
	}
	function collect(dir: string, allowed: (file: string) => boolean) {
		const folder = path.join(source, dir);
		if (!fs.existsSync(folder)) return;
		for (const file of fs.readdirSync(checked(folder, true))) {
			if (allowed(file) && !/(?:^|[-_])(?:auth|credentials|tokens?|secrets?)\.json$/i.test(file)) files.push(dir + "/" + file);
		}
	}
	collect("chats", file => /^[\w-]+\.json$/.test(file));
	collect("graph", file => graphFiles.has(file));
	const plugins = path.join(source, "core-plugin-data");
	if (fs.existsSync(plugins)) {
		checked(plugins, true);
		for (const id of coreIds) collect("core-plugin-data/" + id, file => /^[\w-]+\.(json|md)$/.test(file));
	}
	if (!files.length) throw new Error("No recognized original profile data.");
	const digest = createHash("sha256");
	for (const file of files.sort()) digest.update(JSON.stringify([file, hashFileStreamedSha256(checked(path.join(source, file)))]));
	return { files, hash: digest.digest("hex") };
}

function archiveFor(bundle: string) {
	checked(bundle, true);
	const report = readConfig(checked(path.join(bundle, "transfer.json")));
	if (report.targetVersion !== targetVersion || typeof report.backupId !== "string" ||
		!/^[a-zA-Z0-9_-]+$/.test(report.backupId)) throw new Error("Invalid transfer record.");
	const dir = checked(path.join(bundle, ".backups"), true);
	const file = checked(path.join(dir, report.backupId + ".tar.gz"));
	const hash = hashFileStreamedSha256(file);
	if (hash !== report.archiveSha) throw new Error("The matching fork archive is missing or changed.");
	return { file, hash };
}

function applyOriginal(source: string, files: string[], stage: string, work: string) {
	const items: TransferItem[] = [];
	reportMissingPlugins(items, source);
	reportMissingPlugins(items, stage);
	// A missing original switch file must not revive community flags from the archive.
	const priorPlugins = path.join(stage, "plugins-state.json");
	if (!files.includes("plugins-state.json") && fs.existsSync(priorPlugins)) {
		const enabled = Object.fromEntries(Object.entries(readConfig(priorPlugins).enabled ?? {}).filter(([id, value]) => forkCoreIds.includes(id) && typeof value === "boolean"));
		fs.writeFileSync(priorPlugins, JSON.stringify({ version: 1, enabled }));
	}
	const warnings = ["Sign in again. Stop the original application before switching.",
		"Original chats take priority. Deleted chats are not brought back. Community plugins are excluded."];
	const store = createSqliteChatStore(stage);
	const archivedChats = new Set(store.listChats().map(chat => chat.id));
	const noteEligibleChats = new Set<string>();
	const settingsPath = path.join(stage, "settings.json");
	const prior = fs.existsSync(settingsPath) ? readConfig(settingsPath) : {};
	const incoming = path.join(work, "incoming");
	fs.mkdirSync(path.join(incoming, "chats"), { recursive: true });
	for (const file of files) {
		const src = path.join(source, file);
		const dest = path.join(stage, file);
		if (file.startsWith("chats/")) {
			const chat = JSON.parse(fs.readFileSync(src, "utf8"));
			if (chat.id !== path.basename(file, ".json") || !Array.isArray(chat.messages)) throw new Error("Invalid original chat.");
			if (chat.kind === undefined || chat.kind === "teach" || chat.kind === "practice") noteEligibleChats.add(chat.id);
			const old = store.getChat(chat.id);
			archivedChats.delete(chat.id);
			// Restore only fork-specific fields. Never replay the old transcript.
			delete chat.learningContext;
			if (old?.learningContext) chat.learningContext = old.learningContext;
			const attachments = new Map(old?.messages.map(m => [m.id, m.attachments]));
			for (const message of chat.messages) {
				delete message.attachments;
				if (attachments.get(message.id)) message.attachments = attachments.get(message.id);
			}
			if (chat.settings || old?.settings) {
				chat.settings = { model: chat.settings?.model, thinkingLevel: chat.settings?.thinkingLevel,
					libraryAccess: old?.settings?.libraryAccess, goalLibrarySync: old?.settings?.goalLibrarySync };
			}
			fs.writeFileSync(path.join(incoming, file), JSON.stringify(chat), { flag: "wx" });
			items.push({ kind: "chat", id: chat.id, result: "converted", reason: old ? "Current original history + fork references" : "New original chat" });
		} else if (file === "settings.json") {
			const raw = readConfig(src);
			if (raw.version !== 1) throw new Error("Expected LearnHarness settings v1.");
			if (raw.dictation?.engine === "groq") warnings.push("Groq dictation is unavailable. Check the dictation provider after switching.");
			const settings = sanitizeUserSettings({ ...prior, version: 2,
				general: { ...prior.general, autoUpdate: raw.general?.autoUpdate ?? prior.general?.autoUpdate },
				graph: raw.graph ?? prior.graph, appearance: raw.appearance ?? prior.appearance,
				dictation: { language: raw.dictation?.language ?? prior.dictation?.language } });
			if (!settings) throw new Error("Invalid settings.");
			warnings.push("Only common settings are applied. Other original settings stay in original-settings.json.");
			for (const key of Object.keys(raw)) {
				if (["version", "general", "graph", "appearance", "dictation"].includes(key)) continue;
				// Do not enable original providers, file access or agent behavior on import.
				items.push({ kind: "Original setting", id: key, result: "archived", reason: "Preserved in original settings copy only" });
			}
			fs.writeFileSync(settingsPath, JSON.stringify(settings));
			fs.copyFileSync(src, path.join(work, "result", "original-settings.json"));
		} else if (file === "plugins-state.json") {
			const raw = readConfig(src);
			const enabled = Object.fromEntries(Object.entries(raw.enabled ?? {}).filter(([id, value]) => forkCoreIds.includes(id) && typeof value === "boolean"));
			fs.writeFileSync(dest, JSON.stringify({ version: 1, enabled, communityEnabled: false, catalog: {} }));
		} else {
			if (file.endsWith(".json")) readConfig(src);
			fs.mkdirSync(path.dirname(dest), { recursive: true });
			fs.copyFileSync(src, dest);
			const note = file.startsWith("core-plugin-data/session-notes/");
			if (note) {
				const sessionId = path.basename(file, ".md");
				let reason: string | undefined;
				if (!forkCoreIds.includes("session-notes")) reason = "File preserved. No editor in this fork.";
				else if (!file.endsWith(".md")) reason = "File preserved. Not a Markdown note.";
				else if (!noteEligibleChats.has(sessionId)) reason = "File preserved. No matching chat.";
				else if (!isValidSessionNoteId(sessionId)) reason = "File preserved. Unsupported session ID.";
				else if (!isValidUtf8File(src)) reason = "File preserved. Invalid UTF-8 encoding.";
				items.push(reason
					? { kind: "Session Notes", id: file, result: "archived", reason }
					: { kind: "Session Notes", id: file, result: "usable" });
			} else {
				items.push({ kind: "Data", id: file, result: "usable" });
			}
		}
	}
	for (const id of archivedChats) {
		items.push({ kind: "Chat missing from original", id, result: "archived", reason: "Remains in the export archive only" });
	}
	if (archivedChats.size) warnings.push(`${archivedChats.size} archived chat(s) are missing from the original. Check the source before continuing.`);
	const db = getAppDb(stage);
	// This is an unpublished restore in a private directory. Removing old rows
	// here prevents timestamp-based merging from reviving a deleted message.
	db.exec("DELETE FROM chat_image_snapshots; DELETE FROM chat_messages; DELETE FROM chats;");
	importLegacyJsonToSqlite(incoming, db);
	for (const table of ["goals", "evidence", "exam_simulations", "competencies"]) {
		for (const row of db.prepare("SELECT id FROM " + table).all()) items.push({ kind: table, id: String(row.id), result: "usable", reason: "Restored from fork archive" });
	}
	return { items, warnings };
}

async function bringBack(source: string, bundle: string | undefined, target: string, revision?: string, signal?: AbortSignal) {
	const archive = bundle ? archiveFor(bundle) : undefined;
	const before = originalFiles(source);
	const current = createHash("sha256").update(before.hash + (archive?.hash ?? "")).digest("hex");
	if (revision && current !== revision) throw new Error("Source changed. Preview again.");
	const work = fs.mkdtempSync(path.join(path.dirname(target), ".return-"));
	const result = path.join(work, "result");
	const stage = path.join(result, "data");
	try {
		fs.mkdirSync(stage, { recursive: true });
		const boot = bootstrapProfileStorage(stage);
		if (!boot.ok) throw new Error(boot.error);
		let report;
		try {
			if (archive) await importBackupArchiveV2Async({ source: archive.file, dataDir: stage, mode: "replace" });
			report = applyOriginal(source, before.files, stage, work);
		} finally {
			closeAppDb(stage);
			boot.lease.release();
			forgetTransferSnapshot(stage);
		}
		if (!verifyDbIntegrity(resolveAppDbPath(stage)).ok) throw new Error("Invalid returned database.");
		if (!archive) report.warnings.push("Original only. No fork archive, goals, attachments or exam history will be restored.");
		if (originalFiles(source).hash !== before.hash || (bundle && archiveFor(bundle).hash !== archive?.hash)) {
			throw new Error("Source changed. Preview again.");
		}
		signal?.throwIfAborted();
		unused(target);
		if (revision) fs.renameSync(result, target);
		return { ...report, sourceVersion: targetVersion, targetVersion: pkg.version, revision: current };
	} finally {
		fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 });
	}
}

export async function switchProfile(input: Record<string, unknown>, signal?: AbortSignal) {
	const data = fs.realpathSync(PATHS.data);
	const root = path.join(path.dirname(data), ".lh-transfers-" + createHash("sha256").update(data).digest("hex").slice(0, 16));
	const { direction, revision } = input;
	if (direction !== "out" && direction !== "back" && direction !== "first") throw new Error("Invalid direction.");
	if (revision !== undefined && (typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision))) throw new Error("Invalid preview.");
	const target = path.join(root, (direction === "out" ? "original-" : "fork-") + name(input.name));
	const bundle = direction === "back" ? path.join(root, "original-" + name(input.from)) : undefined;
	const source = direction === "out" ? data : bundle ? path.join(bundle, "data") : process.env.LH_UPSTREAM_PROFILE;
	if (!source || !path.isAbsolute(source)) throw new Error("Set LH_UPSTREAM_PROFILE on the server to the original data directory first.");
	if (direction === "first") {
		checked(source, true);
		const relative = path.relative(fs.realpathSync(source), root);
		if (!relative || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep))) {
			throw new Error("Choose a separate original profile outside the transfer folder.");
		}
	}
	if (!fs.existsSync(root)) fs.mkdirSync(root, { mode: 0o700 });
	checked(root, true);
	unused(target);
	signal?.throwIfAborted();
	const report = direction !== "out" ? await bringBack(source, bundle, target, revision, signal)
		: revision ? exportUpstreamTransfer(data, target, revision, signal, true) : previewUpstreamTransfer(data);
	return { ...report, source, destination: path.join(target, "data"), userData: target, completed: !!revision };
}
