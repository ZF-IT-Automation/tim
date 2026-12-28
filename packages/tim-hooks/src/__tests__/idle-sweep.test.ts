import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { maybeSpawnSummarizer, sweepIdleSessions } from '../session-hooks.js';
import { readSummarizerHealth, summarizerHealthLines } from '../summarizer-health.js';
import { writeMarker, releaseLock } from '../marker.js';
import { runCheckpointWithSummarizerSpawn, runSessionEnd } from '../checkpoint.js';
import {
  TimStore,
  SessionManager,
  computeMemoryHealth,
  findChildByKind,
  KIND_SUMMARY_ROOT,
  recordSummaryFailure,
  SUMMARY_RETRY_MS,
} from 'tim-store';

const TEST_ROOT = path.join(os.tmpdir(), 'tim-idle-sweep');

function backdateSessionExchanges(store: TimStore, sessionId: string, iso: string): void {
  const db = store.getDb();
  db.prepare(`
    UPDATE entries SET created_at = ?, updated_at = ?
    WHERE id IN (
      WITH RECURSIVE sub AS (
        SELECT id FROM entries WHERE parent_id = ?
        UNION ALL
        SELECT e.id FROM entries e INNER JOIN sub ON e.parent_id = sub.id
      )
      SELECT id FROM sub
      UNION SELECT id FROM entries WHERE id = ?
    )
  `).run(iso, iso, sessionId, sessionId);
}

async function startSession(
  sessions: SessionManager,
  store: TimStore,
  opts: {
    sessionId: string;
    projectId: string;
    cwd: string;
    batchSize?: number;
    exchanges?: number;
    backdateTo?: string;
  },
): Promise<void> {
  const { sessionId, projectId, cwd, batchSize = 2, exchanges = 2, backdateTo } = opts;
  await sessions.startProjectSession({
    sessionId,
    projectId,
    agentName: 'test',
    cwd,
    harness: 'codex',
    batchSize,
  });
  const turns: Array<{ role: 'user' | 'agent'; content: string }> = [];
  for (let i = 0; i < exchanges; i++) {
    turns.push({ role: 'user', content: `q${i}` });
    turns.push({ role: 'agent', content: `a${i}` });
  }
  if (turns.length) await sessions.logExchange(sessionId, turns);
  if (backdateTo) backdateSessionExchanges(store, sessionId, backdateTo);
}

