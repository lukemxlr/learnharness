"use client";

import { useEffect, useState } from "react";
import { CalendarIcon, PlusIcon, RotateCcwIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
	EXPLANATION_DEPTH_LABELS,
	EXPLANATION_DEPTHS,
	HINT_STYLE_LABELS,
	HINT_STYLES,
	PERSONAL_PROFILE_DAILY_GOAL_MAX,
	PERSONAL_PROFILE_DAILY_GOAL_MIN,
	reviewTypes,
	type ExplanationDepth,
	type HintStyle,
	type ReviewType,
	type StudyMode,
	type StudyModeDailyGoalSetting,
	type StudyModeMockExamSetting,
	type StudyModeNewTopicsSetting,
	type StudyModeReminderSetting,
	type StudyModeReviewIntensity,
	type StudyModesOverview,
} from "@/src/core";

const INPUT_CLASS =
	"min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring";

const WEEKDAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;

function parseSubjectsStrict(raw: string): { ok: true; subjects: string[] } | { ok: false; error: string } {
	const trimmed = raw.trim();
	if (!trimmed) return { ok: true, subjects: [] };
	const parts = raw.split(",").map((s) => s.trim());
	const valid: string[] = [];
	const seen = new Set<string>();
	for (const part of parts) {
		if (!part) continue;
		if (!/[\p{L}\p{N}]/u.test(part)) {
			return { ok: false, error: "Enter valid priority subject names (letters or numbers)." };
		}
		if (!seen.has(part.toLowerCase())) {
			seen.add(part.toLowerCase());
			valid.push(part);
		}
	}
	if (valid.length === 0) {
		return { ok: false, error: "Enter valid priority subject names (letters or numbers)." };
	}
	return { ok: true, subjects: valid };
}

function summarizeMode(mode: StudyMode): string {
	const parts: string[] = [];
	if (mode.dailyGoalMode === "paused") parts.push("Daily goal paused");
	else if (mode.dailyGoalMode === "custom" && mode.dailyGoalMinutes) parts.push(`${mode.dailyGoalMinutes} min/day`);
	else parts.push("Normal daily goal");
	if (mode.pauseStreak) parts.push("Streak protected");
	parts.push(`Reviews: ${mode.reviews}`);
	parts.push(`New topics: ${mode.newTopics}`);
	parts.push(`Mock exams: ${mode.mockExams}`);
	if (mode.reminders !== "normal") parts.push(`Reminders: ${mode.reminders}`);
	if (mode.reviewTypes && mode.reviewTypes.length > 0) parts.push(`Review types: ${mode.reviewTypes.join(", ")}`);
	if (mode.prioritySubjects.length > 0) parts.push(`Priority: ${mode.prioritySubjects.join(", ")}`);
	return parts.join(" · ");
}

