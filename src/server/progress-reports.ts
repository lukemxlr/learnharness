import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { strToU8, zipSync } from "fflate";
import { PATHS } from "../../config.ts";
import { toDateKey } from "../core/activity/index-model.ts";
import { projectDailyLearningTime, projectDailyLearningTimeSeries } from "../core/daily-goal.ts";
import { milestoneProgress } from "../core/goals/milestones.ts";
import {
	buildFallbackPdfBytes,
	buildProgressReportXlsxEntries,
	buildReportFilename,
	capGeneratedPeriodKeys,
	compareReportIsoUtc,
	createDefaultReportConfig,
	formatProgressReportCsv,
	formatProgressReportHtml,
	formatProgressReportJson,
	formatProgressReportMarkdown,
	isSafeReportId,
	parseReportConfig,
	REPORT_DELIVERY_LOG_MAX,
	REPORT_FORMATS,
	REPORT_SCHEDULE_CADENCES,
	REPORT_SCHEDULES_MAX_USER,
	REPORT_TEMPLATES_MAX_USER,
	reportMimeType,
	resolveCompletedSchedulePeriod,
	resolveReportDateRange,
	type ProgressReportData,
	type ProgressReportsOverview,
	type ProgressReportsState,
	type ReportCompetencyRow,
	type ReportConfig,
	type ReportDeliveryRecord,
	type ReportErrorRow,
	type ReportExamRow,
	type ReportFormat,
	type ReportMilestoneGoalRow,
	type ReportPersonalProfileSection,
	type ReportPrivateJournalEntry,
	type ReportReviewRow,
	type ReportSchedule,
	type ReportScheduleCadence,
	type ReportSection,
	type ReportStatisticsSection,
	type ReportStudyTimeDay,
	type ReportStudyTimeSection,
	type ReportTemplate,
} from "../core/learner/progress-reports.ts";
import {
	errorRecovery,
	isIndependentUnassistedProof,
	isSetbackEvidence,
	resolveCanonicalCompetencyId,
	resolveLearnerSettings,
} from "../core/learner/status.ts";
import { withAppReadTransaction, withAppTransaction } from "../store/sqlite/db.ts";
import { readProgressReports, writeProgressReports } from "../store/sqlite/progress-reports.ts";
import { collectActivityEstimate, dailyGoalTargetForDateResolver, projectionState } from "./daily-goal.ts";
import { listErrorNotes } from "./error-notes.ts";
import { getJournalReviewsOverview, getJournalReviewsState } from "./journal-reviews.ts";
import { getLearnerMemorySnapshot } from "./learner-memory.ts";
import { getPersonalProfile } from "./personal-profile.ts";
import { renderHtmlToPdfBuffer } from "./print-pdf.ts";
import { effectiveSettings, stores } from "./stores.ts";
import { getStudyStreakOverview } from "./study-streak.ts";

export class ProgressReportError extends Error {
	constructor(
		message: string,
		readonly status: 400 | 404 = 400,
	) {
		super(message);
		this.name = "ProgressReportError";
	}
}

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const FORMAT_SET = new Set<string>(REPORT_FORMATS);
const CADENCE_SET = new Set<string>(REPORT_SCHEDULE_CADENCES);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(obj: object, key: string): boolean {
	return Object.prototype.hasOwnProperty.call(obj, key);
}

function assertAllowedKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>, context: string) {
	for (const key of Object.keys(obj)) {
		if (FORBIDDEN_KEYS.has(key) || !allowed.has(key)) {
			throw new ProgressReportError(`Unknown ${context} field: ${JSON.stringify(key)}`);
		}
	}
}

export function getProgressReportsState(): ProgressReportsState {
	return withAppReadTransaction((db) => readProgressReports(db));
}

/**
 * Validates that `folder` is an existing, writable, absolute directory strictly
 * OUTSIDE the profile `dataDir` (including resolving symlinks so symlink escapes
 * into the profile directory are rejected).
 */
export function validateDestinationFolder(folder: string, dataDir = PATHS.data): string {
	if (typeof folder !== "string" || !folder.trim() || folder.includes("\0") || folder.length > 500) {
		throw new ProgressReportError("Choose a valid absolute destination folder path.");
	}
	const trimmed = folder.trim();
	if (!path.isAbsolute(trimmed)) {
		throw new ProgressReportError("Destination folder must be an absolute path.");
	}
	let canonical: string;
	try {
		canonical = fs.realpathSync(/* turbopackIgnore: true */ trimmed);
	} catch {
		throw new ProgressReportError("Destination folder does not exist or is unavailable.");
	}
	let stat: fs.Stats;
	try {
		stat = fs.lstatSync(/* turbopackIgnore: true */ canonical);
	} catch {
		throw new ProgressReportError("Destination folder does not exist or is unavailable.");
	}
	if (!stat.isDirectory()) {
		throw new ProgressReportError("Destination path must be an existing folder.");
	}
	const realDataDir = fs.realpathSync(/* turbopackIgnore: true */ dataDir);
	const relative = path.relative(realDataDir, canonical);
	const isOutsideProfile =
		path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep);
	if (!isOutsideProfile) {
		throw new ProgressReportError("Choose an existing folder outside the profile data directory.");
	}
	try {
		fs.accessSync(/* turbopackIgnore: true */ canonical, fs.constants.W_OK);
	} catch {
		throw new ProgressReportError("Destination folder is not writable.");
	}
	return canonical;
}

export interface AtomicWriteFsDeps {
	linkSync?: typeof fs.linkSync;
	openSync?: typeof fs.openSync;
	writeFileSync?: typeof fs.writeFileSync;
	fsyncSync?: typeof fs.fsyncSync;
	closeSync?: typeof fs.closeSync;
	rmSync?: typeof fs.rmSync;
}

function writeExclusiveFileNoOverwrite(
	canonicalFolder: string,
	filename: string,
	bytes: Uint8Array,
	dataDir: string,
	deps: AtomicWriteFsDeps = {},
): string {
	const openSync = deps.openSync ?? fs.openSync;
	const writeFileSync = deps.writeFileSync ?? fs.writeFileSync;
	const fsyncSync = deps.fsyncSync ?? fs.fsyncSync;
	const closeSync = deps.closeSync ?? fs.closeSync;
	const rmSync = deps.rmSync ?? fs.rmSync;

	const ext = path.extname(filename);
	const stem = ext ? filename.slice(0, -ext.length) : filename;

	for (let attempt = 0; attempt < 25; attempt++) {
		const candidate =
			attempt === 0
				? filename
				: attempt <= 20
					? `${stem}-${attempt + 1}${ext}`
					: `${stem}-${randomUUID().slice(0, 8)}${ext}`;
		const targetPath = path.join(/* turbopackIgnore: true */ canonicalFolder, candidate);
		validateDestinationFolder(canonicalFolder, dataDir);
		let fd: number;
		try {
			// Kernel-atomic non-overwriting creation (O_CREAT | O_EXCL): never overwrites an existing file
			fd = openSync(/* turbopackIgnore: true */ targetPath, "wx", 0o600);
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "EEXIST") continue;
			throw err;
		}
		let closed = false;
		try {
			writeFileSync(fd, bytes);
			fsyncSync(fd);
			closeSync(fd);
			closed = true;
			return candidate;
		} catch (writeErr) {
			if (!closed) {
				try {
					closeSync(fd);
				} catch {
					/* ignore close error during cleanup */
				}
				closed = true;
			}
			try {
				rmSync(/* turbopackIgnore: true */ targetPath, { force: true });
			} catch {
				/* best effort cleanup */
			}
			throw writeErr;
		} finally {
			if (!closed) {
				try {
					closeSync(fd);
				} catch {
					/* ignore close error */
				}
			}
		}
	}
	throw new ProgressReportError("Could not allocate a unique report filename without overwriting existing files.");
}

