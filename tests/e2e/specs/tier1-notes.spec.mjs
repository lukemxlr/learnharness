import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { loginBrowser, prepareStack } from "../helpers/e2e-session.mjs";

test("A07: an edited formula passage returns to the original after a server restart", async ({ page }) => {
	test.setTimeout(180_000);
	const stack = await prepareStack();
	try {
		const id = "chat_synth_notes";
		const dir = path.join(stack.ctrl.dataDir, "core-plugin-data", "session-notes");
		const file = path.join(dir, id + ".md");
		const now = new Date().toISOString();
		const content = [
			...Array.from({ length: 20 }, (_, i) => "Intro " + i + " of uniform motion."),
			"Distance divided by time gives $v=s/t$.",
			...Array.from({ length: 25 }, (_, i) => "Example " + i + " of uniform motion."),
		].join("\n\n");
		fs.writeFileSync(path.join(stack.ctrl.dataDir, "chats", id + ".json"), JSON.stringify({
			id, title: "Speed", kind: "teach", createdAt: now, updatedAt: now, version: 2,
			settings: { model: { provider: "custom", id: "gpt-test-1" }, thinkingLevel: "low" },
			messages: [
				{ id: "question", role: "user", content: "What is speed?", timestamp: 1 },
				{ id: "original", role: "assistant", content: [{ type: "text", text: content }],
					api: "openai-completions", provider: "custom", model: "gpt-test-1", stopReason: "stop", timestamp: 2,
					usage: { input: 20, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 40,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } },
			],
		}));
		fs.mkdirSync(dir, { recursive: true });
		fs.writeFileSync(file, "My earlier notes");
		await stack.ctrl.start();
		await loginBrowser(page, stack.baseUrl);
		const url = stack.baseUrl + "/chat/" + id;
		await page.goto(url);
		const source = page.locator(".lh-source-passage p").filter({ hasText: "Distance divided" });
		const messageTop = page.getByText("Intro 0 of uniform motion.", { exact: true });
		const notes = page.locator('[data-plugin-action="session-notes/open-notes"]');
		const editor = page.locator(".lh-session-notes .cm-content");
		const show = page.getByRole("button", { name: "Show in lesson" });
		await expect(source).toContainText("Distance divided");
		await expect(notes).toHaveCount(0);
		const enable = await page.request.put(stack.baseUrl + "/api/plugins/session-notes", { data: { enabled: true } });
		expect(enable.ok()).toBe(true);
		await page.reload();
		await expect(notes).toBeVisible();
		await expect(source.locator(".katex").first()).toBeAttached();
		await source.evaluate(async el => {
			el.scrollIntoView({ block: "center", behavior: "instant" });
			await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
			const range = document.createRange();
			range.selectNodeContents(el);
			const selection = window.getSelection();
			selection.removeAllRanges();
			selection.addRange(range);
			el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
		});
		await page.getByRole("button", { name: "Add to Notes" }).click();
		const read = () => fs.readFileSync(file, "utf8");
		await expect.poll(read).toContain("<!-- lh-passage:v1:");
		await expect(editor).toHaveCount(0);
		expect(read()).toContain("v=s/t");
		const metadata = read().split("<!-- lh-passage:v1:")[1];
		await notes.click();
		await expect(editor).toContainText("My earlier notes");
		await expect(show).toBeVisible();
		await editor.locator(".cm-line").filter({ hasText: "Distance divided" }).click({ position: { x: 8, y: 8 } });
		await page.keyboard.press("Home");
		await page.keyboard.insertText("My correction: ");
		await expect.poll(read).toContain("My correction: Distance");
		expect(read().split("<!-- lh-passage:v1:")[1]).toBe(metadata);
		await expect(source).not.toContainText("My correction");
		await page.goto("about:blank");
		await stack.ctrl.restart();
		await page.goto(url);
		await expect(editor).toBeVisible();
		await expect(editor).toContainText("My correction");
		await expect(editor.locator(".katex").first()).toBeAttached();
		const end = page.getByText("Example 24 of uniform motion.", { exact: true });
		await end.evaluate(el => el.scrollIntoView({ block: "center" }));
		await expect(source).not.toBeInViewport();
		await show.click();
		await expect(source).toBeInViewport();
		await expect(source).not.toContainText("My correction");
		if (process.env.LH_E2E_ARTIFACTS_DIR) await page.screenshot({ path: path.join(process.env.LH_E2E_ARTIFACTS_DIR, "a07-notes.png") });
		await page.getByRole("button", { name: "Return to reading point" }).click();
		await expect(end).toBeInViewport();

		// Single-pane Split View (<480 px): Show in lesson hides the covering Notes pane and scrolls to the mid-message passage.
		await page.setViewportSize({ width: 375, height: 800 });
		if (!(await show.isVisible())) await page.locator("[data-right-panel-reveal]").click();
		await expect(show).toBeVisible();
		await show.click();
		await expect(show).toBeHidden();
		await expect(source).toBeInViewport();
		await page.setViewportSize({ width: 1280, height: 720 });

		// Ambiguous selection (quote appears repeatedly in message): opens the original message top with status feedback.
		await page.goto("about:blank");
		const ambiguousRef = encodeURIComponent(JSON.stringify({
			sessionId: id, messageId: "original", text: "uniform motion", start: 0, end: 14, prefix: "", suffix: "",
		})).replaceAll("-", "%2D");
		fs.writeFileSync(file, read().replace(/<!-- lh-passage:v1:[^\s<>]+ -->/, "<!-- lh-passage:v1:" + ambiguousRef + " -->"));
		await page.goto(url);
		await page.locator("[data-right-panel-reveal]").click();
		await expect(editor).toBeVisible();
		await end.evaluate(el => el.scrollIntoView({ block: "center" }));
		await expect(messageTop).not.toBeInViewport();
		await show.click();
		await expect(messageTop).toBeInViewport();
		await expect(editor).toContainText("Showing the original message.");

		// Missing source: stays readable in Notes and reports Source unavailable — including in <480 px single-pane Split View.
		await page.goto("about:blank");
		fs.writeFileSync(file, read().replace("%22original%22", "%22missing%22"));
		await page.goto(url);
		await expect(editor).toBeVisible();
		await show.click();
		await expect(editor).toContainText("Source unavailable");
		await expect(editor).toContainText("My correction");

		await page.setViewportSize({ width: 375, height: 800 });
		await expect(show).toBeVisible();
		await show.click();
		await expect(show).toBeVisible();
		await expect(editor).toContainText("Source unavailable");
		await expect(editor).toContainText("My correction");
	} finally {
		await stack.cleanup();
	}
});
