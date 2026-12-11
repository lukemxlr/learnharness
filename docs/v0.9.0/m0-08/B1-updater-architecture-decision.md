# M0-08 B1 — Architekturentscheidung Update-Pfad

> **Nachtrag 2026-12-11:** Der Nutzer hat **Option C1** genehmigt. Dieses Dokument bleibt als Entscheidungshistorie (Option A/B, Architektur-Review) erhalten; maßgeblich ist der bestätigte [`B1-updater-operating-contract.md`](./B1-updater-operating-contract.md).

- **Status:** **REVIEW-ERGEBNIS: Option A NO-GO; Empfehlung Option B mit Pflichtwerkzeug** — Entscheidung ausstehend; keine Implementierung, kein Merge, kein Push, kein M1
- **Datum:** 2026-12-11
- **Branch:** `m0/m0-08-platform-acceptance` (unpushed)
- **HEAD:** `de1f3b1e0f439438a87a01446629c1f08d707650` (Doku)
- **Letzter committeter Updater:** `bb6fc1b9` / SHA-256 `0ef780f4…`
- **Aktueller Arbeitsbaum:** uncommittete B1-Nachbesserungen aus Review 7 sind **geparkt** und nicht Teil dieser Vorlage; sie werden bei Option A verworfen/neu zugeschnitten, bei Option B zurückgerollt.
- **Unabhängiger Architektur-Review:** GPT-6.2-Sol-High, strikt read-only, 2026-12-11 — **NO-GO für Option A**; Empfehlung **Option B**.

---

## 0. Review-Ergebnis (Kurzfassung)

Der unabhängige Architektur-Review hat **Option A in der vorliegenden Form als NO-GO** bewertet. Die vier tragenden Einwände:

1. **Vorprüfung ≠ nächster Start.** Der Nachweis gilt für den laufenden Prozess. Zwischen Vorprüfung und Neustart können Env-Datei, Unit oder Drop-in geändert werden; systemd liest sie beim Start neu. Der Post-Start-Vergleich kommt zu spät, weil die Anwendung vorher bereits Recovery ausgeführt oder `learnharness.db` veröffentlicht haben kann. Eine sichere A-Variante bräuchte eine Sperre im tatsächlichen Startpfad **vor** dem ersten Profilzugriff.
2. **Verzeichnis-Inode ≠ Profilinhalt/Bundle.** Ein dateispezifischer Bind-Mount auf `learnharness.db`, ein Mount auf einem Recovery-Unterverzeichnis oder `RootDirectory=`/`RootImage=` kann bei gleichem Verzeichnis-Inode einen anderen Inhalt oder ein anderes `server.js` einblenden.
3. **Loopback-Health ≠ dieselbe Instanz.** Eine zweite Instanz im Host-Namespace kann auf demselben Port `200 {"ok":true}` liefern, während der Dienst in einem eigenen Netz-Namespace läuft.
4. **Fester Vertrag nicht vollständig durchgesetzt.** `ExecStart`, Benutzer, Arbeitsverzeichnis, wirksame Drop-ins und ein abweichendes `LH_INSTALL_ROOT` werden nicht ausreichend gebunden.

**Review-Empfehlung:** Für M0 **Option B** mit einem verpflichtenden, read-only Kompatibilitätswerkzeug und ausdrücklich freigegebenem T2/T5-Umschnitt. Eine revidierte A wäre nur sinnvoll, wenn die Ein-Befehl-Zusage bindend bleibt und ein Start-Barrier im Dienstpfad freigegeben wird — das ist keine „wesentlich einfachere“ Variante mehr.

---

## 1. Ausgangslage

B1 verlangt, dass der Updater vor Download, Dienststopp und Bundle-Swap genau das Profil und den Port prüft, die der laufende systemd-Dienst tatsächlich verwendet. Sieben Frontier-Nachreviews haben jeweils einen weiteren Randfall der systemd-Konfigurationsauflösung gefunden:

| Review | Gefundener B1-Randfall |
|---|---|
| 1 | EnvironmentFile-Escapes, `Environment=`/`UnsetEnvironment=`-Präzedenz |
| 2 | optionale/Glob-`EnvironmentFile=` |
| 3 | Manager-`DefaultEnvironment=`, literales `%` im Pfad |
| 4 | Glob-Reihenfolge/-zeichen, `Environment=`-Roundtrip |
| 5 | Shell-Zerlegung von `EnvironmentFiles`, Manager-Herkunft, `..`-Pfad |
| 6 | `BindPaths=`/`RootImage=`/`TemporaryFileSystem=`, fehlendes `PORT` |
| 7 | Symlink-Aliase, `PORT > 65535`, `PrivateNetwork=`, `systemctl show`-Fallback, geänderte Env-Datei |

**Ursache:** Der Updater versucht, systemd-Semantik (Environment-Präzedenz, Datei-Parsing, Mount-Namespaces, Netz-Namespaces) nachzubauen. Diese Fläche ist offen: Jede geschlossene Lücke erzeugt eine neue Kombination. Ein weiterer iterativer Fix ist deshalb kein verhältnismäßiger Abschluss.

