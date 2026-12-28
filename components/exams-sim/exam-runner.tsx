"use client";

/**
 * M5 Distraction-Free Practice Exam Runner (/exams/sim/[simId]).
 *
 * Wave 1 Student-Friendly Overhaul:
 * - True Focus Mode: auto-hides global app sidebar during active exam simulations (`in_progress`)
 * - Safe Exit confirmation when leaving mid-exam (flushes autosave before navigating)
 * - Honors saved Study & Reviews defaults (`defaultPaperStyle`, `defaultExamTimerVisibility`)
 * - Late Timer Start for GoodNotes prep (pauses countdown until student exports or starts)
 * - Compact numbered task switcher on <lg (iPad Portrait & Split View 540px) — zero horizontal scroll!
 * - 3 prominent top-level answer input tabs (`Type` | `Draw (Apple Pencil)` | `Photo / Scan`)
 *   plus 1-tap Math Symbol bar so students never need to memorize LaTeX syntax
 * - Submit checklist with clickable jumps to unanswered or flagged tasks
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
	AlertTriangleIcon,
	ArrowLeftIcon,
	CameraIcon,
	CheckIcon,
	ChevronDownIcon,
	ClockIcon,
	EraserIcon,
	EyeIcon,
	EyeOffIcon,
	FileCode2Icon,
	FileTextIcon,
	FlagIcon,
	ImagePlusIcon,
	KeyboardIcon,
	LockIcon,
	PauseIcon,
	PenToolIcon,
	PlayIcon,
	SendIcon,
	Undo2Icon,
	XIcon,
} from "lucide-react";
import { TopBar } from "@/components/top-bar";
import { useSidebar } from "@/components/sidebar";
import { Button } from "@/components/ui/button";
import { uploadAttachmentFile } from "@/components/attachment-staging";
import {
	differingExamAnswers,
	EXAM_ANSWER_INPUT_ACCEPT,
	type ExamAnswerEdits,
	isGoodNotesPageConfirmedBlankAll,
	isGoodNotesPageConfirmedBlankForTask,
	selectGoodNotesPagesForGrading,
	type DefaultExamTimerVisibility,
	type DefaultPaperStyle,
	type ExamTaskDraftAnswer,
	type MockExamSimulation,
	type UserSettings,
} from "@/src/core";
import { GoodNotesPanel } from "./goodnotes-panel";
import { ExamResultsView } from "./exam-results-view";
import { MarkdownMathView } from "./markdown-math-view";
import { cn } from "@/lib/utils";

interface SketchStroke {
	id?: string;
	tool: "pen" | "eraser";
	points: Array<{ x: number; y: number }>;
}

type AnswerInputTab = "type" | "draw" | "upload";

const MATH_SNIPPETS: ReadonlyArray<{ label: string; title: string; insert: string; selectToken?: string }> = [
	{ label: "a/b", title: "Fraction", insert: "$\\frac{a}{b}$", selectToken: "a" },
	{ label: "xⁿ", title: "Exponent", insert: "$x^{2}$", selectToken: "2" },
	{ label: "√", title: "Square root", insert: "$\\sqrt{x}$", selectToken: "x" },
	{ label: "∫", title: "Integral", insert: "$\\int_{a}^{b} f(x)\\,dx$", selectToken: "f(x)" },
	{ label: "∑", title: "Sum", insert: "$\\sum_{k=1}^{n} a_k$", selectToken: "a_k" },
	{ label: "lim", title: "Limit", insert: "$\\lim_{x \\to 0} f(x)$", selectToken: "0" },
	{ label: "∞", title: "Infinity", insert: "$\\infty$" },
	{ label: "π", title: "Pi", insert: "$\\pi$" },
	{ label: "≤", title: "Less than or equal", insert: "$\\le$" },
	{ label: "≥", title: "Greater than or equal", insert: "$\\ge$" },
	{ label: "±", title: "Plus-minus", insert: "$\\pm$" },
];

function formatClock(totalSeconds: number): string {
	const s = Math.max(0, Math.floor(totalSeconds));
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const sec = s % 60;
	const pad = (n: number) => String(n).padStart(2, "0");
	return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

export function ExamRunner({ initialSimulation, resumableTopicIds }: { initialSimulation: MockExamSimulation; resumableTopicIds?: readonly string[] }) {
	const router = useRouter();
	const { setFocusMode } = useSidebar();
	const [sim, setSim] = useState<MockExamSimulation>(initialSimulation);
	const [mode, setMode] = useState<"digital" | "goodnotes">(
		initialSimulation.goodNotesUpload ? "goodnotes" : "digital",
	);
	const [activeTaskIndex, setActiveTaskIndex] = useState(0);
	const [inputTab, setInputTab] = useState<AnswerInputTab>("type");
	const [answerPreview, setAnswerPreview] = useState(false);
	const [elapsedSeconds, setElapsedSeconds] = useState(initialSimulation.elapsedSeconds || 0);
	const [timerHidden, setTimerHidden] = useState(false);
	const [defaultPaperStyle, setDefaultPaperStyle] = useState<DefaultPaperStyle>("squared");
	const [goodNotesPrepStarted, setGoodNotesPrepStarted] = useState(
		Boolean(initialSimulation.goodNotesUpload) || (initialSimulation.elapsedSeconds || 0) > 0,
	);
	const [timerRunning, setTimerRunning] = useState(
		initialSimulation.status === "in_progress" &&
			initialSimulation.durationMinutes !== null &&
			(initialSimulation.elapsedSeconds || 0) < initialSimulation.durationMinutes * 60,
	);
	const [saveState, setSaveState] = useState<"saved" | "saving" | "unsaved">("saved");
	const [saveError, setSaveError] = useState<string | null>(null);
	const [exitSaveFailed, setExitSaveFailed] = useState(false);
	const [localCacheOk, setLocalCacheOk] = useState(true);
	const localCacheOkRef = useRef(true);
	const [restoredDraftNotice, setRestoredDraftNotice] = useState<string | null>(null);
	const [submitting, setSubmitting] = useState(false);
	const [confirmSubmit, setConfirmSubmit] = useState(false);
	const [confirmExit, setConfirmExit] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [submitFailed, setSubmitFailed] = useState(false);
	const [mathKeypadOpen, setMathKeypadOpen] = useState(false);
	const [mathBuilder, setMathBuilder] = useState<null | "fraction" | "exponent">(null);
	const [mathFieldA, setMathFieldA] = useState("");
	const [mathFieldB, setMathFieldB] = useState("");
	const [mobilePreviewOpen, setMobilePreviewOpen] = useState(false);
	const [sketchTool, setSketchTool] = useState<"pen" | "eraser">("pen");
	const [pencilOnly, setPencilOnly] = useState(false);
	const [strokeCount, setStrokeCount] = useState(0);
	const [savingSketchTaskId, setSavingSketchTaskId] = useState<string | null>(null);
	const savingSketch = savingSketchTaskId !== null;
	const [uploadingAttachmentCount, setUploadingAttachmentCount] = useState(0);
	const [goodNotesBusy, setGoodNotesBusy] = useState(false);
	const [dragUploadActive, setDragUploadActive] = useState(false);

	const textareaRef = useRef<HTMLTextAreaElement>(null);
	const fileInputRef = useRef<HTMLInputElement>(null);
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const drawingRef = useRef(false);
	const strokesRef = useRef<SketchStroke[]>([]);
	const activeStrokeRef = useRef<SketchStroke | null>(null);
	const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const dirtyRef = useRef(false);
	const draftRevisionRef = useRef(0);
	const savedRevisionRef = useRef(0);
	const lastCachedRevisionRef = useRef(0);
	const saveChainRef = useRef<Promise<boolean>>(Promise.resolve(true));
	const pageLeavingRef = useRef(false);
	const lastPersistedElapsedRef = useRef(initialSimulation.elapsedSeconds || 0);
	const latestAnswersRef = useRef(sim.answers);
	// Retain the learner's intent through submit, even after a successful PUT.
	// Only the delta against the latest confirmation needs writing on autosave.
	const editsRef = useRef<ExamAnswerEdits>({});
	const confirmedRef = useRef(initialSimulation.answers);
	const conflictsRef = useRef<string[]>([]);
	const [conflict, setConflict] = useState<ExamTaskDraftAnswer>();
	const conflictId = conflict?.taskId;
	const cachedDraftRef = useRef<string | null>(null);
	const latestElapsedRef = useRef(elapsedSeconds);
	latestElapsedRef.current = elapsedSeconds;
	const latestStatusRef = useRef(sim.status);
	latestStatusRef.current = sim.status;
	// Per-task sketch draft store & revision counter so switching tasks or drawing during upload NEVER discards strokes!
	const sketchDraftsByTaskRef = useRef<Map<string, SketchStroke[]>>(new Map());
	const sketchRevisionByTaskRef = useRef<Map<string, number>>(new Map());
	const [unsavedSketchTaskIds, setUnsavedSketchTaskIds] = useState<string[]>([]);
	const [reviewingFromChecklist, setReviewingFromChecklist] = useState(false);
	const submitChecklistHeadingRef = useRef<HTMLParagraphElement>(null);
	const activeTaskHeadingRef = useRef<HTMLHeadingElement>(null);

	useEffect(() => {
		if (!confirmSubmit) return;
		setReviewingFromChecklist(false);
		requestAnimationFrame(() => {
			submitChecklistHeadingRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
			submitChecklistHeadingRef.current?.focus({ preventScroll: true });
		});
	}, [confirmSubmit]);

	const isGraded = sim.status === "graded" && Boolean(sim.grading);
	const activeTask = sim.tasks[activeTaskIndex] ?? sim.tasks[0];
	const activeTaskIdRef = useRef<string | undefined>(activeTask?.id);
	activeTaskIdRef.current = activeTask?.id;
	const hasUploadsInFlight = savingSketch || uploadingAttachmentCount > 0 || goodNotesBusy;
	const durationSeconds = sim.durationMinutes !== null ? sim.durationMinutes * 60 : null;
	const remainingSeconds = durationSeconds !== null ? Math.max(0, durationSeconds - elapsedSeconds) : null;
	const timeIsUp = !isGraded && durationSeconds !== null && remainingSeconds === 0;
	const timerPausedForGoodNotesPrep =
		!isGraded && mode === "goodnotes" && durationSeconds !== null && !goodNotesPrepStarted && !sim.goodNotesUpload;

	// True Focus Mode: hide the global app sidebar while taking a practice exam
	useEffect(() => {
		setFocusMode(!isGraded);
		return () => setFocusMode(false);
	}, [isGraded, setFocusMode]);

	// Honor user's Study & Reviews defaults (paper style + default timer visibility)
	useEffect(() => {
		let alive = true;
		fetch("/api/settings")
			.then((r) => (r.ok ? (r.json() as Promise<{ settings?: UserSettings | null }>) : null))
			.then((body) => {
				if (!alive || !body?.settings?.learner) return;
				const learner = body.settings.learner;
				if (learner.defaultPaperStyle) setDefaultPaperStyle(learner.defaultPaperStyle);
				const vis: DefaultExamTimerVisibility | undefined = learner.defaultExamTimerVisibility;
				if (vis === "hidden" || vis === "untimed") setTimerHidden(true);
			})
			.catch(() => {});
		return () => {
			alive = false;
		};
	}, []);

	// Pause timer automatically while preparing GoodNotes sheet if exam hasn't started yet
	useEffect(() => {
		if (timerPausedForGoodNotesPrep && timerRunning) {
			setTimerRunning(false);
		}
	}, [timerPausedForGoodNotesPrep, timerRunning]);

	// Reset preview state when switching tasks
	useEffect(() => {
		setAnswerPreview(false);
	}, [activeTaskIndex]);

	// Wall-clock elapsed timer anchored to real timestamps so iPad background throttling
	// (e.g. switching to GoodNotes) never stretches timed practice exams.
	const timerAnchorRef = useRef<{ startedAtMs: number; baseElapsed: number } | null>(null);
	useEffect(() => {
		if (!timerRunning || isGraded || submitting) {
			timerAnchorRef.current = null;
			return;
		}
		timerAnchorRef.current = {
			startedAtMs: Date.now(),
			baseElapsed: latestElapsedRef.current,
		};
		const syncClock = () => {
			const anchor = timerAnchorRef.current;
			if (!anchor) return;
			const computed = anchor.baseElapsed + Math.max(0, Math.floor((Date.now() - anchor.startedAtMs) / 1000));
			if (durationSeconds !== null && computed >= durationSeconds) {
				setElapsedSeconds(durationSeconds);
				setTimerRunning(false);
				timerAnchorRef.current = null;
				return;
			}
			setElapsedSeconds(computed);
		};
		const id = setInterval(syncClock, 500);
		const onVis = () => {
			if (document.visibilityState === "visible") syncClock();
		};
		document.addEventListener("visibilitychange", onVis);
		window.addEventListener("focus", syncClock);
		return () => {
			clearInterval(id);
			document.removeEventListener("visibilitychange", onVis);
			window.removeEventListener("focus", syncClock);
			timerAnchorRef.current = null;
		};
	}, [timerRunning, isGraded, submitting, durationSeconds]);

	const localDraftKey = `lh:exam-draft:${sim.id}`;
	const persistLocalDraft = useCallback(
		(expectedRevision?: number): boolean => {
			if (typeof window === "undefined") return false;
			const currentRevision = draftRevisionRef.current;
			// Reject stale write attempts from an older in-flight autosave so newer edits are never overwritten
			if (expectedRevision !== undefined && expectedRevision < currentRevision) {
				return localCacheOkRef.current && lastCachedRevisionRef.current >= currentRevision;
			}
			if (latestStatusRef.current === "submitted" || latestStatusRef.current === "graded") {
				try {
					window.localStorage.removeItem(localDraftKey);
				} catch {
					// ignore
				}
				return true;
			}
			const sketchesObj: Record<string, SketchStroke[]> = {};
			for (const [tid, strokes] of sketchDraftsByTaskRef.current.entries()) {
				if (strokes.length > 0) sketchesObj[tid] = strokes;
			}
			const hasSketches = Object.keys(sketchesObj).length > 0;
			const hasUnpersistedTime = latestElapsedRef.current > lastPersistedElapsedRef.current;
			if (!dirtyRef.current && !hasSketches && !hasUnpersistedTime) {
				try {
					// Another tab or a remounted runner may already own the recovery slot.
					if (window.localStorage.getItem(localDraftKey) === cachedDraftRef.current) {
						window.localStorage.removeItem(localDraftKey);
						cachedDraftRef.current = null;
					}
				} catch {
					// ignore
				}
				lastCachedRevisionRef.current = Math.max(lastCachedRevisionRef.current, currentRevision);
				localCacheOkRef.current = true;
				setLocalCacheOk(true);
				return true;
			}
			try {
				const raw = JSON.stringify({
					savedAt: Date.now(),
					revision: currentRevision,
					elapsedSeconds: latestElapsedRef.current,
					answers: editsRef.current,
					partialAnswers: true,
					sketches: sketchesObj,
				});
				window.localStorage.setItem(localDraftKey, raw);
				cachedDraftRef.current = raw;
				lastCachedRevisionRef.current = Math.max(lastCachedRevisionRef.current, currentRevision);
				localCacheOkRef.current = true;
				setLocalCacheOk(true);
				return true;
			} catch {
				localCacheOkRef.current = false;
				setLocalCacheOk(false);
				return false;
			}
		},
		[localDraftKey],
	);

	const acceptConfirmation = useCallback((server: MockExamSimulation) => {
		confirmedRef.current = server.answers;
		const pending = differingExamAnswers(editsRef.current, server.answers);
		const answers = { ...server.answers };
		for (const [id, delta] of Object.entries(pending)) {
			answers[id] = { ...answers[id]!, ...delta };
		}
		latestAnswersRef.current = answers;
		setSim(cur => ({ ...cur, answers, attachmentMeta: { ...cur.attachmentMeta, ...server.attachmentMeta } }));
		const conflicts = Object.keys(pending);
		if (!conflicts.length) return true;
		conflictsRef.current = conflicts;
		setConflict(server.answers[conflicts[0]!]);
		setConfirmSubmit(false);
		setRestoredDraftNotice(null);
		setSaveError(null);
		setSaveState("unsaved");
		dirtyRef.current = true;
		persistLocalDraft();
		return false;
	}, [persistLocalDraft]);

	const flushAutosave = useCallback(
		async (keepalive = false): Promise<boolean> => {
			if (latestStatusRef.current === "submitted" || latestStatusRef.current === "graded") return true;
			if (autosaveTimerRef.current) {
				clearTimeout(autosaveTimerRef.current);
				autosaveTimerRef.current = null;
			}
			const runSave = async (): Promise<boolean> => {
				if (pageLeavingRef.current || conflictsRef.current.length) return false;
				// Capture revision, answers, and elapsed time ATOMICALLY together when this save actually starts,
				// so a queued background/keepalive save can NEVER pair a newer revision number with an older snapshot.
				const targetRevision = draftRevisionRef.current;
				const answersToSave = differingExamAnswers(editsRef.current, confirmedRef.current);
				const elapsedToSave = latestElapsedRef.current;
				if (!keepalive) setSaveState("saving");
				try {
					const res = await fetch(`/api/exams/simulations/${encodeURIComponent(sim.id)}/draft`, {
						method: "PUT",
						headers: { "content-type": "application/json" },
						keepalive,
						body: JSON.stringify({
							answers: answersToSave,
							elapsedSeconds: elapsedToSave,
						}),
					});
					if (res.ok) {
						const { simulation } = await res.json() as { simulation: MockExamSimulation };
						if (simulation?.id !== sim.id || !simulation.answers || Object.keys(editsRef.current).some(id => !simulation.answers[id])) {
							throw new Error("Missing draft confirmation");
						}
						lastPersistedElapsedRef.current = elapsedToSave;
						const exactCurrentSaved = draftRevisionRef.current === targetRevision;
						if (exactCurrentSaved) {
							if (!acceptConfirmation(simulation)) return false;
							savedRevisionRef.current = targetRevision;
							dirtyRef.current = false;
							persistLocalDraft(targetRevision);
							if (!keepalive) {
								setSaveState("saved");
								setSaveError(null);
								setExitSaveFailed(false);
							}
						} else {
							// A later edit (including undo) must be diffed against what actually landed.
							confirmedRef.current = simulation.answers;
							if (!keepalive) setSaveState("unsaved");
						}
						return true;
					}
					if (!keepalive) {
						// Always cache the LATEST revision on disk, never the stale in-flight snapshot
						const cachedLocally = persistLocalDraft(draftRevisionRef.current);
						setSaveState("unsaved");
						setSaveError(
							cachedLocally
								? "Could not save your latest changes. Your work is cached on this device — check your connection and retry."
								: "Could not save your latest changes, and local device storage is unavailable. Keep this tab open and retry saving.",
						);
					}
					return false;
				} catch {
					if (!keepalive) {
						const cachedLocally = persistLocalDraft(draftRevisionRef.current);
						setSaveState("unsaved");
						setSaveError(
							cachedLocally
								? "Could not reach the server to save your latest changes. Your answers are safely cached on this device — retry saving."
								: "Could not reach the server to save your latest changes, and local device storage is unavailable. Keep this tab open and retry saving.",
						);
					}
					return false;
				}
			};
			const chained = saveChainRef.current.then(runSave, runSave);
			saveChainRef.current = chained;
			const ok = await chained;
			if (!ok) return false;
			// If newer edits arrived while this write was in flight, flush the latest revision too
			if (!keepalive && draftRevisionRef.current > savedRevisionRef.current) {
				return flushAutosave(false);
			}
			return draftRevisionRef.current <= savedRevisionRef.current;
		},
		[sim.id, persistLocalDraft, acceptConfirmation],
	);

	function resolveConflict(id: string, keepLocal: boolean) {
		const remote = confirmedRef.current[id]!;
		const edits = { ...editsRef.current };
		if (keepLocal) {
			const updatedAt = new Date(Math.max(Date.now(), Date.parse(remote.updatedAt) + 1)).toISOString();
			edits[id] = { ...edits[id], updatedAt };
		} else {
			delete edits[id];
		}
		editsRef.current = edits;
		const answers = { ...latestAnswersRef.current, [id]: { ...remote, ...edits[id] } };
		latestAnswersRef.current = answers;
		setSim(cur => ({ ...cur, answers }));
		conflictsRef.current = conflictsRef.current.filter(taskId => taskId !== id);
		const next = conflictsRef.current[0];
		setConflict(next ? confirmedRef.current[next] : undefined);
		draftRevisionRef.current++;
		persistLocalDraft();
		if (!conflictsRef.current.length) void flushAutosave();
	}

	const scheduleAutosave = useCallback(() => {
		draftRevisionRef.current += 1;
		dirtyRef.current = true;
		persistLocalDraft();
		setSaveState("unsaved");
		if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
		autosaveTimerRef.current = setTimeout(() => {
			void flushAutosave();
		}, 700);
	}, [flushAutosave, persistLocalDraft]);

	// Periodically persist elapsed timer progress (every 15s while running)
	useEffect(() => {
		if (isGraded || !timerRunning) return;
		if (elapsedSeconds - lastPersistedElapsedRef.current >= 15) {
			void flushAutosave();
		}
	}, [elapsedSeconds, isGraded, timerRunning, flushAutosave]);

	// Cache synchronously on full navigation. Visibility changes can still sync
	// while the document is active; queued fetches must not start after pagehide.
	useEffect(() => {
		const hasPendingProgress = () =>
			dirtyRef.current || latestElapsedRef.current - lastPersistedElapsedRef.current >= 2;
		const onPageHide = () => {
			pageLeavingRef.current = true;
			if (autosaveTimerRef.current) {
				clearTimeout(autosaveTimerRef.current);
				autosaveTimerRef.current = null;
			}
			persistLocalDraft();
		};
		const onPageShow = (event: PageTransitionEvent) => {
			pageLeavingRef.current = false;
			if (event.persisted && hasPendingProgress()) void flushAutosave();
		};
		const onVisibility = () => {
			if (document.visibilityState !== "hidden" || pageLeavingRef.current || !hasPendingProgress()) return;
			persistLocalDraft();
			void flushAutosave(true);
		};
		window.addEventListener("pagehide", onPageHide);
		window.addEventListener("pageshow", onPageShow);
		document.addEventListener("visibilitychange", onVisibility);
		return () => {
			window.removeEventListener("pagehide", onPageHide);
			window.removeEventListener("pageshow", onPageShow);
			document.removeEventListener("visibilitychange", onVisibility);
			if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
		};
	}, [flushAutosave, persistLocalDraft]);

	const submittingRef = useRef(false);
	submittingRef.current = submitting;

	const mutateTaskAnswer = useCallback(
		(taskId: string, updater: (prev: ExamTaskDraftAnswer) => ExamTaskDraftAnswer) => {
			if (submittingRef.current || latestStatusRef.current === "submitted" || latestStatusRef.current === "graded") {
				return;
			}
			const prev: ExamTaskDraftAnswer = latestAnswersRef.current[taskId] ?? {
				taskId,
				text: "",
				attachmentIds: [],
				flagged: false,
				updatedAt: "",
			};
			const editedAt = Math.max(Date.now(), (Date.parse(prev.updatedAt) || 0) + 1);
			const nextAnswers = {
				...latestAnswersRef.current,
				[taskId]: {
					...updater(prev),
					taskId,
					updatedAt: new Date(editedAt).toISOString(),
				},
			};
			const changed = differingExamAnswers({ [taskId]: nextAnswers[taskId]! }, { [taskId]: prev });
			if (!changed[taskId]) return;
			// Editing during a conflict must not turn a reload into an implicit "keep mine".
			if (conflictsRef.current.includes(taskId)) changed[taskId].updatedAt = confirmedRef.current[taskId]!.updatedAt;
			editsRef.current[taskId] = { ...editsRef.current[taskId], ...changed[taskId] };
			latestAnswersRef.current = nextAnswers;
			setSim((cur) => ({ ...cur, answers: nextAnswers }));
			scheduleAutosave();
		},
		[scheduleAutosave],
	);

	function updateTaskAnswer(taskId: string, patch: Partial<ExamTaskDraftAnswer>) {
		mutateTaskAnswer(taskId, (prev) => ({ ...prev, ...patch }));
	}

	function insertMathSnippet(snippet: string, selectToken?: string) {
		if (!activeTask) return;
		const el = textareaRef.current;
		const curText = sim.answers[activeTask.id]?.text ?? "";
		if (el && !answerPreview) {
			const start = el.selectionStart ?? curText.length;
			const end = el.selectionEnd ?? curText.length;
			const next = `${curText.slice(0, start)}${snippet}${curText.slice(end)}`;
			updateTaskAnswer(activeTask.id, { text: next });
			requestAnimationFrame(() => {
				el.focus();
				const tokenOffset = selectToken ? snippet.indexOf(selectToken) : -1;
				if (selectToken && tokenOffset >= 0) {
					el.setSelectionRange(start + tokenOffset, start + tokenOffset + selectToken.length);
				} else {
					const cursor = start + snippet.length;
					el.setSelectionRange(cursor, cursor);
				}
			});
		} else {
			updateTaskAnswer(activeTask.id, { text: curText ? `${curText} ${snippet}` : snippet });
			setAnswerPreview(false);
		}
	}

	async function attachFilesToTask(taskId: string, files: FileList | null) {
		if (!files || files.length === 0) return;
		setUploadingAttachmentCount((c) => c + 1);
		setError(null);
		try {
			const ids: string[] = [];
			for (const f of Array.from(files)) {
				const uploaded = await uploadAttachmentFile(f);
				ids.push(uploaded.id);
			}
			mutateTaskAnswer(taskId, (prev) => ({
				...prev,
				attachmentIds: [...prev.attachmentIds, ...ids],
			}));
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not upload attachment.");
		} finally {
			setUploadingAttachmentCount((c) => Math.max(0, c - 1));
			if (fileInputRef.current) fileInputRef.current.value = "";
		}
	}

	function removeAttachmentFromTask(taskId: string, attachmentId: string) {
		mutateTaskAnswer(taskId, (prev) => ({
			...prev,
			attachmentIds: prev.attachmentIds.filter((id) => id !== attachmentId),
		}));
	}

	// HiDPI Sketchpad with stroke history, Pen/Eraser, Undo, and Apple Pencil palm rejection
	const redrawCanvas = useCallback(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;
		const ctx = canvas.getContext("2d");
		if (!ctx) return;
		ctx.fillStyle = "#ffffff";
		ctx.fillRect(0, 0, canvas.width, canvas.height);

		for (const stroke of strokesRef.current) {
			if (stroke.points.length === 0) continue;
			ctx.strokeStyle = stroke.tool === "eraser" ? "#ffffff" : "#111827";
			ctx.lineWidth = stroke.tool === "eraser" ? 18 : 3;
			ctx.lineCap = "round";
			ctx.lineJoin = "round";
			ctx.beginPath();
			ctx.moveTo(stroke.points[0]!.x, stroke.points[0]!.y);
			if (stroke.points.length === 1) {
				ctx.lineTo(stroke.points[0]!.x + 0.1, stroke.points[0]!.y + 0.1);
			} else {
				for (let i = 1; i < stroke.points.length; i++) {
					ctx.lineTo(stroke.points[i]!.x, stroke.points[i]!.y);
				}
			}
			ctx.stroke();
		}
	}, []);

	const syncTaskSketchDraft = useCallback(
		(taskId: string, strokes: SketchStroke[]) => {
			const copied = strokes.map((s) => ({
				...(s.id ? { id: s.id } : {}),
				tool: s.tool,
				points: s.points.map((p) => ({ ...p })),
			}));
			sketchRevisionByTaskRef.current.set(taskId, (sketchRevisionByTaskRef.current.get(taskId) ?? 0) + 1);
			if (copied.length > 0) {
				sketchDraftsByTaskRef.current.set(taskId, copied);
			} else {
				sketchDraftsByTaskRef.current.delete(taskId);
			}
			setUnsavedSketchTaskIds([...sketchDraftsByTaskRef.current.keys()]);
			persistLocalDraft();
		},
		[persistLocalDraft],
	);

	// Reconcile any locally cached unsaved edits or unattached sketches after reload / iPad interruption
	useEffect(() => {
		if (typeof window === "undefined") return;
		if (initialSimulation.status === "submitted" || initialSimulation.status === "graded") {
			try {
				window.localStorage.removeItem(localDraftKey);
			} catch {
				// ignore
			}
			return;
		}
		try {
			const raw = window.localStorage.getItem(localDraftKey);
			if (!raw) return;
			cachedDraftRef.current = raw;
			const parsed = JSON.parse(raw) as {
				savedAt?: number;
				elapsedSeconds?: number;
				answers?: ExamAnswerEdits;
				partialAnswers?: boolean;
				sketches?: Record<string, SketchStroke[]>;
			};
			let restoredAnyAnswer = false;
			let restoredAnySketch = false;
			const serverUpdatedMs = Date.parse(initialSimulation.updatedAt) || 0;
			const mergedAnswers: Record<string, ExamTaskDraftAnswer> = { ...initialSimulation.answers };
			if (parsed.answers && typeof parsed.answers === "object") {
				for (const [tid, localAns] of Object.entries(parsed.answers)) {
					if (!localAns || typeof localAns !== "object") continue;
					const serverAns = initialSimulation.answers[tid];
					if (!serverAns) continue;
					const localMs = Date.parse(localAns.updatedAt ?? "") || (parsed.savedAt ?? 0);
					const serverMs = Date.parse(serverAns.updatedAt) || serverUpdatedMs;
					// Legacy snapshots also contain untouched tasks. New caches only
					// contain edits, including rejected ones older than the server.
					if (!parsed.partialAnswers && localMs <= serverMs) continue;
					const delta = differingExamAnswers({ [tid]: localAns }, initialSimulation.answers)[tid];
					if (!delta) continue;
					delta.updatedAt = new Date(localMs).toISOString();
					editsRef.current[tid] = delta;
					mergedAnswers[tid] = { ...serverAns, ...delta };
					restoredAnyAnswer = true;
				}
			}
			if (parsed.sketches && typeof parsed.sketches === "object") {
				for (const [tid, strokes] of Object.entries(parsed.sketches)) {
					if (Array.isArray(strokes) && strokes.length > 0) {
						sketchDraftsByTaskRef.current.set(tid, strokes);
						restoredAnySketch = true;
					}
				}
				if (restoredAnySketch) {
					setUnsavedSketchTaskIds([...sketchDraftsByTaskRef.current.keys()]);
				}
			}
			if (restoredAnyAnswer) {
				latestAnswersRef.current = mergedAnswers;
				setSim((cur) => ({ ...cur, answers: mergedAnswers }));
				dirtyRef.current = true;
				draftRevisionRef.current += 1;
				setSaveState("unsaved");
			}
			const cachedElapsed = typeof parsed.elapsedSeconds === "number" && Number.isFinite(parsed.elapsedSeconds)
				? Math.min(Math.floor(parsed.elapsedSeconds), durationSeconds ?? Number.MAX_SAFE_INTEGER)
				: 0;
			const restoredElapsed = cachedElapsed > latestElapsedRef.current;
			if (restoredElapsed) {
				latestElapsedRef.current = cachedElapsed;
				setElapsedSeconds(cachedElapsed);
				if (timerAnchorRef.current) {
					timerAnchorRef.current = { startedAtMs: Date.now(), baseElapsed: cachedElapsed };
				}
			}
			if (restoredAnyAnswer || restoredElapsed) void flushAutosave();
			if (restoredAnyAnswer || restoredAnySketch) {
				setRestoredDraftNotice(
					restoredAnySketch && !restoredAnyAnswer
						? "Restored your unattached sketch from this device — open Draw to review or attach it."
						: "Restored your unsaved local exam edits from this device and syncing them now.",
				);
			}
		} catch {
			// ignore corrupted localStorage entry
		}
	}, [localDraftKey, initialSimulation.id]);

	function clearCanvas() {
		strokesRef.current = [];
		activeStrokeRef.current = null;
		setStrokeCount(0);
		if (activeTask) syncTaskSketchDraft(activeTask.id, []);
		redrawCanvas();
	}

	function undoStroke() {
		if (strokesRef.current.length === 0) return;
		strokesRef.current.pop();
		setStrokeCount(strokesRef.current.length);
		if (activeTask) syncTaskSketchDraft(activeTask.id, strokesRef.current);
		redrawCanvas();
	}

	useEffect(() => {
		if (inputTab !== "draw" || !activeTask) return;
		const canvas = canvasRef.current;
		if (!canvas) return;
		const dpr = Math.min(2, window.devicePixelRatio || 1);
		const cssW = 720;
		const cssH = 300;
		canvas.width = Math.round(cssW * dpr);
		canvas.height = Math.round(cssH * dpr);
		const saved = sketchDraftsByTaskRef.current.get(activeTask.id) ?? [];
		strokesRef.current = saved.map((s, idx) => ({
			id: s.id ?? `restored-${idx}`,
			tool: s.tool,
			points: s.points.map((p) => ({ ...p })),
		}));
		setStrokeCount(strokesRef.current.length);
		redrawCanvas();
	}, [inputTab, activeTask?.id, redrawCanvas]);

	function pointerPos(e: React.PointerEvent<HTMLCanvasElement>) {
		const rect = e.currentTarget.getBoundingClientRect();
		const scaleX = e.currentTarget.width / rect.width;
		const scaleY = e.currentTarget.height / rect.height;
		return { x: (e.clientX - rect.left) * scaleX, y: (e.clientY - rect.top) * scaleY };
	}

	async function saveSketchToTask() {
		if (!activeTask || !canvasRef.current || savingSketchTaskId) return;
		const targetTaskId = activeTask.id;
		const targetTaskNumber = activeTask.number;
		// Snapshot stable stroke IDs so Undo/Clear/new strokes can NEVER mis-slice the canvas
		const uploadedIds = new Set(
			strokesRef.current.map((s, idx) => {
				if (!s.id) s.id = `stroke-${Date.now()}-${idx}`;
				return s.id;
			}),
		);
		syncTaskSketchDraft(targetTaskId, strokesRef.current);
		setSavingSketchTaskId(targetTaskId);
		setError(null);
		try {
			const blob = await new Promise<Blob | null>((resolve) => canvasRef.current?.toBlob(resolve, "image/png"));
			if (!blob) {
				setError("Could not capture sketch image.");
				return;
			}
			const file = new File([blob], `task-${targetTaskNumber}-sketch.png`, { type: "image/png" });
			const uploaded = await uploadAttachmentFile(file);
			mutateTaskAnswer(targetTaskId, (prev) => ({
				...prev,
				attachmentIds: [...prev.attachmentIds, uploaded.id],
			}));
			const currentTaskStrokes = sketchDraftsByTaskRef.current.get(targetTaskId) ?? [];
			const remainingStrokes = currentTaskStrokes.filter((s) => !s.id || !uploadedIds.has(s.id));
			syncTaskSketchDraft(targetTaskId, remainingStrokes);
			if (activeTaskIdRef.current === targetTaskId) {
				const liveRemaining = strokesRef.current.filter((s) => !s.id || !uploadedIds.has(s.id));
				strokesRef.current = liveRemaining;
				setStrokeCount(strokesRef.current.length);
				redrawCanvas();
			}
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not attach sketch.");
		} finally {
			setSavingSketchTaskId(null);
		}
	}

	async function handleExitExam(forceWithoutSaving = false) {
		persistLocalDraft();
		if (!forceWithoutSaving) {
			const savedOk = await flushAutosave();
			if (!savedOk) {
				setExitSaveFailed(true);
				return;
			}
		}
		router.push(sim.goalId ? `/exams/${sim.goalId}` : "/exams");
	}

	async function syncAlreadyGradedSimulation(): Promise<MockExamSimulation | null> {
		try {
			const res = await fetch(`/api/exams/simulations/${encodeURIComponent(sim.id)}`, { cache: "no-store" });
			if (!res.ok) return null;
			const data = (await res.json().catch(() => ({}))) as { simulation?: MockExamSimulation };
			if (data.simulation?.status === "graded" && data.simulation.grading) {
				setTimerRunning(false);
				dirtyRef.current = false;
				try {
					window.localStorage.removeItem(localDraftKey);
				} catch {
					// ignore
				}
				setSim(data.simulation);
				return data.simulation;
			}
			return data.simulation ?? null;
		} catch {
			return null;
		}
	}

	async function handleSubmitAndGrade() {
		if (conflictsRef.current.length) return;
		const isRetry = submitFailed;
		setSubmitting(true);
		setError(null);
		setSubmitFailed(false);
		setConfirmSubmit(false);
		try {
			// On retry after a network/timeout blip, check whether grading already finished on the server
			// so we open the graded result cleanly instead of failing on PUT /draft.
			let serverSim: MockExamSimulation | null = null;
			if (isRetry) {
				serverSim = await syncAlreadyGradedSimulation();
				if (serverSim?.status === "graded" && serverSim.grading) return;
			}

			if (serverSim?.status !== "submitted") {
				const savedOk = await flushAutosave();
				if (!savedOk) {
					if (conflictsRef.current.length) return;
					const checked = await syncAlreadyGradedSimulation();
					if (checked?.status === "graded" && checked.grading) return;
					setSubmitFailed(true);
					setError(
						localCacheOkRef.current
							? "Could not save your latest changes before grading. Your answers are safely cached on this device — tap Retry Submit once reconnected."
							: "Could not save your latest changes before grading, and local device storage is unavailable. Keep this tab open and tap Retry Submit once reconnected.",
					);
					return;
				}
			}
			const res = await fetch(`/api/exams/simulations/${encodeURIComponent(sim.id)}/submit`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					answers: editsRef.current,
					elapsedSeconds: latestElapsedRef.current,
				}),
			});
			const data = (await res.json().catch(() => ({}))) as { simulation?: MockExamSimulation; error?: string; code?: string };
			if (res.status === 409 && data.code === "EXAM_ANSWER_CONFLICT" && data.simulation) {
				acceptConfirmation(data.simulation);
				return;
			}
			if (!res.ok || !data.simulation) {
				const checked = await syncAlreadyGradedSimulation();
				if (checked?.status === "graded" && checked.grading) return;
				setSubmitFailed(true);
				setError(
					data.error ??
						"Could not grade this exam yet. Your answers are still saved — check your AI Provider in Settings or retry below.",
				);
				return;
			}
			setTimerRunning(false);
			dirtyRef.current = false;
			try {
				window.localStorage.removeItem(localDraftKey);
			} catch {
				// ignore
			}
			setSim(data.simulation);
		} catch {
			const checked = await syncAlreadyGradedSimulation();
			if (checked?.status === "graded" && checked.grading) return;
			setSubmitFailed(true);
			setError(
				"Network error reaching the grading service. Your answers are safely saved — check your connection and retry.",
			);
		} finally {
			setSubmitting(false);
		}
	}

	const goodNotesSelection = selectGoodNotesPagesForGrading(sim.goodNotesUpload?.pages ?? []);

	const getTaskWorkState = (taskId: string) => {
		const a = sim.answers[taskId];
		const hasDigital = Boolean(a?.text.trim()) || (a?.attachmentIds.length ?? 0) > 0;
		const hasUnattachedSketch = unsavedSketchTaskIds.includes(taskId);
		const linkedPages = sim.goodNotesUpload?.pages.filter((p) => p.taskIds.includes(taskId)) ?? [];
		const hasGoodNotesContent = linkedPages.some(
			(p) => goodNotesSelection.includedPageNumbers.has(p.page) && !isGoodNotesPageConfirmedBlankForTask(p, taskId),
		);
		const hasGoodNotesIssue = linkedPages.some(
			(p) => !goodNotesSelection.includedPageNumbers.has(p.page) && !isGoodNotesPageConfirmedBlankForTask(p, taskId),
		);
		return {
			answered: hasDigital || hasGoodNotesContent,
			hasDigital,
			hasUnattachedSketch,
			hasGoodNotesContent,
			hasGoodNotesIssue,
			flagged: Boolean(a?.flagged),
		};
	};

	const unsavedSketchTasks = unsavedSketchTaskIds
		.map((tid) => {
			const idx = sim.tasks.findIndex((t) => t.id === tid);
			return idx >= 0 ? { taskId: tid, number: sim.tasks[idx]!.number, index: idx } : null;
		})
		.filter((x): x is { taskId: string; number: number; index: number } => x !== null);

	const answeredTasks = sim.tasks.filter((t) => getTaskWorkState(t.id).answered);
	const unansweredTasks = sim.tasks.filter((t) => !getTaskWorkState(t.id).answered);
	const flaggedTasks = sim.tasks.filter((t) => Boolean(sim.answers[t.id]?.flagged));
	const excludedGoodNotesPages = (sim.goodNotesUpload?.pages ?? [])
		.filter((p) => p.taskIds.length > 0 && !goodNotesSelection.includedPageNumbers.has(p.page) && !isGoodNotesPageConfirmedBlankAll(p))
		.map((p) => {
			const taskNums = p.taskIds
				.map((tid) => sim.tasks.find((t) => t.id === tid)?.number)
				.filter((n): n is number => typeof n === "number");
			const reason = goodNotesSelection.excludedByLimitPages.some((ep) => ep.page === p.page)
				? "over 24-page grading cap"
				: p.classification === "unreadable"
					? "hard to read"
					: "appears blank";
			return { page: p.page, taskNums, reason };
		});
	const activeAttachments = activeTask ? (sim.answers[activeTask.id]?.attachmentIds ?? []) : [];
	const activeAnswerText = activeTask ? (sim.answers[activeTask.id]?.text ?? "") : "";
	const showInlineMathPreview =
		!answerPreview && inputTab === "type" && activeAnswerText.trim().length > 0 && /[\$\\]/.test(activeAnswerText);
	const showTopBarSubmit = !(mode === "goodnotes" && Boolean(sim.goodNotesUpload));
	const submitButtonLabel = submitting ? "Grading…" : "Submit Exam";

	return (
		<div className="flex h-dvh flex-col bg-background text-foreground font-sans">
			<TopBar>
				<button
					type="button"
					onClick={() => {
						if (isGraded) {
							router.push(sim.goalId ? `/exams/${sim.goalId}` : "/exams");
						} else {
							setConfirmExit(true);
						}
					}}
					aria-label="Back to Exams"
					className="flex size-10 [@media(pointer:coarse)]:size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
				>
					<ArrowLeftIcon className="size-4" />
				</button>
				<h1 title={sim.title} className="font-title text-lg sm:text-xl lg:text-2xl tracking-tight truncate">
					<span className="max-sm:hidden">{sim.title}</span>
					<span className="sm:hidden">Practice Exam</span>
				</h1>
				<div className="flex-1" aria-hidden="true" />
				{!isGraded && (
					<div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
						<span
							data-testid="exam-hints-locked"
							title="AI tutoring hints are disabled until you submit this practice exam"
							className="hidden sm:inline-flex items-center gap-1 rounded-full border border-border bg-card px-2.5 py-1 text-xs text-muted-foreground"
						>
							<LockIcon className="size-3 shrink-0" />
							<span className="md:hidden">No Hints</span>
							<span className="hidden md:inline">AI Hints Locked</span>
						</span>

						<span
							className="hidden sm:inline-flex items-center gap-1.5 text-xs text-muted-foreground"
							data-testid="exam-save-state"
						>
							<span
								className={cn(
									"size-2 rounded-full",
									saveState === "saved"
										? "bg-[#22c55e]"
										: saveState === "saving"
											? "bg-[#38bdf8] animate-pulse"
											: "bg-[#f59e0b]",
								)}
							/>
							<span>{saveState === "saving" ? "Saving…" : saveState === "unsaved" ? "Unsaved" : "Saved"}</span>
						</span>

						{remainingSeconds === null && (
							<span
								data-testid="exam-untimed-badge"
								className="inline-flex min-h-9 items-center gap-1.5 rounded-full border border-border bg-card px-2.5 py-1 text-xs text-muted-foreground"
							>
								<ClockIcon className="size-3.5" />
								<span>Untimed</span>
							</span>
						)}

						{remainingSeconds !== null && (
							<div className="inline-flex items-center rounded-full border border-border bg-card overflow-hidden divide-x divide-border/70">
								{!timerHidden && (
									<>
										<span
											className="inline-flex min-h-9 items-center gap-1.5 px-2.5 py-1 font-mono text-xs tabular-nums text-foreground"
											aria-label={timerRunning ? `Time remaining ${formatClock(remainingSeconds)}` : `Timer paused at ${formatClock(remainingSeconds)}`}
										>
											<ClockIcon className="size-3.5 text-muted-foreground" />
											<span>{formatClock(remainingSeconds)}</span>
											{!timerRunning && remainingSeconds > 0 && (
												<span className="font-sans text-[10px] font-medium text-[#f59e0b]">Paused</span>
											)}
										</span>
										{remainingSeconds > 0 && (
											<button
												type="button"
												onClick={() => {
													setGoodNotesPrepStarted(true);
													setTimerRunning((v) => !v);
												}}
												aria-label={timerRunning ? "Pause timer" : "Resume timer"}
												title={timerRunning ? "Pause timer" : "Resume timer"}
												className="inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 items-center justify-center gap-1 px-2.5 text-xs text-muted-foreground hover:bg-accent/60 hover:text-foreground"
											>
												{timerRunning ? <PauseIcon className="size-3.5" /> : <PlayIcon className="size-3.5" />}
												<span className="hidden lg:inline">{timerRunning ? "Pause" : "Resume"}</span>
											</button>
										)}
									</>
								)}
								<button
									type="button"
									onClick={() => setTimerHidden((v) => !v)}
									aria-label={timerHidden ? "Show timer" : "Hide timer"}
									title={timerHidden ? "Show timer" : "Hide timer"}
									className="inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11 items-center justify-center gap-1 px-2.5 text-xs text-muted-foreground hover:bg-accent/60 hover:text-foreground"
								>
									{timerHidden ? <EyeIcon className="size-3.5" /> : <EyeOffIcon className="size-3.5" />}
									<span className="max-sm:hidden">{timerHidden ? "Show" : "Hide"}</span>
								</button>
							</div>
						)}

						{showTopBarSubmit && (
							<Button
								type="button"
								size="sm"
								disabled={submitting || hasUploadsInFlight || !!conflictId}
								onClick={() => setConfirmSubmit(true)}
								className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 gap-1.5 px-3"
							>
								<SendIcon className="size-3.5" />
								<span className="max-sm:hidden">{hasUploadsInFlight ? "Uploading…" : submitButtonLabel}</span>
								<span className="sm:hidden">{hasUploadsInFlight ? "Uploading…" : submitting ? "Grading…" : "Submit"}</span>
							</Button>
						)}
					</div>
				)}
			</TopBar>

			{/* Compact narrow-screen exam title & status bar so 540px Split View shows the FULL exam title without truncation! */}
			{!isGraded && (
				<div className="sm:hidden border-b border-border/60 bg-card/50 px-3.5 py-2 space-y-1 text-xs">
					<p className="font-title text-sm font-semibold leading-snug text-foreground">{sim.title}</p>
					<div className="flex items-center justify-between gap-2 text-muted-foreground">
						<span className="inline-flex items-center gap-1.5 font-medium text-foreground/85">
							<LockIcon className="size-3 shrink-0" />
							<span>AI Hints Locked</span>
						</span>
						<span className="inline-flex items-center gap-1.5">
							<span
								className={cn(
									"size-2 rounded-full",
									saveState === "saved"
										? "bg-[#22c55e]"
										: saveState === "saving"
											? "bg-[#38bdf8] animate-pulse"
											: "bg-[#f59e0b]",
								)}
							/>
							<span>{saveState === "saving" ? "Saving…" : saveState === "unsaved" ? "Unsaved" : "Saved"}</span>
						</span>
					</div>
				</div>
			)}

			{isGraded ? (
				<ExamResultsView simulation={sim} onUpdated={(next) => setSim(next)} resumableTopicIds={resumableTopicIds} />
			) : (
			<main className="flex-1 overflow-y-auto px-6 py-5 max-sm:px-3.5">
				<div className="mx-auto max-w-5xl space-y-5">
					{conflictId && conflict && (
						<div role="alert" className="space-y-2 rounded-xl border border-[#f59e0b]/50 bg-[#f59e0b]/10 px-4 py-3 text-sm">
							<p>Task {sim.tasks.find(t => t.id === conflictId)?.number} changed elsewhere. Choose an answer before submitting.</p>
							{[sim.answers[conflictId]!, conflict].map((answer, i) => (
								<div key={i} className="max-h-32 overflow-auto whitespace-pre-wrap break-words">
									<strong>{i ? "Server" : "This device"}</strong> · {answer.flagged ? "Flagged" : "Unflagged"} · {answer.text || "No text"}
									{answer.attachmentIds.map(id => (
										<a key={id} className="ml-2 underline" href={`/api/attachments/${encodeURIComponent(id)}`} target="_blank" rel="noreferrer">
											{sim.attachmentMeta?.[id]?.filename ?? id}
										</a>
									))}
								</div>
							))}
							{!localCacheOk && <p>Device storage is unavailable. Keep this tab open until you save.</p>}
							<div className="flex flex-wrap gap-2">
								<Button type="button" variant="outline" onClick={() => resolveConflict(conflictId, true)}>Keep this device’s answer</Button>
								<Button type="button" variant="outline" onClick={() => resolveConflict(conflictId, false)}>Use server answer</Button>
							</div>
						</div>
					)}

					{saveError && (
						<div
							role="alert"
							data-testid="exam-save-error"
							className="rounded-xl border border-[#f43f5e]/50 bg-[#f43f5e]/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-sm text-foreground"
						>
							<span>{saveError}</span>
							<Button
								type="button"
								size="sm"
								variant="outline"
								onClick={() => void flushAutosave()}
								className="min-h-10 lg:min-h-8"
							>
								Retry Save
							</Button>
						</div>
					)}

					{restoredDraftNotice && (
						<div
							role="status"
							className="rounded-xl border border-border bg-card px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-foreground"
						>
							<span>{restoredDraftNotice}</span>
							<button
								type="button"
								onClick={() => setRestoredDraftNotice(null)}
								className="text-muted-foreground hover:text-foreground"
							>
								Dismiss
							</button>
						</div>
					)}

					{error && (
						<div
							role="alert"
							data-testid="exam-submit-error"
							className="rounded-xl border border-[#f43f5e]/45 bg-[#f43f5e]/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-sm text-foreground"
						>
							<span>{error}</span>
							{submitFailed && (
								<Button
									type="button"
									size="sm"
									variant="outline"
									disabled={submitting}
									onClick={() => void handleSubmitAndGrade()}
									className="min-h-10 lg:min-h-8"
								>
									{submitting ? "Grading…" : "Retry Submit"}
								</Button>
							)}
						</div>
					)}

					{/* Safe Exit Confirmation Banner */}
					{confirmExit && !isGraded && (
						<div
							role="dialog"
							aria-label="Leave practice exam"
							className="rounded-xl border border-border bg-card p-4 space-y-3"
						>
							<div className="flex flex-wrap items-center justify-between gap-3">
								<div className="space-y-0.5">
									<p className="text-sm font-semibold text-foreground">
										{exitSaveFailed ? "Could not save before leaving" : "Pause & leave this practice exam?"}
									</p>
									<p className="text-xs text-muted-foreground">
										{exitSaveFailed
											? localCacheOk
												? "Your latest edits have not been confirmed by the server yet (they are safely cached on this device). Retry saving so they sync everywhere."
												: "Your latest edits could not be saved to the server, and local device storage is unavailable. Keep this tab open and retry saving so you don't lose work."
											: unsavedSketchTaskIds.length > 0
												? localCacheOk
													? "Your typed answers and timer are saved automatically, and your unattached sketch draft is cached on this device so you can finish attaching it when you return."
													: "Your typed answers and timer are saved automatically, but local device storage is unavailable — attach your sketch before leaving so it isn't lost."
												: "Your answers and timer are saved automatically — you can resume anytime from Exams."}
									</p>
								</div>
								<div className="flex flex-wrap items-center gap-2">
									<Button type="button" size="sm" variant="outline" onClick={() => void handleExitExam(false)} className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11">
										{exitSaveFailed ? "Retry Save & Leave" : "Save & Leave"}
									</Button>
									{exitSaveFailed && (
										<Button
											type="button"
											size="sm"
											variant="outline"
											onClick={() => void handleExitExam(true)}
											className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 border-[#f43f5e]/50 text-[#f43f5e] hover:bg-[#f43f5e]/10"
										>
											Leave without saving
										</Button>
									)}
									<Button
										type="button"
										size="sm"
										onClick={() => {
											setConfirmExit(false);
											setExitSaveFailed(false);
										}}
										className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
									>
										Stay in Exam
									</Button>
								</div>
							</div>
						</div>
					)}

					{timeIsUp && !confirmSubmit && !conflictId && (
						<div
							role="status"
							className="rounded-xl border border-[#f59e0b]/45 bg-[#f59e0b]/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3"
						>
							<div className="space-y-0.5">
								<p className="text-sm font-semibold text-foreground">Time is up</p>
								<p className="text-xs text-muted-foreground">
									{saveError
										? "Your latest edits have not saved to the server yet — tap Retry Save above before submitting. Because this is a practice exam, overtime checking is allowed."
										: saveState === "saving"
											? "Saving your latest edits now… Submitting will unlock automatically as soon as saving finishes."
											: saveState === "unsaved"
												? "You have unsaved changes — they will flush automatically when you submit, or you can keep checking in untimed overtime."
												: "Your answers are saved. Because this is a practice exam, you can submit now for grading or keep checking in untimed overtime."}
								</p>
							</div>
							{!saveError && (
								<Button
									type="button"
									size="sm"
									disabled={saveState === "saving"}
									onClick={() => setConfirmSubmit(true)}
									className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
								>
									{saveState === "saving" ? "Saving…" : "Review & Submit"}
								</Button>
							)}
						</div>
					)}

					{/* Pre-Submit Checklist Confirmation */}
					{confirmSubmit && !isGraded && (
						<div className="rounded-xl border border-border bg-card p-5 space-y-4">
							<div className="flex flex-wrap items-start justify-between gap-3">
								<div className="space-y-1">
									<p
										ref={submitChecklistHeadingRef}
										tabIndex={-1}
										className="text-base font-semibold text-foreground focus:outline-none"
									>
										Ready to submit for grading?
									</p>
									<p className="text-sm text-muted-foreground">
										{answeredTasks.length} of {sim.tasks.length} tasks have answers
										{unansweredTasks.length > 0 ? ` · ${unansweredTasks.length} unanswered` : " · All tasks answered"}
										{flaggedTasks.length > 0 ? ` · ${flaggedTasks.length} marked for review` : ""}
										{excludedGoodNotesPages.length > 0
											? ` · ${excludedGoodNotesPages.length} GoodNotes page${excludedGoodNotesPages.length === 1 ? "" : "s"} excluded`
											: ""}
									</p>
								</div>
								<div className="flex items-center gap-2">
									<Button
										type="button"
										size="sm"
										disabled={submitting || hasUploadsInFlight || !!conflictId}
										onClick={() => void handleSubmitAndGrade()}
										className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
									>
										{hasUploadsInFlight ? "Waiting for upload…" : "Yes, Submit & Grade"}
									</Button>
									<Button
										type="button"
										size="sm"
										variant="outline"
										onClick={() => setConfirmSubmit(false)}
										className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
									>
										Keep Working
									</Button>
								</div>
							</div>

							{excludedGoodNotesPages.length > 0 && (
								<div className="rounded-lg border border-[#f59e0b]/45 bg-[#f59e0b]/10 px-3.5 py-2.5 space-y-2 text-xs text-foreground">
									<p className="font-medium">
										{excludedGoodNotesPages.length} linked GoodNotes page
										{excludedGoodNotesPages.length === 1 ? " is" : "s are"} currently excluded from grading (even if the task also has typed notes or another page):
									</p>
									<div className="flex flex-wrap items-center gap-1.5">
										{excludedGoodNotesPages.map((ep) => (
											<button
												key={`submit-excl-page-${ep.page}`}
												type="button"
												onClick={() => {
													setMode("goodnotes");
													setConfirmSubmit(false);
													setReviewingFromChecklist(true);
													requestAnimationFrame(() => {
														const card = document.getElementById(`goodnotes-page-${ep.page}`);
														card?.scrollIntoView({ behavior: "smooth", block: "center" });
														const heading = card?.querySelector<HTMLElement>("[data-page-heading]") ?? card;
														if (heading) {
															if (!heading.hasAttribute("tabindex")) heading.setAttribute("tabindex", "-1");
															heading.focus({ preventScroll: true });
														}
													});
												}}
												className="inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-md border border-[#f59e0b]/50 bg-background px-2.5 py-1 font-medium text-foreground hover:bg-accent"
											>
												<span>
													Review Page {ep.page}
													{ep.taskNums.length > 0 ? ` (Task ${ep.taskNums.join(", ")})` : ""} · {ep.reason}
												</span>
											</button>
										))}
									</div>
								</div>
							)}

							{unsavedSketchTaskIds.length > 0 && (
								<div className="rounded-lg border border-[#f59e0b]/45 bg-[#f59e0b]/10 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-foreground">
									<span>
										Unattached sketch draft on{" "}
										{unsavedSketchTaskIds
											.map((tid) => {
												const found = sim.tasks.find((t) => t.id === tid);
												return found ? `Task ${found.number}` : "a task";
											})
											.join(", ")}{" "}
										— attach it in Draw so it is included in grading.
									</span>
									<div className="flex flex-wrap items-center gap-1.5">
										{unsavedSketchTaskIds.map((tid) => {
											const idx = sim.tasks.findIndex((t) => t.id === tid);
											if (idx < 0) return null;
											const task = sim.tasks[idx]!;
											return (
												<button
													key={tid}
													type="button"
													onClick={() => {
														setMode("digital");
														setActiveTaskIndex(idx);
														setInputTab("draw");
														setConfirmSubmit(false);
														setReviewingFromChecklist(true);
														requestAnimationFrame(() => {
															const drawTab = document.getElementById("exam-input-tab-draw");
															drawTab?.scrollIntoView({ behavior: "smooth", block: "nearest" });
															drawTab?.focus({ preventScroll: true });
														});
													}}
													className="inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 items-center gap-1 rounded-md border border-[#f59e0b]/50 bg-background px-2.5 py-1 font-medium text-foreground hover:bg-accent"
												>
													<PenToolIcon className="size-3 text-[#f59e0b]" />
													<span>Open Task {task.number} Sketch</span>
												</button>
											);
										})}
									</div>
								</div>
							)}

							{(unansweredTasks.length > 0 || flaggedTasks.length > 0) && (
								<div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3 text-xs">
									<span className="text-muted-foreground">Jump to review:</span>
									{sim.tasks.map((t, idx) => {
										const isUnanswered = unansweredTasks.some((u) => u.id === t.id);
										const isFlagged = Boolean(sim.answers[t.id]?.flagged);
										if (!isUnanswered && !isFlagged) return null;
										return (
											<button
												key={t.id}
												type="button"
												onClick={() => {
													setMode("digital");
													setActiveTaskIndex(idx);
													setConfirmSubmit(false);
													setReviewingFromChecklist(true);
													requestAnimationFrame(() => {
														activeTaskHeadingRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
														activeTaskHeadingRef.current?.focus({ preventScroll: true });
													});
												}}
												className={cn(
													"inline-flex min-h-9 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-lg border px-2.5 py-1 font-medium transition-colors hover:bg-accent",
													isFlagged
														? "border-[#f59e0b]/45 bg-[#f59e0b]/10 text-foreground"
														: "border-border bg-background text-muted-foreground hover:text-foreground",
												)}
											>
												{isFlagged && <FlagIcon className="size-3 text-[#f59e0b]" />}
												<span>
													Task {t.number} ({isFlagged ? "Marked for review" : "Unanswered"})
												</span>
											</button>
										);
									})}
								</div>
							)}
						</div>
					)}

					{/* Lightweight persistent return bar when reviewing an item jumped from the Submit Checklist */}
					{reviewingFromChecklist && !confirmSubmit && !isGraded && (() => {
						const uniqueTaskIssues = new Set([
							...unansweredTasks.map((t) => t.id),
							...flaggedTasks.map((t) => t.id),
						]);
						const remainingChecklistCount =
							uniqueTaskIssues.size + excludedGoodNotesPages.length + unsavedSketchTaskIds.length;
						return (
							<div
								role="status"
								data-testid="checklist-return-bar"
								className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-foreground/25 bg-card px-3.5 py-2 text-xs"
							>
								<span className="text-foreground">
									Reviewing from Submit Checklist
									{remainingChecklistCount > 0
										? ` · ${remainingChecklistCount} item${remainingChecklistCount === 1 ? "" : "s"} left to check`
										: " · Ready to submit"}
								</span>
								<div className="flex items-center gap-1.5">
									<Button
										type="button"
										size="xs"
										onClick={() => setConfirmSubmit(true)}
										className="min-h-8 [@media(pointer:coarse)]:min-h-11 gap-1"
									>
										<ArrowLeftIcon className="size-3" />
										<span>Back to Submit Checklist</span>
									</Button>
									<button
										type="button"
										aria-label="Dismiss checklist return bar"
										onClick={() => setReviewingFromChecklist(false)}
										className="flex size-8 [@media(pointer:coarse)]:size-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
									>
										<XIcon className="size-3.5" />
									</button>
								</div>
							</div>
						);
					})()}

						<>
							{/* Mode Switcher: On-Screen vs GoodNotes PDF */}
							<div className="flex flex-wrap items-center justify-between gap-3">
								<div
									role="group"
									aria-label="Exam answer mode"
									className="inline-flex rounded-lg border border-border bg-card p-0.5"
								>
									<button
										type="button"
										aria-pressed={mode === "digital"}
										onClick={() => setMode("digital")}
										className={cn(
											"min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 rounded-md px-3.5 py-1 text-xs font-medium transition-colors",
											mode === "digital" ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
										)}
									>
										Solve on Screen
									</button>
									<button
										type="button"
										aria-pressed={mode === "goodnotes"}
										onClick={() => setMode("goodnotes")}
										className={cn(
											"min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 inline-flex items-center gap-1.5 rounded-md px-3.5 py-1 text-xs font-medium transition-colors",
											mode === "goodnotes" ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
										)}
									>
										<FileTextIcon className="size-3.5" />
										<span>GoodNotes PDF</span>
									</button>
								</div>

								{sim.permittedAids.length > 0 && (
									<p className="text-xs text-muted-foreground">
										<span className="font-medium text-foreground/80">Allowed aids:</span>{" "}
										{sim.permittedAids.join(", ")}
									</p>
								)}
							</div>

							{/* Keep GoodNotesPanel mounted (hidden when in digital mode) so in-flight PDF uploads & page-mapping saves
							    finish cleanly and keep submission locked across BOTH modes until server-confirmed! */}
							<div className={mode === "goodnotes" ? undefined : "hidden"}>
								<GoodNotesPanel
									simulation={sim}
									onUpdated={(next) => {
										// Strictly merge ONLY GoodNotes metadata — NEVER overwrite local or saved digital answers from a stale GoodNotes response!
										setSim((cur) => ({
											...cur,
											goodNotesUpload: next.goodNotesUpload,
											updatedAt: next.updatedAt,
										}));
									}}
									onBusyChange={setGoodNotesBusy}
									defaultPaperStyle={defaultPaperStyle}
									timerPausedForPrep={timerPausedForGoodNotesPrep}
									timerRunning={timerRunning}
									onStartTimer={() => {
										setGoodNotesPrepStarted(true);
										if (durationSeconds !== null && (remainingSeconds ?? 0) > 0) {
											setTimerRunning(true);
										}
									}}
									onRequestSubmit={() => setConfirmSubmit(true)}
									onSubmitDirect={() => void handleSubmitAndGrade()}
									unsavedSketchTasks={unsavedSketchTasks}
									onOpenSketchTask={(taskIdx) => {
										setMode("digital");
										setActiveTaskIndex(taskIdx);
										setInputTab("draw");
									}}
									submitting={submitting || hasUploadsInFlight || !!conflictId}
								/>
							</div>

							{mode !== "goodnotes" && (
								<div className="grid grid-cols-1 gap-5 lg:grid-cols-[16rem_1fr]">
									{/* Responsive Task Navigator */}
									<nav aria-label="Exam tasks" className="space-y-2">
										<div className="flex flex-wrap items-center justify-between gap-2 px-1">
											<span className="text-xs font-medium text-muted-foreground">
												Tasks ({answeredTasks.length}/{sim.tasks.length} answered)
											</span>
											<span className="inline-flex flex-wrap items-center gap-2.5 text-[11px] text-muted-foreground">
												<span className="inline-flex items-center gap-1">
													<CheckIcon aria-hidden="true" className="size-3 text-[#22c55e]" />
													Answered
												</span>
												{sim.goodNotesUpload && (
													<span className="inline-flex items-center gap-1">
														<AlertTriangleIcon aria-hidden="true" className="size-3 text-[#f59e0b]" />
														Check PDF
													</span>
												)}
											</span>
										</div>

										{/* Compact Titled Task Chips on <lg (iPad Portrait & Split View 540px — shows task number, topic title, icon & status!) */}
										<div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2 lg:hidden">
											{sim.tasks.map((task, idx) => {
												const state = getTaskWorkState(task.id);
												const selected = idx === activeTaskIndex;
												const stateLabels: string[] = [];
												if (state.answered) stateLabels.push("Answered");
												else stateLabels.push("Not answered");
												if (state.hasUnattachedSketch) stateLabels.push("Unsaved sketch");
												if (state.hasGoodNotesIssue) stateLabels.push("Check PDF");
												if (state.flagged) stateLabels.push("Marked for review");
												const fullAriaLabel = `Task ${task.number}: ${task.title} — ${stateLabels.join(", ")}`;
												const shortVisibleStatus = state.hasGoodNotesIssue
													? "Check PDF"
													: state.hasUnattachedSketch
														? "Sketch"
														: state.answered
															? "Done"
															: null;
												return (
													<button
														key={task.id}
														type="button"
														onClick={() => setActiveTaskIndex(idx)}
														aria-current={selected ? "step" : undefined}
														aria-label={fullAriaLabel}
														title={`${task.number}. ${task.title} — ${stateLabels.join(" · ")}`}
														className={cn(
															"flex min-h-11 min-w-0 sm:max-w-[14rem] flex-col items-start justify-center gap-0.5 rounded-lg border px-2.5 py-1.5 text-left text-xs font-medium transition-colors",
															selected
																? "border-foreground bg-accent text-foreground"
																: "border-border/70 bg-card text-muted-foreground hover:text-foreground",
														)}
													>
														<span className="flex w-full items-center justify-between gap-1.5">
															<span className="shrink-0 font-semibold text-foreground">Task {task.number}</span>
															<span className="inline-flex shrink-0 items-center gap-1">
																{state.hasGoodNotesIssue ? (
																	<AlertTriangleIcon aria-hidden="true" className="size-3 text-[#f59e0b]" />
																) : state.answered ? (
																	<CheckIcon aria-hidden="true" className="size-3 text-[#22c55e]" />
																) : null}
																{shortVisibleStatus && (
																	<span
																		aria-hidden="true"
																		className={cn(
																			"text-[10px] font-medium",
																			state.hasGoodNotesIssue
																				? "text-[#f59e0b]"
																				: state.answered
																					? "text-[#22c55e]"
																					: "text-muted-foreground",
																		)}
																	>
																		{shortVisibleStatus}
																	</span>
																)}
																{state.flagged && <FlagIcon aria-hidden="true" className="size-3 text-[#f59e0b]" />}
															</span>
														</span>
														<span className="w-full truncate text-[11px] font-normal text-muted-foreground">
															{task.title}
														</span>
													</button>
												);
											})}
										</div>

										{/* Desktop Sidebar Task List (2-line wrapped readable titles) */}
										<div className="hidden lg:flex lg:flex-col gap-1.5">
											{sim.tasks.map((task, idx) => {
												const state = getTaskWorkState(task.id);
												const selected = idx === activeTaskIndex;
												const statusParts: string[] = [];
												if (state.answered) {
													statusParts.push(state.hasGoodNotesContent && !state.hasDigital ? "Answered (PDF)" : "Answered");
												}
												if (state.hasUnattachedSketch) statusParts.push("Sketch not attached");
												if (state.hasGoodNotesIssue) statusParts.push("Check PDF");
												if (state.flagged) statusParts.push("Review later");
												return (
													<button
														key={task.id}
														type="button"
														onClick={() => setActiveTaskIndex(idx)}
														aria-current={selected ? "step" : undefined}
														aria-label={`Task ${task.number}: ${task.title}${statusParts.length ? ` — ${statusParts.join(", ")}` : " — Not answered"}`}
														className={cn(
															"flex items-start justify-between gap-2.5 rounded-xl border px-3.5 py-2.5 text-left transition-colors",
															selected
																? "border-foreground bg-accent text-foreground"
																: "border-border/70 bg-card text-muted-foreground hover:border-border hover:text-foreground",
														)}
													>
														<div className="min-w-0 space-y-0.5">
															<p className="text-xs font-medium leading-snug line-clamp-2">
																{task.number}. {task.title}
															</p>
															<p className="font-mono text-[11px] text-muted-foreground">
																{task.maxPoints} pts · ~{task.estimatedMinutes}m
																{statusParts.length > 0 ? ` · ${statusParts.join(" · ")}` : ""}
															</p>
														</div>
														<span className="mt-1 flex items-center gap-1 shrink-0">
															{state.flagged && <FlagIcon aria-hidden="true" className="size-3 text-[#f59e0b]" />}
															{state.answered && <CheckIcon aria-hidden="true" className="size-3.5 text-[#22c55e]" />}
															{state.hasGoodNotesIssue && (
																<AlertTriangleIcon aria-hidden="true" className="size-3.5 text-[#f59e0b]" />
															)}
														</span>
													</button>
												);
											})}
										</div>
									</nav>

									{/* Active Task Workspace */}
									{activeTask && (
										<section className="rounded-xl border border-border/70 bg-card p-5 max-sm:p-4 space-y-5">
											<div className="flex flex-wrap items-start justify-between gap-3 border-b border-border/60 pb-3.5">
												<div className="space-y-0.5 min-w-0">
													<p className="text-xs text-muted-foreground">
														Task {activeTask.number} of {sim.tasks.length} · ~{activeTask.estimatedMinutes} min
													</p>
													<h2
														ref={activeTaskHeadingRef}
														tabIndex={-1}
														className="text-lg font-semibold text-foreground leading-snug focus:outline-none"
													>
														{activeTask.title}
													</h2>
													{(() => {
														const st = getTaskWorkState(activeTask.id);
														const pills: string[] = [];
														if (st.answered) pills.push(st.hasGoodNotesContent && !st.hasDigital ? "Answered (PDF)" : "Answered");
														if (st.hasUnattachedSketch) pills.push("Unsaved sketch");
														if (st.hasGoodNotesIssue) pills.push("Check PDF page");
														if (st.flagged) pills.push("Marked for review");
														if (pills.length === 0) return null;
														return (
															<p className="lg:hidden pt-1 text-[11px] font-medium text-muted-foreground">
																Status: {pills.join(" · ")}
															</p>
														);
													})()}
												</div>
												<div className="flex flex-wrap items-center gap-2 shrink-0">
													<span className="rounded-full border border-border bg-background px-2.5 py-1 font-mono text-xs font-medium">
														{activeTask.maxPoints} pts
													</span>
													<Button
														type="button"
														size="sm"
														variant="outline"
														aria-pressed={Boolean(sim.answers[activeTask.id]?.flagged)}
														onClick={() =>
															mutateTaskAnswer(activeTask.id, (prev) => ({
																...prev,
																flagged: !prev.flagged,
															}))
														}
														className={cn(
															"min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 gap-1.5 text-xs",
															sim.answers[activeTask.id]?.flagged &&
																"border-[#f59e0b]/60 bg-[#f59e0b]/12 text-[#f59e0b] hover:bg-[#f59e0b]/20",
														)}
													>
														<FlagIcon className="size-3.5" />
														<span>{sim.answers[activeTask.id]?.flagged ? "Marked for review" : "Review later"}</span>
													</Button>
												</div>
											</div>

											{/* Clean book-like Prompt */}
											<div
												data-testid="exam-task-prompt"
												className="text-[15.5px] leading-relaxed text-foreground"
											>
												<MarkdownMathView content={activeTask.prompt} />
											</div>

											{/* 3 Top-Level Answer Input Tabs (Type | Draw | Photo/Scan) — full WAI-ARIA tablist with Arrow/Home/End keyboard navigation */}
											<div className="space-y-3">
												<div className="flex flex-wrap items-center justify-between gap-2">
													<div
														role="tablist"
														aria-label="Answer method"
														className="inline-flex rounded-lg border border-border bg-background p-0.5"
														onKeyDown={(e) => {
															const order: Array<"type" | "draw" | "upload"> = ["type", "draw", "upload"];
															const curIdx = order.indexOf(inputTab);
															let nextIdx: number | null = null;
															if (e.key === "ArrowRight") nextIdx = (curIdx + 1) % order.length;
															else if (e.key === "ArrowLeft") nextIdx = (curIdx - 1 + order.length) % order.length;
															else if (e.key === "Home") nextIdx = 0;
															else if (e.key === "End") nextIdx = order.length - 1;
															if (nextIdx !== null) {
																e.preventDefault();
																const nextTab = order[nextIdx]!;
																setInputTab(nextTab);
																requestAnimationFrame(() => {
																	document.getElementById(`exam-input-tab-${nextTab}`)?.focus();
																});
															}
														}}
													>
														<button
															id="exam-input-tab-type"
															type="button"
															role="tab"
															tabIndex={inputTab === "type" ? 0 : -1}
															aria-selected={inputTab === "type"}
															aria-controls="exam-input-panel-type"
															onClick={() => setInputTab("type")}
															className={cn(
																"min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors",
																inputTab === "type"
																	? "bg-accent text-foreground"
																	: "text-muted-foreground hover:text-foreground",
															)}
														>
															<KeyboardIcon className="size-3.5" />
															<span>Type</span>
														</button>
														<button
															id="exam-input-tab-draw"
															type="button"
															role="tab"
															tabIndex={inputTab === "draw" ? 0 : -1}
															aria-selected={inputTab === "draw"}
															aria-controls="exam-input-panel-draw"
															onClick={() => setInputTab("draw")}
															className={cn(
																"min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors",
																inputTab === "draw"
																	? "bg-accent text-foreground"
																	: "text-muted-foreground hover:text-foreground",
															)}
														>
															<PenToolIcon className="size-3.5" />
															<span>Draw</span>
														</button>
														<button
															id="exam-input-tab-upload"
															type="button"
															role="tab"
															tabIndex={inputTab === "upload" ? 0 : -1}
															aria-selected={inputTab === "upload"}
															aria-controls="exam-input-panel-upload"
															onClick={() => setInputTab("upload")}
															className={cn(
																"min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 inline-flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-colors",
																inputTab === "upload"
																	? "bg-accent text-foreground"
																	: "text-muted-foreground hover:text-foreground",
															)}
														>
															<CameraIcon className="size-3.5" />
															<span>
																Photo / Scan{activeAttachments.length > 0 ? ` (${activeAttachments.length})` : ""}
															</span>
														</button>
													</div>

													{inputTab === "type" && !showInlineMathPreview && (
														<div
															role="group"
															aria-label="Answer editor view"
															className="inline-flex rounded-md border border-border bg-background p-0.5"
														>
															<button
																type="button"
																aria-pressed={!answerPreview}
																onClick={() => setAnswerPreview(false)}
																className={cn(
																	"min-h-9 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 rounded px-2.5 py-0.5 text-xs font-medium transition-colors",
																	!answerPreview
																		? "bg-accent text-foreground"
																		: "text-muted-foreground hover:text-foreground",
																)}
															>
																Write
															</button>
															<button
																type="button"
																aria-pressed={answerPreview}
																data-testid="exam-answer-preview-tab"
																onClick={() => setAnswerPreview(true)}
																className={cn(
																	"min-h-9 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 rounded px-2.5 py-0.5 text-xs font-medium transition-colors",
																	answerPreview
																		? "bg-accent text-foreground"
																		: "text-muted-foreground hover:text-foreground",
																)}
															>
																Preview
															</button>
														</div>
													)}
												</div>

												{/* Tab 1: Answer-First Editor (all 3 tabpanels stay mounted with hidden attr so aria-controls is always valid!) */}
												<div
													id="exam-input-panel-type"
													role="tabpanel"
													aria-labelledby="exam-input-tab-type"
													hidden={inputTab !== "type"}
													className="space-y-2.5"
												>
													{inputTab === "type" && (!answerPreview ? (
															<>
																<div className="space-y-1">
																	<label
																		htmlFor="exam-answer-textarea"
																		className="block text-xs font-medium text-foreground"
																	>
																		Your solution
																	</label>
																	<p className="text-xs text-muted-foreground">
																		Plain text works great (e.g.{" "}
																		<code className="font-mono text-foreground/85">x^2 / 2</code> or{" "}
																		<code className="font-mono text-foreground/85">integral from 0 to 1</code>) — or tap the Math keypad below.
																	</p>
																</div>
																<textarea
																	ref={textareaRef}
																	id="exam-answer-textarea"
																	data-testid="exam-answer-textarea"
																	disabled={submitting}
																	rows={5}
																	value={sim.answers[activeTask.id]?.text ?? ""}
																	onChange={(e) => updateTaskAnswer(activeTask.id, { text: e.target.value })}
																	placeholder="Write your solution steps clearly…"
																	className="w-full rounded-xl border border-border bg-background p-3.5 text-[15px] leading-relaxed text-foreground font-sans placeholder:text-muted-foreground/60 focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-60"
																/>

																{/* Compact Helper Row: Math Keypad + Preview Toggle (keeps typing above the fold on iPad Split View!) */}
																<div className="flex flex-wrap items-center gap-2">
																	<button
																		type="button"
																		aria-expanded={mathKeypadOpen}
																		onClick={() => setMathKeypadOpen((v) => !v)}
																		className={cn(
																			"inline-flex min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-lg border px-3 py-1 text-xs font-medium transition-colors",
																			mathKeypadOpen
																				? "border-foreground/60 bg-accent text-foreground"
																				: "border-border/70 bg-background/70 text-muted-foreground hover:bg-accent hover:text-foreground",
																		)}
																	>
																		<span>Math keypad (a/b, xⁿ, ∫)</span>
																		<ChevronDownIcon className={cn("size-3.5 transition-transform", mathKeypadOpen && "rotate-180")} />
																	</button>
																	{showInlineMathPreview && (
																		<button
																			type="button"
																			aria-expanded={mobilePreviewOpen}
																			onClick={() => setMobilePreviewOpen((v) => !v)}
																			className="lg:hidden inline-flex min-h-10 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-lg border border-border/70 bg-background/70 px-3 py-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
																		>
																			<span>{mobilePreviewOpen ? "Hide formatted math" : "Preview formatted math"}</span>
																			<ChevronDownIcon className={cn("size-3.5 transition-transform", mobilePreviewOpen && "rotate-180")} />
																		</button>
																	)}
																</div>

																{/* Collapsible Touch-Friendly Math Keypad + Visual Fraction/Exponent Builder */}
																{mathKeypadOpen && (
																	<div
																		aria-label="Math keypad"
																		className="space-y-2.5 rounded-xl border border-border/60 bg-background/60 p-3"
																	>
																		<div className="flex flex-wrap items-center gap-1.5">
																			<button
																				type="button"
																				onClick={() => {
																					setMathBuilder((b) => (b === "fraction" ? null : "fraction"));
																					setMathFieldA("");
																					setMathFieldB("");
																				}}
																				className={cn(
																					"min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 min-w-11 rounded-lg border px-3 py-1 text-xs font-medium transition-colors",
																					mathBuilder === "fraction"
																						? "border-foreground bg-accent text-foreground"
																						: "border-border/70 bg-card text-foreground hover:bg-accent",
																				)}
																			>
																				Fraction (a/b)
																			</button>
																			<button
																				type="button"
																				onClick={() => {
																					setMathBuilder((b) => (b === "exponent" ? null : "exponent"));
																					setMathFieldA("");
																					setMathFieldB("");
																				}}
																				className={cn(
																					"min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 min-w-11 rounded-lg border px-3 py-1 text-xs font-medium transition-colors",
																					mathBuilder === "exponent"
																						? "border-foreground bg-accent text-foreground"
																						: "border-border/70 bg-card text-foreground hover:bg-accent",
																				)}
																			>
																				Exponent (xⁿ)
																			</button>
																			{MATH_SNIPPETS.slice(2).map((s) => (
																				<button
																					key={s.label}
																					type="button"
																					title={`Insert ${s.title}`}
																					onClick={() => insertMathSnippet(s.insert, s.selectToken)}
																					className="min-h-11 lg:min-h-9 [@media(pointer:coarse)]:min-h-11 min-w-11 shrink-0 rounded-lg border border-border/60 bg-card px-2.5 py-1 font-mono text-xs text-foreground hover:bg-accent"
																				>
																					{s.label}
																				</button>
																			))}
																		</div>

																		{/* Guided Visual Formula Builder (no raw LaTeX knowledge needed!) */}
																		{mathBuilder && (
																			<div className="flex flex-wrap items-end gap-2 rounded-lg border border-border/60 bg-card p-2.5 text-xs">
																				<label className="space-y-1">
																					<span className="block text-[11px] text-muted-foreground">
																						{mathBuilder === "fraction" ? "Top (numerator)" : "Base"}
																					</span>
																					<input
																						type="text"
																						value={mathFieldA}
																						onChange={(e) => setMathFieldA(e.target.value)}
																						placeholder={mathBuilder === "fraction" ? "e.g. e^2 + 1" : "e.g. e"}
																						className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 w-28 rounded-md border border-border bg-background px-2.5 text-xs text-foreground"
																					/>
																				</label>
																				<span className="pb-2 text-muted-foreground font-mono">
																					{mathBuilder === "fraction" ? "/" : "^"}
																				</span>
																				<label className="space-y-1">
																					<span className="block text-[11px] text-muted-foreground">
																						{mathBuilder === "fraction" ? "Bottom (denominator)" : "Power"}
																					</span>
																					<input
																						type="text"
																						value={mathFieldB}
																						onChange={(e) => setMathFieldB(e.target.value)}
																						placeholder={mathBuilder === "fraction" ? "e.g. 4" : "e.g. 2x"}
																						className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 w-28 rounded-md border border-border bg-background px-2.5 text-xs text-foreground"
																					/>
																				</label>
																				<Button
																					type="button"
																					size="sm"
																					onClick={() => {
																						const a = mathFieldA.trim() || (mathBuilder === "fraction" ? "a" : "x");
																						const b = mathFieldB.trim() || (mathBuilder === "fraction" ? "b" : "2");
																						insertMathSnippet(
																							mathBuilder === "fraction" ? `$\\frac{${a}}{${b}}$` : `$${a}^{${b}}$`,
																						);
																						setMathBuilder(null);
																						setMathFieldA("");
																						setMathFieldB("");
																					}}
																					className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11"
																				>
																					Insert
																				</Button>
																			</div>
																		)}
																	</div>
																)}

																{/* Live Formatted Math Preview (always open on Desktop lg:, opt-in toggle on Split View <lg!) */}
																{showInlineMathPreview && (
																	<div
																		data-testid="exam-answer-inline-math-preview"
																		className={cn(
																			"rounded-xl border border-border/60 bg-background/55 px-3.5 py-2.5 space-y-1",
																			!mobilePreviewOpen && "hidden lg:block",
																		)}
																	>
																		<p className="text-[11px] font-medium text-muted-foreground">
																			Formatted answer (updates as you type)
																		</p>
																		<MarkdownMathView
																			content={activeAnswerText}
																			className="text-sm leading-relaxed text-foreground"
																		/>
																	</div>
																)}
															</>
														) : (
															<div
																data-testid="exam-answer-preview"
																className="min-h-[12.5rem] rounded-xl border border-border bg-background p-4 text-[15px] leading-relaxed"
															>
																{(sim.answers[activeTask.id]?.text ?? "").trim() ? (
																	<MarkdownMathView content={sim.answers[activeTask.id]!.text} />
																) : (
																	<p className="text-sm text-muted-foreground italic">
																		Nothing written yet. Switch back to Write to enter your solution.
																	</p>
																)}
															</div>
														))}
													</div>

												{/* Tab 2: Apple Pencil / Quick Sketchpad */}
												<div
													id="exam-input-panel-draw"
													role="tabpanel"
													aria-labelledby="exam-input-tab-draw"
													hidden={inputTab !== "draw"}
													className="space-y-3 rounded-xl border border-border bg-background p-3.5"
												>
													{inputTab === "draw" && (
														<>
														<div className="flex flex-wrap items-center justify-between gap-2">
															<p className="text-xs text-muted-foreground">
																Sketch equations or diagrams with Apple Pencil, finger, or mouse:
															</p>
															<div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Sketch tools">
																<button
																	type="button"
																	aria-pressed={sketchTool === "pen"}
																	onClick={() => setSketchTool("pen")}
																	className={cn(
																		"inline-flex min-h-9 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium",
																		sketchTool === "pen"
																			? "border-foreground bg-accent text-foreground"
																			: "border-border text-muted-foreground",
																	)}
																>
																	<PenToolIcon className="size-3" />
																	<span>Pen</span>
																</button>
																<button
																	type="button"
																	aria-pressed={sketchTool === "eraser"}
																	onClick={() => setSketchTool("eraser")}
																	className={cn(
																		"inline-flex min-h-9 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium",
																		sketchTool === "eraser"
																			? "border-foreground bg-accent text-foreground"
																			: "border-border text-muted-foreground",
																	)}
																>
																	<EraserIcon className="size-3" />
																	<span>Eraser</span>
																</button>
																<label className="inline-flex min-h-9 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 items-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-xs text-muted-foreground cursor-pointer">
																	<input
																		type="checkbox"
																		checked={pencilOnly}
																		onChange={(e) => setPencilOnly(e.target.checked)}
																		className="size-3.5 accent-foreground"
																	/>
																	<span>Palm rejection</span>
																</label>
															</div>
														</div>

														<div className="relative">
															<canvas
																ref={canvasRef}
																onPointerDown={(e) => {
																	if (savingSketchTaskId === activeTask.id) return;
																	if (e.pointerType === "pen" && !pencilOnly) {
																		setPencilOnly(true);
																	}
																	if (pencilOnly && e.pointerType === "touch") return;
																	e.currentTarget.setPointerCapture(e.pointerId);
																	drawingRef.current = true;
																	const pt = pointerPos(e);
																	const stroke: SketchStroke = {
																		id: `stroke-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
																		tool: sketchTool,
																		points: [pt],
																	};
																	activeStrokeRef.current = stroke;
																	strokesRef.current.push(stroke);
																	setStrokeCount(strokesRef.current.length);
																	redrawCanvas();
																}}
																onPointerMove={(e) => {
																	if (savingSketchTaskId === activeTask.id) return;
																	if (!drawingRef.current || !activeStrokeRef.current) return;
																	if (pencilOnly && e.pointerType === "touch") return;
																	const pt = pointerPos(e);
																	activeStrokeRef.current.points.push(pt);
																	const ctx = canvasRef.current?.getContext("2d");
																	if (!ctx) return;
																	const pts = activeStrokeRef.current.points;
																	const prev = pts[pts.length - 2] ?? pt;
																	ctx.strokeStyle = activeStrokeRef.current.tool === "eraser" ? "#ffffff" : "#111827";
																	ctx.lineWidth = activeStrokeRef.current.tool === "eraser" ? 18 : 3;
																	ctx.lineCap = "round";
																	ctx.lineJoin = "round";
																	ctx.beginPath();
																	ctx.moveTo(prev.x, prev.y);
																	ctx.lineTo(pt.x, pt.y);
																	ctx.stroke();
																}}
																onPointerUp={() => {
																	if (savingSketchTaskId === activeTask.id) return;
																	drawingRef.current = false;
																	activeStrokeRef.current = null;
																	if (activeTask) syncTaskSketchDraft(activeTask.id, strokesRef.current);
																}}
																onPointerCancel={() => {
																	drawingRef.current = false;
																	activeStrokeRef.current = null;
																	if (activeTask) syncTaskSketchDraft(activeTask.id, strokesRef.current);
																}}
																className={cn(
																	"w-full h-52 touch-none rounded-lg border border-border bg-white cursor-crosshair transition-opacity",
																	savingSketchTaskId === activeTask.id && "pointer-events-none opacity-70",
																)}
															/>
															{savingSketchTaskId === activeTask.id && (
																<div
																	role="status"
																	className="absolute inset-0 flex items-center justify-center rounded-lg bg-background/50 text-xs font-medium text-foreground"
																>
																	Attaching sketch…
																</div>
															)}
														</div>

														{unsavedSketchTaskIds.includes(activeTask.id) && (
															<p role="status" className="text-xs font-medium text-[#f59e0b]">
																Your sketch draft is kept while you switch tasks — tap &ldquo;Attach Sketch to Answer&rdquo; before submitting so the grader sees it.
															</p>
														)}

														<div className="flex flex-wrap items-center gap-2">
															<Button
																type="button"
																size="sm"
																disabled={submitting || savingSketch || strokeCount === 0}
																onClick={() => void saveSketchToTask()}
																className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 gap-1.5"
															>
																<CheckIcon className="size-3.5" />
																<span>{savingSketch ? "Attaching…" : "Attach Sketch to Answer"}</span>
															</Button>
															<Button
																type="button"
																size="sm"
																variant="outline"
																disabled={savingSketchTaskId === activeTask.id || strokeCount === 0}
																onClick={undoStroke}
																className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11 gap-1"
															>
																<Undo2Icon className="size-3.5" />
																<span>Undo</span>
															</Button>
															<Button
																type="button"
																size="sm"
																variant="outline"
																disabled={savingSketchTaskId === activeTask.id || strokeCount === 0}
																onClick={clearCanvas}
																className="min-h-10 lg:min-h-8 [@media(pointer:coarse)]:min-h-11"
															>
																Clear
															</Button>
														</div>
														</>
													)}
												</div>

												{/* Tab 3: Photo / Scan Upload */}
												<div
													id="exam-input-panel-upload"
													role="tabpanel"
													aria-labelledby="exam-input-tab-upload"
													hidden={inputTab !== "upload"}
												>
													{inputTab === "upload" && (
													<div
														role="button"
														tabIndex={0}
														onClick={() => fileInputRef.current?.click()}
														onKeyDown={(e) => {
															if (e.key === "Enter" || e.key === " ") {
																e.preventDefault();
																fileInputRef.current?.click();
															}
														}}
														onDragOver={(e) => {
															e.preventDefault();
															setDragUploadActive(true);
														}}
														onDragLeave={() => setDragUploadActive(false)}
														onDrop={(e) => {
															e.preventDefault();
															setDragUploadActive(false);
															void attachFilesToTask(activeTask.id, e.dataTransfer.files);
														}}
														className={cn(
															"flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-6 py-8 text-center transition-colors cursor-pointer",
															dragUploadActive
																? "border-foreground bg-accent/60"
																: "border-border bg-background/50 hover:border-muted-foreground/70",
														)}
													>
														<div className="flex size-10 items-center justify-center rounded-full border border-border bg-card">
															<ImagePlusIcon className="size-5 text-foreground" />
														</div>
														<p className="text-sm font-medium text-foreground">
															Add photos, scans, or code/text files of your solution
														</p>
														<p className="text-xs text-muted-foreground">
															Drop images, PDFs, or text/code files here, or tap to upload from Camera / Files
														</p>
													</div>
													)}
												</div>

												<input
													ref={fileInputRef}
													type="file"
													multiple
													accept={EXAM_ANSWER_INPUT_ACCEPT}
													onChange={(e) => void attachFilesToTask(activeTask.id, e.target.files)}
													className="hidden"
												/>

												{/* Attached Work Thumbnails (visible across all input tabs) */}
												{activeAttachments.length > 0 && (
													<div className="space-y-1.5 pt-1">
														<p className="text-xs text-muted-foreground">
															Attached to Task {activeTask.number}:
														</p>
														<div className="flex flex-wrap gap-2">
															{activeAttachments.map((aid, idx) => {
																const meta = sim.attachmentMeta?.[aid];
																const displayName = meta?.filename ?? `Attachment ${idx + 1}`;
																const isImage = !meta?.mimeType || meta.mimeType.startsWith("image/");
																const isPdf = meta?.mimeType === "application/pdf";
																return (
																	<div
																		key={aid}
																		className="relative flex items-center gap-2 rounded-lg border border-border bg-background p-1.5 pr-10 [@media(pointer:coarse)]:pr-12"
																	>
																		{isImage ? (
																			// eslint-disable-next-line @next/next/no-img-element
																			<img
																				src={`/api/attachments/${encodeURIComponent(aid)}`}
																				alt={displayName}
																				onError={(e) => {
																					e.currentTarget.style.display = "none";
																				}}
																				className="size-10 rounded object-cover border border-border/50 bg-card"
																			/>
																		) : (
																			<div className="flex size-10 shrink-0 items-center justify-center rounded border border-border/50 bg-card text-muted-foreground">
																				{isPdf ? (
																					<FileTextIcon className="size-4" aria-hidden />
																				) : (
																					<FileCode2Icon className="size-4" aria-hidden />
																				)}
																			</div>
																		)}
																		<a
																			href={`/api/attachments/${encodeURIComponent(aid)}`}
																			target="_blank"
																			rel="noopener noreferrer"
																			className="max-w-44 truncate text-xs font-medium text-foreground hover:underline"
																		>
																			{displayName}
																		</a>
																		<button
																			type="button"
																			aria-label={`Remove ${displayName}`}
																			onClick={() => removeAttachmentFromTask(activeTask.id, aid)}
																			className="absolute right-1 top-1/2 -translate-y-1/2 flex size-8 [@media(pointer:coarse)]:size-11 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
																		>
																			<XIcon className="size-3.5" />
																		</button>
																	</div>
																);
															})}
														</div>
													</div>
												)}
											</div>

											<div className="flex items-center justify-between border-t border-border/60 pt-3.5">
												<Button
													type="button"
													size="sm"
													variant="outline"
													disabled={activeTaskIndex === 0}
													onClick={() => setActiveTaskIndex((i) => Math.max(0, i - 1))}
													className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
												>
													Previous Task
												</Button>
												{activeTaskIndex < sim.tasks.length - 1 ? (
													<Button
														type="button"
														size="sm"
														variant="outline"
														onClick={() => setActiveTaskIndex((i) => Math.min(sim.tasks.length - 1, i + 1))}
														className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
													>
														Next Task
													</Button>
												) : (
													<Button
														type="button"
														size="sm"
														variant="outline"
														disabled={submitting || hasUploadsInFlight || !!conflictId}
														onClick={() => setConfirmSubmit(true)}
														className="min-h-10 lg:min-h-9 [@media(pointer:coarse)]:min-h-11"
													>
														{hasUploadsInFlight ? "Uploading…" : "Review & Submit Exam"}
													</Button>
												)}
											</div>
										</section>
									)}
								</div>
							)}
						</>
				</div>
			</main>
			)}
		</div>
	);
}
