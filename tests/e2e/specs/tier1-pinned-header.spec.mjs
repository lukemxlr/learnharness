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

test("A01: session drawer follows available space without changing the saved sidebar choice", async ({ page }) => {
	test.setTimeout(150_000);
	const stack = await prepareStack();
	try {
		await stack.ctrl.start();
		await loginBrowser(page, stack.baseUrl);
		const resize = width => page.setViewportSize({ width, height: 900 });
		await resize(1280);
		await page.goto(stack.baseUrl + "/chat/chat_synth_prac_01");
		await openDrawingPad(page);
		await page.getByRole("button", { name: /Pin Drawing pad to right panel/i }).click();
		const divider = page.getByRole("separator", { name: "Resize right panel" });
		const trigger = page.getByTestId("sidebar-menu-trigger");
		const close = page.getByRole("button", { name: "Close sidebar" });
		const saved = () => page.evaluate(() => localStorage.getItem("lh:sidebar-open"));
		const initial = await saved();
		const checkMenu = async width => {
			await expect(trigger).toHaveAttribute("aria-label", "Open menu");
			await settle(page);
			await expect(trigger).toBeVisible();
			await expect.poll(() => page.locator("[data-session-main]").evaluate(el => el.clientWidth)).toBe(width);
		};
		await expect(divider).toHaveAttribute("aria-valuenow", "352");
		await resize(1199);
		await checkMenu(847);
		await trigger.click();
		await page.keyboard.press("Escape");
		await expect(trigger).toBeFocused();
		await resize(1200);
		await expect(close).toBeVisible();
		await resize(1280);
		for (let i = 0; i < 5; i++) await divider.press("ArrowLeft");
		await expect(divider).toHaveAttribute("aria-valuenow", "432");
		await expect(close).toBeVisible();
		await divider.press("ArrowLeft");
		await checkMenu(832);
		await divider.press("ArrowRight");
		await expect(close).toBeVisible();
		await settle(page);
		const box = await divider.boundingBox();
		const x = box.x + box.width / 2, y = box.y + box.height / 2;
		await page.mouse.move(x, y);
		await page.mouse.down();
		await page.mouse.move(x - 16, y);
		await checkMenu(832);
		await page.mouse.move(x, y);
		await page.mouse.up();
		await expect(close).toBeVisible();
		await expect(divider).toHaveAttribute("aria-valuenow", "432");
		expect(await saved()).toBe(initial);
		await close.click();
		await resize(1180);
		await checkMenu(748);
		await page.reload();
		await checkMenu(748);
		await resize(1024);
		await checkMenu(592);
		await resize(1023);
		await checkMenu(591);
		await resize(1180);
		await checkMenu(748);
		await page.getByRole("button", { name: "Hide right panel" }).click();
		await expect(trigger).toHaveAttribute("aria-label", "Open sidebar");
		await expect(trigger).toBeVisible();
		expect(await saved()).toBe("0");
		await trigger.click();
		await expect(close).toBeVisible();
		await page.getByRole("button", { name: "Show right panel" }).click();
		await checkMenu(748);
		await trigger.click();
		await page.getByRole("link", { name: "Today", exact: true }).click();
		await expect(close).toBeVisible();
	} finally { await stack.cleanup(); }
});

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
			const drawer = width < 1200;
			await expect(page.getByTestId("sidebar-menu-trigger")).toHaveAttribute("aria-label", drawer ? "Open menu" : "Open sidebar");
			await expect(panel).toBeVisible();
			await measure(page, String(width));
			if (notes && process.env.LH_E2E_ARTIFACTS_DIR) await page.screenshot({ path: path.join(process.env.LH_E2E_ARTIFACTS_DIR, "pinned-" + width + ".png") });
			const trigger = page.getByTestId("sidebar-menu-trigger");
			if (!drawer) {
				await page.getByRole("button", { name: "Close sidebar" }).click();
				await expect(trigger).toHaveAttribute("aria-hidden", "false");
				await measure(page, width + " closed");
				await trigger.click();
			} else {
				await trigger.click();
				await page.getByRole("button", { name: "Close menu" }).click();
			}
			await expect(trigger).toHaveAttribute("aria-hidden", drawer ? "false" : "true");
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
			if (width === 1180) await expect(page.getByRole("button", { name: "Close sidebar" })).toBeVisible();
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

