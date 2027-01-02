"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
	contextGroups,
	profileFields,
	type PersonalLearningProfile,
	type ProfileOverview,
	type ProfileProposal,
	type TutorContextView,
	type TutorField,
} from "@/src/core";
import { Button } from "@/components/ui/button";
import { EvidenceLink } from "@/components/evidence-link";
import { loadPersonalProfileClient } from "./profile-store";

const endpoint = "/api/learner/tutor-context";
const control = "min-h-11 w-full rounded-lg border bg-background px-3 py-2 text-sm focus-visible:ring-2";
const stamp = (at: string) => new Date(at).toLocaleString();
type Change = (action: Record<string, unknown>) => Promise<void>;

function useContextData<T>(chatId?: string, revision?: string | null) {
	const [view, setView] = useState<T>();
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const sequence = useRef(0);
	const url = chatId ? endpoint + "?chatId=" + encodeURIComponent(chatId) : endpoint;
	const refresh = useCallback(async () => {
		const token = ++sequence.current;
		try {
			const response = await fetch(url, { cache: "no-store" });
			if (!response.ok) throw new Error();
			const data = await response.json();
			if (token === sequence.current) {
				setView(data);
				setError("");
			}
		} catch {
			if (token === sequence.current) setError("Could not load tutor context. Try again.");
		}
	}, [url]);
	useEffect(() => {
		void refresh();
		window.addEventListener("focus", refresh);
		return () => {
			++sequence.current;
			window.removeEventListener("focus", refresh);
		};
	}, [refresh, revision]);
	const change: Change = async (body) => {
		setBusy(true);
		try {
			const response = await fetch(endpoint, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			if (!response.ok) {
				setError((await response.json()).error || "Could not save.");
				return;
			}
			if (body.action === "restore" || body.action === "accept") await loadPersonalProfileClient(true);
			await refresh();
		} catch {
			setError("Could not confirm the change. Refresh to check.");
		} finally {
			setBusy(false);
		}
	};
	return {
		view,
		change,
		busy,
		refresh,
		notice: error && (
			<p role="alert" className="text-sm text-destructive">
				{error}{" "}
				<button type="button" className="min-h-11 underline" onClick={refresh}>
					Refresh
				</button>
			</p>
		),
	};
}

function Check({
	checked,
	label,
	onChange,
	disabled = false,
}: {
	checked: boolean;
	label: string;
	onChange: (checked: boolean) => void;
	disabled?: boolean;
}) {
	return (
		<label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm break-words">
			<input
				className="size-4 shrink-0 accent-current"
				type="checkbox"
				checked={checked}
				disabled={disabled}
				onChange={(e) => onChange(e.target.checked)}
			/>
			<span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
		</label>
	);
}

function Exclusions({
	view,
	change,
	chatId,
}: {
	view: ProfileOverview | TutorContextView;
	change: Change;
	chatId?: string;
}) {
	const [permanent, setPermanent] = useState(!chatId);
	const local = "session" in view ? view.session : [];
	const excluded = permanent ? view.rules.excluded : local;
	function item(key: string, label: string, parent?: string) {
		const blocked = !permanent && view.rules.excluded.includes(key);
		const disabled =
			blocked || (!!parent && (excluded.includes(parent) || (!permanent && view.rules.excluded.includes(parent))));
		return (
			<Check
				key={key}
				label={label + (blocked ? " · excluded everywhere" : "")}
				disabled={disabled}
				checked={disabled || excluded.includes(key)}
				onChange={(value) =>
					void change({
						action: "exclude",
						key,
						excluded: value,
						...(permanent ? { sourceChatId: chatId } : { chatId }),
					})
				}
			/>
		);
	}
	return (
		<div className="space-y-2">
			{chatId && (
				<select
					className={control}
					aria-label="Apply exclusions to"
					value={permanent ? "all" : "session"}
					onChange={(e) => setPermanent(e.target.value === "all")}
				>
					<option value="session">This session only</option>
					<option value="all">All sessions</option>
				</select>
			)}
			<p className="text-xs text-muted-foreground">
				Check to exclude from future requests. Earlier requests stay unchanged.
			</p>
			{Object.entries(contextGroups).map(([group, label]) => {
				const fields = view.fields.filter((f) => f.key.startsWith(group + "."));
				return (
					<div key={group} className="border-t">
						{item(group, label)}
						{fields.length > 0 && (
							<details className="pl-4">
								<summary className="min-h-11 cursor-pointer py-3 text-xs">Individual entries ({fields.length})</summary>
								{fields.map((f) => item(f.key, f.label + " · " + f.value, group))}
							</details>
						)}
					</div>
				);
			})}
		</div>
	);
}

function Fields({ fields }: { fields: TutorField[] }) {
	return fields.length ? (
		<dl className="space-y-2 py-2 text-sm">
			{fields.map((f) => (
				<div key={f.key} className="[overflow-wrap:anywhere]">
					<dt className="font-medium">{f.label}</dt>
					<dd className="whitespace-pre-wrap text-muted-foreground">{f.value}</dd>
				</div>
			))}
		</dl>
	) : (
		<p className="py-2 text-sm text-muted-foreground">No personal fields.</p>
	);
}

function Proposal({
	proposal: p,
	profile,
	change,
}: {
	proposal: ProfileProposal;
	profile: PersonalLearningProfile;
	change: Change;
}) {
	const [value, setValue] = useState(p.value);
	const [target, setTarget] = useState(p.scaffold ? "strategy" : "note");
	const [subjectId, setSubject] = useState(
		profile.subjects.find((s) => s.name.toLowerCase() === p.subject?.toLowerCase())?.id ?? "",
	);
	const [strategyScopeKind, setStrategyScopeKind] = useState<"all" | "subjects">(p.subject ? "subjects" : "all");
	const [strategySubjects, setStrategySubjects] = useState(p.subject ?? "");
	const [strategyTaskType, setStrategyTaskType] = useState(p.topic ?? "");
	const [until, setUntil] = useState("");
	const parsedStrategySubjects = strategySubjects
		.split(",")
		.map((s) => s.trim())
		.filter((s) => /[\p{L}\p{N}]/u.test(s));
	const prior = subjectId
		? profile.subjects.find((s) => s.id === subjectId)?.instructions
		: profile.preferences.freeformNotes;
	return (
		<article className="space-y-3 rounded-xl border p-3 text-sm" data-testid={`proposal-${p.id}`}>
			<p className="font-medium">
				{p.scaffold ? "Tutor strategy suggestion" : "Tutor hypothesis · Unconfirmed"} ·{" "}
				{[p.subject, p.topic].filter(Boolean).join(" / ") || "General"}
			</p>
			<p>{p.value}</p>
			<p className="text-xs text-muted-foreground">
				{stamp(p.at)} · {p.evidenceCount} supporting records{p.expiresAt ? " · Review by " + stamp(p.expiresAt) : ""}
			</p>
			<p>Reconsider if {p.reason}</p>
			{p.examples && p.examples.length > 0 && (
				<ul className="space-y-1 text-xs">
					{p.examples.map((ex) => (
						<li key={ex.id}>
							<EvidenceLink id={ex.id}>{ex.label}</EvidenceLink>
						</li>
					))}
				</ul>
			)}
			<select
				className={control}
				aria-label="Save suggestion as"
				value={target}
				onChange={(e) => setTarget(e.target.value)}
			>
				<option value="strategy">Learning strategy</option>
				<option value="note">Study note</option>
				<option value="preference">Teaching preference</option>
			</select>
			{target === "strategy" && (
				<div className="space-y-2">
					<select
						className={control}
						aria-label="Strategy scope"
						value={strategyScopeKind}
						onChange={(e) => setStrategyScopeKind(e.target.value as "all" | "subjects")}
					>
						<option value="all">All subjects</option>
						<option value="subjects">Specific subjects</option>
					</select>
					{strategyScopeKind === "subjects" && (
						<input
							type="text"
							aria-label="Strategy subjects"
							className={control}
							value={strategySubjects}
							onChange={(e) => setStrategySubjects(e.target.value)}
							placeholder="e.g., Mathematics, Physics"
						/>
					)}
					<input
						type="text"
						aria-label="Strategy task type"
						className={control}
						value={strategyTaskType}
						onChange={(e) => setStrategyTaskType(e.target.value)}
						placeholder="Task type (optional)"
					/>
				</div>
			)}
			{target === "preference" && (
				<>
					<select
						className={control}
						aria-label="Preference scope"
						value={subjectId}
						onChange={(e) => setSubject(e.target.value)}
					>
						<option value="">General instructions</option>
						{profile.subjects.map((s) => (
							<option key={s.id} value={s.id}>
								{s.name} instructions
							</option>
						))}
					</select>
					{prior && <p className="text-xs">Replaces “{prior}”</p>}
				</>
			)}
			<label className="block">
				Review or edit
				<textarea className={control} maxLength={1000} value={value} onChange={(e) => setValue(e.target.value)} />
			</label>
			<label className="block">
				Use until (leave empty for permanent)
				<input type="date" className={control} value={until} onChange={(e) => setUntil(e.target.value)} />
			</label>
			<div className="flex flex-wrap items-center gap-2">
				<Button
					className="min-h-11"
					disabled={!value.trim() || (target === "strategy" && strategyScopeKind === "subjects" && parsedStrategySubjects.length === 0)}
					onClick={() =>
						void change({
							action: "accept",
							id: p.id,
							at: p.at,
							target,
							value,
							subjectId,
							...(target === "strategy"
								? {
										scopeKind: strategyScopeKind,
										subjects: parsedStrategySubjects,
										taskType: strategyTaskType.trim(),
									}
								: {}),
							until: until ? new Date(until + "T23:59:59").toISOString() : "",
							baseline: profile.updatedAt,
						})
					}
				>
					Accept
				</Button>
				<Button
					className="min-h-11"
					variant="outline"
					onClick={() => void change({ action: "reject", id: p.id, at: p.at })}
				>
					Reject
				</Button>
				<span className="text-xs text-muted-foreground">Rejecting does not change any preference.</span>
			</div>
		</article>
	);
}

export function ProfileContext({ profile, dirty }: { profile: PersonalLearningProfile; dirty: boolean }) {
	const [tab, setTab] = useState("");
	useEffect(() => {
		if (window.location?.hash === "#suggestions") setTab("Suggestions");
	}, []);
	return (
		<section id="suggestions" className="rounded-2xl border bg-card/60 p-4">
			<div className="flex flex-wrap gap-2">
				{["Tutor access", "Suggestions", "History"].map((name) => (
					<Button
						key={name}
						aria-pressed={tab === name}
						className="min-h-11"
						variant={tab === name ? "default" : "outline"}
						onClick={() => setTab(tab === name ? "" : name)}
					>
						{name}
					</Button>
				))}
			</div>
			{tab && <ProfileTools profile={profile} dirty={dirty} tab={tab} />}
		</section>
	);
}

function ProfileTools({ profile, dirty, tab }: { profile: PersonalLearningProfile; dirty: boolean; tab: string }) {
	const { view, change, busy, notice } = useContextData<ProfileOverview>(undefined, profile.updatedAt);
	if (!view) return notice || <p role="status">Loading…</p>;
	return (
		<div className="mt-4 space-y-3">
			{notice}
			{dirty && <p>Save your profile edits before reviewing changes.</p>}
			<fieldset disabled={busy || dirty} className="min-w-0 space-y-3">
				{tab === "Tutor access" && (
					<>
						<Check
							label="Share my voluntary profile with the tutor"
							checked={view.rules.share}
							onChange={(enabled) => void change({ action: "share", enabled })}
						/>
						<p className="text-xs text-muted-foreground">
							Only the current subject is shared. Your goals and self-assessments are separate from verified progress.
							Study history has its own controls.
						</p>
						<Check
							label="Manual entries only · stop new tutor suggestions"
							checked={view.rules.manualOnly}
							onChange={(enabled) => void change({ action: "manualOnly", enabled })}
						/>
						<Exclusions view={view} change={change} />
					</>
				)}
				{tab === "Suggestions" &&
					(view.proposals.length ? (
						view.proposals.map((p) => <Proposal key={p.id + p.at} proposal={p} profile={profile} change={change} />)
					) : (
						<p>No suggestions awaiting review.</p>
					))}
				{tab === "History" &&
					view.decisions.map((d) => (
						<p className="text-sm" key={d.id}>
							{d.action === "accept" ? "Accepted" : "Rejected"} tutor suggestion · {d.scope} · {stamp(d.at)}
							<br />
							{d.statement}
						</p>
					))}
				{tab === "History" &&
					(view.history.length ? (
						view.history.map((h) => (
							<details key={h.id} className="border-t">
								<summary className="min-h-11 cursor-pointer py-3 text-sm">
									{h.reason} · {stamp(h.at)}
								</summary>
								<p className="text-sm">Earlier profile</p>
								<Fields fields={profileFields(h.before)} />
								<Button
									variant="outline"
									className="min-h-11"
									onClick={() => void change({ action: "restore", id: h.id, baseline: profile.updatedAt })}
								>
									Restore this earlier profile
								</Button>
							</details>
						))
					) : (
						<p>No saved changes yet.</p>
					))}
			</fieldset>
		</div>
	);
}

export function TutorContextPanel({ chatId, hidden }: { chatId: string; hidden: boolean }) {
	const { view, change, busy, notice, refresh } = useContextData<TutorContextView>(chatId);
	if (!view) return notice || <p role="status">Loading…</p>;
	const shield = hidden || view.protected;
	return (
		<div className="space-y-2 py-2 text-sm" data-testid="tutor-context">
			{notice}
			<p>
				Profile sharing {view.rules.share ? "on" : "off"} · {view.preview.length} fields for the next request
			</p>
			{shield && <p>Details are hidden until the task is complete.</p>}
			<details>
				<summary className="min-h-11 cursor-pointer py-3">Preview next request</summary>
				{(!hidden || view.protected) && <Fields fields={view.preview} />}
			</details>
			<details>
				<summary className="min-h-11 cursor-pointer py-3">Sent requests ({view.requests.length})</summary>
				{view.requests.map((r, i) => (
					<details key={r.id} className="pl-2">
						<summary className="min-h-11 cursor-pointer py-3">
							#{view.requests.length - i} · {stamp(r.at)}
						</summary>
						{(!hidden || view.protected) && <Fields fields={r.fields} />}
					</details>
				))}
			</details>
			<details>
				<summary className="min-h-11 cursor-pointer py-3">Adjust context</summary>
				<fieldset disabled={busy}>
					{(!hidden || view.protected) && <Exclusions view={view} change={change} chatId={chatId} />}
				</fieldset>
			</details>
			<Button variant="outline" className="min-h-11" onClick={refresh}>
				Refresh
			</Button>
		</div>
	);
}
