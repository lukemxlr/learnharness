import { redirect } from "next/navigation";
import { requirePageAuth } from "../_lib/auth.ts";

export const dynamic = "force-dynamic";

/**
 * The settings surface graduated into a centered dialog over the app
 * (settings-app wave, 2026-09-20 — owner decision: modal-only, no page).
 * Visiting /settings forwards cleanly to /chat/new with openSettings=1
 * (preserving optional section/target/q deep-link query params for C01).
 */
export default async function SettingsPage({
	searchParams,
}: {
	searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
	await requirePageAuth("/settings");
	const resolved = searchParams ? await searchParams : {};
	const next = new URLSearchParams({ openSettings: "1" });
	for (const key of ["section", "target", "q"] as const) {
		const raw = resolved[key];
		const value = Array.isArray(raw) ? raw[0] : raw;
		if (typeof value === "string" && value.trim()) next.set(key, value.trim());
	}
	redirect(`/chat/new?${next.toString()}`);
}