describe('sweepIdleSessions (criteria 5–9, 13)', () => {
  let store: TimStore;
  let sessions: SessionManager;

  beforeEach(async () => {
    fs.mkdirSync(TEST_ROOT, { recursive: true });
    store = new TimStore(':memory:');
    sessions = new SessionManager(store);
    await store.createProject('P0100');
  });

  afterEach(() => {
    store.close();
  });

  it('criterion 5–8: spawns for idle sessions with an existing cwd, marker or not', async () => {
    const idleDir = fs.mkdtempSync(path.join(TEST_ROOT, 'idle-'));
    const freshDir = fs.mkdtempSync(path.join(TEST_ROOT, 'fresh-'));
    const noMarkerDir = fs.mkdtempSync(path.join(TEST_ROOT, 'nomarker-'));
    const missingDir = path.join(TEST_ROOT, 'gone-dir');

    writeMarker(idleDir, { project: 'P0100' });
    writeMarker(freshDir, { project: 'P0100' });

    const old = '2026-01-01T10:00:00.000Z';
    const recent = '2026-08-12T16:10:00.000Z';
    const now = () => new Date('2026-08-12T16:20:00.000Z').getTime();

    await startSession(sessions, store, {
      sessionId: 'idle-s',
      projectId: 'P0100',
      cwd: idleDir,
      backdateTo: old,
    });
    await startSession(sessions, store, {
      sessionId: 'fresh-s',
      projectId: 'P0100',
      cwd: freshDir,
      backdateTo: recent,
    });
    await startSession(sessions, store, {
      sessionId: 'nomarker-s',
      projectId: 'P0100',
      cwd: noMarkerDir,
      backdateTo: old,
    });
    await startSession(sessions, store, {
      sessionId: 'missing-s',
      projectId: 'P0100',
      cwd: missingDir,
      backdateTo: old,
    });

    const spawn = vi.fn();
    const results = await sweepIdleSessions(store, { spawn, now, idleMinutes: 15 });

    // A bound session needs no marker in its cwd (follow the work).
    expect(spawn).toHaveBeenCalledTimes(2);
    const spawned = results.filter(r => r.reason === 'spawned').map(r => r.sessionId).sort();
    expect(spawned).toEqual(['idle-s', 'nomarker-s']);

    const errors = store.getDb().prepare(
      `SELECT error FROM error_log WHERE tool = 'idle_sweep'`,
    ).all() as Array<{ error: string }>;
    expect(errors).toHaveLength(1);
    expect(errors[0]!.error).toContain('does not exist');
  });

  it('criterion 9: caps spawns at maxSpawnsPerPass across distinct cwds', async () => {
    const dirs: string[] = [];
    for (let i = 0; i < 6; i++) {
      const d = fs.mkdtempSync(path.join(TEST_ROOT, `cap-${i}-`));
      writeMarker(d, { project: 'P0100' });
      dirs.push(d);
      await startSession(sessions, store, {
        sessionId: `cap-s${i}`,
        projectId: 'P0100',
        cwd: d,
        backdateTo: '2026-01-01T10:00:00.000Z',
      });
    }

    const spawn = vi.fn();
    const now = () => new Date('2026-08-12T16:20:00.000Z').getTime();
    await sweepIdleSessions(store, { spawn, now, idleMinutes: 15, maxSpawnsPerPass: 3 });
    expect(spawn).toHaveBeenCalledTimes(3);
  });

  it('criterion 9: same cwd yields one spawn and one locked per pass', async () => {
    const sharedDir = fs.mkdtempSync(path.join(TEST_ROOT, 'shared-'));
    writeMarker(sharedDir, { project: 'P0100' });
    const old = '2026-01-01T10:00:00.000Z';
    const now = () => new Date('2026-08-12T16:20:00.000Z').getTime();

    await startSession(sessions, store, {
      sessionId: 'lock-a',
      projectId: 'P0100',
      cwd: sharedDir,
      backdateTo: old,
    });
    await startSession(sessions, store, {
      sessionId: 'lock-b',
      projectId: 'P0100',
      cwd: sharedDir,
      backdateTo: old,
    });

    const spawn = vi.fn();
    const first = await sweepIdleSessions(store, { spawn, now, idleMinutes: 15 });
    expect(spawn).toHaveBeenCalledOnce();
    const reasons = first.map(r => r.reason);
    expect(reasons).toContain('spawned');
    expect(reasons).toContain('locked');

    releaseLock(sharedDir);
    const spawn2 = vi.fn();
    await sweepIdleSessions(store, { spawn: spawn2, now, idleMinutes: 15 });
    expect(spawn2).toHaveBeenCalledOnce();
  });

  it('spawns for idle session with partial batch coverage (seq 3–4 after seq 1–2 summary)', async () => {
    const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'partial-'));
    writeMarker(dir, { project: 'P0100' });
    const old = '2026-01-01T10:00:00.000Z';
    const now = () => new Date('2026-08-12T16:20:00.000Z').getTime();

    await sessions.startProjectSession({
      sessionId: 'partial-s',
      projectId: 'P0100',
      agentName: 'test',
      cwd: dir,
      harness: 'codex',
      batchSize: 5,
    });
    await sessions.logExchange('partial-s', [
      { role: 'user', content: 'Q1' },
      { role: 'agent', content: 'A1' },
      { role: 'user', content: 'Q2' },
      { role: 'agent', content: 'A2' },
    ]);
    await sessions.writeBatchSummary('partial-s', 1, 'partial', { seqFrom: 1, seqTo: 2 });
    await sessions.logExchange('partial-s', [
      { role: 'user', content: 'Q3' },
      { role: 'agent', content: 'A3' },
      { role: 'user', content: 'Q4' },
      { role: 'agent', content: 'A4' },
    ]);
    backdateSessionExchanges(store, 'partial-s', old);

    const spawn = vi.fn();
    const results = await sweepIdleSessions(store, { spawn, now, idleMinutes: 15 });

    expect(spawn).toHaveBeenCalledOnce();
    expect(spawn.mock.calls[0][0]).toMatchObject({ sessionId: 'partial-s', cwd: dir });
    expect(results.some(r => r.sessionId === 'partial-s' && r.reason === 'spawned')).toBe(true);
  });

  it('does not spawn for idle session when partial batch is fully covered', async () => {
    const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'covered-'));
    writeMarker(dir, { project: 'P0100' });
    const old = '2026-01-01T10:00:00.000Z';
    const now = () => new Date('2026-08-12T16:20:00.000Z').getTime();

    await sessions.startProjectSession({
      sessionId: 'covered-s',
      projectId: 'P0100',
      agentName: 'test',
      cwd: dir,
      harness: 'codex',
      batchSize: 5,
    });
    await sessions.logExchange('covered-s', [
      { role: 'user', content: 'Q1' },
      { role: 'agent', content: 'A1' },
      { role: 'user', content: 'Q2' },
      { role: 'agent', content: 'A2' },
    ]);
    await sessions.writeBatchSummary('covered-s', 1, 'done', { seqFrom: 1, seqTo: 2 });
    backdateSessionExchanges(store, 'covered-s', old);

    const spawn = vi.fn();
    const results = await sweepIdleSessions(store, { spawn, now, idleMinutes: 15 });

    expect(spawn).not.toHaveBeenCalled();
    expect(results.some(r => r.sessionId === 'covered-s' && r.reason === 'no-pending')).toBe(true);
  });

  it('criterion 13: sweep spawn does not write checkpoint or change handoff note', async () => {
    const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'c13-'));
    writeMarker(dir, { project: 'P0100' });
    await startSession(sessions, store, {
      sessionId: 'c13-s',
      projectId: 'P0100',
      cwd: dir,
      backdateTo: '2026-01-01T10:00:00.000Z',
    });

    const summaryRoot = await findChildByKind(store, 'c13-s', KIND_SUMMARY_ROOT);
    if (summaryRoot) {
      await store.update(summaryRoot.id, {
        metadata: { ...summaryRoot.metadata, handoff_note: 'keep-me' },
      });
    }

    const projectBefore = await store.read('P0100');
    const spawn = vi.fn();
    const now = () => new Date('2026-08-12T16:20:00.000Z').getTime();
    await sweepIdleSessions(store, { spawn, now, idleMinutes: 15 });

    const checkpoints = store.getDb().prepare(
      `SELECT id FROM entries WHERE json_extract(metadata, '$.kind') = 'checkpoint'`,
    ).all();
    expect(checkpoints).toHaveLength(0);

    const rootAfter = await findChildByKind(store, 'c13-s', KIND_SUMMARY_ROOT);
    expect(rootAfter?.metadata.handoff_note).toBe('keep-me');

    const projectAfter = await store.read('P0100');
    expect(projectAfter?.content).toBe(projectBefore?.content);
  });
});

