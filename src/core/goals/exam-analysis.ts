/**
 * Past-exam analysis. Pure and browser-safe: it reads the extracted pages of
 * past exams and returns, per plan topic, how often and how heavily it is
 * assessed, what kind of exercise asks for it and how hard those are, plus
 * prerequisites inferred from exercises that combine topics.
 *
 * Topic matching reuses the study planner's term matcher (`topicKeys`,
 * `topicTermHits`, `topicMatchThreshold`), so a topic matches an exercise on
 * the same terms it matches a file on. Spanish text is compared accent- and
 * case-insensitively through `normalizeStudyText`.
 */

import type { RoadmapNode } from "../contracts/goals.ts";
import {
	canonicalExerciseId, exerciseIds, hasConcept, headConcept, inflections, isMockTopic, normalizeStudyText, studyTerms, topicKeys, topicMatchThreshold,
	topicTermHits,
} from "./study-planner.ts";
import { headingTitle, markdownHeadings } from "./text-sections.ts";

/** Pages of a past exam; Markdown/text exams come as sections with their heading path. */
export type ExamDocument = { id: string; path: string; pages: { number?: number; text: string; heading?: string }[] };

export type ExerciseType = "theory" | "short_questions" | "problem" | "code" | "proof" | "trace" | "design";
export const EXERCISE_TYPE_LABELS: Record<ExerciseType, string> = {
	theory: "Theory question", short_questions: "Short questions", problem: "Problem / calculation",
	code: "Code writing", proof: "Proof", trace: "Trace / simulation", design: "Design",
};
export type DifficultyLevel = "easy" | "medium" | "hard";
export type ExerciseDifficulty = { level: DifficultyLevel; score: number; justification: string };

export type ExamSitting = {
	key: string; label: string; year?: number; month?: number;
	/** "Parcial 1", "Ordinaria", "Extraordinaria", "Final", "Midterm 2" … */
	session?: string;
	documents: string[];
};

export type ExamExercise = {
	id: string; documentId: string; path: string; sitting: string;
	/**
	 * "Ejercicio 3", "Problema 2", "Question 1" … or "Whole exam" when the paper has no exercise headings.
	 * An exercise with an id in its heading ("## Ejercicio 3 · [E119]") is labelled by its id ("E119").
	 */
	label: string; number?: number; page?: number; heading: string;
	/** Canonical exercise id ("E119") when the heading carries one. */
	exerciseId?: string;
	/** Exercise types or topics from the document's own index by type ("Índice por tipo" → "Monitores"). */
	categories?: string[];
	/** Points printed on the exercise (or the sum of its sub-parts' points). */
	points?: number; subparts: number; words: number;
	type: ExerciseType;
	/** Every type with keyword evidence, strongest first. */
	types: ExerciseType[];
	difficulty: ExerciseDifficulty;
	/** Topics the exercise is mainly about (best term coverage); its weight is split between them. */
	topics: string[];
	/** Other topics whose terms the exercise also uses. */
	related: string[];
};

export type ExamExerciseRef = {
	documentId: string; path: string; sitting: string; label: string; page?: number; points?: number;
	type: ExerciseType; difficulty: DifficultyLevel;
};
/**
 * The same exercises in two past-exam files (a PDF collection and its Markdown version). Counted once,
 * in the better-structured file (`countedHere`); nothing is deleted.
 */
export type ExamOverlap = {
	documentId: string; path: string;
	/** The other file. */
	withId: string; withPath: string;
	/** Exercises of this file found in the other one, out of this file's exercises. */
	shared: number; total: number;
	/** Whether the shared exercises are counted (and referenced) from this file. */
	countedHere: boolean;
	/** Exercise ids of the shared exercises, compressed ("E001–E045, E050"), when they have ids. */
	ids?: string;
};
export type TopicPrerequisite = { nodeId: string; title: string; inferred: boolean; evidence: string };
export type ExamTrend = "rising" | "steady" | "falling" | "unknown";
export type WeightBasis = "points" | "exercises" | "mixed";

export type TopicExamStats = {
	nodeId: string;
	/** Exercises mainly about this topic. */
	exercises: number;
	/** Sittings with at least one such exercise, out of `totalSittings`. */
	sittings: number; totalSittings: number; frequency: number;
	/** Share of all exam points (or of all exercises when points are missing). */
	weight: number; weightBasis: WeightBasis;
	lastYear?: number; lastSitting?: string; trend: ExamTrend;
	types: { type: ExerciseType; share: number }[];
	dominantType?: ExerciseType;
	difficulty?: ExerciseDifficulty;
	prerequisites: TopicPrerequisite[];
	/** Past-exam exercises to practise, dominant type first, newest first. */
	practice: ExamExerciseRef[];
};

export type InferredPrerequisite = { nodeId: string; prerequisiteId: string; support: number; evidence: string };

export type ExamAnalysis = {
	sittings: ExamSitting[];
	exercises: ExamExercise[];
	/** Exercises that matched no plan topic. */
	unmatched: number;
	weightBasis: WeightBasis;
	topics: Record<string, TopicExamStats>;
	inferredPrerequisites: InferredPrerequisite[];
	/** Exercises found again in another file and counted once (not in `exercises`). */
	duplicates: number;
	overlaps: ExamOverlap[];
	/** Files that only list exercises of other files (an index by id): not counted as sittings. */
	indexes: string[];
};

/** Compact form sent with a study course: the per-topic numbers travel on each topic. */
export type ExamAnalysisSummary = {
	sittings: Pick<ExamSitting, "label" | "year">[]; exercises: number; unmatched: number; weightBasis: WeightBasis;
	/** Exercises found in two files and counted once. */
	duplicates?: number;
};

export function summarizeExamAnalysis(analysis: ExamAnalysis): ExamAnalysisSummary {
	return {
		sittings: analysis.sittings.map(s => ({ label: s.label, ...(s.year ? { year: s.year } : {}) })),
		exercises: analysis.exercises.length, unmatched: analysis.unmatched, weightBasis: analysis.weightBasis,
		...(analysis.duplicates ? { duplicates: analysis.duplicates } : {}),
	};
}

// ---------------------------------------------------------------------------
// Sittings: date, year and session from the file name (then the paper's header)
// ---------------------------------------------------------------------------

