# Export without the secret entries

For section 3 of [SKILL.md](SKILL.md), after section 1 is finished. `tim export` cannot leave
entries out, so the export is made from a temporary copy of the database from which the secret
entries were deleted. The real database is only read.

## 1. Check the tool

`sqlite3 --version` must print a version. Command not found → stop and tell the human that TIM
cannot export without the secret entries on this machine.

## 2. Run the block

Run it as one shell call. First set `OUT` to an absolute path that does not exist yet: the one the
human named, else a new name in the home directory.

```bash
( set -eu; OUT="$HOME/tim-export.md"; D=$(mktemp -d); trap 'rm -rf "$D"' EXIT
  [ ! -e "$OUT" ] || { echo "EXISTS: $OUT"; exit 1; }
  tim snapshot --out "$D/copy.db" --no-symlink --prune-hours 0 --quiet
  COPY=$(ls "$D"/*.db)
  sqlite3 -bail "$COPY" <<SQL
CREATE TEMP TABLE s AS WITH RECURSIVE r(id) AS (
  SELECT id FROM entries WHERE json_extract(metadata, '\$.secret') = 1
  UNION SELECT e.id FROM entries e JOIN r ON e.parent_id = r.id) SELECT id FROM r;
.once $D/titles
SELECT title FROM entries WHERE id IN (SELECT id FROM s) AND title <> '';
DELETE FROM entries WHERE id IN (SELECT id FROM s);
SQL
  TIM_DB_PATH="$COPY" tim secret list | grep -qx 'No secret entries.' ||
    { echo "FAILED: tim still sees secret entries in the copy (or ignores TIM_DB_PATH)"; exit 1; }
  TIM_DB_PATH="$COPY" tim export --format text > "$OUT"
  echo "secret headings: $(grep -a '^#' "$OUT" | grep -c -F -f "$D/titles")  file: $OUT" )
```

What it does: `tim snapshot` copies the database into the temporary directory `$D`. `sqlite3`
saves the titles of every marked entry and of everything below one, then deletes those entries
from the copy. The block ends unless `tim`, reading the copy through `TIM_DB_PATH`, reports
`No secret entries.` Then it exports the copy and counts the headings of the output that carry
one of the saved titles. `$D` is removed on exit, also after a failure.

## 3. Read the result

- `EXISTS: <OUT>` → the block changed nothing. Set `OUT` to another path and run it again.
- Last line `secret headings: 0  file: <OUT>` → proven. The file may leave the machine.
- A higher count → run `grep -n '^#' <OUT> | grep -F "<title>"` for each title of
  `tim secret list`. A heading whose text is exactly that title (tags like `#stripe` may follow)
  is the secret entry itself: delete the file and stop. A heading of another entry whose title
  merely contains the same words is fine; say so in the report.
- `FAILED: …`, another error message or no `secret headings:` line → nothing is proven. Delete
  `<OUT>` if it was written, hand nothing out and show the human the output of the block.

The SQLite form: replace the last two lines of the block with

```bash
  TIM_DB_PATH="$COPY" tim export "$OUT"
  echo "secret titles: $(grep -a -c -F -f "$D/titles" "$OUT")  file: $OUT" )
```

`secret titles: 0` is the proof. Any other count → delete the file and ask the human; the text
form above can tell a secret entry from a similar title, this one cannot.

## 4. Report

Tell the human:

- the absolute path of the file and the proof line,
- the ids and titles `tim secret list` shows, as the entries that were left out,
- that the file holds every other entry of every project in this database, deleted ones included.
