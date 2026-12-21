# Target state of a curated TIM project

What the survey of the tim-project-curate skill is held against. Each rule is checked from that
survey: the line under `Project schema:` in `tim doctor --project <P>`, the `── Sections (N) ──`
list, and the `tim_read` results. A rule you could not check → say so in the report.

## Children of the project root

| What | `metadata.kind` | Title |
|---|---|---|
| canonical section | `section` | Overview, Rules, Log, Decisions, Codebase, Usage, Bugs, Roadmap, Ideas, Tasks |
| custom section | `section` | any other title; holds entries that fit none of the ten |
| managed root | `sessions-root`, `commits-root` | Sessions, Commits; TIM adds them with the first session and the first recorded commit |
| system node | `project-path`, `interfaces`, `curation` | `<device>: <path>`, `Interfaces`, `Duplicate: … ↔ …`, `Decay candidate: …` |

- **R1** All ten canonical sections exist under exactly these titles. Doctor prints `✓ complete`;
  `N missing: …` and `N mistitled: <old> → <new>` are deviations.
- **R2** Each title occurs once. A duplicate shows as the same title twice in the Sections list,
  or as a call that fails with `ambiguous section '<title>': <id>, <id>`. A line titled Sessions
  or Commits in that list is a duplicate too: the managed roots are never listed.
- **R3** Every child is one of the four rows. A listed child that is neither canonical nor a
  system node is a custom section or a loose entry; doctor names those of kind `section`
  after `custom (kept):`.
- **R4** A loose entry is a root child with text in `summary` and no `children`. It belongs in
  the section that fits it (C3). Its kind does not tell it apart: TIM stamps `kind: "section"`
  on everything written directly under the root.
- **R5** A custom section holds entries. With an empty `summary` and no `children` it is empty.
- **R6** Managed roots and system nodes stay untouched: no move, retitle, delete or write on
  them or below them.

Canonical sub-sections stay as well, filled or not: Rules → Agent Rules, Git Rules, Style Rules,
Do Not. Codebase → Modules (→ Functions), Stack, Entry Points, Dependencies. Usage → Install,
Build, Test, Deploy.

## Entries

- **C1** A canonical section or sub-section without entries is normal. Its `summary` is its
  description.
- **C2** An entry has text in `summary`, or `children`. With neither it is a stub.
- **C3** An entry sits in the section that fits what it is and carries that section's markers:

  | Section | Holds | `metadata` of its entries |
  |---|---|---|
  | Tasks | work still to do | `type: "task"`, `task: { status: "todo", priority: "medium" }` |
  | Bugs | defects | `type: "bug"`, `bug: { status: "open" }` |
  | Ideas | ideas nobody committed to | `type: "idea"`, `idea: { status: "new" }` |
  | Decisions | a choice and its reason | `type: "decision"` |
  | Log | finished work, one dated entry each | none of these |
  | Overview, Rules, Codebase, Usage, Roadmap, custom | prose | none of these |

  After a move, send the target row and remove what the source row set with `null`: `type`,
  `task`, `bug`, `idea`, and `kind` on a former loose entry. Tasks → Log is
  `metadata: { type: null, task: null }`; a loose entry → Bugs is
  `metadata: { kind: null, type: "bug", bug: { status: "open" } }`. Where the entry already
  carries the target's `task`, `bug` or `idea` object, leave that object out of the call so its
  status survives.

  Exception: an entry whose `type` or `kind` is `learning`, `error` or `lesson` is a recorded
  failure, filed in Usage or Log by the tim-learning skill. It fits there, and it keeps that
  marker through every move and retype: TIM's guards find it by that marker.
- **C4** No two entries cover the same thing.

## Below Sessions and Commits

TIM writes and cleans these subtrees itself (R6). The nodes titled `Summary`, `Exchanges` and
`Batch N` under a session are structure, empty or not. A session that never logged anything is
removed by TIM once it is a day old; `tim sessions reap --dry-run --project <P>` prints what
would go (`would reap 0` = nothing). A line starting with `suspicious` names a session that
lost an exchange: report it, leave it.
