import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import type {
  PluginAction,
  PluginActionContext,
  PluginActionPlacement,
  PluginFrontendContext,
  PluginNotification,
  PluginSettingsSchema,
  PluginStagedImageInput,
  PluginSubmissionInterceptor,
  PluginSurfaceProps,
} from "learnharness-plugin-api";
import { activate } from "../src/main.ts";
function fixture() {
  const signal = new AbortController();
  const notifications = new Set<(event: PluginNotification) => void>();
  const events = new Set<(event: unknown) => void>();
  const resyncs = new Set<() => void>();
  const actions = new Map<string, PluginAction>();
  const placements: PluginActionPlacement[] = [];
  const interceptors: PluginSubmissionInterceptor[] = [];
  const staged: { target: unknown; image: PluginStagedImageInput }[] = [];
  let schema: PluginSettingsSchema | undefined;
  let surface: PluginSurfaceProps | undefined;
  let closes = 0;
  let disposedSettings = 0;
  let saved = { revision: 0, darkInkColor: "#ffffff", lightInkColor: "#000000", imageScale: 50 };
  const calls: { name: string; value: unknown }[] = [];
  let read: () => unknown | Promise<unknown> = () => ({ ...saved });

  const ctx = {
    manifest: { id: "drawing-pad" },
    signal: signal.signal,
    cleanup() {},
    registerAction(action: PluginAction) {
      actions.set(action.id, action);
      return () => { actions.delete(action.id); };
    },
    placeAction(placement: PluginActionPlacement) {
      placements.push(placement);
      return () => {
        const idx = placements.indexOf(placement);
        if (idx >= 0) placements.splice(idx, 1);
      };
    },
    registerSubmissionInterceptor(def: PluginSubmissionInterceptor) {
      interceptors.push(def);
      return () => {
        const idx = interceptors.indexOf(def);
        if (idx >= 0) interceptors.splice(idx, 1);
      };
    },
    refreshActions() {},
    refreshSubmissions() {},
    async stageSubmissionImage(target: unknown, image: PluginStagedImageInput) {
      staged.push({ target, image });
    },
    registerSettings(value: PluginSettingsSchema) {
      schema = value;
      return {
        update(next: PluginSettingsSchema) { schema = next; },
        dispose() { disposedSettings++; schema = undefined; },
      };
    },
    async call(name: string, value: unknown) {
      calls.push({ name, value });
      if (name === "get-settings") return await read();
      if (name === "set-ink-color" || name === "set-image-scale") {
        saved = { ...saved, ...(value as Partial<typeof saved>), revision: saved.revision + 1 };
        return { ...saved };
      }
      throw new Error(name);
    },
    onNotification(fn: (event: PluginNotification) => void) { notifications.add(fn); return () => notifications.delete(fn); },
    onAppEvent(fn: (event: unknown) => void) { events.add(fn); return () => events.delete(fn); },
    onResync(fn: () => void) { resyncs.add(fn); return () => resyncs.delete(fn); },
    app: { pathname: () => "/opaque-path" },
    ui: {
      openSurface(_target: unknown, props: PluginSurfaceProps) {
        surface = props;
        return { update() {}, dispose() { closes++; surface = undefined; } };
      },
    },
  } as unknown as PluginFrontendContext;

  return {
    ctx,
    actions,
    placements,
    interceptors,
    staged,
    signal,
    notifications,
    events,
    resyncs,
    calls,
    schema: () => schema,
    surface: () => surface,
    closes: () => closes,
    disposedSettings: () => disposedSettings,
    setRead(fn: typeof read) { read = fn; },
    notify(value: unknown) {
      for (const fn of notifications) fn({ pluginId: "drawing-pad", topic: "settings-changed", data: value });
    },
  };
}

it("places top-bar action with id 'draw' (drawing-pad/draw) and registers settings", async () => {
  const f = fixture();
  const off = await activate(f.ctx);
  try {
    assert.equal(f.actions.get("draw")!.name, "Draw");
    assert.deepEqual(f.placements, [
      { id: "draw", actionId: "draw", location: "top-bar", sessions: ["teaching", "practice"] },
    ]);
    assert.equal(f.schema()!.rows.length, 3);
    assert.deepEqual(
      f.schema()!.rows.map(row => [row.type, row.label, row.value]),
      [
        ["text", "Dark mode ink color", "#ffffff"],
        ["text", "Light mode ink color", "#000000"],
        ["number", "Image scale", 50],
      ],
    );
    for (const [index, key, color] of [[0, "darkInkColor", "#123456"], [1, "lightInkColor", "#abcdef"]] as const) {
      const row = f.schema()!.rows[index]!;
      assert.ok(row.validate?.("invalid" as never));
      assert.equal(row.validate?.(color as never), undefined);
      await row.onChange(color as never);
      assert.deepEqual(f.calls.at(-1), { name: "set-ink-color", value: { [key]: color } });
      assert.equal(f.schema()!.rows[index]!.value, color);
    }
    const scale = f.schema()!.rows[2]!;
    assert.ok(scale.validate?.(0 as never));
    assert.equal(scale.validate?.(25 as never), undefined);
    await scale.onChange(25 as never);
    assert.equal(f.schema()!.rows[2]!.value, 25);
  } finally {
    off();
  }
});

