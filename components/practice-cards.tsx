"use client";

import { ToolContentResponse } from "@/components/ai-elements/message";
import { StatusBadge } from "@/components/ui/status-badge";
import { RUNG_LABELS, type ArtifactPartProps, type AttachmentRef, type PracticeRung } from "@/src/core";

/**
 * The practice transcript cards (practice sessions, owner design
 * 2026-10-04): three quiet records in the stream —
 *
 * - ProblemCard — a posed problem: the statement, compact-expandable
 *   (like every card here; the dock is the working surface, this is the
 *   record). The commitment NEVER renders — only the call's statement.
 * - ConcludeCard — the conclusion: outcome badge + verdict + the reveal
 *   (the committed solution, shown when the problem ended). A dismissal
 *   synthesis (outcome:"dismissed") renders as one muted line.
 * - ThinkingCard — the learner's own submission, user-side: the register
 *   is the two buttons' (Nudge = working trace, Commit = answer). The
 *   UNIFIED ThinkingBlock (owner round 2026-10-05): the quiz quote-block
 *   language in a faint user-side shell, never collapsible.
 */

import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { ThinkingBlock } from "@/components/thinking-block";
import { computeMenuPlacement, type MenuPlacement } from "@/components/menu-shell";
import { readVisualViewport, subscribeVisualViewport } from "@/components/visual-viewport";
import { usePopoverDismiss } from "@/components/popover-dismiss";
import { INTERACTION_LAYER_Z_BASE } from "@/components/host-dialog";
import { useInteractionLayers } from "@/components/interaction-layers";

// Graph nodes and tracked skills use separate ID spaces. Resolve only the
// sources present in this problem and retain the recorded ID on lookup failure.
async function targetNames(targets: string[]) {
	const skills = targets.some(id => id.startsWith("comp_"));
	const graph = targets.some(id => !id.startsWith("comp_"));
	const [nodes, competencies] = await Promise.all([
		graph ? nodeNameMap() : {},
		skills ? fetch("/api/learner/competencies")
			.then(r => r.ok ? r.json() : { competencies: [] })
			.then(({ competencies }: { competencies: { id: string; title: string }[] }) =>
				Object.fromEntries(competencies.map(c => [c.id, c.title])))
			.catch(() => ({})) : {},
	]);
	return { ...nodes, ...competencies };
}

let nodeNameMapPromise: Promise<Record<string, string>> | null = null;
function nodeNameMap(): Promise<Record<string, string>> {
	nodeNameMapPromise ??= fetch("/api/graph")
		.then((r) => (r.ok ? r.json() : { nodes: [] }))
		.then((g: { nodes?: Array<{ id?: unknown; name?: unknown }> }) =>
			Object.fromEntries(
				(g.nodes ?? [])
					.filter((n) => typeof n.id === "string")
					.map((n) => [n.id as string, typeof n.name === "string" ? (n.name as string) : (n.id as string)]),
			),
		)
		.catch(() => ({}));
	return nodeNameMapPromise;
}

/** The practice-thinking marker's details (native-messages.ts). */
export interface PracticeThinkingData {
	problemCallId: string;
	/** Legacy records (pre 2026-10-05) carry the old two-lane flag; ignored. */
	commit?: boolean;
	text: string;
	images?: readonly Readonly<import("@earendil-works/pi-ai").ImageContent>[];
	attachments?: readonly AttachmentRef[];
}

/** Split view (chat.tsx): the tool call id of the open problem shown in full
 *  in the dock beside the transcript, or null. Its transcript card folds to
 *  one line instead of repeating the statement side by side. */
export const SplitDockedProblemContext = createContext<string | null>(null);

export function ProblemCard({ part, folded: foldedProp = false }: ArtifactPartProps & {
	/** Fold regardless of the context (tests, explicit callers). */
	folded?: boolean;
}) {
	const docked = useContext(SplitDockedProblemContext);
	const folded = foldedProp || (!!docked && part.toolCallId === docked);
	// Always open, no chevron (owner round, 2026-10-05): the record IS the
	// statement — same container + eyebrow discipline as the answered card
	// and the dock (which mirrors this in Slice D). The commitment never
	// renders — only the call's statement.
	const input = (part.input ?? {}) as { statement?: string };
	const statement = typeof input.statement === "string" ? input.statement : "";
	if (folded) {
		return (
			<div data-testid="problem-card" data-folded="" className="my-1 rounded-xl border border-dashed px-4 py-2 font-sans text-sm text-muted-foreground">
				<span className="font-semibold text-foreground/80">Problem</span> · on the right
			</div>
		);
	}
	return (
		<div data-testid="problem-card" className="lh-card-enter my-1 rounded-xl border bg-card p-4">
			<div className="mb-1 font-sans text-sm font-semibold text-foreground/80">Problem</div>
			<div className="lh-prose text-base">
				<ToolContentResponse>{statement}</ToolContentResponse>
			</div>
		</div>
	);
}

