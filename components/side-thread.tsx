"use client";

import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowRight, CornerDownLeft, MessageCircleQuestion, Mic, Square } from "lucide-react";
import { actionForBinding, collectCitations, serializeCitation, eventBinding, isAntigravitySideContinuationUnavailable, SIDE_QUOTE_MAX_CHARS, SIDE_QUESTION_MAX_CHARS, sideQuestionBefore, type TextSelector, type TutorCitation } from "@/src/core";
import { SessionStarter } from "./start-session";
import { rmsToMeter, type DictationPhase } from "./dictation";
import { CitationActionsContext } from "./citation-chip";
import { MessageResponse } from "./ai-elements/message";
import { BrailleSpinner } from "./braille-spinner";
import { Textarea } from "./ui/textarea";
import { FloatingPinButton, FloatingWindow, FloatingWindowHeader } from "./floating-window";
import type { FloatingFrame, FloatingViewport } from "./floating-window-geometry";
import { placeSideThread } from "./side-thread-float";
import type { SelectionAction } from "./selection-toolbar";
import type { SideThreadAnchor, SideThreadOpenArgs, SideThreadState } from "./use-side-thread";
import { useOptionalInteractionLayers } from "./interaction-layers";
import { isInteractionScopeEligible } from "./plugin-input-focus";
import { FeatureHint } from "./onboarding/onboarding-guide";
import { useRightPanelChrome } from "./right-panel";

/** Ask always opens the selected teaching segment's ONE conversation. Cite
 * is an independent action that inserts a chip into the main/thinking field. */
export function createSideQuestionActions({ open }: { open: (args: SideThreadOpenArgs) => void }): SelectionAction[] {
	return [{
		id: "side-ask", label: "Ask", ariaLabel: "Ask a side question about this selection", icon: MessageCircleQuestion, visible: () => true,
		disabledLabel: (capture) => capture.selector.text.length > SIDE_QUOTE_MAX_CHARS ? "Shorten selection" : null,
		onSelect: (capture) => {
			const { text, start, end, prefix, suffix } = capture.selector;
			open({ anchor: { kind: "range", range: capture.range.cloneRange() }, passage: {
				text, sourceMessageId: capture.messageId, selector: { start, end, prefix, suffix },
			} });
			return true;
		},
	}];
}
export function sideThreadPlaceholder(state: SideThreadState): string {
	return state.pendingPassage ? "Ask about this passage…" : state.messages.length ? "Ask a follow-up…" : "Ask a side question…";
}
export interface SideThreadHandlers {
	segmentText?: string;
	onReview?: (source: TutorCitation, answer: string) => boolean;
	onPlanSection?: (threadId: string, answerId: string) => Promise<boolean>;
	onLesson?: (href: string) => void;
	onRemovePassage?: () => void;
	dictation?: { phase: DictationPhase; active: boolean; blocked: boolean; error: string | null; levelRef?: { current: number }; toggle: () => void; finish: () => Promise<void> };
	readDraft?: () => string;
	draft?: string;
	onDraftChange?: (text: string) => void;
	onAsk: (question: string, retry?: boolean) => Promise<boolean>;
	onStop: () => void;
	onExpand: () => void;
	onFloat: () => void;
	onClose: () => void;
	onCurrentStep?: () => void;
}
function Passage({ text, chatId, sourceMessageId, selector, citation: savedCitation }: { text: string; chatId?: string; sourceMessageId?: string; selector?: Omit<TextSelector, "text">; citation?: TutorCitation }) {
	const actions = useContext(CitationActionsContext);
	const quote = <blockquote className="max-h-28 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere] border-l-2 border-border pl-2 text-xs italic text-muted-foreground">{text}</blockquote>;
	if (!actions?.openSource || (!savedCitation && (!chatId || !sourceMessageId))) return quote;
	const citation: TutorCitation = savedCitation ?? { version: 1, chatId: chatId!, messageId: sourceMessageId!, text,
		...(selector ?? { start: 0, end: text.length, prefix: "", suffix: "" }) };
	return <button type="button" data-testid="side-passage-link" aria-label="Show the quoted tutor text" title="Show in the lesson"
		className="max-w-full cursor-pointer rounded-sm text-left hover:bg-accent/50" onClick={(event) => actions.openSource!(citation, event.currentTarget)}>{quote}</button>;
}

