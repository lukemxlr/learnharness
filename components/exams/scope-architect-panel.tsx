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
	CheckCircle2Icon,
	ChevronDownIcon,
	FileTextIcon,
	PlusIcon,
	SettingsIcon,
	SparklesIcon,
	XIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { uploadAttachmentFile } from "@/components/attachment-staging";
import { Composer } from "@/components/composer";
import { ComposerActions } from "@/components/composer-actions";
import { ModelControl } from "@/components/model-picker";
import { Message, MessageContent, MessageResponse } from "@/components/ai-elements/message";
import { MaterialCoverageStrip } from "@/components/material-coverage-strip";
import { useSettingsDialog } from "@/components/settings/settings-dialog";
import { LibraryPicker, libraryRequest } from "@/components/library/library-picker";
import { formatDateKey } from "@/components/ui/study-format";
import {
	attachmentKindForFile,
	type ChatSettings,
	type GoalWithReadiness,
	type LearningGoal,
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
	onUpdated,
	onPlanSaved,
}: {
	goal: LearningGoal;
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
	const [dragOver, setDragOver] = useState(false);
	const [busy, setBusy] = useState<string | null>(null);
	const [composerText, setComposerText] = useState("");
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

	async function handleFileUpload(files: FileList | File[]) {
		if (uploading || savingLibrary || busy || files.length === 0) return;
		setUploading(true);
		setStatusMessage(null);
		setSaveRetryAction(null);
		setWarnings([]);
		try {
			const uploadedNames: string[] = [];
			const rejected: string[] = [];
			for (const file of Array.from(files)) {
				const kind = attachmentKindForFile(file);
				if (!kind) {
					const extMatch = /\.[^.]+$/.exec(file.name.toLowerCase());
					const ext = extMatch ? extMatch[0] : "this file";
					rejected.push(`${file.name} (${ext})`);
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
			if (rejected.length > 0) {
				setStatusMessage(
					`Unsupported file type: ${rejected.join(", ")}. Supported formats: PDF, images, Markdown, text, LaTeX, HTML, code, Jupyter notebooks, Office (.docx, .pptx, .xlsx, .odt, .odp), and EPUB.`,
				);
			} else if (uploadedNames.length > 0) {
				setStatusMessage(`Added ${uploadedNames.join(", ")}. Ask the coach to build your plan whenever you're ready.`);
			}
		} catch (err) {
			setStatusMessage(err instanceof Error ? err.message : "Could not upload file.");
		} finally {
			setUploading(false);
		}
	}

	async function sendCoachMessage(
		text: string,
		forceDraft = false,
		retryMeta?: { id: string; notes: string[] },
	) {
		if (busy || uploading || savingLibrary) return;
		const notesToSend = retryMeta ? retryMeta.notes : pendingNotes;
		const combined = [text.trim(), ...notesToSend].filter(Boolean).join("\n\n");
		if (!combined) return;
		const sentRevision = draftRevisionRef.current;
		const submittedText = text;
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
		setPendingCoachMessage({ id: entryId, role: "user", content: combined, at: new Date().toISOString() });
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
				body: JSON.stringify({ action: "apply_draft", draft: normalizedDraft }),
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
				setStatusMessage("Study plan saved! Opening your roadmap…");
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

	const [isDesktopViewport, setIsDesktopViewport] = useState(false);
	const coachHeadingRef = useRef<HTMLHeadingElement>(null);

	useEffect(() => {
		if (typeof window === "undefined") return;
		const mq = window.matchMedia("(min-width: 1024px)");
		const sync = () => setIsDesktopViewport(mq.matches);
		sync();
		mq.addEventListener("change", sync);
		return () => mq.removeEventListener("change", sync);
	}, []);

	function focusCoachPane() {
		setMobilePane("chat");
		requestAnimationFrame(() => coachHeadingRef.current?.focus({ preventScroll: false }));
	}

	function focusDraftPane() {
		setMobilePane("draft");
		requestAnimationFrame(() => draftHeadingRef.current?.focus({ preventScroll: false }));
	}

	const step2Current = draft ? (!isDesktopViewport && mobilePane === "chat") : true;
	const step3Current = Boolean(draft) && (isDesktopViewport || mobilePane === "draft");

	return (
		<div className="space-y-4 font-sans" data-testid="study-plan-coach">
			{/* Single Unified 3-Step Strip — on <lg Steps 2 & 3 double as the active view switcher, and on Desktop they focus their respective pane headings */}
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
								onClick={focusCoachPane}
								aria-current={step2Current ? "step" : undefined}
								className={cn(
									"inline-flex min-h-10 lg:min-h-7 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-full border px-3 py-1 font-medium transition-colors",
									mobilePane === "chat"
										? "max-lg:border-foreground/60 max-lg:bg-accent max-lg:text-foreground lg:border-border/60 lg:bg-card lg:text-muted-foreground lg:hover:text-foreground"
										: "border-border/60 bg-card text-muted-foreground hover:text-foreground",
								)}
							>
								<CheckCircle2Icon className="size-3.5 text-[#22c55e] hidden lg:inline" />
								<span>2. Shape with Coach</span>
							</button>
						) : (
							<span
								aria-current="step"
								className="inline-flex min-h-9 lg:min-h-7 items-center gap-1.5 rounded-full border border-foreground/50 bg-accent px-2.5 py-1 font-medium text-foreground"
							>
								<span>2. Shape with Coach</span>
							</span>
						)}
					</li>
					<li aria-hidden="true" className="text-muted-foreground/50">→</li>
					<li>
						{draft ? (
							<button
								type="button"
								onClick={focusDraftPane}
								aria-current={step3Current ? "step" : undefined}
								className={cn(
									"inline-flex min-h-10 lg:min-h-7 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-full border px-3 py-1 font-medium transition-colors",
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
					role={saveRetryAction ? "alert" : "status"}
					className={cn(
						"flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 text-sm",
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
						{needsAiSetup && !draft && !manualOpen && (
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
						<div className="flex flex-1 items-center gap-2.5 min-w-0">
							<div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-accent text-foreground">
								<SparklesIcon className="size-4" />
							</div>
							<div className="min-w-0">
								<h2
									ref={coachHeadingRef}
									tabIndex={-1}
									className="text-sm font-semibold text-foreground focus:outline-none"
								>
									AI Study Plan Coach
								</h2>
								<p className="text-xs text-muted-foreground leading-snug">
									{hasExistingPlan
										? "Chat anytime to refine topics, add slides, or adjust exam rules."
										: "Chat together or drop in your syllabus to shape a tailored study plan."}
								</p>
							</div>
						</div>

					</div>

					{/* Attached Material Chips + Transparent Coverage (shown cleanly inline when present) */}
					{(goal.materials.length > 0 || (goal.latestMaterialCoverage?.length ?? 0) > 0) && (
						<div className="space-y-2 border-b border-border/40 bg-background/40 px-5 py-2.5">
							{goal.materials.length > 0 && (
								<div className="flex flex-wrap items-center gap-2">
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
								</div>
							)}
							<MaterialCoverageStrip
								coverage={goal.latestMaterialCoverage}
								title="Document coverage"
							/>
						</div>
					)}

					{/* Conversation Thread (page scrolls naturally on iPad; bounded scroll only on Desktop side-by-side) */}
					<div
						role="log"
						aria-live="polite"
						aria-relevant="additions"
						aria-label="Study Plan Coach conversation"
						className="lg:max-h-[480px] flex-1 lg:overflow-y-auto px-5 py-4 space-y-3.5"
					>
						{messages.map((msg) => {
							const isUser = msg.role === "user";
							return (
								<Message key={msg.id} from={msg.role}>
									<MessageContent className="font-prose text-base leading-relaxed">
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
										{isUser ? <p className="whitespace-pre-wrap">{msg.content}</p> : <MessageResponse>{msg.content}</MessageResponse>}
										{msg.proposedPlan && (
											<button
												type="button"
												onClick={focusDraftPane}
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
									</MessageContent>
								</Message>
							);
						})}
						{pendingCoachMessage && (
							<Message from="user" data-testid="pending-coach-message">
								<MessageContent className="whitespace-pre-wrap font-prose text-base leading-relaxed">
									{pendingCoachMessage.content}
								</MessageContent>
							</Message>
						)}
						{(busy === "chat" || busy === "draft") && <p role="status" className="text-sm text-muted-foreground">
							{busy === "draft" ? "Drafting plan…" : "Thinking…"}
						</p>}

						{/* 1-Tap Quick Replies from Coach (filter out duplicate Save chip whenever Draft card is active) */}
						{(() => {
							const visibleReplies = latestAssistantReplies.filter(
								(r) => !(draft && draft.nodes.length > 0 && /^\s*save study plan\s*$/i.test(r)),
							);
							if (visibleReplies.length === 0 || busy !== null) return null;
							return (
								<div className="flex flex-wrap gap-2 pt-1">
									{visibleReplies.map((reply) => (
										<button
											key={reply}
											type="button"
											onClick={() => handleQuickReply(reply)}
											className="inline-flex items-center gap-1.5 min-h-11 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-full border border-border/80 bg-background/70 px-3.5 py-1.5 text-left text-xs font-medium text-foreground transition-colors hover:border-foreground/50 hover:bg-accent"
										>
											<span>{reply}</span>
										</button>
									))}
								</div>
							);
						})()}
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
								onClick={focusDraftPane}
								className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 gap-1"
							>
								<span>Review Draft →</span>
							</Button>
						</div>
					)}

					{/* Preserved Failed Messages (kept across ALL failures including AI setup & never cleared by unrelated sends) */}
					{visibleFailedSends.length > 0 && (
						<div className="border-t border-destructive/40 bg-destructive/10 divide-y divide-destructive/20">
							{visibleFailedSends.map((entry) => (
								<div
									key={entry.id}
									role="alert"
									data-testid="coach-failed-message"
									className="px-4 py-2.5 text-xs space-y-2"
								>
									<div className="space-y-0.5">
										<p className="font-semibold text-destructive">{entry.reason}</p>
										<p className="text-foreground/85 line-clamp-2">
											Not sent: &ldquo;
											{[entry.text.trim(), ...entry.notes].filter(Boolean).join(" · ")}
											&rdquo;
										</p>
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

					<div className="border-t border-border/50 p-3">
						<div className="rounded-2xl border border-border bg-card">
							<Composer
								busy={false}
								canSend={busy === null && !savingLibrary && Boolean(composerText.trim() || pendingNotes.length)}
								value={composerText}
								onChange={setComposerText}
								onSend={() => void sendCoachMessage(composerText)}
								onStop={() => {}}
								placeholder="Message Study Plan Coach"
								defaultDropTarget={false}
								onUploadFiles={busy === null ? (files) => void handleFileUpload(files) : undefined}
								uploading={uploading}
								actions={
									<ComposerActions picker={<>
										<ModelControl coach={{ settings: coachModel, onChange: pickCoachModel }} />
										<LibraryPicker value={goal.libraryRefs ?? []} disabled={busy !== null || uploading}
											onChange={async (libraryRefs) => {
												setSavingLibrary(true);
												try {
													const data = await libraryRequest<GoalWithReadiness>(`/api/goals/${encodeURIComponent(goal.id)}`, {
														method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ libraryRefs }),
													});
													onUpdated(data);
												} finally {
													setSavingLibrary(false);
												}
											}} />
										{!draft && (
											<Button type="button" size="sm" variant="outline" disabled={busy !== null || uploading || savingLibrary}
												onClick={() => void sendCoachMessage(composerText.trim() ||
													`Please draft a complete study plan for ${goal.title} based on our conversation and attached materials.`, true)}>
												<SparklesIcon className="size-3.5" />
												{busy === "draft" ? "Drafting plan…" : "Draft Study Plan"}
											</Button>
										)}
									</>} />
								}
							/>
						</div>
					</div>
				</section>

				{/* RIGHT: Live Editable Draft Study Plan Preview (flows cleanly in outer page scroll — zero sliced boxes!) */}
				{draft && (
					<section
						data-testid="study-plan-draft-preview"
						className={cn(
							"flex flex-col rounded-2xl border border-foreground/25 bg-card overflow-clip",
							mobilePane === "chat" && "max-lg:hidden",
						)}
					>
						<div className="p-4 sm:p-5 space-y-4">
							<div className="space-y-1.5">
								<div className="flex items-center justify-between gap-2">
									<h2
										ref={draftHeadingRef}
										tabIndex={-1}
										className="rounded-full bg-accent px-2.5 py-0.5 text-xs font-medium text-foreground focus:outline-none"
									>
										Draft Study Plan
									</h2>
									<span className="text-xs text-muted-foreground">
										{draft.nodes.length} topics · {draft.modules.length} sections
									</span>
								</div>
								<p className="text-sm text-muted-foreground leading-relaxed">
									{draft.scopeContract.summary}
								</p>
							</div>

							{/* Opt-in prompt when Coach proposes a newer draft while the student has unsaved manual edits */}
							{incomingCoachDraft && (
								<div
									role="status"
									className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-foreground"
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
																		"min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors",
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
																		"min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors",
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
																	className="flex size-11 lg:size-9 [@media(pointer:coarse)]:size-11 items-center justify-center rounded-lg text-muted-foreground hover:bg-accent hover:text-destructive"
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

							{/* Excluded Topics & Allowed Aids as Interactive Chips (Enter-key + touch-friendly) */}
							<div className="grid grid-cols-1 gap-3 border-t border-border/50 pt-3 text-xs sm:grid-cols-2">
								<div className="space-y-1.5">
									<p className="font-medium text-muted-foreground">Excluded topics</p>
									<div className="flex flex-wrap gap-1.5">
										{draft.scopeContract.excludedTopics.map((ex) => (
											<span
												key={ex}
												className="inline-flex min-h-11 lg:min-h-8 items-center gap-1 rounded-full border border-border/70 bg-background pl-3 pr-1 text-foreground"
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
													className="flex size-9 lg:size-6 [@media(pointer:coarse)]:size-11 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
												>
													<XIcon className="size-3.5" />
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
											className="min-h-11 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1 text-xs text-foreground"
										/>
										<button
											type="button"
											onClick={addDraftExcluded}
											aria-label="Add excluded topic"
											className="flex size-11 lg:size-8 [@media(pointer:coarse)]:size-11 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground hover:bg-accent hover:text-foreground"
										>
											<PlusIcon className="size-3.5" />
										</button>
									</div>
								</div>

								<div className="space-y-1.5">
									<div className="flex flex-wrap items-center justify-between gap-2">
										<p className="font-medium text-muted-foreground">Allowed tools &amp; aids</p>
										<label className="inline-flex min-h-11 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 items-center gap-2 rounded-lg px-2 text-xs text-foreground cursor-pointer hover:bg-accent/50">
											<input
												type="checkbox"
												checked={closedBookDraft}
												onChange={(e) => toggleClosedBook(e.target.checked)}
												className="size-4 accent-foreground"
											/>
											<span>Closed book</span>
										</label>
									</div>
									{closedBookDraft && (
										<p className="rounded-lg border border-border/60 bg-background/60 px-2.5 py-1.5 text-[11px] text-muted-foreground">
											Closed book (no textbook or notes). Add any specifically allowed tools below (e.g., scientific calculator).
										</p>
									)}
									<div className="flex flex-wrap gap-1.5">
										{displayPermittedAids.map((aid) => (
											<span
												key={aid}
												className="inline-flex min-h-11 lg:min-h-8 items-center gap-1 rounded-full border border-border/70 bg-background pl-3 pr-1 text-foreground"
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
													className="flex size-9 lg:size-6 [@media(pointer:coarse)]:size-11 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
												>
													<XIcon className="size-3.5" />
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
											placeholder="e.g. Scientific calculator"
											className="min-h-11 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 min-w-0 flex-1 rounded-lg border border-border bg-background px-2.5 py-1 text-xs text-foreground"
										/>
										<button
											type="button"
											onClick={addDraftAid}
											aria-label="Add allowed aid"
											className="flex size-11 lg:size-8 [@media(pointer:coarse)]:size-11 shrink-0 items-center justify-center rounded-lg border border-border text-muted-foreground hover:bg-accent hover:text-foreground"
										>
											<PlusIcon className="size-3.5" />
										</button>
									</div>
								</div>
							</div>
						</div>

						{/* ONE unmistakable sticky primary CTA — always reachable without clipping the draft above */}
						<div className="sticky bottom-0 z-10 shrink-0 border-t border-border/75 bg-card/95 shadow-[0_-8px_18px_-12px_rgba(0,0,0,0.45)] backdrop-blur px-5 py-3.5 flex flex-wrap items-center justify-between gap-2">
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

			{/* Manual Topic-List Editor — only shown when no live Draft card is active (avoids two competing topic/rules editors!) */}
			{!draft && (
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
									onChange={(e) => {
										manualDirtyRef.current = true;
										setManualTopics(e.target.value);
									}}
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
										onChange={(e) => {
											manualDirtyRef.current = true;
											setExcludedText(e.target.value);
										}}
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
														onClick={() => {
															manualDirtyRef.current = true;
															setAidsChips((prev) => prev.filter((a) => a !== aid));
														}}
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
													if (v && !aidsChips.includes(v)) {
														manualDirtyRef.current = true;
														setAidsChips((p) => [...p, v]);
													}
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
												if (v && !aidsChips.includes(v)) {
													manualDirtyRef.current = true;
													setAidsChips((p) => [...p, v]);
												}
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
											onChange={(e) => {
												manualDirtyRef.current = true;
												setExamDateDraft(e.target.value);
											}}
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
			)}
		</div>
	);
}
