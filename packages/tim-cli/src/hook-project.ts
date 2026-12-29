import { findHookMarker } from 'tim-hooks';
import type { TimStore } from 'tim-store';

/**
 * Project a turn hook should use. A bound session (`kind === 'session'` and a
 * string `project_ref`) wins over cwd: Claude's cwd drifts, also into directories
 * marked for another project. No session entry → the marker the start hook goes by,
 * in cwd or the nearest directory above it.
 */
export async function resolveHookProject(
  store: TimStore,
  sessionId: string,
  cwd: string,
): Promise<string | undefined> {
  const session = sessionId ? await store.read(sessionId) : null;
  const bound = session?.metadata.kind === 'session' && typeof session.metadata.project_ref === 'string'
    ? session.metadata.project_ref
    : undefined;
  return bound ?? findHookMarker(cwd)?.marker.project;
}
