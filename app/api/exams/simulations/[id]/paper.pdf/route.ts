import type { ExamPaperGridStyle } from "@/src/core";
import { exportExamPaper, getExamSimulationForClient } from "@/src/server";

export const dynamic = "force-dynamic";

function sanitizeAsciiHeader(value: string): string {
	return value
		.replace(/[\r\n\t]+/g, " ")
		.replace(/[^\x20-\x7E]/g, " ")
		.replace(/\s+/g, " ")
		.trim()
		.slice(0, 200);
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	// Always use sanitized exam paper (never leaks hiddenRubric or modelSolution)
	const sim = getExamSimulationForClient(id);
	if (!sim) return Response.json({ error: "Practice exam not found" }, { status: 404 });

	const url = new URL(req.url);
	const gridParam = url.searchParams.get("grid");
	const gridStyle: ExamPaperGridStyle =
		gridParam === "lined" || gridParam === "blank" ? gridParam : "squared";
	const compact = url.searchParams.get("compact") === "1";
	const forceHtml = url.searchParams.get("format") === "html";

	const exported = await exportExamPaper(sim, { gridStyle, compact, forceHtml });
	const safeName = sim.title.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-|-$/g, "").slice(0, 60) || "practice-exam";

	if (exported.mode === "pdf" && exported.pdfBytes) {
		return new Response(new Uint8Array(exported.pdfBytes), {
			status: 200,
			headers: {
				"Content-Type": "application/pdf",
				"Content-Disposition": `attachment; filename="${safeName}.pdf"`,
				"Cache-Control": "no-store",
			},
		});
	}

	return new Response(exported.html, {
		status: 200,
		headers: {
			"Content-Type": "text/html; charset=utf-8",
			"Cache-Control": "no-store",
			"X-Content-Type-Options": "nosniff",
			"Content-Security-Policy":
				"default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
			"X-LH-PDF-Fallback": "html",
			...(exported.fallbackReason
				? { "X-LH-PDF-Fallback-Reason": sanitizeAsciiHeader(exported.fallbackReason) }
				: {}),
		},
	});
}
