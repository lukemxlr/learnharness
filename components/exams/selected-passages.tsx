"use client";

import { useState } from "react";
import type { goalSourceRules } from "@/src/core";
import { libraryRequest } from "@/components/library/library-picker";
import { Button } from "@/components/ui/button";

type Source = { id: string; name: string };

export function SelectedPassages({ goalId }: { goalId: string }) {
	const [sources, setSources] = useState<Source[]>();
	const [ids, setIds] = useState<string[]>([]);
	const [query, setQuery] = useState("");
	const [result, setResult] = useState<goalSourceRules.PassageSearch>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const url = "/api/goals/" + encodeURIComponent(goalId) + "/sources";
	const terms = query.split("\n").map(t => t.trim()).filter(Boolean);
	const overLimit = ids.length > 20 || terms.length > 20 || terms.some(t => t.length > 256);

	async function request(search: boolean) {
		setBusy(true);
		setError("");
		setResult(undefined);
		try {
			if (search) {
				setResult(await libraryRequest<goalSourceRules.PassageSearch>(url, {
					method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids, terms }),
				}));
			} else {
				setIds([]);
				setSources((await libraryRequest<{ sources: Source[] }>(url)).sources);
			}
		} catch (e) {
			setSources(undefined);
			setError(e instanceof Error ? e.message : "Quellen nicht verfügbar.");
		} finally { setBusy(false); }
	}

	return <section className="space-y-3 rounded-xl border p-4 text-sm">
		<Button variant="outline" disabled={busy} aria-expanded={!!sources} onClick={() => {
			if (sources) { setSources(undefined); setResult(undefined); }
			else void request(false);
		}}>Nur eigene Quellen</Button>
		{error && <p role="alert">{error}</p>}
		{sources && <fieldset disabled={busy} className="min-w-0 space-y-3">
			<legend className="font-medium">Wörtliche Fundstellen ohne Tutor oder Websuche</legend>
			<p>Pro Suchbegriff siehst du die erste passende Stelle je gewählter Datei. Ein Treffer ist kein Nachweis für eine Behauptung.</p>
			{!sources.length && <p>Keine lesbaren Quellen verknüpft.</p>}
			{sources.map(s => <label key={s.id} className="flex min-h-11 items-center gap-2 break-all">
				<input type="checkbox" checked={ids.includes(s.id)} onChange={e => {
					setResult(undefined);
					setIds(e.target.checked ? [...ids, s.id] : ids.filter(id => id !== s.id));
				}} />{s.name.replace(/^library:\/\//, "")}
			</label>)}
			<label className="block">Suchbegriffe, einer pro Zeile
				<textarea className="mt-1 block w-full rounded-md border bg-background p-2" value={query} onChange={e => {
					setQuery(e.target.value); setResult(undefined);
				}} />
			</label>
			{overLimit &&
				<p role="alert">Höchstens 20 Dateien und 20 Suchbegriffe mit je 256 Zeichen.</p>}
			<Button disabled={!ids.length || !terms.length || overLimit}
				onClick={() => void request(true)}>Fundstellen suchen</Button>
		</fieldset>}
		<div aria-live="polite" className="space-y-3">
			{busy && <p>Quellen werden geprüft …</p>}
			{result?.unreadable.map(name => <p key={name}>Kein verlässlich lesbarer Originaltext · {name}</p>)}
			{result?.gaps.map(term => <p key={term}>Kein wörtlicher Beleg in der Auswahl für „{term}“.</p>)}
			{result?.hits.map(hit => <figure key={JSON.stringify([hit.sourceId, hit.term])} className="break-words border-l-2 pl-3">
				<figcaption>{hit.term} · <a className="underline" target="_blank" rel="noopener noreferrer" href={hit.href}>{hit.name}</a>
					{hit.cell && " · Zelle " + hit.cell}
					{hit.page ? " · S. " + hit.page : " · ab Zeichen " + (hit.start + 1)}</figcaption>
				<blockquote className="whitespace-pre-wrap">{hit.quote}</blockquote>
			</figure>)}
		</div>
	</section>;
}
