import assert from "node:assert/strict";
import { it } from "node:test";
import type { PluginSessionViewInput, PluginSubmissionTarget } from "learnharness-plugin-api";
import { draftStorageKey, questionKeyForInput, questionKeyForSubmissionTarget, Sheets, type PublishReason } from "../src/state.ts";
import type { Stroke } from "../src/strokes.ts";

const stroke = (x = 10, color = "auto", width = 4): Stroke => ({
  tool: "pen",
  color,
  width,
  points: [{ x, y: 10, pressure: 0.5 }],
});

function withMockStorage(run: (store: Map<string, string>) => void): void {
  const store = new Map<string, string>();
  const storage: Storage = {
    get length() { return store.size; },
    clear() { store.clear(); },
    getItem(key: string) { return store.get(key) ?? null; },
    key(index: number) { return [...store.keys()][index] ?? null; },
    removeItem(key: string) { store.delete(key); },
    setItem(key: string, value: string) { store.set(key, String(value)); },
  };
  const desc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: storage });
  try {
    run(store);
  } finally {
    if (desc) Object.defineProperty(globalThis, "localStorage", desc);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
}

it("derives identical question keys from view inputs and submission targets", () => {
  const occ = { messageId: "m1", contentIndex: 0, toolCallId: "q1", toolName: "quiz" } as const;
  const viewAnswer = { type: "answer", question: { occurrence: occ } } as unknown as PluginSessionViewInput;
  const subAnswer = { type: "answer", question: { occurrence: occ } } as unknown as PluginSubmissionTarget;
  assert.equal(questionKeyForInput(viewAnswer), questionKeyForSubmissionTarget(subAnswer));
  assert.equal(questionKeyForInput({ type: "text" } as unknown as PluginSessionViewInput), "composer");
  assert.equal(questionKeyForInput({ type: "unavailable", expanded: false, revealed: false } as unknown as PluginSessionViewInput), "composer");
});
it("supports undo, redo, and post-undo branch truncation", () => {
  const sheets = new Sheets(() => {}, () => {});
  const state = sheets.session("s1", "teaching");
  const draft = sheets.openDraft(state, "q1", 1);

  sheets.commitStroke(state, state.drafts.get("q1")!, stroke(10));
  sheets.commitStroke(state, state.drafts.get("q1")!, stroke(20));
  sheets.commitStroke(state, state.drafts.get("q1")!, stroke(30));
  assert.equal(state.drafts.get("q1")!.strokes.length, 3);
  assert.equal(state.drafts.get("q1")!.redoStack.length, 0);

  sheets.undo(state, state.drafts.get("q1")!);
  sheets.undo(state, state.drafts.get("q1")!);
  assert.equal(state.drafts.get("q1")!.strokes.length, 1);
  assert.equal(state.drafts.get("q1")!.redoStack.length, 2);

  sheets.redo(state, state.drafts.get("q1")!);
  assert.equal(state.drafts.get("q1")!.strokes.length, 2);
  assert.equal(state.drafts.get("q1")!.redoStack.length, 1);

  // Branching stroke truncates redoStack
  sheets.commitStroke(state, state.drafts.get("q1")!, stroke(99, "#2563eb", 8));
  assert.equal(state.drafts.get("q1")!.strokes.length, 3);
  assert.equal(state.drafts.get("q1")!.redoStack.length, 0);
  assert.equal(draft.id > 0, true);
});

