import type { TimStore } from 'tim-store';
import type { SessionManager } from 'tim-store';
import { findMarker, findMarkerOptionsFromEnv, type MarkerLocation } from './marker.js';

/**
 * The marker a turn hook goes by: the same lookup as the start hook, so a session whose
 * briefing says "bound to P0051" is also recorded there. Harnesses report the directory
 * they were started in, often a subdirectory of the marked one. Still excluded, as at
 * start: a marker in $HOME seen from below it, and anything above a `.tim-ignore`.
 */
export function findHookMarker(cwd: string): MarkerLocation | null {
  return findMarker(cwd, { ...findMarkerOptionsFromEnv(), walkUp: true });
}

/**
 * Turn-end hooks are the first thing to touch a session for harnesses whose
 * session node is never created any other way, so they register it themselves
 * from the nearest .tim-project marker.
 */
export async function ensureHookSession(
  store: TimStore,
  sessions: SessionManager,
  sessionId: string,
  cwd: string,
  agent: { agentName: string; harness: string },
): Promise<boolean> {
  const existing = await store.read(sessionId);
  if (existing?.metadata.kind === 'session') return true;

  const marker = findHookMarker(cwd)?.marker;
  if (!marker?.project) return false;

  try {
    await sessions.startProjectSession({
      sessionId,
      projectId: marker.project,
      agentName: agent.agentName,
      cwd,
      harness: agent.harness,
    });
    return true;
  } catch {
    return false;
  }
}
