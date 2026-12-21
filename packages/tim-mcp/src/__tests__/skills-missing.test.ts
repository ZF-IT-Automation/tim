// A TIM install without its skills folder (a broken package) must still start
// and answer tools: it says so once on stderr and serves without skills.
import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-no-skills-'));
vi.mock('tim-skills', () => ({ SKILLS_DIR: path.join(scratchDir, 'skills') }));

describe('a missing skills folder', () => {
  it('still serves tools, without skills', async () => {
    process.env.TIM_DB_PATH = path.join(scratchDir, 'tim.db');
    const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { createHttpServer } = await import('../server.js');
    const handle = await createHttpServer({ host: '127.0.0.1', port: 0 });
    try {
      const notServed = stderr.mock.calls.map(([line]) => String(line)).filter(line => line.includes('skills are not served'));
      expect(notServed).toHaveLength(1);
      expect(notServed[0]).not.toContain('\n');

      const rpc = async (id: number, method: string, params: object) => {
        const res = await fetch(`http://127.0.0.1:${handle.port}/mcp`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        });
        const text = await res.text();
        return JSON.parse(text.startsWith('{') ? text : text.split('\n').find(line => line.startsWith('data:'))!.slice(5));
      };
      const init = await rpc(1, 'initialize', {
        protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0.0.1' },
      });
      expect(init.result.capabilities).toEqual({ tools: {} });
      expect(init.result.instructions).toContain('tim_load_project');
      expect(init.result.instructions).not.toMatch(/skill/i);
      const listed = await rpc(2, 'tools/list', {});
      expect(listed.result.tools.map((tool: { name: string }) => tool.name)).toContain('tim_read');
    } finally {
      await handle.close();
      stderr.mockRestore();
      delete process.env.TIM_DB_PATH;
      fs.rmSync(scratchDir, { recursive: true, force: true });
    }
  }, 20_000);
});
