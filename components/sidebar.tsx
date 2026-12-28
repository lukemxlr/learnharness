"use client";

import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { startWhenActive } from "@/components/document-start";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { MenuShell } from "@/components/menu-shell";
import { focusKeyboardVisible } from "@/components/focus-visible";
import { DeleteFolderDialog, DeleteSessionDialog, folderDeleteCopy, type DeleteDialogCopy } from "@/components/delete-session-dialog";
import type { ChatDeleteMode, ThemeMode } from "@/src/core";
import { BookOpenCheckIcon, ChevronDownIcon, DumbbellIcon, EllipsisIcon, FolderOpenIcon, FolderPlusIcon, GraduationCapIcon, LayoutDashboardIcon, PanelLeftCloseIcon, PanelLeftOpenIcon, PlusIcon, SearchIcon, SettingsIcon, Share2Icon, XIcon } from "lucide-react";
import { ActivitySection } from "@/components/activity-dock";
import { CoverageMenuBlock } from "@/components/extraction-coverage";
import { LhMark } from "@/components/lh-mark";
import { BrailleSpinner } from "@/components/braille-spinner";
import { KeyboardShortcuts } from "@/components/keyboard-shortcuts";
import { SettingsDialogProvider, useSettingsDialog } from "@/components/settings/settings-dialog.tsx";
import { Hint } from "@/components/ui/hint";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { buildSessionTree, flattenSessionTree, folderDeletionScope, placementOf, type FolderDeletionScope, type SessionTreeNode } from "@/src/core";
import { useSourceDirectory } from "@/components/source-directory";
import { NewFolderRow, SidebarFolderRow, SidebarFolderRule, SIDEBAR_COMPACT_ROW, sidebarNameFont, sidebarRail, sidebarRowBox, useOpenFolders, useSidebarDrop } from "@/components/sidebar-folders";
import { useAppearance } from "@/components/settings/appearance";
import { SourceDragRow } from "@/components/source-folder-tree";
import { OverlayScrollArea } from "@/components/overlay-scroll";
import { useNotifyHub, useServerEvent, useServerResync } from "@/components/server-events";
import type { ChatListItem } from "@/src/core";
import { kbdEventForAction } from "@/src/core";
import { notifySettingsSaved } from "@/components/settings-signal";
import { PluginWidgets, usePlugins } from "@/components/plugins";
import { PluginSidebarNavItems } from "@/components/plugin-chrome";
import { HostContentRootContext, HostRouteLifetimeProvider } from "@/components/host-content-root";
import { isInteractionScopeEligible } from "@/components/plugin-input-focus";
import { InteractionLayersProvider, isInteractionElementVisible, useInteractionLayers, useOptionalInteractionLayers } from "@/components/interaction-layers";
import { StartupMessage, type StartupMessageOffer } from "@/components/startup-message";

/**
 * Toggleable sidebar — NOT a modal drawer: no backdrop, no focus theft. It
 * sits inline next to the content and can stay open while working in a
 * session. Open state persists across pages (provider lives in the root
 * layout) and across reloads (localStorage).
 */

import { SIDEBAR_STORAGE_KEY as STORAGE_KEY, SIDEBAR_AUTOCLOSE, readSidebarLayout } from "@/components/sidebar-boot";

/*
 * Narrow-window behavior (owner, 2026-09-17): below SIDEBAR_AUTOCLOSE the
 * sidebar would squeeze the page below the 640px window floor (the two
 * numbers compose: 640 + 288 sidebar = 928), so it auto-closes — and
 * auto-RESTORES when the window widens again (owner choice: the sidebar
 * pops back, not a manual re-open). The whole behavior is one expression:
 * rendered = pref && !narrow, where pref is the persisted user choice.
 * Manual closes persist and stay closed; auto-close does not touch the
 * preference. Opening the sidebar while narrow asks the Electron shell to
 * widen the window to the threshold (window.lh.expandWindow, IPC in
 * electron/main.cjs) — the resize listener flips `narrow` and the sidebar
 * appears. In the plain browser there is no window to widen and no
 * suppression — a narrow tab opens the sidebar if the user says so.
 *
 * Mirrors SIDEBAR_AUTOCLOSE in electron/main.cjs — keep in sync.
 */
import type { ChatGPTControlBridge, LocalMigrationResult, LocalMigrationSummary, NativeSubscriptionControlBridge } from "@/src/core";
import type { UpdateState } from "@/components/settings/update-settings.tsx";
import { FilePathDropZone } from "@/components/file-path-drop-zone";
import { readVisualViewport, subscribeVisualViewport, syncVisualViewportVars } from "@/components/visual-viewport";
import type { DesktopUIPreferences } from "@/components/ui-preferences";
export { SIDEBAR_AUTOCLOSE };

declare global {
	interface Window {
		/** Preload bridge (electron/preload.cjs / preload-remote.cjs) — Electron only, absent in the browser. */
		lh?: {
			/** Read-only host OS; determines the native-control gutter. */
			platform?: string;
			/** True when running inside the remote-server Electron wrapper (preload-remote.cjs). */
			isRemoteMode?: boolean;
			/** Read-only Electron desktop app version (preload-remote.cjs). */
			getAppVersion?: () => Promise<string>;
			/** Read/write remote-mode desktop auto-update preference in remote-config.json. */
			getAutoUpdate?: () => Promise<boolean>;
			setAutoUpdate?: (on: boolean) => Promise<boolean>;
			/** Opens the remote server connection setup screen in Electron mode. */
			changeServerUrl?: () => Promise<unknown>;
			/** Inspect fixed local desktop data directory counts for 1-click server migration. */
			inspectLocalProfile?: () => Promise<LocalMigrationSummary>;
			/** Run dry-run or live 1-click migration from local desktop data to connected remote server. */
			migrateLocalProfile?: (opts?: { dryRun?: boolean }) => Promise<LocalMigrationResult>;
			/** Resolve an OS-backed File without copying/uploading its contents. */
			getPathForFile?: (file: File) => string;
			/** Choose one original directory path, without reading its contents. */
			chooseAttachmentFolder?: () => Promise<string | null>;
			/** External Next desktop-dev uses the server's web connections. */
			subscriptionTransport?: "desktop" | "web";
			openSubscriptionBrowser?: (action: string) => Promise<void>;
			chatgpt?: ChatGPTControlBridge;
			subscriptions?: NativeSubscriptionControlBridge;
			uiPreferences?: DesktopUIPreferences;
			expandWindow: (minimumCssWidth?: number) => void;
			/** Native chrome follows the active theme (theme wave): main sets
			 *  themeSource and repaints the window background / overlay. */
			setAppearance?: (a: { mode: ThemeMode; background: string }) => void;
			/** The zoom truth (owner round 7): subscribes to "lh:zoom" pushes; returns unsubscribe. */
			onZoom?: (cb: (factor: number) => void) => () => void;
			getZoom?: () => Promise<number>;
			/** Observational update events and a snapshot for late subscribers. */
			onUpdateStatus?: (cb: (status: UpdateState) => void) => () => void;
			getUpdateState?: () => Promise<UpdateState>;
			/** Explicit manual check also downloads and stages available updates. */
			checkForUpdates?: () => Promise<void>;
			installUpdate?: () => void;
			onOpenSettings?: (cb: (section: string) => void) => () => void;
			takeStartupMessage?: () => Promise<StartupMessageOffer | null>;
			dismissStartupMessage?: (id: string) => Promise<boolean>;
		};
	}
}

export function sessionFocusPathFor(pathname: string | null): string | null {
	if (!pathname || !pathname.startsWith("/chat/")) return null;
	const id = pathname.slice("/chat/".length);
	if (!id || id === "new" || id.includes("/")) return null;
	return pathname;
}

const SidebarContext = createContext<{
	open: boolean;
	requestedOpen: boolean;
	reportSessionDrawer: (owner: HTMLElement, needed: boolean) => void;
	isDrawer: boolean;
	isElectron: boolean;
	focusMode: boolean;
	setFocusMode: (active: boolean) => void;
	sessionFocus: boolean;
	enterSessionFocus: (chatId: string, keyboard?: boolean) => void;
	exitSessionFocus: (keyboard?: boolean) => void;
	toggle: () => void;
	closeDrawer: () => void;
}>({
	open: false,
	requestedOpen: false,
	reportSessionDrawer: () => {},
	isDrawer: false,
	isElectron: false,
	focusMode: false,
	setFocusMode: () => {},
	sessionFocus: false,
	enterSessionFocus: () => {},
	exitSessionFocus: () => {},
	toggle: () => {},
	closeDrawer: () => {},
});

export function useSidebar() {
	return useContext(SidebarContext);
}

