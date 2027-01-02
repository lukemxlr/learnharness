import { randomUUID } from "node:crypto";
import {
	contextGroups,
	profileFields,
	type TutorField,
	type ProfileOverview,
	type TutorReceipt,
	type TutorContextView,
	type ProfileChange,
} from "../core/learner/tutor-context.ts";
import { parsePersonalProfileBody } from "../core/learner/personal-profile.ts";
import { withAppReadTransaction, withAppTransaction, emitAppDbEvent } from "../store/sqlite/db.ts";
import { readPersonalProfile, writePersonalProfile } from "../store/sqlite/personal-profile.ts";
import { readStudyModes } from "../store/sqlite/study-modes.ts";
import { applyModeToProfileForTutor, resolveEffectiveStudyMode } from "../core/learner/study-modes.ts";
import { toDateKey } from "../core/activity/index-model.ts";
import {
	readRules,
	readContext,
	writeContext,
	HISTORY,
	RULES,
	RECEIPTS,
	PROPOSALS,
	type Decision,
} from "../store/sqlite/tutor-context.ts";
import { stores } from "./stores.ts";
import { getSessionMemoryPanel, prepareTutorContext, updateObservation } from "./learner-memory.ts";

export class ContextError extends Error {}
function requireValue(condition: unknown, message = "Invalid context change."): asserts condition {
	if (!condition) throw new ContextError(message);
}
function getChat(id: string) {
	const chat = stores.chatStore.getChat(id);
	requireValue(chat, "Session unavailable.");
	return chat;
}

export function profileOverview(): ProfileOverview {
	return withAppReadTransaction((db) => {
		const notes = stores.learnerStore.listObservations();
		const evidenceById = new Map(stores.learnerStore.readEvidence().map((e) => [e.id, e]));
		return {
			decisions: readContext<Decision[]>(db, PROPOSALS, []),
			rules: readRules(db),
			fields: profileFields(readPersonalProfile(db)),
			history: readContext<ProfileChange[]>(db, HISTORY, []),
			proposals: notes
				.filter(
					(o) => !o.userConfirmed && o.status !== "archived" && (!o.expiresAt || Date.parse(o.expiresAt) > Date.now()),
				)
				.map((o) => ({
					id: o.id,
					kind: o.kind,
					value: o.statement,
					reason: o.falsificationCondition,
					subject: o.subject,
					topic: o.topic,
					at: o.updatedAt,
					expiresAt: o.expiresAt,
					evidenceCount: o.evidenceIds.length,
					evidenceIds: [...o.evidenceIds],
					examples: o.evidenceIds
						.map((id) => evidenceById.get(id))
						.filter((e): e is NonNullable<typeof e> => Boolean(e))
						.map((e) => ({
							id: e.id,
							label: `${e.subject} · ${e.topic} · ${e.promptSummary || e.at.slice(0, 10)}`,
						})),
					scaffold: o.kind === "effective_scaffold",
				})),
		};
	});
}

export function recordTutorRequest(chatId: string, fields: TutorField[]) {
	withAppTransaction((db) => {
		if (!stores.chatStore.getChat(chatId)) return;
		const key = RECEIPTS + chatId;
		const requests = readContext<TutorReceipt[]>(db, key, []);
		requests.unshift({ id: randomUUID(), at: new Date().toISOString(), fields });
		writeContext(db, key, requests);
	});
}

