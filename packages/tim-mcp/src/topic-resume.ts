// Retrieval by topic: what a project recorded about a subject, in the order it
// happened, plus the one live handoff from the newest session that touched it.
// Replaces the recency-picked previous session that used to be injected into
// every session start whether it was relevant or not.
//
// Two retrieval paths, unioned, because neither alone finds the topic. Tags are
// exact and exhaustive but only match a name somebody coined: measured against
// the live database, the tag for the viewer work is `#tim-inspector`, so asking
// for "tim-viewer" returned nothing while full text found the same batches by
// their bodies. Full text is forgiving but bm25-ranked and truncating, so it
// cannot promise completeness the way the tag scan does.
//
// Requiring every word finds nothing for a topic given as many words, or in
// German when the summaries are English. So a third path takes any topic word
// (minus a few generic tokens). That set is noisy at the tail: with a Jev key a
// session stays only if Jev says it is about the topic; without a key, or when
// Jev does not answer, only the best-ranked sessions are added. Those are a
// guess: they fill free places and never displace a certain hit or its note.
import type { Entry } from 'tim-core';
import { askJev, jevNoul, resolveEntrySearchStatus, resolveJevApiKey, truncateSummary } from 'tim-core';
import type { TimStore } from 'tim-store';
import {
  KIND_BATCH,
  KIND_SESSION,
  KIND_SUMMARY_ROOT,
  deriveSessionCoverage,
  interfacesPointerLine,
  listRelatedProjects,
  projectDisplayNameFromEntry,
} from 'tim-store';
import { recentExchanges } from 'tim-hooks';

/** How much raw tail to render. Same order of magnitude as the old briefing's. */
const RAW_TAIL_MAX_CHARS = 2000;
/** Enough to cover a project's whole history under one tag without unbounded output. */
const MAX_TAG_HITS = 500;
/** Ranked candidates to pull before the recency cap picks among them. */
const MAX_FTS_HITS = 200;
/**
 * Raw turns match the topic's words in bulk and carry no tags, so they crowd a
 * ranked page out of the summaries that are the point of this view. They are
 * still reachable — the newest session's uncovered tail is rendered below.
 */
const FLOODING_KINDS = ['exchange'];
/** Sessions rendered by default: enough to see the arc, few enough to read. */
const DEFAULT_SESSION_LIMIT = 10;

/**
 * One session's account of the topic. A session, not a batch: batches are an
 * artifact of the batching cadence — nobody worked "in batch 3" — and rendering
 * them separately reprints a session's intermediate states as if each were its
 * conclusion. Measured on the live view for "tim-viewer": one session
 * contributed three batches whose last one says the earlier decisions are
 * superseded, while the two superseded ones were rendered above it with equal
 * authority.
 */
export interface TopicWorkHit {
  entry: Entry;
  /** Project display name for cross-project recall lines. */
  projectTag: string;
}

export interface TopicSessionHit {
  sessionId: string;
  date: string;
  /** Project display name when sessions come from related projects. */
  projectTag: string;
  summary: string;
  /**
   * `rollup` — the session's own summary, written across all its batches, which
   * is where supersession within the session is already resolved.
   * `batches` — the fallback for the sessions whose Summary root is empty (21 of
   * 312 after the backfill, all of them one- or two-batch sessions where a rollup
   * would add nothing); without it those sessions vanish from the history.
   */
  source: 'rollup' | 'batches';
  /** Batches that matched, kept for the count the fallback case reports. */
  batchCount: number;
  /** In by rank alone: it shares some topic words, nothing confirmed the topic. */
  someWordsOnly?: true;
}