export function SidebarProvider({ children }: { children: React.ReactNode }) {
	useEffect(() => {
		if (typeof window === "undefined" || typeof document === "undefined") return;
		const sync = () => syncVisualViewportVars(document, readVisualViewport(window));
		sync();
		return subscribeVisualViewport(window, sync);
	}, []);
	const hub = useNotifyHub();
	useEffect(() => {
		const bridge = window.lh?.chatgpt;
		if (bridge) {
			const off = bridge.onChange(() => notifySettingsSaved("keys"));
			notifySettingsSaved("keys"); // cover changes missed before this root-lifetime subscription
			return off;
		}
		if (!hub) return;
		const offEvent = hub.subscribe("subscriptions-changed", () => notifySettingsSaved("keys"));
		const offResync = hub.onResync(() => notifySettingsSaved("keys"));
		return () => {
			offEvent();
			offResync();
		};
	}, [hub]);
	// Start closed & non-Electron so server and client first-render ALWAYS agree (zero hydration mismatch).
	const [ready, setReady] = useState(false);
	const [desktopOpen, setDesktopOpen] = useState(false);
	const [drawerOpen, setDrawerOpen] = useState(false);
	const [narrow, setNarrow] = useState(false);
	const [viewportDrawer, setViewportDrawer] = useState(false);
	const [drawerOwner, setDrawerOwner] = useState<HTMLElement | null>(null);
	const reportSessionDrawer = useCallback((owner: HTMLElement, needed: boolean) => {
		setDrawerOwner(current => needed ? owner : current === owner ? null : current);
	}, []);
	const isDrawer = viewportDrawer || drawerOwner !== null;
	const [isElectron, setIsElectron] = useState(false);
	const [focusMode, setFocusMode] = useState(false);
	const pathname = usePathname();
	const [sessionFocusPath, setSessionFocusPath] = useState<string | null>(null);
	const [lastPathname, setLastPathname] = useState(pathname);
	const pendingFocusRef = useRef<
		| { kind: "enter"; pathname: string; keyboard: boolean }
		| { kind: "exit"; pathname: string; sessionId: string; keyboard: boolean }
		| null
	>(null);
	const [motionEnabled, setMotionEnabled] = useState(false);

	useEffect(() => {
		const { electron: hasElectronBridge, requested, narrow, drawer } = readSidebarLayout(window);
		setIsElectron(hasElectronBridge);
		if (hasElectronBridge) {
			document.documentElement.classList.add("lh-electron");
			document.documentElement.dataset.lhPlatform = window.lh?.platform ?? "";
		}

		// THE ZOOM TRUTH (owner round 7, 2026-10-05): ⌘±/⌘0 zoom the UI
		// (Electron zoomFactor) while the native traffic lights stay
		// physical-fixed — the CSS gutter lengths divide by this factor so
		// their RENDERED size never moves. getZoom covers the first-paint
		// race; every later change arrives as an lh:zoom push.
		const setZoomVar = (factor: number) =>
			document.documentElement.style.setProperty("--lh-zoom", String(factor));
		const off = window.lh?.onZoom?.(setZoomVar);
		void window.lh?.getZoom?.().then(setZoomVar);

		setReady(true);
		setDesktopOpen(requested);
		setNarrow(narrow);
		setViewportDrawer(drawer);
		return () => {
			off?.();
		};
	}, []);

	// Responsive viewport tracking: Electron uses SIDEBAR_AUTOCLOSE + expandWindow,
	// whereas browser / iPadOS Safari / remote tablet viewports below DRAWER_BREAKPOINT
	// switch to a true overlay drawer that defaults closed and never squeezes <main>.
	useEffect(() => {
		const onResize = () => {
			setMotionEnabled(false);
			const { narrow, drawer: nextDrawer } = readSidebarLayout(window);
			setNarrow(narrow);
			setViewportDrawer(nextDrawer);
		};
		window.addEventListener("resize", onResize);
		const vv = window.visualViewport;
		vv?.addEventListener?.("resize", onResize);
		const mql = typeof window.matchMedia === "function" ? window.matchMedia("(max-width: 1023.98px)") : null;
		mql?.addEventListener?.("change", onResize);
		return () => {
			window.removeEventListener("resize", onResize);
			vv?.removeEventListener?.("resize", onResize);
			mql?.removeEventListener?.("change", onResize);
		};
	}, []);

	if (pathname !== lastPathname) {
		setLastPathname(pathname);
		if (sessionFocusPath !== null) setSessionFocusPath(null);
		if (drawerOpen) setDrawerOpen(false);
	}

	const activeSessionPath = sessionFocusPathFor(pathname);
	const sessionFocus = !focusMode && sessionFocusPath !== null && activeSessionPath !== null && sessionFocusPath === activeSessionPath;
	const sidebarHiddenByFocus = focusMode || sessionFocus;

	// Do not reopen an old overlay when the panel is shown again.
	if (!isDrawer && drawerOpen) setDrawerOpen(false);
	const effectiveOpen = !sidebarHiddenByFocus && (isDrawer ? drawerOpen : desktopOpen && !narrow);

	const focusStateRef = useRef({ pathname, sessionFocus, effectiveOpen });
	useLayoutEffect(() => {
		focusStateRef.current = { pathname, sessionFocus, effectiveOpen };
	}, [pathname, sessionFocus, effectiveOpen]);

	const enterSessionFocus = useCallback((chatId: string, keyboard = false) => {
		if (focusMode) return;
		const targetPath = `/chat/${chatId}`;
		if (sessionFocusPathFor(pathname) !== targetPath) return;
		pendingFocusRef.current = { kind: "enter", pathname: targetPath, keyboard };
		setMotionEnabled(false);
		setDrawerOpen(false);
		setSessionFocusPath(targetPath);
	}, [focusMode, pathname]);

	const exitSessionFocus = useCallback((keyboard = false) => {
		if (!sessionFocus || !sessionFocusPath) return;
		const sessionId = sessionFocusPath.slice("/chat/".length);
		pendingFocusRef.current = { kind: "exit", pathname: sessionFocusPath, sessionId, keyboard };
		setMotionEnabled(false);
		setSessionFocusPath(null);
	}, [sessionFocus, sessionFocusPath]);

	useEffect(() => {
		const pending = pendingFocusRef.current;
		if (!pending) return;
		if (pending.pathname !== pathname) {
			pendingFocusRef.current = null;
			return;
		}
		if (pending.kind === "enter" && !sessionFocus) return;
		if (pending.kind === "exit" && sessionFocus) return;
		const schedule = typeof requestAnimationFrame === "function"
			? requestAnimationFrame
			: (cb: FrameRequestCallback) => window.setTimeout(() => cb(0), 0);
		const cancel = typeof cancelAnimationFrame === "function"
			? cancelAnimationFrame
			: (id: number) => window.clearTimeout(id);
		const frame = schedule(() => {
			if (pendingFocusRef.current === pending) pendingFocusRef.current = null;
			const current = focusStateRef.current;
			if (current.pathname !== pending.pathname) return;
			if (pending.kind === "enter") {
				if (!current.sessionFocus) return;
				const exitTrigger = document.querySelector<HTMLElement>('[data-testid="exit-focus-mode"]');
				if (isInteractionElementVisible(exitTrigger)) focusKeyboardVisible(exitTrigger, pending.keyboard);
				return;
			}
			if (current.sessionFocus) return;
			if (current.effectiveOpen) {
				const escapedId = typeof CSS !== "undefined" && typeof CSS.escape === "function"
					? CSS.escape(pending.sessionId)
					: pending.sessionId.replace(/["\\]/g, "\\$&");
				const activeRow = document.querySelector<HTMLElement>(`aside.study-sidebar button[data-session-id="${escapedId}"]`);
				if (isInteractionElementVisible(activeRow)) {
					activeRow.scrollIntoView?.({ block: "nearest" });
					focusKeyboardVisible(activeRow, pending.keyboard);
					return;
				}
				const closeSidebar = document.querySelector<HTMLElement>('aside.study-sidebar button[aria-label="Close sidebar"]');
				if (isInteractionElementVisible(closeSidebar)) focusKeyboardVisible(closeSidebar, pending.keyboard);
				return;
			}
			const menuTrigger = document.querySelector<HTMLElement>('[data-testid="sidebar-menu-trigger"]');
			if (isInteractionElementVisible(menuTrigger)) focusKeyboardVisible(menuTrigger, pending.keyboard);
		});
		return () => cancel(frame);
	}, [pathname, sessionFocus, effectiveOpen]);

	// A later automatic layout change must never inherit toggle motion.
	useEffect(() => {
		if (!motionEnabled) return;
		const end = setTimeout(() => setMotionEnabled(false), 200);
		return () => clearTimeout(end);
	}, [motionEnabled, desktopOpen, drawerOpen]);

	const closeDrawer = useCallback(() => {
		setMotionEnabled(false);
		setDrawerOpen(false);
	}, []);

	const toggle = useCallback(() => {
		if (focusMode || sessionFocus) return;
		setMotionEnabled(true);
		if (isDrawer) {
			setDrawerOpen((v) => !v);
			return;
		}
		if (isElectron && typeof window.lh?.expandWindow === "function") {
			if (narrow && !desktopOpen) {
				localStorage.setItem(STORAGE_KEY, "0");
				setDesktopOpen(true);
				window.lh.expandWindow();
				return;
			}
			setDesktopOpen((v) => {
				localStorage.setItem(STORAGE_KEY, v ? "0" : "1");
				return !v;
			});
			return;
		}
		setDesktopOpen((v) => {
			localStorage.setItem(STORAGE_KEY, v ? "0" : "1");
			return !v;
		});
	}, [focusMode, sessionFocus, isElectron, narrow, desktopOpen, isDrawer]);

	// ⌘B: the global shortcut dispatches kbdEventForAction("toggle-sidebar")
	// and the context answers on exactly that name — the shared spelling
	// is the fix for the interlude bug (the listener sat on the pre-
	// convention name "lh:toggle-sidebar" while the dispatcher sent
	// "lh:kbd-toggle-sidebar", so ⌘B silently did nothing; owner
	// 2026-09-25).
	useEffect(() => {
		const event = kbdEventForAction("toggle-sidebar");
		const onToggle = () => toggle();
		window.addEventListener(event, onToggle);
		return () => window.removeEventListener(event, onToggle);
	}, [toggle]);

	const sidebarContextValue = useMemo(
		() => ({ open: effectiveOpen, requestedOpen: desktopOpen, reportSessionDrawer, isDrawer, isElectron, focusMode, setFocusMode, sessionFocus, enterSessionFocus, exitSessionFocus, toggle, closeDrawer }),
		[effectiveOpen, desktopOpen, reportSessionDrawer, isDrawer, isElectron, focusMode, sessionFocus, enterSessionFocus, exitSessionFocus, toggle, closeDrawer],
	);

	return (
		<SidebarContext.Provider value={sidebarContextValue}>
			{/* Transitions only enable after an explicit user toggle — guarantees zero slide-in clipping on initial load or resize */}
			<div
				data-sidebar-frame=""
				data-sidebar-boot={ready ? undefined : ""}
				className={cn(
					"flex h-dvh w-full overflow-hidden overscroll-none",
					motionEnabled && !sidebarHiddenByFocus && "[&_.sidebar-motion]:transition-[width,margin,opacity,transform] [&_.sidebar-motion]:duration-200",
				)}
			>
				{children}
			</div>
		</SidebarContext.Provider>
	);
}

/** Hamburger for page headers — only visible when the sidebar is closed.
 *
 *  Owner, round 6c: the toggle is ALWAYS MOUNTED, owning a slot whose
 *  width+margin animate in LOCKSTEP with the sidebar's own width
 *  transition (same duration-200, same easing, both gated on mount) —
 *  before, it mounted/unmounted in one frame, so its 48px footprint
 *  (button + gap) popped and dragged the title and chips sideways while
 *  the sidebar was still mid-slide. When open the slot is exactly zero
 *  (w-0 -mr-3: width 0, the negative margin cancels the header's gap-3),
 *  so resting layouts are pixel-identical to the old conditional render.
 *  The icon fades with the slot and is clipped by it as it collapses —
 *  no popping in either direction. */
export function SidebarToggle() {
	const { open, isDrawer, focusMode, sessionFocus, exitSessionFocus, toggle } = useSidebar();
	if (focusMode) return null;
	if (sessionFocus) {
		return (
			<span key="session-focus-exit" className="sidebar-motion lh-no-drag relative flex h-11 w-auto mr-0 shrink-0 items-center justify-center lh-closed-toggle">
				<Hint label="Exit focus mode" side="bottom">
					<Button
						variant="ghost"
						size="sm"
						data-testid="exit-focus-mode"
						aria-label="Exit focus mode"
						onClick={(e) => exitSessionFocus(e.detail === 0)}
						className="sidebar-motion min-h-11 min-w-11 duration-0 gap-1.5 px-2.5 max-sm:w-11 max-sm:px-0 max-sm:has-[>svg]:px-0 font-sans text-sm font-medium text-muted-foreground hover:text-foreground"
					>
						<PanelLeftOpenIcon className="size-4 shrink-0" aria-hidden="true" />
						<span className="max-sm:sr-only">Exit focus mode</span>
					</Button>
				</Hint>
			</span>
		);
	}
	const collapsed = open && !isDrawer;
	return (
		<span
			key="sidebar-toggle"
			className={cn(
				"sidebar-motion lh-no-drag relative flex h-11 shrink-0 items-center justify-center",
				collapsed ? "w-0 -mr-3 overflow-hidden" : isDrawer ? "w-auto mr-0 lh-closed-toggle" : "w-11 mr-0 lh-closed-toggle",
			)}
		>
			<Hint label={isDrawer ? "Open menu" : "Open sidebar"} action="toggle-sidebar">
			<Button
				variant="ghost"
				size={isDrawer ? "sm" : "icon"}
				data-testid="sidebar-menu-trigger"
				aria-label={isDrawer ? "Open menu" : "Open sidebar"}
				aria-hidden={collapsed}
				tabIndex={collapsed ? -1 : 0}
				onClick={toggle}
				className={cn(
					"sidebar-motion min-h-11 duration-0 font-sans",
					isDrawer ? "gap-1.5 px-2.5 text-sm font-medium text-muted-foreground hover:text-foreground" : "size-11",
					collapsed ? "pointer-events-none opacity-0" : "opacity-100",
				)}
			>
				<PanelLeftOpenIcon className="size-4 shrink-0" />
				{isDrawer && <span>Menu</span>}
			</Button>
			</Hint>
		</span>
	);
}

/**
 * The row's status indicator (owner, minimal-color round): the braille
 * spinner, ONLY while a teach turn is in flight — monochrome motion, the
 * terminal's own glyph, existing exactly as long as the work does and
 * vanishing the moment it ends. Every other state renders NOTHING:
 * phases only advance (all sessions end in Teaching — phase-as-signal was
 * decoration, now retired app-wide), and question-pending is the dominant
 * RESTING state of real sessions — a resting state has no scan value, so
 * the meta line's "Waiting for input" text carries it. Idle is the
 * absence of a signal, by design.
 */
function SessionStatus({ busy }: { busy: boolean }) {
	if (!busy) return null;
	return <BrailleSpinner />;
}

/** Compact "how long ago": "just now", "5m ago", "3h ago", "2d ago",
 *  then a plain date. How long a session has been WAITING matters more
 *  than an absolute timestamp. Beyond a week the date renders ISO
 *  (YYYY-MM-DD, zero-padded) — the international standard: unambiguous
 *  in any locale and it sorts (owner, typography round 5; the old
 *  M/D/YYYY was the US convention. A user-locale setting can come later
 *  — trivial, a format function swap). Pure — exported for tests. */
export function timeAgo(iso: string, now = new Date()): string {
	const ms = now.getTime() - new Date(iso).getTime();
	if (ms < 60_000) return "just now";
	const min = Math.floor(ms / 60_000);
	if (min < 60) return `${min}m ago`;
	const h = Math.floor(min / 60);
	if (h < 24) return `${h}h ago`;
	const d = Math.floor(h / 24);
	if (d < 7) return `${d}d ago`;
	const date = new Date(iso);
	const mm = String(date.getMonth() + 1).padStart(2, "0");
	const dd = String(date.getDate()).padStart(2, "0");
	return `${date.getFullYear()}-${mm}-${dd}`;
}

/** The row's second line: the state when a state exists (waiting/working),
 *  otherwise just how long ago. The message count is DROPPED (owner,
 *  typography round 5): it informed no decision — clutter. messageCount
 *  still rides the API payload, so this is a one-line flip back if it's
 *  ever wanted. */
function sessionMeta(chat: ChatListItem): string {
	if (chat.compacting) return `Compacting context · ${timeAgo(chat.updatedAt)}`;
	if (chat.pendingQuestion) return `Waiting for input · ${timeAgo(chat.updatedAt)}`;
	if ((chat.kind ?? "teach") === "practice" && chat.pendingProblem) {
		return `Problem waiting · ${timeAgo(chat.updatedAt)}`;
	}
	if (chat.busy) return "Working…";
	return timeAgo(chat.updatedAt);
}

/**
 * One session row: the status spinner (only while working), then title +
 * state-aware meta. Exported for render tests — pure function of the
 * list item.
 */
export function SessionRow({
	chat,
	active,
	onOpen,
	kbdSelected = false,
	onContextMenu,
	onOpenMenu,
	depth = 0,
	compact = false,
}: {
	chat: ChatListItem;
	compact?: boolean;
	active: boolean;
	onOpen: () => void;
	/** Folder depth in the sidebar tree (0 = unfiled). */
	depth?: number;
	/** Keyboard-cycle highlight (shortcut wave A: Alt+↑/↓ + Alt+Enter) —
	 *  visually distinct from the active session, which stays filled. */
	kbdSelected?: boolean;
	/** Right-click opens the context menu (wave 6: Rename / Delete). */
	onContextMenu?: (e: React.MouseEvent<HTMLButtonElement>) => void;
	/** Touch-accessible 1-tap menu trigger (opens the same MenuShell as right-click). */
	onOpenMenu?: (anchor: HTMLElement) => void;
}) {
	const inner = (
		<>
			<SessionStatus busy={chat.busy || chat.compacting} />
			<span className="min-w-0 flex-1 font-sans">
				<span className={cn("block leading-snug", compact ? cn("truncate", sidebarNameFont(true)) : "line-clamp-2 text-sm text-foreground")}>{chat.title}</span>
				{!compact && <span className="mt-0.5 block text-xs text-muted-foreground">{sessionMeta(chat)}</span>}
			</span>
			{/* The dumbbell rides the FAR RIGHT (owner round 6, 2026-10-05) —
			    was left of the name; right-aligned keeps the titles flush with
			    the teaching rows and reads cleaner. */}
			{(chat.kind ?? "teach") === "practice" && (
				<DumbbellIcon className="size-3.5 shrink-0 text-muted-foreground/70" aria-label="Practice session" />
			)}
		</>
	);
	if (!onOpenMenu) {
		return (
			<button
				type="button"
				onClick={onOpen}
				onContextMenu={onContextMenu}
				aria-current={active ? "page" : undefined}
				data-testid={kbdSelected ? "session-row-kbd" : "session-row"}
				data-session-id={chat.id}
				className={cn(
					"relative flex w-full items-center gap-2 pr-3 text-left hover:bg-accent",
					compact ? SIDEBAR_COMPACT_ROW : "min-h-11 py-2",
					active && "bg-accent",
					kbdSelected && !active && "bg-accent/60 ring-1 ring-inset ring-border",
				)}
				style={{ paddingLeft: sidebarRowBox(depth).paddingLeft }}
			>
				{inner}
			</button>
		);
	}
	return (
		<div
			className={cn(
				"group/row relative flex w-full items-center hover:bg-accent",
				active && "bg-accent",
				kbdSelected && !active && "bg-accent/60 ring-1 ring-inset ring-border",
			)}
		>
			<button
				type="button"
				onClick={onOpen}
				onContextMenu={onContextMenu}
				aria-current={active ? "page" : undefined}
				data-testid={kbdSelected ? "session-row-kbd" : "session-row"}
				data-session-id={chat.id}
				className={cn(
					"flex min-w-0 flex-1 items-center gap-2 pr-1 text-left",
					compact ? SIDEBAR_COMPACT_ROW : "min-h-11 py-2",
				)}
				style={{ paddingLeft: sidebarRowBox(depth).paddingLeft }}
			>
				{inner}
			</button>
			<button
				type="button"
				aria-label={`More actions for ${chat.title}`}
				title="Session options"
				data-testid="session-row-more"
				onClick={(e) => {
					e.stopPropagation();
					onOpenMenu(e.currentTarget);
				}}
				className="mr-1 flex size-11 min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md text-muted-foreground/70 opacity-100 transition-opacity hover:bg-background/60 hover:text-foreground lg:opacity-45 lg:focus-visible:opacity-100 lg:group-hover/row:opacity-100 [@media(hover:none),(pointer:coarse)]:opacity-100"
			>
				<EllipsisIcon className="size-4" aria-hidden="true" />
			</button>
		</div>
	);
}

/** The inline-rename row (wave 6): same geometry as SessionRow, but the
 *  title line becomes a text input — select-all on entry (the click means
 *  "replace", the header rename's rule), Enter/blur commits, Esc discards.
 *  The row retains the list's density mid-edit. */
export function RenameRow({ chat, onCommit, onCancel, depth = 0, compact = false }: { chat: ChatListItem; onCommit: (next: string) => void; onCancel: () => void; depth?: number; compact?: boolean }) {
	const [draft, setDraft] = useState(chat.title);
	const interactions = useOptionalInteractionLayers();
	const inputRef = useRef<HTMLInputElement | null>(null);
	useEffect(() => {
		const el = inputRef.current;
		if (el) {
			el.focus();
			el.select();
		}
	}, []);
	return (
		<div
			data-testid="session-rename-row"
			className={cn("relative flex w-full items-center bg-accent pr-3", compact ? SIDEBAR_COMPACT_ROW : "py-2")}
			style={{ paddingLeft: sidebarRowBox(depth).paddingLeft }}
		>
			{/* NOTHING MOVES (owner, polish round): an idle row renders no
			    status spacer (SessionStatus is null when not busy), so the
			    title starts at the row's own px-3 — 12px in. The old rename
			    row always carried a 14px spacer + gap + the input's border
			    and padding, landing the text ~41px in (and the meta with
			    it). The input here is borderless and padding-free at the
			    exact title x; the underline is the only editing cue. */}
			<span className="flex min-w-0 w-full flex-col">
				<input
					ref={inputRef}
					value={draft}
					spellCheck={false}
					onChange={(e) => setDraft(e.target.value)}
					onBlur={() => onCommit(draft)}
					onKeyDown={(e) => {
						if (e.key === "Enter") e.currentTarget.blur();
						if (e.key === "Escape") {
							if (interactions && !interactions.isElementEligible(e.currentTarget)) return;
							interactions?.claimEscape(e);
							e.stopPropagation(); // discard, not also the sidebar/chat chains
							onCancel();
						}
					}}
					aria-label="Rename session"
					data-testid="session-rename-input"
					className={cn("w-full min-w-0 truncate border-0 border-b border-border bg-transparent px-0 text-foreground outline-none", compact ? sidebarNameFont(true) : "lh-input")}
				/>
				{!compact && <span className="block truncate text-xs text-muted-foreground">{sessionMeta(chat)}</span>}
			</span>
		</div>
	);
}

/** The three-way kind filter (practice sessions, owner 2026-10-04):
 *  Teaching / All / Practice — a client-side filter over the same
 *  snapshot, persisted in localStorage, defaulting to All. */
export type SessionKindFilter = "teach" | "all" | "practice";
const KIND_FILTER_KEY = "lh:session-kind-filter";

function SessionsSidebar() {
	const { appearance: { compactSessionList } } = useAppearance();
	const interactions = useInteractionLayers();
	const { open, isDrawer, isElectron, focusMode, sessionFocus, enterSessionFocus, toggle, closeDrawer } = useSidebar();
	const sidebarHiddenByFocus = focusMode || sessionFocus;
	const [chats, setChats] = useState<ChatListItem[] | null>(null);
	const [query, setQuery] = useState("");
	const [kindFilter, setKindFilter] = useState<SessionKindFilter>("all");
	const [sessionsExpanded, setSessionsExpanded] = useState(true);
	useEffect(() => {
		const stored = window.localStorage?.getItem(KIND_FILTER_KEY);
		if (stored === "teach" || stored === "all" || stored === "practice") setKindFilter(stored);
	}, []);
	const setFilter = useCallback((f: SessionKindFilter) => {
		setKindFilter(f);
		window.localStorage?.setItem(KIND_FILTER_KEY, f);
	}, []);
	const pathname = usePathname();
	const router = useRouter();
	const { open: openSettings } = useSettingsDialog();
	const { snapshot } = usePlugins();
	const cardsDisabled = snapshot.plugins.some(({ info }) => info.origin === "core" && info.id === "flashcards" && !info.enabled);

	/* New session (owner, 2026-09-13): NO POST — the button opens the
	   sessionless draft view; the session is created only when the first
	   message is sent (and that message becomes its title). Search: a
	   client-side filter over the poll snapshot — no server round trip. */
	const newSession = useCallback(() => {
		closeDrawer();
		router.push("/chat/new");
	}, [router, closeDrawer]);

	/* FUZZY (owner round 8, 2026-10-05): subsequence match ranked by
	 * fuzzyScore — prefix beats word-boundary beats scattered. FOLDERS
	 * (approved plan): the list is the shared source organization's tree;
	 * the type filter still narrows sessions first, search keeps matching
	 * titles only, and each tree level ranks by match while searching.
	 * Outside search every level orders by recent activity. Any active
	 * filter or search hides folders without matches. */
	const { directory, failure: folderFailure, clearFailure: clearFolderFailure, reportFailure: reportFolderFailure, change: changeFolders } = useSourceDirectory(open);
	const organization = directory?.organization;
	const { openFolders, setOpen: setFolderOpen } = useOpenFolders();
	const searching = query.trim() !== "";
	// Search shows every folder open; collapsing one there affects only that
	// search, never the remembered open/closed state.
	const [searchFolds, setSearchFolds] = useState<{ query: string; ids: ReadonlySet<string> }>({ query: "", ids: new Set() });
	const searchFolded = useCallback((id: string) => searchFolds.query === query && searchFolds.ids.has(id), [searchFolds, query]);
	const isFolderOpen = useCallback((id: string) => searching ? !searchFolded(id) : openFolders.has(id), [searching, searchFolded, openFolders]);
	const toggleFolder = useCallback((id: string) => {
		if (searching) {
			setSearchFolds((previous) => {
				const ids = new Set(previous.query === query ? previous.ids : []);
				if (ids.has(id)) ids.delete(id); else ids.add(id);
				return { query, ids };
			});
			return;
		}
		setFolderOpen(id, !openFolders.has(id));
	}, [searching, query, openFolders, setFolderOpen]);
	const tree = useMemo(() => {
		if (!chats) return null;
		const include = kindFilter === "all" ? undefined : (c: ChatListItem) => (c.kind ?? "teach") === kindFilter;
		return buildSessionTree(chats, organization, { query, include });
	}, [chats, kindFilter, organization, query]);
	const rows = useMemo(() => tree && flattenSessionTree(tree, isFolderOpen), [tree, isFolderOpen]);
	// The keyboard walk follows the visible session rows in tree order.
	const shown = useMemo(() => rows?.flatMap((r) => r.type === "session" ? [r.session] : []) ?? null, [rows]);

	const refreshInFlightRef = useRef(false);
	const refresh = useCallback(async () => {
		// In-flight coalesce (S6): event bursts may land several refresh
		// calls at once — one fetch serves them all; anything newer arrives
		// with the next event's fetch.
		if (refreshInFlightRef.current) return;
		refreshInFlightRef.current = true;
		try {
			const res = await fetch("/api/chats", { cache: "no-store" });
			const d = (await res.json()) as { chats: ChatListItem[] };
			setChats(d.chats);
		} catch {
			// a transient failure keeps the last snapshot
			setChats((prev) => prev ?? []);
		} finally {
			refreshInFlightRef.current = false;
		}
	}, []);

	/* Instant rename propagation (2026-09-17): the chat header's rename
	   commits dispatch lh:chat-renamed; patch the snapshot in place instead
	   of waiting for the 2.5s poll. */
	useEffect(() => {
		const onRenamed = (e: Event) => {
			const { id, title } = (e as CustomEvent<{ id: string; title: string }>).detail;
			setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, title } : c)) : prev));
		};
		window.addEventListener("lh:chat-renamed", onRenamed);
		return () => window.removeEventListener("lh:chat-renamed", onRenamed);
	}, []);

	/* INSTANT TURN-STATE (owner, sidebar round 2026-10-02): the open
	   session broadcasts lh:turn-state the instant its turn starts
	   (submitted — the optimistic machine's own flip) and at settle —
	   busy mirrors the server's own definition (isTurnRunning), so the
	   patch is exact: spinner up the moment the action happens, cleared
	   and refetched once at settle (title/order move with turns). The
	   events channel is the backstop for everything only the server
	   knows: other windows, wake turns in unopened sessions. A start on
	   a chat not yet in the snapshot (a brand-new session) = one
	   immediate refresh instead of a patch. */
	const chatsRef = useRef(chats);
	chatsRef.current = chats;
	useEffect(() => {
		const onTurnState = (e: Event) => {
			const { id, running } = (e as CustomEvent<{ id: string; running: boolean }>).detail;
			if (running) {
				if (chatsRef.current?.some((c) => c.id === id)) {
					setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, busy: true } : c)) : prev));
				} else {
					void refresh(); // the brand-new session: it isn't in the snapshot yet
				}
				return;
			}
			setChats((prev) => (prev ? prev.map((c) => (c.id === id ? { ...c, busy: false } : c)) : prev));
			void refresh(); // settle: the server snapshot is now truthful — land it now
		};
		window.addEventListener("lh:turn-state", onTurnState);
		return () => window.removeEventListener("lh:turn-state", onTurnState);
	}, [refresh]);

	/* PUSH (architecture S6, 2026-10-02): the 2.5s poll is RETIRED — the
	   last standing network poll in the app. List truth arrives as
	   events: chats-changed (create/rename/delete — the list-SHAPE
	   writes), and turn-started/turn-settled for EVERY chat (unfiltered:
	   any chat's turn flips busy/order/phase in this list). Announced
	   fetches ride the 250ms trailing debounce (the S4/S5 law); resync
	   (reconnect / dev-restart) is immediate. lh:turn-state +
	   lh:chat-renamed stay for same-tab INSTANTS — local beats any
	   round-trip. */
	const refreshRef = useRef(refresh);
	refreshRef.current = refresh;
	const eventDebounceRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const scheduleEventRefresh = () => {
		if (eventDebounceRef.current) clearTimeout(eventDebounceRef.current);
		eventDebounceRef.current = setTimeout(() => {
			eventDebounceRef.current = undefined;
			void refreshRef.current();
		}, 250);
	};
	useServerEvent("chats-changed", scheduleEventRefresh);
	useServerEvent("turn-started", scheduleEventRefresh);
	useServerEvent("turn-settled", scheduleEventRefresh);
	useServerEvent("compaction-changed", scheduleEventRefresh);
	useServerResync(() => void refreshRef.current());
	useEffect(() => {
		// A full navigation can hide the document before React unmounts the sidebar.
		const cancelRefresh = () => {
			clearTimeout(eventDebounceRef.current);
			eventDebounceRef.current = undefined;
		};
		window.addEventListener("pagehide", cancelRefresh);
		return () => {
			window.removeEventListener("pagehide", cancelRefresh);
			cancelRefresh();
		};
	}, []);

	/* ── Keyboard seams (shortcut wave A, 2026-09-17; search-walk round
	   2026-10-10) ── ⌘⇧F focuses the search field — and THE SEARCH OWNS THE
	   WALK: ↑/↓ cycle the filtered list (wrap — "cycle"), Enter opens the
	   walked row, or the FIRST match when nothing is walked (owner,
	   2026-10-10 — the quick-open pattern: ⌘⇧F, type, Enter, done). The
	   Alt+↑/↓/↵ global cycle was RETIRED the same round: barely used,
	   felt laggy. Live reordering preserves the selected ID. The walk
	   follows whatever the query + kind filter leave. Mouse and keyboard
	   coexist: hovering doesn't claim, a click or an open clears the
	   selection. */
	const [kbdId, setKbdId] = useState<string | null>(null);
	const searchRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const drawerRef = useRef<HTMLElement>(null);
	const closeBtnRef = useRef<HTMLButtonElement>(null);

	/* ── Wave 6 chunk A: context menu + inline rename + deletion ──
	   Right-click a session row → MenuShell: the two management actions
	   first (owner ruling), then — below a hairline — the extraction
	   coverage block (owner-locked redesign 2026-09-24, order refined
	   2026-09-24: Rename/Delete on top, the numbers + manual Extract
	   affordance at the bottom). The anchor is the row that was
	   right-clicked — assigned into a ref before the state flip so the
	   shell measures it on its first (hidden) pass. */
	const [ctxChatId, setCtxChatId] = useState<string | null>(null);
	const ctxAnchorRef = useRef<HTMLElement | null>(null);
	const [renamingId, setRenamingId] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<ChatListItem | null>(null);

	const openContext = (e: React.MouseEvent<HTMLButtonElement>, chat: ChatListItem) => {
		e.preventDefault(); // suppress the native menu
		ctxAnchorRef.current = e.currentTarget;
		setCtxFolderId(null);
		setCtxChatId(chat.id);
	};

	const openRowMenu = (anchor: HTMLElement, chat: ChatListItem) => {
		ctxAnchorRef.current = anchor;
		setCtxFolderId(null);
		setCtxChatId((prev) => (prev === chat.id ? null : chat.id));
	};

	// The menu contract (agent-section's): any pointerdown outside the menu
	// or its row closes it; Esc is CLAIMED so it never also aborts a turn
	// or folds the sidebar. Right-clicking another row re-anchors: its
	// pointerdown closes this menu, its contextmenu opens the next.
	useEffect(() => {
		if (ctxChatId === null) return;
		const onPointerDown = (e: PointerEvent) => {
			if (!interactions.isElementEligible(document.querySelector<HTMLElement>('[data-testid="session-context-menu"]'))) return;
			const target = e.target as Node;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (ctxAnchorRef.current?.contains(target)) return;
			setCtxChatId(null);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [ctxChatId, interactions]);

	// Inline rename (owner ruling, wave 6): the row swaps to a text input;
	// commit rides the SAME plumbing as the header rename — PUT the title,
	// then lh:chat-renamed patches every listener (this sidebar's own
	// listener patches the snapshot instantly; an open chat header hears
	// it too). Esc discards; empty commit discards (the header's rules).
	const commitRename = useCallback(async (id: string, next: string) => {
		setRenamingId(null);
		const t = next.trim();
		if (t === "") return;
		try {
			const res = await fetch(`/api/chats/${id}`, {
				method: "PUT",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ title: t }),
			});
			if (!res.ok) throw new Error(`rename failed: ${res.status}`);
			window.dispatchEvent(new CustomEvent("lh:chat-renamed", { detail: { id, title: t } }));
		} catch (err) {
			console.error("rename failed:", err); // keep the old title
		}
	}, []);

	// Delete success: patch the list instantly (the poll is the backstop),
	// navigate home if the open session died (the chat view unmounts —
	// drafts die with it, no orphan bubbles), and announce the graph
	// revision so the graph view refetches (deletion is the one writer
	// the status poll can't see — no run ever transitions some→none).
	const onDeleted = useCallback(
		(id: string, _mode: ChatDeleteMode, graphRevision: number) => {
			setDeleting(null);
			setChats((prev) => (prev ? prev.filter((c) => c.id !== id) : prev));
			if (pathname === `/chat/${id}`) router.push("/");
			window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { revision: graphRevision } }));
		},
		[pathname, router],
	);

	useEffect(() => {
		const onFocusSearch = () => {
			if (sidebarHiddenByFocus) return;
			if (interactions.getActiveModal() || interactions.getTopLayer()?.kind === "popup") return;
			if (!open) toggle();
			// A clipped (overflow-hidden) input still focuses — the sidebar's
			// slide-in doesn't gate the keystroke.
			requestAnimationFrame(() => { if (isInteractionScopeEligible(searchRef.current, interactions)) searchRef.current?.focus(); });
		};
		window.addEventListener("lh:kbd-sessions-search", onFocusSearch);
		return () => window.removeEventListener("lh:kbd-sessions-search", onFocusSearch);
	}, [open, sidebarHiddenByFocus, toggle, interactions]);

	// Keep the kbd-selected row in view.
	useEffect(() => {
		if (kbdId === null) return;
		listRef.current?.querySelector(`[data-session-id="${CSS.escape(kbdId)}"]`)?.scrollIntoView({ block: "nearest" });
	}, [kbdId, shown]);

	useEffect(() => {
		if (!open) return;
		// Opening and navigation refetch. Events keep the open list fresh.
		return startWhenActive(() => { void refresh(); });
	}, [open, pathname, refresh]);

	/* ── Folders (approved plan): drag to move, right-click a folder for
	   Rename / New subfolder / Delete. ── */
	const folderDrop = useSidebarDrop(organization, changeFolders);
	const [creatingFolder, setCreatingFolder] = useState<{ parentId: string | null } | null>(null);
	const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
	const [ctxFolderId, setCtxFolderId] = useState<string | null>(null);
	const [moveFolderOpen, setMoveFolderOpen] = useState(false);
	const [deletingFolder, setDeletingFolder] = useState<{ id: string; name: string; copy: DeleteDialogCopy; scope: FolderDeletionScope } | null>(null);
	const folderAnchorRef = useRef<HTMLElement | null>(null);

	// Keep active session visible in drawer/sidebar when opened on a chat route
	useEffect(() => {
		if (!open || !pathname?.startsWith("/chat/")) return;
		const activeId = pathname.slice("/chat/".length);
		if (!activeId || activeId === "new") return;
		requestAnimationFrame(() => {
			listRef.current?.querySelector(`[data-session-id="${CSS.escape(activeId)}"]`)?.scrollIntoView({ block: "nearest" });
		});
	}, [open, pathname, chats]);

	const contentRoot = useContext(HostContentRootContext);
	const drawerNavigatedRef = useRef(false);

	const dismissDrawerToTrigger = useCallback((keyboard = false) => {
		drawerNavigatedRef.current = false;
		contentRoot?.removeAttribute("inert");
		closeDrawer();
		const trigger = document.querySelector<HTMLElement>('[data-testid="sidebar-menu-trigger"]');
		if (trigger && trigger.getAttribute("aria-hidden") !== "true") {
			focusKeyboardVisible(trigger, keyboard);
			return;
		}
		requestAnimationFrame(() => {
			focusKeyboardVisible(document.querySelector<HTMLElement>('[data-testid="sidebar-menu-trigger"]'), keyboard);
		});
	}, [closeDrawer, contentRoot]);

	const dismissDrawerForNav = useCallback(
		(targetHref?: string) => {
			if (!isDrawer) return;
			const targetPath = targetHref?.split("?")[0];
			if (targetPath && (targetPath === pathname || (targetPath === "/dashboard" && pathname === "/"))) {
				dismissDrawerToTrigger();
				return;
			}
			drawerNavigatedRef.current = true;
			closeDrawer();
		},
		[isDrawer, pathname, closeDrawer, dismissDrawerToTrigger],
	);

	// After navigating via the mobile/iPad drawer, move focus cleanly to the destination heading
	useEffect(() => {
		if (!drawerNavigatedRef.current) return;
		drawerNavigatedRef.current = false;
		requestAnimationFrame(() => {
			const target = contentRoot?.querySelector<HTMLElement>("h1, main") ?? document.querySelector<HTMLElement>("h1, main");
			if (!target) return;
			if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
			target.focus({ preventScroll: true });
		});
	}, [pathname, contentRoot]);

	const drawerSubStateRef = useRef({
		renamingId: null as string | null,
		ctxChatId: null as string | null,
		ctxFolderId: null as string | null,
		renamingFolderId: null as string | null,
		creatingFolder: null as { parentId: string | null } | null,
	});
	drawerSubStateRef.current = { renamingId, ctxChatId, ctxFolderId, renamingFolderId, creatingFolder };

	useEffect(() => {
		setCtxChatId(null);
		setMoveFolderOpen(false);
		setCtxFolderId(null);
		setRenamingId(null);
		setRenamingFolderId(null);
		setCreatingFolder(null);
	}, [pathname, sidebarHiddenByFocus]);

	// Deterministic inert + focus ordering: ALWAYS clear `inert` BEFORE focusing the close button / drawer
	// on open transition, and set `inert` when collapsed so Tab focus never wanders into a 0-width sidebar!
	useEffect(() => {
		const el = drawerRef.current;
		if (!el) return;
		if (!open || sidebarHiddenByFocus) {
			el.setAttribute("inert", "");
			return;
		}
		el.removeAttribute("inert");
		if (isDrawer) {
			const target = closeBtnRef.current ?? el;
			target.focus({ preventScroll: true });
		}
	}, [isDrawer, open, sidebarHiddenByFocus]);

	// Overlay drawer modal accessibility: inert background content, lock scroll, trap Tab focus,
	// and reliably return focus to the Menu trigger on Escape or dismiss.
	useEffect(() => {
		if (!isDrawer || !open) return;
		const prevOverflow = document.body.style.overflow;
		document.body.style.overflow = "hidden";
		contentRoot?.setAttribute("inert", "");
		const drawerEl = drawerRef.current;

		const focusableSelector =
			'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

		const isSubActive = () => {
			const sub = drawerSubStateRef.current;
			return (
				sub.renamingId !== null ||
				sub.ctxChatId !== null ||
				sub.ctxFolderId !== null ||
				sub.renamingFolderId !== null ||
				sub.creatingFolder !== null
			);
		};

		// InteractionLayersProvider suppresses native Tab in the capture phase, so
		// step focus explicitly inside the open modal drawer and stop propagation
		// before global bubble shortcuts (e.g. Shift+Tab cycle-thinking) see it.
		const onDrawerTab = (e: KeyboardEvent) => {
			if (e.key !== "Tab" || e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
			if (!drawerEl || interactions.getActiveModal() || interactions.getTopLayer() || isSubActive()) return;
			const items = Array.from(drawerEl.querySelectorAll<HTMLElement>(focusableSelector)).filter(
				(el) => el.offsetParent !== null && !el.hasAttribute("disabled"),
			);
			if (items.length === 0) return;
			e.preventDefault();
			e.stopPropagation();
			e.stopImmediatePropagation();
			const active = document.activeElement as HTMLElement | null;
			const index = active ? items.indexOf(active) : -1;
			const next = index < 0
				? (e.shiftKey ? items[items.length - 1]! : items[0]!)
				: items[(index + (e.shiftKey ? -1 : 1) + items.length) % items.length]!;
			focusKeyboardVisible(next, true);
		};

		const onKeyDown = (e: KeyboardEvent) => {
			if (e.defaultPrevented) return;
			if (interactions.getActiveModal() || interactions.getTopLayer()) return;
			if (e.key !== "Escape") return;
			if (isSubActive()) return;
			e.preventDefault();
			dismissDrawerToTrigger(true);
		};
		window.addEventListener("keydown", onDrawerTab, true);
		window.addEventListener("keydown", onKeyDown);
		return () => {
			document.body.style.overflow = prevOverflow;
			contentRoot?.removeAttribute("inert");
			window.removeEventListener("keydown", onDrawerTab, true);
			window.removeEventListener("keydown", onKeyDown);
		};
	}, [isDrawer, open, contentRoot, interactions, dismissDrawerToTrigger]);
	const openFolderContext = (e: React.MouseEvent<HTMLButtonElement>, id: string) => {
		e.preventDefault();
		folderAnchorRef.current = e.currentTarget;
		setCtxChatId(null);
		setCtxFolderId(id);
	};
	useEffect(() => {
		if (ctxFolderId === null) return;
		const onPointerDown = (e: PointerEvent) => {
			if (!interactions.isElementEligible(document.querySelector<HTMLElement>('[data-testid="folder-context-menu"]'))) return;
			const target = e.target as Node;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (folderAnchorRef.current?.contains(target)) return;
			setCtxFolderId(null);
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [ctxFolderId, interactions]);
	// A folder deletion's success: the session Delete's, for every session
	// that went (list patch, home if the open one died, graph refetch).
	const onFolderDeleted = useCallback(({ deletedChatIds, graphRevision }: { deletedChatIds: string[]; graphRevision: number }) => {
		setDeletingFolder(null);
		const gone = new Set(deletedChatIds);
		setChats((prev) => (prev ? prev.filter((c) => !gone.has(c.id)) : prev));
		const openId = pathname.startsWith("/chat/") ? pathname.slice("/chat/".length) : null;
		if (openId !== null && gone.has(openId)) router.push("/");
		window.dispatchEvent(new CustomEvent("lh:graph-revision", { detail: { revision: graphRevision } }));
	}, [pathname, router]);
	// The folder Delete (owner, 2026-11-18): the folder, its subfolders and
	// every session inside go — practice sessions hidden by the type filter
	// included — after the session dialog's confirmation; imported notes
	// inside move to the parent. A folder without sessions goes at once.
	const deleteFolder = (id: string) => {
		if (!directory) return;
		const organization = directory.organization;
		const folder = organization.folders.find((f) => f.id === id);
		const scope = folderDeletionScope(directory, id);
		if (!folder || !scope) return;
		setCtxFolderId(null);
		clearFolderFailure();
		if (scope.chatIds.length === 0) {
			void fetch(`/api/graph/sources/folders/${encodeURIComponent(id)}?mode=preserve-graph`, {
				method: "DELETE",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(scope),
			})
				.then(async (res) => { if (!res.ok) reportFolderFailure(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `Could not delete the folder (${res.status}).`); })
				.catch(() => reportFolderFailure("Could not delete the folder — network error."));
			return;
		}
		const copy = folderDeleteCopy({
			sessions: scope.chatIds.length,
			subfolders: scope.folderIds.length - 1,
			notes: scope.noteIds.length,
			parentName: folder.parentId === null ? null : organization.folders.find((f) => f.id === folder.parentId)?.name ?? null,
		});
		setDeletingFolder({ id, name: folder.name, copy, scope });
	};

	const renderTree = (nodes: SessionTreeNode<ChatListItem>[], depth: number): React.ReactNode => nodes.map((node, index) => {
		if (node.type === "session") {
			const c = node.session;
			const placedIn = organization ? placementOf(organization, c.id)?.folderId ?? null : null;
			return (
				<SourceDragRow key={c.id} kind="source" id={c.id} name={c.title} enabled={Boolean(organization) && renamingId !== c.id}
					className="relative" style={{ marginLeft: sidebarRowBox(depth).marginLeft }} {...folderDrop.dropProps(placedIn)}>
					{renamingId === c.id ? (
						<RenameRow
							chat={c}
							depth={depth}
							compact={compactSessionList}
							onCommit={(next) => void commitRename(c.id, next)}
							onCancel={() => setRenamingId(null)}
						/>
					) : (
						<SessionRow
							chat={c}
							depth={depth}
							compact={compactSessionList}
							active={pathname === `/chat/${c.id}`}
							kbdSelected={kbdId === c.id}
							onOpen={() => {
								setKbdId(null);
								dismissDrawerForNav(`/chat/${c.id}`);
								router.push(`/chat/${c.id}`);
							}}
							onContextMenu={(e) => openContext(e, c)}
							onOpenMenu={(anchor) => openRowMenu(anchor, c)}
						/>
					)}
				</SourceDragRow>
			);
		}
		const folder = node.folder;
		const folderOpen = isFolderOpen(folder.id);
		const creatingHere = creatingFolder?.parentId === folder.id;
		const contentsShown = folderOpen && (node.children.length > 0 || creatingHere);
		return (
			<div key={folder.id} data-testid={`sidebar-folder-branch-${folder.id}`} className="relative" {...folderDrop.dropProps(folder.id)}>
				{/* Adjacent folders share one rule. Expanded folders use the
				    same outer rules, with no line under the folder heading. */}
				{nodes[index - 1]?.type !== "folder" && <SidebarFolderRule depth={depth} edge="top" />}
				{/* Keep the guide joined to the bottom rule below the last item. */}
				{contentsShown && (
					<div aria-hidden="true" data-testid={`sidebar-folder-thread-${folder.id}`} className="pointer-events-none absolute top-[23px] bottom-0 w-px bg-border/50"
						style={{ left: sidebarRail(depth) }} />
				)}
				<SidebarFolderRow
					folder={folder}
					depth={depth}
					open={folderOpen}
					compact={compactSessionList}
					draggable={Boolean(organization)}
					dropActive={folderDrop.dropTarget === folder.id}
					renaming={renamingFolderId === folder.id}
					onToggle={() => toggleFolder(folder.id)}
					onContextMenu={(e) => openFolderContext(e, folder.id)}
					onRename={(name) => changeFolders({ action: "rename-folder", id: folder.id, name })}
					onRenameDone={() => setRenamingFolderId(null)}
				/>
				{folderOpen && creatingHere && (
					<NewFolderRow depth={depth + 1} compact={compactSessionList} onDone={() => setCreatingFolder(null)}
						onCreate={(name) => changeFolders({ action: "create-folder", name, parentId: folder.id })} />
				)}
				{folderOpen && renderTree(node.children, depth + 1)}
				<SidebarFolderRule depth={depth} edge="bottom" />
			</div>
		);
	});

	return (
		<>
		<aside
			ref={drawerRef}
			tabIndex={isDrawer && open ? -1 : undefined}
			data-drawer={isDrawer ? "true" : undefined}
			role={isDrawer && open ? "dialog" : undefined}
			aria-label={isDrawer && open ? "Navigation menu" : undefined}
			aria-modal={isDrawer && open ? true : undefined}
			className={cn(
				"study-sidebar sidebar-motion font-sans",
				sidebarHiddenByFocus
					? "hidden"
					: isDrawer
						? open
							? "fixed inset-y-0 left-0 z-50 w-[min(19rem,calc(100vw-2.5rem))] max-w-full overflow-hidden shadow-2xl visible translate-x-0 opacity-100"
							: "hidden"
						: cn("shrink-0 overflow-hidden", !isElectron && "max-lg:hidden", open ? "w-72" : "w-0"),
			)}
			aria-hidden={!open}
		>
			<div className={cn("flex h-full w-full min-w-0 flex-col bg-background pt-[var(--lh-safe-top)] pb-[var(--lh-safe-bottom)] pl-[var(--lh-safe-left)]", open && "border-r border-border/70")}>
				{/* LH wordmark — the owner's header; close toggle sits at the edge. */}
				<div className="lh-drag lh-lights-gutter flex items-center justify-between px-3 py-2">
					<Hint label="Home" action="jump-graph" side="right">
						<Link
							href="/"
							aria-label="Home"
							onClick={() => dismissDrawerForNav("/")}
							className="lh-no-drag flex min-h-11 items-center gap-2 rounded-lg px-2 transition-colors hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50"
						>
							<LhMark className="text-[var(--study-ink)] size-7 shrink-0" />
							<span className="font-title text-xl tracking-tight text-foreground">LearnHarness</span>
						</Link>
					</Hint>
					{isDrawer ? (
						<Button
							ref={closeBtnRef}
							variant="ghost"
							size="sm"
							aria-label="Close menu"
							onClick={(e) => dismissDrawerToTrigger(e.detail === 0)}
							className="lh-no-drag min-h-11 gap-1.5 rounded-lg px-2.5 text-xs font-medium text-muted-foreground hover:text-foreground"
						>
							<XIcon className="size-4" />
							<span>Close</span>
						</Button>
					) : (
						<Hint label="Close sidebar" action="toggle-sidebar">
							<Button
								ref={closeBtnRef}
								variant="ghost"
								size="icon"
								aria-label="Close sidebar"
								onClick={(e) => {
									const keyboard = e.detail === 0;
									toggle();
									requestAnimationFrame(() => {
										focusKeyboardVisible(
											document.querySelector<HTMLElement>('[data-testid="sidebar-menu-trigger"]'),
											keyboard,
										);
									});
								}}
								className="lh-no-drag size-11 min-h-11 min-w-11"
							>
								<PanelLeftCloseIcon className="size-4" />
							</Button>
						</Hint>
					)}
				</div>

				{/* Unified scrollable body between fixed header and fixed Settings footer */}
				<OverlayScrollArea scrollRef={listRef} data-testid="sidebar-scroll-body" className="flex flex-1 min-h-0 flex-col">
				{/* Group 1: Learning Workspace (clean single-line nav + activated sidebar plugins) */}
				<nav aria-label="Learning workspace" className="flex flex-col gap-0.5 px-3 pb-3">
					{[
						{
							href: "/dashboard",
							testid: "nav-dashboard",
							label: "Today",
							tooltip: "Today's study recommendations and active goals",
							icon: LayoutDashboardIcon,
							active: pathname === "/dashboard" || pathname === "/",
						},
						{
							href: "/exams",
							testid: "nav-exams",
							label: "Study Plans",
							tooltip: "Study plans, roadmaps, and practice exams",
							icon: GraduationCapIcon,
							active: Boolean(pathname?.startsWith("/exams")),
						},
						{
							href: "/library",
							testid: "nav-study-library",
							label: "Study Library",
							tooltip: "Books, folders & study files",
							icon: FolderOpenIcon,
							active: pathname === "/library",
						},
						{
							href: "/memory",
							testid: "nav-learning-profile",
							label: "Progress",
							tooltip: "Mastery, weak spots & due reviews",
							icon: BookOpenCheckIcon,
							active: pathname === "/memory" || pathname === "/activity",
						},
						{
							href: "/graph",
							testid: "nav-knowledge-graph",
							label: "Knowledge Graph",
							tooltip: "Visual concept map built from your notes and lessons",
							icon: Share2Icon,
							active: pathname === "/graph",
						},
					].map((item) => (
						<Link
							key={item.href}
							href={item.href}
							data-testid={item.testid}
							aria-current={item.active ? "page" : undefined}
							title={item.tooltip}
							onClick={() => dismissDrawerForNav(item.href)}
							className={cn(
								"flex min-h-11 min-w-0 w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition-colors",
								item.active
									? "bg-accent font-semibold text-foreground"
									: "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
							)}
						>
							<item.icon className="size-[18px] shrink-0" />
							<span className="min-w-0 flex-1 truncate leading-tight">{item.label}</span>
						</Link>
					))}
					{cardsDisabled && (
						<button type="button" className="flex min-h-11 items-center gap-2.5 rounded-lg px-2.5 text-sm font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
							onClick={() => { closeDrawer(); openSettings("core-plugins"); }}>
							<PlusIcon className="size-4" />Set up Flashcards
						</button>
					)}
					<PluginSidebarNavItems onRun={() => dismissDrawerForNav()} />
				</nav>

				{/* Group 2: Start a New Session (always a clean 2-button row, unaffected by plugins) */}
				<div className="border-t border-border/50 px-3 py-2.5">
					<div role="group" aria-label="Start a new session" data-testid="sidebar-actions" className="grid grid-cols-2 gap-2">
						<button
							type="button"
							data-testid="new-session"
							title="Start a guided AI lesson on a new topic"
							onClick={() => void newSession()}
							className="flex min-h-11 min-w-0 w-full items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-2 py-1.5 text-sm font-medium text-foreground transition-colors hover:bg-accent"
						>
							<PlusIcon className="size-3.5 shrink-0" />
							<span className="truncate">Learn</span>
							<span className="sr-only">create a new teaching session</span>
						</button>
						<button
							type="button"
							data-testid="new-session-practice"
							title="Solve guided practice problems step-by-step with your AI tutor"
							onClick={() => {
								dismissDrawerForNav();
								router.push("/chat/new?mode=practice");
							}}
							className="flex min-h-11 min-w-0 w-full items-center justify-center gap-1.5 rounded-lg border border-border bg-card px-2 py-1.5 text-sm font-medium text-foreground transition-colors hover:bg-accent"
						>
							<DumbbellIcon className="size-3.5 shrink-0" />
							<span className="truncate">Practice</span>
							<span className="sr-only">create a new practice problem session</span>
						</button>
					</div>
				</div>

				{/* Group 3: Recent & Saved Sessions (collapsible so workspace nav stays calm) */}
				<div className="mx-3 mb-2 flex items-center gap-1.5 border-t border-border pt-3">
					<button
						type="button"
						onClick={() => setSessionsExpanded((v) => !v)}
						aria-expanded={sessionsExpanded}
						className="inline-flex min-h-11 shrink-0 items-center gap-1 rounded-md px-1 py-0.5 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
					>
						<ChevronDownIcon className={cn("size-3.5 transition-transform", !sessionsExpanded && "-rotate-90")} />
						<span>Sessions</span>
						{chats && chats.length > 0 && (
							<span className="font-mono text-[10px] text-muted-foreground/75">({chats.length})</span>
						)}
					</button>
					{sessionsExpanded && (
						<Hint label="Search sessions" action="sessions-search" side="bottom">
						<span className="relative min-w-0 flex-1">
							<Input
								ref={searchRef}
								data-testid="session-search"
								value={query}
								onChange={(e) => {
									setQuery(e.target.value);
									setKbdId(null);
								}}
								onKeyDown={(e) => {
									if (e.key === "Escape") {
										if (!interactions.isElementEligible(e.currentTarget)) return;
										interactions.claimEscape(e);
										e.stopPropagation();
										e.currentTarget.blur();
										return;
									}
									if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
									const n = shown?.length ?? 0;
									if (n === 0) return;
									if (e.key === "ArrowDown" || e.key === "ArrowUp") {
										e.preventDefault();
										const dir = e.key === "ArrowDown" ? 1 : -1;
										const index = shown!.findIndex(chat => chat.id === kbdId);
										const next = index < 0 ? (dir === 1 ? 0 : n - 1) : (index + dir + n) % n;
										setKbdId(shown![next]!.id);
										return;
									}
									if (e.key === "Enter") {
										const target = kbdId === null ? shown![0] : shown!.find(chat => chat.id === kbdId);
										if (!target) return;
										e.preventDefault();
										dismissDrawerForNav(`/chat/${target.id}`);
										router.push(`/chat/${target.id}`);
										setKbdId(null);
										e.currentTarget.blur();
									}
								}}
								aria-placeholder="Search…"
								aria-label="Search sessions"
								className="h-11 rounded-md border-border/70 bg-card/70 pl-6 text-xs max-lg:text-[16px]"
							/>
							{query === "" && (
								<span
									aria-hidden="true"
									className="pointer-events-none absolute inset-y-0 left-6 right-2 flex items-center truncate text-xs max-lg:text-[16px] text-muted-foreground"
								>
									Search…
								</span>
							)}
							<SearchIcon className="pointer-events-none absolute left-2 top-1/2 size-3 -translate-y-1/2 text-muted-foreground/70" />
						</span>
						</Hint>
					)}
					{sessionsExpanded && organization && (
						<Hint label="New folder" side="bottom">
							<button
								type="button"
								aria-label="Add folder"
								data-testid="sidebar-add-folder"
								onClick={() => setCreatingFolder({ parentId: null })}
								className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								<FolderPlusIcon className="size-3.5 shrink-0" />
							</button>
						</Hint>
					)}
				</div>

				{/* Session list filter — clearly scoped to filtering the list below */}
				{sessionsExpanded && ((chats?.length ?? 0) > 0 || kindFilter !== "all") && (
				<div data-testid="session-kind-filter-band" className="pb-2">
				<div
					role="group"
					aria-label="Filter sessions by type"
					className="mx-3 flex items-center gap-0.5 rounded-lg border border-border/50 bg-card/50 p-0.5"
					data-testid="session-kind-filter"
				>
					{(["all", "teach", "practice"] as const).map((f) => (
						<button
							key={f}
							type="button"
							aria-pressed={kindFilter === f}
							data-testid={`kind-filter-${f}`}
							onClick={() => { setKbdId(null); setFilter(f); }}
							className={cn(
								"flex-1 min-h-11 rounded-md px-2 py-1 text-xs font-medium transition-colors",
								kindFilter === f
									? "bg-accent text-foreground"
									: "text-muted-foreground hover:text-foreground",
							)}
						>
							{f === "all" ? "All" : f === "teach" ? "Lessons" : "Practice"}
						</button>
					))}
				</div>
				</div>
				)}

				{folderFailure && (
					<div role="alert" data-testid="sidebar-folder-error" className="mx-3 mt-2 flex items-start gap-2 text-xs text-error">
						<span className="min-w-0 flex-1">{folderFailure}</span>
						<button type="button" onClick={clearFolderFailure} className="min-h-11 min-w-11 shrink-0 text-muted-foreground hover:text-foreground">Dismiss</button>
					</div>
				)}

				{sessionsExpanded ? (
				<div data-testid="session-list" className="flex flex-1 flex-col" {...folderDrop.containerProps}>
					{(creatingFolder?.parentId === null || (rows !== null && rows.length > 0)) && (
						<div data-testid="session-rows">
							{creatingFolder?.parentId === null && (
								<NewFolderRow depth={0} compact={compactSessionList} onDone={() => setCreatingFolder(null)}
									onCreate={(name) => changeFolders({ action: "create-folder", name, parentId: null })} />
							)}
							{renderTree(tree ?? [], 0)}
						</div>
					)}
					{rows === null ? (
						<div role="status" aria-label="Loading sessions" className="space-y-2.5 px-3 py-3">
							<div className="h-3.5 w-3/4 animate-pulse rounded bg-accent/60" />
							<div className="h-3.5 w-1/2 animate-pulse rounded bg-accent/45" />
							<div className="h-3.5 w-2/3 animate-pulse rounded bg-accent/35" />
						</div>
					) : rows.length === 0 && (
						<div className="px-4 py-4 text-xs text-muted-foreground">
							{query.trim() || kindFilter !== "all" ? "No sessions match." : "No sessions yet."}
						</div>
					)}
					{/* Empty space below the list: drop here to move out of all folders. */}
					{organization && (
						<div data-testid="sidebar-root-drop" aria-label="Move outside folders" data-drop-active={folderDrop.dropTarget === null}
							className={cn("min-h-16 flex-1 transition-colors", folderDrop.dropTarget === null && "bg-accent/30")}
							{...folderDrop.dropProps(null)} />
					)}
				</div>
				) : (
					<div className="flex-1" />
				)}
				</OverlayScrollArea>

					{/* Background agents (owner, sidebar round): the section is
					    ALWAYS here — empty means empty (the header sits alone); it
					    populates and grows when processes run. The session list is
					    flex-1, so this pins to the bottom. Sidebar closed = the
					    learner opted out (no ambient signal, user decision). */}
					<ActivitySection />

					{/* Settings entry — clean, anchored footer button with comfortable bottom breathing room */}
					<div className="border-t border-border/60 px-3 pt-2.5 pb-3.5">
						<Hint label="Settings" action="open-settings" side="right">
							<button
								type="button"
								onClick={() => {
									closeDrawer();
									openSettings();
								}}
								data-testid="settings-entry"
								className="flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
							>
								<SettingsIcon className="size-4 shrink-0" />
								<span>Settings</span>
							</button>
						</Hint>
					</div>
				</div>

				{/* The context menu (wave 6 + the extraction-UX redesign): the
				    coverage block above, then exactly two management actions
				    (owner ruling — no more). MenuShell owns placement/focus/arrow
				    cycling; the dismissal effect above owns the contract. */}
				{ctxChatId !== null && (
					<MenuShell onClose={() => { setCtxChatId(null); setMoveFolderOpen(false); return "closed"; }}
						anchorRef={ctxAnchorRef}
						testid="session-context-menu"
						preferredSide="down"
						menuClass="flex w-[min(14.5rem,calc(100vw-1rem))] flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl"
					>
						{/* The management actions first, then the extraction block below the hairline. */}
						{sessionFocusPathFor(pathname) === `/chat/${ctxChatId}` && !focusMode && (
							<button
								type="button"
								data-testid="ctx-focus-mode"
								onClick={(e) => {
									const chatId = ctxChatId;
									const keyboard = e.detail === 0;
									setCtxChatId(null);
									setMoveFolderOpen(false);
									enterSessionFocus(chatId, keyboard);
								}}
								className="flex min-h-11 items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
							>
								Enter focus mode
							</button>
						)}
						<button
							type="button"
							data-testid="ctx-rename"
							onClick={() => {
								setRenamingId(ctxChatId);
								setCtxChatId(null);
								setMoveFolderOpen(false);
							}}
							className="flex min-h-11 items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
						>
							Rename
						</button>
						{organization && organization.folders.length > 0 && (() => {
							const currentFolderId = placementOf(organization, ctxChatId)?.folderId ?? null;
							return (
								<div className="flex flex-col gap-0.5">
									<button
										type="button"
										data-testid="ctx-move-folder"
										aria-expanded={moveFolderOpen}
										onClick={() => setMoveFolderOpen((v) => !v)}
										className="flex min-h-11 items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
									>
										<span>Move to folder…</span>
										<span className="text-[11px] text-muted-foreground">{moveFolderOpen ? "−" : "+"}</span>
									</button>
									{moveFolderOpen && (
										<div
											role="group"
											aria-label="Choose destination folder"
											className="ml-2 flex max-h-44 flex-col gap-0.5 overflow-y-auto border-l border-border/60 pl-2 py-0.5"
										>
											{currentFolderId !== null && (
												<button
													type="button"
													data-testid="ctx-move-folder-root"
													onClick={() => {
														const id = ctxChatId;
														setCtxChatId(null);
														setMoveFolderOpen(false);
														void changeFolders({ action: "move", kind: "source", id, parentId: null });
													}}
													className="flex min-h-10 lg:min-h-8 items-center rounded-md px-2 py-1 text-left text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
												>
													No folder (top level)
												</button>
											)}
											{organization.folders.map((folder) => {
												const isHere = currentFolderId === folder.id;
												return (
													<button
														key={folder.id}
														type="button"
														data-testid={`ctx-move-folder-${folder.id}`}
														disabled={isHere}
														onClick={() => {
															const id = ctxChatId;
															setCtxChatId(null);
															setMoveFolderOpen(false);
															void changeFolders({ action: "move", kind: "source", id, parentId: folder.id });
														}}
														className={cn(
															"flex min-h-10 lg:min-h-8 items-center justify-between gap-2 rounded-md px-2 py-1 text-left transition-colors",
															isHere
																? "bg-accent/70 font-medium text-foreground"
																: "text-foreground hover:bg-accent",
														)}
													>
														<span className="truncate">{folder.name}</span>
														{isHere && <span className="shrink-0 text-[10px] text-muted-foreground">Current</span>}
													</button>
												);
											})}
										</div>
									)}
								</div>
							);
						})()}
						{/* Export as Markdown (owner, release polish 2026-10-06): the
					    session-markdown engine's user-facing debut — same-origin
						    anchor download; the route's Content-Disposition names the
						    file. Sits with the management actions, above Delete (the
						    destructive action stays last — the danger-fence law). */}
						<button
							type="button"
							data-testid="ctx-export-md"
							onClick={() => {
								const chatId = ctxChatId;
								setCtxChatId(null);
								setMoveFolderOpen(false);
								const a = document.createElement("a");
								a.href = `/api/chats/${chatId}/markdown`;
								a.download = ""; // the route's filename wins
								document.body.appendChild(a);
								a.click();
								a.remove();
							}}
							className="flex min-h-11 items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
						>
							Export as Markdown…
						</button>
						<button
							type="button"
							data-testid="ctx-delete"
							onClick={() => {
								const target = chats?.find((c) => c.id === ctxChatId);
								if (target) setDeleting(target);
								setCtxChatId(null);
								setMoveFolderOpen(false);
							}}
							className="flex min-h-11 items-center rounded-lg px-2.5 py-1.5 text-left text-muted-foreground/80 transition-colors hover:bg-accent hover:text-foreground"
						>
							Delete…
						</button>
						<div className="my-0.5 border-t border-border/60" aria-hidden="true" />
						<CoverageMenuBlock chatId={ctxChatId} />
					</MenuShell>
				)}

				{/* The folder menu (approved plan): Rename, New subfolder, Delete.
				    Delete only removes folders that are empty everywhere and
				    otherwise explains why, keeping the menu open. */}
				{ctxFolderId !== null && (
					<MenuShell onClose={() => { setCtxFolderId(null); return "closed"; }}
						anchorRef={folderAnchorRef}
						testid="folder-context-menu"
						preferredSide="down"
						menuClass="flex w-52 flex-col gap-0.5 rounded-xl border bg-card p-2 text-xs shadow-xl"
					>
						<button
							type="button"
							data-testid="folder-ctx-rename"
							onClick={() => { setRenamingFolderId(ctxFolderId); setCtxFolderId(null); }}
							className="flex min-h-9 [@media(pointer:coarse)]:min-h-11 items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
						>
							Rename
						</button>
						<button
							type="button"
							data-testid="folder-ctx-new-subfolder"
							onClick={() => {
								const id = ctxFolderId;
								setCtxFolderId(null);
								if (searching) setSearchFolds((previous) => ({ query, ids: new Set([...(previous.query === query ? previous.ids : [])].filter((f) => f !== id)) }));
								else setFolderOpen(id, true);
								setCreatingFolder({ parentId: id });
							}}
							className="flex min-h-9 [@media(pointer:coarse)]:min-h-11 items-center rounded-lg px-2.5 py-1.5 text-left text-foreground transition-colors hover:bg-accent"
						>
							New subfolder
						</button>
						<button
							type="button"
							data-testid="folder-ctx-delete"
							onClick={() => deleteFolder(ctxFolderId)}
							className="flex min-h-9 [@media(pointer:coarse)]:min-h-11 items-center rounded-lg px-2.5 py-1.5 text-left text-muted-foreground/80 transition-colors hover:bg-accent hover:text-foreground"
						>
							Delete
						</button>
					</MenuShell>
				)}

				{/* The two-option delete dialog (wave 6) — portaled to body
				    by the component itself, lives here for state locality. */}
				<DeleteSessionDialog
					chat={deleting}
					onClose={() => setDeleting(null)}
					onDeleted={onDeleted}
				/>
				<DeleteFolderDialog
					folder={deletingFolder}
					onClose={() => setDeletingFolder(null)}
					onStale={(message) => {
						setDeletingFolder(null);
						reportFolderFailure(message);
					}}
					onDeleted={onFolderDeleted}
				/>
			</aside>
			{isDrawer && open && (
				<div
					data-testid="sidebar-backdrop"
					aria-hidden="true"
					onClick={() => dismissDrawerToTrigger(false)}
					className="fixed inset-0 z-40 bg-black/50 backdrop-blur-[1px]"
				/>
			)}
		</>
	);
}

/** The app frame: sidebar inline + content. Rendered once in the root layout. */
export function AppShell({ children }: { children: React.ReactNode }) {
	const [contentRoot, setContentRoot] = useState<HTMLElement | null>(null);
	const pathname = usePathname();
	return (
		<HostRouteLifetimeProvider pathname={pathname}>
		<HostContentRootContext.Provider value={contentRoot}>
			<InteractionLayersProvider><SettingsDialogProvider>
				<SessionsSidebar />
				<FilePathDropZone className="relative isolate min-w-0 flex-1 overflow-x-clip" onContentRoot={setContentRoot}>{children}</FilePathDropZone>
				{/* The single document-level keydown listener (keyboard wave A) —
				    after the content in the tree, but it's window-level so order only
				    matters for the events it dispatches, never for DOM priority. */}
				<KeyboardShortcuts />
				<PluginWidgets />
				<StartupMessage />
			</SettingsDialogProvider></InteractionLayersProvider>
		</HostContentRootContext.Provider>
		</HostRouteLifetimeProvider>
	);
}
