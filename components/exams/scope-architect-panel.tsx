"use client";

/**
 * Interactive AI Study Plan Coach (replaces the old 3-box Scope Architect form).
 *
 * Designed as a calm, natural student conversation:
 * - Warm contextual greeting matching the student's actual exam & subject
 * - Inline drag-and-drop / attach for syllabus PDFs, lecture slides, images, or notes
 * - Interactive multi-turn dialogue with 1-tap quick-reply chips (great on iPad)
 * - Live editable Draft Study Plan preview with ONE clear primary CTA: "Save Study Plan"
 * - Single collapsible manual topic/rules editor (works offline with zero AI required)
 */

import { useEffect, useMemo, useRef, useState } from "react";
import {
	CheckCircle2Icon,
	ChevronDownIcon,
	FileTextIcon,
	PaperclipIcon,
	PlusIcon,
	SendIcon,
	SettingsIcon,
	SparklesIcon,
	XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { uploadAttachmentFile } from "@/components/attachment-staging";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import type { GoalWithReadiness, LearningGoal, ScopeCoachDraftPlan, ScopeCoachMessage } from "@/src/core";
import { cn } from "@/lib/utils";

function subjectTopicPlaceholders(subject: string): string {
	const s = subject.trim().toLowerCase();
	if (s.includes("bio")) return "Cell Membrane & Transport\nCellular Respiration\nGene Expression\nMitosis & Meiosis";
	if (s.includes("chem")) return "Atomic Structure\nChemical Bonding\nStoichiometry\nReaction Kinetics";
	if (s.includes("phys")) return "Kinematics\nNewton's Laws\nWork & Energy\nMomentum";
	if (s.includes("hist")) return "Causes & Context\nKey Primary Sources\nTurning Points\nLong-Term Impact";
	if (s.includes("calc") || s.includes("math")) return "Integration by Parts\nImproper Integrals\nSeries Convergence\nTaylor Series";
	return "Topic 1\nTopic 2\nTopic 3";
}

function buildStarterGreeting(goal: LearningGoal): ScopeCoachMessage {
	const dateLine =
		goal.kind === "exam" && goal.examDate
			? ` Your exam date is set for ${goal.examDate}, so I'll pace everything to fit.`
			: "";
	return {
		id: "coach_welcome",
		role: "assistant",
		at: goal.createdAt,
		content:
			goal.materials.length > 0
				? `I see you've attached ${goal.materials.map((m) => m.filename).join(", ")} for **${goal.title}**.${dateLine} Tell me if any chapters are excluded, what aids are allowed, or click "Draft Study Plan" whenever you're ready.`
				: `Let's build your study plan for **${goal.title}** (${goal.subject}).${dateLine} You can drop in a syllabus, lecture slides, or photos of your notes — or just tell me roughly what chapters and question types will be on the exam.`,
		suggestedReplies:
			goal.materials.length > 0
				? [
						"Draft my study plan from these materials",
						"Let's clarify excluded chapters & allowed aids first",
					]
				: [
						"I'm not sure of the exact topics yet — ask me a few questions",
						"Focus on problem-solving and exam-style questions",
						"No calculator allowed, closed-book exam",
					],
	};
}

export function ScopeArchitectPanel({
	goal,
	onUpdated,
	onPlanSaved,
}: {
	goal: LearningGoal;
	onUpdated: (next: GoalWithReadiness) => void;
	onPlanSaved?: () => void;
}) {
	const { open: openSettings } = useSettingsDialog();
	const fileInputRef = useRef<HTMLInputElement>(null);
	const chatEndRef = useRef<HTMLDivElement>(null);

	const [uploading, setUploading] = useState(false);
	const [dragOver, setDragOver] = useState(false);
	const [busy, setBusy] = useState<string | null>(null);
	const [composerText, setComposerText] = useState("");
	const [pendingNotes, setPendingNotes] = useState<string[]>([]);
	const [statusMessage, setStatusMessage] = useState<string | null>(null);
	const [needsAiSetup, setNeedsAiSetup] = useState(false);
	const [warnings, setWarnings] = useState<string[]>([]);

	// Editable draft plan (mirrors goal.draftPlan when coach proposes one)
	const [draft, setDraft] = useState<ScopeCoachDraftPlan | null>(goal.draftPlan ?? null);
	const [mobilePane, setMobilePane] = useState<"chat" | "draft">("chat");
	const [lastRemovedNode, setLastRemovedNode] = useState<{
		node: ScopeCoachDraftPlan["nodes"][number];
		index: number;
	} | null>(null);
	const [closedBookDraft, setClosedBookDraft] = useState<boolean>(() => {
		const initialAids = goal.draftPlan?.scopeContract.permittedAids ?? [];
		const fmt = goal.draftPlan?.scopeContract.examFormat ?? "";
		return (
			(initialAids.length === 0 && /closed[- ]book/i.test(fmt)) ||
			(initialAids.length > 0 && initialAids.every((a) => /closed[- ]book/i.test(a)))
		);
	});
	const [newDraftTopicTitle, setNewDraftTopicTitle] = useState("");
	const [newAidInput, setNewAidInput] = useState("");
	const [newExcludedInput, setNewExcludedInput] = useState("");

	// Single collapsible manual editor (works offline / without AI key)
	const [manualOpen, setManualOpen] = useState(false);
	const initialTopicsList =
		goal.scopeContract.includedTopics.length > 0
			? goal.scopeContract.includedTopics
			: (goal.draftPlan?.nodes.map((n) => n.title) ?? []);
	const initialExcludedList =
		goal.scopeContract.excludedTopics.length > 0
			? goal.scopeContract.excludedTopics
			: (goal.draftPlan?.scopeContract.excludedTopics ?? []);
	const initialAidsList =
		goal.scopeContract.permittedAids.length > 0
			? goal.scopeContract.permittedAids
			: (goal.draftPlan?.scopeContract.permittedAids ?? []);
	const [manualTopics, setManualTopics] = useState(initialTopicsList.join("\n"));
	const [excludedText, setExcludedText] = useState(initialExcludedList.join("\n"));
	const [aidsChips, setAidsChips] = useState<string[]>(initialAidsList);
	const [manualAidInput, setManualAidInput] = useState("");
	const [examDateDraft, setExamDateDraft] = useState(goal.examDate ?? "");

	useEffect(() => {
		const nextDraft = goal.draftPlan ?? null;
		setDraft(nextDraft);
		setLastRemovedNode(null);
		const draftAids = nextDraft?.scopeContract.permittedAids ?? [];
		const draftFmt = nextDraft?.scopeContract.examFormat ?? "";
		setClosedBookDraft(
			(draftAids.length === 0 && /closed[- ]book/i.test(draftFmt)) ||
				(draftAids.length > 0 && draftAids.every((a) => /closed[- ]book/i.test(a))),
		);
		const topicsSrc =
			goal.scopeContract.includedTopics.length > 0
				? goal.scopeContract.includedTopics
				: (nextDraft?.nodes.map((n) => n.title) ?? []);
		const excludedSrc =
			goal.scopeContract.excludedTopics.length > 0
				? goal.scopeContract.excludedTopics
				: (nextDraft?.scopeContract.excludedTopics ?? []);
		const aidsSrc =
			goal.scopeContract.permittedAids.length > 0
				? goal.scopeContract.permittedAids
				: draftAids.filter((a) => !/closed[- ]book/i.test(a));
		setManualTopics(topicsSrc.join("\n"));
		setExcludedText(excludedSrc.join("\n"));
		setAidsChips(aidsSrc);
		setExamDateDraft(goal.examDate ?? "");
	}, [goal.id, goal.updatedAt, goal.draftPlan, goal.scopeContract, goal.examDate]);

	const messages = useMemo<ScopeCoachMessage[]>(() => {
		const saved = goal.coachMessages ?? [];
		if (saved.length > 0) return saved;
		return [buildStarterGreeting(goal)];
	}, [goal]);

	const latestAssistantReplies = useMemo(() => {
		const last = messages.at(-1);
		if (!last || last.role !== "assistant") return [];
		return last.suggestedReplies ?? [];
	}, [messages]);

	async function handleFileUpload(files: FileList | null) {
		if (!files || files.length === 0) return;
		setUploading(true);
		setStatusMessage(null);
		setWarnings([]);
		try {
			const uploadedNames: string[] = [];
			const textNotes: string[] = [];
			for (const file of Array.from(files)) {
				const lower = file.name.toLowerCase();
				if (lower.endsWith(".txt") || lower.endsWith(".md") || file.type === "text/plain" || file.type === "text/markdown") {
					const text = (await file.text()).trim();
					if (text) {
						textNotes.push(`Attached notes (${file.name}):\n${text.slice(0, 8000)}`);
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
			if (textNotes.length > 0) {
				setPendingNotes((prev) => [...prev, ...textNotes]);
			}
			if (uploadedNames.length > 0) {
				setStatusMessage(`Added ${uploadedNames.join(", ")}. Ask the coach to build your plan whenever you're ready.`);
			}
		} catch (err) {
			setStatusMessage(err instanceof Error ? err.message : "Could not upload file.");
		} finally {
			setUploading(false);
			if (fileInputRef.current) fileInputRef.current.value = "";
		}
	}

	async function sendCoachMessage(text: string, forceDraft = false) {
		const combined = [text.trim(), ...pendingNotes].filter(Boolean).join("\n\n");
		if (!combined) return;
		setBusy(forceDraft ? "draft" : "chat");
		setStatusMessage(null);
		setNeedsAiSetup(false);
		setWarnings([]);
		try {
			const res = await fetch(`/api/goals/${encodeURIComponent(goal.id)}/architect`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					action: "coach_chat",
					message: combined,
					forceDraft,
					attachments: goal.materials.map((m) => m.filename),
				}),
			});
			const data = (await res.json().catch(() => ({}))) as GoalWithReadiness & {
				error?: string;
				code?: string;
				warnings?: string[];
			};
			if (!res.ok) {
				if (res.status === 503 || data.code === "models_not_configured" || data.code === "provider_key_missing") {
					setNeedsAiSetup(true);
					setStatusMessage(
						"To chat with the AI Study Plan Coach, connect an AI provider in Settings — or build your plan right away using the manual topic list below.",
					);
				} else {
					setStatusMessage(data.error ?? "The Study Plan Coach couldn't reply right now. Please try again.");
				}
				return;
			}
			setComposerText("");
			setPendingNotes([]);
			onUpdated({ goal: data.goal, readiness: data.readiness });
			if (data.goal.draftPlan) setDraft(data.goal.draftPlan);
			if (Array.isArray(data.warnings) && data.warnings.length > 0) setWarnings(data.warnings);
			requestAnimationFrame(() => chatEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
		} finally {
			setBusy(null);
		}
	}

	async function saveDraftPlan() {
		if (!draft || draft.nodes.length === 0) return;
		setBusy("apply_draft");
		setStatusMessage(null);
		try {
			const res = await fetch(`/api/goals/${encodeURIComponent(goal.id)}/architect`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ action: "apply_draft", draft }),
			});
			const data = (await res.json().catch(() => ({}))) as GoalWithReadiness & { error?: string };
			if (!res.ok) {
				setStatusMessage(data.error ?? "Could not save study plan.");
				return;
			}
			onUpdated({ goal: data.goal, readiness: data.readiness });
			setDraft(null);
			setStatusMessage("Study plan saved! Opening your roadmap…");
			onPlanSaved?.();
		} finally {
			setBusy(null);
		}
	}

	async function saveManualPlan() {
		const topics = manualTopics
			.split("\n")
			.map((s) => s.trim())
			.filter(Boolean);
		const excludedTopics = excludedText
			.split("\n")
			.map((s) => s.trim())
			.filter(Boolean);
		setBusy("generate_manual");
		setStatusMessage(null);
		try {
			if (goal.kind === "exam" && examDateDraft !== (goal.examDate ?? "")) {
				await fetch(`/api/goals/${encodeURIComponent(goal.id)}`, {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ examDate: examDateDraft || null }),
				});
			}
			const res = await fetch(`/api/goals/${encodeURIComponent(goal.id)}/architect`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					action: "generate_manual",
					topics,
					excludedTopics,
					permittedAids: aidsChips,
				}),
			});
			const data = (await res.json().catch(() => ({}))) as GoalWithReadiness & { error?: string };
			if (!res.ok) {
				setStatusMessage(data.error ?? "Could not save topic list.");
				return;
			}
			onUpdated({ goal: data.goal, readiness: data.readiness });
			setStatusMessage("Study plan saved from your topic list!");
			onPlanSaved?.();
		} finally {
			setBusy(null);
		}
	}

	function removeDraftNode(nodeId: string) {
		if (!draft) return;
		const idx = draft.nodes.findIndex((n) => n.id === nodeId);
		const removed = idx >= 0 ? draft.nodes[idx]! : null;
		const nextNodes = draft.nodes
			.filter((n) => n.id !== nodeId)
			.map((n) => ({ ...n, prerequisites: n.prerequisites.filter((p) => p !== nodeId) }));
		if (removed) setLastRemovedNode({ node: removed, index: idx });
		setDraft({
			...draft,
			nodes: nextNodes,
			scopeContract: {
				...draft.scopeContract,
				includedTopics: nextNodes.map((n) => n.title),
			},
		});
	}

	function undoRemoveDraftNode() {
		if (!draft || !lastRemovedNode) return;
		const nextNodes = [...draft.nodes];
		nextNodes.splice(Math.min(lastRemovedNode.index, nextNodes.length), 0, lastRemovedNode.node);
		setDraft({
			...draft,
			nodes: nextNodes,
			scopeContract: {
				...draft.scopeContract,
				includedTopics: nextNodes.map((n) => n.title),
			},
		});
		setLastRemovedNode(null);
	}

	function toggleDraftOptional(nodeId: string, nextOptional?: boolean) {
		if (!draft) return;
		setDraft({
			...draft,
			nodes: draft.nodes.map((n) =>
				n.id === nodeId ? { ...n, optional: typeof nextOptional === "boolean" ? nextOptional : !n.optional } : n,
			),
		});
	}

	function addDraftTopic() {
		if (!draft) return;
		const title = newDraftTopicTitle.trim();
		if (!title) return;
		const targetModuleId = draft.modules.at(-1)?.id ?? "core";
		const modules =
			draft.modules.length > 0 ? draft.modules : [{ id: "core", title: "1. Core Topics", order: 0 }];
		const id = `draft_custom_${Date.now()}`;
		const nextNodes = [
			...draft.nodes,
			{
				id,
				moduleId: targetModuleId,
				title,
				description: `Study and practice ${title}.`,
				operators: ["explain", "apply"],
				prerequisites: [],
				competencyIds: [],
				estimatedMinutes: 25,
			},
		];
		setDraft({
			...draft,
			modules,
			nodes: nextNodes,
			scopeContract: {
				...draft.scopeContract,
				includedTopics: nextNodes.map((n) => n.title),
			},
		});
		setNewDraftTopicTitle("");
	}

	function addDraftExcluded() {
		if (!draft) return;
		const v = newExcludedInput.trim();
		if (!v || draft.scopeContract.excludedTopics.includes(v)) {
			setNewExcludedInput("");
			return;
		}
		setDraft({
			...draft,
			scopeContract: {
				...draft.scopeContract,
				excludedTopics: [...draft.scopeContract.excludedTopics, v],
			},
		});
		setNewExcludedInput("");
	}

	function addDraftAid() {
		if (!draft) return;
		const v = newAidInput.trim();
		if (!v || draft.scopeContract.permittedAids.includes(v)) {
			setNewAidInput("");
			return;
		}
		setDraft({
			...draft,
			scopeContract: {
				...draft.scopeContract,
				permittedAids: [...draft.scopeContract.permittedAids, v],
			},
		});
		setNewAidInput("");
	}

	function handleQuickReply(reply: string) {
		if (draft && draft.nodes.length > 0 && /^\s*save study plan\s*$/i.test(reply)) {
			void saveDraftPlan();
			return;
		}
		void sendCoachMessage(reply, reply.toLowerCase().includes("draft my study plan"));
	}

	const hasExistingPlan = goal.nodes.length > 0;
	const attachedNamesSet = useMemo(() => new Set(goal.materials.map((m) => m.filename)), [goal.materials]);
	const hasProposedPlanChip = useMemo(() => messages.some((m) => Boolean(m.proposedPlan)), [messages]);
	const displayPermittedAids = useMemo(
		() => (draft?.scopeContract.permittedAids ?? []).filter((a) => !/closed[- ]book/i.test(a)),
		[draft],
	);

	return (
		<div className="space-y-4 font-sans" data-testid="study-plan-coach">
			{/* Single Unified 3-Step Strip — on <lg Steps 2 & 3 double as the active view switcher (zero duplicate nav rows & always synced!) */}
			<div className="flex flex-wrap items-center justify-between gap-3">
				<ol aria-label="Study plan setup steps" className="flex flex-wrap items-center gap-1.5 text-xs">
					<li className="inline-flex min-h-9 lg:min-h-7 items-center gap-1.5 rounded-full border border-border/60 bg-card px-2.5 py-1 text-muted-foreground">
						<CheckCircle2Icon className="size-3.5 text-[#22c55e]" />
						<span>1. Exam details</span>
					</li>
					<li aria-hidden="true" className="text-muted-foreground/50">→</li>
					<li>
						{draft ? (
							<button
								type="button"
								onClick={() => setMobilePane("chat")}
								aria-current={mobilePane === "chat" ? "step" : undefined}
								className={cn(
									"inline-flex min-h-10 lg:min-h-7 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-full border px-3 py-1 font-medium transition-colors lg:cursor-default",
									mobilePane === "chat"
										? "max-lg:border-foreground/60 max-lg:bg-accent max-lg:text-foreground lg:border-border/60 lg:bg-card lg:text-muted-foreground"
										: "border-border/60 bg-card text-muted-foreground hover:text-foreground",
								)}
							>
								<CheckCircle2Icon className="size-3.5 text-[#22c55e] hidden lg:inline" />
								<span>2. Shape with Coach</span>
							</button>
						) : (
							<span className="inline-flex min-h-9 lg:min-h-7 items-center gap-1.5 rounded-full border border-foreground/50 bg-accent px-2.5 py-1 font-medium text-foreground">
								<span>2. Shape with Coach</span>
							</span>
						)}
					</li>
					<li aria-hidden="true" className="text-muted-foreground/50">→</li>
					<li>
						{draft ? (
							<button
								type="button"
								onClick={() => setMobilePane("draft")}
								aria-current={mobilePane === "draft" ? "step" : undefined}
								className={cn(
									"inline-flex min-h-10 lg:min-h-7 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-full border px-3 py-1 font-medium transition-colors lg:cursor-default",
									mobilePane === "draft"
										? "border-foreground/60 bg-accent text-foreground"
										: "max-lg:border-border/70 max-lg:bg-card max-lg:text-foreground max-lg:hover:bg-accent lg:border-foreground/50 lg:bg-accent lg:text-foreground",
								)}
							>
								<span>
									3. Review Draft ({draft.nodes.length})
									<span className="hidden lg:inline"> &amp; Save</span>
								</span>
							</button>
						) : (
							<span className="inline-flex min-h-9 lg:min-h-7 items-center gap-1.5 rounded-full border border-border/60 bg-card px-2.5 py-1 font-medium text-muted-foreground">
								<span>3. Review &amp; Save Plan</span>
							</span>
						)}
					</li>
				</ol>
			</div>
			{/* Status / AI Setup Banner */}
			{statusMessage && (
				<div
					role="status"
					className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-card px-4 py-3 text-sm text-foreground"
				>
					<span>{statusMessage}</span>
					<div className="flex items-center gap-2">
						{needsAiSetup && (
							<Button
								type="button"
								size="xs"
								variant="outline"
								onClick={() => openSettings("keys")}
								className="gap-1.5"
							>
								<SettingsIcon className="size-3.5" />
								<span>Connect AI in Settings</span>
							</Button>
						)}
						{needsAiSetup && !manualOpen && (
							<Button type="button" size="xs" onClick={() => setManualOpen(true)}>
								Enter Topics Manually
							</Button>
						)}
					</div>
				</div>
			)}

			{warnings.length > 0 && (
				<div role="status" className="rounded-xl border border-border/70 bg-card px-4 py-3 text-xs text-muted-foreground space-y-1">
					<p className="font-medium text-foreground">Notes about your uploaded files:</p>
					<ul className="space-y-0.5">
						{warnings.map((w, i) => (
							<li key={i}>• {w}</li>
						))}
					</ul>
				</div>
			)}

			{/* Main 2-Column Coach Layout on Desktop (clean single-pane switcher on iPad <lg, zero nested scroll clash!) */}
			<div className={cn("grid grid-cols-1 gap-5 items-start", draft ? "lg:grid-cols-[1.08fr_1fr]" : "")}>
				{/* LEFT / PRIMARY: Interactive AI Study Plan Coach Chat */}
				<section
					onDragOver={(e) => {
						e.preventDefault();
						setDragOver(true);
					}}
					onDragLeave={() => setDragOver(false)}
					onDrop={(e) => {
						e.preventDefault();
						setDragOver(false);
						void handleFileUpload(e.dataTransfer.files);
					}}
					className={cn(
						"flex flex-col rounded-2xl border bg-card/90 overflow-hidden transition-colors",
						dragOver ? "border-foreground bg-accent/20" : "border-border/60",
						draft && mobilePane === "draft" && "max-lg:hidden",
					)}
				>
					{/* Coach Header + Uploaded Material Chips */}
					<div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/50 px-5 py-3.5">
						<div className="flex items-center gap-2.5 min-w-0">
							<div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-foreground">
								<SparklesIcon className="size-4" />
							</div>
							<div className="min-w-0">
								<h2 className="text-sm font-semibold text-foreground">AI Study Plan Coach</h2>
								<p className="text-xs text-muted-foreground truncate">
									{hasExistingPlan
										? "Chat anytime to refine topics, add slides, or adjust exam rules."
										: "Chat together or drop in your syllabus to shape a tailored study plan."}
								</p>
							</div>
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
								size="xs"
								variant="outline"
								disabled={uploading}
								onClick={() => fileInputRef.current?.click()}
								className="min-h-10 lg:min-h-8 gap-1.5"
							>
								<PaperclipIcon className="size-3.5" />
								<span>{uploading ? "Reading file…" : "Add Syllabus / Slides"}</span>
							</Button>
						</div>
					</div>

					{/* Attached Material Chips (shown cleanly inline when present) */}
					{goal.materials.length > 0 && (
						<div className="flex flex-wrap items-center gap-2 border-b border-border/40 bg-background/40 px-5 py-2.5">
							<span className="text-xs text-muted-foreground">Attached:</span>
							{goal.materials.map((mat) => (
								<span
									key={mat.attachmentId}
									className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-card px-2.5 py-1 text-xs text-foreground"
								>
									<FileTextIcon className="size-3 text-muted-foreground shrink-0" />
									<span className="max-w-[14rem] truncate font-medium">{mat.filename}</span>
									<span className="text-muted-foreground">
										({mat.pageCount}p)
									</span>
								</span>
							))}
						</div>
					)}

					{/* Conversation Thread (page scrolls naturally on iPad; bounded scroll only on Desktop side-by-side) */}
					<div className="lg:max-h-[480px] flex-1 lg:overflow-y-auto px-5 py-4 space-y-3.5">
						{messages.map((msg) => {
							const isUser = msg.role === "user";
							return (
								<div
									key={msg.id}
									className={cn("flex", isUser ? "justify-end" : "justify-start")}
								>
									<div
										className={cn(
											"max-w-[92%] rounded-2xl px-4 py-3 text-sm leading-relaxed space-y-2",
											isUser
												? "bg-accent text-foreground"
												: "border border-border/50 bg-background/70 text-foreground",
										)}
									>
										{(() => {
											const uniqueInline = (msg.attachments ?? []).filter((name) => !attachedNamesSet.has(name));
											if (!isUser || uniqueInline.length === 0) return null;
											return (
												<div className="flex flex-wrap gap-1.5">
													{uniqueInline.map((name) => (
														<span
															key={name}
															className="inline-flex items-center gap-1 rounded-md bg-background/60 px-2 py-0.5 text-[11px] text-muted-foreground"
														>
															<FileTextIcon className="size-3 shrink-0" />
															<span className="max-w-[14rem] truncate">{name}</span>
														</span>
													))}
												</div>
											);
										})()}
										<p className="whitespace-pre-wrap">{msg.content.replace(/\*\*/g, "")}</p>
										{msg.proposedPlan && (
											<button
												type="button"
												onClick={() => setMobilePane("draft")}
												className="inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-accent/70 px-3 py-1.5 text-left text-xs font-medium text-foreground transition-colors hover:bg-accent"
											>
												<CheckCircle2Icon className="size-3.5 shrink-0 text-[#22c55e]" />
												<span>
													Draft ready: {msg.proposedPlan.nodes.length} topics across{" "}
													{msg.proposedPlan.modules.length} sections
													<span className="lg:hidden"> — Review Draft →</span>
												</span>
											</button>
										)}
									</div>
								</div>
							);
						})}

						{/* 1-Tap Quick Replies from Coach */}
						{latestAssistantReplies.length > 0 && busy === null && (
							<div className="flex flex-wrap gap-2 pt-1">
								{latestAssistantReplies.map((reply) => {
									const isSaveAction = Boolean(draft && draft.nodes.length > 0 && /^\s*save study plan\s*$/i.test(reply));
									return (
										<button
											key={reply}
											type="button"
											onClick={() => handleQuickReply(reply)}
											className={cn(
												"inline-flex items-center gap-1.5 min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-full border px-3.5 py-1.5 text-left text-xs font-medium transition-colors",
												isSaveAction
													? "border-foreground/60 bg-accent text-foreground hover:bg-accent/80"
													: "border-border/80 bg-background/70 text-foreground hover:border-foreground/50 hover:bg-accent",
											)}
										>
											{isSaveAction && <CheckCircle2Icon className="size-3.5 shrink-0 text-[#22c55e]" />}
											<span>{reply}</span>
										</button>
									);
								})}
							</div>
						)}
						<div ref={chatEndRef} />
					</div>

					{/* Single calm Review Draft bar on <lg only when no inline draft chip exists in messages */}
					{draft && !hasProposedPlanChip && (
						<div className="border-t border-border/50 bg-background/60 px-4 py-2.5 flex items-center justify-between gap-2 lg:hidden">
							<span className="text-xs text-muted-foreground">
								Your {draft.nodes.length}-topic draft is ready to inspect
							</span>
							<Button
								type="button"
								size="xs"
								variant="outline"
								onClick={() => setMobilePane("draft")}
								className="min-h-9 gap-1"
							>
								<span>Review Draft →</span>
							</Button>
						</div>
					)}

					{/* Natural Chat Composer */}
					<form
						onSubmit={(e) => {
							e.preventDefault();
							void sendCoachMessage(composerText);
						}}
						className="border-t border-border/50 bg-background/50 p-3.5 space-y-2.5"
					>
						<div className="flex items-end gap-2">
							<textarea
								rows={2}
								value={composerText}
								onChange={(e) => setComposerText(e.target.value)}
								onKeyDown={(e) => {
									if (e.key === "Enter" && !e.shiftKey) {
										e.preventDefault();
										if (composerText.trim() && busy === null) void sendCoachMessage(composerText);
									}
								}}
								placeholder="Tell the coach what's on the exam, what's excluded, or ask it to build a draft plan…"
								aria-label="Message Study Plan Coach"
								className="min-w-0 flex-1 resize-none rounded-xl border border-border bg-card px-3.5 py-2.5 text-sm text-foreground placeholder:text-muted-foreground/70"
							/>
							<Button
								type="submit"
								size="sm"
								disabled={busy !== null || (!composerText.trim() && pendingNotes.length === 0)}
								className="min-h-11 shrink-0 gap-1.5 px-4"
							>
								<SendIcon className="size-3.5" />
								<span>{busy === "chat" ? "Thinking…" : "Send"}</span>
							</Button>
						</div>
						<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
							<span>Drop PDFs, lecture slides, or photos anywhere in this card.</span>
							{!draft && (
								<button
									type="button"
									disabled={busy !== null}
									onClick={() =>
										void sendCoachMessage(
											composerText.trim() ||
												`Please draft a complete study plan for ${goal.title} based on our conversation and attached materials.`,
											true,
										)
									}
									className="inline-flex items-center gap-1 font-medium text-foreground hover:underline disabled:opacity-50"
								>
									<SparklesIcon className="size-3.5" />
									<span>{busy === "draft" ? "Drafting plan…" : "Draft Study Plan Now"}</span>
								</button>
							)}
						</div>
					</form>
				</section>

				{/* RIGHT: Live Editable Draft Study Plan Preview (full list visible — zero clipping!) */}
				{draft && (
					<section
						data-testid="study-plan-draft-preview"
						className={cn(
							"flex flex-col justify-between rounded-2xl border border-foreground/25 bg-card p-5 space-y-4",
							mobilePane === "chat" && "max-lg:hidden",
						)}
					>
						<div className="space-y-4">
							<div className="space-y-1.5">
								<div className="flex items-center justify-between gap-2">
									<span className="rounded-full bg-accent px-2.5 py-0.5 text-xs font-medium text-foreground">
										Draft Study Plan
									</span>
									<span className="text-xs text-muted-foreground">
										{draft.nodes.length} topics · {draft.modules.length} sections
									</span>
								</div>
								<p className="text-sm text-muted-foreground leading-relaxed">
									{draft.scopeContract.summary}
								</p>
							</div>

							{/* Undo Banner after accidental topic removal */}
							{lastRemovedNode && (
								<div
									role="status"
									className="flex items-center justify-between gap-2 rounded-xl border border-border bg-background/80 px-3 py-2 text-xs"
								>
									<span className="text-muted-foreground">
										Removed <strong className="text-foreground">{lastRemovedNode.node.title}</strong>
									</span>
									<button
										type="button"
										onClick={undoRemoveDraftNode}
										className="min-h-8 rounded-md px-2.5 py-1 font-medium text-foreground underline underline-offset-2 hover:bg-accent"
									>
										Undo
									</button>
								</div>
							)}

							{/* Full Proposed Modules & Removable/Core-Optional-Toggleable Topics (zero max-h clipping!) */}
							<div className="space-y-3.5">
								{draft.modules.map((mod) => {
									const modNodes = draft.nodes.filter((n) => n.moduleId === mod.id);
									if (modNodes.length === 0) return null;
									const modMinutes = modNodes.reduce((sum, n) => sum + (n.estimatedMinutes || 25), 0);
									return (
										<div key={mod.id} className="space-y-1.5">
											<div className="flex items-baseline justify-between gap-2">
												<p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
													{mod.title}
												</p>
												<span className="font-mono text-[11px] text-muted-foreground">~{modMinutes} min</span>
											</div>
											<ul className="space-y-1.5">
												{modNodes.map((node) => (
													<li
														key={node.id}
														className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 rounded-xl border border-border/50 bg-background/60 px-3 py-2.5 text-xs"
													>
														<div className="min-w-0 flex-1 space-y-0.5">
															<p className="font-medium text-foreground">{node.title}</p>
															<p className="text-muted-foreground">
																~{node.estimatedMinutes} min
																{node.sourceRef ? ` · ${node.sourceRef}` : ""}
															</p>
														</div>
														<div className="flex shrink-0 items-center">
															<div
																role="group"
																aria-label={`Priority for ${node.title}`}
																className="inline-flex rounded-lg border border-border/70 bg-card p-0.5"
															>
																<button
																	type="button"
																	onClick={() => toggleDraftOptional(node.id, false)}
																	aria-pressed={!node.optional}
																	className={cn(
																		"min-h-8 [@media(pointer:coarse)]:min-h-10 rounded-md px-2.5 py-0.5 text-[11px] font-medium transition-colors",
																		!node.optional
																			? "bg-accent text-foreground"
																			: "text-muted-foreground hover:text-foreground",
																	)}
																>
																	Core
																</button>
																<button
																	type="button"
																	onClick={() => toggleDraftOptional(node.id, true)}
																	aria-pressed={Boolean(node.optional)}
																	className={cn(
																		"min-h-8 [@media(pointer:coarse)]:min-h-10 rounded-md px-2.5 py-0.5 text-[11px] font-medium transition-colors",
																		node.optional
																			? "bg-accent text-foreground"
																			: "text-muted-foreground hover:text-foreground",
																	)}
																>
																	Optional
																</button>
															</div>
															<div className="ml-2.5 pl-2 border-l border-border/50">
																<button
																	type="button"
																	aria-label={`Remove ${node.title}`}
																	title={`Remove ${node.title}`}
																	onClick={() => removeDraftNode(node.id)}
																	className="flex size-10 lg:size-8 [@media(pointer:coarse)]:size-11 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-destructive"
																>
																	<XIcon className="size-3.5" />
																</button>
															</div>
														</div>
													</li>
												))}
											</ul>
										</div>
									);
								})}

								{/* Inline + Add a topic right inside Draft Plan */}
								<div className="flex items-center gap-1.5 pt-1">
									<input
										type="text"
										value={newDraftTopicTitle}
										onChange={(e) => setNewDraftTopicTitle(e.target.value)}
										onKeyDown={(e) => {
											if (e.key === "Enter") {
												e.preventDefault();
												addDraftTopic();
											}
										}}
										placeholder="Add another topic to this draft…"
										aria-label="Add a topic to draft plan"
										className="min-h-10 lg:min-h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground placeholder:text-muted-foreground/70"
									/>
									<Button
										type="button"
										size="xs"
										variant="outline"
										disabled={!newDraftTopicTitle.trim()}
										onClick={addDraftTopic}
										className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 gap-1 px-2.5"
									>
										<PlusIcon className="size-3.5" />
										<span>Add</span>
									</Button>
								</div>
							</div>

							{/* Excluded Topics & Allowed Aids as Interactive Chips (Enter-key + touch-friendly) */}
							<div className="grid grid-cols-1 gap-3 border-t border-border/50 pt-3 text-xs sm:grid-cols-2">
								<div className="space-y-1.5">
									<p className="font-medium text-muted-foreground">Excluded topics</p>
									<div className="flex flex-wrap gap-1.5">
										{draft.scopeContract.excludedTopics.map((ex) => (
											<span
												key={ex}
												className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-background px-2.5 py-1 text-foreground"
											>
												<span>{ex}</span>
												<button
													type="button"
													aria-label={`Remove excluded topic ${ex}`}
													onClick={() =>
														setDraft({
															...draft,
															scopeContract: {
																...draft.scopeContract,
																excludedTopics: draft.scopeContract.excludedTopics.filter((t) => t !== ex),
															},
														})
													}
													className="ml-0.5 flex size-5 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
												>
													<XIcon className="size-3" />
												</button>
											</span>
										))}
									</div>
									<div className="flex gap-1.5">
										<input
											type="text"
											value={newExcludedInput}
											onChange={(e) => setNewExcludedInput(e.target.value)}
											onKeyDown={(e) => {
												if (e.key === "Enter") {
													e.preventDefault();
													addDraftExcluded();
												}
											}}
											placeholder="Add excluded topic…"
											className="min-h-10 lg:min-h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1 text-xs text-foreground"
										/>
										<button
											type="button"
											onClick={addDraftExcluded}
											aria-label="Add excluded topic"
											className="flex size-10 lg:size-8 [@media(pointer:coarse)]:size-11 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground hover:bg-accent hover:text-foreground"
										>
											<PlusIcon className="size-3.5" />
										</button>
									</div>
								</div>

								<div className="space-y-1.5">
									<div className="flex items-center justify-between gap-2">
										<p className="font-medium text-muted-foreground">Exam aids</p>
										<label className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground cursor-pointer">
											<input
												type="checkbox"
												checked={closedBookDraft}
												onChange={(e) => {
													const next = e.target.checked;
													setClosedBookDraft(next);
													if (next) {
														setDraft({
															...draft,
															scopeContract: {
																...draft.scopeContract,
																permittedAids: [],
															},
														});
													}
												}}
												className="size-3.5 accent-foreground"
											/>
											<span>Closed book</span>
										</label>
									</div>
									{closedBookDraft ? (
										<p className="rounded-lg border border-border/60 bg-background/60 px-2.5 py-2 text-xs text-muted-foreground">
											Closed book — no notes, sheets, or calculators allowed.
										</p>
									) : (
										<>
											<div className="flex flex-wrap gap-1.5">
												{displayPermittedAids.map((aid) => (
													<span
														key={aid}
														className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-background px-2.5 py-1 text-foreground"
													>
														<span>{aid}</span>
														<button
															type="button"
															aria-label={`Remove aid ${aid}`}
															onClick={() =>
																setDraft({
																	...draft,
																	scopeContract: {
																		...draft.scopeContract,
																		permittedAids: draft.scopeContract.permittedAids.filter((a) => a !== aid),
																	},
																})
															}
															className="ml-0.5 flex size-5 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
														>
															<XIcon className="size-3" />
														</button>
													</span>
												))}
											</div>
											<div className="flex gap-1.5">
												<input
													type="text"
													value={newAidInput}
													onChange={(e) => setNewAidInput(e.target.value)}
													onKeyDown={(e) => {
														if (e.key === "Enter") {
															e.preventDefault();
															addDraftAid();
														}
													}}
													placeholder="e.g. Formula sheet"
													className="min-h-10 lg:min-h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1 text-xs text-foreground"
												/>
												<button
													type="button"
													onClick={addDraftAid}
													aria-label="Add allowed aid"
													className="flex size-10 lg:size-8 [@media(pointer:coarse)]:size-11 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground hover:bg-accent hover:text-foreground"
												>
													<PlusIcon className="size-3.5" />
												</button>
											</div>
										</>
									)}
								</div>
							</div>
						</div>

						{/* ONE unmistakable primary CTA */}
						<div className="border-t border-border/50 pt-3 flex flex-wrap items-center justify-between gap-2">
							<Button
								type="button"
								size="sm"
								disabled={busy !== null || draft.nodes.length === 0}
								onClick={() => void saveDraftPlan()}
								className="min-h-11 flex-1 gap-1.5"
							>
								<CheckCircle2Icon className="size-4" />
								<span>{busy === "apply_draft" ? "Saving…" : "Save Study Plan"}</span>
							</Button>
						</div>
					</section>
				)}
			</div>

			{/* Single Collapsible Manual Editor (Always Available, Zero AI Required, Zero Competing Hero Buttons!) */}
			<section className="rounded-2xl border border-border/60 bg-card/70 overflow-hidden">
				<button
					type="button"
					onClick={() => setManualOpen((v) => !v)}
					aria-expanded={manualOpen}
					className="flex min-h-12 w-full items-center justify-between gap-3 px-5 py-3.5 text-left transition-colors hover:bg-accent/40"
				>
					<div>
						<p className="text-sm font-medium text-foreground">
							Edit topics &amp; exam rules directly
						</p>
						<p className="text-xs text-muted-foreground">
							Paste your own topic list, update excluded topics, allowed aids, or the exam date anytime without AI.
						</p>
					</div>
					<ChevronDownIcon className={cn("size-4 shrink-0 text-muted-foreground transition-transform", manualOpen && "rotate-180")} />
				</button>

				{manualOpen && (
					<div className="border-t border-border/50 p-5 space-y-4">
						<div className="grid grid-cols-1 gap-4 md:grid-cols-2">
							<label className="space-y-1.5 text-xs">
								<span className="font-medium text-muted-foreground">Topics to study (one per line)</span>
								<textarea
									rows={5}
									value={manualTopics}
									onChange={(e) => setManualTopics(e.target.value)}
									placeholder={subjectTopicPlaceholders(goal.subject)}
									className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
								/>
							</label>
							<div className="space-y-3.5">
								<label className="block space-y-1.5 text-xs">
									<span className="font-medium text-muted-foreground">Excluded topics (one per line)</span>
									<textarea
										rows={2}
										value={excludedText}
										onChange={(e) => setExcludedText(e.target.value)}
										placeholder="Topics NOT covered on the exam…"
										className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
									/>
								</label>

								<div className="space-y-1.5 text-xs">
									<span className="block font-medium text-muted-foreground">Allowed exam aids</span>
									{aidsChips.length > 0 && (
										<div className="flex flex-wrap gap-1.5">
											{aidsChips.map((aid) => (
												<span
													key={aid}
													className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2.5 py-0.5 text-foreground"
												>
													<span>{aid}</span>
													<button
														type="button"
														aria-label={`Remove ${aid}`}
														onClick={() => setAidsChips((prev) => prev.filter((a) => a !== aid))}
														className="text-muted-foreground hover:text-foreground"
													>
														<XIcon className="size-3" />
													</button>
												</span>
											))}
										</div>
									)}
									<div className="flex gap-1.5">
										<input
											type="text"
											value={manualAidInput}
											onChange={(e) => setManualAidInput(e.target.value)}
											onKeyDown={(e) => {
												if (e.key === "Enter") {
													e.preventDefault();
													const v = manualAidInput.trim();
													if (v && !aidsChips.includes(v)) setAidsChips((p) => [...p, v]);
													setManualAidInput("");
												}
											}}
											placeholder="e.g. Scientific calculator, formula sheet"
											className="min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground"
										/>
										<Button
											type="button"
											size="sm"
											variant="outline"
											onClick={() => {
												const v = manualAidInput.trim();
												if (v && !aidsChips.includes(v)) setAidsChips((p) => [...p, v]);
												setManualAidInput("");
											}}
										>
											Add
										</Button>
									</div>
								</div>

								{goal.kind === "exam" && (
									<label className="block space-y-1.5 text-xs">
										<span className="font-medium text-muted-foreground">Exam Date</span>
										<input
											type="date"
											value={examDateDraft}
											onChange={(e) => setExamDateDraft(e.target.value)}
											className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
										/>
									</label>
								)}
							</div>
						</div>

						<div className="flex flex-wrap items-center gap-2">
							<Button
								type="button"
								size="sm"
								variant="outline"
								disabled={busy !== null}
								onClick={() => void saveManualPlan()}
								className="min-h-11 lg:min-h-9"
							>
								{busy === "generate_manual" ? "Saving…" : "Save Topics & Rules"}
							</Button>
						</div>
					</div>
				)}
			</section>
		</div>
	);
}