export interface TopicResume {
  /** What was asked for, as the user wrote it. */
  topic: string;
  /** The tag form that was looked up alongside the full-text search. */
  tag: string;
  projectLabel: string;
  /** Batch summaries matching the topic, oldest first — capped to the newest `limit` sessions. */
  sessions: TopicSessionHit[];
  /**
   * How many sessions matched before the cap, so a partial history says it is one.
   * Ranked extras cut off beside certain hits are not counted: no history is lost.
   */
  sessionsMatched: number;
  /** Matched entries absorbed into the rendered session blocks, for the remainder line. */
  matchedEntries: number;
  /** Tasks, bugs and ideas matching the topic. */
  work: TopicWorkHit[];
  /**
   * The newest session among the certain hits (among the ranked ones when nothing
   * is certain) — the only one whose note and turns are shown.
   */
  newest?: { sessionId: string; date: string; handoffNote?: string; rawTurns: string[] };
  /** Sessions that share some words but ranked too low to show; 0 beside certain hits. */
  rankedLeftOut: number;
  /** Sessions with turns no summary covers because the summarizer failed: this view may miss them. */
  waitingForSummary: number;
  /** Total entries matched, including the kinds this view does not render. */
  otherHits: number;
  /** `Interfaces: <id> (<name>)` for each neighbour whose sessions or work are shown. */
  neighbourInterfaces?: string[];
}

/**
 * Task/bug/idea, across the three places status bookkeeping actually lives.
 * `metadata.type` has no 'bug' member — bugs are recognised by kind — so the
 * kind check is not redundant with the type check.
 */
function isWorkEntry(e: Entry): boolean {
  const kind = e.metadata.kind;
  return e.metadata.task !== undefined
    || kind === 'task' || kind === 'bug' || kind === 'idea'
    || e.metadata.type === 'idea';
}

/**
 * Walk a batch summary up to its session: batch → Summary root → session node.
 * The batch carries no session id of its own, and the tree is the only place the
 * relation is recorded.
 */
async function sessionOfBatch(
  store: TimStore,
  batch: Entry,
): Promise<{ session: Entry; summaryRoot: Entry } | null> {
  if (!batch.parentId) return null;
  const summaryRoot = await store.read(batch.parentId);
  if (!summaryRoot || summaryRoot.metadata.kind !== KIND_SUMMARY_ROOT) return null;
  if (!summaryRoot.parentId) return null;
  const session = await store.read(summaryRoot.parentId);
  if (!session || session.metadata.kind !== KIND_SESSION) return null;
  return { session, summaryRoot };
}

function sessionDate(session: Entry): string {
  return typeof session.metadata.date === 'string' ? session.metadata.date : session.createdAt;
}

/** OR hits judged together. One HTTP call, eight sessions — measured on P0063. */
const JEV_CHUNK = 8;
/**
 * Widened sessions judged per call, newest first — six chunks sent at once, so
 * one topic costs about one Jev round-trip instead of up to 38 serial ones.
 */
const JEV_MAX_SESSIONS = 48;
/** Below this the widened session stays out. 0.70 kept more noise than it saved. */
const JEV_KEEP = 0.75;
/** Rollup prefix Jev actually reads. Longer text did not change the decision. */
const JEV_ENTRY_CHARS = 550;
/** Summaries, not commits. A short page of commits starved the text Jev judges. */
const WIDEN_LIMIT = 300;
/** Sessions taken by rank alone, without Jev. Past this many, precision falls off. */
const MAX_RANKED_SESSIONS = 6;
/** Notes, tasks and bugs taken by rank, beside the ones that match every word. */
const MAX_RANKED_WORK = 12;
/**
 * These match the structural tag `#session-summary` or the product name, so an
 * OR of them is the whole history. Jev does not reliably reject that flood.
 */
const GENERIC_OR_TOKENS = new Set(['tim', 'session', 'sessions', 'node', 'nodes']);

type SessionCandidate = {
  date: string;
  summaryRoot: Entry;
  batches: Entry[];
  absorbed: number;
  someWordsOnly?: true;
};