/** Sample locally: microphone frames must not rerender the chat/composer. */
function SideInputMeter({ levelRef }: { levelRef?: { current: number } }) {
	const [level, setLevel] = useState(0);
	useEffect(() => {
		const timer = setInterval(() => setLevel(rmsToMeter(levelRef?.current ?? 0)), 60);
		return () => clearInterval(timer);
	}, [levelRef]);
	return <span data-testid="side-input-meter" role="meter" aria-label="Microphone input level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(level * 100)}
		className="flex h-4 items-center gap-px text-error">
		{[0.6, 1, 0.6].map((scale, index) => <span key={index} aria-hidden="true" className="w-0.5 rounded-full bg-current transition-[height] duration-75 motion-reduce:transition-none" style={{ height: 2 + 12 * scale * level }} />)}
	</span>;
}

/** #451's companion body, rendering the durable raw messages supplied by
 * #487's service. There is no sharing toggle, generated note, or deletion. */
function AnswerActions({ state, index, chatId, segmentText, onReview, onLesson, onPlanSection }: Pick<SideThreadHandlers, "onReview" | "onLesson" | "segmentText" | "onPlanSection"> & {
	state: SideThreadState; index: number; chatId: string;
}) {
	const [starter] = useState(() => new SessionStarter());
	const [starting, setStarting] = useState(false);
	const [error, setError] = useState("");
	const question = sideQuestionBefore(state.messages, index);
	const link = question?.quoteCitations?.[0];
	const origin = segmentText || "Lesson step";
	const text = question?.text || "Side question";
	const source: TutorCitation = collectCitations(link ?? "")[0]?.citation ?? {
		version: 1, chatId, messageId: state.segmentId, text: origin, start: 0, end: origin.length, prefix: "", suffix: "",
	};
	const answer = state.messages[index]!.text;
	return <div className="flex flex-wrap gap-3 font-ui text-xs text-muted-foreground">
		{onReview && <button type="button" className="hover:underline" onClick={() => {
			if (!onReview(source, answer)) setError("Notes are unavailable. Try again.");
		}}>Review in Notes</button>}
		{onPlanSection && <button type="button" className="hover:underline" onClick={async () => {
			if (!await onPlanSection(state.threadId, state.messages[index]!.id)) setError("Could not suggest this section. Check the current plan.");
		}}>Suggest plan section</button>}
		{onLesson && <button type="button" className="hover:underline" disabled={starting} onClick={async event => {
			const button = event.currentTarget;
			setStarting(true); setError("");
			try {
				const openingText = ["Explore this side question in more depth:", text, answer, serializeCitation(source)].filter(Boolean).join("\n\n");
				const href = await starter.start({ title: text.slice(0, 100), openingText }, fetch);
				if (button.isConnected) onLesson(href);
			} catch { setError("Could not start the linked lesson. Try again."); }
			finally { setStarting(false); }
		}}>Start linked lesson</button>}
		{error && <span role="alert">{error}</span>}
	</div>;
}

function Snapshot({ image }: { image: string }) {
	// eslint-disable-next-line @next/next/no-img-element
	return <img className="max-h-32 max-w-full object-contain" src={"data:image/png;base64," + image} alt="Side question image" />;
}

