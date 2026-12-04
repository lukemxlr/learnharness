"use client";

import { useSyncExternalStore } from "react";

/** Whether a CSS media query matches, kept live. False on the server and in
 *  environments without matchMedia. */
export function useMediaQuery(query: string): boolean {
	return useSyncExternalStore(
		(onChange) => {
			if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
			const list = window.matchMedia(query);
			list.addEventListener("change", onChange);
			// Some environments (viewport emulation) resize without a change
			// event; the snapshot is a boolean, so extra calls cost nothing.
			window.addEventListener("resize", onChange);
			return () => {
				list.removeEventListener("change", onChange);
				window.removeEventListener("resize", onChange);
			};
		},
		() => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches,
		() => false,
	);
}
