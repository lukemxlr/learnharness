import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { composerInput, loginApi, loginBrowser, prepareStack, questionInput, tutorRequests } from "../helpers/e2e-session.mjs";
import { analyzePngPixels, drawingCanvas, drawCanvasStroke, getCanvasSnapshot, openDrawingPad } from "../helpers/drawing-pad.mjs";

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
			if (theme === "ivory") {
				const focusOutline = await exitBtn.evaluate((el) => {
					const cs = getComputedStyle(el);
					return cs.outlineStyle !== "none" && parseFloat(cs.outlineWidth) >= 1.5;
				});
				expect(focusOutline, "visible focus on Exit focus mode after keyboard Enter").toBe(true);
			}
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

async function measureContrast(locator) {
	return locator.evaluate(el => {
		const canvas = document.createElement("canvas");
		canvas.width = 1;
		canvas.height = 1;
		const ctx = canvas.getContext("2d");
		const parseColor = (raw) => {
			if (!raw || raw === "transparent" || raw === "rgba(0, 0, 0, 0)") return [0, 0, 0, 0];
			ctx.clearRect(0, 0, 1, 1);
			ctx.fillStyle = "rgba(0, 0, 0, 0)";
			ctx.fillStyle = raw;
			ctx.fillRect(0, 0, 1, 1);
			const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
			return [r, g, b, a / 255];
		};
		const composite = (fg, bg) => {
			const a = fg[3];
			return [
				fg[0] * a + bg[0] * (1 - a),
				fg[1] * a + bg[1] * (1 - a),
				fg[2] * a + bg[2] * (1 - a),
				1,
			];
		};
		const chain = [];
		for (let node = el; node; node = node.parentElement) {
			const bg = parseColor(getComputedStyle(node).backgroundColor);
			if (bg[3] > 0) chain.push(bg);
		}
		let bg = [0, 0, 0, 1];
		for (let i = chain.length - 1; i >= 0; i--) bg = composite(chain[i], bg);
		const fg = composite(parseColor(getComputedStyle(el).color), bg);
		const lum = ([r, g, b]) => {
			const lin = [r, g, b].map(v => {
				const s = v / 255;
				return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
			});
			return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
		};
		const l1 = lum(fg), l2 = lum(bg);
		const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
		return {
			ratio: Math.round(ratio * 100) / 100,
			fg: `rgb(${Math.round(fg[0])}, ${Math.round(fg[1])}, ${Math.round(fg[2])})`,
			bg: `rgb(${Math.round(bg[0])}, ${Math.round(bg[1])}, ${Math.round(bg[2])})`,
		};
	});
}

