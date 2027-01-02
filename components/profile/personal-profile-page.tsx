"use client";
import { ProfileContext } from "./tutor-context";
import { StudyModesSection } from "./study-modes-section";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { BookOpenCheckIcon, CheckCircle2Icon, SparklesIcon, Trash2Icon } from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { Button } from "@/components/ui/button";
import {
	isPersonalProfileEmpty,
	summarizePersonalProfile,
	validateDailyGoalInput,
	type ComparableEvidenceSummary,
	type PersonalLearningProfile,
	type PersonalProfileSection,
	type StrategyObservationSummary,
	type StudyModesOverview,
} from "@/src/core";
import {
	BackgroundStep,
	EMPTY_PENDING_SUBJECT,
	GoalsSubjectsStep,
	hasAnyPendingSubjectInput,
	PersonalProfileWizardDialog,
	PreferencesStep,
	validateAndAppendPendingSubject,
	type PendingSubjectDraft,
} from "./personal-profile-editor.tsx";
import {
	clearPersonalProfileClient,
	savePersonalProfileClient,
	usePersonalProfile,
} from "./profile-store.ts";

function formatGoalInput(minutes: number | undefined): string {
	return typeof minutes === "number" ? String(minutes) : "";
}

export function PersonalProfilePage({
	initialProfile,
	comparableEvidence = [],
	strategyObservations = [],
	initialStudyModes,
}: {
	initialProfile: PersonalLearningProfile;
	comparableEvidence?: ComparableEvidenceSummary[];
	strategyObservations?: StrategyObservationSummary[];
	initialStudyModes?: StudyModesOverview;
}) {
	const { profile } = usePersonalProfile(initialProfile);
	const [baselineProfile, setBaselineProfile] = useState<PersonalLearningProfile>(initialProfile);
	const [draft, setDraft] = useState<PersonalLearningProfile>(initialProfile);
	const [pendingSubject, setPendingSubject] = useState<PendingSubjectDraft>(EMPTY_PENDING_SUBJECT);
	const [dailyGoalInput, setDailyGoalInput] = useState<string>(() =>
		formatGoalInput(initialProfile.preferences.dailyGoalMinutes),
	);
	const [busy, setBusy] = useState(false);
	const [status, setStatus] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
	const [wizardOpen, setWizardOpen] = useState(false);
	const lastSyncedProfileRef = useRef<PersonalLearningProfile>(initialProfile);

	// Compare local edits against the baseline this draft started from (not incoming cross-tab updates).
	const dirty = useMemo(() => {
		if (hasAnyPendingSubjectInput(pendingSubject)) return true;
		if (dailyGoalInput.trim() !== formatGoalInput(baselineProfile.preferences.dailyGoalMinutes)) return true;
		return (
			JSON.stringify(draft.background) !== JSON.stringify(baselineProfile.background) ||
			JSON.stringify(draft.goals) !== JSON.stringify(baselineProfile.goals) ||
			JSON.stringify(draft.subjects) !== JSON.stringify(baselineProfile.subjects) ||
			JSON.stringify(draft.preferences) !== JSON.stringify(baselineProfile.preferences)
		);
	}, [draft, baselineProfile, pendingSubject, dailyGoalInput]);

	const dirtyRef = useRef(dirty);
	dirtyRef.current = dirty;

	useEffect(() => {
		if (JSON.stringify(profile) === JSON.stringify(lastSyncedProfileRef.current)) return;
		lastSyncedProfileRef.current = profile;
		// When untouched, adopt remote/cross-tab updates into the form cleanly; when dirty, preserve unsaved local edits.
		if (!dirtyRef.current) {
			setBaselineProfile(profile);
			setDraft(profile);
			setDailyGoalInput(formatGoalInput(profile.preferences.dailyGoalMinutes));
		} else {
			setBaselineProfile((prev) => ({
				...prev,
				onboardingSkipped: profile.onboardingSkipped,
				updatedAt: profile.updatedAt,
			}));
			setDraft((prev) => ({
				...prev,
				onboardingSkipped: profile.onboardingSkipped,
				updatedAt: profile.updatedAt,
			}));
		}
	}, [profile]);

	const emptyProfile = isPersonalProfileEmpty(profile);

	async function handleSave() {
		const goalCheck = validateDailyGoalInput(dailyGoalInput);
		if (!goalCheck.ok) {
			setStatus(null);
			setError(goalCheck.error);
			return;
		}
		const basePayload: PersonalLearningProfile = {
			...draft,
			onboardingSkipped: false,
			preferences: {
				...draft.preferences,
				...(goalCheck.value !== undefined ? { dailyGoalMinutes: goalCheck.value } : {}),
			},
		};
		if (goalCheck.value === undefined) {
			delete basePayload.preferences.dailyGoalMinutes;
		}
		const pendingCheck = validateAndAppendPendingSubject(basePayload, pendingSubject);
		if (!pendingCheck.ok) {
			setStatus(null);
			setError(pendingCheck.error);
			return;
		}

		setBusy(true);
		setError(null);
		setStatus(null);
		const res = await savePersonalProfileClient(pendingCheck.profile);
		setBusy(false);
		if (!res.ok) {
			setError(res.error);
			return;
		}
		lastSyncedProfileRef.current = res.profile;
		setBaselineProfile(res.profile);
		setDraft(res.profile);
		setPendingSubject(EMPTY_PENDING_SUBJECT);
		setDailyGoalInput(formatGoalInput(res.profile.preferences.dailyGoalMinutes));
		setConfirmDeleteAll(false);
		setStatus("Learning profile saved.");
	}

	async function handleClearSection(section: Exclude<PersonalProfileSection, "all">) {
		setBusy(true);
		setError(null);
		setStatus(null);
		const res = await clearPersonalProfileClient(section);
		setBusy(false);
		if (!res.ok) {
			setError(res.error);
			return;
		}
		lastSyncedProfileRef.current = res.profile;
		setBaselineProfile(res.profile);
		// Only clear the targeted section locally so unsaved edits in other sections survive.
		setDraft((prev) => {
			if (section === "background") {
				return { ...prev, background: {}, updatedAt: res.profile.updatedAt };
			}
			if (section === "goals_subjects") {
				return { ...prev, goals: [], subjects: [], updatedAt: res.profile.updatedAt };
			}
			return { ...prev, preferences: {}, updatedAt: res.profile.updatedAt };
		});
		if (section === "goals_subjects") {
			setPendingSubject(EMPTY_PENDING_SUBJECT);
		} else if (section === "preferences") {
			setDailyGoalInput("");
		}
		setStatus(
			section === "background"
				? "Background cleared."
				: section === "goals_subjects"
					? "Goals and subjects cleared."
					: "Preferences cleared.",
		);
	}

	async function handleDeleteAll() {
		setBusy(true);
		setError(null);
		setStatus(null);
		const res = await clearPersonalProfileClient("all");
		setBusy(false);
		if (!res.ok) {
			setError(res.error);
			return;
		}
		lastSyncedProfileRef.current = res.profile;
		setBaselineProfile(res.profile);
		setDraft(res.profile);
		setPendingSubject(EMPTY_PENDING_SUBJECT);
		setDailyGoalInput("");
		setConfirmDeleteAll(false);
		setStatus("Learning profile deleted.");
	}

	return (
		<div className="study-page flex h-dvh flex-col bg-background text-foreground font-sans" data-testid="personal-profile-page">
			<TopBar>
				<h1 className="font-title text-2xl sm:text-3xl tracking-tight truncate">Learning Profile</h1>
				<div className="flex-1" aria-hidden="true" />
				<div className="flex shrink-0 items-center gap-2">
					<Button
						type="button"
						variant="outline"
						size="sm"
						data-testid="profile-open-wizard"
						onClick={() => setWizardOpen(true)}
						className="min-h-11 min-w-11 gap-1.5"
					>
						<SparklesIcon className="size-3.5" aria-hidden="true" />
						<span className="max-sm:sr-only">3-step setup</span>
					</Button>
					<Button asChild variant="outline" size="sm" className="min-h-11 gap-1.5">
						<Link prefetch={false} href="/memory" data-testid="profile-link-progress">
							<BookOpenCheckIcon className="size-3.5" aria-hidden="true" />
							<span>Progress</span>
						</Link>
					</Button>
				</div>
			</TopBar>

			<main className="flex-1 overflow-y-auto px-5 py-5 sm:px-6">
				<div className="mx-auto max-w-3xl space-y-6 pb-12">
					<ProfileContext profile={profile} dirty={dirty || busy} />
					<div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border/80 bg-card/60 px-4 py-3.5">
						<div className="space-y-0.5 min-w-0">
							<p className="text-sm font-medium text-foreground">Voluntary personal profile</p>
							<p className="text-xs text-muted-foreground" data-testid="profile-page-summary">
								{summarizePersonalProfile(profile)}
							</p>
						</div>
						<Button
							type="button"
							size="sm"
							disabled={busy || !dirty}
							data-testid="profile-save-top"
							onClick={() => void handleSave()}
							className="study-primary min-h-11 px-4"
						>
							{busy ? "Saving…" : dirty ? "Save changes" : "Saved"}
						</Button>
					</div>

					{status && (
						<div
							role="status"
							data-testid="profile-status-banner"
							className="flex items-center gap-2 rounded-xl border border-border bg-card px-4 py-2.5 text-sm text-foreground"
						>
							<CheckCircle2Icon className="size-4 shrink-0 text-success" aria-hidden="true" />
							<span>{status}</span>
						</div>
					)}

					{error && (
						<div
							role="alert"
							data-testid="profile-error-banner"
							className="rounded-xl border border-error/40 bg-error/10 px-4 py-2.5 text-sm text-error"
						>
							{error}
						</div>
					)}

					<section className="rounded-2xl border border-border bg-card/50 p-5">
						<BackgroundStep
							value={draft.background}
							disabled={busy}
							onChange={(background) => setDraft((prev) => ({ ...prev, background }))}
							onClearSection={() => void handleClearSection("background")}
						/>
					</section>

					<section className="rounded-2xl border border-border bg-card/50 p-5">
						<GoalsSubjectsStep
							goals={draft.goals}
							subjects={draft.subjects}
							pendingSubject={pendingSubject}
							disabled={busy}
							onPendingSubjectChange={setPendingSubject}
							onGoalsChange={(goals) => setDraft((prev) => ({ ...prev, goals }))}
							onSubjectsChange={(subjects) => setDraft((prev) => ({ ...prev, subjects }))}
							onClearSection={() => void handleClearSection("goals_subjects")}
						/>
					</section>

					<section className="rounded-2xl border border-border bg-card/50 p-5">
						<PreferencesStep
							subjects={draft.subjects}
							value={draft.preferences}
							dailyGoalInput={dailyGoalInput}
							comparableEvidence={comparableEvidence}
							strategyObservations={strategyObservations}
							disabled={busy}
							onDailyGoalInputChange={setDailyGoalInput}
							onChange={(preferences) => setDraft((prev) => ({ ...prev, preferences }))}
							onClearSection={() => void handleClearSection("preferences")}
						/>
					</section>

					<StudyModesSection initial={initialStudyModes} />

					<div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-card/50 px-5 py-4">
						<div className="space-y-0.5">
							<p className="text-sm font-medium text-foreground">Delete learning profile</p>
							<p className="text-xs text-muted-foreground">
								Removes voluntary entries, profile versions and suggestion decisions. Sharing turns off. Progress, study notes, chats, sent request records, library files and existing backups remain.
							</p>
						</div>
						{confirmDeleteAll ? (
							<div className="flex items-center gap-2">
								<Button
									type="button"
									variant="outline"
									size="sm"
									disabled={busy}
									data-testid="profile-delete-cancel"
									onClick={() => setConfirmDeleteAll(false)}
									className="min-h-11"
								>
									Cancel
								</Button>
								<Button
									type="button"
									variant="outline"
									size="sm"
									disabled={busy}
									data-testid="profile-delete-confirm"
									onClick={() => void handleDeleteAll()}
									className="min-h-11 border-error/50 text-error hover:bg-error/10"
								>
									Confirm delete
								</Button>
							</div>
						) : (
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={busy || (emptyProfile && !profile.onboardingSkipped)}
								data-testid="profile-delete-all"
								onClick={() => setConfirmDeleteAll(true)}
								className="min-h-11 gap-1.5 text-error hover:bg-error/10"
							>
								<Trash2Icon className="size-4" aria-hidden="true" />
								<span>Delete entire profile</span>
							</Button>
						)}
					</div>

					<div className="flex justify-end">
						<Button
							type="button"
							size="sm"
							disabled={busy || !dirty}
							data-testid="profile-save-bottom"
							onClick={() => void handleSave()}
							className="study-primary min-h-11 px-5"
						>
							{busy ? "Saving…" : dirty ? "Save changes" : "All changes saved"}
						</Button>
					</div>
				</div>
			</main>

			<PersonalProfileWizardDialog
				open={wizardOpen}
				onClose={() => setWizardOpen(false)}
				onSaved={(saved) => {
					lastSyncedProfileRef.current = saved;
					setBaselineProfile(saved);
					setDraft(saved);
					setPendingSubject(EMPTY_PENDING_SUBJECT);
					setDailyGoalInput(formatGoalInput(saved.preferences.dailyGoalMinutes));
					setStatus("Learning profile saved.");
				}}
			/>
		</div>
	);
}