export function SideThreadBody({ state, chatId, segmentText, onReview, onLesson, onPlanSection, onRemovePassage, draft, readDraft, dictation, onDraftChange, onAsk, onStop, onExpand, onFloat, onClose, onCurrentStep, onDragStart }: {
	state: SideThreadState; chatId?: string; onDragStart?: (event: React.PointerEvent<HTMLElement>) => void;
} & SideThreadHandlers) {
	const controller = useOptionalInteractionLayers();
	const panelChrome = useRightPanelChrome();
	const [question, setQuestion] = useState(draft || state.failedQuestion || "");
	const draftRef = useRef(question);
	const draftWriter = useRef(onDraftChange); draftWriter.current = onDraftChange;
	const changeDraft = (text: string) => { draftRef.current = text; setQuestion(text); draftWriter.current?.(text); };
	useEffect(() => {
		if (state.failedQuestion && !draftRef.current.trim()) {
			draftRef.current = state.failedQuestion; setQuestion(state.failedQuestion); draftWriter.current?.(state.failedQuestion);
		}
	}, [state.failedQuestion]);
	useLayoutEffect(() => {
		if (draft !== undefined && draft !== draftRef.current) { draftRef.current = draft; setQuestion(draft); }
	}, [draft]);
	const inputRef = useRef<HTMLTextAreaElement>(null);
	const scrollRef = useRef<HTMLDivElement>(null);
	useEffect(() => { if (!state.restored && isInteractionScopeEligible(inputRef.current, controller)) inputRef.current?.focus({ preventScroll: true }); }, [state.mode, state.restored, controller]);
	useEffect(() => {
		const scroll = scrollRef.current;
		if (scroll && scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 160) scroll.scrollTop = scroll.scrollHeight;
	}, [state.messages, state.streamText]);
	const submit = async () => {
		if (state.pendingPassage?.imageSupported === false || state.answering || !isInteractionScopeEligible(inputRef.current, controller, "direct")) return;
		if (dictation?.active) {
			try { await dictation.finish(); }
			catch { return; } // Keep the draft and inline dictation error.
		}
		if (!isInteractionScopeEligible(inputRef.current, controller, "direct")) return;
		// A dictation flush updates the saved draft synchronously, before
		// React commits its new prop. Never submit the pre-flush local text.
		const sent = readDraft?.() ?? draftRef.current;
		if (!sent.trim()) return;
		if (await onAsk(sent) && (readDraft?.() ?? draftRef.current) === sent) changeDraft("");
	};
	const last = state.messages.at(-1);
	return (
		<div className="flex min-h-0 flex-1 flex-col gap-3" data-testid="side-thread" onKeyDown={(event) => {
				if (!isInteractionScopeEligible(event.currentTarget, controller)) return;
				if (dictation && actionForBinding(eventBinding(event.nativeEvent)) === "toggle-dictation") {
					event.preventDefault(); event.stopPropagation(); dictation.toggle();
				} else if (event.key === "Enter") {
					// This companion owns its controls even when docked. Preserve
					// native button activation, but never submit the main question.
					event.stopPropagation();
				}
			}}>
			{!panelChrome && <FloatingWindowHeader title="Side question" testId="side-thread-header" startDrag={onDragStart}
				icon={<MessageCircleQuestion aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />}
				actions={<FloatingPinButton unpin={state.mode === "panel"} label={state.mode === "popover" ? "Dock side conversation" : "Float side conversation"}
					title={state.mode === "popover" ? "Pin to side" : "Unpin to float"} onClick={state.mode === "popover" ? onExpand : onFloat} />}
				close={onClose} closeLabel="Close side conversation" />}
			<div ref={scrollRef} data-side-scroll="" className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto font-prose">
				{state.messages.length === 0 && <FeatureHint id="side-questions" />}
				{state.messages.map((message, index) => (
					<div key={message.id} data-testid={message.role === "user" ? "side-learner-message" : "side-helper-message"} className={message.role === "user" ? "ml-auto flex w-fit max-w-[70%] flex-col gap-1.5 rounded-xl bg-muted px-3 py-2 text-sm [overflow-wrap:anywhere]" : "flex flex-col gap-1.5 text-sm"}>
						{message.image && <Snapshot image={message.image} />}
						{message.quotes?.map((quote, index) => <Passage key={index} text={quote} citation={collectCitations(message.quoteCitations?.[index] ?? "")[0]?.citation} />)}
						{message.role === "user" ? <p className="whitespace-pre-wrap font-medium">{message.text}</p> : <MessageResponse>{message.text}</MessageResponse>}
						{chatId && message.role === "assistant" && message.text.trim() && !message.stopped && !message.pending && message.error === undefined &&
							<AnswerActions onPlanSection={onPlanSection} segmentText={segmentText} state={state} index={index} chatId={chatId} onReview={onReview} onLesson={onLesson} />}
						{message.stopped && <span className="font-ui text-xs text-muted-foreground">Stopped</span>}
						{message.error && <span role="alert" className="text-xs text-destructive">{isAntigravitySideContinuationUnavailable(message.error)
							? "This answer could not be linked to a reusable Antigravity session."
							: message.error}</span>}
					</div>
				))}
				{state.answering && <div data-testid="side-streaming-answer" className="text-sm">
					{state.streamText ? <MessageResponse>{state.streamText}</MessageResponse> : <BrailleSpinner label="Answering" />}
				</div>}
				{state.error && <p role="alert" className="text-xs text-destructive">{state.error}</p>}
				{!state.answering && (last?.role === "user" || (last?.role === "assistant" && last.error !== undefined)) && (
					<button type="button" className="self-start font-ui text-xs text-muted-foreground hover:text-foreground" onClick={() => void onAsk("", true)}>Retry answer</button>
				)}
			</div>
			<div className="flex flex-col gap-1.5 font-prose">
				{onCurrentStep && <button type="button" data-testid="side-current-step" className="flex items-center gap-1.5 self-start font-ui text-xs text-muted-foreground hover:text-foreground" onClick={onCurrentStep}>
					Go to current step <ArrowRight aria-hidden="true" className="size-3.5" />
				</button>}
				{state.pendingPassage && <div className="max-h-[32vh] overflow-auto text-xs">
					<div className="flex justify-between font-ui">
						<span>{state.pendingPassage.imageSupported === false ? "This tutor cannot receive images." :
							state.pendingPassage.image && !state.pendingPassage.imageSupported ? "Image support unknown. Requires a vision model." : "Selected for this question"}</span>
						{onRemovePassage && <button type="button" disabled={state.answering} onClick={onRemovePassage}>Remove</button>}
					</div>
					{state.pendingPassage.image && <Snapshot image={state.pendingPassage.image} />}
					<Passage text={state.pendingPassage.text} chatId={chatId} sourceMessageId={state.pendingPassage.sourceMessageId} selector={state.pendingPassage.selector} />
				</div>}
				{dictation?.error && <p role="alert" className="font-ui text-xs text-destructive">{dictation.error}</p>}
				<div className="flex items-end gap-1.5">
					<div data-testid="side-composer-surface" className="relative min-w-0 flex-1 rounded-[10px] border bg-card focus-within:border-primary/50">
					<Textarea ref={inputRef} aria-label="Side question" data-testid="side-thread-input" className="min-h-11 resize-none border-0 bg-transparent pr-14 font-prose text-sm max-lg:text-[16px] shadow-none focus-visible:ring-0 dark:bg-transparent" rows={1}
						value={question} maxLength={SIDE_QUESTION_MAX_CHARS} placeholder={sideThreadPlaceholder(state)} onChange={(event) => changeDraft(event.target.value)}
						onKeyDown={(event) => {
							if (event.nativeEvent.isComposing || !isInteractionScopeEligible(inputRef.current, controller)) return;
							if (event.key === "Enter" && (!event.shiftKey || event.metaKey || event.ctrlKey)) { event.preventDefault(); event.stopPropagation(); void submit(); }
							else if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
						}} />
					{dictation && <div className="absolute right-0.5 bottom-0.5 flex h-10 items-center gap-1">
						{dictation.phase === "recording" && <SideInputMeter levelRef={dictation.levelRef} />}
						<button type="button" data-testid="side-dictation-toggle"
						aria-label={dictation.active ? "Stop side dictation" : "Start side dictation"} aria-pressed={dictation.active}
						title={dictation.error ?? (dictation.active ? "Stop side dictation" : "Dictate side question")}
						disabled={dictation.blocked || dictation.phase === "stopping"} onClick={event => { if (isInteractionScopeEligible(event.currentTarget, controller)) dictation.toggle(); }}
						className={`flex size-9 min-h-10 min-w-10 items-center justify-center rounded-md transition-colors disabled:opacity-40 ${dictation.active ? "bg-error/15 text-error" : "text-muted-foreground hover:bg-accent hover:text-foreground"}`}>
						<Mic aria-hidden="true" className="size-3.5" />
					</button></div>}
					</div>
					<button type="button" aria-label={state.answering ? "Stop side answer" : "Send side question"}
						disabled={!state.answering && (state.pendingPassage?.imageSupported === false || (!question.trim() && !dictation?.active))} onClick={state.answering ? onStop : () => void submit()}
						className={`flex size-11 min-h-11 min-w-11 shrink-0 items-center justify-center rounded-[10px] transition-colors ${state.answering ? "bg-secondary text-foreground hover:bg-accent" : "bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-40"}`}>
						{state.answering ? <Square aria-hidden="true" className="size-4" /> : <CornerDownLeft aria-hidden="true" className="size-5" />}
					</button>
				</div>
			</div>
		</div>
	);
}

