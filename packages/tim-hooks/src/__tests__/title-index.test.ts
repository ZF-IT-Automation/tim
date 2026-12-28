import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { SessionManager, TimStore } from 'tim-store';
import { buildLoadDirective, buildSessionDirective } from '../marker.js';
import { collectDirectiveBriefing } from '../session-briefing.js';
import { START_TEXT_MAX_BYTES, collectTitleIndex, renderTitleIndex } from '../title-index.js';

const LABEL = 'P0063';

describe('title index of the start text', () => {
  let root: string;
  let store: TimStore;
  let sections: Record<string, string>;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-title-index-'));
    store = new TimStore(path.join(root, 'tim.db'));
    sections = {};
    const project = await store.createProject(LABEL, { content: 'Index test project' });
    for (const title of ['Rules', 'Decisions', 'Usage', 'Learnings', 'Bugs', 'Tasks', 'Log']) {
      sections[title] = (await store.write(title, { parentId: project.id, metadata: { kind: 'section' } })).id;
    }
  });

  afterEach(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  async function add(section: string, title: string, metadata: Record<string, unknown> = {}, updatedAt?: string) {
    const entry = await store.write('body', { title, parentId: sections[section] ?? section, metadata });
    if (updatedAt) store.getDb().prepare('UPDATE entries SET updated_at = ? WHERE id = ?').run(updatedAt, entry.id);
    return entry;
  }

  /** Rows straight into the table: thousands of store.write calls would dominate the test. */
  function bulk(section: string, count: number, title: (n: number) => string) {
    const db = store.getDb();
    const insert = db.prepare(`INSERT INTO entries (id, parent_id, title, content, created_at, accessed_at, updated_at, metadata)
      VALUES (?, ?, ?, 'body', @at, @at, @at, '{"type":"note"}')`);
    db.transaction(() => {
      for (let n = 0; n < count; n++) {
        insert.run(randomUUID(), sections[section], title(n), { at: new Date(1.7e12 + n * 1000).toISOString() });
      }
    })();
  }

  const names = () => Object.fromEntries(collectTitleIndex(store, LABEL).map(g => [g.name, g.titles]));
  const start = async (needsBinding = false) => buildLoadDirective(
    LABEL, '/repo', undefined, await collectDirectiveBriefing(store, LABEL, 1024, false), needsBinding,
  );

  it('groups titles by section, newest first, subsections included', async () => {
    await add('Rules', 'Old rule', {}, '2026-01-01T00:00:00.000Z');
    const agentRules = await add('Rules', 'Agent Rules', { kind: 'section' });
    await add(agentRules.id, 'New rule', {}, '2026-02-01T00:00:00.000Z');
    await add('Decisions', 'Use SQLite');
    await add('Usage', 'How to deploy', {}, '2026-01-01T00:00:00.000Z');
    await add('Learnings', 'Cache was stale', {}, '2026-02-01T00:00:00.000Z');
    await add('Bugs', 'Login fails', { bug: { status: 'open' } });
    await add('Log', 'Log line');
    expect(collectTitleIndex(store, LABEL)).toEqual([
      { name: 'Rules', titles: ['New rule', 'Old rule'] },
      { name: 'Decisions', titles: ['Use SQLite'] },
      { name: 'Facts and learnings', titles: ['Cache was stale', 'How to deploy'] },
      { name: 'Open bugs', titles: ['Login fails'] },
    ]);
  });

  it('leaves out what tim_search hides, closed bugs, placeholders and session records', async () => {
    await add('Decisions', 'Kept');
    await add('Decisions', 'Secret decision', { secret: true });
    const secretSection = await add('Decisions', 'Vault', { kind: 'section', secret: true });
    await add(secretSection.id, 'Below a secret section');
    await store.update((await add('Decisions', 'Irrelevant')).id, { irrelevant: true });
    await store.delete((await add('Decisions', 'Deleted')).id);
    const old = await add('Decisions', 'Superseded');
    const successor = await add('Decisions', 'Successor');
    await store.link(successor.id, old.id, 'supersedes', 1, { effectiveAt: new Date().toISOString() });
    await add('Decisions', 'Expired', { temporal: { validUntil: '2020-01-01T00:00:00.000Z' } });
    await add('Decisions', 'Suppressed Noise');
    await store.suppress('suppressed noise', 'test');
    await add('Bugs', 'Fixed bug', { bug: { status: 'fixed', commit: 'abc1234' } });
    const sessions = new SessionManager(store);
    await sessions.startProjectSession({ sessionId: 's-1', projectId: LABEL, agentName: 't', cwd: root, harness: 't' });
    await sessions.logExchange('s-1', [{ role: 'user', content: 'asked' }, { role: 'agent', content: 'answered' }]);
    expect(names()).toEqual({ Decisions: expect.arrayContaining(['Kept', 'Successor']) });
    expect(names().Decisions).toHaveLength(2);
  });

  it('carries the global rules, but not for a project without entries of its own', async () => {
    const inbox = await store.createProject('P0000', { content: 'Inbox' });
    const rules = await store.write('Rules', { parentId: inbox.id, metadata: { kind: 'section' } });
    await add(rules.id, 'Answer in German');
    expect(collectTitleIndex(store, LABEL)).toEqual([]);
    await add('Decisions', 'Use SQLite');
    expect(names()).toEqual({ 'Global rules': ['Answer in German'], Decisions: ['Use SQLite'] });
  });

  it('leaves out entries retired by a "[superseded ...]" title, which are not binding', async () => {
    const inbox = await store.createProject('P0000', { content: 'Inbox' });
    const globalRules = await store.write('Rules', { parentId: inbox.id, metadata: { kind: 'section' } });
    await add(globalRules.id, '[superseded by x] Always answer in English');
    await add('Rules', '[superseded 2026-11-02] Always deploy on Friday');
    await add('Decisions', '[Superseded by the ledger] Prices are floats');
    const retired = await add('Rules', '[superseded] Old team', { kind: 'section' });
    await add(retired.id, 'Below a retired section');
    expect(collectTitleIndex(store, LABEL)).toEqual([]);

    await add(globalRules.id, 'Answer in German');
    await add('Rules', 'Never deploy on Friday');
    // Only a leading marker retires an entry.
    await add('Rules', 'Mark old rules with [superseded by ...]');
    expect(names()).toEqual({
      Rules: expect.arrayContaining(['Never deploy on Friday', 'Mark old rules with [superseded by ...]']),
      'Global rules': ['Answer in German'],
    });
    const text = await start();
    expect(text).toContain('\nRules (2):\n');
    expect(text).toContain('\nGlobal rules (1, in project P0000: search without root):\n');
    expect(text).not.toContain('[superseded 2026');
  });

  it('states the project, then the index, then offers tim_load_project without an order', async () => {
    await add('Decisions', 'Use SQLite');
    await add('Tasks', 'Ship it', { task: { status: 'todo' } });
    const text = await start();
    const at = ['bound to TIM project P0063', 'tim_search', 'Decisions (1):\n- Use SQLite', 'Ship it',
      'Call tim_load_project(label="P0063") when'].map(part => text.indexOf(part));
    expect(at.every(i => i >= 0)).toBe(true);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(text).not.toContain('ACTION');
    // A session no hook records still needs the call.
    expect(await start(true)).toContain('ACTION: call tim_load_project(label="P0063") once to bind');
    expect(buildSessionDirective(LABEL, '/repo', undefined, await collectDirectiveBriefing(store, LABEL, 1024, false)))
      .not.toContain('ACTION');
  });

  it('an empty project keeps the plain directive', async () => {
    expect(await start()).toBe(buildLoadDirective(LABEL, '/repo'));
  });

  it('stays below the host limit with 2,000 entries, every group present, cuts counted', async () => {
    bulk('Rules', 500, n => `Rule ${n} — größere Änderungen nur mit Prüfung ${'x'.repeat(n % 200)}`);
    bulk('Decisions', 900, n => `Decision ${n} about the storage layer`);
    bulk('Usage', 598, n => `Fact ${n}`);
    bulk('Bugs', 2, n => `Bug ${n}`);
    for (let n = 0; n < 20; n++) await add('Tasks', `Task ${n} ${'t'.repeat(120)}`, { task: { status: 'todo' } });
    const text = await start();
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(START_TEXT_MAX_BYTES);
    expect(Buffer.byteLength(text)).toBeGreaterThan(START_TEXT_MAX_BYTES - 400);
    for (const [heading, total] of [['Rules', 500], ['Decisions', 900], ['Facts and learnings', 598], ['Open bugs', 2]] as const) {
      const group = text.split(`\n${heading} (${total}):\n`)[1]!.split('\n\n')[0]!.split('\n');
      const shown = group.filter(l => l.startsWith('- ')).length;
      const more = Number(/^\+(\d+) more$/.exec(group.at(-1)!)?.[1] ?? 0);
      expect(shown).toBeGreaterThan(0);
      expect(shown + more).toBe(total);
    }
    expect(text).toContain('- Fact 597\n');
    expect(text).toContain('- Bug 0');
    expect(text).toContain('tim_load_project(label="P0063")');
  });

  it('keeps the limit when the other blocks alone are too long, and says what was left out', () => {
    const text = buildLoadDirective(LABEL, '/repo', undefined, {
      titleIndex: [{ name: 'Decisions', titles: ['Use SQLite'] }],
      relatedProjectLines: Array.from({ length: 200 }, (_, n) => `P${n} — neighbour ${'d'.repeat(100)}`),
    }, false);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(START_TEXT_MAX_BYTES);
    expect(text).toContain('- Use SQLite');
    expect(text).toMatch(/\(\+\d+ lines left out here/);
  });

  it('cuts a long title with an ellipsis and shows a title at most once per entry', () => {
    const [, , , , line] = renderTitleIndex([{ name: 'Rules', titles: ['w'.repeat(500)] }], 5000);
    expect(line).toMatch(/^- w+…$/);
    expect(line!.length).toBeLessThanOrEqual(142);
  });

  it('is fast for 20,000 entries', () => {
    bulk('Decisions', 10_000, n => `Decision ${n}`);
    bulk('Log', 10_000, n => `Log ${n}`);
    collectTitleIndex(store, LABEL);
    const began = performance.now();
    renderTitleIndex(collectTitleIndex(store, LABEL), 9000);
    const ms = performance.now() - began;
    if (process.env.TIM_PRINT_TIMING) console.log(`title index: ${ms.toFixed(1)} ms`);
    // The target is 30 ms; the bound leaves room for a loaded CI machine.
    expect(ms).toBeLessThan(200);
  });
});
