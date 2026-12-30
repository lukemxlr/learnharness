import { PracticeReportError, readPracticeReport } from "@/src/server/practice-report";
import { renderPracticeReportHtml } from "@/src/server/practice-report-pdf";
import { renderHtmlToPdfBuffer } from "@/src/server/print-pdf";

const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
	const { id } = await ctx.params;
	const input = await req.json().catch(() => null);
	if (!input || typeof input !== "object" || Array.isArray(input) ||
		Object.keys(input).some(key => !["revision", "compareId", "includeNote", "format"].includes(key)) ||
		typeof input.revision !== "string" || !input.revision ||
		(input.compareId !== undefined && (typeof input.compareId !== "string" || !input.compareId)) ||
		(input.includeNote !== undefined && typeof input.includeNote !== "boolean") ||
		(input.format !== undefined && input.format !== "html" && input.format !== "pdf")) {
		return Response.json({ error: "Invalid export request." }, { status: 400, headers });
	}
	try {
		const view = readPracticeReport(id, input.compareId);
		if (view.revision !== input.revision) {
			throw new PracticeReportError(409, "Practice changed. Reload the report.");
		}
		// Freeze all data, including attachments, before yielding to the browser.
		const html = renderPracticeReportHtml(view, input.includeNote === true);
		if (input.format !== "html") {
			const pdf = await renderHtmlToPdfBuffer(html).catch(() => null);
			if (pdf?.length) {
				return new Response(new Uint8Array(pdf), { headers: {
					...headers, "Content-Type": "application/pdf",
					"Content-Disposition": 'attachment; filename="practice-report.pdf"',
				} });
			}
		}
		return new Response(html, { headers: {
			...headers, "Content-Type": "text/html; charset=utf-8", "X-LH-PDF-Fallback": "html",
			"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
		} });
	} catch (error) {
		if (error instanceof PracticeReportError) {
			return Response.json({ error: error.message }, { status: error.status, headers });
		}
		return Response.json({ error: "Could not export the practice report." }, { status: 500, headers });
	}
}
