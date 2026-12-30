import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { bootStack, composerInput, loginApi, loginBrowser, prepareStack, tutorRequests } from "../helpers/e2e-session.mjs";
import { addDrawingToAnswer, closeDrawingPad, drawCanvasStroke, getCanvasSnapshot, openDrawingPad } from "../helpers/drawing-pad.mjs";

test.setTimeout(240_000);

function isMetadataRequest(body) {
	return Array.isArray(body.tools) && body.tools.some((t) => (t.function?.name ?? t.name) === "submit_session_metadata");
}

function makeThreeWorksheetCalls() {
	return {
		kind: "tool_calls",
		calls: [
			{
				id: "ws_p1",
				name: "problem",
				arguments: {
					statement: "Compute 3 + 4.",
					difficulty: "Medium",
					mode: "recall",
					source: "New",
					format: "Calculation",
					modelSolution: "3 + 4 = 7.",
				},
			},
			{
				id: "ws_p2",
				name: "problem",
				arguments: {
					statement: "Compute 5 + 6.",
					difficulty: "Medium",
					mode: "recall",
					source: "New",
					format: "Calculation",
					modelSolution: "5 + 6 = 11.",
				},
			},
			{
				id: "ws_p3",
				name: "problem",
				arguments: {
					statement: "Compute 7 + 8.",
					difficulty: "Medium",
					mode: "recall",
					source: "New",
					format: "Calculation",
					modelSolution: "7 + 8 = 15.",
				},
			},
		],
	};
}

async function startWorksheetSession(page, baseUrl, prompt, { count = 3, viewMode = "worksheet" } = {}) {
	await page.goto(baseUrl + "/chat/new?mode=practice");
	await page.getByText("Customize", { exact: true }).click();
	await page.getByLabel("Problems", { exact: true }).fill(String(count));
	await page.getByTestId("practice-setup-view-mode").selectOption(viewMode);
	await composerInput(page).fill(prompt);
	await page.getByRole("button", { name: "Send", exact: true }).click();
}

const photo = {
	name: "foreign-photo.png",
	mimeType: "image/png",
	buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"),
};

async function openBatchFixture(page) {
	const stack = await bootStack({
		mockOptions: {
			customAction(body, _images, latestText) {
				if (isMetadataRequest(body)) return null;
				if (latestText.includes("[B07_FILES]")) return makeThreeWorksheetCalls();
				return { kind: "text", chunks: ["Answers received."] };
			},
		},
	});
	try {
		await loginBrowser(page, stack.baseUrl);
		await startWorksheetSession(page, stack.baseUrl, "[B07_FILES]");
		await expect(page.getByTestId("worksheet-item-ws_p3")).toBeVisible({ timeout: 30_000 });
		return stack;
	} catch (error) {
		await stack.cleanup();
		throw error;
	}
}

