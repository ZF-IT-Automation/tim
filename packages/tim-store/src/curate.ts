// TIM Store — Curation tools (hmem-compatible)
// Atomic rename, move, batch flag updates, tag operations.

import Database from 'better-sqlite3';
import type { Entry } from 'tim-core';
import { parseAndCoerceMetadata } from './metadata-coerce.js';
import { assertEntryUnlocked, materializeSecretSubtreeSync, parentIsSecret } from './secret.js';

// ─── Internal Row Type ────────────────────────────────────

interface RowEntry {
  id: string;
  parent_id: string | null;
  title: string;
  content: string;
  content_type: string;
  depth: number;
  confidence: number;
  created_at: string;
  accessed_at: string;
  updated_at: string;
  decay_rate: number;
  visibility: number;
  tags: string;
  irrelevant: number;
  favorite: number;
  tombstoned_at: string | null;
  metadata: string;
}

export interface UpdateManyFlags {
  irrelevant?: boolean;
  favorite?: boolean;
}

// ─── Helpers ─────────────────────────────────────────────

function rowToEntry(row: RowEntry): Entry {
  return {
    id: row.id,
    parentId: row.parent_id,
    title: row.title ?? '',
    content: row.content,
    contentType: row.content_type as Entry['contentType'],
    depth: row.depth,
    confidence: row.confidence,
    createdAt: row.created_at,
    accessedAt: row.accessed_at,
    updatedAt: row.updated_at,
    decayRate: row.decay_rate,
    visibility: row.visibility,
    tags: JSON.parse(row.tags),
    irrelevant: row.irrelevant === 1,
    favorite: row.favorite === 1,
    tombstonedAt: row.tombstoned_at,
    metadata: parseAndCoerceMetadata(row.metadata),
  };
}

function getEntry(db: Database.Database, id: string): RowEntry | undefined {
  return db.prepare('SELECT * FROM entries WHERE id = ?').get(id) as RowEntry | undefined;
}

/** True if ancestorId is above id. The visited set ends the walk when the data already holds a cycle. */
export function hasAncestor(db: Database.Database, id: string, ancestorId: string): boolean {
  const parentOf = db.prepare('SELECT parent_id FROM entries WHERE id = ?');
  const visited = new Set<string>();
  let current: string | null = id;
  while (current && !visited.has(current)) {
    visited.add(current);
    const row = parentOf.get(current) as { parent_id: string | null } | undefined;
    if (row?.parent_id === ancestorId) return true;
    current = row?.parent_id ?? null;
  }
  return false;
}

/** Call before the first write: a cycle cuts the subtree off its project and never ends a tree walk. */
export function assertNoParentCycle(db: Database.Database, id: string, parentId: string): void {
  if (parentId === id) throw new Error(`Entry cannot be its own parent: ${id}`);
  if (hasAncestor(db, parentId, id)) {
    throw new Error(`Cannot put entry ${id} under ${parentId}: ${parentId} is a descendant of ${id}`);
  }
}

function stageEntry(db: Database.Database, row: RowEntry, device = 'local'): void {
  const now = new Date().toISOString();
  const ts = Date.now();
  db.prepare('UPDATE entries SET updated_at = ? WHERE id = ?').run(now, row.id);
  const staged = { ...row, updated_at: now };
  db.prepare(`INSERT INTO staging (key, entity_type, operation, payload,
    lww_timestamp, lww_device, lww_confidence)
    VALUES (?, 'entry', 'upsert', ?, ?, ?, ?)`).run(
    row.id,
    JSON.stringify(staged),
    ts,
    device,
    row.confidence,
  );
}

function stageEntries(db: Database.Database, ids: Iterable<string>): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const row = getEntry(db, id);
    if (row) stageEntry(db, row);
  }
}

function replaceIdInJsonString(json: string, oldId: string, newId: string): string {
  if (!json.includes(oldId)) return json;
  return json.split(oldId).join(newId);
}

// ─── CurateManager ─────────────────────────────────────────

export class CurateManager {
  constructor(
    private db: Database.Database,
    private deviceId = 'local',
  ) {}

