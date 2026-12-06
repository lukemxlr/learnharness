import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs"; // default import so fault-injection tests can patch fs.linkSync (cf. atomic-write.ts)
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
	CURRENT_CHAT_VERSION,
	type ChatRecord,
	type ImageSnapshot,
	type JobRecord,
} from "../../core/contracts.ts";
import type { ActivityIndex } from "../../core/contracts/activity.ts";
import type { MockExamSimulation, MockExamSimulationSummary } from "../../core/contracts/exam-sim.ts";
import type { LearningGoal } from "../../core/contracts/goals.ts";
import type {
	CompetencyRecord,
	CuratorRunState,
	EvidenceEntry,
	LearnerObservation,
	Watchpoint,
} from "../../core/contracts/learner.ts";
import { activeProblemOf, danglingQuestionOf, type LhMessage } from "../../core/native-messages.ts";
import { phaseAt3Lh, type Phase3 } from "../../core/phases.ts";
import { resolveAppDbPath, verifyDbIntegrity } from "./db.ts";
import { toExamSimulationSummary } from "./exam-sim.ts";
import { isValidExclusiveToken, withExclusiveProfileLockSync } from "./profile-lock.ts";
import { ensureAppDbSchema } from "./schema.ts";

const SAFE_ID_RE = /^[A-Za-z0-9_-]+$/;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

export type LegacyMigrationDomain = "chats" | "jobs" | "learner" | "activity-index" | "goals" | "exam-sim";

export type LegacyMigrationIssueCode =
	| "read_error"
	| "corrupt_json"
	| "unsupported_version"
	| "invalid_shape"
	| "invalid_digest"
	| "duplicate_key"
	| "projection_failed"
	| "target_conflict";

export interface LegacyMigrationIssue {
	domain: LegacyMigrationDomain;
	filePath: string;
	line?: number;
	code: LegacyMigrationIssueCode;
	message: string;
}

export class LegacyMigrationError extends Error {
	readonly issues: readonly LegacyMigrationIssue[];

	constructor(issues: readonly LegacyMigrationIssue[], message?: string) {
		const details = issues.map(
			(i) => `- [${i.domain}] ${i.filePath}${i.line !== undefined ? `:${i.line}` : ""} (${i.code}): ${i.message}`,
		);
		super(
			message ??
				`Legacy v0.8.2 JSON to SQLite migration aborted (${issues.length} issue${issues.length === 1 ? "" : "s"}):\n${details.join("\n")}`,
		);
		this.name = "LegacyMigrationError";
		this.issues = issues;
	}
}

export interface LegacyMigrationCounts {
	chats: number;
	chatImageSnapshots: number;
	jobs: number;
	competencies: number;
	evidence: number;
	evidenceCompetencyLinks: number;
	watchpoints: number;
	observations: number;
	curatorState: boolean;
	activityIndex: boolean;
	goals: number;
	examSimulations: number;
}

export interface LegacyMigrationReport {
	migratedAt: string;
	sourceDir: string;
	counts: LegacyMigrationCounts;
}

export interface MigrateLegacyProfileOptions {
	/**
	 * Optional seam invoked AFTER the staging SQLite file has been fully migrated,
	 * WAL-flushed, closed, and integrity-verified, and immediately BEFORE the final
	 * atomic rename onto `learnharness.db`. Intended for deterministic crash/activation tests.
	 */
	beforeActivate?: (ctx: { stagingDbPath: string; targetDbPath: string; report: LegacyMigrationReport }) => void;
	/**
	 * Optional active exclusive profile lock token when invoked inside an outer
	 * `withExclusiveProfileLockSync` bracket (such as `bootstrapProfileStorage`).
	 */
	_exclusiveToken?: symbol;
}

export type MigrateLegacyProfileResult =
	| { status: "migrated"; targetDbPath: string; report: LegacyMigrationReport }
	| { status: "skipped_target_exists"; targetDbPath: string; report: null }
	| { status: "skipped_no_legacy_data"; targetDbPath: string; report: null };

interface ValidatedChat {
	record: ChatRecord & { modifiedAt?: string };
	version: number;
	kind: "teach" | "practice";
	modifiedAt: string;
	phase: Phase3;
	pendingQuestion: boolean;
	pendingProblem: boolean;
	imageSnapshots: Array<{ snapshotId: string; image: ImageSnapshot }>;
}

interface ValidatedExamSim {
	sim: MockExamSimulation;
	summary: MockExamSimulationSummary;
}

interface ValidatedLegacyProfile {
	chats: ValidatedChat[];
	jobs: JobRecord[];
	competencies: CompetencyRecord[];
	evidence: EvidenceEntry[];
	watchpoints: Watchpoint[];
	observations: LearnerObservation[];
	curatorState: CuratorRunState | null;
	activityIndex: ActivityIndex | null;
	goals: LearningGoal[];
	examSimulations: ValidatedExamSim[];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
	return typeof value === "string" && value.length > 0;
}

function listLegacyJsonFiles(dir: string): string[] {
	if (!fs.existsSync(/* turbopackIgnore: true */ dir)) return [];
	const stat = fs.statSync(/* turbopackIgnore: true */ dir);
	if (!stat.isDirectory()) return [];
	return fs
		.readdirSync(/* turbopackIgnore: true */ dir)
		.filter((name) => name.endsWith(".json") && !name.includes(".tmp-"))
		.sort()
		.map((name) => path.join(/* turbopackIgnore: true */ dir, name));
}

function readJsonFileStrict(
	domain: LegacyMigrationDomain,
	filePath: string,
	issues: LegacyMigrationIssue[],
): { ok: true; value: unknown } | { ok: false } {
	let raw: string;
	try {
		raw = fs.readFileSync(/* turbopackIgnore: true */ filePath, "utf8");
	} catch (err) {
		issues.push({
			domain,
			filePath,
			code: "read_error",
			message: err instanceof Error ? err.message : String(err),
		});
		return { ok: false };
	}
	try {
		return { ok: true, value: JSON.parse(raw) as unknown };
	} catch (err) {
		issues.push({
			domain,
			filePath,
			code: "corrupt_json",
			message: err instanceof Error ? err.message : String(err),
		});
		return { ok: false };
	}
}

/**
 * True when `sourceDir` contains at least one legacy v0.8.2 data file belonging to the
 * 6 SQLite domains (`chats/`, `jobs/`, `learner/`, `goals/`, `exams-sim/`, `activity-index.json`).
 */
