import { ProgressNav } from "@/components/progress-nav";
import { JournalReviewsPage } from "@/components/progress/journal-reviews-page";
import { getJournalReviewsOverview } from "@/src/server";

export const dynamic = "force-dynamic";

export default async function ProgressJournalRoute({
	searchParams,
}: {
	searchParams: Promise<{ review?: string }>;
}) {
	const params = await searchParams;
	const overview = getJournalReviewsOverview();
	return (
		<>
			<ProgressNav page="journal" />
			<JournalReviewsPage initial={overview} initialReviewId={params.review} />
		</>
	);
}
