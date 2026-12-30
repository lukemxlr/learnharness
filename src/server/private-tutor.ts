import { normalizeContext, fauxAssistantMessage, type Message } from "@earendil-works/pi-ai";
import { piEngineForSpec } from "../agent/models.ts";
import { isSubscriptionProvider } from "../agent/subscription-connections.ts";
import { CUSTOM_PROVIDER } from "../core/auth-keys.ts";
import { refreshConnectionCatalog } from "./model-catalog.ts";
import { ANTIGRAVITY_PROVIDER } from "../core/contracts/antigravity.ts";
import { CLAUDE_CODE_PROVIDER } from "../core/contracts/claude-code.ts";
import { resolveRoleSpec } from "../core/settings-resolution.ts";
import { providerKeyPresent } from "./keys.ts";
import { stores } from "./stores.ts";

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

export async function privateTutorReply(body: unknown, signal: AbortSignal) {
	const data = body as Record<string, unknown> | null;
	if (
		!data ||
		typeof data !== "object" ||
		Object.keys(data).some((key) => !["provider", "id", "endpoint", "messages"].includes(key))
	)
		return { status: 400, error: "Only private text messages are supported." };
	const messages = privateMessages(data.messages);
	if (!messages)
		return { status: 400, error: "Send plain text only. Start a new session if this conversation is full." };
	const provider = destination()?.provider;
	if (provider && provider === data.provider && isSubscriptionProvider(provider))
		await refreshConnectionCatalog(provider);
	const spec = destination();
	if (!spec || spec.provider !== data.provider || spec.id !== data.id || spec.endpoint !== data.endpoint)
		return { status: 409, error: "Tutor unavailable or changed. End this session and check your model settings." };
	const engine = piEngineForSpec(spec, false, undefined, () => "none");
	const stream = engine.streamFn(
		engine.model,
		normalizeContext({
			systemPrompt:
				"You are a private text tutor. Teach step by step in the learner's language. Use only this conversation. You have no files, tools or profile access. Reply in plain text.",
			messages,
		}),
		{ signal },
	);
	for await (const event of stream) {
		if (event.type === "error") break;
		if (event.type !== "done") continue;
		const text = event.message.content
			.map((part) => (part.type === "text" ? part.text : ""))
			.join("")
			.trim();
		if (text) return { status: 200, text };
	}
	throw new Error("No private tutor reply");
}
