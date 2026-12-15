import type { MaterialWorth, MaterialWorthOverride, RoadmapNode } from "../contracts/goals.ts";
import { MASTERY_STATUS_LABELS, type MasteryStatus, type PlannedSourceRole, type PriorReviewTarget } from "../contracts/learner.ts";
import { EXERCISE_TYPE_LABELS, type ExamAnalysisSummary, type ExamExerciseRef, type ExamOverlap, type TopicExamStats } from "./exam-analysis.ts";

export type ReadingKind = "syllabus" | "exam" | "exercise" | "lab" | "theory" | "lesson" | "solution" | "reference" | "admin";
export type Reading = {
	id: string; path: string; kind: ReadingKind; page?: number; score: number; reason: string; exercise?: string; points?: number;
	/** Several pages or sections of the file, e.g. the exercises a topic names by id. `page` is the first one. */
	pages?: number[];
	/** Several exercises of the file (ids or labels), e.g. "E119" and "E124" for a mock exam. `exercise` is the first one. */
	exercises?: string[];
	/** Heading of the section `page` refers to, for Markdown/text sections. */
	section?: string;
	/** A lesson's main section headings, from its contents page or section headings (no LLM). */
	outline?: string[];
	/** Page a teach session starts at: the lesson's first page, or the one section the topic names. */
	start?: number;
};
export type DocumentSummary = {
	id: string; path: string; kind: ReadingKind; reason: string; duplicate?: boolean; visual?: boolean;
	/** The file could not be opened or converted; it stays listed so the learner can check the original. */
	unreadable?: boolean;
	/** Exact (sha256) or near (same normalized text) copy of the retained file at this path. */
	duplicateOf?: string;
	nearDuplicate?: boolean;
	/** Older, draft or download-copy version. `by` names the newer sibling when there is one. Never deleted. */
	obsolete?: { reason: string; by?: string };
	/**
	 * Past exams whose exercises also appear in another file (the same collection as PDF and Markdown).
	 * They are counted once in the exam analysis; nothing is deleted.
	 */
	overlaps?: ExamOverlap[];
	/** A file that only lists exercises of other past-exam files by id: not counted as a sitting. */
	examIndex?: boolean;
	/** Effective worth: the learner's override when present, else the computed rating. */
	worth?: MaterialWorth;
	/** Computed rating and its human-readable justification, kept even when overridden. */
	suggestedWorth?: MaterialWorth;
	worthReason?: string;
	override?: MaterialWorthOverride;
};
export type StudyTopic = {
	goalId: string; subject: string; deadline?: string; node: RoadmapNode; status: MasteryStatus; evidenceAt?: string; nextReview?: string;
	due: "blind_retest" | "refresh_check" | null; sources: Reading[]; exams: number;
	/** Past-exam analysis for this topic. Absent when the course has no readable past exams. */
	examStats?: TopicExamStats;
	/** What the learner's memory says to look at before this topic. */
	review?: TopicReview;
	/**
	 * The theory lesson of each direct prerequisite (best match first). Used as the theory to read when the
	 * topic itself matches no lesson, e.g. an exercise-only topic built on an earlier lecture.
	 */
	prerequisiteTheory?: Reading[];
};
/** Prerequisites, weak skills and the previous session for a topic, from the learner's memory. */
export type TopicReview = {
	prerequisites: { nodeId: string; title: string; status: MasteryStatus; competencyIds?: string[] }[];
	/** Skills and active watchpoints of this topic that still need practice. */
	weakSkills: string[];
	lastSession?: { title: string; at: string };
};
/** A file chosen for a session, with the pages to read and the exercises to set. */
export type PlannedSource = {
	id: string; path: string; kind: ReadingKind; role: PlannedSourceRole; pages?: number[]; exercises?: string[];
};
export type StudyCourse = {
	goalId?: string; topics: StudyTopic[]; documents: DocumentSummary[];
	/** Sittings and exercise counts from past exams; `sittings` is empty when none were found. */
	examAnalysis?: ExamAnalysisSummary;
};
/** Session modes launched as a tutoring session on one topic. */
export type TopicTaskMode = "teach" | "practice" | "blind_retest" | "refresh_check";
/** Every planned session mode: topic sessions plus timed mock exams launched through the exam simulation. */
export type CalendarTaskMode = TopicTaskMode | "mock_exam";
/** What added a session beyond the topic's own plan (Module 5, adaptive scheduling). */
export type CalendarTaskKind = "follow_up" | "final_review" | "mock_exam";
export type CalendarTask = {
	id: string; topic: StudyTopic; mode: CalendarTaskMode;
	minutes: number; stage: number; earliest?: string; source?: Reading; reason: string;
	/** Added by adaptive scheduling: a follow-up after a missed pass criterion, a pre-exam review or a mock exam. */
	kind?: CalendarTaskKind;
	/** The date (YYYY-MM-DD) this session was planned for and missed; it is rescheduled first. */
	missedOn?: string;
	/** Practice that only applies the topic; skipped when the previous session was passed easily. */
	skippable?: boolean;
	/** A follow-up of a task missed in a mock exam: launched through the exam's own follow-up (isExamTaskMissed). */
	examFollowUp?: { simId: string; examTaskId: string };
	/** What the session must achieve, in concrete terms. */
	objective: string;
	/** What to review quickly before starting. Empty when nothing needs review. */
	priorReview: string[];
	/** The priorReview items about another topic, with its node and competencies (review evidence goes there). */
	priorReviewTargets?: PriorReviewTarget[];
	/** Measurable check, aligned with the mastery signals (hints used, check questions answered). */
	passCriterion: string;
	/** Files, pages and exercises for this session, in reading order. */
	sources: PlannedSource[];
};

/** Theory notes, slides and generic teaching material are read in "teach" mode. */
export function isTeachingKind(kind: ReadingKind) {
	return kind === "theory" || kind === "lesson";
}
/** Problem sheets and lab assignments are done in "practice" mode. */
export function isPracticeKind(kind: ReadingKind) {
	return kind === "exercise" || kind === "lab";
}

