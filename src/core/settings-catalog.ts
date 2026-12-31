/**
 * C01 · Settings Target Catalog & Bilingual Natural-Language Search.
 *
 * Pure, browser-safe registry of built-in and plugin setting targets plus
 * offline German + English intent/keyword search, favorites, and recent-change
 * tracking. Strictly read-only: searching or opening a target never mutates
 * any setting value.
 */

import type { UserSettings } from "./settings.ts";

export type BuiltinSettingsSectionId =
	| "study"
	| "appearance"
	| "keys"
	| "agent"
	| "graph"
	| "keyboard"
	| "general"
	| "core-plugins"
	| "plugins";

export type SettingsSectionId = BuiltinSettingsSectionId | `plugin:${string}`;

export type SettingsRevealGroup =
	| "study-custom-intervals"
	| "agent-role-models"
	| "agent-advanced-models"
	| "agent-advanced-system";

export interface SettingsTargetEntry {
	readonly id: string;
	readonly section: SettingsSectionId;
	readonly sectionLabel: string;
	readonly label: string;
	readonly description: string;
	/** Built-in row data-testid or plugin setting key (`data-plugin-setting`). */
	readonly domTarget: string;
	readonly revealGroup?: SettingsRevealGroup;
	readonly pluginId?: string;
	readonly pluginOrigin?: "core" | "community";
	readonly pluginSettingKey?: string;
	readonly pluginDisabled?: boolean;
	readonly keywords: readonly string[];
	readonly questions?: readonly string[];
	readonly defaultSummary?: string;
	readonly popular?: boolean;
	readonly advanced?: boolean;
}

export interface DynamicPluginSettingsSource {
	readonly id: string;
	readonly name: string;
	readonly origin: "core" | "community";
	readonly enabled: boolean;
	readonly rows: readonly {
		readonly key: string;
		readonly label: string;
		readonly description?: string;
	}[];
}

export interface SettingsSearchHit {
	readonly entry: SettingsTargetEntry;
	readonly score: number;
}

export interface RecentSettingChange {
	readonly id: string;
	readonly changedAt: number;
}

export const MAX_FAVORITE_SETTINGS = 24;
export const MAX_RECENT_SETTINGS = 12;

