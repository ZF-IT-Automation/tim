# TIM: Feature-Review, Stand 27.12.2026

Commit `352e67a`. Auftrag: für jedes Feature entscheiden, ob es bleibt, besser umgesetzt werden kann oder überholt ist.
Elf Teilprüfungen mit eigenen Läufen und Prototypen, dazu drei Vergleichsmessungen. Am Produktcode wurde nichts geändert.
Sicherheitsbefunde stehen nicht hier, weil das Repo öffentlich ist. Sie gingen direkt an den Eigentümer.

## Nachtrag vom 28.12.2026: erster Block umgesetzt

Die Fehler 1 bis 6 und 9 aus Abschnitt 6 sind behoben, dazu Suche, Erinnerungen und Titelverzeichnis aus Abschnitt 7 („Zuerst“, Punkte 1 bis 3). Der Bericht unten beschreibt den Stand davor. Einzelheiten stehen im `CHANGELOG.md`.

Dieselben Messungen mit dem neuen Code, wieder drei Läufe je Aufgabe:

| | TIM vorher | TIM jetzt | Prototyp |
|---|---|---|---|
| Messung 1: sechs Arbeitssessions | 30/30, 1,57 $ | **30/30**, 1,11 $ | 30/30, 1,05 $ |
| Messung 2: 304 Fakten | 38/42, 1,78 $ | **42/42**, 1,61 $ | 42/42, 1,48 $ |
| Messung 3: vollständig umgesetzt | 39/54, 2,41 $ | **49/54**, 2,25 $ | 51/54, 2,09 $ |
| Messung 3: Kern beachtet | 51/54 | **54/54** | 54/54 |

- **Kosten:** In Messung 2 kostete der erste Lauf 1,78 $, die beiden anderen je 1,53 $. Der erste musste den Prompt-Cache füllen. Die Schritte je Lauf sanken von 97 auf 60, `tim_load_project` wurde in Messung 2 nicht mehr gerufen.
- **Gemessener Stand:** Commit `775b728`. Spätere Korrekturen betreffen den Summarizer, `tim restore`, `tim_resume_topic`, `tim_remember` und die Reihenfolge von Gesprächszeilen in der Suche. Sie sind getestet, aber nicht in dieser Messung enthalten.
- **Beim Zusammenführen gefunden und behoben:** Gesprächszeilen verdrängten Entscheidungen aus den Suchtreffern. Ein Modell-Programm, das sofort endet oder hängt, umging die neue Fehlerbehandlung. `tim restore` startete bei beschädigtem Dateikopf nicht.
- **Offen aus dem ersten Block:** Ausgangspuffer, Hook-Importe, Guard und die Pull Requests (Punkte 4 bis 6). Der Sync kann weiterhin einen Kreis im Eintragsbaum erzeugen; er lässt sich jetzt mit `tim_move_entry` auflösen.

## 1. Urteil

**Der Speicher ist gut, die Auslieferung ist zu teuer und verliert Einzelheiten.** TIM hält alles fest, was in der Arbeit anfällt. Beim Zurückgeben kostet es aber mehr als jede Alternative, und Zahlen, Formate und Ausnahmen gehen unterwegs verloren. Drei kleine Korrekturen beheben das weitgehend:

1. **Suche:** `tim_search` verlangt jedes Wort der Anfrage. `OR` und `*` liefern null Treffer, obwohl die Tool-Beschreibung `prefix*` anbietet. Alle vier Fehlschläge von TIM in Messung 2 gehen darauf zurück.
2. **Erinnerungen:** Der Prompt-Hook zeigt nur den ersten Satz eines Eintrags, ohne Hinweis auf die Kürzung. Claude hält das Bruchstück für vollständig und baut falsch.
3. **Start:** Der Hook fordert Claude auf, `tim_load_project` zu rufen, statt den Überblick selbst zu liefern. Das kostet zwei zusätzliche Aufrufe je Session. Im Testprojekt mit 304 Einträgen nannte das Briefing dann keine einzige Entscheidung. Ein Titelverzeichnis aus dem Hook behebt beides.

