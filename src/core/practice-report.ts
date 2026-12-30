import { Value } from "typebox/value";
import type { ChatRecord } from "./contracts/chat.ts";
import { parseAttachmentRef } from "./contracts/attachments.ts";
import {
	effectiveAssessmentOf,
	hasConfirmedSupport,
	isEvidenceExcluded,
	type EvidenceEntry,
} from "./contracts/learner.ts";
import { isIndependentUnassistedProof } from "./learner/status.ts";
import { practiceProgress } from "./practice-progress.ts";
import {
	defaultPractice,
	formats,
	needsMaterial,
	parsePracticeConfig,
	sources,
	type PracticeConfig,
	type PracticeFormat,
} from "./practice-config.ts";
import { modelSolutionForConclude, originalProblem, type LhMessage } from "./native-messages.ts";
import { readPluginProblemSubmission } from "./plugin-problems.ts";
import { pluginQuestionOccurrenceKey } from "./plugin-questions.ts";
import { practiceProblemInputSchema } from "./practice-problems.ts";

import type { ImageContent } from "@earendil-works/pi-ai";
import type { AttachmentRef } from "./contracts/attachments.ts";
import type { MissClass } from "./contracts/learner.ts";
import type { WorksheetItemStatus } from "./practice-progress.ts";

export type PracticeReportGroup =
	"independent" | "assisted" | "corrected" | "open" | "unsolved" | "uncertain" | "excluded";
export interface PracticeReportAnswer {
	messageId: string;
	text: string;
	images: ImageContent[];
	attachments: AttachmentRef[];
	missingAttachmentIds?: string[];
}
export interface PracticeReportItem {
	key: string;
	problemCallId: string;
	index: number;
	statement: string;
	choices?: string[];
	status: WorksheetItemStatus;
	group: PracticeReportGroup;
	answers: PracticeReportAnswer[];
	help: { label: string; text: string; images: ImageContent[] }[];
	assisted: boolean;
	adjusted: boolean;
	verdict?: string;
	solution?: string;
	missClass?: MissClass;
	competencyIds: string[];
	canPractice?: boolean;
	canRetry?: boolean;
	canResume?: boolean;
	activeMs: number | null;
}
export interface PracticeComparisonOption {
	chatId: string;
	title: string;
	createdAt: string;
	difficulty: string;
}
export interface PracticeReportSummary extends PracticeComparisonOption {
	subject: string;
	topic: string;
	spanMs: number | null;
	total: number;
	counts: Record<PracticeReportGroup, number>;
}
export interface PracticeReport extends PracticeReportSummary {
	items: PracticeReportItem[];
	strengths: string[];
	difficulties: { missClass: MissClass; count: number }[];
	priorityKey: string | null;
	next: { action: "resume" | "retry" | "practice"; key: string; minutes: number } | null;
}
export interface PracticeReportView {
	lastMessageId?: string;
	report: PracticeReport;
	revision: string;
	review: { note: string; markedKeys: string[] };
	comparison?: PracticeReportSummary;
}

function imagesOf(raw: unknown): ImageContent[] {
	if (!Array.isArray(raw)) return [];
	return raw.flatMap((img) =>
		img &&
		typeof img.data === "string" &&
		img.data &&
		typeof img.mimeType === "string" &&
		/^image\/(png|jpeg|webp|gif)$/.test(img.mimeType)
			? [{ type: "image" as const, data: img.data, mimeType: img.mimeType }]
			: [],
	);
}

function submitted(m: Extract<LhMessage, { role: "custom" }>): PracticeReportAnswer | undefined {
	if (m.customType === "plugin-problem-submission") {
		const sub = readPluginProblemSubmission(m.details);
		if (!sub) return;
		const value = typeof sub.submission === "string" ? sub.submission : JSON.stringify(sub.submission);
		return {
			messageId: m.id,
			text: [value, sub.thinking].filter(Boolean).join("\n"),
			images: [...imagesOf(sub.images?.submission), ...imagesOf(sub.images?.thinking)],
			attachments: [],
		};
	}
	const d = m.details as { text?: unknown; images?: unknown; attachments?: unknown } | undefined;
	const attachments: AttachmentRef[] = [];
	if (Array.isArray(d?.attachments))
		for (const raw of d.attachments) {
			try {
				attachments.push(parseAttachmentRef(raw));
			} catch {
				/* Never expose unvalidated attachment URLs. */
			}
		}
	return { messageId: m.id, text: typeof d?.text === "string" ? d.text : "", images: imagesOf(d?.images), attachments };
}

interface History {
	answers: PracticeReportAnswer[];
	help: PracticeReportItem["help"];
	request?: PracticeReportItem["help"][number];
	close?: { id: string; at: number; correctedFrom?: unknown; miss?: unknown };
}