it("persists drafts per (sessionId, questionKey) across reloads and isolates questions/sessions", () => withMockStorage((store) => {
  const sheets1 = new Sheets(() => {}, () => {});
  const s1 = sheets1.session("sess-1", "teaching");
  sheets1.openDraft(s1, "q1", 2);
  sheets1.commitStroke(s1, s1.drafts.get("q1")!, stroke(15, "#2563eb", 8));
  sheets1.setPaperTheme(s1, s1.drafts.get("q1")!, "light");
  sheets1.setGrid(s1, s1.drafts.get("q1")!, true);
  sheets1.setPan(s1, s1.drafts.get("q1")!, { x: 24, y: -12 });

  assert.ok(store.has(draftStorageKey("sess-1", "q1")));

  // Simulate full page reload with new Sheets instance
  const sheets2 = new Sheets(() => {}, () => {});
  const s1Reloaded = sheets2.session("sess-1", "teaching");
  const restored = sheets2.openDraft(s1Reloaded, "q1", 2);
  assert.equal(restored.strokes.length, 1);
  assert.equal(restored.strokes[0]!.color, "#2563eb");
  assert.equal(restored.strokes[0]!.width, 8);
  assert.equal(restored.paperTheme, "light");
  assert.equal(restored.grid, true);
  assert.deepEqual(restored.pan, { x: 24, y: -12 });

  // Q2 in same session and Q1 in another session open clean
  const q2 = sheets2.openDraft(s1Reloaded, "q2", 2);
  assert.equal(q2.strokes.length, 0);
  assert.equal(q2.paperTheme, "app");
  assert.equal(q2.grid, false);

  const s2 = sheets2.session("sess-2", "teaching");
  const otherSession = sheets2.openDraft(s2, "q1", 2);
  assert.equal(otherSession.strokes.length, 0);
}));

it("keeps a staged snapshot identifiable across clear, reload and new ink", () => withMockStorage(() => {
  const sheets = new Sheets(() => {}, () => {});
  const state = sheets.session("practice", "practice");
  sheets.commitStroke(state, sheets.openDraft(state, "q", 1), stroke(10));
  const first = sheets.capture(state, "q")!;
  sheets.markStaged(first, "old");
  sheets.clear(state, first.draft);
  const restored = new Sheets(() => {}, () => {});
  const next = restored.session("practice", "practice");
  assert.equal(restored.submissionStatus(next, "q", ["old"])?.status, "Staged");
  assert.equal(restored.submissionStatus(next, "q", []), undefined);
  restored.commitStroke(next, restored.openDraft(next, "q", 1), stroke(20));
  assert.deepEqual(restored.submissionStatus(next, "q", ["old", "photo"])?.staleStagedAttachmentIds, ["old"]);
}));

for (const reload of [false, true]) {
  it(`acknowledges A without marking newer B as sent after removing B (reload=${reload})`, () => withMockStorage(() => {
    let sheets = new Sheets(() => {}, () => {});
    let state = sheets.session("practice", "practice");
    sheets.commitStroke(state, sheets.openDraft(state, "q", 1), stroke(10));
    sheets.markStaged(sheets.capture(state, "q")!, "A");
    sheets.commitStroke(state, sheets.openDraft(state, "q", 1), stroke(20));
    sheets.markStaged(sheets.capture(state, "q")!, "B");
    if (reload) {
      sheets = new Sheets(() => {}, () => {});
      state = sheets.session("practice", "practice");
    }
    sheets.markStagedRemoved(state, "q", "B", ["A"]);
    assert.deepEqual(sheets.submissionStatus(state, "q", ["A"])?.staleStagedAttachmentIds, ["A"]);
    sheets.accepted("practice", "q", ["A"]);
    assert.deepEqual(sheets.submissionStatus(state, "q", []), { included: true, status: "Updated" });
    sheets.undo(state, sheets.openDraft(state, "q", 1));
    assert.equal(sheets.submissionStatus(state, "q", [])?.status, "Already sent");
  }));
}

