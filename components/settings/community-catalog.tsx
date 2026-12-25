"use client";

import { useEffect, useRef, useState } from "react";
import type { CommunityCatalogEntry, PluginInfo } from "@/src/core";
import { Button } from "@/components/ui/button";

type Load = (signal: AbortSignal) => Promise<CommunityCatalogEntry[]>;

export async function catalogRequest(body: object, signal: AbortSignal) {
	const response = await fetch("/api/plugins", {
		method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal,
	});
	const result = await response.json();
	if (!response.ok) throw new Error(result.error ?? "Catalog request failed");
	return result;
}

export function CatalogAction({ action, selection, refresh }: {
	action: "install" | "update" | "remove";
	selection: { id: string; repository: string; version: string; sha256?: string; revision?: string };
	refresh: () => Promise<void>;
}) {
	const [confirm, setConfirm] = useState(false);
	const [busy, setBusy] = useState(false);
	const [message, setMessage] = useState("");
	const pending = useRef<AbortController | null>(null);
	useEffect(() => () => pending.current?.abort(), []);
	const title = action === "install" ? "Install" : action === "update" ? "Update" : "Remove";
	async function run() {
		const controller = new AbortController();
		pending.current = controller;
		setBusy(true);
		setMessage("");
		try {
			await catalogRequest({ action, ...selection }, controller.signal);
			setMessage(action === "update" ? "Restart LearnHarness before enabling this version." : action === "install" ? "Installed and disabled." : "Removed. Data kept.");
		} catch (error) {
			setMessage(controller.signal.aborted ? "Request cancelled. Check the installed version." : error instanceof Error ? error.message : "Request failed");
		} finally {
			await refresh();
			setBusy(false);
			setConfirm(false);
		}
	}
	return <div className="space-y-2 text-sm">
		{confirm && <p>{selection.id} · {selection.version} · github.com/{selection.repository}. {action === "remove"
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

export function CommunityCatalog({ load, installed = [], refresh }: { load: Load; installed?: PluginInfo[]; refresh?: () => Promise<void> }) {
	const request = useRef<AbortController | null>(null);
	const [state, setState] = useState<"off" | "loading" | "offline" | CommunityCatalogEntry[]>("off");
	const [search, setSearch] = useState("");
	useEffect(() => () => request.current?.abort(), []);

	async function open() {
		request.current?.abort();
		const controller = new AbortController();
		request.current = controller;
		setState("loading");
		try {
			const entries = await load(controller.signal);
			if (!controller.signal.aborted) setState(entries);
		} catch {
			if (!controller.signal.aborted) setState("offline");
		}
	}
	function close() {
		request.current?.abort();
		setSearch("");
		setState("off");
	}
	const query = search.trim().toLowerCase();
	const matches = Array.isArray(state) && state.filter(row =>
		[row.name, row.author, row.id, row.repository, row.description].some(s => s.toLowerCase().includes(query)));

	return <div className="space-y-2 border-y border-border/60 py-3 text-sm" data-testid="community-catalog">
		<h3 className="font-medium">Community catalog</h3>
		<p className="text-muted-foreground">Browse listings from learnharness.ai. Browsing downloads metadata only.</p>
		<Button type="button" className="min-h-11" variant="outline" onClick={state === "off" ? open : close}>
			{state === "off" ? "Browse catalog" : "Turn off catalog"}
		</Button>
		{state === "loading" && <p role="status">Loading catalog…</p>}
		{state === "offline" && <>
			<p role="alert">Catalog unavailable. Installed plugins are still available below.</p>
			<Button type="button" className="min-h-11" variant="outline" onClick={open}>Try again</Button>
		</>}
		{matches && <>
			<input type="search" aria-label="Search catalog" placeholder="Search by plugin or author"
				className="block min-h-11 w-full rounded-md border bg-background px-3 text-base"
				value={search} onChange={event => setSearch(event.target.value)} />
			<p role="status" className="text-muted-foreground">{matches.length ? `${matches.length} results` : "No matching plugins."}</p>
			<div className="max-h-[45dvh] overflow-y-auto [overflow-wrap:anywhere]">
				{matches.map(row => {
					const local = installed.find(plugin => plugin.id === row.id);
					const update = local?.repository === row.repository && local.manifest && row.release &&
						row.release.version.localeCompare(local.manifest.version, "en", { numeric: true }) > 0;
					return <details key={row.id} className="border-t border-border/60">
					<summary className="min-h-11 cursor-pointer py-3">
						<bdi className="font-medium">{row.name}</bdi> · <bdi>{row.author}</bdi>
						{row.reason && <span className="block text-muted-foreground">{row.reason}</span>}
					</summary>
					<div className="space-y-2 pb-3">
						<p dir="auto">{row.description}</p>
						<p>Source · github.com/{row.repository}</p>
						{row.release && <p>Version {row.release.version} · API {row.release.apiVersion} · Minimum LearnHarness {row.release.minAppVersion}</p>}
						{!row.reason && <p className="text-muted-foreground">Version requirements met. Plugin behavior has not been verified.</p>}
						{refresh && row.release && row.sha256 && !row.reason && (!local || update) && (local?.enabled || local?.error
							? <p>Disable the plugin and resolve any pending changes before updating.</p>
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
