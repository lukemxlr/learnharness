"use client";

import { useCallback, useEffect, useState } from "react";
import {
	AwardIcon,
	BookOpenCheckIcon,
	CheckCircle2Icon,
	ClockIcon,
	FlameIcon,
	GraduationCapIcon,
	PlusIcon,
	SparklesIcon,
	Trash2Icon,
	TrendingUpIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { useServerEvent } from "@/components/server-events";
import {
	ACHIEVEMENT_CATEGORIES,
	ACHIEVEMENT_CATEGORY_LABELS,
	CUSTOM_MILESTONE_METRIC_LABELS,
	CUSTOM_MILESTONE_METRICS,
	type AchievementCategory,
	type CustomMilestoneMetric,
	type StudyStreakOverview,
} from "@/src/core";

const INPUT_CLASS =
	"min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring";

function CategoryIcon({ category }: { category: AchievementCategory }) {
	switch (category) {
		case "regularity":
			return <FlameIcon className="size-4 text-primary" aria-hidden="true" />;
		case "endurance":
			return <ClockIcon className="size-4 text-primary" aria-hidden="true" />;
		case "subject_knowledge":
			return <BookOpenCheckIcon className="size-4 text-primary" aria-hidden="true" />;
		case "improvement":
			return <TrendingUpIcon className="size-4 text-primary" aria-hidden="true" />;
		case "independence":
			return <SparklesIcon className="size-4 text-primary" aria-hidden="true" />;
		case "exam_prep":
			return <GraduationCapIcon className="size-4 text-primary" aria-hidden="true" />;
	}
}

export function AchievementsCollection({ initial }: { initial?: StudyStreakOverview }) {
	const [overview, setOverview] = useState<StudyStreakOverview | undefined>(initial);
	const [adding, setAdding] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");

	const [title, setTitle] = useState("");
	const [category, setCategory] = useState<AchievementCategory>("endurance");
	const [metric, setMetric] = useState<CustomMilestoneMetric>("active_days");
	const [target, setTarget] = useState("30");
	const [subject, setSubject] = useState("");

	const reload = useCallback(async () => {
		try {
			const res = await fetch("/api/learner/streak", { cache: "no-store" });
			if (!res.ok) return;
			setOverview((await res.json()) as StudyStreakOverview);
		} catch {
			// keep existing overview
		}
	}, []);

	useEffect(() => {
		if (initial) {
			setOverview(initial);
			return;
		}
		void reload();
	}, [initial, reload]);

	useServerEvent("daily-goal-changed", () => void reload());

	async function addCustomMilestone() {
		const trimmedTitle = title.trim();
		if (!trimmedTitle || !/[\p{L}\p{N}]/u.test(trimmedTitle)) {
			setError("Enter a valid milestone title.");
			return;
		}
		const parsedTarget = Number(target);
		if (!Number.isInteger(parsedTarget) || parsedTarget < 1) {
			setError("Target must be a positive whole number.");
			return;
		}
		const trimmedSubject = subject.trim();
		if (metric === "subject_hours" && (!trimmedSubject || !/[\p{L}\p{N}]/u.test(trimmedSubject))) {
			setError("Enter a valid subject name for subject-hour milestones.");
			return;
		}

		setBusy(true);
		setError("");
		setNotice("");
		try {
			const body: Record<string, unknown> = {
				action: "add_custom_milestone",
				title: trimmedTitle,
				category,
				metric,
				target: parsedTarget,
				...(metric === "subject_hours" ? { subject: trimmedSubject } : {}),
			};
			const res = await fetch("/api/learner/streak", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			const data = (await res.json().catch(() => ({}))) as StudyStreakOverview & { error?: string };
			if (!res.ok) throw new Error(data.error || "Could not add personal milestone.");
			setOverview(data);
			setTitle("");
			setSubject("");
			setAdding(false);
			setNotice("Personal milestone added.");
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not add personal milestone.");
		} finally {
			setBusy(false);
		}
	}

	async function deleteCustomMilestone(id: string) {
		setBusy(true);
		setError("");
		setNotice("");
		try {
			const res = await fetch("/api/learner/streak", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "delete_custom_milestone", id }),
			});
			const data = (await res.json().catch(() => ({}))) as StudyStreakOverview & { error?: string };
			if (!res.ok) throw new Error(data.error || "Could not delete personal milestone.");
			setOverview(data);
			setNotice("Personal milestone removed.");
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not delete personal milestone.");
		} finally {
			setBusy(false);
		}
	}

	if (!overview) return null;

	const reachedCount = overview.milestones.filter((m) => m.achieved).length;

	return (
		<section id="achievements" data-testid="achievements-collection" className="space-y-4">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="space-y-1">
					<div className="flex items-center gap-2">
						<AwardIcon className="size-5 text-primary" aria-hidden="true" />
						<h2 className="text-xl font-semibold text-foreground">Personal achievements</h2>
					</div>
					<p className="text-xs text-muted-foreground">
						{reachedCount} of {overview.milestones.length} milestones reached · Activity milestones recognize
						consistency and time invested and never change subject mastery percentages.
					</p>
				</div>
				<Button
					type="button"
					variant="outline"
					size="sm"
					data-testid="custom-milestone-add-toggle"
					onClick={() => {
						setAdding((v) => !v);
						setError("");
						setNotice("");
					}}
					className="min-h-11 gap-1.5"
				>
					<PlusIcon className="size-3.5" aria-hidden="true" />
					<span>{adding ? "Close form" : "Add personal milestone"}</span>
				</Button>
			</div>

			{error && (
				<p role="alert" className="text-sm text-destructive">
					{error}
				</p>
			)}
			{notice && (
				<p role="status" className="text-xs text-foreground">
					{notice}
				</p>
			)}

			{adding && (
				<div
					data-testid="custom-milestone-form"
					className="space-y-3 rounded-xl border border-border bg-card/70 p-4 text-xs"
				>
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
						<label className="space-y-1">
							<span className="font-medium">Milestone title</span>
							<input
								type="text"
								maxLength={80}
								data-testid="custom-milestone-title-input"
								className={INPUT_CLASS}
								placeholder="e.g., 50 hours of Mathematics"
								value={title}
								onChange={(e) => setTitle(e.target.value)}
							/>
						</label>
						<label className="space-y-1">
							<span className="font-medium">Category</span>
							<select
								data-testid="custom-milestone-category-select"
								className={INPUT_CLASS}
								value={category}
								onChange={(e) => setCategory(e.target.value as AchievementCategory)}
							>
								{ACHIEVEMENT_CATEGORIES.map((cat) => (
									<option key={cat} value={cat}>
										{ACHIEVEMENT_CATEGORY_LABELS[cat]}
									</option>
								))}
							</select>
						</label>
						<label className="space-y-1">
							<span className="font-medium">What to track</span>
							<select
								data-testid="custom-milestone-metric-select"
								className={INPUT_CLASS}
								value={metric}
								onChange={(e) => setMetric(e.target.value as CustomMilestoneMetric)}
							>
								{CUSTOM_MILESTONE_METRICS.map((m) => (
									<option key={m} value={m}>
										{CUSTOM_MILESTONE_METRIC_LABELS[m]}
									</option>
								))}
							</select>
						</label>
						<label className="space-y-1">
							<span className="font-medium">Target</span>
							<input
								type="number"
								min={1}
								data-testid="custom-milestone-target-input"
								className={INPUT_CLASS}
								value={target}
								onChange={(e) => setTarget(e.target.value)}
							/>
						</label>
						{metric === "subject_hours" && (
							<label className="space-y-1 sm:col-span-2">
								<span className="font-medium">Subject</span>
								<input
									type="text"
									maxLength={120}
									data-testid="custom-milestone-subject-input"
									className={INPUT_CLASS}
									placeholder="e.g., Mathematics"
									value={subject}
									onChange={(e) => setSubject(e.target.value)}
								/>
							</label>
						)}
					</div>
					<div className="flex flex-wrap gap-2">
						<Button
							type="button"
							size="sm"
							disabled={busy}
							data-testid="custom-milestone-save"
							onClick={() => void addCustomMilestone()}
							className="min-h-11"
						>
							{busy ? "Saving…" : "Save milestone"}
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							disabled={busy}
							onClick={() => setAdding(false)}
							className="min-h-11"
						>
							Cancel
						</Button>
					</div>
				</div>
			)}

			<div className="grid grid-cols-1 gap-4 md:grid-cols-2">
				{ACHIEVEMENT_CATEGORIES.map((cat) => {
					const items = overview.milestones.filter((m) => m.category === cat);
					return (
						<article
							key={cat}
							data-testid={`achievement-category-${cat}`}
							className="space-y-3 rounded-xl border border-border bg-card/60 p-4"
						>
							<div className="flex items-center gap-2">
								<CategoryIcon category={cat} />
								<h3 className="text-sm font-semibold text-foreground">{ACHIEVEMENT_CATEGORY_LABELS[cat]}</h3>
							</div>
							{items.length === 0 ? (
								<p className="text-xs text-muted-foreground">No milestones in this category yet.</p>
							) : (
								<ul className="space-y-2.5">
									{items.map((item) => (
										<li
											key={item.id}
											data-testid={`achievement-item-${item.id}`}
											className="space-y-1.5 rounded-lg border border-border/60 bg-background/70 p-3 text-xs"
										>
											<div className="flex items-start justify-between gap-2">
												<div className="min-w-0 space-y-0.5">
													<p className="flex items-center gap-1.5 font-medium text-foreground">
														{item.achieved && (
															<CheckCircle2Icon className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
														)}
														<span>{item.title}</span>
														{item.isCustom && (
															<span className="rounded bg-accent px-1.5 py-0.5 text-[10px] font-normal text-muted-foreground">
																Personal
															</span>
														)}
													</p>
													<p className="text-muted-foreground">{item.description}</p>
												</div>
												{item.isCustom && (
													<Button
														type="button"
														variant="ghost"
														size="xs"
														disabled={busy}
														data-testid={`delete-custom-milestone-${item.id}`}
														aria-label={`Remove ${item.title}`}
														onClick={() => void deleteCustomMilestone(item.id)}
														className="min-h-11 min-w-11 shrink-0 text-muted-foreground hover:text-destructive"
													>
														<Trash2Icon className="size-3.5" aria-hidden="true" />
													</Button>
												)}
											</div>
											<div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
												<span>
													{item.current} / {item.target} {item.unit}
												</span>
												<span>
													{item.achieved ? "Reached" : `${item.remaining} ${item.unit} remaining`}
												</span>
											</div>
											<div className="h-1.5 overflow-hidden rounded-full bg-muted">
												<div
													className="h-full rounded-full bg-primary/75"
													style={{ width: `${item.progressPct}%` }}
												/>
											</div>
										</li>
									))}
								</ul>
							)}
						</article>
					);
				})}
			</div>
		</section>
	);
}
