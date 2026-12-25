import coreIds from "../../core-plugins.json";
import pkg from "../../package.json";
import { COMMUNITY_ZIP_LIMIT, parseCommunityFeed } from "../core/community-catalog.ts";
import { readBoundedJson } from "./custom-provider-body.ts";

export async function readCommunityCatalog(enabled: boolean, signal: AbortSignal, fetcher: typeof fetch) {
	if (!enabled) throw new Error("Catalog access is off");
	signal.throwIfAborted();
	const timeout = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
	const response = await fetcher("https://learnharness.ai/community-plugins.json", {
		credentials: "omit", cache: "no-store", redirect: "error", signal: timeout,
	});
	if (response.status !== 200 || response.redirected) {
		await response.body?.cancel();
		throw new Error("Catalog unavailable");
	}
	const data = await readBoundedJson(response, 256 * 1024);
	timeout.throwIfAborted();
	return parseCommunityFeed(data, pkg.version, coreIds);
}

// GitHub release redirects only. Adapted from LearnHarness v0.9.3.
const redirectCodes = new Set([301, 302, 303, 307, 308]);
const cdnHosts = new Set(["release-assets.githubusercontent.com", "objects.githubusercontent.com"]);
async function boundedBytes(fetcher: typeof fetch, url: string, limit: number, signal: AbortSignal): Promise<Buffer> {
	let target = new URL(url);
	for (let hops = 0; hops <= 3; hops++) {
		const response = await fetcher(target.href, { cache: "no-store", redirect: "manual", credentials: "omit", signal });
		if (redirectCodes.has(response.status)) {
			void response.body?.cancel().catch(() => {});
			const location = response.headers.get("Location");
			if (!location) throw new Error("Unexpected redirect");
			target = new URL(location, target);
			if (target.protocol !== "https:" || target.port || target.username || target.password || !cdnHosts.has(target.hostname)) throw new Error("Unexpected release asset host");
			continue;
		}
		if (response.redirected || response.status !== 200 || !response.body || Number(response.headers.get("content-length")) > limit) {
			void response.body?.cancel().catch(() => {});
			throw new Error("Download failed or exceeds the size limit");
		}
		const reader = response.body.getReader(), chunks: Uint8Array[] = [];
		let total = 0;
		try {
			while (true) {
				const next = await reader.read();
				if (next.done) break;
				if ((total += next.value.byteLength) > limit) throw new Error("Download exceeds the size limit");
				chunks.push(next.value);
			}
			return Buffer.concat(chunks, total);
		} finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
	}
	throw new Error("Too many release redirects");
}

export interface CatalogSelection { id: string; repository: string; version: string; sha256: string }

export async function downloadSelectedRelease(selection: CatalogSelection, signal: AbortSignal, fetcher: typeof fetch) {
	const entries = await readCommunityCatalog(true, signal, fetcher);
	const listing = entries.find(item => item.id === selection.id && item.repository === selection.repository);
	if (!listing?.release || listing.reason || listing.release.version !== selection.version || listing.sha256 !== selection.sha256) {
		throw new Error("Catalog selection changed or incompatible. Refresh the catalog.");
	}
	const { id, repository, tag, asset, release, sha256 } = listing;
	const timeout = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
	timeout.throwIfAborted();
	const url = `https://github.com/${repository}/releases/download/${tag}/${asset}`;
	const zip = await boundedBytes(fetcher, url, COMMUNITY_ZIP_LIMIT, timeout);
	timeout.throwIfAborted();
	return { zip, selected: { id, repository, ...release, sha256 } };
}
