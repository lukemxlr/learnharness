import { z } from "zod";
import { parsePluginHostVersion, PLUGIN_API_VERSION, PLUGIN_ID_PATTERN } from "./plugins.ts";

export const COMMUNITY_ZIP_LIMIT = 16 * 1024 * 1024;
export const repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
export const checksumPattern = /^[a-f0-9]{64}$/;
const version = z.string().regex(/^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/);
const release = z.object({
	version, minAppVersion: version, apiVersion: z.int().positive(),
	publishedAt: z.iso.datetime({ precision: 0 }),
	tag: z.string(), asset: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,123}\.zip$/),
	sha256: z.string().regex(checksumPattern),
}).refine(r => r.tag === r.version || r.tag === "v" + r.version);
const listing = z.object({
	id: z.string().max(80).regex(PLUGIN_ID_PATTERN),
	name: z.string().max(128).trim().min(1), author: z.string().max(128).trim().min(1),
	description: z.string().max(512).trim().min(1),
	repository: z.string().regex(repositoryPattern),
	categories: z.array(z.string().trim().min(1).max(48)).max(8).catch([]),
	declaredAccess: z.array(z.string().trim().min(1).max(160)).max(16).catch([]),
	screenshots: z.array(z.string().max(512)).max(6).catch([]),
	releases: z.array(release).max(24),
});
const feed = z.object({ schemaVersion: z.literal(1), plugins: z.array(listing).max(256) });

export function compareCommunityVersions(a: string, b: string) {
	const left = a.split(".").map(BigInt), right = b.split(".").map(BigInt);
	for (let i = 0; i < 3; i++) {
		if (left[i] !== right[i]) return left[i]! > right[i]! ? 1 : -1;
	}
	return 0;
}

export function parseCommunityFeed(data: unknown, appVersion: string, coreIds: readonly string[]) {
	const host = parsePluginHostVersion(appVersion);
	const ids = new Set(coreIds);
	function reason(r: z.infer<typeof release>) {
		if (r.apiVersion !== PLUGIN_API_VERSION) return `Requires plugin API ${r.apiVersion}. This app supports API ${PLUGIN_API_VERSION}.`;
		const order = compareCommunityVersions(host.core, r.minAppVersion);
		if (order < 0) return `Requires LearnHarness ${r.minAppVersion} or newer. Current version is ${appVersion}.`;
		return null;
	}
	return feed.parse(data).plugins.map(({ releases, ...info }) => {
		if (ids.has(info.id) || new Set(releases.map(r => r.version)).size !== releases.length) {
			throw new Error("Reserved or duplicate catalog entry");
		}
		ids.add(info.id);
		releases.sort((a, b) => compareCommunityVersions(b.version, a.version));
		const selected = releases.find(r => !reason(r)) ?? releases[0];
		const screenshots = info.screenshots.filter(value => {
			try {
				const url = new URL(value);
				return url.protocol === "https:" && !url.username && !url.password && !url.port &&
					!url.search && !url.hash && /\.(png|jpe?g|webp)$/i.test(url.pathname) &&
					((url.hostname === "raw.githubusercontent.com" && url.pathname.startsWith("/" + info.repository + "/")) ||
						(url.hostname === "learnharness.ai" && url.pathname.startsWith("/screenshots/")));
			} catch { return false; }
		});
		const details = { ...info, screenshots, versions: releases.map(r => r.version) };
		if (!selected) return { ...details, release: null, reason: "No release published." };
		const { version, apiVersion, minAppVersion } = selected;
		return { ...details, sha256: selected.sha256, tag: selected.tag, asset: selected.asset, release: { version, apiVersion, minAppVersion }, reason: reason(selected) };
	});
}

export type CommunityCatalogEntry = ReturnType<typeof parseCommunityFeed>[number];
