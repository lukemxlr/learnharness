import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import type { PluginSurfaceTarget } from "@/src/core";
import { findSurfaceBoundary } from "./plugin-surface-targets";

export const NATIVE_PLAN_IDENTITY = ["native-plan"] as const;

const noPanel = () => undefined;
const noSubscription = () => () => {};

/** A Plan cover is live-only. Only a pinned Plan (with a real source in this
 * exact session) is admitted from layout memory. */
export function useSessionPlanOpening(target: PluginSurfaceTarget | undefined, hasPlan: boolean, sourceReady: boolean) {
	const [opening, setOpening] = useState<{ target: typeof target; restored: boolean } | null>(null);
	const current = opening?.target === target ? opening : null;
	const docked = useRef(false);
	const open = () => setOpening(previous => previous && previous.target === target ? previous : { target, restored: false });
	const close = useCallback(() => {
		findSurfaceBoundary(target)?.rightPanel?.forgetIntent(NATIVE_PLAN_IDENTITY);
		docked.current = false;
		setOpening(null);
	}, [target]);
	const onDockChange = useCallback((next: boolean) => { docked.current = next; }, []);
	useLayoutEffect(() => {
		const boundary = findSurfaceBoundary(target), panel = boundary?.rightPanel;
		if (!boundary || !panel) return;
		const restore = () => {
			if (boundary.signal.aborted || !panel.isLayoutReady()) return;
			const saved = panel.getLayout().entries.some(entry => entry.id[0] === NATIVE_PLAN_IDENTITY[0]);
			if (!hasPlan) {
				if (sourceReady) {
					if (saved) panel.forgetIntent(NATIVE_PLAN_IDENTITY);
					setOpening(previous => previous?.target === target ? null : previous);
				}
				return;
			}
			if (saved) setOpening(previous => previous?.target === target ? previous : { target, restored: true });
		};
		const off = panel.subscribe(restore);
		restore();
		return off;
	}, [target, hasPlan, sourceReady]);
	// A restored pin can be mounted behind another tab. The chip toggles
	// visibility, while the panel's own Close action still forgets the pin.
	const isOpen = current !== null && hasPlan;
	const panel = isOpen ? findSurfaceBoundary(target)?.rightPanel : undefined;
	const snapshot = useSyncExternalStore(panel?.subscribe ?? noSubscription, panel?.getSnapshot ?? noPanel, noPanel);
	const pin = snapshot?.entries.find(entry => entry.identity?.[0] === NATIVE_PLAN_IDENTITY[0]);
	const expanded = pin ? snapshot!.visible && snapshot!.active === pin.id : isOpen;
	const toggle = () => {
		if (pin && panel) {
			if (expanded) panel.hide();
			else { panel.select(pin.id); panel.show(); }
		} else if (isOpen) close();
		else open();
	};
	return { open, close, toggle, expanded, isOpen, isRestored: current?.restored ?? false, docked, onDockChange };
}
