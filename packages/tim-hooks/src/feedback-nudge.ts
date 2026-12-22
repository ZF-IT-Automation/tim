import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { TimConfigFile } from 'tim-core';
import { deriveCounters, type TimStore } from 'tim-store';
import { getFeedbackAutoPost, getFeedbackContextTokens, getFeedbackEveryN } from './cadence.js';
import { MAX_TRANSCRIPT_BYTES, readTranscriptTail } from './claude-stop.js';
import { isUserPrompt } from './prompt-submit.js';

export interface FeedbackNudgeParams {
  prompt: string;
  sessionId: string;
  /** Claude Code transcript (payload.transcript_path); without it only the count trigger runs. */
  transcriptPath?: string;
}

/** What this session was already nudged for. */
interface NudgeState {
  /** Exchange count of the last count nudge. */
  count?: number;
  /** The context nudge fired. */
  context?: boolean;
}

/** Count trigger: every everyN-th exchange, once per count; everyN 0 is off. */
export function shouldNudgeOnCount(exchangeCount: number, everyN: number, lastNudgedCount?: number): boolean {
  return everyN > 0 && exchangeCount > 0 && exchangeCount % everyN === 0 && exchangeCount !== lastNudgedCount;
}

/** Context trigger: once per session from contextTokens on; contextTokens 0 is off. */
export function shouldNudgeOnContext(tokens: number | null, contextTokens: number, alreadyNudged: boolean): boolean {
  return contextTokens > 0 && !alreadyNudged && tokens !== null && tokens >= contextTokens;
}

export function feedbackNudgeLine(autoPost: boolean): string {
  const posting = autoPost
    ? 'it drafts a redacted report; feedback.autoPost is on, so post it without asking'
    : 'it drafts a redacted report and asks the user before anything is posted to the public TIM issue tracker';
  return 'TIM feedback check: if a TIM tool, skill, hook or briefing failed or misled you in this session, ' +
    `run the tim-feedback skill (${posting}). Nothing went wrong: ignore this line and do not mention it.`;
}

/**
 * Context size at the main thread's last model call, read from a Claude Code transcript:
 * input, cache-creation and cache-read tokens of the last assistant record that is not a
 * subagent's (isSidechain). The transcript format is internal to Claude Code and may change,
 * so anything unexpected is null.
 */
export function readContextTokens(transcriptPath: string, maxBytes = MAX_TRANSCRIPT_BYTES): number | null {
  const lines = readTranscriptTail(transcriptPath, maxBytes)?.split('\n') ?? [];
  const tokens = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
  for (let i = lines.length - 1; i >= 0; i--) {
    // Most records carry no usage: skip them without parsing.
    if (!lines[i]!.includes('"usage"')) continue;
    try {
      const record = JSON.parse(lines[i]!) as {
        type?: unknown;
        isSidechain?: unknown;
        message?: { usage?: Record<string, unknown> };
      };
      const usage = record.message?.usage;
      if (record.type !== 'assistant' || record.isSidechain === true || !usage || typeof usage !== 'object') continue;
      return tokens(usage.input_tokens) + tokens(usage.cache_creation_input_tokens) + tokens(usage.cache_read_input_tokens);
    } catch {
      // Not a whole record, or not the shape expected: try the one before.
    }
  }
  return null;
}

/** Per-session and device-local, like the tool guard's seen file: a nudge is not memory. */
export function feedbackStateFile(sessionId: string): string {
  return path.join(os.tmpdir(), `tim-feedback-nudge-${sessionId.replace(/[^\w-]/g, '_')}.json`);
}

function readState(sessionId: string): NudgeState {
  try {
    const state = JSON.parse(fs.readFileSync(feedbackStateFile(sessionId), 'utf8')) as NudgeState | null;
    return state && typeof state === 'object' ? state : {};
  } catch {
    return {};
  }
}

function writeState(sessionId: string, state: NudgeState): boolean {
  try {
    fs.writeFileSync(feedbackStateFile(sessionId), JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

/**
 * The feedback line for this prompt, or null: every feedback.everyN-th logged exchange, and
 * once per session when the context reaches feedback.contextTokens. One counter query and
 * one bounded file read. Never throws.
 */
export async function runFeedbackNudge(
  store: TimStore,
  config: TimConfigFile,
  params: FeedbackNudgeParams,
): Promise<string | null> {
  try {
    const { sessionId } = params;
    if (!sessionId || !isUserPrompt(params.prompt)) return null;

    const everyN = getFeedbackEveryN(config);
    const contextTokens = getFeedbackContextTokens(config);
    const state = readState(sessionId);

    const count = everyN > 0
      ? (await deriveCounters(store, store.resolveSessionId(sessionId))).exchangeCount
      : 0;
    const byCount = shouldNudgeOnCount(count, everyN, state.count);
    // The transcript is read only while the context nudge can still fire.
    const contextNudged = state.context === true;
    const tokens = contextTokens > 0 && !contextNudged && params.transcriptPath
      ? readContextTokens(params.transcriptPath)
      : null;
    const byContext = shouldNudgeOnContext(tokens, contextTokens, contextNudged);
    if (!byCount && !byContext) return null;

    // A nudge that cannot be remembered would repeat on every prompt: leave it out.
    const remembered = writeState(sessionId, {
      count: byCount ? count : state.count,
      context: contextNudged || byContext,
    });
    return remembered ? feedbackNudgeLine(getFeedbackAutoPost(config)) : null;
  } catch {
    return null;
  }
}
