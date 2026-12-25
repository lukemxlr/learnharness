"use client";

import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { INTERACTION_LAYER_Z_BASE } from "./host-dialog";
import { InteractionLayerOwner, useInteractionLayer, useInteractionLayers, type CloseOutcome, type CloseReason } from "./interaction-layers";
import { readVisualViewport, subscribeVisualViewport } from "./visual-viewport";

/**
 * THE shared menu shell (menu standardization, fix wave chunk B): one
 * placement body for the app's dropdown menus — portaled into the owning
 * modal's unclipped popup host (or document.body), fixed-anchored to the
 * trigger's rect, viewport-capped. Escape ownership is shared; each site
 * supplies its close outcome and retains its own outside-pointer policy.
 *
 *  - Side: each site declares its preferred side — the composer opens UP
 *    (its control sits at screen bottom), the settings rows open DOWN;
 *    the shell flips when the preferred side cannot show the menu's
 *    content and the other side is roomier (the graph popovers'
 *    honest-fitting behavior, generalized).
 *  - Cap: max-height = min(60vh, the chosen side's available room); the
 *    menu scrolls internally instead of stretching the page or escaping
 *    the viewport (graph-view's max-h-[60vh] pattern).
 *  - Re-placement: capture-phase scroll + window resize — the settings
 *    menus' discipline (the settings dialog's inner content scroll
 *    included).
 *
 * Sites (model menus first, owner 2026-09-22; the graph popovers and the
 * stats-bar summary popover stay bespoke — seams stay open for later
 * adoption): the settings Agent section's slot + search-engine menus, the
 * Keys section's Add-provider menu, the composer's model/thinking menus
 * (model-picker.tsx), and the SetupDialog's slot pickers — portaling THOSE
 * out of the dialog's overflow-hidden frame so they extend beyond the
 * dialog exactly like the settings menus (owner, chunk B item 7).
 *
 * SSR: menus only mount client-side while open; the hidden measuring pass
 * below is the only pre-placement render, so a server render never emits
 * a positioned menu.
 */

const GAP = 4; // anchor edge → menu (the bespoke shells' settled 4px)
const EDGE = 8; // viewport floor the menu never enters
const CAP_VH = 0.6; // 60vh — the graph pattern's cap
const MIN_USABLE = 96; // floor: a shorter cap is an unusable sliver; the
// cap then overflows the edge instead of crushing the menu

/** A MenuShell mounted = a dropdown open (fix wave, owner ruling:
 *  the settings dialog's content column locks while any menu is down —
 *  no scrolling under a dropdown). The shell stays placement-only: it
 *  just ANNOUNCES, surfaces decide what to do with the fact (the
 *  settings dialog locks; anything un-lockable keeps the re-place-on-
 *  scroll fallback below). Count-based: overlapping menus open/close in
 *  any order and the accounting stays balanced. */
export const MENU_OPEN_EVENT = "lh:menu-open";
export const MENU_CLOSE_EVENT = "lh:menu-close";

export type MenuSide = "up" | "down";
export type MenuAlign = "left" | "right";

/** One placement decision. `style` is the fixed-position payload; the side
 *  rides back for the flip assertion in tests. */
export interface MenuPlacement {
	side: MenuSide;
	style: Record<string, string | number>;
	maxHeight: number;
	maxWidth?: number;
}

export interface MenuViewport {
	width: number;
	height: number;
	offsetTop?: number;
	offsetLeft?: number;
	layoutWidth?: number;
	layoutHeight?: number;
}

/** Pure: the placement decision — anchored rect + viewport + the menu's
 *  UNCAPPED content height (scrollHeight, so re-placements after a search
 *  filter re-measure honestly) → side, fixed style, cap. Flip rule: stay
 *  on the preferred side unless it cannot show the full content AND the
 *  other side is roomier. The cap always keeps the menu inside its side's
 *  room when there is room; the floor keeps it usable when there isn't.
 *  When `menuWidth` or visualViewport offsets are supplied, horizontal
 *  coordinates clamp inside `[EDGE, viewport.width - EDGE]`. */
