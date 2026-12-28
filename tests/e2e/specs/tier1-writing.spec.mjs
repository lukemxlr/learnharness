import path from "node:path";
import fs from "node:fs";
import { expect, test } from "@playwright/test";
import { bootStack, composerInput, createChatSession, loginApi, loginBrowser, prepareStack, tutorRequests } from "../helpers/e2e-session.mjs";
import { openDrawingPad, closeDrawingPad, drawCanvasStroke, getCanvasSnapshot, analyzePngPixels } from "../helpers/drawing-pad.mjs";

test.setTimeout(180_000);
test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true });

test.describe("Desktop", () => {
	test.use({ viewport: { width: 1440, height: 900 }, hasTouch: false, isMobile: false });

	for (const enabled of [true, false]) {
		test("B01: submit a practice response with Drawing Pad " + (enabled ? "open" : "disabled"), async ({ page }) => {
			const stack = await prepareStack();
			try {
				if (!enabled) fs.writeFileSync(path.join(stack.ctrl.dataDir, "plugins-state.json"),
					JSON.stringify({ version: 1, enabled: { "drawing-pad": false } }));
				await stack.ctrl.start();
				const { cookie } = await loginApi(stack.baseUrl);
				const chat = await createChatSession(stack.baseUrl, cookie, { title: "Desktop", kind: "practice" });
				await loginBrowser(page, stack.baseUrl);
				await page.goto(stack.baseUrl + "/chat/" + chat.id);
				await composerInput(page).fill("[TRIGGER_PRACTICE_DRAFT]");
				await page.getByRole("button", { name: "Send" }).click();
				const dock = page.getByTestId("practice-dock");
				await expect(dock).toBeVisible({ timeout: 30_000 });
				if (enabled) {
					await openDrawingPad(page);
					await expect(page.getByRole("button", { name: "Sheet beside" })).toHaveAttribute("aria-pressed", "true");
				} else {
					await expect(page.locator('[data-plugin-action="drawing-pad/draw"], [data-writing-layout]')).toHaveCount(0);
				}
				const field = dock.getByTestId("practice-thinking-field").locator('[contenteditable="true"]');
				const problem = await dock.getAttribute("data-problem");
				await field.fill("17 + 8 = 25");
				await stack.mock.clearRequests();
				const response = page.waitForResponse(r => r.url().endsWith("/api/chat") && r.request().method() === "POST");
				await dock.getByTestId("practice-send").click();
				const accepted = await response;
				expect(accepted.ok()).toBe(true);
				expect(accepted.request().postDataJSON().input).toMatchObject({
					type: "thinking", text: "17 + 8 = 25", occurrence: { toolCallId: problem },
				});
				await expect.poll(async () => (await tutorRequests(stack.mock)).length).toBe(1);
				await expect(field).toHaveText("");
				await expect(dock).toHaveAttribute("data-problem", problem);
			} finally {
				await stack.cleanup();
			}
		});
	}
});

async function capture(page, name) {
	if (process.env.LH_E2E_ARTIFACTS_DIR) await page.screenshot({
		path: path.join(process.env.LH_E2E_ARTIFACTS_DIR, "b01-" + name + ".png"),
	});
}