function remember(
  candidates: Map<string, SessionCandidate>,
  session: Entry,
  summaryRoot: Entry,
  batch?: Entry,
): void {
  const known = candidates.get(session.id);
  const record = known ?? {
    date: sessionDate(session),
    summaryRoot,
    batches: [] as Entry[],
    absorbed: 0,
  };
  if (batch) record.batches.push(batch);
  // Every hit that lands in a session block, so the "further entries" footer
  // can subtract what was actually accounted for rather than block count.
  record.absorbed += 1;
  candidates.set(session.id, record);
}

async function absorbHit(
  store: TimStore,
  candidates: Map<string, SessionCandidate>,
  hit: Entry,
  skipSessionIds?: ReadonlySet<string>,
): Promise<void> {
  if (hit.metadata.kind === KIND_BATCH) {
    const located = await sessionOfBatch(store, hit);
    if (!located || skipSessionIds?.has(located.session.id)) return;
    remember(candidates, located.session, located.summaryRoot, hit);
    return;
  }
  // A Summary root carries the session's aggregated tags and its rollup text,
  // so it matches topics its individual batches never spell out. It used to be
  // counted only in the "kinds this view does not render" footer — while
  // holding exactly the text this view now wants.
  if (hit.metadata.kind === KIND_SUMMARY_ROOT && hit.parentId) {
    const session = await store.read(hit.parentId);
    if (!session || session.metadata.kind !== KIND_SESSION) return;
    if (skipSessionIds?.has(session.id)) return;
    remember(candidates, session, hit);
  }
}

