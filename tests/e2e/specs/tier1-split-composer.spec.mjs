import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { composerInput, loginBrowser, prepareStack, tutorRequests } from "../helpers/e2e-session.mjs";
import { analyzePngPixels, drawingCanvas, drawCanvasStroke, getCanvasSnapshot, openDrawingPad } from "../helpers/drawing-pad.mjs";

test.use({ viewport: { width: 820, height: 820 }, hasTouch: true, isMobile: true });

async function checkComposer(page, action) {
	const input = composerInput(page);
	const button = page.getByRole("button", { name: action, exact: true });
	await expect(button).toBeEnabled();
	await expect.poll(() => input.evaluate(el => el.clientWidth), {
		message: `Editor width at ${page.viewportSize().width}px with ${action}`,
	}).toBeGreaterThanOrEqual(120);
	for (const control of [button, page.getByRole("button", { name: "Attach files", exact: true })]) {
		await expect.poll(() => control.evaluate(el => {
			const r = el.getBoundingClientRect();
			return [r.left + 2, r.right - 2].every(x => el.contains(document.elementFromPoint(x, r.top + r.height / 2)));
		})).toBe(true);
	}
}

for (const theme of ["default", "ivory"]) {
	test(`Pinned practice (${theme}): editor, draft, ink and Next problem`, async ({ page }) => {
		await checkPinnedPractice(page, theme);
	});
}

async function checkPinnedPractice(page, theme) {
	test.setTimeout(120_000);
	const stack = await prepareStack();
	try {
		const file = path.join(stack.ctrl.dataDir, "settings.json");
		const settings = JSON.parse(fs.readFileSync(file, "utf8"));
		settings.appearance.theme = theme;
		fs.writeFileSync(file, JSON.stringify(settings));
		await stack.ctrl.start();
		await loginBrowser(page, stack.baseUrl);
		await page.goto(stack.baseUrl + "/chat/chat_synth_prac_01");
		await expect(page.locator("html")).toHaveClass(theme === "ivory" ? /\blight\b/ : /\bdark\b/);
		const input = composerInput(page);
		const panel = page.locator("[data-right-panel]");
		const resize = width => page.setViewportSize({ width, height: 820 });
		await openDrawingPad(page);
		await page.getByRole("button", { name: /Pin Drawing pad to right panel/i }).click();
		await expect(panel).toBeVisible();
		for (const width of [820, 560, 507, 480]) {
			await resize(width);
			await expect(panel).toBeVisible();
			await checkComposer(page, "Next problem");
			const stacked = await input.evaluate(el => el.getBoundingClientRect().bottom <=
				el.parentElement.querySelector("button[type=submit]").getBoundingClientRect().top);
			expect(stacked, `Action placement at ${width}px`).toBe(width !== 820);
		}

		// PluginComposer uses the same editor without the file-insertion marker.
		const pluginWidthRatio = await input.evaluate(el => {
			const row = el.parentElement.cloneNode(true);
			const editor = row.querySelector('[role="textbox"]');
			editor.removeAttribute("data-file-path-input");
			el.parentElement.after(row);
			try { return editor.clientWidth / row.clientWidth; }
			finally { row.remove(); }
		});
		expect.soft(pluginWidthRatio).toBeGreaterThan(0.99);

		const separator = page.getByRole("separator", { name: "Resize right panel" });
		await separator.focus();
		await expect(separator).toBeFocused();
		await resize(479);
		const hide = page.getByRole("button", { name: "Hide right panel" });
		await expect(hide).toBeFocused();
		await resize(480);
		await expect(separator).toBeVisible();

		const draft = "Warum gilt das für diesen Graphen?";
		await input.fill(draft);
		await checkComposer(page, "Send");
		await expect(input).toBeFocused();
		await resize(479);
		await expect(input).toBeHidden();
		await expect(hide).toBeFocused();
		await resize(375);
		await expect(panel).toHaveCSS("width", "375px");
		await expect(separator).toBeHidden();
		const canvas = drawingCanvas(page);
		await getCanvasSnapshot(canvas);
		await drawCanvasStroke(page, canvas, { points: [[0.2, 0.5], [0.7, 0.5]] });
		const ink = await getCanvasSnapshot(canvas);
		expect(analyzePngPixels(ink.buffer).strokePixelCount).toBeGreaterThan(0);
		await hide.press("Enter");
		await expect(page.getByRole("button", { name: "Show right panel" })).toBeFocused();
		await expect(input).toHaveText(draft);
		await checkComposer(page, "Send");
		await page.getByRole("button", { name: "Show right panel" }).click();
		await expect(canvas).toBeVisible();
		await expect.poll(async () => (await getCanvasSnapshot(canvas)).dataUrl === ink.dataUrl).toBe(true);
		await hide.click();
		await expect(input).toHaveText(draft);
		expect(await tutorRequests(stack.mock)).toHaveLength(0);
		await page.getByRole("button", { name: "Send", exact: true }).click();
		await expect.poll(async () => (await tutorRequests(stack.mock)).length).toBe(1);
		await checkComposer(page, "Next problem");
		await resize(507);
		await page.getByRole("button", { name: "Show right panel" }).click();
		await expect(panel).toBeVisible();
		await checkComposer(page, "Next problem");
		await page.getByTestId("next-problem-button").click();
		await expect.poll(async () => (await tutorRequests(stack.mock)).length).toBe(2);
		const [question, next] = await tutorRequests(stack.mock);
		expect(question.userTexts.at(-1)).toContain(draft);
		expect(next.userTexts.at(-1)).toContain("[NEXT PROBLEM]");
	} finally { await stack.cleanup(); }
}