describe('sweepIdleSessions (criterion 10 — attempt cap)', () => {
  let store: TimStore;
  let sessions: SessionManager;

  beforeEach(async () => {
    fs.mkdirSync(TEST_ROOT, { recursive: true });
    store = new TimStore(':memory:');
    sessions = new SessionManager(store);
    await store.createProject('P0100');
  });

  afterEach(() => {
    store.close();
  });

  it('retries three times then skips without an error-log entry', async () => {
    const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'c10-'));
    writeMarker(dir, { project: 'P0100' });
    await startSession(sessions, store, {
      sessionId: 'strike-s',
      projectId: 'P0100',
      cwd: dir,
      backdateTo: '2026-01-01T10:00:00.000Z',
    });

    const now = () => new Date('2026-08-12T16:20:00.000Z').getTime();
    const spawn = vi.fn();

    for (let pass = 0; pass < 3; pass++) {
      releaseLock(dir);
      await sweepIdleSessions(store, { spawn, now, idleMinutes: 15, maxAttempts: 3 });
    }
    expect(spawn).toHaveBeenCalledTimes(3);

    releaseLock(dir);
    const fourth = await sweepIdleSessions(store, { spawn, now, idleMinutes: 15, maxAttempts: 3 });
    expect(spawn).toHaveBeenCalledTimes(3);
    expect(fourth.some(r => r.sessionId === 'strike-s' && r.reason === 'exhausted')).toBe(true);

    const exhaustedErrors = store.getDb().prepare(
      `SELECT error, session_id FROM error_log WHERE tool = 'idle_sweep' AND error LIKE '%exhausted%'`,
    ).all() as Array<{ error: string; session_id: string }>;
    expect(exhaustedErrors).toHaveLength(0);
    const marked = await store.read('strike-s');
    expect(marked?.metadata.summary_skipped).toMatchObject({ reason: 'exhausted' });

    releaseLock(dir);
    await sweepIdleSessions(store, { spawn, now, idleMinutes: 15, maxAttempts: 3 });
    const exhaustedAgain = store.getDb().prepare(
      `SELECT error FROM error_log WHERE tool = 'idle_sweep' AND error LIKE '%exhausted%'`,
    ).all();
    expect(exhaustedAgain).toHaveLength(0);
  });

  it('persists an exhausted skip once so health counts it skipped, not pending', async () => {
    const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'c10-skip-'));
    const freshDir = fs.mkdtempSync(path.join(TEST_ROOT, 'c10-fresh-'));
    writeMarker(dir, { project: 'P0100' });
    writeMarker(freshDir, { project: 'P0100' });
    await startSession(sessions, store, {
      sessionId: 'skip-s',
      projectId: 'P0100',
      cwd: dir,
      backdateTo: '2026-01-01T10:00:00.000Z',
    });
    await startSession(sessions, store, {
      sessionId: 'still-s',
      projectId: 'P0100',
      cwd: freshDir,
      backdateTo: '2026-08-12T16:10:00.000Z',
    });

    const now = () => new Date('2026-08-12T16:20:00.000Z').getTime();
    const spawn = vi.fn();
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (let pass = 0; pass < 3; pass++) {
        releaseLock(dir);
        await sweepIdleSessions(store, { spawn, now, idleMinutes: 15, maxAttempts: 3 });
      }
      expect(spawn).toHaveBeenCalledTimes(3);

      releaseLock(dir);
      const fourth = await sweepIdleSessions(store, { spawn, now, idleMinutes: 15, maxAttempts: 3 });
      expect(spawn).toHaveBeenCalledTimes(3);
      expect(fourth.some(r => r.sessionId === 'skip-s' && r.reason === 'exhausted')).toBe(true);

      const session = await store.read('skip-s');
      expect(session?.metadata.summary_skipped).toEqual({
        reason: 'exhausted',
        at: expect.any(String),
        exchanges: 2,
      });
      const exhaustedErrors = store.getDb().prepare(
        `SELECT error FROM error_log WHERE tool = 'idle_sweep' AND error LIKE '%exhausted%'`,
      ).all();
      expect(exhaustedErrors).toHaveLength(0);
      const skipLogs = info.mock.calls.filter(c => String(c[0]).includes('summary skipped'));
      expect(skipLogs).toHaveLength(1);

      releaseLock(dir);
      const fifth = await sweepIdleSessions(store, { spawn, now, idleMinutes: 15, maxAttempts: 3 });
      expect(spawn).toHaveBeenCalledTimes(3);
      expect(fifth.some(r => r.sessionId === 'skip-s' && r.reason === 'skipped')).toBe(true);
      expect(info.mock.calls.filter(c => String(c[0]).includes('summary skipped'))).toHaveLength(1);

      const memory = await computeMemoryHealth(store);
      expect(memory.summaryCoverage.skippedSessionCount).toBe(1);
      expect(memory.summaryCoverage.sessionsWithPending).toBe(1);
      expect(memory.summaryCoverage.pendingExchangeCount).toBe(2);
      expect(memory.summaryCoverage.pendingRanges.some(r => r.sessionId === 'skip-s')).toBe(false);
    } finally {
      info.mockRestore();
    }
  });

  it('sweeps an exhausted session again once it logs a new exchange', async () => {
    const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'c10-grow-'));
    writeMarker(dir, { project: 'P0100' });
    await startSession(sessions, store, {
      sessionId: 'grow-s',
      projectId: 'P0100',
      cwd: dir,
      backdateTo: '2026-01-01T10:00:00.000Z',
    });
    const now = () => new Date('2026-08-12T16:20:00.000Z').getTime();
    const spawn = vi.fn();
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (let pass = 0; pass < 4; pass++) {
        releaseLock(dir);
        await sweepIdleSessions(store, { spawn, now, idleMinutes: 15, maxAttempts: 3 });
      }
      expect((await store.read('grow-s'))?.metadata.summary_skipped).toBeDefined();

      await sessions.logExchange('grow-s', [
        { role: 'user', content: 'q-late' },
        { role: 'agent', content: 'a-late' },
      ]);
      backdateSessionExchanges(store, 'grow-s', '2026-01-01T10:00:00.000Z');
      releaseLock(dir);
      const after = await sweepIdleSessions(store, { spawn, now, idleMinutes: 15, maxAttempts: 3 });
      expect(after.some(r => r.sessionId === 'grow-s' && r.reason === 'skipped')).toBe(false);
      expect(spawn).toHaveBeenCalledTimes(4);
      expect((await store.read('grow-s'))?.metadata.summary_skipped).toBeUndefined();
    } finally {
      info.mockRestore();
    }
  });

  it('resets the counter when a summary is written', async () => {
    const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'c10-reset-'));
    writeMarker(dir, { project: 'P0100' });
    await startSession(sessions, store, {
      sessionId: 'reset-s',
      projectId: 'P0100',
      cwd: dir,
      batchSize: 2,
      exchanges: 4,
      backdateTo: '2026-01-01T10:00:00.000Z',
    });

    const now = () => new Date('2026-08-12T16:20:00.000Z').getTime();
    const spawn = vi.fn();

    releaseLock(dir);
    await sweepIdleSessions(store, { spawn, now, idleMinutes: 15, maxAttempts: 3 });
    expect(spawn).toHaveBeenCalledTimes(1);

    releaseLock(dir);
    await sweepIdleSessions(store, { spawn, now, idleMinutes: 15, maxAttempts: 3 });
    expect(spawn).toHaveBeenCalledTimes(2);

    let session = await store.read('reset-s');
    expect(session?.metadata.sweep_attempts).toBe(1);

    await sessions.writeBatchSummary('reset-s', 1, 'recovered', { seqFrom: 1, seqTo: 2 });

    releaseLock(dir);
    await sweepIdleSessions(store, { spawn, now, idleMinutes: 15, maxAttempts: 3 });
    expect(spawn).toHaveBeenCalledTimes(3);

    session = await store.read('reset-s');
    expect(session?.metadata.sweep_attempts ?? 0).toBe(0);
    expect(session?.metadata.sweep_batches_at_spawn).toBe(1);
  });

  it('session end and checkpoint still spawn after sweep gives up', async () => {
    const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'c10-hooks-'));
    writeMarker(dir, { project: 'P0100' });
    await startSession(sessions, store, {
      sessionId: 'hooks-s',
      projectId: 'P0100',
      cwd: dir,
      batchSize: 5,
      exchanges: 2,
      backdateTo: '2026-01-01T10:00:00.000Z',
    });

    const now = () => new Date('2026-08-12T16:20:00.000Z').getTime();
    const sweepSpawn = vi.fn();
    for (let pass = 0; pass < 3; pass++) {
      releaseLock(dir);
      await sweepIdleSessions(store, {
        spawn: sweepSpawn,
        now,
        idleMinutes: 15,
        maxAttempts: 3,
      });
    }
    releaseLock(dir);
    await sweepIdleSessions(store, {
      spawn: sweepSpawn,
      now,
      idleMinutes: 15,
      maxAttempts: 3,
    });
    expect(sweepSpawn).toHaveBeenCalledTimes(3);

    const endSpawn = vi.fn();
    releaseLock(dir);
    await runSessionEnd(store, 'hooks-s', { env: { TIM_CWD: dir }, spawn: endSpawn });
    expect(endSpawn).toHaveBeenCalledOnce();

    const checkpointSpawn = vi.fn();
    releaseLock(dir);
    await runCheckpointWithSummarizerSpawn(store, 'hooks-s', dir, { spawn: checkpointSpawn });
    expect(checkpointSpawn).toHaveBeenCalledOnce();
  });
});