/** PDF text with accents split off their letter ("Introducci´on") rejoined for display ("Introducción"). */
export function rejoinAccents(text: string) {
	const marks: Record<string, string> = { "´": "\u0301", "`": "\u0300", "¨": "\u0308", "˜": "\u0303" };
	return text.replace(/([´`¨˜])\s?(\p{L})/gu, (_, m: string, l: string) => (l === "ı" ? "i" : l) + marks[m]).replace(/ı/g, "i").normalize("NFC");
}

export type CourseLanguage = "es" | "en";
const SPANISH_RE = /\b(el|la|los|las|del|de|y|en|con|para|por|una?|lecci[oó]n|tema|ejercicios?|teor[ií]a|pr[aá]cticas?|ex[aá]men(es)?|algoritmos?|sistemas?|introducci[oó]n|apuntes|transparencias|enunciados|colecci[oó]n)\b/gi;
const ENGLISH_RE = /\b(the|and|of|to|with|for|in|an?|lesson|lecture|chapter|exercises?|theory|practice|exams?|notes|slides|introduction|problems?)\b/gi;
/** The course language, from the topic's titles and its material's names and contents headings. Defaults to English. */
export function courseLanguage(texts: readonly (string | undefined)[]): CourseLanguage {
	const joined = rejoinAccents(texts.filter(Boolean).join(" "));
	const es = (joined.match(SPANISH_RE)?.length ?? 0) + 2 * (joined.match(/[ñ¿¡áéíóú]/gi)?.length ?? 0);
	return es >= 3 && es > (joined.match(ENGLISH_RE)?.length ?? 0) ? "es" : "en";
}
export function topicLanguage(topic: Pick<StudyTopic, "node" | "sources">): CourseLanguage {
	return courseLanguage([topic.node.title, topic.node.description, ...topic.sources.slice(0, 4).flatMap(s => [s.path, ...(s.outline ?? [])])]);
}
const STATUS_ES: Record<MasteryStatus, string> = {
	untested: "sin empezar", watchpoint: "necesita práctica", with_hints: "con pistas", provisional_independent: "casi", consolidated: "dominado",
};

export function normalizeStudyText(text: string) {
	// PDF text layers often split accents off their letter ("teor´ıa", "dise˜no"): rejoin them first.
	return text.replace(/[´`¨˜]\s?(\p{L})/gu, "$1").replace(/ı/g, "i").normalize("NFKD").replace(/\p{M}/gu, "")
		.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** Separates words glued to numbers in already-normalized text: "02 sesiones03 04" → "02 sesiones 03 04". */
export function splitNumbers(text: string) {
	return text.replace(/(\p{L})(\p{N})/gu, "$1 $2").replace(/(\p{N})(\p{L})/gu, "$1 $2");
}

/** A timed mock exam topic ("Simulacro cronometrado 1", "Mock exam 2"). */
export function isMockTopic(node: Pick<RoadmapNode, "title">) {
	return /\b(simulacros?|mock exams?)\b/.test(normalizeStudyText(node.title));
}

/** The file to practise with: a problem sheet first, then a lab assignment, then a past exam. */
export function practiceReading(sources: readonly Reading[]): Reading | undefined {
	return sources.find(s => s.kind === "exercise" && s.exercise) ?? sources.find(s => s.kind === "exercise") ??
		sources.find(s => isPracticeKind(s.kind)) ?? sources.find(s => s.kind === "exam");
}

/** The topic's own teaching file: its lecture, else a generic lesson file. */
export function ownTheoryReading(topic: Pick<StudyTopic, "sources">): Reading | undefined {
	return topic.sources.find(s => s.kind === "theory") ?? topic.sources.find(s => isTeachingKind(s.kind));
}

/** The theory to read next to practice: the topic's own lecture, else its prerequisite's lecture. */
export function theoryReading(topic: Pick<StudyTopic, "sources" | "prerequisiteTheory">): Reading | undefined {
	return ownTheoryReading(topic) ?? topic.prerequisiteTheory?.[0];
}

const LAB_RE = /\b(practicas?|laboratorios?|labs?|guion(?:es)?|enunciado de (?:la )?practica|lab (?:sessions?|assignments?|sheets?|manual)|labwork|praktikum)\b/;
const EXERCISE_RE = /\b(problemas|ejercicios|enunciados?|sesiones|boletin(?:es)?|hojas? de (?:problemas|ejercicios)|relacion(?:es)? de (?:problemas|ejercicios)|exercises?|worksheets?|problem sets?|problems?|homework|ubungen|ubungsblatt)\b/;
const REFERENCE_RE = /\b(bibliografia|textbooks?|handbook|manual|reference|libros?|lehrbuch)\b/;
const THEORY_RE = /\b(teoria|apuntes|transparencias|diapositivas|slides?|(?:tema|temas|leccion|lecture|chapter|capitulo|unidad|unit) ?\d+|tema|leccion(?:es)?|lectures?|lecture notes|notes|vorlesung|skript)\b/;

export function classifyReading(path: string, heading = ""): ReadingKind {
	// "02-Sesiones03-04.pdf" and "05-Leccion05.pdf" name a problem sheet and a lecture: split glued numbers.
	const name = splitNumbers(normalizeStudyText(path.split("/").pop() ?? ""));
	const full = splitNumbers(normalizeStudyText(path));
	const folders = splitNumbers(normalizeStudyText(path.split("/").slice(0, -1).join(" ")));
	const head = normalizeStudyText(heading.slice(0, 180));
	const text = name + " " + head;
	if (/\b(sol|soluc|solucion(?:es)?|resuelt[oa]s?|solutions?|answers?|losungen?)\b/.test(name) ||
		/\/(soluciones|solutions|answers)\//i.test(path)) return "solution";
	if (/\b(guia docente|syllabus|programa de la asignatura|course outline|temario)\b/.test(text)) return "syllabus";
	if (/\b(horario de tutorias|avisos administrativos|office hours|calendario administrativo|calendario\w*|horarios|tablon de anuncios)\b/.test(name)) return "admin";
	if (/\b(examen(?:es)?|exams?|parcial|convocatoria|midterm|klausur|past papers?)\b/.test(full + " " + text)) return "exam";
	// The file name is more specific than its folder: "Prácticas/Problemas tema 3" is a problem sheet.
	for (const scope of [name, folders]) {
		if (LAB_RE.test(scope)) return "lab";
		if (EXERCISE_RE.test(scope)) return "exercise";
		if (REFERENCE_RE.test(scope)) return "reference";
		if (THEORY_RE.test(scope)) return "theory";
	}
	if (/^(?:practica|laboratorio|lab|guion)\b/.test(head)) return "lab";
	if (/^(?:tema|leccion|lecture|chapter|capitulo)\s*\d+\b/.test(head)) return "theory";
	return "lesson";
}

const stop = new Set([
	"apartados apartado lecciones problemas basicos problema simulacro cronometrado completo examen coleccion anteriores errores frecuentes extra",
	"asignatura material provisional desde entre sin los las para sus una unos unas solo extra tipo tipos el la al un se es por del sobre con de",
	"como uno en que leccion tema sesion sesiones ejercicios ejercicio diseno introduccion repaso teoria practica practicas final parte",
	"the and for with design exercises lecture lesson review topic notes problems practice",
].join(" ").split(" "));
export function studyTerms(text: string) {
	return [...new Set(normalizeStudyText(text).split(" ").filter(t => t.length >= 2 && !stop.has(t) && !/^\d+$/.test(t)))];
}

/** The terms a topic is matched on: its title's terms, else the first terms of its description. */
export function topicKeys(node: Pick<RoadmapNode, "title" | "description">) {
	const terms = studyTerms(node.title);
	return terms.length ? terms : studyTerms(node.description).slice(0, 6);
}

const CONNECTORS = new Set("con de del y e en para por sobre a al the of and with for in on to".split(" "));

/**
 * The topic's head concept: the terms of its title before ":" (or " - ", " — "), else of its leading noun phrase
 * (the words before the first connector such as "con", "de", "y"). Generic words ("ejercicios", "lección 12")
 * leave it empty. "Monitores: master-worker y puente" → ["monitores"]; "Paso de testigo: problemas" → ["paso", "testigo"].
 */
export function headConcept(node: Pick<RoadmapNode, "title">) {
	const title = node.title.replace(/\([^)]*\)/g, " ");
	const split = title.match(/^(.+?)\s*(?::|\s[-–—]\s)/);
	if (split) return studyTerms(split[1]!).slice(0, 4);
	const words = normalizeStudyText(title).split(" ");
	const end = words.findIndex((w, i) => i > 0 && CONNECTORS.has(w));
	return studyTerms(words.slice(0, end < 0 ? words.length : end).join(" ")).slice(0, 4);
}

/** Whether every term of `concept` occurs, in any singular/plural form, in already-normalized `text`. */
export function hasConcept(concept: readonly string[], text: string) {
	return concept.length > 0 && topicTermHits(concept, text, true) === concept.length;
}

/** Terms of the description that the title does not have: secondary, lower-weight keys. */
export function descriptionKeys(node: Pick<RoadmapNode, "title" | "description">) {
	const title = new Set(topicKeys(node).flatMap(inflections));
	return studyTerms(node.description ?? "").filter(t => !title.has(t) && !/\d/.test(t)).slice(0, 12);
}

/** Exercise ids a text names: "E119", "[E124]", "E7". Upper-case E followed by 1–4 digits. */
export function exerciseIds(text: string) {
	return [...new Set([...(text ?? "").matchAll(/(?<![\p{L}\p{N}])E(\d{1,4})(?![\p{L}\p{N}])/gu)].map(m => canonicalExerciseId("E" + m[1]!)))];
}

/** Canonical form of an exercise id: "E7" and "E007" are the same exercise. */
export function canonicalExerciseId(id: string) {
	const m = id.match(/^\[?E(\d{1,4})\]?$/i);
	return m ? "E" + String(Number(m[1])).padStart(3, "0") : id;
}

/** Plural/singular variants for inflection-tolerant matching ("arbol" ↔ "arboles", "monitor" ↔ "monitores"). */
export function inflections(term: string) {
	if (term.length < 4) return [term];
	if (term.endsWith("es")) return [term, term.slice(0, -2), term.slice(0, -1)];
	if (term.endsWith("s")) return [term, term.slice(0, -1)];
	return [term, term + "s", term + "es"];
}

/**
 * How many of `keys` occur as whole words in already-normalized `text`. Spanish
 * nominalizations ("escalabilidad") also match their adjective ("escalable").
 * `inflect` additionally accepts the singular/plural form of each key.
 */
export function topicTermHits(keys: readonly string[], text: string, inflect = false) {
	const haystack = " " + text + " ";
	return keys.filter(k => {
		if ((inflect ? inflections(k) : [k]).some(form => haystack.includes(" " + form + " "))) return true;
		if (!k.endsWith("bilidad")) return false;
		const adjective = k.slice(0, -7) + "ble";
		return haystack.includes(" " + adjective + " ") || haystack.includes(" " + adjective + "s ");
	}).length;
}

/** The minimum number of key hits that counts as a confident topic match. */
export function topicMatchThreshold(keys: readonly string[]) {
	return Math.min(2, keys.length);
}

export function shiftDay(day: string, offset: number) {
	const d = new Date(day + "T12:00:00Z");
	d.setUTCDate(d.getUTCDate() + offset);
	return d.toISOString().slice(0, 10);
}

/** How much the scheduler favours a topic because of past exams (0–24). Without an analysis, the matching file count. */
export function examPriority(topic: Pick<StudyTopic, "exams" | "examStats">) {
	const s = topic.examStats;
	if (s && s.totalSittings > 0) return Math.round(Math.min(24, 40 * s.weight + 10 * s.frequency));
	return Math.min(12, 3 * topic.exams);
}

/** A topic worth extra past-exam practice: a large share of the points, or present in most sittings. */
export function isHighExamWeight(stats?: TopicExamStats) {
	return !!stats && stats.exercises > 0 && (stats.weight >= 0.15 || (stats.totalSittings >= 2 && stats.frequency >= 0.5));
}

/** The past-exam exercise to practise: the topic's dominant exercise type, newest sitting first. */
function pastExamReading(stats: TopicExamStats): Reading | undefined {
	const ref: ExamExerciseRef | undefined = stats.practice.find(p => p.type === stats.dominantType) ?? stats.practice[0];
	if (!ref) return undefined;
	return { id: ref.documentId, path: ref.path, kind: "exam", score: 0, page: ref.page, exercise: ref.label, points: ref.points,
		reason: `Past exam · ${ref.sitting} · ${EXERCISE_TYPE_LABELS[ref.type]}` };
}

export function tasksForTopic(topic: StudyTopic): CalendarTask[] {
	const { node, status, due, sources, exams, examStats } = topic;
	const tasks: CalendarTask[] = [];
	const weak = status === "watchpoint" || status === "with_hints";
	const heavy = isHighExamWeight(examStats);
	const demanding = sources.some(s => s.kind === "exam" && (s.points ?? 0) >= 3) || node.estimatedMinutes >= 40 || node.integrativeCheckpoint ||
		examStats?.difficulty?.level === "hard" ||
		/\b(prove|demostrar|implementar|analizar|design|disenar)\b/.test(normalizeStudyText(node.operators.join(" ")));
	function add(mode: TopicTaskMode, minutes: number, reason: string, source?: Reading) {
		const pastPaper = mode === "practice" && tasks.some(t => t.mode === "practice");
		const preferred = source ?? (mode === "practice"
			? (pastPaper ? sources.find(s => s.kind === "exam") : practiceReading(sources)) ??
				sources.find(s => s.kind === "exam") ?? sources[0]
			: mode === "teach" ? (isMockTopic(node) ? sources.find(s => s.kind === "exam") : ownTheoryReading(topic)) ?? sources[0] : undefined);
		const stage = tasks.length;
		const pastExam = mode === "practice" && !!source && source.kind === "exam";
		tasks.push({ id: JSON.stringify([topic.goalId, node.id, mode, stage, status, due, topic.evidenceAt]), topic, mode,
			minutes, stage, reason, source: preferred, ...planSession(topic, mode, minutes, preferred, pastExam) });
	}
	if (due) add(due, 15, "Review due from prior evidence");
	if (status === "consolidated") {
		if (!due && topic.nextReview && (!topic.deadline || topic.nextReview < topic.deadline)) {
			add("refresh_check", 15, "Spaced review after independent work");
			tasks[0]!.earliest = topic.nextReview;
		}
		return tasks;
	}
	if (status === "untested") add("teach", Math.max(10, Math.min(60, node.estimatedMinutes)), "New topic");
	if (weak || status === "untested" || demanding || exams > 0 || heavy) {
		add("practice", demanding || weak ? 35 : 20, weak ? "Previous difficulty" : demanding ? "Extended exercise" : "Apply the topic");
		if (!weak && !demanding) tasks.at(-1)!.skippable = true;
	}
	if (heavy && examStats) {
		// Heavily assessed topics get a timed attempt at a real past-exam exercise of the type that is usually asked.
		const share = Math.round(examStats.weight * 100);
		const type = examStats.dominantType ? EXERCISE_TYPE_LABELS[examStats.dominantType] : "Past-exam exercise";
		add("practice", 20 + Math.min(25, Math.round(examStats.weight * 60)),
			`Past-exam practice · ${type} · ${share}% of exam ${examStats.weightBasis === "exercises" ? "exercises" : "points"}, ${examStats.sittings}/${examStats.totalSittings} sittings`,
			pastExamReading(examStats));
	} else if (exams >= 2 && (weak || demanding || status === "untested") && !(examStats && examStats.totalSittings > 0 && !examStats.exercises)) {
		add("practice", 25, "Recurring past-paper topic");
	}
	if (!due || weak || status === "untested") add("blind_retest", 15, "Recall without hints");
	return tasks;
}

const fileLabel = (path: string) => (path.split("/").pop() ?? path).replace(/\.[^.]+$/, "");
const where = (r: Pick<Reading, "path" | "page">) => fileLabel(r.path) + (r.page ? ", p. " + r.page : "");
/** "E119 and E124" or "Ejercicio 2": every exercise a reading names. */
const exerciseNames = (r: Pick<Reading, "exercise" | "exercises">, lang: CourseLanguage = "en") => {
	const list = r.exercises?.length ? r.exercises : r.exercise ? [r.exercise] : [];
	return list.length > 1 ? list.slice(0, -1).join(", ") + (lang === "es" ? " y " : " and ") + list.at(-1) : list[0] ?? "";
};
const joinList = (items: string[], lang: CourseLanguage) =>
	items.length > 1 ? items.slice(0, -1).join(", ") + (lang === "es" ? " y " : " and ") + items.at(-1) : items[0] ?? "";

function plannedFrom(r: Reading, role: PlannedSourceRole): PlannedSource {
	const pages = r.pages?.length ? r.pages : r.page ? [r.page] : [];
	const exercises = r.exercises?.length ? r.exercises : r.exercise ? [r.exercise] : [];
	return { id: r.id, path: r.path, kind: r.kind, role, ...(pages.length ? { pages } : {}),
		...(role === "exercise" && exercises.length ? { exercises } : {}) };
}

/**
 * The session spec shown before launch: a concrete objective, what to review first,
 * a measurable pass criterion and the sources to use. Blind retests list no theory
 * and no weak points, so the check stays blind.
 */
export function planSession(topic: StudyTopic, mode: TopicTaskMode, minutes: number, primary?: Reading, pastExam = false):
	Pick<CalendarTask, "objective" | "priorReview" | "priorReviewTargets" | "passCriterion" | "sources"> {
	const title = topic.node.title;
	const es = topicLanguage(topic) === "es";
	const teaching = theoryReading(topic);
	const exercise = primary && (isPracticeKind(primary.kind) || primary.kind === "exam") ? primary : practiceReading(topic.sources);
	const sources: PlannedSource[] = [];
	const push = (r: Reading | undefined, role: PlannedSourceRole) => {
		if (r && !sources.some(s => s.id === r.id)) sources.push(plannedFrom(r, role));
	};
	const skills = topic.node.operators.map(o => o.trim()).filter(Boolean).slice(0, 3);
	const names = (r: Reading) => exerciseNames(r, es ? "es" : "en");
	const target = exercise ? (exercise.exercise ? `${names(exercise)} ${es ? "de" : "of"} ${fileLabel(exercise.path)}` : `${es ? "un ejercicio de" : "an exercise from"} ${where(exercise)}`) : "";
	const review = priorReviewFor(topic, mode, es);
	let objective: string, passCriterion: string;
	if (isMockTopic(topic.node) && mode !== "blind_retest" && mode !== "refresh_check") {
		// A mock exam is sat, not taught: real past-exam exercises, timed, without notes.
		const paper = primary?.kind === "exam" ? primary : topic.sources.find(s => s.kind === "exam") ?? exercise;
		const time = Math.max(minutes, topic.node.estimatedMinutes || 0);
		const what = paper ? (paper.exercise ? `${names(paper)} ${es ? "de" : "of"} ${fileLabel(paper.path)}`
			: es ? `los ejercicios de ${where(paper)} que nombra el tema` : `the exercises from ${where(paper)} named in the topic`)
			: es ? "ejercicios de exámenes anteriores de estos temas" : "past-exam exercises on these topics";
		push(paper, "exercise");
		const practiceReview = priorReviewFor(topic, "practice", es);
		return es ? {
			objective: `Hacer ${title} en condiciones de examen: resolver ${what} en ${time} minutos, sin apuntes ni pistas.`,
			passCriterion: `Terminar en ${time} minutos sin pistas, con al menos la mitad de los puntos; después repasar cada error.`,
			sources, ...practiceReview,
		} : {
			objective: `Sit ${title} under exam conditions: solve ${what} in ${time} minutes, without notes or hints.`,
			passCriterion: `Finish within ${time} minutes without hints, scoring at least half the points; then go through every mistake.`,
			sources, ...practiceReview,
		};
	}
	switch (mode) {
		case "teach": {
			// A lesson is taught from the topic's own files; a prerequisite's lecture is only read next to practice.
			const chosen = primary && isTeachingKind(primary.kind) ? primary : ownTheoryReading(topic) ?? primary ?? teaching;
			// A lesson starts at its first page, unless the topic names one of its sections.
			const lesson = chosen?.start !== undefined && isTeachingKind(chosen.kind) ? { ...chosen, page: chosen.start, pages: undefined } : chosen;
			push(lesson, "read");
			push(exercise, "exercise");
			const outline = (lesson?.outline ?? []).slice(0, 6);
			if (es) {
				objective = `Aprender ${title}${lesson ? ` con ${where(lesson)}` : ""}` +
					(outline.length ? ` (${joinList(outline, "es")})` : "") + " y saber explicarlo con tus palabras.";
				passCriterion = `Explicar ${title} con tus palabras y acertar al menos 2 de 3 preguntas de comprobación.`;
			} else {
				objective = `Learn ${title}${lesson ? ` from ${where(lesson)}` : ""}` + (outline.length ? ` (${joinList(outline, "en")})` : "") +
					(skills.length ? ` and be able to ${skills.join(", ")}` : " and explain it in your own words") + ".";
				passCriterion = `Explain ${title} in your own words and answer at least 2 of 3 check questions correctly.`;
			}
			break;
		}
		case "practice": {
			push(exercise ?? primary, "exercise");
			push(teaching, "read");
			if (pastExam && exercise) {
				objective = es ? `Resolver ${target} en condiciones de examen en ${minutes} minutos.` : `Solve ${target} under exam conditions in ${minutes} minutes.`;
				passCriterion = (es ? `Resolver ${target} sin pistas en ${minutes} minutos` : `Solve ${target} without hints in ${minutes} minutes`) +
					(exercise.points ? (es ? `, con al menos ${Math.ceil(exercise.points / 2)} de ${exercise.points} puntos.`
						: `, scoring at least ${Math.ceil(exercise.points / 2)} of ${exercise.points} points.`) : ".");
			} else if (es) {
				objective = target ? `Aplicar ${title} resolviendo ${target}.` : `Aplicar ${title} en un ejercicio de práctica.`;
				passCriterion = `Resolver ${target || "un ejercicio"} con como mucho una pequeña pista y sin ver la solución.`;
			} else {
				objective = target ? `Apply ${title} by solving ${target}.` : `Apply ${title} to a practice exercise.`;
				passCriterion = `Solve ${target || "one exercise"} with at most one small nudge and no worked solution.`;
			}
			break;
		}
		case "blind_retest":
			push(exercise, "exercise");
			objective = es ? `Recordar ${title} de memoria, sin apuntes ni pistas.` : `Recall ${title} from memory, without notes or hints.`;
			passCriterion = es ? `Resolver ${target || "un problema nuevo de este tema"} sin pistas. Cuenta como comprobación independiente.`
				: `Solve ${target || "a fresh problem on this topic"} without hints. This counts as an independent check.`;
			break;
		case "refresh_check":
			push(teaching ?? primary, "read");
			push(exercise, "exercise");
			objective = es ? `Repasar ${title} con un breve resumen${teaching ? ` de ${where(teaching)}` : ""} y confirmar que lo sigues dominando.`
				: `Refresh ${title} with a short recap${teaching ? ` of ${where(teaching)}` : ""}, then confirm you still master it.`;
			passCriterion = es ? "Responder sin ayuda al menos 2 de 3 preguntas de memoria." : `Answer at least 2 of 3 recall questions without help.`;
			break;
	}
	return { objective, passCriterion, sources, ...review };
}

/** What to review before a session, in the course language. Items about a prerequisite carry its node and competencies. */
function priorReviewFor(topic: StudyTopic, mode: TopicTaskMode, es = false): Pick<CalendarTask, "priorReview" | "priorReviewTargets"> {
	const review = topic.review;
	if (!review || mode === "blind_retest") return { priorReview: [] };
	const out: string[] = [];
	const targets: PriorReviewTarget[] = [];
	for (const p of review.prerequisites.filter(p => p.status !== "consolidated").slice(0, 2)) {
		const item = es ? `Requisito previo: ${p.title} (${STATUS_ES[p.status]})` : `Prerequisite: ${p.title} (${MASTERY_STATUS_LABELS[p.status]})`;
		out.push(item);
		targets.push({ item, nodeId: p.nodeId, competencyIds: [...(p.competencyIds ?? [])] });
	}
	for (const skill of review.weakSkills.slice(0, 2)) out.push(`${es ? "Punto débil" : "Weak point"}: ${skill}`);
	if (review.lastSession && mode !== "teach") {
		out.push(`${es ? "Sesión anterior" : "Previous session"}: ${review.lastSession.title} (${review.lastSession.at.slice(0, 10)})`);
	}
	return { priorReview: out, ...(targets.length ? { priorReviewTargets: targets } : {}) };
}

/** Minutes a condensed teach session takes when the learner turns a lesson into a short review. */
export const SHORT_REVIEW_MINUTES = 15;

/** Stable key of a topic across subjects: goal id and roadmap node id. */
export function planKey(goalId: string, nodeId: string) {
	return JSON.stringify([goalId, nodeId]);
}

/** Learner choices that change what the scheduler plans, on top of availability. */
export type ScheduleOptions = {
	/** Minutes for one date (YYYY-MM-DD), replacing the weekday default. A day off still wins. */
	dateMinutes?: Readonly<Record<string, number>>;
	/** Score added to every task of a goal (by goal id): positive favours the subject, negative defers it. */
	goalBonus?: Readonly<Record<string, number>>;
	/** Goals left out of the plan entirely. */
	excludedGoals?: ReadonlySet<string>;
	/** Topics (planKey) left out of the plan. They count as introduced, so later topics are not blocked. */
	dropped?: ReadonlySet<string>;
	/** Topics (planKey) whose lesson is condensed into a short review of SHORT_REVIEW_MINUTES. */
	shortened?: ReadonlySet<string>;
	/** How the latest calendar session of each topic (planKey) went, from its real session evidence. */
	performance?: ReadonlyMap<string, TopicPerformance>;
	/** Pending task ids that reschedule a missed session, with the date that was missed. Scheduled first. */
	missed?: ReadonlyMap<string, string>;
	/** Sessions not tied to one topic's own plan (pre-exam reviews, mock exams), appended after the topic sessions. */
	extraTasks?: readonly CalendarTask[];
	/**
	 * The app's single next step (buildRecommendationSnapshot), mapped to the calendar. On the first day its
	 * topic's next session (or the subject's next mock exam) goes first when it fits, so the calendar and the
	 * dashboard never disagree about what to do now.
	 */
	nextStep?: CalendarNextStep;
};

/** A recommendation the calendar can plan: one topic of a goal, or a goal's mock exam. */
export type CalendarNextStep = { id: string; goalId: string; nodeId?: string; mode: CalendarTaskMode; title: string };

/** How a topic's latest calendar session went (Module 5). Derived from session evidence, never self-reported. */
export type TopicPerformance = {
	outcome: "passed" | "not_passed";
	/** Passed with every graded answer correct and unassisted. */
	easy: boolean;
	/** The date (YYYY-MM-DD) of the session. */
	date: string;
	mode: CalendarTaskMode;
	/** The calendar task the session was launched for. */
	taskId: string;
	/** Plain-English summary of the evidence, e.g. "1 of 3 checks correct". */
	summary?: string;
	/** Missed in a saved mock exam: the exam task, so the follow-up reuses the exam's follow-up launch. */
	examFollowUp?: { simId: string; examTaskId: string };
};

/** Score added to a follow-up after a missed pass criterion, so it lands within a day or two. */
export const FOLLOW_UP_BONUS = 30;
/** Score added to a session that reschedules a missed one. */
export const MISSED_BONUS = 40;
/** Score added to a mock exam, so it is not crowded out by single-topic sessions in its window. */
export const MOCK_EXAM_BONUS = 20;
/** Score that puts the app's next step first on the first day. */
const NEXT_STEP_BONUS = 1000;

/**
 * Replans a topic from how its last session went. Ids of the topic's own sessions never change, so
 * checkmarks and links still match.
 *
 * - Not passed: a 20-minute follow-up (review the weak points, then practise) from the next day, before the
 *   topic's other sessions; the blind retest keeps its usual gap after it.
 * - Passed easily (every graded answer independent): plain application practice is skipped.
 *
 * Recall intervals are never computed here: when a retest or review falls due is decided by the learner
 * memory (deriveCompetencyState: dueState, nextDueAt) and, for flashcards, by FSRS in the Flashcards plugin.
 */
export function adaptTopicTasks(topic: StudyTopic, tasks: CalendarTask[], perf?: TopicPerformance): CalendarTask[] {
	if (!perf || topic.status === "consolidated") return tasks;
	if (perf.outcome === "not_passed") {
		const source = practiceReading(topic.sources) ?? topic.sources[0];
		const plan = planSession(topic, "practice", 20, source);
		const what = perf.mode === "mock_exam" ? "mock exam" : "session";
		const es = topicLanguage(topic) === "es";
		const followUp: CalendarTask = {
			id: JSON.stringify(["follow_up", perf.taskId, topic.goalId, topic.node.id]), topic, mode: "practice", minutes: 20, stage: 0,
			earliest: shiftDay(perf.date, 1), kind: "follow_up", source, ...(perf.examFollowUp ? { examFollowUp: perf.examFollowUp } : {}),
			reason: `Follow-up: the ${what} on ${perf.date} did not meet its pass criterion${perf.summary ? ` (${perf.summary})` : ""}`,
			...plan,
			objective: (es ? `Cerrar los fallos ${perf.mode === "mock_exam" ? "del último simulacro" : "de la última sesión"} de ${topic.node.title}: `
				: `Close the gaps from the last ${what} on ${topic.node.title}: `) + plan.objective.charAt(0).toLowerCase() + plan.objective.slice(1),
			priorReview: [es ? `Qué falló ${perf.mode === "mock_exam" ? "en el simulacro" : "en la sesión"} del ${perf.date}` : `What went wrong in the ${what} on ${perf.date}`,
				...plan.priorReview].slice(0, 4),
		};
		return [followUp, ...tasks];
	}
	return perf.easy ? tasks.filter(t => !t.skippable) : tasks;
}

/** Whether the learner left this topic out of the plan, directly or with its whole subject. */
export function isTopicLeftOut(topic: Pick<StudyTopic, "goalId" | "node">, opts: ScheduleOptions = {}) {
	return !!opts.excludedGoals?.has(topic.goalId) || !!opts.dropped?.has(planKey(topic.goalId, topic.node.id));
}

/** The sessions planned for a topic after the learner's plan changes (dropped topics, short reviews). */
export function plannedTasksForTopic(topic: StudyTopic, opts: ScheduleOptions = {}): CalendarTask[] {
	if (isTopicLeftOut(topic, opts)) return [];
	const tasks = adaptTopicTasks(topic, tasksForTopic(topic), opts.performance?.get(planKey(topic.goalId, topic.node.id)));
	if (!opts.shortened?.has(planKey(topic.goalId, topic.node.id))) return tasks;
	return tasks.map(task => task.mode === "teach" && task.minutes > SHORT_REVIEW_MINUTES
		? { ...task, minutes: SHORT_REVIEW_MINUTES, reason: "Short review (plan condensed to fit your time)" }
		: task);
}

/** A session planned for a launch outside the calendar day view (topic list, map, Today). */
export type LaunchSessionPlan = {
	task: CalendarTask;
	/** True when `task` is one of the calendar's own pending tasks, so launching it can complete that task. */
	calendar: boolean;
};

/**
 * Plans a session on one topic started from anywhere (topic list, map, Today), whatever the calendar date:
 * the calendar's own pending task of that mode when there is one (any date, also one that does not fit
 * before the exam), else the topic's plan ignoring checkmarks and plan choices, else a plan built for the
 * requested mode. The plan always comes from the same planner as the calendar.
 */
export function planTopicLaunch(topic: StudyTopic, mode: TopicTaskMode, opts: {
	options?: ScheduleOptions; done?: ReadonlySet<string>; preferExam?: boolean;
} = {}): LaunchSessionPlan {
	const pick = (list: readonly CalendarTask[]) => {
		const own = list.filter(t => t.mode === mode && !t.examFollowUp && t.kind !== "mock_exam" && t.kind !== "final_review");
		if (mode !== "practice") return own[0];
		return (opts.preferExam ? own.find(t => t.source?.kind === "exam") : own.find(t => t.source?.kind !== "exam")) ?? own[0];
	};
	const pending = plannedTasksForTopic(topic, opts.options).filter(t => !opts.done?.has(t.id));
	const scheduled = pick(pending);
	if (scheduled) return { task: scheduled, calendar: true };
	const own = pick(tasksForTopic(topic));
	if (own) return { task: own, calendar: false };
	const minutes = mode === "teach" ? Math.max(10, Math.min(60, topic.node.estimatedMinutes)) : mode === "practice" ? 20 : 15;
	const source = mode === "practice"
		? (opts.preferExam ? topic.sources.find(s => s.kind === "exam") : undefined) ?? practiceReading(topic.sources) ?? topic.sources[0]
		: mode === "teach" ? ownTheoryReading(topic) ?? topic.sources[0] : undefined;
	const pastExam = mode === "practice" && !!opts.preferExam && source?.kind === "exam";
	return { calendar: false, task: {
		id: JSON.stringify(["launch", topic.goalId, topic.node.id, mode]), topic, mode, minutes, stage: 0, source,
		reason: "Started from the topic list", ...planSession(topic, mode, minutes, source, pastExam),
	} };
}

/** Minutes available on a date: 0 on a day off, else the date's own minutes, else the weekday default. */
export function dayCapacity(date: string, weekly: readonly number[], daysOff: ReadonlySet<string> = new Set(),
	dateMinutes: Readonly<Record<string, number>> = {}) {
	if (daysOff.has(date)) return 0;
	const weekday = (new Date(date + "T12:00:00Z").getUTCDay() + 6) % 7;
	const own = Object.hasOwn(dateMinutes, date) ? dateMinutes[date] : undefined;
	return Math.max(0, Math.min(1440, Math.round(own ?? weekly[weekday] ?? 0)));
}

/**
 * Score added to a topic never studied yet (mastery still untested) when its exam is within
 * NEW_TOPIC_WINDOW_DAYS: its lesson outranks short blind retests and reviews of topics already studied
 * (a due retest of a weak topic scores 28 + 16), so new topics are not pushed out of the schedule.
 * Every session of the topic gets it, so topics that are all new keep their usual order between them.
 */
export const NEW_TOPIC_BONUS = 50;
export const NEW_TOPIC_WINDOW_DAYS = 21;
function newTopicBonus(task: CalendarTask, remaining: number) {
	if (task.kind || task.topic.status !== "untested" || remaining > NEW_TOPIC_WINDOW_DAYS) return 0;
	return NEW_TOPIC_BONUS;
}

/** How far back the subject balance looks, in days, besides the current day. */
const BALANCE_WINDOW = 2;
/** Score lost per minute a subject already got today and in the balance window. */
const BALANCE_PER_MINUTE = 0.5;

export function scheduleStudy(topics: StudyTopic[], start: string, weekly: number[],
	done: ReadonlySet<string> = new Set(), horizon = 90, usedToday = 0, daysOff: ReadonlySet<string> = new Set(),
	completedOn: ReadonlyMap<string, string> = new Map(), opts: ScheduleOptions = {}) {
	const days: { date: string; available: number; tasks: CalendarTask[] }[] = [];
	const planned = new Map(topics.map(t => [t, plannedTasksForTopic(t, opts)]));
	const step = opts.nextStep;
	let stepTopic: StudyTopic | undefined;
	const pending = [...topics.flatMap(t => planned.get(t)!), ...(opts.extraTasks ?? [])].filter(t => !done.has(t.id))
		.map(t => opts.missed?.has(t.id) ? { ...t, missedOn: opts.missed.get(t.id)!, reason: `Missed on ${opts.missed.get(t.id)} · rescheduled first · ${t.reason}` } : t)
		.map(t => {
			if (!step || stepTopic || t.topic.goalId !== step.goalId) return t;
			const hit = step.mode === "mock_exam" ? t.mode === "mock_exam" : t.topic.node.id === step.nodeId && t.mode !== "mock_exam";
			if (!hit) return t;
			stepTopic = t.topic;
			// The app recommends it now: a mock exam waits for no window, and the reason says why it is first.
			return { ...t, ...(t.mode === "mock_exam" ? { earliest: start } : {}), reason: `Recommended next step · ${t.reason}` };
		});
	const previous = new Map<StudyTopic, number>();
	const key = planKey;
	const introduced = new Set(topics.filter(t => t.status !== "untested" || isTopicLeftOut(t, opts)).map(t => key(t.goalId, t.node.id)));
	for (const t of topics) {
		for (const task of planned.get(t)!) {
			const completed = completedOn.get(task.id);
			if (completed && done.has(task.id)) previous.set(t, Math.round((Date.parse(completed) - Date.parse(start)) / 86400000));
		}
		if (!pending.some(p => p.topic === t && p.mode === "teach")) introduced.add(key(t.goalId, t.node.id));
	}
	// Minutes per subject on each past day, so one subject cannot take every day while another exam is close.
	const history: Map<string, number>[] = [];
	for (let i = 0; i < horizon; i++) {
		const date = shiftDay(start, i);
		const capacity = dayCapacity(date, weekly, daysOff, opts.dateMinutes);
		let left = capacity - (i === 0 ? usedToday : 0);
		const tasks: CalendarTask[] = [];
		const subjects = new Map<string, number>();
		const studied = new Map<string, number>();
		const recent = (subject: string) => history.slice(-BALANCE_WINDOW).reduce((n, d) => n + (d.get(subject) ?? 0), studied.get(subject) ?? 0);
		while (left >= 10 && pending.length) {
			const seen = new Set<StudyTopic>();
			let best = -1, max = -Infinity;
			for (const [j, task] of pending.entries()) {
				const t = task.topic;
				if (seen.has(t)) continue;
				seen.add(t);
				if ((task.earliest && task.earliest > date) || task.minutes > left || (t.deadline && date >= t.deadline)) continue;
				if (t.node.prerequisites.some(id => !introduced.has(key(t.goalId, id)))) continue;
				const last = previous.get(t);
				const remaining = t.deadline ? (Date.parse(t.deadline) - Date.parse(date)) / 86400000 : Infinity;
				if (last !== undefined && i - last < (task.mode === "blind_retest" ? 2 : 1) && remaining > 1) continue;
				const score = 160 / Math.max(1, remaining) + (t.due && !task.stage ? 28 : 0) +
					(t.status === "watchpoint" ? 16 : t.status === "with_hints" ? 10 : 0) +
					examPriority(t) + (t.node.optional ? -24 : 0) + (opts.goalBonus?.[t.goalId] ?? 0) + newTopicBonus(task, remaining) +
					(task.missedOn ? MISSED_BONUS : 0) + (task.kind === "follow_up" ? FOLLOW_UP_BONUS : 0) + (task.kind === "mock_exam" ? MOCK_EXAM_BONUS : 0) +
					(i === 0 && t === stepTopic ? NEXT_STEP_BONUS : 0) -
					// Suggested (inferred) prerequisites are soft: they only delay a topic a little.
					(t.examStats?.prerequisites.some(p => p.inferred && !introduced.has(key(t.goalId, p.nodeId))) ? 6 : 0) -
					// Balance: sessions of the same subject today, and its minutes today and in the last days, lower
					// its next session, so two close exams alternate instead of one subject taking every slot.
					// The same penalty applies to every topic of a subject, so it never reorders topics within one.
					(subjects.get(t.subject) ?? 0) * 12 - recent(t.subject) * BALANCE_PER_MINUTE + (last === undefined ? 0 : i - last);
				if (score > max) { best = j; max = score; }
			}
			if (best < 0) break;
			const task = pending.splice(best, 1)[0]!;
			tasks.push(task);
			left -= task.minutes;
			const t = task.topic;
			previous.set(t, i);
			subjects.set(t.subject, (subjects.get(t.subject) ?? 0) + 1);
			studied.set(t.subject, (studied.get(t.subject) ?? 0) + task.minutes);
			if (task.mode === "teach") introduced.add(key(t.goalId, t.node.id));
		}
		history.push(studied);
		days.push({ date, available: capacity, tasks });
	}
	return { days, pending };
}
