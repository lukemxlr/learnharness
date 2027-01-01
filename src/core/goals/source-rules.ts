export const roles = {
	scope: "Prüfungsumfang", method: "Lösungsverfahren", tasks: "Typische Aufgaben",
	level: "Anforderungsniveau", explanation: "Erklärung", focus: "Eigener Schwerpunkt",
};
export const classifications = {
	included: "Prüfungsstoff", foundation: "Grundlage", excluded: "Ausgeschlossen",
	unclear: "Relevanz unklar", method: "Verfahren / Fachbegriff", notation: "Schreibweise",
};
export interface PassageSearch {
	hits: { term: string; quote: string; sourceId: string; versionHash: string; name: string; href: string; page?: number; cell?: number; start: number }[];
	gaps: string[];
	unreadable: string[];
}

export interface Evidence {
	topic: string;
	kind: keyof typeof classifications;
	quote: string;
	page?: number;
	chosen?: boolean;
	pending?: boolean;
	/** Explicit click in the current draft. Never persisted. */
	confirmed?: boolean;
	versionHash?: string;
}
export interface SourceRule {
	id: string;
	role: keyof typeof roles;
	priority: number;
	binding: boolean;
	evidence: Evidence[];
}

export function evidenceGroups(rules: SourceRule[]) {
	const groups = new Map<string, { rule: SourceRule; item: Evidence }[]>();
	for (const rule of rules) for (const item of rule.evidence) {
		const dimension = ["method", "notation"].includes(item.kind) ? item.kind : "scope";
		const key = dimension + ":" + item.topic.trim().toLowerCase().replace(/\s+/g, " ");
		const group = groups.get(key) ?? [];
		group.push({ rule, item });
		groups.set(key, group);
	}
	return [...groups].map(([key, entries]) => ({
		key,
		signature: JSON.stringify(entries.map(({ rule, item }) =>
			[rule.id, item.kind, item.quote.trim(), item.page, item.versionHash]).sort()),
		entries,
		conflict: entries.some(e => e.item.pending) || new Set(entries.map(({ item }) => item.kind === "method" ? item.quote.trim() : item.kind)).size > 1,
	}));
}
