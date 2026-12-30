import { DashboardPage } from "@/components/dashboard/dashboard-page";
import { Home } from "@/components/home";
import { getDashboardSnapshot, getPersonalProfile, readSettingsRecord } from "@/src/server";
import { resolveSettings, slotsConfigured } from "@/src/core";
import { requirePageAuth } from "./_lib/auth.ts";

// Dynamic: re-reads startPage and configured state per navigation.
export const dynamic = "force-dynamic";

export default async function HomePage() {
	await requirePageAuth("/");
	const record = readSettingsRecord();
	const effective = resolveSettings(record ?? null);
	if (effective.general.startPage === "graph") {
		return (
			<Home initialConfigured={slotsConfigured(record?.models)} rendering={effective.graph.rendering} />
		);
	}
	const initialSnapshot = getDashboardSnapshot();
	const initialProfile = getPersonalProfile();
	return (
		<DashboardPage
			initialSnapshot={initialSnapshot}
			initialConfigured={slotsConfigured(record?.models)}
			initialProfile={initialProfile}
		/>
	);
}
