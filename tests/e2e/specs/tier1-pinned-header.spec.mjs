import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { prepareStack, createChatSession, loginApi, loginBrowser } from "../helpers/e2e-session.mjs";
import { openDrawingPad } from "../helpers/drawing-pad.mjs";

const sizes = [[1440, 900], [1180, 820], [820, 1180], [560, 820]];

async function settle(page) {
	// Sidebar and panel motion change the available width after the click.
	await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
	await expect.poll(() => page.evaluate(() => document.getAnimations().filter(a => a.playState === "running" &&
		a.effect?.getTiming().iterations !== Infinity).length)).toBe(0);
}

async function measure(page, label, checkRenameHint = false) {
	await settle(page);
	const state = await page.locator("[data-top-bar-flow]").filter({ has: page.getByTestId("session-memory-toggle") }).evaluate(flow => {
		const header = flow.closest("header").getBoundingClientRect();
		const title = flow.querySelector("[data-plugin-chrome-title]");
		const controls = [...flow.querySelectorAll("button, a")].filter(el => el.getBoundingClientRect().width && el.getAttribute("aria-hidden") !== "true");
		const blocked = [];
		for (const el of controls) {
			const r = el.getBoundingClientRect();
			const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
			if (!el.contains(hit) || r.right > header.right || r.left < header.left || r.bottom > header.bottom || r.top < header.top) {
				blocked.push([el.getAttribute("aria-label") ?? el.textContent, hit?.closest("button,[role=separator]")?.getAttribute("aria-label")]);
			}
		}
		return { width: header.width, height: header.height, title: title.getBoundingClientRect().width, blocked };
	});
	console.log(label, JSON.stringify(state));
	expect.soft(state.blocked, label).toEqual([]);
	expect.soft(state.title, label).toBeGreaterThanOrEqual(96);
	if (state.width >= 700) expect.soft(state.height, label).toBe(60);
	const more = page.getByRole("button", { name: "More plugin actions" });
	const draw = page.locator('[data-plugin-action="drawing-pad/draw"]');
	if (await more.isVisible()) {
		await more.click();
		await expect(page.getByTestId("plugin-top-bar-menu")).toBeVisible();
		await expect(draw).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("plugin-top-bar-menu")).toBeHidden();
	} else {
		await expect(draw).toBeVisible();
	}
	if (checkRenameHint) {
		await page.locator("[data-plugin-chrome-title]").hover();
		const hint = page.getByRole("tooltip", { name: "Rename session (F2)" });
		await expect(hint).toBeVisible();
		await settle(page);
		// Check actual hit testing, including the positioning wrapper, while
		// the hint is open. Moving the mouse first could dismiss it.
		expect(await hint.evaluate(el => {
			const r = el.getBoundingClientRect();
			const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
			return !!hit && !el.parentElement.contains(hit);
		})).toBe(true);
	}
	await page.getByTestId("session-memory-toggle").click();
	await page.getByRole("button", { name: "Close Study Progress panel" }).click();
	await expect(page.getByTestId("session-memory-panel")).toBeHidden();
}

for (const notes of [false, true]) {
	test.describe(notes ? "Touch with Session Notes" : "Desktop", () => {
		test.use({ hasTouch: notes, isMobile: notes });
		test("R03: pinned drawing keeps session controls reachable", async ({ page }) => {
			await checkPinnedHeader(page, notes);
		});
	});
}

async function checkPinnedHeader(page, notes) {
	test.setTimeout(150_000);
	const stack = await prepareStack();
	try {
		fs.writeFileSync(path.join(stack.ctrl.dataDir, "plugins-state.json"),
			JSON.stringify({ version: 1, enabled: { "drawing-pad": true, flashcards: true, "session-notes": notes } }));
		await stack.ctrl.start();
		const { cookie } = await loginApi(stack.baseUrl);
		const chat = await createChatSession(stack.baseUrl, cookie, { title: "Rechnen mit zweistelligen Zahlen und Zehnerwechsel", kind: "practice" });
		await loginBrowser(page, stack.baseUrl);
		await page.setViewportSize({ width: 1440, height: 900 });
		await page.goto(stack.baseUrl + "/chat/" + chat.id);
		await expect(page.getByRole("link", { name: "Create flashcard" })).toBeVisible();
		await settle(page);
		await openDrawingPad(page);
		await page.getByRole("button", { name: /Pin Drawing pad to right panel/i }).click();
		const panel = page.locator("[data-right-panel]");
		await expect(panel).toBeVisible();
		for (const [width, height] of sizes) {
			await page.setViewportSize({ width, height });
			await expect(page.getByTestId("sidebar-menu-trigger")).toHaveAttribute("aria-label", width < 1024 ? "Open menu" : "Open sidebar");
			await expect(panel).toBeVisible();
			await measure(page, String(width));
			if (notes && process.env.LH_E2E_ARTIFACTS_DIR) await page.screenshot({ path: path.join(process.env.LH_E2E_ARTIFACTS_DIR, "pinned-" + width + ".png") });
			const trigger = page.getByTestId("sidebar-menu-trigger");
			if (width >= 1024) {
				await page.getByRole("button", { name: "Close sidebar" }).click();
				await expect(trigger).toHaveAttribute("aria-hidden", "false");
				await measure(page, width + " closed");
				await trigger.click();
			} else {
				await trigger.click();
				await page.getByRole("button", { name: "Close menu" }).click();
			}
			await expect(trigger).toHaveAttribute("aria-hidden", width >= 1024 ? "true" : "false");
			await measure(page, width + " restored", !notes && width === 820);
			if (width === 820) {
				const divider = page.getByRole("separator", { name: "Resize right panel" });
				const before = await divider.getAttribute("aria-valuenow");
				await divider.press("ArrowLeft");
				await expect(divider).not.toHaveAttribute("aria-valuenow", before);
				await measure(page, "820 resized");
				await divider.press("ArrowRight");
			}
			await page.getByRole("button", { name: "Hide right panel" }).click();
			await page.getByRole("button", { name: "Show right panel" }).click();
			await expect(panel).toBeVisible();
		}
		await settle(page);
		// At minimum width Draw may live inside the plugin menu.
		const more = page.getByRole("button", { name: "More plugin actions" });
		if (await more.isVisible()) await more.click();
		await page.locator('[data-plugin-action="drawing-pad/draw"]').click();
		await expect(panel).toBeHidden();
		await settle(page);
		await openDrawingPad(page);
		await page.getByRole("button", { name: /Pin Drawing pad to right panel/i }).click();
		await page.locator("[data-right-panel-unpin]").click();
		await expect(panel).toBeHidden();
		await expect(page.getByRole("button", { name: /Pin Drawing pad to right panel/i })).toBeVisible();
	} finally { await stack.cleanup(); }
}
