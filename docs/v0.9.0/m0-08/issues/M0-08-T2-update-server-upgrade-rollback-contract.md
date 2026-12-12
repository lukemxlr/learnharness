# M0-08-T2 — Upgrade-/Downgrade-/Rollback-Vertrag (`scripts/update-server.sh` & Doku)

- **Status:** ERLEDIGT auf `m0/m0-08-platform-acceptance` (geprüfter Code-Commit: `92ec727e61ac54b7c8911092faef9d83f1620d52`, DeepSeek-Re-Review **`GO`**)
- **Abhängigkeiten:** `M0-08-T1` (erzeugt `lh-bundle-meta.json`)
- **Plan-Referenz:** [`../m0-08-plan.md`](../m0-08-plan.md)

## Ziel

Fail-closed Upgrade-, Downgrade- und Rollback-Vertrag in `scripts/update-server.sh` umsetzen, sodass nach veröffentlichter `learnharness.db` (oder offenen Migrations-/Recovery-/Lock-Markern) niemals still auf eine JSON-only-Vorgängerversion zurückgefallen wird — unabhängig davon, ob das SQLite-fähige Bundle noch `package.json @ 0.8.2` (Entwicklungsfassung) oder `>= 0.9.0` trägt.

## Erlaubte Dateien

- `scripts/update-server.sh`
- `docs/setup-and-operation.md`
- `[NEW]` `tests/m0-08-update-server-contract.test.ts`

## Verträge & Details

1. **Eindeutige Bundle-Klassifikation (`sqlite` | `legacy-json` | `unknown`):**
   - Primär über `<dir>/lh-bundle-meta.json` (`storageEngine === "sqlite"` && integer `dbSchemaVersion >= 1` → `sqlite`; korrupt/ungültig → `unknown`).
   - Sekundär (nur wenn `lh-bundle-meta.json` fehlt): `package.json.version >= 0.9.0` → `sqlite`; `< 0.9.0` → `legacy-json`; sonst `unknown`.
   - Kein fälschliches „already on version“ bei `0.8.2 (legacy-json)` → `0.8.2 (sqlite)`.
2. **Effektives `systemd`-Datenverzeichnis (`LH_DATA_DIR`):**
   - Auflösen über `systemctl show -p Environment,EnvironmentFiles,UnsetEnvironment "$SERVICE_NAME"` in exakter `systemd`-Präzedenz (`Environment=` → `EnvironmentFile=` in Reihenfolge → `UnsetEnvironment=`), Fallback auf `ENV_FILE` nur falls `systemctl show` leer/nicht anwendbar; explizites `LH_DATA_DIR` in der Umgebung nur als klar dokumentierter Override. Bei nicht auflösbarem/mehrdeutigem Pfad fail-closed abbrechen.
3. **Pre-Upgrade-Downgrade-Guard:**
   - Prüft vor `systemctl stop`, ob `LH_DATA_DIR` irgendeinen SQLite-, Migrations-, Recovery- oder Lock-Marker enthält (`learnharness.db`, `-wal`, `-shm`, `-journal`, `learnharness.db.migrating*`, `.migrating*`, `.restore-rollback-*`, `.restore-committed`, `.restore-stage-*`, `.replace-journal.json`, `.profile.lock`).
   - Falls ja und Ziel-Bundle-Klassifikation !== `sqlite`: sofortiger Abbruch (`Exit 1`) vor jeder Mutation.
4. **Differenziertes `/api/health`-Polling:**
   - `200` + `ok === true` → gesund.
   - `503` + `retryable === true` (`BOOT_IN_PROGRESS`) → weiter warten bis `LH_HEALTH_TIMEOUT_SECONDS` (Default `45`).
   - `503` + `retryable === false` (`PROFILE_LOCKED`, `PROFILE_QUARANTINED`, `BOOT_FAILED`) → sofortiger Fail-Fast mit Ausgabe von `code`, `error`, `lockPath` und Verweis auf `docs/setup-and-operation.md` §6.4.
5. **Fail-Closed-Rollback nach vollständigem Dienststopp:**
   - Zuerst `systemctl stop "$SERVICE_NAME"` und Verifikation, dass der Dienst vollständig gestoppt ist (`! is-active` & keine laufende MainPID).
   - Erst **danach** finale Marker-Prüfung auf `LH_DATA_DIR`.
   - Falls mindestens ein SQLite-/Migrations-/Recovery-/Lock-Marker existiert und `PREV_CAPABILITY !== "sqlite"` → **Rollback blockiert** (`SQLITE_PUBLISHED_ROLLBACK_BLOCKED`): Dienst bleibt gestoppt, `standalone.prev` bleibt unverändert, Exit `1`.
   - Bei erlaubtem Rollback (`PREV_CAPABILITY === "sqlite"` oder 0 Marker): `standalone.prev` zurücktauschen, `systemctl start "$SERVICE_NAME"`, **tatsächliche Betriebsbereitschaft verifizieren** (`is-active` + `GET /api/health` → `200 { ok: true }`) und Ergebnis ehrlich melden (Exit `1`, da das Upgrade fehlgeschlagen ist).

