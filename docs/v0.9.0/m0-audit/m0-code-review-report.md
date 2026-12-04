Der unabhängige Code-Review von M0-01 bis M0-06b (`514a771b^..86be9a70`) wurde durch einen frischen Thread auf **GPT 6.2 Sol (`reasoningEffort: "high"`)** durchgeführt:  
Review-Thread: Independent Code Review: M0-01..M0-06b (SQLite)

Unten folgt der vollständige, ungekürzte Bericht mit allen Befunden.

---

## 1. Kurzfazit & Vor-M0-07-Entscheidung

**Keine Freigabe für M0-07 auf Basis von `86be9a70`.** Der Merge kann einen bestätigten Schreibvorgang aus einem zweiten Prozess verlieren und trotzdem Erfolg melden. Das wurde für einen Chat-Titel und eine atomar ersetzte Prompt-Datei im selben Merge reproduziert. Weitere reproduzierte Blocker sind ein Windows-Dry-Run, der Live-Dateien verändert, eine Migration, die eine zwischenzeitlich entstandene Ziel-DB überschreibt, sowie der Verlust von Library-Änderungen und Evidenzreferenzen beim Merge.

- **Vor M0-07 zwingend beheben (15 Befunde: `3.1`–`3.13`, `4.2`–`4.4`):**
  - Exklusiven Profilzugriff als durchsetzbaren Vertrag des Restore-Kerns festlegen (`3.1`).
  - Staging-Hardlinks von in-place Windows-Fallback-Rewrites entkoppeln, damit Dry-Runs/Aborts niemals Live-Dateien verändern (`3.2`).
  - Legacy-Migration ohne Überschreiben einer zwischenzeitlich entstandenen Ziel-DB und ohne gemeinsame `.migrating`-Kollision veröffentlichen (`3.3`).
  - Anhangsintegrität (`<id>.meta.json`, vollständige Referenzsuche, Hash-Gegenprüfung) bei Export und Aktivierung erzwingen (`3.4`).
  - Desktop-Anhänge in denselben atomaren Import aufnehmen statt vorab ins Live-Profil hochzuladen (`3.5`), und den Desktop-/Server-Transport speicherbegrenzt umbauen + Merge-Ergebnis gegen den 256-MiB-Core-Deckel prüfen (`3.10`, `4.3`).
  - Evidenz-ID-Remapping in Watchpoints/Observations sowie Korrektur-Reihenfolge/Konfliktbehandlung fixen (`3.6`).
  - Bestehende Merge-Regeln für Study Library (`planLibraryRestore`-Ergebnis wirklich anwenden), Graph (`sources.json`, `source-organization.json`, `positions.json`) und Chats (volle Legacy-Zeitstempel-Auflösung) herstellen (`3.7`, `3.8`).
  - Fachliche Payload-/Referenz-/Digest-Prüfung vor Aktivierung (nicht nur physisches `integrity_check`) und saubere Ziel-DB-Semantik beim Legacy-Import (`3.9`).
  - Ausschlussfilter für `.env*`, `user-auth.json*`, `*-credentials.json*`, `search.db*`, `library-search.db*`, `*.extracted.json` + V1-Import-Checksum-Umgang konsistent schließen (`3.11`).
  - Store-/Transaktions-Paritätslücken (`modifiedAt`, Event-Emission erst nach äußerem Commit, WAL-Wechsel erst nach Schema-Version-Check, `snapshotAppDb`-Checkpoint, Promise-Handle-Schutz) sowie Desktop-`hasData`/`activity-index.json`-Lücken schließen (`3.12`, `3.13`, `4.2`, `4.4`).
- **In M0-07 absichern (5 Pflichtbedingungen: `4.1`, `5.1`–`5.4`):**
  - Exklusivitäts- und Drain-Vertrag in Server, Electron, Hintergrundarbeit und ggf. Mehrprozess-Topologie durchsetzen (`5.1`, `4.1`).
  - Recovery vor Migration und vor dem ersten `getAppDb()`-/Store-Zugriff ausführen (`5.2`).
  - Alle Backup-API-Einstiegspunkte, Store-Bindings, Queues und Folgeaktionen (Plugin-Reload, Activity-Rebuild) gemeinsam umschalten (`5.3`).
  - Paketiertes Windows-Electron mit genau einem Bestätigungsdialog am vertrauenswürdigen IPC-Einstieg und verifiziertem WAL-Handling abnehmen (`5.4`).

