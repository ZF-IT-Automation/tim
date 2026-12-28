import type { Entry } from 'tim-core';
import type { TimStore } from './store.js';
import { isCountableUserExchange } from './harness-prompt.js';
import { isDegradedSummary } from './summary-failure.js';

export const SESSIONS_SECTION_TITLE = 'Sessions';
export const SUMMARY_NODE_TITLE = 'Summary';
export const EXCHANGES_NODE_TITLE = 'Exchanges';
export const SESSIONS_SECTION_ORDER = 1000;

export const KIND_SESSIONS_ROOT = 'sessions-root';
export const KIND_SESSION = 'session';
export const KIND_SESSION_ALIAS = 'session-alias';
export const KIND_SUMMARY_ROOT = 'session-summary-root';
export const KIND_BATCH = 'batch-summary';
export const KIND_EXCHANGES_ROOT = 'exchanges-root';
export const KIND_EXCHANGE_BATCH = 'exchange-batch';
export const KIND_EXCHANGE = 'exchange';

export const SESSION_SUMMARY_TAG = '#session-summary';
export const BATCH_SUMMARY_TAG = '#batch-summary';

/** Structural tags on batch-summary nodes — not content hashtags. */
export const BATCH_STRUCTURAL_TAGS = new Set([SESSION_SUMMARY_TAG, BATCH_SUMMARY_TAG]);
export const DEFAULT_BATCH_SIZE = 5;
export const SESSION_ROLLUP_THRESHOLD = 3;
export const MARKER_FILENAME = '.tim-project';

export const INBOX_PROJECT_LABEL = 'P0000';

export function foldBatchSummaries(batches: Pick<Entry, 'content' | 'metadata'>[]): string {
  const sorted = [...batches].sort(
    (a, b) => (Number(a.metadata.batch_index) || 0) - (Number(b.metadata.batch_index) || 0),
  );
  return sorted.map(b => b.content || '').filter(t => t && !isDegradedSummary(t)).join('\n\n---\n\n');
}

export interface DerivedCounters {
  exchangeCount: number;
  batchesSummarized: number;
}

/** Locate the single child of `parentId` with the given metadata.kind, or null. */
export async function findChildByKind(
  store: TimStore,
  parentId: string,
  kind: string,
): Promise<Entry | null> {
  const kids = await store.getChildByKind(parentId, kind);
  return kids[0] ?? null;
}

/**
 * Find a project's managed root (`sessions-root`, `commits-root`), un-hiding it if
 * it was flagged irrelevant.
 *
 * Deliberately looks past the `irrelevant = 0` filter every other lookup applies. A
 * structural root is not content: when a migration or a bad bulk update flags a
 * project's children invisible, a filtered lookup misses the root that exists and
 * its caller creates a second one. Repairing the flag afterwards leaves both behind
 * — which is how P0063 collected three "Commits" and two "Sessions" roots on
 * 2026-06-03, the day its whole tree was flagged irrelevant. Callers that create the
 * root when the lookup returns null must use this, not `findChildByKind`.
 */
export async function findManagedRoot(
  store: TimStore,
  projectId: string,
  kind: string,
): Promise<Entry | null> {
  const visible = await store.getChildByKind(projectId, kind);
  if (visible[0]) return visible[0];

  const hidden = (await store.getChildByKind(projectId, kind, { includeIrrelevant: true }))[0];
  if (!hidden) return null;
  return store.update(hidden.id, { irrelevant: false });
}

