#!/usr/bin/env node
// TIM MCP Server
// MCP server (stdio, or one HTTP endpoint with --http) with curation, session, and core memory tools.

import { McpServer, createMcpHandler, type Tool } from '@modelcontextprotocol/server';
import { StdioServerTransport, serveStdio } from '@modelcontextprotocol/server/stdio';
import type { SkillCatalog } from '@modelcontextprotocol/server/ext/skills';
import { loadSkills } from '@modelcontextprotocol/server/ext/skills/node';
import { localhostHostValidation, localhostOriginValidation, toNodeHandler } from '@modelcontextprotocol/node';
import { createServer, type Server as HttpServer } from 'node:http';
import { z } from 'zod';
import {
  TimStore,
  SessionManager,
  CommitManager,
  ensureInboxProject,
  INBOX_PROJECT_LABEL,
  foldBatchSummaries,
  ErrorLogger,
  validateTagsDeprecated,
  estimateProjectTokens,
  listProjectTokenEstimates,
  isProjectLabelConflictError,
  nextLabelAfterProjectLabelConflict,
  resolveCurrentSession,
  formatMemoryHealthLines,
  type TaskRecord,
  isCodingNeedsReview,
  isTaskMarker,
  isSecret,
  hasAncestor,
  taskLastTouch,
} from 'tim-store';
import { formatProjectOutput, type ProjectSchema, type FormatProjectOutputOptions } from './project-output.js';
import { collectTopicResume, formatTopicResume } from './topic-resume.js';
import {
  loadConfig,
  getSkillsDelivery,
  resolveActiveSessionId,
  stripDeprecatedTags,
  SCHEMA_KINDS,
  PROJECT_SCHEMA,
  type EdgeType,
  type Entry,
  assertMaintenanceClear,
  validateEvidenceMetadata,
  validateCallerTemporalMetadata,
  taskPriorityRank,
  CAVEMAN_STYLE_SHORT,
} from 'tim-core';
import { annotateTrust } from './trust.js';
import { EVIDENCE_DISCLAIMER, isDefaultPresentedEvidence, projectEntryEvidence } from './evidence-presentation.js';
import { isDefaultPresentedTemporal, projectReadTemporal } from './temporal-presentation.js';
import { presentHealthReport } from './health-presentation.js';
import { captureProvenance } from './provenance.js';
import { resolveCallerProjectPath } from './project-path.js';
import { resolveEntryTaskStatus } from './task-status.js';
import { suggestLooksDone, withRequestsLooksDone } from './looks-done.js';
import {
  createProjectCoordinated,
  findMarker,
  findMarkerOptionsFromEnv,
  getActiveProjectLabel,
  getBriefingMaxTokens,
  getBriefingRecentSessions,
  maybeSpawnSummarizer,
  previewSessionStart,
  runPromptSubmit,
  staleOpenTaskIds,
  projectRepoPath,
} from 'tim-hooks';
import { startIdleSweepTimer, stopIdleSweepTimer } from './idle-sweep-timer.js';
import { handleUncaughtException, handleStdioStreamError, isBrokenPipeError } from './process-error-guards.js';
import { tim_export, tim_import, inspectHmemManifest } from 'tim-migrate';
import { SKILLS_DIR } from 'tim-skills';
import { autoPush, autoPull, resetSyncCooldowns, loadConfig as loadSyncConfig, syncDbIdentity, syncOwnerActive } from 'tim-sync-client';
import {
  validateWriteTags,
  supplementWriteTags,
  applySectionEntryType,
  validateBugStatus,
} from './write-validate.js';
import { handleTimRemember } from './remember-handler.js';
import { buildInboxFallbackGuidance } from './session-guidance.js';
import { formatResumeList, formatResumePayload } from './resume-output.js';
import { runAutoInit } from './auto-init.js';
import { applyArgAliases, explainMissingParams, explainUnknownParams } from './arg-aliases.js';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { buildBoundedSearchResponse, clampSearchRequest } from './search-response.js';
import { executeTimSearch } from './tim-search-tool.js';
import { validateTokenBudget, clampBriefingDefaultBudget, MAX_TOKEN_BUDGET, byteBudgetToHookMaxTokens } from './briefing-budget.js';
import { loadProjectForBriefing } from './briefing-load.js';
import { buildBriefingRenderContext } from './briefing-context.js';
import {
  assembleBoundedBriefingText,
  BRIEFING_PRIORITY,
  formatQueryExtrasBlock,
  searchTaskBriefingExtras,
  type BriefingBlock,
} from './task-aware-selection.js';

/**
 * Format a tool response payload to JSON.
 * Uses compact format (no whitespace) for payloads over COMPACT_THRESHOLD bytes
 * to reduce MCP transport overhead. Smaller payloads use pretty-print for readability.
 */
const COMPACT_THRESHOLD = 50_000; // 50KB — compact above this

function formatPayload(payload: unknown): string {
  // Build compact first (cheap), then prettify only if small
  const compact = JSON.stringify(payload);
  if (compact.length <= COMPACT_THRESHOLD) {
      return JSON.stringify(payload, null, 2);
  }
  return compact;
}

/** Keys that carry an entry's text or were derived from it. */
const SECRET_TEXT_KEYS = ['title', 'content', 'summary', 'excerpt', 'metadata', 'tags', 'children', 'evidence', 'temporal'];

/**
 * Blank every entry in a tool result that is secret itself or through a parent: only its id and
 * `secret: true` stay. Works on the serialized payload, so a tool that returns entries is covered
 * without a check of its own.
 */
function maskSecretEntries(store: TimStore, payload: unknown): unknown {
  return JSON.parse(JSON.stringify(payload ?? null), (_key, value) => {
    if (typeof value?.id !== 'string' || !SECRET_TEXT_KEYS.some(k => k in value)) return value;
    if (!isSecret(store.getDb(), value.id)) return value;
    const masked = { ...value, secret: true };
    for (const k of SECRET_TEXT_KEYS) delete masked[k];
    return masked;
  });
}

function findConfiguredMarker(cwd: string) {
  return findMarker(cwd, {
    walkUp: true,
    ...(findMarkerOptionsFromEnv() ?? {}),
  });
}

/** Latest session id for the marker-bound project at cwd (store lookup, not marker file). */
async function resolveMarkerSession(store: TimStore, cwd: string): Promise<string | undefined> {
  const located = findConfiguredMarker(cwd);
  if (!located) return undefined;
  const session = await resolveCurrentSession(store, located.marker.project, cwd);
  return session?.id;
}

async function resolveHarnessSessionId(
  store: TimStore,
  options: {
    sessionIdArg?: string;
    cwd?: string;
    useSessionCache?: boolean;
    useEnv?: boolean;
  },
): Promise<string | undefined> {
  const markerSession = options.cwd
    ? await resolveMarkerSession(store, options.cwd)
    : undefined;
  return resolveActiveSessionId({
    sessionIdArg: options.sessionIdArg,
    markerSession,
    cwd: options.cwd,
    useSessionCache: options.useSessionCache,
    useEnv: options.useEnv,
  });
}

/**
 * The project this session works in: TIM_PROJECT / ~/.tim/active-project if set,
 * else the harness session's project_ref (what tim_load_project and the first
 * write bind), else the cwd marker.
 */
async function resolveBoundProjectLabel(store: TimStore, isHttp: boolean): Promise<string | undefined> {
  const explicit = getActiveProjectLabel();
  if (explicit) return explicit;
  if (isHttp) return undefined;
  const cwd = process.cwd();
  const sessionId = await resolveHarnessSessionId(store, { cwd, useSessionCache: true, useEnv: true });
  if (sessionId) {
    const session = await store.read(sessionId);
    const ref = session?.metadata.project_ref;
    if (session?.metadata.kind === 'session' && typeof ref === 'string' && ref && ref !== INBOX_PROJECT_LABEL) {
      return ref;
    }
  }
  return findConfiguredMarker(cwd)?.marker.project;
}

// ─── CLI ────────────────────────────────────────────────

function parseCliArgs(): { http: boolean; port: number; host: string } {
  const argv = process.argv.slice(2);
  let http = false;
  let port = Number.parseInt(process.env.TIM_MCP_PORT ?? '3847', 10);
  let host = process.env.TIM_MCP_HOST ?? '127.0.0.1';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--http') {
      http = true;
    } else if (arg === '--port') {
      const next = argv[++i];
      if (next) port = Number.parseInt(next, 10);
    } else if (arg === '--host') {
      const next = argv[++i];
      if (next) host = next;
    }
  }

  return { http, port, host };
}

const CLI = parseCliArgs();

// ─── Tool Schemas ───────────────────────────────────────

const TimReadSchemaBase = z.object({
  id: z.union([
    z.string(),
    z.array(z.string().min(1)).min(1).max(50),
  ]).optional()
    .describe('Entry ID (ULID), or array of IDs for batch read (max 50)'),
  project: z.string().optional().describe('Project label/alias/name (auto-resolved)'),
  section: z.string().optional().describe('Section title — read its children'),
  depth: z.number().min(1).max(5).optional().default(2)
    .describe('How many levels to read (1-5)'),
  includeEdges: z.boolean().optional().default(false),
  includeChildren: z.boolean().optional().default(true).describe('Default true: returns subtree (capped by depth). Set false for parent-only.'),
  showIrrelevant: z.boolean().optional().default(false),
  include_body: z.boolean().optional().default(false)
    .describe('Return the full content body. Default false — returns summary only (first 500 chars or metadata.summary)'),
});

const TimReadSchema = TimReadSchemaBase.refine(
  d => d.id !== undefined || d.project !== undefined || d.section !== undefined,
  { message: 'tim_read requires one of: id, project, section' },
);

const TimWriteSchema = z.object({
  content: z.string().describe(`Entry body content. ${CAVEMAN_STYLE_SHORT}`),
  title: z.string().optional(),
  parentId: z.string().optional(),
  parentTitle: z.string().optional().describe('Section title; requires projectId'),
  projectId: z.string().optional().describe('Project label, e.g. P0062'),
  where: z.string().optional()
    .describe('Shorthand P0062/Tasks → project + section parentId (parentId wins)'),
  contentType: z.enum(['text', 'json', 'blob']).optional().default('text'),
  confidence: z.number().min(0).max(1).optional().default(1.0),
  tags: z.array(z.string()).optional().default([])
    .describe('Topic tags only (#tim, #security). Status/priority tags (#todo, #done, #priority-*) are deprecated — use metadata.task.status / metadata.task.priority.'),
  visibility: z.number().optional().default(1),
  metadata: z.record(z.string(), z.unknown()).optional().default({}),
  force: z.boolean().optional().default(false)
    .describe('Bypass the near-duplicate title check and write anyway'),
});

const TimWriteManySchema = z.object({
  entries: z.array(TimWriteSchema).min(1).max(100)
    .describe('Entries to write, same fields as tim_write. Max 100 per call.'),
});

const TimSearchSchema = z.object({
  query: z.string().optional()
    .describe('FTS5 search query. Optional only when tag is given'),
  topK: z.number().min(1).optional().default(10)
    .describe('Maximum results; values above 100 are clamped to 100, not rejected'),
  excerptChars: z.number().int().min(0).optional().default(500)
    .describe(
      'Maximum Unicode code points per result excerpt; values above 500 are clamped to 500, ' +
      'not rejected — the 24 KiB response budget truncates first either way',
    ),
  searchType: z.string().optional()
    .describe('Accepted for compatibility. Search is full-text.'),
  root: z.string().optional().describe('Scope to project (label/alias/name)'),
  type: z.string().optional().describe('Filter metadata.type'),
  tag: z.string().optional()
    .describe('Exact tag. With a query: a filter on the ranked results. Alone: a tag lookup'),
  status: z.string().optional()
    .describe('Filter by task/bug status (nested task.status, bug.status, or legacy metadata.status)'),
  asOf: z.string().optional()
    .describe('Reconstruct search validity at this timezone-qualified ISO timestamp (default: now)'),
  includeCommits: z.boolean().optional()
    .describe('Include git commit entries (metadata.kind commit). Omitted by default.'),
  // "at least one of query/tag" is checked in the handler, not with .refine():
  // the handler answers in one sentence where a refine would dump the issue array.
}).describe(
  'Returns {results, returned, omitted, truncated}. Results contain bounded excerpts; ' +
  'use tim_read for the full body.',
);

const TimGuardSchema = z.object({
  action: z.string().min(3)
    .describe('The planned action, in plain words — e.g. "upload PDF via rmapi"'),
  project: z.string().optional()
    .describe('Rank this project first (label/alias/name); with a project, a match needs two keywords. Default: all projects equal'),
  topK: z.number().min(1).max(20).optional().default(5),
});

const TimDeltaSchema = z.object({
  project: z.string().optional()
    .describe('Project label/alias/name. Default: the bound project'),
  since: z.string().optional()
    .describe('ISO 8601 cutoff. Default: last activity of the previous session, ' +
              'else 7 days ago'),
});

const TimRememberSchema = z.object({
  query: z.string().min(1).max(500)
    .describe('Vague recall query. Several word variants are tried automatically.'),
  topK: z.number().int().min(1).max(20).optional().default(5)
    .describe('Number of hits to return. Default 5, max 20.'),
  minConfidence: z.number().min(0).max(1).optional().default(0.3)
    .describe('Hits below this confidence are dropped. Default 0.3.'),
  includeBatchSummaries: z.boolean().optional().default(true)
    .describe('Include session batch summaries from the last 30 days. Default true.'),
  searchType: z.string().optional()
    .describe('Accepted for compatibility. Search is full-text.'),
  projectScope: z.string().regex(/^P\d{4}$/).optional()
    .describe('Optional: limit the search to one project (e.g. "P0062"). Default: all projects.'),
});

const TimLinkSchema = z.object({
  sourceId: z.string(),
  targetId: z.string(),
  type: z.enum([
    'relates', 'extends', 'contradicts', 'implements',
    'blocks', 'leases', 'tagged', 'summarizes', 'contradicted_by', 'supersedes',
    'related',
  ]),
  weight: z.number().min(0).max(1).optional().default(1.0),
  metadata: z.record(z.string(), z.unknown()).optional().default({}),
});

const TimUnlinkSchema = z.object({
  discardUnmanaged: z.boolean().optional().describe('Explicitly delete an imported supersedes edge only when the target has no managed temporal state. Entry metadata is not changed.'),
  edgeId: z.string().describe('Edge id returned by tim_link or tim_trace'),
  targetValidity: z.object({
    validFrom: z.string().optional(),
    validUntil: z.string().optional(),
  }).optional().describe(
    'Required for older supersedes edges without a stored prior-target snapshot. ' +
    'Pass {} to restore an unbounded target validity interval.',
  ),
});

const TimTraceSchema = z.object({
  startId: z.string(),
  edgeType: z.string().optional(),
  depth: z.number().min(1).max(20).optional().default(5),
});

