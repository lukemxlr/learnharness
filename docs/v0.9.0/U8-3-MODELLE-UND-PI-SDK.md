# U8.3 – Modelle und Pi-SDK (`1.5.2 → 1.10.0`)

**Stand:** 25.12.2026 · **Branch:** `develop/v0.9.0` (lokal, kein Commit, kein Push, keine Releasefreigabe) · **Upstream-Referenz:** LearnHarness `v0.9.3` (`0f4252e2`)

## 1. Vorher-/Nachher-Vergleich (`1.5.2` vs. `1.10.0`)

Gemäß U8.3-Plan wurden vor dem Upgrade dieselben 24 Kern-Testsuiten (Modellliste, Streaming, Werkzeugaufrufe, Kontextkürzung/Compaction, Wiederaufnahme, Nutzungsabrechnung, Subscription-Bridges, Antigravity-Fortsetzung) auf Pi `1.5.2` als Referenzlauf ausgeführt und anschließend gegen Pi `1.10.0` verglichen:

| Bereich | Pi `1.5.2` (Baseline) | Pi `1.10.0` (nach U8.3) |
|---|---:|---:|
| Modellliste, Keys, Streaming, Tools, Usage, Chat-Flow, Antigravity | ✅ 271/271 bestanden | ✅ 285/285 bestanden (inkl. neuer `#1027`/`#1108`/`#1166`/`#1333`-Tests; 1 `spawnSync`-Timeout unter paralleler CPU-Last isoliert `4/4` grün) |
| Kontextkürzung (`compaction*.test.ts`, 5 Suiten) | ✅ 97/97 bestanden | ✅ 97/97 bestanden |

## 2. Umgesetzte Upstream-Commits

| Upstream-Commit | Bereich | Umsetzung im Fork |
|---|---|---|
| `95bb9171` (#1027) | Pi-Bibliotheken auf `1.7.0` + Qwen-Legacy-Keys | `legacyEnvVar` in `src/core/auth-keys.ts`, `components/settings/keys-section.tsx`, `src/server/keys.ts` (unter Erhalt von `ANTIGRAVITY_PROVIDER`), `src/server/model-catalog.ts`, `src/server/remote-model-catalog.ts`; No-Drift-Test `tests/auth-provider-keys.test.ts` und Qwen-Fallback-Tests aktualisiert |
| `c3d590aa` (#1108) | Remote-Katalog-Compat-Schemas für Pi `1.7.0+` | `mistralCompat` (`supportsStrictMode`), `googleCompat`, `bedrockCompat` sowie Azure/Codex-Responses-Routing in `src/server/remote-model-catalog.ts`; per TDD (RED → GREEN) in `tests/remote-model-catalog.test.ts` verifiziert |
| `3e8b6fa8` (#1166) | Manueller Katalog-Refresh bei leerer Modellsuche | `CATALOG_REFRESH_MESSAGES` in `components/model-catalog.ts` geteilt (unter Erhalt von Antigravity-Discovery & `forceRefreshCatalog`), `emptyAction`-Tastatursteuerung (`↓`/`↑`/Klick) in `components/settings/search-menu-list.tsx` und `components/settings/model-menu.tsx` (unter Erhalt der M5-Touch-Höhen und Antigravity-Billing-Anzeige); `tests/model-menu-catalog-refresh.test.tsx` (4/4) per TDD (RED → GREEN) |
| `021fa98a` (#1333) | Upgrade `@earendil-works/pi-ai` & `@earendil-works/pi-agent-core` auf `1.10.0` | `package.json`, `package-lock.json` sowie die vier Plugin-SDKs/-Lockfiles (`coding-questions`, `drawing-pad`, `rich-code-blocks`, `ui-showcase`) auf `1.10.0` aktualisiert; neue Tests für `gpt-6.2-sol`/`gpt-6.2-astra`/`gpt-6.3-astra`, retired-Model-Schutz (`chat-flow`, `models-settings-repair`, `plugin-inference`, `render-stats-bar`), Anthropic-Beta-Header (`subscription-stream`) und aktualisierte `glm-5.3-flash`-Katalogpreise (`0.105/0.34/0.02` pro 1M, `contextWindow: 1_048_576`) |
| Begleitfix SDK-Typprüfung | `plugins/ui-showcase/tests/api.types.ts` | Nach dem Plugin-SDK-Rebuild die aus U5.1 stammenden `PluginUi`-Methoden (`highlightCode`, `registerEditorTabHandler`) in der `Exclude`-Typprüfung ergänzt (analog Upstream `v0.9.3`) |

## 3. Verifikation (Windows 11, Node 24)

| Prüfung | Ergebnis |
|---|---|
| TDD-RED-Vorprüfung (`#1027`, `#1108`, `#1166`) | ✅ Alle 6 Zielsuiten vor den Produktionsänderungen mit erwarteten Fehlern rot |
| 20 Haupt-Testsuiten (`Pi 1.10.0`) | ✅ 284/285 im Gesamtlauf + `tests/remote-model-catalog.test.ts` 4/4 im isolierten Lauf |
| 5 Compaction-Testsuiten (`Pi 1.10.0`) | ✅ 97/97 bestanden |
| `tests/plugin-types.test.ts` + `npm run plugins:build-core` | ✅ Bestanden (alle 4 Core-Plugins gebaut) |
| `npx eslint` (alle 29 geänderten/neuen U8.3-Dateien) | ✅ 0 Fehler, 0 Warnungen |
| `npm run typecheck` (`tsc --noEmit`) | ✅ 0 Fehler |
| `git diff --check` & `graphify update .` | ✅ Exit 0 |

## 4. Rücknahme und offene Grenzen

- `package.json`, `package-lock.json` und die vier Plugin-Lockfiles lassen sich gemeinsam sauber auf `1.5.2` zurückrollen; es gab keine Datenbank- oder Einstellungsschema-Migration.
- Live-Provider-Anfragen (echte API-Schlüssel/ChatGPT-Abo) sowie Safari auf dem physischen iPad bleiben bis zur gemeinsamen Geräteabnahme offen.
- Keine Versionsänderung, kein Commit, kein Push; Beta 2 bleibt zurückgestellt.
