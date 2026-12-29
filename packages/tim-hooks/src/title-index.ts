import { resolveBugStatusFromMetadata, isClosedBugStatus } from 'tim-core';
import { buildTemporalEligibilitySql, temporalEligibilityParams, type TimStore } from 'tim-store';

/**
 * Titles of a project's recorded entries for the session-start text. The agent sees what
 * is recorded and looks a text up by its title, instead of being told to load a brief first.
 */
export interface TitleGroup {
  name: string;
  /** Newest first. */
  titles: string[];
}

/**
 * Size limit of one start text in UTF-8 bytes, which also bounds its characters. Claude Code
 * cuts a hook string at 10,000 characters, Codex at 2,500 estimated tokens (4 bytes each).
 * Below 9,500 by the session-id line agentSessionStartEnvelope appends for other hosts.
 */
export const START_TEXT_MAX_BYTES = 9300;

const TITLE_MAX_CHARS = 140;
/** Project whose Rules bind every project; tim_load_project shows them too. */
const GLOBAL_RULES_PROJECT = 'P0000';

const GROUPS = ['Rules', 'Global rules', 'Decisions', 'Facts and learnings', 'Open bugs'] as const;
type GroupName = typeof GROUPS[number];

const byteLength = (text: string): number => Buffer.byteLength(text, 'utf8');

/** Not deleted, not irrelevant, not secret. Sections are pruned by it, so a secret one hides its subtree. */
const visible = (alias: string): string =>
  `${alias}.tombstoned_at IS NULL AND ${alias}.irrelevant = 0
   AND COALESCE(json_extract(${alias}.metadata, '$.secret'), 0) NOT IN (1, '1')`;

/** "[superseded …]" at the start of a title marks an entry kept for history; the brief's rules skip it too. */
const notRetired = (alias: string): string => `trim(${alias}.title) NOT LIKE '[superseded%'`;

function clipTitle(title: string): string {
  const line = title.replace(/\s+/g, ' ').trim();
  if (line.length <= TITLE_MAX_CHARS) return line;
  // Never end on half a surrogate pair.
  return `${line.slice(0, TITLE_MAX_CHARS - 1).replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…`;
}

/**
 * Entries filed directly in the listed sections or their subsections. Sessions, summaries and
 * commits live under roots of their own and are never visited. Hidden the way tim_search hides:
 * secret, suppressed, superseded or no longer valid. Empty when the project itself has none.
 */
