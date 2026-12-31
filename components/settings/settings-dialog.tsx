"use client";
import { signOutComposerDrafts } from "../composer-draft";
/**
 * THE SETTINGS DIALOG (settings-app wave, 2026-09-20): the thin settings
 * page graduated into the designed surface — a centered modal over
 * everything, left section nav + one scrolling content column.
 *
 * Owner decisions this wave:
 * - Dialog, not a page: opens over whatever screen you're on (the payoff:
 *   appearance edits restyle the chat LIVE behind the dialog). Escape,
 *   backdrop, and ✕ all close. Modal-only — /settings redirects, so
 *   nothing links into a dead surface.
 * - Left section nav in the app's mono chrome, with small decorative
 *   Lucide icons for the built-in sections; active = bg-accent. Icons
 *   inherit the row's color, without a separate palette.
 * - The dialog is surface-agnostic by construction: the sections talk to
 *   /api/settings* and localStorage only, so this shell can be re-mounted
 *   as a true OS window in the Electron round with near-zero churn.
 *
 * The record + the single `write` seam moved here from the thin page:
 * one record instance for the whole dialog, sections write through it,
 * switching sections never refetches.
 */

import {
	createContext,
	useCallback,
	useContext,
	useEffect,
	useId,
	useMemo,
	useRef,
	useState,
	type ReactElement,
	type ReactNode,
	type RefObject,
} from "react";
import { BookOpenCheckIcon, BotIcon, ClockIcon, KeyIcon, KeyboardIcon, PaletteIcon, PuzzleIcon, SearchIcon, SettingsIcon, StarIcon, WaypointsIcon, XIcon, type LucideIcon } from "lucide-react";
import { HostDialog } from "@/components/host-dialog";
import { useInteractionLayers, type CloseOutcome } from "@/components/interaction-layers";
import {
	CURRENT_SETTINGS_VERSION,
	buildSettingsCatalog,
	diffChangedSettingIds,
	findSettingsTarget,
	recordRecentSetting,
	recordRecentSettings,
	searchSettingsCatalog,
	toggleFavoriteSetting,
	type AgentSettings,
	type AppearanceSettings,
	type CompactionSettings,
	type DynamicPluginSettingsSource,
	type GeneralSettings,
	type GraphSettings,
	type LearnerMemorySettings,
	type RecentSettingChange,
	type SettingsRevealGroup,
	type SettingsTargetEntry,
	type UserSettings,
} from "@/src/core";
import { useAppearance } from "./appearance.tsx";
import { SettingsRow, SettingsSection, SettingsSegmentedControl } from "./controls.tsx";
import { Button } from "@/components/ui/button";
import type { SessionStatusResponse } from "@/src/core";
import { UpdateSettings } from "./update-settings.tsx";
import { BackupsAndMigrationSection } from "./backups-section.tsx";
import { useCanChangeServerUrl, useCanSwitchFromLocalToServer } from "@/components/remote-server";
import { AgentSection, composePromptSwitch } from "./agent-section.tsx";
import { StudySection } from "./study-section.tsx";
import type { ModelsSettings } from "@/src/core";
import { MENU_CLOSE_EVENT, MENU_OPEN_EVENT } from "@/components/menu-shell";
import { notifySettingsSaved } from "@/components/settings-signal";
import { KeysSection } from "./keys-section.tsx";
import { Hint } from "@/components/ui/hint";
import { AppearanceSection, GraphSection } from "./appearance-section.tsx";
import { KeyboardSection } from "./keyboard-section.tsx";
import { PluginsSection } from "./plugins-section.tsx";
import { PluginSettingsPage } from "./plugin-settings-page.tsx";
import { usePlugins } from "@/components/plugins";
import { ChatGPTUIProvider } from "./chatgpt-connection.tsx";
import { NativeSubscriptionUIProvider } from "./subscription-connections.tsx";
import { IntroGuideDialog } from "@/components/onboarding/onboarding-guide";
import { PLUGIN_SETTING_CHANGED_EVENT, SettingsDiscoveryContext } from "./discovery-context.tsx";
import { SettingsQuickAccessPanel, SettingsSearchResults } from "./settings-discovery.tsx";

/** Owner (2026-09-20): hints earn their place — mechanics-explaining
 *  prose is out; only the keyboard note stays (storage location is a
 *  real question users ask). */
const SECTIONS = [
	{ id: "study", label: "Study & Reviews", icon: BookOpenCheckIcon },
	{ id: "appearance", label: "Appearance", icon: PaletteIcon },
	{ id: "keys", label: "AI Providers", icon: KeyIcon },
	{ id: "agent", label: "AI & Tools", icon: BotIcon },
	{ id: "graph", label: "Knowledge Graph", icon: WaypointsIcon },
	{ id: "keyboard", label: "Keyboard", icon: KeyboardIcon, hint: "Stored on this device" },
	{ id: "general", label: "General", icon: SettingsIcon },
] as const;
type SectionId = (typeof SECTIONS)[number]["id"] | "plugins" | "core-plugins" | `plugin:${string}`;

/** `open(section?, row?, targetId?)` — optional `row` unfolds a Keys row
 *  (e.g. DEEPGRAM_API_KEY); optional `targetId` jumps to and highlights a
 *  specific C01 catalog option without modifying its value. */
const DialogContext = createContext<{ open: (section?: string, row?: string, targetId?: string, query?: string) => void }>({ open: () => {} });
// Authority belongs to the persistent Settings host, not a particular field or
// open/close lifetime: a delayed response must not roll back a newer ACK.
interface SettingsWriteOrder {
	issued: number;
	acknowledged: number;
	record?: UserSettings;
	fileAccessError?: string | null;
	pendingWrites: number;
	promptDeletion?: Promise<void>;
	listeners: Set<(record: UserSettings, fileAccessError: string | null) => void>;
}
const newWriteOrder = (): SettingsWriteOrder => ({ issued: 0, acknowledged: 0, pendingWrites: 0, listeners: new Set() });
// Settings runs on supported browsers that predate Promise.withResolvers.
function settingsCompletion() {
	let resolve!: () => void;
	const promise = new Promise<void>(done => { resolve = done; });
	return { promise, resolve };
}
const WriteOrderContext = createContext<RefObject<SettingsWriteOrder> | null>(null);

/** AppShell-level mount: the sidebar row and the mod+, chord call this.
 *  `open(section)` lands the dialog on a specific section (the first-run
 *  setup flow deep-links to Keys when no provider key exists yet). */
