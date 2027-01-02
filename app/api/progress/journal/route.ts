import { NextResponse } from "next/server";
import {
	exportJournalData,
	getJournalReviewsOverview,
	JournalReviewError,
	mutateJournalReviews,
} from "@/src/server";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
	const url = new URL(req.url);
	const format = url.searchParams.get("format");
	if (format !== null) {
		if (format !== "markdown" && format !== "json") {
			return NextResponse.json({ error: "Unsupported export format." }, { status: 400 });
		}
		const includePrivateEntries = url.searchParams.get("includePrivateEntries") === "1";
		const includePrivateAttachments = url.searchParams.get("includePrivateAttachments") === "1";
		const exported = exportJournalData({
			format,
			includePrivateEntries,
			includePrivateAttachments,
		});
		return new Response(exported.content, {
			status: 200,
			headers: {
				"Content-Type": exported.contentType,
				"Content-Disposition": `attachment; filename="${exported.filename}"`,
				"Cache-Control": "no-store",
			},
		});
	}
	return NextResponse.json(getJournalReviewsOverview(), {
		headers: { "Cache-Control": "no-store" },
	});
}

export async function POST(req: Request) {
	try {
		const body = await req.json();
		const overview = mutateJournalReviews(body);
		return NextResponse.json(overview, {
			headers: { "Cache-Control": "no-store" },
		});
	} catch (err) {
		if (err instanceof JournalReviewError) {
			return NextResponse.json({ error: err.message }, { status: err.status });
		}
		if (err instanceof SyntaxError) {
			return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
		}
		return NextResponse.json({ error: "Could not update journal." }, { status: 500 });
	}
}
