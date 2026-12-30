import { normalizeContext, fauxAssistantMessage, type Message } from "@earendil-works/pi-ai";
import { piEngineForSpec } from "../agent/models.ts";
import { isSubscriptionProvider } from "../agent/subscription-connections.ts";
import { CUSTOM_PROVIDER } from "../core/auth-keys.ts";
import { refreshConnectionCatalog } from "./model-catalog.ts";
import { ANTIGRAVITY_PROVIDER } from "../core/contracts/antigravity.ts";
import { CLAUDE_CODE_PROVIDER } from "../core/contracts/claude-code.ts";
import { resolveRoleSpec } from "../core/settings-resolution.ts";
import { assertProfileAdmitsOperation } from "../store/sqlite/profile-lock.ts";
import { providerKeyPresent } from "./keys.ts";
import { stores } from "./stores.ts";

const DESTINATION_CHANGED_ERROR =
	"Tutor unavailable or changed. End this session and check your model settings.";

function anthropicVerboseLoggingEnabled(): boolean {
	const level = process.env.ANTHROPIC_LOG?.trim().toLowerCase();
	return level ? !["off", "error", "warn"].includes(level) : false;
}

function usesAnthropicSdk(spec: { provider: string; id: string }): boolean {
	try {
		return piEngineForSpec(spec, false, undefined, () => "none").model.api === "anthropic-messages";
	} catch {
		return spec.provider === "anthropic";
	}
}

// No chat, agent loop, plugin registry, background capture, usage ledger or transcript store.
function destination() {
	const settings = stores.settingsStore.readSettings();
	const spec = resolveRoleSpec("teacher", settings);
	if (
		!spec ||
		[ANTIGRAVITY_PROVIDER, CLAUDE_CODE_PROVIDER].includes(spec.provider) ||
		!providerKeyPresent(spec.provider)
	)
		return null;
	if (anthropicVerboseLoggingEnabled() && usesAnthropicSdk(spec)) return null;
	const endpoint = spec.provider === CUSTOM_PROVIDER.id ? settings?.customProvider?.baseUrl : undefined;
	return { ...spec, endpoint };
}

export function privateTutorModel() {
	const spec = destination();
	return spec ? { provider: spec.provider, id: spec.id, endpoint: spec.endpoint } : null;
}

export function privateMessages(raw: unknown): Message[] | null {
	if (!Array.isArray(raw) || !raw.length || raw.length % 2 !== 1 || raw.length > 99) return null;
	const messages: Message[] = [];
	let size = 0;
	for (const text of raw) {
		if (typeof text !== "string" || !text.trim() || (size += text.length) > 64000) return null;
		messages.push(
			messages.length % 2
				? fauxAssistantMessage([{ type: "text", text }])
				: { role: "user", content: text, timestamp: Date.now() },
		);
	}
	return messages;
}

function assertActive(signal: AbortSignal) {
	if (signal.aborted) throw new Error("Private tutor request aborted.");
	assertProfileAdmitsOperation();
}

function createPrivateFetch(
	expected: { provider: string; id: string; endpoint?: string },
	signal: AbortSignal,
	onDestinationChange: () => void,
): typeof fetch {
	return async (input, init) => {
		assertActive(signal);
		const current = destination();
		if (
			!current ||
			current.provider !== expected.provider ||
			current.id !== expected.id ||
			current.endpoint !== expected.endpoint
		) {
			onDestinationChange();
			throw new Error("Private tutor destination changed before dispatch.");
		}
		const response = await fetch(input, { ...init, redirect: "manual" });
		// Reject and discard redirects AND error responses before any provider SDK
		// can inspect or debug-log a response body that may echo private prompts.
		if (!response.ok) {
			await response.body?.cancel().catch(() => undefined);
			throw new Error("Private tutor provider request failed.");
		}
		return response;
	};
}

export async function privateTutorReply(body: unknown, signal: AbortSignal) {
	assertActive(signal);
	const data = body as Record<string, unknown> | null;
	if (
		!data ||
		typeof data !== "object" ||
		Array.isArray(data) ||
		Object.keys(data).some((key) => !["provider", "id", "endpoint", "messages"].includes(key))
	)
		return { status: 400, error: "Only private text messages are supported." };
	const messages = privateMessages(data.messages);
	if (!messages)
		return { status: 400, error: "Send plain text only. Start a new session if this conversation is full." };
	const provider = destination()?.provider;
	if (provider && provider === data.provider && isSubscriptionProvider(provider))
		await refreshConnectionCatalog(provider);
	assertActive(signal);
	const spec = destination();
	if (!spec || spec.provider !== data.provider || spec.id !== data.id || spec.endpoint !== data.endpoint)
		return { status: 409, error: DESTINATION_CHANGED_ERROR };
	let destinationChanged = false;
	const engine = piEngineForSpec(spec, false, undefined, () => "none");
	if (engine.model.api === "anthropic-messages" && anthropicVerboseLoggingEnabled())
		return { status: 409, error: DESTINATION_CHANGED_ERROR };
	const stream = engine.streamFn(
		engine.model,
		normalizeContext({
			systemPrompt:
				"You are a private text tutor. Teach step by step in the learner's language. Use only this conversation. You have no files, tools or profile access. Reply in plain text.",
			messages,
		}),
		{
			signal,
			transport: "sse",
			maxRetries: 0,
			fetch: createPrivateFetch(spec, signal, () => {
				destinationChanged = true;
			}),
		},
	);
	try {
		for await (const event of stream) {
			if (event.type === "error") break;
			if (event.type !== "done") continue;
			const text = event.message.content
				.map((part) => (part.type === "text" ? part.text : ""))
				.join("")
				.trim();
			if (text) return { status: 200, text };
		}
	} catch (err) {
		if (destinationChanged) return { status: 409, error: DESTINATION_CHANGED_ERROR };
		throw err;
	}
	if (destinationChanged) return { status: 409, error: DESTINATION_CHANGED_ERROR };
	throw new Error("No private tutor reply");
}