it("migrates a legacy snapshot without assigning the newest signature to earlier IDs", () => withMockStorage(store => {
  const sheets = new Sheets(() => {}, () => {});
  const state = sheets.session("practice", "practice");
  sheets.commitStroke(state, sheets.openDraft(state, "q", 1), stroke(10));
  const key = draftStorageKey("practice", "q");
  const saved = JSON.parse(store.get(key)!);
  saved.stagedSignature = sheets.inkOnlySignature(sheets.openDraft(state, "q", 1));
  for (const ids of [["B"], ["A", "B"]]) {
    store.set(key, JSON.stringify({ ...saved, stagedIds: ids }));
    const restored = new Sheets(() => {}, () => {});
    const next = restored.session("practice", "practice");
    assert.equal(restored.submissionStatus(next, "q", ["B"])?.status, "Staged");
    restored.accepted("practice", "q", [ids[0]!]);
    assert.equal(restored.submissionStatus(next, "q", [])?.included, ids.length > 1);
  }
}));

it("recognizes a snapshot whose upload completed after the next stroke, even after reload", () => withMockStorage(() => {
  const sheets = new Sheets(() => {}, () => {});
  const state = sheets.session("practice", "practice");
  sheets.commitStroke(state, sheets.openDraft(state, "q", 1), stroke(10));
  const first = sheets.capture(state, "q")!;
  sheets.commitStroke(state, first.draft, stroke(20));
  sheets.markStaged(first, "old");
  const restored = new Sheets(() => {}, () => {});
  const status = restored.submissionStatus(restored.session("practice", "practice"), "q", ["old", "photo"]);
  assert.deepEqual(status?.staleStagedAttachmentIds, ["old"]);
  assert.equal(status?.included, false);
}));

it("retains excluded and newer practice work until that exact drawing is acknowledged", () => withMockStorage(store => {
  const sheets = new Sheets(() => {}, () => {});
  const state = sheets.session("practice", "practice");
  const key = draftStorageKey("practice", "q");
  sheets.commitStroke(state, sheets.openDraft(state, "q", 1), stroke(10));
  const first = sheets.capture(state, "q")!;
  sheets.markStaged(first, "old");
  sheets.accepted("practice", "q", []);
  sheets.accepted("practice", "q", ["unrelated"]);
  assert.ok(store.has(key));
  assert.equal(sheets.openDraft(state, "q", 1).strokes.length, 1);
  sheets.commitStroke(state, first.draft, stroke(20));
  sheets.accepted("practice", "q", ["old"]);
  assert.equal(sheets.openDraft(state, "q", 1).strokes.length, 2);
  sheets.markStaged(sheets.capture(state, "q")!, "latest");
  sheets.markStaged(sheets.capture(state, "q")!, "removed-copy");
  sheets.accepted("practice", "q", ["old"]);
  assert.ok(store.has(key));
  // B05: accepting a staged practice snapshot keeps the live board editable and marks it Already sent.
  sheets.accepted("practice", "q", ["other", "latest"]);
  assert.equal(store.has(key), true);
  assert.equal(sheets.openDraft(state, "q", 1).strokes.length, 2);
  assert.deepEqual(sheets.submissionStatus(state, "q", []), { included: false, status: "Already sent" });
}));

it("clears the open teaching draft by accepted attachment after a turn change", () => withMockStorage(store => {
  const sheets = new Sheets(() => {}, () => {});
  const state = sheets.session("lesson", "teaching");
  sheets.commitStroke(state, sheets.openDraft(state, "next", 1), stroke(20));
  sheets.commitStroke(state, sheets.openDraft(state, "original", 1), stroke(10));
  sheets.markStaged(sheets.capture(state, "original")!, "added-after-turn");
  sheets.accepted("lesson", "next", ["added-after-turn"]);
  assert.equal(store.has(draftStorageKey("lesson", "original")), false);
  assert.ok(store.has(draftStorageKey("lesson", "next")));
}));

