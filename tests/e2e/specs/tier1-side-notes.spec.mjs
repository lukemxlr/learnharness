import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { loginBrowser, prepareStack } from "../helpers/e2e-session.mjs";

test("B02: preview, ask, compare and revisit the linked source", async ({ page }) => {
	test.setTimeout(180_000);
	const stack = await prepareStack();
	try {
		const id = "chat_synth_notes";
		const dir = path.join(stack.ctrl.dataDir, "core-plugin-data", "session-notes");
		const file = path.join(dir, id + ".md");
		const now = new Date().toISOString();
		const snapshotId = "a".repeat(64);
		const details = { snapshotId, mimeType: "image/png", path: "car.png", caption: "Moving car", width: 100, height: 50 };
		const content = [
			"```mermaid\ngraph LR\nA --> B\n```",
			"Distance divided by time gives $v=s/t$.",
		].join("\n\n");
		fs.writeFileSync(path.join(stack.ctrl.dataDir, "chats", id + ".json"), JSON.stringify({
			id, title: "Speed", kind: "teach", createdAt: now, updatedAt: now, version: 2,
			settings: { model: { provider: "custom", id: "gpt-test-1" }, thinkingLevel: "low" },
			messages: [
				{ id: "question", role: "user", content: "What is speed?", timestamp: 1 },
				{ id: "original", role: "assistant", content: [{ type: "text", text: content },
					{ type: "toolCall", id: "image_call", name: "show_image", arguments: { path: "car.png" } }],
					api: "openai-completions", provider: "custom", model: "gpt-test-1", stopReason: "stop", timestamp: 2,
					usage: { input: 20, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 40,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } },
				{ id: "result", role: "toolResult", toolCallId: "image_call", toolName: "show_image",
					details, content: [{ type: "text", text: "Shown" }], isError: false, timestamp: 3 },
			],
		}));
		fs.mkdirSync(dir, { recursive: true });
		const original = "My correction\n\n## Speed\nOld formula\n\n## Other\nKeep this";
		fs.writeFileSync(file, original);
		await stack.ctrl.start();
		await loginBrowser(page, stack.baseUrl);
		const png = await page.evaluate(() => {
			const canvas = document.createElement("canvas");
			canvas.width = 100; canvas.height = 50;
			canvas.getContext("2d").fillRect(5, 5, 60, 30);
			return canvas.toDataURL().split(",")[1];
		});
		await page.route("**/images/" + snapshotId, route => route.fulfill({ json: { ...details, data: png } }));
		const url = stack.baseUrl + "/chat/" + id;
		await page.goto(url);
		const source = page.locator(".lh-source-passage p").filter({ hasText: "Distance divided" });
		const read = () => fs.readFileSync(file, "utf8");
		const notes = page.locator('[data-plugin-action="session-notes/open-notes"]');
		const helper = page.getByTestId("side-helper-message");
		const button = name => page.getByRole("button", { name, exact: true });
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
		await button("Ask a side question about this selection").click();
		const quote = page.getByTestId("side-passage-link");
		await expect(quote).toContainText("v=s/t");
		const ask = async text => {
			await page.getByTestId("side-thread-input").fill(text);
			await button("Send side question").click();
		};
		await ask("Why divide?");
		await expect(helper).toHaveCount(1);
		await button("Review in Notes").click();
		await page.getByLabel("Note section").selectOption({ index: 2 });
		await expect(page.getByLabel("My version")).toHaveValue("## Speed\nOld formula");
		await button("Dismiss").click();
		expect(read()).toBe(original);
		await button("Review in Notes").click();
		await page.getByLabel("Note section").selectOption({ index: 2 });
		const suggestion = await page.getByLabel("Tutor suggestion").inputValue();
		expect(suggestion.trim()).toBeTruthy();
		await button("Accept suggestion").click();
		await expect.poll(read).toContain(suggestion);
		expect(read()).toContain("My correction\n\n");
		expect(read()).toContain("## Other\nKeep this");
		expect(read()).not.toContain("Old formula");
		expect(read()).toContain("<!-- lh-passage:v1:");
		expect(read()).toContain("v%3Ds%2Ft");
		await button("Close side conversation").click();
		const snapshot = page.getByRole("img", { name: "Side question image" });
		await button("Ask about Moving car").click();
		await expect(snapshot).toBeVisible();
		await button("Remove").click();
		await expect(snapshot).toHaveCount(0);
		await button("Close side conversation").click();
		await button("Ask about Diagram").click();
		await expect(snapshot).toBeVisible();
		const data = await snapshot.getAttribute("src");
		expect(data).toMatch(/^data:image\/png;base64,/);
		await ask("What is A?");
		await expect(helper).toHaveCount(2);
		const { requests } = await stack.mock.getRequests();
		expect(requests.some(req => JSON.stringify(req.rawBody).includes(data))).toBe(true);
		await page.goto("about:blank");
		await stack.ctrl.restart();
		await page.goto(url);
		await button("Open side conversation").click();
		await expect(helper).toHaveCount(2);
		await expect(snapshot).toHaveAttribute("src", data);
		await button("Start linked lesson").first().click();
		await expect(page).not.toHaveURL(url);
		await page.getByTestId("citation-chip").first().getByRole("button").first().click();
		await page.getByText("Go to source", { exact: true }).first().click();
		await expect(page).toHaveURL(/chat_synth_notes/);
		await button("Open side conversation").click();
		await button("Review in Notes").first().click();
		await expect(button("Accept suggestion")).toBeEnabled();
		const concurrent = read() + "\n\nEdit from another window";
		fs.writeFileSync(file, concurrent);
		await button("Accept suggestion").click();
		await expect(page.getByText(/Could not save|changed outside this editor/).first()).toBeVisible();
		expect(read()).toBe(concurrent);
	} finally {
		await stack.cleanup();
	}
});

