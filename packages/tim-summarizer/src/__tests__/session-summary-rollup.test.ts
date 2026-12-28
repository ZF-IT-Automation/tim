import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as os from 'os';
import * as path from 'path';
import * as mcpClient from '../mcp-client.js';
import * as generateSummary from '../generate-summary.js';
import { runSummarizerLoop } from '../summarize.js';

vi.mock('tim-core', () => ({
  loadConfig: vi.fn(() => ({
    dbPath: ':memory:',
    deviceId: 'test',
    summarizer: { chain: [], timeout_sec: 5 },
  })),
  getTimDir: vi.fn(() => os.tmpdir()),
  getConfigPath: vi.fn(() => path.join(os.tmpdir(), 'config.json')),
  askJev: vi.fn(async () => null),
}));

const emptyBatch = {
  sessionId: 'sess-rollup',
  summaryNodeId: 's',
  exchangesNodeId: 'e',
  batchIndex: 1,
  batchSize: 2,
  exchanges: [],
  hasMore: false,
  previousSummaries: [],
  sessionMeta: {},
};

const oneExchangeBatch = {
  sessionId: 'sess-rollup',
  summaryNodeId: 's',
  exchangesNodeId: 'e',
  batchIndex: 1,
  batchSize: 2,
  exchanges: [{ seq: 1, userId: 'u', userContent: 'Q', agentId: 'a', agentContent: 'A' }],
  hasMore: false,
  previousSummaries: [],
  sessionMeta: {},
};

describe('session-summary rollup via MCP', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    // No chain is configured here, and a failed chain stores no batch.
    vi.spyOn(generateSummary, 'generateSummaryDetailed')
      .mockResolvedValue({ text: '- summary', status: 'ok' });
  });

  it('rollup called after write', async () => {
    const close = vi.fn();
    vi.spyOn(mcpClient, 'connectTimMcp').mockResolvedValue({ close } as never);
    vi.spyOn(mcpClient, 'callTimTool')
      .mockResolvedValueOnce(oneExchangeBatch)
      .mockResolvedValueOnce({ id: 'written' })
      .mockResolvedValueOnce({ id: 'summary-root', content: 'rolled up' });

    const count = await runSummarizerLoop('sess-rollup');
    expect(count).toBe(1);
    expect(mcpClient.callTimTool).toHaveBeenCalledWith(
      expect.anything(),
      'tim_rollup_session_summary',
      { sessionId: 'sess-rollup' },
    );
    expect(close).toHaveBeenCalled();
  });

  it('rollup is called even when written=0 (orphaned-batch coverage)', async () => {
    const close = vi.fn();
    vi.spyOn(mcpClient, 'connectTimMcp').mockResolvedValue({ close } as never);
    vi.spyOn(mcpClient, 'callTimTool')
      .mockResolvedValueOnce(emptyBatch)
      .mockResolvedValueOnce({ id: 'summary-root', content: 'rolled up' });

    const count = await runSummarizerLoop('sess-rollup');
    expect(count).toBe(0);
    expect(mcpClient.callTimTool).toHaveBeenCalledWith(
      expect.anything(),
      'tim_rollup_session_summary',
      { sessionId: 'sess-rollup' },
    );
    expect(close).toHaveBeenCalled();
  });

  it('rollup with multiple batches', async () => {
    const batch1 = {
      ...oneExchangeBatch,
      batchIndex: 1,
      hasMore: true,
    };
    const batch2 = {
      ...oneExchangeBatch,
      batchIndex: 2,
      exchanges: [{ seq: 2, userId: 'u2', userContent: 'Q2', agentId: 'a2', agentContent: 'A2' }],
      hasMore: false,
    };

    const close = vi.fn();
    vi.spyOn(mcpClient, 'connectTimMcp').mockResolvedValue({ close } as never);
    vi.spyOn(mcpClient, 'callTimTool')
      .mockResolvedValueOnce(batch1)
      .mockResolvedValueOnce({ id: 'written-1' })
      .mockResolvedValueOnce(batch2)
      .mockResolvedValueOnce({ id: 'written-2' })
      .mockResolvedValueOnce({ id: 'summary-root', content: 'batch1\n\n---\n\nbatch2' });

    const count = await runSummarizerLoop('sess-rollup');
    expect(count).toBe(2);

    const writeCalls = vi.mocked(mcpClient.callTimTool).mock.calls.filter(
      ([, tool]) => tool === 'tim_write_batch_summary',
    );
    expect(writeCalls).toHaveLength(2);

    expect(mcpClient.callTimTool).toHaveBeenCalledWith(
      expect.anything(),
      'tim_rollup_session_summary',
      { sessionId: 'sess-rollup' },
    );
  });

  it('stops after two failed batches in a row and still rolls up what was written', async () => {
    vi.spyOn(mcpClient, 'connectTimMcp').mockResolvedValue({ close: vi.fn() } as never);
    vi.spyOn(mcpClient, 'callTimTool')
      .mockResolvedValueOnce({ ...oneExchangeBatch, hasMore: true })
      .mockResolvedValueOnce({ id: 'written-1' })
      .mockResolvedValueOnce({ ...oneExchangeBatch, batchIndex: 2, hasMore: true })
      .mockResolvedValueOnce({ ...oneExchangeBatch, batchIndex: 3, hasMore: true })
      .mockResolvedValueOnce({ id: 'summary-root' });
    vi.mocked(generateSummary.generateSummaryDetailed)
      .mockResolvedValueOnce({ text: '- summary', status: 'ok' })
      .mockResolvedValueOnce({ text: generateSummary.FALLBACK_MARKER, status: 'failed' })
      .mockResolvedValueOnce({ text: generateSummary.FALLBACK_MARKER, status: 'failed' });

    expect(await runSummarizerLoop('sess-rollup')).toBe(1);
    expect(vi.mocked(mcpClient.callTimTool).mock.calls.map(([, tool]) => tool)).toEqual([
      'tim_show_unsummarized',
      'tim_write_batch_summary',
      'tim_show_unsummarized',
      'tim_show_unsummarized',
      'tim_rollup_session_summary',
    ]);
    expect(vi.mocked(mcpClient.callTimTool).mock.calls[3]![2]).toEqual({ sessionId: 'sess-rollup', afterBatch: 2 });
  });
});
