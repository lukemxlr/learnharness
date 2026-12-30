"use client";

import { useEffect, useState } from "react";
import { HostDialog } from "./host-dialog";
import { levels, sources, type PracticeConfig, type PracticeViewMode } from "@/src/core";
import { type practiceProgress, type PracticeAction, type Support } from "@/src/core";
import { PracticeViewToggle } from "./practice-worksheet";

const button = "min-h-11 rounded-lg border px-3 text-sm hover:bg-muted aria-pressed:bg-foreground aria-pressed:text-background disabled:opacity-50";

export function PracticeControls({ progress: p, config, started, active, busy, open, onOpen, onReview, decide, ask, replace, dismiss, onViewModeChange }: {
	onReview: () => void;
	progress: ReturnType<typeof practiceProgress>; config?: PracticeConfig;
	started: number; active?: string; busy: boolean; open: boolean; onOpen: (open: boolean) => void;
	decide: (action: PracticeAction, value?: string) => Promise<void>;
	ask: (activity: Support, reply?: string, accepted?: () => void) => void;
	replace: () => void;
	dismiss: (reason: "later" | "unclear") => void;
	onViewModeChange?: (mode: PracticeViewMode) => void;
}) {
	const [error, setError] = useState("");
	const [pending, setPending] = useState(false);
	const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
	const [elapsed, setElapsed] = useState(0);
	useEffect(() => {
		if (!config?.minutes || !started) return;
		const tick = () => setElapsed(Math.max(0, Math.floor((Date.now() - started) / 60000)));
		tick();
		const id = setInterval(tick, 15000);
		return () => clearInterval(id);
	}, [config?.minutes, started]);
	const timeUp = !!config?.minutes && !p.extended && elapsed >= config.minutes;
	const done = config && p.completed >= p.goal;
	const blocked = pending || busy;
	const act = async (action: PracticeAction, value?: string, close = false) => {
		if (blocked) return;
		setPending(true);
		setError("");
		try {
			await decide(action, value);
			if (close) onOpen(false);
		} catch (e) { setError(e instanceof Error ? e.message : "Could not save your choice."); }
		finally { setPending(false); }
	};
	const request = (activity: Support) => {
		onOpen(false);
		ask(activity);
	};
	const level = p.difficulty === "Adaptive" && p.level ? "Adaptive · " + p.level : p.difficulty;
	const options = (["Hint", "Mini lesson", "Approach", "Work together", "Warm-up", "Challenge"] as const);
	const replyKey = active && p.help ? JSON.stringify([active, p.help]) : "";
	const reply = replyKey ? replyDrafts[replyKey] ?? "" : "";
	const updateReply = (value: string) => {
		if (!replyKey) return;
		setReplyDrafts(drafts => {
			if ((drafts[replyKey] ?? "") === value) return drafts;
			const next = { ...drafts };
			if (value) next[replyKey] = value;
			else delete next[replyKey];
			return next;
		});
	};
	const sendReply = () => {
		const key = replyKey;
		const submitted = reply;
		ask("Follow-up", submitted, () => setReplyDrafts(drafts => {
			if (!key || drafts[key] !== submitted) return drafts;
			const next = { ...drafts };
			delete next[key];
			return next;
		}));
	};
	return <div className="border-b px-3 text-sm" data-testid="practice-controls">
		<div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
			<button type="button" className="min-h-11 text-left text-xs font-medium hover:underline" onClick={() => onOpen(true)}>
				{config && (p.completed + "/" + p.goal + " · ")}{level}{config?.minutes ? " · " + elapsed + "/" + config.minutes + " min" : ""}
				{p.assisted ? " · Help used" : p.stuck ? " · Support requested" : ""}
			</button>
			<div className="flex flex-wrap items-center gap-2">
				{p.items.length > 0 && <button type="button" className={button} data-testid="practice-review" onClick={onReview}>Review session</button>}
				{onViewModeChange && (
					<PracticeViewToggle
						viewMode={p.viewMode}
						openCount={p.openCount}
						disabled={blocked}
						onChange={onViewModeChange}
					/>
				)}
				<button type="button" className="min-h-11 font-medium text-primary hover:underline" onClick={() => onOpen(true)}>
					{p.proposal ? "Review level" : active ? "Help & options" : p.parked.size ? "Resume parked" : "Options"}
				</button>
			</div>
		</div>
		{p.replace && !active && <button type="button" className={button} disabled={blocked} onClick={replace}>Get a replacement</button>}
		{(done || timeUp) && <div className="flex flex-wrap items-center justify-between pb-2" role="status">
			{done ? "Target reached" : "Time budget reached"}. Stop here or continue.
			<button type="button" className={button} disabled={blocked} onClick={() => void act({ type: "extend" })}>Continue practice</button>
			{p.items.length > 0 && <button type="button" className={button} data-testid="practice-review-goal" onClick={onReview}>Review session</button>}
		</div>}
		{p.help && active && <div className="flex flex-wrap items-center gap-2 pb-2">
			<input aria-label="Activity reply" placeholder="Reply to this activity" className="min-h-11 min-w-0 flex-1 rounded-lg border px-2"
				value={reply} onChange={e => updateReply(e.target.value)} />
			<button type="button" className={button} disabled={blocked || !reply.trim()} onClick={sendReply}>Reply</button>
			<button type="button" className={button} disabled={blocked} onClick={() => void act({ type: "return" })}>Back to problem</button>
		</div>}
		{!open && error && <p role="alert">{error}</p>}
		<HostDialog open={open} aria-label="Practice options" onClose={() => { onOpen(false); return "closed"; }}
			backdropProps={{className:"fixed inset-0 flex items-center justify-center bg-background/80 p-3"}}
			frame={<div className="max-h-[90dvh] w-full max-w-lg space-y-4 overflow-auto rounded-2xl border bg-card p-5 text-card-foreground shadow-xl" />}>
			<div className="flex items-center justify-between"><h2 className="font-title text-xl">Practice</h2>
				<button type="button" className="min-h-11 px-2 text-sm" onClick={() => onOpen(false)}>Close</button></div>
			{error && <p role="alert">{error}</p>}
			{config && <p className="text-sm text-muted-foreground">{p.source} · {p.formats.join(", ") || "Automatic types"} · {p.completed} of {p.goal} completed</p>}
			<fieldset disabled={blocked} className="space-y-4">
				{active && <>
					<div className="flex flex-wrap gap-2">
						{(["Too easy", "Too hard"] as const).map(value => <button key={value} type="button" className={button}
							aria-pressed={p.rating === value} onClick={() => void act({type:"rating", value})}>{value}</button>)}
					</div>
					<div><h3 className="mb-2 text-sm font-medium">{p.rating === "Too hard" ? "Try a warm-up" : p.rating === "Too easy" ? "Try a challenge" : "Get help"}</h3>
						<div className="flex flex-wrap gap-2">{options.map(option => <button key={option} type="button" className={button}
							onClick={() => request(option)}>{option}</button>)}
							<button type="button" className={button} onClick={() => void act({type:"solution"}, undefined, true)}>Show solution</button>
						</div>
						<p className="mt-2 text-xs text-muted-foreground">Help is recorded. Your draft stays here.</p>
					</div>
				</>}
				<div><h3 className="mb-2 text-sm font-medium">Difficulty for upcoming problems</h3>
					<div className="flex flex-wrap gap-2">{(["Adaptive", ...levels] as const).map(value =>
						<button key={value} type="button" className={button} aria-pressed={value === p.difficulty}
							onClick={() => void act({type:"level", value})}>{value}</button>)}</div>
					{p.proposal && <div className="mt-2 space-y-2 rounded-xl bg-muted p-3 text-sm">
						<p>{p.proposal.reason} Switch to {p.proposal.level}?</p>
						<button type="button" className={button} onClick={() => void act({type:"accept"},p.proposal?.level)}>Change level</button>{" "}
						<button type="button" className={button} onClick={() => void act({type:"keep"},p.proposal?.level)}>Keep level</button>
					</div>}
				</div>
				<div><h3 className="mb-2 text-sm font-medium">Source for upcoming problems</h3>
					<div className="flex flex-wrap gap-2">{sources.map(value =>
						<button key={value} type="button" className={button} aria-pressed={value === p.source}
							onClick={() => void act({type:"source", value})}>{value}</button>)}</div>
				</div>
				{active ? <div className="flex flex-wrap gap-2 border-t pt-3">
					<button type="button" className={button} onClick={() => { onOpen(false); dismiss("later"); }}>Try later</button>
					<button type="button" className={button} onClick={() => { onOpen(false); dismiss("unclear"); }}>Unclear · replace</button>
					<button type="button" className={button} onClick={() => void act({type:"stuck"})}>I'm stuck</button>
					{p.stuck && <p role="status" className="text-sm">Try a hint or a mini lesson. Your problem stays open.</p>}
				</div> : [...p.parked.keys()].map((id,i) => <button type="button" key={id} className={button}
					onClick={() => void act({type:"resume"}, id, true)}>Resume parked problem {i + 1}</button>)}
			</fieldset>
		</HostDialog>
	</div>;
}
