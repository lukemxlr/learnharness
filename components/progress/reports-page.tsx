"use client";

import { useState } from "react";
import {
	REPORT_CADENCE_LABELS,
	REPORT_FORMAT_LABELS,
	REPORT_FORMATS,
	REPORT_PERIOD_PRESETS,
	REPORT_SCHEDULE_CADENCES,
	REPORT_SECTION_LABELS,
	REPORT_SECTIONS,
	type ProgressReportData,
	type ProgressReportsOverview,
	type ReportConfig,
	type ReportFormat,
	type ReportPeriodPreset,
	type ReportScheduleCadence,
	type ReportSection,
	type ReportTemplate,
} from "@/src/core";

const PERIOD_LABELS: Record<ReportPeriodPreset, string> = {
	week: "Last 7 days",
	month: "Last 30 days",
	quarter: "Last 90 days",
	half_year: "Last 180 days",
	year: "Last 365 days",
	custom: "Custom date range",
};

export function ReportsPage({ initial }: { initial: ProgressReportsOverview }) {
	const [overview, setOverview] = useState<ProgressReportsOverview>(initial);
	const [config, setConfig] = useState<ReportConfig>(initial.defaultConfig);
	const [previewedConfig, setPreviewedConfig] = useState<ReportConfig>(initial.defaultConfig);
	const [customFrom, setCustomFrom] = useState<string>(initial.defaultPreview.period.from);
	const [customTo, setCustomTo] = useState<string>(initial.defaultPreview.period.to);
	const [preview, setPreview] = useState<ProgressReportData>(initial.defaultPreview);
	const [previewBusy, setPreviewBusy] = useState(false);
	const [exportBusyFormat, setExportBusyFormat] = useState<ReportFormat | null>(null);
	const [statusMsg, setStatusMsg] = useState<string | null>(null);
	const [errorMsg, setErrorMsg] = useState<string | null>(null);

	// Templates form
	const [templateName, setTemplateName] = useState("");
	const [savingTemplate, setSavingTemplate] = useState(false);

	// One-off local folder export
	const [oneOffFolder, setOneOffFolder] = useState("");
	const [savingOneOff, setSavingOneOff] = useState(false);

	// Schedule form
	const [schedTemplateId, setSchedTemplateId] = useState<string>(initial.state.templates[0]?.id ?? "");
	const [schedCadence, setSchedCadence] = useState<ReportScheduleCadence>("half_yearly");
	const [schedFormat, setSchedFormat] = useState<ReportFormat>("pdf");
	const [schedFolder, setSchedFolder] = useState("");
	const [schedEnabled, setSchedEnabled] = useState(true);
	const [savingSchedule, setSavingSchedule] = useState(false);
	const [runningSchedules, setRunningSchedules] = useState(false);

	function effectiveConfig(overrideFormat?: ReportFormat): ReportConfig {
		const next: ReportConfig = {
			periodPreset: config.periodPreset,
			...(config.periodPreset === "custom" ? { from: customFrom, to: customTo } : {}),
			subjects: config.subjects,
			goalIds: config.goalIds,
			sections: config.sections,
			format: overrideFormat ?? config.format,
			includePersonalProfile: config.includePersonalProfile,
			includePrivateJournal: config.includePrivateJournal,
			includePrivateJournalAttachments:
				config.includePrivateJournal && config.includePrivateJournalAttachments,
		};
		return next;
	}

	function toggleSubject(subject: string) {
		setConfig((prev) => ({
			...prev,
			subjects: prev.subjects.includes(subject)
				? prev.subjects.filter((s) => s !== subject)
				: [...prev.subjects, subject],
		}));
	}

	function toggleGoal(goalId: string) {
		setConfig((prev) => ({
			...prev,
			goalIds: prev.goalIds.includes(goalId)
				? prev.goalIds.filter((g) => g !== goalId)
				: [...prev.goalIds, goalId],
		}));
	}

	function toggleSection(section: ReportSection) {
		setConfig((prev) => {
			const exists = prev.sections.includes(section);
			if (exists && prev.sections.length === 1) return prev;
			return {
				...prev,
				sections: exists
					? prev.sections.filter((s) => s !== section)
					: REPORT_SECTIONS.filter((s) => s === section || prev.sections.includes(s)),
			};
		});
	}

	function previewSignature(cfg: ReportConfig): string {
		const { format: _ignoredFormat, ...contentConfig } = cfg;
		return JSON.stringify(contentConfig);
	}

	const isPreviewStale = previewSignature(effectiveConfig()) !== previewSignature(previewedConfig);

	async function refreshPreview(nextCfg?: ReportConfig) {
		const targetCfg = nextCfg ?? effectiveConfig();
		setPreviewBusy(true);
		setErrorMsg(null);
		try {
			const res = await fetch("/api/progress/reports", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "preview", config: targetCfg }),
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.error || "Could not update preview.");
			setPreview(data.preview);
			setPreviewedConfig(targetCfg);
		} catch (err) {
			setErrorMsg(err instanceof Error ? err.message : "Could not update preview.");
		} finally {
			setPreviewBusy(false);
		}
	}

	async function downloadFormat(format: ReportFormat) {
		if (isPreviewStale || previewBusy) {
			setErrorMsg("Update preview before exporting so the exported file matches the visible preview.");
			return;
		}
		setExportBusyFormat(format);
		setErrorMsg(null);
		setStatusMsg(null);
		try {
			const cfg: ReportConfig = { ...previewedConfig, format };
			const res = await fetch("/api/progress/reports", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "export", config: cfg }),
			});
			if (!res.ok) {
				const errJson = await res.json().catch(() => ({}));
				throw new Error(errJson.error || `Could not export ${REPORT_FORMAT_LABELS[format]}.`);
			}
			const blob = await res.blob();
			const cd = res.headers.get("Content-Disposition") ?? "";
			const match = /filename="([^"]+)"/.exec(cd);
			const filename = match?.[1] ?? `learnharness-report.${format}`;
			const url = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = url;
			a.download = filename;
			document.body.appendChild(a);
			a.click();
			a.remove();
			URL.revokeObjectURL(url);
			setStatusMsg(`Downloaded ${filename}.`);
		} catch (err) {
			setErrorMsg(err instanceof Error ? err.message : "Export failed.");
		} finally {
			setExportBusyFormat(null);
		}
	}

	async function saveTemplate(e: React.FormEvent) {
		e.preventDefault();
		if (!templateName.trim()) {
			setErrorMsg("Enter a template name first.");
			return;
		}
		setSavingTemplate(true);
		setErrorMsg(null);
		setStatusMsg(null);
		try {
			const cfg = effectiveConfig();
			const res = await fetch("/api/progress/reports", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					action: "save_template",
					template: { name: templateName.trim(), ...cfg },
				}),
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.error || "Could not save template.");
			setOverview(data);
			if (!schedTemplateId && data.state.templates[0]?.id) {
				setSchedTemplateId(data.state.templates[0].id);
			}
			setTemplateName("");
			setStatusMsg("Report template saved.");
		} catch (err) {
			setErrorMsg(err instanceof Error ? err.message : "Could not save template.");
		} finally {
			setSavingTemplate(false);
		}
	}

	async function deleteTemplate(templateId: string) {
		setErrorMsg(null);
		setStatusMsg(null);
		try {
			const res = await fetch("/api/progress/reports", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "delete_template", templateId }),
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.error || "Could not delete template.");
			setOverview(data);
			setStatusMsg("Template deleted.");
		} catch (err) {
			setErrorMsg(err instanceof Error ? err.message : "Could not delete template.");
		}
	}

	function applyTemplate(tpl: ReportTemplate) {
		const next: ReportConfig = {
			periodPreset: tpl.periodPreset,
			...(tpl.periodPreset === "custom" ? { from: tpl.from, to: tpl.to } : {}),
			subjects: [...tpl.subjects],
			goalIds: [...tpl.goalIds],
			sections: [...tpl.sections],
			format: tpl.format,
			includePersonalProfile: tpl.includePersonalProfile,
			includePrivateJournal: tpl.includePrivateJournal,
			includePrivateJournalAttachments: tpl.includePrivateJournalAttachments,
		};
		setConfig(next);
		if (tpl.from) setCustomFrom(tpl.from);
		if (tpl.to) setCustomTo(tpl.to);
		void refreshPreview(next);
	}

	async function saveOneOffToFolder(e: React.FormEvent) {
		e.preventDefault();
		if (isPreviewStale || previewBusy) {
			setErrorMsg("Update preview before saving so the written file matches the visible preview.");
			return;
		}
		if (!oneOffFolder.trim()) {
			setErrorMsg("Enter an absolute destination folder outside your profile.");
			return;
		}
		setSavingOneOff(true);
		setErrorMsg(null);
		setStatusMsg(null);
		try {
			const res = await fetch("/api/progress/reports", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					action: "save_report_to_folder",
					config: { ...previewedConfig, format: config.format },
					destinationFolder: oneOffFolder.trim(),
				}),
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.error || "Could not save report to folder.");
			setOverview(data);
			setStatusMsg(`Saved ${data.savedFileName} to folder.`);
		} catch (err) {
			setErrorMsg(err instanceof Error ? err.message : "Could not save report to folder.");
		} finally {
			setSavingOneOff(false);
		}
	}

	async function saveSchedule(e: React.FormEvent) {
		e.preventDefault();
		const targetTemplate = schedTemplateId || overview.state.templates[0]?.id || "";
		if (!targetTemplate) {
			setErrorMsg("Save a report template before creating a schedule.");
			return;
		}
		if (!schedFolder.trim()) {
			setErrorMsg("Enter an absolute destination folder outside your profile.");
			return;
		}
		setSavingSchedule(true);
		setErrorMsg(null);
		setStatusMsg(null);
		try {
			const res = await fetch("/api/progress/reports", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					action: "save_schedule",
					schedule: {
						templateId: targetTemplate,
						cadence: schedCadence,
						format: schedFormat,
						destinationFolder: schedFolder.trim(),
						enabled: schedEnabled,
					},
				}),
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.error || "Could not save schedule.");
			setOverview(data);
			setSchedFolder("");
			setStatusMsg("Scheduled local report delivery saved.");
		} catch (err) {
			setErrorMsg(err instanceof Error ? err.message : "Could not save schedule.");
		} finally {
			setSavingSchedule(false);
		}
	}

	async function deleteSchedule(scheduleId: string) {
		setErrorMsg(null);
		setStatusMsg(null);
		try {
			const res = await fetch("/api/progress/reports", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "delete_schedule", scheduleId }),
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.error || "Could not delete schedule.");
			setOverview(data);
			setStatusMsg("Schedule removed.");
		} catch (err) {
			setErrorMsg(err instanceof Error ? err.message : "Could not delete schedule.");
		}
	}

	async function runDueSchedulesNow() {
		setRunningSchedules(true);
		setErrorMsg(null);
		setStatusMsg(null);
		try {
			const res = await fetch("/api/progress/reports", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: "run_scheduled_now" }),
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.error || "Could not run scheduled reports.");
			setOverview(data);
			const writtenCount = data.runResult?.written?.length ?? 0;
			const skippedCount = data.runResult?.skipped?.length ?? 0;
			const errorCount = data.runResult?.errors?.length ?? 0;
			if (errorCount > 0) {
				setErrorMsg(
					data.runResult.errors.map((e: { error: string }) => e.error).join(" · "),
				);
			} else {
				setStatusMsg(
					writtenCount > 0
						? `Wrote ${writtenCount} scheduled report${writtenCount === 1 ? "" : "s"} locally.`
						: skippedCount > 0
							? "All due periods were already generated — no duplicates created."
							: "No enabled schedules due.",
				);
			}
		} catch (err) {
			setErrorMsg(err instanceof Error ? err.message : "Could not run scheduled reports.");
		} finally {
			setRunningSchedules(false);
		}
	}

	const templatesById = new Map(overview.state.templates.map((t) => [t.id, t]));

	return (
		<main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6">
			<header className="flex flex-col gap-1">
				<h1 className="text-2xl font-semibold tracking-tight text-foreground">Progress reports</h1>
				<p className="text-sm text-muted-foreground">
					Build reusable progress reports, verify the live preview against PDF, CSV, Excel, Markdown, and JSON, or
					deliver completed periods automatically into a local folder outside your profile.
				</p>
			</header>

			{errorMsg && (
				<div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive">
					{errorMsg}
				</div>
			)}
			{statusMsg && (
				<div role="status" className="rounded-lg border border-border bg-muted/50 px-4 py-3 text-sm text-foreground">
					{statusMsg}
				</div>
			)}

			<div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
				{/* Left: Builder */}
				<section aria-label="Report builder" className="flex flex-col gap-5 rounded-xl border border-border bg-card p-5 lg:col-span-5">
					<h2 className="text-base font-semibold text-foreground">Configure report</h2>

					<div className="flex flex-col gap-2">
						<label htmlFor="report-period" className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
							Period
						</label>
						<select
							id="report-period"
							value={config.periodPreset}
							onChange={(e) =>
								setConfig((prev) => ({
									...prev,
									periodPreset: e.target.value as ReportPeriodPreset,
								}))
							}
							className="min-h-11 rounded-md border border-input bg-background px-3 text-sm text-foreground"
						>
							{REPORT_PERIOD_PRESETS.map((p) => (
								<option key={p} value={p}>
									{PERIOD_LABELS[p]}
								</option>
							))}
						</select>

						{config.periodPreset === "custom" && (
							<div className="grid grid-cols-2 gap-2 pt-1">
								<label className="flex flex-col gap-1 text-xs text-muted-foreground">
									From
									<input
										type="date"
										value={customFrom}
										onChange={(e) => setCustomFrom(e.target.value)}
										className="min-h-11 rounded-md border border-input bg-background px-2 text-sm text-foreground"
									/>
								</label>
								<label className="flex flex-col gap-1 text-xs text-muted-foreground">
									To
									<input
										type="date"
										value={customTo}
										onChange={(e) => setCustomTo(e.target.value)}
										className="min-h-11 rounded-md border border-input bg-background px-2 text-sm text-foreground"
									/>
								</label>
							</div>
						)}
					</div>

					<fieldset className="flex flex-col gap-2">
						<legend className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
							Sections
						</legend>
						<div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
							{REPORT_SECTIONS.map((sec) => (
								<label key={sec} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border/70 px-3 text-sm">
									<input
										type="checkbox"
										checked={config.sections.includes(sec)}
										onChange={() => toggleSection(sec)}
										className="h-4 w-4"
									/>
									<span>{REPORT_SECTION_LABELS[sec]}</span>
								</label>
							))}
						</div>
					</fieldset>

					{overview.availableSubjects.length > 0 && (
						<fieldset className="flex flex-col gap-2">
							<legend className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
								Subjects (leave unchecked for all)
							</legend>
							<div className="flex flex-wrap gap-1.5">
								{overview.availableSubjects.map((subj) => (
									<label
										key={subj}
										className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border/70 px-3 text-sm"
									>
										<input
											type="checkbox"
											checked={config.subjects.includes(subj)}
											onChange={() => toggleSubject(subj)}
											className="h-4 w-4"
										/>
										<span>{subj}</span>
									</label>
								))}
							</div>
						</fieldset>
					)}

					{overview.availableGoals.length > 0 && (
						<fieldset className="flex flex-col gap-2">
							<legend className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
								Learning goals (leave unchecked for all)
							</legend>
							<div className="flex flex-col gap-1.5">
								{overview.availableGoals.map((goal) => (
									<label
										key={goal.id}
										className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border border-border/70 px-3 text-sm"
									>
										<input
											type="checkbox"
											checked={config.goalIds.includes(goal.id)}
											onChange={() => toggleGoal(goal.id)}
											className="h-4 w-4"
										/>
										<span className="truncate">{goal.title}</span>
									</label>
								))}
							</div>
						</fieldset>
					)}

					<fieldset className="flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-3">
						<legend className="px-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
							Privacy (excluded by default)
						</legend>
						<label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
							<input
								type="checkbox"
								checked={config.includePersonalProfile}
								onChange={(e) =>
									setConfig((prev) => ({ ...prev, includePersonalProfile: e.target.checked }))
								}
								className="h-4 w-4"
							/>
							<span>Include personal profile</span>
						</label>
						<label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
							<input
								type="checkbox"
								checked={config.includePrivateJournal}
								onChange={(e) =>
									setConfig((prev) => ({
										...prev,
										includePrivateJournal: e.target.checked,
										includePrivateJournalAttachments: e.target.checked
											? prev.includePrivateJournalAttachments
											: false,
									}))
								}
								className="h-4 w-4"
							/>
							<span>Include private journal entries</span>
						</label>
						<label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm text-muted-foreground">
							<input
								type="checkbox"
								disabled={!config.includePrivateJournal}
								checked={config.includePrivateJournal && config.includePrivateJournalAttachments}
								onChange={(e) =>
									setConfig((prev) => ({
										...prev,
										includePrivateJournalAttachments: e.target.checked,
									}))
								}
								className="h-4 w-4"
							/>
							<span>Include private journal attachment labels</span>
						</label>
					</fieldset>

					<div className="flex flex-wrap gap-2">
						<button
							type="button"
							disabled={previewBusy}
							onClick={() => void refreshPreview()}
							className="inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
						>
							{previewBusy ? "Updating preview…" : "Update preview"}
						</button>
					</div>

					<div className="flex flex-col gap-2 border-t border-border pt-4">
						<span className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
							Export exact preview
						</span>
						{isPreviewStale && (
							<p className="text-xs text-amber-600 dark:text-amber-400" data-testid="preview-stale-notice">
								Settings changed. Update preview before exporting so the download matches what you see.
							</p>
						)}
						<div className="flex flex-wrap gap-2">
							{REPORT_FORMATS.map((fmt) => (
								<button
									key={fmt}
									type="button"
									disabled={exportBusyFormat !== null || previewBusy || isPreviewStale}
									onClick={() => void downloadFormat(fmt)}
									className="inline-flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-3 text-sm font-medium text-foreground hover:bg-muted disabled:opacity-50"
								>
									{exportBusyFormat === fmt ? "Exporting…" : REPORT_FORMAT_LABELS[fmt]}
								</button>
							))}
						</div>
					</div>

					<form onSubmit={saveTemplate} className="flex flex-col gap-2 border-t border-border pt-4">
						<label htmlFor="report-template-name" className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
							Save configuration as template
						</label>
						<div className="flex gap-2">
							<input
								id="report-template-name"
								type="text"
								value={templateName}
								onChange={(e) => setTemplateName(e.target.value)}
								placeholder="e.g. Half-year summary"
								className="min-h-11 flex-1 rounded-md border border-input bg-background px-3 text-sm"
							/>
							<button
								type="submit"
								disabled={savingTemplate}
								className="inline-flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-4 text-sm font-medium hover:bg-muted disabled:opacity-50"
							>
								{savingTemplate ? "Saving…" : "Save template"}
							</button>
						</div>
					</form>

					<form onSubmit={saveOneOffToFolder} className="flex flex-col gap-2 border-t border-border pt-4">
						<label htmlFor="report-oneoff-folder" className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
							Write current report to local folder
						</label>
						<div className="flex flex-wrap gap-2">
							<select
								aria-label="One-off folder format"
								value={config.format}
								onChange={(e) => setConfig((prev) => ({ ...prev, format: e.target.value as ReportFormat }))}
								className="min-h-11 rounded-md border border-input bg-background px-2 text-sm"
							>
								{REPORT_FORMATS.map((f) => (
									<option key={f} value={f}>
										{REPORT_FORMAT_LABELS[f]}
									</option>
								))}
							</select>
							<input
								id="report-oneoff-folder"
								type="text"
								value={oneOffFolder}
								onChange={(e) => setOneOffFolder(e.target.value)}
								placeholder="Absolute folder path outside profile"
								className="min-h-11 flex-1 rounded-md border border-input bg-background px-3 text-sm"
							/>
							<button
								type="submit"
								disabled={savingOneOff || previewBusy || isPreviewStale}
								className="inline-flex min-h-11 items-center justify-center rounded-md border border-border bg-background px-4 text-sm font-medium hover:bg-muted disabled:opacity-50"
							>
								{savingOneOff ? "Writing…" : "Save to folder"}
							</button>
						</div>
					</form>
				</section>

				{/* Right: Live Preview */}
				<section aria-label="Report preview" className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5 lg:col-span-7">
					<div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-3">
						<div>
							<h2 className="text-base font-semibold text-foreground">Live preview</h2>
							<p className="text-xs text-muted-foreground">
								Period: {preview.period.from} to {preview.period.to} ({preview.period.periodKey})
							</p>
						</div>
						<div className="flex flex-wrap gap-1.5 text-xs">
							<span className="rounded-full border border-border px-2.5 py-1 text-muted-foreground">
								Profile: {preview.privacy.includePersonalProfile ? "Included" : "Excluded"}
							</span>
							<span className="rounded-full border border-border px-2.5 py-1 text-muted-foreground">
								Private journal: {preview.privacy.includePrivateJournal ? "Included" : "Excluded"}
							</span>
						</div>
					</div>

					{preview.studyTime && (
						<div className="flex flex-col gap-2">
							<h3 className="text-sm font-semibold text-foreground">Study time</h3>
							<div className="grid grid-cols-3 gap-2">
								<div className="rounded-lg border border-border p-3">
									<div className="text-xs text-muted-foreground">Total minutes</div>
									<div className="text-lg font-semibold" data-testid="preview-total-minutes">
										{preview.studyTime.totalMinutes}
									</div>
								</div>
								<div className="rounded-lg border border-border p-3">
									<div className="text-xs text-muted-foreground">Active days</div>
									<div className="text-lg font-semibold" data-testid="preview-active-days">
										{preview.studyTime.activeDays}
									</div>
								</div>
								<div className="rounded-lg border border-border p-3">
									<div className="text-xs text-muted-foreground">Avg / active day</div>
									<div className="text-lg font-semibold">{preview.studyTime.averageMinutesPerActiveDay} min</div>
								</div>
							</div>
							{Object.keys(preview.studyTime.bySubjectMinutes).length > 0 && (
								<ul className="flex flex-wrap gap-2 pt-1 text-xs text-muted-foreground">
									{Object.entries(preview.studyTime.bySubjectMinutes)
										.sort((a, b) => b[1] - a[1])
										.map(([subj, mins]) => (
											<li key={subj} className="rounded-md border border-border px-2.5 py-1">
												{subj}: <strong className="text-foreground">{mins} min</strong>
											</li>
										))}
								</ul>
							)}
						</div>
					)}

					{preview.statistics && (
						<div className="flex flex-col gap-2 border-t border-border pt-3">
							<h3 className="text-sm font-semibold text-foreground">Statistics</h3>
							<div className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
								<div className="rounded-lg border border-border p-2.5">
									<div className="text-muted-foreground">Goal met</div>
									<div className="font-semibold text-foreground">{preview.statistics.dailyGoalMetDays} days</div>
								</div>
								<div className="rounded-lg border border-border p-2.5">
									<div className="text-muted-foreground">Independent proofs</div>
									<div className="font-semibold text-foreground">{preview.statistics.independentProofsCount}</div>
								</div>
								<div className="rounded-lg border border-border p-2.5">
									<div className="text-muted-foreground">Setbacks</div>
									<div className="font-semibold text-foreground">{preview.statistics.setbacksCount}</div>
								</div>
								<div className="rounded-lg border border-border p-2.5">
									<div className="text-muted-foreground">Profile streak</div>
									<div className="font-semibold text-foreground">
										{preview.statistics.profileCurrentStreak} / {preview.statistics.profileLongestStreak} d
									</div>
								</div>
							</div>
						</div>
					)}

					{preview.milestones && (
						<div className="flex flex-col gap-2 border-t border-border pt-3">
							<h3 className="text-sm font-semibold text-foreground">Milestones</h3>
							{preview.milestones.length === 0 ? (
								<p className="text-xs text-muted-foreground">No learning goals with milestones in scope.</p>
							) : (
								<ul className="flex flex-col gap-1.5 text-xs">
									{preview.milestones.map((m) => (
										<li key={m.goalId} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border px-3 py-2">
											<span>
												<strong className="text-foreground">{m.title}</strong> ({m.subject})
											</span>
											<span className="text-muted-foreground">
												{m.percent === null ? "—" : `${m.percent}%`} ({m.earnedWeight}/{m.totalWeight})
											</span>
										</li>
									))}
								</ul>
							)}
						</div>
					)}

					{preview.competencies && (
						<div className="flex flex-col gap-2 border-t border-border pt-3">
							<h3 className="text-sm font-semibold text-foreground">
								Competencies ({preview.competencies.length})
							</h3>
							{preview.competencies.length === 0 ? (
								<p className="text-xs text-muted-foreground">No competencies in scope.</p>
							) : (
								<ul className="flex flex-col gap-1 text-xs">
									{preview.competencies.slice(0, 10).map((c) => (
										<li key={c.id} className="flex items-center justify-between rounded-md border border-border px-3 py-1.5">
											<span>
												{c.subject} · <strong className="text-foreground">{c.title}</strong>
											</span>
											<span className="text-muted-foreground">{c.status}</span>
										</li>
									))}
								</ul>
							)}
						</div>
					)}

					{preview.exams && (
						<div className="flex flex-col gap-2 border-t border-border pt-3">
							<h3 className="text-sm font-semibold text-foreground">Mock exams ({preview.exams.length})</h3>
							{preview.exams.length === 0 ? (
								<p className="text-xs text-muted-foreground">No mock exams in this period.</p>
							) : (
								<ul className="flex flex-col gap-1 text-xs">
									{preview.exams.map((ex) => (
										<li key={ex.id} className="flex items-center justify-between rounded-md border border-border px-3 py-1.5">
											<span>
												{ex.date} · <strong className="text-foreground">{ex.title}</strong>
											</span>
											<span className="text-muted-foreground">
												{ex.scorePercent === null ? ex.status : `${ex.scorePercent}%`}
											</span>
										</li>
									))}
								</ul>
							)}
						</div>
					)}

					{preview.errors && (
						<div className="flex flex-col gap-2 border-t border-border pt-3">
							<h3 className="text-sm font-semibold text-foreground">
								Errors &amp; recovery ({preview.errors.length})
							</h3>
							{preview.errors.length === 0 ? (
								<p className="text-xs text-muted-foreground">No recorded errors in scope.</p>
							) : (
								<ul className="flex flex-col gap-1 text-xs">
									{preview.errors.slice(0, 10).map((err) => (
										<li key={err.id} className="flex items-center justify-between rounded-md border border-border px-3 py-1.5">
											<span className="truncate">
												{err.subject} · <strong className="text-foreground">{err.title}</strong>
											</span>
											<span className="text-muted-foreground">{err.recoveryStatus}</span>
										</li>
									))}
								</ul>
							)}
						</div>
					)}

					{preview.reviews && (
						<div className="flex flex-col gap-2 border-t border-border pt-3">
							<h3 className="text-sm font-semibold text-foreground">
								Period reviews ({preview.reviews.length})
							</h3>
							{preview.reviews.length === 0 ? (
								<p className="text-xs text-muted-foreground">No completed reviews overlapping this period.</p>
							) : (
								<ul className="flex flex-col gap-1.5 text-xs">
									{preview.reviews.map((rev) => (
										<li key={rev.id} className="rounded-md border border-border px-3 py-2">
											<div className="font-medium text-foreground">
												{rev.periodKey} ({rev.from} to {rev.to})
											</div>
											<div className="text-muted-foreground">
												{rev.totalMinutes} min · {rev.activeDays} active days · {rev.independentProofCount} proofs
											</div>
										</li>
									))}
								</ul>
							)}
						</div>
					)}

					{preview.personalProfile && (
						<div className="flex flex-col gap-1 border-t border-border pt-3 text-xs">
							<h3 className="text-sm font-semibold text-foreground">Personal profile (explicitly included)</h3>
							<p className="text-muted-foreground">
								Daily goal: {preview.personalProfile.dailyGoalMinutes ?? "—"} min · Background:{" "}
								{preview.personalProfile.backgroundKind ?? "—"}
							</p>
							{preview.personalProfile.goals.length > 0 && (
								<p className="text-muted-foreground">
									Goals: <span className="text-foreground">{preview.personalProfile.goals.join(", ")}</span>
								</p>
							)}
							{preview.personalProfile.freeformNotes && (
								<p className="text-foreground">{preview.personalProfile.freeformNotes}</p>
							)}
							{preview.personalProfile.activeStrategies.length > 0 && (
								<ul className="list-disc pl-4 text-muted-foreground">
									{preview.personalProfile.activeStrategies.map((s, idx) => (
										<li key={idx}>
											<strong className="text-foreground">{s.scopeKind}:</strong> {s.description}
										</li>
									))}
								</ul>
							)}
						</div>
					)}

					{preview.privateJournal && (
						<div className="flex flex-col gap-1.5 border-t border-border pt-3 text-xs">
							<h3 className="text-sm font-semibold text-foreground">
								Private journal ({preview.privateJournal.length}, explicitly included)
							</h3>
							{preview.privateJournal.map((j) => (
								<div key={j.id} className="rounded-md border border-border p-2.5">
									<div className="font-medium text-foreground">
										{j.date} — {j.title}
									</div>
									<p className="text-muted-foreground">{j.body}</p>
									{j.insights && <p className="text-muted-foreground">Insights: {j.insights}</p>}
									{j.difficulties && <p className="text-muted-foreground">Difficulties: {j.difficulties}</p>}
								</div>
							))}
						</div>
					)}
				</section>
			</div>

			{/* Saved Templates & Scheduled Local Delivery */}
			<div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
				<section aria-label="Saved templates" className="flex flex-col gap-3 rounded-xl border border-border bg-card p-5">
					<h2 className="text-base font-semibold text-foreground">
						Saved templates ({overview.state.templates.length})
					</h2>
					{overview.state.templates.length === 0 ? (
						<p className="text-sm text-muted-foreground">
							No saved templates yet. Save your current configuration above to reuse it or attach it to a schedule.
						</p>
					) : (
						<ul className="flex flex-col gap-2">
							{overview.state.templates.map((tpl) => (
								<li key={tpl.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3">
									<div className="min-w-0">
										<div className="font-medium text-foreground">{tpl.name}</div>
										<div className="text-xs text-muted-foreground">
											{PERIOD_LABELS[tpl.periodPreset]} · {tpl.sections.length} sections · {REPORT_FORMAT_LABELS[tpl.format]}
										</div>
									</div>
									<div className="flex gap-2">
										<button
											type="button"
											onClick={() => applyTemplate(tpl)}
											className="inline-flex min-h-11 items-center rounded-md border border-border px-3 text-xs font-medium hover:bg-muted"
										>
											Load
										</button>
										<button
											type="button"
											onClick={() => void deleteTemplate(tpl.id)}
											className="inline-flex min-h-11 items-center rounded-md border border-border px-3 text-xs font-medium text-destructive hover:bg-destructive/10"
										>
											Delete
										</button>
									</div>
								</li>
							))}
						</ul>
					)}
				</section>

				<section aria-label="Scheduled local delivery" className="flex flex-col gap-4 rounded-xl border border-border bg-card p-5">
					<div className="flex flex-wrap items-center justify-between gap-2">
						<h2 className="text-base font-semibold text-foreground">
							Scheduled local delivery ({overview.state.schedules.length})
						</h2>
						<button
							type="button"
							disabled={runningSchedules || overview.state.schedules.length === 0}
							onClick={() => void runDueSchedulesNow()}
							className="inline-flex min-h-11 items-center rounded-md border border-border px-3 text-xs font-medium hover:bg-muted disabled:opacity-50"
						>
							{runningSchedules ? "Running…" : "Run due schedules now"}
						</button>
					</div>

					<form onSubmit={saveSchedule} className="flex flex-col gap-3 rounded-lg border border-border bg-muted/20 p-3">
						<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
							<label className="flex flex-col gap-1 text-xs text-muted-foreground">
								Template
								<select
									value={schedTemplateId || overview.state.templates[0]?.id || ""}
									onChange={(e) => setSchedTemplateId(e.target.value)}
									className="min-h-11 rounded-md border border-input bg-background px-2 text-sm text-foreground"
								>
									{overview.state.templates.length === 0 ? (
										<option value="">Save a template first</option>
									) : (
										overview.state.templates.map((t) => (
											<option key={t.id} value={t.id}>
												{t.name}
											</option>
										))
									)}
								</select>
							</label>
							<label className="flex flex-col gap-1 text-xs text-muted-foreground">
								Cadence
								<select
									value={schedCadence}
									onChange={(e) => setSchedCadence(e.target.value as ReportScheduleCadence)}
									className="min-h-11 rounded-md border border-input bg-background px-2 text-sm text-foreground"
								>
									{REPORT_SCHEDULE_CADENCES.map((c) => (
										<option key={c} value={c}>
											{REPORT_CADENCE_LABELS[c]}
										</option>
									))}
								</select>
							</label>
						</div>

						<div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
							<label className="flex flex-col gap-1 text-xs text-muted-foreground">
								Format
								<select
									value={schedFormat}
									onChange={(e) => setSchedFormat(e.target.value as ReportFormat)}
									className="min-h-11 rounded-md border border-input bg-background px-2 text-sm text-foreground"
								>
									{REPORT_FORMATS.map((f) => (
										<option key={f} value={f}>
											{REPORT_FORMAT_LABELS[f]}
										</option>
									))}
								</select>
							</label>
							<label className="flex flex-col gap-1 text-xs text-muted-foreground sm:col-span-2">
								Local destination folder (outside profile)
								<input
									type="text"
									value={schedFolder}
									onChange={(e) => setSchedFolder(e.target.value)}
									placeholder="e.g. C:\Users\You\Documents\LearnHarness-Reports"
									className="min-h-11 rounded-md border border-input bg-background px-3 text-sm text-foreground"
								/>
							</label>
						</div>

						<div className="flex flex-wrap items-center justify-between gap-2">
							<label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
								<input
									type="checkbox"
									checked={schedEnabled}
									onChange={(e) => setSchedEnabled(e.target.checked)}
									className="h-4 w-4"
								/>
								<span>Enabled</span>
							</label>
							<button
								type="submit"
								disabled={savingSchedule || overview.state.templates.length === 0}
								className="inline-flex min-h-11 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50"
							>
								{savingSchedule ? "Saving…" : "Add schedule"}
							</button>
						</div>
					</form>

					{overview.state.schedules.length > 0 && (
						<ul className="flex flex-col gap-2">
							{overview.state.schedules.map((sch) => (
								<li key={sch.id} className="flex flex-col gap-1.5 rounded-lg border border-border p-3 text-xs">
									<div className="flex flex-wrap items-center justify-between gap-2">
										<div className="font-medium text-foreground">
											{templatesById.get(sch.templateId)?.name ?? sch.templateId} ·{" "}
											{REPORT_CADENCE_LABELS[sch.cadence]} · {REPORT_FORMAT_LABELS[sch.format]}
										</div>
										<button
											type="button"
											onClick={() => void deleteSchedule(sch.id)}
											className="inline-flex min-h-11 items-center rounded-md border border-border px-3 text-xs font-medium text-destructive hover:bg-destructive/10"
										>
											Remove
										</button>
									</div>
									<div className="truncate text-muted-foreground">Folder: {sch.destinationFolder}</div>
									{sch.lastFileName && (
										<div className="text-muted-foreground">
											Last written: <strong className="text-foreground">{sch.lastFileName}</strong> ({sch.lastPeriodKey})
										</div>
									)}
									{sch.lastError && (
										<div className="rounded border border-destructive/40 bg-destructive/10 px-2 py-1 text-destructive">
											Delivery error: {sch.lastError}
										</div>
									)}
								</li>
							))}
						</ul>
					)}

					{overview.state.deliveryLog.length > 0 && (
						<div className="flex flex-col gap-1.5 border-t border-border pt-3">
							<h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
								Recent deliveries
							</h3>
							<ul className="flex flex-col gap-1 text-xs">
								{overview.state.deliveryLog.slice(0, 6).map((rec) => (
									<li key={rec.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-border/70 px-2.5 py-1.5">
										<span className={rec.status === "error" ? "text-destructive" : "text-foreground"}>
											{rec.status === "written"
												? `${rec.fileName ?? rec.periodKey} (${rec.periodKey})`
												: `Error (${rec.periodKey}): ${rec.error}`}
										</span>
										<span className="text-muted-foreground">{rec.at.slice(0, 16).replace("T", " ")}</span>
									</li>
								))}
							</ul>
						</div>
					)}
				</section>
			</div>
		</main>
	);
}
