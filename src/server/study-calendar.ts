/**
 * Study calendar persistence (Module 4). One global record per profile — the
 * calendar plans all subjects in one shared day, so availability, per-date
 * minutes, subject choices and checkmarks are not tied to one goal. Exam dates
 * stay on each goal. Stored in SQLite (kv_state "study_calendar").
 */

import {
	defaultStudyCalendar,
	keepServerOwned,
	mergeBrowserStudyCalendar,
	parseStudyCalendarSettings,
	type StudyCalendarSettings,
} from "../core/goals/study-calendar.ts";
import {
	LINK_RECHECK_DAYS, SNAPSHOT_DAYS_AHEAD, assessChatSession, assessMockExam, isCalendarDate, mergePlanSnapshot,
	parsePlannedSlot, pruneLinks, type CalendarSessionLink, type PlannedSlot,
} from "../core/goals/adaptive-schedule.ts";
import type { CalendarTaskKind, CalendarTaskMode } from "../core/goals/study-planner.ts";
import { nodeMasteryStatus } from "../core/goals/dag.ts";
import type { MasteryStatus } from "../core/contracts/learner.ts";
import { enqueueStudyCalendarWork } from "../store/sqlite/study-calendar.ts";
import { emitAppDbEvent } from "../store/sqlite/db.ts";
import { getLearnerMemorySnapshot } from "./learner-memory.ts";
import { stores } from "./stores.ts";

export type StudyCalendarView = { settings: StudyCalendarSettings; stored: boolean };

/** The stored calendar, or the defaults with `stored: false` before the first save. */
export function readStudyCalendar(): StudyCalendarView {
	const stored = stores.studyCalendarStore.readCalendar();
	return stored ? { settings: stored, stored: true } : { settings: defaultStudyCalendar(), stored: false };
}

export type StudyCalendarWrite =
	| { ok: true; settings: StudyCalendarSettings }
	| { ok: false; status: 400 | 409; error: string; settings?: StudyCalendarSettings };

/**
 * Validates and saves a whole record.
 *
 * - `source: "browser"` merges data that so far lived only in a browser
 *   (mergeBrowserStudyCalendar): taken whole on first save, otherwise added
 *   to what the server has without losing either side.
 * - Otherwise the write replaces the record. With `expectedUpdatedAt`, the
 *   write is refused (409, with the current record) when someone else saved
 *   in between, so two open tabs never overwrite each other silently.
 */
export function writeStudyCalendar(raw: unknown, opts: { source?: "browser"; expectedUpdatedAt?: string | null } = {}):
	Promise<StudyCalendarWrite> {
	const parsed = parseStudyCalendarSettings(raw);
	if (!parsed.ok) return Promise.resolve({ ok: false, status: 400, error: parsed.error });
	return enqueueStudyCalendarWork(() => {
		const stored = stores.studyCalendarStore.readCalendar();
		const now = nextStamp(stored);
		let next: StudyCalendarSettings;
		if (opts.source === "browser") {
			next = mergeBrowserStudyCalendar(stored, parsed.settings, now);
		} else {
			if (opts.expectedUpdatedAt !== undefined && (stored?.updatedAt ?? null) !== opts.expectedUpdatedAt) {
				return { ok: false, status: 409, error: "The calendar changed in another window. Showing the latest version.",
					...(stored ? { settings: stored } : {}) };
			}
			// Session links and the plan history are written by the server only: a browser copy never removes them.
			next = keepServerOwned({ ...parsed.settings, updatedAt: now,
				...(stored?.migratedFromBrowserAt ? { migratedFromBrowserAt: stored.migratedFromBrowserAt } : {}) }, stored);
		}
		stores.studyCalendarStore.writeCalendar(next);
		return { ok: true, settings: next };
	});
}

/** A stamp strictly later than the stored one, so conditional writes always see a change. */
function nextStamp(stored: StudyCalendarSettings | null) {
	const now = Date.now();
	const last = stored ? Date.parse(stored.updatedAt) : 0;
	return new Date(Math.max(now, last + 1)).toISOString();
}

// ─── Module 5: adaptive scheduling ───────────────────────────────────────────

/** The calendar task a session is launched for, as the browser sends it. */
export type CalendarTaskRef = {
	id: string; date: string; minutes: number; subject: string; title: string;
	mode?: CalendarTaskMode; kind?: CalendarTaskKind; status?: MasteryStatus;
};

const TASK_STATUSES: readonly MasteryStatus[] = ["untested", "watchpoint", "with_hints", "provisional_independent", "consolidated"];
const TASK_KINDS: readonly CalendarTaskKind[] = ["follow_up", "final_review", "mock_exam"];