export function sessionTutorContext(chatId: string): TutorContextView {
	const chat = getChat(chatId);
	const hidden = getSessionMemoryPanel(chatId)?.spoilerProtected ?? true;
	const prepared = prepareTutorContext(chat);
	const session = chat.learningContext?.contextExclusions ?? [];
	return withAppReadTransaction((db) => {
		const rules = readRules(db);
		const activeMode = resolveEffectiveStudyMode(readStudyModes(db), toDateKey(new Date()));
		const fields = profileFields(applyModeToProfileForTutor(readPersonalProfile(db), activeMode));
		const history = stores.learnerStore;
		const add = (key: string, label: string, value: string) => fields.push({ key, label, value });
		for (const c of history.listCompetencies())
			if (!c.archived && !c.mergedIntoId) add("history.competency." + c.id, "Topic", c.title);
		for (const w of history.listWatchpoints())
			if (w.status === "active") add("history.watchpoint." + w.id, "Area to check", w.title);
		for (const o of history.listObservations())
			if (o.userConfirmed && o.status === "confirmed") add("history.observation." + o.id, "Study note", o.statement);
		const redactKey = (key: string, idx: number) =>
			hidden && key.startsWith("preferences.strategy.") ? `preferences.strategy.hidden_${idx + 1}` : key;
		const redactList = (list: TutorField[]): TutorField[] =>
			list.map((f, idx) => {
				if (!hidden) return f;
				if (f.key.startsWith("preferences.strategy.")) {
					return { key: redactKey(f.key, idx), label: "Learning strategy", value: "Hidden until the task is complete" };
				}
				if (f.key.startsWith("journal.entry.")) {
					return { key: `journal.entry.hidden_${idx + 1}`, label: "Journal reflection", value: "Hidden until the task is complete" };
				}
				if (!f.key.startsWith("preferences.") || f.key === "preferences.freeformNotes") {
					return { key: f.key, label: f.label.split(" · ").at(-1)!, value: "Hidden until the task is complete" };
				}
				return f;
			});
		const redactKeyArray = (keys: string[]) =>
			hidden ? keys.filter((k) => !k.startsWith("preferences.strategy.")) : keys;
		const redactExpiry = (expiry: Record<string, string>) => {
			if (!hidden) return expiry;
			const filtered: Record<string, string> = {};
			for (const [k, v] of Object.entries(expiry)) {
				if (!k.startsWith("preferences.strategy.")) filtered[k] = v;
			}
			return filtered;
		};
		const requests = readContext<TutorReceipt[]>(db, RECEIPTS + chatId, []);
		return {
			rules: {
				...rules,
				excluded: redactKeyArray(rules.excluded),
				expiry: redactExpiry(rules.expiry),
			},
			session: redactKeyArray(session),
			protected: hidden,
			fields: redactList(hidden ? fields.filter((f) => !f.key.startsWith("preferences.strategy.")) : fields),
			preview: redactList(prepared.fields),
			requests: requests.map((r) => ({ ...r, fields: redactList(r.fields) })),
		};
	});
}

