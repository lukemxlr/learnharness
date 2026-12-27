"use client";

import { startWhenActive } from "@/components/document-start";
import { useCallback, useEffect, useState } from "react";
import { ANTIGRAVITY_MINIMUM_VERSION, parseAntigravityVersion, type AntigravityStatus, type ModelCatalogHttpRefreshResponse, type ModelCatalogHttpResponse, type ModelCatalogRefreshOutcome } from "@/src/core";
import { onSettingsSaved } from "@/components/settings-signal";

// Shared stale-while-revalidate catalog. Metadata refreshes retain the last
// good snapshot; connection changes clear selectable models immediately.
let catalogCache: ModelCatalogHttpResponse | undefined;
let catalogError = false;
let catalogInflight: Promise<void> | undefined;
let catalogGeneration = 0;
let stopCatalogSignals: (() => void) | undefined;
const catalogReaders = new Set<() => void>();
const publishCatalog = () => { for (const reader of catalogReaders) reader(); };

let antigravityStatusInflight: Promise<AntigravityStatus> | undefined;

/** Native metadata checks are separate from the shared picker GET. One
 * cold-start check can hydrate its cache without holding up other providers;
 * Settings and picker readers share the check already in flight. */
export function checkAntigravityStatus(force = true): Promise<AntigravityStatus> {
	return antigravityStatusInflight ??= fetch(force ? "/api/antigravity" : "/api/antigravity?refresh=cached", {
		cache: "no-store", headers: { "x-learnharness-antigravity": "1" },
	}).then(async (response) => {
		if (!response.ok) throw new Error("Antigravity status unavailable");
		const value = await response.json() as AntigravityStatus;
		if (!["not-found", "meets-minimum", "update-required", "version-unchecked"].includes(value.state)
			|| value.minimumVersion !== ANTIGRAVITY_MINIMUM_VERSION
			|| (value.version !== null && !parseAntigravityVersion(value.version))
			|| (value.modelCount !== undefined && (!Number.isSafeInteger(value.modelCount) || value.modelCount <= 0))
			|| (value.catalogError !== undefined && typeof value.catalogError !== "string")) throw new Error("Invalid Antigravity status");
		return value;
	}).finally(() => {
		antigravityStatusInflight = undefined;
		if (catalogReaders.size) fetchCatalog(true, false);
		else { catalogGeneration++; catalogInflight = undefined; catalogCache = undefined; }
	});
}

function acceptCatalog(catalog: ModelCatalogHttpResponse, discoverAntigravity = true): void {
	catalogCache = !discoverAntigravity && catalog.antigravityDiscoveryNeeded
		? { ...catalog, antigravityDiscoveryNeeded: undefined } : catalog;
	catalogError = false;
	publishCatalog();
	if (discoverAntigravity && catalog.antigravityDiscoveryNeeded) void checkAntigravityStatus(false).catch(() => {});
}

function fetchCatalog(revalidate = false, discoverAntigravity = true): void {
	if (revalidate) { catalogGeneration++; catalogInflight = undefined; }
	if (catalogInflight) return;
	const generation = catalogGeneration;
	catalogError = false;
	publishCatalog();
	catalogInflight = fetch("/api/models")
		.then((r) => { if (!r.ok) throw new Error(`catalog request failed: ${r.status}`); return r.json() as Promise<ModelCatalogHttpResponse>; })
		.then((c) => {
			if (generation === catalogGeneration) acceptCatalog(c, discoverAntigravity);
		})
		.catch(() => {
			if (generation === catalogGeneration) { catalogError = true; publishCatalog(); }
		})
		.finally(() => { if (generation === catalogGeneration) catalogInflight = undefined; });
}

export function forceRefreshCatalog(provider?: string): Promise<boolean> {
	const generation = ++catalogGeneration;
	catalogInflight = undefined;
	catalogError = false;
	publishCatalog();
	const run = fetch("/api/models/refresh", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(provider ? { provider } : {}),
	})
		.then((r) => {
			if (!r.ok) throw new Error(`catalog refresh failed: ${r.status}`);
			return r.json() as Promise<ModelCatalogHttpResponse>;
		})
		.then((c) => {
			if (generation === catalogGeneration) acceptCatalog(c);
			const errors = c.catalogErrors;
			if (!errors) return true;
			return provider ? !errors[provider] : !Object.values(errors).some(Boolean);
		})
		.catch(() => {
			// Retain last-known-good catalogCache on error.
			if (generation === catalogGeneration) {
				catalogError = true;
				publishCatalog();
			}
			return false;
		})
		.finally(() => {
			if (generation === catalogGeneration) catalogInflight = undefined;
		});
	catalogInflight = run.then(() => undefined);
	return run;
}

/** Status copy for the explicit pi.dev refresh, shared by the Agent
 *  settings row and the model menu's no-match state. */
export const CATALOG_REFRESH_MESSAGES: Record<ModelCatalogRefreshOutcome | "pending" | "failed", string> = {
	pending: "Refreshing…",
	updated: "Model catalog updated.",
	unchanged: "No catalog changes found.",
	"no-providers": "No configured providers support catalog refresh.",
	failed: "Could not refresh. Your current catalog is still available.",
};

/** Explicit user action (Agent settings row or the model menu's no-match
 *  state), separate from ordinary reads/rereads. */
export async function refreshRemoteModelCatalog() {
	const generation = catalogGeneration;
	const response = await fetch("/api/models", { method: "POST" });
	if (!response.ok) throw new Error("Model catalog refresh failed");
	const { outcome, catalog } = await response.json() as ModelCatalogHttpRefreshResponse;
	if (generation === catalogGeneration) {
		catalogGeneration++;
		catalogInflight = undefined;
		acceptCatalog(catalog);
	} else {
		// A settings/connection change superseded this response. Re-read the
		// local catalog instead of reviving a stale selection or connection.
		fetchCatalog(true);
	}
	return outcome;
}

export function useModelCatalog(): {
	catalog: ModelCatalogHttpResponse | undefined;
	failed: boolean;
	refresh: () => void;
	forceRefresh: (provider?: string) => Promise<boolean>;
} {
	const [snapshot, setSnapshot] = useState(() => ({ catalog: catalogCache, failed: catalogError }));
	useEffect(() => startWhenActive(() => {
		const first = catalogReaders.size === 0;
		const read = () => setSnapshot({ catalog: catalogCache, failed: catalogError });
		catalogReaders.add(read);
		if (first) {
			stopCatalogSignals = onSettingsSaved((section) => {
				if (section === "keys" || section === "claudeCode" || section === "antigravity") {
					catalogGeneration++; catalogInflight = undefined; catalogCache = undefined;
					fetchCatalog();
				} else if (section === "models") fetchCatalog(true);
			});
			fetchCatalog(true);
		} else fetchCatalog();
		read();
		return () => { catalogReaders.delete(read); if (!catalogReaders.size) { stopCatalogSignals?.(); stopCatalogSignals = undefined; } };
	}), []);
	const refresh = useCallback(() => fetchCatalog(true), []);
	const forceRefresh = useCallback((provider?: string) => forceRefreshCatalog(provider), []);
	return { ...snapshot, refresh, forceRefresh };
}