/** Shape-checks an untrusted calendar task reference. Undefined when absent or unusable (the launch still goes ahead). */
export function parseCalendarTaskRef(raw: unknown): CalendarTaskRef | undefined {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
	const r = raw as Record<string, unknown>;
	if (typeof r.id !== "string" || !r.id || r.id.length > 2000 || !isCalendarDate(r.date)) return undefined;
	const minutes = typeof r.minutes === "number" && Number.isInteger(r.minutes) && r.minutes >= 0 && r.minutes <= 1440 ? r.minutes : 0;
	const text = (v: unknown) => typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, 300) : "";
	return { id: r.id, date: r.date, minutes, subject: text(r.subject), title: text(r.title),
		...(TASK_KINDS.includes(r.kind as CalendarTaskKind) ? { kind: r.kind as CalendarTaskKind } : {}),
		...(TASK_STATUSES.includes(r.status as MasteryStatus) ? { status: r.status as MasteryStatus } : {}) };
}

/** The real session started for a calendar task. */
export type CalendarLaunch = {
	kind: "chat" | "exam_sim"; id: string; planId?: string; goalId: string; nodeId?: string; mode: CalendarTaskMode;
};

/**
 * Links a calendar task to the session launched for it. Its evidence then completes the task (see
 * syncStudyCalendarEvidence). Relaunching a task links the newest session. Does not change `updatedAt`:
 * the learner's own edits in an open window are not refused because a session was started.
 */
export function recordCalendarLaunch(ref: CalendarTaskRef, launch: CalendarLaunch, now = new Date()): Promise<CalendarSessionLink> {
	return enqueueStudyCalendarWork(() => {
		const stored = stores.studyCalendarStore.readCalendar() ?? defaultStudyCalendar();
		const link: CalendarSessionLink = {
			kind: launch.kind, id: launch.id, ...(launch.planId ? { planId: launch.planId } : {}), goalId: launch.goalId,
			...(launch.nodeId ? { nodeId: launch.nodeId } : {}), mode: launch.mode, ...(ref.kind ? { taskKind: ref.kind } : {}),
			date: ref.date, launchedAt: now.toISOString(), minutes: ref.minutes, subject: ref.subject, title: ref.title,
			...(ref.status ? { status: ref.status } : {}), outcome: "started",
		};
		const { [ref.id]: _previous, ...others } = stored.links ?? {};
		stores.studyCalendarStore.writeCalendar({ ...stored, links: pruneLinks({ ...others, [ref.id]: link }) });
		emitAppDbEvent("goals-changed", { goalId: launch.goalId });
		return link;
	});
}

const DAY_MS = 86_400_000;
const serverDay = (now: Date, offset = 0) => new Date(now.getTime() + offset * DAY_MS).toISOString().slice(0, 10);

export type PlanSnapshotWrite = { ok: true; settings: StudyCalendarSettings } | { ok: false; status: 400; error: string };

/**
 * Records what the browser plans for today and the next days (SNAPSHOT_DAYS_AHEAD). `today` is the
 * learner's local date and must be within a day of the server's. Past dates are never rewritten.
 */
export function recordPlanSnapshot(raw: unknown, now = new Date()): Promise<PlanSnapshotWrite> {
	const body = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : {};
	const { today, days } = body;
	if (!isCalendarDate(today) || today < serverDay(now, -1) || today > serverDay(now, 1)) {
		return Promise.resolve({ ok: false, status: 400, error: "today must be the current date as YYYY-MM-DD" });
	}
	if (!days || typeof days !== "object" || Array.isArray(days)) return Promise.resolve({ ok: false, status: 400, error: "days must map dates to planned sessions" });
	const last = new Date(Date.parse(today + "T12:00:00Z") + SNAPSHOT_DAYS_AHEAD * DAY_MS).toISOString().slice(0, 10);
	const planned: Record<string, PlannedSlot[]> = {};
	for (const [date, slots] of Object.entries(days)) {
		if (!isCalendarDate(date) || date < today || date >= last || !Array.isArray(slots) || slots.length > 30) {
			return Promise.resolve({ ok: false, status: 400, error: `days.${date} must be a date from today on with at most 30 sessions` });
		}
		const parsed = slots.map(parsePlannedSlot);
		if (parsed.some(slot => !slot)) return Promise.resolve({ ok: false, status: 400, error: `days.${date} has an invalid planned session` });
		planned[date] = parsed as PlannedSlot[];
	}
	return enqueueStudyCalendarWork(() => {
		const stored = stores.studyCalendarStore.readCalendar() ?? defaultStudyCalendar();
		const keep = (slot: PlannedSlot) => Object.hasOwn(stored.done, slot.id) || !!stored.links?.[slot.id];
		const history = mergePlanSnapshot(stored.history ?? {}, today, planned, keep);
		if (JSON.stringify(history) === JSON.stringify(stored.history ?? {})) return { ok: true as const, settings: stored };
		const { history: _h, ...rest } = stored;
		const next = { ...rest, ...(Object.keys(history).length ? { history } : {}) };
		stores.studyCalendarStore.writeCalendar(next);
		return { ok: true as const, settings: next };
	});
}

