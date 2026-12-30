import { test, expect } from "@playwright/test";
import { bootStack, loginBrowser, composerInput, tutorRequests } from "../helpers/e2e-session.mjs";

test("C03: consent, actual request, session exclusion after reload and immutable receipt", async ({ page }) => {
	test.setTimeout(180_000);
	const stack = await bootStack({
		mockOptions: {
			customAction(body) {
				if (body.tools?.some((t) => t.function?.name === "submit_session_metadata")) return null;
				return { kind: "text", chunks: ["We can begin here."] };
			},
		},
	});
	try {
		const url = stack.baseUrl;
		await loginBrowser(page, url);
		const sentinel = "ShortExamplesC03";
		expect(
			(
				await page.request.put(url + "/api/learner/profile", {
					data: { preferences: { freeformNotes: sentinel, explanationDepth: "concise" } },
				})
			).ok(),
		).toBe(true);
		await page.goto(url + "/profile");
		await page.getByRole("button", { name: "Tutor access", exact: true }).click();
		const share = page.getByLabel("Share my voluntary profile with the tutor");
		await expect(share).not.toBeChecked();
		await share.click();
		await expect(share).toBeEnabled();
		await expect(share).toBeChecked();
		await page.goto(url + "/chat/new");
		const ask = async (text) => {
			await composerInput(page).fill(text);
			await page.getByRole("button", { name: "Send", exact: true }).click();
		};
		await ask("Can we study fractions?");
		await expect(page.getByText("We can begin here.", { exact: true }).first()).toBeVisible({ timeout: 30000 });
		expect(JSON.stringify((await tutorRequests(stack.mock)).at(-1)?.rawBody)).toContain(sentinel);
		const id = new URL(page.url()).pathname.split("/").at(-1);
		const read = async () => await (await page.request.get(url + "/api/learner/tutor-context?chatId=" + id)).json();
		await expect.poll(async () => (await read()).requests?.length).toBe(1);
		await page.getByTestId("session-memory-toggle").click();
		await page.getByText("What does the tutor receive?", { exact: true }).click();
		const panel = page.getByTestId("tutor-context");
		await panel.getByText("Adjust context", { exact: true }).click();
		await panel.getByText("Preferences", { exact: true }).locator("..").locator("..").locator("summary").click();
		await panel.getByLabel(/Freeform notes/).click();
		await expect.poll(async () => JSON.stringify((await read()).preview)).not.toContain(sentinel);
		await page.reload();
		await ask("Continue the lesson");
		await expect.poll(async () => (await read()).requests?.length, { timeout: 30000 }).toBe(2);
		const sent = await read();
		expect(JSON.stringify(sent.requests[0])).not.toContain(sentinel);
		expect(JSON.stringify(sent.requests[1])).toContain(sentinel);
		expect(JSON.stringify((await tutorRequests(stack.mock)).at(-1)?.rawBody)).not.toContain(sentinel);
	} finally {
		await stack.cleanup();
	}
});
