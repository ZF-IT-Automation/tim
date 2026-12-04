// Is an entry probably out of date? Counted against the entry's own project repo by time:
// commits newer than the entry's last update or tim_verify. One `git log` per repo serves
// every entry of a read (cached a few seconds); a missing repo or a git failure means
// "unknown", never a warning.
import { execFileSync } from 'node:child_process';
import { isClosedBugMetadata, type Entry } from 'tim-core';
import { getProjectInterfaces, isTaskMarker, taskLastTouch, type TimStore } from 'tim-store';

/** Same bar as the brief-staleness warning: more than 10 commits, or 14 days with any commit. */
const DRIFT_COMMITS = 10;
const DRIFT_DAYS = 14;
const MAX_COMMITS = 5000;
const CACHE_MS = 5_000;
const DAY_MS = 86_400_000;
const CLOSED_TASK = new Set(['done', 'cancelled', 'closed', 'wontfix']);

const cache = new Map<string, { at: number; times: number[] | null }>();

/** Commit times (epoch ms, newest first) of HEAD in `repo`; null when git cannot answer. */
function commitTimes(repo: string): number[] | null {
  const hit = cache.get(repo);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.times;
  let times: number[] | null = null;
  try {
    const out = execFileSync('git', ['-C', repo, 'log', '--format=%ct', '-n', String(MAX_COMMITS), 'HEAD'], {
      timeout: 1500, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 20,
    });
    times = out.split('\n').filter(Boolean).map(s => Number(s) * 1000);
  } catch {
    times = null;
  }
  cache.set(repo, { at: Date.now(), times });
  return times;
}

/** Test helper. */
export function clearEntryDriftCache(): void {
  cache.clear();
}

/** Interfaces, open tasks and open bugs say how things are now; logs and decisions are dated history. */
export function describesCurrentState(entry: Pick<Entry, 'metadata'>): boolean {
  const meta = entry.metadata ?? {};
  if (meta.kind === 'interfaces') return true;
  if (String(meta.type ?? '') === 'bug' || (typeof meta.bug === 'object' && meta.bug !== null)) return !isClosedBugMetadata(meta);
  if (isTaskMarker(meta.task)) {
    const task = meta.task as { status?: unknown } | true;
    const status = typeof task === 'object' && typeof task.status === 'string' ? task.status : meta.status;
    return !(typeof status === 'string' && CLOSED_TASK.has(status));
  }
  return false;
}

export interface EntryDrift {
  commitsSince: number;
  /** ISO time the count starts at: the last update or tim_verify. */
  since: string;
  /** Plain-words warning; set only for entries that describe current state and drifted. */
  warning?: string;
}

/** Last update or verification: what an agent last confirmed. */
function baseline(entry: Pick<Entry, 'createdAt' | 'updatedAt' | 'metadata'>): string {
  const verified = typeof entry.metadata.verified_at === 'string' ? entry.metadata.verified_at : '';
  const touched = isTaskMarker(entry.metadata.task) ? taskLastTouch(entry) : entry.updatedAt;
  return verified > touched ? verified : touched;
}

export function entryDrift(
  entry: Pick<Entry, 'id' | 'createdAt' | 'updatedAt' | 'metadata'>,
  repo: string | undefined,
  now: number = Date.now(),
): EntryDrift | null {
  if (!repo) return null;
  const since = baseline(entry);
  const sinceMs = Date.parse(since);
  if (!Number.isFinite(sinceMs)) return null;
  const times = commitTimes(repo);
  if (!times) return null;
  const commitsSince = times.filter(t => t > sinceMs).length;
  if (commitsSince === 0) return null;
  const days = Math.floor((now - sinceMs) / DAY_MS);
  const drift: EntryDrift = { commitsSince, since };
  if (describesCurrentState(entry) && (commitsSince > DRIFT_COMMITS || days > DRIFT_DAYS)) {
    const count = commitsSince >= MAX_COMMITS ? `${MAX_COMMITS}+` : String(commitsSince);
    const what = since === entry.metadata.verified_at ? 'last verified' : 'last updated';
    drift.warning = `Possibly out of date: ${what} ${since.slice(0, 10)} (${days} day${days === 1 ? '' : 's'} ago), `
      + `${count} commits in ${repo} since. Check it against the code before relying on it; `
      + `still true → tim_verify({id:"${entry.id}"}), changed → tim_update with replace/append.`;
  }
  return drift;
}

/** The project's repo path (metadata.path of its root), for drift counts. */
export async function projectRepoPath(
  store: { getProjectLabel(id: string): string | null; requireProject(label: string): Promise<Entry> },
  entryId: string,
): Promise<string | undefined> {
  const label = store.getProjectLabel(entryId);
  if (!label) return undefined;
  const project = await store.requireProject(label).catch(() => null);
  const path = project?.metadata.path;
  return typeof path === 'string' && path.trim() ? path.trim() : undefined;
}

/** The project's Interfaces entry and, when it drifted, its warning — for both session-start renderers. */
export async function interfacesDrift(
  store: TimStore,
  projectLabel: string,
): Promise<{ id: string; warning?: string } | null> {
  const entry = await getProjectInterfaces(store, projectLabel).catch(() => null);
  if (!entry) return null;
  const project = await store.requireProject(projectLabel).catch(() => null);
  const path = typeof project?.metadata.path === 'string' ? project.metadata.path.trim() : '';
  const warning = entryDrift(entry, path || undefined)?.warning;
  return warning ? { id: entry.id, warning } : { id: entry.id };
}
