import { createGoal, GoalLinkError, isPastExamDate, listGoalsWithReadiness } from "@/src/server";
import { attachMaterialToGoal, readAttachmentBytes } from "@/src/server";
import {
	parseGoalProfileAdoption,
	parseLibraryRefArray,
	type RoadmapModule,
	type RoadmapNode,
} from "@/src/core";

export const dynamic = "force-dynamic";

function isStringArray(v: unknown): v is string[] {
	return Array.isArray(v) && v.every((x) => typeof x === "string");
}

function normalizeModules(raw: unknown): RoadmapModule[] | null {
	if (!Array.isArray(raw)) return null;
	const out: RoadmapModule[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object" || Array.isArray(item)) return null;
		const mod = item as Record<string, unknown>;
		if (typeof mod.id !== "string" || !mod.id.trim() || typeof mod.title !== "string" || !mod.title.trim()) {
			return null;
		}
		out.push({
			id: mod.id.trim(),
			title: mod.title.trim(),
			...(typeof mod.description === "string" ? { description: mod.description } : {}),
			order: typeof mod.order === "number" && Number.isFinite(mod.order) ? mod.order : out.length,
		});
	}
	return out;
}

function normalizeNodes(raw: unknown): RoadmapNode[] | null {
	if (!Array.isArray(raw)) return null;
	const out: RoadmapNode[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object" || Array.isArray(item)) return null;
		const node = item as Record<string, unknown>;
		if (typeof node.id !== "string" || !node.id.trim() || typeof node.title !== "string" || !node.title.trim()) {
			return null;
		}
		if (node.prerequisites !== undefined && !isStringArray(node.prerequisites)) return null;
		out.push({
			id: node.id.trim(),
			moduleId: typeof node.moduleId === "string" && node.moduleId.trim() ? node.moduleId.trim() : "mod_core",
			title: node.title.trim(),
			description: typeof node.description === "string" ? node.description : "",
			operators: isStringArray(node.operators) ? node.operators : [],
			prerequisites: isStringArray(node.prerequisites) ? node.prerequisites : [],
			competencyIds: isStringArray(node.competencyIds) ? node.competencyIds : [],
			...(node.optional === true ? { optional: true } : {}),
			...(node.integrativeCheckpoint === true ? { integrativeCheckpoint: true } : {}),
			estimatedMinutes:
				typeof node.estimatedMinutes === "number" && Number.isFinite(node.estimatedMinutes) && node.estimatedMinutes > 0
					? Math.round(node.estimatedMinutes)
					: 25,
			...(typeof node.sourceRef === "string" ? { sourceRef: node.sourceRef } : {}),
		});
	}
	return out;
}

export async function GET() {
	return Response.json({ goals: listGoalsWithReadiness() }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || typeof body.title !== "string" || !body.title.trim()) {
		return Response.json({ error: "title is required" }, { status: 400 });
	}
	const kind = body.kind === "learning_goal" ? "learning_goal" : "exam";
	const subject = typeof body.subject === "string" && body.subject.trim() ? body.subject.trim() : "General";
	const examDate =
		kind === "exam" && typeof body.examDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.examDate)
			? body.examDate
			: undefined;
	if (examDate && isPastExamDate(examDate)) {
		return Response.json({ error: "Exam date cannot be in the past." }, { status: 400 });
	}

	const profileAdoption = parseGoalProfileAdoption(body.profileAdoption);
	if (!profileAdoption.ok) {
		return Response.json({ error: profileAdoption.error }, { status: 400 });
	}

	let modules: RoadmapModule[] | undefined;
	if (body.modules !== undefined) {
		const normalized = normalizeModules(body.modules);
		if (!normalized) return Response.json({ error: "Invalid modules array" }, { status: 400 });
		modules = normalized;
	}
	let nodes: RoadmapNode[] | undefined;
	if (body.nodes !== undefined) {
		const normalized = normalizeNodes(body.nodes);
		if (!normalized) return Response.json({ error: "Invalid nodes array" }, { status: 400 });
		nodes = normalized;
	}
	let libraryRefs: ReturnType<typeof parseLibraryRefArray> | undefined;
	if (body.libraryRefs !== undefined) {
		if (!Array.isArray(body.libraryRefs)) return Response.json({ error: "Invalid libraryRefs array" }, { status: 400 });
		libraryRefs = parseLibraryRefArray(body.libraryRefs);
	}
	let attachmentIds: string[] = [];
	if (body.attachmentIds !== undefined) {
		if (!isStringArray(body.attachmentIds)) return Response.json({ error: "Invalid attachmentIds array" }, { status: 400 });
		attachmentIds = [...new Set(body.attachmentIds.map((id) => id.trim()).filter(Boolean))];
		for (const id of attachmentIds) {
			if (!readAttachmentBytes(id)) {
				return Response.json({ error: `Attachment not found: ${id}` }, { status: 400 });
			}
		}
	}

	for (const key of ["linkedSessionIds", "linkedExamSimIds", "linkedCardIds"] as const) {
		if (body[key] !== undefined && !isStringArray(body[key])) {
			return Response.json({ error: `Invalid ${key} array` }, { status: 400 });
		}
	}

	let goal;
	try {
		goal = createGoal({
			kind,
			title: body.title.trim(),
			subject,
			...(typeof body.description === "string" ? { description: body.description } : {}),
			...(examDate ? { examDate } : {}),
			...(Array.isArray(body.topics) ? { topics: body.topics.map(String) } : {}),
			...(Array.isArray(body.excludedTopics) ? { excludedTopics: body.excludedTopics.map(String) } : {}),
			...(Array.isArray(body.permittedAids) ? { permittedAids: body.permittedAids.map(String) } : {}),
			...(modules !== undefined ? { modules } : {}),
			...(nodes !== undefined ? { nodes } : {}),
			...(libraryRefs !== undefined ? { libraryRefs } : {}),
			...(Array.isArray(body.linkedSessionIds) ? { linkedSessionIds: body.linkedSessionIds.map(String) } : {}),
			...(Array.isArray(body.linkedExamSimIds) ? { linkedExamSimIds: body.linkedExamSimIds.map(String) } : {}),
			...(Array.isArray(body.linkedCardIds) ? { linkedCardIds: body.linkedCardIds.map(String) } : {}),
			...(profileAdoption.adoptedProfile ? { adoptedProfile: profileAdoption.adoptedProfile } : {}),
		});
	} catch (err) {
		if (err instanceof GoalLinkError) return Response.json({ error: err.message }, { status: err.status });
		return Response.json({ error: err instanceof Error ? err.message : "Could not create goal" }, { status: 400 });
	}

	const warnings: string[] = [];
	for (const id of attachmentIds) {
		try {
			const attached = await attachMaterialToGoal(goal.id, id);
			if (attached) goal = attached.goal;
		} catch (err) {
			warnings.push(`Could not attach ${id}: ${err instanceof Error ? err.message : "unknown error"}`);
		}
	}
	return Response.json({ goal, ...(warnings.length > 0 ? { warnings } : {}) }, { status: 201 });
}