test("B07: restored snapshots send once, including unfocused problems, and stale opt-out preserves unrelated files", async ({ page }) => {
	const stack = await openBatchFixture(page);
	try {
		const dock = page.getByTestId("practice-dock");
		const ids = [];
		for (const n of [1, 2, 3]) {
			await page.getByTestId(`worksheet-item-ws_p${n}`).click();
			await expect(dock).toHaveAttribute("data-problem", `ws_p${n}`);
			await dock.getByTestId("practice-thinking-field").locator('[contenteditable="true"]').fill(`Answer ${n}`);
			await drawCanvasStroke(page, await openDrawingPad(page), { points: [[0.2, n / 5], [0.8, n / 5]] });
			const upload = page.waitForResponse("**/api/attachments");
			await addDrawingToAnswer(page);
			ids.push((await (await upload).json()).id);
			await expect(dock.getByTestId("staged-attachment-item")).toHaveCount(1);
		}
		await drawCanvasStroke(page, await openDrawingPad(page), { points: [[0.5, 0.2], [0.5, 0.8]] });
		await closeDrawingPad(page);
		await dock.getByTestId("practice-attach-input").setInputFiles(photo);
		await expect(dock.getByTestId("staged-attachment-item")).toHaveCount(2);
		await page.getByTestId("worksheet-item-ws_p1").click();
		await expect(dock).toHaveAttribute("data-problem", "ws_p1");
		await page.reload();
		await expect(dock).toHaveAttribute("data-problem", "ws_p1", { timeout: 30_000 });
		await expect(dock.getByTestId("submission-sheet-status")).toContainText("Staged");
		await page.getByTestId("worksheet-batch-open-btn").click();
		const toggle = n => page.getByTestId(`batch-sheet-toggle-ws_p${n}`);
		await expect(toggle(1)).toContainText("Staged");
		await toggle(1).click();
		await expect(toggle(1)).toContainText("Excluded");
		await toggle(1).click();
		await expect(toggle(2)).toContainText("Staged");
		await expect(toggle(3)).toContainText(/newer ink/);
		await toggle(3).click();
		await expect(toggle(3)).toContainText("Excluded");
		const post = page.waitForResponse(r => r.url().endsWith("/api/chat") && r.request().method() === "POST");
		await page.getByTestId("worksheet-batch-confirm-btn").click();
		const response = await post;
		expect(response.ok()).toBe(true);
		const { items } = response.request().postDataJSON().input;
		expect(items.map(item => item.problemCallId)).toEqual(["ws_p1", "ws_p2", "ws_p3"]);
		for (const item of items) expect(item.images ?? []).toHaveLength(0);
		expect(items[0].attachments.map(a => a.id)).toEqual([ids[0]]);
		expect(items[1].attachments.map(a => a.id)).toEqual([ids[1]]);
		expect(items[2].attachments.map(a => a.filename)).toEqual([photo.name]);
	} finally {
		await stack.cleanup();
	}
});

test("B07: lost batch acknowledgement preserves snapshot exclusion on reload and individual resend", async ({ page }) => {
	test.setTimeout(180_000);
	const stack = await openBatchFixture(page);
	try {
		const dock = page.getByTestId("practice-dock");
		await page.getByTestId("worksheet-item-ws_p1").click();
		await expect(dock).toHaveAttribute("data-problem", "ws_p1");
		await dock.getByTestId("practice-thinking-field").locator('[contenteditable="true"]').fill("My answer");
		await drawCanvasStroke(page, await openDrawingPad(page), { points: [[0.2, 0.3], [0.8, 0.3]] });
		await addDrawingToAnswer(page);
		await expect(dock.getByTestId("staged-attachment-item")).toHaveCount(1);
		await dock.getByTestId("practice-attach-input").setInputFiles(photo);
		await expect(dock.getByTestId("staged-attachment-item")).toHaveCount(2);
		await drawCanvasStroke(page, await openDrawingPad(page), { points: [[0.4, 0.1], [0.4, 0.6]] });
		await addDrawingToAnswer(page);
		await expect(dock.getByTestId("staged-attachment-item")).toHaveCount(3);
		await page.getByTestId("worksheet-batch-open-btn").click();
		await page.getByTestId("batch-sheet-toggle-ws_p1").click();
		await expect(page.getByTestId("batch-sheet-toggle-ws_p1")).toContainText("Excluded");
		let status;
		await page.route("**/api/chat", async route => {
			const response = await route.fetch();
			status = response.status();
			await route.abort("connectionreset");
		}, { times: 1 });
		const lost = page.waitForEvent("requestfailed", req => req.url().endsWith("/api/chat"));
		await page.getByTestId("worksheet-batch-confirm-btn").click();
		const original = (await lost).postDataJSON().input.items[0];
		expect(status).toBe(200);
		expect(original.attachments.map(a => a.filename)).toEqual([photo.name]);
		const before = (await tutorRequests(stack.mock)).length;
		await page.reload();
		await page.getByTestId("worksheet-item-ws_p1").click();
		await expect(dock.getByTestId("staged-attachment-item")).toHaveCount(3);
		const resent = page.waitForResponse(r => r.url().endsWith("/api/chat") && r.request().method() === "POST");
		await dock.getByTestId("practice-send").click();
		const response = await resent;
		const input = response.request().postDataJSON().input;
		expect(input.type).toBe("thinking");
		expect(input.attemptId).toBe(original.attemptId);
		expect(input.attachments).toEqual(original.attachments);
		expect(input.images ?? []).toHaveLength(0);
		expect(await response.text()).toContain('"type":"turn-settled"');
		expect((await tutorRequests(stack.mock)).length).toBe(before);
		await expect(dock.getByTestId("staged-attachment-item")).toHaveCount(2);
	} finally {
		await stack.cleanup();
	}
});

