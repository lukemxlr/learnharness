"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
	ArrowLeftIcon,
	ArrowRightIcon,
	CheckIcon,
	ChevronDownIcon,
	ChevronUpIcon,
	PlusIcon,
	SparklesIcon,
	Trash2Icon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { ExamMaterialPicker } from "@/components/library/exam-material-picker";
import {
	buildGoalPlanDraft,
	EXPLANATION_DEPTHS,
	EXPLANATION_DEPTH_LABELS,
	extractGoalProfilePrefill,
	GOAL_LABELS,
	GOAL_PROFILE_FIELD_KEYS,
	GOAL_PROFILE_FIELD_LABELS,
	HINT_STYLES,
	HINT_STYLE_LABELS,
	PERSONAL_PROFILE_DAILY_GOAL_MAX,
	PERSONAL_PROFILE_DAILY_GOAL_MIN,
	PERSONAL_PROFILE_GOALS,
	type AttachmentRef,
	type GoalAdoptedProfileFields,
	type GoalKind,
	type GoalProfileFieldKey,
	type LibraryRef,
	type PersonalLearningProfile,
	type RoadmapNode,
	type ScopeCoachDraftPlan,
} from "@/src/core";
import { isPastDateKey, todayDateKey } from "@/components/ui/study-format";
import { cn } from "@/lib/utils";

type WizardStep = 1 | 2 | 3;
type CreateMode = "plan" | "coach" | "manual";

function subjectPlaceholders(subject: string): { title: string; topics: string } {
	const s = subject.trim().toLowerCase();
	if (s.includes("bio")) {
		return { title: "e.g. Cell Biology Final", topics: "Cell Membrane & Transport\nCellular Respiration\nMitosis & Meiosis" };
	}
	if (s.includes("hist")) {
		return { title: "e.g. Modern European History Midterm", topics: "Industrial Revolution\nTreaty of Versailles\nCold War Origins" };
	}
	if (s.includes("chem")) {
		return { title: "e.g. Organic Chemistry Exam 1", topics: "Functional Groups\nStereochemistry\nNucleophilic Substitution" };
	}
	if (s.includes("phys")) {
		return { title: "e.g. Classical Mechanics Midterm", topics: "Newton's Laws\nConservation of Energy\nRotational Dynamics" };
	}
	if (s.includes("python") || s.includes("comp") || s.includes("cs") || s.includes("program")) {
		return { title: "e.g. Algorithms & Data Structures Final", topics: "Big-O Complexity\nTrees & Graph Traversal\nDynamic Programming" };
	}
	return { title: "e.g. Midterm Exam or Core Unit", topics: "Key Concept 1\nKey Concept 2\nKey Concept 3" };
}

function topicLines(text: string): string[] {
	return text
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
}

function cloneFields(fields: GoalAdoptedProfileFields): GoalAdoptedProfileFields {
	return {
		...fields,
		...(fields.learningGoals ? { learningGoals: [...fields.learningGoals] } : {}),
	};
}

function chainPrerequisites(nodes: RoadmapNode[]): RoadmapNode[] {
	return nodes.map((node, index) => ({
		...node,
		prerequisites: index > 0 ? [nodes[index - 1]!.id] : [],
	}));
}

const STEPS: Array<{ id: WizardStep; label: string }> = [
	{ id: 1, label: "Goal" },
	{ id: 2, label: "Material & date" },
	{ id: 3, label: "Review plan" },
];

