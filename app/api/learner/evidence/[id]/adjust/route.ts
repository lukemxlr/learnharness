import {
	ModelsNotConfiguredError,
	ProviderKeyMissingError,
	type AdjustmentAction,
	type AdjustmentReasonCategory,
	type EvidenceAssessment,
} from "@/src/core";
import { adjustEvidenceEntry } from "@/src/server";

export const dynamic = "force-dynamic";

const VALID_ACTIONS = new Set<AdjustmentAction>(["exclude", "override", "re_evaluate"]);
const VALID_REASONS = new Set<AdjustmentReasonCategory>([
	"typo",
	"ui_issue",
	"misinterpreted",
	"off_topic",
	"unfair_grading",
	"other",
]);

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body) return Response.json({ error: "Invalid JSON body" }, { status: 400 });

	const action = body.action as AdjustmentAction;
	const reasonCategory = (body.reasonCategory as AdjustmentReasonCategory) ?? "other";
	if (!VALID_ACTIONS.has(action)) {
		return Response.json({ error: 'action must be "exclude", "override", or "re_evaluate"' }, { status: 400 });
	}
	if (!VALID_REASONS.has(reasonCategory)) {
		return Response.json({ error: "Invalid reasonCategory" }, { status: 400 });
	}

	try {
		const updated = await adjustEvidenceEntry(id, {
			action,
			reasonCategory,
			...(typeof body.note === "string" ? { note: body.note } : {}),
			...(body.overrideAssessment && typeof body.overrideAssessment === "object"
				? { overrideAssessment: body.overrideAssessment as Partial<EvidenceAssessment> }
				: {}),
		});
		if (!updated) return Response.json({ error: "Learning history item not found" }, { status: 404 });
		return Response.json({ entry: updated });
	} catch (err) {
		if (err instanceof ModelsNotConfiguredError || err instanceof ProviderKeyMissingError) {
			return Response.json(err.envelope, { status: 503 });
		}
		return Response.json(
			{ error: err instanceof Error ? err.message : "Could not adjust learning history item" },
			{ status: 500 },
		);
	}
}
