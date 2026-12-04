import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { TimStore, SessionManager } from 'tim-store';

const CLI = path.resolve(__dirname, '../../dist/cli.js');
const TEST_ROOT = '/tmp/tim-test-runs';

function run(args: string[], env: Record<string, string> = {}): string {
  try {
    return execFileSync('node', [CLI, ...args], {
      encoding: 'utf8',
      env: { ...process.env, ...env },
    });
  } catch (e: any) {
    return (e.stdout ?? '') + (e.stderr ?? '');
  }
}

describe('tim resolve-session', () => {
  let dir: string;
  let dbPath: string;

  beforeEach(async () => {
    fs.mkdirSync(TEST_ROOT, { recursive: true });
    dir = fs.mkdtempSync(path.join(TEST_ROOT, 'resolve-sess-'));
    dbPath = path.join(dir, 'test.db');
    const store = new TimStore(dbPath);
    await store.createProject('P0077', { content: 'resolve-session test' });
    const sessions = new SessionManager(store);
    await sessions.startProjectSession({
      sessionId: 'hermes-sess-a',
      projectId: 'P0077',
      agentName: 'a',
      cwd: dir,
      harness: 'hermes',
    });
    store.close();
  });

  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it('prints project_ref label for known session', () => {
    expect(
      run(['resolve-session', '--session', 'hermes-sess-a'], { TIM_DB_PATH: dbPath }).trim(),
    ).toBe('P0077');
  });

  it('fails loudly for an unknown session and names where the id came from', () => {
    expect(
      run(['resolve-session', '--session', 'missing'], { TIM_DB_PATH: dbPath }).trim(),
    ).toBe('TIM has no session missing (from --session).');
    expect(
      run(['resolve-session'], { TIM_DB_PATH: dbPath, TIM_SESSION_ID: '', CLAUDE_CODE_SESSION_ID: 'stale-id' }).trim(),
    ).toBe('TIM has no session stale-id (from CLAUDE_CODE_SESSION_ID).');
  });

  it('without --session names the calling agent\'s own session', () => {
    const out = run(['resolve-session', '--format', 'json'], {
      TIM_DB_PATH: dbPath, TIM_SESSION_ID: '', CLAUDE_CODE_SESSION_ID: 'hermes-sess-a',
    });
    expect(JSON.parse(out)).toMatchObject({
      sessionId: 'hermes-sess-a', source: 'CLAUDE_CODE_SESSION_ID', project: 'P0077',
    });
  });

  it('checkpoint without --session uses the calling session and confirms in one line', () => {
    // HOME isolated: the summarizer the checkpoint spawns must not find the real chain.
    const out = run(['checkpoint', '--handoff-note', 'done: x | next: y'], {
      TIM_DB_PATH: dbPath, TIM_SESSION_ID: '', CLAUDE_CODE_SESSION_ID: 'hermes-sess-a', HOME: dir,
    });
    expect(out.trim()).toBe(
      'Checkpoint saved · session hermes-sess-a (from CLAUDE_CODE_SESSION_ID) · project P0077 · handoff note 17 chars · 0 exchanges',
    );
  });

  it('checkpoint refuses an id TIM does not know instead of writing anywhere', () => {
    const out = run(['checkpoint', '--handoff-note', 'x'], {
      TIM_DB_PATH: dbPath, TIM_SESSION_ID: '', CLAUDE_CODE_SESSION_ID: 'fe437d08-stale',
    });
    expect(out).toContain('TIM has no session fe437d08-stale (from CLAUDE_CODE_SESSION_ID).');
  });

  it('the cwd session cache is only a guess: checkpoint refuses it, resolve-session labels it', () => {
    fs.writeFileSync(path.join(dir, '.session-cache'), JSON.stringify({ session_id: 'hermes-sess-a', cwd: dir }));
    const env = { TIM_DB_PATH: dbPath, TIM_SESSION_ID: '', CLAUDE_CODE_SESSION_ID: '', TIM_CACHE_DIR: dir, HOME: dir };
    const inDir = (args: string[]) => spawnSync('node', [CLI, ...args], { encoding: 'utf8', cwd: dir, env: { ...process.env, ...env } });

    const refused = inDir(['checkpoint', '--handoff-note', 'x']);
    expect(refused.status).toBe(1);
    expect(refused.stdout).toBe('');
    expect(refused.stderr).toContain('guesses hermes-sess-a');
    expect(refused.stderr).toContain('Pass --session hermes-sess-a only if it is yours.');

    const read = inDir(['resolve-session', '--format', 'json']);
    expect(read.status).toBe(0);
    expect(JSON.parse(read.stdout)).toMatchObject({ sessionId: 'hermes-sess-a', project: 'P0077' });
    expect(JSON.parse(read.stdout).source).toMatch(/^guess: /);
  });

  it('directive cites TIM session binding', () => {
    const out = run(
      ['resolve-session', '--session', 'hermes-sess-a', '--cwd', dir, '--format', 'directive'],
      { TIM_DB_PATH: dbPath },
    );
    expect(out).toContain('TIM session bound');
    expect(out).toContain('tim_load_project(label="P0077")');
  });
});
