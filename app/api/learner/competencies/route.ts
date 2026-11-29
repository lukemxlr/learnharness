import { archiveCompetency, ensureCompetency, getLearnerMemorySnapshot, stores } from "@/src/server";
import { emit } from "@/src/core";

export const dynamic = "force-dynamic";

export async function GET() {
	return Response.json({ competencies: getLearnerMemorySnapshot().competencies });
}

export async function POST(req: Request) {
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || typeof body.title !== "string" || !body.title.trim()) {
		return Response.json({ error: "title is required" }, { status: 400 });
	}
	const subject = typeof body.subject === "string" && body.subject.trim() ? body.subject.trim() : "General";
	const topic = typeof body.topic === "string" && body.topic.trim() ? body.topic.trim() : body.title.trim();

	if (typeof body.id === "string" && body.id.trim()) {
		const existing = stores.learnerStore.getCompetency(body.id.trim());
		if (!existing) return Response.json({ error: "Topic not found" }, { status: 404 });
		const updated = stores.learnerStore.upsertCompetency({
			...existing,
			subject,
			topic,
			title: body.title.trim(),
			...(typeof body.description === "string" ? { description: body.description.trim() } : {}),
			updatedAt: new Date().toISOString(),
		});
		emit("learner-memory-changed", { competencyId: updated.id });
		return Response.json({ competency: updated });
	}

	const created = ensureCompetency({
		subject,
		topic,
		title: body.title.trim(),
		...(typeof body.goalId === "string" ? { goalId: body.goalId } : {}),
	});
	emit("learner-memory-changed", { competencyId: created.id });
	return Response.json({ competency: created }, { status: 201 });
}

export async function DELETE(req: Request) {
	const url = new URL(req.url);
	let id = url.searchParams.get("id")?.trim() ?? "";
	if (!id) {
		const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
		if (body && typeof body.id === "string") id = body.id.trim();
	}
	if (!id) {
		return Response.json({ error: "id is required" }, { status: 400 });
	}
	const archived = await archiveCompetency(id);
	if (!archived) {
		return Response.json({ error: "Topic not found" }, { status: 404 });
	}
	return Response.json({ ok: true, competency: archived });
}
