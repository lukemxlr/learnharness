# U5.4 – Plugin-UI-Controls, `openPopover`, `manifest.icon` & `registerTopBarItem`

**Datum:** 25.12.2026
**Branch:** `develop/v0.9.0` (Version unverändert `0.9.0-beta.1`, lokal ohne Commit/Tag/Push)
**Upstream-Referenz:** `v0.9.3` (`0f4252e2`), Commits `#1268` (`a37193d6`), `#1321` (`eaf43bb2`), `#1342` (`894310bc`), `#1408` (`2b48cd99`)

## Ziel & Umfang

Angleichung der verbleibenden Plugin-UI-Schnittstellen aus Upstream `v0.9.3` für maximale Kompatibilität mit `v0.9.x`-Community-Plugins unter Erhalt der Fork-Produktvision (M1–M5, Desktop + iPad-Safari-Touchziele):

1. **12 native Plugin-UI-Controls (`#1268` + `#1408`):**
   - `PluginFocusableWidgetHandle` sowie `mountToggle`, `mountSelect`, `mountSlider`, `mountSegmentedControl`, `mountCheckbox`, `mountInput`, `mountTextarea`, `mountDisclosure`, `mountOptionList`, `mountAnsweredOptions`, `mountConfidencePicker`, `mountConfidenceReadout`.
   - Shared UI-Bausteine (`components/plugin-ui-controls.tsx`, `components/question-option-presentation.tsx`, `ConfidenceControl`/`ConfidenceReadout` in `components/confidence-rail.tsx`, `passiveLinks` in `components/host-markdown.tsx`).
   - App-Menü für `ThinSelect` (`components/settings/controls.tsx`, `components/thin-select-keys.ts`, `components/menu-shell.tsx` unter Erhalt der iPad-`visualViewport`-Logik, `components/plugin-settings-rows.tsx`).
   - Lokale Fokus- und Tastaturansprüche (`claimPluginWidgetKeys` / `isPluginWidgetLocalKey` in `components/plugin-input-focus.ts`, Schutz im `components/question-dock.tsx` gegen versehentliches Abfangen von Pfeil-/Zifferntasten).
2. **Freiform-Popover (`#1321`):**
   - `PluginPopoverProps` & `ctx.ui.openPopover` in `src/core/plugin-ui.ts` und `components/plugin-ui-host.tsx`.
   - `components/anchored-popover.tsx`, `components/anchored-popup-placement.ts`, `insideRef`-Erweiterung in `components/popover-dismiss.ts`.
3. **Manifest-Icons aus dem Host-Lucide-Pack (`#1342`):**
   - `normalizePluginIcon` (`src/core/plugin-icon.ts`), `manifest.icon` in `src/core/plugins.ts` (`parsePluginManifest`, Prerelease-Versionsprüfung für `0.9.0-beta.1` unverändert).
   - `PluginIcon` & `PluginIdentityIcon` (`components/plugin-icon.tsx`), eingebunden in `components/plugin-chrome.tsx`, `components/selection-action-registry.ts`, `components/selection-toolbar.tsx` und `components/settings/plugins-section.tsx`.
   - Core-Plugin-Manifeste ergänzt: `coding-questions` (`code-xml`), `drawing-pad` (`pencil-line`), `flashcards` (`layers`), `rich-code-blocks` (`square-code`).
4. **Kompakte Top-Bar-Steuerelemente (`#1321`):**
   - `PluginTopBarMountContext`, `PluginTopBarItem`, `ctx.registerTopBarItem` in `src/core/plugins.ts` und `components/plugin-manager.ts`.
   - Adaptive Messung, Slot-Exklusivität und gemischtes Overflow-Popover (`AnchoredPopover`) in `components/plugin-chrome.tsx` (unter Erhalt von `PluginSidebarNavItems`, `grid-cols-2` bei 2 Kerneinstiegen und M5-Touchzielen) sowie `surfaceTarget`-Weitergabe in `components/plugin-view.tsx`.

## Bewusst weiterhin ausgelassen

- `registerTranscriptEntryAction` / Transcript Gutter Rail (`#1538`/`#1541`/`#1559`) zum Schutz der M4-Antwortkarten und des M5-iPad-Layouts.
- Community-Katalog bleibt standardmäßig aus (`LH_COMMUNITY_CATALOG=1`).

## Verifikation (Windows, lokal)

| Prüfung | Ergebnis |
|---|---|
| TDD RED → GREEN (`plugin-icon`, `plugin-popover`, `plugin-ui-controls`, `plugin-chrome`) | ✅ 23/23 bestanden |
| 21 Plugin- und UI-Regressions-/Vertragssuiten (inkl. `plugin-api-reference`, `plugin-types`, `plugins-contract`, `keyboard-interaction-routing`, `right-panel-restoration`, `registered-page-windows`, `menu-shell`, `plugin-settings`) | ✅ 261/261 bestanden (2 plattformbedingte Skips) |
| `tests/plugin-selection-actions.test.ts` | ✅ 7/7 bestanden |
| Plugin-SDK (`dist/plugin-sdk` + 4 Plugin-`.sdk`), API-Referenz (25 Seiten), `npm run plugins:build-core` | ✅ Exit 0 |
| `npm run typecheck` (`tsc --noEmit`) | ✅ 0 Fehler |
| `npx eslint` (33 geänderte/neue TS/TSX-Dateien) | ✅ 0 Fehler, 0 Warnungen |
| `git diff --check` | ✅ Sauber |
| `graphify update .` | ✅ Exit 0 (14.892 Knoten, 47.397 Kanten, 346 Communities) |
| Physisches iPad in Safari & Electron-Paket | ⏳ Offen |
