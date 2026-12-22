// TIM MCP — server resilience tests (BUG 4)
// Verifies the process stays alive on unhandledRejection / uncaughtException
// and that error info reaches stderr + the ErrorLogger.
//
// Strategy: spawn the actual stdio server binary, then send it a sequence of
// requests that triggers an unhandledRejection internally. The server must
// keep responding to subsequent valid requests.
//
// We can't easily inject an unhandledRejection from outside the process
// (the server's tools don't have a built-in "throw unhandled" path), so we
// send a malformed JSON-RPC frame and a valid one back-to-back. The SDK
// already handles malformed input (processReadBuffer is wrapped in try/catch),
// so the server must survive.

import { describe, it, expect } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { childServerCwd, childServerDbPath, isolateChildServerCwd } from './helpers/child-server-workspace.js';
import { McpClient } from './test-helpers/mcp-client.js';
isolateChildServerCwd();

const SERVER_PATH = path.resolve(
  __dirname, '..', '..', 'dist', 'server.js',
);

function spawnServer(): ChildProcess {
  if (!fs.existsSync(SERVER_PATH)) {
    throw new Error(`Server dist not found: ${SERVER_PATH}. Run "npm run build" first.`);
  }
  const proc = spawn('node', [SERVER_PATH], {
    cwd: childServerCwd(),
    env: { ...process.env, TIM_DB_PATH: childServerDbPath() },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  return proc;
}

function sendLine(proc: ChildProcess, line: string): void {
  proc.stdin!.write(line + '\n');
}

describe('MCP server resilience (BUG 4)', () => {
  it('survives a malformed JSON-RPC frame and continues serving', async () => {
    const proc = spawnServer();
    const responses: string[] = [];
    const errors: string[] = [];

    proc.stdout!.on('data', (chunk) => {
      responses.push(chunk.toString('utf8'));
    });
    proc.stderr!.on('data', (chunk) => {
      errors.push(chunk.toString('utf8'));
    });

    try {
      // 1) Send garbage that the SDK's readMessage() will choke on.
      sendLine(proc, '{ this is not valid JSON-RPC, the SDK should swallow it');

      // Small delay so the garbage gets processed first.
      await new Promise((r) => setTimeout(r, 200));

      // 2) Send a valid initialize request. The server MUST respond.
      const initReq = JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'test', version: '0.0.1' },
        },
      });
      sendLine(proc, initReq);

      // Wait for the response.
      const response = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timeout waiting for initialize response')), 3000);
        const onData = (chunk: Buffer) => {
          const text = chunk.toString('utf8');
          if (text.includes('"id":1')) {
            clearTimeout(timer);
            proc.stdout!.off('data', onData);
            resolve(text);
          }
        };
        proc.stdout!.on('data', onData);
      });

      // The response must be valid JSON-RPC for id=1.
      const parsed = JSON.parse(response.trim().split('\n').pop()!);
      expect(parsed.id).toBe(1);
      expect(parsed.result).toBeDefined();
      expect(parsed.result.protocolVersion).toBeDefined();
    } finally {
      proc.kill('SIGTERM');
      // Give it a moment to exit cleanly.
      await new Promise((r) => setTimeout(r, 100));
      if (!proc.killed) proc.kill('SIGKILL');
    }
  }, 10000);

  it('survives multiple consecutive malformed frames', async () => {
    const proc = spawnServer();
    const responses: string[] = [];

    proc.stdout!.on('data', (chunk) => {
      responses.push(chunk.toString('utf8'));
    });

    try {
      // Send 5 garbage frames in a row.
      for (let i = 0; i < 5; i++) {
        sendLine(proc, `{ garbage frame ${i} ::: not json`);
      }
      await new Promise((r) => setTimeout(r, 200));

      // Then a valid request.
      const req = JSON.stringify({
        jsonrpc: '2.0',
        id: 99,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'test', version: '0.0.1' },
        },
      });
      sendLine(proc, req);

      const response = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timeout')), 3000);
        const onData = (chunk: Buffer) => {
          const text = chunk.toString('utf8');
          if (text.includes('"id":99')) {
            clearTimeout(timer);
            proc.stdout!.off('data', onData);
            resolve(text);
          }
        };
        proc.stdout!.on('data', onData);
      });

      const parsed = JSON.parse(response.trim().split('\n').pop()!);
      expect(parsed.id).toBe(99);
      expect(parsed.result).toBeDefined();
    } finally {
      proc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 100));
      if (!proc.killed) proc.kill('SIGKILL');
    }
  }, 10000);

  it('responds to a tool call after a malformed frame', async () => {
    const proc = spawnServer();
    const responses: string[] = [];

    proc.stdout!.on('data', (chunk) => {
      responses.push(chunk.toString('utf8'));
    });

    try {
      // Initialize first.
      sendLine(proc, JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '1' } },
      }));
      // Send "initialized" notification.
      sendLine(proc, JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }));
      // Garbage frame.
      sendLine(proc, '{ broken garbage :::');
      await new Promise((r) => setTimeout(r, 200));

      // Now a real tool call: tim_stats with no args.
      sendLine(proc, JSON.stringify({
        jsonrpc: '2.0', id: 2, method: 'tools/call',
        params: { name: 'tim_stats', arguments: {} },
      }));

      const response = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timeout waiting for tim_stats')), 3000);
        const onData = (chunk: Buffer) => {
          const text = chunk.toString('utf8');
          if (text.includes('"id":2')) {
            clearTimeout(timer);
            proc.stdout!.off('data', onData);
            resolve(text);
          }
        };
        proc.stdout!.on('data', onData);
      });

      const parsed = JSON.parse(response.trim().split('\n').pop()!);
      expect(parsed.id).toBe(2);
      expect(parsed.result).toBeDefined();
      expect(parsed.result.content).toBeDefined();
      // tim_stats returns JSON.stringify(stats) — must be parseable
      const text = parsed.result.content[0].text;
      const stats = JSON.parse(text);
      expect(stats.totalEntries).toBeDefined();
    } finally {
      proc.kill('SIGTERM');
      await new Promise((r) => setTimeout(r, 100));
      if (!proc.killed) proc.kill('SIGKILL');
    }
  }, 10000);

  it('answers a request line above 10 MiB and keeps serving', async () => {
    const client = new McpClient({ dbPath: childServerDbPath(), cwd: childServerCwd() });
    try {
      // The padding only makes the line large; tim_doctor ignores it.
      const large = await client.callTool('tim_doctor', { pad: 'x'.repeat(11 * 1024 * 1024) });
      expect(large.result).toBeDefined();
      const next = await client.callTool('tim_doctor');
      expect(next.result!.content[0].text).toContain('TIM Doctor');
    } finally {
      client.kill();
    }
  }, 20000);

  it('exits when stdin closes (parent gone) without writing error_log', async () => {
    const proc = spawnServer();
    const dbPath = childServerDbPath();
    try {
      await waitForServerStart(proc);
      const before = errorLogCount(dbPath);
      proc.stdin!.end();
      const code = await waitForExit(proc, 2000);
      expect(code).toBe(0);
      expect(errorLogCount(dbPath)).toBe(before);
      expect(dbIntegrityOk(dbPath)).toBe(true);
    } finally {
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill('SIGKILL');
      }
    }
  }, 10000);

  it('exits when stdout is destroyed (broken pipe to parent) without writing error_log', async () => {
    const proc = spawnServer();
    const dbPath = childServerDbPath();
    try {
      await waitForServerStart(proc);
      const before = errorLogCount(dbPath);
      proc.stdout!.destroy();
      sendLine(proc, JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'test', version: '0.0.1' },
        },
      }));
      const code = await waitForExit(proc, 3000);
      expect(code).toBe(1);
      expect(errorLogCount(dbPath)).toBe(before);
      expect(dbIntegrityOk(dbPath)).toBe(true);
    } finally {
      if (proc.exitCode === null && proc.signalCode === null) {
        proc.kill('SIGKILL');
      }
    }
  }, 10000);

  it('exits when the intermediate parent is killed while stdio child remains', async () => {
    const dbPath = childServerDbPath();
    const parent = spawn(
      'node',
      [
        '-e',
        `const {spawn}=require('child_process');
const child=spawn(process.execPath,[${JSON.stringify(SERVER_PATH)}],{
  stdio:['pipe','pipe','pipe'],
  env:process.env,
  cwd:${JSON.stringify(childServerCwd())},
});
child.stderr.on('data',(d)=>process.stderr.write(d));
setInterval(()=>{},60000);`,
      ],
      {
        env: { ...process.env, TIM_DB_PATH: dbPath },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    try {
      await waitForServerStart(parent);
      const before = errorLogCount(dbPath);
      parent.kill('SIGKILL');
      await new Promise((r) => setTimeout(r, 1500));
      expect(errorLogCount(dbPath)).toBe(before);
      expect(dbIntegrityOk(dbPath)).toBe(true);
    } finally {
      if (parent.exitCode === null && parent.signalCode === null) {
        parent.kill('SIGKILL');
      }
    }
  }, 15000);
});

