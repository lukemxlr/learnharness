/**
 * POST-less BYOK mint: the renderer never holds the real Deepgram key.
 *
 * The key lives server-side only (auth.json → process.env in the desktop
 * app; .env.local in dev — same seam as OPENROUTER_API_KEY). A dictation
 * run starts here: mint a short-lived access token (TTL 300s — a run can
 * outlast the 30s default), the renderer opens its WebSocket to Deepgram
 * with it, and audio flows renderer → Deepgram directly, never through
 * this server. The token is only checked at the WebSocket handshake, so
 * long dictation sessions survive the TTL fine (Deepgram docs).
 *
 * NOTE: the key needs ≥ Member permission in the Deepgram console to call
 * /auth/grant (their docs, token-based auth FAQ) — plain read/transcribe
 * keys return FORBIDDEN here.
 *
 * A dictation server setting (settings.dictation.serverUrl) points both the
 * grant and the renderer's WebSocket at a Deepgram-compatible server instead,
 * e.g. a self-hosted speech-to-text model. The response names the server the
 * token belongs to, so the socket always opens where the token was minted.
 */
import { DEEPGRAM_SERVER_URL, normalizeDictationServerUrl } from "@/src/core";
import { keyValue, readSettingsRecord } from "@/src/server";

export async function GET() {
	const key = keyValue("DEEPGRAM_API_KEY");
	if (!key) {
		return Response.json(
			{ message: "No DEEPGRAM_API_KEY — add it to auth.json (desktop) or .env.local (dev)." },
			{ status: 503 },
		);
	}

	const server = normalizeDictationServerUrl(readSettingsRecord()?.dictation?.serverUrl) ?? DEEPGRAM_SERVER_URL;
	const name = server === DEEPGRAM_SERVER_URL ? "Deepgram" : "Dictation server";
	try {
		const res = await fetch(`${server}/v1/auth/grant`, {
			method: "POST",
			headers: { Authorization: `Token ${key}`, "Content-Type": "application/json" },
			body: JSON.stringify({ ttl_seconds: 300 }),
		});
		if (!res.ok) {
			const detail = await res.text();
			return Response.json(
				{ message: `${name} token grant failed (${res.status}): ${detail.slice(0, 200)}` },
				{ status: 502 },
			);
		}
		const data = (await res.json()) as { access_token?: string };
		if (!data.access_token) {
			return Response.json({ message: `${name} grant returned no token` }, { status: 502 });
		}
		return Response.json({ token: data.access_token, server });
	} catch {
		return Response.json({ message: `${name} unreachable` }, { status: 502 });
	}
}