export const SETTINGS_CATALOG: readonly SettingsTargetEntry[] = [
	// ─── Study & Reviews ───────────────────────────────────────────────────────
	{
		id: "study.personal-profile",
		section: "study",
		sectionLabel: "Study & Reviews",
		label: "Personal Learning Profile",
		description: "Voluntary background, learning goals, subjects, target grades, and study preferences.",
		domTarget: "row-personal-profile",
		keywords: [
			"profile", "personal", "background", "school", "university", "goals", "subjects", "target", "grade",
			"preferences", "explanation", "depth", "terminology", "hints", "address", "daily", "study", "time",
			"lernprofil", "profil", "hintergrund", "schule", "studium", "lernziele", "faecher", "zielnote",
			"praeferenzen", "erklaerungstiefe", "fachsprache", "hinweisstil", "anrede", "tagesziel", "lernzeit",
		],
		questions: [
			"Wo bearbeite ich mein Lernprofil?",
			"Zielnote und Fächer eintragen",
			"Erklärungstiefe und Präferenzen festlegen",
			"Where do I edit my personal learning profile?",
			"Set target grade and study preferences",
		],
		defaultSummary: "Optional",
		popular: true,
	},
	{
		id: "study.review-pace",
		section: "study",
		sectionLabel: "Study & Reviews",
		label: "Review schedule pace",
		description: "Choose Relaxed, Balanced, or Exam Sprint spacing for topic refreshers.",
		domTarget: "group-study-reviews",
		keywords: [
			"review", "schedule", "pace", "preset", "relaxed", "balanced", "sprint", "spaced", "repetition",
			"wiederholung", "rhythmus", "tempo", "intervall", "lernplan", "auffrischung", "pruefungssprint",
		],
		questions: [
			"Wie oft werden Themen wiederholt?",
			"Wiederholungstempo einstellen",
			"How often are topics reviewed?",
		],
		defaultSummary: "Balanced (24h / 12d / 5d)",
		popular: true,
	},
	{
		id: "study.gap-hours",
		section: "study",
		sectionLabel: "Study & Reviews",
		label: "Wait between unassisted checks (hours)",
		description: "Minimum hours before a second unassisted check upgrades a topic to Confident.",
		domTarget: "learner-row-gap-hours",
		revealGroup: "study-custom-intervals",
		keywords: [
			"wait", "gap", "hours", "unassisted", "check", "consolidation", "confident",
			"wartezeit", "stunden", "kontrolle", "festigung", "abstand", "eigenstaendig",
		],
		questions: [
			"Wie lange warten bis zur zweiten Kontrolle?",
			"Minimum hours between independent checks",
		],
		defaultSummary: "24 hours",
		advanced: true,
	},
	{
		id: "study.refresh-normal",
		section: "study",
		sectionLabel: "Study & Reviews",
		label: "Normal review interval (days)",
		description: "How often confident topics reappear when no exam is close.",
		domTarget: "learner-row-refresh-normal",
		revealGroup: "study-custom-intervals",
		keywords: [
			"normal", "review", "interval", "days", "refresh", "confident",
			"normales", "wiederholungsintervall", "tage", "auffrischung", "abstand",
		],
		questions: [
			"Wie lang ist das normale Wiederholungsintervall?",
			"Change normal review interval in days",
		],
		defaultSummary: "12 days",
		advanced: true,
	},
	{
		id: "study.refresh-sprint",
		section: "study",
		sectionLabel: "Study & Reviews",
		label: "Pre-exam review cap (days)",
		description: "Maximum days between reviews when an exam is approaching.",
		domTarget: "learner-row-refresh-sprint",
		revealGroup: "study-custom-intervals",
		keywords: [
			"exam", "sprint", "cap", "days", "review", "interval", "pre-exam", "before",
			"klausur", "pruefung", "vor", "wiederholungsintervall", "grenze", "tage", "kurz",
		],
		questions: [
			"Wiederholungsintervall vor der Klausur ändern",
			"Wie oft vor einer Prüfung wiederholen?",
			"Pre-exam review interval cap",
		],
		defaultSummary: "2 days",
		advanced: true,
	},
	{
		id: "study.paper-style",
		section: "study",
		sectionLabel: "Study & Reviews",
		label: "Default GoodNotes paper style",
		description: "Pre-selected A4 grid style (Squared, Lined, or Blank) for practice exam exports.",
		domTarget: "row-default-paper-style",
		keywords: [
			"goodnotes", "paper", "style", "squared", "lined", "blank", "grid", "pdf", "exam", "a4",
			"papier", "kariert", "liniert", "blanko", "papierart", "klausur", "vorlage",
		],
		questions: [
			"GoodNotes Papier auf kariert oder liniert stellen",
			"Default paper style for practice exams",
		],
		defaultSummary: "Squared",
		popular: true,
	},
	{
		id: "study.exam-timer",
		section: "study",
		sectionLabel: "Study & Reviews",
		label: "Practice exam timer",
		description: "Default timer mode for new practice exams: Show timer, Hide timer, or Untimed.",
		domTarget: "row-default-exam-timer",
		keywords: [
			"exam", "timer", "countdown", "untimed", "hide", "show", "practice", "time",
			"klausur", "probeklausur", "pruefung", "zeit", "uhr", "ausblenden", "ausschalten", "ohne",
		],
		questions: [
			"Wie blende ich den Klausur Timer aus?",
			"Probeklausur ohne Timer starten",
			"Hide practice exam countdown timer",
		],
		defaultSummary: "Show timer",
		popular: true,
	},

	// ─── Appearance ────────────────────────────────────────────────────────────
	{
		id: "appearance.device",
		section: "appearance",
		sectionLabel: "Appearance",
		label: "Device appearance",
		description: "Set paper tint, contrast, density and system mode for this device or all devices.",
		domTarget: "row-device-display",
		keywords: ["ipad", "pc", "device", "paper", "density", "contrast", "gerät", "papierfarbe", "dichte", "kontrast"],
		questions: ["How do I change only this device?", "Wie ändere ich die Darstellung auf dem iPad?"],
	},
	{
		id: "appearance.theme",
		section: "appearance",
		sectionLabel: "Appearance",
		label: "Theme",
		description: "Switch between light, dark, and custom color themes or import a theme file.",
		domTarget: "row-theme",
		keywords: [
			"theme", "dark", "light", "mode", "color", "scheme", "klar", "kolleg", "import", "export",
			"design", "dunkel", "hell", "dunkelmodus", "hellmodus", "farbschema", "erscheinungsbild", "aussehen",
		],
		questions: [
			"Wie schalte ich den Dunkelmodus ein?",
			"Dark Mode Theme wechseln",
			"Switch to light or dark mode",
		],
		defaultSummary: "Default",
		popular: true,
	},
	{
		id: "appearance.colors",
		section: "appearance",
		sectionLabel: "Appearance",
		label: "Color overrides",
		description: "Customize background, accent, ink, and emphasis colors over the active theme.",
		domTarget: "group-colors",
		keywords: [
			"colors", "colour", "accent", "background", "override", "hex", "bold", "italic",
			"farben", "akzentfarbe", "hintergrund", "hintergrundfarbe", "anpassen",
		],
		questions: [
			"Wie ändere ich die Akzentfarbe oder Hintergrundfarbe?",
			"Customize theme accent and background colors",
		],
		defaultSummary: "Theme defaults",
		advanced: true,
	},
	{
		id: "appearance.font",
		section: "appearance",
		sectionLabel: "Appearance",
		label: "Reading font",
		description: "Choose the typeface used for lesson prose and explanations.",
		domTarget: "row-font",
		keywords: [
			"font", "family", "typeface", "reading", "prose", "serif", "sans",
			"schrift", "schriftart", "leseschrift", "text",
		],
		questions: [
			"Wie ändere ich die Schriftart?",
			"Change reading font family",
		],
		defaultSummary: "Source Sans 3",
	},
	{
		id: "appearance.prose-size",
		section: "appearance",
		sectionLabel: "Appearance",
		label: "Reading font size",
		description: "Adjust reading text size from 12px to 24px.",
		domTarget: "row-prose-size",
		keywords: [
			"font", "size", "reading", "text", "bigger", "smaller", "px", "prose", "zoom",
			"schriftgroesse", "schrift", "groesse", "groesser", "kleiner", "textgroesse", "lesbar",
		],
		questions: [
			"Wie mache ich die Schriftgröße größer?",
			"Textgröße im Unterricht ändern",
			"Make reading text larger or smaller",
		],
		defaultSummary: "16px",
		popular: true,
	},
	{
		id: "appearance.code-ligatures",
		section: "appearance",
		sectionLabel: "Appearance",
		label: "Code ligatures",
		description: "Enable or disable programming font ligatures in code blocks.",
		domTarget: "row-code-ligatures",
		keywords: ["code", "ligatures", "programming", "monospace", "ligaturen", "quellcode"],
		defaultSummary: "Off",
		advanced: true,
	},
	{
		id: "appearance.session-serif",
		section: "appearance",
		sectionLabel: "Appearance",
		label: "Session names in serif",
		description: "Display session titles in the sidebar and header using a serif font.",
		domTarget: "row-session-serif",
		keywords: ["session", "name", "title", "serif", "sidebar", "sitzungsname", "titel", "serifen"],
		defaultSummary: "On",
	},
	{
		id: "appearance.compact-list",
		section: "appearance",
		sectionLabel: "Appearance",
		label: "Compact session list",
		description: "Fit more sessions in the sidebar with tighter spacing.",
		domTarget: "row-compact-session-list",
		keywords: [
			"compact", "density", "session", "list", "sidebar", "tight",
			"kompakt", "dichte", "sitzungsliste", "verlauf", "seitenleiste",
		],
		defaultSummary: "Off",
	},
	{
		id: "appearance.heading-weight",
		section: "appearance",
		sectionLabel: "Appearance",
		label: "Heading weight",
		description: "Adjust how bold lesson headings appear (100–900).",
		domTarget: "row-heading-weight",
		keywords: ["heading", "weight", "bold", "ueberschrift", "ueberschriften", "schriftstaerke", "fett"],
		defaultSummary: "900",
		advanced: true,
	},
	{
		id: "appearance.transcript-width",
		section: "appearance",
		sectionLabel: "Appearance",
		label: "Transcript width",
		description: "Set the maximum reading column width in sessions or use Full width.",
		domTarget: "row-transcript-width",
		keywords: [
			"width", "column", "transcript", "reading", "full", "narrow", "wide",
			"lesebreite", "breite", "spaltenbreite", "textbreite", "vollbild",
		],
		questions: [
			"Wie stelle ich die Lesebreite ein?",
			"Change reading column width",
		],
		defaultSummary: "Full",
	},
	{
		id: "appearance.adaptive-questions",
		section: "appearance",
		sectionLabel: "Appearance",
		label: "Adapt question layout",
		description: "Automatically adapt question card layout for narrow or wide screens.",
		domTarget: "row-adaptive-questions",
		keywords: ["adapt", "adaptive", "question", "layout", "fragen", "darstellung", "anpassen"],
		defaultSummary: "On",
	},

	// ─── AI Providers ──────────────────────────────────────────────────────────
	{
		id: "keys.providers",
		section: "keys",
		sectionLabel: "AI Providers",
		label: "Model API keys",
		description: "Add, test, or remove API keys for OpenAI, Anthropic, Google, and other model providers.",
		domTarget: "group-provider-keys",
		keywords: [
			"api", "key", "keys", "provider", "openai", "anthropic", "claude", "gemini", "google", "token", "custom",
			"schluessel", "anbieter", "zugangsdaten", "verbinden", "ki", "llm",
		],
		questions: [
			"Wo füge ich meinen API Schlüssel hinzu?",
			"KI Anbieter verbinden",
			"Add an OpenAI or Anthropic API key",
		],
		popular: true,
	},
	{
		id: "keys.subscriptions",
		section: "keys",
		sectionLabel: "AI Providers",
		label: "Subscriptions",
		description: "Connect ChatGPT or other supported subscription logins.",
		domTarget: "group-subscriptions",
		keywords: [
			"subscription", "chatgpt", "oauth", "login", "account", "plan", "abo", "abonnement", "anmelden",
		],
		questions: [
			"Wie verbinde ich mein ChatGPT Abo?",
			"Connect subscription account",
		],
	},
	{
		id: "keys.external-cli",
		section: "keys",
		sectionLabel: "AI Providers",
		label: "External CLI",
		description: "Configure Claude Code or Antigravity CLI integrations.",
		domTarget: "group-external-cli",
		keywords: ["cli", "claude code", "antigravity", "external", "lokal", "kommandozeile"],
		advanced: true,
	},
	{
		id: "keys.dictation",
		section: "keys",
		sectionLabel: "AI Providers",
		label: "Dictation & speech-to-text",
		description: "Configure Deepgram API key and dictation language for voice input.",
		domTarget: "group-dictation",
		keywords: [
			"dictation", "voice", "speech", "microphone", "mic", "deepgram", "stt", "language",
			"diktat", "diktieren", "sprache", "spracheingabe", "mikrofon",
		],
		questions: [
			"Wie richte ich Diktat oder Spracheingabe ein?",
			"Set up voice dictation language",
		],
	},
	{
		id: "keys.search",
		section: "keys",
		sectionLabel: "AI Providers",
		label: "Web search API keys",
		description: "Configure Tavily or Brave Search API keys for tutor web research.",
		domTarget: "group-search",
		keywords: ["web", "search", "tavily", "brave", "research", "websuche", "recherche", "suche"],
	},

	// ─── AI & Tools ────────────────────────────────────────────────────────────
	{
		id: "agent.models",
		section: "agent",
		sectionLabel: "AI & Tools",
		label: "AI model slots (Strong, Cheap, Vision)",
		description: "Choose the default models and thinking budgets for tutoring, background tasks, and images.",
		domTarget: "group-models",
		keywords: [
			"model", "models", "slot", "strong", "cheap", "vision", "thinking", "reasoning", "tutor", "default",
			"modell", "modelle", "hauptmodell", "standardmodell", "ki", "bild", "auswahl",
		],
		questions: [
			"Wie ändere ich das Standardmodell für den Tutor?",
			"Change default AI model slots",
		],
		popular: true,
	},
	{
		id: "agent.graph-tools",
		section: "agent",
		sectionLabel: "AI & Tools",
		label: "Knowledge graph tools",
		description: "Allow the tutor to read your knowledge graph during sessions.",
		domTarget: "graph-tools-row",
		keywords: ["graph", "tools", "tutor", "prober", "wissensgraph", "werkzeuge"],
		defaultSummary: "On",
	},
	{
		id: "agent.quiz-mechanics",
		section: "agent",
		sectionLabel: "AI & Tools",
		label: "Explain questions (quiz mechanics)",
		description: "Enable or disable tutor explain-style check questions.",
		domTarget: "quiz-mechanics-row",
		keywords: ["quiz", "explain", "mechanics", "questions", "verstaendnisfragen", "erklaerfragen"],
		defaultSummary: "On",
	},
	{
		id: "agent.web-research",
		section: "agent",
		sectionLabel: "AI & Tools",
		label: "Web research tool",
		description: "Allow or disable web research during lessons and practice.",
		domTarget: "tool-row-research",
		keywords: ["web", "research", "search", "engine", "internet", "recherche", "websuche", "suchmaschine"],
		defaultSummary: "Automatic when key is set",
	},
	{
		id: "agent.role-models",
		section: "agent",
		sectionLabel: "AI & Tools",
		label: "Per-role model overrides",
		description: "Assign specific models to researcher, extractor, exam generator, grader, and side questions.",
		domTarget: "exam-role-models",
		revealGroup: "agent-role-models",
		keywords: [
			"role", "roles", "override", "researcher", "extractor", "auditor", "grader", "exam", "side",
			"aufgaben", "rolle", "rollen", "hintergrund", "modellwahl", "klausur",
		],
		advanced: true,
	},
	{
		id: "agent.worker-concurrency",
		section: "agent",
		sectionLabel: "AI & Tools",
		label: "Background worker concurrency",
		description: "Maximum simultaneous background-worker model requests.",
		domTarget: "worker-request-concurrency-row",
		revealGroup: "agent-advanced-models",
		keywords: ["worker", "concurrency", "parallel", "background", "requests", "limit", "hintergrundaufgaben"],
		defaultSummary: "8",
		advanced: true,
	},
	{
		id: "agent.background-tasks",
		section: "agent",
		sectionLabel: "AI & Tools",
		label: "Automatic background tasks",
		description: "Choose which AI background tasks may run automatically without widening document permissions.",
		domTarget: "row-background-tasks",
		keywords: [
			"background", "tasks", "auto", "automatic", "extraction", "curator", "research", "demo", "visual", "pdf",
			"session", "maintenance", "title", "titles", "compaction",
			"hintergrund", "hintergrundaufgaben", "automatisch", "aufgaben", "kurator", "extraktion",
			"titel", "komprimierung", "wartung",
		],
		questions: [
			"Welche KI-Hintergrundaufgaben dürfen automatisch laufen?",
			"Disable automatic background AI tasks",
		],
		defaultSummary: "Enabled per task",
	},
	{
		id: "agent.allowed-providers",
		section: "agent",
		sectionLabel: "AI & Tools",
		label: "Allowed providers & fallbacks",
		description: "Restrict which AI providers may run background tasks or act as fallback models.",
		domTarget: "row-allowed-providers",
		keywords: [
			"provider", "providers", "allowlist", "allowed", "fallback", "fallbacks", "block", "blocked", "background",
			"anbieter", "erlaubt", "gesperrt", "ersatzmodell", "ersatzmodelle", "fallback", "ausfall",
		],
		questions: [
			"Welche Anbieter dürfen für Hintergrundaufgaben und Ersatzmodelle einspringen?",
			"Block a provider from background tasks and fallbacks",
		],
		defaultSummary: "All connected providers",
	},
	{
		id: "agent.daily-limits",
		section: "agent",
		sectionLabel: "AI & Tools",
		label: "Daily background limits",
		description: "Limit daily background calls and known API USD spend (subscriptions and CLIs count toward calls only).",
		domTarget: "row-daily-limits",
		keywords: [
			"limit", "limits", "daily", "budget", "usd", "cost", "cap", "quota", "background",
			"tageslimit", "limits", "nutzungslimit", "kosten", "budget", "ausgaben", "aufrufe",
		],
		questions: [
			"Wie setze ich ein Tageslimit oder Kostenlimit für Hintergrundaufgaben?",
			"Set daily call limit or API budget for background tasks",
		],
		defaultSummary: "Unlimited",
	},
	{
		id: "agent.usage-overview",
		section: "agent",
		sectionLabel: "AI & Tools",
		label: "Usage & cost overview",
		description: "Inspect tokens, executed models, fallbacks, known API costs, and subscription/CLI runs by task.",
		domTarget: "row-usage-overview",
		keywords: [
			"usage", "cost", "costs", "spend", "tokens", "billing", "subscription", "cli", "model",
			"verbrauch", "kosten", "ausgaben", "abo", "tokens", "modell", "übersicht",
		],
		questions: [
			"Wo sehe ich Verbrauch, genutzte Modelle und Kosten?",
			"View AI usage, executed models, and API costs",
		],
	},
	{
		id: "agent.file-access",
		section: "agent",
		sectionLabel: "AI & Tools",
		label: "Allowed server folders",
		description: "Restrict which local server folders the tutor may read.",
		domTarget: "file-access-row",
		revealGroup: "agent-advanced-system",
		keywords: ["folder", "folders", "file", "access", "path", "directory", "ordner", "dateizugriff", "pfad"],
		advanced: true,
	},
	{
		id: "agent.compaction",
		section: "agent",
		sectionLabel: "AI & Tools",
		label: "Context compaction threshold",
		description: "Token threshold and reasoning accounting for summarizing long sessions.",
		domTarget: "group-context",
		revealGroup: "agent-advanced-system",
		keywords: ["compaction", "context", "tokens", "threshold", "summary", "kontext", "komprimierung"],
		defaultSummary: "150,000 tokens",
		advanced: true,
	},
	{
		id: "agent.prompts",
		section: "agent",
		sectionLabel: "AI & Tools",
		label: "System prompts",
		description: "Inspect or override system prompt segments for prober, teacher, and practice agents.",
		domTarget: "group-prompts",
		revealGroup: "agent-advanced-system",
		keywords: ["system", "prompt", "prompts", "instructions", "override", "anweisungen", "systemprompts"],
		questions: [
			"Wo kann ich die System Prompts anpassen?",
			"Edit tutor system prompts",
		],
		defaultSummary: "Built-in prompts",
		advanced: true,
	},

	// ─── Knowledge Graph ───────────────────────────────────────────────────────
	{
		id: "graph.enabled",
		section: "graph",
		sectionLabel: "Knowledge Graph",
		label: "Graph extraction",
		description: "Automatically extract concepts from sessions into your knowledge graph.",
		domTarget: "graph-row-enabled",
		keywords: [
			"graph", "extraction", "auto", "concepts", "knowledge",
			"wissensgraph", "extraktion", "ausschalten", "deaktivieren", "automatisch",
		],
		questions: [
			"Wie schalte ich die Wissensgraph Extraktion aus?",
			"Turn off knowledge graph extraction",
		],
		defaultSummary: "Off",
	},
	{
		id: "graph.rendering",
		section: "graph",
		sectionLabel: "Knowledge Graph",
		label: "Graph rendering",
		description: "Show the interactive graph canvas or switch to the lightweight chains list.",
		domTarget: "graph-row-rendering",
		keywords: ["graph", "rendering", "canvas", "chains", "darstellung", "ansicht", "karte"],
		defaultSummary: "On",
	},
	{
		id: "graph.chunk-tokens",
		section: "graph",
		sectionLabel: "Knowledge Graph",
		label: "Extraction chunk budget",
		description: "Minimum token threshold before automatic graph extraction triggers.",
		domTarget: "graph-row-chunk-tokens",
		keywords: ["chunk", "budget", "tokens", "extraction", "graph", "extraktion", "schwelle"],
		defaultSummary: "4096 tokens",
		advanced: true,
	},

	// ─── Keyboard ──────────────────────────────────────────────────────────────
	{
		id: "keyboard.shortcuts",
		section: "keyboard",
		sectionLabel: "Keyboard",
		label: "Keyboard shortcuts",
		description: "View, customize, or reset keyboard bindings stored on this device.",
		domTarget: "section-keyboard",
		keywords: [
			"keyboard", "shortcut", "shortcuts", "hotkey", "hotkeys", "keybinding", "binding",
			"tastatur", "tastenkuerzel", "kurzbefehl", "kurzbefehle", "tastenbelegung",
		],
		questions: [
			"Wie ändere ich Tastenkürzel?",
			"Customize keyboard shortcuts",
		],
		defaultSummary: "Built-in shortcuts",
	},

	// ─── General ───────────────────────────────────────────────────────────────
	{
		id: "general.start-page",
		section: "general",
		sectionLabel: "General",
		label: "Start page",
		description: "Choose whether Home opens Today/Dashboard or the Knowledge Graph.",
		domTarget: "row-start-page",
		keywords: [
			"start", "page", "home", "dashboard", "today", "landing",
			"startseite", "heute", "uebersicht", "festlegen",
		],
		questions: [
			"Wie lege ich die Startseite fest?",
			"Change home start page",
		],
		defaultSummary: "Dashboard",
	},
	{
		id: "general.auto-update",
		section: "general",
		sectionLabel: "General",
		label: "Automatic updates",
		description: "Check for LearnHarness updates automatically at startup and every 24 hours.",
		domTarget: "row-auto-update",
		keywords: ["update", "updates", "auto", "version", "aktualisierung", "aktualisierungen", "automatisch"],
		defaultSummary: "On",
	},
	{
		id: "general.quick-tour",
		section: "general",
		sectionLabel: "General",
		label: "Quick tour",
		description: "Reopen the short 4-step introduction to LearnHarness anytime.",
		domTarget: "row-quick-tour",
		keywords: ["tour", "onboarding", "intro", "guide", "einfuehrung", "anleitung", "rundgang"],
	},
	{
		id: "general.feature-hints",
		section: "general",
		sectionLabel: "General",
		label: "Feature hints",
		description: "Show or reset brief first-use tips across study plans, drawing pad, flashcards, and exams.",
		domTarget: "row-feature-hints",
		keywords: ["hints", "tips", "onboarding", "hinweise", "tipps", "einblendungen", "zuruecksetzen"],
		defaultSummary: "On",
	},
	{
		id: "general.privacy",
		section: "general",
		sectionLabel: "General",
		label: "Privacy & data",
		description: "Review storage, AI sharing, permissions, export and deletion.",
		domTarget: "row-privacy",
		keywords: ["privacy", "private", "sharing", "permissions", "delete", "storage", "datenschutz", "privat", "freigaben", "speicherort", "löschen"],
		questions: ["Where is my data stored?", "Was erhält der Tutor?", "Wo sind meine Daten gespeichert?"],
	},
	{
		id: "general.backup-plan",
		section: "general",
		sectionLabel: "General",
		label: "Automatic backups",
		description: "Schedule daily, weekly or monthly backups and control retention.",
		domTarget: "row-backup-plan",
		keywords: ["schedule", "retention", "automatic backups", "zeitplan", "aufbewahrung", "automatische sicherungen", "synced folder", "Cloud-Ordner", "OneDrive", "iCloud"],
		questions: ["How do I schedule a backup?", "Wie plane ich automatische Sicherungen?"],
	},
	{
		id: "general.backups",
		section: "general",
		sectionLabel: "General",
		label: "Backups & migration",
		description: "Create, export, restore, or merge local LearnHarness backups.",
		domTarget: "row-backups",
		keywords: [
			"backup", "backups", "restore", "export", "import", "archive", "migration", "data",
			"sicherung", "datensicherung", "wiederherstellen", "archiv", "exportieren", "daten",
		],
		questions: [
			"Wie erstelle ich eine Sicherung oder ein Backup?",
			"Daten sichern oder wiederherstellen",
			"Create or restore a backup",
		],
		popular: true,
	},

	// ─── Extensions & Core Plugins ─────────────────────────────────────────────
	{
		id: "plugins.core",
		section: "core-plugins",
		sectionLabel: "Core plugins",
		label: "Core plugins",
		description: "Enable, disable, or open settings for Flashcards, Drawing Pad, Session Notes, Coding Questions, and Rich Code Blocks.",
		domTarget: "section-core-plugins",
		keywords: [
			"core", "plugin", "plugins", "extensions", "enable", "disable", "flashcards", "drawing", "notes",
			"erweiterungen", "aktivieren", "deaktivieren", "karteikarten", "zeichenblatt", "lernzettel",
		],
	},
	{
		id: "plugins.installed",
		section: "plugins",
		sectionLabel: "Plugins",
		label: "Installed plugins",
		description: "Filter installed extensions, manage favorites and enable or disable plugins.",
		domTarget: "section-plugins",
		keywords: ["favorites", "installed", "plugins", "favoriten", "installiert", "erweiterungen"],
	},
	{
		id: "plugins.updates",
		section: "plugins",
		sectionLabel: "Plugins",
		label: "Plugin updates",
		description: "Check for compatible updates to installed community plugins.",
		domTarget: "section-plugins",
		keywords: ["plugins", "update", "updates", "aktualisieren", "version"],
	},
	{
		id: "plugins.community",
		section: "plugins",
		sectionLabel: "Community plugins",
		label: "Community plugins",
		description: "Browse, install, update, or remove community extensions.",
		domTarget: "section-plugins",
		keywords: ["community", "plugin", "plugins", "catalog", "install", "extensions", "katalog", "installieren"],
	},

	// ─── Flashcards Plugin ─────────────────────────────────────────────────────
	{
		id: "plugin.flashcards.newPerDay",
		section: "plugin:flashcards",
		sectionLabel: "Flashcards",
		label: "Default new cards per day",
		description: "Default daily limit of new flashcards for new decks (existing decks can override per deck).",
		domTarget: "newPerDay",
		pluginId: "flashcards",
		pluginOrigin: "core",
		pluginSettingKey: "newPerDay",
		keywords: [
			"flashcards", "flashcard", "cards", "card", "new", "daily", "day", "limit", "per day", "quota", "deck",
			"karteikarten", "karteikarte", "karten", "karte", "neue", "neuer", "neuen", "taeglich", "taegliche",
			"tageslimit", "limit", "anzahl", "tag", "pro tag", "stapel", "kartenlimit",
		],
		questions: [
			"Wie ändere ich die tägliche Anzahl neuer Karteikarten?",
			"Tageslimit neuer Karten ändern",
			"Wie viele neue Karten pro Tag?",
			"How do I change the daily limit of new flashcards?",
			"Change new cards per day limit",
		],
		defaultSummary: "20 new cards/day",
		popular: true,
	},
	{
		id: "plugin.flashcards.retention",
		section: "plugin:flashcards",
		sectionLabel: "Flashcards",
		label: "Desired retention (%)",
		description: "Target FSRS memory retention percentage for flashcard scheduling (70–99%).",
		domTarget: "retention",
		pluginId: "flashcards",
		pluginOrigin: "core",
		pluginSettingKey: "retention",
		keywords: [
			"flashcards", "retention", "fsrs", "memory", "percent", "target",
			"karteikarten", "karten", "behaltequote", "erinnerungsrate", "prozent",
		],
		defaultSummary: "90%",
	},
	{
		id: "plugin.flashcards.learningSteps",
		section: "plugin:flashcards",
		sectionLabel: "Flashcards",
		label: "Learning steps (minutes)",
		description: "Initial short-term learning intervals for new flashcards.",
		domTarget: "learningSteps",
		pluginId: "flashcards",
		pluginOrigin: "core",
		pluginSettingKey: "learningSteps",
		keywords: ["flashcards", "learning", "steps", "minutes", "karteikarten", "lernschritte", "minuten"],
		defaultSummary: "1m 10m",
		advanced: true,
	},
	{
		id: "plugin.flashcards.relearningSteps",
		section: "plugin:flashcards",
		sectionLabel: "Flashcards",
		label: "Relearning steps (minutes)",
		description: "Short-term relearning intervals after missing a flashcard.",
		domTarget: "relearningSteps",
		pluginId: "flashcards",
		pluginOrigin: "core",
		pluginSettingKey: "relearningSteps",
		keywords: ["flashcards", "relearning", "steps", "lapses", "karteikarten", "wiedererlernen"],
		defaultSummary: "10m",
		advanced: true,
	},
	{
		id: "plugin.flashcards.dayStart",
		section: "plugin:flashcards",
		sectionLabel: "Flashcards",
		label: "Day starts at (hour)",
		description: "Hour of day (0–23) when a new flashcard review day begins.",
		domTarget: "dayStart",
		pluginId: "flashcards",
		pluginOrigin: "core",
		pluginSettingKey: "dayStart",
		keywords: ["flashcards", "day", "start", "hour", "rollover", "karteikarten", "tageswechsel", "stunde"],
		defaultSummary: "04:00",
		advanced: true,
	},
	{
		id: "plugin.flashcards.chunkBudget",
		section: "plugin:flashcards",
		sectionLabel: "Flashcards",
		label: "Generation chunk budget (estimated tokens)",
		description: "Token budget per batch when generating flashcards from notes or graph.",
		domTarget: "chunkBudget",
		pluginId: "flashcards",
		pluginOrigin: "core",
		pluginSettingKey: "chunkBudget",
		keywords: ["flashcards", "generation", "chunk", "budget", "tokens", "karteikarten", "erzeugung"],
		defaultSummary: "4000 tokens",
		advanced: true,
	},
	{
		id: "plugin.flashcards.followCheapSlot",
		section: "plugin:flashcards",
		sectionLabel: "Flashcards",
		label: "Flashcards model",
		description: "Follow the Cheap model slot or override the model used for flashcard generation.",
		domTarget: "followCheapSlot",
		pluginId: "flashcards",
		pluginOrigin: "core",
		pluginSettingKey: "followCheapSlot",
		keywords: ["flashcards", "model", "override", "cheap", "karteikarten", "modell"],
		defaultSummary: "Follow cheap slot",
	},

	// ─── Drawing Pad Plugin ────────────────────────────────────────────────────
	{
		id: "plugin.drawing-pad.darkInkColor",
		section: "plugin:drawing-pad",
		sectionLabel: "Drawing Pad",
		label: "Dark mode ink color",
		description: "Default pen ink color on the drawing sheet in dark mode.",
		domTarget: "darkInkColor",
		pluginId: "drawing-pad",
		pluginOrigin: "core",
		pluginSettingKey: "darkInkColor",
		keywords: [
			"drawing", "pad", "ink", "pen", "pencil", "color", "dark", "mode",
			"zeichenblatt", "rechenblatt", "stift", "stiftfarbe", "tinte", "farbe", "dunkel", "dunklen", "modus",
		],
		questions: [
			"Stiftfarbe im dunklen Modus ändern",
			"Change Drawing Pad ink color in dark mode",
		],
		defaultSummary: "#ffffff",
	},
	{
		id: "plugin.drawing-pad.lightInkColor",
		section: "plugin:drawing-pad",
		sectionLabel: "Drawing Pad",
		label: "Light mode ink color",
		description: "Default pen ink color on the drawing sheet in light mode.",
		domTarget: "lightInkColor",
		pluginId: "drawing-pad",
		pluginOrigin: "core",
		pluginSettingKey: "lightInkColor",
		keywords: [
			"drawing", "pad", "ink", "pen", "pencil", "color", "light", "mode",
			"zeichenblatt", "rechenblatt", "stift", "stiftfarbe", "tinte", "farbe", "hell", "hellen", "modus",
		],
		defaultSummary: "#000000",
	},
	{
		id: "plugin.drawing-pad.imageScale",
		section: "plugin:drawing-pad",
		sectionLabel: "Drawing Pad",
		label: "Image scale",
		description: "Resolution scale used when exporting handwriting sheets for tutor grading.",
		domTarget: "imageScale",
		pluginId: "drawing-pad",
		pluginOrigin: "core",
		pluginSettingKey: "imageScale",
		keywords: [
			"drawing", "pad", "image", "scale", "resolution", "export", "handwriting",
			"zeichenblatt", "aufloesung", "skalierung", "handschrift", "bild",
		],
		defaultSummary: "50%",
		advanced: true,
	},
];

