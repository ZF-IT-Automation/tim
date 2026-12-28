// TIM Store — package exports

export {
  TimStore,
  splitTitleBody,
  titleSimilarity,
  cosineSimilarity,
  runBenchmark,
  isProjectLabelConflictError,
  incrementProjectLabel,
  nextLabelAfterProjectLabelConflict,
  type GoldenQuery,
  type BenchmarkResult,
  type TimStoreOptions,
  type CreateProjectOptions,
  type LoadProjectOptions,
  type LoadProjectResult,
  type TaskRecord,
  type GetTasksOptions,
  type RuleRecord,
} from './store.js';
export type { ResolveProjectResult } from 'tim-core';
export {
  cropDisplayName,
  projectDisplayNameFromEntry,
  resolveProjectDisplayName,
  resolveProjectBindingLabel,
} from './project-display.js';
export {
  runMigrations,
  getCurrentVersion,
  MIGRATIONS,
  SchemaMigrationPendingError,
  isSchemaMigrationPendingError,
  type RunMigrationsOptions,
  type MigrationRunResult,
} from './schema.js';
export {
  ensureProjectSchema,
  planProjectSchema,
  SCHEMA_ORDER_STEP,
  type EnsureProjectSchemaOptions,
  type EnsureProjectSchemaResult,
} from './project-schema-init.js';
export {
  aggregateSubstance,
  isSubstantiveSession,
  parseSessionSubstance,
  sessionHasHandoffNote,
  SUBSTANTIVE_MIN_EXCHANGES,
  type SessionSubstance,
} from './substantive-session.js';
export {
  RELATED_EDGE_TYPE,
  listRelatedProjects,
  formatRelatedProjectLine,
  RELATED_PROJECTS_WORK_HINT,
  relateProjects,
  unrelateProjects,
  setProjectDescription,
  KIND_INTERFACES,
  getProjectInterfaces,
  setProjectInterfaces,
  interfacesPointerLine,
  findNewestSubstantiveSession,
  collectNeighbourActivity,
  type RelatedProjectInfo,
  type SubstantiveSessionHead,
  type NeighbourActivity,
  type CollectNeighbourActivityOptions,
} from './related-projects.js';
export {
  latestCheckpoint,
  newestSubstantiveSession,
  substantiveSessionsSince,
  type NewestSubstantiveSession,
  type SubstantiveSessionSummary,
} from './newest-substantive-session.js';
export {
  stripHarnessBlocks,
  isHarnessOnlyPrompt,
  shouldSkipPromptRecall,
  sanitizeUserExchangeContent,
  isCountableUserExchange,
} from './harness-prompt.js';
export { matchActionVerbs } from './action-verbs.js';
export {
  SessionManager,
  resolveCurrentSession,
  ensureProjectForPath,
  type Exchange,
  type ExchangeRole,
  type SessionStartParams,
  type ProjectSessionParams,
  type Summarizer,
  type UnsummarizedBatch,
  type UnsummarizedExchange,
  type UntaggedBatch,
  type BatchFullInfo,
  type OnBatchFullHandler,
  type EnsureProjectForPathResult,
  type ResumeBatchSummary,
  type ResumeExchange,
  type ResumePayload,
  type ResumeSessionOpts,
  type ResumableSession,
} from './session.js';
export {
  batchHasUncoveredExchanges,
  deriveSessionCoverage,
  uncoveredUserSeqs,
  type CoveredRange,
  type SessionCoverage,
  type UncoveredExchange,
} from './session-coverage.js';
export {
  computeMemoryHealth,
  formatMemoryHealthLines,
} from './memory-health.js';
export {
  resolveEntrySourceStatus,
  resolveSessionSourceStatus,
  type EvidenceSourceStatus,
} from './evidence-resolve.js';
export {
  projectEntryTemporal,
  type PresentedTemporal,
  type PresentedTemporalRef,
} from './temporal-resolve.js';
export {
  buildTemporalEligibilitySql,
  entryTemporallyEligibleAt,
  resolveSearchAsOf,
  temporalEligibilityParams,
  validateSupersessionLink,
  validateSupersessionUnlink,
  captureSupersessionSnapshots,
  type SupersessionValiditySnapshot,
} from './temporal.js';
export {
  deriveCounters,
  findChildByKind,
  findManagedRoot,
  ensureInboxProject,
  foldBatchSummaries,
  type DerivedCounters,
  SESSIONS_SECTION_TITLE,
  SUMMARY_NODE_TITLE,
  EXCHANGES_NODE_TITLE,
  KIND_SESSIONS_ROOT,
  KIND_SESSION,
  KIND_SESSION_ALIAS,
  KIND_SUMMARY_ROOT,
  KIND_BATCH,
  KIND_EXCHANGES_ROOT,
  KIND_EXCHANGE_BATCH,
  KIND_EXCHANGE,
  SESSION_SUMMARY_TAG,
  DEFAULT_BATCH_SIZE,
  SESSION_ROLLUP_THRESHOLD,
  MARKER_FILENAME,
  INBOX_PROJECT_LABEL,
} from './session-tree.js';
export {
  reapEmptySessions,
  reapSessionSubtree,
  reapSessionsById,
  formatEmptySessionReapLine,
  EMPTY_SESSION_AGE_FLOOR_MS,
  EMPTY_SESSION_REAP_CAP,
  type ReapedSession,
  type SuspiciousEmptySession,
  type EmptySessionReapResult,
  type ReapEmptySessionsOptions,
  type ReapSessionsByIdOptions,
  type ReapByIdRefusal,
  type ReapByIdsResult,
} from './session-reap.js';
export {
  CommitManager,
  type RecordCommitParams,
} from './commit.js';
export {
  COMMITS_SECTION_TITLE,
  COMMITS_SECTION_ORDER,
  KIND_COMMITS_ROOT,
  KIND_COMMIT,
  COMMIT_TAG,
} from './commit-tree.js';
export { CurateManager, hasAncestor, type UpdateManyFlags } from './curate.js';
export {
  ConsolidationManager,
  type ConsolidationCandidate,
  type DuplicateCandidateList,
  type ConsolidationType,
  type CurationStatus,
  type CurationMetadata,
} from './consolidate.js';
export {
  validateTaskMetadata,
  validateRuleMetadata,
  validateBugMetadata,
  validateIdeaMetadata,
  validateTagsDeprecated,
} from './validate.js';
export { ErrorLogger, compactErrorLog, shouldRebuildErrorLog, type ErrorLogEntry, type ErrorStats } from './error-log.js';
export {
  isSummarySkipCurrent,
  markSummarySkipped,
  readSummarySkipped,
  type SummarySkipReason,
  type SummarySkipped,
} from './summary-skipped.js';
export {
  SUMMARY_RETRY_MS,
  clearSummaryFailure,
  isDegradedSummary,
  readSummaryFailure,
  recordSummaryFailure,
  type SummaryFailure,
} from './summary-failure.js';
export { formatEntryId, sessionShortFromMetadata } from './entry-id.js';
export {
  ackStaging,
  applyRemoteEntry,
  applyRemoteEdge,
  applyEntryTombstone,
  entryLocalLwwTimestamp,
  getUnackedStaging,
  localEntryRecordFromRow,
  recordFromPayload,
  type StagingRow,
} from './sync-methods.js';
export {
  coerceMetadataBooleans,
  isTaskMarker,
  isIdeaMarker,
  normalizeTaskValue,
  metadataNeedsCoercion,
  parseAndCoerceMetadata,
  BOOLEAN_METADATA_KEYS,
} from './metadata-coerce.js';
export { applyIdeaPromote, type PromoteResult } from './idea-promote.js';
export {
  getTaskHistory,
  migrateTaskHistory,
  appendTaskStatus,
  deriveStartedAt,
  deriveFinishedAt,
  isCodingNeedsReview,
  hasFreshReview,
} from './task-status-history.js';
export {
  isSecret,
  parentIsSecret,
  findSecretSource,
  setSecretSubtree,
  ensureSecretInheritance,
  materializeSecretSubtreeSync,
  isLockedSecretMetadata,
  LockedSecretEntryError,
  assertEntryUnlocked,
  assertNoLockInternalMetadata,
  LOCK_INTERNAL_METADATA_KEYS,
} from './secret.js';
export {
  ensureHumanProfile,
  getHumanProfileSummary,
  HUMAN_ROOT_LABEL,
  HUMAN_SECTIONS,
  type HumanProfileNode,
} from './user.js';
export {
  charsToTokens,
  estimateProjectTokens,
  listProjectTokenEstimates,
  CHARS_PER_TOKEN,
  type ProjectTokenEstimate,
} from './token-budget.js';
export { detectProjectVcs } from './vcs.js';
export {
  KIND_PROJECT_PATH,
  DEFAULT_STALE_PATH_MAX_AGE_DAYS,
  upsertProjectPathRow,
  listProjectPathRows,
  isStalePathRow,
} from './project-path-inventory.js';

export { taskLastTouch } from './task-touch.js';

export { localEdgeRecord, remoteEdgeWins } from './sync-methods.js';
