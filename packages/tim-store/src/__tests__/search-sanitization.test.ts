// TIM Store — FTS5 query sanitization tests (Plan 1, Task 3)
//
// Strategy: each whitespace-separated token is emitted as an FTS5 quoted
// string ("token"). Operators (AND/OR/NOT/NEAR) and punctuation (`. / @
// + % # -`) become literal inside quotes. Real column filters
// (title/content/tags) survive as `column:"value"`.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { TimStore, sanitizeFtsQuery } from '../store.js';

let store: TimStore;

beforeEach(() => {
  store = new TimStore(':memory:');
});

afterEach(() => {
  store.close();
});

describe('sanitizeFtsQuery (quoting strategy)', () => {
  it('quotes plain tokens', () => {
    expect(sanitizeFtsQuery('hello world')).toBe('"hello" "world"');
  });

  it('handles dots, slashes, plus, at, percent without crashing FTS5', () => {
    expect(sanitizeFtsQuery('store.ts')).toBe('"store.ts"');
    expect(sanitizeFtsQuery('src/store.ts')).toBe('"src/store.ts"');
    expect(sanitizeFtsQuery('C++')).toBe('"C++"');
    expect(sanitizeFtsQuery('user@example.com')).toBe('"user@example.com"');
    expect(sanitizeFtsQuery('100%')).toBe('"100%"');
  });

  it('keeps real column filters, quotes the value', () => {
    expect(sanitizeFtsQuery('title:fix')).toBe('title:"fix"');
    expect(sanitizeFtsQuery('content:store.ts')).toBe('content:"store.ts"');
  });

  it('splits bogus column filters into two terms', () => {
    expect(sanitizeFtsQuery('kind:summary')).toBe('"kind" "summary"');
    expect(sanitizeFtsQuery('task:true')).toBe('"task" "true"');
  });

  it('promotes uppercase AND to FTS intersection; lowercase or stays literal', () => {
    expect(sanitizeFtsQuery('foo AND bar')).toBe('"foo" AND "bar"');
    expect(sanitizeFtsQuery('or')).toBe('"or"');
    expect(sanitizeFtsQuery('notes or tasks')).toBe('"notes" "or" "tasks"');
    expect(sanitizeFtsQuery('foo OR bar')).toBe('"foo" "OR" "bar"');
    expect(sanitizeFtsQuery('foo NOT bar')).toBe('"foo" "NOT" "bar"');
  });

  it('preserves double-quoted phrases as a single FTS term', () => {
    expect(sanitizeFtsQuery('"hello world"')).toBe('"hello world"');
    expect(sanitizeFtsQuery('say "hello world" now')).toBe('"say" "hello world" "now"');
  });

  it('or-terms mode keeps generated prompt OR recall', () => {
    expect(sanitizeFtsQuery('"fix" OR "sqlite" OR "wal"', 'or-terms'))
      .toBe('"fix" OR "sqlite" OR "wal"');
  });

  it('strips embedded double quotes', () => {
    expect(sanitizeFtsQuery('say "hello"')).toBe('"say" "hello"');
  });

  it('drops tokens with no alphanumeric content, returns empty for pure noise', () => {
    expect(sanitizeFtsQuery('--- *** ^^')).toBe('');
    expect(sanitizeFtsQuery('')).toBe('');
  });
});

