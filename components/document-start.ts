declare global {
	interface Window { __lhLeaving?: boolean }
}

export type DocumentTarget = EventTarget & Pick<Window, "__lhLeaving">;

// Only delay setup that would start in a departing document. Existing work
// (including saves) keeps its normal lifetime and cleanup.
export function startWhenActive(start: () => void | (() => void), target: DocumentTarget = window) {
	if (!target.__lhLeaving) return start() ?? (() => {});
	let cleanup: void | (() => void);
	const resume = () => {
		// The notification alone cannot authorize a start or consume the
		// listener while the document is still leaving.
		if (target.__lhLeaving) return;
		target.removeEventListener("lh:document-resumed", resume);
		cleanup = start();
	};
	target.addEventListener("lh:document-resumed", resume);
	return () => {
		target.removeEventListener("lh:document-resumed", resume);
		cleanup?.();
	};
}