const OUTCOME_LABEL: Record<string, string> = {
	solved: "Solved",
	solvedWithHints: "Solved with hints",
	movedOn: "Moved on",
	surrendered: "Surrendered",
	dismissed: "Dismissed",
};

/* The outcome chips (owner round 3, 2026-10-05): the EXACT register of the
 * quiz cards' correct/incorrect bubbles. Colors per outcome — solved reads
 * green (the "correct" twin), solved-with-hints amber (succeeded with
 * cost), surrendered red (the problem beat the learner), moved on muted
 * (the agent's call, not a verdict against him). */
const OUTCOME_COLOR: Record<string, string | undefined> = {
	solved: "var(--lh-success)",
	solvedWithHints: "var(--lh-warning)",
	surrendered: "var(--lh-error)",
};

export function ConcludeCard({ part }: ArtifactPartProps) {
	// The conclusion redesigned (owner round, 2026-10-05): the SOLUTION is
	// the hero — the modelSolution committed at pose time (part.reveal, the
	// view-seam join), shown verbatim, never re-authored. The verdict sits
	// below in the quiz-explanation register (small, muted, low-key).
	// Nothing collapsible. Legacy inputs (pre-slim records) that carry
	// their own solutionReveal fall back to it.
	const input = (part.input ?? {}) as { outcome?: string; verdict?: string; solutionReveal?: string };
	const outcome = typeof input.outcome === "string" ? input.outcome : "";
	const verdict = typeof input.verdict === "string" ? input.verdict : "";
	const reveal =
		typeof part.reveal === "string" ? part.reveal : typeof input.solutionReveal === "string" ? input.solutionReveal : "";

	// The dismissal synthesis: no verdict, no reveal — one muted line (the
	// learner clicked; the record needs only the fact).
	if (outcome === "dismissed") {
		return (
			<div data-testid="conclude-card" className="my-1 px-1 text-sm text-muted-foreground/70">
				Problem dismissed.
			</div>
		);
	}

	return (
		<div data-testid="conclude-card" className="lh-card-enter relative my-1 rounded-xl border bg-card p-4">
			{/* Keep the result distinct from the original question. */}
			<div className="mb-1 flex items-center gap-2 font-sans text-sm font-semibold text-foreground/80">
				Feedback
				{(OUTCOME_LABEL[outcome] ?? "") !== "" && outcome !== "dismissed" && (
					<StatusBadge text={OUTCOME_LABEL[outcome] ?? ""} color={OUTCOME_COLOR[outcome]} />
				)}
			</div>
			{/* Feedback stays readable alongside the original solution. */}
			{verdict.length > 0 && (
				<div className="font-sans text-base text-foreground">
					<ToolContentResponse>{verdict}</ToolContentResponse>
				</div>
			)}
			{/* Then the divider, then the labeled model solution (Slice G: the
			    hero is the pose's commitment, verbatim). */}
			{reveal.length > 0 && (
				<>
					<div className="my-3 border-t" />
					<div>
						<div className="mb-0.5 font-sans text-sm font-semibold text-foreground/80">Model solution</div>
						<div className="lh-prose text-base">
							<ToolContentResponse>{reveal}</ToolContentResponse>
						</div>
					</div>
				</>
			)}
			<MetadataPopover
				concludeInput={input}
				problemInput={(part.problemInput ?? {}) as { mode?: unknown; target?: unknown }}
			/>
		</div>
	);
}

const MODE_LABELS: Record<string, string> = {
	recall: "Recall", discrimination: "Distinguish concepts", composition: "Combine concepts",
	multiple_choice: "Multiple choice", free_recall: "Free recall", exam_task: "Exam question",
};
const MISTAKE_LABELS: Record<string, string> = {
	cue: "Missed a clue", discrimination: "Mixed up concepts", execution: "Error in a step",
	careless: "Slip", structural: "Approach needs revision",
};

