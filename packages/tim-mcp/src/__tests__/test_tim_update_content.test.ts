import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { TimStore } from 'tim-store';
import { childServerCwd, isolateChildServerCwd } from './helpers/child-server-workspace.js';
isolateChildServerCwd();

const SERVER_PATH = path.resolve(__dirname, '..', '..', 'dist', 'server.js');

interface JsonRpcResp {
  id: number;
  result?: { content: { type: string; text: string }[]; isError?: boolean };
  error?: { code: number; message: string };
}

class McpClient {
  private proc: ChildProcess;
  private nextId = 1;
  private pending = new Map<number, (resp: JsonRpcResp) => void>();
  private buffer = '';
  private ready = false;

  constructor(dbPath: string) {
    if (!fs.existsSync(SERVER_PATH)) {
      throw new Error(`Server dist not found: ${SERVER_PATH}. Run "npm run build" first.`);
    }
    this.proc = spawn('node', [SERVER_PATH], {
      cwd: childServerCwd(),
      env: { ...process.env, TIM_DB_PATH: dbPath },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.proc.stdout!.on('data', (chunk) => this.onData(chunk.toString('utf8')));
    this.proc.stderr!.on('data', () => {});
  }

  private onData(text: string): void {
    this.buffer += text;
    let nl: number;
    while ((nl = this.buffer.indexOf('\n')) !== -1) {
      const line = this.buffer.slice(0, nl).trim();
      this.buffer = this.buffer.slice(nl + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line) as JsonRpcResp;
        if (msg.id != null && this.pending.has(msg.id)) {
          this.pending.get(msg.id)!(msg);
          this.pending.delete(msg.id);
        }
      } catch {
        // ignore
      }
    }
  }

  private send(method: string, params: unknown): Promise<JsonRpcResp> {
    const id = this.nextId++;
    const frame = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout waiting for response to ${method}`));
      }, 10000);
      this.pending.set(id, (resp) => {
        clearTimeout(timer);
        resolve(resp);
      });
      this.proc.stdin!.write(frame);
    });
  }

  async init(): Promise<void> {
    if (this.ready) return;
    await this.send('initialize', {
      protocolVersion: '2024-11-05',
      capabilities: {},
      clientInfo: { name: 'test-tim-update-content', version: '0.0.1' },
    });
    this.proc.stdin!.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    this.ready = true;
  }

  async callTool(name: string, args: Record<string, unknown> = {}): Promise<JsonRpcResp> {
    await this.init();
    return this.send('tools/call', { name, arguments: args });
  }

  kill(): void {
    this.proc.kill('SIGTERM');
    setTimeout(() => {
      if (!this.proc.killed) this.proc.kill('SIGKILL');
    }, 100);
  }
}

function parseEntry(text: string): { id: string; title: string; content: string } {
  const parsed = JSON.parse(text);
  return parsed.entry ?? parsed;
}

async function readEntry(client: McpClient, id: string) {
  const resp = await client.callTool('tim_read', { id, include_body: true });
  return parseEntry(resp.result!.content[0].text);
}

describe('tim_update content preservation', () => {
  let client: McpClient;
  let dbPath: string;

  beforeEach(async () => {
    dbPath = `/tmp/tim-update-content-${Date.now()}-${Math.random().toString(36).slice(2)}.db`;
    if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
    client = new McpClient(dbPath);
    await client.init();
  });

  afterEach(() => {
    client.kill();
    if (fs.existsSync(dbPath)) fs.unlinkSync(dbPath);
  });

  it('keeps all lines when updating content on titled entry', async () => {
    const writeResp = await client.callTool('tim_write', {
      content: 'Old',
      title: 'Title',
      tags: ['#tim', '#test'],
    });
    const written = parseEntry(writeResp.result!.content[0].text);

    const updateResp = await client.callTool('tim_update', {
      id: written.id,
      content: 'Line1\nLine2\nLine3',
    });
    expect(updateResp.result?.isError).not.toBe(true);
    const updated = await readEntry(client, written.id);
    expect(updated.content).toBe('Line1\nLine2\nLine3');
    expect(updated.title).toBe('Title');
  });

  it('keeps all lines when updating content on first-line-as-title entry', async () => {
    const writeResp = await client.callTool('tim_write', {
      content: 'First\nSecond',
      tags: ['#tim', '#test'],
    });
    const written = await readEntry(client, parseEntry(writeResp.result!.content[0].text).id);
    expect(written.title).toBe('First');
    expect(written.content).toBe('Second');

    const updateResp = await client.callTool('tim_update', {
      id: written.id,
      content: 'NewFirst\nNewSecond',
    });
    expect(updateResp.result?.isError).not.toBe(true);
    const updated = await readEntry(client, written.id);
    expect(updated.content).toBe('NewFirst\nNewSecond');
  });

  it('replace changes one passage, append adds a paragraph, in one call', async () => {
    const big = Array.from({ length: 40 }, (_, n) => `Topic ${n}: fact ${n} stays as it is.`).join('\n');
    const written = parseEntry((await client.callTool('tim_write', {
      content: big, title: 'Interfaces', tags: ['#tim', '#test'],
    })).result!.content[0].text);
    const resp = await client.callTool('tim_update', {
      id: written.id,
      replace: [{ old: 'fact 17 stays', new: 'fact 17 changed' }],
      append: 'Topic 40: new paragraph.',
    });
    expect(resp.result?.isError).not.toBe(true);
    expect(JSON.parse(resp.result!.content[0].text).updated).toEqual(['replace', 'append']);
    const updated = await readEntry(client, written.id);
    expect(updated.content).toBe(
      big.replace('fact 17 stays', 'fact 17 changed') + '\n\nTopic 40: new paragraph.',
    );
  });

  it('replace fails loudly and writes nothing when the passage is missing or not unique', async () => {
    const written = parseEntry((await client.callTool('tim_write', {
      content: 'alpha beta\nalpha gamma', title: 'T', tags: ['#tim', '#test'],
    })).result!.content[0].text);
    const missing = await client.callTool('tim_update', {
      id: written.id, replace: [{ old: 'delta', new: 'x' }], append: 'never',
    });
    expect(missing.result?.isError).toBe(true);
    expect(missing.result!.content[0].text).toContain('replace.old not found');
    const twice = await client.callTool('tim_update', { id: written.id, replace: [{ old: 'alpha', new: 'x' }] });
    expect(twice.result!.content[0].text).toContain('occurs 2 times');
    expect((await readEntry(client, written.id)).content).toBe('alpha beta\nalpha gamma');
  });

  it('an id array closes several tasks in one call, all or nothing', async () => {
    const seed = new TimStore(dbPath);
    const project = await seed.createProject('P0099', { content: 'bulk test' });
    const section = await seed.write('Tasks', { parentId: project.id, metadata: { kind: 'section' } });
    const ids: string[] = [];
    for (const n of [1, 2]) {
      ids.push((await seed.write(`Task ${n}`, { parentId: section.id, metadata: { task: { status: 'todo' } } })).id);
    }
    seed.close();
    const typo = await client.callTool('tim_update', { id: [...ids, 'no-such-id'], metadata: { task: { status: 'done' } } });
    expect(typo.result?.isError).toBe(true);
    expect(typo.result!.content[0].text).toContain('nothing was updated');
    const body = await client.callTool('tim_update', { id: ids, content: 'x' });
    expect(body.result?.isError).toBe(true);
    const ok = await client.callTool('tim_update', { id: ids, metadata: { task: { status: 'done' } } });
    expect(ok.result?.isError).not.toBe(true);
    for (const id of ids) {
      const read = JSON.parse((await client.callTool('tim_read', { id })).result!.content[0].text);
      expect((read.entry ?? read).metadata.task.status).toBe('done');
    }
  });
});

