import { PATHS } from "../../../config.ts";
// eslint-disable-next-line import/no-restricted-paths -- /api/health must read the globalThis profile lifecycle state without importing the full @/src/server barrel (which loads stores.ts/keys.ts before bootstrap completes).
import { getProfileHealth } from "../../../src/store/sqlite/profile-lock.ts";

export const dynamic = "force-dynamic";

export function GET() {
	const health = getProfileHealth(PATHS.data);
	if (health.ok) {
		return Response.json(
			{ ok: true },
			{
				status: 200,
				headers: { "Cache-Control": "no-store" },
			},
		);
	}

	const body: Record<string, unknown> = {
		ok: false,
		retryable: health.retryable,
		code: health.code,
		error: health.error,
	};
	if (!health.retryable && health.lockPath) {
		body.lockPath = health.lockPath;
	}

	return Response.json(body, {
		status: 503,
		headers: { "Cache-Control": "no-store" },
	});
}
