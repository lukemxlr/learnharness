"use client";

import { useEffect, useRef, useState } from "react";
import type { CommunityCatalogEntry, PluginInfo } from "@/src/core";
import { Button } from "@/components/ui/button";

import { FavoriteButton, type Favorites } from "./plugin-favorites";

export async function catalogRequest(body: object, signal: AbortSignal) {
	const response = await fetch("/api/plugins", {
		method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal,
	});
	const result = await response.json();
	if (!response.ok) throw new Error(result.error ?? "Catalog request failed");
	return result;
}

export function CatalogAction({ action, selection, refresh }: {
	action: "install" | "update" | "remove" | "rollback";
	selection: { id: string; repository: string; version: string; sha256?: string; revision?: string };
	refresh: () => Promise<void>;
}) {
	const [confirm, setConfirm] = useState(false);
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState("");
	const pending = useRef<AbortController | null>(null);
	useEffect(() => () => pending.current?.abort(), []);
	const title = action === "rollback" ? `Restore version ${selection.version}` : action === "install" ? "Install" : action === "update" ? "Update" : "Remove";
	async function run() {
		const controller = new AbortController();
		pending.current = controller;
		setBusy(true);
		setMessage("");
		try {
			await catalogRequest({ action, ...selection }, controller.signal);
			setMessage(action === "update" || action === "rollback" ? "Restart LearnHarness before enabling this version." : action === "install" ? "Installed and disabled." : "Removed. Data kept.");
		} catch (error) {
			setMessage(controller.signal.aborted ? "Request cancelled. Check the installed version." : error instanceof Error ? error.message : "Request failed");
		} finally {
			await refresh();
			setBusy(false);
			setConfirm(false);
		}
	}
	return <div className="space-y-2 text-sm">
		{confirm && <p>{selection.id} · {selection.version} · github.com/{selection.repository}. {action === "rollback"
			? "Replace the installed code with this local copy and leave it disabled. Saved data stays unchanged. Older code may not understand newer data. Restart LearnHarness before enabling."
			: action === "remove"
			? "Only the installed build will be removed. Your data stays on this computer."
			: "Enabling this plugin runs code on the host computer with file and network access. A matching checksum does not establish trust."}</p>}
		<div className="flex flex-wrap gap-2">
			<Button type="button" className="min-h-11" variant="outline" disabled={busy} onClick={() => confirm ? void run() : setConfirm(true)}>
				{confirm ? `Confirm ${action}` : title}
			</Button>
			{confirm && <Button type="button" className="min-h-11" variant="outline" onClick={() => busy ? pending.current?.abort() : setConfirm(false)}>Cancel</Button>}
		</div>
		{message && <p role="status">{message}</p>}
	</div>;
}

export function useCommunityCatalog() {
	const request = useRef<AbortController | null>(null);
	const [state, setState] = useState<"off" | "loading" | "offline" | CommunityCatalogEntry[]>("off");
	useEffect(() => () => request.current?.abort(), []);

	async function open() {
		request.current?.abort();
		const controller = new AbortController();
		request.current = controller;
		setState("loading");
		try {
			const entries = await catalogRequest({ action: "browse" }, controller.signal);
			if (!controller.signal.aborted) setState(entries);
		} catch {
			if (!controller.signal.aborted) setState("offline");
		}
	}
	function close() {
		request.current?.abort();
		setState("off");
	}
	return { state, open, close };
}

function Screenshots({ row }: { row: CommunityCatalogEntry }) {
	const [show, setShow] = useState(false);
	if (!row.screenshots.length) return <p>Screenshots unavailable.</p>;
	if (typeof window !== "undefined" && window.lh?.isRemoteMode) {
		// The remote renderer permits only same-origin images. Keep that policy intact.
		return <div className="flex flex-wrap gap-3">{row.screenshots.map((url, i) =>
			<a key={i} href={url} target="_blank" rel="noopener noreferrer" className="py-3 underline">
				Open screenshot {i + 1} in browser
			</a>)}</div>;
	}
	return <div>
		<Button type="button" variant="outline" aria-expanded={show} onClick={() => setShow(!show)}>
			{show ? "Hide screenshots" : "Load external screenshots"}
		</Button>
		{show && row.screenshots.map((url, i) =>
			// eslint-disable-next-line @next/next/no-img-element -- direct, opt-in request to a validated origin only
			<img key={i} src={url} referrerPolicy="no-referrer" crossOrigin="anonymous" alt={`${row.name} screenshot ${i + 1}`}
				className="mt-2 max-h-80 max-w-full rounded-lg object-contain" />)}
	</div>;
}

function canUpdate(row: CommunityCatalogEntry, local?: PluginInfo) {
	return local?.origin === "community" && local.repository === row.repository && local.manifest && row.release &&
		!row.reason && row.release.version.localeCompare(local.manifest.version, "en", { numeric: true }) > 0;
}