export function buildSettingsCatalog(options?: {
	enabledPluginIds?: readonly string[];
	dynamicPlugins?: readonly DynamicPluginSettingsSource[];
}): SettingsTargetEntry[] {
	const enabledSet = options?.enabledPluginIds ? new Set(options.enabledPluginIds) : null;
	const entries: SettingsTargetEntry[] = SETTINGS_CATALOG.map((entry) => {
		if (!entry.pluginId || !enabledSet) return entry;
		if (enabledSet.has(entry.pluginId)) return entry;
		return {
			...entry,
			pluginDisabled: true,
			section: entry.pluginOrigin === "community" ? "plugins" : "core-plugins",
			domTarget: `plugin-${entry.pluginId}`,
		};
	});

	if (options?.dynamicPlugins?.length) {
		const byPluginKey = new Map<string, number>();
		entries.forEach((entry, idx) => {
			if (entry.pluginId && entry.pluginSettingKey) {
				byPluginKey.set(`${entry.pluginId}\0${entry.pluginSettingKey}`, idx);
			}
		});
		for (const plugin of options.dynamicPlugins) {
			if (!plugin.enabled) continue;
			for (const row of plugin.rows) {
				const composite = `${plugin.id}\0${row.key}`;
				const existingIdx = byPluginKey.get(composite);
				if (existingIdx !== undefined) {
					const existing = entries[existingIdx]!;
					entries[existingIdx] = {
						...existing,
						sectionLabel: plugin.name || existing.sectionLabel,
						label: row.label || existing.label,
						description: row.description || existing.description,
						pluginDisabled: false,
						section: `plugin:${plugin.id}`,
					};
					continue;
				}
				const created: SettingsTargetEntry = {
					id: `plugin.${plugin.id}.${row.key}`,
					section: `plugin:${plugin.id}`,
					sectionLabel: plugin.name || plugin.id,
					label: row.label,
					description: row.description || `${plugin.name || plugin.id} setting`,
					domTarget: row.key,
					pluginId: plugin.id,
					pluginOrigin: plugin.origin,
					pluginSettingKey: row.key,
					keywords: [plugin.id, plugin.name, row.key, row.label, ...(row.description ? [row.description] : [])],
				};
				byPluginKey.set(composite, entries.length);
				entries.push(created);
			}
		}
	}

	return entries;
}

