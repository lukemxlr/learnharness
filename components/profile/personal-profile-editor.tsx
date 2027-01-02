"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import {
	ArrowLeftIcon,
	ArrowRightIcon,
	CheckIcon,
	InfoIcon,
	PlusIcon,
	Trash2Icon,
	XIcon,
} from "lucide-react";
import { StyleSelect } from "../lesson-controls";
import { LearningStrategiesSection } from "./learning-strategies-section";
import { HostDialog } from "@/components/host-dialog";
import { Button } from "@/components/ui/button";
import {
	ADDRESS_FORM_LABELS,
	ADDRESS_FORMS,
	BACKGROUND_KIND_LABELS,
	EXPLANATION_DEPTH_LABELS,
	EXPLANATION_DEPTHS,
	GOAL_LABELS,
	HINT_STYLE_LABELS,
	HINT_STYLES,
	PERSONAL_PROFILE_BACKGROUND_KINDS,
	PERSONAL_PROFILE_DAILY_GOAL_MAX,
	PERSONAL_PROFILE_DAILY_GOAL_MIN,
	PERSONAL_PROFILE_GOALS,
	PERSONAL_PROFILE_MAX_SUBJECTS,
	TEACHING_LANGUAGE_LABELS,
	TEACHING_LANGUAGES,
	TERMINOLOGY_LEVEL_LABELS,
	TERMINOLOGY_LEVELS,
	relevantBackgroundFields,
	validateDailyGoalInput,
	type AddressForm,
	type ComparableEvidenceSummary,
	type ExplanationDepth,
	type HintStyle,
	type PersonalLearningProfile,
	type PersonalProfileBackground,
	type PersonalProfileBackgroundField,
	type PersonalProfileBackgroundKind,
	type PersonalProfileGoal,
	type PersonalProfilePreferences,
	type PersonalProfileSubject,
	type StrategyObservationSummary,
	type TeachingLanguage,
	type TerminologyLevel,
} from "@/src/core";
import {
	savePersonalProfileClient,
	skipPersonalProfileClient,
	usePersonalProfile,
} from "./profile-store.ts";
import { cn } from "@/lib/utils";

const BACKGROUND_FIELD_META: Record<
	PersonalProfileBackgroundField,
	{ label: string; placeholder: string; multiline?: boolean }
> = {
	country: { label: "Country", placeholder: "e.g., Germany, Austria, USA" },
	region: { label: "State / Region", placeholder: "e.g., Bavaria, NRW" },
	schoolType: { label: "School type", placeholder: "e.g., Gymnasium, Realschule, High School" },
	gradeLevel: { label: "Grade / Year", placeholder: "e.g., Grade 12, Year 11" },
	courses: { label: "Focus courses / tracks", placeholder: "e.g., Math LK, Physics LK, English", multiline: true },
	fieldOfStudy: { label: "Field of study", placeholder: "e.g., Computer Science, Mechanical Engineering" },
	semester: { label: "Current semester / year", placeholder: "e.g., 4th semester, 2nd year" },
	degreeGoal: { label: "Degree goal", placeholder: "e.g., B.Sc., M.Sc., State exam" },
	profession: { label: "Profession / training field", placeholder: "e.g., Software Developer, Nursing, Electrician" },
	focusAreas: { label: "Focus areas / topics", placeholder: "e.g., Linear Algebra, Cloud Security, Statistics", multiline: true },
};

const INPUT_CLASS =
	"min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background";

const TEXTAREA_CLASS =
	"min-h-20 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background";

export interface PendingSubjectDraft {
	name: string;
	strengths: string;
	difficulties: string;
	targetGrade: string;
	instructions: string;
}

export const EMPTY_PENDING_SUBJECT: PendingSubjectDraft = {
	name: "",
	strengths: "",
	difficulties: "",
	targetGrade: "",
	instructions: "",
};

export function hasAnyPendingSubjectInput(pending: PendingSubjectDraft): boolean {
	return (
		pending.name.trim().length > 0 ||
		pending.strengths.trim().length > 0 ||
		pending.difficulties.trim().length > 0 ||
		pending.targetGrade.trim().length > 0 ||
		pending.instructions.trim().length > 0
	);
}

function makeSubjectId(name: string, existing: readonly PersonalProfileSubject[]): string {
	const used = new Set(existing.map((s) => s.id));
	const base =
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "_")
			.replace(/^_+|_+$/g, "")
			.slice(0, 32) || "subject";
	let candidate = `sub_${base}`;
	let n = 2;
	while (used.has(candidate)) {
		candidate = `sub_${base}_${n++}`;
	}
	return candidate;
}