export function CommunityCatalog({ catalog, installed, refresh, updates, favorites }: {
	catalog: ReturnType<typeof useCommunityCatalog>;
	installed: PluginInfo[];
	refresh: () => Promise<void>;
	updates: boolean;
	favorites: Favorites;
}) {
	const { state, open, close } = catalog;
	const [search, setSearch] = useState("");
	const [category, setCategory] = useState("");
	const [status, setStatus] = useState("");
	const [onlyFavorites, setOnlyFavorites] = useState(false);
	const query = search.trim().toLowerCase();
	const rows = Array.isArray(state) ? state : [];
	const categories = [...new Set(rows.flatMap(row => row.categories))].sort();
	const matches = Array.isArray(state) && rows.filter(row => {
		const local = installed.find(item => item.id === row.id);
		return (!updates || canUpdate(row, local)) &&
			(!onlyFavorites || favorites.items.includes(row.repository + "/" + row.id)) &&
			(!category || row.categories.includes(category)) &&
			(!status || (status === "compatible" ? !row.reason : status === "installed" ? !!local : !local)) &&
			[row.name, row.author, row.id, row.repository, row.description, ...row.categories].some(s => s.toLowerCase().includes(query));
	});

	return <div className="space-y-2 border-y border-border/60 py-3 text-sm" data-testid="community-catalog">
		<h3 className="font-medium">{updates ? "Community updates" : "Community catalog"}</h3>
		<p className="text-muted-foreground">Browse listings from learnharness.ai. Browsing downloads metadata only.</p>
		<Button type="button" className="min-h-11" variant="outline" onClick={state === "off" ? open : () => { close(); setSearch(""); setCategory(""); setStatus(""); setOnlyFavorites(false); }}>
			{state === "off" ? "Browse catalog" : "Turn off catalog"}
		</Button>
		{state === "loading" && <p role="status">Loading catalog…</p>}
		{state === "offline" && <>
			<p role="alert">Catalog unavailable. Manage local plugins under Installed.</p>
			<Button type="button" className="min-h-11" variant="outline" onClick={open}>Try again</Button>
		</>}
		{matches && <>
			<input type="search" aria-label="Search catalog" placeholder="Search by plugin or author"
				className="block min-h-11 w-full rounded-md border bg-background px-3 text-base"
				value={search} onChange={event => setSearch(event.target.value)} />
			<div className="flex flex-wrap gap-2">
				<select aria-label="Category" className="min-h-11 max-w-full rounded-lg border bg-background px-2" value={category} onChange={event => setCategory(event.target.value)}>
					<option value="">All categories</option>
					{categories.map(item => <option key={item}>{item}</option>)}
				</select>
				{!updates && <select aria-label="Catalog status" className="min-h-11 rounded-lg border bg-background px-2" value={status} onChange={event => setStatus(event.target.value)}>
					<option value="">All listings</option><option value="compatible">Compatible</option>
					<option value="installed">Installed</option><option value="new">Not installed</option>
				</select>}
				<label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={onlyFavorites} onChange={e => setOnlyFavorites(e.target.checked)} />Favorites only</label>
			</div>
			<p role="status" className="text-muted-foreground">{matches.length ? `${matches.length} results` : "No matching plugins."}</p>
			<div className="max-h-[45dvh] overflow-y-auto [overflow-wrap:anywhere]">
				{matches.map(row => {
					const local = installed.find(plugin => plugin.id === row.id);
					const update = canUpdate(row, local);
					return <details key={row.id + row.repository} className="border-t border-border/60">
					<summary className="min-h-11 cursor-pointer py-3">
						<bdi className="font-medium">{row.name}</bdi> · <bdi>{row.author}</bdi>
						{update && <span className="block text-primary">{local?.error ||
							`Update available · ${local?.manifest?.version} → ${row.release?.version}`}</span>}
						{row.reason && <span className="block text-muted-foreground">{row.reason}</span>}
					</summary>
					<div className="space-y-2 pb-3">
						<FavoriteButton favorites={favorites} id={row.repository + "/" + row.id} name={row.name} />
						<p dir="auto">{row.description}</p>
						<p>Categories · {row.categories.join(", ") || "Not listed"}</p>
						<p>Declared access · {row.declaredAccess.join(", ") || "Not declared"}</p>
						<p className="text-muted-foreground">Authors supply these declarations. LearnHarness does not enforce them as limits.</p>
						<Screenshots row={row} />
						{row.versions.length > 0 && <p>Version history · {row.versions.join(", ")}</p>}
						<p>Source · github.com/{row.repository}</p>
						{row.release && <p>Version {row.release.version} · API {row.release.apiVersion} · Minimum LearnHarness {row.release.minAppVersion}</p>}
						{!row.reason && <p className="text-muted-foreground">Version requirements met. Plugin behavior has not been verified.</p>}
						{row.release && row.sha256 && !row.reason && !local?.error && (!local || update) && (local?.enabled || local?.pausedBySafeMode
							? <p>{local.pausedBySafeMode ? "Under Installed, choose “Keep disabled after restart” before updating." : "Disable the plugin before updating."}</p>
							: <CatalogAction key={row.sha256 + (local?.revision ?? "")} action={local ? "update" : "install"} refresh={refresh}
								selection={{ id: row.id, repository: row.repository, version: row.release.version, sha256: row.sha256, revision: local?.revision }} />)}
						{local && local.repository !== row.repository && <p>This ID belongs to another installation.</p>}
					</div>
				</details>;
				})}
			</div>
		</>}
	</div>;
}