export function findSettingsTarget(
	catalog: readonly SettingsTargetEntry[],
	id: string,
): SettingsTargetEntry | undefined {
	return catalog.find((entry) => entry.id === id);
}

// ─── Bilingual DE + EN Natural-Language Search ───────────────────────────────

const STOPWORDS = new Set([
	// German question & filler words
	"wie", "wo", "was", "wann", "warum", "kann", "koennte", "konnte", "ich", "man", "wir",
	"die", "der", "das", "den", "dem", "des", "ein", "eine", "einen", "einem", "einer",
	"fuer", "fur", "von", "vom", "mit", "auf", "zu", "zum", "zur", "im", "in", "am", "an",
	"bei", "ist", "sind", "wird", "werden", "mein", "meine", "meinen", "meiner", "meinem",
	"aendere", "aendern", "andere", "andern", "stelle", "stellen", "einstellen", "anpassen",
	"wechseln", "machen", "oeffnen", "offnen", "finde", "finden", "geht", "gibt", "es", "sich",
	"um", "ob", "oder", "und", "auch", "noch", "mal", "bitte", "hier", "dort",
	// English question & filler words
	"how", "do", "does", "did", "can", "could", "i", "we", "you", "where", "what", "when",
	"the", "a", "an", "my", "our", "your", "for", "of", "in", "on", "at", "to", "from", "with",
	"is", "are", "be", "change", "set", "adjust", "edit", "configure", "make", "switch", "turn",
	"get", "find", "open", "update", "modify", "and", "or", "please",
]);