describe('searchFts resilience (quoting strategy)', () => {
  beforeEach(async () => {
    await store.write('Task management notes\nA list of tasks for the project.', {
      tags: ['#task', '#note'],
    });
    await store.write('Programming patterns\nCommon patterns for async task execution.', {
      tags: ['#programming'],
    });
    await store.write('Summary doc\nThis entry discusses the kind of content we store.', {
      tags: ['#summary'],
    });
  });

  it('does not crash on FTS5 operator words in query', async () => {
    const results = await store.searchFts('foo AND bar', 10);
    expect(Array.isArray(results)).toBe(true);
  });

  it('does not crash on column-filter notation (task:true)', async () => {
    const results = await store.searchFts('task:true', 10);
    expect(Array.isArray(results)).toBe(true);
    const good = await store.searchFts('task notes', 10);
    expect(good.length).toBeGreaterThan(0);
    expect(good.map(r => r.title)).toContain('Task management notes');
  });

  it('does not crash on NEAR / OR / NOT operators', async () => {
    await expect(store.searchFts('foo NEAR bar', 10)).resolves.toBeDefined();
    await expect(store.searchFts('foo OR bar', 10)).resolves.toBeDefined();
    await expect(store.searchFts('foo NOT bar', 10)).resolves.toBeDefined();
  });

  it('does not crash on FTS5 column name in query (kind:summary)', async () => {
    const results = await store.searchFts('kind:summary', 10);
    expect(Array.isArray(results)).toBe(true);
  });

  it('does not crash on quoted / parenthesized / caret queries', async () => {
    await expect(store.searchFts('"hello"', 10)).resolves.toBeDefined();
    await expect(store.searchFts('(foo)', 10)).resolves.toBeDefined();
    await expect(store.searchFts('foo^bar', 10)).resolves.toBeDefined();
  });

  it('does not crash on everyday tokens with dots, slashes, @, %, +', async () => {
    // Regression: pre-fix these all threw "fts5: syntax error"
    await expect(store.searchFts('store.ts', 10)).resolves.toBeDefined();
    await expect(store.searchFts('src/store.ts', 10)).resolves.toBeDefined();
    await expect(store.searchFts('user@example.com', 10)).resolves.toBeDefined();
    await expect(store.searchFts('100%', 10)).resolves.toBeDefined();
    await expect(store.searchFts('C++', 10)).resolves.toBeDefined();
  });

  it('end-to-end: searching store.ts returns an entry that contains the literal', async () => {
    await store.write('A note about store.ts\nWe refactored the store implementation today.');
    const results = await store.searchFts('store.ts', 10);
    expect(results.length).toBeGreaterThan(0);
    expect(results.map(r => r.title)).toContain('A note about store.ts');
  });

  it('returns matching entries for a sanitized multi-token query', async () => {
    const results = await store.searchFts('task management', 10);
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].title).toBe('Task management notes');
  });

  it('uppercase AND intersects tokens in user queries', async () => {
    await store.write('Task management notes\nA list of tasks for the project.', {
      tags: ['#task', '#note'],
    });
    const results = await store.searchFts('task AND management', 10);
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].title).toBe('Task management notes');
  });

  it('AndNeedle AND bravo finds intersection (reviewer F3 repro)', async () => {
    await store.write('AndNeedle alpha bravo\nContent with both tokens.', {
      tags: ['#note'],
    });
    const results = await store.searchFts('AndNeedle AND bravo', 10);
    expect(results).toHaveLength(1);
    expect(results[0].title).toBe('AndNeedle alpha bravo');
  });

  it('returns empty array for pure-operator / empty input (not crash)', async () => {
    expect(await store.searchFts('', 10)).toEqual([]);
    // "AND OR NOT" no longer becomes empty — tokens are quoted literals.
    // Each token (AND, OR, NOT) survives as a quoted literal; if no doc
    // contains those words, result is empty.
    expect(await store.searchFts('   ', 10)).toEqual([]);
  });

  it('does not error on lone function words or trailing operators', async () => {
    await expect(store.searchFts('or', 10)).resolves.toBeDefined();
    await expect(store.searchFts('and', 10)).resolves.toBeDefined();
    await expect(store.searchFts('foo or', 10)).resolves.toBeDefined();
  });

  it('or-terms mode finds prompt recall hits without requiring every term', async () => {
    await store.write('German recall\nDie Wal-Größe für sqlite muss kleiner werden.', {
      tags: ['#note'],
    });
    const results = await store.searchFts(
      '"wal" OR "größe" OR "sqlite" OR "optimieren"',
      10,
      { ftsQueryMode: 'or-terms' },
    );
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].title).toBe('German recall');
  });
});

