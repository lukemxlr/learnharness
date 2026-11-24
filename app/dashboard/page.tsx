import { DashboardPage } from "@/components/dashboard/dashboard-page";
import { getDashboardSnapshot } from "@/src/server";
import { requirePageAuth } from "../_lib/auth.ts";

export const dynamic = "force-dynamic";

export default async function DedicatedDashboardPage() {
	await requirePageAuth("/dashboard");
	const initialSnapshot = getDashboardSnapshot();
	return <DashboardPage initialSnapshot={initialSnapshot} />;
}
