---
name: tim-feedback
description: Reports a fault in TIM itself to TIM's maintainers - drafts a redacted report into the local section P0000/Feedback, looks for duplicates, and posts it to TIM's public GitHub issue tracker only after the human has read the exact text and said yes. Use when a TIM tool, command, skill, hook or briefing failed or misled in this session and either the prompt line "TIM feedback check" appears or the task it interrupted is finished, or when the user says "report that to TIM", "file a TIM issue", "melde das an TIM", "mach ein TIM-Issue daraus". A bug in the user's own project belongs to tim-using, repairing a TIM that does not work to tim-troubleshoot, a lesson for later sessions to tim-learning.
---

# TIM feedback

One fault in TIM itself becomes one report to TIM's maintainers. Their tracker `github.com/ZF-IT-Automation/tim`
is public and an issue appears under the human's GitHub account, so the text is redacted and the human reads it first.

1. **Gate.** A fault counts when TIM's own surface failed or misled you in this session: a TIM
   tool or `tim` command returned an error or a wrong result; a tool description, hint, briefing
   or TIM skill told you something that turned out false; a hook blocked or misdirected you; TIM
   lacks something you had to work around. The test: you can fill the four fields of step 2 from
   this conversation without guessing.
   - Nothing counts (your own slip, a bug in the user's project) → stop silently: no word about
     this skill or the line that named it, back to the task.
   - One report per session: of several faults, the one that cost the most. Already reported in this session → stop silently.
   - Another agent started you (worker, subagent) → do steps 2 and 3, put title and body into
     your result, stop. Only the session that talks to the human saves and posts.
2. **Draft.** Title `<tool>: <symptom>`, where `<tool>` names the tool, command, skill or hook.
   Body in exactly this form (a redacted example), under 1,500 characters so that it fits
   a link in step 7. Write what you observed and leave the cause to the maintainers.
   ```
   > This report was written by an AI agent.

   **Attempted:** `tim_search({ tag: "<tag>", root: "<P>" })`
   **Happened:** `{ "results": [], "returned": 0, "omitted": 0, "truncated": false }`, although `tim_read({ id: "<id>" })` shows the tag
   **Expected:** the entry; the tool text says "everything carrying that tag"
   **Environment:** tim v0.1.0-beta.1 · Claude Code 2.1.4 · Linux 6.8.0-142-generic
   ```
   - Attempted: the call or command with its arguments. Happened: the exact output, only the lines that show the fault.
   - Expected: what should have happened, and the TIM text that made you expect it, quoted.
   - Environment: output of `tim --version`, your host and its version (e.g. `claude --version`), output of `uname -sr`; a value you cannot get: `unknown`.
3. **Redact** title and body. Replace value by value, keeping the shape of the call and of the output (`id: ["<id>", "<id>"]`):
   - project label (`P0042`) or project name → `<P>`, `<project>`
   - entry id, title, tag → `<id>`, `<title>`, `<tag>`; free text from you, the human or an entry, also where the
     output repeats it (`content`, `append`, `query`, `topic`, `action`, a note, a summary, an excerpt) → `<text>`
   - file path, the database path included → `<path>`
   - user name, host name, e-mail address → `<user>`, `<host>`, `<email>`
   - token, key, password, session id → `<secret>`, `<session>`
   - Tool and parameter names, TIM's own error wording and version numbers stay. Done when no
     line names the human, the machine or a project, or shows what was stored, searched for or run there.
4. **Save.** The draft goes into TIM before anything is asked or posted. Earlier drafts:
   `tim_search({ query: "<tool>", root: "P0000" })`; `root not found: P0000` means none. One whose title
   names this symptom, in whatever words → `tim_read({ id: "<its id>", include_body: true })`: an `outcome:` line
   in its body → handled, stop silently; none → take its id, go to step 5. No such draft → this write; it creates `P0000/Feedback` itself:
   ```
   tim_write({ where: "P0000/Feedback", title: "<tool>: <symptom>", content: "<body>", tags: ["#feedback", "#tim"] })
   ```
   Keep the returned `id`. `duplicate_suspected` → its candidate is an earlier draft: handle it as above.
5. **Duplicates.** In a shell, `gh api repos/ZF-IT-Automation/tim --jq .has_issues` prints `true`
   when `gh` works. Anything else (no shell, no `gh`, not logged in) → go to step 6. With `true`:
   ```
   gh issue list -R ZF-IT-Automation/tim --state all --search "<tool> <one word of the symptom>" --json number,title,state,url
   ```
   An issue, open or closed, reports this fault → nothing to post:
   `tim_update({ id: "<draft id>", append: "outcome: duplicate of <its url>" })`, stop.
6. **Ask.** Show the human the title `[agent-feedback] <tool>: <symptom>` and the body exactly as
   they will be posted. Ask in their language whether to post this as a public issue under their
   GitHub account, then end your turn and wait. Skip the question only when the hook line in this
   conversation says `feedback.autoPost is on`.
   - No → `tim_update({ id: "<draft id>", append: "outcome: declined" })`, back to the task.
   - Changes wanted → apply them, step 3 again, `tim_update({ id: "<draft id>", content: "<new body>" })`, show it again.
   - Nobody there to answer (headless run) → stop; the draft waits for a session with a human.
7. **Post.** Write the body to a file such as `/tmp/feedback.md`. `gh` works → run this with exactly
   these flags; it prints the URL of the new issue:
   ```
   gh issue create -R ZF-IT-Automation/tim --title "[agent-feedback] <tool>: <symptom>" --body-file /tmp/feedback.md
   ```
   `gh` does not work, or that command fails → the human submits it. No shell: give them title and body to
   paste at `https://github.com/ZF-IT-Automation/tim/issues/new`. With a shell: give them the prefilled link this prints.
   ```
   node -e 'console.log("https://github.com/ZF-IT-Automation/tim/issues/new?title=" + encodeURIComponent(process.argv[1]) + "&body=" + encodeURIComponent(require("fs").readFileSync(process.argv[2], "utf8")))' "[agent-feedback] <tool>: <symptom>" /tmp/feedback.md
   ```
8. **Record.** `tim_update({ id: "<draft id>", append: "outcome: <issue URL>" })`; after a link or
   a paste: `append: "outcome: handed to the human"`. Tell the human the URL in one line.

Done when the draft's body has an `outcome:` line, or, for a worker, when title and body are in
its result. Then return to the task you were on.
