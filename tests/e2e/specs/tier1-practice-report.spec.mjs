import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { composerInput, createChatSession, loginApi, loginBrowser, prepareStack, tutorRequests } from "../helpers/e2e-session.mjs";
import { closeDrawingPad, drawCanvasStroke, openDrawingPad } from "../helpers/drawing-pad.mjs";

test.setTimeout(240_000);
const context = { subject: "Mathematics", topic: "Addition" };
const dock = page => page.getByTestId("practice-dock");
const field = page => dock(page).getByTestId("practice-thinking-field").locator('[contenteditable="true"]');
const chatId = page => new URL(page.url()).pathname.split("/").pop();
const reportUrl = (page, id = chatId(page)) => new URL(`/api/chats/${id}/practice/report`, page.url()).href;
const button = (root, name) => root.getByRole("button", { name, exact: true });
const reply = text => ({ kind: "text", chunks: [text] });
function problem(n, extra = {}) {
	return { id: "p" + n, name: "problem", arguments: {
		statement: `Compute ${n} + 6.`, modelSolution: `The sum is ${n + 6}.`,
		difficulty: "Medium", mode: "recall", source: "New", format: "Calculation", ...extra,
	} };
}
function conclude(n, extra = {}) {
	return { kind: "tool_call", id: "grade_" + n, name: "conclude", arguments: {
		problemCallId: "p" + n, outcome: "solved", verdict: "Sum verified.", rung: "R0",
		missClass: null, retest: false, ...extra,
	} };
}

async function scenario(page, run, { seed, disabled = [], action } = {}) {
	const stack = await prepareStack({ mockOptions: {
		customAction(body, images, text) {
			if (body.tools?.some(t => (t.function?.name ?? t.name) === "submit_session_metadata")) return null;
			if (text.includes("[B08_SHEET]")) return { kind: "tool_calls", calls: [1, 2, 3].map(n => problem(n)) };
			return action?.(text, JSON.stringify(body)) ?? reply("Check the units digit again.");
		},
	} });
	try {
		if (disabled.length) fs.writeFileSync(path.join(stack.ctrl.dataDir, "plugins-state.json"),
			JSON.stringify({ version: 1, enabled: Object.fromEntries(disabled.map(id => [id, false])) }));
		seed?.(stack.ctrl.dataDir);
		await stack.ctrl.start();
		await loginBrowser(page, stack.baseUrl);
		await run(stack);
	} finally {
		await stack.cleanup();
	}
}

async function start(page, stack, learningContext = context) {
	const { cookie } = await loginApi(stack.baseUrl);
	const chat = await createChatSession(stack.baseUrl, cookie, { title: "Addition practice", kind: "practice", learningContext });
	await page.goto(stack.baseUrl + "/chat/" + chat.id);
	await composerInput(page).fill("[B08_SINGLE]");
	await button(page, "Send").click();
	await expect(dock(page)).toHaveAttribute("data-problem", "p1", { timeout: 30_000 });
}

async function read(page, url = reportUrl(page)) {
	const response = await page.request.get(url);
	expect(response.status()).toBe(200);
	return response.json();
}

async function review(page) {
	const trigger = page.getByTestId("practice-review");
	await trigger.focus();
	await trigger.press("Enter");
	const dialog = page.getByRole("dialog", { name: "Review session" }).getByTestId("practice-report");
	await expect(dialog.getByTestId("report-item-1")).toBeVisible();
	return dialog;
}

async function expand(dialog, n = 1) {
	const item = dialog.getByTestId("report-item-" + n);
	if (!(await item.evaluate(el => el.open))) await item.locator("summary").click();
	await expect(item.getByTestId("report-answer")).toBeVisible();
	return item;
}

async function draw(page, y) {
	const canvas = await openDrawingPad(page);
	await drawCanvasStroke(page, canvas, { points: [[0.2, y], [0.8, y]] });
	await closeDrawingPad(page);
}

async function submit(page, text) {
	await field(page).fill(text);
	const posted = page.waitForResponse(r => r.url().endsWith("/api/chat") && r.request().method() === "POST");
	await dock(page).getByTestId("practice-send").click();
	const response = await posted;
	expect(response.ok()).toBe(true);
	return response.request().postDataJSON().input;
}

