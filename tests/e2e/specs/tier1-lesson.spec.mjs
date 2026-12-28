import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { loginBrowser, prepareStack, questionInput } from "../helpers/e2e-session.mjs";

test("A06: lesson outline, map and reading point across formula, image and pinned side question", async ({ page }) => {
	test.setTimeout(180_000);
	const stack = await prepareStack();
	try {
		const id = "chat_synth_lesson";
		const now = new Date().toISOString();
		const tree = { version: 1, nodes: [{ id: "speed", title: "Speed" }, { id: "motion", title: "Motion" }],
			edges: [{ from: "speed", to: "motion" }] };
		const timestamp = Date.now();
		const assistant = (id, content) => ({ id, role: "assistant", content, api: "openai-completions",
			provider: "custom", model: "gpt-test-1", stopReason: "toolUse", timestamp,
			usage: { input: 20, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 40,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
		const quiz = nodeId => ({ type: "toolCall", id: "q_" + nodeId, name: "quiz",
			arguments: { nodeId, type: "check", question: "Which unit measures speed?",
				options: [{ label: "Metres per second", value: "speed" }, { label: "Seconds", value: "time" }],
				correctAnswer: "speed", explanation: "Distance per time." } });
		const result = (toolName, toolCallId, details) => ({ id: "r_" + toolCallId, role: "toolResult",
			toolName, toolCallId, content: [{ type: "text", text: "OK" }], details, timestamp, isError: false });
		const formula = "$$" + Array.from({ length: 60 }, (_, i) => "v_{" + i + "}").join("+") + "$$";
		const lines = Array.from({ length: 45 }, (_, i) => "Reading marker " + i + ". Distance divided by elapsed time.").join("\n\n");
		fs.writeFileSync(path.join(stack.ctrl.dataDir, "chats", id + ".json"), JSON.stringify({
			id, title: "Motion", kind: "teach", createdAt: now, updatedAt: now, version: 2,
			settings: { model: { provider: "custom", id: "gpt-test-1" }, thinkingLevel: "low" },
			messages: [
				{ id: "intro", role: "user", content: "Teach me mechanics", timestamp },
				assistant("plan", [{ type: "toolCall", id: "map", name: "plan_init", arguments: { mermaid: "graph TD\nspeed[Speed] --> motion[Motion]" } }]),
				result("plan_init", "map", { ok: true, tree }),
				assistant("start", [{ type: "text", text: "First explanation of speed.\n\n" + formula }, quiz("speed")]),
				result("quiz", "q_speed", null),
				{ id: "image", role: "user", timestamp, content: [{ type: "text", text: "Here is my example." },
					{ type: "image", mimeType: "image/png", data: fs.readFileSync(path.join(stack.ctrl.repoDir, "public", "icon-192.png"), "base64") }] },
				assistant("end", [{ type: "text", text: lines + "\n\nNow consider the motion of the object." }, quiz("motion")]),
			],
		}));
		await stack.ctrl.start();
		await loginBrowser(page, stack.baseUrl);
		await page.goto(stack.baseUrl + "/chat/" + id);
		const position = page.getByTestId("lesson-position");
		await expect(position).toContainText("Section 2 of 2");
		await expect(position).toContainText("Motion");
		await expect(page.locator(".lh-source-passage .katex").first()).toBeAttached();
		await expect.poll(() => page.getByTestId("user-message").locator("img").first().evaluate(el => el.naturalWidth)).toBeGreaterThan(0);
		const draft = questionInput(page, "thinking");
		await draft.fill("Keep my reasoning");
		const marker = page.locator(".lh-source-passage").getByText(/^Reading marker 33\./);
		for (const width of [1280, 820]) {
			await page.setViewportSize({ width, height: 900 });
			await marker.evaluate(el => el.scrollIntoView({ block: "center" }));
			await expect(marker).toBeInViewport();
			const y = async () => (await marker.boundingBox()).y;
			const before = await y();
			await position.click();
			const popup = page.getByTestId("plan-popup");
			await popup.getByRole("button", { name: "Visual map" }).click();
			await expect(popup.getByTestId("plan-node-motion")).toBeVisible();
			await popup.getByRole("button", { name: "Outline" }).click();
			if (process.env.LH_E2E_ARTIFACTS_DIR) await page.screenshot({ path: path.join(process.env.LH_E2E_ARTIFACTS_DIR, "a06-outline-" + width + ".png") });
			await popup.getByRole("button", { name: /Speed/ }).click();
			await expect(page.getByText("First explanation of speed.")).toBeInViewport();
			await page.getByRole("button", { name: "Return to reading point" }).click();
			await expect.poll(async () => Math.abs(await y() - before)).toBeLessThan(4);
			await expect(draft).toContainText("Keep my reasoning");
		}
		await page.setViewportSize({ width: 1280, height: 900 });
		await marker.evaluate(el => {
			el.scrollIntoView({ block: "center" });
			const range = document.createRange();
			range.selectNodeContents(el);
			const selection = window.getSelection();
			selection.removeAllRanges();
			selection.addRange(range);
		});
		await page.getByRole("button", { name: "Ask a side question about this selection" }).click();
		const pin = page.getByRole("button", { name: "Dock side conversation" });
		await expect(page.getByTestId("side-thread")).toBeVisible();
		await pin.click();
		await expect(page.getByTestId("side-thread-panel")).toBeVisible();
		await page.getByTestId("side-thread-input").fill("Why?");
		const earlier = page.getByText(/^Reading marker 10\./);
		await earlier.evaluate(el => el.scrollIntoView({ block: "center" }));
		await expect(earlier).toBeInViewport();
		const offset = (await earlier.boundingBox()).y;
		await page.getByTestId("side-passage-link").click();
		await expect(marker).toBeInViewport();
		await page.getByRole("button", { name: "Return to reading point" }).click();
		await expect.poll(async () => Math.abs((await earlier.boundingBox()).y - offset)).toBeLessThan(4);
		await expect(page.getByTestId("side-thread-input")).toHaveValue("Why?");
		await expect(draft).toContainText("Keep my reasoning");
		if (process.env.LH_E2E_ARTIFACTS_DIR) await page.screenshot({ path: path.join(process.env.LH_E2E_ARTIFACTS_DIR, "a06-lesson.png") });
	} finally {
		await stack.cleanup();
	}
});
