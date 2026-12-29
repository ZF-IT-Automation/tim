import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  TimStore,
  SessionManager,
  computeMemoryHealth,
  deriveCounters,
  deriveSessionCoverage,
  foldBatchSummaries,
  formatMemoryHealthLines,
  isDegradedSummary,
  markSummarySkipped,
  recordSummaryFailure,
} from '../index.js';

const HEURISTIC = 'Batch 1 (2 exchanges) [project=P0001 tool=t]:\nQ1: first question\nA: first answer\n\nQ2: second\nA: two';
const MARKER = '[ALL SUMMARIZER CLIs FAILED — main agent please resummarize batch 1]\nQ: first question';
const SID = 'dead-chain';

describe('failed and degraded summaries', () => {
  let store: TimStore;
  let sessions: SessionManager;

  beforeEach(async () => {
    store = new TimStore(':memory:');
    sessions = new SessionManager(store);
    await store.createProject('P0001', { name: 'T' });
    await sessions.startProjectSession({
      sessionId: SID, projectId: 'P0001', agentName: 'a', cwd: '/', harness: 't', batchSize: 2,
    });
    for (const n of [1, 2, 3, 4]) {
      await sessions.logExchange(SID, [
        { role: 'user', content: `Q${n}` },
        { role: 'agent', content: `A${n}` },
      ]);
    }
  });

  afterEach(() => store.close());

  it('recognizes what older versions stored for a dead chain, and nothing else', () => {
    expect(isDegradedSummary(HEURISTIC)).toBe(true);
    // task_summary is free text and may span lines.
    expect(isDegradedSummary(HEURISTIC.replace('tool=t', 'tool=t task=fix [x]\nthen y'))).toBe(true);
    expect(isDegradedSummary(MARKER)).toBe(true);
    expect(isDegradedSummary('TIM_SUMMARIZER_FALLBACK_NEEDED')).toBe(true);
    expect(isDegradedSummary(`Prior themes: ${HEURISTIC}\n\n${HEURISTIC}`)).toBe(true);
    // Later batches: the prefix alone filled the 4,000 characters.
    expect(isDegradedSummary(`Prior themes: ${'x'.repeat(3983)}…`)).toBe(true);

    expect(isDegradedSummary('- Fixed the "[ALL SUMMARIZER CLIs FAILED" marker handling')).toBe(false);
    expect(isDegradedSummary('Prior themes: carried over the cache work')).toBe(false);
    expect(isDegradedSummary('Batch 1 (2 exchanges) covered the cache rewrite')).toBe(false);
    expect(isDegradedSummary('')).toBe(false);
  });

  for (const [name, text] of [['raw transcript', HEURISTIC], ['failure marker', MARKER]] as const) {
    it(`does not count a stored ${name} as coverage and lets a real summary replace it`, async () => {
      await sessions.writeBatchSummary(SID, 1, text, { seqFrom: 1, seqTo: 2 });
      await sessions.writeBatchSummary(SID, 2, 'real summary two', { seqFrom: 3, seqTo: 4 });

      const coverage = await deriveSessionCoverage(store, SID);
      expect(coverage.uncovered.map(u => u.seq)).toEqual([1, 2]);
      expect(coverage.coveredRanges.map(r => r.batchIndex)).toEqual([2]);
      expect((await deriveCounters(store, SID)).batchesSummarized).toBe(1);

      const batch = await sessions.showUnsummarized(SID);
      expect(batch.batchIndex).toBe(1);
      expect(batch.exchanges.map(e => e.seq)).toEqual([1, 2]);
      expect(batch.previousSummaries).toEqual(['real summary two']);

      const node = await sessions.writeBatchSummary(SID, 1, 'real summary one', { seqFrom: 1, seqTo: 2 });
      expect(node.content).toBe('real summary one');
      expect((await deriveSessionCoverage(store, SID)).hasPendingSummarization).toBe(false);
    });
  }

  it('keeps degraded text out of the folded rollup', () => {
    expect(foldBatchSummaries([
      { content: HEURISTIC, metadata: { batch_index: 1 } },
      { content: 'real', metadata: { batch_index: 2 } },
    ])).toBe('real');
  });

  it('doctor names how many exchanges wait, since when and the last error', async () => {
    await recordSummaryFailure(store, SID, 'claude/haiku: exit=1 stderr=model not found');
    const lines = formatMemoryHealthLines(await computeMemoryHealth(store)).join('\n');
    expect(lines).toMatch(/4 exchange\(s\) in 1 session\(s\) waiting for a summary since \d{4}-/);
    expect(lines).toContain('model not found');
    expect(lines).not.toContain('All observed exchanges are covered');
  });

  it('a session the sweep gave up on is still reported as waiting', async () => {
    await recordSummaryFailure(store, SID, 'claude/haiku: exit=1');
    await markSummarySkipped(store, SID, 'exhausted', 4);
    const memory = await computeMemoryHealth(store);
    expect(memory.summaryCoverage.workState).toBe('pending');
    expect(memory.summaryCoverage.waiting).toMatchObject({ exchangeCount: 4, sessionCount: 1 });
    expect(memory.guidance.join('\n')).not.toContain('All observed exchanges are covered');
  });

  it('never prints the error text of a secret session', async () => {
    await recordSummaryFailure(store, SID, 'stderr=CONFIDENTIAL');
    await store.update(SID, { metadata: { secret: true } });
    const memory = await computeMemoryHealth(store);
    expect(JSON.stringify(memory)).not.toContain('CONFIDENTIAL');
  });
});