export function SettingsDialogProvider({
	children,
}: {
	children: React.ReactNode;
}) {
	const interactions = useInteractionLayers();
	const layerId = useId();
	const writeOrder = useRef(newWriteOrder());
	const [show, setShow] = useState(false);
	const [landOn, setLandOn] = useState<SectionId>("study");
	const [landOnRow, setLandOnRow] = useState<string | null>(null);
	const [landOnTarget, setLandOnTarget] = useState<string | null>(null);
	const [landOnQuery, setLandOnQuery] = useState<string | null>(null);
	const [navigationRequest, setNavigationRequest] = useState(0);
	const open = useCallback((section?: string, row?: string, targetId?: string, query?: string) => {
		// Returning to this singleton is a bounded request, not a forced pop.
		// Controlled layers may accept closure before React commits it.
		if (interactions.getLayer(layerId) && interactions.popTo(layerId) !== "closed") return;
		interactions.invalidateOpening();
		setNavigationRequest(request => request + 1);
		setLandOn(section ? section as SectionId : "study");
		setLandOnRow(row ?? null);
		setLandOnTarget(targetId ?? null);
		setLandOnQuery(query ?? null);
		setShow(true);
	}, [interactions, layerId]);
	const close = useCallback((): CloseOutcome => { setShow(false); return "closed"; }, []);
	useEffect(() => window.lh?.onOpenSettings?.((section) => open(section)), [open]);
	useEffect(() => {
		const onPluginSettings = (event: Event) => {
			const pluginId: unknown = (event as CustomEvent<unknown>).detail;
			if (typeof pluginId === "string") open(`plugin:${pluginId}`);
		};
		window.addEventListener("lh:open-plugin-settings", onPluginSettings);
		return () => window.removeEventListener("lh:open-plugin-settings", onPluginSettings);
	}, [open]);
	// Support /settings?section=...&target=...&q=... redirects cleanly via query params.
	useEffect(() => {
		if (typeof window === "undefined" || !window.location?.search) return;
		const params = new URLSearchParams(window.location.search);
		if (params.get("openSettings") !== "1") return;
		const section = params.get("section") || undefined;
		const target = params.get("target") || undefined;
		const query = params.get("q") || undefined;
		params.delete("openSettings");
		params.delete("section");
		params.delete("target");
		params.delete("q");
		const rest = params.toString();
		const cleanUrl = `${window.location.pathname}${rest ? `?${rest}` : ""}${window.location.hash}`;
		window.history?.replaceState?.(window.history.state, "", cleanUrl);
		open(section, undefined, target, query);
	}, [open]);
	return (
		<ChatGPTUIProvider><NativeSubscriptionUIProvider><WriteOrderContext.Provider value={writeOrder}><DialogContext.Provider value={{ open }}>
			{children}
			{show && (
				<SettingsDialog onClose={close} initialSection={landOn} initialRow={landOnRow} initialTarget={landOnTarget} initialQuery={landOnQuery} navigationRequest={navigationRequest} layerId={layerId} />
			)}
		</DialogContext.Provider></WriteOrderContext.Provider></NativeSubscriptionUIProvider></ChatGPTUIProvider>
	);
}

export function useSettingsDialog() {
	return useContext(DialogContext);
}

function SettingsDialog({
	onClose,
	initialSection,
	initialRow,
	initialTarget,
	initialQuery,
	navigationRequest,
	layerId,
}: {
	onClose: () => CloseOutcome;
	initialSection: SectionId;
	navigationRequest: number;
	layerId: string;
	/** The keys-section row to unfold (see DialogContext above). */
	initialRow: string | null;
	/** Optional C01 catalog target id to jump to on arrival. */
	initialTarget?: string | null;
	/** Optional search query to prefill on arrival. */
	initialQuery?: string | null;
}) {
	const escapeInterceptRef = useRef<(() => boolean) | null>(null);
	// Keep the original visual frame and plain dim backdrop. The shared
	// untransformed boundary also contains this modal's portaled menus.
	return <SettingsDialogBody onClose={onClose} initialSection={initialSection}
		initialRow={initialRow} initialTarget={initialTarget} initialQuery={initialQuery} navigationRequest={navigationRequest}
		escapeInterceptRef={escapeInterceptRef}
		renderFrame={frame => <HostDialog open layerId={layerId} ownerId={null}
			onClose={(reason) => {
				if (reason === "escape" && escapeInterceptRef.current?.()) return "handled-without-close";
				return onClose();
			}} frame={frame} aria-label="Settings"
			backdropProps={{
				className: "fixed inset-0 z-50 flex items-center justify-center bg-background/80",
				"data-testid": "settings-backdrop",
			}}>{frame.props.children}</HostDialog>} />;
}

/** The dialog without the portal/backdrop — the SSR-testable frame
 *  (portals render nothing under renderToStaticMarkup). */