const single = text => text.includes("[B08_SINGLE]") ? { kind: "tool_call", ...problem(1) } : null;

test("B08: interim help, keyboard jump to the original answer and focus return preserve ongoing work", async ({ page }) => {
	await scenario(page, async stack => {
		await start(page, stack);
		await draw(page, 0.3);
		await dock(page).getByTestId("submission-interim-check").click();
		const check = page.getByTestId("interim-check-dialog");
		await check.locator('[data-interim-intent="direction"]').click();
		await check.getByTestId("interim-check-send").click();
		await expect(page.getByTestId("practice-controls")).toContainText("Help used", { timeout: 30_000 });
		await submit(page, "After the hint I get 7");
		await expect(page.getByTestId("next-problem-button")).toBeVisible({ timeout: 30_000 });
		await page.getByTestId("next-problem-button").click();
		await expect(dock(page)).toHaveAttribute("data-problem", "p2", { timeout: 30_000 });
		await field(page).fill("Unsent correction");
		const dialog = await review(page);
		const { report } = await read(page);
		const [item] = report.items;
		expect(item.group).toBe("assisted");
		expect(item.assisted).toBe(true);
		expect(item.answers.map(a => a.text)).toEqual(["After the hint I get 7"]);
		expect(item.help.map(h => h.label)).toContain("Interim check");
		expect(report.priorityKey).toBe(item.key);
		await button(dialog, "Review priority mistake").press("Enter");
		const answer = dialog.getByTestId("report-item-1").getByTestId("report-answer");
		await expect(answer).toBeFocused();
		await expect(answer).toContainText("After the hint I get 7");
		await expect(dialog.getByTestId("report-item-1")).toContainText("With help");
		await expect(dialog).toContainText(/interim check/i);
		await expect(dialog).toContainText("Help used");
		await expect(dialog).not.toContainText("The sum is 8.");
		await button(dialog, "Close").press("Enter");
		await expect(page.getByTestId("practice-review")).toBeFocused();
		await expect(field(page)).toHaveText("Unsent correction");
		await field(page).fill("My second sum is 8");
		await expect(dock(page).getByTestId("practice-send")).toBeEnabled();
	}, { action(text) {
		if (text.includes("[NEXT PROBLEM]")) return { kind: "tool_call", ...problem(2) };
		if (text.includes("After the hint I get 7")) return conclude(1, {
			outcome: "solvedWithHints", rung: "R1", missClass: "execution", verdict: "Check the carry.",
		});
		return single(text);
	} });
});

