# A2 · Technisches Inventar

[Zur Funktionslandkarte](A2-FUNKTIONSLANDKARTE.md) · 22.12.2026 · Fork `0e0a124e` und Original `0f4252e2` gegenüber dem gemeinsamen Vorfahren `069a6a11`.

## Wo die Entwicklung auseinanderläuft

Verglichen wurden die Git-Blob-IDs am selben Pfad. Gezählt sind Dateien mit den Endungen JS, JSX, TS, TSX, MJS, CJS, MTS, CTS und CSS einschließlich Typdeklarationen und Tests in den genannten Verzeichnissen. Umbenennungen werden als unterschiedliche Pfade gezählt. „Beide geändert“ umfasst nur beidseitig veränderte, heute unterschiedliche Dateien mit gemeinsamem Vorgänger. „Parallel neu“ umfasst unterschiedliche Dateien am gleichen neuen Pfad. Das sind Hinweise für Reviews, keine gemessenen Konflikte oder Aussagen über den Funktionsumfang.

| Bereich | gleich | Fork geändert | Original geändert | beide geändert | parallel neu | nur Fork | nur Original |
|---|---:|---:|---:|---:|---:|---:|---:|
| `app/` | 29 | 9 | 7 | 9 | 0 | 49 | 9 |
| `components/` | 59 | 17 | 56 | 63 | 0 | 31 | 50 |
| `src/agent/` | 36 | 5 | 25 | 15 | 0 | 4 | 18 |
| `src/core/` | 37 | 5 | 22 | 14 | 0 | 21 | 11 |
| `src/server/` | 19 | 4 | 10 | 16 | 0 | 33 | 23 |
| `src/store/` | 4 | 5 | 2 | 3 | 0 | 16 | 0 |
| `plugins/` | 56 | 17 | 26 | 17 | 0 | 1 | 22 |
| `electron/` | 10 | 0 | 1 | 4 | 0 | 5 | 7 |
| `scripts/` | 16 | 3 | 4 | 5 | 0 | 4 | 8 |
| `tests/` | 200 | 74 | 104 | 72 | 1 | 115 | 88 |

## Seiten

14 im Fork, 5 im Original. 5 gemeinsame Pfade, 9 nur im Fork, 0 nur im Original.

Vergleich der Dateien unter `app/`. Gleicher Pfad bedeutet weder gleiche Bedienung noch gleiche Daten. Auch bei identischer Datei können importierte Module abweichen.

| Pfad | Stand |
|---|---|
| `/activity` | nur Fork |
| `/chat/[id]` | beide geändert |
| `/chat/new` | beide geändert |
| `/dashboard` | nur Fork |
| `/exams/[id]` | nur Fork |
| `/exams` | nur Fork |
| `/exams/sim/[simId]` | nur Fork |
| `/graph` | nur Fork |
| `/library` | nur Fork |
| `/login` | nur Fork |
| `/memory` | nur Fork |
| `/` | beide geändert |
| `/plugins/[pluginId]/[viewId]` | Fork geändert |
| `/settings` | Fork geändert |

## Routen

85 im Fork, 56 im Original. 47 gemeinsame Pfade, 38 nur im Fork, 9 nur im Original.

Vergleich der Dateien unter `app/`. Gleicher Pfad bedeutet weder gleiche Bedienung noch gleiche Daten. Auch bei identischer Datei können importierte Module abweichen.

