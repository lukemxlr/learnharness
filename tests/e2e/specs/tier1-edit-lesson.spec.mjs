import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { loginBrowser, prepareStack, questionInput } from "../helpers/e2e-session.mjs";

test("B03: approve a side section and edit the lesson without losing a check", async ({ page, browserName }) => {
	test.setTimeout(180_000);
	if (browserName === "webkit") await page.setViewportSize({ width: 820, height: 1180 });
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
			id, tree: { ...tree, version: 2, proposal: { nodes: [...tree.nodes, { id: "new", title: "Vectors" }],
				edges: tree.edges, reason: "Connect speed and direction", minutes: 8 } },
			title: "Motion", kind: "teach", createdAt: now, updatedAt: now, version: 2,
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
		const marker = page.locator(".lh-source-passage").getByText(/^Reading marker 15\./);
		await marker.evaluate(el => el.scrollIntoView({ block: "center" }));
		await expect(marker).toBeInViewport();
		const today = page.getByTestId("nav-dashboard");
		if (!(await today.isVisible())) await page.getByTestId("sidebar-menu-trigger").click();
		await today.click();
		await expect(page.getByRole("heading", { name: "Today" })).toBeVisible();
		if (!(await today.isVisible())) await page.getByTestId("sidebar-menu-trigger").click();
		await page.locator(`[data-session-id="${id}"]`).click();
		await expect(draft).toContainText("Keep my reasoning");
		await expect(marker).toBeInViewport();
		const popup = page.getByTestId("plan-popup");
		const button = name => popup.getByRole("button", { name, exact: true });
		await position.click();
		await expect(popup).toContainText("Connect speed and direction");
		await expect(popup).toContainText("+8 min");
		await button("Keep current plan").click();
		await expect(popup).not.toContainText("Vectors");
		await button("Edit plan").click();
		await button("Move Motion up").click();
		await expect(popup).toContainText("Builds on Speed. Review first or continue in this order.");
		await button("Skip Speed").click();
		await expect(button("Resume Speed")).toBeEnabled();
		await button("Resume Speed").click();
		await popup.getByLabel("New section title").fill("My own example");
		await button("Add section").click();
		await expect(popup).toContainText("My own example");
		await page.getByTestId("plan-popup-close").click();
		await expect(position).toContainText("Section 1 of 3");
		await expect(marker).toBeInViewport();
		await expect(draft).toContainText("Keep my reasoning");
		const endpoint = stack.baseUrl + "/api/chats/" + id + "/lesson-plan";
		expect((await page.request.post(endpoint, { data: { version: 2, type: "accept" } })).status()).toBe(409);
		await page.getByTestId("side-conversation-button").last().click();
		await page.getByTestId("side-thread-input").fill("What is velocity?");
		await page.getByRole("button", { name: "Send side question" }).click();
		await page.getByRole("button", { name: "Suggest plan section" }).click();
		await expect(popup).toContainText("What is velocity?");
		await expect(popup).toContainText("+3 min");
		await button("Accept change").click();
		await expect(position).toContainText("Section 1 of 4");
		await page.getByTestId("plan-popup-close").click();
		await expect(draft).toContainText("Keep my reasoning");
		await marker.evaluate(el => el.scrollIntoView({ block: "center" }));
		await page.goto("about:blank");
		await stack.ctrl.restart();
		await page.goto(stack.baseUrl + "/chat/" + id);
		await expect(position).toContainText("Section 1 of 4");
		await expect(draft).toContainText("Keep my reasoning");
		await expect(marker).toBeInViewport();
		await position.click();
		await expect(popup).toContainText("What is velocity?");
		await expect(popup).toContainText("My own example");
		await popup.getByRole("button", { name: /Speed/ }).first().click();
		await expect(page.getByText("First explanation of speed.")).toBeInViewport();
	} finally {
		await stack.cleanup();
	}
});
