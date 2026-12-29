import type { Entry } from 'tim-core';
import { buildAgentDerivedSessionEvidence, loadConfig } from 'tim-core';
import type { TimStore } from './store.js';
import { batchHasUncoveredExchanges } from './session-coverage.js';
import { isDegradedSummary } from './summary-failure.js';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  DEFAULT_BATCH_SIZE,
  deriveCounters,
  deriveCountersSync,
  EXCHANGES_NODE_TITLE,
  findChildByKind,
  findManagedRoot,
  KIND_BATCH,
  KIND_EXCHANGE,
  KIND_EXCHANGE_BATCH,
  KIND_EXCHANGES_ROOT,
  KIND_SESSION,
  KIND_SESSIONS_ROOT,
  KIND_SUMMARY_ROOT,
  SESSION_SUMMARY_TAG,
  BATCH_SUMMARY_TAG,
  BATCH_STRUCTURAL_TAGS,
  SESSIONS_SECTION_ORDER,
  SESSIONS_SECTION_TITLE,
  SUMMARY_NODE_TITLE,
} from './session-tree.js';
import { ensureProjectSchema } from './project-schema-init.js';
import { aggregateSubstance, parseSessionSubstance } from './substantive-session.js';
import { isCountableUserExchange, sanitizeUserExchangeContent, stripHarnessBlocks } from './harness-prompt.js';

export type ExchangeRole = 'user' | 'agent';

export interface Exchange {
  role: ExchangeRole;
  content: string;
}

export type Summarizer = (exchanges: Entry[]) => Promise<string>;

function userSeqRange(exchanges: Entry[]): { seqFrom: number; seqTo: number } | null {
  const seqs = exchanges
    .filter(e => e.metadata.role === 'user')
    .map(e => Number(e.metadata.seq))
    .filter(n => Number.isFinite(n) && n > 0);
  if (seqs.length === 0) return null;
  return { seqFrom: Math.min(...seqs), seqTo: Math.max(...seqs) };
}

function withSummaryEvidence(
  metadata: Record<string, unknown>,
  sessionId: string,
  seqFrom: number,
  seqTo: number,
): Record<string, unknown> {
  if (!Number.isFinite(seqFrom) || !Number.isFinite(seqTo) || seqFrom <= 0 || seqTo <= 0 || seqFrom > seqTo) {
    return metadata;
  }
  return {
    ...metadata,
    evidence: buildAgentDerivedSessionEvidence(sessionId, seqFrom, seqTo),
  };
}

export interface BatchFullInfo {
  sessionId: string;
  batchId: string;
  batchIndex: number;
}

export type OnBatchFullHandler = (info: BatchFullInfo) => void;

export interface SessionStartParams {
  sessionId: string;
  agentName: string;
  cwd: string;
  harness: string;
}

/**
 * A session node is keyed by its id, so a blank one produces an unaddressable
 * node that no turn-end hook can ever find again — the database already holds
 * one written with the empty string. Callers pass a harness session id or an
 * id of their own; either way it has to be usable as a key.
 */
export function assertSessionId(sessionId: string): void {
  if (typeof sessionId !== 'string' || sessionId.trim() === '') {
    throw new Error('sessionId must be a non-empty string');
  }
}

export interface ProjectSessionParams extends SessionStartParams {
  projectId: string;
  batchSize?: number;
  summarizer?: { cli: string; model: string };
  tool?: string;
  model?: string;
  taskSummary?: string;
}

export interface UnsummarizedExchange {
  seq: number;
  userId: string;
  userContent: string;
  agentId: string | null;
  agentContent: string | null;
}

export interface UnsummarizedBatch {
  sessionId: string;
  summaryNodeId: string;
  exchangesNodeId: string;
  batchIndex: number;
  batchSize: number;
  exchanges: UnsummarizedExchange[];
  hasMore: boolean;
  previousSummaries: string[];
  sessionMeta: {
    project?: string;
    tool?: string;
    model?: string;
    task_summary?: string;
  };
  /**
   * The project's *reused* content tags, most frequent first, for the prompt to
   * pick from. Absent when the session has no project, the lookup failed, or no
   * tag has been used twice yet — the prompt then falls back to its old wording
   * rather than blocking the summary.
   */
  vocabulary?: string[];
}

/**
 * Both catch-up sweeps scan every session there is. The old literal cap of 100
 * was invisible while TIM held fewer than a hundred sessions and silently
 * blinded both sweeps once it passed that: at 377 sessions they could not see
 * 277 of them, which is why the four sessions carrying five or more
 * unsummarized exchanges never turned up in a catch-up run.
 */
const ALL_SESSIONS = 1_000_000;

export interface ResumeBatchSummary {
  batchIndex: number;
  seqFrom: number;
  seqTo: number;
  text: string;
}
export interface ResumeExchange {
  seq: number;
  userContent: string;
  agentContent: string | null;
}
export interface ResumePayload {
  sessionId: string;
  sessionMeta: {
    project?: string;
    date?: string;
    tool?: string;
    toolHistory: string[];
    exchangeCount: number;
    taskSummary?: string;
  };
  sessionSummary: string;
  handoffNote?: string;
  batchSummaries: ResumeBatchSummary[];
  recentExchanges: ResumeExchange[];
  warnings: string[];
}
export interface ResumeSessionOpts {
  newHarnessId?: string;
  tool?: string;
  model?: string;
  rawCount?: number;
  /** When set, reject resume if the session belongs to a different project. */
  boundProjectId?: string;
}

export interface ResumableSession {
  sessionId: string;
  title: string;
  date?: string;
  lastActivity: string;
  tool?: string;
  taskSummary?: string;
  exchangeCount: number;
  summaryFirstLine: string;
}

export interface UntaggedBatch {
  sessionId: string;
  batchNodeId: string;
  batchIndex: number;
  title: string;
  seqFrom: number;
  seqTo: number;
}

/**
 * Exchanges are stored through splitTitleBody, so the first line of the message
 * lives in the title and only the remainder in the content. Reading the content
 * alone silently drops that first line — for an agent answer that is its lead.
 */
export function exchangeText(entry: Entry): string {
  const title = entry.title.trim();
  const body = entry.content.trim();
  if (!body) return title;
  if (!title) return body;
  return `${title}\n${body}`;
}

