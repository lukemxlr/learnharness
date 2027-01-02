import { ProgressNav } from "@/components/progress-nav";
import { ReportsPage } from "@/components/progress/reports-page";
import { getProgressReportsOverview } from "@/src/server";

export const dynamic = "force-dynamic";

export default function ProgressReportsRoute() {
	const overview = getProgressReportsOverview();
	return (
		<>
			<ProgressNav page="reports" />
			<ReportsPage initial={overview} />
		</>
	);
}
