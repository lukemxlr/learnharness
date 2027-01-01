import type { PassageSearch } from "../core/goals/source-rules.ts";
import { goalSources } from "./goal-source-rules.ts";
import { canSendSource, loadSourceDocument } from "./source-documents.ts";
import { stores } from "./stores.ts";

// No model or tools: return only substrings of the explicitly selected documents.
export async function searchSelectedPassages(goalId: string, ids: string[], terms: string[]): Promise<PassageSearch | null> {
	const goal = stores.goalsStore.getGoal(goalId);
	if (!goal || goal.status === "archived") return null;
	const sources = goalSources(goal);
	const chosen = [...new Set(ids)].map(id => sources.find(s => s.id === id));
	const result: PassageSearch = { hits: [], gaps: [], unreadable: [] };
	const queries = [...new Set(terms.map(term => term.trim()))];
	const missing = new Set(queries);
	const versions = [];
	for (const source of chosen) {
		if (!source || goal.revokedSourceIds?.includes(source.id)) return null;
		const doc = await loadSourceDocument(source.kind, source.id);
		if (doc.status !== "ok" || (!doc.text && !doc.pages?.some(p => p.text))) {
			result.unreadable.push(source.name);
			continue;
		}
		versions.push(doc);
		const path = source.kind === "attachment" ? "/api/attachments/" + encodeURIComponent(source.id)
			: "/api/library/" + encodeURIComponent(source.id) + "/content?version=" + doc.versionHash;
		const pages = doc.pages ?? [{ text: doc.text, page: undefined }];
		for (const term of queries) {
			const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
			for (const { text, page } of pages) {
				const match = pattern.exec(text);
				if (!match) continue;
				const start = Math.max(0, match.index - 160);
				const quote = text.slice(start, match.index + match[0].length + 160);
				result.hits.push({ term, quote, sourceId: source.id, versionHash: doc.versionHash, name: source.name,
					href: path + (page ? "#page=" + page : ""), page, start });
				missing.delete(term);
				break;
			}
		}
	}
	// Recheck after the last asynchronous read, including folder membership and file revisions.
	const current = stores.goalsStore.getGoal(goalId);
	if (!current || current.status === "archived" || current.sourceRevokedAt !== goal.sourceRevokedAt) return null;
	const allowed = new Set(goalSources(current).map(s => s.id));
	if (ids.some(id => !allowed.has(id)) || versions.some(doc => !canSendSource(doc, { mode: "selected", allowedIds: ids }))) return null;
	result.gaps = [...missing];
	return result;
}