export function SettingsDialogBody({
	onClose,
	initialSection = "study",
	initialRow = null,
	initialTarget = null,
	initialQuery = null,
	navigationRequest = 0,
	escapeInterceptRef,
	renderFrame,
}: {
	onClose: () => void;
	/** The runtime supplies the shared modal shell; standalone SSR retains the frame. */
	renderFrame?: (frame: ReactElement<{ children: ReactNode }>) => ReactNode;
	initialSection?: SectionId;
	/** Repeated opens must retarget even when the requested section is unchanged. */
	navigationRequest?: number;
	/** The keys row to unfold on arrival (null = none). While-open
	 *  retargets follow it exactly like initialSection below. */
	initialRow?: string | null;
	/** Optional C01 catalog target id to focus/highlight on open. */
	initialTarget?: string | null;
	/** Optional C01 search query to open with. */
	initialQuery?: string | null;
	/** Shared ref allowing HostDialog's Escape handler to dismiss search/quickView before closing Settings. */
	escapeInterceptRef?: RefObject<(() => boolean) | null>;
}) {
	const { onAppearanceChange } = useAppearance();
	const inheritedWriteOrder = useContext(WriteOrderContext);
	const standaloneWriteOrder = useRef(newWriteOrder());
	const writeOrder = inheritedWriteOrder ?? standaloneWriteOrder;
	const { snapshot } = usePlugins();
	const [record, setRecord] = useState<UserSettings | null | undefined>(
		undefined,
	);
	const [error, setError] = useState<string | null>(null);
	const [fileAccessError, setFileAccessError] = useState<string | null>(null);
	const [serverPlatform, setServerPlatform] = useState<string | null>(null);
	// MenuShell open-count — drives the content column's scroll lock.
	const [openMenus, setOpenMenus] = useState(0);
	const [tourOpen, setTourOpen] = useState(false);
	const contentRef = useRef<HTMLDivElement | null>(null);
	// Scroll-lock (fix wave, owner ruling: the scrollbar MAY stay,
	// scrolling must NOT happen, nothing may move): the content column
	// keeps overflow-y-auto — the scrollbar and every width stay exactly
	// as they are — and while any MenuShell is open, non-passive wheel +
	// touchmove listeners on the column preventDefault. React attaches
	// synthetic wheel/touch passively at the root, so this needs the
	// native-listener ref seam.
	useEffect(() => {
		const el = contentRef.current;
		if (!el || openMenus === 0) return;
		const block = (e: Event) => e.preventDefault();
		el.addEventListener("wheel", block, { passive: false });
		el.addEventListener("touchmove", block, { passive: false });
		return () => {
			el.removeEventListener("wheel", block);
			el.removeEventListener("touchmove", block);
		};
	}, [openMenus]);

	useEffect(() => {
		const onOpen = () => setOpenMenus((n) => n + 1);
		const onClose = () => setOpenMenus((n) => Math.max(0, n - 1));
		window.addEventListener(MENU_OPEN_EVENT, onOpen);
		window.addEventListener(MENU_CLOSE_EVENT, onClose);
		return () => {
			window.removeEventListener(MENU_OPEN_EVENT, onOpen);
			window.removeEventListener(MENU_CLOSE_EVENT, onClose);
		};
	}, []);
	const [active, setActive] = useState<SectionId>(initialSection);
	const [pluginLanding, setPluginLanding] = useState<"installed" | "community" | "updates">("installed");
	// A deep-link fired while the dialog is ALREADY open (first exercised by
	// the wave-6 embedding picker's "Add a provider key first…" link — the
	// picker itself died with wave 7, the mechanism is general) changes
	// initialSection under our feet — follow it, or the link silently does
	// nothing.
	useEffect(() => {
		setActive(initialSection);
		setPluginLanding("installed");
		setSearchQuery(initialQuery ?? "");
		setQuickView(null);
	}, [initialSection, initialQuery, navigationRequest]);

	const enabledPlugins = useMemo(
		() => snapshot.plugins.filter((plugin) => plugin.info.enabled),
		[snapshot.plugins],
	);
	const activePluginId = active.startsWith("plugin:") ? active.slice("plugin:".length) : null;
	const activePlugin = enabledPlugins.find(plugin => plugin.info.id === activePluginId);
	// Keep a deep link pending while discovery loads. Once discovery settles,
	// disabled/uninstalled destinations return to management, never stale DOM.
	const missingPlugin = activePluginId !== null && !activePlugin && !snapshot.loading;
	const management = snapshot.plugins.find(plugin => plugin.info.id === activePluginId)?.info.origin === "core" ? "core-plugins" : "plugins";
	useEffect(() => {
		if (missingPlugin) setActive(management);
	}, [missingPlugin, management]);
	const selected = missingPlugin ? management : active;
	const navSelection = selected === "core-plugins" ? "plugins" : selected;

	// C01 · Live searchable catalog (built-in + core + dynamic enabled plugin settings).
	const catalog = useMemo(() => {
		const enabledIds = enabledPlugins.map((plugin) => plugin.info.id);
		const dynamicPlugins: DynamicPluginSettingsSource[] = enabledPlugins
			.filter((plugin) => plugin.settings && typeof plugin.settings !== "function")
			.map((plugin) => ({
				id: plugin.info.id,
				name: plugin.info.manifest?.name ?? plugin.info.id,
				origin: plugin.info.origin,
				enabled: true,
				rows: (plugin.settings as { rows: readonly { key: string; label: string; description?: string }[] }).rows.map((row) => ({
					key: row.key,
					label: row.label,
					description: row.description,
				})),
			}));
		return buildSettingsCatalog({
			enabledPluginIds: snapshot.loading ? undefined : enabledIds,
			dynamicPlugins,
		});
	}, [enabledPlugins, snapshot.loading]);

	const [searchQuery, setSearchQuery] = useState(initialQuery ?? "");
	const [searchSelection, setSearchSelection] = useState(0);
	const [quickView, setQuickView] = useState<"favorites" | "recent" | null>(null);
	const [highlightedTarget, setHighlightedTarget] = useState<string | null>(null);
	const [revealRequest, setRevealRequest] = useState<{ group: SettingsRevealGroup; nonce: number } | null>(null);
	const [scrollRequest, setScrollRequest] = useState<{ entry: SettingsTargetEntry; nonce: number } | null>(null);
	const [localRecentOverlay, setLocalRecentOverlay] = useState<readonly RecentSettingChange[]>(() => {
		if (typeof window === "undefined") return [];
		try {
			const raw = window.localStorage?.getItem("lh:settings-recent-plugin-v1");
			if (!raw) return [];
			const parsed = JSON.parse(raw) as unknown;
			if (!Array.isArray(parsed)) return [];
			return parsed.filter(
				(item): item is RecentSettingChange =>
					Boolean(item) &&
					typeof item === "object" &&
					typeof (item as RecentSettingChange).id === "string" &&
					typeof (item as RecentSettingChange).changedAt === "number",
			);
		} catch {
			return [];
		}
	});
	const searchInputRef = useRef<HTMLInputElement | null>(null);

	const searchHits = useMemo(() => searchSettingsCatalog(catalog, searchQuery), [catalog, searchQuery]);
	useEffect(() => { setSearchSelection(0); }, [searchQuery]);

	const jumpToTarget = useCallback((entry: SettingsTargetEntry) => {
		const nonce = Date.now() + Math.random();
		setSearchQuery("");
		setQuickView(null);
		setPluginLanding(entry.id === "plugins.community" ? "community" : entry.id === "plugins.updates" ? "updates" : "installed");
		setActive(entry.section as SectionId);
		if (entry.revealGroup) {
			setRevealRequest({ group: entry.revealGroup, nonce });
		}
		setHighlightedTarget(entry.id);
		setScrollRequest({ entry, nonce });
	}, []);

	const catalogRef = useRef(catalog);
	catalogRef.current = catalog;
	const consumedTargetRef = useRef<string | null>(null);
	useEffect(() => {
		if (!initialTarget) return;
		if (initialTarget.startsWith("plugin.") && snapshot.loading) return;
		const key = `${navigationRequest}:${initialTarget}`;
		if (consumedTargetRef.current === key) return;
		const target = findSettingsTarget(catalogRef.current, initialTarget);
		if (!target) return;
		consumedTargetRef.current = key;
		jumpToTarget(target);
	}, [initialTarget, navigationRequest, snapshot.loading, jumpToTarget]);

	useEffect(() => {
		if (!escapeInterceptRef) return;
		escapeInterceptRef.current = () => {
			if (searchQuery.trim().length > 0 || quickView !== null) {
				setSearchQuery("");
				setQuickView(null);
				return true;
			}
			return false;
		};
		return () => {
			escapeInterceptRef.current = null;
		};
	}, [escapeInterceptRef, searchQuery, quickView]);

	// Scroll to, highlight, and focus the jumped-to target once rendered (including
	// asynchronously mounted plugin settings such as Flashcards).
	useEffect(() => {
		if (!scrollRequest) return;
		const container = contentRef.current;
		if (!container) return;
		const { entry } = scrollRequest;
		let cancelled = false;
		let highlightEl: HTMLElement | null = null;
		let clearTimer: ReturnType<typeof setTimeout> | undefined;
		let giveUpTimer: ReturnType<typeof setTimeout> | undefined;
		let observer: MutationObserver | undefined;

		const esc = (v: string) =>
			typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(v) : v.replace(/["\\]/g, "\\$&");

		const locate = (): HTMLElement | null => {
			if (entry.pluginSettingKey && !entry.pluginDisabled) {
				const byPlugin = container.querySelector<HTMLElement>(`[data-plugin-setting="${esc(entry.pluginSettingKey)}"]`);
				if (byPlugin) return byPlugin;
			}
			const bySettingId = container.querySelector<HTMLElement>(`[data-setting-id="${esc(entry.id)}"]`);
			if (bySettingId) return bySettingId;
			return container.querySelector<HTMLElement>(`[data-testid="${esc(entry.domTarget)}"]`);
		};

		const apply = (el: HTMLElement) => {
			highlightEl = el;
			el.scrollIntoView?.({ block: "center", behavior: "auto" });
			el.setAttribute("data-setting-highlighted", "true");
			el.classList.add("ring-2", "ring-primary/50", "rounded-lg");
			const focusable = el.querySelector<HTMLElement>('input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]):not([data-testid^="setting-fav-"])');
			focusable?.focus?.({ preventScroll: true });
			clearTimer = setTimeout(() => {
				if (cancelled) return;
				el.removeAttribute("data-setting-highlighted");
				el.classList.remove("ring-2", "ring-primary/50", "rounded-lg");
				setHighlightedTarget((current) => (current === entry.id ? null : current));
			}, 3500);
		};

		const immediate = locate();
		if (immediate) {
			apply(immediate);
		} else if (typeof MutationObserver !== "undefined") {
			observer = new MutationObserver(() => {
				if (cancelled) return;
				const found = locate();
				if (found) {
					observer?.disconnect();
					if (giveUpTimer) clearTimeout(giveUpTimer);
					apply(found);
				}
			});
			observer.observe(container, { childList: true, subtree: true });
			giveUpTimer = setTimeout(() => { observer?.disconnect(); }, 2500);
		}

		return () => {
			cancelled = true;
			observer?.disconnect();
			if (clearTimer) clearTimeout(clearTimer);
			if (giveUpTimer) clearTimeout(giveUpTimer);
			if (highlightEl) {
				highlightEl.removeAttribute("data-setting-highlighted");
				highlightEl.classList.remove("ring-2", "ring-primary/50", "rounded-lg");
			}
		};
	}, [scrollRequest, selected]);
	const navSections: { id: SectionId; label: string; icon?: LucideIcon }[] = [
		...SECTIONS,
		{ id: "plugins", label: "Plugins", icon: PuzzleIcon },
		...enabledPlugins.map(plugin => ({ id: `plugin:${plugin.info.id}` as const, label: plugin.info.manifest?.name ?? plugin.info.id })),
	];

	// A save may finish after its original dialog closes. Publish its
	// acknowledged snapshot to whichever Settings instance is mounted now.
	useEffect(() => {
		const authority = writeOrder.current;
		const apply = (record: UserSettings, fileAccessError: string | null) => {
			setRecord(record);
			setFileAccessError(fileAccessError);
		};
		authority.listeners.add(apply);
		return () => { authority.listeners.delete(apply); };
	}, [writeOrder]);

	const [reloadNonce, setReloadNonce] = useState(0);

	// Fetch on dialog mount or explicit in-dialog Retry (preserves selected section!). 200 {settings: null} is FIRST BOOT.
	// A GET started before a newer acknowledged save cannot roll it back.
	useEffect(() => {
		const authority = writeOrder.current;
		const acknowledgedAtRead = authority.acknowledged;
		let alive = true;
		const applyLoaded = (loaded: UserSettings | null, fileAccessError: string | null = null) => {
			if (!alive) return;
			const unchanged = authority.acknowledged === acknowledgedAtRead;
			if (unchanged && loaded) {
				authority.record = loaded;
				authority.fileAccessError = fileAccessError;
				onAppearanceChange(loaded.appearance);
			}
			setRecord(unchanged ? loaded : authority.record ?? loaded);
			setFileAccessError(unchanged ? fileAccessError : authority.fileAccessError ?? null);
		};
		fetch("/api/settings")
			.then((r) =>
				r.ok ? r.json() : Promise.reject(new Error(`status ${r.status}`)),
			)
			.then((body: { settings: UserSettings | null; fileAccessError?: string; serverPlatform?: string }) => {
				if (typeof body.serverPlatform === "string") setServerPlatform(body.serverPlatform);
				applyLoaded(body.settings ?? { version: CURRENT_SETTINGS_VERSION }, body.fileAccessError ?? null);
			})
			.catch(() => applyLoaded(null));
		return () => { alive = false; };
	}, [writeOrder, reloadNonce, onAppearanceChange]);

	// Per-section write queue so back-to-back PUTs to the same section
	// (e.g. blocking a provider and editing a role fallback) always reach
	// and commit on the server in strict click order.
	const sectionQueuesRef = useRef<Partial<Record<string, Promise<boolean>>>>({});

	/** ONE writer for the whole dialog: PUT the whole section, keep the
	 *  record mirror in sync, surface route errors inline (a 400 is a
	 *  schema mistake caught by the validation surface). */
	const write = useCallback(
		(
			section: "general" | "agent" | "models" | "appearance" | "graph" | "compaction" | "learner",
			body: object,
			confirms?: (stored: UserSettings) => boolean,
		): Promise<boolean> => {
			const authority = writeOrder.current;
			authority.pendingWrites++;
			const run = async (): Promise<boolean> => {
				try {
					while (authority.promptDeletion) await authority.promptDeletion;
					const previousRecord = authority.record;
					const ticket = ++authority.issued;
					setError(null);
					const res = await fetch(`/api/settings/${section}`, {
						method: "PUT",
						headers: { "content-type": "application/json", "x-lh-track-recent": "1" },
						body: JSON.stringify(body),
					});
					if (!res.ok) {
						const detail = (await res.json().catch(() => ({}))) as {
							error?: string;
						};
						if (ticket === writeOrder.current.issued) setError(`${section}: ${detail.error ?? res.status}`);
						return false;
					}
					// Only the acknowledged record is canonical: never substitute the
					// request body, including when normalization leaves the old value.
					const reply = (await res.json().catch(() => null)) as { settings?: UserSettings; fileAccessError?: string } | null;
					const stored = reply?.settings;
					if (!stored || typeof stored !== "object" || Array.isArray(stored) ||
						typeof stored.version !== "number" || !Number.isInteger(stored.version) || stored.version < CURRENT_SETTINGS_VERSION ||
						!stored[section] || typeof stored[section] !== "object" || Array.isArray(stored[section])) {
						if (ticket === writeOrder.current.issued) setError(`${section}: Could not confirm saved settings. Your input has been kept.`);
						return false;
					}
					if (ticket >= writeOrder.current.acknowledged) {
						writeOrder.current.acknowledged = ticket;
						writeOrder.current.record = stored;
						writeOrder.current.fileAccessError = reply?.fileAccessError ?? null;
						for (const apply of writeOrder.current.listeners) apply(stored, writeOrder.current.fileAccessError);
						// Every accepted response is a full canonical record, including
						// appearance saved by an earlier, still-pending section request.
						onAppearanceChange(stored.appearance);
						const changedIds = diffChangedSettingIds(previousRecord, stored);
						if (changedIds.length > 0 && !stored.general?.recentSettings?.some((item) => changedIds.includes(item.id))) {
							setLocalRecentOverlay((prev) => recordRecentSettings(prev, changedIds));
						}
					}
					notifySettingsSaved(section);
					return confirms?.(stored) ?? true;
				} catch (error) {
					setError(`${section}: ${error instanceof Error ? error.message : String(error)}`);
					return false;
				} finally {
					authority.pendingWrites--;
				}
			};
			const previous = sectionQueuesRef.current[section] ?? Promise.resolve(true);
			const chained = previous.then(run, run);
			sectionQueuesRef.current[section] = chained;
			return chained;
		},
		[onAppearanceChange, writeOrder],
	);

	// Serialized field-level patch queue for learner settings so rapid clicks
	// across Review Preset, Paper Style, and Exam Timer never overwrite one another.
	const learnerQueueRef = useRef<Promise<boolean>>(Promise.resolve(true));
	const latestLearnerDraftRef = useRef<LearnerMemorySettings>({});
	useEffect(() => {
		if (record && record.learner) {
			latestLearnerDraftRef.current = { ...record.learner };
		}
	}, [record]);
	const patchLearner = useCallback(
		(patch: Partial<LearnerMemorySettings>): Promise<boolean> => {
			const run = async (): Promise<boolean> => {
				const base = {
					...(writeOrder.current.record?.learner ?? latestLearnerDraftRef.current),
				};
				const merged: LearnerMemorySettings = { ...base, ...patch };
				latestLearnerDraftRef.current = merged;
				return write("learner", merged);
			};
			const chained = learnerQueueRef.current.then(run, run);
			learnerQueueRef.current = chained;
			return chained;
		},
		[write, writeOrder],
	);

	// Serialized field-level patch queue for general settings so rapid clicks
	// across Start page, Auto-update, Feature hints, and Reset hints never clobber.
	const generalQueueRef = useRef<Promise<boolean>>(Promise.resolve(true));
	const latestGeneralDraftRef = useRef<GeneralSettings>({});
	useEffect(() => {
		if (record && record.general) {
			latestGeneralDraftRef.current = { ...record.general };
		}
	}, [record]);
	const patchGeneral = useCallback(
		(patch: Partial<GeneralSettings>): Promise<boolean> => {
			const run = async (): Promise<boolean> => {
				const base = {
					...(writeOrder.current.record?.general ?? latestGeneralDraftRef.current),
				};
				const merged: GeneralSettings = { ...base, ...patch };
				latestGeneralDraftRef.current = merged;
				return write("general", merged);
			};
			const chained = generalQueueRef.current.then(run, run);
			generalQueueRef.current = chained;
			return chained;
		},
		[write, writeOrder],
	);

	// Serialized updater queue for agent settings lifted to SettingsDialog so
	// switching tabs away from AI & Tools and back before a slow PUT settles
	// never composes a follow-up edit from stale props or restores revoked rules.
	const agentQueueRef = useRef<Promise<boolean>>(Promise.resolve(true));
	const agentQueuePendingRef = useRef(0);
	const latestAgentDraftRef = useRef<AgentSettings | undefined>(undefined);
	useEffect(() => {
		if (agentQueuePendingRef.current === 0 && record) {
			latestAgentDraftRef.current = record.agent;
		}
	}, [record]);
	const updateAgent = useCallback(
		(
			updater: (prev: AgentSettings | undefined) => AgentSettings,
			confirms?: (stored: AgentSettings) => boolean,
		): Promise<boolean> => {
			agentQueuePendingRef.current += 1;
			const run = async (): Promise<boolean> => {
				try {
					const base = writeOrder.current.record?.agent ?? latestAgentDraftRef.current;
					const next = updater(base);
					const ok = await write(
						"agent",
						next,
						confirms && ((stored) => confirms(stored.agent ?? {})),
					);
					if (ok) latestAgentDraftRef.current = writeOrder.current.record?.agent ?? next;
					return ok;
				} finally {
					agentQueuePendingRef.current -= 1;
				}
			};
			const chained = agentQueueRef.current.then(run, run);
			agentQueueRef.current = chained;
			return chained;
		},
		[write, writeOrder],
	);

	async function deletePromptOverride(path: string, remove: () => Promise<boolean>) {
		const authority = writeOrder.current;
		// DELETE only acknowledges a key removal. Don't patch a mirror that
		// hasn't seen preceding full-record ACKs, and never queue a delete.
		if (authority.promptDeletion || authority.pendingWrites) return "settings-busy" as const;
		const settled = settingsCompletion();
		authority.promptDeletion = settled.promise;
		try {
			if (!await remove()) return "delete-failed" as const;
			const stored = authority.record;
			if (stored?.agent?.prompts?.[path] !== undefined) {
				const patched = { ...stored, agent: composePromptSwitch(stored.agent, path, false) };
				authority.acknowledged = ++authority.issued;
				authority.record = patched;
				for (const apply of authority.listeners) apply(patched, authority.fileAccessError ?? null);
			}
			return "deleted" as const;
		} finally {
			authority.promptDeletion = undefined;
			settled.resolve();
		}
	}

	const favoriteSet = useMemo(
		() => new Set(record?.general?.favoriteSettings ?? []),
		[record?.general?.favoriteSettings],
	);
	const recentList = useMemo(() => {
		const stored = record?.general?.recentSettings ?? [];
		if (localRecentOverlay.length === 0) return stored;
		const merged = [...stored];
		for (const item of localRecentOverlay) {
			if (!merged.some((existing) => existing.id === item.id)) merged.push(item);
		}
		return merged.sort((a, b) => b.changedAt - a.changedAt);
	}, [record?.general?.recentSettings, localRecentOverlay]);

	const handleToggleFavorite = useCallback(
		(id: string) => {
			const next = toggleFavoriteSetting(
				writeOrder.current.record?.general?.favoriteSettings ?? latestGeneralDraftRef.current.favoriteSettings,
				id,
			);
			void patchGeneral({ favoriteSettings: next });
		},
		[patchGeneral, writeOrder],
	);

	// Track plugin setting saves (e.g., Flashcards newPerDay) locally so plugin
	// writes never mutate core /api/settings/general while still surfacing in Recent.
	useEffect(() => {
		const onPluginChanged = (event: Event) => {
			const detail = (event as CustomEvent<{ pluginId?: string; key?: string }>).detail;
			if (!detail?.pluginId || !detail?.key) return;
			const targetId = `plugin.${detail.pluginId}.${detail.key}`;
			setLocalRecentOverlay((prev) => {
				const next = recordRecentSetting(prev, targetId);
				try {
					window.localStorage?.setItem("lh:settings-recent-plugin-v1", JSON.stringify(next));
				} catch { /* localStorage may be unavailable. */ }
				return next;
			});
		};
		window.addEventListener(PLUGIN_SETTING_CHANGED_EVENT, onPluginChanged);
		return () => window.removeEventListener(PLUGIN_SETTING_CHANGED_EVENT, onPluginChanged);
	}, []);

	const discoveryValue = useMemo(
		() => ({
			favorites: favoriteSet,
			toggleFavorite: handleToggleFavorite,
			highlightedTarget,
			revealRequest,
			activePluginId,
		}),
		[favoriteSet, handleToggleFavorite, highlightedTarget, revealRequest, activePluginId],
	);

	const frame = (
		<div
			tabIndex={-1}
			role="dialog"
			aria-modal="true"
			aria-label="Settings"
			data-testid="settings-dialog"
			className="settings-dialog-pop flex h-[640px] max-md:h-[calc(100dvh-1rem)] max-h-[calc(100dvh-1rem)] w-[920px] max-w-[calc(100vw-1rem)] flex-col overflow-hidden rounded-xl border border-border bg-card font-sans shadow-xl"
			onClick={(e) => e.stopPropagation()}
			onKeyDown={(e) => {
				if (e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) {
					const target = e.target as HTMLElement | null;
					const tag = target?.tagName;
					if (tag !== "INPUT" && tag !== "TEXTAREA" && tag !== "SELECT" && !target?.isContentEditable) {
						e.preventDefault();
						searchInputRef.current?.focus();
					}
				}
			}}
		>
			{/* Header — the app's quiet CMU title language + C01 search & quick access. */}
			<header className="flex shrink-0 flex-wrap items-center gap-2.5 border-b border-border px-5 py-2.5 max-sm:px-3">
				<h2 className="font-title text-2xl tracking-tight shrink-0">Settings</h2>
				<div className="relative flex min-w-[200px] flex-1 items-center">
					<SearchIcon aria-hidden="true" className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
					<input
						ref={searchInputRef}
						type="search"
						value={searchQuery}
						data-testid="settings-search-input"
						aria-label="Search settings or ask a question"
						placeholder="Search settings or ask a question…"
						onChange={(e) => {
							setSearchQuery(e.target.value);
							if (e.target.value.trim()) setQuickView(null);
						}}
						onKeyDown={(e) => {
							if (e.key === "ArrowDown" && searchHits.length > 0) {
								e.preventDefault();
								setSearchSelection((idx) => (idx + 1) % searchHits.length);
							} else if (e.key === "ArrowUp" && searchHits.length > 0) {
								e.preventDefault();
								setSearchSelection((idx) => (idx - 1 + searchHits.length) % searchHits.length);
							} else if (e.key === "Enter" && searchHits.length > 0) {
								e.preventDefault();
								const picked = searchHits[Math.min(searchSelection, searchHits.length - 1)];
								if (picked) jumpToTarget(picked.entry);
							} else if (e.key === "Escape" && (searchQuery.trim().length > 0 || quickView !== null)) {
								e.preventDefault();
								e.stopPropagation();
								setSearchQuery("");
								setQuickView(null);
							}
						}}
						className="h-9 [@media(pointer:coarse)]:min-h-11 w-full rounded-lg border border-border bg-background/70 pl-8 pr-8 text-xs text-foreground placeholder:text-muted-foreground/75 focus:border-foreground/40 focus:outline-none"
					/>
					{searchQuery && (
						<button
							type="button"
							aria-label="Clear search"
							data-testid="settings-search-clear"
							onClick={() => { setSearchQuery(""); searchInputRef.current?.focus(); }}
							className="absolute right-1.5 flex size-6 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
						>
							<XIcon aria-hidden="true" className="size-3.5" />
						</button>
					)}
				</div>
				<div className="flex shrink-0 items-center gap-1">
					<button
						type="button"
						data-testid="settings-favorites-toggle"
						aria-pressed={quickView === "favorites"}
						onClick={() => {
							setSearchQuery("");
							setQuickView((v) => (v === "favorites" ? null : "favorites"));
						}}
						className={`inline-flex h-9 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
							quickView === "favorites"
								? "border-foreground/40 bg-accent text-foreground"
								: "border-border/70 bg-background/50 text-muted-foreground hover:bg-accent/60 hover:text-foreground"
						}`}
					>
						<StarIcon aria-hidden="true" className={`size-3.5 ${favoriteSet.size > 0 ? "text-warning fill-current" : ""}`} />
						<span className="hidden sm:inline">Favorites</span>
						{favoriteSet.size > 0 && <span className="text-[11px] text-muted-foreground">{favoriteSet.size}</span>}
					</button>
					<button
						type="button"
						data-testid="settings-recent-toggle"
						aria-pressed={quickView === "recent"}
						onClick={() => {
							setSearchQuery("");
							setQuickView((v) => (v === "recent" ? null : "recent"));
						}}
						className={`inline-flex h-9 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
							quickView === "recent"
								? "border-foreground/40 bg-accent text-foreground"
								: "border-border/70 bg-background/50 text-muted-foreground hover:bg-accent/60 hover:text-foreground"
						}`}
					>
						<ClockIcon aria-hidden="true" className="size-3.5" />
						<span className="hidden sm:inline">Recent</span>
						{recentList.length > 0 && <span className="text-[11px] text-muted-foreground">{recentList.length}</span>}
					</button>
					<Hint
						// Esc closes through the shared interaction owner.
						label="Close"
						binding="escape"
						side="left"
					>
						<button
					type="button"
					aria-label="Close settings"
					data-testid="settings-close"
					className="-mr-2 flex size-11 min-h-11 min-w-11 items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
					onClick={onClose}
				>
					<svg
						viewBox="0 0 16 16"
						className="mx-auto size-3.5"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.5"
					>
						<path d="M4 4l8 8M12 4l-8 8" />
					</svg>
				</button>
					</Hint>
				</div>
			</header>

			<div className="flex min-h-0 flex-1 flex-col md:flex-row">
				{/* Narrow Split-View Category Picker (zero clipped horizontal scrollbars on 540px!) */}
				<div className="md:hidden shrink-0 border-b border-border bg-background/40 px-4 py-2.5">
					<label className="flex items-center justify-between gap-3 text-xs font-medium text-muted-foreground">
						<span className="shrink-0">Section</span>
						<select
							aria-label="Settings section"
							value={navSelection}
							onChange={(e) => { setSearchQuery(""); setQuickView(null); setPluginLanding("installed"); setActive(e.target.value as SectionId); }}
							className="min-h-11 min-w-0 flex-1 rounded-lg border border-border bg-card px-3 py-1.5 text-sm font-medium text-foreground"
						>
							{navSections.map((s) => (
								<option key={s.id} value={s.id}>
									{s.label}
								</option>
							))}
						</select>
					</label>
				</div>

				{/* Desktop & iPad Landscape Left Sidebar Nav */}
				<nav
					aria-label="Settings sections"
					data-testid="settings-nav"
					className="hidden md:flex min-h-0 w-48 shrink-0 flex-col gap-1 overflow-y-auto border-r border-border p-2"
				>
					{navSections.map((s, index) => (
						<div key={s.id} className="shrink-0">
							{index === SECTIONS.length && (
								<>
									<hr className="my-2 border-border/70" />
									<p className="px-3 pb-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground/75">
										Extensions
									</p>
								</>
							)}
							<button
								type="button"
								data-testid={`settings-nav-${s.id}`}
								aria-current={navSelection === s.id}
								className={`flex min-h-9 [@media(pointer:coarse)]:min-h-11 w-full items-center gap-2 whitespace-normal break-words rounded-lg px-3 py-1.5 text-left font-sans text-sm font-medium transition-colors ${
									navSelection === s.id
										? "bg-accent text-foreground"
										: "text-muted-foreground hover:bg-accent/60 hover:text-foreground"
								}`}
								onClick={() => { setSearchQuery(""); setQuickView(null); setPluginLanding("installed"); setActive(s.id); }}
							>
								{s.icon && <s.icon aria-hidden="true" focusable="false" className="size-3.5 shrink-0" />}
								<span className="min-w-0">{s.label}</span>
							</button>
							{s.id === "plugins" && <hr className="my-2 border-border/70" />}
						</div>
					))}
				</nav>

				{/* Content column — one section at a time, this scrolls — and
				    LOCKS while any MenuShell is open (owner ruling: no
				    scrolling with a dropdown down; MenuShell announces
				    open/close, the count keeps overlap honest). The lock
				    intercepts wheel/touch instead of hiding the scrollbar —
				    nothing may shift when the lock engages. */}
				<SettingsDiscoveryContext.Provider value={discoveryValue}>
				<div
					ref={contentRef}
					className="min-w-0 flex-1 overflow-y-auto"
					data-testid="settings-content"
				>
					{searchQuery.trim().length > 0 ? (
						<SettingsSearchResults
							query={searchQuery.trim()}
							hits={searchHits}
							selectedIndex={searchSelection}
							favorites={favoriteSet}
							onOpen={jumpToTarget}
							onToggleFavorite={handleToggleFavorite}
							onClear={() => setSearchQuery("")}
						/>
					) : quickView !== null ? (
						<SettingsQuickAccessPanel
							mode={quickView}
							catalog={catalog}
							favorites={favoriteSet}
							recent={recentList}
							onOpen={jumpToTarget}
							onToggleFavorite={handleToggleFavorite}
							onClearRecent={() => {
								setLocalRecentOverlay([]);
								try { window.localStorage?.removeItem("lh:settings-recent-plugin-v1"); } catch { /* ignore */ }
								void patchGeneral({ recentSettings: [] });
							}}
							onClose={() => setQuickView(null)}
						/>
					) : (<>
					{error && !activePluginId && selected !== "plugins" && selected !== "core-plugins" && (
						<p
							role="alert"
							className="m-4 rounded-sm border border-error/40 px-3 py-2 text-xs text-error"
							data-testid="settings-error"
						>
							{error}
						</p>
					)}
					{selected === "plugins" || selected === "core-plugins" ? <PluginsSection key={`${selected}-${pluginLanding}-${scrollRequest?.nonce}`} origin={selected === "core-plugins" ? "core" : pluginLanding} onOpenSettings={pluginId => setActive(`plugin:${pluginId}`)} />
						: activePlugin ? <PluginSettingsPage key={`${activePlugin.info.id}/${activePlugin.info.revision}`} plugin={activePlugin} />
							: activePluginId !== null ? <p role="status" className="px-6 py-5 text-xs text-muted-foreground">Loading plugins…</p>
								: record === undefined ? (
						<p className="px-6 py-5 text-xs text-muted-foreground/70">
							Loading settings…
						</p>
					) : record === null ? (
						<div role="alert" data-testid="settings-load-error" className="px-6 py-5 space-y-3 text-xs text-muted-foreground">
							<p>Settings could not be loaded right now.</p>
							<button
								type="button"
								data-testid="settings-retry-load"
								onClick={() => {
									setRecord(undefined);
									setError(null);
									setReloadNonce((n) => n + 1);
								}}
								className="inline-flex min-h-9 items-center rounded-md border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:bg-accent"
							>
								Retry loading settings
							</button>
						</div>
					) : (
						<div>
							{active === "study" && (
								<SettingsSection
									title="Study & Reviews"
									testid="section-study"
								>
									<StudySection
										learner={record.learner}
										onLearnerChange={(next: LearnerMemorySettings) =>
											write("learner", next)
										}
										onLearnerPatch={patchLearner}
										onOpenProfile={() => {
											onClose();
										}}
									/>
								</SettingsSection>
							)}
							{active === "general" && (
								<SettingsSection
									title="General"
									testid="section-general"
								>
									<SettingsRow
										label="Start page"
										hint="Choose what opens when you visit Home. The Knowledge Graph is always available in the sidebar."
										testid="row-start-page"
										settingId="general.start-page"
										reset={{
											active: (record.general?.startPage ?? "dashboard") !== "dashboard",
											defaultLabel: "Dashboard",
											onReset: () => { void patchGeneral({ startPage: undefined }); },
										}}
									>
										<SettingsSegmentedControl<"dashboard" | "graph">
											label="Start page"
											testidPrefix="start-page"
											value={record.general?.startPage ?? "dashboard"}
											options={[
												{ value: "dashboard", label: "Dashboard" },
												{ value: "graph", label: "Knowledge Graph" },
											]}
											onChange={(startPage) =>
												void patchGeneral({ startPage })
											}
										/>
									</SettingsRow>
									<UpdateSettings
										autoUpdate={record.general?.autoUpdate ?? true}
										onAutoUpdateChange={(on) =>
											void patchGeneral({ autoUpdate: on })
										}
									/>
									<SettingsRow
										label="Quick tour"
										hint="Reopen the short 4-step introduction to LearnHarness anytime."
										testid="row-quick-tour"
										settingId="general.quick-tour"
									>
										<Button
											type="button"
											variant="outline"
											size="sm"
											data-testid="open-quick-tour"
											onClick={() => setTourOpen(true)}
											className="min-h-11 px-3.5"
										>
											Open quick tour
										</Button>
									</SettingsRow>
									<SettingsRow
										label="Feature hints"
										hint="Show brief contextual tips the first time you use study plans, side questions, drawing pad, flashcards, or practice exams."
										testid="row-feature-hints"
										settingId="general.feature-hints"
										reset={{
											active: (record.general?.featureHints ?? true) !== true,
											defaultLabel: "On",
											onReset: () => { void patchGeneral({ featureHints: undefined }); },
										}}
									>
										<div className="flex flex-wrap items-center gap-2">
											<SettingsSegmentedControl<"on" | "off">
												label="Feature hints"
												testidPrefix="feature-hints"
												value={(record.general?.featureHints ?? true) ? "on" : "off"}
												options={[
													{ value: "on", label: "On" },
													{ value: "off", label: "Off" },
												]}
												onChange={(val) =>
													void patchGeneral({ featureHints: val === "on" })
												}
											/>
											<Button
												type="button"
												variant="ghost"
												size="sm"
												data-testid="reset-feature-hints"
												onClick={() =>
													void patchGeneral({
														featureHints: true,
														dismissedHints: [],
													})
												}
												className="min-h-11 text-xs text-muted-foreground hover:text-foreground"
											>
												Reset hints
											</Button>
										</div>
									</SettingsRow>
									<RemoteServerConnectionRow />
									<AccountSessionRow />
									<BackupsAndMigrationSection />
								</SettingsSection>
							)}
							{active === "keys" && (
								<SettingsSection title="AI Providers" testid="section-keys">
									<KeysSection initialRow={initialRow ?? undefined} />
								</SettingsSection>
							)}
							{active === "agent" && (
								<SettingsSection
									title="AI & Tools"
									testid="section-agent"
								>
									<AgentSection
										agent={record.agent}
										fileAccessError={fileAccessError}
										serverPlatform={serverPlatform}
										models={record.models}
										graph={record.graph}
										compaction={record.compaction}
										learner={record.learner}
										onOpenProviders={() => setActive("keys")}
										onModelsChange={(next: ModelsSettings) =>
											void write("models", next)
										}
										onSectionChange={(next, confirms) =>
											write("agent", next, confirms && (stored => confirms(stored.agent ?? {})))
										}
										onAgentUpdate={updateAgent}
										onDeletePromptOverride={deletePromptOverride}
										onCompactionChange={(next: CompactionSettings) =>
											write("compaction", next)
										}
										onLearnerChange={(next: LearnerMemorySettings) =>
											write("learner", next)
										}
									/>
								</SettingsSection>
							)}
							{active === "appearance" && (
								<SettingsSection
									title="Appearance"
									testid="section-appearance"
								>
									<AppearanceSection
										refreshShared={() => setReloadNonce(n => n + 1)}
										appearance={record.appearance}
										onSectionChange={(next: AppearanceSettings) =>
											write("appearance", next)
										}
									/>
								</SettingsSection>
							)}
							{active === "graph" && (
								<SettingsSection
									title="Knowledge Graph"
									testid="section-graph"
								>
									<GraphSection
										graph={record.graph}
										onSectionChange={(next: GraphSettings) =>
											write("graph", next)
										}
									/>
								</SettingsSection>
							)}
							{active === "keyboard" && (
								<SettingsSection
									title="Keyboard"
									hint="Stored on this device"
									testid="section-keyboard"
								>
									<KeyboardSection />
								</SettingsSection>
							)}
						</div>
					)}
					</>)}
				</div>
				</SettingsDiscoveryContext.Provider>
			</div>
		</div>
	);
	return (
		<>
			{renderFrame ? renderFrame(frame) : frame}
			<IntroGuideDialog
				open={tourOpen}
				onClose={() => setTourOpen(false)}
				onComplete={() => {
					setTourOpen(false);
					if (record && !record.general?.introDismissed) void patchGeneral({ introDismissed: true });
				}}
			/>
		</>
	);
}

function RemoteServerConnectionRow() {
	const canChangeServerUrl = useCanChangeServerUrl();
	const canSwitchToServer = useCanSwitchFromLocalToServer();
	if (!canChangeServerUrl && !canSwitchToServer) return null;
	if (canSwitchToServer) {
		return (
			<SettingsRow
				label="Server connection"
				hint="Running locally on this computer. You can connect to a self-hosted server and migrate your local data anytime."
				testid="row-local-server-mode"
			>
				<Button
					type="button"
					size="xs"
					variant="outline"
					data-testid="connect-remote-server"
					className="min-h-11 px-3"
					onClick={() => {
						void window.lh?.changeServerUrl?.();
					}}
				>
					Connect to a server
				</Button>
			</SettingsRow>
		);
	}
	const connectedOrigin =
		typeof window !== "undefined" && typeof window.location?.origin === "string" && window.location.origin !== "null"
			? window.location.origin
			: null;
	return (
		<SettingsRow
			label="Server connection"
			hint={connectedOrigin ? `Connected to ${connectedOrigin}` : "Connected to a remote LearnHarness server"}
			testid="row-remote-server"
		>
			<Button
				type="button"
				size="xs"
				variant="outline"
				data-testid="change-server-url"
				className="min-h-11 px-3"
				onClick={() => {
					void window.lh?.changeServerUrl?.();
				}}
			>
				Change Server URL
			</Button>
		</SettingsRow>
	);
}

function AccountSessionRow() {
	const [session, setSession] = useState<SessionStatusResponse | null>(null);
	const [signingOut, setSigningOut] = useState(false);

	useEffect(() => {
		let active = true;
		fetch("/api/auth/session")
			.then((r) => (r.ok ? (r.json() as Promise<SessionStatusResponse>) : null))
			.then((data) => {
				if (active && data) setSession(data);
			})
			.catch(() => {});
		return () => { active = false; };
	}, []);

	if (!session?.authRequired || !session.authenticated) return null;

	return (
		<SettingsRow
			label="Server account"
			hint={session.username ? `Signed in as ${session.username}` : "Signed in"}
			testid="row-server-account"
		>
			<Button
				type="button"
				size="xs"
				variant="outline"
				disabled={signingOut}
				data-testid="settings-sign-out"
				className="min-h-11 px-3"
				onClick={async () => {
					setSigningOut(true);
					signOutComposerDrafts();
					await fetch("/api/auth/logout", { method: "POST" }).catch(() => {});
					window.location.assign("/login");
				}}
			>
				{signingOut ? "Signing out…" : "Sign out"}
			</Button>
		</SettingsRow>
	);
}
