import type { CompactionDetails } from "../core/compaction.ts";
import type { ChatRecord, SideChatThread } from "../core/contracts.ts";
import type { LhMessage } from "../core/native-messages.ts";
import { stores } from "./stores.ts";
import { canSendSource } from "./source-documents.ts";

// A helper can repeat a quote in any subsequent answer, including streamed suffixes.
export function canSendSideThread(thread: SideChatThread, record: ChatRecord): boolean {
	const checked = new Set<string>();
	for (const { source } of thread.messages) {
		if (!source) continue;
		const identity = JSON.stringify(source);
		if (checked.has(identity)) continue;
		if (!canSendSource(source, record.settings?.libraryAccess)) return false;
		checked.add(identity);
	}
	return true;
}

// Keep IDs and positions for retry, compaction and persistence. Never rewrite the local ledger.
export function sideSafeHistory(record: ChatRecord, messages = record.messages): LhMessage[] {
	return projectSideHistory(record, messages).messages;
}

export function sourceCutoff(record: ChatRecord) {
	const goalId = record.learningContext?.goalId;
	return Math.max(record.settings?.sourceRevokedAt ?? 0,
		goalId ? stores.goalsStore.getGoal(goalId)?.sourceRevokedAt ?? 0 : 0);
}

export function sideThreadForModel(thread: SideChatThread, record: ChatRecord, cutoff = sourceCutoff(record)): SideChatThread {
	if (!cutoff) return thread;
	const anchor = record.messages.find(m => m.id === thread.anchor.messageId);
	const withheld = "[Earlier material withheld after access changed]";
	// A reply can finish after revocation while still using the earlier prompt.
	let questionAfterCutoff = false;
	return {
		...thread,
		anchor: anchor && anchor.timestamp > cutoff ? thread.anchor : { ...thread.anchor, blockText: withheld },
		messages: thread.messages.map(message => {
			const fresh = Date.parse(message.at) > cutoff;
			if (message.role === "user") questionAfterCutoff = fresh;
			if (fresh && questionAfterCutoff) return message;
			return message.role === "assistant" ? { ...message, text: withheld }
				: { ...message, quotes: undefined, quoteCitations: undefined, image: undefined };
		}),
	};
}

export function projectSideHistory(record: ChatRecord, messages = record.messages) {
	const excludedSideMarkerIds: string[] = [];
	const cutoff = sourceCutoff(record);
	// Pre-revocation replies and summaries may repeat passages without a receipt.
	// Keep the durable transcript and tool pairing intact, project only for inference.
	if (cutoff) messages = messages.map((message): LhMessage => {
		if (message.timestamp > cutoff || message.role === "user") return message;
		if (message.role === "custom") {
			return ["compaction", "side-question", "subagent-steer"].includes(message.customType)
				? { ...message, content: "", details: {} } : message;
		}
		const placeholder = { type: "text" as const, text: "[Earlier material withheld after access changed]" };
		if (message.role === "toolResult") return { ...message, content: [placeholder], details: {} };
		if (message.role !== "assistant") return message;
		return { ...message, content: [placeholder, ...message.content.flatMap(block =>
			block.type === "toolCall" ? [{ ...block, arguments: {} }] : [])] };
	});
	const blocked = new Set(record.sideChats?.filter(thread => !canSendSideThread(thread, record)).map(thread => thread.id));
	if (!blocked.size) return { messages, excludedSideMarkerIds, cutoff };
	const safe = messages.map(message => {
		if (message.role !== "custom") return message;
		if (message.customType === "side-question" && blocked.has((message.details as { threadId?: string })?.threadId ?? "")) {
			excludedSideMarkerIds.push(message.id);
			return { ...message, content: "", details: {} };
		}
		// Older summaries may repeat a quote. A new revocation also invalidates
		// summaries that excluded only a different exchange.
		if (excludedSideMarkerIds.length && message.customType === "compaction") {
			const ids = (message.details as Partial<CompactionDetails>)?.excludedSideMarkerIds;
			const excluded = new Set(Array.isArray(ids) ? ids : []);
			if (excludedSideMarkerIds.some(id => !excluded.has(id))) return { ...message, content: "" };
		}
		return message;
	});
	return { messages: safe, excludedSideMarkerIds, cutoff };
}
