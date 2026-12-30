import { expect, test } from "@playwright/test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { bootStack, loginBrowser } from "../helpers/e2e-session.mjs";

const question = "PrivateInputC04x912";
const answer = "PrivateReplyC04x347";
function checkBytes(bytes, location) {
	for (const marker of [question, answer]) {
		expect(bytes.includes(marker), location).toBe(false);
	}
}
function checkProfile(dir) {
	for (const item of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, item.name);
		if (item.isDirectory()) checkProfile(path);
		if (item.isFile()) {
			const bytes = readFileSync(path);
			checkBytes(path, path);
			checkBytes(item.name.endsWith(".tar.gz") ? gunzipSync(bytes) : bytes, path);
		}
	}
}

test("C04: private text stays out of profile, graph, activity, search and backups after restart", async ({ page }) => {
	test.setTimeout(180_000);
	const stack = await bootStack({
		mockOptions: {
			customAction: () => ({ kind: "text", chunks: [answer] }),
		},
	});
	try {
		const url = stack.baseUrl;
		await loginBrowser(page, url);
		const api = page.request;
		const profile = "NeverSendProfileC04";
		expect(
			(await api.put(url + "/api/learner/profile", { data: { preferences: { freeformNotes: profile } } })).ok(),
		).toBe(true);
		expect(
			(await api.post(url + "/api/learner/tutor-context", { data: { action: "share", enabled: true } })).ok(),
		).toBe(true);
		const counts = async () => (await (await api.get(url + "/api/backups")).json()).current;
		const before = await counts();
		await page.goto(url + "/chat/new");
		await page.getByRole("link", { name: "Private text", exact: true }).click();
		const field = page.getByLabel("Private message");
		await expect(field).toBeVisible();
		const route = url + "/api/private-tutor";
		const selected = {
			provider: "custom",
			id: (await (await api.get(url + "/api/backups")).json()).privacy.tutor.split(" / ")[1],
		};
		const post = (data) => api.post(route, { data: { ...selected, messages: [question], ...data } });
		expect((await post({ endpoint: "https://changed.invalid/v1" })).status()).toBe(409);
		expect((await post({ messages: [{ role: "system", content: question }] })).status()).toBe(400);
		expect((await post({ tools: ["save"] })).status()).toBe(400);
		expect((await post({ attachments: ["file"] })).status()).toBe(400);
		expect((await post({ messages: ["x".repeat(64001)] })).status()).toBe(400);
		await expect(page.getByTestId("draft-mode-switch")).toHaveCount(0);
		const posts = [];
		page.on("request", (r) => {
			if (r.method() === "POST") posts.push(new URL(r.url()).pathname);
		});
		for (const [i, text] of [question, "Explain that again"].entries()) {
			await field.fill(text);
			await page.getByRole("button", { name: "Send", exact: true }).click();
			await expect(page.getByText(answer, { exact: true })).toHaveCount(i + 1, { timeout: 30000 });
		}
		expect(posts).toEqual(["/api/private-tutor", "/api/private-tutor"]);
		const { requests } = await stack.mock.getRequests();
		const sent = requests.filter((r) => JSON.stringify(r.rawBody).includes(question));
		expect(sent).toHaveLength(2);
		expect(JSON.stringify(sent[1].rawBody)).toContain(answer);
		expect(JSON.stringify(sent)).not.toContain(profile);
		for (const request of sent) expect(request.tools ?? []).toHaveLength(0);
		checkBytes(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage])), "browser storage");
		await page.reload();
		await expect(field).toHaveValue("");
		await expect(page.getByText(answer, { exact: true })).toHaveCount(0);
		await field.fill(question);
		await page.getByRole("button", { name: "End & clear" }).click();
		await expect(page).toHaveURL(url + "/chat/new");
		await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeVisible();
		// Client-side navigation to /private must replace the document and never retain shell, plugins or SSE.
		const eventsOnPrivate = [];
		let onPrivateDoc = false;
		const trackEvents = (r) => {
			const path = new URL(r.url()).pathname;
			if (r.isNavigationRequest() && path === "/private") onPrivateDoc = true;
			if (onPrivateDoc && path === "/api/events") eventsOnPrivate.push(r.url());
		};
		page.on("request", trackEvents);
		await page.evaluate(() => window.history.pushState({}, "", "/private"));
		await expect(page).toHaveURL(url + "/private");
		await expect(page.getByLabel("Private message")).toBeVisible({ timeout: 15000 });
		await expect(page.getByRole("button", { name: "Settings", exact: true })).toHaveCount(0);
		await expect(page.getByTestId("draft-mode-switch")).toHaveCount(0);
		expect(onPrivateDoc).toBe(true);
		expect(eventsOnPrivate).toEqual([]);
		page.off("request", trackEvents);
		await page.goto("about:blank");
		await stack.ctrl.restart();
		const after = await counts();
		for (const key of ["chats", "competencies", "evidenceEntries", "graphNodes", "jobs", "goals"])
			expect(after[key]).toBe(before[key]);
		const backup = await api.post(url + "/api/backups", { data: { includeLibrary: true } });
		expect(backup.ok()).toBe(true);
		await stack.ctrl.stop();
		checkProfile(stack.ctrl.dataDir);
		checkProfile(stack.ctrl.tmpDir);
		checkBytes(JSON.stringify(stack.ctrl.logs), "server logs");
	} finally {
		await stack.cleanup();
	}
});