**Der stärkste Einzelbefund: TIM braucht in Claude Code keinen MCP-Server.** Hooks plus zwei Shell-Befehle (`tim find`, `tim note`) lösten in allen drei Messungen mindestens so viel wie TIM heute und kosteten 30 bis 50 % weniger. Das gilt für Merken und Wiederfinden; Aufgaben und Übergaben sind darüber noch nicht getestet.

Drei weitere Punkte:

- **Stille Fehler.** Aufzeichnung, Zusammenfassungen und Schreibaufrufe melden Erfolg, auch wenn etwas verloren geht (Abschnitt 6).
- **Rund 15.000 von 49.500 Quellzeilen können weg** (Schätzung, Abschnitt 4). Der größte Block ist der Sync mit 4.761 Zeilen.
- **Entscheidungen und Regeln zu merken ist kein Alleinstellungsmerkmal mehr.** Das kann Claude Code inzwischen selbst. Was TIM allein leistet: ein Gedächtnis für mehrere Hosts, die vollständige Historie, Aufgaben mit Status und Übergaben.

**Einstellen? Nein, aber auf den Kern zurückbauen** und danach mit einer festen Abbruchregel neu bewerten (Abschnitt 8).

## 2. Messungen

Jeder Lauf war eine frische Claude-Code-Session (Sonnet) in einem kleinen Rechnungsprojekt. Geprüft wurde per Skript am Code oder an der Antwort, drei Wiederholungen je Variante.

### Messung 1: Wissen entsteht nebenbei in sechs Arbeitssessions

Danach zehn Aufgaben, die dieses Wissen brauchen.

| Variante | Gelöst | Kosten der Aufgaben | Kosten der Vorarbeit |
|---|---|---|---|
| Ohne Gedächtnis (Claude schreibt von sich aus in `CLAUDE.md`) | 25/30 | 0,73 $ | 0,62 $ |
| Claudes eigenes Gedächtnis | 26/30 | 0,78 $ | 0,65 $ |
| `NOTES.md` mit vier Zeilen Anweisung | **30/30** | 0,79 $ | 0,66 $ |
| **TIM heute** | **30/30** | 1,57 $ | 1,05 $ |
| TIM heute plus Claudes Gedächtnis | 29/30 | 1,49 $ | 1,04 $ |
| TIM mit den drei Korrekturen | **30/30** | 1,05 $ | 0,92 $ |
| TIM als Hooks plus Shell-Befehle, ohne MCP | **30/30** | **0,78 $** | 0,69 $ |

- In allen vier Fehlschlägen von Claudes Gedächtnis fehlte der Fakt ganz oder teilweise in den Notizen. Der Abstand (30 gegen 26) ist bei dieser Fallzahl ein Hinweis, kein Beweis.
- Eine Notizdatei war in diesem kleinen Projekt genauso gut und halb so teuer wie TIM heute. Das ist der ehrliche Mindestmaßstab.
- Die Shell-Variante kostet so viel wie die Notizdatei. Claude schrieb auch ohne MCP-Tools und ohne Skills zuverlässig mit.

### Messung 2: 304 Fakten liegen schon vor, es zählt nur die Auslieferung

Vierzehn Aufgaben je Lauf. „Kosten“ ist die Summe eines Laufs mit 16 Aufgaben.

| Variante | Gelöst | Kosten | Schritte je Aufgabe |
|---|---|---|---|
| Ohne Gedächtnis | 6/42 | 0,87 $ | 3,5 |
| Claudes eigenes Gedächtnis (ideal sortiert) | 42/42 | 1,31 $ | 3,8 |
| **TIM heute** | **38/42** | 1,78 $ | 7,1 |
| TIM, Suche repariert | 42/42 | 1,85 $ | 6,9 |
| … plus Briefing aus dem Hook | 42/42 | 1,58 $ | 5,2 |
| … plus Titelverzeichnis aus dem Hook | 42/42 | 1,62 $ | 5,4 |
| … plus vollständige Erinnerungen (= alle drei Korrekturen) | **42/42** | 1,48 $ | 4,2 |
| TIM als Hooks plus Shell-Befehle, ohne MCP | **42/42** | **1,11 $** | 3,6 |
| Alles in `CLAUDE.md` | 42/42 | 2,71 $ | 3,5 |
| Alles in `NOTES.md` | 42/42 | 2,73 $ | 4,7 |

