export const DEFAULT_PINS = ["goals", "library", "flashcards", "progress"];
const builtins = new Set([...DEFAULT_PINS, "graph", "profile"]);

// Persist identities only. A missing plugin may return later, so never
// overwrite its preference just because its placement is absent today.
export function readPins(raw: string | null): string[] {
	if (raw === null) return DEFAULT_PINS;
	try {
		const value: unknown = JSON.parse(raw);
		if (Array.isArray(value)) {
			const pins = value.filter((id): id is string =>
				typeof id === "string" && (builtins.has(id) || id.startsWith("plugin:")));
			if (!value.length || pins.length) return [...new Set(pins)];
		}
	} catch { /* Corrupt browser preferences should not hide navigation. */ }
	return DEFAULT_PINS;
}

export function visiblePins(pins: string[], available: string[]) {
	return pins.filter(id => available.includes(id));
}

export function movePin(pins: string[], available: string[], id: string, delta: -1 | 1) {
	const visible = visiblePins(pins, available);
	const index = visible.indexOf(id);
	const other = visible[index + delta];
	if (index < 0 || !other) return pins;
	return pins.map(key => key === id ? other : key === other ? id : key);
}
