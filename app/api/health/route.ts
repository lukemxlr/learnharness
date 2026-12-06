import { PATHS } from "../../../config.ts";
import { getProfileHealth } from "../../../src/server/profile-health.ts";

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