export function validateAndAppendPendingSubject(
	profile: PersonalLearningProfile,
	pending: PendingSubjectDraft,
): { ok: true; profile: PersonalLearningProfile; added: boolean } | { ok: false; error: string } {
	const name = pending.name.trim();
	const hasDetails =
		pending.strengths.trim().length > 0 ||
		pending.difficulties.trim().length > 0 ||
		pending.targetGrade.trim().length > 0 ||
		pending.instructions.trim().length > 0;
	if (!name && !hasDetails) {
		return { ok: true, profile, added: false };
	}
	if (!name && hasDetails) {
		return {
			ok: false,
			error: "Enter a subject name to save the pending subject details, or clear those fields first.",
		};
	}
	if (profile.subjects.length >= PERSONAL_PROFILE_MAX_SUBJECTS) {
		return {
			ok: false,
			error: `At most ${PERSONAL_PROFILE_MAX_SUBJECTS} subjects are supported. Remove a subject before adding another.`,
		};
	}
	const subject: PersonalProfileSubject = {
		id: makeSubjectId(name, profile.subjects),
		name,
		...(pending.strengths.trim() ? { strengths: pending.strengths.trim() } : {}),
		...(pending.difficulties.trim() ? { difficulties: pending.difficulties.trim() } : {}),
		...(pending.targetGrade.trim() ? { targetGrade: pending.targetGrade.trim() } : {}),
		...(pending.instructions.trim() ? { instructions: pending.instructions.trim() } : {}),
	};
	return { ok: true, profile: { ...profile, subjects: [...profile.subjects, subject] }, added: true };
}

export function BackgroundStep({
	value,
	onChange,
	onClearSection,
	disabled = false,
}: {
	value: PersonalProfileBackground;
	onChange: (next: PersonalProfileBackground) => void;
	onClearSection?: () => void;
	disabled?: boolean;
}) {
	const uid = useId();
	const radioRefs = useRef<Array<HTMLButtonElement | null>>([]);
	const fields = relevantBackgroundFields(value.kind);

	function selectKind(kind: PersonalProfileBackgroundKind, allowToggleOff = true) {
		if (allowToggleOff && value.kind === kind) {
			onChange({});
			return;
		}
		const allowed = relevantBackgroundFields(kind);
		const next: PersonalProfileBackground = { kind };
		for (const field of allowed) {
			if (value[field]) next[field] = value[field];
		}
		onChange(next);
	}

	function handleRadioKeyDown(index: number, event: KeyboardEvent<HTMLButtonElement>) {
		const count = PERSONAL_PROFILE_BACKGROUND_KINDS.length;
		let nextIndex: number | null = null;
		if (event.key === "ArrowRight" || event.key === "ArrowDown") {
			nextIndex = (index + 1) % count;
		} else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
			nextIndex = (index - 1 + count) % count;
		} else if (event.key === "Home") {
			nextIndex = 0;
		} else if (event.key === "End") {
			nextIndex = count - 1;
		}
		if (nextIndex === null) return;
		event.preventDefault();
		const nextKind = PERSONAL_PROFILE_BACKGROUND_KINDS[nextIndex]!;
		selectKind(nextKind, false);
		radioRefs.current[nextIndex]?.focus();
	}

	function setField(field: PersonalProfileBackgroundField, raw: string) {
		const next: PersonalProfileBackground = { ...value };
		if (raw.trim().length > 0) next[field] = raw;
		else delete next[field];
		onChange(next);
	}

	const hasAny = Boolean(value.kind);
	const selectedIndex = value.kind ? PERSONAL_PROFILE_BACKGROUND_KINDS.indexOf(value.kind) : -1;

	return (
		<div className="space-y-4" data-testid="profile-step-background">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div>
					<h3 className="text-base font-semibold text-foreground">Background</h3>
					<p className="text-xs text-muted-foreground">
						Optional context about your current learning situation. Only follow-up fields relevant to your choice are shown.
					</p>
				</div>
				{hasAny && onClearSection && (
					<Button
						type="button"
						variant="ghost"
						size="sm"
						disabled={disabled}
						data-testid="profile-clear-background"
						onClick={onClearSection}
						className="min-h-11 gap-1.5 text-xs text-muted-foreground hover:text-error"
					>
						<Trash2Icon className="size-3.5" aria-hidden="true" />
						<span>Clear background</span>
					</Button>
				)}
			</div>

			<div className="grid grid-cols-1 gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Learning background">
				{PERSONAL_PROFILE_BACKGROUND_KINDS.map((kind, idx) => {
					const meta = BACKGROUND_KIND_LABELS[kind];
					const selected = value.kind === kind;
					const tabIndex = selectedIndex === -1 ? (idx === 0 ? 0 : -1) : selected ? 0 : -1;
					return (
						<button
							key={kind}
							ref={(el) => {
								radioRefs.current[idx] = el;
							}}
							type="button"
							role="radio"
							aria-checked={selected}
							tabIndex={tabIndex}
							data-testid={`profile-bg-kind-${kind}`}
							onClick={() => selectKind(kind, true)}
							onKeyDown={(e) => handleRadioKeyDown(idx, e)}
							className={cn(
								"flex min-h-11 flex-col items-start rounded-xl border px-3.5 py-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
								selected
									? "border-foreground bg-accent/70 text-foreground"
									: "border-border bg-card/60 text-foreground/90 hover:bg-accent/40",
							)}
						>
							<span className="flex w-full items-center justify-between gap-2 text-sm font-medium">
								<span>{meta.label}</span>
								{selected && <CheckIcon className="size-4 shrink-0 text-foreground" aria-hidden="true" />}
							</span>
							<span className="mt-0.5 text-xs text-muted-foreground">{meta.description}</span>
						</button>
					);
				})}
			</div>

			{fields.length > 0 && (
				<div
					data-testid="profile-bg-followups"
					className="grid grid-cols-1 gap-3 rounded-xl border border-border/70 bg-card/40 p-4 sm:grid-cols-2"
				>
					{fields.map((field) => {
						const meta = BACKGROUND_FIELD_META[field];
						const inputId = `${uid}-bg-${field}`;
						return (
							<div key={field} className={cn("space-y-1", meta.multiline && "sm:col-span-2")}>
								<label htmlFor={inputId} className="block text-xs font-medium text-foreground">
									{meta.label} <span className="font-normal text-muted-foreground">(optional)</span>
								</label>
								{meta.multiline ? (
									<textarea
										id={inputId}
										data-testid={`profile-bg-field-${field}`}
										value={value[field] ?? ""}
										onChange={(e) => setField(field, e.target.value)}
										placeholder={meta.placeholder}
										className={TEXTAREA_CLASS}
									/>
								) : (
									<input
										id={inputId}
										type="text"
										data-testid={`profile-bg-field-${field}`}
										value={value[field] ?? ""}
										onChange={(e) => setField(field, e.target.value)}
										placeholder={meta.placeholder}
										className={INPUT_CLASS}
									/>
								)}
							</div>
						);
					})}
				</div>
			)}
		</div>
	);
}