export function computeMenuPlacement(
	rect: { top: number; bottom: number; left: number; right: number },
	viewport: MenuViewport,
	contentHeight: number,
	preferredSide: MenuSide,
	align: MenuAlign,
	menuWidth?: number,
): MenuPlacement {
	const offsetTop = viewport.offsetTop ?? 0;
	const offsetLeft = viewport.offsetLeft ?? 0;
	const vpTop = offsetTop;
	const vpBottom = offsetTop + viewport.height;
	const vpLeft = offsetLeft;
	const vpRight = offsetLeft + viewport.width;
	const layoutWidth = viewport.layoutWidth ?? vpRight;
	const layoutHeight = viewport.layoutHeight ?? vpBottom;

	const availDown = vpBottom - EDGE - (rect.bottom + GAP);
	const availUp = rect.top - GAP - (vpTop + EDGE);
	// contentHeight ≤ 0 (nothing measured yet) keeps the preferred side —
	// the hidden first pass re-measures and decides with real numbers.
	let side = preferredSide;
	if (contentHeight > 0) {
		const preferredAvail = preferredSide === "down" ? availDown : availUp;
		const otherAvail = preferredSide === "down" ? availUp : availDown;
		if (contentHeight > preferredAvail && otherAvail > preferredAvail) {
			side = preferredSide === "down" ? "up" : "down";
		}
	}
	const avail = side === "down" ? availDown : availUp;
	const maxHeight = Math.max(MIN_USABLE, Math.min(CAP_VH * viewport.height, avail));
	const maxWidth = Math.max(0, viewport.width - 2 * EDGE);

	let horizontal: Record<string, number>;
	if (menuWidth !== undefined && menuWidth > 0) {
		const effectiveWidth = Math.min(menuWidth, maxWidth);
		if (align === "right") {
			const minRight = Math.max(0, layoutWidth - vpRight) + EDGE;
			const maxRight = Math.max(minRight, layoutWidth - vpLeft - EDGE - effectiveWidth);
			const desiredRight = layoutWidth - rect.right;
			horizontal = { right: Math.max(minRight, Math.min(desiredRight, maxRight)) };
		} else {
			const minLeft = vpLeft + EDGE;
			const maxLeft = Math.max(minLeft, vpRight - EDGE - effectiveWidth);
			horizontal = { left: Math.max(minLeft, Math.min(rect.left, maxLeft)) };
		}
	} else {
		horizontal =
			align === "right"
				? { right: Math.max(EDGE, layoutWidth - rect.right) === layoutWidth - rect.right ? layoutWidth - rect.right : EDGE }
				: { left: Math.max(vpLeft + EDGE, rect.left) === rect.left ? rect.left : vpLeft + EDGE };
	}

	const vertical: Record<string, number> =
		side === "down"
			? { top: Math.max(vpTop + EDGE, rect.bottom + GAP) }
			: { bottom: Math.max(Math.max(0, layoutHeight - vpBottom) + EDGE, layoutHeight - rect.top + GAP) };
	return menuWidth !== undefined
		? { side, style: { ...horizontal, ...vertical }, maxHeight, maxWidth }
		: { side, style: { ...horizontal, ...vertical }, maxHeight };
}

type AnchorRect = { top: number; bottom: number; left: number; right: number };

/** The rect a menu places against: a virtual anchor (a text range) wins
 *  when it yields one, else the element seam. */
export function menuAnchorRect(
	{ getAnchorRect, anchorRef, anchorTestid }: { getAnchorRect?: () => AnchorRect | null; anchorRef?: RefObject<HTMLElement | null>; anchorTestid?: string },
	doc: Pick<Document, "querySelector">,
): AnchorRect | null {
	const virtual = getAnchorRect?.();
	if (virtual) return virtual;
	const element = anchorRef ? anchorRef.current : anchorTestid !== undefined ? doc.querySelector(`[data-testid="${anchorTestid}"]`) : null;
	return element?.getBoundingClientRect() ?? null;
}

/** The shared shell. One anchor seam: pass `anchorRef` (a live element
 *  ref) or `anchorTestid` (the settings section's pattern — the trigger is
 *  queried by testid at place time); `getAnchorRect` adds a virtual anchor
 *  (e.g. the cited text's last line) that wins whenever it yields a rect. */
