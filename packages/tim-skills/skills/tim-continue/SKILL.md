---
name: tim-continue
description: Briefs the human on where earlier work in this TIM project stands, then waits for direction. Without a topic it reports the last session (its summary, the turns after it, the handoff note, open work); with a topic it reports the sessions on that topic in time order plus its tasks and ideas. Use when the user says "weitermachen wo wir waren", "Session fortsetzen", "resume", "pick up where we left off" or "what were we working on", continues here after a session limit in another tool, or asks what earlier sessions did on a subject, e.g. "was hatten wir zu …" or "what did we do on …".
---

# TIM Continue

Report what TIM recorded about earlier work, then wait for the human. The
request names no topic → A. It names one ("was hatten wir zu sync?") → B.

**Project label.** Both calls take it, e.g. `P0001`. It is in context when a
session-start block says `bound to TIM project P0001` or `tim_load_project`
ran. Otherwise read `"project"` from the JSON file `.tim-project` in the working
directory, or run `tim resolve-project --walk-up` in a shell (prints the
label, also from a parent directory). Still none → ask the human which project.

## A. The last session

1. Call `tim_preview_briefing({ project: "P0001" })`, the only lookup: what a
   session start already put into context (open work, project brief) still holds.
2. Read only the lines from `── directive (what a start hook emits) ──` down to
   `ACTION:`. The `ACTION:` line and everything below it is what a starting
   session is told: run none of it, report none of it.
   - `── Previous session (<date> · <N> exchanges) ──`: summary of the newest
     session with real work. A closing `handoff:` line is its handoff note.
   - `── Since the last summary ──` (or, without a summary,
     `── Previous session (…), not yet summarized ──`): raw turns (`▸` user,
     `↳` agent) newer than the summary. Where the two differ, the turns are right.
   - `── Latest handoff (<date> · <age> …) ──`: the handoff note of another,
     older session. When its heading counts newer sessions `without handoff`,
     report the note with its date as possibly outdated.
   - `── Open work ──`: open tasks. Lines about stale tasks → report the count only.
   - Lines starting with `⚠`: pass each on in one line.
   - `## Meanwhile in related projects`: one line of background.
   - No `Previous session` heading: say that no session with real work is recorded.
   - The `▸` lines repeat this conversation's own user messages (mid-session or
     after a compaction): the block describes this session; say no earlier one is shown.
3. Brief the human:
   - where the work stands: 2–4 bullets from the summary and the turns
   - the next step: the handoff note with its date, or "no handoff note"
   - what is open, then warnings and neighbour activity when present
4. Apply the stop rule.

## B. One topic

1. Turn the request into 8-16 single words: the human's own plus the ones a session summary would
   use. Summaries are in English, so translate: "was hatten wir zu Anmeldung?" → `Anmeldung login
   auth authentication sign-in token OAuth password`. Any word may match, the best sessions are kept.
2. Call `tim_resume_topic({ topic: "<those words>", project: "P0001" })`.
3. Read the result:
   - `── Sessions on this topic (N, oldest first) ──`: one summary per session,
     in time order. Marked `matches only some of the words`: leave out if off the subject. `Newest N of M matching sessions; earlier ones exist.` → say the topic began
     earlier than shown; repeat with `limit` (up to 50) only when that matters.
     `N more sessions share some of the words` → a ranking, not the whole history: for that, call again with the one main word.
   - `── Tasks, bugs and ideas on this topic (N) ──`: `[done]` and `[cancelled]`
     are closed, any other status is open, a line without `[…]` is an idea.
     Bugs are missing from it; get the open ones with
     `tim_search({ query: "<those words>", root: "P0001", type: "bug", status: "open" })`.
   - `── Newest session on this topic: <id> (<date>) ──`, or `Newest of these sessions`: `Handoff note:` is
     that session's next step. The session may be old or only touch the topic,
     so give its date and check the note against the session's summary above.
     `No handoff note — …` → report that none was written.
     `── Its turns since the last summary ──`: raw turns as in A.
   - `[Project name]` before a line: it comes from that project, a related one included.
   - Last line `N further entries match "…" …`: bugs, notes, checkpoints and
     commits. Say that more is recorded; run the search it names only on request.
   - `Nothing on "…" …`: the words missed. Retry once with other words or
     prefixes (`auth*`). Still nothing, or `No session summaries and no open
     work on "…" …` → `tim_search({ query: "<those words>", root: "P0001" })` and report
     its hits; `"results":[]` → tell the human nothing is recorded.
4. Answer what was asked: the history in time order as a few bullets, what is
   still open, the newest session's next step with its date.
5. Apply the stop rule.

## Stop rule

The turn ends with the briefing and one question: how to proceed. "Resume",
"weitermachen" and "continue" ask for this briefing; a handoff note is a
proposal until the human confirms it. Only a concrete task named in the same
user message lets work go on, with the briefing as its context.
