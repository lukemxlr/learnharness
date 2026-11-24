import { Home } from "@/components/home";
import { readSettingsRecord } from "@/src/server";
import { resolveSettings, slotsConfigured } from "@/src/core";
import { requirePageAuth } from "../_lib/auth.ts";

export const dynamic = "force-dynamic";

export default async function GraphPage() {
	await requirePageAuth("/graph");
	const record = readSettingsRecord();
	const rendering = resolveSettings(record ?? null).graph.rendering;
	return (
		<Home initialConfigured={slotsConfigured(record?.models)} rendering={rendering} />
	);
}
