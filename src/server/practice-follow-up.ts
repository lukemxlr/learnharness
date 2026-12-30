import type { JsonObject, JsonValue } from "@earendil-works/pi-ai";
import { randomUUID } from "node:crypto";
import { Value } from "typebox/value";
import { problemResult } from "../agent/tool-execute.ts";
import { problemInputObject } from "../agent/tools/practice.ts";
import { newMessageId, originalProblem, type LhMessage } from "../core/native-messages.ts";
import { validatePluginProblemInput, type PluginProblemSnapshot } from "../core/plugin-problems.ts";
import { clonePluginQuestionJson, pluginQuestionOccurrenceKey } from "../core/plugin-questions.ts";
import { followUpPracticeConfig } from "../core/practice-report.ts";
import { getPluginHost } from "./plugins.ts";
import { defaultPractice, needsMaterial } from "../core/practice-config.ts";
import { readChatInTransaction } from "../store/sqlite/chats.ts";
import { withAppTransaction } from "../store/sqlite/db.ts";
import { createConfiguredChat, hasActiveMistakeSource, resolveChatLibraryAccess } from "./create-configured-chat.ts";
import { PracticeReportError, readPracticeReport } from "./practice-report.ts";
import { stores } from "./stores.ts";

function pose(name: string, args: JsonObject, details: JsonValue): LhMessage[] {
	const id = randomUUID();
	const timestamp = Date.now();
	return [
		{
			id: newMessageId(), role: "assistant", api: "faux", provider: "synthetic", model: "synthetic-problem",
			usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
			stopReason: "toolUse", timestamp, content: [{ type: "toolCall", id, name, arguments: args }],
		},
		{
			id: newMessageId(), role: "toolResult", toolCallId: id, toolName: name, timestamp,
			isError: false, content: problemResult().content, details,
		},
	];
}

export async function createPracticeFollowUp(id: string, input: unknown) {
	const invalid = new PracticeReportError(400, "Invalid follow-up request.");
	if (!input || typeof input !== "object" || Array.isArray(input)) throw invalid;
	const { key, revision, compareId, mode } = input as Record<string, unknown>;
	if (Object.keys(input).some(k => !["key", "revision", "compareId", "mode"].includes(k)) ||
		typeof key !== "string" || !key || typeof revision !== "string" || !revision ||
		(compareId !== undefined && (typeof compareId !== "string" || !compareId)) ||
		(mode !== "retry" && mode !== "practice")) throw invalid;

	// Plugin startup is asynchronous. Re-read all authoritative data inside the transaction.
	const needsHost = mode === "retry" && stores.chatStore.getChat(id)?.messages.some(m =>
		m.role === "toolResult" && m.details && typeof m.details === "object" && "pluginProblem" in m.details);
	const host = needsHost ? await getPluginHost().catch(() => undefined) : undefined;
	return withAppTransaction(db => {
		const view = readPracticeReport(id, compareId);
		if (view.revision !== revision) throw new PracticeReportError(409, "Practice changed. Refresh the report.");
		const item = view.report.items.find(entry => entry.key === key);
		const source = readChatInTransaction(db, id);
		if (!item || source?.kind !== "practice") throw new PracticeReportError(404, "Problem unavailable.");
		const original = originalProblem(source.messages, item.problemCallId);
		const unavailable = new PracticeReportError(409, "This problem cannot be retried.");
		if (!original || pluginQuestionOccurrenceKey(original.occurrence) !== key) throw unavailable;
		const config = followUpPracticeConfig(original, source);
		const { libraryAccess: access, goalLibrarySync } = resolveChatLibraryAccess(source);
		if (mode === "practice") {
			const candidate = item.group !== "excluded" && item.competencyIds.length === 1
				? stores.learnerStore.getCompetency(item.competencyIds[0]!)
				: undefined;
			const skill = candidate && !candidate.archived && !candidate.mergedIntoId ? candidate : undefined;
			if (!skill)
				throw new PracticeReportError(409, "No single active skill is available." +
					(item.canRetry ? " Try the original problem instead." : ""));
			const chat = createConfiguredChat("Practice " + skill.title, "practice",
				{ ...source.learningContext, sessionIntent: "practice", competencyIds: [skill.id] },
				{ ...defaultPractice, count: 1, viewMode: "single", source: needsMaterial(config) ? "Similar" : "New" },
				access, goalLibrarySync);
			return { id: chat.id, openingPrompt: "Give me a different problem to practice this skill: " + skill.title };
		}
		if (!Value.Check(problemInputObject, original.input)) throw unavailable;
		const saved = original.pluginProblem;
		if (original.input.format?.endsWith("choice")) {
			const choices = original.input.choices?.map(choice => choice.trim());
			if (saved || !choices || choices.includes("") || new Set(choices).size !== choices.length) throw unavailable;
		}
		const resolution = saved && host?.resolveProblemType(saved.pluginId, saved.typeId, saved.contractVersion);
		if (saved && resolution?.status !== "available") {
			throw new PracticeReportError(409, "This plugin is unavailable. Enable it to retry." +
				(item.canPractice ? " Or choose Practice this skill." : ""));
		}
		const { replacesProblemCallId: _, ...args } = original.input;
		const retryConfig = config.source === "Repeat mistakes" && !hasActiveMistakeSource(source.learningContext)
			? { ...config, source: "Mixed" as const }
			: config;
		const chat = createConfiguredChat("Retry problem", "practice", { ...source.learningContext, sessionIntent: "practice" },
			retryConfig, access, goalLibrarySync);
		let pluginProblem: PluginProblemSnapshot | undefined;
		if (saved && resolution?.status === "available") {
			const { definition } = resolution;
			const accepted = validatePluginProblemInput(definition, { chatId: chat.id, input: args });
			if (!accepted.ok) throw unavailable;
			resolution.requireActive();
			pluginProblem = {
				protocolVersion: 1, problemId: randomUUID(), pluginId: saved.pluginId, typeId: definition.id,
				label: definition.label, contractVersion: definition.contractVersion, input: accepted.value,
				problemSchema: definition.problemSchema, submissionSchema: definition.submissionSchema,
				requiresSubmissionRefinement: !!definition.validateSubmission, requiresProcessing: !!definition.processSubmission,
			};
		}
		const name = resolution?.status === "available" ? resolution.definition.tool.toolName : "problem";
		stores.chatStore.saveMessages(chat.id, pose(name, args, pluginProblem ? clonePluginQuestionJson({ pluginProblem }) : null));
		return { id: chat.id };
	});
}
