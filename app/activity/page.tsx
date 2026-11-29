import { ActivityInsightsPage } from "@/components/activity/activity-insights-page";
import { getActivityInsights } from "@/src/server";
import { requirePageAuth } from "../_lib/auth.ts";

export const dynamic = "force-dynamic";

export default async function ActivityPage() {
	await requirePageAuth("/activity");
	const initialInsights = getActivityInsights({ rangeDays: 365 });
	return <ActivityInsightsPage initialInsights={initialInsights} />;
}