const DEFAULT_SUMMARIZER: Summarizer = async (exchanges) => {
  if (exchanges.length === 0) return 'Empty session — no exchanges to checkpoint.';

  const userMsgs = exchanges.filter(e => e.metadata.role === 'user' && isCountableUserExchange(e));
  const agentMsgs = exchanges.filter(e => e.metadata.role === 'agent');

  const topics = userMsgs
    .slice(0, 5)
    .map(e => {
      const text = stripHarnessBlocks(exchangeText(e));
      // Extract first sentence or first 120 chars as topic indicator
      const firstSentence = text.split(/[.!?\n]/)[0]?.trim() ?? text;
      return firstSentence.length > 120 ? firstSentence.slice(0, 117) + '…' : firstSentence;
    })
    .filter(Boolean);

  const decisionHints = agentMsgs
    .slice(0, 3)
    .map(e => {
      const text = exchangeText(e);
      return text.length > 100 ? text.slice(0, 97) + '…' : text;
    })
    .filter(Boolean);

  let summary = `Session checkpoint: ${exchanges.length} exchanges`;
  if (topics.length) {
    summary += `\nTopics: ${topics.map((t, i) => `${i + 1}. ${t}`).join('; ')}`;
  }
  if (decisionHints.length) {
    summary += `\nAgent responses hint at: ${decisionHints.join(' | ')}`;
  }

  return summary.length > 2000 ? summary.slice(0, 1997) + '…' : summary;
};

export class SessionManager {
  private onBatchFull?: OnBatchFullHandler;

  constructor(private store: TimStore) {}

  /** Live summarizer trigger when an exchange-batch fills (wired from tim-mcp). */
  setOnBatchFull(handler: OnBatchFullHandler | undefined): void {
    this.onBatchFull = handler;
  }

  async sessionStart(params: SessionStartParams): Promise<Entry> {
    const { sessionId, agentName, cwd, harness } = params;
    assertSessionId(sessionId);
    const existing = await this.store.read(sessionId);
    if (existing?.metadata.kind === 'session') {
      return existing;
    }

    return this.store.write(`Session ${sessionId}`, {
      id: sessionId,
      metadata: {
        kind: 'session',
        sessionId,
        agent: agentName,
        harness,
        cwd,
      },
    });
  }

  async startProjectSession(params: ProjectSessionParams): Promise<Entry> {
    const { sessionId, projectId, agentName, cwd, harness, tool, model, taskSummary } = params;
    assertSessionId(sessionId);

    const existing = await this.store.read(sessionId);
    if (existing?.metadata.kind === KIND_SESSION) {
      if (existing.metadata.project_ref !== projectId) {
        const newProject = await this.store.requireProject(projectId);

        let newSessionsSection = await findManagedRoot(
          this.store,
          newProject.id,
          KIND_SESSIONS_ROOT,
        );
        if (!newSessionsSection) {
          newSessionsSection = await this.store.write(SESSIONS_SECTION_TITLE, {
            parentId: newProject.id,
            metadata: { kind: KIND_SESSIONS_ROOT, render_depth: 0, order: SESSIONS_SECTION_ORDER },
          });
        }

        await this.store.update(sessionId, {
          metadata: { ...existing.metadata, project_ref: projectId },
        });
        this.store.curate().moveEntry(sessionId, newSessionsSection.id);
      }
      return (await this.store.read(sessionId))!;
    }

    const project = await this.store.requireProject(projectId);

    let sessionsSection = await findManagedRoot(this.store, project.id, KIND_SESSIONS_ROOT);
    if (!sessionsSection) {
      sessionsSection = await this.store.write(SESSIONS_SECTION_TITLE, {
        parentId: project.id,
        metadata: { kind: KIND_SESSIONS_ROOT, render_depth: 0, order: SESSIONS_SECTION_ORDER },
      });
    }

    const date = new Date().toISOString();
    const title = date.slice(0, 16).replace('T', '-').replace(':', '');
    const session = await this.store.write(title, {
      id: sessionId,
      parentId: sessionsSection.id,
      metadata: {
        kind: KIND_SESSION,
        sessionId,
        project_ref: projectId,
        agent: agentName,
        harness,
        cwd,
        date,
        batch_size: params.batchSize ?? DEFAULT_BATCH_SIZE,
        summarizer: params.summarizer ?? { cli: 'tim-summarizer', model: 'default' },
        exchange_count: 0,
        batches_summarized: 0,
        device: os.hostname(),
        ...(tool && { tool }),
        ...(model && { model }),
        ...(taskSummary && { task_summary: taskSummary }),
      },
    });

    await this.store.write(SUMMARY_NODE_TITLE, {
      parentId: session.id,
      metadata: { kind: KIND_SUMMARY_ROOT, exchanges: 0, date, summary: '' },
      tags: [SESSION_SUMMARY_TAG],
    });
    // No Batch 1 here: sessionLog creates it on the first exchange. Writing it
    // eagerly only mattered for sessions that never log anything, and there it
    // left an empty batch behind — 50 of P0063's 93 sessions carried one.
    await this.store.write(EXCHANGES_NODE_TITLE, {
      parentId: session.id,
      metadata: { kind: KIND_EXCHANGES_ROOT, render_depth: 0 },
    });

    return session;
  }

  async sessionLog(sessionId: string, entries: Exchange[]): Promise<Entry[]> {
    sessionId = this.store.resolveSessionAlias(sessionId);
    const session = await this.store.read(sessionId);
    if (!session || session.metadata.kind !== 'session') {
      throw new Error(`Session not found: ${sessionId}`);
    }

    const exchanges = await this.getSessionExchanges(sessionId);
    let nextSeq = exchanges.reduce((max, e) => {
      const seq = typeof e.metadata.seq === 'number' ? e.metadata.seq : 0;
      return Math.max(max, seq);
    }, 0);

    const written: Entry[] = [];
    for (const exchange of entries) {
      nextSeq += 1;
      const entry = await this.store.write(exchange.content, {
        parentId: sessionId,
        metadata: {
          kind: 'exchange',
          role: exchange.role,
          seq: nextSeq,
          sessionId,
        },
      });
      written.push(entry);
    }
    return written;
  }

