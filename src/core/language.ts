/**
 * Shared lightweight DE/EN language detection and learner-facing session copy (Zone-3 pure).
 * One source of truth for opening prompts, exam feedback updates, and loop-breaker notices.
 */

export type ContentLanguage = "de" | "en";

const GERMAN_UMLAUT_RE = /[äöüÄÖÜß]/g;
// Strictly German function, subject, and exam words (no English/German cognates like base/integral/analysis/die/alkane).
const GERMAN_SIGNAL_RE =
	/\b(und|oder|nicht|für|mit|über|durch|nach|auf|aus|bei|vom|zum|zur|der|das|dem|des|ein|eine|einen|einem|einer|sind|wird|werden|kann|muss|soll|ich|wir|mein|meine|bitte|klausur|prüfung|pruefung|aufgabe|aufgaben|thema|themen|übung|uebung|lösung|loesung|fehler|erklärung|erklaerung|wiederholung|nachweis|reaktion|reaktionen|nachweisreaktion|nachweisreaktionen|mathematik|mathe|chemie|physik|biologie|geschichte|deutsch|erdkunde|informatik|wirtschaft|politik|englisch|französisch|latein|lernen|verstehen|üben|ueben|berechnen|begründen|begruenden|bestimmen|skizzieren|herleiten|untersuchen|vergleichen|erklären|erklaeren|hilfsmittel|taschenrechner|formelsammlung|ohne|ausgeschlossen|stoff|kapitel|abschnitt|säure|saeure|gleichung|ableitung|wahrscheinlichkeit|vektoren|stochastik|alkanole|organik)\b/gi;
const ENGLISH_SIGNAL_RE =
	/\b(the|and|with|for|from|that|this|these|those|which|what|how|why|without|about|into|practice|exam|test|task|topic|topics|lesson|explain|understand|solve|calculate|derive|compare|prove|check|review|missed|hints|score|points|math|mathematics|chemistry|physics|biology|history|calculus|algebra|probability|statistics|geometry|computer|science|economics|literature|permitted|excluded|focus|problem|problems|solution|method)\b/gi;

/**
 * Infer whether learner-authored content (goal, exam, tasks, prompts) is German or English.
 * Defaults to `"en"` when neutral or ambiguous.
 */
export function detectContentLanguage(texts: readonly (string | undefined | null)[]): ContentLanguage {
	const joined = texts.filter((t): t is string => typeof t === "string" && t.trim().length > 0).join(" ");
	if (!joined) return "en";

	const umlautMatches = joined.match(GERMAN_UMLAUT_RE)?.length ?? 0;
	const deMatches = joined.match(GERMAN_SIGNAL_RE)?.length ?? 0;
	const enMatches = joined.match(ENGLISH_SIGNAL_RE)?.length ?? 0;

	const deScore = umlautMatches * 2 + deMatches * 2;
	const enScore = enMatches * 2;

	if (deScore > 0 && (umlautMatches > 0 ? deScore >= enScore : deScore > enScore)) return "de";
	return "en";
}

export type SessionOpeningMode = "teach" | "practice" | "blind_retest" | "contrast_drill" | "refresh_check";

export function buildSessionOpeningPrompt(params: {
	priorKnowledgeCheck?: boolean;
	mode: SessionOpeningMode;
	topicTitle: string;
	subject: string;
	goalTitle?: string;
	nodeDescription?: string;
	operators?: readonly string[];
	excludedTopics?: readonly string[];
	materialNames?: readonly string[];
	language?: ContentLanguage;
	languageContext?: readonly (string | undefined | null)[];
}): string {
	const lang =
		params.language ??
		detectContentLanguage([
			params.subject,
			params.topicTitle,
			params.goalTitle,
			params.nodeDescription,
			...(params.operators ?? []),
			...(params.excludedTopics ?? []),
			...(params.materialNames ?? []),
			...(params.languageContext ?? []),
		]);

	if (params.priorKnowledgeCheck && params.mode === "blind_retest") {
		return lang === "de"
			? `Prüfe mein Vorwissen zu „${params.topicTitle}“ (${params.subject}) mit genau einer neuen Anwendungsaufgabe (ca. 5 Minuten, Modus composition). Beginne ohne Hinweise. Werte meinen Versuch aus und beende den Test.`
			: `Check my prior knowledge of "${params.topicTitle}" (${params.subject}) with one fresh application problem (about 5 minutes, composition mode). Start without hints. Assess my attempt and end the check.`;
	}

	const matHint =
		params.materialNames && params.materialNames.length > 0
			? lang === "de"
				? ` Lernunterlagen: ${params.materialNames.join(", ")}.`
				: ` Goal study materials: ${params.materialNames.join(", ")}.`
			: "";

	if (lang === "de") {
		const goalPart = params.goalTitle ? ` für ${params.goalTitle}` : "";
		switch (params.mode) {
			case "blind_retest":
				return `Lass uns mein Verständnis zu „${params.topicTitle}“ (${params.subject})${goalPart} unabhängig überprüfen. Stell mir zuerst eine frische Aufgabe ohne Hinweise.`;
			case "contrast_drill":
				return `Lass uns meine Schwachstellen rund um „${params.topicTitle}“ (${params.subject}) mit gemischten Aufgaben üben, bei denen ich selbst entscheiden muss, welches Verfahren passt.`;
			case "refresh_check":
				return `Lass uns einen kurzen Auffrischungscheck zu „${params.topicTitle}“ (${params.subject}) machen. Stell mir eine Aufgabe ohne Hinweise, um zu prüfen, ob es noch sitzt.`;
			case "practice":
				return `Lass uns „${params.topicTitle}“${goalPart} (${params.subject}) üben.${params.nodeDescription ? ` Fokus: ${params.nodeDescription}` : ""}${params.operators?.length ? ` Operatoren: ${params.operators.join(", ")}.` : ""}${matHint}`;
			case "teach":
				return `Erkläre mir „${params.topicTitle}“${goalPart} (${params.subject}).${params.nodeDescription ? ` Fokus: ${params.nodeDescription}` : ""}${params.excludedTopics?.length ? ` Nicht klausurrelevant (auslassen): ${params.excludedTopics.join(", ")}.` : ""}${matHint}`;
		}
	}

	const goalPart = params.goalTitle ? ` for ${params.goalTitle}` : "";
	switch (params.mode) {
		case "blind_retest":
			return `Let's check my knowledge on "${params.topicTitle}"${goalPart} (${params.subject}). Give me a fresh problem to solve without hints first.`;
		case "contrast_drill":
			return `Let's practice weak spots around "${params.topicTitle}" (${params.subject}) with mixed problems where I have to decide which method to use.`;
		case "refresh_check":
			return `Let's do a quick review check on "${params.topicTitle}" (${params.subject}). Pose one unassisted problem to make sure it's still fresh.`;
		case "practice":
			return `Let's practice "${params.topicTitle}"${goalPart} (${params.subject}).${params.nodeDescription ? ` Focus: ${params.nodeDescription}` : ""}${params.operators?.length ? ` Skills to test: ${params.operators.join(", ")}.` : ""}${matHint}`;
		case "teach":
			return `Teach me "${params.topicTitle}"${goalPart} (${params.subject}).${params.nodeDescription ? ` Focus: ${params.nodeDescription}` : ""}${params.excludedTopics?.length ? ` Exclude: ${params.excludedTopics.join(", ")}.` : ""}${matHint}`;
	}
}

