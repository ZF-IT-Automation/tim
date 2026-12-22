---
name: tim-secret-audit
description: Keeps secrets stored in TIM, such as API keys, tokens and passwords, on this machine. Marks an entry and everything below it secret, checks what is marked, and before an export or a sync runs tells what it does with marked entries, builds an export without them and proves on the output file that they are gone. Use when the user wants something in TIM kept secret or private ("mark this secret", "keep the keys out of sync", "das ist geheim", "nicht syncen", "darf nicht raus"), before tim export or handing memory to a collaborator ("export this for my colleague", "Export für den Kollegen", "give them access to the memory"), and before a first tim sync push or another device joining the sync. A sync that fails or hangs belongs to tim-troubleshoot.
---

# Secret audit

The `tim secret` shell commands set and check the secret mark. They take the entry id (the `id` of
a tool result), not a label like `P0042`, and print ids and titles only. No shell with `tim` →
stop and tell the human.

What the mark changes:

- Sync encrypts a secret entry a second time, with `TIM_SECRET_PASSPHRASE`. A device that pulls
  without it stores only a placeholder titled `🔒 [secret]`.
- `tim_search` by `query` no longer finds the entry.
- `tim export`, `tim_read` and `tim_search` by `tag` still return it in plain text, and a project
  briefing lists its title. Check a secret entry with `tim secret` only: reading it puts the key
  into this conversation.

## 1. Check what is marked

1. `tim secret list` prints the tab-separated columns `ID`, `Title`, `Inherited`, or
   `No secret entries.`
2. Run `tim secret set <id>` on every row with `Inherited` = `no`, then list again:
   ```bash
   tim secret list | awk -F'\t' 'NR>1 && $3=="no" {print $1}' | while read -r id; do tim secret set "$id"; done
   ```
   This only adds the mark to entries below a row that lack it: a row flagged another way has
   them, and until then the list lacks them and `tim_search` still returns them.
3. Every entry the human named must be in the list. For one entry `tim secret status <id>` prints
   `secret: true (own)`, `secret: true (inherited from <id>)` or `secret: false`.
4. A named entry that is not in the list → section 2. Unmarked entries always leave the machine:
   when the human named none, ask whether any entry holds keys or passwords.

## 2. Mark

`tim secret set <id>` marks the entry and everything below it. It prints `✓ Secret set on <id>` and
a descendant count that is one too low (down to `+-1`) when the entry was marked before: ignore it.

- Mark when the human asked for the entry to stay secret, otherwise ask first: no unset exists.
- The id is in the result of the write that created the entry, or in
  `tim_search({ query: "<title>", root: "<P>" })` with `<P>` the project label. A hit shows the
  start of the body, so search for the entry that groups the keys, not for a key.
- Use this command only. `tim_update` with `metadata: { secret: true }` flags one entry and leaves
  the entries below it searchable.
- An entry written or moved under a marked entry is marked automatically: file new keys there.
- A deleted entry (`irrelevant: true`) is still exported: mark it too if it holds a key.
- The mark takes nothing back. A key that was synced or exported before it was marked has left
  the machine: tell the human to rotate it.

## 3. Export

`tim export` has no filter and ignores the mark. It writes every entry of every project in the
database: `--format text` prints titles and bodies, `tim export <file>` writes titles and tags
into a SQLite file. `No secret entries.` in section 1 → run it as it is. While that list has
rows, a plain `tim export` must stay on this machine: build the export from a copy without the
secret entries and prove it on the output file. Follow [EXPORT.md](EXPORT.md) step by step.

## 4. Sync

`tim sync status` prints a `Server:` line when this database syncs, else `Sync: Not connected.`

- A push sends every unmarked entry under `TIM_SYNC_PASSPHRASE` alone. Finish section 1 before
  the first `tim sync push` and before another device or person gets that passphrase.
- Marked entries are pushed only when `TIM_SECRET_PASSPHRASE` is set. Without it `tim sync push`
  sends the rest, keeps the secret entries here and exits 1 with `Cannot sync N secret entries: …`.
  After marking in a database that syncs, tell the human that pushes need that variable now.
- Whoever gets the sync passphrase must not get the secret one; print neither. Proof on the
  receiving device: `tim secret list` there shows the marked ids under the title `🔒 [secret]`.

## Done

- Marking: `tim secret status <id>` prints `secret: true` for every entry the human named.
- Export: the block in EXPORT.md printed its proof line with count 0. Report what EXPORT.md lists.
- Sync: section 1 is finished and the human knows which passphrase may be handed out.

Stop and ask the human when a step says so, when it is unclear which entries are secret, or when
a marked key already left the machine.
