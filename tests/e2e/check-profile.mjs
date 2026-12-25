import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrateLegacyProfileToSqlite } from "../../src/store/sqlite/migrate-legacy.ts";

const root = mkdtempSync(join(tmpdir(), "lh-e1-"));
try {
	for (const broken of [false, true]) {
		const dir = join(root, broken ? "broken" : "valid");
		cpSync("tests/fixtures/e2e-synthetic", dir, { recursive: true });
		const file = join(dir, "chats/chat_synth_teach_01.json");
		const chat = JSON.parse(readFileSync(file, "utf8"));
		const [id] = Object.keys(chat.imageSnapshots);
		assert.equal(JSON.stringify(chat).split(id).length, 4);
		if (broken) {
			const image = chat.imageSnapshots[id];
			const bytes = Buffer.from(image.data, "base64");
			bytes[40] ^= 1;
			image.data = bytes.toString("base64");
			writeFileSync(file, JSON.stringify(chat));
			assert.throws(() => migrateLegacyProfileToSqlite(dir), /invalid_digest/);
		} else {
			assert.ok(migrateLegacyProfileToSqlite(dir).report);
		}
	}
	console.log("[e2e] Synthetic profile imported, modified snapshot rejected.");
} finally {
	rmSync(root, { recursive: true, force: true, maxRetries: 3 });
}
