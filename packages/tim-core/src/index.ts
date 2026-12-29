// TIM Core Types — v0.1.0-alpha
// These types define the contract that all modules must implement.

import { ulid } from 'ulid';
import type { HealthReport } from './types.js';

// ─── Entry ────────────────────────────────────────────────

export type ContentType = 'text' | 'json' | 'blob';

export {
  BUILTIN_METADATA_TYPES,
  BUILTIN_TYPES,
  LEGACY_METADATA_TYPES,
  ALL_METADATA_TYPES,
  METADATA_TYPES,
  type BuiltinMetadataType,
  type BuiltinType,
  type LegacyMetadataType,
  type MetadataType,
  type EntryMetadata,
  type TaskStatusValue,
  type TaskStatusEvent,
  type TaskMetadata,
  type RuleMetadata,
  type BugMetadata,
  type IdeaMetadata,
  type HealthSeverity,
  type HealthReport,
  type MemoryCoverageSeqRange,
  type MemoryCoverageLatestBatchSummary,
  type MemoryCoverageLatestRollup,
  type MemoryCoverageWorkState,
  type MemorySummaryCoverageReport,
  type MemorySummaryWaiting,
  type MemorySyncTelemetryState,
  type MemorySyncTelemetryReport,
  type MemoryHealthReport,
  isBuiltinMetadataType,
  isBuiltinType,
  isMetadataType,
  normalizeLegacyTypeTag,
  DEPRECATED_STATUS_TAGS,
  DEPRECATED_PRIORITY_TAGS,
  DEPRECATED_TAGS,
  RETIRED_STRUCTURAL_TAGS,
  isDeprecatedTag,
  stripDeprecatedTags,
} from './types.js';

export interface Entry {
  id: string;                    // ULID
  parentId: string | null;       // null = root
  title: string;
  content: string;
  contentType: ContentType;
  depth: number;                 // 1-5
  confidence: number;            // 0.0-1.0
  createdAt: string;             // ISO 8601
  accessedAt: string;
  updatedAt: string;             // ISO 8601 — last content/metadata change
  decayRate: number;             // 0.0 = never decay
  visibility: number;            // bitmask: 1=owner, 2=trusted, 4=leased, 8=public
  tags: string[];                // e.g. ['#sql', '#bug']
  irrelevant: boolean;           // soft delete
  favorite: boolean;             // curated highlight flag
  tombstonedAt: string | null;   // hard-delete marker
  metadata: import('./types.js').EntryMetadata;
}

// ─── Edge ─────────────────────────────────────────────────

export type EdgeType = 'relates' | 'extends' | 'contradicts' | 'implements' |
                       'blocks' | 'leases' | 'tagged' | 'summarizes' |
                       'session_exchange' | 'contradicted_by' | 'supersedes' |
                       'related';

export interface Edge {
  id: string;                    // ULID
  sourceId: string;
  targetId: string;
  type: EdgeType;
  weight: number;                // 0.0-1.0
  metadata: Record<string, unknown>; // lease_expiry, confidence_override, ...
}

// ─── Agent ────────────────────────────────────────────────

export interface AgentIdentity {
  id: string;                    // ULID
  name: string;                  // e.g. "Claude Code"
  label: string;                 // e.g. "claude"
  registeredAt: string;
  visibilityMask: number;        // default: 1 (owner)
}

// ─── Read/Write Options ───────────────────────────────────

export interface ReadOptions {
  depth?: number;                // 1-5, default: 2
  includeEdges?: boolean;
  includeChildren?: boolean;
  confidenceAbove?: number;      // filter: only high-confidence entries
  visibilityMask?: number;       // which agents can see this
  showIrrelevant?: boolean;
  enforceSuppression?: boolean;  // hide entries matching active suppress patterns (retrieval paths)
}

