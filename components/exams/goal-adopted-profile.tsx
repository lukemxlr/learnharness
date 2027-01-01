"use client";

import { useEffect, useState } from "react";
import { CheckIcon, PencilIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
	EXPLANATION_DEPTHS,
	EXPLANATION_DEPTH_LABELS,
	GOAL_LABELS,
	GOAL_PROFILE_FIELD_KEYS,
	GOAL_PROFILE_FIELD_LABELS,
	HINT_STYLES,
	HINT_STYLE_LABELS,
	PERSONAL_PROFILE_DAILY_GOAL_MAX,
	PERSONAL_PROFILE_DAILY_GOAL_MIN,
	PERSONAL_PROFILE_GOALS,
	type GoalAdoptedProfile,
	type GoalAdoptedProfileFields,
	type GoalProfileFieldKey,
	type GoalWithReadiness,
} from "@/src/core";

function cloneFields(fields: GoalAdoptedProfileFields): GoalAdoptedProfileFields {
	return {
		...fields,
		...(fields.learningGoals ? { learningGoals: [...fields.learningGoals] } : {}),
	};
}

function hasValue(value: GoalAdoptedProfileFields[GoalProfileFieldKey]): boolean {
	return Array.isArray(value) ? value.length > 0 : value !== undefined && value !== "";
}

function formatFieldValue(key: GoalProfileFieldKey, fields: GoalAdoptedProfileFields): string {
	const value = fields[key];
	if (value === undefined) return "";
	if (key === "explanationDepth" && typeof value === "string") {
		return EXPLANATION_DEPTH_LABELS[value as NonNullable<GoalAdoptedProfileFields["explanationDepth"]>] ?? value;
	}
	if (key === "hintStyle" && typeof value === "string") {
		return HINT_STYLE_LABELS[value as NonNullable<GoalAdoptedProfileFields["hintStyle"]>] ?? value;
	}
	if (key === "dailyGoalMinutes") return `${String(value)} min`;
	if (key === "learningGoals" && Array.isArray(value)) {
		return value.map((goal) => GOAL_LABELS[goal] ?? goal).join(", ");
	}
	return String(value);
}

