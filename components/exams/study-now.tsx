"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { stashOpeningPrompt } from "@/components/opening-prompt";
import { cn } from "@/lib/utils";
import {
	STUDY_BUDGET_MINUTES, studyNow, type StudyBudget, type StudyCourse, type StudyEnergy, type StudyNowChoice, type StudyNowTopic,
	type TopicTaskMode,
} from "@/src/core";

/**
 * "What do you want to do today?" for one subject. The app says what needs work; the learner picks the
 * time, the energy and the kind of session. No dates, no checkmarks, nothing pending if a day is skipped.
 */

type Text = Record<"title" | "time" | "energy" | "fresh" | "normal" | "tired" | "weak" | "fading" | "solid" | "noSolid" | "notStarted"
	| "learn" | "weakChoice" | "exam_practice" | "mock_exam" | "pick" | "pickTopic" | "start" | "allStarted" | "loading" | "failed"
	| "examIn" | "examToday" | "examPast" | "daysAgo" | "modeTeach" | "modePractice" | "modeCheck" | "modeReview" | "noWeak" | "free", string>;

const ES: Text = {
	title: "¿Qué hacemos hoy?", time: "Tiempo", energy: "Cómo vas", fresh: "Con energía", normal: "Normal", tired: "Cansado",
	weak: "Necesitas reforzar", fading: "Hace tiempo que no lo practicas", solid: "Lo tienes asentado",
	noSolid: "Aún ningún tema demostrado sin ayuda", notStarted: "temas sin empezar",
	learn: "Seguir aprendiendo", weakChoice: "Repasar mis puntos débiles", exam_practice: "Practicar ejercicios de examen",
	mock_exam: "Hacer un simulacro", pick: "Elegir yo el tema", pickTopic: "Tema", start: "Empezar",
	allStarted: "Ya has empezado todos los temas.", loading: "Leyendo cómo vas…", failed: "No he podido leer tu progreso. Recarga para reintentar.",
	examIn: "Examen en", examToday: "El examen es hoy", examPast: "El examen ya pasó", daysAgo: "días sin practicarlo",
	modeTeach: "Aprender", modePractice: "Practicar", modeCheck: "Comprobar sin ayuda", modeReview: "Repaso rápido",
	noWeak: "Nada flojo ahora mismo.",
	free: "Tú decides cuándo y cuánto. Si hoy no estudias, no se acumula nada.",
};
const EN: Text = {
	title: "What shall we do today?", time: "Time", energy: "How you feel", fresh: "Fresh", normal: "Normal", tired: "Tired",
	weak: "Needs work", fading: "Not practised for a while", solid: "Solid",
	noSolid: "No topic shown unaided yet", notStarted: "topics not started",
	learn: "Keep learning", weakChoice: "Review my weak spots", exam_practice: "Practise exam exercises",
	mock_exam: "Take a mock exam", pick: "Pick a topic myself", pickTopic: "Topic", start: "Start",
	allStarted: "You have started every topic.", loading: "Reading your progress…", failed: "Could not read your progress. Reload to retry.",
	examIn: "Exam in", examToday: "The exam is today", examPast: "The exam has passed", daysAgo: "days since you practised it",
	modeTeach: "Learn", modePractice: "Practise", modeCheck: "Check unaided", modeReview: "Quick review",
	noWeak: "Nothing weak right now.",
	free: "You decide when and how much. A day without study leaves nothing pending.",
};

const BUDGET_KEY = "lh.studyNow.budget";
const ENERGIES: StudyEnergy[] = ["fresh", "normal", "tired"];
const chip = "min-h-9 rounded-lg border px-3 text-xs font-medium transition-colors disabled:opacity-40";