  /**
   * Synchronous body of logExchange for use inside `store.runExclusive`.
   * Caller must already hold the exclusive lock and have validated the session.
   */
  private logExchangeSync(
    sessionId: string,
    entries: Exchange[],
    options: { exchangeKey?: string } = {},
  ): Entry[] {
    const session = this.store.readSync(sessionId);
    if (!session || session.metadata.kind !== KIND_SESSION) {
      throw new Error(`Project session not found: ${sessionId}`);
    }
    const allExNodes = this.store.getChildByKindSync(sessionId, KIND_EXCHANGES_ROOT);
    const exNode = allExNodes[0];
    if (!exNode) throw new Error(`Exchanges node missing for session: ${sessionId}`);

    const batchSize =
      typeof session.metadata.batch_size === 'number'
        ? session.metadata.batch_size
        : DEFAULT_BATCH_SIZE;

    let allBatches = this.store.getChildByKindSync(exNode.id, KIND_EXCHANGE_BATCH);
    let batchNode = allBatches[allBatches.length - 1] ?? null;
    if (!batchNode) {
      batchNode = this.store.writeSync('Batch 1', {
        parentId: exNode.id,
        metadata: { kind: KIND_EXCHANGE_BATCH, batch_index: 1, order: 1 },
      });
      allBatches = [batchNode];
    }

    let usersInBatch = this.store.getChildrenBySeqSync(batchNode.id).filter(
      u => u.metadata.role === 'user',
    );

    const allUserNodes: Entry[] = [];
    for (const b of allBatches) {
      const users = this.store.getChildrenBySeqSync(b.id).filter(
        u => u.metadata.role === 'user',
      );
      allUserNodes.push(...users);
    }
    let seq = allUserNodes.reduce(
      (m, u) => Math.max(m, typeof u.metadata.seq === 'number' ? u.metadata.seq : 0),
      0,
    );

    let currentUser: Entry | null = allUserNodes[allUserNodes.length - 1] ?? null;
    const result: Entry[] = [];
    const keyMeta = options.exchangeKey ? { exchange_key: options.exchangeKey } : {};

    for (const e of entries) {
      if (e.role === 'user') {
        // Human text is stored verbatim. A harness-only prompt (e.g. <task-notification>)
        // is stored too, flagged system_turn, so counts/briefings skip it and replays
        // stay idempotent.
        const { systemTurn } = sanitizeUserExchangeContent(e.content);
        const content = e.content;
        if (usersInBatch.length >= batchSize) {
          const fullBatchId = batchNode.id;
          const fullBatchIndex =
            typeof batchNode.metadata.batch_index === 'number'
              ? batchNode.metadata.batch_index
              : allBatches.length;
          const nextIndex = fullBatchIndex + 1;
          batchNode = this.store.writeSync(`Batch ${nextIndex}`, {
            parentId: exNode.id,
            metadata: { kind: KIND_EXCHANGE_BATCH, batch_index: nextIndex, order: nextIndex },
          });
          allBatches.push(batchNode);
          usersInBatch = [];
          this.onBatchFull?.({
            sessionId,
            batchId: fullBatchId,
            batchIndex: fullBatchIndex,
          });
        }
        seq += 1;
        currentUser = this.store.writeSync(content, {
          parentId: batchNode.id,
          metadata: { kind: KIND_EXCHANGE, role: 'user', seq, sessionId, ...keyMeta, ...(systemTurn ? { system_turn: true } : {}) },
        });
        usersInBatch.push(currentUser);
        result.push(currentUser);
      } else {
        const parentId = currentUser ? currentUser.id : batchNode.id;
        const agentSeq = currentUser ? currentUser.metadata.seq : seq;
        const a = this.store.writeSync(e.content, {
          parentId,
          metadata: { kind: KIND_EXCHANGE, role: 'agent', seq: agentSeq, sessionId, ...keyMeta },
        });
        result.push(a);
      }
    }

    const { exchangeCount } = deriveCountersSync(this.store, sessionId);
    const freshSession = this.store.readSync(sessionId);
    if (freshSession) {
      this.store.updateSync(sessionId, {
        metadata: { ...freshSession.metadata, exchange_count: exchangeCount },
      });
    }

    return result;
  }

  async logExchange(sessionId: string, entries: Exchange[]): Promise<Entry[]> {
    sessionId = this.store.resolveSessionAlias(sessionId);
    const session = await this.store.read(sessionId);
    if (!session || session.metadata.kind !== KIND_SESSION) {
      throw new Error(`Project session not found: ${sessionId}`);
    }
    const exNode = await findChildByKind(this.store, sessionId, KIND_EXCHANGES_ROOT);
    if (!exNode) throw new Error(`Exchanges node missing for session: ${sessionId}`);

    return this.store.runExclusive(() => this.logExchangeSync(sessionId, entries));
  }

  /**
   * Log an exchange at most once for the given deterministic exchange key.
   * Duplicate check and writes share one exclusive transaction.
   */
  async logExchangeOnce(
    sessionId: string,
    exchangeKey: string,
    entries: Exchange[],
  ): Promise<Entry[]> {
    sessionId = this.store.resolveSessionAlias(sessionId);
    const session = await this.store.read(sessionId);
    if (!session || session.metadata.kind !== KIND_SESSION) {
      throw new Error(`Project session not found: ${sessionId}`);
    }
    const exNode = await findChildByKind(this.store, sessionId, KIND_EXCHANGES_ROOT);
    if (!exNode) throw new Error(`Exchanges node missing for session: ${sessionId}`);

    return this.store.runExclusive(() => {
      const existing = this.store.getDb().prepare(`
        SELECT 1 FROM entries
        WHERE json_extract(metadata, '$.sessionId') = ?
          AND json_extract(metadata, '$.exchange_key') = ?
          AND tombstoned_at IS NULL
        LIMIT 1
      `).get(sessionId, exchangeKey);
      if (existing) return [];
      return this.logExchangeSync(sessionId, entries, { exchangeKey });
    });
  }

