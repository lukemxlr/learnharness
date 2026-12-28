import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { bootStack, composerInput, createChatSession, loginApi, loginBrowser, prepareStack, viewportContextOptions } from "../helpers/e2e-session.mjs";

test.setTimeout(150_000);
test.use({ timezoneId: "Europe/Berlin" });

async function capture(page, name) {
	if (process.env.LH_E2E_ARTIFACTS_DIR) {
		await page.screenshot({ path: path.join(process.env.LH_E2E_ARTIFACTS_DIR, name + ".png") });
	}
}

test("A03: due cards and verified achievements stay distinct from assisted work", async ({ page }) => {
	const stack = await prepareStack();
	try {
		const dir = stack.ctrl.dataDir;
		const learner = path.join(dir, "learner");
		fs.mkdirSync(learner, { recursive: true });
		const proofTime = new Date(Date.now() - 2 * 86_400_000);
		proofTime.setUTCHours(23, 15, 0, 0);
		const at = proofTime.toISOString();
		const skills = ["Velocity", "Acceleration"].map(title => ({
			id: "comp_" + title.toLowerCase(), title, topic: title, subject: "Physics",
			aliases: [], goalIds: [], roadmapNodeIds: [], createdAt: at, updatedAt: at,
		}));
		fs.writeFileSync(path.join(learner, "competencies.json"), JSON.stringify(skills));
		fs.writeFileSync(path.join(learner, "evidence.jsonl"), skills.map((skill, i) => JSON.stringify({
			id: "proof_" + i, dedupeKey: "a03:" + i, at, sourceKind: "practice", subject: skill.subject,
			topic: skill.title, competencyIds: [skill.id], questionMode: "composition", promptSummary: "Find the " + skill.title,
			original: { outcome: i ? "solved_with_hints" : "solved", rung: i ? "R1" : "R0", missClass: null, verdict: "Correct", gradingMethod: "ai_assessment" },
			adjustments: [],
		})).join("\n") + "\n");
		const cards = path.join(dir, "core-plugin-data", "flashcards");
		fs.mkdirSync(cards, { recursive: true });
		fs.writeFileSync(path.join(dir, "plugins-state.json"), JSON.stringify({ version: 1, enabled: { flashcards: true } }));
		fs.writeFileSync(path.join(cards, "flashcards.json"), JSON.stringify({
			version: 1, decks: [{ id: "d1", name: "Physics", propositionIds: ["p1"] }],
			propositions: { p1: { id: "p1", origin: "manual", cues: [{ id: "c1" }], schedule: { due: Date.parse(at), state: 2 } } },
		}));
		await stack.ctrl.start();
		await loginBrowser(page, stack.baseUrl);
		const panel = page.getByRole("tabpanel");
		await expect(panel.getByRole("link", { name: "Review due" })).toHaveAttribute("href", "/plugins/flashcards/library?review=due");
		await page.getByRole("tab", { name: "Achievements" }).click();
		await expect(panel).toContainText("Velocity");
		await expect(panel).not.toContainText("Acceleration");
		await expect(panel).toContainText("Solved without hints");
		await expect(panel).toContainText(proofTime.toLocaleDateString("en-US", {
			month: "short", day: "numeric", year: "numeric", timeZone: "Europe/Berlin",
		}));
		await capture(page, "a03-achievements");
		await panel.getByRole("link", { name: "View progress" }).click();
		await expect(page).toHaveURL(stack.baseUrl + "/activity");
		const startCheck = async () => {
			await page.goto(stack.baseUrl + "/dashboard");
			const hero = page.locator("main .study-focus");
			await expect(hero).toContainText("Check your knowledge: Acceleration");
			await hero.getByRole("button", { name: "Start Now" }).click();
			await page.waitForURL(/\/chat\/chat_[^/]+$/);
			return page.url();
		};
		const original = await startCheck();
		expect(await startCheck()).not.toBe(original);
	} finally {
		await stack.cleanup();
	}
});

test("A03: same-day practice returns to the exact draft, next day promotes a recommendation", async ({ page }) => {
	const stack = await bootStack();
	try {
		const { cookie } = await loginApi(stack.baseUrl);
		const chat = await createChatSession(stack.baseUrl, cookie, { title: "Addition", kind: "practice" });
		await loginBrowser(page, stack.baseUrl);
		await page.goto(stack.baseUrl + "/chat/" + chat.id);
		await composerInput(page).fill("[TRIGGER_PRACTICE_DRAFT]");
		await page.getByRole("button", { name: "Send" }).click();
		const dock = page.getByTestId("practice-dock");
		const field = dock.getByTestId("practice-thinking-field").locator('[contenteditable="true"]');
		await expect(dock.getByText("Berechne 17 + 8.")).toBeVisible();
		const problem = await dock.getAttribute("data-problem");
		expect(problem).toBeTruthy();
		await field.fill("17 + 3 + 5");
		await page.getByTestId("nav-dashboard").click();
		const hero = page.locator("main .study-focus");
		const resume = page.locator('main a[href="/chat/' + chat.id + '"]');
		await expect(hero.getByRole("link")).toHaveAttribute("href", "/chat/" + chat.id);
		await expect(resume).toHaveCount(1);
		await capture(page, "a03-resume");
		await resume.click();
		await expect(dock).toHaveAttribute("data-problem", problem);
		await expect(field).toHaveText("17 + 3 + 5");
		await page.clock.setFixedTime(new Date(Date.now() + 26 * 3_600_000));
		await page.getByTestId("nav-dashboard").click();
		await expect(hero).toContainText("Up next");
		await expect(page.getByRole("tabpanel").locator('a[href="/chat/' + chat.id + '"]')).toBeVisible();
		await resume.click();
		await expect(dock).toHaveAttribute("data-problem", problem);
		// The problem is durable. R02 intentionally expires the local draft after one hour.
		await expect(field).toHaveText("");
	} finally {
		await stack.cleanup();
	}
});