it("submission observer never silently attaches images or alters submissions", async () => {
  const f = fixture();
  const off = await activate(f.ctx);
  try {
    assert.equal(f.interceptors.length, 1);
    const obs = f.interceptors[0]!;
    assert.equal(obs.hasPendingInput?.({ type: "text", sessionId: "a", sessionKind: "teaching", surfaceTarget: {} as never, channels: ["content"] }), false);
    const acceptedCallbacks: (() => void | Promise<void>)[] = [];
    const input = { type: "text", content: { text: "hello", images: [] } } as const;
    const out = await obs.intercept(input, {
      type: "text",
      sessionId: "a",
      sessionKind: "teaching",
      surfaceTarget: {} as never,
      channels: ["content"],
      messages: [],
      signal: new AbortController().signal,
      onAccepted(fn) { acceptedCallbacks.push(fn); },
    });
    assert.equal(out, undefined);
    assert.equal(acceptedCallbacks.length, 1);
  } finally {
    off();
  }
});

it("older settings notifications/reads cannot replace a newer accepted value", async () => {
  const f = fixture();
  const off = await activate(f.ctx);
  try {
    f.notify({ revision: 2, darkInkColor: "#123456", lightInkColor: "#abcdef", imageScale: 25 });
    f.notify({ revision: 1, darkInkColor: "#000000", lightInkColor: "#ffffff", imageScale: 100 });
    assert.deepEqual(f.schema()!.rows.map(row => row.value), ["#123456", "#abcdef", 25]);
    f.setRead(() => ({ revision: 0, darkInkColor: "#ffffff", lightInkColor: "#000000", imageScale: 50 }));
    for (const fn of f.resyncs) fn();
    await new Promise<void>(resolve => queueMicrotask(resolve));
    assert.deepEqual(f.schema()!.rows.map(row => row.value), ["#123456", "#abcdef", 25]);
  } finally {
    off();
  }
});

it("declares approved session shortcuts including redo and toggles surface cleanly", async () => {
  const f = fixture();
  const off = await activate(f.ctx);
  try {
    const draw = f.actions.get("draw")!;
    const undo = f.actions.get("undo")!;
    const redo = f.actions.get("redo")!;
    const toggle = f.actions.get("toggle-pen-eraser")!;
    const hand = f.actions.get("hand")!;
    assert.deepEqual(draw.shortcut, { scope: { sessions: ["teaching", "practice"] }, defaultBinding: "mod+shift+d" });
    assert.deepEqual(undo.shortcut, { scope: { sessions: ["teaching", "practice"] }, defaultBinding: "mod+z" });
    assert.deepEqual(redo.shortcut, { scope: { sessions: ["teaching", "practice"] }, defaultBinding: "mod+shift+z" });
    assert.deepEqual(toggle.shortcut, { scope: { sessions: ["teaching", "practice"] }, defaultBinding: "mod+shift+e" });
    assert.deepEqual(hand.shortcut, { scope: { sessions: ["teaching", "practice"] }, defaultBinding: "mod+shift+h" });

    const context = {
      placement: "keyboard",
      surface: "session",
      sessionId: "a",
      kind: "teaching",
      surfaceTarget: {},
      view: { messages: [], input: { type: "unavailable", expanded: false, revealed: false } },
    } as unknown as PluginActionContext;
    const disabled = undo.disabled as (context: PluginActionContext) => boolean;
    assert.equal((toggle.disabled as (context: PluginActionContext) => boolean)(context), true);
    assert.equal((redo.disabled as (context: PluginActionContext) => boolean)(context), true);
    assert.equal((hand.disabled as (context: PluginActionContext) => boolean)(context), true);
    assert.equal(disabled(context), true);

    await draw.run(context);
    assert.equal(f.surface()?.title, "Drawing pad");
    assert.equal(disabled(context), true, "an unmounted/not-ready surface cannot claim drawing Undo");
    await draw.run(context);
    assert.equal(f.surface(), undefined);
    assert.equal(f.closes(), 1);
    assert.equal(disabled({ placement: "keyboard", surface: "app", pathname: "/" }), true);
  } finally {
    off();
  }
});