  renameEntry(oldId: string, newId: string): Entry {
    if (oldId === newId) {
      throw new Error('oldId and newId must differ');
    }

    const transaction = this.db.transaction(() => {
      const existing = getEntry(this.db, oldId);
      if (!existing) throw new Error(`Entry not found: ${oldId}`);
      assertEntryUnlocked(existing.metadata, oldId);

      const collision = getEntry(this.db, newId);
      if (collision) throw new Error(`Entry already exists: ${newId}`);
      // Orphans can wait below an id that does not exist yet, so taking that id can close a cycle.
      if (hasAncestor(this.db, oldId, newId)) {
        throw new Error(`Cannot rename ${oldId} to ${newId}: the entry is already below ${newId}, a missing parent. Move it first.`);
      }

      const affectedEntryIds = new Set<string>();

      // Batch-summary slot collision: if old entry occupies a UNIQUE slot on
      // (parent_id, batch_index), tombstone it before inserting copy to vacate slot.
      const oldMeta = JSON.parse(existing.metadata || '{}');
      const isBatchSummary = oldMeta.kind === 'batch-summary' && oldMeta.batch_index !== undefined;
      if (isBatchSummary) {
        this.db.prepare('UPDATE entries SET tombstoned_at = ? WHERE id = ?').run(
          new Date().toISOString(), oldId,
        );
      }

      // Insert copy under newId so FK targets exist before repointing references
      this.db.prepare(`
        INSERT INTO entries (id, parent_id, title, content, content_type, depth, confidence,
          created_at, accessed_at, updated_at, decay_rate, visibility, tags, irrelevant, favorite,
          tombstoned_at, metadata)
        SELECT ?, parent_id, title, content, content_type, depth, confidence,
          created_at, accessed_at, updated_at, decay_rate, visibility, tags, irrelevant, favorite,
          tombstoned_at, metadata
        FROM entries WHERE id = ?
      `).run(newId, oldId);

      if (isBatchSummary) {
        this.db.prepare('UPDATE entries SET tombstoned_at = NULL WHERE id = ?').run(newId);
      }

      // Edges referencing this ID
      this.db.prepare('UPDATE edges SET source_id = ? WHERE source_id = ?').run(newId, oldId);
      this.db.prepare('UPDATE edges SET target_id = ? WHERE target_id = ?').run(newId, oldId);

      // Child entries
      const children = this.db.prepare(
        'SELECT id FROM entries WHERE parent_id = ?',
      ).all(oldId) as { id: string }[];
      for (const child of children) affectedEntryIds.add(child.id);
      this.db.prepare('UPDATE entries SET parent_id = ? WHERE parent_id = ?').run(newId, oldId);

      // Staging key + payload references
      this.db.prepare('UPDATE staging SET key = ? WHERE key = ?').run(newId, oldId);
      const stagingRows = this.db.prepare(
        "SELECT rowid, payload FROM staging WHERE payload LIKE '%' || ? || '%'",
      ).all(oldId) as { rowid: number; payload: string }[];
      const updateStagingPayload = this.db.prepare('UPDATE staging SET payload = ? WHERE rowid = ?');
      for (const row of stagingRows) {
        updateStagingPayload.run(replaceIdInJsonString(row.payload, oldId, newId), row.rowid);
      }

      // Suppressed table (pattern / suppressed_by may embed IDs)
      this.db.prepare(
        "UPDATE suppressed SET pattern = replace(pattern, ?, ?) WHERE pattern LIKE '%' || ? || '%'",
      ).run(oldId, newId, oldId);
      this.db.prepare(
        "UPDATE suppressed SET suppressed_by = replace(suppressed_by, ?, ?) WHERE suppressed_by LIKE '%' || ? || '%'",
      ).run(oldId, newId, oldId);

      // Metadata JSON best-effort scan — entries
      const metaRows = this.db.prepare(
        "SELECT id, metadata FROM entries WHERE metadata LIKE '%' || ? || '%'",
      ).all(oldId) as { id: string; metadata: string }[];
      const updateMeta = this.db.prepare('UPDATE entries SET metadata = ? WHERE id = ?');
      for (const row of metaRows) {
        if (row.id === oldId || row.id === newId) continue;
        updateMeta.run(replaceIdInJsonString(row.metadata, oldId, newId), row.id);
        affectedEntryIds.add(row.id);
      }

      // Edge metadata
      const edgeMetaRows = this.db.prepare(
        "SELECT id, metadata FROM edges WHERE metadata LIKE '%' || ? || '%'",
      ).all(oldId) as { id: string; metadata: string }[];
      const updateEdgeMeta = this.db.prepare('UPDATE edges SET metadata = ? WHERE id = ?');
      for (const row of edgeMetaRows) {
        updateEdgeMeta.run(replaceIdInJsonString(row.metadata, oldId, newId), row.id);
      }

      // Remove old row (refs already repointed)
      this.db.prepare('DELETE FROM entries WHERE id = ?').run(oldId);

      const renamed = getEntry(this.db, newId)!;
      stageEntry(this.db, renamed);
      stageEntries(this.db, affectedEntryIds);

      return rowToEntry(renamed);
    });

    return transaction();
  }

