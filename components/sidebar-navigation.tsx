"use client";

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import { ArrowDownIcon, ArrowUpIcon, BookOpenCheckIcon, FolderOpenIcon, GraduationCapIcon, LayoutDashboardIcon, LayoutGridIcon, PinIcon, PinOffIcon, PlusIcon, Share2Icon, UserRoundIcon, XIcon } from "lucide-react";
import { HostDialog } from "./host-dialog";
import { focusKeyboardVisible } from "./focus-visible";
import { placedPluginActions, PluginSidebarNavItem } from "./plugin-chrome";
import { usePlugins } from "./plugins";
import { useSettingsDialog } from "./settings/settings-dialog";
import { DEFAULT_PINS, movePin, readPins, visiblePins } from "./sidebar-pins";
import { cn } from "@/lib/utils";

const PINS_KEY = "lh:sidebar-pins:v1";
const placement = { placement: "sidebar", surface: "sidebar" } as const;
const destinations = [
	{ id: "goals", href: "/exams", label: "Study Plans", testid: "nav-exams", icon: GraduationCapIcon, title: "Study plans, roadmaps, and practice exams" },
	{ id: "library", href: "/library", label: "Study Library", testid: "nav-study-library", icon: FolderOpenIcon, title: "Books, folders & study files" },
	{ id: "progress", href: "/progress", label: "Progress", testid: "nav-learning-profile", icon: BookOpenCheckIcon, title: "Mastery, weak spots & due reviews" },
	{ id: "profile", href: "/profile", label: "Learning Profile", testid: "nav-personal-profile", icon: UserRoundIcon, title: "Voluntary background, goals, subjects & study preferences" },
	{ id: "graph", href: "/graph", label: "Knowledge Graph", testid: "nav-knowledge-graph", icon: Share2Icon, title: "Visual concept map built from your notes and lessons" },
];
const today = { id: "today", href: "/dashboard", label: "Today", testid: "nav-dashboard", icon: LayoutDashboardIcon, title: "Today's study recommendations and active goals" };
const row = "flex min-h-11 min-w-0 w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition-colors text-muted-foreground hover:bg-accent/60 hover:text-foreground";
const control = "inline-flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-accent disabled:opacity-30 focus-visible:outline-2 focus-visible:outline-ring";

function focusControl(element: HTMLElement | null) {
	if (focusKeyboardVisible(element, true)) element?.scrollIntoView({ block: "nearest" });
}

// The app suppresses native Tab, and the drawer defers to the active modal.
function cycleAreas(event: KeyboardEvent<HTMLDivElement>) {
	if (event.key !== "Tab" || event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing) return;
	event.preventDefault();
	event.stopPropagation();
	const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>("button:enabled, a[href]"));
	const index = items.findIndex(item => item === document.activeElement);
	const next = index < 0 ? (event.shiftKey ? items.length - 1 : 0) : (index + (event.shiftKey ? -1 : 1) + items.length) % items.length;
	focusControl(items[next] ?? null);
}