export function writeReportFileAtomically(
	folder: string,
	filename: string,
	bytes: Uint8Array,
	dataDir = PATHS.data,
	deps: AtomicWriteFsDeps = {},
): { canonicalFolder: string; finalName: string } {
	const canonicalFolder = validateDestinationFolder(folder, dataDir);
	if (!filename || /[/\\]/.test(filename) || filename.includes("\0")) {
		throw new ProgressReportError("Invalid report filename.");
	}
	const linkSync = deps.linkSync ?? fs.linkSync;
	const openSync = deps.openSync ?? fs.openSync;
	const writeFileSync = deps.writeFileSync ?? fs.writeFileSync;
	const fsyncSync = deps.fsyncSync ?? fs.fsyncSync;
	const closeSync = deps.closeSync ?? fs.closeSync;
	const rmSync = deps.rmSync ?? fs.rmSync;

	const partialPath = path.join(/* turbopackIgnore: true */ canonicalFolder, `.${filename}.${randomUUID()}.partial`);
	let staged = false;
	try {
		const fd = openSync(/* turbopackIgnore: true */ partialPath, "wx", 0o600);
		try {
			writeFileSync(fd, bytes);
			fsyncSync(fd);
		} finally {
			closeSync(fd);
		}
		staged = true;
		// Re-check folder boundary right before atomic placement
		validateDestinationFolder(canonicalFolder, dataDir);

		const ext = path.extname(filename);
		const stem = ext ? filename.slice(0, -ext.length) : filename;
		for (let attempt = 0; attempt < 25; attempt++) {
			const candidate =
				attempt === 0
					? filename
					: attempt <= 20
						? `${stem}-${attempt + 1}${ext}`
						: `${stem}-${randomUUID().slice(0, 8)}${ext}`;
			const targetPath = path.join(/* turbopackIgnore: true */ canonicalFolder, candidate);
			try {
				// Atomic non-overwriting placement via hard link + unlink of partial
				linkSync(/* turbopackIgnore: true */ partialPath, /* turbopackIgnore: true */ targetPath);
				rmSync(/* turbopackIgnore: true */ partialPath, { force: true });
				staged = false;
				return { canonicalFolder, finalName: candidate };
			} catch (err) {
				const code = (err as NodeJS.ErrnoException).code;
				if (code === "EEXIST") continue;
				// Filesystem without hard-link support: NEVER use renameSync (which overwrites).
				// Remove staging file and write directly with O_CREAT | O_EXCL ("wx").
				if (code === "EXDEV" || code === "EPERM" || code === "ENOTSUP" || code === "ENOSYS") {
					rmSync(/* turbopackIgnore: true */ partialPath, { force: true });
					staged = false;
					const finalName = writeExclusiveFileNoOverwrite(canonicalFolder, filename, bytes, dataDir, deps);
					return { canonicalFolder, finalName };
				}
				throw err;
			}
		}
		throw new ProgressReportError("Could not allocate a unique report filename without overwriting existing files.");
	} finally {
		if (staged) {
			try {
				rmSync(/* turbopackIgnore: true */ partialPath, { force: true });
			} catch {
				/* best effort cleanup */
			}
		}
	}
}

