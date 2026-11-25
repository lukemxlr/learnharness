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

import { useState } from "react";
import { CheckCircle2Icon, ChevronDownIcon } from "lucide-react";
import {
	resolveSettings,
	type DefaultExamTimerVisibility,
	type DefaultPaperStyle,
	type LearnerMemorySettings,
} from "@/src/core";
import { CommitInput, SettingsGroup, SettingsRow, SettingsSegmentedControl } from "./controls.tsx";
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
}: {
	learner: LearnerMemorySettings | undefined;
	onLearnerChange: (next: LearnerMemorySettings) => boolean | Promise<boolean>;
}) {
	const resolved = resolveSettings(learner === undefined ? null : { version: 1, learner }).learner;
	const activePreset = detectPreset(resolved);
	const [customOpen, setCustomOpen] = useState(activePreset === "custom");

	return (
		<div className="space-y-6 font-sans" data-testid="study-settings-section">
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
								onClick={() => void onLearnerChange({ ...learner, ...preset.values })}
								className={cn(
									"flex flex-col justify-between gap-2 rounded-xl px-3.5 py-2.5 md:p-3.5 text-left transition-all min-h-11",
									selected
										? "border-2 border-foreground bg-accent/85 text-foreground shadow-xs"
										: "border border-border/70 bg-background/50 text-foreground hover:border-border hover:bg-background/80",
								)}
							>
								<div className="space-y-1">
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
										) : (
											<span className="md:hidden text-[11px] text-muted-foreground">
												{preset.values.consolidationMinGapHours}h · {preset.values.consolidatedRefreshDays}d
											</span>
										)}
									</div>
									<p className="text-xs text-muted-foreground leading-snug">{preset.summary}</p>
								</div>
								<div
									className={cn(
										"border-t border-border/50 pt-2 text-[11px] leading-snug text-foreground/85 space-y-0.5",
										!selected && "hidden md:block",
									)}
								>
									<p>First re-check after {preset.values.consolidationMinGapHours}h</p>
									<p className="text-muted-foreground">
										Refresh every {preset.values.consolidatedRefreshDays}d · {preset.values.examSprintRefreshDays}d within{" "}
										{resolved.examSprintDays}d of exam
									</p>
								</div>
							</button>
						);
					})}
				</div>

				<p className="text-xs text-muted-foreground">
					{activePreset === "custom"
						? `Custom intervals active (${resolved.consolidationMinGapHours}h re-check · ${resolved.consolidatedRefreshDays}d normal · ${resolved.examSprintRefreshDays}d near exam). `
						: ""}
					Changing review speed updates upcoming reviews without resetting your learning progress.
				</p>

				{/* Collapsible Custom Interval Fine-Tuning */}
				<div className="rounded-xl border border-border/60 bg-background/40 overflow-hidden">
					<button
						type="button"
						onClick={() => setCustomOpen((v) => !v)}
						aria-expanded={customOpen}
						className="flex min-h-10 w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-xs font-medium text-foreground hover:bg-accent/40"
					>
						<span>Customize exact review intervals</span>
						<ChevronDownIcon className={cn("size-4 text-muted-foreground transition-transform", customOpen && "rotate-180")} />
					</button>
					{customOpen && (
						<div className="border-t border-border/50 px-3.5 py-3 space-y-3">
							<SettingsRow
								label="Wait between unassisted checks (hours)"
								hint="Minimum gap before a second unassisted check upgrades a topic to Confident."
								testid="learner-row-gap-hours"
							>
								<CommitInput
									type="number"
									min={1}
									max={168}
									step={1}
									value={String(learner?.consolidationMinGapHours ?? "")}
									placeholder={String(resolved.consolidationMinGapHours)}
									ariaLabel="Minimum hours between independent checks"
									testid="input-learner-gap-hours"
									onCommit={(v) => {
										if (v === "") return onLearnerChange({ ...learner, consolidationMinGapHours: undefined });
										const n = Number(v);
										if (!Number.isFinite(n) || n < 1 || n > 168) return false;
										return onLearnerChange({ ...learner, consolidationMinGapHours: Math.round(n) });
									}}
								/>
							</SettingsRow>
							<SettingsRow
								label="Normal review interval (days)"
								hint="How often confident topics reappear when no exam is close."
								testid="learner-row-refresh-normal"
							>
								<CommitInput
									type="number"
									min={1}
									max={90}
									step={1}
									value={String(learner?.consolidatedRefreshDays ?? "")}
									placeholder={String(resolved.consolidatedRefreshDays)}
									ariaLabel="Standard review interval in days"
									testid="input-learner-refresh-normal"
									onCommit={(v) => {
										if (v === "") return onLearnerChange({ ...learner, consolidatedRefreshDays: undefined });
										const n = Number(v);
										if (!Number.isFinite(n) || n < 1 || n > 90) return false;
										return onLearnerChange({ ...learner, consolidatedRefreshDays: Math.round(n) });
									}}
								/>
							</SettingsRow>
							<SettingsRow
								label="Pre-exam sprint interval (days)"
								hint="Tighter refresh rhythm right before an upcoming exam date."
								testid="learner-row-refresh-sprint"
							>
								<CommitInput
									type="number"
									min={1}
									max={30}
									step={1}
									value={String(learner?.examSprintRefreshDays ?? "")}
									placeholder={String(resolved.examSprintRefreshDays)}
									ariaLabel="Pre-exam review interval in days"
									testid="input-learner-refresh-sprint"
									onCommit={(v) => {
										if (v === "") return onLearnerChange({ ...learner, examSprintRefreshDays: undefined });
										const n = Number(v);
										if (!Number.isFinite(n) || n < 1 || n > 30) return false;
										return onLearnerChange({ ...learner, examSprintRefreshDays: Math.round(n) });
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
						onChange={(defaultPaperStyle) => void onLearnerChange({ ...learner, defaultPaperStyle })}
					/>
				</SettingsRow>

				<SettingsRow
					label="Practice exam timer"
					hint="Sets the default timer mode for new practice exams (Show timer, Hide timer, or Untimed)."
					testid="row-default-exam-timer"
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
						onChange={(defaultExamTimerVisibility) =>
							void onLearnerChange({ ...learner, defaultExamTimerVisibility })
						}
					/>
				</SettingsRow>
			</SettingsGroup>
		</div>
	);
}
