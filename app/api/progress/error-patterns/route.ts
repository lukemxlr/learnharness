import { listErrorPatternDecisions, saveErrorPatternDecision } from "@/src/server";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export async function GET() {
	return Response.json(listErrorPatternDecisions(), { headers });
}

export async function POST(request: Request) {
	try {
		const decision = saveErrorPatternDecision(await request.json());
		return Response.json(decision, { headers });
	} catch (error) {
		return Response.json(
			{ error: error instanceof Error ? error.message : "Invalid pattern decision." },
			{ status: 400, headers },
		);
	}
}
