"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { CalendarDays, ChevronLeft, ChevronRight, RefreshCw } from "lucide-react";
import {
	EXERCISE_TYPE_LABELS, MATERIAL_OVERRIDE_NOTE_MAX, MATERIAL_WORTH_VALUES, STUDY_CALENDAR_BROWSER_KEY, SUBJECT_PRIORITY_VALUES,
	CALENDAR_LINK_OUTCOME_LABELS, SNAPSHOT_DAYS_AHEAD, calendarNextStep, dueFlashcardsHref,
	applyPriorityOption, completedTasks, defaultStudyCalendar, parseStudyCalendarSettings, proposeStudyPriorities, pruneCompletions, readBrowserStudyCalendar, scheduleCalendar, shiftDay,
	planKey, slotOf, subjectPlan, withDateMinutes, withSubjectPlan,
	type CalendarTask, type CalendarTaskKind, type FlashcardsDueSummary, type RecommendedAction, type DocumentSummary, type GoalWithReadiness, type MaterialWorth, type MissedSession, type PlannedSlot, type PriorityOption, type PriorityProposal,
	type StudyCalendarSettings, type StudyCourse, type StudyTopic, type SubjectCoverage, type SubjectPriority,
} from "@/src/core";
import { useNotifyHub } from "@/components/server-events";
import { todayDateKey } from "@/components/ui/study-format";
import { stashOpeningPrompt } from "@/components/opening-prompt";
import { cn } from "@/lib/utils";

const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const modes = { teach: "Learn", practice: "Practice", blind_retest: "Recall", refresh_check: "Review", mock_exam: "Mock exam" };
const kindLabels: Record<CalendarTaskKind, string> = { follow_up: "Follow-up", final_review: "Final review", mock_exam: "Mock exam" };
const worthLabels: Record<MaterialWorth, string> = {
	essential: "Essential", complementary: "Complementary", on_demand: "On demand", redundant: "Redundant", discarded: "Discarded",
};
const button = "rounded-lg border border-border px-3 py-2 text-xs font-medium hover:bg-accent disabled:opacity-40";
const dateAt = (day: string) => new Date(day + "T12:00:00");
const monday = (day: string) => shiftDay(day, -(dateAt(day).getDay() + 6) % 7);

export function StudyCalendar({ goals }: { goals: GoalWithReadiness[] }) {
	const [open, setOpen] = useState(false);
	return <section className="rounded-2xl border border-border bg-card">
		<button type="button" className="flex w-full items-center gap-3 p-4 text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
			<CalendarDays className="size-5 text-muted-foreground" />
			<span className="flex-1"><strong className="block text-sm">Study calendar</strong>
				<span className="text-xs text-muted-foreground">Optional · a suggested plan by day. Skipping a day leaves nothing pending: the plan just recalculates.</span></span>
			<span className="text-xs">{open ? "Close" : "Open"}</span>
		</button>
		{open && <CalendarBody goals={goals} />}
	</section>;
}

type CacheRecord = { cacheVersion: 1; synced: boolean; settings: StudyCalendarSettings };
type SyncState = "loading" | "saved" | "saving" | "browser";

/**
 * The browser copy. Earlier versions stored the settings here as the only copy
 * (`{ weekly, done, daysOff }`): that record counts as not yet on the server.
 * Now it is only a cache; `synced: false` marks changes the server has not confirmed.
 */
