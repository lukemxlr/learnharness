import {
	clearPersonalProfileSection,
	createEmptyPersonalProfile,
	parsePersonalProfileBody,
	PERSONAL_PROFILE_SECTIONS,
	type PersonalLearningProfile,
	type PersonalProfileSection,
} from "../core/learner/personal-profile.ts";
import { withAppReadTransaction, withAppTransaction } from "../store/sqlite/db.ts";
import { readRules } from "../store/sqlite/tutor-context.ts";

export function tutorContextActive() {
	return withAppReadTransaction(db=>readRules(db).share);
}
import {
	deletePersonalProfile,
	readPersonalProfile,
	writePersonalProfile,
} from "../store/sqlite/personal-profile.ts";

export class PersonalProfileError extends Error {
	constructor(readonly status: 400, message: string) {
		super(message);
	}
}

export function getPersonalProfile(): PersonalLearningProfile {
	return withAppReadTransaction((db) => readPersonalProfile(db));
}

export function savePersonalProfile(raw: unknown): PersonalLearningProfile {
	const parsed = parsePersonalProfileBody(raw);
	if (!parsed.ok) {
		throw new PersonalProfileError(400, parsed.error);
	}
	return withAppTransaction((db) => writePersonalProfile(db, parsed.profile));
}

export function setPersonalProfileOnboardingSkipped(skipped: boolean): PersonalLearningProfile {
	return withAppTransaction((db) => {
		const current = readPersonalProfile(db);
		return writePersonalProfile(db, { ...current, onboardingSkipped: skipped });
	});
}

export function clearPersonalProfile(section?: string | null): { profile: PersonalLearningProfile; deleted: boolean } {
	const normalized = (section ?? "all").trim() as PersonalProfileSection;
	if (!PERSONAL_PROFILE_SECTIONS.includes(normalized)) {
		throw new PersonalProfileError(400, `Invalid profile section: ${String(section)}.`);
	}
	if (normalized === "all") {
		withAppTransaction((db) => {
			deletePersonalProfile(db);
		});
		return { profile: createEmptyPersonalProfile(), deleted: true };
	}
	const updated = withAppTransaction((db) => {
		const current = readPersonalProfile(db);
		const next = clearPersonalProfileSection(current, normalized);
		return writePersonalProfile(db, next);
	});
	return { profile: updated, deleted: false };
}