- Notizdatei und `CLAUDE.md` werden mit wachsendem Wissen zur teuersten Lösung. Hier beginnt TIMs Vorteil.
- Wie viel die gekürzten Erinnerungen schaden, zeigt ein Nebenversuch, in dem Claude nur Erinnerungen bekam: gekürzt 32/42, vollständig 39/42.

### Messung 3: Gegenprobe mit unbekannten Aufgaben

Die Korrekturen sind aus Fehlern in Messung 2 abgeleitet. Deshalb wurden 18 andere Fakten per Zufall gezogen, eine getrennte Modellinstanz schrieb Aufgaben und Kriterien, und die Bewertung lief ohne Angabe der Variante. „Kosten“ gilt für 18 Aufgaben.

| Variante | Vollständig umgesetzt | Kern beachtet | Kosten |
|---|---|---|---|
| Ohne Gedächtnis (2 Läufe) | 10/36 | 16/36 | 1,10 $ |
| **TIM heute** | **39/54** | 51/54 | 2,41 $ |
| Claudes eigenes Gedächtnis (ideal sortiert) | 45/54 | 53/54 | 1,77 $ |
| TIM als Hooks plus Shell-Befehle, ohne MCP | 47/54 | 52/54 | **1,68 $** |
| TIM mit den drei Korrekturen | **51/54** | **54/54** | 2,09 $ |

- „Vollständig“ heißt, jeder Punkt des Eintrags ist umgesetzt. „Kern“ ist eine zweite, mildere Bewertung mit drei Stimmen je Fall.
- Den Kern brachte auch TIM heute fast immer an. Verloren gingen Einzelheiten: In 11 der 15 unvollständigen Fälle hatte Claude den vollen Text nie gesehen. Neunmal tauchte der Eintrag gar nicht auf, zweimal nur gekürzt.
- Bei Claudes Gedächtnis lag der volle Text in allen neun unvollständigen Fällen vor. Dort lag es an der Umsetzung.
- Die Abstände zwischen den besten drei Varianten sind klein. Belastbar ist der Abstand zu TIM heute und der bei den Kosten.

### Grenzen

- Ein Host, ein Modell, ein kleines erfundenes Projekt, kurze Sessions. Die echte Datenbank war nicht erreichbar.
- Die Shell-Variante ist ein Prototyp für ein Projekt. Aufgaben, Übergaben und Projektwechsel habe ich darüber nicht getestet.
- Einige Läufe habe ich verworfen und wiederholt: wegen eines Nutzungslimits, eines Fehlers in meinem Test-Hook und zu hoher Last. Danach habe ich für jeden gewerteten TIM-Lauf geprüft, dass Hooks und Erinnerungen ankamen.
- Claudes Gedächtnis war in Messung 2 und 3 ideal sortiert. So ordentlich entsteht es in der Praxis nicht.
- Drei meiner Prüfungen waren zu streng. Ich habe sie nach Sicht der Ergebnisse gelockert und alle Varianten neu bewertet.
- Zwei Teilprüfungen kamen unabhängig zum gleichen Bild: Briefing aus dem Hook senkte die Kosten um 22 bis 30 % (Sonnet, 144 Läufe), und ein CLI war in 16 von 16 Jobs billiger als die 12 MCP-Tools (368 Läufe).

## 3. Verdikt je Feature

**Behalten** = Kern, höchstens Korrekturen. **Umbauen** = Zweck richtig, Umsetzung nicht. **Weg** = überholt oder ungenutzt.

### Speicher und Datenmodell

