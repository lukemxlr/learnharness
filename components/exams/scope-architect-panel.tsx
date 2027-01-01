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

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	AlertTriangleIcon,
	CheckCircle2Icon,
	FileTextIcon,
	FolderOpenIcon,
	PlusIcon,
	SettingsIcon,
	SparklesIcon,
	XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { PlanComparison } from "./plan-coach";
import { Composer } from "@/components/composer";
import { DictationBar, finishDictation, joinDictation, useDictation } from "@/components/dictation";
import { ModelControl } from "@/components/model-picker";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { MaterialCoverageStrip } from "@/components/material-coverage-strip";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { LibraryPicker, libraryRequest, studyPlanFolderPath, toLibraryRef, useKnownLibraryIds } from "@/components/library/library-picker";
import { formatDateKey } from "@/components/ui/study-format";
import {
	attachmentKindForFile,
	type ChatSettings,
	type ExamReadinessBreakdown,
	type GoalWithReadiness,
	type LearningGoal,
	type LibraryUploadResult,
	type ScopeCoachDraftPlan,
	type ScopeCoachMessage,
} from "@/src/core";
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
			? ` Your exam date is set for ${formatDateKey(goal.examDate)}, so I'll pace everything to fit.`
			: "";
	const attachedLabels = [
		...goal.materials.map((m) => m.filename),
		...(goal.libraryRefs ?? []).map((ref) => ref.labelSnapshot ?? ref.id),
	];
	return {
		id: "coach_welcome",
		role: "assistant",
		at: goal.createdAt,
		content:
			attachedLabels.length > 0
				? `I see you've attached ${attachedLabels.join(", ")} for **${goal.title}**.${dateLine} Tell me if any chapters are excluded, what aids are allowed, or click "Draft Study Plan" whenever you're ready.`
				: `Let's build your study plan for **${goal.title}** (${goal.subject}).${dateLine} You can drop in a syllabus, lecture slides, or photos of your notes — or just tell me roughly what chapters and question types will be on the exam.`,
		suggestedReplies:
			attachedLabels.length > 0
				? [
						"Let's clarify excluded chapters & allowed aids first",
						"Suggest a realistic weekly study pace before my exam",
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
	readiness,
	resumableTopicIds,
	onUpdated,
	onPlanSaved,
}: {
	goal: LearningGoal;
	readiness?: ExamReadinessBreakdown;
	resumableTopicIds?: string[];
	onUpdated: (next: GoalWithReadiness) => void;
	onPlanSaved?: () => void;
}) {
	const { open: openSettings } = useSettingsDialog();
	const chatEndRef = useRef<HTMLDivElement>(null);
	const draftHeadingRef = useRef<HTMLHeadingElement>(null);

	const draftStorageKey = `lh:draft-plan:${goal.id}`;
	const coachStateStorageKey = `lh:coach-state:${goal.id}`;
	const coachModelStorageKey = `lh:coach-model:${goal.id}`;
	const coachHydratedRef = useRef(false);

	const [uploading, setUploading] = useState(false);
	const [savingLibrary, setSavingLibrary] = useState(false);
	const libraryKnownIds = useKnownLibraryIds(goal.libraryRefs);
	const [dragOver, setDragOver] = useState(false);
	const dragDepthRef = useRef(0);
	const [busy, setBusy] = useState<string | null>(null);
	const [composerText, setComposerText] = useState("");
	const composerTextRef = useRef(composerText);
	composerTextRef.current = composerText;
	const dictation = useDictation({
		append: (t) => {
			const next = joinDictation(composerTextRef.current, t);
			composerTextRef.current = next;
			setComposerText(next);
		},
	});
	const [coachModel, setCoachModel] = useState<ChatSettings>();
	const [pendingCoachMessage, setPendingCoachMessage] = useState<ScopeCoachMessage | null>(null);
	const [pendingNotes, setPendingNotes] = useState<string[]>([]);
	const [statusMessage, setStatusMessage] = useState<string | null>(null);
	const [failedCoachSends, setFailedCoachSends] = useState<
		Array<{
			id: string;
			text: string;
			notes: string[];
			forceDraft: boolean;
			reason: string;
		}>
	>([]);
	const [saveRetryAction, setSaveRetryAction] = useState<(() => void) | null>(null);
	const [needsAiSetup, setNeedsAiSetup] = useState(false);
	const [warnings, setWarnings] = useState<string[]>([]);
	const visibleFailedSends = failedCoachSends.filter((entry) => entry.id !== pendingCoachMessage?.id);

	useEffect(() => {
		try {
			const stored = sessionStorage.getItem(coachModelStorageKey);
			setCoachModel(stored ? JSON.parse(stored) as ChatSettings : undefined);
		} catch {
			setCoachModel(undefined);
		}
	}, [coachModelStorageKey]);

	function pickCoachModel(settings: ChatSettings) {
		setCoachModel(settings);
		try { sessionStorage.setItem(coachModelStorageKey, JSON.stringify(settings)); }
		catch { /* the current view still uses the selection */ }
	}

	// Editable draft plan (persisted in sessionStorage while dirty so tab changes never discard edits).
	// Initialize deterministically from props so SSR and client hydration always match; restore sessionStorage & ?view=draft in effects.
	const [draft, setDraftState] = useState<ScopeCoachDraftPlan | null>(goal.draftPlan ?? null);
	const draftRef = useRef<ScopeCoachDraftPlan | null>(draft);
	draftRef.current = draft;
	const draftRevisionRef = useRef(0);
	const [draftDirty, setDraftDirty] = useState<boolean>(false);
	const draftDirtyRef = useRef<boolean>(false);
	const manualDirtyRef = useRef<boolean>(false);
	const lastServerDraftJsonRef = useRef<string>(JSON.stringify(goal.draftPlan ?? null));
	const [incomingCoachDraft, setIncomingCoachDraft] = useState<ScopeCoachDraftPlan | null>(null);
	const [mobilePane, setMobilePane] = useState<"chat" | "draft">("chat");
	const [lastRemovedNode, setLastRemovedNode] = useState<{
		node: ScopeCoachDraftPlan["nodes"][number];
		index: number;
		dependentIds: string[];
	} | null>(null);

	const deriveClosedBook = (plan: ScopeCoachDraftPlan | null): boolean => {
		const initialAids = plan?.scopeContract.permittedAids ?? [];
		const fmt = plan?.scopeContract.examFormat ?? "";
		return (
			(initialAids.length === 0 && /closed[- ]book/i.test(fmt)) ||
			initialAids.some((a) => /closed[- ]book/i.test(a))
		);
	};

	const [closedBookDraft, setClosedBookDraft] = useState<boolean>(() => deriveClosedBook(draft));
	const closedBookRef = useRef<boolean>(closedBookDraft);
	closedBookRef.current = closedBookDraft;
	const [newDraftTopicTitle, setNewDraftTopicTitle] = useState("");
	const [newAidInput, setNewAidInput] = useState("");
	const [newExcludedInput, setNewExcludedInput] = useState("");

	const updateDraft = useCallback(
		(next: ScopeCoachDraftPlan | null, markDirty = true) => {
			draftRevisionRef.current += 1;
			draftRef.current = next;
			setDraftState(next);
			const nextDirty = Boolean(next && markDirty);
			draftDirtyRef.current = nextDirty;
			if (typeof window !== "undefined") {
				try {
					if (nextDirty && next) {
						window.sessionStorage.setItem(draftStorageKey, JSON.stringify({ draft: next }));
					} else if (!markDirty) {
						window.sessionStorage.removeItem(draftStorageKey);
					}
				} catch {
					// ignore storage quota
				}
			}
			setDraftDirty(nextDirty);
		},
		[draftStorageKey],
	);

	// Restore any unsaved sessionStorage draft and honor ?view=draft after hydration (zero SSR hydration mismatch)
	useEffect(() => {
		if (typeof window === "undefined") return;
		let effectiveDraft: ScopeCoachDraftPlan | null = goal.draftPlan ?? null;
		try {
			const cached = window.sessionStorage.getItem(draftStorageKey);
			if (cached) {
				const parsed = JSON.parse(cached) as { draft?: ScopeCoachDraftPlan };
				if (parsed?.draft && Array.isArray(parsed.draft.nodes)) {
					effectiveDraft = parsed.draft;
					draftDirtyRef.current = true;
					setDraftState(parsed.draft);
					setDraftDirty(true);
					setClosedBookDraft(deriveClosedBook(parsed.draft));
				}
			}
		} catch {
			// ignore malformed sessionStorage
		}
		try {
			const cachedCoach = window.sessionStorage.getItem(coachStateStorageKey);
			if (cachedCoach) {
				const parsed = JSON.parse(cachedCoach) as {
					composerText?: string;
					pendingNotes?: string[];
					failedCoachSends?: Array<{
						id: string;
						text: string;
						notes: string[];
						forceDraft: boolean;
						reason: string;
					}>;
					inFlightSend?: {
						id: string;
						text: string;
						notes: string[];
						forceDraft: boolean;
					} | null;
				};
				if (typeof parsed.composerText === "string" && parsed.composerText) setComposerText(parsed.composerText);
				if (Array.isArray(parsed.pendingNotes) && parsed.pendingNotes.length > 0) setPendingNotes(parsed.pendingNotes);
				const restoredFailed = Array.isArray(parsed.failedCoachSends) ? [...parsed.failedCoachSends] : [];
				if (
					parsed.inFlightSend &&
					!goal.coachMessages?.some((message) => message.id === `reply_${parsed.inFlightSend?.id}`) &&
					!restoredFailed.some((item) => item.id === parsed.inFlightSend!.id)
				) {
					// If an earlier send did not finish before a reload/tab switch, restore it so the student never loses it
					restoredFailed.push({
						...parsed.inFlightSend,
						reason: "Your previous message did not finish sending — tap Retry or Edit to send it again.",
					});
				}
				if (restoredFailed.length > 0) {
					setFailedCoachSends(restoredFailed);
				}
			}
		} catch {
			// ignore malformed sessionStorage
		} finally {
			coachHydratedRef.current = true;
		}
		const params = new URLSearchParams(window.location.search);
		if (params.get("view") === "draft" && effectiveDraft) {
			setMobilePane("draft");
			requestAnimationFrame(() => draftHeadingRef.current?.focus({ preventScroll: true }));
		}
		if (params.get("manual") === "1") {
			setManualOpen(true);
		}
	}, [goal.id, draftStorageKey, coachStateStorageKey]);

	// Persist unsent composer text, pending notes, and failed coach sends per goal across exam tab switches
	useEffect(() => {
		if (!coachHydratedRef.current || typeof window === "undefined") return;
		try {
			const existingRaw = window.sessionStorage.getItem(coachStateStorageKey);
			const existingParsed = existingRaw
				? (JSON.parse(existingRaw) as {
						inFlightSend?: { id: string; text: string; notes: string[]; forceDraft: boolean } | null;
					})
				: null;
			const inFlightSend = existingParsed?.inFlightSend ?? null;
			if (!composerText && pendingNotes.length === 0 && failedCoachSends.length === 0 && !inFlightSend) {
				window.sessionStorage.removeItem(coachStateStorageKey);
			} else {
				window.sessionStorage.setItem(
					coachStateStorageKey,
					JSON.stringify({ composerText, pendingNotes, failedCoachSends, ...(inFlightSend ? { inFlightSend } : {}) }),
				);
			}
		} catch {
			// ignore storage quota
		}
	}, [composerText, pendingNotes, failedCoachSends, coachStateStorageKey]);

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
		const nextServerJson = JSON.stringify(nextDraft);
		const serverDraftChanged = nextServerJson !== lastServerDraftJsonRef.current;
		lastServerDraftJsonRef.current = nextServerJson;
		// Preserve unsaved manual edits when goal refreshes; offer opt-in replacement only when coach proposes a newer draft
		if (!draftDirtyRef.current) {
			setDraftState(nextDraft);
			setLastRemovedNode(null);
			setClosedBookDraft(deriveClosedBook(nextDraft));
		} else if (serverDraftChanged && nextDraft) {
			setIncomingCoachDraft(nextDraft);
		}
		if (!manualDirtyRef.current) {
			const draftAids = nextDraft?.scopeContract.permittedAids ?? [];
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
		}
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

	async function updateLibraryRefs(libraryRefs: NonNullable<LearningGoal["libraryRefs"]>) {
		setSavingLibrary(true);
		setStatusMessage(null);
		try {
			const data = await libraryRequest<GoalWithReadiness>(
				`/api/goals/${encodeURIComponent(goal.id)}`,
				{
					method: "PUT",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ libraryRefs }),
				},
			);
			onUpdated(data);
		} catch (err) {
			setStatusMessage(err instanceof Error ? err.message : "Could not update Study Library links.");
		} finally {
			setSavingLibrary(false);
		}
	}

	async function handleFileUpload(files: FileList | File[]) {
		if (uploading || savingLibrary || busy || files.length === 0) return;
		setUploading(true);
		setStatusMessage(null);
		setSaveRetryAction(null);
		setWarnings([]);
		const uploadedNames: string[] = [];
		const rejected: string[] = [];
		const skippedNotices: string[] = [];
		const unavailableCloud: string[] = [];
		const newRefs: Array<ReturnType<typeof toLibraryRef>> = [];
		let pendingStatus: string | null = null;
		try {
			for (const file of Array.from(files)) {
				if (file.name.toLowerCase().endsWith(".icloud") || file.size === 0) {
					unavailableCloud.push(file.name);
					continue;
				}
				const kind = attachmentKindForFile(file);
				if (!kind) {
					const extMatch = /\.[^.]+$/.exec(file.name.toLowerCase());
					const ext = extMatch ? extMatch[0] : "this file";
					rejected.push(`${file.name} (${ext})`);
					continue;
				}
				const form = new FormData();
				form.append("file", file);
				form.append("folderPath", studyPlanFolderPath(goal.title));
				form.append("conflictPolicy", "preserve");
				const res = await fetch("/api/library/upload", { method: "POST", body: form });
				if (!res.ok) {
					const errPayload = (await res.json().catch(() => ({}))) as { error?: string };
					throw new Error(errPayload.error ?? `Could not attach "${file.name}".`);
				}
				const result = (await res.json()) as LibraryUploadResult;
				const linkedEntries = [...result.added, ...(result.reused ?? []), ...result.updated];
				if (linkedEntries.length > 0) {
					newRefs.push(...linkedEntries.map(toLibraryRef));
					uploadedNames.push(file.name);
				}
				for (const skipped of result.skipped ?? []) {
					skippedNotices.push(`Could not add ${skipped.path}: ${skipped.reason}.`);
				}
			}
			const notices: string[] = [];
			if (uploadedNames.length > 0) {
				notices.push(`Added ${uploadedNames.join(", ")}. Ask the coach to build your plan whenever you're ready.`);
			}
			if (unavailableCloud.length > 0) {
				notices.push(
					`Could not read ${unavailableCloud.join(", ")} (empty or not downloaded locally yet — if stored in iCloud Drive, download the file first and try again).`,
				);
			}
			if (rejected.length > 0) {
				notices.push(
					`Unsupported file type: ${rejected.join(", ")}. Supported formats: PDF, images, Markdown, text, LaTeX, HTML, code, Jupyter notebooks, Office (.docx, .pptx, .xlsx, .odt, .odp), and EPUB.`,
				);
			}
			if (skippedNotices.length > 0) {
				notices.push(...skippedNotices);
			}
			if (notices.length > 0) {
				pendingStatus = notices.join(" ");
				setStatusMessage(pendingStatus);
			}
		} catch (err) {
			const parts = [err instanceof Error ? err.message : "Could not upload file.", ...skippedNotices];
			if (uploadedNames.length > 0) {
				parts.push(`Added ${uploadedNames.join(", ")}.`);
			}
			pendingStatus = parts.join(" ");
			setStatusMessage(pendingStatus);
		} finally {
			// Link partial successes too (same as ExamMaterialPicker): a later file's
			// failure must not orphan files already stored in the Study Library.
			if (newRefs.length > 0) {
				const merged = [...(goal.libraryRefs ?? [])];
				const seen = new Set(merged.map((ref) => ref.id));
				for (const ref of newRefs) {
					if (!seen.has(ref.id)) {
						seen.add(ref.id);
						merged.push(ref);
					}
				}
				await updateLibraryRefs(merged);
				// updateLibraryRefs clears the status on entry (and sets its own error
				// on failure): restore the upload outcome so neither message is lost.
				setStatusMessage((prev) => {
					if (!pendingStatus) return prev;
					return prev ? `${pendingStatus} ${prev}` : pendingStatus;
				});
			}
			setUploading(false);
		}
	}

	async function sendCoachMessage(
		text: string,
		forceDraft = false,
		retryMeta?: { id: string; notes: string[] },
	) {
		if (busy || uploading || savingLibrary) return;
		let effectiveText = text;
		if (!retryMeta && dictation.active) {
			await finishDictation();
			effectiveText = composerTextRef.current;
		}
		const notesToSend = retryMeta ? retryMeta.notes : pendingNotes;
		const combined = [effectiveText.trim(), ...notesToSend].filter(Boolean).join("\n\n");
		if (!combined && !forceDraft) return;
		const sentRevision = draftRevisionRef.current;
		const submittedText = effectiveText;
		const submittedNotes = [...notesToSend];
		const entryId = retryMeta?.id ?? `failed-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

		// Helper that mutates per-goal sessionStorage directly so even if the student switches tabs
		// while a coach request is in flight (unmounting this component!), the outgoing message is
		// ALWAYS preserved and recorded in failedCoachSends if the request fails, and cleared only on HTTP 200.
		const mutateStoredCoachState = (
			updater: (cur: {
				composerText: string;
				pendingNotes: string[];
				failedCoachSends: Array<{ id: string; text: string; notes: string[]; forceDraft: boolean; reason: string }>;
				inFlightSend?: { id: string; text: string; notes: string[]; forceDraft: boolean } | null;
			}) => {
				composerText: string;
				pendingNotes: string[];
				failedCoachSends: Array<{ id: string; text: string; notes: string[]; forceDraft: boolean; reason: string }>;
				inFlightSend?: { id: string; text: string; notes: string[]; forceDraft: boolean } | null;
			},
		) => {
			if (typeof window === "undefined") return;
			try {
				const raw = window.sessionStorage.getItem(coachStateStorageKey);
				const parsed = raw
					? (JSON.parse(raw) as {
							composerText?: string;
							pendingNotes?: string[];
							failedCoachSends?: Array<{ id: string; text: string; notes: string[]; forceDraft: boolean; reason: string }>;
							inFlightSend?: { id: string; text: string; notes: string[]; forceDraft: boolean } | null;
						})
					: {};
				const next = updater({
					composerText: typeof parsed.composerText === "string" ? parsed.composerText : "",
					pendingNotes: Array.isArray(parsed.pendingNotes) ? parsed.pendingNotes : [],
					failedCoachSends: Array.isArray(parsed.failedCoachSends) ? parsed.failedCoachSends : [],
					inFlightSend: parsed.inFlightSend ?? null,
				});
				if (!next.composerText && next.pendingNotes.length === 0 && next.failedCoachSends.length === 0 && !next.inFlightSend) {
					window.sessionStorage.removeItem(coachStateStorageKey);
				} else {
					window.sessionStorage.setItem(coachStateStorageKey, JSON.stringify(next));
				}
			} catch {
				// ignore storage quota
			}
		};

		// Synchronously persist the outgoing message BEFORE clearing composer / sending fetch
		mutateStoredCoachState((cur) => ({
			...cur,
			composerText: !retryMeta && cur.composerText === submittedText ? "" : cur.composerText,
			pendingNotes: !retryMeta ? [] : cur.pendingNotes,
			inFlightSend: { id: entryId, text: submittedText, notes: submittedNotes, forceDraft },
		}));

		// Consume the submitted draft immediately so typing a follow-up message while AI thinks is never wiped on reply
		if (!retryMeta) {
			setComposerText((cur) => (cur === submittedText ? "" : cur));
			setPendingNotes([]);
		}
		setBusy(forceDraft ? "draft" : "chat");
		if (combined) {
			setPendingCoachMessage({ id: entryId, role: "user", content: combined, at: new Date().toISOString() });
		}
		requestAnimationFrame(() => chatEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
		setStatusMessage(null);
		setNeedsAiSetup(false);
		setWarnings([]);
		const recordFailure = (reason: string) => {
			const nextItem = { id: entryId, text: submittedText, notes: submittedNotes, forceDraft, reason };
			// Persist directly into sessionStorage first (survives unmount across tab switches!)
			mutateStoredCoachState((cur) => {
				const existingIdx = cur.failedCoachSends.findIndex((item) => item.id === entryId);
				const nextFailed =
					existingIdx >= 0
						? cur.failedCoachSends.map((item, idx) => (idx === existingIdx ? nextItem : item))
						: [...cur.failedCoachSends, nextItem];
				return {
					...cur,
					failedCoachSends: nextFailed,
					inFlightSend: cur.inFlightSend?.id === entryId ? null : cur.inFlightSend,
				};
			});
			setFailedCoachSends((prev) => {
				const existingIdx = prev.findIndex((item) => item.id === entryId);
				if (existingIdx >= 0) {
					return prev.map((item, idx) => (idx === existingIdx ? nextItem : item));
				}
				return [...prev, nextItem];
			});
		};
		try {
			const res = await fetch(`/api/goals/${encodeURIComponent(goal.id)}/architect`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					action: "coach_chat",
					sendId: entryId,
					message: combined,
					forceDraft,
					attachments: goal.materials.map((m) => m.filename),
					...(coachModel ? { modelSettings: coachModel } : {}),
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
						draftRef.current
							? "To chat with the AI Study Plan Coach, connect an AI provider in Settings — or edit and save your Draft Study Plan directly without AI."
							: "To chat with the AI Study Plan Coach, connect an AI provider in Settings — or build your plan right away using the manual topic list below.",
					);
					recordFailure("AI provider not connected yet — saved below so you can retry once connected.");
				} else {
					recordFailure(data.error ?? "The Study Plan Coach couldn't reply right now.");
				}
				return;
			}
			// Confirmed HTTP 200: remove ONLY this in-flight/retried entry from sessionStorage and React state
			mutateStoredCoachState((cur) => ({
				...cur,
				failedCoachSends: cur.failedCoachSends.filter((item) => item.id !== entryId),
				inFlightSend: cur.inFlightSend?.id === entryId ? null : cur.inFlightSend,
			}));
			if (retryMeta) {
				setFailedCoachSends((prev) => prev.filter((item) => item.id !== retryMeta.id));
			}
			onUpdated({ goal: data.goal, readiness: data.readiness });
			if (data.goal.draftPlan) {
				if (draftDirtyRef.current || draftRevisionRef.current !== sentRevision) {
					setIncomingCoachDraft(data.goal.draftPlan);
				} else {
					updateDraft(data.goal.draftPlan, false);
					setClosedBookDraft(deriveClosedBook(data.goal.draftPlan));
				}
			}
			if (Array.isArray(data.warnings) && data.warnings.length > 0) setWarnings(data.warnings);
			requestAnimationFrame(() => chatEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
		} catch {
			recordFailure("Network error reaching the Study Plan Coach.");
		} finally {
			setPendingCoachMessage(null);
			setBusy(null);
		}
	}

	function normalizeDraftForClosedBook(plan: ScopeCoachDraftPlan, isClosedBook: boolean): ScopeCoachDraftPlan {
		const nonClosedAids = plan.scopeContract.permittedAids.filter((a) => !/closed[- ]book/i.test(a));
		const nextAids = isClosedBook ? ["Closed book", ...nonClosedAids] : nonClosedAids;
		const cleanedFormat = (plan.scopeContract.examFormat ?? "")
			.replace(/\bclosed[- ]book\b/gi, "")
			.replace(/\s{2,}/g, " ")
			.replace(/^[\s,;·-]+|[\s,;·-]+$/g, "");
		const nextFormat = isClosedBook
			? cleanedFormat
				? `Closed book · ${cleanedFormat}`
				: "Closed book"
			: cleanedFormat || undefined;
		return {
			...plan,
			scopeContract: {
				...plan.scopeContract,
				permittedAids: nextAids,
				examFormat: nextFormat,
			},
		};
	}

	function toggleClosedBook(checked: boolean) {
		setClosedBookDraft(checked);
		if (!draft) return;
		updateDraft(normalizeDraftForClosedBook(draft, checked), true);
	}

	async function discardDraft() {
		const revision = draftRevisionRef.current;
		setBusy("discard_draft");
		setStatusMessage(null);
		try {
			const res = await fetch(`/api/goals/${encodeURIComponent(goal.id)}/architect`, {
				method: "POST", headers: { "content-type": "application/json" },
				body: JSON.stringify({ action: "discard_draft", revision: goal.updatedAt }),
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.error ?? "Could not discard draft.");
			if (draftRevisionRef.current === revision) {
				updateDraft(null, false);
				setIncomingCoachDraft(null);
				setLastRemovedNode(null);
				setMobilePane("chat");
			}
			onUpdated(data);
		} catch (e) { setStatusMessage(e instanceof Error ? e.message : "Could not discard draft."); }
		finally { setBusy(null); }
	}

	async function saveDraftPlan() {
		const currentDraft = draftRef.current;
		if (!currentDraft || currentDraft.nodes.length === 0) return;
		const savingRevision = draftRevisionRef.current;
		const normalizedDraft = normalizeDraftForClosedBook(currentDraft, closedBookRef.current);
		setBusy("apply_draft");
		setStatusMessage(null);
		setSaveRetryAction(null);
		try {
			const res = await fetch(`/api/goals/${encodeURIComponent(goal.id)}/architect`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ action: "apply_draft", draft: normalizedDraft, revision: goal.updatedAt }),
			});
			const data = (await res.json().catch(() => ({}))) as GoalWithReadiness & { error?: string };
			if (!res.ok) {
				setStatusMessage(data.error ?? "Could not save study plan. Your edits are still safely preserved.");
				setSaveRetryAction(() => () => void saveDraftPlan());
				return;
			}
			const hadNewerEdits = draftRevisionRef.current !== savingRevision;
			if (!hadNewerEdits) {
				updateDraft(null, false);
				setIncomingCoachDraft(null);
				onUpdated({ goal: data.goal, readiness: data.readiness });
				setStatusMessage(onPlanSaved ? null : "Study plan saved!");
				onPlanSaved?.();
			} else {
				onUpdated({ goal: data.goal, readiness: data.readiness });
				setStatusMessage("Earlier draft saved — you have newer unsaved edits in your Draft Study Plan. Click Save Study Plan again to include them.");
			}
		} catch {
			setStatusMessage("Network error while saving your study plan. Your edits are still here.");
			setSaveRetryAction(() => () => void saveDraftPlan());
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
		setSaveRetryAction(null);
		try {
			if (goal.kind === "exam" && examDateDraft !== (goal.examDate ?? "")) {
				const dateRes = await fetch(`/api/goals/${encodeURIComponent(goal.id)}`, {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ examDate: examDateDraft || null }),
				});
				if (!dateRes.ok) {
					const errPayload = (await dateRes.json().catch(() => ({}))) as { error?: string };
					setStatusMessage(errPayload.error ?? "Could not save exam date. Please check the date and try again.");
					setSaveRetryAction(() => () => void saveManualPlan());
					return;
				}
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
				setSaveRetryAction(() => () => void saveManualPlan());
				return;
			}
			manualDirtyRef.current = false;
			updateDraft(null, false);
			onUpdated({ goal: data.goal, readiness: data.readiness });
			setStatusMessage("Study plan saved from your topic list!");
			onPlanSaved?.();
		} catch {
			setStatusMessage("Network error while saving your topic list. Your edits are still here.");
			setSaveRetryAction(() => () => void saveManualPlan());
		} finally {
			setBusy(null);
		}
	}

	function removeDraftNode(nodeId: string) {
		if (!draft) return;
		const removedIdx = draft.nodes.findIndex((n) => n.id === nodeId);
		if (removedIdx < 0) return;
		const removed = draft.nodes[removedIdx]!;
		const dependentIds = draft.nodes
			.filter((n) => n.id !== nodeId && n.prerequisites.includes(nodeId))
			.map((n) => n.id);
		const nextNodes = draft.nodes
			.filter((n) => n.id !== nodeId)
			.map((n) => ({ ...n, prerequisites: n.prerequisites.filter((p) => p !== nodeId) }));
		setLastRemovedNode({
			node: { ...removed, prerequisites: [...removed.prerequisites] },
			index: removedIdx,
			dependentIds,
		});
		updateDraft({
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
		const { node: restoredNode, index, dependentIds } = lastRemovedNode;
		const currentNodes = draft.nodes.map((n) => ({ ...n, prerequisites: [...n.prerequisites] }));
		// Preserve every topic added or priority changed since removal — re-insert ONLY the removed topic + its edges!
		if (!currentNodes.some((n) => n.id === restoredNode.id)) {
			const currentIds = new Set(currentNodes.map((n) => n.id));
			const cleanedRestored = {
				...restoredNode,
				prerequisites: restoredNode.prerequisites.filter((p) => currentIds.has(p)),
			};
			const insertAt = Math.min(Math.max(0, index), currentNodes.length);
			currentNodes.splice(insertAt, 0, cleanedRestored);
		}
		const depSet = new Set(dependentIds);
		const nextNodes = currentNodes.map((n) =>
			depSet.has(n.id) && !n.prerequisites.includes(restoredNode.id)
				? { ...n, prerequisites: [...n.prerequisites, restoredNode.id] }
				: n,
		);
		updateDraft({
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
		updateDraft({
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
		updateDraft({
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
		updateDraft({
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
		updateDraft({
			...draft,
			scopeContract: {
				...draft.scopeContract,
				permittedAids: [...draft.scopeContract.permittedAids, v],
			},
		});
		setNewAidInput("");
	}

	const attachedNamesSet = useMemo(() => new Set(goal.materials.map((m) => m.filename)), [goal.materials]);
	const displayPermittedAids = useMemo(
		() => (draft?.scopeContract.permittedAids ?? []).filter((a) => !/closed[- ]book/i.test(a)),
		[draft],
	);

	// Detect existing topics with study progress/sessions that the current draft would drop
	const removedProgressNodes = useMemo(() => {
		if (!draft || goal.nodes.length === 0) return [];
		const untestedSet = new Set(
			(readiness?.dimensions.scopeCoverage.untestedTitles ?? []).map((t) => t.trim().toLowerCase()),
		);
		const resumableSet = new Set(resumableTopicIds ?? []);
		const draftIds = new Set(draft.nodes.map((n) => n.id));
		const draftTitles = new Set(draft.nodes.map((n) => n.title.trim().toLowerCase()));
		return goal.nodes.filter((existing) => {
			const normTitle = existing.title.trim().toLowerCase();
			const hasProgress =
				resumableSet.has(existing.id) ||
				(readiness !== undefined && !untestedSet.has(normTitle));
			if (!hasProgress) return false;
			return !draftIds.has(existing.id) && !draftTitles.has(normTitle);
		});
	}, [draft, goal.nodes, readiness, resumableTopicIds]);

	function restoreRemovedProgressNodes() {
		if (!draft || removedProgressNodes.length === 0) return;
		const existingModIds = new Set(draft.modules.map((m) => m.id));
		const fallbackModId = draft.modules[0]?.id ?? "core";
		const addedModules = [...draft.modules];
		if (addedModules.length === 0) {
			addedModules.push({ id: fallbackModId, title: "1. Core Topics", order: 0 });
			existingModIds.add(fallbackModId);
		}
		const restored = removedProgressNodes.map((node) => {
			const origMod = goal.modules.find((m) => m.id === node.moduleId);
			let moduleId = node.moduleId;
			if (!existingModIds.has(moduleId)) {
				if (origMod) {
					addedModules.push({ ...origMod, order: addedModules.length });
					existingModIds.add(origMod.id);
				} else {
					moduleId = fallbackModId;
				}
			}
			return { ...node, moduleId };
		});
		const nextNodes = [...draft.nodes, ...restored];
		updateDraft({
			...draft,
			modules: addedModules,
			nodes: nextNodes,
			scopeContract: {
				...draft.scopeContract,
				includedTopics: nextNodes.map((n) => n.title),
			},
		});
	}

	function focusDraftPane() {
		setMobilePane("draft");
		requestAnimationFrame(() => draftHeadingRef.current?.focus({ preventScroll: false }));
	}

	return (
		<div
			className="flex flex-1 min-h-0 flex-col overflow-hidden font-sans"
			data-testid="study-plan-coach"
		>
			{/* Compact mobile pane toggle only when a draft exists on <lg */}
			{draft && (
				<div className="flex items-center justify-between gap-2 border-b border-border/50 px-4 py-2 lg:hidden shrink-0">
					<div className="inline-flex rounded-lg border border-border/70 bg-card p-0.5 text-xs">
						<button
							type="button"
							onClick={() => setMobilePane("chat")}
							className={cn(
								"min-h-9 rounded-md px-3 py-1 font-medium transition-colors",
								mobilePane === "chat" ? "bg-accent text-foreground" : "text-muted-foreground",
							)}
						>
							Coach Chat
						</button>
						<button
							type="button"
							onClick={focusDraftPane}
							className={cn(
								"min-h-9 rounded-md px-3 py-1 font-medium transition-colors",
								mobilePane === "draft" ? "bg-accent text-foreground" : "text-muted-foreground",
							)}
						>
							Draft Plan ({draft.nodes.length})
						</button>
					</div>
				</div>
			)}

			{/* Status / AI Setup Banner */}
			{statusMessage && (
				<div
					role={saveRetryAction ? "alert" : "status"}
					className={cn(
						"mx-5 mt-3 shrink-0 flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-2.5 text-sm",
						saveRetryAction ? "border-destructive/40 text-destructive" : "border-border/70 text-foreground",
					)}
				>
					<span>{statusMessage}</span>
					<div className="flex items-center gap-2">
						{saveRetryAction && (
							<Button type="button" size="xs" variant="outline" onClick={saveRetryAction}>
								Retry
							</Button>
						)}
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
						{needsAiSetup && draft && (
							<Button type="button" size="xs" onClick={focusDraftPane}>
								Edit Draft Plan
							</Button>
						)}
					</div>
				</div>
			)}

			{/* Native full-height Chat canvas; splits cleanly with Draft panel once a draft exists */}
			<div
				className={cn(
					"flex-1 min-h-0 overflow-hidden",
					draft ? "grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(340px,440px)]" : "flex flex-col",
				)}
			>
				{/* LEFT / PRIMARY: Native Chat Canvas (identical rhythm to Teach/Practice sessions) */}
				<section
					data-testid="study-plan-coach-dropzone"
					onDragEnter={(e) => {
						if (!Array.from(e.dataTransfer.types).includes("Files")) return;
						e.preventDefault();
						e.stopPropagation();
						dragDepthRef.current += 1;
						setDragOver(true);
					}}
					onDragOver={(e) => {
						if (!Array.from(e.dataTransfer.types).includes("Files")) return;
						e.preventDefault();
						e.stopPropagation();
						e.dataTransfer.dropEffect = "copy";
						setDragOver(true);
					}}
					onDragLeave={(e) => {
						if (!Array.from(e.dataTransfer.types).includes("Files")) return;
						e.stopPropagation();
						dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
						if (dragDepthRef.current === 0) setDragOver(false);
					}}
					onDrop={(e) => {
						if (!Array.from(e.dataTransfer.types).includes("Files")) return;
						e.preventDefault();
						e.stopPropagation();
						dragDepthRef.current = 0;
						setDragOver(false);
						void handleFileUpload(e.dataTransfer.files);
					}}
					className={cn(
						"flex flex-1 min-h-0 flex-col overflow-hidden transition-colors",
						dragOver && "bg-accent/15",
						draft && mobilePane === "draft" && "max-lg:hidden",
					)}
				>
					{/* Attached Material Chips + Library Links + Transparent Coverage (compact strip when present) */}
					{(goal.materials.length > 0 ||
						(goal.libraryRefs?.length ?? 0) > 0 ||
						(goal.latestMaterialCoverage?.length ?? 0) > 0 ||
						warnings.length > 0) && (
						<div className="shrink-0 border-b border-border/40 px-4 py-2 sm:px-6">
							<div className={cn("mx-auto w-full space-y-2", !draft && "lh-transcript-column")}>
								{(goal.materials.length > 0 || (goal.libraryRefs?.length ?? 0) > 0) && (
									<div
										className="flex max-h-20 flex-wrap items-center gap-2 overflow-y-auto overscroll-contain"
										data-testid="coach-attached-materials"
									>
										<span className="text-xs text-muted-foreground">Attached:</span>
										{goal.materials.map((mat) => {
											const unitLabel =
												mat.unitKind && typeof mat.unitsTotal === "number"
													? `${mat.unitsTotal} ${mat.unitsTotal === 1 ? mat.unitKind.replace(/s$/, "") : mat.unitKind}`
													: `${mat.pageCount}p`;
											return (
												<span
													key={mat.attachmentId}
													className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-card px-2.5 py-1 text-xs text-foreground"
												>
													<FileTextIcon className="size-3 text-muted-foreground shrink-0" />
													<span className="max-w-[14rem] truncate font-medium">{mat.filename}</span>
													<span className="text-muted-foreground">({unitLabel})</span>
												</span>
											);
										})}
										{(goal.libraryRefs ?? []).map((ref) => {
											const label = ref.labelSnapshot ?? ref.id;
											const removed = libraryKnownIds !== null && !libraryKnownIds.has(ref.id);
											return (
												<span
													key={`lib:${ref.id}`}
													data-testid="coach-library-ref-chip"
													className="inline-flex items-center gap-1.5 rounded-full border border-border/70 bg-card pl-2.5 pr-1.5 py-1 text-xs text-foreground"
												>
													<FolderOpenIcon className="size-3 text-muted-foreground shrink-0" aria-hidden />
													<span className="max-w-[14rem] truncate font-medium">{label}</span>
													<span className="text-muted-foreground">{removed ? "(removed from Library)" : "(Library)"}</span>
													<button
														type="button"
														aria-label={`Unlink ${label} from Study Library`}
														disabled={savingLibrary || busy !== null}
														onClick={() =>
															void updateLibraryRefs((goal.libraryRefs ?? []).filter((item) => item.id !== ref.id))
														}
														className="ml-0.5 rounded-full p-0.5 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-40"
													>
														<XIcon className="size-3" aria-hidden />
													</button>
												</span>
											);
										})}
									</div>
								)}
								<MaterialCoverageStrip
									coverage={goal.latestMaterialCoverage}
									notes={warnings}
									title="Document coverage"
								/>
							</div>
						</div>
					)}

					{/* Scrollable Conversation Thread — matches normal Teach/Practice session transcript */}
					<div
						role="log"
						aria-live="polite"
						aria-relevant="additions"
						aria-label="Study Plan Coach conversation"
						className="flex-1 min-h-0 overflow-y-auto py-6"
					>
						<div className={cn("mx-auto flex w-full flex-col gap-6 px-6", !draft && "lh-transcript-column")}>
							{messages.map((msg) => {
								const isUser = msg.role === "user";
								if (isUser) {
									const uniqueInline = (msg.attachments ?? []).filter((name) => !attachedNamesSet.has(name));
									return (
										<div
											key={msg.id}
											data-testid="user-message"
											className="my-2 w-full border-l-[calc(3ch-14px)] border-muted-foreground/30 bg-card py-1 pl-[14px] pr-4 font-ui text-xs"
										>
											<div className="font-medium uppercase tracking-wide text-muted-foreground">You</div>
											{uniqueInline.length > 0 && (
												<div className="my-1 flex flex-wrap gap-1.5">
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
											)}
											<div className="lh-prose whitespace-pre-wrap text-foreground">{msg.content}</div>
										</div>
									);
								}
								return (
									<Message key={msg.id} from="assistant" className="max-w-full">
										<MessageContent className="w-full">
											<MessageResponse>{msg.content}</MessageResponse>
											{msg.proposedPlan && (
												<button
													type="button"
													onClick={focusDraftPane}
													className="mt-2 inline-flex min-h-9 items-center gap-1.5 rounded-lg bg-accent/70 px-3 py-1.5 text-left font-sans text-xs font-medium text-foreground transition-colors hover:bg-accent"
												>
													<CheckCircle2Icon className="size-3.5 shrink-0 text-[#22c55e]" />
													<span>
														Draft ready: {msg.proposedPlan.nodes.length} topics across{" "}
														{msg.proposedPlan.modules.length} sections
														<span className="lg:hidden"> — Review Draft →</span>
													</span>
												</button>
											)}
										</MessageContent>
									</Message>
								);
							})}
							{pendingCoachMessage && (
								<div
									data-testid="pending-coach-message"
									className="my-2 w-full border-l-[calc(3ch-14px)] border-muted-foreground/30 bg-card py-1 pl-[14px] pr-4 font-ui text-xs"
								>
									<div className="font-medium uppercase tracking-wide text-muted-foreground">You</div>
									<div className="lh-prose whitespace-pre-wrap text-foreground">
										{pendingCoachMessage.content}
									</div>
								</div>
							)}
							{(busy === "chat" || busy === "draft") && (
								<p role="status" className="font-ui text-xs text-muted-foreground">
									{busy === "draft" ? "Drafting plan…" : "Thinking…"}
								</p>
							)}
							<div ref={chatEndRef} />
						</div>
					</div>

					{/* Preserved Failed Messages */}
					{visibleFailedSends.length > 0 && (
						<div className="shrink-0 border-t border-destructive/40 bg-destructive/10 divide-y divide-destructive/20">
							{visibleFailedSends.map((entry) => (
								<div
									key={entry.id}
									role="alert"
									data-testid="coach-failed-message"
									className={cn("mx-auto w-full px-6 py-2.5 text-xs space-y-2", !draft && "max-w-[46rem]")}
								>
									<div className="space-y-0.5">
										<p className="font-semibold text-destructive">{entry.reason}</p>
										{(entry.text.trim() || entry.notes.length > 0) && (
											<p className="text-foreground/85 line-clamp-2">
												Not sent: &ldquo;
												{[entry.text.trim(), ...entry.notes].filter(Boolean).join(" · ")}
												&rdquo;
											</p>
										)}
									</div>
									<div className="flex flex-wrap items-center gap-2">
										<Button
											type="button"
											size="xs"
											variant="outline"
											disabled={busy !== null}
											onClick={() =>
												void sendCoachMessage(entry.text, entry.forceDraft, {
													id: entry.id,
													notes: entry.notes,
												})
											}
											className="min-h-9 lg:min-h-7 [@media(pointer:coarse)]:min-h-11"
										>
											Retry send
										</Button>
										{entry.text.trim() && (
											<Button
												type="button"
												size="xs"
												variant="ghost"
												onClick={() => {
													setComposerText((cur) =>
														cur.trim() ? `${entry.text}\n${cur}` : entry.text,
													);
													if (entry.notes.length > 0) {
														setPendingNotes((cur) => [...entry.notes, ...cur]);
													}
													setFailedCoachSends((prev) => prev.filter((x) => x.id !== entry.id));
												}}
												className="min-h-9 lg:min-h-7 [@media(pointer:coarse)]:min-h-11"
											>
												Move back to box
											</Button>
										)}
										<Button
											type="button"
											size="xs"
											variant="ghost"
											onClick={() =>
												setFailedCoachSends((prev) => prev.filter((x) => x.id !== entry.id))
											}
											className="min-h-9 lg:min-h-7 [@media(pointer:coarse)]:min-h-11"
										>
											Dismiss
										</Button>
									</div>
								</div>
							))}
						</div>
					)}

					{/* Docked Native Chat Composer — identical structure to Teach/Practice sessions */}
					<div className="shrink-0 pb-4 pt-2">
						<div className="mx-auto w-full max-w-[46rem] px-4">
							<div className="rounded-2xl border border-border bg-card shadow-lg">
								<Composer
									busy={false}
									canSend={
										busy === null &&
										!savingLibrary &&
										Boolean(composerText.trim() || pendingNotes.length || dictation.active)
									}
									value={composerText}
									onChange={setComposerText}
									onSend={() => void sendCoachMessage(composerText)}
									onStop={() => {}}
									onEscape={dictation.active ? dictation.cancel : undefined}
									placeholder="Message Study Plan Coach"
									defaultDropTarget={false}
									fileInsertion={false}
									onUploadFiles={busy === null ? (files) => void handleFileUpload(files) : undefined}
									uploading={uploading}
								/>
							</div>
							{/* Below-composer bar: Leading actions | Dictate (middle) | ModelControl (right) — exact StatsBar layout */}
							<div
								data-testid="stats-bar"
								className="relative flex flex-wrap sm:flex-nowrap items-center justify-between gap-x-2 gap-y-1.5 sm:gap-3 px-1 sm:px-3 pt-2 text-xs text-muted-foreground"
							>
								<div className="flex shrink-0 items-center gap-1.5">
									<LibraryPicker
										value={goal.libraryRefs ?? []}
										disabled={busy !== null || uploading}
										onChange={(libraryRefs) => updateLibraryRefs(libraryRefs)}
									/>
									{!draft && (
										<Button
											type="button"
											size="xs"
											variant="outline"
											disabled={busy !== null || uploading || savingLibrary}
											onClick={() => void sendCoachMessage(composerText.trim(), true)}
											className="gap-1"
										>
											<SparklesIcon className="size-3" />
											<span>{busy === "draft" ? "Drafting…" : "Draft Plan"}</span>
										</Button>
									)}
								</div>
								<div className="flex min-w-0 flex-1 items-center justify-center">
									<DictationBar dictation={dictation} disabled={busy !== null} />
								</div>
								<ModelControl coach={{ settings: coachModel, onChange: pickCoachModel }} />
							</div>
						</div>
					</div>
				</section>

				{/* RIGHT: Independent-scroll Draft Study Plan Side Panel with non-overlapping footer */}
				{draft && (
					<section
						data-testid="study-plan-draft-preview"
						className={cn(
							"flex min-h-0 flex-col overflow-hidden border-t border-border/60 bg-card/60 lg:border-t-0 lg:border-l",
							mobilePane === "chat" && "max-lg:hidden",
						)}
					>
						{/* Clean Panel Header */}
						<div className="shrink-0 flex items-center justify-between gap-2 border-b border-border/50 px-5 py-3">
							<h2
								ref={draftHeadingRef}
								tabIndex={-1}
								className="text-sm font-semibold text-foreground focus:outline-none"
							>
								Draft Study Plan
							</h2>
							<span className="text-xs text-muted-foreground">
								{draft.nodes.length} topics · {draft.modules.length} sections
							</span>
						</div>

						{/* Independently Scrollable Draft Body (zero overlap with footer!) */}
						<div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 space-y-4">
							<details>
								<summary className="cursor-pointer py-2 text-sm font-medium">Compare with current plan</summary>
								<PlanComparison goal={goal} draft={normalizeDraftForClosedBook(draft, closedBookDraft)} />
							</details>
							{draft.scopeContract.summary && (
								<p className="text-xs text-muted-foreground leading-relaxed">
									{draft.scopeContract.summary}
								</p>
							)}

							{/* Progress Protection Warning when draft drops already-studied topics */}
							{removedProgressNodes.length > 0 && (
								<div
									role="alert"
									data-testid="draft-progress-warning"
									className="rounded-xl border border-warning/45 bg-warning/10 p-3 text-xs space-y-2"
								>
									<div className="flex items-start gap-2">
										<AlertTriangleIcon className="size-4 shrink-0 text-warning mt-0.5" />
										<div className="space-y-1 min-w-0">
											<p className="font-semibold text-foreground">
												This draft removes {removedProgressNodes.length} studied{" "}
												{removedProgressNodes.length === 1 ? "topic" : "topics"}
											</p>
											<p className="text-muted-foreground leading-relaxed">
												{removedProgressNodes.map((n) => n.title).join(", ")}
											</p>
										</div>
									</div>
									<Button
										type="button"
										size="xs"
										variant="outline"
										onClick={restoreRemovedProgressNodes}
									>
										Keep studied topics
									</Button>
								</div>
							)}

							{/* Opt-in prompt when Coach proposes a newer draft while the student has unsaved manual edits */}
							{incomingCoachDraft && (
								<div
									role="status"
									className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-foreground"
								>
									<span>Your Coach proposed an updated draft ({incomingCoachDraft.nodes.length} topics).</span>
									<div className="flex items-center gap-1.5">
										<Button
											type="button"
											size="xs"
											onClick={() => {
												updateDraft(incomingCoachDraft, false);
												setClosedBookDraft(deriveClosedBook(incomingCoachDraft));
												setIncomingCoachDraft(null);
											}}
										>
											Replace my edits
										</Button>
										<Button
											type="button"
											size="xs"
											variant="outline"
											onClick={() => setIncomingCoachDraft(null)}
										>
											Keep mine
										</Button>
									</div>
								</div>
							)}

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
										className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-md px-2.5 py-1 font-medium text-foreground underline underline-offset-2 hover:bg-accent"
									>
										Undo
									</button>
								</div>
							)}

							{/* Modules & Topics */}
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
														className="flex flex-wrap sm:flex-nowrap items-center justify-between gap-2.5 rounded-xl border border-border/50 bg-background/60 px-3 py-2 text-xs"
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
																		"min-h-9 lg:min-h-7 [@media(pointer:coarse)]:min-h-11 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors",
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
																		"min-h-9 lg:min-h-7 [@media(pointer:coarse)]:min-h-11 rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors",
																		node.optional
																			? "bg-accent text-foreground"
																			: "text-muted-foreground hover:text-foreground",
																	)}
																>
																	Optional
																</button>
															</div>
															<div className="ml-2 pl-1.5 border-l border-border/50">
																<button
																	type="button"
																	aria-label={`Remove ${node.title}`}
																	title={`Remove ${node.title}`}
																	onClick={() => removeDraftNode(node.id)}
																	className="flex size-9 lg:size-8 [@media(pointer:coarse)]:size-11 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-destructive"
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
										className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 py-1.5 text-xs text-foreground placeholder:text-muted-foreground/70"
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

							{/* Excluded Topics & Allowed Aids */}
							<div className="space-y-3 border-t border-border/50 pt-3 text-xs">
								<div className="space-y-1.5">
									<p className="font-medium text-muted-foreground">Excluded topics</p>
									{draft.scopeContract.excludedTopics.length > 0 && (
										<div className="flex flex-wrap gap-1.5">
											{draft.scopeContract.excludedTopics.map((ex) => (
												<span
													key={ex}
													className="inline-flex min-h-8 items-center gap-1 rounded-full border border-border/70 bg-background pl-3 pr-1 text-foreground"
												>
													<span>{ex}</span>
													<button
														type="button"
														aria-label={`Remove excluded topic ${ex}`}
														onClick={() =>
															updateDraft({
																...draft,
																scopeContract: {
																	...draft.scopeContract,
																	excludedTopics: draft.scopeContract.excludedTopics.filter((t) => t !== ex),
																},
															})
														}
														className="flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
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
											value={newExcludedInput}
											onChange={(e) => setNewExcludedInput(e.target.value)}
											onKeyDown={(e) => {
												if (e.key === "Enter") {
													e.preventDefault();
													addDraftExcluded();
												}
											}}
											placeholder="Add excluded topic…"
											className="min-h-9 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1 text-xs text-foreground"
										/>
										<button
											type="button"
											onClick={addDraftExcluded}
											aria-label="Add excluded topic"
											className="flex size-9 lg:size-8 [@media(pointer:coarse)]:size-11 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground hover:bg-accent hover:text-foreground"
										>
											<PlusIcon className="size-3.5" />
										</button>
									</div>
								</div>

								<div className="space-y-1.5">
									<div className="flex flex-wrap items-center justify-between gap-2">
										<p className="font-medium text-muted-foreground">Allowed tools &amp; aids</p>
										<label className="inline-flex min-h-8 items-center gap-2 rounded-lg px-1.5 text-xs text-foreground cursor-pointer hover:bg-accent/50">
											<input
												type="checkbox"
												checked={closedBookDraft}
												onChange={(e) => toggleClosedBook(e.target.checked)}
												className="size-3.5 accent-foreground"
											/>
											<span>Closed book</span>
										</label>
									</div>
									{displayPermittedAids.length > 0 && (
										<div className="flex flex-wrap gap-1.5">
											{displayPermittedAids.map((aid) => (
												<span
													key={aid}
													className="inline-flex min-h-8 items-center gap-1 rounded-full border border-border/70 bg-background pl-3 pr-1 text-foreground"
												>
													<span>{aid}</span>
													<button
														type="button"
														aria-label={`Remove aid ${aid}`}
														onClick={() =>
															updateDraft({
																...draft,
																scopeContract: {
																	...draft.scopeContract,
																	permittedAids: draft.scopeContract.permittedAids.filter((a) => a !== aid),
																},
															})
														}
														className="flex size-6 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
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
											value={newAidInput}
											onChange={(e) => setNewAidInput(e.target.value)}
											onKeyDown={(e) => {
												if (e.key === "Enter") {
													e.preventDefault();
													addDraftAid();
												}
											}}
											placeholder="e.g. Scientific calculator"
											className="min-h-9 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1 text-xs text-foreground"
										/>
										<button
											type="button"
											onClick={addDraftAid}
											aria-label="Add allowed aid"
											className="flex size-9 lg:size-8 [@media(pointer:coarse)]:size-11 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground hover:bg-accent hover:text-foreground"
										>
											<PlusIcon className="size-3.5" />
										</button>
									</div>
								</div>
							</div>
						</div>

						{/* Clean, Non-Overlapping Footer CTA */}
						<div className="shrink-0 border-t border-border/60 bg-card px-4 py-3 flex flex-wrap items-center gap-2">
							<Button type="button" variant="outline" disabled={busy !== null} onClick={() => void discardDraft()}>Discard draft</Button>
							<Button
								type="button"
								size="sm"
								disabled={busy !== null || draft.nodes.length === 0}
								onClick={() => void saveDraftPlan()}
								className="min-h-10 flex-1 gap-1.5"
							>
								<CheckCircle2Icon className="size-4" />
								<span>{busy === "apply_draft" ? "Saving…" : "Save Study Plan"}</span>
							</Button>
						</div>
					</section>
				)}
			</div>
		</div>
	);
}
