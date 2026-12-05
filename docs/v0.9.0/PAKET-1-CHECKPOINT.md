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


## Externes NO-GO aa3b9fd1 und gezielte Nachbesserung (2026-12-05)

GPT 6.2 Sol hat Paket 1 auf `aa3b9fd127ceb017a27cd3940e35b4bcfd8c4adb` gegen `main` (`c59791060d3175b11802a371424c6c0518983ad6`) mit vier reproduzierten Befunden abgelehnt. Die folgenden kleinen Review-Korrekturen setzt der Orchestrator gemaess Workflow direkt um, jeweils mit rotem Regressionstest vor dem Fix:

1. V1-Multipart-Merge: Die gemeinsame Restore-Funktion erhaelt beide bisherigen Transportreihenfolgen: Inline/JSON Library vor Core, gestagte Multipart-Library nach Core. Der HTTP-Test injiziert EACCES beim Live-Prompt-Verzeichnis und prueft HTTP 400 sowie ausbleibende Library-Aktivierung. Keine allgemeine V1-Gesamttransaktion eingefuehrt.
2. V2-Restore: Die Ausnahme fuer kanonische `.extracted.json`-Originalanhaenge ueberspringt ausschliesslich den Extracted-Suffixfilter, behaelt Secret-/Index-/Temp-Filter bei. Synthetische V1- und V2-Archive mit gesperrtem Originalnamen werden vor Aktivierung wegen der nun fehlenden referenzierten Datei abgewiesen; regulaere `notes.extracted.json` bleiben durch die bestehenden positiven Tests abgedeckt.
3. V1-Library-Toleranz: IDs und Pfade werden vor dem Ausschluss registriert. Doppelte ausgeschlossene Eintraege koennen keine Datei doppelt zaehlen und dadurch unreferenzierte Bytes legitimieren. Merge-/Replace-Vorschauen pruefen doppelte IDs sowie gleiche Pfade mit verschiedenen IDs.
4. T3: `CONIN$` und `CONOUT$` (auch mit Erweiterung und ohne Beachtung der Gross-/Kleinschreibung) werden in der gemeinsamen Bundle-Pfadpruefung abgelehnt. Tests decken Validator, TAR-Pack/Unpack und Extraktion ohne angelegte Dateien ab; kein Konsolengeraet wird geoeffnet.

Naechster Schritt: kombinierte M0-Suite und internen Zwei-Achsen-Recheck abschliessen, Korrekturen committen, gezielten unabhaengigen GPT-6.2-Sol-Re-Review auf genau diesem neuen Commit anfordern. Paket-GO bleibt bis dahin offen. Kein Merge, kein Push.


Verifikation der Nachbesserung: **162/162 M0-Tests**, 33 Suites, 0 Skips, Exit 0 (`node --import tsx --test` auf allen `tests/m0-*.test.ts`); `npx tsc --noEmit` Exit 0; ESLint auf allen Paket-TS-Dateien sowie explizit `--no-ignore electron/local-migrate-v2.cjs` Exit 0; `git diff --check` ohne Fehler. Interner Standards-Recheck: keine Blocker. Interner Spec-Recheck: keine Blocker, zusaetzlich 41/41 Tests der zwei betroffenen Suites bestanden. Alle Tests synthetisch, kein Produktivprofil. Der gezielte externe Re-Review muss den Commit pruefen, der diesen Verifikationsabschnitt und die vier Korrekturen enthaelt; bis zu seinem GO bleibt das Paket-Gate offen.
