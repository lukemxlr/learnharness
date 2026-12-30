"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { RefreshCw } from "lucide-react";
import {
	AUTO_BACKGROUND_TASK_CATEGORIES,
	BACKGROUND_TASK_META,
	MAX_BACKGROUND_DAILY_BUDGET_USD,
	MAX_BACKGROUND_DAILY_CALLS,
	type AgentSettings,
	type AutoBackgroundTaskCategory,
	type BackgroundPolicySettings,
	type CatalogProvider,
	type ModelUsageOverviewResponse,
} from "@/src/core";
import { Button } from "@/components/ui/button";
import { formatTokens, formatUsd, prettyModel } from "@/components/usage-format";
import { CommitInput, SettingsGroup, SettingsRow, Toggle } from "./controls.tsx";

export function composeBackgroundPolicy(
	agent: AgentSettings | undefined,
	updater: (prev: BackgroundPolicySettings) => BackgroundPolicySettings,
): AgentSettings {
	const nextPolicy = updater(agent?.backgroundPolicy ?? {});
	const cleaned: BackgroundPolicySettings = {};
	if (nextPolicy.allowedProviders !== undefined) cleaned.allowedProviders = nextPolicy.allowedProviders;
	if (nextPolicy.autoTasks && Object.keys(nextPolicy.autoTasks).length > 0) cleaned.autoTasks = nextPolicy.autoTasks;
	if (nextPolicy.dailyCallLimit !== undefined && nextPolicy.dailyCallLimit !== null) cleaned.dailyCallLimit = nextPolicy.dailyCallLimit;
	if (nextPolicy.dailyApiBudgetUsd !== undefined && nextPolicy.dailyApiBudgetUsd !== null) cleaned.dailyApiBudgetUsd = nextPolicy.dailyApiBudgetUsd;
	if (nextPolicy.fallbacks && Object.keys(nextPolicy.fallbacks).length > 0) cleaned.fallbacks = nextPolicy.fallbacks;
	if (Object.keys(cleaned).length === 0) {
		if (!agent?.backgroundPolicy) return { ...agent };
		const { backgroundPolicy: _drop, ...rest } = agent;
		return { ...rest };
	}
	return { ...agent, backgroundPolicy: cleaned };
}

function billingLabel(billing: "api" | "subscription" | "cli" | "local_or_unpriced"): string {
	switch (billing) {
		case "api":
			return "API";
		case "subscription":
			return "Subscription (plan cost not tracked)";
		case "cli":
			return "External CLI billing";
		case "local_or_unpriced":
			return "Local / unpriced";
	}
}