function todayKey(d = new Date()) {
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function readBudget(): StudyBudget {
	try {
		const raw = JSON.parse(globalThis.localStorage?.getItem(BUDGET_KEY) ?? "null") as Partial<StudyBudget> | null;
		if (raw && STUDY_BUDGET_MINUTES.includes(raw.minutes as never) && ENERGIES.includes(raw.energy as StudyEnergy)) return raw as StudyBudget;
	} catch { /* default below */ }
	return { minutes: 45, energy: "normal" };
}

export function StudyNow({ goalId, subject }: { goalId: string; subject: string }) {
	const router = useRouter();
	const [course, setCourse] = useState<StudyCourse | null>(null);
	const [failed, setFailed] = useState(false);
	const [budget, setBudget] = useState<StudyBudget>({ minutes: 45, energy: "normal" });
	const [busy, setBusy] = useState("");
	const [error, setError] = useState("");
	const [pickNode, setPickNode] = useState("");
	const [pickMode, setPickMode] = useState<TopicTaskMode>("practice");

	useEffect(() => { setBudget(readBudget()); }, []);
	useEffect(() => {
		const controller = new AbortController();
		fetch(`/api/goals/${encodeURIComponent(goalId)}/study-course`, { cache: "no-store", signal: controller.signal })
			.then(res => { if (!res.ok) throw new Error(String(res.status)); return res.json() as Promise<StudyCourse>; })
			.then(setCourse)
			.catch(() => { if (!controller.signal.aborted) setFailed(true); });
		return () => controller.abort();
	}, [goalId]);

	const now = useMemo(() => course ? studyNow(course.topics, todayKey(), budget) : null, [course, budget]);
	const t = now?.language === "en" ? EN : ES;

	function choose(next: StudyBudget) {
		setBudget(next);
		try { globalThis.localStorage?.setItem(BUDGET_KEY, JSON.stringify(next)); } catch { /* per-browser convenience only */ }
	}

	async function start(choice: Pick<StudyNowChoice, "nodeId" | "mode" | "preferExam" | "minutes">, key: string) {
		setBusy(key);
		setError("");
		try {
			if (choice.mode === "mock_exam") {
				const res = await fetch("/api/exams/simulations", {
					method: "POST", headers: { "content-type": "application/json" },
					body: JSON.stringify({ goalId, subject, sourceMode: "goal_scope", durationMinutes: choice.minutes }),
				});
				const payload = await res.json().catch(() => ({})) as { simulation?: { id: string }; error?: string };
				if (!res.ok || !payload.simulation) throw new Error(payload.error ?? "");
				router.push("/exams/sim/" + payload.simulation.id);
				return;
			}
			const res = await fetch(`/api/goals/${encodeURIComponent(goalId)}/sessions`, {
				method: "POST", headers: { "content-type": "application/json" },
				body: JSON.stringify({ nodeId: choice.nodeId, mode: choice.mode, ...(choice.preferExam ? { preferExam: true } : {}), budget }),
			});
			const payload = await res.json().catch(() => ({})) as { chatId?: string; openingPrompt?: string; resumed?: boolean; error?: string };
			if (!res.ok || !payload.chatId) throw new Error(payload.error ?? "");
			if (payload.openingPrompt) stashOpeningPrompt(payload.chatId, payload.openingPrompt, payload.resumed);
			router.push("/chat/" + payload.chatId);
		} catch (err) {
			setError((err instanceof Error && err.message) || (t === EN ? "Could not start the session. Check the AI model in Settings and retry." : "No se pudo empezar. Revisa el modelo de IA en Ajustes y reintenta."));
		} finally {
			setBusy("");
		}
	}

	if (failed) return <section className="rounded-2xl border border-border bg-card p-4 text-sm text-destructive">{ES.failed}</section>;
	if (!now) return <section className="rounded-2xl border border-border bg-card p-4 text-sm text-muted-foreground">{ES.loading}</section>;

	const exam = now.daysToExam === undefined ? null : now.daysToExam > 0 ? `${t.examIn} ${now.daysToExam} ${now.daysToExam === 1 ? (t === EN ? "day" : "día") : (t === EN ? "days" : "días")}`
		: now.daysToExam === 0 ? t.examToday : t.examPast;
	const topics = (course?.topics ?? []).filter(x => x.node.id);
	const labels: Record<StudyNowChoice["kind"], string> = { learn: t.learn, weak: t.weakChoice, exam_practice: t.exam_practice, mock_exam: t.mock_exam };
	const modeLabels: Record<TopicTaskMode, string> = { teach: t.modeTeach, practice: t.modePractice, blind_retest: t.modeCheck, refresh_check: t.modeReview };

	return <section aria-label={t.title} className="space-y-4 rounded-2xl border border-border bg-card p-4 sm:p-5">
		<header className="flex flex-wrap items-baseline justify-between gap-2">
			<h2 className="text-base font-semibold">{t.title}</h2>
			{exam && <span className="text-sm font-medium text-warning">{exam}</span>}
		</header>

		<div className="grid gap-3 text-sm sm:grid-cols-3">
			<StatusList tone="weak" title={t.weak} items={now.weak} empty={t.noWeak} />
			<StatusList tone="fading" title={t.fading} items={now.fading} empty="—" suffix={t.daysAgo} />
			<StatusList tone="solid" title={t.solid} items={now.solid} empty={t.noSolid} />
		</div>
		{now.notStarted > 0 && <p className="text-xs text-muted-foreground">{now.notStarted} {t.notStarted}</p>}

		<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
			<div role="group" aria-label={t.time} className="flex items-center gap-1.5">
				<span className="text-xs text-muted-foreground">{t.time}</span>
				{STUDY_BUDGET_MINUTES.map(m => <button key={m} type="button" aria-pressed={budget.minutes === m}
					className={cn(chip, budget.minutes === m ? "border-foreground bg-accent" : "border-border hover:bg-accent")}
					onClick={() => choose({ ...budget, minutes: m })}>{m} min</button>)}
			</div>
			<div role="group" aria-label={t.energy} className="flex items-center gap-1.5">
				<span className="text-xs text-muted-foreground">{t.energy}</span>
				{ENERGIES.map(e => <button key={e} type="button" aria-pressed={budget.energy === e}
					className={cn(chip, budget.energy === e ? "border-foreground bg-accent" : "border-border hover:bg-accent")}
					onClick={() => choose({ ...budget, energy: e })}>{t[e]}</button>)}
			</div>
		</div>

		<ul className="grid gap-2 sm:grid-cols-2">
			{!now.choices.some(c => c.kind === "learn") && <li className="rounded-xl border border-dashed border-border p-3 text-xs text-muted-foreground">
				<strong className="block text-sm text-foreground">{t.learn}</strong>{t.allStarted}</li>}
			{now.choices.map(c => <li key={c.kind} className="flex flex-col gap-2 rounded-xl border border-border p-3">
				<div className="min-w-0 flex-1">
					<strong className="block text-sm">{labels[c.kind]}</strong>
					{c.nodeId && <span className="block truncate text-xs" title={c.title}>{c.title} · {modeLabels[c.mode as TopicTaskMode]}</span>}
					<span className="block text-xs text-muted-foreground">{c.why}</span>
					{c.caution && <span className="block text-xs text-warning">{c.caution}</span>}
				</div>
				<button type="button" disabled={!!busy} onClick={() => void start(c, c.kind)}
					className={cn(chip, "self-start border-border hover:bg-accent")}>{busy === c.kind ? "…" : `${t.start} · ${c.minutes} min`}</button>
			</li>)}
			<li className="flex flex-col gap-2 rounded-xl border border-border p-3 sm:col-span-2">
				<strong className="text-sm">{t.pick}</strong>
				<div className="flex flex-wrap items-center gap-2">
					<select aria-label={t.pickTopic} value={pickNode} onChange={e => setPickNode(e.target.value)}
						className="min-h-9 min-w-0 flex-1 rounded-lg border border-border bg-background px-2 text-xs">
						<option value="">{t.pickTopic}…</option>
						{topics.map(x => <option key={x.node.id} value={x.node.id}>{x.node.title}</option>)}
					</select>
					<select aria-label="Mode" value={pickMode} onChange={e => setPickMode(e.target.value as TopicTaskMode)}
						className="min-h-9 rounded-lg border border-border bg-background px-2 text-xs">
						{(Object.keys(modeLabels) as TopicTaskMode[]).map(m => <option key={m} value={m}>{modeLabels[m]}</option>)}
					</select>
					<button type="button" disabled={!pickNode || !!busy} onClick={() => void start({ nodeId: pickNode, mode: pickMode, minutes: budget.minutes }, "pick")}
						className={cn(chip, "border-border hover:bg-accent")}>{busy === "pick" ? "…" : t.start}</button>
				</div>
			</li>
		</ul>
		{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
		<p className="text-xs text-muted-foreground">{t.free}</p>
	</section>;
}

function StatusList({ tone, title, items, empty, suffix }: {
	tone: "weak" | "fading" | "solid"; title: string; items: StudyNowTopic[]; empty: string; suffix?: string;
}) {
	const dot = tone === "weak" ? "bg-destructive" : tone === "fading" ? "bg-warning" : "bg-success";
	return <div className="min-w-0 space-y-1">
		<h3 className="flex items-center gap-2 text-xs font-semibold"><span aria-hidden className={cn("size-2 rounded-full", dot)} />{title}</h3>
		{items.length ? <ul className="space-y-0.5">{items.map(i => <li key={i.nodeId} className="truncate text-xs" title={i.title}>
			{i.title}{suffix && i.daysSinceEvidence !== undefined ? <span className="text-muted-foreground"> · {i.daysSinceEvidence} {suffix}</span> : null}
		</li>)}</ul> : <p className="text-xs text-muted-foreground">{empty}</p>}
	</div>;
}