| Feature | Verdikt | Begründung |
|---|---|---|
| Ein Eintragsbaum in SQLite mit FTS5 | Behalten | Schnell, robust; typisierte Tabellen würden keinen gefundenen Fehler beheben |
| Aufgaben, Bugs, Ideen mit Status | Behalten | Claude Code bietet dauerhafte Aufgaben auf aktuellen Modellen nicht von Haus aus |
| Usage-Tracking, Verify, Commit-Drift | Behalten | Klein, mit echten Abnehmern |
| Gültigkeitszeiträume (`asOf`, `validFrom`) | Weg | 0 Nutzung. Ein Feld `superseded_by` leistet mehr: im Prototyp 1.110 Zeilen weniger, und Ersetztes verschwindet auch aus Briefing, `tim_show` und Guard |
| Evidence und Authority | Schrumpfen | Code liest nur den maschinell geschriebenen Session-Bereich |
| Kanten zwischen Einträgen | Schrumpfen | Nur `related`, `contradicts`, `summarizes` haben Leser |
| `tim_suppress`, Decay, `tim user`, Event-Bus | Weg | Ohne Nutzer. Decay schlägt auch Einträge vor, die 20-mal gelesen wurden |
| `better-sqlite3` 11 | Umbauen | Kein Fertigpaket für Node 24. Version 13 bringt alle Plattformen mit, braucht aber einen Statement-Cache, sonst steigt der Speicherbedarf stark |
| `store.ts` aufteilen | Später | Erst löschen, dann Suche, Aufgaben und Reparatur herauslösen |

### Abruf

| Feature | Verdikt | Begründung |
|---|---|---|
| `tim_search` | Umbauen, klein | Wörter mit ODER verknüpfen, nach BM25 ordnen, `*` und `OR` beachten |
| Suchmodus als Parameter (`ftsQueryMode`) | Weg | `or-terms` wirkt bei normalen Sätzen nicht; ein guter Standard genügt |
| `tim_resume_topic` | Umbauen, klein | Zusammenfassungen sind englisch, gefragt wird deutsch. In 17 von 42 Fällen fand der Agent nichts, mit ODER-Suche und besserer Tool-Beschreibung in 0 von 42 |
| Kein Vektorindex | Behalten | Übersetzte Suchwörter vom Agenten schlugen jedes erreichbare Embedding-Modell (Treffer in den ersten fünf: 78 % gegen 67 %). Die Begründung vom September taugt aber nicht: Dort wurden nur Notizen bewertet, die die Volltextsuche schon gefunden hatte |
| Jev | Schrumpfen | Für Themensuche und Guard nicht nötig, für Erinnerungen wahlweise. Vier Aufrufstellen senden ohne eigenen Schalter |
| Tags | Schrumpfen | Tags an Zusammenfassungen helfen. Die eigene Tag-Suche und drei der vier Tag-Tools bringen nichts zusätzlich |
| Prompt-Erinnerungen | Umbauen | Weniger, dafür vollständig: kurze Einträge ganz zeigen, längere als gekürzt kennzeichnen. Nur melden, wenn zwei seltene Wörter passen, höchstens zwei Einträge (diese Drosselung steckt nicht in den Messungen 1 bis 3). In 88 nachgespielten Prompts waren 23 % der Zeilen nützlich und 45 % ohne Bezug |
| `query` in `tim_load_project` | Umbauen, klein | 16 von 16 echten Anfragen ergaben keinen sichtbaren Text. Mit ODER lieferten alle 16 Treffer |
| `tim_remember` | Weg | Seit September ungenutzt, defekt |
| Guard vor riskanten Befehlen | Umbauen, klein | Die Warnung erreicht das Modell erst nach dem Befehl. In meinem Nachbau verhinderte sie 0 von 3 Fehlern, einmaliges Ablehnen mit Begründung 3 von 3 (Teilprüfung: 0/6 und 6/6). Ohne Jev-Schlüssel tut er stumm nichts |

### Briefing und Projektstart

