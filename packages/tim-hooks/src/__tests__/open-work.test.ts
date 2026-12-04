import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { TimStore } from 'tim-store';
import { formatOpenWorkLines } from '../session-briefing.js';

describe('formatOpenWorkLines stale handling', () => {
  let root: string;
  let store: TimStore;
  let sessionId: string;
  let workDays = 0;
  const staleIds: string[] = [];

  const setTouch = (id: string, iso: string) => store.getDb()
    .prepare("UPDATE entries SET created_at = ?, updated_at = ?, metadata = json_set(metadata, '$.touched_at', ?) WHERE id = ?")
    .run(iso, iso, iso, id);

  /** Log one exchange on a new project work day (day N of February). */
  const addWorkDay = async () => {
    workDays += 1;
    const ex = await store.write(`turn ${workDays}`, { parentId: sessionId, metadata: { kind: 'exchange' } });
    store.getDb().prepare('UPDATE entries SET created_at = ? WHERE id = ?')
      .run(`2026-02-${String(workDays).padStart(2, '0')}T10:00:00.000Z`, ex.id);
  };

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-open-work-'));
    store = new TimStore(path.join(root, 'tim.db'));
    workDays = 0;
    staleIds.length = 0;
    const project = await store.createProject('P0099', { content: 'test' });
    const section = await store.write('Tasks', { parentId: project.id, metadata: { kind: 'section', order: 12 } });
    for (let i = 0; i < 5; i++) {
      const task = await store.write(`Stale task ${i}`, {
        parentId: section.id,
        metadata: { task: { status: 'todo', priority: 'medium' } },
      });
      // Stale task 0 is the oldest.
      setTouch(task.id, `2026-01-0${i + 1}T00:00:00.000Z`);
      staleIds.push(task.id);
    }
    await store.write('Fresh task', { parentId: section.id, metadata: { task: { status: 'todo', priority: 'high' } } });
    const sessionsRoot = await store.write('Sessions', { parentId: project.id, metadata: { kind: 'sessions-root' } });
    sessionId = (await store.write('s', { parentId: sessionsRoot.id, metadata: { kind: 'session' } })).id;
    for (let d = 0; d < 7; d++) await addWorkDay();
  });

  afterEach(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('collapses a stale backlog into one counted line with the bulk triage path', async () => {
    const lines = await formatOpenWorkLines(store, 'P0099', 12, 4000);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('Fresh task');
    expect(lines[1]).toMatch(/^5 stale open tasks \(untouched since 2026-01-01\), not listed\. Bulk triage with the user: /);
    expect(lines[1]).toContain('tim_show({what:"tasks", root:"P0099", with:"stale,looks-done", limit:100})');
    expect(lines[1]).toContain('tim_verify({id:[…]})');
    expect(lines.join('\n')).not.toContain('Stale task');
  });

  it('lists up to three stale tasks oldest first under the triage line', async () => {
    await store.touchVerified([staleIds[3]!, staleIds[4]!]);
    const lines = await formatOpenWorkLines(store, 'P0099', 12, 4000);
    // Verified tasks are fresh again and list with the fresh ones.
    expect(lines.slice(0, 3).map(l => l.replace(/ · \S+$/, ''))).toEqual([
      '- [todo, P1] Fresh task', '- [todo, P2] Stale task 3', '- [todo, P2] Stale task 4',
    ]);
    expect(lines[3]).toMatch(/^Stale = /);
    expect(lines.slice(4).map(l => l.replace(/ · stale since.*/, ''))).toEqual([
      '- [todo, P2] Stale task 0', '- [todo, P2] Stale task 1', '- [todo, P2] Stale task 2',
    ]);
  });

  it('the session-start block with a big backlog is shorter than the old rotating preview', async () => {
    const tasksSection = (await store.read(staleIds[0]))!.parentId!;
    for (let n = 0; n < 36; n++) {
      const extra = await store.write(`Old idea ${n} that nobody touched for weeks`, {
        parentId: tasksSection, metadata: { task: { status: 'todo', priority: 'low' } },
      });
      setTouch(extra.id, '2026-01-01T00:00:00.000Z');
    }
    const text = (await formatOpenWorkLines(store, 'P0099', 12, 4000)).join('\n');
    expect(text).toContain('41 stale open tasks');
    // Old block for 41 stale: triage line + 2 previews + "+ 39 stale open tasks …" ≈ 750 chars.
    expect(text.length).toBeLessThan(500);
  });

  it('a reorder is not a touch: the task stays stale', async () => {
    await store.setTaskOrder(staleIds[0]);
    const lines = await formatOpenWorkLines(store, 'P0099', 12, 4000);
    expect(lines.some(l => l.startsWith('5 stale open tasks'))).toBe(true);
    expect(lines.join('\n')).not.toMatch(/- \[todo, medium\] Stale task 0$/m);
  });

  it('a log record pointing at a task, or a child under it, keeps the task fresh', async () => {
    const log = await store.write('Worker log: progress on task 0', { metadata: { task: staleIds[0] } });
    store.getDb().prepare('UPDATE entries SET created_at = ? WHERE id = ?').run('2026-02-07T12:00:00.000Z', log.id);
    const child = await store.write('Subtask note', { parentId: staleIds[1] });
    store.getDb().prepare('UPDATE entries SET created_at = ? WHERE id = ?').run('2026-02-07T12:00:00.000Z', child.id);
    const lines = await formatOpenWorkLines(store, 'P0099', 12, 4000);
    expect(lines).toContain(`- [todo, P2] Stale task 0 · ${staleIds[0]}`);
    expect(lines).toContain(`- [todo, P2] Stale task 1 · ${staleIds[1]}`);
    expect(lines.filter(l => / · stale since /.test(l)).length).toBeGreaterThan(0);
    expect(lines.join('\n')).not.toMatch(/Stale task [01] · stale since/);
  });

  it('a planted future clock does not keep a stale task fresh', async () => {
    store.getDb().prepare("UPDATE entries SET metadata = json_set(metadata, '$.verified_at', '2099-01-01T00:00:00.000Z') WHERE id = ?").run(staleIds[0]);
    const future = await store.write('Skewed log', { metadata: { task: staleIds[1] } });
    store.getDb().prepare('UPDATE entries SET created_at = ? WHERE id = ?').run('2099-01-01T00:00:00.000Z', future.id);
    const lines = await formatOpenWorkLines(store, 'P0099', 12, 4000);
    const fresh = lines.filter(l => l.startsWith('- [') && !l.includes(' · stale since '));
    expect(fresh.map(l => l.replace(/ · \S+$/, ''))).toEqual(['- [todo, P1] Fresh task']);
  });

  it('keeps stale work visible when the budget is tight', async () => {
    const lines = await formatOpenWorkLines(store, 'P0099', 12, 700);
    expect(lines.join('\n')).toMatch(/5 stale open tasks/);
  });

  it('counts fresh tasks that do not fit instead of dropping them', async () => {
    const lines = await formatOpenWorkLines(store, 'P0099', 0, 4000);
    expect(lines[0]).toBe('+ 1 more open task — tim_show({what:"tasks", root:"P0099"})');
  });
});

describe('formatOpenWorkLines retention series', () => {
  let root: string;
  let store: TimStore;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-open-work-series-'));
    store = new TimStore(path.join(root, 'tim.db'));
    const project = await store.createProject('P0098', { content: 'test' });
    const section = await store.write('Tasks', { parentId: project.id, metadata: { kind: 'section', order: 12 } });
    for (let day = 1; day <= 3; day++) {
      const report = await store.write(`Alert day ${day}`, {
        parentId: section.id,
        metadata: { series: 'cache-alert', task: { status: 'todo', priority: 'high' } },
      });
      store.getDb().prepare('UPDATE entries SET created_at = ? WHERE id = ?')
        .run(`2026-03-0${day}T00:00:00.000Z`, report.id);
    }
    await store.write('Unrelated task', { parentId: section.id, metadata: { task: { status: 'todo' } } });
  });

  afterEach(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('shows only the newest member of a series, and leaves other tasks alone', async () => {
    const lines = await formatOpenWorkLines(store, 'P0098', 12, 4000);
    expect(lines.filter(l => l.includes('Alert day'))).toEqual([expect.stringContaining('Alert day 3')]);
    expect(lines.some(l => l.includes('Unrelated task'))).toBe(true);
  });
});
