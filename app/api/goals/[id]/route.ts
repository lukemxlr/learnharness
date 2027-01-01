import { validateSourceRules, deleteGoal, getGoalWithReadiness, GoalLinkError, stores, updateGoal } from "@/src/server";
import type { GoalAdoptedProfile, GoalStatus, RoadmapModule, RoadmapNode, ScopeContract } from "@/src/core";
import { parseGoalAdoptedProfileSnapshot, parseGoalProfileAdoption, parseLibraryRefArray } from "@/src/core";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const item = getGoalWithReadiness(id);
	if (!item) return Response.json({ error: "Goal not found" }, { status: 404 });
	return Response.json(item, { headers: { "Cache-Control": "no-store" } });
}

function isStringArray(v: unknown): v is string[] {
	return Array.isArray(v) && v.every((x) => typeof x === "string");
}

function validateScopeContract(raw: unknown): ScopeContract | null {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
	const obj = raw as Record<string, unknown>;
	if (typeof obj.summary !== "string") return null;
	if (!isStringArray(obj.includedTopics) || !isStringArray(obj.excludedTopics) || !isStringArray(obj.permittedAids)) {
		return null;
	}
	return {
		summary: obj.summary,
		includedTopics: obj.includedTopics,
		excludedTopics: obj.excludedTopics,
		permittedAids: obj.permittedAids,
		sourceAnchors: Array.isArray(obj.sourceAnchors) ? (obj.sourceAnchors as ScopeContract["sourceAnchors"]) : [],
		...(typeof obj.examFormat === "string" ? { examFormat: obj.examFormat } : {}),
		...(typeof obj.durationMinutes === "number" && Number.isFinite(obj.durationMinutes)
			? { durationMinutes: obj.durationMinutes }
			: {}),
		...(typeof obj.gradingNotes === "string" ? { gradingNotes: obj.gradingNotes } : {}),
		...(typeof obj.confirmedAt === "string" ? { confirmedAt: obj.confirmedAt } : {}),
	};
}

function validateModules(raw: unknown): RoadmapModule[] | null {
	if (!Array.isArray(raw)) return null;
	const out: RoadmapModule[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object" || Array.isArray(item)) return null;
		const m = item as Record<string, unknown>;
		if (typeof m.id !== "string" || !m.id.trim() || typeof m.title !== "string" || !m.title.trim()) return null;
		out.push({
			id: m.id.trim(),
			title: m.title.trim(),
			...(typeof m.description === "string" ? { description: m.description } : {}),
			order: typeof m.order === "number" && Number.isFinite(m.order) ? m.order : out.length,
		});
	}
	return out;
}

function validateNodes(raw: unknown): RoadmapNode[] | null {
	if (!Array.isArray(raw)) return null;
	const out: RoadmapNode[] = [];
	for (const item of raw) {
		if (!item || typeof item !== "object" || Array.isArray(item)) return null;
		const n = item as Record<string, unknown>;
		if (typeof n.id !== "string" || !n.id.trim() || typeof n.title !== "string" || !n.title.trim()) return null;
		if (n.prerequisites !== undefined && !isStringArray(n.prerequisites)) return null;
		out.push({
			id: n.id.trim(),
			moduleId: typeof n.moduleId === "string" && n.moduleId.trim() ? n.moduleId.trim() : "core",
			title: n.title.trim(),
			description: typeof n.description === "string" ? n.description : "",
			operators: isStringArray(n.operators) ? n.operators : [],
			prerequisites: isStringArray(n.prerequisites) ? n.prerequisites : [],
			competencyIds: isStringArray(n.competencyIds) ? n.competencyIds : [],
			...(n.optional === true ? { optional: true } : {}),
			...(n.integrativeCheckpoint === true ? { integrativeCheckpoint: true } : {}),
			estimatedMinutes:
				typeof n.estimatedMinutes === "number" && Number.isFinite(n.estimatedMinutes) && n.estimatedMinutes > 0
					? Math.round(n.estimatedMinutes)
					: 25,
			...(typeof n.sourceRef === "string" ? { sourceRef: n.sourceRef } : {}),
		});
	}
	return out;
}