export function GoalCreationWizard({
	initialKind = "exam",
	aiCoachReady,
	onCancel,
	onCreated,
}: {
	initialKind?: GoalKind;
	aiCoachReady: boolean | null;
	onCancel: () => void;
	onCreated: (result: { goalId: string; destination: string }) => void;
}) {
	const [step, setStep] = useState<WizardStep>(1);
	const [kind, setKind] = useState<GoalKind>(initialKind);
	const [title, setTitle] = useState("");
	const [subject, setSubject] = useState("");
	const [examDate, setExamDate] = useState("");
	const [pasteOpen, setPasteOpen] = useState(false);
	const [topicsText, setTopicsText] = useState("");
	const [libraryRefs, setLibraryRefs] = useState<LibraryRef[]>([]);
	const [sourceAttachments, setSourceAttachments] = useState<AttachmentRef[]>([]);
	const [uploadingMaterials, setUploadingMaterials] = useState(false);
	const [preview, setPreview] = useState<ScopeCoachDraftPlan | null>(null);
	const [previewDirty, setPreviewDirty] = useState(false);
	const [newTopic, setNewTopic] = useState("");
	const [profile, setProfile] = useState<PersonalLearningProfile | null>(null);
	const [profileLoadState, setProfileLoadState] = useState<"loading" | "ready" | "unavailable">("loading");
	const [profileDismissed, setProfileDismissed] = useState(false);
	const [profileSelection, setProfileSelection] = useState<Partial<Record<GoalProfileFieldKey, boolean>>>({});
	const [profileApplied, setProfileApplied] = useState(false);
	const [profileDraft, setProfileDraft] = useState<GoalAdoptedProfileFields>({});
	const [creating, setCreating] = useState<CreateMode | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [retry, setRetry] = useState<(() => void) | null>(null);
	const formRef = useRef<HTMLFormElement>(null);
	const subjectInputRef = useRef<HTMLInputElement>(null);

	useEffect(() => {
		requestAnimationFrame(() => {
			formRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
			subjectInputRef.current?.focus({ preventScroll: true });
		});
	}, []);

	useEffect(() => {
		let alive = true;
		setProfileLoadState("loading");
		fetch("/api/learner/profile", { cache: "no-store" })
			.then((res) => (res.ok ? (res.json() as Promise<{ profile?: PersonalLearningProfile }>) : null))
			.then((body) => {
				if (!alive) return;
				if (body?.profile) {
					setProfile(body.profile);
					setProfileLoadState("ready");
				} else {
					setProfileLoadState("unavailable");
				}
			})
			.catch(() => {
				if (alive) setProfileLoadState("unavailable");
			});
		return () => {
			alive = false;
		};
	}, []);

	const placeholders = subjectPlaceholders(subject);
	const prefill = useMemo(
		() => extractGoalProfilePrefill(profile, subject || title),
		[profile, subject, title],
	);
	const availableProfileKeys = GOAL_PROFILE_FIELD_KEYS.filter((key) => {
		const value = prefill.fields[key];
		return Array.isArray(value) ? value.length > 0 : value !== undefined && value !== "";
	});
	const selectedProfileKeys = availableProfileKeys.filter((key) => profileSelection[key] !== false);

	function updateGoalIdentity(patch: { title?: string; subject?: string }) {
		const nextTitle = patch.title ?? title;
		const nextSubject = patch.subject ?? subject;
		if (patch.title !== undefined) setTitle(patch.title);
		if (patch.subject !== undefined) setSubject(patch.subject);
		if (!previewDirty) {
			// Clean previews are rebuilt from the latest title/subject when re-entering step 3.
			setPreview(null);
			return;
		}
		// Deliberate preview edits stay intact; only derived summary/placeholder follow the new identity.
		setPreview((current) => {
			if (!current) return current;
			const draft = buildGoalPlanDraft({
				title: nextTitle.trim(),
				subject: nextSubject.trim(),
				topics: topicLines(topicsText),
			});
			const oldDefaultTitle = `Core concepts of ${title.trim() || "this goal"}`;
			const newDefaultNode = draft.nodes.length === 1 ? draft.nodes[0] : undefined;
			let nodes = current.nodes;
			if (
				topicLines(topicsText).length === 0 &&
				nodes.length === 1 &&
				nodes[0]?.title === oldDefaultTitle &&
				newDefaultNode
			) {
				nodes = [{ ...nodes[0], title: newDefaultNode.title, description: newDefaultNode.description }];
			}
			return {
				...current,
				scopeContract: {
					...current.scopeContract,
					summary: draft.scopeContract.summary,
					includedTopics: nodes.map((node) => node.title),
				},
				nodes,
			};
		});
	}

	function selectStep(next: WizardStep) {
		setError(null);
		setRetry(null);
		if (next === 2) {
			if (!title.trim()) {
				setError("Please enter a title for your exam or learning goal.");
				return;
			}
			if (kind === "exam" && examDate && isPastDateKey(examDate)) {
				setError("Exam date cannot be in the past. Pick today or a future date.");
				return;
			}
		}
		if (next === 3) {
			if (kind === "exam" && examDate && isPastDateKey(examDate)) {
				setError("Exam date cannot be in the past. Pick today or a future date.");
				return;
			}
			if (preview === null) {
				setPreview(buildGoalPlanDraft({ title: title.trim(), subject: subject.trim(), topics: topicLines(topicsText) }));
				setPreviewDirty(false);
			}
		}
		setStep(next);
	}

	function toggleProfileKey(key: GoalProfileFieldKey) {
		setProfileSelection((current) => ({ ...current, [key]: current[key] === false ? true : false }));
	}

	function applyProfileSelection() {
		const next: GoalAdoptedProfileFields = {};
		for (const key of selectedProfileKeys) {
			const value = prefill.fields[key];
			if (value === undefined) continue;
			if (key === "learningGoals" && Array.isArray(value)) next.learningGoals = [...value];
			else (next as Record<string, unknown>)[key] = value;
		}
		// Prefill an empty subject from the confirmed profile selection; explicit user input always wins.
		if (!subject.trim() && next.subjectName && selectedProfileKeys.includes("subjectName")) {
			updateGoalIdentity({ subject: next.subjectName });
		}
		setProfileDraft(cloneFields(next));
		setProfileApplied(true);
	}

	function updateProfileDraft(patch: Partial<GoalAdoptedProfileFields>) {
		setProfileDraft((current) => ({ ...current, ...patch }));
	}

	function updatePreviewNode(id: string, patch: Partial<RoadmapNode>) {
		setPreviewDirty(true);
		setPreview((current) =>
			current
				? { ...current, nodes: current.nodes.map((node) => (node.id === id ? { ...node, ...patch } : node)) }
				: current,
		);
	}

	function movePreviewNode(index: number, direction: -1 | 1) {
		setPreviewDirty(true);
		setPreview((current) => {
			if (!current) return current;
			const target = index + direction;
			if (target < 0 || target >= current.nodes.length) return current;
			const nodes = [...current.nodes];
			[nodes[index], nodes[target]] = [nodes[target]!, nodes[index]!];
			return { ...current, nodes: chainPrerequisites(nodes) };
		});
	}

	function removePreviewNode(id: string) {
		setPreviewDirty(true);
		setPreview((current) =>
			current ? { ...current, nodes: chainPrerequisites(current.nodes.filter((node) => node.id !== id)) } : current,
		);
	}

	function addPreviewNode() {
		const value = newTopic.trim();
		if (!value) return;
		setPreviewDirty(true);
		setPreview((current) => {
			if (!current) return current;
			const moduleId = current.modules[0]?.id ?? "mod_core";
			let index = current.nodes.length + 1;
			let id = `node_${index}`;
			while (current.nodes.some((node) => node.id === id)) id = `node_${++index}`;
			const previous = current.nodes[current.nodes.length - 1];
			const node: RoadmapNode = {
				id,
				moduleId,
				title: value,
				description: `Build solid independent understanding of ${value}.`,
				operators: ["explain", "apply"],
				prerequisites: previous ? [previous.id] : [],
				competencyIds: [],
				estimatedMinutes: 25,
			};
			return { ...current, nodes: [...current.nodes, node] };
		});
		setNewTopic("");
	}

	function updateModuleTitle(value: string) {
		setPreviewDirty(true);
		setPreview((current) =>
			current
				? { ...current, modules: current.modules.map((module, index) => (index === 0 ? { ...module, title: value } : module)) }
				: current,
		);
	}

	async function submit(mode: CreateMode) {
		if (!title.trim()) {
			setError("Please enter a title for your exam or learning goal.");
			return;
		}
		if (kind === "exam" && examDate && isPastDateKey(examDate)) {
			setError("Exam date cannot be in the past. Pick today or a future date.");
			return;
		}
		if (uploadingMaterials) {
			setError("Wait until the material upload finishes.");
			return;
		}
		const useReviewedPreview = (mode === "plan" || mode === "coach") && preview !== null;
		let planNodes: RoadmapNode[] | undefined;
		let planModules = preview?.modules;
		if (useReviewedPreview) {
			planNodes = chainPrerequisites(preview.nodes.filter((node) => node.title.trim()));
			if (mode === "plan" && planNodes.length === 0) {
				setError("Add at least one topic to the plan, or continue to the Study Plan Coach.");
				return;
			}
			planModules = preview.modules.length > 0 ? preview.modules : [{ id: "mod_core", title: "Core Topics", order: 0 }];
		}
		setCreating(mode);
		setError(null);
		setRetry(null);
		const run = async () => {
			try {
				const topicsForCreate = useReviewedPreview && planNodes ? planNodes.map((node) => node.title) : [];
				const profileFields = profileApplied ? cloneFields(profileDraft) : undefined;
				const body: Record<string, unknown> = {
					kind,
					title: title.trim(),
					subject: subject.trim() || title.trim(),
					...(kind === "exam" && examDate ? { examDate } : {}),
					...(topicsForCreate.length > 0 ? { topics: topicsForCreate } : {}),
					...(useReviewedPreview && planNodes ? { nodes: planNodes, modules: planModules } : {}),
					...(libraryRefs.length > 0 ? { libraryRefs } : {}),
					...(sourceAttachments.length > 0 ? { attachmentIds: sourceAttachments.map((file) => file.id) } : {}),
					...(profileFields && Object.keys(profileFields).length > 0
						? { profileAdoption: { confirmed: true, fields: profileFields } }
						: {}),
				};
				const res = await fetch("/api/goals", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				});
				const data = (await res.json().catch(() => ({}))) as { goal?: { id: string }; error?: string };
				if (!res.ok || !data.goal) {
					setError(data.error ?? "Could not create exam or goal. Your entries are still here.");
					setRetry(() => () => void run());
					return;
				}
				const destination =
					mode === "plan"
						? `/exams/${data.goal.id}?tab=plan`
						: mode === "manual"
							? `/exams/${data.goal.id}?tab=setup&manual=1`
							: `/exams/${data.goal.id}?tab=setup`;
				onCreated({ goalId: data.goal.id, destination });
			} catch {
				setError("Network error while creating your exam or goal. Your entries are still here.");
				setRetry(() => () => void run());
			} finally {
				setCreating(null);
			}
		};
		await run();
	}

	return (
		<form
			ref={formRef}
			id="create-goal-form"
			onSubmit={(event) => {
				event.preventDefault();
				if (step === 1) selectStep(2);
				else if (step === 2) selectStep(3);
			}}
			data-testid="create-goal-form"
			className="rounded-2xl border border-border/70 bg-card p-5 sm:p-6 space-y-5"
		>
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="space-y-1">
					<h2 className="text-lg font-semibold text-foreground">Plan an Exam or Learning Goal</h2>
					<p className="text-sm text-muted-foreground">
						A short guided setup: choose the kind, add optional material or date, then review and edit the plan before it is saved.
					</p>
				</div>
				<ol className="flex flex-wrap items-center gap-1 text-[11px]" aria-label="Goal creation steps">
					{STEPS.map((item) => (
						<li
							key={item.id}
							aria-current={step === item.id ? "step" : undefined}
							className={cn(
								"rounded-full border px-2.5 py-1 font-medium",
								step === item.id
									? "border-foreground/40 bg-accent text-foreground"
									: "border-border/60 text-muted-foreground",
							)}
						>
							{ item.id }. {item.label}
						</li>
					))}
				</ol>
			</div>

			{error && (
				<div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-destructive/40 bg-background/70 px-3.5 py-2.5 text-sm text-destructive">
					<span>{error}</span>
					{retry && (
						<Button type="button" size="sm" variant="outline" disabled={creating !== null} onClick={retry} className="min-h-11">
							Retry
						</Button>
					)}
				</div>
			)}

			{step === 1 && (
				<div data-testid="goal-wizard-step-1" className="space-y-5">
					<div className="flex flex-wrap items-center justify-between gap-3">
						<span className="text-xs font-medium text-muted-foreground">Goal type</span>
						<div role="group" aria-label="Plan type" className="inline-flex rounded-xl border border-border/70 bg-background p-1">
							<button
								type="button"
								aria-pressed={kind === "exam"}
								onClick={() => setKind("exam")}
								className={cn(
									"min-h-11 min-w-11 rounded-lg px-3 py-1 text-xs font-medium transition-colors",
									kind === "exam" ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
								)}
							>
								Upcoming Exam
							</button>
							<button
								type="button"
								aria-pressed={kind === "learning_goal"}
								onClick={() => setKind("learning_goal")}
								className={cn(
									"min-h-11 min-w-11 rounded-lg px-3 py-1 text-xs font-medium transition-colors",
									kind === "learning_goal" ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
								)}
							>
								Self-Paced Goal
							</button>
						</div>
					</div>
					<div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
						<label className="space-y-1.5 text-xs">
							<span className="font-medium text-muted-foreground">Subject</span>
							<input
								ref={subjectInputRef}
								type="text"
								value={subject}
								onChange={(event) => updateGoalIdentity({ subject: event.target.value })}
								placeholder="e.g. Biology, Calculus, History"
								className="min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
							/>
						</label>
						<label className="space-y-1.5 text-xs">
							<span className="font-medium text-muted-foreground">{kind === "exam" ? "Exam Name" : "Goal Name"}</span>
							<input
								type="text"
								required
								value={title}
								onChange={(event) => updateGoalIdentity({ title: event.target.value })}
								placeholder={placeholders.title}
								className="min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
							/>
						</label>
					</div>
					<div className="rounded-xl border border-border/50 bg-background/50 overflow-hidden">
						<button
							type="button"
							aria-expanded={pasteOpen}
							aria-controls="manual-topic-list-panel"
							onClick={() => setPasteOpen((value) => !value)}
							className="flex min-h-11 w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-accent/40 hover:text-foreground"
						>
							<span>Already have an exact topic list? Paste it here (optional)</span>
							<ChevronDownIcon className={cn("size-4 shrink-0 transition-transform", pasteOpen && "rotate-180")} />
						</button>
						{pasteOpen && (
							<div id="manual-topic-list-panel" className="border-t border-border/40 px-3.5 pb-3.5 pt-3 space-y-1.5">
								<label htmlFor="manual-topic-list-input" className="block text-xs font-medium text-muted-foreground">
									Topics, one per line
								</label>
								<textarea
									id="manual-topic-list-input"
									rows={3}
									value={topicsText}
									onChange={(event) => {
										setTopicsText(event.target.value);
										setPreview(null);
										setPreviewDirty(false);
									}}
									placeholder={placeholders.topics}
									className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
								/>
							</div>
						)}
					</div>
				</div>
			)}

			{step === 2 && (
				<div data-testid="goal-wizard-step-2" className="space-y-5">
					{kind === "exam" && (
						<label className="block space-y-1.5 text-xs sm:max-w-xs">
							<span className="font-medium text-muted-foreground">Exam Date (optional)</span>
							<input
								type="date"
								min={todayDateKey()}
								value={examDate}
								onChange={(event) => setExamDate(event.target.value)}
								className="min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
							/>
						</label>
					)}
					<div className="space-y-2">
						<div className="space-y-0.5">
							<h3 className="text-sm font-semibold text-foreground">Material (optional)</h3>
							<p className="text-xs text-muted-foreground">Link or upload study material now, or add it later in the plan.</p>
						</div>
						<ExamMaterialPicker
							refs={libraryRefs}
							setRefs={setLibraryRefs}
							attachments={sourceAttachments}
							setAttachments={setSourceAttachments}
							disabled={uploadingMaterials || creating !== null}
							onUploading={setUploadingMaterials}
							goalTitle={title.trim() || undefined}
						/>
					</div>

					{profileLoadState !== "unavailable" && !profileDismissed && (
						<div data-testid="profile-adoption-panel" className="rounded-xl border border-border/60 bg-background/60 p-4 space-y-3">
							<div className="space-y-1">
								<h3 className="text-sm font-semibold text-foreground">Use details from your learning profile? (optional)</h3>
								<p className="text-xs text-muted-foreground">
									Nothing is copied automatically. Select fields and confirm explicitly; you can edit them before saving. Each field is copied once into this goal, works independently of tutor sharing, and later profile changes do not overwrite it.
								</p>
							</div>
							{profileLoadState === "loading" ? (
								<p className="text-xs text-muted-foreground">Loading profile…</p>
							) : availableProfileKeys.length === 0 ? (
								<p className="text-xs text-muted-foreground">No matching profile details are stored yet.</p>
							) : !profileApplied ? (
								<>
									<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
										{availableProfileKeys.map((key) => (
											<label key={key} className="flex items-start gap-2 rounded-lg border border-border/50 bg-card px-3 py-2 text-xs">
												<input
													type="checkbox"
													data-testid={`profile-adoption-field-${key}`}
													checked={profileSelection[key] !== false}
													onChange={() => toggleProfileKey(key)}
													className="mt-0.5 size-4"
												/>
												<span className="min-w-0">
													<span className="block font-medium text-foreground">{GOAL_PROFILE_FIELD_LABELS[key]}</span>
													<span className="block break-words text-muted-foreground">{prefill.displayValues[key]}</span>
												</span>
											</label>
										))}
									</div>
									<div className="flex flex-wrap items-center gap-2">
										<Button
											type="button"
											size="sm"
											disabled={selectedProfileKeys.length === 0}
											onClick={applyProfileSelection}
											data-testid="profile-adoption-apply"
											className="min-h-11"
										>
											<CheckIcon className="size-3.5" />
											Apply selected profile details
										</Button>
										<Button type="button" size="sm" variant="ghost" onClick={() => setProfileDismissed(true)} className="min-h-11">
											Continue without profile
										</Button>
									</div>
								</>
							) : (
								<ProfileDraftEditor
									fields={profileDraft}
									onChange={updateProfileDraft}
									onReset={() => {
										setProfileApplied(false);
										setProfileDraft({});
									}}
								/>
							)}
						</div>
					)}
				</div>
			)}

			{step === 3 && preview && (
				<div data-testid="goal-wizard-step-3" className="space-y-4">
					<div className="rounded-xl border border-border/60 bg-background/60 p-4 space-y-3">
						<div className="flex flex-wrap items-start justify-between gap-3">
							<div className="space-y-0.5">
								<h3 className="text-sm font-semibold text-foreground">Review your plan before saving</h3>
								<p className="text-xs text-muted-foreground">
									{preview.nodes.length} topic{preview.nodes.length === 1 ? "" : "s"} ·{" "}
									{preview.nodes.reduce((sum, node) => sum + (node.estimatedMinutes || 0), 0)} min total · edit topics,
									order, time and activities before takeover.
								</p>
							</div>
							<label className="space-y-1 text-xs">
								<span className="font-medium text-muted-foreground">Section title</span>
								<input
									type="text"
									value={preview.modules[0]?.title ?? "Core Topics"}
									onChange={(event) => updateModuleTitle(event.target.value)}
									className="min-h-11 w-52 rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
								/>
							</label>
						</div>
						<div data-testid="plan-preview" className="space-y-2">
							{preview.nodes.map((node, index) => (
								<div
									key={node.id}
									data-testid={`plan-node-${index}`}
									className="rounded-lg border border-border/60 bg-card p-3 space-y-2"
								>
									<div className="flex flex-wrap items-end gap-2">
										<label className="min-w-0 flex-1 space-y-1 text-[11px]">
											<span className="font-medium text-muted-foreground">Topic {index + 1}</span>
											<input
												type="text"
												data-testid={`plan-node-title-${index}`}
												value={node.title}
												onChange={(event) => updatePreviewNode(node.id, { title: event.target.value })}
												className="min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
											/>
										</label>
										<label className="w-28 space-y-1 text-[11px]">
											<span className="font-medium text-muted-foreground">Minutes</span>
											<input
												type="number"
												min={5}
												max={480}
												data-testid={`plan-node-minutes-${index}`}
												value={node.estimatedMinutes}
												onChange={(event) =>
													updatePreviewNode(node.id, {
														estimatedMinutes: Math.max(5, Math.round(Number(event.target.value) || 5)),
													})
												}
												className="min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
											/>
										</label>
										<div className="flex items-center gap-1">
											<Button
												type="button"
												size="icon"
												variant="outline"
												aria-label={`Move topic ${index + 1} up`}
												data-testid={`plan-node-up-${index}`}
												disabled={index === 0}
												onClick={() => movePreviewNode(index, -1)}
												className="size-11"
											>
												<ChevronUpIcon className="size-4" />
											</Button>
											<Button
												type="button"
												size="icon"
												variant="outline"
												aria-label={`Move topic ${index + 1} down`}
												data-testid={`plan-node-down-${index}`}
												disabled={index === preview.nodes.length - 1}
												onClick={() => movePreviewNode(index, 1)}
												className="size-11"
											>
												<ChevronDownIcon className="size-4" />
											</Button>
											<Button
												type="button"
												size="icon"
												variant="ghost"
												aria-label={`Remove topic ${index + 1}`}
												data-testid={`plan-node-remove-${index}`}
												onClick={() => removePreviewNode(node.id)}
												className="size-11 text-muted-foreground hover:text-destructive"
											>
												<Trash2Icon className="size-4" />
											</Button>
										</div>
									</div>
									<label className="block space-y-1 text-[11px]">
										<span className="font-medium text-muted-foreground">Learning activities (comma-separated)</span>
										<input
											type="text"
											data-testid={`plan-node-operators-${index}`}
											value={node.operators.join(", ")}
											onChange={(event) =>
												updatePreviewNode(node.id, {
													operators: event.target.value
														.split(",")
														.map((item) => item.trim())
														.filter(Boolean),
												})
											}
											placeholder="explain, apply, practice"
											className="min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
										/>
									</label>
								</div>
							))}
						</div>
						<div className="flex flex-wrap items-end gap-2">
							<label className="min-w-0 flex-1 space-y-1 text-xs">
								<span className="font-medium text-muted-foreground">Add a topic</span>
								<input
									type="text"
									data-testid="plan-add-topic-input"
									value={newTopic}
									onChange={(event) => setNewTopic(event.target.value)}
									onKeyDown={(event) => {
										if (event.key === "Enter") {
											event.preventDefault();
											addPreviewNode();
										}
									}}
									placeholder="Next topic"
									className="min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
								/>
							</label>
							<Button
								type="button"
								size="sm"
								variant="outline"
								data-testid="plan-add-topic"
								disabled={!newTopic.trim()}
								onClick={addPreviewNode}
								className="min-h-11"
							>
								<PlusIcon className="size-3.5" />
								Add topic
							</Button>
						</div>
					</div>
					{profileApplied && Object.keys(profileDraft).length > 0 && (
						<p className="text-xs text-muted-foreground">
							Selected learning-profile details are attached once to this goal and stay editable in the goal snapshot.
						</p>
					)}
				</div>
			)}

			<div className="flex flex-wrap items-center gap-2">
				{step > 1 && (
					<Button
						type="button"
						size="sm"
						variant="ghost"
						disabled={creating !== null}
						data-testid="goal-wizard-back"
						onClick={() => selectStep((step - 1) as WizardStep)}
						className="min-h-11"
					>
						<ArrowLeftIcon className="size-3.5" />
						Back
					</Button>
				)}
				{step < 3 ? (
					<Button
						type="button"
						size="sm"
						disabled={creating !== null || uploadingMaterials}
						data-testid="goal-wizard-next"
						onClick={() => selectStep((step + 1) as WizardStep)}
						className="min-h-11 gap-1.5"
					>
						{step === 1 ? "Continue to material & date" : "Review plan"}
						<ArrowRightIcon className="size-3.5" />
					</Button>
				) : (
					<>
						<Button
							type="button"
							size="sm"
							disabled={creating !== null || uploadingMaterials}
							data-testid="goal-wizard-save-plan"
							onClick={() => void submit("plan")}
							className="min-h-11 gap-1.5"
						>
							<CheckIcon className="size-3.5" />
							{creating === "plan" ? "Creating…" : "Save reviewed plan"}
						</Button>
						{aiCoachReady !== false && (
							<Button
								type="button"
								size="sm"
								variant="outline"
								disabled={creating !== null || uploadingMaterials}
								data-testid="goal-wizard-coach"
								onClick={() => void submit("coach")}
								className="min-h-11 gap-1.5"
							>
								<SparklesIcon className="size-3.5" />
								{creating === "coach" ? "Creating…" : "Continue to AI Study Plan Coach"}
							</Button>
						)}
						<Button
							type="button"
							size="sm"
							variant="outline"
							disabled={creating !== null || uploadingMaterials}
							data-testid="goal-wizard-manual"
							onClick={() => void submit("manual")}
							className="min-h-11"
						>
							{creating === "manual" ? "Creating…" : "Build Manually Instead"}
						</Button>
					</>
				)}
				<Button type="button" size="sm" variant="ghost" onClick={onCancel} disabled={creating !== null} className="min-h-11">
					Cancel
				</Button>
			</div>
		</form>
	);
}

