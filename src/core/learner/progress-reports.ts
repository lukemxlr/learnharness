/**
 * E10 Local Progress Reports (Zone-3 pure, browser-safe).
 *
 * One canonical `ProgressReportData` model powers the live Preview and all five
 * export formats (PDF, CSV, Excel .xlsx, Markdown, JSON).
 *
 * Privacy defaults:
 * - Personal profile, private journal text, and private journal attachments are
 *   ALL excluded by default unless explicitly opted in.
 * - Private journal attachments require opting into the private journal as well.
 */

import { addDailyGoalDays, isValidDailyGoalDateKey } from "../daily-goal.ts";
import { weekStartMon, weekdayIndexMon0 } from "../activity/index-model.ts";

export const PROGRESS_REPORTS_VERSION = 1 as const;

export const REPORT_PERIOD_PRESETS = ["week", "month", "quarter", "half_year", "year", "custom"] as const;
export type ReportPeriodPreset = (typeof REPORT_PERIOD_PRESETS)[number];

export const REPORT_SECTIONS = [
	"study_time",
	"statistics",
	"milestones",
	"competencies",
	"exams",
	"errors",
	"reviews",
] as const;
export type ReportSection = (typeof REPORT_SECTIONS)[number];

export const REPORT_FORMATS = ["pdf", "csv", "xlsx", "markdown", "json"] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];

export const REPORT_SCHEDULE_CADENCES = ["weekly", "monthly", "quarterly", "half_yearly"] as const;
export type ReportScheduleCadence = (typeof REPORT_SCHEDULE_CADENCES)[number];

export const REPORT_TEMPLATES_MAX_USER = 30;
export const REPORT_TEMPLATES_MAX_STORAGE = 100;
export const REPORT_SCHEDULES_MAX_USER = 20;
export const REPORT_SCHEDULES_MAX_STORAGE = 100;
export const REPORT_GENERATED_KEYS_MAX = 500;
export const REPORT_DELIVERY_LOG_MAX = 100;

export const REPORT_SECTION_LABELS: Record<ReportSection, string> = {
	study_time: "Study time",
	statistics: "Statistics",
	milestones: "Milestones",
	competencies: "Competencies",
	exams: "Mock exams",
	errors: "Errors & recovery",
	reviews: "Period reviews",
};

export const REPORT_FORMAT_LABELS: Record<ReportFormat, string> = {
	pdf: "PDF",
	csv: "CSV",
	xlsx: "Excel (.xlsx)",
	markdown: "Markdown",
	json: "JSON",
};

export const REPORT_CADENCE_LABELS: Record<ReportScheduleCadence, string> = {
	weekly: "Weekly (completed week)",
	monthly: "Monthly (completed month)",
	quarterly: "Quarterly (completed quarter)",
	half_yearly: "Half-yearly (completed half-year)",
};

export interface ReportConfig {
	periodPreset: ReportPeriodPreset;
	from?: string;
	to?: string;
	subjects: string[];
	goalIds: string[];
	sections: ReportSection[];
	format: ReportFormat;
	includePersonalProfile: boolean;
	includePrivateJournal: boolean;
	includePrivateJournalAttachments: boolean;
}

export interface ReportTemplate extends ReportConfig {
	id: string;
	name: string;
	createdAt: string;
	updatedAt: string;
}

export interface ReportSchedule {
	id: string;
	templateId: string;
	cadence: ReportScheduleCadence;
	format: ReportFormat;
	destinationFolder: string;
	enabled: boolean;
	createdAt: string;
	updatedAt: string;
	lastRunAt?: string;
	lastSuccessAt?: string;
	lastPeriodKey?: string;
	lastFileName?: string;
	lastError?: string;
	generatedPeriodKeys: Record<string, string>;
}

export interface ReportDeliveryRecord {
	id: string;
	scheduleId?: string;
	templateId?: string;
	periodKey: string;
	format: ReportFormat;
	destinationFolder: string;
	fileName?: string;
	status: "written" | "error";
	error?: string;
	at: string;
}

export interface ProgressReportsState {
	version: typeof PROGRESS_REPORTS_VERSION;
	updatedAt: string;
	templates: ReportTemplate[];
	schedules: ReportSchedule[];
	deliveryLog: ReportDeliveryRecord[];
}

export interface ReportStudyTimeDay {
	date: string;
	totalMinutes: number;
	goalMinutes: number | null;
	goalMet: boolean;
	bySubjectMinutes: Record<string, number>;
}

export interface ReportStudyTimeSection {
	totalMinutes: number;
	activeDays: number;
	averageMinutesPerActiveDay: number;
	bySubjectMinutes: Record<string, number>;
	days: ReportStudyTimeDay[];
}

export interface ReportStatisticsSection {
	totalMinutes: number;
	activeDays: number;
	dailyGoalMetDays: number;
	longestActiveRunInPeriod: number;
	independentProofsCount: number;
	setbacksCount: number;
	examsInPeriodCount: number;
	profileCurrentStreak: number;
	profileLongestStreak: number;
}

export interface ReportMilestoneGoalRow {
	goalId: string;
	title: string;
	subject: string;
	earnedWeight: number;
	totalWeight: number;
	percent: number | null;
	openRequirements: string[];
}

export interface ReportCompetencyRow {
	id: string;
	subject: string;
	title: string;
	status: string;
	proofsInPeriod: number;
	setbacksInPeriod: number;
}

export interface ReportExamRow {
	id: string;
	title: string;
	subject: string;
	status: string;
	date: string;
	scorePercent: number | null;
	durationMinutes: number | null;
}

export interface ReportErrorRow {
	id: string;
	kind: "watchpoint" | "error_note";
	subject: string;
	title: string;
	causes: string[];
	recoveryStatus: "open" | "awaiting_confirmation" | "overcome" | "unrated";
	updatedAt: string;
}

export interface ReportReviewRow {
	id: string;
	periodKey: string;
	cadence: "weekly" | "monthly";
	from: string;
	to: string;
	totalMinutes: number;
	activeDays: number;
	independentProofCount: number;
	sharedReflections: Array<{ date: string; title: string; excerpt: string }>;
}

export interface ReportPersonalProfileSection {
	dailyGoalMinutes?: number;
	backgroundKind?: string;
	goals: string[];
	freeformNotes?: string;
	activeStrategies: Array<{ description: string; scopeKind: string; subjects: string[] }>;
}

export interface ReportPrivateJournalEntry {
	id: string;
	date: string;
	title: string;
	body: string;
	subject?: string;
	insights?: string;
	difficulties?: string;
	attachments?: Array<{ id: string; kind: string; label: string }>;
}

export interface ProgressReportData {
	version: typeof PROGRESS_REPORTS_VERSION;
	generatedAt: string;
	period: {
		preset: ReportPeriodPreset;
		from: string;
		to: string;
		periodKey: string;
		label: string;
	};
	filters: {
		subjects: string[];
		goalIds: string[];
		sections: ReportSection[];
	};
	privacy: {
		includePersonalProfile: boolean;
		includePrivateJournal: boolean;
		includePrivateJournalAttachments: boolean;
	};
	studyTime?: ReportStudyTimeSection;
	statistics?: ReportStatisticsSection;
	milestones?: ReportMilestoneGoalRow[];
	competencies?: ReportCompetencyRow[];
	exams?: ReportExamRow[];
	errors?: ReportErrorRow[];
	reviews?: ReportReviewRow[];
	personalProfile?: ReportPersonalProfileSection;
	privateJournal?: ReportPrivateJournalEntry[];
}

