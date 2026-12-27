import { PHASE_PRODUCTION_BUILD } from "next/constants";

/** Plugins use the documented per-server initialization hook. A plugin failure
 * must not prevent access to existing learning data or teaching/practice. */
export async function register() {
	if (process.env.NEXT_RUNTIME === "nodejs") {
		if (process.env.NEXT_PHASE === PHASE_PRODUCTION_BUILD) {
			return;
		}
		// Give slow IPv4 connections time to succeed when DNS64 also returns
		// an unreachable IPv6 address. Respect longer operator overrides.
		const net = await import("node:net");
		if (net.getDefaultAutoSelectFamilyAttemptTimeout() < 2000) {
			net.setDefaultAutoSelectFamilyAttemptTimeout(2000);
		}
		const { PATHS } = await import("./config.ts");
		const { bootstrapProfileStorage } = await import("./src/server/profile-bootstrap.ts");
		const boot = bootstrapProfileStorage(PATHS.data);
		if (!boot.ok) {
			console.error(
				`[boot] Profile storage bootstrap failed (${boot.code}): ${boot.error}` +
					(boot.lockPath ? ` [lock: ${boot.lockPath}]` : ""),
			);
			return;
		}

		const { markProfileServiceReady, quarantineProfile } = await import("./src/store/sqlite/profile-lock.ts");
		try {
			// Step 4: core runtime services first — admission policy + custom
			// provider registration. Any failure here is a permanent boot failure.
			const { initializeRuntimeServices } = await import("./src/server/stores.ts");
			initializeRuntimeServices();
			const { initializeModelCatalog } = await import("./src/server/remote-model-catalog.ts");
			initializeModelCatalog();
		} catch (error) {
			quarantineProfile(PATHS.data, error, "BOOT_FAILED");
			console.error("[boot] Core runtime initialization failed:", error);
			return;
		}

		const { initializePlugins } = await import("./src/server/plugins.ts");
		try {
			await initializePlugins();
		} catch (error) {
			console.error("[plugins] Initialization failed; plugin management will report the error:", error);
		}

		markProfileServiceReady(PATHS.data);
	}
}