export async function PUT(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || Array.isArray(body)) return Response.json({ error: "Invalid JSON body" }, { status: 400 });

	let scopeContract: ScopeContract | undefined;
	if (body.scopeContract !== undefined) {
		const validated = validateScopeContract(body.scopeContract);
		if (!validated) return Response.json({ error: "Invalid scopeContract shape" }, { status: 400 });
		scopeContract = validated;
	}
	let modules: RoadmapModule[] | undefined;
	if (body.modules !== undefined) {
		const validated = validateModules(body.modules);
		if (!validated) return Response.json({ error: "Invalid modules array" }, { status: 400 });
		modules = validated;
	}
	let nodes: RoadmapNode[] | undefined;
	if (body.nodes !== undefined) {
		const validated = validateNodes(body.nodes);
		if (!validated) return Response.json({ error: "Invalid nodes array" }, { status: 400 });
		nodes = validated;
	}
	const linkedArrays: Partial<Record<"linkedSessionIds" | "linkedExamSimIds" | "linkedCardIds", string[]>> = {};
	for (const key of ["linkedSessionIds", "linkedExamSimIds", "linkedCardIds"] as const) {
		if (body[key] === undefined) continue;
		if (!isStringArray(body[key])) return Response.json({ error: `Invalid ${key} array` }, { status: 400 });
		linkedArrays[key] = body[key];
	}
	let adoptedProfile: GoalAdoptedProfile | null | undefined;
	if (body.adoptedProfile !== undefined) {
		if (body.adoptedProfile === null) {
			adoptedProfile = null;
		} else {
			const parsedProfile = parseGoalAdoptedProfileSnapshot(body.adoptedProfile);
			if (!parsedProfile.ok) return Response.json({ error: parsedProfile.error }, { status: 400 });
			adoptedProfile = parsedProfile.adoptedProfile;
		}
	} else if (body.profileAdoption !== undefined) {
		const parsedAdoption = parseGoalProfileAdoption(body.profileAdoption);
		if (!parsedAdoption.ok) return Response.json({ error: parsedAdoption.error }, { status: 400 });
		if (body.profileAdoption && typeof body.profileAdoption === "object" && !Array.isArray(body.profileAdoption)) {
			const rawFields = (body.profileAdoption as Record<string, unknown>).fields;
			const strictFields = parseGoalAdoptedProfileSnapshot({
				confirmedAt: parsedAdoption.adoptedProfile?.confirmedAt ?? new Date().toISOString(),
				fields: rawFields,
			});
			if (!strictFields.ok) return Response.json({ error: strictFields.error }, { status: 400 });
			if (Object.keys(strictFields.adoptedProfile.fields).length > 0) {
				adoptedProfile = strictFields.adoptedProfile;
			} else if (parsedAdoption.adoptedProfile) {
				adoptedProfile = parsedAdoption.adoptedProfile;
			}
		}
	}

	let selfAssessment: Parameters<typeof updateGoal>[1]["selfAssessment"];
	if (body.selfAssessment !== undefined) {
		const { nodeId, level } = (body.selfAssessment ?? {}) as Record<string, unknown>;
		if (typeof nodeId !== "string" || (level !== null && level !== "new" && level !== "unsure" && level !== "confident")) {
			return Response.json({ error: "Invalid self-assessment" }, { status: 400 });
		}
		selfAssessment = { nodeId, level };
	}
	try {
		let sourceRules;
		if (body.sourceRules !== undefined) {
			const goal = getGoalWithReadiness(id)?.goal;
			if (!goal) return Response.json({ error: "Goal not found" }, { status: 404 });
			if (Object.keys(body).length !== 1) throw new Error("Quellenregeln separat speichern.");
			sourceRules = await validateSourceRules(goal, body.sourceRules);
			if (getGoalWithReadiness(id)?.goal.updatedAt !== goal.updatedAt) throw new Error("Ziel geändert. Bitte neu laden.");
		}
		const updated = updateGoal(id, {
			...(body.milestones !== undefined ? { milestones: body.milestones } : {}),
			...(sourceRules !== undefined ? { sourceRules } : {}),
			...(selfAssessment !== undefined ? { selfAssessment } : {}),
			...(typeof body.title === "string" ? { title: body.title } : {}),
			...(typeof body.subject === "string" ? { subject: body.subject } : {}),
			...(typeof body.description === "string" ? { description: body.description } : {}),
			...(body.examDate === null || typeof body.examDate === "string" ? { examDate: body.examDate as string | null } : {}),
			...(body.status === "active" || body.status === "completed" || body.status === "archived"
				? { status: body.status as GoalStatus }
				: {}),
			...(scopeContract !== undefined ? { scopeContract } : {}),
			...(modules !== undefined ? { modules } : {}),
			...(nodes !== undefined ? { nodes } : {}),
			...(Array.isArray(body.libraryRefs) ? { libraryRefs: parseLibraryRefArray(body.libraryRefs) } : {}),
			...linkedArrays,
			...(adoptedProfile !== undefined ? { adoptedProfile } : {}),
		});
		if (!updated) return Response.json({ error: "Goal not found" }, { status: 404 });
		return Response.json(getGoalWithReadiness(id));
	} catch (err) {
		const status = err instanceof GoalLinkError ? err.status : 400;
		return Response.json({ error: err instanceof Error ? err.message : "Could not update goal" }, { status });
	}
}

export async function DELETE(_req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	if (stores.goalsStore.getGoal(id)?.status === "archived") {
		return Response.json({ error: "Restore this archived plan first." }, { status: 400 });
	}
	if (!deleteGoal(id)) return Response.json({ error: "Goal not found" }, { status: 404 });
	return Response.json({ ok: true });
}