it("clear and accepted submission delete only the targeted draft from localStorage", () => withMockStorage((store) => {
  const sheets = new Sheets(() => {}, () => {});
  const s1 = sheets.session("sess-1", "teaching");
  sheets.openDraft(s1, "q1", 1);
  sheets.commitStroke(s1, s1.drafts.get("q1")!, stroke(10));
  sheets.openDraft(s1, "q2", 1);
  sheets.commitStroke(s1, s1.drafts.get("q2")!, stroke(20));

  const s2 = sheets.session("sess-2", "teaching");
  sheets.openDraft(s2, "q1", 1);
  sheets.commitStroke(s2, s2.drafts.get("q1")!, stroke(30));

  assert.equal(store.size, 3);

  // Accepted submission clears only (sess-1, q1)
  sheets.markStaged(sheets.capture(s1, "q1")!, "sent");
  sheets.accepted("sess-1", "q1", ["sent"]);
  assert.equal(store.has(draftStorageKey("sess-1", "q1")), false);
  assert.equal(store.has(draftStorageKey("sess-1", "q2")), true);
  assert.equal(store.has(draftStorageKey("sess-2", "q1")), true);

  // Clear deletes only (sess-1, q2)
  sheets.clear(s1, s1.drafts.get("q2")!);
  assert.equal(store.has(draftStorageKey("sess-1", "q2")), false);
  assert.equal(store.has(draftStorageKey("sess-2", "q1")), true);
}));

it("handles corrupt storage entries gracefully and bounds persisted drafts via LRU", () => withMockStorage((store) => {
  store.set(draftStorageKey("sess-1", "corrupt"), "{bad json");
  const sheets = new Sheets(() => {}, () => {});
  const state = sheets.session("sess-1", "teaching");
  const recovered = sheets.openDraft(state, "corrupt", 1);
  assert.equal(recovered.strokes.length, 0);

  for (let i = 0; i < 30; i++) {
    const k = `q-${i}`;
    sheets.openDraft(state, k, 1);
    sheets.commitStroke(state, state.drafts.get(k)!, stroke(i));
  }
  const keys = [...store.keys()].filter(k => k.startsWith("lh:drawing-pad:draft:v1:"));
  assert.ok(keys.length <= 24);
}));

it("practice pose observation resets drafts only on a genuinely new accepted pose", () => withMockStorage((store) => {
  let resets = 0;
  const sheets = new Sheets(() => {}, () => resets++);
  const state = sheets.session("p1", "practice");
  sheets.observePoses(state, ["pose1"], true);
  sheets.openDraft(state, "pose1", 1);
  sheets.commitStroke(state, state.drafts.get("pose1")!, stroke(10));
  assert.equal(store.has(draftStorageKey("p1", "pose1")), true);

  sheets.observePoses(state, ["pose1"]);
  assert.equal(resets, 0);
  assert.equal(state.drafts.get("pose1")!.strokes.length, 1);

  sheets.observePoses(state, ["pose1", "pose2"]);
  assert.equal(resets, 1);
  assert.equal(state.drafts.size, 0);
  assert.equal(store.has(draftStorageKey("p1", "pose1")), false);
}));

it("publishes granular change reasons for sheet, ink, camera, and tool updates", () => withMockStorage(() => {
  const reasons: PublishReason[] = [];
  const sheets = new Sheets(reason => reasons.push(reason), () => {});
  const state = sheets.session("s-reasons", "teaching");
  sheets.openDraft(state, "q1", 1);
  sheets.commitStroke(state, state.drafts.get("q1")!, stroke(10));
  sheets.setPan(state, state.drafts.get("q1")!, { x: 10, y: 20 });
  sheets.setTool(state, "eraser");
  sheets.undo(state, state.drafts.get("q1")!);
  sheets.redo(state, state.drafts.get("q1")!);
  sheets.setPaperTheme(state, state.drafts.get("q1")!, "light");
  assert.deepEqual(reasons, ["sheet", "ink", "camera", "tool", "ink", "ink", "sheet"]);
}));