function readCache(): { settings: StudyCalendarSettings; synced: boolean } | null {
	try {
		const raw = JSON.parse(localStorage.getItem(STUDY_CALENDAR_BROWSER_KEY) ?? "null") as Partial<CacheRecord> | null;
		if (raw && raw.cacheVersion === 1) {
			const settings = readBrowserStudyCalendar(raw.settings);
			return settings ? { settings, synced: raw.synced === true } : null;
		}
		const legacy = readBrowserStudyCalendar(raw);
		return legacy ? { settings: legacy, synced: false } : null;
	} catch { return null; }
}
function writeCache(settings: StudyCalendarSettings, synced: boolean) {
	try { localStorage.setItem(STUDY_CALENDAR_BROWSER_KEY, JSON.stringify({ cacheVersion: 1, synced, settings } satisfies CacheRecord)); }
	catch { /* Local storage may be disabled; the server copy is the record. */ }
}
async function putCalendar(body: Record<string, unknown>) {
	const res = await fetch("/api/study-calendar", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
	const data = await res.json().catch(() => null) as { settings?: unknown; error?: unknown } | null;
	const parsed = parseStudyCalendarSettings(data?.settings);
	return { status: res.status, settings: parsed.ok ? parsed.settings : undefined, error: typeof data?.error === "string" ? data.error : undefined };
}

/**
 * Calendar settings kept on the server. On first load, data an earlier version
 * kept only in this browser is sent once and merged; if that fails it stays in
 * the browser and is sent again next time. Writes are queued so each one carries
 * the version it replaces; a write from a stale window is refused and the
 * latest copy is shown instead.
 */
function useCalendarSettings() {
	const [calendar, setCalendar] = useState<StudyCalendarSettings>(() => readCache()?.settings ?? defaultStudyCalendar());
	const [sync, setSync] = useState<SyncState>("loading");
	const [notice, setNotice] = useState("");
	/** updatedAt of the server record this window last saw; null when the server has none yet. */
	const stamp = useRef<string | null>(null);
	/** True while the server could not be reached: changes go as browser data, merged on arrival. */
	const offline = useRef(false);
	const queue = useRef<Promise<void>>(Promise.resolve());
	const latest = useRef<StudyCalendarSettings | null>(null);
	useEffect(() => {
		let cancelled = false;
		queue.current = (async () => {
			const local = readCache();
			try {
				const res = await fetch("/api/study-calendar", { cache: "no-store" });
				if (!res.ok) throw new Error(String(res.status));
				const view = await res.json() as { settings?: unknown; stored?: unknown };
				const parsed = parseStudyCalendarSettings(view.settings);
				if (!parsed.ok) throw new Error(parsed.error);
				let current = parsed.settings;
				stamp.current = view.stored === true ? current.updatedAt : null;
				if (local && !local.synced) {
					// Data this browser has that the server has not confirmed: sent once, merged without losing either side.
					const migrated = await putCalendar({ settings: local.settings, source: "browser" });
					if (migrated.status !== 200 || !migrated.settings) throw new Error(migrated.error);
					current = migrated.settings;
					stamp.current = current.updatedAt;
				}
				writeCache(current, true);
				offline.current = false;
				if (cancelled) return;
				setCalendar(current);
				setSync("saved");
			} catch {
				offline.current = true;
				if (cancelled) return;
				setSync("browser");
				setNotice("Could not reach LearnHarness. Showing the copy in this browser; changes stay here until they can be saved.");
			}
		})();
		return () => { cancelled = true; };
	}, []);
	const save = useCallback((change: StudyCalendarSettings) => {
		// The browser stamp lets a change made while offline win over the older server copy when it is merged later.
		const next = { ...change, done: pruneCompletions(change.done), updatedAt: new Date().toISOString() };
		setCalendar(next);
		writeCache(next, false);
		latest.current = next;
		setSync("saving");
		queue.current = queue.current.then(async () => {
			if (latest.current !== next) return; // A newer change follows and carries this one.
			try {
				const res = await putCalendar(offline.current
					? { settings: next, source: "browser" } : { settings: next, expectedUpdatedAt: stamp.current });
				if (res.status === 200 && res.settings) {
					stamp.current = res.settings.updatedAt;
					offline.current = false;
					// A newer change may already be queued: then the cache keeps that one, still unconfirmed.
					if (latest.current === next) { writeCache(res.settings, true); setCalendar(res.settings); setSync("saved"); setNotice(""); }
					return;
				}
				if (res.status === 409 && res.settings) {
					stamp.current = res.settings.updatedAt;
					writeCache(res.settings, true);
					latest.current = null;
					setCalendar(res.settings);
					setSync("saved");
					setNotice(res.error ?? "The calendar changed in another window. Showing the latest version.");
					return;
				}
				throw new Error(res.error);
			} catch (err) {
				offline.current = true;
				setSync("browser");
				setNotice((err instanceof Error && err.message ? err.message + " " : "") +
					"Not saved to LearnHarness yet. Kept in this browser and sent again next time.");
			}
		});
	}, []);
	/**
	 * Takes session links and plan history from a server copy. They are written by the server only, so
	 * they never conflict with the learner's own edits, which stay as they are.
	 */
	const adopt = useCallback((server: StudyCalendarSettings) => {
		setCalendar(prev => {
			const { links: _l, history: _h, ...own } = prev;
			return { ...own, ...(server.links ? { links: server.links } : {}), ...(server.history ? { history: server.history } : {}) };
		});
	}, []);
	/** Re-reads the server copy, which also re-judges recent sessions from their evidence. */
	const reload = useCallback(async () => {
		try {
			const res = await fetch("/api/study-calendar", { cache: "no-store" });
			if (!res.ok) return;
			const view = await res.json() as { settings?: unknown };
			const parsed = parseStudyCalendarSettings(view.settings);
			if (parsed.ok) adopt(parsed.settings);
		} catch { /* The next reload retries. */ }
	}, [adopt]);
	return { calendar, save, sync, notice, adopt, reload };
}

/** Re-reads the plan when sessions, memory or exams change elsewhere (no-op outside the app shell). */
function useCalendarRefresh(onChange: (memory: boolean) => void) {
	const hub = useNotifyHub();
	const ref = useRef(onChange);
	ref.current = onChange;
	useEffect(() => {
		if (!hub) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let memory = false;
		const later = (changedMemory: boolean) => {
			memory ||= changedMemory;
			clearTimeout(timer);
			timer = setTimeout(() => { const m = memory; memory = false; ref.current(m); }, 1500);
		};
		const offs = [hub.subscribe("learner-memory-changed", () => later(true)), hub.subscribe("exam-sim-changed", () => later(true)),
			hub.subscribe("goals-changed", () => later(false))];
		return () => { clearTimeout(timer); offs.forEach(off => off()); };
	}, [hub]);
}

function CalendarBody({ goals }: { goals: GoalWithReadiness[] }) {
	const router = useRouter();
	const [today, setToday] = useState(() => todayDateKey());
	const [day, setDay] = useState(today);
	const [view, setView] = useState<"Day" | "Week" | "Month">("Week");
	const [courses, setCourses] = useState<StudyCourse[]>([]);
	const [progress, setProgress] = useState("");
	const [error, setError] = useState("");
	const [launching, setLaunching] = useState(false);
	const [revision, setRevision] = useState(0);
	const [applied, setApplied] = useState("");
	const { calendar, save, sync, notice, adopt, reload } = useCalendarSettings();
	const editable = sync !== "loading";
	useCalendarRefresh(memory => { void reload(); if (memory) setRevision(n => n + 1); });
	// The app's single next step and the due flashcards, from the same snapshot as the dashboard.
	const [advice, setAdvice] = useState<{ next?: RecommendedAction; flashcards?: FlashcardsDueSummary }>({});
	useEffect(() => {
		let cancelled = false;
		fetch("/api/learner/recommendations", { cache: "no-store" })
			.then(res => res.ok ? res.json() : null)
			.then((body: { recommendations?: Record<string, RecommendedAction[]>; flashcards?: FlashcardsDueSummary } | null) => {
				if (!cancelled && body) setAdvice({ next: body.recommendations?.["45"]?.[0], flashcards: body.flashcards });
			})
			.catch(() => { /* The calendar plans without it. */ });
		return () => { cancelled = true; };
	}, [revision, today]);
	useEffect(() => {
		const timer = setInterval(() => {
			const next = todayDateKey();
			if (next !== today) { setDay(next); setToday(next); }
		}, 30000);
		return () => clearInterval(timer);
	}, [today]);
	useEffect(() => {
		const controller = new AbortController();
		const { signal } = controller;
		async function load() {
			setCourses([]);
			setError("");
			const failures: string[] = [];
			for (const [i, { goal }] of goals.entries()) {
				setProgress(`Reading ${goal.subject} · ${i + 1} of ${goals.length}`);
				try {
					const res = await fetch(`/api/goals/${encodeURIComponent(goal.id)}/study-course`, { signal, cache: "no-store" });
					if (!res.ok) throw new Error(String(res.status));
					const course: StudyCourse = await res.json();
					if (signal.aborted) return;
					setCourses(prev => [...prev, { ...course, goalId: goal.id }]);
				} catch {
					if (signal.aborted) return;
					failures.push(goal.subject);
				}
			}
			if (failures.length) setError("Could not load " + failures.join(", ") + ". Refresh to retry.");
			setProgress("");
		}
		void load();
		return () => controller.abort();
	}, [goals, revision, today]);

	const plan = useMemo(() => ({ topics: courses.flatMap(c => c.topics), documents: courses.flatMap(c => c.documents),
		start: today, settings: calendar, examPrep: true, flashcardsDue: advice.flashcards?.enabled ? advice.flashcards.dueNow : 0,
		nextStep: calendarNextStep(advice.next), flexible: true }), [courses, calendar, today, advice]);
	const { days, pending, missed, nextStep } = useMemo(() => scheduleCalendar(plan), [plan]);
	const completions = useMemo(() => completedTasks(calendar), [calendar]);
	// What is planned for today and the next days is recorded on the server, so a session not done by then
	// is reported as missed instead of silently moving forward.
	const snapshotSent = useRef("");
	useEffect(() => {
		if (sync !== "saved" || progress || !courses.length) return;
		const planned: Record<string, PlannedSlot[]> = {};
		for (const d of days.slice(0, SNAPSHOT_DAYS_AHEAD)) planned[d.date] = d.tasks.slice(0, 30).map(slotOf);
		const signature = today + JSON.stringify(planned);
		if (snapshotSent.current === signature) return;
		snapshotSent.current = signature;
		void fetch("/api/study-calendar", { method: "POST", headers: { "content-type": "application/json" },
			body: JSON.stringify({ action: "snapshot", today, days: planned }) })
			.then(res => res.ok ? res.json() : null)
			.then((body: { settings?: unknown } | null) => {
				const parsed = parseStudyCalendarSettings(body?.settings);
				if (parsed.ok && parsed.settings.history) adopt(parsed.settings);
			})
			.catch(() => { snapshotSent.current = ""; });
	}, [sync, progress, courses.length, days, today, adopt]);
	const proposal = useMemo(() => pending.length && !progress ? proposeStudyPriorities(plan) : null, [plan, pending.length, progress]);
	const selected = days.find(d => d.date === day);
	const start = view === "Month" ? monday(day.slice(0, 7) + "-01") : monday(day);
	const dates = Array.from({ length: view === "Month" ? 42 : 7 }, (_, i) => shiftDay(start, i));
	const onDate = (date: string) => goals.filter(g => g.goal.examDate === date);
	const total = (tasks: CalendarTask[]) => tasks.reduce((sum, t) => sum + t.minutes, 0);
	const completed = [...completions].filter(([, d]) => d.date === day);
	const reopenedHere = Object.entries(calendar.links ?? {}).filter(([id, l]) => l.date === day && (calendar.reopened ?? []).includes(id));
	const dayOff = calendar.daysOff.includes(day);
	const weekdayDefault = calendar.weekly[(dateAt(day).getDay() + 6) % 7] ?? 0;
	const custom = Object.hasOwn(calendar.dateMinutes, day);
	const move = (offset: number) => {
		const next = dateAt(day);
		if (view === "Month") next.setMonth(next.getMonth() + offset, 1);
		else next.setDate(next.getDate() + offset * (view === "Week" ? 7 : 1));
		setDay(todayDateKey(next));
	};
	function apply(option: PriorityOption) {
		save(applyPriorityOption(calendar, option));
		setApplied(`Applied: ${option.title}. Undo it from Availability › Subjects.`);
	}
	async function rate(goalId: string, doc: DocumentSummary, worth: MaterialWorth | null, note: string) {
		const res = await fetch(`/api/goals/${encodeURIComponent(goalId)}/material-review`, {
			method: "PATCH", headers: { "content-type": "application/json" },
			body: JSON.stringify({ sourceId: doc.id, worth, ...(worth && note.trim() ? { note: note.trim() } : {}) }),
		});
		if (!res.ok) {
			const failure = await res.json().catch(() => null) as { error?: string } | null;
			throw new Error(failure?.error ?? "Could not save the rating.");
		}
		// The rating changes which files feed each topic: re-read only this subject.
		const fresh = await fetch(`/api/goals/${encodeURIComponent(goalId)}/study-course`, { cache: "no-store" });
		if (!fresh.ok) { setRevision(n => n + 1); return; }
		const course: StudyCourse = await fresh.json();
		setCourses(prev => prev.map(c => c.goalId === goalId ? { ...course, goalId } : c));
	}
	async function launch(task: CalendarTask) {
		setLaunching(true);
		const calendarTask = { id: task.id, date: today, minutes: task.minutes, subject: task.topic.subject.slice(0, 300),
			title: task.topic.node.title.slice(0, 300), ...(task.kind ? { kind: task.kind } : {}), status: task.topic.status };
		if (task.examFollowUp) {
			try {
				// A task missed in a mock exam: the exam's own follow-up launch, with the calendar link.
				const res = await fetch(`/api/exams/simulations/${encodeURIComponent(task.examFollowUp.simId)}/follow-up`, {
					method: "POST", headers: { "content-type": "application/json" },
					body: JSON.stringify({ taskId: task.examFollowUp.examTaskId, mode: "practice", calendarTask }),
				});
				if (!res.ok) throw new Error();
				const chat = await res.json();
				if (chat.openingPrompt) stashOpeningPrompt(chat.chatId, chat.openingPrompt, chat.resumed);
				router.push("/chat/" + chat.chatId);
			} catch { setError("Could not start this follow-up. Refresh and retry."); }
			finally { setLaunching(false); }
			return;
		}
		if (task.mode === "mock_exam") {
			try {
				// The existing exam simulation: its grading and the results saved to memory complete this task and replan.
				const res = await fetch("/api/exams/simulations", {
					method: "POST", headers: { "content-type": "application/json" },
					body: JSON.stringify({ goalId: task.topic.goalId, subject: task.topic.subject, sourceMode: "goal_scope", durationMinutes: task.minutes, calendarTask }),
				});
				const payload = await res.json().catch(() => ({})) as { simulation?: { id: string }; error?: string };
				if (!res.ok || !payload.simulation) throw new Error(payload.error ?? "");
				router.push("/exams/sim/" + payload.simulation.id);
			} catch (err) {
				setError(`Could not create the mock exam.${err instanceof Error && err.message ? " " + err.message : ""} Check that an AI model is connected in Settings, then retry.`);
			} finally { setLaunching(false); }
			return;
		}
		try {
			const res = await fetch(`/api/goals/${encodeURIComponent(task.topic.goalId)}/sessions`, {
				method: "POST", headers: { "content-type": "application/json" },
				body: JSON.stringify({ nodeId: task.topic.node.id, mode: task.mode, preferExam: task.source?.kind === "exam",
					plannedSession: plannedSessionBody(task), calendarTask }),
			});
			if (!res.ok) throw new Error();
			const chat = await res.json();
			if (chat.openingPrompt) stashOpeningPrompt(chat.chatId, chat.openingPrompt, chat.resumed);
			router.push("/chat/" + chat.chatId);
		} catch { setError("Could not start this lesson. Refresh and retry."); }
		finally { setLaunching(false); }
	}
	return <div className="space-y-4 border-t border-border p-4">
		<div className="flex flex-wrap items-center gap-2">
			<button className={button} onClick={() => setDay(today)}>Today</button>
			<button className={button} aria-label="Previous period" onClick={() => move(-1)}><ChevronLeft size={14} /></button>
			<strong className="text-sm">{dateAt(day).toLocaleDateString(undefined, { month: "long", year: "numeric" })}</strong>
			<button className={button} aria-label="Next period" onClick={() => move(1)}><ChevronRight size={14} /></button>
			<div className="flex flex-1 justify-end gap-1">{(["Day", "Week", "Month"] as const).map(v =>
				<button key={v} aria-pressed={view === v} className={cn(button, view === v && "bg-accent")} onClick={() => setView(v)}>{v}</button>)}</div>
			<button className={button} aria-label="Refresh study calendar" onClick={() => setRevision(n => n + 1)}><RefreshCw size={14} /></button>
		</div>
		<details className="text-xs"><summary className="cursor-pointer">Availability · {calendar.weekly.reduce((a,b) => a+b, 0)} min/week</summary>
			<div className="mt-3 grid grid-cols-4 gap-2 sm:grid-cols-7">{weekdays.map((label, i) =>
				<label key={label}>{label}<input type="number" min={0} max={1440} aria-label={label + " minutes"} className="mt-1 w-full rounded-md border border-border bg-background p-2"
					value={calendar.weekly[i]} disabled={!editable} onChange={e => save({ ...calendar, weekly: calendar.weekly.map((v, j) => i === j ? clampMinutes(e.target.value) : v) })} /></label>)}</div>
			<p className="mt-2 text-muted-foreground">Minutes per day across all subjects. Use 0 for a day off, or set the minutes of one date from its day. Availability, plan choices and checkmarks are saved with your LearnHarness data.</p>
			<SubjectSettings goals={goals} courses={courses} calendar={calendar} disabled={!editable} onChange={save} />
		</details>
		<p role="status" className="text-xs text-muted-foreground">{sync === "loading" ? "Loading your calendar settings…" : sync === "saving" ? "Saving…" : sync === "browser" ? "Saved in this browser only" : ""}</p>
		{notice && <p role="alert" className="text-xs text-warning">{notice}</p>}
		{progress && <p role="status" className="text-xs">{progress}</p>}
		{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
		{!progress && !!missed.length && <MissedPanel missed={missed} days={days} pending={pending} />}
		{!progress && nextStep && !nextStep.first && day === today && <p className="text-xs text-muted-foreground">
			Recommended next step: {nextStep.step.title}. {nextStep.reason}{nextStep.date ? ` Planned for ${nextStep.date}.` : ""}</p>}
		{!!advice.flashcards?.enabled && advice.flashcards.dueNow > 0 && <p className="text-xs">
			Flashcards: {advice.flashcards.dueNow} due{advice.flashcards.overdueCount ? `, ${advice.flashcards.overdueCount} overdue` : ""} ·{" "}
			<a className="underline" href={dueFlashcardsHref}>Review in Flashcards</a>
			<span className="text-muted-foreground"> · their timing comes from the flashcards schedule, not the calendar</span></p>}
		{view !== "Day" && <div className="grid grid-cols-7 gap-1">
			{weekdays.map(w => <div key={w} className="text-center text-xs text-muted-foreground">{w}</div>)}
			{dates.map(date => {
				const slot = days.find(d => d.date === date);
				const exams = onDate(date);
				return <button key={date} aria-label={date} aria-pressed={day === date} onClick={() => setDay(date)}
					className={cn("min-w-0 rounded-lg border p-1 text-left sm:p-2", date === day ? "border-foreground bg-accent" : "border-border", date < today && "opacity-60")}>
					<span className={cn("block text-xs", date === today && "font-bold underline")}>{Number(date.slice(-2))}</span>
					{exams.map(e => <span className="block truncate text-xs font-semibold text-warning" key={e.goal.id}>Exam · {e.goal.subject}</span>)}
					{slot && <span className="block text-[10px] text-muted-foreground">{slot.available ? total(slot.tasks) + "m" : "Off"}
						{Object.hasOwn(calendar.dateMinutes, date) && !calendar.daysOff.includes(date) && <span title={`${slot.available} min set for this date`}> · {slot.available}m set</span>}</span>}
					{slot?.tasks.slice(0, 2).map(t => <span className="block truncate text-[11px] font-medium" key={t.id}>{t.topic.subject}</span>)}
					{!!slot && slot.tasks.length > 2 && <span className="text-xs">+{slot.tasks.length - 2}</span>}
				</button>;
			})}
		</div>}
		<div className="flex flex-wrap items-center justify-between gap-2">
			<h3 className="text-sm font-semibold">{dateAt(day).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })} · {total(selected?.tasks ?? [])} min pending</h3>
			{selected && <button className={button} disabled={!editable} onClick={() => save({ ...calendar, daysOff: dayOff ? calendar.daysOff.filter(d => d !== day) : [...calendar.daysOff, day] })}>{dayOff ? "Restore day" : "Take day off"}</button>}
		</div>
		{selected && !dayOff && <div className="flex flex-wrap items-center gap-2 text-xs">
			<label className="flex items-center gap-2">Minutes on this day
				<input type="number" min={0} max={1440} aria-label={`Minutes on ${day}`} className="w-20 rounded-md border border-border bg-background p-1"
					disabled={!editable} value={selected.available} onChange={e => save(withDateMinutes(calendar, day, clampMinutes(e.target.value)))} /></label>
			<span className="text-muted-foreground">{custom ? `Set for this date · usual ${weekdays[(dateAt(day).getDay() + 6) % 7]}: ${weekdayDefault} min` : `Usual ${weekdays[(dateAt(day).getDay() + 6) % 7]} time`}</span>
			{custom && <button className={button} disabled={!editable} onClick={() => save(withDateMinutes(calendar, day, null))}>Use usual time</button>}
		</div>}
		{onDate(day).map(g => <p key={g.goal.id} className="text-sm font-medium">Exam · {g.goal.title}</p>)}
		{!progress && !selected?.tasks.length && <p className="text-xs text-muted-foreground">{selected ? "No study sessions pending." : "Outside the next 366 days."}</p>}
		{selected?.tasks.map(t => <article key={t.id} className="space-y-2 rounded-xl border border-border p-3">
			<div className="flex flex-wrap items-center gap-2">
				<div className="min-w-0 flex-1"><span className="text-xs text-muted-foreground">{t.topic.subject} · {modes[t.mode]} · {t.minutes} min{t.kind && t.kind !== "mock_exam" ? ` · ${kindLabels[t.kind]}` : ""}</span>
					<h4 className="text-sm font-medium">{t.topic.node.title}</h4></div>
				<button className={button} disabled={launching || !!progress} onClick={() => void launch(t)}
					title={day > today ? "Start this session now, ahead of schedule" : undefined}>{t.mode === "mock_exam" ? "Start mock exam" : day > today ? "Start now" : "Start"}</button>
				<button className={button} title="Mark done by hand. Sessions started here are completed from their results." disabled={day !== today || !!progress || !editable} onClick={() => save({ ...calendar, done: { ...calendar.done, [t.id]: { date: today, minutes: t.minutes, subject: t.topic.subject.slice(0, 300), title: t.topic.node.title.slice(0, 300) } } })}>Done</button>
			</div>
			{t.missedOn && <p className="text-xs font-medium text-warning">Missed on {t.missedOn} · rescheduled first</p>}
			{calendar.links?.[t.id] && <p className="text-xs text-muted-foreground">
				{CALENDAR_LINK_OUTCOME_LABELS[calendar.links[t.id]!.outcome]} · {calendar.links[t.id]!.kind === "exam_sim" ? "mock exam" : "session"} started {calendar.links[t.id]!.date}
				{calendar.links[t.id]!.summary ? ` · ${calendar.links[t.id]!.summary}` : ""}
				{(calendar.reopened ?? []).includes(t.id) ? " · reopened by you" : " · it completes this task once there is enough evidence"}</p>}
			<p className="text-xs text-muted-foreground">{t.reason} · {t.topic.examStats?.totalSittings
				? `in ${t.topic.examStats.sittings}/${t.topic.examStats.totalSittings} past exams · ${percent(t.topic.examStats.weight)} of exam ${t.topic.examStats.weightBasis === "exercises" ? "exercises" : "points"}`
				: `${t.topic.exams} matching exam files`} · {t.topic.status.replaceAll("_", " ")}</p>
			<SessionSpec task={t} />
			{t.source ? <details className="break-words text-xs"><summary className="cursor-pointer">All matching files · {t.topic.sources.length}</summary>
				{t.topic.sources.map(s => <p className="mt-2" key={s.id}>{s.kind} · {s.path}{s.page ? " · p. " + s.page : ""} · {s.reason}{s.exercise && " · " + s.exercise}{s.points !== undefined && " · " + s.points + " pts"}</p>)}</details> :
				<p className="text-xs text-warning">No matching material found. Check the course files.</p>}
		</article>)}
		{completed.map(([id, c]) => {
			const own = calendar.done[id];
			const link = calendar.links?.[id];
			if (c.by === "learner" && own) return <div className="flex items-center justify-between gap-2 text-xs" key={id}>
				<span>✓ {own.subject} · {own.title} · {own.minutes} min · <span className="text-muted-foreground">marked done by you</span></span>
				<button className={button} disabled={!editable} onClick={() => { const done = { ...calendar.done }; delete done[id]; save({ ...calendar, done }); }}>Undo</button></div>;
			if (!link) return null;
			// Done is activity; the result next to it is proficiency, and only independent evidence passes.
			return <div className="flex items-center justify-between gap-2 text-xs" key={id}>
				<span>✓ {link.subject} · {link.title} · {link.minutes} min · done in your {link.kind === "exam_sim" ? "mock exam" : "session"} · result:{" "}
					<strong className={cn(link.outcome === "passed" ? "text-success" : link.outcome === "not_passed" && "text-warning")}>{link.outcome === "passed"
						? "passed with independent work" : link.outcome === "not_passed" ? "not passed" : "no independent evidence yet"}</strong>
					<span className="text-muted-foreground">{link.summary ? ` · ${link.summary}` : ""}
						{link.outcome === "not_passed" ? " · a follow-up is planned" : link.easy && link.outcome === "passed" ? " · plain practice skipped" : ""}</span></span>
				<button className={button} disabled={!editable} title="Count this session as not done"
					onClick={() => save({ ...calendar, reopened: [...(calendar.reopened ?? []), id] })}>Reopen</button></div>;
		})}
		{reopenedHere.map(([id, link]) => <div className="flex items-center justify-between gap-2 text-xs" key={id}>
			<span>{link.subject} · {link.title} · <span className="text-muted-foreground">{CALENDAR_LINK_OUTCOME_LABELS[link.outcome]} in your session, reopened by you</span></span>
			<button className={button} disabled={!editable} onClick={() => save({ ...calendar, reopened: (calendar.reopened ?? []).filter(r => r !== id) })}>Count it again</button></div>)}
		{applied && <p role="status" className="text-xs">{applied}</p>}
		{!progress && !!pending.length && <UnscheduledTopics pending={pending} disabled={launching} onStart={t => void launch(t)} />}
		{!!pending.length && <PriorityPanel pending={pending} proposal={proposal} disabled={!editable} onApply={apply} />}
		<ExamAnalysisSection courses={courses} loading={!!progress} />
		<details className="text-xs"><summary className="cursor-pointer">Material review · {courses.reduce((n,c) => n+c.documents.length,0)} files</summary>
			<p className="mt-2 text-muted-foreground">Ratings decide which files feed the plan. Redundant and discarded files are left out; essential ones come first. Files are never deleted.</p>
			<div className="mt-2 max-h-96 overflow-auto">{courses.map((c,i) => <div key={c.goalId ?? i}>{c.documents.map(d =>
				<MaterialRow key={d.id + (d.override?.updatedAt ?? "")} doc={d} disabled={!c.goalId}
					onSave={(worth, note) => rate(c.goalId!, d, worth, note)} />)}</div>)}</div>
		</details>
	</div>;
}