/** Topic words for the ranked search. Generic tokens are dropped, not quoted. */
function orTopicTerms(topic: string): string[] {
  return topic
    .replace(/^#/, '')
    .replace(/[-_]+/g, ' ')
    .split(/\s+/)
    .map(term => term.trim())
    .filter(term => term.length > 0 && !GENERIC_OR_TOKENS.has(term.toLowerCase()));
}

/**
 * What Jev should judge: the rollup when the session has one, otherwise the
 * earliest matched batch — the same account the view would show.
 */
function jevJudgementText(rec: SessionCandidate): string {
  const rollup = (rec.summaryRoot.content ?? '').trim();
  if (rollup) return rollup.slice(0, JEV_ENTRY_CHARS);
  const first = [...rec.batches].sort(
    (a, b) => (Number(a.metadata.batch_index) || 0) - (Number(b.metadata.batch_index) || 0),
  )[0];
  return (first?.content ?? '').trim().slice(0, JEV_ENTRY_CHARS);
}

/**
 * Union the sessions that match any topic word into `candidates`: the ones Jev
 * keeps, or the best-ranked few when no Jev answer came at all. Sessions already
 * found by the tag or AND path are not sent and are not touched. A null chunk
 * beside an answered one is dropped whole. Returns how many were left out by rank.
 */
async function mergeWidenedSessions(
  store: TimStore,
  projectLabel: string,
  topic: string,
  words: string,
  candidates: Map<string, SessionCandidate>,
): Promise<number> {
  const widenedHits = await store.searchFts(words, WIDEN_LIMIT, {
    project: projectLabel,
    ftsQueryMode: 'ranked',
    includeKinds: [KIND_BATCH, KIND_SUMMARY_ROOT],
  });

  // In rank order: a session stands where its best hit stands.
  const byRank = new Map<string, SessionCandidate>();
  for (const hit of widenedHits) await absorbHit(store, byRank, hit);
  const best = [...byRank].slice(0, MAX_RANKED_SESSIONS);
  for (const id of candidates.keys()) byRank.delete(id);
  if (byRank.size === 0) return 0;
  if (resolveJevApiKey() && await mergeJevKept(topic, byRank, candidates)) return 0;
  for (const [id, rec] of best) {
    if (!candidates.has(id)) candidates.set(id, { ...rec, absorbed: 0, someWordsOnly: true });
  }
  return [...byRank.keys()].filter(id => !candidates.has(id)).length;
}

/** False when Jev answered nothing, so the caller can fall back to the ranking. */
async function mergeJevKept(
  topic: string,
  fresh: Map<string, SessionCandidate>,
  candidates: Map<string, SessionCandidate>,
): Promise<boolean> {
  // Newest first: the recency cap renders the newest sessions, so older widened
  // hits past the budget could not have been shown anyway.
  const ordered = [...fresh.entries()]
    .sort((a, b) => b[1].date.localeCompare(a[1].date) || b[0].localeCompare(a[0]))
    .slice(0, JEV_MAX_SESSIONS);
  const chunks: Array<typeof ordered> = [];
  for (let i = 0; i < ordered.length; i += JEV_CHUNK) chunks.push(ordered.slice(i, i + JEV_CHUNK));
  let answered = false;
  await Promise.all(chunks.map(async chunk => {
    const entries = chunk.map(([, rec], n) => `E${n}: ${jevJudgementText(rec)}`);
    const questions: Record<string, { type: 'noul'; instructions: string }> = {};
    chunk.forEach((_, n) => {
      questions[`e${n}`] = { type: 'noul', instructions: `Is entry E${n} about the topic?` };
    });
    const answers = await askJev('topic-recall', { topic, entries }, questions);
    if (!answers) return;
    answered = true;
    chunk.forEach(([id, rec], n) => {
      const noul = jevNoul(answers, `e${n}`);
      // Widened hits are not in `otherHits`. Counting them as absorbed would
      // shrink the remainder line and hide a note the tag scan actually found.
      if (noul !== undefined && noul >= JEV_KEEP) candidates.set(id, { ...rec, absorbed: 0 });
    });
  }));
  return answered;
}

type TaggedSessionCandidate = SessionCandidate & { projectLabel: string };

async function gatherTopicForProject(
  store: TimStore,
  projectLabel: string,
  topic: string,
  needle: string,
  words: string,
): Promise<{ candidates: Map<string, SessionCandidate>; hits: Entry[]; leftOut: number }> {
  // The generic tokens go: `session` alone would rank every summary.
  const rankedWords = orTopicTerms(topic).join(' ');
  const [tagged, matched, ranked] = await Promise.all([
    store.searchByTag(needle, MAX_TAG_HITS, projectLabel, { skipTemporalEligibility: true }),
    store.searchFts(words, MAX_FTS_HITS, {
      project: projectLabel,
      ftsQueryMode: 'literal',
      excludeKinds: FLOODING_KINDS,
    }),
    store.searchFts(rankedWords, MAX_RANKED_WORK, {
      project: projectLabel,
      ftsQueryMode: 'ranked',
      excludeKinds: [...FLOODING_KINDS, KIND_BATCH, KIND_SUMMARY_ROOT],
    }),
  ]);
  const hits = [...new Map([...tagged, ...matched, ...ranked].map(e => [e.id, e])).values()];
  const candidates = new Map<string, SessionCandidate>();
  for (const hit of hits) await absorbHit(store, candidates, hit);
  const leftOut = await mergeWidenedSessions(store, projectLabel, topic, rankedWords, candidates);
  return { candidates, hits, leftOut };
}

async function projectDisplayTag(store: TimStore, projectLabel: string): Promise<string> {
  const entry = await store.read(projectLabel);
  if (entry && entry.metadata.kind === 'project') {
    return projectDisplayNameFromEntry(entry);
  }
  return projectLabel;
}

export async function collectTopicResume(
  store: TimStore,
  projectLabel: string,
  topic: string,
  limit: number = DEFAULT_SESSION_LIMIT,
): Promise<TopicResume> {
  const needle = topic.startsWith('#') ? topic : `#${topic}`;
  // Topics arrive tag-shaped ("sync-server"), and FTS5 reads a quoted
  // "sync-server" as the adjacent phrase `sync server` — so the hyphen silently
  // demands a word order the prose never has to use. Measured in P0063:
  // "sync-server" matched no batch summary at all, while the same words as
  // separate terms matched several. Splitting them turns the phrase into an AND:
  // those hits are certain, the ranked search adds the ones matching some words.
  const words = topic.replace(/^#/, '').replace(/[-_]+/g, ' ');

  const neighbours = await listRelatedProjects(store, projectLabel);
  const tagNeighbours = neighbours.length > 0;
  const projectLabels = [projectLabel, ...neighbours.map(n => n.label)];
  const tagByLabel = new Map<string, string>();
  if (tagNeighbours) {
    tagByLabel.set(projectLabel, await projectDisplayTag(store, projectLabel));
    for (const n of neighbours) tagByLabel.set(n.label, n.displayName);
  }

  const merged = new Map<string, TaggedSessionCandidate>();
  const hits: Entry[] = [];
  const hitIds = new Set<string>();
  const work: TopicWorkHit[] = [];
  const workLabels = new Set<string>();

  const gatheredByLabel = await Promise.all(
    projectLabels.map(label => gatherTopicForProject(store, label, topic, needle, words)),
  );
  for (let i = 0; i < projectLabels.length; i++) {
    const label = projectLabels[i]!;
    const projectTag = tagNeighbours ? (tagByLabel.get(label) ?? label) : '';
    const gathered = gatheredByLabel[i]!;
    for (const hit of gathered.hits) {
      if (hitIds.has(hit.id)) continue;
      hitIds.add(hit.id);
      hits.push(hit);
      if (isWorkEntry(hit)) {
        work.push({ entry: hit, projectTag });
        workLabels.add(label);
      }
    }
    for (const [sessionId, rec] of gathered.candidates) {
      merged.set(sessionId, { ...rec, projectLabel: label });
    }
  }

  // Certain hits first. By date alone, a newer session that shares one word with
  // the topic would supply the handoff note and push a tagged session past the cap.
  const byRecency = [...merged.entries()].sort(
    (a, b) => Number(a[1].someWordsOnly ?? false) - Number(b[1].someWordsOnly ?? false)
      || b[1].date.localeCompare(a[1].date) || b[0].localeCompare(a[0]),
  );
  const certain = byRecency.filter(([, rec]) => !rec.someWordsOnly).length;

  // Cap by session, then render chronologically. Selecting the newest and
  // rendering newest-first are different things: the second would make a topic's
  // history read backwards to buy the same bound.
  const keptRecords = byRecency.slice(0, Math.max(1, limit));
  const sessionsMatched = certain > 0 ? Math.max(certain, keptRecords.length) : byRecency.length;
  const matchedEntries = keptRecords.reduce((n, [, rec]) => n + rec.absorbed, 0);
  const rendered: TopicSessionHit[] = [...keptRecords]
    .sort((a, b) => a[1].date.localeCompare(b[1].date) || a[0].localeCompare(b[0]))
    .map(([sessionId, { date, summaryRoot, batches, projectLabel: srcLabel, someWordsOnly }]) => {
      const loose = someWordsOnly ? { someWordsOnly } : {};
      const projectTag = tagNeighbours ? (tagByLabel.get(srcLabel) ?? srcLabel) : '';
      const rollup = (summaryRoot.content ?? '').trim();
      if (rollup) {
        return {
          sessionId,
          date,
          projectTag,
          summary: truncateSummary(rollup, summaryRoot.id),
          source: 'rollup' as const,
          batchCount: batches.length,
          ...loose,
        };
      }
      // 94 Summary roots in the live database are empty. Dropping those sessions
      // would silently shorten the history; their batches are all there is.
      const ordered = [...batches].sort(
        (a, b) => (Number(a.metadata.batch_index) || 0) - (Number(b.metadata.batch_index) || 0),
      );
      return {
        sessionId,
        date,
        projectTag,
        summary: ordered
          .map(b => truncateSummary((b.content ?? '').trim(), b.id))
          .join('\n'),
        source: 'batches' as const,
        batchCount: ordered.length,
        ...loose,
      };
    });

  const newestEntry = byRecency[0];

  let newest: TopicResume['newest'];
  if (newestEntry) {
    const [sessionId, { date, summaryRoot }] = newestEntry;
    const note = summaryRoot.metadata.handoff_note;
    // The note and the turns come from the same session, always. A note from one
    // session beside turns from another would read as one state of the work and
    // describe two.
    newest = {
      sessionId,
      date,
      ...(typeof note === 'string' && note.trim() ? { handoffNote: note.trim() } : {}),
      rawTurns: await recentExchanges(store, sessionId, RAW_TAIL_MAX_CHARS).catch(() => []),
    };
  }

  const shownLabels = new Set([...workLabels, ...keptRecords.map(([, rec]) => rec.projectLabel)]);
  const neighbourInterfaces: string[] = [];
  for (const n of neighbours) {
    if (!shownLabels.has(n.label)) continue;
    const line = await interfacesPointerLine(store, n.label, n.displayName);
    if (line) neighbourInterfaces.push(line);
  }

  return {
    topic,
    tag: needle,
    projectLabel,
    ...(neighbourInterfaces.length > 0 ? { neighbourInterfaces } : {}),
    sessions: rendered,
    sessionsMatched,
    matchedEntries,
    work,
    newest,
    rankedLeftOut: certain > 0 ? 0 : gatheredByLabel.reduce((n, g) => n + g.leftOut, 0),
    waitingForSummary: await countWaitingSessions(store, projectLabels),
    otherHits: hits.length,
  };
}

/** The sessions tim_doctor reports as waiting: a failure mark and turns no summary covers. */
async function countWaitingSessions(store: TimStore, projectLabels: string[]): Promise<number> {
  const marked = store.getDb().prepare(`
    SELECT id FROM entries
    WHERE json_extract(metadata, '$.kind') = ? AND json_type(metadata, '$.summary_failure') = 'object'
      AND json_extract(metadata, '$.project_ref') IN (${projectLabels.map(() => '?').join(', ')})
      AND irrelevant = 0 AND tombstoned_at IS NULL
  `).all(KIND_SESSION, ...projectLabels) as { id: string }[];
  const coverage = await Promise.all(marked.map(({ id }) => deriveSessionCoverage(store, id)));
  return coverage.filter(c => c.uncovered.length > 0).length;
}

function waitingLine(r: TopicResume): string {
  if (r.waitingForSummary === 0) return '';
  const n = r.waitingForSummary;
  return `${n} ${n === 1 ? 'session has' : 'sessions have'} turns without a summary (the summarizer failed, ` +
    `see tim_doctor). This view may miss them; tim_search finds turns too.`;
}

export function formatTopicResume(r: TopicResume): string {
  if (r.sessions.length === 0 && r.work.length === 0) {
    // This view renders session history and open work. Saying "nothing" when
    // the topic does exist on other kinds of entry would send the reader looking
    // for different words instead of a different tool.
    const waiting = waitingLine(r);
    const answer = r.otherHits > 0
      ? `No session summaries and no open work on "${r.topic}" in ${r.projectLabel} — ` +
        `but ${r.otherHits} other ${r.otherHits === 1 ? 'entry matches' : 'entries match'}. ` +
        `Use tim_search with query=${r.topic} to see them.`
      : `Nothing on "${r.topic}" in ${r.projectLabel} — no entry carries ${r.tag} and none mentions it.`;
    return waiting ? `${answer} ${waiting}` : answer;
  }

  const out: string[] = [`## Topic "${r.topic}" — ${r.projectLabel}`];

  if (r.sessions.length > 0) {
    out.push('', `── Sessions on this topic (${r.sessions.length}, oldest first) ──`);
    if (r.sessionsMatched > r.sessions.length) {
      // A cap that does not announce itself turns a partial history into a
      // confident whole one — the reader has no way to tell the topic started
      // earlier than the oldest line shown.
      out.push(
        `Newest ${r.sessions.length} of ${r.sessionsMatched} matching sessions; ` +
        `earlier ones exist. Raise limit to see them.`,
      );
    }
    for (const s of r.sessions) {
      // Say when the text is stitched from batches rather than a session's own
      // account: those are the sessions whose intermediate states were never
      // reconciled, so a decision in one batch may be overturned in the next.
      const from = s.source === 'batches'
        ? ` · no session summary, ${s.batchCount} ${s.batchCount === 1 ? 'batch' : 'batches'}`
        : '';
      const loose = s.someWordsOnly ? ' · matches only some of the words' : '';
      const tag = s.projectTag ? `[${s.projectTag}] ` : '';
      out.push(`▸ ${tag}${s.date.slice(0, 16).replace('T', ' ')} · ${s.sessionId}${loose}${from}`);
      if (s.summary) out.push(`  ${s.summary}`);
    }
  }

  if (r.rankedLeftOut > 0) {
    // Without a certain hit the list is a ranking, not a history: say so, and how to get one.
    out.push(
      `${r.rankedLeftOut} more ${r.rankedLeftOut === 1 ? 'session shares' : 'sessions share'} some of the words. ` +
      `For the whole history of a subject, call again with one whole word (no prefix*) or its tag.`,
    );
  }
  const waiting = waitingLine(r);
  if (waiting) out.push(waiting);

  if (r.work.length > 0) {
    out.push('', `── Tasks, bugs and ideas on this topic (${r.work.length}) ──`);
    for (const w of r.work) {
      // Object-form tasks keep their status in task.status (and bugs in bug.status).
      const resolved = resolveEntrySearchStatus(w.entry.metadata);
      const status = resolved ? ` [${resolved}]` : '';
      const tag = w.projectTag ? `[${w.projectTag}] ` : '';
      out.push(`- ${tag}${w.entry.title}${status}`);
    }
  }

  if (r.neighbourInterfaces?.length) {
    out.push('', ...r.neighbourInterfaces);
  }

  if (r.newest) {
    const when = r.newest.date.slice(0, 16).replace('T', ' ');
    const guess = r.sessions.length > 0 && r.sessions.every(s => s.someWordsOnly);
    out.push('', `── Newest ${guess ? 'of these sessions' : 'session on this topic'}: ${r.newest.sessionId} (${when}) ──`);
    // A missing note is information; a foreign one is a false statement about the
    // current state of the work. So this says so instead of reaching backwards.
    out.push(
      r.newest.handoffNote
        ? `Handoff note:\n${r.newest.handoffNote}`
        : `No handoff note — session ${r.newest.sessionId} (${when}) ended without one.`,
    );
    if (r.newest.rawTurns.length > 0) {
      out.push('', '── Its turns since the last summary ──', ...r.newest.rawTurns);
    }
  }

  // The same silence that the empty case already fixed, in the case that is not
  // empty. Measured against the live database: #topic-recall matches five
  // entries in P0063, of which this view renders one — the other four are notes
  // and Summary roots, kinds it deliberately does not show. Reporting "1
  // session" and nothing else reads as "that is all there is", and the reader
  // never learns a different tool would show more.
  //
  // Counted in matched entries, not rendered blocks: one session block can stand
  // for several matching batches, so subtracting blocks would overstate the
  // remainder. `matchedEntries` is that per-session tally.
  const shown = r.matchedEntries + r.work.length;
  if (r.otherHits > shown) {
    const rest = r.otherHits - shown;
    out.push(
      '',
      // Summary roots used to be named here as unrendered. They are now the main
      // thing this view renders, so saying so would send the reader looking for
      // what is already in front of them.
      `${rest} further ${rest === 1 ? 'entry matches' : 'entries match'} "${r.topic}" — ` +
        `kinds this view does not render (notes, checkpoints, commits)` +
        (r.sessionsMatched > r.sessions.length ? ', and the sessions past the cap' : '') +
        `. Use tim_search with query=${r.topic} to see them.`,
    );
  }

  return out.join('\n');
}