describe('sweepIdleSessions — summarizer watch', () => {
  let store: TimStore;
  let sessions: SessionManager;
  let healthFile: string;

  beforeEach(async () => {
    fs.mkdirSync(TEST_ROOT, { recursive: true });
    store = new TimStore(':memory:');
    sessions = new SessionManager(store);
    await store.createProject('P0100');
    healthFile = path.join(fs.mkdtempSync(path.join(TEST_ROOT, 'health-')), 'h.json');
  });

  afterEach(() => {
    store.close();
  });

  it('counts exhausted sessions as stale and alerts once per outage and once on recovery', async () => {
    const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'watch-'));
    writeMarker(dir, { project: 'P0100' });
    await startSession(sessions, store, {
      sessionId: 'watch-s', projectId: 'P0100', cwd: dir, backdateTo: '2026-01-01T10:00:00.000Z',
    });
    let nowMs = new Date('2026-08-12T16:20:00.000Z').getTime();
    const now = () => nowMs;
    const send = vi.fn(async () => true);
    const health = { file: healthFile, alertCommand: ['alert'], send };
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      for (let pass = 0; pass < 5; pass++) {
        releaseLock(dir);
        await sweepIdleSessions(store, { spawn: vi.fn(), now, health });
      }
    } finally {
      info.mockRestore();
    }
    expect((await store.read('watch-s'))?.metadata.summary_skipped).toMatchObject({ reason: 'exhausted' });
    const h = readSummarizerHealth(healthFile)!;
    expect(h).toMatchObject({ staleSessions: 1, staleExchanges: 2, alerted: true });
    expect(send).toHaveBeenCalledOnce();
    expect(String(send.mock.calls[0]![1])).toContain('failing');

    // The outage clears: the session is summarized by hand.
    await store.update('watch-s', { metadata: { summary_skipped: null } });
    await sweepIdleSessions(store, {
      spawn: vi.fn(), now, health: { ...health, staleMinutes: 60 * 24 * 365 },
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(String(send.mock.calls[1]![1])).toContain('recovered');
    expect(readSummarizerHealth(healthFile)).toMatchObject({ staleSessions: 0, alerted: false });

    // A failed send is retried on the next pass.
    nowMs += 1;
    const failing = vi.fn(async () => false);
    await sweepIdleSessions(store, { spawn: vi.fn(), now, health: { ...health, send: failing } });
    await sweepIdleSessions(store, { spawn: vi.fn(), now, health: { ...health, send: failing } });
    expect(failing).toHaveBeenCalledTimes(2);
    expect(readSummarizerHealth(healthFile)!.alerted).toBe(false);
  });

  it('retries an exhausted mark after six hours', async () => {
    const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'retry-'));
    writeMarker(dir, { project: 'P0100' });
    await startSession(sessions, store, {
      sessionId: 'retry-s', projectId: 'P0100', cwd: dir, backdateTo: '2026-01-01T10:00:00.000Z',
    });
    await store.update('retry-s', {
      metadata: {
        summary_skipped: { reason: 'exhausted', at: '2026-08-12T12:00:00.000Z', exchanges: 2 },
        sweep_attempts: 3,
      },
    });
    const spawn = vi.fn();
    const early = await sweepIdleSessions(store, {
      spawn, now: () => new Date('2026-08-12T17:00:00.000Z').getTime(),
    });
    expect(early.find(r => r.sessionId === 'retry-s')?.reason).toBe('skipped');
    expect(spawn).not.toHaveBeenCalled();

    await sweepIdleSessions(store, { spawn, now: () => new Date('2026-08-12T18:30:00.000Z').getTime() });
    expect(spawn).toHaveBeenCalledOnce();
    const meta = (await store.read('retry-s'))!.metadata;
    expect(meta.summary_skipped ?? null).toBeNull();
  });

  it('measures the whole backlog even after the spawn budget is spent', async () => {
    for (let i = 0; i < 5; i++) {
      const d = fs.mkdtempSync(path.join(TEST_ROOT, `budget-${i}-`));
      writeMarker(d, { project: 'P0100' });
      await startSession(sessions, store, {
        sessionId: `budget-${i}`, projectId: 'P0100', cwd: d, backdateTo: '2026-01-01T10:00:00.000Z',
      });
    }
    const spawn = vi.fn();
    await sweepIdleSessions(store, {
      spawn,
      now: () => new Date('2026-08-12T16:20:00.000Z').getTime(),
      maxSpawnsPerPass: 2,
      health: { file: healthFile },
    });
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(readSummarizerHealth(healthFile)).toMatchObject({ staleSessions: 5, staleExchanges: 10 });
  });
});

