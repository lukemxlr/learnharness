import {
	ModelsNotConfiguredError,
	ProviderKeyMissingError,
	type AdjustmentAction,
	type AdjustmentReasonCategory,
	type EvidenceAssessment,
	type EvidenceOutcome,
	type MissClass,
	type PracticeRung,
} from "@/src/core";
import { adjustEvidenceEntry } from "@/src/server";

export const dynamic = "force-dynamic";

const VALID_ACTIONS = new Set<AdjustmentAction>(["exclude", "override", "re_evaluate", "restore"]);
const VALID_REASONS = new Set<AdjustmentReasonCategory>([
	"typo",
	"ui_issue",
	"misinterpreted",
	"off_topic",
	"unfair_grading",
	"other",
]);
const VALID_OUTCOMES = new Set<EvidenceOutcome>([
	"solved",
	"solved_with_hints",
	"partial",
	"incorrect",
	"surrendered",
	"moved_on",
	"dismissed",
	"ungraded",
]);
const VALID_RUNGS = new Set<PracticeRung>(["R0", "R1", "R2", "R3", "R4", "R5"]);
const VALID_MISS_CLASSES = new Set<MissClass>(["cue", "discrimination", "execution", "careless", "structural"]);

function validateOverrideAssessment(raw: unknown): Partial<EvidenceAssessment> | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const o = raw as Record<string, unknown>;
	const out: Partial<EvidenceAssessment> = {};
	if (o.outcome !== undefined) {
		if (typeof o.outcome !== "string" || !VALID_OUTCOMES.has(o.outcome as EvidenceOutcome)) return null;
		out.outcome = o.outcome as EvidenceOutcome;
	}
	if (o.rung !== undefined) {
		if (o.rung !== null && (typeof o.rung !== "string" || !VALID_RUNGS.has(o.rung as PracticeRung))) return null;
		out.rung = o.rung as PracticeRung | null;
	}
	if (o.missClass !== undefined) {
		if (o.missClass !== null && (typeof o.missClass !== "string" || !VALID_MISS_CLASSES.has(o.missClass as MissClass))) {
			return null;
		}
		out.missClass = o.missClass as MissClass | null;
	}
	if (o.score !== undefined) {
		if (typeof o.score !== "number" || !Number.isFinite(o.score) || o.score < 0 || o.score > 1) return null;
		out.score = o.score;
	}
	if (o.verdict !== undefined) {
		if (typeof o.verdict !== "string") return null;
		out.verdict = o.verdict;
	}
	return out;
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || Array.isArray(body)) return Response.json({ error: "Invalid JSON body" }, { status: 400 });

	const action = body.action as AdjustmentAction;
	const reasonCategory = (body.reasonCategory as AdjustmentReasonCategory) ?? "other";
	if (!VALID_ACTIONS.has(action)) {
		return Response.json({ error: 'action must be "exclude", "override", "re_evaluate", or "restore"' }, { status: 400 });
	}
	if (!VALID_REASONS.has(reasonCategory)) {
		return Response.json({ error: "Invalid reasonCategory" }, { status: 400 });
	}

	let overrideAssessment: Partial<EvidenceAssessment> | undefined;
	if (body.overrideAssessment !== undefined) {
		const validated = validateOverrideAssessment(body.overrideAssessment);
		if (!validated) return Response.json({ error: "Invalid overrideAssessment payload" }, { status: 400 });
		overrideAssessment = validated;
	}

	try {
		const updated = await adjustEvidenceEntry(id, {
			action,
			reasonCategory,
			...(typeof body.note === "string" ? { note: body.note } : {}),
			...(overrideAssessment !== undefined ? { overrideAssessment } : {}),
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