const MONTHS: Record<string, number> = {
	enero: 1, febrero: 2, marzo: 3, abril: 4, mayo: 5, junio: 6, julio: 7, agosto: 8, septiembre: 9, setiembre: 9,
	octubre: 10, noviembre: 11, diciembre: 12, january: 1, february: 2, march: 3, april: 4, june: 6, july: 7,
	august: 8, september: 9, october: 10, november: 11, december: 12, januar: 1, februar: 2, marz: 3, juni: 6, juli: 7,
	oktober: 10, dezember: 12,
};
const MONTH_LABELS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ORDINALS: Record<string, number> = { primer: 1, primero: 1, first: 1, segundo: 2, second: 2, tercer: 3, tercero: 3, third: 3 };

type DateInfo = { year?: number; month?: number; session?: string };

function dateInfo(text: string, fileName = false): DateInfo {
	const t = normalizeStudyText(text);
	let month: number | undefined;
	let year: number | undefined;
	// "02/02/12": a slash date with a two-digit year (checked on the raw text, the separators matter).
	const short = text.match(/(?<!\d)(\d{1,2})\/(\d{1,2})\/(\d{2})(?!\d)/);
	if (short && Number(short[2]) >= 1 && Number(short[2]) <= 12) { year = 2000 + Number(short[3]); month = Number(short[2]); }
	// Full dates: 2026 01 09 or 09 01 2026 (normalized from 2026-01-09, 09/01/2026 …).
	const iso = t.match(/\b((?:19|20)\d{2}) (\d{1,2}) (\d{1,2})\b/);
	const dmy = t.match(/\b(\d{1,2}) (\d{1,2}) ((?:19|20)\d{2})\b/);
	if (year) { /* two-digit slash date above */ }
	else if (iso && Number(iso[2]) >= 1 && Number(iso[2]) <= 12) { year = Number(iso[1]); month = Number(iso[2]); }
	else if (dmy && Number(dmy[2]) >= 1 && Number(dmy[2]) <= 12) { year = Number(dmy[3]); month = Number(dmy[2]); }
	if (!month) {
		const name = t.split(" ").find(w => Object.hasOwn(MONTHS, w));
		if (name) month = MONTHS[name];
	}
	if (!year) {
		// An academic year (2022-23, 2022/2023) means the second year unless the month falls in the autumn.
		const academic = t.match(/\b((?:19|20)\d{2}) ((?:19|20)?\d{2})\b/);
		const first = academic ? Number(academic[1]) : NaN;
		const second = academic ? Number(academic[2]!.length === 2 ? academic[1]!.slice(0, 2) + academic[2] : academic[2]) : NaN;
		if (academic && second === first + 1) year = month && month >= 9 ? first : second;
		else {
			const years = (t.match(/\b(?:19|20)\d{2}\b/g) ?? []).map(Number);
			if (years.length) year = Math.max(...years);
		}
	}
	let session: string | undefined;
	const partial = t.match(/\b(?:(primer|primero|segundo|tercer|tercero|first|second|third|\d(?:er|o|a|nd|st|rd|th)?) )?(parcial|midterm)(?: (\d))?\b/);
	if (partial) {
		const n = partial[3] ?? partial[1];
		const num = n ? parseInt(n, 10) || ORDINALS[n] : undefined;
		session = (partial[2] === "parcial" ? "Parcial" : "Midterm") + (num ? " " + num : "");
	} else if (/\bextraordinari[ao]\b/.test(t)) session = "Extraordinaria";
	else if (/\bordinari[ao]\b/.test(t)) session = "Ordinaria";
	else if (/\b(?:(\d)a?|primera|segunda|tercera) conv(?:ocatoria)?\b/.test(t)) {
		const m = t.match(/\b(?:(\d)a?|(primera|segunda|tercera)) conv(?:ocatoria)?\b/)!;
		session = "Convocatoria " + (m[1] ?? { primera: "1", segunda: "2", tercera: "3" }[m[2]!]);
	}
	else if (/\b(?:recuperacion|resit|retake)\b/.test(t)) session = "Resit";
	// A bare "final" only counts in a file name: in a paper's text it is usually prose ("final answer").
	else if (/\b(?:examen final|final exam)\b/.test(t) || (fileName && /\bfinal\b/.test(t))) session = "Final";
	return { year, month, session };
}

type Sitting = DateInfo & { key: string; label: string };

function sittingFrom(info: DateInfo, fallback: string, docId: string): Sitting {
	const label = [info.session, info.month ? MONTH_LABELS[info.month - 1] : undefined, info.year].filter(Boolean).join(" ");
	// Without a month or session, two papers of one year may be different sittings: keep them apart.
	const key = info.month || info.session ? [info.year ?? "", info.month ?? "", info.session ?? ""].join("|") : "doc:" + docId;
	return { ...info, key, label: label || fallback };
}

function sittingOf(doc: ExamDocument): Sitting {
	const name = doc.path.split("/").pop()!.replace(/\.[A-Za-z0-9]{1,5}$/, "");
	const fromName = dateInfo(name, true);
	const header = dateInfo(doc.pages[0]?.text.slice(0, 400) ?? "");
	return sittingFrom({
		year: fromName.year ?? header.year, month: fromName.month ?? header.month, session: fromName.session ?? header.session,
	}, name, doc.id);
}

/** A heading or page header that names one sitting: a year plus a month or a session ("1ª Convocatoria … 2 de febrero de 2022"). */
function sittingHeading(text: string): Sitting | undefined {
	if (text.length > 160) return undefined;
	const info = dateInfo(text);
	return info.year && (info.month || info.session) ? sittingFrom(info, text, "") : undefined;
}

// ---------------------------------------------------------------------------
// Exercise splitting and points
// ---------------------------------------------------------------------------