function buildReportDataInternal(
	config: ReportConfig,
	periodOverride: { preset: ReportConfig["periodPreset"]; from: string; to: string; periodKey: string; label: string } | null,
	now: Date,
): ProgressReportData {
	const today = toDateKey(now);
	const nowIso = now.toISOString();
	const period = periodOverride ?? resolveReportDateRange(config, today);
	const sectionSet = new Set<ReportSection>(config.sections);
	const subjectFilterSet = new Set(config.subjects.map((s) => s.trim().toLowerCase()));
	const goalFilterSet = new Set(config.goalIds);

	const matchesSubject = (subject?: string | null): boolean => {
		if (subjectFilterSet.size === 0) return true;
		const norm = subject?.trim().toLowerCase();
		return Boolean(norm && subjectFilterSet.has(norm));
	};
	const matchesGoal = (goalId?: string | null): boolean => {
		if (goalFilterSet.size === 0) return true;
		return Boolean(goalId && goalFilterSet.has(goalId));
	};

	const goals = stores.goalsStore.listGoals();
	const goalSubjectById = new Map(goals.map((g) => [g.id, g.subject]));
	const filteredGoals = goals.filter((g) => matchesSubject(g.subject) && matchesGoal(g.id));
	const memory = getLearnerMemorySnapshot(now);
	const canonical = new Map(Object.entries(memory.canonicalCompetencyIds ?? {}));
	const learnerSettings = resolveLearnerSettings(effectiveSettings().learner);

	// Goal-linked competencies when goalIds filter is active
	const allowedGoalCompetencyIds =
		goalFilterSet.size > 0
			? new Set(
					filteredGoals.flatMap((g) =>
						g.nodes.flatMap((n) => n.competencyIds.map((id) => resolveCanonicalCompetencyId(id, canonical))),
					),
				)
			: null;

	const evidenceMatchesScope = (ev: (typeof memory.evidence)[number]): boolean => {
		if (!matchesSubject(ev.subject)) return false;
		if (goalFilterSet.size > 0) {
			if (ev.goalId && goalFilterSet.has(ev.goalId)) return true;
			if (
				allowedGoalCompetencyIds &&
				ev.competencyIds.some((id) => allowedGoalCompetencyIds.has(resolveCanonicalCompetencyId(id, canonical)))
			) {
				return true;
			}
			return false;
		}
		return true;
	};

	const inPeriodEvidence = memory.evidence.filter((ev) => {
		const ms = Date.parse(ev.at);
		if (!Number.isFinite(ms)) return false;
		const dk = toDateKey(new Date(ms));
		return dk >= period.from && dk <= period.to && dk <= today && evidenceMatchesScope(ev);
	});

	// Study time + Statistics + Reviews share the exact same filtered projection
	let studyTimeSection: ReportStudyTimeSection | undefined;
	let statisticsSection: ReportStatisticsSection | undefined;
	let filteredTimeSeriesByDate: Map<string, number> | undefined;
	if (sectionSet.has("study_time") || sectionSet.has("statistics") || sectionSet.has("reviews")) {
		const baseState = projectionState(today);
		const subjectOfEntry = (entry: { subject?: string; goalId?: string }) =>
			entry.subject?.trim() || goalSubjectById.get(entry.goalId ?? "") || "Unassigned";

		const filteredEntries = baseState.entries.filter((entry) => {
			if (entry.kind !== "timer" && entry.date > today) return false;
			const subj = entry.subject?.trim() || goalSubjectById.get(entry.goalId ?? "");
			return matchesSubject(subj) && matchesGoal(entry.goalId);
		});

		const timerSubj = baseState.timer.subject?.trim() || goalSubjectById.get(baseState.timer.goalId ?? "");
		const filteredTimer =
			matchesSubject(timerSubj) && matchesGoal(baseState.timer.goalId)
				? baseState.timer
				: { status: "idle" as const, segments: [] };

		const filteredState = { ...baseState, entries: filteredEntries, timer: filteredTimer };
		const filteredActivity = collectActivityEstimate((_kind, subject, _id, linkedGoal) => {
			return matchesSubject(subject) && matchesGoal(linkedGoal);
		});
		// Drop future activity beyond today
		const clampedActivity = {
			intervals: filteredActivity.intervals.filter((iv) => toDateKey(new Date(iv.startMs)) <= today),
			untimed: filteredActivity.untimed.filter((u) => u.date <= today),
		};

		const goalMinutesForDate = dailyGoalTargetForDateResolver();
		const series = projectDailyLearningTimeSeries({
			from: period.from,
			to: period.to,
			state: filteredState,
			activity: clampedActivity,
			nowMs: now.getTime(),
			goalMinutesForDate,
		});

		filteredTimeSeriesByDate = new Map(series.map((d) => [d.date, d.date > today ? 0 : d.totalMinutes]));

		// Group entries by subject for per-subject breakdown (without double-counting)
		const entriesBySubject = new Map<string, typeof filteredEntries>();
		for (const entry of filteredEntries) {
			const label = subjectOfEntry(entry);
			const list = entriesBySubject.get(label) ?? [];
			list.push(entry);
			entriesBySubject.set(label, list);
		}
		const timerLabel = subjectOfEntry(filteredTimer);
		if (filteredTimer.segments.length > 0 && !entriesBySubject.has(timerLabel)) {
			entriesBySubject.set(timerLabel, []);
		}

		// Also collect subject names from activity intervals/untimed if any exist
		const activitySubjects = new Set<string>();
		collectActivityEstimate((_k, subj, _id, linkedGoal) => {
			if (matchesSubject(subj) && matchesGoal(linkedGoal)) {
				activitySubjects.add(subj?.trim() || goalSubjectById.get(linkedGoal ?? "") || "Unassigned");
			}
			return false;
		});
		for (const s of activitySubjects) {
			if (!entriesBySubject.has(s)) entriesBySubject.set(s, []);
		}

		// Pre-collect per-subject activity for accurate subject attribution
		const activityBySubject = new Map<string, typeof clampedActivity>();
		for (const label of entriesBySubject.keys()) {
			const raw = collectActivityEstimate((_k, subj, _id, linkedGoal) => {
				if (!matchesSubject(subj) || !matchesGoal(linkedGoal)) return false;
				const resolved = subj?.trim() || goalSubjectById.get(linkedGoal ?? "") || "Unassigned";
				return resolved === label;
			});
			activityBySubject.set(label, {
				intervals: raw.intervals.filter((iv) => toDateKey(new Date(iv.startMs)) <= today),
				untimed: raw.untimed.filter((u) => u.date <= today),
			});
		}

		const bySubjectTotal: Record<string, number> = {};
		const days: ReportStudyTimeDay[] = [];
		let totalMinutes = 0;
		let activeDays = 0;
		let dailyGoalMetDays = 0;
		let currentRun = 0;
		let longestRun = 0;

		for (const dayTime of series) {
			const mins = dayTime.date > today ? 0 : dayTime.totalMinutes;
			totalMinutes += mins;
			if (mins > 0) {
				activeDays++;
				currentRun++;
				if (currentRun > longestRun) longestRun = currentRun;
			} else {
				currentRun = 0;
			}
			const goalMet = Boolean(mins > 0 && dayTime.goalMinutes !== null && mins >= dayTime.goalMinutes);
			if (goalMet) dailyGoalMetDays++;

			const daySubjects: Record<string, number> = {};
			if (mins > 0 && sectionSet.has("study_time")) {
				const positive: Array<[string, number]> = [];
				for (const [label, entries] of entriesBySubject) {
					const proj = projectDailyLearningTime({
						date: dayTime.date,
						nowMs: now.getTime(),
						activity: activityBySubject.get(label) ?? { intervals: [], untimed: [] },
						state: {
							...filteredState,
							entries,
							timer: label === timerLabel ? filteredTimer : { status: "idle", segments: [] },
						},
					});
					if (proj.totalMinutes > 0) positive.push([label, proj.totalMinutes]);
				}
				const sum = positive.reduce((acc, [, m]) => acc + m, 0);
				if (sum === mins) {
					for (const [label, m] of positive) daySubjects[label] = m;
				} else if (positive.length === 1) {
					daySubjects[positive[0]![0]] = mins;
				} else {
					daySubjects["Combined time"] = mins;
				}
				for (const [label, m] of Object.entries(daySubjects)) {
					bySubjectTotal[label] = (bySubjectTotal[label] ?? 0) + m;
				}
			}

			days.push({
				date: dayTime.date,
				totalMinutes: mins,
				goalMinutes: dayTime.goalMinutes,
				goalMet,
				bySubjectMinutes: daySubjects,
			});
		}

		if (sectionSet.has("study_time")) {
			studyTimeSection = {
				totalMinutes,
				activeDays,
				averageMinutesPerActiveDay: activeDays > 0 ? Math.round(totalMinutes / activeDays) : 0,
				bySubjectMinutes: bySubjectTotal,
				days,
			};
		}

		if (sectionSet.has("statistics")) {
			const examsInPeriod = stores.examSimStore.listSimulations().filter((sim) => {
				if (!matchesSubject(sim.subject) || !matchesGoal(sim.goalId)) return false;
				const ts = sim.submittedAt ?? sim.createdAt;
				const ms = Date.parse(ts);
				if (!Number.isFinite(ms)) return false;
				const dk = toDateKey(new Date(ms));
				return dk >= period.from && dk <= period.to && dk <= today;
			});
			const streakOverview = getStudyStreakOverview(now);
			statisticsSection = {
				totalMinutes,
				activeDays,
				dailyGoalMetDays,
				longestActiveRunInPeriod: longestRun,
				independentProofsCount: inPeriodEvidence.filter(isIndependentUnassistedProof).length,
				setbacksCount: inPeriodEvidence.filter(isSetbackEvidence).length,
				examsInPeriodCount: examsInPeriod.length,
				profileCurrentStreak: streakOverview.streak.currentStreak,
				profileLongestStreak: streakOverview.streak.bestStreak,
			};
		}
	}

	let milestonesSection: ReportMilestoneGoalRow[] | undefined;
	if (sectionSet.has("milestones")) {
		const evidenceUpToPeriodEnd = memory.evidence.filter((ev) => {
			const ms = Date.parse(ev.at);
			if (!Number.isFinite(ms)) return false;
			return toDateKey(new Date(ms)) <= period.to;
		});
		milestonesSection = filteredGoals
			.filter((g) => (g.milestones?.length ?? 0) > 0)
			.map((goal) => {
				const prog = milestoneProgress(goal, evidenceUpToPeriodEnd, learnerSettings, canonical);
				return {
					goalId: goal.id,
					title: goal.title,
					subject: goal.subject,
					earnedWeight: prog.earned,
					totalWeight: prog.total,
					percent: prog.percent,
					openRequirements: prog.rows.filter((r) => !r.met).map((r) => `${r.title} (${r.proof})`),
				};
			});
	}

	let competenciesSection: ReportCompetencyRow[] | undefined;
	if (sectionSet.has("competencies")) {
		competenciesSection = memory.competencies
			.filter((c) => {
				if (c.archived || c.mergedIntoId) return false;
				if (!matchesSubject(c.subject)) return false;
				if (allowedGoalCompetencyIds && !allowedGoalCompetencyIds.has(resolveCanonicalCompetencyId(c.id, canonical))) {
					return false;
				}
				return true;
			})
			.map((c) => {
				const cid = resolveCanonicalCompetencyId(c.id, canonical);
				const matchingEv = inPeriodEvidence.filter((ev) =>
					ev.competencyIds.some((id) => resolveCanonicalCompetencyId(id, canonical) === cid),
				);
				return {
					id: c.id,
					subject: c.subject,
					title: c.title,
					status: c.state.masteryStatus,
					proofsInPeriod: matchingEv.filter(isIndependentUnassistedProof).length,
					setbacksInPeriod: matchingEv.filter(isSetbackEvidence).length,
				};
			});
	}

	let examsSection: ReportExamRow[] | undefined;
	if (sectionSet.has("exams")) {
		examsSection = stores.examSimStore
			.listSimulations()
			.filter((sim) => {
				if (!matchesSubject(sim.subject) || !matchesGoal(sim.goalId)) return false;
				const ts = sim.submittedAt ?? sim.createdAt;
				const ms = Date.parse(ts);
				if (!Number.isFinite(ms)) return false;
				const dk = toDateKey(new Date(ms));
				return dk >= period.from && dk <= period.to && dk <= today;
			})
			.map((sim) => {
				const ts = sim.submittedAt ?? sim.createdAt;
				return {
					id: sim.id,
					title: sim.title,
					subject: sim.subject,
					status: sim.status,
					date: toDateKey(new Date(Date.parse(ts))),
					scorePercent: sim.scoreRatio === null ? null : Math.round(sim.scoreRatio * 100),
					durationMinutes: sim.durationMinutes,
				};
			})
			.sort((a, b) => b.date.localeCompare(a.date));
	}

	let errorsSection: ReportErrorRow[] | undefined;
	if (sectionSet.has("errors")) {
		const evidenceUpToPeriodEnd = memory.evidence.filter((ev) => {
			const ms = Date.parse(ev.at);
			if (!Number.isFinite(ms)) return false;
			return toDateKey(new Date(ms)) <= period.to;
		});
		const evidenceById = new Map(memory.evidence.map((e) => [e.id, e]));
		const rows: ReportErrorRow[] = [];

		for (const wp of memory.watchpoints) {
			if (!matchesSubject(wp.subject)) continue;
			const wpCreatedMs = Date.parse(wp.createdAt);
			if (Number.isFinite(wpCreatedMs) && toDateKey(new Date(wpCreatedMs)) > period.to) continue;
			if (
				allowedGoalCompetencyIds &&
				!wp.competencyIds.some((id) => allowedGoalCompetencyIds.has(resolveCanonicalCompetencyId(id, canonical)))
			) {
				continue;
			}
			const rec = errorRecovery(wp, evidenceUpToPeriodEnd, learnerSettings.consolidationMinGapHours, canonical);
			const recoveryStatus: ReportErrorRow["recoveryStatus"] = !rec
				? "unrated"
				: rec.proofs.length >= 2
					? "overcome"
					: rec.proofs.length === 1
						? "awaiting_confirmation"
						: "open";
			rows.push({
				id: wp.id,
				kind: "watchpoint",
				subject: wp.subject,
				title: wp.title,
				causes: wp.missClass ? [wp.missClass] : [],
				recoveryStatus,
				updatedAt: wp.updatedAt,
			});
		}

		for (const note of listErrorNotes()) {
			const linkedEv = note.evidenceId ? evidenceById.get(note.evidenceId) : undefined;
			const subj = linkedEv?.subject ?? "Unassigned";
			if (subjectFilterSet.size > 0 && !matchesSubject(linkedEv?.subject)) continue;
			if (goalFilterSet.size > 0 && !matchesGoal(linkedEv?.goalId)) continue;
			const noteDate = toDateKey(new Date(Date.parse(note.updatedAt)));
			if (noteDate < period.from || noteDate > period.to) continue;
			const rec = linkedEv
				? errorRecovery(linkedEv, evidenceUpToPeriodEnd, learnerSettings.consolidationMinGapHours, canonical)
				: undefined;
			const recoveryStatus: ReportErrorRow["recoveryStatus"] = !rec
				? "unrated"
				: rec.proofs.length >= 2
					? "overcome"
					: rec.proofs.length === 1
						? "awaiting_confirmation"
						: "open";
			rows.push({
				id: note.id,
				kind: "error_note",
				subject: subj,
				title: note.task.slice(0, 140),
				causes: note.causes,
				recoveryStatus,
				updatedAt: note.updatedAt,
			});
		}
		errorsSection = rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	}

	let reviewsSection: ReportReviewRow[] | undefined;
	if (sectionSet.has("reviews")) {
		const journalOverview = getJournalReviewsOverview(now);
		const entryById = new Map(journalOverview.state.entries.map((e) => [e.id, e]));
		const filteredReviews: ReportReviewRow[] = [];
		for (const rev of journalOverview.reviews) {
			if (rev.to < period.from || rev.from > period.to) continue;
			const clipFrom = rev.from > period.from ? rev.from : period.from;
			const clipTo = rev.to < period.to ? rev.to : period.to;

			// Compute metrics strictly clipped to [clipFrom, clipTo] and active subject/goal filters
			let revTotalMinutes = 0;
			let revActiveDays = 0;
			if (filteredTimeSeriesByDate) {
				for (const [dateKey, mins] of filteredTimeSeriesByDate) {
					if (dateKey >= clipFrom && dateKey <= clipTo) {
						revTotalMinutes += mins;
						if (mins > 0) revActiveDays++;
					}
				}
			}
			const revProofCount = inPeriodEvidence.filter((ev) => {
				if (!isIndependentUnassistedProof(ev)) return false;
				const dk = toDateKey(new Date(Date.parse(ev.at)));
				return dk >= clipFrom && dk <= clipTo;
			}).length;

			const reflections = rev.sharedReflections
				.filter((r) => {
					if (r.date < clipFrom || r.date > clipTo) return false;
					if (subjectFilterSet.size === 0 && goalFilterSet.size === 0) return true;
					const sourceEntry = entryById.get(r.entryId);
					if (!sourceEntry) return false;
					return matchesSubject(sourceEntry.subject) && matchesGoal(sourceEntry.goalId);
				})
				.map((r) => ({
					date: r.date,
					title: r.title ?? "",
					excerpt: r.excerpt,
				}));

			if (revTotalMinutes === 0 && revActiveDays === 0 && revProofCount === 0 && reflections.length === 0) {
				continue;
			}
			filteredReviews.push({
				id: rev.id,
				periodKey: rev.periodKey,
				cadence: rev.periodKind === "week" ? "weekly" : "monthly",
				from: clipFrom,
				to: clipTo,
				totalMinutes: revTotalMinutes,
				activeDays: revActiveDays,
				independentProofCount: revProofCount,
				sharedReflections: reflections,
			});
		}
		reviewsSection = filteredReviews;
	}

	// Strictly opt-in personal profile
	let personalProfileSection: ReportPersonalProfileSection | undefined;
	if (config.includePersonalProfile === true) {
		const profile = getPersonalProfile();
		personalProfileSection = {
			...(profile.preferences.dailyGoalMinutes !== undefined
				? { dailyGoalMinutes: profile.preferences.dailyGoalMinutes }
				: {}),
			...(profile.background.kind ? { backgroundKind: profile.background.kind } : {}),
			goals: [...profile.goals],
			...(profile.preferences.freeformNotes ? { freeformNotes: profile.preferences.freeformNotes } : {}),
			activeStrategies: (profile.preferences.strategies ?? [])
				.filter((s) => s.active)
				.map((s) => ({
					description: s.description,
					scopeKind: s.scopeKind,
					subjects: [...s.subjects],
				})),
		};
	}

	// Strictly opt-in private journal (and attachments only when BOTH flags are true)
	let privateJournalSection: ReportPrivateJournalEntry[] | undefined;
	if (config.includePrivateJournal === true) {
		const journalState = getJournalReviewsState();
		const includeAtts = config.includePrivateJournalAttachments === true;
		privateJournalSection = journalState.entries
			.filter((entry) => {
				if (entry.date < period.from || entry.date > period.to) return false;
				if (subjectFilterSet.size > 0 && !matchesSubject(entry.subject)) return false;
				if (goalFilterSet.size > 0 && !matchesGoal(entry.goalId)) return false;
				return true;
			})
			.map((entry) => ({
				id: entry.id,
				date: entry.date,
				title: entry.title ?? "",
				body: entry.body,
				...(entry.subject ? { subject: entry.subject } : {}),
				...(entry.insights ? { insights: entry.insights } : {}),
				...(entry.difficulties ? { difficulties: entry.difficulties } : {}),
				...(includeAtts
					? {
							attachments: entry.attachments.map((att) => ({
								id: att.id,
								kind: att.kind,
								label: att.label,
							})),
						}
					: {}),
			}));
	}

	return {
		version: 1,
		generatedAt: nowIso,
		period: {
			preset: period.preset,
			from: period.from,
			to: period.to,
			periodKey: period.periodKey,
			label: period.label,
		},
		filters: {
			subjects: [...config.subjects],
			goalIds: [...config.goalIds],
			sections: [...config.sections],
		},
		privacy: {
			includePersonalProfile: config.includePersonalProfile === true,
			includePrivateJournal: config.includePrivateJournal === true,
			includePrivateJournalAttachments:
				config.includePrivateJournal === true && config.includePrivateJournalAttachments === true,
		},
		...(studyTimeSection !== undefined ? { studyTime: studyTimeSection } : {}),
		...(statisticsSection !== undefined ? { statistics: statisticsSection } : {}),
		...(milestonesSection !== undefined ? { milestones: milestonesSection } : {}),
		...(competenciesSection !== undefined ? { competencies: competenciesSection } : {}),
		...(examsSection !== undefined ? { exams: examsSection } : {}),
		...(errorsSection !== undefined ? { errors: errorsSection } : {}),
		...(reviewsSection !== undefined ? { reviews: reviewsSection } : {}),
		...(personalProfileSection !== undefined ? { personalProfile: personalProfileSection } : {}),
		...(privateJournalSection !== undefined ? { privateJournal: privateJournalSection } : {}),
	};
}

