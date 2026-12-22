// TIM MCP — harness session resolved from the store (marker v3 has no session field).

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { McpClient } from './test-helpers/mcp-client.js';
import { TOOL_DEFS } from '../server.js';

function v3MarkerCwd(project = 'P8201'): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-mcp-cwd-'));
  fs.writeFileSync(
    path.join(dir, '.tim-project'),
    JSON.stringify({ version: 3, project }),
  );
  return dir;
}

describe('marker session resolution via store', () => {
  let client: McpClient;
  let dbPath: string;
  let cwd: string;

  beforeEach(async () => {
    cwd = v3MarkerCwd('P8201');
    dbPath = path.join(cwd, 'test.db');
    client = new McpClient({
      dbPath,
      cwd,
      env: { TIM_PROVENANCE: '0', TIM_DEDUP_CHECK: '0' },
    });
    await client.init();
  });

  afterEach(() => {
    client.kill();
    fs.rmSync(cwd, { recursive: true, force: true });
  });

  it('tim_load_project bind uses resolveCurrentSession when sessionId omitted', async () => {
    await client.callTool('tim_create_project', {
      label: 'P8201',
      content: 'Bind test',
      memoryOnly: true,
    });
    const harnessId = `harness-${Date.now()}`;
    await client.callTool('tim_session_start', {
      sessionId: harnessId,
      projectId: 'P8201',
      cwd,
    });

    const loaded = await client.callTool('tim_load_project', { label: 'P8201', bind: true });
    expect(loaded.result?.isError).toBeFalsy();

    await client.callTool('tim_create_project', {
      label: 'P8202',
      content: 'Other',
      memoryOnly: true,
    });
    // Re-binds the resolved harness session; the cwd marker stays as it was.
    const rebound = await client.callTool('tim_load_project', { label: 'P8202', bind: true });
    expect(rebound.result?.isError).toBeFalsy();
    const session = await client.callTool('tim_read', { id: harnessId, includeChildren: false });
    expect(session.result!.content[0].text).toContain('"project_ref": "P8202"');

    const marker = JSON.parse(fs.readFileSync(path.join(cwd, '.tim-project'), 'utf8'));
    expect(marker.version).toBe(3);
    expect(marker.project).toBe('P8201');
    expect(marker).not.toHaveProperty('session');
  });

  it('tim_load_project is not hinted idempotent: a repeat binds the next older session of the cwd', async () => {
    await client.callTool('tim_create_project', { label: 'P8201', content: 'Marker', memoryOnly: true });
    await client.callTool('tim_create_project', { label: 'P8202', content: 'Other', memoryOnly: true });
    for (const sessionId of ['older-session', 'newest-session']) {
      await client.callTool('tim_session_start', { sessionId, projectId: 'P8201', cwd });
      await new Promise(resolve => setTimeout(resolve, 20)); // distinct start times
    }

    for (const sessionId of ['newest-session', 'older-session']) {
      await client.callTool('tim_load_project', { label: 'P8202' });
      const session = await client.callTool('tim_read', { id: sessionId, includeChildren: false });
      expect(session.result!.content[0].text).toContain('"project_ref": "P8202"');
    }
    // A host repeats idempotentHint tools after a reconnect.
    expect(TOOL_DEFS.find(def => def.name === 'tim_load_project')!.annotations?.idempotentHint).toBeFalsy();
  });

  it('tim_session_resume does not write session into marker', async () => {
    await client.callTool('tim_create_project', {
      label: 'P8201',
      content: 'Resume test',
      memoryOnly: true,
    });
    const oldSession = `old-${Date.now()}`;
    const harnessId = `harness-${Date.now()}`;
    await client.callTool('tim_session_start', {
      sessionId: oldSession,
      projectId: 'P8201',
      cwd,
    });
    await client.callTool('tim_session_log', {
      sessionId: oldSession,
      entries: [{ role: 'user', content: 'hello' }],
    });

    client.kill();
    client = new McpClient({
      dbPath,
      cwd,
      env: {
        TIM_SESSION_ID: harnessId,
        TIM_PROVENANCE: '0',
        TIM_DEDUP_CHECK: '0',
      },
    });
    await client.init();
    await client.callTool('tim_session_start', {
      sessionId: harnessId,
      projectId: 'P8201',
      cwd,
    });

    const before = fs.readFileSync(path.join(cwd, '.tim-project'), 'utf8');
    const resumed = await client.callTool('tim_session_resume', { sessionId: oldSession });
    expect(resumed.result?.isError).toBeFalsy();
    expect(fs.readFileSync(path.join(cwd, '.tim-project'), 'utf8')).toEqual(before);

    const marker = JSON.parse(fs.readFileSync(path.join(cwd, '.tim-project'), 'utf8'));
    expect(marker).not.toHaveProperty('session');
  });

  it('tim_session_start prefers the harness id over an agent-invented one', async () => {
    await client.callTool('tim_create_project', { label: 'P8201', content: 'Harness id', memoryOnly: true });
    const harnessId = `harness-${Date.now()}`;
    client.kill();
    client = new McpClient({
      dbPath,
      cwd,
      env: { TIM_SESSION_ID: harnessId, TIM_PROVENANCE: '0', TIM_DEDUP_CHECK: '0' },
    });
    await client.init();
    const started = await client.callTool('tim_session_start', { sessionId: 'agent-made-up', projectId: 'P8201', cwd });
    expect(started.result!.content[0].text).toContain(`NOTE: started the harness session ${harnessId}`);

    const real = await client.callTool('tim_read', { id: harnessId, includeChildren: false });
    expect(real.result!.content[0].text).toContain('"project_ref": "P8201"');
    const phantom = await client.callTool('tim_read', { id: 'agent-made-up', includeChildren: false });
    expect(phantom.result!.content[0].text).not.toContain('"kind": "session"');
  });

  it('tim_resume_list follows the session binding, not only the marker', async () => {
    await client.callTool('tim_create_project', { label: 'P8201', content: 'Marker', memoryOnly: true });
    await client.callTool('tim_create_project', { label: 'P8202', content: 'Bound', memoryOnly: true });
    const harnessId = `harness-${Date.now()}`;
    client.kill();
    client = new McpClient({
      dbPath,
      cwd,
      env: { TIM_SESSION_ID: harnessId, TIM_PROVENANCE: '0', TIM_DEDUP_CHECK: '0' },
    });
    await client.init();
    await client.callTool('tim_load_project', { label: 'P8202', bind: true });

    const list = await client.callTool('tim_resume_list', {});
    const text = list.result!.content[0].text;
    expect(text).toContain('P8202');
    expect(text).not.toContain('No project binding');
  });
});
