import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, beforeEach, describe, it } from "node:test";
import {
	buildTutorMemoryBrief,
	clearPersonalProfileSection,
	createEmptyPersonalProfile,
	isPersonalProfileEmpty,
	parsePersonalProfileBody,
	relevantBackgroundFields,
	sanitizePersonalProfile,
	summarizePersonalProfile,
	type PersonalLearningProfile,
} from "../src/core/index.ts";

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "lh-c02-profile-"));
const dataDir = path.join(tempRoot, "profile");
const authFile = path.join(tempRoot, "auth.json");
fs.mkdirSync(dataDir, { recursive: true });
fs.writeFileSync(authFile, "{}\n");

const savedEnv = {
	LH_DATA_DIR: process.env.LH_DATA_DIR,
	LH_AUTH_FILE: process.env.LH_AUTH_FILE,
};
process.env.LH_DATA_DIR = dataDir;
process.env.LH_AUTH_FILE = authFile;

const { GET, PUT, PATCH, DELETE } = await import("../app/api/learner/profile/route.ts");
const { bootstrapProfileStorage } = await import("../src/server/profile-bootstrap.ts");
const { getLearnerMemorySnapshot, getPersonalProfile, savePersonalProfile, createBackupSnapshotV2Async, restoreBackupSnapshotV2Async } = await import("../src/server/index.ts");
const { closeAllAppDbs } = await import("../src/store/sqlite/db.ts");
const { releaseAllProfileLocks } = await import("../src/store/sqlite/profile-lock.ts");

const boot = bootstrapProfileStorage(dataDir);
assert.equal(boot.ok, true, boot.ok ? "" : `bootstrap failed: ${boot.error}`);

after(() => {
	closeAllAppDbs();
	releaseAllProfileLocks();
	if (savedEnv.LH_DATA_DIR === undefined) delete process.env.LH_DATA_DIR;
	else process.env.LH_DATA_DIR = savedEnv.LH_DATA_DIR;
	if (savedEnv.LH_AUTH_FILE === undefined) delete process.env.LH_AUTH_FILE;
	else process.env.LH_AUTH_FILE = savedEnv.LH_AUTH_FILE;
	fs.rmSync(tempRoot, { recursive: true, force: true });
});

beforeEach(async () => {
	await DELETE(new Request("http://localhost/api/learner/profile", { method: "DELETE" }));
});

describe("C02 voluntary personal learning profile (core contract)", () => {
	it("shows only matching follow-up fields per background kind", () => {
		assert.deepEqual(relevantBackgroundFields("school"), ["country", "region", "schoolType", "gradeLevel", "courses"]);
		assert.deepEqual(relevantBackgroundFields("university"), ["fieldOfStudy", "semester", "degreeGoal", "focusAreas"]);
		assert.deepEqual(relevantBackgroundFields("vocational"), ["profession", "focusAreas"]);
		assert.deepEqual(relevantBackgroundFields("professional"), ["profession", "focusAreas"]);
		assert.deepEqual(relevantBackgroundFields("self_study"), ["focusAreas"]);
		assert.deepEqual(relevantBackgroundFields("other"), ["focusAreas"]);
		assert.deepEqual(relevantBackgroundFields(undefined), []);
	});

	it("validates strictly on write, sanitizes leniently on read, and supports section or full deletion", () => {
		const sample = {
			onboardingSkipped: false,
			background: {
				kind: "school",
				country: "Germany",
				region: "Bavaria",
				schoolType: "Gymnasium",
				gradeLevel: "12",
				courses: "Math LK, Physics LK",
				semester: "should-be-dropped-for-school",
			},
			goals: ["exam_prep", "better_grades"],
			subjects: [
				{
					id: "sub_math",
					name: "Mathematics",
					strengths: "Algebra",
					difficulties: "Integration by parts",
					targetGrade: "1.3",
					instructions: "Show intermediate algebra steps",
				},
			],
			preferences: {
				explanationDepth: "detailed",
				terminologyLevel: "balanced",
				hintStyle: "guided",
				addressForm: "informal",
				teachingLanguage: "de",
				dailyGoalMinutes: 45,
				freeformNotes: "Prefer intuitive examples before proofs",
			},
		};

		const parsed = parsePersonalProfileBody(sample);
		assert.equal(parsed.ok, true);
		if (parsed.ok) {
			assert.equal(parsed.profile.background.kind, "school");
			assert.equal(parsed.profile.background.semester, undefined, "irrelevant background fields are omitted");
			assert.equal(parsed.profile.subjects.length, 1);
			assert.equal(parsed.profile.subjects[0]!.targetGrade, "1.3");
			assert.equal(parsed.profile.preferences.dailyGoalMinutes, 45);
			assert.equal(isPersonalProfileEmpty(parsed.profile), false);
			assert.ok(summarizePersonalProfile(parsed.profile).includes("Mathematics"));

			const withoutPrefs = clearPersonalProfileSection(parsed.profile, "preferences");
			assert.deepEqual(withoutPrefs.preferences, {});
			assert.equal(withoutPrefs.subjects.length, 1);

			const clearedAll = clearPersonalProfileSection(parsed.profile, "all");
			assert.equal(isPersonalProfileEmpty(clearedAll), true);
			assert.deepEqual(clearedAll.subjects, []);
			assert.deepEqual(clearedAll.goals, []);
		}

		// Strict rejections
		assert.equal(parsePersonalProfileBody("bad").ok, false);
		assert.equal(parsePersonalProfileBody({ background: { kind: "alien" } }).ok, false);
		assert.equal(parsePersonalProfileBody({ goals: ["not_a_goal"] }).ok, false);
		assert.equal(parsePersonalProfileBody({ subjects: [{ name: "   " }] }).ok, false);
		assert.equal(parsePersonalProfileBody({ preferences: { dailyGoalMinutes: 0 } }).ok, false);
		assert.equal(parsePersonalProfileBody({ preferences: { dailyGoalMinutes: 999 } }).ok, false);

		// Lenient read sanitization
		const sanitized = sanitizePersonalProfile({
			background: { kind: "university", fieldOfStudy: "Physics", country: "ignored" },
			goals: ["exam_prep", "bogus", "exam_prep"],
			subjects: [{ id: "s1", name: "Physics", targetGrade: "1.0" }, { id: "s2", name: "  " }],
			preferences: { dailyGoalMinutes: -5, explanationDepth: "concise", hintStyle: "invalid" },
		});
		assert.equal(sanitized.background.kind, "university");
		assert.equal(sanitized.background.fieldOfStudy, "Physics");
		assert.equal(sanitized.background.country, undefined);
		assert.deepEqual(sanitized.goals, ["exam_prep"]);
		assert.equal(sanitized.subjects.length, 1);
		assert.equal(sanitized.preferences.dailyGoalMinutes, undefined);
		assert.equal(sanitized.preferences.explanationDepth, "concise");
		assert.equal(sanitized.preferences.hintStyle, undefined);
	});
});

