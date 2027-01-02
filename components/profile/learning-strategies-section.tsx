"use client";

import { useId, useState } from "react";
import { CheckIcon, PauseIcon, PlayIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
	computeStrategyObservedTrend,
	PERSONAL_PROFILE_MAX_STRATEGIES,
	randomUuid,
	STRATEGY_HELPFULNESS_LABELS,
	STRATEGY_HELPFULNESS_RATINGS,
	type ComparableEvidenceSummary,
	type PersonalLearningStrategy,
	type StrategyHelpfulness,
	type StrategyObservationSummary,
	type StrategyScopeKind,
} from "@/src/core";
import { cn } from "@/lib/utils";

const INPUT_CLASS =
	"min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background";

const TEXTAREA_CLASS =
	"min-h-20 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background";

function parseSubjectList(selected: string[], customRaw: string): string[] {
	const merged = [
		...selected,
		...customRaw
			.split(",")
			.map((s) => s.trim())
			.filter((s) => /[\p{L}\p{N}]/u.test(s)),
	];
	const seen = new Set<string>();
	const result: string[] = [];
	for (const item of merged) {
		const key = item.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		result.push(item);
	}
	return result;
}

export function LearningStrategiesSection({
	strategies,
	availableSubjects,
	comparableEvidence = [],
	strategyObservations = [],
	disabled = false,
	onChange,
}: {
	strategies: PersonalLearningStrategy[];
	availableSubjects: string[];
	comparableEvidence?: ComparableEvidenceSummary[];
	strategyObservations?: StrategyObservationSummary[];
	disabled?: boolean;
	onChange: (next: PersonalLearningStrategy[]) => void;
}) {
	const uid = useId();
	const [description, setDescription] = useState("");
	const [scopeKind, setScopeKind] = useState<StrategyScopeKind>("all");
	const [selectedSubjects, setSelectedSubjects] = useState<string[]>([]);
	const [customSubjects, setCustomSubjects] = useState("");
	const [taskType, setTaskType] = useState("");
	const [formError, setFormError] = useState<string | null>(null);

	const [editingId, setEditingId] = useState<string | null>(null);
	const [editDescription, setEditDescription] = useState("");
	const [editScopeKind, setEditScopeKind] = useState<StrategyScopeKind>("all");
	const [editSubjectsRaw, setEditSubjectsRaw] = useState("");
	const [editTaskType, setEditTaskType] = useState("");
	const [editError, setEditError] = useState<string | null>(null);

	function handleAdd() {
		const trimmed = description.trim();
		if (!trimmed) {
			setFormError("Describe your learning strategy first.");
			return;
		}
		if (strategies.length >= PERSONAL_PROFILE_MAX_STRATEGIES) {
			setFormError(`At most ${PERSONAL_PROFILE_MAX_STRATEGIES} strategies can be saved.`);
			return;
		}
		const subjects = scopeKind === "subjects" ? parseSubjectList(selectedSubjects, customSubjects) : [];
		if (scopeKind === "subjects" && subjects.length === 0) {
			setFormError("Select or enter at least one subject, or choose All subjects.");
			return;
		}
		const now = new Date().toISOString();
		const id = `strat_${randomUuid().replace(/-/g, "").slice(0, 12)}`;
		const nextStrategy: PersonalLearningStrategy = {
			id,
			description: trimmed,
			scopeKind,
			subjects,
			...(taskType.trim() ? { taskType: taskType.trim() } : {}),
			active: true,
			origin: "self",
			usageCount: 0,
			subjectiveRating: "unrated",
			createdAt: now,
			updatedAt: now,
		};
		setFormError(null);
		onChange([...strategies, nextStrategy]);
		setDescription("");
		setScopeKind("all");
		setSelectedSubjects([]);
		setCustomSubjects("");
		setTaskType("");
	}

	function patchStrategy(id: string, updater: (current: PersonalLearningStrategy) => PersonalLearningStrategy) {
		const now = new Date().toISOString();
		onChange(
			strategies.map((item) => {
				if (item.id !== id) return item;
				return { ...updater(item), updatedAt: now };
			}),
		);
	}

	function startEdit(strategy: PersonalLearningStrategy) {
		setEditingId(strategy.id);
		setEditDescription(strategy.description);
		setEditScopeKind(strategy.scopeKind);
		setEditSubjectsRaw(strategy.subjects.join(", "));
		setEditTaskType(strategy.taskType ?? "");
		setEditError(null);
	}

	function saveEdit(id: string) {
		const trimmed = editDescription.trim();
		if (!trimmed) {
			setEditError("Strategy description cannot be empty.");
			return;
		}
		const subjects = editScopeKind === "subjects" ? parseSubjectList([], editSubjectsRaw) : [];
		if (editScopeKind === "subjects" && subjects.length === 0) {
			setEditError("Enter at least one subject or switch to All subjects.");
			return;
		}
		patchStrategy(id, (curr) => {
			const updated: PersonalLearningStrategy = {
				...curr,
				description: trimmed,
				scopeKind: editScopeKind,
				subjects,
			};
			if (editTaskType.trim()) updated.taskType = editTaskType.trim();
			else delete updated.taskType;
			return updated;
		});
		setEditingId(null);
		setEditError(null);
	}

	function removeStrategy(id: string) {
		onChange(strategies.filter((item) => item.id !== id));
		if (editingId === id) setEditingId(null);
	}

	return (
		<div id="strategies" className="space-y-4 border-t border-border/70 pt-4" data-testid="profile-learning-strategies">
			<div>
				<h4 className="text-sm font-semibold text-foreground">Personal &amp; proven learning strategies</h4>
				<p className="text-xs text-muted-foreground">
					Save your own strategies independent of tutor suggestions. Track usage and your personal impression separately
					from observed trends. Active strategies are shared with the tutor only when Tutor access is enabled.
				</p>
			</div>

			{strategies.length > 0 && (
				<div className="space-y-3">
					{strategies.map((strategy) => {
						const trend = computeStrategyObservedTrend(strategy, comparableEvidence, strategyObservations);
						const isEditing = editingId === strategy.id;
						const scopeLabel =
							strategy.scopeKind === "subjects" && strategy.subjects.length > 0
								? strategy.subjects.join(", ")
								: "All subjects";
						return (
							<article
								key={strategy.id}
								data-testid={`strategy-card-${strategy.id}`}
								className={cn(
									"space-y-3 rounded-xl border p-4",
									strategy.active ? "border-border bg-card/70" : "border-border/60 bg-muted/30 opacity-85",
								)}
							>
								<div className="flex flex-wrap items-start justify-between gap-2">
									<div className="min-w-0 flex-1 space-y-1">
										<p className="text-xs font-medium text-muted-foreground">
											<span data-testid={`strategy-status-${strategy.id}`}>
												{strategy.active ? "Active" : "Paused"}
											</span>
											{" · "}
											{strategy.origin === "tutor" ? "From tutor suggestion" : "Personal strategy"}
											{" · "}
											{scopeLabel}
											{strategy.taskType ? ` · ${strategy.taskType}` : ""}
										</p>
										<p className="text-sm font-medium text-foreground">{strategy.description}</p>
									</div>

									<div className="flex flex-wrap items-center gap-1.5">
										<Button
											type="button"
											variant="outline"
											size="sm"
											disabled={disabled}
											data-testid={`strategy-use-${strategy.id}`}
											onClick={() =>
												patchStrategy(strategy.id, (curr) => ({
													...curr,
													usageCount: curr.usageCount + 1,
													lastUsedAt: new Date().toISOString(),
												}))
											}
											className="min-h-11 text-xs"
										>
											Used (+1)
										</Button>
										<Button
											type="button"
											variant="ghost"
											size="sm"
											disabled={disabled}
											data-testid={`strategy-toggle-${strategy.id}`}
											onClick={() =>
												patchStrategy(strategy.id, (curr) => ({
													...curr,
													active: !curr.active,
												}))
											}
											className="min-h-11 gap-1 text-xs"
										>
											{strategy.active ? (
												<>
													<PauseIcon className="size-3.5" aria-hidden="true" />
													<span>Pause</span>
												</>
											) : (
												<>
													<PlayIcon className="size-3.5" aria-hidden="true" />
													<span>Activate</span>
												</>
											)}
										</Button>
										<Button
											type="button"
											variant="ghost"
											size="sm"
											disabled={disabled}
											data-testid={`strategy-edit-${strategy.id}`}
											onClick={() => startEdit(strategy)}
											className="min-h-11 text-xs"
										>
											Edit
										</Button>
										<Button
											type="button"
											variant="ghost"
											size="sm"
											disabled={disabled}
											data-testid={`strategy-delete-${strategy.id}`}
											onClick={() => removeStrategy(strategy.id)}
											className="min-h-11 gap-1 text-xs text-muted-foreground hover:text-error"
										>
											<Trash2Icon className="size-3.5" aria-hidden="true" />
											<span>Delete</span>
										</Button>
									</div>
								</div>

								{isEditing && (
									<div className="space-y-2.5 rounded-lg border border-border bg-background/80 p-3">
										<label className="block text-xs font-medium">
											Description
											<textarea
												maxLength={500}
												className={`mt-1 ${TEXTAREA_CLASS}`}
												value={editDescription}
												onChange={(e) => setEditDescription(e.target.value)}
											/>
										</label>
										<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
											<label className="block text-xs font-medium">
												Applies to
												<select
													className={`mt-1 ${INPUT_CLASS}`}
													value={editScopeKind}
													onChange={(e) => setEditScopeKind(e.target.value as StrategyScopeKind)}
												>
													<option value="all">All subjects</option>
													<option value="subjects">Specific subjects</option>
												</select>
											</label>
											<label className="block text-xs font-medium">
												Task type (optional)
												<input
													type="text"
													maxLength={120}
													className={`mt-1 ${INPUT_CLASS}`}
													value={editTaskType}
													onChange={(e) => setEditTaskType(e.target.value)}
													placeholder="e.g., Calculations, Proofs, Exams"
												/>
											</label>
										</div>
										{editScopeKind === "subjects" && (
											<label className="block text-xs font-medium">
												Subjects (comma-separated)
												<input
													type="text"
													className={`mt-1 ${INPUT_CLASS}`}
													value={editSubjectsRaw}
													onChange={(e) => setEditSubjectsRaw(e.target.value)}
													placeholder="e.g., Mathematics, Physics"
												/>
											</label>
										)}
										{editError && (
											<p role="alert" className="text-xs text-error">
												{editError}
											</p>
										)}
										<div className="flex flex-wrap gap-2">
											<Button type="button" size="sm" className="min-h-11" onClick={() => saveEdit(strategy.id)}>
												Apply edit
											</Button>
											<Button
												type="button"
												variant="outline"
												size="sm"
												className="min-h-11"
												onClick={() => setEditingId(null)}
											>
												Cancel
											</Button>
										</div>
									</div>
								)}

								<details open data-testid={`strategy-details-${strategy.id}`} className="space-y-3 border-t border-border/60 pt-2.5 text-xs">
									<summary className="min-h-11 cursor-pointer py-1 font-medium text-foreground">
										Usage, personal rating &amp; observed trend
									</summary>

									<div className="grid grid-cols-1 gap-3 pt-1 sm:grid-cols-2">
										{/* Usage & Subjective rating (strictly personal) */}
										<div className="space-y-2.5 rounded-lg border border-border/70 bg-background/60 p-3">
											<p className="font-semibold text-foreground">Usage &amp; your personal assessment</p>
											<p className="text-muted-foreground" data-testid={`strategy-usage-${strategy.id}`}>
												Used <strong className="text-foreground">{strategy.usageCount}</strong>{" "}
												{strategy.usageCount === 1 ? "time" : "times"}
												{strategy.lastUsedAt ? ` · Last used ${strategy.lastUsedAt.slice(0, 10)}` : ""}
											</p>
											<div className="space-y-1">
												<span className="block text-muted-foreground">How helpful does it feel to you?</span>
												<div className="flex flex-wrap gap-1.5" role="group" aria-label="Personal usefulness rating">
													{STRATEGY_HELPFULNESS_RATINGS.map((rating) => {
														const selected = strategy.subjectiveRating === rating;
														return (
															<button
																key={rating}
																type="button"
																disabled={disabled}
																aria-pressed={selected}
																data-testid={`strategy-rating-${strategy.id}-${rating}`}
																onClick={() =>
																	patchStrategy(strategy.id, (curr) => ({
																		...curr,
																		subjectiveRating: rating as StrategyHelpfulness,
																	}))
																}
																className={cn(
																	"inline-flex min-h-11 items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium",
																	selected
																		? "border-foreground bg-accent text-foreground"
																		: "border-border bg-card text-muted-foreground hover:text-foreground",
																)}
															>
																{selected && <CheckIcon className="size-3 shrink-0" aria-hidden="true" />}
																<span>{STRATEGY_HELPFULNESS_LABELS[rating]}</span>
															</button>
														);
													})}
												</div>
											</div>
											<label className="block">
												<span className="text-muted-foreground">Personal note (optional)</span>
												<input
													type="text"
													maxLength={500}
													disabled={disabled}
													data-testid={`strategy-note-${strategy.id}`}
													value={strategy.subjectiveNote ?? ""}
													onChange={(e) => {
														const val = e.target.value;
														patchStrategy(strategy.id, (curr) => {
															const next = { ...curr };
															if (val.trim()) next.subjectiveNote = val;
															else delete next.subjectiveNote;
															return next;
														});
													}}
													placeholder="When does this help or get in the way?"
													className={`mt-1 ${INPUT_CLASS}`}
												/>
											</label>
										</div>

										{/* Observed development on comparable tasks (strictly non-causal) */}
										<div
											data-testid={`strategy-observed-trend-${strategy.id}`}
											className="space-y-2 rounded-lg border border-border/70 bg-background/60 p-3"
										>
											<p className="font-semibold text-foreground">Observed development on comparable tasks</p>
											<p className="text-foreground">{trend.summary}</p>
											{trend.tutorObservation && (
												<p className="text-muted-foreground">
													<strong className="text-foreground">Tutor note:</strong> {trend.tutorObservation}
												</p>
											)}
											<p className="text-muted-foreground italic" data-testid={`strategy-noncausal-${strategy.id}`}>
												{trend.disclaimer}
											</p>
										</div>
									</div>
								</details>
							</article>
						);
					})}
				</div>
			)}

			<div
				data-testid="profile-add-strategy-form"
				className="space-y-3 rounded-xl border border-dashed border-border bg-card/40 p-3.5"
			>
				<span className="block text-xs font-medium text-foreground">Add a learning strategy (works without tutor)</span>
				<div className="space-y-2.5">
					<div className="space-y-1">
						<label htmlFor={`${uid}-strategy-desc`} className="block text-xs text-muted-foreground">
							Short description
						</label>
						<textarea
							id={`${uid}-strategy-desc`}
							maxLength={500}
							disabled={disabled}
							data-testid="profile-new-strategy-description"
							value={description}
							onChange={(e) => {
								setFormError(null);
								setDescription(e.target.value);
							}}
							placeholder="e.g., Circle negative signs and rewrite brackets before simplifying"
							className={TEXTAREA_CLASS}
						/>
					</div>

					<div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
						<div className="space-y-1">
							<label htmlFor={`${uid}-strategy-scope`} className="block text-xs text-muted-foreground">
								Scope
							</label>
							<select
								id={`${uid}-strategy-scope`}
								disabled={disabled}
								data-testid="profile-new-strategy-scope"
								value={scopeKind}
								onChange={(e) => {
									setFormError(null);
									setScopeKind(e.target.value as StrategyScopeKind);
								}}
								className={INPUT_CLASS}
							>
								<option value="all">All subjects</option>
								<option value="subjects">Specific subjects</option>
							</select>
						</div>

						<div className="space-y-1">
							<label htmlFor={`${uid}-strategy-task-type`} className="block text-xs text-muted-foreground">
								Task type (optional)
							</label>
							<input
								id={`${uid}-strategy-task-type`}
								type="text"
								maxLength={120}
								disabled={disabled}
								data-testid="profile-new-strategy-task-type"
								value={taskType}
								onChange={(e) => setTaskType(e.target.value)}
								placeholder="e.g., Word problems, Proofs, Timed exams"
								className={INPUT_CLASS}
							/>
						</div>
					</div>

					{scopeKind === "subjects" && (
						<div className="space-y-2">
							{availableSubjects.length > 0 && (
								<div className="flex flex-wrap gap-2">
									{availableSubjects.map((name) => {
										const checked = selectedSubjects.includes(name);
										return (
											<label key={name} className="inline-flex min-h-11 items-center gap-2 text-xs">
												<input
													type="checkbox"
													disabled={disabled}
													checked={checked}
													onChange={(e) =>
														setSelectedSubjects((prev) =>
															e.target.checked ? [...prev, name] : prev.filter((item) => item !== name),
														)
													}
												/>
												<span>{name}</span>
											</label>
										);
									})}
								</div>
							)}
							<label htmlFor={`${uid}-strategy-subjects`} className="block text-xs text-muted-foreground">
								Subject names (comma-separated)
							</label>
							<input
								id={`${uid}-strategy-subjects`}
								type="text"
								disabled={disabled}
								data-testid="profile-new-strategy-subjects"
								value={customSubjects}
								onChange={(e) => {
									setFormError(null);
									setCustomSubjects(e.target.value);
								}}
								placeholder="e.g., Mathematics, Physics"
								className={INPUT_CLASS}
							/>
						</div>
					)}
				</div>

				{formError && (
					<p role="alert" className="text-xs text-error">
						{formError}
					</p>
				)}

				<div className="flex justify-end">
					<Button
						type="button"
						variant="outline"
						size="sm"
						disabled={disabled}
						data-testid="profile-add-strategy-btn"
						onClick={handleAdd}
						className="min-h-11 gap-1.5"
					>
						<PlusIcon className="size-4" aria-hidden="true" />
						<span>Add strategy</span>
					</Button>
				</div>
			</div>
		</div>
	);
}
