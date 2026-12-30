"use client";
/**
 * The Agent section (settings-app wave): the THREE MODEL SLOTS, the tool
 * toggles + the search-engine preference, and the prompt override
 * switches — three GROUPS (owner, 2026-09-20: clear separation — Models /
 * Tools / System prompts).
 *
 * Model slots (model-slots wave, 2026-09-20, owner ruling: SLOTS ONLY —
 * the six per-role rows disappeared; per-role overrides remain in the
 * schema for a future advanced surface): Strong = Prober + Teacher, Cheap
 * = the five workhorse roles, Vision = Visual maker + PDF reader. Each
 * slot row carries the shared dropdown (fuzzy search, arrow-walk, Enter
 * pick — ModelMenuList/ThinkingMenuList from ./model-menu.tsx) over the
 * FEDERATED catalog (/api/models serves only keyed providers, fresh per
 * call — saving a key in Keys immediately widens this picker). The
 * vision slot filters to image-capable models (Model.input). The slots
 * live in the `models` settings section (PUT /api/settings/models — slot
 * pins are engine-level, not per-chat); the rest of the section writes
 * the `agent` section as before. Resolution per tier: slot override →
 * factory pin (GET /api/models' `slots` — resolved, cannot drift from
 * what runs). The Default row clears the slot override; a stored id stays
 * VISIBLE even when its provider's key lapsed out of the catalog — a
 * trigger showing "Default" over a live override would lie about the
 * record.
 *
 * Search engine (search wave, 2026-09-20, owner: no default — an engine
 * is live iff its key is present; with a key the engine AUTO-activates,
 * the explicit choice is only a preference between live engines): a row
 * in the Tools group, with the same shared-menu look and
 * the live reason line from /api/search. No engine key at all → the row
 * grays whole-row (a choice without a key would only BLOCK another
 * engine's auto-activation).
 *
 * Tools — the owner's final list (2026-09-19): research, demo, visual, pdf.
 * Absent key = enabled in the schema; the UI writes explicit booleans for
 * all four (simpler to reason about, sanitize-equivalent).
 *
 * Prompts: GET /api/settings/prompts segments — Teacher, Prober, Practice,
 * then Shared LAST. The server returns each agent's actual segments,
 * including its shared subset; sectionedSegments deduplicates shared
 * chunks and derives per-fragment usage from membership in those lists.
 * Each row can view the shipped text or edit its sole override. The
 * version switch requires an override file (route-enforced).
 * The segments view re-reads on the 'lh:settings-saved' signal for the
 * agent section — the view's enabled flags derive from the record's
 * switches, and the 2026-09-26 state-echo bug was exactly this reader
 * missing (the toggle painted its old state until a remount re-fetched).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import type { CacheRetention } from "@earendil-works/pi-ai";
import { CacheRetentionMenu, cacheRetentionLabel } from "./cache-retention-menu.tsx";
import { MenuShell } from "@/components/menu-shell";
import { useInteractionLayers } from "@/components/interaction-layers";
import { useSettingsSaved } from "@/components/settings-signal";
import { defaultOrderLevel, populateLevel } from "@/components/thinking-default";
import { ChevronDownIcon, RefreshCw } from "lucide-react";
import { useSettingsDiscovery } from "./discovery-context.tsx";
import { CATALOG_REFRESH_MESSAGES, refreshRemoteModelCatalog, useModelCatalog } from "@/components/model-catalog";
import { Hint } from "@/components/ui/hint";
import { Button } from "@/components/ui/button";
import { PromptSegmentDialog, type PromptDeleteOutcome, type PromptSaveOutcome } from "./prompt-segment-dialog";
import { PromptSegmentRow, promptSegmentName } from "./prompt-segment-row";
import type React from "react";
import {
	ANTIGRAVITY_PROVIDER,
	BACKGROUND_MODEL_ROLES,
	COMPACTION_THRESHOLD_FLOOR,
	CONFIGURABLE_FALLBACK_ROLES,
	MAX_FAVORITE_MODELS,
	MAX_ROLE_FALLBACKS,
	MODEL_SLOTS,
	ROLE_SLOT,
	SEARCH_ENGINES,
	resolveSettings,
	isFileAccessFolder,
	type AgentSettings,
	type BackgroundModelRole,
	type CompactionSettings,
	type ConfigurableFallbackRole,
	type GraphSettings,
	type LearnerMemorySettings,
	type ModelCatalogEntry,
	type ModelSlotName,
	type ModelsSettings,
	type RoleModelOverride,
	type SearchEngineId,
} from "@/src/core";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { prettyModel } from "@/components/usage-format";
import { cn } from "@/lib/utils";
import { SettingsGroup, SettingsRow, SettingsMenuTrigger, SettingsSegmentedControl, Toggle, CommitInput } from "./controls.tsx";
import { ModelMenuList, ThinkingMenuList } from "./model-menu";
import { BackgroundPolicyPanel, composeBackgroundPolicy } from "./background-policy-panel";
import { ChatGPTBackgroundAccess } from "./chatgpt-connection";
import { NativeSubscriptionBackgroundAccess } from "./subscription-connections";

/** One slot's display identity — the tier's roster as the row hint rides
 *  with the resolved default (owner: the hint ALWAYS names the default). */
const SLOT_META: Record<ModelSlotName, { label: string; roster: string }> = {
	strong: { label: "Main Tutor", roster: "The main model for your sessions" },
	cheap: { label: "Fast Assistants", roster: "Research, interactive demos, and grading" },
	vision: { label: "PDF & Diagrams", roster: "Reads PDFs, photos, and handwritten sheets" },
};

const TOOL_META: Record<(typeof TOGGLE_TOOLS)[number], { label: string; hint: string }> = {
	research: { label: "Web research", hint: "Look up up-to-date references during study sessions" },
	demo: { label: "Interactive demos", hint: "Generate live interactive explanations and simulations" },
	visual: { label: "Visual diagrams", hint: "Create diagrams and illustrations for complex concepts" },
	pdf: { label: "PDF & document reading", hint: "Inspect uploaded syllabi, slides, and worksheets" },
};

const ROLE_META: Record<BackgroundModelRole, { label: string; hint: string; vision?: boolean }> = {
	researcher: { label: "Web Research", hint: "Searches references and summarizes sources in the background" },
	demoBuilder: { label: "Interactive Demos", hint: "Creates interactive HTML/JS explanations and simulations" },
	visualMaker: { label: "Visual Diagrams", hint: "Generates SVG diagrams and visual explanations", vision: true },
	sideQuestion: { label: "Side Questions", hint: "Answers inline side questions beside the main lesson" },
	extractor: { label: "Knowledge Graph Extractor", hint: "Extracts propositions and concepts from sessions & notes" },
	auditor: { label: "Knowledge Graph Auditor", hint: "Verifies and reconciles extracted knowledge graph links" },
	memoryCurator: { label: "Learning Profile Curator", hint: "Summarizes study patterns and topics to improve" },
	memoryReevaluator: { label: "Assessment Re-checker", hint: "Re-evaluates learning history entries when you ask" },
	scopeArchitect: { label: "Study Plan Setup", hint: "Builds study plans and clarifying questions from your syllabus" },
	examGenerator: { label: "Practice Exam Generator", hint: "Creates realistic practice exams and grading rubrics" },
	examGrader: { label: "Practice Exam Grader", hint: "Grades typed answers and handwritten GoodNotes PDFs", vision: true },
};

export function composeRoleOverride(
	agent: AgentSettings | undefined,
	role: BackgroundModelRole,
	override: RoleModelOverride | null,
): AgentSettings {
	const models = { ...(agent?.models ?? {}) };
	if (!override || (!override.slot && !override.model && !override.thinkingLevel)) {
		delete models[role];
	} else {
		models[role] = override;
	}
	return { ...agent, models };
}

export function composeFavoriteModelToggle(
	models: ModelsSettings | undefined,
	entry: Pick<ModelCatalogEntry, "provider" | "id">,
): ModelsSettings {
	const current = models?.favorites ?? [];
	const exists = current.some((f) => f.provider === entry.provider && f.id === entry.id);
	const nextFavorites = exists
		? current.filter((f) => !(f.provider === entry.provider && f.id === entry.id))
		: [{ provider: entry.provider, id: entry.id }, ...current].slice(0, MAX_FAVORITE_MODELS);
	const next = { ...models };
	if (nextFavorites.length) next.favorites = nextFavorites;
	else delete next.favorites;
	return next;
}

/** The owner's final toggleable-tool list (confirm with the user before
 *  changing — the Teacher stream settled this 2026-09-19). */
export const TOGGLE_TOOLS = ["research", "demo", "visual", "pdf"] as const;