export function BackgroundPolicyPanel({
	agent,
	providers,
	onSectionChange,
	onAgentUpdate,
}: {
	agent: AgentSettings | undefined;
	providers: readonly CatalogProvider[];
	onSectionChange: (next: AgentSettings) => boolean | Promise<boolean>;
	onAgentUpdate?: (updater: (prev: AgentSettings | undefined) => AgentSettings) => Promise<boolean>;
}) {
	const policy = agent?.backgroundPolicy;
	const localQueueRef = useRef<Promise<boolean>>(Promise.resolve(true));
	const localPendingRef = useRef(0);
	const latestAgent = useRef(agent);
	useEffect(() => {
		if (localPendingRef.current === 0) {
			latestAgent.current = agent;
		}
	}, [agent]);
	const [callLimitError, setCallLimitError] = useState<string | null>(null);
	const [budgetError, setBudgetError] = useState<string | null>(null);
	const [usage, setUsage] = useState<ModelUsageOverviewResponse | null>(null);
	const [usageLoading, setUsageLoading] = useState(false);
	const [usageError, setUsageError] = useState<string | null>(null);

	const updatePolicy = useCallback(
		(updater: (prev: BackgroundPolicySettings) => BackgroundPolicySettings): Promise<boolean> => {
			if (onAgentUpdate) {
				return onAgentUpdate((prev) => composeBackgroundPolicy(prev, updater));
			}
			localPendingRef.current += 1;
			const run = async (): Promise<boolean> => {
				try {
					const base = latestAgent.current;
					const next = composeBackgroundPolicy(base, updater);
					const ok = await onSectionChange(next);
					if (ok) latestAgent.current = next;
					return ok;
				} finally {
					localPendingRef.current -= 1;
				}
			};
			const chained = localQueueRef.current.then(run, run);
			localQueueRef.current = chained;
			return chained;
		},
		[onAgentUpdate, onSectionChange],
	);

	const loadUsage = useCallback(async () => {
		setUsageLoading(true);
		setUsageError(null);
		try {
			const res = await fetch("/api/models/usage", { cache: "no-store" });
			if (!res.ok) throw new Error("Could not load usage overview.");
			const data = (await res.json()) as ModelUsageOverviewResponse;
			setUsage(data);
		} catch (err) {
			setUsageError(err instanceof Error ? err.message : "Could not load usage overview.");
		} finally {
			setUsageLoading(false);
		}
	}, []);

	useEffect(() => {
		void loadUsage();
	}, [loadUsage]);

	const connectedProviders = providers.filter((p) => p.keyPresent);
	const restrictProviders = policy?.allowedProviders !== undefined;
	const allowedSet = new Set(policy?.allowedProviders ?? connectedProviders.map((p) => p.id));

	function toggleAutoTask(category: AutoBackgroundTaskCategory, enabled: boolean) {
		void updatePolicy((prev) => {
			const nextTasks = { ...(prev.autoTasks ?? {}) };
			if (enabled) delete nextTasks[category];
			else nextTasks[category] = false;
			return { ...prev, autoTasks: nextTasks };
		});
	}

	function toggleRestrictProviders(restricted: boolean) {
		void updatePolicy((prev) => ({
			...prev,
			allowedProviders: restricted ? connectedProviders.map((p) => p.id) : undefined,
		}));
	}

	function toggleAllowedProvider(providerId: string) {
		void updatePolicy((prev) => {
			const base = prev.allowedProviders ?? connectedProviders.map((p) => p.id);
			const next = base.includes(providerId)
				? base.filter((id) => id !== providerId)
				: [...base, providerId];
			return { ...prev, allowedProviders: next };
		});
	}

	return (
		<SettingsGroup
			label="Background Tasks, Providers & Usage"
			testid="group-background-policy"
		>
			<SettingsRow
				label="Automatic background tasks"
				hint="Disabling a task immediately stops queued runs. Enabling a task never widens document or library permissions."
				testid="row-background-tasks"
				settingId="agent.background-tasks"
			>
				<div className="flex w-full flex-col gap-2">
					{AUTO_BACKGROUND_TASK_CATEGORIES.map((category) => {
						const enabled = policy?.autoTasks?.[category] !== false;
						return (
							<div
								key={category}
								data-testid={`bg-task-row-${category}`}
								className="flex items-center justify-between gap-3 rounded-lg border border-border/50 bg-background/40 px-3 py-2"
							>
								<div className="min-w-0">
									<div className="text-xs font-medium text-foreground">{BACKGROUND_TASK_META[category].label}</div>
									<div className="text-[11px] text-muted-foreground">{BACKGROUND_TASK_META[category].description}</div>
								</div>
								<Toggle
									checked={enabled}
									onChange={(next) => toggleAutoTask(category, next)}
									label={`bg task ${category}`}
									title={`Automatic ${BACKGROUND_TASK_META[category].label}`}
								/>
							</div>
						);
					})}
				</div>
			</SettingsRow>

			<SettingsRow
				label="Allowed providers for background & fallbacks"
				hint="Blocked providers never run background tasks and never step in as fallback models."
				testid="row-allowed-providers"
				settingId="agent.allowed-providers"
			>
				<div className="flex w-full flex-col gap-2.5">
					<div className="flex items-center justify-between gap-3">
						<span className="text-xs text-muted-foreground">
							{restrictProviders
								? `${allowedSet.size} of ${connectedProviders.length} connected provider(s) allowed`
								: "All connected providers allowed"}
						</span>
						<Toggle
							checked={restrictProviders}
							onChange={(next) => toggleRestrictProviders(next)}
							label="restrict background providers"
						/>
					</div>
					{restrictProviders && (
						<div className="flex flex-wrap gap-2" data-testid="allowed-providers-list">
							{connectedProviders.length === 0 ? (
								<span className="text-xs text-muted-foreground">No connected providers yet.</span>
							) : (
								connectedProviders.map((provider) => {
									const allowed = allowedSet.has(provider.id);
									return (
										<button
											key={provider.id}
											type="button"
											role="switch"
											aria-checked={allowed}
											data-testid={`allowed-provider-${provider.id}`}
											onClick={() => toggleAllowedProvider(provider.id)}
											className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
												allowed
													? "border-foreground/40 bg-accent text-foreground"
													: "border-border/70 bg-background text-muted-foreground line-through"
											}`}
										>
											<span>{provider.id}</span>
											<span className="text-[11px]">{allowed ? "Allowed" : "Blocked"}</span>
										</button>
									);
								})
							)}
						</div>
					)}
				</div>
			</SettingsRow>

			<SettingsRow
				label="Daily background limits"
				hint="Subscriptions, CLIs, and local models count toward daily calls only — never toward API USD budget."
				testid="row-daily-limits"
				settingId="agent.daily-limits"
			>
				<div className="flex w-full flex-col gap-2 sm:flex-row sm:items-start sm:justify-end">
					<div className="flex flex-col items-end gap-1">
						<span className="text-[11px] text-muted-foreground">
							Max calls / day
						</span>
						<CommitInput
							type="number"
							min={1}
							max={MAX_BACKGROUND_DAILY_CALLS}
							step={1}
							value={policy?.dailyCallLimit ? String(policy.dailyCallLimit) : ""}
							placeholder="Unlimited"
							ariaLabel="Maximum background calls per day"
							testid="input-bg-daily-calls"
							onCommit={(raw) => {
								const trimmed = raw.trim();
								if (!trimmed) {
									setCallLimitError(null);
									return updatePolicy((prev) => ({ ...prev, dailyCallLimit: null }));
								}
								const n = Number(trimmed);
								if (!Number.isSafeInteger(n) || n <= 0 || n > MAX_BACKGROUND_DAILY_CALLS) {
									setCallLimitError(`Enter a whole number between 1 and ${MAX_BACKGROUND_DAILY_CALLS}.`);
									return false;
								}
								setCallLimitError(null);
								return updatePolicy((prev) => ({ ...prev, dailyCallLimit: n }));
							}}
						/>
						{callLimitError && <p role="alert" className="text-xs text-destructive">{callLimitError}</p>}
					</div>
					<div className="flex flex-col items-end gap-1">
						<span className="text-[11px] text-muted-foreground">
							Max API USD / day
						</span>
						<CommitInput
							type="number"
							min={0.01}
							max={MAX_BACKGROUND_DAILY_BUDGET_USD}
							step={0.1}
							value={policy?.dailyApiBudgetUsd ? String(policy.dailyApiBudgetUsd) : ""}
							placeholder="Unlimited"
							ariaLabel="Maximum background API USD budget per day"
							testid="input-bg-daily-budget"
							onCommit={(raw) => {
								const trimmed = raw.trim();
								if (!trimmed) {
									setBudgetError(null);
									return updatePolicy((prev) => ({ ...prev, dailyApiBudgetUsd: null }));
								}
								const n = Number(trimmed);
								if (!Number.isFinite(n) || n <= 0 || n > MAX_BACKGROUND_DAILY_BUDGET_USD) {
									setBudgetError(`Enter a positive USD amount up to ${MAX_BACKGROUND_DAILY_BUDGET_USD}.`);
									return false;
								}
								setBudgetError(null);
								return updatePolicy((prev) => ({
									...prev,
									dailyApiBudgetUsd: Math.round(n * 10000) / 10000,
								}));
							}}
						/>
						{budgetError && <p role="alert" className="text-xs text-destructive">{budgetError}</p>}
					</div>
				</div>
			</SettingsRow>

			<SettingsRow
				label="Usage & cost overview"
				hint="Shows executed models, fallbacks, tokens, and known API costs. Missing subscription or CLI costs stay open."
				testid="row-usage-overview"
				settingId="agent.usage-overview"
			>
				<div className="flex w-full flex-col gap-3 text-xs">
					<div className="flex items-center justify-between gap-2">
						<div className="text-muted-foreground">
							{usage ? (
								<>
									Today ({usage.today.day}): <strong className="text-foreground">{usage.today.calls}</strong>
									{usage.today.limits.dailyCallLimit !== null && <> / {usage.today.limits.dailyCallLimit}</>} background calls
									{" · "}
									Known API: <strong className="text-foreground">{usage.today.knownApiUsd > 0 ? formatUsd(usage.today.knownApiUsd) : "—"}</strong>
									{usage.today.limits.dailyApiBudgetUsd !== null && <> / {formatUsd(usage.today.limits.dailyApiBudgetUsd)}</>}
								</>
							) : (
								<span>{usageLoading ? "Loading usage…" : "Usage summary"}</span>
							)}
						</div>
						<Button
							type="button"
							size="xs"
							variant="outline"
							className="min-h-10 gap-1.5"
							disabled={usageLoading}
							onClick={() => void loadUsage()}
						>
							<RefreshCw className={`size-3.5 ${usageLoading ? "animate-spin" : ""}`} aria-hidden="true" />
							Refresh
						</Button>
					</div>

					{usageError && <p role="alert" className="text-destructive">{usageError}</p>}

					{usage && (
						<>
							{(usage.today.subscriptionCalls > 0 || usage.today.cliCalls > 0 || usage.today.unpricedCalls > 0) && (
								<p className="text-[11px] text-muted-foreground">
									Today without USD estimate:{" "}
									{[
										usage.today.subscriptionCalls > 0
											? `${usage.today.subscriptionCalls} subscription (${usage.today.subscriptionProviders.join(", ") || "plan"} — cost not tracked)`
											: null,
										usage.today.cliCalls > 0
											? `${usage.today.cliCalls} CLI (${usage.today.cliProviders.join(", ") || "CLI"} — external billing)`
											: null,
										usage.today.unpricedCalls > 0 ? `${usage.today.unpricedCalls} local/unpriced` : null,
									]
										.filter(Boolean)
										.join(" · ")}
								</p>
							)}

							{usage.backgroundHistory.truncated && (
								<p className="text-[11px] text-muted-foreground" data-testid="usage-history-window-note">
									Task &amp; model breakdowns include all saved chats plus the most recent {usage.backgroundHistory.includedEntries} background calls (older background runs beyond the {usage.backgroundHistory.maxEntries}-entry window still count in Today&apos;s durable totals).
								</p>
							)}

							{usage.byTask.length > 0 && (
								<div className="space-y-1" data-testid="usage-by-task">
									<div className="font-medium text-foreground">By task</div>
									<div className="divide-y divide-border/50 rounded-lg border border-border/60 bg-background/40">
										{usage.byTask.map((row) => (
											<div key={row.category} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
												<span className="font-medium text-foreground">{row.label}</span>
												<span className="tabular-nums text-muted-foreground">
													{row.calls} calls · {formatTokens(row.inputTokens + row.outputTokens)} tok ·{" "}
													{row.knownApiUsd !== null ? formatUsd(row.knownApiUsd) : "—"}
													{row.subscriptionCalls > 0 && " · Sub"}
													{row.cliCalls > 0 && " · CLI"}
												</span>
											</div>
										))}
									</div>
								</div>
							)}

							{usage.byModel.length > 0 && (
								<div className="space-y-1" data-testid="usage-by-model">
									<div className="font-medium text-foreground">By model</div>
									<div className="divide-y divide-border/50 rounded-lg border border-border/60 bg-background/40">
										{usage.byModel.map((row) => (
											<div key={row.model} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
												<span className="min-w-0 truncate">
													<strong className="text-foreground">{prettyModel(row.id)}</strong>{" "}
													<span className="text-muted-foreground">({row.provider} · {billingLabel(row.billing)})</span>
												</span>
												<span className="shrink-0 tabular-nums text-muted-foreground">
													{row.calls} calls · {row.knownApiUsd !== null ? formatUsd(row.knownApiUsd) : "—"}
												</span>
											</div>
										))}
									</div>
								</div>
							)}

							{usage.recentRuns.length > 0 && (
								<div className="space-y-1" data-testid="usage-recent-runs">
									<div className="font-medium text-foreground">Recent background runs</div>
									<div className="divide-y divide-border/50 rounded-lg border border-border/60 bg-background/40">
										{usage.recentRuns.slice(0, 6).map((run) => (
											<div key={run.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
												<span className="min-w-0 truncate">
													<span className="font-medium text-foreground">{run.role}</span>
													{" → "}
													<span>{run.model}</span>
													{run.fallbackFrom && (
														<span className="ml-1.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-300">
															Fallback from {run.fallbackFrom}
														</span>
													)}
												</span>
												<span className="shrink-0 tabular-nums text-muted-foreground">
													{run.knownApiUsd !== null ? formatUsd(run.knownApiUsd) : "—"}
												</span>
											</div>
										))}
									</div>
								</div>
							)}

							{usage.totals.calls === 0 && (
								<p className="text-muted-foreground">No recorded model calls yet.</p>
							)}
						</>
					)}
				</div>
			</SettingsRow>
		</SettingsGroup>
	);
}