/** Sessions planned for past days that were not done, and where each one went. */
function MissedPanel({ missed, days, pending }: { missed: MissedSession[]; days: { date: string; tasks: CalendarTask[] }[]; pending: CalendarTask[] }) {
	const when = new Map(days.flatMap(d => d.tasks.map(t => [t.id, d.date] as const)));
	const unscheduled = new Set(pending.map(t => t.id));
	return <details className="rounded-lg border border-warning/60 p-3 text-xs" aria-label="Missed sessions">
		<summary className="cursor-pointer font-semibold">Missed: {missed.length} · rescheduled first{missed.some(m => unscheduled.has(m.taskId)) ? ", some do not fit before the exam" : ""}</summary>
		<ul className="mt-2 space-y-1">{missed.map(m => <li key={m.taskId + m.date}>
			{m.date} · {m.slot.subject} · {m.slot.title} · {modes[m.slot.mode]}{m.slot.kind && m.slot.kind !== "mock_exam" ? ` (${kindLabels[m.slot.kind].toLowerCase()})` : ""} · {" "}
			{when.has(m.taskId) ? <span>moved to {when.get(m.taskId)}</span> : unscheduled.has(m.taskId)
				? <span className="text-warning">does not fit before the exam, see the options below</span> : <span>beyond the planned days</span>}</li>)}</ul>
	</details>;
}