/** Compound-word & bilingual stem expansions so German compounds and everyday
 *  phrasings match reliably without an LLM. */
const COMPOUND_EXPANSIONS: ReadonlyArray<[RegExp, readonly string[]]> = [
	[/tageslimit|kartenlimit|tagesgrenze/, ["daily", "day", "limit", "new", "cards", "tag", "pro"]],
	[/karteikart|lernkart/, ["flashcards", "cards", "karteikarten", "karten"]],
	[/karten?/, ["cards", "flashcards", "karten"]],
	[/taeglich|taglich|tages/, ["daily", "day", "taeglich", "tag"]],
	[/schriftgroess|textgroess/, ["font", "size", "prose", "schrift", "groesse"]],
	[/schriftart|leseschrift/, ["font", "family", "reading", "schrift"]],
	[/schriftstaerk/, ["heading", "weight", "schriftstaerke"]],
	[/lesebreit|textbreit|spaltenbreit/, ["transcript", "width", "column", "lesebreite"]],
	[/dunkelmodus|nachtmodus/, ["dark", "mode", "theme", "dunkel"]],
	[/hellmodus/, ["light", "mode", "theme", "hell"]],
	[/farbschema|erscheinungsbild|aussehen/, ["theme", "appearance", "colors"]],
	[/akzentfarb|hintergrundfarb/, ["colors", "accent", "background", "override"]],
	[/wiederholungsintervall|wiederholungsabstand/, ["review", "interval", "wiederholung", "intervall"]],
	[/wiederholung/, ["review", "schedule", "refresh", "wiederholung"]],
	[/klausur|probeklausur|pruefung|prufung/, ["exam", "practice", "klausur", "sprint"]],
	[/timer|countdown|stoppuhr|zeitlimit/, ["timer", "countdown", "exam"]],
	[/papier|kariert|liniert|blanko/, ["paper", "goodnotes", "squared", "lined", "blank"]],
	[/sicherung|datensicherung|backup/, ["backup", "backups", "restore", "sicherung"]],
	[/wiederherstell/, ["restore", "backup"]],
	[/schluessel|schlussel|apikey/, ["api", "key", "keys", "provider"]],
	[/tastenkuerzel|tastenkurzel|kurzbefehl|tastenbelegung/, ["keyboard", "shortcut", "shortcuts"]],
	[/startseit/, ["start", "page", "home", "dashboard"]],
	[/stiftfarb|tintenfarb|zeichenfarb/, ["ink", "color", "drawing", "pad"]],
	[/zeichenblatt|rechenblatt|handschrift/, ["drawing", "pad", "ink", "handwriting"]],
	[/diktat|diktier|spracheingab|mikrofon/, ["dictation", "voice", "speech", "deepgram"]],
	[/websuch|recherch|suchmaschin/, ["web", "research", "search", "engine"]],
	[/wissensgraph|wissenskart/, ["graph", "knowledge", "extraction"]],
	[/systemprompt|prompt/, ["system", "prompt", "prompts"]],
	[/standardmodell|hauptmodell/, ["model", "models", "slot", "strong"]],
	[/hintergrundaufgab/, ["worker", "concurrency", "background"]],
	[/erweiterung/, ["plugin", "plugins", "extensions"]],
	[/ausblend|ausschalt|deaktivier/, ["hide", "off", "disable", "untimed"]],
	[/groesser|grosser|kleiner/, ["size", "bigger", "smaller"]],
];

