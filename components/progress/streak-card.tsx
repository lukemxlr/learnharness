"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AwardIcon, FlameIcon, ShieldCheckIcon, SlidersHorizontalIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useServerEvent } from "@/components/server-events";
import {
	STUDY_STREAK_MIN_MINUTES_MAX,
	STUDY_STREAK_MIN_MINUTES_MIN,
	type StudyStreakOverview,
} from "@/src/core";
import { cn } from "@/lib/utils";

const WEEKDAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const INPUT_CLASS =
	"min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring";

export function StreakCard({ initial }: { initial?: StudyStreakOverview }) {
	const [overview, setOverview] = useState<StudyStreakOverview | undefined>(initial);
	const [editing, setEditing] = useState(false);
	const [showAllActivityMilestones, setShowAllActivityMilestones] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [savedNotice, setSavedNotice] = useState("");

	const [minMinutes, setMinMinutes] = useState("1");
	const [daysPerWeek, setDaysPerWeek] = useState("");
	const [restWeekdays, setRestWeekdays] = useState<number[]>([]);
	const [includeExternal, setIncludeExternal] = useState(true);
	const [requireDailyGoal, setRequireDailyGoal] = useState(false);
	const [celebrationsEnabled, setCelebrationsEnabled] = useState(true);
	const [animationsEnabled, setAnimationsEnabled] = useState(true);

	const hydrateDraft = useCallback((data: StudyStreakOverview) => {
		setMinMinutes(String(data.state.rules.minMinutesPerDay));
		setDaysPerWeek(data.state.rules.targetDaysPerWeek === null ? "" : String(data.state.rules.targetDaysPerWeek));
		setRestWeekdays(data.state.rules.restWeekdays);
		setIncludeExternal(data.state.rules.includeExternalTime);
		setRequireDailyGoal(data.state.rules.requireDailyGoal);
		setCelebrationsEnabled(data.state.rules.celebrationsEnabled);
		setAnimationsEnabled(data.state.rules.animationsEnabled);
	}, []);

	const reload = useCallback(async () => {
		try {
			const res = await fetch("/api/learner/streak", { cache: "no-store" });
			if (!res.ok) return;
			const data = (await res.json()) as StudyStreakOverview;
			setOverview(data);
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

	function toggleEditor() {
		if (!editing && overview) {
			hydrateDraft(overview);
			setError("");
			setSavedNotice("");
		}
		setEditing((v) => !v);
	}

	async function saveRules() {
		const parsedMin = Number(minMinutes);
		if (
			!Number.isInteger(parsedMin) ||
			parsedMin < STUDY_STREAK_MIN_MINUTES_MIN ||
			parsedMin > STUDY_STREAK_MIN_MINUTES_MAX
		) {
			setError(
				`Minimum time must be a whole number from ${STUDY_STREAK_MIN_MINUTES_MIN} to ${STUDY_STREAK_MIN_MINUTES_MAX} minutes.`,
			);
			return;
		}
		const trimmedDays = daysPerWeek.trim();
		let parsedDays: number | null = null;
		if (trimmedDays !== "") {
			const n = Number(trimmedDays);
			if (!Number.isInteger(n) || n < 1 || n > 7) {
				setError("Study days per week must be a whole number between 1 and 7, or blank.");
				return;
			}
			parsedDays = n;
		}

		setBusy(true);
		setError("");
		setSavedNotice("");
		try {
			const res = await fetch("/api/learner/streak", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					action: "update_rules",
					rules: {
						minMinutesPerDay: parsedMin,
						targetDaysPerWeek: parsedDays,
						restWeekdays,
						includeExternalTime: includeExternal,
						requireDailyGoal,
						celebrationsEnabled,
						animationsEnabled,
					},
				}),
			});
			const data = (await res.json().catch(() => ({}))) as StudyStreakOverview & { error?: string };
			if (!res.ok) throw new Error(data.error || "Could not save streak settings.");
			setOverview(data);
			setEditing(false);
			setSavedNotice("Streak settings updated.");
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not save streak settings.");
		} finally {
			setBusy(false);
		}
	}

	if (!overview) return null;

	const { streak, state, milestones } = overview;
	const { rules } = state;
	const allActivityMilestones = milestones.filter((m) => m.isActivityOnly);
	const featuredActivityMilestones = (() => {
		const picked: typeof allActivityMilestones = [];
		const seen = new Set<string>();
		const add = (m?: (typeof allActivityMilestones)[number]) => {
			if (!m || seen.has(m.id)) return;
			seen.add(m.id);
			picked.push(m);
		};
		// Pick across all activity milestone types (streak, active days incl. 100d, total hours, subject hours incl. 50h, custom)
		const pickNextOrLast = (metric: string) => {
			const group = allActivityMilestones.filter((m) => !m.isCustom && m.metric === metric);
			return group.find((m) => !m.achieved) ?? group.at(-1);
		};
		add(pickNextOrLast("streak_days"));
		add(pickNextOrLast("active_days"));
		add(allActivityMilestones.find((m) => m.id === "active_days:100"));
		add(pickNextOrLast("total_hours"));
		for (const m of allActivityMilestones.filter((x) => !x.isCustom && x.metric === "subject_hours")) {
			add(m);
		}
		for (const m of allActivityMilestones.filter((x) => x.isCustom)) {
			add(m);
		}
		return picked;
	})();
	const activityMilestones = showAllActivityMilestones ? allActivityMilestones : featuredActivityMilestones;

	const ruleChips: string[] = [
		`Min ${rules.minMinutesPerDay} min/day`,
		rules.includeExternalTime ? "External time counts" : "LearnHarness time only",
		rules.requireDailyGoal ? "Daily goal required" : "Missed daily goal keeps streak",
	];
	if (rules.targetDaysPerWeek !== null) {
		ruleChips.push(`${rules.targetDaysPerWeek} days/week rhythm`);
	}
	if (rules.restWeekdays.length > 0) {
		ruleChips.push(`Rest: ${rules.restWeekdays.map((d) => WEEKDAY_LABELS[d]).join(", ")}`);
	}

	return (
		<section
			id="streak"
			data-testid="activity-streak-card"
			className="space-y-4 rounded-xl border border-border bg-card/70 p-5"
		>
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="space-y-1">
					<div className="flex items-center gap-2">
						<FlameIcon className="size-4 text-primary" aria-hidden="true" />
						<h2 className="text-base font-semibold text-foreground">Personal study streak</h2>
					</div>
					<div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
						<p data-testid="streak-current-value" className="text-2xl font-semibold text-foreground">
							{streak.currentStreak} {streak.currentStreak === 1 ? "day" : "days"}
						</p>
						<p data-testid="streak-best-value" className="text-sm text-muted-foreground">
							Personal best: {streak.bestStreak} {streak.bestStreak === 1 ? "day" : "days"}
						</p>
						<p data-testid="streak-today-status" className="text-xs text-muted-foreground">
							{streak.todayStatus === "qualified" ? (
								"Active today"
							) : streak.todayStatus === "protected" ? (
								<span className="inline-flex items-center gap-1 text-foreground">
									<ShieldCheckIcon className="size-3.5 text-primary" aria-hidden="true" />
									<span>{streak.todayProtectionLabel ?? "Protected today"}</span>
								</span>
							) : (
								"Today is still open"
							)}
						</p>
					</div>
					<p className="text-xs text-muted-foreground">{ruleChips.join(" · ")}</p>
				</div>
				<div className="flex flex-wrap items-center gap-2">
					<Button
						type="button"
						variant="outline"
						size="sm"
						data-testid="streak-settings-toggle"
						onClick={toggleEditor}
						className="min-h-11 gap-1.5"
					>
						<SlidersHorizontalIcon className="size-3.5" aria-hidden="true" />
						<span>{editing ? "Close settings" : "Streak settings"}</span>
					</Button>
					<Button asChild type="button" variant="ghost" size="sm" className="min-h-11 gap-1.5">
						<Link prefetch={false} href="/progress#achievements">
							<AwardIcon className="size-3.5" aria-hidden="true" />
							<span>Achievements</span>
						</Link>
					</Button>
				</div>
			</div>

			{savedNotice && (
				<p role="status" className="text-xs text-foreground">
					{savedNotice}
				</p>
			)}

			{streak.recentDays.length > 0 && (
				<div className="space-y-1.5">
					<p className="text-xs text-muted-foreground">Last 14 days</p>
					<div className="flex flex-wrap gap-1.5" aria-label="Last 14 days streak rhythm">
						{streak.recentDays.map((day) => {
							const label =
								day.status === "qualified"
									? `${day.date}: Active (${day.effectiveMinutes} min)`
									: day.status === "protected"
										? `${day.date}: ${day.protectionLabel ?? "Protected"}`
										: day.status === "open"
											? `${day.date}: Today (open)`
											: `${day.date}: No study logged`;
							return (
								<span
									key={day.date}
									title={label}
									aria-label={label}
									className={cn(
										"inline-flex h-6 min-w-6 items-center justify-center rounded-md border px-1.5 text-[11px]",
										day.status === "qualified" && "border-primary/40 bg-primary/15 text-foreground font-medium",
										day.status === "protected" && "border-border bg-accent/60 text-muted-foreground",
										day.status === "open" && "border-dashed border-primary/40 bg-background text-muted-foreground",
										day.status === "missed" && "border-border/60 bg-background text-muted-foreground/60",
									)}
								>
									{day.date.slice(8)}
								</span>
							);
						})}
					</div>
				</div>
			)}

			{editing && (
				<div
					data-testid="streak-settings-form"
					className="space-y-3 rounded-xl border border-border bg-background/80 p-4 text-xs"
				>
					{error && (
						<p role="alert" className="text-destructive">
							{error}
						</p>
					)}
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
						<label className="space-y-1">
							<span className="font-medium">Minimum learning time per day (minutes)</span>
							<input
								type="number"
								min={STUDY_STREAK_MIN_MINUTES_MIN}
								max={STUDY_STREAK_MIN_MINUTES_MAX}
								data-testid="streak-min-minutes-input"
								className={INPUT_CLASS}
								value={minMinutes}
								onChange={(e) => setMinMinutes(e.target.value)}
							/>
						</label>
						<label className="space-y-1">
							<span className="font-medium">Flexible study days per week (optional, 1–7)</span>
							<input
								type="number"
								min={1}
								max={7}
								data-testid="streak-days-per-week-input"
								className={INPUT_CLASS}
								placeholder="Every non-rest day"
								value={daysPerWeek}
								onChange={(e) => setDaysPerWeek(e.target.value)}
							/>
						</label>
					</div>

					<fieldset className="space-y-1.5">
						<legend className="font-medium">Planned rest weekdays (never break your streak)</legend>
						<div className="flex flex-wrap gap-2">
							{WEEKDAY_LABELS.map((label, idx) => {
								const checked = restWeekdays.includes(idx);
								return (
									<label key={label} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-border px-2.5">
										<input
											type="checkbox"
											data-testid={`streak-rest-day-${idx}`}
											checked={checked}
											onChange={(e) =>
												setRestWeekdays((prev) =>
													e.target.checked ? [...prev, idx].sort((a, b) => a - b) : prev.filter((d) => d !== idx),
												)
											}
										/>
										<span>{label}</span>
									</label>
								);
							})}
						</div>
					</fieldset>

					<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
						<label className="flex min-h-11 items-center gap-2">
							<input
								type="checkbox"
								data-testid="streak-include-external"
								checked={includeExternal}
								onChange={(e) => setIncludeExternal(e.target.checked)}
							/>
							<span>Count external learning time toward streak</span>
						</label>
						<label className="flex min-h-11 items-center gap-2">
							<input
								type="checkbox"
								data-testid="streak-require-daily-goal"
								checked={requireDailyGoal}
								onChange={(e) => setRequireDailyGoal(e.target.checked)}
							/>
							<span>Require reaching the daily goal (off by default)</span>
						</label>
						<label className="flex min-h-11 items-center gap-2">
							<input
								type="checkbox"
								data-testid="streak-celebrations-enabled"
								checked={celebrationsEnabled}
								onChange={(e) => setCelebrationsEnabled(e.target.checked)}
							/>
							<span>Show subtle congratulations for new milestones</span>
						</label>
						<label className="flex min-h-11 items-center gap-2">
							<input
								type="checkbox"
								data-testid="streak-animations-enabled"
								checked={animationsEnabled}
								onChange={(e) => setAnimationsEnabled(e.target.checked)}
							/>
							<span>Enable gentle milestone animation (respects reduced motion)</span>
						</label>
					</div>

					<p className="text-muted-foreground">
						Vacations and planned pauses in{" "}
						<Link prefetch={false} href="/profile#study-modes" className="underline underline-offset-4">
							Study modes
						</Link>{" "}
						automatically protect your streak.
					</p>

					<div className="flex flex-wrap gap-2">
						<Button
							type="button"
							size="sm"
							disabled={busy}
							data-testid="streak-settings-save"
							onClick={() => void saveRules()}
							className="min-h-11"
						>
							{busy ? "Saving…" : "Save streak settings"}
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							disabled={busy}
							onClick={() => setEditing(false)}
							className="min-h-11"
						>
							Cancel
						</Button>
					</div>
				</div>
			)}

			{activityMilestones.length > 0 && (
				<div data-testid="activity-milestones-section" className="space-y-2 border-t border-border/60 pt-3">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<p className="text-xs font-medium text-foreground">Activity milestones</p>
						<div className="flex items-center gap-2">
							<span className="text-[11px] text-muted-foreground">
								Time & regularity only · separate from mastery
							</span>
							{allActivityMilestones.length > featuredActivityMilestones.length && (
								<Button
									type="button"
									variant="ghost"
									size="xs"
									data-testid="activity-milestones-toggle-all"
									onClick={() => setShowAllActivityMilestones((v) => !v)}
									className="min-h-11 text-xs"
								>
									{showAllActivityMilestones
										? "Show highlights"
										: `Show all (${allActivityMilestones.length})`}
								</Button>
							)}
						</div>
					</div>
					<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
						{activityMilestones.map((m) => (
							<div
								key={m.id}
								data-testid={`activity-milestone-${m.id}`}
								className="rounded-lg border border-border/70 bg-background/60 px-3 py-2 text-xs"
							>
								<div className="flex items-center justify-between gap-2">
									<span className="font-medium text-foreground">{m.title}</span>
									<span className="text-muted-foreground">
										{m.achieved ? "Reached" : `${m.remaining} ${m.unit} left`}
									</span>
								</div>
								<div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-muted">
									<div className="h-full rounded-full bg-primary/70" style={{ width: `${m.progressPct}%` }} />
								</div>
							</div>
						))}
					</div>
				</div>
			)}
		</section>
	);
}