/** Topics with a session that does not fit before the exam: each can still be started now, with its full plan. */
function UnscheduledTopics({ pending, disabled, onStart }: { pending: CalendarTask[]; disabled: boolean; onStart: (task: CalendarTask) => void }) {
	const first = new Map<string, CalendarTask>();
	for (const t of pending) {
		const key = t.mode === "mock_exam" ? t.id : planKey(t.topic.goalId, t.topic.node.id);
		if (!first.has(key)) first.set(key, t);
	}
	const tasks = [...first.values()];
	return <section aria-label="Not scheduled before the exam" className="space-y-2 rounded-lg border border-border p-3 text-xs">
		<h3 className="text-sm font-semibold">Not scheduled before the exam · {tasks.length} topic{tasks.length === 1 ? "" : "s"}</h3>
		<p className="text-muted-foreground">These do not fit in your time before the exam. You can still start any of them now: the session gets its full plan.</p>
		<ul className="space-y-2">{tasks.map(t => <li key={t.id} className="flex flex-wrap items-center gap-2">
			<span className="min-w-0 flex-1 break-words"><strong>{t.topic.node.title}</strong>
				<span className="text-muted-foreground"> · {t.topic.subject} · {modes[t.mode]} · {t.minutes} min</span></span>
			<button className={button} disabled={disabled} onClick={() => onStart(t)}
				aria-label={`Start now: ${t.topic.node.title}`}>{t.mode === "mock_exam" ? "Start mock exam" : "Start now"}</button>
		</li>)}</ul>
	</section>;
}