export interface WriteOptions {
  id?: string;                   // optional fixed ULID (e.g. session id)
  title?: string;
  parentId?: string | null;
  contentType?: ContentType;
  confidence?: number;
  decayRate?: number;
  visibility?: number;
  tags?: string[];
  edges?: Omit<Edge, 'id'>[];   // edges to create alongside entry
  metadata?: Record<string, unknown>;
  /** Filesystem path of the project the entry belongs to; used to auto-detect coding task.vcs. */
  projectPath?: string;
}

export interface UpdateOptions {
  /** Filesystem path of the project the entry belongs to; used to auto-detect coding task.vcs. */
  projectPath?: string;
  /** Partial body edit (replace passages / append), applied to the stored body inside the write. */
  bodyEdit?: import('./body-edit.js').BodyEdit;
}

export interface DecayOptions {
  before: string;                // ISO 8601 — decay entries older than this
  exclude?: string[];            // entry IDs to skip
}

export interface SearchOptions {
  query: string;
  topK?: number;
  /** Accepted for compatibility. Every value is full-text search. */
  searchType?: string;
  confidenceAbove?: number;
  visibilityMask?: number;
  /** Project label/alias/name — scope retrieval to project subtree before limits. */
  project?: string;
  /** Filter metadata.type before ranking/limiting. */
  type?: string;
  /** Filter exact tag before ranking/limiting. */
  tag?: string;
  /** Filter resolved task/bug status before ranking/limiting. */
  status?: string;
  /**
   * FTS query sanitization mode. `literal` (default) quotes all user tokens and
   * requires every one of them; `or-terms` preserves OR between quoted
   * prompt-recall terms; `ranked` (what the tools use) matches any word and lets
   * bm25 order the hits.
   */
  ftsQueryMode?: 'literal' | 'or-terms' | 'ranked';
  /** Drop these metadata.kind values in SQL, before the limit
   *  (post-filtering starves real hits).
   *  Commit entries are already omitted; this list is unioned with that default. */
  excludeKinds?: string[];
  /** Only these metadata.kind values, in SQL before the limit. */
  includeKinds?: string[];
  /**
   * Include git commit entries (metadata.kind "commit"). Omitted by default —
   * they are recorded for last-activity, and git log already has the same text.
   * An FTS includeKinds list that contains "commit" also includes them.
   */
  includeCommits?: boolean;
  /** Reconstruct validity at this timezone-qualified ISO timestamp (default: now). */
  asOf?: string;
}

// ─── Staging (for sync) ───────────────────────────────────

export type SyncOperation = 'upsert' | 'delete';
export type SyncEntity = 'entry' | 'edge';

export interface StagingRecord {
  key: string;                   // entry_id or edge_id
  entityType: SyncEntity;
  operation: SyncOperation;
  payload: string;               // full row as JSON
  lwwTimestamp: number;          // Unix ms
  lwwDevice: string;             // device ULID
  lwwConfidence: number;
  acked: boolean;
}

export { resolveLWW } from './lww.js';
export type { ConflictResolution } from './lww.js';

// ─── Memory Interface (implemented by tim-store) ──────────

export interface MemoryInterface {
  // CRUD
  read(id: string, options?: ReadOptions): Promise<Entry | null>;
  write(content: string, options?: WriteOptions): Promise<Entry>;
  update(id: string, patch: Partial<Entry>, options?: UpdateOptions): Promise<Entry>;
  delete(id: string, hard?: boolean): Promise<void>;

  // Search
  search(options: SearchOptions): Promise<Entry[]>;
  searchFts(query: string, limit?: number): Promise<Entry[]>;

  // Edges
  link(sourceId: string, targetId: string, type: EdgeType,
       weight?: number, metadata?: Record<string, unknown>): Promise<Edge>;
  getEdges(id: string, direction?: 'outgoing' | 'incoming' | 'both'): Promise<Edge[]>;
  traceChain(startId: string, edgeType?: EdgeType, depth?: number): Promise<Entry[]>;

  // Agents
  registerAgent(name: string, label: string): Promise<AgentIdentity>;
  getAgents(): Promise<AgentIdentity[]>;

