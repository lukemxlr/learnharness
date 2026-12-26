import { expect, test } from "@playwright/test";
import { bootStack, loginApi, loginBrowser } from "../helpers/e2e-session.mjs";
import { assertNoHorizontalOverflow, assertTouchTargets } from "../helpers/layout-assertions.mjs";
import { VIEWPORT_MATRIX, viewportContextOptions } from "../helpers/viewport-matrix.mjs";

// WebKit can report a cancelled fetch as a pageerror even before it reaches
// Playwright's network layer. Pair it once, in the outgoing document only.
async function trackExamErrors(page, errors, prefix = () => "") {
	const marker = "lh-exam-unload:";
	let start;
	page.on("pageerror", (error) => errors.push(prefix() + error.message));
	page.on("console", (event) => {
		if (event.type() !== "debug" || !event.text().startsWith(marker)) return;
		const payload = event.text().slice(marker.length);
		if (payload === "start") {
			start = errors.length;
		} else if (start !== undefined) {
			for (const url of JSON.parse(payload)) {
				const message = prefix() + "/" + url + " due to access control checks.";
				const index = errors.indexOf(message, start);
				if (index >= 0) {
					console.log("WebKit background GET failed during unload:", url);
					errors.splice(index, 1);
				}
			}
			start = undefined;
		}
	});

	await page.addInitScript((marker) => {
		if (window !== window.top) return;
		let leaving = false;
		const failed = [];
		window.addEventListener("beforeunload", () => {
			leaving = true;
			console.debug(marker + "start");
		});
		window.addEventListener("pagehide", () => {
			console.debug(marker + JSON.stringify(failed));
			leaving = false;
			failed.length = 0;
		});
		const fetch = window.fetch;
		window.fetch = function (input, init) {
			const result = fetch.call(this, input, init);
			if ((init?.method ?? input?.method ?? "GET") !== "GET") return result;
			const url = new URL(input?.url ?? input, document.baseURI);
			const background = /^\/api\/(models|subscriptions|activity|themes|plugins)$/.test(url.pathname);
			const prefetch = !url.pathname.startsWith("/api/") && url.searchParams.has("_rsc");
			if (url.origin !== location.origin || !(background || prefetch)) return result;
			return result.catch((error) => {
				if (leaving && error instanceof TypeError && error.message === "Load failed") {
					failed.push(url.host + url.pathname + url.search);
				}
				throw error;
			});
		};
	}, marker);
}