| Feature | Verdikt | Begründung |
|---|---|---|
| Startanweisung „ACTION: call tim_load_project“ | Umbauen | Der Hook soll das Briefing selbst ausgeben, höchstens 9.500 Zeichen, als Fakten formuliert |
| Zehn überlappende Ausgabewege | Umbauen | Ein Sammler, ein Renderer. Schätzung: 2.700 Zeilen weg, 250 neu |
| Inhalt des Briefings | Umbauen | Bei 63 Regeln füllten Regeln und IDs das ganze Budget, keine Decision und kein Bug wurde genannt. Besser: Anteile je Block und ein Titelverzeichnis; 304 Titel passen in 12 KB |
| 13 verschachtelte Schema-Abschnitte | Weg | Leere Platzhalter erscheinen als Regeln |
| Preview, Delta-Block, `ftsQueryMode`, „over budget“ | Weg | Doppelt oder ohne Wirkung |
| Handoff, Stale-Regel, Session fortsetzen | Behalten | Nichts Vergleichbares über Hosts hinweg |

### Aufzeichnung und Zusammenfassungen

| Feature | Verdikt | Begründung |
|---|---|---|
| Vollständige Kopie der Dialoge | Behalten | Claude Code löscht Transkripte nach 30 Tagen |
| Erfassung über „letzter Turn“ | Umbauen | Importer mit Lesezeichen statt letzter 1 MiB. Ein Prototyp mit 65 Zeilen behob sechs von sieben Verlustfällen |
| Session-Zuordnung über Ordner und Cache | Umbauen | Die Hosts liefern die ID inzwischen je Aufruf mit |
| Neuer Node-Prozess je Hook | Umbauen | Nur nötige Module laden: 356 → 111 ms CPU. Danach ein laufender Dienst statt Kaltstart: 230 → 4 ms. Bei hoher Last lief der Prompt-Hook in seine 2-Sekunden-Grenze, und die Erinnerung fiel stumm aus |
| Automatische Checkpoints, `rebalance`, `reap-checkpoints`, alte Hook-Befehle | Weg | Doppeln die Zusammenfassungen oder werden von keinem Installer registriert |
| Fehlerbehandlung der Zusammenfassungen | Umbauen, zuerst | Siehe Abschnitt 6 |
| Paket je 5 Turns plus Rollup nach jedem Paket | Umbauen mit Test | 28 von 39 überholten Fakten standen in einer Einzelnotiz weiter als gültig. Größere Abschnitte kosten ein Fünftel, verloren aber in einer langen Session Fakten (87,9 statt 98,3 %). Erst an echten Sessions prüfen |
| Standardkette der Modelle | Umbauen, klein | Erster Eintrag ist seit Februar 2026 abgeschaltet |

### MCP-Server und Prozesse

| Feature | Verdikt | Begründung |
|---|---|---|
| 54 Tools, davon 12 sichtbar | Schrumpfen auf 6 bis 7 | Der 6-Tool-Prototyp löste dieselben Jobs 18 % (Haiku) bis 44 % (Sonnet) billiger. Claude Code kann ungelistete Tools gar nicht aufrufen |
| Parameterprüfung | Umbauen, klein | Unbekannte Parameter werden verworfen, der Aufruf meldet Erfolg |
| CLI zum Suchen, Schreiben, Ändern | Fehlt, wichtigster Neubau | In allen drei Messungen der billigste Weg mit Gedächtnis, bei voller oder fast voller Punktzahl |
| Ein voller Server je Session | Umbauen | Ein Dienst mit dünnen Zugängen: 526 → 138 MB bei 10 Sessions |
| MCP 2026-07-28, SDK v2, Skills über MCP | Behalten | Codex nutzt den neuen Stand bereits |
| Einträge als Ressourcen, Prompts, Tasks, MCP Apps | Nicht bauen | Kein gemessener Bedarf |

### Hosts

