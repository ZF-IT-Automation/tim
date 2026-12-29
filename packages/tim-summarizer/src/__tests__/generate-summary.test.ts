import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  generateSummaryHeuristic,
  extractTags,
  parseSubstanceLine,
  toSingleLineSummary,
  tryCli,
  clampToWholeBullets,
  FALLBACK_MARKER,
} from '../generate-summary.js';
import type { UnsummarizedBatch } from '../mcp-client.js';

const baseBatch: UnsummarizedBatch = {
  sessionId: 's1',
  summaryNodeId: 'sum',
  exchangesNodeId: 'ex',
  batchIndex: 1,
  batchSize: 2,
  exchanges: [
    { seq: 1, userId: 'u1', userContent: 'Hello', agentId: 'a1', agentContent: 'Hi' },
    { seq: 2, userId: 'u2', userContent: 'Bye', agentId: 'a2', agentContent: 'Later' },
  ],
  hasMore: false,
  previousSummaries: [],
  sessionMeta: { project: 'P0001' },
};

describe('generateSummaryHeuristic', () => {
  it('includes batch index and exchange bodies', () => {
    const text = generateSummaryHeuristic(baseBatch);
    expect(text).toContain('Batch 1');
    expect(text).toContain('Hello');
    expect(text).toContain('Hi');
    expect(text).toContain('project=P0001');
  });
});

describe('extractTags', () => {
  it('drops the rule a model puts before the SUBSTANCE/TAGS trailer', () => {
    const out = extractTags('**Open:**\n- CI running\n\n---\n\nSUBSTANCE: real\nTAGS: #install #hooks');
    expect(out.body).toBe('**Open:**\n- CI running');
    expect(out.tags).toEqual(['#install', '#hooks']);
    expect(out.substance).toBe('real');
  });

  it('parses TAGS line, normalizes, dedups, caps at 5', () => {
    const text =
      'Themes: auth work\n- decided JWT\n\nTAGS: #Auth #auth #session-start #FOO_BAR #one #two #three #four #five #six';
    const { body, tags } = extractTags(text);
    expect(body).toBe('Themes: auth work\n- decided JWT');
    expect(tags).toEqual(['#auth', '#session-start', '#foo-bar', '#one', '#two']);
  });

  it('returns empty tags when TAGS line missing', () => {
    const { body, tags } = extractTags('Summary only');
    expect(body).toBe('Summary only');
    expect(tags).toEqual([]);
  });

  it('returns empty tags for FALLBACK_MARKER', () => {
    const { body, tags } = extractTags(FALLBACK_MARKER);
    expect(body).toBe(FALLBACK_MARKER);
    expect(tags).toEqual([]);
  });

  it('parses SUBSTANCE line and strips it from body', () => {
    const text =
      '- checked version\n- no work done\n\nSUBSTANCE: none\nTAGS: #tim-cli';
    const { body, tags, substance } = extractTags(text);
    expect(substance).toBe('none');
    expect(body).toBe('- checked version\n- no work done');
    expect(tags).toEqual(['#tim-cli']);
  });

  it('treats garbled SUBSTANCE as undefined but still strips the line', () => {
    const { substance, body } = extractTags('Summary text\nSUBSTANCE: maybe\nTAGS: #x');
    expect(substance).toBeUndefined();
    expect(body).toBe('Summary text');
  });

  it('parses markdown-bold SUBSTANCE and strips it', () => {
    const { substance, body } = extractTags('Work done\n**SUBSTANCE:** real');
    expect(substance).toBe('real');
    expect(body).toBe('Work done');
  });

  it('does not treat body lines as SUBSTANCE when scanning only the tail', () => {
    const { substance, body } = extractTags(
      'Substance: none of the tests failed\n- real work\nSUBSTANCE: real',
    );
    expect(substance).toBe('real');
    expect(body).toContain('Substance: none of the tests failed');
  });
});

describe('parseSubstanceLine', () => {
  it('parses valid tokens only', () => {
    expect(parseSubstanceLine('SUBSTANCE: real')).toBe('real');
    expect(parseSubstanceLine('substance: LOW')).toBe('low');
    expect(parseSubstanceLine('SUBSTANCE: garbage')).toBeUndefined();
  });
});

describe('toSingleLineSummary', () => {
  it('takes first non-empty line and strips bullet prefix', () => {
    expect(toSingleLineSummary('- Version check only\n- Nothing else')).toBe('Version check only');
    expect(toSingleLineSummary('')).toBe('No substantive project work.');
  });
});

/**
 * A stub on PATH that echoes its own argv, so the argv tryCli builds is
 * observable without invoking a real model.
 */
describe('tryCli argv', () => {
  let binDir: string;
  let originalPath: string | undefined;

  beforeAll(() => {
    binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tim-trycli-'));
    for (const name of ['opencode', 'codex', 'claude']) {
      const stub = path.join(binDir, name);
      fs.writeFileSync(stub, '#!/bin/sh\ncat >/dev/null\necho "$@"\n');
      fs.chmodSync(stub, 0o755);
    }
    originalPath = process.env.PATH;
    process.env.PATH = `${binDir}${path.delimiter}${originalPath ?? ''}`;
  });

  afterAll(() => {
    process.env.PATH = originalPath;
    fs.rmSync(binDir, { recursive: true, force: true });
  });

  it('passes --pure to opencode so plugin output cannot leak into the summary', async () => {
    const out = await tryCli('opencode', 'deepseek-v4-flash-free', 'opencode', 'prompt', 30);
    expect(out).toContain('--pure');
    expect(out).toContain('opencode/deepseek-v4-flash-free');
  });

  it('runs claude in isolated print mode: no MCP servers, tools or hooks', async () => {
    const out = await tryCli('claude', 'haiku', undefined, 'prompt', 30);
    expect(out).toContain('-p --model haiku --strict-mcp-config --tools  --no-session-persistence');
    expect(out).toContain('{"disableAllHooks":true}');
  });

  it('appends chain-entry args verbatim', async () => {
    const out = await tryCli('codex', 'gpt-5.6-luna', undefined, 'prompt', 30, undefined, [
      '-c',
      'model_reasoning_effort=max',
    ]);
    expect(out).toContain('--model gpt-5.6-luna');
    expect(out).toContain('-c model_reasoning_effort=max');
  });

  it('reports a CLI that exits before reading the prompt instead of dying on the broken pipe', async () => {
    fs.writeFileSync(path.join(binDir, 'claude'), '#!/bin/sh\necho "model not found" >&2\nexit 1\n');
    const onError = vi.fn();
    // Larger than the pipe buffer: the write is still open when the CLI is gone.
    await expect(tryCli('claude', 'gone', undefined, 'x'.repeat(2_000_000), 30, onError)).resolves.toBeNull();
    expect(onError).toHaveBeenCalledWith('claude/gone', expect.stringContaining('stderr=model not found'));
  });
});

describe('clampToWholeBullets', () => {
  it('keeps text under the limit and cuts at the last whole bullet above it', () => {
    expect(clampToWholeBullets('- a\n- b', 800)).toBe('- a\n- b');
    const text = `- ${'x'.repeat(40)}\n  continued\n- ${'y'.repeat(40)}`;
    expect(clampToWholeBullets(text, 60)).toBe(`- ${'x'.repeat(40)}\n  continued`);
    expect(clampToWholeBullets(`- ${'z'.repeat(90)}`, 50)).toBe('');
  });
});
