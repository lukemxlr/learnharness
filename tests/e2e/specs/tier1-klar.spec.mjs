import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { loginApi, loginBrowser, prepareStack } from "../helpers/e2e-session.mjs";
import { openDrawingPad } from "../helpers/drawing-pad.mjs";

async function settle(page) {
	await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
	await expect.poll(() => page.evaluate(() => document.getAnimations().filter(a => a.playState === "running" &&
		a.effect?.getTiming().iterations !== Infinity).length)).toBe(0);
}

async function openRowMenu(page, sessionId) {
	const row = page.locator(`aside.study-sidebar button[data-session-id="${sessionId}"]`);
	await expect(row).toBeVisible();
	const more = row.locator("..").getByTestId("session-row-more");
	await more.click();
	const menu = page.getByTestId("session-context-menu");
	await expect(menu).toBeVisible();
	return menu;
}

for (const theme of ["default", "ivory"]) {
	test(`A01.2: voluntary session focus mode (${theme})`, async ({ page }) => {
		test.setTimeout(180_000);
		const stack = await prepareStack();
		try {
			const settingsPath = path.join(stack.ctrl.dataDir, "settings.json");
			const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
			settings.appearance.theme = theme;
			fs.writeFileSync(settingsPath, JSON.stringify(settings));
			await stack.ctrl.start();
			await loginBrowser(page, stack.baseUrl);

			const resize = (width, height = 900) => page.setViewportSize({ width, height });
			const savedSidebar = () => page.evaluate(() => localStorage.getItem("lh:sidebar-open"));

			await resize(1280, 900);
			await page.goto(`${stack.baseUrl}/chat/chat_synth_newer_01`);
			await expect(page.locator("html")).toHaveClass(theme === "ivory" ? /\blight\b/ : /\bdark\b/);
			await expect(page.getByRole("button", { name: "Close sidebar" })).toBeVisible();
			const initialSaved = await savedSidebar();

			// Inactive session row must NOT offer Enter focus mode.
			const foreignMenu = await openRowMenu(page, "chat_synth_prac_01");
			await expect(foreignMenu.getByTestId("ctx-focus-mode")).toHaveCount(0);
			await page.keyboard.press("Escape");
			await expect(foreignMenu).toBeHidden();

			// Active session row MUST offer Enter focus mode.
			const activeMenu = await openRowMenu(page, "chat_synth_newer_01");
			const enterBtn = activeMenu.getByRole("button", { name: "Enter focus mode" });
			await expect(enterBtn).toBeVisible();
			if (theme === "ivory") {
				await enterBtn.focus();
				await page.keyboard.press("Enter");
			} else {
				await enterBtn.click();
			}

			const exitBtn = page.getByRole("button", { name: "Exit focus mode" });
			await expect(activeMenu).toBeHidden();
			await expect(page.locator("aside.study-sidebar")).toBeHidden();
			await expect(page.locator("aside.study-sidebar")).toHaveAttribute("inert", "");
			await expect(exitBtn).toBeVisible();
			await expect(exitBtn).toBeFocused();
			expect(await savedSidebar()).toBe(initialSaved);

			if (process.env.LH_E2E_ARTIFACTS_DIR) {
				await settle(page);
				await page.screenshot({ path: path.join(process.env.LH_E2E_ARTIFACTS_DIR, `a01-2-focus-${theme}-1280.png`) });
			}

			// Sidebar shortcut must NOT silently bypass focus mode or mutate lh:sidebar-open.
			await page.keyboard.press("ControlOrMeta+b");
			await settle(page);
			await expect(exitBtn).toBeVisible();
			await expect(page.locator("aside.study-sidebar")).toBeHidden();
			expect(await savedSidebar()).toBe(initialSaved);

			// Model, Reasoning, Material, Side question, and Drawing pad remain reachable in focus mode.
			await expect(page.getByTestId("stats-model")).toBeVisible();
			await page.getByTestId("stats-model").click();
			await page.keyboard.press("Escape");
			await expect(page.getByTestId("stats-thinking")).toBeVisible();
			await page.getByTestId("stats-thinking").click();
			await page.keyboard.press("Escape");

			// Open & close Material/Library dialog without losing focus mode.
			const libraryBtn = page.getByRole("button", { name: /Library access:/i });
			await expect(libraryBtn).toBeVisible();
			await libraryBtn.click();
			await expect(page.getByRole("dialog")).toBeVisible();
			await page.keyboard.press("Escape");
			await expect(page.getByRole("dialog")).toBeHidden();
			await expect(exitBtn).toBeVisible();

			// Rename session (F2) while in focus mode without losing focus or focus mode.
			await page.keyboard.press("F2");
			const titleInput = page.getByRole("textbox", { name: "Session title" });
			await expect(titleInput).toBeVisible();
			await expect(titleInput).toBeFocused();
			await titleInput.fill("Momentum & Conservation Review");
			await page.keyboard.press("Enter");
			await expect(titleInput).toBeHidden();
			await expect(exitBtn).toBeVisible();

			// Side question remains reachable in focus mode.
			const sideBtn = page.getByRole("button", { name: /Ask a side question|Open side conversation/i }).first();
			await expect(sideBtn).toBeVisible();
			await sideBtn.click();
			await expect(page.getByRole("button", { name: /Close side|Hide right panel/i }).first()).toBeVisible();
			await page.keyboard.press("Escape");

			// Drawing pad remains reachable in focus mode.
			await openDrawingPad(page);
			await page.getByRole("button", { name: /Pin Drawing pad to right panel/i }).click();
			await expect(page.locator("[data-right-panel]")).toBeVisible();
			await expect(exitBtn).toBeVisible();
			await page.getByRole("button", { name: "Hide right panel" }).click();

			// Exiting focus mode restores docked sidebar and returns focus to the visible active session row.
			if (theme === "ivory") {
				await exitBtn.focus();
				await page.keyboard.press("Enter");
			} else {
				await exitBtn.click();
			}
			await expect(exitBtn).toHaveCount(0);
			await expect(page.getByRole("button", { name: "Close sidebar" })).toBeVisible();
			await expect(page.locator('aside.study-sidebar button[data-session-id="chat_synth_newer_01"]')).toBeFocused();

			// Drawer mode at 820px: enter from drawer, verify narrow <480px single-pane Hide right panel, then exit to menu trigger.
			await resize(820, 1180);
			const menuTrigger = page.getByTestId("sidebar-menu-trigger");
			await expect(menuTrigger).toHaveAttribute("aria-label", "Open menu");
			await menuTrigger.click();
			await expect(page.getByTestId("sidebar-backdrop")).toBeVisible();
			const drawerMenu = await openRowMenu(page, "chat_synth_newer_01");
			await drawerMenu.getByRole("button", { name: "Enter focus mode" }).click();
			await expect(page.getByTestId("sidebar-backdrop")).toHaveCount(0);
			await expect(drawerMenu).toBeHidden();
			await expect(exitBtn).toBeVisible();
			await expect(exitBtn).toBeFocused();

			// Container query collapse (< 28rem session bar while viewport >= 640px):
			// at 780px with 352px pinned panel, session bar is 428px (< 448px) and collapses to an icon-only exit button.
			await page.getByRole("button", { name: "Show right panel" }).click();
			await resize(780, 900);
			await settle(page);
			const compactBox = await exitBtn.boundingBox();
			expect(compactBox.width).toBeGreaterThanOrEqual(44);
			expect(compactBox.width).toBeLessThanOrEqual(48);
			expect(compactBox.height).toBeGreaterThanOrEqual(44);
			await exitBtn.hover();
			await expect(page.getByRole("tooltip", { name: "Exit focus mode" })).toBeVisible();

			// Under 480px with full-screen pinned panel, Hide right panel returns to session with visible icon exit button & hint.
			await resize(375, 820);
			await expect(page.locator("[data-right-panel]")).toHaveCSS("width", "375px");
			await page.getByRole("button", { name: "Hide right panel" }).click();
			await expect(exitBtn).toBeVisible();
			const iconBox = await exitBtn.boundingBox();
			expect(iconBox.width).toBeGreaterThanOrEqual(44);
			expect(iconBox.width).toBeLessThanOrEqual(48);
			expect(iconBox.height).toBeGreaterThanOrEqual(44);
			await exitBtn.hover();
			await expect(page.getByRole("tooltip", { name: "Exit focus mode" })).toBeVisible();

			if (process.env.LH_E2E_ARTIFACTS_DIR) {
				await settle(page);
				await page.screenshot({ path: path.join(process.env.LH_E2E_ARTIFACTS_DIR, `a01-2-focus-${theme}-375.png`) });
			}

			await resize(820, 1180);
			await exitBtn.click();
			await expect(exitBtn).toHaveCount(0);
			await expect(menuTrigger).toHaveAttribute("aria-label", "Open menu");
			await expect(menuTrigger).toBeFocused();

			// Step 1 space rule at 1180px with pinned panel: exiting focus respects drawer rule, hiding panel restores docked sidebar.
			await resize(1180, 900);
			await page.getByRole("button", { name: "Show right panel" }).click();
			await expect(menuTrigger).toHaveAttribute("aria-label", "Open menu");
			await menuTrigger.click();
			const spaceMenu = await openRowMenu(page, "chat_synth_newer_01");
			await spaceMenu.getByRole("button", { name: "Enter focus mode" }).click();
			await expect(exitBtn).toBeVisible();
			await exitBtn.click();
			await expect(menuTrigger).toHaveAttribute("aria-label", "Open menu");
			await expect(menuTrigger).toBeFocused();
			await page.getByRole("button", { name: "Hide right panel" }).click();
			await expect(page.getByRole("button", { name: "Close sidebar" })).toBeVisible();

			// Leaving session via Browser Back & returning via Browser Forward must NOT restore focus mode; reload resets too.
			await resize(1280, 900);
			await page.locator('aside.study-sidebar button[data-session-id="chat_synth_prac_01"]').click();
			await expect(page).toHaveURL(/\/chat\/chat_synth_prac_01$/);
			const pracMenu = await openRowMenu(page, "chat_synth_prac_01");
			await pracMenu.getByRole("button", { name: "Enter focus mode" }).click();
			await expect(exitBtn).toBeVisible();

			await page.goBack();
			await expect(page).toHaveURL(/\/chat\/chat_synth_newer_01$/);
			await expect(exitBtn).toHaveCount(0);
			await expect(page.getByRole("button", { name: "Close sidebar" })).toBeVisible();

			await page.goForward();
			await expect(page).toHaveURL(/\/chat\/chat_synth_prac_01$/);
			await expect(exitBtn).toHaveCount(0);
			await expect(page.getByRole("button", { name: "Close sidebar" })).toBeVisible();

			const reloadMenu = await openRowMenu(page, "chat_synth_prac_01");
			await reloadMenu.getByRole("button", { name: "Enter focus mode" }).click();
			await expect(exitBtn).toBeVisible();
			await page.reload();
			await expect(exitBtn).toHaveCount(0);
			await expect(page.getByRole("button", { name: "Close sidebar" })).toBeVisible();
		} finally {
			await stack.cleanup();
		}
	});
}