test("B08: reverse-order worksheet drafts, excluded ink, partial failure and retry keep one answer per task", async ({ page }) => {
	let dropped = false;
	await scenario(page, async stack => {
		await page.goto(stack.baseUrl + "/chat/new?mode=practice");
		await page.getByText("Customize", { exact: true }).click();
		await page.getByLabel("Problems", { exact: true }).fill("3");
		await page.getByRole("combobox", { name: /Difficulty/ }).selectOption("Medium");
		await page.getByTestId("practice-setup-view-mode").selectOption("worksheet");
		await composerInput(page).fill("[B08_SHEET]");
		await button(page, "Send").click();
		const sheet = page.getByTestId("practice-worksheet-view");
		await expect(sheet).toBeVisible({ timeout: 30_000 });
		for (const n of [3, 2, 1]) {
			await sheet.getByTestId("worksheet-item-p" + n).click();
			await expect(dock(page)).toHaveAttribute("data-problem", "p" + n);
			await field(page).fill("Answer number " + n);
			if (n === 2) await draw(page, 0.5);
		}
		await sheet.getByTestId("worksheet-batch-open-btn").click();
		const batch = page.getByTestId("worksheet-batch-dialog");
		await batch.getByTestId("batch-check-p3").uncheck();
		await batch.getByTestId("batch-sheet-toggle-p2").click();
		await expect(batch.getByTestId("batch-sheet-toggle-p2")).toContainText("Excluded");
		await batch.getByTestId("worksheet-batch-confirm-btn").click();
		await expect(button(page, "Retry")).toBeVisible({ timeout: 30_000 });
		await expect(sheet).toContainText("1/3 done");
		await button(page, "Retry").click();
		await expect(sheet).toContainText("2/3 done", { timeout: 30_000 });
		await sheet.getByTestId("worksheet-item-p3").click();
		await expect(field(page)).toHaveText("Answer number 3");
		await button(page, "Help & options").click();
		await button(page, "Try later").click();
		await expect(button(page, "Resume parked")).toBeVisible();
		const dialog = await review(page);
		const { report } = await read(page);
		expect(report.items.map(i => i.answers.map(a => a.text))).toEqual([["Answer number 1"], ["Answer number 2"], []]);
		expect(report.items[1].answers[0].images).toEqual([]);
		expect(report.items[2].status).toBe("parked");
		expect(JSON.stringify(report)).not.toContain("The sum is 9.");
		for (const n of [1, 2]) {
			const item = await expand(dialog, n);
			await expect(item.getByText("Answer number " + n, { exact: true })).toHaveCount(1);
			await expect(item.getByTestId("report-answer").locator("img")).toHaveCount(0);
		}
		const parked = await expand(dialog, 3);
		await expect(parked).not.toContainText("Answer number 3");
		await button(parked, "Resume parked problem").click();
		await expect(dialog).toBeHidden();
		await expect(dock(page)).toHaveAttribute("data-problem", "p3");
		await expect(field(page)).toHaveText("Answer number 3");
	}, { action(text, body) {
		if (body.includes("grade_2")) return reply("Both answers reviewed.");
		if (body.includes("grade_1")) {
			if (dropped) return conclude(2);
			dropped = true;
			return { kind: "fault", status: 500, body: { error: { message: "Interrupted after the first grade" } } };
		}
		if (text.includes("Answer number 1")) return conclude(1);
	} });
});

// Import historical chats before SQLite bootstrap, including a pose without a grading record.
function seedChat(dir, id, day, calls, details = null) {
	const createdAt = `2026-01-0${day}T08:00:00.000Z`;
	const timestamp = Date.parse(createdAt);
	fs.writeFileSync(path.join(dir, "chats", id + ".json"), JSON.stringify({
		id, title: "Session " + day, kind: "practice", version: 2, createdAt, updatedAt: createdAt,
		learningContext: context, settings: { model: { provider: "custom", id: "gpt-test-1" }, thinkingLevel: "low" },
		messages: [
			{ id: "pose", role: "assistant", api: "openai-completions", provider: "custom", model: "gpt-test-1",
				timestamp, stopReason: "toolUse", content: calls.map(call => ({ type: "toolCall", ...call })),
				usage: { input: 20, output: 20, cacheRead: 0, cacheWrite: 0, totalTokens: 40,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } },
			...calls.map(call => ({ id: "ack_" + call.id, role: "toolResult", toolCallId: call.id,
				toolName: call.name, timestamp, content: [{ type: "text", text: "OK" }], details, isError: false })),
		],
	}));
}