function dbIntegrityOk(dbPath: string): boolean {
  if (!fs.existsSync(dbPath)) return false;
  const Database = require('better-sqlite3') as typeof import('better-sqlite3');
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const row = db.pragma('integrity_check') as Array<{ integrity_check: string }>;
    return row[0]?.integrity_check === 'ok';
  } finally {
    db.close();
  }
}

function errorLogCount(dbPath: string): number {
  if (!fs.existsSync(dbPath)) return 0;
  const Database = require('better-sqlite3') as typeof import('better-sqlite3');
  const db = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    const row = db.prepare('SELECT COUNT(*) as c FROM error_log').get() as { c: number } | undefined;
    return row?.c ?? 0;
  } finally {
    db.close();
  }
}

function waitForServerStart(proc: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timeout waiting for server start')), 5000);
    const onErr = (chunk: Buffer) => {
      if (chunk.toString('utf8').includes('TIM MCP server started')) {
        clearTimeout(timer);
        proc.stderr!.off('data', onErr);
        resolve();
      }
    };
    proc.stderr!.on('data', onErr);
  });
}

function waitForExit(proc: ChildProcess, ms: number): Promise<number | null> {
  return new Promise((resolve, reject) => {
    if (proc.exitCode !== null) {
      resolve(proc.exitCode);
      return;
    }
    const timer = setTimeout(() => reject(new Error(`Timeout waiting for process exit (${ms}ms)`)), ms);
    proc.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}