const HEADING = /^[\s#*_>|-]*(?:(ejercicio|problema|pregunta|cuesti[oó]n|exercise|question|problem|task|aufgabe)\s*(?:n[º°o]?\.?\s*|#\s*)?(\d{1,3}|[IVX]{1,4})|(E)(\d{1,2}))(?![.,]\d)(?=$|[\s.,:)\-–—(*_[])/i;
/** An exercise id at the start of a line ("E119.", "[E119]", "**E7**"), never in a list item. */
const ID_HEADING = /^[\s#*_>|]*\[?E(\d{1,4})\]?(?![.,]\d)(?=$|[\s.,:)\-–—(*_\]])/;
/** An exercise id later in an exercise heading: "## Ejercicio 3 (1.5 ptos.) · [E119]". */
const BRACKET_ID = /\[E(\d{1,4})\]/;
const MD_HEADING = /^ {0,3}(#{1,6})[ \t]+(.+?)[ \t]*#*[ \t]*$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const POINTS = [
	/(\d{1,3}(?:[.,]\d{1,2})?)\s*(?:puntos?|ptos?\.?|pts?\.?|points?|punkte|pkt\.?|marks?)(?![a-z])/i,
	/[([]\s*(\d{1,3}(?:[.,]\d{1,2})?)\s*p\.?\s*[)\]]/i,
	/(?:puntuaci[oó]n|valoraci[oó]n|score|peso)\s*[:=]?\s*(\d{1,3}(?:[.,]\d{1,2})?)/i,
];
const SUBPART = /^\s*(?:[-*]\s*)?(?:\(?([a-h])\)|([a-h])\.\s|(?:apartado|parte|part)\s+\(?([a-h])\)?(?:\b|$)|\(?(i{1,3}|iv|vi{0,3}|ix|x)\))/i;
const ROMAN: Record<string, number> = { I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6, VII: 7, VIII: 8, IX: 9, X: 10 };

/** Points printed in `line` ("2,5 puntos", "(3 pts)", "[1.5 p]", "Puntuación: 2"), if any. */
export function parsePoints(line: string): number | undefined {
	for (const re of POINTS) {
		const m = line.match(re);
		if (!m) continue;
		const value = Number(m[1]!.replace(",", "."));
		if (value > 0 && value <= 100) return value;
	}
	return undefined;
}

/**
 * The exercise a heading line starts, if any: its label, number and id. Ids are recognised as
 * "E119", "[E119]" at the start of a line or "[E119]" later in an exercise heading ("Ejercicio 3 · [E119]").
 */
export function exerciseHeading(line: string): { label: string; number: number; id?: string } | undefined {
	const m = line.match(HEADING);
	const roman = m?.[2] && /^[IVX]+$/i.test(m[2]) ? m[2] : undefined;
	// Roman numerals only in capitals, so "Pregunta i" in prose is not a heading.
	const word = m && !(roman && (roman !== roman.toUpperCase() || !ROMAN[roman])) ? m : undefined;
	// "### Anexo en C++ ([E005], …)" mentions an exercise; only an exercise heading carries its id further on.
	const idDigits = line.match(ID_HEADING)?.[1] ?? (word ? line.match(BRACKET_ID)?.[1] : undefined);
	if (!word && !idDigits) return undefined;
	const id = idDigits ? canonicalExerciseId("E" + idDigits) : undefined;
	if (word && word[1]) {
		const num = roman ? ROMAN[roman]! : Number(word[2]);
		const label = word[1][0]!.toUpperCase() + word[1].slice(1).toLowerCase() + " " + num;
		return { label: idDigits ? "E" + idDigits : label, number: num, ...(id ? { id } : {}) };
	}
	const digits = idDigits ?? word![4]!;
	return idDigits ? { label: "E" + digits, number: Number(digits), id: id! } : { label: "Exercise " + Number(digits), number: Number(digits) };
}

/** Canonical ids of the exercises whose headings appear in `text`. */
export function headingExerciseIds(text: string) {
	const ids: string[] = [];
	let fence: string | undefined;
	for (const line of text.split(/\r?\n/)) {
		const f = line.match(FENCE)?.[1];
		if (f) { if (!fence) fence = f[0]!; else if (f[0] === fence) fence = undefined; continue; }
		if (fence) continue;
		const id = exerciseHeading(line)?.id;
		if (id && !ids.includes(id)) ids.push(id);
	}
	return ids;
}

type RawBlock = {
	label: string; number?: number; page?: number; lines: string[]; id?: string;
	/** The sitting named by the enclosing heading or the page header (collections of several exams). */
	sitting?: Sitting;
	/** Heading level when the exercise starts at a Markdown heading. */
	level?: number;
};

function blockBody(block: RawBlock) {
	return block.lines.slice(1).join("\n");
}
const wordCount = (text: string) => normalizeStudyText(text).split(" ").filter(Boolean).length;

function splitBlocks(doc: ExamDocument): RawBlock[] {
	const blocks: RawBlock[] = [];
	let current: RawBlock | undefined;
	const preamble: string[] = [];
	const stack: { level: number; title: string; sitting?: Sitting }[] = [];
	let fence: string | undefined;
	for (const page of doc.pages) {
		const lines = page.text.split(/\r?\n/);
		// A running page header ("CONC 1ª Convocatoria 21-22 (02/02/22)") within the first lines names the sitting.
		const header = lines.filter(l => l.trim()).slice(0, 4);
		const pageSitting = MD_HEADING.test(header[0] ?? "") ? undefined
			: header.map(l => sittingHeading(l.trim())).find(Boolean);
		for (const line of lines) {
			const f = line.match(FENCE)?.[1];
			if (f) { if (!fence) fence = f[0]!; else if (f[0] === fence) fence = undefined; }
			const md = !fence && !f ? line.match(MD_HEADING) : null;
			const ex = !fence && !f ? exerciseHeading(line) : undefined;
			if (md) {
				const level = md[1]!.length;
				while (stack.length && stack.at(-1)!.level >= level) stack.pop();
				const title = headingTitle(md[2]!);
				stack.push({ level, title, sitting: ex ? undefined : sittingHeading(title) });
				// Another heading at the exercise's level or above ("## Anexo", "## Solución", "# Next sitting") ends it.
				if (!ex && current?.level !== undefined && level <= current.level) { current = undefined; continue; }
			}
			if (ex) {
				const sitting = stack.find(h => h.sitting)?.sitting ?? pageSitting;
				current = { label: ex.label, number: ex.number, page: page.number, lines: [line.trim()],
					...(ex.id ? { id: ex.id } : {}), ...(sitting ? { sitting } : {}), ...(md ? { level: md[1]!.length } : {}) };
				blocks.push(current);
			} else if (current) current.lines.push(line);
			else if (!blocks.length) preamble.push(line);
		}
	}
	if (!blocks.length) {
		const text = preamble.join("\n");
		return wordCount(text) ? [{ label: "Whole exam", page: doc.pages[0]?.number, lines: ["", ...preamble] }] : [];
	}
	// A heading repeated right after itself is a continuation ("Ejercicio 2 (cont.)", a page break).
	const merged: RawBlock[] = [];
	for (const block of blocks) {
		const prev = merged.at(-1);
		if (prev && prev.number === block.number && prev.label === block.label && wordCount(blockBody(prev)) >= 8) {
			prev.lines.push(...block.lines.slice(1));
		} else merged.push(block);
	}
	// A tiny block whose number appears again later is a marking table ("Ejercicio 1: 2 puntos"):
	// keep its points for the real exercise and drop it.
	return merged.filter((block, i) => {
		if (wordCount(blockBody(block)) >= 8) return true;
		const later = merged.slice(i + 1).find(b => b.label === block.label && wordCount(blockBody(b)) >= 8);
		if (!later) return true;
		const points = parsePoints(block.lines.join(" "));
		if (points !== undefined && headingPoints(later) === undefined) later.lines[0] += ` (${points} points)`;
		return false;
	});
}

function headingPoints(block: RawBlock) {
	const head = parsePoints(block.lines[0]!);
	if (head !== undefined) return head;
	// "(2,5 puntos)" on its own line right under the heading.
	for (const line of block.lines.slice(1, 3)) {
		if (line.trim().length && line.trim().length <= 60 && !SUBPART.test(line)) {
			const p = parsePoints(line);
			if (p !== undefined) return p;
		}
	}
	return undefined;
}

function subpartInfo(block: RawBlock) {
	const letters = new Set<string>();
	let points = 0, scored = 0;
	for (const line of block.lines.slice(1)) {
		const m = line.match(SUBPART);
		if (!m) continue;
		const id = (m[1] ?? m[2] ?? m[3] ?? m[4])!.toLowerCase();
		if (letters.has(id)) continue;
		letters.add(id);
		const p = parsePoints(line);
		if (p !== undefined) { points += p; scored++; }
	}
	return { count: letters.size, points: scored && scored === letters.size ? Math.round(points * 100) / 100 : undefined };
}

// ---------------------------------------------------------------------------
// Exercise type and difficulty (Spanish + English keywords on normalized text)
// ---------------------------------------------------------------------------

const TYPE_KEYWORDS: { type: ExerciseType; weight: number; re: RegExp }[] = [
	{ type: "proof", weight: 3, re: /\b(demuestra|demuestre|demostrar|demostracion|prueba que|pruebe que|probar que|deduce|deduzca|por induccion|prove|proof|show that|derive|by induction|beweisen|zeigen sie)\b/g },
	{ type: "code", weight: 2, re: /\b(implementa|implemente|implementar|implementacion|codifica|codifique|codigo|programa que|escribe un programa|escriba un programa|escribe una funcion|escriba una funcion|escribe un metodo|escriba un metodo|escribe una clase|escriba una clase|funcion que|metodo que|pseudocodigo|write a program|write a function|write a method|write code|implement|function that|method that|pseudocode|programm)\b/g },
	{ type: "trace", weight: 2, re: /\b(traza|trace|tracing|simula|simule|simular|simulacion|paso a paso|que imprime|que se imprime|que muestra por pantalla|salida del programa|salida por pantalla|valor final|estado de la pila|contenido de la pila|cronograma|diagrama de gantt|ejecucion|simulate|step by step|what is printed|what does it print|output of the program|final value|gantt)\b/g },
	{ type: "design", weight: 2, re: /\b(disena|disene|disenar|diseno|propon|proponga|proponer|modela|modele|modelar|arquitectura|diagrama de clases|entidad relacion|uml|design|propose|architecture|class diagram|er diagram|entwerfen)\b/g },
	{ type: "short_questions", weight: 2, re: /\b(tipo test|verdadero o falso|verdadero falso|true or false|true false|multiple choice|opcion multiple|respuesta corta|respuestas cortas|preguntas cortas|cuestiones cortas|short answer|short questions|respuesta correcta|correct answer)\b/g },
	{ type: "problem", weight: 1, re: /\b(calcula|calcule|calcular|calculo|determina|determine|determinar|obten|obtenga|obtener|halla|halle|hallar|resuelve|resuelva|resolver|cuanto|cuantos|cuanta|cuantas|estima|estime|compute|calculate|find|solve|how many|how much|estimate|evaluate|berechnen)\b/g },
	{ type: "theory", weight: 1, re: /\b(explica|explique|explicar|define|defina|definir|definicion|describe|describa|describir|que es|que son|en que consiste|enumera|enumere|compara|compare|comparar|diferencias? entre|ventajas|inconvenientes|razona|razone|justifica|justifique|explain|what is|what are|discuss|outline|advantages|disadvantages|differences? between|erklaren)\b/g },
];
// Ties go to the more specific type.
const TYPE_ORDER: ExerciseType[] = ["proof", "code", "trace", "design", "short_questions", "problem", "theory"];
const CODE_SHAPE = /```|\bint main\s*\(|\bpublic (?:static )?\w+[\s\w<>[\]]*\(|\bdef \w+\s*\(|#include\b|\bvoid \w+\s*\(|\bfunction \w+\s*\(/;

export function classifyExercise(text: string, heading = "", subparts = 0): { type: ExerciseType; types: ExerciseType[] } {
	const norm = normalizeStudyText(text);
	const scores = new Map<ExerciseType, number>();
	const add = (type: ExerciseType, n: number) => scores.set(type, (scores.get(type) ?? 0) + n);
	for (const { type, weight, re } of TYPE_KEYWORDS) {
		const found = new Set(norm.match(re) ?? []);
		if (found.size) add(type, found.size * weight);
	}
	if (CODE_SHAPE.test(text)) add("code", 2);
	if ((norm.match(/\b\d+(?: \d+)?\b/g) ?? []).length >= 6) add("problem", 1);
	const words = wordCount(text);
	if (subparts >= 5 && words / subparts < 25) add("short_questions", 2);
	const head = normalizeStudyText(heading);
	if (/^(?:problema|problem|aufgabe)\b/.test(head)) add("problem", 0.5);
	else if (/^(?:cuestion|pregunta|question)\b/.test(head)) add("theory", 0.5);
	const types = TYPE_ORDER.filter(t => (scores.get(t) ?? 0) > 0)
		.sort((a, b) => scores.get(b)! - scores.get(a)! || TYPE_ORDER.indexOf(a) - TYPE_ORDER.indexOf(b));
	return { type: types[0] ?? "problem", types };
}

const DEMANDING = /\b(demuestra|demuestre|demostrar|disena|disene|disenar|implementa|implemente|implementar|optimiza|optimice|optimizar|eficiente|complejidad|formalmente|prove|design|implement|optimi[sz]e|efficient|complexity|formally)\b/g;
const EASY = /\b(define|defina|enumera|enumere|nombra|cita|tipo test|verdadero o falso|list|name|true or false|multiple choice)\b/g;
const round1 = (n: number) => Math.round(n * 10) / 10;
const pts = (n: number) => `${n} pt${n === 1 ? "" : "s"}`;

export function estimateDifficulty(input: {
	text: string; points?: number; averagePoints?: number; subparts: number; type: ExerciseType;
}): ExerciseDifficulty {
	const norm = normalizeStudyText(input.text);
	const words = wordCount(input.text);
	let score = 0;
	const reasons: string[] = [];
	if (input.points !== undefined && input.averagePoints) {
		const ratio = input.points / input.averagePoints;
		const shown = `${pts(input.points)}, ${round1(ratio)}× the paper's average`;
		if (ratio >= 1.5) { score += 2; reasons.push(shown); }
		else if (ratio >= 1.1) { score += 1; reasons.push(shown); }
		else if (ratio <= 0.6) { score -= 1; reasons.push(shown); }
	} else if (input.points !== undefined) {
		if (input.points >= 3) { score += 1; reasons.push(pts(input.points)); }
		else if (input.points <= 1) { score -= 1; reasons.push(`only ${pts(input.points)}`); }
	}
	if (words >= 180) { score += 2; reasons.push(`long statement (~${words} words)`); }
	else if (words >= 90) { score += 1; reasons.push(`medium-length statement (~${words} words)`); }
	else if (words < 30) { score -= 1; reasons.push(`short statement (~${words} words)`); }
	if (input.subparts >= 4) { score += 2; reasons.push(`${input.subparts} sub-parts`); }
	else if (input.subparts >= 2) { score += 1; reasons.push(`${input.subparts} sub-parts`); }
	const demanding = [...new Set(norm.match(DEMANDING) ?? [])];
	if (demanding.length) { score += Math.min(2, demanding.length); reasons.push(`asks to ${demanding.slice(0, 3).join(", ")}`); }
	const easy = [...new Set(norm.match(EASY) ?? [])];
	if (easy.length && !demanding.length) { score -= 1; reasons.push(`recall wording (${easy.slice(0, 2).join(", ")})`); }
	if (input.type === "proof" || input.type === "design") { score += 1; reasons.push(EXERCISE_TYPE_LABELS[input.type].toLowerCase() + " exercise"); }
	if (input.type === "short_questions") { score -= 1; reasons.push("short questions"); }
	const level: DifficultyLevel = score >= 4 ? "hard" : score >= 1 ? "medium" : "easy";
	const label = level[0]!.toUpperCase() + level.slice(1);
	return { level, score, justification: label + ": " + (reasons.length ? reasons.join("; ") : "no strong signals") + "." };
}

