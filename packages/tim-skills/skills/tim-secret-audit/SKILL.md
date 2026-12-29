---
name: tim-secret-audit
description: Keeps secrets stored in TIM, such as API keys, tokens and passwords, on this machine. Marks an entry and everything below it secret, checks what is marked, and before an export or a sync runs tells what it does with marked entries and proves on the output that they were left out. Use when the user wants something in TIM kept secret or private ("mark this secret", "keep the keys out of sync", "das ist geheim", "nicht syncen", "darf nicht raus"), before tim export or handing memory to a collaborator ("export this for my colleague", "Export für den Kollegen", "give them access to the memory"), and before a first tim sync push or another device joining the sync. A sync that fails or hangs belongs to tim-troubleshoot.
---

# Secret audit

The `tim secret` shell commands set and check the secret mark. They take the entry id (the `id` of
a tool result), not a label like `P0042`, and print ids and titles only. No shell with `tim` →
stop and tell the human.

What the mark changes:

- Sync encrypts a secret entry a second time, with `TIM_SECRET_PASSPHRASE`. A device that pulls
  without it stores only a placeholder titled `🔒 [secret]`.
- The TIM tools stop showing the entry and everything below it: lists, search and briefings leave
  it out, `tim_read` returns its id with `secret: true` and no text. No agent can read a key back;
  the human reads it with `tim viewer --show-secrets`.
- `tim export` leaves it out. The summarizer still sends a marked session's turns to its model.

## 1. Check what is marked

1. `tim secret list` prints the tab-separated columns `ID`, `Title`, `Inherited`, or
   `No secret entries.`
2. Run `tim secret set <id>` on every row with `Inherited` = `no`, then list again:
   ```bash
   tim secret list | awk -F'\t' 'NR>1 && $3=="no" {print $1}' | while read -r id; do tim secret set "$id"; done
   ```
   This only adds the mark to entries below a row that lack it, left behind by older versions.
3. Every entry the human named must be in the list. For one entry `tim secret status <id>` prints
   `secret: true (own)`, `secret: true (inherited from <id>)` or `secret: false`.
4. A named entry that is not in the list → section 2. Unmarked entries always leave the machine:
   when the human named none, ask whether any entry holds keys or passwords.

## 2. Mark

`tim secret set <id>` marks the entry and everything below it and prints how many entries were not
marked before. `tim_update({ id: "<id>", metadata: { secret: true } })` does the same.

- Mark when the human asked for the entry to stay secret, otherwise ask first: no unset exists.
- Mark the entry that holds the keys, not a project: a marked project is empty for every agent.
- The id is in the result of the write that created the entry, or in
  `tim_search({ query: "\"<title>\"", root: "<P>" })` with `<P>` the project label. A hit shows the
  start of the body, so search for the entry that groups the keys, not for a key.
- An entry written or moved under a marked entry is marked automatically: file new keys there.
- A deleted entry (`irrelevant: true`) is still exported: mark it too if it holds a key.
- The mark takes nothing back. A key that was synced or exported before it was marked has left
  the machine: tell the human to rotate it.

## 3. Export

`tim export` writes every unmarked entry of every project, deleted ones included, and overwrites a
file of that name. Finish section 1, export, then compare `<N>` with the rows of `tim secret list`:

- `tim export --format text > <file>` (titles, bodies) → line 3 ends `secret entries left out: <N>`.
- `tim export <file>` (SQLite: titles, tags) → the printed JSON has `"secretOmitted": <N>`.

`<N>` lower, or missing while the list has rows → delete the file, hand nothing out and tell the
human. A backup that keeps the secret entries is `tim snapshot`; it stays on this machine.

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
- Export: the count matches. Report the file's path, the count, and that every other entry is in it.
- Sync: section 1 is finished and the human knows which passphrase may be handed out.

Stop and ask the human when a step says so, when it is unclear which entries are secret, or when
a marked key already left the machine.
