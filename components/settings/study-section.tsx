"use client";

/**
 * Student-friendly "Study & Reviews" Settings section.
 *
 * Surfaces the everyday learning preferences students actually care about:
 * 1. Review Pace Presets (Relaxed / Balanced / Exam Sprint) with plain-English preview
 *    + collapsible custom interval fine-tuning
 * 2. Default GoodNotes A4 paper style (Squared / Lined / Blank)
 * 3. Default Practice Exam timer behavior (Show countdown / Hide timer / Untimed)
 */

import { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowRightIcon, CheckCircle2Icon, ChevronDownIcon } from "lucide-react";
import {
	FACTORY_SETTINGS,
	resolveSettings,
	summarizePersonalProfile,
	type DefaultExamTimerVisibility,
	type DefaultPaperStyle,
	type LearnerMemorySettings,
} from "@/src/core";
import { usePersonalProfile } from "@/components/profile/profile-store";
import { CommitInput, SettingsGroup, SettingsRow, SettingsSegmentedControl } from "./controls.tsx";
import { useSettingsDiscovery } from "./discovery-context.tsx";
import { cn } from "@/lib/utils";

type ReviewPresetId = "relaxed" | "balanced" | "sprint" | "custom";

const REVIEW_PRESETS: ReadonlyArray<{
	id: Exclude<ReviewPresetId, "custom">;
	label: string;
	badge?: string;
	summary: string;
	values: Pick<LearnerMemorySettings, "consolidationMinGapHours" | "consolidatedRefreshDays" | "examSprintRefreshDays">;
}> = [
	{
		id: "relaxed",
		label: "Relaxed",
		summary: "Lighter review cadence for long-term self-paced study.",
		values: {
			consolidationMinGapHours: 36,
			consolidatedRefreshDays: 18,
			examSprintRefreshDays: 7,
		},
	},
	{
		id: "balanced",
		label: "Balanced",
		badge: "Recommended",
		summary: "Steady spaced checks that keep exam topics fresh without overload.",
		values: {
			consolidationMinGapHours: 24,
			consolidatedRefreshDays: 12,
			examSprintRefreshDays: 5,
		},
	},
	{
		id: "sprint",
		label: "Exam Sprint",
		summary: "Tighter refresh intervals when an exam is right around the corner.",
		values: {
			consolidationMinGapHours: 12,
			consolidatedRefreshDays: 7,
			examSprintRefreshDays: 3,
		},
	},
];

function detectPreset(resolved: Required<LearnerMemorySettings>): ReviewPresetId {
	for (const preset of REVIEW_PRESETS) {
		if (
			resolved.consolidationMinGapHours === preset.values.consolidationMinGapHours &&
			resolved.consolidatedRefreshDays === preset.values.consolidatedRefreshDays &&
			resolved.examSprintRefreshDays === preset.values.examSprintRefreshDays
		) {
			return preset.id;
		}
	}
	return "custom";
}

