import type { ImageContent } from "@earendil-works/pi-ai";
import { cleanToolCallIds, practiceProblemForCall, type LhMessage } from "./native-messages.ts";
import { defaultPractice, levels, type Level, type PracticeConfig } from "./practice-config.ts";

export const interimCheckIntents = {
	"check-work": "Review the learner's work so far on the full attached sheet. Point out what is right and where any issue begins without revealing the complete solution.",
	"direction": "Give a brief directional check on the learner's current approach on the full attached sheet without solving the problem.",
	"hint": "Offer one small, targeted hint based on the learner's current work on the full attached sheet.",
	"explain-step": "Explain the specific step the learner asked about on the full attached sheet without giving away the remaining solution.",
} as const;
export type InterimCheckIntent = keyof typeof interimCheckIntents;
export const INTERIM_CHECK_LABELS: Record<InterimCheckIntent, string> = {
	"check-work": "Check my work",
	"direction": "Right track?",
	"hint": "Hint",
	"explain-step": "Explain a step",
};
export interface PracticeInterimCheckData {
	readonly problemCallId: string;
	readonly intent: InterimCheckIntent;
	readonly focusStep?: string;
	readonly images: readonly Readonly<ImageContent>[];
}

export const support = {
	"Hint": "Offer just one small hint.",
	"Mini lesson": "Teach the missing basics briefly with a different example.",
	"Approach": "Suggest a first step without giving away the solution.",
	"Work together": "Guide me one step at a time. Ask for my next step.",
	"Warm-up": "Give me an easier practice problem on this skill. Wait for my reply.",
	"Challenge": "Give me a harder alternative on this skill. Wait for my reply.",
	"Follow-up": "Respond to my work on the short activity.",
};
export type Support = keyof typeof support;
export type PracticeAction =
	| { type: "level"; value: PracticeConfig["difficulty"] }
	| { type: "source"; value: PracticeConfig["source"] }
	| { type: "rating"; value: "Too easy" | "Too hard" }
	| { type: "accept" | "keep" | "solution" | "stuck" | "resume" | "extend" | "return" }
	| { type: "help"; value: Support }
	| { type: "interim-check"; intent: InterimCheckIntent; focusStep?: string; images?: readonly Readonly<ImageContent>[] };

export type PracticeEvent = PracticeAction & { problemCallId: string };
export function practiceEvent(m: LhMessage): PracticeEvent | undefined {
	if (m.role === "custom" && m.customType === "practice-action" && m.details && typeof m.details === "object")
		return m.details as PracticeEvent;
}

// Sessions predating practice settings opt in when the learner uses the new controls.
export function sessionPractice(messages: readonly LhMessage[], config?: PracticeConfig) {
	return config ?? (messages.some(m => practiceEvent(m)) ? defaultPractice : undefined);
}