export function buildExamFollowUpOpeningPrompt(params: {
	mode: "teach" | "practice";
	examTitle: string;
	subject: string;
	tasks: ReadonlyArray<{ title: string; awardedPoints: number; maxPoints: number; summaryFeedback?: string }>;
	language?: ContentLanguage;
	languageContext?: readonly (string | undefined | null)[];
}): string {
	const lang =
		params.language ??
		detectContentLanguage([
			params.examTitle,
			params.subject,
			...params.tasks.flatMap((t) => [t.title, t.summaryFeedback]),
			...(params.languageContext ?? []),
		]);

	if (params.tasks.length === 1) {
		const t = params.tasks[0]!;
		if (lang === "de") {
			return params.mode === "teach"
				? `Ich habe in der Probeklausur „${params.examTitle}“ (${params.subject}) bei „${t.title}“ ${t.awardedPoints}/${t.maxPoints} Punkte erreicht. Hilf mir, das Thema sauber zu verstehen und meine Fehler zu schließen.`
				: `Ich habe in der Probeklausur „${params.examTitle}“ (${params.subject}) bei „${t.title}“ ${t.awardedPoints}/${t.maxPoints} Punkte erreicht. Gib mir eine ähnliche, neue Übungsaufgabe zu diesem Thema, ohne den Lösungsweg vorwegzunehmen.`;
		}
		return params.mode === "teach"
			? `In the practice exam "${params.examTitle}" (${params.subject}), I scored ${t.awardedPoints}/${t.maxPoints} pts on "${t.title}". Help me understand this topic clearly and close the gap.`
			: `In the practice exam "${params.examTitle}" (${params.subject}), I scored ${t.awardedPoints}/${t.maxPoints} pts on "${t.title}". Give me a fresh, similar problem to practice without giving away the method first.`;
	}

	const topicList = params.tasks
		.map((t) => `${t.title} (${t.awardedPoints}/${t.maxPoints} ${lang === "de" ? "Pkt." : "pts"})`)
		.join(", ");
	if (lang === "de") {
		return `Hilf mir, die Themen zu üben, bei denen ich in „${params.examTitle}“ (${params.subject}) Punkte verloren habe: ${topicList}. Gehe sie Aufgabe für Aufgabe mit jeweils einer gezielten neuen Übung durch, ohne das Verfahren vorab zu verraten.`;
	}
	return `Help me practice the topics I lost points on in "${params.examTitle}" (${params.subject}): ${topicList}. Walk through them one focused problem at a time without giving away the method first.`;
}

export function formatLoopBreakerNotice(
	kind: "consecutive_tool_errors" | "max_steps",
	lang: ContentLanguage,
): string {
	if (lang === "de") {
		return kind === "consecutive_tool_errors"
			? "Der Tutor hat diese Antwort nach wiederholten Werkzeugfehlern abgebrochen, um eine Endlosschleife zu vermeiden. Bitte versuche es erneut oder formuliere deine Nachricht kurz um."
			: "Der Tutor hat das Sicherheitslimit für interne Schritte in diesem Zug erreicht und gestoppt. Bitte sende deine Nachricht erneut oder teile die Anfrage in kleinere Schritte.";
	}
	return kind === "consecutive_tool_errors"
		? "The tutor stopped this turn after repeated tool errors to avoid getting stuck in a loop. Please retry or rephrase your message."
		: "The tutor reached its internal step limit for a single turn and stopped safely. Please retry or break your request into a smaller step.";
}