function ModelCatalogRefreshRow() {
	const [state, setState] = useState<keyof typeof CATALOG_REFRESH_MESSAGES>();
	const pending = state === "pending";
	async function refresh() {
		setState("pending");
		try { setState(await refreshRemoteModelCatalog()); }
		catch { setState("failed"); }
	}
	return <SettingsRow label="Model catalog" testid="model-catalog-refresh-row" hint={
		<span role="status" className={state === "failed" ? "text-destructive" : undefined}>
			{state ? CATALOG_REFRESH_MESSAGES[state] : "Check for newly added AI models"}
		</span>
	}>
		<Button type="button" variant="outline" size="icon-sm" aria-label="Refresh model catalog" title="Refresh model catalog" aria-busy={pending}
			disabled={pending} onClick={() => void refresh()}>
			<RefreshCw aria-hidden="true" className={pending ? "animate-spin" : undefined} />
		</Button>
	</SettingsRow>;
}

const THINKING_LEVELS: readonly ThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/** SegmentInfo as GET /api/settings/prompts returns it. */
interface SegmentInfo {
	path: string;
	sourceText: string;
	overrideText: string | null;
	enabled: boolean;
	shared: boolean;
}

type PromptView = Record<"teacher" | "prober" | "practice", SegmentInfo[]>;
type PromptRow = SegmentInfo & { usageHint?: string };

/** Compose: one tool toggled, the rest of the section carried verbatim.
 *  Pure — exported for tests. */
export function composeTool(agent: AgentSettings | undefined, id: string, on: boolean): AgentSettings {
	return { ...agent, tools: { ...agent?.tools, [id]: on } };
}

/** A file-access folder entry the server will accept: absolute (POSIX or
 *  Windows drive/UNC) or "~"-anchored. Pure — exported for tests. */
export function isFolderEntry(folder: string): boolean { return isFileAccessFolder(folder); }

/** The switch changes ONLY restriction, never discards saved folders. */
export function composeFileRestriction(agent: AgentSettings | undefined, restricted: boolean): AgentSettings {
	return { ...agent, fileAccess: { restricted, folders: agent?.fileAccess?.folders ?? [] } };
}

/** Compose: add one allowed folder (trimmed; duplicates and invalid entries
 *  are no-ops). Pure — exported for tests. */
export function composeAddFolder(agent: AgentSettings | undefined, folder: string): AgentSettings {
	const next = folder.trim();
	const folders = agent?.fileAccess?.folders ?? [];
	const restricted = agent?.fileAccess?.restricted ?? false;
	if (!isFolderEntry(next) || folders.includes(next)) return { ...agent, fileAccess: { restricted, folders } };
	return { ...agent, fileAccess: { restricted, folders: [...folders, next] } };
}

/** Removing the last folder NEVER changes the restriction switch. */
export function composeRemoveFolder(agent: AgentSettings | undefined, folder: string): AgentSettings {
	return { ...agent, fileAccess: { restricted: agent?.fileAccess?.restricted ?? false, folders: (agent?.fileAccess?.folders ?? []).filter((f) => f !== folder) } };
}

/** Parse the numeric draft and compose the WHOLE agent section. Empty
 *  removes the override; invalid input never writes, rounds, or clamps.
 *  Pure — exported for tests. */
export function composeWorkerRequestConcurrency(
	agent: AgentSettings | undefined,
	value: string,
): { ok: true; settings: AgentSettings } | { ok: false; error: string } {
	const next = { ...agent };
	const draft = value.trim();
	if (draft === "") {
		delete next.workerRequestConcurrency;
		return { ok: true, settings: next };
	}
	const invalid = { ok: false as const, error: "Enter a positive, safely representable whole number." };
	const concurrency = Number(draft);
	if (!Number.isSafeInteger(concurrency) || concurrency <= 0) return invalid;
	// Preserve native decimal/exponent syntax, but check fractional digits
	// BEFORE accepting Number's result: e.g. 8.0000000000000001 rounds to 8.
	// Trailing coefficient zeroes cancel negative decimal places exactly;
	// this needs no arbitrary-precision arithmetic or unbounded powers.
	const decimal = draft.match(/^\+?(\d+(?:\.\d*)?|\.\d+)(?:e([+-]?\d+))?$/i);
	if (!decimal) return invalid;
	const mantissa = decimal[1]!;
	const fractionalPlaces = mantissa.split(".")[1]?.length ?? 0;
	const coefficient = mantissa.replace(".", "");
	const trailingZeroes = coefficient.length - coefficient.replace(/0+$/, "").length;
	if (Number(decimal[2] ?? 0) - fractionalPlaces + trailingZeroes < 0) return invalid;
	next.workerRequestConcurrency = concurrency;
	return { ok: true, settings: next };
}

/** The quizzing mechanics (owner 2026-09-27): a segmented control, not a
 *  toggle — exactly one mechanic is ever active. `explain: true` arms
 *  free-recall (explain in, quiz out); anything else is multiple choice.
 *  `quiz` itself is never written (mechanics-managed — see quizMechanics
 *  in agent/tools.ts). Pure — exported for tests. */
export function composeQuizMechanics(agent: AgentSettings | undefined, mechanics: "choice" | "free"): AgentSettings {
	return { ...agent, tools: { ...agent?.tools, explain: mechanics === "free" } };
}

/** Compose the prober graph-tools toggle (wave 7): its own key in the
 *  agent section — never in the tool-toggles map (owner ruling). Absent =
 *  ON (the toggle discipline); the write is explicit either way, so an
 *  explicit-off record stays visible as stored. Pure — exported for tests. */
export function composeGraphTools(agent: AgentSettings | undefined, on: boolean): AgentSettings {
	return { ...agent, graphTools: { enabled: on } };
}

/** Compose: one slot's model/thinking override. Empty model = absent
 *  override (Default — falls to the factory pin); empty thinking = the
 *  tier keeps its resolved thinking budget. Per-field independence, same
 *  as the schema's ModelSlot. Pure — exported for tests. */
export function composeSlotModel(
	models: ModelsSettings | undefined,
	slot: ModelSlotName,
	provider: string,
	id: string,
	thinking: string,
): ModelsSettings {
	const prev = models?.[slot];
	const next = { ...models };
	if (!provider && !id && !thinking) {
		delete next[slot];
		return next;
	}
	next[slot] = {
		...(prev?.cacheRetention !== undefined ? { cacheRetention: prev.cacheRetention } : {}),
		...(provider && id ? { model: { provider, id } } : prev?.model ? { model: prev.model } : {}),
		...(thinking ? { thinkingLevel: thinking as ThinkingLevel } : {}),
	};
	return next;
}

/** Retention is slot-only; selecting Pi default removes the field entirely. */
export function composeSlotCacheRetention(models: ModelsSettings | undefined, slot: ModelSlotName, value: CacheRetention | undefined): ModelsSettings {
	const next = { ...models?.[slot] };
	if (value === undefined) delete next.cacheRetention;
	else next.cacheRetention = value;
	return { ...models, [slot]: next };
}

/** Compose: the search-engine preference. null = the explicit pin is
 *  REMOVED (auto-activation takes over — the schema's resting state).
 *  Pure — exported for tests. */
export function composeSearchEngine(
	agent: AgentSettings | undefined,
	engine: SearchEngineId | null,
): AgentSettings {
	if (engine === null) {
		if (!agent?.search) return { ...agent };
		const { search: _drop, ...rest } = agent;
		return { ...rest } as AgentSettings;
	}
	return { ...agent, search: { engine } };
}

/** Prompt sections in display order; Shared is deduplicated and last. */
export interface PromptSection {
	id: keyof PromptView | "shared";
	label: string;
	segments: PromptRow[];
}

/** Keep each agent's own assembly order, then list shared chunks once.
 *  Usage is derived from the API's actual per-agent membership, never a
 *  second copy of the runtime's Practice shared-fragment allowlist.
 *  Pure — exported for tests. */
export function sectionedSegments(view: PromptView): PromptSection[] {
	const agents = [
		{ id: "teacher", label: "Teacher" },
		{ id: "prober", label: "Prober" },
		{ id: "practice", label: "Practice" },
	] as const;
	const shared = new Map<string, SegmentInfo>();
	for (const { id } of agents) {
		for (const segment of view[id]) {
			if (segment.shared && !shared.has(segment.path)) shared.set(segment.path, segment);
		}
	}
	return [
		...agents.map(({ id, label }) => ({ id, label, segments: view[id].filter((s) => !s.shared) })),
		{
			id: "shared",
			label: "Shared",
			segments: [...shared.values()].map((segment) => {
				const users = agents.filter(({ id }) => view[id].some((s) => s.path === segment.path)).map(({ label }) => label);
				const usage = users.length > 1 ? `${users.slice(0, -1).join(", ")} and ${users.at(-1)}` : users[0];
				return { ...segment, usageHint: `Used by ${usage}` };
			}),
		},
	];
}

/** Compose: one prompt switch. on = explicit true; off = key REMOVED
 *  (absent = off is the schema's resting state; explicit false is the
 *  same thing but noisier). Pure — tests. */
export function composePromptSwitch(agent: AgentSettings | undefined, path: string, on: boolean): AgentSettings {
	const prompts = { ...agent?.prompts };
	if (on) prompts[path] = true;
	else delete prompts[path];
	return { ...agent, prompts };
}