const clampMinutes = (value: string) => Math.min(1440, Math.max(0, Math.round(Number(value) || 0)));
const priorityLabels: Record<SubjectPriority, string> = { high: "High", normal: "Normal", low: "Low" };

/** Include or leave out each subject, set its priority, and undo plan changes made to fit the time. */
function SubjectSettings({ goals, courses, calendar, disabled, onChange }: {
	goals: GoalWithReadiness[]; courses: StudyCourse[]; calendar: StudyCalendarSettings; disabled: boolean;
	onChange: (next: StudyCalendarSettings) => void;
}) {
	if (!goals.length) return null;
	return <div className="mt-3 space-y-2">
		<strong className="block">Subjects</strong>
		{goals.map(({ goal }) => {
			const plan = subjectPlan(calendar, goal.id);
			const titles = new Map((courses.find(c => c.goalId === goal.id)?.topics ?? []).map(t => [t.node.id, t.node.title]));
			const names = (ids: string[]) => ids.map(id => titles.get(id) ?? id).join(", ");
			return <div key={goal.id} className="flex flex-wrap items-center gap-2 border-t border-border pt-2">
				<label className="flex min-w-0 flex-1 items-center gap-2"><input type="checkbox" checked={plan.included} disabled={disabled}
					aria-label={`Include ${goal.subject}`} onChange={e => onChange(withSubjectPlan(calendar, goal.id, { included: e.target.checked }))} />
					<span className="truncate">{goal.subject}{goal.examDate ? ` · exam ${goal.examDate}` : ""}</span></label>
				<select aria-label={`Priority for ${goal.subject}`} className="rounded-md border border-border bg-background p-1" value={plan.priority}
					disabled={disabled || !plan.included} onChange={e => onChange(withSubjectPlan(calendar, goal.id, { priority: e.target.value as SubjectPriority }))}>
					{SUBJECT_PRIORITY_VALUES.map(p => <option key={p} value={p}>{priorityLabels[p]} priority</option>)}
				</select>
				{(plan.droppedNodeIds.length > 0 || plan.shortenedNodeIds.length > 0) && <p className="w-full text-muted-foreground">
					{plan.droppedNodeIds.length > 0 && <span>Left out: {names(plan.droppedNodeIds)}. </span>}
					{plan.shortenedNodeIds.length > 0 && <span>Short reviews: {names(plan.shortenedNodeIds)}. </span>}
					<button className={cn(button, "ml-1 px-2 py-1")} disabled={disabled}
						onClick={() => onChange(withSubjectPlan(calendar, goal.id, { droppedNodeIds: [], shortenedNodeIds: [] }))}>Restore full plan</button>
				</p>}
			</div>;
		})}
	</div>;
}

