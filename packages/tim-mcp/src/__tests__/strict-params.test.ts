// TIM MCP — a call with a parameter the tool does not have, or with a project but no
// placement, is refused with a message that says how to repeat it. Both used to report ok.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as os from 'node:os';
import { McpClient, isolatedCwd } from './test-helpers/mcp-client.js';
import { TOOL_DEFS } from '../server.js';

describe('strict parameters', () => {
  let client: McpClient;
  let dir: string;
  let cwd: string;
  let taskId: string;
  let noteId: string;

  const call = async (name: string, args: Record<string, unknown>) => {
    const res = await client.callTool(name, args);
    return { isError: res.result?.isError === true, text: res.result!.content[0].text };
  };
  const ok = async (name: string, args: Record<string, unknown>) => {
    const res = await call(name, args);
    expect(res.isError, res.text).toBe(false);
    return JSON.parse(res.text);
  };
  const entryCount = async () => (await ok('tim_stats', {})).totalEntries;

  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-strict-params-'));
    cwd = isolatedCwd({ project: 'P9000' });
    client = new McpClient({
      dbPath: path.join(dir, 'test.db'),
      cwd,
      env: { TIM_PROVENANCE: '0', HOME: dir },
    });
    await ok('tim_create_project', { label: 'P9000', content: 'Strict Proj', memoryOnly: true });
    taskId = (await ok('tim_write', {
      where: 'P9000/Tasks', title: 'Ship the parser', content: 'c',
      metadata: { task: { status: 'todo' } },
    })).id;
    noteId = (await ok('tim_write', { where: 'P9000/Log', title: 'Parser shipped', content: 'c' })).id;
  });

  afterAll(() => {
    client.kill();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('every tool names an unknown parameter and lists its valid ones', async () => {
    for (const def of TOOL_DEFS) {
      const res = await call(def.name, { bogus_param: 1 });
      expect(res.isError, def.name).toBe(true);
      expect(res.text, def.name).toContain("'bogus_param'");
      expect(res.text, def.name).toContain('Nothing was done.');
      for (const key of Object.keys(def.schema.shape)) expect(res.text, def.name).toContain(key);
    }
  });

  it('tim_update with a bare status points to metadata.task.status and changes nothing', async () => {
    const res = await call('tim_update', { id: taskId, status: 'done' });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("unknown parameter 'status'");
    expect(res.text).toContain('metadata.task.status');
    expect((await ok('tim_read', { id: taskId })).entry.metadata.task.status).toBe('todo');
  });

  it('tim_move_entry with a misspelt parent leaves the entry where it was', async () => {
    const before = (await ok('tim_read', { id: noteId })).entry.parentId;
    const res = await call('tim_move_entry', { id: noteId, parentId: taskId });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('newParentId');
    expect((await ok('tim_read', { id: noteId })).entry.parentId).toBe(before);
  });

  it('tim_write_many refuses the whole call for an unknown field inside an entry', async () => {
    const before = await entryCount();
    const res = await call('tim_write_many', {
      entries: [
        { where: 'P9000/Log', title: 'Fine entry', content: 'c' },
        { where: 'P9000/Log', title: 'Bad entry', content: 'c', body: 'x' },
      ],
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("'entries[].body'");
    expect(res.text).toContain('parentTitle');
    expect(await entryCount()).toBe(before);
  });

  it('checks closed nested objects too', async () => {
    const res = await call('tim_update', {
      id: noteId, replace: [{ old: 'c', new: 'd', all: true }],
    });
    expect(res.isError).toBe(true);
    expect(res.text).toContain("'replace[].all'");
    expect((await ok('tim_read', { id: noteId, include_body: true })).entry.content).toBe('c');
  });

  it('keeps metadata free-form and does not count _meta as a parameter', async () => {
    const { id } = await ok('tim_write', {
      where: 'P9000/Log', title: 'Free metadata', content: 'c',
      metadata: { anything: { goes: 1 } }, _meta: { progressToken: 1 },
    });
    const { metadata } = (await ok('tim_read', { id })).entry;
    expect(metadata.anything).toEqual({ goes: 1 });
    expect(metadata._meta).toBeUndefined();
  });

  it('keeps the aliases working, also next to an equal canonical value', async () => {
    expect((await call('tim_load_project', { project: 'P9000' })).isError).toBe(false);
    expect((await call('tim_load_project', { label: 'P9000', projectId: 'P9000' })).isError).toBe(false);
    expect((await call('tim_read', { parentLabel: 'P9000', sectionTitle: 'Log' })).isError).toBe(false);
  });

  it('tim_search project filters like root', async () => {
    await ok('tim_create_project', { label: 'P9001', content: 'Other Proj', memoryOnly: true });
    await ok('tim_write', { where: 'P9001/Log', title: 'Xylophone', content: 'xylophone' });
    expect((await ok('tim_search', { query: 'xylophone', project: 'P9001' })).results).toHaveLength(1);
    expect((await ok('tim_search', { query: 'xylophone', project: 'P9000' })).results).toEqual([]);
  });

  it('still explains a missing parameter when the call also has an unknown one', async () => {
    const res = await call('tim_load_project', { cwd: '/tmp/x' });
    expect(res.text).toContain("missing required parameter 'label'");
    expect(res.text).toContain('.tim-project');
    expect(res.text).toContain("Unknown parameter 'cwd'");
  });

  it('tim_write with only a projectId is refused and shows the where form', async () => {
    const before = await entryCount();
    const res = await call('tim_write', { projectId: 'P9000', title: 'Lost decision', content: 'c' });
    expect(res.isError).toBe(true);
    expect(res.text).toContain('where:"P9000/Decisions"');
    expect(await entryCount()).toBe(before);
  });

  it('tim_write_many refuses only the entry that has a projectId and no placement', async () => {
    const body = await ok('tim_write_many', {
      entries: [
        { projectId: 'P9000', title: 'Lost again', content: 'c' },
        { projectId: 'P9000', parentTitle: 'Log', title: 'Placed by section title', content: 'c' },
      ],
    });
    expect(body.created).toHaveLength(1);
    expect(body.failed).toHaveLength(1);
    expect(body.failed[0].index).toBe(0);
    expect(body.failed[0].error).toContain('where:"P9000/Decisions"');
  });

  it('a write that names no project at all still works', async () => {
    const written = await ok('tim_write', { title: 'Belongs nowhere', content: 'c' });
    expect(written.parentId).toBeNull();
  });
});