**Unverhandelbare Randbedingungen:**

- B2, B3, B4, S1 und das genehmigte T11-Budget (Linux 600 MiB, Windows 450 MiB) bleiben unverändert und werden nicht erneut aufgerollt.
- Der T2-Sicherheitsvertrag bleibt erhalten: fail-closed vor Dienststopp/Swap bei SQLite-Downgrade, Schema-Inkompatibilität, unlesbaren Markern und nicht verifiziertem Stopp; echter Rollback-Schutz nach veröffentlichter DB.
- Für Option A keine Produktionscode-Änderung außerhalb des Updaters; für Option B ist die UI-/Doku-Deaktivierung des Ein-Befehl-Pfads eine ausdrücklich freizugebende Ausnahme. Keine künstlichen Heap-Limits; keine Abschwächung funktionaler Assertions.
- M0 wird nicht durch „Unterstützung beliebiger systemd-Konfigurationen“ abgeschlossen. Nicht unterstützte Layouts müssen klar und früh abbrechen.
- Kein Merge, kein Push, kein M1 ohne explizite Nutzerfreigabe.

---

## 2. Bewertungsmaßstab

1. **Sicherheit:** Kann der Updater jemals ein anderes Profil, einen anderen Port oder einen anderen Mount-Stand prüfen als den, den der Dienst tatsächlich nutzt — vor dem Stopp, nach dem Stopp und beim nächsten Start?
2. **Komplexität:** Wie groß ist die verbleibende Auflösungsfläche, die ein Reviewer vollständig prüfen muss?
3. **Aufwand:** Implementierung, Tests, reale LXC-Proben, M0-/Paritätsnachweis, Doku, Review.
4. **M0-Wirkung:** Welche Abnahmekriterien, Testzahlen, Evidenzen und Ticket-Zusagen ändern sich?
5. **Vertragserhalt:** Bleiben die akzeptierten Sicherheitsverträge (insbesondere T2) inhaltlich erhalten?
6. **Umkehrbarkeit:** Wie teuer ist ein Rückbau, falls der Reviewer die Lösung ablehnt?

---

## 3. Option A — Identitätsbasierter Updater mit festem Installationsvertrag

### 3.1 Grundidee

Der Updater interpretiert systemd-Konfiguration **nicht mehr**. Er leitet die Identität aus dem **laufenden Dienstprozess** ab und verlangt einen eng definierten, dokumentierten Installationsvertrag. Alles außerhalb dieses Vertrags bricht vor jeder Mutation mit einer klaren Diagnose ab.

**Unterstützter Vertrag (automatischer Updater):**

- Genau ein Dienst (`LH_SERVICE_NAME`, Default `learnharness`) ist `active` und hat eine gültige `MainPID`.
- Genau eine literale `EnvironmentFile=` (Default `/etc/learnharness/learnharness.env`, expliziter `LH_ENV_FILE`-Override nur, wenn er exakt der einen Unit-Datei entspricht). Keine Globs, kein optionales `-`, keine zweite Datei.
- `Environment=`/`UnsetEnvironment=` setzen oder löschen `LH_DATA_DIR`/`PORT` nicht.
- Die Env-Datei ist root-owned und für den Dienstbenutzer nur lesbar; sie wurde seit dem Dienststart nicht geändert.
- Unit-Datei und Drop-ins wurden seit dem Dienststart nicht geändert (`NeedDaemonReload=no`, mtime ≤ Dienststart).
- `LH_DATA_DIR` ist absolut, existiert, ist ein Verzeichnis, ist symlink-frei (`realpath`-identisch) und **im Host-Namespace unter demselben Inode sichtbar** wie im Dienst-Namespace.
- `PORT` ist numerisch und liegt in `1..65535`.
- Der Dienst ist vor dem Update über `http://127.0.0.1:<PORT>/api/health` erreichbar und gesund (bzw. retryable bootend, dann warten).
- Das Installationslayout entspricht der ausgelieferten Unit (`deploy/systemd/learnharness.service`); insbesondere liegen Daten unter `/var/lib/learnharness`, nicht unter `/tmp`, `/home`, `/root` oder `/run/user`.

Nicht unterstützte Layouts (mehrere/optionale/Glob-Env-Dateien, `Environment=`-Overrides, service-spezifische Mounts, `PrivateNetwork=` ohne erreichbaren Health-Endpunkt, Symlink-Profile, nicht host-sichtbare Profile, inaktiver Dienst) werden **vor Download/Stop/Swap** mit `SERVICE_CONFIG_UNSUPPORTED` bzw. `PROFILE_NOT_HOST_VISIBLE` abgelehnt. Ein manueller Pfad bleibt für diese Fälle dokumentiert.

### 3.2 Identitätsnachweis (Schrittfolge)

