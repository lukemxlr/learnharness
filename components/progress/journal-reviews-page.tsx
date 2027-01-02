"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
	BoldIcon,
	BookOpenTextIcon,
	DownloadIcon,
	FileTextIcon,
	Heading2Icon,
	ImageIcon,
	ListIcon,
	LockIcon,
	PenToolIcon,
	PlusIcon,
	SearchIcon,
	Trash2Icon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ExamMaterialPicker } from "@/components/library/exam-material-picker";
import { uploadAttachmentFile } from "@/components/attachment-staging";
import { HandwritingPad } from "@/components/progress/handwriting-pad";
import {
	filterJournalForSearch,
	JOURNAL_REFLECTION_PROMPTS,
	randomUuid,
	type JournalAttachment,
	type JournalEntry,
	type JournalReviewsOverview,
	type LibraryRef,
} from "@/src/core";

const INPUT_CLASS =
	"min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring";

export function JournalReviewsPage({
	initial,
	initialReviewId,
}: {
	initial: JournalReviewsOverview;
	initialReviewId?: string;
}) {
	const [overview, setOverview] = useState<JournalReviewsOverview>(initial);
	const [activeTab, setActiveTab] = useState<"reviews" | "journal">(
		initialReviewId || initial.reviews.length > 0 ? "reviews" : "journal",
	);
	const [selectedReviewId, setSelectedReviewId] = useState<string>(
		initialReviewId && initial.reviews.some((r) => r.id === initialReviewId)
			? initialReviewId
			: (initial.reviews[0]?.id ?? ""),
	);
	const [compareReviewId, setCompareReviewId] = useState<string>(initial.reviews[1]?.id ?? "");
	const markedReadRef = useRef<Set<string>>(new Set());

	// Journal search & editor state
	const [query, setQuery] = useState("");
	const [editorOpen, setEditorOpen] = useState(false);
	const [editingId, setEditingId] = useState<string | null>(null);
	const [date, setDate] = useState(initial.today);
	const [title, setTitle] = useState("");
	const [body, setBody] = useState("");
	const [subject, setSubject] = useState("");
	const [goalId, setGoalId] = useState("");
	const [linkedChatIds, setLinkedChatIds] = useState<string[]>([]);
	const [insights, setInsights] = useState("");
	const [difficulties, setDifficulties] = useState("");
	const [concentration, setConcentration] = useState("");
	const [motivation, setMotivation] = useState("");
	const [nextGoals, setNextGoals] = useState("");
	const [reflectionMap, setReflectionMap] = useState<Record<string, string>>({});
	const [attachments, setAttachments] = useState<JournalAttachment[]>([]);
	const [libraryRefs, setLibraryRefs] = useState<LibraryRef[]>([]);
	const [showHandwriting, setShowHandwriting] = useState(false);
	const [uploading, setUploading] = useState(false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const [notice, setNotice] = useState("");
	const bodyRef = useRef<HTMLTextAreaElement>(null);

	const mutate = useCallback(async (payload: Record<string, unknown>, successMsg?: string) => {
		setBusy(true);
		setError("");
		if (successMsg) setNotice("");
		try {
			const res = await fetch("/api/progress/journal", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload),
			});
			const data = (await res.json().catch(() => ({}))) as JournalReviewsOverview & { error?: string };
			if (!res.ok) throw new Error(data.error || "Could not update journal.");
			setOverview(data);
			if (successMsg) setNotice(successMsg);
			return data;
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not update journal.");
			return null;
		} finally {
			setBusy(false);
		}
	}, []);

	// Automatically mark selected unread review as read when viewed on the Reviews tab so Today notice clears
	useEffect(() => {
		if (activeTab !== "reviews" || !selectedReviewId) return;
		const rev = overview.reviews.find((r) => r.id === selectedReviewId);
		if (!rev || rev.readAt || markedReadRef.current.has(rev.id)) return;
		markedReadRef.current.add(rev.id);
		void mutate({ action: "mark_review_read", reviewId: rev.id });
	}, [activeTab, selectedReviewId, overview.reviews, mutate]);

	function openNewEntry() {
		setEditingId(null);
		setDate(overview.today);
		setTitle("");
		setBody("");
		setSubject("");
		setGoalId("");
		setLinkedChatIds([]);
		setInsights("");
		setDifficulties("");
		setConcentration("");
		setMotivation("");
		setNextGoals("");
		setReflectionMap({});
		setAttachments([]);
		setLibraryRefs([]);
		setShowHandwriting(false);
		setError("");
		setNotice("");
		setEditorOpen(true);
		setActiveTab("journal");
	}

	function openEditEntry(entry: JournalEntry) {
		setEditingId(entry.id);
		setDate(entry.date);
		setTitle(entry.title ?? "");
		setBody(entry.body);
		setSubject(entry.subject ?? "");
		setGoalId(entry.goalId ?? "");
		setLinkedChatIds(entry.linkedChatIds);
		setInsights(entry.insights ?? "");
		setDifficulties(entry.difficulties ?? "");
		setConcentration(entry.concentration ? String(entry.concentration) : "");
		setMotivation(entry.motivation ? String(entry.motivation) : "");
		setNextGoals(entry.nextGoals ?? "");
		setReflectionMap(
			Object.fromEntries(entry.reflectionAnswers.map((r) => [r.prompt, r.answer])),
		);
		setAttachments(entry.attachments);
		setLibraryRefs(
			entry.attachments
				.filter((a) => a.kind === "document" && a.libraryId)
				.map((a) => ({ kind: "file" as const, id: a.libraryId!, labelSnapshot: a.label })),
		);
		setShowHandwriting(false);
		setError("");
		setNotice("");
		setEditorOpen(true);
		setActiveTab("journal");
	}

	function insertFormat(prefix: string, suffix = "") {
		const el = bodyRef.current;
		if (!el) {
			setBody((prev) => `${prev}${prev ? "\n" : ""}${prefix}${suffix}`);
			return;
		}
		const start = el.selectionStart ?? body.length;
		const end = el.selectionEnd ?? body.length;
		const selected = body.slice(start, end) || "text";
		const next = `${body.slice(0, start)}${prefix}${selected}${suffix}${body.slice(end)}`;
		setBody(next);
		requestAnimationFrame(() => {
			el.focus();
			el.setSelectionRange(start + prefix.length, start + prefix.length + selected.length);
		});
	}

	function syncLibraryRefs(nextRefs: LibraryRef[]) {
		setLibraryRefs(nextRefs);
		setAttachments((prev) => {
			const nonDocs = prev.filter((a) => a.kind !== "document" || !a.libraryId);
			const existingByLib = new Map(prev.filter((a) => a.libraryId).map((a) => [a.libraryId!, a]));
			const docAtts: JournalAttachment[] = nextRefs.map((ref) => {
				const existing = existingByLib.get(ref.id);
				return (
					existing ?? {
						id: `att_${randomUuid().replace(/-/g, "").slice(0, 10)}`,
						kind: "document",
						label: ref.labelSnapshot || ref.id,
						libraryId: ref.id,
						shared: false,
					}
				);
			});
			return [...nonDocs, ...docAtts];
		});
	}

	async function handleImageUpload(file: File | undefined) {
		if (!file) return;
		setUploading(true);
		setError("");
		try {
			const uploaded = await uploadAttachmentFile(file);
			setAttachments((prev) => [
				...prev,
				{
					id: `att_${randomUuid().replace(/-/g, "").slice(0, 10)}`,
					kind: "image",
					label: file.name || "image.png",
					attachmentId: uploaded.id,
					mimeType: file.type || "image/png",
					shared: false,
				},
			]);
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not upload image.");
		} finally {
			setUploading(false);
		}
	}

	async function saveEntry() {
		if (!body.trim()) {
			setError("Write a short note before saving.");
			return;
		}
		const reflectionAnswers = JOURNAL_REFLECTION_PROMPTS.map((prompt) => ({
			prompt,
			answer: (reflectionMap[prompt] ?? "").trim(),
		})).filter((r) => r.answer.length > 0);

		const entryPayload: Record<string, unknown> = {
			...(editingId ? { id: editingId } : {}),
			date,
			body: body.trim(),
			...(title.trim() ? { title: title.trim() } : {}),
			...(subject.trim() ? { subject: subject.trim() } : {}),
			...(goalId ? { goalId } : {}),
			linkedChatIds,
			...(insights.trim() ? { insights: insights.trim() } : {}),
			...(difficulties.trim() ? { difficulties: difficulties.trim() } : {}),
			...(concentration ? { concentration: Number(concentration) } : {}),
			...(motivation ? { motivation: Number(motivation) } : {}),
			...(nextGoals.trim() ? { nextGoals: nextGoals.trim() } : {}),
			reflectionAnswers,
			attachments: attachments.map(({ id, kind, label, attachmentId, libraryId, mimeType }) => ({
				id,
				kind,
				label,
				...(attachmentId ? { attachmentId } : {}),
				...(libraryId ? { libraryId } : {}),
				...(mimeType ? { mimeType } : {}),
			})),
		};

		const updated = await mutate(
			{ action: "save_entry", entry: entryPayload },
			editingId ? "Journal entry updated." : "Private journal entry saved.",
		);
		if (updated) {
			setEditorOpen(false);
			setEditingId(null);
		}
	}

	const filteredEntries = useMemo(
		() => filterJournalForSearch(overview.entries, query, "private_owner"),
		[overview.entries, query],
	);

	const selectedReview =
		overview.reviews.find((r) => r.id === selectedReviewId) ?? overview.reviews[0] ?? null;
	const comparedReview =
		overview.reviews.find((r) => r.id === compareReviewId && r.id !== selectedReview?.id) ?? null;

	return (
		<div data-testid="journal-reviews-page" className="space-y-5">
			<div className="flex flex-wrap items-center justify-between gap-3">
				<div role="tablist" aria-label="Reviews and learning journal" className="flex flex-wrap gap-2">
					<Button
						type="button"
						role="tab"
						aria-selected={activeTab === "reviews"}
						variant={activeTab === "reviews" ? "default" : "outline"}
						size="sm"
						data-testid="tab-period-reviews"
						onClick={() => setActiveTab("reviews")}
						className="min-h-11 gap-1.5"
					>
						<BookOpenTextIcon className="size-4" aria-hidden="true" />
						<span>Reviews ({overview.reviews.length})</span>
					</Button>
					<Button
						type="button"
						role="tab"
						aria-selected={activeTab === "journal"}
						variant={activeTab === "journal" ? "default" : "outline"}
						size="sm"
						data-testid="tab-learning-journal"
						onClick={() => setActiveTab("journal")}
						className="min-h-11 gap-1.5"
					>
						<LockIcon className="size-4" aria-hidden="true" />
						<span>Private journal ({overview.entries.length})</span>
					</Button>
				</div>

				<div className="flex flex-wrap items-center gap-2">
					<Button
						type="button"
						size="sm"
						variant="outline"
						data-testid="journal-new-entry-btn"
						onClick={openNewEntry}
						className="min-h-11 gap-1.5"
					>
						<PlusIcon className="size-4" aria-hidden="true" />
						<span>New journal entry</span>
					</Button>
					<Button asChild size="sm" variant="ghost" className="min-h-11 gap-1.5">
						<a href="/api/progress/journal?format=markdown" download>
							<DownloadIcon className="size-4" aria-hidden="true" />
							<span>Export shared (MD)</span>
						</a>
					</Button>
				</div>
			</div>

			{error && (
				<p role="alert" className="rounded-xl border border-destructive/40 bg-card px-4 py-2.5 text-sm text-destructive">
					{error}
				</p>
			)}
			{notice && (
				<p role="status" className="text-sm text-foreground">
					{notice}
				</p>
			)}

			{activeTab === "reviews" && (
				<section data-testid="period-reviews-panel" className="space-y-4">
					{overview.reviews.length === 0 ? (
						<div className="rounded-xl border border-border bg-card/60 p-6 text-sm text-muted-foreground">
							Your first weekly or monthly review will be generated automatically once a study week or month
							completes. Meanwhile, you can keep private reflections in the Journal tab at any time — even without AI.
						</div>
					) : (
						<>
							<div className="flex flex-wrap items-end gap-3">
								<label className="min-w-60 flex-1 space-y-1 text-xs">
									<span className="font-medium text-muted-foreground">Review period</span>
									<select
										data-testid="review-period-select"
										className={INPUT_CLASS}
										value={selectedReview?.id ?? ""}
										onChange={(e) => setSelectedReviewId(e.target.value)}
									>
										{overview.reviews.map((r) => (
											<option key={r.id} value={r.id}>
												{r.label}
											</option>
										))}
									</select>
								</label>
								{overview.reviews.length > 1 && (
									<label className="min-w-60 flex-1 space-y-1 text-xs">
										<span className="font-medium text-muted-foreground">Compare with</span>
										<select
											data-testid="review-compare-select"
											className={INPUT_CLASS}
											value={compareReviewId}
											onChange={(e) => setCompareReviewId(e.target.value)}
										>
											<option value="">No comparison</option>
											{overview.reviews
												.filter((r) => r.id !== selectedReview?.id)
												.map((r) => (
													<option key={r.id} value={r.id}>
														{r.label}
													</option>
												))}
										</select>
									</label>
								)}
							</div>

							{selectedReview && (
								<article
									data-testid="selected-period-review"
									className="space-y-4 rounded-xl border border-border bg-card/70 p-5"
								>
									<div className="space-y-1">
										<h2 className="text-lg font-semibold text-foreground">{selectedReview.label}</h2>
										<p className="text-xs text-muted-foreground">
											Generated from actual study activity and verified proofs · works offline without AI
										</p>
									</div>

									<div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
										<div className="rounded-lg border border-border/70 bg-background/70 p-3">
											<p className="text-xs text-muted-foreground">Study time</p>
											<p className="text-lg font-semibold">{selectedReview.metrics.totalMinutes} min</p>
											<p className="text-[11px] text-muted-foreground">
												Prev: {selectedReview.metrics.prevTotalMinutes} min
											</p>
										</div>
										<div className="rounded-lg border border-border/70 bg-background/70 p-3">
											<p className="text-xs text-muted-foreground">Active days</p>
											<p className="text-lg font-semibold">{selectedReview.metrics.activeDays}</p>
											<p className="text-[11px] text-muted-foreground">
												Prev: {selectedReview.metrics.prevActiveDays}
											</p>
										</div>
										<div className="rounded-lg border border-border/70 bg-background/70 p-3">
											<p className="text-xs text-muted-foreground">Independent successes</p>
											<p className="text-lg font-semibold">{selectedReview.metrics.independentProofCount}</p>
										</div>
										<div className="rounded-lg border border-border/70 bg-background/70 p-3">
											<p className="text-xs text-muted-foreground">Confirmed progress</p>
											<p className="text-lg font-semibold">{selectedReview.metrics.confirmedProgressCount}</p>
										</div>
									</div>

									{comparedReview && (
										<div
											data-testid="period-review-comparison"
											className="rounded-lg border border-border bg-accent/30 p-3 text-xs space-y-1"
										>
											<p className="font-semibold text-foreground">
												Comparison with {comparedReview.label}
											</p>
											<p className="text-muted-foreground">
												Time: {selectedReview.metrics.totalMinutes} min vs. {comparedReview.metrics.totalMinutes}{" "}
												min · Active days: {selectedReview.metrics.activeDays} vs.{" "}
												{comparedReview.metrics.activeDays} · Independent proofs:{" "}
												{selectedReview.metrics.independentProofCount} vs.{" "}
												{comparedReview.metrics.independentProofCount}
											</p>
										</div>
									)}

									<div className="grid grid-cols-1 gap-4 md:grid-cols-3 text-xs">
										<div className="space-y-1.5">
											<h3 className="font-semibold text-foreground">What now works independently</h3>
											{selectedReview.independentSuccesses.length === 0 ? (
												<p className="text-muted-foreground">No independent proofs logged in this period.</p>
											) : (
												<ul className="space-y-1">
													{selectedReview.independentSuccesses.slice(0, 8).map((item) => (
														<li key={item.id}>
															{item.subject} · {item.topic} ({item.at.slice(0, 10)})
														</li>
													))}
												</ul>
											)}
										</div>
										<div className="space-y-1.5">
											<h3 className="font-semibold text-foreground">Confirmed on later review</h3>
											{selectedReview.confirmedProgress.length === 0 ? (
												<p className="text-muted-foreground">No later confirmations in this period.</p>
											) : (
												<ul className="space-y-1">
													{selectedReview.confirmedProgress.slice(0, 8).map((item) => (
														<li key={item.id}>
															{item.subject} · {item.topic} ({item.at.slice(0, 10)})
														</li>
													))}
												</ul>
											)}
										</div>
										<div className="space-y-1.5">
											<h3 className="font-semibold text-foreground">Still needs practice</h3>
											{selectedReview.stillNeedsPractice.length === 0 ? (
												<p className="text-muted-foreground">No open areas flagged right now.</p>
											) : (
												<ul className="space-y-1">
													{selectedReview.stillNeedsPractice.slice(0, 8).map((item) => (
														<li key={item.id}>
															<span className="font-medium">{item.subject} · {item.title}:</span> {item.reason}
														</li>
													))}
												</ul>
											)}
										</div>
									</div>

									<div data-testid="review-shared-reflections" className="space-y-2 border-t border-border/60 pt-3">
										<h3 className="text-sm font-semibold text-foreground">Shared journal reflections</h3>
										{selectedReview.sharedReflections.length === 0 ? (
											<p className="text-xs text-muted-foreground">
												No journal entries are shared with this review. Entries and attachments stay private until
												you explicitly share them.
											</p>
										) : (
											<ul className="space-y-2 text-xs">
												{selectedReview.sharedReflections.map((ref) => (
													<li
														key={ref.entryId}
														className="rounded-lg border border-border/60 bg-background/70 p-3 space-y-1"
													>
														<p className="font-medium text-foreground">
															{ref.date}
															{ref.title ? ` · ${ref.title}` : ""}
															{ref.subject ? ` (${ref.subject})` : ""}
														</p>
														<p className="text-muted-foreground whitespace-pre-wrap">{ref.excerpt}</p>
														{ref.sharedAttachments.length > 0 && (
															<p className="text-[11px] text-muted-foreground">
																Shared attachments: {ref.sharedAttachments.map((a) => a.label).join(", ")}
															</p>
														)}
													</li>
												))}
											</ul>
										)}
									</div>
								</article>
							)}
						</>
					)}
				</section>
			)}

			{activeTab === "journal" && (
				<section data-testid="learning-journal-panel" className="space-y-4">
					<p className="text-xs text-muted-foreground">
						New entries and all attachments are <strong>strictly private by default</strong>. You can share text
						separately for reviews or the tutor, while attachments stay private unless individually opted in. Works
						completely without AI.
					</p>

					{editorOpen && (
						<div
							data-testid="journal-entry-editor"
							className="space-y-3 rounded-xl border border-border bg-card/80 p-4 text-xs"
						>
							<div className="flex flex-wrap items-center justify-between gap-2">
								<h2 className="text-sm font-semibold text-foreground">
									{editingId ? "Edit journal entry" : "New private journal entry"}
								</h2>
								<div className="flex items-center gap-1">
									<Button
										type="button"
										size="xs"
										variant="ghost"
										aria-label="Insert heading"
										onClick={() => insertFormat("## ")}
										className="min-h-11 min-w-11"
									>
										<Heading2Icon className="size-4" aria-hidden="true" />
									</Button>
									<Button
										type="button"
										size="xs"
										variant="ghost"
										aria-label="Insert list item"
										onClick={() => insertFormat("- ")}
										className="min-h-11 min-w-11"
									>
										<ListIcon className="size-4" aria-hidden="true" />
									</Button>
									<Button
										type="button"
										size="xs"
										variant="ghost"
										aria-label="Bold text"
										onClick={() => insertFormat("**", "**")}
										className="min-h-11 min-w-11"
									>
										<BoldIcon className="size-4" aria-hidden="true" />
									</Button>
								</div>
							</div>

							<div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
								<label className="space-y-1">
									<span className="font-medium">Date</span>
									<input
										type="date"
										data-testid="journal-date-input"
										className={INPUT_CLASS}
										value={date}
										onChange={(e) => setDate(e.target.value)}
									/>
								</label>
								<label className="space-y-1 sm:col-span-2">
									<span className="font-medium">Title (optional)</span>
									<input
										type="text"
										maxLength={120}
										data-testid="journal-title-input"
										className={INPUT_CLASS}
										placeholder="e.g., Kinematics breakthroughs"
										value={title}
										onChange={(e) => setTitle(e.target.value)}
									/>
								</label>
							</div>

							<label className="block space-y-1">
								<span className="font-medium">Reflection / free text</span>
								<textarea
									ref={bodyRef}
									rows={5}
									maxLength={30000}
									data-testid="journal-body-input"
									className="w-full rounded-lg border border-border bg-background p-3 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring"
									placeholder="Write freely — headings (##), bullet lists (-), and **bold** are supported."
									value={body}
									onChange={(e) => setBody(e.target.value)}
								/>
							</label>

							<details className="rounded-lg border border-border/70 p-3">
								<summary className="cursor-pointer py-1 font-medium">
									Optional details (subject, goal, insights, concentration, reflection prompts, linked sessions)
								</summary>
								<div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
									<label className="space-y-1">
										<span className="font-medium">Subject</span>
										<input
											type="text"
											maxLength={120}
											data-testid="journal-subject-input"
											className={INPUT_CLASS}
											placeholder="e.g., Physics"
											value={subject}
											onChange={(e) => setSubject(e.target.value)}
										/>
									</label>
									<label className="space-y-1">
										<span className="font-medium">Learning goal</span>
										<select
											className={INPUT_CLASS}
											value={goalId}
											onChange={(e) => setGoalId(e.target.value)}
										>
											<option value="">None</option>
											{overview.availableGoals.map((g) => (
												<option key={g.id} value={g.id}>
													{g.title} ({g.subject})
												</option>
											))}
										</select>
									</label>
									<label className="space-y-1">
										<span className="font-medium">Key insights</span>
										<input
											type="text"
											maxLength={4000}
											className={INPUT_CLASS}
											value={insights}
											onChange={(e) => setInsights(e.target.value)}
										/>
									</label>
									<label className="space-y-1">
										<span className="font-medium">Difficulties</span>
										<input
											type="text"
											maxLength={4000}
											className={INPUT_CLASS}
											value={difficulties}
											onChange={(e) => setDifficulties(e.target.value)}
										/>
									</label>
									<label className="space-y-1">
										<span className="font-medium">Concentration (1–5)</span>
										<select
											className={INPUT_CLASS}
											value={concentration}
											onChange={(e) => setConcentration(e.target.value)}
										>
											<option value="">Not rated</option>
											{[1, 2, 3, 4, 5].map((n) => (
												<option key={n} value={n}>
													{n} / 5
												</option>
											))}
										</select>
									</label>
									<label className="space-y-1">
										<span className="font-medium">Motivation (1–5)</span>
										<select
											className={INPUT_CLASS}
											value={motivation}
											onChange={(e) => setMotivation(e.target.value)}
										>
											<option value="">Not rated</option>
											{[1, 2, 3, 4, 5].map((n) => (
												<option key={n} value={n}>
													{n} / 5
												</option>
											))}
										</select>
									</label>
									<label className="space-y-1 sm:col-span-2">
										<span className="font-medium">Next goals</span>
										<input
											type="text"
											maxLength={4000}
											className={INPUT_CLASS}
											value={nextGoals}
											onChange={(e) => setNextGoals(e.target.value)}
										/>
									</label>
									{JOURNAL_REFLECTION_PROMPTS.map((prompt) => (
										<label key={prompt} className="space-y-1 sm:col-span-2">
											<span className="font-medium">{prompt}</span>
											<input
												type="text"
												maxLength={4000}
												className={INPUT_CLASS}
												value={reflectionMap[prompt] ?? ""}
												onChange={(e) => setReflectionMap((prev) => ({ ...prev, [prompt]: e.target.value }))}
											/>
										</label>
									))}
									{overview.availableChats.length > 0 && (
										<div className="space-y-1 sm:col-span-2">
											<span className="font-medium">Link recent sessions</span>
											<div className="flex flex-wrap gap-2">
												{overview.availableChats.slice(0, 8).map((c) => {
													const checked = linkedChatIds.includes(c.id);
													return (
														<label
															key={c.id}
															className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-border px-2.5"
														>
															<input
																type="checkbox"
																checked={checked}
																onChange={(e) =>
																	setLinkedChatIds((prev) =>
																		e.target.checked ? [...prev, c.id] : prev.filter((id) => id !== c.id),
																	)
																}
															/>
															<span className="truncate max-w-44">{c.title}</span>
														</label>
													);
												})}
											</div>
										</div>
									)}
								</div>
							</details>

							<div className="space-y-2 rounded-lg border border-border/70 p-3">
								<p className="font-medium">Attachments (always private by default)</p>
								<div className="flex flex-wrap items-center gap-2">
									<label className="inline-flex min-h-11 cursor-pointer items-center gap-1.5 rounded-lg border border-border px-3 text-xs font-medium hover:bg-accent">
										<ImageIcon className="size-3.5" aria-hidden="true" />
										<span>{uploading ? "Uploading…" : "Upload image"}</span>
										<input
											type="file"
											accept="image/*"
											disabled={uploading || busy}
											data-testid="journal-image-upload"
											className="sr-only"
											onChange={(e) => {
												void handleImageUpload(e.target.files?.[0]);
												e.currentTarget.value = "";
											}}
										/>
									</label>
									<Button
										type="button"
										size="sm"
										variant="outline"
										disabled={busy}
										data-testid="journal-handwriting-toggle"
										onClick={() => setShowHandwriting((v) => !v)}
										className="min-h-11 gap-1.5 text-xs"
									>
										<PenToolIcon className="size-3.5" aria-hidden="true" />
										<span>{showHandwriting ? "Close sketch pad" : "Handwritten note"}</span>
									</Button>
								</div>

								{showHandwriting && (
									<HandwritingPad
										disabled={busy}
										onSaved={(saved) => {
											setAttachments((prev) => [
												...prev,
												{
													id: `att_${randomUuid().replace(/-/g, "").slice(0, 10)}`,
													kind: "handwriting",
													label: saved.label,
													attachmentId: saved.attachmentId,
													mimeType: saved.mimeType,
													shared: false,
												},
											]);
											setShowHandwriting(false);
										}}
										onCancel={() => setShowHandwriting(false)}
									/>
								)}

								<ExamMaterialPicker
									errorNote
									refs={libraryRefs}
									setRefs={syncLibraryRefs}
									disabled={uploading || busy}
									attachments={[]}
									setAttachments={() => {}}
									onUploading={setUploading}
								/>

								{attachments.length > 0 && (
									<ul className="space-y-1.5 pt-1">
										{attachments.map((att) => (
											<li
												key={att.id}
												className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-background px-3 py-1.5"
											>
												<span className="inline-flex items-center gap-1.5">
													<FileTextIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
													<span>{att.label}</span>
													<span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
														{att.shared ? "Shared with text" : "Private"}
													</span>
												</span>
												<Button
													type="button"
													size="xs"
													variant="ghost"
													onClick={() => {
														setAttachments((prev) => prev.filter((a) => a.id !== att.id));
														if (att.libraryId) {
															setLibraryRefs((prev) => prev.filter((r) => r.id !== att.libraryId));
														}
													}}
													className="min-h-11 text-xs text-muted-foreground hover:text-destructive"
												>
													Remove
												</Button>
											</li>
										))}
									</ul>
								)}
							</div>

							<div className="flex flex-wrap gap-2">
								<Button
									type="button"
									size="sm"
									disabled={busy || uploading}
									data-testid="journal-save-btn"
									onClick={() => void saveEntry()}
									className="min-h-11"
								>
									{busy ? "Saving…" : editingId ? "Save changes" : "Save private entry"}
								</Button>
								<Button
									type="button"
									size="sm"
									variant="ghost"
									disabled={busy}
									onClick={() => setEditorOpen(false)}
									className="min-h-11"
								>
									Cancel
								</Button>
							</div>
						</div>
					)}

					<div className="relative">
						<SearchIcon
							className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
							aria-hidden="true"
						/>
						<input
							type="search"
							aria-label="Search private journal"
							data-testid="journal-search-input"
							placeholder="Search your journal locally…"
							className={`${INPUT_CLASS} pl-9`}
							value={query}
							onChange={(e) => setQuery(e.target.value)}
						/>
					</div>

					{filteredEntries.length === 0 ? (
						<p className="rounded-xl border border-border bg-card/50 p-6 text-sm text-muted-foreground">
							{overview.entries.length === 0
								? "No journal entries yet. Create a private reflection above whenever you like."
								: "No journal entries match your search."}
						</p>
					) : (
						<div className="space-y-3">
							{filteredEntries.map((entry) => {
								const textShared = entry.sharing.shareTextWithReviews || entry.sharing.shareTextWithTutor;
								return (
									<article
										key={entry.id}
										data-testid={`journal-entry-${entry.id}`}
										className="space-y-3 rounded-xl border border-border bg-card/70 p-4 text-sm"
									>
										<div className="flex flex-wrap items-start justify-between gap-2">
											<div className="space-y-0.5">
												<p className="font-semibold text-foreground">
													{entry.title || entry.date}
													{entry.subject ? ` · ${entry.subject}` : ""}
												</p>
												<p className="text-xs text-muted-foreground">
													{entry.date}
													{entry.concentration ? ` · Concentration ${entry.concentration}/5` : ""}
													{entry.motivation ? ` · Motivation ${entry.motivation}/5` : ""}
												</p>
											</div>
											<div className="flex flex-wrap gap-1.5">
												<Button
													type="button"
													size="sm"
													variant="ghost"
													disabled={busy}
													onClick={() => openEditEntry(entry)}
													className="min-h-11 text-xs"
												>
													Edit
												</Button>
												<Button
													type="button"
													size="sm"
													variant="ghost"
													disabled={busy}
													aria-label={`Delete ${entry.title || entry.date}`}
													onClick={() => void mutate({ action: "delete_entry", entryId: entry.id }, "Entry deleted.")}
													className="min-h-11 text-xs text-muted-foreground hover:text-destructive"
												>
													<Trash2Icon className="size-3.5" aria-hidden="true" />
												</Button>
											</div>
										</div>

										<p className="whitespace-pre-wrap text-sm text-foreground">{entry.body}</p>

										{(entry.insights || entry.difficulties || entry.nextGoals) && (
											<div className="space-y-1 text-xs text-muted-foreground">
												{entry.insights && <p><strong>Insights:</strong> {entry.insights}</p>}
												{entry.difficulties && <p><strong>Difficulties:</strong> {entry.difficulties}</p>}
												{entry.nextGoals && <p><strong>Next goals:</strong> {entry.nextGoals}</p>}
											</div>
										)}

										{entry.linkedChatIds.length > 0 && (
											<div className="flex flex-wrap gap-2 text-xs">
												{entry.linkedChatIds.map((cid) => (
													<Link
														key={cid}
														prefetch={false}
														href={`/chat/${encodeURIComponent(cid)}`}
														className="underline underline-offset-4 text-muted-foreground hover:text-foreground"
													>
														Linked session →
													</Link>
												))}
											</div>
										)}

										{/* Separated sharing controls: text for reviews / tutor vs individual attachments */}
										<div className="space-y-2 rounded-lg border border-border/70 bg-background/70 p-3 text-xs">
											<p className="font-medium text-foreground">Privacy & sharing</p>
											<div className="flex flex-wrap gap-4">
												<label className="inline-flex min-h-11 items-center gap-2">
													<input
														type="checkbox"
														disabled={busy}
														data-testid={`share-reviews-${entry.id}`}
														checked={entry.sharing.shareTextWithReviews}
														onChange={(e) =>
															void mutate(
																{
																	action: "update_sharing",
																	entryId: entry.id,
																	shareTextWithReviews: e.target.checked,
																},
																e.target.checked
																	? "Text shared with reviews (attachments remain private)."
																	: "Removed text from reviews.",
															)
														}
													/>
													<span>Share text with reviews</span>
												</label>
												<label className="inline-flex min-h-11 items-center gap-2">
													<input
														type="checkbox"
														disabled={busy}
														data-testid={`share-tutor-${entry.id}`}
														checked={entry.sharing.shareTextWithTutor}
														onChange={(e) =>
															void mutate(
																{
																	action: "update_sharing",
																	entryId: entry.id,
																	shareTextWithTutor: e.target.checked,
																},
																e.target.checked
																	? "Text shared with tutor (attachments remain private)."
																	: "Removed text from tutor.",
															)
														}
													/>
													<span>Share text with tutor</span>
												</label>
											</div>

											{entry.attachments.length > 0 && (
												<div className="space-y-1.5 border-t border-border/50 pt-2">
													<p className="text-[11px] text-muted-foreground">
														Attachments stay private by default. Only checked attachments share the text&apos;s
														visibility.
													</p>
													<ul className="space-y-2">
														{entry.attachments.map((att) => {
															const href = att.attachmentId
																? `/api/attachments/${encodeURIComponent(att.attachmentId)}`
																: att.libraryId
																	? `/api/library/${encodeURIComponent(att.libraryId)}/content`
																	: null;
															const isVisual = (att.kind === "image" || att.kind === "handwriting") && Boolean(att.attachmentId);
															return (
																<li
																	key={att.id}
																	data-testid={`journal-att-${att.id}`}
																	className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/40 bg-card/50 p-2"
																>
																	<div className="flex min-w-0 items-center gap-2.5">
																		{isVisual && href ? (
																			// eslint-disable-next-line @next/next/no-img-element
																			<img
																				src={href}
																				alt={att.label}
																				className="h-12 w-16 shrink-0 rounded border border-border object-cover bg-white"
																			/>
																		) : (
																			<FileTextIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
																		)}
																		<div className="min-w-0 space-y-0.5">
																			<div className="flex flex-wrap items-center gap-1.5">
																				<span className="truncate font-medium text-foreground">{att.label}</span>
																				<span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
																					{att.shared && textShared ? "Shared" : "Private"}
																				</span>
																			</div>
																			{href && (
																				<a
																					href={href}
																					target="_blank"
																					rel="noreferrer"
																					data-testid={`open-journal-att-${att.id}`}
																					className="inline-flex min-h-8 items-center text-[11px] underline underline-offset-4 text-primary hover:text-foreground"
																				>
																					{att.kind === "document" ? "Open document" : "Open full view"}
																				</a>
																			)}
																		</div>
																	</div>
																	{textShared && (
																		<label className="inline-flex min-h-11 items-center gap-1.5">
																			<input
																				type="checkbox"
																				disabled={busy}
																				data-testid={`share-att-${att.id}`}
																				checked={att.shared}
																				onChange={(e) =>
																					void mutate(
																						{
																							action: "update_sharing",
																							entryId: entry.id,
																							attachmentShares: { [att.id]: e.target.checked },
																						},
																						e.target.checked
																							? `Attachment "${att.label}" shared with text.`
																							: `Attachment "${att.label}" set back to private.`,
																					)
																				}
																			/>
																			<span>Share attachment</span>
																		</label>
																	)}
																</li>
															);
														})}
													</ul>
												</div>
											)}
										</div>
									</article>
								);
							})}
						</div>
					)}
				</section>
			)}
		</div>
	);
}
