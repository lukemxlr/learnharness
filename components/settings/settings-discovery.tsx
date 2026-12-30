"use client";

import { ArrowRightIcon, ClockIcon, RotateCcwIcon, SearchIcon, SparklesIcon, StarIcon } from "lucide-react";
import type { RecentSettingChange, SettingsSearchHit, SettingsTargetEntry } from "@/src/core";
import { findSettingsTarget } from "@/src/core";
import { cn } from "@/lib/utils";

function formatRelativeChange(timestamp: number): string {
	const diffSec = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
	if (diffSec < 60) return "Just now";
	const diffMin = Math.floor(diffSec / 60);
	if (diffMin < 60) return `${diffMin}m ago`;
	const diffHour = Math.floor(diffMin / 60);
	if (diffHour < 24) return `${diffHour}h ago`;
	const diffDay = Math.floor(diffHour / 24);
	return `${diffDay}d ago`;
}

function TargetRow({
	entry,
	selected = false,
	isFavorite,
	meta,
	onOpen,
	onToggleFavorite,
}: {
	entry: SettingsTargetEntry;
	selected?: boolean;
	isFavorite: boolean;
	meta?: string;
	onOpen: (entry: SettingsTargetEntry) => void;
	onToggleFavorite: (id: string) => void;
}) {
	return (
		<div
			data-testid={`settings-result-${entry.id}`}
			className={cn(
				"group flex items-start gap-2 rounded-xl border px-3 py-2.5 transition-colors",
				selected
					? "border-foreground/40 bg-accent/80"
					: "border-border/60 bg-background/50 hover:border-border hover:bg-accent/40",
			)}
		>
			<button
				type="button"
				onClick={() => onOpen(entry)}
				className="flex min-w-0 flex-1 flex-col gap-0.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-md"
			>
				<span className="flex flex-wrap items-center gap-1.5">
					<span className="text-sm font-medium text-foreground">{entry.label}</span>
					<span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">
						{entry.sectionLabel}
					</span>
					{entry.pluginDisabled && (
						<span className="rounded-md bg-warning/15 px-1.5 py-0.5 text-[11px] font-medium text-warning">
							Plugin disabled
						</span>
					)}
					{entry.advanced && (
						<span className="rounded-md border border-border/70 px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
							Advanced
						</span>
					)}
				</span>
				<span className="text-xs text-muted-foreground leading-relaxed">{entry.description}</span>
				{(entry.defaultSummary || meta) && (
					<span className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground/85">
						{entry.defaultSummary && <span>Default: {entry.defaultSummary}</span>}
						{meta && <span>· {meta}</span>}
					</span>
				)}
			</button>
			<div className="flex shrink-0 items-center gap-1 pt-0.5">
				<button
					type="button"
					data-testid={`settings-result-fav-${entry.id}`}
					aria-pressed={isFavorite}
					aria-label={isFavorite ? `Remove ${entry.label} from favorites` : `Add ${entry.label} to favorites`}
					title={isFavorite ? "Remove from favorites" : "Pin to favorites"}
					onClick={(event) => {
						event.stopPropagation();
						onToggleFavorite(entry.id);
					}}
					className={cn(
						"flex size-8 [@media(pointer:coarse)]:size-11 items-center justify-center rounded-md transition-colors hover:bg-accent",
						isFavorite ? "text-warning" : "text-muted-foreground/60 hover:text-foreground",
					)}
				>
					<StarIcon aria-hidden="true" className={cn("size-3.5", isFavorite && "fill-current")} />
				</button>
				<button
					type="button"
					aria-label={`Open ${entry.label}`}
					onClick={() => onOpen(entry)}
					className="flex size-8 [@media(pointer:coarse)]:size-11 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
				>
					<ArrowRightIcon aria-hidden="true" className="size-3.5" />
				</button>
			</div>
		</div>
	);
}

export function SettingsSearchResults({
	query,
	hits,
	selectedIndex,
	favorites,
	onOpen,
	onToggleFavorite,
	onClear,
}: {
	query: string;
	hits: readonly SettingsSearchHit[];
	selectedIndex: number;
	favorites: ReadonlySet<string>;
	onOpen: (entry: SettingsTargetEntry) => void;
	onToggleFavorite: (id: string) => void;
	onClear: () => void;
}) {
	return (
		<section
			data-testid="settings-search-results"
			aria-label="Settings search results"
			className="px-6 max-sm:px-4 py-5 font-sans"
		>
			<div className="mb-3 flex items-center justify-between gap-2">
				<p className="text-xs text-muted-foreground">
					{hits.length === 0
						? `No settings matched “${query}”.`
						: `${hits.length} ${hits.length === 1 ? "result" : "results"} — opens the option without changing its value.`}
				</p>
				<button
					type="button"
					onClick={onClear}
					className="inline-flex [@media(pointer:coarse)]:min-h-11 items-center text-xs font-medium text-muted-foreground underline underline-offset-2 hover:text-foreground"
				>
					Clear search
				</button>
			</div>
			{hits.length === 0 ? (
				<div className="rounded-xl border border-border/60 bg-background/40 p-4 text-xs text-muted-foreground space-y-1.5">
					<p className="font-medium text-foreground">Try a keyword or everyday question</p>
					<p>Examples: “Wie ändere ich die tägliche Anzahl neuer Karteikarten?”, “Schriftgröße”, “Exam timer”, “Backup”, or “Keyboard shortcuts”.</p>
				</div>
			) : (
				<div className="flex flex-col gap-2" role="list">
					{hits.map((hit, idx) => (
						<TargetRow
							key={hit.entry.id}
							entry={hit.entry}
							selected={idx === selectedIndex}
							isFavorite={favorites.has(hit.entry.id)}
							onOpen={onOpen}
							onToggleFavorite={onToggleFavorite}
						/>
					))}
				</div>
			)}
		</section>
	);
}