export function SidebarNavigation({ pathname, onNavigate }: { pathname: string | null; onNavigate: (href?: string) => void }) {
	const [pins, setPins] = useState(DEFAULT_PINS);
	const [editing, setEditing] = useState(false);
	const frame = useRef<HTMLDivElement>(null);
	const refocus = useRef<{ id: string; action: string } | null>(null);
	useLayoutEffect(() => {
		const pending = refocus.current;
		refocus.current = null;
		if (!pending) return;
		// Pinning moves a row between sections, and a move can disable its own arrow.
		const row = frame.current?.querySelector(`[data-area="${CSS.escape(pending.id)}"]`);
		if (row) focusControl(row.querySelector<HTMLElement>(`[data-adjust="${pending.action}"]:enabled`) ?? row.querySelector('[data-adjust="pin"]'));
	}, [pins]);
	const { snapshot } = usePlugins();
	const { open: openSettings } = useSettingsDialog();
	useEffect(() => {
		try { setPins(readPins(window.localStorage?.getItem(PINS_KEY) ?? null)); } catch { /* Storage unavailable. */ }
		const sync = (event: StorageEvent) => {
			if (event.key === PINS_KEY || event.key === null) setPins(readPins(event.newValue));
		};
		window.addEventListener("storage", sync);
		return () => window.removeEventListener("storage", sync);
	}, []);
	function save(next: string[]) {
		setPins(next);
		try { window.localStorage.setItem(PINS_KEY, JSON.stringify(next)); } catch { /* Keep this window usable. */ }
	}
	function navigate(href?: string) {
		setEditing(false);
		onNavigate(href);
	}
	function link(item: typeof today, inDialog: boolean) {
		const active = pathname === item.href || (item.id === "today" && pathname === "/") ||
			(item.id === "goals" && pathname?.startsWith("/exams/")) || (item.id === "progress" && (pathname === "/activity" || pathname === "/memory" || pathname?.startsWith("/progress/")));
		return <Link href={item.href} data-testid={inDialog ? undefined : item.testid} aria-current={active ? "page" : undefined}
			title={item.title} onClick={() => navigate(item.href)}
			className={cn(row, active && "bg-accent font-semibold text-foreground")}>
			<item.icon className="size-[18px] shrink-0" />
			<span className="min-w-0 flex-1 truncate leading-tight">{item.label}</span>
		</Link>;
	}
	const areas = new Map<string, { label: string; render: (inDialog: boolean) => ReactNode }>();
	for (const item of destinations) areas.set(item.id, { label: item.label, render: dialog => link(item, dialog) });
	const cards = snapshot.plugins.find(({ info }) => info.origin === "core" && info.id === "flashcards");
	if (cards && !cards.info.enabled) {
		areas.set("flashcards", { label: "Flashcards", render: () =>
			<button type="button" className={row} onClick={() => { navigate(); openSettings("core-plugins"); }}>
				<PlusIcon className="size-4" />Set up Flashcards
			</button> });
	}
	for (const item of placedPluginActions(snapshot.plugins, placement)) {
		const key = cards && item.key === "flashcards/open-sidebar" ? "flashcards" : "plugin:" + item.key;
		areas.set(key, { label: item.action.name, render: () => <PluginSidebarNavItem item={item} onRun={() => navigate()} /> });
	}
	const available = [...areas.keys()];
	const shown = visiblePins(pins, available);
	const others = available.filter(id => !pins.includes(id));
	function preference(id: string) {
		const area = areas.get(id)!;
		const index = shown.indexOf(id);
		const pinned = index >= 0;
		const label = (pinned ? "Unpin " : "Pin ") + area.label;
		function adjust(action: "up" | "down" | "pin", keyboard: boolean) {
			if (keyboard) refocus.current = { id, action };
			if (action === "pin") save(pinned ? pins.filter(key => key !== id) : [...pins, id]);
			else save(movePin(pins, available, id, action === "up" ? -1 : 1));
		}
		return <div key={id} data-area={id} className="flex items-center border-b border-border/50 py-1">
			<div className="min-w-0 flex-1">{area.render(true)}</div>
			{pinned && <>
				<button type="button" className={control} disabled={index === 0} aria-label={`Move ${area.label} up`}
					data-adjust="up" onClick={e => adjust("up", e.detail === 0)}><ArrowUpIcon className="size-4" /></button>
				<button type="button" className={control} disabled={index === shown.length - 1} aria-label={`Move ${area.label} down`}
					data-adjust="down" onClick={e => adjust("down", e.detail === 0)}><ArrowDownIcon className="size-4" /></button>
			</>}
			<button type="button" className={control} title={label} aria-label={label}
				data-adjust="pin" onClick={e => adjust("pin", e.detail === 0)}>
				{pinned ? <PinOffIcon className="size-4" /> : <PinIcon className="size-4" />}
			</button>
		</div>;
	}
	return <>
		<nav aria-label="Learning workspace" className="flex flex-col gap-0.5 px-3 pb-3">
			{link(today, false)}
			{shown.map(id => <div key={id} data-area={id}>{areas.get(id)!.render(false)}</div>)}
			<button type="button" className={row} aria-haspopup="dialog" data-testid="nav-all-areas" onClick={() => setEditing(true)}>
				<LayoutGridIcon className="size-[18px]" />All areas
			</button>
		</nav>
		<HostDialog open={editing} onClose={() => setEditing(false)} aria-label="All areas"
			backdropProps={{ className: "fixed inset-0 grid place-items-center bg-black/45 p-2" }}
			frame={<div ref={frame} onKeyDown={cycleAreas} className="flex max-h-[90dvh] w-full max-w-lg flex-col rounded-2xl border border-border bg-background text-foreground shadow-xl" />}>
			<div className="flex items-center justify-between px-4 pt-3">
				<h2 className="font-title text-xl">All areas</h2>
				<button type="button" className={control} aria-label="Close all areas" onClick={() => setEditing(false)}><XIcon className="size-5" /></button>
			</div>
			<div className="overflow-y-auto px-3 pb-3">
				<p className="px-2 pb-2 text-sm">Pin and reorder shortcuts for this browser.</p>
				{shown.length > 0 && <h3 className="px-2 py-2 text-xs font-semibold">Pinned</h3>}
				{shown.map(preference)}
				{others.length > 0 && <h3 className="px-2 pt-5 pb-2 text-xs font-semibold">More areas and plugins</h3>}
				{others.map(preference)}
			</div>
			<button type="button" className="min-h-11 rounded-b-2xl border-t border-border text-sm font-medium hover:bg-accent" onClick={() => save(DEFAULT_PINS)}>Restore defaults</button>
		</HostDialog>
	</>;
}
