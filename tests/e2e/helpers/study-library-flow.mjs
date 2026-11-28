import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
// ZIP containing lesson.md with the text "Archived lesson".
const lessonZip = Buffer.from("UEsDBBQAAAAIAD2fel34oyUmEQAAAA8AAAAJAAAAbGVzc29uLm1kcyxKzsgsS01RyEktLs7PAwBQSwECFAAUAAAACAA9n3pd+KMlJhEAAAAPAAAACQAAAAAAAAAAAAAAAAAAAAAAbGVzc29uLm1kUEsFBgAAAAABAAEANwAAADgAAAAAAA==", "base64");

/** Run against an isolated LearnHarness profile. Shared by desktop and WebKit. */
export async function exerciseStudyLibrary(page, origin) {
	const suffix = randomUUID().slice(0, 8);
	const course = `Course ${suffix}`;
	const renamed = `Seminar ${suffix}`;
	const filename = `Notes-${suffix}.md`;
	const material = `Study Library flow ${suffix}`;
	const json = { "Content-Type": "application/json" };
	const headed = { ...json, Origin: origin };
	const readLibrary = async () => {
		const response = await page.request.get(`${origin}/api/library`);
		assert.equal(response.status(), 200);
		return (await response.json()).entries;
	};

	await page.goto(`${origin}/library`, { waitUntil: "domcontentloaded" });
	await page.getByRole("heading", { name: "Study Library" }).waitFor();
	await page.getByRole("button", { name: "New folder" }).click();
	await page.getByRole("dialog", { name: "New folder" }).getByLabel("Name").fill(course);
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await page.getByRole("button", { name: course, exact: true }).click();
	const [filesPicker] = await Promise.all([
		page.waitForEvent("filechooser"),
		page.getByRole("button", { name: "Upload files", exact: true }).click(),
	]);
	await filesPicker.setFiles({
		name: filename,
		mimeType: "text/markdown",
		buffer: Buffer.from(material),
	});
	await page.getByRole("link", { name: filename }).waitFor();
	assert.match(await page.getByText("Added 1 files").textContent(), /Added 1 files/);
	const entries = await readLibrary();
	const folderId = entries.find((entry) => entry.name === course)?.id;
	const fileId = entries.find((entry) => entry.name === filename)?.id;
	assert.ok(folderId && fileId);
	assert.equal(await (await page.request.get(`${origin}/api/library/${fileId}/content`)).text(), material);
	const preview = await page.request.get(new URL(
		await page.getByRole("link", { name: filename }).getAttribute("href"), origin,
	).href);
	assert.equal(preview.status(), 200);
	assert.match(await preview.text(), new RegExp(material));
	await page.getByRole("button", { name: `Actions for ${filename}` }).click();
	const download = await page.request.get(new URL(
		await page.getByRole("link", { name: "Download", exact: true }).getAttribute("href"), origin,
	).href);
	assert.equal(download.status(), 200);
	assert.match(download.headers()["content-disposition"], /^attachment/);
	assert.equal(await download.text(), material);
	await page.keyboard.press("Escape");
	await page.getByRole("dialog").waitFor({ state: "hidden" });


	await page.getByRole("button", { name: `Actions for ${filename}` }).click();
	await page.getByRole("button", { name: "Move to folder…" }).click();
	await page.getByLabel("Destination folder").selectOption("");
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await page.getByRole("dialog").waitFor({ state: "hidden" });
	await page.getByRole("navigation", { name: "Library folders" }).getByRole("button", { name: "Library", exact: true }).click();
	await page.getByRole("button", { name: `Actions for ${course}` }).click();
	await page.getByRole("button", { name: "Rename", exact: true }).click();
	await page.getByLabel("Name", { exact: true }).fill(renamed);
	await page.getByRole("button", { name: "Save", exact: true }).click();
	await page.getByRole("button", { name: renamed, exact: true }).waitFor();
	const changed = await readLibrary();
	assert.equal(changed.find((entry) => entry.id === fileId)?.parentId, null);
	assert.equal(changed.find((entry) => entry.id === folderId)?.name, renamed);

	const zipName = `Coursepack-${suffix}`;
	const [zipPicker] = await Promise.all([
		page.waitForEvent("filechooser"),
		page.getByRole("button", { name: "Upload ZIP", exact: true }).click(),
	]);
	await zipPicker.setFiles({
		name: `${zipName}.zip`,
		mimeType: "application/zip",
		buffer: lessonZip,
	});
	await page.getByRole("button", { name: zipName, exact: true }).waitFor();
	await page.getByRole("button", { name: zipName, exact: true }).click();
	await page.getByRole("link", { name: "lesson.md" }).waitFor();
	const zipFolder = (await readLibrary()).find((entry) => entry.name === zipName);
	assert.ok(zipFolder);
	const nested = await page.request.post(`${origin}/api/library`, {
		headers: headed, data: { name: "Nested", parentId: zipFolder.id },
	});
	assert.equal(nested.status(), 201);
	await page.reload({ waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: zipName, exact: true }).click();
	await page.getByRole("button", { name: "Nested", exact: true }).click();
	await page.getByRole("button", { name: "Back to parent folder" }).click();
	await page.getByRole("link", { name: "lesson.md" }).waitFor();
	await page.getByRole("button", { name: "Back to parent folder" }).click();
	await page.getByRole("link", { name: filename, exact: true }).waitFor();

	const chat = await page.request.post(`${origin}/api/chats`, { headers: headed, data: { title: `Review ${suffix}` } });
	assert.equal(chat.status(), 200);
	const { id: chatId } = await chat.json();
	await page.goto(`${origin}/chat/${chatId}`, { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: /Library access:/ }).click();
	await page.getByRole("button", { name: "Edit shared materials" }).click();
	await page.getByRole("checkbox", { name: filename, exact: true }).check();
	await page.getByRole("button", { name: "Use selection (1)" }).click();
	await page.getByRole("dialog", { name: "Choose study materials" }).waitFor({ state: "hidden" });
	const [scopeChange] = await Promise.all([
		page.waitForResponse((response) =>
			response.url() === `${origin}/api/chats/${chatId}` && response.request().method() === "PATCH"),
		page.getByRole("radio", { name: "Entire Study Library", exact: true }).click(),
	]);
	assert.equal(scopeChange.status(), 200);
	assert.deepEqual((await (await page.request.get(`${origin}/api/chats/${chatId}`)).json()).settings.libraryAccess, {
		mode: "all", allowedIds: [fileId],
	});
	await page.getByRole("radio", { name: "Off", exact: true }).click();
	await page.getByRole("button", { name: "Done", exact: true }).click();
	assert.deepEqual((await (await page.request.get(`${origin}/api/chats/${chatId}`)).json()).settings.libraryAccess, {
		mode: "off", allowedIds: [fileId],
	});

	const goalResponse = await page.request.post(`${origin}/api/goals`, {
		headers: headed, data: { title: `Study ${suffix}`, subject: "Mathematics", kind: "learning_goal" },
	});
	assert.equal(goalResponse.status(), 201);
	const { goal } = await goalResponse.json();
	await page.goto(`${origin}/exams/${goal.id}`, { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "From Library", exact: true }).click();
	const picker = page.getByRole("dialog", { name: "Choose study materials" });
	await page.getByRole("checkbox", { name: filename, exact: true }).check();
	assert.equal(await picker.getByRole("checkbox", { name: /lesson\.md/ }).count(), 0);
	await picker.getByRole("button", { name: zipName, exact: true }).click();
	await picker.getByRole("checkbox", { name: "lesson.md", exact: true }).check();
	assert.equal(await picker.getByRole("checkbox", { name: filename, exact: true }).count(), 0);
	await picker.getByRole("button", { name: "Nested", exact: true }).click();
	assert.equal(await picker.getByRole("checkbox", { name: "lesson.md", exact: true }).count(), 0);
	await picker.getByRole("button", { name: "Back to parent folder" }).click();
	assert.equal(await picker.getByRole("checkbox", { name: "lesson.md", exact: true }).isChecked(), true);
	await picker.getByRole("button", { name: "Back to parent folder" }).click();
	assert.equal(await picker.getByRole("checkbox", { name: filename, exact: true }).isChecked(), true);
	await page.getByRole("button", { name: "Use selection (2)" }).click();
	await page.getByRole("button", { name: "From Library (2)" }).waitFor();
	const savedGoal = await (await page.request.get(`${origin}/api/goals/${goal.id}`)).json();
	assert.deepEqual(savedGoal.goal.libraryRefs.map((ref) => ref.labelSnapshot), [filename, `${zipName}/lesson.md`]);

	await page.goto(`${origin}/library`, { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: `Actions for ${filename}` }).click();
	await page.getByRole("link", { name: "Practice exam from this" }).click();
	await page.getByRole("button", { name: "From Library (1)" }).click();
	assert.equal(await page.getByRole("checkbox", { name: filename, exact: true }).isChecked(), true);
	await page.getByRole("button", { name: "Cancel", exact: true }).click();

	const full = await page.request.post(`${origin}/api/backups`, { headers: headed, data: {} });
	assert.equal(full.status(), 201);
	const { backup } = await full.json();
	assert.equal(backup.includesLibrary, true);
	assert.ok(backup.counts.libraryFiles > 0);
	const compact = await page.request.post(`${origin}/api/backups`, { headers: headed, data: { includeLibrary: false } });
	assert.equal(compact.status(), 201);
	const { backup: compactBackup } = await compact.json();
	assert.equal(compactBackup.includesLibrary, false);
	const compactRestore = await page.request.post(`${origin}/api/backups/${compactBackup.id}/restore`, {
		headers: headed, data: { mode: "replace" },
	});
	assert.equal(compactRestore.status(), 200);
	assert.equal(await (await page.request.get(`${origin}/api/library/${fileId}/content`)).text(), material);

	await page.goto(`${origin}/library`, { waitUntil: "domcontentloaded" });
	await page.getByRole("button", { name: "New folder" }).waitFor();
	await page.getByRole("button", { name: `Actions for ${filename}` }).click();
	await page.getByRole("button", { name: "Delete", exact: true }).click();
	const [deletion] = await Promise.all([
		page.waitForResponse((response) => response.url().endsWith(`/api/library/${fileId}`) && response.request().method() === "DELETE"),
		page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click(),
	]);
	assert.equal(deletion.status(), 200);
	await page.getByRole("dialog").waitFor({ state: "hidden" });
	await page.getByRole("link", { name: filename }).waitFor({ state: "hidden" });
	const restore = await page.request.post(`${origin}/api/backups/${backup.id}/restore`, { headers: headed, data: { mode: "replace" } });
	assert.equal(restore.status(), 200);
	const restored = await page.request.get(`${origin}/api/library/${fileId}/content`);
	assert.equal(restored.status(), 200);
	assert.equal(await restored.text(), material);
}