export function changeTutorContext(raw: unknown) {
	requireValue(raw && typeof raw === "object" && !Array.isArray(raw));
	const data = raw as Record<string, unknown>;
	const { action, chatId, key, excluded, id } = data;
	return withAppTransaction((db) => {
		const rules = readRules(db);
		const profile = readPersonalProfile(db);
		if ("baseline" in data)
			requireValue(data.baseline === profile.updatedAt, "Your profile changed. Refresh before continuing.");
		if (action === "exclude") {
			requireValue(
				typeof key === "string" &&
					typeof excluded === "boolean" &&
					(chatId === undefined || (typeof chatId === "string" && chatId.length > 0)),
			);
			const chat = chatId ? getChat(chatId) : undefined;
			const keys = new Set(chat ? chat.learningContext?.contextExclusions : rules.excluded);
			const fields = chatId ? sessionTutorContext(chatId).fields : profileFields(profile);
			requireValue(
				Object.hasOwn(contextGroups, key) ||
					fields.some((f) => f.key === key) ||
					keys.has(key) ||
					(typeof data.sourceChatId === "string" &&
						sessionTutorContext(data.sourceChatId).fields.some((f) => f.key === key)),
			);
			if (excluded) keys.add(key);
			else keys.delete(key);
			if (chat) {
				stores.chatStore.saveLearningContext!(chat.id, { ...chat.learningContext, contextExclusions: [...keys] });
				emitAppDbEvent("learner-memory-changed", { chatId: chat.id });
				return;
			}
			rules.excluded = [...keys];
		} else if (action === "share" || action === "manualOnly") {
			requireValue(typeof data.enabled === "boolean");
			rules[action] = data.enabled;
		} else if (action === "restore") {
			const change = readContext<ProfileChange[]>(db, HISTORY, []).find((c) => c.id === id);
			requireValue(change, "This version is no longer available.");
			const parsed = parsePersonalProfileBody(change.before);
			requireValue(parsed.ok);
			writePersonalProfile(db, parsed.profile, "Restored version before " + change.at);
			rules.expiry = change.expiry;
		} else if (action === "accept" || action === "reject") {
			const proposal = profileOverview().proposals.find((p) => p.id === id);
			requireValue(proposal, "Suggestion unavailable or already reviewed.");
			requireValue(!data.at || proposal.at === data.at, "Suggestion changed. Refresh before confirming.");
			let scope = proposal.subject || "General";
			if (action === "accept") {
				requireValue(
					typeof data.value === "string" && data.value.trim() && data.value.length <= 2000,
					"Enter a short, concrete suggestion.",
				);
				const value = data.value.trim();
				const until = data.until ?? "";
				requireValue(
					typeof until === "string" &&
						(!until || (Number.isFinite(Date.parse(until)) && Date.parse(until) > Date.now())),
					"Choose a future expiry date.",
				);
				if (data.target === "preference") {
					const subject = profile.subjects.find((s) => s.id === data.subjectId);
					requireValue(!data.subjectId || subject, "Subject no longer available.");
					const field = subject ? "subjects." + subject.id + ".instructions" : "preferences.freeformNotes";
					if (subject) subject.instructions = value;
					else profile.preferences.freeformNotes = value;
					scope = subject?.name ?? "General";
					const parsed = parsePersonalProfileBody(profile);
					requireValue(parsed.ok, "Check the length of your suggestion.");
					writePersonalProfile(db, parsed.profile, "Accepted tutor suggestion · " + scope);
					if (until) rules.expiry[field] = new Date(until).toISOString();
					else delete rules.expiry[field];
				} else if (data.target === "strategy") {
					requireValue(
						data.scopeKind === undefined || data.scopeKind === "all" || data.scopeKind === "subjects",
						"Invalid strategy scope.",
					);
					const hasAlnum = (s: string) => /[\p{L}\p{N}]/u.test(s);
					const subjectsProvided = data.subjects !== undefined;
					if (subjectsProvided) {
						requireValue(Array.isArray(data.subjects), "Strategy subjects must be a list.");
					}
					const rawSubjects = subjectsProvided
						? (data.subjects as unknown[])
								.filter((s): s is string => typeof s === "string" && s.trim().length > 0 && hasAlnum(s.trim()))
								.map((s) => s.trim())
						: data.scopeKind === undefined && proposal.subject && hasAlnum(proposal.subject)
							? [proposal.subject.trim()]
							: [];
					const scopeKind =
						data.scopeKind ?? (subjectsProvided || Boolean(proposal.subject) ? "subjects" : "all");
					if (scopeKind === "subjects") {
						requireValue(rawSubjects.length > 0, "Enter at least one valid subject for subject scope.");
					}
					const taskType = typeof data.taskType === "string" && data.taskType.trim() ? data.taskType.trim() : undefined;
					const nowIso = new Date().toISOString();
					const stratId = `strat_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
					const existingStrategies = profile.preferences.strategies ?? [];
					profile.preferences.strategies = [
						...existingStrategies,
						{
							id: stratId,
							description: value,
							scopeKind,
							subjects: scopeKind === "subjects" ? rawSubjects : [],
							...(taskType ? { taskType } : {}),
							active: true,
							origin: "tutor",
							sourceObservationId: proposal.id,
							usageCount: 0,
							subjectiveRating: "unrated",
							createdAt: nowIso,
							updatedAt: nowIso,
						},
					];
					scope = scopeKind === "subjects" ? rawSubjects.join(", ") : "All subjects";
					const parsed = parsePersonalProfileBody(profile);
					requireValue(parsed.ok, parsed.ok ? "" : parsed.error);
					writePersonalProfile(db, parsed.profile, "Accepted tutor strategy · " + scope);
					const field = "preferences.strategy." + stratId;
					if (until) rules.expiry[field] = new Date(until).toISOString();
					else delete rules.expiry[field];
				} else {
					requireValue(data.target === "note");
					try {
						updateObservation(proposal.id, {
							statement: value,
							confirm: true,
							expiresAt: until ? new Date(until).toISOString() : undefined,
						});
					} catch {
						throw new ContextError("Use a concrete study observation.");
					}
				}
			}
			if (action === "reject" || data.target === "preference" || data.target === "strategy") {
				updateObservation(proposal.id, { archive: true });
			}
			const decisions = readContext<Decision[]>(db, PROPOSALS, []);
			decisions.unshift({ id: proposal.id, action, scope, statement: proposal.value, at: new Date().toISOString() });
			writeContext(db, PROPOSALS, decisions);
		} else throw new ContextError("Unknown action.");
		writeContext(db, RULES, rules);
	});
}
