import { getDashboardSnapshot } from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
	const skip = new URL(req.url).searchParams.get("skip");
	return Response.json(getDashboardSnapshot(new Date(), new Set(skip?.split(","))), {
		headers: { "Cache-Control": "no-store" },
	});
}