const formatMinutes = (n: number) => n >= 60 ? `${Math.floor(n / 60)} h${n % 60 ? ` ${n % 60} min` : ""}` : `${n} min`;

/** What does not fit, how much of each subject does, and concrete ways to make it fit. */
function PriorityPanel({ pending, proposal, disabled, onApply }: {
	pending: CalendarTask[]; proposal: PriorityProposal | null; disabled: boolean; onApply: (option: PriorityOption) => void;
}) {
	const unscheduled = pending.reduce((sum, t) => sum + t.minutes, 0);
	return <section aria-label="Time does not fit" className="space-y-3 rounded-lg border border-warning/60 p-3 text-xs">
		<h3 className="text-sm font-semibold">{pending.length} sessions do not fit · {formatMinutes(unscheduled)} unscheduled</h3>
		<p className="text-muted-foreground">No session is scheduled on or after its exam. Choose what matters most, or add time.</p>
		{!!proposal?.missedUnscheduled.length && <p className="font-medium">{proposal.missedUnscheduled.length} missed session{proposal.missedUnscheduled.length === 1 ? "" : "s"} no longer fit before the exam: {proposal.missedUnscheduled.map(m => `${m.slot.subject} · ${m.slot.title}`).join(", ")}. Topics with missed sessions are kept out of the "leave out" options.</p>}
		{proposal && <>
			<div className="space-y-1">{proposal.coverage.filter(c => c.plannedMinutes > 0 || c.topicsLeftOut > 0).map(c => <CoverageRow key={c.goalId} coverage={c} />)}</div>
			{!!proposal.options.length && <div className="space-y-2">
				<strong className="block">Options</strong>
				{proposal.options.map(o => {
					const own = o.projected.find(p => p.goalId === o.goalId);
					const others = o.projected.filter(p => p.goalId !== o.goalId &&
						Math.round(p.coverage * 100) !== Math.round((proposal.coverage.find(c => c.goalId === p.goalId)?.coverage ?? 0) * 100));
					return <div key={o.id} className="flex flex-wrap items-start gap-2 rounded-md border border-border p-2">
						<div className="min-w-0 flex-1 break-words">
							<p className="font-medium">{o.title}</p>
							<p className="text-muted-foreground">{o.detail}</p>
							<p>{o.kind === "add_time" ? `Adds ${formatMinutes(o.minutes)}` : `Frees ${formatMinutes(o.minutes)}`}
								{own && ` · ${o.subject} would reach ${percent(own.coverage)} coverage`}
								{others.map(p => ` · ${p.subject} ${percent(p.coverage)}`).join("")}</p>
						</div>
						<button className={button} disabled={disabled} onClick={() => onApply(o)} aria-label={`Apply: ${o.title}`}>Apply</button>
					</div>;
				})}
			</div>}
			<details><summary className="cursor-pointer">Topic priorities · {proposal.ranking.length}</summary>
				<p className="mt-1 text-muted-foreground">Ranked by exam date, weight in past exams, how much is left to learn and the worth of the material.</p>
				<ol className="mt-1 max-h-72 list-decimal space-y-1 overflow-auto pl-5">{proposal.ranking.map(r =>
					<li key={r.goalId + r.nodeId} className="break-words"><strong>{r.subject} · {r.title}</strong> · {r.pendingMinutes} min
						{r.unscheduledMinutes ? ` (${r.unscheduledMinutes} min do not fit)` : ""}
						<span className="text-muted-foreground"> · {r.reasons.join(" · ")}</span></li>)}</ol>
			</details>
		</>}
		<details><summary className="cursor-pointer">Unscheduled sessions</summary>
			{pending.map(t => <p key={t.id}>{t.topic.subject} · {t.topic.node.title} · {modes[t.mode]} · {t.minutes} min</p>)}
		</details>
	</section>;
}