1. **Dienstzustand:** `systemctl show -p ActiveState,MainPID,ExecMainStartTimestampMonotonic,NeedDaemonReload,Environment,EnvironmentFiles,UnsetEnvironment,FragmentPath,DropInPaths`. Fehler/leer → fail-closed. Kein `LH_ENV_FILE`-Fallback mehr.
2. **Vertragsprüfung:** exakt eine `EnvironmentFiles`-Zeile, die dem erwarteten Pfad plus `(ignore_errors=no)` entspricht; keine `Environment=`/`UnsetEnvironment=`-Tokens für die zwei Schlüssel; `NeedDaemonReload=no`; Unit-/Drop-in-mtimes ≤ Dienststart.
3. **Env-Datei-Probe:** `systemd-run --uid=<Dienstbenutzer> --property=Environment=LH_DATA_DIR= --property=Environment=PORT= --property=EnvironmentFile=<erwarteter Pfad> /usr/bin/env -0`. Nur `LH_DATA_DIR`/`PORT` werden übernommen. Fehlt ein Schlüssel, ist der Port ungültig oder die Probe nicht ausführbar → fail-closed. Der Manager-`DefaultEnvironment` kann die Werte nicht unterschieben.
4. **Prozessidentität:** `/proc/<MainPID>/environ` lesen; `LH_DATA_DIR`/`PORT` müssen exakt den Probe-Werten entsprechen. Abweichung → `SERVICE_CONFIG_CHANGED` (Dienst neu starten).
5. **Dateisystemidentität:** `stat(<LH_DATA_DIR>)` und `stat(/proc/<MainPID>/root<LH_DATA_DIR>)` müssen dieselbe `(dev, ino)` liefern. Das ersetzt die komplette Mount-/Symlink-/`PrivateTmp`-/`ProtectHome`-Blockliste: Was der Dienst sieht, ist beweisbar dasselbe Verzeichnis, das der Updater prüft. Abweichung → `PROFILE_NOT_HOST_VISIBLE`.
6. **Preflight-Health:** `GET http://127.0.0.1:<PORT>/api/health` muss vor dem Stopp erreichbar sein (200 oder retryable 503). Das ersetzt `PrivateNetwork=`/`NetworkNamespacePath=`-Sonderfälle: Ist der Dienst jetzt nicht erreichbar, wird nicht mutiert.
7. **Vor dem Stopp:** `(dev, ino)` und die Probe-Werte festhalten.
8. **Nach dem Stopp:** `stat(<LH_DATA_DIR>)` erneut prüfen; derselbe Inode muss noch sichtbar sein. Änderung/Verschwinden → fail-closed vor dem Swap (neue Härtung gegen Mount-/Pfadwechsel während des Stopps).
9. **Nach dem Start:** neue `MainPID` lesen; `/proc/<neu>/environ` und `(dev, ino)` von `/proc/<neu>/root<LH_DATA_DIR>` müssen den festgehaltenen Werten entsprechen. Abweichung → Dienst sofort stoppen, `standalone.prev` unangetastet lassen, `PROFILE_IDENTITY_CHANGED_AFTER_START`, Exit 1; keine automatische Reparatur.

### 3.3 Was entfällt / was bleibt

**Entfällt:**

- Unterstützung beliebiger literaler Env-Pfade, Globs, optionaler Dateien, mehrerer Dateien.
- Vollständige systemd-Environment-Präzedenz außerhalb des festen Vertrags.
- Mount-Property-Blockliste (`BindPaths=`, `BindReadOnlyPaths=`, `RootImage=`, `RootDirectory=`, `MountImages=`, `ExtensionImages=`, `TemporaryFileSystem=`) als Einzelprüfungen — ersetzt durch Inode-Identität.
- `PrivateTmp=`/`ProtectHome=`-Pfadheuristiken — ersetzt durch Inode-Identität.
- `PrivateNetwork=`/`NetworkNamespacePath=`-Blockliste — ersetzt durch Preflight-Health.
- `LH_DATA_DIR`-Override und `LH_ENV_FILE`-Fallback.
- Symlink-/`..`-Sonderlogik — ersetzt durch `realpath`-Gleichheit plus Inode-Beweis.

**Bleibt:**

- B2: erneute Marker-/Schema-Prüfung nach vollständigem Stopp vor dem Swap; Neustart des kompatiblen aktuellen Bundles bei Abbruch.
- B3: `is-active`/`MainPID`-Fehler und ungültige PIDs immer fail-closed.
- B4: Cleanup der privaten Schema-Probe.
- T2: Klassifikation, Downgrade-/Schema-Guards, Rollback-Blockade, Health-Polling, Lock, SHA-Verifikation.
- S1: Probe läuft als Dienstbenutzer, nur zwei Variablen, root-owned Env-Datei.
- T11/T7: unberührt.

### 3.4 Tests, Evidenz, M0-Wirkung

