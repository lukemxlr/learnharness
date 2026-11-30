"use client";

/**
 * The auto-update banner (Wave C, owner 2026-10-10: silent download +
 * restart-banner UX). The shell pushes "lh:update-status" once a staged
 * update exists (electron/main.cjs update-downloaded). Snapshot retrieval
 * also covers a late load. The card offers Restart alongside Settings.
 * Browser builds have no window.lh and never see a push: renders null.
 *
 * Dismissing hides this version for the mounted window only; the update
 * still installs on quit (autoInstallOnAppQuit) or via Settings.
 */

import { useState } from "react";
import { XIcon } from "lucide-react";
import { useUpdateState } from "@/components/settings/update-settings.tsx";

export default function UpdateBanner() {
	const { state: ready } = useUpdateState();
	const [dismissedVersion, setDismissedVersion] = useState<string | null>();
	const isDownloaded = ready?.status === "downloaded";
	const isAvailable = ready?.status === "available";
	if ((!isDownloaded && !isAvailable) || ready.version === dismissedVersion) return null;
	const releasesUrl = `${process.env.LH_HOMEPAGE ?? "https://github.com/lukemxlr/learnharness"}/releases`;
	return (
		<div
			data-testid="update-banner"
			className="fixed right-[max(1rem,var(--lh-safe-right))] bottom-[max(1rem,var(--lh-safe-bottom))] z-50 flex max-w-[calc(100vw-2rem)] items-center gap-3 rounded-lg border border-border bg-popover px-4 py-3 shadow-lg"
		>
			<div className="min-w-0 text-sm">
				<span className="font-medium">
					LearnHarness {ready.version ?? "update"} {isDownloaded ? "is ready" : "is available"}
				</span>
				<span className="text-muted-foreground">
					{isDownloaded ? " — restart to finish installing." : " — download manually from Releases."}
				</span>
			</div>
			{isDownloaded ? (
				<button
					type="button"
					onClick={() => window.lh?.installUpdate?.()}
					className="min-h-11 shrink-0 rounded-md bg-accent px-3 py-1.5 text-sm font-medium transition-colors hover:bg-accent/80"
				>
					Restart
				</button>
			) : (
				<a
					href={releasesUrl}
					target="_blank"
					rel="noreferrer"
					className="inline-flex min-h-11 shrink-0 items-center rounded-md bg-accent px-3 py-1.5 text-sm font-medium transition-colors hover:bg-accent/80"
				>
					View release
				</a>
			)}
			<button
				type="button"
				aria-label="Dismiss update notification"
				onClick={() => setDismissedVersion(ready.version)}
				className="flex size-11 min-h-11 min-w-11 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
			>
				<XIcon className="size-4" aria-hidden="true" />
			</button>
		</div>
	);
}
