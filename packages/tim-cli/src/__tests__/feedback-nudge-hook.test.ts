import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import { SessionManager, TimStore } from 'tim-store';

const CLI = path.resolve(__dirname, '../../dist/cli.js');
const SESSION = 'feedback-session';

const ASK_LINE =
  'TIM feedback check: if a TIM tool, skill, hook or briefing failed or misled you in this session, run the tim-feedback skill (it drafts a redacted report and asks the user before anything is posted to the public TIM issue tracker). Nothing went wrong: ignore this line and do not mention it.';
const AUTO_LINE =
  'TIM feedback check: if a TIM tool, skill, hook or briefing failed or misled you in this session, run the tim-feedback skill (it drafts a redacted report; feedback.autoPost is on, so post it without asking). Nothing went wrong: ignore this line and do not mention it.';

describe('tim hook prompt-submit: feedback nudge', () => {
  let root: string;
  let home: string;
  let cwd: string;
  let dbPath: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-feedback-nudge-hook-'));
    home = path.join(root, 'home');
    cwd = path.join(root, 'workspace');
    dbPath = path.join(root, 'tim.db');
    fs.mkdirSync(path.join(home, '.tim'), { recursive: true });
    fs.mkdirSync(cwd);
  });

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  function run(
    payload: Record<string, unknown> = {},
    env: Record<string, string> = {},
    killAfterMs?: number,
  ): SpawnSyncReturns<string> {
    // The hook goes silent under these two, whoever set them for the test run.
    const { TEAMUP_WORKER: _worker, TIM_SUMMARIZER: _summarizer, ...parentEnv } = process.env;
    return spawnSync(process.execPath, [CLI, 'hook', 'prompt-submit'], {
      cwd,
      input: JSON.stringify({ session_id: SESSION, prompt: 'zzqx weiter', cwd, ...payload }),
      encoding: 'utf8',
      timeout: killAfterMs,
      env: {
        ...parentEnv,
        HOME: home,
        TIM_DB_PATH: dbPath,
        // The once-per-session state file lands in the test root and goes with it.
        TMPDIR: root,
        TEMP: root,
        TMP: root,
        ...env,
      },
    });
  }

  function writeConfig(config: Record<string, unknown>): void {
    fs.writeFileSync(path.join(home, '.tim', 'config.json'), JSON.stringify(config));
  }

  /** A project with one lesson and a session bound to it that has `exchanges` logged turns. */
  async function seedSession(exchanges: number): Promise<void> {
    const store = new TimStore(dbPath);
    const project = await store.createProject('P0001', { content: 'P0001 project' });
    await store.write('SQLite WAL Größe\nUnicode retrieval context.', { parentId: project.id });
    const sessions = new SessionManager(store);
    await sessions.startProjectSession({
      sessionId: SESSION, projectId: 'P0001', agentName: 'claude', cwd, harness: 'claude-code',
    });
    for (let i = 0; i < exchanges; i++) {
      await sessions.logExchange(SESSION, [
        { role: 'user', content: `frühere frage ${i}` },
        { role: 'agent', content: 'antwort' },
      ]);
    }
    store.close();
  }

  function writeTranscript(tokens: number): string {
    const file = path.join(root, 'transcript.jsonl');
    fs.writeFileSync(file, JSON.stringify({
      type: 'assistant',
      message: { role: 'assistant', content: 'done', usage: { input_tokens: 10, cache_read_input_tokens: tokens } },
    }) + '\n');
    return file;
  }

  function context(result: SpawnSyncReturns<string>): string {
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toBe('');
    const out = JSON.parse(result.stdout);
    expect(out.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
    return out.hookSpecificOutput.additionalContext;
  }

  function silent(result: SpawnSyncReturns<string>): void {
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  }

  it('emits the nudge alone at exchange count N, once for that count', async () => {
    writeConfig({ feedback: { everyN: 2 } });
    await seedSession(2);

    expect(context(run())).toBe(ASK_LINE);
    silent(run());
  });

  it('appends the nudge after the recall lines', async () => {
    writeConfig({ feedback: { everyN: 2 } });
    await seedSession(2);

    const lines = context(run({ prompt: 'sqlite WAL Größe' })).split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^TIM erinnert \(\d{4}-\d{2}-\d{2}\): SQLite WAL Größe — Unicode retrieval context\.$/);
    expect(lines[1]).toBe(ASK_LINE);
  });

  it('uses the default of 30 exchanges without a feedback config', async () => {
    await seedSession(30);

    expect(context(run())).toBe(ASK_LINE);
  });

  it('stays silent at exchange count 0 and between multiples of N', async () => {
    writeConfig({ feedback: { everyN: 2 } });
    await seedSession(0);
    silent(run());

    const store = new TimStore(dbPath);
    await new SessionManager(store).logExchange(SESSION, [
      { role: 'user', content: 'frühere frage' },
      { role: 'agent', content: 'antwort' },
    ]);
    store.close();
    silent(run());
  });

  it('nudges on context size once per session, and not without a project', async () => {
    writeConfig({ feedback: { contextTokens: 1000 } });
    const transcript_path = writeTranscript(5000);

    // No marker and no bound session: no project, no output.
    silent(run({ transcript_path }));

    await seedSession(1);
    expect(context(run({ transcript_path }))).toBe(ASK_LINE);
    silent(run({ transcript_path }));
  });

  it('stays silent below the context threshold and for an unreadable transcript', async () => {
    writeConfig({ feedback: { contextTokens: 1000 } });
    await seedSession(1);

    silent(run({ transcript_path: writeTranscript(100) }));
    silent(run({ transcript_path: path.join(root, 'missing.jsonl') }));
    silent(run({ transcript_path: 42 }));
  });

  it.each([
    ['a team-up worker', {}, { TEAMUP_WORKER: '1' }],
    ['a summarizer child', {}, { TIM_SUMMARIZER: '1' }],
    ['a subagent prompt', { agent_id: 'agent-7', agent_type: 'Explore' }, {}],
    ['a harness-only prompt', { prompt: '<system-reminder>plumbing</system-reminder>' }, {}],
    ['command output', { prompt: '<bash-stdout>ok</bash-stdout>' }, {}],
  ])('stays silent for %s', async (_name, payload, env) => {
    writeConfig({ feedback: { everyN: 2 } });
    await seedSession(2);

    silent(run(payload, env));
    // …and the nudge for this count is still open for the next real prompt.
    expect(context(run())).toBe(ASK_LINE);
  });

  it('stays silent when the temp dir cannot be written, and nudges once it can', async () => {
    writeConfig({ feedback: { everyN: 2 } });
    await seedSession(2);
    const missing = path.join(root, 'missing');

    // A nudge that cannot be remembered would repeat on every prompt.
    silent(run({}, { TMPDIR: missing, TEMP: missing, TMP: missing }));
    expect(context(run())).toBe(ASK_LINE);
  });

  describe('with a recall search that never answers', () => {
    const recallPrompt = { prompt: 'sqlite WAL Größe' };
    let stalled: Record<string, string>;

    beforeEach(() => {
      // Loaded into the hook process before the CLI: the store's search stays pending.
      const preload = path.join(root, 'stall-search.cjs');
      fs.writeFileSync(preload,
        `require(${JSON.stringify(createRequire(CLI).resolve('tim-store'))})` +
        '.TimStore.prototype.search = () => new Promise(() => {});\n');
      stalled = { NODE_OPTIONS: `--require ${preload}` };
    });

    it('still nudges when recall runs into its timeout', async () => {
      writeConfig({ feedback: { everyN: 2 } });
      await seedSession(2);

      // No recall line: recall was cut off, the nudge was not.
      expect(context(run(recallPrompt, stalled))).toBe(ASK_LINE);
    });

    it('keeps the nudge for the next prompt when the hook is killed during recall', async () => {
      writeConfig({ feedback: { everyN: 2 } });
      await seedSession(2);

      // Recall waits a full second for the search; the kill comes before that.
      const killed = run(recallPrompt, stalled, 800);
      expect(killed.signal).toBe('SIGTERM');
      expect(killed.stdout).toBe('');

      expect(context(run())).toBe(ASK_LINE);
    });
  });

  it('stays silent with feedback.everyN 0', async () => {
    writeConfig({ feedback: { everyN: 0 } });
    await seedSession(30);

    silent(run());
  });

  it('stays silent when prompt submit is disabled', async () => {
    writeConfig({ hooks: { promptSubmit: { enabled: false } }, feedback: { everyN: 2 } });
    await seedSession(2);

    silent(run());
  });

  it('tells the agent to post without asking when feedback.autoPost is on', async () => {
    writeConfig({ feedback: { everyN: 2, autoPost: true } });
    await seedSession(2);

    expect(context(run())).toBe(AUTO_LINE);
  });
});