export function followUpPracticeConfig(
	original: NonNullable<ReturnType<typeof originalProblem>>,
	chat: Pick<ChatRecord, "settings">,
): PracticeConfig {
	const rawInput =
		original.input && typeof original.input === "object"
			? (original.input as Record<string, unknown>)
			: {};
	const inputSource =
		typeof rawInput.source === "string" && (sources as readonly string[]).includes(rawInput.source)
			? (rawInput.source as PracticeConfig["source"])
			: undefined;
	const inputFormat =
		typeof rawInput.format === "string" && (formats as readonly string[]).includes(rawInput.format)
			? (rawInput.format as PracticeFormat)
			: undefined;
	return parsePracticeConfig({
		...defaultPractice,
		count: 1,
		viewMode: "single",
		source: inputSource ?? chat.settings?.practice?.source ?? "Mixed",
		formats: inputFormat ? [inputFormat] : [],
	});
}

function isRetryableProblem(original: ReturnType<typeof originalProblem>, key: string): boolean {
	if (!original || pluginQuestionOccurrenceKey(original.occurrence) !== key) return false;
	if (!Value.Check(practiceProblemInputSchema, original.input)) return false;
	const input = original.input;
	if (input.format?.endsWith("choice")) {
		const choices = input.choices?.map((choice) => choice.trim());
		if (original.pluginProblem || !choices || choices.includes("") || new Set(choices).size !== choices.length) {
			return false;
		}
	}
	return true;
}