export function practiceProgress(messages: readonly LhMessage[], config: PracticeConfig = defaultPractice) {
	const clean = cleanToolCallIds(messages);
	let difficulty: PracticeConfig["difficulty"] = config.difficulty;
	let level: Level | undefined = difficulty === "Adaptive" ? undefined : difficulty;
	let source: PracticeConfig["source"] = config.source;
	let selectedFormats = config.formats;
	let proposal: { level: Level; reason: string } | undefined;
	let statement: string | undefined, replace: string | undefined;
	let completed = 0, goal = config.count, extended = false;
	let last: string | undefined, rating: string | undefined, help: Support | undefined;
	let answered = false, uncertain = false, interimPending = false;
	let assisted = false, stuck = false, solution = false, adjustment = "";
	const parked = new Map<string, { statement?: string; answered: boolean; uncertain: boolean; assisted: boolean; stuck: boolean; solution: boolean }>();
	const suggest = (step: number, reason: string) => {
		if (difficulty !== "Adaptive" || !level) return;
		const next = levels[levels.indexOf(level) + step];
		proposal = next ? { level: next, reason } : undefined;
	};
	for (const m of messages) {
		const action = practiceEvent(m);
		if (action) {
			switch (action.type) {
				case "level":
					difficulty = action.value;
					if (difficulty !== "Adaptive") level = difficulty;
					proposal = undefined;
					break;
				case "source":
					source = action.value;
					if (source !== "My materials" && source !== "Similar") {
						selectedFormats = selectedFormats.filter(f => f !== "Material-based");
					}
					break;
				case "accept": case "keep":
					if (action.type === "accept" && proposal) level = proposal.level;
					proposal = undefined;
					break;
				case "extend":
					if (completed >= goal) goal += config.count;
					extended = true;
					break;
				case "rating":
					rating = action.value;
					suggest(rating === "Too easy" ? 1 : -1, "You marked this problem " + rating.toLowerCase() + ".");
					break;
				case "help": help = action.value; interimPending = false; break;
				case "interim-check":
					if (last && action.problemCallId === last) interimPending = true;
					break;
				case "solution": solution = assisted = true; interimPending = false; break;
				case "stuck": stuck = true; interimPending = false; break;
				case "return": help = undefined; interimPending = false; break;
				case "resume": {
					const saved = parked.get(action.problemCallId);
					if (saved) {
						last = action.problemCallId;
						statement = saved.statement;
						replace = proposal = undefined;
						({ answered, uncertain, assisted, stuck, solution } = saved);
						parked.delete(last);
						rating = help = undefined;
						interimPending = false;
					}
				}
			}
			continue;
		}
		if (m.role === "user") {
			interimPending = false;
			continue;
		}
		if (m.role === "custom" && (m.customType === "compaction" || m.customType === "subagent-steer" || m.customType === "subagent-abort")) {
			interimPending = false;
			continue;
		}
		if (last && m.role === "custom") {
			if (m.customType === "practice-thinking" && (m.details as {problemCallId?: string})?.problemCallId === last) { answered = true; interimPending = false; }
			if (m.customType === "plugin-problem-submission") { answered = true; interimPending = false; }
			if (m.customType === "side-question" && m.content) uncertain = true;
		}
		if (m.role === "custom" && m.customType === "problem-dismissed") {
			const reason = (m.details as {reason?: string})?.reason;
			replace = reason === "unclear" ? statement : undefined;
			proposal = undefined;
			if (last && reason === "later") parked.set(last, { statement, answered, uncertain, assisted, stuck, solution });
			last = help = undefined;
			interimPending = false;
		}
		if (m.role !== "assistant") continue;
		if (m.stopReason === "aborted") {
			interimPending = false;
			continue;
		}
		if (m.stopReason === "error") continue;
		const closesHere = m.content.some(b => b.type === "toolCall" && clean.has(b.id) && b.name === "conclude");
		let posesHere = false;
		for (const [contentIndex, b] of m.content.entries()) {
			if (b.type === "toolCall" && clean.has(b.id) && b.name !== "conclude" &&
				practiceProblemForCall(messages, { messageId: m.id, contentIndex, toolCallId: b.id, toolName: b.name })) {
				posesHere = true;
			}
		}
		for (const [contentIndex, b] of m.content.entries()) {
			if (b.type === "text" && b.text.trim()) {
				if (help) assisted = true;
				else if (interimPending) assisted = true;
				else if (last && !closesHere && !posesHere) uncertain = true;
			}
			if (b.type !== "toolCall" || !clean.has(b.id)) continue;
			if (b.name === "conclude") {
				if (last && b.arguments.outcome !== "dismissed") {
					completed++;
					const solo = answered && !uncertain && !assisted && !stuck && b.arguments.outcome === "solved" && (!b.arguments.rung || b.arguments.rung === "R0");
					const known = answered || stuck || assisted;
					adjustment = !known ? "" : solo ? "Try a less familiar example" : "Reinforce the previous skill";
					if (!rating && known && !uncertain) suggest(solo ? 1 : -1, solo ? "You solved the last problem without hints." : "The last problem needed more support.");
				}
				last = help = undefined;
				interimPending = false;
				continue;
			}
			const pose = practiceProblemForCall(messages, { messageId: m.id, contentIndex, toolCallId: b.id, toolName: b.name });
			if (!pose) continue;
			last = b.id;
			statement = (pose.input as { statement: string }).statement;
			replace = proposal = undefined;
			answered = uncertain = assisted = stuck = solution = false;
			rating = help = undefined;
			interimPending = false;
			const declared = (pose.input as { difficulty?: Level }).difficulty;
			if (!level && declared && levels.includes(declared)) level = declared;
		}
		if (m.stopReason !== "toolUse") interimPending = false;
	}
	return { replace, level, difficulty, source, formats: selectedFormats, proposal, completed, goal, extended, last, rating, help, interimPending, assisted, solution, stuck, parked,
		adjustment: difficulty === "Adaptive" ? adjustment : "",
		format: selectedFormats.length ? selectedFormats[completed % selectedFormats.length] : undefined };
}

export function practiceBrief(config: PracticeConfig, messages: readonly LhMessage[]) {
	const p = practiceProgress(messages, config);
	const activeConfig: PracticeConfig = { ...config, difficulty: p.difficulty, source: p.source, formats: p.formats };
	return [
		"Practice preferences: " + JSON.stringify(activeConfig),
		p.replace ? "The last problem was unclear. Provide a different replacement." : "",
		"Completed " + p.completed + " of " + p.goal + ". Budget is optional, never end automatically. Wait for explicit Next after conclusion.",
		"On problem calls set difficulty=" + (p.level ?? "choose Easy, Medium or Hard based on topic and prior learning") +
			", source=" + p.source + ", format=" + (p.format ?? "choose a suitable type for the topic and vary it") + ".",
		"Match the actual difficulty. " + p.adjustment + ". Respect time, recent mistakes and support. Never switch level yourself.",
		"My materials: use selected problems verbatim. Similar: create analogous problems. Follow the selected material's methods and notation. Repeat mistakes: target active difficulties. Cite the source when used.",
		"Put all options, labels or numbered blanks in statement. For choice formats also provide choices as plain labels. Evaluate each selected option, gap, pairing, position, calculation step or sketch against the committed modelSolution.",
		"During a support activity respond only in text. Never conclude or replace the original problem until the learner returns and submits their own work.",
	].join("\n");
}