export function generateProgressReportData(rawConfig: unknown, now = new Date()): ProgressReportData {
	const parsed = parseReportConfig(rawConfig);
	if (!parsed.ok) throw new ProgressReportError(parsed.error, 400);
	return buildReportDataInternal(parsed.value, null, now);
}

export interface RenderedReportFile {
	bytes: Uint8Array;
	filename: string;
	contentType: string;
	data: ProgressReportData;
}

async function renderReportBytesFromData(
	data: ProgressReportData,
	format: ReportFormat,
	slug?: string,
	disambiguator?: string,
): Promise<RenderedReportFile> {
	const filename = buildReportFilename(data.period.periodKey, format, slug, disambiguator);
	const contentType = reportMimeType(format);

	if (format === "json") {
		return {
			bytes: new TextEncoder().encode(formatProgressReportJson(data)),
			filename,
			contentType,
			data,
		};
	}
	if (format === "markdown") {
		return {
			bytes: new TextEncoder().encode(formatProgressReportMarkdown(data)),
			filename,
			contentType,
			data,
		};
	}
	if (format === "csv") {
		return {
			bytes: new TextEncoder().encode(formatProgressReportCsv(data)),
			filename,
			contentType,
			data,
		};
	}
	if (format === "xlsx") {
		const entries = buildProgressReportXlsxEntries(data);
		const zipInput: Record<string, Uint8Array> = {};
		for (const [k, v] of Object.entries(entries)) {
			zipInput[k] = strToU8(v);
		}
		return {
			bytes: zipSync(zipInput, { level: 6 }),
			filename,
			contentType,
			data,
		};
	}

	// format === "pdf"
	const html = formatProgressReportHtml(data);
	let pdfBuf: Buffer | null = null;
	try {
		pdfBuf = await renderHtmlToPdfBuffer(html);
	} catch {
		pdfBuf = null;
	}
	const bytes = pdfBuf ? new Uint8Array(pdfBuf) : buildFallbackPdfBytes(data);
	return { bytes, filename, contentType, data };
}

