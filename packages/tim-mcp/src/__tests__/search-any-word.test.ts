import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { TimStore } from 'tim-store';
import { executeTimSearch } from '../tim-search-tool.js';
import { searchTaskBriefingExtras } from '../task-aware-selection.js';

// A natural sentence never repeats every word of the note it is about. Requiring all of
// them made tim_search and tim_load_project({query}) answer "nothing recorded".
describe('tool searches match any word', () => {
  const NOTE = 'Rate cache corrupted by overlapping cron jobs';
  let store: TimStore;

  beforeEach(async () => {
    store = new TimStore(':memory:');
    const project = await store.createProject('P0085', { content: 'any word' });
    for (let i = 0; i < 10; i++) await store.write(`Filler ${i}\nunrelated ${i}`, { parentId: project.id });
    await store.write(`${NOTE}\nUse SQLite if a cache returns.`, { parentId: project.id });
    const secret = await store.write('Cron cache password\nhunter2 corrupted', { parentId: project.id });
    await store.update(secret.id, { metadata: { secret: true } });
  });
  afterEach(() => store.close());

  const search = async (query: string) =>
    (await executeTimSearch(store, { query, root: 'P0085' })).results.map(e => e.title);

  it('tim_search: a sentence, OR and prefix* find the note, never the secret one', async () => {
    for (const query of [
      'Add a disk cache for the exchange rate lookup used by cron jobs',
      'SQLite OR postgres', 'corrupt*', 'Wiederherstellung kaputt corrupted broken', '"cron jobs"',
    ]) expect(await search(query), query).toEqual([NOTE]);
    expect(await search('title:SQLite cache')).toEqual([]);
  });

  it('tim_search: turns that repeat the words never push the entry off the page', async () => {
    const parent = (await store.searchFts('cron', 1, { project: 'P0085' }))[0]!.parentId!;
    for (let i = 0; i < 15; i++) {
      await store.write(`Cron cache corrupted? ${i}`, { parentId: parent, metadata: { kind: 'exchange', role: 'user' } });
    }
    const hits = await search('cache corrupted cron');
    expect(hits[0]).toBe(NOTE);
    expect(hits).toHaveLength(10);
    // A turn stays findable, also when entries could fill the page.
    expect(await search('unrelated corrupted')).toHaveLength(10);
    expect((await search('unrelated corrupted')).filter(t => t.startsWith('Cron cache'))).toHaveLength(2);
    expect((await searchTaskBriefingExtras(store, 'P0085', 'cache corrupted cron')).map(e => e.title)).toEqual([NOTE]);
  });

  it('tim_load_project({query}): a sentence gets task context, also in the older modes that allow it', async () => {
    const query = 'Add a disk cache for the exchange rate lookup used by cron jobs';
    const titles = async (mode?: 'literal' | 'or-terms') =>
      (await searchTaskBriefingExtras(store, 'P0085', query, mode)).map(e => e.title);
    expect(await titles()).toEqual([NOTE]);
    expect(await titles('or-terms')).toEqual([NOTE]);
    expect(await titles('literal')).toEqual([]);
  });
});
