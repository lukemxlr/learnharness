# M0-08 B1 — Betriebsvertrag des automatischen Updaters (Option C1)

- **Status:** **REVIDIERT NACH REVIEW 1 (NO-GO) — GEZIELTE UNABHÄNGIGE NACHPRÜFUNG AUSSTEHEND** — keine Implementierung, kein Testlauf, kein Merge, kein Push, kein M1 vor der unabhängigen Bestätigung dieses Vertrags.
- **Datum:** 2026-12-11
- **Branch:** `m0/m0-08-platform-acceptance` (unpushed)
- **Basis:** `bb6fc1b9` / Updater-SHA-256 `0ef780f4ccd67850d118ab48d47e7f3d3f8a4c8c5919a704867ccde998a8824d`
- **Nutzerentscheidung:** Option **C1** aus [`B1-updater-architecture-decision.md`](./B1-updater-architecture-decision.md) und der dritten Alternativenbewertung ist freigegeben: einfacher Ein-Befehl-Updater für die offiziell dokumentierte Standardinstallation, klar begrenzter Installations-/Betriebsvertrag, Erhalt der Datenintegritätsgarantien, keine Anwendungskernänderung.
- **Review 1 (Vertrag, GPT-6.2-Sol-High):** **NO-GO** mit drei akzeptierten **in-contract**-Blockern: (1) Fail-open in `inspect_data_dir_compat` bei fehlendem/unlesbarem Profil, (2) Env-Drift-Diagnose mit ungeprüftem Neustart und ungesicherter manueller Pfad, (3) unzureichende Erhaltung der bestehenden 25 Vertragstests/Fixture. Diese Fassung adressiert ausschließlich diese drei Befunde; der Vertragsumfang bleibt unverändert.
- **Geparkte Review-7-Änderungen:** Die uncommitteten Änderungen an `scripts/update-server.sh` und `tests/m0-08-update-server-contract.test.ts` werden bei C1 **verworfen**. Es gelten ausschließlich die in §5 dieses Vertrags definierten minimalen Änderungen auf Basis von `bb6fc1b9`.

---

## 1. Ziel und Verhältnismäßigkeit

M0-08 B1 wird nicht durch die Unterstützung beliebiger `systemd`-Konfigurationen abgeschlossen. Der automatische Updater bleibt als **ein** dokumentierter Befehl für die **offiziell ausgelieferte Standardinstallation** erhalten. Alles außerhalb dieses Vertrags ist kein unterstützter automatischer Betrieb und wird entweder technisch fail-closed abgelehnt oder ausdrücklich dem manuellen, dokumentierten Upgrade-Pfad zugewiesen.

Der Vertrag trennt bewusst:

1. **Realistische Risiken im Standardbetrieb** — Bedienfehler, Ambiguität der Env-Datei, falsches Ziel-Bundle, SQLite-Downgrade, während des Stopps veröffentlichte DB, unverifizierter Stopp, Env-Drift zwischen Dienststart und Update, Symlink-Alias des Profils. Diese müssen technisch oder durch den engen Vertrag beherrscht werden.
2. **Theoretische Randfälle außerhalb des Vertrags** — ein gleichzeitig eingreifender `root`-Administrator, feindliche Mount-/Netz-Namespaces, dateispezifische Bind-Mounts auf `learnharness.db`, eine Decoy-Instanz auf demselben Port, kompromittierter Dienstbenutzer. Diese sind **keine M0-Blocker**; sie sind durch den Betriebsvertrag ausgeschlossen und gehören nicht in eine universelle `systemd`-Auflösung.

**Nicht Teil von C1:** Änderungen am Anwendungskern (kein Start-Barrier), neue Anhänge an B2/B3/B4/S1/T11, Abschwächung von Assertions, künstliche Heap-Limits, Merge/Push/M1.

---

## 2. Unterstützte Standardinstallation

Der automatische Updater unterstützt genau die folgende Installation. „Muss“ bedeutet: technisch geprüft, soweit in §4 aufgeführt; andernfalls ausdrückliche Betriebsvoraussetzung.