export function hasLegacyJsonData(sourceDir: string): boolean {
	const resolved = path.resolve(/* turbopackIgnore: true */ sourceDir);
	if (!fs.existsSync(/* turbopackIgnore: true */ resolved)) return false;

	if (listLegacyJsonFiles(path.join(/* turbopackIgnore: true */ resolved, "chats")).length > 0) return true;
	if (listLegacyJsonFiles(path.join(/* turbopackIgnore: true */ resolved, "jobs")).length > 0) return true;
	if (listLegacyJsonFiles(path.join(/* turbopackIgnore: true */ resolved, "goals")).length > 0) return true;
	if (listLegacyJsonFiles(path.join(/* turbopackIgnore: true */ resolved, "exams-sim")).length > 0) return true;

	const learnerDir = path.join(/* turbopackIgnore: true */ resolved, "learner");
	const learnerFiles = [
		"competencies.json",
		"evidence.jsonl",
		"watchpoints.json",
		"observations.json",
		"curator-state.json",
	];
	for (const name of learnerFiles) {
		if (fs.existsSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ learnerDir, name))) {
			return true;
		}
	}

	if (fs.existsSync(/* turbopackIgnore: true */ path.join(/* turbopackIgnore: true */ resolved, "activity-index.json"))) {
		return true;
	}

	return false;
}