test("B07: unfinished and failed uploads block selected problems across focus changes and keep drafts", async ({ page }) => {
	const stack = await openBatchFixture(page);
	let release;
	const hold = new Promise(resolve => { release = resolve; });
	try {
		const dock = page.getByTestId("practice-dock");
		const field = dock.getByTestId("practice-thinking-field").locator('[contenteditable="true"]');
		await page.getByTestId("worksheet-item-ws_p1").click();
		await field.fill("Keep my answer");
		await page.route("**/api/attachments", async route => {
			await hold;
			await route.fulfill({ status: 503, json: { error: "Synthetic failure" } });
		});
		const upload = page.waitForRequest("**/api/attachments");
		await dock.getByTestId("practice-attach-input").setInputFiles(photo);
		await upload;
		await page.getByTestId("worksheet-item-ws_p2").click();
		await expect(dock).toHaveAttribute("data-problem", "ws_p2");
		await field.fill("Other answer");
		await page.getByTestId("worksheet-batch-open-btn").click();
		const dialog = page.getByTestId("worksheet-batch-dialog");
		const confirm = dialog.getByTestId("worksheet-batch-confirm-btn");
		await expect(dialog).toContainText("Upload in progress");
		await expect(confirm).toBeDisabled();
		release();
		await expect(dialog).toContainText("Upload failed");
		await expect(confirm).toBeDisabled();
		await dialog.getByTestId("batch-check-ws_p1").uncheck();
		await expect(confirm).toBeEnabled();
		await dialog.getByRole("button", { name: "Cancel" }).click();
		await page.getByTestId("worksheet-item-ws_p1").click();
		await expect(field).toHaveText("Keep my answer");
	} finally {
		release();
		await stack.cleanup();
	}
});

