import { setMaterialOverride } from "@/src/server";
import { isMaterialWorth, MATERIAL_OVERRIDE_NOTE_MAX } from "@/src/core";

export const dynamic = "force-dynamic";

/**
 * Rate one plan file for this goal: `{ sourceId, worth, note? }`, or
 * `{ sourceId, worth: null }` to return to the computed rating.
 * Ratings change planning only; files are never deleted.
 */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
	const { id } = await params;
	const body = (await req.json().catch(() => null)) as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ error: "Invalid JSON body" }, { status: 400 });
	}
	const { sourceId, worth, note } = body;
	if (typeof sourceId !== "string" || !sourceId.trim() || sourceId.length > 300) {
		return Response.json({ error: "sourceId is required" }, { status: 400 });
	}
	if (worth !== null && !isMaterialWorth(worth)) {
		return Response.json({ error: "worth must be essential, complementary, on_demand, redundant, discarded or null" }, { status: 400 });
	}
	if (note !== undefined && note !== null && (typeof note !== "string" || note.length > MATERIAL_OVERRIDE_NOTE_MAX)) {
		return Response.json({ error: `note must be text of at most ${MATERIAL_OVERRIDE_NOTE_MAX} characters` }, { status: 400 });
	}
	try {
		const goal = setMaterialOverride(id, sourceId, worth === null
			? null
			: { worth, ...(typeof note === "string" ? { note } : {}) });
		if (!goal) return Response.json({ error: "Goal not found" }, { status: 404 });
		return Response.json({ materialOverrides: goal.materialOverrides ?? {} }, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		return Response.json({ error: err instanceof Error ? err.message : "Could not save the rating" }, { status: 400 });
	}
}