/** Re-derive counters from the DB tree. Authoritative — never trusts caches. */
export async function deriveCounters(
  store: TimStore,
  sessionId: string,
): Promise<DerivedCounters> {
  const exchangesNode = await findChildByKind(store, sessionId, KIND_EXCHANGES_ROOT);
  const summaryNode = await findChildByKind(store, sessionId, KIND_SUMMARY_ROOT);

  let exchangeCount = 0;
  if (exchangesNode) {
    const batches = await store.getChildByKind(exchangesNode.id, KIND_EXCHANGE_BATCH);
    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i]!;
      const users = (await store.getChildrenBySeq(batch.id)).filter(
        u => u.metadata.role === 'user' && isCountableUserExchange(u),
      );
      const isLast = i === batches.length - 1;
      if (isLast && users.length === 0) continue;
      exchangeCount += users.length;
    }
  } else {
    exchangeCount = (await store.getChildren(sessionId, { metadataKind: KIND_EXCHANGE }))
      .filter(u => u.metadata.role === 'user' && isCountableUserExchange(u)).length;
  }

  let batchesSummarized = 0;
  if (summaryNode) {
    const batches = await store.getChildByKind(summaryNode.id, KIND_BATCH);
    batchesSummarized = batches.filter(b => !isDegradedSummary(b.content)).length;
  }

  return { exchangeCount, batchesSummarized };
}

/** Sync variant for use inside `runExclusive` transactions. */
export function deriveCountersSync(
  store: TimStore,
  sessionId: string,
): DerivedCounters {
  const exchangesNode = store.getChildByKindSync(sessionId, KIND_EXCHANGES_ROOT)[0] ?? null;
  const summaryNode = store.getChildByKindSync(sessionId, KIND_SUMMARY_ROOT)[0] ?? null;

  let exchangeCount = 0;
  if (exchangesNode) {
    const batches = store.getChildByKindSync(exchangesNode.id, KIND_EXCHANGE_BATCH);
    for (let i = 0; i < batches.length; i++) {
      const batch = batches[i]!;
      const users = store.getChildrenBySeqSync(batch.id).filter(
        u => u.metadata.role === 'user' && isCountableUserExchange(u),
      );
      const isLast = i === batches.length - 1;
      if (isLast && users.length === 0) continue;
      exchangeCount += users.length;
    }
  } else {
    exchangeCount = store.getChildByKindSync(sessionId, KIND_EXCHANGE)
      .filter(u => u.metadata.role === 'user' && isCountableUserExchange(u)).length;
  }

  let batchesSummarized = 0;
  if (summaryNode) {
    batchesSummarized = store.getChildByKindSync(summaryNode.id, KIND_BATCH)
      .filter(b => !isDegradedSummary(b.content)).length;
  }

  return { exchangeCount, batchesSummarized };
}

const INBOX_PROJECT_TAGS = ['#project', '#inbox', '#system'] as const;

const FEEDBACK_SECTION_TITLE = 'Feedback';
// Fixed, like the Inbox's own id: two devices that each create the section share one row
// after sync. Two rows with this title would make "P0000/Feedback" ambiguous on both.
const FEEDBACK_SECTION_ID = 'P0000-feedback';

/** The Inbox section the tim-feedback skill drafts into: tim_write where "P0000/Feedback". */
function ensureFeedbackSectionSync(store: TimStore): void {
  // Any live child with the title serves, whoever made it.
  if (store.getChildrenBySeqSync(INBOX_PROJECT_LABEL).some(child => child.title === FEEDBACK_SECTION_TITLE)) return;

  const metadata = { kind: 'section', label: FEEDBACK_SECTION_TITLE };
  const row = store.readSystemRepairEntrySync(FEEDBACK_SECTION_ID);
  if (!row) {
    // ponytail: the default Inbox and this section are staged with the current time, so a
    // device that creates them before its first sync overwrites an older customised row on
    // its peers (whole-row last-writer-wins). If that costs someone their text, stage the
    // defaults with a timestamp that loses to any real write.
    store.writeSync('TIM problems an agent noticed, drafted by the tim-feedback skill before anything is posted.', {
      id: FEEDBACK_SECTION_ID,
      parentId: INBOX_PROJECT_LABEL,
      title: FEEDBACK_SECTION_TITLE,
      metadata,
    });
    return;
  }
  if (row.parentId !== INBOX_PROJECT_LABEL) {
    // Live outside the Inbox: moved, it stays where the user put it.
    if (row.tombstonedAt === null) return;
    // Deleted: back under the Inbox. A delete that synced to a device without the row
    // leaves a bare one with no parent, title or metadata.
    store.curate().moveEntry(row.id, INBOX_PROJECT_LABEL);
  }
  // Deleted, hidden or renamed: its id is taken, so the row itself comes back.
  store.repairSystemEntrySync(row.id, {
    title: FEEDBACK_SECTION_TITLE,
    content: row.content,
    tags: row.tags,
    metadata,
    irrelevant: false,
    tombstonedAt: null,
  });
}

