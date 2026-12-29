import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { SessionManager, TimStore, deriveCounters } from 'tim-store';

const CLI = path.resolve(__dirname, '../../dist/cli.js');

interface StopPayload {
  session_id?: string;
  transcript_path?: string;
  cwd?: string;
  stop_hook_active?: boolean;
  [key: string]: unknown;
}

describe('tim hook claude-stop', () => {
  let root: string;
  let home: string;
  let cwd: string;
  let dbPath: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-claude-stop-hook-'));
    home = path.join(root, 'home');
    cwd = path.join(root, 'workspace');
    dbPath = path.join(root, 'tim.db');
    fs.mkdirSync(home);
    fs.mkdirSync(cwd);
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function run(
    input: string | StopPayload,
    env: Record<string, string> = {},
    sub = 'claude-stop',
  ): SpawnSyncReturns<string> {
    return spawnSync(process.execPath, [CLI, 'hook', sub], {
      cwd,
      input: typeof input === 'string' ? input : JSON.stringify(input),
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: home,
        TIM_DB_PATH: dbPath,
        ...env,
      },
    });
  }

  async function seedProject(label: string): Promise<void> {
    const store = new TimStore(dbPath);
    await store.createProject(label, { content: `${label} project` });
    store.close();
  }

  function writeMarker(dir: string, project: string, session = 'hook-stop-sess'): void {
    fs.writeFileSync(path.join(dir, '.tim-project'), JSON.stringify({
      version: 2,
      project,
      session,
      exchanges: 0,
      batch_size: 5,
      batches_summarized: 0,
    }));
  }

  function writeTranscript(lines: unknown[]): string {
    const file = path.join(cwd, 'transcript.jsonl');
    fs.writeFileSync(
      file,
      lines.map((line) => JSON.stringify(line)).join('\n') + '\n',
    );
    return file;
  }

  it('logs a Unicode exchange through the CLI adapter with exit 0 and empty stdout', async () => {
    await seedProject('P0001');
    writeMarker(cwd, 'P0001');
    const transcript = writeTranscript([
      {
        type: 'user',
        uuid: 'u1',
        message: { role: 'user', content: 'sqlite WAL Größe' },
      },
      {
        type: 'assistant',
        uuid: 'a1',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'Antwort mit Größe' }],
        },
      },
    ]);

    const result = run({
      session_id: 'hook-stop-sess',
      transcript_path: transcript,
      cwd,
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');

    const store = new TimStore(dbPath);
    expect((await deriveCounters(store, 'hook-stop-sess')).exchangeCount).toBe(1);
    store.close();
  });

  it('logs nothing for a team-up worker', async () => {
    await seedProject('P0001');
    writeMarker(cwd, 'P0001');
    const transcript = writeTranscript([
      { type: 'user', uuid: 'u1', message: { role: 'user', content: 'worker turn' } },
      { type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: 'done' } },
    ]);
    const result = run({ session_id: 'worker-sess', transcript_path: transcript, cwd }, { TEAMUP_WORKER: '1' });
    expect(result.status).toBe(0);

    const store = new TimStore(dbPath);
    expect((await deriveCounters(store, 'worker-sess')).exchangeCount).toBe(0);
    store.close();
  });

  it('is idempotent across duplicate Stop deliveries', async () => {
    await seedProject('P0001');
    writeMarker(cwd, 'P0001');
    const transcript = writeTranscript([
      { type: 'user', uuid: 'u1', message: { role: 'user', content: 'once' } },
      { type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: 'only' } },
    ]);
    const payload = {
      session_id: 'hook-stop-sess',
      transcript_path: transcript,
      cwd,
    };

    expect(run(payload).status).toBe(0);
    expect(run(payload).status).toBe(0);

    const store = new TimStore(dbPath);
    expect((await deriveCounters(store, 'hook-stop-sess')).exchangeCount).toBe(1);
    store.close();
  });

  it('checkpoints the session when Cursor reports sessionEnd, but not on a plain stop', async () => {
    await seedProject('P0001');
    writeMarker(cwd, 'P0001');
    // Field names and values as cursor-agent 2026.08.04 actually sends them:
    // no cwd, the workspace arrives as workspace_roots, and hook_event_name is
    // the only thing separating a turn end from a session end.
    const cursorPayload = (event: string, uuid: string): StopPayload => ({
      session_id: 'hook-stop-sess',
      transcript_path: writeTranscript([
        { type: 'user', uuid: `u-${uuid}`, message: { role: 'user', content: `ask ${uuid}` } },
        { type: 'assistant', uuid: `a-${uuid}`, message: { role: 'assistant', content: 'reply' } },
      ]),
      workspace_roots: [cwd],
      cursor_version: '2026.08.04-aaa8809',
      hook_event_name: event,
    });

    // The checkpoint hangs under the session's summary root, not off the session.
    async function checkpointCount(): Promise<number> {
      const store = new TimStore(dbPath);
      try {
        const roots = await store.getChildren('hook-stop-sess');
        const summaryRoot = roots.find((c) => c.metadata.kind === 'session-summary-root');
        if (!summaryRoot) return 0;
        const children = await store.getChildren(summaryRoot.id);
        return children.filter((c) => c.metadata.kind === 'checkpoint').length;
      } finally {
        store.close();
      }
    }

    expect(run(cursorPayload('stop', '1'), {}, 'cursor-stop').status).toBe(0);
    expect(await checkpointCount()).toBe(0);

    expect(run(cursorPayload('sessionEnd', '2'), {}, 'cursor-stop').status).toBe(0);
    expect(await checkpointCount()).toBe(1);
  });

  it('logs a bound session when cwd drifted out of every marked directory, and stays silent when unbound', async () => {
    await seedProject('P0001');
    const child = path.join(cwd, 'packages');
    fs.mkdirSync(child);
    const store = new TimStore(dbPath);
    await new SessionManager(store).startProjectSession({
      sessionId: 'bound-stop',
      projectId: 'P0001',
      agentName: 'claude',
      cwd,
      harness: 'claude-code',
    });
    store.close();

    const transcript = writeTranscript([
      { type: 'user', uuid: 'u-drift', message: { role: 'user', content: 'drifted cwd' } },
      { type: 'assistant', uuid: 'a-drift', message: { role: 'assistant', content: 'still logged' } },
    ]);
    const drifted = { transcript_path: transcript, cwd: child };

    const unbound = run({ session_id: 'unbound-stop', ...drifted });
    expect(unbound.status, unbound.stderr).toBe(0);

    const bound = run({ session_id: 'bound-stop', ...drifted });
    expect(bound.status, bound.stderr).toBe(0);

    const check = new TimStore(dbPath);
    expect(await check.read('unbound-stop')).toBeNull();
    expect((await deriveCounters(check, 'bound-stop')).exchangeCount).toBe(1);
    expect((await check.read('bound-stop'))?.metadata.project_ref).toBe('P0001');
    check.close();
  });

  describe('a turn is filed where the start briefing says the session is bound', () => {
    let deep: string;
    let turn = 0;

    beforeEach(async () => {
      await seedProject('P0001');
      await seedProject('P0002');
      deep = path.join(cwd, 'sub', 'deep');
      fs.mkdirSync(deep, { recursive: true });
    });

    function stop(sessionId: string, dir: string, sub = 'claude-stop'): void {
      turn += 1;
      const result = sub === 'codex-notify'
        ? spawnSync(process.execPath, [CLI, 'hook', sub, JSON.stringify({
            type: 'agent-turn-complete', 'thread-id': sessionId, 'turn-id': `t-${turn}`, cwd: dir,
            'input-messages': [`ask ${turn}`], 'last-assistant-message': 'reply',
          })], { cwd, encoding: 'utf8', env: { ...process.env, HOME: home, TIM_DB_PATH: dbPath } })
        : run({
            session_id: sessionId,
            transcript_path: writeTranscript([
              { type: 'user', uuid: `u-${turn}`, message: { role: 'user', content: `ask ${turn}` } },
              { type: 'assistant', uuid: `a-${turn}`, message: { role: 'assistant', content: 'reply' } },
            ]),
            ...(sub === 'cursor-stop' ? { workspace_roots: [dir], cursor_version: '1' } : { cwd: dir }),
          }, {}, sub);
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).toBe('');
    }

    /** `project_ref` and turn count, or null when the session was never stored. */
    async function stored(sessionId: string): Promise<{ project: unknown; turns: number } | null> {
      const store = new TimStore(dbPath);
      try {
        const session = await store.read(sessionId);
        if (!session) return null;
        return {
          project: session.metadata.project_ref,
          turns: (await deriveCounters(store, sessionId)).exchangeCount,
        };
      } finally {
        store.close();
      }
    }

    const briefing = (dir: string): string =>
      run({ session_id: 'briefed', cwd: dir }, {}, 'claude-session-start').stdout;

    it.each(['claude-stop', 'cursor-stop', 'codex-notify'])('%s stores a session started in sub/deep', async (sub) => {
      writeMarker(cwd, 'P0001');
      expect(briefing(deep)).toContain('P0001');
      stop('deep-sess', deep, sub);
      expect(await stored('deep-sess')).toEqual({ project: 'P0001', turns: 1 });
    });

    it('stores the first turn when cwd drifted into a subdirectory during it', async () => {
      writeMarker(cwd, 'P0001');
      stop('drift-sess', deep);
      stop('drift-sess', cwd);
      expect(await stored('drift-sess')).toEqual({ project: 'P0001', turns: 2 });
    });

    it('uses the marker of the subdirectory over the one above it', async () => {
      writeMarker(cwd, 'P0001');
      writeMarker(path.join(cwd, 'sub'), 'P0002');
      expect(briefing(deep)).toContain('P0002');
      stop('nested-sess', deep);
      expect(await stored('nested-sess')).toEqual({ project: 'P0002', turns: 1 });
    });

    it('keeps a bound session on its project when cwd is in another marked directory', async () => {
      writeMarker(cwd, 'P0001');
      writeMarker(deep, 'P0002');
      stop('bound-sess', cwd);
      stop('bound-sess', deep);
      expect(await stored('bound-sess')).toEqual({ project: 'P0001', turns: 2 });
    });

    it('treats a nested git repository without a marker like the start hook does', async () => {
      writeMarker(cwd, 'P0001');
      fs.mkdirSync(path.join(deep, '.git'));
      expect(briefing(deep)).toContain('P0001');
      stop('git-sess', deep);
      expect(await stored('git-sess')).toEqual({ project: 'P0001', turns: 1 });
    });

    it('stores nothing without any marker, below .tim-ignore, or below a marker in the home directory', async () => {
      expect(briefing(deep)).toBe('');
      stop('no-marker', deep);
      expect(await stored('no-marker')).toBeNull();

      writeMarker(home, 'P0001');
      const belowHome = path.join(home, 'elsewhere');
      fs.mkdirSync(belowHome);
      expect(briefing(belowHome)).toBe('');
      stop('below-home', belowHome);
      expect(await stored('below-home')).toBeNull();

      writeMarker(cwd, 'P0001');
      fs.writeFileSync(path.join(cwd, 'sub', '.tim-ignore'), '');
      expect(briefing(deep)).toBe('');
      stop('ignored', deep);
      expect(await stored('ignored')).toBeNull();
    });
  });

  it('fail-soft: malformed JSON, missing marker, and stop_hook_active produce exit 0 with no stdout', async () => {
    await seedProject('P0001');

    const malformed = run('not-json');
    expect(malformed.status).toBe(0);
    expect(malformed.stdout).toBe('');

    const noMarker = run({
      session_id: 'hook-stop-sess',
      transcript_path: writeTranscript([
        { type: 'user', uuid: 'u1', message: { role: 'user', content: 'x' } },
        { type: 'assistant', uuid: 'a1', message: { role: 'assistant', content: 'y' } },
      ]),
      cwd,
    });
    expect(noMarker.status).toBe(0);
    expect(noMarker.stdout).toBe('');

    writeMarker(cwd, 'P0001');
    const recursive = run({
      session_id: 'hook-stop-sess',
      transcript_path: writeTranscript([
        { type: 'user', uuid: 'u2', message: { role: 'user', content: 'again' } },
        { type: 'assistant', uuid: 'a2', message: { role: 'assistant', content: 'nope' } },
      ]),
      cwd,
      stop_hook_active: true,
    });
    expect(recursive.status).toBe(0);
    expect(recursive.stdout).toBe('');

    const store = new TimStore(dbPath);
    expect(await store.read('hook-stop-sess')).toBeNull();
    store.close();
  });
});