- **Vertragssuite:** vsl. 20–22 statt 25 Tests. Entfernt werden ausschließlich Tests für nicht mehr existierende Unterstützung (Glob/optional/Mehrfach/Manager-Port/Mount-Blockliste); neu/umgeschrieben werden: fester Vertrag, Env-Probe vs. `/proc`, Inode-Gleichheit, Post-Stop-Inode-Stabilität, Post-Start-Identität, Preflight-Health, `NeedDaemonReload`, Unit-mtime, Symlink-Ablehnung.
- **Reale LXC-Proben:** neuer Supported-Fall (ausgeliefertes Layout), Fail-closed-Fälle (zweite Env-Datei, `Environment=LH_DATA_DIR`, Mount-Redirect, Symlink-Profil, inaktiver Dienst, nicht host-sichtbares Profil, Health nicht erreichbar). Bestehende B2/B3/B4-Proben bleiben.
- **T5:** realer Upgrade-/Downgrade-/Rollback-Lauf bleibt; Runbook und Evidenzarchiv werden auf den neuen Updater-SHA und die neue Testzahl aktualisiert.
- **M0-Zahlen:** Windows-M0 bleibt 427 (POSIX-only Suite wird dort übersprungen); Linux-M0 sinkt um die entfernten Vertragstests (z. B. 454 → 449 bei 20 Tests). Vollsuite/T11/T7 bleiben inhaltlich unverändert; alle Zahlen und SHA-Zuordnungen werden ehrlich nachgezogen.
- **Kein Produktionscode außerhalb `scripts/update-server.sh`, Tests und Doku.**

### 3.5 Aufwand, Komplexität, Restrisiko

| Punkt | Einschätzung |
|---|---|
| Implementierung Resolver | 4–6 h (ca. 120–150 statt ca. 400 Zeilen) |
| Vertragstests | 4–6 h |
| LXC-Proben + T5-Re-Abnahme | 3–5 h |
| Linux-M0-Rerun + Gates | ca. 1 h Laufzeit |
| Doku/Evidenz/SHA-Zuordnung | 2–3 h |
| Frontier-Review-Zyklus | 1 Kalendertag |
| **Gesamt** | **ca. 2 Arbeitstage + Review-Latenz** |
| Restrisiko | **niedrig–mittel:** Die Auflösungsfläche ist klein und prozessverankert. Restrisiko liegt in der Strenge des festen Vertrags und im Post-Start-Tripwire, nicht in weiteren systemd-Randfällen. |
| Umkehrbarkeit | hoch: alter Updater ist in `bb6fc1b9` erhalten; Option B bleibt als Fallback. |

**Vorteile:** T2 bleibt als automatisierter, fail-closed Updater erhalten; Sicherheitsversprechen bleiben; die Ursache der sieben NO-GOs wird beseitigt; die Installationsdoku wird ehrlicher und enger.

**Nachteile:** Kunden mit nicht ausgeliefertem systemd-Layout können den automatischen Updater nicht nutzen (manueller Pfad); Testzahlen ändern sich; ein weiterer Review-Zyklus ist nötig.

### 3.6 Unabhängiger Review-Befund zu Option A (2026-12-11)

**Urteil: NO-GO in der vorliegenden Form.** Die Prüfung bestätigt die Grundidee (Prozess-/Inode-Identität ist besser als systemd-Semantik-Nachbau), aber die Beweiskette endet zu früh:

- **Startpfad-Bindung fehlt.** `ExecMainStartTimestampMonotonic` und Datei-`mtime` haben unterschiedliche Zeitbasen; `NeedDaemonReload=no` beschreibt nur den Manager-Ladezustand. Auch eine korrigierte Momentaufnahme bleibt eine Momentaufnahme. Ohne Start-Barrier kann der nächste Start ein anderes Profil/einen anderen Port verwenden. Das betrifft Upgrade, B2-Wiederanlauf und Rollback.
- **Datei-/Bundle-Identität fehlt.** Der Verzeichnis-Inode beweist nicht, dass `learnharness.db`, WAL/Journal und das tatsächlich gestartete `server.js` dieselben sind. Ein dateispezifischer Bind-Mount oder `RootImage=` kann den Verzeichnis-Inode unverändert lassen.
- **Health-Bindung fehlt.** `200 {"ok":true}` von `127.0.0.1:<PORT>` ist ohne Zuordnung zum Listener derselben Unit/Startinstanz nicht eindeutig; `LH_HEALTH_URL` darf diese Bindung nicht umgehen.
- **Vertragsdurchsetzung fehlt.** `ExecStart`, `User`, `WorkingDirectory`, wirksame Drop-ins und `LH_INSTALL_ROOT` müssen gegen die geprüfte Unit gebunden sein.

**Konsequenz:** Eine sichere A-Variante bräuchte mindestens (a) einen Start-Barrier im Dienstpfad vor dem ersten Profilzugriff, (b) Datei-/Bundle-Identität statt nur Verzeichnis-Inode, (c) eine Listener-/Instanzbindung für Health und (d) eine vollständige Bindung der Unit. Das ist deutlich mehr als der ursprünglich als „einfach“ gedachte Resolver und berührt Deploy-/Produktionspfade. Für M0 ist das nicht die verhältnismäßige Variante.