function normalizeText(input: string): string {
	return input
		.toLowerCase()
		.replace(/ä/g, "ae")
		.replace(/ö/g, "oe")
		.replace(/ü/g, "ue")
		.replace(/ß/g, "ss")
		.replace(/[^a-z0-9]+/g, " ")
		.trim();
}

function tokenize(input: string, dropStopwords: boolean): string[] {
	const raw = normalizeText(input).split(/\s+/).filter(Boolean);
	const tokens: string[] = [];
	for (const token of raw) {
		if (dropStopwords && STOPWORDS.has(token)) continue;
		if (!tokens.includes(token)) tokens.push(token);
	}
	return tokens;
}

function expandToken(token: string): string[] {
	const expanded = new Set<string>([token]);
	// Basic German/English inflection stripping (plural/adjective endings)
	if (token.length >= 5) {
		for (const suffix of ["ungen", "ische", "liche", "eren", "ern", "ers", "ing", "ies", "en", "er", "es", "em", "ed", "e", "s"]) {
			if (token.endsWith(suffix) && token.length - suffix.length >= 3) {
				expanded.add(token.slice(0, -suffix.length));
				break;
			}
		}
	}
	for (const [pattern, extras] of COMPOUND_EXPANSIONS) {
		if (pattern.test(token)) {
			for (const extra of extras) expanded.add(extra);
		}
	}
	return [...expanded];
}

