# M0 Audit — Externe Review-Ergebnisse

Konsolidiertes Protokoll aller unabhängigen externen Reviews für **Meilenstein 0 (SQLite-Fundament vor M0-07)**.  
Prüfmodell bislang: **GPT 6.2 Sol** (read-only Prüfung inkl. eigener Reproduktionen auf isolierten Temp-Profilen).

---

## 1. Initial-Audit `M0-01` bis `M0-06b` (`514a771b^..86be9a70`)

- **Datum:** 2026-12-03
- **Ergebnis:** **NO-GO für M0-07**
- **Vollbericht (unverändert):** [`m0-code-review-report.md`](./m0-code-review-report.md)
- **Kernaussage:**
  - Isolation gegenüber Live-Stores gewahrt (`config.ts`, `src/server/stores.ts` unberührt).
  - **16 zwingende Vor-M0-07-Befunde** (`3.1`–`3.13` = 13 + `4.2`–`4.4` = 3; die Zusammenfassungszeile des Originalberichts schrieb versehentlich „15“), darunter reproduzierter Lost Update bei parallelem Schreiben, Windows-Dry-Run-Mutation, Legacy-Migrations-Überschreibung, Anhangsintegrität, Merge-Semantik und Budget-/Streaming-Lücken.
  - **5 verbindliche M0-07/M0-08-Pflichtbedingungen** (`4.1`, `5.1`–`5.4`), ausdrücklich nicht vorzuziehen.

---

## 2. Re-Reviews Paket `3.1–3.3` (Gate P0 → Commit `fa6ca3b3`)

- **Datum:** 2026-12-03 bis 2026-12-04
- **Prüfrunden:**
  1. **Re-Review Audit Fixes `3.1–3.3`:** **NO-GO** — verwaiste Lock-Übernahme durch zwei Prozesse, später SQLite-Write nach letztem Merge-Abgleich, offene Dry-Run-Kanten.
  2. **Re-Review Korrekturpaket (`COPYFILE_EXCL`, Dry-Run, Offline-Lock-Recovery):** **NO-GO** — `COPYFILE_EXCL` & atomare Legacy-Veröffentlichung bestätigt, aber Dry-Run-SHM-Änderung bei geöffnetem Profil und Offline-Recovery-Löschblock noch nachzubessern.
  3. **Gezielter Re-Review `docs/setup-and-operation.md` §6.4 & Abschlussprüfung:** **GO** — Windows-Löschblock bestand alle 8 simulierten Fälle (laufwerksrelative Pfade & Attributfehler stoppen Löschung), Next.js-Ladereihenfolge für `desktop:dev` bestätigt.
- **Ergebnis:** **GO — in `main` integriert bei `fa6ca3b3`**
- **Verifikation vor Commit:** 60/60 betroffene M0-Tests grün (`m0-01`, `m0-05`, `m0-06a`, `m0-06b`, `m0-audit-fixes-3-1-to-3-3`, `m0-audit-dryrun-hardening`, `m0-audit-wal-recovery`), `npx tsc --noEmit` und ESLint 0 Fehler.

---

## 3. Review & Re-Review `T1` (`3.13`) & `T2` (`3.4`) (→ Commit `b1829546`)

- **Datum:** 2026-12-04
- **Runde 1 (`T1` `e1c82c88`, `T2` `5d3f1a80`):** **NO-GO für beide**
  - **Blocker T1 & T2:** Regulär hochladbare Anhänge namens `notes.extracted.json` und `meta.json` wurden fälschlich als Cache bzw. Metadaten herausgefiltert/abgewiesen.
  - **Blocker T2:** Dry-Run-Merge und Live-Merge reagierten uneinheitlich bei einer Zielpfadkollision (leeres Verzeichnis am Binär-/Metadatenpfad).
- **Runde 2 (`T1` `e1c86be0`, `T2` `d5ca9d0c`):** **GO für beide**
  - **T1 (`e1c86be0`) — GO:** `notes.extracted.json` und `meta.json` werden in Legacy- und SQLite-Profilen als reguläre Anhänge erkannt (Inspect, Vorschau inkl. HTTP-Mock, Safety-Copy bytegenau, Vorab-Upload verifiziert); echte PDF-Extraktionscaches bleiben ausgeschlossen. **22/22 Tests grün.**
  - **T2 (`d5ca9d0c`) — GO:** V2-Export und Replace-/Merge-Restore behandeln beide Dateinamen bytegenau; Dry-Run und Live-Merge lehnen Kollisionen am Binär- und Metadatenpfad identisch ab; echte Caches bleiben ausgeschlossen. **16/16 Tests grün.**
  - **Offene befristete Ausnahme:** `_allowPreUploadedTargetAttachments: true` in `src/server/backups-v2.ts` (`importChunkedProfileV2Async`) bleibt ausdrücklich bis `T11` bestehen.
- **Ergebnis:** **GO — in `main` integriert bei `b1829546`** (kombinierter Lauf auf `main`: **68/68 Tests grün**, `tsc` & ESLint 0 Fehler).

---

## Offene Paket-Reviews (nach Freigabe des Workflows)

| Paket | Tickets | Geplantes Review-Gate | Status |
|---|---|---|---|
| **Paket 1** | `T3` (`4.2`), `T8` (`3.11`) | 1 externer Paket-Review (Diff ab `main`) | NO-GO auf `aa3b9fd1`; gezielter Re-Review ausstehend |
| **Paket 2** | `T9` (`3.12`), `T10` (`4.4`) | 1 externer Paket-Review (Diff ab `main`) | offen |
| **Paket 3** | `T4` (`3.6`), `T5` (`3.7`), `T6` (`3.8`), `T7` (`3.9`) | 1 externer Paket-Review (Diff ab `main`) | offen |
| **Paket 4** | `T11` (`3.5` + Transport `3.10`) | 1 verpflichtender externer Paket-Review | offen |
| **Paket 5** | `T12` (`4.3` + Merge-Deckel `3.10`) | 1 verpflichtender externer Abschluss-Review vor M0-07 | offen |


## Paket 1: externer Abschlussreview auf aa3b9fd1

- Datum: 2026-12-05; Reviewer: GPT 6.2 Sol; Basis: `main` @ `c59791060d3175b11802a371424c6c0518983ad6`.
- Ergebnis: **NO-GO** auf `aa3b9fd127ceb017a27cd3940e35b4bcfd8c4adb` trotz 157/157 gruener M0-Tests, TypeScript und ESLint.
- Reproduzierte Blocker: V1-Multipart aktiviert Library vor fehlgeschlagenem Core-Import; kanonische Extracted-Anhangsausnahme umgeht Secret-Filter; doppelte ausgeschlossene V1-Library-Eintraege schw?chen die Anzahlpruefung; reservierte Konsolennamen CONIN$/CONOUT$ passieren TAR-Validierung.
- Kleine Korrekturen und Regressionstests im Paket-Checkpoint dokumentiert; gezielter externer Re-Review auf neuem Commit erforderlich.
- Allgemeine V1-Merge-Gesamttransaktion vorbestehend und separat; M0-07/08 UNVERIFIED. Kein Merge, kein Push.
