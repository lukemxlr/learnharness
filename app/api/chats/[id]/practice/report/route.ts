import {
	listPracticeComparisons, patchPracticeReport, PracticeReportError, readPracticeReport,
} from "@/src/server";

type Context = { params: Promise<{ id: string }> };
const headers = { "Cache-Control": "no-store" };

function respond(run: () => unknown) {
	try {
		return Response.json(run(), { headers });
	} catch (error) {
		if (error instanceof PracticeReportError) {
			return Response.json({ error: error.message }, { headers, status: error.status });
		}
		return Response.json({ error: "Could not load the practice report." }, { headers, status: 500 });
	}
}

export async function GET(req: Request, ctx: Context) {
	const { id } = await ctx.params;
	const query = new URL(req.url).searchParams;
	return respond(() => {
		if (!query.size) return readPracticeReport(id);
		if (query.size === 1 && query.get("choices") === "1") return { choices: listPracticeComparisons(id) };
		const compareId = query.get("compareId");
		if (query.size === 1 && compareId) return readPracticeReport(id, compareId);
		throw new PracticeReportError(400, "Invalid comparison.");
	});
}

export async function PATCH(req: Request, ctx: Context) {
	const { id } = await ctx.params;
	const input: unknown = await req.json().catch(() => null);
	return respond(() => patchPracticeReport(id, input));
}