test("B02: use a delivered visual and a read image as side question context", async ({ page }) => {
	test.setTimeout(180_000);
	const stack = await prepareStack();
	try {
		const id = "chat_synth_visual";
		const now = new Date().toISOString();
		const result = { svg: '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="120"><rect width="100" height="90" fill="red"/></svg>', notes: "box" };
		const data = fs.readFileSync(path.join(stack.ctrl.repoDir, "public", "icon-192.png"), "base64");
		fs.writeFileSync(path.join(stack.ctrl.dataDir, "chats", id + ".json"), JSON.stringify({
			id, title: "Figures", kind: "teach", createdAt: now, updatedAt: now, version: 2,
			settings: { model: { provider: "custom", id: "gpt-test-1" }, thinkingLevel: "low" },
			messages: [
				{ id: "question", role: "user", content: "Show two figures", timestamp: 1 },
				{ id: "original", role: "assistant", content: [{ type: "text", text: "Two figures." },
					{ type: "toolCall", id: "cv", name: "visual", arguments: { brief: "Box" } },
					{ type: "toolCall", id: "cr", name: "read", arguments: { path: "tiny.png" } }],
					api: "openai-completions", provider: "custom", model: "gpt-test-1", stopReason: "toolUse", timestamp: 2,
					usage: { input: 20, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 40,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } },
				{ id: "vr", role: "toolResult", toolCallId: "cv", toolName: "visual", details: { jobId: "jv" },
					content: [{ type: "text", text: "Started" }], isError: false, timestamp: 3 },
				{ id: "rr", role: "toolResult", toolCallId: "cr", toolName: "read", details: {},
					content: [{ type: "image", mimeType: "image/png", data }], isError: false, timestamp: 4 },
				{ id: "steer_jv", role: "custom", customType: "subagent-steer", content: "Ready", display: true,
					details: { jobId: "jv", kind: "visual", toolCallId: "cv", result }, timestamp: 5 },
			],
		}));
		await stack.ctrl.start();
		await loginBrowser(page, stack.baseUrl);
		await page.goto(stack.baseUrl + "/chat/" + id);
		await expect(page.getByTestId("visual-svg").locator("img")).toBeVisible();
		await page.locator('details[data-tool="read"] summary').click();
		await expect(page.getByTestId("submitted-images").locator("img")).toBeVisible();
		const actions = page.getByRole("button", { name: /^Ask about / });
		await expect(actions).toHaveCount(2);
		const captures = new Set();
		for (const i of [0, 1]) {
			await actions.nth(i).click();
			const preview = page.getByRole("img", { name: "Side question image" }).last();
			await expect(preview).toBeVisible();
			const image = await preview.getAttribute("src");
			expect(image).toMatch(/^data:image\/png;base64,/);
			captures.add(image);
			await page.getByTestId("side-thread-input").fill("Describe figure " + i);
			await page.getByRole("button", { name: "Send side question" }).click();
			await expect.poll(async () => (await stack.mock.getRequests()).requests.some(r => JSON.stringify(r.rawBody).includes(image))).toBe(true);
			await expect(page.getByTestId("side-helper-message")).toHaveCount(i + 1);
			await page.getByRole("button", { name: "Close side conversation" }).click();
		}
		expect(captures.size).toBe(2);
	} finally {
		await stack.cleanup();
	}
});