test("B01: one sheet keeps ink and camera through split, rotation and compact question", async ({ page }) => {
	const stack = await bootStack();
	try {
		const { cookie } = await loginApi(stack.baseUrl);
		const chat = await createChatSession(stack.baseUrl, cookie, { title: "Writing" });
		await loginBrowser(page, stack.baseUrl);
		await page.goto(stack.baseUrl + "/chat/" + chat.id);
		await composerInput(page).fill("[TRIGGER_FREE]");
		await page.getByRole("button", { name: "Send" }).click();
		const question = page.getByTestId("question-dock");
		await expect(question).toBeVisible({ timeout: 30_000 });
		const canvas = await openDrawingPad(page);
		const frame = page.locator("[data-plugin-session-surface-frame]");
		const divider = page.getByRole("separator", { name: "Resize writing area" });
		const below = page.getByRole("button", { name: "Sheet below" });
		const beside = page.getByRole("button", { name: "Sheet beside" });
		await expect(below).toHaveAttribute("aria-pressed", "true");
		expect((await frame.boundingBox()).y).toBeGreaterThanOrEqual(await question.evaluate(el => el.getBoundingClientRect().bottom - 1));
		await drawCanvasStroke(page, canvas, { points: [[0.35, 0.45], [0.63, 0.55]] });
		const original = await getCanvasSnapshot(canvas);
		expect(analyzePngPixels(original.buffer).strokePixelCount).toBeGreaterThan(0);
		const touch = async palm => canvas.evaluate((c, palm) => {
			const r = c.getBoundingClientRect();
			const fire = (type, id, x, width = 8) => c.dispatchEvent(new PointerEvent(type, {
				bubbles: true, cancelable: true, pointerId: id, pointerType: "touch", isPrimary: id === 2,
				clientX: r.left + r.width * x, clientY: r.top + r.height / 2, width, height: width,
			}));
			if (palm) {
				fire("pointerdown", 4, .1, 100);
				fire("pointermove", 4, .8, 100);
				fire("pointerup", 4, .8, 100);
				return;
			}
			fire("pointerdown", 2, .4);
			fire("pointerdown", 3, .6);
			fire("pointermove", 3, .7);
			fire("pointerup", 3, .7);
			fire("pointerup", 2, .4);
		}, palm);
		await touch(true);
		expect((await getCanvasSnapshot(canvas)).dataUrl === original.dataUrl).toBe(true);
		await touch(false);
		const zoom = page.getByRole("button", { name: "Reset zoom" });
		await expect(zoom).toHaveText("150%");
		const scale = await zoom.innerText();
		const snapshot = await getCanvasSnapshot(canvas);
		expect(snapshot.dataUrl).not.toBe(original.dataUrl);
		await capture(page, "portrait");
		await divider.press("ArrowUp");
		await expect(divider).toHaveAttribute("aria-valuenow", "45");
		const resized = await frame.boundingBox();
		await page.getByRole("button", { name: "Collapse question" }).tap();
		await expect(question).toBeHidden();
		expect((await frame.boundingBox()).height).toBeGreaterThan(resized.height);
		await expect(page.getByRole("button", { name: "Expand question" })).toContainText(/horizontal and vertical/i);
		await capture(page, "compact");
		await page.getByRole("button", { name: "Expand question" }).tap();
		await expect(question).toBeVisible();
		await expect(divider).toHaveAttribute("aria-valuenow", "45");
		await divider.press("ArrowDown");
		expect((await getCanvasSnapshot(canvas)).dataUrl === snapshot.dataUrl).toBe(true);
		await beside.tap();
		await expect(divider).toHaveAttribute("aria-orientation", "vertical");
		await page.setViewportSize({ width: 1180, height: 820 });
		await expect(beside).toHaveAttribute("aria-pressed", "true");
		await divider.press("ArrowRight");
		const share = await divider.getAttribute("aria-valuenow");
		await capture(page, "landscape");
		await page.setViewportSize({ width: 507, height: 820 });
		await expect(below).toHaveAttribute("aria-pressed", "true");
		await page.setViewportSize({ width: 1180, height: 820 });
		await expect(beside).toHaveAttribute("aria-pressed", "true");
		await expect(divider).toHaveAttribute("aria-valuenow", share);
		await below.tap();
		await page.setViewportSize({ width: 820, height: 1180 });
		await expect(zoom).toHaveText(scale);
		expect((await getCanvasSnapshot(canvas)).dataUrl === snapshot.dataUrl).toBe(true);
		await closeDrawingPad(page);
		await expect(divider).toHaveCount(0);
		await expect(question).toBeVisible();
	} finally {
		await stack.cleanup();
	}
});