function MetadataPopover({
	concludeInput,
	problemInput,
}: {
	concludeInput: { outcome?: string; rung?: unknown; missClass?: unknown; retest?: unknown };
	problemInput: { mode?: unknown; target?: unknown };
}) {
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement | null>(null);
	const rootRef = useRef<HTMLDivElement | null>(null);
	const panelRef = useRef<HTMLDivElement | null>(null);
	const interactions = useInteractionLayers();
	const [placement, setPlacement] = useState<MenuPlacement | null>(null);
	const [names, setNames] = useState<Record<string, string> | null>(null);
	const target = problemInput.target;
	const targets = Array.isArray(target)
		? target.filter((t): t is string => typeof t === "string")
		: [];
	useEffect(() => {
		if (!open || !Array.isArray(target) || !target.length) return;
		let alive = true;
		void targetNames(target.filter((t): t is string => typeof t === "string")).then(map => {
			if (alive) setNames(map);
		});
		return () => { alive = false; };
	}, [open, target]);

	const popupLayer = usePopoverDismiss(rootRef, open, () => setOpen(false), { layerRootRef: panelRef });
	// Keep the portal out of the clipped transcript. Measure again when skill
	// names arrive or the visible area changes (rotation, keyboard, split view).
	useLayoutEffect(() => {
		const panel = panelRef.current;
		const trigger = triggerRef.current;
		if (!open || !panel || !trigger) return;
		const place = () => {
			const rect = trigger.getBoundingClientRect();
			const viewport = readVisualViewport(window);
			const dock = trigger.closest("[data-session-surface]")?.querySelector("[data-dock-viewport]");
			if (dock) {
				const bottom = dock.getBoundingClientRect().top;
				if (bottom > viewport.offsetTop) viewport.height = Math.min(viewport.height, bottom - viewport.offsetTop);
			}
			if (rect.bottom <= viewport.offsetTop || rect.top >= viewport.offsetTop + viewport.height) {
				setOpen(false);
				return;
			}
			setPlacement(computeMenuPlacement(rect, viewport, panel.scrollHeight, "down", "left", panel.offsetWidth));
		};
		place();
		return subscribeVisualViewport(window, place);
	}, [open, names]);

	useEffect(() => {
		if (!open) return;
		const close = (event: Event) => {
			if (event.target instanceof Node && panelRef.current?.contains(event.target)) return;
			if (interactions.isElementEligible(panelRef.current)) setOpen(false);
		};
		window.addEventListener("scroll", close, { capture: true, passive: true });
		return () => window.removeEventListener("scroll", close, { capture: true });
	}, [open, interactions]);

	const mode = typeof problemInput.mode === "string" ? problemInput.mode : "";
	const rung = typeof concludeInput.rung === "string" ? concludeInput.rung : "";
	const miss = typeof concludeInput.missClass === "string" ? concludeInput.missClass : "";
	const retest = typeof concludeInput.retest === "boolean" ? concludeInput.retest : undefined;
	const outcome = typeof concludeInput.outcome === "string" ? concludeInput.outcome : "";
	if (!mode && targets.length === 0 && !rung && !miss && retest === undefined) return null;

	return (
		<div ref={rootRef} className="relative mt-3">
			<button
				type="button"
				data-testid="metadata-toggle"
				ref={triggerRef}
				onClick={() => setOpen(v => !v)}
				aria-expanded={open}
				className="flex min-h-11 items-center gap-1 font-sans text-sm font-semibold text-foreground/80 transition-colors hover:text-foreground"
			>
				Problem details
			</button>
			{open &&
				createPortal(
					<div
						ref={panelRef}
						data-testid="metadata-box"
						style={{
							position: "fixed", ...placement?.style, maxHeight: placement?.maxHeight, maxWidth: placement?.maxWidth,
							visibility: placement ? "visible" : "hidden", zIndex: INTERACTION_LAYER_Z_BASE + popupLayer.order,
						}}
						className="w-80 overflow-y-auto overscroll-contain rounded-xl border bg-card p-4 text-left shadow-lg"
					>
					<dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 font-sans text-[14.5px] [overflow-wrap:anywhere]">
						{mode && <>
							<dt className="text-muted-foreground">Mode</dt>
							<dd>{Object.hasOwn(MODE_LABELS, mode) ? MODE_LABELS[mode] : mode}</dd>
						</>}
						{targets.length > 0 && <>
							<dt className="text-muted-foreground">Skills</dt>
							<dd>{names ? targets.map(t => Object.hasOwn(names, t) ? names[t] : t).join(", ") : "Loading…"}</dd>
						</>}
						{outcome && <>
							<dt className="text-muted-foreground">Outcome</dt>
							<dd>{OUTCOME_LABEL[outcome] || outcome}</dd>
						</>}
						{rung && <>
							<dt className="text-muted-foreground">Hint level</dt>
							<dd>{Object.hasOwn(RUNG_LABELS, rung) ? RUNG_LABELS[rung as PracticeRung] : rung}</dd>
						</>}
						{miss && <>
							<dt className="text-muted-foreground">Mistake type</dt>
							<dd>{Object.hasOwn(MISTAKE_LABELS, miss) ? MISTAKE_LABELS[miss] : miss}</dd>
						</>}
						{retest !== undefined && <>
							<dt className="text-muted-foreground">Retest</dt>
							<dd>{retest ? "Yes" : "No"}</dd>
						</>}
					</dl>
					</div>,
					interactions.getPortalContainer(triggerRef.current)!,
				)}
		</div>
	);
}

export function ThinkingCard({ data }: { data: PracticeThinkingData }) {
	// The unified row (owner rounds, 2026-10-05): one style, one label —
	// 50%-italic quote block on expand. Legacy records' commit flag is
	// deliberately unread (one lane now). A TRANSCRIPT row (owner round,
	// 2026-10-07): full-width band + rail, arriving expanded.
	return <ThinkingBlock testId="thinking-card" label="YOUR THINKING" text={data.text} images={data.images} attachments={data.attachments} defaultOpen />;
}