  /** `afterBatch` skips uncovered batches up to that index: a batch no model could summarize must not block later ones. */
  async showUnsummarized(sessionId: string, afterBatch = 0): Promise<UnsummarizedBatch> {
    sessionId = this.store.resolveSessionAlias(sessionId);
    const session = await this.store.read(sessionId);
    if (!session || session.metadata.kind !== KIND_SESSION) {
      throw new Error(`Project session not found: ${sessionId}`);
    }
    const exNode = await findChildByKind(this.store, sessionId, KIND_EXCHANGES_ROOT);
    const summaryNode = await findChildByKind(this.store, sessionId, KIND_SUMMARY_ROOT);
    if (!exNode || !summaryNode) throw new Error(`Session subtree incomplete: ${sessionId}`);

    const batchSize = typeof session.metadata.batch_size === 'number'
      ? session.metadata.batch_size
      : DEFAULT_BATCH_SIZE;

    const { batchesSummarized } = await deriveCounters(this.store, sessionId);

    const exchangeBatches = (await this.store.getChildByKind(exNode.id, KIND_EXCHANGE_BATCH))
      .sort((a, b) => Number(a.metadata.batch_index) - Number(b.metadata.batch_index));
    const summaryBatches = await this.store.getChildByKind(summaryNode.id, KIND_BATCH);
    const summaryByIndex = new Map(
      summaryBatches.filter(s => !isDegradedSummary(s.content)).map(s => [Number(s.metadata.batch_index), s]),
    );

    let targetBatchIndex: number | null = null;
    let seqFloor = 0;
    for (const batchNode of exchangeBatches) {
      const batchIdx = Number(batchNode.metadata.batch_index);
      if (batchIdx <= afterBatch) continue;
      const summary = summaryByIndex.get(batchIdx);
      const users = (await this.store.getChildrenBySeq(batchNode.id)).filter(
        u => u.metadata.role === 'user',
      );
      if (users.length === 0) continue;
      const countableUsers = users.filter(isCountableUserExchange);
      if (countableUsers.length === 0) continue;
      if (!summary) {
        targetBatchIndex = batchIdx;
        seqFloor = 0;
        break;
      }
      const maxSeq = Math.max(...countableUsers.map(u => Number(u.metadata.seq)));
      const seqTo = Number(summary.metadata.seq_to);
      if (maxSeq > seqTo) {
        targetBatchIndex = batchIdx;
        // Partial summary: re-read the whole batch so the replacement covers
        // every exchange, not just the tail (writeBatchSummarySync merges ranges).
        seqFloor = 0;
        break;
      }
    }

    const batchIndex = targetBatchIndex ?? batchesSummarized + 1;
    const batchNode =
      (targetBatchIndex != null
        ? exchangeBatches.find(b => b.metadata.batch_index === targetBatchIndex)
        : exchangeBatches.find(b => b.metadata.batch_index === batchIndex)) ?? null;

    const exchanges: UnsummarizedExchange[] =
      batchNode && targetBatchIndex != null ? await this.batchExchanges(batchNode.id, seqFloor) : [];

    const hasMore = await (async () => {
      for (const b of exchangeBatches) {
        if (Number(b.metadata.batch_index) <= batchIndex) continue;
        const laterUsers = (await this.store.getChildrenBySeq(b.id)).filter(
          u => u.metadata.role === 'user',
        );
        const laterSummary = summaryByIndex.get(Number(b.metadata.batch_index));
        if (batchHasUncoveredExchanges(laterUsers, laterSummary)) return true;
      }
      return false;
    })();

    // Rolling context for the next batch: the batch summary *bodies*, in batch order.
    // Selected by kind, not by tag — checkpoint nodes carry the same summary tags but
    // are not part of the batch chain. Titles ("Batch N") carry no information.
    const previousSummaries: string[] = [];
    if (summaryNode) {
      const priorBatches = await this.store.getChildByKind(summaryNode.id, KIND_BATCH);
      priorBatches.sort(
        (a, b) => (Number(a.metadata.batch_index) || 0) - (Number(b.metadata.batch_index) || 0),
      );
      for (const s of priorBatches) {
        // Re-summarizing a partially covered batch: do not hand the model its
        // own earlier draft of the same material as rolling context.
        if (Number(s.metadata.batch_index) === batchIndex) continue;
        const text = (s.content || '').trim();
        if (text && !isDegradedSummary(text)) previousSummaries.push(text);
      }
    }

    const sessionMeta = {
      project: typeof session.metadata.project_ref === 'string' ? session.metadata.project_ref : undefined,
      tool: typeof session.metadata.tool === 'string' ? session.metadata.tool : undefined,
      model: typeof session.metadata.model === 'string' ? session.metadata.model : undefined,
      task_summary: typeof session.metadata.task_summary === 'string' ? session.metadata.task_summary : undefined,
    };

    // Only tags the project has actually reused. Measured 2026-08-11: of 509
    // distinct tags on batch summaries, 407 were used exactly once — feeding
    // those back as "the vocabulary" would hand the model a list of one-off
    // inventions to imitate and pay prompt tokens for the privilege. A tag that
    // two summaries agreed on is the project's language; a singleton is a guess.
    //
    // Best effort by design: a vocabulary lookup that fails must not stop a
    // session from being summarized. No field, old prompt, summary still runs.
    const vocabulary = sessionMeta.project
      ? await this.store
          .projectTagVocabulary(sessionMeta.project)
          .then(v => v.filter(t => t.count >= 2).map(t => t.tag))
          .catch(() => [])
      : [];

    return {
      sessionId,
      summaryNodeId: summaryNode.id,
      exchangesNodeId: exNode.id,
      batchIndex,
      batchSize,
      exchanges,
      hasMore,
      previousSummaries,
      sessionMeta,
      ...(vocabulary.length > 0 ? { vocabulary } : {}),
    };
  }

  /**
   * One exchange batch as the summarizer sees it: countable user turns with their
   * agent reply; a harness-only turn's reply folds into the previous exchange.
   */
  async batchExchanges(batchNodeId: string, seqFloor = 0): Promise<UnsummarizedExchange[]> {
    const exchanges: UnsummarizedExchange[] = [];
    const users = (await this.store.getChildrenBySeq(batchNodeId)).filter(
      u => u.metadata.role === 'user',
    );
    let lastCountable: UnsummarizedExchange | null = null;
    let pendingAgent: string | null = null;
    for (const u of users) {
      const seq = Number(u.metadata.seq);
      if (seq <= seqFloor) continue;
      const replies = await this.store.getChildren(u.id);
      const agent = replies.find(r => r.metadata.role === 'agent') ?? null;
      if (!isCountableUserExchange(u)) {
        // Harness-only user turn: skip counting it, but fold its agent reply
        // into the previous countable exchange so summarizer sees the work.
        if (agent) {
          const extra = exchangeText(agent);
          if (lastCountable) {
            lastCountable.agentContent = lastCountable.agentContent
              ? `${lastCountable.agentContent}\n${extra}`
              : extra;
          } else {
            pendingAgent = pendingAgent ? `${pendingAgent}\n${extra}` : extra;
          }
        }
        continue;
      }
      const entry: UnsummarizedExchange = {
        seq,
        userId: u.id,
        userContent: exchangeText(u),
        agentId: agent?.id ?? null,
        agentContent: agent ? exchangeText(agent) : null,
      };
      if (pendingAgent) {
        entry.agentContent = entry.agentContent
          ? `${entry.agentContent}\n${pendingAgent}`
          : pendingAgent;
        pendingAgent = null;
      }
      lastCountable = entry;
      exchanges.push(entry);
    }
    return exchanges;
  }

  async writeBatchSummary(
    sessionId: string,
    batchIndex: number,
    summaryText: string,
    range: { seqFrom: number; seqTo: number },
    tags?: string[],
    substance?: string,
  ): Promise<Entry> {
    sessionId = this.store.resolveSessionAlias(sessionId);
    const summaryNode = await findChildByKind(this.store, sessionId, KIND_SUMMARY_ROOT);
    if (!summaryNode) throw new Error(`Summary node missing for session: ${sessionId}`);

    const entry = this.store.runExclusive(() =>
      this.writeBatchSummarySync(sessionId, summaryNode, batchIndex, summaryText, range, tags, substance),
    );
    await this.aggregateSessionTags(sessionId);
    return entry;
  }

