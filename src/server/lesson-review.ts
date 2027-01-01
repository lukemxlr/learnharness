import { isStyle, type Lesson } from "../core/lesson-controls.ts";
import { getDailyGoalSnapshot } from "./daily-goal.ts";
import { withAppTransaction } from "../store/sqlite/db.ts";
import { readPersonalProfile, writePersonalProfile } from "../store/sqlite/personal-profile.ts";
import type { ChatRecord } from "../core/contracts/chat.ts";
import { effectiveAssessmentOf, isEvidenceExcluded } from "../core/contracts/learner.ts";
import { derivePlanStatusesLh } from "../core/contracts/plan.ts";
import { lessonOrder, storedLesson } from "../core/lesson-plan.ts";
import { isIndependentFreeRecallProof, isIndependentUnassistedProof } from "../core/learner/status.ts";
import { pluginQuestionCallsOf, questionCallsOf } from "../core/native-messages.ts";
import { stores } from "./stores.ts";

function lessonReview(chat: ChatRecord) {
	const covered = new Set<string>();
	const independent = new Set<string>();
	const open = new Set<string>();
	const intent = chat.learningContext?.sessionIntent;
	const pending = new Set(questionCallsOf(chat.messages).map(call => call.toolCallId));
	for (const call of pluginQuestionCallsOf(chat.messages)) {
		if (call.status === "answerable" || call.status === "unreadable") pending.add(call.occurrence.toolCallId);
	}
	const protectedTask = intent === "blind_retest" || intent === "contrast_drill";
	const tree = storedLesson(chat);
	if (tree) {
		const { visited, current } = derivePlanStatusesLh(tree, chat.messages);
		for (const id of lessonOrder(tree)) {
			const title = tree.nodes.find(n => n.id === id)?.title;
			if (!title || tree.skipped?.includes(id)) continue;
			if (visited.has(id) || id === current) covered.add(title);
			else open.add(title);
		}
	}
	if (!protectedTask) {
		for (const entry of stores.learnerStore.readEvidence()) {
			if (entry.chatId !== chat.id || isEvidenceExcluded(entry) || (entry.toolCallId && pending.has(entry.toolCallId))) continue;
			covered.add(entry.topic || entry.subject);
			const task = entry.promptSummary || entry.topic;
			if (isIndependentUnassistedProof(entry) || isIndependentFreeRecallProof(entry)) {
				independent.add(task);
				open.delete(task);
			} else if (entry.sourceKind === "quiz" && !entry.independence && !entry.cardAssistedCompetencyIds?.length &&
				effectiveAssessmentOf(entry).assessment.outcome === "solved") {
				// A correct choice closes the quiz without proving independent recall.
				open.delete(task);
			} else open.add(task);
		}
	}
	if (pending.size) open.add("Current question");
	if (!covered.size && chat.messages.some(m => m.role === "assistant" && !m.errorMessage)) {
		covered.add(chat.learningContext?.topic || chat.title);
	}
	const next = open.size ? "Continue with " + [...open][0] : covered.size
		? "Practise " + [...covered].at(-1) : "Start with " + (chat.learningContext?.topic || chat.title);
	return { covered: [...covered], independent: [...independent], open: [...open], next };
}

export function lessonSession(id: string, change?: Record<string, unknown>) {
	return withAppTransaction(db => {
		const chat = stores.chatStore.getChat(id);
		if (!chat || chat.kind === "practice") return undefined;
		const review = lessonReview(chat);
		const subject = chat.learningContext?.subject?.trim();
		const lesson: Lesson = { style: "adaptive", ...chat.settings?.lesson };
		if (change) {
			if (change.save === "general" || (change.save === "subject" && subject)) {
				const profile = readPersonalProfile(db);
				const defaults = profile.preferences.lessonStyles ??= { subjects: [] };
				if (change.save === "general") defaults.general = lesson.style;
				else if (subject) {
					defaults.subjects = defaults.subjects.filter(s => s.subject.trim().toLowerCase() !== subject.toLowerCase());
					defaults.subjects.push({ subject, style: lesson.style });
				}
				writePersonalProfile(db, profile, "Lesson style");
			} else {
				if (isStyle(change.style)) lesson.style = change.style;
				else if (typeof change.remember === "boolean") {
					if (change.remember) lesson.saved = review.next;
					else delete lesson.saved;
				} else if (change.confidence === null) delete lesson.confidence;
				else if (typeof change.confidence === "number" && Number.isInteger(change.confidence) &&
					change.confidence >= 0 && change.confidence <= 100) lesson.confidence = change.confidence;
				else if (change.minutes === null) delete lesson.until;
				else if (typeof change.hidden === "boolean") lesson.hidden = change.hidden;
				else {
					const minutes = change.minutes ?? change.extend;
					if (typeof minutes !== "number" || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440) return null;
					if (change.extend && !lesson.until) return null;
					lesson.until = Math.max(Date.now(), change.extend ? lesson.until! : 0) + minutes * 60000;
				}
				stores.chatStore.saveSettings(id, { ...chat.settings, lesson });
			}
		}
		const suggestion = lesson.until ? null : getDailyGoalSnapshot().remainingMinutes;
		return { ...lesson, subject, suggestion, review };
	});
}