describe("C02 API, mastery/tutor isolation, and V2 backup merge", () => {
	it("supports skipping, round-tripping, partial delete, and full delete via /api/learner/profile", async () => {
		const initialRes = await GET();
		assert.equal(initialRes.status, 200);
		const initial = (await initialRes.json()) as { profile: PersonalLearningProfile; tutorContextActive: boolean };
		assert.equal(initial.tutorContextActive, false);
		assert.equal(isPersonalProfileEmpty(initial.profile), true);

		// Skipping works without entering any profile data
		const skipRes = await PUT(new Request("http://localhost/api/learner/profile", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ onboardingSkipped: true }),
		}));
		assert.equal(skipRes.status, 200);
		const skipped = (await skipRes.json()) as { profile: PersonalLearningProfile };
		assert.equal(skipped.profile.onboardingSkipped, true);
		assert.equal(isPersonalProfileEmpty(skipped.profile), true);

		// Save full profile
		const saveRes = await PUT(new Request("http://localhost/api/learner/profile", {
			method: "PUT",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				background: { kind: "university", fieldOfStudy: "Computer Science", semester: "4" },
				goals: ["exam_prep", "long_term_mastery"],
				subjects: [{ id: "sub_alg", name: "Algorithms", targetGrade: "1.0", difficulties: "DP" }],
				preferences: { explanationDepth: "concise", dailyGoalMinutes: 30, freeformNotes: "SECRET_C02_NOTE" },
			}),
		}));
		assert.equal(saveRes.status, 200);
		const saved = (await saveRes.json()) as { profile: PersonalLearningProfile; tutorContextActive: boolean };
		assert.equal(saved.tutorContextActive, false);
		assert.equal(saved.profile.background.fieldOfStudy, "Computer Science");
		assert.ok(saved.profile.updatedAt);

		// PATCH onboardingSkipped preserves all saved profile data atomically
		const patchRes = await PATCH(new Request("http://localhost/api/learner/profile", {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ onboardingSkipped: true }),
		}));
		assert.equal(patchRes.status, 200);
		const patched = (await patchRes.json()) as { profile: PersonalLearningProfile };
		assert.equal(patched.profile.onboardingSkipped, true);
		assert.equal(patched.profile.background.fieldOfStudy, "Computer Science");
		assert.equal(patched.profile.subjects.length, 1);

		const badPatchRes = await PATCH(new Request("http://localhost/api/learner/profile", {
			method: "PATCH",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ onboardingSkipped: "yes" }),
		}));
		assert.equal(badPatchRes.status, 400);

		// Partial delete: clear only preferences
		const delPrefsRes = await DELETE(new Request("http://localhost/api/learner/profile?section=preferences", { method: "DELETE" }));
		assert.equal(delPrefsRes.status, 200);
		const afterPrefs = (await delPrefsRes.json()) as { profile: PersonalLearningProfile };
		assert.deepEqual(afterPrefs.profile.preferences, {});
		assert.equal(afterPrefs.profile.subjects.length, 1);

		// Full delete
		const delAllRes = await DELETE(new Request("http://localhost/api/learner/profile", { method: "DELETE" }));
		assert.equal(delAllRes.status, 200);
		const afterAll = (await delAllRes.json()) as { profile: PersonalLearningProfile; deleted: boolean };
		assert.equal(afterAll.deleted, true);
		assert.equal(isPersonalProfileEmpty(afterAll.profile), true);
		assert.equal(afterAll.profile.updatedAt, null);
	});

	it("keeps goals, self-assessments, and target grades completely separate from verified mastery and tutor briefs (C03 boundary)", async () => {
		savePersonalProfile({
			background: { kind: "school", schoolType: "Gymnasium", gradeLevel: "13" },
			goals: ["exam_prep", "better_grades"],
			subjects: [{ id: "sub_phys", name: "Physics", strengths: "Mechanics", targetGrade: "1.0", instructions: "SECRET_SUBJECT_RULE" }],
			preferences: { freeformNotes: "SECRET_C02_NOTE", dailyGoalMinutes: 60 },
		});

		const memory = getLearnerMemorySnapshot();
		assert.equal(memory.competencies.length, 0, "saving personal profile never creates competencies");
		assert.equal(memory.evidence.length, 0, "saving personal profile never creates mastery evidence");
		assert.equal(memory.watchpoints.length, 0, "saving personal profile never creates watchpoints");

		const brief = buildTutorMemoryBrief({
			competencies: memory.competencies,
			watchpoints: memory.watchpoints,
			observations: memory.observations,
			learningContext: { subject: "Physics" },
		});
		const briefText = JSON.stringify(brief ?? "");
		assert.equal(briefText.includes("SECRET_C02_NOTE"), false, "C02 must not inject personal profile into tutor brief before C03");
		assert.equal(briefText.includes("SECRET_SUBJECT_RULE"), false);
		assert.equal(briefText.includes("1.0"), false);
	});

	it("preserves personal_profile across V2 backup export and merge restore", async () => {
		const { changeTutorContext, profileOverview } = await import("../src/server/tutor-context.ts");
		changeTutorContext({ action: "share", enabled: true });
		const saved = savePersonalProfile({
			background: { kind: "self_study", focusAreas: "Linear Algebra" },
			goals: ["long_term_mastery"],
			subjects: [{ id: "sub_la", name: "Linear Algebra", targetGrade: "A" }],
			preferences: { explanationDepth: "detailed", dailyGoalMinutes: 40 },
		});
		assert.equal(saved.background.focusAreas, "Linear Algebra");

		const backup = await createBackupSnapshotV2Async({ dataDir, reason: "manual", includeLibrary: false });
		// Delete personal profile locally, then merge-restore backup
		await DELETE(new Request("http://localhost/api/learner/profile", { method: "DELETE" }));
		assert.equal(isPersonalProfileEmpty(getPersonalProfile()), true);

		changeTutorContext({ action: "share", enabled: true });
		const restored = await restoreBackupSnapshotV2Async({ id: backup.id, dataDir, mode: "merge" });
		assert.equal(profileOverview().rules.share, false);
		assert.equal(restored.dryRun, false);
		const afterMerge = getPersonalProfile();
		assert.equal(afterMerge.background.kind, "self_study");
		assert.equal(afterMerge.background.focusAreas, "Linear Algebra");
		assert.equal(afterMerge.subjects[0]?.targetGrade, "A");
		assert.equal(afterMerge.preferences.dailyGoalMinutes, 40);

		// Newer target edit is preserved over older backup on re-merge
		await new Promise((resolve) => setTimeout(resolve, 15));
		savePersonalProfile({
			background: { kind: "university", fieldOfStudy: "Applied Math" },
			goals: ["exam_prep"],
			subjects: [{ id: "sub_la", name: "Linear Algebra", targetGrade: "1.0" }],
			preferences: { dailyGoalMinutes: 55 },
		});
		changeTutorContext({ action: "share", enabled: true });
		const reMerged = await restoreBackupSnapshotV2Async({ id: backup.id, dataDir, mode: "merge" });
		assert.equal(profileOverview().rules.share, true);
		assert.equal(reMerged.dryRun, false);
		const afterReMerge = getPersonalProfile();
		assert.equal(afterReMerge.background.kind, "university");
		assert.equal(afterReMerge.background.fieldOfStudy, "Applied Math");
		assert.equal(afterReMerge.preferences.dailyGoalMinutes, 55);

		// Sanity check createEmptyPersonalProfile helper
		assert.equal(isPersonalProfileEmpty(createEmptyPersonalProfile()), true);
	});
});