const levelOf = (score: number): DifficultyLevel => score >= 4 ? "hard" : score >= 1 ? "medium" : "easy";

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

export type ExamAnalysisOptions = {
	/** Exercises of topic B that must also use topic A's terms before A is suggested as B's prerequisite. */
	minPrerequisiteSupport?: number;
	/** Past-exam exercises listed per topic for practice. */
	practiceLimit?: number;
};

type Node = Pick<RoadmapNode, "id" | "title" | "description" | "prerequisites">;

export function analyzeExams(docs: readonly ExamDocument[], nodes: readonly Node[], options: ExamAnalysisOptions = {}): ExamAnalysis {
	const minSupport = options.minPrerequisiteSupport ?? 2;
	const practiceLimit = options.practiceLimit ?? 6;
	const sittings = new Map<string, ExamSitting>();
	let exercises: ExamExercise[] = [];
	const keys = new Map(nodes.map(n => [n.id, topicKeys(n)]));
	const docMeans = new Map<string, number | undefined>();
	// Exercises a topic names by id ("Busca E119 y E124"): linked to that topic whatever their terms.
	const namedBy = new Map<string, string[]>();
	for (const node of nodes) for (const id of exerciseIds(node.description ?? "")) namedBy.set(id, [...namedBy.get(id) ?? [], node.id]);
	const prepared = docs.map(doc => ({ doc, blocks: splitBlocks(doc), categories: typeIndex(doc) }));
	const knownIds = new Set(prepared.flatMap(p => p.blocks.flatMap(b => b.id ? [b.id] : [])));
	const indexes: string[] = [];
	const categoryNodes = new Map<string, string[]>();
	const nodesForCategory = (category: string) => {
		let hit = categoryNodes.get(category);
		if (!hit) categoryNodes.set(category, hit = nodes.filter(n => !isMockTopic(n) && fitsCategory(n, category)).map(n => n.id));
		return hit;
	};

	type Match = { id: string; hits: number; ratio: number; count: number; first: number };
	const byNodeId = new Map(nodes.map(n => [n.id, n]));
	const heads = new Map(nodes.map(n => [n.id, headConcept(n)]));
	/**
	 * Main topics of an exercise listed in the file's own index by type. Candidates are the topics of its
	 * type whose head concept (else enough title terms) the exercise uses, plus topics it matches strongly on
	 * their own terms ("100 clientes y 3 tipos de recursos"). Topics sharing a head concept ("Monitores" and
	 * "Monitores: master-worker") keep only the most specific match; different concepts are all kept.
	 */
	const typedTopics = (hinted: Set<string>, matches: Match[], norm: string) => {
		const score = (id: string): Match => matches.find(m => m.id === id) ?? (() => {
			const k = keys.get(id)!;
			const hits = k.length ? topicTermHits(k, norm, true) : 0;
			return { id, hits, ratio: k.length ? hits / k.length : 0, ...mentions(k, norm) };
		})();
		const uses = (m: Match) => {
			const head = heads.get(m.id)!;
			return head.length ? hasConcept(head, norm) : m.hits >= topicMatchThreshold(keys.get(m.id)!);
		};
		const candidates = [
			...[...hinted].map(score).filter(m => m.hits > 0 && uses(m)),
			...matches.filter(m => !hinted.has(m.id) && !isMockTopic(byNodeId.get(m.id)!) && m.hits >= 3 && m.ratio >= 0.6 && uses(m)),
		];
		const order = (m: Match) => [m.hits, m.ratio, m.count, -m.first];
		const better = (a: number[], b: number[]) => { for (let j = 0; j < a.length; j++) if (a[j] !== b[j]) return a[j]! > b[j]! ? 1 : -1; return 0; };
		const pick = (list: Match[]) => {
			const top = list.reduce<number[] | undefined>((best, m) => !best || better(order(m), best) > 0 ? order(m) : best, undefined);
			return list.filter(m => top && better(order(m), top) === 0).map(m => m.id);
		};
		if (!candidates.length) return pick([...hinted].map(score).filter(m => m.hits > 0));
		const groups = new Map<string, Match[]>();
		for (const m of candidates) {
			const head = heads.get(m.id)!;
			const key = head.length ? [...head].sort().join(" ") : "#" + m.id;
			groups.set(key, [...groups.get(key) ?? [], m]);
		}
		return [...groups.values()].flatMap(pick);
	};

	for (const { doc, blocks, categories } of prepared) {
		if (!blocks.length) continue;
		// A file without exercise headings that lists ids of exercises found in other files is an index, not a sitting.
		if (blocks.length === 1 && blocks[0]!.label === "Whole exam" &&
			exerciseIds(doc.pages.map(p => p.text).join("\n")).filter(id => knownIds.has(id)).length >= 3) {
			indexes.push(doc.id);
			continue;
		}
		const sitting = sittingOf(doc);
		// A collection of several exams: each exercise belongs to the sitting named by its heading or page header.
		const own = new Set(blocks.map(b => b.sitting?.key).filter(Boolean));
		// An exercise on a page without its own header continues the sitting before it.
		if (own.size >= 2) blocks.reduce<Sitting | undefined>((last, b) => (b.sitting ??= last), undefined);
		const sittingFor = (block: RawBlock) => (own.size >= 2 && block.sitting) || sitting;
		for (const block of blocks) {
			const at = sittingFor(block);
			const entry = sittings.get(at.key) ?? {
				key: at.key, label: at.label, year: at.year, month: at.month, session: at.session, documents: [],
			};
			if (!entry.documents.includes(doc.id)) entry.documents.push(doc.id);
			sittings.set(at.key, entry);
		}
		const parsed = blocks.map(block => {
			const sub = subpartInfo(block);
			return { block, sub, points: headingPoints(block) ?? sub.points };
		});
		const known = parsed.map(p => p.points).filter((p): p is number => p !== undefined);
		const average = known.length >= 2 ? known.reduce((a, b) => a + b, 0) / known.length : undefined;
		docMeans.set(doc.id, known.length ? known.reduce((a, b) => a + b, 0) / known.length : undefined);
		for (const [i, { block, sub, points }] of parsed.entries()) {
			const text = block.lines.join("\n");
			const norm = normalizeStudyText(text);
			const { type, types } = classifyExercise(text, block.lines[0], sub.count);
			const matches = nodes.flatMap(node => {
				const k = keys.get(node.id)!;
				const hits = k.length ? topicTermHits(k, norm, true) : 0;
				return k.length && hits >= topicMatchThreshold(k) ? [{ id: node.id, hits, ratio: hits / k.length, ...mentions(k, norm) }] : [];
			});
			// Main topic: best term coverage, then most mentions, then mentioned first ("Implementa un monitor … con semáforos").
			const rank = (m: typeof matches[number]) => [m.ratio, m.hits, m.count, -m.first];
			const better = (a: number[], b: number[]) => { for (let j = 0; j < a.length; j++) if (a[j] !== b[j]) return a[j]! > b[j]! ? 1 : -1; return 0; };
			// The file's own index by type is authoritative: the main topic is one of the topics of its type.
			const cats = block.id ? categories.get(block.id) ?? [] : [];
			const hinted = new Set(cats.flatMap(nodesForCategory));
			let primary: string[];
			if (hinted.size) primary = typedTopics(hinted, matches, norm);
			else {
				const top = matches.reduce<number[] | undefined>((best, m) => !best || better(rank(m), best) > 0 ? rank(m) : best, undefined);
				primary = matches.filter(m => top && better(rank(m), top) === 0).map(m => m.id);
			}
			for (const nodeId of block.id ? namedBy.get(block.id) ?? [] : []) if (!primary.includes(nodeId)) primary.push(nodeId);
			const at = sittingFor(block);
			exercises.push({
				id: `${doc.id}#${i}`, documentId: doc.id, path: doc.path, sitting: at.key, label: block.label, number: block.number,
				page: block.page, heading: block.lines[0]!.replace(/[#*_]+/g, "").trim().slice(0, 120), points, subparts: sub.count,
				...(block.id ? { exerciseId: block.id } : {}), ...(cats.length ? { categories: cats } : {}),
				words: wordCount(text), type, types,
				difficulty: estimateDifficulty({ text, points, averagePoints: average, subparts: sub.count, type }),
				topics: primary, related: matches.map(m => m.id).filter(id => !primary.includes(id)),
			});
		}
	}

	// The same exercise in two files (a PDF collection and its Markdown version) counts once.
	const texts = new Map<string, string>();
	for (const { doc, blocks } of prepared) for (const [i, block] of blocks.entries()) texts.set(`${doc.id}#${i}`, block.lines.join("\n"));
	const structured = new Set(docs.filter(d => d.pages.some(p => p.heading)).map(d => d.id));
	const { duplicateOf, overlaps } = findDuplicateExercises(exercises, texts, structured, new Map(docs.map(d => [d.id, d.path])));
	exercises = exercises.filter(e => !duplicateOf.has(e.id));
	// A sitting left with no exercise of its own (all counted in another file) is still the same sitting: keep it only when used.
	const used = new Set(exercises.map(e => e.sitting));
	for (const key of [...sittings.keys()]) if (!used.has(key)) sittings.delete(key);

	// Weight: printed points; exercises without points take their paper's average, else the overall average.
	const allKnown = exercises.map(e => e.points).filter((p): p is number => p !== undefined);
	const globalMean = allKnown.length ? allKnown.reduce((a, b) => a + b, 0) / allKnown.length : 1;
	const mass = (e: ExamExercise) => e.points ?? docMeans.get(e.documentId) ?? globalMean;
	const totalMass = exercises.reduce((sum, e) => sum + mass(e), 0);
	const weightBasis: WeightBasis = !allKnown.length ? "exercises" : allKnown.length === exercises.length ? "points" : "mixed";

	const ordered = [...sittings.values()].sort((a, b) => sittingOrder(a) - sittingOrder(b) || a.label.localeCompare(b.label));
	const dated = ordered.filter(s => s.year);
	const byId = new Map(nodes.map(n => [n.id, n]));

	// Co-occurrence: B's exercises that also use A's terms (A not a main topic there).
	const refs = new Map<string, Map<string, number>>();
	for (const e of exercises) for (const b of e.topics) for (const a of e.related) {
		const row = refs.get(b) ?? new Map<string, number>();
		row.set(a, (row.get(a) ?? 0) + 1);
		refs.set(b, row);
	}
	const inferredPrerequisites: InferredPrerequisite[] = [];
	for (const node of nodes) {
		const own = exercises.filter(e => e.topics.includes(node.id)).length;
		for (const [a, support] of refs.get(node.id) ?? []) {
			const back = refs.get(a)?.get(node.id) ?? 0;
			const prereq = byId.get(a);
			if (!prereq || support < minSupport || support <= back || node.prerequisites.includes(a) || prereq.prerequisites.includes(node.id)) continue;
			inferredPrerequisites.push({ nodeId: node.id, prerequisiteId: a, support,
				evidence: `${support} of ${own} past-exam exercises on this topic also use "${prereq.title}"` });
		}
	}

	const topics: Record<string, TopicExamStats> = {};
	if (exercises.length) for (const node of nodes) {
		const own = exercises.filter(e => e.topics.includes(node.id));
		const seen = new Set(own.map(e => e.sitting));
		const share = (e: ExamExercise) => mass(e) / e.topics.length;
		const topicMass = own.reduce((sum, e) => sum + share(e), 0);
		const typeMass = new Map<ExerciseType, number>();
		for (const e of own) typeMass.set(e.type, (typeMass.get(e.type) ?? 0) + share(e));
		const types = [...typeMass].map(([type, m]) => ({ type, share: topicMass ? m / topicMass : 0 }))
			.sort((a, b) => b.share - a.share || TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type));
		const dominantType = types[0]?.type;
		const last = [...ordered].reverse().find(s => seen.has(s.key));
		const years = ordered.filter(s => seen.has(s.key) && s.year).map(s => s.year!);
		const prerequisites: TopicPrerequisite[] = [
			...node.prerequisites.flatMap(id => byId.has(id) ? [{ nodeId: id, title: byId.get(id)!.title, inferred: false, evidence: "In the study plan" }] : []),
			...inferredPrerequisites.filter(p => p.nodeId === node.id)
				.map(p => ({ nodeId: p.prerequisiteId, title: byId.get(p.prerequisiteId)!.title, inferred: true, evidence: p.evidence })),
		];
		const sittingRank = new Map(ordered.map((s, i) => [s.key, i]));
		const practice = [...own].sort((a, b) =>
			Number(b.type === dominantType) - Number(a.type === dominantType) ||
			sittingRank.get(b.sitting)! - sittingRank.get(a.sitting)! || (b.points ?? 0) - (a.points ?? 0))
			.slice(0, practiceLimit)
			.map(e => ({ documentId: e.documentId, path: e.path, sitting: sittings.get(e.sitting)!.label, label: e.label,
				...(e.page !== undefined ? { page: e.page } : {}), ...(e.points !== undefined ? { points: e.points } : {}),
				type: e.type, difficulty: e.difficulty.level }));
		topics[node.id] = {
			nodeId: node.id, exercises: own.length, sittings: seen.size, totalSittings: sittings.size,
			frequency: sittings.size ? seen.size / sittings.size : 0,
			weight: totalMass ? topicMass / totalMass : 0, weightBasis,
			...(years.length ? { lastYear: Math.max(...years) } : {}),
			...(last ? { lastSitting: last.label } : {}),
			trend: trend(dated, seen), types, ...(dominantType ? { dominantType } : {}),
			...(own.length ? { difficulty: topicDifficulty(own, sittings) } : {}),
			prerequisites, practice,
		};
	}
	return {
		sittings: ordered, exercises, unmatched: exercises.filter(e => !e.topics.length).length, weightBasis, topics, inferredPrerequisites,
		duplicates: duplicateOf.size, overlaps, indexes,
	};
}


// ---------------------------------------------------------------------------
// Index by type, and the same exercises in two files
// ---------------------------------------------------------------------------

/**
 * A document's own index by type: under a heading such as "Índice por tipo" (or "Index by topic"), each
 * sub-heading is a type and the exercise ids listed under it belong to it. Returns id → types.
 */
export function typeIndex(doc: ExamDocument): Map<string, string[]> {
	const out = new Map<string, string[]>();
	let indexLevel: number | undefined;
	let category: string | undefined;
	let fence: string | undefined;
	for (const page of doc.pages) for (const line of page.text.split(/\r?\n/)) {
		const f = line.match(FENCE)?.[1];
		if (f) { if (!fence) fence = f[0]!; else if (f[0] === fence) fence = undefined; continue; }
		if (fence) continue;
		const md = line.match(MD_HEADING);
		if (md) {
			const level = md[1]!.length;
			const title = headingTitle(md[2]!);
			const norm = normalizeStudyText(title);
			if (indexLevel !== undefined && level > indexLevel) { category = title; continue; }
			indexLevel = undefined;
			category = undefined;
			if (/\b(?:indice|index|indices)\b/.test(norm) && /\b(?:tipos?|types?|temas?|topics?|categorias?|categories)\b/.test(norm)) indexLevel = level;
			continue;
		}
		if (!category) continue;
		for (const id of exerciseIds(line)) {
			const list = out.get(id) ?? [];
			if (!list.includes(category)) list.push(category);
			out.set(id, list);
		}
	}
	return out;
}

/** Whether a topic belongs to an index type: most of its head concept (else its title terms) is in the type's name. */
function fitsCategory(node: Node, category: string) {
	const concept = headConcept(node).length ? headConcept(node) : topicKeys(node);
	if (!concept.length) return false;
	const text = studyTerms(category).join(" ");
	return topicTermHits(concept, text, true) >= Math.max(1, Math.ceil(concept.length * 0.4));
}

const SHINGLE = 5;
function shingles(text: string) {
	const words = normalizeStudyText(text).split(" ").filter(Boolean);
	const out = new Set<string>();
	for (let i = 0; i + SHINGLE <= words.length; i++) out.add(words.slice(i, i + SHINGLE).join(" "));
	return out;
}

/** "E001–E045, E050" from canonical ids. */
export function idRanges(ids: readonly string[]) {
	const nums = [...new Set(ids.map(id => Number(id.slice(1))))].filter(Number.isFinite).sort((a, b) => a - b);
	const width = Math.max(3, ...ids.map(id => id.length - 1));
	const fmt = (n: number) => "E" + String(n).padStart(width, "0");
	const parts: string[] = [];
	for (let i = 0; i < nums.length;) {
		let j = i;
		while (j + 1 < nums.length && nums[j + 1] === nums[j]! + 1) j++;
		parts.push(j > i ? `${fmt(nums[i]!)}–${fmt(nums[j]!)}` : fmt(nums[i]!));
		i = j + 1;
	}
	return parts.join(", ");
}

/**
 * Finds exercises that appear in two files: the same id in the same sitting, or the same statement
 * (most of the shorter text's 5-word sequences found in the other). The copy in the better-structured
 * file is kept: one with an exercise id, then one from a sectioned (Markdown/text) file, then the longer.
 */
function findDuplicateExercises(exercises: ExamExercise[], texts: Map<string, string>, structured: Set<string>, paths: Map<string, string>) {
	const sets = new Map(exercises.map(e => [e.id, shingles(texts.get(e.id) ?? "")]));
	const postings = new Map<string, number[]>();
	for (const [i, e] of exercises.entries()) for (const sh of sets.get(e.id)!) {
		const list = postings.get(sh);
		if (list) list.push(i); else postings.set(sh, [i]);
	}
	const strength = (e: ExamExercise) => [e.exerciseId ? 1 : 0, structured.has(e.documentId) ? 1 : 0, e.words];
	const prefer = (a: ExamExercise, b: ExamExercise) => {
		const x = strength(a), y = strength(b);
		for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) return x[k]! > y[k]! ? a : b;
		return a.id < b.id ? a : b;
	};
	const pairs: { a: number; b: number; score: number }[] = [];
	const byKey = new Map<string, number[]>();
	for (const [i, e] of exercises.entries()) if (e.exerciseId) byKey.set(e.exerciseId + "|" + e.sitting, [...byKey.get(e.exerciseId + "|" + e.sitting) ?? [], i]);
	for (const list of byKey.values()) for (const a of list) for (const b of list) {
		if (a < b && exercises[a]!.documentId !== exercises[b]!.documentId) pairs.push({ a, b, score: 2 });
	}
	for (const [i, e] of exercises.entries()) {
		const own = sets.get(e.id)!;
		if (own.size < 8) continue;
		const shared = new Map<number, number>();
		for (const sh of own) {
			const list = postings.get(sh)!;
			// Boilerplate repeated in many exercises ("loop forever", a common header) says nothing.
			if (list.length > 24) continue;
			for (const j of list) if (j > i && exercises[j]!.documentId !== e.documentId) shared.set(j, (shared.get(j) ?? 0) + 1);
		}
		for (const [j, n] of shared) {
			const other = sets.get(exercises[j]!.id)!;
			if (other.size < 8) continue;
			const score = n / Math.min(own.size, other.size);
			if (score >= 0.5) pairs.push({ a: i, b: j, score });
		}
	}
	pairs.sort((x, y) => y.score - x.score);
	const duplicateOf = new Map<string, string>();
	const keptFor = new Map<string, Set<string>>();
	for (const { a, b } of pairs) {
		const x = exercises[a]!, y = exercises[b]!;
		if (duplicateOf.has(x.id) || duplicateOf.has(y.id)) continue;
		const kept = prefer(x, y);
		const dropped = kept === x ? y : x;
		// One copy per other file: a kept exercise absorbs at most one exercise of each other file.
		const taken = keptFor.get(kept.id) ?? new Set<string>();
		if (taken.has(dropped.documentId)) continue;
		taken.add(dropped.documentId);
		keptFor.set(kept.id, taken);
		duplicateOf.set(dropped.id, kept.id);
	}
	const byId = new Map(exercises.map(e => [e.id, e]));
	const totals = new Map<string, number>();
	for (const e of exercises) totals.set(e.documentId, (totals.get(e.documentId) ?? 0) + 1);
	const links = new Map<string, { dropped: string; kept: string; ids: string[]; count: number }>();
	for (const [droppedId, keptId] of duplicateOf) {
		const dropped = byId.get(droppedId)!, kept = byId.get(keptId)!;
		const key = dropped.documentId + "|" + kept.documentId;
		const link = links.get(key) ?? { dropped: dropped.documentId, kept: kept.documentId, ids: [], count: 0 };
		link.count++;
		const id = kept.exerciseId ?? dropped.exerciseId;
		if (id) link.ids.push(id);
		links.set(key, link);
	}
	const overlaps: ExamOverlap[] = [];
	for (const link of links.values()) {
		const ids = link.ids.length ? { ids: idRanges(link.ids) } : {};
		overlaps.push({ documentId: link.dropped, path: paths.get(link.dropped) ?? link.dropped, withId: link.kept, withPath: paths.get(link.kept) ?? link.kept,
			shared: link.count, total: totals.get(link.dropped) ?? link.count, countedHere: false, ...ids });
		overlaps.push({ documentId: link.kept, path: paths.get(link.kept) ?? link.kept, withId: link.dropped, withPath: paths.get(link.dropped) ?? link.dropped,
			shared: link.count, total: totals.get(link.kept) ?? link.count, countedHere: true, ...ids });
	}
	return { duplicateOf, overlaps };
}

