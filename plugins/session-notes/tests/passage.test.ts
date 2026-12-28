import assert from "node:assert/strict";
import { test } from "node:test";
import { appendParagraph } from "../src/documents.ts";
import { projectMarkdown } from "../src/markdown.ts";
import { passageMarkdown, readPassage } from "../src/passage.ts";

const original = { sessionId: "chat_1", source: { kind: "message" as const, messageId: "msg_1" },
  markdown: "Speed is $v=s/t$.", text: "Speed is v=s/t.",
  selector: { start: 5, end: 20, prefix: "a -->", suffix: " α 🚲" } };

test("edits and another append leave the original text selector and formula intact", () => {
  const first = appendParagraph("Old note", passageMarkdown(original));
  assert.ok(first.startsWith("Old note\n\nSpeed is $v=s/t$."));
  const edited = first.replace("Speed is", "Average speed equals");
  const both = appendParagraph(edited, passageMarkdown({ ...original, source: { ...original.source, messageId: "msg_2" } }));
  const spans = projectMarkdown(both).spans.filter(span => span.kind === "passage");
  assert.equal(spans.length, 2);
  assert.deepEqual(readPassage(spans[0]!.source), { sessionId: "chat_1", messageId: "msg_1", text: original.text, ...original.selector });
  assert.equal(readPassage(spans[1]!.source)?.messageId, "msg_2");
  assert.ok(both.endsWith("\n"));
});

test("old Markdown, malformed references and code examples remain ordinary content", () => {
  const marker = passageMarkdown(original).split("\n")[2]!;
  const blankText = passageMarkdown({ ...original, text: "   " }).split("\n")[2]!;
  for (const text of ["old note", "<!-- lh-passage:v1:%xx -->", "<!-- lh-passage:v1:%7B%7D -->", blankText, "```\n" + marker + "\n```"]) {
    assert.equal(projectMarkdown(text).spans.some(span => span.kind === "passage"), false);
  }
});
