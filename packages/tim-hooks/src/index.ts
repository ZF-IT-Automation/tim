export {
  runHookScript,
  runHooks,
  runConfiguredHooks,
  type HookEnv,
  type HookRunResult,
  type RunHooksOptions,
} from './hooks.js';

export {
  runCheckpoint,
  runCheckpointWithSummarizerSpawn,
  runSessionStart,
  runSessionEnd,
  runHarnessSessionEnd,
  previewSessionStart,
  loadProjectContext,
  getActiveProjectLabel,
  type SessionEndOptions,
  type SessionStartResult,
  type SessionStartPreview,
} from './checkpoint.js';

export { getDeltaBriefing, computeDeltaBriefing, isDeltaBookkeepingEntry, type DeltaBriefingOptions } from './delta.js';

export {
  getCheckpointEveryN,
  getBriefingMaxTokens,
  getDirectiveHookMaxTokens,
  getBriefingRecentSessions,
  shouldAutoCheckpoint,
  checkpointCadenceReminder,
  getFeedbackEveryN,
  getFeedbackContextTokens,
  getFeedbackAutoPost,
  DEFAULT_CHECKPOINT_EVERY_N,
  DEFAULT_BRIEFING_MAX_TOKENS,
  DEFAULT_DIRECTIVE_HOOK_MAX_TOKENS,
  DEFAULT_BRIEFING_RECENT_SESSIONS,
  DEFAULT_FEEDBACK_EVERY_N,
  DEFAULT_FEEDBACK_CONTEXT_TOKENS,
} from './cadence.js';

export { afterExchangeLogged, type CadenceResult } from './cadence-runner.js';

export {
  runPromptSubmit,
  type PromptSubmitParams,
  type PromptSubmitResult,
} from './prompt-submit.js';
export { runToolGuard, type ToolGuardParams } from './tool-guard.js';
export { runFeedbackNudge, type FeedbackNudgeParams } from './feedback-nudge.js';
export { entryDrift, describesCurrentState, projectRepoPath, interfacesDrift, clearEntryDriftCache, type EntryDrift } from './entry-drift.js';
export { isRiskyCommand, scrubCommand } from './risky-command.js';

export {
  runClaudeStop,
  readLastExchange,
  MAX_TRANSCRIPT_BYTES,
  MAX_EXCHANGE_CHARS,
  type ClaudeStopPayload,
  type ClaudeStopResult,
} from './claude-stop.js';

export { ensureHookSession, findHookMarker } from './hook-session.js';

export {
  runCodexNotify,
  parseCodexNotifyArgs,
  type CodexNotifyPayload,
  type CodexNotifyResult,
} from './codex-notify.js';

export {
  readMarker,
  writeMarker,
  writeMarkerAtomic,
  writeMarkerExclusive,
  ExclusiveMarkerConflictError,
  detectProject,
  discoverMarker,
  findMarker,
  findMarkerOptionsFromEnv,
  DEFAULT_MARKER_DISCOVERY_POLICY,
  CWD_ONLY_MARKER_DISCOVERY_POLICY,
  buildLoadDirective,
  buildSessionDirective,
  type DirectiveBriefing,
  validateMarkerAgainstStore,
  validateProjectLabel,
  isUnsafeMarkerDir,
  INBOX_LABEL,
  acquireLock,
  releaseLock,
  markerPath,
  canonicalProjectPath,
  summarizerLockPath,
  CANONICAL_PROJECT_FILENAME,
  MARKER_FILENAME,
  MARKER_VERSION,
  SUMMARIZER_LOCK,
  MARKER_LOCK,
  LOCK_TTL_MS,
  isSessionLocked,
  type ProjectMarker,
  type ProjectMarkerInput,
  type MarkerLocation,
  type FindMarkerOptions,
  type MarkerDiscoveryPolicy,
} from './marker.js';

export { collectDirectiveBriefing, clampSummary, recentExchanges, formatOpenWorkLines, buildNowBlock, countProjectOpenTasks, countProjectOpenBugs, staleOpenTaskIds } from './session-briefing.js';
export { collectTitleIndex, renderTitleIndex, START_TEXT_MAX_BYTES, type TitleGroup } from './title-index.js';
export { isSubstantiveSession, SUBSTANTIVE_MIN_EXCHANGES } from 'tim-store';

export {
  rebalanceBatch,
  type RebalanceResult,
  type RebalanceSkip,
} from './rebalance.js';

export {
  onSessionStop,
  maybeSpawnSummarizer,
  maybeSpawnProjectSummary,
  sweepIdleSessions,
  buildSummarizerCommand,
  buildSummarizerSpawnRequest,
  buildProjectSummaryCommand,
  buildProjectSummarySpawnRequest,
  isSummarizerChild,
  isTeamupWorker,
  SUMMARIZER_ENV_FLAG,
  TEAMUP_WORKER_ENV_FLAG,
  spawnSummarizer,
  detachedSpawner,
  resolveSummarizeScriptPath,
  resolveSupervisorScriptPath,
  summarizerLogPath,
  DEFAULT_SUMMARIZER_TIMEOUT_SEC,
  DEFAULT_PROJECT_SUMMARY_THRESHOLD,
  type SpawnContext,
  type Spawner,
  type SummarizerSpawnRequest,
  type SessionStopResult,
  type SessionStopReason,
  type MaybeSpawnSummarizerOptions,
  type ProjectSummaryResult,
  type ProjectSummaryReason,
  type MaybeSpawnProjectSummaryOptions,
  type IdleSweepOptions,
  type IdleSweepResult,
  type IdleSweepReason,
} from './session-hooks.js';

export { runSupervisor, parseSupervisorArgv, type SupervisorOptions } from './summarizer-supervisor.js';

export {
  MODE_ERROR,
  validateMode,
  canonicalDirectory,
  createProjectCoordinated,
  recoverProjectBinding,
  ProjectCreationPartialFailureError,
  type ProjectCreationArgs,
  type MemoryOnlyProjectCreationResult,
  type BoundProjectCreationResult,
  type ProjectCreationResult,
  type ProjectCreationDeps,
  type RecoverProjectBindingArgs,
  type RecoverProjectBindingResult,
} from './project-creation.js';

export {
  repairPhantomProjectBinding,
  formatUnboundProjectLabel,
  stripUnboundProjectSuffix,
  isUnboundProjectLabel,
  markerWithRepairedProject,
} from './phantom-recovery.js';

export {
  bindingDeviceId,
  classifyProjectPathBinding,
  collectBindingReport,
  bindUnboundBindings,
  formatBindingFindingLine,
  formatStalePathLine,
  formatBindOutcomeLine,
  type ProjectBindingStatus,
  type ProjectBindingFinding,
  type StalePathFinding,
  type BindingReport,
  type BindOutcome,
} from './project-binding-health.js';
export {
  readSummarizerHealth,
  summarizerHealthLines,
  summarizerHealthPath,
  DEFAULT_STALE_MINUTES,
  type SummarizerHealth,
} from './summarizer-health.js';