test("B08: narrow comparison stays manual, handles absent and incomplete history and changes sessions", async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await scenario(page, async stack => {
		const queries = [];
		page.on("request", r => {
			if (r.url().includes("/practice/report?")) queries.push(new URL(r.url()).search);
		});
		await page.goto(stack.baseUrl + "/chat/chat_oldest");
		let dialog = await review(page);
		expect(queries).toEqual([]);
		await button(dialog, "Compare").click();
		await expect(dialog).toContainText(/no earlier|no matching|no previous/i);
		expect(queries).toEqual(["?choices=1"]);
		await page.goto(stack.baseUrl + "/chat/chat_current");
		dialog = await review(page);
		expect(queries).toHaveLength(1);
		await button(dialog, "Compare").click();
		const choices = dialog.getByRole("combobox", { name: "Compare with an earlier session" });
		await expect(choices.locator("option")).toHaveCount(3);
		await expect(choices).toHaveValue("");
		expect(queries).toEqual(["?choices=1", "?choices=1"]);
		for (const [id, total] of [["chat_recent", 2], ["chat_oldest", 1]]) {
			const loaded = page.waitForResponse(r => r.url() === reportUrl(page) + "?compareId=" + id);
			await choices.selectOption(id);
			const { comparison } = await (await loaded).json();
			expect(comparison).toMatchObject({ chatId: id, total, counts: { open: total } });
			const panel = dialog.getByTestId("report-comparison");
			await expect(panel).toContainText(comparison.title);
			await expect(panel).toContainText(/open/i);
			if (total === 1) await expect(panel).toContainText(/unknown/i);
			expect(await dialog.evaluate(el => [el, document.documentElement].every(node =>
				node.scrollWidth <= node.clientWidth + 1))).toBe(true);
		}
		expect((await read(page)).comparison).toBeUndefined();
	}, { seed(dir) {
		seedChat(dir, "chat_oldest", 1, [problem(1)]);
		seedChat(dir, "chat_recent", 2, [problem(1), problem(2)]);
		seedChat(dir, "chat_current", 3, [problem(3)]);
	} });
});

async function change(page, control, status = 200) {
	const saved = page.waitForResponse(r => r.url() === reportUrl(page) && r.request().method() === "PATCH");
	await control.click();
	expect((await saved).status()).toBe(status);
}

const note = "PRIVATEB08NOTE";
async function saveNote(page, dialog, text = note, status = 200) {
	await dialog.getByRole("textbox", { name: "Personal note" }).fill(text);
	await change(page, button(dialog, "Save note"), status);
}

test("B08: private notes and bookmarks persist without Session Notes, reject stale writes and never reach the tutor", async ({ page }) => {
	await scenario(page, async stack => {
		await start(page, stack);
		let dialog = await review(page);
		const item = await expand(dialog);
		await change(page, button(item, "Save for later"));
		await expect(dialog.getByTestId("report-saved")).toBeVisible();
		await saveNote(page, dialog);
		const { review: saved, report } = await read(page);
		expect(saved).toEqual({ note, markedKeys: [report.items[0].key] });
		await page.reload();
		dialog = await review(page);
		await expect(dialog.getByRole("textbox", { name: "Personal note" })).toHaveValue(note);
		await expect(dialog.getByTestId("report-saved")).toBeVisible();
		await button(dialog.getByTestId("report-saved"), "Problem 1").click();
		await expect(dialog.getByTestId("report-answer")).toBeFocused();
		const other = await page.context().newPage();
		try {
			await other.goto(page.url());
			const stale = await review(other);
			await saveNote(page, dialog, note + "updated");
			await stale.getByTestId("report-note").fill("Local second tab");
			await button(stale, "Compare").click();
			await stale.getByTestId("report-choices").selectOption("chat_prior");
			await expect(stale.getByRole("alert")).toContainText("note changed");
			await change(other, button(stale, "Save note"), 409);
			await expect(stale.getByTestId("report-note")).toHaveValue("Local second tab");
			await expect(stale.getByTestId("report-reload")).toBeVisible();
			expect((await read(page)).review.note).toBe(note + "updated");
		} finally {
			await other.close();
		}
		await button(dialog, "Close").click();
		await stack.mock.clearRequests();
		await submit(page, "A public response");
		await expect.poll(async () => (await tutorRequests(stack.mock)).length).toBeGreaterThan(0);
		await expect(page.getByText("Check the units digit again.", { exact: true })).toBeVisible();
		expect(JSON.stringify(await tutorRequests(stack.mock))).not.toContain(note);
		dialog = await review(page);
		await change(page, button(dialog, "Delete note"));
		await expect(dialog.getByRole("textbox", { name: "Personal note" })).toHaveValue("");
		await change(page, button(await expand(dialog), "Remove from saved"));
		await expect(dialog.getByTestId("report-saved")).toHaveCount(0);
		expect((await read(page)).review).toEqual({ note: "", markedKeys: [] });
	}, { disabled: ["session-notes"], action: single, seed: dir => seedChat(dir, "chat_prior", 1, [problem(1)]) });
});