async function checkTargets44(page, containerSelector, label) {
	await settle(page);
	const report = await page.locator(containerSelector).evaluate((container) => {
		const cRect = container.getBoundingClientRect();
		const els = [...container.querySelectorAll("button, a")].filter((el) => {
			if (el.getAttribute("aria-hidden") === "true" || el.hasAttribute("disabled")) return false;
			if (el.closest("[hidden],[inert],[aria-hidden='true']")) return false;
			const r = el.getBoundingClientRect();
			return r.width > 0 && r.height > 0;
		});
		const tooSmall = [];
		const misses = [];
		const overlaps = [];
		const rects = els.map((el) => ({
			el,
			name: el.getAttribute("aria-label") ?? el.getAttribute("data-testid") ?? el.textContent?.trim() ?? el.tagName,
			r: el.getBoundingClientRect(),
		}));
		for (const { el, name, r } of rects) {
			if (r.width < 43.5 || r.height < 43.5) {
				tooSmall.push({ name, w: Math.round(r.width * 10) / 10, h: Math.round(r.height * 10) / 10 });
			}
			const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
			const pts = [
				[cx, cy],
				[cx, r.top + 2],
				[cx, r.bottom - 2],
				[r.left + 2, cy],
				[r.right - 2, cy],
			];
			for (const [x, y] of pts) {
				const hit = document.elementFromPoint(x, y);
				if (!el.contains(hit)) {
					misses.push({ name, x: Math.round(x), y: Math.round(y), hit: hit?.tagName + ":" + (hit?.getAttribute?.("aria-label") ?? hit?.className ?? "") });
					break;
				}
			}
			if (r.left < cRect.left - 1 || r.right > cRect.right + 1 || r.top < cRect.top - 1 || r.bottom > cRect.bottom + 1) {
				misses.push({ name, clipped: true });
			}
		}
		for (let i = 0; i < rects.length; i++) {
			for (let j = i + 1; j < rects.length; j++) {
				const a = rects[i], b = rects[j];
				if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
				const ix = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
				const iy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
				if (ix > 1 && iy > 1) overlaps.push([a.name, b.name, Math.round(ix), Math.round(iy)]);
			}
		}
		return { count: rects.length, tooSmall, misses, overlaps };
	});
	console.log(`A01.4 targets (${label}):`, JSON.stringify(report));
	expect(report.count, `${label}: visible targets`).toBeGreaterThan(0);
	expect(report.tooSmall, `${label}: targets >= 44x44`).toEqual([]);
	expect(report.misses, `${label}: 5-point hit tests`).toEqual([]);
	expect(report.overlaps, `${label}: non-overlapping targets`).toEqual([]);
}

