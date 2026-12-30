import { DashboardPage } from "@/components/dashboard/dashboard-page";
import { getDashboardSnapshot, getPersonalProfile, readSettingsRecord } from "@/src/server";
import { slotsConfigured } from "@/src/core";
import { requirePageAuth } from "../_lib/auth.ts";

export const dynamic = "force-dynamic";

export default async function DedicatedDashboardPage() {
	await requirePageAuth("/dashboard");
	const initialSnapshot = getDashboardSnapshot();
	const initialProfile = getPersonalProfile();
	return (
		<DashboardPage
			initialSnapshot={initialSnapshot}
			initialConfigured={slotsConfigured(readSettingsRecord()?.models)}
			initialProfile={initialProfile}
		/>
	);
}