function seedDisabledPlugin(dir) {
	const input = { statement: "Implement square.", modelSolution: "Return x times x.", mode: "composition",
		payload: { language: "JavaScript" } };
	seedChat(dir, "chat_disabled", 1, [{ id: "coding_pose", name: "coding_problem", arguments: input }], {
		pluginProblem: { protocolVersion: 1, problemId: "saved-problem", pluginId: "coding-questions", typeId: "code",
			label: "Code", contractVersion: 1, input, problemSchema: { type: "object" }, submissionSchema: { type: "string" },
			requiresSubmissionRefinement: false, requiresProcessing: true },
	});
}

test("B08: retry and targeted practice create separate clean sessions and disabled plugins offer an alternative", async ({ page }) => {
	let skill;
	await scenario(page, async stack => {
		const created = await page.request.post(stack.baseUrl + "/api/learner/competencies", {
			data: { ...context, title: "Add whole numbers" },
		});
		expect(created.status()).toBe(201);
		skill = (await created.json()).competency.id;
		await start(page, stack, { ...context, competencyIds: [skill] });
		await submit(page, "Seven by counting");
		await expect(page.getByTestId("next-problem-button")).toBeVisible({ timeout: 30_000 });
		const source = page.url();
		const sourceReport = reportUrl(page);
		const before = await read(page);
		expect(before.report.items[0].competencyIds).toContain(skill);
		const ids = [chatId(page)];
		for (const mode of ["retry", "practice"]) {
			const item = await expand(await review(page));
			const posted = page.waitForResponse(r => r.url().endsWith("/practice/follow-up"));
			await button(item, mode === "retry" ? "Retry this problem" : "Practice this skill").click();
			const response = await posted;
			expect(response.ok()).toBe(true);
			expect(response.request().postDataJSON()).toEqual({ revision: before.revision, key: before.report.items[0].key, mode });
			const { id } = await response.json();
			expect(ids).not.toContain(id);
			ids.push(id);
			await page.waitForURL(stack.baseUrl + "/chat/" + id);
			await expect(dock(page)).toContainText(mode === "retry" ? "Compute 1 + 6." : "Compute 4 + 6.", { timeout: 30_000 });
			await expect(field(page)).toHaveText("");
			const { report, review: saved } = await read(page);
			expect(report.items).toHaveLength(1);
			expect(report.items[0].answers).toEqual([]);
			expect(report.items[0].problemCallId).not.toBe("p1");
			expect(saved).toEqual({ note: "", markedKeys: [] });
			expect(await read(page, sourceReport)).toEqual(before);
			await page.goto(source);
		}
		await page.goto(stack.baseUrl + "/chat/chat_disabled");
		const dialog = await review(page);
		await button(await expand(dialog), "Retry this problem").click();
		const error = dialog.getByRole("alert");
		await expect(error).toContainText(/plugin/i);
		await expect(error).toContainText(/enable|activate|different problem|new practice/i);
		expect(chatId(page)).toBe("chat_disabled");
	}, { disabled: ["coding-questions"], seed: seedDisabledPlugin, action(text) {
		if (text.includes("[B08_SINGLE]")) return { kind: "tool_call", ...problem(1, { target: [skill] }) };
		if (text.includes("Seven by counting")) return conclude(1);
		if (text.includes("different problem") && text.includes("Add whole numbers"))
			return { kind: "tool_call", ...problem(4, { target: [skill] }) };
		return reply("Well done.");
	} });
});

