import { ModelsNotConfiguredError, ProviderKeyMissingError } from "@/src/core";
import { runMemoryCuratorNow } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
	const body = (await req.json().catch(() => ({}))) as { force?: unknown };
	try {
		const result = await runMemoryCuratorNow({ force: body.force !== false });
		return Response.json(result);
	} catch (err) {
		if (err instanceof ModelsNotConfiguredError || err instanceof ProviderKeyMissingError) {
			return Response.json(err.envelope, { status: 503 });
		}
		return Response.json(
			{ status: "error", summary: err instanceof Error ? err.message : "Could not refresh learning profile" },
			{ status: 500 },
		);
	}
}
