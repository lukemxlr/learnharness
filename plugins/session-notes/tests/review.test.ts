import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginButtonProps, PluginDialogProps, PluginSelection, PluginUi, PluginWidgetHandle } from "learnharness-plugin-api";
import { createDocuments, type DocumentState } from "../src/documents.ts";
import { projectMarkdown } from "../src/markdown.ts";
import { passageMarkdown, readPassage } from "../src/passage.ts";
import { sections, revise, reviewAnswer } from "../src/review.ts";
import type { NoteSnapshot, SaveResult } from "../src/storage.ts";

const turn = () => new Promise(resolve => setImmediate(resolve));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

class FakeElement {
  readonly children: (FakeElement | string)[] = [];
  readonly attributes = new Map<string, string>();
  readonly style: Record<string, string> = {};
  className = "";
  textContent = "";
  value = "";
  readOnly = false;
  rows = 0;
  selectedIndex = 0;
  onchange: (() => void) | null = null;
  removed = false;

  constructor(readonly tagName: string, readonly ownerDocument: FakeDocument) {}

  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  append(...items: (FakeElement | string)[]) { this.children.push(...items); }
  remove() { this.removed = true; }
}

class FakeDocument {
  createElement(tag: string) { return new FakeElement(tag, this); }
}

function makeSelection(messageId: string, text: string, signal: AbortSignal): PluginSelection {
  return {
    sessionId: "teach",
    kind: "teaching",
    source: { kind: "message", messageId },
    text,
    markdown: text,
    selector: { start: 0, end: text.length, prefix: "", suffix: "" },
    surfaceTarget: {} as PluginSelection["surfaceTarget"],
    signal,
  };
}

function reviewHarness(initial: NoteSnapshot = { text: "", revision: null }) {
  const scope = new AbortController();
  const writes: { id: string; text: string; expected: string | null }[] = [];
  const clock = new Map<() => void, number>();
  let now = 0;
  let saved: NoteSnapshot = { ...initial };
  let saveHandler: ((text: string, expected: string | null, attempt: number) => Promise<SaveResult>) | undefined;

  const open = createDocuments({
    async read() { return { ...saved }; },
    async save(id, text, expected): Promise<SaveResult> {
      writes.push({ id, text, expected });
      if (saveHandler) return saveHandler(text, expected, writes.length);
      const revision = `rev_${writes.length}`;
      saved = { text, revision };
      return { status: "saved", revision };
    },
  }, scope.signal, (run, after) => {
    clock.set(run, now + after);
    return () => { clock.delete(run); };
  });

  const buttons = new Map<string, { props: PluginButtonProps; disposed: boolean }>();
  let dialogOpen = false;
  let dialogBody: FakeElement | null = null;
  let dialogDispose: (() => void) | null = null;

  const ui = {
    openDialog(props: PluginDialogProps, options: { signal: AbortSignal }): PluginWidgetHandle<PluginDialogProps> {
      const child = new AbortController();
      const doc = new FakeDocument();
      const container = doc.createElement("div");
      dialogOpen = true;
      let cleanup: void | (() => void);
      const dispose = () => {
        if (!dialogOpen) return;
        dialogOpen = false;
        child.abort();
        if (typeof cleanup === "function") cleanup();
      };
      dialogDispose = dispose;
      options.signal.addEventListener("abort", dispose, { once: true });
      if (typeof props.content === "function") {
        cleanup = props.content(container as unknown as HTMLElement, child.signal) as void | (() => void);
        dialogBody = (container.children[0] as FakeElement | undefined) ?? null;
      }
      return { update() {}, dispose };
    },
    mountButton(_container: HTMLElement, props: PluginButtonProps, options: { signal: AbortSignal }): PluginWidgetHandle<PluginButtonProps> {
      const entry = { props: { ...props }, disposed: false };
      buttons.set(props.label, entry);
      const dispose = () => { entry.disposed = true; };
      options.signal.addEventListener("abort", dispose, { once: true });
      return {
        update(next) { if (!entry.disposed) entry.props = { ...entry.props, ...next }; },
        dispose,
      };
    },
  } as unknown as PluginUi;

  const note = open("teach");
  let latest: DocumentState | undefined;
  const offPanel = note.observe(state => { latest = state; });

  const findElement = (tag: string, role?: string): FakeElement | undefined => {
    if (!dialogBody) return undefined;
    for (const child of dialogBody.children) {
      if (child instanceof FakeElement && child.tagName === tag && (!role || child.attributes.get("role") === role)) return child;
    }
    return undefined;
  };

  return {
    scope,
    note,
    ui,
    writes,
    offPanel,
    saved: () => saved,
    state: () => latest!,
    dialogOpen: () => dialogOpen,
    setSave: (handler: typeof saveHandler) => { saveHandler = handler; },
    selectSection(index: number) {
      const select = findElement("select");
      assert.ok(select, "section select should exist");
      select.selectedIndex = index;
      select.onchange?.();
    },
    statusText: () => findElement("p", "status")?.textContent ?? "",
    button: (label: string) => buttons.get(label)!.props,
    click: async (label: string) => {
      const button = buttons.get(label);
      assert.ok(button && !button.disposed, `button ${label} should be mounted`);
      assert.equal(Boolean(button.props.disabled), false, `button ${label} should be enabled`);
      await button.props.onClick();
    },
    dismiss: () => { dialogDispose?.(); },
    advance(ms: number) {
      now += ms;
      for (const [run, when] of clock) if (when <= now) { clock.delete(run); run(); }
    },
  };
}