export async function renderProgressReportFile(
	rawConfig: unknown,
	now = new Date(),
	slug?: string,
): Promise<RenderedReportFile> {
	const parsed = parseReportConfig(rawConfig);
	if (!parsed.ok) throw new ProgressReportError(parsed.error, 400);
	const data = buildReportDataInternal(parsed.value, null, now);
	return renderReportBytesFromData(data, parsed.value.format, slug);
}

// ============================================================================
// Serialized Scheduled Local Delivery (idempotent per canonical periodKey)
// ============================================================================

const reportRuntime = globalThis as typeof globalThis & {
	__lhReportQueue?: Map<string, Promise<unknown>>;
	__lhReportTimer?: NodeJS.Timeout;
};
const reportRunQueues = (reportRuntime.__lhReportQueue ??= new Map<string, Promise<unknown>>());

function serializeReportDelivery<T>(dataDir: string, task: () => Promise<T>): Promise<T> {
	const key = path.resolve(dataDir);
	const previous = reportRunQueues.get(key) ?? Promise.resolve();
	const next = previous.catch(() => undefined).then(task);
	const cleanup = next.finally(() => {
		if (reportRunQueues.get(key) === cleanup) reportRunQueues.delete(key);
	});
	reportRunQueues.set(key, cleanup);
	return next;
}