function tokenMatchesField(raw: string, variants: readonly string[], fieldTokens: readonly string[], fieldNormalized: string): number {
	let best = 0;
	for (const variant of variants) {
		if (variant.length < 2) continue;
		const isDirect = variant === raw;
		const factor = isDirect ? 1.0 : 0.9;
		for (const ft of fieldTokens) {
			if (ft === variant) {
				if (best < factor) best = factor;
				if (isDirect) return 1.0;
			} else if (ft.startsWith(variant) || (variant.length >= 4 && variant.startsWith(ft) && ft.length >= 3)) {
				const s = 0.85 * factor;
				if (best < s) best = s;
			} else if (variant.length >= 4 && ft.includes(variant)) {
				const s = 0.7 * factor;
				if (best < s) best = s;
			}
		}
		if (best < 0.6 * factor && variant.length >= 4 && fieldNormalized.includes(variant)) {
			best = 0.6 * factor;
		}
	}
	return best;
}

export function searchSettingsCatalog(
	catalog: readonly SettingsTargetEntry[],
	rawQuery: string,
	limit = 20,
): SettingsSearchHit[] {
	const normalizedQuery = normalizeText(rawQuery);
	if (!normalizedQuery) return [];

	const meaningfulTokens = tokenize(rawQuery, true);
	const queryTokens = meaningfulTokens.length > 0 ? meaningfulTokens : tokenize(rawQuery, false);
	if (queryTokens.length === 0) return [];

	const expandedQuery = queryTokens.map((t) => ({ raw: t, variants: expandToken(t) }));
	const hits: SettingsSearchHit[] = [];

	for (const entry of catalog) {
		const labelNorm = normalizeText(entry.label);
		const sectionNorm = normalizeText(entry.sectionLabel);
		const descNorm = normalizeText(entry.description);
		const kwNorm = normalizeText(entry.keywords.join(" "));
		const qNorm = normalizeText((entry.questions ?? []).join(" "));

		const labelTokens = labelNorm.split(/\s+/).filter(Boolean);
		const sectionTokens = sectionNorm.split(/\s+/).filter(Boolean);
		const descTokens = descNorm.split(/\s+/).filter(Boolean);
		const kwTokens = kwNorm.split(/\s+/).filter(Boolean);
		const qTokens = qNorm.split(/\s+/).filter(Boolean);

		let score = 0;

		// Direct phrase bonuses
		if (labelNorm === normalizedQuery) score += 120;
		else if (labelNorm.includes(normalizedQuery)) score += 65;
		if (qNorm && (entry.questions ?? []).some((q) => normalizeText(q).includes(normalizedQuery) || normalizedQuery.includes(normalizeText(q)))) {
			score += 75;
		}
		if (kwNorm.includes(normalizedQuery) && normalizedQuery.length >= 3) score += 45;
		if (descNorm.includes(normalizedQuery) && normalizedQuery.length >= 4) score += 25;

		let matchedCount = 0;
		for (const { raw, variants } of expandedQuery) {
			const mLabel = tokenMatchesField(raw, variants, labelTokens, labelNorm);
			const mQ = qTokens.length ? tokenMatchesField(raw, variants, qTokens, qNorm) : 0;
			const mKw = tokenMatchesField(raw, variants, kwTokens, kwNorm);
			const mSection = tokenMatchesField(raw, variants, sectionTokens, sectionNorm);
			const mDesc = tokenMatchesField(raw, variants, descTokens, descNorm);

			const best = Math.max(mLabel * 18, mQ * 15, mKw * 14, mSection * 10, mDesc * 8);
			if (best > 0) {
				matchedCount++;
				score += best;
				// Small bonus when token also appears in secondary fields (reinforces specificity)
				if (mLabel > 0 && mKw > 0) score += 3;
				if (mQ > 0 && mKw > 0) score += 3;
			}
		}

		if (matchedCount === 0) continue;
		const coverage = matchedCount / expandedQuery.length;
		// Require reasonable coverage on multi-word queries so irrelevant single-word hits drop out
		if (expandedQuery.length >= 2 && coverage < 0.4 && score < 40) continue;
		if (coverage === 1) score += 30;
		else score += coverage * 15;

		// Slight preference for enabled settings over disabled plugins on ties
		if (!entry.pluginDisabled) score += 1;

		hits.push({ entry, score });
	}

	hits.sort((a, b) => b.score - a.score || a.entry.label.localeCompare(b.entry.label));
	return hits.slice(0, limit);
}

