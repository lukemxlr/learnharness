import { ModelsNotConfiguredError, ProviderKeyMissingError } from "@/src/core";
import { attachMaterialToGoal, getGoalWithReadiness, runGoalArchitect } from "@/src/server";

export const dynamic = "force-dynamic";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || typeof body.action !== "string") {
		return Response.json({ error: "action is required" }, { status: 400 });
	}

	try {
		if (body.action === "attach_material") {
			if (typeof body.attachmentId !== "string" || !body.attachmentId.trim()) {
				return Response.json({ error: "attachmentId is required" }, { status: 400 });
			}
			const result = await attachMaterialToGoal(id, body.attachmentId.trim());
			if (!result) return Response.json({ error: "Goal not found" }, { status: 404 });
			return Response.json({ ...getGoalWithReadiness(id), coverage: result.coverage });
		}

		if (body.action === "ask_questions") {
			const res = await runGoalArchitect(id, {
				type: "ask_questions",
				...(typeof body.extraContext === "string" ? { extraContext: body.extraContext } : {}),
			});
			return Response.json({
				...getGoalWithReadiness(id),
				readyToGenerate: res.readyToGenerate,
				rationale: res.rationale,
				...(res.warnings?.length ? { warnings: res.warnings } : {}),
			});
		}

		if (body.action === "submit_answers") {
			const round = typeof body.round === "number" ? body.round : 1;
			const answers =
				body.answers && typeof body.answers === "object"
					? (body.answers as Record<string, { text?: string; selectedOptions?: string[] }>)
					: {};
			await runGoalArchitect(id, { type: "submit_answers", round, answers });
			return Response.json(getGoalWithReadiness(id));
		}

		if (body.action === "generate_plan") {
			const res = await runGoalArchitect(id, {
				type: "generate_plan",
				...(typeof body.extraContext === "string" ? { extraContext: body.extraContext } : {}),
			});
			return Response.json({
				...getGoalWithReadiness(id),
				...(res.warnings?.length ? { warnings: res.warnings } : {}),
			});
		}

		if (body.action === "coach_chat") {
			const message = typeof body.message === "string" ? body.message.trim() : "";
			if (!message) {
				return Response.json({ error: "message is required" }, { status: 400 });
			}
			const attachments = Array.isArray(body.attachments) ? body.attachments.map(String) : undefined;
			const res = await runGoalArchitect(id, {
				type: "coach_chat",
				message,
				forceDraft: body.forceDraft === true,
				...(attachments?.length ? { attachments } : {}),
			});
			return Response.json({
				...getGoalWithReadiness(id),
				coachMessage: res.coachMessage,
				...(res.warnings?.length ? { warnings: res.warnings } : {}),
			});
		}

		if (body.action === "apply_draft") {
			await runGoalArchitect(id, {
				type: "apply_draft",
				...(body.draft && typeof body.draft === "object" ? { draft: body.draft as never } : {}),
			});
			return Response.json(getGoalWithReadiness(id));
		}

		if (body.action === "generate_manual") {
			const topics = Array.isArray(body.topics) ? body.topics.map(String) : [];
			const excludedTopics = Array.isArray(body.excludedTopics) ? body.excludedTopics.map(String) : [];
			const permittedAids = Array.isArray(body.permittedAids) ? body.permittedAids.map(String) : [];
			await runGoalArchitect(id, { type: "generate_manual", topics, excludedTopics, permittedAids });
			return Response.json(getGoalWithReadiness(id));
		}

		return Response.json({ error: `Unknown architect action "${body.action}"` }, { status: 400 });
	} catch (err) {
		if (err instanceof ModelsNotConfiguredError || err instanceof ProviderKeyMissingError) {
			return Response.json(err.envelope, { status: 503 });
		}
		const message = err instanceof Error ? err.message : "Could not run Study Plan setup";
		return Response.json({ error: message }, { status: message === "Goal not found." ? 404 : 500 });
	}
}