export function StudySection({
	learner,
	onLearnerChange,
	onLearnerPatch,
	onOpenProfile,
}: {
	learner: LearnerMemorySettings | undefined;
	onLearnerChange: (next: LearnerMemorySettings) => boolean | Promise<boolean>;
	onLearnerPatch?: (patch: Partial<LearnerMemorySettings>) => boolean | Promise<boolean>;
	onOpenProfile?: () => void;
}) {
	const resolved = resolveSettings(learner === undefined ? null : { version: 1, learner }).learner;
	const effectiveExamRefreshDays = Math.min(resolved.consolidatedRefreshDays, resolved.examSprintRefreshDays);
	const discovery = useSettingsDiscovery();
	const { loaded: profileLoaded, profile } = usePersonalProfile();
	const activePreset = detectPreset(resolved);
	const [customOpen, setCustomOpen] = useState(activePreset === "custom");
	const [intervalError, setIntervalError] = useState<string | null>(null);
	const [intervalSaved, setIntervalSaved] = useState<string | null>(null);

	useEffect(() => {
		if (discovery?.revealRequest?.group === "study-custom-intervals") {
			setCustomOpen(true);
		}
	}, [discovery?.revealRequest]);

	const commitPatch = async (patch: Partial<LearnerMemorySettings>): Promise<boolean> => {
		if (onLearnerPatch) return onLearnerPatch(patch);
		return onLearnerChange({ ...learner, ...patch });
	};

	return (
		<div className="space-y-6 font-sans" data-testid="study-settings-section">
			<SettingsGroup label="Personal Learning Profile" testid="group-study-personal-profile">
				<SettingsRow
					label="Learning Profile"
					hint="Voluntary background, learning goals, subjects, target grades, and study preferences. Separate from verified mastery."
					testid="row-personal-profile"
					settingId="study.personal-profile"
				>
					<div className="flex flex-wrap items-center justify-between gap-2">
						<span
							data-testid="settings-personal-profile-summary"
							className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
						>
							{profileLoaded ? summarizePersonalProfile(profile) : "Loading…"}
						</span>
						<Link
							prefetch={false}
							href="/profile"
							data-testid="settings-open-personal-profile"
							onClick={() => onOpenProfile?.()}
							className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-lg border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent"
						>
							<span>Open Learning Profile</span>
							<ArrowRightIcon className="size-3.5" aria-hidden="true" />
						</Link>
					</div>
				</SettingsRow>
			</SettingsGroup>

			<SettingsGroup label="Review Schedule" testid="group-study-reviews">
				<p className="text-xs text-muted-foreground leading-relaxed">
					After your first unassisted solve on a topic, LearnHarness schedules a second check to confirm it stuck, then periodic refreshers (tightening automatically within {resolved.examSprintDays} days of an exam).
				</p>

				<div className="grid grid-cols-1 gap-2 md:grid-cols-3 md:gap-2.5 pt-1">
					{REVIEW_PRESETS.map((preset) => {
						const selected = activePreset === preset.id;
						return (
							<button
								key={preset.id}
								type="button"
								data-testid={`review-preset-${preset.id}`}
								aria-pressed={selected}
								onClick={() => {
									setIntervalError(null);
									setIntervalSaved(null);
									void commitPatch({ ...preset.values });
								}}
								className={cn(
									"flex flex-col justify-between gap-1.5 md:gap-2 rounded-xl px-3 py-2 md:p-3.5 text-left transition-all min-h-11",
									selected
										? "border-2 border-foreground bg-accent/85 text-foreground shadow-xs"
										: "border border-border/70 bg-background/50 text-foreground hover:border-border hover:bg-background/80",
								)}
							>
								<div className="space-y-0.5 md:space-y-1">
									<div className="flex items-center justify-between gap-2">
										<span className="inline-flex items-center gap-1.5 text-sm font-semibold">
											{selected && <CheckCircle2Icon className="size-4 shrink-0 text-[#22c55e]" />}
											<span>{preset.label}</span>
										</span>
										{selected ? (
											<span className="rounded-full bg-foreground px-2 py-0.5 text-[10px] font-semibold text-background">
												Active
											</span>
										) : preset.badge ? (
											<span className="rounded-full bg-background/80 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
												{preset.badge}
											</span>
										) : null}
									</div>
									<p className="text-xs text-muted-foreground leading-snug">{preset.summary}</p>
								</div>
								<div className="border-t border-border/50 pt-1.5 md:pt-2 text-[11px] leading-snug text-foreground/85 space-y-0.5 md:space-y-1">
									<p className="md:hidden">
										First check: after {preset.values.consolidationMinGapHours}h · Usual review: every{" "}
										{preset.values.consolidatedRefreshDays}d
									</p>
									<p className="md:hidden text-muted-foreground">
										Within {resolved.examSprintDays}d of exam: review if not checked in{" "}
										{preset.values.examSprintRefreshDays}d
									</p>
									<p className="hidden md:block">
										First check: after {preset.values.consolidationMinGapHours}h · Usual review: every{" "}
										{preset.values.consolidatedRefreshDays}d
									</p>
									<p className="hidden md:block text-muted-foreground">
										Within {resolved.examSprintDays} days of an exam: review if not checked in{" "}
										{preset.values.examSprintRefreshDays}d
									</p>
								</div>
							</button>
						);
					})}
				</div>

				<p className="text-xs text-muted-foreground">
					{activePreset === "custom"
						? `Custom intervals active (${resolved.consolidationMinGapHours}h first check · ${resolved.consolidatedRefreshDays}d normal · ${effectiveExamRefreshDays}d effective near exam${resolved.examSprintRefreshDays > resolved.consolidatedRefreshDays ? ` [cap ${resolved.examSprintRefreshDays}d]` : ""}). `
						: ""}
					Changing review speed updates upcoming reviews without resetting your learning progress.
				</p>

				{/* Collapsible Custom Interval Fine-Tuning */}
				<div className="rounded-xl border border-border/60 bg-background/40 overflow-hidden">
					<button
						type="button"
						onClick={() => setCustomOpen((v) => !v)}
						aria-expanded={customOpen}
						className="flex min-h-11 w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-xs font-medium text-foreground hover:bg-accent/40"
					>
						<span>Customize exact review intervals</span>
						<ChevronDownIcon className={cn("size-4 text-muted-foreground transition-transform", customOpen && "rotate-180")} />
					</button>
					{customOpen && (
						<div className="border-t border-border/50 px-3.5 py-3 space-y-3">
							{intervalError && (
								<p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
									{intervalError}
								</p>
							)}
							{intervalSaved && !intervalError && (
								<p role="status" className="rounded-lg border border-border/70 bg-card px-3 py-1.5 text-xs text-muted-foreground">
									{intervalSaved}
								</p>
							)}
							<SettingsRow
								label="Wait between unassisted checks (hours)"
								hint="Minimum gap before a second unassisted check upgrades a topic to Confident (allowed: 1–168 hours)."
								testid="learner-row-gap-hours"
								settingId="study.gap-hours"
								reset={{
									active: resolved.consolidationMinGapHours !== FACTORY_SETTINGS.learner.consolidationMinGapHours,
									defaultLabel: `${FACTORY_SETTINGS.learner.consolidationMinGapHours}h`,
									onReset: async () => {
										setIntervalError(null);
										const ok = await commitPatch({ consolidationMinGapHours: undefined });
										if (ok) setIntervalSaved("First-check wait reset to default.");
									},
								}}
							>
								<CommitInput
									type="number"
									min={1}
									max={168}
									step={1}
									cancelOnEscape
									value={String(learner?.consolidationMinGapHours ?? "")}
									placeholder={String(resolved.consolidationMinGapHours)}
									ariaLabel="Minimum hours between independent checks"
									testid="input-learner-gap-hours"
									onCommit={async (v) => {
										if (v === "") {
											setIntervalError(null);
											const ok = await commitPatch({ consolidationMinGapHours: undefined });
											if (ok) setIntervalSaved("First-check wait reset to default.");
											return ok;
										}
										const n = Number(v);
										if (!Number.isFinite(n) || n < 1 || n > 168) {
											setIntervalError("Not saved: enter a whole number between 1 and 168 hours.");
											setIntervalSaved(null);
											return false;
										}
										setIntervalError(null);
										const ok = await commitPatch({ consolidationMinGapHours: Math.round(n) });
										if (ok) setIntervalSaved(`Saved: first re-check after ${Math.round(n)} hours.`);
										return ok;
									}}
								/>
							</SettingsRow>
							<SettingsRow
								label="Normal review interval (days)"
								hint="How often confident topics reappear when no exam is close (allowed: 1–90 days)."
								testid="learner-row-refresh-normal"
								settingId="study.refresh-normal"
								reset={{
									active: resolved.consolidatedRefreshDays !== FACTORY_SETTINGS.learner.consolidatedRefreshDays,
									defaultLabel: `${FACTORY_SETTINGS.learner.consolidatedRefreshDays}d`,
									onReset: async () => {
										setIntervalError(null);
										const ok = await commitPatch({ consolidatedRefreshDays: undefined });
										if (ok) setIntervalSaved("Normal review interval reset to default.");
									},
								}}
							>
								<CommitInput
									type="number"
									min={1}
									max={90}
									step={1}
									cancelOnEscape
									value={String(learner?.consolidatedRefreshDays ?? "")}
									placeholder={String(resolved.consolidatedRefreshDays)}
									ariaLabel="Standard review interval in days"
									testid="input-learner-refresh-normal"
									onCommit={async (v) => {
										if (v === "") {
											setIntervalError(null);
											const ok = await commitPatch({ consolidatedRefreshDays: undefined });
											if (ok) setIntervalSaved("Normal review interval reset to default.");
											return ok;
										}
										const n = Number(v);
										if (!Number.isFinite(n) || n < 1 || n > 90) {
											setIntervalError("Not saved: enter a whole number between 1 and 90 days.");
											setIntervalSaved(null);
											return false;
										}
										setIntervalError(null);
										const ok = await commitPatch({ consolidatedRefreshDays: Math.round(n) });
										if (ok) setIntervalSaved(`Saved: normal review every ${Math.round(n)} days.`);
										return ok;
									}}
								/>
							</SettingsRow>
							<SettingsRow
								label="Pre-exam review cap (days)"
								hint={`Near an exam (within ${resolved.examSprintDays} days), review uses the shorter of this cap and your normal interval (allowed: 1–30 days; effective right now: ${effectiveExamRefreshDays} ${effectiveExamRefreshDays === 1 ? "day" : "days"}).`}
								testid="learner-row-refresh-sprint"
								settingId="study.refresh-sprint"
								reset={{
									active: resolved.examSprintRefreshDays !== FACTORY_SETTINGS.learner.examSprintRefreshDays,
									defaultLabel: `${FACTORY_SETTINGS.learner.examSprintRefreshDays}d`,
									onReset: async () => {
										setIntervalError(null);
										const ok = await commitPatch({ examSprintRefreshDays: undefined });
										if (ok) setIntervalSaved("Pre-exam review cap reset to default.");
									},
								}}
							>
								<CommitInput
									type="number"
									min={1}
									max={30}
									step={1}
									cancelOnEscape
									value={String(learner?.examSprintRefreshDays ?? "")}
									placeholder={String(resolved.examSprintRefreshDays)}
									ariaLabel="Pre-exam review cap in days"
									testid="input-learner-refresh-sprint"
									onCommit={async (v) => {
										if (v === "") {
											setIntervalError(null);
											const ok = await commitPatch({ examSprintRefreshDays: undefined });
											if (ok) setIntervalSaved("Pre-exam review cap reset to default.");
											return ok;
										}
										const n = Number(v);
										if (!Number.isFinite(n) || n < 1 || n > 30) {
											setIntervalError("Not saved: enter a whole number between 1 and 30 days.");
											setIntervalSaved(null);
											return false;
										}
										const days = Math.round(n);
										const effectiveDays = Math.min(resolved.consolidatedRefreshDays, days);
										setIntervalError(null);
										const ok = await commitPatch({ examSprintRefreshDays: days });
										if (ok) {
											setIntervalSaved(
												days > resolved.consolidatedRefreshDays
													? `Saved: pre-exam cap set to ${days} days (effective: ${effectiveDays} ${effectiveDays === 1 ? "day" : "days"}, limited by your ${resolved.consolidatedRefreshDays}-day normal interval).`
													: `Saved: near an exam, review if last checked more than ${effectiveDays} ${effectiveDays === 1 ? "day" : "days"} ago.`,
											);
										}
										return ok;
									}}
								/>
							</SettingsRow>
						</div>
					)}
				</div>
			</SettingsGroup>

			<SettingsGroup label="Practice Exams & GoodNotes" testid="group-study-exams">
				<SettingsRow
					label="Default GoodNotes paper style"
					hint="Pre-selected A4 grid style when exporting practice exams to GoodNotes."
					testid="row-default-paper-style"
					settingId="study.paper-style"
					reset={{
						active: resolved.defaultPaperStyle !== FACTORY_SETTINGS.learner.defaultPaperStyle,
						defaultLabel: "Squared",
						onReset: () => { void commitPatch({ defaultPaperStyle: undefined }); },
					}}
				>
					<SettingsSegmentedControl<DefaultPaperStyle>
						label="Default GoodNotes paper style"
						testidPrefix="default-paper-style"
						value={resolved.defaultPaperStyle}
						options={[
							{ value: "squared", label: "Squared" },
							{ value: "lined", label: "Lined" },
							{ value: "blank", label: "Blank" },
						]}
						onChange={(defaultPaperStyle) => void commitPatch({ defaultPaperStyle })}
					/>
				</SettingsRow>

				<SettingsRow
					label="Practice exam timer"
					hint="Sets the default timer mode for new practice exams (Show timer, Hide timer, or Untimed)."
					testid="row-default-exam-timer"
					settingId="study.exam-timer"
					reset={{
						active: resolved.defaultExamTimerVisibility !== FACTORY_SETTINGS.learner.defaultExamTimerVisibility,
						defaultLabel: "Show timer",
						onReset: () => { void commitPatch({ defaultExamTimerVisibility: undefined }); },
					}}
				>
					<SettingsSegmentedControl<DefaultExamTimerVisibility>
						label="Default exam timer visibility"
						testidPrefix="default-exam-timer"
						value={resolved.defaultExamTimerVisibility}
						options={[
							{ value: "visible", label: "Show timer" },
							{ value: "hidden", label: "Hide timer" },
							{ value: "untimed", label: "Untimed" },
						]}
						onChange={(defaultExamTimerVisibility) => void commitPatch({ defaultExamTimerVisibility })}
					/>
				</SettingsRow>
			</SettingsGroup>
		</div>
	);
}
