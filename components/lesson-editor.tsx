"use client";

import Link from "next/link";
import { useState } from "react";
import { lessonOrder, type LessonAction, type PlanTree } from "@/src/core";

export type LessonEditor = {
	tree: PlanTree;
	chatId?: string;
	busy: boolean;
	error: string;
	apply: (action: LessonAction) => Promise<boolean>;
};

const button = "min-h-11 rounded-lg border px-3 text-sm hover:bg-accent disabled:opacity-40";

function Sequence({ tree }: { tree: PlanTree }) {
	const byId = new Map(tree.nodes.map(n => [n.id, n]));
	return <ol className="list-decimal space-y-1 pl-5 text-sm">
		{lessonOrder(tree).map(id => {
			const prerequisites = tree.edges.filter(e => e.to === id).map(e => byId.get(e.from)?.title);
			return <li key={id}>{byId.get(id)?.title}
				{tree.skipped?.includes(id) && " (skipped)"}
				{prerequisites.length > 0 && <span className="block text-xs text-muted-foreground">Builds on {prerequisites.join(", ")}</span>}
			</li>;
		})}
	</ol>;
}

export function LessonEditorHeader({ editor, editing, toggle }: {
	editor: LessonEditor; editing: boolean; toggle: () => void;
}) {
	const { tree, apply, busy, error } = editor;
	const { version, proposal } = tree;
	const [title, setTitle] = useState("");
	return <div className="mb-3 space-y-3 [overflow-wrap:anywhere]">
		{error && <p role="alert" className="text-sm text-destructive">{error}</p>}
		{proposal && <section className="space-y-3 rounded-xl border bg-card p-4">
			<h3 className="font-medium">Proposed change · {proposal.minutes > 0 ? "+" : ""}{proposal.minutes} min</h3>
			<p className="text-sm">{proposal.reason}</p>
			<div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr))]">
				<div><h4 className="mb-1 font-medium">Current</h4><Sequence tree={tree} /></div>
				<div><h4 className="mb-1 font-medium">Proposed</h4><Sequence tree={{ ...proposal, version, skipped: tree.skipped }} /></div>
			</div>
			{proposal.nodes.filter(n => n.summary && !tree.nodes.some(old => old.id === n.id)).map(n =>
				<p key={n.id} className="text-sm text-muted-foreground">{n.summary}</p>)}
			<div className="flex flex-wrap gap-2">
				<button type="button" className={button + " bg-primary text-primary-foreground hover:bg-primary/90"} disabled={busy}
					onClick={() => void apply({ type: "accept", version })}>Accept change</button>
				<button type="button" className={button} disabled={busy} onClick={() => void apply({ type: "reject", version })}>Keep current plan</button>
			</div>
		</section>}
		<button type="button" className={button} aria-expanded={editing} onClick={toggle}>{editing ? "Done editing" : "Edit plan"}</button>
		{editing && <>
			<p className="text-xs text-muted-foreground">Changes save immediately. Skipping adds no credit and keeps previous answers.
				{proposal && " Editing the plan will dismiss the pending proposal."}</p>
			<form className="flex flex-wrap gap-2" onSubmit={async event => {
				event.preventDefault();
				if (title.trim() && !busy && await apply({ type: "add", title, version })) setTitle("");
			}}>
				<input className="min-h-11 min-w-0 flex-1 rounded-lg border bg-background px-3" aria-label="New section title"
					placeholder="New section title" value={title} disabled={busy} maxLength={160} onChange={event => setTitle(event.target.value)} />
				<button className={button} disabled={busy || !title.trim()}>Add section</button>
			</form>
		</>}
	</div>;
}

export function SectionControls({ editor, index, nodes, editing }: {
	editor: LessonEditor; index: number; nodes: PlanTree["nodes"]; editing: boolean;
}) {
	const { tree, busy, apply } = editor;
	const { id, title } = nodes[index]!;
	const skipped = tree.skipped?.includes(id);
	const missing = tree.edges.filter(e => e.to === id && (tree.skipped?.includes(e.from) ||
		nodes.findIndex(node => node.id === e.from) > index)).map(e => nodes.find(n => n.id === e.from)?.title);
	return <>
		{missing.length > 0 && !skipped && <p className="px-3 pb-2 text-sm text-muted-foreground" role="status">
			Builds on {missing.join(", ")}. Review first or continue in this order.
		</p>}
		{!editing && editor.chatId && <Link className="mx-3 inline-flex min-h-11 items-center text-sm text-primary hover:underline"
			href={{ pathname: "/chat/new", query: {mode:"practice", lesson:editor.chatId, section:id} }}>Practice this section</Link>}
		{editing && <div className="flex flex-wrap gap-2 px-3 pb-3">
			<button className={button} type="button" aria-label={"Move " + title + " up"} disabled={busy || index === 0}
				onClick={() => void apply({ type: "up", id, version: tree.version })}>↑ Up</button>
			<button className={button} type="button" aria-label={"Move " + title + " down"} disabled={busy || index === nodes.length - 1}
				onClick={() => void apply({ type: "down", id, version: tree.version })}>↓ Down</button>
			<button className={button} type="button" aria-label={(skipped ? "Resume " : "Skip ") + title} disabled={busy}
				onClick={() => void apply({ type: skipped ? "resume" : "skip", id, version: tree.version })}>{skipped ? "Resume" : "Skip"}</button>
		</div>}
	</>;
}
