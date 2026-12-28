import { expect, test } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import { bootStack, composerInput, loginApi, loginBrowser, prepareStack, syntheticFixtureDir } from "../helpers/e2e-session.mjs";

test.setTimeout(180_000);

async function capture(page, name) {
	if (process.env.LH_E2E_ARTIFACTS_DIR) {
		await page.screenshot({ path: path.join(process.env.LH_E2E_ARTIFACTS_DIR, name + ".png") });
	}
}

test("A04: unified + New session switches Learn/Practice preserving draft and attachments while direct links keep mode", async ({ page }) => {
	const stack = await bootStack();
	try {
		await loginBrowser(page, stack.baseUrl);
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.goto(stack.baseUrl + "/");

		// Sidebar carries one unified "+ New session" entry
		const sidebar = page.locator("aside.study-sidebar");
		await expect(sidebar.getByTestId("new-session")).toBeVisible();
		await expect(sidebar.getByTestId("new-session")).toContainText("New session");
		await expect(sidebar.getByTestId("new-session-practice")).toHaveCount(0);

		// Open via unified button -> starts in Learn mode
		await sidebar.getByTestId("new-session").click();
		await expect(page).toHaveURL(stack.baseUrl + "/chat/new");
		const teachBtn = page.getByTestId("draft-mode-teach");
		const practiceBtn = page.getByTestId("draft-mode-practice");
		await expect(teachBtn).toHaveAttribute("aria-pressed", "true");
		await expect(practiceBtn).toHaveAttribute("aria-pressed", "false");

		// Type draft and attach a file
		const draft = "Explain eigenvalues and give me a quick exercise";
		await composerInput(page).fill(draft);
		const fileInput = page.locator('[data-attachment-composer] input[type="file"]');
		await fileInput.setInputFiles(path.join(syntheticFixtureDir(), "source-files", "vector.png"));
		await expect(page.locator("[data-attachment-composer]")).toContainText("vector.png");

		// Switch Learn -> Practice -> Learn -> Practice: text and attachment stay intact
		await practiceBtn.click();
		await expect(practiceBtn).toHaveAttribute("aria-pressed", "true");
		await expect(page.getByText("New practice session")).toBeVisible();
		await expect(composerInput(page)).toHaveText(draft);
		await expect(page.locator("[data-attachment-composer]")).toContainText("vector.png");

		await teachBtn.click();
		await expect(teachBtn).toHaveAttribute("aria-pressed", "true");
		await expect(composerInput(page)).toHaveText(draft);
		await expect(page.locator("[data-attachment-composer]")).toContainText("vector.png");

		await practiceBtn.click();
		await expect(practiceBtn).toHaveAttribute("aria-pressed", "true");
		await capture(page, "a04-new-session-practice");

		// Send -> creates a real practice session with our draft and attachment
		await page.getByRole("button", { name: "Send", exact: true }).click();
		await page.waitForURL(/\/chat\/chat_[^/]+$/, { timeout: 20_000 });
		const createdId = new URL(page.url()).pathname.split("/").pop();
		const { cookie } = await loginApi(stack.baseUrl);
		const chatRes = await fetch(`${stack.baseUrl}/api/chats/${createdId}`, { headers: { Cookie: cookie } });
		expect(chatRes.status).toBe(200);
		const chatJson = await chatRes.json();
		expect(chatJson.kind).toBe("practice");

		// Existing direct entry (?mode=practice) lands directly in Practice mode with zero extra clicks
		await page.goto(stack.baseUrl + "/chat/new?mode=practice");
		await expect(practiceBtn).toHaveAttribute("aria-pressed", "true");
		await expect(page.getByText("New practice session")).toBeVisible();
	} finally {
		await stack.cleanup();
	}
});