  private writeBatchSummarySync(
    sessionId: string,
    summaryNode: Entry,
    batchIndex: number,
    summaryText: string,
    range: { seqFrom: number; seqTo: number },
    tags?: string[],
    substance?: string,
  ): Entry {
    const findExisting = () =>
      this.store.getChildByKindSync(summaryNode.id, KIND_BATCH)
        .find(b => b.metadata.batch_index === batchIndex);

    const upsertExisting = (existing: Entry): Entry => {
      const existingSeqFrom = Number(existing.metadata.seq_from);
      const existingSeqTo = Number(existing.metadata.seq_to);
      const rangeCovered =
        range.seqFrom >= existingSeqFrom && range.seqTo <= existingSeqTo;
      if (rangeCovered && !isDegradedSummary(existing.content)) return existing;

      const mergedFrom = Math.min(existingSeqFrom, range.seqFrom);
      const mergedTo = Math.max(existingSeqTo, range.seqTo);
      const summarizedAt = new Date().toISOString();
      const contentTags = tags ?? [];
      const mergedTags = [
        SESSION_SUMMARY_TAG,
        BATCH_SUMMARY_TAG,
        ...new Set([
          ...(existing.tags ?? []).filter(t => !BATCH_STRUCTURAL_TAGS.has(t)),
          ...contentTags,
        ]),
      ];
      this.store.updateSync(existing.id, {
        content: summaryText,
        metadata: withSummaryEvidence({
          ...existing.metadata,
          kind: KIND_BATCH,
          batch_index: batchIndex,
          seq_from: mergedFrom,
          seq_to: mergedTo,
          sessionId,
          summarized_at: summarizedAt,
          ...(substance ? { substance } : {}),
        }, sessionId, mergedFrom, mergedTo),
        tags: mergedTags,
      });
      return this.store.readSync(existing.id)!;
    };

    const existing = findExisting();
    if (existing) {
      const updated = upsertExisting(existing);
      this.syncSessionBatchesSummarized(sessionId, summaryNode.id);
      return updated;
    }

    const summarizedAt = new Date().toISOString();
    const contentTags = tags ?? [];
    try {
      const node = this.store.writeSync(summaryText, {
        parentId: summaryNode.id,
        title: `Batch ${batchIndex}`,
        metadata: withSummaryEvidence({
          kind: KIND_BATCH,
          batch_index: batchIndex,
          seq_from: range.seqFrom,
          seq_to: range.seqTo,
          sessionId,
          summarized_at: summarizedAt,
          ...(substance ? { substance } : {}),
        }, sessionId, range.seqFrom, range.seqTo),
        tags: [SESSION_SUMMARY_TAG, BATCH_SUMMARY_TAG, ...contentTags],
      });
      this.syncSessionBatchesSummarized(sessionId, summaryNode.id);
      return node;
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === 'SQLITE_CONSTRAINT_UNIQUE' || code === 'SQLITE_CONSTRAINT') {
        const raced = findExisting();
        if (!raced) throw err;
        const updated = upsertExisting(raced);
        this.syncSessionBatchesSummarized(sessionId, summaryNode.id);
        return updated;
      }
      throw err;
    }
  }

  private syncSessionBatchesSummarized(sessionId: string, summaryNodeId: string): void {
    const session = this.store.readSync(sessionId);
    if (!session) return;
    const batchesSummarized = this.store.getChildByKindSync(summaryNodeId, KIND_BATCH)
      .filter(b => !isDegradedSummary(b.content)).length;
    this.store.updateSync(sessionId, {
      metadata: { ...session.metadata, batches_summarized: batchesSummarized },
    });
  }

  /**
   * Recompute session-level content tags from batch summaries.
   *
   * The frequency bar depends on how many batches there are: with one or two,
   * every content tag qualifies — a short session has no topic drift to filter
   * out, only tags to lose, and a single-batch session could never clear a
   * two-batch bar at all. From three batches on the old `>= 2` rule returns: a
   * Summary root carrying twelve tags matches every topic and sharpens none.
   */
  async aggregateSessionTags(sessionId: string): Promise<Entry | null> {
    sessionId = this.store.resolveSessionAlias(sessionId);
    const summaryNode = await findChildByKind(this.store, sessionId, KIND_SUMMARY_ROOT);
    if (!summaryNode) return null;

    const batches = await this.store.getChildByKind(summaryNode.id, KIND_BATCH);
    const freq = new Map<string, number>();
    for (const batch of batches) {
      const contentTags = (batch.tags ?? []).filter(t => !BATCH_STRUCTURAL_TAGS.has(t));
      for (const tag of new Set(contentTags)) {
        freq.set(tag, (freq.get(tag) ?? 0) + 1);
      }
    }

    const threshold = batches.length <= 2 ? 1 : 2;
    const aggregated = [...freq.entries()]
      .filter(([, count]) => count >= threshold)
      .map(([tag]) => tag)
      .sort();

    await this.store.update(summaryNode.id, {
      tags: [SESSION_SUMMARY_TAG, ...aggregated],
    });
    return (await this.store.read(summaryNode.id))!;
  }

  /** Batch summary nodes with no content tags (only structural tags). */
  async showUntagged(): Promise<UntaggedBatch[]> {
    const results: UntaggedBatch[] = [];
    const sessions = await this.store.getByMetadataKind(KIND_SESSION, ALL_SESSIONS);
    for (const session of sessions) {
      try {
        const summaryNode = await findChildByKind(this.store, session.id, KIND_SUMMARY_ROOT);
        if (!summaryNode) continue;

        const batches = await this.store.getChildByKind(summaryNode.id, KIND_BATCH);
        for (const batch of batches) {
          const contentTags = (batch.tags ?? []).filter(t => !BATCH_STRUCTURAL_TAGS.has(t));
          if (contentTags.length > 0) continue;
          results.push({
            sessionId: session.id,
            batchNodeId: batch.id,
            batchIndex: Number(batch.metadata.batch_index),
            title: batch.title,
            seqFrom: Number(batch.metadata.seq_from),
            seqTo: Number(batch.metadata.seq_to),
          });
        }
      } catch {
        // Skip sessions with incomplete subtrees
      }
    }
    return results;
  }

  async rollUpSession(
    sessionId: string,
    fold: (batches: Entry[]) => Promise<string>,
  ): Promise<Entry> {
    sessionId = this.store.resolveSessionAlias(sessionId);
    const summaryNode = await findChildByKind(this.store, sessionId, KIND_SUMMARY_ROOT);
    if (!summaryNode) throw new Error(`Summary node missing for session: ${sessionId}`);

    const batches = await this.store.getChildByKind(summaryNode.id, KIND_BATCH);
    const text = await fold(batches);
    const { exchangeCount } = await deriveCounters(this.store, sessionId);
    const date = String(summaryNode.metadata.date ?? new Date().toISOString());
    const exchanges = await this.getSessionExchanges(sessionId);
    const seqRange = userSeqRange(exchanges);
    const aggregatedSubstance = aggregateSubstance(
      batches.map(b => parseSessionSubstance(b.metadata.substance)),
    );

    await this.store.update(summaryNode.id, {
      title: SUMMARY_NODE_TITLE,
      content: text,
      metadata: {
        ...summaryNode.metadata,
        summary: text,
        exchanges: exchangeCount,
        date,
        ...(aggregatedSubstance ? { substance: aggregatedSubstance } : {}),
        ...(seqRange
          ? { evidence: buildAgentDerivedSessionEvidence(sessionId, seqRange.seqFrom, seqRange.seqTo) }
          : {}),
      },
    });
    const updated = await this.store.read(summaryNode.id);
    return updated!;
  }

  async getSessionExchanges(sessionId: string): Promise<Entry[]> {
    sessionId = this.store.resolveSessionAlias(sessionId);
    const exNode = await findChildByKind(this.store, sessionId, KIND_EXCHANGES_ROOT);
    if (exNode) {
      const batches = await this.store.getChildByKind(exNode.id, KIND_EXCHANGE_BATCH);
      const out: Entry[] = [];
      for (const batch of batches) {
        const users = (await this.store.getChildrenBySeq(batch.id)).filter(
          u => u.metadata.role === 'user',
        );
        for (const u of users) {
          out.push(u);
          const replies = await this.store.getChildren(u.id);
          for (const r of replies) if (r.metadata.role === 'agent') out.push(r);
        }
      }
      return out;
    }
    return this.store.getChildren(sessionId, { metadataKind: KIND_EXCHANGE });
  }

  /** Scan all project sessions and return their unsummarized batches (cleanup sweep). */
  async showAllUnsummarized(): Promise<UnsummarizedBatch[]> {
    const results: UnsummarizedBatch[] = [];
    const sessions = await this.store.getByMetadataKind(KIND_SESSION, ALL_SESSIONS);
    for (const session of sessions) {
      try {
        const batch = await this.showUnsummarized(session.id);
        if (batch.exchanges.length > 0) results.push(batch);
      } catch {
        // Skip sessions with incomplete subtrees
      }
    }
    return results;
  }

  async checkpoint(
    sessionId: string,
    opts: { summarize?: Summarizer; runDecay?: boolean; handoffNote?: string } = {},
  ): Promise<Entry> {
    sessionId = this.store.resolveSessionAlias(sessionId);
    const session = await this.store.read(sessionId);
    if (!session || session.metadata.kind !== 'session') {
      throw new Error(`Session not found: ${sessionId}`);
    }

    // Find or create Summary node under session
    let summaryNode = await findChildByKind(this.store, sessionId, KIND_SUMMARY_ROOT);
    if (!summaryNode) {
      const date = new Date().toISOString();
      summaryNode = await this.store.write(SUMMARY_NODE_TITLE, {
        parentId: sessionId,
        metadata: { kind: KIND_SUMMARY_ROOT, exchanges: 0, date, summary: '' },
        tags: [SESSION_SUMMARY_TAG],
      });
    }

    if (opts.handoffNote) {
      await this.store.update(summaryNode.id, {
        metadata: {
          ...summaryNode.metadata,
          handoff_note: opts.handoffNote,
        },
      });
      const verifiedRoot = await this.store.read(summaryNode.id);
      const noteOk =
        typeof verifiedRoot?.metadata.handoff_note === 'string' &&
        verifiedRoot.metadata.handoff_note === opts.handoffNote;
      if (!noteOk) {
        throw new Error('Handoff note verification failed: note not durable');
      }
      summaryNode = verifiedRoot!;
    }

    const exchanges = await this.getSessionExchanges(sessionId);
    const summarize = opts.summarize ?? DEFAULT_SUMMARIZER;
    const summaryText = await summarize(exchanges);
    const seqRange = userSeqRange(exchanges);

    const summary = await this.store.write(summaryText, {
      parentId: summaryNode.id,
      metadata: {
        kind: 'checkpoint',
        sessionId,
        count: exchanges.length,
        ...(opts.handoffNote ? { handoff: true } : {}),
        ...(seqRange
          ? { evidence: buildAgentDerivedSessionEvidence(sessionId, seqRange.seqFrom, seqRange.seqTo) }
          : {}),
      },
      tags: [SESSION_SUMMARY_TAG, BATCH_SUMMARY_TAG],
    });

    await this.store.link(summary.id, sessionId, 'summarizes');

    const verifiedSummary = await this.store.read(summary.id);
    const edges = await this.store.getEdges(summary.id, 'outgoing');
    const hasSummarizesEdge = edges.some(
      e => e.targetId === sessionId && e.type === 'summarizes',
    );

    if (!verifiedSummary || !hasSummarizesEdge) {
      throw new Error('Checkpoint verification failed: summary not durable');
    }

    if (opts.runDecay === true) {
      await this.store.runDecay({
        before: session.createdAt,
        exclude: [sessionId, summary.id],
      });
    }

    return summary;
  }

  /** Upsert session-summary-root content after checkpoint / rollup. */
  async updateSessionSummary(sessionId: string, summaryText: string): Promise<Entry> {
    sessionId = this.store.resolveSessionAlias(sessionId);
    const session = await this.store.read(sessionId);
    if (!session || session.metadata.kind !== KIND_SESSION) {
      throw new Error(`Project session not found: ${sessionId}`);
    }

    let summaryNode = await findChildByKind(this.store, sessionId, KIND_SUMMARY_ROOT);
    const now = new Date().toISOString();

    if (summaryNode) {
      await this.store.update(summaryNode.id, {
        title: SUMMARY_NODE_TITLE,
        content: summaryText,
        metadata: {
          ...summaryNode.metadata,
          kind: KIND_SUMMARY_ROOT,
          summary: summaryText,
          date: now,
        },
      });
      return (await this.store.read(summaryNode.id))!;
    }

    summaryNode = await this.store.write(summaryText, {
      parentId: sessionId,
      title: SUMMARY_NODE_TITLE,
      metadata: {
        kind: KIND_SUMMARY_ROOT,
        sessionId,
        summary: summaryText,
        exchanges: 0,
        date: now,
      },
      tags: [SESSION_SUMMARY_TAG],
    });
    return summaryNode;
  }

  async resumeSession(
    oldSessionId: string,
    opts: ResumeSessionOpts = {},
  ): Promise<ResumePayload> {
    const canonical = this.store.resolveSessionAlias(oldSessionId);
    const session = await this.store.read(canonical);
    if (!session || session.metadata.kind !== KIND_SESSION) {
      throw new Error(`Session not found: ${oldSessionId}`);
    }
    const exNode = await findChildByKind(this.store, canonical, KIND_EXCHANGES_ROOT);
    if (!exNode) {
      throw new Error(`Session uses legacy format and cannot be resumed: ${oldSessionId}`);
    }

    const projectRef = typeof session.metadata.project_ref === 'string'
      ? session.metadata.project_ref
      : undefined;
    if (opts.boundProjectId && projectRef && projectRef !== opts.boundProjectId) {
      throw new Error(
        `Session ${canonical} belongs to project ${projectRef}, not ${opts.boundProjectId}`,
      );
    }

    const summaryNode = await findChildByKind(this.store, canonical, KIND_SUMMARY_ROOT);

    const warnings: string[] = [];
    const newHarnessId = opts.newHarnessId?.trim() || undefined;

    if (newHarnessId && newHarnessId !== canonical) {
      const existing = await this.store.read(newHarnessId);
      if (existing?.metadata.kind === KIND_SESSION) {
        const { exchangeCount } = await deriveCounters(this.store, newHarnessId);
        if (exchangeCount > 0) {
          throw new Error(
            `Harness session ${newHarnessId} already has ${exchangeCount} exchanges — ` +
            `start fresh or resume from that session instead`,
          );
        }
      }
      const fresh = (await this.store.read(canonical))!;
      const resumedBy = Array.isArray(fresh.metadata.resumed_by)
        ? [...(fresh.metadata.resumed_by as string[])]
        : [];
      if (!resumedBy.includes(newHarnessId)) resumedBy.push(newHarnessId);
      const toolHistory = Array.isArray(fresh.metadata.tool_history)
        ? [...(fresh.metadata.tool_history as string[])]
        : typeof fresh.metadata.tool === 'string' ? [fresh.metadata.tool] : [];
      if (opts.tool && toolHistory[toolHistory.length - 1] !== opts.tool) {
        toolHistory.push(opts.tool);
      }
      await this.store.update(canonical, {
        metadata: {
          ...fresh.metadata,
          resumed_by: resumedBy,
          resumed_at: new Date().toISOString(),
          tool_history: toolHistory,
          ...(opts.tool && { tool: opts.tool }),
          ...(opts.model && { model: opts.model }),
        },
      });
      this.store.upsertSessionAlias(newHarnessId, canonical);
    } else if (!newHarnessId) {
      warnings.push(
        'No harness session id available — alias not recorded; ' +
        'new exchanges may open a new session.',
      );
    }

    const batchSummaries: ResumeBatchSummary[] = summaryNode
      ? (await this.store.getChildByKind(summaryNode.id, KIND_BATCH))
          .sort((a, b) => Number(a.metadata.batch_index) - Number(b.metadata.batch_index))
          .map(b => ({
            batchIndex: Number(b.metadata.batch_index),
            seqFrom: Number(b.metadata.seq_from),
            seqTo: Number(b.metadata.seq_to),
            text: b.content ?? '',
          }))
      : [];
    if (batchSummaries.length === 0) {
      warnings.push('No batch summaries yet — summarizer may be behind.');
    }

    const rawCount = opts.rawCount ?? 10;
    const exBatches = (await this.store.getChildByKind(exNode.id, KIND_EXCHANGE_BATCH))
      .sort((a, b) => Number(a.metadata.batch_index) - Number(b.metadata.batch_index));
    const users: Entry[] = [];
    for (const b of exBatches) {
      users.push(
        ...(await this.store.getChildrenBySeq(b.id)).filter(u => u.metadata.role === 'user'),
      );
    }
    users.sort((a, b) => Number(a.metadata.seq) - Number(b.metadata.seq));
    const recentUsers = users.slice(-rawCount);
    const recentExchanges: ResumeExchange[] = [];
    for (const u of recentUsers) {
      const replies = await this.store.getChildren(u.id);
      const agent = replies.find(r => r.metadata.role === 'agent') ?? null;
      recentExchanges.push({
        seq: Number(u.metadata.seq),
        userContent: exchangeText(u),
        agentContent: agent ? exchangeText(agent) : null,
      });
    }

    const freshSession = (await this.store.read(canonical))!;
    const handoffNote =
      typeof summaryNode?.metadata.handoff_note === 'string'
        ? summaryNode.metadata.handoff_note
        : undefined;
    return {
      sessionId: canonical,
      sessionMeta: {
        project: typeof freshSession.metadata.project_ref === 'string'
          ? freshSession.metadata.project_ref : undefined,
        date: typeof freshSession.metadata.date === 'string'
          ? freshSession.metadata.date : undefined,
        tool: typeof freshSession.metadata.tool === 'string'
          ? freshSession.metadata.tool : undefined,
        toolHistory: Array.isArray(freshSession.metadata.tool_history)
          ? (freshSession.metadata.tool_history as string[]) : [],
        exchangeCount: typeof freshSession.metadata.exchange_count === 'number'
          ? freshSession.metadata.exchange_count : 0,
        taskSummary: typeof freshSession.metadata.task_summary === 'string'
          ? freshSession.metadata.task_summary : undefined,
      },
      sessionSummary: summaryNode?.content ?? '',
      ...(handoffNote !== undefined && { handoffNote }),
      batchSummaries,
      recentExchanges,
      warnings,
    };
  }

  /**
   * Delete checkpoint nodes whose session rollup already exists on the Summary root.
   * Sweep all sessions when sessionId omitted. Returns count deleted.
   */
  async reapCoveredCheckpoints(sessionId?: string): Promise<number> {
    const sessionIds = sessionId
      ? [this.store.resolveSessionAlias(sessionId)]
      : (await this.store.getByMetadataKind(KIND_SESSION, 10000)).map(s => s.id);

    let reaped = 0;
    for (const sid of sessionIds) {
      const summaryNode = await findChildByKind(this.store, sid, KIND_SUMMARY_ROOT);
      if (!summaryNode) continue;
      const rollup = summaryNode.metadata.summary;
      if (typeof rollup !== 'string' || !rollup.trim()) continue;

      const checkpoints = await this.store.getChildByKind(summaryNode.id, 'checkpoint');
      for (const cp of checkpoints) {
        const edges = await this.store.getEdges(cp.id, 'outgoing');
        for (const e of edges) {
          if (e.type === 'summarizes') {
            await this.store.unlink(e.id);
          }
        }
        await this.store.delete(cp.id, true);
        reaped++;
      }
    }
    return reaped;
  }

  async listResumableSessions(projectRef: string, limit = 10): Promise<ResumableSession[]> {
    const project = await this.store.requireProject(projectRef);
    const rows = this.store.listProjectSessionsByActivity(project.id, limit);
    const out: ResumableSession[] = [];
    for (const { id, lastActivity } of rows) {
      const session = await this.store.read(id);
      if (!session) continue;
      const summaryNode = await findChildByKind(this.store, id, KIND_SUMMARY_ROOT);
      const summaryFirstLine =
        (summaryNode?.content ?? '').split('\n').find(l => l.trim())?.trim() ?? '';
      out.push({
        sessionId: id,
        title: session.title,
        date: typeof session.metadata.date === 'string' ? session.metadata.date : undefined,
        lastActivity,
        tool: typeof session.metadata.tool === 'string' ? session.metadata.tool : undefined,
        taskSummary: typeof session.metadata.task_summary === 'string'
          ? session.metadata.task_summary : undefined,
        exchangeCount: typeof session.metadata.exchange_count === 'number'
          ? session.metadata.exchange_count : 0,
        summaryFirstLine,
      });
    }
    return out;
  }

  private static readonly PROJECT_STATS_MARKER = '## Project Stats';

  /** Refresh project-root stats line (entry count + last activity). */
  async updateProjectSummary(projectId: string): Promise<Entry> {
    const project = await this.store.requireProject(projectId);
    const stats = this.store.getProjectEntryStats(project.id);
    const statsLine = `${stats.count} entries · Last activity: ${stats.lastActivity}`;

    const existing = project.content ?? '';
    const marker = SessionManager.PROJECT_STATS_MARKER;
    const blockRe = new RegExp(`^${marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\n.*$`, 'm');
    const merged = blockRe.test(existing)
      ? existing.replace(blockRe, `${marker}\n${statsLine}`)
      : existing.trimEnd()
        ? `${existing.trimEnd()}\n\n${marker}\n${statsLine}`
        : `${marker}\n${statsLine}`;

    await this.store.update(project.id, {
      title: project.title,
      content: merged,
    });
    return (await this.store.read(project.id))!;
  }
}