function CoverageRow({ coverage: c }: { coverage: SubjectCoverage }) {
	return <div>
		<p className="flex flex-wrap justify-between gap-x-2"><span><strong>{c.subject}</strong>{c.deadline ? ` · exam ${c.deadline}` : ""}</span>
			<span>{percent(c.coverage)} fits · {formatMinutes(c.scheduledMinutes)} of {formatMinutes(c.plannedMinutes)}
				{c.topicsLeftOut ? ` · ${c.topicsLeftOut} topic${c.topicsLeftOut === 1 ? "" : "s"} left out` : ""}</span></p>
		<div aria-hidden className="mt-1 h-1 rounded bg-muted"><div className="h-1 rounded bg-foreground/60" style={{ width: percent(Math.min(1, c.coverage)) }} /></div>
	</div>;
}

/** The spec the server stores on the session. Only ids, pages and exercises travel; the server resolves paths and grants. */
function plannedSessionBody(task: CalendarTask) {
	return {
		objective: task.objective, passCriterion: task.passCriterion, priorReview: task.priorReview,
		...(task.priorReviewTargets?.length ? { priorReviewTargets: task.priorReviewTargets.map(t => ({ item: t.item, nodeId: t.nodeId })) } : {}),
		sources: task.sources.map(s => ({ sourceId: s.id, role: s.role, ...(s.pages ? { pages: s.pages } : {}), ...(s.exercises ? { exercises: s.exercises } : {}) })),
	};
}

function SessionSpec({ task }: { task: CalendarTask }) {
	return <dl className="grid gap-1 break-words text-xs sm:grid-cols-[auto_1fr] sm:gap-x-3">
		<dt className="font-medium">Objective</dt><dd>{task.objective}</dd>
		<dt className="font-medium">Review first</dt>
		<dd>{task.priorReview.length ? <ul className="list-disc pl-4">{task.priorReview.map(r => <li key={r}>{r}</li>)}</ul>
			: <span className="text-muted-foreground">{task.mode === "blind_retest" ? "Nothing. Answer from memory." : "Nothing to review first."}</span>}</dd>
		<dt className="font-medium">Pass when</dt><dd>{task.passCriterion}</dd>
		<dt className="font-medium">Sources</dt>
		<dd>{task.sources.length ? <ul className="space-y-0.5">{task.sources.map(s => <li key={s.id}>
			{s.role === "exercise" ? "Exercise" : "Read"} · {s.path.split("/").pop()}{s.pages?.length ? " · p. " + s.pages.join(", ") : ""}{s.exercises?.length ? " · " + s.exercises.join(", ") : ""}
		</li>)}</ul> : <span className="text-warning">No source planned. The tutor will search the course files.</span>}</dd>
	</dl>;
}

const percent = (share: number) => Math.round(share * 100) + "%";
const trendLabels = { rising: "rising", steady: "steady", falling: "falling", unknown: "" };

function ExamAnalysisSection({ courses, loading }: { courses: StudyCourse[]; loading: boolean }) {
	const sittings = courses.reduce((n, c) => n + (c.examAnalysis?.sittings.length ?? 0), 0);
	return <details className="text-xs"><summary className="cursor-pointer">Exam analysis · {sittings} past exam{sittings === 1 ? "" : "s"}</summary>
		<p className="mt-2 text-muted-foreground">How often each topic appears in past exams, its share of the marks, the usual kind of exercise and how hard it is. Heavily assessed topics get extra past-exam practice.</p>
		{!courses.length && !loading && <p className="mt-2 text-muted-foreground">No subjects loaded.</p>}
		{courses.map((c, i) => <ExamAnalysisCourse key={c.goalId ?? i} course={c} />)}
	</details>;
}