// ─── Favorites & Recently Changed Helpers ────────────────────────────────────

export function toggleFavoriteSetting(
	favorites: readonly string[] | undefined,
	id: string,
): string[] {
	const trimmed = id.trim();
	const current = [...(favorites ?? [])];
	if (!trimmed) return current;
	const index = current.indexOf(trimmed);
	if (index >= 0) {
		current.splice(index, 1);
		return current;
	}
	return [...current, trimmed].slice(0, MAX_FAVORITE_SETTINGS);
}

export function recordRecentSetting(
	recent: readonly RecentSettingChange[] | undefined,
	id: string,
	changedAt = Date.now(),
): RecentSettingChange[] {
	const trimmed = id.trim();
	const current = (recent ?? []).filter((item) => item.id !== trimmed);
	if (!trimmed) return current;
	return [{ id: trimmed, changedAt }, ...current].slice(0, MAX_RECENT_SETTINGS);
}

export function recordRecentSettings(
	recent: readonly RecentSettingChange[] | undefined,
	ids: readonly string[],
	changedAt = Date.now(),
): RecentSettingChange[] {
	let next = [...(recent ?? [])];
	for (const id of ids) {
		next = recordRecentSetting(next, id, changedAt);
	}
	return next;
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Compare two UserSettings snapshots and return catalog target IDs whose values changed.
 *  Metadata fields (`favoriteSettings`, `recentSettings`, `introDismissed`, `dismissedHints`)
 *  are deliberately ignored so starring or tracking recents never self-records. */
export function diffChangedSettingIds(
	prev: UserSettings | null | undefined,
	next: UserSettings | null | undefined,
): string[] {
	if (!next) return [];
	const changed: string[] = [];
	const check = (id: string, a: unknown, b: unknown) => {
		if (!sameJson(a, b)) changed.push(id);
	};

	// Study & Reviews (learner)
	check("study.gap-hours", prev?.learner?.consolidationMinGapHours, next.learner?.consolidationMinGapHours);
	check("study.refresh-normal", prev?.learner?.consolidatedRefreshDays, next.learner?.consolidatedRefreshDays);
	check("study.refresh-sprint", prev?.learner?.examSprintRefreshDays, next.learner?.examSprintRefreshDays);
	check("study.paper-style", prev?.learner?.defaultPaperStyle, next.learner?.defaultPaperStyle);
	check("study.exam-timer", prev?.learner?.defaultExamTimerVisibility, next.learner?.defaultExamTimerVisibility);

	// Appearance
	for (const key of ["paper", "density", "contrast", "colorMode"] as const) {
		if (prev?.appearance?.[key] !== next.appearance?.[key]) {
			check("appearance.device", prev?.appearance?.[key], next.appearance?.[key]);
			break;
		}
	}
	check("appearance.theme", prev?.appearance?.theme, next.appearance?.theme);
	check(
		"appearance.colors",
		{
			background: prev?.appearance?.background,
			colors: prev?.appearance?.colors,
			boldColor: prev?.appearance?.mdRendering?.boldColor,
			italicColor: prev?.appearance?.mdRendering?.italicColor,
		},
		{
			background: next.appearance?.background,
			colors: next.appearance?.colors,
			boldColor: next.appearance?.mdRendering?.boldColor,
			italicColor: next.appearance?.mdRendering?.italicColor,
		},
	);
	check("appearance.font", prev?.appearance?.fontFamily, next.appearance?.fontFamily);
	check("appearance.prose-size", prev?.appearance?.proseFontSize, next.appearance?.proseFontSize);
	check("appearance.code-ligatures", prev?.appearance?.codeLigatures, next.appearance?.codeLigatures);
	check("appearance.session-serif", prev?.appearance?.sessionNameSerif, next.appearance?.sessionNameSerif);
	check("appearance.compact-list", prev?.appearance?.compactSessionList, next.appearance?.compactSessionList);
	check("appearance.heading-weight", prev?.appearance?.mdRendering?.headingWeight, next.appearance?.mdRendering?.headingWeight);
	check("appearance.transcript-width", prev?.appearance?.transcriptMaxWidth, next.appearance?.transcriptMaxWidth);
	check("appearance.adaptive-questions", prev?.appearance?.adaptiveQuestions, next.appearance?.adaptiveQuestions);

	// AI & Tools
	check("agent.models", prev?.models, next.models);
	check("agent.graph-tools", prev?.agent?.graphTools, next.agent?.graphTools);
	check("agent.quiz-mechanics", prev?.agent?.tools?.explain, next.agent?.tools?.explain);
	check(
		"agent.web-research",
		{ research: prev?.agent?.tools?.research, search: prev?.agent?.search },
		{ research: next.agent?.tools?.research, search: next.agent?.search },
	);
	check("agent.role-models", prev?.agent?.models, next.agent?.models);
	check("agent.worker-concurrency", prev?.agent?.workerRequestConcurrency, next.agent?.workerRequestConcurrency);
	check("agent.background-tasks", prev?.agent?.backgroundPolicy?.autoTasks, next.agent?.backgroundPolicy?.autoTasks);
	check(
		"agent.allowed-providers",
		{
			allowedProviders: prev?.agent?.backgroundPolicy?.allowedProviders,
			fallbacks: prev?.agent?.backgroundPolicy?.fallbacks,
		},
		{
			allowedProviders: next.agent?.backgroundPolicy?.allowedProviders,
			fallbacks: next.agent?.backgroundPolicy?.fallbacks,
		},
	);
	check(
		"agent.daily-limits",
		{
			dailyCallLimit: prev?.agent?.backgroundPolicy?.dailyCallLimit,
			dailyApiBudgetUsd: prev?.agent?.backgroundPolicy?.dailyApiBudgetUsd,
		},
		{
			dailyCallLimit: next.agent?.backgroundPolicy?.dailyCallLimit,
			dailyApiBudgetUsd: next.agent?.backgroundPolicy?.dailyApiBudgetUsd,
		},
	);
	check("agent.file-access", prev?.agent?.fileAccess, next.agent?.fileAccess);
	check("agent.compaction", prev?.compaction, next.compaction);
	check("agent.prompts", prev?.agent?.prompts, next.agent?.prompts);

	// Knowledge Graph
	check("graph.enabled", prev?.graph?.enabled, next.graph?.enabled);
	check("graph.rendering", prev?.graph?.rendering, next.graph?.rendering);
	check("graph.chunk-tokens", prev?.graph?.extractionChunkTokens, next.graph?.extractionChunkTokens);

	// General
	check("general.start-page", prev?.general?.startPage, next.general?.startPage);
	check("general.auto-update", prev?.general?.autoUpdate, next.general?.autoUpdate);
	check("general.feature-hints", prev?.general?.featureHints, next.general?.featureHints);

	// Dictation
	check("keys.dictation", prev?.dictation?.language, next.dictation?.language);

	return changed;
}
