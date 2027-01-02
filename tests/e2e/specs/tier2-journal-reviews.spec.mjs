import { test, expect } from "@playwright/test";
import { loginBrowser, prepareStack } from "../helpers/e2e-session.mjs";

function previousWeekDate(offsetFromMonday = 1) {
	const d = new Date();
	const day = (d.getDay() + 6) % 7; // Mon=0..Sun=6
	d.setDate(d.getDate() - day - 7 + offsetFromMonday);
	const y = d.getFullYear();
	const m = String(d.getMonth() + 1).padStart(2, "0");
	const dd = String(d.getDate()).padStart(2, "0");
	return `${y}-${m}-${dd}`;
}

// Minimal 1x1 PNG buffer
const TINY_PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=",
	"base64",
);

test("E09: automatic review appears once on Today, journal works without AI, and attachments stay private when text is shared", async ({ page }) => {
	const stack = await prepareStack({ seedProfile: false });
	try {
		await stack.ctrl.start();
		await loginBrowser(page, stack.baseUrl);

		const reviewDate = previousWeekDate(2);
		const logRes = await page.request.post(stack.baseUrl + "/api/daily-goal", {
			data: { action: "addExternal", date: reviewDate, minutes: 45, subject: "Physics", activity: "Worked examples" },
		});
		expect(logRes.ok()).toBeTruthy();

		// 1. Today shows subtle review notice
		await page.goto(stack.baseUrl + "/dashboard");
		const notice = page.getByTestId("today-review-notice");
		await expect(notice).toBeVisible();
		await page.getByTestId("today-review-open").click();

		// 2. Opens /progress/journal showing the unread review and automatically marks it read
		await expect(page.getByTestId("selected-period-review")).toBeVisible();
		await expect(page.getByTestId("selected-period-review")).toContainText("45 min");

		// If both a monthly and weekly review were generated for the same date, read any remaining unread review too
		const initialOverview = await (await page.request.get(stack.baseUrl + "/api/progress/journal")).json();
		for (const rev of initialOverview.reviews) {
			await page.getByTestId("review-period-select").selectOption(rev.id);
		}
		await expect(async () => {
			const data = await (await page.request.get(stack.baseUrl + "/api/progress/journal")).json();
			expect(data.unreadNoticeReview).toBeNull();
		}).toPass({ timeout: 10000 });

		// Returning to Today confirms notice disappeared after reading
		await page.goto(stack.baseUrl + "/dashboard");
		await expect(page.getByTestId("today-review-notice")).toHaveCount(0);

		// 3. Create private journal entry with image + handwriting sketch (works with AI disabled)
		await page.goto(stack.baseUrl + "/progress/journal");
		await expect(async () => {
			if (!(await page.getByTestId("journal-entry-editor").isVisible())) {
				await page.getByTestId("journal-new-entry-btn").click();
			}
			await expect(page.getByTestId("journal-entry-editor")).toBeVisible({ timeout: 500 });
		}).toPass({ timeout: 10000 });

		await page.getByTestId("journal-date-input").fill(reviewDate);
		await page.getByTestId("journal-title-input").fill("Kinematics notes");
		await page.getByTestId("journal-body-input").fill("Vector projection insight finally clicked.");

		// Upload a private image
		await page.getByTestId("journal-image-upload").setInputFiles({
			name: "SECRET_PRIVATE_SCAN.png",
			mimeType: "image/png",
			buffer: TINY_PNG,
		});
		await expect(page.getByTestId("journal-entry-editor")).toContainText("SECRET_PRIVATE_SCAN.png");

		// Draw and attach a private handwritten note
		await page.getByTestId("journal-handwriting-toggle").click();
		const canvas = page.getByTestId("journal-handwriting-canvas");
		await expect(canvas).toBeVisible();
		const box = await canvas.boundingBox();
		expect(box).toBeTruthy();
		await page.mouse.move(box.x + 20, box.y + 20);
		await page.mouse.down();
		await page.mouse.move(box.x + 120, box.y + 60);
		await page.mouse.up();
		await page.getByTestId("journal-handwriting-save").click();
		await expect(page.getByTestId("journal-entry-editor")).toContainText("handwriting-note-");

		await page.getByTestId("journal-save-btn").click();
		await expect(page.getByTestId("learning-journal-panel")).toContainText("Vector projection insight finally clicked.");

		// Verify saved attachments are directly openable & previewable for the owner
		const openLinks = page.locator('[data-testid^="open-journal-att-"]');
		await expect(openLinks).toHaveCount(2);
		const firstHref = await openLinks.first().getAttribute("href");
		expect(firstHref).toMatch(/^\/api\/attachments\/[a-f0-9]{64}$/);
		const attFetch = await page.request.get(stack.baseUrl + firstHref);
		expect(attFetch.ok()).toBeTruthy();

		// 4. Share text for reviews ONLY (leaving attachments private!)
		const shareReviewsCheckbox = page.locator('[data-testid^="share-reviews-"]').first();
		await shareReviewsCheckbox.click();
		await expect(shareReviewsCheckbox).toBeChecked();
		await expect(page.getByTestId("journal-reviews-page")).toContainText("attachments remain private");

		// 5. Switch to Reviews tab: shared text appears, private image NEVER appears!
		await page.getByTestId("tab-period-reviews").click();
		const reflections = page.getByTestId("review-shared-reflections");
		await expect(reflections).toContainText("Vector projection insight finally clicked.");
		await expect(reflections).not.toContainText("SECRET_PRIVATE_SCAN.png");

		// 6. Default export includes shared text and NEVER leaks private attachment
		const mdRes = await page.request.get(stack.baseUrl + "/api/progress/journal?format=markdown");
		expect(mdRes.ok()).toBeTruthy();
		const mdText = await mdRes.text();
		expect(mdText).toContain("Vector projection insight finally clicked.");
		expect(mdText).not.toContain("SECRET_PRIVATE_SCAN.png");
	} finally {
		await stack.cleanup();
	}
});