---

## 4. Option B — Automatischen Updatepfad zurückstellen, manueller Pfad

### 4.1 Was „deaktiviert“ bedeutet

`scripts/update-server.sh` wird für M0 aus dem unterstützten Produktpfad genommen:

- Aufruf endet mit einer klaren Meldung (`AUTOMATIC_UPDATES_DEFERRED`) und Verweis auf den manuellen Pfad; **oder** das Skript wird aus dem Release/der Doku entfernt.
- Die UI-/Doku-Verweise auf den Ein-Befehl-Updater werden entfernt bzw. als „nicht in M0“ markiert (Produktionsänderung außerhalb des Updaters).
- Die automatische Aktualisierung wird als separates Post-M0-Ticket geführt.

### 4.2 Manueller Pfad und notwendige Sicherungen

Der bestehende manuelle Pfad in `docs/setup-and-operation.md` §6.3 ist dokumentiert, aber **nicht äquivalent sicher**: Er enthält keine SQLite-Downgrade-/Schema-Prüfung, keinen automatischen Rollback und keine Verifikation des effektiven Profils. Der unabhängige Review nennt drei Pflichtbausteine, damit Option B den T2-Sicherheitsvertrag inhaltlich erhält:

1. **Read-only Kompatibilitätswerkzeug** (z. B. `scripts/check-update-compat.sh <bundle-dir> --data-dir <absoluter-pfad>`): prüft Ziel-Bundle, aktuelles Bundle und `standalone.prev`; Eingaben sind der explizite, kanonische Profilpfad und das konkrete Bundle. Abgedeckt werden Metadaten/Semver-Fallback, alle elf Marker und `PRAGMA user_version` einschließlich WAL und Journal — ohne das Profil zu verändern. Fehlende, mehrdeutige oder unlesbare Eingaben sperren. Die Prüflogik des Updaters (`classify_bundle`, `inspect_data_dir_compat`) wird wiederverwendet.
2. **Runbook mit verbindlichen Prüfpunkten:** Der Bediener bestätigt zuerst die tatsächliche Profil-, Bundle- und Port-Zuordnung und hält sie für das Wartungsfenster stabil. Backup, verifiziertes Staging und exklusiver Wartungszugriff gehen dem Stopp voraus. Die Prüfung läuft vor und nach dem verifizierten Stopp sowie erneut vor jedem Rollback. Der Tausch erhält `standalone.prev`; bei gesperrtem Rollback bleiben Dienst und Bundles im dokumentierten Offline-Recovery-Zustand. Ein erlaubter Wiederanlauf braucht eine der Unit zugeordnete Health-Prüfung (Listener-PID = MainPID, keine zweite Instanz auf dem Port, Profil/Port aus `/proc/<MainPID>/environ`).
3. **Freigegebene Änderung des Lieferumfangs:** Ein-Befehl-Pfad in Skript, UI und Doku deaktivieren bzw. auf den manuellen Ablauf verweisen. Im isolierten LXC abnehmen: Legacy-Upgrade, Downgrade-Blockade, erlaubter Rollback und Rollback-Blockade nach DB-Veröffentlichung. Automatischer Ablauf und automatische Rollback-Zusage entfallen aus T2; T5 erhält das passende Abnahmekriterium.

Zusätzlich: Tests für das Werkzeug; die bisherigen 25 Updater-Vertragstests entfallen bzw. werden auf den manuellen Prüfpfad reduziert. B3-Stoppverifikation und B4-Cleanup müssen im Werkzeug/Runbook erhalten bleiben; die B2-Nachprüfung nach dem Stopp ist verpflichtender Runbook-Schritt.

### 4.3 M0-Wirkung

- **T2 wird nicht wie geplant geliefert.** Das Ticket muss auf „DEFERRED / manueller Pfad“ umgeschrieben werden; die M0-08-Plan-Zusage „fail-closed Upgrade-/Rollback-Vertrag in `scripts/update-server.sh`“ wird geändert.
- **T5-Abnahmekriterium** „realer `update-server.sh`-Lauf“ wird durch den manuellen LXC-Lauf ersetzt.
- **Checkpoint/STATUS/REVIEWS/Plan** brauchen eine ausdrückliche Scope-Änderung mit Nutzerfreigabe.
- **UI:** Der Hinweis auf den Ein-Befehl-Updater muss entfernt/geändert werden — eine Produktionsänderung außerhalb des Updaters, die ihrerseits getestet werden muss.
- **Sicherheitsvertrag:** Nur erhalten, wenn das Preflight-Werkzeug und das Runbook die T2-Guards wirklich abdecken. Sonst entfällt ein akzeptierter Sicherheitsvertrag.

### 4.4 Aufwand, Komplexität, Restrisiko