export function startReportScheduler() {
	if (reportRuntime.__lhReportTimer) return;
	const tick = () => {
		void runDueScheduledReports().catch(() => console.warn("[reports] Scheduled report check unavailable."));
	};
	reportRuntime.__lhReportTimer = setInterval(tick, 15 * 60 * 1000);
	reportRuntime.__lhReportTimer.unref();
	tick();
}

export interface ScheduledReportRunResult {
	written: Array<{ scheduleId: string; periodKey: string; fileName: string; destinationFolder: string }>;
	skipped: Array<{ scheduleId: string; periodKey: string; reason: string }>;
	errors: Array<{ scheduleId: string; periodKey: string; destinationFolder: string; error: string }>;
}

export async function runDueScheduledReports(
	now = new Date(),
	dataDir = PATHS.data,
): Promise<ScheduledReportRunResult> {
	return serializeReportDelivery(dataDir, async () => {
		const today = toDateKey(now);
		const nowIso = now.toISOString();
		const initialState = getProgressReportsState();
		const result: ScheduledReportRunResult = { written: [], skipped: [], errors: [] };

		if (initialState.schedules.length === 0) return result;

		const templateMap = new Map(initialState.templates.map((t) => [t.id, t]));
		const deliveryPatches = new Map<
			string,
			{
				lastRunAt: string;
				lastSuccessAt?: string;
				lastPeriodKey?: string;
				lastFileName?: string;
				lastError?: string | null;
				generatedPeriodKeys?: Record<string, string>;
				expectedDestinationFolder?: string;
				expectedCadence?: ReportScheduleCadence;
				expectedFormat?: ReportFormat;
				expectedTemplateId?: string;
				expectedTemplateUpdatedAt?: string;
			}
		>();
		const newLogs: ReportDeliveryRecord[] = [];
		let mutated = false;

		for (const schedule of initialState.schedules) {
			if (!schedule.enabled) continue;
			const period = resolveCompletedSchedulePeriod(schedule.cadence, today);
			if (hasOwn(schedule.generatedPeriodKeys, period.periodKey)) {
				result.skipped.push({
					scheduleId: schedule.id,
					periodKey: period.periodKey,
					reason: "already_generated",
				});
				continue;
			}

			const template = templateMap.get(schedule.templateId);
			if (!template) {
				const errMsg = "Referenced report template is missing.";
				mutated = true;
				deliveryPatches.set(schedule.id, { lastRunAt: nowIso, lastError: errMsg });
				newLogs.push({
					id: `dlv_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
					scheduleId: schedule.id,
					templateId: schedule.templateId,
					periodKey: period.periodKey,
					format: schedule.format,
					destinationFolder: schedule.destinationFolder,
					status: "error",
					error: errMsg,
					at: nowIso,
				});
				result.errors.push({
					scheduleId: schedule.id,
					periodKey: period.periodKey,
					destinationFolder: schedule.destinationFolder,
					error: errMsg,
				});
				continue;
			}

			try {
				const canonicalFolder = validateDestinationFolder(schedule.destinationFolder, dataDir);
				const effectiveConfig: ReportConfig = {
					periodPreset: "custom",
					from: period.from,
					to: period.to,
					subjects: [...template.subjects],
					goalIds: [...template.goalIds],
					sections: [...template.sections],
					format: schedule.format,
					includePersonalProfile: template.includePersonalProfile,
					includePrivateJournal: template.includePrivateJournal,
					includePrivateJournalAttachments: template.includePrivateJournalAttachments,
				};
				const data = buildReportDataInternal(
					effectiveConfig,
					{
						preset: "custom",
						from: period.from,
						to: period.to,
						periodKey: period.periodKey,
						label: period.label,
					},
					now,
				);
				// Pass full schedule.id as non-truncated disambiguator so two schedules never collide on filename
				const rendered = await renderReportBytesFromData(data, schedule.format, template.name, schedule.id);

				// Re-check live SQLite state before writing in case schedule or template changed while rendering
				const liveState = getProgressReportsState();
				const liveSchedule = liveState.schedules.find((s) => s.id === schedule.id);
				const liveTemplate = liveState.templates.find((t) => t.id === schedule.templateId);
				if (!liveSchedule || !liveSchedule.enabled) {
					result.skipped.push({
						scheduleId: schedule.id,
						periodKey: period.periodKey,
						reason: "disabled_during_run",
					});
					continue;
				}
				if (hasOwn(liveSchedule.generatedPeriodKeys, period.periodKey)) {
					result.skipped.push({
						scheduleId: schedule.id,
						periodKey: period.periodKey,
						reason: "already_generated",
					});
					continue;
				}
				if (
					liveSchedule.destinationFolder !== canonicalFolder ||
					liveSchedule.cadence !== schedule.cadence ||
					liveSchedule.format !== schedule.format ||
					liveSchedule.templateId !== schedule.templateId ||
					!liveTemplate ||
					liveTemplate.updatedAt !== template.updatedAt
				) {
					result.skipped.push({
						scheduleId: schedule.id,
						periodKey: period.periodKey,
						reason: "schedule_changed_during_run",
					});
					continue;
				}

				const { finalName } = writeReportFileAtomically(canonicalFolder, rendered.filename, rendered.bytes, dataDir);

				mutated = true;
				deliveryPatches.set(schedule.id, {
					lastRunAt: nowIso,
					lastSuccessAt: nowIso,
					lastPeriodKey: period.periodKey,
					lastFileName: finalName,
					lastError: null,
					generatedPeriodKeys: { [period.periodKey]: nowIso },
					expectedDestinationFolder: canonicalFolder,
					expectedCadence: schedule.cadence,
					expectedFormat: schedule.format,
					expectedTemplateId: schedule.templateId,
					expectedTemplateUpdatedAt: template.updatedAt,
				});

				newLogs.push({
					id: `dlv_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
					scheduleId: schedule.id,
					templateId: template.id,
					periodKey: period.periodKey,
					format: schedule.format,
					destinationFolder: canonicalFolder,
					fileName: finalName,
					status: "written",
					at: nowIso,
				});
				result.written.push({
					scheduleId: schedule.id,
					periodKey: period.periodKey,
					fileName: finalName,
					destinationFolder: canonicalFolder,
				});
			} catch (err) {
				const errMsg = err instanceof Error ? err.message.slice(0, 500) : "Could not write scheduled report.";
				mutated = true;
				deliveryPatches.set(schedule.id, { lastRunAt: nowIso, lastError: errMsg });
				newLogs.push({
					id: `dlv_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
					scheduleId: schedule.id,
					templateId: template.id,
					periodKey: period.periodKey,
					format: schedule.format,
					destinationFolder: schedule.destinationFolder,
					status: "error",
					error: errMsg,
					at: nowIso,
				});
				result.errors.push({
					scheduleId: schedule.id,
					periodKey: period.periodKey,
					destinationFolder: schedule.destinationFolder,
					error: errMsg,
				});
			}
		}

		if (mutated) {
			withAppTransaction((db) => {
				const current = readProgressReports(db);
				const liveTemplateById = new Map(current.templates.map((t) => [t.id, t]));
				const mergedSchedules = current.schedules.map((s) => {
					const patch = deliveryPatches.get(s.id);
					if (!patch) return s;
					const liveTpl = liveTemplateById.get(s.templateId);
					// Only mark period generated if the live schedule AND template still match the exact delivered config
					const stillMatchesDeliveredConfig =
						patch.expectedDestinationFolder === undefined ||
						(s.destinationFolder === patch.expectedDestinationFolder &&
							s.cadence === patch.expectedCadence &&
							s.format === patch.expectedFormat &&
							s.templateId === patch.expectedTemplateId &&
							liveTpl?.updatedAt === patch.expectedTemplateUpdatedAt);
					// Preserve ALL live user configuration fields (enabled, destinationFolder, format, cadence, templateId)
					const next: ReportSchedule = {
						...s,
						lastRunAt: patch.lastRunAt,
						...(stillMatchesDeliveredConfig && patch.lastSuccessAt !== undefined
							? { lastSuccessAt: patch.lastSuccessAt }
							: {}),
						...(stillMatchesDeliveredConfig && patch.lastPeriodKey !== undefined
							? { lastPeriodKey: patch.lastPeriodKey }
							: {}),
						...(stillMatchesDeliveredConfig && patch.lastFileName !== undefined
							? { lastFileName: patch.lastFileName }
							: {}),
						updatedAt: compareReportIsoUtc(s.updatedAt, nowIso) > 0 ? s.updatedAt : nowIso,
						generatedPeriodKeys: capGeneratedPeriodKeys({
							...s.generatedPeriodKeys,
							...(stillMatchesDeliveredConfig ? (patch.generatedPeriodKeys ?? {}) : {}),
						}),
					};
					if (patch.lastError === null) {
						delete next.lastError;
					} else if (patch.lastError !== undefined) {
						next.lastError = patch.lastError;
					}
					return next;
				});
				const mergedLogs = [...newLogs, ...current.deliveryLog].slice(0, REPORT_DELIVERY_LOG_MAX);
				const nextUpdatedAt = compareReportIsoUtc(current.updatedAt, nowIso) > 0 ? current.updatedAt : nowIso;
				writeProgressReports(
					db,
					{
						...current,
						schedules: mergedSchedules,
						deliveryLog: mergedLogs,
					},
					nextUpdatedAt,
				);
			});
		}

		return result;
	});
}

// ============================================================================
// Overview & Mutations
// ============================================================================

export function getProgressReportsOverview(now = new Date()): ProgressReportsOverview {
	const today = toDateKey(now);
	const state = getProgressReportsState();
	const defaultConfig = createDefaultReportConfig();
	const defaultPreview = buildReportDataInternal(defaultConfig, null, now);

	const goals = stores.goalsStore.listGoals();
	const memory = getLearnerMemorySnapshot(now);
	const dailyState = projectionState(today);
	const subjectSet = new Set<string>();
	for (const g of goals) if (g.subject.trim()) subjectSet.add(g.subject.trim());
	for (const c of memory.competencies) if (!c.archived && c.subject.trim()) subjectSet.add(c.subject.trim());
	for (const e of dailyState.entries) if (e.subject?.trim()) subjectSet.add(e.subject.trim());

	return {
		today,
		state,
		defaultConfig,
		defaultPreview,
		availableSubjects: [...subjectSet].sort((a, b) => a.localeCompare(b)),
		availableGoals: goals.map((g) => ({ id: g.id, title: g.title, subject: g.subject })),
	};
}

const ALLOWED_SAVE_TEMPLATE_KEYS = new Set([
	"id",
	"name",
	"periodPreset",
	"from",
	"to",
	"subjects",
	"goalIds",
	"sections",
	"format",
	"includePersonalProfile",
	"includePrivateJournal",
	"includePrivateJournalAttachments",
]);

const ALLOWED_SAVE_SCHEDULE_KEYS = new Set([
	"id",
	"templateId",
	"cadence",
	"format",
	"destinationFolder",
	"enabled",
]);

export async function mutateProgressReports(
	raw: unknown,
	now = new Date(),
	dataDir = PATHS.data,
): Promise<ProgressReportsOverview & { runResult?: ScheduledReportRunResult; savedFileName?: string }> {
	if (!isPlainRecord(raw) || typeof raw.action !== "string") {
		throw new ProgressReportError("Expected a report action.");
	}
	const nowIso = now.toISOString();

	if (raw.action === "save_template") {
		assertAllowedKeys(raw, new Set(["action", "template"]), "save_template payload");
		if (!isPlainRecord(raw.template)) throw new ProgressReportError("Missing template object.");
		assertAllowedKeys(raw.template, ALLOWED_SAVE_TEMPLATE_KEYS, "template");

		if (typeof raw.template.name !== "string" || !raw.template.name.trim() || raw.template.name.trim().length > 120) {
			throw new ProgressReportError("Template name must be between 1 and 120 characters.");
		}
		if (raw.template.id !== undefined && !isSafeReportId(raw.template.id)) {
			throw new ProgressReportError("Invalid template ID.");
		}
		const configInput: Record<string, unknown> = {
			periodPreset: raw.template.periodPreset,
			...(raw.template.from !== undefined ? { from: raw.template.from } : {}),
			...(raw.template.to !== undefined ? { to: raw.template.to } : {}),
			subjects: raw.template.subjects,
			goalIds: raw.template.goalIds,
			sections: raw.template.sections,
			format: raw.template.format,
			includePersonalProfile: raw.template.includePersonalProfile ?? false,
			includePrivateJournal: raw.template.includePrivateJournal ?? false,
			includePrivateJournalAttachments: raw.template.includePrivateJournalAttachments ?? false,
		};
		const parsedConfig = parseReportConfig(configInput);
		if (!parsedConfig.ok) throw new ProgressReportError(parsedConfig.error);
		const templateInput = raw.template;
		const templateName = (templateInput.name as string).trim();
		const templateIdInput = typeof templateInput.id === "string" ? templateInput.id : undefined;

		withAppTransaction((db) => {
			const state = readProgressReports(db);
			const existingIdx = templateIdInput
				? state.templates.findIndex((t) => t.id === templateIdInput)
				: -1;
			if (existingIdx === -1 && state.templates.length >= REPORT_TEMPLATES_MAX_USER) {
				throw new ProgressReportError(`At most ${REPORT_TEMPLATES_MAX_USER} report templates can be saved.`);
			}
			const existing = existingIdx >= 0 ? state.templates[existingIdx]! : undefined;
			const nextTemplate: ReportTemplate = {
				id: existing?.id ?? (templateIdInput ?? `rpt_tpl_${randomUUID().replace(/-/g, "").slice(0, 12)}`),
				name: templateName,
				...parsedConfig.value,
				createdAt: existing?.createdAt ?? nowIso,
				updatedAt: nowIso,
			};
			const nextTemplates =
				existingIdx >= 0
					? state.templates.map((t, idx) => (idx === existingIdx ? nextTemplate : t))
					: [nextTemplate, ...state.templates];
			writeProgressReports(db, { ...state, templates: nextTemplates }, nowIso);
		});
		return getProgressReportsOverview(now);
	}

	if (raw.action === "delete_template") {
		assertAllowedKeys(raw, new Set(["action", "templateId"]), "delete_template payload");
		if (!isSafeReportId(raw.templateId)) throw new ProgressReportError("Invalid template ID.");
		const templateId = raw.templateId;
		withAppTransaction((db) => {
			const state = readProgressReports(db);
			if (!state.templates.some((t) => t.id === templateId)) {
				throw new ProgressReportError("Report template not found.", 404);
			}
			if (state.schedules.some((s) => s.templateId === templateId)) {
				throw new ProgressReportError("Delete or reassign schedules using this template first.");
			}
			writeProgressReports(
				db,
				{ ...state, templates: state.templates.filter((t) => t.id !== templateId) },
				nowIso,
			);
		});
		return getProgressReportsOverview(now);
	}

	if (raw.action === "save_schedule") {
		assertAllowedKeys(raw, new Set(["action", "schedule"]), "save_schedule payload");
		if (!isPlainRecord(raw.schedule)) throw new ProgressReportError("Missing schedule object.");
		assertAllowedKeys(raw.schedule, ALLOWED_SAVE_SCHEDULE_KEYS, "schedule");

		if (raw.schedule.id !== undefined && !isSafeReportId(raw.schedule.id)) {
			throw new ProgressReportError("Invalid schedule ID.");
		}
		if (!isSafeReportId(raw.schedule.templateId)) {
			throw new ProgressReportError("Choose a saved report template.");
		}
		if (typeof raw.schedule.cadence !== "string" || !CADENCE_SET.has(raw.schedule.cadence)) {
			throw new ProgressReportError("Choose a valid schedule cadence.");
		}
		if (typeof raw.schedule.format !== "string" || !FORMAT_SET.has(raw.schedule.format)) {
			throw new ProgressReportError("Choose a valid export format.");
		}
		if (typeof raw.schedule.enabled !== "boolean") {
			throw new ProgressReportError("Schedule enabled flag must be a boolean.");
		}
		if (typeof raw.schedule.destinationFolder !== "string") {
			throw new ProgressReportError("Choose a destination folder.");
		}

		// Validate destination folder strictly OUTSIDE profile dataDir & writable
		const canonicalFolder = validateDestinationFolder(raw.schedule.destinationFolder, dataDir);
		const scheduleInput = raw.schedule;

		withAppTransaction((db) => {
			const state = readProgressReports(db);
			if (!state.templates.some((t) => t.id === scheduleInput.templateId)) {
				throw new ProgressReportError("Selected report template does not exist.", 404);
			}
			const existingIdx =
				typeof scheduleInput.id === "string"
					? state.schedules.findIndex((s) => s.id === scheduleInput.id)
					: -1;
			if (existingIdx === -1 && state.schedules.length >= REPORT_SCHEDULES_MAX_USER) {
				throw new ProgressReportError(`At most ${REPORT_SCHEDULES_MAX_USER} report schedules can be saved.`);
			}
			const existing = existingIdx >= 0 ? state.schedules[existingIdx]! : undefined;
			const nextSchedule: ReportSchedule = {
				id: existing?.id ?? (typeof scheduleInput.id === "string" ? scheduleInput.id : `rpt_sch_${randomUUID().replace(/-/g, "").slice(0, 12)}`),
				templateId: scheduleInput.templateId as string,
				cadence: scheduleInput.cadence as ReportScheduleCadence,
				format: scheduleInput.format as ReportFormat,
				destinationFolder: canonicalFolder,
				enabled: scheduleInput.enabled as boolean,
				createdAt: existing?.createdAt ?? nowIso,
				updatedAt: nowIso,
				...(existing?.lastRunAt ? { lastRunAt: existing.lastRunAt } : {}),
				...(existing?.lastSuccessAt ? { lastSuccessAt: existing.lastSuccessAt } : {}),
				...(existing?.lastPeriodKey ? { lastPeriodKey: existing.lastPeriodKey } : {}),
				...(existing?.lastFileName ? { lastFileName: existing.lastFileName } : {}),
				generatedPeriodKeys: existing ? { ...existing.generatedPeriodKeys } : {},
			};
			const nextSchedules =
				existingIdx >= 0
					? state.schedules.map((s, idx) => (idx === existingIdx ? nextSchedule : s))
					: [nextSchedule, ...state.schedules];
			writeProgressReports(db, { ...state, schedules: nextSchedules }, nowIso);
		});
		return getProgressReportsOverview(now);
	}

	if (raw.action === "delete_schedule") {
		assertAllowedKeys(raw, new Set(["action", "scheduleId"]), "delete_schedule payload");
		if (!isSafeReportId(raw.scheduleId)) throw new ProgressReportError("Invalid schedule ID.");
		const scheduleId = raw.scheduleId;
		withAppTransaction((db) => {
			const state = readProgressReports(db);
			if (!state.schedules.some((s) => s.id === scheduleId)) {
				throw new ProgressReportError("Report schedule not found.", 404);
			}
			writeProgressReports(
				db,
				{ ...state, schedules: state.schedules.filter((s) => s.id !== scheduleId) },
				nowIso,
			);
		});
		return getProgressReportsOverview(now);
	}

	if (raw.action === "run_scheduled_now") {
		assertAllowedKeys(raw, new Set(["action"]), "run_scheduled_now payload");
		const runResult = await runDueScheduledReports(now, dataDir);
		return { ...getProgressReportsOverview(now), runResult };
	}

	if (raw.action === "save_report_to_folder") {
		assertAllowedKeys(raw, new Set(["action", "config", "destinationFolder", "name"]), "save_report_to_folder payload");
		if (typeof raw.destinationFolder !== "string") {
			throw new ProgressReportError("Choose a destination folder.");
		}
		if (raw.name !== undefined && (typeof raw.name !== "string" || raw.name.length > 120)) {
			throw new ProgressReportError("Report name must be a string up to 120 characters.");
		}
		const canonicalFolder = validateDestinationFolder(raw.destinationFolder, dataDir);
		const parsedConfig = parseReportConfig(raw.config);
		if (!parsedConfig.ok) throw new ProgressReportError(parsedConfig.error);

		const rendered = await renderProgressReportFile(parsedConfig.value, now, typeof raw.name === "string" ? raw.name : undefined);
		const { finalName } = writeReportFileAtomically(canonicalFolder, rendered.filename, rendered.bytes, dataDir);

		const logRec: ReportDeliveryRecord = {
			id: `dlv_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
			periodKey: rendered.data.period.periodKey,
			format: parsedConfig.value.format,
			destinationFolder: canonicalFolder,
			fileName: finalName,
			status: "written",
			at: nowIso,
		};
		withAppTransaction((db) => {
			const state = readProgressReports(db);
			writeProgressReports(
				db,
				{ ...state, deliveryLog: [logRec, ...state.deliveryLog].slice(0, REPORT_DELIVERY_LOG_MAX) },
				nowIso,
			);
		});
		return { ...getProgressReportsOverview(now), savedFileName: finalName };
	}

	throw new ProgressReportError(`Unknown report action: ${raw.action}`);
}
