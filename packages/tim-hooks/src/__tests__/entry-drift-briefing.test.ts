import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { TimStore, setProjectInterfaces } from 'tim-store';
import { collectDirectiveBriefing } from '../session-briefing.js';
import { clearEntryDriftCache, interfacesDrift } from '../entry-drift.js';

/** A project whose repo got 12 commits over the last 6 days, after its Interfaces and an in_progress task. */
describe('session start shows drift of state entries', () => {
  let root: string;
  let repo: string;
  let store: TimStore;
  let interfacesId: string;
  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();

  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-drift-briefing-'));
    repo = path.join(root, 'repo');
    fs.mkdirSync(repo);
    const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@t');
    git('config', 'user.name', 't');
    for (let n = 12; n >= 1; n--) {
      const date = new Date(Date.now() - n * 12 * 3600_000).toISOString();
      fs.writeFileSync(path.join(repo, 'f'), String(n));
      git('add', '.');
      execFileSync('git', ['commit', '-q', '-m', `c${n}`], {
        cwd: repo, env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      });
    }
    store = new TimStore(path.join(root, 'tim.db'));
    const project = await store.createProject('P0098', { content: 'drift', metadata: { path: repo } });
    interfacesId = (await setProjectInterfaces(store, 'P0098', 'Deploy: only from main.')).id;
    const tasks = await store.write('Tasks', { parentId: project.id, metadata: { kind: 'section' } });
    const task = await store.write('Ship the build — UNCOMMITTED, not pushed', {
      parentId: tasks.id, metadata: { task: { status: 'in_progress', priority: 'high' } },
    });
    const backdate = store.getDb().prepare(
      "UPDATE entries SET created_at = ?, updated_at = ?, metadata = json_set(metadata, '$.touched_at', ?) WHERE id = ?",
    );
    backdate.run(weekAgo, weekAgo, weekAgo, interfacesId);
    backdate.run(weekAgo, weekAgo, weekAgo, task.id);
  });

  afterAll(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('the hook directive warns about a drifted Interfaces entry and marks in_progress tasks', async () => {
    clearEntryDriftCache();
    const briefing = await collectDirectiveBriefing(store, 'P0098', 4000, false);
    expect(briefing?.staleBrief?.join('\n')).toContain(
      `⚠ Interfaces tim_read("${interfacesId}"): Possibly out of date: last updated ${weekAgo.slice(0, 10)}`,
    );
    expect(briefing?.openWork?.join('\n')).toMatch(/Ship the build .* · 12 commits since update · /);
  });

  it('an update or tim_verify clears it', async () => {
    await store.touchVerified([interfacesId]);
    clearEntryDriftCache();
    expect(await interfacesDrift(store, 'P0098')).toEqual({ id: interfacesId });
    const briefing = await collectDirectiveBriefing(store, 'P0098', 4000, false);
    expect(briefing?.staleBrief?.join('\n') ?? '').not.toContain('Interfaces');
  });
});