| Punkt | Einschätzung |
|---|---|
| Updater deaktivieren/entfernen | 2–3 h |
| Kompatibilitätswerkzeug + Tests | 6–8 h |
| Runbook + LXC-Abnahme | 4–6 h |
| T2/T5/Plan/UI-Umscope + Doku | 3–4 h |
| Finale Plattformgates (Linux-Vollsuite ca. 66 min, Windows-Vollsuite ca. 35 min, M0 ca. 21 min, gezielt/Build/Smoke) | ca. 2–3 h Laufzeit/Setup |
| Frontier-Review-Zyklus | 1 Kalendertag |
| **Gesamt** | **ca. 2–3 Arbeitstage + Gates + Review-Latenz** |
| Restrisiko | **mittel:** Bedienfehler und keine automatische Rollback-Zusage bleiben; durch Pflichtwerkzeug und Runbook beherrschbar. Scope-Change-Risiko im Review bleibt, ist aber explizit freizugeben. |
| Umkehrbarkeit | mittel: automatischer Updater müsste später neu gebaut und erneut reviewt werden. |

**Vorteile:** Kleinste Code-Oberfläche im Auto-Updater; keine weiteren systemd-Auflösungsrunden; M0 kann sich auf den manuellen, explizit parametrisierten Pfad konzentrieren.

**Nachteile:** Verlust der Ein-Befehl-Automatisierung; T2 wird nicht wie zugesagt geliefert; Sicherheitsvertrag nur mit zusätzlichem Werkzeug/Disziplin haltbar; UI-/Doku-Änderungen außerhalb des Updaters; Reviewer könnte den M0-Abschluss als unvollständig bewerten.

---

## 5. Vergleich

| Kriterium | Option A (Identitäts-Updater) | Option B (manueller Pfad) |
|---|---|---|
| Automatisierter Updater | **bleibt** | entfällt vorerst |
| T2-Vertrag | in der vorliegenden Form **nicht erfüllt** (Review-NO-GO); revidierte A nur mit Start-Barrier | mit Pflichtwerkzeug + Runbook inhaltlich haltbar; Ticket-Umscope |
| B2/B3/B4/S1/T11 | B2 setzt verifizierte Identität voraus; ohne Start-Barrier nicht sicher | B2 als Runbook-Schritt; B3/B4 im Werkzeug/Runbook; S1/T11 unverändert |
| Systemd-Auflösungsfläche | stark reduziert, aber Start-/Datei-/Listener-Bindung fehlt | keine (nur explizite Parameter) |
| Restrisiko Sicherheit | **hoch** in der vorliegenden Form; revidiert mittel–hoch | **mittel** (Bedienfehler/Scope) |
| Restrisiko Review | **hoch** (NO-GO bereits erfolgt) | mittel (Scope-Change muss freigegeben werden) |
| Aufwand | ca. 2 Tage war zu optimistisch; revidierte A ca. 3–4 Tage | ca. 2–3 Tage + Gates + Review |
| M0-Doku-/Zahlenänderung | moderat (Testzahl, SHA, Evidenz) | groß (T2/T5/Plan/UI/Scope) |
| Produktnutzen | Ein-Befehl-Upgrade bleibt (nur mit Start-Barrier) | manueller Betrieb, späteres Ticket |
| Umkehrbarkeit | hoch | mittel |

---

## 6. Empfehlung

**Option B — mit verpflichtendem Kompatibilitätswerkzeug und ausdrücklichem T2/T5-Umschnitt.**

Der unabhängige Review hat die ursprüngliche Empfehlung A überzeugend verworfen. Die Gründe sind nicht mit einem weiteren Resolver-Fix zu beheben: Es fehlt die Bindung an den **nächsten Start**, an die **tatsächlich sichtbaren Profildateien/das Bundle** und an den **Listener derselben Instanz**. Eine sichere A-Variante bräuchte einen Start-Barrier im Dienstpfad, Datei-/Bundle-Identität und eine Listener-Zuordnung — also Deploy-/Produktionsänderungen und mehr Komplexität, nicht weniger. Das widerspricht dem Ziel eines verhältnismäßigen M0-Abschlusses.

Option B ist der verhältnismäßige Weg, **wenn** die drei Pflichtbausteine aus §4.2 umgesetzt werden:

- das read-only Kompatibilitätswerkzeug mit explizitem, kanonischem Profilpfad und vollständiger Marker-/Schema-Prüfung für Ziel, aktuelles Bundle und `standalone.prev`;
- das Runbook mit Identitätsbestätigung, Wartungsfenster, Prüfung vor/nach dem Stopp und vor jedem Rollback;
- die freigegebene Deaktivierung des Ein-Befehl-Pfads in Skript/UI/Doku und die LXC-Abnahme des manuellen Ablaufs.

Ohne das Werkzeug wäre B eine Abschwächung des akzeptierten T2-Vertrags und sollte nicht gewählt werden. **Eine revidierte A** bleibt nur dann eine Option, wenn die Ein-Befehl-Zusage für M0 bindend ist und der Nutzer den Start-Barrier plus die zusätzlichen Produktions-/Deploy-Änderungen ausdrücklich freigibt; dann ist der Aufwand höher und das Restrisiko bleibt mittel–hoch.