it("persists camera zoom, stylus-only preference, and recovers legacy v1 drafts without zoom", () => withMockStorage((store) => {
  // Legacy v1 draft lacking `zoom` field still loads cleanly at 1x
  store.set(
    draftStorageKey("s-legacy", "q1"),
    JSON.stringify({
      version: 1,
      strokes: [stroke(12)],
      redoStack: [],
      paperTheme: "light",
      grid: true,
      pan: { x: 10, y: -20 },
      updatedAt: 1000,
    }),
  );
  const sheets1 = new Sheets(() => {}, () => {});
  const s1 = sheets1.session("s-legacy", "teaching");
  const legacy = sheets1.openDraft(s1, "q1", 2);
  assert.equal(legacy.zoom, 1);

  sheets1.setCamera(s1, legacy, { x: -50, y: 80 }, 2.25);
  sheets1.setStylusOnly(s1, true, true);

  const sheets2 = new Sheets(() => {}, () => {});
  const s2 = sheets2.session("s-legacy", "teaching");
  assert.equal(s2.stylusOnly, true);
  const restored = sheets2.openDraft(s2, "q1", 2);
  assert.equal(restored.zoom, 2.25);
  assert.deepEqual(restored.pan, { x: -50, y: 80 });

  sheets2.clear(s2, restored);
  assert.equal(s2.drafts.get("q1")!.zoom, 1);
  assert.deepEqual(s2.drafts.get("q1")!.pan, { x: 0, y: 0 });
}));

it("a parked sheet survives a new pose without leaking strokes into the new one", () => withMockStorage(store => {
  const sheets = new Sheets(() => {}, () => {});
  const state = sheets.session("park", "practice");
  sheets.observePoses(state, ["first"], true);
  sheets.openDraft(state, "first", 1);
  sheets.commitStroke(state, state.drafts.get("first")!, stroke(10));
  sheets.observePoses(state, ["first", "second"], false, ["first"]);
  sheets.openDraft(state, "second", 1);
  assert.equal(state.drafts.get("second")!.strokes.length, 0);
  assert.equal(state.drafts.get("first")?.strokes.length, 1);
  assert.ok(store.has(draftStorageKey("park","first")));
}));