function anchorPlacement(anchor: SideThreadAnchor, composer: () => HTMLElement | null, dockAnchor?: () => HTMLElement | null): Pick<Parameters<typeof placeSideThread>[0], "kind" | "rect"> {
	if (anchor.kind === "range") {
		const lines = Array.from(anchor.range.getClientRects()).filter((rect) => rect.width || rect.height);
		if (lines.length) return { kind: "rect", rect: lines.at(-1)! };
	}
	const input = anchor.kind === "element" ? null : composer();
	const element = anchor.kind === "element" ? anchor.element : input?.closest('[data-testid="composer"]')?.parentElement ?? input;
	const kind = anchor.kind === "composer" ? "composer" : "rect";
	if (element?.isConnected) return { kind, rect: element.getBoundingClientRect() };
	const dock = kind === "composer" ? dockAnchor?.() : null;
	if (dock?.isConnected) return { kind: "dock", rect: dock.getBoundingClientRect() };
	return { kind, rect: new DOMRect(Math.max(8, window.innerWidth - 440), 80, 400, 0) };
}

/** Retains #451's anchored placement and draggable header; all eight
 * borders/corners resize the floating window without changing the dock.
 * Render as native session content, not a body portal: whole-session surfaces
 * must cover/inactivate this companion without closing it or losing its draft. */
