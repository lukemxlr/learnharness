import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { bootStack, composerInput, createChatSession, loginApi, loginBrowser, prepareStack, tutorRequests } from "../helpers/e2e-session.mjs";
import { addDrawingToAnswer, closeDrawingPad, drawCanvasStroke, openDrawingPad } from "../helpers/drawing-pad.mjs";

test.setTimeout(240_000);

const TINY_PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	"base64",
);

test("B05: handwriting alone suffices, preview matches submission bytes, and later edits keep historical image immutable", async ({ page }) => {
	const stack = await bootStack();
	try {
		const { cookie } = await loginApi(stack.baseUrl);
		const chat = await createChatSession(stack.baseUrl, cookie, { title: "B05 Sheet", kind: "practice" });
		await loginBrowser(page, stack.baseUrl);
		await page.goto(stack.baseUrl + "/chat/" + chat.id);
		await composerInput(page).fill("[TRIGGER_PRACTICE_DRAFT]");
		await page.getByRole("button", { name: "Send" }).click();

		const dock = page.getByTestId("practice-dock");
		await expect(dock).toBeVisible({ timeout: 30_000 });
		const sendBtn = dock.getByTestId("practice-send");
		await expect(sendBtn).toBeDisabled();

		// Draw ink without typing any text or clicking Add to answer.
		const canvas = await openDrawingPad(page);
		await drawCanvasStroke(page, canvas, { points: [[0.2, 0.45], [0.75, 0.55]] });
		await closeDrawingPad(page);

		// Sheet is visibly preselected and enables Submit by itself; no request sent yet.
		await stack.mock.clearRequests();
		const bar = dock.getByTestId("submission-sheet-bar");
		await expect(bar).toContainText(/Drawing sheet.*Included/i);
		await expect(sendBtn).toBeEnabled();
		expect(await tutorRequests(stack.mock)).toHaveLength(0);

		// Open Preview, verify image renders, close with Back -> zero requests sent.
		await dock.getByTestId("submission-preview-button").click();
		const dialog = page.getByTestId("submission-preview-dialog");
		await expect(dialog).toBeVisible();
		const previewImg = dialog.getByTestId("preview-sheet-image");
		await expect(previewImg).toBeVisible({ timeout: 15_000 });
		const previewSrc = await previewImg.getAttribute("src");
		expect(previewSrc).toMatch(/^data:image\/png;base64,/);
		const previewBase64 = previewSrc.replace(/^data:image\/png;base64,/, "");
		await dialog.getByRole("button", { name: "Back" }).click();
		await expect(dialog).toBeHidden();
		expect(await tutorRequests(stack.mock)).toHaveLength(0);

		// Re-open Preview and submit from Preview -> sent PNG bytes match Preview 1:1.
		await dock.getByTestId("submission-preview-button").click();
		await expect(dialog.getByTestId("preview-sheet-image")).toBeVisible({ timeout: 15_000 });
		const chatPost = page.waitForResponse(r => r.url().endsWith("/api/chat") && r.request().method() === "POST");
		await dialog.getByTestId("preview-submit").click();
		const res = await chatPost;
		expect(res.ok()).toBe(true);
		const sentBody = res.request().postDataJSON();
		expect(sentBody.input.type).toBe("thinking");
		expect(sentBody.input.text).toBe("");
		expect(sentBody.input.images).toHaveLength(1);
		expect(sentBody.input.images[0].data).toBe(previewBase64);
		await expect.poll(async () => (await tutorRequests(stack.mock)).length).toBe(1);

		// Wait for historical thinking card image, then verify board is marked Already sent and later ink leaves historical image untouched.
		const historicalImg = page.getByTestId("thinking-card").locator("img").first();
		await expect(historicalImg).toBeVisible({ timeout: 20_000 });
		const historicalSrcBefore = await historicalImg.getAttribute("src");
		await expect(bar).toContainText(/Already sent/i);

		const canvas2 = await openDrawingPad(page);
		await drawCanvasStroke(page, canvas2, { points: [[0.3, 0.25], [0.65, 0.75]] });
		await closeDrawingPad(page);

		await expect(bar).toContainText(/Included.*Updated/i);
		expect(await historicalImg.getAttribute("src")).toBe(historicalSrcBefore);
	} finally {
		await stack.cleanup();
	}
});