| Feature | Verdikt | Begründung |
|---|---|---|
| Claude Code | Behalten | Einzige vollständige Anbindung |
| Codex über `notify` | Umbauen | Codex hat seit 0.114 einen `Stop`-Hook. Nicht freigegebene Hooks übergeht es still, `tim doctor` zeigt trotzdem Grün |
| Hermes | Umbauen | Meistgenutzter Host, schwächste Anbindung: kein MCP-Eintrag, kein Briefing, keine Erfassung |
| Cursor | Schrumpfen | Die CLI ist in Grok Build aufgegangen (nur Sekundärquelle); dort kommt kein Dialog an |
| Gemini CLI | Weg | Nur noch für Firmenlizenzen und bezahlte Schlüssel |

### Sync, Betrieb, Auslieferung

| Feature | Verdikt | Begründung |
|---|---|---|
| Verschlüsselter Sync | Weg | Ein zweites Gerät kann per CLI nicht beitreten, bei Uhrabweichung laufen die Stände dauerhaft auseinander. Ersatz: ein gemeinsamer TIM-Server im Tailnet |
| Sync-Ausgangspuffer, standardmäßig an | Sofort aus | Verdoppelt die Datenbank. Schreiben kostet bei 12.000 Einträgen 7,5 statt 0,25 ms und wird mit jedem Eintrag langsamer |
| `tim restore` | Umbauen, klein | Verliert Arbeit seit dem letzten Checkpoint. SQLites Backup-API löst es in zehn Zeilen bei laufenden Servern |
| Automatisches Backup | Fehlt | Kein Installer und kein Hook legt je eines an |
| WAL-, Header- und Snapshot-Wächter, `compact-error-log`, `release-check` | Weg | Ursachen behoben oder durch `quick_check` abgedeckt |
| `tim export` nach `.hmem` | Weg | Schreibt nur Titel, der Text fehlt |
| `tim import` aus `.hmem` | Schrumpfen | Ein CLI-Befehl genügt |
| Installer je Host | Umbauen | Ein Plugin für Claude Code und Codex: 0,3 statt 15 s, 7 statt 155 MB |
| npm-Pakete, Update-Prüfung | Weg | Veröffentlicht ist ein Juli-Stand mit alten Skills |
| Viewer | Schrumpfen | Baum und Detail gut; die Suche im Baum findet keine Titel. Graph, Tool-Tab und Simulator entfallen |
| Skills | Behalten, kürzen | Inhalt korrekt; Beschreibungen von 7.248 auf 1.545 Zeichen bei ähnlicher Auslösung |
| Qualitäts-Benchmark | Umbauen oder weg | Gleiche Note bei normaler, umgekehrter und zufälliger Reihenfolge |
| Tests | Behalten | 2.645 bestehen. Acht von elf eingebauten Fehlern wurden erkannt |

## 4. Was wegfallen kann

Zeilen ohne Tests. „Gemessen“ heißt im Prototyp gelöscht und getestet oder direkt gezählt.

| Block | Zeilen | Beleg | Ersatz |
|---|---|---|---|
| Sync-Client, -Server, Protokoll | 4.761 | gezählt | gemeinsamer Server |
| Briefing-Renderer | ca. 2.450 netto | geschätzt | ein Renderer |
| Tool-Fälle in `server.ts` | ca. 1.400 | gezählt, brutto | 6 bis 7 Tools plus CLI |
| Temporal | 1.110 netto | gemessen | `superseded_by` |
| Benchmark | 980 | gezählt | Rangmessung mit echten Fragen |
| Viewer: Graph, Tools, Simulator | ca. 870 | geschätzt | Volltextsuche |
| `tim_remember` samt Varianten | 792 | gezählt | `tim_search` |
| Restore-Sperren, Wächter, Hilfsbefehle | ca. 1.200 | geschätzt | Backup-API, ein Backup je Session |
| Installer | ca. 600 | geschätzt | Plugin |
| Checkpoints, Rebalance, alte Hooks | ca. 530 | geschätzt | Importer |
| Summarizer-Reste | ca. 540 | geschätzt | direkter Store-Zugriff |
| Evidence | ca. 350 | geschätzt | zwei Felder am Summary-Knoten |

Zusammen rund 15.500 Zeilen, etwa 31 % des Quellcodes. Dazu kommen ungefähr ebenso viele Testzeilen, die am gelöschten Code hängen.

