import { assertProfileAdmitsOperation, buildModelUsageOverview } from "@/src/server";

export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

export async function GET() {
	try {
		assertProfileAdmitsOperation();
		return Response.json(buildModelUsageOverview(), { headers });
	} catch (err) {
		return Response.json(
			{ error: err instanceof Error ? err.message : "Could not load model usage overview." },
			{ status: 503, headers },
		);
	}
}