it("B05: preselects drawn sheets, persists opt-out across reload and newer ink, distinguishes staged snapshots, and keeps practice boards editable after submit", () => withMockStorage(() => {
  const sheets1 = new Sheets(() => {}, () => {});
  const s1 = sheets1.session("b05", "practice");
  assert.equal(sheets1.submissionStatus(s1, "p1"), undefined);

  // Drawing ink makes the sheet visibly preselected.
  sheets1.commitStroke(s1, sheets1.openDraft(s1, "p1", 1), stroke(10));
  assert.deepEqual(sheets1.submissionStatus(s1, "p1"), { included: true });

  // Opt-out persists across page reload (peekDraft without opening pad) and stays excluded on newer ink.
  sheets1.setIncluded(s1, "p1", false);
  assert.deepEqual(sheets1.submissionStatus(s1, "p1"), { included: false, status: "Excluded" });

  const sheets2 = new Sheets(() => {}, () => {});
  const s2 = sheets2.session("b05", "practice");
  assert.deepEqual(sheets2.submissionStatus(s2, "p1"), { included: false, status: "Excluded" });
  // Opening the pad after reload (when describePendingInput already created the SessionSheet) must treat the first pose read as baseline and preserve persisted strokes + opt-out.
  assert.equal(sheets2.observePoses(s2, ["p1"], false), false);
  assert.equal(sheets2.openDraft(s2, "p1", 1).strokes.length, 1);

  sheets2.commitStroke(s2, sheets2.openDraft(s2, "p1", 1), stroke(25));
  assert.deepEqual(sheets2.submissionStatus(s2, "p1"), { included: false, status: "Excluded · newer ink" });

  // Explicitly re-including clears opt-out.
  sheets2.setIncluded(s2, "p1", true);
  assert.deepEqual(sheets2.submissionStatus(s2, "p1"), { included: true });

  // Practice direct submit keeps live board editable, marks current signature already sent, and re-selects on newer ink.
  const sent = sheets2.capture(s2, "p1")!;
  sheets2.acceptedSubmitted("b05", "p1", sent);
  assert.equal(sheets2.openDraft(s2, "p1", 1).strokes.length, 2);
  assert.deepEqual(sheets2.submissionStatus(s2, "p1"), { included: false, status: "Already sent" });

  sheets2.commitStroke(s2, sheets2.openDraft(s2, "p1", 1), stroke(40));
  assert.deepEqual(sheets2.submissionStatus(s2, "p1"), { included: true, status: "Updated" });

  // Staged snapshot stays active without duplicate; newer ink marks staleStagedAttachmentIds; removing foreign attachment leaves status unchanged; removing staged drawing excludes sheet.
  const stagedCap = sheets2.capture(s2, "p1")!;
  sheets2.markStaged(stagedCap, "att-sheet");
  assert.deepEqual(sheets2.submissionStatus(s2, "p1", ["att-sheet", "att-photo"]), { included: false, status: "Staged" });
  sheets2.commitStroke(s2, sheets2.openDraft(s2, "p1", 1), stroke(55));
  assert.deepEqual(sheets2.submissionStatus(s2, "p1", ["att-sheet", "att-photo"]), {
    included: false,
    status: "Staged snapshot · newer ink on sheet",
    staleStagedAttachmentIds: ["att-sheet"],
  });
  sheets2.markStagedRemoved(s2, "p1", "att-photo", ["att-sheet"]);
  assert.equal(sheets2.submissionStatus(s2, "p1", ["att-sheet"])?.status, "Staged snapshot · newer ink on sheet");
  sheets2.markStagedRemoved(s2, "p1", "att-sheet", []);
  assert.deepEqual(sheets2.submissionStatus(s2, "p1", []), { included: false, status: "Excluded" });

  // M4: Changing app ink theme does not spuriously flip Excluded to "Excluded · newer ink", while render signature still updates.
  const renderBefore = sheets2.signature(sheets2.openDraft(s2, "p1", 1));
  sheets2.setAppInkColors("#112233", "#445566");
  assert.deepEqual(sheets2.submissionStatus(s2, "p1", []), { included: false, status: "Excluded" });
  assert.notEqual(sheets2.signature(sheets2.openDraft(s2, "p1", 1)), renderBefore);

  // M3: Clear -> Undo restores excluded status rather than silently re-including the sheet.
  sheets2.clear(s2, sheets2.openDraft(s2, "p1", 1));
  assert.equal(sheets2.submissionStatus(s2, "p1", []), undefined);
  sheets2.undo(s2, sheets2.openDraft(s2, "p1", 1));
  assert.deepEqual(sheets2.submissionStatus(s2, "p1", []), { included: false, status: "Excluded" });

  // I1 + I-New-1: Reloading on a resumed parked problem p1 (when full pose history is [p1, p2] and parked is [])
  // preserves p1's draft and status across the first baseline pose observation, while a genuinely new pose p3 resets it.
  sheets2.setIncluded(s2, "p1", true);
  sheets2.markStaged(sheets2.capture(s2, "p1")!, "att-reloaded");
  const sheets3 = new Sheets(() => {}, () => {});
  const s3 = sheets3.session("b05", "practice");
  sheets3.accepted("b05", "p1", ["att-reloaded"]);
  assert.deepEqual(sheets3.submissionStatus(s3, "p1", []), { included: false, status: "Already sent" });
  assert.equal(sheets3.observePoses(s3, ["p1", "p2"], false, []), false, "first observation after reload treats full [p1, p2] history as baseline");
  assert.equal(sheets3.openDraft(s3, "p1", 1).strokes.length, 4);
  assert.deepEqual(sheets3.submissionStatus(s3, "p1", []), { included: false, status: "Already sent" });
  assert.equal(sheets3.observePoses(s3, ["p1", "p2", "p3"], false, []), true, "genuinely new pose p3 resets unparked p1 draft");
  assert.equal(sheets3.pending(s3), false);
}));