export function SideThreadPopover({ state, chatId, composer, dockAnchor, onInitialFrame, onFrameCommit, ...handlers }: {
	state: SideThreadState; chatId: string; composer: () => HTMLElement | null; dockAnchor?: () => HTMLElement | null;
	onInitialFrame?: (frame: FloatingFrame) => void; onFrameCommit?: (frame: FloatingFrame) => void;
} & SideThreadHandlers) {
	const controller = useOptionalInteractionLayers();
	const boxRef = useRef<HTMLDivElement>(null);
	const anchor = state.anchor;
	const observeAnchor = useCallback((box: HTMLElement) => ({
		// The main column moves when a right tab opens/resizes; the dock can reflow on its own.
		area: box.parentElement?.firstElementChild,
		dock: anchor.kind === "composer" ? dockAnchor?.() : null,
	}), [anchor.kind, dockAnchor]);
	const place = useCallback((box: HTMLElement, viewport: FloatingViewport) => {
		const content = box.firstElementChild as HTMLElement | null;
		const scroller = box.querySelector<HTMLElement>("[data-side-scroll]");
		const natural = (content?.scrollHeight ?? 0) + (scroller ? scroller.scrollHeight - scroller.clientHeight : 0);
		return placeSideThread({ ...anchorPlacement(anchor, composer, dockAnchor), viewport, contentHeight: natural + 26 });
	}, [anchor, composer, dockAnchor]);
	return <FloatingWindow boxRef={boxRef} title="Side question" testId="side-thread-popover" resizeTestPrefix="side-thread-resize"
		zIndex={60} place={place} observeAnchor={observeAnchor} initialFrame={state.initialFrame} onFrameCommit={onFrameCommit}
		onPlaced={() => {
			const box = boxRef.current;
			if (!box || state.restored) return;
			if (onInitialFrame) {
				const { left: x, top: y, width, height } = box.getBoundingClientRect();
				if (width > 0 && height > 0) onInitialFrame({ x, y, width, height });
			}
			if (isInteractionScopeEligible(box, controller)) box.querySelector<HTMLElement>('[data-testid="side-thread-input"]')?.focus({ preventScroll: true });
		}}>
		{startDrag => <SideThreadBody key={state.threadId} state={state} chatId={chatId} {...handlers} onDragStart={startDrag} />}
	</FloatingWindow>;
}
export function SideThreadPanel({ children }: { children: ReactNode }) {
	return <aside aria-label="Side question" data-testid="side-thread-panel" className="flex min-h-0 min-w-0 flex-1 flex-col p-3">{children}</aside>;
}
