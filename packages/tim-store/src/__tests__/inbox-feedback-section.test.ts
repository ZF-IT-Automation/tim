import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TimStore, ensureInboxProject } from '../index.js';

describe('Inbox Feedback section', () => {
  let store: TimStore;

  beforeEach(() => {
    store = new TimStore(':memory:');
  });

  afterEach(() => {
    store.close();
  });

  const feedback = () => store.resolveSectionByTitle('P0000', 'Feedback');

  it('exists after the Inbox is created on a fresh database', async () => {
    await ensureInboxProject(store);

    const section = await feedback();
    expect(section).toMatchObject({ status: 'found', project: 'P0000', title: 'Feedback' });
    const entry = await store.read((section as { id: string }).id);
    expect(entry).toMatchObject({ parentId: 'P0000', metadata: { kind: 'section', label: 'Feedback' } });
  });

  it('is added to an Inbox that already exists, once', async () => {
    await store.write('Inbox', {
      id: 'P0000',
      metadata: { kind: 'project', label: 'P0000', is_system: true, render_depth: 1 },
      tags: ['#project', '#inbox', '#system'],
    });
    const note = await store.write('Loose note', { parentId: 'P0000' });
    expect((await feedback()).status).toBe('not_found');
    const before = (await store.getStaging()).length;

    await ensureInboxProject(store);
    await ensureInboxProject(store);

    expect((await feedback()).status).toBe('found');
    // One write for the section; the valid Inbox and the second call stage nothing.
    expect(await store.getStaging()).toHaveLength(before + 1);
    expect((await store.getChildren('P0000')).map(child => child.title).sort()).toEqual(['Feedback', note.title]);
  });

  it('leaves a hand-made Feedback section alone instead of adding a twin', async () => {
    await ensureInboxProject(store);
    const made = await feedback() as { id: string };
    await store.delete(made.id, true);
    const own = await store.write('Feedback', { parentId: 'P0000', metadata: { kind: 'section' } });

    await ensureInboxProject(store);

    expect(await feedback()).toMatchObject({ status: 'found', id: own.id });
  });

  it.each([
    ['tombstoned', (id: string) => store.delete(id, true)],
    ['marked irrelevant', (id: string) => store.delete(id)],
    ['renamed', (id: string) => store.update(id, { title: 'Old feedback' })],
  ])('brings the section back under the same id after it was %s', async (_name, remove) => {
    await ensureInboxProject(store);
    const { id } = await feedback() as { id: string };
    await store.write('Draft\nKept report.', { parentId: id });
    await remove(id);
    expect((await feedback()).status).toBe('not_found');

    await ensureInboxProject(store);

    expect(await feedback()).toMatchObject({ status: 'found', id });
    expect((await store.getChildren(id)).map(child => child.title)).toEqual(['Draft']);
  });

  it('leaves a section that was moved out of the Inbox where the user put it', async () => {
    await ensureInboxProject(store);
    const { id } = await feedback() as { id: string };
    const other = await store.createProject('P0001');
    store.curate().moveEntry(id, other.id);
    await store.update(id, { title: 'My notes' });
    const before = (await store.getStaging()).length;

    await ensureInboxProject(store);

    expect(await store.read(id)).toMatchObject({ parentId: other.id, title: 'My notes' });
    expect(await store.getStaging()).toHaveLength(before);
  });

  it('creates the section on a device that only received its deletion', async () => {
    const peer = new TimStore(':memory:', { deviceId: 'peer' });
    try {
      await ensureInboxProject(peer);
      await peer.delete('P0000-feedback', true);
      // Unpushed records collapse per key: the peer sends the delete without the row.
      const deletion = (await peer.getStaging()).filter(record => record.key === 'P0000-feedback');
      expect(deletion.map(record => record.operation)).toEqual(['delete']);

      // Applied where the row never existed, the delete leaves a bare tombstone without a parent.
      await store.applyStaging(deletion);
      await ensureInboxProject(store);

      expect(await feedback()).toMatchObject({ status: 'found', id: 'P0000-feedback' });
      expect(await store.read('P0000-feedback')).toMatchObject({
        parentId: 'P0000',
        depth: 2,
        title: 'Feedback',
        metadata: { kind: 'section', label: 'Feedback' },
      });
    } finally {
      peer.close();
    }
  });

  it('uses one id on every device, so synced replicas share one section', async () => {
    const replica = new TimStore(':memory:', { deviceId: 'replica' });
    try {
      await ensureInboxProject(store);
      await ensureInboxProject(replica);
      await replica.applyStaging(await store.getStaging());

      expect(await replica.resolveSectionByTitle('P0000', 'Feedback')).toMatchObject({
        status: 'found',
        id: (await feedback() as { id: string }).id,
      });
    } finally {
      replica.close();
    }
  });
});