function passageIds(markdown: string): string[] {
  return projectMarkdown(markdown).spans
    .filter(span => span.kind === "passage")
    .map(span => readPassage(span.source)?.messageId ?? "");
}

test("replace only the chosen section, preserve fenced content, refuse stale drafts", () => {
  const draft = "My correction\n\n## Formula\n$$\na\n\nb\n$$\n\n## More\nKeep";
  const parts = sections(draft);
  assert.deepEqual(parts.map(p => p.text), ["My correction", "## Formula\n$$\na\n\nb\n$$", "## More\nKeep"]);
  assert.equal(revise(draft, draft, parts[1], "New"), "My correction\n\nNew\n\n## More\nKeep");
  assert.throws(() => revise(draft + "!", draft, parts[1], "New"));
  assert.equal(revise(draft, draft, undefined, "New"), draft + "\n\nNew");
});

test("replacing a section with a passage link removes the replaced link and keeps other links", () => {
  const signal = new AbortController().signal;
  const first = passageMarkdown(makeSelection("msg_old", "Old paragraph", signal));
  const heading = passageMarkdown(makeSelection("msg_heading", "## Topic\n\nOld explanation", signal));
  const keep = passageMarkdown(makeSelection("msg_keep", "Keep me", signal));
  const draft = `${first}\n${heading}\n${keep}`;

  const parts = sections(draft);
  assert.deepEqual(parts.map(p => p.text), ["Old paragraph", "## Topic\n\nOld explanation", "Keep me"]);

  const proposal1 = passageMarkdown(makeSelection("msg_new_1", "Updated paragraph", signal));
  const replaced1 = revise(draft, draft, parts[0], proposal1);
  assert.deepEqual(passageIds(replaced1), ["msg_new_1", "msg_heading", "msg_keep"]);
  assert.ok(!replaced1.includes("Old paragraph"));
  assert.ok(replaced1.includes("Updated paragraph"));

  const proposal2 = passageMarkdown(makeSelection("msg_new_2", "## Topic\n\nUpdated explanation", signal));
  const replaced2 = revise(draft, draft, parts[1], proposal2);
  assert.deepEqual(passageIds(replaced2), ["msg_old", "msg_new_2", "msg_keep"]);
  assert.ok(!replaced2.includes("Old explanation"));
  assert.ok(replaced2.includes("Updated explanation"));
});

