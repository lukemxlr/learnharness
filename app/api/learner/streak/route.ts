import { NextResponse } from "next/server";
import { getStudyStreakOverview, mutateStudyStreak, StudyStreakError } from "@/src/server";

export async function GET() {
	return NextResponse.json(getStudyStreakOverview(), {
		headers: { "Cache-Control": "no-store" },
	});
}

export async function POST(req: Request) {
	try {
		const body = await req.json();
		const overview = mutateStudyStreak(body);
		return NextResponse.json(overview, {
			headers: { "Cache-Control": "no-store" },
		});
	} catch (err) {
		if (err instanceof StudyStreakError) {
			return NextResponse.json({ error: err.message }, { status: err.status });
		}
		if (err instanceof SyntaxError) {
			return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
		}
		return NextResponse.json({ error: "Could not update study streak." }, { status: 500 });
	}
}