test("B05: opt-out survives Today navigation, newer ink, and send failure; Use latest sheet avoids duplicate sends", async ({ page }) => {
	const stack = await bootStack();
	try {
		const { cookie } = await loginApi(stack.baseUrl);
		const chat = await createChatSession(stack.baseUrl, cookie, { title: "B05 OptOut", kind: "practice" });
		await loginBrowser(page, stack.baseUrl);
		const chatUrl = stack.baseUrl + "/chat/" + chat.id;
		await page.goto(chatUrl);
		await composerInput(page).fill("[TRIGGER_PRACTICE_DRAFT]");
		await page.getByRole("button", { name: "Send" }).click();

		const dock = page.getByTestId("practice-dock");
		await expect(dock).toBeVisible({ timeout: 30_000 });
		const field = dock.getByTestId("practice-thinking-field").locator('[contenteditable="true"]');
		const bar = dock.getByTestId("submission-sheet-bar");

		// Draw stroke 1, then explicitly Exclude.
		const canvas = await openDrawingPad(page);
		await drawCanvasStroke(page, canvas, { points: [[0.2, 0.5], [0.7, 0.5]] });
		await closeDrawingPad(page);
		await expect(bar).toContainText(/Included/i);
		await dock.getByTestId("submission-sheet-toggle").click();
		await expect(bar).toContainText(/Excluded/i);
		await expect(dock.getByTestId("practice-send")).toBeDisabled();

		// Navigate to Today and back -> opt-out survives without reopening Drawing Pad.
		await page.goto(stack.baseUrl + "/dashboard");
		await page.goto(chatUrl);
		await expect(dock).toBeVisible({ timeout: 30_000 });
		await expect(bar).toContainText(/Excluded/i);

		// Draw newer ink -> stays Excluded with "newer ink" indicator.
		const canvas2 = await openDrawingPad(page);
		await drawCanvasStroke(page, canvas2, { points: [[0.25, 0.3], [0.75, 0.7]] });
		await closeDrawingPad(page);
		await expect(bar).toContainText(/Excluded.*newer ink/i);

		// Add text + foreign photo attachment, force one 500 send failure -> everything + opt-out preserved.
		await field.fill("My written derivation");
		await dock.getByTestId("practice-attach-input").setInputFiles({
			name: "foreign-photo.png",
			mimeType: "image/png",
			buffer: TINY_PNG,
		});
		await expect(dock.getByTestId("staged-attachment-item")).toContainText("foreign-photo.png");

		let failOnce = true;
		await page.route("**/api/chat", async route => {
			if (failOnce && route.request().method() === "POST") {
				failOnce = false;
				await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Simulated failure" }) });
				return;
			}
			await route.continue();
		});
		await dock.getByTestId("practice-send").click();
		await expect(field).toHaveText("My written derivation");
		await expect(dock.getByTestId("staged-attachment-item")).toContainText("foreign-photo.png");
		await expect(bar).toContainText(/Excluded.*newer ink/i);

		// Retry -> sends text + foreign attachment, NEVER the excluded sheet.
		await stack.mock.clearRequests();
		const retryPost = page.waitForResponse(r => r.url().endsWith("/api/chat") && r.request().method() === "POST");
		await dock.getByTestId("practice-send").click();
		const retryRes = await retryPost;
		expect(retryRes.ok()).toBe(true);
		const retryJson = retryRes.request().postDataJSON();
		expect(retryJson.input.text).toBe("My written derivation");
		expect(retryJson.input.attachments.map(a => a.filename)).toEqual(["foreign-photo.png"]);
		expect(retryJson.input.images ?? []).toHaveLength(0);
		await expect.poll(async () => (await tutorRequests(stack.mock)).length).toBe(1);

		// Stage snapshot A via Add to answer, then draw newer ink B -> Use latest sheet switches cleanly without duplicate.
		const canvas3 = await openDrawingPad(page);
		await addDrawingToAnswer(page);
		await expect(dock.getByTestId("staged-attachment-item")).toContainText("drawing.png");
		const canvas4 = await openDrawingPad(page);
		await drawCanvasStroke(page, canvas4, { points: [[0.5, 0.2], [0.5, 0.8]] });
		await closeDrawingPad(page);
		await expect(bar).toContainText(/Staged snapshot.*newer ink on sheet/i);
		await dock.getByTestId("submission-use-latest").click();
		await expect(dock.getByTestId("staged-attachment-item")).toHaveCount(0);
		await expect(bar).toContainText(/Drawing sheet.*Included/i);

		await stack.mock.clearRequests();
		const latestPost = page.waitForResponse(r => r.url().endsWith("/api/chat") && r.request().method() === "POST");
		await dock.getByTestId("practice-send").click();
		const latestRes = await latestPost;
		expect(latestRes.ok()).toBe(true);
		const latestJson = latestRes.request().postDataJSON();
		expect(latestJson.input.images).toHaveLength(1);
		expect(latestJson.input.attachments ?? []).toHaveLength(0);

		// Stage a snapshot and remove it from the tray -> sheet flips to Excluded (not auto-included).
		const canvas5 = await openDrawingPad(page);
		await drawCanvasStroke(page, canvas5, { points: [[0.2, 0.25], [0.8, 0.25]] });
		await page.getByRole("button", { name: "Add to answer" }).click();
		await expect(dock.getByTestId("staged-attachment-item")).toHaveCount(1);
		await dock.getByRole("button", { name: /Remove drawing\.png/i }).click();
		await expect(dock.getByTestId("staged-attachment-item")).toHaveCount(0);
		await expect(bar).toContainText(/Drawing sheet.*Excluded/i);
	} finally {
		await stack.cleanup();
	}
});