async function nextAutoProjectLabel(store: TimStore): Promise<string> {
  return store.allocateNextProjectLabel();
}

function isAutoProjectBlocked(cwd: string): boolean {
  const resolved = path.resolve(cwd);
  const home = path.resolve(os.homedir());
  if (resolved === home) return true;
  if (resolved === '/tmp' || resolved.startsWith('/tmp/')) return true;
  if (resolved === '/var/tmp' || resolved.startsWith('/var/tmp/')) return true;
  const tasksDir = path.join(home, 'projects', 'tasks');
  if (resolved === tasksDir || resolved.startsWith(`${tasksDir}${path.sep}`)) return true;
  return false;
}

export interface EnsureProjectForPathResult {
  label: string;
  entry: Entry;
  created: boolean;
}

/**
 * Auto-create a project from a directory name when no .tim-project binding exists.
 * Re-bind to an existing project with the same directory alias. Reversible via
 * irrelevant flag on the project root.
 */
/** Latest kind=session entry for a project whose metadata.cwd matches. */
export async function resolveCurrentSession(
  store: TimStore,
  projectLabel: string,
  cwd?: string,
): Promise<Entry | null> {
  const project = await store.requireProject(projectLabel);
  const sessionsSection = await findChildByKind(store, project.id, KIND_SESSIONS_ROOT);
  if (!sessionsSection) return null;

  const sessions = await store.getChildByKind(sessionsSection.id, KIND_SESSION);
  if (sessions.length === 0) return null;

  let candidates = sessions;
  if (cwd !== undefined) {
    const resolvedCwd = path.resolve(cwd);
    candidates = sessions.filter(
      s =>
        typeof s.metadata.cwd === 'string' &&
        path.resolve(s.metadata.cwd) === resolvedCwd,
    );
    if (candidates.length === 0) return null;
  }

  candidates.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
  const newest = candidates[0] ?? null;
  // Two sessions running in one cwd: an older one still logging exchanges after the
  // newest started. Guessing the newest would attribute to the wrong one — no answer
  // is better. A session that simply ended before the next began is not ambiguous.
  if (newest && cwd !== undefined && candidates.length > 1) {
    const newestStart = new Date(newest.createdAt).getTime();
    const manager = new SessionManager(store);
    for (const older of candidates.slice(1)) {
      if (new Date(older.updatedAt).getTime() <= newestStart) continue;
      const exchanges = await manager.getSessionExchanges(older.id);
      if (exchanges.some(e => new Date(e.createdAt).getTime() > newestStart)) return null;
    }
  }
  return newest;
}