export function MenuShell({
	anchorRef,
	anchorTestid,
	getAnchorRect,
	testid,
	menuId,
	menuLabel,
	preferredSide,
	align = "right",
	fitViewport = false,
	menuClass,
	children,
	onClose,
	onTab,
	ownerId,
	highlightOptions = true,
}: {
	anchorRef?: RefObject<HTMLElement | null>;
	anchorTestid?: string;
	getAnchorRect?: () => AnchorRect | null;
	/** The menu body's own testid (sites assert it). */
	testid: string;
	/** Optional semantic menu identity/name for a menu-button trigger. */
	menuId?: string;
	menuLabel?: string;
	/** Which way the menu opens from the anchor when both sides fit. */
	preferredSide: MenuSide;
	/** Which anchor edge the menu's horizontal position keys off. */
	align?: MenuAlign;
	/** Keep a menu near either viewport edge in bounds regardless of anchor width. */
	fitViewport?: boolean;
	/** The menu body classes: width, border, bg, padding, text — the
	 *  shell adds position, z-index, the height cap, and scrolling. */
	menuClass: string;
	children: ReactNode;
	onClose?: (reason: CloseReason) => CloseOutcome | void;
	/** Opt-in local Tab disposition; native Tab never navigates the host. */
	onTab?: () => void;
	ownerId?: string;
	/** General content popovers (e.g. quotation cards) use the shell's
	 * placement but must not inherit dropdown option styling. */
	highlightOptions?: boolean;
}) {
	const menuRef = useRef<HTMLDivElement>(null);
	const [placed, setPlaced] = useState<MenuPlacement | null>(null);
	const focusedOnceRef = useRef(false);
	const controller = useInteractionLayers();
	const anchor = () => {
		if (anchorRef) return anchorRef.current;
		if (anchorTestid !== undefined && typeof document !== "undefined") return document.querySelector(`[data-testid="${anchorTestid}"]`);
		return null;
	};
	const resolvedAnchorRef = useRef<HTMLElement | null>(null);
	useLayoutEffect(() => { resolvedAnchorRef.current = anchor() as HTMLElement | null; });
	const originOwner = controller.ownerOf(anchor());
	const layer = useInteractionLayer({ kind: "popup", enabled: true, rootRef: menuRef, anchorRef: anchorRef ?? resolvedAnchorRef, ownerId: ownerId ?? originOwner?.id, onClose });
	const portal = controller.getPortalContainer(anchor(), ownerId ?? originOwner?.id);

	// Announce open↔close for lockable surfaces (see MENU_OPEN_EVENT).
	useEffect(() => {
		window.dispatchEvent(new CustomEvent(MENU_OPEN_EVENT));
		return () => {
			window.dispatchEvent(new CustomEvent(MENU_CLOSE_EVENT));
		};
	}, []);

	// Focus on open (owner, fix wave): the search menus land focus IN the
	// search; menus without one land it on the body (tabIndex -1 below) so
	// the arrow machine has a home. Once only — re-placements (scroll/
	// resize) must never steal focus back mid-walk. The lists' own mount
	// focus runs during the hidden measuring pass, where focus() silently
	// fails (visibility: hidden subtrees are not focusable) — this seam is
	// the one that actually lands.
	useEffect(() => {
		if (placed === null || focusedOnceRef.current || !layer.isTop) return;
		focusedOnceRef.current = true;
		const el = menuRef.current;
		if (!el) return;
		const input = el.querySelector<HTMLElement>("input, textarea");
		(input ?? el).focus();
	}, [placed, layer.isTop]);

	// The standard arrow machine for menus WITHOUT a search (owner: when a
	// dropdown is expanded, the arrow keys cycle the options and never
	// scroll the screen): ArrowDown/Up move DOM focus among the option
	// buttons with WRAP, Home/End hit the ends; Enter activates the
	// focused button natively. Search menus own their arrows inside the
	// input (their clamped-walk machine, 2026-09-17) — those events never
	// bubble here, and the input/textarea guard is belt-and-braces.
	const onBodyKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
		if (!controller.isElementEligible(menuRef.current)) return;
		if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
		const { key } = e;
		if (onTab && key === "Tab" && !e.metaKey && !e.ctrlKey && !e.altKey) {
			e.preventDefault();
			e.stopPropagation();
			onTab();
			return;
		}
		if (key !== "ArrowDown" && key !== "ArrowUp" && key !== "Home" && key !== "End") return;
		const buttons = Array.from(
			menuRef.current?.querySelectorAll<HTMLElement>("button:not([disabled])") ?? [],
		);
		if (buttons.length === 0) return;
		e.preventDefault();
		if (key === "Home") {
			buttons[0]?.focus();
			return;
		}
		if (key === "End") {
			buttons[buttons.length - 1]?.focus();
			return;
		}
		const delta = key === "ArrowDown" ? 1 : -1;
		const idx = buttons.findIndex((b) => b === document.activeElement);
		// From the body (nothing focused yet): ArrowDown enters at the FIRST
		// option, ArrowUp at the last — the native-select convention.
		const base = idx === -1 ? (delta > 0 ? -1 : 0) : idx;
		const next = (base + delta + buttons.length) % buttons.length;
		buttons[next]?.focus();
	};

	// Read through a ref so a fresh callback each render never re-runs placement.
	const getAnchorRectRef = useRef(getAnchorRect);
	getAnchorRectRef.current = getAnchorRect;

	// Measure + (re)place: on mount, then on every capture-phase scroll,
	// window resize, and visualViewport resize/scroll (rAF-throttled).
	useLayoutEffect(() => {
		let raf = 0;
		const place = () => {
			const rect = menuAnchorRect({ getAnchorRect: getAnchorRectRef.current, anchorRef, anchorTestid }, document);
			const el = menuRef.current;
			if (!rect || !el) return;
			const vv = readVisualViewport(window);
			const innerList = el.querySelector<HTMLElement>("ul");
			const extraListHeight = innerList ? Math.max(0, Math.min(288, innerList.scrollHeight) - innerList.clientHeight) : 0;
			const p = computeMenuPlacement(
				rect,
				vv,
				el.scrollHeight + extraListHeight,
				preferredSide,
				align,
				fitViewport ? (el.offsetWidth || el.getBoundingClientRect().width) : (el.offsetWidth || el.getBoundingClientRect().width),
			);
			setPlaced(p);
		};
		place();
		const rePlace = () => {
			cancelAnimationFrame(raf);
			raf = requestAnimationFrame(place);
		};
		window.addEventListener("scroll", rePlace, true);
		const offVv = subscribeVisualViewport(window, rePlace);
		return () => {
			cancelAnimationFrame(raf);
			window.removeEventListener("scroll", rePlace, true);
			offVv();
		};
	}, [anchorRef, anchorTestid, preferredSide, align]);

	// First pass: mounted hidden at the viewport's top-left so the layout
	// effect can measure the real content height before anything is seen.
	// The menu is positioned ONCE and then only re-anchored — no flash.
	if (!portal) return null;
	if (placed === null) {
		return createPortal(
			<InteractionLayerOwner.Provider value={layer.id}><div
				ref={menuRef}
				id={menuId}
				role={menuLabel === undefined ? undefined : "menu"}
				aria-label={menuLabel}
				data-testid={testid}
				data-lh-menu=""
				data-lh-menu-options={highlightOptions ? "" : undefined}
				style={{ position: "fixed", left: 0, top: 0, visibility: "hidden" }}
				className={menuClass}
			>
				{children}
			</div></InteractionLayerOwner.Provider>,
			portal,
		);
	}
	return createPortal(
		<InteractionLayerOwner.Provider value={layer.id}><div
			ref={menuRef}
			id={menuId}
			role={menuLabel === undefined ? undefined : "menu"}
			aria-label={menuLabel}
			data-testid={testid}
			data-lh-menu=""
			data-lh-menu-options={highlightOptions ? "" : undefined}
			tabIndex={-1}
			onKeyDown={onBodyKeyDown}
			style={{
				position: "fixed",
				zIndex: INTERACTION_LAYER_Z_BASE + layer.order,
				...placed.style,
				maxHeight: placed.maxHeight,
				...(placed.maxWidth !== undefined ? { maxWidth: placed.maxWidth } : {}),
				overflowY: "auto",
			}}
			// The body is the arrow machine's focus home (input-less menus
			// land focus here on open) — the focus STAYS, but the browser's
			// default blue ring around it must not draw (owner, polish
			// round). Arrow cycling moves DOM focus to the buttons, which
			// carry their own hover/highlight; the ring is pure noise.
			className={`${menuClass} outline-none`}
		>
			{children}
		</div></InteractionLayerOwner.Provider>,
		portal,
	);
}