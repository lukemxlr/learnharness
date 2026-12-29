import assert from "node:assert/strict";
import { test } from "node:test";
import { acceptedPoseKeys, occurrenceKey, retainedPoseKeys } from "../src/poses.ts";
import { Sheets } from "../src/state.ts";

function makeBatchMessages(options?: { concluded?: string[]; replaced?: { oldId: string; newId: string }; parked?: string[]; dismissed?: string[] }) {
  const msgs: unknown[] = [
    {
      id: "m-pose",
      role: "assistant",
      content: [
        { type: "toolCall", id: "p1", name: "problem", arguments: { statement: "Problem 1" } },
        { type: "toolCall", id: "p2", name: "problem", arguments: { statement: "Problem 2" } },
        { type: "toolCall", id: "p3", name: "problem", arguments: { statement: "Problem 3" } },
      ],
    },
    { id: "r1", role: "toolResult", toolCallId: "p1", toolName: "problem", isError: false },
    { id: "r2", role: "toolResult", toolCallId: "p2", toolName: "problem", isError: false },
    { id: "r3", role: "toolResult", toolCallId: "p3", toolName: "problem", isError: false },
  ];

  for (const id of options?.concluded ?? []) {
    msgs.push(
      {
        id: `m-conc-${id}`,
        role: "assistant",
        content: [{ type: "toolCall", id: `c-${id}`, name: "conclude", arguments: { problemCallId: id, outcome: "solved" } }],
      },
      { id: `r-conc-${id}`, role: "toolResult", toolCallId: `c-${id}`, toolName: "conclude", isError: false, details: { problemCallId: id } },
    );
  }
  if (options?.replaced) {
    const { oldId, newId } = options.replaced;
    msgs.push(
      {
        id: `m-rep-${newId}`,
        role: "assistant",
        content: [{ type: "toolCall", id: newId, name: "problem", arguments: { statement: "Adapted", replacesProblemCallId: oldId } }],
      },
      { id: `r-rep-${newId}`, role: "toolResult", toolCallId: newId, toolName: "problem", isError: false, details: { replacesProblemCallId: oldId } },
    );
  }
  for (const id of options?.parked ?? []) {
    msgs.push({ id: `m-park-${id}`, role: "custom", customType: "problem-dismissed", details: { problemCallId: id, reason: "later" } });
  }
  for (const id of options?.dismissed ?? []) {
    msgs.push({ id: `m-dism-${id}`, role: "custom", customType: "problem-dismissed", details: { problemCallId: id, reason: "unclear" } });
  }
  return msgs;
}

test("retainedPoseKeys keeps all open worksheet poses and parked poses while retiring concluded, replaced, and unclear-dismissed poses", () => {
  const k1 = occurrenceKey({ messageId: "m-pose", contentIndex: 0, toolCallId: "p1", toolName: "problem" });
  const k2 = occurrenceKey({ messageId: "m-pose", contentIndex: 1, toolCallId: "p2", toolName: "problem" });
  const k3 = occurrenceKey({ messageId: "m-pose", contentIndex: 2, toolCallId: "p3", toolName: "problem" });

  // All 3 open
  assert.deepEqual(retainedPoseKeys(makeBatchMessages()), [k1, k2, k3]);

  // p1 concluded out-of-order, p3 replaced by p4 -> p2 and p4 retained
  const msgs = makeBatchMessages({ concluded: ["p1"], replaced: { oldId: "p3", newId: "p4" } });
  const k4 = occurrenceKey({ messageId: "m-rep-p4", contentIndex: 0, toolCallId: "p4", toolName: "problem" });
  assert.deepEqual(retainedPoseKeys(msgs), [k2, k4]);

  // Parked "later" stays retained, "unclear" is dropped
  const msgsPark = makeBatchMessages({ parked: ["p1"], dismissed: ["p2"] });
  assert.deepEqual(retainedPoseKeys(msgsPark), [k1, k3]);
});

test("Sheets.observePoses preserves open worksheet drafts across adaptive replacements and separate problem editing", () => {
  const sheets = new Sheets(() => {}, () => {});
  const session = sheets.session("s-ws", "practice");
  const initialMsgs = makeBatchMessages();
  const [k1, k2, k3] = acceptedPoseKeys(initialMsgs);
  sheets.observePoses(session, [k1!, k2!, k3!], true, retainedPoseKeys(initialMsgs));

  // Draw on P1 and P2, exclude P2
  const d1 = sheets.openDraft(session, k1!, 1);
  sheets.commitStroke(session, d1, { tool: "pen", color: "#000000", width: 2, points: [{ x: 1, y: 1, pressure: 0.5 }, { x: 10, y: 10, pressure: 0.5 }] });
  const d2 = sheets.openDraft(session, k2!, 1);
  sheets.commitStroke(session, d2, { tool: "pen", color: "#000000", width: 2, points: [{ x: 5, y: 5, pressure: 0.5 }, { x: 20, y: 20, pressure: 0.5 }] });
  sheets.setIncluded(session, k2!, false);

  // Adaptive replacement replaces untouched P3 with P4 while P1 and P2 stay open
  const adaptedMsgs = makeBatchMessages({ replaced: { oldId: "p3", newId: "p4" } });
  sheets.observePoses(session, acceptedPoseKeys(adaptedMsgs), false, retainedPoseKeys(adaptedMsgs));

  assert.equal(sheets.peekDraft(session, k1!)?.hasInk, true, "P1 strokes must survive adaptive replacement of P3");
  assert.equal(sheets.peekDraft(session, k2!)?.hasInk, true, "P2 strokes must survive adaptive replacement of P3");
  assert.equal(sheets.peekDraft(session, k2!)?.excluded, true, "P2 opt-out flag must stay isolated");
  assert.equal(sheets.peekDraft(session, k3!), undefined, "replaced untouched P3 is retired");
  sheets.dispose();
});