| Pfad | Stand |
|---|---|
| `/api/activity/abort` | gleich |
| `/api/activity/insights` | nur Fork |
| `/api/activity` | gleich |
| `/api/antigravity` | nur Original |
| `/api/attachments/[id]` | nur Fork |
| `/api/attachments` | nur Fork |
| `/api/auth/login` | nur Fork |
| `/api/auth/logout` | nur Fork |
| `/api/auth/session` | nur Fork |
| `/api/backups/[id]/restore` | nur Fork |
| `/api/backups/[id]` | nur Fork |
| `/api/backups/import/library` | nur Fork |
| `/api/backups/import` | nur Fork |
| `/api/backups` | nur Fork |
| `/api/chat` | gleich |
| `/api/chats/[id]/artifact-ui` | gleich |
| `/api/chats/[id]/attachments/[attachmentId]/save-to-library` | nur Fork |
| `/api/chats/[id]/dismiss` | Fork geändert |
| `/api/chats/[id]/images/[snapshotId]` | gleich |
| `/api/chats/[id]/markdown` | Original geändert |
| `/api/chats/[id]` | beide geändert |
| `/api/chats/[id]/settings` | Fork geändert |
| `/api/chats/[id]/side-chats/[threadId]` | Fork geändert |
| `/api/chats/[id]/side-chats/[threadId]/stop` | gleich |
| `/api/chats/[id]/side-chats` | Fork geändert |
| `/api/chats/[id]/steer` | Original geändert |
| `/api/chats/[id]/stream` | Fork geändert |
| `/api/chats` | beide geändert |
| `/api/claude-code` | gleich |
| `/api/custom-provider` | gleich |
| `/api/dashboard` | nur Fork |
| `/api/events` | gleich |
| `/api/exams/simulations/[id]/commit-memory` | nur Fork |
| `/api/exams/simulations/[id]/draft` | nur Fork |
| `/api/exams/simulations/[id]/follow-up` | nur Fork |
| `/api/exams/simulations/[id]/goodnotes-page/[page]` | nur Fork |
| `/api/exams/simulations/[id]/paper.pdf` | nur Fork |
| `/api/exams/simulations/[id]` | nur Fork |
| `/api/exams/simulations/[id]/submit` | nur Fork |
| `/api/exams/simulations` | nur Fork |
| `/api/goals/[id]/architect` | nur Fork |
| `/api/goals/[id]` | nur Fork |
| `/api/goals/[id]/sessions` | nur Fork |
| `/api/goals` | nur Fork |
| `/api/graph/costs` | gleich |
| `/api/graph/coverage/extract` | Original geändert |
| `/api/graph/import` | beide geändert |
| `/api/graph/nodes/[id]` | gleich |
| `/api/graph/positions` | gleich |
| `/api/graph/render-settings` | gleich |
| `/api/graph` | gleich |
| `/api/graph/sources/folders/[id]` | gleich |
| `/api/graph/sources` | gleich |
| `/api/graph/status` | gleich |
| `/api/health` | nur Fork |
| `/api/jobs` | Fork geändert |
| `/api/keys/[id]` | Original geändert |
| `/api/keys` | gleich |
| `/api/learner/competencies/merge` | nur Fork |
| `/api/learner/competencies` | nur Fork |
| `/api/learner/curator/run` | nur Fork |
| `/api/learner/evidence/[id]/adjust` | nur Fork |
| `/api/learner/memory` | nur Fork |
| `/api/learner/recommendations` | nur Fork |
| `/api/library/[id]/content` | nur Fork |
| `/api/library/[id]` | nur Fork |
| `/api/library` | nur Fork |
| `/api/library/upload` | nur Fork |
| `/api/models/refresh` | nur Fork |
| `/api/models` | Original geändert |
| `/api/plugin-catalog/[id]/image` | nur Original |
| `/api/plugin-catalog/[id]` | nur Original |
| `/api/plugin-catalog/[id]/update` | nur Original |
| `/api/plugin-catalog` | nur Original |
| `/api/plugins/[id]/assets/[...file]` | gleich |
| `/api/plugins/[id]/call` | gleich |
| `/api/plugins/[id]/documents/markdown` | gleich |
| `/api/plugins/[id]` | gleich |
| `/api/plugins` | Original geändert |
| `/api/search` | gleich |
| `/api/settings/[section]` | beide geändert |
| `/api/settings/prompts/[...segment]` | gleich |
| `/api/settings/prompts` | gleich |
| `/api/settings` | beide geändert |
| `/api/stt/custom-key` | nur Original |
| `/api/stt/local/model` | nur Original |
| `/api/stt/local` | nur Original |
| `/api/stt/token` | Original geändert |
| `/api/stt/transcribe/[engine]` | nur Original |
| `/api/subscriptions/browser` | gleich |
| `/api/subscriptions` | gleich |
| `/api/themes/[id]` | gleich |
| `/api/themes` | gleich |
| `/api/version/latest` | nur Fork |