export function GoalAdoptedProfilePanel({
	goalId,
	profile,
	onSaved,
}: {
	goalId: string;
	profile: GoalAdoptedProfile;
	onSaved: (updated: GoalWithReadiness) => void;
}) {
	const [editing, setEditing] = useState(false);
	const [currentProfile, setCurrentProfile] = useState(profile);
	const [draft, setDraft] = useState<GoalAdoptedProfileFields>(() => cloneFields(profile.fields));
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const visibleKeys = GOAL_PROFILE_FIELD_KEYS.filter((key) => hasValue(currentProfile.fields[key]));
	const editableKeys = GOAL_PROFILE_FIELD_KEYS.filter((key) => draft[key] !== undefined);
	const textKeys = ["subjectId", "subjectName", "strengths", "difficulties", "targetGrade", "instructions", "freeformNotes"] as const;

	useEffect(() => {
		setCurrentProfile(profile);
	}, [profile]);

	useEffect(() => {
		if (editing) return;
		setDraft(cloneFields(currentProfile.fields));
	}, [currentProfile, editing]);

	function startEditing() {
		setDraft(cloneFields(currentProfile.fields));
		setError(null);
		setEditing(true);
	}

	function updateField(patch: Partial<GoalAdoptedProfileFields>) {
		setDraft((current) => ({ ...current, ...patch }));
	}

	async function save() {
		setSaving(true);
		setError(null);
		try {
			const res = await fetch(`/api/goals/${encodeURIComponent(goalId)}`, {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ adoptedProfile: { confirmedAt: currentProfile.confirmedAt, fields: draft } }),
			});
			const data = (await res.json().catch(() => ({}))) as GoalWithReadiness & { error?: string };
			if (!res.ok) {
				setError(data.error ?? "Could not save your profile snapshot.");
				return;
			}
			const nextProfile = data.goal?.adoptedProfile ?? { confirmedAt: currentProfile.confirmedAt, fields: cloneFields(draft) };
			setCurrentProfile(nextProfile);
			setDraft(cloneFields(nextProfile.fields));
			onSaved(data);
			setEditing(false);
		} catch {
			setError("Network error while saving your profile snapshot. Please try again.");
		} finally {
			setSaving(false);
		}
	}

	return (
		<section
			data-testid="goal-adopted-profile"
			className="rounded-2xl border border-border/60 bg-card/85 p-4 space-y-3"
		>
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="space-y-1">
					<h2 className="text-sm font-semibold text-foreground">Learning profile snapshot</h2>
					<p className="text-xs text-muted-foreground">
						Copied once into this goal. Edits here stay independent from your global learning profile and tutor sharing.
					</p>
				</div>
				{!editing && (
					<Button
						type="button"
						size="sm"
						variant="outline"
						data-testid="goal-profile-edit"
						onClick={startEditing}
						className="min-h-10 gap-1.5"
					>
						<PencilIcon className="size-3.5" />
						Edit snapshot
					</Button>
				)}
			</div>

			{error && (
				<div role="alert" className="rounded-lg border border-destructive/40 bg-background/70 px-3 py-2 text-xs text-destructive">
					{error}
				</div>
			)}

			{!editing ? (
				visibleKeys.length > 0 ? (
					<dl className="grid grid-cols-1 gap-2 sm:grid-cols-2">
						{visibleKeys.map((key) => (
							<div key={key} className="rounded-lg border border-border/50 bg-background/50 px-3 py-2 text-xs">
								<dt className="font-medium text-muted-foreground">{GOAL_PROFILE_FIELD_LABELS[key]}</dt>
								<dd data-testid={`goal-profile-value-${key}`} className="mt-0.5 break-words text-foreground">
									{formatFieldValue(key, currentProfile.fields)}
								</dd>
							</div>
						))}
					</dl>
				) : (
					<p className="text-xs text-muted-foreground">No profile fields are stored in this snapshot.</p>
				)
			) : (
				<div className="space-y-3">
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
						{editableKeys.map((key) => {
							if ((textKeys as readonly string[]).includes(key)) {
								const textKey = key as (typeof textKeys)[number];
								return (
									<label key={key} className="space-y-1 text-xs">
										<span className="font-medium text-muted-foreground">{GOAL_PROFILE_FIELD_LABELS[key]}</span>
										<input
											type="text"
											data-testid={`goal-profile-${key}`}
											value={draft[textKey] ?? ""}
											onChange={(event) => updateField({ [textKey]: event.target.value } as Partial<GoalAdoptedProfileFields>)}
											className="min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
										/>
									</label>
								);
							}
							if (key === "explanationDepth") {
								return (
									<label key={key} className="space-y-1 text-xs">
										<span className="font-medium text-muted-foreground">{GOAL_PROFILE_FIELD_LABELS[key]}</span>
										<select
											data-testid={`goal-profile-${key}`}
											value={draft.explanationDepth ?? ""}
											onChange={(event) => updateField({ explanationDepth: event.target.value as GoalAdoptedProfileFields["explanationDepth"] })}
											className="min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
										>
											{EXPLANATION_DEPTHS.map((value) => (
												<option key={value} value={value}>{EXPLANATION_DEPTH_LABELS[value]}</option>
											))}
										</select>
									</label>
								);
							}
							if (key === "hintStyle") {
								return (
									<label key={key} className="space-y-1 text-xs">
										<span className="font-medium text-muted-foreground">{GOAL_PROFILE_FIELD_LABELS[key]}</span>
										<select
											data-testid={`goal-profile-${key}`}
											value={draft.hintStyle ?? ""}
											onChange={(event) => updateField({ hintStyle: event.target.value as GoalAdoptedProfileFields["hintStyle"] })}
											className="min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
										>
											{HINT_STYLES.map((value) => (
												<option key={value} value={value}>{HINT_STYLE_LABELS[value]}</option>
											))}
										</select>
									</label>
								);
							}
							if (key === "dailyGoalMinutes") {
								return (
									<label key={key} className="space-y-1 text-xs">
										<span className="font-medium text-muted-foreground">{GOAL_PROFILE_FIELD_LABELS[key]}</span>
										<input
											type="number"
											min={PERSONAL_PROFILE_DAILY_GOAL_MIN}
											max={PERSONAL_PROFILE_DAILY_GOAL_MAX}
											data-testid={`goal-profile-${key}`}
											value={draft.dailyGoalMinutes ?? ""}
											onChange={(event) =>
												updateField({ dailyGoalMinutes: event.target.value ? Number(event.target.value) : undefined })
											}
											className="min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
										/>
									</label>
								);
							}
							if (key === "learningGoals") {
								return (
									<fieldset key={key} className="space-y-1 text-xs sm:col-span-2">
										<legend className="font-medium text-muted-foreground">{GOAL_PROFILE_FIELD_LABELS[key]}</legend>
										<div className="flex flex-wrap gap-2">
											{PERSONAL_PROFILE_GOALS.map((goal) => {
												const checked = (draft.learningGoals ?? []).includes(goal);
												return (
													<label key={goal} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-border/60 bg-background px-3 py-1.5 text-xs">
														<input
															type="checkbox"
															checked={checked}
															onChange={(event) =>
																updateField({
																	learningGoals: event.target.checked
																		? [...(draft.learningGoals ?? []), goal]
																		: (draft.learningGoals ?? []).filter((item) => item !== goal),
																})
															}
															className="size-4"
														/>
														<span>{GOAL_LABELS[goal]}</span>
													</label>
												);
											})}
										</div>
									</fieldset>
								);
							}
							return null;
						})}
					</div>
					<div className="flex flex-wrap items-center gap-2">
						<Button
							type="button"
							size="sm"
							disabled={saving}
							data-testid="goal-profile-save"
							onClick={() => void save()}
							className="min-h-10 gap-1.5"
						>
							<CheckIcon className="size-3.5" />
							{saving ? "Saving…" : "Save snapshot"}
						</Button>
						<Button
							type="button"
							size="sm"
							variant="ghost"
							disabled={saving}
							data-testid="goal-profile-cancel"
							onClick={() => {
								setDraft(cloneFields(currentProfile.fields));
								setError(null);
								setEditing(false);
							}}
							className="min-h-10 gap-1.5"
						>
							<XIcon className="size-3.5" />
							Cancel
						</Button>
					</div>
				</div>
			)}
		</section>
	);
}
