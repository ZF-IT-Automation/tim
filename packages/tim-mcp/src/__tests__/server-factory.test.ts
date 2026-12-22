// createMcpServer runs once per stdio connection (plus a probe instance) and
// once per HTTP request. Work that belongs to the process must not ride along.
import { describe, it, expect, vi } from 'vitest';
import * as fs from 'fs';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';
import { runAutoInit } from '../auto-init.js';
import { startIdleSweepTimer } from '../idle-sweep-timer.js';
import { createHttpServer, createMcpServer } from '../server.js';

vi.mock('../auto-init.js', () => ({
  runAutoInit: vi.fn(async () => ({ ok: true, dbCreated: false, configCreated: false })),
}));
vi.mock('../idle-sweep-timer.js', () => ({
  startIdleSweepTimer: vi.fn(),
  stopIdleSweepTimer: vi.fn(),
}));
vi.mock('@modelcontextprotocol/server/ext/skills/node', async importOriginal => {
  const actual = await importOriginal<typeof import('@modelcontextprotocol/server/ext/skills/node')>();
  return { ...actual, loadSkills: vi.fn(actual.loadSkills) };
});
vi.mock('fs', async importOriginal => {
  const actual = await importOriginal<typeof import('fs')>();
  return { ...actual, readFileSync: vi.fn(actual.readFileSync) };
});

describe('createMcpServer', () => {
  const processWork = () => ({
    autoInit: vi.mocked(runAutoInit).mock.calls.length,
    idleSweepTimer: vi.mocked(startIdleSweepTimer).mock.calls.length,
    skillLoads: vi.mocked(loadSkills).mock.calls.length,
    versionReads: vi.mocked(fs.readFileSync).mock.calls
      .filter(([file]) => String(file).endsWith('tim-mcp/package.json')).length,
  });

  it('leaves auto-init, the version read, the skill catalog and the idle sweep timer to process start', async () => {
    const handle = await createHttpServer({ host: '127.0.0.1', port: 0 });
    try {
      const atStart = processWork();
      expect(atStart).toEqual({ autoInit: 1, idleSweepTimer: 1, skillLoads: 1, versionReads: 1 });

      for (let id = 1; id <= 3; id++) {
        const res = await fetch(`http://127.0.0.1:${handle.port}/mcp`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/list', params: {} }),
        });
        expect(res.status).toBe(200);
        await res.text();
      }
      createMcpServer();

      expect(processWork()).toEqual(atStart);
    } finally {
      await handle.close();
    }
  });
});
