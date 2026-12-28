"use client";

import { createContext, useContext, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from "react";
import { PanelRightCloseIcon, PanelRightOpenIcon } from "lucide-react";
import type { PluginSurfaceTarget } from "@/src/core";
import { Button } from "@/components/ui/button";
import { TopBar } from "./top-bar";
import { RightPanelTabs } from "./right-panel-tabs";
import { FloatingPinButton } from "./floating-window";
import { useInteractionLayers } from "./interaction-layers";
import { findCurrentSurfaceBoundary, findSurfaceBoundary } from "./plugin-surface-targets";
import { rootRem } from "./question-layout";
import { SIDEBAR_AUTOCLOSE, useSidebar } from "./sidebar";
import { FeatureHint } from "./onboarding/onboarding-guide";
import { NATIVE_SIDE_PANEL, NATIVE_SIDE_PANEL_IDENTITY, needsSessionDrawer, panelChromeMinimum, panelExpansionTarget, panelMinimumFrame, panelWidth, rightPanelHeaderNeedsWrap, rightPanelState, type RightPanelState } from "./right-panel-state";
import { rightPanelLayouts, type PanelIntent } from "./right-panel-layout";
const INITIAL = { entries: [], active: null, visible: false } as const;
const NativePanelChrome = createContext(false);
export const useRightPanelChrome = () => useContext(NativePanelChrome);

export function RightPanelHideButton({ onHide }: { onHide(keyboard?: boolean): void }) {
	return <Button type="button" size="icon" variant="ghost" className="size-11 shrink-0" aria-label="Hide right panel" title="Hide right panel" onClick={(e) => onHide(e.detail === 0)}><PanelRightCloseIcon className="size-4" aria-hidden="true" /></Button>;
}

/** One main-chrome reveal button, present only while entries are hidden. */
export function RightPanelRevealButton({ target, floating = false }: { target: PluginSurfaceTarget | undefined; floating?: boolean }) {
	const state = findSurfaceBoundary(target)?.rightPanel;
	const button = useRef<HTMLButtonElement>(null);
	useLayoutEffect(() => { if (state && button.current) return state.bindRevealButton(button.current); }, [state]);
	return <Button ref={button} type="button" size="icon" variant="ghost" aria-label="Show right panel" title="Show right panel" data-right-panel-reveal=""
		hidden className={`lh-no-drag pointer-events-auto size-11 shrink-0 transition-colors ${floating ? "relative z-30 ml-auto bg-background lh-wco-reveal" : ""}`} onClick={() => state?.show()}><PanelRightOpenIcon className="size-4" aria-hidden="true" /></Button>;
}

const empty = () => INITIAL;
const subscribeEmpty = () => () => {};

function desiredWidth(element: HTMLElement, state: RightPanelState | undefined) {
	return state?.getSnapshot().preferredWidth ?? rightPanelLayouts(element.ownerDocument).legacyWidth ?? 22 * rootRem(element.ownerDocument);
}

/** Full-height companion, sibling of the entire main column. Native and plugin
 * mounts share geometry; hidden/inactive entries retain actual mounted DOM. */
export function RightPanelRegion({ regionRef: region, native, nativeThread, nativeRestored, nativeTarget, onNativeClose, onNativeFloat }: {
	regionRef: RefObject<HTMLElement | null>; native?: ReactNode;
	nativeThread?: { threadId: string; segmentId: string }; nativeRestored?: boolean; nativeTarget?: PluginSurfaceTarget;
	onNativeClose?: () => void; onNativeFloat?: () => void;
}) {
	const interaction = useInteractionLayers();
	const { requestedOpen: sidebarRequested, reportSessionDrawer } = useSidebar();
	const id = useId();
	const nativeRoot = useRef<HTMLDivElement>(null);
	const overlayProbe = useRef<HTMLDivElement>(null);
	const nativeClose = useRef(onNativeClose); nativeClose.current = onNativeClose;
	const nativeLayout = useRef({ nativeThread, nativeRestored }); nativeLayout.current = { nativeThread, nativeRestored };
	const attachedNative = useRef<string | undefined>(undefined);
	const [state, setState] = useState<RightPanelState>();
	const [geometry, setGeometry] = useState({ width: 352, total: 0, chromeMinimum: 0, singlePane: false, rem: 16, overlay: 0, headerGap: 12 });
	const snapshot = useSyncExternalStore(state?.subscribe ?? subscribeEmpty, state?.getSnapshot ?? empty, empty);
	const hasNative = native !== undefined && native !== null && native !== false;
	useLayoutEffect(() => {
		if (!region.current) return;
		setState(rightPanelState(region.current, interaction));
	}, [interaction, region]);
	const open = snapshot.visible;
	const active = snapshot.entries.find(entry => entry.id === snapshot.active);
	useLayoutEffect(() => {
		const element = region.current;
		const body = element?.parentElement;
		if (!element || !body || !state) return;
		const desktop = navigator.userAgent.includes("Electron");
		let previousTotal = 0, previousChrome = 0;
		const measure = () => {
			const total = body.clientWidth;
			if (!(total > 0)) return;
			const rem = rootRem(element.ownerDocument);
			const overlay = overlayProbe.current?.getBoundingClientRect().width ?? 0;
			const chromeMinimum = panelChromeMinimum(overlay, rem);
			if (previousTotal && (previousTotal !== total || previousChrome !== chromeMinimum)) state.finishMotion();
			previousTotal = total; previousChrome = chromeMinimum;
			const singlePane = !desktop && body.hasAttribute("data-session-surface") && total < 480;
			const desired = desiredWidth(element, state);
			const width = singlePane ? total : panelWidth(desired, total, chromeMinimum);
			const minimumFrame = panelMinimumFrame(chromeMinimum);
			state.setNarrow(desktop && total < minimumFrame, () => {
				const outside = Math.max(0, window.innerWidth - body.clientWidth);
				window.lh?.expandWindow(panelExpansionTarget(minimumFrame, outside, sidebarRequested, 18 * rem, SIDEBAR_AUTOCLOSE));
			});
			const headerGap = window.innerWidth < 40 * rem ? 0.375 * rem : 0.75 * rem;
			setGeometry(old => old.total === total && old.width === width && old.chromeMinimum === chromeMinimum && old.singlePane === singlePane && old.rem === rem && old.overlay === overlay && old.headerGap === headerGap
				? old : { total, width, chromeMinimum, singlePane, rem, overlay, headerGap });
		};
		measure();
		const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
		observer?.observe(body);
		if (overlayProbe.current) observer?.observe(overlayProbe.current);
		// The probe tracks the renderer's env(titlebar-area-*) value even
		// when only the native overlay rectangle (not the frame) changes.
		window.addEventListener("resize", measure);
		const offZoom = window.lh?.onZoom?.(measure);
		return () => {
			observer?.disconnect(); offZoom?.(); window.removeEventListener("resize", measure);
		};
	}, [state, sidebarRequested, snapshot.preferredWidth]);
	useLayoutEffect(() => {
		const element = region.current;
		const body = element?.parentElement;
		const frame = open && body?.hasAttribute("data-session-surface") ? body.closest<HTMLElement>("[data-sidebar-frame]") : null;
		if (!element || !body || !state || !frame) return;
		const syncDrawer = () => {
			if (!(body.clientWidth > 0)) {
				reportSessionDrawer(element, false);
				return;
			}
			const rem = rootRem(element.ownerDocument);
			const chromeMinimum = panelChromeMinimum(overlayProbe.current?.getBoundingClientRect().width ?? 0, rem);
			reportSessionDrawer(element, needsSessionDrawer(frame.clientWidth, desiredWidth(element, state), chromeMinimum, rem));
		};
		syncDrawer();
		const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(syncDrawer);
		observer?.observe(body);
		observer?.observe(frame);
		if (overlayProbe.current) observer?.observe(overlayProbe.current);
		window.addEventListener("resize", syncDrawer);
		const offZoom = window.lh?.onZoom?.(syncDrawer);
		return () => {
			observer?.disconnect(); offZoom?.(); window.removeEventListener("resize", syncDrawer);
			reportSessionDrawer(element, false);
		};
	}, [state, open, snapshot.preferredWidth, reportSessionDrawer]);
	useLayoutEffect(() => {
		if (!geometry.singlePane || !open || !region.current) return;
		const panel = region.current;
		const doc = panel.ownerDocument;
		// WebKit can still report the newly hidden resize handle as focused.
		const focused = doc.activeElement;
		if (focused === doc.body || focused?.closest("[data-session-main]") ||
			(focused?.parentElement === panel && focused.matches('[role="separator"]'))) {
			panel.querySelector<HTMLButtonElement>("[data-right-panel-header] button")?.focus({ preventScroll: true });
		}
	}, [geometry.singlePane, open, region]);
	useLayoutEffect(() => {
		if (!state || !hasNative || !nativeRoot.current) return;
		const { nativeThread, nativeRestored } = nativeLayout.current;
		// The real session owns an exact boundary. A retained React tree cannot
		// re-add its old dock before the new boundary and restore decision.
		if (nativeThread && findSurfaceBoundary(nativeTarget)?.rightPanel !== state) return;
		const root = nativeRoot.current;
		const active = root.ownerDocument.activeElement;
		const entry = { id: NATIVE_SIDE_PANEL, title: "Side question", root, opener: !nativeRestored && active instanceof HTMLElement ? active : null, close: () => nativeClose.current?.() };
		if (nativeThread) {
			attachedNative.current = JSON.stringify(nativeThread);
			state.attachRemembered(entry, { id: NATIVE_SIDE_PANEL_IDENTITY, nativeThread }, !nativeRestored);
		} else state.add(entry);
		return () => {
			attachedNative.current = undefined;
			state.remove(NATIVE_SIDE_PANEL, findCurrentSurfaceBoundary(root.ownerDocument)?.rightPanel === state);
		};
	}, [state, hasNative, nativeTarget]);
	// Switching a pinned conversation updates the exact identity data without
	// replacing its tab or changing the remembered tab order.
	useLayoutEffect(() => {
		if (!state || !nativeThread || nativeRestored || attachedNative.current === undefined || findSurfaceBoundary(nativeTarget)?.rightPanel !== state) return;
		const key = JSON.stringify(nativeThread);
		if (key === attachedNative.current) return;
		attachedNative.current = key;
		const intent: PanelIntent = { id: NATIVE_SIDE_PANEL_IDENTITY, nativeThread };
		state.updateIntent(intent);
	}, [state, nativeThread, nativeRestored, nativeTarget]);
	const resize = (desired: number, commit = true) => {
		const root = region.current;
		const total = root?.parentElement?.clientWidth ?? 0;
		if (!root || !total || geometry.singlePane) return;
		const rem = rootRem(root.ownerDocument);
		const overlay = overlayProbe.current?.getBoundingClientRect().width ?? 0;
		const chromeMinimum = panelChromeMinimum(overlay, rem);
		const width = panelWidth(desired, total, chromeMinimum);
		// A drag against a temporary clamp must not replace the preferred width.
		if (Math.abs(width - panelWidth(desiredWidth(root, state), total, chromeMinimum)) < 0.5) return;
		state?.finishMotion(); state?.setPreferredWidth(width, commit);
		const headerGap = window.innerWidth < 40 * rem ? 0.375 * rem : 0.75 * rem;
		setGeometry({ total, width, chromeMinimum, singlePane: false, rem, overlay, headerGap });
	};
	const drag = useRef<{ pointer: number; x: number; width: number; lifetime: AbortSignal | undefined } | null>(null);
	const finishDrag = (pointer: number) => {
		const start = drag.current;
		if (start?.pointer !== pointer) return;
		drag.current = null;
		if (start.lifetime === state?.getPageLifetime() && !start.lifetime?.aborted) state?.flushWidth();
	};
	return <>
		{/* Keep the overlay probe in the frame rather than the hidden aside:
		    its CSS length must remain measurable during auto-suppression. */}
		<div ref={overlayProbe} data-right-panel-wco-probe="" aria-hidden="true" className="pointer-events-none invisible absolute top-0 left-0 h-0" style={{ width: "var(--lh-wco-right, 0px)" }} />
		<aside ref={region} id={id} data-right-panel="" data-single-pane={geometry.singlePane || undefined} aria-label="Right panel" hidden={!open} inert={!open} aria-hidden={!open || undefined}
		className="lh-right-panel lh-no-drag relative flex min-h-0 min-w-0 shrink-0 flex-col items-end bg-background"
		style={{ "--lh-panel-width": geometry.total ? `${geometry.width}px` : "22rem", maxWidth: "100%" } as React.CSSProperties}>
		<div data-right-panel-inner="" className="flex h-full min-h-0 shrink-0 flex-col" style={{ width: "calc(var(--lh-panel-width) - 1px)" }}>
			{state && snapshot.entries.length > 0 && (() => {
				const hasPin = active?.id === NATIVE_SIDE_PANEL || Boolean(active?.unpin);
				const usable = Math.max(0, geometry.width - 1 - geometry.overlay - 1.5 * geometry.rem);
				const multiline = rightPanelHeaderNeedsWrap(usable, snapshot.entries.length, hasPin, geometry.rem, geometry.headerGap);
				return <div data-right-panel-header="" data-right-panel-multiline={multiline || undefined} className="shrink-0"><TopBar sidebarToggle={false}>
					<RightPanelHideButton onHide={state.hide} />
					<RightPanelTabs state={state} entries={snapshot.entries} active={snapshot.active} />
					{active?.id === NATIVE_SIDE_PANEL && <FloatingPinButton unpin className="size-11 shrink-0 [&_svg:not([class*='size-'])]:size-4" data-right-panel-native-pin="" label="Float side conversation" title="Unpin to float" onClick={() => onNativeFloat?.()} />}
					{active?.unpin && <FloatingPinButton unpin preserveFocus className="size-11 shrink-0 [&_svg:not([class*='size-'])]:size-4" data-right-panel-unpin="" label={active.unpinLabel ?? `Unpin ${active.title}`} title={active.unpinLabel ?? "Unpin"} onClick={active.unpin} />}
				</TopBar></div>;
			})()}
			{open && active && !geometry.singlePane && geometry.width >= 300 && /drawing\s*pad/i.test(active.title) && (
				<FeatureHint id="drawing-pad" className="mx-3 mt-2 shrink-0" />
			)}
			{hasNative && <div ref={nativeRoot} tabIndex={-1} className="flex min-h-0 min-w-0 flex-1 flex-col outline-none" data-right-panel-entry=""><NativePanelChrome.Provider value>{native}</NativePanelChrome.Provider></div>}
			<div data-right-panel-mounts="" style={{ display: "contents" }} />
		</div>
		{/* Last in DOM: the resize hitbox carves out even the native drag band. */}
		<div role="separator" hidden={geometry.singlePane} aria-label="Resize right panel" aria-orientation="vertical" tabIndex={0}
			aria-valuemin={Math.round(panelWidth(0, geometry.total, geometry.chromeMinimum))} aria-valuemax={Math.round(panelWidth(Infinity, geometry.total, geometry.chromeMinimum))} aria-valuenow={Math.round(geometry.width)}
			className="lh-no-drag absolute inset-y-0 -left-1 z-20 w-2 touch-none cursor-col-resize hover:bg-primary/25 focus-visible:bg-primary/25"
			onPointerDown={event => {
				if (event.button !== 0) return;
				event.preventDefault(); drag.current = { pointer: event.pointerId, x: event.clientX, width: region.current!.getBoundingClientRect().width, lifetime: state?.getPageLifetime() };
				event.currentTarget.setPointerCapture(event.pointerId);
			}}
			onPointerMove={event => { const start = drag.current; if (start?.pointer === event.pointerId && start.lifetime === state?.getPageLifetime() && !start.lifetime?.aborted) resize(start.width + start.x - event.clientX, false); }}
			onLostPointerCapture={event => finishDrag(event.pointerId)} onPointerCancel={event => finishDrag(event.pointerId)} onPointerUp={event => finishDrag(event.pointerId)}
			onKeyDown={event => {
				if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
				event.preventDefault(); event.stopPropagation(); resize(geometry.width + (event.key === "ArrowLeft" ? 16 : -16));
			}} />
	</aside></>;
}
