/**
 * One-time backfill: wipe the legacy ledgers and re-extract every chat with
 * the redesigned pipeline (vision §1, commit b07c907). Run from the master
 * tree only — data never crosses trees:
 *
 *   npx tsx --env-file=.env.local scripts/backfill-graph.ts
 *
 * The script bootstraps profile storage explicitly (v0.9 SQLite is the only
 * chat source), reads chats via `stores.chatStore`, and always closes SQLite
 * handles + releases `.profile.lock` in its `finally` block — so it neither
 * uses a stale filesystem adapter nor leaves a lock behind.
 */
import { pathToFileURL } from "node:url";
import path from "node:path";
import { PATHS } from "../config.ts";
import { createExtractionPipeline } from "../src/agent/subagents/extraction.ts";
import { getGraph } from "../src/core/graph.ts";
import { bootstrapProfileStorage } from "../src/server/profile-bootstrap.ts";
import { effectiveSettings, stores } from "../src/server/stores.ts";
import { graphStore } from "../src/store/graph.ts";
import { closeAllAppDbs } from "../src/store/sqlite/db.ts";
import { releaseAllProfileLocks } from "../src/store/sqlite/profile-lock.ts";

export interface RunBackfillGraphOptions {
	onlyChatId?: string;
	dataDir?: string;
	createPipeline?: typeof createExtractionPipeline;
}

/**
 * Run the graph backfill against one bootstrapped profile.
 *
 * Exported so tests can import it without triggering the direct-CLI `main()`.
 * The profile is bootstrapped exactly once, chats are read from the v0.9
 * SQLite chat store, and all database handles + the shared owner lease are
 * released on both success and failure.
 */
export async function runBackfillGraph(options: RunBackfillGraphOptions = {}): Promise<void> {
	const dataDir = options.dataDir ?? PATHS.data;
	try {
		const boot = bootstrapProfileStorage(dataDir);
		if (!boot.ok) {
			throw new Error(
				`Profile bootstrap failed (code=${boot.code}): ${boot.error}` +
					(boot.lockPath ? ` [lockPath=${boot.lockPath}]` : ""),
			);
		}

		const { chatStore } = stores;
		const only = options.onlyChatId;
		const chats = only ? chatStore.listChats().filter((c) => c.id === only) : chatStore.listChats();
		console.log(`[backfill] ${chats.length} chats to extract`);
		const pipeline = (options.createPipeline ?? createExtractionPipeline)({
			chatStore,
			graphStore,
			// Live budget: the graph section's setting, same as the app's trigger
			getChunkTokens: () => effectiveSettings().graph.extractionChunkTokens,
		});
		for (const chat of chats) {
			const t0 = Date.now();
			try {
				const stats = await pipeline.runExtraction(chat.id);
				console.log(
					`[backfill] ${chat.id} (${chat.title.slice(0, 40)}): ` +
						`${stats.nodes} nodes, ${stats.chains ?? 0} chains in ${((Date.now() - t0) / 1000).toFixed(1)}s`,
				);
			} catch (err) {
				console.error(`[backfill] ${chat.id} FAILED:`, err);
			}
		}
		const graph = getGraph(graphStore);
		console.log(
			`[backfill] done: ${graph.nodes.length} nodes, ${graph.chains.length} chains`,
		);
	} finally {
		try {
			closeAllAppDbs();
		} finally {
			releaseAllProfileLocks();
		}
	}
}

function isDirectExecution(): boolean {
	const entry = process.argv[1];
	if (!entry) return false;
	try {
		return pathToFileURL(path.resolve(entry)).href === import.meta.url;
	} catch {
		return false;
	}
}

if (isDirectExecution()) {
	runBackfillGraph({ onlyChatId: process.argv[2] }).catch((err) => {
		console.error("[backfill] FAILED:", err instanceof Error ? err.message : err);
		process.exitCode = 1;
	});
}
