"use client";

import { CatalogAction, useCommunityCatalog, CommunityCatalog } from "./community-catalog";
import { useState } from "react";
import { FavoriteButton, usePluginFavorites, type Favorites } from "./plugin-favorites";
import { RefreshCw, Settings } from "lucide-react";
import { PluginIdentityIcon } from "@/components/plugin-icon";
import { usePlugins } from "@/components/plugins";
import type { FrontendPlugin } from "@/components/plugin-manager";
import { Button } from "@/components/ui/button";
import { SettingsRow, SettingsSection, Toggle } from "./controls";

export const PLUGIN_TRUST_WARNING = "Only enable plugins you trust. Plugins run trusted local code with broad file and network access; they are not sandboxed. A broken plugin may require restarting LearnHarness.";

const tabs = { installed: "Installed", core: "Core plugins", community: "Community", updates: "Updates" };
type Tab = keyof typeof tabs;
const keys = Object.keys(tabs) as Tab[];

function favoriteId({ info }: FrontendPlugin) {
	return (info.repository ?? info.origin) + "/" + info.id;
}

export function PluginsSection({ onOpenSettings, origin = "installed" }: {
	onOpenSettings?: (pluginId: string) => void;
	origin?: Tab;
}) {
	const { manager, snapshot } = usePlugins();
	const [tab, setTab] = useState<Tab>(origin);
	const [search, setSearch] = useState("");
	const [status, setStatus] = useState("");
	const [source, setSource] = useState("");
	const [onlyFavorites, setOnlyFavorites] = useState(false);
	const favorites = usePluginFavorites();
	const catalog = useCommunityCatalog();
	const core = tab === "core";
	const remote = tab === "community" || tab === "updates";
	const plugins = snapshot.plugins.filter(plugin => {
		const { info, error } = plugin;
		const state = error || info.error ? "error" : info.enabled ? "enabled" : "disabled";
		return (!core || info.origin === "core") && (!source || info.origin === source) &&
			(!status || status === state) && (!onlyFavorites || favorites.items.includes(favoriteId(plugin))) &&
			[info.id, info.repository, info.manifest?.name, info.manifest?.description, info.manifest?.author]
				.some(value => value?.toLowerCase().includes(search.trim().toLowerCase()));
	});
	function select(next: Tab) {
		setTab(next);
		setSearch("");
		setStatus("");
		setSource("");
		setOnlyFavorites(false);
	}
	return <SettingsSection title="Plugins" testid={core ? "section-core-plugins" : "section-plugins"}>
		<div role="tablist" aria-label="Plugin views" className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1 sm:grid-cols-4">
			{keys.map((key, index) => <button key={key} type="button" role="tab" id={"plugins-tab-" + key}
				data-testid={"plugins-tab-" + key} aria-controls="plugins-panel" aria-selected={tab === key} tabIndex={tab === key ? 0 : -1}
				className="min-h-11 rounded-lg px-1 text-sm font-medium text-muted-foreground aria-selected:bg-background aria-selected:text-foreground aria-selected:shadow-sm"
				onClick={() => select(key)} onKeyDown={event => {
					const next = event.key === "ArrowRight" ? (index + 1) % keys.length : event.key === "ArrowLeft" ? (index + keys.length - 1) % keys.length :
						event.key === "Home" ? 0 : event.key === "End" ? keys.length - 1 : -1;
					if (next < 0) return;
					event.preventDefault();
					select(keys[next]!);
					event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
				}}>{tabs[key]}</button>)}
		</div>
		<div id="plugins-panel" role="tabpanel" aria-labelledby={"plugins-tab-" + tab} className="min-w-0 space-y-3">
		{snapshot.safeMode && <p role="status" className="rounded-lg border p-3 text-sm">Safe mode · Community plugins are paused. Restart normally to resume saved choices.</p>}
		{tab === "installed" && <details className="text-sm">
			<summary className="min-h-11 cursor-pointer py-3 font-medium">Troubleshoot plugins</summary>
			<p>In the local desktop app, choose “Restart without Community plugins” from the app menu. If startup fails, launch with <code>--plugin-safe-mode</code>. For a server, set <code>LH_PLUGIN_SAFE_MODE=1</code> before starting it.</p>
			<p>Open a plugin’s diagnostics below. Disable the affected plugin before restarting normally. Catalog updates can keep one local version for recovery.</p>
		</details>}
		{!core && <p className="font-prose text-sm text-muted-foreground">{PLUGIN_TRUST_WARNING}</p>}
		{(core || tab === "updates") && <p className="text-sm text-muted-foreground">Core plugins update with LearnHarness.</p>}
		{favorites.temporary && <p role="status">Favorites are available only until this panel closes.</p>}
		{remote ? snapshot.catalogAvailable && manager ?
			<CommunityCatalog key={tab} catalog={catalog} installed={snapshot.plugins.map(plugin => plugin.info)}
				updates={tab === "updates"} favorites={favorites} refresh={() => manager.reload()} />
			: <p role="status">The community catalog is off on this server. Manage local plugins under Installed.</p>
		: <>
		<input type="search" aria-label="Search installed plugins" placeholder="Search by plugin or author"
			className="min-h-11 w-full rounded-lg border bg-background px-3 text-base" value={search} onChange={event => setSearch(event.target.value)} />
		<div className="flex flex-wrap gap-2 text-sm">
			<select aria-label="Plugin status" value={status} onChange={e => setStatus(e.target.value)} className="min-h-11 rounded-lg border bg-background px-2">
				<option value="">All statuses</option><option value="enabled">Enabled</option><option value="disabled">Disabled</option><option value="error">Error</option>
			</select>
			{!core && <select aria-label="Plugin origin" value={source} onChange={e => setSource(e.target.value)} className="min-h-11 rounded-lg border bg-background px-2">
				<option value="">All origins</option><option value="core">Core</option><option value="community">Community</option>
			</select>}
			<label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={onlyFavorites} onChange={e => setOnlyFavorites(e.target.checked)} />Favorites only</label>
		</div>
		<p className="text-xs text-muted-foreground">Disabling a plugin keeps its saved data. Favorites stay in this browser or app.</p>
		{!core && <>
		<details data-testid="plugin-install-help" className="text-xs text-muted-foreground">
			<summary className="w-fit cursor-pointer list-none text-muted-foreground underline underline-offset-2 hover:text-foreground [&::-webkit-details-marker]:hidden">How to install a plugin</summary>
			<ol className="mt-2 list-decimal space-y-2 pl-5">
				<li>Clone or copy the plugin into the directory below, using its plugin ID as the folder name.</li>
				<li>For source projects, follow the repository’s dependency setup and run <code>npm run build</code>. Prebuilt packages already contain <code>dist/manifest.json</code> and need no build.</li>
				<li>Refresh the list, then enable the plugin. New plugins are disabled by default.</li>
				<li>Restart LearnHarness after changing loaded code. Preserve <code>data/</code> beside <code>dist/</code> when updating.</li>
			</ol>
		</details>
		<div data-testid="plugin-authoring-help" className="space-y-2 border-t border-border/60 pt-3">
			<h3 className="text-xs uppercase tracking-widest">Build a plugin</h3>
			<p className="font-prose text-sm text-muted-foreground">Download the authoring skill for your coding agent.</p>
			<Button variant="outline" size="sm" asChild><a href="/plugin-authoring/learnharness-plugins.zip" download={`learnharness-plugins-${process.env.LH_VERSION ?? "authoring"}.zip`} data-testid="download-plugin-authoring">Download authoring skill</a></Button>
		</div>
		<div data-testid="plugin-directory" className="border-t border-border/60 pt-3">
			<p className="text-xs text-muted-foreground">Plugins directory</p>
			<div className="mt-1 flex items-center gap-3">
				<code className="min-w-0 flex-1 break-all text-xs select-text">{snapshot.directory}</code>
				<Button variant="outline" size="icon-sm" aria-label="Refresh plugins" title="Refresh plugins" aria-busy={snapshot.refreshing}
					disabled={!manager || snapshot.refreshing || snapshot.plugins.some(plugin => plugin.busy)} onClick={() => void manager?.refresh()}>
					<RefreshCw aria-hidden="true" className={snapshot.refreshing ? "animate-spin" : undefined} />
				</Button>
			</div>
		</div>
		{snapshot.conflicts.map(conflict => <p role="alert" key={conflict.id} className="break-words text-xs text-destructive">{conflict.error}</p>)}
		</>}
		{snapshot.error && <p role="alert" className="text-xs text-destructive">{snapshot.error}</p>}
		{snapshot.loading ? <p role="status" className="text-xs text-muted-foreground">Loading plugins…</p>
			: plugins.length === 0 ? <p className="text-xs text-muted-foreground">No matching plugins.</p>
				: plugins.map(plugin => <PluginRow favorites={favorites} key={plugin.info.id} plugin={plugin}
					onSettings={() => onOpenSettings?.(plugin.info.id)} />)}
		</>}
		</div>
	</SettingsSection>;
}

