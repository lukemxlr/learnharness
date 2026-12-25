# U5.3 · Gemeinsames Right Panel, Floating Windows, Demos & anheftbares Drawing Pad (sowie Wave 1)

Stand 25.12.2026 · Branch `develop/v0.9.0` (lokal, ohne Commit/Tag/Release) · Referenz Upstream `v0.9.3` (`0f4252e2`)

## Umfang

### Wave 1 (vorab umgesetzt und verifiziert)
- **Claude Code MCP Tool-Replay (`#1507`):** Wiederherstellung von MCP-Toolaufrufen im Transcript- und Stream-Replay (`src/agent/claude-code/{tool-bridge,transcript,stream}.ts`, `docs/claude-code.md`).
- **Graph-Seeding neben Nachbarn (`#1524`):** Neue Propositions-Knoten starten in `src/core/layout.ts` direkt neben verbundenen Nachbarn statt am Ursprung.
- **Vorschau gespeicherter `read`-Bilder im Tool-Trace (`#1498`):** Gespeicherte Lesebilder werden im Tool-Call-Trace klickbar angezeigt (`components/stored-read-images.ts`, `components/session-core.ts`, `components/artifacts/tool-call-card.tsx`, `components/submitted-images.tsx`, `components/session-overlay.tsx`) unter vollem Erhalt von M2/A05 `SaveToLibraryButton` und iPad-`pinchGraphView`.

### U5.3 – Gemeinsames Right Panel, Floating Windows, Demos & Drawing Pad
- **Shared Right Panel & Floating Windows (`#1321`, `#1456`, `#1542`, `#1619`):**
  - Gemeinsamer rechter Companion-Split (`components/right-panel.tsx`, `right-panel-state.ts`, `right-panel-layout.ts`, `right-panel-tabs.tsx`, `right-panel-restoration.ts`), wiederherstellbare Layout-Präferenzen inkl. Electron-IPC (`electron/right-panel-layout-codec.cjs`, `electron/ui-preferences.cjs`, `electron/window-expansion.cjs`, `electron/preload.cjs`, `electron/main.cjs`), Tastaturkürzel (`mod+shift+b`, `mod+w`, Escape im fokussierten Panel) und Fractional-Zoom-Fix (`#1619`).
  - Erweiterte Plugin-UI-API (`src/core/plugin-ui.ts`, `src/core/plugins.ts`, `components/plugin-manager.ts`, `components/plugin-ui-host.tsx`, `components/registered-page-windows.ts`): `openFloatingWindow`, `openSidePanel`, `PluginDockableWidgetOptions` (`dockable: true`), `registerPageWindow` (mit `close(target?)`) und `registerSidePanel` im echten Right Panel.
  - Eingebunden in alle vier Host-Seiten (`components/chat.tsx`, `components/home.tsx`, `components/new-session.tsx`, `components/plugin-view.tsx`) unter Erhalt aller Fork-Funktionen (M1 `SessionMemoryPanel`, M2 `SessionLibraryControl` / `LibraryPicker`, M3 `FlashcardLink`, M5 Touch-Ziele und `Today`-Link).
  - Nebenfragen (`SideThreadPopover` / `SideThreadPanel`) und Live-Lernplan (`SessionPlanPopup`) lassen sich direkt ins Right Panel anheften und bei Rückkehr ohne Fokusklau wiederherstellen.
- **Interaktive Demos im Right Panel (`#1609`):**
  - Kompakte Demo-Vorschau im Verlauf (`components/artifacts/demo-card.tsx`, `components/artifacts/steer-card.tsx`, `components/demo-transcript.ts`, `components/session-core.ts`), Öffnen im Right Panel und nahtloses Wechseln zwischen Right Panel und Inline-Ansicht inkl. Replay-Stabilität.
- **Anheftbares Drawing Pad (`#1651`):**
  - `plugins/drawing-pad/src/main.ts` registriert sich über `ctx.registerPageWindow({ id: "drawing-pad", title: "Drawing pad", presentation: "surface", background: "opaque", dockable: true, mount })` mit sauberem Fallback für ältere Hosts.
  - Sämtliche Fork-Erweiterungen des Drawing Pads bleiben vollständig erhalten (Apple Pencil Option A Palm Rejection, 2-Finger-Pinch-Zoom, Karoraster, Paper-Themes, Redo, `stageSubmissionImage` „Add to Answer“).
- **Bewusst ausgelassen (gemäß Produktvision):**
  - Transcript-Gutter-Rail / `registerTranscriptEntryAction` (`#1538`, `#1541`, `#1559`) bewusst nicht übernommen, um M4-Antwortkarten und M5-iPad-Layout ruhig zu halten.
  - Community-Katalog bleibt standardmäßig aus (`LH_COMMUNITY_CATALOG=1` opt-in).

## Nachweise

- **Neue U5.3-Testsuiten (60/60 bestanden):**
  - `tests/right-panel-layout.test.ts` (13/13)
  - `tests/desktop-ui-preferences.test.ts` (7/7)
  - `tests/right-panel-restoration.test.tsx` (5/5)
  - `tests/registered-page-windows.test.tsx` (9/9)
  - `tests/demo-panel.test.tsx` (12/12)
  - `tests/native-panel-restoration.test.tsx` (14/14)
- **Regressionstests (alle grün):**
  - `tests/demos.test.tsx`, `tests/plugin-surface-targets.test.ts`, `tests/plugin-session-surfaces.test.tsx`, `tests/plugin-frontend.test.tsx`, `tests/side-thread-float.test.ts`, `tests/use-side-thread.test.ts`, `tests/side-thread-stream.test.tsx`, `tests/keyboard-interaction-routing.test.tsx`
  - `tests/plugin-api-reference.test.ts` & `tests/plugin-types.test.ts` (25 regenerierte API-Referenzseiten synchron mit dem SDK)
  - `plugins/drawing-pad`: **83/83** Tests inkl. `registerPageWindow`-Pinning-Vertrag
- **Qualitätstore:** `npm run plugins:build-core` (0), `npm run typecheck` (`tsc --noEmit`: 0 Fehler), `npx eslint` auf allen 45 geänderten/neuen Dateien (0 Fehler), `git diff --check` (0), `graphify update .` aktualisiert.
- **Offen:** Live-Prüfung am PC und über lokales WLAN in Safari auf dem physischen iPad (inkl. Apple Pencil, Touch-Pinch, Right-Panel-Breite/Umbruch). Keine Versionsänderung, kein Commit, kein Push, keine Releasefreigabe.
