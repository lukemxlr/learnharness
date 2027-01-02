import { getStudyModesOverview, mutateStudyModes, StudyModeError } from "@/src/server";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "no-store" };

export function GET() {
	return Response.json(getStudyModesOverview(), { headers });
}

export async function POST(request: Request) {
	const body: unknown = await request.json().catch(() => null);
	try {
		return Response.json(mutateStudyModes(body), { headers });
	} catch (error) {
		if (error instanceof StudyModeError) {
			return Response.json({ error: error.message }, { status: error.status, headers });
		}
		throw error;
	}
}