**Status quo (weiter iterativ B1 fixen)** ist nicht empfohlen: Der letzte Fix ist uncommittet, die realen Proben I/J sind nicht bestätigt, und die Review-Historie zeigt eine offene Randfallfläche. Der Aufwand für einen weiteren Zyklus ist kleiner, aber das Restrisiko eines weiteren NO-GO ist hoch.

---

## 7. Entscheidungsvorlage

**Bitte entscheiden:**

- [ ] **B — Automatischen Updatepfad zurückstellen, manuellen Pfad mit Pflichtwerkzeug härten** (Empfehlung des unabhängigen Reviews)
  - Freigabe der T2/T5/Plan-Umscope-Änderung: T2 liefert für M0 den manuellen, werkzeuggestützten Pfad; die automatische Aktualisierung wird ein separates Post-M0-Ticket.
  - Freigabe des read-only Kompatibilitätswerkzeugs als T2-Ersatz (expliziter kanonischer Profilpfad; Ziel-/aktuelles/`standalone.prev`-Bundle; Metadaten/Semver; alle elf Marker; `PRAGMA user_version` inkl. WAL/Journal; keine Mutation; fail-closed bei fehlenden/mehrdeutigen/unlesbaren Eingaben).
  - Freigabe der UI-/Doku-Deaktivierung des Ein-Befehl-Pfads und des manuellen Runbooks.
  - Danach: manueller LXC-Nachweis (Legacy-Upgrade, Downgrade-Blockade, erlaubter Rollback, Rollback-Blockade nach DB-Veröffentlichung), finale Plattformgates, Doku, neuer Frontier-Review.
- [ ] **A-revidiert — Ein-Befehl-Updater bleibt, aber mit Start-Barrier und Datei-/Listener-Identität**
  - Nur wenn die Ein-Befehl-Zusage für M0 bindend ist.
  - Freigabe von Produktions-/Deploy-Änderungen: Sperre im tatsächlichen Startpfad vor dem ersten Profilzugriff; Datei-/Bundle-Identität; Listener-/Instanzbindung für Health; vollständige Bindung von `ExecStart`, `User`, `WorkingDirectory`, Drop-ins und `LH_INSTALL_ROOT`.
  - Danach: deutlich größerer TDD-/LXC-/Gate-Aufwand (ca. 3–4 Tage + Review), Restrisiko mittel–hoch.
- [ ] **Stop / andere Lösung** — keine Implementierung.

**Nicht Teil der Entscheidung:** Merge, Push, M1, Änderung von B2/B3/B4/S1/T11, Unterstützung beliebiger systemd-Layouts.

---

## 8. Fragen an den unabhängigen GPT-6.2-Sol-High-Architekturreview

1. Ist der Identitätsnachweis aus 3.2 vollständig? Gibt es einen Weg, vor dem Stopp, nach dem Stopp oder beim nächsten Start ein anderes Profil/einen anderen Port zu prüfen oder zu starten?
2. Ist der feste Installationsvertrag aus 3.1 ausreichend eng und gleichzeitig praktikabel für die ausgelieferte Unit? Ist die explizite `LH_ENV_FILE`-Ausnahme für Tests/Custom-Installationen vertretbar?
3. Erhält Option A den T2-Sicherheitsvertrag inhaltlich vollständig (Downgrade-/Schema-Guard, Rollback-Blockade, Stop-Verifikation, Health)?
4. Sind B2/B3/B4/S1/T11 durch Option A nachweislich unberührt? Gibt es Regressionen in den bestehenden Vertragstests?
5. Ist die Aufwands-/Risikoschätzung realistisch? Welche Arbeit fehlt (Tests, LXC, Doku, Evidenz)?
6. Ist Option B ohne Preflight-Werkzeug vertretbar? Falls nein, welchen Mindestumfang muss das Werkzeug haben, um T2 zu erhalten?
7. **Urteil:** GO/NO-GO für Option A als Implementierungsgrundlage; konkrete Blocker mit Datei/Zeile/Logbeleg; Empfehlung A oder B; nicht blockierende Hinweise.

**Grenzen des Reviews:** strikt read-only, keine Dateiänderung, kein Testlauf, kein Commit/Push, kein Dienst-Start/Stop, keine LXC-/Proxmox-Änderung, keine echten Profile. Kein Merge/Push/M1.

---

## 9. Review-Ergebnis

**Reviewer:** GPT-6.2-Sol-High (Codex-Provider, `reasoningEffort=high`), frische unabhängige Read-only-Session, 2026-12-11.
**Geprüfte Vorlage:** diese Datei; zusätzlich T2/T5, `REVIEWS.md`, `scripts/update-server.sh` (`bb6fc1b9`), Vertragstests, ausgelieferte Unit/Env-Vorlage, `docs/setup-and-operation.md` §6.3/§6.4.
**Urteil:** **NO-GO für Option A in der vorliegenden Form.**

### 9.1 Blockierende Befunde

