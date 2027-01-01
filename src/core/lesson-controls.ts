export const styles = {
	adaptive: "Adaptive",
	explanatory: "Explanatory",
	dialogue: "Dialogue",
	intensive: "Intensive",
};
export type Style = keyof typeof styles;
export type Defaults = { general?: Style; subjects: { subject: string; style: Style }[] };
export type Lesson = { style: Style; until?: number; hidden?: boolean; saved?: string; confidence?: number };
export function isStyle(value: unknown): value is Style {
	return typeof value === "string" && Object.hasOwn(styles, value);
}
export function validDefaults(value: unknown): value is Defaults {
	const d = value as Defaults;
	return !!d && (d.general === undefined || isStyle(d.general)) &&
		Array.isArray(d.subjects) && d.subjects.every(item => item && typeof item.subject === "string" &&
			item.subject.trim() && isStyle(item.style)) &&
		new Set(d.subjects.map(item => item.subject.trim().toLowerCase())).size === d.subjects.length;
}
export function defaultStyle(defaults?: Defaults, subject?: string): Style {
	return defaults?.subjects.find(item => item.subject.trim().toLowerCase() === subject?.trim().toLowerCase())?.style
		?? defaults?.general ?? "adaptive";
}

const methods = {
	adaptive: "Adapt explanations, visuals, predictions, checks, application and review to prior knowledge and responses.",
	explanatory: "Give longer explanations with fewer interruptions.",
	dialogue: "Guide the learner through targeted questions.",
	intensive: "Combine challenging comprehension checks with frequent application.",
};

export function lessonInstructions(lesson?: Lesson) {
	const style = isStyle(lesson?.style) ? lesson.style : "adaptive";
	const minutes = lesson?.until ? Math.max(0, Math.ceil((lesson.until - Date.now()) / 60000)) : null;
	return [
		"Lesson style — " + styles[style] + ". " + methods[style] + " Respect direct learner requests.",
		"Never end a session automatically. Keep open topics for continuation. Checks are optional.",
		"At review, recommend a next step, estimate the minutes needed and explain why based on progress and difficulty.",
		minutes === null ? "" : minutes + " min remaining. Pace by difficulty, importance and progress. Reserve time for review. " +
			(minutes <= 5 ? "Offer a summary, one more example or an extension now." : "Offer review near the end.") +
			(lesson?.hidden ? " Do not mention the countdown." : ""),
	].filter(Boolean).join(" ");
}