describe('summarizerHealthLines', () => {
  const base = {
    checkedAt: '2026-08-12T16:00:00.000Z', staleSessions: 0, staleExchanges: 0,
    oldestIdleSince: null, lastFail: null, alerted: false,
  };
  const at = (iso: string) => new Date(iso).getTime();

  it('is silent when healthy and fresh', () => {
    expect(summarizerHealthLines(base, 20, at('2026-08-12T16:10:00.000Z'))).toEqual([]);
    expect(summarizerHealthLines(null, 20)).toEqual([]);
  });

  it('warns about a dead sweeper and about stale exchanges', () => {
    expect(summarizerHealthLines(base, 20, at('2026-08-12T17:00:00.000Z'))[0]).toContain('has not run for 60 min');
    const lines = summarizerHealthLines(
      { ...base, staleSessions: 2, staleExchanges: 7, lastFail: 'FAIL codex: spawn node ENOENT' },
      20,
      at('2026-08-12T16:05:00.000Z'),
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('7 exchange(s) in 2 session(s)');
    expect(lines[0]).toContain('spawn node ENOENT');
  });
});

describe('backoff after a failed summarizer run', () => {
  it('does not call the chain again on every turn, and retries after the pause', async () => {
    fs.mkdirSync(TEST_ROOT, { recursive: true });
    const dir = fs.mkdtempSync(path.join(TEST_ROOT, 'backoff-'));
    const store = new TimStore(':memory:');
    const sessions = new SessionManager(store);
    try {
      await store.createProject('P0100');
      await startSession(sessions, store, {
        sessionId: 'dead-s', projectId: 'P0100', cwd: dir, backdateTo: '2026-01-01T10:00:00.000Z',
      });
      await recordSummaryFailure(store, 'dead-s', 'claude/haiku: exit=1');
      const spawn = vi.fn();
      const opts = { spawn, sessionId: 'dead-s', batchFull: true };

      expect((await maybeSpawnSummarizer(store, dir, opts)).reason).toBe('backoff');
      const swept = await sweepIdleSessions(store, { spawn });
      expect(swept).toContainEqual({ sessionId: 'dead-s', reason: 'backoff' });
      expect(spawn).not.toHaveBeenCalled();

      const later = () => Date.now() + SUMMARY_RETRY_MS + 1;
      expect((await maybeSpawnSummarizer(store, dir, { ...opts, now: later })).reason).toBe('spawned');
    } finally {
      releaseLock(dir);
      store.close();
    }
  });
});