function readAndValidateLegacyProfile(sourceDir: string): ValidatedLegacyProfile {
	const resolved = path.resolve(/* turbopackIgnore: true */ sourceDir);
	const issues: LegacyMigrationIssue[] = [];

	// 1. Chats
	const chats: ValidatedChat[] = [];
	for (const filePath of listLegacyJsonFiles(path.join(/* turbopackIgnore: true */ resolved, "chats"))) {
		const res = readJsonFileStrict("chats", filePath, issues);
		if (!res.ok) continue;
		const rec = res.value;
		const expectedId = path.basename(filePath, ".json");
		if (!isPlainObject(rec)) {
			issues.push({ domain: "chats", filePath, code: "invalid_shape", message: "Chat record must be a JSON object." });
			continue;
		}
		if (!isNonEmptyString(rec.id) || !SAFE_ID_RE.test(rec.id) || rec.id !== expectedId) {
			issues.push({
				domain: "chats",
				filePath,
				code: "invalid_shape",
				message: `Chat id "${String(rec.id)}" is invalid or does not match filename "${expectedId}".`,
			});
			continue;
		}
		let version = 1;
		if (rec.version !== undefined) {
			if (typeof rec.version !== "number" || !Number.isInteger(rec.version)) {
				issues.push({
					domain: "chats",
					filePath,
					code: "invalid_shape",
					message: `Chat version must be an integer (got ${String(rec.version)}).`,
				});
				continue;
			}
			if (rec.version > CURRENT_CHAT_VERSION) {
				issues.push({
					domain: "chats",
					filePath,
					code: "unsupported_version",
					message: `Chat record schema version ${rec.version} exceeds supported version ${CURRENT_CHAT_VERSION}.`,
				});
				continue;
			}
			if (rec.version < 1) {
				issues.push({
					domain: "chats",
					filePath,
					code: "invalid_shape",
					message: `Chat schema version must be >= 1 (got ${rec.version}).`,
				});
				continue;
			}
			version = rec.version;
		}
		if (typeof rec.title !== "string" || !isNonEmptyString(rec.createdAt) || !isNonEmptyString(rec.updatedAt)) {
			issues.push({
				domain: "chats",
				filePath,
				code: "invalid_shape",
				message: "Chat record is missing required string fields (title, createdAt, updatedAt).",
			});
			continue;
		}
		if (rec.kind !== undefined && rec.kind !== "teach" && rec.kind !== "practice") {
			issues.push({
				domain: "chats",
				filePath,
				code: "invalid_shape",
				message: `Unsupported chat kind "${String(rec.kind)}".`,
			});
			continue;
		}
		if (!Array.isArray(rec.messages)) {
			issues.push({
				domain: "chats",
				filePath,
				code: "invalid_shape",
				message: "Chat record messages must be an array.",
			});
			continue;
		}
		const badMessageIdx = rec.messages.findIndex((m) => !isPlainObject(m) || !isNonEmptyString(m.role));
		if (badMessageIdx >= 0) {
			issues.push({
				domain: "chats",
				filePath,
				code: "invalid_shape",
				message: `Chat message at index ${badMessageIdx} is malformed or missing role.`,
			});
			continue;
		}

		const imageSnapshots: Array<{ snapshotId: string; image: ImageSnapshot }> = [];
		if (rec.imageSnapshots !== undefined) {
			if (!isPlainObject(rec.imageSnapshots)) {
				issues.push({
					domain: "chats",
					filePath,
					code: "invalid_shape",
					message: "Chat imageSnapshots must be an object map.",
				});
				continue;
			}
			let snapshotInvalid = false;
			for (const [snapshotId, snap] of Object.entries(rec.imageSnapshots)) {
				if (
					!isNonEmptyString(snapshotId) ||
					!isPlainObject(snap) ||
					!isNonEmptyString(snap.mimeType) ||
					typeof snap.data !== "string" ||
					(snap.width !== undefined && typeof snap.width !== "number") ||
					(snap.height !== undefined && typeof snap.height !== "number")
				) {
					issues.push({
						domain: "chats",
						filePath,
						code: "invalid_shape",
						message: `Chat image snapshot "${snapshotId}" is malformed.`,
					});
					snapshotInvalid = true;
					break;
				}
				const digest = createHash("sha256").update(Buffer.from(snap.data, "base64")).digest("hex");
				if (!SHA256_HEX_RE.test(snapshotId) || digest !== snapshotId) {
					issues.push({
						domain: "chats",
						filePath,
						code: "invalid_digest",
						message: `Chat image snapshot "${snapshotId}" id is not the SHA-256 of its decoded bytes.`,
					});
					snapshotInvalid = true;
					break;
				}
				imageSnapshots.push({ snapshotId, image: snap as unknown as ImageSnapshot });
			}
			if (snapshotInvalid) continue;
		}

		const messages = rec.messages as LhMessage[];
		let phase: Phase3;
		let pendingQuestion: boolean;
		let pendingProblem: boolean;
		try {
			phase = phaseAt3Lh(messages);
			pendingQuestion = danglingQuestionOf(messages) !== null;
			pendingProblem = activeProblemOf(messages) !== null;
		} catch (err) {
			issues.push({
				domain: "chats",
				filePath,
				code: "projection_failed",
				message: `Failed to compute chat summary projections: ${err instanceof Error ? err.message : String(err)}`,
			});
			continue;
		}

		const typed = rec as unknown as ChatRecord & { modifiedAt?: string };
		chats.push({
			record: typed,
			version,
			kind: typed.kind === "practice" ? "practice" : "teach",
			// Empty sentinel preserves absent legacy metadata in the NOT NULL column.
			modifiedAt: isNonEmptyString(typed.modifiedAt) ? typed.modifiedAt : "",
			phase,
			pendingQuestion,
			pendingProblem,
			imageSnapshots,
		});
	}

	// 2. Jobs
	const jobs: JobRecord[] = [];
	for (const filePath of listLegacyJsonFiles(path.join(/* turbopackIgnore: true */ resolved, "jobs"))) {
		const res = readJsonFileStrict("jobs", filePath, issues);
		if (!res.ok) continue;
		const rec = res.value;
		const expectedId = path.basename(filePath, ".json");
		if (!isPlainObject(rec)) {
			issues.push({ domain: "jobs", filePath, code: "invalid_shape", message: "Job record must be a JSON object." });
			continue;
		}
		if (
			!isNonEmptyString(rec.id) ||
			!SAFE_ID_RE.test(rec.id) ||
			rec.id !== expectedId ||
			!isNonEmptyString(rec.kind) ||
			!isNonEmptyString(rec.chatId) ||
			!isNonEmptyString(rec.toolCallId) ||
			!isNonEmptyString(rec.status) ||
			!isNonEmptyString(rec.createdAt) ||
			!isNonEmptyString(rec.updatedAt)
		) {
			issues.push({
				domain: "jobs",
				filePath,
				code: "invalid_shape",
				message: `Job record is missing required fields or id does not match filename "${expectedId}".`,
			});
			continue;
		}
		jobs.push(rec as unknown as JobRecord);
	}

	// 3. Learner
	const learnerDir = path.join(/* turbopackIgnore: true */ resolved, "learner");
	const competencies: CompetencyRecord[] = [];
	const compFile = path.join(/* turbopackIgnore: true */ learnerDir, "competencies.json");
	if (fs.existsSync(/* turbopackIgnore: true */ compFile)) {
		const res = readJsonFileStrict("learner", compFile, issues);
		if (res.ok) {
			if (!Array.isArray(res.value)) {
				issues.push({
					domain: "learner",
					filePath: compFile,
					code: "invalid_shape",
					message: "competencies.json must contain a JSON array.",
				});
			} else {
				const seen = new Set<string>();
				for (let idx = 0; idx < res.value.length; idx++) {
					const item = res.value[idx];
					if (
						!isPlainObject(item) ||
						!isNonEmptyString(item.id) ||
						!isNonEmptyString(item.subject) ||
						!isNonEmptyString(item.topic) ||
						!isNonEmptyString(item.title) ||
						!isNonEmptyString(item.updatedAt)
					) {
						issues.push({
							domain: "learner",
							filePath: compFile,
							code: "invalid_shape",
							message: `Competency at index ${idx} is missing required fields.`,
						});
						continue;
					}
					if (seen.has(item.id)) {
						issues.push({
							domain: "learner",
							filePath: compFile,
							code: "duplicate_key",
							message: `Duplicate competency id "${item.id}" at index ${idx}.`,
						});
						continue;
					}
					seen.add(item.id);
					competencies.push(item as unknown as CompetencyRecord);
				}
			}
		}
	}

	const evidence: EvidenceEntry[] = [];
	const evFile = path.join(/* turbopackIgnore: true */ learnerDir, "evidence.jsonl");
	if (fs.existsSync(/* turbopackIgnore: true */ evFile)) {
		let raw: string | null = null;
		try {
			raw = fs.readFileSync(/* turbopackIgnore: true */ evFile, "utf8");
		} catch (err) {
			issues.push({
				domain: "learner",
				filePath: evFile,
				code: "read_error",
				message: err instanceof Error ? err.message : String(err),
			});
		}
		if (raw !== null) {
			const seenIds = new Set<string>();
			const seenDedupeKeys = new Set<string>();
			const lines = raw.split(/\r?\n/);
			for (let i = 0; i < lines.length; i++) {
				const trimmed = lines[i]!.trim();
				if (!trimmed) continue;
				const lineNum = i + 1;
				let parsed: unknown;
				try {
					parsed = JSON.parse(trimmed) as unknown;
				} catch (err) {
					issues.push({
						domain: "learner",
						filePath: evFile,
						line: lineNum,
						code: "corrupt_json",
						message: err instanceof Error ? err.message : String(err),
					});
					continue;
				}
				if (
					!isPlainObject(parsed) ||
					!isNonEmptyString(parsed.id) ||
					!isNonEmptyString(parsed.dedupeKey) ||
					!isNonEmptyString(parsed.at) ||
					!isNonEmptyString(parsed.sourceKind) ||
					!isNonEmptyString(parsed.subject) ||
					!isPlainObject(parsed.original) ||
					!Array.isArray(parsed.adjustments) ||
					!Array.isArray(parsed.competencyIds) ||
					!parsed.competencyIds.every((cid) => isNonEmptyString(cid))
				) {
					issues.push({
						domain: "learner",
						filePath: evFile,
						line: lineNum,
						code: "invalid_shape",
						message: "Evidence entry is missing required fields (id, dedupeKey, at, sourceKind, subject, original, adjustments, competencyIds).",
					});
					continue;
				}
				if (seenIds.has(parsed.id)) {
					issues.push({
						domain: "learner",
						filePath: evFile,
						line: lineNum,
						code: "duplicate_key",
						message: `Duplicate evidence id "${parsed.id}".`,
					});
					continue;
				}
				if (seenDedupeKeys.has(parsed.dedupeKey)) {
					issues.push({
						domain: "learner",
						filePath: evFile,
						line: lineNum,
						code: "duplicate_key",
						message: `Duplicate evidence dedupeKey "${parsed.dedupeKey}".`,
					});
					continue;
				}
				seenIds.add(parsed.id);
				seenDedupeKeys.add(parsed.dedupeKey);
				evidence.push(parsed as unknown as EvidenceEntry);
			}
		}
	}

	const watchpoints: Watchpoint[] = [];
	const wpFile = path.join(/* turbopackIgnore: true */ learnerDir, "watchpoints.json");
	if (fs.existsSync(/* turbopackIgnore: true */ wpFile)) {
		const res = readJsonFileStrict("learner", wpFile, issues);
		if (res.ok) {
			if (!Array.isArray(res.value)) {
				issues.push({
					domain: "learner",
					filePath: wpFile,
					code: "invalid_shape",
					message: "watchpoints.json must contain a JSON array.",
				});
			} else {
				const seen = new Set<string>();
				for (let idx = 0; idx < res.value.length; idx++) {
					const item = res.value[idx];
					if (
						!isPlainObject(item) ||
						!isNonEmptyString(item.id) ||
						!isNonEmptyString(item.subject) ||
						!isNonEmptyString(item.status) ||
						!isNonEmptyString(item.updatedAt)
					) {
						issues.push({
							domain: "learner",
							filePath: wpFile,
							code: "invalid_shape",
							message: `Watchpoint at index ${idx} is missing required fields.`,
						});
						continue;
					}
					if (seen.has(item.id)) {
						issues.push({
							domain: "learner",
							filePath: wpFile,
							code: "duplicate_key",
							message: `Duplicate watchpoint id "${item.id}" at index ${idx}.`,
						});
						continue;
					}
					seen.add(item.id);
					watchpoints.push(item as unknown as Watchpoint);
				}
			}
		}
	}

	const observations: LearnerObservation[] = [];
	const obsFile = path.join(/* turbopackIgnore: true */ learnerDir, "observations.json");
	if (fs.existsSync(/* turbopackIgnore: true */ obsFile)) {
		const res = readJsonFileStrict("learner", obsFile, issues);
		if (res.ok) {
			if (!Array.isArray(res.value)) {
				issues.push({
					domain: "learner",
					filePath: obsFile,
					code: "invalid_shape",
					message: "observations.json must contain a JSON array.",
				});
			} else {
				const seen = new Set<string>();
				for (let idx = 0; idx < res.value.length; idx++) {
					const item = res.value[idx];
					if (
						!isPlainObject(item) ||
						!isNonEmptyString(item.id) ||
						!isNonEmptyString(item.status) ||
						!isNonEmptyString(item.updatedAt)
					) {
						issues.push({
							domain: "learner",
							filePath: obsFile,
							code: "invalid_shape",
							message: `Observation at index ${idx} is missing required fields.`,
						});
						continue;
					}
					if (seen.has(item.id)) {
						issues.push({
							domain: "learner",
							filePath: obsFile,
							code: "duplicate_key",
							message: `Duplicate observation id "${item.id}" at index ${idx}.`,
						});
						continue;
					}
					seen.add(item.id);
					observations.push(item as unknown as LearnerObservation);
				}
			}
		}
	}

	let curatorState: CuratorRunState | null = null;
	const curatorFile = path.join(/* turbopackIgnore: true */ learnerDir, "curator-state.json");
	if (fs.existsSync(/* turbopackIgnore: true */ curatorFile)) {
		const res = readJsonFileStrict("learner", curatorFile, issues);
		if (res.ok) {
			if (!isPlainObject(res.value)) {
				issues.push({
					domain: "learner",
					filePath: curatorFile,
					code: "invalid_shape",
					message: "curator-state.json must contain a JSON object.",
				});
			} else {
				curatorState = res.value as CuratorRunState;
			}
		}
	}

	// 4. Activity Index
	let activityIndex: ActivityIndex | null = null;
	const activityFile = path.join(/* turbopackIgnore: true */ resolved, "activity-index.json");
	if (fs.existsSync(/* turbopackIgnore: true */ activityFile)) {
		const res = readJsonFileStrict("activity-index", activityFile, issues);
		if (res.ok) {
			const val = res.value;
			if (!isPlainObject(val)) {
				issues.push({
					domain: "activity-index",
					filePath: activityFile,
					code: "invalid_shape",
					message: "activity-index.json must contain a JSON object.",
				});
			} else if (typeof val.version === "number" && val.version !== 1) {
				issues.push({
					domain: "activity-index",
					filePath: activityFile,
					code: "unsupported_version",
					message: `Unsupported activity-index schema version ${val.version} (expected 1).`,
				});
			} else if (val.version !== 1 || !isPlainObject(val.days) || !isPlainObject(val.sessionWatermarks)) {
				issues.push({
					domain: "activity-index",
					filePath: activityFile,
					code: "invalid_shape",
					message: "activity-index.json must have version=1 and object maps days and sessionWatermarks.",
				});
			} else {
				activityIndex = val as unknown as ActivityIndex;
			}
		}
	}

	// 5. Goals
	const goals: LearningGoal[] = [];
	for (const filePath of listLegacyJsonFiles(path.join(/* turbopackIgnore: true */ resolved, "goals"))) {
		const res = readJsonFileStrict("goals", filePath, issues);
		if (!res.ok) continue;
		const rec = res.value;
		const expectedId = path.basename(filePath, ".json");
		if (!isPlainObject(rec)) {
			issues.push({ domain: "goals", filePath, code: "invalid_shape", message: "Goal record must be a JSON object." });
			continue;
		}
		if (
			!isNonEmptyString(rec.id) ||
			!SAFE_ID_RE.test(rec.id) ||
			rec.id !== expectedId ||
			!isNonEmptyString(rec.kind) ||
			!isNonEmptyString(rec.status) ||
			!isNonEmptyString(rec.subject) ||
			typeof rec.title !== "string" ||
			!isNonEmptyString(rec.updatedAt)
		) {
			issues.push({
				domain: "goals",
				filePath,
				code: "invalid_shape",
				message: `Goal record is missing required fields or id does not match filename "${expectedId}".`,
			});
			continue;
		}
		goals.push(rec as unknown as LearningGoal);
	}

	// 6. Exam Simulations
	const examSimulations: ValidatedExamSim[] = [];
	for (const filePath of listLegacyJsonFiles(path.join(/* turbopackIgnore: true */ resolved, "exams-sim"))) {
		const res = readJsonFileStrict("exam-sim", filePath, issues);
		if (!res.ok) continue;
		const rec = res.value;
		const expectedId = path.basename(filePath, ".json");
		if (!isPlainObject(rec)) {
			issues.push({
				domain: "exam-sim",
				filePath,
				code: "invalid_shape",
				message: "Exam simulation record must be a JSON object.",
			});
			continue;
		}
		if (
			!isNonEmptyString(rec.id) ||
			!SAFE_ID_RE.test(rec.id) ||
			rec.id !== expectedId ||
			!isNonEmptyString(rec.status) ||
			!isNonEmptyString(rec.subject) ||
			typeof rec.title !== "string" ||
			!isNonEmptyString(rec.createdAt) ||
			!isNonEmptyString(rec.updatedAt) ||
			!Array.isArray(rec.tasks)
		) {
			issues.push({
				domain: "exam-sim",
				filePath,
				code: "invalid_shape",
				message: `Exam simulation record is missing required fields or id does not match filename "${expectedId}".`,
			});
			continue;
		}
		const sim = rec as unknown as MockExamSimulation;
		let summary: MockExamSimulationSummary;
		try {
			summary = toExamSimulationSummary(sim);
		} catch (err) {
			issues.push({
				domain: "exam-sim",
				filePath,
				code: "projection_failed",
				message: `Failed to compute exam simulation summary: ${err instanceof Error ? err.message : String(err)}`,
			});
			continue;
		}
		examSimulations.push({ sim, summary });
	}

	if (issues.length > 0) {
		throw new LegacyMigrationError(issues);
	}

	return {
		chats,
		jobs,
		competencies,
		evidence,
		watchpoints,
		observations,
		curatorState,
		activityIndex,
		goals,
		examSimulations,
	};
}

