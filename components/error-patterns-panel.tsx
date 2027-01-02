"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { ObservationStatus, RecurringErrorPattern } from "@/src/core";
import { EvidenceLink } from "./evidence-link";

export interface TutorPatternItem {
	id: string;
	statement: string;
	falsificationCondition: string;
	subject?: string;
	topic?: string;
	status: ObservationStatus;
	userConfirmed?: boolean;
	updatedAt: string;
	examples: Array<{ id: string; label: string }>;
}

const INPUT_CLASS =
	"min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground focus-visible:ring-2 focus-visible:ring-ring";

export function ErrorPatternsPanel({
	initialPatterns,
	initialTutorPatterns,
}: {
	initialPatterns: RecurringErrorPattern[];
	initialTutorPatterns: TutorPatternItem[];
}) {
	const [patterns, setPatterns] = useState<RecurringErrorPattern[]>(initialPatterns);
	const [tutorPatterns, setTutorPatterns] = useState<TutorPatternItem[]>(initialTutorPatterns);
	useEffect(() => {
		setPatterns(initialPatterns);
	}, [initialPatterns]);
	useEffect(() => {
		setTutorPatterns(initialTutorPatterns);
	}, [initialTutorPatterns]);
	const [editingKey, setEditingKey] = useState<string>("");
	const [editLabel, setEditLabel] = useState<string>("");
	const [editNote, setEditNote] = useState<string>("");
	const [editingTutorId, setEditingTutorId] = useState<string>("");
	const [editTutorStatement, setEditTutorStatement] = useState<string>("");
	const [busyId, setBusyId] = useState<string>("");
	const [error, setError] = useState<string>("");

	const activePatterns = patterns.filter((p) => p.status !== "dismissed");
	const dismissedPatterns = patterns.filter((p) => p.status === "dismissed");

	async function savePatternDecision(
		pattern: RecurringErrorPattern,
		status: "confirmed" | "dismissed",
		label = pattern.label,
		note = pattern.note ?? "",
	) {
		setBusyId(pattern.id);
		setError("");
		try {
			const res = await fetch("/api/progress/error-patterns", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					causeKey: pattern.causeKey,
					status,
					label: label.trim() || pattern.label,
					...(note.trim() ? { note: note.trim() } : {}),
				}),
			});
			const data = (await res.json().catch(() => ({}))) as {
				id?: string;
				label?: string;
				note?: string;
				status?: "confirmed" | "dismissed";
				updatedAt?: string;
				error?: string;
			};
			if (!res.ok) throw new Error(data.error || "Could not update pattern.");
			setPatterns((prev) =>
				prev.map((item) =>
					item.causeKey === pattern.causeKey
						? {
								...item,
								id: data.id ?? item.id,
								status: data.status ?? status,
								label: data.label ?? label,
								note: data.note,
								updatedAt: data.updatedAt,
							}
						: item,
				),
			);
			setEditingKey("");
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not update pattern.");
		} finally {
			setBusyId("");
		}
	}

	async function updateTutorPattern(item: TutorPatternItem, action: "confirm" | "dismiss", statement?: string) {
		setBusyId(item.id);
		setError("");
		try {
			const res = await fetch("/api/learner/memory", {
				method: "PATCH",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(
					action === "confirm"
						? {
								kind: "observation",
								id: item.id,
								confirm: true,
								...(statement && statement.trim() ? { statement: statement.trim() } : {}),
							}
						: { kind: "observation", id: item.id, archive: true },
				),
			});
			const data = (await res.json().catch(() => ({}))) as { error?: string };
			if (!res.ok) throw new Error(data.error || "Could not update tutor pattern.");
			if (action === "dismiss") {
				setTutorPatterns((prev) => prev.filter((t) => t.id !== item.id));
			} else {
				setTutorPatterns((prev) =>
					prev.map((t) =>
						t.id === item.id
							? {
									...t,
									status: "confirmed",
									userConfirmed: true,
									statement: statement?.trim() || t.statement,
								}
							: t,
					),
				);
			}
			setEditingTutorId("");
		} catch (err) {
			setError(err instanceof Error ? err.message : "Could not update tutor pattern.");
		} finally {
			setBusyId("");
		}
	}

	return (
		<section className="space-y-4" data-testid="recurring-error-patterns">
			<div className="flex flex-wrap items-baseline justify-between gap-2">
				<div>
					<h2 className="text-xl font-semibold">Recurring error patterns</h2>
					<p className="text-sm text-muted-foreground">
						Causes appearing across multiple tasks or subjects start as unconfirmed hypotheses. Confirm, adjust, or dismiss
						them — dismissing never changes any profile preference.
					</p>
				</div>
				<Link href="/profile#strategies" className="inline-flex min-h-11 items-center text-sm underline underline-offset-4">
					Manage learning strategies
				</Link>
			</div>

			{error && (
				<p role="alert" className="text-sm text-destructive">
					{error}
				</p>
			)}

			{activePatterns.length === 0 && tutorPatterns.length === 0 && (
				<p className="text-sm text-muted-foreground">
					No recurring patterns detected yet. Once a cause appears in at least two error notes or attempts, it will show up
					here with its examples.
				</p>
			)}

			{activePatterns.map((pattern) => {
				const isEditing = editingKey === pattern.causeKey;
				const busy = busyId === pattern.id;
				return (
					<article
						key={pattern.id}
						data-testid={`recurring-pattern-${pattern.id}`}
						className="space-y-2.5 rounded-xl border border-border bg-card/60 p-4"
					>
						<div className="flex flex-wrap items-center justify-between gap-2">
							<p className="text-xs font-medium text-muted-foreground">
								<span data-testid={`pattern-status-${pattern.status}`}>
									{pattern.status === "confirmed" ? "Confirmed pattern" : "Unconfirmed hypothesis"}
								</span>
								{" · "}
								{pattern.examples.length} examples
								{pattern.subjects.length > 0 ? ` · ${pattern.subjects.join(", ")}` : ""}
							</p>
						</div>
						<h3 className="font-semibold">{pattern.label}</h3>
						{pattern.note && <p className="text-sm text-muted-foreground">{pattern.note}</p>}

						<ul className="space-y-1 text-sm">
							{pattern.examples.map((ex) => (
								<li key={`${ex.kind}-${ex.id}`}>
									{ex.evidenceId ? (
										<EvidenceLink id={ex.evidenceId}>
											{ex.at.slice(0, 10)}
											{ex.subject ? ` · ${ex.subject}` : ""}
											{ex.topic ? ` / ${ex.topic}` : ""} · {ex.label}
										</EvidenceLink>
									) : ex.noteId ? (
										<a
											href={"#error-note-" + encodeURIComponent(ex.noteId)}
											className="inline-flex min-h-11 items-center gap-2 underline underline-offset-4"
										>
											{ex.at.slice(0, 10)} · Note: {ex.label}
										</a>
									) : (
										<span className="inline-flex min-h-8 items-center text-muted-foreground">
											{ex.at.slice(0, 10)} · Note: {ex.label}
										</span>
									)}
								</li>
							))}
						</ul>

						{isEditing ? (
							<div className="space-y-2 rounded-lg border border-border/80 bg-background/60 p-3">
								<label className="block text-xs font-medium">
									Pattern name
									<input
										type="text"
										maxLength={160}
										className={`mt-1 ${INPUT_CLASS}`}
										value={editLabel}
										onChange={(e) => setEditLabel(e.target.value)}
									/>
								</label>
								<label className="block text-xs font-medium">
									Your note (optional)
									<textarea
										maxLength={1000}
										className={`mt-1 ${INPUT_CLASS}`}
										value={editNote}
										onChange={(e) => setEditNote(e.target.value)}
										placeholder="What triggers this mistake and what helps catch it?"
									/>
								</label>
								<div className="flex flex-wrap gap-3">
									<button
										type="button"
										disabled={busy || !editLabel.trim()}
										className="min-h-11 rounded-lg bg-primary px-4 text-sm text-primary-foreground"
										onClick={() => void savePatternDecision(pattern, "confirmed", editLabel, editNote)}
									>
										Save &amp; confirm
									</button>
									<button
										type="button"
										disabled={busy}
										className="min-h-11 text-sm underline"
										onClick={() => setEditingKey("")}
									>
										Cancel
									</button>
								</div>
							</div>
						) : (
							<div className="flex flex-wrap gap-4 [&>button]:min-h-11 [&>button]:text-sm [&>button]:underline">
								{pattern.status !== "confirmed" && (
									<button
										type="button"
										disabled={busy}
										onClick={() => void savePatternDecision(pattern, "confirmed")}
									>
										Confirm pattern
									</button>
								)}
								<button
									type="button"
									disabled={busy}
									onClick={() => {
										setEditingKey(pattern.causeKey);
										setEditLabel(pattern.label);
										setEditNote(pattern.note ?? "");
									}}
								>
									{pattern.status === "confirmed" ? "Edit pattern" : "Adjust & confirm"}
								</button>
								<button
									type="button"
									disabled={busy}
									onClick={() => void savePatternDecision(pattern, "dismissed")}
								>
									Dismiss
								</button>
								{pattern.status === "confirmed" && (
									<Link href="/profile#strategies" className="inline-flex min-h-11 items-center text-sm underline">
										Add strategy in Profile
									</Link>
								)}
							</div>
						)}
					</article>
				);
			})}

			{tutorPatterns.map((obs) => {
				const confirmed = Boolean(obs.userConfirmed && obs.status === "confirmed");
				const isEditing = editingTutorId === obs.id;
				const busy = busyId === obs.id;
				return (
					<article
						key={obs.id}
						data-testid={`tutor-pattern-${obs.id}`}
						className="space-y-2.5 rounded-xl border border-border bg-card/60 p-4"
					>
						<p className="text-xs font-medium text-muted-foreground">
							{confirmed ? "Confirmed tutor pattern" : "Tutor hypothesis · Unconfirmed"}
							{obs.subject ? ` · ${obs.subject}` : " · Cross-subject / General"}
							{obs.topic ? ` / ${obs.topic}` : ""}
						</p>
						<p className="text-sm font-medium">{obs.statement}</p>
						<p className="text-xs text-muted-foreground">Reconsider if {obs.falsificationCondition}</p>

						{obs.examples.length > 0 && (
							<ul className="space-y-1 text-sm">
								{obs.examples.map((ex) => (
									<li key={ex.id}>
										<EvidenceLink id={ex.id}>{ex.label}</EvidenceLink>
									</li>
								))}
							</ul>
						)}

						{isEditing ? (
							<div className="space-y-2 rounded-lg border border-border/80 bg-background/60 p-3">
								<label className="block text-xs font-medium">
									Edit pattern statement
									<textarea
										maxLength={1000}
										className={`mt-1 ${INPUT_CLASS}`}
										value={editTutorStatement}
										onChange={(e) => setEditTutorStatement(e.target.value)}
									/>
								</label>
								<div className="flex flex-wrap gap-3">
									<button
										type="button"
										disabled={busy || !editTutorStatement.trim()}
										className="min-h-11 rounded-lg bg-primary px-4 text-sm text-primary-foreground"
										onClick={() => void updateTutorPattern(obs, "confirm", editTutorStatement)}
									>
										Save &amp; confirm
									</button>
									<button
										type="button"
										disabled={busy}
										className="min-h-11 text-sm underline"
										onClick={() => setEditingTutorId("")}
									>
										Cancel
									</button>
								</div>
							</div>
						) : (
							<div className="flex flex-wrap gap-4 [&>button]:min-h-11 [&>button]:text-sm [&>button]:underline">
								{!confirmed && (
									<button
										type="button"
										disabled={busy}
										onClick={() => void updateTutorPattern(obs, "confirm")}
									>
										Confirm pattern
									</button>
								)}
								<button
									type="button"
									disabled={busy}
									onClick={() => {
										setEditingTutorId(obs.id);
										setEditTutorStatement(obs.statement);
									}}
								>
									{confirmed ? "Edit" : "Adjust & confirm"}
								</button>
								<button
									type="button"
									disabled={busy}
									onClick={() => void updateTutorPattern(obs, "dismiss")}
								>
									Dismiss
								</button>
							</div>
						)}
					</article>
				);
			})}

			{dismissedPatterns.length > 0 && (
				<details className="rounded-xl border border-border/70 px-4 py-2 text-sm">
					<summary className="min-h-11 cursor-pointer py-2 text-muted-foreground">
						Dismissed patterns ({dismissedPatterns.length})
					</summary>
					<div className="space-y-3 pb-3">
						{dismissedPatterns.map((pattern) => (
							<div key={pattern.id} className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
								<div>
									<p className="font-medium">{pattern.label}</p>
									<p className="text-xs text-muted-foreground">{pattern.examples.length} examples</p>
								</div>
								<button
									type="button"
									disabled={busyId === pattern.id}
									className="min-h-11 text-xs underline"
									onClick={() => void savePatternDecision(pattern, "confirmed")}
								>
									Confirm instead
								</button>
							</div>
						))}
					</div>
				</details>
			)}
		</section>
	);
}
