"use client";

/**
 * M3 Study Plan Setup & Materials Panel (Student-friendly UI for the Guided Scope Architect).
 *
 * 1. Upload syllabus / lecture PDFs (per-page coverage inspection)
 * 2. Optional clarifying questions (1–2 quick rounds) → Create Study Plan with AI
 * 3. Always-available Manual Topic List builder (zero AI required!)
 * 4. Editable Scope Summary (included/excluded topics, allowed aids, exam date)
 */

import { useEffect, useRef, useState } from "react";
import { FileUpIcon, SparklesIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { uploadAttachmentFile } from "@/components/attachment-staging";
import type { GoalWithReadiness, LearningGoal } from "@/src/core";

export function ScopeArchitectPanel({
	goal,
	onUpdated,
}: {
	goal: LearningGoal;
	onUpdated: (next: GoalWithReadiness) => void;
}) {
	const fileInputRef = useRef<HTMLInputElement>(null);
	const [uploading, setUploading] = useState(false);
	const [busy, setBusy] = useState<string | null>(null);
	const [message, setMessage] = useState<string | null>(null);
	const [warnings, setWarnings] = useState<string[]>([]);
	const [extraContext, setExtraContext] = useState("");
	const [manualTopics, setManualTopics] = useState(goal.scopeContract.includedTopics.join("\n"));
	const [excludedText, setExcludedText] = useState(goal.scopeContract.excludedTopics.join("\n"));
	const [aidsText, setAidsText] = useState(goal.scopeContract.permittedAids.join(", "));
	const [examDateDraft, setExamDateDraft] = useState(goal.examDate ?? "");

	// Keep local draft editors synchronized whenever AI plan generation or server refresh updates the goal
	useEffect(() => {
		setManualTopics(goal.scopeContract.includedTopics.join("\n"));
		setExcludedText(goal.scopeContract.excludedTopics.join("\n"));
		setAidsText(goal.scopeContract.permittedAids.join(", "));
		setExamDateDraft(goal.examDate ?? "");
	}, [goal.id, goal.updatedAt, goal.scopeContract, goal.examDate]);

	// Draft answers for latest unanswered architect round
	const latestRound = goal.architectRounds.at(-1);
	const [answersDraft, setAnswersDraft] = useState<Record<string, { text?: string; selectedOptions?: string[] }>>({});

	async function handleFileUpload(files: FileList | null) {
		if (!files || files.length === 0) return;
		setUploading(true);
		setMessage(null);
		setWarnings([]);
		try {
			const addedNotes: string[] = [];
			const uploadedNames: string[] = [];
			for (const file of Array.from(files)) {
				const lower = file.name.toLowerCase();
				if (lower.endsWith(".txt") || lower.endsWith(".md") || file.type === "text/plain" || file.type === "text/markdown") {
					const text = (await file.text()).trim();
					if (text) {
						addedNotes.push(`--- ${file.name} ---\n${text.slice(0, 12_000)}`);
						uploadedNames.push(file.name);
					}
					continue;
				}
				const uploaded = await uploadAttachmentFile(file);
				const res = await fetch(`/api/goals/${encodeURIComponent(goal.id)}/architect`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ action: "attach_material", attachmentId: uploaded.id }),
				});
				if (!res.ok) {
					const errPayload = (await res.json().catch(() => ({}))) as { error?: string };
					throw new Error(errPayload.error ?? `Could not attach "${file.name}".`);
				}
				const data = (await res.json()) as GoalWithReadiness;
				onUpdated(data);
				uploadedNames.push(file.name);
			}
			if (addedNotes.length > 0) {
				setExtraContext((prev) => [prev.trim(), ...addedNotes].filter(Boolean).join("\n\n"));
			}
			if (uploadedNames.length > 0) {
				setMessage(
					addedNotes.length > 0
						? `Added ${uploadedNames.join(", ")} (text notes pasted into your study plan context below).`
						: `Added ${uploadedNames.join(", ")} and inspected its pages.`,
				);
			}
		} catch (err) {
			setMessage(err instanceof Error ? err.message : "Could not upload material.");
		} finally {
			setUploading(false);
			if (fileInputRef.current) fileInputRef.current.value = "";
		}
	}

	async function callArchitect(action: string, payload: Record<string, unknown> = {}) {
		setBusy(action);
		setMessage(null);
		setWarnings([]);
		try {
			const res = await fetch(`/api/goals/${encodeURIComponent(goal.id)}/architect`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ action, ...payload }),
			});
			const data = (await res.json().catch(() => ({}))) as GoalWithReadiness & {
				error?: string;
				rationale?: string;
				warnings?: string[];
			};
			if (!res.ok) {
				setMessage(
					data.error ?? "Configure a provider and model in Settings to use AI Study Plan Setup — or use the manual list below.",
				);
				return;
			}
			onUpdated({ goal: data.goal, readiness: data.readiness });
			if (Array.isArray(data.warnings) && data.warnings.length > 0) {
				setWarnings(data.warnings);
			}
			if (action === "generate_plan") setMessage("Study plan created! Switch to the Study Plan tab to view it.");
			else if (action === "generate_manual") setMessage("Study plan updated from your topic list.");
			else if (action === "ask_questions" && data.rationale) setMessage(data.rationale);
			else if (action === "submit_answers") setMessage("Answers saved. You can now create your study plan.");
		} finally {
			setBusy(null);
		}
	}

	async function saveScopeSummary() {
		setBusy("save_scope");
		setMessage(null);
		try {
			const includedTopics = manualTopics
				.split("\n")
				.map((s) => s.trim())
				.filter(Boolean);
			const excludedTopics = excludedText
				.split("\n")
				.map((s) => s.trim())
				.filter(Boolean);
			const permittedAids = aidsText
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean);

			const res = await fetch(`/api/goals/${encodeURIComponent(goal.id)}`, {
				method: "PUT",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					...(goal.kind === "exam" ? { examDate: examDateDraft || null } : {}),
					scopeContract: {
						...goal.scopeContract,
						includedTopics,
						excludedTopics,
						permittedAids,
					},
				}),
			});
			if (res.ok) {
				onUpdated((await res.json()) as GoalWithReadiness);
				setMessage("Scope settings saved.");
			}
		} finally {
			setBusy(null);
		}
	}

	return (
		<div className="space-y-6">
			{message && (
				<div role="status" className="rounded-lg border border-border bg-card px-4 py-2.5 text-sm text-foreground">
					{message}
				</div>
			)}

			{warnings.length > 0 && (
				<div role="status" className="rounded-lg border border-border bg-card px-4 py-2.5 text-xs text-muted-foreground space-y-1">
					<p className="font-medium text-foreground">Heads-up about uploaded materials:</p>
					<ul className="space-y-0.5">
						{warnings.map((w, i) => (
							<li key={i}>• {w}</li>
						))}
					</ul>
				</div>
			)}

			{/* Step 1: Upload Syllabus / Lecture Slides */}
			<section className="rounded-xl border border-border/70 bg-card p-5 space-y-3">
				<div className="flex flex-wrap items-center justify-between gap-3">
					<div>
						<h3 className="text-base font-medium">1. Upload Study Materials (Optional)</h3>
						<p className="text-xs text-muted-foreground">
							Add your syllabus, lecture PDFs, or past exam sheets. Each PDF page is checked individually.
						</p>
					</div>
					<div>
						<input
							ref={fileInputRef}
							type="file"
							multiple
							accept=".pdf,.txt,.md,image/*"
							onChange={(e) => void handleFileUpload(e.target.files)}
							className="hidden"
						/>
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={uploading}
							onClick={() => fileInputRef.current?.click()}
							className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1.5"
						>
							<FileUpIcon className="size-4" />
							<span>{uploading ? "Inspecting…" : "Upload PDF or Notes"}</span>
						</Button>
					</div>
				</div>

				{goal.materials.length > 0 && (
					<div className="space-y-2 pt-1">
						{goal.materials.map((mat) => (
							<div key={mat.attachmentId} className="rounded-lg border border-border/60 bg-background/60 p-3 text-xs space-y-1">
								<div className="flex flex-wrap items-center justify-between gap-2">
									<span className="font-medium text-foreground">{mat.filename}</span>
									<span className="text-muted-foreground">
										{mat.pageCount} page{mat.pageCount === 1 ? "" : "s"} · {mat.textPages} text
										{mat.scannedPages > 0 ? ` · ${mat.scannedPages} scanned` : ""}
										{mat.annotatedPages > 0 ? ` · ${mat.annotatedPages} handwritten` : ""}
									</span>
								</div>
								{mat.warnings.length > 0 && (
									<details className="text-muted-foreground">
										<summary className="cursor-pointer hover:text-foreground">
											Show inspection notes ({mat.warnings.length})
										</summary>
										<ul className="mt-1 space-y-0.5">
											{mat.warnings.map((w, i) => (
												<li key={i}>• {w}</li>
											))}
										</ul>
									</details>
								)}
							</div>
						))}
					</div>
				)}
			</section>

			{/* Step 2: Guided AI Study Plan Setup */}
			<section className="rounded-xl border border-border/70 bg-card p-5 space-y-4">
				<div>
					<h3 className="text-base font-medium">2. Build Your Study Plan with AI</h3>
					<p className="text-xs text-muted-foreground">
						Optionally answer a couple of quick questions so the study plan matches your real exam requirements.
					</p>
				</div>

				<textarea
					rows={2}
					value={extraContext}
					onChange={(e) => setExtraContext(e.target.value)}
					placeholder="Optional notes: e.g. 'Chapters 1–5 only, proofs matter, formula sheet allowed'"
					className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
				/>

				<div className="flex flex-wrap items-center gap-2">
					<Button
						type="button"
						size="sm"
						variant="outline"
						disabled={busy !== null}
						onClick={() => void callArchitect("ask_questions", { extraContext })}
						className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11"
					>
						{busy === "ask_questions" ? "Thinking…" : "Ask Clarifying Questions"}
					</Button>
					<Button
						type="button"
						size="sm"
						disabled={busy !== null}
						onClick={() => void callArchitect("generate_plan", { extraContext })}
						className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11 gap-1.5"
					>
						<SparklesIcon className="size-3.5" />
						<span>{busy === "generate_plan" ? "Creating Study Plan…" : "Create Study Plan"}</span>
					</Button>
				</div>

				{latestRound && !latestRound.answeredAt && (
					<div className="space-y-3 rounded-lg border border-border bg-background/70 p-4">
						<p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">
							Quick Scope Questions (Round {latestRound.round})
						</p>
						{latestRound.questions.map((q) => {
							const draft = answersDraft[q.id] ?? { text: q.answerText ?? "", selectedOptions: q.selectedOptions ?? [] };
							return (
								<div key={q.id} className="space-y-1.5">
									<p className="text-sm font-medium text-foreground">{q.prompt}</p>
									{q.options && q.options.length > 0 && (
										<div className="flex flex-wrap gap-1.5">
											{q.options.map((opt) => {
												const picked = draft.selectedOptions?.includes(opt) ?? false;
												return (
													<button
														key={opt}
														type="button"
														onClick={() => {
															const nextOpts = q.multiSelect
																? picked
																	? (draft.selectedOptions ?? []).filter((o) => o !== opt)
																	: [...(draft.selectedOptions ?? []), opt]
																: [opt];
															setAnswersDraft((prev) => ({
																...prev,
																[q.id]: { ...draft, selectedOptions: nextOpts },
															}));
														}}
														className={`rounded-full border px-2.5 py-1 text-xs transition-colors ${
															picked
																? "border-foreground bg-accent text-foreground"
																: "border-border text-muted-foreground hover:text-foreground"
														}`}
													>
														{opt}
													</button>
												);
											})}
										</div>
									)}
									{q.allowFreeText !== false && (
										<input
											type="text"
											value={draft.text ?? ""}
											onChange={(e) =>
												setAnswersDraft((prev) => ({
													...prev,
													[q.id]: { ...draft, text: e.target.value },
												}))
											}
											placeholder="Your answer…"
											className="w-full rounded-md border border-border bg-card px-2.5 py-1.5 text-xs text-foreground"
										/>
									)}
								</div>
							);
						})}
						<Button
							type="button"
							size="sm"
							disabled={busy !== null}
							onClick={() =>
								void callArchitect("submit_answers", {
									round: latestRound.round,
									answers: answersDraft,
								})
							}
						>
							{busy === "submit_answers" ? "Saving…" : "Save Answers"}
						</Button>
					</div>
				)}
			</section>

			{/* Step 3: Manual Topics & Editable Scope Contract */}
			<section className="rounded-xl border border-border/70 bg-card p-5 space-y-4">
				<div>
					<h3 className="text-base font-medium">3. Topics &amp; Exam Rules</h3>
					<p className="text-xs text-muted-foreground">
						Edit your included topics, excluded topics, and allowed exam aids directly at any time.
					</p>
				</div>

				<div className="grid grid-cols-1 gap-4 md:grid-cols-2">
					<label className="space-y-1 text-xs">
						<span className="text-muted-foreground">Included Topics (one per line)</span>
						<textarea
							rows={5}
							value={manualTopics}
							onChange={(e) => setManualTopics(e.target.value)}
							placeholder={"Limits & Continuity\nChain Rule\nIntegration by Parts"}
							className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
						/>
					</label>
					<div className="space-y-3">
						<label className="block space-y-1 text-xs">
							<span className="text-muted-foreground">Excluded Topics (one per line)</span>
							<textarea
								rows={2}
								value={excludedText}
								onChange={(e) => setExcludedText(e.target.value)}
								placeholder="Topics NOT on the exam…"
								className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
							/>
						</label>
						<label className="block space-y-1 text-xs">
							<span className="text-muted-foreground">Allowed Aids (comma-separated)</span>
							<input
								type="text"
								value={aidsText}
								onChange={(e) => setAidsText(e.target.value)}
								placeholder="e.g. Non-programmable calculator, 1-page formula sheet"
								className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
							/>
						</label>
						{goal.kind === "exam" && (
							<label className="block space-y-1 text-xs">
								<span className="text-muted-foreground">Exam Date</span>
								<input
									type="date"
									value={examDateDraft}
									onChange={(e) => setExamDateDraft(e.target.value)}
									className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground"
								/>
							</label>
						)}
					</div>
				</div>

				<div className="flex flex-wrap gap-2">
					<Button
						type="button"
						size="sm"
						disabled={busy !== null}
						onClick={() =>
							void callArchitect("generate_manual", {
								topics: manualTopics
									.split("\n")
									.map((s) => s.trim())
									.filter(Boolean),
								excludedTopics: excludedText
									.split("\n")
									.map((s) => s.trim())
									.filter(Boolean),
								permittedAids: aidsText
									.split(",")
									.map((s) => s.trim())
									.filter(Boolean),
							})
						}
						className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11"
					>
						{busy === "generate_manual" ? "Updating…" : "Build Study Plan from List"}
					</Button>
					<Button
						type="button"
						size="sm"
						variant="outline"
						disabled={busy !== null}
						onClick={() => void saveScopeSummary()}
						className="min-h-11 lg:min-h-0 [@media(pointer:coarse)]:min-h-11"
					>
						{busy === "save_scope" ? "Saving…" : "Save Rules Only"}
					</Button>
				</div>
			</section>
		</div>
	);
}