export function collectTitleIndex(store: TimStore, projectLabel: string): TitleGroup[] {
  const db = store.getDb();
  const now = Date.now();
  const patterns = (db.prepare(
    'SELECT pattern FROM suppressed WHERE expires_at IS NULL OR expires_at > ?',
  ).all(new Date(now).toISOString()) as Array<{ pattern: string }>).map(r => r.pattern.toLowerCase());

  // CROSS JOIN keeps SQLite on idx_entries_parent; its own plan scans the whole table.
  const rows = db.prepare(`
    WITH RECURSIVE sec(id, grp) AS (
      SELECT s.id, CASE
        WHEN json_extract(p.metadata, '$.label') <> @label THEN 'Global rules'
        WHEN lower(s.title) = 'rules' THEN 'Rules'
        WHEN lower(s.title) = 'decisions' THEN 'Decisions'
        WHEN lower(s.title) = 'bugs' THEN 'Open bugs'
        ELSE 'Facts and learnings' END
      FROM entries p JOIN entries s ON s.parent_id = p.id
      WHERE json_extract(p.metadata, '$.label') IN (@label, '${GLOBAL_RULES_PROJECT}')
        AND json_extract(p.metadata, '$.kind') = 'project'
        AND ${visible('p')} AND ${visible('s')}
        AND (lower(s.title) = 'rules' OR (json_extract(p.metadata, '$.label') = @label
          AND lower(s.title) IN ('decisions', 'usage', 'learnings', 'bugs')))
      UNION
      SELECT c.id, sec.grp FROM sec CROSS JOIN entries c ON c.parent_id = sec.id
      WHERE json_extract(c.metadata, '$.kind') = 'section' AND ${visible('c')} AND ${notRetired('c')}
    )
    SELECT sec.grp AS grp, e.title AS title,
      ${patterns.length > 0 ? 'e.content' : "''"} AS content,
      CASE WHEN sec.grp = 'Open bugs' THEN e.metadata END AS bug
    FROM sec CROSS JOIN entries e ON e.parent_id = sec.id
    WHERE COALESCE(json_extract(e.metadata, '$.kind'), '') <> 'section' AND ${visible('e')}
      AND trim(e.title) <> '' AND ${notRetired('e')}
      AND (json_type(e.metadata, '$.temporal') IS NULL OR (1 ${buildTemporalEligibilitySql(now, 'e')}))
    ORDER BY e.updated_at DESC, e.id DESC
  `).raw().all({ label: projectLabel }, ...temporalEligibilityParams(now)) as Array<
    [grp: GroupName, title: string, content: string, bug: string | null]
  >;

  const byGroup = new Map<GroupName, string[]>(GROUPS.map(name => [name, []]));
  for (const [grp, title, content, bug] of rows) {
    if (bug && isClosedBugStatus(resolveBugStatusFromMetadata(JSON.parse(bug)))) continue;
    if (patterns.length > 0) {
      const text = `${title}\n${content}`.toLowerCase();
      if (patterns.some(p => text.includes(p))) continue;
    }
    byGroup.get(grp)!.push(title);
  }
  const groups = GROUPS.map(name => ({ name, titles: byGroup.get(name)! })).filter(g => g.titles.length > 0);
  // Global rules alone are no record of this project.
  return groups.some(g => g.name !== 'Global rules') ? groups : [];
}

const INTRO = [
  '── Recorded in this project (titles only, newest first) ──',
  'This is an index of the recorded entries; the binding detail is in their text. '
    + 'tim_search with a few words of a title returns the entry; an excerpt that ends in "…" is cut, tim_read({ id, include_body: true }) returns all of it. '
    + '"+N more" counts older titles not listed here; tim_search finds them too.',
];

/**
 * The index within `maxBytes`. Every group gets the same share, and what a short group does not
 * need goes to the longer ones. Whole titles only; what does not fit is counted.
 */
export function renderTitleIndex(groups: TitleGroup[], maxBytes: number): string[] {
  if (groups.length === 0) return [];
  const bodies = groups.map(({ name, titles }) => {
    // A search limited to the bound project cannot find these.
    const where = name === 'Global rules' ? `, in project ${GLOBAL_RULES_PROJECT}: search without root` : '';
    const heading = `${name} (${titles.length}${where}):`;
    // "+N more" and the blank line are part of the group's cost.
    const fixed = byteLength(`\n\n${heading}\n+${titles.length} more`);
    return { heading, titles, fixed, lines: [] as string[] };
  });
  let left = maxBytes - byteLength(INTRO.join('\n'));
  // Cheapest group first: its unused share is then already back in the pot for the next one.
  const cost = (b: typeof bodies[number], cap: number): number => {
    let used = b.fixed;
    b.lines = [];
    for (const title of b.titles) {
      const line = `- ${clipTitle(title)}`;
      const bytes = byteLength(line) + 1;
      if (used + bytes > cap) break;
      used += bytes;
      b.lines.push(line);
    }
    return used;
  };
  const byNeed = bodies.map(b => ({ b, need: cost(b, left) })).sort((x, y) => x.need - y.need);
  byNeed.forEach(({ b }, i) => { left -= cost(b, Math.floor(left / (byNeed.length - i))); });

  return [...INTRO, ...bodies.flatMap(b => {
    const more = b.titles.length - b.lines.length;
    return ['', b.heading, ...b.lines, ...(more > 0 ? [`+${more} more`] : [])];
  })];
}
