import type {
  PluginAction,
  PluginActionContext,
  PluginFrontendContext,
  PluginPageWindowRegistration,
  PluginSettingsSchema,
  PluginSidePanelContext,
  PluginSurfaceProps,
  PluginSurfaceTarget,
  PluginWidgetHandle,
} from "learnharness-plugin-api";
import { abortable } from "./abort.ts";
import { exportSheet } from "./capture.ts";
import { PEN } from "./icons.ts";
import { acceptedPoseKeys, parsePoseResponse, retainedPoseKeys } from "./poses.ts";
import { colorError, imageScaleError, parseSettings, type Settings } from "./settings.ts";
import { mountSheet, type InterimCheckIntent, type MountedSheet } from "./sheet.ts";
import { questionKeyForInput, questionKeyForSubmissionTarget, Sheets, type SessionSheet } from "./state.ts";
import { appendDrawing } from "./submission.ts";
import { appPalette } from "./theme.ts";

type SessionAction = Extract<PluginActionContext, { surface: "session" }>;

interface OpenPad {
  session: SessionSheet;
  questionKey: string;
  controller: AbortController;
  handle?: PluginWidgetHandle<PluginSurfaceProps>;
  mounted?: MountedSheet;
  closed: boolean;
}

interface PagePad {
  session: SessionSheet;
  questionKey: string;
  signal: AbortSignal;
  mounted: MountedSheet;
}