test("A03: an unanswered lesson is reachable by touch even after a newer session", async ({ browser }) => {
	const stack = await bootStack();
	const context = await browser.newContext(viewportContextOptions("VP-SPLIT-2"));
	try {
		const page = await context.newPage();
		const { cookie } = await loginApi(stack.baseUrl);
		const chat = await createChatSession(stack.baseUrl, cookie, { title: "Projectile motion" });
		await loginBrowser(page, stack.baseUrl);
		await page.goto(stack.baseUrl + "/chat/" + chat.id);
		await composerInput(page).fill("[TRIGGER_MC]");
		await page.getByRole("button", { name: "Send" }).tap();
		await expect(page.getByTestId("question-dock")).toBeVisible();
		await page.getByTestId("sidebar-menu-trigger").tap();
		await page.getByTestId("nav-dashboard").tap();
		const hero = page.locator("main .study-focus");
		await expect(hero).toContainText("Unanswered question");
		await hero.getByRole("link").tap();
		await expect(page).toHaveURL(stack.baseUrl + "/chat/" + chat.id);
		await expect(page.getByRole("radio").first()).toBeVisible();
		const newer = await createChatSession(stack.baseUrl, cookie, { title: "New lesson" });
		await expect.poll(async () => {
			const response = await fetch(stack.baseUrl + "/api/dashboard", { headers: { Cookie: cookie } });
			return (await response.json()).recentSessions[0]?.id;
		}).toBe(newer.id);
		await page.goBack();
		await expect(page).toHaveURL(stack.baseUrl + "/dashboard");
		await expect(page.getByRole("tabpanel").locator('a[href="/chat/' + newer.id + '"]')).toBeVisible();
		await expect(hero).toContainText("Up next");
		await page.getByRole("tabpanel").locator('a[href="/chat/' + chat.id + '"]').tap();
		await expect(page.getByRole("radio").first()).toBeVisible();
	} finally {
		await context.close();
		await stack.cleanup();
	}
});

test("A03: Today adapts to available space and keeps alternatives and goals accessible", async ({ page }) => {
	const stack = await bootStack();
	try {
		const { cookie } = await loginApi(stack.baseUrl);
		const res = await fetch(stack.baseUrl + "/api/goals", {
			method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" },
			body: JSON.stringify({ kind: "exam", title: "Analysis", subject: "Mathematik",
				examDate: new Date(Date.now() + 864_000_000).toISOString().slice(0, 10),
				topics: ["Differentialrechnung", "Grenzwerte und Stetigkeit"] }),
		});
		expect(res.status).toBe(201);
		const { goal } = await res.json();
		const other = await fetch(stack.baseUrl + "/api/goals", {
			method: "POST", headers: { Cookie: cookie, "Content-Type": "application/json" },
			body: JSON.stringify({ kind: "learning_goal", title: "Mechanics", subject: "Physics", topics: ["Momentum"] }),
		});
		expect(other.status).toBe(201);
		await loginBrowser(page, stack.baseUrl);
		const main = page.locator(".study-today > main");
		const tab = name => main.getByRole("tab", { name, exact: true });
		const hero = main.locator(".study-focus");
		const goalLink = main.locator('a[href="/exams/' + goal.id + '"]');
		await expect(tab("Continue")).toHaveAttribute("aria-selected", "true");
		await expect(main.getByText("Recent Activity")).toHaveCount(0);
		expect((await goalLink.boundingBox()).x).toBeGreaterThan((await hero.boundingBox()).x + (await hero.boundingBox()).width);
		await tab("Continue").press("ArrowRight");
		await expect(tab("Suggestions")).toBeFocused();
		await expect(main.getByRole("tabpanel")).toContainText("min");
		await capture(page, "a03-day");
		const underline = button => button.evaluate(el => getComputedStyle(el).borderBottomColor);
		expect(await underline(tab("Suggestions"))).not.toBe(await underline(tab("Continue")));
		await tab("Suggestions").press("ArrowRight");
		await expect(tab("Achievements")).toHaveAttribute("aria-selected", "true");
		await expect(main.getByRole("tabpanel").locator('a[href="/activity"]')).toBeVisible();
		await tab("Achievements").press("Home");
		await expect(tab("Continue")).toBeFocused();
		for (const width of [820, 507, 375, 320]) {
			await page.setViewportSize({ width, height: 900 });
			await tab("Suggestions").click();
			expect(await main.evaluate(el => el.scrollWidth - el.clientWidth), String(width)).toBeLessThanOrEqual(1);
			await expect(goalLink).toBeVisible();
			if (width === 507 || width === 820 || width === 320) await capture(page, "a03-" + width);
			const heading = page.getByRole("heading", { name: "Today", exact: true });
			expect(await heading.evaluate(el => el.scrollWidth - el.clientWidth), "Today at " + width).toBeLessThanOrEqual(1);
			for (const name of ["Learn", "Practice"]) {
				const link = page.getByRole("navigation", { name: "Free study" }).getByRole("link", { name, exact: true });
				expect((await link.boundingBox()).width).toBeGreaterThanOrEqual(44);
			}
		}
		await hero.getByRole("button", { name: "Start Now" }).click();
		await page.waitForURL(/\/chat\/[^/]+$/);
		const lesson = page.url();
		await page.goto(stack.baseUrl + "/");
		await hero.getByRole("button", { name: "Continue Learning" }).click();
		await expect(page).toHaveURL(lesson);
	} finally {
		await stack.cleanup();
	}
});
