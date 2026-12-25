"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

interface Preview {
	source: string;
	destination: string;
	userData: string;
	sourceVersion: string;
	targetVersion: string;
	revision: string;
	completed: boolean;
	warnings: string[];
	items: Array<{ kind: string; id: string; result: string; reason?: string }>;
}

export function ProfileSwitch({ disabled }: { disabled: boolean }) {
	const [direction, setDirection] = useState("out");
	const [name, setName] = useState("");
	const [from, setFrom] = useState("");
	const [report, setReport] = useState<Preview>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const locked = disabled || busy;
	const outgoing = direction === "out";
	const valid = /^[a-z0-9][a-z0-9_-]{0,39}$/;
	const reset = () => { setReport(undefined); setError(""); };
	async function run() {
		setBusy(true);
		setError("");
		try {
			const res = await fetch("/api/backups/switch", {
				method: "POST", headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ action: report ? "confirm" : "preview", name, direction, from, revision: report?.revision }),
			});
			const data = await res.json();
			if (!res.ok) throw new Error(data.error || "Transfer failed.");
			setReport(data);
		} catch (err) {
			setReport(undefined);
			setError(err instanceof Error ? err.message : "Transfer failed.");
		} finally { setBusy(false); }
	}
	return (
		<details className="min-w-0 rounded-lg border border-border p-3 text-sm" data-testid="profile-switch">
			<summary className="flex min-h-11 cursor-pointer items-center font-medium">Switch LearnHarness profiles</summary>
			<div className="grid min-w-0 gap-3 pt-2 [overflow-wrap:anywhere]">
				<p>Creates a separate profile on the server, including when you use an iPad. Your current profile stays active.</p>
				{!report && <>
					<label className="grid min-w-0 gap-1">Direction
						<select className="min-h-11 w-full min-w-0 rounded border bg-background px-2" value={direction}
							disabled={locked} onChange={event => { reset(); setDirection(event.target.value); }}>
							<option value="out">Export to original v0.9.3</option>
							<option value="back">Return from an export</option>
							<option value="first">Import original only</option>
						</select>
					</label>
					{direction === "back" && <label className="grid gap-1">Previous export name
						<input className="min-h-11 min-w-0 rounded border bg-background px-2" disabled={locked} value={from}
							onChange={event => { reset(); setFrom(event.target.value); }} autoCapitalize="none" />
					</label>}
					{direction === "first" && <p>Uses LH_UPSTREAM_PROFILE configured on the server. Fork-only data cannot be recovered without a matching archive.</p>}
					<label className="grid gap-1">New profile name
						<input className="min-h-11 min-w-0 rounded border bg-background px-2" disabled={locked} maxLength={40}
							value={name} onChange={event => { reset(); setName(event.target.value); }} autoCapitalize="none" />
					</label>
					<p className="text-xs text-muted-foreground">Start with a lowercase letter or number. Up to 40 characters, including - and _.</p>
				</>}
				{report && <>
					<strong role="status">{report.completed ? "New profile created" : "Review before creating"}</strong>
					<p>Source · {report.sourceVersion}<br />{report.source}</p>
					<p>New server profile · {report.targetVersion}<br />{report.destination}</p>
					<p>{outgoing ? "Keep the whole export folder. Return by using this export name and its .backups archive."
						: "Keep the original folder. Original settings are saved separately when present."}</p>
					{report.warnings.map(w => <p key={w}>{w}</p>)}
					{["usable", "converted", "archived"].map(result => {
						const items = report.items.filter(i => i.result === result);
						return items.length > 0 && <details key={result}>
							<summary className="min-h-11 cursor-pointer py-3">{items.length} {result}</summary>
							<ul className="max-h-44 overflow-y-auto text-xs">{items.map((i, index) =>
								<li key={index}>{i.kind} · {i.id} {i.reason && "· " + i.reason}</li>)}</ul>
						</details>;
					})}
					{report.completed && <p>Profile name · {name}<br />Close the target app. Launch it with <code>--user-data-dir=&quot;{report.userData}&quot;</code> on this computer, or set the target server’s LH_DATA_DIR to the new profile path above.</p>}
				</>}
				{error && <p role="alert" className="text-destructive">{error}</p>}
				<div className="flex flex-wrap gap-2">
					{!report?.completed && <Button type="button" className="min-h-11" disabled={locked || !valid.test(name) || (direction === "back" && !valid.test(from))}
						onClick={() => void run()}>{busy ? "Working…" : report ? "Create new profile" : "Preview transfer"}</Button>}
					{report && <Button type="button" className="min-h-11" variant="outline" disabled={locked}
						onClick={() => { reset(); if (report.completed) { if (outgoing) setFrom(name); setName(""); } }}>
						{report.completed ? "Done" : "Cancel"}</Button>}
				</div>
			</div>
		</details>
	);
}
