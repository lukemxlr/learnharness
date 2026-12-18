/**
 * "Study now": what the app knows about a subject, and what it would do with the time the learner has today.
 *
 * The app decides WHAT needs work (weak, fading, heavily assessed topics). The learner decides WHEN and HOW
 * MUCH: nothing here depends on a calendar, and a day without study leaves no backlog behind.
 */
import type { MasteryStatus } from "../contracts/learner.ts";
import { courseLanguage, isHighExamWeight, isMockTopic, type CourseLanguage, type StudyTopic, type TopicTaskMode } from "./study-planner.ts";

export type StudyEnergy = "fresh" | "normal" | "tired";
/** What the learner says about today: minutes available and how they feel. */
export type StudyBudget = { minutes: number; energy: StudyEnergy };

export const STUDY_BUDGET_MINUTES = [20, 45, 90] as const;
const ENERGIES: readonly StudyEnergy[] = ["fresh", "normal", "tired"];

/** Shape-checks an untrusted budget. Undefined when absent or unusable. */
export function parseStudyBudget(raw: unknown): StudyBudget | undefined {
	if (!raw || typeof raw !== "object") return undefined;
	const { minutes, energy } = raw as Record<string, unknown>;
	if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes < 5 || minutes > 600) return undefined;
	return { minutes: Math.round(minutes), energy: ENERGIES.includes(energy as StudyEnergy) ? energy as StudyEnergy : "normal" };
}

const WEAK = new Set<MasteryStatus>(["watchpoint", "with_hints"]);
const SOLID = new Set<MasteryStatus>(["provisional_independent", "consolidated"]);
/** Roadmap steps that are exam rehearsals or wrap-ups, not topics to learn. */
const WRAP_UP = /^(repaso de errores|final review)/i;
const notATopic = (t: StudyTopic) => isMockTopic(t.node) || WRAP_UP.test(t.node.title);
/** Days without evidence after which a topic counts as fading. */
export const FADING_AFTER_DAYS = 6;

const daysBetween = (from: string, to: string) =>
	Math.round((Date.parse(to.slice(0, 10) + "T12:00:00Z") - Date.parse(from.slice(0, 10) + "T12:00:00Z")) / 86400000);
const weight = (t: StudyTopic) => t.examStats?.weight ?? 0;

export type StudyNowTopic = { nodeId: string; title: string; status: MasteryStatus; weight: number; daysSinceEvidence?: number };
export type StudyNowChoice = {
	kind: "learn" | "weak" | "exam_practice" | "mock_exam";
	/** Absent for a mock exam, which covers the whole subject. */
	nodeId?: string;
	title: string;
	mode: TopicTaskMode | "mock_exam";
	preferExam?: boolean;
	minutes: number;
	/** Why this one, in the course language. */
	why: string;
	/** Set when the choice does not fit the budget; it is still offered, the learner decides. */
	caution?: string;
};
export type StudyNow = {
	language: CourseLanguage;
	daysToExam?: number;
	weak: StudyNowTopic[];
	fading: StudyNowTopic[];
	solid: StudyNowTopic[];
	notStarted: number;
	choices: StudyNowChoice[];
};

const summary = (t: StudyTopic, today: string): StudyNowTopic => ({
	nodeId: t.node.id, title: t.node.title, status: t.status, weight: weight(t),
	...(t.evidenceAt ? { daysSinceEvidence: daysBetween(t.evidenceAt, today) } : {}),
});

/**
 * Reads a subject's topics into a short status and one suggestion per kind of session, sized to the budget.
 * Pure: the same topics, date and budget give the same answer.
 */
