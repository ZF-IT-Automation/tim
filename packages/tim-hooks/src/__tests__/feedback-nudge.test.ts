import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { TimStore, SessionManager } from 'tim-store';
import {
  getFeedbackAutoPost,
  getFeedbackContextTokens,
  getFeedbackEveryN,
} from '../cadence.js';
import {
  feedbackNudgeLine,
  feedbackStateFile,
  readContextTokens,
  runFeedbackNudge,
  shouldNudgeOnContext,
  shouldNudgeOnCount,
} from '../feedback-nudge.js';

const base = { dbPath: '/tmp/t.db', deviceId: 'd1' };

const ASK_LINE =
  'TIM feedback check: if a TIM tool, skill, hook or briefing failed or misled you in this session, run the tim-feedback skill (it drafts a redacted report and asks the user before anything is posted to the public TIM issue tracker). Nothing went wrong: ignore this line and do not mention it.';
const AUTO_LINE =
  'TIM feedback check: if a TIM tool, skill, hook or briefing failed or misled you in this session, run the tim-feedback skill (it drafts a redacted report; feedback.autoPost is on, so post it without asking). Nothing went wrong: ignore this line and do not mention it.';

function assistant(usage: Record<string, unknown> | undefined, extra: Record<string, unknown> = {}) {
  return {
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'text', text: 'answer' }], ...(usage && { usage }) },
    ...extra,
  };
}

function usage(input: number, created: number, read: number) {
  return {
    input_tokens: input,
    cache_creation_input_tokens: created,
    cache_read_input_tokens: read,
    output_tokens: 999_999,
  };
}

describe('feedback config getters', () => {
  it('default to 30 exchanges, 120000 tokens and asking before a post', () => {
    expect(getFeedbackEveryN(base)).toBe(30);
    expect(getFeedbackContextTokens(base)).toBe(120_000);
    expect(getFeedbackAutoPost(base)).toBe(false);
  });

  it('take configured values', () => {
    const config = { ...base, feedback: { everyN: 10, contextTokens: 50_000, autoPost: true } };
    expect(getFeedbackEveryN(config)).toBe(10);
    expect(getFeedbackContextTokens(config)).toBe(50_000);
    expect(getFeedbackAutoPost(config)).toBe(true);
  });

  it('read zero or less as off', () => {
    expect(getFeedbackEveryN({ ...base, feedback: { everyN: 0 } })).toBe(0);
    expect(getFeedbackEveryN({ ...base, feedback: { everyN: -5 } })).toBe(0);
    expect(getFeedbackContextTokens({ ...base, feedback: { contextTokens: 0 } })).toBe(0);
    expect(getFeedbackContextTokens({ ...base, feedback: { contextTokens: -1 } })).toBe(0);
  });

  it.each(['30', null, Number.NaN, Number.POSITIVE_INFINITY, 2.5])('fall back to the default for %s', value => {
    const feedback = { everyN: value, contextTokens: value === 2.5 ? 'x' : value, autoPost: 'yes' };
    const config = { ...base, feedback } as unknown as typeof base;
    expect(getFeedbackEveryN(config)).toBe(30);
    expect(getFeedbackContextTokens(config)).toBe(120_000);
    expect(getFeedbackAutoPost(config)).toBe(false);
  });
});

describe('feedback nudge triggers', () => {
  it('count trigger fires on each multiple of everyN, once per count', () => {
    expect(shouldNudgeOnCount(30, 30)).toBe(true);
    expect(shouldNudgeOnCount(60, 30, 30)).toBe(true);
    expect(shouldNudgeOnCount(30, 30, 30)).toBe(false);
    expect(shouldNudgeOnCount(29, 30)).toBe(false);
    expect(shouldNudgeOnCount(0, 30)).toBe(false);
    expect(shouldNudgeOnCount(30, 0)).toBe(false);
  });

  it('context trigger fires at the threshold, once', () => {
    expect(shouldNudgeOnContext(120_000, 120_000, false)).toBe(true);
    expect(shouldNudgeOnContext(119_999, 120_000, false)).toBe(false);
    expect(shouldNudgeOnContext(500_000, 120_000, true)).toBe(false);
    expect(shouldNudgeOnContext(null, 120_000, false)).toBe(false);
    expect(shouldNudgeOnContext(500_000, 0, false)).toBe(false);
  });

  it('words the line by feedback.autoPost', () => {
    expect(feedbackNudgeLine(false)).toBe(ASK_LINE);
    expect(feedbackNudgeLine(true)).toBe(AUTO_LINE);
  });
});

