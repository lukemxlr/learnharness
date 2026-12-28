export type SubjectMotif = "math";

const MATH_SUBJECTS = new Set(["mathematik", "mathematics", "math"]);

/** Resolve an optional decorative subject motif exclusively from an explicit
 *  recommendation subject — never from titles, documents, or model output. */
export function subjectMotifFor(subject: string | null | undefined): SubjectMotif | null {
	if (typeof subject !== "string") return null;
	const normalized = subject.trim().toLowerCase();
	return MATH_SUBJECTS.has(normalized) ? "math" : null;
}
