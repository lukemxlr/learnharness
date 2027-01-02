"use client";

import { useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { planWeek, type WeekSettings, type WeekView as View, PERSONAL_PROFILE_DAILY_GOAL_MIN, PERSONAL_PROFILE_DAILY_GOAL_MAX } from "@/src/core";

const labels = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const kinds = { study: "Study", review: "Review", mock: "Practice exam" };
const field = "block min-h-11 w-full rounded-md border bg-background px-2";
const card = "space-y-4 rounded-xl border bg-card p-4";

function defaults(view: View): WeekSettings {
	return view.settings ?? {
		availability: Array(7).fill(0), unit: 25, review: 0, mock: 0, deadlines: [], daysOff: [],
	};
}

export function WeeklyPlan({ initial }: { initial: View }) {
	const [view, setView] = useState(initial);
	const [settings, setSettings] = useState(() => defaults(initial));
	const [target, setTarget] = useState(initial.target);
	const [preview, setPreview] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const { goals, today, learned, revision } = view;
	const proposed = planWeek(
		preview ? settings : defaults(view),
		goals,
		today,
		preview ? target : view.target,
		learned,
		view.modeOverrides,
	);
	const units = preview ? proposed.units : view.units;
	const byId = new Map(goals.map(goal => [goal.id, goal]));
	const scheduled = new Map<string, number>();
	for (const unit of units) {
		if (unit.date) scheduled.set(unit.date, (scheduled.get(unit.date) ?? 0) + unit.minutes);
	}

	function reset(next: View) {
		setView(next);
		setSettings(defaults(next));
		setTarget(next.target);
		setPreview(false);
		setError("");
	}

	async function request(change?: object) {
		setBusy(true);
		setError("");
		try {
			const response = await fetch("/api/weekly-plan", change ? {
				method: "POST", headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ ...change, today, revision }),
			} : { cache: "no-store" });
			const next = await response.json();
			if (!response.ok) {
				setError(next.error);
				return;
			}
			reset(next);
		} catch {
			setError("Could not load the plan. Refresh time to check the saved version.");
		} finally {
			setBusy(false);
		}
	}

	return <div className="mx-auto max-w-4xl space-y-5 text-sm">
		<div className="flex flex-wrap items-center justify-between gap-3">
			<p>Today · {today} · {learned} min learned · {view.target === null ? "No daily goal" : view.target + " min daily goal"}</p>
			<Button disabled={busy} variant="outline" className="min-h-11" onClick={() => request()}>Refresh time</Button>
		</div>
		<p>Study whenever you like. Open any goal to start, even without a date. Refreshing time reloads saved settings.</p>
		<fieldset disabled={busy || preview} className={card}>
			<legend className="px-1 text-base font-semibold">Availability in minutes</legend>
			<div className="grid grid-cols-3 gap-3 sm:grid-cols-7">
				{labels.map((label, index) => <label key={label}>{label}
					<input type="number" className={field} min={0} max={1440} required value={settings.availability[index]}
						onChange={e => setSettings({ ...settings, availability: settings.availability.map((v, i) => i === index ? Number(e.target.value) : v) })} />
				</label>)}
			</div>
			<div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
				<label>Daily goal (optional)
					<input className={field} type="number" min={PERSONAL_PROFILE_DAILY_GOAL_MIN} max={PERSONAL_PROFILE_DAILY_GOAL_MAX}
						value={target ?? ""} onChange={e => setTarget(e.target.value ? Number(e.target.value) : null)} />
				</label>
				{(["unit", "review", "mock"] as const).map(key => <label key={key}>
					{{ unit: "Study unit", review: "Review per goal", mock: "Practice exam per goal" }[key]}
					<input className={field} type="number" required min={key === "unit" ? 1 : 0} max={1440}
						value={settings[key] || ""} placeholder="0" onChange={e => setSettings({ ...settings, [key]: Number(e.target.value) })} />
				</label>)}
			</div>
			<p className="text-muted-foreground">The optional goal also applies to Today. Leave it blank to use all available time. Zero minutes means a day off or no reservation.</p>
			<div className="flex flex-wrap items-end gap-2">
				<label>Add a day off<input className={field} type="date" value="" onChange={e => {
					const date = e.target.value;
					if (date && !settings.daysOff.includes(date)) setSettings({ ...settings, daysOff: [...settings.daysOff, date] });
				}} /></label>
				{settings.daysOff.map(date => <Button key={date} variant="outline" className="min-h-11"
					onClick={() => setSettings({ ...settings, daysOff: settings.daysOff.filter(d => d !== date) })}>Remove {date}</Button>)}
			</div>
			{goals.map(goal => <div key={goal.id} className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
				<div className="min-w-0 break-words">
					<Link className="inline-flex min-h-11 items-center font-medium underline" href={"/exams/" + goal.id}>{goal.title}</Link>
					{goal.examDate && <p>Exam · {goal.examDate}</p>}
				</div>
				<label>Submission for {goal.title}
					<input type="date" className={field} value={settings.deadlines.find(d => d.goalId === goal.id)?.date ?? ""}
						onChange={e => {
							const deadlines = settings.deadlines.filter(d => d.goalId !== goal.id);
							if (e.target.value) deadlines.push({ goalId: goal.id, date: e.target.value });
							setSettings({ ...settings, deadlines });
						}} />
				</label>
			</div>)}
			{!goals.length && <Link href="/exams" className="underline">Create a study plan to schedule sessions</Link>}
			{!preview && <Button disabled={!goals.length} className="min-h-11" onClick={() => {
				if (!Number.isInteger(settings.unit) || settings.unit < 1 || [settings.unit, settings.review, settings.mock, ...settings.availability]
					.some(n => !Number.isInteger(n) || n < 0 || n > 1440) || (target !== null &&
					(!Number.isInteger(target) || target < PERSONAL_PROFILE_DAILY_GOAL_MIN || target > PERSONAL_PROFILE_DAILY_GOAL_MAX))) {
					setError("Use whole minutes, at least one per unit and 5–480 for the optional daily goal.");
					return;
				}
				setError("");
				setPreview(true);
			}}>Review changes</Button>}
		</fieldset>
		{error && <p role="alert" className="text-destructive">{error}</p>}
		{(preview || revision) && <section className={card}>
			<h2 className="text-base font-semibold">{preview ? "Proposed week" : "Current plan"}</h2>
			<p>{learned} min learned today leave {proposed.days[0]!.remaining} min for new sessions.
				{" "}Earlier deadlines go first. Sessions must fit before the exam or submission.</p>
			{preview && <p>Accepting replaces all day assignments, including manual moves. Keeping the current plan discards these edits.</p>}
			{(preview ? proposed.conflicts : proposed.deadlineConflicts).map(message => <p role="status" key={message} className="font-medium text-destructive">{message}</p>)}
			{!preview && goals.map(goal => {
				const deadline = goal.examDate;
				if (!deadline || !units.some(u => u.goalId === goal.id && u.date && u.date >= deadline)) return null;
				return <p role="status" key={goal.id} className="font-medium text-destructive">
					{goal.title} has sessions on or after the exam deadline ({deadline}). Review changes or move them.
				</p>;
			})}
			{!preview && units.some(u => u.date && u.date < today) && <p role="status">
				Some sessions are in the past. Review changes to plan the next seven days.
			</p>}
			<div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
				{proposed.days.map(day => {
					const planned = scheduled.get(day.date) ?? 0;
					return <div key={day.date} className="rounded-lg bg-muted p-3">
						<p>{day.date}</p>
						<p className="font-medium">{day.available ? planned + " / " + day.remaining + " min planned" : "Day off"}</p>
						{planned > day.remaining && <p role="status" className="text-destructive">
							{planned - day.remaining} min over budget. Review changes to redistribute sessions.
						</p>}
					</div>;
				})}
			</div>
			{[...new Set([...proposed.days.map(d => d.date), ...units.map(u => u.date)])].sort((a,b) => (a ?? "z").localeCompare(b ?? "z")).map(date => {
				const group = units.map((unit, index) => ({ unit, index })).filter(row => row.unit.date === date);
				return group.length > 0 && <div key={date ?? "free"} className="border-t pt-3">
					<h3 className="font-semibold">{date ?? "Learn freely"}</h3>
					{group.map(({ unit, index }) => <div key={index} className="flex flex-wrap items-center justify-between gap-2 py-1">
						<Link className="inline-flex min-h-11 items-center underline" href={"/exams/" + unit.goalId}>
							{byId.get(unit.goalId)?.title} · {kinds[unit.kind]} · {unit.minutes} min
						</Link>
						{!preview && <select className="min-h-11 rounded-md border bg-background px-2" disabled={busy}
							aria-label={"Move " + byId.get(unit.goalId)?.title + " " + kinds[unit.kind] + " " + (index + 1)}
							value={unit.date ?? ""} onChange={e => request({ action: "move", index, goalId: unit.goalId, date: e.target.value || null })}>
							<option value="">Learn freely</option>
							{date && date < today && <option value={date}>{date}</option>}
							{proposed.days.map(day => {
								const goal = byId.get(unit.goalId);
								const due = view.settings?.deadlines.find(d => d.goalId === unit.goalId)?.date;
								const full = day.remaining < unit.minutes + (scheduled.get(day.date) ?? 0);
								return <option key={day.date} value={day.date} disabled={day.date !== date && (full ||
									!!due && day.date >= due || !!goal?.examDate && day.date >= goal.examDate)}>{day.date}</option>;
							})}
						</select>}
					</div>)}
				</div>;
			})}
			{preview && <div className="flex flex-wrap gap-3">
				<Button className="min-h-11" disabled={busy} onClick={() => request({
					action: "accept", previousTarget: view.target, settings, target, units,
				})}>Accept plan</Button>
				<Button className="min-h-11" disabled={busy} variant="outline" onClick={() => reset(view)}>Keep current plan</Button>
			</div>}
		</section>}
	</div>;
}
