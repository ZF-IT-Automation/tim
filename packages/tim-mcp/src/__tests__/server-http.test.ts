// TIM MCP — HTTP transport tests
//
// Spawns server.js --http as a child process (matching existing test pattern).
// Tests via real HTTP requests — no in-process import.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { childServerCwd, childServerDbPath, isolateChildServerCwd } from './helpers/child-server-workspace.js';
import { once } from 'node:events';
isolateChildServerCwd();

const SERVER_PATH = path.resolve(__dirname, '..', '..', 'dist', 'server.js');
const PORT_BASE = 19000;

let dbPath: string;
let server: ChildProcess;

function startServer(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    dbPath = childServerDbPath();
    const child = spawn(
      process.execPath,
      [SERVER_PATH, '--http', '--port', String(port)],
      {
        cwd: childServerCwd(),
        env: { ...process.env, TIM_DB_PATH: dbPath, HERMES_SKIP_DB_GUARD: '1' },
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    server = child;

    let stderr = '';
    const startupTimer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Server start timeout. stderr: ${stderr}`));
    }, 8_000);
    child.stderr!.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
      if (stderr.includes('TIM MCP server started')) {
        clearTimeout(startupTimer);
        // Give it a moment to bind fully
        setImmediate(() => resolve());
      }
    });

    child.on('error', (error) => {
      clearTimeout(startupTimer);
      reject(error);
    });
    child.on('exit', (code, signal) => {
      clearTimeout(startupTimer);
      if (code !== 0) {
        reject(new Error(`Server exited with code ${code}, signal ${signal}: ${stderr}`));
      }
    });
  });
}

function stopServer(): Promise<void> {
  return new Promise((resolve) => {
    const child = server;
    if (!child || !child.pid || child.exitCode !== null || child.signalCode !== null) {
      cleanupDb();
      resolve();
      return;
    }
    const escalationTimer = setTimeout(() => {
      child.kill('SIGKILL');
    }, 3_000);
    child.once('exit', () => {
      clearTimeout(escalationTimer);
      cleanupDb();
      resolve();
    });
    child.kill('SIGTERM');
  });
}

function cleanupDb(): void {
  try { if (dbPath) fs.unlinkSync(dbPath); } catch { /* best-effort */ }
  try { if (dbPath) fs.unlinkSync(dbPath + '-wal'); } catch { /* best-effort */ }
  try { if (dbPath) fs.unlinkSync(dbPath + '-shm'); } catch { /* best-effort */ }
}

/** One JSON-RPC message to /mcp the way a client without the SDK sends it. */
async function postMcp(
  baseUrl: string,
  body: unknown,
): Promise<{ status: number; message: any }> {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  // The answer to an initialize-based request arrives as one SSE event.
  const data = text.split('\n').find(line => line.startsWith('data: '));
  return { status: res.status, message: data ? JSON.parse(data.slice('data: '.length)) : undefined };
}

const toolsList = (id: number) => ({ jsonrpc: '2.0', id, method: 'tools/list', params: {} });

describe('HTTP transport', () => {
  // Each test gets a unique port to avoid conflicts
  let testPort: number;
  let baseUrl: string;

  beforeEach(async () => {
    testPort = PORT_BASE + Math.floor(Math.random() * 1000);
    baseUrl = `http://127.0.0.1:${testPort}`;
    await startServer(testPort);
  });

  afterEach(async () => {
    await stopServer();
  });

  it('cleanup settles when the child has already exited', async () => {
    const exited = once(server, 'exit');
    server.kill('SIGTERM');
    await exited;
    await stopServer();
  }, 2_000);

  it('cleanup of an earlier child cannot kill its replacement', async () => {
    await stopServer();
    await startServer(testPort);
    await new Promise(resolve => setTimeout(resolve, 3_200));
    const res = await postMcp(baseUrl, toolsList(1));
    expect(res.status).toBe(200);
  }, 6_000);

  it('starts server and answers initialize on POST /mcp', async () => {
    const res = await postMcp(baseUrl, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'test', version: '0.0.1' },
      },
    });
    expect(res.status).toBe(200);
    expect(res.message.result.protocolVersion).toBe('2024-11-05');
    expect(res.message.result.serverInfo.name).toBe('tim-mcp');
    expect(res.message.result.capabilities.tools).toBeDefined();

    const initialized = await postMcp(baseUrl, { jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(initialized.status).toBe(202);
  });

  it('handles 5 parallel POST requests', async () => {
    const ids = [10, 11, 12, 13, 14];
    const posts = await Promise.all(ids.map(id => postMcp(baseUrl, toolsList(id))));

    posts.forEach((post, i) => {
      expect(post.status).toBe(200);
      expect(post.message.id).toBe(ids[i]);
      expect(post.message.result.tools.length).toBeGreaterThan(0);
    });

    // Check server is still responsive
    const healthRes = await postMcp(baseUrl, toolsList(20));
    expect(healthRes.status).toBe(200);
  });

  it('stops server cleanly on SIGTERM', async () => {
    // The answered request leaves fetch's keep-alive socket open.
    expect((await postMcp(baseUrl, toolsList(1))).status).toBe(200);

    const exited = once(server, 'exit');
    server.kill('SIGTERM');
    const [code] = await exited;
    expect(code).toBe(0);
  });
});