/** Occurrences of a topic's terms (any inflection) and the word position of the first one. */
function mentions(keys: readonly string[], norm: string) {
	const words = norm.split(" ");
	const forms = new Set(keys.flatMap(inflections));
	let count = 0, first = Infinity;
	for (const [i, word] of words.entries()) if (forms.has(word)) { count++; first = Math.min(first, i); }
	return { count, first };
}

function sittingOrder(s: ExamSitting) {
	return (s.year ?? 0) * 100 + (s.month ?? 0);
}

/** Share of recent sittings with the topic against older ones (chronological halves). */
function trend(dated: ExamSitting[], seen: Set<string>): ExamTrend {
	if (dated.length < 2) return "unknown";
	const half = Math.floor(dated.length / 2);
	const rate = (list: ExamSitting[]) => list.filter(s => seen.has(s.key)).length / list.length;
	const diff = rate(dated.slice(half)) - rate(dated.slice(0, half));
	return diff >= 0.34 ? "rising" : diff <= -0.34 ? "falling" : "steady";
}

function topicDifficulty(own: ExamExercise[], sittings: Map<string, ExamSitting>): ExerciseDifficulty {
	const score = round1(own.reduce((sum, e) => sum + e.difficulty.score, 0) / own.length);
	const hardest = own.reduce((a, b) => b.difficulty.score > a.difficulty.score ? b : a);
	const level = levelOf(score);
	const where = `${hardest.label} (${sittings.get(hardest.sitting)?.label ?? hardest.path})`;
	return { level, score, justification: `Average of ${own.length} exercise${own.length === 1 ? "" : "s"}. Hardest: ${where} · ${hardest.difficulty.justification}` };
}
