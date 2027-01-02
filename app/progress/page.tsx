import Link from "next/link";
import { ProgressNav } from "@/components/progress-nav";
import { EvidenceLink } from "@/components/evidence-link";
import { CelebrationBanner } from "@/components/dashboard/celebration-banner";
import { AchievementsCollection } from "@/components/progress/achievements-collection";
import { getStudyRecommendations, getStudyStreakOverview, mixedReviewPool, getProgressActivity, stores, effectiveSettings } from "@/src/server";
import { ReviewList } from "@/components/mixed-review";
import { milestoneProgress, isIndependentRecallProof, isIndependentUnassistedProof } from "@/src/core";
import { Milestones } from "@/components/milestones";

export default function Overview() {
	const {summary, heatmapDays} = getProgressActivity({rangeDays: 7});
	const streakOverview = getStudyStreakOverview();
	const study=getStudyRecommendations(new Date());
	const {evidence, watchpoints, canonicalCompetencyIds} = study.memory;
	const canonical = new Map(Object.entries(canonicalCompetencyIds ?? {}));
	const history = [...evidence].sort((a,b) => b.at.localeCompare(a.at));
	const proofs = history.filter(e => isIndependentUnassistedProof(e) || isIndependentRecallProof(e));
	return <>
		<ProgressNav page="overview" />
		<CelebrationBanner initial={streakOverview} />
		<section className="study-focus space-y-4 rounded-xl p-6">
			<h2 className="text-xl font-semibold">Last 7 days</h2>
			<div className="grid gap-3 sm:grid-cols-4">
				<Link href="/activity">{summary.totalMinutes} min of learning</Link>
				<Link href="/activity">{summary.activeDays} active days</Link>
				<span>{heatmapDays.filter(d => d.time?.goalReached).length} daily goals reached</span>
				<Link href="/activity#streak">
					Streak: {streakOverview.streak.currentStreak}d (best {streakOverview.streak.bestStreak}d)
				</Link>
			</div>
		</section>
		<ReviewList pool={mixedReviewPool(study)}/>
		<AchievementsCollection initial={streakOverview} />
		<section className="space-y-3">
			<h2 className="text-xl font-semibold">Weighted milestones</h2>
			{stores.goalsStore.listGoals().map(goal => <Milestones key={goal.id + goal.updatedAt} id={goal.id} title={goal.title}
				readOnly={goal.status === "archived"} topics={goal.nodes.map(({id,title})=>({id,title}))}
				recalculated={goal.milestoneHistory?.at(-1)?.at} progress={milestoneProgress(goal,evidence,effectiveSettings().learner,canonical)} />)}
			<Link className="inline-flex min-h-11 items-center underline" href="/exams">Manage learning goals</Link>
		</section>
		<Link href="/progress/errors" className="block rounded-xl border p-4">{watchpoints.filter(w=>w.status === "active").length} active weak spots →</Link>
		{[{title:"Independent successes", entries: proofs}, {title:"Assessment changes", entries:history.filter(e => e.adjustments.length)}].map(({title, entries}) =>
			<section key={title}>
				<h2 className="text-lg font-semibold">{title} · All time</h2>
				{!entries.length && <p className="text-muted-foreground">No records yet.</p>}
				<ul className="divide-y">{entries.map(e => <li key={e.id}>
					<EvidenceLink id={e.id}>{e.subject} · {e.topic} · {e.at.slice(0,10)} · {title === "Assessment changes" ? e.adjustments.at(-1)?.action : isIndependentRecallProof(e) ? "Recall" : "Application"}</EvidenceLink>
				</li>)}</ul>
			</section>)}
	</>;
}