describe('readContextTokens', () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-feedback-transcript-'));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function transcript(lines: unknown[]): string {
    const file = path.join(dir, 'transcript.jsonl');
    fs.writeFileSync(file, lines.map(l => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
    return file;
  }

  it('sums the input side of the last main-thread assistant record', () => {
    const file = transcript([
      assistant(usage(1, 2, 3)),
      { type: 'user', message: { role: 'user', content: 'next' } },
      assistant(usage(10, 2_000, 100_000)),
    ]);
    expect(readContextTokens(file)).toBe(102_010);
  });

  it('ignores a sidechain record that follows the main record', () => {
    const file = transcript([
      assistant(usage(10, 2_000, 100_000)),
      assistant(usage(5, 5, 5), { isSidechain: true }),
    ]);
    expect(readContextTokens(file)).toBe(102_010);
  });

  it('skips records without usage and lines that are not JSON', () => {
    const file = transcript([
      assistant(usage(7, 0, 0)),
      assistant(undefined),
      '{"type":"assistant","message":{"usage":',
      'null',
    ]);
    expect(readContextTokens(file)).toBe(7);
  });

  it('counts a missing or non-numeric field as zero', () => {
    expect(readContextTokens(transcript([assistant({ input_tokens: 40, cache_read_input_tokens: 'many' })]))).toBe(40);
  });

  it('returns null when no record carries usage', () => {
    expect(readContextTokens(transcript([assistant(undefined), { type: 'user', message: { usage: usage(9, 9, 9) } }])))
      .toBeNull();
  });

  it('returns null for a file it cannot read', () => {
    expect(readContextTokens(path.join(dir, 'missing.jsonl'))).toBeNull();
    expect(readContextTokens(dir)).toBeNull();
    expect(readContextTokens('')).toBeNull();
  });

  it('reads only the tail of a long transcript', () => {
    const file = transcript([
      assistant(usage(1, 1, 1)),
      { type: 'user', message: { role: 'user', content: 'x'.repeat(4096) } },
      assistant(usage(2, 2, 2)),
    ]);
    // A window that starts inside the padding record sees the last record only.
    expect(readContextTokens(file, 1024)).toBe(6);
    // A window that ends inside the last record has no whole line left.
    expect(readContextTokens(file, 16)).toBeNull();
  });
});

describe('runFeedbackNudge', () => {
  let dir: string;
  let store: TimStore;
  let sessions: SessionManager;
  let sessionId: string;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-feedback-nudge-'));
    store = new TimStore(':memory:');
    sessions = new SessionManager(store);
    // The state file lives in os.tmpdir(): a fresh id per test keeps runs apart.
    sessionId = `feedback-${randomUUID()}`;
    await store.createProject('P0055');
    await sessions.startProjectSession({
      sessionId, projectId: 'P0055', agentName: 'a', cwd: dir, harness: 't',
    });
  });

  afterEach(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(feedbackStateFile(sessionId), { force: true });
  });

  async function logExchanges(n: number): Promise<void> {
    for (let i = 0; i < n; i++) {
      await sessions.logExchange(sessionId, [
        { role: 'user', content: `question ${randomUUID()}` },
        { role: 'agent', content: 'answer' },
      ]);
    }
  }

  function transcript(tokens: number): string {
    const file = path.join(dir, 'transcript.jsonl');
    fs.writeFileSync(file, JSON.stringify(assistant(usage(tokens, 0, 0))) + '\n');
    return file;
  }

  const everyTwo = { ...base, feedback: { everyN: 2 } };
  const nudge = (config: typeof base, extra: Record<string, unknown> = {}) =>
    runFeedbackNudge(store, config, { prompt: 'weiter', sessionId, ...extra });

  it('nudges at every everyN-th exchange, once per count', async () => {
    expect(await nudge(everyTwo)).toBeNull();
    await logExchanges(1);
    expect(await nudge(everyTwo)).toBeNull();
    await logExchanges(1);
    expect(await nudge(everyTwo)).toBe(ASK_LINE);
    // A second prompt before the next exchange is logged sees the same count.
    expect(await nudge(everyTwo)).toBeNull();
    expect(JSON.parse(fs.readFileSync(feedbackStateFile(sessionId), 'utf8'))).toEqual({ count: 2, context: false });
    await logExchanges(2);
    expect(await nudge(everyTwo)).toBe(ASK_LINE);
  });

  it('counts the exchanges of the session a harness id is an alias of', async () => {
    await logExchanges(2);
    const alias = `harness-${randomUUID()}`;
    store.upsertSessionAlias(alias, sessionId);
    try {
      expect(await nudge(everyTwo, { sessionId: alias })).toBe(ASK_LINE);
    } finally {
      fs.rmSync(feedbackStateFile(alias), { force: true });
    }
  });

  it('nudges once per session when the transcript reaches contextTokens', async () => {
    const config = { ...base, feedback: { contextTokens: 1000 } };
    expect(await nudge(config, { transcriptPath: transcript(999) })).toBeNull();
    expect(await nudge(config, { transcriptPath: transcript(1000) })).toBe(ASK_LINE);
    expect(await nudge(config, { transcriptPath: transcript(5000) })).toBeNull();
  });

  it('emits one line when both triggers hit, and remembers both', async () => {
    await logExchanges(2);
    const config = { ...base, feedback: { everyN: 2, contextTokens: 1000, autoPost: true } };
    expect(await nudge(config, { transcriptPath: transcript(1000) })).toBe(AUTO_LINE);
    expect(JSON.parse(fs.readFileSync(feedbackStateFile(sessionId), 'utf8'))).toEqual({ count: 2, context: true });
    expect(await nudge(config, { transcriptPath: transcript(1000) })).toBeNull();
  });

  it('stays silent with both triggers off', async () => {
    await logExchanges(2);
    const config = { ...base, feedback: { everyN: 0, contextTokens: 0 } };
    expect(await nudge(config, { transcriptPath: transcript(500_000) })).toBeNull();
  });

  it('stays silent for an unreadable transcript, a harness-only prompt and a missing session id', async () => {
    await logExchanges(2);
    expect(await nudge({ ...base, feedback: { everyN: 0 } }, { transcriptPath: path.join(dir, 'gone.jsonl') })).toBeNull();
    expect(await nudge(everyTwo, { prompt: '<system-reminder>plumbing</system-reminder>' })).toBeNull();
    expect(await nudge(everyTwo, { prompt: '<bash-stdout>ok</bash-stdout>' })).toBeNull();
    expect(await nudge(everyTwo, { sessionId: '' })).toBeNull();
    // None of them used up the nudge for this count.
    expect(await nudge(everyTwo)).toBe(ASK_LINE);
  });
});
