import type { PluginInterimCheckInput, PluginSidePanelContext, PluginStagedImageInput, PluginSurfaceTarget } from "@/src/core";
import type { PanelViewKey } from "./right-panel-layout";
import type { InteractionLayersController } from "./interaction-layers";
import { rightPanelState, type RightPanelState } from "./right-panel-state";

/** Private, live view-instance registry. Tokens carry no serializable routing data. */
export interface SurfaceBoundary {
	target: PluginSurfaceTarget;
	frame: HTMLElement;
	body: HTMLElement;
	stack: HTMLElement | null;
	rightPanel?: RightPanelState;
	/** Layout identity is host-private and stable; the target itself never persists. */
	panelView?: PanelViewKey;
	readPanelContext?: (signal: AbortSignal) => PluginSidePanelContext | undefined;
	signal: AbortSignal;
	controller: InteractionLayersController;
	remembered: WeakMap<HTMLElement, HTMLElement>;
}
const boundaries = new WeakMap<PluginSurfaceTarget, SurfaceBoundary>();
const currentPages = new WeakMap<Document, SurfaceBoundary>();
const stagingHandlers = new WeakMap<PluginSurfaceTarget, (image: PluginStagedImageInput) => Promise<string | void>>();
const interimCheckHandlers = new WeakMap<PluginSurfaceTarget, (request: PluginInterimCheckInput) => Promise<void>>();

export function registerSurfaceBoundary(body: HTMLElement, signal: AbortSignal, controller: InteractionLayersController, frame: HTMLElement = body, panel?: HTMLElement | null, panelView?: PanelViewKey): SurfaceBoundary {
	const target = Object.freeze({}) as PluginSurfaceTarget;
	// Child DOM is committed before page layout effects, while a view's mount
	// callback may run before SurfaceRegion's target-driven follow-up effect.
	// Bind only this body's already-mounted direct region and its mount slot.
	const HtmlElement = body.ownerDocument.defaultView?.HTMLElement;
	const stack = Array.from(body.children).find((child): child is HTMLElement =>
		!!HtmlElement && child instanceof HtmlElement && child.isConnected && child.hasAttribute("data-session-surface-region") &&
		Array.from(child.children).some(mount => mount instanceof HtmlElement && mount.hasAttribute("data-session-surface-mounts")));
	// The companion is a sibling of the entire main column, not a child of
	// its overlay body. Bind only the explicitly committed region of this frame.
	const ownPanel = panel?.isConnected && panel.parentElement === frame && frame.contains(body) && panel.hasAttribute("data-right-panel") ? panel : undefined;
	const boundary: SurfaceBoundary = { target, frame, body, stack: stack ?? null, rightPanel: ownPanel ? rightPanelState(ownPanel, controller) : undefined, panelView, signal, controller, remembered: new WeakMap() };
	if (signal.aborted) return boundary;
	boundary.rightPanel?.bindPageLifetime(signal, panelView);
	boundaries.set(target, boundary);
	currentPages.set(body.ownerDocument, boundary);
	signal.addEventListener("abort", () => {
		boundaries.delete(target);
		if (currentPages.get(body.ownerDocument) === boundary) currentPages.delete(body.ownerDocument);
	}, { once: true });
	return boundary;
}

export function findSurfaceBoundary(target: PluginSurfaceTarget | undefined): SurfaceBoundary | undefined {
	if (!target) return;
	const boundary = boundaries.get(target);
	return boundary && !boundary.signal.aborted && boundary.body.isConnected ? boundary : undefined;
}

/** Capture the active page once; never fall back to an older retained page. */
export function findCurrentSurfaceBoundary(document: Document): SurfaceBoundary | undefined {
	return findSurfaceBoundary(currentPages.get(document)?.target);
}

export function requireSurfaceBoundary(target: PluginSurfaceTarget | undefined): SurfaceBoundary {
	const boundary = findSurfaceBoundary(target);
	if (!boundary?.stack?.isConnected) throw new Error("Surface target is no longer active");
	return boundary;
}

export function registerSurfaceStaging(
	target: PluginSurfaceTarget | undefined,
	handler: (image: PluginStagedImageInput) => Promise<string | void>,
): () => void {
	if (!target) return () => {};
	stagingHandlers.set(target, handler);
	return () => {
		if (stagingHandlers.get(target) === handler) stagingHandlers.delete(target);
	};
}

export async function stageOnSurface(target: PluginSurfaceTarget, image: PluginStagedImageInput, onStaged?: (id: string) => void): Promise<void> {
	const boundary = findSurfaceBoundary(target);
	const handler = boundary ? stagingHandlers.get(target) : undefined;
	if (!handler) throw new Error("No active submission surface is available for staging.");
	const id = await handler(image);
	if (id) onStaged?.(id);
}

export function registerSurfaceInterimCheck(
	target: PluginSurfaceTarget | undefined,
	handler: (request: PluginInterimCheckInput) => Promise<void>,
): () => void {
	if (!target) return () => {};
	interimCheckHandlers.set(target, handler);
	return () => {
		if (interimCheckHandlers.get(target) === handler) interimCheckHandlers.delete(target);
	};
}

export async function requestInterimCheckOnSurface(target: PluginSurfaceTarget, request: PluginInterimCheckInput): Promise<void> {
	const boundary = findSurfaceBoundary(target);
	const handler = boundary ? interimCheckHandlers.get(target) : undefined;
	if (!handler) throw new Error("Interim check is only available on an active practice problem.");
	await handler(request);
}
