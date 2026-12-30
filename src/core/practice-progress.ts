import type { ImageContent } from "@earendil-works/pi-ai";
import { cleanToolCallIds, practiceProblemForCall, type LhMessage } from "./native-messages.ts";
import { defaultPractice, levels, type Level, type PracticeConfig, type PracticeViewMode } from "./practice-config.ts";
import { readPluginProblemSubmission, type PluginProblemSnapshot } from "./plugin-problems.ts";
import type { PluginSubmissionOccurrence } from "./plugin-submissions.ts";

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

export type WorksheetItemStatus = "open" | "submitted" | "concluded" | "parked";
export interface WorksheetItem {
	readonly problemCallId: string;
	readonly occurrence: PluginSubmissionOccurrence;
	readonly index: number;
	readonly statement: string;
	readonly difficulty?: Level;
	readonly format?: string;
	readonly choices?: readonly string[];
	readonly status: WorksheetItemStatus;
	readonly submitted: boolean;
	readonly uncertain?: boolean;
	readonly assisted: boolean;
	readonly stuck: boolean;
	readonly solutionRevealed: boolean;
	readonly outcome?: string;
	readonly verdict?: string;
	readonly rung?: string | null;
	readonly adapted?: boolean;
	readonly pluginProblem?: PluginProblemSnapshot;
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
	| { type: "view-mode"; value: PracticeViewMode }
	| { type: "worksheet-populate"; count: number }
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

interface InternalProblem {
	id: string;
	modelSolution?: string;
	occurrence: PluginSubmissionOccurrence;
	statement: string;
	difficulty?: Level;
	format?: string;
	choices?: string[];
	pluginProblem?: PluginProblemSnapshot;
	status: "open" | "concluded" | "parked" | "replaced" | "dismissed";
	answered: boolean;
	submitted: boolean;
	uncertain: boolean;
	interimPending: boolean;
	assisted: boolean;
	stuck: boolean;
	solution: boolean;
	help?: Support;
	rating?: string;
	touched: boolean;
	adapted?: boolean;
	outcome?: string;
	verdict?: string;
	rung?: string | null;
}

export function practiceProgress(
	messages: readonly LhMessage[],
	config: PracticeConfig = defaultPractice,
	focusedProblemId?: string,
	observe?: (problemId: string, message: LhMessage, event: "answer" | "help" | "reply" | "close", callId?: string) => void,
) {
	const clean = cleanToolCallIds(messages);
	const observedAnswers = new Set<string>();
	function observeAnswer(id: string, message: Extract<LhMessage, {role:"custom"}>) {
		if (!observe) return;
		const batch = (message.details as {batchId?:string} | undefined)?.batchId;
		const key = JSON.stringify([id, batch ? "batch" : "message", batch || message.id]);
		if (observedAnswers.has(key)) return;
		observedAnswers.add(key);
		observe(id, message, "answer");
	}
	const cleanResultDetails = new Map<string, Record<string, unknown>>();
	for (const m of messages) {
		if (m.role === "toolResult" && !m.isError && m.details && typeof m.details === "object") {
			cleanResultDetails.set(m.toolCallId, m.details as Record<string, unknown>);
		}
	}

	let difficulty: PracticeConfig["difficulty"] = config.difficulty;
	let level: Level | undefined = difficulty === "Adaptive" ? undefined : difficulty;
	let source: PracticeConfig["source"] = config.source;
	let selectedFormats = config.formats;
	let viewMode: PracticeViewMode = config.viewMode ?? "single";
	let proposal: { level: Level; reason: string } | undefined;
	let replace: string | undefined;
	let completed = 0, goal = config.count, extended = false;
	let adjustment = "";
	const problems = new Map<string, InternalProblem>();
	const itemOrder: string[] = [];
	const openOrder: string[] = [];
	const parked = new Map<string, { statement?: string; answered: boolean; uncertain: boolean; assisted: boolean; stuck: boolean; solution: boolean }>();
	const protectedIds = new Set<string>();
	const concludedIds: string[] = [];

	const newestOpen = (): InternalProblem | undefined => {
		for (let i = openOrder.length - 1; i >= 0; i--) {
			const entry = problems.get(openOrder[i]!);
			if (entry && entry.status === "open") return entry;
		}
		return undefined;
	};
	const targetOpen = (problemCallId?: string): InternalProblem | undefined => {
		if (problemCallId) {
			const direct = problems.get(problemCallId);
			return direct && direct.status === "open" ? direct : undefined;
		}
		return newestOpen();
	};
	const removeOpen = (id: string) => {
		const idx = openOrder.indexOf(id);
		if (idx >= 0) openOrder.splice(idx, 1);
	};
	const suggest = (step: number, reason: string) => {
		if (difficulty !== "Adaptive" || !level) return;
		const next = levels[levels.indexOf(level) + step];
		proposal = next ? { level: next, reason } : undefined;
	};

	let interimRetry: string | undefined;
	let replyTarget: string | undefined;
	for (const m of messages) {
		if (m.role === "user" || m.role === "custom") interimRetry = replyTarget = undefined;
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
				case "view-mode":
					if (action.value === "single" || action.value === "worksheet") viewMode = action.value;
					break;
				case "worksheet-populate":
					viewMode = "worksheet";
					break;
				case "accept": case "keep":
					if (action.type === "accept" && proposal) level = proposal.level;
					proposal = undefined;
					break;
				case "extend":
					if (completed >= goal) goal += config.count;
					extended = true;
					break;
				case "rating": {
					const target = targetOpen(action.problemCallId);
					if (target) { target.rating = action.value; target.touched = true; }
					suggest(action.value === "Too easy" ? 1 : -1, "You marked this problem " + action.value.toLowerCase() + ".");
					break;
				}
				case "help": {
					const target = targetOpen(action.problemCallId);
					replyTarget = target?.id;
					if (target) observe?.(target.id, m, "help");
					if (target) { target.help = action.value; target.interimPending = false; target.touched = true; }
					break;
				}
				case "interim-check": {
					const target = action.problemCallId ? problems.get(action.problemCallId) : newestOpen();
					if (target?.status === "open") replyTarget = target.id;
					if (target?.status === "open") observe?.(target.id, m, "help");
					if (target && target.status === "open") { target.interimPending = true; target.touched = true; }
					break;
				}
				case "solution": {
					const target = targetOpen(action.problemCallId);
					if (target) { target.solution = target.assisted = true; target.interimPending = false; target.touched = true; }
					break;
				}
				case "stuck": {
					const target = targetOpen(action.problemCallId);
					if (target) { target.stuck = true; target.interimPending = false; target.touched = true; }
					break;
				}
				case "return": {
					const target = targetOpen(action.problemCallId);
					if (target) { target.help = undefined; target.interimPending = false; }
					break;
				}
				case "resume": {
					const saved = parked.get(action.problemCallId);
					const entry = problems.get(action.problemCallId);
					if (saved && entry) {
						entry.status = "open";
						({ answered: entry.answered, uncertain: entry.uncertain, assisted: entry.assisted, stuck: entry.stuck, solution: entry.solution } = saved);
						entry.rating = entry.help = undefined;
						entry.interimPending = false;
						if (!openOrder.includes(entry.id)) openOrder.push(entry.id);
						parked.delete(entry.id);
						replace = proposal = undefined;
					}
					break;
				}
			}
			continue;
		}
		if (m.role === "user") {
			for (const id of openOrder) {
				const p = problems.get(id);
				if (p) p.interimPending = false;
			}
			continue;
		}
		if (m.role === "custom" && (m.customType === "compaction" || m.customType === "subagent-steer" || m.customType === "subagent-abort")) {
			for (const id of openOrder) {
				const p = problems.get(id);
				if (p) p.interimPending = false;
			}
			continue;
		}
		if (m.role === "custom") {
			if (m.customType === "practice-thinking") {
				const details = m.details as { problemCallId?: string; protectedProblemIds?: unknown } | undefined;
				const target = details?.problemCallId ? problems.get(details.problemCallId) : newestOpen();
				if (target && target.status === "open") {
					if (!target.pluginProblem && (details?.problemCallId || openOrder.length === 1)) observeAnswer(target.id, m);
					target.answered = true;
					target.submitted = true;
					target.touched = true;
					target.interimPending = false;
				}
				if (Array.isArray(details?.protectedProblemIds)) {
					for (const pid of details.protectedProblemIds) {
						if (typeof pid === "string" && pid) protectedIds.add(pid);
					}
				}
			}
			if (m.customType === "plugin-problem-submission") {
				const submitted = readPluginProblemSubmission(m.details);
				const matched = submitted
					? openOrder.map(id => problems.get(id)).find(p => p?.status === "open" && p.pluginProblem?.problemId === submitted.problemId)
					: undefined;
				const target = matched ?? (submitted ? undefined : newestOpen());
				if (matched && submitted && matched.pluginProblem?.pluginId === submitted.pluginId &&
					matched.pluginProblem.typeId === submitted.typeId && matched.pluginProblem.contractVersion === submitted.contractVersion)
					observeAnswer(matched.id, m);
				if (target) { target.answered = true; target.submitted = true; target.touched = true; target.interimPending = false; }
			}
			if (m.customType === "side-question" && m.content) {
				const target = newestOpen();
				if (target) target.uncertain = true;
			}
			if (m.customType === "problem-dismissed") {
				const details = m.details as { problemCallId?: string; reason?: string } | undefined;
				const target = targetOpen(details?.problemCallId);
				const reason = details?.reason;
				replace = reason === "unclear" ? target?.statement : undefined;
				proposal = undefined;
				if (target) {
					if (reason === "later") {
						target.status = "parked";
						parked.set(target.id, {
							statement: target.statement,
							answered: target.answered,
							uncertain: target.uncertain,
							assisted: target.assisted,
							stuck: target.stuck,
							solution: target.solution,
						});
					} else {
						target.status = "dismissed";
					}
					target.help = undefined;
					target.interimPending = false;
					removeOpen(target.id);
				}
			}
			continue;
		}
		if (m.role !== "assistant") continue;
		if (m.stopReason === "aborted" || m.stopReason === "error") {
			if (m.stopReason === "aborted") interimRetry = replyTarget = undefined;
			for (const id of openOrder) {
				const p = problems.get(id);
				if (m.stopReason === "error" && p?.interimPending) interimRetry = id;
				if (p) p.interimPending = false;
			}
			continue;
		}
		// A direct retry still belongs to the check. A new learner turn does not.
		const retry = interimRetry && targetOpen(interimRetry);
		if (retry) retry.interimPending = true;
		interimRetry = undefined;
		const closesHere = m.content.some(b => b.type === "toolCall" && clean.has(b.id) && b.name === "conclude");
		let posesHere = false;
		for (const [contentIndex, b] of m.content.entries()) {
			if (b.type === "toolCall" && clean.has(b.id) && b.name !== "conclude" &&
				practiceProblemForCall(messages, { messageId: m.id, contentIndex, toolCallId: b.id, toolName: b.name })) {
				posesHere = true;
			}
		}
		const openList = openOrder.map(id => problems.get(id)!);
		const texts = m.content.flatMap(b => b.type === "text" && b.text.trim() ? [b.text.trim()] : []);
		if (texts.length) {
			const helped = replyTarget && targetOpen(replyTarget);
			if (helped) {
				observe?.(helped.id, m, "reply");
				helped.assisted = true;
			}
			for (const text of texts) {
				const matches = openList.filter(p => p.modelSolution === text);
				if (matches.length) {
					for (const p of matches) p.assisted = true;
				} else if (!helped && !closesHere && !posesHere) {
					for (const p of openList) p.uncertain = true;
				}
			}
		}
		for (const [contentIndex, b] of m.content.entries()) {
			if (b.type !== "toolCall" || !clean.has(b.id)) continue;
			if (b.name === "conclude") {
				const ackDetails = cleanResultDetails.get(b.id);
				const argTarget = typeof (b.arguments as { problemCallId?: unknown })?.problemCallId === "string"
					? (b.arguments as { problemCallId: string }).problemCallId
					: undefined;
				const ackTarget = typeof ackDetails?.problemCallId === "string" ? ackDetails.problemCallId : undefined;
				const target = targetOpen(argTarget || ackTarget);
				if (target) {
					if (b.arguments.outcome !== "dismissed") {
						if ((argTarget || ackTarget || openOrder.length === 1) && !(argTarget && ackTarget && argTarget !== ackTarget))
							observe?.(target.id, m, "close", b.id);
						completed++;
						concludedIds.push(target.id);
						target.status = "concluded";
						target.outcome = typeof b.arguments.outcome === "string" ? b.arguments.outcome : undefined;
						target.verdict = typeof b.arguments.verdict === "string" ? b.arguments.verdict : undefined;
						target.rung = typeof b.arguments.rung === "string" || b.arguments.rung === null ? (b.arguments.rung as string | null) : undefined;
						const solo = target.answered && !target.uncertain && !target.assisted && !target.stuck &&
							b.arguments.outcome === "solved" && (!b.arguments.rung || b.arguments.rung === "R0");
						const known = target.answered || target.stuck || target.assisted;
						adjustment = !known ? "" : solo ? "Try a less familiar example" : "Reinforce the previous skill";
						if (!target.rating && known && !target.uncertain) {
							suggest(solo ? 1 : -1, solo ? "You solved the last problem without hints." : "The last problem needed more support.");
						}
					} else {
						target.status = "dismissed";
					}
					target.help = undefined;
					target.interimPending = false;
					removeOpen(target.id);
				}
				continue;
			}
			const occurrence: PluginSubmissionOccurrence = { messageId: m.id, contentIndex, toolCallId: b.id, toolName: b.name };
			const pose = practiceProblemForCall(messages, occurrence);
			if (!pose) continue;
			const input = pose.input as { statement: string; modelSolution?: string; difficulty?: Level; format?: string; choices?: string[]; replacesProblemCallId?: string };
			const ackDetails = cleanResultDetails.get(b.id);
			const replacesId = (typeof ackDetails?.replacesProblemCallId === "string" ? ackDetails.replacesProblemCallId : undefined)
				?? (typeof input.replacesProblemCallId === "string" ? input.replacesProblemCallId : undefined);
			const entry: InternalProblem = {
				id: b.id,
				occurrence,
				statement: input.statement,
				modelSolution: typeof input.modelSolution === "string" ? input.modelSolution.trim() : undefined,
				difficulty: input.difficulty && levels.includes(input.difficulty) ? input.difficulty : undefined,
				format: typeof input.format === "string" ? input.format : undefined,
				choices: Array.isArray(input.choices) ? input.choices.map(String) : undefined,
				pluginProblem: pose.pluginProblem,
				status: "open",
				answered: false,
				submitted: false,
				uncertain: false,
				interimPending: false,
				assisted: false,
				stuck: false,
				solution: false,
				touched: false,
				...(replacesId ? { adapted: true } : {}),
			};
			problems.set(b.id, entry);
			if (replacesId && problems.has(replacesId)) {
				const old = problems.get(replacesId)!;
				old.status = "replaced";
				const orderIdx = itemOrder.indexOf(replacesId);
				if (orderIdx >= 0) itemOrder.splice(orderIdx, 1, b.id);
				else itemOrder.push(b.id);
				const openIdx = openOrder.indexOf(replacesId);
				if (openIdx >= 0) openOrder.splice(openIdx, 1, b.id);
				else openOrder.push(b.id);
			} else {
				itemOrder.push(b.id);
				openOrder.push(b.id);
			}
			replace = proposal = undefined;
			if (!level && entry.difficulty) level = entry.difficulty;
		}
		if (m.stopReason !== "toolUse") {
			replyTarget = undefined;
			for (const id of openOrder) {
				const p = problems.get(id);
				if (p) p.interimPending = false;
			}
		}
	}

	const active = (focusedProblemId && openOrder.includes(focusedProblemId) ? problems.get(focusedProblemId) : undefined) ?? newestOpen();
	const items: WorksheetItem[] = [];
	for (const id of itemOrder) {
		const p = problems.get(id);
		if (!p || p.status === "replaced" || p.status === "dismissed") continue;
		const status: WorksheetItemStatus = p.status === "open"
			? (p.submitted ? "submitted" : "open")
			: p.status === "parked"
				? "parked"
				: "concluded";
		items.push({
			problemCallId: p.id,
			occurrence: p.occurrence,
			index: items.length + 1,
			statement: p.statement,
			...(p.difficulty ? { difficulty: p.difficulty } : {}),
			...(p.format ? { format: p.format } : {}),
			...(p.choices ? { choices: p.choices } : {}),
			status,
			submitted: p.submitted,
			...(p.uncertain ? { uncertain: true } : {}),
			assisted: p.assisted,
			stuck: p.stuck,
			solutionRevealed: p.solution,
			...(p.outcome ? { outcome: p.outcome } : {}),
			...(p.verdict ? { verdict: p.verdict } : {}),
			...(p.rung !== undefined ? { rung: p.rung } : {}),
			...(p.adapted ? { adapted: true } : {}),
			...(p.pluginProblem ? { pluginProblem: p.pluginProblem } : {}),
		});
	}
	const openIds = [...openOrder];
	const submittedOpenIds = openIds.filter(id => problems.get(id)?.submitted);
	const touchedProblemIds = [...problems.values()].filter(p => p.touched || p.status === "concluded").map(p => p.id);
	const allProtectedIds = [...new Set([...touchedProblemIds, ...protectedIds])];

	const anyHelp = openIds.some(id => Boolean(problems.get(id)?.help));
	const anyInterimPending = openIds.some(id => Boolean(problems.get(id)?.interimPending));

	return {
		replace,
		level,
		difficulty,
		source,
		formats: selectedFormats,
		viewMode,
		proposal,
		completed,
		goal,
		extended,
		last: active?.id,
		rating: active?.rating,
		help: active?.help,
		anyHelp,
		interimPending: Boolean(active?.interimPending || anyInterimPending),
		interimRetry: Boolean(interimRetry),
		assisted: active?.assisted ?? false,
		solution: active?.solution ?? false,
		stuck: active?.stuck ?? false,
		parked,
		items,
		openIds,
		openCount: openIds.length,
		submittedOpenIds,
		touchedProblemIds,
		protectedProblemIds: allProtectedIds,
		concludedProblemIds: concludedIds,
		adjustment: difficulty === "Adaptive" ? adjustment : "",
		format: selectedFormats.length ? selectedFormats[completed % selectedFormats.length] : undefined,
	};
}