  // Sync
  getStaging(cursor?: number): Promise<StagingRecord[]>;
  applyStaging(records: StagingRecord[]): Promise<void>;
  getStagingCursor(): Promise<number>;
  gcStaging(olderThanDays: number): Promise<number>;

  // Health
  health(): Promise<HealthReport>;
  stats(): Promise<MemoryStats>;
  getContentStats(root?: string, kind?: string, buckets?: number[]): Promise<ContentStats>;
  deleteBatch(ids: string[], hard?: boolean): Promise<number>;

  // Suppression
  suppress(pattern: string, reason: string, ttl?: string): Promise<void>;
  isSuppressed(content: string): Promise<boolean>;

  // REM decay
  runDecay(options: DecayOptions): Promise<number>;
}

// ─── Health / Stats ───────────────────────────────────────

export interface MemoryStats {
  totalEntries: number;
  totalEdges: number;
  entriesByDepth: Record<number, number>;
  entriesByType: Record<string, number>;
  topTags: { tag: string; count: number }[];
  avgConfidence: number;
  oldestEntry: string | null;    // ISO 8601
  newestEntry: string | null;
  staleCount: number;            // not accessed in 30d
}

export interface ContentStats {
  totalEntries: number;
  totalContentBytes: number;
  avgContentChars: number;
  maxContentChars: number;
  minContentChars: number;
  buckets: { threshold: string; count: number }[];
  byKind: { kind: string; count: number; totalBytes: number }[];
}

// ─── Event Bus ────────────────────────────────────────────

export type EventType =
  | 'memory:written'
  | 'memory:updated'
  | 'memory:deleted'
  | 'edge:created'
  | 'edge:deleted'
  | 'sync:pushed'
  | 'sync:pulled'
  | 'agent:registered'
  | 'rem:decay'
  | 'rem:compress'
  | 'rem:health';

export interface MemoryEvent {
  type: EventType;
  timestamp: string;
  payload: unknown;
}

export type EventHandler = (event: MemoryEvent) => void | Promise<void>;

export interface EventBus {
  on(type: EventType, handler: EventHandler): void;
  off(type: EventType, handler: EventHandler): void;
  emit(type: EventType, payload: unknown): Promise<void>;
}

// ─── Plugin System ────────────────────────────────────────

export interface Plugin {
  name: string;
  version: string;
  hooks: Partial<Record<EventType, EventHandler>>;
}

export interface PluginRegistry {
  register(plugin: Plugin): void;
  unregister(name: string): void;
  get(name: string): Plugin | undefined;
  list(): Plugin[];
}

// ─── Kernel ────────────────────────────────────────────────

export interface TimKernel {
  memory: MemoryInterface;
  events: EventBus;
  plugins: PluginRegistry;
  agents: AgentIdentity[];
  config: TimConfig;
}

export interface TimHooksConfig {
  sessionStart?: string | string[];
  sessionEnd?: string | string[];
  enabled?: boolean;
  timeoutMs?: number;
  promptSubmit?: {
    enabled?: boolean;
  };
}

