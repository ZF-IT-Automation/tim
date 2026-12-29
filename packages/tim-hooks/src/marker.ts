import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as crypto from 'node:crypto';
import { LOCK_TTL_MS, TIM_META_DIR, SUMMARIZER_LOCK, MARKER_LOCK } from './constants.js';
import { RELATED_PROJECTS_WORK_HINT, type TimStore } from 'tim-store';
import { START_TEXT_MAX_BYTES, renderTitleIndex, type TitleGroup } from './title-index.js';

export const MARKER_FILENAME = '.tim-project';
export { SUMMARIZER_LOCK, MARKER_LOCK } from './constants.js';

/**
 * Opt-out file. A directory holding `.tim-ignore` belongs to no project, and the
 * walk-up stops there instead of inheriting a marker from a parent — which is the
 * only way to keep an unattended runner (a cronjob under `$HOME`) from logging a
 * session against whatever project happens to sit above its working directory.
 */
export const IGNORE_FILENAME = '.tim-ignore';

export function ignorePath(cwd: string): string {
  return path.join(cwd, IGNORE_FILENAME);
}

function hasIgnoreFile(dir: string): boolean {
  try {
    return fs.existsSync(path.join(dir, IGNORE_FILENAME));
  } catch {
    return false;
  }
}

/**
 * Committed default project label for repos that gitignore `.tim-project`.
 * Contains only the stable `project` field. Override per-machine by creating
 * `.tim-project` in the repo root (it wins over tim.json).
 */
export const CANONICAL_PROJECT_FILENAME = 'tim.json';

/**
 * Current marker schema version. Bump this when the on-disk shape changes;
 * readers detect older files by the missing/unknown `version` field and
 * normalize to the current shape.
 */
export const MARKER_VERSION = 3;

/**
 * .tim-project — v3 schema (label-only binding).
 *
 * Runtime session id and counters live in the TIM store. v1/v2 files are read
 * as v3 by ignoring their extra fields; the next legitimate write upgrades
 * on-disk content to the two-field shape.
 */
export interface ProjectMarker {
  version: 3;
  project: string;
}

/**
 * Input shape for writeMarker. Callers MAY omit `version` — the writer
 * always stamps the current version on disk.
 */
export type ProjectMarkerInput = { project: string; version?: 3 };

export function markerPath(cwd: string): string {
  return path.join(cwd, MARKER_FILENAME);
}

export function canonicalProjectPath(cwd: string): string {
  return path.join(cwd, CANONICAL_PROJECT_FILENAME);
}

export function summarizerLockPath(cwd: string): string {
  return path.join(cwd, TIM_META_DIR, SUMMARIZER_LOCK);
}

/** Valid project labels: P/L/E/N + 4 digits (P0062, L0042, …). */
const PROJECT_LABEL_PATTERN = /^[PLEN]\d{4}$/;

/**
 * Shape-valid label that must never be written to `.tim-project`.
 * Used as a vitest fixture / corruption sentinel (see P9999 bug); DB
 * validation also rejects it when the project does not exist.
 */
const DENIED_MARKER_LABELS = new Set(['P9999']);

export function validateProjectLabel(label: string): boolean {
  if (DENIED_MARKER_LABELS.has(label)) return false;
  return PROJECT_LABEL_PATTERN.test(label);
}

/**
 * Sentinel label for the Inbox project (P0000). Always treated as
 * valid even when not present in the DB — the Inbox is a system
 * project that tim-store.ensureInboxProject() materializes lazily.
 */
export const INBOX_LABEL = 'P0000';

/**
 * Read a marker and normalize it to the current schema version.
 *
 * - Missing file → null
 * - Corrupt JSON → null
 * - v1/v2 file → `{ version: 3, project }` (runtime fields ignored)
 * - v3 file → returned as-is
 *
 * When no `.tim-project` exists, falls back to `tim.json` (committed
 * canonical default). A real `.tim-project` always wins — even when
 * corrupt (returns null rather than silently using tim.json).
 */