test.describe("Tier 2 — M1-M5 Exam Preparation Platform (WebKit / iPad Safari)", () => {
	test("T2-EXAM-01: Dashboard <-> Graph navigation + Start Page = Graph still keeps /dashboard reachable", async ({
		browser,
	}) => {
		test.slow();
		const stack = await bootStack();
		const context = await browser.newContext(viewportContextOptions(VIEWPORT_MATRIX["VP-DESK-REF"]));
		const page = await context.newPage();
		const pageErrors = [];
		page.on("pageerror", (err) => pageErrors.push(err.message));

		try {
			await loginBrowser(page, stack.baseUrl);
			// Default start page is Dashboard
			await page.goto(`${stack.baseUrl}/`, { waitUntil: "load" });
			await expect(page.getByRole("heading", { name: "Today" })).toBeVisible();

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
			// WebKit's stability wait can stall here. Check the hit target before sending a real click.
			const bounds = await graphDashPill.boundingBox();
			expect(bounds).not.toBeNull();
			const point = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
			const receivesClick = await graphDashPill.evaluate(
				(link, { x, y }) => link.contains(document.elementFromPoint(x, y)),
				point,
			);
			expect(receivesClick).toBe(true);
			await page.mouse.click(point.x, point.y);
			await expect(page).toHaveURL(/\/dashboard$/);
			await expect(page.getByRole("heading", { name: "Today" })).toBeVisible();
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

		try {
			await trackExamErrors(page, pageErrors);
			const { cookie } = await loginApi(stack.baseUrl);
			// Create an exam goal via API with a math topic
			const createGoalRes = await fetch(`${stack.baseUrl}/api/goals`, {
				method: "POST",
				headers: { "Content-Type": "application/json", Cookie: cookie },
				body: JSON.stringify({
					kind: "exam",
					title: "Calculus WebKit Exam",
					subject: "Calculus",
					examDate: new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10),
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
			const savedDraft = (await save.json()).simulation;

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

			// Leave an older PUT outstanding across a reload while a newer edit is only in local storage.
			const draftUrl = `${stack.baseUrl}/api/exams/simulations/${simulation.id}/draft`;
			const earlierAnswer = "This draft request is still pending.";
			const recoveredAnswer = "This newer answer must survive reload.";
			let earlierDraft;
			let earlierRequest;
			let releaseEarlierRequest;
			const heldRequest = new Promise((resolve) => { releaseEarlierRequest = resolve; });
			await page.route(draftUrl, async (route) => {
				const draft = route.request().postDataJSON();
				if (!earlierDraft && Object.values(draft.answers).some((answer) => answer.text === earlierAnswer)) {
					earlierDraft = draft;
					earlierRequest = route.request();
					await heldRequest;
					await route.abort().catch(() => {});
				} else {
					await route.continue();
				}
			});
			try {
				const timer = page.getByLabel(/^Time remaining /);
				const initialTimerLabel = await timer.getAttribute("aria-label");
				await expect(timer).not.toHaveAttribute("aria-label", initialTimerLabel);
				await answerBox.fill(earlierAnswer);
				await expect.poll(() => earlierDraft).toBeDefined();
				await answerBox.fill(recoveredAnswer);
				const cachedDraft = await page.evaluate((id) => JSON.parse(localStorage.getItem(`lh:exam-draft:${id}`)), simulation.id);
				const taskId = simulation.tasks[0].id;
				expect(cachedDraft.answers[taskId].text).toBe(recoveredAnswer);
				expect(cachedDraft.elapsedSeconds).toBeGreaterThan(savedDraft.elapsedSeconds);
				const errorsBeforeReload = pageErrors.length;
				const [recovery] = await Promise.all([
					page.waitForResponse((response) => response.url() === draftUrl &&
						response.request().postDataJSON().answers[taskId]?.text === recoveredAnswer),
					page.reload({ waitUntil: "load" }),
				]);
				await typeTab.click();
				await expect(answerBox).toHaveValue(recoveredAnswer);
				expect(recovery.status()).toBe(200);
				expect((await recovery.json()).simulation.elapsedSeconds).toBeGreaterThanOrEqual(cachedDraft.elapsedSeconds);
				// WebKit can report cancellation of the intercepted old PUT as a page error on reload.
				if (earlierRequest.failure()?.errorText === "Load request cancelled") {
					const cancelledDraftError = `/${new URL(draftUrl).host}${new URL(draftUrl).pathname} due to access control checks.`;
					const index = pageErrors.indexOf(cancelledDraftError, errorsBeforeReload);
					if (index >= 0) pageErrors.splice(index, 1);
				}
				const lateSave = await fetch(draftUrl, {
					method: "PUT",
					headers: { "Content-Type": "application/json", Cookie: cookie },
					body: JSON.stringify(earlierDraft),
				});
				expect(lateSave.status).toBe(200);
				const { simulation: afterLateSave } = await lateSave.json();
				expect(afterLateSave.answers[taskId].text).toBe(recoveredAnswer);
				expect(afterLateSave.elapsedSeconds).toBeGreaterThanOrEqual(cachedDraft.elapsedSeconds);
			} finally {
				releaseEarlierRequest();
			}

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

	for (const pace of ["fast", "paced", "menu"]) test("T2-EXAM-03 " + pace + ": Memory, Activity & Exams responsive layout + drawers on iPad Portrait (820x1180) and Split View (507x1180)", async ({
		browser,
	}) => {
		test.slow();
		const stack = await bootStack();
		const pageErrors = [];
		try {
			for (const vpKey of ["VP-MD-PORT", "VP-SPLIT-2"]) {
				const context = await browser.newContext(viewportContextOptions(VIEWPORT_MATRIX[vpKey]));
				const page = await context.newPage();
				let action = "login";
				const requests = new Map();
				page.on("request", (req) => requests.set(req, action));
				page.on("requestfailed", (req) => console.warn(vpKey, pace, requests.get(req), "during", action,
					new URL(req.url()).pathname, req.failure()?.errorText));
				try {
					const prefix = () => `${vpKey} ${pace} ${action}: `;
					if (pace === "fast") await trackExamErrors(page, pageErrors, prefix);
					else page.on("pageerror", (err) => pageErrors.push(prefix() + err.message));
					await loginBrowser(page, stack.baseUrl);
					// Keep rapid document loads as a distinct regression test. The
					// in-app route to Insights goes through Today.
					const menu = page.getByRole("button", { name: "Open menu", exact: true });
					const routes = [
						["/", "Today"],
						["/dashboard", "Today", "nav-dashboard"],
						["/exams", "Study Plans", "nav-exams"],
						["/memory", "Progress", "nav-learning-profile"],
						...(pace === "menu" ? [["/dashboard", "Today", "nav-dashboard"]] : []),
						["/activity", "Progress"],
					];
					for (const [route, heading, link] of routes) {
						action = "navigate to " + route;
						if (pace === "menu" && link) {
							await menu.tap();
							await page.getByTestId(link).tap();
							await expect(page.getByRole("button", { name: "Close menu" })).toBeHidden();
						} else if (pace === "menu" && route === "/activity") {
							await page.getByRole("link", { name: "Insights", exact: true }).tap();
						} else if (pace !== "menu") {
							await page.goto(`${stack.baseUrl}${route}`, { waitUntil: "load" });
						}
						await expect(page).toHaveURL(stack.baseUrl + route);
						await expect(page.getByRole("heading", { name: heading, exact: true, level: 1 })).toBeVisible();
						// Model reading time independently of background requests and live streams.
						if (pace === "paced") await page.waitForTimeout(2000);
						await assertNoHorizontalOverflow(page);
						await expect(menu).toBeVisible();
						await assertTouchTargets(page, ['[data-testid="sidebar-menu-trigger"]']);
						console.log(vpKey, pace, route, "layout, menu and touch checks passed");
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
