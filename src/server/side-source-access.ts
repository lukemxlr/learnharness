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
	const blocked = new Set(record.sideChats?.filter(thread => !canSendSideThread(thread, record)).map(thread => thread.id));
	if (!blocked.size) return messages;
	let withheld = false;
	return messages.map(message => {
		if (message.role !== "custom") return message;
		if (message.customType === "side-question" && blocked.has((message.details as { threadId?: string })?.threadId ?? "")) {
			withheld = true;
			return { ...message, content: "", details: {} };
		}
		// A later chained summary may contain the same exchange without attribution.
		if (withheld && message.customType === "compaction") return { ...message, content: "" };
		return message;
	});
}