// Keep the app's dictation controller and delivery path, with no microphone
// access, credentials or external speech service in this test.
async function mockSpeech(page) {
	await page.route("**/api/stt/token", route => route.fulfill({ json: { token: "synthetic" } }));
	await page.addInitScript(() => {
		window.micStops = 0;
		Object.defineProperty(navigator, "mediaDevices", { value: {
			getUserMedia: async () => ({ getTracks: () => [{ stop() { window.micStops++; } }] }),
		} });
		class AudioNode {
			port = {};
			connect() {}
			disconnect() {}
		}
		window.AudioContext = class {
			audioWorklet = { addModule: async () => {} };
			createMediaStreamSource() { return new AudioNode(); }
		};
		window.AudioWorkletNode = AudioNode;
		const NativeSocket = window.WebSocket;
		window.WebSocket = class extends EventTarget {
			static OPEN = 1;
			readyState = 1;
			constructor(url, protocols) {
				super();
				if (!String(url).includes("deepgram")) return new NativeSocket(url, protocols);
				setTimeout(() => {
					this.dispatchEvent(new Event("open"));
					window.speechReady = true;
				});
			}
			send(data) {
				if (typeof data !== "string" || JSON.parse(data).type !== "CloseStream") return;
				queueMicrotask(() => {
					this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify({
						type: "Results", is_final: true, channel: { alternatives: [{ transcript: "twenty five" }] },
					}) }));
					this.readyState = 3;
					this.dispatchEvent(new CloseEvent("close", { code: 1000 }));
				});
			}
			close() {}
		};
	});
}

test("B01: landscape starts beside, dragging and folding retain practice dictation", async ({ page }) => {
	const stack = await bootStack();
	try {
		await page.setViewportSize({ width: 1180, height: 820 });
		await mockSpeech(page);
		const { cookie } = await loginApi(stack.baseUrl);
		const chat = await createChatSession(stack.baseUrl, cookie, { title: "Math", kind: "practice" });
		await loginBrowser(page, stack.baseUrl);
		await page.goto(stack.baseUrl + "/chat/" + chat.id);
		await composerInput(page).fill("[TRIGGER_PRACTICE_DRAFT]");
		await page.getByRole("button", { name: "Send" }).click();
		const dock = page.getByTestId("practice-dock");
		const statement = dock.getByText("Berechne 17 + 8.");
		await expect(statement).toBeVisible({ timeout: 30_000 });
		const field = dock.getByTestId("practice-thinking-field").locator('[contenteditable="true"]');
		await field.fill("Result");
		const preference = await page.evaluate(() => localStorage.getItem("lh:sidebar-open"));
		const sidebar = page.locator("aside.study-sidebar");
		const sidebarWidth = await sidebar.evaluate(el => el.getBoundingClientRect().width);
		await openDrawingPad(page);
		await expect(page.getByRole("button", { name: "Sheet beside" })).toHaveAttribute("aria-pressed", "true");
		const divider = page.getByRole("separator", { name: "Resize writing area" });
		await expect(divider).toHaveAttribute("aria-valuenow", "30");
		const frame = page.locator("[data-plugin-session-surface-frame]");
		await expect.poll(() => frame.evaluate(el => Math.round(100 * el.clientWidth /
			el.closest("[data-session-workspace]").clientWidth))).toBe(70);
		await capture(page, "initial-split");
		const selection = element => element.evaluate(el => {
			const style = getComputedStyle(el);
			return style.userSelect || style.webkitUserSelect;
		});
		expect(await selection(statement)).toBe("none");
		expect(await selection(field)).toBe("text");
		const box = await divider.boundingBox();
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
		await page.mouse.down();
		await page.mouse.move(box.x + 120, box.y + box.height / 2, { steps: 4 });
		await page.mouse.up();
		await expect(divider).not.toHaveAttribute("aria-valuenow", "30");
		const share = await divider.getAttribute("aria-valuenow");
		await field.tap();
		await page.keyboard.press("ControlOrMeta+d");
		await expect.poll(() => page.evaluate(() => window.speechReady)).toBe(true);
		await page.getByRole("button", { name: "Collapse question" }).tap();
		await page.setViewportSize({ width: 820, height: 1180 });
		await page.getByRole("button", { name: "Expand question" }).tap();
		await expect(divider).toHaveAttribute("aria-orientation", "vertical");
		await page.setViewportSize({ width: 1180, height: 820 });
		await expect(divider).toHaveAttribute("aria-valuenow", share);
		expect(await page.evaluate(() => window.micStops)).toBe(0);
		await page.getByRole("button", { name: "Stop dictation" }).click();
		await expect(field).toContainText("twenty five");
		await expect(field).toContainText("Result");
		await capture(page, "dictation");
		await closeDrawingPad(page);
		await expect.poll(() => sidebar.evaluate(el => el.getBoundingClientRect().width)).toBe(sidebarWidth);
		expect(await page.evaluate(() => localStorage.getItem("lh:sidebar-open"))).toBe(preference);
	} finally {
		await stack.cleanup();
	}
});