test("conflict while replacing an unsaved section keeps the learner draft recoverable and dismiss writes nothing", async () => {
  const signal = new AbortController().signal;
  const initialText = passageMarkdown(makeSelection("msg_init", "Initial saved section", signal));
  const unsavedDraft = passageMarkdown(makeSelection("msg_init", "Learner unsaved section", signal));
  const h = reviewHarness({ text: initialText, revision: "rev_0" });
  await turn();

  h.note.edit(unsavedDraft);
  assert.equal(h.state().text, unsavedDraft);
  assert.equal(h.state().dirty, true);

  h.setSave(async () => ({ status: "conflict" }));
  reviewAnswer(h.ui, h.note, makeSelection("msg_tutor", "Tutor proposal", signal), "Tutor proposal");
  h.selectSection(1);
  await h.click("Accept suggestion");

  assert.equal(h.writes.length, 1);
  assert.equal(h.saved().text, initialText);
  assert.equal(h.state().text, unsavedDraft, "learner draft must stay in NoteDocument on conflict");
  assert.equal(h.state().dirty, true);
  assert.equal(h.state().error?.kind, "conflict");
  assert.equal(h.button("Accept suggestion").disabled, true);
  assert.equal(h.dialogOpen(), true);

  await h.click("Dismiss");
  await turn();
  assert.equal(h.dialogOpen(), false);
  assert.equal(h.writes.length, 1, "dismiss must not trigger another write");
  assert.equal(h.saved().text, initialText);
  assert.equal(h.state().text, unsavedDraft);
  h.offPanel();
});

test("one-time write failure keeps the learner draft and dismiss does not silently save the proposal", async () => {
  const signal = new AbortController().signal;
  const initialText = passageMarkdown(makeSelection("msg_init", "Initial saved section", signal));
  const unsavedDraft = passageMarkdown(makeSelection("msg_init", "Learner unsaved section", signal));
  const h = reviewHarness({ text: initialText, revision: "rev_0" });
  await turn();

  h.note.edit(unsavedDraft);
  let failedOnce = false;
  h.setSave(async (text, expected, attempt) => {
    if (!failedOnce) {
      failedOnce = true;
      throw new Error("offline");
    }
    return { status: "saved", revision: `rev_${attempt}` };
  });

  reviewAnswer(h.ui, h.note, makeSelection("msg_tutor", "Tutor proposal", signal), "Tutor proposal");
  h.selectSection(1);
  await h.click("Accept suggestion");

  assert.equal(h.writes.length, 1);
  assert.equal(h.saved().text, initialText);
  assert.equal(h.state().text, unsavedDraft, "learner draft must not be replaced before save succeeds");
  assert.equal(h.state().dirty, true);
  assert.equal(h.state().error?.kind, "save");

  await h.click("Dismiss");
  await turn();
  assert.equal(h.dialogOpen(), false);
  assert.equal(h.writes.length, 1, "dismiss after a failed write must not trigger a silent retry");
  assert.equal(h.saved().text, initialText);
  assert.equal(h.state().text, unsavedDraft);

  // Explicit retry from Notes saves the learner's own draft, never the dismissed proposal.
  h.setSave(undefined);
  await h.note.flush();
  assert.equal(h.saved().text, unsavedDraft);
  assert.equal(h.state().dirty, false);
  assert.equal(h.state().error, null);
  h.offPanel();
});

test("successful replacement through NoteDocument updates the note with a single passage link", async () => {
  const signal = new AbortController().signal;
  const first = passageMarkdown(makeSelection("msg_old", "Old answer", signal));
  const second = passageMarkdown(makeSelection("msg_keep", "Keep this section", signal));
  const h = reviewHarness({ text: `${first}\n${second}`, revision: "rev_0" });
  await turn();

  reviewAnswer(h.ui, h.note, makeSelection("msg_new", "Better answer", signal), "Better answer");
  h.selectSection(1);
  await h.click("Accept suggestion");

  assert.equal(h.dialogOpen(), false);
  assert.equal(h.writes.length, 1);
  assert.equal(h.state().dirty, false);
  assert.equal(h.state().error, null);
  assert.equal(h.state().text, h.saved().text);
  assert.deepEqual(passageIds(h.saved().text), ["msg_new", "msg_keep"]);
  assert.ok(h.saved().text.includes("Better answer"));
  assert.ok(!h.saved().text.includes("Old answer"));
  h.offPanel();
});

