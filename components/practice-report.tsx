"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { PracticeComparisonOption, PracticeReportItem, PracticeReportSummary, PracticeReportView } from "@/src/core";
import { HostDialog } from "./host-dialog";
import { practiceReportClient } from "./practice-report-client";
import { SubmittedImages } from "./submitted-images";
import { MarkdownMathView } from "./exams-sim/markdown-math-view";

function duration(ms: number | null) {
	if (ms == null) return "Unknown";
	const seconds = Math.round(ms / 1000);
	return seconds < 60 ? seconds + " s" : Math.floor(seconds / 60) + " min " + seconds % 60 + " s";
}

export function ReportHistory({ item }: { item: PracticeReportItem }) {
	return <div className="space-y-3">
		<MarkdownMathView content={item.statement || "Problem statement unavailable"} />
		{item.choices?.map((choice, i) => <MarkdownMathView key={i} content={choice} />)}
		<p className="text-muted-foreground">Active time: {duration(item.activeMs)}</p>
		<div data-testid="report-answer" tabIndex={-1} className="scroll-mt-20 space-y-3 rounded-lg bg-muted p-3 focus:outline-2">
			{!item.answers.length && <p>No saved answer available.</p>}
			{item.answers.map((answer, i) => <section key={answer.messageId}>
				<h4 className="font-medium">{i ? "Revision " + i : "Original answer"}</h4>
				<MarkdownMathView content={answer.text} />
				<SubmittedImages images={answer.images} attachments={answer.attachments.filter(a => !answer.missingAttachmentIds?.includes(a.id))} />
				{answer.missingAttachmentIds?.map(id => <p key={id}>Missing attachment: {answer.attachments.find(a => a.id === id)?.filename ?? "File unavailable"}</p>)}
			</section>)}
		</div>
		{item.assisted && <p>Help used</p>}
		{item.help.map((help, i) => <section key={i}>
			<h4 className="font-medium">{help.label}</h4>
			<MarkdownMathView content={help.text} />
			<SubmittedImages images={help.images} />
		</section>)}
		{item.adjusted && <p>Assessment changed</p>}
		{item.verdict && <section><h4 className="font-medium">Feedback</h4><MarkdownMathView content={item.verdict} /></section>}
		{item.missClass && <p>Error type: {item.missClass}</p>}
		{item.status === "concluded" && item.solution && <section>
			<h4 className="font-medium">Model solution</h4>
			<MarkdownMathView content={item.solution} />
		</section>}
	</div>;
}

const button = "min-h-11 rounded-lg border px-3 text-sm font-medium hover:bg-muted disabled:opacity-50";
const groups = {
	independent: "Independent", assisted: "With help", corrected: "After correction", open: "Open",
	unsolved: "Unsolved", uncertain: "Uncertain", excluded: "Excluded from assessment",
};

function date(value: string) {
	return Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleDateString() : "Unknown date";
}

function Summary({ summary }: { summary: PracticeReportSummary }) {
	return <section className="min-w-0 space-y-2 rounded-xl border p-3">
		<h3 className="font-semibold">{summary.title}</h3>
		<p>{date(summary.createdAt)} · {summary.total ?? "Unknown"} problems · {summary.difficulty || "Unknown difficulty"}</p>
		<dl className="grid gap-x-4 gap-y-1 tabular-nums sm:grid-cols-2">
			{(Object.keys(groups) as (keyof typeof groups)[]).map(group =>
				<div key={group} className="flex justify-between gap-2"><dt>{groups[group]}</dt><dd>{summary.counts[group] ?? "Unknown"}</dd></div>)}
		</dl>
		<p className="text-muted-foreground">Time span including breaks: {duration(summary.spanMs)}</p>
	</section>;
}

interface PracticeReportDialogProps {
	navigate: (href: string) => void;
	chatId: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onResume: (key: string, lastMessageId?: string) => Promise<void>;
}

export function PracticeReportDialog(props: PracticeReportDialogProps) {
	return props.open ? <OpenReport key={props.chatId} {...props} /> : null;
}