test("A01.2: exam simulation (before & after grading) and expanded visual map keep existing focus mode", async ({ page }) => {
	test.setTimeout(150_000);
	const stack = await prepareStack();
	try {
		const gradedDir = path.join(stack.ctrl.dataDir, "exams-sim");
		fs.mkdirSync(gradedDir, { recursive: true });
		const now = "2026-12-28T00:00:00.000Z";
		fs.writeFileSync(
			path.join(gradedDir, "sim_synth_graded_01.json"),
			JSON.stringify({
				id: "sim_synth_graded_01",
				title: "Graded Calculus Practice Exam",
				subject: "Calculus",
				sourceMode: "prompt",
				status: "graded",
				durationMinutes: 45,
				elapsedSeconds: 600,
				createdAt: now,
				updatedAt: now,
				submittedAt: now,
				tasks: [
					{
						id: "task_1",
						number: 1,
						title: "Integration",
						prompt: "Compute $\\int_0^1 x\\,dx$.",
						maxPoints: 10,
						estimatedMinutes: 10,
						operators: ["Compute"],
						competencyIds: [],
						hiddenRubric: [
							{ id: "c1", description: "Antiderivative x^2/2 and evaluation", maxPoints: 10 },
						],
						modelSolution: "1/2",
					},
				],
				answers: {
					task_1: { taskId: "task_1", text: "1/2", attachmentIds: [], flagged: false, updatedAt: now },
				},
				grading: {
					gradedAt: now,
					model: "custom:gpt-test-1",
					totalAwardedPoints: 10,
					totalMaxPoints: 10,
					provisionalRatio: 1,
					overallFeedback: "Solid work.",
					needsReviewCount: 0,
					taskResults: [
						{
							taskId: "task_1",
							awardedPoints: 10,
							maxPoints: 10,
							errorSplit: { conceptual: 0, execution: 0, careless: 0, omitted: 0 },
							criteria: [
								{
									criterionId: "c1",
									description: "Antiderivative x^2/2 and evaluation",
									maxPoints: 10,
									awardedPoints: 10,
									status: "full",
									feedback: "Exact antiderivative and evaluation.",
								},
							],
							summaryFeedback: "Exact antiderivative and evaluation.",
							needsReview: false,
							clarifications: [],
						},
					],
				},
			}),
		);

		await stack.ctrl.start();
		const { cookie } = await loginApi(stack.baseUrl);
		const goalRes = await fetch(`${stack.baseUrl}/api/goals`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Cookie: cookie },
			body: JSON.stringify({
				kind: "exam",
				title: "Calculus Study Plan",
				subject: "Calculus",
				examDate: "2027-02-01",
				topics: ["Integration", "Taylor Series"],
			}),
		});
		expect(goalRes.status).toBe(201);
		const { goal } = await goalRes.json();

		const simRes = await fetch(`${stack.baseUrl}/api/exams/simulations`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Cookie: cookie },
			body: JSON.stringify({
				sourceMode: "prompt",
				title: "In-Progress Calculus Exam",
				subject: "Calculus",
				durationMinutes: 45,
				templateOnly: true,
				topics: ["Integration"],
			}),
		});
		expect(simRes.status).toBe(201);
		const { simulation } = await simRes.json();

		await loginBrowser(page, stack.baseUrl);
		await page.setViewportSize({ width: 1280, height: 900 });

		// 1. Expanded Visual Map: hides sidebar & toggle completely (no session Exit focus mode), restores on collapse.
		await page.goto(`${stack.baseUrl}/exams/${goal.id}`);
		await expect(page.getByRole("button", { name: "Close sidebar" })).toBeVisible();
		const visualMapBtn = page.getByRole("button", { name: "Visual Map", exact: true });
		if (await visualMapBtn.isVisible()) await visualMapBtn.click();
		await page.getByRole("button", { name: "Expand Visual Map" }).click();
		await expect(page.locator("aside.study-sidebar")).toBeHidden();
		await expect(page.getByTestId("exit-focus-mode")).toHaveCount(0);
		await expect(page.getByTestId("sidebar-menu-trigger")).toHaveCount(0);
		await page.getByRole("button", { name: "Restore Visual Map width" }).click();
		await expect(page.getByRole("button", { name: "Close sidebar" })).toBeVisible();

		// 2. Practice Exam before grading (in_progress): hides sidebar & toggle completely, no Exit focus mode.
		await page.goto(`${stack.baseUrl}/exams/sim/${simulation.id}`);
		await expect(page.getByTestId("exam-hints-locked")).toBeVisible();
		await expect(page.locator("aside.study-sidebar")).toBeHidden();
		await expect(page.getByTestId("exit-focus-mode")).toHaveCount(0);
		await expect(page.getByTestId("sidebar-menu-trigger")).toHaveCount(0);

		// 3. Practice Exam after grading (graded): sidebar returns, no Exit focus mode, sidebar toggle works.
		await page.goto(`${stack.baseUrl}/exams/sim/sim_synth_graded_01`);
		await expect(page.getByRole("button", { name: "Close sidebar" })).toBeVisible();
		await expect(page.getByTestId("exit-focus-mode")).toHaveCount(0);
		await page.getByRole("button", { name: "Close sidebar" }).click();
		await expect(page.getByTestId("sidebar-menu-trigger")).toBeVisible();
		await page.getByTestId("sidebar-menu-trigger").click();
		await expect(page.getByRole("button", { name: "Close sidebar" })).toBeVisible();

		// 4. Leaving back to Today keeps sidebar working cleanly.
		await page.goto(`${stack.baseUrl}/dashboard`);
		await expect(page.getByRole("button", { name: "Close sidebar" })).toBeVisible();
		await expect(page.getByTestId("exit-focus-mode")).toHaveCount(0);
	} finally {
		await stack.cleanup();
	}
});
