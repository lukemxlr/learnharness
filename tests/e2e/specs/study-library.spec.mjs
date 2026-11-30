import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "@playwright/test";
import { ServerController } from "../harness/server-controller.mjs";
import { exerciseStudyLibrary } from "../helpers/study-library-flow.mjs";

test("Study Library uploads, keeps references, and restores materials", async ({ page }) => {
	const bootBudget = Number(process.env.LH_TEST_BOOT_TIMEOUT_MS);
	test.setTimeout(90_000 + (Number.isFinite(bootBudget) && bootBudget > 0 ? bootBudget : 30_000));
	const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "lh-library-browser-"));
	const server = new ServerController({ rootDir });
	try {
		const { baseUrl } = await server.start({ requireAuth: false });
		await exerciseStudyLibrary(page, baseUrl);
	} finally {
		await server.cleanup();
	}
});