for (const theme of ["default", "ivory"]) {
	test(`A01.3: contrast, typography, reading width, and long content containment (${theme})`, async ({ page }) => {
		test.setTimeout(180_000);
		const stack = await prepareStack();
		try {
			const settingsPath = path.join(stack.ctrl.dataDir, "settings.json");
			const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
			settings.appearance.theme = theme;
			fs.writeFileSync(settingsPath, JSON.stringify(settings));

			const longChatId = "chat_synth_a01_3_long";
			const now = "2026-12-28T01:00:00.000Z";
			fs.writeFileSync(
				path.join(stack.ctrl.dataDir, "chats", `${longChatId}.json`),
				JSON.stringify({
					id: longChatId,
					title: "Thermodynamik und Reaktionskinetik Geschwindigkeitsgesetz_ohne_Umbruch_1234567890_Langtitel",
					kind: "teach",
					createdAt: now,
					updatedAt: now,
					version: 2,
					settings: { model: { provider: "custom", id: "gpt-test-1" }, thinkingLevel: "low" },
					messages: [
						{ id: "msg_a013_1", role: "user", content: "Zeige die vollständige Formel und den Code.", timestamp: 1798419600000 },
						{
							id: "msg_a013_2",
							role: "assistant",
							content: [
								{
									type: "text",
									text: [
										"Die Reaktionsgeschwindigkeit folgt diesem Zusammenhang:",
										"",
										"$$",
										"\\int_{0}^{\\infty} \\frac{x^{n-1} e^{-x}}{\\Gamma(n)} \\, dx + \\sum_{k=1}^{100} \\frac{\\alpha_k \\beta_k \\gamma_k \\delta_k}{\\sqrt{1 + k^2 + k^4 + k^6 + k^8}} = \\lim_{N \\to \\infty} \\prod_{m=1}^{N} \\left(1 + \\frac{a_m + b_m + c_m}{m^2 + 1}\\right)",
										"$$",
										"",
										"```ts",
										"const veryLongThermodynamicReactionRateConstantExpressionWithoutBreaks = computeArrheniusFactor(activationEnergyJoulesPerMol, universalGasConstantR, temperatureKelvin) + computeEyringPrefactor(boltzmannConstant, planckConstant);",
										"```",
									].join("\n"),
								},
							],
							api: "openai-completions",
							provider: "custom",
							model: "gpt-test-1",
							usage: { input: 50, output: 80, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 130, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
							stopReason: "stop",
							timestamp: 1798419610000,
						},
					],
				}),
			);

			await stack.ctrl.start();
			const { cookie } = await loginApi(stack.baseUrl);
			await loginBrowser(page, stack.baseUrl);
			await page.setViewportSize({ width: 1280, height: 900 });

			// 1. Contrast check on Practice session (with active sidebar and with pinned drawing pad)
			await page.goto(`${stack.baseUrl}/chat/chat_synth_prac_01`);
			await expect(page.locator("html")).toHaveClass(theme === "ivory" ? /\blight\b/ : /\bdark\b/);
			await expect(page.getByRole("button", { name: "Close sidebar" })).toBeVisible();

			const practiceChip = page.locator('[data-testid="phase-chip"][data-phase="practice"]');
			await expect(practiceChip).toBeVisible();
			const practiceWithSidebar = await measureContrast(practiceChip);
			const libraryContrast = await measureContrast(page.getByRole("button", { name: /Library access:/i }));
			const progressContrast = await measureContrast(page.getByTestId("session-memory-toggle"));
			const sidebarNavContrast = await measureContrast(page.getByTestId("nav-dashboard"));
			console.log(`A01.3 contrast (${theme}, sidebar):`, JSON.stringify({
				practice: practiceWithSidebar,
				library: libraryContrast,
				progress: progressContrast,
				sidebarNav: sidebarNavContrast,
			}));
			expect(practiceWithSidebar.ratio, `Practice label contrast (${theme}, sidebar)`).toBeGreaterThanOrEqual(4.5);
			expect(libraryContrast.ratio, `Library label contrast (${theme})`).toBeGreaterThanOrEqual(4.5);
			expect(progressContrast.ratio, `Progress label contrast (${theme})`).toBeGreaterThanOrEqual(4.5);
			expect(sidebarNavContrast.ratio, `Sidebar nav contrast (${theme})`).toBeGreaterThanOrEqual(4.5);

			// Re-measure with pinned Drawing pad open
			await openDrawingPad(page);
			await page.getByRole("button", { name: /Pin Drawing pad to right panel/i }).click();
			await expect(page.locator("[data-right-panel]")).toBeVisible();
			const practicePinned = await measureContrast(practiceChip);
			expect(practicePinned.ratio, `Practice label contrast (${theme}, pinned)`).toBeGreaterThanOrEqual(4.5);
			if (process.env.LH_E2E_ARTIFACTS_DIR) {
				await settle(page);
				await page.screenshot({ path: path.join(process.env.LH_E2E_ARTIFACTS_DIR, `a01-3-practice-${theme}-1280.png`) });
			}
			await page.getByRole("button", { name: "Hide right panel" }).click();

			// Verify Default dark preserves Gold (--study-ink & .study-primary), and active sidebar nav meets >= 4.5:1 in both themes
			await page.goto(`${stack.baseUrl}/dashboard`);
			const activeNavContrast = await measureContrast(page.getByTestId("nav-dashboard"));
			console.log(`A01.3 active nav contrast (${theme}):`, JSON.stringify(activeNavContrast));
			expect(activeNavContrast.ratio, `Active sidebar nav contrast (${theme})`).toBeGreaterThanOrEqual(4.5);
			if (theme === "default") {
				const studyInk = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--study-ink").trim());
				expect(studyInk.toLowerCase()).toBe("#e8ba79");
			}

			// 2. Typography, Full vs --lh-transcript-max, 46rem composer, and long content containment
			await page.goto(`${stack.baseUrl}/chat/${longChatId}`);
			await page.setViewportSize({ width: 1440, height: 900 });
			await settle(page);

			const fonts = await page.evaluate(() => ({
				title: getComputedStyle(document.querySelector("[data-plugin-chrome-title]")).fontFamily,
				prose: getComputedStyle(document.querySelector(".lh-prose")).fontFamily,
				input: getComputedStyle(document.querySelector(".lh-input")).fontFamily,
			}));
			expect(fonts.title).toMatch(/lh-cmu|serif/i);
			expect(fonts.prose).toMatch(/source sans|sans/i);
			expect(fonts.input).toMatch(/source sans|sans/i);

			// Full width (transcriptMaxWidth: null) vs capped width (transcriptMaxWidth: 46)
			const fullWidths = await page.evaluate(() => ({
				col: document.querySelector(".lh-transcript-column").clientWidth,
				dock: document.querySelector('[data-testid="composer"]').parentElement.clientWidth,
				main: document.querySelector("[data-session-main]").clientWidth,
			}));
			expect(fullWidths.col).toBeGreaterThan(780);
			expect(fullWidths.dock).toBeLessThanOrEqual(46 * 16 + 2);

			const capRes = await fetch(`${stack.baseUrl}/api/settings/appearance`, {
				method: "PUT",
				headers: { "Content-Type": "application/json", Cookie: cookie },
				body: JSON.stringify({ theme, transcriptMaxWidth: 46 }),
			});
			expect(capRes.status).toBe(200);
			await page.reload();
			await expect.poll(() =>
				page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--lh-transcript-max").trim()),
			).toBe("46rem");
			await settle(page);
			const cappedCol = await page.evaluate(() => document.querySelector(".lh-transcript-column").clientWidth);
			expect(cappedCol).toBeLessThanOrEqual(47 * 16 + 2);

			// Restore Full
			const fullRes = await fetch(`${stack.baseUrl}/api/settings/appearance`, {
				method: "PUT",
				headers: { "Content-Type": "application/json", Cookie: cookie },
				body: JSON.stringify({ theme }),
			});
			expect(fullRes.status).toBe(200);
			await page.reload();
			await expect.poll(() =>
				page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--lh-transcript-max").trim()),
			).toBe("");

			// Pin Drawing pad and check long KaTeX formula, long code line, and long title at 820px and 507px
			await openDrawingPad(page);
			await page.getByRole("button", { name: /Pin Drawing pad to right panel/i }).click();
			await expect(page.locator("[data-right-panel]")).toBeVisible();

			for (const width of [820, 507]) {
				await page.setViewportSize({ width, height: 820 });
				await settle(page);
				const overflow = await page.evaluate(() => {
					const main = document.querySelector("[data-session-main]");
					const mainRect = main.getBoundingClientRect();
					const composerRect = document.querySelector('[data-testid="composer"]').getBoundingClientRect();
					const titleRect = document.querySelector("[data-plugin-chrome-title]").getBoundingClientRect();
					const headerRect = main.querySelector("header").getBoundingClientRect();
					const katex = document.querySelector(".katex-display") ?? document.querySelector(".katex");
					const codeScroller = document.querySelector('[data-streamdown="code-block"] pre, [data-streamdown="code-block-body"]');
					return {
						docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
						mainOverflow: main.scrollWidth - main.clientWidth,
						composerOverflow: composerRect.right - mainRect.right,
						titleOverflow: titleRect.right - headerRect.right,
						katexDisplay: Boolean(document.querySelector(".katex-display")),
						katexScrolls: !!katex && katex.scrollWidth > katex.clientWidth,
						codeScrolls: !!codeScroller && codeScroller.scrollWidth > codeScroller.clientWidth,
					};
				});
				console.log(`A01.3 overflow (${theme}, ${width}px):`, JSON.stringify(overflow));
				expect(overflow.docOverflow, `doc overflow at ${width}px`).toBeLessThanOrEqual(0);
				expect(overflow.mainOverflow, `main overflow at ${width}px`).toBeLessThanOrEqual(0);
				expect(overflow.composerOverflow, `composer overflow at ${width}px`).toBeLessThanOrEqual(1);
				expect(overflow.titleOverflow, `title overflow at ${width}px`).toBeLessThanOrEqual(1);
				expect(overflow.katexDisplay, `display math rendered at ${width}px`).toBe(true);
				expect(overflow.katexScrolls, `KaTeX scrolls horizontally at ${width}px`).toBe(true);
				expect(overflow.codeScrolls, `Code block scrolls horizontally at ${width}px`).toBe(true);
				if (width === 820 && process.env.LH_E2E_ARTIFACTS_DIR) {
					await page.screenshot({ path: path.join(process.env.LH_E2E_ARTIFACTS_DIR, `a01-3-long-${theme}-820.png`) });
				}
			}
		} finally {
			await stack.cleanup();
		}
	});
}

test("A01.3: 507/820 px side question + pinned drawing pad preserves draft, selection, ink, and separate Send/Next problem", async ({ page }) => {
	test.setTimeout(180_000);
	const stack = await prepareStack({ mockOptions: { chunkDelayMs: 5 } });
	try {
		const mcChatId = "chat_synth_a01_3_mc";
		const now = "2026-12-28T01:30:00.000Z";
		fs.writeFileSync(
			path.join(stack.ctrl.dataDir, "chats", `${mcChatId}.json`),
			JSON.stringify({
				id: mcChatId,
				title: "A01.3 Side Question & Draft",
				kind: "teach",
				createdAt: now,
				updatedAt: now,
				version: 2,
				settings: { model: { provider: "custom", id: "gpt-test-1" }, thinkingLevel: "low" },
				messages: [
					{ id: "msg_mc_1", role: "user", content: "Explain projectile motion briefly.", timestamp: 1798421400000 },
					{
						id: "msg_mc_2",
						role: "assistant",
						content: [
							{
								type: "text",
								text: "In projectile motion near Earth's surface, horizontal velocity stays constant while gravity accelerates the object vertically downward at g.",
							},
							{
								type: "toolCall",
								id: "call_a013_quiz",
								name: "quiz",
								arguments: {
									type: "predict",
									question: "What is the vertical acceleration at the highest point of a projectile's trajectory?",
									options: [
										{ label: "Zero", value: "zero" },
										{ label: "g downward", value: "g_downward" },
										{ label: "g upward", value: "g_upward" },
									],
									explanation: "Gravity acts continuously downward with constant acceleration g.",
									correctAnswer: "g_downward",
								},
							},
						],
						api: "openai-completions",
						provider: "custom",
						model: "gpt-test-1",
						usage: { input: 50, output: 80, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 130, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
						stopReason: "toolUse",
						timestamp: 1798421410000,
					},
				],
			}),
		);

		await stack.ctrl.start();
		await loginBrowser(page, stack.baseUrl);
		await page.setViewportSize({ width: 820, height: 900 });

		// Part A: MC question + thinking draft + pinned Drawing pad + Side question across 820 <-> 507 px
		await page.goto(`${stack.baseUrl}/chat/${mcChatId}`);
		await expect(page.getByTestId("question-dock")).toBeVisible({ timeout: 15_000 });
		await expect(page.getByTestId("side-conversation-button").first()).toBeVisible();

		await page.getByRole("radio").nth(1).click();
		await expect(page.getByRole("radio").nth(1)).toHaveAttribute("aria-checked", "true");
		await questionInput(page, "thinking").fill("Zwischenüberlegung für 507 und 820 px");

		// Pin Drawing pad and draw a stroke
		await openDrawingPad(page);
		await page.getByRole("button", { name: /Pin Drawing pad to right panel/i }).click();
		const canvas = drawingCanvas(page);
		await expect(canvas).toBeVisible();
		await getCanvasSnapshot(canvas);
		await drawCanvasStroke(page, canvas, { points: [[0.2, 0.4], [0.75, 0.6]] });
		const inkBefore = await getCanvasSnapshot(canvas);
		expect(analyzePngPixels(inkBefore.buffer).strokePixelCount).toBeGreaterThan(0);

		// Open side question, pin it alongside Drawing pad, ask & receive answer, resize 820 -> 507 -> 820
		await page.getByTestId("side-conversation-button").first().click();
		await expect(page.getByTestId("side-thread")).toBeVisible();
		const pinSide = page.getByRole("button", { name: "Dock side conversation" });
		if (await pinSide.isVisible()) await pinSide.click();
		await page.getByTestId("side-thread-input").fill("Warum wirkt g auch am Scheitelpunkt?");
		await page.getByRole("button", { name: "Send side question" }).click();
		await expect(page.getByTestId("side-helper-message").first()).toBeVisible({ timeout: 15_000 });
		await expect(page.getByTestId("side-helper-message").first()).not.toHaveText("");

		await page.setViewportSize({ width: 507, height: 900 });
		await settle(page);
		await expect(page.getByTestId("side-helper-message").first()).toBeVisible();
		await expect(page.getByRole("radio").nth(1)).toHaveAttribute("aria-checked", "true");
		await expect(questionInput(page, "thinking")).toContainText("Zwischenüberlegung für 507 und 820 px");

		await page.setViewportSize({ width: 820, height: 900 });
		await settle(page);
		// Return to Drawing pad tab and verify ink preserved alongside MC choice & thinking draft
		const drawTab = page.locator("[data-right-panel-header]").getByRole("tab", { name: /Drawing pad/i });
		if (await drawTab.isVisible()) await drawTab.click();
		await expect(canvas).toBeVisible();
		await expect.poll(async () => (await getCanvasSnapshot(canvas)).dataUrl === inkBefore.dataUrl).toBe(true);
		await expect(page.getByRole("radio").nth(1)).toHaveAttribute("aria-checked", "true");
		await expect(questionInput(page, "thinking")).toContainText("Zwischenüberlegung für 507 und 820 px");

		// Re-select Side question tab and verify attribution & answer persist
		const sideTab = page.locator("[data-right-panel-header]").getByRole("tab", { name: /Side question/i });
		if (await sideTab.isVisible()) await sideTab.click();
		await expect(page.getByTestId("side-learner-message").first()).toContainText("Warum wirkt g auch am Scheitelpunkt?");
		await expect(page.getByTestId("side-helper-message").first()).toBeVisible();

		// Part B: Practice session at 507 <-> 820 px with pinned Drawing pad — Send vs Next problem stay separate
		await stack.mock.clearRequests();
		await page.goto(`${stack.baseUrl}/chat/chat_synth_prac_01`);
		await page.setViewportSize({ width: 507, height: 900 });
		await openDrawingPad(page);
		await page.getByRole("button", { name: /Pin Drawing pad to right panel/i }).click();
		await expect(page.locator("[data-right-panel]")).toBeVisible();

		const draft = "Rückfrage bei 507 px mit Blatt";
		await composerInput(page).fill(draft);
		await page.setViewportSize({ width: 820, height: 900 });
		await settle(page);
		await expect(composerInput(page)).toHaveText(draft);
		await page.setViewportSize({ width: 507, height: 900 });
		await settle(page);
		await expect(composerInput(page)).toHaveText(draft);

		await page.getByRole("button", { name: "Send", exact: true }).click();
		await expect.poll(async () => (await tutorRequests(stack.mock)).length).toBe(1);
		await page.getByTestId("next-problem-button").click();
		await expect.poll(async () => (await tutorRequests(stack.mock)).length).toBe(2);
		const [sentQuestion, nextProblem] = await tutorRequests(stack.mock);
		expect(sentQuestion.userTexts.at(-1)).toContain(draft);
		expect(nextProblem.userTexts.at(-1)).toContain("[NEXT PROBLEM]");
	} finally {
		await stack.cleanup();
	}
});

for (const theme of ["default", "ivory"]) {
	test(`A01.5: Today math motif by explicit subject only, hidden when narrow, and safe across states (${theme})`, async ({ page }) => {
		test.setTimeout(180_000);
		const stack = await prepareStack();
		try {
			const settingsPath = path.join(stack.ctrl.dataDir, "settings.json");
			const settings = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
			settings.appearance.theme = theme;
			fs.writeFileSync(settingsPath, JSON.stringify(settings));
			await stack.ctrl.start();
			const { cookie } = await loginApi(stack.baseUrl);
			const apiJson = async (method, urlPath, body) => {
				const res = await fetch(`${stack.baseUrl}${urlPath}`, {
					method,
					headers: { "Content-Type": "application/json", Cookie: cookie },
					...(body !== undefined ? { body: JSON.stringify(body) } : {}),
				});
				return { status: res.status, body: await res.json().catch(() => null) };
			};
			await loginBrowser(page, stack.baseUrl);

			// Track any external image/SVG requests (must be 0)
			const externalRequests = [];
			page.on("request", (req) => {
				const url = req.url();
				if (!url.startsWith(stack.baseUrl) && !url.startsWith("data:") && !url.startsWith("blob:")) {
					externalRequests.push(url);
				}
			});

			// 1. Seed a Math exam goal with a long recommendation title so heroRecommendation.subject === "Mathematik"
			const examDate = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
			const mathGoalRes = await apiJson("POST", "/api/goals", {
				kind: "exam",
				title: "Analysis Klausur",
				subject: "Mathematik",
				examDate,
				topics: [
					"Grenzwerte, Stetigkeit und Differentialgleichungen höherer Ordnung",
					"Differenzierbarkeit",
				],
			});
			expect(mathGoalRes.status).toBe(201);
			const mathGoalId = mathGoalRes.body.goal.id;

			await page.setViewportSize({ width: 1280, height: 900 });
			await page.goto(`${stack.baseUrl}/`);
			await expect(page.locator("html")).toHaveClass(theme === "ivory" ? /\blight\b/ : /\bdark\b/);

			const focusCard = page.locator("[data-testid='dashboard-next-actions'] .study-focus");
			await expect(focusCard).toBeVisible();
			await expect(focusCard).toContainText("Mathematik");
			await expect(focusCard).toContainText("Grenzwerte, Stetigkeit und Differentialgleichungen höherer Ordnung");

			const motif = focusCard.getByTestId("hero-subject-motif");
			await expect(motif).toHaveCount(1);
			await expect(motif).toBeVisible();
			await expect(motif).toHaveAttribute("aria-hidden", "true");
			await expect(motif).toHaveAttribute("data-subject-motif", "math");

			// Verify SVG uses currentColor, has no separate card chrome, and does not overlap text or CTA
			const motifMetrics = await focusCard.evaluate((card) => {
				const svg = card.querySelector('[data-testid="hero-subject-motif"]');
				const textBlock = card.querySelector("h3")?.parentElement;
				const cta = card.querySelector("button");
				if (!svg || !textBlock || !cta) return null;
				const sRect = svg.getBoundingClientRect();
				const tRect = textBlock.getBoundingClientRect();
				const cRect = cta.getBoundingClientRect();
				const cs = getComputedStyle(svg);
				const overlaps = (a, b) => !(a.right <= b.left + 0.5 || a.left >= b.right - 0.5 || a.bottom <= b.top + 0.5 || a.top >= b.bottom - 0.5);
				return {
					tag: svg.tagName.toLowerCase(),
					stroke: svg.getAttribute("stroke"),
					bg: cs.backgroundColor,
					borderWidth: parseFloat(cs.borderTopWidth),
					width: sRect.width,
					height: sRect.height,
					overlapsText: overlaps(sRect, tRect),
					overlapsCta: overlaps(sRect, cRect),
				};
			});
			expect(motifMetrics).not.toBeNull();
			expect(motifMetrics.tag).toBe("svg");
			expect(motifMetrics.stroke).toBe("currentColor");
			expect(motifMetrics.borderWidth).toBe(0);
			expect(motifMetrics.width).toBeGreaterThan(24);
			expect(motifMetrics.height).toBeGreaterThan(24);
			expect(motifMetrics.overlapsText).toBe(false);
			expect(motifMetrics.overlapsCta).toBe(false);

			if (process.env.LH_E2E_ARTIFACTS_DIR) {
				await settle(page);
				await page.screenshot({ path: path.join(process.env.LH_E2E_ARTIFACTS_DIR, `a01-5-today-math-${theme}-1280.png`) });
			}

			// 2. Narrow widths (507 and 375 px): motif MUST be hidden and reserve zero space
			for (const width of [507, 375]) {
				await page.setViewportSize({ width, height: 900 });
				await settle(page);
				await expect(motif).toBeHidden();
				const startBtn = focusCard.getByRole("button", { name: /Start Now|Continue Learning/i });
				await expect(startBtn).toBeVisible();
				const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
				expect(overflow, `no horizontal overflow at ${width}px`).toBeLessThanOrEqual(1);
			}

			// 3. Start Now -> real session -> return to Today -> "Continue Learning" (resumable) works with motif
			await page.setViewportSize({ width: 1280, height: 900 });
			await focusCard.getByRole("button", { name: "Start Now" }).click();
			await page.waitForURL(/\/chat\/[^/]+$/, { timeout: 15_000 });
			// No hero motif inside session/practice area
			await expect(page.getByTestId("hero-subject-motif")).toHaveCount(0);

			await page.goto(`${stack.baseUrl}/`);
			await expect(focusCard.getByRole("button", { name: "Continue Learning" })).toBeVisible();
			await expect(focusCard.getByRole("button", { name: "Start fresh" })).toBeVisible();
			await expect(motif).toBeVisible();
			await page.setViewportSize({ width: 507, height: 900 });
			await expect(motif).toBeHidden();
			await page.setViewportSize({ width: 1280, height: 900 });

			// 4. Practice session must NEVER show any subject illustration
			await page.goto(`${stack.baseUrl}/chat/chat_synth_prac_01`);
			await expect(page.getByTestId("hero-subject-motif")).toHaveCount(0);

			// 5. Mixed subject ("Mathematik & Physik") and title-only math with empty subject must render NOTHING
			await apiJson("DELETE", `/api/goals/${mathGoalId}`);
			const mixedRes = await apiJson("POST", "/api/goals", {
				kind: "exam",
				title: "Mathematik & Physik Grundlagen",
				subject: "Mathematik & Physik",
				examDate,
				topics: ["Vektorrechnung und Mechanik"],
			});
			expect(mixedRes.status).toBe(201);

			await page.goto(`${stack.baseUrl}/`);
			await expect(focusCard).toBeVisible();
			await expect(focusCard).toContainText("Mathematik & Physik");
			await expect(focusCard.getByTestId("hero-subject-motif")).toHaveCount(0);
			await expect(focusCard.getByRole("button", { name: "Start Now" })).toBeVisible();

			if (process.env.LH_E2E_ARTIFACTS_DIR) {
				await settle(page);
				await page.screenshot({ path: path.join(process.env.LH_E2E_ARTIFACTS_DIR, `a01-5-today-plain-${theme}-1280.png`) });
			}

			// Verify title containing "Mathematik" with empty subject renders NOTHING (0 DOM nodes, zero reserved space)
			await page.route("**/api/dashboard*", async (route) => {
				const resp = await route.fetch();
				const json = await resp.json();
				for (const key of ["10", "25", "45"]) {
					if (json.recommendationsByBudget?.[key]?.[0]) {
						json.recommendationsByBudget[key][0].title = "Mathematik: Lineare Algebra";
						json.recommendationsByBudget[key][0].subject = "";
					}
				}
				await route.fulfill({ response: resp, json });
			});
			await focusCard.getByRole("button", { name: "Show another" }).click();
			await expect(focusCard).toContainText("Mathematik: Lineare Algebra");
			await expect(focusCard.getByTestId("hero-subject-motif")).toHaveCount(0);
			await page.unroute("**/api/dashboard*");

			// Zero external requests for the motif
			expect(externalRequests).toEqual([]);
		} finally {
			await stack.cleanup();
		}
	});
}

test("A01.5: empty profile (cold start) and missing tutor setup keep Today clean and functional", async ({ page }) => {
	test.setTimeout(180_000);
	const stack = await prepareStack({ seedProfile: false });
	try {
		await stack.ctrl.start();
		const { cookie } = await loginApi(stack.baseUrl);
		await loginBrowser(page, stack.baseUrl);

		// 1. Cold start: no hero-subject-motif, cold-start view renders cleanly
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.goto(`${stack.baseUrl}/`);
		await expect(page.getByTestId("dashboard-cold-start")).toBeVisible();
		await expect(page.getByTestId("hero-subject-motif")).toHaveCount(0);

		// 2. Non-cold-start profile with missing tutor setup (needsAiSetup) + Math goal
		const examDate = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
		const goalRes = await fetch(`${stack.baseUrl}/api/goals`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Cookie: cookie },
			body: JSON.stringify({
				kind: "exam",
				title: "Lineare Algebra",
				subject: "Math",
				examDate,
				topics: ["Eigenwerte"],
			}),
		});
		expect(goalRes.status).toBe(201);

		await page.goto(`${stack.baseUrl}/`);
		await expect(page.getByTestId("dashboard-ai-setup-banner")).toBeVisible();
		const focusCard = page.locator("[data-testid='dashboard-next-actions'] .study-focus");
		await expect(focusCard).toBeVisible();
		const motif = focusCard.getByTestId("hero-subject-motif");
		await expect(motif).toBeVisible();
		await page.setViewportSize({ width: 375, height: 900 });
		await expect(motif).toBeHidden();
		await expect(page.getByRole("button", { name: "Set up tutor" })).toBeVisible();
	} finally {
		await stack.cleanup();
	}
});