export function readMarker(cwd: string): ProjectMarker | null {
  const p = markerPath(cwd);
  if (fs.existsSync(p)) {
    let raw: unknown;
    try {
      raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch {
      return null;
    }
    return normalizeMarker(raw);
  }
  return readCanonicalProject(cwd);
}

/**
 * Read the committed default project from tim.json.
 */
function readCanonicalProject(cwd: string): ProjectMarker | null {
  const p = canonicalProjectPath(cwd);
  if (!fs.existsSync(p)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(fs.readFileSync(p, 'utf8'));
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.project !== 'string' || !PROJECT_LABEL_PATTERN.test(obj.project)) {
    console.warn(
      `[tim-hooks] ${CANONICAL_PROJECT_FILENAME} has malformed project label ` +
        `"${String(obj.project)}" — expected ^[PLEN]\\d{4}$. Ignoring.`,
    );
    return null;
  }
  return {
    version: MARKER_VERSION,
    project: obj.project,
  };
}

/**
 * Coerce an unknown JSON value into a v3 ProjectMarker. Returns null if the
 * value isn't a usable marker (missing project, wrong type, or malformed label).
 */
function normalizeMarker(raw: unknown): ProjectMarker | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  if (typeof obj.project !== 'string' || obj.project.length === 0) return null;
  if (!PROJECT_LABEL_PATTERN.test(obj.project)) {
    console.warn(
      `[tim-hooks] .tim-project has malformed project label "${obj.project}" — ` +
        `expected ^[PLEN]\\d{4}$ (P0062, L0042, …). Ignoring marker.`,
    );
    return null;
  }

  return {
    version: MARKER_VERSION,
    project: obj.project,
  };
}

/**
 * Defense-in-depth check: a project label that matches the
 * pattern but is semantically bogus (e.g. `P9999`) must NOT be persisted.
 */
export async function validateMarkerAgainstStore(
  marker: ProjectMarker,
  store: Pick<TimStore, 'resolveProjectLabel'>,
): Promise<ProjectMarker | null> {
  if (marker.project === INBOX_LABEL) return marker;
  let resolved;
  try {
    resolved = await store.resolveProjectLabel(marker.project);
  } catch (err) {
    console.warn(
      `[tim-hooks] .tim-project validation: DB lookup for "${marker.project}" ` +
        `failed (${(err as Error).message ?? err}) — accepting on pattern match only.`,
    );
    return marker;
  }
  if (resolved.status === 'found') {
    return { ...marker, project: resolved.label };
  }
  console.warn(
    `[tim-hooks] .tim-project has pattern-valid project label "${marker.project}" ` +
      `but no matching entry exists in the DB. Treating as corrupt.`,
  );
  return null;
}

/**
 * Shared/system directories where a `.tim-project` must never live.
 */
export function isUnsafeMarkerDir(dir: string): boolean {
  let resolved = path.resolve(dir);
  try { resolved = fs.realpathSync(resolved); } catch { /* nonexistent — compare as-is */ }
  let tmp = path.resolve(os.tmpdir());
  try { tmp = fs.realpathSync(tmp); } catch { /* keep resolved */ }
  return resolved === tmp || resolved === path.parse(resolved).root;
}