function PluginRow({ plugin, onSettings, favorites }: { favorites: Favorites; plugin: FrontendPlugin; onSettings: () => void }) {
	const { manager, snapshot } = usePlugins();
	const { info } = plugin;
	const name = info.manifest?.name ?? info.id;
	const nameWithIcon = <span className="inline-flex min-w-0 items-center gap-2"><PluginIdentityIcon info={info} className="size-4 shrink-0 text-muted-foreground" /><span className="min-w-0 break-words">{name}</span></span>;
	return <div className="border-t border-border/60 pt-3" data-testid={`plugin-${info.id}`}>
		{info.repository && <p className="break-all text-sm">Source · github.com/{info.repository}. Enabling runs code on the host computer with file and network access.</p>}
		<SettingsRow label={nameWithIcon} hint={[info.origin === "core" ? "Core" : "Community", info.manifest?.version, info.manifest?.author, plugin.busy ? "Saving…" : plugin.error ? "Error" : plugin.phase === "loading" ? "Loading…" : info.enabled ? "Enabled" : "Disabled"].filter(Boolean).join(" · ")}>
			<div className="flex shrink-0 items-center gap-2">
				<FavoriteButton favorites={favorites} id={favoriteId(plugin)} name={name} />
				{info.enabled && <button type="button" aria-label={`Settings for ${name}`} title={`Settings for ${name}`}
					className="flex size-7 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					onClick={onSettings}><Settings className="size-3.5" aria-hidden="true" /></button>}
				<Toggle label={`Enable ${name}`} checked={info.enabled} disabled={!manager || plugin.busy || snapshot.refreshing || (snapshot.safeMode && info.origin === "community") || (!info.enabled && (!info.manifest || !!(info.repository && info.error)))} onChange={enabled => void manager?.setEnabled(info.id, enabled)} />
			</div>
		</SettingsRow>
		{info.pausedBySafeMode && <Button variant="outline" disabled={!manager || plugin.busy || snapshot.refreshing}
			onClick={() => void manager?.setEnabled(info.id, false)}>Keep disabled after restart</Button>}
		<details className="text-sm [overflow-wrap:anywhere]" data-testid={`diagnostics-${info.id}`}>
			<summary className="min-h-11 cursor-pointer py-3">Diagnostics</summary>
			<p>{info.id} · {info.pausedBySafeMode ? "Paused by safe mode" : info.status}</p>
			{info.manifest && <p>Plugin API {info.manifest.apiVersion} · Minimum LearnHarness {info.manifest.minAppVersion}</p>}
			<p>Declared dependencies · {info.pluginDependencies?.map(id => {
				const dependency = snapshot.plugins.find(item => item.info.id === id);
				return `${id} (${dependency ? dependency.error ? "error" : dependency.info.status : "missing"})`;
			}).join(", ") || "None declared"}</p>
			<p>Declared access · {info.declaredAccess?.join(", ") || "Not declared"}</p>
			<p>Observed host calls this session · {info.observedCalls?.join(", ") || "None recorded"}</p>
			<p className="text-muted-foreground">Only selected host calls are recorded. Direct file and network access is not tracked. Declarations do not restrict access.</p>
			{info.origin === "community" && info.repository && snapshot.allowRollback && manager && info.previousVersion &&
				(info.enabled ? <p>Disable the plugin before restoring version {info.previousVersion}.</p> :
					<CatalogAction key={info.revision} action="rollback" refresh={() => manager.reload()}
						selection={{ id: info.id, repository: info.repository, revision: info.revision, version: info.previousVersion }} />)}
		</details>
		{info.origin === "community" && snapshot.catalogAvailable && manager && info.repository && info.manifest && !info.enabled && !info.error &&
			<CatalogAction key={info.revision} action="remove" refresh={() => manager.reload()}
				selection={{ id: info.id, repository: info.repository, revision: info.revision, version: info.manifest.version }} />}
		{info.manifest?.description && <p className="mt-1 font-prose text-sm text-muted-foreground">{info.manifest.description}</p>}
		<p className="mt-1 text-xs text-muted-foreground">{info.origin === "core" ? "Bundled with LearnHarness" : info.repository ? "Catalog installation" : "Local installation"} · {info.manifest?.backend ? "Includes server code" : "No server entry declared"} · Access limits are not enforced.</p>
		{plugin.error && <p role="alert" className="mt-2 break-words text-xs text-destructive">{plugin.error}</p>}
	</div>;
}