export interface TimConfig {
  dbPath: string;
  deviceId: string;
  syncServer?: string;
  remSleepInterval?: number;
  defaultVisibility?: number;
  defaultConfidence?: number;
  hooks?: TimHooksConfig;
  sync?: {
    server: string;
    token?: string;
    /**
     * Write outbox rows for local changes. Default true. Set false on a machine
     * that does not sync: the outbox is only ever drained by a successful push,
     * so without one it grows by the full payload of every write, forever.
     * Turning it back on stages only changes made from then on — the entries
     * already in the database need a one-time full mirror to reach the server.
     */
    staging?: boolean;
  };
  summarizer?: {
    timeout_sec?: number;
    chain: Array<{
      cli: string;
      model: string;
      provider?: string;
      label?: string;
      /**
       * Extra CLI flags appended verbatim, for options this shape cannot express —
       * e.g. `["-c", "model_reasoning_effort=max"]` for codex, or
       * `["--variant", "max"]` for opencode.
       */
      args?: string[];
    }>;
    idle_sweep?: {
      enabled?: boolean;
      interval_minutes?: number;
      idle_minutes?: number;
      max_spawns_per_pass?: number;
      /** Pending exchanges idle this long count as a summarizer outage (default 60). */
      stale_minutes?: number;
      /** argv run with the alert text appended when an outage starts or clears. */
      alert_command?: string[];
    };
  };
  projectSummary?: {
    sessions_threshold?: number;
  };
  batch_size?: number;
  remember?: {
    enabled?: boolean;
    chain?: Array<{ cli: string; model: string; provider?: string }>;
    timeout_sec?: number;
    hard_timeout_ms?: number;
    maxCandidates?: number;
    topK?: number;
    minConfidence?: number;
    includeBatchSummaries?: boolean;
    searchType?: 'fts';
  };
  /** Throttled npm version check on session start (default true). */
  updateCheck?: boolean;
  /** ISO timestamp of last registry check (config cache). */
  updateCheckLastAt?: string;
  /** Auto-create projects for unbound directories (default true). */
  autoProject?: boolean;
  checkpoint?: {
    everyN?: number;
  };
  /**
   * Feedback nudge: a line added to a Claude Code prompt that asks the agent to report TIM
   * problems through the tim-feedback skill. Defaults live in tim-hooks' getters.
   */
  feedback?: {
    /** Nudge every N logged exchanges (default 30); 0 or less turns this trigger off. */
    everyN?: number;
    /** Nudge once per session at this many context tokens (default 120000); 0 or less turns this trigger off. */
    contextTokens?: number;
    /** Tell the agent to post the report without asking the user (default false). */
    autoPost?: boolean;
  };
  briefing?: {
    maxTokens?: number;
    /** How many recent sessions the project brief lists (default 5). */
    recentSessions?: number;
  };
  skills?: {
    /**
     * How TIM's skills reach agents. "both" (default): the MCP server serves them and
     * `tim update-skills` copies them into every host skill dir. "mcp": the server serves
     * them and hosts that load skills over MCP (Claude Code, OpenCode) get no file copies.
     * "files": file copies on every host, the server does not advertise skills.
     * Read through getSkillsDelivery.
     */
    delivery?: 'both' | 'mcp' | 'files';
  };
}

