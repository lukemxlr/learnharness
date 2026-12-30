"use client";
/**
 * Thin settings primitives (settings-app wave): the control kit the
 * settings dialog needs. Sections → groups → rows; everything SSRs clean
 * (render tests pin the sections' markup).
 *
 * The dependency graying (owner, 2026-09-20) follows the graph viewer's
 * render-panel convention: the WHOLE row dims (opacity-40, label and
 * control together) and the control itself locks — the row owns the dim.
 */

import { useEffect, useId, useLayoutEffect, useRef, useState, type ComponentPropsWithRef, type ReactNode } from "react";
import { RotateCcwIcon, StarIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { MenuShell } from "@/components/menu-shell";
import { useOptionalInteractionLayers } from "@/components/interaction-layers";
import { registerThinSelectTrigger } from "@/components/thin-select-keys";
import { useSettingsDiscovery } from "./discovery-context.tsx";

/** A section block: readable heading + content. */
export function SettingsSection({
	title,
	hint,
	children,
	testid,
}: {
	title: string;
	/** One quiet line under the header — only where it earns its place. */
	hint?: string;
	children: React.ReactNode;
	testid?: string;
}) {
	return (
		<section data-testid={testid} className="px-6 max-sm:px-4 py-5 max-md:pt-4 font-sans">
			<h2 className="hidden md:block font-title text-xl tracking-tight text-foreground">{title}</h2>
			{hint && <p className="mt-1 text-xs text-muted-foreground">{hint}</p>}
			<div className="mt-4 max-md:mt-0 flex flex-col gap-3">{children}</div>
		</section>
	);
}

/** A labeled sub-group inside a section (owner, 2026-09-20: clear
 *  separation — Models / Tools / Prompts read as three blocks). */
export function SettingsGroup({
	label,
	children,
	testid,
}: {
	label: string;
	children: React.ReactNode;
	testid?: string;
}) {
	return (
		<div data-testid={testid} className="mt-5 border-t border-border/60 pt-4 first:mt-0 first:border-t-0 first:pt-0">
			<p className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">{label}</p>
			<div className="flex flex-col gap-2.5">{children}</div>
		</div>
	);
}

/** One label + one control. Label left (with optional muted hint), control
 *  right — the settings row shape. */
export function SettingsRow({
	label,
	hint,
	children,
	testid,
	dimmed,
	settingId,
	reset,
}: {
	label: ReactNode;
	hint?: ReactNode;
	children: React.ReactNode;
	testid?: string;
	/** Dependency graying, graph-view style: the whole row dims when the
	 *  control is inert (parent off, no file yet, …). */
	dimmed?: boolean;
	/** Optional catalog target id (C01) enabling favorite pinning & jump highlight. */
	settingId?: string;
	/** Optional single-setting reset to factory default (C01). */
	reset?: {
		active: boolean;
		defaultLabel?: string;
		onReset: () => void | Promise<void>;
	};
}) {
	const discovery = useSettingsDiscovery();
	const highlighted = Boolean(
		discovery?.highlightedTarget &&
			((settingId && discovery.highlightedTarget === settingId) ||
				(testid && discovery.highlightedTarget === testid)),
	);
	const isFavorite = Boolean(settingId && discovery?.favorites.has(settingId));
	const resetLabel = reset?.defaultLabel ? `Reset to default (${reset.defaultLabel})` : "Reset to default";
	return (
		<div
			data-testid={testid}
			data-setting-id={settingId}
			data-setting-highlighted={highlighted ? "true" : undefined}
			className={cn(
				"flex flex-wrap sm:flex-nowrap items-center justify-between gap-x-4 gap-y-2 py-1 transition-colors",
				dimmed && "opacity-40",
				highlighted && "rounded-lg bg-accent/55 ring-2 ring-primary/50 px-2 -mx-2",
			)}
		>
			<span className="min-w-0">
				{discovery && settingId ? (
					<span className="flex items-center gap-1.5 font-prose text-(length:--lh-prose-size)">
						<span className="min-w-0">{label}</span>
						<button
							type="button"
							data-testid={`setting-fav-${settingId}`}
							aria-pressed={isFavorite}
							aria-label={isFavorite ? "Remove from favorites" : "Add to favorites"}
							title={isFavorite ? "Remove from favorites" : "Pin to favorites"}
							onClick={() => discovery.toggleFavorite(settingId)}
							className={cn(
								"inline-flex size-6 [@media(pointer:coarse)]:size-11 shrink-0 items-center justify-center rounded-md transition-colors hover:bg-accent",
								isFavorite ? "text-warning" : "text-muted-foreground/45 hover:text-foreground",
							)}
						>
							<StarIcon aria-hidden="true" className={cn("size-3.5", isFavorite && "fill-current")} />
						</button>
					</span>
				) : (
					<span className="block font-prose text-(length:--lh-prose-size)">{label}</span>
				)}
				{hint && <span className="block text-xs text-muted-foreground leading-relaxed">{hint}</span>}
			</span>
			{reset ? (
				<div className="flex shrink-0 items-center gap-1.5">
					{reset.active && (
						<button
							type="button"
							data-testid={`setting-reset-${settingId ?? testid ?? "row"}`}
							title={resetLabel}
							aria-label={resetLabel}
							onClick={() => void reset.onReset()}
							className="inline-flex h-7 [@media(pointer:coarse)]:min-h-11 items-center gap-1 rounded-md border border-border/70 px-2 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
						>
							<RotateCcwIcon aria-hidden="true" className="size-3" />
							<span>Reset</span>
						</button>
					)}
					{children}
				</div>
			) : (
				children
			)}
		</div>
	);
}

/** The existing Agent/Appearance collapsed-menu look, shared with dictation.
 * `unavailable` preserves callers that gate clicks without native disabling;
 * `disabled` retains native button semantics where the caller requires them. */
export function SettingsMenuTrigger({
	value, unavailable, disabled, className, ...props
}: Omit<ComponentPropsWithRef<"button">, "value" | "children"> & {
	value: string;
	unavailable?: boolean;
}) {
	return <button
		type="button"
		{...props}
		disabled={disabled}
		className={cn(
			"flex h-7 [@media(pointer:coarse)]:min-h-11 max-md:min-h-11 items-center gap-1 rounded-sm border border-border bg-background px-1.5 font-ui text-xs text-foreground transition-colors",
			disabled || unavailable ? "cursor-not-allowed" : "hover:border-muted-foreground/50",
			className,
		)}
	>
		<span className="min-w-0 flex-1 truncate">{value}</span>
		<span aria-hidden className="text-muted-foreground">▾</span>
	</button>;
}

export function SettingsSegmentedControl<T extends string>({ label, options, value, disabled, testidPrefix, onChange }: {
	label: string;
	options: readonly { value: T; label: string; disabled?: boolean }[];
	value: T;
	disabled?: boolean;
	testidPrefix?: string;
	onChange: (value: T) => void;
}) {
	return <div role="radiogroup" aria-label={label} className="inline-flex flex-wrap rounded-lg border border-border/60 bg-muted/30 p-0.5">
		{options.map(option => {
			const isSelected = option.value === value;
			return <button
				key={option.value}
				type="button"
				role="radio"
				aria-checked={isSelected}
				data-testid={testidPrefix ? `${testidPrefix}-${option.value}` : undefined}
				data-option-value={option.value}
				disabled={disabled || option.disabled}
				onClick={() => onChange(option.value)}
				className={cn("h-8 [@media(pointer:coarse)]:min-h-11 max-md:min-h-10 rounded-md px-3 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-40 disabled:cursor-not-allowed",
					isSelected ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}
			>
				{option.label}
			</button>;
		})}
	</div>;
}

/** The on/off switch — a 44×44 touch-target button in the switch role wrapping a crisp pill track. */
export function Toggle({
	checked,
	disabled,
	muted,
	onChange,
	label,
	discIcon,
	title,
}: {
	checked: boolean;
	disabled?: boolean;
	/** Mutes the ON color (e.g. when a feature is toggled on in config but still needs an API key). */
	muted?: boolean;
	onChange: (next: boolean) => void;
	/** Accessible name for the switch role. */
	label: string;
	/** Optional icon disc (owner round, 2026-10-07): the figure cards' invert
	 *  toggle renders the half-filled contrast circle AS the disc — the icon
	 *  carries the meaning; plain toggles keep the plain disc. */
	discIcon?: ReactNode;
	/** Optional native tooltip on the switch. */
	title?: string;
}) {
	return (
		<button
			type="button"
			role="switch"
			aria-checked={checked}
			aria-label={label}
			{...(title ? { title } : {})}
			disabled={disabled}
			data-testid={`toggle-${label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
			onClick={() => onChange(!checked)}
			className={cn(
				"inline-flex min-h-11 min-w-11 -my-2 -mr-1 shrink-0 items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
				disabled && "cursor-not-allowed opacity-60",
			)}
		>
			<span
				aria-hidden="true"
				className={cn(
					"relative block h-5 w-9 rounded-full border transition-colors",
					checked
						? muted
							? "border-border bg-muted-foreground/35"
							: "border-[#22c55e]/70 bg-[#22c55e]/85"
						: "border-border bg-muted",
				)}
			>
				{discIcon ? (
					<span
						className={cn(
							"absolute left-0 top-0.5 flex size-3.5 items-center justify-center rounded-full transition-transform",
							checked ? "translate-x-4.5 text-white" : "translate-x-0.5 text-muted-foreground",
						)}
					>
						{discIcon}
					</span>
				) : (
					<span
						className={cn(
							"absolute left-0 top-0.5 size-3.5 rounded-full shadow-xs transition-transform",
							checked ? "translate-x-4.5 bg-white" : "translate-x-0.5 bg-muted-foreground",
						)}
					/>
				)}
			</span>
		</button>
	);
}

/** Controlled dropdown in the app's settings-menu chrome, not an OS select. */
export function ThinSelect<T extends string>({ value, options, onChange, ariaLabel, id, testid, disabled, className }: {
	value: T;
	options: readonly { value: T; label: string; disabled?: boolean }[];
	onChange: (next: T) => void;
	ariaLabel: string;
	id?: string;
	testid?: string;
	disabled?: boolean;
	className?: string;
}) {
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	const returnFocusOnClose = useRef(false);
	const menuId = useId();
	const controller = useOptionalInteractionLayers();
	const shown = open && !disabled;
	const current = options.find(option => option.value === value) ?? options.find(option => !option.disabled);
	useLayoutEffect(() => {
		const trigger = triggerRef.current;
		if (trigger) return registerThinSelectTrigger(trigger);
	}, []);
	useLayoutEffect(() => {
		if (shown || !returnFocusOnClose.current) return;
		returnFocusOnClose.current = false;
		// Wait until the popup no longer covers its trigger.
		const trigger = triggerRef.current;
		if (trigger && controller?.isElementEligible(trigger)) trigger.focus();
	}, [shown, controller]);
	useEffect(() => { if (disabled) setOpen(false); }, [disabled]);
	useEffect(() => {
		if (!shown || !controller) return;
		const dismiss = (event: PointerEvent) => {
			const popup = controller.getTopLayer(), target = event.target;
			if (popup?.kind !== "popup" || popup.anchorRef?.current !== triggerRef.current || !controller.isElementEligible(popup.rootRef.current)) return;
			if (target instanceof Element && !triggerRef.current?.contains(target) && !popup.rootRef.current?.contains(target)) setOpen(false);
		};
		document.addEventListener("pointerdown", dismiss);
		return () => document.removeEventListener("pointerdown", dismiss);
	}, [shown, controller]);
	const closeForTab = () => { returnFocusOnClose.current = true; setOpen(false); };
	return <>
		<SettingsMenuTrigger ref={triggerRef} id={id} value={current?.label ?? ""} aria-label={ariaLabel}
			aria-haspopup="menu" aria-expanded={shown} aria-controls={shown ? menuId : undefined}
			data-thin-select="" data-testid={testid} disabled={disabled} className={cn("min-w-0", className)}
			onClick={() => {
				if (controller?.getTopLayer()?.anchorRef?.current === triggerRef.current && shown) setOpen(false);
				else if (controller?.isElementEligible(triggerRef.current)) setOpen(true);
			}}
			onKeyDown={event => {
				if (event.nativeEvent.isComposing || event.keyCode === 229 || event.altKey || event.ctrlKey || event.metaKey) return;
				if (shown && event.key === "Tab" && controller?.getTopLayer()?.anchorRef?.current === triggerRef.current) {
					event.preventDefault(); event.stopPropagation(); closeForTab();
					return;
				}
				if (shown || event.defaultPrevented || event.shiftKey) return;
				if ((event.key === "ArrowDown" || event.key === "ArrowUp") && controller?.isElementEligible(triggerRef.current)) {
					event.preventDefault(); setOpen(true);
				}
			}} />
		{shown && <MenuShell anchorRef={triggerRef} menuId={menuId} menuLabel={ariaLabel} testid={testid ? `${testid}-menu` : "thin-select-menu"} preferredSide="down" fitViewport
			menuClass="flex w-64 max-w-[calc(100vw-1rem)] flex-col gap-0.5 rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
			onTab={closeForTab}
			onClose={reason => { setOpen(false); if (reason === "escape") triggerRef.current?.focus(); return "closed"; }}>
			{options.map(option => <button type="button" key={option.value} value={option.value} role="menuitemradio" aria-checked={option === current} disabled={option.disabled}
				className={cn("flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-card-foreground disabled:cursor-not-allowed disabled:opacity-40", option === current && "bg-muted/60")}
				onClick={event => {
					if (option.disabled || !controller?.isElementEligible(event.currentTarget)) return;
					setOpen(false); triggerRef.current?.focus();
					if (option !== current) onChange(option.value);
				}}>
				<span>{option.label}</span>{option === current && <span aria-hidden>✓</span>}
			</button>)}
		</MenuShell>}
	</>;
}

/** Shared graph/settings range control; the label and value stay paired. */
export function SettingsSlider({ label, min, max, step, value, display, onChange, disabled, showLabel = true }: {
	label: string;
	min?: number;
	max?: number;
	step?: number;
	value: number;
	display?: string;
	/** SettingsRow supplies the visible label when false. */
	showLabel?: boolean;
	onChange: (value: number) => void;
	disabled?: boolean;
}) {
	return <label className={`flex flex-col gap-1${disabled ? " opacity-40" : ""}`}>
		<span className="flex items-center justify-between text-[11px] text-muted-foreground">
			{showLabel && label}<span className="tabular-nums">{display ?? value}</span>
		</span>
		<input type="range" aria-label={label} min={min} max={max} step={step} value={value} disabled={disabled}
			onChange={(e) => onChange(Number(e.target.value))} className="h-1.5 w-full accent-primary" />
	</label>;
}

/** Internal acknowledgement: false retains a rejected/unsaved draft. */
export type SettingsCommitResult = boolean | Promise<boolean>;

/** A thin hex/text input committing on blur + Enter (settings pace, not
 *  typing pace — every commit is a section PUT). */
export function CommitInput({
	value,
	placeholder,
	onCommit,
	ariaLabel,
	testid,
	type = "text",
	disabled,
	min,
	max,
	step,
	cancelOnEscape = false,
}: {
	/** "" = unset (the factory default). Mirrors the STORED record —
	 *  after a clamped/normalized commit this flows back and the field
	 *  snaps to the stored truth (owner repro: a negative size kept
	 *  displaying "-5" while 12 was stored). */
	value: string;
	placeholder?: string;
	onCommit: (next: string) => SettingsCommitResult;
	ariaLabel: string;
	testid?: string;
	type?: "text" | "number";
	disabled?: boolean;
	min?: number;
	max?: number;
	step?: number;
	cancelOnEscape?: boolean;
}) {
	// Keep the native editing buffer: number inputs can display an incomplete
	// token while exposing value="" and badInput=true. Writing a controlled
	// value back on blur/render would erase text we cannot reconstruct.
	const [initialValue] = useState(value);
	const [, renderAcknowledgement] = useState(0);
	const input = useRef<HTMLInputElement>(null);
	const dirty = useRef(false);
	const cancelling = useRef(false);
	const revision = useRef(0);
	const latestCommit = useRef(0);
	const pending = useRef(new Set<number>());
	useLayoutEffect(() => {
		if (!dirty.current && input.current && input.current.value !== value) {
			input.current.value = value;
		}
	});

	const commit = async (element: HTMLInputElement) => {
		if (cancelling.current) {
			cancelling.current = false;
			return;
		}
		if (disabled || !dirty.current || element.validity?.badInput) return;
		const version = revision.current;
		if (pending.current.has(version)) return;
		const next = element.value.trim();
		if (next === value && pending.current.size === 0) {
			dirty.current = false;
			renderAcknowledgement((n) => n + 1);
			return;
		}
		const ticket = ++latestCommit.current;
		pending.current.add(version);
		try {
			const accepted = await onCommit(next);
			if (accepted && input.current === element && revision.current === version && latestCommit.current === ticket) {
				dirty.current = false;
				// Reconcile even when normalization accepted the old canonical value.
				renderAcknowledgement((n) => n + 1);
			}
		} catch {
			// Domain adapters own error presentation; a rejected save keeps text.
		} finally {
			pending.current.delete(version);
		}
	};
	return (
		<input
			ref={input}
			type={type}
			defaultValue={initialValue}
			placeholder={placeholder}
			aria-label={ariaLabel}
			data-testid={testid}
			disabled={disabled}
			min={min}
			max={max}
			step={step}
			onInput={() => {
				cancelling.current = false;
				dirty.current = true;
				revision.current++;
			}}
			onBlur={(e) => { void commit(e.currentTarget); }}
			onKeyDown={(e) => {
				if (e.key === "Enter") e.currentTarget.blur();
				if (e.key === "Escape") {
					e.preventDefault();
					e.stopPropagation();
					if (cancelOnEscape) {
						cancelling.current = true;
						dirty.current = false;
						revision.current++;
						if (!e.currentTarget.validity?.badInput) {
							e.currentTarget.value = value;
						}
					}
					e.currentTarget.blur();
				}
			}}
			className="h-7 max-lg:h-11 [@media(pointer:coarse)]:h-11 w-40 max-w-full rounded-sm border border-border bg-background px-2 font-ui text-xs max-lg:text-[16px] text-foreground outline-none placeholder:text-muted-foreground/60"
		/>
	);
}