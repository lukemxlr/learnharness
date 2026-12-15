/**
 * Warm-up review questions about another topic (a planned session's prior review) are evidence on that
 * topic, never on the session's own topic. Pure: matches a question to a review topic by the words that
 * set the review topic apart from the session topic (title, description and competency titles).
 */
import type { PriorReviewTarget } from "../contracts/learner.ts";
import { normalizeStudyText } from "./study-planner.ts";

const STOP = new Set(("para como cual cuales cuanto cuantos cuantas este esta estos estas entre sobre desde donde cuando cada todos todas " +
	"tiene tienen hace puede pueden solo unico unica with that this what which from when each have does into only than then they there " +
	"leccion tema lesson topic").split(" "));

function terms(text: string) {
	return new Set(normalizeStudyText(text).split(" ").filter(w => w.length >= 4 && !/^\d+$/.test(w) && !STOP.has(w)));
}

export type ReviewTopicText = { target: PriorReviewTarget; text: string };

/**
 * The review topic a question is about: at least two of its distinctive words, more than the session topic's own.
 * `null` when several review topics match equally (no topic gets credit); `undefined` when none matches.
 */
export function reviewTargetOfQuestion(question: string, sessionText: string, reviews: readonly ReviewTopicText[]): PriorReviewTarget | null | undefined {
	const asked = terms(question);
	const session = terms(sessionText);
	let best: PriorReviewTarget | null | undefined, top = 0;
	for (const { target, text } of reviews) {
		const own = terms(text);
		const hits = [...own].filter(w => !session.has(w) && asked.has(w)).length;
		const sessionHits = [...session].filter(w => !own.has(w) && asked.has(w)).length;
		if (hits < 2 || hits <= sessionHits) continue;
		if (hits > top) { best = target; top = hits; } else if (hits === top && best?.nodeId !== target.nodeId) best = null;
	}
	return best;
}