export {
  type ProjectMetadata,
  type ResolveProjectResult,
  type SectionCandidate,
  type ResolveSectionResult,
} from './project.js';
export { InProcessEventBus } from './event-bus.js';
export {
  loadConfig,
  saveConfig,
  getConfigPath,
  getTimDir,
  normalizeHookScripts,
  hooksEnabled,
  getSkillsDelivery,
  type SkillsDelivery,
  type HooksConfig,
  type RememberConfig,
  type TimConfigFile,
} from './config.js';
export {
  readTimSessionCache,
  resolveActiveSession,
  resolveActiveSessionId,
  timSessionCachePath,
  type TimSessionCache,
} from './session-cache.js';
export { SCHEMA_KINDS } from './schema-kinds.js';
export { applyBodyEdit, BodyEditError, type BodyEdit } from './body-edit.js';
export {
  BATCH_SUMMARY_MAX_CHARS,
  BATCH_SUMMARY_RENDER_CHARS,
  ROLLUP_INPUT_MAX_CHARS,
  rollupInputBudget,
  clampForPrompt,
  truncateSummary,
} from './summary-budget.js';
export {
  PROJECT_SCHEMA,
  findSchemaSection,
  schemaSectionNames,
  type ProjectSchema,
  type ProjectSchemaSection,
  type SectionEntryType,
} from './project-schema.js';
export { isStale, staleDays, daysSinceLastVerified } from './staleness.js';
export {
  SYNC_PROTOCOL_GENERATION,
  classifySyncConfigValue,
  classifySyncStateValue,
  type SyncConfigDiagnosticStatus,
  type SyncConfigIdentity,
  type SyncStateDiagnosticStatus,
  type SyncBindingIdentity,
  type SyncStateClassification,
} from './sync-diagnostics.js';
export {
  resolveEntryTaskStatus,
  entryTaskStatusSql,
  resolveEntrySearchStatus,
  entrySearchStatusSql,
} from './task-status.js';
export {
  CLOSED_BUG_STATUSES,
  resolveBugStatusFromMetadata,
  isClosedBugStatus,
  isClosedBugMetadata,
} from './bug-status.js';
export {
  PROMPT_STOP_WORDS,
  extractPromptTerms,
  buildPromptSearchQuery,
} from './extract-prompt-terms.js';
export {
  HARNESS_BLOCK_TAGS,
  stripHarnessBlocks,
  isHarnessOnlyPrompt,
  sanitizeUserExchangeContent,
  type SanitizedUserContent,
} from './harness-prompt.js';
export {
  acquireMaintenanceLock,
  assertMaintenanceClear,
  isMaintenanceActive,
  maintenanceLockPathForDb,
  readMaintenanceLock,
  type MaintenanceLockHandle,
  type MaintenanceLockMeta,
} from './maintenance-lock.js';
export {
  EVIDENCE_AUTHORITIES,
  MAX_EVIDENCE_SOURCES,
  buildAgentDerivedSessionEvidence,
  evidenceAuthorityRank,
  isEvidenceAuthority,
  legacyEvidenceDefaults,
  mergeImportEvidence,
  parseEvidenceMetadata,
  validateEvidenceMetadata,
  assertValidEvidenceMetadata,
  type EvidenceAuthority,
  type EvidenceMetadata,
  type EvidenceSource,
  type EvidenceValidationResult,
} from './evidence.js';
export {
  CALLER_TEMPORAL_FIELDS,
  SYSTEM_TEMPORAL_FIELDS,
  assertValidCallerTemporalMetadata,
  isoTimestampToEpochMs,
  isTimezoneQualifiedIso,
  mergeCallerTemporalMetadata,
  normalizeIsoTimestamp,
  parseIsoTimestamp,
  parseTemporalMetadata,
  rejectForgedTemporalSupersession,
  rejectTemporalManagedFieldClearing,
  temporalEligibilityAt,
  validateCallerTemporalMetadata,
  validateIsoTimestamp,
  validateSupersessionEffectiveAt,
  type IsoValidationResult,
  type TemporalEligibilityState,
  type TemporalMetadata,
  type TemporalValidationResult,
} from './temporal.js';

/** One scale for both priority vocabularies in use (critical/high/medium/low and P0–P3). */
const TASK_PRIORITY_RANK: Record<string, number> = {
  critical: 0, P0: 0,
  high: 1, P1: 1,
  medium: 2, P2: 2,
  low: 3, P3: 3,
};

/** Sort key for a task priority; unknown or missing sorts last. Case-insensitive; "0"–"3" = P0–P3. */
export function taskPriorityRank(priority: unknown): number {
  // Strings only (the vocabulary in use); the SQL twin in getTasks applies the same rule.
  if (typeof priority !== 'string') return 4;
  const raw = priority.trim();
  const key = /^[0-3]$/.test(raw) ? `P${raw}` : /^p[0-3]$/i.test(raw) ? raw.toUpperCase() : raw.toLowerCase();
  return TASK_PRIORITY_RANK[key] ?? 4;
}
export {
  askJev,
  jevNoul,
  resolveJevApiKey,
  JEV_ENDPOINT,
  JEV_MODEL,
  type JevAnswer,
  type JevQuestion,
} from './jev.js';
export { normalizeLwwTimestamp } from './lww.js';
export { SYNC_CAPABILITIES, validProtocolVersion, validProtocolBlob, parseGenerationCursor } from './sync-protocol.js';
export type { ProtocolBlob } from './sync-protocol.js';
export { CAVEMAN_STYLE, CAVEMAN_STYLE_SHORT } from './writing-style.js';
