import type { CompactionDetails } from "../core/compaction.ts";
import type { ChatRecord, SideChatThread } from "../core/contracts.ts";
import type { LhMessage } from "../core/native-messages.ts";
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

export function projectSideHistory(record: ChatRecord, messages = record.messages) {
	const excludedSideMarkerIds: string[] = [];
	const blocked = new Set(record.sideChats?.filter(thread => !canSendSideThread(thread, record)).map(thread => thread.id));
	if (!blocked.size) return { messages, excludedSideMarkerIds };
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
	return { messages: safe, excludedSideMarkerIds };
}
