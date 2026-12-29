import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { TimStore, SessionManager, deriveCounters, deriveSessionCoverage, foldBatchSummaries } from 'tim-store';
import { formatProjectOutput } from 'tim-mcp';
import { loadConfig } from 'tim-core';
import type { LoadProjectResult } from 'tim-store';
import {
  maybeSpawnSummarizer,
  writeMarker,
  acquireLock,
  releaseLock,
} from 'tim-hooks';
import type { UnsummarizedBatch } from '../mcp-client.js';
import * as mcpClient from '../mcp-client.js';
import * as generateSummaryModule from '../generate-summary.js';
import { runSummarizerLoop, mergeProjectSummary } from '../summarize.js';

const TEST_ROOT = path.join(os.tmpdir(), 'tim-test-runs');
const SESSION_ID = 'sess-e2e';
const PROJECT_ID = 'P0063';

function seqRange(batch: UnsummarizedBatch): { seqFrom: number; seqTo: number } {
  const seqs = batch.exchanges.map(e => e.seq);
  return { seqFrom: Math.min(...seqs), seqTo: Math.max(...seqs) };
}

function batchSummaryNodes(result: LoadProjectResult): LoadProjectResult['children'] {
  return result.children.filter(c => c.metadata.kind === 'batch-summary');
}

async function logSixExchanges(sessions: SessionManager): Promise<void> {
  await sessions.logExchange(SESSION_ID, [
    { role: 'user', content: 'Q1' },
    { role: 'agent', content: 'A1' },
    { role: 'user', content: 'Q2' },
    { role: 'agent', content: 'A2' },
    { role: 'user', content: 'Q3' },
    { role: 'agent', content: 'A3' },
    { role: 'user', content: 'Q4' },
    { role: 'agent', content: 'A4' },
    { role: 'user', content: 'Q5' },
    { role: 'agent', content: 'A5' },
  ]);
  await sessions.logExchange(SESSION_ID, [{ role: 'user', content: 'Q6' }]);
}

function writeSessionMarker(dir: string, overrides: Partial<Parameters<typeof writeMarker>[1]> = {}): void {
  writeMarker(dir, {
    project: PROJECT_ID,
    session: SESSION_ID,
    exchanges: 0,
    batch_size: 5,
    batches_summarized: 0,
    ...overrides,
  });
}

// Only the three config accessors need faking. Replacing the whole module makes
// every later import from tim-core an undefined that fails somewhere unrelated —
// which is how adding one exported constant broke this file.
vi.mock('tim-core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('tim-core')>()),
  loadConfig: vi.fn(() => ({
    dbPath: ':memory:',
    deviceId: 'test',
    summarizer: { chain: [], timeout_sec: 5 },
  })),
  getTimDir: vi.fn(() => os.tmpdir()),
  getConfigPath: vi.fn(() => path.join(os.tmpdir(), 'config.json')),
}));

