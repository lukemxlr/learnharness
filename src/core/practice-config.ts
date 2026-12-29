export const levels = ["Easy", "Medium", "Hard"] as const;
export type Level = typeof levels[number];
export const sources = ["Mixed", "New", "My materials", "Similar", "Repeat mistakes"] as const;
export const formats = ["Single choice", "Multiple choice", "Open question", "Calculation", "Fill gaps",
	"Matching", "Ordering", "Error analysis", "Transfer", "Material-based", "Sketch"] as const;
export type PracticeFormat = typeof formats[number];
export const practiceViewModes = ["single", "worksheet"] as const;
export type PracticeViewMode = typeof practiceViewModes[number];
export interface PracticeConfig {
	count: number;
	minutes?: number;
	difficulty: "Adaptive" | Level;
	source: typeof sources[number];
	formats: PracticeFormat[];
	viewMode?: PracticeViewMode;
}

export const defaultPractice: PracticeConfig = { count: 5, difficulty: "Adaptive", source: "Mixed", formats: [] };

export function parsePracticeConfig(raw: unknown): PracticeConfig {
	if (!raw || typeof raw !== "object") throw new Error("Check practice options.");
	const { count, minutes, difficulty, source, formats: selected, viewMode } = raw as PracticeConfig;
	if (!Number.isSafeInteger(count) || count < 1 ||
		(minutes !== undefined && (!Number.isSafeInteger(minutes) || minutes < 1))) {
		throw new Error("Use positive whole numbers for problems and minutes.");
	}
	if (!(difficulty === "Adaptive" || levels.includes(difficulty)) || !sources.includes(source) ||
		!Array.isArray(selected) || selected.some(value => !formats.includes(value))) throw new Error("Check practice options.");
	if (viewMode !== undefined && !practiceViewModes.includes(viewMode)) {
		throw new Error("Check practice options.");
	}
	return {
		count,
		...(minutes ? { minutes } : {}),
		difficulty,
		source,
		formats: [...new Set(selected)],
		...(viewMode ? { viewMode } : {}),
	};
}

export function needsMaterial(config: PracticeConfig) {
	return config.source === "My materials" || config.source === "Similar" || config.formats.includes("Material-based");
}
