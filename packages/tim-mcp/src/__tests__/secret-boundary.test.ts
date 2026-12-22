// A secret entry's text must not leave through any MCP tool, whether the entry carries the
// mark itself or only sits below a marked parent.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { TimStore } from 'tim-store';
import { McpClient } from './test-helpers/mcp-client.js';
import { childServerCwd, isolateChildServerCwd } from './helpers/child-server-workspace.js';
import * as fs from 'node:fs';
import * as path from 'node:path';
isolateChildServerCwd();

const LEAK = 'zebrakey';
let client: McpClient;
let dbPath: string;
let ids: { root: string; vault: string; key: string; open: string; section: string };

beforeEach(async () => {
  dbPath = path.join(childServerCwd(), `secret-${Date.now()}.db`);
  const store = new TimStore(dbPath);
  const root = await store.createProject('P0001', {});
  const section = await store.write('Notes', { parentId: root.id });
  const open = await store.write(`Open note\nharmless`, { parentId: section.id, tags: ['#shared'] });
  const vault = await store.write(`Vault ${LEAK}\nbody ${LEAK}`, {
    parentId: section.id, tags: ['#shared', '#error'], metadata: { type: 'bug', bug: { status: 'open' } },
  });
  const key = await store.write(`Key ${LEAK}\nvalue ${LEAK}`, {
    parentId: vault.id, tags: ['#shared'], metadata: { type: 'task', task: { status: 'todo' } },
  });
  await store.link(open.id, vault.id, 'relates');
  // The state older versions left behind: only the parent is flagged, the child stays indexed.
  store.getDb().prepare(`UPDATE entries SET metadata = json_set(metadata, '$.secret', json('true')) WHERE id = ?`)
    .run(vault.id);
  store.close();
  ids = { root: root.id, vault: vault.id, key: key.id, open: open.id, section: section.id };
  client = new McpClient({ dbPath, cwd: childServerCwd() });
});

afterEach(() => {
  client.kill();
  fs.rmSync(dbPath, { force: true });
});

describe('secret boundary over MCP', () => {
  it('no tool returns the text of a secret entry', async () => {
    const calls: Array<[string, Record<string, unknown>]> = [
      ['tim_read', { id: ids.vault, include_body: true }],
      ['tim_read', { id: ids.key, include_body: true }],
      ['tim_read', { id: [ids.vault, ids.key, ids.open], include_body: true }],
      ['tim_read', { id: ids.section, depth: 4, include_body: true }],
      ['tim_read', { project: 'P0001', section: 'Notes', depth: 4, include_body: true }],
      ['tim_read', { id: ids.open, includeEdges: true }],
      ['tim_search', { tag: 'shared', root: 'all' }],
      ['tim_search', { query: LEAK, root: 'all' }],
      ['tim_guard', { action: LEAK }],
      ['tim_show', { what: 'tasks', root: 'P0001' }],
      ['tim_show', { what: 'bugs', root: 'P0001' }],
      ['tim_show', { what: 'Notes', root: 'P0001' }],
      ['tim_show', { what: 'errors', root: 'P0001', with: LEAK }],
      ['tim_section_children', { parentId: ids.section }],
      ['tim_section_children', { parentId: ids.vault }],
      ['tim_trace', { startId: ids.open, depth: 3 }],
      ['tim_delta', { project: 'P0001', since: '2020-01-01T00:00:00Z' }],
      ['tim_load_project', { label: 'P0001', depth: 5 }],
      ['tim_preview_briefing', { project: 'P0001' }],
      ['tim_resume_topic', { topic: LEAK, project: 'P0001' }],
      ['tim_project_structure', { label: 'P0001' }],
      ['tim_export', { format: 'text' }],
      ['tim_tag_add', { id: ids.vault, tags: ['#more'] }],
      ['tim_update', { id: ids.vault, append: 'more' }],
      ['tim_update', { id: [ids.key], metadata: { reviewed: true } }],
      ['tim_move_entry', { id: ids.key, newParentId: ids.vault }],
    ];
    const leaks: string[] = [];
    const failed: string[] = [];
    for (const [name, args] of calls) {
      const res = await client.callTool(name, args);
      const text = JSON.stringify(res);
      // A refused call would prove nothing.
      if (res.result?.isError) failed.push(`${name} ${JSON.stringify(args)}: ${text}`);
      // The caller's own words may come back ("no match for …"); entry text always has a prefix.
      if (/(Vault|body|Key|value) zebrakey/.test(text)) leaks.push(`${name} ${JSON.stringify(args)}`);
    }
    expect(failed).toEqual([]);
    expect(leaks).toEqual([]);
  }, 60_000);

  it('still says the entry exists, and leaves open entries alone', async () => {
    const text = JSON.stringify(await client.callTool('tim_read', { id: [ids.key, ids.open], include_body: true }));
    expect(text).toContain(ids.key);
    expect(text).toMatch(/secret\\+": true/);
    expect(text).toContain('harmless');
  }, 30_000);

  it('tim_update secret:true marks everything below the entry', async () => {
    await client.callTool('tim_update', { id: ids.section, metadata: { secret: true } });
    const store = new TimStore(dbPath);
    const flags = [ids.section, ids.open, ids.vault, ids.key].map(id => store.readSync(id)!.metadata.secret);
    const project = store.readSync(ids.root)!.metadata.secret;
    store.close();
    expect(flags).toEqual([true, true, true, true]);
    expect(project).toBeUndefined();
  }, 30_000);
});