test("A01.4: 44x44 non-overlapping targets, multi-tab panel overflow, and visible keyboard focus at 480, 507, and 560 px", async ({ page }) => {
	test.setTimeout(180_000);
	const stack = await prepareStack();
	try {
		fs.writeFileSync(path.join(stack.ctrl.dataDir, "plugins-state.json"),
			JSON.stringify({ version: 1, enabled: { "drawing-pad": true, flashcards: true, "session-notes": true } }));
		await stack.ctrl.start();
		await loginBrowser(page, stack.baseUrl);
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.goto(`${stack.baseUrl}/chat/chat_synth_newer_01`);
		await settle(page);

		// Pin 3 tabs: Side question + Drawing pad + Session Notes
		await page.getByTestId("side-conversation-button").first().click();
		await expect(page.getByTestId("side-thread")).toBeVisible();
		const dockSide = page.getByRole("button", { name: "Dock side conversation" });
		if (await dockSide.isVisible()) await dockSide.click();
		await expect(page.locator("[data-right-panel]")).toBeVisible();

		await openDrawingPad(page);
		await page.getByRole("button", { name: /Pin Drawing pad to right panel/i }).click();
		await expect(page.locator("[data-right-panel-tab-slot]")).toHaveCount(2);

		const notesBtn = page.locator('[data-plugin-action="session-notes/open-notes"]');
		if (!(await notesBtn.isVisible())) {
			await page.getByRole("button", { name: "More plugin actions" }).click();
		}
		await notesBtn.click();
		await expect(page.locator("[data-right-panel-tab-slot]")).toHaveCount(3);

		// Check 44x44 targets & 5-point hit-testing at 560, 507, and 480 px
		for (const width of [560, 507, 480]) {
			await page.setViewportSize({ width, height: 900 });
			await settle(page);
			await checkTargets44(page, "[data-session-main] > header", `session-header-${width}`);
			await checkTargets44(page, "[data-right-panel-header] > header", `panel-header-${width}`);

			// Switch tab via More menu (or visible tab) without accidental close
			const moreTabs = page.locator("[data-right-panel-more]");
			if (await moreTabs.isVisible()) {
				await moreTabs.click();
				const menu = page.getByTestId("right-panel-more-menu");
				await expect(menu).toBeVisible();
				await menu.getByRole("menuitem").first().click();
				await expect(menu).toBeHidden();
			} else {
				const inactive = page.locator('[data-right-panel-tab][aria-selected="false"]').first();
				if (await inactive.isVisible()) await inactive.click();
			}
			// All 3 tabs must still exist (zero accidental close while switching!)
			await expect(page.locator("[data-right-panel-tab-slot]")).toHaveCount(3);
		}

		// Keyboard focus visibility + keyboard navigation (Tab/Shift+Tab in drawer, Arrows/Enter/Escape in panel)
		const hasVisibleFocusStyle = (locator) => locator.evaluate((el) => {
			const cs = getComputedStyle(el);
			const outlineVisible = cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) >= 1.5;
			const ringVisible = cs.boxShadow !== "none" && cs.boxShadow !== "";
			return outlineVisible || ringVisible;
		});

		await page.setViewportSize({ width: 560, height: 900 });
		await settle(page);

		// 1. Overlay drawer Tab / Shift+Tab + Escape
		const menuTrigger = page.getByTestId("sidebar-menu-trigger");
		const closeMenu = page.getByRole("button", { name: "Close menu" });
		await menuTrigger.click();
		await expect(closeMenu).toBeFocused();
		await page.keyboard.press("Tab");
		const afterTab = page.locator("aside.study-sidebar :focus");
		await expect(afterTab).toBeVisible();
		await expect(afterTab, "Tab inside overlay drawer must move focus off Close menu").not.toHaveAttribute("aria-label", "Close menu");
		expect(await hasVisibleFocusStyle(afterTab), "visible focus inside drawer after Tab").toBe(true);
		await page.keyboard.press("Shift+Tab");
		await expect(closeMenu).toBeFocused();
		expect(await hasVisibleFocusStyle(closeMenu), "visible focus on Close menu after Shift+Tab").toBe(true);
		await page.keyboard.press("Escape");
		await expect(menuTrigger).toBeFocused();
		expect(await hasVisibleFocusStyle(menuTrigger), "visible focus on Menu trigger after Escape").toBe(true);

		// 1b. More right panel tabs Escape returns visible focus to trigger
		const moreRight = page.locator("[data-right-panel-more]");
		if (await moreRight.isVisible()) {
			await moreRight.click();
			await expect(page.getByTestId("right-panel-more-menu")).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(page.getByTestId("right-panel-more-menu")).toBeHidden();
			await expect(moreRight).toBeFocused();
			expect(await hasVisibleFocusStyle(moreRight), "visible focus on More right panel tabs after Escape").toBe(true);
		}

		// 2. Right panel tab arrows + visible focus
		const activeTab = page.locator('[data-right-panel-tab][aria-selected="true"]');
		await activeTab.focus();
		await page.keyboard.press("ArrowRight");
		const nextActiveTab = page.locator('[data-right-panel-tab][aria-selected="true"]');
		await expect(nextActiveTab).toBeFocused();
		expect(await hasVisibleFocusStyle(nextActiveTab), "visible focus on active right panel tab").toBe(true);

		// 3. Actually trigger Close on one tab, Unpin, Hide, and Show at 480px
		await page.setViewportSize({ width: 480, height: 900 });
		await settle(page);
		if (process.env.LH_E2E_ARTIFACTS_DIR) {
			await page.screenshot({ path: path.join(process.env.LH_E2E_ARTIFACTS_DIR, "a01-4-multitab-480.png") });
		}
		await page.locator('[data-right-panel-tab-slot]:not([hidden]) [data-right-panel-tab-close]').first().click();
		await expect(page.locator("[data-right-panel-tab-slot]")).toHaveCount(2);

		const hideBtn = page.getByRole("button", { name: "Hide right panel" });
		await hideBtn.focus();
		await page.keyboard.press("Enter");
		const revealBtn = page.getByRole("button", { name: "Show right panel" });
		await expect(revealBtn).toBeVisible();
		await expect(revealBtn).toBeFocused();
		expect(await hasVisibleFocusStyle(revealBtn), "visible focus on Show right panel").toBe(true);
		const revealBox = await revealBtn.boundingBox();
		expect(revealBox.width).toBeGreaterThanOrEqual(44);
		expect(revealBox.height).toBeGreaterThanOrEqual(44);
		await revealBtn.click();
		await expect(page.locator("[data-right-panel]")).toBeVisible();
	} finally { await stack.cleanup(); }
});