test("B07: Single <-> Worksheet shares problems, keeps per-problem drafts & Drawing Pad sheets isolated, and solves in free order", async ({ page }) => {
	const stack = await bootStack({
		mockOptions: {
			customAction(body, _images, latestText) {
				if (isMetadataRequest(body)) return null;
				if (latestText.includes("[B07_FREE_ORDER]")) {
					return makeThreeWorksheetCalls();
				}
				if (latestText.includes("Draft for P3: 15") && !latestText.includes("Concluded.")) {
					return {
						kind: "tool_call",
						id: "conc_p3",
						name: "conclude",
						arguments: {
							problemCallId: "ws_p3",
							outcome: "solved",
							verdict: "P3 solved cleanly.",
							rung: "R0",
							missClass: null,
							retest: false,
						},
					};
				}
				if (latestText.includes("Concluded.")) {
					return { kind: "text", chunks: ["Great work on Problem 3! Problems 1 and 2 remain open."] };
				}
				return null;
			},
		},
	});
	try {
		await loginBrowser(page, stack.baseUrl);
		await startWorksheetSession(page, stack.baseUrl, "[B07_FREE_ORDER]");

		const worksheet = page.getByTestId("practice-worksheet-view");
		await expect(worksheet).toBeVisible({ timeout: 30_000 });
		await expect(worksheet.getByTestId("worksheet-item-ws_p1")).toContainText("Compute 3 + 4.");
		await expect(worksheet.getByTestId("worksheet-item-ws_p2")).toContainText("Compute 5 + 6.");
		await expect(worksheet.getByTestId("worksheet-item-ws_p3")).toContainText("Compute 7 + 8.");
		await expect(page.getByTestId("practice-view-worksheet")).toHaveAttribute("aria-pressed", "true");

		// Switch Single <-> Worksheet: zero new tutor requests and same 3 problems remain.
		const beforeToggleCount = (await tutorRequests(stack.mock)).length;
		await page.getByTestId("practice-view-single").click();
		await expect(worksheet).toBeHidden();
		await expect(page.getByTestId("worksheet-task-strip")).toBeVisible();
		await page.getByTestId("practice-view-worksheet").click();
		await expect(worksheet).toBeVisible();
		expect((await tutorRequests(stack.mock)).length).toBe(beforeToggleCount);

		const dock = page.getByTestId("practice-dock");
		const field = dock.getByTestId("practice-thinking-field").locator('[contenteditable="true"]');

		// Work on P1: text + Drawing Pad stroke.
		await worksheet.getByTestId("worksheet-item-ws_p1").click();
		await expect(dock).toHaveAttribute("data-problem", "ws_p1");
		await field.fill("Draft for P1: 7");
		const canvasP1 = await openDrawingPad(page);
		await drawCanvasStroke(page, canvasP1, { points: [[0.2, 0.45], [0.8, 0.45]] });
		const inkP1 = await getCanvasSnapshot(canvasP1);
		await closeDrawingPad(page);

		// Switch to P3: field is empty, sheet is separate; write & draw on P3.
		await worksheet.getByTestId("worksheet-item-ws_p3").click();
		await expect(dock).toHaveAttribute("data-problem", "ws_p3");
		await expect(field).toHaveText("");
		await field.fill("Draft for P3: 15");
		const canvasP3 = await openDrawingPad(page);
		await expect.poll(async () => (await getCanvasSnapshot(canvasP3)).buffer.equals(inkP1.buffer)).toBe(false);
		await drawCanvasStroke(page, canvasP3, { points: [[0.5, 0.2], [0.5, 0.8]] });
		const inkP3 = await getCanvasSnapshot(canvasP3);
		expect(inkP3.buffer.equals(inkP1.buffer)).toBe(false);
		await closeDrawingPad(page);

		// Switch back to P1 -> both text draft and Drawing Pad sheet are preserved!
		await worksheet.getByTestId("worksheet-item-ws_p1").click();
		await expect(dock).toHaveAttribute("data-problem", "ws_p1");
		await expect(field).toHaveText("Draft for P1: 7");
		const canvasP1Again = await openDrawingPad(page);
		await expect.poll(async () => (await getCanvasSnapshot(canvasP1Again)).buffer.equals(inkP1.buffer)).toBe(true);
		await closeDrawingPad(page);

		// Solve P3 first (free order): P3 concludes, P1 keeps its text draft and Drawing Pad ink.
		await worksheet.getByTestId("worksheet-item-ws_p3").click();
		await expect(field).toHaveText("Draft for P3: 15");
		const postP3 = page.waitForResponse((r) => r.url().endsWith("/api/chat") && r.request().method() === "POST");
		await dock.getByTestId("practice-send").click();
		const resP3 = await postP3;
		expect(resP3.ok()).toBe(true);
		expect(resP3.request().postDataJSON().input.problemCallId).toBe("ws_p3");

		await expect(worksheet).toContainText("1/3 done", { timeout: 25_000 });
		await expect(worksheet.getByTestId("worksheet-item-ws_p3")).toContainText("Solved");
		await worksheet.getByTestId("worksheet-item-ws_p1").click();
		await expect(dock).toHaveAttribute("data-problem", "ws_p1");
		await expect(field).toHaveText("Draft for P1: 7");
		const canvasP1After = await openDrawingPad(page);
		await expect.poll(async () => (await getCanvasSnapshot(canvasP1After)).buffer.equals(inkP1.buffer)).toBe(true);
		await closeDrawingPad(page);
	} finally {
		await stack.cleanup();
	}
});