const TimUpdateSchema = z.object({
  id: z.union([z.string(), z.array(z.string()).min(1).max(50)])
    .describe('Entry id or label. An array (max 50) applies one metadata/irrelevant/tags patch to each entry — e.g. close or drop many tasks in one call; not with title/content/append/replace.'),
  title: z.string().optional().describe('Update entry title'),
  content: z.string().optional().describe(`Replaces the whole body; for part of it use replace/append. ${CAVEMAN_STYLE_SHORT}`),
  replace: z.array(z.object({ old: z.string().min(1), new: z.string() })).min(1).optional()
    .describe('Change passages in place, in order: each old must occur exactly once in the current body, else nothing is written and the error says why.'),
  append: z.string().optional()
    .describe('Text added after the body (blank line between). A follow-up to an entry goes here, not into a new entry.'),
  confidence: z.number().min(0).max(1).optional(),
  tags: z.array(z.string()).optional()
    .describe('Topic tags only. Deprecated status/priority tags are stripped — use metadata.task.status / metadata.task.priority.'),
  visibility: z.number().optional(),
  irrelevant: z.boolean().optional()
    .describe('Set false to restore a soft-deleted entry, true to soft-delete'),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

const TimVerifySchema = z.object({
  id: z.union([z.string(), z.array(z.string()).min(1).max(50)])
    .describe('Entry ID (or label like L0042), or array of up to 50 IDs'),
});

const TimDeleteSchema = z.object({
  id: z.string(),
  hard: z.boolean().optional().default(false),
});

const TimStatsSchema = z.object({
  root: z.string().optional().describe('Optional project label to scope stats'),
  kind: z.string().optional().describe('Optional metadata.kind filter'),
  buckets: z.array(z.number()).optional().default([0, 100, 500, 1000, 5000, 10000, 50000]),
  tags: z.boolean().optional().default(false)
    .describe('Add the project\'s full tag histogram, most used first. Requires root. ' +
      'Off by default because it is long — a few hundred tags for an old project.'),
});

const TimDeleteBatchSchema = z.object({
  ids: z.array(z.string()).min(1).max(100),
  hard: z.boolean().default(true),
});

const TimSectionChildrenSchema = z.object({
  parentId: z.string().optional(),
  parentLabel: z.string().optional().describe('Project label, e.g. P0062'),
  sectionTitle: z.string().optional().describe('Section title under the project'),
  kind: z.string().optional().describe('Optional metadata.kind filter'),
});

const TimSyncSchema = z.object({
  action: z.enum(['push', 'pull', 'status']),
  stagingRecords: z.array(z.object({
    key: z.string(),
    entityType: z.enum(['entry', 'edge']),
    operation: z.enum(['upsert', 'delete']),
    payload: z.string(),
    lwwTimestamp: z.number(),
    lwwDevice: z.string(),
    lwwConfidence: z.number().optional().default(1.0),
    acked: z.boolean().optional().default(false),
  })).optional(),
});

const TimSuppressSchema = z.object({
  pattern: z.string(),
  reason: z.string().optional().default('Manual suppression'),
  ttl: z.string().optional(),
});

const TimExportSchema = z.object({
  format: z.enum(['text', 'hmem', 'md']).optional().default('text'),
  targetPath: z.string().optional().describe('Output path (required for hmem format)'),
});

const TimImportSchema = z.object({
  source: z.string().describe('Path to .hmem file'),
  dryRun: z.boolean().optional().default(false),
  deduplicate: z.boolean().optional().default(false),
});

const TimImportManifestSchema = z.object({
  source: z.string().describe('Path to .hmem file'),
});

const TimProjectStructureSchema = z.object({
  label: z.string().describe('Project label/alias/name, e.g. P0062'),
});

const TimFindDuplicatesSchema = z.object({
  label: z.string().describe('Project label/alias/name, e.g. P0062'),
  threshold: z.number().min(0).max(1).optional()
    .describe('Cosine similarity threshold (default 0.8). Title similarity >= 0.6 also flags a pair.'),
});

const TimImportAuditSchema = z.object({
  source: z.string().optional().describe('Optional .hmem source path to compare labels'),
  labels: z.array(z.string()).optional().default([])
    .describe('Project labels to audit. Defaults to project labels from source, else imported projects.'),
  expectedSections: z.array(z.string()).optional().default([
    'Overview', 'Context', 'Decisions', 'Tasks', 'Bugs', 'Errors', 'Log', 'Next Steps', 'Ideas', 'Rules',
  ]),
  includeRepairPlan: z.boolean().optional().default(false)
    .describe('If true, include suggested tool calls. Does not execute them.'),
});

const TimDryRunMoveSchema = z.object({
  id: z.string().describe('Entry ID to move'),
  newParentId: z.string().nullable().optional().default(null)
    .describe('New parent ID, or null for root'),
  order: z.number().optional(),
});

const TimRepairSectionSchema = z.object({
  project: z.string().describe('Project label/alias/name, e.g. P0062'),
  title: z.string().describe('Section title to ensure under the project'),
  dryRun: z.boolean().optional().default(false),
  moveChildrenFromIds: z.array(z.string()).optional().default([])
    .describe('Optional entry IDs to move under the section after ensuring it exists'),
  metadata: z.record(z.string(), z.unknown()).optional().default({}),
});

const TimDoctorSchema = z.object({});

const TimSessionStartSchema = z.object({
  sessionId: z.string(),
  projectId: z.string().optional().describe('Project label, e.g. P0062'),
  agentName: z.string().optional().default('default'),
  cwd: z.string().optional(),
  harness: z.string().optional().default('mcp'),
  batchSize: z.number().min(1).max(50).optional(),
  tool: z.string().optional().describe('CLI tool used, e.g. claude, cursor, codex'),
  model: z.string().optional().describe('Model name, e.g. opus, composer-2.5'),
  taskSummary: z.string().optional().describe('One-line description of what was delegated'),
});

const TimResumeListSchema = z.object({
  projectId: z.string().optional().describe('Project label, e.g. P0063; defaults to the bound project'),
  limit: z.number().int().min(1).max(25).optional().default(10),
});

// Free text, not a tag. The tag form is still looked up — it is the exact half
// of the search — but requiring the caller to know it made the tool unusable:
// the viewer work is tagged #tim-inspector, so "tim-viewer" found nothing.
const TimResumeTopicSchema = z.object({
  topic: z.string().describe(
    'The topic as 8-16 single words: the user\'s own plus the ones a session summary would use. ' +
    'Summaries are written in ENGLISH, so give the words in English too (e.g. "Anmeldung login auth ' +
    'sign-in token OAuth password"). Any word may match; the best-ranked sessions are ' +
    'shown. One word, or an existing tag, finds every session that carries it.',
  ),
  project: z.string().optional()
    .describe('Project label; defaults to the bound project, then to the .tim-project marker at cwd'),
  limit: z.number().int().min(1).max(50).optional()
    .describe('How many of the most recent matching sessions to render (default 10, oldest first)'),
});

const TimPreviewBriefingSchema = z.object({
  project: z.string().describe('Project label, e.g. P0063'),
  sessionId: z.string().optional()
    .describe('Session the delta is computed against; defaults to the project\'s most recent'),
  maxTokens: z.number().int().min(0).max(MAX_TOKEN_BUDGET).optional()
    .describe('[deprecated alias] Use tokenBudget instead; 0 disables directive briefing content'),
  tokenBudget: z.number().int().min(1).max(MAX_TOKEN_BUDGET).optional()
    .describe('Token budget for the rendered preview response; defaults to briefing.maxTokens from config'),
  query: z.string().optional()
    .describe('Optional task query — adds project-scoped context extras without changing binding'),
  ftsQueryMode: z.enum(['literal', 'or-terms', 'ranked']).optional()
    .describe('[deprecated] Leave out: query matches any word, best match first'),
  origin: z.enum(['marker', 'session']).optional()
    .describe('Directive flavour: "marker" (.tim-project) or "session" (TIM session metadata)'),
  cwd: z.string().optional().describe('Directory named in the directive text'),
});

const TimSessionResumeSchema = z.object({
  sessionId: z.string().describe('Canonical session id to resume (pick from tim_resume_list)'),
  rawCount: z.number().int().min(1).max(50).optional().default(10),
});

const TimShowUnsummarizedSchema = z.object({
  sessionId: z.string(),
  afterBatch: z.number().int().nonnegative().optional(),
});

const TimWriteBatchSummarySchema = z.object({
  sessionId: z.string(),
  batchIndex: z.number().int().positive(),
  summary: z.string(),
  seqFrom: z.number().int().nonnegative(),
  seqTo: z.number().int().nonnegative(),
  tags: z.array(z.string()).optional(),
  substance: z.enum(['none', 'low', 'real']).optional(),
});

const TimRollupSessionSummarySchema = z.object({
  sessionId: z.string(),
  summary: z
    .string()
    .optional()
    .describe('Pre-condensed rollup text. Omit to fall back to concatenating the batch summaries.'),
});

const TimRecordCommitSchema = z.object({
  projectId: z.string().describe('Project label, e.g. P0063'),
  hash: z.string().describe('Full git commit SHA'),
  message: z.string().describe('Commit message body'),
  diffSummary: z.string().optional().describe('git show --stat output'),
  sessionId: z.string().optional().describe('Session that produced this commit'),
  branch: z.string().optional(),
  author: z.string().optional(),
  date: z.string().optional().describe('ISO 8601 commit date'),
});

const TimSessionLogSchema = z.object({
  sessionId: z.string(),
  entries: z.array(z.object({
    role: z.enum(['user', 'agent']),
    content: z.string(),
  })),
});

const TimCheckpointSchema = z.object({
  sessionId: z.string(),
  handoff_note: z.string().optional()
    .describe('Handoff note to persist on the checkpoint'),
});

const TimHookPromptSubmitSchema = z.object({
  prompt: z.string().min(1).describe('User prompt text for full-text retrieval'),
  project: z.string().optional()
    .describe('Scope retrieval/guard to a project label'),
});

const TimRenameEntrySchema = z.object({
  oldId: z.string().describe('Current entry ID'),
  newId: z.string().describe('New entry ID (must not exist)'),
});

const TimMoveEntrySchema = z.object({
  id: z.string().describe('Entry ID to move'),
  newParentId: z.string().nullable().optional().default(null)
    .describe('New parent ID, or null for root'),
  order: z.number().optional(),
});

const TimUpdateManySchema = z.object({
  ids: z.array(z.string()).min(1),
  irrelevant: z.boolean().optional(),
  favorite: z.boolean().optional(),
});

const TimTagAddSchema = z.object({
  id: z.string(),
  tags: z.array(z.string()).min(1),
});

const TimTagRemoveSchema = z.object({
  id: z.string(),
  tags: z.array(z.string()).min(1),
});

const TimTagRenameSchema = z.object({
  oldTag: z.string(),
  newTag: z.string(),
  project: z.string().optional()
    .describe('Restrict the rename to one project\'s subtree. Omit to rewrite the whole database — ' +
      'correct only for a tag that means the same thing everywhere.'),
});

const TimCreateProjectSchema = z.object({
  label: z.string().describe('Project label, e.g. P0062'),
  metadata: z.record(z.string(), z.unknown()).optional().default({}),
  title: z.string().optional()
    .describe('Project name, e.g. "TIM — Theoretically Infinite Memory". Without it, the first line of content becomes the title.'),
  content: z.string().optional().describe('Project description (the body)'),
  aliases: z.array(z.string()).optional(),
  path: z.string().optional()
    .describe('Absolute directory for every project representing files on disk'),
  memoryOnly: z.boolean().optional()
    .describe('Must be true, and only for an intentional database-only project; mutually exclusive with path'),
});

const TimLoadProjectSchema = z.object({
  label: z.string()
    .describe('Project label (P0062), alias, or name (TIM). Several matches list the candidates.'),
  depth: z.number().min(1).max(5).optional().default(3)
    .describe('How many child levels to load (1-5)'),
  budget: z.number().min(1).max(1000).optional().default(200)
    .describe('Max child entries to return'),
  tokenBudget: z.number().int().min(1).max(MAX_TOKEN_BUDGET).optional()
    .describe('Token budget for the rendered project brief; defaults to briefing.maxTokens from config'),
  query: z.string().optional()
    .describe('Optional task query, a plain sentence or keywords — adds the best-matching project entries inside the brief'),
  ftsQueryMode: z.enum(['literal', 'or-terms', 'ranked']).optional()
    .describe('[deprecated] Leave out: query matches any word, best match first'),
  sections: z.array(z.string()).nullable().optional().default(null)
    .describe('Optional section IDs/labels to filter direct children'),
  sessionId: z.string().optional().describe(
    'Harness session id; when omitted, resolved from env/cache or the current session for the marker-bound project (stdio only). Binds (or re-binds) the TIM session project_ref.',
  ),
  bind: z.boolean().optional().default(true)
    .describe('false = cross-project read without binding the session'),
});

const TimShowSchema = z.object({
  what: z.string().describe(
    'tasks|errors|bugs|ideas|decisions|learnings|commits|all|<SectionName>',
  ),
  root: z.string().optional().describe(
    'Project label/alias/name; "" or "all" = all projects; omit = active',
  ),
  with: z.string().optional().describe(
    'comma-separated AND filters: open,done,urgent,recent,stale,looks-done,<tagname>,<free text>. stale = open tasks the briefing counts as stale. looks-done only suggests; it does not filter or write.',
  ),
  limit: z.number().min(1).max(100).optional().default(20),
});

const TimTaskOrderSchema = z.object({
  taskId: z.string().describe('Task entry ID to reorder'),
  before: z.string().optional().describe('Insert before this task ID'),
  after: z.string().optional().describe('Insert after this task ID'),
});

const TimErrorStatsSchema = z.object({
  hours: z.number().min(1).max(720).optional().default(24)
    .describe('Time window in hours (1-720)'),
  limit: z.number().min(1).max(100).optional().default(10)
    .describe('Max top errors to return'),
});

const TimErrorLogSchema = z.object({
  tool: z.string().describe('Tool name, e.g. "summarizer/codex"'),
  error: z.string().describe('Error message'),
  stack: z.string().optional().describe('Stack trace (optional)'),
  sessionId: z.string().optional().describe('Associated session ID (optional)'),
  args: z.record(z.string(), z.unknown()).optional().describe('Tool arguments (optional)'),
});

const TimHealthSchema = z.object({
  verbose: z.boolean().optional().default(false)
    .describe('Return every pending and covered range the report already computed (the store samples at most 50). Default is the first 5 of each plus more.'),
});

const TimShowAllUnsummarizedSchema = z.object({});

const TimShowUntaggedSchema = z.object({});

// ─── ListTools registry (single source of truth) ────────

/** Names `ListTools` returns unless `TIM_MCP_TOOLS=all` or config `mcp.tools` is `"all"`. */
export const CORE_MCP_TOOLS = [
  'tim_load_project',
  'tim_read',
  'tim_search',
  'tim_write',
  'tim_update',
  'tim_verify',
  'tim_show',
  'tim_preview_briefing',
  'tim_resume_topic',
  'tim_delete',
  'tim_doctor',
  'tim_move_entry',
] as const;

const CORE_MCP_TOOL_SET = new Set<string>(CORE_MCP_TOOLS);

/** Env wins when it is exactly `core` or `all`. Anything else falls through to config, then `core`. */
export function resolveMcpToolsMode(
  envValue: string | undefined,
  configValue: string | undefined,
): 'core' | 'all' {
  if (envValue === 'all' || envValue === 'core') return envValue;
  if (configValue === 'all' || configValue === 'core') return configValue;
  return 'core';
}

export interface ToolInputSchema {
  type: 'object';
  properties?: Record<string, unknown>;
  required?: string[];
}

/**
 * A tool's parameters as JSON Schema. Shared by the ListTools handler and by
 * `tim viewer`, which builds its parameter forms from the same output — so a
 * form field can never describe a parameter the server would reject.
 *
 * Agents steer by this output, so the options pin what tools/list has always
 * said: the OpenAPI 3.0 dialect, the caller's view (`io: 'input'`, where a
 * defaulted parameter is not required), closed objects, and no bounds on
 * `.int()` beyond the ones a schema states itself.
 */
export function toolInputSchema(schema: z.ZodObject<z.ZodRawShape>): ToolInputSchema {
  return z.toJSONSchema(schema, {
    target: 'openapi-3.0',
    io: 'input',
    override: ({ zodSchema, jsonSchema }) => {
      if (zodSchema._zod.def.type === 'object') jsonSchema.additionalProperties = false;
      if (jsonSchema.maximum === Number.MAX_SAFE_INTEGER) delete jsonSchema.maximum;
      if (jsonSchema.minimum === Number.MIN_SAFE_INTEGER) delete jsonSchema.minimum;
    },
  }) as ToolInputSchema;
}

export const TOOL_DEFS: Array<{
  name: string;
  description: string;
  schema: z.ZodObject<z.ZodRawShape>;
  internal?: boolean;
  /**
   * Hints a host acts on: Claude Code runs readOnlyHint tools in parallel and
   * repeats idempotentHint tools after a reconnect. A wrong `true` is therefore
   * a bug, and a tool that is not clearly one of these carries no hint.
   * - readOnlyHint: the handler writes nothing to the database. tim_read and
   *   tim_search insert read telemetry (recordRead), so they carry none.
   * - destructiveHint: a call can delete entries or edges, or replace stored
   *   text or tags that nothing else in TIM can bring back.
   * - idempotentHint: a second identical call changes nothing except
   *   modification timestamps.
   */
  annotations?: Tool['annotations'];
}> = [
  {
    name: 'tim_read',
    description: 'Read an entry from TIM. Returns entry content, children, and optional edges. ' +
      'id accepts a human label (P0063, L0042, E0007) or an internal entry id — ' +
      'labels are resolved automatically, no need to look up the id first. ' +
      EVIDENCE_DISCLAIMER +
      ' Evidence is omitted when authority is unknown, unrecorded, and has no sources. ' +
      'Temporal is omitted when state is current and there are no supersedes or contradictions.',
    schema: TimReadSchemaBase,
    // Read telemetry (entry_usage) is the only write: memory content stays as it is, so hosts may run reads in parallel.
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tim_write',
    description: 'Write a NEW entry to TIM (never for editing — use tim_update). ' +
      'Placement: where:"P0063/Ideas" shorthand, or parentId, or parentTitle+projectId. ' +
      'A near-duplicate title in scope returns duplicate_suspected with the existing entry — ' +
      'read it and update instead; pass force:true only when it is genuinely a different thing. ' +
      'Tags are topics (#tim, #security); status/priority belong in metadata.task. ' +
      'Returns {id, parentId, title, tags}, not the entry.',
    schema: TimWriteSchema,
  },
  {
    name: 'tim_write_many',
    description: 'Write several NEW entries in one call (max 100), each with the same fields as ' +
      'tim_write. Entries are written one by one and a failure isolates to its own entry: the ' +
      'result is {created, failed}, where failed carries the index and the reason ' +
      '(duplicate_suspected, unresolvable placement, tag validation). Use it for a batch of ' +
      'unrelated notes; a single entry is still tim_write.',
    schema: TimWriteManySchema,
  },
  {
    name: 'tim_search',
    description: 'Full-text search over TIM entries. Any word may match; entries matching more and rarer ' +
      'words rank first and recorded chat turns last, so extra words never hide a hit. There are no synonyms and no stemming: put 8-16 words into ' +
      'ONE query, the terms the entry itself would use, in the user\'s language AND English ("restore Wiederherstellung ' +
      'backup snapshot kaputt corrupt"). To narrow: "quoted phrase", word1 AND word2, title:word, tags:word; prefix* ' +
      'covers word forms. For a known label use tim_read directly. Pass tag without query for a pure tag lookup: ' +
      'everything carrying that tag, oldest first. With both, tag filters the ranked results ' +
      'as before. Returns {results, returned, omitted, truncated}; ' +
      'results contain bounded excerpts. Use tim_read for the full body. ' +
      EVIDENCE_DISCLAIMER +
      ' Semantic metadata is omitted for a plain FTS search (provider not used, no fallback).' +
      ' Git commit entries are omitted unless includeCommits is true.',
    schema: TimSearchSchema,
    // Same rule as tim_read: only read telemetry is written.
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tim_guard',
    description: 'Pre-action check against negative memory: search known ' +
      'failures and learnings (kind/type error, learning, lesson) in all projects, ' +
      'archived ones included, matching a planned action (English or German). ' +
      'Call BEFORE risky/expensive actions — returns warnings with ' +
      'entry ids to tim_read, or status "clear".',
    schema: TimGuardSchema,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tim_delta',
    description: 'What changed in a project since the previous session ' +
      '(created / updated / deleted entries). Supplement to the full ' +
      'project briefing, not a replacement.',
    schema: TimDeltaSchema,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tim_link',
    description: 'Create an edge (relationship) between two entries.',
    schema: TimLinkSchema,
  },
  {
    name: 'tim_unlink',
    description:
      'Remove an edge. For supersedes edges, also restores managed temporal state when safe. ' +
      'Older edges without a stored prior-target snapshot require targetValidity.',
    schema: TimUnlinkSchema,
    // A missing edge is a silent no-op.
    annotations: { destructiveHint: true, idempotentHint: true },
  },
  {
    name: 'tim_trace',
    description: 'Follow an edge chain from a starting entry (BFS traversal).',
    schema: TimTraceSchema,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tim_update',
    description: 'Update an existing entry. Only provided fields are changed. content REPLACES ' +
      'the whole body (tim_read first); replace (passages, each matched exactly once) and append ' +
      'change part of it without a read-merge-write. metadata MERGES ' +
      'into the stored object key by key: top-level keys you send replace theirs, keys you omit ' +
      'stay, and a key sent as null is removed. System-managed fields (verified_at, touched_at, ' +
      'provenance) are preserved. For short flips (status, priority) send only the metadata patch, ' +
      'keep content out. Returns {id, title, updated} plus the stored values of the metadata ' +
      'keys you sent, not the entry.',
    schema: TimUpdateSchema,
    // content, replace and metadata overwrite what was stored; append makes a repeat add the text twice.
    annotations: { destructiveHint: true },
  },
  {
    name: 'tim_verify',
    description: 'Re-confirm entries as still valid without editing them (an id or up to 50). Stamps metadata.verified_at — clears the stale / out-of-date warning on reads and in the briefing.',
    schema: TimVerifySchema,
    // A repeat only moves verified_at to the time of the repeat.
    annotations: { idempotentHint: true },
  },
  {
    name: 'tim_delete',
    description: 'Delete an entry (soft: mark irrelevant, hard: tombstone).',
    schema: TimDeleteSchema,
    annotations: { destructiveHint: true, idempotentHint: true },
  },
  {
    name: 'tim_delete_batch',
    description: 'Batch hard-delete entries by id (max 100). Skips missing ids.',
    schema: TimDeleteBatchSchema,
    annotations: { destructiveHint: true, idempotentHint: true },
  },
  {
    name: 'tim_sync',
    description: 'Sync operations: push staging records, pull from remote, or check status.',
    schema: TimSyncSchema,
    // push applies the caller's staging records, deletes included; pull applies the remote's.
    annotations: { destructiveHint: true },
  },
  {
    name: 'tim_suppress',
    description: 'Suppress entries matching a pattern: hidden from tim_search, tim_read, tim_show, tim_section_children, tim_remember, and tim_load_project. Optional TTL (e.g. "24h", "7d").',
    schema: TimSuppressSchema,
  },
  {
    name: 'tim_health',
    description:
      'Run health diagnostics: broken links, orphans, FTS integrity, counts, and memory coverage. ' +
      'pendingRanges and coveredRanges default to the first 5 plus more; pass verbose:true for the lists the report already computed.',
    schema: TimHealthSchema,
    // The FTS5 integrity-check is an INSERT statement that writes nothing.
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tim_stats',
    description: 'Content statistics: entry counts, content size aggregates, length buckets, and breakdown by metadata.kind.',
    schema: TimStatsSchema,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tim_section_children',
    description: 'List direct children of a project section in compact form.',
    schema: TimSectionChildrenSchema,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tim_export',
    description: 'Export TIM database to markdown or .hmem SQLite format.',
    schema: TimExportSchema,
  },
  {
    name: 'tim_import',
    description: 'Import entries from a .hmem SQLite file. Always call tim_import_manifest first, then tim_import with dryRun:true, then live import, then tim_import_audit. Never use raw SQL for hmem migration.',
    schema: TimImportSchema,
    // An entry imported before, or matched by label with deduplicate, gets its title and body overwritten.
    annotations: { destructiveHint: true },
  },
  {
    name: 'tim_import_manifest',
    description: 'Read a .hmem file without importing it: format, labels, titles, and node counts.',
    schema: TimImportManifestSchema,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tim_project_structure',
    description: 'Return one project structure: root, direct sections, duplicate sections, loose direct children, and imported hmem provenance.',
    schema: TimProjectStructureSchema,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tim_find_duplicates',
    description: 'Report-first duplicate detector: scans a project for near-duplicate entries (similar titles). When Jev is configured, each pair is confirmed with its own request (at most 60 per run) and only pairs with noul at least 0.70 are enqueued as pending curation candidates; Jev rejections are remembered and not asked again; pairs Jev could not judge are left for the next run. Without Jev every scored pair is enqueued as before. Never deletes anything. Review the returned pairs, then consolidate via tim_move_entry/tim_delete, or reject.',
    schema: TimFindDuplicatesSchema,
  },
  {
    name: 'tim_import_audit',
    description: 'Post-import audit for hmem migrations: missing sections, duplicate sections, loose imported nodes, health issues, and repair suggestions.',
    schema: TimImportAuditSchema,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tim_dry_run_move',
    description: 'Preview tim_move_entry impact without writing: current parent/depth, target parent/depth, descendant count, and cycle risk.',
    schema: TimDryRunMoveSchema,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tim_repair_section',
    description: 'Ensure a canonical project section exists and optionally move specified children into it. Uses TIM writes/moves, never SQL edits.',
    schema: TimRepairSectionSchema,
  },
  {
    name: 'tim_doctor',
    description: 'Run comprehensive diagnostics: config, DB, API connectivity.',
    schema: TimDoctorSchema,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tim_session_start',
    description: 'Start a TIM session (idempotent). With projectId (or default P0000 Inbox), creates nested Sessions/Summary/Exchanges tree. Without a resolvable project the response lists recently active projects — follow its ACTION line to bind one.',
    schema: TimSessionStartSchema,
    annotations: { idempotentHint: true },
  },
  {
    name: 'tim_resume_list',
    description:
      'List resumable sessions of the bound project (most recent activity first) with date, tool, ' +
      'task summary, and exchange count. Follow the ACTION line: present to the user, then call tim_session_resume.',
    schema: TimResumeListSchema,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tim_resume_topic',
    description:
      'Recall what the bound project recorded about a topic, named in plain words rather than as a tag: ' +
      'the best-matching session summaries in chronological order, the ' +
      'tasks/bugs/ideas on the same topic, and — from the newest session that touched it — its handoff ' +
      'note and the turns no summary covers yet. Searches tags and summary text together, so it finds ' +
      'the work even when the tag is spelled differently than the topic. Pure read: binds nothing, ' +
      'starts no session, mutates nothing. This is how you pick up past work; session start no longer ' +
      'injects it by recency.',
    schema: TimResumeTopicSchema,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tim_preview_briefing',
    description:
      'Show where a project stands without starting a session: the previous session, open work and the ' +
      'delta/update/cadence briefing. The text of a start hook differs: it lists the titles of recorded ' +
      'entries instead of the previous session. Creates no session, writes no marker, ' +
      'runs no configured hooks — use it to inspect a briefing, not to begin work.',
    schema: TimPreviewBriefingSchema,
    // The update check may stamp updateCheckLastAt into ~/.tim/config.json; the database is untouched.
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tim_session_resume',
    description:
      'Resume a previous session from any tool: injects session summary + all batch summaries + last N raw ' +
      'exchanges, and aliases the current harness session (from env/cache or the store-resolved session for the bound project) to the old session node so exchanges keep appending there.',
    schema: TimSessionResumeSchema,
  },
  {
    name: 'tim_session_log',
    description: 'Append exchange entries to a session log.',
    schema: TimSessionLogSchema,
    internal: true,
  },
  {
    name: 'tim_show_unsummarized',
    description:
      'Return the next unsummarized batch of exchanges for a session (UUIDs + user/agent bodies). Summarizer reads this, writes a Batch node under Summary.',
    schema: TimShowUnsummarizedSchema,
    annotations: { readOnlyHint: true },
    internal: true,
  },
  {
    name: 'tim_show_all_unsummarized',
    description:
      'Scan ALL sessions and return every unsummarized batch. Use at startup for cleanup sweep of stale batches (crashed summarizer, missed triggers). No parameters needed.',
    schema: TimShowAllUnsummarizedSchema,
    annotations: { readOnlyHint: true },
    internal: true,
  },
  {
    name: 'tim_show_untagged',
    description:
      'Return batch-summary nodes that have only structural tags (#session-summary, #batch-summary) and no content hashtags. Use for re-tagging failed or legacy summaries.',
    schema: TimShowUntaggedSchema,
    annotations: { readOnlyHint: true },
    internal: true,
  },
  {
    name: 'tim_write_batch_summary',
    description:
      'Write an idempotent Batch summary node under the session Summary tree. Used by tim-summarizer CLI.',
    schema: TimWriteBatchSummarySchema,
    annotations: { idempotentHint: true },
    internal: true,
  },
  {
    name: 'tim_rollup_session_summary',
    description:
      'Write the session-summary-root content field. Uses the given condensed `summary` when supplied, ' +
      'otherwise folds the batch-summary children. Called after tim-summarizer writes all batches.',
    schema: TimRollupSessionSummarySchema,
    annotations: { idempotentHint: true },
    internal: true,
  },
  {
    name: 'tim_record_commit',
    description:
      'Record a git commit under the project Commits section. Idempotent by hash. Links to session via relates/implements when sessionId given.',
    schema: TimRecordCommitSchema,
    annotations: { idempotentHint: true },
  },
  {
    name: 'tim_checkpoint',
    description: 'Create a session checkpoint summary and run verify-before-decay. ' +
      'Use handoff_note to persist done, work-in-progress, and next-step context.',
    schema: TimCheckpointSchema,
  },
  {
    name: 'tim_hook_prompt_submit',
    description:
      'UserPromptSubmit hook: FTS retrieval (top-3) + guard warnings for action-like prompts. ' +
      'Returns context lines for harness injection. Kill-switch: hooks.promptSubmit.enabled.',
    schema: TimHookPromptSubmitSchema,
    annotations: { readOnlyHint: true },
    internal: true,
  },
  {
    name: 'tim_rename_entry',
    description: 'Atomically rename an entry ID and update all references (edges, parent_id, staging, metadata).',
    schema: TimRenameEntrySchema,
  },
  {
    name: 'tim_move_entry',
    description: 'Move an entry under a new parent and cascade depth updates to descendants. Read the entry and its parent first when the node was imported or the target is ambiguous.',
    schema: TimMoveEntrySchema,
  },
  {
    name: 'tim_update_many',
    description: 'Batch-update irrelevant and/or favorite flags on multiple entries (flags only, never content).',
    schema: TimUpdateManySchema,
    annotations: { idempotentHint: true },
  },
  {
    name: 'tim_tag_add',
    description: 'Add tags to an entry (deduplicated). Deprecated status/priority tags (#todo, #done, #priority-*) are skipped — use metadata.task.status / metadata.task.priority.',
    schema: TimTagAddSchema,
    annotations: { idempotentHint: true },
  },
  {
    name: 'tim_tag_remove',
    description: 'Remove tags from an entry.',
    schema: TimTagRemoveSchema,
    annotations: { idempotentHint: true },
  },
  {
    name: 'tim_tag_rename',
    description: 'Rename a tag across all entries (exact match only, safe for substring collisions).',
    schema: TimTagRenameSchema,
    // Renaming onto a tag already in use merges the two; no call can split them again.
    annotations: { destructiveHint: true, idempotentHint: true },
  },
  {
    name: 'tim_create_project',
    description: 'Create a project in exactly one mode. Every project representing files on disk MUST pass its absolute path; memoryOnly:true is only for an intentionally virtual/database-only project and is never a shortcut for an unknown cwd.',
    schema: TimCreateProjectSchema,
  },
  {
    name: 'tim_load_project',
    description:
      'Load a project by label or alias and bind the session to it. Loading a different project re-binds the session there (follow the work) — pass bind:false for a cross-project read that leaves the binding alone. Work that changes or needs another project → a worker in its repo (skill tim-cross-project).',
    schema: TimLoadProjectSchema,
    // No idempotentHint: when the session comes from the cwd marker, a repeat
    // binds the next older session of that cwd.
  },
  {
    name: 'tim_show',
    description:
      'Unified overview: tasks, errors, bugs, ideas, decisions, learnings, commits, sections, or all. ' +
      'Use root for project scope (omit=active, "all"=cross-project). ' +
      'Use with for comma-separated AND filters (open,done,urgent,recent,stale,looks-done,<tag>,<free text>); ' +
      'stale = the open tasks the briefing counts as stale (7+ project work days untouched). ' +
      'looks-done is opt-in on what=tasks: a suggestion that some open tasks already look implemented, judged from evidence. It never writes status and does not run on project load or session start.',
    schema: TimShowSchema,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tim_task_order',
    description:
      'Reorder a task within its project queue. Uses integer order with 100-step gaps. ' +
      'Provide before and/or after to position relative to sibling tasks.',
    schema: TimTaskOrderSchema,
  },
  {
    name: 'tim_error_stats',
    description: 'Show error statistics: total errors, top errors, error rate, alert thresholds (>5 identical errors in 1h).',
    schema: TimErrorStatsSchema,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'tim_error_log',
    description: 'Log an error entry. Used by CLI tools and summarizer for structured error tracking.',
    schema: TimErrorLogSchema,
    internal: true,
  },
  {
    name: 'tim_remember',
    description:
      'Associative memory recall for vague queries. Expands query variants, FTS5 pre-filters, ' +
      'then CLI-chain rerank. Read-only. Slower and costlier than tim_search — use when exact keywords are unknown.',
    schema: TimRememberSchema,
    // No readOnlyHint although nothing is written: hosts run read-only tools in parallel, and each call starts an LLM CLI process.
  },
];

// ─── Project output formatting ──────────────────────────

function loadProjectSchema(): ProjectSchema | undefined {
  // The schema used to be read from repo-root/docs/project-schema.json, which no
  // package ships (`files: ["dist/**/*"]`) — under a global install neither the
  // module-relative nor the cwd-relative candidate existed and every render_depth
  // collapsed to 1. It is now a compiled constant in tim-core, so it is always
  // present and always identical to the one the creation paths materialize from.
  return PROJECT_SCHEMA;
}

async function resolveBriefingQueryExtras(
  store: TimStore,
  projectLabel: string,
  query: string | undefined,
  ftsQueryMode: Parameters<typeof searchTaskBriefingExtras>[3],
): Promise<Entry[]> {
  if (!query?.trim()) return [];
  return searchTaskBriefingExtras(store, projectLabel, query, ftsQueryMode);
}

type BriefingBudgetResolution =
  | { ok: true; value: number; applyBounds: boolean }
  | { ok: false; message: string };

function resolveBriefingTokenBudget(
  tokenBudget: unknown,
  legacyMaxTokens: unknown,
  options: { preview?: boolean; hasQuery?: boolean } = {},
): BriefingBudgetResolution {
  const configDefault = clampBriefingDefaultBudget(getBriefingMaxTokens(loadConfig()));
  // Deprecated maxTokens=0: historical no-directive-briefing behavior for preview.
  if ((tokenBudget === undefined || tokenBudget === null) && legacyMaxTokens === 0) {
    return { ok: true, value: 0, applyBounds: true };
  }
  const explicit = tokenBudget ?? legacyMaxTokens;
  if (explicit === undefined || explicit === null) {
    return { ok: true, value: configDefault, applyBounds: true };
  }
  const validated = validateTokenBudget(explicit, configDefault);
  if (!validated.ok) return validated;
  return { ok: true, value: validated.value, applyBounds: true };
}

function buildFormatProjectOptions(
  budget: Extract<BriefingBudgetResolution, { ok: true }>,
  query: string | undefined,
  queryExtras: Entry[],
  trailingSuffix?: string,
): FormatProjectOutputOptions | undefined {
  const shared = {
    ...(query ? { query } : {}),
    ...(queryExtras.length > 0 ? { queryExtras } : {}),
    ...(trailingSuffix ? { trailingSuffix } : {}),
  };
  if (!budget.applyBounds) {
    return Object.keys(shared).length > 0 ? shared : undefined;
  }
  return { tokenBudget: budget.value, ...shared };
}

/**
 * tim_update with an id array: one metadata / irrelevant / tags patch for each entry — the
 * cheap path for closing, dropping or re-prioritising many tasks after a triage with the user.
 * Body and title edits stay single-entry: the same text is never right for several entries.
 */
async function bulkUpdate(
  store: TimStore,
  ids: string[],
  patch: { title?: string; content?: string; metadata?: Record<string, unknown>; tags?: string[]; irrelevant?: boolean; confidence?: number; visibility?: number },
  body: { replace?: unknown; append?: unknown },
  projectPath: string | undefined,
  usageSid: string | null | undefined,
) {
  const fail = (text: string) => ({ content: [{ type: 'text' as const, text }], isError: true as const });
  if (patch.title !== undefined || patch.content !== undefined || body.replace !== undefined || body.append !== undefined) {
    return fail('An id array takes metadata, irrelevant, tags, confidence or visibility only — edit titles and bodies one entry at a time.');
  }
  if (patch.metadata !== undefined) {
    const bug = validateBugStatus(patch.metadata);
    if (!bug.ok) return fail(bug.message);
    if (patch.metadata.evidence !== undefined || patch.metadata.temporal !== undefined) {
      return fail('metadata.evidence and metadata.temporal are per entry — update them one id at a time.');
    }
  }
  if (patch.tags !== undefined) patch = { ...patch, tags: stripDeprecatedTags(patch.tags).clean };
  const resolved: Entry[] = [];
  const missing: string[] = [];
  for (const raw of ids) {
    const entry = await store.read(raw, { showIrrelevant: true, includeChildren: false });
    if (entry) resolved.push(entry);
    else missing.push(raw);
  }
  // All or nothing: a typo in one id must not leave half the verdicts applied.
  if (missing.length > 0) return fail(`Entry not found: ${missing.join(', ')} — nothing was updated.`);
  const updated = store.runExclusive(() =>
    resolved.map(entry => store.updateSync(entry.id, patch as Partial<Entry>, { projectPath })));
  bestEffortTelemetry('markReferenced', () => store.markReferenced(updated.map(e => e.id), usageSid ?? null));
  return {
    content: [{
      type: 'text' as const,
      text: formatPayload(maskSecretEntries(store, { updated: updated.map(e => ({ id: e.id, title: e.title })), fields: Object.keys(patch) })),
    }],
  };
}

function truncText(s: string, max: number): string {
  const t = s.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  return t.slice(0, max - 3) + '...';
}

function summarizeEntry(entry: Entry & { summary?: string }, includeBody: boolean): unknown {
  const summary = typeof entry.metadata.summary === 'string' && entry.metadata.summary
    ? entry.metadata.summary
    : truncText(entry.content, 500);

  if (includeBody) {
    return { ...entry, summary };
  }
  const { content, ...rest } = entry;
  return { ...rest, summary };
}

type EntryWithChildren = Entry & { children?: Entry[] };

/** Summary-first read presentation with trust and evidence annotations; recurses into children. */
export async function presentReadEntry(
  store: TimStore,
  entry: EntryWithChildren,
  includeBody: boolean,
  cwd: string,
  nested: { repo?: string } | undefined = undefined,
): Promise<unknown> {
  // Drift is counted in the entry's own project repo — the caller's cwd only when the entry
  // belongs to no project with a path. Children share the parent's repo and get no warning text.
  const repo = nested ? nested.repo : (await projectRepoPath(store, entry.id)) ?? (cwd || undefined);
  const annotated = annotateTrust(entry, repo, { warn: !nested }) as EntryWithChildren & { warning?: string };
  const children = annotated.children;
  const { children: _drop, warning, ...withoutChildren } = annotated;
  // Warning first, so an agent skimming the result meets it before the content.
  const base = {
    ...(warning ? { warning } : {}),
    ...(summarizeEntry(withoutChildren, includeBody) as Record<string, unknown>),
  } as Record<string, unknown>;
  const evidence = await projectEntryEvidence(store, annotated.metadata as Record<string, unknown>);
  if (!isDefaultPresentedEvidence(evidence)) base.evidence = evidence;
  const temporal = await projectReadTemporal(
    store,
    annotated.id,
    annotated.metadata as Record<string, unknown>,
  );
  if (!isDefaultPresentedTemporal(temporal)) base.temporal = temporal;
  if (children && children.length > 0) {
    base.children = await Promise.all(
      children.map(child => presentReadEntry(store, child, includeBody, cwd, { repo })),
    );
  }
  return base;
}

/** All entry ids actually returned in a nested read tree. */
function nestedReadIds(entry: EntryWithChildren): string[] {
  const ids = [entry.id];
  for (const child of entry.children ?? []) ids.push(...nestedReadIds(child));
  return ids;
}

function metadataString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function metadataKind(entry: Entry): string {
  return metadataString(entry.metadata.kind);
}

/**
 * "P0060 (Hermes Fork), P0061 (Hermes live CTX compression)" — a list the caller
 * can actually choose from. Bare labels are useless for picking when the query
 * that produced them was a name.
 */
async function describeProjectCandidates(store: TimStore, labels: string[]): Promise<string> {
  const described = await Promise.all(labels.map(async label => {
    const entry = await store.read(label, { includeChildren: false });
    const name = entry?.title?.split(/\s+[—|]\s*|\s*\|\s*/)[0]?.trim();
    return name ? `${label} (${name})` : label;
  }));
  return described.join(', ');
}

async function resolveProjectEntry(store: TimStore, query: string): Promise<{ label: string; entry: Entry }> {
  const resolved = await store.resolveProjectLabel(query);
  if (resolved.status === 'ambiguous') {
    throw new Error(
      `'${query}' matches ${await describeProjectCandidates(store, resolved.labels)} — repeat with one label.`,
    );
  }
  if (resolved.status !== 'found') {
    throw new Error(`project not found: ${query}`);
  }
  const entry = await store.read(resolved.label, { includeChildren: false });
  if (!entry) throw new Error(`project not found: ${resolved.label}`);
  return { label: resolved.label, entry };
}

async function childCount(store: TimStore, parentId: string): Promise<number> {
  return (await store.getChildren(parentId)).length;
}

async function buildProjectStructure(store: TimStore, label: string): Promise<Record<string, unknown>> {
  const { label: resolvedLabel, entry: project } = await resolveProjectEntry(store, label);
  const directChildren = await store.getChildren(project.id);
  const sections = [];
  const looseDirectChildren = [];
  const titleCounts = new Map<string, number>();

  for (const child of directChildren) {
    titleCounts.set(child.title, (titleCounts.get(child.title) ?? 0) + 1);
  }

  for (const child of directChildren) {
    const item = {
      id: child.id,
      title: child.title,
      kind: metadataKind(child),
      hmemUid: metadataString(child.metadata.hmemUid),
      childCount: await childCount(store, child.id),
    };
    if (metadataKind(child) === 'section') {
      sections.push(item);
    } else {
      looseDirectChildren.push(item);
    }
  }

  const duplicateSections = [...titleCounts.entries()]
    .filter(([, count]) => count > 1)
    .map(([title, count]) => ({ title, count }));

  return {
    label: resolvedLabel,
    project: {
      id: project.id,
      title: project.title,
      kind: metadataKind(project),
      hmemUid: metadataString(project.metadata.hmemUid),
    },
    sections,
    looseDirectChildren,
    duplicateSections,
    directChildCount: directChildren.length,
  };
}

function countDescendants(store: TimStore, id: string): number {
  const row = store.getDb().prepare(`
    WITH RECURSIVE descendants(id) AS (
      SELECT id FROM entries WHERE parent_id = ? AND tombstoned_at IS NULL
      UNION -- not UNION ALL: must end on a parent cycle
      SELECT e.id FROM entries e JOIN descendants d ON e.parent_id = d.id
      WHERE e.tombstoned_at IS NULL
    )
    SELECT COUNT(*) AS count FROM descendants WHERE id != ?
  `).get(id, id) as { count: number };
  return row.count;
}

async function dryRunMove(store: TimStore, id: string, newParentId: string | null, order?: number): Promise<Record<string, unknown>> {
  const entry = await store.read(id, { includeChildren: false });
  if (!entry) throw new Error(`entry not found: ${id}`);

  const parent = entry.parentId ? await store.read(entry.parentId, { includeChildren: false }) : null;
  const nextParent = newParentId ? await store.read(newParentId, { includeChildren: false }) : null;
  if (newParentId && !nextParent) throw new Error(`parent not found: ${newParentId}`);

  const cycleRisk = newParentId ? (newParentId === id || hasAncestor(store.getDb(), newParentId, id)) : false;
  const nextDepth = nextParent ? Math.min(nextParent.depth + 1, 5) : 1;
  return {
    wouldMove: entry.parentId !== (newParentId ?? null) || order !== undefined,
    cycleRisk,
    descendantCount: countDescendants(store, id),
    current: {
      id: entry.id,
      title: entry.title,
      parentId: entry.parentId,
      parentTitle: parent?.title ?? null,
      depth: entry.depth,
    },
    next: {
      parentId: newParentId ?? null,
      parentTitle: nextParent?.title ?? null,
      depth: nextDepth,
      order: order ?? null,
    },
  };
}

function importedProjectLabels(store: TimStore): string[] {
  const rows = store.getDb().prepare(`
    SELECT DISTINCT json_extract(metadata, '$.label') AS label
    FROM entries
    WHERE tombstoned_at IS NULL
      AND json_extract(metadata, '$.prefix') = 'P'
      AND json_extract(metadata, '$.hmemUid') IS NOT NULL
    ORDER BY label ASC
  `).all() as { label: string | null }[];
  return rows.map(r => r.label).filter((v): v is string => !!v);
}

function parseProjectContent(entry: Entry): { title: string; status: string; description: string; packages?: number; tests?: number } {
  const combined = entry.content ? `${entry.title}\n${entry.content}` : entry.title;
  const parts = combined.split('|').map(p => p.trim());
  const title = parts[0] || entry.title || combined;
  const status = parts[1] || 'Unknown';
  const rest = parts.length > 3 ? parts.slice(3).join(' | ') : parts.slice(1).join(' | ');
  const packagesMatch = combined.match(/(\d+)[-\s]Package/i);
  const testsMatch =
    combined.match(/\((\d+)\s+tests?\)/i) ?? combined.match(/\b(\d+)\s+tests?\b/i);
  return {
    title,
    status,
    description: truncText(rest || combined, 150),
    packages: packagesMatch ? parseInt(packagesMatch[1], 10) : undefined,
    tests: testsMatch ? parseInt(testsMatch[1], 10) : undefined,
  };
}

const TASK_STATUS_ORDER: Record<string, number> = {
  in_progress: 0,
  todo: 1,
};

function sortTaskRecords(tasks: TaskRecord[]): TaskRecord[] {
  return [...tasks].sort((a, b) => {
    const statusA = TASK_STATUS_ORDER[a.status ?? ''] ?? 2;
    const statusB = TASK_STATUS_ORDER[b.status ?? ''] ?? 2;
    if (statusA !== statusB) return statusA - statusB;

    const priorityA = taskPriorityRank(a.priority);
    const priorityB = taskPriorityRank(b.priority);
    if (priorityA !== priorityB) return priorityA - priorityB;

    if (!a.due && !b.due) return 0;
    if (!a.due) return 1;
    if (!b.due) return -1;
    return a.due.localeCompare(b.due);
  });
}

function taskStatusIcon(status: string | null): string {
  switch (status) {
    case 'in_progress': return '[!]';
    case 'done': return '[x]';
    case 'cancelled': return '[-]';
    default: return '[ ]';
  }
}

function taskPriorityLabel(priority: string | null): string {
  switch (priority) {
    case 'high': return 'HIGH';
    case 'medium': return 'MED';
    case 'low': return 'LOW';
    default: return '';
  }
}

function isTaskOverdue(due: string | null, status: string | null): boolean {
  if (!due || status === 'done' || status === 'cancelled') return false;
  const today = new Date().toISOString().slice(0, 10);
  return due < today;
}

function formatTaskLine(task: TaskRecord): string {
  const icon = taskStatusIcon(task.status);
  const priority = taskPriorityLabel(task.priority);
  const priorityPart = priority ? `[${priority}]` : '';
  const duePart = task.due ? `[due: ${task.due}]` : '';
  const overdue = isTaskOverdue(task.due, task.status) ? '[OVERDUE] ' : '';
  const statusSuffix = task.status ? ` (${task.status})` : '';
  const meta = [icon, priorityPart, duePart].filter(Boolean).join(' ');
  return `  ${overdue}${meta} ${task.title}${statusSuffix}`;
}

async function formatTasksOutput(store: TimStore, tasks: TaskRecord[]): Promise<string> {
  const grouped = new Map<string, TaskRecord[]>();
  for (const task of tasks) {
    const key = task.project_label ?? '(no project)';
    const list = grouped.get(key) ?? [];
    list.push(task);
    grouped.set(key, list);
  }

  const projectLabels = [...grouped.keys()].sort((a, b) => a.localeCompare(b));
  const projectCount = projectLabels.filter(l => l !== '(no project)').length;
  const lines: string[] = [
    `=== TASKS (${tasks.length} open across ${projectCount} projects) ===`,
    '',
  ];

  for (const label of projectLabels) {
    const groupTasks = sortTaskRecords(grouped.get(label)!);
    let header = label;
    if (label !== '(no project)') {
      const project = await store.read(label);
      if (project) {
        const parsed = parseProjectContent(project);
        header = `${label} — ${parsed.title}`;
      }
    }
    lines.push(header);
    for (const task of groupTasks) {
      lines.push(formatTaskLine(task));
    }
    lines.push('');
  }

  lines.push('Status legend: [!] = in_progress, [ ] = todo, [x] = done, [-] = cancelled');
  return lines.join('\n').trimEnd();
}

type ResolveRootsResult =
  | { labels: string[]; error?: undefined }
  | { labels?: undefined; error: string };

async function resolveRoots(store: TimStore, root?: string): Promise<ResolveRootsResult> {
  if (root === undefined) {
    if (!transportIsHttp) {
      const marker = findConfiguredMarker(process.cwd());
      if (marker) return { labels: [marker.marker.project] };
    }
    const active = getActiveProjectLabel();
    if (active) return { labels: [active] };
    return { error: 'no active project; pass root explicitly or "all"' };
  }

  if (root === '' || root.toLowerCase() === 'all') {
    const projects = await store.listProjects();
    return { labels: projects.map(p => p.label) };
  }

  const r = await store.resolveProjectLabel(root);
  if (r.status === 'found') return { labels: [r.label] };
  if (r.status === 'ambiguous') {
    return { error: `ambiguous: ${r.labels.join(', ')}` };
  }

  const needle = root.toLowerCase();
  const hits = (await store.listProjects()).filter(p =>
    p.title.toLowerCase().includes(needle),
  );
  if (hits.length === 1) return { labels: [hits[0]!.label] };
  if (hits.length > 1) {
    return { error: `ambiguous name: ${hits.map(h => h.label).join(', ')}` };
  }
  return { error: `root not found: ${root}` };
}

function dedupeById(entries: Entry[]): Entry[] {
  const seen = new Set<string>();
  const out: Entry[] = [];
  for (const e of entries) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    out.push(e);
  }
  return out;
}

function scopeEntries(store: TimStore, entries: Entry[], labels: string[]): Entry[] {
  return entries.filter(e => {
    const label = store.getProjectLabel(e.id);
    return label != null && labels.includes(label);
  });
}

async function sectionChildren(
  store: TimStore,
  name: string,
  labels: string[],
): Promise<Entry[]> {
  const result: Entry[] = [];
  for (const label of labels) {
    const resolved = await store.resolveProjectLabel(label);
    if (resolved.status !== 'found') continue;
    const project = await store.read(resolved.label);
    if (!project) continue;
    const sec = await store.resolveSectionByTitle(project.id, name);
    if (sec.status === 'found') {
      result.push(...await store.getChildren(sec.id));
    } else if (sec.status === 'ambiguous') {
      for (const cand of sec.candidates) {
        result.push(...await store.getChildren(cand.id));
      }
    }
  }
  return result;
}

async function allSectionChildren(store: TimStore, labels: string[]): Promise<Entry[]> {
  const result: Entry[] = [];
  for (const label of labels) {
    const resolved = await store.resolveProjectLabel(label);
    if (resolved.status !== 'found') continue;
    const project = await store.read(resolved.label);
    if (!project) continue;
    const sections = await store.getChildren(project.id);
    for (const section of sections) {
      result.push(...await store.getChildren(section.id));
    }
  }
  return result;
}

async function fetchByWhat(
  store: TimStore,
  what: string,
  labels: string[],
): Promise<Entry[]> {
  const lc = what.toLowerCase();
  switch (lc) {
    case 'tasks': {
      const rows = await store.getTasks();
      const scoped = rows.filter(r =>
        r.project_label != null && labels.includes(r.project_label),
      );
      const entries: Entry[] = [];
      for (const row of scoped) {
        const e = await store.read(row.id);
        if (e) entries.push(e);
      }
      return entries;
    }
    case 'errors': {
      const a = await store.getByMetadataType('error');
      const b = await store.getByTag('#error');
      return scopeEntries(store, dedupeById([...a, ...b]), labels);
    }
    // metadata.type is the marker since the schema change (and what the README
    // tells agents to write); the tag is the older one some entries still carry.
    case 'bugs':
    case 'decisions':
    case 'learnings': {
      const type = lc.slice(0, -1);
      const a = await store.getByMetadataType(type);
      const b = await store.getByTag(`#${type}`);
      return scopeEntries(store, dedupeById([...a, ...b]), labels);
    }
    case 'commits':
      return scopeEntries(store, await store.getByMetadataKind('commit', 1000), labels);
    case 'ideas':
      return sectionChildren(store, 'Ideas', labels);
    case 'all':
      return allSectionChildren(store, labels);
    default:
      return sectionChildren(store, what, labels);
  }
}

const SHOW_STATUS_ORDER: Record<string, number> = {
  in_progress: 0,
  todo: 1,
};

function resolveEntryTaskPriority(metadata: Record<string, unknown>): string | undefined {
  const task = metadata.task;
  if (typeof task === 'object' && task !== null && !Array.isArray(task)) {
    const pr = (task as Record<string, unknown>).priority;
    if (typeof pr === 'string') return pr;
  }
  const pr = metadata.priority;
  return typeof pr === 'string' ? pr : undefined;
}

function resolveEntryTaskOrder(metadata: Record<string, unknown>): number {
  const task = metadata.task;
  if (typeof task === 'object' && task !== null && !Array.isArray(task)) {
    const order = (task as Record<string, unknown>).order;
    if (typeof order === 'number' && Number.isFinite(order)) return order;
  }
  return 999999;
}

async function applyWith(
  store: TimStore,
  entries: Entry[],
  withStr: string | undefined,
): Promise<Entry[]> {
  if (!withStr) return entries;
  const terms = withStr.split(',').map(t => t.trim()).filter(Boolean);
  let result = entries;
  const ftsTerms: string[] = [];

  for (const t of terms) {
    const lc = t.toLowerCase();
    switch (lc) {
      case 'open':
        result = result.filter(e => {
          const st = resolveEntryTaskStatus(e.metadata);
          return st !== 'done' && st !== 'cancelled';
        });
        break;
      case 'done':
        result = result.filter(e => resolveEntryTaskStatus(e.metadata) === 'done');
        break;
      case 'urgent':
        result = result.filter(e => e.tags.includes('#urgent'));
        break;
      case 'recent': {
        const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
        result = result.filter(e => Date.parse(e.createdAt) >= cutoff);
        break;
      }
      case 'needs_review':
        result = result.filter(e => isCodingNeedsReview(e.metadata));
        break;
      case 'coding':
        result = result.filter(e => {
          const task = e.metadata.task;
          return typeof task === 'object' && task !== null
            && (task as { subtype?: string }).subtype === 'coding';
        });
        break;
      case 'looks-done':
        // Reserved word. The suggestion runs after this filter; treating it as a
        // tag or an FTS term would hide every task that does not contain it.
        break;
      case 'stale': {
        // The briefing's rule (7+ project work days untouched), so this lists exactly what it counts.
        const byProject = new Map<string, Set<string>>();
        const keep: Entry[] = [];
        for (const e of result) {
          const label = store.getProjectLabel(e.id);
          if (!label) continue;
          if (!byProject.has(label)) byProject.set(label, await staleOpenTaskIds(store, label));
          if (byProject.get(label)!.has(e.id)) keep.push(e);
        }
        result = keep;
        break;
      }
      default: {
        const tagForm = t.startsWith('#') ? t : `#${t}`;
        if (result.some(e => e.tags.includes(tagForm) || e.tags.includes(t))) {
          result = result.filter(e => e.tags.includes(tagForm) || e.tags.includes(t));
        } else {
          ftsTerms.push(t);
        }
        break;
      }
    }
  }

  if (ftsTerms.length > 0) {
    const hitIds = new Set<string>();
    for (const q of ftsTerms) {
      // A filter, not a question: every word has to be there.
      const hits = await store.searchFts(q, 1000, { ftsQueryMode: 'literal' });
      for (const e of hits) hitIds.add(e.id);
    }
    result = result.filter(e => hitIds.has(e.id));
  }

  return result;
}

function sortForShow(entries: Entry[]): Entry[] {
  return [...entries].sort((a, b) => {
    const orderA = resolveEntryTaskOrder(a.metadata);
    const orderB = resolveEntryTaskOrder(b.metadata);
    if (orderA !== orderB) return orderA - orderB;

    const statusA = SHOW_STATUS_ORDER[resolveEntryTaskStatus(a.metadata) ?? ''] ?? 2;
    const statusB = SHOW_STATUS_ORDER[resolveEntryTaskStatus(b.metadata) ?? ''] ?? 2;
    if (statusA !== statusB) return statusA - statusB;

    const priorityA = taskPriorityRank(resolveEntryTaskPriority(a.metadata));
    const priorityB = taskPriorityRank(resolveEntryTaskPriority(b.metadata));
    if (priorityA !== priorityB) return priorityA - priorityB;

    return b.createdAt.localeCompare(a.createdAt);
  });
}

/** Tasks and bugs carry a status; anything else (sections, notes, decisions) would read as an open todo. */
function isTrackedItem(metadata: Record<string, unknown>): boolean {
  return isTaskMarker(metadata.task)
    || (typeof metadata.bug === 'object' && metadata.bug !== null)
    || metadata.type === 'task' || metadata.type === 'bug'
    || typeof metadata.status === 'string';
}

function formatShowLine(entry: Entry): string {
  const status = resolveEntryTaskStatus(entry.metadata) ?? null;
  const icon = isTrackedItem(entry.metadata) ? taskStatusIcon(status) : ' · ';
  const order = resolveEntryTaskOrder(entry.metadata);
  const orderPrefix =
    status !== 'done' && status !== 'cancelled' && order < 999999 ? `[${order}] ` : '';
  const title = entry.title.padEnd(44, ' ');
  const tagStr = entry.tags.join(' ');
  // id + last touch: the caller must be able to act on a line (tim_update / tim_verify).
  // Tasks show their touch clock (the briefing's "stale since"), not updated_at, which reorders
  // and sync bookkeeping move.
  const shown = isTaskMarker(entry.metadata.task) ? taskLastTouch(entry) : entry.updatedAt;
  const ref = ` · ${shown.slice(0, 10)} · ${entry.id}`;
  return `  ${icon} ${orderPrefix}${title}${tagStr ? ' ' + tagStr : ''}${ref}`;
}

async function formatShowOutput(store: TimStore, entries: Entry[]): Promise<string> {
  const grouped = new Map<string, Entry[]>();
  for (const entry of entries) {
    const label = store.getProjectLabel(entry.id) ?? '(no project)';
    const list = grouped.get(label) ?? [];
    list.push(entry);
    grouped.set(label, list);
  }

  const projectLabels = [...grouped.keys()].sort((a, b) => a.localeCompare(b));
  const lines: string[] = [];

  for (const label of projectLabels) {
    const groupEntries = sortForShow(grouped.get(label)!);
    let header = label;
    if (label !== '(no project)') {
      const project = await store.read(label);
      if (project) {
        const parsed = parseProjectContent(project);
        header = `${label} — ${parsed.title}`;
      }
    }
    lines.push(header);
    for (const entry of groupEntries) {
      lines.push(formatShowLine(entry));
    }
    lines.push('');
  }

  lines.push('[!]=in_progress [ ]=todo [x]=done [-]=cancelled  · =not a task');
  return lines.join('\n').trimEnd();
}

function resolveProjectRef(session: Entry): string | null {
  const uid = session.metadata.project_uid ?? session.metadata.projectUid;
  if (typeof uid === 'string' && uid) return uid;
  const label = session.metadata.projectLabel ?? session.metadata.project_label;
  if (typeof label === 'string' && label) return label;
  return getActiveProjectLabel();
}

async function buildCortexReadyBlock(store: TimStore, session: Entry): Promise<string | null> {
  const ref = resolveProjectRef(session);
  if (!ref) return null;

  const projectEntry = await store.read(ref);
  if (!projectEntry || projectEntry.metadata.kind !== 'project') return null;

  const label = String(projectEntry.metadata.label ?? ref);
  const parsed = parseProjectContent(projectEntry);
  const stats = await store.stats();

  const loadResult = await store.loadProject(label, { depth: 3, budget: 150 });
  const sessionSummaries = (loadResult?.children ?? []).filter(c =>
    c.tags.includes('#session-summary'),
  );

  const weekAgo = new Date();
  weekAgo.setDate(weekAgo.getDate() - 7);
  const weekIso = weekAgo.toISOString();
  const sessionsThisWeek = sessionSummaries.filter(s => s.createdAt >= weekIso).length;

  const lastDate =
    sessionSummaries[0]?.createdAt.slice(0, 10) ?? projectEntry.createdAt.slice(0, 10);

  const shortName = parsed.title.split('—')[0]?.trim() || parsed.title;
  const entriesStr = stats.totalEntries.toLocaleString('en-US');
  const metaBits: string[] = [parsed.status];
  if (parsed.tests != null) metaBits.push(`${parsed.tests} tests`);
  metaBits.push(`${entriesStr} entries`);

  return [
    '[CORTEX READY]',
    `Project: ${shortName} (${label}) — ${metaBits.join(' · ')}`,
    `Last: ${lastDate} · ${sessionsThisWeek} sessions this week`,
    '[/CORTEX READY]',
  ].join('\n');
}

// ─── MCP Server Setup ───────────────────────────────────

const DB_PATH = process.env.TIM_DB_PATH || loadConfig().dbPath || process.env.HOME + '/.tim/tim.db';

// ─── DB concurrency (no global PID lockfile) ───────────
// Multiple tim-mcp processes may share one DB safely:
// - SQLite WAL mode: one writer, many readers; journal not blocked across readers
// - tim-store sets synchronous=FULL and busy_timeout for write coordination
// - systemd --user unit runs the single long-lived HTTP daemon (singleton)
// - the HTTP endpoint (/mcp) is the cross-process path; stdio is for
//   in-process use (e.g. tests, tim-summarizer child processes)

/**
 * Binary-write guard: exit with the way out when the DB is not a valid SQLite file.
 * A function, not import-time code: the CLI imports this module, and `tim restore`,
 * which the message names, has to start on exactly such a file.
 */
export function exitOnDamagedDb(): void {
  if (process.env.HERMES_SKIP_DB_GUARD || !fs.existsSync(DB_PATH)) return;
  try {
    const fd = fs.openSync(DB_PATH, 'r');
    const header = Buffer.alloc(16);
    fs.readSync(fd, header, 0, 16, 0);
    fs.closeSync(fd);
    if (header.toString('utf8', 0, 15) !== 'SQLite format 3') {
      const msg = `FATAL: ${DB_PATH} is not a valid SQLite database (header corruption).\n` +
        `This can happen from accidental binary edits, disk-full mid-write, or OOM kills.\n` +
        `To recover: run \'tim restore --list\' to see available snapshots, then \'tim restore\'.\n` +
        `If you are certain the file is valid, set HERMES_SKIP_DB_GUARD=1 to bypass this check.`;
      console.error(msg);
      process.exit(1);
    }
  } catch (e: any) {
    console.error(`FATAL: cannot read DB header: ${e.message}`);
    process.exit(1);
  }
}

let store: TimStore;
let sessions: SessionManager;
let commitMgr: CommitManager;
let errorLogger: ErrorLogger;

function getStore(): TimStore {
  if (!store) {
    if (!CLI.http && !process.env.HERMES_SKIP_DB_GUARD) {
      try {
        assertMaintenanceClear(DB_PATH);
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : String(e);
        console.error(`FATAL: ${message}`);
        // Stale lock from a dead restore/compact holder is removed by isMaintenanceActive().
        process.exit(1);
      }
    }
    store = new TimStore(DB_PATH);
  }
  return store;
}

function getErrorLogger(): ErrorLogger {
  if (!errorLogger) {
    errorLogger = new ErrorLogger(getStore().getDb());
  }
  return errorLogger;
}

function getCommitManager(): CommitManager {
  if (!commitMgr) {
    commitMgr = new CommitManager(getStore());
  }
  return commitMgr;
}

function getSessions(): SessionManager {
  if (!sessions) {
    const mgr = new SessionManager(getStore());
    mgr.setOnBatchFull(({ sessionId }) => {
      void (async () => {
        const session = await getStore().read(sessionId);
        const cwd = typeof session?.metadata.cwd === 'string' ? session.metadata.cwd : undefined;
        if (!cwd) return;
        await maybeSpawnSummarizer(getStore(), cwd, { batchFull: true, sessionId });
      })();
    });
    sessions = mgr;
  }
  return sessions;
}

type WriteOutcome =
  | { ok: true; entry: Entry; warnings: string[] }
  | { ok: false; message: string };

/**
 * The body of tim_write, shared with tim_write_many.
 *
 * It returns an outcome rather than an MCP result so a batch caller can keep
 * going after one entry is rejected — the failure paths here (unresolvable
 * placement, deprecated tags, duplicate_suspected) are per-entry, not per-call.
 */
/**
 * Follow the work: a session no project has claimed yet (no marker in its cwd,
 * no tim_load_project) binds to the project of its first write. A session that
 * is already bound stays put — a cross-project note does not move it; an
 * explicit tim_load_project does.
 */
async function bindUnboundSession(s: TimStore, parentId: string | null | undefined): Promise<void> {
  const projectLabel = parentId ? s.getProjectLabel(parentId) : null;
  if (!projectLabel) return;
  try {
    const cwd = process.cwd();
    const sessionId = await resolveHarnessSessionId(s, { cwd, useSessionCache: true, useEnv: true });
    if (!sessionId) return;
    const existing = await s.read(sessionId);
    const ref = existing?.metadata.project_ref;
    if (existing?.metadata.kind === 'session' && typeof ref === 'string' && ref && ref !== 'P0000') return;
    await getSessions().startProjectSession({
      sessionId,
      projectId: projectLabel,
      agentName: 'mcp',
      cwd,
      harness: 'mcp',
    });
  } catch {
    // Non-critical — the write itself succeeded
  }
}

async function writeEntry(
  s: TimStore,
  opts: z.infer<typeof TimWriteSchema>,
  ctx: { isHttp: boolean; callerProjectPath: string | undefined },
): Promise<WriteOutcome> {
  const { parentTitle, projectId, where, force, ...writeOpts } = opts;

  if (!writeOpts.parentId && where) {
    const parts = where.split('/');
    const projPart = parts[0]?.trim();
    const secPart = parts.slice(1).join('/').trim();
    if (!projPart || !secPart) {
      return { ok: false, message: `Invalid where shorthand '${where}' — expected P0062/Tasks` };
    }
    // The Inbox and its Feedback section are created by the first write that misses them,
    // so where "P0000/Feedback" resolves on every install.
    if (
      projPart === INBOX_PROJECT_LABEL &&
      secPart === 'Feedback' &&
      (await s.resolveSectionByTitle(INBOX_PROJECT_LABEL, secPart)).status === 'not_found'
    ) {
      await ensureInboxProject(s);
    }
    const pr = await s.resolveProjectLabel(projPart);
    if (pr.status === 'ambiguous') {
      return { ok: false, message: `ambiguous project in where: ${pr.labels.join(', ')}` };
    }
    if (pr.status !== 'found') {
      return { ok: false, message: `project not found in where: ${projPart}` };
    }
    const projEntry = await s.read(pr.label);
    if (!projEntry) {
      return { ok: false, message: `project not found in where: ${projPart}` };
    }
    const sr = await s.resolveSectionByTitle(projEntry.id, secPart);
    if (sr.status === 'ambiguous') {
      return {
        ok: false,
        message: `ambiguous section '${secPart}': ` +
          sr.candidates.map(c => `${c.title} (${c.id})`).join(', '),
      };
    }
    if (sr.status !== 'found') {
      return {
        ok: false,
        message: `section not found: ${secPart} (candidates: ${sr.candidates.join(', ')})`,
      };
    }
    writeOpts.parentId = sr.id;
  }

  // projectId alone names no section; the entry used to land outside every project.
  if (!writeOpts.parentId && !parentTitle && projectId) {
    return {
      ok: false,
      message: `projectId alone does not place an entry: pass where:"${projectId}/<Section>", ` +
        `e.g. where:"${projectId}/Decisions". The entry was not written.`,
    };
  }

  if (!writeOpts.parentId && parentTitle) {
    if (!projectId) {
      return { ok: false, message: 'projectId required when using parentTitle' };
    }
    const row = s.getDb().prepare(`
      SELECT e.id FROM entries e
      JOIN entries p ON e.parent_id = p.id
      WHERE json_extract(p.metadata, '$.label') = ?
        AND e.title = ?
    `).get(projectId, parentTitle) as { id: string } | undefined;

    if (!row) {
      return {
        ok: false,
        message: `Parent section '${parentTitle}' not found in project '${projectId}'`,
      };
    }
    writeOpts.parentId = row.id;
  }

  // Enforce tags for non-schema entries. Schema entries (sections,
  // project roots, sessions, exchanges, batch summaries, commits,
  // checkpoints) are exempt — everything else is user content and
  // must carry at least 2 tags for discoverability.
  let parentKind: string | undefined;
  let parentEntryTitle: string | undefined;
  if (writeOpts.parentId) {
    const parent = await s.read(writeOpts.parentId, { includeChildren: false });
    parentKind = typeof parent?.metadata?.kind === 'string' ? parent.metadata.kind : undefined;
    parentEntryTitle = parent?.title;
  }
  const supplemented = supplementWriteTags(writeOpts.tags, writeOpts.metadata, parentKind);
  writeOpts.tags = supplemented.tags;
  writeOpts.metadata = supplemented.metadata ?? {};

  // A child of a collection section is what that section collects —
  // see entry_type in the project schema.
  writeOpts.metadata =
    applySectionEntryType(writeOpts.metadata, parentEntryTitle, parentKind) ?? writeOpts.metadata;

  // A task outside every project is shown by no briefing and counted by nothing.
  if (isTaskMarker(writeOpts.metadata.task)
    && (!writeOpts.parentId || !s.getProjectLabel(writeOpts.parentId))) {
    return {
      ok: false,
      message: 'a task must live in a project — pass where:"<Pxxxx>/Tasks" (or a parentId inside a project)',
    };
  }

  const bugValidation = validateBugStatus(writeOpts.metadata);
  if (!bugValidation.ok) {
    return { ok: false, message: bugValidation.message };
  }

  if (writeOpts.metadata?.evidence !== undefined) {
    const evidenceValidation = validateEvidenceMetadata(writeOpts.metadata.evidence);
    if (!evidenceValidation.ok) {
      return { ok: false, message: `Invalid metadata.evidence: ${evidenceValidation.errors.join('; ')}` };
    }
    writeOpts.metadata = { ...writeOpts.metadata, evidence: evidenceValidation.evidence };
  }

  if (writeOpts.metadata?.temporal !== undefined) {
    const temporalValidation = validateCallerTemporalMetadata(writeOpts.metadata.temporal);
    if (!temporalValidation.ok) {
      return { ok: false, message: `Invalid metadata.temporal: ${temporalValidation.errors.join('; ')}` };
    }
    writeOpts.metadata = { ...writeOpts.metadata, temporal: temporalValidation.temporal };
  }

  const tagWarnings = validateTagsDeprecated(writeOpts.tags ?? []);
  const { clean: cleanWriteTags } = stripDeprecatedTags(writeOpts.tags ?? []);
  writeOpts.tags = cleanWriteTags;

  const tagsValidation = validateWriteTags(writeOpts.tags, writeOpts.metadata);
  if (!tagsValidation.ok) {
    return { ok: false, message: formatPayload(tagsValidation) };
  }

  // Best-effort git provenance: which commit was HEAD when this
  // knowledge was written. Skipped for schema entries, explicit
  // provenance, and when disabled via env.
  const provKind = typeof (writeOpts.metadata as Record<string, unknown>)?.kind === 'string'
    ? (writeOpts.metadata as Record<string, unknown>).kind as string
    : undefined;
  if (
    process.env.TIM_PROVENANCE !== '0' &&
    (writeOpts.metadata as Record<string, unknown>).provenance === undefined &&
    (!provKind || !SCHEMA_KINDS.has(provKind))
  ) {
    const prov = captureProvenance(ctx.isHttp ? '' : process.cwd());
    if (prov) {
      (writeOpts.metadata as Record<string, unknown>).provenance = {
        ...prov,
        captured_at: new Date().toISOString(),
      };
    }
  }

  // Dedup gate: refuse knowledge writes whose title is nearly
  // identical to an existing entry in the same project. Schema
  // kinds (sessions, exchanges, summaries, …) are pipeline writes
  // and are never blocked.
  const dedupKind = typeof (writeOpts.metadata as Record<string, unknown>)?.kind === 'string'
    ? (writeOpts.metadata as Record<string, unknown>).kind as string
    : undefined;
  if (
    !force &&
    process.env.TIM_DEDUP_CHECK !== '0' &&
    (!dedupKind || !SCHEMA_KINDS.has(dedupKind))
  ) {
    const candidateTitle = (writeOpts.title ?? opts.content.split('\n')[0]).trim();
    const dedupScope = writeOpts.parentId
      ? (s.getProjectLabel(writeOpts.parentId) ?? null)
      : null;
    // Without a resolvable project scope the gate would scan all projects
    // and false-positive on generic titles ("Setup", "Next Steps", "Log").
    // Skip the gate; callers can pass force:true for explicit opt-in.
    if (dedupScope !== null) {
      const dupes = candidateTitle
        ? await s.findSimilar(candidateTitle, { projectLabel: dedupScope })
        : [];
      if (dupes.length > 0) {
        return {
          ok: false,
          message: formatPayload({
            status: 'duplicate_suspected',
            candidates: dupes,
            hint: 'A very similar entry already exists. To extend it: tim_read ' +
              'the candidate, merge your text into its body, then tim_update ' +
              '(content replaces, it does not append). Pass force:true only if ' +
              'this is genuinely a different thing.',
          }),
        };
      }
    }
  }

  const entry = await s.write(opts.content, {
    ...writeOpts,
    projectPath: ctx.callerProjectPath,
  });
  const usageSid = await usageSessionId();
  if (usageSid) {
    const readIds = s.getSessionReadIds(usageSid);
    const cited = readIds.filter(rid => opts.content.includes(rid));
    if (cited.length > 0) {
      bestEffortTelemetry('markReferenced', () => s.markReferenced(cited, usageSid));
    }
  }
  return { ok: true, entry, warnings: tagWarnings };
}


const WRITE_TOOLS = new Set([
  'tim_write', 'tim_write_many', 'tim_update', 'tim_verify', 'tim_delete', 'tim_delete_batch', 'tim_link', 'tim_unlink',
  'tim_session_start', 'tim_session_resume', 'tim_session_log', 'tim_checkpoint', 'tim_write_batch_summary',
  'tim_rollup_session_summary',
  'tim_record_commit',
  'tim_rename_entry', 'tim_move_entry', 'tim_update_many',
  'tim_tag_add', 'tim_tag_remove', 'tim_tag_rename', 'tim_import',
  'tim_repair_section',
  'tim_create_project', 'tim_error_log',
  'tim_find_duplicates',
]);

const READ_TOOLS = new Set([
  'tim_read', 'tim_search', 'tim_trace', 'tim_health', 'tim_stats', 'tim_section_children',
  'tim_export', 'tim_import_manifest', 'tim_project_structure', 'tim_import_audit',
  'tim_dry_run_move', 'tim_doctor', 'tim_sync', 'tim_load_project',
  'tim_show',
  'tim_show_unsummarized', 'tim_show_all_unsummarized', 'tim_show_untagged',
  'tim_resume_list',
  'tim_hook_prompt_submit',
  'tim_preview_briefing',
  'tim_resume_topic',
]);

const REMEMBER_TOOLS = new Set(['tim_remember']);

/** Best effort: a sync problem must never fail the tool call. */
function scheduleAutoSync(toolName: string, s: TimStore): void {
  try {
    if (syncOwnerActive(syncDbIdentity(s.getDatabasePath()))) return;
    if (WRITE_TOOLS.has(toolName)) {
      void autoPush(s);
    } else if (READ_TOOLS.has(toolName)) {
      void autoPull(s);
    }
  } catch {
    // skip auto-sync for this call
  }
}

let processErrorGuardsInstalled = false;

function installProcessErrorGuards(): void {
  if (processErrorGuardsInstalled) return;
  processErrorGuardsInstalled = true;
  process.on('unhandledRejection', (reason) => {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    if (isBrokenPipeError(err) || isBrokenPipeError(reason)) {
      process.exit(1);
    }
    console.error('[tim-mcp] unhandledRejection:', err.stack ?? err.message);
    try {
      getErrorLogger().logError({
        tool: 'mcp-server',
        error: `unhandledRejection: ${err.message}`,
        stack: err.stack,
      });
    } catch {
      // ErrorLogger itself failed — stay alive.
    }
  });

  process.on('uncaughtException', (err) => {
    handleUncaughtException(
      err,
      (e) => {
        try {
          getErrorLogger().logError({
            tool: 'mcp-server',
            error: `uncaughtException: ${e.message}`,
            stack: e.stack,
          });
        } catch {
          // ErrorLogger itself failed — stay alive.
        }
      },
      (code) => process.exit(code),
    );
  });
}

/**
 * Module-scope transport flag for helpers that live outside createMcpServer
 * (resolveRoots, usageSessionId). Written by every createMcpServer call; a
 * process serves one transport, so the value never changes. false covers the
 * stdio default and any call before server construction.
 */
let transportIsHttp = false;

/**
 * Session identity for usage recording — best-effort, null when the
 * process has no resolvable session (recording is then session-less and
 * can never be marked referenced, which is the correct neutral outcome).
 */
async function usageSessionId(): Promise<string | null> {
  try {
    const markerSession = transportIsHttp
      ? undefined
      : await resolveMarkerSession(getStore(), process.cwd());
    return resolveActiveSessionId({
      markerSession,
      cwd: transportIsHttp ? undefined : process.cwd(),
      useSessionCache: !transportIsHttp,
      useEnv: !transportIsHttp,
    }) ?? null;
  } catch {
    return null;
  }
}

/** The parameter names a tool actually accepts, for error messages. */
function validParamNames(tool: string): string[] {
  const def = TOOL_DEFS.find(d => d.name === tool);
  return def ? Object.keys(def.schema.shape) : [];
}

/** Telemetry must never fail a user-facing tool response. */
function bestEffortTelemetry(label: string, fn: () => void): void {
  try {
    fn();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.debug(`[tim-mcp] ${label} failed:`, msg);
  }
}

const SERVER_INFO = {
  name: 'tim-mcp',
  version: JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version as string,
};

/**
 * The skills, read once per process by loadSkillCatalog. `skillNames` go into
 * the instructions. `skillCatalog` is what every server instance serves; it
 * stays undefined when `skills.delivery` is "files" or the folder cannot be
 * loaded, and the server then runs without the Skills extension.
 *
 * ponytail: no reload. A skill file that changes on disk afterwards is refused
 * (-32603) until the process restarts, which a TIM update asks for anyway;
 * skillCatalog.reload() on a file watch if skills ever change under a running server.
 */
let skillCatalog: SkillCatalog | undefined;
let skillNames: string[] = [];

async function loadSkillCatalog(): Promise<void> {
  try {
    const catalog = await loadSkills(SKILLS_DIR);
    skillNames = catalog.entries.map(skill => skill.frontmatter.name);
    skillCatalog = getSkillsDelivery(loadConfig()) === 'files' ? undefined : catalog;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    console.error(`[tim-mcp] skills are not served: ${reason.replace(/\s*\n\s*/g, ' ')}`);
  }
}

/**
 * The `instructions` a client hands its model next to the tool list. Plain
 * text, kept to about 900 characters: every session of every host pays for it.
 */
function serverInstructions(): string {
  const lines = [
    'TIM is persistent project memory for AI agents: decisions, rules, tasks, learnings and session history in a local SQLite database.',
    'Working loop: the session-start hook or tim_load_project binds the session to a project. Before asking the human what was decided, tried or left open, look it up with tim_search and tim_read. Record decisions, tasks and learnings with tim_write and tim_update as you go, not at the end.',
    'About TIM itself: tim_doctor reports the live state; the shell command "tim --help" lists what only the CLI does (sync, snapshot, restore, export, agent setup).',
  ];
  if (skillNames.length > 0) {
    lines.push(
      `Skills, one task guide each: ${skillNames.join(', ')}.`
        + (skillCatalog ? ' If your host does not list them as skills, read skill://<name>/SKILL.md with resources/read.' : ''),
    );
  }
  return lines.join('\n');
}

/**
 * Work that belongs to the process, not to a server instance. It must stay out
 * of createMcpServer, which runs once per stdio connection (plus a probe
 * instance the SDK discards) and once per HTTP request.
 */
async function startProcess(): Promise<void> {
  installProcessErrorGuards();
  try {
    await runAutoInit({ dbPath: DB_PATH });
  } catch {
    // Graceful degradation — server still starts.
  }
  await loadSkillCatalog();
  startIdleSweepTimer(getStore());
}

export function createMcpServer(
  options: { transportMode?: 'stdio' | 'http' } = {},
): McpServer {
  const isHttp = options.transportMode === 'http';
  transportIsHttp = isHttp;

  // McpServer is the object SDK extensions attach to. Tools stay on its
  // low-level server, capability included: TIM lists and dispatches its own
  // registry, and handing `tools` to McpServer would install the SDK's tool
  // handlers and advertise list-changed notifications TIM never sends.
  const mcp = new McpServer(SERVER_INFO, {
    instructions: serverInstructions(),
    // Serves skills/list and skills/get, and every skill file as a skill:// resource.
    extensions: skillCatalog ? [skillCatalog] : [],
    // The tool list is the same for every client of this process and changes
    // only when the user edits the TIM config, so a 2026-07-28 client may
    // share it and keep it for five minutes.
    cacheHints: { 'tools/list': { ttlMs: 300_000, cacheScope: 'public' } },
  });
  const server = mcp.server;
  server.registerCapabilities({ tools: {} });

  // Resolve once per server instance — cwd / isHttp do not change for the process.
  const callerProjectPath = resolveCallerProjectPath(isHttp);

  // ─── Tool Registration ──────────────────────────────

  // Consistent error contract: every failure path returns isError:true with a
  // helpful text payload. Replaces the old "null" string and the silent
  // text-only returns that some load/read handlers used to produce.
  const errorResult = (text: string) => ({
    content: [{ type: 'text' as const, text }],
    isError: true as const,
  });

  // Agents see the core set. Every other tool stays registered: CallTool
  // dispatches by name, which the summarizer and hooks rely on. TIM_MCP_TOOLS=all,
  // or mcp.tools "all" in config, lists the full registry for maintenance agents.
  // The env var wins when it is exactly "core" or "all".
  server.setRequestHandler('tools/list', async () => {
    const config = loadConfig();
    const rememberEnabled = config.remember?.enabled !== false;
    const mode = resolveMcpToolsMode(process.env.TIM_MCP_TOOLS, config.mcp?.tools);
    let defs = rememberEnabled
      ? TOOL_DEFS
      : TOOL_DEFS.filter(d => d.name !== 'tim_remember');
    if (mode !== 'all') defs = defs.filter(d => CORE_MCP_TOOL_SET.has(d.name));
    const tools = defs.map(def => ({
      name: def.name,
      description: def.description,
      inputSchema: toolInputSchema(def.schema) as Tool['inputSchema'],
      ...(def.annotations && { annotations: def.annotations }),
    }));
    return { tools };
  });

  // ─── Tool Handler ────────────────────────────────────

  server.setRequestHandler('tools/call', async (request) => {
    const s = getStore();
    const { name, arguments: rawArgs } = request.params;
    const args = applyArgAliases(name, rawArgs);
    // The summarizer reads whole sessions through these two; blanked turns would break its run.
    const readsSessions = name === 'tim_show_unsummarized' || name === 'tim_show_all_unsummarized';
    const formatToolResponse = (payload: unknown) =>
      formatPayload(readsSessions ? payload : maskSecretEntries(s, payload));

    try {
      // Thrown, so the refusal is logged below: that log is where aliases come from.
      const def = TOOL_DEFS.find(d => d.name === name);
      const unknownParams = def && explainUnknownParams(name, def.schema, args);
      if (unknownParams) throw new Error(unknownParams);
      scheduleAutoSync(name, s);

      switch (name) {
        case 'tim_read': {
          const {
            id,
            project,
            section,
            depth,
            includeEdges,
            includeChildren,
            showIrrelevant,
            include_body,
          } = TimReadSchema.parse(args);
          const readOpts = { depth, includeChildren, showIrrelevant, enforceSuppression: true };
          const usageSid = await usageSessionId();

          if (Array.isArray(id)) {
            let projectLabel: string | null = null;
            if (project) {
              const pr = await s.resolveProjectLabel(project);
              if (pr.status === 'ambiguous') {
                return {
                  content: [{ type: 'text', text: `ambiguous project: ${pr.labels.join(', ')}` }],
                  isError: true,
                };
              }
              if (pr.status !== 'found') {
                return {
                  content: [{ type: 'text', text: `project not found: ${project}` }],
                  isError: true,
                };
              }
              projectLabel = pr.label;
            }
            const entries: Entry[] = [];
            const missing: string[] = [];
            for (const entryId of id) {
              const entry = await s.read(entryId, readOpts);
              if (!entry) {
                missing.push(entryId);
                continue;
              }
              if (projectLabel && s.getProjectLabel(entry.id) !== projectLabel) {
                missing.push(entryId);
                continue;
              }
              entries.push(entry);
            }
            const cwd = isHttp ? '' : process.cwd();
            bestEffortTelemetry('recordRead', () =>
              s.recordRead(entries.map(e => e.id), usageSid));
            return {
              content: [{ type: 'text', text: formatToolResponse({
                entries: await Promise.all(
                  entries.map(e => presentReadEntry(s, e, include_body, cwd)),
                ),
                missing,
              }) }],
            };
          }

          if (section) {
            // id names the project here (tim_read({ id: 'P0054', section: 'Bugs' })).
            let projectLabel = project ?? (typeof id === 'string' ? id : undefined);
            if (!projectLabel) {
              const roots = await resolveRoots(s, undefined);
              if (roots.error) {
                return {
                  content: [{ type: 'text', text: roots.error }],
                  isError: true,
                };
              }
              if (roots.labels!.length !== 1) {
                return {
                  content: [{
                    type: 'text',
                    text: 'section read requires a single project (pass project or bind one)',
                  }],
                  isError: true,
                };
              }
              projectLabel = roots.labels![0];
            }
            const pr = await s.resolveProjectLabel(projectLabel);
            if (pr.status !== 'found') {
              return {
                content: [{ type: 'text', text: `project not found: ${projectLabel}` }],
                isError: true,
              };
            }
            const projEntry = await s.read(pr.label);
            if (!projEntry) {
              return {
                content: [{ type: 'text', text: `project not found: ${projectLabel}` }],
                isError: true,
              };
            }
            const sec = await s.resolveSectionByTitle(projEntry.id, section);
            if (sec.status === 'ambiguous') {
              return {
                content: [{
                  type: 'text',
                  text: `ambiguous section '${section}': ${sec.candidates.map(c => c.id).join(', ')}`,
                }],
                isError: true,
              };
            }
            if (sec.status !== 'found') {
              return {
                content: [{
                  type: 'text',
                  text: `section not found: ${section} (candidates: ${sec.candidates.join(', ')})`,
                }],
                isError: true,
              };
            }
            const cwd = isHttp ? '' : process.cwd();
            const rawSection = await s.read(sec.id, readOpts);
            if (!rawSection) {
              return errorResult(`section not found: ${section}`);
            }
            const { children: rawChildren, ...sectionOnly } = rawSection as EntryWithChildren;
            const payload: { section: unknown; children?: unknown[]; childrenOmitted?: string } = {
              section: await presentReadEntry(s, sectionOnly as Entry, include_body, cwd),
            };
            if (includeChildren) {
              payload.children = depth === 1
                ? []
                : await Promise.all((rawChildren ?? []).map(async child =>
                  presentReadEntry(s, child, include_body, cwd, {
                    repo: (await projectRepoPath(s, sec.id)) ?? (cwd || undefined),
                  })));
              if (depth === 1) {
                // children:[] alone reads as "empty section"; say what depth:1 left out.
                // Same reader and options as a depth:2 read, so the count matches what it returns.
                const hidden = ((await s.read(sec.id, { ...readOpts, depth: 2 })) as EntryWithChildren | null)
                  ?.children?.length ?? 0;
                if (hidden > 0) payload.childrenOmitted = `${hidden} child${hidden === 1 ? "" : "ren"} not loaded at depth:1 — use depth:2`;
              }
            }
            const returnedIds = !includeChildren
              ? [rawSection.id]
              : depth === 1
                ? [rawSection.id]
                : nestedReadIds(rawSection as EntryWithChildren);
            bestEffortTelemetry('recordRead', () =>
              s.recordRead(returnedIds, usageSid));
            return {
              content: [{
                type: 'text',
                text: formatToolResponse(payload),
              }],
            };
          }

          if (project && id === undefined) {
            const pr = await s.resolveProjectLabel(project);
            if (pr.status === 'ambiguous') {
              return {
                content: [{ type: 'text', text: `ambiguous project: ${pr.labels.join(', ')}` }],
                isError: true,
              };
            }
            if (pr.status !== 'found') {
              return {
                content: [{ type: 'text', text: `project not found: ${project}` }],
                isError: true,
              };
            }
            const entry = await s.read(pr.label, readOpts);
            if (!entry) {
              return errorResult(`Project not found: ${project}`);
            }
            const edges = includeEdges ? await s.getEdges(entry.id, 'both') : [];
            const cwd = isHttp ? '' : process.cwd();
            bestEffortTelemetry('recordRead', () =>
              s.recordRead([entry.id], usageSid));
            return {
              content: [{ type: 'text', text: formatToolResponse({
                entry: await presentReadEntry(s, entry, include_body, cwd),
                edges,
              }) }],
            };
          }

          if (typeof id === 'string') {
            let projectLabel: string | null = null;
            if (project) {
              const pr = await s.resolveProjectLabel(project);
              if (pr.status === 'ambiguous') {
                return {
                  content: [{ type: 'text', text: `ambiguous project: ${pr.labels.join(', ')}` }],
                  isError: true,
                };
              }
              if (pr.status !== 'found') {
                return {
                  content: [{ type: 'text', text: `project not found: ${project}` }],
                  isError: true,
                };
              }
              projectLabel = pr.label;
            }
            const entry = await s.read(id, readOpts);
            if (!entry) {
              return errorResult(`Entry not found: ${id}`);
            }
            if (projectLabel && s.getProjectLabel(entry.id) !== projectLabel) {
              return errorResult(`Entry ${id} not found in project ${projectLabel}`);
            }
            const edges = includeEdges ? await s.getEdges(id, 'both') : [];
            const cwd = isHttp ? '' : process.cwd();
            bestEffortTelemetry('recordRead', () =>
              s.recordRead([entry.id], usageSid));
            return {
              content: [{ type: 'text', text: formatToolResponse({
                entry: await presentReadEntry(s, entry, include_body, cwd),
                edges,
              }) }],
            };
          }

          return {
            content: [{ type: 'text', text: 'tim_read requires one of: id, project, section' }],
            isError: true,
          };
        }

        case 'tim_write': {
          const outcome = await writeEntry(s, TimWriteSchema.parse(args), {
            isHttp,
            callerProjectPath,
          });
          if (!outcome.ok) return errorResult(outcome.message);
          if (!isHttp) await bindUnboundSession(s, outcome.entry.parentId);
          // Ack, not the entry: the caller just sent the content, and echoing it
          // back was over a third of TIM's in-context bytes. tim_read has the rest.
          const { id, parentId, title, tags } = outcome.entry;
          const payload = outcome.warnings.length > 0
            ? { id, parentId, title, tags, warnings: outcome.warnings }
            : { id, parentId, title, tags };
          return {
            content: [{ type: 'text', text: formatToolResponse(payload) }],
          };
        }

        case 'tim_write_many': {
          const { entries } = TimWriteManySchema.parse(args);
          for (const [index, opts] of entries.entries()) {
            if (opts.metadata?.evidence !== undefined) {
              const evidenceValidation = validateEvidenceMetadata(opts.metadata.evidence);
              if (!evidenceValidation.ok) {
                return errorResult(
                  `Invalid metadata.evidence at entries[${index}]: ${evidenceValidation.errors.join('; ')}`,
                );
              }
            }
            if (opts.metadata?.temporal !== undefined) {
              const temporalValidation = validateCallerTemporalMetadata(opts.metadata.temporal);
              if (!temporalValidation.ok) {
                return errorResult(
                  `Invalid metadata.temporal at entries[${index}]: ${temporalValidation.errors.join('; ')}`,
                );
              }
            }
          }
          const created: Array<{ id: string; title: string; warnings?: string[] }> = [];
          const failed: Array<{ index: number; title?: string; error: string }> = [];

          // Sequential and per-entry, not one transaction: the caller is usually an
          // agent writing a batch of unrelated notes, and one duplicate_suspected
          // must not discard the nineteen entries that were fine.
          for (const [index, opts] of entries.entries()) {
            const outcome = await writeEntry(s, opts, { isHttp, callerProjectPath })
              .catch(err => ({
                ok: false as const,
                message: err instanceof Error ? err.message : String(err),
              }));
            if (outcome.ok) {
              if (!isHttp) await bindUnboundSession(s, outcome.entry.parentId);
              created.push({
                id: outcome.entry.id,
                title: outcome.entry.title,
                ...(outcome.warnings.length > 0 ? { warnings: outcome.warnings } : {}),
              });
            } else {
              failed.push({
                index,
                ...(opts.title ? { title: opts.title } : {}),
                error: outcome.message,
              });
            }
          }

          return {
            content: [{ type: 'text', text: formatToolResponse({ created, failed }) }],
            ...(failed.length === entries.length ? { isError: true as const } : {}),
          };
        }

        case 'tim_search': {
          const parsed = TimSearchSchema.parse(args);
          const { query, root, tag } = parsed;
          if (query === undefined && tag === undefined) {
            return {
              content: [{ type: 'text', text: 'tim_search needs a query, a tag, or both.' }],
              isError: true,
            };
          }
          const usageSid = await usageSessionId();
          let { response, results } = await executeTimSearch(s, parsed);
          if (root) {
            const roots = await resolveRoots(s, root);
            if (roots.error) {
              return {
                content: [{ type: 'text', text: roots.error }],
                isError: true,
              };
            }
            results = results.filter(r =>
              roots.labels!.includes(s.getProjectLabel(r.id) ?? ''),
            );
            const excerptChars = clampSearchRequest(parsed.topK, parsed.excerptChars).excerptChars;
            response = {
              ...buildBoundedSearchResponse(results, excerptChars),
              ...(response.clamped ? { clamped: response.clamped } : {}),
            };
          }
          bestEffortTelemetry('recordRead', () =>
            s.recordRead((response.results as Entry[]).map(e => e.id), usageSid));
          return {
            content: [{ type: 'text', text: JSON.stringify(response) }],
          };
        }

        case 'tim_guard': {
          const { action, project, topK } = TimGuardSchema.parse(args);
          let projectLabel: string | undefined;
          if (project) {
            const pr = await s.resolveProjectLabel(project);
            if (pr.status !== 'found') {
              return {
                content: [{ type: 'text', text: `project not found: ${project}` }],
                isError: true,
              };
            }
            projectLabel = pr.label;
          }
          const matches = await s.searchFailures(action, { projectLabel, limit: topK });
          if (matches.length === 0) {
            return {
              content: [{
                type: 'text',
                text: formatToolResponse({
                  status: 'clear',
                  message: 'No known failures or learnings match this action.',
                }),
              }],
            };
          }
          return {
            content: [{
              type: 'text',
              text: formatToolResponse({
                status: 'warnings',
                matches: matches.map(e => ({
                  id: e.id,
                  title: e.title,
                  kind: e.metadata.kind,
                  excerpt: e.content.slice(0, 300),
                })),
                hint: 'Known failures/learnings match this action. tim_read the ids ' +
                  'for details before proceeding.',
              }),
            }],
          };
        }

        case 'tim_delta': {
          const { project, since } = TimDeltaSchema.parse(args);
          const roots = await resolveRoots(s, project);
          if (roots.error) {
            return { content: [{ type: 'text', text: roots.error }], isError: true };
          }
          if (!roots.labels || roots.labels.length !== 1) {
            return {
              content: [{
                type: 'text',
                text: 'tim_delta requires a single project (pass project or bind one)',
              }],
              isError: true,
            };
          }
          const projEntry = await s.read(roots.labels[0], { includeChildren: false });
          if (!projEntry) {
            return {
              content: [{ type: 'text', text: `project not found: ${roots.labels[0]}` }],
              isError: true,
            };
          }

          let cutoff = since;
          let baseline = 'explicit since argument';
          if (!cutoff) {
            const currentSession = await resolveHarnessSessionId(s, {
              cwd: isHttp ? undefined : process.cwd(),
              useSessionCache: !isHttp,
              useEnv: !isHttp,
            });
            const prev = await s.getPreviousSession(projEntry.id, currentSession ?? null);
            if (prev) {
              cutoff = prev.updatedAt;
              baseline = `previous session ${prev.id} (last activity)`;
            } else {
              cutoff = new Date(Date.now() - 7 * 86400_000).toISOString();
              baseline = 'no previous session found — defaulted to 7 days';
            }
          }

          const delta = await s.getChangedSince(projEntry.id, cutoff);
          const brief = (e: Entry) => ({
            id: e.id,
            title: e.title,
            kind: e.metadata.kind ?? null,
            updatedAt: e.updatedAt,
          });
          return {
            content: [{
              type: 'text',
              text: formatToolResponse({
                project: roots.labels[0],
                since: cutoff,
                baseline,
                counts: {
                  created: delta.created.length,
                  updated: delta.updated.length,
                  deleted: delta.deleted.length,
                },
                created: delta.created.map(brief),
                updated: delta.updated.map(brief),
                deleted: delta.deleted.map(brief),
              }),
            }],
          };
        }

        case 'tim_remember': {
          const parsed = TimRememberSchema.safeParse(args);
          if (!parsed.success) {
            return {
              content: [{ type: 'text', text: `Validation error: ${parsed.error.message}` }],
              isError: true,
            };
          }
          const result = await handleTimRemember(s, parsed.data);
          return {
            content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
          };
        }

        case 'tim_link': {
          const { sourceId, targetId, type, weight, metadata } = TimLinkSchema.parse(args);
          if (type === 'supersedes' && metadata.effectiveAt === undefined) {
            return errorResult('supersedes link requires metadata.effectiveAt (timezone-qualified ISO 8601)');
          }
          const usageSid = await usageSessionId();
          let edge;
          try {
            edge = await s.link(sourceId, targetId, type as EdgeType, weight, metadata);
          } catch (err) {
            return errorResult(err instanceof Error ? err.message : String(err));
          }
          const refIds: string[] = [];
          for (const raw of [sourceId, targetId]) {
            const e = await s.read(raw, { includeChildren: false });
            if (e) refIds.push(e.id);
          }
          if (refIds.length > 0) {
            bestEffortTelemetry('markReferenced', () =>
              s.markReferenced(refIds, usageSid));
          }
          return {
            content: [{ type: 'text', text: formatToolResponse(edge) }],
          };
        }

        case 'tim_unlink': {
          const { edgeId, targetValidity, discardUnmanaged } = TimUnlinkSchema.parse(args);
          try {
            await s.unlink(edgeId, { targetValidity, discardUnmanaged });
          } catch (err) {
            return errorResult(err instanceof Error ? err.message : String(err));
          }
          return {
            content: [{ type: 'text', text: formatToolResponse({ ok: true, edgeId }) }],
          };
        }

        case 'tim_trace': {
          const { startId, edgeType, depth } = TimTraceSchema.parse(args);
          const chain = await s.traceChain(startId, edgeType as EdgeType | undefined, depth);
          return {
            content: [{ type: 'text', text: formatToolResponse(chain) }],
          };
        }

        case 'tim_update': {
          const { id, replace, append, ...patch } = TimUpdateSchema.parse(args);
          const usageSid = await usageSessionId();
          if (Array.isArray(id)) {
            return bulkUpdate(s, id, patch, { replace, append }, callerProjectPath, usageSid);
          }
          const resolved = await s.read(id, { showIrrelevant: true, includeChildren: false });
          if (!resolved) return errorResult(`Entry not found: ${id}`);
          if (patch.metadata !== undefined) {
            const bugValidation = validateBugStatus(patch.metadata as Record<string, unknown>);
            if (!bugValidation.ok) return errorResult(bugValidation.message);
            if ((patch.metadata as Record<string, unknown>).evidence !== undefined) {
              const evidenceValidation = validateEvidenceMetadata(
                (patch.metadata as Record<string, unknown>).evidence,
              );
              if (!evidenceValidation.ok) {
                return errorResult(`Invalid metadata.evidence: ${evidenceValidation.errors.join('; ')}`);
              }
              patch.metadata = { ...patch.metadata, evidence: evidenceValidation.evidence };
            }
            if ((patch.metadata as Record<string, unknown>).temporal !== undefined) {
              const temporalValidation = validateCallerTemporalMetadata(
                (patch.metadata as Record<string, unknown>).temporal,
              );
              if (!temporalValidation.ok) {
                return errorResult(`Invalid metadata.temporal: ${temporalValidation.errors.join('; ')}`);
              }
              patch.metadata = { ...patch.metadata, temporal: temporalValidation.temporal };
            }
          }
          const projectPath = callerProjectPath;
          let tagWarnings: string[] = [];
          if (patch.tags !== undefined) {
            tagWarnings = validateTagsDeprecated(patch.tags);
            patch.tags = stripDeprecatedTags(patch.tags).clean;
          }
          const bodyEdit = replace || append ? { replace, append } : undefined;
          const entry = await s.update(resolved.id, patch as Partial<Entry>, { projectPath, bodyEdit });
          bestEffortTelemetry('markReferenced', () =>
            s.markReferenced([entry.id], usageSid));
          // Ack with what changed, not the whole entry (see tim_write). The stored
          // values of the patched metadata keys show any server-side normalization.
          const payload: Record<string, unknown> = {
            id: entry.id,
            title: entry.title,
            updated: [...Object.keys(patch), ...(replace ? ['replace'] : []), ...(append ? ['append'] : [])],
          };
          if (bodyEdit) payload.bodyChars = entry.content.length;
          if (patch.metadata) {
            const stored = entry.metadata as Record<string, unknown>;
            payload.metadata = Object.fromEntries(
              Object.keys(patch.metadata).filter(k => k in stored).map(k => [k, stored[k]]),
            );
          }
          if (patch.tags !== undefined) payload.tags = entry.tags;
          if (tagWarnings.length > 0) payload.warnings = tagWarnings;
          return {
            content: [{ type: 'text', text: formatToolResponse(payload) }],
          };
        }

        case 'tim_verify': {
          const { id } = TimVerifySchema.parse(args);
          const rawIds = Array.isArray(id) ? id : [id];
          const resolved: string[] = [];
          const unresolved: string[] = [];
          for (const raw of rawIds) {
            const entry = await s.read(raw, { showIrrelevant: true, includeChildren: false });
            if (entry) resolved.push(entry.id);
            else unresolved.push(raw);
          }
          const result = await s.touchVerified(resolved);
          return {
            content: [{
              type: 'text',
              text: formatToolResponse({
                verified: result.verified,
                missing: [...unresolved, ...result.missing],
              }),
            }],
          };
        }

        case 'tim_delete': {
          const { id, hard } = TimDeleteSchema.parse(args);
          await s.delete(id, hard);
          return {
            content: [{ type: 'text', text: `Entry ${id} ${hard ? 'hard-deleted' : 'marked irrelevant'}` }],
          };
        }

        case 'tim_delete_batch': {
          const { ids, hard } = TimDeleteBatchSchema.parse(args);
          const deleted = await s.deleteBatch(ids, hard);
          return {
            content: [{ type: 'text', text: JSON.stringify({ deleted }, null, 2) }],
          };
        }

        case 'tim_sync': {
          const { action, stagingRecords } = TimSyncSchema.parse(args);
          switch (action) {
            case 'push': {
              if (!stagingRecords?.length) {
                return { content: [{ type: 'text', text: 'No staging records to push' }] };
              }
              await s.applyStaging(stagingRecords.map(r => ({
                key: r.key,
                entityType: r.entityType,
                operation: r.operation,
                payload: r.payload,
                lwwTimestamp: r.lwwTimestamp,
                lwwDevice: r.lwwDevice,
                lwwConfidence: r.lwwConfidence,
                acked: r.acked ?? false,
              })));
              return { content: [{ type: 'text', text: `Applied ${stagingRecords.length} staging records` }] };
            }
            case 'status': {
              const cursor = await s.getStagingCursor();
              const pending = await s.getStaging();
              return {
                content: [{ type: 'text', text: JSON.stringify({ cursor, pendingCount: pending.length }) }],
              };
            }
            case 'pull': {
              const config = loadSyncConfig();
              if (!config) {
                return errorResult(
                  'Sync not configured (set TIM_SYNC_PASSPHRASE and tim-sync config)'
                );
              }
              // Force re-arm: manual pull bypasses cooldown + in-flight guard
              resetSyncCooldowns();
              const result = await autoPull(s);
              const cursor = await s.getStagingCursor();
              return {
                content: [{ type: 'text', text: JSON.stringify({
                  pulled: result.pulled ?? 0,
                  conflicts: result.conflicts ?? 0,
                  cursor,
                  timestamp: new Date().toISOString(),
                }) }],
              };
            }
            default:
              return errorResult(`Sync action '${action}' not yet implemented`);
          }
        }

        case 'tim_suppress': {
          const { pattern, reason, ttl } = TimSuppressSchema.parse(args);
          await s.suppress(pattern, reason, ttl);
          return {
            content: [{ type: 'text', text: `Suppressed pattern "${pattern}"` + (ttl ? ` until ${ttl}` : '') }],
          };
        }

        case 'tim_health': {
          const { verbose } = TimHealthSchema.parse(args ?? {});
          const report = presentHealthReport(await s.health(), verbose);
          return {
            content: [{ type: 'text', text: formatToolResponse(report) }],
          };
        }

        case 'tim_stats': {
          const { root, kind, buckets, tags } = TimStatsSchema.parse(args);
          if (tags && !root) {
            return errorResult('tags:true needs root — a tag histogram is only meaningful per project.');
          }
          const stats = await s.getContentStats(root, kind, buckets);
          const maxTokens = getBriefingMaxTokens(loadConfig());
          const scopedEstimate = root
            ? await estimateProjectTokens(s, root, maxTokens)
            : null;
          const projectEstimates = root
            ? (scopedEstimate ? [scopedEstimate] : [])
            : await listProjectTokenEstimates(s, maxTokens);
          // The unfiltered histogram, singletons included. The summarizer takes
          // only reused tags because it is choosing from them; a curator is
          // looking for the drift, and the drift is mostly singletons.
          const tagHistogram = tags && root ? await s.projectTagVocabulary(root) : undefined;
          const payload = {
            ...stats,
            tokenBudget: {
              maxTokens,
              briefingMaxTokens: maxTokens,
              projectEstimates,
              scopedEstimate,
              overBudgetProjects: projectEstimates.filter(p => p.overBriefingBudget).map(p => p.label),
            },
            ...(tagHistogram
              ? {
                  tags: {
                    distinct: tagHistogram.length,
                    usedOnce: tagHistogram.filter(t => t.count === 1).length,
                    histogram: tagHistogram,
                  },
                }
              : {}),
          };
          return {
            content: [{ type: 'text', text: formatToolResponse(payload) }],
          };
        }

        case 'tim_section_children': {
          const { parentId, parentLabel, sectionTitle, kind } = TimSectionChildrenSchema.parse(args);
          let resolvedParentId = parentId;
          if (!resolvedParentId) {
            if (!parentLabel || !sectionTitle) {
              throw new Error('parentId or (parentLabel + sectionTitle) required');
            }
            const section = await s.resolveSectionByTitle(parentLabel, sectionTitle);
            if (section.status !== 'found') {
              return {
                content: [{
                  type: 'text',
                  text: JSON.stringify({ parentTitle: sectionTitle, children: [], count: 0 }, null, 2),
                }],
              };
            }
            resolvedParentId = section.id;
          }

          const parent = await s.read(resolvedParentId, { includeChildren: false });
          if (!parent) {
            return {
              content: [{
                type: 'text',
                text: JSON.stringify({ parentTitle: sectionTitle ?? '', children: [], count: 0 }, null, 2),
              }],
            };
          }

          const children = await s.getChildren(resolvedParentId, {
            ...(kind ? { metadataKind: kind } : {}),
            enforceSuppression: true,
          });
          const compact = children.map(child => ({
            id: child.id,
            title: child.title,
            kind: typeof child.metadata.kind === 'string' ? child.metadata.kind : '',
            size: child.content.length,
          }));

          return {
            content: [{
              type: 'text',
              text: JSON.stringify({
                parentTitle: isSecret(s.getDb(), parent.id) ? '' : parent.title,
                children: compact,
                count: compact.length,
              }, null, 2),
            }],
          };
        }

        case 'tim_export': {
          const { format, targetPath } = TimExportSchema.parse(args);
          const exportFormat = format === 'md' ? 'text' : format;
          if (exportFormat === 'text') {
            const md = tim_export(s, undefined, { format: 'text' }) as string;
            return { content: [{ type: 'text', text: md }] };
          }
          const outPath = targetPath ?? path.join(os.tmpdir(), `tim-export-${Date.now()}.hmem`);
          const result = tim_export(s, outPath, { format: 'hmem' });
          return {
            content: [{ type: 'text', text: formatToolResponse(result) }],
          };
        }

        case 'tim_import': {
          const { source, dryRun, deduplicate } = TimImportSchema.parse(args);
          if (!fs.existsSync(source)) {
            return errorResult(`Source not found: ${source}`);
          }
          const report = tim_import(s, source, { dryRun, deduplicate });
          return { content: [{ type: 'text', text: formatToolResponse(report) }] };
        }

        case 'tim_import_manifest': {
          const { source } = TimImportManifestSchema.parse(args);
          if (!fs.existsSync(source)) {
            return errorResult(`Source not found: ${source}`);
          }
          const manifest = inspectHmemManifest(source);
          return { content: [{ type: 'text', text: formatToolResponse(manifest) }] };
        }

        case 'tim_project_structure': {
          const { label } = TimProjectStructureSchema.parse(args);
          const structure = await buildProjectStructure(s, label);
          return { content: [{ type: 'text', text: formatToolResponse(structure) }] };
        }

        case 'tim_find_duplicates': {
          const { label, threshold } = TimFindDuplicatesSchema.parse(args);
          const candidates = await s.consolidate().findDuplicateCandidates(
            label,
            threshold !== undefined ? { threshold } : {},
          );
          const shown = candidates.slice(0, 100);
          const pairs = [];
          for (const c of shown) {
            if (!c.pair) continue;
            const [aId, bId] = c.pair;
            const a = await s.read(aId, { includeChildren: false });
            const b = await s.read(bId, { includeChildren: false });
            pairs.push({
              a: { id: aId, title: a?.title ?? '' },
              b: { id: bId, title: b?.title ?? '' },
              score: c.score,
              reason: c.reason,
              queueId: c.id,
            });
          }
          const payload = {
            project: label,
            duplicateCandidates: candidates.length,
            shown: pairs.length,
            confirmed: candidates.confirmed,
            rejectedByJev: candidates.rejected,
            unconfirmed: candidates.unconfirmed,
            deferred: candidates.deferred,
            pairs,
            note: `Report-first: Jev confirmed ${candidates.confirmed}, rejected ${candidates.rejected}, could not judge ${candidates.unconfirmed}, deferred ${candidates.deferred} to the next run (the last two are not queued). Listed pairs are pending curation nodes (idempotent — re-running lists them again without duplicating the queue). Nothing deleted. Review, then consolidate via tim_move_entry/tim_delete, or reject.`,
          };
          return { content: [{ type: 'text', text: formatToolResponse(payload) }] };
        }

        case 'tim_import_audit': {
          const { source, labels, expectedSections, includeRepairPlan } = TimImportAuditSchema.parse(args);
          const manifest = source && fs.existsSync(source) ? inspectHmemManifest(source) : null;
          const auditLabels = labels.length > 0
            ? labels
            : (manifest?.labels
              .filter((l: { prefix: string }) => l.prefix === 'P')
              .map((l: { label: string }) => l.label) ?? importedProjectLabels(s));
          const health = await s.health();
          const projects = [];
          const findings: string[] = [];
          const repairActions: Array<{
            tool: string;
            args: Record<string, unknown>;
            reason: string;
            note?: string;
          }> = [];

          for (const label of auditLabels) {
            try {
              const structure = await buildProjectStructure(s, label);
              const sectionTitles = new Set((structure.sections as Array<{ title: string }>).map(sec => sec.title));
              const missingSections = expectedSections.filter(title => !sectionTitles.has(title));
              const looseCount = (structure.looseDirectChildren as unknown[]).length;
              const duplicateCount = (structure.duplicateSections as unknown[]).length;
              if (missingSections.length > 0) {
                findings.push(`${label}: missing sections: ${missingSections.join(', ')}`);
                if (includeRepairPlan) {
                  for (const title of missingSections) {
                    repairActions.push({
                      tool: 'tim_repair_section',
                      args: { project: label, title },
                      reason: `${label}: create missing section ${title}`,
                    });
                  }
                }
              }
              if (looseCount > 0) {
                findings.push(`${label}: ${looseCount} loose direct children under project root`);
                if (includeRepairPlan) {
                  for (const loose of structure.looseDirectChildren as Array<{ id: string }>) {
                    repairActions.push({
                      tool: 'tim_project_structure',
                      args: { label },
                      reason: `${label}: inspect sections before choosing a target for loose child ${loose.id}`,
                      note: `Loose child ${loose.id} needs a human or agent to choose a section before any move`,
                    });
                  }
                }
              }
              if (duplicateCount > 0) {
                findings.push(`${label}: ${duplicateCount} duplicate direct child title groups`);
                if (includeRepairPlan) {
                  for (const duplicate of structure.duplicateSections as Array<{ title: string; count: number }>) {
                    repairActions.push({
                      tool: 'tim_project_structure',
                      args: { label },
                      reason: `${label}: inspect duplicate direct child title group ${duplicate.title} before merge or rename`,
                      note: `Duplicate direct child title '${duplicate.title}' occurs ${duplicate.count} times; review and resolve manually`,
                    });
                  }
                }
              }
              projects.push({ ...structure, missingSections });
            } catch (err) {
              findings.push(`${label}: ${(err as Error).message}`);
              projects.push({ label, error: (err as Error).message, missingSections: expectedSections });
            }
          }

          return {
            content: [{
              type: 'text',
              text: formatToolResponse({
                source: source ?? null,
                manifest,
                projects,
                health: {
                  status: health.status,
                  blockers: health.blockers,
                  warnings: health.warnings,
                  brokenLinks: health.brokenLinks,
                  orphanEntries: health.orphanEntries,
                  ftsIntegrity: health.ftsIntegrity,
                  issues: health.issues,
                },
                findings,
                suggestedTools: [
                  'tim_project_structure',
                  'tim_repair_section',
                  'tim_dry_run_move',
                  'tim_move_entry',
                  'tim_read',
                  'tim_update',
                  'tim_link',
                ],
                repairPlan: includeRepairPlan ? {
                  applyAutomatically: false,
                  actions: repairActions,
                } : undefined,
              }),
            }],
          };
        }

        case 'tim_dry_run_move': {
          const { id, newParentId, order } = TimDryRunMoveSchema.parse(args);
          const plan = await dryRunMove(s, id, newParentId ?? null, order);
          return { content: [{ type: 'text', text: formatToolResponse(plan) }] };
        }

        case 'tim_repair_section': {
          const { project, title, dryRun, moveChildrenFromIds, metadata } =
            TimRepairSectionSchema.parse(args);
          const { label, entry: projectEntry } = await resolveProjectEntry(s, project);
          const children = await s.getChildren(projectEntry.id);
          const matches = children.filter(child => child.title === title);
          if (matches.length > 1) {
            return errorResult(`Duplicate section title '${title}' under ${label}; resolve duplicates first`);
          }

          let section = matches[0];
          let created = false;
          if (!section && !dryRun) {
            section = await s.write(title, {
              parentId: projectEntry.id,
              tags: ['#section', '#schema'],
              metadata: { ...metadata, kind: 'section' },
            });
            created = true;
          }

          const moves = [];
          for (const id of moveChildrenFromIds) {
            const plan = await dryRunMove(s, id, section?.id ?? projectEntry.id);
            if (!dryRun && section) {
              const moved = s.curate().moveEntry(id, section.id);
              moves.push({ id, moved: true, newParentId: section.id, title: moved.title });
            } else {
              moves.push({ id, moved: false, plan });
            }
          }

          return {
            content: [{
              type: 'text',
              text: formatToolResponse({
                project: label,
                title,
                dryRun,
                created,
                section: section
                  ? { id: section.id, title: section.title, kind: metadataKind(section) }
                  : { id: null, title, kind: 'section' },
                moves,
              }),
            }],
          };
        }

        case 'tim_doctor': {
          const report = await s.health();
          const stats = await s.stats();
          const agents = await s.getAgents();
          const errorStats = getErrorLogger().getStats({ hours: 24, limit: 5 });
          const representedIssues = new Set([...report.blockers, ...report.warnings]);
          const text = [
            `TIM Doctor — ${s.getDatabasePath()}`,
            `Entries: ${stats.totalEntries} | Edges: ${stats.totalEdges}`,
            `Status: ${report.status}`,
            `Broken links: ${report.brokenLinks} | Orphans: ${report.orphanEntries}`,
            `FTS5: ${report.ftsIntegrity ? 'OK' : 'BROKEN'}`,
            report.blockers.length ? `BLOCKERS: ${report.blockers.join('; ')}` : null,
            report.warnings.length ? `WARNINGS: ${report.warnings.join('; ')}` : null,
            ...(report.memory ? formatMemoryHealthLines(report.memory) : []),
            `Agents registered: ${agents.length}`,
            `Errors (24h): ${errorStats.totalErrors} | Rate: ${errorStats.errorRate}/h`,
            errorStats.alerts.length > 0 ? `⚠ Alerts: ${errorStats.alerts.join('; ')}` : null,
            ...report.issues.filter(issue => !representedIssues.has(issue)).map(i => `⚠ ${i}`),
          ].filter(Boolean).join('\n');
          return { content: [{ type: 'text', text }] };
        }

        case 'tim_session_start': {
          const { sessionId: agentSessionId, projectId, agentName, cwd, harness, batchSize, tool, model, taskSummary } =
            TimSessionStartSchema.parse(args);
          // The harness id is what the turn-end hooks log under; an agent-invented id
          // would become a second node beside it.
          const sessionId = (isHttp ? undefined : resolveActiveSessionId({ useSessionCache: false })) ?? agentSessionId;
          const cwdResolved = cwd ?? (isHttp ? '' : process.cwd());
          let boundProjectId = projectId ?? await resolveBoundProjectLabel(s, isHttp);
          let inboxFallback = false;
          if (!boundProjectId) {
            await ensureInboxProject(s);
            boundProjectId = INBOX_PROJECT_LABEL;
            inboxFallback = true;
          }
          const entry = await getSessions().startProjectSession({
            sessionId,
            projectId: boundProjectId,
            agentName,
            cwd: cwdResolved,
            harness,
            batchSize,
            tool,
            model,
            taskSummary,
          });
          const cortex = await buildCortexReadyBlock(s, entry);
          let text = cortex
            ? `${cortex}\n\n${formatToolResponse(entry)}`
            : formatToolResponse(entry);
          if (inboxFallback) {
            const guidance = await buildInboxFallbackGuidance(s);
            if (guidance) text = `${guidance}\n\n${text}`;
          }
          if (sessionId !== agentSessionId) {
            text = `NOTE: started the harness session ${sessionId}, not "${agentSessionId}" — ` +
              `pass ${sessionId} wherever a later call takes a sessionId.\n\n${text}`;
          }
          return {
            content: [{ type: 'text', text }],
          };
        }

        case 'tim_resume_list': {
          const { projectId, limit } = TimResumeListSchema.parse(args);
          const label = projectId ?? await resolveBoundProjectLabel(s, isHttp);
          if (!label) {
            const guidance = await buildInboxFallbackGuidance(s);
            return {
              content: [{
                type: 'text',
                text: guidance ?? 'No bound project — pass projectId (e.g. P0063).',
              }],
            };
          }
          const list = await getSessions().listResumableSessions(label, limit);
          return { content: [{ type: 'text', text: formatResumeList(label, list) }] };
        }

        case 'tim_resume_topic': {
          const { topic: wanted, project, limit } = TimResumeTopicSchema.parse(args);
          const projectLabel = project ?? await resolveBoundProjectLabel(s, isHttp);
          if (!projectLabel) {
            return {
              content: [{
                type: 'text',
                text: 'No project to search — pass project (e.g. P0063), or call ' +
                  'tim_load_project first.',
              }],
              isError: true,
            };
          }
          const topic = await collectTopicResume(s, projectLabel, wanted, limit);
          return { content: [{ type: 'text', text: formatTopicResume(topic) }] };
        }

        case 'tim_preview_briefing': {
          const {
            project,
            sessionId,
            maxTokens,
            tokenBudget: tokenBudgetArg,
            query,
            ftsQueryMode,
            origin,
            cwd,
          } = TimPreviewBriefingSchema.parse(args);
          const budgetCheck = resolveBriefingTokenBudget(tokenBudgetArg, maxTokens, { preview: true });
          if (!budgetCheck.ok) return errorResult(budgetCheck.message);

          const resolved = await s.resolveProjectLabel(project);
          if (resolved.status !== 'found') {
            return errorResult(
              resolved.status === 'ambiguous'
                ? `'${project}' is ambiguous`
                : `Project not found: ${project}`,
            );
          }

          const preview = await previewSessionStart(s, {
            projectId: resolved.label,
            maxTokens: byteBudgetToHookMaxTokens(budgetCheck.value),
            ...(sessionId ? { sessionId } : {}),
            ...(origin ? { origin } : {}),
            ...(cwd ? { cwd } : {}),
          });

          const queryExtras = await resolveBriefingQueryExtras(
            s,
            resolved.label,
            query,
            ftsQueryMode,
          );
          const extrasBlock = query && queryExtras.length > 0
            ? formatQueryExtrasBlock(queryExtras, query)
            : null;

          const blocks: BriefingBlock[] = [
            {
              id: 'preview-meta',
              priority: BRIEFING_PRIORITY.header,
              order: 0,
              lines: [
                `project: ${preview.projectLabel} (${preview.binding})`,
                `session used for delta/cadence: ${preview.sessionId ?? '(none — project has no sessions)'}`,
              ],
            },
            {
              id: 'preview-directive',
              priority: BRIEFING_PRIORITY.header,
              order: 10,
              lines: ['', '── directive ──', preview.directive],
            },
            {
              id: 'preview-briefing',
              priority: BRIEFING_PRIORITY.recentSession,
              order: 20,
              lines: [
                '',
                '── briefing (what tim_session_start returns) ──',
                preview.briefing ?? '(none)',
              ],
            },
          ];
          if (extrasBlock) blocks.push(extrasBlock);

          const bounded = assembleBoundedBriefingText(blocks, budgetCheck.value);
          return { content: [{ type: 'text', text: bounded.text }] };
        }

        case 'tim_session_resume': {
          const { sessionId, rawCount } = TimSessionResumeSchema.parse(args);
          const cwd = isHttp ? undefined : process.cwd();
          const newHarnessId = await resolveHarnessSessionId(s, {
            cwd,
            useSessionCache: !isHttp,
            useEnv: !isHttp,
          });
          const boundProjectId = getActiveProjectLabel() ?? undefined;
          const payload = await getSessions().resumeSession(sessionId, {
            newHarnessId,
            rawCount,
            boundProjectId,
          });
          // Best-effort summarizer sweep when the session has no batch summaries yet.
          if (payload.batchSummaries.length === 0 && cwd) {
            void maybeSpawnSummarizer(getStore(), cwd, { batchFull: true }).catch(() => {});
          }
          return { content: [{ type: 'text', text: formatResumePayload(payload) }] };
        }

        case 'tim_session_log': {
          const { sessionId, entries } = TimSessionLogSchema.parse(args);
          const resolvedId = s.resolveSessionId(sessionId);
          const sessionEntry = await s.read(resolvedId);
          const isProjectBound =
            !!(sessionEntry && (await s.getChildByKind(resolvedId, 'exchanges-root')).length > 0);
          const written = isProjectBound
            ? await getSessions().logExchange(sessionId, entries)
            : await getSessions().sessionLog(sessionId, entries);
          return {
            content: [{ type: 'text', text: formatToolResponse(written) }],
          };
        }

        case 'tim_show_unsummarized': {
          const { sessionId, afterBatch } = TimShowUnsummarizedSchema.parse(args);
          const batch = await getSessions().showUnsummarized(sessionId, afterBatch);
          return {
            content: [{ type: 'text', text: formatToolResponse(batch) }],
          };
        }

        case 'tim_show_all_unsummarized': {
          const batches = await getSessions().showAllUnsummarized();
          return {
            content: [{ type: 'text', text: formatToolResponse(batches) }],
          };
        }

        case 'tim_show_untagged': {
          const untagged = await getSessions().showUntagged();
          return {
            content: [{ type: 'text', text: formatToolResponse(untagged) }],
          };
        }

        case 'tim_write_batch_summary': {
          const { sessionId, batchIndex, summary, seqFrom, seqTo, tags, substance } =
            TimWriteBatchSummarySchema.parse(args);
          const node = await getSessions().writeBatchSummary(sessionId, batchIndex, summary, {
            seqFrom,
            seqTo,
          }, tags, substance);
          return {
            content: [{ type: 'text', text: formatToolResponse(node) }],
          };
        }

        case 'tim_rollup_session_summary': {
          const { sessionId, summary } = TimRollupSessionSummarySchema.parse(args);
          // A caller-supplied summary is an LLM condensation of the batches; without
          // one we fall back to concatenating them (lossy but never empty).
          const node = await getSessions().rollUpSession(sessionId, async batches =>
            summary?.trim() || foldBatchSummaries(batches),
          );
          return {
            content: [{ type: 'text', text: formatToolResponse(node) }],
          };
        }

        case 'tim_record_commit': {
          const parsed = TimRecordCommitSchema.parse(args);
          const entry = await getCommitManager().recordCommit(parsed);
          return {
            content: [{ type: 'text', text: formatToolResponse(entry) }],
          };
        }

        case 'tim_checkpoint': {
          const { sessionId, handoff_note } = TimCheckpointSchema.parse(args);
          const summary = await getSessions().checkpoint(sessionId, {
            handoffNote: handoff_note,
          });
          return {
            content: [{ type: 'text', text: formatToolResponse(summary) }],
          };
        }

        case 'tim_hook_prompt_submit': {
          const { prompt, project } = TimHookPromptSubmitSchema.parse(args);
          let projectLabel: string | undefined;
          if (project) {
            const resolved = await s.resolveProjectLabel(project);
            if (resolved.status === 'found') projectLabel = resolved.label;
          } else {
            const roots = await resolveRoots(s, undefined);
            if (roots.labels?.length === 1) projectLabel = roots.labels[0];
          }
          const result = await runPromptSubmit(s, { prompt, projectLabel });
          if (!result) {
            return {
              content: [{ type: 'text', text: formatToolResponse({ context: null, lines: [] }) }],
            };
          }
          return {
            content: [{
              type: 'text',
              text: formatToolResponse({ context: result.context, lines: result.lines }),
            }],
          };
        }

        case 'tim_rename_entry': {
          const { oldId, newId } = TimRenameEntrySchema.parse(args);
          const entry = s.curate().renameEntry(oldId, newId);
          return {
            content: [{ type: 'text', text: formatToolResponse(entry) }],
          };
        }

        case 'tim_move_entry': {
          const { id, newParentId, order } = TimMoveEntrySchema.parse(args);
          const entry = s.curate().moveEntry(id, newParentId, order);
          return {
            content: [{ type: 'text', text: formatToolResponse(entry) }],
          };
        }

        case 'tim_update_many': {
          const { ids, irrelevant, favorite } = TimUpdateManySchema.parse(args);
          const entries = s.curate().updateMany(ids, { irrelevant, favorite });
          return {
            content: [{ type: 'text', text: formatToolResponse(entries) }],
          };
        }

        case 'tim_tag_add': {
          const { id, tags } = TimTagAddSchema.parse(args);
          const tagWarnings = validateTagsDeprecated(tags);
          const { clean: cleanTags } = stripDeprecatedTags(tags);
          if (cleanTags.length === 0) {
            const existing = await s.read(id);
            if (!existing) {
              return {
                content: [{ type: 'text', text: `Entry not found: ${id}` }],
                isError: true,
              };
            }
            return {
              content: [{
                type: 'text',
                text: formatToolResponse({ entry: existing, warnings: tagWarnings }),
              }],
            };
          }
          const entry = s.curate().tagAdd(id, cleanTags);
          const payload = tagWarnings.length > 0 ? { entry, warnings: tagWarnings } : entry;
          return {
            content: [{ type: 'text', text: formatToolResponse(payload) }],
          };
        }

        case 'tim_tag_remove': {
          const { id, tags } = TimTagRemoveSchema.parse(args);
          const entry = s.curate().tagRemove(id, tags);
          return {
            content: [{ type: 'text', text: formatToolResponse(entry) }],
          };
        }

        case 'tim_tag_rename': {
          const { oldTag, newTag, project } = TimTagRenameSchema.parse(args);
          let rootId: string | undefined;
          if (project) {
            const resolved = await s.resolveProjectLabel(project);
            if (resolved.status !== 'found') {
              return errorResult(`Project not found: ${project}`);
            }
            const root = await s.read(resolved.label);
            if (!root) return errorResult(`Project not found: ${project}`);
            rootId = root.id;
          }
          const count = s.curate().tagRename(oldTag, newTag, { rootId });
          return {
            content: [{
              type: 'text',
              text: formatToolResponse({
                oldTag, newTag, updatedCount: count,
                scope: project ?? 'whole database',
              }),
            }],
          };
        }

        case 'tim_create_project': {
          let { title, ...input } = TimCreateProjectSchema.parse(args);
          if (title?.trim()) {
            input = { ...input, content: input.content ? `${title.trim()}\n${input.content}` : title.trim() };
          }
          if (!isHttp && !input.path && input.memoryOnly == null) {
            const cwd = process.cwd();
            const resolved = path.resolve(cwd);
            if (path.isAbsolute(resolved) && resolved !== path.resolve(os.homedir())) {
              input = { ...input, path: resolved };
            }
          }

          let label = input.label;
          for (let attempt = 0; attempt < 10; attempt++) {
            try {
              const entry = await createProjectCoordinated(s, { ...input, label });
              return {
                content: [{ type: 'text', text: formatToolResponse(entry) }],
              };
            } catch (err) {
              if (isProjectLabelConflictError(err) && attempt < 9) {
                label = nextLabelAfterProjectLabelConflict(s, label);
                continue;
              }
              throw err;
            }
          }
          throw new Error(
            `Could not allocate project label after 10 collisions starting at ${input.label}`,
          );
        }

        case 'tim_load_project': {
          const {
            label,
            depth,
            budget,
            tokenBudget: tokenBudgetArg,
            query,
            ftsQueryMode,
            sections,
            sessionId: sessionIdArg,
            bind,
          } = TimLoadProjectSchema.parse(args);
          const budgetCheck = resolveBriefingTokenBudget(tokenBudgetArg, undefined, {
            hasQuery: Boolean(query?.trim()),
          });
          if (!budgetCheck.ok) return errorResult(budgetCheck.message);

          const resolved = await s.resolveProjectLabel(label);
          if (resolved.status === 'ambiguous') {
            return errorResult(
              `'${label}' matches ${await describeProjectCandidates(s, resolved.labels)} — ` +
              'repeat with the one you meant.',
            );
          }
          if (resolved.status === 'not_found') {
            return errorResult(`Project not found: ${label}`);
          }

          const projectLabel = resolved.label;
          const cwd = isHttp ? undefined : process.cwd();
          const sessionId = await resolveHarnessSessionId(s, {
            sessionIdArg,
            cwd,
            useSessionCache: !isHttp,
            useEnv: !isHttp,
          });

          const result = await loadProjectForBriefing(s, projectLabel, {
            depth,
            budget,
            sections,
          });
          if (!result) {
            return errorResult(`Project not found: ${label}`);
          }

          const queryExtras = await resolveBriefingQueryExtras(
            s,
            projectLabel,
            query,
            ftsQueryMode,
          );
          const nextHint = bind
            ? `\n\nNEXT: review the open tasks above (tim_show kind="tasks" for the full list). ` +
              `Save new insights as you go: tim_write with where:"${projectLabel}/<Section>" ` +
              `(Ideas, Decisions, Errors, Log) — never rely on chat history alone.`
            : '';
          const baseFormatOptions = buildFormatProjectOptions(
            budgetCheck,
            query,
            queryExtras,
            nextHint || undefined,
          );
          const formatOptions = {
            ...(baseFormatOptions ?? {}),
            tokenBudget: baseFormatOptions?.tokenBudget ?? budgetCheck.value,
            requestedSections: sections,
            briefingContext: await buildBriefingRenderContext(
              s,
              projectLabel,
              result.project.id,
              getBriefingRecentSessions(loadConfig()),
            ),
          };

          if (bind && sessionId) {
            try {
              await getSessions().startProjectSession({
                sessionId,
                projectId: projectLabel,
                agentName: 'mcp',
                cwd: cwd ?? '',
                harness: 'mcp',
              });
            } catch {
              // Non-critical — project brief still returned
            }
          }

          const formatted = formatProjectOutput(
            result,
            budget,
            loadProjectSchema(),
            'load',
            getBriefingRecentSessions(loadConfig()),
            formatOptions,
          );
          return {
            content: [{
              type: 'text',
              text: formatted,
            }],
          };
        }

        case 'tim_task_order': {
          const { taskId, before, after } = TimTaskOrderSchema.parse(args);
          if (!before && !after) {
            return errorResult('At least one of before or after is required');
          }
          const taskEntry = await s.read(taskId);
          if (!taskEntry) return errorResult(`Entry not found: ${taskId}`);

          let projectLabel = s.getProjectLabel(taskId);
          if (!projectLabel && before) projectLabel = s.getProjectLabel(before);
          if (!projectLabel && after) projectLabel = s.getProjectLabel(after);
          if (!projectLabel) return errorResult(`Cannot resolve project for task: ${taskId}`);

          const allTasks = await s.getTasks();
          const projectTasks = allTasks.filter(
            t => t.project_label === projectLabel && t.status !== 'done',
          );

          let needsInit = false;
          for (const t of projectTasks) {
            const e = await s.read(t.id);
            if (!e) continue;
            const task = e.metadata.task;
            if (typeof task === 'object' && task !== null && !Array.isArray(task)) {
              if ((task as Record<string, unknown>).order === undefined) {
                needsInit = true;
                break;
              }
            } else {
              needsInit = true;
              break;
            }
          }

          if (needsInit) {
            const withMeta = await Promise.all(projectTasks.map(async t => {
              const e = await s.read(t.id);
              return {
                id: t.id,
                priority: t.priority,
                createdAt: e?.createdAt ?? '',
              };
            }));
            withMeta.sort((a, b) => {
              const pa = taskPriorityRank(a.priority);
              const pb = taskPriorityRank(b.priority);
              if (pa !== pb) return pa - pb;
              return a.createdAt.localeCompare(b.createdAt);
            });
            for (let i = 0; i < withMeta.length; i++) {
              await s.update(withMeta[i].id, { metadata: { task: { order: (i + 1) * 100 } } });
            }
          }

          const updated = await s.setTaskOrder(taskId, before, after);
          return {
            content: [{ type: 'text', text: formatToolResponse(updated) }],
          };
        }

        case 'tim_show': {
          const { what, root, with: withStr, limit } = TimShowSchema.parse(args);
          const roots = await resolveRoots(s, root);
          if ('error' in roots && roots.error) {
            return {
              content: [{ type: 'text', text: roots.error }],
              isError: true,
            };
          }
          const looksDone = withRequestsLooksDone(withStr);
          let entries = await fetchByWhat(s, what, roots.labels!);
          entries = s.filterSuppressed(entries);
          entries = await applyWith(s, entries, withStr);
          entries = sortForShow(entries);
          entries = entries.slice(0, limit);
          let formatted = await formatShowOutput(s, entries);
          // Opt-in only. Project load and the session-start briefing must not
          // pay for this (network + latency on the start path).
          if (looksDone && what.toLowerCase() === 'tasks') {
            formatted = `${formatted}\n\n${await suggestLooksDone(s, entries)}`;
          }
          return {
            content: [{ type: 'text', text: formatted }],
          };
        }

        case 'tim_error_stats': {
          const { hours, limit } = TimErrorStatsSchema.parse(args);
          const stats = getErrorLogger().getStats({ hours, limit });
          const text = [
            `=== ERROR STATS (last ${hours}h) ===`,
            `Total errors: ${stats.totalErrors} | Error rate: ${stats.errorRate}/h`,
            `--- Top Errors ---`,
            ...stats.topErrors.map((e: { count: number; error: string; lastSeen: string }, i: number) =>
              `  ${i + 1}. [${e.count}x] ${e.error} (last: ${e.lastSeen})`
            ),
            `--- By Tool ---`,
            ...stats.byTool.map((t: { tool: string; count: number }) => `  ${t.tool}: ${t.count}`),
            stats.alerts.length > 0 ? `--- ALERTS ---` : '',
            ...stats.alerts.map((a: string) => `  ${a}`),
          ].filter((l: string) => l !== '').join('\n');
          return { content: [{ type: 'text', text }] };
        }

        case 'tim_error_log': {
          const { tool, error, stack, sessionId, args: toolArgs } = TimErrorLogSchema.parse(args);
          getErrorLogger().logError({ tool, error, stack, sessionId, args: toolArgs });
          return { content: [{ type: 'text', text: JSON.stringify({ logged: true }) }] };
        }

        default:
          return {
            content: [{ type: 'text', text: `Unknown tool: ${name}` }],
            isError: true,
          };
      }
    } catch (error: any) {
      const explained = explainMissingParams(name, error, args, validParamNames(name));
      getErrorLogger().logError({
        tool: name,
        args,
        error: explained ?? error.message ?? String(error),
        stack: error.stack,
        sessionId: (await usageSessionId()) ?? undefined,
      });
      return {
        content: [{ type: 'text', text: `Error: ${explained ?? error.message}` }],
        isError: true,
      };
    }
  });

  return mcp;
}

export interface HttpServerHandle {
  httpServer: HttpServer;
  port: number;
  close: () => Promise<void>;
}

export async function createHttpServer(options?: {
  host?: string;
  port?: number;
}): Promise<HttpServerHandle> {
  const host = options?.host ?? CLI.host;
  const port = options?.port ?? CLI.port;

  // Stateless: every request gets its own server instance, whether the client
  // opened with `initialize` or speaks 2026-07-28. The handler reads and parses
  // the JSON body itself and refuses anything above 4 MiB.
  const mcp = createMcpHandler(() => createMcpServer({ transportMode: 'http' }));
  const serveMcp = toNodeHandler(mcp);
  // There is no auth, so on a loopback bind a browser page must not reach the
  // endpoint through DNS rebinding or a cross-site request.
  const guards = ['127.0.0.1', 'localhost', '::1'].includes(host)
    ? [localhostHostValidation(), localhostOriginValidation()]
    : [];
  const httpServer = createServer((req, res) => {
    if (!guards.every(allow => allow(req, res))) return; // the guard answered 403
    if (req.url?.split('?')[0] !== '/mcp') {
      res.writeHead(404).end('Not found');
      return;
    }
    void serveMcp(req, res);
  });

  await startProcess();

  await new Promise<void>((resolve, reject) => {
    httpServer.once('listening', resolve);
    httpServer.once('error', (err: NodeJS.ErrnoException) => {
      if (err.code === 'EADDRINUSE') {
        console.error(`[tim-mcp] FATAL: Port ${port} already in use on ${host}`);
      }
      reject(err);
    });
    httpServer.listen(port, host);
  });

  const addr = httpServer.address();
  const actualPort =
    typeof addr === 'object' && addr !== null ? addr.port : port;

  const close = async (): Promise<void> => {
    stopIdleSweepTimer();
    await mcp.close();
    await new Promise<void>((resolve, reject) => {
      httpServer.close(err => (err ? reject(err) : resolve()));
      // Shutdown must not depend on a handler that is still running (or hangs):
      // its client sees a dropped socket.
      httpServer.closeAllConnections();
    });
  };

  return { httpServer, port: actualPort, close };
}

export async function startServer(): Promise<void> {
  if (CLI.http) {
    let handle: HttpServerHandle;
    try {
      handle = await createHttpServer();
    } catch (err: any) {
      if (err?.code === 'EADDRINUSE') {
        process.exit(1);
      }
      throw err;
    }

    console.error(
      `TIM MCP server started (HTTP http://${CLI.host}:${handle.port}/mcp, DB: ${DB_PATH})`,
    );

    const shutdown = async (): Promise<void> => {
      stopIdleSweepTimer();
      await handle.close();
      process.exit(0);
    };
    process.on('SIGINT', () => { void shutdown(); });
    process.on('SIGTERM', () => { void shutdown(); });
    return;
  }

  exitOnDamagedDb();
  await startProcess();
  // Both eras on one pipe: a client that opens with `initialize` is served as
  // before, a 2026-07-28 client gets server/discover and stateless requests.
  serveStdio(() => createMcpServer(), {
    // The SDK default closes the transport on a line above 10 MB, and the
    // process then ends without an answer. A batch write can be larger.
    transport: new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: Infinity }),
    onerror: err => console.error('[tim-mcp] stdio:', err.message),
  });
  console.error(`TIM MCP server started (DB: ${DB_PATH})`);

  // Parent (Cursor/Claude/Codex) death closes stdin. Exit instead of
  // becoming a PID-1 orphan that logs write-EPIPE into error_log forever.
  const shutdownStdio = (): void => {
    stopIdleSweepTimer();
    process.exit(0);
  };
  process.stdin.on('end', shutdownStdio);
  process.stdin.on('close', shutdownStdio);
  const onPipeError = (err: unknown): void => {
    handleStdioStreamError(err, (code) => process.exit(code));
  };
  process.stdout.on('error', onPipeError);
  process.stderr.on('error', (err: unknown): void => {
    handleStdioStreamError(err, (code) => process.exit(code), 'stderr');
  });
}

// Run if executed directly
if (process.argv[1]?.endsWith('server.js') || process.argv[1]?.endsWith('server.ts')) {
  startServer().catch(console.error);
}