export async function activate(ctx: PluginFrontendContext): Promise<() => void> {
  let disposed = false;
  let open: OpenPad | undefined;
  let pageWindow: PluginPageWindowRegistration | undefined;
  const pagePads = new Map<PluginSurfaceTarget, PagePad>();
  const pendingOpens = new WeakSet<PluginSurfaceTarget>();
  let current: Settings | undefined;
  let settings: PluginWidgetHandle<PluginSettingsSchema> | undefined;
  const cleanups: (() => void)[] = [];
  const paletteController = new AbortController();
  const pageSessions = new Map<string, string>();
  const baselineRequested = new WeakSet<SessionSheet>();
  const previewCache = new Map<string, { draftId: number; revision: number; signature: string; imageScale: number; pixelRatio: number; image: Awaited<ReturnType<typeof exportSheet>> }>();
  let hostKey: string | undefined;
  const sheets = new Sheets(
    (reason) => {
      if (disposed || ctx.signal.aborted || reason === "camera" || reason === "tool") return;
      const key = [...sheets.sessions.values()].map(state => `${state.id}:${sheets.pending(state) ? 1 : 0}`).join("|");
      if (key !== hostKey) {
        hostKey = key;
        ctx.refreshActions();
      }
      ctx.refreshSubmissions();
    },
    (state) => {
      if (open?.session === state) close(open);
      for (const [target, pad] of pagePads) if (pad.session === state && !pad.signal.aborted) closeOpening(target);
    },
  );

  function livePagePad(target: PluginSurfaceTarget): PagePad | undefined {
    const pad = pagePads.get(target);
    return pad && !pad.signal.aborted ? pad : undefined;
  }

  function closeOpening(target: PluginSurfaceTarget): void {
    pendingOpens.delete(target);
    pageWindow?.close(target);
  }

  function mountPagePad(container: HTMLElement, context: PluginSidePanelContext): void | (() => void) {
    if (disposed || ctx.signal.aborted || context.signal.aborted) return;
    if (context.surface !== "session") throw new Error("Drawing Pad requires a session view.");
    const { sessionId, kind, surfaceTarget: target, signal, view } = context;
    pendingOpens.delete(target);
    const state = sheets.session(sessionId, kind);
    const questionKey = questionKeyForInput(view.input);
    const path = ctx.app.pathname();
    const mapped = pageSessions.get(path) === sessionId;
    pageSessions.set(path, sessionId);
    sheets.observePoses(state, acceptedPoseKeys(view.messages), !state.posesInitialized, retainedPoseKeys(view.messages));

    let mounted: MountedSheet | undefined;
    const addToAnswer = async () => {
      if (disposed || signal.aborted) return;
      mounted?.flush();
      const captured = sheets.capture(state, questionKey);
      if (!captured) return;
      const png = await exportSheet(captured, signal);
      if (disposed || signal.aborted) return;
      await ctx.stageSubmissionImage(target, {
        mimeType: "image/png",
        data: png.data,
        filename: "drawing.png",
      }, id => sheets.markStaged(captured, id));
      if (!signal.aborted && !disposed) closeOpening(target);
    };
    const interimCheck = view.input.type === "thinking" && typeof ctx.requestInterimCheck === "function"
      ? async (intent: InterimCheckIntent, focusStep?: string) => {
        if (disposed || signal.aborted) return;
        const expectedOccurrence = view.input.type === "thinking" ? view.input.problem.occurrence : undefined;
        mounted?.flush();
        const captured = sheets.capture(state, questionKey);
        if (!captured) return;
        const png = await exportSheet(captured, signal);
        if (disposed || signal.aborted) return;
        await ctx.requestInterimCheck!(target, {
          intent,
          ...(focusStep ? { focusStep } : {}),
          ...(expectedOccurrence ? { occurrence: expectedOccurrence } : {}),
          image: { mimeType: "image/png", data: png.data, filename: "interim-check.png" },
        });
      }
      : undefined;

    mounted = mountSheet(
      container,
      ctx,
      sheets,
      state,
      questionKey,
      view.input,
      signal,
      addToAnswer,
      interimCheck,
    );
    if (signal.aborted || disposed) {
      mounted.dispose();
      return;
    }
    const pad: PagePad = { session: state, questionKey, signal, mounted };
    pagePads.set(target, pad);
    const release = () => {
      mounted?.dispose();
      if (pagePads.get(target) !== pad) return;
      pagePads.delete(target);
    };
    signal.addEventListener("abort", release, { once: true });
    if (!mapped && sheets.pending(state)) ctx.refreshActions();
    return () => {
      signal.removeEventListener("abort", release);
      release();
    };
  }

  function close(pad: OpenPad): void {
    if (pad.closed) return;
    pad.closed = true;
    if (open === pad) open = undefined;
    pad.mounted?.dispose();
    pad.controller.abort();
    pad.handle?.dispose();
  }

  function toggle(context: SessionAction): void {
    if (!context.view) {
      throw new Error("This LearnHarness build does not expose the session view context required by Drawing Pad.");
    }
    if (pageWindow) {
      const target = context.surfaceTarget;
      if (pendingOpens.has(target) || livePagePad(target)) closeOpening(target);
      else {
        pendingOpens.add(target);
        try { pageWindow.open(target); }
        catch (error) { pendingOpens.delete(target); throw error; }
      }
      return;
    }
    const state = sheets.session(context.sessionId, context.kind);
    const questionKey = questionKeyForInput(context.view.input);
    const wasOpen = open?.session === state && open.questionKey === questionKey;
    pageSessions.set(ctx.app.pathname(), state.id);
    sheets.observePoses(state, acceptedPoseKeys(context.view.messages), !state.posesInitialized, retainedPoseKeys(context.view.messages));
    if (wasOpen) {
      if (open) close(open);
      return;
    }
    if (open) close(open);

    const pad: OpenPad = {
      session: state,
      questionKey,
      controller: new AbortController(),
      closed: false,
    };
    open = pad;

    const addToAnswer = async () => {
      if (pad.closed || pad.controller.signal.aborted) return;
      pad.mounted?.flush();
      const captured = sheets.capture(state, questionKey);
      if (!captured) return;
      const png = await exportSheet(captured, pad.controller.signal);
      if (pad.closed || pad.controller.signal.aborted) return;
      await ctx.stageSubmissionImage(context.surfaceTarget, {
        mimeType: "image/png",
        data: png.data,
        filename: "drawing.png",
      }, id => sheets.markStaged(captured, id));
      if (!pad.closed) close(pad);
    };
    const interimCheck = context.view.input.type === "thinking" && typeof ctx.requestInterimCheck === "function"
      ? async (intent: InterimCheckIntent, focusStep?: string) => {
        if (pad.closed || pad.controller.signal.aborted) return;
        const expectedOccurrence = context.view?.input.type === "thinking" ? context.view.input.problem.occurrence : undefined;
        pad.mounted?.flush();
        const captured = sheets.capture(state, questionKey);
        if (!captured) return;
        const png = await exportSheet(captured, pad.controller.signal);
        if (pad.closed || pad.controller.signal.aborted) return;
        await ctx.requestInterimCheck!(context.surfaceTarget, {
          intent,
          ...(focusStep ? { focusStep } : {}),
          ...(expectedOccurrence ? { occurrence: expectedOccurrence } : {}),
          image: { mimeType: "image/png", data: png.data, filename: "interim-check.png" },
        });
      }
      : undefined;

    try {
      pad.handle = ctx.ui.openSurface(
        context.surfaceTarget,
        {
          title: "Drawing pad",
          background: "opaque",
          content(container, signal) {
            if (pad.closed || signal.aborted) return;
            const mounted = mountSheet(
              container,
              ctx,
              sheets,
              state,
              questionKey,
              context.view.input,
              signal,
              addToAnswer,
              interimCheck,
            );
            pad.mounted = mounted;
            return () => {
              mounted.dispose();
              queueMicrotask(() => {
                if (pad.mounted !== mounted) return;
                pad.mounted = undefined;
                close(pad);
              });
            };
          },
          onClose: () => close(pad),
        },
        { signal: pad.controller.signal },
      );
      if (pad.closed) pad.handle.dispose();
    } catch (error) {
      close(pad);
      throw error;
    }
  }

  const action: PluginAction = {
    id: "draw",
    icon: PEN,
    shortcut: { scope: { sessions: ["teaching", "practice"] }, defaultBinding: "mod+shift+d" },
    get name() {
      const id = pageSessions.get(ctx.app.pathname());
      const state = id ? sheets.sessions.get(id) : undefined;
      return state && sheets.pending(state) ? "Draw (unsent)" : "Draw";
    },
    run(context) {
      if (context.surface === "session") toggle(context);
    },
  };

  function editingPad(context: PluginActionContext): MountedSheet | undefined {
    if (disposed || ctx.signal.aborted || context.surface !== "session") return;
    const mounted = livePagePad(context.surfaceTarget)?.mounted ??
      (open && !open.closed && open.session.id === context.sessionId && open.session.kind === context.kind ? open.mounted : undefined);
    return mounted?.canUseEditingShortcuts() ? mounted : undefined;
  }

  const undoAction: PluginAction = {
    id: "undo",
    name: "Undo drawing",
    shortcut: { scope: { sessions: ["teaching", "practice"] }, defaultBinding: "mod+z" },
    disabled: context => !editingPad(context)?.canUndo(),
    run(context) { editingPad(context)?.undo(); },
  };

  const redoAction: PluginAction = {
    id: "redo",
    name: "Redo drawing",
    shortcut: { scope: { sessions: ["teaching", "practice"] }, defaultBinding: "mod+shift+z" },
    disabled: context => !editingPad(context)?.canRedo(),
    run(context) { editingPad(context)?.redo(); },
  };

  const toggleToolsAction: PluginAction = {
    id: "toggle-pen-eraser",
    name: "Toggle pen/eraser",
    shortcut: { scope: { sessions: ["teaching", "practice"] }, defaultBinding: "mod+shift+e" },
    disabled: context => !editingPad(context),
    run(context) { editingPad(context)?.togglePenEraser(); },
  };

  const handAction: PluginAction = {
    id: "hand",
    name: "Hand",
    shortcut: { scope: { sessions: ["teaching", "practice"] }, defaultBinding: "mod+shift+h" },
    disabled: context => !editingPad(context),
    run(context) { editingPad(context)?.selectHand(); },
  };

  const rows = (value: Settings): PluginSettingsSchema["rows"] => [
    ...([
      { key: "darkInkColor", label: "Dark mode ink color" },
      { key: "lightInkColor", label: "Light mode ink color" },
    ] as const).map(({ key, label }) => ({
      key,
      type: "text" as const,
      label,
      value: value[key],
      description: "Six-digit hex color used for default monochrome ink when App paper theme is active.",
      validate: colorError,
      async onChange(color: string) {
        applySettings(await ctx.call("set-ink-color", { [key]: color }));
      },
    })),
    {
      key: "imageScale",
      type: "number",
      label: "Image scale",
      value: value.imageScale,
      min: 0,
      max: 100,
      description: "Export percentage (default 50%). Applied before the fixed 2000 × 2000 pixel cap. Does not change the drawing surface.",
      validate: imageScaleError,
      async onChange(imageScale) {
        applySettings(await ctx.call("set-image-scale", { imageScale }));
      },
    },
  ];

  function applySettings(value: unknown): void {
    if (disposed || ctx.signal.aborted) return;
    const next = parseSettings(value);
    if (current && next.revision <= current.revision) return;
    current = next;
    previewCache.clear();
    sheets.setImageScale(next.imageScale);
    sheets.setAppInkColors(next.darkInkColor, next.lightInkColor);
    if (settings) settings.update({ rows: rows(next) });
    else settings = ctx.registerSettings({ rows: rows(next) });
  }

  let settingsRead: Promise<void> = Promise.resolve();
  function refreshSettings(): Promise<void> {
    settingsRead = settingsRead.catch(() => {}).then(async () => {
      if (!disposed && !ctx.signal.aborted) applySettings(await ctx.call("get-settings"));
    });
    return settingsRead;
  }

  async function refreshPoses(state: SessionSheet, signal: AbortSignal, baseline = false): Promise<void> {
    const ticket = ++state.readTicket;
    const value = await abortable(ctx.call("get-session-poses", { sessionId: state.id }), signal);
    signal.throwIfAborted();
    if (disposed || sheets.sessions.get(state.id) !== state || ticket !== state.readTicket) return;
    const parked = (value as { parked?: unknown } | null)?.parked;
    sheets.observePoses(state, parsePoseResponse(value, state.id), baseline || !state.posesInitialized, Array.isArray(parked) ? parked : []);
  }

  function ensurePracticeBaseline(state: SessionSheet): void {
    if (state.kind !== "practice" || state.posesInitialized || baselineRequested.has(state)) return;
    baselineRequested.add(state);
    queueMicrotask(() => {
      if (disposed || ctx.signal.aborted || state.posesInitialized || sheets.sessions.get(state.id) !== state) return;
      void refreshPoses(state, ctx.signal, true).catch(report);
    });
  }

  const report = (error: unknown) => {
    if (!disposed && !ctx.signal.aborted) console.error("Drawing Pad resync failed; retaining existing work.", error);
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    paletteController.abort();
    if (open) close(open);
    for (const cleanup of cleanups.splice(0)) cleanup();
    settings?.dispose();
    sheets.dispose();
    previewCache.clear();
    pagePads.clear();
    pageSessions.clear();
  };

  ctx.cleanup(dispose);

  cleanups.push(
    ctx.onNotification(event => {
      if (event.pluginId === ctx.manifest.id && event.topic === "settings-changed") applySettings(event.data);
    }),
  );

  cleanups.push(
    ctx.onAppEvent(event => {
      if (event.type !== "turn-settled" && event.type !== "record-changed") return;
      const state = sheets.sessions.get(event.chatId);
      if (state?.kind === "practice") void refreshPoses(state, ctx.signal).catch(report);
    }),
  );

  cleanups.push(
    ctx.onResync(() => {
      void refreshSettings().catch(report);
      for (const state of sheets.sessions.values()) {
        if (state.kind === "practice") void refreshPoses(state, ctx.signal).catch(report);
      }
    }),
  );

  if (typeof document !== "undefined" && typeof MutationObserver !== "undefined") {
    let lastPaletteKey = appPalette().key;
    const observer = new MutationObserver(() => {
      const nextKey = appPalette().key;
      if (nextKey !== lastPaletteKey) {
        lastPaletteKey = nextKey;
        open?.mounted?.refresh();
        for (const pad of pagePads.values()) if (!pad.signal.aborted) pad.mounted.refresh();
        ctx.refreshActions();
      }
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "style"] });
    cleanups.push(() => observer.disconnect());
  }

  try {
    await refreshSettings();
    if (disposed || ctx.signal.aborted) return dispose;
    if (typeof ctx.registerPageWindow === "function") {
      const registration = ctx.registerPageWindow({
        id: "drawing-pad",
        title: "Drawing pad",
        presentation: "surface",
        background: "opaque",
        dockable: true,
        mount: mountPagePad,
      });
      if (typeof registration.close === "function") {
        pageWindow = registration;
        cleanups.push(() => registration.dispose());
      } else {
        registration.dispose();
      }
    }
    cleanups.push(ctx.registerAction(action));
    cleanups.push(ctx.registerAction(undoAction));
    cleanups.push(ctx.registerAction(redoAction));
    cleanups.push(ctx.registerAction(toggleToolsAction));
    cleanups.push(ctx.registerAction(handAction));
    cleanups.push(ctx.placeAction({ id: "draw", actionId: "draw", location: "top-bar", sessions: ["teaching", "practice"] }));

    // Conscious sheet submission (B05): visibly preselect drawn sheets on
    // tasks/questions, honor persistent opt-out, avoid duplicating staged
    // snapshots, and keep Preview byte-identical to Submit.
    const flushLiveSheet = (sessionId: string, questionKey: string) => {
      if (open && !open.closed && open.session.id === sessionId && open.questionKey === questionKey) {
        open.mounted?.flush();
      }
      for (const pad of pagePads.values()) {
        if (!pad.signal.aborted && pad.session.id === sessionId && pad.questionKey === questionKey) {
          pad.mounted.flush();
        }
      }
    };
    const previewCacheKey = (sessionId: string, questionKey: string) => `${sessionId}\0${questionKey}`;
    // Only docks that expose visible sheet status, opt-out, and preview participate in B05 auto-inclusion.
    const isConsciousTarget = (target: { type: string }) => target.type === "thinking" || target.type === "answer";
    cleanups.push(
      ctx.registerSubmissionInterceptor({
        id: "drawing-draft-cleanup",
        priority: 0,
        hasPendingInput(target) {
          if (disposed || ctx.signal.aborted || !isConsciousTarget(target)) return false;
          // Select-mode questions still require a chosen option, Other, or "I don't know".
          if (target.type === "answer" && target.question.mode !== "text") return false;
          const state = sheets.session(target.sessionId, target.sessionKind);
          const key = questionKeyForSubmissionTarget(target);
          if (target.type === "thinking") ensurePracticeBaseline(state);
          return sheets.submissionStatus(state, key, target.stagedAttachmentIds)?.included === true;
        },
        describePendingInput(target) {
          if (disposed || ctx.signal.aborted || !isConsciousTarget(target)) return null;
          const state = sheets.session(target.sessionId, target.sessionKind);
          const key = questionKeyForSubmissionTarget(target);
          if (target.type === "thinking") ensurePracticeBaseline(state);
          const status = sheets.submissionStatus(state, key, target.stagedAttachmentIds);
          if (!status) return null;
          return {
            label: "Drawing sheet",
            included: status.included,
            ...(status.status ? { status: status.status } : {}),
            ...(status.staleStagedAttachmentIds ? { staleStagedAttachmentIds: status.staleStagedAttachmentIds } : {}),
            setIncluded(included: boolean) {
              if (disposed || ctx.signal.aborted) return;
              previewCache.delete(previewCacheKey(target.sessionId, key));
              sheets.setIncluded(state, key, included);
            },
            async previewImage(signal: AbortSignal) {
              if (disposed || ctx.signal.aborted || signal.aborted) return null;
              flushLiveSheet(target.sessionId, key);
              const latestStatus = sheets.submissionStatus(state, key, target.stagedAttachmentIds);
              if (!latestStatus?.included) return null;
              const captured = sheets.capture(state, key);
              if (!captured) return null;
              const png = await exportSheet(captured, signal);
              if (disposed || ctx.signal.aborted || signal.aborted) return null;
              previewCache.set(previewCacheKey(target.sessionId, key), {
                draftId: captured.draft.id,
                revision: captured.draft.revision,
                signature: captured.signature,
                imageScale: captured.imageScale,
                pixelRatio: captured.draft.pixelRatio,
                image: png,
              });
              return png;
            },
            async captureFullSheet(signal: AbortSignal) {
              if (disposed || ctx.signal.aborted || signal.aborted) return null;
              flushLiveSheet(target.sessionId, key);
              const captured = sheets.capture(state, key);
              if (!captured) return null;
              const png = await exportSheet(captured, signal);
              if (disposed || ctx.signal.aborted || signal.aborted) return null;
              return png;
            },
          };
        },
        onStagedAttachmentRemoved(target, attachmentId) {
          if (disposed || ctx.signal.aborted) return;
          const state = sheets.session(target.sessionId, target.sessionKind);
          const key = questionKeyForSubmissionTarget(target);
          previewCache.delete(previewCacheKey(target.sessionId, key));
          sheets.markStagedRemoved(state, key, attachmentId, target.stagedAttachmentIds);
        },
        async intercept(input, subContext) {
          const key = questionKeyForSubmissionTarget(subContext);
          if (!isConsciousTarget(subContext)) {
            subContext.onAccepted(() => {
              if (!disposed && !ctx.signal.aborted) {
                sheets.accepted(subContext.sessionId, key, subContext.acceptedAttachmentIds);
              }
            });
            return;
          }
          const state = sheets.session(subContext.sessionId, subContext.sessionKind);
          if (subContext.type === "thinking") ensurePracticeBaseline(state);
          flushLiveSheet(subContext.sessionId, key);
          const status = sheets.submissionStatus(state, key, subContext.stagedAttachmentIds);
          if (!status?.included) {
            subContext.onAccepted(() => {
              if (!disposed && !ctx.signal.aborted) {
                sheets.accepted(subContext.sessionId, key, subContext.acceptedAttachmentIds);
              }
            });
            return;
          }
          const captured = sheets.capture(state, key);
          if (!captured) return;
          const cacheKey = previewCacheKey(subContext.sessionId, key);
          const cached = previewCache.get(cacheKey);
          previewCache.delete(cacheKey);
          const png = cached &&
            cached.draftId === captured.draft.id &&
            cached.revision === captured.draft.revision &&
            cached.signature === captured.signature &&
            cached.imageScale === captured.imageScale &&
            cached.pixelRatio === captured.draft.pixelRatio
            ? cached.image
            : await exportSheet(captured, subContext.signal);
          if (disposed || ctx.signal.aborted || subContext.signal.aborted) return;
          subContext.onAccepted(() => {
            if (!disposed && !ctx.signal.aborted) {
              sheets.acceptedSubmitted(subContext.sessionId, key, captured, subContext.acceptedAttachmentIds);
            }
          });
          return appendDrawing(input, png);
        },
      }),
    );
  } catch (error) {
    dispose();
    throw error;
  }

  return dispose;
}
