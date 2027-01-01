"use client";

import { useState } from "react";
import { goalSourceRules, type GoalSourceEvidence as Evidence, type SourceRule, type GoalWithReadiness, type LearningGoal } from "@/src/core";
import { libraryRequest } from "@/components/library/library-picker";

const { classifications, evidenceGroups, roles } = goalSourceRules;

type Source = { id: string; name: string; kind: "attachment" | "library_file" };
function original(source: Source, item?: Evidence) {
	const id = encodeURIComponent(source.id);
	const url = source.kind === "attachment" ? "/api/attachments/" + id : "/api/library/" + id + "/content" +
		(item?.versionHash ? "?version=" + item.versionHash : "");
	return <a className="underline break-all" target="_blank" rel="noopener noreferrer"
		href={url + (item?.page ? "#page=" + item.page : "")}>{source.name.replace(/^library:\/\//, "")}{item?.page ? " · S. " + item.page : ""}</a>;
}

export function GoalSourceRules({ goal, onUpdated }: { goal: LearningGoal; onUpdated: (next: GoalWithReadiness) => void }) {
	const [sources, setSources] = useState<Source[] | null>(null);
	const [rules, setRules] = useState<SourceRule[]>([]);
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const url = "/api/goals/" + encodeURIComponent(goal.id);
	async function request(save: boolean) {
		setBusy(true);
		setError("");
		try {
			if (save) {
				onUpdated(await libraryRequest<GoalWithReadiness>(url, {
					method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sourceRules: rules }),
				}));
				setSources(null);
			} else {
				const data = await libraryRequest<{ sources: Source[]; rules: SourceRule[] }>(url + "/sources");
				setSources(data.sources);
				setRules(data.rules.filter(rule => data.sources.some(s => s.id === rule.id)));
			}
		} catch (e) {
			setError(e instanceof Error ? e.message : "Quellen nicht verfügbar.");
		} finally { setBusy(false); }
	}
	if (!goal.materials.length && !goal.libraryRefs?.length) return null;
	if (!sources) return <div className="px-4 py-2 text-sm">
		<button type="button" className="underline" disabled={busy} onClick={() => request(false)}>Quellen gewichten</button>
		{error && <p role="alert">{error}</p>}
	</div>;
	const conflicts = evidenceGroups(rules).filter(g => g.conflict);
	function edit(rule: SourceRule, change: Partial<SourceRule>) {
		const next = rules.map(r => r === rule ? { ...r, ...change } : r);
		const before = new Map(evidenceGroups(rules).map(g => [g.key, g.signature]));
		const reset = new Set(evidenceGroups(next).filter(g => g.signature !== before.get(g.key))
			.flatMap(g => g.entries.map(e => e.item)));
		setRules(next.map(r => ({ ...r, evidence: r.evidence.map(e =>
			reset.has(e) ? { ...e, chosen: false, confirmed: false } : e) })));
	}
	return <fieldset disabled={busy} className="max-h-[55vh] shrink-0 overflow-y-auto border-b p-4 text-sm space-y-3">
		<legend className="font-semibold">Quellen für {goal.title}</legend>
		<p>Priorität 1 ist am höchsten. Bei Schreibweisen gilt die höhere Priorität. Belege zum selben Thema unter demselben Namen eintragen.</p>
		{!sources.length && <p>Keine lesbaren Quellen verfügbar.</p>}
		{sources.map(source => {
			const rule = rules.find(r => r.id === source.id);
			return <div key={source.id} className="border-t pt-2 space-y-2">
				{original(source)}
				{!rule ? <button type="button" className="ml-3 underline" onClick={() => setRules([...rules, {
					id: source.id, role: "scope", priority: 1, binding: false, evidence: [],
				}])}>Regel hinzufügen</button> : <>
					<div className="flex flex-wrap gap-3 items-center">
						<label>Rolle <select value={rule.role} onChange={e => edit(rule, { role: e.target.value as SourceRule["role"] })}>
							{Object.entries(roles).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
						</select></label>
						<label>Priorität <input className="w-16 border rounded" type="number" min={1} max={99} value={rule.priority || ""}
							onChange={e => edit(rule, { priority: Number(e.target.value) })} /></label>
						<label><input type="checkbox" checked={rule.binding} onChange={e => edit(rule, { binding: e.target.checked })} /> Verbindlich</label>
						<button type="button" onClick={() => setRules(rules.filter(r => r !== rule))}>Regel entfernen</button>
					</div>
					{rule.evidence.map((item, index) => {
						const update = (patch: Partial<Evidence>) => edit(rule, { evidence: rule.evidence.map(e =>
							e === item ? { ...item, ...patch, chosen: false, versionHash: undefined } : e) });
						return <div key={index} className="flex flex-wrap gap-2 items-center">
							<input className="border rounded p-1" aria-label="Thema" placeholder="Thema" value={item.topic} onChange={e => update({ topic: e.target.value })} />
							<select aria-label="Einstufung" value={item.kind} onChange={e => update({ kind: e.target.value as Evidence["kind"] })}>
								{Object.entries(classifications).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
							</select>
							<input className="w-24 border rounded p-1" type="number" min={1} aria-label="PDF-Seite" placeholder="PDF-Seite" value={item.page ?? ""}
								onChange={e => update({ page: e.target.value ? Number(e.target.value) : undefined })} />
							<textarea className="flex-1 min-w-40 border rounded p-1" aria-label="Originalauszug" placeholder="Wörtlicher Auszug" value={item.quote} onChange={e => update({ quote: e.target.value })} />
							<button type="button" onClick={() => edit(rule, { evidence: rule.evidence.filter(e => e !== item) })}>Beleg entfernen</button>
						</div>;
					})}
					<button type="button" className="underline" onClick={() => edit(rule, { evidence: [...rule.evidence, { topic: "", kind: "included", quote: "" }] })}>Beleg hinzufügen</button>
				</>}
			</div>;
		})}
		{conflicts.map(({ entries }, i) => <div key={i} className="rounded border p-3 space-y-2">
			<strong>Widerspruch bei {entries[0]!.item.topic}</strong>
			<p>Deine Wahl bestimmt den Stoff oder das Verfahren für Planung, Unterricht, Übungen und Klausuren.</p>
			{entries.map(({ rule, item }, index) => {
				const source = sources.find(s => s.id === rule.id)!;
				return <div key={index}>
					{original(source, item)} · {classifications[item.kind]}
					<blockquote className="whitespace-pre-wrap break-words">{item.quote}</blockquote>
					<button type="button" aria-pressed={!!item.chosen} className="underline aria-pressed:font-bold" onClick={() =>
						setRules(rules.map(r => ({ ...r, evidence: r.evidence.map(e =>
							entries.some(entry => entry.item === e) ? { ...e, chosen: e === item, confirmed: e === item } : e) })))}>
						{source.name.split("/").pop()}{item.chosen ? " gewählt" : " wählen"}
					</button>
				</div>;
			})}
		</div>)}
		{error && <p role="alert">{error}</p>}
		<div className="flex gap-4">
			<button type="button" className="font-semibold disabled:opacity-50" disabled={conflicts.some(g => g.entries.filter(e => e.item.chosen).length !== 1)} onClick={() => request(true)}>Übernehmen</button>
			<button type="button" onClick={() => { setSources(null); setError(""); }}>Verwerfen</button>
		</div>
	</fieldset>;
}
