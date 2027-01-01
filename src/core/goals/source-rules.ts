export const roles = {
	scope: "Prüfungsumfang", method: "Lösungsverfahren", tasks: "Typische Aufgaben",
	level: "Anforderungsniveau", explanation: "Erklärung", focus: "Eigener Schwerpunkt",
};
export const classifications = {
	included: "Prüfungsstoff", foundation: "Grundlage", excluded: "Ausgeschlossen",
	unclear: "Relevanz unklar", method: "Verfahren / Fachbegriff", notation: "Schreibweise",
};
export interface Evidence {
	topic: string;
	kind: keyof typeof classifications;
	quote: string;
	page?: number;
	chosen?: boolean;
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
	return [...groups.values()].map(entries => ({
		entries,
		conflict: new Set(entries.map(({ item }) => item.kind === "method" ? item.quote.trim() : item.kind)).size > 1,
	}));
}