async function inspectPdf(bytes, includeNote) {
	const { getDocument, OPS } = await import("pdfjs-dist/legacy/build/pdf.mjs");
	const loading = getDocument({ data: new Uint8Array(bytes), isEvalSupported: false });
	try {
		const pdf = await loading.promise;
		expect(pdf.numPages).toBeGreaterThan(1);
		const pages = [];
		const images = [];
		for (let n = 1; n <= pdf.numPages; n++) {
			const page = await pdf.getPage(n);
			const { width, height } = page.getViewport({ scale: 1 });
			expect(Math.abs(width - 595)).toBeLessThan(3);
			expect(Math.abs(height - 842)).toBeLessThan(3);
			const content = await page.getTextContent();
			pages.push(content.items.map(item => item.str).join("").replace(/\s/g, ""));
			const ops = await page.getOperatorList();
			for (const [index, fn] of ops.fnArray.entries()) {
				if (fn !== OPS.paintImageXObject) continue;
				const [id] = ops.argsArray[index];
				const objects = id.startsWith("g_") ? page.commonObjs : page.objs;
				const image = await new Promise(resolve => objects.get(id, resolve));
				images.push(Buffer.from(image.data));
			}
		}
		const text = pages.join("");
		expect(text.includes(note)).toBe(includeNote);
		expect(text).toContain("BEGINWORK");
		expect(text).toContain("ENDWORK");
		expect(pages.findIndex(p => p.includes("ENDWORK"))).toBeGreaterThan(pages.findIndex(p => p.includes("BEGINWORK")));
		expect(text).not.toContain("Thesumis7.");
		expect(text).toContain("1+6");
		expect(images).toHaveLength(1);
		expect(images[0].some(byte => byte < 128)).toBe(true);
		return images[0];
	} finally {
		await loading.destroy();
	}
}

test("B08: A4 PDF and print view retain submitted ink, math and page breaks across later edits with explicit note consent", async ({ page }) => {
	await scenario(page, async stack => {
		await start(page, stack);
		await draw(page, 0.25);
		const work = "BEGINWORK " + "I added the six units carefully. ".repeat(260) + " ENDWORK";
		const input = await submit(page, work);
		const sent = input.images[0].data;
		await expect(dock(page).getByTestId("submission-sheet-bar")).toContainText(/Already sent/i);
		await expect(page.getByText("Check the units digit again.", { exact: true })).toBeVisible();
		await stack.mock.clearRequests();
		let original;
		for (const includeNote of [false, true]) {
			if (includeNote) {
				await draw(page, 0.75);
				await expect(dock(page).getByTestId("submission-sheet-bar")).toContainText(/Updated/i);
			}
			const dialog = await review(page);
			if (!includeNote) await saveNote(page, dialog);
			const consent = dialog.getByTestId("report-include-note");
			await expect(consent).not.toBeChecked();
			if (includeNote) await consent.check();
			const view = await read(page);
			expect(view.review.note).toBe(note);
			expect(view.report.items[0].answers[0].images[0].data).toBe(sent);
			const url = reportUrl(page) + ".pdf";
			const exported = page.waitForResponse(r => r.url() === url, { timeout: 60_000 });
			await dialog.getByTestId("report-pdf").click();
			const response = await exported;
			expect(response.headers()["content-type"]).toContain("application/pdf");
			expect(response.request().postDataJSON().includeNote === true).toBe(includeNote);
			const pixels = await inspectPdf(await response.body(), includeNote);
			if (original) expect(pixels.equals(original)).toBe(true);
			else original = pixels;

			const html = await page.request.post(url, { data: { revision: view.revision, format: "html", includeNote } });
			expect(html.headers()["content-type"]).toContain("text/html");
			expect(html.headers()["x-lh-pdf-fallback"]).toBe("html");
			const print = await page.context().newPage();
			try {
				await print.setContent(await html.text());
				await expect(print.getByText(/Print view/)).toBeVisible();
				await expect(print.locator(".katex-html")).toBeVisible();
				await expect(print.locator("body")).toContainText("ENDWORK");
				await expect(print.locator("body")).not.toContainText("The sum is 7.");
				expect((await print.locator("body").innerText()).includes(note)).toBe(includeNote);
				const image = print.getByRole("img", { name: "Submitted work" });
				await expect(image).toBeVisible();
				expect(await image.evaluate(el => el.complete && el.naturalWidth > 0)).toBe(true);
				expect(await image.getAttribute("src")).toBe("data:image/png;base64," + sent);
			} finally {
				await print.close();
			}
			await button(dialog, "Close").click();
		}
		expect(await tutorRequests(stack.mock)).toHaveLength(0);
	}, { action(text) {
		if (text.includes("[B08_SINGLE]")) return { kind: "tool_call", ...problem(1, { statement: "Compute $1 + 6$." }) };
	} });
});
