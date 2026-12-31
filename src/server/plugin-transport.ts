import { readCommunityCatalog } from "./community-plugin-catalog.ts";
import { checksumPattern, repositoryPattern } from "../core/community-catalog.ts";
import { PLUGIN_ID_PATTERN } from "../core/plugins.ts";
import type { createPluginHost } from "./plugin-host.ts";
import path from "node:path";
import { isPluginHostError } from "./plugin-host.ts";
import { apiRequestRefusal } from "./desktop-access.ts";
import { userAuthRefusal } from "./user-auth.ts";
import {
	ProfileExclusiveLockError,
	ProfileNotBootstrappedError,
	ProfileQuarantinedError,
	assertProfilePathWritable,
	getMaintenancePhase,
	isProcessShuttingDown,
	isProfileExclusiveLocked,
} from "../store/sqlite/profile-lock.ts";
import type { PluginFrontendContext, PluginInfo } from "../core/plugins.ts";

/** Thin HTTP adapter, separately injectable so its tests never boot plugins. */
export interface PluginTransportHost {
	hostId?: string;
	safeMode?: boolean;
	changeCatalog?: ReturnType<typeof createPluginHost>["changeCatalog"];
	list(): PluginInfo[];
	conflicts(): { id: string; error: string }[];
	refresh(): Promise<void>;
	setEnabled(id: string, enabled: boolean): Promise<void>;
	call(id: string, operation: string, input: unknown): Promise<unknown>;
	convertDocument(id: string, request: Request): ReturnType<PluginFrontendContext["documents"]["toMarkdown"]>;
	asset(id: string, segments: string[]): { bytes: Uint8Array; contentType: string };
}
class InputError extends Error {}
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
async function objectBody(request: Request): Promise<Record<string, unknown>> {
	let body: unknown;
	try { body = await request.json(); } catch { throw new InputError("Expected a JSON object"); }
	if (!body || typeof body !== "object" || Array.isArray(body)) throw new InputError("Expected a JSON object");
	return body as Record<string, unknown>;
}
export function createPluginTransport(deps: { getHost(): Promise<PluginTransportHost>; directory: string; catalogFetch?: typeof fetch; allowRollback?: boolean }) {
	const profileDir = path.resolve(/* turbopackIgnore: true */ deps.directory, "..");
	const statusOf = (error: unknown): number => {
		if (error instanceof InputError) return 400;
		if (error instanceof ProfileExclusiveLockError) return 409;
		if (error instanceof ProfileQuarantinedError || error instanceof ProfileNotBootstrappedError) return 503;
		if (isPluginHostError(error)) return error.status;
		if (error && typeof error === "object") {
			const status = (error as { status?: unknown }).status;
			if (status === 409) return 409;
			if (status === 503) return 503;
		}
		return 500;
	};
	const guarded = async (handle: () => Promise<Response>) => {
		try { return await handle(); }
		catch (error) {
			const status = statusOf(error);
			return json({ error: error instanceof Error || isPluginHostError(error) ? error.message : "Plugin request failed" }, status);
		}
	};
	// Plugin mutations may not touch a profile that is draining, exclusively locked/restoring,
	// reloading, quarantined, or shutting down. 409 = retryable maintenance conflict; 503 = closed.
	const assertProfileMutationAdmitted = (): void => {
		if (isProcessShuttingDown()) {
			throw new ProfileQuarantinedError("Server is shutting down; plugin mutations are blocked.", profileDir);
		}
		assertProfilePathWritable(profileDir);
		const phase = getMaintenancePhase(profileDir);
		if (phase !== "idle" || isProfileExclusiveLocked(profileDir)) {
			throw new ProfileExclusiveLockError(
				`Profile "${profileDir}" is currently in maintenance; plugin mutations are blocked.`,
				profileDir,
				phase === "idle" ? "exclusive-maintenance" : `maintenance-${phase}`,
			);
		}
	};
	const catalog = (host: PluginTransportHost) => ({
		...(deps.catalogFetch ? { catalogAvailable: true } : {}),
		...(deps.allowRollback ? { allowRollback: true } : {}),
		...(host.safeMode ? { safeMode: true } : {}),
		hostId: host.hostId, plugins: host.list(), directory: deps.directory, conflicts: host.conflicts(),
	});
	return {
		list: () => guarded(async () => json(catalog(await deps.getHost()))),
		refresh: (request: Request) => guarded(async () => {
			const body = await objectBody(request);
			if (body.action === "rollback" && deps.allowRollback) {
				const { id, repository, version, revision } = body;
				if (typeof id !== "string" || id.length > 80 || !PLUGIN_ID_PATTERN.test(id) ||
					typeof repository !== "string" || !repositoryPattern.test(repository) ||
					typeof version !== "string" || !/^\d{1,8}\.\d{1,8}\.\d{1,8}$/.test(version) ||
					typeof revision !== "string" || !checksumPattern.test(revision)) throw new InputError("Invalid rollback selection");
				assertProfileMutationAdmitted();
				const host = await deps.getHost();
				if (!host.changeCatalog) throw new InputError("Rollback is unavailable");
				await host.changeCatalog({ action: "rollback", id, repository, version, revision }, request.signal,
					async () => { throw new Error("Rollback is offline only"); });
				return json({ ok: true });
			}
			if (deps.catalogFetch && body.action === "browse") {
				return json(await readCommunityCatalog(true, request.signal, deps.catalogFetch));
			}
			if (deps.catalogFetch && (body.action === "install" || body.action === "update" || body.action === "remove")) {
				const { id, repository, version, revision, sha256, action } = body;
				if (typeof id !== "string" || id.length > 80 || !PLUGIN_ID_PATTERN.test(id)
					|| typeof repository !== "string" || !repositoryPattern.test(repository)) throw new InputError("Invalid catalog selection");
				assertProfileMutationAdmitted();
				const host = await deps.getHost();
				if (!host.changeCatalog) throw new InputError("Catalog is unavailable");
				if (action === "remove") {
					if (typeof revision !== "string" || !checksumPattern.test(revision)) throw new InputError("Invalid installed revision");
					await host.changeCatalog({ id, repository, action, revision }, request.signal, deps.catalogFetch);
				} else {
					if (typeof sha256 !== "string" || !checksumPattern.test(sha256) || typeof version !== "string") throw new InputError("Invalid release");
					const selected = { id, repository, version, sha256 };
					if (action === "install") await host.changeCatalog({ ...selected, action }, request.signal, deps.catalogFetch);
					else {
						if (typeof revision !== "string" || !checksumPattern.test(revision)) throw new InputError("Invalid installed revision");
						await host.changeCatalog({ ...selected, action, revision }, request.signal, deps.catalogFetch);
					}
				}
				return json({ ok: true });
			}
			if (body.action !== "refresh") throw new InputError("Expected action: refresh");
			assertProfileMutationAdmitted();
			const host = await deps.getHost();
			await host.refresh();
			return json(catalog(host));
		}),
		setEnabled: (id: string, request: Request) => guarded(async () => {
			const body = await objectBody(request);
			if (typeof body.enabled !== "boolean") throw new InputError("enabled must be a boolean");
			assertProfileMutationAdmitted();
			const host = await deps.getHost();
			await host.setEnabled(id, body.enabled);
			return json(catalog(host));
		}),
		call: (id: string, request: Request) => guarded(async () => {
			const body = await objectBody(request);
			if (typeof body.operation !== "string" || !body.operation.trim()) throw new InputError("operation must be a nonempty string");
			assertProfileMutationAdmitted();
			const host = await deps.getHost();
			return json({ result: (await host.call(id, body.operation, body.input)) ?? null });
		}),
		convertDocument: (id: string, request: Request) => guarded(async () => {
			assertProfileMutationAdmitted();
			return json(await (await deps.getHost()).convertDocument(id, request));
		}),
		asset: (id: string, segments: string[]) => guarded(async () => {
			const { bytes, contentType } = (await deps.getHost()).asset(id, segments);
			const headers: Record<string, string> = {
				"Content-Type": contentType,
				"Cache-Control": "no-store",
				"X-Content-Type-Options": "nosniff",
			};
			if (contentType.toLowerCase().includes("svg")) {
				headers["Content-Security-Policy"] = "default-src 'none'; sandbox";
			}
			return new Response(new Uint8Array(bytes), { headers });
		}),
	};
}

/** This one streamed route must avoid Proxy's silently truncated body clone.
 * Preserve the identical mode-aware API policy before ANY params/body/host
 * work, including unsupported methods and framework-style OPTIONS responses. */
export function createPluginDocumentRoute(transport: Pick<ReturnType<typeof createPluginTransport>, "convertDocument">) {
	const refusal = (request: Request) => {
		const error = apiRequestRefusal(request);
		if (error) return json({ error }, 403);
		const authError = userAuthRefusal(request);
		if (authError) return json({ error: authError.error }, authError.status);
		return undefined;
	};
	const unsupported = (request: Request) => refusal(request) ?? new Response(null, { status: 405 });
	return {
		async POST(request: Request, context: { params: Promise<{ id: string }> }) {
			const denied = refusal(request);
			if (denied) return denied;
			return transport.convertDocument((await context.params).id, request);
		},
		OPTIONS: (request: Request) => refusal(request) ?? new Response(null, { status: 204, headers: { Allow: "OPTIONS, POST" } }),
		GET: unsupported, HEAD: unsupported, PUT: unsupported, PATCH: unsupported, DELETE: unsupported,
	};
}