function ProfileDraftEditor({
	fields,
	onChange,
	onReset,
}: {
	fields: GoalAdoptedProfileFields;
	onChange: (patch: Partial<GoalAdoptedProfileFields>) => void;
	onReset: () => void;
}) {
	const keys = GOAL_PROFILE_FIELD_KEYS.filter((key) => {
		const value = fields[key];
		return Array.isArray(value) ? value.length > 0 : value !== undefined && value !== "";
	});
	const textKeys = ["subjectName", "strengths", "difficulties", "targetGrade", "instructions", "freeformNotes"] as const;
	return (
		<div data-testid="profile-adoption-draft" className="space-y-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<p className="text-xs font-medium text-foreground">Applied profile details (editable one-time copy)</p>
				<Button type="button" size="sm" variant="ghost" onClick={onReset} className="min-h-11">
					Change selection
				</Button>
			</div>
			<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
				{keys.map((key) => {
					if (key === "subjectId") {
						return (
							<div key={key} className="rounded-lg border border-border/50 bg-card px-3 py-2 text-xs">
								<span className="block font-medium text-foreground">{GOAL_PROFILE_FIELD_LABELS[key]}</span>
								<span className="text-muted-foreground">{fields.subjectId}</span>
							</div>
						);
					}
					if ((textKeys as readonly string[]).includes(key)) {
						const textKey = key as (typeof textKeys)[number];
						return (
							<label key={key} className="space-y-1 text-xs">
								<span className="font-medium text-muted-foreground">{GOAL_PROFILE_FIELD_LABELS[key]}</span>
								<input
									type="text"
									data-testid={`profile-draft-${key}`}
									value={fields[textKey] ?? ""}
									onChange={(event) => onChange({ [textKey]: event.target.value } as Partial<GoalAdoptedProfileFields>)}
									className="min-h-11 w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
								/>
							</label>
						);
					}
					if (key === "explanationDepth") {
						return (
							<label key={key} className="space-y-1 text-xs">
								<span className="font-medium text-muted-foreground">{GOAL_PROFILE_FIELD_LABELS[key]}</span>
								<select
									data-testid={`profile-draft-${key}`}
									value={fields.explanationDepth ?? ""}
									onChange={(event) => onChange({ explanationDepth: event.target.value as GoalAdoptedProfileFields["explanationDepth"] })}
									className="min-h-11 w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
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
									data-testid={`profile-draft-${key}`}
									value={fields.hintStyle ?? ""}
									onChange={(event) => onChange({ hintStyle: event.target.value as GoalAdoptedProfileFields["hintStyle"] })}
									className="min-h-11 w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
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
									data-testid={`profile-draft-${key}`}
									value={fields.dailyGoalMinutes ?? ""}
									onChange={(event) =>
										onChange({ dailyGoalMinutes: event.target.value ? Number(event.target.value) : undefined })
									}
									className="min-h-11 w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground"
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
										const checked = (fields.learningGoals ?? []).includes(goal);
										return (
											<label key={goal} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-border/60 bg-card px-3 py-1.5 text-xs">
												<input
													type="checkbox"
													checked={checked}
													onChange={(event) =>
														onChange({
															learningGoals: event.target.checked
																? [...(fields.learningGoals ?? []), goal]
																: (fields.learningGoals ?? []).filter((item) => item !== goal),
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
		</div>
	);
}