  moveEntry(id: string, newParentId: string | null, order?: number): Entry {
    const transaction = this.db.transaction(() => {
      const entry = getEntry(this.db, id);
      if (!entry) throw new Error(`Entry not found: ${id}`);
      assertEntryUnlocked(entry.metadata, id);

      if (newParentId !== null) {
        const parent = getEntry(this.db, newParentId);
        if (!parent) throw new Error(`Parent not found: ${newParentId}`);
        assertNoParentCycle(this.db, id, newParentId);
      }

      let newDepth = 1;
      if (newParentId) {
        const parent = getEntry(this.db, newParentId)!;
        newDepth = Math.min(parent.depth + 1, 5);
      }

      this.db.prepare('UPDATE entries SET parent_id = ?, depth = ? WHERE id = ?')
        .run(newParentId, newDepth, id);

      const meta = JSON.parse(entry.metadata) as Record<string, unknown>;
      if (order !== undefined) {
        const siblings = this.db.prepare(`
          SELECT id, metadata FROM entries
          WHERE parent_id IS ? AND irrelevant = 0 AND id != ?
        `).all(newParentId, id) as { id: string; metadata: string }[];

        for (const sibling of siblings) {
          assertEntryUnlocked(sibling.metadata, sibling.id);
          const sibMeta = JSON.parse(sibling.metadata) as Record<string, unknown>;
          const sibOrder = Number(sibMeta.order);
          if (Number.isFinite(sibOrder) && sibOrder >= order) {
            sibMeta.order = sibOrder + 1;
            this.db.prepare('UPDATE entries SET metadata = ? WHERE id = ?')
              .run(JSON.stringify(sibMeta), sibling.id);
          }
        }
        meta.order = order;
      } else if (newParentId) {
        const maxRow = this.db.prepare(`
          SELECT MAX(CAST(json_extract(metadata, '$.order') AS INTEGER)) AS max_order
          FROM entries WHERE parent_id = ? AND irrelevant = 0 AND id != ?
        `).get(newParentId, id) as { max_order: number | null };
        meta.order = (maxRow.max_order ?? -1) + 1;
      }

      this.db.prepare('UPDATE entries SET metadata = ? WHERE id = ?')
        .run(JSON.stringify(meta), id);

      // Cascade depth to descendants via recursive CTE. UNION, not UNION ALL: dropping rows
      // already seen ends the recursion even on a parent cycle (depth is capped at 5).
      this.db.prepare(`
        WITH RECURSIVE tree(id, depth) AS (
          SELECT id, depth FROM entries WHERE id = ?
          UNION
          SELECT e.id, MIN(t.depth + 1, 5)
          FROM entries e
          INNER JOIN tree t ON e.parent_id = t.id
        )
        UPDATE entries SET depth = (
          SELECT MIN(tree.depth) FROM tree WHERE tree.id = entries.id
        )
        WHERE id IN (SELECT id FROM tree)
      `).run(id);

      const affectedIds = this.db.prepare(`
        WITH RECURSIVE tree(id) AS (
          SELECT id FROM entries WHERE id = ?
          UNION
          SELECT e.id FROM entries e
          INNER JOIN tree t ON e.parent_id = t.id
        )
        SELECT id FROM tree
      `).all(id) as { id: string }[];

      stageEntries(this.db, affectedIds.map(r => r.id));

      if (parentIsSecret(this.db, newParentId)) {
        materializeSecretSubtreeSync(this.db, id, this.deviceId);
      }

      return rowToEntry(getEntry(this.db, id)!);
    });

    return transaction();
  }

  updateMany(ids: string[], flags: UpdateManyFlags): Entry[] {
    if (ids.length === 0) return [];
    if (flags.irrelevant === undefined && flags.favorite === undefined) {
      throw new Error('At least one flag (irrelevant, favorite) must be specified');
    }

    const transaction = this.db.transaction(() => {
      const results: Entry[] = [];

      for (const id of ids) {
        const entry = getEntry(this.db, id);
        if (!entry) throw new Error(`Entry not found: ${id}`);
        assertEntryUnlocked(entry.metadata, id);

        const sets: string[] = [];
        const params: unknown[] = [];

        if (flags.irrelevant !== undefined) {
          sets.push('irrelevant = ?');
          params.push(flags.irrelevant ? 1 : 0);
        }
        if (flags.favorite !== undefined) {
          sets.push('favorite = ?');
          params.push(flags.favorite ? 1 : 0);
        }

        params.push(id);
        this.db.prepare(`UPDATE entries SET ${sets.join(', ')} WHERE id = ?`).run(...params);

        const updated = getEntry(this.db, id)!;
        stageEntry(this.db, updated);
        results.push(rowToEntry(updated));
      }

      return results;
    });

    return transaction();
  }

