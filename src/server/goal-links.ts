/**
 * D01 linking of existing sessions, exercises and flashcards by ID.
 * Links live on the goal; originals and their primary goal/access metadata are never mutated.
 */
import type {
	GoalLinkExerciseItem,
	GoalLinkKind,
	GoalLinkSessionItem,
	GoalLinkedContent,
	GoalLinkCardItem,
	LearningGoal,
} from "../core/contracts/goals.ts";
import { emitAppDbEvent } from "../store/sqlite/db.ts";
import { readFlashcardCatalog, type FlashcardCatalog } from "./flashcards-summary.ts";
import { stores } from "./stores.ts";

export class GoalLinkError extends Error {
	constructor(
		readonly status: 400 | 404,
		message: string,
	) {
		super(message);
	}
}

type LinkArrayKey = "linkedSessionIds" | "linkedExamSimIds" | "linkedCardIds";

function normalizeKind(kind: unknown): GoalLinkKind {
	const value = typeof kind === "string" ? kind.trim().toLowerCase() : "";
	if (value === "session" || value === "chat" || value === "sitzung") return "session";
	if (["exercise", "exercise_simulation", "practice", "exam", "simulation", "sim", "uebung", "übung"].includes(value)) {
		return "exercise";
	}
	if (value === "card" || value === "flashcard" || value === "flashcards" || value === "karte") return "card";
	throw new GoalLinkError(400, "kind must be session, exercise or card.");
}

function cleanId(raw: unknown): string {
	const id = typeof raw === "string" ? raw.trim() : "";
	if (!id || id.length > 200 || /[\s\u0000-\u001f]/.test(id)) {
		throw new GoalLinkError(400, "A valid content id is required.");
	}
	return id;
}

function readIds(goal: LearningGoal, key: LinkArrayKey): string[] {
	const value = goal[key];
	return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
}

function writeIds(goal: LearningGoal, key: LinkArrayKey, ids: string[]): LearningGoal {
	return { ...goal, [key]: [...new Set(ids)], updatedAt: new Date().toISOString() };
}

function goalCatalogReadable(): FlashcardCatalog {
	return readFlashcardCatalog();
}

/** Shared validation for explicit linked-ID arrays (direct goal create/update APIs). */
export function assertValidGoalLinkIds(targets: {
	linkedSessionIds?: readonly string[];
	linkedExamSimIds?: readonly string[];
	linkedCardIds?: readonly string[];
}): void {
	for (const raw of targets.linkedSessionIds ?? []) {
		const id = cleanId(raw);
		if (!stores.chatStore.getChat(id)) throw new GoalLinkError(404, "Session not found.");
	}
	for (const raw of targets.linkedExamSimIds ?? []) {
		const id = cleanId(raw);
		if (!stores.examSimStore.getSimulation(id)) throw new GoalLinkError(404, "Exercise not found.");
	}
	if (targets.linkedCardIds && targets.linkedCardIds.length > 0) {
		const catalog = goalCatalogReadable();
		if (!catalog.readable) throw new GoalLinkError(404, "Flashcards are not readable.");
		const validIds = new Set(catalog.cards.map((card) => card.id));
		for (const raw of targets.linkedCardIds) {
			const id = cleanId(raw);
			if (!validIds.has(id)) throw new GoalLinkError(404, "Card not found.");
		}
	}
}

function pruneOne(goal: LearningGoal, catalog: FlashcardCatalog): { goal: LearningGoal; changed: boolean } {
	if (!Array.isArray(goal.linkedCardIds) || !catalog.readable) return { goal, changed: false };
	const valid = new Set(catalog.cards.map((card) => card.id));
	const next = [...new Set(goal.linkedCardIds.filter((id) => typeof id === "string" && valid.has(id)))];
	if (next.length === goal.linkedCardIds.length && next.every((id, index) => id === goal.linkedCardIds![index])) {
		return { goal, changed: false };
	}
	return { goal: { ...goal, linkedCardIds: next }, changed: true };
}