function runInsideDbTransaction<T>(db: DatabaseSync, fn: () => T): T {
	const nested = db.isTransaction;
	const savepoint = "lh_legacy_import_sp";
	if (nested) {
		db.exec(`SAVEPOINT ${savepoint};`);
	} else {
		db.exec("BEGIN IMMEDIATE;");
	}
	try {
		const result = fn();
		if (nested) {
			db.exec(`RELEASE SAVEPOINT ${savepoint};`);
		} else {
			db.exec("COMMIT;");
		}
		return result;
	} catch (err) {
		try {
			if (nested) {
				db.exec(`ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint};`);
			} else {
				db.exec("ROLLBACK;");
			}
		} catch {
			/* ignore rollback error if SQLite already rolled back */
		}
		throw err;
	}
}

/**
 * Returns `true` when an identical row already exists, `false` when the row is absent.
 * Throws on a same-key row with different content, so a direct import into a populated
 * handle can never silently succeed via INSERT OR IGNORE.
 */
function existingRowMatches(
	db: DatabaseSync,
	table: string,
	whereSql: string,
	whereValues: Array<string | number | null>,
	columns: readonly string[],
	expected: ReadonlyArray<string | number | null>,
	domain: LegacyMigrationDomain,
	sourceDir: string,
	label: string,
): boolean {
	const existing = db
		.prepare(`SELECT ${columns.join(", ")} FROM ${table} WHERE ${whereSql}`)
		.get(...whereValues) as Record<string, unknown> | undefined;
	if (!existing) return false;
	for (let i = 0; i < columns.length; i++) {
		const actual = existing[columns[i]!] ?? null;
		const want = expected[i] ?? null;
		if (actual !== want) {
			throw new LegacyMigrationError([
				{
					domain,
					filePath: sourceDir,
					code: "target_conflict",
					message: `${label} already exists with different content; refusing to overwrite.`,
				},
			]);
		}
	}
	return true;
}