**Zur Isolation:** Die Isolation ist im Diff gewahrt ([config.ts](../../../config.ts#L24-L49), [stores.ts](../../../src/server/stores.ts#L9-L34)). WAL-Parameter, Savepoints, schlanke Chat-Liste, transaktionale Evidenzverarbeitung und vorberechnete ExamSim-Zusammenfassung sind grundsätzlich vorhanden ([db.ts](../../../src/store/sqlite/db.ts#L54-L60), [chats.ts](../../../src/store/sqlite/chats.ts#L218-L231), [learner.ts](../../../src/store/sqlite/learner.ts#L130-L193), [exam-sim.ts](../../../src/store/sqlite/exam-sim.ts#L63-L99)).

---

## 2. Sonderanalyse: Schreibvorgang zwischen Merge-Kopie und Austausch

**Ja, ein bestätigter Stand kann danach fehlen (Lost Update).** In einer Zwei-Prozess-Probe an einem isolierten synthetischen Profil beendete der zweite Prozess einen SQLite-Commit (neuer Chat-Titel) und einen atomaren Datei-Rename (neue Prompt-Datei) nach Erstellung der Merge-Kopie, aber vor dem Swap. Beide neuen Werte waren im Live-Profil lesbar. Der Merge meldete anschließend Erfolg, legte ein Sicherheitsbackup an und hinterließ bei beiden Werten wieder den alten Stand.

### Genauer Code-Ablauf (heute erzwungen vs. Lücken)

1. **Eintritt und Warteschlangen:** Der produktive Restore prüft `v2RestoreInFlight` und `assertNoActiveWorkForRestore()`, setzt sein Flag und belegt die Queues für Backup, Library, Goals, Learner, ExamSim und Activity.
   - `v2RestoreInFlight` ist modul-lokal; die Library-Queue ist modul-lokal; die SQLite-Queues teilen ihren Zustand nur per `globalThis` innerhalb **eines** Node-Isolates.
   - `assertNoActiveWorkForRestore()` prüft nur laufende Turns/Jobs/Extraktionen/Curator — es sperrt keine neu eintreffenden Operationen.
   - Bestehende Goals-, Learner- und ExamSim-Aufrufer importieren teilweise noch die JSON-Queues.
   - Belege: [backups-v2.ts](../../../src/server/backups-v2.ts#L112), [backups-v2.ts](../../../src/server/backups-v2.ts#L2181-L2204), [backups-v2.ts](../../../src/server/backups-v2.ts#L2533-L2550), [queues.ts](../../../src/store/sqlite/queues.ts#L1-L28), [library.ts](../../../src/server/library.ts#L65-L74), [backups.ts](../../../src/server/backups.ts#L55-L77).
2. **Kopie der Datenbank:** Nach asynchroner Extraktion und zweitem Guard erzeugt `createConsistentDbSnapshot()` per `VACUUM INTO` die Staging-Datei `.merged-out/learnharness.db`. Die Merge-Transaktion (`BEGIN IMMEDIATE`) schützt nur diese **Staging-DB**. Ab dem Ende des Snapshots nimmt die Live-DB weitere Commits an.
   - Belege: [backups-v2.ts](../../../src/server/backups-v2.ts#L2198-L2204), [backups-v2.ts](../../../src/server/backups-v2.ts#L2232-L2247), [backups-v2.ts](../../../src/server/backups-v2.ts#L251-L268), [db.ts](../../../src/store/sqlite/db.ts#L180-L190), [backups-v2.ts](../../../src/server/backups-v2.ts#L1078-L1090).
3. **Kopie der Dateien:** Dateibereiche mit Importdaten werden separat vorbereitet (Hardlinks). Ersetzt ein anderer Prozess danach eine Live-Datei atomar per Rename, zeigt der Staging-Hardlink weiter auf den alten Inode; neu angelegte Pfade fehlen in der Staging-Kopie. In-place-Schreibvorgänge auf einen verlinkten Inode verändern dagegen Live- und Staging-Ansicht gemeinsam. DB und Dateien haben keinen gemeinsamen, gegen spätere Änderungen geschützten Zeitpunkt.
   - Belege: [backups-v2.ts](../../../src/server/backups-v2.ts#L1522-L1543), [backups-v2.ts](../../../src/server/backups-v2.ts#L2052-L2065).
4. **Sicherheitsbackup und WAL:** Das Sicherheitsbackup entsteht **nach** dem Aufbau der Merge-Kopie (kann den konkurrierenden Commit enthalten, wenn er davor lag). Danach wird die Live-DB gecheckpointet und geschlossen — damit landet ein bestätigter Commit in der **alten** DB, die gleich weggeswappt wird. Weder Live-DB noch Sicherheitsbackup werden gegen die Merge-Basis verglichen oder erneut gemergt. Ein bereits abgeschlossener Schreibvorgang hält keinen WAL-Lock mehr, der den Swap blockieren würde.
   - Belege: [backups-v2.ts](../../../src/server/backups-v2.ts#L2266-L2272), [backups-v2.ts](../../../src/server/backups-v2.ts#L214-L235).
5. **Swap und Commit:** Das Journal protokolliert Pfade/Originale, die Originale werden verschoben, die ältere Merge-DB und die vorbereiteten Dateien eingesetzt, und das Journal wird gelöscht. Nach erfolgreichem Commit entfernt `finally` die Rollback-Kopie. Recovery rollt nur einen **unterbrochenen** Swap zurück — ein abgeschlossener Swap gilt als verbindlich.
   - Belege: [backups-v2.ts](../../../src/server/backups-v2.ts#L2274-L2324), [backups-v2.ts](../../../src/server/backups-v2.ts#L2517-L2529).

### Grenze des Befunds & Konsequenz für M0-07
- **Innerhalb desselben Node-Isolates** gibt es zwischen Snapshot und Swap kein `await`, sodass ein gewöhnlicher Request dort nicht hineinläuft (Interleaving ist jedoch während Extraktion und Queue-Wartezeit möglich). **Jenseits des Isolates** (zweiter Prozess, Worker, externer Dateischreiber) ist das Fenster auch im synchronen Abschnitt offen.
- **Konsequenz:** Bloßes Umstellen der Imports auf die neuen Queues in M0-07 reicht **nicht**, weil Chat-/Job-Writes, direkte ExamSim-/Goals-Pfade, Activity-Rebuilds und Dateischreiber gar nicht durch diese Queues laufen ([SQLite chats.ts](../../../src/store/sqlite/chats.ts#L259-L278), [SQLite jobs.ts](../../../src/store/sqlite/jobs.ts#L58-L85), [server/exam-sim.ts](../../../src/server/exam-sim.ts#L241-L335), [server/goals.ts](../../../src/server/goals.ts#L257-L299), [server/activity-index.ts](../../../src/server/activity-index.ts#L60-L89)).
- **Was vor M0-07 nötig ist vs. was M0-07 tun muss:** Der Restore-Kern braucht bereits vor M0-07 einen expliziten, prüfbaren Exklusivitätsvertrag (von der ersten Ziel-Lesung bis zu Commit/Recovery; bei optimistischem Ansatz zusätzlich eine gemeinsame Revision für DB + Dateibereiche plus Sperre zwischen letzter Prüfung und Swap). M0-07 muss diesen Vertrag für alle Writer der unterstützten Prozesstopologie durchsetzen.

---

## 3. Nachgewiesene Fehler

### 3.1 Bestätigte DB- und Dateischreibvorgänge gehen beim Merge verloren
- **Schweregrad:** `Kritisch` · **Einordnung:** `Vor M0-07 beheben`
- **Datei und Zeile:** [backups-v2.ts](../../../src/server/backups-v2.ts#L2232-L2247), [backups-v2.ts](../../../src/server/backups-v2.ts#L2266-L2324)
- **Konkrete Auswirkung:** Der in Abschnitt 2 reproduzierte Merge installiert einen älteren Zustand und meldet Erfolg. Der Restore-Einstiegspunkt setzt die dafür nötige Exklusivität heute weder voraus noch prüft er sie.
- **Fehlender Abnahmetest:** Zweiten Prozess nach DB-Snapshot und Datei-Cloning (einmal vor und einmal nach dem Sicherheitsbackup) schreiben lassen. Der Writer muss bis zum Commit warten oder der Merge kontrolliert abbrechen; jeder bestätigte Stand muss danach im Ziel lesbar sein.

### 3.2 Windows-Dry-Run schreibt über Hardlinks ins Live-Profil
- **Schweregrad:** `Hoch` · **Einordnung:** `Vor M0-07 beheben`
- **Datei und Zeile:** [backups-v2.ts](../../../src/server/backups-v2.ts#L1522-L1543), [backups-v2.ts](../../../src/server/backups-v2.ts#L1853-L1857), [backups-v2.ts](../../../src/server/backups-v2.ts#L1951-L1955), [backups-v2.ts](../../../src/server/backups-v2.ts#L1993-L2001), [atomic-write.ts](../../../src/store/atomic-write.ts#L53-L65)
- **Konkrete Auswirkung:** Das Staging verlinkt u. a. Graph- und Plugin-Dateien per Hardlink. Nachfolgende Rewrites erlauben den Windows-Fallback, der die Zieldatei mit `"w"` öffnet — bei einem Hardlink mutiert das den Live-Inode, noch bevor Sicherheitsbackup und Journal existieren. Mit injiziertem `EPERM` wurde im Dry-Run ein eingehender Graphknoten direkt in die Live-Datei geschrieben.
- **Fehlender Abnahmetest:** Windows-Sharing-Verletzung für `nodes.jsonl`, `coverage.jsonl` und `flashcards.json` im Staging erzwingen. Dry-Run und abgebrochener Merge müssen die Live-Dateien bytegenau unverändert lassen.

### 3.3 Migration kann eine bereits installierte Ziel-DB überschreiben
- **Schweregrad:** `Hoch` · **Einordnung:** `Vor M0-07 beheben`
- **Datei und Zeile:** [migrate-legacy.ts](../../../src/store/sqlite/migrate-legacy.ts#L1174-L1195), [migrate-legacy.ts](../../../src/store/sqlite/migrate-legacy.ts#L1235-L1249), [atomic-write.ts](../../../src/store/atomic-write.ts#L85-L99)
- **Konkrete Auswirkung:** `existsSync()` und die Veröffentlichung per `renameRetryingSync(..., false)` sind getrennt. `false` deaktiviert nur den In-place-Fallback; `fs.renameSync` kann weiterhin ein zwischenzeitlich entstandenes Ziel überschreiben. In der Probe wurde eine im `beforeActivate`-Hook entstandene gültige Ziel-DB überschrieben und `migrated` gemeldet. Parallele Migrationen teilen zudem denselben `.migrating`-Pfad und können sich gegenseitig das Staging entfernen.
- **Fehlender Abnahmetest:** Konkurrierende Ziel-DB unmittelbar vor Veröffentlichung installieren und ihre Bytes prüfen. Zwei gleichzeitige Aufrufe sowie echten Prozessabbruch vor Veröffentlichung testen: der Gewinner bleibt unverändert, Wiederanlauf schließt ohne Duplikate ab.

### 3.4 Anhangsintegrität wird weder beim Export noch bei der Aktivierung vollständig erzwungen
- **Schweregrad:** `Hoch` · **Einordnung:** `Vor M0-07 beheben`
- **Datei und Zeile:** [backups-v2.ts](../../../src/server/backups-v2.ts#L323-L369), [backups-v2.ts](../../../src/server/backups-v2.ts#L676-L699), [backups-v2.ts](../../../src/server/backups-v2.ts#L904-L950), [attachments.ts](../../../src/server/attachments.ts#L370-L404), [migration.ts](../../../src/server/migration.ts#L324-L363)
- **Konkrete Auswirkung:** Der Export scannt nur drei JSON-Spalten und übersieht Anhänge, die nur als URL im Text oder in ausgelassenen Chat-/Job-Feldern vorkommen. Für erkannte IDs reicht ein Binary mit passendem Hash, selbst wenn `<id>.meta.json` fehlt — der Live-Resolver benötigt diese Metadatei aber zwingend. Der Restore prüft weder Vollständigkeit pro DB-Referenz noch den Binary-Hash gegen die Anhangs-ID. Ein formal gültiges Archiv kann nach Restore unauflösbare Anhänge enthalten.
- **Fehlender Abnahmetest:** Nach DB-Snapshot nur `<id>.meta.json` entfernen; separat einen Anhang nur über Textlink oder Job referenzieren. Beim Restore fehlende Metadatei, falschen Binary-Hash und fehlende Referenz testen. Erfolg nur bei Auflösung über `resolveAttachmentFile()`.

### 3.5 Desktop-Import schreibt Anhänge vor dem atomaren Merge
- **Schweregrad:** `Hoch` · **Einordnung:** `Vor M0-07 beheben`
- **Datei und Zeile:** [local-migrate-v2.cjs](../../../electron/local-migrate-v2.cjs#L492-L545), [local-migrate-v2.cjs](../../../electron/local-migrate-v2.cjs#L552-L589), [local-migrate-v2.cjs](../../../electron/local-migrate-v2.cjs#L598-L615)
- **Konkrete Auswirkung:** Electron lädt Anhänge einzeln ins Live-Profil hoch, **bevor** der Merge startet. Ein späterer Abbruch hinterlässt hochgeladene Anhänge. Scheitert ein Upload, wird nur `skippedAttachments` hochgezählt, und der anschließende DB-Import kann trotzdem `ok: true` mit fehlenden Anhängen melden. Zudem entsteht der SQLite-Snapshot erst nach den Uploads.
- **Fehlender Abnahmetest:** Nach einem erfolgreichen Anhangs-Upload den zweiten Upload und separat den späteren Merge scheitern lassen. Nach Abbruch/Recovery müssen DB und sichtbare Anhänge unverändert sein; bei Erfolg müssen Referenzen, Metadaten und Binaries aus demselben Quellstand stammen.

### 3.6 Evidenz-Merge verliert Referenzen und kann die wirksame Bewertung ändern
- **Schweregrad:** `Hoch` · **Einordnung:** `Vor M0-07 beheben`
- **Datei und Zeile:** [backups-v2.ts](../../../src/server/backups-v2.ts#L1020-L1039), [backups-v2.ts](../../../src/server/backups-v2.ts#L1293-L1329), [backups-v2.ts](../../../src/server/backups-v2.ts#L1346-L1379), [contracts/learner.ts](../../../src/core/contracts/learner.ts#L304-L329), [learner-memory.ts](../../../src/server/learner-memory.ts#L819-L829)
- **Konkrete Auswirkung:** Bei identischem `dedupeKey` behält der Merge die Ziel-ID, aber eingehende Watchpoints und Observations behalten ihre abweichenden `evidenceIds`. In der Probe entstand ein Watchpoint mit nicht auflösbarer `evidenceId` (kann deterministische Watchpoint-Auflösung falsch auslösen). Außerdem sortiert der Merge Korrekturen nach `at`, während die Vertragsfunktionen die Array-Reihenfolge als Anwendungshistorie lesen — eine rückdatierte Korrektur kann dadurch ihre Wirkung verlieren. Unterschiedliche Payloads unter derselben Korrektur-ID werden still auf den Zielwert reduziert.
- **Fehlender Abnahmetest:** Dieselbe logische Evidenz mit unterschiedlichen IDs, abhängigen Watchpoint-/Observation-Referenzen und getrennten Korrekturen zweimal mergen; jede Referenz muss auflösbar bleiben. Rückdatierte `restore`-Korrektur nach `exclude` und ID-Konflikt mit unterschiedlichem Inhalt testen.

### 3.7 Study-Library-Merge verwirft den aufgelösten Konfliktplan
- **Schweregrad:** `Hoch` · **Einordnung:** `Vor M0-07 beheben`
- **Datei und Zeile:** [library.ts](../../../src/server/library.ts#L1571-L1586), [library.ts](../../../src/server/library.ts#L1587-L1616), [backups-v2.ts](../../../src/server/backups-v2.ts#L2090-L2144)
- **Konkrete Auswirkung:** `planLibraryRestore()` wählt für dieselbe stabile ID den neueren Eintrag samt Datei. V2 ignoriert die geplanten Dateiquellen, lädt den alten Zielkatalog neu und überspringt jede vorhandene ID. Eine regulär umbenannte und exportierte Library-Datei behielt im reproduzierten Merge ihren alten Namen; dasselbe betrifft neuere Dateiinhalte und Ordnerbewegungen.
- **Fehlender Abnahmetest:** Datei bei unveränderter Library-ID in der Quelle umbenennen bzw. ersetzen; Zielpfad, Hash, Bytes und Referenz nach zwei Merges prüfen. Zusätzlich zwei verschiedene IDs mit identischem Zielpfad testen.

### 3.8 Graph- und Chat-Konflikte weichen vom Altverhalten ab
- **Schweregrad:** `Hoch` · **Einordnung:** `Vor M0-07 beheben`
- **Datei und Zeile:** [backups-v2.ts](../../../src/server/backups-v2.ts#L1139-L1155), [backups-v2.ts](../../../src/server/backups-v2.ts#L1959-L1972), [migration.ts](../../../src/server/migration.ts#L2167-L2196), [migration.ts](../../../src/server/migration.ts#L2476-L2654), [contracts/migration.ts](../../../src/core/contracts/migration.ts#L281-L317)
- **Konkrete Auswirkung:** V2 hängt Graph-Ledger-Einträge an, übernimmt `sources.json`, `source-organization.json` und `positions.json` im Ziel aber nur als ganze fehlende Datei — eingehende Quellen, Extraktionshistorie, Ordnerzuordnungen und Positionen gehen verloren. Bei Chat-Konflikten vergleicht V2 nur `modified_at || updated_at`, während der Altimport zusätzlich Zeitstempel aus Side-Chats, Turns und Extraktionen berücksichtigt.
- **Fehlender Abnahmetest:** Altimport und V2-Merge mit zwei genutzten Graph-Profilen vergleichen (neue Quelle, neue Extraktion derselben Quelle, Zuordnung, Positionskonflikt). Legacy-Chat mit neuerer Side-Chat-Nachricht bei älterem Kopfzeitstempel mergen.

### 3.9 Physische SQLite-Integrität lässt fachlich unbrauchbare Profile durch
- **Schweregrad:** `Hoch` · **Einordnung:** `Vor M0-07 beheben`
- **Datei und Zeile:** [backups-v2.ts](../../../src/server/backups-v2.ts#L271-L299), [SQLite goals.ts](../../../src/store/sqlite/goals.ts#L9-L36), [SQLite exam-sim.ts](../../../src/store/sqlite/exam-sim.ts#L42-L68), [SQLite learner.ts](../../../src/store/sqlite/learner.ts#L114-L127), [migrate-legacy.ts](../../../src/store/sqlite/migrate-legacy.ts#L303-L335), [migrate-legacy.ts](../../../src/store/sqlite/migrate-legacy.ts#L841-L887), [migrate-legacy.ts](../../../src/store/sqlite/migrate-legacy.ts#L1052-L1119)
- **Konkrete Auswirkung:** `integrity_check`, `user_version` und `foreign_key_check` akzeptieren ungültiges JSON in `TEXT`-Spalten. Replace kann so eine DB aktivieren, in der ein einziger defekter Datensatz die gesamte Goals-, ExamSim- oder Evidenz-Liste scheitern lässt (während JSON-Stores lesbare Nachbardatensätze noch auslieferten). Der Legacy-Importer prüft bei Bild-Snapshots nur die grobe Form und kann SHA-256-Abweichungen aktivieren, die der reguläre ChatStore abweist. Bei einem bereits befüllten DB-Handle kann `INSERT OR IGNORE` + Existenzprüfung abweichende Inhalte unter gleicher ID als Importerfolg melden.
- **Fehlender Abnahmetest:** V2-Restore mit intakter SQLite-Struktur, aber einer kaputten JSON-Payload und inkonsistenter ExamSim-Summary; separat v0.8.2 mit falschem Snapshot-Digest und direkter Import in eine DB mit gleicher ID aber abweichendem Inhalt.

### 3.10 Desktop-Transport puffert den Profilinhalt, und Merge kann das Ziel unbackupbar machen
- **Schweregrad:** `Hoch` · **Einordnung:** `Vor M0-07 beheben`
- **Datei und Zeile:** [local-migrate-v2.cjs](../../../electron/local-migrate-v2.cjs#L563-L589), [library.ts](../../../src/server/library.ts#L1371-L1379), [backups-v2.ts](../../../src/server/backups-v2.ts#L2604-L2620), [backups-v2.ts](../../../src/server/backups-v2.ts#L503-L507), [backups-v2.ts](../../../src/server/backups-v2.ts#L2237-L2272)
- **Konkrete Auswirkung:** Electron liest die DB komplett in den RAM, kodiert Base64 und serialisiert die gesamte Payload; der Server sammelt Library-Transferdateien gemeinsam in einer `Map<string, Buffer>` plus dekodierter Tar-Payloads. RAM- und HTTP-Bedarf wachsen mit der gesamten Profilgröße. Unabhängig davon prüft Merge nicht, ob das **Ergebnis** den 256-MiB-Core-Deckel überschreitet — zwei exportierbare Profile können ein nicht mehr sicherbares Zielprofil erzeugen, bei dem der nächste Export oder das verpflichtende Sicherheitsbackup scheitert.
- **Fehlender Abnahmetest:** Desktop→Server über echte HTTP-Routen nahe 2 GiB + großer Core-DB mit Spitzen-RSS- und Request-Größenmessung. Zwei disjunkte Profile à ~150 MiB Core-Daten mergen und anschließend ein Sicherheitsbackup verlangen.

### 3.11 Ausschlussfilter decken die spezifizierten Namen nur teilweise ab
- **Schweregrad:** `Hoch` · **Einordnung:** `Vor M0-07 beheben`
- **Datei und Zeile:** [backups-v2.ts](../../../src/server/backups-v2.ts#L118-L168), [backups-v2.ts](../../../src/server/backups-v2.ts#L896-L902), [backups-v2.ts](../../../src/server/backups-v2.ts#L938-L950), [local-migrate-v2.cjs](../../../electron/local-migrate-v2.cjs#L41-L71), [local-migrate-v2.cjs](../../../electron/local-migrate-v2.cjs#L197-L218)
- **Konkrete Auswirkung:** Die Filter erlauben Suffixe zu `.env`, `user-auth.json` und `*-credentials.json`, wenn das Suffix nicht mit einem Punkt beginnt. `search.db` und `library-search.db` werden abgesehen von gesondert erkannten Sidecars nur exakt gematcht. `*.extracted.json` wird nur unter `attachments/` ausgeschlossen. In sonst erlaubten Ordnern können solche Dateien exportiert oder per Desktop-Migration übertragen werden. Umgekehrt scheitert der V1-Import, wenn ein altes Archiv einen heute gefilterten Pfad in seiner Checksum-Liste führt (wird erst entfernt, dann von der Integritätsprüfung vermisst).
- **Fehlender Abnahmetest:** Synthetische Secret- und Indexdateien mit allen Präfix-/Suffixvarianten in mehreren erlaubten Ordnern auf Abwesenheit in Archiv und Desktop-Transport testen. Historisches V1-Archiv mit heute ausgeschlossenem, aber im Manifest geführtem Cache-Eintrag importieren.

### 3.12 Fehler- und Zeitstempelparität der Transaktions- und Store-APIs ist unvollständig
- **Schweregrad:** `Mittel` · **Einordnung:** `Vor M0-07 beheben`
- **Datei und Zeile:** [JSON chats.ts](../../../src/store/chats.ts#L39-L57), [JSON chats.ts](../../../src/store/chats.ts#L218-L226), [SQLite chats.ts](../../../src/store/sqlite/chats.ts#L126-L142), [SQLite chats.ts](../../../src/store/sqlite/chats.ts#L184-L199), [SQLite chats.ts](../../../src/store/sqlite/chats.ts#L384-L397), [SQLite jobs.ts](../../../src/store/sqlite/jobs.ts#L24-L41), [db.ts](../../../src/store/sqlite/db.ts#L54-L60), [db.ts](../../../src/store/sqlite/db.ts#L91-L130), [db.ts](../../../src/store/sqlite/db.ts#L180-L190)
- **Konkrete Auswirkung:** `createChat`, `getChat` und `renameChat` liefern nicht das beobachtbare `modifiedAt` des JSON-Adapters. Verschachtelte Chat-/Job-Writes senden Events schon nach dem inneren Savepoint — in der In-Memory-Probe sah der Listener eine Jobanlage, die der äußere Rollback danach verwarf. Eine normale Funktion mit Promise-Rückgabe wird synchron zurückgerollt, eine spätere Fortsetzung kann über den zuvor erhaltenen DB-Handle aber dennoch schreiben. `getAppDb()` schaltet auf WAL, **bevor** es ein Zukunftsschema ablehnt (mutiert fremde DB-Datei). `snapshotAppDb()` führt nur `VACUUM INTO` ohne den spezifizierten Checkpoint aus.
- **Fehlender Abnahmetest:** Rückgabewerte inkl. `modifiedAt` beider Chat-Adapter vergleichen; Events bei innerem Erfolg + äußerem Rollback vs. äußerem Commit zählen; verzögerte Promise-Fortsetzung nach Ablehnung testen; Zukunftsschema-DB im DELETE-Modus auf bytegenaue Ablehnung testen; `snapshotAppDb()` mit offenen WAL-Frames gegen den Checkpoint-Vertrag prüfen.

### 3.13 Desktop-Erkennung übersieht unterstützte kleine Profile
- **Schweregrad:** `Mittel` · **Einordnung:** `Vor M0-07 beheben`
- **Datei und Zeile:** [local-migrate-v2.cjs](../../../electron/local-migrate-v2.cjs#L29-L36), [local-migrate-v2.cjs](../../../electron/local-migrate-v2.cjs#L208-L218), [local-migrate-v2.cjs](../../../electron/local-migrate-v2.cjs#L323-L367), [local-migrate-v2.cjs](../../../electron/local-migrate-v2.cjs#L370-L385)
- **Konkrete Auswirkung:** `hasData` ignoriert u. a. Jobs und Anhänge, obwohl sie gezählt werden — ein Profil nur mit solchen Daten gilt als leer. `activity-index.json` fehlt zudem in der Root-Allowlist des Legacy-Collectors und damit auch in der lokalen Desktop-Sicherheitskopie.
- **Fehlender Abnahmetest:** Profile mit ausschließlich Jobs, Anhängen, Watchpoints oder Einstellungen durch Inspect, Preview und Apply führen; für v0.8 Byte-Parität von `activity-index.json` in der lokalen Sicherung prüfen.

---

## 4. Plausible Risiken

### 4.1 Recovery kann mit einem lebenden Restore oder offenen Windows-Handles kollidieren
- **Schweregrad:** `Hoch` · **Einordnung:** `In M0-07 absichern`
- **Datei und Zeile:** [backups-v2.ts](../../../src/server/backups-v2.ts#L781-L844), [backups-v2.ts](../../../src/server/backups-v2.ts#L2513-L2549), [atomic-write.ts](../../../src/store/atomic-write.ts#L87-L119)
- **Konkrete Auswirkung:** Recovery wertet jedes vorhandene Journal als abgebrochenen Swap. Ohne gemeinsame Profil-Exklusivität kann ein zweiter Server beim Start den laufenden Swap des ersten zurückrollen. Scheitert ein Rollback wegen fremder Windows-Handles, bleibt das Journal liegen, während `v2RestoreInFlight` zurückgesetzt wird — ein freigegebener Server könnte dann auf einem gemischten Profil arbeiten.
- **Fehlender Abnahmetest:** Swap zwischen DB- und Datei-Rename anhalten, parallel zweiten Server starten und unter Windows ein Handle auf einem Restore-Ziel halten. Zugriff muss bis zur eindeutigen Recovery gesperrt bleiben.

### 4.2 TAR-Pfadprüfung unterscheidet Zeichenketten, das Windows-Dateisystem kann sie gleich behandeln
- **Schweregrad:** `Hoch` · **Einordnung:** `Vor M0-07 beheben`
- **Datei und Zeile:** [contracts/migration.ts](../../../src/core/contracts/migration.ts#L230-L240), [backup-archive.ts](../../../src/server/backup-archive.ts#L427-L458), [backups-v2.ts](../../../src/server/backups-v2.ts#L934-L950)
- **Konkrete Auswirkung:** Duplikate werden nur anhand der exakten Zeichenkette erkannt. Windows-Case-Folding, Aliase und reservierte Gerätenamen sind nicht abgedeckt — zwei Archiv-Einträge können auf dieselbe physische Staging-Datei schreiben, sodass ein erfasster Hash nicht mehr zu den finalen Bytes passt.
- **Fehlender Abnahmetest:** Windows-Extraktion mit case-kollidierenden/reservierten Testdateinamen sowie Linux-Export→Windows-Restore prüfen; Archiv muss vor Aktivierung abgewiesen werden.

### 4.3 Streaming-Extraktion deckelt weder alle Spitzenallokationen noch den benötigten Plattenplatz
- **Schweregrad:** `Mittel` · **Einordnung:** `Vor M0-07 beheben`
- **Datei und Zeile:** [backups-v2.ts](../../../src/server/backups-v2.ts#L351-L369), [backups-v2.ts](../../../src/server/backups-v2.ts#L623-L632), [backups-v2.ts](../../../src/server/backups-v2.ts#L855-L861), [backups-v2.ts](../../../src/server/backups-v2.ts#L1091-L1092), [backups-v2.ts](../../../src/server/backups-v2.ts#L1522-L1528), [m0-06a-sqlite-backup-replace.test.ts](../../../tests/m0-06a-sqlite-backup-replace.test.ts#L942-L1002)
- **Konkrete Auswirkung:** Beim Export werden DB und einzelne Dateien voll in den RAM gelesen; Import/Merge materialisieren ganze SQL-Ergebnismengen, Manifeste und Graph-Ledger. Auf Platte können gleichzeitig DB-Kopie, Eingangsarchiv, Staging, Sicherheitsbackup und Fallback-Kopien Platz belegen. Der bestehende Test vergleicht nur RSS vor/nach einem ~120-MiB-Restore statt Spitzen-RSS nahe 2 GiB.
- **Fehlender Abnahmetest:** Export, Replace und Merge mit großer Core-DB und Library nahe dem 2-GiB-Limit in separaten Prozessen mit externer Spitzen-RSS- und Plattenplatzmessung; zusätzlich `ENOSPC`-Injection vor und im Swap-/Journal-Pfad.

### 4.4 Gleichstände, Mehrverbindungs-Reads und gespeicherte Projektionen brauchen gezielte Paritätsfälle
- **Schweregrad:** `Mittel` · **Einordnung:** `Vor M0-07 beheben`
- **Datei und Zeile:** [JSON goals.ts](../../../src/store/goals.ts#L31-L45), [SQLite goals.ts](../../../src/store/sqlite/goals.ts#L20-L36), [SQLite chats.ts](../../../src/store/sqlite/chats.ts#L97-L105), [SQLite chats.ts](../../../src/store/sqlite/chats.ts#L202-L211), [JSON exam-sim.ts](../../../src/store/exam-sim.ts#L20-L50), [SQLite exam-sim.ts](../../../src/store/sqlite/exam-sim.ts#L9-L39)
- **Konkrete Auswirkung:** Bei gleichen Klausurterminen behält der JSON-Store die Verzeichnisreihenfolge, während SQLite `id ASC` erzwingt (analog bei gleichen Job-/Simulations-Zeitstempeln). `getChat()` liest Kopf, Nachrichten und Bilder in getrennten Statements ohne gemeinsame Lese-Transaktion — bei mehreren Verbindungen kann ein Commit dazwischen einen gemischten Datensatz liefern. Die ExamSim-Summary-Formel ist dupliziert und ohne Versions-/Neuberechnungsstrategie gegen spätere Formeländerungen.
- **Fehlender Abnahmetest:** Gleichstände mit abweichender Verzeichnisreihenfolge und fehlendem `examDate` testen; parallele Änderung/Löschung zwischen den `getChat()`-Reads auf zweiter Verbindung testen; Summary-Neuberechnung bei Formeländerung absichern.

---

## 5. Pflichtbedingungen für M0-07

### 5.1 Profilzugriff sperren, laufende Arbeit abfließen lassen und Queue-Reihenfolge festlegen
- **Schweregrad:** `Kritisch` · **Einordnung:** `In M0-07 absichern`
- **Datei und Zeile:** [backups-v2.ts](../../../src/server/backups-v2.ts#L2181-L2204), [backups-v2.ts](../../../src/server/backups-v2.ts#L2537-L2549), [server/exam-sim.ts](../../../src/server/exam-sim.ts#L1752), [server/exam-sim.ts](../../../src/server/exam-sim.ts#L1887-L1888), [server/activity-index.ts](../../../src/server/activity-index.ts#L60-L79)
- **Konkrete Auswirkung:** Ein Gate nur vor Restore-HTTP-Routen lässt Hintergrundschreiber, Dateischreiber, lesend ausgelöste Activity-Rebuilds und ggf. einen zweiten Prozess weiterlaufen; greift es erst beim Swap, ist die Merge-Basis bereits veraltet. Zudem muss die Lock-Reihenfolge den bestehenden `Learner → ExamSim`-Aufruf deadlockfrei berücksichtigen.
- **Fehlender Abnahmetest:** Merge und Replace über API starten und parallel Chat-/Job-Write, ExamSim-Autosave, Learner-Commit, Activity-Rebuild, Library-Move, Dateischreiber und zweiten Server mit gehaltenem Handle auslösen — kein bestätigter Write darf verloren gehen, kein Deadlock.

### 5.2 Recovery vor Migration und vor dem ersten DB-Zugriff ausführen
- **Schweregrad:** `Kritisch` · **Einordnung:** `In M0-07 absichern`
- **Datei und Zeile:** [instrumentation.ts](../../../instrumentation.ts#L5-L16), [backup-recovery.ts](../../../src/server/backup-recovery.ts#L21-L29), [backup-recovery.ts](../../../src/server/backup-recovery.ts#L48-L60), [backups-v2.ts](../../../src/server/backups-v2.ts#L832-L844), [db.ts](../../../src/store/sqlite/db.ts#L45-L61), [migrate-legacy.ts](../../../src/store/sqlite/migrate-legacy.ts#L1174-L1184)
- **Konkrete Auswirkung:** Startreihenfolge unter exklusivem Profilzugriff muss zwingend sein: (1) V1- und V2-Restore-Journale erkennen und abarbeiten, (2) Legacy-Migration oder Validierung der bestehenden SQLite-DB, (3) Store- und Hintergrundzugriffe freigeben. Der V1-Reader lehnt V2-Journale ab (beide nutzen denselben Journal-Pfad); ein voreiliges `getAppDb()` würde eine leere DB anlegen, worauf der Migrator mit `skipped_target_exists` abbricht. Bei Recovery-Fehler muss das Profil gesperrt bleiben.
- **Fehlender Abnahmetest:** Echte Server- und Electron-Neustarts nach Abbruch vor erstem Rename, zwischen DB- und Datei-Swap und nach Journal-Commit (mit V1- und V2-Journal) sowie v0.8.2-Boot mit/ohne verwaiste `.migrating`-Dateien.

### 5.3 Alle regulären Backup-Einstiegspunkte und Folgeaktionen umstellen
- **Schweregrad:** `Hoch` · **Einordnung:** `In M0-07 absichern`
- **Datei und Zeile:** [stores.ts](../../../src/server/stores.ts#L9-L34), [app/api/backups/route.ts](../../../app/api/backups/route.ts#L2-L32), [app/api/backups/[id]/route.ts](../../../app/api/backups/%5Bid%5D/route.ts#L7-L24), [app/api/backups/[id]/restore/route.ts](../../../app/api/backups/%5Bid%5D/restore/route.ts#L21-L28), [app/api/backups/import/route.ts](../../../app/api/backups/import/route.ts#L22-L74)
- **Konkrete Auswirkung:** Erstellen/Zählen, Streaming-Download, Restore nach ID, Multipart- und Chunk-Import sowie Desktop-Transfer müssen geschlossen umgestellt werden, sonst wirkt ein SQLite-Profil in der UI leer, V2-Archive landen im JSON-Pfad oder Downloads puffern das ganze Archiv. Plugin-Reload, Activity-Rebuild und erneute Zugriffe dürfen erst nach Veröffentlichung/Recovery laufen; alle sechs Store-Bindings und Queue-Aufrufer müssen gemeinsam wechseln.
- **Fehlender Abnahmetest:** Über reguläre UI/API-Routen V2 erzeugen, streamend laden, listen, als Merge und Replace anwenden und löschen; echtes V1-Archiv über Multipart und Chunk-Transfer importieren; Counts, Plugin-Reload, Activity und Referenzauflösung prüfen.

### 5.4 Electron-Verhalten im paketierten Build abnehmen
- **Schweregrad:** `Hoch` · **Einordnung:** `In M0-07 absichern`
- **Datei und Zeile:** [electron/main.cjs](../../../electron/main.cjs#L47), [electron/main.cjs](../../../electron/main.cjs#L1583-L1633), [local-migrate-v2.cjs](../../../electron/local-migrate-v2.cjs#L157-L177), [local-migrate-v2.cjs](../../../electron/local-migrate-v2.cjs#L399-L420), [local-migrate-v2.cjs](../../../electron/local-migrate-v2.cjs#L433-L461)
- **Konkrete Auswirkung:** `main.cjs` besitzt aktuell bereits den Bestätigungsdialog, und `local-migrate-v2.cjs` zeigt bei übergebenem Dialog ebenfalls einen — M0-07 muss genau eine Bestätigung am vertrauenswürdigen IPC-Einstieg und die Bindung an die bestätigte Server-Origin garantieren. Außerdem öffnet der Desktop-Snapshot die Quell-DB derzeit schreibbar, sodass der letzte Close eine Haupt-DB mit WAL-Rest checkpointet und die Quell-WAL-Datei entfernt.
- **Fehlender Abnahmetest:** Paketiertes Windows-Electron gegen isolierten Server mit v0.8.2-JSON und v0.9-SQLite (inkl. bestätigtem WAL-only-Commit); genau einen Dialog pro Apply erzwingen; Abbruch, Session-Ablauf, fehlgeschlagenen Transfer sowie DB, Datei-Hashes, Referenzen und lokale Sicherheitskopie prüfen.

---

**Verifikation des Repo-Status:** `git -C repo status --short` ist unverändert (`M AGENTS.md`, `?? docs/agents/`). Keine Repo-Dateien wurden geändert, keine echten Profile berührt und M0-07 wurde nicht begonnen.