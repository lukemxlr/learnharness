import fs from "node:fs";
import path from "node:path";
import { buildSample3PagePdf, createSolidPng } from "../helpers/test-assets.mjs";
import { expect, test } from "@playwright/test";
import { prepareStack, composerInput, createChatSession, loginApi, loginBrowser, tutorRequests, viewportContextOptions } from "../helpers/e2e-session.mjs";
import { addDrawingToAnswer, analyzePngPixels, closeDrawingPad, drawCanvasStroke, getCanvasSnapshot, openDrawingPad } from "../helpers/drawing-pad.mjs";

const text = "Ich zerlege 8 in 3 und 5.";

async function returnViaToday(page, chatId, whileAway) {
	const today = page.getByTestId("nav-dashboard");
	if (!(await today.isVisible())) await page.getByTestId("sidebar-menu-trigger").click();
	await today.click();
	await expect(page.getByRole("heading", { name: "Today" })).toBeVisible();
	await whileAway?.();
	const row = page.locator(`[data-session-id="${chatId}"]`);
	if (!(await today.isVisible())) await page.getByTestId("sidebar-menu-trigger").click();
	await row.click();
	await expect(page).toHaveURL(new RegExp(`/chat/${chatId}$`));
}

async function prepareSheet(page) {
	const canvas = await openDrawingPad(page);
	await drawCanvasStroke(page, canvas, { points: [[0.2, 0.5], [0.7, 0.5]] });
	const a = await getCanvasSnapshot(canvas);
	expect(analyzePngPixels(a.buffer).strokePixelCount).toBeGreaterThan(0);
	await addDrawingToAnswer(page);
	const preview = page.getByTestId("practice-dock").getByTestId("staged-attachment-item").locator("img");
	await expect(preview).toHaveCount(1);
	await expect.poll(() => preview.evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
	const src = await preview.getAttribute("src");
	expect(src).toBeTruthy();

	// B belongs to the editable sheet only. Reopening must not silently replace A.
	const reopened = await openDrawingPad(page);
	await drawCanvasStroke(page, reopened, { points: [[0.4, 0.2], [0.4, 0.8]] });
	const ab = await getCanvasSnapshot(reopened);
	expect(analyzePngPixels(ab.buffer).strokePixelCount).toBeGreaterThan(analyzePngPixels(a.buffer).strokePixelCount);
	await closeDrawingPad(page);
	await expect(preview).toHaveAttribute("src", src);
	return { src, ink: ab.buffer };
}

for (const viewport of ["VP-DESK-REF", "VP-MD-PORT"]) {
	test.describe(viewport, () => {
		test.use(viewportContextOptions(viewport));
		for (const scenario of ["panel", "text + image", "text", "image", "files", "retry", "away", "expiry", "expiry after Today"]) {
			const control = scenario === "panel";
			const id = control ? "01" : scenario === "files" ? "03" : scenario === "retry" ? "04" : scenario === "away" ? "05" : scenario.startsWith("expiry") ? "06" : "02";
			test(`T1-PRACTICE-DRAFT-${id}: ${control ? "Study Progress" : "Today and history"} / ${scenario}`, async ({ page }) => {
				test.setTimeout(120_000);
				const stack = await prepareStack({ mockOptions: { chunkDelayMs: 5 } });
				try {
					if (scenario === "files") {
						fs.writeFileSync(path.join(stack.ctrl.dataDir, "plugins-state.json"),
							JSON.stringify({ version: 1, enabled: { "drawing-pad": false } }));
					}
					await stack.ctrl.start();
					const { cookie } = await loginApi(stack.baseUrl);
					const chat = await createChatSession(stack.baseUrl, cookie, { title: "Entwurf A", kind: "practice" });
					await loginBrowser(page, stack.baseUrl);
					await page.goto(`${stack.baseUrl}/chat/${chat.id}`);
					await composerInput(page).fill("[TRIGGER_PRACTICE_DRAFT]");
					await page.getByRole("button", { name: "Send" }).click();

					const dock = page.getByTestId("practice-dock");
					const field = dock.getByTestId("practice-thinking-field").locator('[data-file-path-input][contenteditable="true"]');
					const items = dock.getByTestId("staged-attachment-item");
					const send = dock.getByTestId("practice-send");
					await expect(dock.getByText("Berechne 17 + 8.")).toBeVisible();
					await expect(page.getByTestId("question-dock")).toHaveCount(0);
					const problem = await dock.getAttribute("data-problem");
					expect(problem).toBeTruthy();
					const expectedText = scenario === "image" ? "" : text;
					if (expectedText) await field.fill(expectedText);
					if (scenario === "away") {
						const keys = () => page.evaluate(() => Object.keys(sessionStorage).filter(key => key.includes(":practice:")));
						await expect.poll(keys).toHaveLength(1);
						// A parked dismissal alone is not definitive. Simulate both
						// outcomes by leaving the record intact or settling off-screen.
						const dismiss = "**/api/chats/" + chat.id + "/dismiss";
						await page.route(dismiss, route => route.fulfill({ status: 202, json: { parked: true } }), { times: 1 });
						// Escape inside the editor is reserved for dictation.
						await dock.getByText("Berechne 17 + 8.").click();
						await page.keyboard.press("Escape");
						const parked = page.waitForResponse(dismiss);
						await page.getByRole("button", { name: "Try later" }).click();
						expect((await parked).status()).toBe(202);
						await expect(composerInput(page)).toBeVisible();
						await expect.poll(keys).toHaveLength(1);
						if (viewport === "VP-MD-PORT") {
							await returnViaToday(page, chat.id);
							await expect(field).toHaveText(text);
							return;
						}
						await returnViaToday(page, chat.id, async () => {
							const response = await fetch(stack.baseUrl + "/api/chats/" + chat.id + "/dismiss", {
								method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" },
								body: JSON.stringify({ input: { type: "dismiss-problem", problemCallId: problem, reason: "later" } }),
							});
							expect(response.status).toBe(200);
						});
						await expect(composerInput(page)).toBeVisible();
						await expect.poll(keys).toHaveLength(1); // B04 keeps a parked attempt.
						return;
					}
					if (scenario.startsWith("expiry")) {
						const photo = { name: "photo.png", mimeType: "image/png", buffer: createSolidPng(32, 32, [220, 38, 38, 255]) };
						const picker = dock.getByTestId("practice-attach-input");
						// WebKit can lose an in-memory file during request interception. Re-select
						// the same disk-backed file, as with a native file picker.
						const reselect = viewport === "VP-MD-PORT";
						const selection = reselect ? test.info().outputPath(photo.name) : photo;
						if (typeof selection === "string") fs.writeFileSync(selection, photo.buffer);
						await picker.setInputFiles(selection);
						await expect(items).toHaveCount(1);
						// Keep interception enabled while the chat POST is held.
						const failExtra = viewport === "VP-DESK-REF" && scenario === "expiry after Today";
						if (failExtra) {
							await page.route("**/api/attachments", route => route.fulfill({
								status: 503, json: { error: "Extra upload failed" },
							}));
						}
						let release;
						const hold = new Promise(resolve => { release = resolve; });
						await page.route("**/api/chat", async route => { await hold; await route.continue(); }, { times: 1 });
						const request = page.waitForRequest("**/api/chat");
						try {
							await send.click();
							await request;
							if (scenario === "expiry after Today") {
								await returnViaToday(page, chat.id);
								await expect(field).toHaveText(text);
								await expect(items).toHaveCount(1);
							}
							await page.evaluate(() => {
								const key = Object.keys(sessionStorage).find(key => key.includes(":practice:"));
								const entry = JSON.parse(sessionStorage.getItem(key));
								entry.saved -= 3600001;
								sessionStorage.setItem(key, JSON.stringify(entry));
							});
							if (failExtra) {
								await picker.setInputFiles({ ...photo, name: "extra.png" });
								await expect(dock.getByText("Extra upload failed")).toBeVisible();
								await expect(items).toHaveCount(1);
							}
							if (reselect) {
								await dock.getByRole("button", { name: "Remove photo.png" }).click();
								await picker.setInputFiles(selection);
								await expect(items).toHaveCount(1);
							}
						} finally { release(); }
						expect((await (await request).response()).ok()).toBe(true);
						await expect(field).toHaveText("");
						await expect(items).toHaveCount(reselect ? 1 : 0);
						return;
					}
					if (scenario === "files") {
						await expect(page.locator('[data-plugin-action="drawing-pad/draw"]')).toHaveCount(0);
						const input = dock.getByTestId("practice-attach-input");
						const photo = { name: "photo.png", mimeType: "image/png", buffer: createSolidPng(32, 32, [220, 38, 38, 255]) };
						const pdf = { name: "work.pdf", mimeType: "application/pdf", buffer: buildSample3PagePdf() };
						await input.setInputFiles([photo, pdf]);
						await expect(items).toHaveCount(2);
						await returnViaToday(page, chat.id);
						await expect(field).toHaveText(text);
						await expect(items).toHaveCount(2);
						await dock.getByRole("button", { name: "Remove photo.png" }).click();
						await field.press("Control+a");
						await field.press("Backspace");
						await expect(field).toHaveText("");
						await expect(field).toHaveAttribute("data-empty", "true");
						await returnViaToday(page, chat.id);
						await expect(field).toHaveText("");
						await expect(items).toHaveCount(1);
						await expect(send).toBeEnabled();
						await dock.getByRole("button", { name: "Remove work.pdf" }).click();
						await returnViaToday(page, chat.id);
						await expect(items).toHaveCount(0);
						await input.setInputFiles(pdf);
						await expect(items).toHaveCount(1);
						let release;
						const hold = new Promise(resolve => { release = resolve; });
						await page.route("**/api/attachments", async route => { await hold; await route.continue(); }, { times: 1 });
						try {
							await input.setInputFiles(photo);
							await expect(dock.getByTestId("attachment-uploading")).toBeVisible();
							await returnViaToday(page, chat.id);
						} finally { release(); }
						await expect(dock.getByTestId("attachment-uploading")).toHaveCount(0);
						await expect(items).toHaveCount(1);
						await expect(items).toContainText("work.pdf");
						await expect(send).toBeEnabled();
						const practiceKeys = () => page.evaluate(() => Object.keys(sessionStorage).filter(key => key.includes(":practice:")));
						expect(await practiceKeys()).toHaveLength(1);
						await dock.getByText("Berechne 17 + 8.").click();
						await page.keyboard.press("Escape");
						const dismissed = page.waitForResponse(r => r.url().endsWith("/dismiss"));
						await page.getByRole("button", { name: "Try later" }).click();
						expect((await dismissed).ok()).toBe(true);
						await expect.poll(practiceKeys).toHaveLength(1); // B04 keeps a parked attempt.
						await composerInput(page).fill("[TRIGGER_PRACTICE_DRAFT]");
						await page.getByRole("button", { name: "Send", exact: true }).click();
						await expect(dock).toBeVisible();
						await expect(dock).not.toHaveAttribute("data-problem", problem);
						await expect(field).toHaveText("");
						await expect(items).toHaveCount(0);
						return;
					}
					const sheet = scenario === "text" ? null : await prepareSheet(page);
					await expect(field).toHaveText(expectedText);
					await expect(items).toHaveCount(sheet ? 1 : 0);
					await expect(send).toBeEnabled();
					await stack.mock.clearRequests();

					if (scenario === "retry") {
						await page.route("**/api/chat", route => route.fulfill({ status: 400, body: "Rejected by test" }), { times: 1 });
						const refused = page.waitForResponse(r => r.url().endsWith("/api/chat") && r.status() === 400);
						await send.click();
						await refused;
						await expect(field).toHaveText(text);
					}
					if (control) {
						await page.getByTestId("session-memory-toggle").click();
						await expect(page.getByTestId("session-memory-panel")).toBeVisible();
						await page.getByRole("button", { name: "Close Study Progress panel" }).click();
						await expect(page.getByTestId("session-memory-panel")).toBeHidden();
					} else {
						await returnViaToday(page, chat.id);
					}

					await expect(dock).toHaveAttribute("data-problem", problem);
					await expect(field).toBeVisible();
					// Collect all symptoms even when the first assertion fails.
					await expect.soft(field).toHaveText(expectedText, { timeout: 2000 });
					await expect.soft(items).toHaveCount(sheet ? 1 : 0, { timeout: 2000 });
					await expect.soft(send).toBeEnabled({ timeout: 2000 });
					if (sheet) {
						if (await items.count()) {
							await expect.soft(items.locator("img")).toHaveAttribute("src", sheet.src);
							await expect.poll(() => items.locator("img").evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
						}
						const current = await getCanvasSnapshot(await openDrawingPad(page));
						expect.soft(current.buffer.equals(sheet.ink), "Editable sheet still contains A+B").toBe(true);
					}
					expect(await tutorRequests(stack.mock)).toHaveLength(0);
					if (scenario === "retry") {
						await closeDrawingPad(page);
						// Keep the successful POST alive across an unmount. On tablet,
						// change just the text in the reopened dock before acceptance.
						let release;
						const hold = new Promise(resolve => { release = resolve; });
						await page.route("**/api/chat", async route => { await hold; await route.continue(); }, { times: 1 });
						const storedKey = await page.evaluate(() => Object.keys(sessionStorage).find(key => key.includes(":practice:")));
						const occurrence = JSON.parse(decodeURIComponent(storedKey.split(":practice:")[1]));
						const request = page.waitForRequest("**/api/chat");
						const nextText = viewport === "VP-MD-PORT" ? text + " 25!" : "";
						try {
							await send.click();
							await request;
							await returnViaToday(page, chat.id);
							await expect(field).toHaveText(text);
							await expect(items).toHaveCount(1);
							if (nextText) {
								await field.press("End");
								await field.pressSequentially(" 25!");
								await expect(field).toHaveText(nextText);
							}
						} finally { release(); }
						const accepted = await (await request).response();
						expect(accepted.ok()).toBe(true);
						const { input } = accepted.request().postDataJSON();
						expect(input.type).toBe("thinking");
						expect(input.text).toBe(text);
						expect(input.occurrence.toolCallId).toBe(problem);
						expect([input.occurrence.messageId, input.occurrence.contentIndex, input.occurrence.toolCallId, input.occurrence.toolName]).toEqual(occurrence);
						expect(input.attachments.map(item => item.id)).toEqual([sheet.src.split("/").pop()]);
						await expect(field).toHaveText(nextText);
						await expect(items).toHaveCount(0);
						await expect.poll(async () => (await tutorRequests(stack.mock)).length).toBe(1);
						await returnViaToday(page, chat.id);
						await expect(field).toHaveText(nextText);
						await expect(items).toHaveCount(0);
					}
				} finally {
					await stack.cleanup();
				}
			});
		}
	});
}