  tagAdd(id: string, tags: string[]): Entry {
    const entry = getEntry(this.db, id);
    if (!entry) throw new Error(`Entry not found: ${id}`);
    assertEntryUnlocked(entry.metadata, id);

    let tagJson = entry.tags;
    for (const tag of tags) {
      const current = JSON.parse(tagJson) as string[];
      if (current.includes(tag)) continue;
      tagJson = (this.db.prepare("SELECT json_insert(?, '$[#]', ?) as tags")
        .get(tagJson, tag) as { tags: string }).tags;
    }

    this.db.prepare('UPDATE entries SET tags = ? WHERE id = ?')
      .run(tagJson, id);

    const updated = getEntry(this.db, id)!;
    stageEntry(this.db, updated);
    return rowToEntry(updated);
  }

  tagRemove(id: string, tags: string[]): Entry {
    const entry = getEntry(this.db, id);
    if (!entry) throw new Error(`Entry not found: ${id}`);
    assertEntryUnlocked(entry.metadata, id);

    let tagJson = entry.tags;
    for (const tag of tags) {
      const current = JSON.parse(tagJson) as string[];
      const idx = current.indexOf(tag);
      if (idx === -1) continue;
      tagJson = (this.db.prepare('SELECT json_remove(?, ?) as tags')
        .get(tagJson, `$[${idx}]`) as { tags: string }).tags;
    }

    this.db.prepare('UPDATE entries SET tags = ? WHERE id = ?')
      .run(tagJson, id);

    const updated = getEntry(this.db, id)!;
    stageEntry(this.db, updated);
    return rowToEntry(updated);
  }

  /**
   * Rename a tag, optionally only inside one project's subtree.
   *
   * The scope is not a convenience. Merging tag families is the one cleanup
   * that has to happen across a finished corpus — a single entry cannot show
   * that three neighbours name the same thing differently — and the same word
   * routinely means different things in different projects. Measured 2026-08-11:
   * #handoff carried 7 entries in P0062, 6 in P0063 and 1 each in P0054 and
   * P0072, meaning the worker handoff in one place and TIM's handoff note in
   * another. Unscoped, merging it into #handoff-note was a wrong rewrite of
   * three projects to fix one.
   *
   * `rootId` is the project's entry id; the caller resolves the label.
   */
  tagRename(oldTag: string, newTag: string, opts: { rootId?: string } = {}): number {
    const rows = (opts.rootId
      ? this.db.prepare(`
          WITH RECURSIVE tree(id) AS (
            SELECT id FROM entries WHERE id = ?
            UNION ALL
            SELECT c.id FROM entries c INNER JOIN tree t ON c.parent_id = t.id
          )
          SELECT e.id, e.tags FROM entries e
          INNER JOIN tree ON tree.id = e.id
          WHERE e.tags LIKE '%' || ? || '%'
        `).all(opts.rootId, oldTag)
      : this.db.prepare(
          "SELECT id, tags FROM entries WHERE tags LIKE '%' || ? || '%'",
        ).all(oldTag)) as { id: string; tags: string }[];

    const transaction = this.db.transaction(() => {
      let count = 0;
      for (const row of rows) {
        const existing = getEntry(this.db, row.id);
        if (!existing) continue;
        assertEntryUnlocked(existing.metadata, row.id);
        const tags = JSON.parse(row.tags) as string[];
        let changed = false;
        // Deduplicated: an entry already carrying the target keeps one copy of
        // it rather than ending up with the same tag twice, which is exactly
        // what a merge hits — the entries most likely to carry #handoff are the
        // ones that also carry #handoff-note.
        const updated = [...new Set(tags.map(t => {
          if (t === oldTag) {
            changed = true;
            return newTag;
          }
          return t;
        }))];
        if (!changed) continue;

        this.db.prepare('UPDATE entries SET tags = ? WHERE id = ?')
          .run(JSON.stringify(updated), row.id);

        const entry = getEntry(this.db, row.id)!;
        stageEntry(this.db, entry);
        count++;
      }
      return count;
    });

    return transaction();
  }
}