describe('pipeline e2e — happy path', () => {
  let store: TimStore;
  let sessions: SessionManager;
  let tmpCwd: string;

  beforeEach(async () => {
    fs.mkdirSync(TEST_ROOT, { recursive: true });
    tmpCwd = fs.mkdtempSync(path.join(TEST_ROOT, 'pipe-e2e-'));
    vi.stubEnv('TIM_MARKER_MAX_ROOT', tmpCwd);
    store = new TimStore(':memory:');
    sessions = new SessionManager(store);
    await store.createProject(PROJECT_ID);
    await sessions.startProjectSession({
      sessionId: SESSION_ID,
      projectId: PROJECT_ID,
      agentName: 'claude',
      cwd: tmpCwd,
      harness: 'claude-code',
      batchSize: 5,
    });
    writeSessionMarker(tmpCwd);
  });

  afterEach(() => {
    releaseLock(tmpCwd);
    store.close();
    fs.rmSync(tmpCwd, { recursive: true, force: true });
    vi.unstubAllEnvs();
  });

  it('session_log → batch-full → one summarizer write → load_project depth 3/4', async () => {
    const onBatchFull = vi.fn();
    sessions.setOnBatchFull(onBatchFull);
    await logSixExchanges(sessions);

    expect(onBatchFull).toHaveBeenCalledOnce();
    expect(onBatchFull.mock.calls[0][0]).toMatchObject({
      sessionId: SESSION_ID,
      batchIndex: 1,
    });

    const fakeSpawner = vi.fn();
    const spawnRes = await maybeSpawnSummarizer(store, tmpCwd, {
      batchFull: true,
      spawn: fakeSpawner,
    });
    expect(spawnRes).toMatchObject({ spawned: true, reason: 'spawned' });
    expect(fakeSpawner).toHaveBeenCalledOnce();
    const [req] = fakeSpawner.mock.calls[0]!;
    expect(req.sessionId).toBe(SESSION_ID);
    expect(req.cwd).toBe(tmpCwd);
    expect(req.logPath).toContain('summarizer.log');

    const batch = await sessions.showUnsummarized(SESSION_ID);
    expect(batch.batchIndex).toBe(1);
    expect(batch.exchanges.map(e => e.seq)).toEqual([1, 2, 3, 4, 5]);
    const { seqFrom, seqTo } = seqRange(batch);
    const summaryText = 'e2e batch-1 themes';
    await sessions.writeBatchSummary(SESSION_ID, batch.batchIndex, summaryText, { seqFrom, seqTo });

    const depth3 = (await store.loadProject(PROJECT_ID, { depth: 3, budget: 200 }))!;
    expect(batchSummaryNodes(depth3)).toHaveLength(0);

    const summaryRoot = depth3.children.find(c => c.metadata.kind === 'session-summary-root');
    expect(summaryRoot).toBeTruthy();
    // rollUpSession has no production caller — Summary node body stays empty at default depth
    expect(summaryRoot!.metadata.summary ?? '').toBe('');

    const depth4 = (await store.loadProject(PROJECT_ID, { depth: 4, budget: 200 }))!;
    const batches = batchSummaryNodes(depth4);
    expect(batches).toHaveLength(1);
    expect(batches[0]).toMatchObject({
      metadata: {
        kind: 'batch-summary',
        batch_index: 1,
        seq_from: 1,
        seq_to: 5,
      },
      content: summaryText,
    });
    expect(batches[0]!.tags).toEqual(expect.arrayContaining(['#session-summary', '#batch-summary']));

    const { batchesSummarized } = await deriveCounters(store, SESSION_ID);
    expect(batchesSummarized).toBe(1);
    const session = await store.read(SESSION_ID);
    expect(session!.metadata.batches_summarized).toBe(1);

    await sessions.writeBatchSummary(SESSION_ID, 1, 'duplicate attempt', { seqFrom: 1, seqTo: 5 });
    const summaryNode = (await store.getChildByKind(SESSION_ID, 'session-summary-root'))[0]!;
    const written = await store.getChildByKind(summaryNode.id, 'batch-summary');
    expect(written).toHaveLength(1);

    const out = formatProjectOutput(depth3, 200);
    expect(out).toMatch(/── Recent Sessions \(1\/1\) ──/);
    // The count comes from the session node's exchange_count, so it is the real one
    // even though rollUpSession has no production caller and the Summary node is empty.
    // With no summary text the renderer prints "(no summary)", never the sentinel title.
    expect(out).toMatch(/6 exchanges · \d{4}-\d{2}-\d{2}\n {4}\(no summary\)/);
    expect(summaryRoot!.metadata.summary ?? '').toBe('');
  });

  it('runSummarizerLoop orchestration writes no batch without a chain', async () => {
    await sessions.logExchange(SESSION_ID, [
      { role: 'user', content: 'Q1' },
      { role: 'agent', content: 'A1' },
      { role: 'user', content: 'Q2' },
      { role: 'agent', content: 'A2' },
    ]);

    const close = vi.fn();
    vi.spyOn(mcpClient, 'connectTimMcp').mockResolvedValue({ close } as never);
    vi.spyOn(mcpClient, 'callTimTool').mockImplementation(async (_client, tool, args) => {
      const a = args as Record<string, unknown>;
      if (tool === 'tim_show_unsummarized') {
        return sessions.showUnsummarized(a.sessionId as string);
      }
      if (tool === 'tim_write_batch_summary') {
        return sessions.writeBatchSummary(
          a.sessionId as string,
          a.batchIndex as number,
          a.summary as string,
          { seqFrom: a.seqFrom as number, seqTo: a.seqTo as number },
          a.tags as string[] | undefined,
        );
      }
      if (tool === 'tim_rollup_session_summary') {
        return sessions.rollUpSession(a.sessionId as string, async batches => foldBatchSummaries(batches as any));
      }
      throw new Error(`unexpected tool: ${tool}`);
    });

    const count = await runSummarizerLoop(SESSION_ID);
    expect(count).toBe(0);
    expect(close).toHaveBeenCalled();
    // Nothing new to condense: an existing rollup must not be rewritten.
    expect(mcpClient.callTimTool).not.toHaveBeenCalledWith(
      expect.anything(),
      'tim_rollup_session_summary',
      expect.anything(),
    );

    const depth4 = (await store.loadProject(PROJECT_ID, { depth: 4, budget: 200 }))!;
    expect(batchSummaryNodes(depth4)).toHaveLength(0);
    expect((await sessions.showUnsummarized(SESSION_ID)).exchanges).toHaveLength(2);
  });

  it('mergeProjectSummary surfaces text at depth 3', async () => {
    const loaded = (await store.loadProject(PROJECT_ID, { depth: 3 }))!;
    const newContent = mergeProjectSummary(loaded.project.content, 'aggregated project themes');
    await store.update(loaded.project.id, {
      title: loaded.project.title,
      content: newContent,
    });
    const reloaded = (await store.loadProject(PROJECT_ID, { depth: 3 }))!;
    const out = formatProjectOutput(reloaded, 200);
    expect(out).toContain('── Project Summary ──');
    expect(out).toContain('aggregated project themes');
  });
});

