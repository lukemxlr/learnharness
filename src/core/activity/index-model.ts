/**
 * M2 Activity Index & Two-Track Insights Computation (Zone-3 pure, browser-safe).
 *
 * - 15-minute idle-gap segmentation for realistic focused study minutes.
 * - O(1) incremental session watermark replacement with exact full-rebuild parity.
 * - Classic 7-weekday (Mon–Sun) calendar heatmap buckets.
 * - Explicit Two-Track separation: Track A (Effort / Focus Time) vs. Track B (Verified Mastery Progress).
 * - Zero streak / guilt metrics.
 */

import type {
	ActivityDayBucket,
	ActivityIndex,
	ActivityInsightsPayload,
	ActivityMasteryPoint,
	ActivitySessionWatermark,
	ExamActivityWatermark,
	WeeklyEffortBucket,
} from "../contracts/activity.ts";
import type { ChatRecord } from "../contracts/chat.ts";
import type { MockExamSimulation } from "../contracts/exam-sim.ts";
import type { CompetencyRecord, EvidenceEntry, LearnerMemorySettings, Watchpoint } from "../contracts/learner.ts";
import { effectiveAssessmentOf, isEvidenceExcluded } from "../contracts/learner.ts";
import { deriveAllCompetencyStates } from "../learner/status.ts";

export const ACTIVITY_CALCULATION_VERSION = 4;
const IDLE_GAP_MS = 15 * 60 * 1000;

