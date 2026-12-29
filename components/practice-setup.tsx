"use client";

import { useState } from "react";
import { patchSharedGeneral, useOnboardingSettings } from "./onboarding/onboarding-guide";
import { defaultPractice, formats, levels, needsMaterial, parsePracticeConfig, sources, type PracticeConfig } from "@/src/core";

export function usePracticeSetup() {
	const { general, loaded } = useOnboardingSettings();
	const [choice, change] = useState<PracticeConfig>();
	return { value: choice ?? general.practiceDefaults ?? defaultPractice, change, loaded, saved: general.practiceDefaults };
}

const control = "mt-1 block min-h-11 w-full rounded-lg border bg-background px-2 text-sm text-foreground";

export function PracticeSetup({ setup }: { setup?: ReturnType<typeof usePracticeSetup> }) {
	const [saving, setSaving] = useState(false);
	const [attempted, setAttempted] = useState(false);
	const value = setup?.value ?? defaultPractice;
	const { count, difficulty, source, minutes, formats: selected, viewMode = "single" } = value;
	const update = (patch: Partial<PracticeConfig>) => {
		setAttempted(false);
		setup?.change({ ...value, ...patch });
	};
	const valid = count > 0 && Number.isSafeInteger(count) && (minutes === undefined || minutes > 0 && Number.isSafeInteger(minutes));
	const summary = [String(count || "–") + (count === 1 ? " problem" : " problems"), difficulty, source,
		...(viewMode === "worksheet" ? ["Worksheet"] : []),
		...(minutes ? [minutes + " min"] : []), ...(selected.length ? [selected.length + (selected.length === 1 ? " type" : " types")] : [])].join(" · ");
	return <details className="pointer-events-auto mx-auto w-full max-w-[46rem] px-4 text-sm">
		<summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 text-muted-foreground">
			<span>{summary}</span><span className="font-medium text-foreground">Customize</span>
		</summary>
		<div className="max-h-[min(42dvh,26rem)] space-y-3 overflow-y-auto overscroll-contain rounded-xl border bg-card p-3">
			<div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
				<label>Problems<input type="number" min="1" className={control} value={count || ""} onChange={e => update({ count: Number(e.target.value) })} /></label>
				<label>Minutes<input type="number" min="1" className={control} placeholder="No limit" value={minutes ?? ""} onChange={e => update({ minutes: e.target.value ? Number(e.target.value) : undefined })} /></label>
				<label>Difficulty<select className={control} value={difficulty} onChange={e => update({ difficulty: e.target.value as PracticeConfig["difficulty"] })}>
					{["Adaptive", ...levels].map(l => <option key={l}>{l}</option>)}</select></label>
				<label>Source<select className={control} value={source} onChange={e => update({ source: e.target.value as PracticeConfig["source"] })}>
					{sources.map(s => <option key={s}>{s}</option>)}</select></label>
				<label>View<select data-testid="practice-setup-view-mode" className={control} value={viewMode} onChange={e => update({ viewMode: e.target.value as "single" | "worksheet" })}>
					<option value="single">Single</option>
					<option value="worksheet">Worksheet</option>
				</select></label>
			</div>
			{needsMaterial(value) && <p>Select the original material in the library above.</p>}
			<fieldset><legend className="font-medium">Problem types</legend>
				<p className="text-muted-foreground">Leave empty for a mix tailored to your topic.</p>
				<div className="mt-1 flex flex-wrap gap-x-1">{formats.map(f => <button key={f} type="button" aria-pressed={selected.includes(f)}
					className="min-h-11 rounded-lg px-2 hover:bg-muted aria-pressed:bg-foreground aria-pressed:text-background"
					onClick={() => update({ formats: selected.includes(f) ? selected.filter(x => x !== f) : [...selected, f] })}>{f}</button>)}</div>
			</fieldset>
			{!valid && <p role="alert">Use positive whole numbers for problems and minutes.</p>}
			<button type="button" className="min-h-11 rounded-lg border px-3 disabled:opacity-60" disabled={!valid || saving || !setup?.loaded}
				onClick={async () => {
					setSaving(true);
					await patchSharedGeneral(current => ({ ...current, practiceDefaults: parsePracticeConfig(value) }));
					setSaving(false);
					setAttempted(true);
				}}>Save as default</button>
			{attempted && <span role="status" className="ml-2">{JSON.stringify(setup?.saved) === JSON.stringify(parsePracticeConfig(value)) ? "Saved" : "Could not save"}</span>}
		</div>
	</details>;
}