| Merkmal | Unterstützter Standard |
|---|---|
| Betriebssystem / Init | Debian-13-Linux (LXC oder Host) mit `systemd` als Dienstmanager; `systemctl show` funktioniert |
| Unit | Ausgelieferte [`deploy/systemd/learnharness.service`](../../../deploy/systemd/learnharness.service) oder eine dazu äquivalente Unit mit `Type=simple`, `User=learnharness`, `WorkingDirectory=/opt/learnharness/standalone`, `ExecStart=/usr/bin/node /opt/learnharness/standalone/server.js` |
| Dienstname | `learnharness` (expliziter `LH_SERVICE_NAME`-Override nur als bewusster Test-/Operator-Parameter) |
| Installationswurzel | `/opt/learnharness` (expliziter `LH_INSTALL_ROOT`-Override nur als bewusster Test-/Operator-Parameter) |
| Dienstbenutzer | `learnharness` (expliziter `LH_SERVICE_USER` nur als bewusster Test-/Operator-Parameter) |
| EnvironmentFile | **Genau eine verpflichtende, literale** `EnvironmentFile=` mit sicherem absoluten Pfad; Standard `/etc/learnharness/learnharness.env`; keine Globs, kein optionales `-`, keine zweite Datei |
| Env-Datei-Inhalt | Definiert `LH_DATA_DIR` **und** einen numerischen `PORT`; keine `Environment=`/`UnsetEnvironment=`-Overrides für diese beiden Schlüssel in der Unit |
| Env-Datei-Rechte | `root`-owned, Modus `0640` oder strenger; für den Dienstbenutzer nicht schreibbar (Deployment-Voraussetzung, siehe §7) |
| Datenverzeichnis | Standard `/var/lib/learnharness/data`; absolut, existierend, Verzeichnis, **symlink-frei**, lexikalisch kanonisch (keine `.`/`..`-Segmente) |
| Port | Numerisch, `1..65535`; Standard `3000` |
| Dienstzustand | `active` mit gültiger `MainPID` **oder** sauber `inactive`/`failed`; keine `activating`/`deactivating`/`reloading`-Übergänge während des Updates |
| Laufende Umgebung | Bei `active`: `LH_DATA_DIR`/`PORT` aus `/proc/<MainPID>/environ` stimmen exakt mit den aus der einen Env-Datei aufgelösten Werten überein |
| Mount-/Netz-Namespace | Keine dienstspezifischen Redirects auf Profil oder Port: kein `BindPaths=`, `BindReadOnlyPaths=`, `RootImage=`, `RootDirectory=` ≠ `/`, `MountImages=`, `ExtensionImages=`, `TemporaryFileSystem=`, `PrivateNetwork=`, `NetworkNamespacePath=`; keine `PrivateTmp=`-/`ProtectHome=`-Kollision mit dem Profilpfad |
| Health | `http://127.0.0.1:<PORT>/api/health` liefert nach dem geplanten Start `200 {"ok":true}` (bzw. während des Boots `503 retryable:true`). Bei `inactive`/`failed` wird die Health-Anforderung nicht vor dem Update erzwungen; sie gilt für den Zustand nach dem Start. |

