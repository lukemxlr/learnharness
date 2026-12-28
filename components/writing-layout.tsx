"use client";

import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { ChevronDown, ChevronUp, Columns2, Rows2 } from "lucide-react";
import { useSidebar } from "./sidebar";

export type WritingTask = { id: string; input: unknown };

function summary(input: unknown) {
	if (input && typeof input === "object") {
		const text = "question" in input ? input.question : "statement" in input ? input.statement : null;
		if (typeof text === "string" && text.trim()) return text.trim();
	}
	return "Session";
}

const MIN_QUESTION = 320;
const MIN_SHEET = 380;
const DIVIDER = 12;
const SIDE_BY_SIDE = 760;
const DEFAULT_SHARE = 30;

function measure(workspace: HTMLElement) {
	const width = workspace.clientWidth;
	const frame = workspace.closest<HTMLElement>("[data-sidebar-frame]");
	const session = workspace.closest<HTMLElement>("[data-session-surface]");
	const reclaimable = frame && session ? Math.max(0, frame.clientWidth - session.clientWidth) : 0;
	const panelWidth = session ? Math.max(0, session.clientWidth - width) : 0;
	const hasPanel = !!workspace.querySelector(":scope > aside");
	return {
		width, height: workspace.clientHeight, panelWidth, hasPanel,
		fits: width >= SIDE_BY_SIDE && !hasPanel,
		canRequest: !hasPanel && width + reclaimable >= SIDE_BY_SIDE,
	};
}

/** The session and plugin own the editors. Only their geometry changes here. */
export function WritingLayout({ workspace, task, chromeStyle }: {
	workspace: HTMLElement; task: WritingTask; chromeStyle?: CSSProperties;
}) {
	const [size, setSize] = useState(() => measure(workspace));
	const [preferBeside, setPreferBeside] = useState(() => window.matchMedia?.("(orientation: landscape)")?.matches ?? false);
	const { reportSessionDrawer } = useSidebar();
	const [widthShare, setWidthShare] = useState(DEFAULT_SHARE);
	const [heightShare, setHeightShare] = useState(50);
	const [folded, setFolded] = useState<string | null>(null);
	const compact = folded === task.id && !size.hasPanel;
	const beside = preferBeside && size.fits;
	const min = beside ? Math.ceil(100 * (MIN_QUESTION + DIVIDER) / size.width) : 30;
	const max = beside ? Math.min(65, Math.floor(100 - 100 * MIN_SHEET / size.width)) : 70;
	const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n)));
	const share = clamp(beside ? widthShare : heightShare);
	const setShare = beside ? setWidthShare : setHeightShare;
	const drag = useRef<{ id: number; start: number; share: number; beside: boolean } | null>(null);

	useLayoutEffect(() => {
		const frame = workspace.closest<HTMLElement>("[data-sidebar-frame]");
		// Budget the requested sidebar even when it is hidden. Measuring the
		// remaining column here would alternate between drawer and sidebar.
		const update = () => {
			const next = measure(workspace);
			setSize(next);
			if (!frame) return;
			const sidebar = 18 * (parseFloat(getComputedStyle(document.documentElement).fontSize) || 16);
			reportSessionDrawer(workspace, preferBeside && next.width > 0 && next.canRequest &&
				(frame.clientWidth - sidebar - next.panelWidth) * DEFAULT_SHARE / 100 < MIN_QUESTION + DIVIDER);
		};
		const observer = new ResizeObserver(update);
		if (frame) observer.observe(frame);
		observer.observe(workspace);
		const children = new MutationObserver(update);
		children.observe(workspace, { childList: true });
		update();
		return () => { observer.disconnect(); children.disconnect(); reportSessionDrawer(workspace, false); };
	}, [workspace, preferBeside, reportSessionDrawer]);

	useLayoutEffect(() => {
		if (compact) drag.current = null;
		workspace.dataset.writingLayout = compact ? "compact" : beside ? "beside" : "below";
		workspace.style.setProperty("--question-share", share + "%");
		workspace.style.setProperty("--sheet-fraction", String(1 - share / 100));
		return () => {
			delete workspace.dataset.writingLayout;
			workspace.style.removeProperty("--question-share");
			workspace.style.removeProperty("--sheet-fraction");
		};
	}, [workspace, compact, beside, share]);

	const label = summary(task.input);
	return <>
		<div className="writing-bar pointer-events-auto absolute inset-x-0 top-0 flex h-11 items-center gap-1 border-b bg-background px-1 text-sm" style={chromeStyle}>
			<button type="button" aria-label={compact ? "Expand question" : "Collapse question"}
				aria-expanded={!compact} title={label} onClick={() => setFolded(compact ? null : task.id)}
				className="flex h-11 min-w-0 flex-1 items-center gap-2 px-2">
				{compact ? <ChevronDown className="size-4 shrink-0" /> : <ChevronUp className="size-4 shrink-0" />}
				<span className="truncate">{compact ? label : task.input ? "Question" : "Session"}</span>
			</button>
			{!compact && <>
				<button type="button" aria-label="Sheet below" aria-pressed={!beside} onClick={() => setPreferBeside(false)}>
					<Rows2 className="size-4" /><span>Below</span>
				</button>
				<button type="button" aria-label="Sheet beside" aria-pressed={beside} disabled={!size.canRequest}
					title={size.canRequest ? "Sheet beside" : "More space needed for side-by-side writing"}
					onClick={() => setPreferBeside(true)}>
					<Columns2 className="size-4" /><span>Beside</span>
				</button>
			</>}
		</div>
		{!compact && <div role="separator" aria-label="Resize writing area" tabIndex={0}
			aria-orientation={beside ? "vertical" : "horizontal"}
			aria-valuemin={min} aria-valuemax={max} aria-valuenow={share}
			aria-valuetext={share + "% question, " + (100 - share) + "% sheet"}
			className="writing-divider pointer-events-auto absolute flex touch-none items-center justify-center bg-muted"
			style={chromeStyle}
			onPointerDown={e => {
				if (!e.isPrimary || e.button !== 0 || drag.current) return;
				try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch {}
				drag.current = { id: e.pointerId, start: beside ? e.clientX : e.clientY, share, beside };
			}}
			onPointerUp={e => { if (drag.current?.id === e.pointerId) drag.current = null; }}
			onPointerCancel={e => { if (drag.current?.id === e.pointerId) drag.current = null; }}
			onLostPointerCapture={() => { drag.current = null; }}
			onPointerMove={e => {
				const d = drag.current;
				const span = beside ? size.width : size.height;
				if (d?.id !== e.pointerId || d.beside !== beside || !span) return;
				const delta = (beside ? e.clientX : e.clientY) - d.start;
				setShare(clamp(d.share + 100 * delta / span));
			}}
			onKeyDown={e => {
				const less = beside ? "ArrowLeft" : "ArrowUp";
				const more = beside ? "ArrowRight" : "ArrowDown";
				if (![less, more, "Home", "End"].includes(e.key)) return;
				e.preventDefault();
				e.stopPropagation();
				setShare(e.key === "Home" ? min : e.key === "End" ? max : clamp(share + (e.key === less ? -5 : 5)));
			}}>
			<span className="rounded-full bg-muted-foreground" />
		</div>}
	</>;
}