export interface ProgressReportsOverview {
	today: string;
	state: ProgressReportsState;
	defaultConfig: ReportConfig;
	defaultPreview: ProgressReportData;
	availableSubjects: string[];
	availableGoals: Array<{ id: string; title: string; subject: string }>;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SAFE_ID_RE = /^[a-zA-Z0-9_:-]{1,96}$/;
const STRICT_ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const PERIOD_PRESET_SET = new Set<string>(REPORT_PERIOD_PRESETS);
const SECTION_SET = new Set<string>(REPORT_SECTIONS);
const FORMAT_SET = new Set<string>(REPORT_FORMATS);
const CADENCE_SET = new Set<string>(REPORT_SCHEDULE_CADENCES);

const ALLOWED_CONFIG_KEYS = new Set([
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

const ALLOWED_TEMPLATE_KEYS = new Set([
	...ALLOWED_CONFIG_KEYS,
	"id",
	"name",
	"createdAt",
	"updatedAt",
]);

const ALLOWED_SCHEDULE_KEYS = new Set([
	"id",
	"templateId",
	"cadence",
	"format",
	"destinationFolder",
	"enabled",
	"createdAt",
	"updatedAt",
	"lastRunAt",
	"lastSuccessAt",
	"lastPeriodKey",
	"lastFileName",
	"lastError",
	"generatedPeriodKeys",
]);

const ALLOWED_DELIVERY_KEYS = new Set([
	"id",
	"scheduleId",
	"templateId",
	"periodKey",
	"format",
	"destinationFolder",
	"fileName",
	"status",
	"error",
	"at",
]);

const ALLOWED_STATE_KEYS = new Set(["version", "updatedAt", "templates", "schedules", "deliveryLog"]);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOwn(obj: object, key: string): boolean {
	return Object.prototype.hasOwnProperty.call(obj, key);
}

function unknownKey(obj: Record<string, unknown>, allowed: ReadonlySet<string>): string | null {
	for (const key of Object.keys(obj)) {
		if (FORBIDDEN_KEYS.has(key) || !allowed.has(key)) return key;
	}
	return null;
}

export function isStrictReportIsoUtc(value: unknown): value is string {
	if (typeof value !== "string" || !STRICT_ISO_UTC_RE.test(value)) return false;
	const ms = Date.parse(value);
	if (!Number.isFinite(ms)) return false;
	return new Date(ms).toISOString().startsWith(value.slice(0, 19));
}

export function isSafeReportId(value: unknown): value is string {
	return typeof value === "string" && SAFE_ID_RE.test(value) && !FORBIDDEN_KEYS.has(value);
}

export function isValidSchedulePeriodKey(value: unknown): value is string {
	if (typeof value !== "string" || FORBIDDEN_KEYS.has(value)) return false;
	const weekMatch = /^week:(\d{4}-\d{2}-\d{2})$/.exec(value);
	if (weekMatch) {
		const dk = weekMatch[1]!;
		return isValidDailyGoalDateKey(dk) && weekdayIndexMon0(dk) === 0;
	}
	const monthMatch = /^month:(\d{4})-(\d{2})$/.exec(value);
	if (monthMatch) {
		const year = Number(monthMatch[1]);
		const month = Number(monthMatch[2]);
		return year >= 1970 && year <= 2100 && month >= 1 && month <= 12;
	}
	const quarterMatch = /^quarter:(\d{4})-Q([1-4])$/.exec(value);
	if (quarterMatch) {
		const year = Number(quarterMatch[1]);
		return year >= 1970 && year <= 2100;
	}
	const halfMatch = /^half_year:(\d{4})-H([1-2])$/.exec(value);
	if (halfMatch) {
		const year = Number(halfMatch[1]);
		return year >= 1970 && year <= 2100;
	}
	return false;
}

function isValidDeliveryPeriodKey(value: unknown): value is string {
	if (isValidSchedulePeriodKey(value)) return true;
	if (typeof value !== "string" || FORBIDDEN_KEYS.has(value)) return false;
	const customMatch = /^custom:(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(value);
	if (customMatch) {
		const from = customMatch[1]!;
		const to = customMatch[2]!;
		return isValidDailyGoalDateKey(from) && isValidDailyGoalDateKey(to) && from <= to && to <= addDailyGoalDays(from, 365);
	}
	const rollingMatch = /^rolling:(week|month|quarter|half_year|year):(\d{4}-\d{2}-\d{2})$/.exec(value);
	if (rollingMatch) {
		return isValidDailyGoalDateKey(rollingMatch[2]!);
	}
	return false;
}

export function createDefaultReportConfig(): ReportConfig {
	return {
		periodPreset: "month",
		subjects: [],
		goalIds: [],
		sections: [...REPORT_SECTIONS],
		format: "pdf",
		includePersonalProfile: false,
		includePrivateJournal: false,
		includePrivateJournalAttachments: false,
	};
}

export function createDefaultProgressReportsState(nowIso = new Date().toISOString()): ProgressReportsState {
	const updatedAt = isStrictReportIsoUtc(nowIso) ? nowIso : new Date().toISOString();
	return {
		version: PROGRESS_REPORTS_VERSION,
		updatedAt,
		templates: [],
		schedules: [],
		deliveryLog: [],
	};
}

export function parseReportConfig(raw: unknown): ParseResult<ReportConfig> {
	if (!isPlainRecord(raw)) return { ok: false, error: "Report configuration must be an object." };
	const extra = unknownKey(raw, ALLOWED_CONFIG_KEYS);
	if (extra !== null) return { ok: false, error: `Unknown report configuration field: ${JSON.stringify(extra)}` };

	if (typeof raw.periodPreset !== "string" || !PERIOD_PRESET_SET.has(raw.periodPreset)) {
		return { ok: false, error: "Choose a valid report period preset." };
	}
	const periodPreset = raw.periodPreset as ReportPeriodPreset;

	let from: string | undefined;
	let to: string | undefined;
	if (periodPreset === "custom") {
		if (typeof raw.from !== "string" || typeof raw.to !== "string") {
			return { ok: false, error: "Custom report period requires start and end dates." };
		}
		if (!isValidDailyGoalDateKey(raw.from) || !isValidDailyGoalDateKey(raw.to)) {
			return { ok: false, error: "Custom report dates must be valid YYYY-MM-DD calendar dates." };
		}
		if (raw.from > raw.to || raw.to > addDailyGoalDays(raw.from, 365)) {
			return { ok: false, error: "Custom report period must be between 1 and 366 days." };
		}
		from = raw.from;
		to = raw.to;
	} else if (raw.from !== undefined || raw.to !== undefined) {
		return { ok: false, error: "Start and end dates are only valid for custom periods." };
	}

	if (!Array.isArray(raw.subjects) || raw.subjects.length > 50) {
		return { ok: false, error: "Subjects filter must be a list of up to 50 subjects." };
	}
	const subjects: string[] = [];
	const seenSubjects = new Set<string>();
	for (const item of raw.subjects) {
		if (typeof item !== "string") return { ok: false, error: "Each subject must be a string." };
		const trimmed = item.trim();
		if (!trimmed || trimmed.length > 80 || /^[,;\s]+$/.test(trimmed)) {
			return { ok: false, error: "Subject names cannot be empty or punctuation-only." };
		}
		const lower = trimmed.toLowerCase();
		if (!seenSubjects.has(lower)) {
			seenSubjects.add(lower);
			subjects.push(trimmed);
		}
	}

	if (!Array.isArray(raw.goalIds) || raw.goalIds.length > 50) {
		return { ok: false, error: "Goal IDs filter must be a list of up to 50 IDs." };
	}
	const goalIds: string[] = [];
	const seenGoals = new Set<string>();
	for (const item of raw.goalIds) {
		if (!isSafeReportId(item)) return { ok: false, error: "Each goal ID must be a valid identifier." };
		if (!seenGoals.has(item)) {
			seenGoals.add(item);
			goalIds.push(item);
		}
	}

	if (!Array.isArray(raw.sections) || raw.sections.length === 0 || raw.sections.length > REPORT_SECTIONS.length) {
		return { ok: false, error: "Select at least one report section." };
	}
	const sections: ReportSection[] = [];
	const seenSections = new Set<string>();
	for (const sec of raw.sections) {
		if (typeof sec !== "string" || !SECTION_SET.has(sec)) {
			return { ok: false, error: `Unknown report section: ${String(sec)}` };
		}
		if (!seenSections.has(sec)) {
			seenSections.add(sec);
			sections.push(sec as ReportSection);
		}
	}

	if (typeof raw.format !== "string" || !FORMAT_SET.has(raw.format)) {
		return { ok: false, error: "Choose a supported report format (pdf, csv, xlsx, markdown, json)." };
	}
	const format = raw.format as ReportFormat;

	const includePersonalProfile = raw.includePersonalProfile === undefined ? false : raw.includePersonalProfile;
	const includePrivateJournal = raw.includePrivateJournal === undefined ? false : raw.includePrivateJournal;
	const includePrivateJournalAttachments =
		raw.includePrivateJournalAttachments === undefined ? false : raw.includePrivateJournalAttachments;

	if (
		typeof includePersonalProfile !== "boolean" ||
		typeof includePrivateJournal !== "boolean" ||
		typeof includePrivateJournalAttachments !== "boolean"
	) {
		return { ok: false, error: "Privacy opt-in flags must be booleans." };
	}
	if (includePrivateJournalAttachments && !includePrivateJournal) {
		return { ok: false, error: "Private journal attachments can only be included when the private journal is also included." };
	}

	return {
		ok: true,
		value: {
			periodPreset,
			...(from ? { from, to } : {}),
			subjects,
			goalIds,
			sections,
			format,
			includePersonalProfile,
			includePrivateJournal,
			includePrivateJournalAttachments,
		},
	};
}

export function parseReportTemplate(raw: unknown): ParseResult<ReportTemplate> {
	if (!isPlainRecord(raw)) return { ok: false, error: "Report template must be an object." };
	const extra = unknownKey(raw, ALLOWED_TEMPLATE_KEYS);
	if (extra !== null) return { ok: false, error: `Unknown report template field: ${JSON.stringify(extra)}` };

	if (!isSafeReportId(raw.id)) return { ok: false, error: "Invalid template ID." };
	if (typeof raw.name !== "string" || !raw.name.trim() || raw.name.trim().length > 120) {
		return { ok: false, error: "Template name must be between 1 and 120 characters." };
	}
	if (!isStrictReportIsoUtc(raw.createdAt) || !isStrictReportIsoUtc(raw.updatedAt)) {
		return { ok: false, error: "Template timestamps must be valid ISO-8601 UTC strings." };
	}
	if (
		typeof raw.includePersonalProfile !== "boolean" ||
		typeof raw.includePrivateJournal !== "boolean" ||
		typeof raw.includePrivateJournalAttachments !== "boolean"
	) {
		return { ok: false, error: "Template privacy flags must be explicit booleans." };
	}

	const configRaw: Record<string, unknown> = {
		periodPreset: raw.periodPreset,
		...(raw.from !== undefined ? { from: raw.from } : {}),
		...(raw.to !== undefined ? { to: raw.to } : {}),
		subjects: raw.subjects,
		goalIds: raw.goalIds,
		sections: raw.sections,
		format: raw.format,
		includePersonalProfile: raw.includePersonalProfile,
		includePrivateJournal: raw.includePrivateJournal,
		includePrivateJournalAttachments: raw.includePrivateJournalAttachments,
	};
	const parsedConfig = parseReportConfig(configRaw);
	if (!parsedConfig.ok) return parsedConfig;

	return {
		ok: true,
		value: {
			id: raw.id,
			name: raw.name.trim(),
			...parsedConfig.value,
			createdAt: raw.createdAt,
			updatedAt: raw.updatedAt,
		},
	};
}

export function parseReportSchedule(raw: unknown): ParseResult<ReportSchedule> {
	if (!isPlainRecord(raw)) return { ok: false, error: "Report schedule must be an object." };
	const extra = unknownKey(raw, ALLOWED_SCHEDULE_KEYS);
	if (extra !== null) return { ok: false, error: `Unknown report schedule field: ${JSON.stringify(extra)}` };

	if (!isSafeReportId(raw.id)) return { ok: false, error: "Invalid schedule ID." };
	if (!isSafeReportId(raw.templateId)) return { ok: false, error: "Invalid schedule template ID." };
	if (typeof raw.cadence !== "string" || !CADENCE_SET.has(raw.cadence)) {
		return { ok: false, error: "Choose a valid schedule cadence." };
	}
	if (typeof raw.format !== "string" || !FORMAT_SET.has(raw.format)) {
		return { ok: false, error: "Choose a valid schedule export format." };
	}
	if (
		typeof raw.destinationFolder !== "string" ||
		!raw.destinationFolder.trim() ||
		raw.destinationFolder.length > 500 ||
		raw.destinationFolder.includes("\0")
	) {
		return { ok: false, error: "Destination folder must be a valid non-empty path." };
	}
	if (typeof raw.enabled !== "boolean") return { ok: false, error: "Schedule enabled flag must be a boolean." };
	if (!isStrictReportIsoUtc(raw.createdAt) || !isStrictReportIsoUtc(raw.updatedAt)) {
		return { ok: false, error: "Schedule timestamps must be valid ISO-8601 UTC strings." };
	}
	if (raw.lastRunAt !== undefined && !isStrictReportIsoUtc(raw.lastRunAt)) {
		return { ok: false, error: "Schedule lastRunAt must be a valid ISO-8601 UTC string." };
	}
	if (raw.lastSuccessAt !== undefined && !isStrictReportIsoUtc(raw.lastSuccessAt)) {
		return { ok: false, error: "Schedule lastSuccessAt must be a valid ISO-8601 UTC string." };
	}
	if (raw.lastPeriodKey !== undefined && !isValidSchedulePeriodKey(raw.lastPeriodKey)) {
		return { ok: false, error: "Schedule lastPeriodKey is invalid." };
	}
	if (
		raw.lastFileName !== undefined &&
		(typeof raw.lastFileName !== "string" ||
			!raw.lastFileName.trim() ||
			raw.lastFileName.length > 200 ||
			/[/\\]/.test(raw.lastFileName))
	) {
		return { ok: false, error: "Schedule lastFileName is invalid." };
	}
	if (raw.lastError !== undefined && (typeof raw.lastError !== "string" || raw.lastError.length > 500)) {
		return { ok: false, error: "Schedule lastError must be a string up to 500 characters." };
	}
	if (!isPlainRecord(raw.generatedPeriodKeys)) {
		return { ok: false, error: "Schedule generatedPeriodKeys must be an object." };
	}
	const keys = Object.keys(raw.generatedPeriodKeys);
	if (keys.length > REPORT_GENERATED_KEYS_MAX) {
		return { ok: false, error: `Schedule generatedPeriodKeys exceeds ${REPORT_GENERATED_KEYS_MAX} entries.` };
	}
	const generatedPeriodKeys: Record<string, string> = {};
	for (const key of keys) {
		if (!isValidSchedulePeriodKey(key)) {
			return { ok: false, error: `Invalid generated period key: ${JSON.stringify(key)}` };
		}
		const ts = raw.generatedPeriodKeys[key];
		if (!isStrictReportIsoUtc(ts)) {
			return { ok: false, error: `Invalid timestamp for generated period key ${key}.` };
		}
		generatedPeriodKeys[key] = ts;
	}

	return {
		ok: true,
		value: {
			id: raw.id,
			templateId: raw.templateId,
			cadence: raw.cadence as ReportScheduleCadence,
			format: raw.format as ReportFormat,
			destinationFolder: raw.destinationFolder.trim(),
			enabled: raw.enabled,
			createdAt: raw.createdAt,
			updatedAt: raw.updatedAt,
			...(raw.lastRunAt !== undefined ? { lastRunAt: raw.lastRunAt } : {}),
			...(raw.lastSuccessAt !== undefined ? { lastSuccessAt: raw.lastSuccessAt } : {}),
			...(raw.lastPeriodKey !== undefined ? { lastPeriodKey: raw.lastPeriodKey } : {}),
			...(raw.lastFileName !== undefined ? { lastFileName: raw.lastFileName.trim() } : {}),
			...(raw.lastError !== undefined ? { lastError: raw.lastError } : {}),
			generatedPeriodKeys,
		},
	};
}

export function parseReportDeliveryRecord(raw: unknown): ParseResult<ReportDeliveryRecord> {
	if (!isPlainRecord(raw)) return { ok: false, error: "Delivery log record must be an object." };
	const extra = unknownKey(raw, ALLOWED_DELIVERY_KEYS);
	if (extra !== null) return { ok: false, error: `Unknown delivery log field: ${JSON.stringify(extra)}` };

	if (!isSafeReportId(raw.id)) return { ok: false, error: "Invalid delivery record ID." };
	if (raw.scheduleId !== undefined && !isSafeReportId(raw.scheduleId)) {
		return { ok: false, error: "Invalid delivery record scheduleId." };
	}
	if (raw.templateId !== undefined && !isSafeReportId(raw.templateId)) {
		return { ok: false, error: "Invalid delivery record templateId." };
	}
	if (!isValidDeliveryPeriodKey(raw.periodKey)) {
		return { ok: false, error: "Invalid delivery record periodKey." };
	}
	if (typeof raw.format !== "string" || !FORMAT_SET.has(raw.format)) {
		return { ok: false, error: "Invalid delivery record format." };
	}
	if (
		typeof raw.destinationFolder !== "string" ||
		!raw.destinationFolder.trim() ||
		raw.destinationFolder.length > 500 ||
		raw.destinationFolder.includes("\0")
	) {
		return { ok: false, error: "Invalid delivery record destinationFolder." };
	}
	if (
		raw.fileName !== undefined &&
		(typeof raw.fileName !== "string" || !raw.fileName.trim() || raw.fileName.length > 200 || /[/\\]/.test(raw.fileName))
	) {
		return { ok: false, error: "Invalid delivery record fileName." };
	}
	if (raw.status !== "written" && raw.status !== "error") {
		return { ok: false, error: "Invalid delivery record status." };
	}
	if (raw.error !== undefined && (typeof raw.error !== "string" || raw.error.length > 500)) {
		return { ok: false, error: "Invalid delivery record error." };
	}
	if (!isStrictReportIsoUtc(raw.at)) {
		return { ok: false, error: "Delivery record timestamp must be valid ISO-8601 UTC." };
	}

	return {
		ok: true,
		value: {
			id: raw.id,
			...(raw.scheduleId !== undefined ? { scheduleId: raw.scheduleId } : {}),
			...(raw.templateId !== undefined ? { templateId: raw.templateId } : {}),
			periodKey: raw.periodKey,
			format: raw.format as ReportFormat,
			destinationFolder: raw.destinationFolder.trim(),
			...(raw.fileName !== undefined ? { fileName: raw.fileName.trim() } : {}),
			status: raw.status,
			...(raw.error !== undefined ? { error: raw.error } : {}),
			at: raw.at,
		},
	};
}

export function parseProgressReportsState(
	raw: unknown,
): { ok: true; state: ProgressReportsState } | { ok: false; error: string } {
	if (!isPlainRecord(raw)) return { ok: false, error: "progress_reports must be a JSON object." };
	const extra = unknownKey(raw, ALLOWED_STATE_KEYS);
	if (extra !== null) return { ok: false, error: `Unknown progress_reports field: ${JSON.stringify(extra)}` };
	if (raw.version !== PROGRESS_REPORTS_VERSION) {
		return { ok: false, error: `progress_reports.version must be ${PROGRESS_REPORTS_VERSION}` };
	}
	if (!isStrictReportIsoUtc(raw.updatedAt)) {
		return { ok: false, error: "progress_reports.updatedAt must be a valid ISO-8601 UTC timestamp." };
	}
	if (!Array.isArray(raw.templates) || raw.templates.length > REPORT_TEMPLATES_MAX_STORAGE) {
		return { ok: false, error: `progress_reports.templates must be an array of at most ${REPORT_TEMPLATES_MAX_STORAGE} items.` };
	}
	const templates: ReportTemplate[] = [];
	const templateIds = new Set<string>();
	for (const item of raw.templates) {
		const parsed = parseReportTemplate(item);
		if (!parsed.ok) return { ok: false, error: parsed.error };
		if (templateIds.has(parsed.value.id)) {
			return { ok: false, error: `Duplicate report template ID: ${parsed.value.id}` };
		}
		templateIds.add(parsed.value.id);
		templates.push(parsed.value);
	}

	if (!Array.isArray(raw.schedules) || raw.schedules.length > REPORT_SCHEDULES_MAX_STORAGE) {
		return { ok: false, error: `progress_reports.schedules must be an array of at most ${REPORT_SCHEDULES_MAX_STORAGE} items.` };
	}
	const schedules: ReportSchedule[] = [];
	const scheduleIds = new Set<string>();
	for (const item of raw.schedules) {
		const parsed = parseReportSchedule(item);
		if (!parsed.ok) return { ok: false, error: parsed.error };
		if (scheduleIds.has(parsed.value.id)) {
			return { ok: false, error: `Duplicate report schedule ID: ${parsed.value.id}` };
		}
		if (!templateIds.has(parsed.value.templateId)) {
			return { ok: false, error: `Report schedule ${parsed.value.id} references unknown template ${parsed.value.templateId}.` };
		}
		scheduleIds.add(parsed.value.id);
		schedules.push(parsed.value);
	}

	if (!Array.isArray(raw.deliveryLog) || raw.deliveryLog.length > REPORT_DELIVERY_LOG_MAX) {
		return { ok: false, error: `progress_reports.deliveryLog must be an array of at most ${REPORT_DELIVERY_LOG_MAX} items.` };
	}
	const deliveryLog: ReportDeliveryRecord[] = [];
	const logIds = new Set<string>();
	for (const item of raw.deliveryLog) {
		const parsed = parseReportDeliveryRecord(item);
		if (!parsed.ok) return { ok: false, error: parsed.error };
		if (logIds.has(parsed.value.id)) {
			return { ok: false, error: `Duplicate delivery log ID: ${parsed.value.id}` };
		}
		logIds.add(parsed.value.id);
		deliveryLog.push(parsed.value);
	}

	return {
		ok: true,
		state: {
			version: PROGRESS_REPORTS_VERSION,
			updatedAt: raw.updatedAt,
			templates,
			schedules,
			deliveryLog,
		},
	};
}

export function sanitizeProgressReportsState(raw: unknown): ProgressReportsState {
	const parsed = parseProgressReportsState(raw);
	return parsed.ok ? parsed.state : createDefaultProgressReportsState();
}

export function compareReportIsoUtc(a: string, b: string): number {
	const diff = Date.parse(a) - Date.parse(b);
	if (Number.isFinite(diff) && diff !== 0) return diff;
	return 0;
}

export function capGeneratedPeriodKeys(
	keys: Readonly<Record<string, string>>,
	max = REPORT_GENERATED_KEYS_MAX,
): Record<string, string> {
	const entries = Object.entries(keys);
	if (entries.length <= max) {
		const out: Record<string, string> = {};
		for (const [k, v] of entries) out[k] = v;
		return out;
	}
	const sorted = entries
		.sort((x, y) => compareReportIsoUtc(y[1], x[1]) || y[0].localeCompare(x[0]))
		.slice(0, max);
	const out: Record<string, string> = {};
	for (const [k, v] of sorted) out[k] = v;
	return out;
}

function mergeGeneratedKeys(a: Record<string, string>, b: Record<string, string>): Record<string, string> {
	const entries = new Map<string, string>();
	for (const [k, v] of Object.entries(a)) {
		entries.set(k, v);
	}
	for (const [k, v] of Object.entries(b)) {
		const existing = entries.get(k);
		if (!existing || compareReportIsoUtc(v, existing) < 0) entries.set(k, v);
	}
	return capGeneratedPeriodKeys(Object.fromEntries(entries), REPORT_GENERATED_KEYS_MAX);
}

export function mergeProgressReportsStates(
	local: ProgressReportsState,
	incoming: ProgressReportsState,
): ProgressReportsState {
	const templateMap = new Map<string, ReportTemplate>();
	for (const t of local.templates) templateMap.set(t.id, t);
	for (const t of incoming.templates) {
		const prev = templateMap.get(t.id);
		// Strictly chronological comparison; exact millisecond ties keep local (never re-enabling older privacy opt-ins)
		if (!prev || compareReportIsoUtc(t.updatedAt, prev.updatedAt) > 0) templateMap.set(t.id, t);
	}
	const templates = [...templateMap.values()]
		.sort((a, b) => compareReportIsoUtc(b.updatedAt, a.updatedAt) || a.id.localeCompare(b.id))
		.slice(0, REPORT_TEMPLATES_MAX_STORAGE);
	const keptTemplateIds = new Set(templates.map((t) => t.id));

	const scheduleMap = new Map<string, ReportSchedule>();
	for (const s of local.schedules) {
		if (keptTemplateIds.has(s.templateId)) scheduleMap.set(s.id, s);
	}
	for (const s of incoming.schedules) {
		if (!keptTemplateIds.has(s.templateId)) continue;
		const prev = scheduleMap.get(s.id);
		if (!prev) {
			scheduleMap.set(s.id, { ...s, generatedPeriodKeys: capGeneratedPeriodKeys(s.generatedPeriodKeys) });
		} else {
			const winner = compareReportIsoUtc(s.updatedAt, prev.updatedAt) > 0 ? s : prev;
			scheduleMap.set(s.id, {
				...winner,
				generatedPeriodKeys: mergeGeneratedKeys(prev.generatedPeriodKeys, s.generatedPeriodKeys),
			});
		}
	}
	const schedules = [...scheduleMap.values()]
		.sort((a, b) => compareReportIsoUtc(b.updatedAt, a.updatedAt) || a.id.localeCompare(b.id))
		.slice(0, REPORT_SCHEDULES_MAX_STORAGE);

	const logMap = new Map<string, ReportDeliveryRecord>();
	for (const rec of local.deliveryLog) logMap.set(rec.id, rec);
	for (const rec of incoming.deliveryLog) {
		if (!logMap.has(rec.id)) logMap.set(rec.id, rec);
	}
	const deliveryLog = [...logMap.values()]
		.sort((a, b) => compareReportIsoUtc(b.at, a.at) || a.id.localeCompare(b.id))
		.slice(0, REPORT_DELIVERY_LOG_MAX);

	const updatedAt = compareReportIsoUtc(incoming.updatedAt, local.updatedAt) > 0 ? incoming.updatedAt : local.updatedAt;
	return {
		version: PROGRESS_REPORTS_VERSION,
		updatedAt,
		templates,
		schedules,
		deliveryLog,
	};
}

function pad2(n: number): string {
	return String(n).padStart(2, "0");
}

function lastDayOfMonth(year: number, month1Based: number): string {
	const d = new Date(Date.UTC(year, month1Based, 0));
	return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export interface ResolvedReportPeriod {
	preset: ReportPeriodPreset;
	from: string;
	to: string;
	periodKey: string;
	label: string;
}

export function resolveReportDateRange(config: ReportConfig, todayDateKey: string): ResolvedReportPeriod {
	if (config.periodPreset === "custom" && config.from && config.to) {
		return {
			preset: "custom",
			from: config.from,
			to: config.to,
			periodKey: `custom:${config.from}..${config.to}`,
			label: `${config.from} to ${config.to}`,
		};
	}
	const daysBack: Record<Exclude<ReportPeriodPreset, "custom">, number> = {
		week: 6,
		month: 29,
		quarter: 89,
		half_year: 179,
		year: 364,
	};
	const preset = config.periodPreset === "custom" ? "month" : config.periodPreset;
	const from = addDailyGoalDays(todayDateKey, -daysBack[preset]);
	const to = todayDateKey;
	return {
		preset,
		from,
		to,
		periodKey: `rolling:${preset}:${to}`,
		label: `${from} to ${to}`,
	};
}

export interface CompletedSchedulePeriod {
	cadence: ReportScheduleCadence;
	periodKey: string;
	from: string;
	to: string;
	label: string;
}

export function resolveCompletedSchedulePeriod(
	cadence: ReportScheduleCadence,
	todayDateKey: string,
): CompletedSchedulePeriod {
	const year = Number(todayDateKey.slice(0, 4));
	const month = Number(todayDateKey.slice(5, 7));

	if (cadence === "weekly") {
		const thisMon = weekStartMon(todayDateKey);
		const from = addDailyGoalDays(thisMon, -7);
		const to = addDailyGoalDays(thisMon, -1);
		return {
			cadence,
			periodKey: `week:${from}`,
			from,
			to,
			label: `Week ${from} to ${to}`,
		};
	}

	if (cadence === "monthly") {
		const prevYear = month === 1 ? year - 1 : year;
		const prevMonth = month === 1 ? 12 : month - 1;
		const ym = `${prevYear}-${pad2(prevMonth)}`;
		return {
			cadence,
			periodKey: `month:${ym}`,
			from: `${ym}-01`,
			to: lastDayOfMonth(prevYear, prevMonth),
			label: `Month ${ym}`,
		};
	}

	if (cadence === "quarterly") {
		const currentQuarter = Math.floor((month - 1) / 3) + 1;
		const prevYear = currentQuarter === 1 ? year - 1 : year;
		const prevQuarter = currentQuarter === 1 ? 4 : currentQuarter - 1;
		const startMonth = (prevQuarter - 1) * 3 + 1;
		const endMonth = startMonth + 2;
		return {
			cadence,
			periodKey: `quarter:${prevYear}-Q${prevQuarter}`,
			from: `${prevYear}-${pad2(startMonth)}-01`,
			to: lastDayOfMonth(prevYear, endMonth),
			label: `Quarter ${prevYear}-Q${prevQuarter}`,
		};
	}

	// half_yearly: H1 = Jan–Jun, H2 = Jul–Dec
	const inSecondHalf = month >= 7;
	const targetYear = inSecondHalf ? year : year - 1;
	const targetHalf = inSecondHalf ? 1 : 2;
	const from = targetHalf === 1 ? `${targetYear}-01-01` : `${targetYear}-07-01`;
	const to = targetHalf === 1 ? `${targetYear}-06-30` : `${targetYear}-12-31`;
	return {
		cadence,
		periodKey: `half_year:${targetYear}-H${targetHalf}`,
		from,
		to,
		label: `Half-year ${targetYear}-H${targetHalf}`,
	};
}

export function reportFileExtension(format: ReportFormat): string {
	switch (format) {
		case "pdf":
			return "pdf";
		case "csv":
			return "csv";
		case "xlsx":
			return "xlsx";
		case "markdown":
			return "md";
		case "json":
			return "json";
	}
}

export function reportMimeType(format: ReportFormat): string {
	switch (format) {
		case "pdf":
			return "application/pdf";
		case "csv":
			return "text/csv; charset=utf-8";
		case "xlsx":
			return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
		case "markdown":
			return "text/markdown; charset=utf-8";
		case "json":
			return "application/json; charset=utf-8";
	}
}

export function buildReportFilename(
	periodKey: string,
	format: ReportFormat,
	slug?: string,
	disambiguator?: string,
): string {
	const safePeriod = periodKey.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
	const safeSlug = slug
		? slug
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, "-")
				.replace(/-+/g, "-")
				.replace(/^-|-$/g, "")
				.slice(0, 32)
		: "";
	const safeDisambig = disambiguator
		? disambiguator
				.toLowerCase()
				.replace(/[^a-z0-9_-]+/g, "-")
				.replace(/-+/g, "-")
				.replace(/^-|-$/g, "")
				.slice(0, 48)
		: "";
	const parts = ["learnharness-report"];
	if (safeSlug) parts.push(safeSlug);
	if (safeDisambig) parts.push(safeDisambig);
	parts.push(safePeriod);
	return `${parts.join("-")}.${reportFileExtension(format)}`;
}

// ============================================================================
// Canonical Formatters — all consume the exact same `ProgressReportData`
// ============================================================================

export function formatProgressReportJson(data: ProgressReportData): string {
	return `${JSON.stringify(data, null, 2)}\n`;
}

export function formatProgressReportMarkdown(data: ProgressReportData): string {
	const lines: string[] = [];
	lines.push(`# LearnHarness Progress Report`);
	lines.push("");
	lines.push(`- **Period:** ${data.period.from} to ${data.period.to} (${data.period.periodKey})`);
	lines.push(`- **Generated at:** ${data.generatedAt}`);
	lines.push(`- **Subjects:** ${data.filters.subjects.length > 0 ? data.filters.subjects.join(", ") : "All subjects"}`);
	lines.push(
		`- **Privacy:** Personal profile ${data.privacy.includePersonalProfile ? "included" : "excluded"} · Private journal ${data.privacy.includePrivateJournal ? "included" : "excluded"}`,
	);
	lines.push("");

	if (data.studyTime) {
		lines.push("## Study time");
		lines.push("");
		lines.push(`- **Total minutes:** ${data.studyTime.totalMinutes}`);
		lines.push(`- **Active days:** ${data.studyTime.activeDays}`);
		lines.push(`- **Average minutes / active day:** ${data.studyTime.averageMinutesPerActiveDay}`);
		const subjectEntries = Object.entries(data.studyTime.bySubjectMinutes).sort((a, b) => b[1] - a[1]);
		if (subjectEntries.length > 0) {
			lines.push("");
			lines.push("| Subject | Minutes |");
			lines.push("|---|---:|");
			for (const [subject, mins] of subjectEntries) {
				lines.push(`| ${subject.replace(/\|/g, "\\|")} | ${mins} |`);
			}
		}
		lines.push("");
	}

	if (data.statistics) {
		lines.push("## Statistics");
		lines.push("");
		lines.push(`- **Daily goal met days:** ${data.statistics.dailyGoalMetDays}`);
		lines.push(`- **Longest active run in period:** ${data.statistics.longestActiveRunInPeriod} days`);
		lines.push(`- **Independent proofs in period:** ${data.statistics.independentProofsCount}`);
		lines.push(`- **Setbacks in period:** ${data.statistics.setbacksCount}`);
		lines.push(`- **Exams in period:** ${data.statistics.examsInPeriodCount}`);
		lines.push(`- **Profile streak (current / best):** ${data.statistics.profileCurrentStreak} / ${data.statistics.profileLongestStreak} days`);
		lines.push("");
	}

	if (data.milestones) {
		lines.push("## Milestones");
		lines.push("");
		if (data.milestones.length === 0) {
			lines.push("No learning goals with milestones in scope.");
		} else {
			lines.push("| Goal | Subject | Progress | Earned / Total | Open requirements |");
			lines.push("|---|---|---:|---:|---|");
			for (const row of data.milestones) {
				const pct = row.percent === null ? "—" : `${row.percent}%`;
				const open = row.openRequirements.length > 0 ? row.openRequirements.join("; ") : "None";
				lines.push(
					`| ${row.title.replace(/\|/g, "\\|")} | ${row.subject.replace(/\|/g, "\\|")} | ${pct} | ${row.earnedWeight}/${row.totalWeight} | ${open.replace(/\|/g, "\\|")} |`,
				);
			}
		}
		lines.push("");
	}

	if (data.competencies) {
		lines.push("## Competencies");
		lines.push("");
		if (data.competencies.length === 0) {
			lines.push("No competencies in scope.");
		} else {
			lines.push("| Subject | Competency | Status | Proofs (period) | Setbacks (period) |");
			lines.push("|---|---|---|---:|---:|");
			for (const c of data.competencies) {
				lines.push(
					`| ${c.subject.replace(/\|/g, "\\|")} | ${c.title.replace(/\|/g, "\\|")} | ${c.status} | ${c.proofsInPeriod} | ${c.setbacksInPeriod} |`,
				);
			}
		}
		lines.push("");
	}

	if (data.exams) {
		lines.push("## Mock exams");
		lines.push("");
		if (data.exams.length === 0) {
			lines.push("No mock exams in this period.");
		} else {
			lines.push("| Date | Title | Subject | Status | Score |");
			lines.push("|---|---|---|---|---:|");
			for (const ex of data.exams) {
				const score = ex.scorePercent === null ? "—" : `${ex.scorePercent}%`;
				lines.push(
					`| ${ex.date} | ${ex.title.replace(/\|/g, "\\|")} | ${ex.subject.replace(/\|/g, "\\|")} | ${ex.status} | ${score} |`,
				);
			}
		}
		lines.push("");
	}

	if (data.errors) {
		lines.push("## Errors & recovery");
		lines.push("");
		if (data.errors.length === 0) {
			lines.push("No recorded errors or active watchpoints in scope.");
		} else {
			lines.push("| Subject | Item | Causes | Recovery |");
			lines.push("|---|---|---|---|");
			for (const err of data.errors) {
				lines.push(
					`| ${err.subject.replace(/\|/g, "\\|")} | ${err.title.replace(/\|/g, "\\|")} | ${err.causes.join(", ").replace(/\|/g, "\\|") || "—"} | ${err.recoveryStatus} |`,
				);
			}
		}
		lines.push("");
	}

	if (data.reviews) {
		lines.push("## Period reviews");
		lines.push("");
		if (data.reviews.length === 0) {
			lines.push("No completed weekly or monthly reviews overlapping this period.");
		} else {
			for (const rev of data.reviews) {
				lines.push(`### ${rev.periodKey} (${rev.from} to ${rev.to})`);
				lines.push(`- Minutes: ${rev.totalMinutes} · Active days: ${rev.activeDays} · Independent proofs: ${rev.independentProofCount}`);
				for (const refl of rev.sharedReflections) {
					lines.push(`- Shared reflection (${refl.date} · ${refl.title}): ${refl.excerpt}`);
				}
			}
		}
		lines.push("");
	}

	if (data.personalProfile) {
		lines.push("## Personal profile (explicitly included)");
		lines.push("");
		if (data.personalProfile.dailyGoalMinutes !== undefined) {
			lines.push(`- **Daily goal:** ${data.personalProfile.dailyGoalMinutes} min`);
		}
		if (data.personalProfile.backgroundKind) {
			lines.push(`- **Background:** ${data.personalProfile.backgroundKind}`);
		}
		if (data.personalProfile.goals.length > 0) {
			lines.push(`- **Goals:** ${data.personalProfile.goals.join(", ")}`);
		}
		if (data.personalProfile.freeformNotes) {
			lines.push(`- **Notes:** ${data.personalProfile.freeformNotes}`);
		}
		for (const strat of data.personalProfile.activeStrategies) {
			lines.push(`- **Strategy (${strat.scopeKind}):** ${strat.description}`);
		}
		lines.push("");
	}

	if (data.privateJournal) {
		lines.push("## Private journal (explicitly included)");
		lines.push("");
		if (data.privateJournal.length === 0) {
			lines.push("No private journal entries in this period.");
		} else {
			for (const entry of data.privateJournal) {
				lines.push(`### ${entry.date} — ${entry.title}`);
				lines.push(entry.body);
				if (entry.insights) lines.push(`- Insights: ${entry.insights}`);
				if (entry.difficulties) lines.push(`- Difficulties: ${entry.difficulties}`);
				if (entry.attachments && entry.attachments.length > 0) {
					lines.push(`- Attachments: ${entry.attachments.map((a) => `${a.label} (${a.kind})`).join(", ")}`);
				}
				lines.push("");
			}
		}
	}

	return lines.join("\n").trimEnd() + "\n";
}

function escapeCsvCell(value: string | number | null | undefined): string {
	if (value === null || value === undefined) return "";
	if (typeof value === "number") return String(value);
	let s = String(value);
	// Neutralize spreadsheet formula injection
	if (/^[=+\-@\t\r]/.test(s)) {
		s = "'" + s;
	}
	if (/[",\r\n]/.test(s)) {
		return `"${s.replace(/"/g, '""')}"`;
	}
	return s;
}

export function formatProgressReportCsv(data: ProgressReportData): string {
	const rows: Array<Array<string | number>> = [
		["section", "category", "item", "metric", "value", "detail"],
		["meta", "period", data.period.periodKey, "from_to", `${data.period.from}..${data.period.to}`, data.generatedAt],
	];

	if (data.studyTime) {
		rows.push(["study_time", "summary", "Total study time", "total_minutes", data.studyTime.totalMinutes, `active_days=${data.studyTime.activeDays}`]);
		rows.push(["study_time", "summary", "Active days", "active_days", data.studyTime.activeDays, `avg_minutes=${data.studyTime.averageMinutesPerActiveDay}`]);
		for (const [subject, mins] of Object.entries(data.studyTime.bySubjectMinutes).sort((a, b) => b[1] - a[1])) {
			rows.push(["study_time", "subject", subject, "minutes", mins, ""]);
		}
		for (const day of data.studyTime.days) {
			if (day.totalMinutes > 0 || day.goalMet) {
				rows.push(["study_time", "day", day.date, "minutes", day.totalMinutes, day.goalMet ? "goal_met" : ""]);
			}
		}
	}

	if (data.statistics) {
		rows.push(["statistics", "summary", "Daily goal met days", "count", data.statistics.dailyGoalMetDays, ""]);
		rows.push(["statistics", "summary", "Longest active run", "days", data.statistics.longestActiveRunInPeriod, ""]);
		rows.push(["statistics", "summary", "Independent proofs", "count", data.statistics.independentProofsCount, ""]);
		rows.push(["statistics", "summary", "Setbacks", "count", data.statistics.setbacksCount, ""]);
		rows.push(["statistics", "summary", "Exams in period", "count", data.statistics.examsInPeriodCount, ""]);
		rows.push(["statistics", "streak", "Profile streak", "current_days", data.statistics.profileCurrentStreak, `best=${data.statistics.profileLongestStreak}`]);
	}

	if (data.milestones) {
		for (const m of data.milestones) {
			rows.push([
				"milestones",
				m.subject,
				m.title,
				"percent",
				m.percent === null ? "" : m.percent,
				`${m.earnedWeight}/${m.totalWeight}; open=${m.openRequirements.join("; ") || "none"}`,
			]);
		}
	}

	if (data.competencies) {
		for (const c of data.competencies) {
			rows.push(["competencies", c.subject, c.title, "status", c.status, `proofs=${c.proofsInPeriod}; setbacks=${c.setbacksInPeriod}`]);
		}
	}

	if (data.exams) {
		for (const ex of data.exams) {
			rows.push(["exams", ex.subject, ex.title, "score_percent", ex.scorePercent === null ? "" : ex.scorePercent, `${ex.date}; status=${ex.status}`]);
		}
	}

	if (data.errors) {
		for (const err of data.errors) {
			rows.push(["errors", err.subject, err.title, "recovery", err.recoveryStatus, err.causes.join("; ")]);
		}
	}

	if (data.reviews) {
		for (const rev of data.reviews) {
			rows.push(["reviews", rev.cadence, rev.periodKey, "minutes", rev.totalMinutes, `${rev.from}..${rev.to}; proofs=${rev.independentProofCount}`]);
			for (const refl of rev.sharedReflections) {
				rows.push(["reviews", "shared_reflection", refl.title, "date", refl.date, refl.excerpt]);
			}
		}
	}

	if (data.personalProfile) {
		if (data.personalProfile.dailyGoalMinutes !== undefined) {
			rows.push(["personal_profile", "preference", "Daily goal", "minutes", data.personalProfile.dailyGoalMinutes, ""]);
		}
		if (data.personalProfile.backgroundKind) {
			rows.push(["personal_profile", "background", "Background", "kind", data.personalProfile.backgroundKind, ""]);
		}
		if (data.personalProfile.goals.length > 0) {
			rows.push(["personal_profile", "goals", "Personal goals", "list", data.personalProfile.goals.join("; "), ""]);
		}
		if (data.personalProfile.freeformNotes) {
			rows.push(["personal_profile", "notes", "Freeform notes", "text", data.personalProfile.freeformNotes, ""]);
		}
		for (const s of data.personalProfile.activeStrategies) {
			rows.push(["personal_profile", "strategy", s.description, "scope", s.scopeKind, s.subjects.join("; ")]);
		}
	}

	if (data.privateJournal) {
		for (const entry of data.privateJournal) {
			const attDetail = entry.attachments?.map((a) => `${a.label} (${a.kind})`).join("; ") ?? "";
			rows.push(["private_journal", entry.date, entry.title, "body", entry.body, attDetail]);
			if (entry.insights) {
				rows.push(["private_journal", entry.date, entry.title, "insights", entry.insights, ""]);
			}
			if (entry.difficulties) {
				rows.push(["private_journal", entry.date, entry.title, "difficulties", entry.difficulties, ""]);
			}
		}
	}

	return rows.map((row) => row.map(escapeCsvCell).join(",")).join("\r\n") + "\r\n";
}

// ============================================================================
// Pure OpenXML (.xlsx) entry builder (zipped on server with fflate)
// ============================================================================

function xmlEscape(value: string): string {
	// Strip XML 1.0 illegal control characters first
	const cleaned = value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "");
	return cleaned
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

function xlsxColName(index0: number): string {
	let n = index0 + 1;
	let out = "";
	while (n > 0) {
		const rem = (n - 1) % 26;
		out = String.fromCharCode(65 + rem) + out;
		n = Math.floor((n - 1) / 26);
	}
	return out;
}

function buildWorksheetXml(rows: Array<Array<string | number | null | undefined>>): string {
	const rowXml: string[] = [];
	for (let r = 0; r < rows.length; r++) {
		const cells = rows[r]!;
		const cellXml: string[] = [];
		for (let c = 0; c < cells.length; c++) {
			const val = cells[c];
			if (val === null || val === undefined || val === "") continue;
			const ref = `${xlsxColName(c)}${r + 1}`;
			if (typeof val === "number" && Number.isFinite(val)) {
				cellXml.push(`<c r="${ref}" t="n"><v>${val}</v></c>`);
			} else {
				let text = String(val);
				if (/^[=+\-@\t\r]/.test(text)) text = "'" + text;
				cellXml.push(`<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(text)}</t></is></c>`);
			}
		}
		rowXml.push(`<row r="${r + 1}">${cellXml.join("")}</row>`);
	}
	return (
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
		`<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
		`<sheetData>${rowXml.join("")}</sheetData>` +
		`</worksheet>`
	);
}

export function buildProgressReportXlsxEntries(data: ProgressReportData): Record<string, string> {
	const sheets: Array<{ name: string; rows: Array<Array<string | number | null | undefined>> }> = [];

	const summaryRows: Array<Array<string | number | null | undefined>> = [
		["Field", "Value"],
		["Period", `${data.period.from} to ${data.period.to}`],
		["Period key", data.period.periodKey],
		["Generated at", data.generatedAt],
		["Subjects", data.filters.subjects.length > 0 ? data.filters.subjects.join(", ") : "All"],
		["Personal profile included", data.privacy.includePersonalProfile ? "Yes" : "No"],
		["Private journal included", data.privacy.includePrivateJournal ? "Yes" : "No"],
	];
	if (data.studyTime) {
		summaryRows.push(["Total study minutes", data.studyTime.totalMinutes]);
		summaryRows.push(["Active days", data.studyTime.activeDays]);
		summaryRows.push(["Average minutes per active day", data.studyTime.averageMinutesPerActiveDay]);
	}
	if (data.statistics) {
		summaryRows.push(["Daily goal met days", data.statistics.dailyGoalMetDays]);
		summaryRows.push(["Longest active run in period (days)", data.statistics.longestActiveRunInPeriod]);
		summaryRows.push(["Independent proofs in period", data.statistics.independentProofsCount]);
		summaryRows.push(["Setbacks in period", data.statistics.setbacksCount]);
		summaryRows.push(["Exams in period", data.statistics.examsInPeriodCount]);
		summaryRows.push(["Profile current streak", data.statistics.profileCurrentStreak]);
		summaryRows.push(["Profile longest streak", data.statistics.profileLongestStreak]);
	}
	sheets.push({ name: "Summary", rows: summaryRows });

	if (data.studyTime) {
		const rows: Array<Array<string | number>> = [["Subject", "Minutes"]];
		for (const [sub, mins] of Object.entries(data.studyTime.bySubjectMinutes).sort((a, b) => b[1] - a[1])) {
			rows.push([sub, mins]);
		}
		rows.push(["", ""]);
		rows.push(["Date", "Total minutes"]);
		for (const day of data.studyTime.days) {
			if (day.totalMinutes > 0 || day.goalMet) rows.push([day.date, day.totalMinutes]);
		}
		sheets.push({ name: "Study Time", rows });
	}

	if (data.milestones) {
		sheets.push({
			name: "Milestones",
			rows: [
				["Goal", "Subject", "Earned", "Total", "Percent", "Open Requirements"],
				...data.milestones.map((m) => [
					m.title,
					m.subject,
					m.earnedWeight,
					m.totalWeight,
					m.percent,
					m.openRequirements.join("; "),
				]),
			],
		});
	}

	if (data.competencies) {
		sheets.push({
			name: "Competencies",
			rows: [
				["Subject", "Competency", "Status", "Proofs in period", "Setbacks in period"],
				...data.competencies.map((c) => [c.subject, c.title, c.status, c.proofsInPeriod, c.setbacksInPeriod]),
			],
		});
	}

	if (data.exams) {
		sheets.push({
			name: "Exams",
			rows: [
				["Date", "Title", "Subject", "Status", "Score %", "Duration (min)"],
				...data.exams.map((ex) => [ex.date, ex.title, ex.subject, ex.status, ex.scorePercent, ex.durationMinutes]),
			],
		});
	}

	if (data.errors) {
		sheets.push({
			name: "Errors",
			rows: [
				["Kind", "Subject", "Title", "Causes", "Recovery Status", "Updated"],
				...data.errors.map((e) => [e.kind, e.subject, e.title, e.causes.join("; "), e.recoveryStatus, e.updatedAt]),
			],
		});
	}

	if (data.reviews) {
		sheets.push({
			name: "Reviews",
			rows: [
				["Period key", "Cadence", "From", "To", "Minutes", "Active days", "Proofs", "Shared Reflections"],
				...data.reviews.map((r) => [
					r.periodKey,
					r.cadence,
					r.from,
					r.to,
					r.totalMinutes,
					r.activeDays,
					r.independentProofCount,
					r.sharedReflections.map((s) => `${s.date}: ${s.title} — ${s.excerpt}`).join(" | "),
				]),
			],
		});
	}

	if (data.personalProfile) {
		sheets.push({
			name: "Personal Profile",
			rows: [
				["Field", "Value"],
				["Daily goal (min)", data.personalProfile.dailyGoalMinutes ?? ""],
				["Background", data.personalProfile.backgroundKind ?? ""],
				["Goals", data.personalProfile.goals.join(", ")],
				["Freeform notes", data.personalProfile.freeformNotes ?? ""],
				...data.personalProfile.activeStrategies.map((s) => [`Strategy (${s.scopeKind})`, s.description]),
			],
		});
	}

	if (data.privateJournal) {
		sheets.push({
			name: "Private Journal",
			rows: [
				["Date", "Title", "Body", "Subject", "Insights", "Difficulties", "Attachments"],
				...data.privateJournal.map((j) => [
					j.date,
					j.title,
					j.body,
					j.subject ?? "",
					j.insights ?? "",
					j.difficulties ?? "",
					j.attachments?.map((a) => `${a.label} (${a.kind})`).join("; ") ?? "",
				]),
			],
		});
	}

	const entries: Record<string, string> = {};
	const sheetOverrides: string[] = [];
	const workbookSheets: string[] = [];
	const workbookRels: string[] = [];

	sheets.forEach((sheet, idx) => {
		const num = idx + 1;
		const sheetPath = `xl/worksheets/sheet${num}.xml`;
		entries[sheetPath] = buildWorksheetXml(sheet.rows);
		sheetOverrides.push(
			`<Override PartName="/${sheetPath}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
		);
		workbookSheets.push(`<sheet name="${xmlEscape(sheet.name.slice(0, 31))}" sheetId="${num}" r:id="rId${num}"/>`);
		workbookRels.push(
			`<Relationship Id="rId${num}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${num}.xml"/>`,
		);
	});

	const styleRelId = sheets.length + 1;
	workbookRels.push(
		`<Relationship Id="rId${styleRelId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
	);

	entries["[Content_Types].xml"] =
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
		`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
		`<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
		`<Default Extension="xml" ContentType="application/xml"/>` +
		`<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
		`<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
		sheetOverrides.join("") +
		`</Types>`;

	entries["_rels/.rels"] =
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
		`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
		`<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
		`</Relationships>`;

	entries["xl/workbook.xml"] =
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
		`<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
		`<sheets>${workbookSheets.join("")}</sheets>` +
		`</workbook>`;

	entries["xl/_rels/workbook.xml.rels"] =
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
		`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
		workbookRels.join("") +
		`</Relationships>`;

	entries["xl/styles.xml"] =
		`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
		`<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
		`<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>` +
		`<fills count="1"><fill><patternFill patternType="none"/></fill></fills>` +
		`<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
		`<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
		`<cellXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs>` +
		`</styleSheet>`;

	return entries;
}

// ============================================================================
// Printable HTML (for Chromium PDF) + Pure PDF-1.4 Fallback
// ============================================================================

function htmlEscape(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}

export function formatProgressReportHtml(data: ProgressReportData): string {
	const blocks: string[] = [];

	if (data.studyTime) {
		const subjectRows = Object.entries(data.studyTime.bySubjectMinutes)
			.sort((a, b) => b[1] - a[1])
			.map(([sub, mins]) => `<tr><td>${htmlEscape(sub)}</td><td class="num">${mins} min</td></tr>`)
			.join("");
		blocks.push(
			`<section><h2>Study time</h2>` +
				`<div class="kpis">` +
				`<div class="kpi"><span>Total minutes</span><strong>${data.studyTime.totalMinutes}</strong></div>` +
				`<div class="kpi"><span>Active days</span><strong>${data.studyTime.activeDays}</strong></div>` +
				`<div class="kpi"><span>Avg / active day</span><strong>${data.studyTime.averageMinutesPerActiveDay} min</strong></div>` +
				`</div>` +
				(subjectRows ? `<table><thead><tr><th>Subject</th><th class="num">Minutes</th></tr></thead><tbody>${subjectRows}</tbody></table>` : "") +
				`</section>`,
		);
	}

	if (data.statistics) {
		blocks.push(
			`<section><h2>Statistics</h2>` +
				`<div class="kpis">` +
				`<div class="kpi"><span>Daily goal met</span><strong>${data.statistics.dailyGoalMetDays} days</strong></div>` +
				`<div class="kpi"><span>Longest run</span><strong>${data.statistics.longestActiveRunInPeriod} days</strong></div>` +
				`<div class="kpi"><span>Independent proofs</span><strong>${data.statistics.independentProofsCount}</strong></div>` +
				`<div class="kpi"><span>Setbacks</span><strong>${data.statistics.setbacksCount}</strong></div>` +
				`<div class="kpi"><span>Exams in period</span><strong>${data.statistics.examsInPeriodCount}</strong></div>` +
				`<div class="kpi"><span>Profile streak</span><strong>${data.statistics.profileCurrentStreak} / ${data.statistics.profileLongestStreak} days</strong></div>` +
				`</div></section>`,
		);
	}

	if (data.milestones) {
		const rows = data.milestones
			.map(
				(m) =>
					`<tr><td>${htmlEscape(m.title)}</td><td>${htmlEscape(m.subject)}</td><td class="num">${m.percent === null ? "—" : `${m.percent}%`}</td><td>${htmlEscape(m.openRequirements.join("; ") || "None")}</td></tr>`,
			)
			.join("");
		blocks.push(
			`<section><h2>Milestones</h2>` +
				(rows
					? `<table><thead><tr><th>Goal</th><th>Subject</th><th class="num">Progress</th><th>Open requirements</th></tr></thead><tbody>${rows}</tbody></table>`
					: `<p class="muted">No milestones in scope.</p>`) +
				`</section>`,
		);
	}

	if (data.competencies) {
		const rows = data.competencies
			.map(
				(c) =>
					`<tr><td>${htmlEscape(c.subject)}</td><td>${htmlEscape(c.title)}</td><td>${htmlEscape(c.status)}</td><td class="num">${c.proofsInPeriod}</td><td class="num">${c.setbacksInPeriod}</td></tr>`,
			)
			.join("");
		blocks.push(
			`<section><h2>Competencies</h2>` +
				(rows
					? `<table><thead><tr><th>Subject</th><th>Competency</th><th>Status</th><th class="num">Proofs</th><th class="num">Setbacks</th></tr></thead><tbody>${rows}</tbody></table>`
					: `<p class="muted">No competencies in scope.</p>`) +
				`</section>`,
		);
	}

	if (data.exams) {
		const rows = data.exams
			.map(
				(ex) =>
					`<tr><td>${htmlEscape(ex.date)}</td><td>${htmlEscape(ex.title)}</td><td>${htmlEscape(ex.subject)}</td><td>${htmlEscape(ex.status)}</td><td class="num">${ex.scorePercent === null ? "—" : `${ex.scorePercent}%`}</td></tr>`,
			)
			.join("");
		blocks.push(
			`<section><h2>Mock exams</h2>` +
				(rows
					? `<table><thead><tr><th>Date</th><th>Exam</th><th>Subject</th><th>Status</th><th class="num">Score</th></tr></thead><tbody>${rows}</tbody></table>`
					: `<p class="muted">No mock exams in this period.</p>`) +
				`</section>`,
		);
	}

	if (data.errors) {
		const rows = data.errors
			.map(
				(err) =>
					`<tr><td>${htmlEscape(err.subject)}</td><td>${htmlEscape(err.title)}</td><td>${htmlEscape(err.causes.join(", ") || "—")}</td><td>${htmlEscape(err.recoveryStatus)}</td></tr>`,
			)
			.join("");
		blocks.push(
			`<section><h2>Errors &amp; recovery</h2>` +
				(rows
					? `<table><thead><tr><th>Subject</th><th>Item</th><th>Causes</th><th>Recovery</th></tr></thead><tbody>${rows}</tbody></table>`
					: `<p class="muted">No errors in scope.</p>`) +
				`</section>`,
		);
	}

	if (data.reviews) {
		const items = data.reviews
			.map(
				(rev) =>
					`<div class="card"><strong>${htmlEscape(rev.periodKey)}</strong> (${htmlEscape(rev.from)} to ${htmlEscape(rev.to)}) · ${rev.totalMinutes} min · ${rev.activeDays} active days · ${rev.independentProofCount} proofs` +
					(rev.sharedReflections.length > 0
						? `<ul>${rev.sharedReflections.map((r) => `<li>${htmlEscape(r.date)} — ${htmlEscape(r.title)}: ${htmlEscape(r.excerpt)}</li>`).join("")}</ul>`
						: "") +
					`</div>`,
			)
			.join("");
		blocks.push(
			`<section><h2>Period reviews</h2>${items || `<p class="muted">No completed reviews overlapping this period.</p>`}</section>`,
		);
	}

	if (data.personalProfile) {
		const stratList =
			data.personalProfile.activeStrategies.length > 0
				? `<ul>${data.personalProfile.activeStrategies
						.map(
							(s) =>
								`<li><strong>${htmlEscape(s.scopeKind)}${s.subjects.length > 0 ? ` (${htmlEscape(s.subjects.join(", "))})` : ""}:</strong> ${htmlEscape(s.description)}</li>`,
						)
						.join("")}</ul>`
				: "";
		blocks.push(
			`<section><h2>Personal profile (included by request)</h2>` +
				`<p>Daily goal: ${data.personalProfile.dailyGoalMinutes ?? "—"} min · Background: ${htmlEscape(data.personalProfile.backgroundKind ?? "—")}</p>` +
				(data.personalProfile.goals.length > 0
					? `<p><strong>Goals:</strong> ${htmlEscape(data.personalProfile.goals.join(", "))}</p>`
					: "") +
				(data.personalProfile.freeformNotes ? `<p>${htmlEscape(data.personalProfile.freeformNotes)}</p>` : "") +
				stratList +
				`</section>`,
		);
	}

	if (data.privateJournal) {
		const items = data.privateJournal
			.map(
				(e) =>
					`<div class="card"><strong>${htmlEscape(e.date)} — ${htmlEscape(e.title)}</strong><p>${htmlEscape(e.body)}</p>` +
					(e.insights ? `<p><strong>Insights:</strong> ${htmlEscape(e.insights)}</p>` : "") +
					(e.difficulties ? `<p><strong>Difficulties:</strong> ${htmlEscape(e.difficulties)}</p>` : "") +
					(e.attachments && e.attachments.length > 0
						? `<p class="muted">Attachments: ${htmlEscape(e.attachments.map((a) => `${a.label} (${a.kind})`).join(", "))}</p>`
						: "") +
					`</div>`,
			)
			.join("");
		blocks.push(`<section><h2>Private journal (included by request)</h2>${items || `<p class="muted">No entries.</p>`}</section>`);
	}

	return (
		`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>LearnHarness Progress Report</title>` +
		`<style>` +
		`body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111827;margin:0;padding:0;font-size:12px;line-height:1.45;}` +
		`header{border-bottom:2px solid #111827;padding-bottom:10px;margin-bottom:16px;}` +
		`h1{font-size:20px;margin:0 0 6px;}h2{font-size:14px;margin:16px 0 8px;border-bottom:1px solid #e5e7eb;padding-bottom:4px;}` +
		`.meta{color:#4b5563;font-size:11px;}.muted{color:#6b7280;}` +
		`.kpis{display:flex;gap:12px;flex-wrap:wrap;margin:8px 0 12px;}` +
		`.kpi{border:1px solid #e5e7eb;border-radius:6px;padding:8px 10px;min-width:110px;}` +
		`.kpi span{display:block;font-size:10px;color:#6b7280;text-transform:uppercase;}.kpi strong{font-size:15px;}` +
		`table{width:100%;border-collapse:collapse;margin:8px 0;}th,td{border-bottom:1px solid #e5e7eb;padding:5px 6px;text-align:left;vertical-align:top;}` +
		`th{font-size:11px;color:#374151;background:#f9fafb;}.num{text-align:right;white-space:nowrap;}` +
		`.card{border:1px solid #e5e7eb;border-radius:6px;padding:8px 10px;margin:6px 0;page-break-inside:avoid;}` +
		`</style></head><body>` +
		`<header><h1>LearnHarness Progress Report</h1>` +
		`<div class="meta">Period: ${htmlEscape(data.period.from)} to ${htmlEscape(data.period.to)} (${htmlEscape(data.period.periodKey)}) · Generated: ${htmlEscape(data.generatedAt)}</div>` +
		`<div class="meta">Subjects: ${htmlEscape(data.filters.subjects.length > 0 ? data.filters.subjects.join(", ") : "All")} · Personal profile: ${data.privacy.includePersonalProfile ? "Included" : "Excluded"} · Private journal: ${data.privacy.includePrivateJournal ? "Included" : "Excluded"}</div>` +
		`</header>${blocks.join("")}</body></html>`
	);
}

const WINANSI_SPECIAL_CODES: Record<number, number> = {
	0x20ac: 0x80, // €
	0x2013: 0x96, // –
	0x2014: 0x97, // —
	0x2018: 0x91, // ‘
	0x2019: 0x92, // ’
	0x201c: 0x93, // “
	0x201d: 0x94, // ”
	0x2022: 0x95, // •
	0x2026: 0x85, // …
};

function pdfEscapeWinAnsiText(line: string): string {
	let out = "";
	for (const ch of line) {
		const cp = ch.codePointAt(0)!;
		if (cp === 0x5c) {
			out += "\\\\";
		} else if (cp === 0x28) {
			out += "\\(";
		} else if (cp === 0x29) {
			out += "\\)";
		} else if (cp >= 0x20 && cp <= 0x7e) {
			out += ch;
		} else if (cp >= 0xa0 && cp <= 0xff) {
			// Latin-1 Supplement (includes German ä ö ü Ä Ö Ü ß and ·) matches WinAnsi byte-for-byte
			out += `\\${cp.toString(8).padStart(3, "0")}`;
		} else if (WINANSI_SPECIAL_CODES[cp] !== undefined) {
			out += `\\${WINANSI_SPECIAL_CODES[cp]!.toString(8).padStart(3, "0")}`;
		} else {
			out += "?";
		}
	}
	return out;
}

/**
 * Pure minimal valid PDF-1.4 fallback used only when headless Chromium is unavailable.
 */
export function buildFallbackPdfBytes(data: ProgressReportData): Uint8Array {
	const rawLines = formatProgressReportMarkdown(data)
		.split(/\r?\n/)
		.flatMap((line) => {
			const trimmed = line.replace(/^#+\s*/, "").replace(/\*\*/g, "");
			if (trimmed.length <= 88) return [trimmed];
			const chunks: string[] = [];
			for (let i = 0; i < trimmed.length; i += 88) {
				chunks.push(trimmed.slice(i, i + 88));
			}
			return chunks;
		});

	const linesPerPage = 48;
	const pages: string[][] = [];
	for (let i = 0; i < rawLines.length; i += linesPerPage) {
		pages.push(rawLines.slice(i, i + linesPerPage));
	}
	if (pages.length === 0) pages.push(["LearnHarness Progress Report"]);

	const objects: string[] = [];
	// 1: Catalog, 2: Pages, 3: Font Helvetica with WinAnsiEncoding (supports German umlauts & Latin-1)
	const pageObjIds: number[] = [];
	const contentObjIds: number[] = [];
	let nextId = 4;
	for (let i = 0; i < pages.length; i++) {
		pageObjIds.push(nextId++);
		contentObjIds.push(nextId++);
	}

	objects.push(`1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n`);
	objects.push(
		`2 0 obj\n<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageObjIds.length} >>\nendobj\n`,
	);
	objects.push(`3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n`);

	for (let i = 0; i < pages.length; i++) {
		const pageId = pageObjIds[i]!;
		const contentId = contentObjIds[i]!;
		const lines = pages[i]!;
		const streamLines = [
			"BT",
			"/F1 10 Tf",
			"48 790 Td",
			"14 TL",
			...lines.map((l, idx) => `${idx === 0 ? "" : "T* "}(${pdfEscapeWinAnsiText(l)}) Tj`),
			"ET",
		].join("\n");
		objects.push(
			`${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
		);
		objects.push(
			`${contentId} 0 obj\n<< /Length ${streamLines.length} >>\nstream\n${streamLines}\nendstream\nendobj\n`,
		);
	}

	let pdf = "%PDF-1.4\n";
	const offsets: number[] = [0];
	for (const obj of objects) {
		offsets.push(pdf.length);
		pdf += obj;
	}
	const xrefPos = pdf.length;
	pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
	for (let i = 1; i <= objects.length; i++) {
		pdf += `${String(offsets[i]!).padStart(10, "0")} 00000 n \n`;
	}
	pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;

	const out = new Uint8Array(pdf.length);
	for (let i = 0; i < pdf.length; i++) {
		out[i] = pdf.charCodeAt(i) & 0xff;
	}
	return out;
}
