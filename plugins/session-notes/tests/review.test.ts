import assert from "node:assert/strict";
import { test } from "node:test";
import { sections, revise } from "../src/review.ts";

test("replace only the chosen section, preserve fenced content, refuse stale drafts", () => {
  const draft = "My correction\n\n## Formula\n$$\na\n\nb\n$$\n\n## More\nKeep";
  const parts = sections(draft);
  assert.deepEqual(parts.map(p => p.text), ["My correction", "## Formula\n$$\na\n\nb\n$$", "## More\nKeep"]);
  assert.equal(revise(draft, draft, parts[1], "New"), "My correction\n\nNew\n\n## More\nKeep");
  assert.throws(() => revise(draft + "!", draft, parts[1], "New"));
  assert.equal(revise(draft, draft, undefined, "New"), draft + "\n\nNew");
});