Die ausgelieferte Unit und die Env-Vorlage erfüllen diesen Vertrag. Insbesondere kollidieren `PrivateTmp=true` und `ProtectHome=true` nicht mit dem Standardprofil unter `/var/lib/learnharness/data`; `ReadWritePaths=/var/lib/learnharness` deckt den Profilpfad ab. Abweichungen sind **nicht unterstützter Betrieb**; für sie gilt der manuelle Pfad aus [`docs/setup-and-operation.md` §6.3](../../setup-and-operation.md#63-updating-the-server-safely), der dieselben Datenintegritätsgrenzen aus §4.3 und §6 einhalten muss.

---

## 3. Betriebsvertrag (Vertrauensgrenze)

Der automatische Updater setzt während seines Laufs ausdrücklich voraus:

1. **Exklusives Wartungsfenster:** Während `update-server.sh` läuft, werden Unit, Drop-ins, Env-Datei, Mounts und Profil nicht durch einen zweiten Administrator oder ein anderes Werkzeug verändert. Es läuft kein zweiter Updater (der `flock` verhindert nur parallele Updater, nicht fremde Editoren).
2. **Keine konkurrierende Instanz:** Auf demselben Host-Port läuft keine zweite LearnHarness-Instanz, die den Health-Endpunkt bedienen könnte.
3. **Kein Sonder-Namespace:** Profil und Port werden nicht über dienstspezifische Mount- oder Netz-Namespaces umgeleitet; es gibt keinen dateispezifischen Bind-Mount auf `learnharness.db`, kein `RootImage=` und keine Decoy-Instanz.
4. **Kein feindlicher `root`/Dienstbenutzer:** Der Updater schützt gegen Bedienfehler und Drift, nicht gegen einen gleichzeitig bösartig handelnden `root` oder einen kompromittierten Dienstbenutzer, der die Env-Datei oder laufende Prozesse manipuliert.
5. **Standardlayout:** Die Installation entspricht §2; benutzerdefinierte Layouts, andere Supervisoren, Container ohne `systemd` und nicht-standardisierte Datenpfade sind außerhalb des Vertrags.

**Kernaussage:** Der Updater muss nicht beweisen, dass er gegen einen beliebigen systemd- oder root-Angreifer immun ist. Er muss innerhalb des Standardbetriebs vor den realistischen Datenintegritäts- und Bedienfehlern fail-closed schützen. Genau diese Grenze ist die Nutzerentscheidung zu C1.

---

## 4. Technisch erzwungene Fail-Closed-Prüfungen

Die Identitätsprüfungen in §4.1 laufen **vor Download, Dienststopp und Bundle-Swap**. Die Kompatibilitätsprüfungen in §4.2/§4.3 laufen vor dem Stopp und erneut nach dem bestätigten Stopp; eine Abweichung verhindert den Swap. Jede Abweichung endet mit Exit `1` und einer konkreten Diagnose.

### 4.1 Dienst- und Umgebungsidentität

1. **`systemctl show` ist Pflicht.** Schlägt `systemctl show` fehl oder ist die Ausgabe leer, wird **kein** `LH_ENV_FILE`-Fallback und **kein** `LH_DATA_DIR`-Override verwendet. Abbruch mit `SYSTEMD_ENV_UNSUPPORTED` („automatic updates require a live systemd unit“).
2. **Genau eine literale Env-Datei.** Die bestehende Prüfung bleibt: genau eine verpflichtende `EnvironmentFile=` mit sicherem absoluten Pfad; keine Globs, kein `-`, keine Mehrfachdatei; `Environment=`/`UnsetEnvironment=` dürfen `LH_DATA_DIR`/`PORT` nicht setzen oder löschen.
3. **Systemd-Probe als Dienstbenutzer.** Die Werte werden weiterhin über `systemd-run --uid=<Dienstbenutzer> --property=Environment=LH_DATA_DIR= --property=Environment=PORT= --property=EnvironmentFile=<literal> /usr/bin/env -0` aufgelöst; nur `LH_DATA_DIR` und `PORT` werden übernommen. Ein Manager-`DefaultEnvironment` kann die Pflichtdatei nicht unterschieben.
4. **Pflichtwerte und Portbereich.** `LH_DATA_DIR` muss in der Datei definiert sein. `PORT` muss numerisch und in `1..65535` liegen; ein ungültiger oder fehlender Port wird **nicht** still auf `3000` zurückgesetzt, sondern fail-closed abgelehnt.
5. **Profilpfad.** `LH_DATA_DIR` muss absolut, lexikalisch kanonisch, vorhanden, ein Verzeichnis und **symlink-frei** sein (`realpath`-Identität). Ein Symlink-Alias wird mit `SYSTEMD_ENV_UNSUPPORTED` abgelehnt; der Betreiber verwendet den realen Pfad.
6. **Laufende Umgebung = Env-Datei.** Bei `ActiveState=active` muss `MainPID` eine gültige positive PID sein. `LH_DATA_DIR` und `PORT` aus `/proc/<MainPID>/environ` müssen den aufgelösten **Quellwerten** entsprechen; verglichen werden die unveränderten Werte (z. B. bleibt `PORT=03000` zulässig, wenn beide Quellen `03000` liefern; die Normalisierung auf `3000` erfolgt nur für die Health-URL). Ist `/proc/<MainPID>/environ` nicht lesbar, bricht der Updater mit eigener Diagnose ab. Abweichung → `SYSTEMD_ENV_UNSUPPORTED` **ohne Neustart-Empfehlung**: Die Diagnose nennt die abweichenden Werte und verlangt, die Änderung zu prüfen. Bei einem unbeabsichtigten Pfadwechsel ist zuerst die bekannte Konfiguration wiederherzustellen; bei einem beabsichtigten Profilwechsel muss **vor jedem Start** eine Offline-Kompatibilitätsprüfung (Marker + `PRAGMA user_version`) erfolgen. Der Updater startet in diesem Fall nichts. Bei `inactive`/`failed` entfällt der Vergleich; `activating`/`deactivating`/`reloading` wird abgelehnt.
7. **Kein Datenpfad-Override im automatischen Pfad.** `LH_DATA_DIR` aus der Prozessumgebung ist kein unterstützter Override mehr; die Identität kommt ausschließlich aus `systemctl show` + der einen Env-Datei + dem laufenden Prozess. `LH_ENV_FILE` dient nicht als Fallback.
8. **Keine Namespace-Redirects.** Die bestehende Ablehnung von `BindPaths=`, `BindReadOnlyPaths=`, `RootImage=`, `RootDirectory=` ≠ `/`, `MountImages=`, `ExtensionImages=`, `TemporaryFileSystem=` bleibt. Zusätzlich werden `PrivateNetwork=` und `NetworkNamespacePath=` vor jeder Mutation abgelehnt, weil der Host-Health-Check dann nicht mehr eindeutig zur Dienstinstanz gehört; `PrivateNetwork=no` ist zulässig. `PrivateTmp=`-/`ProtectHome=`-Kollisionen bleiben fail-closed.

### 4.2 Unveränderte Datenintegritätsgarantien (T2)

Die folgenden, bereits abgenommenen Garantien bleiben vollständig erhalten:

- **Bundle-Klassifikation** über `lh-bundle-meta.json` (`sqlite`, integer `dbSchemaVersion >= 1`), Semver-Fallback und `unknown` fail-closed.
- **Alle elf Marker** (`learnharness.db*`, `.migrating*`, `.restore-rollback-*`, `.restore-committed`, `.restore-stage-*`, `.replace-journal.json`, `.profile.lock`).
- **Tatsächliche `PRAGMA user_version`-Kompatibilität** inklusive uncheckpointeter WAL- und Hot-Journal-Frames, ohne Mutation von `LH_DATA_DIR`.
- **B2:** erneute Zielprüfung nach vollständigem Stopp und vor dem Swap; bei Abbruch Wiederanlauf nur des nachweislich kompatiblen aktuellen Bundles.
- **B3:** `is-active`-/`MainPID`-Fehler und ungültige PIDs immer fail-closed; kein „gestoppt“ ohne Verifikation.
- **B4:** Cleanup der privaten Schema-Probe vor jedem Exit.
- **Rollback-Blockade:** nach veröffentlichter DB kein Rückfall auf `legacy-json`/`unknown`/niedrigeres Schema; `standalone.prev` bleibt unangetastet, Dienst bleibt gestoppt.
- **Health-Polling:** `200 ok:true`, `503 retryable:true` warten, `503 retryable:false` Fail-Fast mit `code`/`error`/`lockPath`.
- **Lock, SHA-256-Verifikation, atomarer Swap** und die bestehenden Upgrade-/Downgrade-/Rollback-Pfade.
- **S1:** Probe läuft als Dienstbenutzer, nur `LH_DATA_DIR`/`PORT` werden übernommen.
- **T11/T7:** unverändert; keine Budget-, Streaming- oder Heap-Änderung.

### 4.3 Profilprüfung ist immer fail-closed

Jede Kompatibilitätsprüfung — Vorprüfung, Post-Stop-Prüfung (B2), Rollback-Prüfung und Current-Bundle-Prüfung — muss bei fehlendem, nicht lesbarem, kein Verzeichnis seiendem oder nicht auflösbarem `LH_DATA_DIR` **fail-closed** abbrechen. Ein früher Erfolg auf Basis von `existsSync(dataDir) === false` ist unzulässig; stattdessen ist der bestehende Fehlerpfad (`DATA_DIR_UNREADABLE`, `CURRENT_DATA_DIR_UNREADABLE`, `ROLLBACK_DATA_DIR_UNREADABLE`) in allen Modi zu verwenden. Damit kann ein nach der Vorprüfung entferntes oder unlesbar gewordenes Profil niemals als kompatibel gelten.

**Abnahmefall:** Die Vorprüfung gelingt; nach dem bestätigten Stopp ist `LH_DATA_DIR` entfernt oder unlesbar. Die Post-Stop-Prüfung endet fail-closed, es erfolgt kein Swap, `standalone` und `standalone.prev` bleiben unverändert, und der Dienst bleibt für die Offline-Recovery gestoppt.

---

## 5. Minimale Änderungen gegenüber `bb6fc1b9`

Es werden **nur** `scripts/update-server.sh`, die POSIX-Vertragssuite und die Dokumentation geändert. Kein Anwendungskern, keine UI, keine Deploy-Unit, keine B2/B3/B4/S1/T11-Logik.

| # | Änderung | Begründung |
|---|---|---|
| 1 | `systemctl show`-Property-Liste um `ActiveState`, `MainPID`, `PrivateNetwork`, `NetworkNamespacePath` erweitern; diese Werte parsen | Dienstidentität und Namespace-Grenze prüfen |
| 2 | Fallback auf `LH_ENV_FILE` entfernen; bei fehlendem/leerem `systemctl show` fail-closed | Kein Update gegen eine nicht verifizierte Env-Datei |
| 3 | `LH_DATA_DIR`-Override im automatischen Pfad entfernen | Identität ausschließlich aus systemd + Pflichtdatei + laufendem Prozess |
| 4 | `PORT` im systemd-Pfad auf `1..65535` prüfen; kein stilles `3000` | Kein Health-Check gegen einen falschen Port |
| 5 | `LH_DATA_DIR` muss vorhanden, Verzeichnis und symlink-frei sein (`realpath`-Identität) | Kein ambiger Profil-Alias |
| 6 | Bei `ActiveState=active`: `MainPID` validieren und `/proc/<MainPID>/environ` mit den aufgelösten Werten vergleichen | Erkennt Env-Drift zwischen Dienststart und Update ohne mtime-Zeitbasis |
| 7 | `PrivateNetwork=`/`NetworkNamespacePath=` in die bestehende Namespace-Ablehnung aufnehmen | Kein Host-Health-Check gegen eine andere Netz-Instanz |
| 8 | `inspect_data_dir_compat`: frühen Erfolg bei fehlendem/nicht lesbarem `LH_DATA_DIR` entfernen; in allen Modi (`upgrade`, `current`, `rollback`) fail-closed über den bestehenden Fehlerpfad | Kein Swap/Rollback ohne Marker- und Schemanachweis nach einem entfernten/unlesbaren Profil |
| 9 | Test-Fixture und Tests: gemeinsame `systemctl show`-Fixture um `ActiveState`/`MainPID` erweitern; Standardzustand eindeutig (`ActiveState=inactive`, `MainPID=0`); Tests mit aktivem Dienst setzen `ActiveState=active` und eine gültige PID (bzw. einen echten Kindprozess), nie `active` mit PID `0`. Bestehende Tests dürfen nicht vorzeitig an der Vorprüfung abbrechen; B3-Fehler (Tests 15/16/19/20) bleiben nach dem Stopp. Test 12: Fallback-Ablehnung **plus** Erhalt der Semver-Schema-1/2-Fälle und `ROLLBACK_START_FAILED` über eine gültige Unit. Test 3: Override-Ablehnung mit ansonsten gültiger Env-Datei, nicht mit fehlender Datei. Neue Regressionen: Portbereich, Symlink, Env-Drift (match/mismatch), `PrivateNetwork`, Post-Stop-Profil unlesbar | TDD für jede Änderung; alle bestehenden Assertions bleiben erhalten; keine Testabschwächung |
| 10 | Doku: §6.3/§6.4 auf den C1-Vertrag umstellen; manuellen Pfad mit verifiziertem Stopp und Marker-/Schema-Prüfung **vor** dem Start; kein Löschen/Start nach unverifiziertem Stopp; §1.2-Automatikzusage auf denselben Debian-13-Geltungsbereich wie §6.3 verweisen; T2/T5/Checkpoint/STATUS/REVIEWS nachziehen | Ehrliche, prüfbare Vertragsgrenze auch für nicht unterstützte Fälle |

**Nicht geändert:** die bestehende Mount-Property-Blockliste, die B2-Nachprüfung, B3-Stoppverifikation, B4-Cleanup, die S1-Probe, die T11-Budgetierung, der atomare Swap und die Rollback-Engine.

**Erwartete Vertragssuite:** 25 bestehende Tests, davon 2 angepasst (12, 3), plus 6 neue Regressionen = **31 Tests**. Die endgültige Zahl wird im Ticket/Checkpoint nach dem TDD-Lauf dokumentiert; es werden keine Assertions abgeschwächt.

---

## 6. Abgrenzung: ausdrücklich außerhalb des M0-Vertrags

Die folgenden Fälle sind **keine Blocker** für C1, solange die Vertragsformulierung sie klar ausschließt:

- gleichzeitige Änderung von Unit, Drop-in, Env-Datei oder Mounts durch einen zweiten `root`-Administrator während des Update-Fensters;
- dateispezifischer Bind-Mount auf `learnharness.db` oder ein Recovery-Unterverzeichnis bei unverändertem Verzeichnis-Inode;
- `RootImage=`/`RootDirectory=`-Sonderlayouts, die ein anderes Bundle oder Profil einblenden;
- `PrivateNetwork=` mit einer zweiten Decoy-Instanz auf dem Host-Port;
- Angriff durch einen kompromittierten Dienstbenutzer oder bösartigen `root`;
- vollständige `systemd`-Environment-Präzedenz (Globs, optionale Dateien, mehrere Drop-ins, Manager-`DefaultEnvironment=`);
- kryptografische/Inode-Bindung von `ExecStart`, `WorkingDirectory`, `User` und beliebigen Custom-Units;
- ein Start-Barrier im Anwendungskern vor dem ersten Profilzugriff;
- Listener-PID-Bindung des Health-Endpunkts an die Unit;
- automatische Update-Unterstützung für nicht-standardisierte Layouts.

Für diese Fälle gilt: **nicht unterstützt**, manueller Pfad. Dieser muss dieselben Datenintegritätsgrenzen einhalten: verifizierter Stopp, Marker- und `PRAGMA user_version`-Prüfung **vor** dem Start, kein Löschen des Bundles nach unverifiziertem Stopp und kein Start des Ziel-Bundles ohne diese Prüfung. Die §6.3-Anleitung wird entsprechend korrigiert. Ein Frontier-Review, der einen dieser Fälle als C1-Blocker meldet, prüft außerhalb der vom Nutzer freigegebenen Vertrauensgrenze. Er soll stattdessen prüfen, ob der Vertrag diese Fälle sprachlich eindeutig ausschließt und ob **innerhalb** des Vertrags ein realer Standardinstallations- oder Datenintegritätsfehler verbleibt.

---

## 7. Deployment-Voraussetzungen, die nicht zur Laufzeit erzwungen werden

Diese Punkte sind bewusste Betriebsvoraussetzungen; sie werden durch die ausgelieferte Unit, die Env-Vorlage und das Setup dokumentiert, aber nicht als universelle Laufzeit-Abwehr nachgebaut:

- Die Env-Datei ist `root`-owned und für den Dienstbenutzer nicht schreibbar (Template: `root:learnharness 0640`).
- Die Unit und ihre Drop-ins werden während des Wartungsfensters nicht verändert.
- Es gibt keine zweite Instanz auf demselben Host-Port.
- Der Betreiber startet das Update nur in einem exklusiven Wartungsfenster.
- `LH_SERVICE_NAME`, `LH_INSTALL_ROOT`, `LH_SERVICE_USER` und `LH_HEALTH_URL` sind bewusste Operator-/Test-Parameter; wer sie abweichend setzt, verlässt den Standardvertrag.

---

## 8. Nachweisplan (nach Bestätigung dieses Vertrags)

1. **TDD:** Rot-Nachweis für jede neue Regression (kein Fallback, Portbereich, Symlink, Env-Drift, `PrivateNetwork`, Override-Ablehnung, Post-Stop-Profil unlesbar), dann minimaler Fix, dann Grün. Alle 25 bestehenden Fälle bleiben erhalten; keine Assertion-Abschwächung.
2. **Reale Debian-13-LXC-Abnahme (LXC 115, isoliert):** unterstützter Upgrade-Fall, Downgrade-Blockade, Rollback-Blockade nach veröffentlichter DB, plus reale Fail-Closed-Proben für Glob/`Environment=`, fehlendes `PORT`, fehlendes `LH_DATA_DIR`/Manager-Default, `..`-Pfad, `BindPaths`, `PrivateNetwork`, Symlink-Profil, Env-Drift und Post-Stop-Profil unlesbar. Der `/proc/<PID>/environ`-Zugriff wird als eigener realer Nachweis geführt. Jeweils vor Download/Stop/Swap, soweit der Fehler nicht definitionsgemäß erst nach dem Stopp auftreten kann.
3. **Quality Gates auf exakt demselben finalen Code-Stand:** Windows-Vollsuite, Windows-M0, Linux-Vollsuite, Linux-M0, gezielte T2-/SIGTERM-Suiten, `tsc`, ESLint, Build/Smoke, Quell-Hashes vor==nach.
4. **Evidenz:** LXC-Archiv, Rohlogs, SHA-Zuordnung (Produktionscode / Teststand / Doku), aktualisierte T5-/M0-Doku.
5. **Reviews:** interner Zwei-Achsen-Review, frischer unabhängiger DeepSeek-Ticket-Review, danach kumulativer GPT-6.2-Sol-High-Abschlussreview auf dem finalen Commit.
6. **Stop:** Kein Merge nach `main`, kein Push, kein M1 ohne kumulatives Frontier-`GO` und ausdrückliche Nutzerfreigabe.

**Testumgebung/Zugriff:** Dedizierter Debian-13.6-Test-LXC **115** (`learnharness-m0-test`, `192.168.178.43`), `systemd` 257, Node 26.14.0, root-SSH, ausschließlich für diese Abnahme; keine produktiven Profile, kein produktiver Lern-LXC. Falls LXC 115 nicht mehr verfügbar ist, wird eine frische, isolierte Debian-13-LXC mit root-SSH und `systemd` benötigt; WSL2 mit `systemd=true` ist nur Ausweichoption.

---

## 9. Fragen an den unabhängigen GPT-6.2-Sol-High-Vertragsreview

1. Ist die Standardinstallation in §2 für die ausgelieferte Unit/Env-Vorlage vollständig und praktikabel beschrieben? Wird eine zulässige Standardinstallation durch die geplanten Prüfungen fälschlich abgelehnt?
2. Sind die minimalen Änderungen in §5 ausreichend, um die **realistischen** Risiken innerhalb des Vertrags (Env-Ambiguität, falscher Port, Symlink-Alias, Env-Drift, Namespace-Redirect) fail-closed zu beherrschen? Fehlt eine ebenso einfache, zwingende Prüfung?
3. Bleiben T2, B2, B3, B4, S1 und T11 inhaltlich vollständig erhalten? Gibt es eine Regression in den bestehenden 25 Vertragstests oder in der Rollback-Logik?
4. Ist die Vertrauensgrenze in §3/§6 klar genug, um die theoretischen Randfälle (gleichzeitiger `root`, dateispezifische Bind-Mounts, `PrivateNetwork`-Decoy, Start-Barrier) aus dem M0-Scope zu halten, ohne einen echten Standardinstallationsfehler zu verdecken?
5. Ist die C1-Entscheidung damit ein verhältnismäßiger, sicherer M0-Abschluss? Welche **in-contract**-Blocker (nicht außerhalb des Vertrags) siehst du?
6. **Urteil:** `GO`/`NO-GO` für die Implementierung von C1 gemäß §5. Konkrete Blocker mit Datei/Zeile/Vertragsabschnitt; nicht blockierende Hinweise. Keine Codeänderung, kein Testlauf, kein Commit/Push, kein Dienst-Start/Stop, keine LXC-Änderung.

**Review-Grenze:** strikt read-only; keine Implementierung; keine Wiedereröffnung von Option A/B; keine Forderung nach universeller `systemd`-Auflösung oder Anwendungskern-Änderungen. Der Review prüft den Vertrag und die geplanten minimalen Änderungen, nicht die bereits geparkten Review-7-Änderungen.

---

## 10. Gezielte Nachprüfung der Korrekturen (Review 2)

**Gegenstand:** ausschließlich die drei in Review 1 akzeptierten **in-contract**-Befunde und ihre Korrektur in §4.1, §4.3, §5, §6 und §8. Kein neuer Scope; keine Wiedereröffnung der Out-of-contract-Fälle.

1. **Fail-open geschlossen:** Ist der frühe Erfolg in `inspect_data_dir_compat` durch §4.3 und die geplante Änderung vollständig beseitigt — für Vorprüfung, B2-Post-Stop-Prüfung, Rollback-Prüfung und Current-Bundle-Prüfung? Gilt ein nach dem Stopp fehlendes/unlesbares Profil in jedem Modus als Fehler, sodass kein Swap/Rollback ohne Marker- und Schemanachweis möglich ist?
2. **Env-Drift/manueller Pfad:** Ist die Diagnose jetzt ohne ungeprüften Neustart formuliert? Bildet der manuelle Pfad in §6/§5 dieselbe Grenze ab — verifizierter Stopp, Marker-/Schema-Prüfung vor dem Start, kein Löschen/Start nach unverifiziertem Stopp?
3. **Testerhalt:** Erhält §5 die bestehenden 25 Vertragstests nachweislich — gemeinsame Fixture um `ActiveState`/`MainPID`, B3-Fehler weiterhin nach dem Stopp, Test 12 mit Semver-Schema-1/2 und `ROLLBACK_START_FAILED` über eine gültige Unit, Test 3 mit Override-Ablehnung bei ansonsten gültiger Konfiguration? Sind die sechs neuen Regressionen ausreichend und ohne Assertion-Abschwächung?
4. **Scope:** Bleibt es bei Updater, POSIX-Vertragssuite und Dokumentation — keine Anwendungskern-, Deploy-Unit- oder B2/B3/B4/S1/T11-Änderung?
5. **Urteil:** `GO`/`NO-GO` ausschließlich für diese Korrekturen. Nur **in-contract**-Restblocker mit konkreter Stelle; keine neuen Anforderungen außerhalb von C1, keine erneute Grundsatzdebatte über Option A/B.

**Grenze:** strikt read-only; keine Dateiänderung, kein Testlauf, kein Commit/Push, kein Dienst-Start/Stop, keine LXC-/Proxmox-Änderung, keine echten Profile. Nach diesem Review wird unabhängig vom Urteil gestoppt; keine Implementierung ohne neue Nutzerentscheidung.
