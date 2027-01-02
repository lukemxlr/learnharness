import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, expect } from "@playwright/test";
import { loginBrowser, prepareStack } from "../helpers/e2e-session.mjs";

function recentDateKey(daysAgo = 2) {
	const d = new Date();
	d.setDate(d.getDate() - daysAgo);
	const y = d.getFullYear();
	const m = String(d.getMonth() + 1).padStart(2, "0");
	const dd = String(d.getDate()).padStart(2, "0");
	return `${y}-${m}-${dd}`;
}

test("E10: live preview matches 5 export formats, privacy excluded by default, scheduled local delivery writes once without duplicates, missing folder reports error", async ({ page }) => {
	const stack = await prepareStack({ seedProfile: false });
	const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-e10-e2e-out-"));
	const missingDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-e10-e2e-missing-"));
	try {
		await stack.ctrl.start();
		await loginBrowser(page, stack.baseUrl);

		const d1 = recentDateKey(3);
		const d2 = recentDateKey(2);

		// Seed study time, personal profile note, and private journal entry
		expect(
			(
				await page.request.post(stack.baseUrl + "/api/daily-goal", {
					data: { action: "addExternal", date: d1, minutes: 60, subject: "Physics", activity: "Mechanics" },
				})
			).ok(),
		).toBeTruthy();
		expect(
			(
				await page.request.post(stack.baseUrl + "/api/daily-goal", {
					data: { action: "addExternal", date: d2, minutes: 45, subject: "Mathematics", activity: "Calculus" },
				})
			).ok(),
		).toBeTruthy();

		const { profile: curProfile } = await (await page.request.get(stack.baseUrl + "/api/learner/profile")).json();
		expect(
			(
				await page.request.put(stack.baseUrl + "/api/learner/profile", {
					data: {
						...curProfile,
						preferences: { ...curProfile.preferences, freeformNotes: "SECRET_PROFILE_E2E_999" },
					},
				})
			).ok(),
		).toBeTruthy();

		expect(
			(
				await page.request.post(stack.baseUrl + "/api/progress/journal", {
					data: {
						action: "save_entry",
						entry: {
							date: d2,
							title: "Private note",
							body: "SECRET_JOURNAL_E2E_888",
							attachments: [],
						},
					},
				})
			).ok(),
		).toBeTruthy();

		// Open /progress and navigate to Reports tab
		await page.goto(stack.baseUrl + "/progress");
		await page.getByRole("link", { name: "Reports" }).click();
		await expect(page).toHaveURL(/\/progress\/reports$/);

		// Verify live preview totals and default privacy exclusion
		await expect(page.getByTestId("preview-total-minutes")).toHaveText("105");
		await expect(page.getByTestId("preview-active-days")).toHaveText("2");
		await expect(page.getByLabel("Report preview")).toContainText("Physics");
		await expect(page.getByLabel("Report preview")).toContainText("Mathematics");
		await expect(page.getByLabel("Report preview")).not.toContainText("SECRET_PROFILE_E2E_999");
		await expect(page.getByLabel("Report preview")).not.toContainText("SECRET_JOURNAL_E2E_888");

		// Finding 5: Toggling private journal without updating preview disables exports and warns user
		const privateJournalBox = page.getByLabel("Include private journal entries");
		await privateJournalBox.click();
		await expect(privateJournalBox).toBeChecked();
		await expect(page.getByTestId("preview-stale-notice")).toBeVisible();
		await expect(page.getByRole("button", { name: "JSON" })).toBeDisabled();
		await privateJournalBox.click();
		await expect(privateJournalBox).not.toBeChecked();
		await expect(page.getByRole("button", { name: "JSON" })).toBeEnabled();

		// Verify all 5 export formats via real /api/progress/reports POST export
		const exportConfig = {
			periodPreset: "month",
			subjects: [],
			goalIds: [],
			sections: ["study_time", "statistics", "milestones", "competencies", "exams", "errors", "reviews"],
			includePersonalProfile: false,
			includePrivateJournal: false,
			includePrivateJournalAttachments: false,
		};
		for (const fmt of ["json", "markdown", "csv", "xlsx", "pdf"]) {
			const res = await page.request.post(stack.baseUrl + "/api/progress/reports", {
				data: { action: "export", config: { ...exportConfig, format: fmt } },
			});
			expect(res.ok()).toBeTruthy();
			const buf = await res.body();
			if (fmt === "pdf") {
				expect(buf.subarray(0, 5).toString("ascii")).toBe("%PDF-");
			} else if (fmt === "xlsx") {
				expect(buf.subarray(0, 2).toString("ascii")).toBe("PK");
			} else {
				const txt = buf.toString("utf8");
				expect(txt).toContain("105");
				expect(txt).not.toContain("SECRET_PROFILE_E2E_999");
				expect(txt).not.toContain("SECRET_JOURNAL_E2E_888");
			}
		}

		// Save a template in the UI
		await page.getByLabel("Save configuration as template").fill("Half-year summary");
		await page.getByRole("button", { name: "Save template" }).click();
		await expect(page.getByLabel("Saved templates")).toContainText("Half-year summary");

		// Create a half-yearly schedule targeting outDir and run twice (no duplicate!)
		await page.getByLabel("Local destination folder (outside profile)").fill(outDir);
		await page.getByRole("button", { name: "Add schedule" }).click();
		await expect(page.getByLabel("Scheduled local delivery")).toContainText(outDir);

		await page.getByRole("button", { name: "Run due schedules now" }).click();
		await expect(page.getByRole("status")).toContainText(/Wrote 1 scheduled report/i);
		expect(fs.readdirSync(outDir).length).toBe(1);

		await page.getByRole("button", { name: "Run due schedules now" }).click();
		await expect(page.getByRole("status")).toContainText(/no duplicates/i);
		expect(fs.readdirSync(outDir).length).toBe(1);

		// Add a second schedule targeting missingDir, then delete missingDir and confirm error
		await page.getByLabel("Local destination folder (outside profile)").fill(missingDir);
		await page.getByRole("button", { name: "Add schedule" }).click();
		await expect(page.getByLabel("Scheduled local delivery")).toContainText(missingDir);
		fs.rmSync(missingDir, { recursive: true, force: true });

		await page.getByRole("button", { name: "Run due schedules now" }).click();
		await expect(page.locator("main").getByRole("alert")).toContainText(/folder|exist|unavailable/i);
	} finally {
		await stack.ctrl.stop().catch(() => {});
		stack.cleanup?.();
		fs.rmSync(outDir, { recursive: true, force: true });
		fs.rmSync(missingDir, { recursive: true, force: true });
	}
});