/** The collapsed select look (owner: "the look of the collapsed menu is
 *  good") — now a button that opens the shared model-picker dropdown. */
function MenuTrigger({
	value,
	emptyLabel,
	ariaLabel,
	testid,
	open,
	onClick,
	widthClass,
	disabled,
	hint,
}: {
	value: string;
	hint?: string;
	/** What the trigger shows when there is no override ("Default"). */
	emptyLabel: string;
	ariaLabel: string;
	testid: string;
	open: boolean;
	onClick: () => void;
	/** Owner (2026-09-20): the thinking trigger is FIXED at the width the
	 *  Default state needs (values shifting it mid-edit shifted the row);
	 *  the model trigger takes the same width as a MINIMUM — its values
	 *  genuinely vary in length. */
	widthClass: string;
	/** The no-key search state grays the whole row; the trigger follows. */
	disabled?: boolean;
}) {
	const button = (
		<SettingsMenuTrigger
			value={value || emptyLabel}
			aria-label={ariaLabel}
			aria-expanded={open}
			data-testid={testid}
			onClick={() => {
				if (!disabled) onClick();
			}}
			unavailable={disabled}
			className={widthClass}
		/>
	);
	return hint ? <Hint label={hint}>{button}</Hint> : button;
}

/* The section's dropdowns all mount the shared MenuShell (fix wave chunk
 * B): portaled to document.body, fixed-anchored to the open trigger by
 * testid (the section's one-ref pattern), opening DOWN with the shell's
 * viewport cap and auto-flip. data-lh-menu rides the shell — the
 * outside-click contract's exemption mark. */