## Abnahmekriterien

- [x] `bash -n scripts/update-server.sh` Exit 0.
- [x] `tests/m0-08-update-server-contract.test.ts` deckt alle 6+ Szenarien (12 Tests inkl. `0.8.2 legacy-json → 0.8.2 sqlite`, mehrzeilige effektive `systemd`-Env-Präzedenz, tatsächliche SQLite-`PRAGMA user_version`-Kompatibilität inkl. WAL/Journal, konkurrierender `flock`-Lock, Dienststopp vor Marker-Prüfung, sämtliche 11 Marker, Rollback-Fehler & Rollback-Health-Verifikation) per TDD ab und ist unter Linux grün (12/12 Pass auf WSL2 Linux Node v26.13.1 & v24.22.1).
- [x] `docs/setup-and-operation.md` (§1.2 / §6.3) aktualisiert (sowie DeepSeek-Provider in `docs/v0.9.0/WORKFLOW.md`).
- [x] Interner `/code-review` + unabhängiger DeepSeek-Read-only-Ticket-Review **`GO`** (`92ec727e`).

## C1-Nachtrag — begrenzter Standardinstallations-Vertrag (2026-12-11)

- **Vertrag:** [`../B1-updater-operating-contract.md`](../B1-updater-operating-contract.md), Fassung `b7117e9f9119de3c4e202c6a52d55b68d0df6b41d1dfb2ecc0a93babf7f4b235`; unabhängiger GPT-6.2-Sol-High-Vertragsreview **GO** (drei Korrekturen nach Review 1 geschlossen, keine in-contract-Restblocker).
- **Updater:** `scripts/update-server.sh` SHA-256 `1600ab2e981f427add5797a6fd904a5de73aeb6cc50a3e7a00cb33a240e3e126`; nur der begrenzte Standardinstallations-Vertrag, keine Anwendungskern-/Deploy-Unit-Änderung.
- **Technische Ergänzungen:** kein `LH_ENV_FILE`-Fallback und kein `LH_DATA_DIR`-Override; `PORT` `1..65535`; `LH_DATA_DIR` muss existieren, Verzeichnis und symlink-frei sein; bei aktivem Dienst muss `/proc/<MainPID>/environ` mit der einen `EnvironmentFile=` übereinstimmen; `PrivateNetwork=yes`/`NetworkNamespacePath=` fail-closed, `PrivateNetwork=no` zulässig; jede Kompatibilitätsprüfung (inkl. Post-Stop) fail-closed bei fehlendem/unlesbarem Profil.
- **TDD:** Vertragssuite **31/31 Pass**; Rot-Lauf gegen `bb6fc1b9` **24 Pass / 7 Fail** (die sechs neuen Regressionen plus die angepassten Fälle 3/12; der positive Match-Fall 29 bleibt grün).
- **Reale LXC-115-Abnahme:** unterstützter Upgrade, Stop/Start, `SIGKILL`/Recovery, Downgrade-Blockade, Rollback-Blockade, B1-Supported-/Unsupported-Proben und acht C1-Proben **PASS**; Evidenzarchiv `artifacts/m0-08-t5/lxc-evidence-c1.tar.gz` (SHA-256 `628b9d6ef2ce37f1ad984f9ae2842eb92cb135a633881d20f7ed7fe0d4ae2c78`, 35.166 B).
- **Gates/Evidenz:** Finaler Linux-M0 **460/455/0/5** (T11 435.965.952 B < 600 MiB, T7 3,50/9,75 MiB), gezielt **40/40**, SIGTERM **2/2**, Typecheck/Lint/Build/Smoke Exit 0, Quell-Hashes vor==nach. Kombinierte Plattformevidenz (Windows-Vollsuite/Windows-M0 `28d89d07`/`e5ca2159`; Linux-Vollsuite `28d89d07`) siehe [`../../M0-08-CHECKPOINT.md`](../../M0-08-CHECKPOINT.md) §21. Unabhängiger Implementierungsreview (DeepSeek Max) auf `79c771f3` **GO, vom Nutzer akzeptiert**; kumulativer GPT-6.3-Astra-Abschlussreview ausstehend. Kein Merge/Push/M1.