function writeValidatedLegacyProfile(
	profile: ValidatedLegacyProfile,
	db: DatabaseSync,
	sourceDir: string,
): LegacyMigrationReport {
	ensureAppDbSchema(db);
	const migratedAt = new Date().toISOString();

	const uniqueEvidenceCompetencyPairs = new Set<string>();
	for (const entry of profile.evidence) {
		for (const cid of entry.competencyIds) {
			uniqueEvidenceCompetencyPairs.add(`${entry.id}\0${cid}`);
		}
	}

	const counts: LegacyMigrationCounts = {
		chats: profile.chats.length,
		chatImageSnapshots: profile.chats.reduce((sum, c) => sum + c.imageSnapshots.length, 0),
		jobs: profile.jobs.length,
		competencies: profile.competencies.length,
		evidence: profile.evidence.length,
		evidenceCompetencyLinks: uniqueEvidenceCompetencyPairs.size,
		watchpoints: profile.watchpoints.length,
		observations: profile.observations.length,
		curatorState: profile.curatorState !== null,
		activityIndex: profile.activityIndex !== null,
		goals: profile.goals.length,
		examSimulations: profile.examSimulations.length,
	};

	runInsideDbTransaction(db, () => {
		// 1. Chats + chat_messages + chat_image_snapshots
		const insertChatStmt = db.prepare(
			`INSERT INTO chats (
				id, version, title, kind, auto_title_pending,
				created_at, updated_at, modified_at,
				message_count, phase, pending_question, pending_problem,
				goal_id, roadmap_node_id, subject, topic,
				learning_context_json, settings_json, tree_json,
				turns_json, extractions_json, side_chats_json
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		);
		const chatColumns = [
			"id", "version", "title", "kind", "auto_title_pending",
			"created_at", "updated_at", "modified_at",
			"message_count", "phase", "pending_question", "pending_problem",
			"goal_id", "roadmap_node_id", "subject", "topic",
			"learning_context_json", "settings_json", "tree_json",
			"turns_json", "extractions_json", "side_chats_json",
		];
		const insertChatMsgStmt = db.prepare(
			"INSERT INTO chat_messages (chat_id, messages_json) VALUES (?, ?)",
		);
		const insertSnapStmt = db.prepare(
			`INSERT INTO chat_image_snapshots (
				chat_id, snapshot_id, mime_type, data, width, height
			) VALUES (?, ?, ?, ?, ?, ?)`,
		);
		for (const c of profile.chats) {
			const r = c.record;
			const chatValues = [
				r.id,
				c.version,
				r.title,
				c.kind,
				r.autoTitlePending ? 1 : 0,
				r.createdAt,
				r.updatedAt,
				c.modifiedAt,
				r.messages.length,
				c.phase,
				c.pendingQuestion ? 1 : 0,
				c.pendingProblem ? 1 : 0,
				r.learningContext?.goalId ?? null,
				r.learningContext?.roadmapNodeId ?? null,
				r.learningContext?.subject ?? null,
				r.learningContext?.topic ?? null,
				r.learningContext ? JSON.stringify(r.learningContext) : null,
				r.settings ? JSON.stringify(r.settings) : null,
				r.tree ? JSON.stringify(r.tree) : null,
				r.turns ? JSON.stringify(r.turns) : null,
				r.extractions ? JSON.stringify(r.extractions) : null,
				r.sideChats && r.sideChats.length > 0 ? JSON.stringify(r.sideChats) : null,
			];
			if (!existingRowMatches(db, "chats", "id = ?", [r.id], chatColumns, chatValues, "chats", sourceDir, `Chat "${r.id}"`)) {
				insertChatStmt.run(...chatValues);
			}
			const messagesJson = JSON.stringify(r.messages);
			if (
				!existingRowMatches(db, "chat_messages", "chat_id = ?", [r.id], ["messages_json"], [messagesJson], "chats", sourceDir, `Chat messages "${r.id}"`)
			) {
				insertChatMsgStmt.run(r.id, messagesJson);
			}
			for (const snap of c.imageSnapshots) {
				const snapValues = [snap.image.mimeType, snap.image.data, snap.image.width ?? null, snap.image.height ?? null];
				if (
					!existingRowMatches(
						db,
						"chat_image_snapshots",
						"chat_id = ? AND snapshot_id = ?",
						[r.id, snap.snapshotId],
						["mime_type", "data", "width", "height"],
						snapValues,
						"chats",
						sourceDir,
						`Image snapshot "${r.id}/${snap.snapshotId}"`,
					)
				) {
					insertSnapStmt.run(r.id, snap.snapshotId, ...snapValues);
				}
			}
		}

		// 2. Jobs
		const insertJobStmt = db.prepare(
			`INSERT INTO jobs (
				id, chat_id, tool_call_id, kind, status, created_at, updated_at, payload_json
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		);
		const jobColumns = ["id", "chat_id", "tool_call_id", "kind", "status", "created_at", "updated_at", "payload_json"];
		for (const job of profile.jobs) {
			const jobValues = [
				job.id,
				job.chatId,
				job.toolCallId,
				job.kind,
				job.status,
				job.createdAt,
				job.updatedAt,
				JSON.stringify(job),
			];
			if (!existingRowMatches(db, "jobs", "id = ?", [job.id], jobColumns, jobValues, "jobs", sourceDir, `Job "${job.id}"`)) {
				insertJobStmt.run(...jobValues);
			}
		}

		// 3. Learner competencies, evidence (+ join links), watchpoints, observations, curator state
		const insertCompStmt = db.prepare(
			`INSERT INTO competencies (
				id, subject, topic, title, archived, merged_into_id, updated_at, payload_json
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		);
		const compColumns = ["id", "subject", "topic", "title", "archived", "merged_into_id", "updated_at", "payload_json"];
		for (const comp of profile.competencies) {
			const compValues = [
				comp.id,
				comp.subject,
				comp.topic,
				comp.title,
				comp.archived ? 1 : 0,
				comp.mergedIntoId ?? null,
				comp.updatedAt,
				JSON.stringify(comp),
			];
			if (
				!existingRowMatches(db, "competencies", "id = ?", [comp.id], compColumns, compValues, "learner", sourceDir, `Competency "${comp.id}"`)
			) {
				insertCompStmt.run(...compValues);
			}
		}

		const insertEvStmt = db.prepare(
			`INSERT INTO evidence (
				id, dedupe_key, at, source_kind,
				chat_id, exam_sim_id, goal_id, roadmap_node_id,
				subject, payload_json
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		);
		const evColumns = [
			"id", "dedupe_key", "at", "source_kind",
			"chat_id", "exam_sim_id", "goal_id", "roadmap_node_id",
			"subject", "payload_json",
		];
		const insertEvCompStmt = db.prepare(
			"INSERT INTO evidence_competencies (evidence_id, competency_id) VALUES (?, ?)",
		);
		for (const entry of profile.evidence) {
			const evValues = [
				entry.id,
				entry.dedupeKey,
				entry.at,
				entry.sourceKind,
				entry.chatId ?? null,
				entry.examSimId ?? null,
				entry.goalId ?? null,
				entry.roadmapNodeId ?? null,
				entry.subject,
				JSON.stringify(entry),
			];
			if (!existingRowMatches(db, "evidence", "id = ?", [entry.id], evColumns, evValues, "learner", sourceDir, `Evidence "${entry.id}"`)) {
				insertEvStmt.run(...evValues);
			}
			for (const cid of entry.competencyIds) {
				const linkExists = db
					.prepare("SELECT 1 FROM evidence_competencies WHERE evidence_id = ? AND competency_id = ?")
					.get(entry.id, cid);
				if (!linkExists) insertEvCompStmt.run(entry.id, cid);
			}
		}

		const insertWpStmt = db.prepare(
			"INSERT INTO watchpoints (id, subject, status, updated_at, payload_json) VALUES (?, ?, ?, ?, ?)",
		);
		const wpColumns = ["id", "subject", "status", "updated_at", "payload_json"];
		for (const wp of profile.watchpoints) {
			const wpValues = [wp.id, wp.subject, wp.status, wp.updatedAt, JSON.stringify(wp)];
			if (
				!existingRowMatches(db, "watchpoints", "id = ?", [wp.id], wpColumns, wpValues, "learner", sourceDir, `Watchpoint "${wp.id}"`)
			) {
				insertWpStmt.run(...wpValues);
			}
		}

		const insertObsStmt = db.prepare(
			"INSERT INTO observations (id, status, updated_at, payload_json) VALUES (?, ?, ?, ?)",
		);
		const obsColumns = ["id", "status", "updated_at", "payload_json"];
		for (const obs of profile.observations) {
			const obsValues = [obs.id, obs.status, obs.updatedAt, JSON.stringify(obs)];
			if (
				!existingRowMatches(db, "observations", "id = ?", [obs.id], obsColumns, obsValues, "learner", sourceDir, `Observation "${obs.id}"`)
			) {
				insertObsStmt.run(...obsValues);
			}
		}

		const insertKvStmt = db.prepare(
			"INSERT INTO kv_state (key, updated_at, payload_json) VALUES (?, ?, ?)",
		);
		if (profile.curatorState !== null) {
			const payload = JSON.stringify(profile.curatorState);
			if (
				!existingRowMatches(db, "kv_state", "key = ?", ["curator_state"], ["payload_json"], [payload], "learner", sourceDir, "Curator state")
			) {
				insertKvStmt.run("curator_state", migratedAt, payload);
			}
		}
		if (profile.activityIndex !== null) {
			const payload = JSON.stringify(profile.activityIndex);
			if (
				!existingRowMatches(db, "kv_state", "key = ?", ["activity_index"], ["payload_json"], [payload], "activity-index", sourceDir, "Activity index")
			) {
				insertKvStmt.run("activity_index", profile.activityIndex.updatedAt || migratedAt, payload);
			}
		}

		// 4. Goals
		const insertGoalStmt = db.prepare(
			`INSERT INTO goals (
				id, kind, status, subject, exam_date, updated_at, payload_json
			) VALUES (?, ?, ?, ?, ?, ?, ?)`,
		);
		const goalColumns = ["id", "kind", "status", "subject", "exam_date", "updated_at", "payload_json"];
		for (const goal of profile.goals) {
			const goalValues = [
				goal.id,
				goal.kind,
				goal.status,
				goal.subject,
				goal.examDate && goal.examDate.length > 0 ? goal.examDate : null,
				goal.updatedAt,
				JSON.stringify(goal),
			];
			if (!existingRowMatches(db, "goals", "id = ?", [goal.id], goalColumns, goalValues, "goals", sourceDir, `Goal "${goal.id}"`)) {
				insertGoalStmt.run(...goalValues);
			}
		}

		// 5. Exam Simulations
		const insertSimStmt = db.prepare(
			`INSERT INTO exam_simulations (
				id, goal_id, status, subject, created_at, updated_at, summary_json, payload_json
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		);
		const simColumns = ["id", "goal_id", "status", "subject", "created_at", "updated_at", "summary_json", "payload_json"];
		for (const { sim, summary } of profile.examSimulations) {
			const simValues = [
				sim.id,
				sim.goalId ?? null,
				sim.status,
				sim.subject,
				sim.createdAt,
				sim.updatedAt,
				JSON.stringify(summary),
				JSON.stringify(sim),
			];
			if (
				!existingRowMatches(db, "exam_simulations", "id = ?", [sim.id], simColumns, simValues, "exam-sim", sourceDir, `Exam simulation "${sim.id}"`)
			) {
				insertSimStmt.run(...simValues);
			}
		}

		// 6. Migration stamp in schema_meta
		db.prepare("INSERT OR IGNORE INTO schema_meta (key, value) VALUES (?, ?)").run("legacy_v08_migrated_at", migratedAt);
		db.prepare("INSERT OR REPLACE INTO schema_meta (key, value) VALUES (?, ?)").run(
			"legacy_v08_source_counts",
			JSON.stringify(counts),
		);

		// 7. Post-insert verification: every expected record & key exists and foreign keys are clean
		verifyImportedPresence(db, profile, counts);
	});

	const integrityRows = db.prepare("PRAGMA integrity_check").all() as Array<{ integrity_check?: unknown }>;
	const integrityDetails = integrityRows.map((r) => String(r.integrity_check ?? ""));
	if (!(integrityDetails.length === 1 && integrityDetails[0] === "ok")) {
		throw new Error(`Post-migration SQLite integrity check failed: ${integrityDetails.join("; ")}`);
	}

	return { migratedAt, sourceDir, counts };
}

function verifyImportedPresence(
	db: DatabaseSync,
	profile: ValidatedLegacyProfile,
	counts: LegacyMigrationCounts,
): void {
	const checkCountAtLeast = (table: string, expected: number): void => {
		const row = db.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number };
		if (Number(row.c) < expected) {
			throw new Error(`Post-migration count mismatch in ${table}: expected at least ${expected}, got ${Number(row.c)}.`);
		}
	};

	checkCountAtLeast("chats", counts.chats);
	checkCountAtLeast("chat_messages", counts.chats);
	checkCountAtLeast("chat_image_snapshots", counts.chatImageSnapshots);
	checkCountAtLeast("jobs", counts.jobs);
	checkCountAtLeast("competencies", counts.competencies);
	checkCountAtLeast("evidence", counts.evidence);
	checkCountAtLeast("evidence_competencies", counts.evidenceCompetencyLinks);
	checkCountAtLeast("watchpoints", counts.watchpoints);
	checkCountAtLeast("observations", counts.observations);
	checkCountAtLeast("goals", counts.goals);
	checkCountAtLeast("exam_simulations", counts.examSimulations);

	const hasId = (table: string, id: string): boolean => Boolean(db.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id));
	for (const c of profile.chats) {
		if (!hasId("chats", c.record.id)) throw new Error(`Migrated chat missing after insert: ${c.record.id}`);
		if (!db.prepare("SELECT 1 FROM chat_messages WHERE chat_id = ?").get(c.record.id)) {
			throw new Error(`Migrated chat_messages missing after insert: ${c.record.id}`);
		}
		for (const snap of c.imageSnapshots) {
			if (
				!db
					.prepare("SELECT 1 FROM chat_image_snapshots WHERE chat_id = ? AND snapshot_id = ?")
					.get(c.record.id, snap.snapshotId)
			) {
				throw new Error(`Migrated image snapshot missing after insert: ${c.record.id}/${snap.snapshotId}`);
			}
		}
	}
	for (const job of profile.jobs) {
		if (!hasId("jobs", job.id)) throw new Error(`Migrated job missing after insert: ${job.id}`);
	}
	for (const comp of profile.competencies) {
		if (!hasId("competencies", comp.id)) throw new Error(`Migrated competency missing after insert: ${comp.id}`);
	}
	for (const ev of profile.evidence) {
		if (!db.prepare("SELECT 1 FROM evidence WHERE dedupe_key = ?").get(ev.dedupeKey)) {
			throw new Error(`Migrated evidence missing after insert: ${ev.dedupeKey}`);
		}
	}
	for (const wp of profile.watchpoints) {
		if (!hasId("watchpoints", wp.id)) throw new Error(`Migrated watchpoint missing after insert: ${wp.id}`);
	}
	for (const obs of profile.observations) {
		if (!hasId("observations", obs.id)) throw new Error(`Migrated observation missing after insert: ${obs.id}`);
	}
	for (const g of profile.goals) {
		if (!hasId("goals", g.id)) throw new Error(`Migrated goal missing after insert: ${g.id}`);
	}
	for (const { sim } of profile.examSimulations) {
		if (!hasId("exam_simulations", sim.id)) throw new Error(`Migrated exam simulation missing after insert: ${sim.id}`);
	}
	if (profile.curatorState !== null && !db.prepare("SELECT 1 FROM kv_state WHERE key = 'curator_state'").get()) {
		throw new Error("Migrated curator_state missing after insert.");
	}
	if (profile.activityIndex !== null && !db.prepare("SELECT 1 FROM kv_state WHERE key = 'activity_index'").get()) {
		throw new Error("Migrated activity_index missing after insert.");
	}

	const fkViolations = db.prepare("PRAGMA foreign_key_check").all();
	if (fkViolations.length > 0) {
		throw new Error(`Post-migration foreign key check failed with ${fkViolations.length} violation(s).`);
	}
}

/**
 * Validate and idempotently import all 6 legacy v0.8.2 JSON domains from `sourceDir`
 * into an open SQLite database `db`. Never mutates source files. Throws `LegacyMigrationError`
 * before writing anything if any legacy file or JSONL line is corrupt or unsupported.
 */
export function importLegacyJsonToSqlite(sourceDir: string, db: DatabaseSync): LegacyMigrationReport {
	const resolved = path.resolve(/* turbopackIgnore: true */ sourceDir);
	const validated = readAndValidateLegacyProfile(resolved);
	return writeValidatedLegacyProfile(validated, db, resolved);
}

function removeFileQuietly(filePath: string): void {
	try {
		fs.unlinkSync(/* turbopackIgnore: true */ filePath);
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
			throw err;
		}
	}
}

function removeDbArtifacts(dbPath: string): void {
	removeFileQuietly(dbPath);
	removeFileQuietly(`${dbPath}-wal`);
	removeFileQuietly(`${dbPath}-shm`);
	removeFileQuietly(`${dbPath}-journal`);
}

function removeOrphanedMigratingArtifacts(dir: string, targetDbPath: string): void {
	const baseName = `${path.basename(targetDbPath)}.migrating`;
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(/* turbopackIgnore: true */ dir, { withFileTypes: true });
	} catch {
		return;
	}
	for (const entry of entries) {
		if (!entry.isFile()) continue;
		if (
			entry.name === baseName ||
			entry.name.startsWith(`${baseName}-`) ||
			entry.name.startsWith(`${baseName}.`)
		) {
			removeFileQuietly(path.join(/* turbopackIgnore: true */ dir, entry.name));
		}
	}
}

/**
 * Atomically publish `stagingDbPath` at `targetDbPath` WITHOUT ever overwriting an existing target.
 * Returns `true` if published, or `false` if `targetDbPath` already exists (leaving target untouched).
 *
 * Refuses non-atomic copy fallbacks (such as `COPYFILE_EXCL`), because a crash mid-copy would leave
 * a corrupt partial `learnharness.db` at the final path that later startups treat as complete.
 */
function publishDbWithoutOverwrite(stagingDbPath: string, targetDbPath: string): boolean {
	try {
		fs.linkSync(/* turbopackIgnore: true */ stagingDbPath, /* turbopackIgnore: true */ targetDbPath);
		return true;
	} catch (linkErr) {
		const err = linkErr as NodeJS.ErrnoException;
		if (err.code === "EEXIST") return false;
		const codeLabel = err.code ? `${err.code}` : "unknown error";
		const wrapped = new Error(
			`Cannot atomically publish learnharness.db without overwrite (hard link failed with ${codeLabel}: ${err.message}). Refusing non-atomic copy fallback; legacy JSON source files remain untouched.`,
			{ cause: err },
		) as NodeJS.ErrnoException;
		if (err.code) wrapped.code = err.code;
		throw wrapped;
	}
}

/**
 * Crash-safe staging and activation of a v0.8.2 JSON profile into `<dataDir>/learnharness.db`:
 *
 * 1. Acquires the single-writer exclusive profile lock so parallel migrations cannot collide.
 * 2. Never overwrites an already-existing `learnharness.db` (enforced atomically via `linkSync` / `COPYFILE_EXCL`).
 * 3. Validates every legacy JSON/JSONL file strictly before writing anything (no silent skips).
 * 4. Cleans up orphaned `learnharness.db.migrating*` files from earlier crashed runs under the lock.
 * 5. Imports into a per-run `learnharness.db.migrating-<uuid>`, verifies counts + foreign keys + `PRAGMA integrity_check`.
 * 6. Flushes WAL (`PRAGMA wal_checkpoint(TRUNCATE)`) and switches journal mode to `DELETE` so
 *    zero data remains only in a WAL, then closes the SQLite handle cleanly.
 * 7. Runs a read-only `verifyDbIntegrity()` check on the closed standalone file and verifies
 *    no `-wal`/`-shm` sidecars remain.
 * 8. Atomically publishes `stagingDbPath` -> `learnharness.db` without overwrite, leaving all legacy
 *    JSON source files byte-for-byte intact.
 */
export function migrateLegacyProfileToSqlite(
	dataDir: string,
	options?: MigrateLegacyProfileOptions,
): MigrateLegacyProfileResult {
	const resolvedDir = path.resolve(/* turbopackIgnore: true */ dataDir);
	const targetDbPath = resolveAppDbPath(resolvedDir);

	const run = (): MigrateLegacyProfileResult => {
		if (fs.existsSync(/* turbopackIgnore: true */ targetDbPath)) {
			removeOrphanedMigratingArtifacts(resolvedDir, targetDbPath);
			return { status: "skipped_target_exists", targetDbPath, report: null };
		}

		if (!hasLegacyJsonData(resolvedDir)) {
			removeOrphanedMigratingArtifacts(resolvedDir, targetDbPath);
			return { status: "skipped_no_legacy_data", targetDbPath, report: null };
		}

		// Strict full read-only validation BEFORE creating any SQLite file.
		const validated = readAndValidateLegacyProfile(resolvedDir);

		// Remove any orphaned staging artifacts from an earlier interrupted run (safe under exclusive lock).
		removeOrphanedMigratingArtifacts(resolvedDir, targetDbPath);

		const stagingDbPath = `${targetDbPath}.migrating-${randomUUID()}`;
		let stagingDb: DatabaseSync | null = null;
		try {
			stagingDb = new DatabaseSync(stagingDbPath);
			stagingDb.exec("PRAGMA journal_mode = WAL;");
			stagingDb.exec("PRAGMA foreign_keys = ON;");
			stagingDb.exec("PRAGMA busy_timeout = 5000;");
			stagingDb.exec("PRAGMA synchronous = FULL;");
			ensureAppDbSchema(stagingDb);

			const report = writeValidatedLegacyProfile(validated, stagingDb, resolvedDir);

			// Flush all WAL frames into the main database file and exit WAL mode before closing.
			const ckpt = stagingDb.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get() as
				| { busy?: unknown; log?: unknown; checkpointed?: unknown }
				| undefined;
			const busy = Number(ckpt?.busy ?? -1);
			const logFrames = Number(ckpt?.log ?? -1);
			const checkpointedFrames = Number(ckpt?.checkpointed ?? -1);
			if (busy !== 0 || logFrames < 0 || checkpointedFrames !== logFrames) {
				throw new Error(
					`WAL checkpoint before activation was incomplete (busy=${busy}, log=${logFrames}, checkpointed=${checkpointedFrames}).`,
				);
			}

			const jm = stagingDb.prepare("PRAGMA journal_mode = DELETE").get() as { journal_mode?: unknown } | undefined;
			if (String(jm?.journal_mode ?? "").toLowerCase() !== "delete") {
				throw new Error(`Failed to switch staging database out of WAL mode (journal_mode=${String(jm?.journal_mode)}).`);
			}

			stagingDb.close();
			if (stagingDb.isOpen) {
				throw new Error("Staging database handle remained open after close().");
			}
			stagingDb = null;

			if (
				fs.existsSync(/* turbopackIgnore: true */ `${stagingDbPath}-wal`) ||
				fs.existsSync(/* turbopackIgnore: true */ `${stagingDbPath}-shm`)
			) {
				throw new Error("WAL or SHM sidecar files remained after flushing and closing staging database.");
			}

			const integrity = verifyDbIntegrity(stagingDbPath);
			if (!integrity.ok) {
				throw new Error(`Staging database failed standalone integrity check: ${integrity.details.join("; ")}`);
			}

			// Final guard right before activation: never overwrite an existing target DB.
			if (fs.existsSync(/* turbopackIgnore: true */ targetDbPath)) {
				removeDbArtifacts(stagingDbPath);
				return { status: "skipped_target_exists", targetDbPath, report: null };
			}

			options?.beforeActivate?.({ stagingDbPath, targetDbPath, report });

			const published = publishDbWithoutOverwrite(stagingDbPath, targetDbPath);
			removeDbArtifacts(stagingDbPath);
			if (!published) {
				return { status: "skipped_target_exists", targetDbPath, report: null };
			}
			return { status: "migrated", targetDbPath, report };
		} catch (err) {
			if (stagingDb) {
				try {
					if (stagingDb.isOpen) stagingDb.close();
				} catch {
					/* ignore close error during cleanup */
				}
				stagingDb = null;
			}
			removeDbArtifacts(stagingDbPath);
			throw err;
		}
	};

	if (isValidExclusiveToken(resolvedDir, options?._exclusiveToken)) {
		return run();
	}
	return withExclusiveProfileLockSync(resolvedDir, "legacy-migration", run);
}