function OpenReport({ chatId, onOpenChange, onResume, navigate }: PracticeReportDialogProps) {
	const [includeNote, setIncludeNote] = useState(false);
	const [printUrl, setPrintUrl] = useState("");
	useEffect(() => () => { if (printUrl) URL.revokeObjectURL(printUrl); }, [printUrl]);
	const client = useMemo(() => practiceReportClient(chatId), [chatId]);
	const [view, setView] = useState<PracticeReportView>();
	const [choices, setChoices] = useState<PracticeComparisonOption[]>();
	const [draft, setDraft] = useState<string>();
	const [error, setError] = useState("");
	const [pending, setPending] = useState(false);
	const items = useRef<HTMLDivElement>(null);
	const report = view?.report;
	const compareId = view?.comparison?.chatId;
	const dirty = draft !== undefined && draft !== view?.review.note;
	const note = draft ?? view?.review.note ?? "";
	const version = { revision: view?.revision ?? "", compareId };

	useEffect(() => {
		let live = true;
		client.load().then(data => { if (live) setView(data); })
			.catch(e => { if (live) setError(e.message); });
		return () => { live = false; };
	}, [client]);

	async function run(action: () => Promise<void>) {
		if (pending) return;
		setPending(true);
		setError("");
		try { await action(); }
		catch (e) { setError(e instanceof Error ? e.message : "Could not complete the request."); }
		finally { setPending(false); }
	}

	function canLeave() {
		return !dirty || window.confirm("Discard your unsaved personal note?");
	}

	function followUp(key: string, mode: "retry" | "practice") {
		if (!canLeave()) return;
		void run(async () => navigate(await client.followUp(version, key, mode)));
	}

	async function exportReport() {
		setPrintUrl("");
		const blob = await client.exportReport(version, includeNote);
		const url = URL.createObjectURL(blob);
		if (blob.type === "text/html") {
			setPrintUrl(url);
			window.open(url, "_blank", "noopener,noreferrer");
			return;
		}
		const link = document.createElement("a");
		link.href = url;
		link.download = "practice-report.pdf";
		document.body.appendChild(link);
		link.click();
		link.remove();
		setTimeout(() => URL.revokeObjectURL(url), 10_000);
	}

	function close() {
		if (!canLeave()) return "blocked";
		onOpenChange(false);
		return "closed";
	}

	function save(changes: Partial<PracticeReportView["review"]>) {
		void run(async () => {
			setView(await client.save(version, changes));
			if (changes.note !== undefined) setDraft(undefined);
		});
	}

	function jump(key: string) {
		const item = report?.items.find(i => i.key === key);
		const details = items.current?.querySelector<HTMLDetailsElement>('[data-testid="report-item-' + item?.index + '"]');
		if (!details) return;
		details.open = true;
		const target = details.querySelector<HTMLElement>('[data-testid="report-answer"]');
		target?.focus();
		target?.scrollIntoView?.({ block: "start" });
	}

	const saved = report?.items.filter(item => view?.review.markedKeys.includes(item.key)) ?? [];
	const next = report?.next;
	const suggested = report?.items.find(i => i.key === next?.key);
	return <HostDialog open aria-label="Review session" onClose={close}
		backdropProps={{ className: "fixed inset-0 flex items-center justify-center bg-background/80 p-2 sm:p-5" }}
		frame={<div data-testid="practice-report" className="max-h-[94dvh] w-full min-w-0 max-w-3xl overflow-y-auto rounded-2xl border bg-card text-sm text-card-foreground shadow-xl [overflow-wrap:anywhere]" />}>
		<header className="sticky top-0 z-10 border-b bg-card px-4 py-2">
			<div className="flex items-center justify-between gap-2">
				<h2 className="font-title text-xl">Review session</h2>
				<button className={button} data-testid="report-close" onClick={close}>Close</button>
			</div>
			{error && <div role="alert" className="flex flex-wrap items-center gap-2 text-destructive">
				{error}
				<button className={button} disabled={pending} data-testid="report-reload"
					onClick={() => void run(async () => { setView(await client.load(compareId)); })}>Reload report</button>
			</div>}
		</header>
		{!view && !error && <p role="status" className="p-4">Loading report…</p>}
		{view && report && <div className="space-y-4 p-4">
			<div className={view.comparison ? "grid gap-3 md:grid-cols-2" : ""}>
				<Summary summary={report} />
				{view.comparison && <div className="min-w-0" data-testid="report-comparison"><Summary summary={view.comparison} /></div>}
			</div>
			{!choices ? <button className={button} disabled={pending} data-testid="report-compare"
				onClick={() => void run(async () => setChoices(await client.choices()))}>Compare</button>
				: choices.length ? <select aria-label="Compare with an earlier session" data-testid="report-choices" className={button + " w-full bg-card"}
					disabled={pending} value={compareId ?? ""} onChange={event => {
						const id = event.target.value;
						void run(async () => setView(await client.load(id, dirty ? view.review.note : undefined)));
					}}>
					<option value="">Choose an earlier session</option>
					{choices.map(c => <option key={c.chatId} value={c.chatId}>{date(c.createdAt)} · {c.title} · {c.difficulty || "Unknown difficulty"}</option>)}
				</select> : <p>No earlier practice sessions with the same subject and topic were found. Both fields must be set.</p>}
			<section className="space-y-2">
				<p><strong>Strengths</strong> · {report.strengths.join(", ") || "No confirmed strengths yet"}</p>
				<p><strong>Recurring difficulties</strong> · {report.difficulties.map(d => d.missClass + " (" + d.count + ")").join(", ") || "None recorded"}</p>
				{report.priorityKey && <button className={button} data-testid="report-priority" onClick={() => jump(report.priorityKey!)}>Review priority mistake</button>}
				{next && suggested && <div>
					<button className={button} onClick={() => jump(next.key)}>Next step · {({ resume: "Resume", retry: "Retry", practice: "Practice the skill from" })[next.action]} problem {suggested.index}</button>
					<span className="ml-2">Suggested time · {next.minutes} min</span>
				</div>}
			</section>
			{!!saved.length && <section data-testid="report-saved"><h3 className="font-semibold">Saved for later</h3>
				<div className="flex flex-wrap gap-2">{saved.map(i => <button key={i.key} className={button} onClick={() => jump(i.key)}>Problem {i.index}</button>)}</div>
			</section>}
			<div ref={items} className="divide-y border-y">
				{report.items.map(item => {
					const marked = view.review.markedKeys.includes(item.key);
					return <details key={item.key} data-testid={"report-item-" + item.index}>
						<summary className="min-h-11 cursor-pointer py-3 font-medium">Problem {item.index} · {item.group === "open" ? item.status : groups[item.group]}</summary>
						<ReportHistory item={item} />
						<div className="flex flex-wrap gap-2 py-3">
							<button className={button} disabled={pending} data-testid="report-mark" aria-pressed={marked}
								onClick={() => save({ markedKeys: marked ? view.review.markedKeys.filter(k => k !== item.key) : [...view.review.markedKeys, item.key] })}>
								{marked ? "Remove from saved" : "Save for later"}
							</button>
							{(item.canRetry ?? true) && <button className={button} disabled={pending} data-testid="report-retry"
								onClick={() => followUp(item.key, "retry")}>Retry this problem</button>}
							{item.canPractice && <button className={button} disabled={pending} data-testid="report-practice"
								onClick={() => followUp(item.key, "practice")}>Practice this skill</button>}
							{(item.canResume ?? item.status !== "concluded") && <button className={button} disabled={pending} data-testid="report-resume"
								onClick={() => canLeave() && void run(async () => { await onResume(item.key, view.lastMessageId); onOpenChange(false); })}>
								{item.status === "parked" ? "Resume parked problem" : "Resume problem"}
							</button>}
						</div>
					</details>;
				})}
			</div>
			<section className="space-y-2">
				<label className="block font-medium">Personal note
					<textarea data-testid="report-note" disabled={pending} value={note} onChange={e => setDraft(e.target.value)}
						className="mt-1 block min-h-24 w-full rounded-lg border bg-background p-3 font-normal" />
				</label>
				{dirty && view.review.note && <p className="whitespace-pre-wrap text-muted-foreground">Saved note · {view.review.note}</p>}
				<p className="text-muted-foreground">Private to this session. Not shared with the tutor.</p>
				<div className="flex flex-wrap gap-2">
					<button className={button} disabled={pending || !dirty} data-testid="report-save" onClick={() => save({ note })}>Save note</button>
					<button className={button} disabled={pending || !view.review.note} data-testid="report-delete" onClick={() => save({ note: "" })}>Delete note</button>
				</div>
			</section>
			<section className="flex flex-wrap items-center gap-3">
				<label className="flex min-h-11 items-center gap-2">
					<input type="checkbox" data-testid="report-include-note" checked={includeNote} disabled={pending}
						onChange={event => setIncludeNote(event.target.checked)} />
					Include saved personal note
				</label>
				<button className={button} data-testid="report-pdf" disabled={pending}
					onClick={() => void run(exportReport)}>Download PDF</button>
				{printUrl && <p>PDF unavailable. <a className="underline" data-testid="report-print" href={printUrl}
					target="_blank" rel="noopener noreferrer">Open printable A4 view</a> and choose Print → Save as PDF.</p>}
			</section>
		</div>}
	</HostDialog>;
}