test("B07: adaptive remaining list protects started work while adapting untouched problems", async ({ page }) => {
	let rejectedP1Attempt = false;
	let rejectedHardAttempt = false;
	const stack = await bootStack({
		mockOptions: {
			customAction(body, _images, latestText) {
				if (isMetadataRequest(body)) return null;
				if (latestText.includes("[B07_ADAPTIVE]")) {
					return makeThreeWorksheetCalls();
				}
				const serialized = JSON.stringify(body);
				if (latestText.includes("P3 solution = 15") && !serialized.includes("conc_p3_adapt")) {
					return {
						kind: "tool_calls",
						calls: [
							{
								id: "conc_p3_adapt",
								name: "conclude",
								arguments: {
									problemCallId: "ws_p3",
									outcome: "solved",
									verdict: "P3 solved quickly.",
									rung: "R0",
									missClass: null,
									retest: false,
								},
							},
							{
								id: "ws_p1_illegal",
								name: "problem",
								arguments: {
									replacesProblemCallId: "ws_p1",
									statement: "SHOULD_NEVER_REPLACE_STARTED_P1",
									difficulty: "Medium",
									mode: "composition",
									source: "New",
									format: "Calculation",
									modelSolution: "0",
								},
							},
							{
								id: "ws_p2_unapproved_hard",
								name: "problem",
								arguments: {
									replacesProblemCallId: "ws_p2",
									statement: "SHOULD_NEVER_BYPASS_LEVEL_CONSENT",
									difficulty: "Hard",
									mode: "composition",
									source: "New",
									format: "Calculation",
									modelSolution: "99",
								},
							},
							{
								id: "ws_p2_adapted",
								name: "problem",
								arguments: {
									replacesProblemCallId: "ws_p2",
									statement: "Adapted P2: Compute 40 + 2.",
									difficulty: "Medium",
									mode: "composition",
									source: "New",
									format: "Calculation",
									modelSolution: "40 + 2 = 42.",
								},
							},
						],
					};
				}
				if (serialized.includes("Cannot adaptively replace a problem the learner has already started.")) {
					rejectedP1Attempt = true;
				}
				if (serialized.includes("Set difficulty to Medium and match the problem to that level.")) {
					rejectedHardAttempt = true;
				}
				if (rejectedP1Attempt && rejectedHardAttempt) {
					return { kind: "text", chunks: ["Evaluated P3, kept started P1 intact, held approved difficulty, and adapted untouched P2."] };
				}
				if (latestText.includes("Concluded.")) {
					return { kind: "text", chunks: ["Evaluated P3."] };
				}
				return null;
			},
		},
	});
	try {
		await loginBrowser(page, stack.baseUrl);
		await startWorksheetSession(page, stack.baseUrl, "[B07_ADAPTIVE]");

		const worksheet = page.getByTestId("practice-worksheet-view");
		await expect(worksheet).toBeVisible({ timeout: 30_000 });
		const dock = page.getByTestId("practice-dock");
		const field = dock.getByTestId("practice-thinking-field").locator('[contenteditable="true"]');

		// Start P1 (protected); leave P2 untouched.
		await worksheet.getByTestId("worksheet-item-ws_p1").click();
		await field.fill("My started draft on P1");

		// Submit P3.
		await worksheet.getByTestId("worksheet-item-ws_p3").click();
		await field.fill("P3 solution = 15");
		const post = page.waitForResponse((r) => r.url().endsWith("/api/chat") && r.request().method() === "POST");
		await dock.getByTestId("practice-send").click();
		const res = await post;
		expect(res.ok()).toBe(true);
		const body = res.request().postDataJSON();
		expect(body.input.protectedProblemIds).toContain("ws_p1");
		expect(body.input.protectedProblemIds).not.toContain("ws_p2");

		// Wait for adapted P2 to appear with "Adapted" badge, while P1 stays untouched with its original draft.
		await expect(worksheet.getByTestId("worksheet-item-ws_p2_adapted")).toContainText("Adapted P2: Compute 40 + 2.", { timeout: 25_000 });
		await expect(worksheet.getByTestId("worksheet-adapted-ws_p2_adapted")).toBeVisible();
		await expect(worksheet).not.toContainText("SHOULD_NEVER_REPLACE_STARTED_P1");
		await expect(worksheet).not.toContainText("SHOULD_NEVER_BYPASS_LEVEL_CONSENT");
		await expect(worksheet.getByTestId("worksheet-item-ws_p1")).toContainText("Compute 3 + 4.");
		expect(rejectedP1Attempt).toBe(true);
		expect(rejectedHardAttempt).toBe(true);

		await worksheet.getByTestId("worksheet-item-ws_p1").click();
		await expect(field).toHaveText("My started draft on P1");
	} finally {
		await stack.cleanup();
	}
});