/** Pure cleanup helper for explicit card-deletion paths; never called while reading goals. */
export function pruneGoalDeadCardLinks(goal: LearningGoal, catalog: FlashcardCatalog = goalCatalogReadable()): LearningGoal {
	return pruneOne(goal, catalog).goal;
}

export function pruneGoalsDeadCardLinks(goals: LearningGoal[], catalog: FlashcardCatalog = goalCatalogReadable()): LearningGoal[] {
	if (!catalog.readable) return goals;
	return goals.map((goal) => pruneOne(goal, catalog).goal);
}

function resolveTarget(
	goal: LearningGoal,
	kind: GoalLinkKind,
	id: string,
	catalog: FlashcardCatalog,
): { key: LinkArrayKey; normalizedKind: GoalLinkKind } {
	if (kind === "session") {
		if (!stores.chatStore.getChat(id)) throw new GoalLinkError(404, "Session not found.");
		return { key: "linkedSessionIds", normalizedKind: "session" };
	}
	if (kind === "card") {
		if (!catalog.readable) throw new GoalLinkError(404, "Flashcards are not readable.");
		if (!catalog.cards.some((card) => card.id === id)) throw new GoalLinkError(404, "Card not found.");
		return { key: "linkedCardIds", normalizedKind: "card" };
	}
	// Practice exams are the primary exercise original; existing practice chats are
	// accepted as exercises too and stay referenced by their session ID.
	if (stores.examSimStore.getSimulation(id)) return { key: "linkedExamSimIds", normalizedKind: "exercise" };
	if (stores.chatStore.getChat(id)) return { key: "linkedSessionIds", normalizedKind: "exercise" };
	throw new GoalLinkError(404, `Exercise not found.`);
}

export function editableLinkGoal(goalId: string): LearningGoal {
	const goal = stores.goalsStore.getGoal(goalId);
	if (!goal) throw new GoalLinkError(404, "Goal not found.");
	assertGoalNotArchived(goal);
	return goal;
}

export function assertGoalNotArchived(goal: LearningGoal) {
	if (goal.status === "archived") throw new GoalLinkError(400, "Restore this archived plan first.");
}

export function linkGoalContent(
	goalId: string,
	kindInput: unknown,
	contentIdInput: unknown,
): { goal: LearningGoal; kind: GoalLinkKind; id: string; added: boolean; target: LinkArrayKey } {
	const goal = editableLinkGoal(goalId);
	const kind = normalizeKind(kindInput);
	const id = cleanId(contentIdInput);
	const catalog = goalCatalogReadable();
	const { key, normalizedKind } = resolveTarget(goal, kind, id, catalog);
	const current = readIds(goal, key);
	if (current.includes(id)) {
		return { goal, kind: normalizedKind, id, added: false, target: key };
	}
	const updated = writeIds(goal, key, [id, ...current]);
	stores.goalsStore.saveGoal(updated);
	emitAppDbEvent("goals-changed", { goalId });
	return { goal: updated, kind: normalizedKind, id, added: true, target: key };
}

export function unlinkGoalContent(
	goalId: string,
	kindInput: unknown,
	contentIdInput: unknown,
): { goal: LearningGoal; kind: GoalLinkKind; id: string; removed: boolean } {
	const goal = editableLinkGoal(goalId);
	const kind = normalizeKind(kindInput);
	const id = cleanId(contentIdInput);
	const keys: LinkArrayKey[] =
		kind === "session" ? ["linkedSessionIds"] : kind === "card" ? ["linkedCardIds"] : ["linkedExamSimIds", "linkedSessionIds"];
	let next = goal;
	let removed = false;
	for (const key of keys) {
		const current = readIds(next, key);
		if (!current.includes(id)) continue;
		next = { ...next, [key]: current.filter((item) => item !== id) };
		removed = true;
	}
	if (!removed) return { goal, kind, id, removed: false };
	next = { ...next, updatedAt: new Date().toISOString() };
	stores.goalsStore.saveGoal(next);
	emitAppDbEvent("goals-changed", { goalId });
	return { goal: next, kind, id, removed: true };
}