/** Format a local calendar date key `YYYY-MM-DD` so heatmap & time-of-day match the learner's timezone. */
export function toDateKey(input: Date | number | string): string {
	const d = input instanceof Date ? input : new Date(input);
	if (!Number.isFinite(d.getTime())) return "1970-01-01";
	const year = d.getFullYear();
	const month = String(d.getMonth() + 1).padStart(2, "0");
	const day = String(d.getDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

function formatUtcDateKey(d: Date): string {
	const year = d.getUTCFullYear();
	const month = String(d.getUTCMonth() + 1).padStart(2, "0");
	const day = String(d.getUTCDate()).padStart(2, "0");
	return `${year}-${month}-${day}`;
}

function shiftDateKey(dateKey: string, deltaDays: number): string {
	const d = new Date(`${dateKey}T12:00:00Z`);
	d.setUTCDate(d.getUTCDate() + deltaDays);
	return formatUtcDateKey(d);
}

/** Mon = 0 .. Sun = 6 */
export function weekdayIndexMon0(dateKey: string): number {
	const d = new Date(`${dateKey}T12:00:00Z`);
	const jsDay = d.getUTCDay(); // 0=Sun..6=Sat
	return (jsDay + 6) % 7;
}

export function weekStartMon(dateKey: string): string {
	const offset = weekdayIndexMon0(dateKey);
	return shiftDateKey(dateKey, -offset);
}

export function createEmptyActivityIndex(nowIso = new Date().toISOString()): ActivityIndex {
	return {
		version: 1,
		calculationVersion: ACTIVITY_CALCULATION_VERSION,
		rebuiltAt: nowIso,
		updatedAt: nowIso,
		sessionWatermarks: {},
		examSimWatermarks: {},
		days: {},
		weekdayMinutes: [0, 0, 0, 0, 0, 0, 0],
		hourMinutes: Array.from({ length: 24 }, () => 0),
	};
}

function emptyDayBucket(date: string): ActivityDayBucket {
	return {
		date,
		focusedMinutes: 0,
		turns: 0,
		practiceSolved: 0,
		practiceAttempts: 0,
		flashcardReviews: 0,
		examSimMinutes: 0,
		bySubjectMinutes: {},
		sessionIds: [],
	};
}

/** Extract deterministic per-day activity contribution from one ChatRecord using 15-minute idle gaps. */
export function extractChatActivityWatermark(chat: ChatRecord): ActivitySessionWatermark {
	const subject = chat.learningContext?.subject?.trim() || "General";
	const events: Array<{ ts: number; kind: "turn" | "practice_attempt" | "practice_solved" }> = [];

	// Pair within the issuing assistant batch. A replay cannot spend the same receipt twice.
	const pending = new Map<string, { ts: number; kind: "practice_attempt" | "practice_solved" }>();
	const confirmed = new Set<string>();
	let userMessageTurns = 0;
	for (const msg of chat.messages) {
		const rawTs = (msg as { timestamp?: unknown }).timestamp;
		const ts = typeof rawTs === "number" && Number.isFinite(rawTs) ? rawTs : Date.parse(chat.updatedAt);
		if (!Number.isFinite(ts)) continue;
		if (msg.role === "user") {
			pending.clear();
			events.push({ ts, kind: "turn" });
			userMessageTurns++;
		} else if (msg.role === "assistant") {
			pending.clear();
			if (msg.stopReason === "aborted" || msg.stopReason === "error" || !Array.isArray(msg.content)) continue;
			for (const call of msg.content) {
				if (call?.type !== "toolCall" || call.name !== "conclude" || call.arguments?.outcome === "dismissed") continue;
				const kind = call.arguments?.outcome === "solved" ? "practice_solved" : "practice_attempt";
				if (call.id) pending.set(call.id, { ts, kind });
				// Legacy transcripts recorded just the outcome, without call IDs or stop reasons.
				else if (!msg.stopReason) events.push({ ts, kind });
			}
		} else if (msg.role === "toolResult") {
			const event = pending.get(msg.toolCallId);
			pending.delete(msg.toolCallId);
			if (!event || msg.isError || msg.toolName !== "conclude" || confirmed.has(msg.toolCallId)) continue;
			confirmed.add(msg.toolCallId);
			events.push(event);
		} else if (msg.role === "custom" && msg.customType === "problem-dismissed") {
			pending.clear();
		}
	}

	// Only fall back to chat.turns when no user messages carried timestamps (prevents double-counting turns).
	if (userMessageTurns === 0) {
		for (const turn of chat.turns ?? []) {
			const ts = Date.parse(turn.at);
			if (Number.isFinite(ts)) events.push({ ts, kind: "turn" });
		}
	}

	// Sort chronologically and segment into 15-minute bursts per local day
	events.sort((a, b) => a.ts - b.ts);
	const dayContributions: ActivitySessionWatermark["dayContributions"] = {};

	const ensureDay = (dateKey: string) =>
		(dayContributions[dateKey] ??= {
			focusedMinutes: 0,
			turns: 0,
			practiceSolved: 0,
			practiceAttempts: 0,
			hours: {},
		});

	// Count turns & practice outcomes
	const timestamps: number[] = [];
	for (const ev of events) {
		const day = ensureDay(toDateKey(ev.ts));
		if (ev.kind === "turn") day.turns++;
		else if (ev.kind === "practice_solved") {
			day.practiceAttempts++;
			day.practiceSolved++;
		} else if (ev.kind === "practice_attempt") {
			day.practiceAttempts++;
		}
		timestamps.push(ev.ts);
	}

	// Segment bursts by 15-minute idle gap
	if (timestamps.length > 0) {
		let burstStart = timestamps[0]!;
		let burstEnd = timestamps[0]!;
		const flushBurst = (start: number, end: number) => {
			const spanMinutes = Math.max(0, (end - start) / 60_000);
			// Each active burst gets a realistic 2-minute reading/thinking pad
			const minutes = Math.max(2, Math.round(spanMinutes + 2));
			// Round once, then assign each elapsed minute by its midpoint. Walking
			// real time handles both skipped and repeated local hours on DST days.
			for (let i = 0; i < minutes; i++) {
				const midpoint = new Date(start + (i + 0.5) * 60_000);
				const day = ensureDay(toDateKey(midpoint));
				const hour = midpoint.getHours();
				day.focusedMinutes++;
				day.hours[hour] = (day.hours[hour] ?? 0) + 1;
			}
		};
		for (let i = 1; i < timestamps.length; i++) {
			const ts = timestamps[i]!;
			if (ts - burstEnd <= IDLE_GAP_MS) {
				burstEnd = ts;
			} else {
				flushBurst(burstStart, burstEnd);
				burstStart = ts;
				burstEnd = ts;
			}
		}
		flushBurst(burstStart, burstEnd);
	}

	return {
		updatedAt: chat.updatedAt,
		messageCount: chat.messages.length,
		subject,
		dayContributions,
	};
}

// Round once per day. Partition that estimate without charging another minute
// for each change of hour or subject. Legacy counts have no known hour.
function cardActivity(index: ActivityIndex, day: string, count: number) {
	const groups = index.flashcardsWatermark?.groups?.[day] ?? [{ subject: "Flashcards", hour: -1, count }];
	const total = Math.max(1, Math.round(count * 0.4));
	let seen = 0;
	let allocated = 0;
	return groups.map(group => {
		seen += group.count;
		const next = Math.round(total * seen / count);
		const minutes = next - allocated;
		allocated = next;
		return { ...group, minutes };
	});
}

/** Recompute aggregates (`days`, `weekdayMinutes`, `hourMinutes`) cleanly from stored watermarks. */
export function recomputeAggregatesFromWatermarks(index: ActivityIndex, nowIso = new Date().toISOString()): ActivityIndex {
	const days: Record<string, ActivityDayBucket> = {};
	const weekdayMinutes: [number, number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0, 0];
	const hourMinutes = Array.from({ length: 24 }, () => 0);

	const getDay = (dateKey: string) => (days[dateKey] ??= emptyDayBucket(dateKey));

	for (const [chatId, wm] of Object.entries(index.sessionWatermarks)) {
		for (const [dateKey, contrib] of Object.entries(wm.dayContributions)) {
			const bucket = getDay(dateKey);
			bucket.focusedMinutes += contrib.focusedMinutes;
			bucket.turns += contrib.turns;
			bucket.practiceSolved += contrib.practiceSolved;
			bucket.practiceAttempts += contrib.practiceAttempts;
			bucket.bySubjectMinutes[wm.subject] = (bucket.bySubjectMinutes[wm.subject] ?? 0) + contrib.focusedMinutes;
			if (!bucket.sessionIds.includes(chatId)) bucket.sessionIds.push(chatId);
			weekdayMinutes[weekdayIndexMon0(dateKey)]! += contrib.focusedMinutes;
			for (const [h, mins] of Object.entries(contrib.hours)) {
				const idx = Number(h);
				if (idx >= 0 && idx < 24) hourMinutes[idx]! += mins;
			}
		}
	}

	for (const [simId, simWm] of Object.entries(index.examSimWatermarks)) {
		if (simWm.minutes <= 0) continue;
		addExamMinutes(getDay(simWm.date), weekdayMinutes, hourMinutes, simId, simWm, simWm.minutes);
	}
	// SQLite lists by last edit, while incremental entries arrive in save order.
	for (const day of Object.values(days)) day.examSimIds?.sort();

	if (index.flashcardsWatermark?.byDay) {
		for (const [dateKey, count] of Object.entries(index.flashcardsWatermark.byDay)) {
			if (count <= 0) continue;
			const bucket = getDay(dateKey);
			bucket.flashcardReviews += count;
			// Estimate ~0.4 focused minutes per flashcard review (min 1m if any reviewed)
			for (const { subject, hour, minutes } of cardActivity(index, dateKey, count)) {
				bucket.focusedMinutes += minutes;
				bucket.bySubjectMinutes[subject] = (bucket.bySubjectMinutes[subject] ?? 0) + minutes;
				weekdayMinutes[weekdayIndexMon0(dateKey)]! += minutes;
				if (hour >= 0) hourMinutes[hour]! += minutes;
			}
		}
	}

	return {
		...index,
		updatedAt: nowIso,
		days,
		weekdayMinutes,
		hourMinutes,
	};
}

/** O(1) incremental update for a single chat session (identical result to full rebuild). */
export function applyChatToActivityIndex(
	current: ActivityIndex,
	chat: ChatRecord,
	nowIso = new Date().toISOString(),
): ActivityIndex {
	const next: ActivityIndex = {
		...current,
		sessionWatermarks: {
			...current.sessionWatermarks,
			[chat.id]: extractChatActivityWatermark(chat),
		},
	};
	return recomputeAggregatesFromWatermarks(next, nowIso);
}

/** Remove a deleted chat session from the activity index incrementally. */
export function removeChatFromActivityIndex(
	current: ActivityIndex,
	chatId: string,
	nowIso = new Date().toISOString(),
): ActivityIndex {
	if (!(chatId in current.sessionWatermarks)) return current;
	const { [chatId]: _drop, ...rest } = current.sessionWatermarks;
	return recomputeAggregatesFromWatermarks({ ...current, sessionWatermarks: rest }, nowIso);
}

/** Canonical practice-exam focused minutes used identically by incremental updates and full rebuilds. */
export function computeExamSimActivityMinutes(sim: MockExamSimulation): number {
	const elapsedMins = Math.round((sim.elapsedSeconds ?? 0) / 60);
	if (elapsedMins > 0) return elapsedMins;
	if (sim.status === "submitted" || sim.status === "graded") {
		return Math.max(1, Math.min(sim.durationMinutes ?? 15, 20));
	}
	return 0;
}

function examActivityHour(entry: ExamActivityWatermark) {
	return new Date("activityAt" in entry ? entry.activityAt : entry.updatedAt).getHours();
}

// Exams store elapsed time, not a timeline. Anchor the estimate at submission
// or, for drafts and older records without a submission, at the stable start.
function examActivityWatermark(sim: MockExamSimulation): ExamActivityWatermark | null {
	const minutes = computeExamSimActivityMinutes(sim);
	if (minutes <= 0) return null;
	const activityAt = sim.submittedAt ?? sim.startedAt ?? sim.createdAt;
	return { activityAt, date: toDateKey(activityAt), minutes, subject: sim.subject || "Exam Practice" };
}

function addExamMinutes(
	day: ActivityDayBucket, weekdays: number[], hours: number[],
	id: string, entry: ExamActivityWatermark, minutes: number,
) {
	day.focusedMinutes += minutes;
	day.examSimMinutes += minutes;
	day.bySubjectMinutes[entry.subject] = (day.bySubjectMinutes[entry.subject] ?? 0) + minutes;
	const ids = (day.examSimIds ??= []);
	if (!ids.includes(id)) ids.push(id);
	weekdays[weekdayIndexMon0(entry.date)]! += minutes;
	const hour = examActivityHour(entry);
	if (Number.isFinite(hour)) hours[hour]! += minutes;
}

/** Replace a single exam contribution using the same calculation as a full rebuild. */
export function applyExamSimToActivityIndex(
	current: ActivityIndex,
	sim: MockExamSimulation,
	nowIso = new Date().toISOString(),
): ActivityIndex {
	const entry = examActivityWatermark(sim);
	const nextWatermarks = { ...current.examSimWatermarks };
	if (entry) nextWatermarks[sim.id] = entry;
	else delete nextWatermarks[sim.id];
	const previous = current.examSimWatermarks[sim.id];
	if (!entry || (previous && (previous.date !== entry.date || previous.subject !== entry.subject ||
		examActivityHour(previous) !== examActivityHour(entry)))) {
		// Submission can move the contribution to a different day or hour.
		return recomputeAggregatesFromWatermarks({ ...current, examSimWatermarks: nextWatermarks }, nowIso);
	}

	// Autosaves only change elapsed minutes. Copy the touched bucket without
	// walking the session watermarks or mutating the caller's snapshot.
	const prior = current.days[entry.date] ?? emptyDayBucket(entry.date);
	const day = { ...prior, bySubjectMinutes: { ...prior.bySubjectMinutes }, examSimIds: [...(prior.examSimIds ?? [])] };
	const weekdayMinutes: ActivityIndex["weekdayMinutes"] = [...current.weekdayMinutes];
	const hourMinutes = [...current.hourMinutes];
	addExamMinutes(day, weekdayMinutes, hourMinutes, sim.id, entry, entry.minutes - (previous?.minutes ?? 0));
	day.examSimIds.sort();
	return {
		...current, updatedAt: nowIso, examSimWatermarks: nextWatermarks,
		days: { ...current.days, [entry.date]: day }, weekdayMinutes, hourMinutes,
	};
}

/** Incremental removal when a practice exam simulation is deleted. */
export function removeExamSimFromActivityIndex(
	current: ActivityIndex,
	simId: string,
	nowIso = new Date().toISOString(),
): ActivityIndex {
	if (!(simId in current.examSimWatermarks)) return current;
	const { [simId]: _drop, ...rest } = current.examSimWatermarks;
	return recomputeAggregatesFromWatermarks({ ...current, examSimWatermarks: rest }, nowIso);
}

/** Full rebuild over all chats, mock exams, and optional flashcards review counts by day. */
export function rebuildActivityIndex(params: {
	chats: readonly ChatRecord[];
	examSims?: readonly MockExamSimulation[];
	flashcardsWatermark?: ActivityIndex["flashcardsWatermark"];
	nowIso?: string;
}): ActivityIndex {
	const nowIso = params.nowIso ?? new Date().toISOString();
	const base = createEmptyActivityIndex(nowIso);
	for (const chat of params.chats) {
		base.sessionWatermarks[chat.id] = extractChatActivityWatermark(chat);
	}
	for (const sim of params.examSims ?? []) {
		const entry = examActivityWatermark(sim);
		if (entry) base.examSimWatermarks[sim.id] = entry;
	}
	if (params.flashcardsWatermark) {
		base.flashcardsWatermark = params.flashcardsWatermark;
	}
	return recomputeAggregatesFromWatermarks(base, nowIso);
}

/** Project historical watchpoints as of a checkpoint timestamp for accurate Track B trends. */
function projectWatchpointsAt(watchpoints: readonly Watchpoint[], pointMs: number): Watchpoint[] {
	const out: Watchpoint[] = [];
	for (const wp of watchpoints) {
		const createdMs = Date.parse(wp.createdAt);
		if (Number.isFinite(createdMs) && createdMs > pointMs) continue;
		if (wp.status === "dismissed") continue;
		if (wp.status === "resolved") {
			const resolvedMs = wp.resolvedAt ? Date.parse(wp.resolvedAt) : NaN;
			if (Number.isFinite(resolvedMs) && resolvedMs > pointMs) {
				out.push({ ...wp, status: "active" });
			} else {
				out.push(wp);
			}
		} else {
			out.push(wp);
		}
	}
	return out;
}

interface EffortInput {
	index: ActivityIndex;
	evidence: readonly EvidenceEntry[];
	competencies: readonly CompetencyRecord[];
	rangeDays?: number;
	subjectFilter?: string | null;
	now?: Date;
}

export function projectActivityEffort(params: EffortInput) {
	const now = params.now ?? new Date();
	const rangeDays = Math.max(7, Math.min(365, params.rangeDays ?? 84));
	const subjectFilter = params.subjectFilter?.trim() || null;
	const subjectFilterLower = subjectFilter ? subjectFilter.toLowerCase() : null;
	const sameSubject = (candidate?: string | null): boolean =>
		Boolean(subjectFilterLower && candidate && candidate.trim().toLowerCase() === subjectFilterLower);

	const subjectsByLower = new Map<string, string>();
	const registerSubject = (raw?: string | null) => {
		const trimmed = raw?.trim();
		if (!trimmed) return;
		const key = trimmed.toLowerCase();
		if (!subjectsByLower.has(key)) subjectsByLower.set(key, trimmed);
	};
	for (const bucket of Object.values(params.index.days)) {
		for (const subj of Object.keys(bucket.bySubjectMinutes)) registerSubject(subj);
	}
	for (const comp of params.competencies) {
		if (!comp.archived && !comp.mergedIntoId && comp.subject) registerSubject(comp.subject);
	}
	const subjectsSet = new Set(subjectsByLower.values());

	const heatmapDays: ActivityDayBucket[] = [];
	const weeklyMap = new Map<string, WeeklyEffortBucket>();
	const sessionsTouched = new Set<string>();
	let totalMinutes = 0;
	let activeDays = 0;
	let practiceSolved = 0;
	let flashcardReviews = 0;

	const todayKey = toDateKey(now);
	const startKey = shiftDateKey(todayKey, -(rangeDays - 1));
	const rangeDateKeys = new Set<string>();

	// Partition evidence into practice-chat evidence (counted per chatId+day so partially captured chats keep
	// uncaptured watermark solves while captured exclusions/overrides take exact effect without double-counting)
	// vs non-practice evidence (exam_sim, quiz, explain, manual — strictly additive alongside practice chat solves!).
	const practiceEvSolvedByDay = new Map<string, number>();
	const nonPracticeEvSolvedByDay = new Map<string, number>();
	const capturedPracticeSolvedByChatDay = new Map<string, number>();
	const capturedPracticeSolvedTotalByDay = new Map<string, number>();
	for (const ev of params.evidence) {
		const wmSubject = ev.chatId ? params.index.sessionWatermarks[ev.chatId]?.subject : undefined;
		const matchesSubject = !subjectFilter || sameSubject(ev.subject) || sameSubject(wmSubject);
		if (!matchesSubject) continue;
		const dk = toDateKey(ev.at);
		const isPracticeChatEvidence = ev.sourceKind === "practice" && Boolean(ev.chatId);
		// Only `outcome: "solved"` increments `contrib.practiceSolved` in sessionWatermarks (`solvedWithHints` does not!),
		// so only originally `"solved"` practice evidence entries should be subtracted from `contrib.practiceSolved`.
		if (isPracticeChatEvidence && ev.chatId && ev.original.outcome === "solved") {
			const chatDayKey = `${ev.chatId}\u0000${dk}`;
			capturedPracticeSolvedByChatDay.set(chatDayKey, (capturedPracticeSolvedByChatDay.get(chatDayKey) ?? 0) + 1);
			capturedPracticeSolvedTotalByDay.set(dk, (capturedPracticeSolvedTotalByDay.get(dk) ?? 0) + 1);
		}
		if (isEvidenceExcluded(ev)) continue;
		if (subjectFilter && !sameSubject(ev.subject)) continue;
		const eff = effectiveAssessmentOf(ev).assessment;
		if (eff.outcome !== "solved" && eff.outcome !== "solved_with_hints") continue;
		if (isPracticeChatEvidence) {
			practiceEvSolvedByDay.set(dk, (practiceEvSolvedByDay.get(dk) ?? 0) + 1);
		} else {
			nonPracticeEvSolvedByDay.set(dk, (nonPracticeEvSolvedByDay.get(dk) ?? 0) + 1);
		}
	}

	// Pre-index per-day watermark contributions (filtered by subject when active).
	// For each (chatId, day), only subtract the exact number of originally-solved practice evidence entries
	// captured for that (chatId, day), preserving any other uncaptured solved turns in the same chat!
	const filteredSessionIdsByDay = new Map<string, string[]>();
	const filteredExamSimIdsByDay = new Map<string, string[]>();
	const filteredExamSimMinsByDay = new Map<string, number>();
	const filteredTurnsByDay = new Map<string, number>();
	const watermarkOnlySolvedByDay = new Map<string, number>();
	const filteredAttemptsByDay = new Map<string, number>();
	const hasSessionWatermarks = Object.keys(params.index.sessionWatermarks).length > 0;
	for (const [chatId, wm] of Object.entries(params.index.sessionWatermarks)) {
		if (subjectFilter && !sameSubject(wm.subject)) continue;
		for (const [dk, contrib] of Object.entries(wm.dayContributions)) {
			if (contrib.practiceSolved > 0) {
				const capturedCount = capturedPracticeSolvedByChatDay.get(`${chatId}\u0000${dk}`) ?? 0;
				const uncapturedSolved = Math.max(0, contrib.practiceSolved - capturedCount);
				if (uncapturedSolved > 0) {
					watermarkOnlySolvedByDay.set(dk, (watermarkOnlySolvedByDay.get(dk) ?? 0) + uncapturedSolved);
				}
			}
			if (subjectFilter) {
				const list = filteredSessionIdsByDay.get(dk) ?? [];
				if (!list.includes(chatId)) list.push(chatId);
				filteredSessionIdsByDay.set(dk, list);
				filteredTurnsByDay.set(dk, (filteredTurnsByDay.get(dk) ?? 0) + contrib.turns);
				filteredAttemptsByDay.set(dk, (filteredAttemptsByDay.get(dk) ?? 0) + contrib.practiceAttempts);
			}
		}
	}
	if (subjectFilter) {
		for (const [simId, simWm] of Object.entries(params.index.examSimWatermarks)) {
			if (simWm.minutes <= 0 || !sameSubject(simWm.subject)) continue;
			const list = filteredExamSimIdsByDay.get(simWm.date) ?? [];
			if (!list.includes(simId)) list.push(simId);
			filteredExamSimIdsByDay.set(simWm.date, list);
			filteredExamSimMinsByDay.set(simWm.date, (filteredExamSimMinsByDay.get(simWm.date) ?? 0) + simWm.minutes);
		}
	}

	for (let offset = 0; offset < rangeDays; offset++) {
		const dateKey = shiftDateKey(startKey, offset);
		rangeDateKeys.add(dateKey);
		const raw = params.index.days[dateKey] ?? emptyDayBucket(dateKey);
		const focusedMinutes = subjectFilter
			? Object.entries(raw.bySubjectMinutes).reduce(
					(sum, [subj, mins]) => (sameSubject(subj) ? sum + mins : sum),
					0,
				)
			: raw.focusedMinutes;
		const filteredBySubject: Record<string, number> = subjectFilter
			? focusedMinutes > 0
				? { [subjectFilter]: focusedMinutes }
				: {}
			: { ...raw.bySubjectMinutes };
		const practiceEvSolved = practiceEvSolvedByDay.get(dateKey) ?? 0;
		const nonPracticeEvSolved = nonPracticeEvSolvedByDay.get(dateKey) ?? 0;
		const wmSolved =
			hasSessionWatermarks || subjectFilter
				? (watermarkOnlySolvedByDay.get(dateKey) ?? 0)
				: Math.max(0, raw.practiceSolved - (capturedPracticeSolvedTotalByDay.get(dateKey) ?? 0));
		const effectiveDaySolved = wmSolved + practiceEvSolved + nonPracticeEvSolved;

		const reviews = subjectFilter && raw.flashcardReviews
			? cardActivity(params.index, dateKey, raw.flashcardReviews).reduce(
				(sum, group) => sum + (sameSubject(group.subject) ? group.count : 0), 0)
			: raw.flashcardReviews;
		const dayBucket: ActivityDayBucket = subjectFilter
			? {
					date: dateKey,
					focusedMinutes,
					turns: filteredTurnsByDay.get(dateKey) ?? 0,
					practiceSolved: effectiveDaySolved,
					practiceAttempts: filteredAttemptsByDay.get(dateKey) ?? 0,
					examSimMinutes: filteredExamSimMinsByDay.get(dateKey) ?? 0,
					flashcardReviews: reviews,
					bySubjectMinutes: filteredBySubject,
					sessionIds: filteredSessionIdsByDay.get(dateKey) ?? [],
					examSimIds: filteredExamSimIdsByDay.get(dateKey)?.sort() ?? [],
				}
			: {
					...raw,
					focusedMinutes,
					practiceSolved: effectiveDaySolved,
					bySubjectMinutes: filteredBySubject,
				};
		heatmapDays.push(dayBucket);

		totalMinutes += focusedMinutes;
		practiceSolved += effectiveDaySolved;
		if (focusedMinutes > 0 || reviews > 0) activeDays++;
		flashcardReviews += reviews;

		const wk = weekStartMon(dateKey);
		const weekBucket = weeklyMap.get(wk) ?? { weekStart: wk, totalMinutes: 0, bySubject: {} };
		weekBucket.totalMinutes += focusedMinutes;
		for (const [subj, mins] of Object.entries(filteredBySubject)) {
			weekBucket.bySubject[subj] = (weekBucket.bySubject[subj] ?? 0) + mins;
		}
		weeklyMap.set(wk, weekBucket);
	}

	// Compute range- & subject-filtered weekdayMinutes, hourMinutes, and sessionsTouched from watermarks
	const weekdayMinutes: [number, number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0, 0];
	const hourMinutes = Array.from({ length: 24 }, () => 0);

	for (const [chatId, wm] of Object.entries(params.index.sessionWatermarks)) {
		if (subjectFilter && !sameSubject(wm.subject)) continue;
		for (const [dateKey, contrib] of Object.entries(wm.dayContributions)) {
			if (!rangeDateKeys.has(dateKey)) continue;
			sessionsTouched.add(chatId);
			weekdayMinutes[weekdayIndexMon0(dateKey)]! += contrib.focusedMinutes;
			for (const [h, mins] of Object.entries(contrib.hours)) {
				const idx = Number(h);
				if (idx >= 0 && idx < 24) hourMinutes[idx]! += mins;
			}
		}
	}

	for (const simWm of Object.values(params.index.examSimWatermarks)) {
		if (simWm.minutes <= 0 || !rangeDateKeys.has(simWm.date)) continue;
		if (subjectFilter && !sameSubject(simWm.subject)) continue;
		weekdayMinutes[weekdayIndexMon0(simWm.date)]! += simWm.minutes;
		const hour = examActivityHour(simWm);
		if (Number.isFinite(hour)) hourMinutes[hour]! += simWm.minutes;
	}

	if (params.index.flashcardsWatermark?.byDay) {
		for (const [dateKey, count] of Object.entries(params.index.flashcardsWatermark.byDay)) {
			if (count <= 0 || !rangeDateKeys.has(dateKey)) continue;
			for (const { subject, hour, minutes } of cardActivity(params.index, dateKey, count)) {
				if (subjectFilter && !sameSubject(subject)) continue;
				weekdayMinutes[weekdayIndexMon0(dateKey)]! += minutes;
				if (hour >= 0) hourMinutes[hour]! += minutes;
			}
		}
	}

	const weeklyEffort = [...weeklyMap.values()].sort((a, b) => a.weekStart.localeCompare(b.weekStart));

	return {
		rangeDays,
		subjectFilter,
		subjects: [...subjectsSet].sort((a, b) => a.localeCompare(b)),
		heatmapDays,
		weeklyEffort,
		weekdayMinutes,
		hourMinutes,
		summary: {
			totalMinutes,
			activeDays,
			sessionsTouched: sessionsTouched.size,
			practiceSolved,
			flashcardReviews,
		},
		indexUpdatedAt: params.index.updatedAt,
	};
}

export function projectActivityInsights(params: EffortInput & {
	watchpoints?: readonly Watchpoint[];
	settings?: LearnerMemorySettings;
}): ActivityInsightsPayload {
	const now = params.now ?? new Date();
	const effort = projectActivityEffort({ ...params, now });
	const { rangeDays, subjectFilter, heatmapDays } = effort;
	const startKey = heatmapDays[0]!.date;
	const todayKey = heatmapDays.at(-1)!.date;
	const allWatchpoints = params.watchpoints ?? [];

	// Track B: Verified Mastery Progress sampled across ~12 checkpoints over the range
	// Pass full `params.competencies` as `allCompetencies` so merged competency evidence resolves cleanly!
	const filteredComps = params.competencies.filter(
		(c) => !c.archived && !c.mergedIntoId && (!subjectFilter || c.subject.trim().toLowerCase() === subjectFilter.toLowerCase()),
	);
	const sampleStepDays = Math.max(1, Math.floor(rangeDays / 12));
	const masterySeries: ActivityMasteryPoint[] = [];
	for (let offset = 0; offset < rangeDays; offset += sampleStepDays) {
		const pointDateKey = shiftDateKey(startKey, offset);
		// Use local midnight as the exclusive boundary, even on 23/25-hour days.
		const nextDay = Date.parse(`${shiftDateKey(pointDateKey, 1)}T00:00:00`);
		const pointMs = Math.min(nextDay - 1, now.getTime());
		const pointDate = new Date(pointMs);
		const pointEvidence = params.evidence.filter((e) => Date.parse(e.at) <= pointDate.getTime());
		const pointWatchpoints = projectWatchpointsAt(allWatchpoints, pointDate.getTime());
		const states = deriveAllCompetencyStates(filteredComps, pointEvidence, pointWatchpoints, params.settings, {
			now: pointDate,
			allCompetencies: params.competencies,
		});
		let provisionalCount = 0;
		let consolidatedCount = 0;
		let activeWatchpoints = 0;
		for (const st of states.values()) {
			if (st.masteryStatus === "consolidated") consolidatedCount++;
			else if (st.masteryStatus === "provisional_independent") provisionalCount++;
			else if (st.masteryStatus === "watchpoint") activeWatchpoints++;
		}
		masterySeries.push({
			date: pointDateKey,
			provisionalCount,
			consolidatedCount,
			activeWatchpoints,
		});
	}
	// Ensure the final point reflects today (with real active watchpoints!)
	const currentStates = deriveAllCompetencyStates(filteredComps, params.evidence, allWatchpoints, params.settings, {
		now,
		allCompetencies: params.competencies,
	});
	let consolidatedNow = 0;
	let provisionalNow = 0;
	let watchpointsNow = 0;
	for (const st of currentStates.values()) {
		if (st.masteryStatus === "consolidated") consolidatedNow++;
		else if (st.masteryStatus === "provisional_independent") provisionalNow++;
		else if (st.masteryStatus === "watchpoint") watchpointsNow++;
	}
	if (masterySeries.at(-1)?.date !== todayKey) {
		masterySeries.push({
			date: todayKey,
			provisionalCount: provisionalNow,
			consolidatedCount: consolidatedNow,
			activeWatchpoints: watchpointsNow,
		});
	} else if (masterySeries.length > 0) {
		masterySeries[masterySeries.length - 1] = {
			date: todayKey,
			provisionalCount: provisionalNow,
			consolidatedCount: consolidatedNow,
			activeWatchpoints: watchpointsNow,
		};
	}

	return {
		...effort,
		masterySeries,
		summary: { ...effort.summary, consolidatedNow, provisionalNow },
	};
}
