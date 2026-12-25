# U8.2 – Alltag auf beiden Geräten

**Stand:** 24.12.2026 · **Branch:** `develop/v0.9.0` (lokal, kein Commit, kein Push, keine Releasefreigabe) · **Upstream-Referenz:** LearnHarness `v0.9.3` (`0f4252e2`)

## 1. Bewertung und Umsetzung aller acht U8.2-Commits

Gemäß U8.2-Regel (*„Nur bestätigte Fehler beheben“*) wurden alle acht Upstream-Commits zuerst gegen den Fork geprüft:

| Upstream-Commit | Bereich | Befund im Fork | Entscheidung |
|---|---|---|---|
| `bc24ff5fe` (#1124) | Gescannte PDFs (`pdf.js` WASM-Decoder) | ✅ Reproduziert: CCITT-Scan wurde weiß/leer gerendert | **Behoben** (`pdf-ops.ts`, `headless.ts`, `next.config.ts`, `scripts/build-server.mjs`) |
| `bf1201991` (#1397) | Enge Nebenfrage über hohem Dock | ✅ Reproduziert: `placeSideThread` kollabierte auf 96 px statt 160 px; Pin-Modus ging beim Schließen verloren | **Behoben** (`side-thread-float.ts`, `side-thread.tsx`, `use-side-thread.ts`, `chat.tsx`) |
| `d5f5111c0` (#1511) | Abgeschlossene Hintergrundaufgaben nach Neustart/Wiederöffnen | ✅ Reproduziert: Seite übergab keinen initialen Job-Status | **Behoben** (`contracts/jobs.ts`, `server/jobs.ts`, `chat.tsx`, `app/chat/[id]/page.tsx`) |
| `d705b20e8` (#1514) | Hintergrundaufgabe bei fehlendem Job-Datensatz | ✅ Reproduziert: Karte hing dauerhaft auf `Dispatched…`-Spinner | **Behoben** (`jobs-context.ts` `savedDispatchReturns`, `dispatch-card.tsx`, `chat.tsx`) |
| `f25a16278` (#1520) | Windows/Electron `EPIPE`-Schleife in `main.log` | ✅ Reproduziert: Kindprozess lief bei geschlossener `stdout`-Pipe in 5-s-Timeout (`SIGKILL`) | **Behoben** (`electron/main.cjs` mit `process.stdout.on("error", stopMirroringStdout)`) |
| `0f4252e28` (#1662) | Chatstart / React-Flight-Seed | ✅ Reproduziert: `app/chat/[id]/page.tsx` übergab rohes `chat.messages` ohne `projectNativePoseMessages` / JSON-Seed | **Behoben** (`components/session-seed.ts`, `ChatFromSeed` in `chat.tsx`, `app/chat/[id]/page.tsx`) |
| `0d2bec41d` (#1497) | Diktat-Flush-Timeout | ➖ Nicht reproduzierbar / nicht anwendbar: Fork nutzt direkten Deepgram-WebSocket mit 3-s-`safetyRef` → `cleanup()` (flusht `bufferRef` immer), kein lokaler Parakeet-Flush-Handshake | **Bewusst unverändert** (`dictation-flow.test.tsx` 16/16 grün) |
| `1f7276407` (#1543) | Schmaler Composer (777 Zeilen Container-Query-Collapse) | ➖ Nicht übernommen: Fork hat bereits M5/A10-Responsive-Wrapping (`flex-wrap sm:flex-nowrap`) inkl. ≥ 44×44-px-Touch-Targets und Coach-Picker | **Bewusst unverändert** (`ipad-webkit-ui.test.tsx` 9/9 grün) |

## 2. Behobene Fehler im Detail (TDD: RED → GREEN)

1. **Gescannte PDFs (`#1124`):** `pdfWasmDir()` übergibt `node_modules/pdfjs-dist/wasm/` als `wasmUrl` an `pdfjs.getDocument(...)` sowohl im Renderer (`headless.ts`) als auch im Byte-Pfad (`pdf-ops.ts`). `next.config.ts` nimmt `node_modules/pdfjs-dist/wasm/**/*` in `outputFileTracingIncludes` auf, und `scripts/build-server.mjs` prüft `jbig2.wasm`, `openjpeg.wasm` und `qcms_bg.wasm` beim Standalone-Build.
2. **Enge Nebenfrage über hohem Dock (`#1397`):** `placeSideThread` unterstützt `kind: "dock"` und hält mindestens `SIDE_THREAD_MIN_HEIGHT` (160 px) frei, indem es ein hohes Dock nur soweit wie nötig überlappt; `SideThreadPopover` beobachtet das Dock per `ResizeObserver` (`dockAnchor`), und `useSideThread` merkt sich explizite Pin-/Float-Entscheidungen über `localStorage`.
3. **Hintergrundaufgaben nach Neustart & fehlendem Job-Record (`#1511`, `#1514`):** `readDispatchJobStatuses(chatId)` liest leichtgewichtige Status-Seeds aus SQLite ohne Jobs zu starten; `savedDispatchReturns(canonicalMessages)` schließt abgeschlossene/abgebrochene Dispatch-Karten aus dem kanonischen Verlauf ab; unbekannte Karten ohne Job und ohne gespeicherten Steer zeigen statisch `Status unavailable` statt eines dauerhaften Spinners.
4. **Electron-`EPIPE`-Schleife (`#1520`):** `electron/main.cjs` hängt `stopMirroringStdout` erst bei erster Nutzung an `process.stdout.on("error")` und schaltet das `stdout`-Mirroring nach `EPIPE` ab, während `main.log` sauber weiterschreibt.
5. **Chatstart / React-Flight-Seed (`#1662`):** `app/chat/[id]/page.tsx` serialisiert `projectNativePoseMessages(chat, inFlight)` und `readDispatchJobStatuses(chat.id)` über `serializeSessionSeed` an `ChatFromSeed` (identisch zu `GET /api/chats/[id]`), unter Erhalt aller Fork-Props (`draftScope`, `studyPlanTopic`, `initialLibraryAccess`, `initialAmbiguousLibraryIds`, `requirePageAuth`).

## 3. Frische Prüfergebnisse (Windows 11, Node 24)

| Prüfung | Ergebnis |
|---|---|
| TDD-RED-Vorprüfung (alle 6 bestätigten Fehler) | ✅ 9/9 erwartete RED-Fehler reproduziert |
| U8.2-Gesamtlauf (9 Dateien: `pdf-native-render`, `main-log-broken-stdout`, `side-thread-float`, `use-side-thread`, `u8-2-dispatch-and-seed`, `desktop-payload`, `dictation-flow`, `ipad-webkit-ui`, `jobs`) | ✅ 138/138 bestanden |
| Nachprüfung angepasster Dispatch-Tests (`demos`, `plugin-background-ui`, `plugin-worker-defaults`, `u8-2-dispatch-and-seed`) | ✅ 69/69 bestanden |
| `npx eslint` (alle geänderten/neuen U8.2-Dateien) | ✅ 0 Fehler (2 erwartete Ignore-Hinweise für `electron/main.cjs` und `scripts/build-server.mjs`) |
| `npm run typecheck` (`tsc --noEmit`) | ✅ 0 Fehler |
| `graphify update .` | ✅ Exit 0 |

## 4. Rücknahme und offene Punkte

- **Rücknahme:** Jede der sechs Korrekturen ist sauber in ihren jeweiligen Dateien begrenzt und ohne Schema-Änderung einzeln rücknehmbar.
- **Offen:** Praktische Abnahme in der installierten Windows-Electron-App (inkl. gescanntem PDF und Chat-Wiederöffnen) sowie auf einem physischen iPad in Safari (Nebenfrage über hohem Quiz-Dock, schmaler Split-View). Keine Versionsänderung, kein Commit, kein Push; Beta 2 bleibt zurückgestellt.
