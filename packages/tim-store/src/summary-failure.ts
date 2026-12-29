import type { TimStore } from './store.js';

export interface SummaryFailure {
  at: string;
  error: string;
  /** Last batch index the run gave up at; the next run goes on behind it. 0 = start at the oldest. */
  resumeAfter: number;
}

/** Pause after a failed run, so a dead model chain is not called again on every turn. */
export const SUMMARY_RETRY_MS = 15 * 60_000;

const ERROR_MAX_CHARS = 200;

/**
 * Text that older versions stored in place of a summary when no model answered: the
 * failure marker, or the raw transcript cut at 4,000 characters. In later batches the
 * "Prior themes" prefix could fill all of it, so the "Batch N" line may be missing.
 * Anchored at the start: a real summary may well talk about these markers.
 */
export function isDegradedSummary(text: string | null | undefined): boolean {
  const t = (text ?? '').trim();
  if (t === 'TIM_SUMMARIZER_FALLBACK_NEEDED' || t.startsWith('[ALL SUMMARIZER CLIs FAILED')) return true;
  if (/^Batch \d+ \(\d+ exchanges\)(?: \[[\s\S]*?\])?:\nQ\d+:/.test(t)) return true;
  return t.startsWith('Prior themes: ')
    && (/\n\nBatch \d+ \(\d+ exchanges\)/.test(t) || (t.length >= 3990 && t.endsWith('…')));
}

/** Session metadata left by the last summarizer run when it produced nothing. */
export function readSummaryFailure(metadata: Record<string, unknown>): SummaryFailure | null {
  const raw = metadata.summary_failure;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { at, error, resumeAfter } = raw as Record<string, unknown>;
  if (typeof at !== 'string' || !Number.isFinite(Date.parse(at))) return null;
  return {
    at,
    error: typeof error === 'string' ? error : '',
    resumeAfter: typeof resumeAfter === 'number' && resumeAfter > 0 ? resumeAfter : 0,
  };
}

export async function recordSummaryFailure(
  store: TimStore,
  sessionId: string,
  error: string,
  resumeAfter = 0,
  at = new Date().toISOString(),
): Promise<void> {
  const session = await store.read(sessionId);
  if (!session || session.metadata.kind !== 'session') return;
  // stdout of a failed CLI can repeat the transcript; the full text is in the log.
  const line = error.split(' stdout=')[0]!.replace(/\s+/g, ' ').trim().slice(0, ERROR_MAX_CHARS);
  await store.update(sessionId, {
    metadata: { summary_failure: { at, error: line, resumeAfter } },
  });
}

export async function clearSummaryFailure(store: TimStore, sessionId: string): Promise<void> {
  const session = await store.read(sessionId);
  if (!session || !readSummaryFailure(session.metadata)) return;
  await store.update(sessionId, { metadata: { summary_failure: null } });
}