/**
 * Re-judges recent calendar links from the evidence of their sessions: chat existence and messages, reads
 * of the planned sources, the evidence recorded in the chat since launch, new watchpoints and the topic's
 * mastery now versus at launch; for mock exams the grading and the results saved to memory. Links older
 * than LINK_RECHECK_DAYS keep their last outcome. Returns the settings, written only when something changed.
 */
export function syncStudyCalendarEvidence(now = new Date()): Promise<StudyCalendarSettings | null> {
	return enqueueStudyCalendarWork(() => {
		const stored = stores.studyCalendarStore.readCalendar();
		if (!stored?.links) return stored;
		const cutoff = now.getTime() - LINK_RECHECK_DAYS * DAY_MS;
		// Sessions keep changing while the learner continues them, and mock exam results may be saved later.
		const recheck = Object.entries(stored.links).filter(([, l]) => Date.parse(l.launchedAt) >= cutoff);
		if (!recheck.length) return stored;
		const memory = getLearnerMemorySnapshot(now);
		const stateMap = new Map(memory.competencies.map(c => [c.id, c.state]));
		const canonical = new Map(Object.entries(memory.canonicalCompetencyIds ?? {}));
		const resolve = (id: string) => canonical.get(id) ?? id;
		const goals = new Map<string, ReturnType<typeof stores.goalsStore.getGoal>>();
		const goal = (id: string) => { if (!goals.has(id)) goals.set(id, stores.goalsStore.getGoal(id)); return goals.get(id) ?? null; };
		const links = { ...stored.links };
		let changed = false;
		for (const [taskId, link] of recheck) {
			const at = Date.parse(link.launchedAt);
			let next: CalendarSessionLink;
			if (link.kind === "exam_sim") {
				const verdict = assessMockExam(stores.examSimStore.getSimulation(link.id));
				const { missedExamTasks: _m, activityDone: _a, easy: _e, ...rest } = link;
				next = { ...rest, outcome: verdict.outcome, summary: verdict.summary, ...(verdict.activityDone ? { activityDone: true } : {}),
					...(verdict.missedExamTasks ? { missedExamTasks: verdict.missedExamTasks } : {}) };
			} else {
				const chat = stores.chatStore.getChat(link.id);
				const node = link.nodeId ? goal(link.goalId)?.nodes.find(n => n.id === link.nodeId) : undefined;
				const competencies = new Set((node?.competencyIds ?? []).map(resolve));
				const plan = chat?.learningContext?.plannedSession;
				// Only this session's evidence, and only weak points opened from it (not from a later mock exam or another chat).
				const own = memory.evidence.filter(e => e.chatId === link.id && Date.parse(e.at) >= at);
				const ownIds = new Set(own.map(e => e.id));
				const foreign = memory.evidence.some(e => e.chatId !== link.id && Date.parse(e.at) >= at && e.competencyIds.some(id => competencies.has(resolve(id))));
				const verdict = assessChatSession({
					mode: link.mode,
					chat: { exists: !!chat, messageCount: chat?.messages.filter(m => m.role === "user").length ?? 0 },
					...(plan && (!link.planId || plan.id === link.planId) && plan.readStatus ? { readStatus: plan.readStatus } : {}),
					evidence: own.map(e => ({ ...e, competencyIds: e.competencyIds.map(resolve) })),
					targetCompetencyIds: [...competencies],
					newWatchpoints: memory.watchpoints.filter(w => w.status === "active" && w.evidenceIds.some(id => ownIds.has(id)) &&
						w.competencyIds.some(id => competencies.has(resolve(id)))).length,
					...(link.status ? { statusBefore: link.status } : {}),
					// A mastery drop is this session's only while no other evidence on the topic came after its launch.
					...(node && !foreign ? { statusAfter: nodeMasteryStatus(node, stateMap, canonical).status } : {}),
				});
				const { activityDone: _a, easy: _e, ...rest } = link;
				next = { ...rest, outcome: verdict.outcome, summary: verdict.summary, ...(verdict.easy ? { easy: true } : {}),
					...(verdict.activityDone ? { activityDone: true } : {}) };
			}
			if (sameLink(next, link)) continue;
			links[taskId] = { ...next, checkedAt: now.toISOString() };
			changed = true;
		}
		if (!changed) return stored;
		const updated = { ...stored, links };
		stores.studyCalendarStore.writeCalendar(updated);
		return updated;
	});
}

/** Same judgement, ignoring when it was checked and key order. */
function sameLink(a: CalendarSessionLink, b: CalendarSessionLink) {
	const canon = (l: CalendarSessionLink) => JSON.stringify(Object.entries({ ...l, checkedAt: undefined })
		.filter(([, v]) => v !== undefined).sort(([x], [y]) => x.localeCompare(y)));
	return canon(a) === canon(b);
}