export function GoalsSubjectsStep({
	goals,
	subjects,
	pendingSubject,
	onPendingSubjectChange,
	onGoalsChange,
	onSubjectsChange,
	onClearSection,
	disabled = false,
}: {
	goals: PersonalProfileGoal[];
	subjects: PersonalProfileSubject[];
	pendingSubject: PendingSubjectDraft;
	onPendingSubjectChange: (next: PendingSubjectDraft) => void;
	onGoalsChange: (next: PersonalProfileGoal[]) => void;
	onSubjectsChange: (next: PersonalProfileSubject[]) => void;
	onClearSection?: () => void;
	disabled?: boolean;
}) {
	const uid = useId();
	const [addError, setAddError] = useState<string | null>(null);

	function toggleGoal(goal: PersonalProfileGoal) {
		if (goals.includes(goal)) {
			onGoalsChange(goals.filter((g) => g !== goal));
		} else {
			onGoalsChange([...goals, goal]);
		}
	}

	function handleAddSubject() {
		const name = pendingSubject.name.trim();
		if (!name) {
			setAddError("Enter a subject name first.");
			return;
		}
		if (subjects.length >= PERSONAL_PROFILE_MAX_SUBJECTS) {
			setAddError(`At most ${PERSONAL_PROFILE_MAX_SUBJECTS} subjects can be added.`);
			return;
		}
		setAddError(null);
		const entry: PersonalProfileSubject = {
			id: makeSubjectId(name, subjects),
			name,
			...(pendingSubject.strengths.trim() ? { strengths: pendingSubject.strengths.trim() } : {}),
			...(pendingSubject.difficulties.trim() ? { difficulties: pendingSubject.difficulties.trim() } : {}),
			...(pendingSubject.targetGrade.trim() ? { targetGrade: pendingSubject.targetGrade.trim() } : {}),
			...(pendingSubject.instructions.trim() ? { instructions: pendingSubject.instructions.trim() } : {}),
		};
		onSubjectsChange([...subjects, entry]);
		onPendingSubjectChange(EMPTY_PENDING_SUBJECT);
	}

	function updateSubject(id: string, patch: Partial<PersonalProfileSubject>) {
		onSubjectsChange(
			subjects.map((item) => {
				if (item.id !== id) return item;
				const merged: PersonalProfileSubject = { ...item, ...patch };
				if (!merged.strengths?.trim()) delete merged.strengths;
				if (!merged.difficulties?.trim()) delete merged.difficulties;
				if (!merged.targetGrade?.trim()) delete merged.targetGrade;
				if (!merged.instructions?.trim()) delete merged.instructions;
				return merged;
			}),
		);
	}

	function removeSubject(id: string) {
		onSubjectsChange(subjects.filter((item) => item.id !== id));
	}

	const hasAny = goals.length > 0 || subjects.length > 0 || hasAnyPendingSubjectInput(pendingSubject);

	return (
		<div className="space-y-5" data-testid="profile-step-goals-subjects">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div>
					<h3 className="text-base font-semibold text-foreground">Learning Goals &amp; Subjects</h3>
					<p className="text-xs text-muted-foreground">
						Capture what you are aiming for and how you assess your own subjects.
					</p>
				</div>
				{hasAny && onClearSection && (
					<Button
						type="button"
						variant="ghost"
						size="sm"
						disabled={disabled}
						data-testid="profile-clear-goals-subjects"
						onClick={onClearSection}
						className="min-h-11 gap-1.5 text-xs text-muted-foreground hover:text-error"
					>
						<Trash2Icon className="size-3.5" aria-hidden="true" />
						<span>Clear goals &amp; subjects</span>
					</Button>
				)}
			</div>

			<div
				data-testid="profile-mastery-separation-note"
				className="flex items-start gap-2.5 rounded-xl border border-border/70 bg-accent/30 px-3.5 py-2.5 text-xs text-muted-foreground"
			>
				<InfoIcon className="mt-0.5 size-4 shrink-0 text-[var(--study-ink)]" aria-hidden="true" />
				<span>
					Self-assessments, goals, and target grades are personal context only — they never create or change your verified mastery in Progress.
				</span>
			</div>

			<div className="space-y-2">
				<span className="block text-xs font-medium text-foreground">What are your main learning goals? (select any)</span>
				<div className="flex flex-wrap gap-2">
					{PERSONAL_PROFILE_GOALS.map((goal) => {
						const active = goals.includes(goal);
						return (
							<button
								key={goal}
								type="button"
								aria-pressed={active}
								data-testid={`profile-goal-${goal}`}
								onClick={() => toggleGoal(goal)}
								className={cn(
									"inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
									active
										? "border-foreground bg-foreground text-background"
										: "border-border bg-card text-foreground hover:bg-accent/60",
								)}
							>
								{active && <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" />}
								<span>{GOAL_LABELS[goal]}</span>
							</button>
						);
					})}
				</div>
			</div>

			<div className="space-y-3">
				<div className="flex items-center justify-between gap-2">
					<span className="text-xs font-medium text-foreground">
						Subjects &amp; self-assessment ({subjects.length})
					</span>
				</div>

				{subjects.length > 0 && (
					<div className="space-y-3" data-testid="profile-subjects-list">
						{subjects.map((sub) => {
							const nameId = `${uid}-sub-${sub.id}-name`;
							const strengthsId = `${uid}-sub-${sub.id}-strengths`;
							const difficultiesId = `${uid}-sub-${sub.id}-difficulties`;
							const gradeId = `${uid}-sub-${sub.id}-grade`;
							const instructionsId = `${uid}-sub-${sub.id}-instructions`;
							return (
								<div
									key={sub.id}
									data-testid={`profile-subject-card-${sub.id}`}
									className="space-y-2.5 rounded-xl border border-border bg-card p-3.5"
								>
									<div className="flex items-center justify-between gap-2">
										<label htmlFor={nameId} className="sr-only">
											Subject name
										</label>
										<input
											id={nameId}
											type="text"
											aria-label={`Subject name for ${sub.name}`}
											data-testid={`profile-subject-name-${sub.id}`}
											value={sub.name}
											onChange={(e) => updateSubject(sub.id, { name: e.target.value })}
											className="min-h-11 flex-1 rounded-lg border border-border/70 bg-background px-3 py-1.5 text-sm font-semibold text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
										/>
										<Button
											type="button"
											variant="ghost"
											size="sm"
											aria-label={`Remove subject ${sub.name}`}
											data-testid={`profile-remove-subject-${sub.id}`}
											onClick={() => removeSubject(sub.id)}
											className="min-h-11 min-w-11 text-muted-foreground hover:text-error"
										>
											<Trash2Icon className="size-4" aria-hidden="true" />
										</Button>
									</div>
									<div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
										<div className="space-y-1">
											<label htmlFor={strengthsId} className="block text-xs text-muted-foreground">
												Strengths
											</label>
											<input
												id={strengthsId}
												type="text"
												data-testid={`profile-subject-strengths-${sub.id}`}
												value={sub.strengths ?? ""}
												onChange={(e) => updateSubject(sub.id, { strengths: e.target.value })}
												placeholder="e.g., Algebra, derivations"
												className={INPUT_CLASS}
											/>
										</div>
										<div className="space-y-1">
											<label htmlFor={difficultiesId} className="block text-xs text-muted-foreground">
												Difficulties
											</label>
											<input
												id={difficultiesId}
												type="text"
												data-testid={`profile-subject-difficulties-${sub.id}`}
												value={sub.difficulties ?? ""}
												onChange={(e) => updateSubject(sub.id, { difficulties: e.target.value })}
												placeholder="e.g., Proofs, word problems"
												className={INPUT_CLASS}
											/>
										</div>
										<div className="space-y-1">
											<label htmlFor={gradeId} className="block text-xs text-muted-foreground">
												Target grade (optional)
											</label>
											<input
												id={gradeId}
												type="text"
												data-testid={`profile-subject-grade-${sub.id}`}
												value={sub.targetGrade ?? ""}
												onChange={(e) => updateSubject(sub.id, { targetGrade: e.target.value })}
												placeholder="e.g., 1.3, A, 13 points"
												className={INPUT_CLASS}
											/>
										</div>
										<div className="space-y-1">
											<label htmlFor={instructionsId} className="block text-xs text-muted-foreground">
												Subject-specific notes (optional)
											</label>
											<input
												id={instructionsId}
												type="text"
												data-testid={`profile-subject-instructions-${sub.id}`}
												value={sub.instructions ?? ""}
												onChange={(e) => updateSubject(sub.id, { instructions: e.target.value })}
												placeholder="e.g., Show intermediate steps"
												className={INPUT_CLASS}
											/>
										</div>
									</div>
								</div>
							);
						})}
					</div>
				)}

				<div
					data-testid="profile-add-subject-form"
					className="space-y-3 rounded-xl border border-dashed border-border bg-card/40 p-3.5"
				>
					<span className="block text-xs font-medium text-foreground">Add a subject (optional)</span>
					<div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
						<div className="space-y-1">
							<label htmlFor={`${uid}-new-subject-name`} className="block text-xs text-muted-foreground">
								Subject name
							</label>
							<input
								id={`${uid}-new-subject-name`}
								type="text"
								data-testid="profile-new-subject-name"
								value={pendingSubject.name}
								onChange={(e) => {
									setAddError(null);
									onPendingSubjectChange({ ...pendingSubject, name: e.target.value });
								}}
								placeholder="e.g., Mathematics, Physics, Biology"
								className={INPUT_CLASS}
							/>
						</div>
						<div className="space-y-1">
							<label htmlFor={`${uid}-new-subject-grade`} className="block text-xs text-muted-foreground">
								Target grade (optional)
							</label>
							<input
								id={`${uid}-new-subject-grade`}
								type="text"
								data-testid="profile-new-subject-grade"
								value={pendingSubject.targetGrade}
								onChange={(e) => onPendingSubjectChange({ ...pendingSubject, targetGrade: e.target.value })}
								placeholder="e.g., 1.3 or A"
								className={INPUT_CLASS}
							/>
						</div>
						<div className="space-y-1">
							<label htmlFor={`${uid}-new-subject-strengths`} className="block text-xs text-muted-foreground">
								Strengths (optional)
							</label>
							<input
								id={`${uid}-new-subject-strengths`}
								type="text"
								data-testid="profile-new-subject-strengths"
								value={pendingSubject.strengths}
								onChange={(e) => onPendingSubjectChange({ ...pendingSubject, strengths: e.target.value })}
								placeholder="What already clicks for you"
								className={INPUT_CLASS}
							/>
						</div>
						<div className="space-y-1">
							<label htmlFor={`${uid}-new-subject-difficulties`} className="block text-xs text-muted-foreground">
								Difficulties (optional)
							</label>
							<input
								id={`${uid}-new-subject-difficulties`}
								type="text"
								data-testid="profile-new-subject-difficulties"
								value={pendingSubject.difficulties}
								onChange={(e) => onPendingSubjectChange({ ...pendingSubject, difficulties: e.target.value })}
								placeholder="Where you often get stuck"
								className={INPUT_CLASS}
							/>
						</div>
						<div className="space-y-1 sm:col-span-2">
							<label htmlFor={`${uid}-new-subject-instructions`} className="block text-xs text-muted-foreground">
								Subject-specific instructions (optional)
							</label>
							<input
								id={`${uid}-new-subject-instructions`}
								type="text"
								data-testid="profile-new-subject-instructions"
								value={pendingSubject.instructions}
								onChange={(e) => onPendingSubjectChange({ ...pendingSubject, instructions: e.target.value })}
								placeholder="e.g., Use metric units and explain graphs intuitively"
								className={INPUT_CLASS}
							/>
						</div>
					</div>
					{addError && (
						<p role="alert" className="text-xs text-error">
							{addError}
						</p>
					)}
					<div className="flex justify-end">
						<Button
							type="button"
							variant="outline"
							size="sm"
							data-testid="profile-add-subject-btn"
							onClick={handleAddSubject}
							className="min-h-11 gap-1.5"
						>
							<PlusIcon className="size-4" aria-hidden="true" />
							<span>Add subject</span>
						</Button>
					</div>
				</div>
			</div>
		</div>
	);
}

function ChoiceChips<T extends string>({
	label,
	options,
	labels,
	value,
	testidPrefix,
	onChange,
}: {
	label: string;
	options: readonly T[];
	labels: Record<T, string>;
	value: T | undefined;
	testidPrefix: string;
	onChange: (next: T | undefined) => void;
}) {
	return (
		<div className="space-y-1.5">
			<span className="block text-xs font-medium text-foreground">{label}</span>
			<div className="flex flex-wrap gap-2" role="group" aria-label={label}>
				{options.map((opt) => {
					const active = value === opt;
					return (
						<button
							key={opt}
							type="button"
							aria-pressed={active}
							data-testid={`${testidPrefix}-${opt}`}
							onClick={() => onChange(active ? undefined : opt)}
							className={cn(
								"inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
								active
									? "border-foreground bg-accent text-foreground"
									: "border-border bg-card text-muted-foreground hover:bg-accent/50 hover:text-foreground",
							)}
						>
							{active && <CheckIcon className="size-3.5 shrink-0" aria-hidden="true" />}
							<span>{labels[opt]}</span>
						</button>
					);
				})}
			</div>
		</div>
	);
}

export function PreferencesStep({
	subjects = [],
	value,
	dailyGoalInput,
	onDailyGoalInputChange,
	onChange,
	onClearSection,
	comparableEvidence = [],
	strategyObservations = [],
	disabled = false,
}: {
	subjects?: PersonalProfileSubject[];
	value: PersonalProfilePreferences;
	dailyGoalInput: string;
	onDailyGoalInputChange: (raw: string) => void;
	onChange: (next: PersonalProfilePreferences) => void;
	onClearSection?: () => void;
	comparableEvidence?: ComparableEvidenceSummary[];
	strategyObservations?: StrategyObservationSummary[];
	disabled?: boolean;
}) {
	const uid = useId();
	const goalValidation = validateDailyGoalInput(dailyGoalInput);
	const goalError = goalValidation.ok ? null : goalValidation.error;

	const hasAny =
		Boolean(value.lessonStyles) ||
		Boolean(value.explanationDepth) ||
		Boolean(value.terminologyLevel) ||
		Boolean(value.hintStyle) ||
		Boolean(value.addressForm) ||
		Boolean(value.teachingLanguage) ||
		typeof value.dailyGoalMinutes === "number" ||
		dailyGoalInput.trim().length > 0 ||
		Boolean(value.freeformNotes?.trim()) ||
		Boolean(value.strategies?.length);

	function patch(partial: Partial<PersonalProfilePreferences>) {
		const next: PersonalProfilePreferences = { ...value, ...partial };
		if (!next.lessonStyles?.general && !next.lessonStyles?.subjects.length) delete next.lessonStyles;
		if (!next.explanationDepth) delete next.explanationDepth;
		if (!next.terminologyLevel) delete next.terminologyLevel;
		if (!next.hintStyle) delete next.hintStyle;
		if (!next.addressForm) delete next.addressForm;
		if (!next.teachingLanguage) delete next.teachingLanguage;
		if (next.dailyGoalMinutes === undefined) delete next.dailyGoalMinutes;
		if (!next.freeformNotes?.trim()) delete next.freeformNotes;
		if (!next.strategies?.length) delete next.strategies;
		onChange(next);
	}

	function handleGoalInput(raw: string) {
		onDailyGoalInputChange(raw);
		const checked = validateDailyGoalInput(raw);
		if (checked.ok) {
			patch({ dailyGoalMinutes: checked.value });
		}
	}

	return (
		<div className="space-y-4" data-testid="profile-step-preferences">
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div>
					<h3 className="text-base font-semibold text-foreground">Learning Preferences</h3>
					<p className="text-xs text-muted-foreground">
						Optional preferences for how explanations, hints, and daily goals should feel. Click an active option again to clear it.
					</p>
				</div>
				{hasAny && onClearSection && (
					<Button
						type="button"
						variant="ghost"
						size="sm"
						disabled={disabled}
						data-testid="profile-clear-preferences"
						onClick={onClearSection}
						className="min-h-11 gap-1.5 text-xs text-muted-foreground hover:text-error"
					>
						<Trash2Icon className="size-3.5" aria-hidden="true" />
						<span>Clear preferences</span>
					</Button>
				)}
			</div>

			<div
				data-testid="profile-tutor-privacy-note"
				className="flex items-start gap-2.5 rounded-xl border border-border/70 bg-accent/30 px-3.5 py-2.5 text-xs text-muted-foreground"
			>
				<InfoIcon className="mt-0.5 size-4 shrink-0 text-[var(--study-ink)]" aria-hidden="true" />
				<span>
					Sharing is off by default. Choose Tutor access in your profile to share preferences. You can exclude individual fields for each session.
				</span>
			</div>

			<div className="space-y-4">
				<fieldset disabled={disabled} className="flex flex-col items-start gap-2 text-sm">
					<legend className="mb-1 font-medium">Teaching style for new lessons</legend>
					<p className="text-xs text-muted-foreground">The tutor uses the selected method even when profile sharing is off. Subject defaults take priority.</p>
					<StyleSelect label="General lesson style" value={value.lessonStyles?.general ?? "adaptive"}
						onChange={general => patch({ lessonStyles: { general, subjects: value.lessonStyles?.subjects ?? [] } })} />
					{[...new Map([...subjects.map(s => s.name), ...(value.lessonStyles?.subjects ?? []).map(s => s.subject)]
						.filter(name => name.trim()).map(name => [name.trim().toLowerCase(), name.trim()])).entries()].map(([key, name]) => {
						const defaults = value.lessonStyles?.subjects ?? [];
						const current = defaults.find(s => s.subject.trim().toLowerCase() === key);
						return <StyleSelect key={key} label={name} value={current?.style} inherit onChange={style => {
							const next = defaults.filter(s => s !== current);
							if (style) next.push({ subject: name, style });
							patch({ lessonStyles: { ...value.lessonStyles, subjects: next } });
						}} />;
					})}
				</fieldset>
				<ChoiceChips<ExplanationDepth>
					label="Explanation depth"
					options={EXPLANATION_DEPTHS}
					labels={EXPLANATION_DEPTH_LABELS}
					value={value.explanationDepth}
					testidPrefix="profile-pref-depth"
					onChange={(explanationDepth) => patch({ explanationDepth })}
				/>
				<ChoiceChips<TerminologyLevel>
					label="Terminology level"
					options={TERMINOLOGY_LEVELS}
					labels={TERMINOLOGY_LEVEL_LABELS}
					value={value.terminologyLevel}
					testidPrefix="profile-pref-terminology"
					onChange={(terminologyLevel) => patch({ terminologyLevel })}
				/>
				<ChoiceChips<HintStyle>
					label="Hint style"
					options={HINT_STYLES}
					labels={HINT_STYLE_LABELS}
					value={value.hintStyle}
					testidPrefix="profile-pref-hints"
					onChange={(hintStyle) => patch({ hintStyle })}
				/>
				<ChoiceChips<AddressForm>
					label="Form of address"
					options={ADDRESS_FORMS}
					labels={ADDRESS_FORM_LABELS}
					value={value.addressForm}
					testidPrefix="profile-pref-address"
					onChange={(addressForm) => patch({ addressForm })}
				/>
				<ChoiceChips<TeachingLanguage>
					label="Preferred language"
					options={TEACHING_LANGUAGES}
					labels={TEACHING_LANGUAGE_LABELS}
					value={value.teachingLanguage}
					testidPrefix="profile-pref-language"
					onChange={(teachingLanguage) => patch({ teachingLanguage })}
				/>

				<div className="space-y-1.5">
					<label htmlFor={`${uid}-daily-goal`} className="block text-xs font-medium text-foreground">
						Daily study time goal in minutes <span className="font-normal text-muted-foreground">(optional, {PERSONAL_PROFILE_DAILY_GOAL_MIN}–{PERSONAL_PROFILE_DAILY_GOAL_MAX})</span>
					</label>
					<div className="flex items-center gap-2">
						<input
							id={`${uid}-daily-goal`}
							type="number"
							inputMode="numeric"
							min={PERSONAL_PROFILE_DAILY_GOAL_MIN}
							max={PERSONAL_PROFILE_DAILY_GOAL_MAX}
							aria-invalid={goalError !== null}
							data-testid="profile-pref-daily-goal"
							value={dailyGoalInput}
							onChange={(e) => handleGoalInput(e.target.value)}
							placeholder="e.g., 30"
							className={cn(INPUT_CLASS, "max-w-44")}
						/>
						{dailyGoalInput && (
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={() => handleGoalInput("")}
								className="min-h-11 text-xs text-muted-foreground"
							>
								Clear
							</Button>
						)}
					</div>
					{goalError && (
						<p role="alert" data-testid="profile-pref-daily-goal-error" className="text-xs text-error">
							{goalError}
						</p>
					)}
				</div>

				<div className="space-y-1.5">
					<label htmlFor={`${uid}-freeform-notes`} className="block text-xs font-medium text-foreground">
						Freeform notes <span className="font-normal text-muted-foreground">(optional)</span>
					</label>
					<textarea
						id={`${uid}-freeform-notes`}
						data-testid="profile-pref-notes"
						value={value.freeformNotes ?? ""}
						onChange={(e) => patch({ freeformNotes: e.target.value })}
						placeholder="Anything else about how you learn best (e.g., visual analogies before formal proofs)"
						className={TEXTAREA_CLASS}
					/>
				</div>

				<LearningStrategiesSection
					strategies={value.strategies ?? []}
					availableSubjects={subjects.map((s) => s.name)}
					comparableEvidence={comparableEvidence}
					strategyObservations={strategyObservations}
					disabled={disabled}
					onChange={(strategies) => patch({ strategies })}
				/>
			</div>
		</div>
	);
}

const WIZARD_STEPS = [
	{ id: 0, label: "1. Background" },
	{ id: 1, label: "2. Goals & Subjects" },
	{ id: 2, label: "3. Preferences" },
] as const;

export function PersonalProfileWizardDialog({
	open,
	onClose,
	onSaved,
	returnFocusFallback,
}: {
	open: boolean;
	onClose: () => void;
	onSaved?: (profile: PersonalLearningProfile) => void;
	returnFocusFallback?: HTMLElement | null;
}) {
	const { profile } = usePersonalProfile();
	const [step, setStep] = useState<0 | 1 | 2>(0);
	const [draft, setDraft] = useState<PersonalLearningProfile>(profile);
	const [pendingSubject, setPendingSubject] = useState<PendingSubjectDraft>(EMPTY_PENDING_SUBJECT);
	const [dailyGoalInput, setDailyGoalInput] = useState(
		typeof profile.preferences.dailyGoalMinutes === "number" ? String(profile.preferences.dailyGoalMinutes) : "",
	);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const wasOpenRef = useRef(false);
	const openSessionRef = useRef(0);
	const latestProfileRef = useRef(profile);
	latestProfileRef.current = profile;

	useEffect(() => {
		if (open && !wasOpenRef.current) {
			openSessionRef.current += 1;
			const current = latestProfileRef.current;
			setStep(0);
			setDraft(current);
			setPendingSubject(EMPTY_PENDING_SUBJECT);
			setDailyGoalInput(
				typeof current.preferences.dailyGoalMinutes === "number" ? String(current.preferences.dailyGoalMinutes) : "",
			);
			setBusy(false);
			setError(null);
		} else if (!open && wasOpenRef.current) {
			openSessionRef.current += 1;
			setBusy(false);
		}
		wasOpenRef.current = open;
	}, [open]);

	async function handleSkip() {
		const session = openSessionRef.current;
		setBusy(true);
		setError(null);
		const res = await skipPersonalProfileClient();
		if (openSessionRef.current !== session) return;
		setBusy(false);
		if (!res.ok) {
			setError(res.error);
			return;
		}
		onClose();
	}

	async function handleSave() {
		const goalCheck = validateDailyGoalInput(dailyGoalInput);
		if (!goalCheck.ok) {
			setError(goalCheck.error);
			setStep(2);
			return;
		}
		const pendingCheck = validateAndAppendPendingSubject(
			{
				...draft,
				onboardingSkipped: false,
				preferences: {
					...draft.preferences,
					...(goalCheck.value !== undefined ? { dailyGoalMinutes: goalCheck.value } : {}),
				},
			},
			pendingSubject,
		);
		if (!pendingCheck.ok) {
			setError(pendingCheck.error);
			setStep(1);
			return;
		}
		const payload = pendingCheck.profile;
		if (goalCheck.value === undefined) {
			delete payload.preferences.dailyGoalMinutes;
		}

		const session = openSessionRef.current;
		setBusy(true);
		setError(null);
		const res = await savePersonalProfileClient(payload);
		if (openSessionRef.current !== session) return;
		setBusy(false);
		if (!res.ok) {
			setError(res.error);
			return;
		}
		setPendingSubject(EMPTY_PENDING_SUBJECT);
		onSaved?.(res.profile);
		onClose();
	}

	return (
		<HostDialog
			open={open}
			onClose={onClose}
			returnFocusFallback={returnFocusFallback ?? undefined}
			aria-label="Personal Learning Profile setup"
			backdropProps={{ className: "fixed inset-0 z-50 grid place-items-center bg-foreground/35 p-3 backdrop-blur-[1px]" }}
			frame={
				<div
					data-testid="personal-profile-wizard"
					className="flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-border bg-background text-foreground shadow-xl"
				/>
			}
		>
			<div className="flex items-center justify-between gap-3 border-b border-border px-5 py-3.5">
				<div>
					<h2 className="font-title text-xl tracking-tight">Personal Learning Profile</h2>
					<p className="text-xs text-muted-foreground">
						Completely optional — skip anytime or edit later from Today, Settings, Progress, or All areas.
					</p>
				</div>
				<button
					type="button"
					aria-label="Close learning profile setup"
					onClick={onClose}
					className="inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background"
				>
					<XIcon className="size-5" aria-hidden="true" />
				</button>
			</div>

			<div className="flex flex-wrap items-center gap-1.5 border-b border-border/70 bg-card/50 px-5 py-2.5">
				{WIZARD_STEPS.map((item) => {
					const active = step === item.id;
					return (
						<button
							key={item.id}
							type="button"
							data-testid={`wizard-step-tab-${item.id + 1}`}
							aria-current={active ? "step" : undefined}
							onClick={() => setStep(item.id)}
							className={cn(
								"inline-flex min-h-11 items-center rounded-lg px-3 py-1.5 text-xs font-medium transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background",
								active
									? "bg-accent text-foreground font-semibold"
									: "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
							)}
						>
							{item.label}
						</button>
					);
				})}
			</div>

			<div className="flex-1 overflow-y-auto px-5 py-4">
				{error && (
					<p
						role="alert"
						data-testid="wizard-error-banner"
						className="mb-3 rounded-lg border border-error/40 bg-error/10 px-3 py-2 text-xs text-error"
					>
						{error}
					</p>
				)}
				{step === 0 && (
					<BackgroundStep
						value={draft.background}
						onChange={(background) => setDraft((prev) => ({ ...prev, background }))}
					/>
				)}
				{step === 1 && (
					<GoalsSubjectsStep
						goals={draft.goals}
						subjects={draft.subjects}
						pendingSubject={pendingSubject}
						onPendingSubjectChange={setPendingSubject}
						onGoalsChange={(goals) => setDraft((prev) => ({ ...prev, goals }))}
						onSubjectsChange={(subjects) => setDraft((prev) => ({ ...prev, subjects }))}
					/>
				)}
				{step === 2 && (
					<PreferencesStep
						subjects={draft.subjects}
						value={draft.preferences}
						dailyGoalInput={dailyGoalInput}
						onDailyGoalInputChange={setDailyGoalInput}
						onChange={(preferences) => setDraft((prev) => ({ ...prev, preferences }))}
					/>
				)}
			</div>

			<div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-5 py-3">
				<Button
					type="button"
					variant="ghost"
					size="sm"
					disabled={busy}
					data-testid="wizard-skip"
					onClick={() => void handleSkip()}
					className="min-h-11 text-muted-foreground hover:text-foreground"
				>
					Skip for now
				</Button>
				<div className="flex items-center gap-2">
					{step > 0 && (
						<Button
							type="button"
							variant="outline"
							size="sm"
							disabled={busy}
							data-testid="wizard-back"
							onClick={() => setStep((s) => (s === 2 ? 1 : 0))}
							className="min-h-11 gap-1.5"
						>
							<ArrowLeftIcon className="size-4" aria-hidden="true" />
							<span>Back</span>
						</Button>
					)}
					{step < 2 ? (
						<Button
							type="button"
							size="sm"
							disabled={busy}
							data-testid="wizard-next"
							onClick={() => setStep((s) => (s === 0 ? 1 : 2))}
							className="study-primary min-h-11 gap-1.5 px-4"
						>
							<span>Next</span>
							<ArrowRightIcon className="size-4" aria-hidden="true" />
						</Button>
					) : (
						<Button
							type="button"
							size="sm"
							disabled={busy}
							data-testid="wizard-save"
							onClick={() => void handleSave()}
							className="study-primary min-h-11 gap-1.5 px-4"
						>
							<span>{busy ? "Saving…" : "Save profile"}</span>
						</Button>
					)}
				</div>
			</div>
		</HostDialog>
	);
}
