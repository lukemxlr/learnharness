# Paket 1: Abschlussvorbereitung, 2026-12-05

- Branch: `m0/paket-1-paths-and-filters`; bisheriger Code-Commit `c07fc3dd655e17ac1e3ba072434f29b65a8632f0`.
- Tickets: T3/T8 implementiert; Paket-Abnahme erst durch externes GO auf dem finalen Commit. Das bisherige DeepSeek-GO gilt nur für den Library-Replace-Rollback.
- Laufende Implementierungsworker: keine. Interner Zwei-Achsen-Review abgeschlossen: Standards ohne Blocker; konkreter Spec-Befund unten korrigiert.
- Nächster Schritt: unabhängiger Paket-Review durch GPT 6.2 Sol auf dem Commit dieses Checkpoints, Diff gegen `main`. Danach am externen Gate stoppen; kein Merge, kein Push. T3/T8 deshalb noch nicht als auf main erledigt markieren.

## Kombinierter Testlauf

Der bisher offene Fehler wurde im kombinierten Lauf reproduziert: Der EACCES-Dry-Run-Test zählte fremde `lh-restore-dryrun-*`-Verzeichnisse im gemeinsamen System-Temp als eigene Überreste. Die Testdatei verwendet jetzt über einen prozesslokalen `os.tmpdir()`-Mock ihren bereits isolierten Testroot; Cleanup-Prüfungen bleiben aktiv. Danach bestanden alle 156 bestehenden M0-Tests zusammen.

Nach der unten beschriebenen Merge-Korrektur: **157/157 Tests** über alle `tests/m0-*.test.ts` gemeinsam mit `node --import tsx --test`, keine Skips; `npx tsc --noEmit` Exit 0; ESLint auf allen Paket-TS-Dateien Exit 0 und zusätzlich explizit mit `--no-ignore` auf `electron/local-migrate-v2.cjs` sowie den zuletzt geänderten TS-Dateien Exit 0. Der neue Merge-Test ist vor dem Fix rot und danach grün nachgewiesen. `git diff --check` ohne Fehler.

## Merge-Transaktionalität: begrenzter Paket-Scope

`main` besitzt im Legacy-V1-Merge keine Gesamttransaktion über Core-Import, Library und weitere Dateien. Diese vorbestehende Grenze wird in Paket 1 nicht allgemein umgebaut.

Der Paket-Diff hatte jedoch beim synchronen JSON-Merge die Library aus dem Migrationsbundle entfernt und erst nach dem Core-Import aktiviert. Ein Library-Fehler ließ dadurch neu importierte Daten zurück, die auf main bei demselben Fehler noch nicht geschrieben wurden. Synthetischer Regressionstest: gültiger `prompts/system-prompt.md` plus Library, injiziertes EACCES beim Library-Staging; vor dem Fix bleibt der neue Prompt fälschlich live (rot). Der kleinste Fix stellt die frühere Reihenfolge wieder her: nach erfolgreicher Integritätsvorschau und Sicherheitsbackup den gefilterten Library-Plan vor dem Core-Import anwenden (grün).

T5 (Paket 3) behandelt Library-Konfliktsemantik. T11 (Paket 4) fordert atomaren Desktop→Server-/V2-Transport; T12 (Paket 5) fordert insbesondere ENOSPC-Sicherheit im Swap-/Journal-Pfad. Diese Tickets sind keine pauschale Abdeckung aller Fehlerpfade des Legacy-V1-Merge. Die allgemeine Legacy-Transaktionalitätslücke bleibt als vorbestehender, separat zu disponierender Restpunkt dokumentiert; die konkrete Paket-Regression wurde behoben.

## Grenzen

Nur synthetische Temp-Profile, keine Produktivprofile. M0-07/08 bleiben UNVERIFIED. Vorbestehende Änderungen in `AGENTS.md`, `.scratch/` und `docs/agents/` gehören nicht zu diesem Paket und bleiben unberührt. Ein externer Review darf keine neue allgemeine Atomaritätsimplementierung oder spätere Pakete vorziehen.