test("B07: batch submission honors B05 sheet opt-out, preserves unchecked drafts, and counts each answer once across partial failure + retry + duplicate batchId", async ({ page }) => {
	let p1Concluded = false;
	let failAfterP1Once = true;
	const stack = await bootStack({
		mockOptions: {
			customAction(body, _images, latestText) {
				if (isMetadataRequest(body)) return null;
				if (latestText.includes("[B07_BATCH]")) {
					return makeThreeWorksheetCalls();
				}
				const serialized = JSON.stringify(body);
				const hasP1Conclude = serialized.includes("conc_batch_p1");
				const hasP2Conclude = serialized.includes("conc_batch_p2");
				if (latestText.includes("P1 batch answer: 7") && !hasP1Conclude) {
					p1Concluded = true;
					return {
						kind: "tool_call",
						id: "conc_batch_p1",
						name: "conclude",
						arguments: {
							problemCallId: "ws_p1",
							outcome: "solved",
							verdict: "P1 batch correct.",
							rung: "R0",
							missClass: null,
							retest: false,
						},
					};
				}
				if (p1Concluded && hasP1Conclude && !hasP2Conclude) {
					if (failAfterP1Once) {
						failAfterP1Once = false;
						return { kind: "fault", status: 500, body: { error: { message: "Simulated drop after P1" } } };
					}
					return {
						kind: "tool_call",
						id: "conc_batch_p2",
						name: "conclude",
						arguments: {
							problemCallId: "ws_p2",
							outcome: "solved",
							verdict: "P2 batch correct.",
							rung: "R0",
							missClass: null,
							retest: false,
						},
					};
				}
				if (hasP1Conclude && hasP2Conclude) {
					return { kind: "text", chunks: ["Both P1 and P2 evaluated cleanly."] };
				}
				return null;
			},
		},
	});
	try {
		const { cookie } = await loginApi(stack.baseUrl);
		await loginBrowser(page, stack.baseUrl);
		await startWorksheetSession(page, stack.baseUrl, "[B07_BATCH]");

		const worksheet = page.getByTestId("practice-worksheet-view");
		await expect(worksheet).toBeVisible({ timeout: 30_000 });
		const chatId = new URL(page.url()).pathname.split("/").pop();
		const dock = page.getByTestId("practice-dock");
		const field = dock.getByTestId("practice-thinking-field").locator('[contenteditable="true"]');

		// Draft P1 with text + Drawing Pad sheet (included).
		await worksheet.getByTestId("worksheet-item-ws_p1").click();
		await field.fill("P1 batch answer: 7");
		const canvasP1 = await openDrawingPad(page);
		await drawCanvasStroke(page, canvasP1, { points: [[0.2, 0.4], [0.75, 0.4]] });
		await closeDrawingPad(page);

		// Draft P2 with text + Drawing Pad sheet (will be excluded inside batch dialog).
		await worksheet.getByTestId("worksheet-item-ws_p2").click();
		await field.fill("P2 batch answer: 11");
		const canvasP2 = await openDrawingPad(page);
		await drawCanvasStroke(page, canvasP2, { points: [[0.25, 0.6], [0.75, 0.6]] });
		await closeDrawingPad(page);

		// Draft P3 locally (will be left unchecked in batch dialog).
		await worksheet.getByTestId("worksheet-item-ws_p3").click();
		await field.fill("P3 stays local");

		// Open conscious batch submission dialog.
		await worksheet.getByTestId("worksheet-batch-open-btn").click();
		const dialog = page.getByTestId("worksheet-batch-dialog");
		await expect(dialog).toBeVisible();

		// Uncheck P3 and exclude P2's drawing sheet.
		await dialog.getByTestId("batch-check-ws_p3").uncheck();
		await dialog.getByTestId("batch-sheet-toggle-ws_p2").click();
		await expect(dialog.getByTestId("batch-sheet-toggle-ws_p2")).toContainText(/Excluded/i);
		await expect(dialog.getByTestId("worksheet-batch-confirm-btn")).toContainText("Submit 2 problems");

		// Confirm batch -> verify payload respects B05 opt-out and protected P3.
		const batchPost = page.waitForResponse((r) => r.url().endsWith("/api/chat") && r.request().method() === "POST");
		await dialog.getByTestId("worksheet-batch-confirm-btn").click();
		const batchRes = await batchPost;
		expect(batchRes.ok()).toBe(true);
		const batchPayload = batchRes.request().postDataJSON();
		expect(batchPayload.input.type).toBe("thinking-batch");
		expect(typeof batchPayload.input.batchId).toBe("string");
		expect(batchPayload.input.items.every(item => !!item.attemptId)).toBe(true);
		expect(batchPayload.input.items.map((i) => i.problemCallId)).toEqual(["ws_p1", "ws_p2"]);
		expect(batchPayload.input.items[0].images).toHaveLength(1);
		expect(batchPayload.input.items[1].images ?? []).toHaveLength(0);
		expect(batchPayload.input.protectedProblemIds).toContain("ws_p3");

		// Wait for partial failure after P1 concluded -> Retry button appears.
		const retryBtn = page.getByRole("button", { name: "Retry" });
		await expect(retryBtn).toBeVisible({ timeout: 25_000 });
		await expect(worksheet).toContainText("1/3 done");

		// Replaying the saved second answer through the individual dock must
		// acknowledge it without starting the failed tutor turn again.
		const replay = await fetch(`${stack.baseUrl}/api/chat`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Cookie: cookie },
			body: JSON.stringify({ ...batchPayload, input: { type: "thinking", ...batchPayload.input.items[1] } }),
		});
		expect(replay.status).toBe(200);
		expect(await replay.text()).toContain('"type":"turn-settled"');

		// Click Retry -> concludes P2 without duplicating P1.
		await retryBtn.click();
		await expect(worksheet).toContainText("2/3 done", { timeout: 25_000 });
		await expect(worksheet.getByTestId("worksheet-item-ws_p1")).toContainText("Solved");
		await expect(worksheet.getByTestId("worksheet-item-ws_p2")).toContainText("Solved");

		// P3 stays open with its untouched local draft.
		await worksheet.getByTestId("worksheet-item-ws_p3").click();
		await expect(dock).toHaveAttribute("data-problem", "ws_p3");
		await expect(field).toHaveText("P3 stays local");

		// Re-sending the exact same batchId is an idempotent 200 no-op.
		const dupRes = await fetch(`${stack.baseUrl}/api/chat`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Cookie: cookie },
			body: JSON.stringify(batchPayload),
		});
		expect(dupRes.status).toBe(200);

		// Verify learner memory counted P1 and P2 exactly ONCE each (and NOT P3).
		const memRes = await fetch(`${stack.baseUrl}/api/learner/memory`, { headers: { Cookie: cookie } });
		expect(memRes.status).toBe(200);
		const snapshot = await memRes.json();
		const chatEvidence = snapshot.evidence.filter((e) => e.chatId === chatId);
		expect(chatEvidence).toHaveLength(2);
		expect(chatEvidence.map((e) => e.toolCallId).sort()).toEqual(["conc_batch_p1", "conc_batch_p2"]);
		expect(chatEvidence.every((e) => e.original.outcome === "solved" && e.original.rung === "R0")).toBe(true);
	} finally {
		await stack.cleanup();
	}
});