test.describe("Touch & disabled plugin", () => {
	test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true });

	test("B05: teaching free-response supports handwriting alone on touch, and disabled plugin hides sheet bar", async ({ page }) => {
		const stack = await bootStack();
		try {
			const { cookie } = await loginApi(stack.baseUrl);
			const chat = await createChatSession(stack.baseUrl, cookie, { title: "B05 Teach" });
			await loginBrowser(page, stack.baseUrl);
			await page.goto(stack.baseUrl + "/chat/" + chat.id);
			await composerInput(page).fill("[TRIGGER_FREE]");
			await page.getByRole("button", { name: "Send" }).click();

			const question = page.getByTestId("question-dock");
			await expect(question).toBeVisible({ timeout: 30_000 });
			const canvas = await openDrawingPad(page);
			await drawCanvasStroke(page, canvas, { points: [[0.25, 0.45], [0.75, 0.55]] });
			await closeDrawingPad(page);

			await expect(question.getByTestId("submission-sheet-bar")).toContainText(/Drawing sheet.*Included/i);
			const submitBtn = question.getByRole("button", { name: "Submit answer" });
			await expect(submitBtn).toBeEnabled();
			// Preview -> Submit inside QuestionDock (verifies HostDialog unmount before isCurrent check + byte-exact PNG).
			await question.getByTestId("submission-preview-button").tap();
			const qPreviewImg = page.getByTestId("preview-sheet-image");
			await expect(qPreviewImg).toBeVisible();
			const qPreviewSrc = await qPreviewImg.getAttribute("src");
			expect(qPreviewSrc).toMatch(/^data:image\/png;base64,/);
			const post = page.waitForResponse(r => r.url().endsWith("/api/chat") && r.request().method() === "POST");
			await page.getByTestId("preview-submit").tap();
			const res = await post;
			expect(res.ok()).toBe(true);
			const answerImages = res.request().postDataJSON().input.answer.images.answer;
			expect(answerImages).toHaveLength(1);
			expect(`data:${answerImages[0].mimeType};base64,${answerImages[0].data}`).toBe(qPreviewSrc);
		} finally {
			await stack.cleanup();
		}

		const disabledStack = await prepareStack();
		try {
			fs.writeFileSync(path.join(disabledStack.ctrl.dataDir, "plugins-state.json"),
				JSON.stringify({ version: 1, enabled: { "drawing-pad": false } }));
			await disabledStack.ctrl.start();
			const { cookie } = await loginApi(disabledStack.baseUrl);
			const chat = await createChatSession(disabledStack.baseUrl, cookie, { title: "No Pad", kind: "practice" });
			await loginBrowser(page, disabledStack.baseUrl);
			await page.goto(disabledStack.baseUrl + "/chat/" + chat.id);
			await composerInput(page).fill("[TRIGGER_PRACTICE_DRAFT]");
			await page.getByRole("button", { name: "Send" }).click();
			await expect(page.getByTestId("practice-dock")).toBeVisible({ timeout: 30_000 });
			await expect(page.getByTestId("submission-sheet-bar")).toHaveCount(0);
		} finally {
			await disabledStack.cleanup();
		}
	});
});
