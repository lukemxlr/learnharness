"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { AppShell, SidebarProvider } from "@/components/sidebar";
import { ActivityProvider } from "@/components/activity-dock";
import { ServerEventsProvider } from "@/components/server-events";
import { AppearanceProvider } from "@/components/settings/appearance";
import UpdateBanner from "@/components/update-banner";
import { PluginsProvider } from "@/components/plugins";
import type { AppearanceSettings, Theme } from "@/src/core";

export function isPrivateRoutePath(pathname: string | null | undefined): boolean {
	return pathname === "/private" || pathname === "/private/";
}

/** Enforces `/private` isolation independently of navigation type. If a client-side
 *  Next.js transition ever lands on `/private`, unmount the app shell immediately
 *  and replace the document so the server renders the clean shell-free route. */
export function AppShellFrame({
	appearance,
	theme,
	children,
}: {
	appearance: AppearanceSettings | undefined;
	theme: Theme;
	children: React.ReactNode;
}) {
	const pathname = usePathname();
	const isolated = isPrivateRoutePath(pathname);

	useEffect(() => {
		if (isolated) window.location.replace("/private");
	}, [isolated]);

	if (isolated) {
		return (
			<main className="mx-auto flex h-full max-w-3xl items-center justify-center p-4 text-sm text-muted-foreground">
				Opening isolated private session…
			</main>
		);
	}

	return (
		<>
			{/* The notification channel rides OUTSIDE everything: sidebar, dock,
				 and pages all subscribe as the polls retire (push S3, 2026-10-02). */}
			<ServerEventsProvider>
				<PluginsProvider>
					<AppearanceProvider initialAppearance={appearance} initialTheme={theme}>
						<SidebarProvider>
							<ActivityProvider>
								<AppShell>{children}</AppShell>
							</ActivityProvider>
						</SidebarProvider>
					</AppearanceProvider>
				</PluginsProvider>
			</ServerEventsProvider>
			{/* Auto-update banner (Wave C): fixed card, Electron-only pushes. */}
			<UpdateBanner />
		</>
	);
}