test("A04: cold start offers direct entry, three paths, decoupled intro tour, and recallable feature hints", async ({ page }) => {
	// Empty profile WITHOUT keys/models (cold start + unconfigured tutor)
	const stack = await prepareStack({ seedProfile: false });
	try {
		await stack.ctrl.start();
		await loginBrowser(page, stack.baseUrl);
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.goto(stack.baseUrl + "/");

		const coldStart = page.getByTestId("dashboard-cold-start");
		await expect(coldStart).toBeVisible();
		// No empty stats / heatmap
		await expect(page.getByText("Recent Activity")).toHaveCount(0);

		// Direct composer with switchable Learn / Practice mode & attachment input
		const composerWrap = coldStart.getByTestId("cold-start-composer");
		await expect(composerWrap).toBeVisible();
		await expect(composerWrap.getByTestId("cold-start-mode-teach")).toHaveAttribute("aria-pressed", "true");
		await composerInput(page).fill("Help me understand integration by parts");
		await composerWrap.getByTestId("cold-start-mode-practice").click();
		await expect(composerWrap.getByTestId("cold-start-mode-practice")).toHaveAttribute("aria-pressed", "true");
		await expect(composerInput(page)).toHaveText("Help me understand integration by parts");

		// Sending while tutor is unconfigured opens SetupDialog without losing draft or creating orphan chats
		await composerWrap.getByRole("button", { name: "Send", exact: true }).click();
		await expect(page.getByRole("dialog")).toBeVisible();
		await page.keyboard.press("Escape");
		await expect(composerInput(page)).toHaveText("Help me understand integration by parts");
		const { cookie } = await loginApi(stack.baseUrl);
		const chatsAfterBlocked = await (await fetch(`${stack.baseUrl}/api/chats`, { headers: { Cookie: cookie } })).json();
		expect(chatsAfterBlocked.chats ?? []).toHaveLength(0);

		// Three short paths below the composer
		await expect(coldStart.locator('a[href="/exams?create=exam"]')).toBeVisible();
		await expect(coldStart.locator('a[href="/exams?create=learning_goal"]')).toBeVisible();
		await expect(coldStart.locator('a[href="/library"]')).toBeVisible();

		// Setup banner is present AND separate from voluntary intro tour
		await expect(page.getByTestId("dashboard-ai-setup-banner")).toBeVisible();
		const introBanner = page.getByTestId("cold-start-intro-banner");
		await expect(introBanner).toBeVisible();
		await capture(page, "a04-cold-start-1280");

		// Open voluntary 4-step intro tour (does NOT require AI setup)
		await introBanner.getByRole("button", { name: "Take quick tour" }).click();
		const tourDialog = page.getByTestId("intro-guide-dialog");
		await expect(tourDialog).toBeVisible();
		await expect(tourDialog).toContainText("1 of 4");
		await capture(page, "a04-intro-tour");
		await tourDialog.getByRole("button", { name: "Next" }).click();
		await expect(tourDialog).toContainText("2 of 4");
		await tourDialog.getByRole("button", { name: "Back" }).click();
		await expect(tourDialog).toContainText("1 of 4");
		await tourDialog.getByRole("button", { name: "Skip tour" }).click();
		await expect(tourDialog).toBeHidden();
		await expect(introBanner).toBeHidden();

		// Intro dismissal persists across reload
		await page.reload();
		await expect(page.getByTestId("cold-start-intro-banner")).toHaveCount(0);

		// Re-open tour from Settings -> General -> Quick tour
		await page.locator("aside.study-sidebar").getByRole("button", { name: "Settings" }).click();
		await page.getByTestId("settings-nav-general").click();
		await page.getByTestId("open-quick-tour").click();
		await expect(page.getByTestId("intro-guide-dialog")).toBeVisible();
		await page.getByTestId("intro-guide-dialog").getByRole("button", { name: "Skip tour" }).click();
		await expect(page.getByTestId("intro-guide-dialog")).toBeHidden();

		// Contextual feature hint on Study Plans (/exams?create=learning_goal preselects learning goal)
		await page.goto(stack.baseUrl + "/exams?create=learning_goal");
		const plansHint = page.getByTestId("feature-hint-study-plans");
		await expect(plansHint).toBeVisible();
		await expect(page.getByTestId("create-goal-form")).toBeVisible();
		await expect(page.getByRole("button", { name: "Self-Paced Goal" })).toHaveAttribute("aria-pressed", "true");
		// Disable feature hints permanently
		await plansHint.getByRole("button", { name: "Turn off hints" }).click();
		await expect(plansHint).toBeHidden();
		await page.reload();
		await expect(page.getByTestId("feature-hint-study-plans")).toHaveCount(0);

		// Re-enable & reset hints from Settings -> General
		await page.locator("aside.study-sidebar").getByRole("button", { name: "Settings" }).click();
		await page.getByTestId("settings-nav-general").click();
		await page.getByTestId("reset-feature-hints").click();
		await page.keyboard.press("Escape");
		await expect(page.getByTestId("feature-hint-study-plans")).toBeVisible();
		// Dismiss individual hint ("Got it")
		await page.getByTestId("feature-hint-study-plans").getByRole("button", { name: "Got it" }).click();
		await expect(page.getByTestId("feature-hint-study-plans")).toBeHidden();
		await page.reload();
		await expect(page.getByTestId("feature-hint-study-plans")).toHaveCount(0);

		// Practice exams hint appears in Exam Workspace -> Practice Exams tab
		const goalRes = await fetch(`${stack.baseUrl}/api/goals`, {
			method: "POST",
			headers: { "Content-Type": "application/json", Cookie: cookie },
			body: JSON.stringify({ kind: "exam", title: "Thermodynamics", subject: "Physics", topics: ["Entropy"] }),
		});
		expect(goalRes.status).toBe(201);
		const { goal } = await goalRes.json();
		await page.goto(`${stack.baseUrl}/exams/${goal.id}?tab=practice-exams`);
		await expect(page.getByTestId("feature-hint-practice-exams")).toBeVisible();
	} finally {
		await stack.cleanup();
	}
});

test("A04: cold start with configured tutor starts a session directly without creating a goal and transitions to Today", async ({ page }) => {
	// Empty profile WITH mock provider configured
	const stack = await prepareStack();
	try {
		// Remove seeded chats/graph/jobs so the profile is a true cold start while keeping mock provider settings
		for (const sub of ["chats", "graph", "jobs"]) {
			fs.rmSync(path.join(stack.ctrl.dataDir, sub), { recursive: true, force: true });
		}
		await stack.ctrl.start();
		await loginBrowser(page, stack.baseUrl);
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.goto(stack.baseUrl + "/");

		const coldStart = page.getByTestId("dashboard-cold-start");
		await expect(coldStart).toBeVisible();
		await composerInput(page).fill("Explain Newton's second law");
		await coldStart.getByRole("button", { name: "Send", exact: true }).click();
		await page.waitForURL(/\/chat\/chat_[^/]+$/, { timeout: 20_000 });

		// Returning to Today smoothly transitions into the regular dashboard (no longer cold start)
		await page.goto(stack.baseUrl + "/");
		await expect(page.getByTestId("dashboard-cold-start")).toHaveCount(0);
		await expect(page.getByTestId("dashboard-next-actions")).toBeVisible();
	} finally {
		await stack.cleanup();
	}
});