/** Delete-time cleanup: remove one original's ID from every goal's links. */
export function removeContentLinkFromAllGoals(
	kind: "session" | "exercise" | "card",
	id: string,
): boolean {
	const key: LinkArrayKey = kind === "session" ? "linkedSessionIds" : kind === "exercise" ? "linkedExamSimIds" : "linkedCardIds";
	let changed = false;
	const now = new Date().toISOString();
	for (const goal of stores.goalsStore.listGoals()) {
		const current = readIds(goal, key);
		if (!current.includes(id)) continue;
		stores.goalsStore.saveGoal({
			...goal,
			[key]: current.filter((item) => item !== id),
			updatedAt: now,
		});
		changed = true;
	}
	if (changed) emitAppDbEvent("goals-changed", {});
	return changed;
}

export function getGoalLinkedContent(goalId: string): GoalLinkedContent | null {
	const rawGoal = stores.goalsStore.getGoal(goalId);
	if (!rawGoal) return null;
	const catalog = goalCatalogReadable();
	const goal = rawGoal;
	const linkedSessionIds = readIds(goal, "linkedSessionIds");
	const linkedExamSimIds = readIds(goal, "linkedExamSimIds");
	const linkedCardIds = readIds(goal, "linkedCardIds");
	const linkedSessionSet = new Set(linkedSessionIds);
	const linkedExamSet = new Set(linkedExamSimIds);
	const linkedCardSet = new Set(linkedCardIds);

	const sessionsById = new Map<string, GoalLinkSessionItem>();
	const allSessions: GoalLinkSessionItem[] = stores.chatStore.listChats().map((chat) => {
		const item: GoalLinkSessionItem = {
			id: chat.id,
			title: chat.title,
			kind: chat.kind === "practice" ? "practice" : "teach",
			updatedAt: chat.updatedAt,
			...(chat.learningContext?.goalId ? { primaryGoalId: chat.learningContext.goalId } : {}),
			linked: linkedSessionSet.has(chat.id),
		};
		sessionsById.set(chat.id, item);
		return item;
	});

	const exercisesById = new Map<string, GoalLinkExerciseItem>();
	const allExercises: GoalLinkExerciseItem[] = stores.examSimStore.listSimulations().map((sim) => {
		const item: GoalLinkExerciseItem = {
			id: sim.id,
			title: sim.title,
			subject: sim.subject,
			status: sim.status,
			createdAt: sim.createdAt,
			...(sim.goalId ? { primaryGoalId: sim.goalId } : {}),
			linked: linkedExamSet.has(sim.id),
		};
		exercisesById.set(sim.id, item);
		return item;
	});

	const allCards: GoalLinkCardItem[] = catalog.cards.map((card) => ({
		id: card.id,
		question: card.question,
		answer: card.answer,
		deckNames: card.deckNames,
		linked: linkedCardSet.has(card.id),
	}));
	const cardsById = new Map(allCards.map((card) => [card.id, card]));

	return {
		goalId,
		linked: {
			sessions: linkedSessionIds.map((id) => sessionsById.get(id)).filter((item): item is GoalLinkSessionItem => Boolean(item)),
			exercises: linkedExamSimIds.map((id) => exercisesById.get(id)).filter((item): item is GoalLinkExerciseItem => Boolean(item)),
			cards: linkedCardIds.map(
				(id) =>
					cardsById.get(id) ?? {
						id,
						question: id,
						answer: "",
						deckNames: [],
						linked: true,
					},
			),
		},
		available: {
			sessions: allSessions,
			exercises: allExercises,
			cards: allCards,
		},
	};
}