it("disposal removes registrations/listeners exactly once", async () => {
  const f = fixture();
  const off = await activate(f.ctx);
  off();
  off();
  assert.equal(f.actions.size, 0);
  assert.equal(f.placements.length, 0);
  assert.equal(f.interceptors.length, 0);
  assert.equal(f.notifications.size, 0);
  assert.equal(f.events.size, 0);
  assert.equal(f.resyncs.size, 0);
  assert.equal(f.disposedSettings(), 1);
});

it("late initial settings after activation cancellation cannot create UI registrations", async () => {
  const f = fixture();
  let finish!: (value: unknown) => void;
  f.setRead(() => new Promise(resolve => { finish = resolve; }));
  const activating = activate(f.ctx);
  await new Promise<void>(resolve => queueMicrotask(resolve));
  f.signal.abort();
  finish({ revision: 0, darkInkColor: "#ffffff", lightInkColor: "#000000", imageScale: 50 });
  const off = await activating;
  assert.equal(f.actions.size, 0);
  assert.equal(f.schema(), undefined);
  off();
});

it("scopes .drawing-pad-root in its own stacking context below the host Close button", () => {
  const stylesPath = fileURLToPath(new URL("../src/styles.css", import.meta.url));
  const css = fs.readFileSync(stylesPath, "utf8");
  const match = css.match(/\.drawing-pad-root\s*\{([^}]*)\}/);
  assert.ok(match, "expected .drawing-pad-root rule in src/styles.css");
  const body = match[1]!;
  assert.match(body, /\bisolation\s*:\s*isolate\s*;/, ".drawing-pad-root must set isolation: isolate");
  assert.match(body, /\bz-index\s*:\s*0\s*;/, ".drawing-pad-root must set z-index: 0");
});

it("registers a dockable surface page window when host supports registerPageWindow with close", async () => {
  const f = fixture();
  let registered: Record<string, unknown> | undefined;
  const opens: unknown[] = [];
  const closes: unknown[] = [];
  let disposedWindow = 0;
  (f.ctx as unknown as Record<string, unknown>).registerPageWindow = (def: Record<string, unknown>) => {
    registered = def;
    return {
      open(target: unknown) { opens.push(target); return { dispose() {} }; },
      close(target: unknown) { closes.push(target); },
      dispose() { disposedWindow++; },
    };
  };
  const off = await activate(f.ctx);
  try {
    assert.ok(registered);
    assert.equal(registered.id, "drawing-pad");
    assert.equal(registered.presentation, "surface");
    assert.equal(registered.background, "opaque");
    assert.equal(registered.dockable, true);
    const draw = f.actions.get("draw")!;
    const target = {} as PluginActionContext & { surfaceTarget: unknown };
    const context = {
      placement: "top-bar", surface: "session", sessionId: "s1", kind: "teaching",
      surfaceTarget: target, view: { messages: [], input: { type: "text" } },
    } as unknown as PluginActionContext;
    await draw.run(context);
    assert.deepEqual(opens, [target]);
    assert.equal(f.surface(), undefined, "uses registered page window instead of ad hoc openSurface");
    await draw.run(context);
    assert.deepEqual(closes, [target]);
  } finally {
    off();
  }
  assert.equal(disposedWindow, 1);
});