export async function ensureProjectForPath(
  store: TimStore,
  cwd: string,
): Promise<EnsureProjectForPathResult | null> {
  const config = loadConfig();
  if (config.autoProject === false) return null;

  const resolvedPath = path.resolve(cwd);
  if (isAutoProjectBlocked(resolvedPath)) return null;

  const dirName = path.basename(resolvedPath);
  if (!dirName || dirName === '.' || dirName === '/') return null;

  const byPath = await store.findProjectByPath(resolvedPath);
  if (byPath && !byPath.irrelevant) {
    const label = typeof byPath.metadata.label === 'string' ? byPath.metadata.label : byPath.id;
    return { label, entry: byPath, created: false };
  }

  const alias = dirName.toLowerCase();
  const byAlias = await store.resolveProjectLabel(alias);
  if (byAlias.status === 'found') {
    const entry = await store.read(byAlias.label);
    if (entry && entry.metadata.kind === 'project' && !entry.irrelevant) {
      const existingPath = typeof entry.metadata.path === 'string' ? entry.metadata.path : '';
      if (!existingPath) {
        await store.update(entry.id, {
          metadata: { ...entry.metadata, path: resolvedPath },
        });
      }
      return { label: byAlias.label, entry, created: false };
    }
  }
  if (byAlias.status === 'ambiguous') {
    // Do not mint another project with the same contested alias.
    return null;
  }

  const timJsonPath = path.join(resolvedPath, 'tim.json');
  if (fs.existsSync(timJsonPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(timJsonPath, 'utf8')) as Record<string, unknown>;
      const label = raw.project;
      if (typeof label === 'string') {
        const resolved = await store.resolveProjectLabel(label);
        if (resolved.status === 'found') {
          const entry = await store.read(resolved.label);
          if (entry && entry.metadata.kind === 'project' && !entry.irrelevant) {
            return { label: resolved.label, entry, created: false };
          }
        }
      }
    } catch {
      // ignore malformed tim.json
    }
  }

  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const label = await nextAutoProjectLabel(store);
    try {
      const entry = await store.createProject(label, {
        content: `${dirName} | Active`,
        metadata: { name: dirName, path: resolvedPath, auto_created: true },
        aliases: [alias],
      });

      // Auto-created projects get the same standard sections as every other
      // creation path — the schema is the single owner of that list.
      await ensureProjectSchema(store, entry.id);

      return { label, entry, created: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (attempt < maxAttempts - 1 && msg.includes('already exists')) continue;
      throw err;
    }
  }

  return null;
}
