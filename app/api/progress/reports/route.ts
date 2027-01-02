import { NextResponse } from "next/server";
import {
	generateProgressReportData,
	getProgressReportsOverview,
	mutateProgressReports,
	ProgressReportError,
	renderProgressReportFile,
} from "@/src/server";

export const dynamic = "force-dynamic";

const ALLOWED_PREVIEW_KEYS = new Set(["action", "config"]);
const ALLOWED_EXPORT_KEYS = new Set(["action", "config", "name"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unknownKey(obj: Record<string, unknown>, allowed: ReadonlySet<string>): string | null {
	for (const key of Object.keys(obj)) {
		if (!allowed.has(key)) return key;
	}
	return null;
}

export async function GET() {
	return NextResponse.json(getProgressReportsOverview(), {
		headers: { "Cache-Control": "no-store" },
	});
}

export async function POST(req: Request) {
	try {
		const body = await req.json();
		if (!isPlainRecord(body) || typeof body.action !== "string") {
			return NextResponse.json({ error: "Expected an action." }, { status: 400 });
		}

		if (body.action === "preview") {
			const extra = unknownKey(body, ALLOWED_PREVIEW_KEYS);
			if (extra !== null) {
				return NextResponse.json({ error: `Unknown preview field: ${JSON.stringify(extra)}` }, { status: 400 });
			}
			const preview = generateProgressReportData(body.config);
			return NextResponse.json({ preview }, { headers: { "Cache-Control": "no-store" } });
		}

		if (body.action === "export") {
			const extra = unknownKey(body, ALLOWED_EXPORT_KEYS);
			if (extra !== null) {
				return NextResponse.json({ error: `Unknown export field: ${JSON.stringify(extra)}` }, { status: 400 });
			}
			if (body.name !== undefined && (typeof body.name !== "string" || body.name.length > 120)) {
				return NextResponse.json({ error: "Report name must be a string up to 120 characters." }, { status: 400 });
			}
			const rendered = await renderProgressReportFile(
				body.config,
				new Date(),
				typeof body.name === "string" ? body.name : undefined,
			);
			return new Response(Buffer.from(rendered.bytes), {
				status: 200,
				headers: {
					"Content-Type": rendered.contentType,
					"Content-Disposition": `attachment; filename="${rendered.filename}"`,
					"Cache-Control": "no-store",
				},
			});
		}

		const result = await mutateProgressReports(body);
		return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		if (err instanceof ProgressReportError) {
			return NextResponse.json({ error: err.message }, { status: err.status });
		}
		if (err instanceof SyntaxError) {
			return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
		}
		return NextResponse.json({ error: "Could not process report request." }, { status: 500 });
	}
}
