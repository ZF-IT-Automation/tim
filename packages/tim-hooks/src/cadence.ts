import type { TimConfigFile } from 'tim-core';

export const DEFAULT_CHECKPOINT_EVERY_N = 20;
/** Default MCP project brief byte budget (12 KB, G9). */
export const DEFAULT_BRIEFING_MAX_TOKENS = 12288;
/** Session-start hook budget for open work (~4 KB); the title index has its own limit (title-index.ts). */
export const DEFAULT_DIRECTIVE_HOOK_MAX_TOKENS = 1024;
export const DEFAULT_BRIEFING_RECENT_SESSIONS = 5;
export const DEFAULT_FEEDBACK_EVERY_N = 30;
export const DEFAULT_FEEDBACK_CONTEXT_TOKENS = 120_000;

export function getCheckpointEveryN(config: TimConfigFile): number {
  const n = config.checkpoint?.everyN;
  if (typeof n === 'number' && n > 0) return n;
  return DEFAULT_CHECKPOINT_EVERY_N;
}

export function getBriefingMaxTokens(config: TimConfigFile): number {
  const n = config.briefing?.maxTokens;
  if (typeof n === 'number' && Number.isFinite(n) && Number.isInteger(n) && n > 0) {
    return Math.min(n, 64000);
  }
  return DEFAULT_BRIEFING_MAX_TOKENS;
}

export function getDirectiveHookMaxTokens(_config: TimConfigFile): number {
  // Fixed at 1024 (~4 KB) for the open work of session-start hook directives. This is
  // independent of briefing.maxTokens, which bounds tim_load_project output only.
  // The whole text, title index included, is bound by START_TEXT_MAX_BYTES (G9).
  return DEFAULT_DIRECTIVE_HOOK_MAX_TOKENS;
}

export function getBriefingRecentSessions(config: TimConfigFile): number {
  const n = config.briefing?.recentSessions;
  if (typeof n === 'number' && n > 0) return Math.floor(n);
  return DEFAULT_BRIEFING_RECENT_SESSIONS;
}

/** Exchanges between two feedback nudges; 0 means the count trigger is off. */
export function getFeedbackEveryN(config: TimConfigFile): number {
  const n = config.feedback?.everyN;
  if (typeof n !== 'number' || !Number.isInteger(n)) return DEFAULT_FEEDBACK_EVERY_N;
  return Math.max(n, 0);
}

/** Context size, in tokens, at which the feedback nudge fires; 0 means the context trigger is off. */
export function getFeedbackContextTokens(config: TimConfigFile): number {
  const n = config.feedback?.contextTokens;
  if (typeof n !== 'number' || !Number.isFinite(n)) return DEFAULT_FEEDBACK_CONTEXT_TOKENS;
  return Math.max(n, 0);
}

/** Whether the nudge tells the agent to post its report without asking the user. */
export function getFeedbackAutoPost(config: TimConfigFile): boolean {
  return config.feedback?.autoPost === true;
}

/** True when an auto-checkpoint should fire after this exchange count. */
export function shouldAutoCheckpoint(exchangeCount: number, everyN: number): boolean {
  return exchangeCount > 0 && exchangeCount % everyN === 0;
}

/** Reminder line when approaching checkpoint cadence (last 3 before N). */
export function checkpointCadenceReminder(
  exchangeCount: number,
  everyN: number,
): string | null {
  if (everyN <= 0) return null;
  const remaining = everyN - (exchangeCount % everyN);
  if (remaining > 0 && remaining <= 3 && exchangeCount > 0) {
    return `TIM: checkpoint in ${remaining} exchange(s) (every ${everyN})`;
  }
  return null;
}
