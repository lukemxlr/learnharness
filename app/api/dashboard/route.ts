import { getDashboardSnapshot } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json(getDashboardSnapshot(), {
		headers: { "Cache-Control": "no-store" },
	});
}