test("B07: works cleanly without Drawing Pad (disabled plugin) across Single -> Worksheet populate and batch submit", async ({ page }) => {
	const stack = await prepareStack({
		mockOptions: {
			customAction(body, _images, latestText) {
				if (isMetadataRequest(body)) return null;
				if (latestText.includes("[B07_NO_PAD]")) {
					return {
						kind: "tool_call",
						id: "ws_np_1",
						name: "problem",
						arguments: {
							statement: "Compute 2 + 2.",
							difficulty: "Medium",
							mode: "recall",
							source: "New",
							format: "Calculation",
							modelSolution: "2 + 2 = 4.",
						},
					};
				}
				if (latestText.includes("[Worksheet] Pose up to")) {
					return {
						kind: "tool_calls",
						calls: [
							{
								id: "ws_np_2",
								name: "problem",
								arguments: {
									statement: "Compute 6 + 6.",
									difficulty: "Medium",
									mode: "recall",
									source: "New",
									format: "Calculation",
									modelSolution: "6 + 6 = 12.",
								},
							},
							{
								id: "ws_np_3",
								name: "problem",
								arguments: {
									statement: "Compute 9 + 1.",
									difficulty: "Medium",
									mode: "recall",
									source: "New",
									format: "Calculation",
									modelSolution: "9 + 1 = 10.",
								},
							},
						],
					};
				}
				if (latestText.includes("NoPad P1: 4") && latestText.includes("NoPad P3: 10") && !latestText.includes("Concluded.")) {
					return {
						kind: "tool_calls",
						calls: [
							{
								id: "conc_np_1",
								name: "conclude",
								arguments: {
									problemCallId: "ws_np_1",
									outcome: "solved",
									verdict: "Correct.",
									rung: "R0",
									missClass: null,
									retest: false,
								},
							},
							{
								id: "conc_np_3",
								name: "conclude",
								arguments: {
									problemCallId: "ws_np_3",
									outcome: "solved",
									verdict: "Correct.",
									rung: "R0",
									missClass: null,
									retest: false,
								},
							},
						],
					};
				}
				if (latestText.includes("Concluded.")) {
					return { kind: "text", chunks: ["Evaluated both submitted problems."] };
				}
				return null;
			},
		},
	});
	try {
		fs.writeFileSync(
			path.join(stack.ctrl.dataDir, "plugins-state.json"),
			JSON.stringify({ version: 1, enabled: { "drawing-pad": false } }),
		);
		await stack.ctrl.start();
		await loginBrowser(page, stack.baseUrl);
		await startWorksheetSession(page, stack.baseUrl, "[B07_NO_PAD]", { count: 3, viewMode: "single" });

		const dock = page.getByTestId("practice-dock");
		await expect(dock).toBeVisible({ timeout: 30_000 });
		await expect(page.locator('[data-plugin-action="drawing-pad/draw"]')).toHaveCount(0);
		await expect(page.getByTestId("submission-sheet-bar")).toHaveCount(0);

		// Switch Single -> Worksheet mid-session: zero extra tutor calls until learner clicks Load remaining.
		const beforeCount = (await tutorRequests(stack.mock)).length;
		await page.getByTestId("practice-view-worksheet").click();
		const worksheet = page.getByTestId("practice-worksheet-view");
		await expect(worksheet).toBeVisible();
		expect((await tutorRequests(stack.mock)).length).toBe(beforeCount);

		const populateBtn = worksheet.getByTestId("worksheet-populate-btn");
		await expect(populateBtn).toContainText("Load remaining (2)");
		await populateBtn.click();
		await expect(worksheet.getByTestId("worksheet-item-ws_np_2")).toContainText("Compute 6 + 6.", { timeout: 25_000 });
		await expect(worksheet.getByTestId("worksheet-item-ws_np_3")).toContainText("Compute 9 + 1.");

		// Draft P1 and P3 in free order and submit via batch dialog without Drawing Pad.
		const field = dock.getByTestId("practice-thinking-field").locator('[contenteditable="true"]');
		await worksheet.getByTestId("worksheet-item-ws_np_1").click();
		await field.fill("NoPad P1: 4");
		await worksheet.getByTestId("worksheet-item-ws_np_3").click();
		await field.fill("NoPad P3: 10");

		await worksheet.getByTestId("worksheet-batch-open-btn").click();
		const dialog = page.getByTestId("worksheet-batch-dialog");
		await expect(dialog).toBeVisible();
		await expect(dialog.getByTestId("worksheet-batch-confirm-btn")).toContainText("Submit 2 problems");
		await dialog.getByTestId("worksheet-batch-confirm-btn").click();

		await expect(worksheet).toContainText("2/3 done", { timeout: 25_000 });
		await expect(worksheet.getByTestId("worksheet-item-ws_np_1")).toContainText("Solved");
		await expect(worksheet.getByTestId("worksheet-item-ws_np_3")).toContainText("Solved");
		await expect(worksheet.getByTestId("worksheet-item-ws_np_2")).toContainText("Not started");
	} finally {
		await stack.cleanup();
	}
});