it("B05: never enables submit without option on select-mode questions and never silently attaches on plugin docks", async () => {
  const prevStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const store = new Map<string, string>();
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      get length() { return store.size; },
      key: (i: number) => [...store.keys()][i] ?? null,
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); },
    },
  });
  const f = fixture();
  const off = await activate(f.ctx);
  try {
    const obs = f.interceptors[0]!;
    const occ = { messageId: "m1", contentIndex: 0, toolCallId: "q-mc", toolName: "quiz" };
    const key = JSON.stringify([occ.messageId, occ.contentIndex, occ.toolCallId, occ.toolName]);
    store.set(`lh:drawing-pad:draft:v1:s-b05:${key}`, JSON.stringify({
      version: 1,
      strokes: [{ tool: "pen", color: "auto", width: 2.5, points: [{ x: 0, y: 0, pressure: 0.5 }, { x: 20, y: 20, pressure: 0.5 }] }],
      redoStack: [],
      paperTheme: "app",
      grid: false,
      pan: { x: 0, y: 0 },
      zoom: 1,
      updatedAt: Date.now(),
    }));
    const mcTarget = {
      type: "answer" as const,
      sessionId: "s-b05",
      sessionKind: "teaching" as const,
      surfaceTarget: {} as never,
      channels: ["answer", "thinking"] as const,
      question: {
        id: "q-mc",
        kind: "quiz" as const,
        question: "Pick one",
        mode: "single-select" as const,
        options: [{ value: "a", label: "A" }],
        occurrence: occ,
      },
    };
    assert.equal(obs.hasPendingInput?.(mcTarget), false, "select-mode question still requires an option choice");
    assert.equal(obs.describePendingInput?.(mcTarget)?.included, true, "sheet remains visibly preselected and excludable");

    const pluginProbOcc = { messageId: "m2", contentIndex: 0, toolCallId: "pp-1", toolName: "plugin_problem" };
    const ppKey = JSON.stringify([pluginProbOcc.messageId, pluginProbOcc.contentIndex, pluginProbOcc.toolCallId, pluginProbOcc.toolName]);
    store.set(`lh:drawing-pad:draft:v1:s-b05:${ppKey}`, store.get(`lh:drawing-pad:draft:v1:s-b05:${key}`)!);
    const ppTarget = {
      type: "plugin-problem-submission" as const,
      sessionId: "s-b05",
      sessionKind: "practice" as const,
      surfaceTarget: {} as never,
      channels: ["submission", "thinking"] as const,
      problem: { problemId: "pp-1", occurrence: pluginProbOcc, pluginId: "coding", typeId: "code", contractVersion: 1, label: "Code", statement: "Solve" },
    };
    assert.equal(obs.hasPendingInput?.(ppTarget), false);
    assert.equal(obs.describePendingInput?.(ppTarget), null);
    const out = await obs.intercept(
      { type: "plugin-problem-submission", submission: "code", submissionImages: [], thinking: { text: "", images: [] } },
      { ...ppTarget, messages: [], signal: new AbortController().signal, onAccepted() {} },
    );
    assert.equal(out, undefined, "plugin dock without visible sheet bar must never silently attach ink");

    // I-New-1: Resumed parked practice problem p1 after reload with pose history [p1, p2] and parked=[] must NOT lose p1's draft on baseline sync or pad open, while genuinely new pose p3 clears it.
    const p1Occ = { messageId: "mp1", contentIndex: 0, toolCallId: "p1", toolName: "problem" };
    const p2Occ = { messageId: "mp2", contentIndex: 0, toolCallId: "p2", toolName: "problem" };
    const p3Occ = { messageId: "mp3", contentIndex: 0, toolCallId: "p3", toolName: "problem" };
    const p1Key = JSON.stringify([p1Occ.messageId, p1Occ.contentIndex, p1Occ.toolCallId, p1Occ.toolName]);
    const p2Key = JSON.stringify([p2Occ.messageId, p2Occ.contentIndex, p2Occ.toolCallId, p2Occ.toolName]);
    const p3Key = JSON.stringify([p3Occ.messageId, p3Occ.contentIndex, p3Occ.toolCallId, p3Occ.toolName]);
    store.set(`lh:drawing-pad:draft:v1:s-resumed:${p1Key}`, JSON.stringify({
      version: 1,
      strokes: [{ tool: "pen", color: "auto", width: 2.5, points: [{ x: 0, y: 0, pressure: 0.5 }, { x: 15, y: 15, pressure: 0.5 }] }],
      redoStack: [],
      paperTheme: "app",
      grid: false,
      pan: { x: 0, y: 0 },
      zoom: 1,
      excluded: true,
      excludedSignature: "old-sig",
      updatedAt: Date.now(),
    }));
    let serverPoses = [p1Key, p2Key];
    const origCall = f.ctx.call;
    (f.ctx as unknown as { call: (name: string, value?: unknown) => Promise<unknown> }).call = async (name: string, value?: unknown) => {
      if (name === "get-session-poses") return { sessionId: "s-resumed", poses: serverPoses, parked: [] };
      return origCall(name, value);
    };
    const p1Target = {
      type: "thinking" as const,
      sessionId: "s-resumed",
      sessionKind: "practice" as const,
      surfaceTarget: {} as never,
      channels: ["content"] as const,
      problem: { occurrence: p1Occ, statement: "Resumed P1" },
    };
    assert.equal(obs.describePendingInput?.(p1Target)?.included, false);
    for (let i = 0; i < 6; i++) await Promise.resolve();
    // Baseline pose sync observed [p1, p2] without deleting p1's draft or opt-out.
    assert.equal(obs.describePendingInput?.(p1Target)?.included, false);
    assert.ok(store.has(`lh:drawing-pad:draft:v1:s-resumed:${p1Key}`));
    // Subsequent genuinely new pose p3 clears unparked p1's draft.
    serverPoses = [p1Key, p2Key, p3Key];
    for (const fn of f.events) fn({ type: "turn-settled", chatId: "s-resumed" });
    for (let i = 0; i < 6; i++) await Promise.resolve();
    assert.equal(store.has(`lh:drawing-pad:draft:v1:s-resumed:${p1Key}`), false);
    assert.equal(obs.describePendingInput?.(p1Target), null);
  } finally {
    off();
    if (prevStorage) Object.defineProperty(globalThis, "localStorage", prevStorage);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
});