export function buildPracticeReport(
	chat: ChatRecord,
	evidence: readonly EvidenceEntry[],
	isActiveSkill: (id: string) => boolean = () => false,
	hasMaterials = true,
): PracticeReport {
	const histories = new Map<string, History>();
	const receipts = new Map<string, string[]>();
	const owners = new Map<string, number>();
	for (const m of chat.messages) {
		if (m.role === "assistant")
			for (const b of m.content) {
				if (b.type === "toolCall") owners.set(b.id, (owners.get(b.id) ?? 0) + 1);
			}
		if (m.role === "toolResult")
			receipts.set(m.toolCallId, [...(receipts.get(m.toolCallId) ?? []), m.isError ? "" : m.toolName]);
	}
	const valid = (id: string, name: string) =>
		owners.get(id) === 1 && receipts.get(id)?.length === 1 && receipts.get(id)?.[0] === name;
	const progress = practiceProgress(chat.messages, chat.settings?.practice, undefined, (id, m, event, callId) => {
		let h = histories.get(id);
		if (!h) {
			h = { answers: [], help: [] };
			histories.set(id, h);
		}
		if (event === "answer" && m.role === "custom") {
			const a = submitted(m);
			if (a) h.answers.push(a);
			h.request = undefined;
		}
		if (event === "help" && m.role === "custom") {
			const d = m.details as { type: string; value?: string; images?: unknown };
			h.request = {
				label: d.type === "interim-check" ? "Interim check" : String(d.value ?? "Help"),
				text: "",
				images: imagesOf(d.images),
			};
		}
		if (m.role !== "assistant" || m.stopReason === "error" || m.stopReason === "aborted") return;
		if (event === "reply" && h.request) {
			const text = m.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
			if (text.trim()) {
				if (!h.request.text) h.help.push(h.request);
				h.request.text = h.request.text ? h.request.text + "\n" + text : text;
			}
			if (m.stopReason !== "toolUse") h.request = undefined;
		}
		if (event === "close" && callId && valid(callId, "conclude")) {
			const b = m.content.find((b) => b.type === "toolCall" && b.id === callId);
			if (b?.type === "toolCall")
				h.close = {
					id: callId,
					at: m.timestamp,
					correctedFrom: b.arguments.correctedFromMessageId,
					miss: b.arguments.missClass,
				};
		}
	});
	const counts: PracticeReportSummary["counts"] = {
		independent: 0,
		assisted: 0,
		corrected: 0,
		open: 0,
		unsolved: 0,
		uncertain: 0,
		excluded: 0,
	};
	const strengths = new Set<string>();
	const ranked: { item: PracticeReportItem; at: number }[] = [];
	const records = evidence.filter((e) => e.sourceKind === "practice" && e.chatId === chat.id);
	const hasOpenPlugin = progress.items.some(
		(entry) => entry.pluginProblem && progress.openIds.includes(entry.problemCallId),
	);
	const items: PracticeReportItem[] = [];
	for (const p of progress.items) {
		if (!valid(p.problemCallId, p.occurrence.toolName)) continue;
		const { answers, help, close }: History = histories.get(p.problemCallId) ?? { answers: [], help: [] };
		const matches = close ? records.filter((e) => e.toolCallId === close.id) : [];
		const entry = matches.length === 1 ? matches[0] : undefined;
		const effective = entry && effectiveAssessmentOf(entry);
		const assessment = effective?.assessment;
		const outcome = assessment?.outcome ?? (p.outcome === "solvedWithHints" ? "solved_with_hints" : p.outcome);
		const assisted =
			p.assisted ||
			help.length > 0 ||
			outcome === "solved_with_hints" ||
			!!(entry && assessment && hasConfirmedSupport(entry, assessment));
		const earlier = answers.slice(0, -1).find((a) => a.messageId === close?.correctedFrom);
		const last = answers.at(-1);
		const content = (a: PracticeReportAnswer) => JSON.stringify([a.text, a.images, a.attachments.map((x) => x.id)]);
		let group: PracticeReportGroup = "uncertain";
		if (p.status !== "concluded") group = "open";
		else if (entry && isEvidenceExcluded(entry)) group = "excluded";
		else if (close && matches.length <= 1) {
			if (outcome === "solved" || outcome === "solved_with_hints") {
				if (earlier && last && content(earlier) !== content(last) && !effective?.wasAdjusted) group = "corrected";
				else if (assisted) group = "assisted";
				else if (last && !p.uncertain && entry && isIndependentUnassistedProof(entry)) group = "independent";
			} else if (["movedOn", "moved_on", "surrendered", "incorrect", "partial"].includes(outcome ?? ""))
				group = "unsolved";
		}
		counts[group]++;
		const miss = assessment ? assessment.missClass : close?.miss;
		const missClass =
			typeof miss === "string" && ["cue", "discrimination", "execution", "careless", "structural"].includes(miss)
				? (miss as MissClass)
				: undefined;
		const key = pluginQuestionOccurrenceKey(p.occurrence);
		const original = originalProblem(chat.messages, p.problemCallId);
		const hasOriginal = !!original && pluginQuestionOccurrenceKey(original.occurrence) === key;
		const materialsAvailable =
			hasOriginal && (!needsMaterial(followUpPracticeConfig(original, chat)) || hasMaterials);
		const canRetry = materialsAvailable && isRetryableProblem(original, key);
		const canPractice =
			materialsAvailable &&
			group !== "excluded" &&
			entry?.competencyIds.length === 1 &&
			isActiveSkill(entry.competencyIds[0]!);
		const canResume =
			p.status === "open" ||
			p.status === "submitted" ||
			(p.status === "parked" &&
				progress.parked.has(p.problemCallId) &&
				!!original &&
				(progress.openCount === 0 ||
					(progress.viewMode === "worksheet" && !original.pluginProblem && !hasOpenPlugin)));
		const item: PracticeReportItem = {
			key,
			problemCallId: p.problemCallId,
			index: items.length + 1,
			statement: p.statement,
			choices: p.choices?.slice(),
			status: p.status,
			group,
			answers,
			help,
			assisted,
			activeMs: null,
			adjusted: !!effective?.wasAdjusted,
			competencyIds: entry?.competencyIds ?? [],
			canPractice,
			canRetry,
			canResume,
			...(close
				? {
						verdict: assessment?.verdict ?? p.verdict,
						solution: modelSolutionForConclude(chat.messages, close.id, p.problemCallId),
						missClass,
					}
				: {}),
		};
		items.push(item);
		if (group === "independent") for (const id of item.competencyIds) strengths.add(id);
		if (close && group !== "excluded" && (missClass || group === "unsolved" || group === "corrected"))
			ranked.push({ item, at: close.at });
	}
	const frequencies = new Map<MissClass, number>();
	const unsolved = new Map<MissClass, number>();
	for (const { item } of ranked) {
		const cause = item.missClass;
		if (!cause) continue;
		frequencies.set(cause, (frequencies.get(cause) ?? 0) + 1);
		if (item.group === "unsolved") unsolved.set(cause, (unsolved.get(cause) ?? 0) + 1);
	}
	const score = ({ item }: (typeof ranked)[number]) =>
		item.group === "unsolved" && item.missClass ? (unsolved.get(item.missClass) ?? 0) : 0;
	ranked.sort((a, b) => score(b) - score(a) || b.at - a.at);
	const priorityKey = ranked[0]?.item.key ?? null;
	const open = items.find((i) => i.canResume);
	const retry = ranked.find(({ item }) => item.canRetry)?.item;
	const practice = items.find((i) => i.canPractice);
	const times = chat.messages
		.filter((m) =>
			m.role === "toolResult"
				? valid(m.toolCallId, m.toolName)
				: m.role === "custom" &&
					["practice-thinking", "practice-action", "plugin-problem-submission"].includes(m.customType),
		)
		.map((m) => m.timestamp);
	const span = times.length >= 2 ? times.at(-1)! - times[0]! : NaN;
	return {
		chatId: chat.id,
		title: chat.title,
		createdAt: chat.createdAt,
		difficulty: progress.difficulty,
		subject: chat.learningContext?.subject ?? "",
		topic: chat.learningContext?.topic ?? "",
		spanMs: Number.isFinite(span) && span >= 0 ? span : null,
		total: items.length - counts.excluded,
		counts,
		items,
		strengths: [...strengths],
		difficulties: [...frequencies].filter(([, n]) => n >= 2).map(([missClass, count]) => ({ missClass, count })),
		priorityKey,
		next: open
			? { action: "resume", key: open.key, minutes: 5 }
			: retry
				? { action: "retry", key: retry.key, minutes: 5 }
				: practice
					? { action: "practice", key: practice.key, minutes: 10 }
					: null,
	};
}