## 5. Wie TIM heute aussehen sollte

1. **Hooks liefern, der Agent fragt nur bei Bedarf nach.** Beim Start: Regeln, Übergabe, offene Arbeit, Titelverzeichnis. Je Prompt: höchstens zwei passende Einträge im vollen Wortlaut.
2. **Shell zuerst, MCP für den Rest.** `tim find`, `tim note`, `tim task` für Hosts mit Shell; sechs MCP-Tools für alle anderen. Der Prototyp für die ersten beiden hat 15 Zeilen.
3. **Ein Dienst je Person** statt eines Servers je Session, auch über mehrere Rechner. Das ersetzt den Sync und spart Speicher.
4. **Transkript als Quelle, SQLite als Abbild.** Ein Importer mit Lesezeichen holt Verpasstes nach.
5. **Zusammenfassen am Ende**, nicht alle fünf Turns. Ein Fehlschlag bleibt sichtbar offen.
6. **Ein Plugin** statt sechs Installern.

Was darüber hinaus fehlt: Wissen beim Bearbeiten der passenden Datei, Import aus Claudes eigenem Gedächtnis (Prototyp: 17 Zeilen), Schwärzung von Zugangsdaten bei der Erfassung (Prototyp: 86 Zeilen, 2 Fehlalarme in 650 Dateien) und eine Lizenzdatei.

## 6. Fehler, nach Dringlichkeit

Von mir selbst nachgestellt, wenn nicht anders vermerkt.

| # | Fehler | Folge | Ort |
|---|---|---|---|
| 1 | `tim_move_entry` unter den eigenen Nachfahren läuft endlos | Alle anderen Sessions können nicht mehr schreiben | `curate.ts:205` |
| 2 | Fällt das Modell für Zusammenfassungen aus, wird Rohtext gespeichert und als „covered“ gezählt | Der Ausfall vom August bliebe wieder unbemerkt. Paket 2 und 3 enthielten nur Fragen aus Paket 1 | `generate-summary.ts` |
| 3 | `tim_write` nur mit `projectId` speichert außerhalb jedes Projekts | Eintrag ist im Projekt unauffindbar, `tim_doctor` meldet 0 verwaiste | `server.ts:2104` |
| 4 | Falsch benannte Parameter werden verworfen | `tim_move_entry` schiebt an die Wurzel, `tim_update({status})` ändert nichts, beides meldet Erfolg | `server.ts:746` |
| 5 | `tim restore --force` verwirft Arbeit seit dem letzten Checkpoint | Sie fehlt auch in der „Sicherheitskopie“ | `restore.ts:321` |
| 6 | Session in einem Unterordner | Briefing sagt „bound“, gespeichert wird nichts | `hook-project.ts:19` |
| 7 | `/clear`, dann anderes Projekt laden | Die beendete Session wandert ins neue Projekt | `session-cache.ts:69` |
| 8 | Kompaktierung mitten im Turn, Turn über 1 MiB | Zusammenfassung steht als Prompt da, oder nichts wird gespeichert | `claude-stop.ts:10`, `:159` |
| 9 | Suche und gekürzte Erinnerungen | Abschnitt 1 | `store.ts:149`, `prompt-submit.ts` |
| 10 | Guard warnt nach der Ausführung | Verhindert nichts | `claude-hook-io.ts:45` |
| 11 | Hermes-Installer schreibt bei vier Leerzeichen Einzug ungültiges YAML | Hermes-Konfiguration kaputt, Exit-Code 0 | `hermes-hooks-install.ts` |
| 12 | `tim` ohne Argumente führt `init` aus | Trägt TIM ungefragt in `~/.claude.json` ein | `cli.ts:1508` |
| 13 | `tim-mcp-stop.sh` beendet jeden TIM-Server der Maschine | Trifft fremde Sessions; mir selbst bei einem Test passiert | `scripts/` |
| 14 | Erfundener Blocker in der Projektzusammenfassung (ein Lauf, Teilprüfung) | Aus „Port 4711 gesperrt“ wurde „4890 gesperrt“ | Zusammenfassungskette |

