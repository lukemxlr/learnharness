"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { CheckIcon, ClockIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useServerEvent, useServerResync } from "@/components/server-events";
import { todayDateKey } from "@/components/ui/study-format";
import { PERSONAL_PROFILE_DAILY_GOAL_MIN, PERSONAL_PROFILE_DAILY_GOAL_MAX, validateDailyGoalInput, type DailyGoalEntryView, type DailyGoalSnapshot } from "@/src/core";
import { loadPersonalProfileClient } from "@/components/profile/profile-store";
import { cn } from "@/lib/utils";

interface DayState {
	today: string;
	selected: string;
	pinned: boolean;
}

interface EntryDraft {
	date: string;
	minutes: string;
	startTime: string;
	goalId: string;
	subject: string;
	activity: string;
	note: string;
}

interface CorrectionDraft {
	date: string;
	minutes: string;
	goalId: string;
	note: string;
}

const DURATION_PRESETS = [15, 30, 45] as const;

function formatElapsed(ms: number): string {
	const totalSeconds = Math.max(0, Math.floor(ms / 1000));
	const hours = Math.floor(totalSeconds / 3600);
	const minutes = Math.floor((totalSeconds % 3600) / 60);
	const seconds = totalSeconds % 60;
	const mm = String(minutes).padStart(2, "0");
	const ss = String(seconds).padStart(2, "0");
	return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

function emptyEntryDraft(date: string): EntryDraft {
	return { date, minutes: "", startTime: "", goalId: "", subject: "", activity: "", note: "" };
}

function emptyCorrectionDraft(date: string): CorrectionDraft {
	return { date, minutes: "", goalId: "", note: "" };
}

function entryLabel(entry: DailyGoalEntryView): string {
	if (entry.kind === "external") return entry.activity || "External learning";
	if (entry.kind === "correction") return "Correction";
	return "Study timer";
}

export function DailyGoal({ goalId, initialDate }: { initialDate?: string; goalId?: string } = {}) {
	const [day, setDay] = useState<DayState | null>(null);
	const [snapshot, setSnapshot] = useState<DailyGoalSnapshot | null>(null);
	const [loading, setLoading] = useState(true);
	const [loadError, setLoadError] = useState<string | null>(null);
	const [actionError, setActionError] = useState<string | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const requestId = useRef(0);
	const fetchedAtRef = useRef(Date.now());

	const [goalFormOpen, setGoalFormOpen] = useState(false);
	const [goalDraft, setGoalDraft] = useState("30");

	const [timerGoalId, setTimerGoalId] = useState("");
	const [timerNow, setTimerNow] = useState(() => Date.now());

	const [entryFormOpen, setEntryFormOpen] = useState(false);
	const [entryEditingId, setEntryEditingId] = useState<string | null>(null);
	const [entryDetailsOpen, setEntryDetailsOpen] = useState(false);
	const [entryDraft, setEntryDraft] = useState<EntryDraft>(emptyEntryDraft(""));

	const [correctionFormOpen, setCorrectionFormOpen] = useState(false);
	const [correctionEditingId, setCorrectionEditingId] = useState<string | null>(null);
	const [correctionDraft, setCorrectionDraft] = useState<CorrectionDraft>(emptyCorrectionDraft(""));

	useEffect(() => {
		const syncDay = () => {
			const nextToday = todayDateKey();
			setDay((previous) => {
				if (!previous) return { today: nextToday, selected: initialDate ?? nextToday, pinned: !!initialDate };
				if (previous.today === nextToday) return previous;
				if (!previous.pinned && previous.selected === previous.today) {
					return { today: nextToday, selected: nextToday, pinned: false };
				}
				return { ...previous, today: nextToday };
			});
		};
		syncDay();
		let timer: ReturnType<typeof setTimeout>;
		const scheduleMidnight = () => {
			clearTimeout(timer);
			const now = new Date();
			const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
			timer = setTimeout(() => {
				syncDay();
				scheduleMidnight();
			}, Math.max(1000, midnight.getTime() - now.getTime()));
		};
		scheduleMidnight();
		document.addEventListener("visibilitychange", syncDay);
		return () => {
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", syncDay);
		};
	}, [initialDate]);

	const selectedDate = day?.selected ?? "";
	const refresh = useCallback(async (): Promise<boolean> => {
		if (!selectedDate) return false;
		const id = ++requestId.current;
		setLoading(true);
		try {
			const query = new URLSearchParams({ date: selectedDate });
			if (goalId) query.set("goalId", goalId);
			const response = await fetch(`/api/daily-goal?${query}`, { cache: "no-store" });
			if (!response.ok) throw new Error();
			const data = (await response.json()) as DailyGoalSnapshot;
			if (id !== requestId.current) return true;
			fetchedAtRef.current = Date.now();
			setSnapshot(data);
			setLoadError(null);
			return true;
		} catch {
			if (id !== requestId.current) return true;
			setLoadError("Could not load learning time right now.");
			return false;
		} finally {
			if (id === requestId.current) setLoading(false);
		}
	}, [selectedDate, goalId]);

	useEffect(() => {
		void refresh();
	}, [refresh]);
	useServerEvent("daily-goal-changed", () => {
		void refresh();
	});
	useServerEvent("goals-changed", () => void refresh());
	useServerResync(() => {
		void refresh();
	});

	useEffect(() => {
		if (snapshot?.timer.status !== "running") {
			setTimerNow(Date.now());
			return;
		}
		setTimerNow(Date.now());
		const interval = setInterval(() => setTimerNow(Date.now()), 1000);
		return () => clearInterval(interval);
	}, [snapshot?.timer.status, snapshot?.timer.elapsedMs]);

	const mutate = useCallback(async (payload: Record<string, unknown>): Promise<boolean> => {
		setBusy(typeof payload.action === "string" ? payload.action : "save");
		setActionError(null);
		try {
			const response = await fetch("/api/daily-goal", {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(payload),
			});
			const body = (await response.json().catch(() => ({}))) as { error?: unknown };
			if (!response.ok) {
				throw new Error(typeof body.error === "string" ? body.error : "Could not save learning time.");
			}
			if (payload.action === "setGoal") void loadPersonalProfileClient(true);
			const refreshed = await refresh();
			if (!refreshed) {
				setLoadError("The change was saved, but the latest learning time could not be loaded. Retry before making another change.");
			}
			return true;
		} catch (error) {
			setActionError(error instanceof Error && error.message ? error.message : "Could not save learning time.");
			return false;
		} finally {
			setBusy(null);
		}
	}, [refresh]);

	function selectDay(date: string) {
		setDay((previous) => {
			if (!previous) return previous;
			return { today: previous.today, selected: date, pinned: date !== previous.today };
		});
		setEntryFormOpen(false);
		setCorrectionFormOpen(false);
		setGoalFormOpen(false);
	}

	function openGoalForm() {
		setGoalDraft(snapshot?.dailyGoalMinutes ? String(snapshot.dailyGoalMinutes) : "30");
		setGoalFormOpen(true);
		setActionError(null);
	}

	async function submitGoal(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const checked = validateDailyGoalInput(goalDraft);
		if (!checked.ok || checked.value === undefined) {
			setActionError(checked.ok ? "Enter a daily goal in minutes." : checked.error);
			return;
		}
		const ok = await mutate({ action: "setGoal", targetMinutes: checked.value });
		if (ok) setGoalFormOpen(false);
	}

	async function turnOffGoal() {
		const ok = await mutate({ action: "setGoal", targetMinutes: null });
		if (ok) setGoalFormOpen(false);
	}

	function openAddEntry() {
		if (!day) return;
		setEntryEditingId(null);
		setEntryDraft(emptyEntryDraft(day.selected));
		setEntryDetailsOpen(false);
		setEntryFormOpen(true);
		setCorrectionFormOpen(false);
		setActionError(null);
	}

	function openEditEntry(entry: DailyGoalEntryView) {
		setEntryEditingId(entry.id);
		setEntryDraft({
			date: entry.date,
			minutes: String(entry.minutes),
			startTime: entry.startTime ?? "",
			goalId: entry.goalId ?? "",
			subject: entry.subject ?? "",
			activity: entry.activity ?? "",
			note: entry.note ?? "",
		});
		setEntryDetailsOpen(true);
		setEntryFormOpen(true);
		setCorrectionFormOpen(false);
		setActionError(null);
	}

	async function submitEntry(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const minutes = Number(entryDraft.minutes);
		if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
			setActionError("Duration must be a whole number of minutes between 1 and 1440.");
			return;
		}
		if (!entryDraft.date) {
			setActionError("Choose a date.");
			return;
		}
		const ok = await mutate({
			action: entryEditingId ? "updateEntry" : "addExternal",
			...(entryEditingId ? { id: entryEditingId } : {}),
			minutes,
			date: entryDraft.date,
			startTime: entryDraft.startTime.trim() || null,
			goalId: entryDraft.goalId || null,
			subject: entryDraft.subject.trim(),
			activity: entryDraft.activity.trim(),
			note: entryDraft.note.trim(),
		});
		if (ok) {
			const targetDate = entryDraft.date;
			setEntryFormOpen(false);
			setEntryEditingId(null);
			if (day && targetDate !== day.selected) selectDay(targetDate);
		}
	}

	function openAddCorrection() {
		if (!day) return;
		setCorrectionEditingId(null);
		setCorrectionDraft(emptyCorrectionDraft(day.selected));
		setCorrectionFormOpen(true);
		setEntryFormOpen(false);
		setActionError(null);
	}

	function openEditCorrection(entry: DailyGoalEntryView) {
		setCorrectionEditingId(entry.id);
		setCorrectionDraft({
			date: entry.date,
			minutes: String(entry.minutes),
			goalId: entry.goalId ?? "",
			note: entry.note ?? "",
		});
		setCorrectionFormOpen(true);
		setEntryFormOpen(false);
		setActionError(null);
	}

	async function submitCorrection(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const minutes = Number(correctionDraft.minutes);
		if (!Number.isInteger(minutes) || minutes === 0 || minutes < -1440 || minutes > 1440) {
			setActionError("Correction must be a non-zero whole number between -1440 and 1440 minutes.");
			return;
		}
		if (!correctionDraft.date) {
			setActionError("Choose a date.");
			return;
		}
		const ok = await mutate({
			action: correctionEditingId ? "updateEntry" : "addCorrection",
			...(correctionEditingId ? { id: correctionEditingId } : {}),
			minutes,
			date: correctionDraft.date,
			goalId: correctionDraft.goalId || null,
			note: correctionDraft.note.trim(),
		});
		if (ok) {
			const targetDate = correctionDraft.date;
			setCorrectionFormOpen(false);
			setCorrectionEditingId(null);
			if (day && targetDate !== day.selected) selectDay(targetDate);
		}
	}

	const loadingView = (
		<section data-testid="daily-goal" className="rounded-xl border border-border/70 bg-card/70 p-4">
			<div className="flex items-center gap-2">
				<ClockIcon className="size-4 text-muted-foreground" />
				<h2 className="text-base font-semibold text-foreground">Daily goal</h2>
			</div>
			{loadError && !loading ? (
				<div className="mt-3 flex flex-wrap items-center justify-between gap-2" role="alert" data-testid="daily-goal-error">
					<p className="text-sm text-muted-foreground">{loadError}</p>
					<Button type="button" size="sm" variant="outline" className="min-h-11" onClick={() => void refresh()}>
						Retry
					</Button>
				</div>
			) : (
				<p className="mt-3 text-sm text-muted-foreground" data-testid="daily-goal-loading">Loading daily goal…</p>
			)}
		</section>
	);

	if (!day || !snapshot || snapshot.date !== day.selected || snapshot.goalId !== (goalId ?? null)) return loadingView;

	const goal = snapshot.dailyGoalMinutes;
	const timer = snapshot.timer;
	const timerDeltaMs = timer.status === "running" ? Math.max(0, timerNow - fetchedAtRef.current) : 0;
	// The stopwatch is global. Its contribution to this snapshot is scoped to one plan and day.
	const contributes = snapshot.date === snapshot.today && (!goalId || timer.goalId === goalId);
	const dayDelta = contributes ? Math.min(timerDeltaMs, snapshot.msUntilMidnight ?? 0) : 0;
	const totalMinutes = snapshot.totalMinutes + Math.floor(dayDelta / 60_000);
	const remainingMinutes = goal === null ? null : Math.max(0, goal - totalMinutes);
	const progress = goal === null ? null : totalMinutes / goal;
	const goalReached = goal !== null && totalMinutes >= goal;
	const goalPercent = goal === null ? 0 : Math.min(100, Math.max(0, Math.round((progress ?? 0) * 100)));
	const timerElapsed = timer.elapsedMs + timerDeltaMs;
	const refreshAlert = loadError && (
		<div role="alert" data-testid="daily-goal-error" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/60 px-3 py-2">
			<p className="text-xs text-muted-foreground">{loadError}</p>
			<Button type="button" size="sm" variant="outline" className="min-h-11" onClick={() => void refresh()} disabled={loading}>
				Retry
			</Button>
		</div>
	);

	if (goalId) {
		return <>{refreshAlert}
			<details className="text-sm text-muted-foreground">
				<summary className="min-h-11 cursor-pointer py-3">Learning time for this plan · {totalMinutes} min</summary>
				<label className="flex items-center gap-2">Day
					<input type="date" className="min-h-11 rounded-lg border px-2" value={day.selected}
						onChange={event => selectDay(event.target.value)} />
				</label>
				<ul>{snapshot.entries.map(entry => (
					<li className="py-1 break-words" key={entry.id}>{entryLabel(entry)} · {entry.dayMinutes} min</li>
				))}</ul>
			</details>
		</>;
	}

	const goalTitles = new Map(snapshot.goals.map((option) => [option.id, option.title]));
	const goalChoices = (selected: string) => snapshot.goals.filter((option) => !option.archived || option.id === selected);
	const goalOptionLabel = (option: DailyGoalSnapshot["goals"][number]) => option.archived ? `${option.title} (archived)` : option.title;
	const busyNow = busy !== null;

	return <>{refreshAlert}
		<details data-testid="daily-goal" className="rounded-xl border border-border/70 bg-card/70 px-4 space-y-4 open:pb-4 [overflow-wrap:anywhere]">
			<summary className="min-h-11 cursor-pointer py-3 text-sm font-medium">
				Daily goal · {day.selected !== day.today && day.selected + " · "}
				{totalMinutes}{goal !== null && ` of ${goal}`} min
				{goalReached && " · Goal reached"}
				{timer.status !== "idle" && ` · Timer ${timer.status}`}
			</summary>
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex items-center gap-2">
					<ClockIcon className="size-4 text-muted-foreground" />
					<h2 className="text-base font-semibold text-foreground">Daily goal</h2>
				</div>
				<div className="flex items-center gap-1">
					<input
						type="date"
						aria-label="Day"
						data-testid="daily-goal-day"
						value={day.selected}
						onChange={(event) => selectDay(event.target.value)}
						className="min-h-11 rounded-lg border border-border/70 bg-background px-2 text-xs text-foreground"
					/>
					{day.selected !== day.today && (
						<Button type="button" size="sm" variant="ghost" className="min-h-11 text-xs" onClick={() => selectDay(day.today)}>
							Today
						</Button>
					)}
				</div>
			</div>

			<div className="space-y-2.5">
				{goal === null ? (
					<div className="flex flex-wrap items-baseline justify-between gap-2">
						<p data-testid="daily-goal-summary" className="text-sm text-muted-foreground">No daily goal set</p>
						<p data-testid="daily-goal-time" className="text-sm font-medium text-foreground">{totalMinutes} min learned</p>
					</div>
				) : (
					<>
						<div className="flex flex-wrap items-baseline justify-between gap-2">
							<p data-testid="daily-goal-summary" className="text-sm font-medium text-foreground">
								{totalMinutes} of {goal} min
							</p>
							<span data-testid="daily-goal-remaining" className="text-xs text-muted-foreground">
								{goalReached ? "Daily goal reached" : `${remainingMinutes ?? 0} min to go`}
							</span>
						</div>
						<div
							role="progressbar"
							data-testid="daily-goal-progress"
							aria-label="Daily goal progress"
							aria-valuemin={0}
							aria-valuemax={goal}
							aria-valuenow={Math.min(totalMinutes, goal)}
							className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
						>
							<div
								className={cn("h-full rounded-full transition-[width] duration-500", goalReached ? "bg-[var(--study-ink)]" : "bg-primary")}
								style={{ width: `${goalPercent}%` }}
							/>
						</div>
						{goalReached && (
							<p className="flex items-center gap-1.5 text-xs text-muted-foreground">
								<CheckIcon className="size-3.5 text-[var(--study-ink)]" />
								Daily goal reached
							</p>
						)}
					</>
				)}

				{!goalFormOpen && (
					<Button type="button" size="sm" variant="outline" className="min-h-11 text-xs" onClick={openGoalForm} disabled={busyNow}>
						{goal === null ? "Set daily goal" : "Edit goal"}
					</Button>
				)}
				{goalFormOpen && (
					<form
						data-testid="daily-goal-goal-form"
						onSubmit={(event) => void submitGoal(event)}
						className="flex flex-wrap items-end gap-2 rounded-lg border border-border/70 bg-background/60 p-3"
					>
						<label className="space-y-1 text-xs text-muted-foreground">
							<span>Daily goal (minutes)</span>
							<input
								type="number"
								min={PERSONAL_PROFILE_DAILY_GOAL_MIN}
								max={PERSONAL_PROFILE_DAILY_GOAL_MAX}
								step={1}
								aria-label="Daily goal in minutes"
								data-testid="daily-goal-target"
								value={goalDraft}
								onChange={(event) => setGoalDraft(event.target.value)}
								className="min-h-11 w-28 rounded-lg border border-border/70 bg-background px-2 text-sm text-foreground"
							/>
						</label>
						<Button type="submit" size="sm" className="min-h-11" disabled={busyNow}>Save goal</Button>
						<Button type="button" size="sm" variant="ghost" className="min-h-11" onClick={() => setGoalFormOpen(false)} disabled={busyNow}>
							Cancel
						</Button>
						{goal !== null && (
							<Button type="button" size="sm" variant="ghost" className="min-h-11 text-muted-foreground" onClick={() => void turnOffGoal()} disabled={busyNow}>
								Turn off goal
							</Button>
						)}
					</form>
				)}
			</div>

			<div data-testid="daily-goal-timer" className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-background/50 p-3">
				<div className="flex items-center gap-1.5 text-xs text-muted-foreground">
					<ClockIcon className="size-3.5" />
					<span>Study timer</span>
				</div>
				{timer.status === "idle" ? (
					<>
						<select
							aria-label="Timer learning goal (optional)"
							data-testid="daily-goal-timer-goal"
							value={timerGoalId}
							onChange={(event) => setTimerGoalId(event.target.value)}
							disabled={busyNow}
							className="min-h-11 min-w-0 flex-1 rounded-lg border border-border/70 bg-background px-2 text-xs text-foreground"
						>
							<option value="">No goal</option>
							{goalChoices(timerGoalId).map((option) => (
								<option key={option.id} value={option.id} disabled={option.archived}>{goalOptionLabel(option)}</option>
							))}
						</select>
						<Button
							type="button"
							size="sm"
							variant="outline"
							className="min-h-11"
							disabled={busyNow}
							onClick={() => void mutate({ action: "startTimer", ...(timerGoalId ? { goalId: timerGoalId } : {}) })}
						>
							Start timer
						</Button>
					</>
				) : (
					<>
						<span data-testid="daily-goal-timer-elapsed" className="font-mono text-sm tabular-nums text-foreground" aria-live="off">
							{formatElapsed(timerElapsed)}
						</span>
						<div className="ml-auto flex items-center gap-1">
							{timer.status === "running" ? (
								<Button type="button" size="sm" variant="outline" className="min-h-11" disabled={busyNow} onClick={() => void mutate({ action: "pauseTimer" })}>
									Pause
								</Button>
							) : (
								<Button type="button" size="sm" variant="outline" className="min-h-11" disabled={busyNow} onClick={() => void mutate({ action: "resumeTimer" })}>
									Resume
								</Button>
							)}
							<Button type="button" size="sm" variant="ghost" className="min-h-11 text-muted-foreground" disabled={busyNow} onClick={() => void mutate({ action: "stopTimer" })}>
								Stop
							</Button>
						</div>
					</>
				)}
			</div>

			<div className="flex flex-wrap gap-2">
				<Button type="button" size="sm" variant="outline" className="min-h-11 gap-1.5" onClick={openAddEntry} disabled={busyNow}>
					<PlusIcon className="size-3.5" />
					Add learning time
				</Button>
				<Button type="button" size="sm" variant="ghost" className="min-h-11 text-muted-foreground" onClick={openAddCorrection} disabled={busyNow}>
					Add correction
				</Button>
			</div>

			{actionError && (
				<p role="alert" className="text-xs text-muted-foreground">{actionError}</p>
			)}

			{entryFormOpen && (
				<form
					data-testid="daily-goal-entry-form"
					onSubmit={(event) => void submitEntry(event)}
					className="space-y-3 rounded-lg border border-border/70 bg-background/60 p-3"
				>
					<h3 className="text-sm font-medium text-foreground">{entryEditingId ? "Edit learning time" : "Add learning time"}</h3>
					<div className="flex flex-wrap items-center gap-1.5">
						{DURATION_PRESETS.map((minutes) => (
							<button
								key={minutes}
								type="button"
								aria-pressed={Number(entryDraft.minutes) === minutes}
								onClick={() => setEntryDraft((draft) => ({ ...draft, minutes: String(minutes) }))}
								className={cn(
									"min-h-11 rounded-lg border px-3 text-xs font-medium transition-colors",
									Number(entryDraft.minutes) === minutes
										? "border-primary/60 bg-accent text-foreground"
										: "border-border/70 text-muted-foreground hover:text-foreground",
								)}
							>
								{minutes} min
							</button>
						))}
						<label className="flex items-center gap-1.5 text-xs text-muted-foreground">
							<span>Custom</span>
							<input
								type="number"
								min={1}
								max={1440}
								step={1}
								aria-label="Duration in minutes"
								data-testid="daily-goal-duration"
								value={entryDraft.minutes}
								onChange={(event) => setEntryDraft((draft) => ({ ...draft, minutes: event.target.value }))}
								placeholder="min"
								className="min-h-11 w-24 rounded-lg border border-border/70 bg-background px-2 text-sm text-foreground"
							/>
						</label>
					</div>
					<div className="grid gap-2 sm:grid-cols-2">
						<label className="space-y-1 text-xs text-muted-foreground">
							<span>Subject (optional)</span>
							<input
								type="text"
								aria-label="Subject (optional)"
								data-testid="daily-goal-entry-subject"
								value={entryDraft.subject}
								onChange={(event) => setEntryDraft((draft) => ({ ...draft, subject: event.target.value }))}
								className="min-h-11 w-full rounded-lg border border-border/70 bg-background px-2 text-sm text-foreground"
							/>
						</label>
						<label className="space-y-1 text-xs text-muted-foreground">
							<span>Learning goal (optional)</span>
							<select
								aria-label="Learning goal (optional)"
								data-testid="daily-goal-entry-goal"
								value={entryDraft.goalId}
								onChange={(event) => setEntryDraft((draft) => ({ ...draft, goalId: event.target.value }))}
								className="min-h-11 w-full rounded-lg border border-border/70 bg-background px-2 text-sm text-foreground"
							>
								<option value="">No goal</option>
								{goalChoices(entryDraft.goalId).map((option) => (
									<option key={option.id} value={option.id} disabled={option.archived}>{goalOptionLabel(option)}</option>
								))}
							</select>
						</label>
					</div>
					<button
						type="button"
						aria-expanded={entryDetailsOpen}
						onClick={() => setEntryDetailsOpen((open) => !open)}
						className="min-h-11 rounded-lg px-1 text-xs font-medium text-muted-foreground hover:text-foreground"
					>
						More details
					</button>
					{entryDetailsOpen && (
						<div data-testid="daily-goal-entry-details" className="grid gap-2 sm:grid-cols-2">
							<label className="space-y-1 text-xs text-muted-foreground">
								<span>Date</span>
								<input
									type="date"
									aria-label="Entry date"
									data-testid="daily-goal-entry-date"
									value={entryDraft.date}
									onChange={(event) => setEntryDraft((draft) => ({ ...draft, date: event.target.value }))}
									className="min-h-11 w-full rounded-lg border border-border/70 bg-background px-2 text-sm text-foreground"
								/>
							</label>
							<label className="space-y-1 text-xs text-muted-foreground">
								<span>Time (optional)</span>
								<input
									type="time"
									aria-label="Start time (optional)"
									data-testid="daily-goal-entry-start-time"
									value={entryDraft.startTime}
									onChange={(event) => setEntryDraft((draft) => ({ ...draft, startTime: event.target.value }))}
									className="min-h-11 w-full rounded-lg border border-border/70 bg-background px-2 text-sm text-foreground"
								/>
							</label>
							<label className="space-y-1 text-xs text-muted-foreground">
								<span>Activity (optional)</span>
								<input
									type="text"
									aria-label="Activity (optional)"
									data-testid="daily-goal-entry-activity"
									value={entryDraft.activity}
									onChange={(event) => setEntryDraft((draft) => ({ ...draft, activity: event.target.value }))}
									placeholder="Paper exercises, GoodNotes…"
									className="min-h-11 w-full rounded-lg border border-border/70 bg-background px-2 text-sm text-foreground"
								/>
							</label>
							<label className="space-y-1 text-xs text-muted-foreground">
								<span>Note (optional)</span>
								<input
									type="text"
									aria-label="Note (optional)"
									data-testid="daily-goal-entry-note"
									value={entryDraft.note}
									onChange={(event) => setEntryDraft((draft) => ({ ...draft, note: event.target.value }))}
									className="min-h-11 w-full rounded-lg border border-border/70 bg-background px-2 text-sm text-foreground"
								/>
							</label>
							<p className="text-xs text-muted-foreground sm:col-span-2">
								Without a time, the entry counts in full for the day. Add a correction if it overlaps other learning.
							</p>
						</div>
					)}
					<div className="flex flex-wrap gap-2">
						<Button type="submit" size="sm" className="min-h-11" disabled={busyNow}>
							{entryEditingId ? "Save changes" : "Save time"}
						</Button>
						<Button
							type="button"
							size="sm"
							variant="ghost"
							className="min-h-11"
							disabled={busyNow}
							onClick={() => {
								setEntryFormOpen(false);
								setEntryEditingId(null);
							}}
						>
							Cancel
						</Button>
					</div>
				</form>
			)}

			{correctionFormOpen && (
				<form
					data-testid="daily-goal-correction-form"
					onSubmit={(event) => void submitCorrection(event)}
					className="space-y-3 rounded-lg border border-border/70 bg-background/60 p-3"
				>
					<h3 className="text-sm font-medium text-foreground">{correctionEditingId ? "Edit correction" : "Add correction"}</h3>
					<p className="text-xs text-muted-foreground">
						Use negative minutes to reduce a day&apos;s total, for example for overlapping time without a clock time.
					</p>
					<div className="grid gap-2 sm:grid-cols-2">
						<label className="space-y-1 text-xs text-muted-foreground">
							<span>Correction (minutes)</span>
							<input
								type="number"
								step={1}
								min={-1440}
								max={1440}
								aria-label="Correction in minutes"
								data-testid="daily-goal-correction-minutes"
								value={correctionDraft.minutes}
								onChange={(event) => setCorrectionDraft((draft) => ({ ...draft, minutes: event.target.value }))}
								placeholder="-10"
								className="min-h-11 w-full rounded-lg border border-border/70 bg-background px-2 text-sm text-foreground"
							/>
						</label>
						<label className="space-y-1 text-xs text-muted-foreground">
							<span>Date</span>
							<input
								type="date"
								aria-label="Correction date"
								data-testid="daily-goal-correction-date"
								value={correctionDraft.date}
								onChange={(event) => setCorrectionDraft((draft) => ({ ...draft, date: event.target.value }))}
								className="min-h-11 w-full rounded-lg border border-border/70 bg-background px-2 text-sm text-foreground"
							/>
						</label>
						<label className="space-y-1 text-xs text-muted-foreground">
							<span>Learning goal (optional)</span>
							<select
								aria-label="Correction learning goal (optional)"
								data-testid="daily-goal-correction-goal"
								value={correctionDraft.goalId}
								onChange={(event) => setCorrectionDraft((draft) => ({ ...draft, goalId: event.target.value }))}
								className="min-h-11 w-full rounded-lg border border-border/70 bg-background px-2 text-sm text-foreground"
							>
								<option value="">No goal</option>
								{goalChoices(correctionDraft.goalId).map((option) => (
									<option key={option.id} value={option.id} disabled={option.archived}>{goalOptionLabel(option)}</option>
								))}
							</select>
						</label>
						<label className="space-y-1 text-xs text-muted-foreground">
							<span>Note (optional)</span>
							<input
								type="text"
								aria-label="Correction note (optional)"
								data-testid="daily-goal-correction-note"
								value={correctionDraft.note}
								onChange={(event) => setCorrectionDraft((draft) => ({ ...draft, note: event.target.value }))}
								className="min-h-11 w-full rounded-lg border border-border/70 bg-background px-2 text-sm text-foreground"
							/>
						</label>
					</div>
					<div className="flex flex-wrap gap-2">
						<Button type="submit" size="sm" className="min-h-11" disabled={busyNow}>
							Save correction
						</Button>
						<Button
							type="button"
							size="sm"
							variant="ghost"
							className="min-h-11"
							disabled={busyNow}
							onClick={() => {
								setCorrectionFormOpen(false);
								setCorrectionEditingId(null);
							}}
						>
							Cancel
						</Button>
					</div>
				</form>
			)}

			<div data-testid="daily-goal-entries" className="space-y-1">
				{snapshot.entries.length === 0 ? (
					<p className="pt-1 text-xs text-muted-foreground">
						{snapshot.timer.status === "idle" ? "No time entries for this day yet." : "Active timer time is already included above."}
					</p>
				) : (
					<ul className="divide-y divide-border/60">
						{snapshot.entries.map((entry) => {
							const label = entryLabel(entry);
							const goalTitle = entry.goalId ? goalTitles.get(entry.goalId) : undefined;
							const duration = entry.kind === "correction"
								? `${entry.minutes > 0 ? "+" : ""}${entry.minutes} min`
								: entry.dayMinutes === entry.minutes
									? `${entry.minutes} min`
									: `${entry.dayMinutes} of ${entry.minutes} min this day`;
							return (
								<li key={entry.id} data-entry-id={entry.id} data-entry-kind={entry.kind} className="flex flex-wrap items-start justify-between gap-2 py-2.5">
									<div className="min-w-0 flex-1 space-y-0.5">
										<p className="text-sm font-medium text-foreground">{label}</p>
										<p className="text-xs text-muted-foreground">
											{entry.kind === "external" && <>{entry.startTime ?? "No time"} · </>}
											{duration}
											{entry.subject ? ` · ${entry.subject}` : ""}
											{goalTitle ? ` · ${goalTitle}` : ""}
										</p>
										{entry.note && <p className="text-xs text-muted-foreground">{entry.note}</p>}
									</div>
									<div className="flex items-center gap-1">
										{entry.kind !== "timer" && (
											<Button
												type="button"
												size="xs"
												variant="ghost"
												className="min-h-11 px-2 text-xs text-muted-foreground"
												aria-label={`Edit ${label}`}
												disabled={busyNow}
												onClick={() => {
													if (entry.kind === "correction") openEditCorrection(entry);
													else openEditEntry(entry);
												}}
											>
												Edit
											</Button>
										)}
										<Button
											type="button"
											size="xs"
											variant="ghost"
											className="min-h-11 px-2 text-xs text-muted-foreground"
											aria-label={`Delete ${label}`}
											disabled={busyNow}
											onClick={() => void mutate({ action: "deleteEntry", id: entry.id })}
										>
											<Trash2Icon className="size-3.5" />
											Delete
										</Button>
									</div>
								</li>
							);
						})}
					</ul>
				)}
			</div>

			{loading && (
				<span className="sr-only" role="status">Refreshing learning time…</span>
			)}
		</details>
	</>;
}
