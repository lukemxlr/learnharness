import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { bootStack, composerInput, createChatSession, loginApi, loginBrowser, prepareStack, tutorRequests } from "../helpers/e2e-session.mjs";
import { closeDrawingPad, drawCanvasStroke, openDrawingPad } from "../helpers/drawing-pad.mjs";

test.setTimeout(240_000);

const TINY_PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
	"base64",
);

test("B06: manual Check work from Drawing Pad records help, keeps problem and drafts editable, and keeps checked snapshot immutable", async ({ page }) => {
	const stack = await bootStack();
	try {
		const { cookie } = await loginApi(stack.baseUrl);
		const chat = await createChatSession(stack.baseUrl, cookie, { title: "B06 Interim", kind: "practice" });
		await loginBrowser(page, stack.baseUrl);
		await page.goto(stack.baseUrl + "/chat/" + chat.id);
		await composerInput(page).fill("[TRIGGER_PRACTICE_DRAFT]");
		await page.getByRole("button", { name: "Send" }).click();

		const dock = page.getByTestId("practice-dock");
		await expect(dock).toBeVisible({ timeout: 30_000 });
		const field = dock.getByTestId("practice-thinking-field").locator('[contenteditable="true"]');
		await field.fill("Initial working line 1");
		await dock.getByTestId("practice-attach-input").setInputFiles({
			name: "notes-photo.png",
			mimeType: "image/png",
			buffer: TINY_PNG,
		});
		await expect(dock.getByTestId("staged-attachment-item")).toContainText("notes-photo.png");

		// Open Drawing Pad, draw strokes -> verify NO automatic interim check fires.
		await stack.mock.clearRequests();
		const canvas = await openDrawingPad(page);
		const checkBtn = page.getByTestId("drawing-pad-check-btn");
		await expect(checkBtn).toBeDisabled();
		await drawCanvasStroke(page, canvas, { points: [[0.2, 0.4], [0.75, 0.45]] });
		await expect(checkBtn).toBeEnabled();
		expect(await tutorRequests(stack.mock)).toHaveLength(0);

		// Open Check work panel, choose "Explain a step", enter focus step, and send.
		await checkBtn.click();
		await expect(page.getByTestId("drawing-pad-check-panel")).toBeVisible();
		await page.locator('[data-interim-intent="explain-step"]').click();
		await page.getByTestId("drawing-pad-check-focus").fill("Step 2: denominator");

		const interimPost = page.waitForResponse(r => r.url().endsWith("/api/chat") && r.request().method() === "POST");
		await page.getByTestId("drawing-pad-check-send").click();
		const interimRes = await interimPost;
		expect(interimRes.ok()).toBe(true);
		const interimBody = interimRes.request().postDataJSON();
		expect(interimBody.input.type).toBe("interim-check");
		expect(interimBody.input.intent).toBe("explain-step");
		expect(interimBody.input.focusStep).toBe("Step 2: denominator");
		expect(interimBody.input.images).toHaveLength(1);
		expect(interimBody.input.images[0].mimeType).toBe("image/png");
		expect(interimBody.input.images[0].data.length).toBeGreaterThan(20);

		await expect.poll(async () => (await tutorRequests(stack.mock)).length, { timeout: 20_000 }).toBe(1);
		await closeDrawingPad(page);

		// Problem stays open, Help used is recorded, InterimCheckCard renders immutable thumbnail, and drafts remain intact & editable.
		await expect(dock).toBeVisible();
		await expect(page.getByTestId("conclude-card")).toHaveCount(0);
		await expect(page.getByTestId("practice-controls")).toContainText(/Help used/i, { timeout: 20_000 });
		const card = page.getByTestId("interim-check-card");
		await expect(card).toBeVisible({ timeout: 20_000 });
		await expect(card).toContainText(/Explain a step/i);
		await expect(card).toContainText("Step 2: denominator");
		const checkedImg = card.locator("img").first();
		await expect(checkedImg).toBeVisible();
		const checkedSrcBefore = await checkedImg.getAttribute("src");

		// Text, staged foreign photo, and live sheet (still Included, NOT Already sent) remain directly editable & submittable.
		await expect(field).toHaveText("Initial working line 1");
		await expect(dock.getByTestId("staged-attachment-item")).toContainText("notes-photo.png");
		await expect(dock.getByTestId("submission-sheet-bar")).toContainText(/Drawing sheet.*Included/i);
		await expect(dock.getByTestId("practice-send")).toBeEnabled();

		// Draw more ink on live sheet -> historical checked thumbnail stays untouched; final submit still works directly.
		const canvas2 = await openDrawingPad(page);
		await drawCanvasStroke(page, canvas2, { points: [[0.25, 0.7], [0.8, 0.75]] });
		await closeDrawingPad(page);
		expect(await checkedImg.getAttribute("src")).toBe(checkedSrcBefore);

		await field.fill("Initial working line 1 + revised step 2");
		const finalPost = page.waitForResponse(r => r.url().endsWith("/api/chat") && r.request().method() === "POST");
		await dock.getByTestId("practice-send").click();
		const finalRes = await finalPost;
		expect(finalRes.ok()).toBe(true);
		expect(finalRes.request().postDataJSON().input.type).toBe("thinking");
	} finally {
		await stack.cleanup();
	}
});