export function studyNow(topics: readonly StudyTopic[], today: string, budget: StudyBudget): StudyNow {
	const real = topics.filter(t => !notATopic(t));
	const es = (courseLanguage(real.slice(0, 6).map(t => t.node.title)) === "es");
	const language: CourseLanguage = es ? "es" : "en";
	const deadline = topics.find(t => t.deadline)?.deadline;
	const daysToExam = deadline ? daysBetween(today, deadline) : undefined;
	const tired = budget.energy === "tired";

	const byNeed = (a: StudyTopic, b: StudyTopic) => weight(b) - weight(a) || (a.evidenceAt ?? "").localeCompare(b.evidenceAt ?? "");
	const weakTopics = real.filter(t => WEAK.has(t.status)).sort(byNeed);
	const fadingTopics = real.filter(t => t.status !== "untested" && t.evidenceAt && daysBetween(t.evidenceAt, today) >= FADING_AFTER_DAYS)
		.sort((a, b) => (a.evidenceAt ?? "").localeCompare(b.evidenceAt ?? "") || weight(b) - weight(a));
	const solidTopics = real.filter(t => SOLID.has(t.status)).sort((a, b) => weight(b) - weight(a));
	const untested = real.filter(t => t.status === "untested");

	const choices: StudyNowChoice[] = [];
	const shortMode: TopicTaskMode = tired || budget.minutes < 30 ? "refresh_check" : "practice";

	// Continue learning: the first topic not started whose prerequisites have been started.
	const started = new Set(real.filter(t => t.status !== "untested").map(t => t.node.id));
	const next = untested.find(t => t.node.prerequisites.every(p => started.has(p) || !real.some(r => r.node.id === p))) ?? untested[0];
	if (next) choices.push({ kind: "learn", nodeId: next.node.id, title: next.node.title, mode: "teach", minutes: budget.minutes,
		why: es ? "Es el siguiente tema que no has empezado." : "It is the next topic you have not started.",
		...(tired ? { caution: es ? "Un tema nuevo cansado cuesta más: quizá mejor repasar." : "New material is harder when tired: a review may suit better." } : {}) });

	// Weak spots: the most assessed weak topic, checked from memory when it is due, otherwise practised.
	const weakest = weakTopics[0] ?? fadingTopics[0];
	if (weakest) {
		const mode: TopicTaskMode = shortMode === "refresh_check" ? "refresh_check" : weakest.due === "blind_retest" ? "blind_retest" : "practice";
		const share = Math.round(weight(weakest) * 100);
		// Without weak topics the card falls back to a fading one, which may be solid: say why it is due, not that it is weak.
		const idle = WEAK.has(weakest.status) ? undefined : weakest.evidenceAt ? daysBetween(weakest.evidenceAt, today) : undefined;
		const weighs = share ? (es ? ` y pesa un ${share}% del examen` : ` and it is ${share}% of the exam`) : "";
		choices.push({ kind: "weak", nodeId: weakest.node.id, title: weakest.node.title, mode, minutes: budget.minutes,
			why: idle !== undefined
				? (es ? `Hace ${idle} días que no lo practicas${weighs}.` : `You have not practised it for ${idle} days${weighs}.`)
				: (es ? `Aún no lo resuelves sin ayuda${weighs}.` : `You cannot solve it unaided yet${weighs}.`) });
	}

	// Past-exam practice: the heaviest topic not yet solid (a different one from the weak spot when possible).
	const heavy = real.filter(t => !SOLID.has(t.status) && t.status !== "untested" && (isHighExamWeight(t.examStats) || weight(t) > 0))
		.sort((a, b) => weight(b) - weight(a));
	const exam = heavy.find(t => t.node.id !== weakest?.node.id) ?? heavy[0];
	if (exam) {
		const stats = exam.examStats;
		choices.push({ kind: "exam_practice", nodeId: exam.node.id, title: exam.node.title, mode: "practice", preferExam: true, minutes: budget.minutes,
			why: stats?.totalSittings
				? (es ? `Ha salido en ${stats.sittings} de ${stats.totalSittings} convocatorias (${Math.round(stats.weight * 100)}% del examen).`
					: `It came up in ${stats.sittings} of ${stats.totalSittings} sittings (${Math.round(stats.weight * 100)}% of the exam).`)
				: (es ? "Es de lo que más se pregunta." : "It is among the most assessed topics."),
			...(budget.minutes < 30 ? { caution: es ? "Con poco tiempo, un solo ejercicio." : "Short on time: one exercise." } : {}) });
	}

	// Mock exam: offered always, flagged when the time or the energy do not fit a timed exam.
	choices.push({ kind: "mock_exam", title: es ? "Simulacro cronometrado" : "Timed mock exam", mode: "mock_exam", minutes: Math.max(30, budget.minutes),
		why: es ? "Te dice si llegas al examen sin ayudas." : "It tells you whether you are ready without help.",
		...(budget.minutes < 45 || tired ? { caution: es ? "Rinde más con al menos 45 minutos y algo de energía." : "Works best with 45+ minutes and some energy." } : {}) });

	return {
		language, ...(daysToExam !== undefined ? { daysToExam } : {}),
		weak: weakTopics.slice(0, 3).map(t => summary(t, today)),
		fading: fadingTopics.filter(t => !weakTopics.slice(0, 3).includes(t)).slice(0, 2).map(t => summary(t, today)),
		solid: solidTopics.slice(0, 3).map(t => summary(t, today)),
		notStarted: untested.length,
		choices,
	};
}

/**
 * The line added to a session's opening message so the tutor sizes the session to the learner's day.
 * Undefined for a budget that needs no adjustment.
 */
export function sessionBudgetNote(budget: StudyBudget | undefined, language: CourseLanguage): string | undefined {
	if (!budget) return undefined;
	const { minutes, energy } = budget;
	if (language === "es") {
		const how = energy === "tired" ? " y voy cansado" : energy === "fresh" ? " y tengo energía" : "";
		const fit = energy === "tired"
			? "Hazla corta y concreta: un objetivo, pocas explicaciones largas, y dime cuándo parar."
			: energy === "fresh"
				? "Puedes exigirme: ejercicios completos de nivel examen."
				: "Ajusta el número de ejercicios a ese tiempo.";
		return `Hoy tengo unos ${minutes} minutos${how}. ${fit} Si no da tiempo a todo, prioriza lo que más cuenta en el examen; no pasa nada si lo dejamos a medias.`;
	}
	const how = energy === "tired" ? " and I am tired" : energy === "fresh" ? " and I have energy" : "";
	const fit = energy === "tired"
		? "Keep it short and focused: one goal, few long explanations, and tell me when to stop."
		: energy === "fresh"
			? "You can push me: full exam-level exercises."
			: "Fit the number of exercises to that time.";
	return `Today I have about ${minutes} minutes${how}. ${fit} If there is not time for everything, prioritise what counts most in the exam; it is fine to stop halfway.`;
}
