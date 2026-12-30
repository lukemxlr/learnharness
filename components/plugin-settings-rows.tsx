"use client";

import { useLayoutEffect, useRef, useState } from "react";
import type { PluginSettingsRow, PluginSettingsSchema } from "@/src/core";
import { CommitInput, SettingsRow, SettingsSlider, ThinSelect, Toggle } from "@/components/settings/controls";
import { notifyPluginSettingChanged, useSettingsDiscovery } from "@/components/settings/discovery-context";
import { cn } from "@/lib/utils";

const CORE_PLUGIN_DEFAULTS: Readonly<Record<string, { value: string | number | boolean; label: string }>> = {
	"flashcards.newPerDay": { value: 20, label: "20" },
	"flashcards.retention": { value: 90, label: "90%" },
	"flashcards.learningSteps": { value: "1m 10m", label: "1m 10m" },
	"flashcards.relearningSteps": { value: "10m", label: "10m" },
	"flashcards.dayStart": { value: 4, label: "4" },
	"flashcards.chunkBudget": { value: 4000, label: "4000" },
	"drawing-pad.darkInkColor": { value: "#ffffff", label: "#ffffff" },
	"drawing-pad.lightInkColor": { value: "#000000", label: "#000000" },
	"drawing-pad.imageScale": { value: 50, label: "50%" },
};

function SchemaRow({ row, onError }: { row: PluginSettingsRow; onError?: (error: unknown) => void }) {
	const discovery = useSettingsDiscovery();
	const [error, setError] = useState<string>();
	const [pending, setPending] = useState(false);
	const changing = useRef(false);
	const wrapperRef = useRef<HTMLDivElement | null>(null);
	const [domPluginId, setDomPluginId] = useState<string | null>(null);
	useLayoutEffect(() => {
		if (discovery?.activePluginId) return;
		const found =
			wrapperRef.current?.closest<HTMLElement>('[data-testid^="section-plugin-"]')?.getAttribute("data-testid")?.slice("section-plugin-".length) ??
			null;
		if (found) setDomPluginId(found);
	}, [discovery?.activePluginId]);
	const resolvedPluginId = discovery?.activePluginId ?? domPluginId;
	const settingId = resolvedPluginId ? `plugin.${resolvedPluginId}.${row.key}` : undefined;
	const defaultSpec = resolvedPluginId ? CORE_PLUGIN_DEFAULTS[`${resolvedPluginId}.${row.key}`] : undefined;
	const highlighted = Boolean(
		discovery?.highlightedTarget &&
			(discovery.highlightedTarget === row.key || (settingId && discovery.highlightedTarget === settingId)),
	);
	const change = async (value: string | number | boolean): Promise<boolean> => {
		if (changing.current || row.disabled) return false;
		try {
			// The discriminant controls the editor; no coercion outside that editor.
			const validate = row.validate as ((value: typeof row.value) => string | undefined) | undefined;
			const message = validate?.(value);
			if (message) { setError(message); return false; }
			if (typeof value === "number" && (!Number.isFinite(value) ||
				("min" in row && row.min !== undefined && value < row.min) ||
				("max" in row && row.max !== undefined && value > row.max))) {
				setError("Value is outside the allowed range."); return false;
			}
			setError(undefined);
			changing.current = true;
			const result = (row.onChange as (value: typeof row.value) => void | Promise<void>)(value);
			// Disabling a native range mid-gesture cancels its drag. Synchronous
			// controlled acknowledgements need no pending state; async saves do.
			if (result && typeof result.then === "function") {
				setPending(true);
				await result;
			}
			const pluginId =
				resolvedPluginId ??
				wrapperRef.current?.closest<HTMLElement>('[data-testid^="section-plugin-"]')?.getAttribute("data-testid")?.slice("section-plugin-".length) ??
				null;
			if (pluginId) notifyPluginSettingChanged(pluginId, row.key);
			return true;
		} catch (error) {
			setError(error instanceof Error ? error.message : String(error));
			onError?.(error);
			return false;
		} finally { changing.current = false; setPending(false); }
	};
	const disabled = row.disabled || pending;
	const canReset = Boolean(defaultSpec && !disabled && row.value !== defaultSpec.value);
	let control;
	switch (row.type) {
		case "toggle": control = <Toggle label={row.label} checked={row.value} disabled={disabled} onChange={(value) => { void change(value); }} />; break;
		case "dropdown": control = <ThinSelect ariaLabel={row.label} value={row.value} options={row.options.map(({ value, label }) => ({ value, label }))} disabled={disabled} onChange={(value) => { void change(value); }} />; break;
		case "slider": control = <SettingsSlider label={row.label} showLabel={false} value={row.value} min={row.min} max={row.max} step={row.step} disabled={disabled} onChange={(value) => { void change(value); }} />; break;
		case "number": control = <CommitInput ariaLabel={row.label} type="number" value={String(row.value)} min={row.min} max={row.max} step={row.step} disabled={disabled} onCommit={(value) => change(value.trim() ? Number(value) : NaN)} />; break;
		case "text": control = <CommitInput ariaLabel={row.label} value={row.value} disabled={disabled} onCommit={(value) => change(value)} />; break;
	}
	return <div ref={wrapperRef} data-plugin-setting={row.key} data-setting-highlighted={highlighted ? "true" : undefined} className={cn(highlighted && "rounded-lg bg-accent/55 ring-2 ring-primary/50 px-2 -mx-2 transition-colors")}>
		<SettingsRow
			label={row.label}
			hint={row.description}
			dimmed={disabled}
			settingId={settingId}
			reset={defaultSpec ? { active: canReset, defaultLabel: defaultSpec.label, onReset: () => { void change(defaultSpec.value); } } : undefined}
		>{control}</SettingsRow>
		{error && <p role="alert" className="text-xs text-destructive">{error}</p>}
	</div>;
}

/** Shared by imperative ctx.ui mounts and the host's declarative settings pages. */
export function PluginSettingsRows({ schema, onError }: { schema: PluginSettingsSchema; onError?: (error: unknown) => void }) {
	return <div className="flex flex-col gap-2">{schema.rows.map((row) => <SchemaRow key={row.key} row={row} onError={onError} />)}</div>;
}