export function SettingsQuickAccessPanel({
	mode,
	catalog,
	favorites,
	recent,
	onOpen,
	onToggleFavorite,
	onClearRecent,
	onClose,
}: {
	mode: "favorites" | "recent";
	catalog: readonly SettingsTargetEntry[];
	favorites: ReadonlySet<string>;
	recent: readonly RecentSettingChange[];
	onOpen: (entry: SettingsTargetEntry) => void;
	onToggleFavorite: (id: string) => void;
	onClearRecent?: () => void;
	onClose: () => void;
}) {
	const favoriteEntries = [...favorites]
		.map((id) => findSettingsTarget(catalog, id))
		.filter((entry): entry is SettingsTargetEntry => Boolean(entry));
	const recentEntries = recent
		.map((item) => {
			const entry = findSettingsTarget(catalog, item.id);
			return entry ? { entry, changedAt: item.changedAt } : null;
		})
		.filter((item): item is { entry: SettingsTargetEntry; changedAt: number } => Boolean(item));
	const popularEntries = catalog.filter((entry) => entry.popular);

	return (
		<section
			data-testid="settings-quick-access"
			data-quick-access-mode={mode}
			aria-label={mode === "favorites" ? "Favorite settings" : "Recently changed settings"}
			className="px-6 max-sm:px-4 py-5 font-sans space-y-5"
		>
			<div className="flex items-center justify-between gap-2">
				<div className="flex items-center gap-2">
					{mode === "favorites" ? (
						<StarIcon aria-hidden="true" className="size-4 text-warning" />
					) : (
						<ClockIcon aria-hidden="true" className="size-4 text-muted-foreground" />
					)}
					<h2 className="font-title text-xl tracking-tight text-foreground">
						{mode === "favorites" ? "Favorite settings" : "Recently changed"}
					</h2>
				</div>
				<div className="flex items-center gap-3">
					{mode === "recent" && recentEntries.length > 0 && onClearRecent && (
						<button
							type="button"
							data-testid="settings-clear-recent"
							onClick={onClearRecent}
							className="inline-flex [@media(pointer:coarse)]:min-h-11 items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
						>
							<RotateCcwIcon aria-hidden="true" className="size-3" />
							<span>Clear list</span>
						</button>
					)}
					<button
						type="button"
						onClick={onClose}
						className="inline-flex [@media(pointer:coarse)]:min-h-11 items-center text-xs font-medium text-muted-foreground underline underline-offset-2 hover:text-foreground"
					>
						Back to section
					</button>
				</div>
			</div>

			{mode === "favorites" ? (
				favoriteEntries.length > 0 ? (
					<div className="flex flex-col gap-2" data-testid="settings-favorites-list">
						{favoriteEntries.map((entry) => (
							<TargetRow
								key={entry.id}
								entry={entry}
								isFavorite={true}
								onOpen={onOpen}
								onToggleFavorite={onToggleFavorite}
							/>
						))}
					</div>
				) : (
					<div className="rounded-xl border border-border/60 bg-background/40 p-4 text-xs text-muted-foreground space-y-1">
						<p className="font-medium text-foreground">No favorite settings pinned yet</p>
						<p>Click the star icon on any setting row or search result to pin it here for quick access.</p>
					</div>
				)
			) : recentEntries.length > 0 ? (
				<div className="flex flex-col gap-2" data-testid="settings-recent-list">
					{recentEntries.map(({ entry, changedAt }) => (
						<TargetRow
							key={entry.id}
							entry={entry}
							isFavorite={favorites.has(entry.id)}
							meta={`Changed ${formatRelativeChange(changedAt)}`}
							onOpen={onOpen}
							onToggleFavorite={onToggleFavorite}
						/>
					))}
				</div>
			) : (
				<div className="rounded-xl border border-border/60 bg-background/40 p-4 text-xs text-muted-foreground space-y-1">
					<p className="font-medium text-foreground">No recent changes recorded yet</p>
					<p>Settings you modify will appear here so you can jump back and adjust or reset them anytime.</p>
				</div>
			)}

			{popularEntries.length > 0 && (
				<div className="border-t border-border/60 pt-4 space-y-2.5">
					<p className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-muted-foreground">
						<SparklesIcon aria-hidden="true" className="size-3.5" />
						<span>Frequently used</span>
					</p>
					<div className="flex flex-col gap-2">
						{popularEntries.map((entry) => (
							<TargetRow
								key={entry.id}
								entry={entry}
								isFavorite={favorites.has(entry.id)}
								onOpen={onOpen}
								onToggleFavorite={onToggleFavorite}
							/>
						))}
					</div>
				</div>
			)}
		</section>
	);
}

export function SettingsSearchBarHint() {
	return <SearchIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />;
}