function ExamAnalysisCourse({ course }: { course: StudyCourse }) {
	const subject = course.topics[0]?.subject ?? "This subject";
	const summary = course.examAnalysis;
	const titles = new Map(course.topics.map(t => [t.node.id, t.node.title]));
	if (!summary?.sittings.length) return <p className="mt-2 border-t border-border pt-2">
		<strong>{subject}</strong> · <span className="text-muted-foreground">No past exams found. Add past papers to the course files to weigh topics by how they are assessed.</span></p>;
	const topics = course.topics.filter((t): t is StudyTopic & { examStats: NonNullable<StudyTopic["examStats"]> } => !!t.examStats)
		.sort((a, b) => b.examStats.weight - a.examStats.weight || b.examStats.frequency - a.examStats.frequency);
	const seen = topics.filter(t => t.examStats.exercises > 0);
	const unseen = topics.length - seen.length;
	const basis = summary.weightBasis === "exercises" ? "of exercises" : "of points";
	return <div className="mt-2 space-y-1 border-t border-border pt-2">
		<p className="break-words"><strong>{subject}</strong> · {summary.sittings.length} sittings ({summary.sittings.map(s => s.label).join(", ")}) · {summary.exercises} exercises
			{summary.unmatched ? ` · ${summary.unmatched} not matched to a topic` : ""}
			{summary.duplicates ? ` · ${summary.duplicates} found in two files, counted once` : ""}
			{summary.weightBasis === "mixed" ? " · some exercises have no printed points; they count as the paper's average" : ""}</p>
		<ul className="space-y-2">{seen.map(t => {
			const s = t.examStats;
			const trend = trendLabels[s.trend];
			return <li key={t.node.id} className="min-w-0 break-words rounded-lg border border-border p-2">
				<div className="flex flex-wrap items-baseline justify-between gap-x-2">
					<strong className="min-w-0">{t.node.title}</strong>
					<span className="font-semibold">{percent(s.weight)} {basis}</span>
				</div>
				<div aria-hidden className="mt-1 h-1 rounded bg-muted"><div className="h-1 rounded bg-foreground/60" style={{ width: percent(Math.min(1, s.weight)) }} /></div>
				<p className="mt-1 text-muted-foreground">In {s.sittings}/{s.totalSittings} sittings · {s.exercises} exercise{s.exercises === 1 ? "" : "s"}
					{s.lastSitting ? ` · last ${s.lastSitting}` : ""}{trend ? ` · ${trend}` : ""}</p>
				<p>{s.types.slice(0, 3).map(x => `${EXERCISE_TYPE_LABELS[x.type]} ${percent(x.share)}`).join(" · ")}</p>
				{s.difficulty && <p title={s.difficulty.justification}>
					<span className={cn("font-medium", s.difficulty.level === "hard" && "text-warning")}>{s.difficulty.level[0]!.toUpperCase() + s.difficulty.level.slice(1)}</span>
					<span className="text-muted-foreground"> · {s.difficulty.justification.replace(/^\w+: /, "")}</span></p>}
				{!!s.prerequisites.length && <p>Needs: {s.prerequisites.map((p, j) => <span key={p.nodeId}>{j ? ", " : ""}{titles.get(p.nodeId) ?? p.title}
					<span className="text-muted-foreground"> ({p.inferred ? "suggested · " + p.evidence : "plan"})</span></span>)}</p>}
			</li>;
		})}</ul>
		{!!unseen && <p className="text-muted-foreground">{unseen} topic{unseen === 1 ? "" : "s"} not seen in these exams.</p>}
	</div>;
}

function MaterialRow({ doc, disabled, onSave }: {
	doc: DocumentSummary; disabled: boolean; onSave: (worth: MaterialWorth | null, note: string) => Promise<void>;
}) {
	const [worth, setWorth] = useState<MaterialWorth | "">(doc.override?.worth ?? "");
	const [note, setNote] = useState(doc.override?.note ?? "");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState("");
	const dirty = worth !== (doc.override?.worth ?? "") || (!!worth && note.trim() !== (doc.override?.note ?? ""));
	const name = doc.path.split("/").pop() ?? doc.path;
	async function submit(e: React.FormEvent) {
		e.preventDefault();
		setSaving(true);
		setError("");
		try { await onSave(worth || null, note); }
		catch (err) { setError(err instanceof Error ? err.message : "Could not save the rating."); }
		finally { setSaving(false); }
	}
	return <div className="space-y-1 break-words border-t border-border py-2">
		<p><strong>{doc.kind}</strong> · {doc.path}</p>
		<p className="text-muted-foreground">{doc.reason}</p>
		{doc.obsolete && <p className="text-warning">Older version · {doc.obsolete.reason}{doc.obsolete.by ? " · current: " + doc.obsolete.by : ""}</p>}
		{doc.nearDuplicate && doc.duplicateOf && <p className="text-warning">Same text as {doc.duplicateOf}</p>}
		{doc.overlaps?.map(o => <p key={o.withId} className="text-warning">
			Overlaps with {o.withPath.split("/").pop()}: same exercises{o.ids ? " " + o.ids : ""} ({o.shared} of {o.total}) · {o.countedHere ? "counted once, from this file" : "counted once, from the other file"}
		</p>)}
		{doc.examIndex && <p className="text-muted-foreground">Index of exercises in other past-exam files · not counted as a sitting</p>}
		{doc.worth && <p>
			<strong className={cn((doc.worth === "redundant" || doc.worth === "discarded") && "text-warning")}>{worthLabels[doc.worth]}</strong>
			{doc.override ? " · your rating" : " · suggested"}
			{doc.worthReason && <span className="text-muted-foreground"> · {doc.override && doc.suggestedWorth ? `Suggested ${worthLabels[doc.suggestedWorth].toLowerCase()}: ` : ""}{doc.worthReason}</span>}
		</p>}
		{doc.override?.note && <p className="italic">Your note: {doc.override.note}</p>}
		<form className="flex flex-wrap items-center gap-2" onSubmit={e => void submit(e)}>
			<select aria-label={"Rating for " + name} className="rounded-md border border-border bg-background p-1" value={worth}
				disabled={disabled || saving} onChange={e => setWorth(e.target.value as MaterialWorth | "")}>
				<option value="">{doc.suggestedWorth ? `Suggested (${worthLabels[doc.suggestedWorth].toLowerCase()})` : "Suggested"}</option>
				{MATERIAL_WORTH_VALUES.map(w => <option key={w} value={w}>{worthLabels[w]}</option>)}
			</select>
			<input type="text" aria-label={"Note for " + name} placeholder="Note (optional)" maxLength={MATERIAL_OVERRIDE_NOTE_MAX}
				className="min-w-0 flex-1 rounded-md border border-border bg-background p-1" value={note}
				disabled={disabled || saving || !worth} onChange={e => setNote(e.target.value)} />
			<button type="submit" className={button} disabled={disabled || saving || !dirty}>{saving ? "Saving…" : "Save"}</button>
		</form>
		{error && <p role="alert" className="text-destructive">{error}</p>}
	</div>;
}