## 7. Reihenfolge

**Zuerst: kleine Eingriffe mit großer Wirkung**
1. Fehler 1 bis 6 beheben.
2. Suche auf ODER umstellen, zuerst für `tim_search` und `query`, dann für `tim_resume_topic`. Acht seiner Tests erwarten UND und müssen mit. Die Dublettensuche (`findSimilar`) braucht UND weiterhin.
3. Erinnerungen vollständig zeigen, Titelverzeichnis beim Start ausgeben.
4. Ausgangspuffer abschalten, Hook-Importe verschlanken.
5. Guard: einmal ablehnen statt nachträglich warnen.
6. PR #47 übernehmen, #41 prüfen. #9, #42, #45 und #46 schließen; #43 ist fast nur Dokumentation.

**Danach: Auslieferung**
1. `tim find`, `tim note`, `tim task`. Mit Aufgaben und Übergaben erneut messen, dann den MCP-Server in Claude Code abschalten.
2. Ganzes Briefing aus dem Hook, danach der eine Renderer (nimmt die Regel aus PR #44 mit).
3. Strikte Parameter, 6 bis 7 MCP-Tools für Hosts ohne Shell.
4. Capture-Importer mit Abgleich „Host hatte N Turns, TIM hat M“.

**Zuletzt: Rückbau und Betrieb**
1. Sync, Temporal, `tim_remember`, Wächter und Benchmark entfernen.
2. Ein Dienst je Person, dann der zweite Rechner darüber.
3. Hermes und Codex sauber anbinden, Plugin, Lizenz.
4. Größere Zusammenfassungs-Abschnitte an mindestens zehn echten Sessions testen.

## 8. Weiterführen oder einstellen?

**Dafür:** Kein Host teilt sein Gedächtnis mit einem anderen Anbieter. Kein untersuchtes Werkzeug verbindet Projektaufgaben, Übergabe und Historie in dieser Form. TIM verlor in Messung 1 nichts. Mit Shell-Befehlen erreicht es die Kosten von Claudes eigenem Gedächtnis oder liegt darunter.

**Dagegen:** Wer nur Claude Code auf einem Rechner nutzt, kommt mit dem eingebauten Gedächtnis oder einer Notizdatei fast genauso weit. Die eigene Wartungszeit bleibt der größte Kostenblock.

**Vorschlag:** Nach dem zweiten Block dieselben Messungen auf echten Projekten wiederholen. TIM bleibt, wenn es dort mindestens so viele Aufgaben löst wie eine Notizdatei und höchstens so viel kostet wie Claudes Gedächtnis. Andernfalls zwei Wochen Parallelbetrieb mit `ai-memory`, dann entscheiden.

## 9. Seit dem Oktober-Review

- **Erledigt:** Schreibantworten sind kurz, keine Schemaänderung mehr bei jedem Öffnen, `error_log` ist begrenzt, `secret` greift in den MCP-Lesewegen, MCP 2026-07-28.
- **Offen:** Vergleich mit Host-Gedächtnis (hier nachgeholt), Kennzeichnung eingespielter Erinnerungen als Daten, Schalter für alle Jev-Aufrufe, Schwärzung, `tim_remember`, Typprüfung der Tests, Lizenz.
- **Neu eingeordnet:** Die 68 % Befolgung der Startanweisung ließen sich hier nicht bestätigen (30 von 30 nicht trivialen Läufen). Das Argument für den Umbau sind die Kosten.

## 10. Nicht geprüft

- Produktionsdatenbank, echte lange Sessions, Opus-Modelle, macOS und Windows.
- Codex lief nur gegen ein nachgebautes Modell. Hermes und Cursor wurden aus Quellen und Konfiguration beurteilt.
- Konkurrenzprodukte wurden gelesen, nicht ausgeführt.
- Zwei Tests (`store.test.ts:25`, `:31`) scheitern hier nur, weil der Rechnername kürzer als vier Zeichen ist.