/** Atomically write JSON to `filePath` (tmp + rename — no torn reads on POSIX). */
export function writeMarkerAtomic(filePath: string, content: string): void {
  const tmp = `${filePath}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, filePath);
}

export class ExclusiveMarkerConflictError extends Error {
  constructor(public readonly filePath: string) {
    super(`Local marker already exists: ${filePath}`);
    this.name = 'ExclusiveMarkerConflictError';
  }
}

/** Publish a marker only when no local marker exists already. */
export function writeMarkerExclusive(cwd: string, marker: ProjectMarkerInput): ProjectMarker {
  if (!validateProjectLabel(marker.project)) {
    throw new Error(
      `[tim-hooks] writeMarkerExclusive: refusing to write invalid project label "${marker.project}" — ` +
        `expected ^[PLEN]\\d{4}$ (P0062, L0042, …). Marker not written.`,
    );
  }

  const filePath = markerPath(cwd);
  const tmp = `${filePath}.tmp.${process.pid}.${crypto.randomUUID()}`;
  const complete: ProjectMarker = { version: MARKER_VERSION, project: marker.project };
  let ownsTemp = false;

  try {
    fs.writeFileSync(tmp, JSON.stringify(complete, null, 2), { flag: 'wx' });
    ownsTemp = true;
    try {
      fs.linkSync(tmp, filePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new ExclusiveMarkerConflictError(filePath);
      }
      throw err;
    }
    return complete;
  } finally {
    if (ownsTemp) {
      try {
        fs.rmSync(tmp, { force: true });
      } catch {
        // Publication success or failure is authoritative; cleanup is best-effort.
      }
    }
  }
}

/** Write a project marker file. Always emits the current v3 schema. */
export function writeMarker(cwd: string, marker: ProjectMarkerInput): void {
  if (isUnsafeMarkerDir(cwd)) {
    console.warn(
      `[tim-hooks] writeMarker: refusing to write ${MARKER_FILENAME} in shared directory ` +
        `"${cwd}" (tmpdir / filesystem root). Marker not written — running markerless.`,
    );
    return;
  }
  if (!validateProjectLabel(marker.project)) {
    console.warn(
      `[tim-hooks] writeMarker: refusing to write invalid project label "${marker.project}" — ` +
        `expected ^[PLEN]\\d{4}$ (P0062, L0042, …). Marker not written.`,
    );
    return;
  }
  const p = markerPath(cwd);
  const upgraded: ProjectMarker = { version: MARKER_VERSION, project: marker.project };
  writeMarkerAtomic(p, JSON.stringify(upgraded, null, 2));
}

/**
 * Update the nearest `.tim-project` (walk-up from cwd) after tim_load_project.
 */
/** Project detection — cwd-only marker (no walk-up). */
export function detectProject(cwd: string): ProjectMarker | null {
  return discoverMarker(cwd, CWD_ONLY_MARKER_DISCOVERY_POLICY)?.marker ?? null;
}

export { LOCK_TTL_MS } from './constants.js';

export function acquireLock(cwd: string): boolean {
  const lockDir = path.join(cwd, TIM_META_DIR);
  const lock = summarizerLockPath(cwd);
  try {
    fs.mkdirSync(lockDir, { recursive: true });
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, ts: Date.now() }), { flag: 'wx' });
    return true;
  } catch {
    const age = lockAgeMs(lock);
    if (age !== null && age > LOCK_TTL_MS) {
      try {
        fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, ts: Date.now() }));
        return true;
      } catch {
        /* fall through: held */
      }
    }
    return false;
  }
}

/**
 * Age of a lock from its `ts`, or from the file's mtime when the body is
 * unreadable. An empty lock (a writer killed between create and write) was
 * once treated as held forever: ~/projects/tim carried one from 2026-09-21 to
 * 09-29 and no batch summary was spawned there in all that time.
 */
function lockAgeMs(lock: string): number | null {
  try {
    const raw = JSON.parse(fs.readFileSync(lock, 'utf8')) as { ts: number };
    if (typeof raw.ts === 'number') return Date.now() - raw.ts;
  } catch {
    /* unreadable body → mtime below */
  }
  try {
    return Date.now() - fs.statSync(lock).mtimeMs;
  } catch {
    return null;
  }
}

/** True when an active (non-stale) summarizer/session lock is held. */
export function isSessionLocked(cwd: string): boolean {
  const lock = summarizerLockPath(cwd);
  if (!fs.existsSync(lock)) return false;
  const age = lockAgeMs(lock);
  return age === null || age <= LOCK_TTL_MS;
}

export function releaseLock(cwd: string): void {
  try {
    fs.rmSync(summarizerLockPath(cwd), { force: true });
  } catch {
    /* ignore */
  }
}

export interface MarkerLocation {
  marker: ProjectMarker;
  dir: string;
}

/** Discovery policy for `discoverMarker` — single knob for walk-up scope. */
export type MarkerDiscoveryPolicy = FindMarkerOptions;

export interface FindMarkerOptions {
  /** Do not walk above this directory (isolates tests; ignores e.g. /tmp/.tim-project). */
  maxRoot?: string;
  /** Walk parent directories for a marker. */
  walkUp?: boolean;
  /** When walkUp is true, include ancestor markers at $HOME. Default false. */
  allowHome?: boolean;
}

/** Production default: walk-up from cwd, home ancestors allowed (statusline / sync paths). */
export const DEFAULT_MARKER_DISCOVERY_POLICY: MarkerDiscoveryPolicy = {
  walkUp: true,
  allowHome: true,
};

/** Cwd-only binding (session-start hook, checkpoint auto-load). */
export const CWD_ONLY_MARKER_DISCOVERY_POLICY: MarkerDiscoveryPolicy = {
  walkUp: false,
  allowHome: false,
};

function isInsideRoot(dir: string, root: string): boolean {
  const d = path.resolve(dir);
  const r = path.resolve(root);
  return d === r || d.startsWith(r + path.sep);
}

/** Test helper: env vars override findMarker scope for spawned CLI. */
export function findMarkerOptionsFromEnv(): FindMarkerOptions | undefined {
  const maxRoot = process.env.TIM_MARKER_MAX_ROOT?.trim();
  const walkUp = process.env.TIM_MARKER_WALK_UP === '1';
  const allowHome = process.env.TIM_MARKER_ALLOW_HOME === '1';
  if (!maxRoot && !walkUp && !allowHome) return undefined;
  return {
    ...(maxRoot ? { maxRoot } : {}),
    ...(walkUp ? { walkUp: true } : {}),
    ...(allowHome ? { allowHome: true } : {}),
  };
}

function isHomePath(dir: string): boolean {
  return path.resolve(dir) === path.resolve(os.homedir());
}

function pickMarkerLocation(candidates: MarkerLocation[]): MarkerLocation {
  return candidates.reduce((best, cur) =>
    path.resolve(cur.dir).length > path.resolve(best.dir).length ? cur : best,
  );
}

type ScanResult = MarkerLocation | null | 'corrupt';

function scanDirForMarker(dir: string): ScanResult {
  if (isUnsafeMarkerDir(dir)) return null;
  if (fs.existsSync(markerPath(dir))) {
    const marker = readMarker(dir);
    if (!marker) return 'corrupt';
    return { marker, dir };
  }
  const canonical = readCanonicalProject(dir);
  if (canonical) return { marker: canonical, dir };
  return null;
}

/**
 * Find a project marker from `startCwd` — the single discovery implementation.
 */
export function discoverMarker(
  startCwd: string,
  policy: MarkerDiscoveryPolicy = DEFAULT_MARKER_DISCOVERY_POLICY,
): MarkerLocation | null {
  const walkUp = policy.walkUp ?? true;
  const allowHome = policy.allowHome ?? true;
  const startResolved = path.resolve(startCwd);

  if (hasIgnoreFile(startResolved)) return null;

  if (!walkUp) {
    const result = scanDirForMarker(startResolved);
    if (result === 'corrupt') return null;
    return result;
  }

  const maxRoot = policy.maxRoot ? path.resolve(policy.maxRoot) : null;
  let dir = startResolved;
  const found: MarkerLocation[] = [];
  for (let i = 0; i < 256; i++) {
    // An ignored directory ends the walk: nothing above it may claim this cwd.
    if (dir !== startResolved && hasIgnoreFile(dir)) break;
    const result = scanDirForMarker(dir);
    if (result === 'corrupt') return null;
    if (result) found.push(result);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    if (maxRoot && isInsideRoot(dir, maxRoot) && !isInsideRoot(parent, maxRoot)) break;
    dir = parent;
  }
  if (found.length === 0) return null;

  const filtered = found.filter((loc) => {
    if (allowHome) return true;
    if (!isHomePath(loc.dir)) return true;
    return path.resolve(loc.dir) === startResolved;
  });
  if (filtered.length === 0) return null;
  return pickMarkerLocation(filtered);
}

/**
 * Back-compat wrapper: when `options` is omitted, cwd-only (historical default).
 */
export function findMarker(startCwd: string, options?: FindMarkerOptions): MarkerLocation | null {
  if (!options) {
    return discoverMarker(startCwd, CWD_ONLY_MARKER_DISCOVERY_POLICY);
  }
  return discoverMarker(startCwd, {
    walkUp: options.walkUp ?? false,
    allowHome: options.allowHome ?? false,
    ...(options.maxRoot ? { maxRoot: options.maxRoot } : {}),
  });
}

/**
 * Substance carried by a start directive, pre-assembled by the caller. marker.ts is
 * imported by hooks that must stay fast, so it never touches the store itself — the
 * caller reads the store and hands the finished text in (see ./session-briefing.ts).
 */
export interface DirectiveBriefing {
  /** Titles of the recorded entries (./title-index.ts); only on the automatic start path. */
  titleIndex?: TitleGroup[];
  /** Heading detail for the previous session, e.g. "2026-08-05 · 42 exchanges". */
  previousSessionLabel?: string;
  /** Condensed previous-session summary; newlines are preserved verbatim. */
  previousSessionSummary?: string;
  /** Raw turns of the previous session that no batch summary covers, oldest first. */
  recentExchanges?: string[];
  /** Date label for a handoff from a different session than the one shown above. */
  latestHandoffLabel?: string;
  latestHandoffNote?: string;
  /** Open work lines (tasks, next steps), already formatted and bounded. */
  openWork?: string[];
  /**
   * Stale-brief warning plus up to five commit subjects. Kept out of the
   * token split: it must show even when the brief has no session text, and
   * it must not steal the open-work budget.
   */
  staleBrief?: string[];
  /**
   * Set when this start tombstoned empty session skeletons. Omitted when
   * nothing was reaped, so the directive text stays unchanged.
   */
  reapedNotice?: string;
  /** Related project neighbours (label, name, description, load hint). */
  relatedProjectLines?: string[];
  /**
   * Related-project session summaries newer than this project's newest
   * substantive session. Context only — never neighbour handoff notes.
   */
  neighbourActivity?: Array<{
    label: string;
    displayName: string;
    sessions: Array<{ date: string; summary: string }>;
    more: number;
    unsummarized: string[];
    interfacesLine?: string;
  }>;
}

/** The other blocks of a start text never squeeze the title index below this. */
const MIN_TITLE_INDEX_BYTES = 3000;

/** Renders the content half of a directive; empty when there is nothing to say. */
function briefingBlock(briefing?: DirectiveBriefing): string[] {
  if (!briefing) return [];
  const out: string[] = [];

  const summary = briefing.previousSessionSummary?.trim();
  const label = briefing.previousSessionLabel?.trim();
  if (summary) {
    out.push('', `── Previous session${label ? ` (${label})` : ''} ──`, summary);
  }

  const recent = (briefing.recentExchanges ?? []).map(b => b.trimEnd()).filter(b => b.trim());
  if (recent.length > 0) {
    // Carries the session label when no summary did — a session the summarizer never
    // reached renders these turns and nothing else.
    const heading = summary
      ? '── Since the last summary ──'
      : `── Previous session${label ? ` (${label})` : ''}, not yet summarized ──`;
    out.push('', heading, ...recent);
  }

  const handoffLabel = briefing.latestHandoffLabel?.trim();
  const handoffNote = briefing.latestHandoffNote?.trim();
  if (handoffLabel && handoffNote) {
    out.push('', `── Latest handoff (${handoffLabel}) ──`, handoffNote);
  }

  const openWork = (briefing.openWork ?? []).map(l => l.trimEnd()).filter(l => l.trim());
  if (openWork.length > 0) {
    out.push('', '── Open work ──', ...openWork);
  }

  const stale = (briefing.staleBrief ?? []).map(l => l.trimEnd()).filter(l => l.trim());
  if (stale.length > 0) {
    out.push('', ...stale);
  }

  const notice = briefing.reapedNotice?.trim();
  if (notice) out.push('', notice);

  const related = (briefing.relatedProjectLines ?? []).map(l => l.trimEnd()).filter(l => l.trim());
  if (related.length > 0) {
    out.push('', '── Related projects ──', ...related, RELATED_PROJECTS_WORK_HINT);
  }

  const activity = briefing.neighbourActivity ?? [];
  if (activity.length > 0) {
    out.push(
      '',
      '## Meanwhile in related projects',
      "context only — your next step is this project's handoff above",
    );
    for (const n of activity) {
      out.push('', `${n.label} — ${n.displayName}`);
      for (const s of n.sessions) out.push(`- ${s.date} · ${s.summary}`);
      if (n.more > 0) out.push(`- +${n.more} more — tim_resume_topic({topic:"<topic>"})`);
      if (n.unsummarized.length > 0) {
        out.push(`- not yet summarized: ${n.unsummarized.join(', ')}`);
      }
      if (n.interfacesLine) out.push(n.interfacesLine);
    }
  }

  return out;
}

function actionLine(projectLabel: string, tail: string): string {
  return `ACTION: call tim_load_project(label="${projectLabel}") once to bind this session and ` +
    `get the full project brief — the open-work lines above need not be re-queried. ${tail}`;
}

/**
 * With a title index the agent can work from the start text, so the brief is offered for what
 * the index leaves out. The order to call stays when nothing else would record the session.
 */
function closingLine(projectLabel: string, tail: string, indexed: boolean, needsBinding: boolean): string {
  if (!indexed || needsBinding) return actionLine(projectLabel, tail);
  return `Call tim_load_project(label="${projectLabel}") when all open tasks, the last handoff or earlier ` +
    `sessions matter, for example to continue earlier work. ${tail}`;
}

/**
 * Head, title index, the other blocks, closing line. With an index the whole text stays below
 * the host limit: the index takes what the rest leaves, and if the rest alone is too long its
 * last lines go, counted.
 */
function assembleDirective(
  head: string[],
  briefing: DirectiveBriefing | undefined,
  close: (indexed: boolean) => string,
): string {
  const block = briefingBlock(briefing);
  const groups = briefing?.titleIndex ?? [];
  if (groups.length === 0) return [...head, ...block, '', close(false)].join('\n');

  const size = (lines: string[]): number => Buffer.byteLength(lines.join('\n'), 'utf8');
  const tail = ['', close(true)];
  const blockMax = START_TEXT_MAX_BYTES - size([...head, '', ...tail]) - MIN_TITLE_INDEX_BYTES;
  let cut = 0;
  const cutLine = (): string[] => cut > 0 ? [`(+${cut} lines left out here: host limit for start texts)`] : [];
  while (block.length > 0 && size([...block, ...cutLine()]) > blockMax) {
    if (block.pop()!.trim()) cut += 1;
  }
  const rest = [...block, ...cutLine(), ...tail];
  const index = renderTitleIndex(groups, START_TEXT_MAX_BYTES - size([...head, '', '', ...rest]));
  return [...head, '', ...index, ...rest].join('\n');
}

/**
 * Shared, harness-agnostic directive text. Every start hook emits exactly this.
 * With a `briefing` it carries the recorded titles and open work inline, so the
 * next session is briefed even if the model never makes the tim_load_project call.
 * `needsBinding`: no turn-end hook will record this session, only the call does.
 */
export function buildLoadDirective(
  projectLabel: string,
  markerDir: string,
  bindingLabel?: string,
  briefing?: DirectiveBriefing,
  needsBinding = true,
): string {
  const display = bindingLabel?.trim() || projectLabel;
  return assembleDirective(
    [
      `📍 TIM project marker detected (.tim-project in ${markerDir}).`,
      `This session is bound to TIM project ${display}.`,
    ],
    briefing,
    indexed => closingLine(
      projectLabel,
      `The project is already decided by this marker — do NOT ask which project. ` +
        `The TIM marker is authoritative for this turn.`,
      indexed,
      needsBinding,
    ),
  );
}

/** Directive when project comes from TIM session metadata (no local .tim-project): already bound. */
export function buildSessionDirective(
  projectLabel: string,
  cwd: string,
  bindingLabel?: string,
  briefing?: DirectiveBriefing,
): string {
  const display = bindingLabel?.trim() || projectLabel;
  return assembleDirective(
    [
      `📍 TIM session bound to project ${display} (TIM store, cwd ${cwd}).`,
      `This session is bound to TIM project ${display}.`,
    ],
    briefing,
    indexed => closingLine(
      projectLabel,
      `The project is already decided by this TIM session — do NOT ask which project. ` +
        `The TIM binding is authoritative for this turn.`,
      indexed,
      false,
    ),
  );
}
