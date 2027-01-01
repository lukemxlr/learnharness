"use client";

import { useEffect, useRef, useState } from "react";
import { lessonStyles as styles, type LessonStyle as Style, type Lesson } from "@/src/core";
import { loadPersonalProfileClient } from "./profile/profile-store";

type View = Lesson & {
	subject?: string;
	suggestion: number | null;
	review: { covered: string[]; independent: string[]; open: string[]; next: string };
};

export function StyleSelect({ label, value, disabled, onChange, inherit }: {
	label: string; value?: Style; disabled?: boolean; onChange: (style: Style) => void; inherit?: boolean;
}) {
	return <label className="inline-flex items-center gap-2">{label}
		<select className="rounded border bg-card p-1" disabled={disabled} value={value ?? ""}
			onChange={event => onChange(event.target.value as Style)}>
			{inherit && <option value="">Use general</option>}
			{Object.entries(styles).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
		</select>
	</label>;
}

export function LessonControls({ chatId, disabled, onPrompt, onNotes, cardEditor }: {
	chatId: string; disabled: boolean; onPrompt: (text: string) => void; onNotes?: () => void; cardEditor?: React.ReactNode;
}) {
	const [view, setView] = useState<View>();
	const [savedDefault, setSavedDefault] = useState("");
	const [error, setError] = useState(false);
	const [busy, setBusy] = useState(false);
	const [now, setNow] = useState(Date.now);
	const duration = useRef<HTMLInputElement>(null);
	const panel = useRef<HTMLDetailsElement>(null);
	const sequence = useRef(0);

	async function update(change?: Record<string, unknown>) {
		const token = ++sequence.current;
		if (change) setBusy(true);
		try {
			const res = await fetch("/api/chats/" + encodeURIComponent(chatId) + "/lesson", change ? {
				method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(change),
			} : undefined);
			if (!res.ok) throw new Error();
			const data = await res.json();
			if (token === sequence.current) {
				setView(data);
				setSavedDefault(change?.save ? "Default saved for new lessons." : "");
				setNow(Date.now());
				setError(false);
			}
			if (change?.save) void loadPersonalProfileClient(true);
		} catch {
			if (token === sequence.current) setError(true);
		} finally {
			if (token === sequence.current) setBusy(false);
		}
	}
	useEffect(() => {
		void update();
		return () => { sequence.current++; };
	}, [chatId]);
	useEffect(() => {
		if (!view?.until) return;
		const timer = setInterval(() => setNow(Date.now()), 10000);
		return () => clearInterval(timer);
	}, [view?.until]);

	const left = view?.until ? Math.max(0, Math.ceil((view.until - now) / 60000)) : null;
	const ask = (label: string, text: string) => <button type="button" disabled={disabled || busy}
		onClick={() => { onPrompt(text); if (panel.current) panel.current.open = false; }}>{label}</button>;
	const extend = <button type="button" disabled={busy} onClick={() => update({ extend: 5 })}>+5 min</button>;
	const summary = ask("Summarise", "Summarise what we covered, what I demonstrated independently and what remains open.");
	const example = ask("One more example", "Show me one more example before the review.");

	return <div className="text-xs [&_button]:rounded [&_button]:border [&_button]:px-2 [&_button]:py-1 [&_button:disabled]:opacity-50">
		{error && <p role="alert">Could not update lesson. <button type="button" onClick={() => update()}>Reload</button></p>}
		{view && <div className="flex flex-wrap items-center gap-2 border-b px-3 py-1">
			<StyleSelect label="Style" value={view.style} disabled={busy} onChange={style => update({ style })} />
			{left !== null && !view.hidden && <span>{left} min left</span>}
			{left !== null && left <= 5 && !view.hidden && <>{summary}{example}{extend}</>}
			<details ref={panel} className="group min-w-0 open:w-full" onToggle={e => {
				if (e.currentTarget.open && !busy) void update();
			}}>
				<summary className="cursor-pointer py-1">Time &amp; review</summary>
				<fieldset disabled={busy} className="max-h-[35dvh] space-y-3 overflow-y-auto py-2">
					<p>Style applies to this lesson. Only the selected teaching method goes to the tutor.</p>
					<div className="flex flex-wrap gap-2">
						{view.subject && <button type="button" onClick={() => update({ save: "subject" })}>Set as default for {view.subject}</button>}
						<button type="button" onClick={() => update({ save: "general" })}>Set as general default</button>
						<span role="status">{savedDefault}</span>
					</div>
					<div className="flex flex-wrap items-center gap-2">
						<input ref={duration} aria-label="Minutes from now" type="number" onInput={e => e.currentTarget.setCustomValidity("")} min={1} max={1440} placeholder="Minutes" className="w-24 rounded border p-1" />
						<button type="button" onClick={() => {
							const input = duration.current;
							if (!input) return;
							input.setCustomValidity(input.value ? "" : "Enter minutes.");
							if (input.reportValidity()) void update({ minutes: Number(input.value) });
						}}>Set from now</button>
						{view.suggestion && view.suggestion > 0 ? <button type="button" onClick={() => update({ minutes: view.suggestion })}>
							Use {view.suggestion} min left today</button> : null}
						{left !== null && <>{extend}
							<button type="button" onClick={() => update({ minutes: null })}>Remove limit</button>
							<button type="button" onClick={() => update({ hidden: !view.hidden })}>{view.hidden ? "Show" : "Hide"} time</button>
						</>}
					</div>
					<p>Time is a guide. Your lesson stays open.</p>
					<dl className="space-y-1 break-words">
						<dt className="font-medium">Covered</dt><dd>{view.review.covered.join(" · ") || "Nothing recorded yet"}</dd>
						<dt className="font-medium">Solved independently</dt><dd>{view.review.independent.join(" · ") || "No independent proof yet"}</dd>
						<dt className="font-medium">Still open</dt><dd>{view.review.open.join(" · ") || "No open tasks recorded"}</dd>
						<dt className="font-medium">Next step</dt><dd>{view.review.next}</dd>
						{left !== null && !view.hidden && <dd>{left} min left in this lesson</dd>}
						{view.suggestion && view.suggestion > 0 ? <dd>{view.suggestion} min left today</dd> : null}
					</dl>
					{view.saved && <p>Saved for later · {view.saved}</p>}
					<div className="flex flex-wrap items-center gap-2">
						<button type="button" onClick={() => update({ remember: !view.saved })}>{view.saved ? "Remove reminder" : "Save next step"}</button>
						{onNotes && <button type="button" onClick={onNotes}>Open Notes</button>}
						<label>Confidence (self-rating) <select className="bg-card" value={view.confidence ?? ""}
							onChange={e => update({ confidence: e.target.value ? Number(e.target.value) : null })}>
							<option value="">Optional</option>
							{[0, 25, 50, 75, 100].map(n => <option key={n} value={n}>{n}%</option>)}
						</select></label>
					</div>
					<p>{disabled ? "Finish the current task before adding a prompt." : "Add a prompt to your draft, then edit and send when ready."}</p>
					<div className="flex flex-wrap gap-2">
						{summary}{example}
						{ask("Ask for a time estimate", "Recommend how many minutes to spend on this next step and explain why based on my progress: " + view.review.next)}
						{ask("Quick check", "Give me one short optional knowledge check without revealing the answer.")}
						{ask("Practise", "Give me one practice task on the next open topic, without the solution.")}
						{ask("Suggest cards", "Draft editable flashcards for this lesson for my review. Do not save them.")}
						{cardEditor}
					</div>
				</fieldset>
			</details>
		</div>}
	</div>;
}