test("concurrent user edits during an in-flight replacement are preserved on save success and failure", async () => {
  const signal = new AbortController().signal;
  const initialText = "Section one\n\nSection two";
  const h = reviewHarness({ text: initialText, revision: "rev_0" });
  await turn();

  // Case 1: concurrent edit while replacement save succeeds.
  const holdSuccess = deferred<SaveResult>();
  h.setSave(async () => holdSuccess.promise);
  reviewAnswer(h.ui, h.note, makeSelection("msg_new", "Tutor replacement", signal), "Tutor replacement");
  h.selectSection(1);
  const accepting = h.click("Accept suggestion");
  await turn();

  h.note.edit("Learner concurrent edit\n\nSection two");
  holdSuccess.resolve({ status: "saved", revision: "rev_1" });
  await accepting;

  assert.equal(h.state().text, "Learner concurrent edit\n\nSection two", "concurrent edit must not be clobbered by in-flight replacement");
  assert.equal(h.state().dirty, true);
  assert.equal(h.dialogOpen(), true);

  h.setSave(undefined);
  h.advance(500);
  await turn();
  assert.equal(h.saved().text, "Learner concurrent edit\n\nSection two");
  assert.equal(h.state().dirty, false);
  assert.equal(h.state().error, null);
  h.dismiss();

  // Case 2: concurrent append while replacement save succeeds.
  const holdAppend = deferred<SaveResult>();
  let saveCalls = 0;
  h.setSave(async (text, expected) => {
    saveCalls++;
    if (saveCalls === 1) return holdAppend.promise;
    return { status: "saved", revision: `rev_after_${expected}` };
  });
  const baseBeforeAppend = h.state().text!;
  reviewAnswer(h.ui, h.note, makeSelection("msg_new_2", "Another proposal", signal), "Another proposal");
  h.selectSection(1);
  const accepting2 = h.click("Accept suggestion");
  await turn();

  const appended = h.note.append("Added while saving");
  holdAppend.resolve({ status: "saved", revision: "rev_mid" });
  await Promise.all([accepting2, appended]);

  assert.equal(h.state().text, `${baseBeforeAppend}\n\nAdded while saving`);
  assert.equal(h.state().dirty, false);
  assert.equal(h.writes.at(-1)?.text, `${baseBeforeAppend}\n\nAdded while saving`);
  assert.equal(h.writes.at(-1)?.expected, "rev_mid");
  h.dismiss();

  // Case 3: concurrent edit while replacement save fails.
  const holdFail = deferred<SaveResult>();
  h.setSave(async () => holdFail.promise);
  reviewAnswer(h.ui, h.note, makeSelection("msg_new_3", "Failed proposal", signal), "Failed proposal");
  h.selectSection(1);
  const accepting3 = h.click("Accept suggestion");
  await turn();

  h.note.edit("Kept across failed replacement");
  holdFail.reject(new Error("offline"));
  await accepting3;

  assert.equal(h.state().text, "Kept across failed replacement");
  assert.equal(h.state().dirty, true);
  h.setSave(undefined);
  h.advance(500);
  await turn();
  assert.equal(h.saved().text, "Kept across failed replacement");
  assert.equal(h.state().dirty, false);
  h.dismiss();
  h.offPanel();
});

test("clean note write failure leaves the saved note clean and dismiss writes nothing", async () => {
  const signal = new AbortController().signal;
  const initialText = "Already saved note";
  const h = reviewHarness({ text: initialText, revision: "rev_0" });
  await turn();

  h.setSave(async () => { throw new Error("offline"); });
  reviewAnswer(h.ui, h.note, makeSelection("msg_new", "Proposal", signal), "Proposal");
  h.selectSection(1);
  await h.click("Accept suggestion");

  assert.equal(h.writes.length, 1);
  assert.equal(h.state().text, initialText);
  assert.equal(h.state().dirty, false);
  assert.equal(h.state().error, null);
  assert.match(h.statusText(), /Could not save/);

  await h.click("Dismiss");
  await turn();
  assert.equal(h.writes.length, 1);
  assert.equal(h.saved().text, initialText);
  h.offPanel();
});