export function practiceBrief(config: PracticeConfig, messages: readonly LhMessage[]) {
	const answers = new Map<string, string[]>();
	const p = practiceProgress(messages, config, undefined, (id, m, event) => {
		if (event === "answer") answers.set(id, [...(answers.get(id) ?? []), m.id]);
	});
	const revisions = [...answers].filter(([id, ids]) => p.openIds.includes(id) && ids.length > 1);
	const activeConfig: PracticeConfig = { ...config, difficulty: p.difficulty, source: p.source, formats: p.formats, viewMode: p.viewMode };
	const worksheetLines = p.viewMode === "worksheet" || p.openCount > 1
		? [
			"Worksheet mode: multiple open problems may coexist (free order, individual or batch submission).",
			"Open worksheet problems: " + JSON.stringify(p.items.filter(i => i.status === "open" || i.status === "submitted").map(({ problemCallId, submitted }) => ({ problemCallId, submitted }))),
			"When >1 problem is open, ALWAYS pass explicit problemCallId on conclude, and conclude ONLY problems the learner actually submitted.",
			"Never replace or alter a problem the learner has already started (protected or touched). In Adaptive mode you may adaptively replace ONLY untouched remaining open problems via replacesProblemCallId.",
		]
		: [];
	return [
		"Practice preferences: " + JSON.stringify(activeConfig),
		revisions.length ? "Submitted message IDs in order by problemCallId: " + JSON.stringify(Object.fromEntries(revisions)) : "",
		p.replace ? "The last problem was unclear. Provide a different replacement." : "",
		"Completed " + p.completed + " of " + p.goal + ". Budget is optional, never end automatically. Wait for explicit Next after conclusion.",
		"On problem calls set difficulty=" + (p.level ?? "choose Easy, Medium or Hard based on topic and prior learning") +
			", source=" + p.source + ", format=" + (p.format ?? "choose a suitable type for the topic and vary it") + ".",
		"Match the actual difficulty. " + p.adjustment + ". Respect time, recent mistakes and support. Never switch level yourself.",
		"My materials: use selected problems verbatim. Similar: create analogous problems. Follow the selected material's methods and notation. Repeat mistakes: target active difficulties. Cite the source when used.",
		"Put all options, labels or numbered blanks in statement. For choice formats also provide choices as plain labels. Evaluate each selected option, gap, pairing, position, calculation step or sketch against the committed modelSolution.",
		"During a support activity respond only in text. Never conclude or replace the original problem until the learner returns and submits their own work.",
		...worksheetLines,
	].filter(Boolean).join("\n");
}