export function AgentSection({
	agent,
	fileAccessError,
	serverPlatform,
	models,
	graph,
	compaction,
	learner,
	onSectionChange,
	onAgentUpdate,
	onDeletePromptOverride,
	onModelsChange,
	onCompactionChange,
	onLearnerChange,
	onOpenProviders,
}: {
	agent: AgentSettings | undefined;
	fileAccessError?: string | null;
	serverPlatform?: string | null;
	/** The `models` section (slot pins — engine-level, PUT /api/settings/models). */
	models: ModelsSettings | undefined;
	/** The `graph` section — READ ONLY here: the graphTools row composes its
	 *  master switch (graph.enabled off dims + disables the row; the
	 *  effective gate is server-side, per-turn fresh). */
	graph: GraphSettings | undefined;
	/** The `compaction` section — its own PUT (the threshold is engine
	 *  behavior, not an agent-section key; owner round 14, Agent tab). */
	compaction: CompactionSettings | undefined;
	/** Optional `learner` section (review cadence and spacing intervals). */
	learner?: LearnerMemorySettings | undefined;
	/** Writes the composed WHOLE agent section (replace-PUT discipline). */
	onSectionChange: (next: AgentSettings, confirms?: (stored: AgentSettings) => boolean) => boolean | Promise<boolean>;
	/** Optional dialog-scoped serialized updater surviving tab unmount/remount. */
	onAgentUpdate?: (
		updater: (prev: AgentSettings | undefined) => AgentSettings,
		confirms?: (stored: AgentSettings) => boolean,
	) => Promise<boolean>;
	/** Order the override DELETE against Settings' full-record acknowledgements. */
	onDeletePromptOverride?: (path: string, remove: () => Promise<boolean>) => Promise<PromptDeleteOutcome>;
	/** Writes the composed models section (slots — replace-PUT discipline). */
	onModelsChange: (next: ModelsSettings) => void;
	/** Writes the whole compaction section (replace-PUT discipline). */
	onCompactionChange: (next: CompactionSettings) => boolean | Promise<boolean>;
	/** Writes the whole learner settings section (replace-PUT discipline). */
	onLearnerChange?: (next: LearnerMemorySettings) => boolean | Promise<boolean>;
	/** Navigates directly to the AI Providers section for search/provider key setup. */
	onOpenProviders?: () => void;
}) {
	const { catalog: body, failed: catalogFailed, refresh: refreshCatalog, forceRefresh: forceRefreshCatalog } = useModelCatalog();
	const catalog = body?.models;
	const catalogErrors = body?.catalogErrors;
	const slots = body?.slots;
	/** The live search state (/api/search) — the row's reason line. */
	const [folderInput, setFolderInput] = useState("");
	const [folderError, setFolderError] = useState<string | null>(null);
	const [search, setSearch] = useState<{ available: boolean; engine: string | null; reason: string } | null>(null);
	/** Which search engines have a key (/api/keys) — the no-keys-anywhere
	 *  state grays the row; per-engine marks ride the menu rows. */
	const [engineKeys, setEngineKeys] = useState<Partial<Record<SearchEngineId, boolean>>>({});
	const [prompts, setPrompts] = useState<PromptView | null>(null);
	const [promptListStatus, setPromptListStatus] = useState<"loading" | "ready" | "failed">("loading");
	const promptRead = useRef<AbortController | null>(null);
	const agentQueueRef = useRef<Promise<boolean>>(Promise.resolve(true));
	const agentQueuePendingRef = useRef(0);
	const latestAgent = useRef(agent);
	useEffect(() => {
		if (agentQueuePendingRef.current === 0) {
			latestAgent.current = agent;
		}
	}, [agent]);
	/** Serialized whole-section agent updater shared by role controls, tool
	 *  switches, prompt toggles, and BackgroundPolicyPanel so concurrent clicks
	 *  never compose from stale props or silently restore revoked restrictions. */
	const updateAgent = useCallback(
		(
			updater: (prev: AgentSettings | undefined) => AgentSettings,
			confirms?: (stored: AgentSettings) => boolean,
		): Promise<boolean> => {
			if (onAgentUpdate) return onAgentUpdate(updater, confirms);
			agentQueuePendingRef.current += 1;
			const run = async (): Promise<boolean> => {
				try {
					const base = latestAgent.current;
					const next = updater(base);
					const ok = await onSectionChange(next, confirms);
					if (ok) latestAgent.current = next;
					return ok;
				} finally {
					agentQueuePendingRef.current -= 1;
				}
			};
			const chained = agentQueueRef.current.then(run, run);
			agentQueueRef.current = chained;
			return chained;
		},
		[onAgentUpdate, onSectionChange],
	);
	const [openSegment, setOpenSegment] = useState<{ info: SegmentInfo; mode: "view" | "edit"; row: HTMLElement } | null>(null);
	const [switchPending, setSwitchPending] = useState(false);
	const switchingPrompt = useRef(false);
	const [switchError, setSwitchError] = useState<string | null>(null);
	/** One open dropdown for the whole section: which slot (or the search
	 *  row), which kind. */
	const [openMenu, setOpenMenu] = useState<{
		target: ModelSlotName | BackgroundModelRole | ConfigurableFallbackRole | "search";
		kind: "model" | "thinking" | "engine" | "cache" | "slot" | "fallback";
	} | null>(null);
	const [advancedModels, setAdvancedModels] = useState(false);
	const [roleModelsOpen, setRoleModelsOpen] = useState(false);
	const advancedModelsDetailsRef = useRef<HTMLDetailsElement | null>(null);
	const advancedSystemDetailsRef = useRef<HTMLDetailsElement | null>(null);
	const [workerConcurrencyError, setWorkerConcurrencyError] = useState<string | null>(null);
	const menuAnchorRef = useRef<HTMLDivElement & HTMLSpanElement>(null);
	const interactions = useInteractionLayers();
	const discovery = useSettingsDiscovery();

	useEffect(() => {
		const group = discovery?.revealRequest?.group;
		if (group === "agent-role-models") setRoleModelsOpen(true);
		if (group === "agent-advanced-models" && advancedModelsDetailsRef.current) {
			advancedModelsDetailsRef.current.open = true;
		}
		if (group === "agent-advanced-system" && advancedSystemDetailsRef.current) {
			advancedSystemDetailsRef.current.open = true;
		}
	}, [discovery?.revealRequest]);

	const refreshSearch = () =>
		fetch("/api/search")
			.then((r) => r.json())
			.then((body: { available: boolean; engine: string | null; reason: string }) => setSearch(body))
			.catch(() => setSearch(null));

	/** Re-read the prompt-segment view — the signal seam for the
	 *  2026-09-26 state-echo fix: the view's `enabled` flags DERIVE from
	 *  the settings record's agent switches (the toggle's truth lives
	 *  here, not in the `agent` prop), so an agent-section write must
	 *  re-read it or the toggle keeps painting its pre-write state until
	 *  a remount. Ignore out-of-order reads and retain the last good view
	 *  if a refresh fails. */
	const readPrompts = useCallback(async (background = false) => {
		promptRead.current?.abort();
		const request = new AbortController();
		promptRead.current = request;
		if (!background) setPromptListStatus("loading");
		try {
			const res = await fetch("/api/settings/prompts", { signal: request.signal });
			if (!res.ok) throw new Error(String(res.status));
			const body: PromptView = await res.json();
			if (request.signal.aborted) return;
			setPrompts(body);
			setPromptListStatus("ready");
		} catch {
			if (!request.signal.aborted && !background) setPromptListStatus("failed");
		}
	}, []);

	// The shared catalog seeds the first frame and refreshes per mount and
	// keys/models signal. Settings props still own saved selections/levels.
	useSettingsSaved((section) => {
		// THE state-echo root cause: the prompt switches write through the
		// agent section, but this view (the toggles' truth) never re-read —
		// the settings-saved law (every reader re-reads) was missing this
		// one reader.
		if (section === "agent" && !switchingPrompt.current) void readPrompts();
	});

	useEffect(() => {
		void readPrompts();
		fetch("/api/keys")
			.then((r) => r.json())
			.then((body: { keys: { id: string; present: boolean }[] }) => {
				const present: Partial<Record<SearchEngineId, boolean>> = {};
				for (const { id, envVar } of SEARCH_ENGINES) {
					present[id] = body.keys.some((k) => k.id === envVar && k.present);
				}
				setEngineKeys(present);
			})
			.catch(() => {});
		return () => promptRead.current?.abort();
	}, [readPrompts]);

	// The reason line re-reads /api/search AFTER an engine write lands —
	// the write updates the `agent` prop (the dialog's record mirror), so
	// keying on the pin avoids the race where the fetch beat the PUT and
	// the hint contradicted the trigger it sits under.
	useEffect(() => {
		refreshSearch();
	}, [agent?.search?.engine]);

	// The dropdown contract (the chat model selector's, mirrored): any
	// click outside the open menu — or an Esc — closes it. Esc is CLAIMED
	// with stopPropagation so the settings dialog behind does NOT also
	// close. A pointerdown on the backdrop is left for the dialog (its own
	// click closes everything); a click inside the dialog just closes us.
	useEffect(() => {
		if (openMenu === null) return;
		const onPointerDown = (e: PointerEvent) => {
			const menuEl =
				openMenu.target === "search"
					? document.querySelector<HTMLElement>('[data-testid="search-engine-menu"]')
					: document.querySelector<HTMLElement>(
							`[data-testid="slot-${openMenu.kind}-menu-${openMenu.target}"], [data-testid="role-${openMenu.kind}-menu-${openMenu.target}"]`,
						);
			if (!interactions.isElementEligible(menuEl)) return;
			const target = e.target as Node;
			if (menuAnchorRef.current?.contains(target)) return;
			if (target instanceof Element && target.closest("[data-lh-menu]")) return;
			if (target instanceof Element && target.closest('[role="dialog"]')) {
				setOpenMenu(null);
			}
			// else: outside the dialog — the dialog's own close handles it.
		};
		document.addEventListener("pointerdown", onPointerDown);
		return () => document.removeEventListener("pointerdown", onPointerDown);
	}, [openMenu, interactions]);

	async function switchSegment(path: string, on: boolean) {
		if (switchingPrompt.current || promptListStatus !== "ready") return;
		switchingPrompt.current = true;
		setSwitchPending(true);
		setSwitchError(null);
		let saved = false;
		try {
			saved = await updateAgent((prev) => composePromptSwitch(prev, path, on), stored => (stored.prompts?.[path] === true) === on);
		} catch {
			// A rejected write is handled below just like a negative acknowledgement.
		} finally {
			if (saved) {
				// Only the acknowledged version changes; don't clear/dim the list
				// while its ordinary canonical refresh catches up.
				const update = (segments: SegmentInfo[]) => segments.map(s => s.path === path ? { ...s, enabled: on } : s);
				setPrompts(view => view && { teacher: update(view.teacher), prober: update(view.prober), practice: update(view.practice) });
			} else setSwitchError(path);
			switchingPrompt.current = false;
			void readPrompts(saved);
			setSwitchPending(false);
		}
	}

	async function saveSegment(path: string, text: string, writeText: boolean): Promise<PromptSaveOutcome> {
		try {
			if (writeText) {
				const res = await fetch(`/api/settings/prompts/${path}`, {
					method: "PUT",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ text }),
				});
				if (!res.ok) return "save-failed";
			}
		} catch {
			return "save-failed";
		}
		// Keep save-and-activate: the switch write must follow the file write.
		// Report partial success separately so retry needn't rewrite the file.
		try {
			// A mirrored ON is not proof: the route can clear it (e.g. on
			// deletion). Require the switch in the actual write acknowledgement.
			const saved = await updateAgent((prev) => composePromptSwitch(prev, path, true), stored => stored.prompts?.[path] === true);
			return saved ? "saved" : "activation-failed";
		} catch {
			return "activation-failed";
		} finally {
			void readPrompts();
		}
	}

	async function deleteSegment(path: string): Promise<PromptDeleteOutcome> {
		let outcome: PromptDeleteOutcome = "delete-failed";
		try {
			const remove = async () => (await fetch(`/api/settings/prompts/${path}`, { method: "DELETE" })).ok;
			outcome = onDeletePromptOverride ? await onDeletePromptOverride(path, remove) : await remove() ? "deleted" : "delete-failed";
		} catch {
			// The same UI handles rejected requests and non-OK responses.
		}
		if (outcome !== "settings-busy") void readPrompts();
		return outcome;
	}

		/** The search-engine menu row — label + the quiet live-key mark. */
	const engineOption = (
		id: SearchEngineId | "auto",
		label: string,
		active: boolean,
		live: boolean | null,
		onPick: () => void,
	) => (
		<button
			key={id}
			type="button"
			data-testid={`engine-option-${id}`}
			onClick={onPick}
			className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-muted ${
				active ? "bg-muted/60 text-card-foreground" : "text-card-foreground"
			}`}
		>
			<span>{label}</span>
			<span className="text-muted-foreground">
				{live === null ? (active && <span aria-hidden>✓</span>) : live ? <span aria-hidden>✓ key</span> : <span aria-hidden>· no key</span>}
			</span>
		</button>
	);


	// Resolved through the SAME core resolver the server's effective
	// settings use (the GraphSection precedent): the hint and placeholder
	// report exactly the number the trigger waits for.
	const resolvedAgent = resolveSettings(agent === undefined ? null : { version: 1, agent }).agent;
	const resolvedCompaction = resolveSettings(
		compaction === undefined ? null : { version: 1, compaction },
	).compaction;
	void learner;
	void onLearnerChange;

	return (
		<>
			<SettingsGroup label="Study Tools" testid="group-tools">
				{(() => {
					const graphOn = graph?.enabled ?? false;
					return (
						<SettingsRow
							label="Knowledge Graph memory"
							hint={graphOn ? "Lets the tutor consult your Knowledge Graph between sessions" : "Graph is disabled"}
							testid="graph-tools-row"
							settingId="agent.graph-tools"
							dimmed={!graphOn}
							reset={{
								active: (agent?.graphTools?.enabled ?? true) !== true,
								defaultLabel: "On",
								onReset: () => { void updateAgent((prev) => composeGraphTools(prev, true)); },
							}}
						>
							<Toggle
								checked={agent?.graphTools?.enabled ?? true}
								disabled={!graphOn}
								label="graph tools"
								onChange={(on) => updateAgent((prev) => composeGraphTools(prev, on))}
							/>
						</SettingsRow>
					);
				})()}
				{(() => {
					const free = agent?.tools?.explain === true;
					return (
						<SettingsRow
							label="Quizzing style"
							hint="How your tutor checks understanding during lessons"
							testid="quiz-mechanics-row"
							settingId="agent.quiz-mechanics"
							reset={{
								active: free,
								defaultLabel: "Multiple choice",
								onReset: () => { void updateAgent((prev) => composeQuizMechanics(prev, "choice")); },
							}}
						>
							<SettingsSegmentedControl label="Quizzing mechanics" testidPrefix="quiz-mechanics"
								options={[{ value: "choice", label: "Multiple choice" }, { value: "free", label: "Explain in your own words" }]}
								value={free ? "free" : "choice"} onChange={(next) => updateAgent((prev) => composeQuizMechanics(prev, next))} />
						</SettingsRow>
					);
				})()}
				{TOGGLE_TOOLS.map((id) => {
					const anySearchKey = SEARCH_ENGINES.some(({ id: eid }) => engineKeys[eid] === true);
					const researchNeedsKey = id === "research" && search !== null && !anySearchKey;
					return (
						<SettingsRow
							key={id}
							label={TOOL_META[id].label}
							hint={
								researchNeedsKey ? (
									<span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
										<span className="inline-flex items-center rounded-full border border-[#f59e0b]/45 bg-[#f59e0b]/12 px-2 py-0.5 text-[11px] font-medium text-[#f59e0b]">
											Unavailable until configured
										</span>
										<span>Add a search API key to enable web research.</span>
										{onOpenProviders && (
											<button
												type="button"
												data-testid="web-research-setup-link"
												onClick={onOpenProviders}
												className="font-medium text-foreground underline underline-offset-2 hover:opacity-80"
											>
												Open AI Providers →
											</button>
										)}
									</span>
								) : (
									TOOL_META[id].hint
								)
							}
							testid={`tool-row-${id}`}
						>
							<Toggle
								checked={researchNeedsKey ? false : (agent?.tools?.[id] ?? true)}
								disabled={researchNeedsKey}
								muted={researchNeedsKey}
								label={`tool ${id}`}
								onChange={(on) => updateAgent((prev) => composeTool(prev, id, on))}
							/>
						</SettingsRow>
					);
				})}
				{(() => {
					const engine = agent?.search?.engine ?? null;
					const anyKey = SEARCH_ENGINES.some(({ id }) => engineKeys[id] === true);
					// Hide Search engine selector when no search key is configured yet so Web research setup isn't duplicated
					if (search !== null && !anyKey) return null;
					const open = openMenu?.target === "search";
					const searchHint = search?.reason;
					return (
						<SettingsRow
							label="Search engine"
							hint={searchHint}
							testid="search-engine-row"
							dimmed={!anyKey}
						>
							<span ref={open ? menuAnchorRef : undefined} className="relative flex items-center gap-2">
								<MenuTrigger
									value={SEARCH_ENGINES.find(({ id }) => id === engine)?.label ?? ""}
									emptyLabel="Automatic"
									ariaLabel="Search engine"
									testid="search-engine-trigger"
									open={open}
									onClick={() => setOpenMenu(open ? null : { target: "search", kind: "engine" })}
									widthClass="min-w-24"
									disabled={!anyKey}
								/>
								{open && (
									<MenuShell
										preferredSide="down"
											anchorTestid="search-engine-trigger"
										testid="search-engine-menu"
										onClose={() => { setOpenMenu(null); return "closed"; }}
										menuClass="flex w-[min(11rem,calc(100vw-1rem))] flex-col gap-0.5 rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
									>
										{engineOption("auto", "Automatic", engine === null, null, () => {
											void updateAgent((prev) => composeSearchEngine(prev, null));
											setOpenMenu(null);
										})}
										{SEARCH_ENGINES.map(({ id, label }) =>
											engineOption(id, label, engine === id, engineKeys[id] ?? false, () => {
												void updateAgent((prev) => composeSearchEngine(prev, id));
												setOpenMenu(null);
											}),
										)}
									</MenuShell>
								)}
							</span>
						</SettingsRow>
					);
				})()}
			</SettingsGroup>

			<SettingsGroup label="AI Models" testid="group-models">
				<p className="text-xs text-muted-foreground leading-relaxed">
					Choose which AI models power your tutor, fast assistants, and PDF reader, and adjust reasoning depth.
				</p>
				<div className="hidden sm:flex items-center justify-end gap-2 pr-0.5 text-[11px] font-medium text-muted-foreground">
					<span className="min-w-28 text-left">Model</span>
					<span className="w-20 text-left">Thinking</span>
					{advancedModels && <span className="w-40 text-left">Cache</span>}
				</div>
				{catalogFailed && <p role="alert" className="text-xs text-error">Model catalog could not be loaded. Check the connection and retry. <button type="button" className="underline" onClick={refreshCatalog}>Retry</button></p>}
				{catalogErrors && Object.entries(catalogErrors).map(([providerId, msg]) => (
					<p key={providerId} role="alert" data-testid={`catalog-error-${providerId}`} className="text-xs text-error">
						{msg} (showing last known models) <button type="button" className="underline" onClick={() => void forceRefreshCatalog(providerId)}>Refresh models</button>
					</p>
				))}
				{MODEL_SLOTS.map((slot) => {
					const override = models?.[slot];
					const modelId = override?.model?.id ?? "";
					const provider = override?.model?.provider ?? "";
					const thinking = override?.thinkingLevel ?? "";
					const pin = slots?.[slot];
					const coord = override?.model ?? pin?.model;
					const chosen = coord ? catalog?.find((m) => m.id === coord.id && m.provider === coord.provider) : undefined;
					const levels = chosen ? chosen.supportedLevels : THINKING_LEVELS;
					const thisMenuOpen = openMenu?.target === slot ? openMenu.kind : null;
					return (
						<SettingsRow
							key={slot}
							label={SLOT_META[slot].label}
							hint={SLOT_META[slot].roster}
							testid={`slot-row-${slot}`}
						>
							<span
								ref={thisMenuOpen ? menuAnchorRef : undefined}
								className={`relative flex flex-wrap sm:flex-nowrap items-center gap-2 ${advancedModels ? "shrink-0" : ""}`}
							>
								{slot !== "strong" && <><ChatGPTBackgroundAccess provider={coord?.provider} /><NativeSubscriptionBackgroundAccess provider={coord?.provider} /></>}
								<MenuTrigger
									value={modelId ? prettyModel(modelId) : ""}
									hint={modelId ? `${provider}:${modelId}` : undefined}
									emptyLabel="Choose model"
									ariaLabel={`${SLOT_META[slot].label} model`}
									testid={`slot-model-${slot}`}
									open={thisMenuOpen === "model"}
									onClick={() => setOpenMenu(thisMenuOpen === "model" ? null : { target: slot, kind: "model" })}
									widthClass="min-w-28"
								/>
								<MenuTrigger
									value={thinking || (chosen ? defaultOrderLevel(levels) : "")}
									emptyLabel="Auto"
									ariaLabel={`${SLOT_META[slot].label} thinking`}
									testid={`slot-thinking-${slot}`}
									open={thisMenuOpen === "thinking"}
									onClick={() => setOpenMenu(thisMenuOpen === "thinking" ? null : { target: slot, kind: "thinking" })}
									widthClass="w-20"
								/>
								{advancedModels && <MenuTrigger
									value={cacheRetentionLabel(override?.cacheRetention)}
									emptyLabel="Cache: default"
									ariaLabel={`${SLOT_META[slot].label} cache retention`}
									testid={`slot-cache-${slot}`}
									open={thisMenuOpen === "cache"}
									disabled={!override?.model}
									onClick={() => setOpenMenu(thisMenuOpen === "cache" ? null : { target: slot, kind: "cache" })}
									widthClass="w-40"
								/>}
								{advancedModels && thisMenuOpen === "cache" && <MenuShell
									preferredSide="down"
									anchorTestid={`slot-cache-${slot}`}
									testid={`slot-cache-menu-${slot}`}
									onClose={() => { setOpenMenu(null); return "closed"; }}
									menuClass="flex w-[min(20rem,calc(100vw-1rem))] flex-col gap-0.5 rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
								>
									<CacheRetentionMenu value={override?.cacheRetention} onPick={(value) => {
										onModelsChange(composeSlotCacheRetention(models, slot, value));
										setOpenMenu(null);
									}} />
								</MenuShell>}
								{thisMenuOpen === "model" && (
									<MenuShell
										preferredSide="down"
											anchorTestid={`slot-model-${slot}`}
										testid={`slot-model-menu-${slot}`}
										onClose={() => { setOpenMenu(null); return "closed"; }}
										menuClass="flex w-[min(22rem,calc(100vw-1rem))] flex-col overflow-hidden rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
									>
										<ModelMenuList
											models={catalog ?? undefined}
											effectiveId={modelId}
											effectiveProvider={provider}
											vision={slot === "vision"}
											favorites={models?.favorites}
											onToggleFavorite={(entry) => onModelsChange(composeFavoriteModelToggle(models, entry))}
											onPick={(entry) => {
												const next = populateLevel(thinking || undefined, entry.supportedLevels);
												onModelsChange(composeSlotModel(models, slot, entry.provider, entry.id, next));
												setOpenMenu(null);
											}}
											footer={
												catalog && catalog.length === 0
													? "No models — add an AI provider key in AI Providers"
													: "Used for this study role"
											}
										/>
									</MenuShell>
								)}
								{thisMenuOpen === "thinking" && (
									<MenuShell
										preferredSide="down"
											anchorTestid={`slot-thinking-${slot}`}
										testid={`slot-thinking-menu-${slot}`}
										onClose={() => { setOpenMenu(null); return "closed"; }}
										menuClass="flex w-[min(11rem,calc(100vw-1rem))] flex-col gap-0.5 rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
									>
										<ThinkingMenuList
											levels={levels.map(String)}
											effectiveLevel={thinking || (chosen ? defaultOrderLevel(levels) : undefined)}
											onPick={(level) => {
												onModelsChange(composeSlotModel(models, slot, provider, modelId, level));
												setOpenMenu(null);
											}}
										/>
									</MenuShell>
								)}
							</span>
						</SettingsRow>
					);
				})}

				{/* Styled Disclosure: Optional Per-Assistant Model Overrides */}
				<div className="pt-1">
					<button
						type="button"
						data-testid="role-models-toggle"
						aria-expanded={roleModelsOpen}
						onClick={() => { setRoleModelsOpen((v) => !v); setOpenMenu(null); }}
						className="flex min-h-10 w-full items-center justify-between gap-2 rounded-xl border border-border/70 bg-background/50 px-3.5 py-2 text-left text-xs font-medium text-foreground transition-colors hover:bg-accent/40"
					>
						<span>Customize individual study &amp; exam assistants</span>
						<ChevronDownIcon className={cn("size-4 shrink-0 text-muted-foreground transition-transform", roleModelsOpen && "rotate-180")} />
					</button>
					{roleModelsOpen && (
						<div data-testid="exam-role-models" className="mt-2 flex flex-col gap-2 rounded-xl border border-border/60 bg-muted/20 p-3">
							<p className="text-xs text-muted-foreground">
								Each background and study assistant inherits its slot above by default. Override any role or configure ordered fallback models below.
							</p>
							{BACKGROUND_MODEL_ROLES.map((role) => {
								const override = agent?.models?.[role];
								const defaultSlot = ROLE_SLOT[role];
								const activeSlot = override?.slot ?? defaultSlot;
								const explicitModel = override?.model;
								const coord = explicitModel ?? slots?.[activeSlot]?.model;
								const chosen = coord ? catalog?.find((m) => m.id === coord.id && m.provider === coord.provider) : undefined;
								const levels = chosen ? chosen.supportedLevels : THINKING_LEVELS;
								const roleMenu = openMenu?.target === role ? openMenu.kind : null;
								const canConfigureFallback = (CONFIGURABLE_FALLBACK_ROLES as readonly string[]).includes(role);
								const fallbacks = canConfigureFallback ? (agent?.backgroundPolicy?.fallbacks?.[role] ?? []) : [];
								const fallbackCatalog = catalog ? catalog.filter((m) => m.provider !== ANTIGRAVITY_PROVIDER) : undefined;
								const meta = ROLE_META[role];
								const modeLabel = explicitModel
									? prettyModel(explicitModel.id)
									: override?.slot
										? `${SLOT_META[override.slot].label}`
										: `Default (${SLOT_META[defaultSlot].label})`;
								return (
									<SettingsRow
										key={role}
										label={meta.label}
										hint={meta.hint}
										testid={`role-row-${role}`}
									>
										<div
											ref={roleMenu ? menuAnchorRef : undefined}
											className="relative flex flex-col items-end gap-1.5"
										>
											<span className="flex flex-wrap items-center justify-end gap-1.5">
												<MenuTrigger
													value={override?.slot ? SLOT_META[override.slot].label : ""}
													emptyLabel={explicitModel ? "Custom" : `Default (${SLOT_META[defaultSlot].label})`}
													ariaLabel={`${meta.label} slot`}
													testid={`role-slot-${role}`}
													open={roleMenu === "slot"}
													onClick={() => setOpenMenu(roleMenu === "slot" ? null : { target: role, kind: "slot" })}
													widthClass="min-w-28"
												/>
												<MenuTrigger
													value={explicitModel ? prettyModel(explicitModel.id) : ""}
													hint={explicitModel ? `${explicitModel.provider}:${explicitModel.id}` : modeLabel}
													emptyLabel="Specific model…"
													ariaLabel={`${meta.label} model`}
													testid={`role-model-${role}`}
													open={roleMenu === "model"}
													onClick={() => setOpenMenu(roleMenu === "model" ? null : { target: role, kind: "model" })}
													widthClass="min-w-28"
												/>
												<MenuTrigger
													value={override?.thinkingLevel ?? ""}
													emptyLabel="Auto"
													ariaLabel={`${meta.label} thinking`}
													testid={`role-thinking-${role}`}
													open={roleMenu === "thinking"}
													onClick={() => setOpenMenu(roleMenu === "thinking" ? null : { target: role, kind: "thinking" })}
													widthClass="w-20"
												/>
												{canConfigureFallback && fallbacks.length < MAX_ROLE_FALLBACKS && (
													<button
														type="button"
														data-testid={`role-add-fallback-${role}`}
														onClick={() => setOpenMenu(roleMenu === "fallback" ? null : { target: role, kind: "fallback" })}
														className="min-h-8 rounded-md border border-border/70 px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
													>
														+ Fallback
													</button>
												)}
												{override && (
													<button
														type="button"
														data-testid={`role-reset-${role}`}
														onClick={() => {
															void updateAgent((prev) => composeRoleOverride(prev, role, null));
															setOpenMenu(null);
														}}
														className="rounded-sm px-1.5 py-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
													>
														Reset
													</button>
												)}
											</span>
											{canConfigureFallback && fallbacks.length > 0 && (
												<div className="flex flex-wrap justify-end gap-1" data-testid={`role-fallbacks-${role}`}>
													{fallbacks.map((fb, idx) => (
														<span
															key={`${fb.provider}:${fb.id}`}
															className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-background/80 px-2 py-0.5 text-[11px] text-muted-foreground"
														>
															<span>#{idx + 1} {fb.provider}/{prettyModel(fb.id)}</span>
															<button
																type="button"
																aria-label={`Remove fallback ${fb.provider} ${fb.id}`}
																onClick={() => {
																	void updateAgent((prev) =>
																		composeBackgroundPolicy(prev, (bp) => {
																			const nextFallbacks = { ...(bp.fallbacks ?? {}) };
																			const remaining = (nextFallbacks[role] ?? []).filter(
																				(entry) => !(entry.provider === fb.provider && entry.id === fb.id),
																			);
																			if (remaining.length) nextFallbacks[role] = remaining;
																			else delete nextFallbacks[role];
																			return { ...bp, fallbacks: nextFallbacks };
																		}),
																	);
																}}
																className="ml-0.5 text-muted-foreground hover:text-destructive"
															>
																×
															</button>
														</span>
													))}
												</div>
											)}
											{roleMenu === "slot" && (
												<MenuShell
													preferredSide="down"
													anchorTestid={`role-slot-${role}`}
													testid={`role-slot-menu-${role}`}
													onClose={() => { setOpenMenu(null); return "closed"; }}
													menuClass="flex w-[min(14rem,calc(100vw-1rem))] flex-col gap-0.5 rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
												>
													<button
														type="button"
														onClick={() => {
															void updateAgent((prev) => composeRoleOverride(prev, role, prev?.models?.[role]?.thinkingLevel ? { thinkingLevel: prev.models[role]!.thinkingLevel } : null));
															setOpenMenu(null);
														}}
														className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left hover:bg-muted"
													>
														<span>Default ({SLOT_META[defaultSlot].label})</span>
														{!override?.slot && !explicitModel && <span aria-hidden>✓</span>}
													</button>
													{MODEL_SLOTS.map((slotName) => (
														<button
															key={slotName}
															type="button"
															onClick={() => {
																void updateAgent((prev) => composeRoleOverride(prev, role, {
																	slot: slotName,
																	...(prev?.models?.[role]?.thinkingLevel ? { thinkingLevel: prev.models[role]!.thinkingLevel } : {}),
																}));
																setOpenMenu(null);
															}}
															className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left hover:bg-muted"
														>
															<span>{SLOT_META[slotName].label}</span>
															{override?.slot === slotName && !explicitModel && <span aria-hidden>✓</span>}
														</button>
													))}
												</MenuShell>
											)}
											{roleMenu === "model" && (
												<MenuShell
													preferredSide="down"
													anchorTestid={`role-model-${role}`}
													testid={`role-model-menu-${role}`}
													onClose={() => { setOpenMenu(null); return "closed"; }}
													menuClass="flex w-[min(22rem,calc(100vw-1rem))] flex-col overflow-hidden rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
												>
													<ModelMenuList
														models={catalog ?? undefined}
														effectiveId={explicitModel?.id ?? ""}
														effectiveProvider={explicitModel?.provider ?? ""}
														vision={Boolean(meta.vision)}
														favorites={models?.favorites}
														onToggleFavorite={(entry) => onModelsChange(composeFavoriteModelToggle(models, entry))}
														onPick={(entry) => {
															const nextLevel = populateLevel(override?.thinkingLevel, entry.supportedLevels);
															void updateAgent((prev) => composeRoleOverride(prev, role, {
																model: { provider: entry.provider, id: entry.id },
																...(nextLevel ? { thinkingLevel: nextLevel as ThinkingLevel } : {}),
															}));
															setOpenMenu(null);
														}}
														footer={role === "examGrader" ? "Choose a vision-capable model for handwritten GoodNotes PDFs" : "Overrides the slot for this role only"}
													/>
												</MenuShell>
											)}
											{canConfigureFallback && roleMenu === "fallback" && (
												<MenuShell
													preferredSide="down"
													anchorTestid={`role-add-fallback-${role}`}
													testid={`role-fallback-menu-${role}`}
													onClose={() => { setOpenMenu(null); return "closed"; }}
													menuClass="flex w-[min(22rem,calc(100vw-1rem))] flex-col overflow-hidden rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
												>
													<ModelMenuList
														models={fallbackCatalog}
														effectiveId=""
														effectiveProvider=""
														vision={Boolean(meta.vision)}
														favorites={models?.favorites}
														onToggleFavorite={(entry) => onModelsChange(composeFavoriteModelToggle(models, entry))}
														onPick={(entry) => {
															void updateAgent((prev) =>
																composeBackgroundPolicy(prev, (bp) => {
																	const existing = bp.fallbacks?.[role] ?? [];
																	if (existing.some((f) => f.provider === entry.provider && f.id === entry.id)) {
																		return bp;
																	}
																	const nextList = [
																		...existing,
																		{ provider: entry.provider, id: entry.id },
																	].slice(0, MAX_ROLE_FALLBACKS);
																	return {
																		...bp,
																		fallbacks: { ...(bp.fallbacks ?? {}), [role]: nextList },
																	};
																}),
															);
															setOpenMenu(null);
														}}
														footer="Only allowed non-CLI providers can run as fallbacks"
													/>
												</MenuShell>
											)}
											{roleMenu === "thinking" && (
												<MenuShell
													preferredSide="down"
													anchorTestid={`role-thinking-${role}`}
													testid={`role-thinking-menu-${role}`}
													onClose={() => { setOpenMenu(null); return "closed"; }}
													menuClass="flex w-[min(11rem,calc(100vw-1rem))] flex-col gap-0.5 rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
												>
													<ThinkingMenuList
														levels={levels.map(String)}
														effectiveLevel={override?.thinkingLevel}
														onPick={(level) => {
															void updateAgent((prev) => composeRoleOverride(prev, role, {
																...(prev?.models?.[role]?.slot ? { slot: prev.models[role]!.slot } : {}),
																...(prev?.models?.[role]?.model ? { model: prev.models[role]!.model } : {}),
																thinkingLevel: level as ThinkingLevel,
															}));
															setOpenMenu(null);
														}}
													/>
												</MenuShell>
											)}
										</div>
									</SettingsRow>
								);
							})}
							{(() => {
								const pdfFallbacks = agent?.backgroundPolicy?.fallbacks?.pdfReader ?? [];
								const pdfMenu = openMenu?.target === "pdfReader" ? openMenu.kind : null;
								const fallbackCatalog = catalog ? catalog.filter((m) => m.provider !== ANTIGRAVITY_PROVIDER) : undefined;
								return (
									<SettingsRow
										label="PDF & Document Reader"
										hint="Uses the PDF & Diagrams slot (Vision). Configure ordered vision-capable fallback models below."
										testid="role-row-pdfReader"
									>
										<div
											ref={pdfMenu ? menuAnchorRef : undefined}
											className="relative flex flex-col items-end gap-1.5"
										>
											<span className="flex flex-wrap items-center justify-end gap-1.5">
												<span className="text-xs text-muted-foreground">Primary: {SLOT_META.vision.label}</span>
												{pdfFallbacks.length < MAX_ROLE_FALLBACKS && (
													<button
														type="button"
														data-testid="role-add-fallback-pdfReader"
														onClick={() => setOpenMenu(pdfMenu === "fallback" ? null : { target: "pdfReader", kind: "fallback" })}
														className="min-h-8 rounded-md border border-border/70 px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
													>
														+ Fallback
													</button>
												)}
											</span>
											{pdfFallbacks.length > 0 && (
												<div className="flex flex-wrap justify-end gap-1" data-testid="role-fallbacks-pdfReader">
													{pdfFallbacks.map((fb, idx) => (
														<span
															key={`${fb.provider}:${fb.id}`}
															className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-background/80 px-2 py-0.5 text-[11px] text-muted-foreground"
														>
															<span>#{idx + 1} {fb.provider}/{prettyModel(fb.id)}</span>
															<button
																type="button"
																aria-label={`Remove fallback ${fb.provider} ${fb.id}`}
																onClick={() => {
																	void updateAgent((prev) =>
																		composeBackgroundPolicy(prev, (bp) => {
																			const nextFallbacks = { ...(bp.fallbacks ?? {}) };
																			const remaining = (nextFallbacks.pdfReader ?? []).filter(
																				(entry) => !(entry.provider === fb.provider && entry.id === fb.id),
																			);
																			if (remaining.length) nextFallbacks.pdfReader = remaining;
																			else delete nextFallbacks.pdfReader;
																			return { ...bp, fallbacks: nextFallbacks };
																		}),
																	);
																}}
																className="ml-0.5 text-muted-foreground hover:text-destructive"
															>
																×
															</button>
														</span>
													))}
												</div>
											)}
											{pdfMenu === "fallback" && (
												<MenuShell
													preferredSide="down"
													anchorTestid="role-add-fallback-pdfReader"
													testid="role-fallback-menu-pdfReader"
													onClose={() => { setOpenMenu(null); return "closed"; }}
													menuClass="flex w-[min(22rem,calc(100vw-1rem))] flex-col overflow-hidden rounded-xl border border-border bg-card p-2 text-xs shadow-xl"
												>
													<ModelMenuList
														models={fallbackCatalog}
														effectiveId=""
														effectiveProvider=""
														vision={true}
														favorites={models?.favorites}
														onToggleFavorite={(entry) => onModelsChange(composeFavoriteModelToggle(models, entry))}
														onPick={(entry) => {
															void updateAgent((prev) =>
																composeBackgroundPolicy(prev, (bp) => {
																	const existing = bp.fallbacks?.pdfReader ?? [];
																	if (existing.some((f) => f.provider === entry.provider && f.id === entry.id)) {
																		return bp;
																	}
																	const nextList = [
																		...existing,
																		{ provider: entry.provider, id: entry.id },
																	].slice(0, MAX_ROLE_FALLBACKS);
																	return {
																		...bp,
																		fallbacks: { ...(bp.fallbacks ?? {}), pdfReader: nextList },
																	};
																}),
															);
															setOpenMenu(null);
														}}
														footer="Only allowed vision-capable models can run as PDF fallbacks"
													/>
												</MenuShell>
											)}
										</div>
									</SettingsRow>
								);
							})()}
						</div>
					)}
				</div>

				{/* Collapsed Advanced Model Settings (keeps catalog refresh, cache retention & worker concurrency tidy) */}
				<details ref={advancedModelsDetailsRef} className="group rounded-xl border border-border/60 bg-background/40 overflow-hidden">
					<summary className="flex min-h-10 cursor-pointer list-none items-center justify-between gap-2 px-3.5 py-2 text-xs font-medium text-muted-foreground hover:bg-accent/40 hover:text-foreground [&::-webkit-details-marker]:hidden">
						<span>Advanced model settings</span>
						<ChevronDownIcon className="size-4 shrink-0 transition-transform group-open:rotate-180" />
					</summary>
					<div className="border-t border-border/50 px-3.5 py-3 flex flex-col gap-2.5">
						<div className="flex items-center justify-between gap-2">
							<span className="text-xs text-muted-foreground">Prompt cache retention controls</span>
							<button
								type="button"
								data-testid="models-advanced"
								aria-expanded={advancedModels}
								onClick={() => { setAdvancedModels(!advancedModels); setOpenMenu(null); }}
								className="rounded-md border border-border px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent"
							>
								{advancedModels ? "Hide cache column" : "Show cache column"}
							</button>
						</div>
						<ModelCatalogRefreshRow />
						<SettingsRow
							label="Concurrent worker requests"
							hint="Maximum simultaneous background-worker model requests. Direct conversations are not limited."
							testid="worker-request-concurrency-row"
							settingId="agent.worker-concurrency"
							reset={{
								active: agent?.workerRequestConcurrency !== undefined && resolvedAgent.workerRequestConcurrency !== 8,
								defaultLabel: "8",
								onReset: () => {
									void updateAgent((prev) => {
										const next = composeWorkerRequestConcurrency(prev, "");
										return next.ok ? next.settings : (prev ?? {});
									});
								},
							}}
						>
							<div
								className="flex flex-col items-end gap-1"
								onChangeCapture={() => setWorkerConcurrencyError(null)}
								onBlurCapture={(event) => {
									if (event.target instanceof HTMLInputElement && event.target.validity.badInput) {
										event.stopPropagation();
										setWorkerConcurrencyError("Enter a positive, safely representable whole number.");
									}
								}}
							>
								<CommitInput
									type="number"
									min={1}
									step={1}
									value={String(agent?.workerRequestConcurrency ?? "")}
									placeholder={String(resolvedAgent.workerRequestConcurrency)}
									ariaLabel="Concurrent worker requests"
									testid="input-worker-request-concurrency"
									onCommit={(value) => {
										const probe = composeWorkerRequestConcurrency(latestAgent.current, value);
										setWorkerConcurrencyError(probe.ok ? null : probe.error);
										if (!probe.ok) return false;
										return updateAgent((prev) => {
											const next = composeWorkerRequestConcurrency(prev, value);
											return next.ok ? next.settings : (prev ?? {});
										});
									}}
								/>
								{workerConcurrencyError && <p role="alert" className="text-xs text-error">{workerConcurrencyError}</p>}
							</div>
						</SettingsRow>
					</div>
				</details>
			</SettingsGroup>

			<BackgroundPolicyPanel
				agent={agent}
				providers={body?.providers ?? []}
				onSectionChange={onSectionChange}
				onAgentUpdate={updateAgent}
			/>

			{/* Collapsed Developer & Power-User Controls (File Access, Token Compaction & System Prompts) */}
			<details ref={advancedSystemDetailsRef} className="group mt-5 rounded-xl border border-border/60 bg-background/40 overflow-hidden">
				<summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-4 py-2.5 text-xs font-medium text-muted-foreground hover:bg-accent/40 hover:text-foreground [&::-webkit-details-marker]:hidden">
					<span>Advanced: Server Folders, Context &amp; System Prompts</span>
					<ChevronDownIcon className="size-4 shrink-0 transition-transform group-open:rotate-180" />
				</summary>
				<div className="border-t border-border/50 px-4 py-4 space-y-5">
					{(() => {
						const folders = agent?.fileAccess?.folders ?? [];
						const restricted = Boolean(fileAccessError) || agent?.fileAccess?.restricted === true;
						const isLocalDesktop =
							typeof window !== "undefined" &&
							Boolean(window.lh?.getPathForFile) &&
							!window.lh?.isRemoteMode;
						const isServerPosix = serverPlatform ? serverPlatform !== "win32" : false;
						const isServerWindows = serverPlatform === "win32";
						const serverOsLabel =
							serverPlatform === "darwin"
								? "macOS"
								: serverPlatform === "win32"
									? "Windows"
									: serverPlatform
										? "Linux"
										: "server";
						const pathExample = isServerWindows ? "C:\\Users\\you\\notes" : "/path/to/notes or ~/notes";
						const addFolder = () => {
							const next = folderInput.trim();
							if (!isFolderEntry(next)) {
								setFolderError(`Enter an absolute path on the ${serverOsLabel} filesystem (e.g. ${pathExample}).`);
								return;
							}
							const looksWindows = /^[A-Za-z]:[\\/]/.test(next) || /^\\\\[^\\]/.test(next);
							if (isServerPosix && looksWindows) {
								setFolderError(
									`This server runs on ${serverOsLabel} — Windows paths like "${next}" cannot be read from a remote ${serverOsLabel} server. Upload files in chat or Study Library instead.`,
								);
								return;
							}
							if (isServerWindows && next.startsWith("/")) {
								setFolderError(`This server runs on Windows — enter a Windows path such as C:\\notes instead of "${next}".`);
								return;
							}
							if (!folders.includes(next)) {
								void updateAgent((prev) =>
									composeAddFolder(
										fileAccessError
											? { ...prev, fileAccess: { restricted: true, folders: prev?.fileAccess?.folders ?? [] } }
											: prev,
										next,
									),
								);
							}
							setFolderInput("");
							setFolderError(null);
						};
						return (
							<div data-testid="file-access-row" className="flex flex-col gap-2">
								<SettingsRow
									label={isLocalDesktop ? "Local folder access" : "Server folder access"}
									hint={
										!restricted
											? isLocalDesktop
												? "Broad local source access, except protected locations"
												: `Reads folders on the ${serverOsLabel} host (${pathExample}), except protected locations. To use files from this device, upload them directly or via Study Library.`
											: folders.length
												? `Only listed ${serverOsLabel} folders and subfolders.`
												: `Restricted: no ${isLocalDesktop ? "local" : "server"} folders allowed. Add a ${serverOsLabel} path or use Study Library.`
									}
								>
									<div className="flex items-center gap-2 text-xs">
										<span>Restrict to listed folders</span>
										<Toggle
											checked={restricted}
											label="Restrict to listed folders"
											onChange={(on) =>
												updateAgent((prev) =>
													composeFileRestriction(
														fileAccessError
															? { ...prev, fileAccess: { restricted: true, folders: prev?.fileAccess?.folders ?? [] } }
															: prev,
														on,
													),
												)
											}
										/>
									</div>
								</SettingsRow>
								{fileAccessError && <p role="alert" data-testid="file-access-config-error" className="text-xs text-error">{fileAccessError}</p>}
								<div className="flex gap-2">
									<input value={folderInput} aria-label="Allowed folder path" data-testid="file-access-add" placeholder={isServerWindows ? "C:\\path\\to\\folder" : "Absolute server path or ~/folder"}
										onChange={(event) => { setFolderInput(event.target.value); setFolderError(null); }}
										onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addFolder(); } }}
										className="min-w-0 flex-1 rounded-sm border border-border bg-background px-2 py-1 font-ui text-xs" />
									<button type="button" data-testid="file-access-add-button" disabled={!folderInput.trim()} onClick={addFolder} className="rounded-sm border border-border px-2 text-xs disabled:opacity-40">Add folder</button>
								</div>
								{folderError && <p role="alert" data-testid="file-access-input-error" className="text-xs text-error">{folderError}</p>}
								{folders.map((folder) => (
									<div key={folder} data-testid="file-access-folder" className="flex items-center justify-between gap-4 text-xs">
										<span title={folder} className="min-w-0 truncate font-ui text-muted-foreground">{folder}</span>
										<button type="button" aria-label={`Remove ${folder}`} data-testid="file-access-remove"
											onClick={() =>
												updateAgent((prev) =>
													composeRemoveFolder(
														fileAccessError
															? { ...prev, fileAccess: { restricted: true, folders: prev?.fileAccess?.folders ?? [] } }
															: prev,
														folder,
													),
												)
											}
											className="rounded-sm px-1.5 text-muted-foreground hover:text-foreground">Remove</button>
									</div>
								))}
							</div>
						);
					})()}

					<SettingsGroup label="Context" testid="group-context">
						<SettingsRow
							label="Compaction threshold"
							hint={`${resolvedCompaction.thresholdTokens} tok`}
							testid="compaction-row-threshold"
						>
							<CommitInput
								type="number"
								value={String(compaction?.thresholdTokens ?? "")}
								placeholder={String(resolvedCompaction.thresholdTokens)}
								ariaLabel="compaction threshold"
								testid="input-compaction-threshold"
								onCommit={(v) => {
									if (v === "") {
										return onCompactionChange({ ...compaction, thresholdTokens: undefined });
									}
									const n = Number(v);
									if (!Number.isFinite(n) || n <= 0) return false;
									return onCompactionChange({
										...compaction,
										thresholdTokens: Math.max(COMPACTION_THRESHOLD_FLOOR, Math.round(n)),
									});
								}}
							/>
						</SettingsRow>
						<SettingsRow
							label="Include reasoning in token estimates (OpenAI Responses only)"
							hint="Use saved output-token usage to account for replayed reasoning on matching OpenAI Responses models. Off uses the original text-based estimate."
							testid="compaction-row-reasoning"
						>
							<Toggle
								label="Include reasoning in token estimates (OpenAI Responses only)"
								checked={resolvedCompaction.includeReasoning}
								onChange={(includeReasoning) => onCompactionChange({ ...compaction, includeReasoning })}
							/>
						</SettingsRow>
					</SettingsGroup>

					<SettingsGroup label="System prompts" testid="group-prompts">
						<p className="text-xs text-muted-foreground">Use the switch to choose between the default and your saved override.</p>
						{promptListStatus !== "ready" && <div className="flex items-center gap-2">
							{promptListStatus === "failed" ? <p role="alert" className="text-xs text-error">Couldn't load prompt segments.</p> :
								<p role="status" className="text-xs text-muted-foreground">{prompts ? "Refreshing prompt segments…" : "Loading prompt segments…"}</p>}
							<Button type="button" size="xs" variant="outline" onClick={() => void readPrompts()}>Retry</Button>
						</div>}
						{prompts && (
							<div className="flex flex-col gap-4">
								{sectionedSegments(prompts).map((section) => (
									<div key={section.id} data-testid={`prompt-section-${section.id}`}>
										<p className="mb-1 text-xs uppercase tracking-widest text-muted-foreground/70">
											{section.label}
										</p>
										{section.segments.map((info) => <PromptSegmentRow key={info.path}
											path={info.path} usageHint={info.usageHint} hasOverride={info.overrideText !== null} enabled={info.enabled}
											busy={promptListStatus !== "ready"} switching={switchPending} error={switchError === info.path ? "Couldn't switch prompt versions." : undefined}
											onView={row => setOpenSegment({ info, mode: "view", row })}
											onEdit={row => setOpenSegment({ info, mode: "edit", row })}
											onToggle={(on) => void switchSegment(info.path, on)}
										/>)}
									</div>
								))}
							</div>
						)}
					</SettingsGroup>
				</div>
			</details>
			{openSegment && <PromptSegmentDialog
				name={promptSegmentName(openSegment.info.path)} returnFocusFallback={openSegment.row} source={openSegment.info.sourceText} override={openSegment.info.overrideText} mode={openSegment.mode}
				onSave={(text, writeText) => saveSegment(openSegment.info.path, text, writeText)}
				onDelete={() => deleteSegment(openSegment.info.path)}
				onClose={() => setOpenSegment(null)}
			/>}
		</>
	);
}