describe('pipeline e2e — edge cases', () => {
  let store: TimStore;
  let sessions: SessionManager;
  let tmpCwd: string;

  beforeEach(async () => {
    fs.mkdirSync(TEST_ROOT, { recursive: true });
    tmpCwd = fs.mkdtempSync(path.join(TEST_ROOT, 'pipe-edge-'));
    vi.stubEnv('TIM_MARKER_MAX_ROOT', tmpCwd);
    store = new TimStore(':memory:');
    sessions = new SessionManager(store);
    await store.createProject(PROJECT_ID);
  });

  afterEach(() => {
    releaseLock(tmpCwd);
    store.close();
    fs.rmSync(tmpCwd, { recursive: true, force: true });
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  async function startSession(batchSize: number, sessionId = SESSION_ID): Promise<void> {
    await sessions.startProjectSession({
      sessionId,
      projectId: PROJECT_ID,
      agentName: 'a',
      cwd: tmpCwd,
      harness: 't',
      batchSize,
    });
    writeSessionMarker(tmpCwd, { session: sessionId, batch_size: batchSize });
  }

  function mockMcpToStore(sessionId: string): void {
    vi.spyOn(mcpClient, 'connectTimMcp').mockResolvedValue({ close: vi.fn() } as never);
    vi.spyOn(mcpClient, 'callTimTool').mockImplementation(async (_client, tool, args) => {
      const a = args as Record<string, unknown>;
      if (tool === 'tim_show_unsummarized') {
        return sessions.showUnsummarized(a.sessionId as string, a.afterBatch as number | undefined);
      }
      if (tool === 'tim_write_batch_summary') {
        return sessions.writeBatchSummary(
          a.sessionId as string,
          a.batchIndex as number,
          a.summary as string,
          { seqFrom: a.seqFrom as number, seqTo: a.seqTo as number },
          a.tags as string[] | undefined,
        );
      }
      if (tool === 'tim_rollup_session_summary') {
        return sessions.rollUpSession(a.sessionId as string, async batches => foldBatchSummaries(batches as any));
      }
      throw new Error(`unexpected tool: ${tool}`);
    });
  }

  it('empty chain → nothing stored, exchanges stay pending', async () => {
    await startSession(2);
    await sessions.logExchange(SESSION_ID, [
      { role: 'user', content: 'only-q' },
      { role: 'agent', content: 'only-a' },
    ]);
    mockMcpToStore(SESSION_ID);

    const count = await runSummarizerLoop(SESSION_ID);
    expect(count).toBe(0);

    const depth4 = (await store.loadProject(PROJECT_ID, { depth: 4, budget: 200 }))!;
    expect(batchSummaryNodes(depth4)).toHaveLength(0);
    expect((await sessions.showUnsummarized(SESSION_ID)).exchanges.map(e => e.userContent)).toEqual(['only-q']);
  });

  it('all CLIs fail (nonexistent binary) → nothing stored, next run summarizes', async () => {
    const emptyChain = vi.mocked(loadConfig).getMockImplementation()!;
    vi.mocked(loadConfig).mockReturnValue({
      dbPath: ':memory:',
      deviceId: 'test',
      summarizer: {
        chain: [{ cli: 'definitely-not-a-real-cli-xyz', model: 'm', label: 'fake' }],
        timeout_sec: 5,
      },
    } as ReturnType<typeof loadConfig>);

    await startSession(2);
    await sessions.logExchange(SESSION_ID, [
      { role: 'user', content: 'x' },
      { role: 'agent', content: 'y' },
    ]);
    mockMcpToStore(SESSION_ID);

    const onDegraded = vi.fn();
    expect(await runSummarizerLoop(SESSION_ID, { onDegraded })).toBe(0);
    vi.mocked(loadConfig).mockImplementation(emptyChain);
    expect(onDegraded).toHaveBeenCalledWith({ batchIndex: 1, status: 'failed' });
    expect(batchSummaryNodes((await store.loadProject(PROJECT_ID, { depth: 4 }))!)).toHaveLength(0);

    // The chain works again: the same exchanges are picked up.
    const detailed = vi.spyOn(generateSummaryModule, 'generateSummaryDetailed')
      .mockResolvedValue({ text: '- did x', status: 'ok' });
    expect(await runSummarizerLoop(SESSION_ID)).toBe(1);
    detailed.mockRestore();
    expect(batchSummaryNodes((await store.loadProject(PROJECT_ID, { depth: 4 }))!)[0]!.content).toBe('- did x');
  });

  describe('batches that fail every time', () => {
    let dbFile: string;
    let fileStore: TimStore;

    /** Eight batches of one exchange; the model fails for those listed in `bad`. */
    async function run(bad: number[], runs: number): Promise<{ stored: number[]; calls: number[][] }> {
      const detailed = vi.spyOn(generateSummaryModule, 'generateSummaryDetailed').mockImplementation(
        async (batch, onError) => {
          calls.at(-1)!.push(batch.batchIndex);
          if (!bad.includes(batch.batchIndex)) return { text: `- did ${batch.batchIndex}`, status: 'ok' };
          await onError?.('summarizer', `batch ${batch.batchIndex}: spawn E2BIG`);
          return { text: '', status: 'failed' };
        },
      );
      const calls: number[][] = [];
      for (let i = 0; i < runs; i++) {
        calls.push([]);
        await runSummarizerLoop(SESSION_ID);
      }
      detailed.mockRestore();
      const covered = (await deriveSessionCoverage(fileStore, SESSION_ID)).coveredRanges;
      return { stored: covered.map(r => r.batchIndex), calls };
    }

    beforeEach(async () => {
      // On disk: the loop opens the store itself to note a failed run.
      dbFile = path.join(tmpCwd, 'tim.db');
      vi.stubEnv('TIM_DB_PATH', dbFile);
      fileStore = new TimStore(dbFile);
      sessions = new SessionManager(fileStore);
      await fileStore.createProject(PROJECT_ID);
      await startSession(1);
      for (let n = 1; n <= 8; n++) {
        await sessions.logExchange(SESSION_ID, [
          { role: 'user', content: `q${n}` },
          { role: 'agent', content: `a${n}` },
        ]);
      }
      mockMcpToStore(SESSION_ID);
    });

    afterEach(() => fileStore.close());

    const failure = async () => (await fileStore.read(SESSION_ID))!.metadata.summary_failure;

    it('one bad batch stays pending and does not block the later ones', async () => {
      const { stored, calls } = await run([2], 1);
      expect(calls).toEqual([[1, 2, 3, 4, 5, 6, 7, 8]]);
      expect(stored).toEqual([1, 3, 4, 5, 6, 7, 8]);
      expect((await sessions.showUnsummarized(SESSION_ID)).batchIndex).toBe(2);
      expect(await failure()).toMatchObject({ error: expect.stringContaining('E2BIG') });
    });

    it('several bad batches in a row: the next run goes on behind them, the one after retries them', async () => {
      const { stored, calls } = await run([2, 3], 3);
      expect(calls).toEqual([[1, 2, 3], [4, 5, 6, 7, 8], [2, 3]]);
      expect(stored).toEqual([1, 4, 5, 6, 7, 8]);
      expect(await failure()).toMatchObject({ error: expect.stringContaining('E2BIG') });

      const healed = await run([], 1);
      expect(healed.stored).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      expect(await failure()).toBeFalsy();
    });

    it('notes a failed batch before it starts the next one, where the supervisor may kill the run', async () => {
      const noted: unknown[] = [];
      const detailed = vi.spyOn(generateSummaryModule, 'generateSummaryDetailed').mockImplementation(async () => {
        noted.push(await failure());
        return { text: '', status: 'failed' };
      });
      await runSummarizerLoop(SESSION_ID);
      detailed.mockRestore();
      expect(noted[0]).toBeFalsy();
      expect(noted[1]).toMatchObject({ resumeAfter: 1 });
    });

    it('a run without a failure of its own does not renew the pause', async () => {
      await run([1, 2], 1);
      const at = '2026-01-01T00:00:00.000Z';
      await fileStore.update(SESSION_ID, { metadata: { summary_failure: { ...(await failure()) as object, at } } });
      const { calls } = await run([], 1);
      expect(calls).toEqual([[3, 4, 5, 6, 7, 8]]);
      expect(await failure()).toMatchObject({ at, resumeAfter: 0 });
    });

    it('a dead chain is asked for two batches per run, not for the whole backlog', async () => {
      const { stored, calls } = await run([1, 2, 3, 4, 5, 6, 7, 8], 1);
      expect(calls).toEqual([[1, 2]]);
      expect(stored).toEqual([]);
    });
  });

  it('a reply without any summary text is a failure, not an empty summary', async () => {
    await startSession(2);
    await sessions.logExchange(SESSION_ID, [
      { role: 'user', content: 'x' },
      { role: 'agent', content: 'y' },
    ]);
    mockMcpToStore(SESSION_ID);
    const detailed = vi.spyOn(generateSummaryModule, 'generateSummaryDetailed')
      .mockResolvedValue({ text: 'SUBSTANCE: real\nTAGS: #design', status: 'ok' });
    expect(await runSummarizerLoop(SESSION_ID)).toBe(0);
    detailed.mockRestore();
    expect((await sessions.showUnsummarized(SESSION_ID)).exchanges).toHaveLength(1);
  });

  it('empty batch → runSummarizerLoop writes 0 summaries', async () => {
    await startSession(5);
    const batch = await sessions.showUnsummarized(SESSION_ID);
    expect(batch.exchanges).toHaveLength(0);
    expect(batch.hasMore).toBe(false);

    mockMcpToStore(SESSION_ID);
    const count = await runSummarizerLoop(SESSION_ID);
    expect(count).toBe(0);

    const depth4 = (await store.loadProject(PROJECT_ID, { depth: 4 }))!;
    expect(batchSummaryNodes(depth4)).toHaveLength(0);
  });

  it('batch_size=1: onBatchFull×2, loop completion writes 3 batch summaries', async () => {
    const onBatchFull = vi.fn();
    sessions.setOnBatchFull(onBatchFull);
    await startSession(1);
    await sessions.logExchange(SESSION_ID, [
      { role: 'user', content: 'Q1' },
      { role: 'agent', content: 'A1' },
      { role: 'user', content: 'Q2' },
      { role: 'agent', content: 'A2' },
      { role: 'user', content: 'Q3' },
      { role: 'agent', content: 'A3' },
    ]);
    expect(onBatchFull).toHaveBeenCalledTimes(2);
    expect(onBatchFull.mock.calls.map(c => c[0].batchIndex)).toEqual([1, 2]);

    mockMcpToStore(SESSION_ID);
    const detailed = vi.spyOn(generateSummaryModule, 'generateSummaryDetailed')
      .mockResolvedValue({ text: '- summary', status: 'ok' });
    const count = await runSummarizerLoop(SESSION_ID);
    detailed.mockRestore();
    expect(count).toBe(3);

    const { batchesSummarized } = await deriveCounters(store, SESSION_ID);
    expect(batchesSummarized).toBe(3);
    const depth4 = (await store.loadProject(PROJECT_ID, { depth: 4, budget: 200 }))!;
    expect(batchSummaryNodes(depth4)).toHaveLength(3);
  });

  it('below-threshold gate does not spawn', async () => {
    await startSession(5);
    await sessions.logExchange(SESSION_ID, [{ role: 'user', content: 'one' }]);
    writeSessionMarker(tmpCwd, { exchanges: 1, batch_size: 5, batches_summarized: 0 });

    const fake = vi.fn();
    const res = await maybeSpawnSummarizer(store, tmpCwd, { spawn: fake });
    expect(res).toMatchObject({ spawned: false, reason: 'below-threshold' });
    expect(fake).not.toHaveBeenCalled();
  });

  it('lock held → no spawn', async () => {
    await startSession(5);
    await logSixExchanges(sessions);
    expect(acquireLock(tmpCwd)).toBe(true);

    const fake = vi.fn();
    const res = await maybeSpawnSummarizer(store, tmpCwd, { batchFull: true, spawn: fake });
    expect(res).toMatchObject({ spawned: false, reason: 'locked' });
    expect(fake).not.toHaveBeenCalled();
  });

  it('no marker → no spawn', async () => {
    const noMarkerDir = path.join(tmpCwd, 'no-marker');
    fs.mkdirSync(noMarkerDir, { recursive: true });
    await startSession(5);
    await logSixExchanges(sessions);

    const fake = vi.fn();
    const res = await maybeSpawnSummarizer(store, noMarkerDir, { batchFull: true, spawn: fake });
    expect(res).toMatchObject({ spawned: false, reason: 'no-marker' });
    expect(fake).not.toHaveBeenCalled();
  });
});