/** Create or repair the reserved P0000 Inbox project and its Feedback section. */
export async function ensureInboxProject(store: TimStore): Promise<Entry> {
  const inbox = await ensureInboxRoot(store);
  store.runExclusive(() => ensureFeedbackSectionSync(store));
  return inbox;
}

/** Create or repair the P0000 root entry atomically. */
async function ensureInboxRoot(store: TimStore): Promise<Entry> {
  return store.runExclusive(() => {
    const rewrites: Parameters<TimStore['stageEntryIdRewritesSync']>[1] = [];
    let existing = store.readSystemRepairEntrySync(INBOX_PROJECT_LABEL);
    if (!existing) {
      const logical = store.findSystemRepairEntriesByLabelSync(INBOX_PROJECT_LABEL)
        .find(entry => entry.id !== INBOX_PROJECT_LABEL);
      if (logical) {
        const canonicalized = store.canonicalizeEntryIdSync(logical.id, INBOX_PROJECT_LABEL);
        existing = canonicalized.entry;
        if (canonicalized.rewrite) rewrites.push(canonicalized.rewrite);
      }
    }
    if (!existing) {
      return store.writeSync('Inbox', {
        id: INBOX_PROJECT_LABEL,
        metadata: {
          kind: 'project',
          label: INBOX_PROJECT_LABEL,
          is_system: true,
          render_depth: 1,
        },
        tags: [...INBOX_PROJECT_TAGS],
      });
    }

    let title = existing.title;
    let content = existing.content;
    const tags = new Set([...existing.tags, ...INBOX_PROJECT_TAGS]);
    let mergedDuplicate = false;

    const duplicates = store.findSystemRepairEntriesByLabelSync(INBOX_PROJECT_LABEL)
      .filter(entry => entry.id !== INBOX_PROJECT_LABEL);
    for (const duplicate of duplicates) {
      for (const tag of duplicate.tags) tags.add(tag);

      if (title === 'Inbox' && !content) {
        title = duplicate.title;
        content = duplicate.content;
      } else {
        const recovered = [duplicate.title, duplicate.content].filter(Boolean).join('\n');
        if (recovered) {
          content = [content, `[Recovered Inbox ${duplicate.id}]\n${recovered}`]
            .filter(Boolean)
            .join('\n\n');
        }
      }
      const rewrite = store.mergeSystemRepairEntrySync(duplicate.id, INBOX_PROJECT_LABEL);
      if (rewrite) rewrites.push(rewrite);
      mergedDuplicate = true;
    }

    const valid =
      !mergedDuplicate &&
      rewrites.length === 0 &&
      existing.metadata.kind === 'project' &&
      existing.metadata.label === INBOX_PROJECT_LABEL &&
      existing.metadata.is_system === true &&
      existing.metadata.render_depth === 1 &&
      !existing.irrelevant &&
      existing.tombstonedAt === null &&
      INBOX_PROJECT_TAGS.every(tag => existing.tags.includes(tag));

    if (valid) return existing;

    const repaired = store.repairSystemEntrySync(existing.id, {
      title,
      content,
      irrelevant: false,
      tombstonedAt: null,
      tags: [...tags],
      metadata: {
        kind: 'project',
        label: INBOX_PROJECT_LABEL,
        is_system: true,
        render_depth: 1,
      },
    });
    store.stageEntryIdRewritesSync(INBOX_PROJECT_LABEL, rewrites);
    return repaired;
  });
}
