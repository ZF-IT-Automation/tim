// TIM Store — Curation tool tests

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { TimStore } from '../store.js';
import { ensureInboxProject } from '../session-tree.js';

let store: TimStore;

beforeEach(() => {
  store = new TimStore(':memory:');
});

afterEach(() => {
  store.close();
});

describe('CurateManager', () => {
  describe('renameEntry', () => {
    it('should rename entry and update child parent_id references', async () => {
      await store.write('Parent', { id: 'OLD-ID' });
      const child = await store.write('Child', { parentId: 'OLD-ID' });
      await store.link('OLD-ID', child.id, 'relates');

      const renamed = store.curate().renameEntry('OLD-ID', 'NEW-ID');

      expect(renamed.id).toBe('NEW-ID');
      expect(await store.read('OLD-ID')).toBeNull();
      expect(await store.read('NEW-ID')).not.toBeNull();

      const readChild = await store.read(child.id);
      expect(readChild!.parentId).toBe('NEW-ID');

      const edges = await store.getEdges('NEW-ID', 'outgoing');
      expect(edges.some(e => e.targetId === child.id)).toBe(true);
    });

    it('should reject rename when newId already exists', async () => {
      await store.write('First', { id: 'EXISTING' });
      await store.write('Second', { id: 'TO-RENAME' });

      expect(() => store.curate().renameEntry('TO-RENAME', 'EXISTING'))
        .toThrow('Entry already exists: EXISTING');
    });

    it('should stage renamed entry for sync', async () => {
      await store.write('Staged', { id: 'STAGE-OLD' });
      store.curate().renameEntry('STAGE-OLD', 'STAGE-NEW');

      const staging = await store.getStaging();
      const keys = staging.map(s => s.key);
      expect(keys).toContain('STAGE-NEW');
    });

    it.each([
      ['its own missing parent', 'o'],
      ['a missing id above its parent', 'a'],
      ['a missing id further up', 'b'],
    ])('rejects a rename to %s and changes nothing', async (_name, id) => {
      await store.write('Orphan', { id: 'o', parentId: 'x' });
      await store.write('A', { id: 'a', parentId: 'o' });
      await store.write('B', { id: 'b', parentId: 'a' });
      const rows = () => store.getDb().prepare('SELECT * FROM entries ORDER BY id').all();
      const before = rows();
      const staged = (await store.getStaging()).length;

      expect(() => store.curate().renameEntry(id, 'x')).toThrow(/Cannot rename .* below x/);

      expect(rows()).toEqual(before);
      expect((await store.getStaging()).length).toBe(staged);
    });

    it('still adopts orphans that are not above the renamed entry', async () => {
      await store.write('Orphan', { id: 'o', parentId: 'x' });
      await store.write('A', { id: 'a' });

      expect(store.curate().renameEntry('a', 'x').parentId).toBeNull();
      expect((await store.read('o'))!.parentId).toBe('x');
    });
  });

  describe('moveEntry', () => {
    it('should move entry and cascade depth to descendants', async () => {
      const root = await store.write('Root');
      const branch = await store.write('Branch');
      const leaf = await store.write('Leaf', { parentId: branch.id });
      const grandchild = await store.write('Grand', { parentId: leaf.id });

      expect(branch.depth).toBe(1);
      expect(leaf.depth).toBe(2);
      expect(grandchild.depth).toBe(3);

      store.curate().moveEntry(branch.id, root.id);

      const moved = await store.read(branch.id);
      expect(moved!.parentId).toBe(root.id);
      expect(moved!.depth).toBe(2);

      const movedLeaf = await store.read(leaf.id);
      expect(movedLeaf!.depth).toBe(3);

      const movedGrand = await store.read(grandchild.id);
      expect(movedGrand!.depth).toBe(4);
    });

    it('materializes secret inside transaction when moved under secret parent', async () => {
      const deviceStore = new TimStore(':memory:', { deviceId: 'device-abc' });
      const secretParent = await deviceStore.write('Secret parent', {
        metadata: { secret: true },
      });
      const child = await deviceStore.write('Will inherit', { parentId: null });
      const grand = await deviceStore.write('Grandchild', { parentId: child.id });

      deviceStore.curate().moveEntry(child.id, secretParent.id);

      const db = deviceStore.getDb();
      for (const id of [child.id, grand.id]) {
        const row = db.prepare('SELECT metadata, lww_device FROM entries WHERE id = ?').get(id) as {
          metadata: string;
          lww_device: string;
        };
        expect(JSON.parse(row.metadata).secret).toBe(true);
        expect(row.lww_device).toBe('device-abc');
      }

      const staging = db.prepare('SELECT lww_device FROM staging WHERE key = ?').get(child.id) as {
        lww_device: string;
      };
      expect(staging.lww_device).toBe('device-abc');
      deviceStore.close();
    });

    describe('parent cycles', () => {
      const tree = () => store.getDb()
        .prepare('SELECT id, parent_id, depth, metadata, updated_at FROM entries ORDER BY id').all();
      const setParent = (id: string, parentId: string) => store.getDb()
        .prepare('UPDATE entries SET parent_id = ? WHERE id = ?').run(parentId, id);

      it.each([
        ['itself', 'a', /own parent/],
        ['its child', 'b', /descendant/],
        ['a deep descendant', 'd', /descendant/],
      ])('rejects a move under %s and changes nothing', async (_name, target, message) => {
        await store.write('A', { id: 'a' });
        await store.write('B', { id: 'b', parentId: 'a' });
        await store.write('C', { id: 'c', parentId: 'b' });
        await store.write('D', { id: 'd', parentId: 'c' });
        const before = tree();
        const staged = (await store.getStaging()).length;

        expect(() => store.curate().moveEntry('a', target, 0)).toThrow(message);

        expect(tree()).toEqual(before);
        expect((await store.getStaging()).length).toBe(staged);
      });

      it('sees a descendant through a tombstoned entry', async () => {
        await store.write('A', { id: 'a' });
        await store.write('B', { id: 'b', parentId: 'a' });
        await store.write('C', { id: 'c', parentId: 'b' });
        await store.delete('b', true);

        expect(() => store.curate().moveEntry('a', 'c')).toThrow(/descendant/);
      });

      it('still moves a descendant up and between branches', async () => {
        await store.write('A', { id: 'a' });
        await store.write('B', { id: 'b', parentId: 'a' });
        await store.write('C', { id: 'c', parentId: 'b' });
        await store.write('X', { id: 'x', parentId: 'a' });

        expect(store.curate().moveEntry('c', 'a').parentId).toBe('a');
        expect(store.curate().moveEntry('b', 'x').depth).toBe(3);
        expect(store.curate().moveEntry('b', null).depth).toBe(1);
      });

      it.each([
        ['root', null, 1],
        ['a healthy parent', 'p', 2],
      ])('moves an entry out of an existing cycle to %s', async (_name, target, depth) => {
        await store.write('P', { id: 'p' });
        await store.write('A', { id: 'a' });
        await store.write('B', { id: 'b', parentId: 'a' });
        await store.write('C', { id: 'c', parentId: 'b' });
        setParent('a', 'c');

        const moved = store.curate().moveEntry('a', target);

        expect(moved.parentId).toBe(target);
        expect(moved.depth).toBe(depth);
        expect((await store.read('b'))!.depth).toBe(depth + 1);
        expect((await store.read('c'))!.depth).toBe(depth + 2);
      });

      it('repairs an entry that is its own parent', async () => {
        await store.write('A', { id: 'a' });
        setParent('a', 'a');

        expect(store.curate().moveEntry('a', null).parentId).toBeNull();
      });

      it('returns when the new parent sits in a cycle without the moved entry', async () => {
        await store.write('A', { id: 'a' });
        await store.write('B', { id: 'b', parentId: 'a' });
        await store.write('X', { id: 'x' });
        setParent('a', 'b');

        expect(store.curate().moveEntry('x', 'b').parentId).toBe('b');
        expect(() => store.curate().moveEntry('a', 'x')).toThrow(/descendant/);
        expect(store.curate().moveEntry('a', null).parentId).toBeNull();
      });

      it('rejects a write whose explicit id is an ancestor of its parent', async () => {
        await expect(store.write('Self', { id: 's', parentId: 's' })).rejects.toThrow(/own parent/);
        await store.write('Orphan', { id: 'o', parentId: 's' });
        await expect(store.write('Self', { id: 's', parentId: 'o' })).rejects.toThrow(/descendant/);
        expect(await store.read('s')).toBeNull();
      });

      it('does not promote the Tasks section under itself', async () => {
        const project = await store.createProject('P0001');
        const tasks = await store.write('Tasks', {
          id: 'tasks', parentId: project.id, metadata: { idea: { status: 'raw' } },
        });

        await expect(store.update(tasks.id, { metadata: { idea: { status: 'planned' } } }))
          .rejects.toThrow(/own parent/);
        expect((await store.read(tasks.id))!.parentId).toBe(project.id);
      });

      it('finds no project above an entry in a cycle instead of searching forever', async () => {
        await store.write('A', { id: 'a', metadata: { idea: { status: 'raw' } } });
        await store.write('B', { id: 'b', parentId: 'a' });
        setParent('a', 'b');

        await expect(store.update('a', { metadata: { idea: { status: 'planned' } } }))
          .rejects.toThrow(/no project ancestor/);
      });

      it('merges a duplicate that is an ancestor of the kept entry without a cycle', async () => {
        await store.write('Duplicate', { id: 'dup' });
        await store.write('Between', { id: 'mid', parentId: 'dup' });
        await store.write('Kept', { id: 'kept', parentId: 'mid' });

        store.runExclusive(() => store.mergeSystemRepairEntrySync('dup', 'kept'));

        expect((await store.read('kept'))!.parentId).toBeNull();
        expect((await store.read('mid'))!.parentId).toBe('kept');
      });

      it('merges two entries that already form a cycle by moving the kept one to root', async () => {
        await store.write('Duplicate', { id: 'dup' });
        await store.write('Kept', { id: 'kept', parentId: 'dup' });
        setParent('dup', 'kept');

        store.runExclusive(() => store.mergeSystemRepairEntrySync('dup', 'kept'));

        expect((await store.read('kept'))!.parentId).toBeNull();
      });

      it.each([
        ['under the missing P0000', 'P0000'],
        ['below an orphan of the missing P0000', 'o'],
      ])('moves an Inbox found %s to root instead of below itself', async (_name, parentId) => {
        await store.write('Orphan', { id: 'o', parentId: 'P0000' });
        await store.write('Inbox', { id: 'd', parentId, metadata: { kind: 'project', label: 'P0000' } });

        const inbox = await ensureInboxProject(store);

        expect(inbox).toMatchObject({ id: 'P0000', parentId: null, depth: 1 });
        expect((await store.read('o'))!.parentId).toBe('P0000');
        const staged = (await store.getStaging()).filter(row => row.key === 'P0000').at(-1)!;
        expect(JSON.parse(staged.payload as string).parent_id).toBeNull();
      });
    });
  });

  describe('updateMany', () => {
    it('should batch-update irrelevant and favorite flags', async () => {
      const a = await store.write('A');
      const b = await store.write('B');

      const updated = store.curate().updateMany([a.id, b.id], {
        irrelevant: true,
        favorite: true,
      });

      expect(updated).toHaveLength(2);
      expect(updated.every(e => e.irrelevant && e.favorite)).toBe(true);

      const readA = await store.read(a.id, { showIrrelevant: true });
      expect(readA!.favorite).toBe(true);
    });
  });

  describe('tagAdd', () => {
    it('should add tags without duplicates', async () => {
      const entry = await store.write('Tagged', { tags: ['#existing'] });
      const updated = store.curate().tagAdd(entry.id, ['#new', '#existing']);

      expect(updated.tags).toEqual(['#existing', '#new']);
    });
  });

  describe('tagRemove', () => {
    it('should remove specified tags', async () => {
      const entry = await store.write('Tagged', { tags: ['#keep', '#drop'] });
      const updated = store.curate().tagRemove(entry.id, ['#drop']);

      expect(updated.tags).toEqual(['#keep']);
    });
  });

  describe('tagRename', () => {
    it('should rename tag across all entries', async () => {
      await store.write('One', { tags: ['#old'] });
      await store.write('Two', { tags: ['#old', '#other'] });

      const count = store.curate().tagRename('#old', '#new');
      expect(count).toBe(2);

      const stats = await store.stats();
      const tagNames = stats.topTags.map(t => t.tag);
      expect(tagNames).toContain('#new');
      expect(tagNames).not.toContain('#old');
    });

    it('should not corrupt tags that merely contain the old tag as substring', async () => {
      const entry = await store.write('SQLite entry', { tags: ['#sqlite', '#sql'] });

      store.curate().tagRename('#sql', '#nosql');

      const read = await store.read(entry.id);
      expect(read!.tags).toContain('#sqlite');
      expect(read!.tags).toContain('#nosql');
      expect(read!.tags).not.toContain('#sql');
    });

    // Merging a tag family is the case this exists for, and the entries most
    // likely to carry the old name are the ones already carrying the new one.
    it('leaves one copy when the target tag is already on the entry', async () => {
      const entry = await store.write('Both names', { tags: ['#handoff', '#handoff-note', '#keep'] });

      store.curate().tagRename('#handoff', '#handoff-note');

      const read = await store.read(entry.id);
      expect(read!.tags).toEqual(['#handoff-note', '#keep']);
    });

    describe('scoped to a project', () => {
      // The same word means different things in different projects — measured
      // on the live database, #handoff meant the worker handoff in one project
      // and TIM's handoff note in another. Without a scope, merging it in one
      // place silently rewrites the others.
      it('renames inside the named project and leaves the rest alone', async () => {
        await store.createProject('P0101', { content: 'mine' });
        await store.createProject('P0102', { content: 'theirs' });
        const mineRoot = (await store.read('P0101'))!;
        const theirsRoot = (await store.read('P0102'))!;
        const mine = await store.write('in scope', { parentId: mineRoot.id, tags: ['#handoff'] });
        const theirs = await store.write('out of scope', { parentId: theirsRoot.id, tags: ['#handoff'] });

        const count = store.curate().tagRename('#handoff', '#handoff-note', { rootId: mineRoot.id });

        expect(count).toBe(1);
        expect((await store.read(mine.id))!.tags).toEqual(['#handoff-note']);
        expect((await store.read(theirs.id))!.tags).toEqual(['#handoff']);
      });

      it('reaches entries nested well below the project root', async () => {
        await store.createProject('P0103', { content: 'deep' });
        const root = (await store.read('P0103'))!;
        const section = await store.write('Log', { parentId: root.id });
        const child = await store.write('Batch 1', { parentId: section.id, tags: ['#old'] });

        expect(store.curate().tagRename('#old', '#new', { rootId: root.id })).toBe(1);
        expect((await store.read(child.id))!.tags).toEqual(['#new']);
      });
    });
  });
});
