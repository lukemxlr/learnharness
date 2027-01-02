import { PersonalProfilePage } from "@/components/profile/personal-profile-page";
import { summarizeComparableEvidence } from "@/src/core";
import { getLearnerMemorySnapshot, getPersonalProfile, getStudyModesOverview } from "@/src/server";
import { requirePageAuth } from "../_lib/auth.ts";

export const dynamic = "force-dynamic";

export default async function ProfilePage() {
	await requirePageAuth("/profile");
	const initialProfile = getPersonalProfile();
	const snapshot = getLearnerMemorySnapshot();
	const initialStudyModes = getStudyModesOverview();
	const comparableEvidence = summarizeComparableEvidence(snapshot.evidence);
	const strategyObservations = snapshot.observations.map((o) => ({
		id: o.id,
		kind: o.kind,
		scope: o.scope,
		subject: o.subject,
		statement: o.statement,
		status: o.status,
	}));
	return (
		<PersonalProfilePage
			initialProfile={initialProfile}
			comparableEvidence={comparableEvidence}
			strategyObservations={strategyObservations}
			initialStudyModes={initialStudyModes}
		/>
	);
}