export function StudyModesSection({ initial }: { initial?: StudyModesOverview }) {
	const [overview, setOverview] = useState<StudyModesOverview | undefined>(initial);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [status, setStatus] = useState("");

	// Schedule form state
	const [schedulingModeId, setSchedulingModeId] = useState<string | null>(null);
	const [schedKind, setSchedKind] = useState<"range" | "weekly">("range");
	const [schedStart, setSchedStart] = useState(initial?.today ?? "");
	const [schedEnd, setSchedEnd] = useState(initial?.today ?? "");
	const [schedWeekdays, setSchedWeekdays] = useState<number[]>([5, 6]);
	const [schedExceptions, setSchedExceptions] = useState("");

	// Custom mode form state
	const [addingCustom, setAddingCustom] = useState(false);
	const [editingModeId, setEditingModeId] = useState<string | null>(null);
	const [modeName, setModeName] = useState("");
	const [dailyGoalMode, setDailyGoalMode] = useState<StudyModeDailyGoalSetting>("inherit");
	const [dailyGoalMinutes, setDailyGoalMinutes] = useState("30");
	const [pauseStreak, setPauseStreak] = useState(false);
	const [reviews, setReviews] = useState<StudyModeReviewIntensity>("normal");
	const [newTopics, setNewTopics] = useState<StudyModeNewTopicsSetting>("normal");
	const [reminders, setReminders] = useState<StudyModeReminderSetting>("normal");
	const [mockExams, setMockExams] = useState<StudyModeMockExamSetting>("normal");
	const [prioritySubjects, setPrioritySubjects] = useState("");
	const [selectedReviewTypes, setSelectedReviewTypes] = useState<ReviewType[]>([...reviewTypes]);
	const [tempDepth, setTempDepth] = useState<ExplanationDepth | "">("");
	const [tempHints, setTempHints] = useState<HintStyle | "">("");

	// Exception quick-add per schedule
	const [exceptionDrafts, setExceptionDrafts] = useState<Record<string, string>>({});

	useEffect(() => {
		if (initial) {
			setOverview(initial);
			return;
		}
		let cancelled = false;
		void fetch("/api/learner/study-modes", { cache: "no-store" })
			.then((r) => (r.ok ? r.json() : null))
			.then((data: StudyModesOverview | null) => {
				if (!cancelled && data) {
					setOverview(data);
					setSchedStart(data.today);
					setSchedEnd(data.today);
				}
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	}, [initial]);

	async function mutate(body: Record<string, unknown>, message: string) {
		setBusy(true);
		setError("");
		setStatus("");
		try {
			const res = await fetch("/api/learner/study-modes", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			const data = (await res.json().catch(() => ({}))) as StudyModesOverview & { error?: string };
			if (!res.ok) throw new Error(data.error || "Could not update study mode.");
			setOverview(data);
			setStatus(message);
			return true;
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not update study mode.");
			return false;
		} finally {
			setBusy(false);
		}
	}

	function openEdit(mode: StudyMode) {
		setAddingCustom(false);
		setEditingModeId(mode.id);
		setModeName(mode.name);
		setDailyGoalMode(mode.dailyGoalMode);
		setDailyGoalMinutes(String(mode.dailyGoalMinutes ?? 30));
		setPauseStreak(mode.pauseStreak);
		setReviews(mode.reviews);
		setNewTopics(mode.newTopics);
		setReminders(mode.reminders);
		setMockExams(mode.mockExams);
		setPrioritySubjects(mode.prioritySubjects.join(", "));
		setSelectedReviewTypes(mode.reviewTypes?.length ? [...mode.reviewTypes] : [...reviewTypes]);
		setTempDepth(mode.temporaryPreferences?.explanationDepth ?? "");
		setTempHints(mode.temporaryPreferences?.hintStyle ?? "");
	}

	function openAddCustom() {
		setEditingModeId(null);
		setAddingCustom(true);
		setModeName("");
		setDailyGoalMode("custom");
		setDailyGoalMinutes("20");
		setPauseStreak(false);
		setReviews("normal");
		setNewTopics("paused");
		setReminders("reduced");
		setMockExams("paused");
		setPrioritySubjects("");
		setSelectedReviewTypes([...reviewTypes]);
		setTempDepth("");
		setTempHints("");
	}

	async function handleSaveMode(existing?: StudyMode) {
		const subjectsCheck = parseSubjectsStrict(prioritySubjects);
		if (!subjectsCheck.ok) {
			setError(subjectsCheck.error);
			return;
		}
		const payload: Record<string, unknown> = {
			...(existing ? { id: existing.id, templateKind: existing.templateKind, builtin: existing.builtin } : { templateKind: "custom" }),
			name: modeName.trim(),
			dailyGoalMode,
			...(dailyGoalMode === "custom" ? { dailyGoalMinutes: Number(dailyGoalMinutes) } : {}),
			pauseStreak,
			reviews,
			newTopics,
			reminders,
			mockExams,
			prioritySubjects: subjectsCheck.subjects,
			priorityGoalIds: existing?.priorityGoalIds ?? [],
			...(selectedReviewTypes.length > 0 && selectedReviewTypes.length < reviewTypes.length
				? { reviewTypes: selectedReviewTypes }
				: {}),
			...(tempDepth || tempHints
				? {
						temporaryPreferences: {
							...(tempDepth ? { explanationDepth: tempDepth } : {}),
							...(tempHints ? { hintStyle: tempHints } : {}),
						},
					}
				: {}),
		};
		const ok = await mutate({ action: "save_mode", mode: payload }, existing ? "Study mode updated." : "Custom study mode created.");
		if (ok) {
			setAddingCustom(false);
			setEditingModeId(null);
		}
	}

	if (!overview) return null;

	const activeSchedules = overview.state.schedules.filter((s) => s.status === "active");
	const modeById = new Map(overview.state.modes.map((m) => [m.id, m]));

	const editorForm = (existing?: StudyMode) => (
		<div className="space-y-3 rounded-xl border border-border bg-background/80 p-4 text-xs" data-testid="study-mode-editor">
			<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
				<label className="space-y-1">
					<span className="font-medium">Mode name</span>
					<input
						type="text"
						maxLength={80}
						data-testid="study-mode-name-input"
						className={INPUT_CLASS}
						value={modeName}
						onChange={(e) => setModeName(e.target.value)}
						placeholder="e.g., Weekend Light, Exam Sprint"
					/>
				</label>
				<label className="space-y-1">
					<span className="font-medium">Daily goal</span>
					<select
						data-testid="study-mode-daily-goal-select"
						className={INPUT_CLASS}
						value={dailyGoalMode}
						onChange={(e) => setDailyGoalMode(e.target.value as StudyModeDailyGoalSetting)}
					>
						<option value="inherit">Use normal daily goal</option>
						<option value="paused">Pause daily goal</option>
						<option value="custom">Temporary custom minutes</option>
					</select>
				</label>
				{dailyGoalMode === "custom" && (
					<label className="space-y-1">
						<span className="font-medium">Minutes per day</span>
						<input
							type="number"
							min={PERSONAL_PROFILE_DAILY_GOAL_MIN}
							max={PERSONAL_PROFILE_DAILY_GOAL_MAX}
							data-testid="study-mode-minutes-input"
							className={INPUT_CLASS}
							value={dailyGoalMinutes}
							onChange={(e) => setDailyGoalMinutes(e.target.value)}
						/>
					</label>
				)}
				<label className="flex min-h-11 items-center gap-2 self-end">
					<input
						type="checkbox"
						checked={pauseStreak}
						onChange={(e) => setPauseStreak(e.target.checked)}
					/>
					<span>Protect study streak during this mode</span>
				</label>
				<label className="space-y-1">
					<span className="font-medium">Reviews</span>
					<select className={INPUT_CLASS} value={reviews} onChange={(e) => setReviews(e.target.value as StudyModeReviewIntensity)}>
						<option value="normal">Normal</option>
						<option value="intensive">Intensive</option>
						<option value="paused">Paused</option>
					</select>
				</label>
				<label className="space-y-1">
					<span className="font-medium">New topics</span>
					<select className={INPUT_CLASS} value={newTopics} onChange={(e) => setNewTopics(e.target.value as StudyModeNewTopicsSetting)}>
						<option value="normal">Normal</option>
						<option value="reduced">Reduced</option>
						<option value="paused">Paused</option>
					</select>
				</label>
				<label className="space-y-1">
					<span className="font-medium">Reminders</span>
					<select className={INPUT_CLASS} value={reminders} onChange={(e) => setReminders(e.target.value as StudyModeReminderSetting)}>
						<option value="normal">Normal</option>
						<option value="reduced">Reduced</option>
						<option value="off">Off</option>
					</select>
				</label>
				<label className="space-y-1">
					<span className="font-medium">Practice exams</span>
					<select className={INPUT_CLASS} value={mockExams} onChange={(e) => setMockExams(e.target.value as StudyModeMockExamSetting)}>
						<option value="normal">Normal</option>
						<option value="prioritize">Prioritize</option>
						<option value="paused">Paused</option>
					</select>
				</label>
				<label className="space-y-1 sm:col-span-2">
					<span className="font-medium">Priority subjects (optional, comma-separated)</span>
					<input
						type="text"
						className={INPUT_CLASS}
						value={prioritySubjects}
						onChange={(e) => setPrioritySubjects(e.target.value)}
						placeholder="e.g., Physics, Mathematics"
					/>
				</label>
				<div className="space-y-1 sm:col-span-2">
					<span className="font-medium">Mixed review task types</span>
					<div className="flex flex-wrap gap-3">
						{reviewTypes.map((kind) => {
							const checked = selectedReviewTypes.includes(kind);
							return (
								<label key={kind} className="inline-flex min-h-11 items-center gap-1.5">
									<input
										type="checkbox"
										checked={checked}
										onChange={(e) =>
											setSelectedReviewTypes((prev) =>
												e.target.checked ? [...prev, kind] : prev.filter((item) => item !== kind),
											)
										}
									/>
									<span>{kind}</span>
								</label>
							);
						})}
					</div>
				</div>
				<label className="space-y-1">
					<span className="font-medium">Temporary explanation depth (optional)</span>
					<select className={INPUT_CLASS} value={tempDepth} onChange={(e) => setTempDepth(e.target.value as ExplanationDepth | "")}>
						<option value="">Keep normal preference</option>
						{EXPLANATION_DEPTHS.map((d) => (
							<option key={d} value={d}>
								{EXPLANATION_DEPTH_LABELS[d]}
							</option>
						))}
					</select>
				</label>
				<label className="space-y-1">
					<span className="font-medium">Temporary hint style (optional)</span>
					<select className={INPUT_CLASS} value={tempHints} onChange={(e) => setTempHints(e.target.value as HintStyle | "")}>
						<option value="">Keep normal preference</option>
						{HINT_STYLES.map((h) => (
							<option key={h} value={h}>
								{HINT_STYLE_LABELS[h]}
							</option>
						))}
					</select>
				</label>
			</div>
			<div className="flex flex-wrap gap-2">
				<Button
					type="button"
					size="sm"
					disabled={busy || !modeName.trim()}
					data-testid="study-mode-save-btn"
					onClick={() => void handleSaveMode(existing)}
					className="min-h-11"
				>
					{existing ? "Save mode" : "Create mode"}
				</Button>
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={busy}
					onClick={() => {
						setAddingCustom(false);
						setEditingModeId(null);
					}}
					className="min-h-11"
				>
					Cancel
				</Button>
			</div>
		</div>
	);

	return (
		<section
			id="study-modes"
			data-testid="profile-study-modes"
			className="space-y-4 rounded-2xl border border-border bg-card/50 p-5"
		>
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="space-y-0.5">
					<h3 className="text-base font-semibold text-foreground">Study Modes &amp; Planned Breaks</h3>
					<p className="text-xs text-muted-foreground">
						Temporarily switch to Vacation, Exam phase, or your own recurring modes. Ending or cancelling a mode immediately
						restores your normal settings. Flashcard intervals (FSRS) and learning evidence are never modified.
					</p>
				</div>
				<Button
					type="button"
					variant="outline"
					size="sm"
					disabled={busy}
					data-testid="study-mode-add-custom"
					onClick={openAddCustom}
					className="min-h-11 gap-1.5"
				>
					<PlusIcon className="size-4" aria-hidden="true" />
					<span>New custom mode</span>
				</Button>
			</div>

			{status && (
				<p role="status" className="text-xs text-foreground">
					{status}
				</p>
			)}
			{error && (
				<p role="alert" className="text-xs text-destructive">
					{error}
				</p>
			)}

			{overview.active && (
				<div
					data-testid="profile-active-study-mode"
					className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/40 bg-accent/40 px-4 py-3 text-sm"
				>
					<div>
						<p className="font-semibold">
							Active right now: {overview.active.mode.name}
							{overview.active.schedule.endDate ? ` (until ${overview.active.schedule.endDate})` : ""}
						</p>
						<p className="text-xs text-muted-foreground">{summarizeMode(overview.active.mode)}</p>
					</div>
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={busy}
						data-testid="profile-end-mode-early"
						onClick={() =>
							void mutate(
								{ action: "end_active_early", scheduleId: overview.active!.schedule.id },
								"Mode ended early — normal settings restored.",
							)
						}
						className="min-h-11"
					>
						End early
					</Button>
				</div>
			)}

			{addingCustom && editorForm(undefined)}

			<div className="space-y-3">
				{overview.state.modes.map((mode) => {
					const isCurrent = overview.active?.mode.id === mode.id;
					const isScheduling = schedulingModeId === mode.id;
					const isEditing = editingModeId === mode.id;
					return (
						<article
							key={mode.id}
							data-testid={`study-mode-card-${mode.id}`}
							className="space-y-3 rounded-xl border border-border bg-card/70 p-4"
						>
							<div className="flex flex-wrap items-start justify-between gap-2">
								<div className="min-w-0 flex-1 space-y-0.5">
									<p className="text-sm font-semibold text-foreground">
										{mode.name}
										{mode.builtin ? " · Template" : " · Custom"}
										{isCurrent ? " · Active" : ""}
									</p>
									<p className="text-xs text-muted-foreground">{summarizeMode(mode)}</p>
								</div>
								<div className="flex flex-wrap gap-1.5">
									<Button
										type="button"
										variant={isCurrent ? "secondary" : "outline"}
										size="sm"
										disabled={busy || (mode.id === "normal" && !overview.active)}
										data-testid={`study-mode-activate-${mode.id}`}
										onClick={() =>
											void mutate(
												{ action: "activate_now", modeId: mode.id },
												mode.id === "normal" ? "Returned to Normal mode." : `${mode.name} activated.`,
											)
										}
										className="min-h-11 text-xs"
									>
										{mode.id === "normal" ? "Use normal" : "Activate now"}
									</Button>
									{mode.id !== "normal" && (
										<Button
											type="button"
											variant="ghost"
											size="sm"
											disabled={busy}
											data-testid={`study-mode-schedule-btn-${mode.id}`}
											onClick={() => {
												setSchedulingModeId(isScheduling ? null : mode.id);
												setSchedStart(overview.today);
												setSchedEnd(overview.today);
												setSchedExceptions("");
											}}
											className="min-h-11 gap-1 text-xs"
										>
											<CalendarIcon className="size-3.5" aria-hidden="true" />
											<span>Schedule</span>
										</Button>
									)}
									<Button
										type="button"
										variant="ghost"
										size="sm"
										disabled={busy}
										data-testid={`study-mode-edit-${mode.id}`}
										onClick={() => openEdit(mode)}
										className="min-h-11 text-xs"
									>
										Edit
									</Button>
									{mode.builtin && (
										<Button
											type="button"
											variant="ghost"
											size="sm"
											disabled={busy}
											onClick={() => void mutate({ action: "reset_template", modeId: mode.id }, "Template reset to defaults.")}
											className="min-h-11 gap-1 text-xs text-muted-foreground"
										>
											<RotateCcwIcon className="size-3.5" aria-hidden="true" />
											<span>Reset</span>
										</Button>
									)}
									{!mode.builtin && (
										<Button
											type="button"
											variant="ghost"
											size="sm"
											disabled={busy}
											data-testid={`study-mode-delete-${mode.id}`}
											onClick={() => void mutate({ action: "delete_mode", modeId: mode.id }, "Custom mode deleted.")}
											className="min-h-11 gap-1 text-xs text-muted-foreground hover:text-error"
										>
											<Trash2Icon className="size-3.5" aria-hidden="true" />
											<span>Delete</span>
										</Button>
									)}
								</div>
							</div>

							{isEditing && editorForm(mode)}

							{isScheduling && (
								<div className="space-y-3 rounded-xl border border-border bg-background/80 p-3 text-xs">
									<div className="flex flex-wrap gap-3">
										<label className="space-y-1">
											<span className="font-medium">Schedule type</span>
											<select
												data-testid={`study-mode-sched-kind-${mode.id}`}
												className={INPUT_CLASS}
												value={schedKind}
												onChange={(e) => setSchedKind(e.target.value as "range" | "weekly")}
											>
												<option value="range">Date range</option>
												<option value="weekly">Weekly recurring</option>
											</select>
										</label>
										<label className="space-y-1">
											<span className="font-medium">Start date</span>
											<input
												type="date"
												data-testid={`study-mode-sched-start-${mode.id}`}
												className={INPUT_CLASS}
												value={schedStart}
												onChange={(e) => setSchedStart(e.target.value)}
											/>
										</label>
										{schedKind === "range" && (
											<label className="space-y-1">
												<span className="font-medium">End date</span>
												<input
													type="date"
													data-testid={`study-mode-sched-end-${mode.id}`}
													className={INPUT_CLASS}
													value={schedEnd}
													onChange={(e) => setSchedEnd(e.target.value)}
												/>
											</label>
										)}
									</div>
									{schedKind === "weekly" && (
										<div className="flex flex-wrap gap-2">
											{WEEKDAY_LABELS.map((label, idx) => {
												const checked = schedWeekdays.includes(idx);
												return (
													<label key={label} className="inline-flex min-h-11 items-center gap-1.5">
														<input
															type="checkbox"
															checked={checked}
															onChange={(e) =>
																setSchedWeekdays((prev) =>
																	e.target.checked ? [...prev, idx].sort() : prev.filter((d) => d !== idx),
																)
															}
														/>
														<span>{label}</span>
													</label>
												);
											})}
										</div>
									)}
									<label className="block space-y-1">
										<span className="font-medium">Exception dates (optional, YYYY-MM-DD comma-separated)</span>
										<input
											type="text"
											data-testid={`study-mode-sched-exceptions-${mode.id}`}
											className={INPUT_CLASS}
											value={schedExceptions}
											onChange={(e) => setSchedExceptions(e.target.value)}
											placeholder="e.g., 2027-03-04"
										/>
									</label>
									<div className="flex flex-wrap gap-2">
										<Button
											type="button"
											size="sm"
											disabled={busy}
											data-testid={`study-mode-sched-save-${mode.id}`}
											onClick={async () => {
												const excludedDates = schedExceptions
													.split(",")
													.map((s) => s.trim())
													.filter(Boolean);
												const ok = await mutate(
													{
														action: "schedule_mode",
														modeId: mode.id,
														kind: schedKind,
														startDate: schedStart || undefined,
														endDate: schedKind === "range" ? schedEnd : undefined,
														weekdays: schedKind === "weekly" ? schedWeekdays : undefined,
														excludedDates,
													},
													`${mode.name} scheduled.`,
												);
												if (ok) setSchedulingModeId(null);
											}}
											className="min-h-11"
										>
											Save schedule
										</Button>
										<Button type="button" variant="outline" size="sm" onClick={() => setSchedulingModeId(null)} className="min-h-11">
											Cancel
										</Button>
									</div>
								</div>
							)}
						</article>
					);
				})}
			</div>

			{activeSchedules.length > 0 && (
				<div className="space-y-2 border-t border-border/70 pt-3" data-testid="study-mode-schedules-list">
					<h4 className="text-xs font-semibold text-foreground">Active &amp; planned schedules</h4>
					{activeSchedules.map((sch) => {
						const mode = modeById.get(sch.modeId);
						const draftExc = exceptionDrafts[sch.id] ?? "";
						return (
							<div
								key={sch.id}
								className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-background/60 px-3 py-2.5 text-xs"
							>
								<div className="space-y-0.5">
									<p className="font-medium text-foreground">
										{mode?.name ?? sch.modeId} ·{" "}
										{sch.kind === "weekly"
											? `Every ${(sch.weekdays ?? []).map((d) => WEEKDAY_LABELS[d]).join(", ")}`
											: sch.kind === "range"
												? `${sch.startDate} – ${sch.endDate}`
												: `Active since ${sch.startDate}${sch.endDate ? ` until ${sch.endDate}` : ""}`}
									</p>
									{sch.excludedDates.length > 0 && (
										<p className="text-muted-foreground">Exceptions: {sch.excludedDates.join(", ")}</p>
									)}
								</div>
								<div className="flex flex-wrap items-center gap-2">
									<input
										type="date"
										aria-label="Add exception date"
										className="min-h-11 rounded-lg border border-border bg-background px-2 text-xs"
										value={draftExc}
										onChange={(e) => setExceptionDrafts((prev) => ({ ...prev, [sch.id]: e.target.value }))}
									/>
									<Button
										type="button"
										variant="outline"
										size="sm"
										disabled={busy || !draftExc}
										onClick={async () => {
											const ok = await mutate(
												{
													action: "update_schedule_exceptions",
													scheduleId: sch.id,
													excludedDates: [...new Set([...sch.excludedDates, draftExc])],
												},
												"Exception date added.",
											);
											if (ok) setExceptionDrafts((prev) => ({ ...prev, [sch.id]: "" }));
										}}
										className="min-h-11 text-xs"
									>
										Add exception
									</Button>
									<Button
										type="button"
										variant="ghost"
										size="sm"
										disabled={busy}
										onClick={() => void mutate({ action: "cancel_schedule", scheduleId: sch.id }, "Schedule cancelled.")}
										className="min-h-11 text-xs text-muted-foreground hover:text-error"
									>
										Cancel
									</Button>
								</div>
							</div>
						);
					})}
				</div>
			)}
		</section>
	);
}