test("B06: failed interim check triggers no evaluation or help flag, and excluded sheet can be checked from Practice bar without changing opt-out", async ({ page }) => {
	const stack = await bootStack();
	try {
		const { cookie } = await loginApi(stack.baseUrl);
		const chat = await createChatSession(stack.baseUrl, cookie, { title: "B06 Failure", kind: "practice" });
		await loginBrowser(page, stack.baseUrl);
		await page.goto(stack.baseUrl + "/chat/" + chat.id);
		await composerInput(page).fill("[TRIGGER_PRACTICE_DRAFT]");
		await page.getByRole("button", { name: "Send" }).click();

		const dock = page.getByTestId("practice-dock");
		await expect(dock).toBeVisible({ timeout: 30_000 });
		const field = dock.getByTestId("practice-thinking-field").locator('[contenteditable="true"]');
		await field.fill("Draft text before failed check");

		const canvas = await openDrawingPad(page);
		await drawCanvasStroke(page, canvas, { points: [[0.2, 0.5], [0.7, 0.5]] });
		await closeDrawingPad(page);

		// Explicitly exclude sheet from final submission.
		const bar = dock.getByTestId("submission-sheet-bar");
		await dock.getByTestId("submission-sheet-toggle").click();
		await expect(bar).toContainText(/Excluded/i);

		// Force 500 on /api/chat -> interim check shows error, records NO Help used, triggers NO conclude, keeps drafts + Excluded.
		let failOnce = true;
		await page.route("**/api/chat", async route => {
			if (failOnce && route.request().method() === "POST") {
				failOnce = false;
				await route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "Simulated interim error" }) });
				return;
			}
			await route.continue();
		});

		await dock.getByTestId("submission-interim-check").click();
		const dialog = page.getByTestId("interim-check-dialog");
		await expect(dialog).toBeVisible();
		await dialog.locator('[data-interim-intent="direction"]').click();
		await dialog.getByTestId("interim-check-send").click();
		await expect(dialog.getByTestId("interim-check-error")).toBeVisible();
		await expect(page.getByTestId("conclude-card")).toHaveCount(0);
		await expect(page.getByTestId("practice-controls")).not.toContainText(/Help used/i);
		await expect(field).toHaveText("Draft text before failed check");
		await expect(bar).toContainText(/Excluded/i);

		// Retry succeeds -> Help used recorded, sheet stays Excluded (not silently re-included or marked Already sent).
		const okPost = page.waitForResponse(r => r.url().endsWith("/api/chat") && r.request().method() === "POST");
		await dialog.getByTestId("interim-check-send").click();
		const okRes = await okPost;
		expect(okRes.ok()).toBe(true);
		expect(okRes.request().postDataJSON().input.intent).toBe("direction");
		await expect(dialog).toBeHidden({ timeout: 15_000 });
		await expect(page.getByTestId("practice-controls")).toContainText(/Help used/i, { timeout: 20_000 });
		await expect(bar).toContainText(/Excluded/i);
		await expect(field).toHaveText("Draft text before failed check");
	} finally {
		await stack.cleanup();
	}
});

test("B06: open exams disallow interim checks, teaching chats reject interim-check with 400, and disabled Drawing Pad hides controls", async ({ page }) => {
	const stack = await bootStack();
	try {
		const { cookie } = await loginApi(stack.baseUrl);
		await loginBrowser(page, stack.baseUrl);

		// 1. Open exam simulation exposes zero interim-check controls and locks hints.
		const createSimRes = await fetch(`${stack.baseUrl}/api/exams/simulations`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Cookie: cookie },
			body: JSON.stringify({
				sourceMode: "prompt",
				title: "B06 Open Exam",
				subject: "Math",
				durationMinutes: 30,
				templateOnly: true,
				topics: ["Solve $x^2 - 4 = 0$"],
			}),
		});
		expect(createSimRes.status).toBe(201);
		const { simulation } = await createSimRes.json();
		await page.goto(`${stack.baseUrl}/exams/sim/${simulation.id}`, { waitUntil: "load" });
		await expect(page.getByTestId("exam-hints-locked")).toBeVisible();
		await expect(page.getByTestId("drawing-pad-check-btn")).toHaveCount(0);
		await expect(page.getByTestId("submission-interim-check")).toHaveCount(0);

		// 2. Server refuses interim-check on a teaching session with 400.
		const teachChat = await createChatSession(stack.baseUrl, cookie, { title: "B06 Teach Refusal" });
		const refused = await fetch(`${stack.baseUrl}/api/chat`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Cookie: cookie },
			body: JSON.stringify({
				chatId: teachChat.id,
				input: {
					type: "interim-check",
					problemCallId: "fake-id",
					occurrence: { messageId: "m1", contentIndex: 0, toolCallId: "fake-id", toolName: "problem" },
					intent: "hint",
					images: [{ type: "image", mimeType: "image/png", data: TINY_PNG.toString("base64") }],
				},
			}),
		});
		expect(refused.status).toBe(400);
	} finally {
		await stack.cleanup();
	}

	// 3. Disabled Drawing Pad hides all interim-check controls on Practice.
	const disabledStack = await prepareStack();
	try {
		fs.writeFileSync(path.join(disabledStack.ctrl.dataDir, "plugins-state.json"),
			JSON.stringify({ version: 1, enabled: { "drawing-pad": false } }));
		await disabledStack.ctrl.start();
		const { cookie } = await loginApi(disabledStack.baseUrl);
		const chat = await createChatSession(disabledStack.baseUrl, cookie, { title: "B06 No Pad", kind: "practice" });
		await loginBrowser(page, disabledStack.baseUrl);
		await page.goto(disabledStack.baseUrl + "/chat/" + chat.id);
		await composerInput(page).fill("[TRIGGER_PRACTICE_DRAFT]");
		await page.getByRole("button", { name: "Send" }).click();
		await expect(page.getByTestId("practice-dock")).toBeVisible({ timeout: 30_000 });
		await expect(page.getByTestId("submission-interim-check")).toHaveCount(0);
		await expect(page.getByTestId("drawing-pad-check-btn")).toHaveCount(0);
	} finally {
		await disabledStack.cleanup();
	}
});
