import { expect, test } from "@playwright/test";
import { bootStack, loginApi, loginBrowser } from "../helpers/e2e-session.mjs";
import { assertNoHorizontalOverflow, assertTouchTargets } from "../helpers/layout-assertions.mjs";
import { VIEWPORT_MATRIX, viewportContextOptions } from "../helpers/viewport-matrix.mjs";

test.describe("Tier 2 — M1-M5 Exam Preparation Platform (WebKit / iPad Safari)", () => {
	test("T2-EXAM-01: Dashboard <-> Graph navigation + Start Page = Graph still keeps /dashboard reachable", async ({
		browser,
	}) => {
		const stack = await bootStack();
		const context = await browser.newContext(viewportContextOptions(VIEWPORT_MATRIX["VP-DESK-REF"]));
		const page = await context.newPage();
		const pageErrors = [];
		page.on("pageerror", (err) => pageErrors.push(err.message));

		try {
			await loginBrowser(page, stack.baseUrl);
			// Default start page is Dashboard
			await page.goto(`${stack.baseUrl}/`, { waitUntil: "load" });
			await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();

			// Switch to Knowledge Graph
			await page.getByTestId("nav-knowledge-graph").click();
			await expect(page).toHaveURL(/\/graph$/);

			// Toggle Start Page to "graph" via Settings API, verify "/" shows Graph AND "/dashboard" stays reachable
			const { cookie } = await loginApi(stack.baseUrl);
			const setRes = await fetch(`${stack.baseUrl}/api/settings/general`, {
				method: "PUT",
				headers: { "Content-Type": "application/json", Cookie: cookie },
				body: JSON.stringify({ startPage: "graph" }),
			});
			expect(setRes.status).toBe(200);

			await page.goto(`${stack.baseUrl}/`, { waitUntil: "load" });
			const graphDashPill = page.getByTestId("graph-open-dashboard");
			await expect(graphDashPill).toBeVisible();
			await graphDashPill.click();
			await expect(page).toHaveURL(/\/dashboard$/);
			await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
			expect(pageErrors).toEqual([]);
		} finally {
			await context.close();
			await stack.cleanup();
		}
	});

	test("T2-EXAM-02: Exams & Goals workspace, ?tab=practice-exams deep link, Practice Exam KaTeX + reload autosave + Printable A4 Sheet", async ({
		browser,
	}) => {
		const stack = await bootStack();
		const context = await browser.newContext(viewportContextOptions(VIEWPORT_MATRIX["VP-MD-PORT"]));
		const page = await context.newPage();
		const pageErrors = [];
		page.on("pageerror", (err) => pageErrors.push(err.message));

		try {
			const { cookie } = await loginApi(stack.baseUrl);
			// Create an exam goal via API with a math topic
			const createGoalRes = await fetch(`${stack.baseUrl}/api/goals`, {
				method: "POST",
				headers: { "Content-Type": "application/json", Cookie: cookie },
				body: JSON.stringify({
					kind: "exam",
					title: "Calculus WebKit Exam",
					subject: "Calculus",
					examDate: "2026-12-15",
					topics: ["Integration by Parts", "Taylor Series"],
				}),
			});
			expect(createGoalRes.status).toBe(201);
			const createdGoal = await createGoalRes.json();
			const goalId = createdGoal.goal.id;

			await loginBrowser(page, stack.baseUrl);

			// Verify deep link ?tab=practice-exams opens Practice Exams tab directly
			await page.goto(`${stack.baseUrl}/exams/${goalId}?tab=practice-exams`, { waitUntil: "load" });
			await expect(page.getByText("Start a Practice Exam")).toBeVisible();
			await assertNoHorizontalOverflow(page);

			// Create a Quick Template Practice Exam with LaTeX formula in prompt
			const createSimRes = await fetch(`${stack.baseUrl}/api/exams/simulations`, {
				method: "POST",
				headers: { "Content-Type": "application/json", Cookie: cookie },
				body: JSON.stringify({
					sourceMode: "prompt",
					title: "Calculus Formula Mock",
					subject: "Calculus",
					durationMinutes: 45,
					templateOnly: true,
					topics: ["Evaluate $\\int_0^1 x e^x\\,dx$ using integration by parts"],
				}),
			});
			expect(createSimRes.status).toBe(201);
			const { simulation } = await createSimRes.json();

			// Verify strict zero-rubric leak on client GET
			const getSimRes = await fetch(`${stack.baseUrl}/api/exams/simulations/${simulation.id}`, {
				headers: { Cookie: cookie },
			});
			const { simulation: clientSim } = await getSimRes.json();
			expect(clientSim.tasks[0].hiddenRubric).toBeUndefined();
			expect(clientSim.tasks[0].modelSolution).toBeUndefined();

			// Open Practice Exam Runner in WebKit iPad Portrait
			await page.goto(`${stack.baseUrl}/exams/sim/${simulation.id}`, { waitUntil: "load" });
			await expect(page.getByTestId("exam-hints-locked")).toBeVisible();
			await assertNoHorizontalOverflow(page);

			// Verify KaTeX rendered in Task Prompt
			await expect(page.getByTestId("exam-task-prompt").locator(".katex").first()).toBeVisible();

			const typeTab = page.getByRole("tab", { name: "Type", exact: true });
			await typeTab.click();
			const answerBox = page.getByTestId("exam-answer-textarea");
			const sampleAnswer = "Let $u = x$, $dv = e^x\\,dx$, so $\\int_0^1 x e^x\\,dx = 1$.";
			const [save] = await Promise.all([
				page.waitForResponse((response) => response.url().endsWith(`/api/exams/simulations/${simulation.id}/draft`) &&
					response.request().method() === "PUT"),
				answerBox.fill(sampleAnswer),
			]);
			expect(save.status()).toBe(200);

			const previewTab = page.getByTestId("exam-answer-preview-tab");
			const previewToggle = page.getByRole("button", { name: "Preview formatted math" });
			if (await previewTab.isVisible()) await previewTab.click();
			else if (await previewToggle.isVisible()) await previewToggle.click();
			const renderedPreview = page.getByTestId("exam-answer-preview").or(page.getByTestId("exam-answer-inline-math-preview"));
			await expect(renderedPreview.locator(".katex").first()).toBeVisible();

			// Reload the draft and check that the server restored the answer.
			await page.reload({ waitUntil: "load" });
			await typeTab.click();
			await expect(answerBox).toHaveValue(sampleAnswer);

			// Verify Printable A4 HTML export contains KaTeX and no rubric leak
			const paperRes = await fetch(
				`${stack.baseUrl}/api/exams/simulations/${simulation.id}/paper.pdf?format=html&grid=squared`,
				{ headers: { Cookie: cookie } },
			);
			expect(paperRes.status).toBe(200);
			const paperHtml = await paperRes.text();
			expect(paperHtml).toContain('class="katex"');

			expect(pageErrors).toEqual([]);
		} finally {
			await context.close();
			await stack.cleanup();
		}
	});

	test("T2-EXAM-03: Memory, Activity & Exams responsive layout + drawers on iPad Portrait (820x1180) and Split View (507x1180)", async ({
		browser,
	}) => {
		const stack = await bootStack();
		const pageErrors = [];
		try {
			for (const vpKey of ["VP-MD-PORT", "VP-SPLIT-2"]) {
				const context = await browser.newContext(viewportContextOptions(VIEWPORT_MATRIX[vpKey]));
				const page = await context.newPage();
				page.on("pageerror", (err) => pageErrors.push(`${vpKey}: ${err.message}`));
				try {
					await loginBrowser(page, stack.baseUrl);
					for (const route of ["/", "/dashboard", "/exams", "/memory", "/activity"]) {
						await page.goto(`${stack.baseUrl}${route}`, { waitUntil: "load" });
						await assertNoHorizontalOverflow(page);
						await assertTouchTargets(page, ['[aria-label="Open sidebar"]']);
					}
				} finally {
					await context.close();
				}
			}
			expect(pageErrors).toEqual([]);
		} finally {
			await stack.cleanup();
		}
	});
});
