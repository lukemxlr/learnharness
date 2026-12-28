/** Focus an element and, when triggered by keyboard, ensure a visible focus
 *  ring in WebKit/Safari where programmatic `.focus()` can drop `:focus-visible`. */
export function focusKeyboardVisible(element: HTMLElement | null, keyboard: boolean): boolean {
	if (!element) return false;
	element.focus({ preventScroll: true });
	const doc = element.ownerDocument;
	if (doc.activeElement !== element) return false;
	if (!keyboard) return true;
	let nativeVisible = false;
	try { nativeVisible = element.matches(":focus-visible"); } catch { nativeVisible = false; }
	if (nativeVisible) return true;
	element.setAttribute("data-lh-focus-visible", "");
	const win = doc.defaultView;
	const clear = () => {
		element.removeAttribute("data-lh-focus-visible");
		element.removeEventListener("blur", clear);
		win?.removeEventListener("pointerdown", clear, true);
	};
	element.addEventListener("blur", clear, { once: true });
	win?.addEventListener("pointerdown", clear, { once: true, capture: true });
	return true;
}