1. **Vorprüfung ≠ nächster Start.** Zwischen Vorprüfung und Neustart können Env-Datei, Unit oder Drop-in geändert werden; systemd liest sie beim Start neu. Der Post-Start-Vergleich kommt zu spät, weil die Anwendung vorher bereits Recovery ausgeführt oder `learnharness.db` veröffentlicht haben kann. `NeedDaemonReload=no` beschreibt nur den Manager-Ladezustand; `ExecMainStartTimestampMonotonic` und Datei-`mtime` haben unterschiedliche Zeitbasen. Eine sichere A-Variante braucht eine Sperre im tatsächlichen Startpfad **vor** dem ersten Profilzugriff — für Upgrade, B2-Wiederanlauf und Rollback.
2. **Verzeichnis-Inode ≠ Profilinhalt/Bundle.** Ein dateispezifischer Bind-Mount auf `learnharness.db` kann den Verzeichnis-Inode unverändert lassen; der Dienst sieht dann Schema 2, während der Updater Schema 1 prüft. Auch ein Mount auf einem Recovery-Unterverzeichnis fällt durch. `RootDirectory=`/`RootImage=` können dasselbe Profil einbinden, während `ExecStart` ein anderes `server.js` sieht. Ein verschwundener/nicht verifizierbarer Pfad muss auch beim Rollback sperren; der committete Guard behandelt einen negativen Existenzcheck derzeit als Erfolg.
3. **Loopback-Health ≠ dieselbe Instanz.** Ein Dienst mit `PrivateNetwork=` kann im eigenen Namespace auf Port 3000 lauschen, während eine zweite Instanz im Host-Namespace auf Port 3000 ebenfalls `200 {"ok":true}` liefert. Probe, `/proc`-Vergleich und Health können gleichzeitig grün sein. Die Health-Antwort muss dem Listener derselben Unit und Startinstanz zugeordnet sein; `LH_HEALTH_URL` darf diese Bindung nicht umgehen.
4. **Fester Vertrag nicht vollständig durchgesetzt.** `ExecStart`, Benutzer, Arbeitsverzeichnis, wirksame Drop-ins, Start-Hooks und ein abweichendes `LH_INSTALL_ROOT` werden nicht ausreichend gebunden. Für M0 braucht es eine ausdrücklich geprüfte Standard-Unit mit definiertem Installationsroot, ohne wirksame Abweichungen und mit kontrolliertem Wartungsfenster.

### 9.2 Wirkung auf T2 und die akzeptierten Verträge

- **B2 ist von B1 abhängig:** Die Prüfung nach dem Stopp und der Wiederanlauf des kompatiblen aktuellen Bundles sind nur auf dem verifizierten Profil sicher; dasselbe gilt für die Rollback-Prüfung mit `standalone.prev`. Bei Identitätsverlust muss der Updater einen gegebenenfalls gestarteten Dienst verifiziert stoppen und die Bundles für die Offline-Recovery erhalten.
- **B3** muss auf allen Stopppfaden greifen; **B4** lässt sich mit der bestehenden privaten SQLite-Probe samt Cleanup erhalten; **S1** mit verifiziertem unprivilegiertem Probe-Benutzer und Ausgabe ausschließlich der zwei benötigten Werte; **T11/T7** benötigen keine fachliche Änderung.
- Die historischen LXC-Logs zeigen die zu erhaltende Wirkung: B2 blieb mit Schema 2 und Schema-1-Bundle gestoppt; das veröffentlichte SQLite-Profil ließ das Legacy-`standalone.prev` unangetastet.

### 9.3 Empfehlung des Reviews

**Option B** mit den drei Pflichtbausteinen aus §4.2 (read-only Kompatibilitätswerkzeug, Runbook, freigegebene Lieferumfangsänderung). Ohne eigenes Pflichtwerkzeug ist B nicht vertretbar. Die Aufwandsschätzung von 2–3 Arbeitstagen ist bei Wiederverwendung der Prüflogik plausibel; dazu kommen die finalen Plattformgates und der unabhängige Review. Bleibt die Ein-Befehl-Zusage bindend, bleibt das Gate bis zu einer revidierten und abgenommenen A offen.

### 9.4 Evidenzgrenze

Der Review erfolgte strikt lesend. Script-Referenzen beziehen sich auf `bb6fc1b9`; die geparkten Teständerungen wurden nur als Kontext gelesen. Das M0-08-Reviewprotokoll endet bei Runde 6; Runde 7 ist in dieser Vorlage zusammengefasst, die LXC-Proben I/J sind unbestätigt. Die neuen Gegenbeispiele sind aus Vorlage, Code und Plattformdokumentation hergeleitet. **M0-08 bleibt `UNVERIFIED`.**

[Originaler Review-Thread](t3-thread://v2/a25dc334-6b1b-4850-815b-4f0018748ad6/thread:delegated-task:command%3Amcp%3A7621c5cb-487f-471e-9c17-156bdb4b7ce9%3Adelegate-task%3Ae4f53885-b368-49e2-8f14-b01359c985ee)