describe('searchFts includeKinds OR includeTypes', () => {
  it('keeps both allow-lists and applies them before LIMIT', async () => {
    for (const name of ['alpha', 'beta', 'gamma', 'delta']) {
      await store.write(`checkpoint rotation noise ${name}`, { tags: ['#note'] });
    }
    await store.write('checkpoint rotation shipped', {
      metadata: { kind: 'commit' },
      tags: ['#commit'],
    });
    await store.write('checkpoint rotation logged', {
      metadata: { type: 'log' },
      tags: ['#log'],
    });

    const hits = await store.searchFts('"checkpoint" OR "rotation"', 2, {
      ftsQueryMode: 'or-terms',
      includeKinds: ['commit'],
      includeTypes: ['log'],
    });

    expect(hits).toHaveLength(2);
    expect(hits.map(hit => hit.metadata.kind ?? hit.metadata.type).sort()).toEqual(['commit', 'log']);
  });
});
describe('ranked mode: any word may match, bm25 orders', () => {
  const ranked = (q: string) => sanitizeFtsQuery(q, 'ranked');
  let store: TimStore;
  beforeEach(() => { store = new TimStore(':memory:'); });
  afterEach(() => { store.close(); });

  it('makes words alternatives and drops stop words that stand beside real ones', () => {
    expect(ranked('why SQLite database choice')).toBe('"SQLite" OR "database" OR "choice"');
    expect(ranked('is the cache in CI')).toBe('"cache" OR "CI"');
    expect(ranked('wie war das')).toBe('"wie" OR "war" OR "das"');
  });

  it('takes uppercase AND / OR as operators, NOT and lowercase as words', () => {
    expect(ranked('SQLite OR postgres')).toBe('"SQLite" OR "postgres"');
    expect(ranked('SQLite AND cron cache')).toBe('"SQLite" AND "cron" OR "cache"');
    expect(ranked('check AND deploy')).toBe('"check" AND "deploy"');
    expect(ranked('foo NOT bar')).toBe('"foo" OR "bar"');
    expect(ranked('AND foo OR')).toBe('"foo"');
    expect(ranked('AND OR')).toBe('');
  });

  it('keeps phrases, prefixes and column terms', () => {
    expect(ranked('"cron jobs" cache')).toBe('"cron jobs" OR "cache"');
    expect(ranked('"open phrase')).toBe('"open phrase"');
    expect(ranked('corrupt* größ*, C++*')).toBe('"corrupt"* OR "größ"* OR "C++*"');
    expect(ranked('title:fix sqlite wal')).toBe('title:"fix" AND ("sqlite" OR "wal")');
    expect(ranked('title:"disk cache" Tags:perf*')).toBe('title:"disk cache" AND tags:"perf"*');
    expect(ranked('a1 AND title:fix AND b1')).toBe('title:"fix" AND ("a1" AND "b1")');
    expect(ranked('tags:bug AND check')).toBe('tags:"bug" AND ("check")');
    expect(ranked('title:fix OR tags:bug')).toBe('title:"fix" OR tags:"bug"');
    expect(ranked('kind:summary')).toBe('"kind" OR "summary"');
  });

  it('or-terms ranks a plain sentence instead of requiring every word', () => {
    expect(sanitizeFtsQuery('add a disk cache', 'or-terms')).toBe('"add" OR "disk" OR "cache"');
  });

  it('finds a note that lacks some words and puts the one matching more words first', async () => {
    for (let i = 0; i < 20; i++) await store.write(`Filler ${i}\nunrelated body ${i}`);
    await store.write('Cron schedule\nThe backup runs from cron.');
    await store.write('Rate cache corrupted by overlapping cron jobs\nA cache file broke when two cron jobs wrote.');
    await store.write('Use SQLite for the local store\nKeeps setup simple.');
    const titles = async (query: string) =>
      (await store.search({ query, ftsQueryMode: 'ranked' })).map(e => e.title);
    expect(await titles('disk cache for lookups used by cron jobs')).toEqual([
      'Rate cache corrupted by overlapping cron jobs', 'Cron schedule',
    ]);
    expect(await titles('corrupt*')).toEqual(['Rate cache corrupted by overlapping cron jobs']);
    expect(await titles('title:SQLite cron')).toEqual([]);
    expect(await titles('title:SQLite setup')).toEqual(['Use SQLite for the local store']);
    expect((await titles('SQLite OR postgres'))).toEqual(['Use SQLite for the local store']);
  });

  it('never raises an FTS5 syntax error', async () => {
    await store.write('größe fix\nNEAR the store.ts file', { tags: ['#bug'] });
    const parts = [
      'AND', 'OR', 'NOT', 'NEAR(', 'NEAR(a b, 2)', '"', '""', '"a b', '*', '**', 'fix*', '*fix', 'fix**,',
      'title:', 'title:*', 'title:"', 'title:"größe fix"', 'tags:#bug', 'content:store.ts*', 'kind:x', ':', '(', ')',
      '{title}', '-title:fix', '^fix', '+', '\\', '"a\\', "o'neil", 'größe', 'ß*', '→', '–*', '🚀', '\0', 'a\0b', '\ud800', ';', '%', '日本*',
    ];
    let seed = 7;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const queries = ['', ' ', ...parts, 'x AND '.repeat(300), 'w '.repeat(3000), Array.from({ length: 3000 }, (_, i) => `w${i}`).join(' ')];
    for (let i = 0; i < 4000; i++) {
      queries.push(Array.from({ length: 1 + next(6) }, () => parts[next(parts.length)]).join(next(4) ? ' ' : ''));
    }
    for (const query of queries) {
      for (const ftsQueryMode of ['ranked', 'or-terms', 'literal'] as const) {
        await expect(store.searchFts(query, 3, { ftsQueryMode }), `${ftsQueryMode}: ${JSON.stringify(query.slice(0, 80))}`)
          .resolves.toBeDefined();
      }
    }
  });

  it('the duplicate check still needs every word', async () => {
    await store.write('Rotate the API key\nbody');
    expect(await store.findSimilar('Rotate the API key weekly', { threshold: 0.1 })).toEqual([]);
    expect(await store.findSimilar('AND gate rotate', { threshold: 0.1 })).toEqual([]);
  });
});
