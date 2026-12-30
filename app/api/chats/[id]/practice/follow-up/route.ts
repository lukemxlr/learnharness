import { createPracticeFollowUp, PracticeReportError, SessionOptionsError } from "@/src/server";

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
	const { id } = await ctx.params;
	const headers = { "Cache-Control": "no-store" };
	try {
		const input: unknown = await req.json().catch(() => null);
		return Response.json(await createPracticeFollowUp(id, input), { headers });
	} catch (error) {
		if (error instanceof PracticeReportError || error instanceof SessionOptionsError) {
			return Response.json({ error: error.message }, { headers, status: error.status });
		}
		return Response.json({ error: "Could not start practice." }, { headers, status: 500 });
	}
}
